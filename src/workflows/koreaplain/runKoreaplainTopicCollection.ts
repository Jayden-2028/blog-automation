// 사용설명서 트랙 주제 수집 -> 저장 -> 알림(개편3 §4.2). 매일 KST 21:00, Worker 12 UTC 슬롯(kscene-topic.yml).
//
// 한국 키워드 파이프라인(runDailyKeywordWorkflow)을 재사용하지 않는다 - NAVER·한국 트렌드 기반이라 영문 에버그린
// 수요와 맞지 않는다. 대신 **같은 저장·알림 경로**를 쓴다: discovery_runs/keyword_rankings에 저장하고
// sendKeywordNotification으로 사용설명서 봇에 Go/Pass를 보내면, Go 이후(research -> write)는 기존 그대로 간다.
//
// 비치명적 단계: 시드 하나의 자동완성 실패, 구글 트렌드(US) 실패, 레딧 실패·차단은 건너뛰고 계속한다. 후보가 0이면 알림 없이
// 실패로 끝낸다(watchdog이 전날분 run을 확인하므로 조용히 completed로 남기지 않는다).

import {
  KOREAPLAIN_ADSENSE_PILLAR_SEEDS,
  KOREAPLAIN_FOOD_SEEDS,
  KOREAPLAIN_LABEL_BY_SEED,
  KOREAPLAIN_LEGACY_SEEDS,
  KOREAPLAIN_SUBLABEL_BY_SEED,
  KOREAPLAIN_TOPIC_CONFIG,
  type KoreaplainFoodSubLabel,
  type KoreaplainLabel,
  type KoreaplainSeed,
  type KoreaplainTopicMode,
} from "../../config/koreaplainSeeds.js";
import { fetchAutocompleteSuggestions } from "../../services/search/providers/googleAutocomplete/fetchAutocomplete.js";
import { fetchGoogleTrends } from "../../services/search/providers/googleTrends/GoogleTrendsProvider.js";
import {
  KOREAPLAIN_SUBREDDITS,
  RedditBlockedError,
  buildRedditNewUrl,
  buildRedditSearchUrl,
  fetchRedditTitles,
  redditCredentialsFromEnv,
  REDDIT_PUBLIC_MIN_DELAY_MS,
  type RedditCredentials,
} from "../../services/search/providers/reddit/fetchRedditTitles.js";
import { saveRankingHistory } from "../keyword-ranking/saveRankingHistory.js";
import { sendKeywordNotification } from "../keyword-notification/sendKeywordNotification.js";
import {
  attachRedditSupport,
  autocompleteQueriesForSeed,
  buildCandidates,
  normalizeTopic,
  pickSeedsForDay,
  selectTopics,
  toRankedKeywords,
  type SuggestionObservation,
} from "./koreaplainTopics.js";
import type { SendKeywordNotificationResult } from "../../types/keywordNotification.js";
import { KOREAPLAIN_TRACK } from "../../config/koreaplainTrack.js";
import { koreaplainJobTopics, koreaplainProposalRuns } from "./koreaplainExistingTopics.js";
import { buildDishCandidate, dishBlocklist, isBlockedDish, selectDishes } from "./koreaplainDishes.js";
import { runAiCuratorCollection, type AiCuratorInvokeResult } from "./curateKoreaplainTopicsWithAi.js";

export const KOREAPLAIN_JOB_KIND = "kscene_topic";

/** 한국·K-컨텍스트 급상승어를 K-Wave Context 시드로 쓴다(영문 US 트렌드 RSS). */
const TREND_KOREA_PATTERN = /\b(korea|korean|seoul|k-?pop|k-?drama|bts|blackpink|stray kids|newjeans|squid game|hallyu|kimchi|hanbok)\b/i;
const MAX_TREND_SEEDS = 3;

export type RunKoreaplainTopicCollectionOptions = {
  /** 오늘 날짜(일 단위 시드 회전 기준). 테스트 주입. */
  now?: Date;
  seeds?: readonly KoreaplainSeed[];
  /** 선정 모드(2026-11-25). 생략하면 KOREAPLAIN_TOPIC_CONFIG.topicMode(KSCENE_TOPIC_MODE, 기본 food). 시드 기본값도 이 모드를 따른다. */
  mode?: KoreaplainTopicMode;
  seedsPerRun?: number;
  topicsPerRun?: number;
  /** 요청 사이 대기(ms). 테스트에서는 0. */
  delayMs?: number;
  dryRun?: boolean;
  /** 자동완성 조회. 테스트 주입. */
  fetchSuggestions?: (query: string) => Promise<string[]>;
  /** 레딧 보조 관찰을 돌릴지. 생략하면 KOREAPLAIN_TOPIC_CONFIG.redditEnabled(KSCENE_REDDIT_ENABLED, 기본 꺼짐). */
  redditEnabled?: boolean;
  /** 레딧 URL 하나의 제목 목록. 테스트 주입. 403·429는 RedditBlockedError로 던진다. */
  fetchRedditTitles?: (url: string) => Promise<string[]>;
  /** 레딧 요청 사이 대기(ms). 생략하면 KOREAPLAIN_TOPIC_CONFIG.redditDelayMs. 공개 RSS 모드에서는 61초 하한을 강제한다. */
  redditDelayMs?: number;
  /** 레딧 OAuth 자격증명. 생략하면 env(REDDIT_CLIENT_ID/SECRET). null이면 공개 RSS 모드. 테스트 주입. */
  redditCredentials?: RedditCredentials | null;
  /** 구글 트렌드(US) 급상승어 조회. 테스트 주입. 실패해도 무시한다. */
  fetchTrendTerms?: () => Promise<string[]>;
  /**
   * 이미 쓴/제안한 주제 목록. 테스트 주입. 배열이면 경고 없음으로 보고, 음식 모드에서는 전부 job 키워드로 본다.
   * 인자는 제안 기억 기간(일) - 음식 모드는 foodProposalMemoryDays, 생활 모드는 proposalMemoryDays.
   */
  loadExistingTopics?: (proposalMemoryDays: number) => Promise<string[] | ExistingTopicsResult>;
  /** AI 큐레이터 모드(ai_curator) 테스트 주입용. */
  curateWithAi?: (prompt: string) => Promise<AiCuratorInvokeResult>;
  loadLiveTitles?: () => Promise<string[]>;
  /** 저장·알림. 테스트 주입. */
  save?: typeof saveRankingHistory;
  notify?: typeof sendKeywordNotification;
  log?: (line: string) => void;
};

export type RunKoreaplainTopicCollectionResult = {
  status: "notified" | "dry_run" | "no_candidates" | "save_failed" | "notify_failed";
  runId: number | null;
  seedsUsed: string[];
  suggestionCount: number;
  candidateCount: number;
  droppedAsDuplicate: number;
  topics: string[];
  /** 이번 run이 요청한 제안 수(`topicsPerRun`). 실제 제안이 이보다 적은 날을 구분하려고 남긴다. */
  requestedTopicCount: number;
  /** 기발행·기제안 목록을 읽었는가. false면 중복 제거가 **돌지 않았다**. */
  existingTopicsLoaded: boolean;
  /** 알림 헤더에 적은 한 줄들(모자란 날·중복 제거 생략·기억 창 잘림). 평소에는 빈 배열이다. */
  notes: string[];
  /** 선정된 주제 중 로컬 우위 용어가 든 것(2026-10-30). */
  localEdgeCount: number;
  /** 선정된 주제 중 관광 포화 감점을 받은 것(2026-10-30). */
  saturatedCount: number;
  failedSeeds: string[];
  trendSeeds: string[];
  reddit: RedditCollectionSummary;
  /** 선정된 주제 중 레딧 질문이 뒷받침한 것(주제 -> 예시 제목). 로그용. */
  redditSupported: { topic: string; hits: number; example: string }[];
  notification?: SendKeywordNotificationResult;
  error?: string;
};

export type RedditCollectionSummary = {
  /** disabled = 스위치 꺼짐, ok = 1건 이상 성공, blocked = 403·429로 중단, failed = 전부 실패. */
  status: "disabled" | "ok" | "blocked" | "failed";
  requests: number;
  titleCount: number;
  error?: string;
};

const sleep = (ms: number) => (ms > 0 ? new Promise<void>((resolve) => setTimeout(resolve, ms)) : Promise.resolve());

/** KST 기준 일 단위 정수. 시드 회전·알파벳 변형의 기준이다. */
export function dayIndexOf(date: Date): number {
  return Math.floor((date.getTime() + 9 * 60 * 60 * 1000) / (24 * 60 * 60 * 1000));
}

/** 기억 창 상한. 넘어가면 잘렸다는 경고를 남긴다(조용히 약해지지 않게). */
const JOB_MEMORY_LIMIT = 1500;
const RUN_MEMORY_LIMIT = 400;

/**
 * topics = job 키워드 + 기억 기간 안 제안(생활 모드는 이 하나로 본다). 음식 모드(2026-12-02)는 둘을 나눠 본다 - job이 된 음식은
 * 묶음째, 제안만 된 음식은 그 항목만 막는다(koreaplainDishes.ts). 나눈 값이 없으면 topics 전부를 job 키워드로 본다(보수적).
 */
export type ExistingTopicsResult = { topics: string[]; warnings: string[]; jobTopics?: string[]; proposalTopics?: string[] };

async function defaultLoadExistingTopics(
  proposalMemoryDays: number = KOREAPLAIN_TOPIC_CONFIG.proposalMemoryDays
): Promise<ExistingTopicsResult> {
  // 기발행·진행 중 job의 키워드 + 최근 N일간 제안했던 주제. DB 접근은 동적 import로 둔다(순수 테스트가 Supabase를
  // 로드하지 않게 - 이 파일의 다른 함수는 주입으로 대체된다).
  const [{ ArticleJobRepository }, { listRecentDiscoveryRuns }, { listKeywordRankingsByRunId }] = await Promise.all([
    import("../../repositories/ArticleJobRepository.js"),
    import("../../services/supabase/repositories/discoveryRunRepository.js"),
    import("../../services/supabase/repositories/keywordRankingRepository.js"),
  ]);

  const warnings: string[] = [];

  // 1) job 키워드. **트랙으로 걸러서 읽는다**(2026-11-14) - 전에는 전 트랙 최근 500행을 통째로 읽어
  //    ① 하루 10건씩 쌓이는 다른 트랙 job이 창을 밀어내면 사용설명서 기발행분이 조용히 빠지고
  //    ② metadata 전체가 실려 egress가 컸다(2026-10 전면 차단 사고의 패턴). 질의가 실패하면 옛 경로로 떨어진다.
  let jobRows: { keyword: string; status?: string | null; metadata?: unknown }[];
  try {
    jobRows = await ArticleJobRepository.listKeywordsByTrack(KOREAPLAIN_TRACK, JOB_MEMORY_LIMIT);
  } catch (error) {
    warnings.push("⚠️ 기발행 목록을 트랙으로 걸러 읽지 못해 최근 500건만 봤습니다 — 오래된 발행분이 다시 올라올 수 있습니다");
    console.warn(`⚠️ listKeywordsByTrack 실패 - listRecent(500) 폴백: ${error instanceof Error ? error.message : String(error)}`);
    jobRows = await ArticleJobRepository.listRecent(500);
  }
  if (jobRows.length >= JOB_MEMORY_LIMIT) {
    warnings.push(`⚠️ 기발행 기억 창이 잘렸습니다(job ${JOB_MEMORY_LIMIT}건 상한) — 오래된 발행분이 다시 올라올 수 있습니다`);
  }
  const jobTopics: string[] = koreaplainJobTopics(jobRows);

  // 2) 제안 기억(기간 제한 있음).
  const cutoff = Date.now() - proposalMemoryDays * 24 * 60 * 60 * 1000;
  // 하루 run이 4건(엔터 1·핫스타 1·사회 1·koreaplain 1, 2026-10-11 개편)이라 제안 기억 기간(60일)을 덮으려면
  // 240건 넘게 읽어야 한다(전에는 하루 5건 = 300건). 그 가정이 깨지면 koreaplainProposalRuns가 경고를 낸다.
  const runs = await listRecentDiscoveryRuns(RUN_MEMORY_LIMIT);
  const { runIds, warnings: runWarnings } = koreaplainProposalRuns(runs, cutoff, RUN_MEMORY_LIMIT);
  warnings.push(...runWarnings);

  const proposalTopics: string[] = [];
  for (const runId of runIds) {
    const rankings = await listKeywordRankingsByRunId(runId);
    proposalTopics.push(...rankings.map((row) => row.keyword));
  }
  return { topics: [...jobTopics, ...proposalTopics], jobTopics, proposalTopics, warnings };
}

/** 레딧 검색어: 시드에서 korea/korean/south를 뺀다(r/Living_in_Korea 질문은 "korea"를 잘 안 쓴다). */
export function redditQueryForSeed(seed: string): string {
  return normalizeTopic(seed)
    .split(" ")
    .filter((word) => !["korea", "korean", "south"].includes(word))
    .join(" ");
}

/**
 * 레딧 최근 질문 제목 수집(2026-10-28, C). 묶음 new.json 1회 + 시드별 search.json. 403·429면 그 자리에서 멈추고
 * 그때까지 모은 제목만 쓴다(같은 실행에서 다시 두드리지 않는다). 그 밖의 실패는 그 요청만 건너뛴다.
 */
async function collectRedditTitles(
  seedQueries: readonly string[],
  fetchTitles: (url: string) => Promise<string[]>,
  delayMs: number,
  log: (line: string) => void,
  mode: "oauth" | "rss"
): Promise<{ titles: string[]; summary: RedditCollectionSummary }> {
  // OAuth(분당 100회): 묶음 new.json 1회 + 시드별 search.json. 공개 RSS(분당 1회): 서브레딧별 new.rss 3회만 -
  // 시드별 검색까지 하면 한 실행이 20분을 넘는다. 최근 글 300건 제목에 후보 토큰이 있는지로 뒷받침을 센다.
  const urls = mode === "oauth" ? [buildRedditNewUrl(KOREAPLAIN_SUBREDDITS)] : KOREAPLAIN_SUBREDDITS.map((sub) => buildRedditNewUrl([sub], 100, "rss"));
  if (mode === "oauth") {
    for (const seed of seedQueries) {
      const query = redditQueryForSeed(seed);
      if (query) urls.push(buildRedditSearchUrl(KOREAPLAIN_SUBREDDITS, query));
    }
  }

  const titles = new Set<string>();
  let requests = 0;
  let succeeded = 0;
  let lastError: string | undefined;
  for (const [index, url] of urls.entries()) {
    if (index > 0) await sleep(delayMs);
    requests += 1;
    try {
      for (const title of await fetchTitles(url)) titles.add(title);
      succeeded += 1;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      if (error instanceof RedditBlockedError) {
        log(`⚠️ 레딧 차단(${error.status}) - 이번 실행에서는 레딧을 건너뜀(비치명적, ${requests}번째 요청)`);
        return { titles: [...titles], summary: { status: "blocked", requests, titleCount: titles.size, error: lastError } };
      }
      log(`⚠️ 레딧 요청 실패(비치명적): ${lastError}`);
    }
  }
  const status = succeeded > 0 ? "ok" : "failed";
  return { titles: [...titles], summary: { status, requests, titleCount: titles.size, ...(status === "failed" ? { error: lastError } : {}) } };
}

export async function runKoreaplainTopicCollection(
  options: RunKoreaplainTopicCollectionOptions = {}
): Promise<RunKoreaplainTopicCollectionResult> {
  const now = options.now ?? new Date();
  const dayIndex = dayIndexOf(now);
  const log = options.log ?? ((line: string) => console.log(line));
  const delayMs = options.delayMs ?? KOREAPLAIN_TOPIC_CONFIG.requestDelayMs;
  const fetchSuggestions = options.fetchSuggestions ?? ((query: string) => fetchAutocompleteSuggestions(query));
  const fetchTrendTerms =
    options.fetchTrendTerms ??
    (async () => (await fetchGoogleTrends({ geo: "US" })).items.map((item) => item.keyword));
  const loadExisting = options.loadExistingTopics ?? defaultLoadExistingTopics;
  const save = options.save ?? saveRankingHistory;
  const notify = options.notify ?? sendKeywordNotification;

  const mode = options.mode ?? KOREAPLAIN_TOPIC_CONFIG.topicMode;
  if (mode === "ai_curator") {
    return runAiCuratorCollection({
      now,
      topicsPerRun: options.topicsPerRun ?? KOREAPLAIN_TOPIC_CONFIG.topicsPerRun,
      dryRun: Boolean(options.dryRun),
      loadExisting,
      loadLiveTitles: options.loadLiveTitles,
      curateWithAi: options.curateWithAi,
      save,
      notify,
      log,
    });
  }
  if (mode === "food") {
    return runFoodDishCollection(options, { now, dayIndex, log, delayMs, fetchSuggestions, loadExisting, save, notify });
  }

  // 1) 시드 선정 + (선택) 급상승 한국 관련어를 K-Wave Context 시드로 보강(legacy 모드만 - adsense_pillars/food 모드는 K-pop 혼입 방지)
  const activeSeeds =
    options.seeds ?? (mode === "adsense_pillars" ? KOREAPLAIN_ADSENSE_PILLAR_SEEDS : KOREAPLAIN_LEGACY_SEEDS);
  const baseSeeds = pickSeedsForDay(activeSeeds, dayIndex, options.seedsPerRun ?? KOREAPLAIN_TOPIC_CONFIG.seedsPerRun);
  const labelBySeed: Record<string, KoreaplainLabel> = { ...KOREAPLAIN_LABEL_BY_SEED };
  const subLabelBySeed: Record<string, KoreaplainFoodSubLabel> = { ...KOREAPLAIN_SUBLABEL_BY_SEED };
  for (const seed of options.seeds ?? []) {
    labelBySeed[seed.query] = seed.label;
    if (seed.subLabel) subLabelBySeed[seed.query] = seed.subLabel;
  }

  const trendSeeds: string[] = [];
  if (mode !== "adsense_pillars") {
    try {
      const terms = await fetchTrendTerms();
      for (const term of terms) {
        if (trendSeeds.length >= MAX_TREND_SEEDS) break;
        if (TREND_KOREA_PATTERN.test(term)) {
          const query = term.toLowerCase();
          trendSeeds.push(query);
          labelBySeed[query] = "K-Wave Context";
        }
      }
    } catch (error) {
      log(`⚠️ 구글 트렌드(US) 조회 실패(비치명적): ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const seedQueries = [...baseSeeds.map((seed) => seed.query), ...trendSeeds];

  // 2) 자동완성 제안 수집
  const observations: SuggestionObservation[] = [];
  const failedSeeds: string[] = [];
  for (const seed of seedQueries) {
    for (const query of autocompleteQueriesForSeed(seed, dayIndex)) {
      try {
        const suggestions = await fetchSuggestions(query);
        const source = query === seed ? "autocomplete" : "autocomplete_variant";
        suggestions.forEach((suggestion, position) => observations.push({ suggestion, seed, position, source }));
      } catch (error) {
        if (!failedSeeds.includes(seed)) failedSeeds.push(seed);
        log(`⚠️ 자동완성 실패(비치명적) "${query}": ${error instanceof Error ? error.message : String(error)}`);
      }
      await sleep(delayMs);
    }
  }

  // 3) (선택) 레딧 최근 질문 - 후보를 만들지 않고 자동완성 후보의 교차 신호로만 붙인다(C)
  let reddit: RedditCollectionSummary = { status: "disabled", requests: 0, titleCount: 0 };
  let redditTitles: string[] = [];
  const redditCredentials = options.redditCredentials === undefined ? redditCredentialsFromEnv() : options.redditCredentials;
  const redditMode = redditCredentials ? "oauth" : "rss";
  if (options.redditEnabled ?? KOREAPLAIN_TOPIC_CONFIG.redditEnabled) {
    const requestedDelay = options.redditDelayMs ?? KOREAPLAIN_TOPIC_CONFIG.redditDelayMs;
    // 테스트(0ms 주입)는 그대로, 실운영 RSS 모드는 61초 하한.
    const redditDelay = redditMode === "rss" && options.redditDelayMs === undefined ? Math.max(requestedDelay, REDDIT_PUBLIC_MIN_DELAY_MS) : requestedDelay;
    const collected = await collectRedditTitles(
      seedQueries,
      options.fetchRedditTitles ?? ((url: string) => fetchRedditTitles(url)),
      redditDelay,
      log,
      redditMode
    );
    reddit = collected.summary;
    redditTitles = collected.titles;
    log(`ℹ️ 레딧 보조 관찰(${redditMode}): ${reddit.status} · 요청 ${reddit.requests}회 · 제목 ${reddit.titleCount}건`);
  }

  // 4) 후보 -> 중복 제거 -> 선정
  const autocompleteCandidates = buildCandidates(observations, labelBySeed, { mode, subLabelBySeed });
  const candidates = redditTitles.length > 0 ? attachRedditSupport(autocompleteCandidates, redditTitles) : autocompleteCandidates;
  let existing: string[] = [];
  let existingTopicsLoaded = true;
  const notes: string[] = [];
  try {
    const loaded = await loadExisting(KOREAPLAIN_TOPIC_CONFIG.proposalMemoryDays);
    if (Array.isArray(loaded)) {
      existing = loaded;
    } else {
      existing = loaded.topics;
      notes.push(...loaded.warnings);
    }
  } catch (error) {
    // 기발행 목록을 못 읽으면 중복 제안 위험이 있지만, 알림 자체를 막지는 않는다(사람이 Go/Pass로 거른다).
    // 다만 **조용히 넘기지 않는다**(2026-11-14) - 그날 알림에 같은 주제가 섞일 수 있다는 것을 헤더에 적는다.
    existingTopicsLoaded = false;
    notes.push("⚠️ 기발행·기제안 목록을 읽지 못해 중복 제거를 건너뛰었습니다 — 같은 주제가 섞일 수 있습니다");
    log(`⚠️ 기발행·기제안 주제 조회 실패(중복 제거 생략): ${error instanceof Error ? error.message : String(error)}`);
  }
  const requestedTopicCount = options.topicsPerRun ?? KOREAPLAIN_TOPIC_CONFIG.topicsPerRun;
  const { selected, droppedAsDuplicate } = selectTopics(candidates, {
    topN: requestedTopicCount,
    existingTopics: existing,
    similarity: KOREAPLAIN_TOPIC_CONFIG.duplicateSimilarity,
    mode,
  });

  // 중복을 다 걸러내면 5건을 못 채우는 날이 온다(시드 241개는 유한하다). **조용히 적게 보내지 않는다** -
  // 몇 건인지와 왜 모자랐는지를 알림 헤더에 적는다. 모자란다고 중복 기준을 풀지는 않는다.
  if (selected.length > 0 && selected.length < requestedTopicCount) {
    notes.push(
      `ℹ️ 오늘은 ${selected.length}건입니다(요청 ${requestedTopicCount}건) — 중복 ${droppedAsDuplicate}건을 걸러내 새 주제가 모자랍니다`
    );
  }

  const base = {
    seedsUsed: seedQueries,
    suggestionCount: observations.length,
    candidateCount: candidates.length,
    droppedAsDuplicate,
    topics: selected.map((item) => item.topic),
    requestedTopicCount,
    existingTopicsLoaded,
    notes,
    localEdgeCount: selected.filter((item) => item.score.localEdge > 0).length,
    saturatedCount: selected.filter((item) => item.score.saturation > 0).length,
    failedSeeds,
    trendSeeds,
    reddit,
    redditSupported: selected
      .filter((item) => (item.redditHits ?? 0) > 0)
      .map((item) => ({ topic: item.topic, hits: item.redditHits ?? 0, example: item.redditExample ?? "" })),
  };

  log(`ℹ️ 로컬 우위 ${base.localEdgeCount}건 · 포화 감점 ${base.saturatedCount}건`);
  for (const note of notes) log(`   ${note}`);
  for (const item of base.redditSupported) log(`   🟠 레딧 뒷받침 ${item.hits}건: ${item.topic} ← "${item.example}"`);

  if (selected.length === 0) {
    return { status: "no_candidates", runId: null, ...base, error: "제안할 주제가 없습니다(자동완성 0건이거나 전부 제외·중복)" };
  }

  if (options.dryRun) {
    return { status: "dry_run", runId: null, ...base };
  }

  // 5) 저장(discovery_runs + keyword_rankings) - Go/Pass 버튼이 (run_id, rank)로 이 행을 가리킨다.
  const saved = await save({
    startedAt: now,
    seedQueries,
    source: "google_autocomplete",
    metadata: { kind: KOREAPLAIN_JOB_KIND, track: "kscene", mode, reddit },
    candidatesCount: candidates.length,
    clustersCount: selected.length,
    errorCount: failedSeeds.length,
    ranked: toRankedKeywords(selected),
  });
  if (!saved.persisted || saved.runId === null) {
    return { status: "save_failed", runId: saved.runId, ...base, error: saved.error ?? "ranking 저장 실패" };
  }

  // 6) 사용설명서 봇으로 알림
  const notification = await notify({
    track: "kscene",
    runId: saved.runId,
    topN: selected.length,
    headerTitle:
      mode === "adsense_pillars"
        ? "🌏 <b>Korea Plain 주제 제안 (안티그래비티 3대 필러)</b>"
        : "🌏 <b>사용설명서 주제 제안</b>",
    evergreen: true,
    ...(notes.length > 0 ? { headerNote: notes.join("\n") } : {}),
  });
  if (!notification.sent) {
    return { status: "notify_failed", runId: saved.runId, ...base, notification, error: `알림 미발송 (${notification.reason ?? "unknown"})` };
  }
  return { status: "notified", runId: saved.runId, ...base, notification };
}

/**
 * 음식 모드 = **음식 이름 단위 제안**(2026-12-02, koreaplainDishes.ts 머리글). 흐름:
 *   ① 기발행·기제안을 먼저 읽어 막을 음식을 정한다(job이 된 음식은 묶음째, 기억 기간 안 제안은 그 항목만)
 *   ② 남은 음식 중 오늘 볼 것을 날짜로 돌려 고른다(하위 라벨을 번갈아, seedsPerRun개)
 *   ③ 음식마다 영문 자동완성 1회로 수요를 잰다(알파벳 변형 질의는 쓰지 않는다 - 후보를 만들지 않으므로)
 *   ④ 서로 다른 음식 topN개를 고른다(향토 하한·하위 라벨 상한) → 저장·알림은 생활 모드와 같은 경로.
 * 급상승어 보강·레딧은 쓰지 않는다.
 */
async function runFoodDishCollection(
  options: RunKoreaplainTopicCollectionOptions,
  deps: {
    now: Date;
    dayIndex: number;
    log: (line: string) => void;
    delayMs: number;
    fetchSuggestions: (query: string) => Promise<string[]>;
    loadExisting: (proposalMemoryDays: number) => Promise<string[] | ExistingTopicsResult>;
    save: typeof saveRankingHistory;
    notify: typeof sendKeywordNotification;
  }
): Promise<RunKoreaplainTopicCollectionResult> {
  const { now, dayIndex, log, delayMs, fetchSuggestions, loadExisting, save, notify } = deps;
  const catalog = options.seeds ?? KOREAPLAIN_FOOD_SEEDS;
  const requestedTopicCount = options.topicsPerRun ?? KOREAPLAIN_TOPIC_CONFIG.topicsPerRun;
  const notes: string[] = [];

  // ① 막을 음식
  let jobTopics: string[] = [];
  let proposalTopics: string[] = [];
  let existingTopicsLoaded = true;
  try {
    const loaded = await loadExisting(KOREAPLAIN_TOPIC_CONFIG.foodProposalMemoryDays);
    if (Array.isArray(loaded)) {
      jobTopics = loaded;
    } else {
      jobTopics = loaded.jobTopics ?? loaded.topics;
      proposalTopics = loaded.proposalTopics ?? [];
      notes.push(...loaded.warnings);
    }
  } catch (error) {
    existingTopicsLoaded = false;
    notes.push("⚠️ 기발행·기제안 목록을 읽지 못해 중복 제거를 건너뛰었습니다 — 같은 음식이 섞일 수 있습니다");
    log(`⚠️ 기발행·기제안 주제 조회 실패(중복 제거 생략): ${error instanceof Error ? error.message : String(error)}`);
  }
  const blocklist = dishBlocklist(jobTopics, proposalTopics, catalog);
  const available = catalog.filter((seed) => !isBlockedDish(seed, blocklist));
  const droppedAsDuplicate = catalog.length - available.length;

  // ② 오늘 볼 음식
  const todays = pickSeedsForDay(available, dayIndex, options.seedsPerRun ?? KOREAPLAIN_TOPIC_CONFIG.seedsPerRun);

  // ③ 수요
  const candidates = [];
  const failedSeeds: string[] = [];
  let suggestionCount = 0;
  for (const seed of todays) {
    let suggestions: string[] = [];
    try {
      suggestions = await fetchSuggestions(seed.query);
      suggestionCount += suggestions.length;
    } catch (error) {
      failedSeeds.push(seed.query);
      log(`⚠️ 자동완성 실패(비치명적, 수요 0으로 본다) "${seed.query}": ${error instanceof Error ? error.message : String(error)}`);
    }
    candidates.push(buildDishCandidate(seed, suggestions));
    await sleep(delayMs);
  }

  // ④ 선정
  const selected = selectDishes(candidates, { topN: requestedTopicCount });
  if (selected.length > 0 && selected.length < requestedTopicCount) {
    notes.push(
      `ℹ️ 오늘은 ${selected.length}건입니다(요청 ${requestedTopicCount}건) — 이미 쓰거나 최근 제안한 음식 ${droppedAsDuplicate}개를 빼니 새 음식이 모자랍니다`
    );
  }

  const base = {
    seedsUsed: todays.map((seed) => seed.query),
    suggestionCount,
    candidateCount: candidates.length,
    droppedAsDuplicate,
    topics: selected.map((item) => item.topic),
    requestedTopicCount,
    existingTopicsLoaded,
    notes,
    localEdgeCount: selected.filter((item) => item.score.localEdge > 0).length,
    saturatedCount: selected.filter((item) => item.score.saturation > 0).length,
    failedSeeds,
    trendSeeds: [] as string[],
    reddit: { status: "disabled", requests: 0, titleCount: 0 } as RedditCollectionSummary,
    redditSupported: [] as { topic: string; hits: number; example: string }[],
  };
  log(`ℹ️ 음식 ${catalog.length}개 중 막힘 ${droppedAsDuplicate} · 오늘 본 음식 ${todays.length} · 선정 ${selected.length}(향토 ${base.localEdgeCount})`);
  for (const note of notes) log(`   ${note}`);

  if (selected.length === 0) {
    return { status: "no_candidates", runId: null, ...base, error: "제안할 음식이 없습니다(전부 이미 쓰거나 최근 제안함)" };
  }
  if (options.dryRun) return { status: "dry_run", runId: null, ...base };

  const saved = await save({
    startedAt: now,
    seedQueries: base.seedsUsed,
    source: "google_autocomplete",
    metadata: { kind: KOREAPLAIN_JOB_KIND, track: "kscene", unit: "dish" },
    candidatesCount: candidates.length,
    clustersCount: selected.length,
    errorCount: failedSeeds.length,
    ranked: toRankedKeywords(selected),
  });
  if (!saved.persisted || saved.runId === null) {
    return { status: "save_failed", runId: saved.runId, ...base, error: saved.error ?? "ranking 저장 실패" };
  }
  const notification = await notify({
    track: "kscene",
    runId: saved.runId,
    topN: selected.length,
    headerTitle: "🌏 <b>사용설명서 주제 제안 · 한국 음식</b>",
    evergreen: true,
    ...(notes.length > 0 ? { headerNote: notes.join("\n") } : {}),
  });
  if (!notification.sent) {
    return { status: "notify_failed", runId: saved.runId, ...base, notification, error: `알림 미발송 (${notification.reason ?? "unknown"})` };
  }
  return { status: "notified", runId: saved.runId, ...base, notification };
}
