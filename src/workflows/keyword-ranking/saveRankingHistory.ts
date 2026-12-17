// ranking 실행 이력을 discovery_runs / keyword_rankings 테이블에 저장한다.
// 주의: 이 테이블들은 supabase/migrations/20260824120000_keyword_ranking_history.sql로 정의되어 있지만
// 그 migration을 실제 DB에 적용하기 전까지는 존재하지 않는다. keyword_rankings.headline / seed_query
// 컬럼은 supabase/migrations/20260825090000_keyword_rankings_headline_seed_query.sql에서 추가되며,
// 이 migration을 적용하기 전까지는 아래 insert가 알 수 없는 컬럼 오류로 실패한다. 두 경우 모두
// runKeywordRanking()의 핵심 결과(랭킹 목록)는 항상 정상적으로 반환되어야 하므로, 여기서 발생하는
// 오류는 밖으로 던지지 않고 결과 객체(persisted/error)로만 알린다.

//
// 2026-12-17: 일시 오류면 다시 시도한다. 그날 18시 엔터 수집의 discovery_runs insert 한 번이 HTTP 522로
// 실패해 run 기록·Go/Pass 알림이 통째로 빠졌다(그날 Supabase 5xx는 그 1건뿐). 판정·간격은 워크플로 발화
// 재시도와 같다(2·6·12초, 연결 실패·408·429·5xx만). insert는 멱등이 아니므로 **다시 넣기 전에 서버에
// 이미 들어갔는지 확인한다** - 응답만 못 받은 경우 다시 넣으면 run이나 순위 행이 두 벌이 된다.

import { DISPATCH_RETRY_DELAYS_MS } from "../../services/github/dispatchWorkflow.js";
import {
  createDiscoveryRun,
  findDiscoveryRunByStart,
  updateDiscoveryRun,
} from "../../services/supabase/repositories/discoveryRunRepository.js";
import {
  countKeywordRankingsByRun,
  createKeywordRankings,
} from "../../services/supabase/repositories/keywordRankingRepository.js";
import {
  isTransientSupabaseError,
  summarizeErrorValue,
} from "../../services/supabase/supabaseRequestError.js";
import type { DiscoveryRunRow } from "../../types/database.js";
import type { RankedKeyword } from "../../types/keywordScoring.js";

export type SaveRankingHistoryInput = {
  startedAt: Date;
  /** 이 run에 사용된 seed 검색어 목록. discovery_runs.seed_queries에 저장된다. */
  seedQueries: string[];
  /** discovery_runs.source. 기본 'naver'. */
  source?: string;
  /** 기타 실행 옵션(예: displayPerQuery, trendRangeDays 등). discovery_runs.metadata에 저장된다. */
  metadata?: Record<string, unknown> | null;
  candidatesCount: number;
  clustersCount: number;
  /** naver API 수집/트렌드 조회 단계에서 발생한 오류 개수. discovery_runs.error_count에 기록한다. */
  errorCount: number;
  ranked: RankedKeyword[];
};

export type SaveRankingHistoryResult = {
  runId: number | null;
  persisted: boolean;
  error?: string;
};

/** 저장소 함수 묶음. 테스트가 가짜를 주입한다. */
export type SaveRankingHistoryRepo = {
  createDiscoveryRun: typeof createDiscoveryRun;
  findDiscoveryRunByStart: typeof findDiscoveryRunByStart;
  updateDiscoveryRun: typeof updateDiscoveryRun;
  createKeywordRankings: typeof createKeywordRankings;
  countKeywordRankingsByRun: typeof countKeywordRankingsByRun;
};

export type SaveRankingHistoryDeps = {
  repo?: SaveRankingHistoryRepo;
  sleep?: (ms: number) => Promise<void>;
  delaysMs?: readonly number[];
  log?: (message: string) => void;
};

const defaultRepo: SaveRankingHistoryRepo = {
  createDiscoveryRun,
  findDiscoveryRunByStart,
  updateDiscoveryRun,
  createKeywordRankings,
  countKeywordRankingsByRun,
};

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

type RetryContext = {
  sleep: (ms: number) => Promise<void>;
  delaysMs: readonly number[];
  log: (message: string) => void;
};

/**
 * 쓰기 한 번을 일시 오류에 한해 다시 시도한다. 다시 하기 전에 `alreadyDone`이 있으면 먼저 불러
 * 서버에 이미 반영됐는지 본다 - 값이 나오면 다시 쓰지 않고 그 값을 쓴다. 확인 조회 자체가 실패하면
 * 확인할 수 없는 것이므로 그냥 다시 시도한다. 끝까지 실패하면 마지막 오류를 그대로 던진다.
 */
async function withTransientRetry<T>(
  label: string,
  op: () => Promise<T>,
  ctx: RetryContext,
  alreadyDone?: () => Promise<T | null>
): Promise<T> {
  const attempts = ctx.delaysMs.length + 1;
  for (let attemptNo = 1; ; attemptNo += 1) {
    try {
      const value = await op();
      if (attemptNo > 1) ctx.log(`ℹ️ [ranking-history] ${label} ${attemptNo}/${attempts}회차에 성공했습니다`);
      return value;
    } catch (error) {
      if (!isTransientSupabaseError(error) || attemptNo >= attempts) throw error;
      const delay = ctx.delaysMs[attemptNo - 1]!;
      ctx.log(`⚠️ [ranking-history] ${summarizeErrorValue(error)} - ${delay / 1000}초 뒤 다시 시도합니다`);
      await ctx.sleep(delay);
      if (alreadyDone) {
        try {
          const existing = await alreadyDone();
          if (existing !== null) {
            ctx.log(`ℹ️ [ranking-history] ${label}는 응답만 못 받았고 서버에는 이미 반영돼 있었습니다`);
            return existing;
          }
        } catch {
          // 확인 조회도 실패했다 - 반영 여부를 모르니 그대로 다시 시도한다.
        }
      }
    }
  }
}

export async function saveRankingHistory(
  input: SaveRankingHistoryInput,
  deps: SaveRankingHistoryDeps = {}
): Promise<SaveRankingHistoryResult> {
  const repo = deps.repo ?? defaultRepo;
  const ctx: RetryContext = {
    sleep: deps.sleep ?? defaultSleep,
    delaysMs: deps.delaysMs ?? DISPATCH_RETRY_DELAYS_MS,
    log: deps.log ?? ((message: string) => console.warn(message)),
  };
  const startedAtIso = input.startedAt.toISOString();
  const source = input.source ?? "naver";
  let run: DiscoveryRunRow | null = null;

  try {
    run = await withTransientRetry(
      "discovery_runs insert",
      () =>
        repo.createDiscoveryRun({
          started_at: startedAtIso,
          status: "running",
          source,
          seed_queries: input.seedQueries,
          metadata: input.metadata ?? null,
        }),
      ctx,
      () => repo.findDiscoveryRunByStart(startedAtIso, source)
    );
    const runId = run.id;

    if (input.ranked.length > 0) {
      const rows = input.ranked.map((item) => ({
        run_id: runId,
        keyword_id: null,
        keyword: item.keyword,
        headline: item.headline,
        seed_query: item.seedQuery,
        category: item.category,
        rank: item.rank,
        total_score: item.totalScore,
        trend_score: item.scoreBreakdown.trendMomentum,
        news_score: item.scoreBreakdown.newsVelocity,
        content_score: item.scoreBreakdown.contentDemand,
        freshness_score: item.scoreBreakdown.freshness,
        cross_source_score: item.scoreBreakdown.crossSourceSignal,
        click_score: item.scoreBreakdown.clickPotential,
        trend_direction: item.trendDirection,
        related_count: item.relatedCount,
        sources: item.sources,
        score_breakdown: item.scoreBreakdown,
        reason: item.reason,
        latest_published_at: item.latestPublishedAt,
      }));
      // insert 한 문장은 전부 들어가거나 전혀 안 들어간다 - 행이 하나라도 있으면 이미 반영된 것이다.
      await withTransientRetry(
        "keyword_rankings insert",
        () => repo.createKeywordRankings(rows),
        ctx,
        async () => ((await repo.countKeywordRankingsByRun(runId)) > 0 ? [] : null)
      );
    }

    await withTransientRetry(
      "discovery_runs update",
      () =>
        repo.updateDiscoveryRun(runId, {
          completed_at: new Date().toISOString(),
          status: "completed",
          candidates_count: input.candidatesCount,
          clusters_count: input.clustersCount,
          inserted_count: input.ranked.length,
          error_count: input.errorCount,
        }),
      ctx
    );

    return { runId, persisted: true };
  } catch (error) {
    const message = summarizeErrorValue(error);
    console.error("⚠️ ranking history 저장 실패 -", message);

    if (run) {
      try {
        await repo.updateDiscoveryRun(run.id, { status: "failed" });
      } catch {
        // 상태 업데이트마저 실패하면 원래 오류만 보고하고 무시한다.
      }
    }

    return { runId: run?.id ?? null, persisted: false, error: message };
  }
}
