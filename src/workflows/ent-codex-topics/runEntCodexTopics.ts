// 엔터 주제 제안 Codex 라인 본체(2026-12-10, ENT-CODEX-TOPICS-2026-12.md). 맥미니 launchd가 매일 17:20(KST)에 한 번 띄운다.
//
// 흐름: ① 오늘 이미 보낸 Codex run이 있으면 끝(멱등) ② 저장은 됐는데 못 보낸 run이 있으면 생성은 건너뛰고 발송만
//   ③ RSS로 최근 글 목록 → Codex 제안 10건(격리 실행·웹 검색·30분·1회 재시도) → 검증 → discovery_runs 1행 + keyword_rankings 10행
//   ④ 그날 18시 엔터 run(kind=entertainment, round=evening)이 completed가 되고 3분이 지나면 발송(19:00까지 안 되면 Codex 쪽만)
//   ⑤ Codex가 19:30까지 못 끝내면 실패 알림 1통.
// 모든 외부 접점(Codex·DB·텔레그램·시계)은 deps로 주입한다 - 테스트는 실제 호출 없이 돈다.

import {
  ENT_CODEX_ATTEMPT_TIMEOUT_MS,
  ENT_CODEX_FAIL_DEADLINE_KST,
  ENT_CODEX_MAX_ATTEMPTS,
  ENT_CODEX_POLL_INTERVAL_MS,
  ENT_CODEX_SEND_DEADLINE_KST,
  ENT_CODEX_SETTLE_MS,
} from "../../config/entCodexTopics.js";
import { ENT_CODEX_RUN_KIND, ENTERTAINMENT_RUN_KIND } from "../../config/discoveryRunKinds.js";
import { OPERATING_ROUND } from "../../config/keywordRound.js";
import type { RunHeadlessCodexOptions, RunHeadlessCodexResult } from "../../services/llm/runHeadlessCodex.js";
import type { DiscoveryRunRow, KeywordRankingInsert } from "../../types/database.js";
import { startOfSeoulDay } from "../hot-star/runHotStarCollection.js";
import { buildEntCodexTopicsPrompt, ENT_CODEX_OUTPUT_SCHEMA } from "./entCodexTopicsPrompt.js";
import type { EntCodexRssPost } from "./entCodexTopicsPrompt.js";
import { parseEntCodexTopics } from "./entCodexTopicsValidate.js";
import type { EntCodexTopic } from "./entCodexTopicsValidate.js";

// ---------- 저장 행 모양 ----------

export type EntCodexRunMetadata = {
  kind: typeof ENT_CODEX_RUN_KIND;
  /** 제안 대상 날짜(KST, YYYY-MM-DD). */
  date: string;
  /** rank 순 제안 원본(요약 포함). keyword_rankings.reason에도 같은 요약이 들어간다. */
  items: Array<EntCodexTopic & { rank: number }>;
  attempts: number;
  codexDurationMs: number;
  rssPostCount: number;
  /** 발송 완료 시각(ISO). 있으면 그날 다시 보내지 않는다. */
  sentAt?: string;
};

export function buildEntCodexRunMetadata(input: {
  date: string;
  topics: readonly EntCodexTopic[];
  attempts: number;
  codexDurationMs: number;
  rssPostCount: number;
}): EntCodexRunMetadata {
  return {
    kind: ENT_CODEX_RUN_KIND,
    date: input.date,
    items: input.topics.map((topic, index) => ({ rank: index + 1, ...topic })),
    attempts: input.attempts,
    codexDurationMs: input.codexDurationMs,
    rssPostCount: input.rssPostCount,
  };
}

/** keyword_rankings 10행. 점수 체계가 없는 라인이라 total_score=0·score_breakdown=null, 요약은 reason에 둔다. */
export function buildEntCodexRankingRows(runId: number, topics: readonly EntCodexTopic[]): KeywordRankingInsert[] {
  return topics.map((topic, index) => ({
    run_id: runId,
    keyword_id: null,
    keyword: topic.keyword,
    headline: topic.headline,
    seed_query: topic.keyword,
    category: "entertainment",
    rank: index + 1,
    total_score: 0,
    score_breakdown: null,
    sources: ["codex"],
    reason: topic.summary,
  }));
}

// ---------- 시계·run 판정 ----------

export function kstDateString(now: Date): string {
  return now.toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
}

function kstTimeOfDay(now: Date, at: { hour: number; minute: number }): Date {
  return new Date(startOfSeoulDay(now).getTime() + (at.hour * 60 + at.minute) * 60 * 1000);
}

function runKind(run: DiscoveryRunRow): string | null {
  const kind = run.metadata?.kind;
  return typeof kind === "string" ? kind : null;
}

/** 오늘(KST) 완료된 Codex 라인 run, 최신순. */
export function todaysCodexRuns(runs: readonly DiscoveryRunRow[], now: Date): DiscoveryRunRow[] {
  const since = startOfSeoulDay(now).getTime();
  return runs
    .filter((run) => run.status === "completed" && runKind(run) === ENT_CODEX_RUN_KIND && Date.parse(run.started_at) >= since)
    .sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at));
}

export function isEntCodexRunSent(run: DiscoveryRunRow): boolean {
  return typeof run.metadata?.sentAt === "string";
}

/** 오늘(KST) 18시 엔터 회차(kind=entertainment, round=evening)의 completed run. Codex run과 kind가 달라 섞이지 않는다. */
export function findEveningRunToday(runs: readonly DiscoveryRunRow[], now: Date): DiscoveryRunRow | null {
  const since = startOfSeoulDay(now).getTime();
  return (
    runs
      .filter(
        (run) =>
          run.status === "completed" &&
          runKind(run) === ENTERTAINMENT_RUN_KIND &&
          run.metadata?.round === OPERATING_ROUND &&
          Date.parse(run.started_at) >= since
      )
      .sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at))[0] ?? null
  );
}

// ---------- Codex 생성(재시도·마감) ----------

export type GenerateResult =
  | { ok: true; topics: EntCodexTopic[]; attempts: number; durationMs: number }
  | { ok: false; error: string; attempts: number; durationMs: number };

export async function generateEntCodexTopics(input: {
  prompt: string;
  now: () => Date;
  failDeadline: Date;
  runCodex: (options: RunHeadlessCodexOptions) => Promise<RunHeadlessCodexResult>;
  binary?: string;
  model?: string;
  log?: (line: string) => void;
}): Promise<GenerateResult> {
  const log = input.log ?? (() => {});
  let lastError = "Codex를 실행하지 못했습니다";
  let durationMs = 0;
  let attempts = 0;

  for (let attempt = 1; attempt <= ENT_CODEX_MAX_ATTEMPTS; attempt += 1) {
    const remaining = input.failDeadline.getTime() - input.now().getTime();
    if (remaining < 60_000) {
      lastError = `${lastError} (마감 시각 전에 다시 시도할 시간이 없습니다)`;
      break;
    }
    attempts = attempt;
    const result = await input.runCodex({
      prompt: input.prompt,
      outputSchema: ENT_CODEX_OUTPUT_SCHEMA,
      search: true,
      isolated: true,
      timeoutMs: Math.min(ENT_CODEX_ATTEMPT_TIMEOUT_MS, remaining),
      binary: input.binary,
      model: input.model,
    });
    durationMs += result.durationMs;

    if (!result.ok) {
      lastError = result.error;
      log(`⚠️ Codex ${attempt}/${ENT_CODEX_MAX_ATTEMPTS}회차 실패: ${result.error}`);
      continue;
    }
    const parsed = parseEntCodexTopics(result.data);
    if (!parsed.ok) {
      lastError = `응답 검증 실패: ${parsed.error}`;
      log(`⚠️ Codex ${attempt}/${ENT_CODEX_MAX_ATTEMPTS}회차 ${lastError}`);
      continue;
    }
    return { ok: true, topics: parsed.topics, attempts, durationMs };
  }
  return { ok: false, error: lastError, attempts, durationMs };
}

// ---------- 오케스트레이션 ----------

export type EntCodexRunDeps = {
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  log: (line: string) => void;
  fetchRss: () => Promise<EntCodexRssPost[]>;
  runCodex: (options: RunHeadlessCodexOptions) => Promise<RunHeadlessCodexResult>;
  binary?: string;
  model?: string;
  listRecentRuns: (limit: number) => Promise<DiscoveryRunRow[]>;
  /** run(running) → keyword_rankings → completed까지 저장하고 completed 행을 돌려준다. 실패하면 던진다. */
  saveRun: (input: { startedAt: Date; metadata: EntCodexRunMetadata }) => Promise<DiscoveryRunRow>;
  /** run.metadata.sentAt을 남긴다. */
  markSent: (run: DiscoveryRunRow, sentAt: Date) => Promise<void>;
  /** 엔터 봇으로 헤더 1통 + 항목 10통. sent=false면 발송되지 않은 것이다. */
  sendTopics: (run: DiscoveryRunRow) => Promise<{ sent: boolean; reason?: string }>;
  /** 엔터 봇으로 실패 1통. */
  sendFailure: (text: string) => Promise<void>;
  /** --dry-run 미리보기. DB에 쓰지 않고 발송하지 않는다. */
  preview: (topics: readonly EntCodexTopic[], now: Date) => string[];
};

export type EntCodexRunOptions = {
  dryRun?: boolean;
  /** 18시 엔터 run을 기다리지 않고 바로 보낸다(수동 실행용). */
  noWait?: boolean;
};

export type EntCodexRunResult =
  | { status: "already_sent"; runId: number }
  | { status: "sent"; runId: number; waited: "evening" | "deadline" | "no_wait"; reusedRun: boolean }
  | { status: "dry_run"; topics: EntCodexTopic[]; messages: string[]; promptChars: number }
  | { status: "generation_failed"; error: string; attempts: number }
  | { status: "save_failed"; error: string }
  | { status: "send_failed"; runId: number; error: string };

export function failureMessage(error: string): string {
  return `⚠️ <b>[Codex 제안] 오늘의 주제를 만들지 못했습니다</b>\n${escapeHtml(error).slice(0, 500)}\n오늘은 [기존 파이프라인] 제안만 옵니다.`;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

async function waitForEveningRun(deps: EntCodexRunDeps, sendDeadline: Date): Promise<"evening" | "deadline"> {
  for (;;) {
    let evening: DiscoveryRunRow | null = null;
    try {
      evening = findEveningRunToday(await deps.listRecentRuns(40), deps.now());
    } catch (error) {
      deps.log(`⚠️ 18시 엔터 run 조회 실패(다음 주기에 다시 봅니다): ${error instanceof Error ? error.message : String(error)}`);
    }
    if (evening) {
      const settleAt = Date.parse(evening.completed_at ?? evening.started_at) + ENT_CODEX_SETTLE_MS;
      const wait = settleAt - deps.now().getTime();
      if (wait > 0) {
        deps.log(`18시 엔터 run #${evening.id} 완료 확인 - 알림이 끝나도록 ${Math.ceil(wait / 1000)}초 기다립니다`);
        await deps.sleep(wait);
      }
      return "evening";
    }
    const left = sendDeadline.getTime() - deps.now().getTime();
    if (left <= 0) return "deadline";
    await deps.sleep(Math.min(ENT_CODEX_POLL_INTERVAL_MS, left));
  }
}

/** 손으로 돌릴 때 Codex 시도에 주는 시간(30분 x 2 + 여유). */
export const MANUAL_RUN_BUDGET_MS = 65 * 60 * 1000;

export async function runEntCodexTopics(deps: EntCodexRunDeps, options: EntCodexRunOptions = {}): Promise<EntCodexRunResult> {
  const dryRun = options.dryRun ?? false;
  const start = deps.now();
  const date = kstDateString(start);
  const sendDeadline = kstTimeOfDay(start, ENT_CODEX_SEND_DEADLINE_KST);
  // 19:30 마감은 17:20 정기 실행용이다. 손으로 돌리는 미리보기(--dry-run)·즉시 발송(--no-wait)은 시각과 무관하게
  // 시작부터 Codex 2회 시도분(30분 x 2)+여유를 준다 - 마감이 지난 밤에 돌리면 시도조차 못 하던 문제(12/10 실측).
  const failDeadline =
    dryRun || options.noWait ? new Date(start.getTime() + MANUAL_RUN_BUDGET_MS) : kstTimeOfDay(start, ENT_CODEX_FAIL_DEADLINE_KST);

  // ① 멱등: 오늘 이미 발송한 Codex run이 있으면 끝. ② 저장만 되고 발송 못 한 run은 재사용한다.
  let run: DiscoveryRunRow | null = null;
  if (!dryRun) {
    const existing = todaysCodexRuns(await deps.listRecentRuns(40), start);
    const sent = existing.find(isEntCodexRunSent);
    if (sent) {
      deps.log(`오늘(${date}) 이미 Codex 제안을 보냈습니다(run #${sent.id}) - 건너뜁니다`);
      return { status: "already_sent", runId: sent.id };
    }
    run = existing[0] ?? null;
    if (run) deps.log(`저장만 되고 발송되지 않은 Codex run #${run.id}가 있어 생성은 건너뛰고 발송합니다`);
  }

  let reusedRun = run !== null;
  if (!run) {
    let posts: EntCodexRssPost[] = [];
    try {
      posts = await deps.fetchRss();
    } catch (error) {
      // 목록 없이도 제안은 가능하다(주소만 준다) - 조용히 빈 목록으로 가지 않고 로그에 남긴다.
      deps.log(`⚠️ RSS 읽기 실패 - 최근 글 목록 없이 진행합니다: ${error instanceof Error ? error.message : String(error)}`);
    }
    const prompt = buildEntCodexTopicsPrompt({ today: date, posts });
    const generated = await generateEntCodexTopics({
      prompt,
      now: deps.now,
      failDeadline,
      runCodex: deps.runCodex,
      binary: deps.binary,
      model: deps.model,
      log: deps.log,
    });

    if (!generated.ok) {
      deps.log(`❌ Codex 제안 실패: ${generated.error}`);
      if (!dryRun) await deps.sendFailure(failureMessage(generated.error)).catch((error) => deps.log(`⚠️ 실패 알림 발송 실패: ${String(error)}`));
      return { status: "generation_failed", error: generated.error, attempts: generated.attempts };
    }

    if (dryRun) {
      return { status: "dry_run", topics: generated.topics, messages: deps.preview(generated.topics, deps.now()), promptChars: prompt.length };
    }

    try {
      run = await deps.saveRun({
        startedAt: start,
        metadata: buildEntCodexRunMetadata({
          date,
          topics: generated.topics,
          attempts: generated.attempts,
          codexDurationMs: generated.durationMs,
          rssPostCount: posts.length,
        }),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      deps.log(`❌ Codex run 저장 실패: ${message}`);
      await deps.sendFailure(failureMessage(`저장 실패: ${message}`)).catch(() => {});
      return { status: "save_failed", error: message };
    }
    reusedRun = false;
  }

  // ③ 순서: 18시 엔터 run이 completed가 된 뒤(+정착 시간) 보낸다. 19:00까지 안 되면 Codex 쪽만 보낸다.
  const waited = options.noWait ? "no_wait" : await waitForEveningRun(deps, sendDeadline);
  if (waited === "deadline") deps.log("⚠️ 19:00까지 18시 엔터 run이 completed가 되지 않아 Codex 쪽만 보냅니다");

  try {
    const sent = await deps.sendTopics(run);
    if (!sent.sent) return { status: "send_failed", runId: run.id, error: `발송되지 않았습니다(${sent.reason ?? "unknown"})` };
  } catch (error) {
    return { status: "send_failed", runId: run.id, error: error instanceof Error ? error.message : String(error) };
  }
  await deps.markSent(run, deps.now());
  return { status: "sent", runId: run.id, waited, reusedRun };
}
