// writer 2단계 시험 테스트. 실행: npm run test:writer-trial
// 외부 호출 없음 - agy·Codex·Supabase·Telegram·GitHub는 전부 주입한다. (SUPABASE_URL=http://localhost SUPABASE_SERVICE_ROLE_KEY=dummy)
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { isWriterTrialEnabled, writerTrialKindOf, writerTrialReviewModel } from "../../config/writerTrial.js";
import type { RunAgyResult } from "../../services/llm/runAgy.js";
import type { RunHeadlessCodexOptions } from "../../services/llm/runHeadlessCodex.js";
import type { ArticleJobRow } from "../../types/database.js";
import { pollGeminiPersonOnce } from "../../jobs/geminiPersonPollJob.js";
import type { PendingRow } from "../gemini-person/geminiShadowQueue.js";
import type { ManuscriptManifest, ManuscriptTopicEntry } from "../manuscripts/manuscriptManifest.js";
import { renderManuscriptPage } from "../manuscripts/renderManuscriptPage.js";
import { dispatchResearch } from "../research/dispatchResearch.js";
import { applyTrialPick, parseTrialPickRequest } from "./applyTrialPick.js";
import { dispatchWriterTrial } from "./dispatchWriterTrial.js";
import { applyClaims, changeRate, countHedges, parseClaims, reviewManuscript } from "./factReview.js";
import { runWriterTrial } from "./runWriterTrial.js";
import { aggregateTrials, formatReport } from "./writerTrialReport.js";
import { claimWriterTrial, closeExhaustedTrial, pickDueTrial, TRIAL_STALE_START_MS } from "./writerTrialQueue.js";
import { buildG1ResearchPrompt, buildG2SupplementPrompt, buildTrialWritePrompt, lengthInstruction, trialInstruction } from "./writerTrialPrompts.js";
import { trialExampleLogNos } from "./writerTrialExamples.js";
import { readWriterTrial, variantMetrics } from "./writerTrialTypes.js";
import type { TrialVariant, WriterTrial } from "./writerTrialTypes.js";
import { attachWriterTrials, toTrialPageView, trialOrder } from "./writerTrialView.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`❌ ${message}`);
}

const JOB_ID = "11111111-2222-4333-8444-555555555555";

function job(overrides: Partial<ArticleJobRow> = {}, metadata: Record<string, unknown> = {}): ArticleJobRow {
  return {
    id: JOB_ID, source_run_id: 1, source_rank: 1, keyword: "환승연애5", headline: null, seed_query: null, category: "entertainment",
    total_score: null, score_breakdown: null, status: "selected", selected_at: "2026-12-01T00:00:00Z", selected_via: "telegram",
    metadata, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z", ...overrides,
  };
}

async function main(): Promise<void> {
  // ── 1) 스위치·대상 판정 ──
  {
    assert(!isWriterTrialEnabled(undefined) && !isWriterTrialEnabled("") && !isWriterTrialEnabled("false"), "미설정·빈 값·false = 꺼짐");
    assert(isWriterTrialEnabled("true") && isWriterTrialEnabled(" 1 ") && isWriterTrialEnabled("ON"), "true/1/on = 켜짐");
    assert(writerTrialKindOf({ category: "entertainment" }) === "entertainment", "entertainment");
    assert(writerTrialKindOf({ category: "ott" }) === "entertainment", "ott");
    assert(writerTrialKindOf({ category: "person" }) === "person", "person");
    assert(writerTrialKindOf({ category: null, metadata: {} }) === "entertainment", "카테고리 없음 + 기본(엔터) 트랙");
    assert(writerTrialKindOf({ category: null, metadata: { track: "social" } }) === null, "카테고리 없음 + 사회 트랙은 제외");
    assert(writerTrialKindOf({ category: null, metadata: { track: "kscene" } }) === null, "카테고리 없음 + 사용설명서 트랙은 제외");
    assert(writerTrialKindOf({ category: "incident" }) === null && writerTrialKindOf({ category: "kscene" }) === null, "다른 카테고리 제외");
    assert(writerTrialReviewModel("") === "gpt-6-sol" && writerTrialReviewModel("x") === "x", "검수 모델 기본 gpt-6-sol");
    console.log("✅ 스위치·대상 판정");
  }

  // ── 2) 표식(dispatch) ──
  {
    const writes: Record<string, unknown>[] = [];
    const count = (): number => writes.length;
    const run = (j: ArticleJobRow | null, enabled = true) =>
      dispatchWriterTrial(JOB_ID, { isEnabled: () => enabled, findJob: async () => j, mergeMetadata: async (_id, patch) => void writes.push(patch), now: () => new Date("2026-12-01T01:00:00Z") });
    assert((await run(job(), false)).dispatched === false && count() === 0, "스위치 꺼짐이면 표식 없음");
    const ok = await run(job());
    assert(ok.dispatched && count() === 1, "엔터 job 표식");
    const w = (writes[0].writerTrial as WriterTrial);
    assert(w.kind === "entertainment" && w.topic === "환승연애5" && w.requestedAt === "2026-12-01T01:00:00.000Z" && Object.keys(writes[0]).join() === "writerTrial", "새 키 writerTrial 하나만 쓴다");
    assert(!(await run(job({ category: "incident" }))).dispatched, "비대상 제외");
    assert(!(await run(job({ status: "review" }))).dispatched, "selected가 아니면 제외");
    assert(!(await run(job({}, { forceFreshResearch: true }))).dispatched, "재조사 제외");
    assert(!(await run(job({}, { writerTrial: { requestedAt: "x", kind: "entertainment", topic: "t" } }))).dispatched, "멱등");
    assert(!(await run(null)).dispatched, "job 없음");
    const thrown = await dispatchWriterTrial(JOB_ID, { isEnabled: () => true, findJob: async () => { throw new Error("db"); } });
    assert(!thrown.dispatched && thrown.reason === "error", "던지지 않는다");
    // dispatchResearch가 시험 표식을 부른다(기존 그림자와 별개로)
    const called: string[] = [];
    await dispatchResearch(JOB_ID, { provider: "codex", queueLocal: async () => ({ queued: true }), dispatchShadow: async () => { called.push("shadow"); }, dispatchTrial: async (id) => { called.push(`trial:${id}`); } });
    assert(called.join() === `shadow,trial:${JOB_ID}`, "dispatchResearch 호출 지점");
    await dispatchResearch(JOB_ID, { provider: "codex", queueLocal: async () => ({ queued: true }), dispatchShadow: async () => {}, dispatchTrial: async () => { throw new Error("x"); } });
    console.log("✅ 표식 - 스위치·대상·멱등·호출 지점");
  }

  // ── 3) 프롬프트: 지시문 + zero-base ──
  {
    assert(trialInstruction("entertainment", "환승연애5") === "환승연애5 새 소식과 이전 내용, 출연자, 화제, 이슈 총 정리 (원고 글자 상한 없음)", "엔터 지시문");
    assert(trialInstruction("person", "수지") === "수지 최근 소식과 이전 작품 내용, 배역, 화제, 이슈 총 정리 (원고 글자 상한 없음)", "인물 지시문");
    const ex = [{ title: "예시 제목", body: "예시 본문 문단입니다." }];
    const g1r = buildG1ResearchPrompt("entertainment", "환승연애5");
    const g2s = buildG2SupplementPrompt("entertainment", "환승연애5", "운영 조사 파일 본문");
    const w1 = buildTrialWritePrompt({ kind: "entertainment", topic: "환승연애5", researchNotes: "자체 조사 노트", examples: ex });
    const w2 = buildTrialWritePrompt({ kind: "person", topic: "수지", researchNotes: "보강 노트", operationalResearch: "운영 조사 파일 본문", examples: ex });
    // writer 3단계 운영 G2: 지시문에 분량 한 줄만 더 붙는다(공백 포함 약 N자) - 이 한 줄만 대조에서 뺀다.
    const w3 = buildTrialWritePrompt({ kind: "person", topic: "수지", researchNotes: "보강 노트", operationalResearch: "운영 조사 파일 본문", examples: ex, targetChars: 6700 });
    assert(w3.includes(`수지 최근 소식과 이전 작품 내용, 배역, 화제, 이슈 총 정리 ${lengthInstruction(6700)}`) && !w3.includes("상한 없음"), "운영 G2 지시문 = 분량 한 줄");
    assert(g1r.includes("출처 URL을 남겨라") && g2s.includes("부족하거나 빠진 부분만") && g2s.includes("운영 조사 파일 본문"), "G1 조사·G2 보강 프롬프트");
    assert(w1.includes("# 제목") && w1.includes("[발행본 예시 1]") && w1.includes("엔터 글") && !w1.includes("기존 조사"), "G1 집필: 예시, 운영 조사 없음");
    assert(w2.includes("[조사 자료 1 - 기존 조사]") && w2.includes("[조사 자료 2 - 보강 조사]") && w2.includes("인물 글"), "G2 집필: 운영 조사 + 보강");
    assert(!buildTrialWritePrompt({ kind: "entertainment", topic: "a", researchNotes: "n" }).includes("발행본 예시"), "예시 없으면 예시 블록 없음");

    // zero-base 대조(테스트 기존 방식 그대로). 사용자 지시문 한 줄과 내용 자리표시는 대조에서 뺀다.
    const specFiles = ["prompts/research/researcher.md", "prompts/research/person-researcher.md", "prompts/writing/core-rules.md", "prompts/writing/writer.md", "docs/seo-guide.md"];
    for (const dir of ["prompts/writing/style", "prompts/writing/rules"]) for (const name of readdirSync(join(process.cwd(), dir))) specFiles.push(`${dir}/${name}`);
    const strip = (t: string): string => t.replace(trialInstruction("entertainment", "환승연애5"), "").replace(trialInstruction("person", "수지"), "").replace(trialInstruction("person", "수지", 6700), "").replace("운영 조사 파일 본문", "").replace("자체 조사 노트", "").replace("보강 노트", "").replace(/예시 제목|예시 본문 문단입니다\./g, "");
    const prompts = [g1r, g2s, w1, w2, w3].map(strip).join("\n");
    let compared = 0;
    for (const file of specFiles) {
      if (!existsSync(join(process.cwd(), file)) || !statSync(join(process.cwd(), file)).isFile()) continue;
      for (const line of readFileSync(join(process.cwd(), file), "utf-8").split("\n").map((l) => l.trim()).filter((l) => l.length >= 20)) {
        compared += 1;
        assert(!prompts.includes(line), `프롬프트에 규격 문장이 섞였다(${file}): ${line.slice(0, 40)}`);
      }
    }
    assert(compared > 200, `규격 대조 줄 수가 너무 적다(${compared})`);
    for (const banned of ["core-rules", "writer.md", "researcher.md", "금지 표현", "[IMAGE", "이미지", "소제목", "글자", "자 이상", "해요체", "합쇼체"]) {
      assert(!prompts.includes(banned), `프롬프트에 규격 용어가 있다: ${banned}`);
    }
    for (const file of ["writerTrialPrompts.ts", "runWriterTrial.ts", "writerTrialExamples.ts"]) {
      const src = readFileSync(join(process.cwd(), "src/workflows/writer-trial", file), "utf-8");
      for (const line of src.split("\n").filter((l) => /^\s*import\b/.test(l))) assert(!/specFiles|core-rules|writer\.md|researcher|style\/|rules\/|seo|prompts\//.test(line), `${file}가 규격 모듈을 import한다: ${line}`);
      assert(!/readFile(Sync)?\(/.test(src), `${file}가 파일을 읽는다`);
    }
    // 예시 목록: 인물은 기존 기본 5편, 엔터는 env가 있어야 한다
    assert(trialExampleLogNos("person", {}).length === 5 && trialExampleLogNos("entertainment", {}).length === 0, "예시 기본값(엔터는 env 필요)");
    assert(trialExampleLogNos("entertainment", { WRITER_TRIAL_EXAMPLES_ENTERTAINMENT: "1, 2,x" }).join() === "1,2", "엔터 예시 env");
    assert(trialExampleLogNos("person", { WRITER_TRIAL_EXAMPLES_PERSON: "none" }).length === 0, "none = 예시 없음");
    console.log("✅ 프롬프트 - 지시문 두 형태·예시·zero-base 대조 %d줄", compared);
  }

  // ── 4) 사실 검수 ──
  {
    assert(countHedges("확인되지 않았다. 알려졌다. 보도됐다. 그런 말이 있다. 라는 말이 있다") === 4, "단서 문구 세기");
    const body = "첫 문장이다. 2020년에 방영됐다. 그는 음주운전으로 입건됐다. 마지막 문장이다.";
    const claims = [
      { claim: "방영 연도", verdict: "wrong" as const, evidenceUrls: ["https://a"], originalSentence: "2020년에 방영됐다.", replacementSentence: "2021년에 방영됐다.", risky: false },
      { claim: "입건", verdict: "unsupported" as const, evidenceUrls: [], originalSentence: "그는 음주운전으로 입건됐다.", replacementSentence: null, risky: true },
      { claim: "사소한 것", verdict: "unsupported" as const, evidenceUrls: [], originalSentence: "첫 문장이다.", replacementSentence: null, risky: false },
      { claim: "없는 문장", verdict: "wrong" as const, evidenceUrls: [], originalSentence: "본문에 없다.", replacementSentence: "고침.", risky: false },
      { claim: "맞음", verdict: "correct" as const, evidenceUrls: [], originalSentence: null, replacementSentence: null, risky: false },
    ];
    const applied = applyClaims(body, claims);
    assert(applied.body === "첫 문장이다. 2021년에 방영됐다. 마지막 문장이다.", `고침·위험 삭제만 반영(${applied.body})`);
    assert(applied.claims.map((c) => c.applied).join() === "fixed,deleted,none,not_found,none", "적용 결과 표시");
    assert(changeRate(body, body) === 0 && changeRate(body, applied.body) > 0.3, "변경률");
    assert(parseClaims({ claims: [{ claim: "a", verdict: "wrong", evidence_urls: ["u"], original_sentence: "x", replacement_sentence: "y", risky: false }, { verdict: "bogus" }] })?.length === 1, "주장표 파서");
    assert(parseClaims({}) === null && parseClaims(null) === null, "깨진 응답은 null");

    const seen: RunHeadlessCodexOptions[] = [];
    const ok = await reviewManuscript({ title: "t", body }, {
      model: "gpt-6-sol",
      runCodex: async (o) => (seen.push(o), { ok: true, durationMs: 1000, data: { claims: [{ claim: "방영 연도", verdict: "wrong", evidence_urls: ["https://r"], original_sentence: "2020년에 방영됐다.", replacement_sentence: "2021년에 방영된 것으로 알려졌다.", risky: false }] } }),
    });
    assert(seen[0].model === "gpt-6-sol" && seen[0].search === true && seen[0].prompt.includes("단서 문구로 바꾸지 않는다"), "Codex 호출: 모델·웹 검색·단서 금지 지시");
    assert(ok.review.hedgeBefore === 0 && ok.review.hedgeAfter === 1 && ok.review.warnings.some((w) => w.includes("단서 문구")), "단서 문구 증가 경고");
    assert(ok.review.warnings.some((w) => w.includes("변경률")) === (ok.review.changeRate > 0.15), "변경률 경고 일관");
    const big = await reviewManuscript({ title: "t", body: "가나다라마바사 하나." }, { runCodex: async () => ({ ok: true, durationMs: 1, data: { claims: [{ claim: "c", verdict: "wrong", evidence_urls: ["https://r"], original_sentence: "가나다라마바사 하나.", replacement_sentence: "완전히 다른 문장.", risky: false }] } }) });
    assert(big.review.changeRate === 1 && big.review.warnings.some((w) => w.includes("변경률")), "변경률 15% 초과 경고");
    const failed = await reviewManuscript({ title: "t", body }, { runCodex: async () => ({ ok: false, durationMs: 5, error: "codex 종료 코드 1" }) });
    assert(failed.body === body && failed.review.error && failed.review.warnings[0].includes("검수 실패"), "검수 실패는 원고 그대로 + 사유");
    const badShape = await reviewManuscript({ title: "t", body }, { runCodex: async () => ({ ok: true, durationMs: 5, data: { nope: 1 } }) });
    assert(badShape.body === body && Boolean(badShape.review.error), "주장표 모양이 깨지면 실패 처리");
    const noSearch = await reviewManuscript({ title: "t", body }, {
      binary: "/x/codex",
      runCodex: async (o) => (seen.push(o), { ok: true, durationMs: 5, data: { claims: [{ claim: "검색 실패로 검증 못 함", verdict: "unsupported", evidence_urls: [], original_sentence: "2020년에 방영됐다.", replacement_sentence: null, risky: true }] } }),
    });
    assert(noSearch.body === body && noSearch.review.deletedCount === 0 && Boolean(noSearch.review.error) && noSearch.review.error!.includes("근거 URL"), "근거 URL 0건 = 검색 안 된 검수, 반영 안 함");
    assert(seen.at(-1)?.binary === "/x/codex" && seen.at(-1)?.isolated === true, "검수용 codex 바이너리 지정 + 격리 실행");
    const allUnsupported = await reviewManuscript({ title: "t", body }, { runCodex: async () => ({ ok: true, durationMs: 5, data: { claims: [{ claim: "x", verdict: "unsupported", evidence_urls: ["https://r"], original_sentence: "2020년에 방영됐다.", replacement_sentence: null, risky: true }] } }) });
    assert(allUnsupported.body === body && Boolean(allUnsupported.review.error), "맞음·틀림 판정 0건도 검색 안 된 검수로 본다");
    const empty = await reviewManuscript({ title: "t", body }, { runCodex: async () => ({ ok: true, durationMs: 5, data: { claims: [] } }) });
    assert(empty.body === body && !empty.review.error, "주장 0건은 실패가 아니다");
    console.log("✅ 사실 검수 - 고침·위험 삭제·단서/변경률 경고·실패");
  }

  // ── 5) 실행기 ──
  {
    const store: { meta: Record<string, unknown> } = { meta: { researchFileContent: "운영 조사 본문", writerTrial: { requestedAt: "2026-12-01T01:00:00Z", kind: "entertainment", topic: "환승연애5", startedAt: "2026-12-01T01:01:00Z", claimId: "c1", attempts: 1 } } };
    const prompts: string[] = [];
    let n = 0;
    const agyOk = async (o: { prompt: string }): Promise<RunAgyResult> => {
      prompts.push(o.prompt);
      n += 1;
      const text = o.prompt.includes("# 제목") ? `# 제목 ${n}\n\n본문 ${n}번 문장이다. 2020년에 방영됐다.` : `조사 노트 ${n} https://x.example/${n}`;
      return { ok: true, text, model: "gemini-4-carbon-high", usage: { inputTokens: 1, outputTokens: 1, thinkingTokens: 0, cacheReadTokens: 0, totalTokens: 10 }, durationMs: 100, numTurns: 1, conversationId: null };
    };
    const base = {
      isEnabled: () => true,
      findJob: async () => job({}, store.meta),
      mergeMetadata: async (_id: string, patch: Record<string, unknown>) => void Object.assign(store.meta, patch),
      runAgyImpl: agyOk as never,
      loadExamples: async () => ({ examples: [{ logNo: "1", title: "예", body: "예시" }], missing: [] as string[], excludedSamePerson: [] as string[] }),
      reviewDeps: { runCodex: async () => ({ ok: true as const, durationMs: 2000, data: { claims: [{ claim: "연도", verdict: "wrong", evidence_urls: ["https://r"], original_sentence: "2020년에 방영됐다.", replacement_sentence: "2021년에 방영됐다.", risky: false }] } }) },
      hasManifestEntry: async () => true,
      dispatchRefresh: async () => "dispatched" as const,
      pageUrlFor: () => "https://pages.example/#x",
    };
    const notes: string[] = [];
    const res = await runWriterTrial(JOB_ID, {}, { ...base, notify: async (_j, t) => void notes.push(t) });
    assert(res.status === "done" && n === 4, `agy 호출 4회(G1 조사·집필, G2 보강·집필) (${n})`);
    const t = readWriterTrial(store.meta)!;
    assert(t.variants?.g1?.status === "done" && t.variants?.g2?.status === "done" && t.finishedAt && t.claimId === "c1" && t.requestedAt, "두 variant 저장·claim 보존");
    assert(t.variants!.g1!.rawBody!.includes("2020년") && t.variants!.g1!.body!.includes("2021년") && t.variants!.g1!.review!.claims.length === 1, "검수 전·후 원고와 주장표 모두 저장");
    assert(t.metrics?.g1?.wrongBefore === 1 && t.metrics?.g1?.wrongAfter === 0 && t.metrics?.g2?.fixed === 1, "집계용 요약");
    assert(store.meta.researchFileContent === "운영 조사 본문", "다른 metadata 키는 건드리지 않는다");
    assert(prompts[0].includes("출처 URL을 남겨라") && prompts[1].includes("[발행본 예시 1]") && !prompts[1].includes("운영 조사 본문"), "G1은 운영 조사 파일을 받지 않는다");
    assert(prompts[2].includes("운영 조사 본문") && prompts[3].includes("[조사 자료 1 - 기존 조사]"), "G2는 운영 조사 파일을 받는다");
    assert(notes.length === 1 && notes[0].includes("비교 원고 준비됨") && notes[0].includes("2/2"), "완료 알림 한 통");

    // 이미 끝났으면 건너뜀 / force면 다시
    assert((await runWriterTrial(JOB_ID, {}, base)).status === "skipped", "끝난 실행은 건너뜀");
    // 스위치 꺼짐 / 조사 미완
    assert((await runWriterTrial(JOB_ID, {}, { ...base, isEnabled: () => false })).status === "skipped", "스위치 꺼짐");
    const noResearch = await runWriterTrial(JOB_ID, {}, { ...base, findJob: async () => job({}, { writerTrial: { requestedAt: "t", kind: "entertainment", topic: "x" } }) });
    assert(noResearch.status === "skipped" && noResearch.reason.includes("조사"), "운영 조사 전에는 돌지 않는다(G2 전제)");
    assert((await runWriterTrial(JOB_ID, {}, { ...base, findJob: async () => job({ category: "incident" }, store.meta) })).status === "skipped", "비대상 job");

    // 한 variant 실패는 다른 쪽을 막지 않는다 + 선택 기록은 force 시 지워진다
    const store2: { meta: Record<string, unknown> } = { meta: { researchFileContent: "조사", writerTrial: { requestedAt: "t", kind: "entertainment", topic: "주제" } } };
    let calls2 = 0;
    const flaky = async (o: { prompt: string }): Promise<RunAgyResult> => {
      calls2 += 1;
      if (calls2 <= 1) return { ok: false, error: "한도 초과", authRequired: false, durationMs: 5 };
      return agyOk(o);
    };
    const r2 = await runWriterTrial(JOB_ID, {}, { ...base, findJob: async () => job({}, store2.meta), mergeMetadata: async (_i, p) => void Object.assign(store2.meta, p), runAgyImpl: flaky as never });
    const t2 = readWriterTrial(store2.meta)!;
    assert(r2.status === "done" && t2.variants?.g1?.status === "failed" && t2.variants.g1.error === "한도 초과" && t2.variants?.g2?.status === "done", "G1 실패해도 G2는 계속");
    assert(t2.metrics?.g1?.status === "failed", "실패도 요약에 남는다(실패율)");
    const allFail = async (): Promise<RunAgyResult> => ({ ok: false, error: "로그인 필요", authRequired: true, durationMs: 1 });
    const store3: { meta: Record<string, unknown> } = { meta: { researchFileContent: "조사", writerTrial: { requestedAt: "t", kind: "person", topic: "수지" } } };
    const r3 = await runWriterTrial(JOB_ID, {}, { ...base, findJob: async () => job({ category: "person" }, store3.meta), mergeMetadata: async (_i, p) => void Object.assign(store3.meta, p), runAgyImpl: allFail as never, notify: async () => { throw new Error("알림이 나가면 안 된다"); } });
    assert(r3.status === "failed" && readWriterTrial(store3.meta)?.error === "G1·G2 모두 실패" && readWriterTrial(store3.meta)?.finishedAt, "둘 다 실패면 실패로 닫는다(알림 없음)");
    console.log("✅ 실행기 - G1/G2 4호출·검수·저장·부분 실패·전제 조건");
  }

  // ── 6) 대기열·폴러 ──
  {
    const now = new Date("2026-12-01T12:00:00Z");
    const rows: PendingRow[] = [{ id: "a", shadow: { requestedAt: "2026-12-01T01:00:00Z" } }];
    assert(pickDueTrial(rows, now)?.kind === "fresh", "대기 = fresh");
    const running = (min: number): PendingRow[] => [{ id: "a", shadow: { requestedAt: "x", startedAt: new Date(now.getTime() - min * 60000).toISOString(), attempts: 1 } }];
    assert(pickDueTrial(running(60), now) === null, "60분 진행은 아직 진행 중(그림자의 40분 시한이 아니다)");
    assert(pickDueTrial(running(TRIAL_STALE_START_MS / 60000 + 5), now)?.kind === "stale", "90분 넘으면 잔재");
    const ex = pickDueTrial([{ id: "a", shadow: { requestedAt: "x", startedAt: new Date(now.getTime() - 100 * 60000).toISOString(), attempts: 2 } }], now);
    assert(ex?.kind === "exhausted", "두 번 집은 잔재는 닫는다");

    const meta: Record<string, unknown> = { writerTrial: { requestedAt: "t", kind: "entertainment", topic: "x" } };
    const q = { findJob: async () => ({ metadata: meta }), mergeMetadata: async (_i: string, p: Record<string, unknown>) => void Object.assign(meta, p), now: () => now, newClaimId: () => "cid" };
    assert((await claimWriterTrial("a", q)) === true && readWriterTrial(meta)?.claimId === "cid" && readWriterTrial(meta)?.attempts === 1, "claim");
    await closeExhaustedTrial("a", q);
    assert(Boolean(readWriterTrial(meta)?.finishedAt && readWriterTrial(meta)?.error), "exhausted 닫기");
    assert((await claimWriterTrial("a", q)) === false, "끝난 것은 집지 않는다");

    // 폴러: (운영 G2 집필 >) 시험 > 그림자, 스위치 꺼짐이면 시험 안 돎 - writer 3단계에서 시험이 그림자 앞으로 왔다
    const trialCalls: string[] = [];
    const common = { isEnabled: () => true, loadWriteRows: async () => [], loadRows: async () => [] as PendingRow[], now: () => now, loadTrialRows: async () => rows, claimTrial: async () => true, runTrial: async (id: string) => (trialCalls.push(id), { status: "done" as const, trial: {} as WriterTrial }) };
    const o1 = await pollGeminiPersonOnce({ ...common, isTrialEnabled: () => true });
    assert(o1.picked && o1.track === "trial" && trialCalls[0] === "a", "그림자 대기 없으면 시험을 집는다");
    const o2 = await pollGeminiPersonOnce({ ...common, isTrialEnabled: () => false });
    assert(!o2.picked && trialCalls.length === 1, "WRITER_TRIAL 꺼짐이면 시험은 안 돈다");
    const shadowRuns: string[] = [];
    const withShadow = { loadRows: async () => [{ id: "s", shadow: { requestedAt: "2026-12-01T00:00:00Z" } }], claim: async () => true, run: async (id: string) => (shadowRuns.push(id), { status: "skipped" as const, reason: "t" }) };
    const o3 = await pollGeminiPersonOnce({ ...common, ...withShadow, isTrialEnabled: () => true });
    assert(o3.picked && o3.track === "trial" && shadowRuns.length === 0 && (trialCalls.length as number) === 2, "시험이 그림자보다 먼저다(writer 3단계 우선순위)");
    const o3b = await pollGeminiPersonOnce({ ...common, ...withShadow, isTrialEnabled: () => false });
    assert(o3b.picked && o3b.track === "shadow" && shadowRuns[0] === "s", "시험이 없으면 그림자");
    const o4 = await pollGeminiPersonOnce({ ...common, isEnabled: () => false, isTrialEnabled: () => true });
    assert(o4.picked && o4.track === "trial", "PERSON_GEMINI_SHADOW=false여도 시험은 독립으로 돈다");
    const o5 = await pollGeminiPersonOnce({ ...common, isTrialEnabled: () => true, claimTrial: async () => false });
    assert(o5.picked && o5.status === "lost_claim", "claim을 놓치면 건너뜀");
    console.log("✅ 대기열·폴러 - 90분 시한·claim·시험 > 그림자·스위치 독립");
  }

  // ── 7) 뷰어: 블라인드·선택 기록·렌더 ──
  {
    const order = trialOrder(JOB_ID);
    assert([...order].sort().join() === "current,g1,g2" && trialOrder(JOB_ID).join() === order.join(), "순서는 결정적인 순열");
    const orders = new Set(Array.from({ length: 40 }, (_, i) => trialOrder(`job-${i}`).join()));
    assert(orders.size >= 4, `job마다 섞인다(${orders.size}종)`);

    const variant = (extra: Partial<TrialVariant> = {}): TrialVariant => ({
      status: "done", startedAt: "s", finishedAt: "f", durationMs: 90_000, title: "제미나이 제목", rawBody: "원문 문장이다. 2020년.", body: "원문 문장이다. 2021년.",
      review: { model: "gpt-6-sol", durationMs: 1, claims: [{ claim: "연도", verdict: "wrong", evidenceUrls: ["https://r"], originalSentence: "2020년.", replacementSentence: "2021년.", risky: false, applied: "fixed" }], wrongCount: 1, unsupportedCount: 0, fixedCount: 1, deletedCount: 0, hedgeBefore: 0, hedgeAfter: 0, changeRate: 0.1, warnings: [] },
      ...extra,
    });
    const trial: WriterTrial = { requestedAt: "t", kind: "entertainment", topic: "주제", finishedAt: "f", variants: { g1: variant(), g2: variant({ title: "G2 제목", body: "G2 본문이다.", rawBody: "G2 본문이다." }) } };
    const cur = { title: "현행 제목", body: "**소제목**\n현행 본문이다.\n\n[IMAGE: 사진 설명 — 웹 검색]\n\n현행 둘째 문단이다.", imagePrompts: [] };
    const blind = toTrialPageView(JOB_ID, trial, cur)!;
    assert(blind.panes.length === 3 && !blind.revealed && blind.pick === null, "선택 전: 세 편, 라벨 없음");
    const json = JSON.stringify(blind);
    for (const leak of ["현행 원고", "G1", "G2 (", "자체 조사", "우리 조사", "gpt-6-sol", "rawBlocks", "claims", "\"label\""]) assert(!json.includes(leak), `선택 전 페이지 데이터에 라벨·검수 내용이 없다: ${leak}`);
    const curPane = blind.panes[order.indexOf("current")];
    assert(curPane.title === "현행 제목" && !JSON.stringify(curPane.blocks).includes("IMAGE"), "현행 원고는 이미지 마커 없이 글만");
    assert(toTrialPageView(JOB_ID, { ...trial, finishedAt: undefined }, cur) === null && toTrialPageView(JOB_ID, null, cur) === null, "끝나지 않았거나 없으면 null");

    const picked: WriterTrial = { ...trial, pick: { pickedAt: "2026-12-02T00:00:00Z", picked: "g2", viability: { current: "minor", g1: "major", g2: "as_is" }, note: "메모" } };
    const rev = toTrialPageView(JOB_ID, picked, cur)!;
    assert(rev.revealed && rev.pick?.n === order.indexOf("g2") + 1 && rev.pick.note === "메모", "선택 뒤: 선택 번호");
    const g1Pane = rev.panes[order.indexOf("g1")];
    assert(g1Pane.label?.includes("G1") && g1Pane.claims?.[0].applied === "fixed" && g1Pane.rawBlocks && g1Pane.stats?.wrong === 1, "선택 뒤: 라벨·검수 수정 목록·검수 전 원고 공개");
    assert(rev.pick && rev.pick.viability[String(order.indexOf("g1") + 1)] === "major", "발행 가능성은 번호로 매핑");
    const failedTrial: WriterTrial = { ...trial, variants: { g1: { status: "failed", startedAt: "s", finishedAt: "f", durationMs: 1, error: "한도" }, g2: variant() } };
    const fv = toTrialPageView(JOB_ID, failedTrial, cur)!;
    assert(fv.panes.filter((p) => !p.available).length === 1 && fv.panes.find((p) => !p.available)?.error === "한도", "실패한 원고는 사유와 함께 비활성");
    const rf = variant();
    const reviewFailedTrial: WriterTrial = { ...trial, variants: { g1: { ...rf, review: { ...rf.review!, error: "근거 URL 없음" } }, g2: variant({ body: "G2 본문이다.", rawBody: "G2 본문이다." }) } };
    const rfv = toTrialPageView(JOB_ID, reviewFailedTrial, cur)!;
    const rfPane = rfv.panes.find((p) => !p.available);
    assert(rfv.panes.filter((p) => !p.available).length === 1 && rfPane?.error?.includes("사실 검수가 실패") === true && !JSON.stringify(rfv).includes("원문 문장이다"), "검수 실패 원고는 블라인드에 안 보인다");

    // 덧입힘
    const entry = (id: string): ManuscriptTopicEntry => ({ jobId: id, keyword: `k-${id}`, category: "entertainment", date: "2026-12-01", readyAt: "2026-12-01T02:00:00Z", manuscript: { title: "현행 제목", searchDescription: null, slug: null, tags: [], body: cur.body, imagePrompts: [], images: [], filePath: "x" } });
    const manifest: ManuscriptManifest = { topics: [entry(JOB_ID), entry("other")] };
    const attached = await attachWriterTrials(manifest, async () => new Map([[JOB_ID, trial]]));
    assert(attached.topics[0].manuscript.writerTrial?.topic === "주제" && !attached.topics[1].manuscript.writerTrial && !("writerTrial" in manifest.topics[0].manuscript), "시험 job에만 덧입힌다(원본 불변)");
    const bad = await attachWriterTrials(manifest, async () => { throw new Error("db down"); });
    assert(bad === manifest, "로더 실패는 manifest 그대로(배포를 막지 않는다)");

    // 렌더
    const html = renderManuscriptPage(attached, new Date("2026-12-01T03:00:00Z"));
    for (const m of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Function(m[1]);
    assert(html.includes("/api/trial-pick") && html.includes("renderTrial") && html.includes("원고 1·2·3"), "시험 화면·선택 기록 경로가 페이지에 있다");
    const data = JSON.parse(/<script id="manuscript-data" type="application\/json">([\s\S]*?)<\/script>/.exec(html)![1]) as { jobId: string; trial: unknown; gemini: unknown }[];
    assert(data.find((d) => d.jobId === JOB_ID)?.trial && data.find((d) => d.jobId === "other")?.trial === null, "페이지 데이터: 시험 job만 trial");
    assert(!JSON.stringify(data).includes("자체 조사"), "렌더된 페이지 데이터에 선택 전 라벨이 없다");
    const attachedPicked = await attachWriterTrials(manifest, async () => new Map([[JOB_ID, picked]]));
    const htmlPicked = renderManuscriptPage(attachedPicked, new Date("2026-12-01T03:00:00Z"));
    assert(htmlPicked.includes("제미나이 G1 (자체 조사)") && htmlPicked.includes("제미나이 G2 (우리 조사)"), "선택 뒤 페이지에는 라벨이 실린다");
    console.log("✅ 뷰어 - 결정적 섞임·블라인드·선택 뒤 공개·렌더·덧입힘");
  }

  // ── 8) 선택 기록 적용 ──
  {
    const order = trialOrder(JOB_ID);
    const base: WriterTrial = { requestedAt: "t", kind: "entertainment", topic: "x", finishedAt: "f", variants: { g1: { status: "done", startedAt: "s", finishedAt: "f", durationMs: 1, body: "b" }, g2: { status: "failed", startedAt: "s", finishedAt: "f", durationMs: 1, error: "e" } } };
    let state: WriterTrial | null = base;
    let published = 0;
    const pubCount = (): number => published;
    const deps = { loadTrial: async () => state, mergeJobMetadata: async (_id: string, patch: Record<string, unknown>) => void (state = patch.writerTrial as WriterTrial), publishPage: async () => void (published += 1), now: () => new Date("2026-12-02T00:00:00Z") };
    const nOf = (k: string): number => order.indexOf(k as never) + 1;
    const req = parseTrialPickRequest(JSON.stringify({ jobId: JOB_ID, picked: nOf("g1"), viability: { [String(nOf("g1"))]: "minor", [String(nOf("current"))]: "as_is", [String(nOf("g2"))]: "unusable" }, note: " 메모 " }));
    const failedPick = await applyTrialPick({ ...req, picked: nOf("g2") }, deps);
    assert(failedPick.status === "failed" && pubCount() === 0, "만들어지지 않은 원고는 고를 수 없다");
    const ok = await applyTrialPick(req, deps);
    assert(ok.status === "recorded" && state?.pick?.picked === "g1" && state.pick.viability.current === "as_is" && !("g2" in state.pick.viability) && state.pick.note === "메모" && pubCount() === 1, "기록: 번호 -> 라벨 매핑, 실패한 원고 가능성은 버림, 배포 1회");
    assert(state?.variants?.g1?.body === "b" && state?.requestedAt === "t", "기존 writerTrial 내용은 보존");
    assert((await applyTrialPick(req, deps)).status === "failed", "두 번째 기록은 거절");
    state = null;
    assert((await applyTrialPick(req, deps)).status === "failed", "시험 job이 아니면 거절");
    for (const bad of [{ jobId: "x", picked: 1, viability: {} }, { jobId: JOB_ID, picked: 4, viability: {} }, { jobId: JOB_ID, picked: 1, viability: { "1": "zzz" } }]) {
      let threw = false;
      try { parseTrialPickRequest(bad); } catch { threw = true; }
      assert(threw, "잘못된 요청 거절");
    }
    console.log("✅ 선택 기록 - 매핑·한 번만·실패 원고 거절·검증");
  }

  // ── 9) 집계 ──
  {
    const m = (wrongBefore: number, wrongAfter: number, min = 20, status: "done" | "failed" = "done") => ({ status, durationMs: min * 60000, wrongBefore, wrongAfter, unsupported: 0, fixed: wrongBefore - wrongAfter, deleted: 0, hedgeBefore: 0, hedgeAfter: 0, changeRate: 0.05, reviewFailed: false, warningCount: 0 });
    const rows = [
      { jobId: "1", kind: "entertainment", finishedAt: "f", error: null, metrics: { g1: m(2, 0), g2: m(1, 0) }, pick: { picked: "g1" as const, viability: { current: "minor" as const, g1: "as_is" as const, g2: "minor" as const } } },
      { jobId: "2", kind: "person", finishedAt: "f", error: null, metrics: { g1: m(0, 0, 10, "failed"), g2: m(3, 1) }, pick: { picked: "g2" as const, viability: { current: "major" as const, g2: "as_is" as const } } },
      { jobId: "3", kind: "person", finishedAt: null, error: null, metrics: {}, pick: null },
    ];
    const r = aggregateTrials(rows);
    assert(r.jobs === 3 && r.finished === 2 && r.picked === 2 && r.geminiSelectionRate === 1 && r.selectionRate.g1 === 0.5, "선택률");
    assert(r.viability.g1.as_is === 1 && r.viability.current.minor === 1 && r.viability.current.major === 1, "발행 가능성 분포");
    assert(r.perVariant.g1.failed === 1 && r.perVariant.g1.failureRate === 0.5 && r.perVariant.g2.avgWrongBefore === 2 && r.perVariant.g2.avgWrongAfter === 0.5, "실패율·검수 전후 틀린 주장");
    assert(r.perVariant.g1.maxDurationMin === 20 && r.convertSignal === true, "실행 시간·전환 신호");
    assert(formatReport(r).includes("선택률") && formatReport(r).includes("실패율"), "리포트 출력");
    assert(variantMetrics({ status: "done", startedAt: "s", finishedAt: "f", durationMs: 1 }).wrongAfter === 0, "요약(검수 없음)");
    console.log("✅ 집계");
  }

  console.log("\n✅ 전체 통과");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
