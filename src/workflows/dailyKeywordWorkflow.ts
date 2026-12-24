// 하루 1회 실행되는 keyword 파이프라인 전체(seed 조회 -> 수집 -> 클러스터링 -> 랭킹 -> 저장 -> Telegram 알림).
// seed 검색어는 options.queries를 생략하면 SeedQueryRepository.getActiveSeeds()(seed_queries 테이블)로
// 조회한다 — 더 이상 코드 내부 배열(naverCategoryMap.ts의 DEFAULT_CATEGORY_BY_QUERY)에 의존하지 않는다.
//
// runKeywordRanking.ts(keyword-ranking/)와 달리, 여기서는 각 단계를 독립적으로 호출 가능한 함수로
// 분리해서 노출한다: collectCandidates() / clusterKeywords() / rankKeywords() / saveRankingHistory() /
// sendTelegramNotification(). 지금 당장은 runDailyKeywordWorkflow()가 이 단계들을 순서대로 이어붙이지만,
// 나중에 n8n 같은 외부 오케스트레이터가 각 단계를 개별 노드로 호출하고 싶을 때 이 파일에서 필요한
// 함수만 import해서 쓸 수 있도록 하기 위함이다. (runKeywordRanking.ts의 scoring 로직 일부와 겹치는데,
// 이미 검증된 그 파이프라인은 건드리지 않고 이 파일에서 별도로 조합했다.)
//
// 실패 처리: 각 단계는 실패해도 예외를 밖으로 던지지 않고 stageLog에 { stage, status: "failed", error }로
// 기록한 뒤 이후 단계를 "skipped" 처리하고 즉시 반환한다 — 그래서 호출자는 stageLog만 보면 정확히
// 어느 단계에서 왜 멈췄는지 알 수 있다(예: NAVER API 실패 vs Supabase 저장 실패 vs Telegram 발송 실패).

import { NAVER_SEARCH_TOTAL_CAP } from "../services/search/naver/naverClient.js";
import type { TrendSource } from "../config/trendSources.js";
import { isPoliticalKeyword, shouldExcludeCandidate } from "../config/keywordExclusionRules.js";
import type { CandidateExclusionOptions } from "../config/keywordExclusionRules.js";
import { runCommunityCollection } from "./community/runCommunityCollection.js";
import { runCreatorAdvisorCollection } from "./creator-advisor/runCreatorAdvisorCollection.js";
import { runGoogleTrendsCollection } from "./google-trends/runGoogleTrendsCollection.js";
import { runDaumRealtimeCollection } from "./daum-realtime/runDaumRealtimeCollection.js";
import { runNewsFeedEntCollection } from "./news-feed-ent/runNewsFeedEntCollection.js";
import { buildDailyQueryPool } from "./keyword-discovery/buildDailyQueryPool.js";
import { collectNaverCandidates } from "./keyword-discovery/collectNaverCandidates.js";
import { filterCandidatesByRelevance } from "./keyword-discovery/seedRelevance.js";
import { ENT_TOPIC_CONFLICT_CONFIG } from "../config/entertainmentTopicConflict.js";
import { ENT_TREND_GATE_CONFIG } from "../config/entertainmentTrendGate.js";
import {
  evaluateEntertainmentTopicConflict,
  type EntTopicConflictResult,
} from "./keyword-discovery/entertainmentTopicConflict.js";
import {
  evaluateEntertainmentTrendGate,
  type EntTrendGateResult,
} from "./keyword-discovery/entertainmentTrendGate.js";
import { aggregateClusterSignals } from "./keyword-ranking/aggregateClusterSignals.js";
import { buildReason } from "./keyword-ranking/buildReason.js";
import { CompositeSimilarityClusterer } from "./keyword-ranking/clustering/CompositeSimilarityClusterer.js";
import type { KeywordCluster, KeywordClusterer } from "./keyword-ranking/clustering/KeywordClusterer.js";
import { computeBatchPercentiles } from "./keyword-ranking/computeBatchPercentiles.js";
import { fetchTrendMomentumByQuery } from "./keyword-ranking/fetchTrendMomentum.js";
import { BLOG_COMPETITION_CONFIG, DIVERSITY_TOPIC_QUERY_CONFIG, TOPIC_MERGE_CONFIG } from "../config/keywordCompetition.js";
import { computeSaturation, describeSaturation } from "./keyword-ranking/computeCompetitionScore.js";
import { extractTopicQueries } from "./keyword-ranking/extractTopicQueries.js";
import { mergeSameTopicClusters } from "./keyword-ranking/mergeSameTopicClusters.js";
import { probeBlogCompetition } from "./keyword-ranking/probeBlogCompetition.js";
import { saveRankingHistory as saveRankingHistoryStage } from "./keyword-ranking/saveRankingHistory.js";
import { scoreKeyword } from "./keyword-ranking/scoreKeyword.js";
import { selectDiverseTopN } from "./keyword-ranking/selectDiverseTopN.js";
import { sendKeywordNotification } from "./keyword-notification/sendKeywordNotification.js";
import type {
  RunCreatorAdvisorCollectionOptions,
  RunCreatorAdvisorCollectionResult,
} from "./creator-advisor/runCreatorAdvisorCollection.js";
import type {
  RunGoogleTrendsCollectionOptions,
  RunGoogleTrendsCollectionResult,
} from "./google-trends/runGoogleTrendsCollection.js";
import type {
  RunDaumRealtimeCollectionOptions,
  RunDaumRealtimeCollectionResult,
} from "./daum-realtime/runDaumRealtimeCollection.js";
import type {
  RunNewsFeedEntCollectionOptions,
  RunNewsFeedEntCollectionResult,
} from "./news-feed-ent/runNewsFeedEntCollection.js";
import type {
  RunCommunityCollectionOptions,
  RunCommunityCollectionResult,
} from "./community/runCommunityCollection.js";
import type { BuildDailyQueryPoolResult } from "./keyword-discovery/buildDailyQueryPool.js";
import type {
  CollectNaverCandidatesOptions,
  CollectNaverCandidatesResult,
} from "./keyword-discovery/collectNaverCandidates.js";
import type { FilterCandidatesByRelevanceResult } from "./keyword-discovery/seedRelevance.js";
import type { MergeSameTopicClustersResult } from "./keyword-ranking/mergeSameTopicClusters.js";
import type { KeywordCandidate } from "../types/keywordDiscovery.js";
import type { RankedKeyword } from "../types/keywordScoring.js";
import type { KeywordScoringProfile } from "../config/keywordScoring.js";
import type { EntDailyWindowConfig } from "../config/entertainmentDailyWindow.js";
import type {
  SendKeywordNotificationOptions,
  SendKeywordNotificationResult,
} from "../types/keywordNotification.js";
import type { SaveRankingHistoryResult } from "./keyword-ranking/saveRankingHistory.js";

// ---------- 1) collectCandidates ----------

export type CollectCandidatesOptions = CollectNaverCandidatesOptions;

export async function collectCandidates(
  queries: string[],
  options: CollectCandidatesOptions = {},
  exclusion: CandidateExclusionOptions = {}
): Promise<CollectNaverCandidatesResult> {
  // 스포츠·정치 시드 검색어는 수집 전에 뺀다(API 호출도 아낀다). 이미 쌓인 시드가 후보를 계속 만들어
  // 내므로(2026-10-07 "키움 하현승 계약금") 후보 필터만으로는 제목에 어휘가 없는 기사를 못 거른다.
  // 2026-11-01: 사회 트랙은 exclusion.allowPolitics로 정치를 통과시킨다.
  const allowedQueries = queries.filter((query) => !shouldExcludeCandidate(query, null, null, exclusion));
  const result = await collectNaverCandidates(allowedQueries, options);

  // 육아 카테고리·정치 키워드는 수집 단계에서 원천 차단한다(2026-09-07 채널 개편). seed_queries에
  // 등록된 상시 검색어(예: "육아지원금")가 아직 남아 있어도 여기서 걸러지므로 Top N/알림까지
  // 올라가지 않는다 - trend_candidates 경로(excludeCandidateInserts.ts)와 같은 규칙을 쓴다.
  const filtered = result.candidates.filter(
    (candidate) =>
      !shouldExcludeCandidate(
        candidate.keyword,
        candidate.category,
        typeof candidate.metadata?.query === "string" ? candidate.metadata.query : null,
        exclusion
      )
  );
  const excludedCount = result.candidates.length - filtered.length;
  if (excludedCount > 0) {
    console.log(
      `ℹ️ collectCandidates: 제외 대상(육아·정치) ${excludedCount}건을 걸렀습니다 (${result.candidates.length}건 -> ${filtered.length}건).`
    );
  }

  return { ...result, candidates: filtered };
}

// ---------- 1.5) filterRelevantCandidates ----------
// seed query와 관련성이 낮은 candidate를 clustering 전에 걸러낸다 (Daily Ranking Quality Gate).
// seedRelevance.ts 참고. threshold는 config/keywordScoring.ts의 SEED_RELEVANCE_CONFIG에서 조절한다.

export function filterRelevantCandidates(
  candidates: KeywordCandidate[]
): FilterCandidatesByRelevanceResult {
  return filterCandidatesByRelevance(candidates);
}

// ---------- 2) clusterKeywords ----------

export function clusterKeywords(
  candidates: KeywordCandidate[],
  clusterer: KeywordClusterer = new CompositeSimilarityClusterer()
): KeywordCluster<KeywordCandidate>[] {
  return clusterer.cluster(candidates);
}

// ---------- 3) rankKeywords ----------

export type RankKeywordsOptions = {
  /** 검색어트렌드 momentum 비교를 위한 조회 기간(일). 기본 14일. */
  trendRangeDays?: number;
  /** 반환할 상위 키워드 개수. 기본 10. */
  topN?: number;
  /** 대표 seedQuery 동률 판정에만 사용하는 query별 운영 priority. */
  priorityByQuery?: Record<string, number>;
  /**
   * Top N 주제 중복 판정에서 "분류어"로 취급할 단어(seed_queries 유래 상시 검색어).
   * selectDiverseTopN -> topicGrouping의 extraCategoryTerms로 전달된다.
   */
  categoryTerms?: readonly string[];
  /**
   * freshness·newsVelocity 곡선 프로필(2026-11-25 하루 창, 엔터 전용 - config/keywordScoring.ts).
   * 생략하면 기본 곡선. 경쟁도 재채점(scoreKeyword 두 번째 호출)에도 같은 프로필을 넘긴다.
   */
  scoringProfile?: KeywordScoringProfile;
  /**
   * 진단용으로 점수 상위 몇 개의 항목별 점수·묶음 문서 수를 결과(diagnostics)에 남길지. 0/생략이면 남기지 않는다.
   * 경쟁도 재채점 뒤·다양성 선정 전 순서다(= Top N 후보의 순수 점수 순위).
   */
  diagnosticTopN?: number;
  /**
   * 경쟁도 측정기. 생략하면 측정 자체를 하지 않는다(순수 채점만 - 기존 테스트가 이 경로를 쓴다).
   * 주입식으로 둔 이유: 실제 구현은 헤드리스 LLM + NAVER API를 타므로, 테스트에서 fake로 바꿔
   * 외부 호출 없이 재정렬 로직만 검증할 수 있어야 한다.
   */
  competition?: {
    /** 상위 몇 건을 잴지. 400개 전부는 못 재고, 하위권은 어차피 Top N에 못 든다. */
    probeTopN: number;
    run: (
      items: { keyword: string; headline: string }[]
    ) => Promise<Map<string, { query: string; total: number | null; source: string }>>;
  };
};

/** 경쟁도 측정 결과 1건. applied=false여도 scoreAfter를 채워 "반영하면 어떻게 되는지"를 보여준다. */
export type RankCompetitionEntry = {
  keyword: string;
  query: string | null;
  querySource: string | null;
  blogTotal: number | null;
  scoreBefore: number;
  scoreAfter: number;
  /**
   * 이 항목의 scoreAfter가 **실제로** 점수에 반영됐는지(2026-11-11). applyToScore가 꺼져 있으면
   * 전부 false이고, 켜져 있어도 `skipFallbackQueries`에 걸린 폴백 항목은 false다.
   * scoreAfter는 어느 쪽이든 preview 값으로 그대로 채운다 - 관측 데이터를 잃지 않기 위함이다.
   */
  scoreApplied: boolean;
};

export type RankCompetitionInfo = {
  entries: RankCompetitionEntry[];
  /**
   * 이번 run에서 실제로 점수에 반영했는지. BLOG_COMPETITION_CONFIG.applyToScore가 켜져 있어도
   * total이 검색 API 상한(200)에서 잘린 항목이 두 건 이상이면 false다(2026-12-24).
   */
  applied: boolean;
  /** total이 검색 API 상한(200)과 같았던 항목 수. 2027-01-25 규격 변경 뒤에는 잘린 값이다. */
  totalCappedCount?: number;
  /** 주제어가 폴백이던 항목 수. 전체와 같으면 LLM 추출이 통째로 실패한 run이다. */
  fallbackCount: number;
  /** 폴백이라서 점수 반영을 건너뛴 항목 수(skipFallbackQueries가 꺼져 있으면 0). */
  fallbackSkippedCount: number;
};

/** 점수 진단 1행(DB 저장 없음, 실행 로그용). */
export type RankDiagnosticEntry = {
  rank: number;
  keyword: string;
  seedQuery: string | null;
  totalScore: number;
  scoreBreakdown: RankedKeyword["scoreBreakdown"];
  newsCount: number;
  blogCount: number;
  webCount: number;
  latestPublishedAt: string | null;
  earliestPublishedAt: string | null;
};

export type RankKeywordsResult = {
  /** diversity 정책(selectDiverseTopN)까지 적용한 최종 Top N. */
  rankings: RankedKeyword[];
  /** diversity 정책을 적용하기 전, 순수 totalScore 내림차순 Top N (비교/디버그용). */
  preDiversityRankings: RankedKeyword[];
  scoreRange: { min: number; max: number } | null;
  mergedClusterCount: number;
  /** trend momentum 조회 단계에서 발생한 오류(있으면). saveRankingHistory의 error_count 집계에 쓰인다. */
  trendError?: string;
  /** 경쟁도 측정 결과. options.competition을 넘기지 않았으면 null. */
  competition: RankCompetitionInfo | null;
  /** options.diagnosticTopN개의 점수 진단(경쟁도 반영 후·다양성 선정 전). 생략이면 빈 배열. */
  diagnostics: RankDiagnosticEntry[];
  /**
   * LLM 주제어를 주제 동일성 판정에 쓰면 Top N이 어떻게 달라지는지. preview가 꺼져 있거나
   * 주제어가 없으면 null. applied=true면 rankings가 이미 그 결과다.
   */
  diversityTopicQuery: {
    applied: boolean;
    /** 주제어 판정을 쓴 Top N(적용 여부와 무관하게 계산한 값). */
    rankings: RankedKeyword[];
    /** 현재 규칙 대비 빠지는/들어오는 키워드. 양쪽 다 비면 결과가 같다는 뜻이다. */
    removed: string[];
    added: string[];
  } | null;
};

export async function rankKeywords(
  clusters: KeywordCluster<KeywordCandidate>[],
  queries: string[],
  options: RankKeywordsOptions = {}
): Promise<RankKeywordsResult> {
  const topN = options.topN ?? 10;

  const { momentumByQuery, error: trendError } = await fetchTrendMomentumByQuery(queries, {
    rangeDays: options.trendRangeDays,
  });

  const rawInputs = clusters.map((cluster) =>
    aggregateClusterSignals(cluster, momentumByQuery, options.priorityByQuery)
  );
  const inputsWithPercentiles = computeBatchPercentiles(rawInputs);

  const scoringProfile = options.scoringProfile;

  const scored = inputsWithPercentiles.map((input) => {
    const scoreBreakdown = scoreKeyword(input, scoringProfile ? { profile: scoringProfile } : undefined);
    return {
      input,
      totalScore: scoreBreakdown.total,
      ranked: {
        keyword: input.keyword,
        headline: input.headline,
        seedQuery: input.seedQuery,
        category: input.category,
        totalScore: scoreBreakdown.total,
        scoreBreakdown,
        trendDirection: input.trendDirection,
        relatedCount: input.relatedCount,
        sources: input.sources,
        latestPublishedAt: input.latestPublishedAt,
        reason: buildReason(input, scoreBreakdown),
      } satisfies Omit<RankedKeyword, "rank">,
    };
  });

  const scoreRange =
    scored.length > 0
      ? scored.reduce(
          (range, item) => ({
            min: Math.min(range.min, item.totalScore),
            max: Math.max(range.max, item.totalScore),
          }),
          { min: scored[0].totalScore, max: scored[0].totalScore }
        )
      : null;

  let scoredSortedDesc = scored.slice().sort((a, b) => b.totalScore - a.totalScore);

  // ---------- 경쟁도 측정 + (설정 시) 재채점 ----------
  // **다양성 선정 전에 해야 한다.** 최종 Top N이 정해진 뒤에 재면 순위를 바꿀 수 없다.
  // 상위 후보만 잰다 - 400개 cluster를 전부 조회할 수는 없고, 하위권은 어차피 Top N에 못 든다.
  //
  // applyToScore가 꺼져 있으면(기본) 측정만 하고 점수에는 반영하지 않는다. 그때도 프로브는 도는데,
  // 관측 데이터를 모으고 "반영하면 어떻게 바뀌는지" preview를 보여주기 위해서다.
  let competition: RankCompetitionInfo | null = null;
  if (options.competition) {
    const probeCount = Math.min(options.competition.probeTopN, scoredSortedDesc.length);
    const probeTargets = scoredSortedDesc.slice(0, probeCount);

    const measured = await options.competition.run(
      probeTargets.map((item) => ({
        keyword: item.ranked.keyword,
        headline: item.ranked.headline,
      }))
    );

    // 검색 API 규격 변경(2027-01-25)으로 total이 200에서 잘린다. 그러면 "블로그 200건"과 "10만 건"이
    // 구분되지 않아, 포화된 키워드가 희소한 키워드처럼 가점을 받는다(포화도 구간 100~100,000, log10).
    // 잘린 값이 두 건 이상 보이면 이번 run은 경쟁도를 점수에 반영하지 않는다 - 측정·기록은 그대로 한다.
    // 한 건만으로 끄지 않는 이유: 규격 변경 전에도 실제 total이 마침 200인 경우가 있을 수 있다.
    const totalCappedCount = probeTargets.filter(
      (item) => measured.get(item.ranked.keyword)?.total === NAVER_SEARCH_TOTAL_CAP
    ).length;
    const totalCapped = totalCappedCount >= 2;
    const applyCompetition = BLOG_COMPETITION_CONFIG.applyToScore && !totalCapped;
    if (BLOG_COMPETITION_CONFIG.applyToScore && totalCapped) {
      console.warn(
        `⚠️ [competition] 블로그 total이 ${NAVER_SEARCH_TOTAL_CAP}에서 잘린 항목 ${totalCappedCount}건 - 이번 run은 경쟁도를 점수에 반영하지 않는다`
      );
    }

    const entries: RankCompetitionEntry[] = [];
    for (const item of probeTargets) {
      const found = measured.get(item.ranked.keyword);
      // 측정된 항목만 blogDocumentTotal을 채운다. 프로브 범위 밖 후보는 undefined로 남아
      // scoreKeyword가 기존 로직을 쓴다(같은 잣대로 비교하기 위함 - scoreKeyword 주석 참고).
      const input = inputsWithPercentiles.find((i) => i.keyword === item.ranked.keyword);
      // 전역 플래그와 무관하게 "기회도를 쓰면 몇 점인지"를 계산한다 - 이 값이 preview의 내용이다.
      // 실제 채택 여부는 아래 applyToScore가 정한다.
      const rescored =
        input && found
          ? scoreKeyword(
              { ...input, blogDocumentTotal: found.total },
              { useContentOpportunity: true, ...(scoringProfile ? { profile: scoringProfile } : {}) }
            )
          : null;

      // 폴백 주제어는 "주제어"가 아니라 제목 앞 두 어절이다(2026-11-10 사고 - config/
      // keywordCompetition.ts의 skipFallbackQueries 주석). 게이트가 켜져 있으면 점수 반영만 건너뛴다.
      const isFallbackQuery = found?.source === "fallback";
      const scoreApplied =
        applyCompetition &&
        rescored !== null &&
        !(BLOG_COMPETITION_CONFIG.skipFallbackQueries && isFallbackQuery);

      entries.push({
        keyword: item.ranked.keyword,
        query: found?.query ?? null,
        querySource: found?.source ?? null,
        blogTotal: found?.total ?? null,
        scoreBefore: item.totalScore,
        scoreAfter: rescored?.total ?? item.totalScore,
        scoreApplied,
      });

      if (scoreApplied && rescored) {
        item.totalScore = rescored.total;
        item.ranked = { ...item.ranked, totalScore: rescored.total, scoreBreakdown: rescored };
      }
    }

    competition = {
      entries,
      applied: applyCompetition,
      totalCappedCount,
      fallbackCount: entries.filter((entry) => entry.querySource === "fallback").length,
      // "게이트가 실제로 막은 건수"다. applyToScore가 꺼져 있으면 애초에 아무것도 반영되지 않으므로 0이다.
      fallbackSkippedCount:
        applyCompetition && BLOG_COMPETITION_CONFIG.skipFallbackQueries
          ? entries.filter((entry) => entry.querySource === "fallback").length
          : 0,
    };

    if (BLOG_COMPETITION_CONFIG.applyToScore) {
      scoredSortedDesc = scoredSortedDesc.slice().sort((a, b) => b.totalScore - a.totalScore);
    }
  }

  const diagnostics: RankDiagnosticEntry[] = scoredSortedDesc
    .slice(0, Math.max(0, options.diagnosticTopN ?? 0))
    .map((item, index) => ({
      rank: index + 1,
      keyword: item.ranked.keyword,
      seedQuery: item.ranked.seedQuery,
      totalScore: item.totalScore,
      scoreBreakdown: item.ranked.scoreBreakdown,
      newsCount: item.input.newsCount,
      blogCount: item.input.blogCount,
      webCount: item.input.webCount,
      latestPublishedAt: item.input.latestPublishedAt,
      earliestPublishedAt: item.input.earliestPublishedAt,
    }));

  const preDiversityRankings: RankedKeyword[] = scoredSortedDesc
    .slice(0, topN)
    .map((item, index) => ({ rank: index + 1, ...item.ranked }));

  const diversityCandidates = scoredSortedDesc.map((item) => item.ranked);

  // 경쟁도 단계가 뽑아 둔 LLM 주제어. 프로브 범위(상위 60건) 안의 후보만 값이 있다.
  //
  // **폴백 주제어는 넣지 않는다**(2026-11-11). isSameTopicQuery는 양쪽에 주제어가 있으면 그것으로
  // 판정을 **단정**하고(부분집합이 아니면 hard false) 기존 df 기반 판정으로 넘기지 않는다. 그런데
  // 폴백 주제어는 제목 앞 두 어절이라 같은 사안이 서로 다른 주제어를 받는다 - 2026-11-10 run 260의
  // 젠슨 황 3건이 `외도 확인후` / `엘리스황이 누구길래` / `젠슨황 앨리스황`이었다. "모르겠다"로
  // 둬야 할 값을 "다른 주제다"로 단정하는 셈이라, 넣지 않고 null(= 판정 불가)로 흘린다.
  const topicQueryByKeyword = new Map<string, string>();
  for (const entry of competition?.entries ?? []) {
    if (!entry.query || entry.querySource === "fallback") continue;
    topicQueryByKeyword.set(entry.keyword, entry.query);
  }

  const runSelection = (useTopicQuery: boolean): RankedKeyword[] =>
    selectDiverseTopN(diversityCandidates, topN, {
      categoryTerms: options.categoryTerms,
      ...(useTopicQuery ? { topicQueryByKeyword } : {}),
    }).map((item, index) => ({ rank: index + 1, ...item }));

  // diversity 정책(동일 seedQuery/canonical topic 편중 방지 + category backfill)을 적용해 최종 Top N을 뽑는다.
  const applyTopicQuery = DIVERSITY_TOPIC_QUERY_CONFIG.enabled && topicQueryByKeyword.size > 0;
  const rankings = runSelection(applyTopicQuery);

  // 주제어 판정을 쓰면 Top N이 어떻게 달라지는지 계산해 둔다(승인 전 관측용). 적용 중이면 이미
  // rankings가 그 결과이므로 다시 계산하지 않는다.
  let diversityTopicQuery: RankKeywordsResult["diversityTopicQuery"] = null;
  if (topicQueryByKeyword.size > 0 && (applyTopicQuery || DIVERSITY_TOPIC_QUERY_CONFIG.previewEnabled)) {
    const withQuery = applyTopicQuery ? rankings : runSelection(true);
    const baseline = applyTopicQuery ? runSelection(false) : rankings;
    const withQueryKeywords = new Set(withQuery.map((item) => item.keyword));
    const baselineKeywords = new Set(baseline.map((item) => item.keyword));

    diversityTopicQuery = {
      applied: applyTopicQuery,
      rankings: withQuery,
      removed: baseline.filter((item) => !withQueryKeywords.has(item.keyword)).map((item) => item.keyword),
      added: withQuery.filter((item) => !baselineKeywords.has(item.keyword)).map((item) => item.keyword),
    };
  }

  const mergedClusterCount = clusters.filter((cluster) => cluster.items.length > 1).length;

  return {
    rankings,
    preDiversityRankings,
    scoreRange,
    mergedClusterCount,
    trendError,
    competition,
    diagnostics,
    diversityTopicQuery,
  };
}

// ---------- 4) saveRankingHistory ----------
// keyword-ranking/saveRankingHistory.ts를 그대로 재노출한다 — 이미 독립적으로 호출 가능한 순수 함수라
// 새로 감쌀 이유가 없다.

export { saveRankingHistoryStage as saveRankingHistory };

// ---------- 5) sendTelegramNotification ----------

export async function sendTelegramNotification(
  runId: number,
  options: Omit<SendKeywordNotificationOptions, "runId"> = {}
): Promise<SendKeywordNotificationResult> {
  return sendKeywordNotification({ ...options, runId });
}

// ---------- 점수 진단 로그 (2026-11-25) ----------
// 점수 상위 N개의 6개 항목 점수와 묶음 문서 수를 한 줄씩 남긴다. **DB에는 저장하지 않는다** - 다음
// 점검에서 발표형 소식(공개일 확정·캐스팅 확정·예고편 공개 등)이 몇 위였고 어느 항목에서 졌는지를
// Actions 로그만으로 바로 보기 위함이다. 순서는 경쟁도 재채점 뒤·다양성 선정 전(= 순수 점수 순위)이다.

function formatKstMonthDayTime(iso: string | null): string {
  if (!iso) return "--";
  const time = new Date(iso).getTime();
  if (Number.isNaN(time)) return "--";
  const kst = new Date(time + 9 * 60 * 60 * 1000);
  const mm = String(kst.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(kst.getUTCDate()).padStart(2, "0");
  const hh = String(kst.getUTCHours()).padStart(2, "0");
  const mi = String(kst.getUTCMinutes()).padStart(2, "0");
  return `${mm}/${dd} ${hh}:${mi}`;
}

export function formatRankDiagnosticLine(entry: RankDiagnosticEntry): string {
  const b = entry.scoreBreakdown;
  return (
    `#${String(entry.rank).padStart(2, " ")} ${String(entry.totalScore).padStart(3, " ")}점 ` +
    `[추세 ${b.trendMomentum} 뉴스 ${b.newsVelocity} 수요 ${b.contentDemand} 신선 ${b.freshness} ` +
    `교차 ${b.crossSourceSignal} 클릭 ${b.clickPotential}] ` +
    `기사 ${entry.newsCount}·블로그 ${entry.blogCount}·웹 ${entry.webCount} ` +
    `(${formatKstMonthDayTime(entry.earliestPublishedAt)} ~ ${formatKstMonthDayTime(entry.latestPublishedAt)}) ` +
    `${entry.keyword}  <- 시드: ${entry.seedQuery ?? "?"}`
  );
}

function logRankDiagnostics(entries: readonly RankDiagnosticEntry[], profileName: string): void {
  console.log(`ℹ️ [점수진단] 상위 ${entries.length}개 (프로필 ${profileName}, 경쟁도 반영 후·다양성 선정 전)`);
  for (const entry of entries) console.log(`   ${formatRankDiagnosticLine(entry)}`);
}

// ---------- 전체 orchestration ----------

export type DailyKeywordStageName =
  | "trendCollect"
  | "seed"
  | "collect"
  | "relevance"
  | "cluster"
  | "rank"
  | "competition"
  | "save"
  | "notify";

export type DailyKeywordStageLogEntry = {
  stage: DailyKeywordStageName;
  status: "success" | "failed" | "skipped";
  durationMs: number;
  error?: string;
};

export type DailyKeywordWorkflowOptions = {
  /** 대상 seed 검색어. 생략하면 SeedQueryRepository.getActiveSeeds()로 조회한 active seed 전체를 쓴다. */
  queries?: string[];
  /** Creator Advisor 수집 단계(trendCollect)에 그대로 전달된다. */
  trendCollectOptions?: RunCreatorAdvisorCollectionOptions;
  /** 구글 트렌드 수집 단계(trendCollect)에 그대로 전달된다. */
  googleTrendsOptions?: RunGoogleTrendsCollectionOptions;
  /** 다음 실시간 트렌드 수집 단계(trendCollect)에 그대로 전달된다. */
  daumRealtimeOptions?: RunDaumRealtimeCollectionOptions;
  /**
   * 연예 뉴스 피드 수집 옵션(2026-11-11, R1). 소스가 기본 꺼짐이라(ENT_NEWS_FEED_ENABLED)
   * collectionSources에 넣어도 변수를 켜지 않으면 skipped로 지나간다.
   */
  newsFeedEntOptions?: RunNewsFeedEntCollectionOptions;
  /** 커뮤니티(더쿠 등) 수집 단계(trendCollect)에 그대로 전달된다. */
  communityOptions?: RunCommunityCollectionOptions;
  /**
   * 이번 run에서 수집·조회할 동적 트렌드 소스. 생략하면 네 소스 모두(현행 동작).
   * - 오전 job들: ["creator_advisor", "google_trends", "daum_realtime"] — 커뮤니티는 오후로 분리(2026-08-31)
   * - 오후 커뮤니티 job: ["community"]
   * trendCollect 단계에서 어떤 수집기를 돌릴지, buildDailyQueryPool이 어떤 source의 trend_candidates를
   * 읽을지를 함께 결정한다(오후 run이 오전에 쌓인 creator_advisor 후보를 다시 태우지 않도록).
   */
  collectionSources?: readonly TrendSource[];
  /** buildDailyQueryPool에 그대로 전달. false면 seed_queries를 빼고 동적 소스만으로 pool을 만든다(오후 커뮤니티 전용). */
  includeSeedQueries?: boolean;
  /**
   * 지정하면 query pool을 이 category 목록으로만 좁힌다(2026-09-07 채널 전담제 - 사회이슈/연예·OTT
   * 알림을 분리하기 위함). NAVER 실시간 검색(collect 단계)도 이 필터를 거친 query로만 호출되므로
   * 다른 카테고리 몫까지 검색량을 낭비하지 않는다. 생략하면 필터링 없음(기존 동작).
   */
  includeCategories?: readonly string[];
  /**
   * 동적 소스(creator_advisor 등) 유래 후보에 엔터 게이트를 적용할지(2026-10-16, A-3).
   * 엔터 트랙만 켠다 - 사회 트랙은 전 분야 트렌드가 들어오는 것이 정상이다.
   * 켜도 기본은 preview(로그·metadata만)다. 실제 탈락은 ENT_TREND_GATE_APPLY=true일 때만.
   */
  entertainmentTrendGate?: boolean;
  /**
   * 동적 소스 유래 **시드**에 엔터 topic 라벨 충돌 판정을 적용할지(2026-11-11, R2).
   * 엔터 트랙만 켠다 - 사회 트랙은 전 분야 트렌드가 들어오는 것이 정상이다.
   * 켜도 기본은 preview(로그·metadata만)다. 실제 탈락은 ENT_TOPIC_CONFLICT_DROP=true일 때만.
   *
   * entertainmentTrendGate와 보는 자리가 다르다: 저쪽은 수집 **후** 기사 제목을 보고, 이쪽은
   * 수집 **전** 시드를 본다. 그래서 이쪽이 걸러내면 NAVER API 호출 자체가 줄어든다.
   */
  entertainmentTopicConflict?: boolean;
  /**
   * 정치 키워드를 받을지(2026-11-01). **사회 트랙만 true**다 - 티스토리 독자를 4060 남성으로 잡고
   * 정치를 받기로 했다(발행본 실측에서 `정치와 국정`이 평균 조회수 1.46배로 최상위, 0회 글 0/17).
   * 엔터(네이버) 트랙은 생략 = false로 지금까지와 같다. `trend_candidates` 저장소는 정치를 품고
   * (`excludeCandidateInserts`), 트랙별 판정은 읽는 이 자리에서 한다.
   */
  allowPolitics?: boolean;
  /**
   * 하루 창(2026-11-25, **엔터 트랙만** - config/entertainmentDailyWindow.ts). 넘기면 ① NAVER 뉴스·블로그를
   * 최근 N시간 창이 찰 때까지 페이지네이션하고 ② freshness·newsVelocity를 하루 창 프로필로 채점하고
   * ③ 점수 상위 diagnosticTopN개의 항목별 점수를 실행 로그에 남긴다. 생략·null이면 기존 동작.
   */
  entertainmentDailyWindow?: EntDailyWindowConfig | null;
  collectOptions?: CollectCandidatesOptions;
  clusterer?: KeywordClusterer;
  rankOptions?: RankKeywordsOptions;
  /** saveRankingHistory에 남길 추가 메타데이터. */
  metadata?: Record<string, unknown>;
  notifyOptions?: Omit<SendKeywordNotificationOptions, "runId">;
};

export type DailyKeywordWorkflowResult = {
  stageLog: DailyKeywordStageLogEntry[];
  /** Creator Advisor 수집 결과. options.queries를 명시적으로 넘긴 경우 null(수집 단계를 건너뜀). */
  trendCollection: RunCreatorAdvisorCollectionResult | null;
  /** 구글 트렌드 수집 결과. 위와 같다. disabled면 status="skipped". */
  googleTrendsCollection: RunGoogleTrendsCollectionResult | null;
  /** 다음 실시간 트렌드 수집 결과. 위와 같다. disabled면 status="skipped". */
  daumRealtimeCollection: RunDaumRealtimeCollectionResult | null;
  /** 연예 뉴스 피드 수집 결과(2026-11-11, R1). 위와 같다. disabled면 status="skipped". */
  newsFeedEntCollection: RunNewsFeedEntCollectionResult | null;
  /** 커뮤니티 수집 결과. 위와 같다. disabled면 status="skipped". */
  communityCollection: RunCommunityCollectionResult | null;
  /** options.queries를 명시적으로 넘긴 경우 null - buildDailyQueryPool()을 거치지 않았으므로. */
  queryPool: BuildDailyQueryPoolResult | null;
  collected: CollectNaverCandidatesResult | null;
  /**
   * 엔터 트렌드 게이트 판정(options.entertainmentTrendGate가 켜져 있고 preview/apply 중 하나라도
   * 켜져 있을 때만). 기본 설정에서는 계산·기록만 하고 후보는 그대로 통과한다.
   */
  trendGate: EntTrendGateResult | null;
  /**
   * 엔터 topic 라벨 충돌 판정(2026-11-11, R2). options.entertainmentTopicConflict가 켜져 있고
   * preview/apply 중 하나라도 켜져 있을 때만. 기본 설정에서는 계산·기록만 하고 시드는 그대로 남는다.
   */
  topicConflict: EntTopicConflictResult | null;
  /**
   * 경쟁도 주제어 추출(`extractTopicQueries`) 결과 요약(2026-11-11, R4).
   * 전에는 콘솔에만 남아 사후 진단이 불가능했다 - 2026-11-10에 60건 전부 폴백으로 떨어진 것을
   * 아무도 몰랐던 이유다. 경쟁도 프로브를 돌지 않은 run에서는 null.
   */
  topicQuery: {
    status: string;
    requested: number;
    llmCount: number;
    fallbackCount: number;
    durationMs: number;
    /** LLM 호출·파싱 실패 사유. 전량 폴백이면 여기에 사유가 있다. */
    error?: string;
  } | null;
  relevance: FilterCandidatesByRelevanceResult | null;
  clusters: KeywordCluster<KeywordCandidate>[] | null;
  /**
   * 같은 주제 cluster 2차 병합 결과. preview가 꺼져 있으면 null.
   * 기본 설정에서는 계산만 하고 clusters에는 반영하지 않는다(TOPIC_MERGE_CONFIG.applyToClusters).
   */
  topicMerge: MergeSameTopicClustersResult<KeywordCandidate> | null;
  /**
   * 경쟁도 측정 결과는 `ranked.competition`에 들어 있다 - 측정이 다양성 선정 전에 일어나야
   * 순위에 반영될 수 있어 rankKeywords 안으로 옮겼기 때문이다.
   */
  ranked: RankKeywordsResult | null;
  saved: SaveRankingHistoryResult | null;
  notification: SendKeywordNotificationResult | null;
};

async function runStage<T>(
  stageLog: DailyKeywordStageLogEntry[],
  stage: DailyKeywordStageName,
  fn: () => Promise<T>
): Promise<T | null> {
  const startedAt = Date.now();
  try {
    const value = await fn();
    stageLog.push({ stage, status: "success", durationMs: Date.now() - startedAt });
    return value;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`❌ [dailyKeywordWorkflow] "${stage}" 단계 실패 -`, message);
    stageLog.push({ stage, status: "failed", durationMs: Date.now() - startedAt, error: message });
    return null;
  }
}

function skipRemaining(stageLog: DailyKeywordStageLogEntry[], stages: DailyKeywordStageName[]): void {
  for (const stage of stages) {
    stageLog.push({ stage, status: "skipped", durationMs: 0 });
  }
}

export async function runDailyKeywordWorkflow(
  options: DailyKeywordWorkflowOptions = {}
): Promise<DailyKeywordWorkflowResult> {
  const startedAt = new Date();
  const stageLog: DailyKeywordStageLogEntry[] = [];

  const result: DailyKeywordWorkflowResult = {
    stageLog,
    trendCollection: null,
    googleTrendsCollection: null,
    daumRealtimeCollection: null,
    newsFeedEntCollection: null,
    communityCollection: null,
    queryPool: null,
    collected: null,
    trendGate: null,
    topicConflict: null,
    topicQuery: null,
    relevance: null,
    clusters: null,
    topicMerge: null,
    ranked: null,
    saved: null,
    notification: null,
  };

  let queries = options.queries;
  let seedCategoryByQuery: Record<string, string> | undefined;
  let seedPriorityByQuery: Record<string, number> | undefined;
  // seed_queries(사람이 등록한 상시 검색어)만 모은다. Creator Advisor에서 온 그날의 화제 키워드는
  // 주제 그 자체이므로 분류어로 취급하면 안 된다(topicGrouping.ts 참고).
  let stableSeedTerms: string[] | undefined;
  // 동적 소스 유래 검색어(= seed_queries가 아닌 것). 엔터 트렌드 게이트의 판정 대상 범위다.
  let trendQueries: string[] = [];
  // 이번 pool에서 커뮤니티(source=community)로 들어온 키워드 - 알림에서 📡로 표시한다.
  let communityQueries: string[] = [];

  if (!queries) {
    // Creator Advisor를 먼저 수집해 trend_candidates를 최신화한 뒤 query pool을 조립한다.
    // 순서가 중요하다: buildDailyQueryPool()은 trend_candidates를 "읽기"만 하므로, 이 수집이
    // 먼저 돌지 않으면 어제 이전 데이터(또는 아무것도 없는 상태)로 pool이 만들어진다.
    //
    // 이 단계는 실패해도 파이프라인을 멈추지 않는다(runStage의 조기 반환을 쓰지 않는 이유).
    // Creator Advisor는 seed_queries를 보강하는 enrichment source일 뿐 필수 의존성이 아니며,
    // runCreatorAdvisorCollection() 자체가 예외를 던지지 않고 status로 실패를 알린다.
    const trendStartedAt = Date.now();

    // 이번 run이 다룰 동적 소스. 생략하면 네 소스 모두(현행). 오전 job들은 커뮤니티를 빼고,
    // 오후 커뮤니티 job은 community 하나만 넘긴다(2026-08-31, 발송 2회 분리). daum_realtime은
    // 2026-09-08 추가 - 사회이슈/연예 두 오전 job 모두에 자동으로 나뉘어 들어간다(카테고리
    // 분류가 라우팅을 대신하므로 이 소스 자체를 특정 job 전용으로 두지 않는다).
    const collectionSources: readonly TrendSource[] =
      options.collectionSources ?? ["creator_advisor", "google_trends", "daum_realtime", "community"];
    // news_feed_ent는 기본 목록에 **넣지 않는다**(2026-11-11). 엔터 트랙만 쓰는 소스이고, 기본
    // 목록에 넣으면 사회·사용설명서 트랙이 자기 풀에 연예 아젠다를 끌어오게 된다.
    const forceSkip = { enabled: false } as const;

    // 소스별로 독립 수집한다. 하나가 실패해도 나머지는 계속 돌아야 하므로 순차 실행하되 서로의
    // 결과를 참조하지 않는다. 각 러너는 throw하지 않고 status로만 알린다(각 파일 상단 주석).
    // collectionSources에 없는 소스는 enabled:false로 강제 skip한다.
    const trendCollection = await runCreatorAdvisorCollection(
      collectionSources.includes("creator_advisor") ? options.trendCollectOptions : { ...options.trendCollectOptions, ...forceSkip }
    );
    result.trendCollection = trendCollection;

    const googleTrendsCollection = await runGoogleTrendsCollection(
      collectionSources.includes("google_trends") ? options.googleTrendsOptions : { ...options.googleTrendsOptions, ...forceSkip }
    );
    result.googleTrendsCollection = googleTrendsCollection;

    const daumRealtimeCollection = await runDaumRealtimeCollection(
      collectionSources.includes("daum_realtime") ? options.daumRealtimeOptions : { ...options.daumRealtimeOptions, ...forceSkip }
    );
    result.daumRealtimeCollection = daumRealtimeCollection;

    const newsFeedEntCollection = await runNewsFeedEntCollection(
      collectionSources.includes("news_feed_ent") ? options.newsFeedEntOptions : { ...options.newsFeedEntOptions, ...forceSkip }
    );
    result.newsFeedEntCollection = newsFeedEntCollection;

    const communityCollection = await runCommunityCollection(
      collectionSources.includes("community") ? options.communityOptions : { ...options.communityOptions, ...forceSkip }
    );
    result.communityCollection = communityCollection;

    if (trendCollection.status === "success") {
      console.log(
        `ℹ️ [dailyKeywordWorkflow] Creator Advisor 수집: ${trendCollection.fetchedCount}건 조회 → ` +
          `${trendCollection.upsertedCount}건 저장 (trendDate: ${trendCollection.trendDate ?? "N/A"}, 만료 ${trendCollection.expiredCount}건)`
      );
    }
    if (googleTrendsCollection.status === "success") {
      console.log(
        `ℹ️ [dailyKeywordWorkflow] 구글 트렌드 수집: ${googleTrendsCollection.fetchedCount}건 조회 → ` +
          `${googleTrendsCollection.upsertedCount}건 저장 (trendDate: ${googleTrendsCollection.trendDate ?? "N/A"}, 만료 ${googleTrendsCollection.expiredCount}건)`
      );
    }
    if (daumRealtimeCollection.status === "success") {
      console.log(
        `ℹ️ [dailyKeywordWorkflow] 다음 실시간 트렌드 수집: ${daumRealtimeCollection.fetchedCount}건 조회 → ` +
          `${daumRealtimeCollection.upsertedCount}건 저장 (trendDate: ${daumRealtimeCollection.trendDate ?? "N/A"}, 만료 ${daumRealtimeCollection.expiredCount}건)`
      );
    }
    if (newsFeedEntCollection.status === "success") {
      console.log(
        `ℹ️ [dailyKeywordWorkflow] 연예 뉴스 피드 수집: 스토리 ${newsFeedEntCollection.fetchedCount}건 조회 → ` +
          `${newsFeedEntCollection.upsertedCount}건 저장 (trendDate: ${newsFeedEntCollection.trendDate ?? "N/A"}, 만료 ${newsFeedEntCollection.expiredCount}건)`
      );
      console.log(
        `   다음 랭킹 ${newsFeedEntCollection.daumRankedCount}건 중 ${newsFeedEntCollection.daumMatchedCount}건 매칭 · ` +
          `이슈 구 LLM ${newsFeedEntCollection.llmPhraseCount}건 / 공유토큰 ${newsFeedEntCollection.fallbackPhraseCount}건`
      );
      for (const item of newsFeedEntCollection.daumUnmatched) {
        console.log(`   ⚠️ 다음 ${item.rank}위를 Google 클러스터와 못 맞췄다(시드 미생성): ${item.title}`);
      }
    }
    if (communityCollection.status === "success") {
      console.log(
        `ℹ️ [dailyKeywordWorkflow] 커뮤니티 수집: ${communityCollection.fetchedCount}건 조회 → ` +
          `${communityCollection.upsertedCount}건 저장 (trendDate: ${communityCollection.trendDate ?? "N/A"}, 만료 ${communityCollection.expiredCount}건)`
      );
    }

    // stage 하나에 여러 소스가 들어가므로 상태를 집계한다.
    // - 하나라도 성공 -> success (나머지 실패는 error 문자열로만 남긴다)
    // - 전부 skipped   -> skipped (소스가 전부 disabled인 정상 상태)
    // - 그 외(성공 0 + 실패 1 이상) -> failed
    // 어느 쪽이든 이 단계는 파이프라인을 멈추지 않는다 - 동적 소스는 전부 enrichment다.
    const trendResults = [
      { source: "creator_advisor", result: trendCollection },
      { source: "google_trends", result: googleTrendsCollection },
      { source: "daum_realtime", result: daumRealtimeCollection },
      { source: "news_feed_ent", result: newsFeedEntCollection },
      { source: "community", result: communityCollection },
    ];
    const succeeded = trendResults.filter((entry) => entry.result.status === "success");
    const failures = trendResults.filter((entry) => entry.result.status === "failed");
    const trendStageStatus =
      succeeded.length > 0 ? "success" : failures.length > 0 ? "failed" : "skipped";
    const trendStageError = failures.length
      ? failures.map((entry) => `${entry.source}: ${entry.result.error ?? "unknown"}`).join(" | ")
      : undefined;

    stageLog.push({
      stage: "trendCollect",
      status: trendStageStatus,
      durationMs: Date.now() - trendStartedAt,
      error: trendStageError,
    });

    // seed_queries(static) + trend_candidates(dynamic, Creator Advisor)를 합친 daily query pool.
    // Creator Advisor가 disabled이거나 실패해도 buildDailyQueryPool()은 예외를 던지지 않고
    // seed_queries만으로 구성된 결과를 반환한다 - 그래서 이 "seed" 단계의 성공/실패 여부는
    // 기존과 동일하게 seed_queries 조회 성패에만 좌우된다.
    const queryPool = await runStage(stageLog, "seed", () =>
      buildDailyQueryPool({
        enabledSources: options.collectionSources,
        includeSeedQueries: options.includeSeedQueries,
      })
    );
    if (!queryPool) {
      skipRemaining(stageLog, ["collect", "relevance", "cluster", "rank", "competition", "save", "notify"]);
      return result;
    }
    result.queryPool = queryPool;
    if (queryPool.trendCount > 0) {
      const bySource = Object.entries(queryPool.trendCountBySource)
        .map(([source, count]) => `${source} ${count}`)
        .join(", ");
      console.log(
        `ℹ️ [dailyKeywordWorkflow] query pool: seed ${queryPool.seedCount}건 + trend ${queryPool.trendCount}건 (${bySource})`
      );
    }

    const categoryScoped = options.includeCategories
      ? queryPool.entries.filter((entry) => options.includeCategories!.includes(entry.category))
      : queryPool.entries;
    // 엔터 topic 라벨 충돌(2026-11-11, R2). 같은 키워드가 그날 엔터 카드와 비엔터 카드에 동시에
    // 올라왔으면 분야가 엔터가 아니라고 본다. 기본은 **preview만** - 무엇이 빠질지 로그·metadata에
    // 남기고 시드는 그대로 둔다(ENT_TOPIC_CONFLICT_DROP). 근거는 config 상단.
    let conflictScoped = categoryScoped;
    if (
      options.entertainmentTopicConflict &&
      (ENT_TOPIC_CONFLICT_CONFIG.previewEnabled || ENT_TOPIC_CONFLICT_CONFIG.apply)
    ) {
      const conflict = evaluateEntertainmentTopicConflict(categoryScoped, {
        topicsByKeyword: queryPool.topicsByKeyword,
        // includeCategories를 그대로 넘긴다. 생략하면 판정 함수가 entertainment/ott 기본값을 쓴다 -
        // 어느 쪽이든 판정이 엔터 범위를 스스로 지킨다(함수 상단 주석).
        ...(options.includeCategories ? { entertainmentCategories: options.includeCategories } : {}),
      });
      result.topicConflict = conflict;
      conflictScoped = conflict.entries;

      if (conflict.conflicts.length > 0) {
        const mode = conflict.applied ? "적용" : "preview";
        console.log(
          `ℹ️ [topic충돌/${mode}] 동적 시드 ${conflict.evaluated}건 중 ${conflict.conflicts.length}건이 ` +
            `엔터 카드와 비엔터 카드에 동시 등록`
        );
        for (const verdict of conflict.conflicts) {
          const evidence =
            verdict.entertainmentEvidence.kind === "card"
              ? `카드 ${verdict.entertainmentTopics.join("/")}`
              : `category ${verdict.entertainmentEvidence.category}(${verdict.entertainmentEvidence.source ?? "?"})`;
          console.log(
            `   ✂️ ${verdict.keyword}  (엔터 증거: ${evidence} · ` +
              `비엔터 카드: ${verdict.nonEntertainmentTopics.join("/")})`
          );
        }
      }
    }

    // 저장소(trend_candidates)는 정치를 품는다(excludeCandidateInserts.ts 머리말). 정치를 받지 않는
    // 트랙(엔터)은 읽는 이 자리에서 뺀다 - includeCategories로 대부분 걸리지만, 정치 기사가
    // entertainment/ott로 잘못 분류된 경우를 위한 두 번째 겹이다.
    const scopedEntries = options.allowPolitics
      ? conflictScoped
      : conflictScoped.filter((entry) => !isPoliticalKeyword(entry.keyword));
    if (!options.allowPolitics && conflictScoped.length !== scopedEntries.length) {
      console.log(
        `\u2139\uFE0F [dailyKeywordWorkflow] 정치 키워드 제외: ${conflictScoped.length}건 -> ${scopedEntries.length}건`
      );
    }
    if (options.includeCategories) {
      console.log(
        `ℹ️ [dailyKeywordWorkflow] category 필터(${options.includeCategories.join(", ")}) 적용: ` +
          `${queryPool.entries.length}건 -> ${categoryScoped.length}건`
      );
    }

    queries = scopedEntries.map((entry) => entry.keyword);
    communityQueries = scopedEntries.filter((entry) => entry.source === "community").map((entry) => entry.keyword);
    seedCategoryByQuery = Object.fromEntries(scopedEntries.map((entry) => [entry.keyword, entry.category]));
    seedPriorityByQuery = Object.fromEntries(scopedEntries.map((entry) => [entry.keyword, entry.priority]));
    stableSeedTerms = scopedEntries
      .filter((entry) => entry.origin === "seed" || entry.origin === "merged")
      .map((entry) => entry.keyword);
    // merged는 seed_queries에도 있는 키워드라 동적 소스로 보지 않는다(사람이 큐레이션한 쪽이 우선).
    trendQueries = scopedEntries
      .filter((entry) => entry.origin !== "seed" && entry.origin !== "merged")
      .map((entry) => entry.keyword);
  }

  const dailyWindowConfig = options.entertainmentDailyWindow ?? null;
  const collectOptions: CollectCandidatesOptions = {
    ...(dailyWindowConfig
      ? {
          dailyWindow: {
            windowHours: dailyWindowConfig.windowHours,
            maxNewsPerQuery: dailyWindowConfig.maxNewsPerQuery,
            maxBlogPerQuery: dailyWindowConfig.maxBlogPerQuery,
            maxCalls: dailyWindowConfig.maxCalls,
          },
        }
      : {}),
    ...options.collectOptions,
    categoryByQuery: { ...seedCategoryByQuery, ...options.collectOptions?.categoryByQuery },
  };

  const exclusion: CandidateExclusionOptions = { allowPolitics: options.allowPolitics === true };
  const collected = await runStage(stageLog, "collect", () => collectCandidates(queries!, collectOptions, exclusion));
  if (!collected) {
    skipRemaining(stageLog, ["relevance", "cluster", "rank", "competition", "save", "notify"]);
    return result;
  }
  result.collected = collected;

  // 엔터 트렌드 게이트(2026-10-16, A-3). 동적 소스 유래 후보만 본다. 기본은 **preview만** -
  // 무엇이 떨어질지 로그·metadata에 남기고 후보는 그대로 통과시킨다(ENT_TREND_GATE_APPLY).
  // 근거와 strict/loose의 차이는 config/entertainmentTrendGate.ts 상단에 있다.
  let gatedCandidates = collected.candidates;
  if (
    options.entertainmentTrendGate &&
    trendQueries.length > 0 &&
    (ENT_TREND_GATE_CONFIG.previewEnabled || ENT_TREND_GATE_CONFIG.apply)
  ) {
    const gate = evaluateEntertainmentTrendGate(collected.candidates, { trendQueries });
    result.trendGate = gate;
    gatedCandidates = gate.candidates;

    const mode = gate.applied ? "적용" : "preview";
    console.log(
      `ℹ️ [엔터게이트/${mode}] 동적 소스 유래 후보 ${gate.evaluated}건 중 ` +
        `비엔터 확정 ${gate.strictDrops.length}건 / 엔터 신호 없음 ${gate.looseDrops.length}건` +
        (gate.applied ? ` -> ${collected.candidates.length}건에서 ${gate.candidates.length}건으로` : "")
    );
    for (const drop of gate.strictDrops) {
      console.log(`   ✂️ [${drop.classified}] ${drop.keyword}  (시드: ${drop.seedQuery})`);
    }
    // loose에만 걸린 것은 "더 센 기준을 쓰면 함께 죽는 후보"다. 켜기 전에 이 목록을 봐야 한다.
    const looseOnly = gate.looseDrops.filter((d) => !gate.strictDrops.includes(d));
    for (const drop of looseOnly) {
      console.log(`   ⚠️ loose에만 해당(현재 통과): ${drop.keyword}  (시드: ${drop.seedQuery})`);
    }
  }

  const relevance = await runStage(stageLog, "relevance", async () =>
    filterRelevantCandidates(gatedCandidates)
  );
  if (!relevance) {
    skipRemaining(stageLog, ["cluster", "rank", "competition", "save", "notify"]);
    return result;
  }
  result.relevance = relevance;

  const clusters = await runStage(stageLog, "cluster", async () =>
    clusterKeywords(relevance.candidates, options.clusterer)
  );
  if (!clusters) {
    skipRemaining(stageLog, ["rank", "competition", "save", "notify"]);
    return result;
  }
  result.clusters = clusters;

  // 같은 이슈가 여러 cluster로 쪼개진 것을 합친다. 기본은 **preview만** - 무엇이 합쳐질지
  // 로그로 남기고 실제 cluster는 그대로 둔다(clustering 변경은 승인 필요 항목).
  // mergeSameTopicClusters.ts 상단에 실측 근거가 있다.
  let effectiveClusters = clusters;
  if (TOPIC_MERGE_CONFIG.previewEnabled && clusters.length > 1) {
    const topicMerge = mergeSameTopicClusters(clusters, { categoryTerms: stableSeedTerms });
    result.topicMerge = topicMerge;

    if (topicMerge.mergedGroups.length > 0) {
      const mode = TOPIC_MERGE_CONFIG.applyToClusters ? "적용" : "preview";
      console.log(
        `ℹ️ [주제병합/${mode}] ${clusters.length}개 cluster 중 ${topicMerge.mergedGroups.length}개 그룹이 ` +
          `같은 주제로 판정됨 (${clusters.length} -> ${topicMerge.clusters.length}개)`
      );
      for (const group of topicMerge.mergedGroups) {
        console.log(`   • ${group.representativeKeyword} (항목 ${group.mergedItemCount}건)`);
        for (const member of group.memberKeywords) console.log(`     - ${member}`);
      }
    }

    if (TOPIC_MERGE_CONFIG.applyToClusters) {
      effectiveClusters = topicMerge.clusters;
      result.clusters = topicMerge.clusters;
    }
  }

  // 경쟁도 측정기. 다양성 선정 전에 상위 후보를 재도록 rankKeywords에 주입한다 -
  // 최종 Top N이 정해진 뒤에 재면 순위를 바꿀 수 없기 때문이다.
  // 실패해도 예외를 던지지 않는다(보조 신호). 측정 못 한 항목은 blogDocumentTotal이 비어
  // scoreKeyword가 기존 로직을 쓴다.
  const competitionRunner: NonNullable<RankKeywordsOptions["competition"]> = {
    probeTopN: BLOG_COMPETITION_CONFIG.probeMaxKeywords,
    run: async (items) => {
      const measured = new Map<string, { query: string; total: number | null; source: string }>();

      // canonical keyword를 그대로 조회하면 문장 전체를 검색해 "주제 포화도"가 아니라
      // "이 어투를 쓴 블로그 수"를 재게 된다. 규칙 기반 축약도 한국어 head-final 구조 때문에
      // 실패했다(extractTopicQueries.ts 상단 실측). LLM으로 주제구를 뽑는다 - 호출 1회.
      const extraction = await extractTopicQueries(items);
      // 추출 결과를 result/metadata로 흘린다(2026-11-11, R4). 전에는 이 console.log 한 줄이
      // 유일한 기록이어서, 2026-11-10에 60건 전부 폴백으로 떨어진 것을 run 기록만으로는 알 수
      // 없었다(querySource로 역추정해야 했다).
      const llmCount = extraction.queries.filter((entry) => entry.source === "llm").length;
      result.topicQuery = {
        status: extraction.status,
        requested: items.length,
        llmCount,
        fallbackCount: extraction.queries.length - llmCount,
        durationMs: extraction.durationMs,
        ...(extraction.error ? { error: extraction.error } : {}),
      };
      if (extraction.error) {
        console.log(`ℹ️ [주제어 추출] ${extraction.status} - ${extraction.error}`);
      }

      const probe = await probeBlogCompetition(extraction.queries.map((q) => q.query));
      if (probe.failedCount > 0) {
        console.log(`ℹ️ [경쟁도] ${probe.failedCount}건 조회 실패(해당 항목은 기존 채점 유지)`);
      }

      extraction.queries.forEach((entry, index) => {
        measured.set(items[index].keyword, {
          query: entry.query,
          total: probe.totalByKeyword.get(entry.query) ?? null,
          source: entry.source,
        });
      });

      return measured;
    },
  };

  const rankOptions: RankKeywordsOptions = {
    ...(dailyWindowConfig
      ? { scoringProfile: dailyWindowConfig.scoringProfile, diagnosticTopN: dailyWindowConfig.diagnosticTopN }
      : {}),
    ...options.rankOptions,
    priorityByQuery: {
      ...seedPriorityByQuery,
      ...options.rankOptions?.priorityByQuery,
    },
    categoryTerms: options.rankOptions?.categoryTerms ?? stableSeedTerms,
    competition:
      options.rankOptions?.competition ??
      (BLOG_COMPETITION_CONFIG.enabled ? competitionRunner : undefined),
  };
  const ranked = await runStage(stageLog, "rank", () => rankKeywords(effectiveClusters, queries!, rankOptions));
  if (!ranked) {
    skipRemaining(stageLog, ["competition", "save", "notify"]);
    return result;
  }
  result.ranked = ranked;

  if (ranked.diagnostics.length > 0) {
    logRankDiagnostics(ranked.diagnostics, rankOptions.scoringProfile?.name ?? "default");
  }

  // ---------- competition 로그 ----------
  // 실제 측정은 rankKeywords 안에서 끝났다(다양성 선정 전이어야 순위에 반영될 수 있으므로).
  // 여기서는 결과를 사람이 읽을 수 있게 남긴다. applied=false면 "반영하면 어떻게 되는지"만 보여준다.
  const competitionStartedAt = Date.now();
  if (ranked.competition) {
    const { entries, applied, fallbackCount, fallbackSkippedCount } = ranked.competition;
    const changed = entries.filter((entry) => entry.scoreAfter !== entry.scoreBefore);

    console.log(
      `ℹ️ [경쟁도/${applied ? "적용" : "preview"}] ${entries.length}건 측정, ` +
        `점수가 달라지는 항목 ${changed.length}건` +
        (fallbackCount > 0
          ? ` · 폴백 주제어 ${fallbackCount}건${fallbackSkippedCount > 0 ? `(점수 반영 제외 ${fallbackSkippedCount}건)` : ""}`
          : "")
    );
    if (fallbackCount > 0 && fallbackCount === entries.length) {
      console.log(
        "   ⚠️ 주제어가 전부 폴백이다 - blogTotal은 주제 포화도가 아니라 일반어의 건수다. " +
          "이 run의 경쟁도 점수는 신뢰하지 말 것(BLOG_COMPETITION_SKIP_FALLBACK 참고)."
      );
    }
    for (const entry of entries.slice(0, 15)) {
      const saturation = computeSaturation(entry.blogTotal);
      const delta =
        entry.scoreAfter === entry.scoreBefore
          ? ""
          : ` | ${entry.scoreBefore}점 → ${entry.scoreAfter}점`;
      console.log(
        `   [${entry.query ?? "?"}]${entry.querySource === "fallback" ? "(폴백)" : ""} ` +
          `블로그 ${entry.blogTotal ?? "?"}건 (${describeSaturation(saturation)})${delta}  ← ${entry.keyword}`
      );
    }

    stageLog.push({
      stage: "competition",
      status: "success",
      durationMs: Date.now() - competitionStartedAt,
    });
  }

  // ---------- 주제어 기반 다양성 판정 로그 ----------
  // 경쟁도가 뽑아 둔 LLM 주제어로 주제 동일성을 판정하면 Top N이 어떻게 달라지는지.
  // 기본은 preview다 - 실제 선정은 기존 규칙을 그대로 쓴다(선정 로직 변경은 승인 필요 항목).
  if (ranked.diversityTopicQuery) {
    const { applied, removed, added } = ranked.diversityTopicQuery;
    const mode = applied ? "적용" : "preview";

    if (removed.length === 0 && added.length === 0) {
      console.log(`ℹ️ [주제어다양성/${mode}] Top ${ranked.rankings.length} 변화 없음`);
    } else {
      console.log(`ℹ️ [주제어다양성/${mode}] 빠짐 ${removed.length}건, 들어옴 ${added.length}건`);
      for (const keyword of removed) console.log(`   − ${keyword}`);
      for (const keyword of added) console.log(`   + ${keyword}`);
    }
  } else {
    stageLog.push({ stage: "competition", status: "skipped", durationMs: 0 });
  }

  const apiErrors: Partial<Record<string, string>> = { ...collected.sourceErrors };
  if (ranked.trendError) apiErrors.naver_trend = ranked.trendError;

  const saved = await runStage(stageLog, "save", () =>
    saveRankingHistoryStage({
      startedAt,
      seedQueries: queries!,
      metadata: {
        workflow: "dailyKeywordWorkflow",
        relevanceFilter: {
          totalBefore: relevance.totalBefore,
          totalAfter: relevance.totalAfter,
          droppedCount: relevance.droppedCount,
        },
        // 경쟁도 관측 데이터. keyword(원문)·query(실제 조회한 주제어)·출처·전후 점수를 함께
        // 남긴다 - 나중에 임계값을 재검토할 때 어떤 추출이 적용됐는지 알아야 하기 때문이다.
        ...(ranked.competition
          ? {
              blogCompetition: {
                applied: ranked.competition.applied,
                // 폴백 집계(2026-11-11, R4). fallbackCount === entries.length면 LLM 추출이 통째로
                // 실패한 run이고, 그때 blogTotal은 주제어가 아니라 일반어의 건수다.
                fallbackCount: ranked.competition.fallbackCount,
                fallbackSkippedCount: ranked.competition.fallbackSkippedCount,
                // total이 검색 API 상한(200)에서 잘린 항목 수(2026-12-24). 2건 이상이면 applied=false다.
                totalCappedCount: ranked.competition.totalCappedCount ?? 0,
                entries: ranked.competition.entries,
              },
            }
          : {}),
        // 주제어 추출 결과(2026-11-11, R4). 실패 사유가 run 기록에 남아야 "그날 왜 나빴나"를
        // 사후에 답할 수 있다. 경쟁도 프로브를 돌지 않은 run에서는 키가 없다.
        ...(result.topicQuery ? { topicQuery: result.topicQuery } : {}),
        // 엔터 topic 라벨 충돌 판정(2026-11-11, R2). preview에서도 남긴다 - 1주 뒤 이 기록으로
        // 적용 여부를 판단한다(trendGate와 같은 절차).
        ...(result.topicConflict
          ? {
              topicConflict: {
                applied: result.topicConflict.applied,
                evaluated: result.topicConflict.evaluated,
                conflictCount: result.topicConflict.conflicts.length,
                // 엔터 증거의 출처별 집계(2026-11-11 교정). card = CA 엔터 카드,
                // category = 카드 없이 entry.category로 들어온 비CA 소스. 첫 구현은 card만 잡았다.
                evidenceCounts: {
                  card: result.topicConflict.conflicts.filter(
                    (verdict) => verdict.entertainmentEvidence.kind === "card"
                  ).length,
                  category: result.topicConflict.conflicts.filter(
                    (verdict) => verdict.entertainmentEvidence.kind === "category"
                  ).length,
                },
                conflicts: result.topicConflict.conflicts,
              },
            }
          : {}),
        // 엔터 트렌드 게이트 판정(A-3). preview에서도 남긴다 - "무엇을 잃었는지 사후에 셀 수 없는
        // 필터는 못 믿는다"가 이 게이트의 설계 원칙이라, 적용 전부터 기록이 쌓여야 한다.
        ...(result.trendGate
          ? {
              trendGate: {
                applied: result.trendGate.applied,
                evaluated: result.trendGate.evaluated,
                strictDropCount: result.trendGate.strictDrops.length,
                looseDropCount: result.trendGate.looseDrops.length,
                strictDrops: result.trendGate.strictDrops,
                looseOnly: result.trendGate.looseDrops.filter(
                  (drop) => !result.trendGate!.strictDrops.includes(drop)
                ),
              },
            }
          : {}),
        // query pool 변형 접기(2026-10-17). 접기는 수집 진입 전에 일어나므로 랭킹 로그에는
        // 흔적이 남지 않는다 - 무엇을 접었는지 run 단위로 남겨야 과접힘을 사후에 셀 수 있다.
        ...(result.queryPool && result.queryPool.foldedGroups.length > 0
          ? {
              queryPoolFold: {
                groupCount: result.queryPool.foldedGroups.length,
                droppedCount: result.queryPool.foldedGroups.reduce(
                  (sum, group) => sum + group.dropped.length,
                  0
                ),
                groups: result.queryPool.foldedGroups,
                // 어순 변형 접힘(2026-10-21 추가 필드). 위 세 필드 모양은 그대로 둔다 -
                // 10/25까지 기존 모양으로 관측 중인 데이터다.
                wordOrderGroupCount: result.queryPool.foldedGroups.filter(
                  (group) => group.kind === "wordOrder"
                ).length,
                wordOrderDroppedCount: result.queryPool.foldedGroups
                  .filter((group) => group.kind === "wordOrder")
                  .reduce((sum, group) => sum + group.dropped.length, 0),
              },
            }
          : {}),
        // 수집 입구 날짜 컷(2026-10-21). 컷이 켜져 있으면 0건이어도 남긴다 - 상한이 몇 일로
        // 돌았는지가 기록돼야 "안 걸러졌다"와 "컷이 꺼져 있었다"를 구분할 수 있다.
        ...(collected.ageCut.maxAgeDays > 0 ? { candidateAgeCut: collected.ageCut } : {}),
        ...(collected.dailyWindow ? { naverDailyWindow: collected.dailyWindow } : {}),
        ...(rankOptions.scoringProfile ? { scoringProfile: rankOptions.scoringProfile.name } : {}),
        ...options.metadata,
      },
      candidatesCount: collected.candidates.length,
      clustersCount: clusters.length,
      errorCount: Object.keys(apiErrors).length,
      ranked: ranked.rankings,
    })
  );
  if (!saved) {
    skipRemaining(stageLog, ["notify"]);
    return result;
  }
  result.saved = saved;

  const runId = saved.runId;
  if (runId === null) {
    // saveRankingHistory 자체는 예외 없이 끝났지만(예: discovery_runs insert만 성공하고 이후 단계 실패)
    // runId가 없으면 알림이 참조할 run이 없으므로 notify는 skip 처리한다.
    stageLog.push({
      stage: "notify",
      status: "skipped",
      durationMs: 0,
      error: saved.error ?? "saveRankingHistory가 runId를 반환하지 않음",
    });
    return result;
  }

  // 주제어 추출이 **통째로** 실패한 run은 알림에 한 줄 적는다(2026-11-11, R4). 일부 폴백은
  // 평소에도 1~3건 있어 알리지 않는다 - 전량 실패일 때만 그날 순위를 의심해야 하기 때문이다
  // (2026-11-10: 60/60 폴백 + 경쟁도 평균 blogTotal이 16~265배로 튀었다).
  const topicQueryNote =
    result.topicQuery && result.topicQuery.requested > 0 && result.topicQuery.llmCount === 0
      ? `⚠️ 주제어 추출 실패(${result.topicQuery.fallbackCount}건 전부 폴백) — 경쟁도·중복 판정 신뢰도가 낮습니다`
      : undefined;

  const notification = await runStage(stageLog, "notify", () =>
    sendTelegramNotification(runId, {
      ...options.notifyOptions,
      communityQueries: options.notifyOptions?.communityQueries ?? communityQueries,
      headerNote: options.notifyOptions?.headerNote ?? topicQueryNote,
    })
  );
  result.notification = notification;

  return result;
}
