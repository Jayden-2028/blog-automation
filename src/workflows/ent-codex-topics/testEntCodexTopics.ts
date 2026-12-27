// 엔터 주제 제안 Codex 라인 테스트(ENT-CODEX-TOPICS-2026-12.md). 실제 Codex·DB·텔레그램을 호출하지 않는다.
// 대상: 프롬프트 원문, JSON 검증, 저장 행 모양, 발송 순서·멱등·실패 알림, kind 격리, 집계, 기존 라인 헤더, Codex 격리 실행 인자.
// 더미 SUPABASE env로 돈다(모듈이 import 시점에 클라이언트를 만든다) - 실제 접속은 일어나지 않는다.
process.env.SUPABASE_URL ??= "http://127.0.0.1:1";
process.env.SUPABASE_SERVICE_ROLE_KEY ??= "dummy-service-role-key";

import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  ENT_CODEX_HEADER_TITLE,
  entCodexTopicsBinary,
  EXISTING_LINE_LABEL,
  labelExistingLineHeader,
} from "../../config/entCodexTopics.js";
import { ENT_CODEX_RUN_KIND, ENTERTAINMENT_RUN_KINDS, isKeywordSelectionRunKind, NOTIFY_ONLY_RUN_KINDS } from "../../config/discoveryRunKinds.js";
import { buildKeywordSelectionCallbackData } from "../../notifications/telegramCallbackData.js";
import { TelegramBot } from "../../notifications/TelegramBot.js";
import type { TelegramCallbackQuery } from "../../notifications/TelegramBot.js";
import { evaluateWatchdogByJob } from "../../jobs/watchdogJob.js";
import { runHeadlessCodex } from "../../services/llm/runHeadlessCodex.js";
import type { RunHeadlessCodexOptions, RunHeadlessCodexResult } from "../../services/llm/runHeadlessCodex.js";
import type { DiscoveryRunRow, KeywordRankingRow } from "../../types/database.js";
import { pickEveningRun } from "../hot-star/runHotStarCollection.js";
import { loadEntertainmentPicksOfDay } from "../keyword-discovery/entertainmentPicksOfDay.js";
import { sendKeywordNotification } from "../keyword-notification/sendKeywordNotification.js";
import { formatNotificationMessage } from "../keyword-notification/formatNotificationMessage.js";
import { compareEntTopics, decisionOf, formatComparison } from "./compareEntTopics.js";
import { parseDays } from "./compareEntTopicsCli.js";
import { buildEntCodexTopicsPrompt, ENT_CODEX_OUTPUT_SCHEMA } from "./entCodexTopicsPrompt.js";
import { rssXmlToPosts } from "./entCodexTopicsRss.js";
import { buildPreviewMessages, entCodexSendOptions, summaryByRank } from "./entCodexTopicsNotify.js";
import { parseEntCodexTopics } from "./entCodexTopicsValidate.js";
import type { EntCodexTopic } from "./entCodexTopicsValidate.js";
import {
  buildEntCodexRankingRows,
  buildEntCodexRunMetadata,
  findEveningRunToday,
  generateEntCodexTopics,
  runEntCodexTopics,
} from "./runEntCodexTopics.js";
import type { EntCodexRunDeps } from "./runEntCodexTopics.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`❌ ${message}`);
}
function eq<T>(actual: T, expected: T, message: string): void {
  assert(JSON.stringify(actual) === JSON.stringify(expected), `${message}\n   기대: ${JSON.stringify(expected)}\n   실제: ${JSON.stringify(actual)}`);
}

const kst = (hhmm: string, date = "2026-12-11"): Date => new Date(`${date}T${hhmm}:00+09:00`);
const makeTopics = (n = 10): EntCodexTopic[] =>
  Array.from({ length: n }, (_, i) => ({ keyword: `주제${i + 1}`, headline: `제목 ${i + 1}`, summary: `요약 ${i + 1}` }));

function makeRun(id: number, startedAt: Date, metadata: Record<string, unknown> | null, overrides: Partial<DiscoveryRunRow> = {}): DiscoveryRunRow {
  return {
    id,
    started_at: startedAt.toISOString(),
    completed_at: startedAt.toISOString(),
    status: "completed",
    candidates_count: 0,
    clusters_count: 0,
    inserted_count: 10,
    error_count: 0,
    source: "naver",
    seed_queries: null,
    metadata,
    created_at: startedAt.toISOString(),
    ...overrides,
  };
}
const eveningRun = (id: number, completedAt: Date): DiscoveryRunRow =>
  makeRun(id, kst("18:00"), { kind: "entertainment", round: "evening" }, { completed_at: completedAt.toISOString() });
const codexRun = (id: number, extra: Record<string, unknown> = {}): DiscoveryRunRow =>
  makeRun(
    id,
    kst("17:30"),
    { ...buildEntCodexRunMetadata({ date: "2026-12-11", topics: makeTopics(), attempts: 1, codexDurationMs: 1000, rssPostCount: 2 }), ...extra },
    { source: "codex" }
  );

// ---------- 가짜 환경 ----------

type Harness = {
  deps: EntCodexRunDeps;
  events: string[];
  clock: { t: number };
  state: { runs: DiscoveryRunRow[]; saved: DiscoveryRunRow | null; sentRunIds: number[]; failures: string[]; codexCalls: RunHeadlessCodexOptions[]; marks: string[]; sendTimes: number[] };
};

function harness(opts: {
  start: Date;
  runs?: DiscoveryRunRow[];
  /** 시각(ms)이 이 값 이후면 18시 엔터 run이 목록에 나타난다. */
  eveningAppearsAt?: Date;
  eveningCompletedAt?: Date;
  codexResults?: RunHeadlessCodexResult[];
  sendResult?: { sent: boolean; reason?: string } | "throw";
  rssFails?: boolean;
}): Harness {
  const events: string[] = [];
  const clock = { t: opts.start.getTime() };
  const state: Harness["state"] = { runs: [...(opts.runs ?? [])], saved: null, sentRunIds: [], failures: [], codexCalls: [], marks: [], sendTimes: [] };
  const codexResults = [...(opts.codexResults ?? [{ ok: true, data: { topics: makeTopics() }, durationMs: 5000 } as RunHeadlessCodexResult])];

  const deps: EntCodexRunDeps = {
    now: () => new Date(clock.t),
    sleep: async (ms) => {
      events.push(`sleep:${Math.round(ms / 1000)}s`);
      clock.t += ms;
    },
    log: () => {},
    fetchRss: async () => {
      events.push("rss");
      if (opts.rssFails) throw new Error("RSS HTTP 500");
      return [{ title: "글 A", link: "https://blog.naver.com/whyissuenow/1", date: "2026-12-10" }];
    },
    runCodex: async (options) => {
      events.push("codex");
      state.codexCalls.push(options);
      clock.t += 5000;
      return codexResults.shift() ?? { ok: false, error: "더 이상 결과 없음", durationMs: 1 };
    },
    listRecentRuns: async () => {
      const list = [...state.runs];
      if (opts.eveningAppearsAt && clock.t >= opts.eveningAppearsAt.getTime()) list.push(eveningRun(900, opts.eveningCompletedAt ?? opts.eveningAppearsAt));
      return list;
    },
    saveRun: async ({ startedAt, metadata }) => {
      events.push("save");
      const run = makeRun(500, startedAt, metadata as unknown as Record<string, unknown>, { source: "codex" });
      state.saved = run;
      state.runs.push(run);
      return run;
    },
    markSent: async (run, sentAt) => {
      events.push("mark");
      state.marks.push(sentAt.toISOString());
      state.runs = state.runs.map((r) => (r.id === run.id ? { ...r, metadata: { ...(r.metadata ?? {}), sentAt: sentAt.toISOString() } } : r));
    },
    sendTopics: async (run) => {
      events.push("send");
      state.sendTimes.push(clock.t);
      if (opts.sendResult === "throw") throw new Error("텔레그램 오류");
      if (opts.sendResult && !opts.sendResult.sent) return opts.sendResult;
      state.sentRunIds.push(run.id);
      return { sent: true };
    },
    sendFailure: async (text) => {
      events.push("failure");
      state.failures.push(text);
    },
    preview: (topics, now) => buildPreviewMessages(topics, now),
  };
  return { deps, events, clock, state };
}

async function main(): Promise<void> {
  console.log("▶ 엔터 주제 제안 Codex 라인 테스트 시작\n");

  // 1) 프롬프트 원문 고정 - 내용 가이드를 슬쩍 넣지 못하게 통째로 비교한다.
  {
    const prompt = buildEntCodexTopicsPrompt({
      today: "2026-12-11",
      posts: [
        { title: "글 제목 A", link: "https://blog.naver.com/whyissuenow/1", date: "2026-12-10" },
        { title: "글 제목 B", link: "https://blog.naver.com/whyissuenow/2", date: "2026-12-09" },
      ],
    });
    const expected = [
      "오늘은 2026-12-11입니다.",
      "아래 블로그에 오늘 새로 올릴 데일리 포스팅 주제 10건을 제안하세요.",
      "최근 글 목록은 이 블로그가 어떤 분야와 독자를 다루는지 파악하는 참고 자료입니다. 이미 올라간 글의 후속편이나 이어 쓰기가 아니라, 오늘 새로 쓸 만한 독립된 주제를 찾으세요. 이미 다룬 주제와 겹치지 않게 합니다.",
      "각 주제가 네이버 모바일 홈판(메인 피드)에 노출될 만한 주제인지 검토하고, 그럴 만한 주제를 추천하세요. summary에 그렇게 판단한 이유를 담습니다.",
      "",
      "블로그: https://blog.naver.com/whyissuenow",
      "",
      "최근 글 목록(날짜 제목 링크):",
      "- 2026-12-10 글 제목 A https://blog.naver.com/whyissuenow/1",
      "- 2026-12-09 글 제목 B https://blog.naver.com/whyissuenow/2",
      "",
      '출력 형식: {"topics": [...]} JSON 하나만 출력합니다. topics는 10개, 각 항목은 {"keyword": 주제어, "headline": 제목 한 줄, "summary": 20자 안팎 한 줄 이유}입니다.',
    ].join("\n");
    eq(prompt, expected, "프롬프트 원문이 고정본과 달라졌다");
    assert(buildEntCodexTopicsPrompt({ today: "2026-12-11", posts: [] }).includes("\n(없음)\n"), "목록이 비면 (없음)");
    eq((ENT_CODEX_OUTPUT_SCHEMA.properties as { topics: { minItems: number; maxItems: number } }).topics.minItems, 10, "스키마가 10건을 강제한다");
    console.log("✅ 프롬프트 원문 고정(날짜·블로그·글 목록·출력 형식만)");
  }

  // 2) RSS 목록 변환(제목·링크·날짜)
  {
    const xml = `<rss><channel><item><title><![CDATA[첫 글]]></title><link>https://blog.naver.com/whyissuenow/224500000001</link><pubDate>Thu, 10 Dec 2026 03:00:00 +0000</pubDate></item><item><title>둘째 글</title><link>https://blog.naver.com/whyissuenow/224500000002</link><pubDate>Wed, 09 Dec 2026 03:00:00 +0000</pubDate></item></channel></rss>`;
    const posts = rssXmlToPosts(xml);
    eq(posts.map((p) => p.title), ["첫 글", "둘째 글"], "RSS 제목");
    eq(posts[0].date, "2026-12-10", "RSS 날짜는 KST 날짜");
    assert(posts[0].link.endsWith("224500000001"), "RSS 링크");
    console.log("✅ RSS 글 목록 변환");
  }

  // 3) JSON 검증
  {
    assert(parseEntCodexTopics({ topics: makeTopics() }).ok, "정상 10건");
    assert(parseEntCodexTopics(makeTopics()).ok, "맨 배열도 받는다");
    assert(!parseEntCodexTopics({ topics: makeTopics(9) }).ok, "9건은 실패");
    assert(!parseEntCodexTopics({ topics: makeTopics(11) }).ok, "11건은 실패");
    assert(!parseEntCodexTopics({}).ok && !parseEntCodexTopics(null).ok && !parseEntCodexTopics("x").ok, "모양이 다르면 실패");
    for (const field of ["keyword", "headline", "summary"] as const) {
      const bad = makeTopics();
      bad[3] = { ...bad[3], [field]: "   " };
      const r = parseEntCodexTopics({ topics: bad });
      assert(!r.ok && r.error.includes("4번"), `${field} 빈 값은 실패`);
    }
    const dup = makeTopics();
    dup[7] = { ...dup[7], keyword: " 주제 1 " }; // "주제1"과 공백 정규화 후 같다
    const dupResult = parseEntCodexTopics({ topics: dup });
    assert(!dupResult.ok && dupResult.error.includes("중복"), "정규화 후 keyword 중복은 실패");
    const missing = makeTopics();
    (missing[0] as Record<string, unknown>).summary = 5;
    assert(!parseEntCodexTopics({ topics: missing }).ok, "문자열이 아니면 실패");
    console.log("✅ JSON 검증(정확히 10건·빈 값·keyword 중복)");
  }

  // 4) 저장 행 모양
  {
    const rows = buildEntCodexRankingRows(77, makeTopics());
    eq(rows.length, 10, "10행");
    eq(rows.map((r) => r.rank), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], "rank 1~10");
    const r = rows[2];
    eq([r.run_id, r.keyword, r.headline, r.seed_query, r.category, r.total_score, r.score_breakdown, r.reason], [77, "주제3", "제목 3", "주제3", "entertainment", 0, null, "요약 3"], "행 모양(seed_query=keyword·점수 0·요약은 reason)");
    const meta = buildEntCodexRunMetadata({ date: "2026-12-11", topics: makeTopics(), attempts: 2, codexDurationMs: 9, rssPostCount: 3 });
    eq([meta.kind, meta.date, meta.items.length, meta.items[0].rank, meta.attempts], ["entertainment-codex", "2026-12-11", 10, 1, 2], "run metadata");
    eq(summaryByRank(codexRun(1)).get(4), "요약 4", "metadata.items에서 요약 복원");
    console.log("✅ 저장 행 모양(discovery_runs metadata + keyword_rankings 10행)");
  }

  // 5) kind 격리
  {
    assert(NOTIFY_ONLY_RUN_KINDS.includes(ENT_CODEX_RUN_KIND), "NOTIFY_ONLY_RUN_KINDS에 등록");
    assert(!isKeywordSelectionRunKind(ENT_CODEX_RUN_KIND), "수동 재발송(자동 선택) 재료에서 제외");
    assert(isKeywordSelectionRunKind("entertainment") && isKeywordSelectionRunKind(undefined), "기존 kind는 그대로 재료");
    assert(!ENTERTAINMENT_RUN_KINDS.includes(ENT_CODEX_RUN_KIND), "엔터 선점 kind 목록에 섞이지 않는다");

    const codex = codexRun(10);
    const evening = eveningRun(11, kst("18:05"));
    assert(pickEveningRun([codex], kst("19:10")) === null, "hot-star 18시 run 선택에 Codex run이 안 잡힌다");
    assert(findEveningRunToday([codex], kst("19:10")) === null, "Codex 순서 판정에도 자기 run은 안 잡힌다");
    eq(findEveningRunToday([codex, evening], kst("19:10"))?.id, 11, "18시 run만 잡힌다");
    const noon = makeRun(12, kst("13:00"), { kind: "entertainment", round: "noon" });
    assert(findEveningRunToday([noon], kst("19:10")) === null, "다른 회차는 18시 run이 아니다");
    const yesterdayEvening = makeRun(13, kst("18:00", "2026-12-10"), { kind: "entertainment", round: "evening" });
    assert(findEveningRunToday([yesterdayEvening], kst("17:30")) === null, "어제 18시 run은 오늘 기준이 아니다");
    const runningEvening = makeRun(14, kst("18:00"), { kind: "entertainment", round: "evening" }, { status: "running" });
    assert(findEveningRunToday([runningEvening], kst("18:30")) === null, "completed가 아니면 안 잡힌다");

    // watchdog: 감시 대상이 아닌 kind는 판정에 영향이 없다 - Codex run만 있으면 엔터 18시는 "안 돌았다"로 남는다.
    const verdict = evaluateWatchdogByJob([codex], kst("19:30"));
    const entCheck = verdict.checks.find((c) => c.job.kind === "entertainment");
    assert(entCheck && !entCheck.verdict.ok, "Codex run이 엔터 18시 watchdog 판정을 대신하지 않는다");
    // 선점 목록: Codex 제안은 엔터가 집은 것으로 치지 않는다.
    const picks = await loadEntertainmentPicksOfDay(kst("19:10"), { listRuns: async () => [codex], listRankings: async () => [{ keyword: "주제1" } as KeywordRankingRow] });
    eq(picks, { keywords: [], people: [] }, "사회 리포트 선점 목록에 Codex 제안이 안 섞인다");
    console.log("✅ kind 격리(수동 재발송·hot-star·watchdog·선점·18시 판정)");
  }

  // 6) Codex 생성 - 재시도·마감
  {
    const ok = { ok: true, data: { topics: makeTopics() }, durationMs: 10 } as const;
    const calls: RunHeadlessCodexOptions[] = [];
    const base = { prompt: "P", now: () => kst("17:20"), failDeadline: kst("19:30") };

    const r1 = await generateEntCodexTopics({ ...base, runCodex: async (o) => (calls.push(o), calls.length === 1 ? { ok: false, error: "죽음", durationMs: 1 } : ok) });
    assert(r1.ok && r1.attempts === 2, "1회 실패 → 재시도로 성공");
    assert(calls.every((c) => c.isolated === true && c.search === true && c.timeoutMs === 30 * 60 * 1000), "격리·웹 검색·30분 상한");

    const r2 = await generateEntCodexTopics({ ...base, runCodex: async () => ({ ok: true, data: { topics: makeTopics(9) }, durationMs: 1 }) });
    assert(!r2.ok && r2.attempts === 2 && r2.error.includes("검증"), "검증 실패는 재시도 후 실패");

    let n = 0;
    const r3 = await generateEntCodexTopics({ ...base, runCodex: async () => ((n += 1), { ok: false, error: "x", durationMs: 1 }) });
    assert(!r3.ok && n === 2, "재시도는 1회만(총 2회)");

    const late: RunHeadlessCodexOptions[] = [];
    await generateEntCodexTopics({ prompt: "P", now: () => kst("19:00"), failDeadline: kst("19:30"), runCodex: async (o) => (late.push(o), { ok: false, error: "x", durationMs: 1 }) });
    assert(late[0].timeoutMs === 30 * 60 * 1000, "마감까지 30분 남으면 30분 상한");
    const tight: RunHeadlessCodexOptions[] = [];
    await generateEntCodexTopics({ prompt: "P", now: () => kst("19:10"), failDeadline: kst("19:30"), runCodex: async (o) => (tight.push(o), { ok: false, error: "x", durationMs: 1 }) });
    assert(tight[0].timeoutMs === 20 * 60 * 1000, "마감까지 20분 남으면 상한이 20분으로 줄어든다");
    const none = await generateEntCodexTopics({ prompt: "P", now: () => new Date(kst("19:29").getTime() + 30_000), failDeadline: kst("19:30"), runCodex: async () => ok });
    assert(!none.ok && none.attempts === 0, "마감 1분 전이면 시작하지 않는다");
    console.log("✅ Codex 생성(1회 재시도·검증 실패 재시도·마감 안으로 상한 축소)");
  }

  // 7) Codex 격리 실행 인자 - 가짜 codex 바이너리로 runHeadlessCodex를 실제로 돌려 본다
  {
    const dir = mkdtempSync(join(tmpdir(), "ent-codex-test-"));
    const fake = join(dir, "fake-codex.sh");
    writeFileSync(fake, `#!/bin/sh\nprintf '%s\\n' "$@" > "$FAKE_ARGS"\npwd > "$FAKE_CWD"\ncat > "$FAKE_STDIN"\necho '${JSON.stringify({ topics: makeTopics() })}'\n`);
    chmodSync(fake, 0o755);
    process.env.FAKE_ARGS = join(dir, "args.txt");
    process.env.FAKE_CWD = join(dir, "cwd.txt");
    process.env.FAKE_STDIN = join(dir, "stdin.txt");

    const h = harness({ start: kst("17:20") });
    const result = await runEntCodexTopics(
      { ...h.deps, runCodex: runHeadlessCodex, binary: fake, model: "m-test" },
      { dryRun: true }
    );
    assert(result.status === "dry_run", `가짜 codex로 dry-run 성공해야 한다(${JSON.stringify(result).slice(0, 200)})`);
    const args = readFileSync(process.env.FAKE_ARGS, "utf8").split("\n").filter(Boolean);
    for (const flag of ["--ignore-user-config", "--skip-git-repo-check", "tools.web_search=true", "read-only", "--ephemeral"]) assert(args.includes(flag), `codex 인자에 ${flag}`);
    assert(args[args.indexOf("-m") + 1] === "m-test", "모델 지정 시에만 -m");
    const cwd = readFileSync(process.env.FAKE_CWD, "utf8").trim();
    assert(!cwd.startsWith(process.cwd()) && !cwd.includes("blog-automation"), `저장소 밖 임시 작업장에서 실행(cwd=${cwd})`);
    const stdin = readFileSync(process.env.FAKE_STDIN, "utf8");
    assert(stdin.startsWith("오늘은 ") && stdin.includes("https://blog.naver.com/whyissuenow"), "프롬프트는 stdin으로 들어간다");

    // 바이너리 해석: ENT_CODEX_TOPICS_CLI_PATH > WRITER_TRIAL_CODEX_CLI_PATH
    eq(entCodexTopicsBinary({ ENT_CODEX_TOPICS_CLI_PATH: "/a/codex", WRITER_TRIAL_CODEX_CLI_PATH: "/b/codex" }), "/a/codex", "전용 변수가 우선");
    eq(entCodexTopicsBinary({ WRITER_TRIAL_CODEX_CLI_PATH: "/b/codex" }), "/b/codex", "없으면 writer-trial 변수");
    eq(entCodexTopicsBinary({ ENT_CODEX_TOPICS_CLI_PATH: "  " }), undefined, "둘 다 비면 undefined(기존 해석)");
    console.log("✅ Codex 격리 실행(--ignore-user-config·웹 검색·저장소 밖 cwd·stdin 프롬프트·바이너리 해석)");
  }

  // 8) 발송 순서 - 18시 run이 completed가 된 뒤(+3분)에 보낸다
  {
    const h = harness({ start: kst("17:20"), eveningAppearsAt: kst("18:06"), eveningCompletedAt: kst("18:06") });
    const result = await runEntCodexTopics(h.deps);
    assert(result.status === "sent" && result.waited === "evening" && !result.reusedRun, `정상 발송(${JSON.stringify(result)})`);
    assert(h.events.indexOf("save") < h.events.indexOf("send") && h.events.indexOf("send") < h.events.indexOf("mark"), `순서 rss→codex→save→send→mark: ${h.events.join(",")}`);
    assert(h.state.sendTimes[0] >= kst("18:09").getTime(), "18시 run completed + 3분 뒤에 발송");
    assert(h.state.sendTimes[0] < kst("18:10").getTime(), "그보다 오래 끌지 않는다");
    assert(h.state.failures.length === 0, "실패 알림 없음");
    assert(h.state.codexCalls.length === 1 && h.state.codexCalls[0].isolated === true, "Codex 1회");
    assert(h.state.saved?.metadata?.kind === ENT_CODEX_RUN_KIND, "저장된 run kind");
    console.log("✅ 발송 순서(18시 run completed + 3분 뒤)");
  }

  // 9) 19:00까지 18시 run이 없으면 Codex 쪽만 그대로 보낸다
  {
    const h = harness({ start: kst("17:20") });
    const result = await runEntCodexTopics(h.deps);
    assert(result.status === "sent" && result.waited === "deadline", "19:00 폴백");
    assert(Math.abs(h.state.sendTimes[0] - kst("19:00").getTime()) < 1000, "정확히 19:00에 보낸다");
    console.log("✅ 19:00 폴백(Codex 쪽만 발송)");
  }

  // 10) 멱등 - 오늘 이미 보낸 run이 있으면 Codex도 발송도 하지 않는다
  {
    const h = harness({ start: kst("17:20"), runs: [codexRun(300, { sentAt: kst("18:12").toISOString() })] });
    const result = await runEntCodexTopics(h.deps);
    eq(result, { status: "already_sent", runId: 300 }, "이미 발송");
    assert(h.state.codexCalls.length === 0 && h.state.sentRunIds.length === 0 && !h.events.includes("save"), "Codex·저장·발송 모두 건너뜀");
    // 어제 발송분은 오늘을 막지 않는다
    const yesterday = makeRun(301, kst("17:30", "2026-12-10"), { ...(codexRun(301).metadata as object), sentAt: kst("18:12", "2026-12-10").toISOString() });
    const h2 = harness({ start: kst("17:20"), runs: [yesterday], eveningAppearsAt: kst("18:00") });
    const r2 = await runEntCodexTopics(h2.deps);
    assert(r2.status === "sent", "어제 발송분은 오늘을 막지 않는다");
    console.log("✅ 멱등(오늘 발송분 있으면 건너뜀, 어제분은 무관)");
  }

  // 11) 저장만 되고 발송 못 한 run은 재사용(Codex 재호출 없음)
  {
    const h = harness({ start: kst("18:30"), runs: [codexRun(310)], eveningAppearsAt: kst("18:00"), eveningCompletedAt: kst("18:05") });
    const result = await runEntCodexTopics(h.deps);
    assert(result.status === "sent" && result.runId === 310 && result.reusedRun, "재사용 발송");
    assert(h.state.codexCalls.length === 0 && !h.events.includes("save"), "Codex 재호출·재저장 없음");
    console.log("✅ 저장 후 미발송 run 재사용");
  }

  // 12) 실패 알림 - Codex 두 번 다 실패
  {
    const fail: RunHeadlessCodexResult = { ok: false, error: "codex 종료 코드 1", durationMs: 1 };
    const h = harness({ start: kst("17:20"), codexResults: [fail, fail] });
    const result = await runEntCodexTopics(h.deps);
    assert(result.status === "generation_failed" && result.attempts === 2, "생성 실패");
    assert(h.state.failures.length === 1 && h.state.failures[0].includes("[Codex 제안]") && h.state.failures[0].includes("codex 종료 코드 1"), "실패 알림 정확히 1통");
    assert(!h.events.includes("save") && !h.events.includes("send") && !h.events.includes("mark"), "저장·발송 없음");
    // 마감(19:30) 직전 시작 - 시도조차 못 하고 실패 알림
    const late = harness({ start: new Date(kst("19:29").getTime() + 30_000) });
    const lr = await runEntCodexTopics(late.deps);
    assert(lr.status === "generation_failed" && late.state.failures.length === 1 && late.state.codexCalls.length === 0, "마감 직전 시작 → Codex 없이 실패 알림");
    console.log("✅ 실패 알림 1통(2회 실패 / 마감 직전)");
  }

  // 13) 발송 실패는 sentAt을 남기지 않는다(다음 실행이 재사용)
  {
    const h = harness({ start: kst("17:20"), sendResult: "throw", eveningAppearsAt: kst("18:00") });
    const result = await runEntCodexTopics(h.deps);
    assert(result.status === "send_failed" && !h.events.includes("mark"), "발송 예외 → mark 없음");
    const h2 = harness({ start: kst("17:20"), sendResult: { sent: false, reason: "no_data" }, eveningAppearsAt: kst("18:00") });
    const r2 = await runEntCodexTopics(h2.deps);
    assert(r2.status === "send_failed" && !h2.events.includes("mark"), "sent=false → mark 없음");
    console.log("✅ 발송 실패 시 발송 완료 표식을 남기지 않는다");
  }

  // 14) RSS 실패는 빈 목록으로 진행, --no-wait는 기다리지 않음
  {
    const h = harness({ start: kst("17:20"), rssFails: true });
    const result = await runEntCodexTopics(h.deps, { noWait: true });
    assert(result.status === "sent" && result.waited === "no_wait" && !h.events.some((e) => e.startsWith("sleep")), "no-wait는 sleep 없음");
    assert(h.state.codexCalls[0].prompt.includes("(없음)"), "RSS 실패 시 빈 목록으로 진행");
    console.log("✅ RSS 실패 진행 · --no-wait");
  }

  // 15) --dry-run: DB 쓰기·발송 없음
  {
    const h = harness({ start: kst("17:20") });
    const deps: EntCodexRunDeps = {
      ...h.deps,
      listRecentRuns: async () => {
        throw new Error("dry-run은 DB를 읽지 않는다");
      },
    };
    const result = await runEntCodexTopics(deps, { dryRun: true });
    assert(result.status === "dry_run", "dry-run 결과");
    assert(!h.events.includes("save") && !h.events.includes("send") && !h.events.includes("mark") && !h.events.includes("failure"), "저장·발송·표식·실패알림 없음");
    assert(result.messages.length === 11 && result.messages[0].includes("[Codex 제안] 오늘의 엔터 주제 10"), "헤더 1 + 항목 10 미리보기");
    // dry-run에서 Codex가 실패해도 알림은 가지 않는다
    const fail: RunHeadlessCodexResult = { ok: false, error: "x", durationMs: 1 };
    const hf = harness({ start: kst("17:20"), codexResults: [fail, fail] });
    const rf = await runEntCodexTopics(hf.deps, { dryRun: true });
    assert(rf.status === "generation_failed" && hf.state.failures.length === 0, "dry-run 실패는 알림 없음");
    // 19:30 마감이 지난 밤에도 손으로 돌린 미리보기는 Codex를 실제로 시도한다(12/10 실측: 자정에 시도 0회로 실패)
    const night = harness({ start: kst("23:58") });
    const rn = await runEntCodexTopics({ ...night.deps, listRecentRuns: async () => [] }, { dryRun: true });
    assert(rn.status === "dry_run" && night.state.codexCalls.length === 1, "마감 지난 밤의 dry-run도 Codex를 돌린다");
    console.log("✅ --dry-run(DB·텔레그램 접근 없음, 마감 시각과 무관)");
  }

  // 16) 알림 조립 - Claude 요약 없음, 헤더 구분, Go/Pass 콜백
  {
    const run = codexRun(321);
    const rows = buildEntCodexRankingRows(run.id, makeTopics());
    const fetchTop = async () => ({
      run: { id: run.id, startedAt: run.started_at, seedQueries: [], activeSeedsCount: 0, candidatesCount: 0, clustersCount: 0, categories: ["entertainment"] },
      items: rows.map((r) => ({ rank: r.rank, keyword: r.keyword, headline: r.headline ?? null, seedQuery: r.seed_query ?? null, category: r.category ?? null, totalScore: 0, scoreBreakdown: null, trendDirection: null, summary: null })),
    });
    let claudeCalled = false;
    const result = await sendKeywordNotification({ ...entCodexSendOptions(run), dryRun: true }, { fetchTop, generateSummaries: async () => ((claudeCalled = true), []) });
    assert(!claudeCalled, "Claude 요약 호출 없음");
    assert(result.reason === "dry_run" && result.messages.length === 11, "헤더 1 + 항목 10");
    assert(result.messages[0].includes("[Codex 제안] 오늘의 엔터 주제 10") && result.messages[0].includes(`run #${run.id}`), "Codex 헤더");
    assert(!result.messages[0].includes("Seed 0개"), "수집 통계 줄 대신 Codex 안내");
    assert(result.messages[1].includes("요약 1") && !result.messages[1].includes("seedQuery"), "Codex summary 사용 · seed 줄 없음");
    assert(result.payload?.items.every((item, i) => item.summary === `요약 ${i + 1}`), "payload 요약이 Codex summary");
    assert(ENT_CODEX_HEADER_TITLE.includes("[Codex 제안] 오늘의 엔터 주제 10"), "헤더 상수");
    // 기본 동작은 그대로(옵션 없이 부르면 기존 모양)
    const legacy = formatNotificationMessage({ run: { id: 1, startedAt: kst("18:00").toISOString(), seedQueries: [], activeSeedsCount: 3, candidatesCount: 40, clustersCount: 5, categories: ["entertainment"] }, items: [{ rank: 1, keyword: "k", headline: null, seedQuery: "s", category: "entertainment", totalScore: 1, scoreBreakdown: null, trendDirection: null, summary: null }] });
    assert(legacy[0].text.includes("Seed 3개 · 후보 40건 · 클러스터 5개") && legacy[1].text.includes("seedQuery: s"), "옵션이 없으면 기존 모양");
    assert(entCodexSendOptions(run).track === "entertainment", "엔터 봇으로 보낸다");
    let threw = false;
    try {
      entCodexSendOptions(eveningRun(1, kst("18:05")));
    } catch {
      threw = true;
    }
    assert(threw, "Codex run이 아니면 거부(기존 라인 run을 Codex 헤더로 보내지 않는다)");
    assert(buildPreviewMessages(makeTopics(), kst("17:20"))[1].includes("주제1"), "미리보기 항목");
    console.log("✅ 알림 조립(Claude 요약 없음·Codex 헤더·seed 줄 없음·기존 모양 유지)");
  }

  // 17) Go/Pass 콜백이 Codex run 행으로 코드 수정 없이 동작하는가
  {
    const run = codexRun(330);
    const [first] = buildEntCodexRankingRows(run.id, makeTopics());
    const ranking: KeywordRankingRow = { id: 1, created_at: kst("17:30").toISOString(), keyword_id: null, trend_score: null, news_score: null, content_score: null, freshness_score: null, cross_source_score: null, click_score: null, trend_direction: null, related_count: 0, latest_published_at: null, headline: null, seed_query: null, category: null, sources: null, score_breakdown: null, reason: null, ...first } as KeywordRankingRow;
    const created: { keyword: string; runId: number; status: string }[] = [];
    const bot = new TelegramBot({
      botToken: "test-token",
      chatId: "1",
      loadRanking: async (runId, rank) => (runId === run.id && rank === 1 ? ranking : null),
      createJob: async (r, status) => {
        created.push({ keyword: r.keyword, runId: r.run_id, status });
        return { job: { id: "job-1", source_run_id: r.run_id, source_rank: r.rank, keyword: r.keyword, headline: r.headline, seed_query: r.seed_query, category: r.category, total_score: r.total_score, score_breakdown: null, status, selected_at: "", selected_via: "telegram", metadata: {}, created_at: "", updated_at: "" }, created: true };
      },
      saveTitles: async () => {},
      generateTitles: async () => ["제목"],
      triggerResearch: () => {},
    });
    const query = (data: string): TelegramCallbackQuery => ({ id: "q", data, message: { message_id: 1, chat: { id: 1 } } });
    const go = await bot.handleCallbackQuery(query(buildKeywordSelectionCallbackData("go", run.id, 1)));
    assert(go.outcome.status === "created" && created[0]?.runId === run.id && created[0].keyword === "주제1" && created[0].status === "selected", `Go → job 생성(${JSON.stringify(go.outcome.status)})`);
    const pass = await bot.handleCallbackQuery(query(buildKeywordSelectionCallbackData("pass", run.id, 1)));
    assert(pass.outcome.status === "passed" || pass.outcome.status === "changed" || pass.outcome.status === "unchanged" || pass.outcome.status === "locked", "Pass도 같은 경로");
    const expired = await bot.handleCallbackQuery(query(buildKeywordSelectionCallbackData("go", run.id, 2)));
    assert(expired.outcome.status === "expired", "없는 rank는 만료");
    console.log("✅ Go/Pass 콜백이 Codex run의 keyword_rankings 행으로 그대로 동작");
  }

  // 18) 기존 라인은 헤더 앞에 [기존 파이프라인]만 붙는다
  {
    assert(labelExistingLineHeader("🎬 <b>엔터 키워드</b>") === "[기존 파이프라인] 🎬 <b>엔터 키워드</b>", "라벨 + 기존 헤더");
    assert(EXISTING_LINE_LABEL === "[기존 파이프라인]", "라벨 문구");
    const source = readFileSync(join(process.cwd(), "src/jobs/entertainmentKeywordJob.ts"), "utf8");
    assert(source.includes("headerTitle: labelExistingLineHeader(formatEntertainmentHeader(round))"), "엔터 job이 라벨을 붙인다");
    console.log("✅ 기존 라인 헤더 라벨");
  }

  // 19) 비교 집계
  {
    const A = kst("18:00", "2026-12-11");
    const existing = makeRun(1, A, { kind: "entertainment", round: "evening" });
    const codex = makeRun(2, kst("17:30"), { kind: "entertainment-codex" });
    const noon = makeRun(3, kst("13:00"), { kind: "entertainment", round: "noon" });
    const hot = makeRun(4, kst("19:00"), { kind: "entertainment-hot-star" });
    const failed = makeRun(5, kst("17:40"), { kind: "entertainment-codex" }, { status: "failed" });
    const ranks = (runId: number, words: string[]) => words.map((keyword, i) => ({ run_id: runId, rank: i + 1, keyword }));
    const rankings = [
      ...ranks(1, ["이찬혁", "악뮤 수현", "송중기", "A4", "A5", "A6", "A7", "A8", "A9", "A10", "A11"]), // 11번째는 안 센다
      ...ranks(2, ["이 찬혁", "C2", "C3", "C4", "C5", "C6", "C7", "C8", "C9", "C10"]),
      ...ranks(3, ["N1"]),
      ...ranks(4, ["H1"]),
      ...ranks(5, ["F1"]),
    ];
    const jobs = [
      { source_run_id: 1, source_rank: 1, status: "published", metadata: {} },
      { source_run_id: 1, source_rank: 2, status: "selected", metadata: {} },
      { source_run_id: 1, source_rank: 3, status: "rejected", metadata: {} },
      { source_run_id: 1, source_rank: 4, status: "rejected", metadata: { rejectedAt: "2026-12-11T10:00:00Z" } },
      { source_run_id: 2, source_rank: 1, status: "writing", metadata: {} },
      { source_run_id: 2, source_rank: 2, status: "rejected", metadata: {} },
      { source_run_id: 3, source_rank: 1, status: "selected", metadata: {} },
    ] as const;
    const result = compareEntTopics({ runs: [existing, codex, noon, hot, failed], rankings, jobs }, 14);
    eq(result.existing, { runs: 1, proposed: 10, go: 3, pass: 1, noResponse: 6, published: 1 }, "기존 라인 집계(11번째·다른 회차 제외, 반려는 Go로)");
    eq(result.codex, { runs: 1, proposed: 10, go: 1, pass: 1, noResponse: 8, published: 0 }, "Codex 집계(failed run 제외)");
    eq(result.overlapTotal, 1, "겹친 주제(공백 정규화)");
    eq(result.overlapByDay[0].date, "2026-12-11", "겹침 날짜");
    const text = formatComparison(result);
    assert(text.includes("기존 파이프라인") && text.includes("Codex") && text.includes("겹친 주제 1건"), "출력 문구");
    eq([decisionOf(undefined), decisionOf({ status: "rejected", metadata: {} }), decisionOf({ status: "approved", metadata: {} })], ["none", "pass", "go"], "결정 분류");
    eq(parseDays(["--days", "7"]), 7, "--days 파싱");
    eq(parseDays([]), 14, "--days 기본 14");
    let bad = false;
    try {
      parseDays(["--days", "0"]);
    } catch {
      bad = true;
    }
    assert(bad, "--days 범위 검사");
    const cli = readFileSync(join(process.cwd(), "src/workflows/ent-codex-topics/compareEntTopicsCli.ts"), "utf8");
    assert(!/\.(insert|update|upsert|delete)\(/.test(cli), "집계 CLI는 읽기 전용(쓰기 호출 없음)");
    console.log("✅ 비교 집계(제안·Go·Pass·무응답·발행·겹침) + 읽기 전용");
  }

  console.log("\n✅ 엔터 주제 제안 Codex 라인 테스트 전부 통과");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
