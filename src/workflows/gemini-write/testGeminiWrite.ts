// writer 3단계(운영 G2 집필) 테스트. 실행: npm run test:gemini-write
// 외부 호출 없음 - agy·Codex·Claude·Supabase·Telegram·GitHub는 전부 주입한다. (SUPABASE_URL=http://localhost SUPABASE_SERVICE_ROLE_KEY=dummy)
// 고정값 문장은 전부 짧은 가짜 문장이다(공개 저장소 - 실제 발행 원고 본문을 넣지 않는다).

import { GEMINI_WRITE_DEADLINE_MS, entWriterMode, lengthWarning } from "../../config/entWriter.js";
import { pollGeminiPersonOnce } from "../../jobs/geminiPersonPollJob.js";
import type { RunAgyResult } from "../../services/llm/runAgy.js";
import type { ArticleJobRow } from "../../types/database.js";
import { parseManuscriptBlocks } from "../manuscripts/parseManuscriptBlocks.js";
import { dispatchWriterTrial } from "../writer-trial/dispatchWriterTrial.js";
import type { FactReview } from "../writer-trial/writerTrialTypes.js";
import { OPERATIONAL_TITLE_RULE, buildTrialWritePrompt, lengthInstruction, trialInstruction } from "../writer-trial/writerTrialPrompts.js";
import { countImageMarkers } from "../writing/runArticleJob.js";
import { parseDraftFile } from "../writing/parseDraftFile.js";
import { attemptG2Draft } from "./attemptG2Draft.js";
import { buildG2Draft, buildG2DraftText, buildG2MetaPrompt, insertImageMarkers, parseG2Meta } from "./buildG2Draft.js";
import type { G2Meta } from "./buildG2Draft.js";
import { decideWriterPlan } from "./decideWriterPlan.js";
import { claimGeminiWrite, expireGeminiWrites, pickDueGeminiWrite, timeoutGeminiWrite } from "./geminiWriteQueue.js";
import { transitionGeminiWrite } from "./geminiWriteTransition.js";
import { isGeminiWriteExpired, readGeminiWrite, writerSourceLabel } from "./geminiWriteTypes.js";
import type { GeminiWrite } from "./geminiWriteTypes.js";
import { bodyBlocks, normalizeGeminiBody, tableToBullets } from "./normalizeGeminiBody.js";
import { geminiWriteIneligibility, routeWritingAfterResearch } from "./routeWritingAfterResearch.js";
import { reviewFailureReason, runGeminiWrite } from "./runGeminiWrite.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`❌ ${message}`);
}

const JOB_ID = "aaaaaaaa-1111-4222-8333-444444444444";
const RESEARCH = "---\nverdict: ok\n---\n# 조사\n가짜 조사 문장이다.";

function job(overrides: Partial<ArticleJobRow> = {}, metadata: Record<string, unknown> = { researchFileContent: RESEARCH }): ArticleJobRow {
  return {
    id: JOB_ID, source_run_id: 1, source_rank: 1, keyword: "가짜예능", headline: null, seed_query: null, category: "entertainment",
    total_score: null, score_breakdown: null, status: "researching", selected_at: "2026-12-10T00:00:00Z", selected_via: "telegram",
    metadata, created_at: "2026-12-10T00:00:00Z", updated_at: "2026-12-10T00:00:00Z", ...overrides,
  };
}

/**
 * 메모리 위의 job들 - findJob/mergeMetadata/casUpdate를 흉내 낸다. 쓰기마다 updated_at이 바뀌고,
 * casUpdate는 운영 조건(updated_at·status 없음·requestedAt)을 그대로 본다. delayMs를 주면 읽기가 늦게 돌아와
 * 두 호출이 같은 스냅숏을 읽는 경합을 만든다.
 */
function db(initial: ArticleJobRow[], delayMs = 0) {
  const rows = new Map(initial.map((r) => [r.id, r]));
  const merges: [string, Record<string, unknown>][] = [];
  let tick = 0;
  const bump = () => new Date(Date.UTC(2026, 11, 10, 0, 0, 0, ++tick)).toISOString();
  const wait = () => (delayMs ? new Promise((r) => setTimeout(r, delayMs)) : Promise.resolve());
  return {
    rows,
    merges,
    findJob: async (id: string) => {
      const row = rows.get(id) ?? null;
      await wait();
      return row;
    },
    mergeMetadata: async (id: string, patch: Record<string, unknown>) => {
      const cur = rows.get(id)!;
      merges.push([id, patch]);
      const next = { ...cur, metadata: { ...(cur.metadata as Record<string, unknown>), ...patch }, updated_at: bump() };
      rows.set(id, next);
      return next;
    },
    casUpdate: async (id: string, expected: { updatedAt: string; requestedAt: string }, nextMetadata: Record<string, unknown>) => {
      const cur = rows.get(id);
      const gw = readGeminiWrite(cur?.metadata);
      if (!cur || cur.updated_at !== expected.updatedAt || gw?.status || gw?.requestedAt !== expected.requestedAt) return false;
      merges.push([id, { geminiWrite: nextMetadata.geminiWrite }]);
      rows.set(id, { ...cur, metadata: nextMetadata, updated_at: bump() });
      return true;
    },
  };
}

/** job 한 건짜리 db. */
function store(initial: ArticleJobRow) {
  const d = db([initial]);
  return {
    get: () => d.rows.get(initial.id)!,
    get merges() {
      return d.merges.map((m) => m[1]);
    },
    findJob: async () => d.rows.get(initial.id)!,
    mergeMetadata: d.mergeMetadata,
    casUpdate: d.casUpdate,
  };
}

const okReview = (claims = 1): FactReview => ({
  model: "codex", durationMs: 1, claims: Array.from({ length: claims }, () => ({ claim: "c", verdict: "correct" as const, evidenceUrls: ["https://e"], originalSentence: null, replacementSentence: null, risky: false, applied: "none" as const })),
  wrongCount: 0, unsupportedCount: 0, fixedCount: 0, deletedCount: 0, hedgeBefore: 0, hedgeAfter: 0, changeRate: 0, warnings: [],
});
const badReview = (): FactReview => ({ ...okReview(0), warnings: ["x"], error: "근거 URL 없음" });

const agyOk = (text: string): RunAgyResult => ({ ok: true, text, model: "gemini-test", usage: { inputTokens: 1, outputTokens: 1, thinkingTokens: 0, cacheReadTokens: 0, totalTokens: 2 }, durationMs: 1, numTurns: 1, conversationId: null });

// 제미나이가 흔히 내는 모양을 흉내 낸 가짜 원고(짧은 가짜 문장).
const GEMINI_BODY = [
  "첫 문단 가짜 문장이다. 둘째 문장도 있다.",
  "",
  "## 첫 소제목 **강조**",
  "",
  "소제목 아래 문단이다.",
  "",
  "* 글머리 하나",
  "  * 안쪽 글머리",
  "",
  "1. 번호 하나",
  "2. 번호 둘",
  "",
  "### 비교 표",
  "",
  "| 이름 | 역할 | 비고 |",
  "|---|:---:|---|",
  "| 가 | 주연 | 첫 등장 |",
  "| 나 | 조연 |  |",
  "",
  "> 인용 문장이다.",
  "",
  "---",
  "",
  "마지막 문단이다.",
  "",
  "#가짜예능 #예능",
  "",
  "## 참고 자료",
  "- [출처 하나](https://example.com/a)",
  "- https://example.com/b",
].join("\n");

const META_JSON = (n = 5, after?: number[]) =>
  JSON.stringify({
    searchDescription: "가짜 검색 설명이다",
    slug: "Fake Show Guide!",
    shortName: "가짜예능",
    tags: ["가짜예능", "예능"],
    hashtags: ["가짜예능", "#예능"],
    images: Array.from({ length: n }, (_, i) => ({ afterParagraph: after?.[i] ?? i + 1, description: `자리 ${i + 1} [설명] — 웹 검색`, method: i === 0 ? "AI 생성" : "웹 검색", prompt: `검색어 ${i + 1}` })),
  });

async function main(): Promise<void> {
  // ── 1) 스위치·분량 ──
  {
    assert(entWriterMode(undefined) === "claude" && entWriterMode("") === "claude" && entWriterMode("claude") === "claude" && entWriterMode("x") === "claude", "미설정·모르는 값 = claude");
    assert(entWriterMode(" Gemini ") === "gemini", "gemini");
    assert(lengthWarning(4500, 4500) === null && lengthWarning(3375, 4500) === null && lengthWarning(5625, 4500) === null, "±25% 안은 경고 없음");
    assert(lengthWarning(3000, 4500)?.includes("3375~5625") && lengthWarning(9000, 6700) !== null, "범위 밖은 경고");
    assert(GEMINI_WRITE_DEADLINE_MS === 75 * 60 * 1000, "시한 75분");
    console.log("✅ 스위치·분량 경고");
  }

  // ── 2) 분기 조건(조사 → 집필) ──
  {
    assert(geminiWriteIneligibility(job(), "gemini") === null, "엔터 + gemini = G2");
    assert(geminiWriteIneligibility(job({ category: "person" }), "gemini") === null, "인물 + gemini = G2");
    assert(geminiWriteIneligibility(job({ category: null }, { researchFileContent: RESEARCH, source: "keyword_input" }), "gemini") === null, "변환기(카테고리 없음·엔터 트랙) = G2");
    assert(geminiWriteIneligibility(job(), "claude") === "switch_off", "스위치 꺼짐");
    assert(geminiWriteIneligibility(job({}, { researchFileContent: RESEARCH, geminiWrite: { force: true } }), "claude") === null, "강제 플래그는 스위치 무시");
    assert(geminiWriteIneligibility(job({}, { researchFileContent: RESEARCH, geminiWrite: { disabled: true } }), "gemini") === "geminiWrite.disabled", "disabled");
    assert(geminiWriteIneligibility(job({ category: "incident" }), "gemini") === "not_target", "사회 카테고리 제외");
    assert(geminiWriteIneligibility(job({ category: null }, { researchFileContent: RESEARCH, track: "kscene" }), "gemini") === "not_target", "사용설명서 트랙 제외");
    assert(geminiWriteIneligibility(job({}, {}), "gemini") === "no_research_file", "조사 파일 없음");
    const blocked = "---\nverdict: blocked\n---\n본문";
    assert(geminiWriteIneligibility(job({ category: "person" }, { researchFileContent: blocked }), "gemini") === "person_blocked", "인물 blocked는 맥으로 보내지 않는다");
    assert(geminiWriteIneligibility(job({ category: "entertainment" }, { researchFileContent: blocked }), "gemini") === null, "blocked 게이트는 인물에만");

    // route: gemini면 표식 + writing, job-write는 깨우지 않는다
    const s1 = store(job({}, { researchFileContent: RESEARCH, geminiWrite: { force: true, status: "done", body: "옛 결과" } }));
    const statuses: string[] = [];
    const triggered: string[] = [];
    const now = new Date("2026-12-10T01:00:00Z");
    const r1 = await routeWritingAfterResearch(JOB_ID, { mode: () => "claude", findJob: s1.findJob, mergeMetadata: s1.mergeMetadata, updateStatus: async (_i, st) => void statuses.push(st), triggerWriting: async (id) => void triggered.push(id), now: () => now });
    const gw1 = readGeminiWrite(s1.get().metadata)!;
    assert(r1.route === "gemini" && statuses.join() === "writing" && (triggered.length as number) === 0, "강제 플래그 job은 G2 대기열로, job-write는 안 깨운다");
    assert(gw1.requestedAt === now.toISOString() && gw1.kind === "entertainment" && gw1.topic === "가짜예능" && gw1.force === true && gw1.status === undefined && gw1.body === undefined, "새 요청이 지난 결과를 덮고 강제 플래그는 남는다");
    // route: 스위치 꺼짐 = 지금 경로(표식 없이 job-write만)
    const s2 = store(job());
    const r2 = await routeWritingAfterResearch(JOB_ID, { mode: () => "claude", findJob: s2.findJob, mergeMetadata: s2.mergeMetadata, updateStatus: async () => assert(false, "상태를 바꾸면 안 된다"), triggerWriting: async (id) => void triggered.push(id) });
    assert(r2.route === "claude" && triggered.join() === JOB_ID && s2.merges.length === 0, "스위치 꺼짐: metadata를 건드리지 않고 job-write만 깨운다");
    // route: 판정이 던져도 job-write로 떨어진다
    const r3 = await routeWritingAfterResearch(JOB_ID, { mode: () => "gemini", findJob: async () => { throw new Error("db down"); }, triggerWriting: async (id) => void triggered.push(id) });
    assert(r3.route === "claude" && r3.reason.includes("db down") && (triggered.length as number) === 2, "조회 실패도 job-write로");
    console.log("✅ 분기 조건(스위치·강제 플래그·disabled·대상·인물 blocked·실패 시 job-write)");
  }

  // ── 3) 시험 표식은 ENT_WRITER=gemini면 건너뛴다 ──
  {
    const s = store(job({ status: "selected" }, {}));
    const off = await dispatchWriterTrial(JOB_ID, { isEnabled: () => true, entWriter: () => "gemini", findJob: s.findJob, mergeMetadata: s.mergeMetadata });
    assert(!off.dispatched && off.reason === "ent_writer_gemini" && s.merges.length === 0, "운영 G2가 켜지면 시험 표식 없음");
    const on = await dispatchWriterTrial(JOB_ID, { isEnabled: () => true, entWriter: () => "claude", findJob: s.findJob, mergeMetadata: s.mergeMetadata });
    assert(on.dispatched, "claude면 시험은 지금처럼");
    console.log("✅ ENT_WRITER=gemini면 dispatchWriterTrial 건너뜀");
  }

  // ── 4) 집필 프롬프트 분량 한 줄 ──
  {
    assert(trialInstruction("entertainment", "가") === "가 새 소식과 이전 내용, 출연자, 화제, 이슈 총 정리 (원고 글자 상한 없음)", "목표 없으면 시험 문구 그대로");
    assert(trialInstruction("person", "가", 6700) === `가 최근 소식과 이전 작품 내용, 배역, 화제, 이슈 총 정리 ${lengthInstruction(6700)}`, "인물 분량 한 줄");
    assert(lengthInstruction(4500) === "(분량은 공백 포함 약 4,500자)", "분량 문구");
    const base = buildTrialWritePrompt({ kind: "entertainment", topic: "가", researchNotes: "n", operationalResearch: "o" });
    const withLen = buildTrialWritePrompt({ kind: "entertainment", topic: "가", researchNotes: "n", operationalResearch: "o", targetChars: 4500 });
    const diff = withLen.split("\n").filter((l) => !base.split("\n").includes(l));
    assert((diff.length as number) === 3 && diff[0].endsWith(lengthInstruction(4500)) && diff[1] === "글의 구성과 어조는 네가 판단해서 정한다." && diff[2] === OPERATIONAL_TITLE_RULE, `목표가 있을 때 달라지는 줄은 지시문·판단 문장·제목 한 줄 셋뿐이다: ${JSON.stringify(diff)}`);
    assert(!base.includes("후킹라인"), "시험(분량 목표 없음) 프롬프트에는 제목 한 줄이 없다");
    console.log("✅ 분량 한 줄(목표 없으면 블라인드 때와 같다)");
  }

  // ── 5) 기계 변환: 형식만 바뀌고 문장은 그대로 ──
  {
    const n = normalizeGeminiBody(GEMINI_BODY);
    assert(!/^#{1,6}\s/m.test(n.body), "# 소제목이 남지 않는다");
    assert(n.body.includes("**첫 소제목 강조**\n소제목 아래 문단이다."), "## -> **볼드** + 다음 문단을 붙인다(빈 줄 없음)");
    assert(n.body.includes("**비교 표**\n- **가** — 역할: 주연 · 비고: 첫 등장\n- **나** — 역할: 조연"), `표 -> 글머리(머리글은 이름표): ${n.body}`);
    assert(!n.body.includes("|"), "표 기호가 남지 않는다");
    assert(n.body.includes("- 글머리 하나\n- 안쪽 글머리"), "* 글머리 -> - 글머리");
    assert(n.body.includes("1. 번호 하나\n2. 번호 둘"), "번호 목록은 번호를 살린다");
    assert(n.body.includes("인용 문장이다.") && !n.body.includes("> ") && !/^---$/m.test(n.body), "인용 기호·구분선 제거");
    assert(!n.body.includes("참고 자료") && n.liftedSourceUrls.join() === "https://example.com/a,https://example.com/b", "끝의 참고 자료 섹션은 떼고 URL만 받는다");
    assert(n.liftedHashtags.join() === "#가짜예능,#예능" && !n.body.includes("#예능"), "해시태그 줄은 뗀다");
    assert(tableToBullets(["| 항목 | 값 |", "|---|---|", "| 날짜 | 12월 |"]).join() === "- **날짜**: 12월", "2칸 표");

    // 문장 불변: 원문의 문장 조각이 모두, 같은 순서로 남는다(표 칸은 순서대로 포함되면 된다).
    const prose = (t: string): string => t.replace(/\*\*|^#{1,6}\s+|^\s*[*+-]\s+|^\s*>\s?|\|/gm, " ").replace(/\s+/g, " ").trim();
    const kept = prose(n.body);
    let cursor = 0;
    for (const piece of ["첫 문단 가짜 문장이다. 둘째 문장도 있다.", "첫 소제목", "강조", "소제목 아래 문단이다.", "글머리 하나", "안쪽 글머리", "1. 번호 하나", "2. 번호 둘", "비교 표", "가", "주연", "첫 등장", "나", "조연", "인용 문장이다.", "마지막 문단이다."]) {
      const at = kept.indexOf(piece, cursor);
      assert(at >= 0, `문장 조각이 사라지거나 순서가 바뀌었다: ${piece}`);
      cursor = at + piece.length;
    }
    // 표·참고 자료·해시태그가 없는 평범한 원고는 공백 차이 말고 한 글자도 다르지 않다.
    const plain = "첫 문단이다.\n둘째 줄이다.\n\n## 소제목\n\n문단이다. 숫자 1,234명.\n\n- 항목: 값";
    assert(normalizeGeminiBody(plain).body === "첫 문단이다.\n둘째 줄이다.\n\n**소제목**\n문단이다. 숫자 1,234명.\n\n- 항목: 값", "평범한 원고는 소제목 표기만 바뀐다");
    console.log("✅ 기계 변환(소제목·표·글머리·번호·인용·구분선·참고 자료·해시태그, 문장 불변)");
  }

  // ── 6) 메타 JSON·이미지 끼우기·짝 계약·저장 본문 불변 ──
  {
    const n = normalizeGeminiBody(GEMINI_BODY);
    const blocks = bodyBlocks(n.body);
    const good = parseG2Meta("앞말\n```json\n" + META_JSON(5) + "\n```\n뒷말", blocks.length);
    assert(good.ok, `메타 파싱: ${good.ok ? "" : good.error}`);
    const meta = (good as { ok: true; meta: G2Meta }).meta;
    assert(meta.slug === "fake-show-guide" && meta.shortName === "가짜예능" && meta.hashtags.join() === "#가짜예능,#예능", "slug·shortName·해시태그 정규화");
    assert(meta.images[0].method === "AI 생성" && meta.images[0].description === "자리 1 (설명)", "대괄호는 소괄호로, 획득 방식 꼬리는 떼고 코드가 붙인다");
    assert(!parseG2Meta(META_JSON(4), blocks.length).ok, "이미지 자리 4개는 실패(최소 5)");
    assert(!parseG2Meta(META_JSON(5, [1, 2, 3, 4, 999]), blocks.length).ok, "범위 밖 문단 번호는 버려져 4개 -> 실패");
    assert(!parseG2Meta("JSON 아님", blocks.length).ok && !parseG2Meta("[1,2]", blocks.length).ok, "깨진 JSON은 실패");
    assert(!parseG2Meta(JSON.stringify({ images: [] }), blocks.length).ok, "검색 설명 없음은 실패");

    const withMarkers = insertImageMarkers(n.body, meta.images);
    const text = buildG2DraftText({ keyword: "가짜예능", title: "가짜 제목: 부제", bodyWithMarkers: withMarkers, meta, hashtags: meta.hashtags, sources: [{ title: "출처 -- 하나", url: "https://example.com/a" }], verdict: "ok" });
    const parsed = parseDraftFile(text);
    assert(parsed.title === "가짜 제목: 부제" && parsed.searchDescription === "가짜 검색 설명이다" && parsed.slug === "fake-show-guide" && parsed.skillUsed === "gemini-g2" && parsed.verdictFromResearch === "ok", "frontmatter를 parseDraftFile이 그대로 읽는다");
    assert(parsed.hashtags.join() === "#가짜예능,#예능", "해시태그");
    assert(countImageMarkers(parsed.body) === 5 && parsed.imagePrompts.length === 5, "마커 5개 = 프롬프트 5개(짝 계약)");
    assert(parsed.checkNotes.some((c) => /사용한\s*출처/.test(c.label) && c.body.includes("https://example.com/a") && !c.body.includes("--")), "사용한 출처 주석(참고 자료 재부착 입력)");
    const mBlocks = parseManuscriptBlocks(parsed.body, parsed.imagePrompts);
    const imgs = mBlocks.filter((b) => b.type === "image");
    assert((imgs.length as number) === 5 && imgs.every((b) => b.type === "image" && b.prompt) && imgs[0].type === "image" && imgs[0].acquisition === "ai" && imgs[1].type === "image" && imgs[1].acquisition === "search", "뷰어 블록: 이미지 5자리, 프롬프트 정렬, 획득 방식");
    assert(mBlocks.some((b) => b.type === "heading" && b.heading === "첫 소제목 강조" && b.body === "소제목 아래 문단이다."), "소제목 블록 인식");
    // 저장 본문(마커 제외) == 정규화 본문 - 문장 불변 보장
    const stripped = parsed.body.split("\n").filter((l) => !/^\[IMAGE:/.test(l.trim())).join("\n").replace(/\n{3,}/g, "\n\n").trim();
    assert(stripped === n.body, "저장 본문(마커 제외)이 정규화한 본문과 한 글자도 다르지 않다");
    // 마커 위치: 문단 1 바로 뒤
    assert(parsed.body.indexOf("[IMAGE: 자리 1") > parsed.body.indexOf("둘째 문장도 있다.") && parsed.body.indexOf("[IMAGE: 자리 1") < parsed.body.indexOf("**첫 소제목"), "afterParagraph=1 -> 첫 문단 바로 뒤");

    const prompt = buildG2MetaPrompt({ keyword: "가", category: "entertainment", title: "t", blocks: ["a", "b"], imagesSpec: "규격 본문" });
    assert(prompt.includes("[1]\na\n\n[2]\nb") && prompt.includes("본문을 다시 쓰거나 고치지 마라") && prompt.includes("규격 본문"), "메타 프롬프트: 번호 붙인 문단 + 이미지 규격");
    console.log("✅ 메타 JSON 검증·이미지 끼우기·짝 계약·저장 본문 불변");
  }

  // ── 7) 메타 1회 재시도와 Claude 대체 사유 네 가지 ──
  {
    let calls = 0;
    const retried = await buildG2Draft({ keyword: "가", category: "entertainment", title: "t", body: GEMINI_BODY, sources: [], verdict: null, imagesSpec: "", runMeta: async () => (++calls === 1 ? { ok: true, output: "깨진 응답" } : { ok: true, output: META_JSON(5) }) });
    assert(retried.ok && retried.attempts === 2 && calls === 2, "메타가 한 번 깨지면 다시 부른다");
    assert(retried.ok && retried.draftText.includes("<!-- 사용한 출처") && retried.draftText.includes("https://example.com/b"), "본문 끝에서 뗀 출처 URL이 참고 자료로 간다");
    calls = 0;
    const failed = await buildG2Draft({ keyword: "가", category: null, title: "t", body: GEMINI_BODY, sources: [], verdict: null, imagesSpec: "", runMeta: async () => (++calls, { ok: false, error: "claude 종료 코드 1" }) });
    assert(!failed.ok && calls === 2, "두 번 실패하면 포기");

    const now = new Date("2026-12-10T03:00:00Z");
    const at = (min: number) => new Date(now.getTime() - min * 60000).toISOString();
    const done: GeminiWrite = { requestedAt: at(30), status: "done", finishedAt: at(1), title: "제미나이 제목", body: GEMINI_BODY, model: "gemini-test" };
    assert(decideWriterPlan({}, now).mode === "claude" && (decideWriterPlan({}, now) as { source: string }).source === "claude", "요청 없음 = Claude(지금 경로)");
    assert(decideWriterPlan({ geminiWrite: { force: true } }, now).mode === "claude", "강제 플래그만(요청 전) = Claude");
    assert(decideWriterPlan({ geminiWrite: { requestedAt: at(10) } }, now).mode === "wait", "대기 중 + 시한 전 = 기다림");
    const exp = decideWriterPlan({ geminiWrite: { requestedAt: at(76), startedAt: at(70) } }, now);
    assert(exp.mode === "claude" && exp.source === "claude-fallback:timeout" && exp.markTimeout?.status === "timeout", "대기 중 + 시한 넘김 = timeout으로 닫고 Claude");
    assert(decideWriterPlan({ geminiWrite: done }, now).mode === "g2", "done = G2");
    const src = (gw: GeminiWrite): string => {
      const p = decideWriterPlan({ geminiWrite: gw }, now);
      return p.mode === "claude" ? p.source : p.mode;
    };
    assert(src({ requestedAt: at(5), status: "failed", failure: "agy" }) === "claude-fallback:agy", "사유 1: agy 실패");
    assert(src({ requestedAt: at(5), status: "failed", failure: "review" }) === "claude-fallback:review", "사유 2: 검수 실패");
    assert(src({ requestedAt: at(80), status: "timeout" }) === "claude-fallback:timeout", "사유 4: 시한 초과");
    assert(src({ requestedAt: at(5), status: "done", body: " " }) === "claude-fallback:agy", "done인데 본문 없음 = agy 실패로");
    const metaFail = await attemptG2Draft(decideWriterPlan({ geminiWrite: done }, now) as Exclude<ReturnType<typeof decideWriterPlan>, { mode: "wait" }>, { keyword: "가", category: null, sources: [], verdict: null, imagesSpec: "", runMeta: async () => ({ ok: true, output: META_JSON(2) }) });
    assert(metaFail.writerSource === "claude-fallback:meta" && metaFail.draft === null, "사유 3: 메타 JSON 실패(1회 재시도 뒤)");
    const g2ok = await attemptG2Draft(decideWriterPlan({ geminiWrite: done }, now) as Exclude<ReturnType<typeof decideWriterPlan>, { mode: "wait" }>, { keyword: "가", category: null, sources: [], verdict: null, imagesSpec: "", runMeta: async () => ({ ok: true, output: META_JSON(5) }) });
    assert(g2ok.writerSource === "gemini-g2" && g2ok.draft?.model === "gemini-test" && parseDraftFile(g2ok.draft.text).title === "제미나이 제목", "G2 성공: 제미나이 제목·모델");
    const claudeOnly = await attemptG2Draft({ mode: "claude", source: "claude" }, { keyword: "가", category: null, sources: [], verdict: null, runMeta: async () => { throw new Error("Claude 경로는 메타를 부르지 않는다"); } });
    assert(claudeOnly.writerSource === "claude" && claudeOnly.draft === null, "스위치 꺼짐 = 메타 호출 없이 Claude(지금 경로)");
    assert(writerSourceLabel("gemini-g2") === "원고: 제미나이" && writerSourceLabel("claude-fallback:timeout") === "원고: Claude(대체: 시한 초과)" && writerSourceLabel(undefined) === null, "뷰어 출처 한 줄");
    console.log("✅ 메타 재시도·대체 사유 네 가지(agy·검수·메타·시한)·스위치 꺼짐 = 지금 경로");
  }

  // ── 8) 맥 폴러 G2 집필 본체 ──
  {
    const requestedAt = "2026-12-10T02:00:00Z";
    const base = (): ArticleJobRow => job({ status: "writing" }, { researchFileContent: RESEARCH, geminiWrite: { requestedAt, kind: "entertainment", topic: "가짜예능", startedAt: "2026-12-10T02:01:00Z", claimId: "c1" } });
    const longBody = "가짜 문장이다. ".repeat(500); // 4,499자(엔터 범위 안, 인물 하한 5,025자 밑)
    const prompts: string[] = [];
    const agy = async (o: { prompt: string }) => (prompts.push(o.prompt), agyOk((prompts.length as number) === 1 ? "보강 노트" : `# 제미나이 제목\n${longBody}`));
    const triggered: string[] = [];
    const notes: string[] = [];
    const common = { runAgyImpl: agy as never, loadExamples: async () => ({ examples: [], missing: [], excludedSamePerson: [] }), triggerWrite: async (id: string) => (triggered.push(id), "queued" as const), notify: async (_j: ArticleJobRow, t: string) => void notes.push(t), model: "gemini-test", extraArgs: [] };

    const s1 = store(base());
    const r1 = await runGeminiWrite(JOB_ID, { claimId: "c1" }, { ...common, findJob: s1.findJob, casUpdate: s1.casUpdate, review: async (i) => ({ body: i.body, review: okReview() }) });
    const gw1 = readGeminiWrite(s1.get().metadata)!;
    assert(r1.status === "done" && gw1.status === "done" && gw1.body?.startsWith("가짜 문장이다.") && gw1.title === "제미나이 제목" && gw1.reviewAttempts === 1, "성공: done + 검수 뒤 본문");
    assert(prompts[1].includes(lengthInstruction(4500)) && !prompts[0].includes("분량은"), "집필 프롬프트에만 분량 한 줄(엔터 4,500자)");
    assert(gw1.targetChars === 4500 && !gw1.lengthWarning && (triggered.length as number) === 1 && (notes.length as number) === 0, "분량 범위 안 = 경고 없음, job-write 깨움, 성공 알림 없음");

    prompts.length = 0;
    let reviews = 0;
    const s2 = store(base());
    const r2 = await runGeminiWrite(JOB_ID, { claimId: "c1" }, { ...common, findJob: s2.findJob, casUpdate: s2.casUpdate, review: async (i) => (++reviews === 1 ? { body: i.body, review: badReview() } : { body: i.body, review: okReview() }) });
    assert(r2.status === "done" && reviews === 2 && readGeminiWrite(s2.get().metadata)?.reviewAttempts === 2, "검수 1회 실패 -> 재시도 성공");

    prompts.length = 0;
    reviews = 0;
    const s3 = store(base());
    const r3 = await runGeminiWrite(JOB_ID, { claimId: "c1" }, { ...common, findJob: s3.findJob, casUpdate: s3.casUpdate, review: async (i) => (++reviews, { body: i.body, review: okReview(0) }) });
    const gw3 = readGeminiWrite(s3.get().metadata)!;
    assert(r3.status === "failed" && gw3.failure === "review" && reviews === 2 && gw3.error?.includes("판정이 0건") && (triggered.length as number) === 3, "검수 판정 0건이 두 번 = review 실패, 그래도 job-write는 깨운다(Claude로)");
    assert(reviewFailureReason(badReview()) === "근거 URL 없음" && reviewFailureReason(okReview()) === null, "검수 실패 판정");
    assert((notes.length as number) === 1 && notes[0].includes("Claude로 넘깁니다"), "실패 알림");

    const s4 = store(base());
    const r4 = await runGeminiWrite(JOB_ID, { claimId: "c1" }, { ...common, findJob: s4.findJob, casUpdate: s4.casUpdate, runAgyImpl: (async () => ({ ok: false, error: "authentication required", authRequired: true, durationMs: 1 })) as never, review: async () => { throw new Error("agy가 실패하면 검수하지 않는다"); } });
    assert(r4.status === "failed" && readGeminiWrite(s4.get().metadata)?.failure === "agy" && (triggered.length as number) === 4, "agy 실패 = failed(agy) + job-write");

    // 늦은 결과: 쓰는 동안 시한 감시가 timeout으로 닫았다
    prompts.length = 0;
    const s5 = store(base());
    let reads = 0;
    const r5 = await runGeminiWrite(JOB_ID, { claimId: "c1" }, {
      ...common,
      findJob: async () => (++reads === 2 ? { ...s5.get(), metadata: { ...(s5.get().metadata as object), geminiWrite: { ...readGeminiWrite(s5.get().metadata), status: "timeout", finishedAt: "x" } } } : s5.get()),
      casUpdate: s5.casUpdate,
      review: async (i) => ({ body: i.body, review: okReview() }),
    });
    assert(r5.status === "discarded" && s5.merges.length === 0 && (triggered.length as number) === 4, "시한 초과로 닫힌 요청의 늦은 결과는 버리고 job-write도 깨우지 않는다");
    prompts.length = 0;
    const s6 = store(base());
    const r6 = await runGeminiWrite(JOB_ID, { claimId: "other" }, { ...common, findJob: s6.findJob, casUpdate: s6.casUpdate, review: async (i) => ({ body: i.body, review: okReview() }) });
    assert(r6.status === "discarded" && s6.merges.length === 0, "다른 폴러가 집은 요청이면 버린다");

    prompts.length = 0;
    const s7 = store(job({ category: "person", status: "writing" }, { researchFileContent: RESEARCH, geminiWrite: { requestedAt } }));
    const r7 = await runGeminiWrite(JOB_ID, {}, { ...common, findJob: s7.findJob, casUpdate: s7.casUpdate, review: async (i) => ({ body: i.body, review: okReview() }) });
    const gw7 = readGeminiWrite(s7.get().metadata)!;
    assert(r7.status === "done" && gw7.targetChars === 6700 && gw7.lengthWarning?.includes("6700") && prompts[1].includes(lengthInstruction(6700)), "인물 6,700자 목표, 짧으면 경고만 남기고 자르지 않는다");
    const s8 = store(job({}, { researchFileContent: RESEARCH, geminiWrite: { requestedAt, status: "timeout" } }));
    assert((await runGeminiWrite(JOB_ID, {}, { ...common, findJob: s8.findJob })).status === "skipped", "이미 닫힌 요청은 건너뜀");
    console.log("✅ 맥 G2 집필(성공·검수 재시도·검수 실패·agy 실패·늦은 결과 버림·분량 목표)");
  }

  // ── 9) 대기열·시한 감시 ──
  {
    const now = new Date("2026-12-10T03:00:00Z");
    const at = (min: number) => new Date(now.getTime() - min * 60000).toISOString();
    assert(pickDueGeminiWrite([{ id: "b", requestedAt: at(5) }, { id: "a", requestedAt: at(9) }, { id: "s", requestedAt: at(20), startedAt: at(19) }, { id: "x", requestedAt: at(80) }], now) === "a", "아무도 안 집은 가장 오래된 것(시한 넘긴 것·진행 중은 제외)");
    assert(pickDueGeminiWrite([], now) === null, "없음");

    const s = store(job({}, { geminiWrite: { requestedAt: at(5) } }));
    const won = await claimGeminiWrite(JOB_ID, { findJob: s.findJob, casUpdate: s.casUpdate, now: () => now, newClaimId: () => "c9" });
    assert(won === "c9" && readGeminiWrite(s.get().metadata)?.startedAt === now.toISOString(), "claim");
    assert((await claimGeminiWrite(JOB_ID, { findJob: s.findJob, casUpdate: s.casUpdate, now: () => now })) === null, "이미 집은 것은 다시 못 집는다");

    // 시한 감시: 하나는 넘김, 하나는 맥이 이미 끝냈다, 하나는 시한 전
    const d = db([
      job({ id: "late" }, { geminiWrite: { requestedAt: at(80), startedAt: at(79) } }),
      job({ id: "raced" }, { geminiWrite: { requestedAt: at(90), status: "done", body: "b" } }),
      job({ id: "fresh" }, { geminiWrite: { requestedAt: at(10) } }),
    ]);
    const triggered: string[] = [];
    const deps = {
      loadRows: async () => [{ id: "late", requestedAt: at(80) }, { id: "raced", requestedAt: at(90) }, { id: "fresh", requestedAt: at(10) }],
      findJob: d.findJob,
      casUpdate: d.casUpdate,
      triggerWrite: async (id: string) => void triggered.push(id),
      now: () => now,
    };
    const noToken = await expireGeminiWrites({ ...deps, canTrigger: () => false });
    assert(noToken.skipped === "no_token" && d.merges.length === 0 && triggered.length === 0, "job-write를 못 깨우는 곳(토큰 없음)에서는 닫지도 않는다");
    const r = await expireGeminiWrites({ ...deps, canTrigger: () => true });
    assert(r.expired.join() === "late" && triggered.join() === "late" && (d.merges.length as number) === 1 && (d.merges[0][1].geminiWrite as GeminiWrite).status === "timeout", "넘긴 것만 timeout + job-write, 맥이 끝낸 것은 건드리지 않는다");
    const again = await expireGeminiWrites({ ...deps, canTrigger: () => true });
    assert(again.expired.length === 0 && (triggered.length as number) === 1, "이미 닫은 것은 다시 깨우지 않는다");
    const broken = await expireGeminiWrites({ ...deps, canTrigger: () => true, loadRows: async () => { throw new Error("db"); } });
    assert(broken.errors.length === 1, "감시는 던지지 않는다");

    // 경합: 세 감시(맥 폴러·watchdog·telegram-update)가 같은 스냅숏을 읽고 동시에 닫으려 한다 -> 깨우기는 한 번
    const race = db([job({ id: "late" }, { geminiWrite: { requestedAt: at(80) } })], 5);
    const fired: string[] = [];
    const raceDeps = { loadRows: async () => [{ id: "late", requestedAt: at(80) }], findJob: race.findJob, casUpdate: race.casUpdate, triggerWrite: async (id: string) => void fired.push(id), now: () => now, canTrigger: () => true };
    const results = await Promise.all([expireGeminiWrites(raceDeps), expireGeminiWrites(raceDeps), expireGeminiWrites(raceDeps)]);
    assert(fired.length === 1 && results.filter((x) => x.expired.length === 1).length === 1 && race.merges.length === 1, `동시 만료 3건 -> job-write 큐 등록 1회(실제 ${fired.length})`);

    // 경합: 맥의 늦은 저장(done)과 시한 감시(timeout)가 같은 스냅숏을 읽었다 -> 한쪽만 이기고 진 쪽은 아무것도 안 쓴다
    const both = db([job({ id: "j" }, { geminiWrite: { requestedAt: at(80), startedAt: at(79), claimId: "c1" } })], 5);
    const [save, close] = await Promise.all([
      transitionGeminiWrite("j", { requestedAt: at(80), claimId: "c1" }, (gw) => ({ ...gw, status: "done", body: "b", finishedAt: now.toISOString() }), { findJob: both.findJob, casUpdate: both.casUpdate }),
      transitionGeminiWrite("j", { requestedAt: at(80), allow: (gw) => isGeminiWriteExpired(gw, now, GEMINI_WRITE_DEADLINE_MS) }, (gw) => timeoutGeminiWrite(gw, now), { findJob: both.findJob, casUpdate: both.casUpdate }),
    ]);
    assert(Number(save.won) + Number(close.won) === 1 && both.merges.length === 1, "저장과 만료 중 하나만 이긴다");
    const loser = save.won ? close : save;
    assert(!loser.won && loser.reason === "closed", "진 쪽은 다시 읽고 '이미 닫힘'으로 물러난다");
    // 다른 키 쓰기가 끼면(updated_at 바뀜) 덮지 않고 다시 읽어 이긴다
    const other = db([job({ id: "k" }, { geminiWrite: { requestedAt: at(80) }, lastError: null })]);
    let interfered = false;
    const wonK = await transitionGeminiWrite("k", { requestedAt: at(80) }, (gw) => timeoutGeminiWrite(gw, now), {
      findJob: other.findJob,
      casUpdate: async (id, e, m) => {
        if (!interfered) {
          interfered = true;
          await other.mergeMetadata(id, { lastError: "다른 러너" });
        }
        return other.casUpdate(id, e, m);
      },
    });
    const kMeta = other.rows.get("k")!.metadata as Record<string, unknown>;
    assert(wonK.won && kMeta.lastError === "다른 러너" && readGeminiWrite(kMeta)?.status === "timeout", "그사이 다른 키 쓰기를 덮지 않는다");
    console.log("✅ 대기열(가장 오래된 1건·claim)·75분 시한 감시(토큰 없음)·조건부 전이(동시 만료 1회 발화·저장 대 만료·다른 키 보존)");
  }

  // ── 10) 맥 폴러 우선순위: geminiWrite > writerTrial > 그림자 ──
  {
    const now = new Date("2026-12-10T03:00:00Z");
    const ran: string[] = [];
    const common = {
      now: () => now,
      isEnabled: () => true,
      isTrialEnabled: () => true,
      loadRows: async () => [{ id: "shadow", shadow: { requestedAt: "2026-12-10T00:00:00Z" } }],
      claim: async () => true,
      run: async (id: string) => (ran.push(`shadow:${id}`), { status: "skipped" as const, reason: "t" }),
      loadTrialRows: async () => [{ id: "trial", shadow: { requestedAt: "2026-12-10T00:00:00Z" } }],
      claimTrial: async () => true,
      runTrial: async (id: string) => (ran.push(`trial:${id}`), { status: "skipped" as const, reason: "t" }),
      claimWrite: async () => "c",
      runWrite: async (id: string) => (ran.push(`write:${id}`), { status: "skipped" as const, reason: "t" }),
    };
    const o1 = await pollGeminiPersonOnce({ ...common, loadWriteRows: async () => [{ id: "write", requestedAt: "2026-12-10T02:50:00Z" }] });
    assert(o1.picked && o1.track === "write" && ran.join() === "write:write", "운영 집필이 가장 먼저");
    const o2 = await pollGeminiPersonOnce({ ...common, loadWriteRows: async () => [] });
    assert(o2.picked && o2.track === "trial" && ran[1] === "trial:trial", "그다음 시험");
    const o3 = await pollGeminiPersonOnce({ ...common, isTrialEnabled: () => false, loadWriteRows: async () => [] });
    assert(o3.picked && o3.track === "shadow" && ran[2] === "shadow:shadow", "마지막이 그림자");
    const o4 = await pollGeminiPersonOnce({ ...common, isEnabled: () => false, isTrialEnabled: () => false, loadWriteRows: async () => [{ id: "w2", requestedAt: "2026-12-10T02:55:00Z" }] });
    assert(o4.picked && o4.track === "write", "운영 집필은 시험·그림자 스위치와 무관하다");
    const o5 = await pollGeminiPersonOnce({ ...common, claimWrite: async () => null, loadWriteRows: async () => [{ id: "w3", requestedAt: "2026-12-10T02:55:00Z" }] });
    assert(o5.picked && o5.status === "lost_claim", "claim을 놓치면 건너뜀");
    console.log("✅ 맥 폴러 우선순위(geminiWrite > writerTrial > 그림자)");
  }

  console.log("\n모든 writer 3단계 테스트 통과");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
