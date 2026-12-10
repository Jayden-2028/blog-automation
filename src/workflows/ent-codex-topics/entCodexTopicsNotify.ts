// Codex 라인 알림 조립. 형식은 기존 라인과 같다(헤더 1통 + 항목별 메시지 + ✍️ Go / ⏭ Pass) - sendKeywordNotification을 그대로 쓴다.
// 다른 점 세 가지: ① 헤더가 "[Codex 제안] …" ② 요약은 Codex가 준 summary(Claude 요약 호출 없음) ③ 점수·seed 줄이 없다.
// Go는 기존 흐름 그대로다 - callback `go:<run_id>:<rank>` → keyword_rankings 행 조회 → article_jobs.

import { ENT_CODEX_HEADER_TITLE } from "../../config/entCodexTopics.js";
import { ENT_CODEX_RUN_KIND } from "../../config/discoveryRunKinds.js";
import type { DiscoveryRunRow } from "../../types/database.js";
import type { KeywordNotificationPayload, SendKeywordNotificationOptions } from "../../types/keywordNotification.js";
import { formatNotificationMessage } from "../keyword-notification/formatNotificationMessage.js";
import type { EntCodexTopic } from "./entCodexTopicsValidate.js";

export const ENT_CODEX_HEADER_DETAIL = "Codex가 블로그 최근 글만 보고 직접 제안한 주제입니다 · 점수·선정 로직 없음";

/** run.metadata.items에서 rank → summary 표를 만든다. */
export function summaryByRank(run: Pick<DiscoveryRunRow, "metadata">): Map<number, string> {
  const items = run.metadata?.items;
  const map = new Map<number, string>();
  if (!Array.isArray(items)) return map;
  for (const item of items) {
    const rank = (item as { rank?: unknown }).rank;
    const summary = (item as { summary?: unknown }).summary;
    if (typeof rank === "number" && typeof summary === "string" && summary.trim()) map.set(rank, summary.trim());
  }
  return map;
}

export function entCodexSendOptions(run: DiscoveryRunRow): SendKeywordNotificationOptions {
  if (run.metadata?.kind !== ENT_CODEX_RUN_KIND) throw new Error(`Codex 라인 run이 아닙니다(run #${run.id})`);
  const summaries = summaryByRank(run);
  return {
    track: "entertainment",
    runId: run.id,
    topN: 10,
    headerTitle: ENT_CODEX_HEADER_TITLE,
    headerDetail: ENT_CODEX_HEADER_DETAIL,
    omitSeedQuery: true,
    summaryOf: (item) => summaries.get(item.rank) ?? null,
  };
}

/** --dry-run 미리보기. 저장 전이라 run id가 없다(0) - 메시지 모양만 확인하는 용도다. */
export function buildPreviewMessages(topics: readonly EntCodexTopic[], now: Date): string[] {
  const payload: KeywordNotificationPayload = {
    run: { id: 0, startedAt: now.toISOString(), seedQueries: [], activeSeedsCount: 0, candidatesCount: 0, clustersCount: 0, categories: ["entertainment"] },
    items: topics.map((topic, index) => ({
      rank: index + 1,
      keyword: topic.keyword,
      headline: topic.headline,
      seedQuery: topic.keyword,
      category: "entertainment",
      totalScore: 0,
      scoreBreakdown: null,
      trendDirection: null,
      summary: topic.summary,
    })),
  };
  return formatNotificationMessage(payload, { headerTitle: ENT_CODEX_HEADER_TITLE, headerDetail: ENT_CODEX_HEADER_DETAIL, omitSeedQuery: true }).map((chunk) => chunk.text);
}
