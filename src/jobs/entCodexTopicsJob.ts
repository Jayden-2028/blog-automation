// 엔터 주제 제안 Codex 라인 - 맥미니에서만 돈다(Codex CLI·ChatGPT 구독 로그인이 맥미니에 있다). 설계: ENT-CODEX-TOPICS-2026-12.md.
// launchd가 매일 17:20(KST) 한 번 띄우고, 이 프로세스가 18시 엔터 run이 끝날 때까지(최대 19:00) 기다렸다 보낸다.
//
// 실행: npm run job:ent-codex-topics                    (운영 - 생성 → 저장 → 기존 라인 뒤에 발송)
//       npm run job:ent-codex-topics -- --dry-run       (Codex만 돌려 메시지 미리보기. DB 저장·텔레그램 발송 없음)
//       npm run job:ent-codex-topics -- --no-wait       (18시 run을 기다리지 않고 바로 발송 - 수동 1회용)
import "dotenv/config";

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { entCodexTopicsBinary, entCodexTopicsModel } from "../config/entCodexTopics.js";
import { TelegramNotifier } from "../notifications/TelegramNotifier.js";
import { runHeadlessCodex } from "../services/llm/runHeadlessCodex.js";
import { createDiscoveryRun, listRecentDiscoveryRuns, updateDiscoveryRun } from "../services/supabase/repositories/discoveryRunRepository.js";
import { createKeywordRankings } from "../services/supabase/repositories/keywordRankingRepository.js";
import { buildEntCodexRankingRows, runEntCodexTopics } from "../workflows/ent-codex-topics/runEntCodexTopics.js";
import type { EntCodexRunDeps } from "../workflows/ent-codex-topics/runEntCodexTopics.js";
import { fetchEntCodexRssPosts } from "../workflows/ent-codex-topics/entCodexTopicsRss.js";
import { buildPreviewMessages, entCodexSendOptions } from "../workflows/ent-codex-topics/entCodexTopicsNotify.js";
import { sendKeywordNotification } from "../workflows/keyword-notification/sendKeywordNotification.js";
import { acquireSingleInstanceLock } from "./lib/singleInstanceLock.js";

/** 실제 환경 배선. */
export function realEntCodexDeps(): EntCodexRunDeps {
  return {
    now: () => new Date(),
    sleep: (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms)),
    log: (line) => console.log(line),
    fetchRss: () => fetchEntCodexRssPosts(),
    runCodex: (options) => runHeadlessCodex(options),
    binary: entCodexTopicsBinary(),
    model: entCodexTopicsModel(),
    listRecentRuns: (limit) => listRecentDiscoveryRuns(limit),
    // run을 running으로 만들고 행을 넣은 뒤에야 completed로 올린다 - 행 없는 completed run이 생기지 않게(saveRankingHistory와 같은 순서).
    saveRun: async ({ startedAt, metadata }) => {
      const run = await createDiscoveryRun({ started_at: startedAt.toISOString(), status: "running", source: "codex", seed_queries: null, metadata: { ...metadata } });
      try {
        await createKeywordRankings(buildEntCodexRankingRows(run.id, metadata.items));
        return await updateDiscoveryRun(run.id, { completed_at: new Date().toISOString(), status: "completed", inserted_count: metadata.items.length });
      } catch (error) {
        await updateDiscoveryRun(run.id, { status: "failed" }).catch(() => {});
        throw error;
      }
    },
    markSent: async (run, sentAt) => {
      await updateDiscoveryRun(run.id, { metadata: { ...(run.metadata ?? {}), sentAt: sentAt.toISOString() } });
    },
    sendTopics: async (run) => {
      const result = await sendKeywordNotification(entCodexSendOptions(run));
      return { sent: result.sent, reason: result.reason };
    },
    sendFailure: (text) => TelegramNotifier.fromEnv("entertainment").send(text),
    preview: (topics, now) => buildPreviewMessages(topics, now),
  };
}

async function main(): Promise<void> {
  const dryRun = process.argv.includes("--dry-run");
  const noWait = process.argv.includes("--no-wait");

  // 한 번 최대 2시간(Codex 30분 x 2 + 18시 run 대기). 락 stale은 그보다 길게 둔다 - 짧으면 돌고 있는 위에 두 번째가 뜬다.
  const lock = dryRun ? null : acquireSingleInstanceLock(resolve("logs/.ent-codex-topics.lock"), { staleMs: 3 * 60 * 60 * 1000 });
  if (!dryRun && !lock) {
    console.log("[ent-codex-topics] 이미 실행 중입니다 - 건너뜁니다");
    return;
  }
  try {
    console.log(`▶ [ent-codex-topics] ${dryRun ? "dry-run(저장·발송 없음)" : "운영 실행"}${noWait ? " · 18시 run 대기 없음" : ""}`);
    const result = await runEntCodexTopics(realEntCodexDeps(), { dryRun, noWait });
    switch (result.status) {
      case "dry_run":
        console.log(`\n프롬프트 ${result.promptChars}자 · 제안 ${result.topics.length}건 · 메시지 ${result.messages.length}통(실제로는 보내지 않았습니다)`);
        result.messages.forEach((message, index) => console.log(`\n--- ${index + 1}/${result.messages.length} ---\n${message}`));
        break;
      case "sent":
        console.log(`✅ 발송 완료 - run #${result.runId}${result.reusedRun ? " (이전에 저장된 run 재사용)" : ""} · 순서: ${result.waited}`);
        break;
      case "already_sent":
        console.log(`· 건너뜀: 오늘 이미 발송했습니다(run #${result.runId})`);
        break;
      default:
        console.error(`❌ ${result.status}: ${"error" in result ? result.error : ""}`);
        process.exitCode = 1;
    }
  } finally {
    lock?.release();
  }
}

// 테스트가 이 파일을 import해도 돌지 않게 한다.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`❌ [ent-codex-topics] ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  });
}
