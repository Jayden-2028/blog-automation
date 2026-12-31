/**
 * Korea Plain (`koreaplain.com`) AI 주제 큐레이터 (`KSCENE_TOPIC_MODE=ai_curator`).
 * 기존 고정 시드 + Google 자동완성 + Reddit RSS 규칙 엔진을 완전히 우회하고,
 * Blogger LIVE 글 목록 + 최근 60일 제안 이력 + 인터랙티브 도구 6종을 문맥으로 삼아
 * Gemini + Google Search Grounding으로 실제 검색 틈새(현장 해결형) 주제 5건을 선정한다.
 */

import { KOREAPLAIN_BLOGGER_BLOG_ID } from "../../config/publishTargets.js";
import { AI_CURATOR_SEED_PREFIX, KOREAPLAIN_PILLAR_LABELS, type KoreaplainPillarLabel } from "../../config/koreaplainSeeds.js";
import { runGeminiResearch } from "../../services/llm/runGeminiResearch.js";
import { BloggerClient } from "../../services/publish/blogger/BloggerClient.js";
import type { RankedKeyword } from "../../types/keywordScoring.js";
import { KOREA_TOOL_SPECS } from "./koreaToolsPages.js";
import { isDuplicateTopic } from "./koreaplainTopics.js";
import type {
  ExistingTopicsResult,
  RunKoreaplainTopicCollectionResult,
} from "./runKoreaplainTopicCollection.js";
import type { saveRankingHistory } from "../keyword-ranking/saveRankingHistory.js";
import type { sendKeywordNotification } from "../keyword-notification/sendKeywordNotification.js";

export type AiCuratedTopic = {
  topic: string;
  pillar: KoreaplainPillarLabel;
  reason: string;
  toolConnection?: string;
  score: number;
};

export type AiCuratorInvokeResult =
  | { ok: true; text: string; groundingCount: number }
  | { ok: false; error: string };

const BLOCKED_PATTERNS: readonly RegExp[] = [
  /\besim\s+vs\s+pocket\s+wifi\b/i,
  /\bpocket\s+wifi\b/i,
  /\bbest\s+hotels?\b/i,
  /\bitinerar(?:y|ies)\b/i,
  /\bbest\s+korean\s+bbq\b/i,
  /\b(?:usps|fedex|dhl)\b/i,
  /\b(?:k-?pop|k-?drama|bts|blackpink|stray\s+kids|newjeans)\b/i,
  /^what\s+is\b/i,
  /^what\s+does\b/i,
  /\bmeaning\s+of\b/i,
];

const KOREA_CONTEXT_RE =
  /\b(korea|korean|seoul|incheon|gimpo|busan|jeju|ktx|srt|arex|t-?money|wowpass|namane|climate\s+card|naver|kakao|coupang|olive\s+young|catchtable|daiso|myeongdong|hongdae|gangnam|gwangjang|samgyeopsal|samgyupsal|tteokbokki|soju|jjimjilbang|korail|q-?code)\b/i;

export function isBlockedAiTopic(topic: string): boolean {
  const trimmed = topic.trim();
  if (trimmed.split(/\s+/).length < 3) return true;
  if (BLOCKED_PATTERNS.some((re) => re.test(trimmed))) return true;
  if (!KOREA_CONTEXT_RE.test(trimmed)) return true;
  return false;
}

export function buildAiCuratorPrompt(input: {
  liveTitles: readonly string[];
  existingTopics: readonly string[];
  todayIso: string;
}): string {
  const toolsList = KOREA_TOOL_SPECS.map((t) => `- ${t.title} (${t.category})`).join("\n");
  const liveList =
    input.liveTitles.length > 0
      ? input.liveTitles.slice(0, 80).map((t) => `- ${t}`).join("\n")
      : "(라이브 목록 없음)";
  const recentList =
    input.existingTopics.length > 0
      ? input.existingTopics.slice(0, 120).map((t) => `- ${t}`).join("\n")
      : "(최근 이력 없음)";

  return `You are the senior SEO strategist and content curator for Korea Plain (https://www.koreaplain.com/), an English practical survival guide blog for foreign visitors and expats in South Korea.
Today is ${input.todayIso}.

Use Google Search to check real current search gaps (especially 2025–2026 rule/app/payment/transit updates where existing English blogs are outdated, thin, or missing step-by-step details).

### Our Interactive Tools (prioritize topics that can naturally link to one of these)
${toolsList}

### Existing LIVE Posts (DO NOT duplicate or closely overlap these)
${liveList}

### Recently Proposed / In-Progress Topics (DO NOT repeat these)
${recentList}

### Strict Selection Rules
1. Propose **8** high-utility, specific, practical English blog topic candidates.
2. Balance across our 3 pillars:
   - "Arrival & Transit"
   - "Everyday Korea"
   - "Food & Ordering"
3. Every topic MUST:
   - Explicitly include Korea-specific context (Korea/Seoul/Busan/Jeju/Incheon/KTX/Naver/Kakao/etc.).
   - Be actionable field-problem solving ("how to ...", "... vs ...", "... fee/rules/limit/refund ...").
   - Avoid saturated affiliate topics ("esim vs pocket wifi", "best hotels", "itinerary", "best korean bbq").
   - Avoid simple definitions ("what is ...", "meaning of ..."), K-pop/K-drama, USPS/shipping noise, and overseas diaspora queries.
4. Score each topic 60–98 based on search gap strength, freshness (2025–2026 rules), and tool synergy.
5. Output ONLY a valid JSON array with no surrounding prose:
[
  {
    "topic": "concise lowercase English target query (4-8 words)",
    "pillar": "Arrival & Transit" | "Everyday Korea" | "Food & Ordering",
    "reason": "한국어 1줄 선정 이유 (어떤 틈새인지 / 왜 지금 유리한지)",
    "toolConnection": "연결 가능한 도구명 또는 빈 문자열",
    "score": 88
  }
]`;
}

export function parseAiCuratedTopics(rawText: string): AiCuratedTopic[] {
  const cleaned = rawText.trim().replace(/^```(?:json)?\s*\n?/i, "").replace(/\n?```$/i, "").trim();
  const start = cleaned.indexOf("[");
  const end = cleaned.lastIndexOf("]");
  if (start === -1 || end <= start) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const validPillars = new Set<string>(KOREAPLAIN_PILLAR_LABELS);
  const results: AiCuratedTopic[] = [];
  for (const row of parsed) {
    if (!row || typeof row !== "object") continue;
    const rec = row as Record<string, unknown>;
    const topic = typeof rec.topic === "string" ? rec.topic.replace(/\s+/g, " ").trim() : "";
    const pillar = typeof rec.pillar === "string" ? rec.pillar.trim() : "";
    const reason = typeof rec.reason === "string" ? rec.reason.trim() : "";
    const toolConnection = typeof rec.toolConnection === "string" ? rec.toolConnection.trim() : "";
    const rawScore = typeof rec.score === "number" ? rec.score : Number(rec.score);
    if (!topic || !validPillars.has(pillar) || isBlockedAiTopic(topic)) continue;
    const score = Number.isFinite(rawScore) ? Math.max(1, Math.min(100, Math.round(rawScore))) : 80;
    results.push({
      topic,
      pillar: pillar as KoreaplainPillarLabel,
      reason: reason || "AI 실시간 검색 틈새 주제",
      ...(toolConnection ? { toolConnection } : {}),
      score,
    });
  }
  return results;
}

export function selectAiCuratedTopics(
  candidates: readonly AiCuratedTopic[],
  opts: { existingTopics: readonly string[]; liveTitles: readonly string[]; topN: number }
): { selected: AiCuratedTopic[]; droppedAsDuplicate: number } {
  const sorted = [...candidates].sort((a, b) => b.score - a.score);
  const checkPool = [...opts.existingTopics, ...opts.liveTitles];
  const perPillarCap = Math.max(1, Math.ceil(opts.topN / KOREAPLAIN_PILLAR_LABELS.length));
  const pillarCounts: Record<string, number> = {};
  const selected: AiCuratedTopic[] = [];
  const chosenTopics: string[] = [];
  let droppedAsDuplicate = 0;

  for (const item of sorted) {
    if (isDuplicateTopic(item.topic, [...checkPool, ...chosenTopics], 0.6)) {
      droppedAsDuplicate += 1;
      continue;
    }
    const count = pillarCounts[item.pillar] ?? 0;
    if (count >= perPillarCap && selected.length < opts.topN) continue;
    selected.push(item);
    chosenTopics.push(item.topic);
    pillarCounts[item.pillar] = count + 1;
    if (selected.length >= opts.topN) break;
  }

  return { selected, droppedAsDuplicate };
}

export function aiCuratedToRankedKeywords(selected: readonly AiCuratedTopic[]): RankedKeyword[] {
  return selected.map((item, index) => ({
    rank: index + 1,
    keyword: item.topic,
    headline: item.topic,
    seedQuery: `${AI_CURATOR_SEED_PREFIX}${item.pillar}`,
    category: "kscene",
    totalScore: item.score,
    scoreBreakdown: {
      trendMomentum: 0,
      newsVelocity: 0,
      contentDemand: Math.round(item.score * 0.4),
      freshness: Math.round(item.score * 0.2),
      crossSourceSignal: 0,
      clickPotential: Math.round(item.score * 0.4),
      total: item.score,
    },
    trendDirection: "unknown",
    relatedCount: 1,
    sources: ["gemini_ai_curator"],
    latestPublishedAt: null,
    reason: `${item.pillar} · ${item.reason}${item.toolConnection ? ` (도구 연계: ${item.toolConnection})` : ""}`,
  }));
}

async function defaultLoadLiveTitles(log: (line: string) => void): Promise<string[]> {
  if (!KOREAPLAIN_BLOGGER_BLOG_ID) return [];
  try {
    const res = await new BloggerClient({ blogId: KOREAPLAIN_BLOGGER_BLOG_ID }).listLivePosts({ fetchBodies: false });
    if (!res.ok) {
      log(`⚠️ Blogger LIVE 목록 조회 실패(비치명적): ${res.error}`);
      return [];
    }
    return res.posts.map((p) => p.title.trim()).filter(Boolean);
  } catch (error) {
    log(`⚠️ Blogger LIVE 목록 조회 예외(비치명적): ${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
}

export async function runAiCuratorCollection(deps: {
  now: Date;
  topicsPerRun: number;
  dryRun: boolean;
  loadExisting: (proposalMemoryDays: number) => Promise<string[] | ExistingTopicsResult>;
  loadLiveTitles?: () => Promise<string[]>;
  curateWithAi?: (prompt: string) => Promise<AiCuratorInvokeResult>;
  save: typeof saveRankingHistory;
  notify: typeof sendKeywordNotification;
  log: (line: string) => void;
}): Promise<RunKoreaplainTopicCollectionResult> {
  const { now, topicsPerRun, dryRun, loadExisting, save, notify, log } = deps;
  const notes: string[] = [];

  // 1) Blogger LIVE 제목 + 최근 60일 DB 이력 로드
  const liveTitles = deps.loadLiveTitles ? await deps.loadLiveTitles() : await defaultLoadLiveTitles(log);
  let existingTopics: string[] = [];
  let existingTopicsLoaded = true;
  try {
    const loaded = await loadExisting(60);
    if (Array.isArray(loaded)) {
      existingTopics = loaded;
    } else {
      existingTopics = loaded.topics;
      notes.push(...loaded.warnings);
    }
  } catch (error) {
    existingTopicsLoaded = false;
    notes.push("⚠️ 기발행·기제안 목록을 읽지 못해 DB 중복 제거를 건너뛰었습니다");
    log(`⚠️ 기발행·기제안 조회 실패(비치명적): ${error instanceof Error ? error.message : String(error)}`);
  }

  log(`🤖 [ai_curator] LIVE 글 ${liveTitles.length}편 · 최근 이력 ${existingTopics.length}건 기준 탐색 시작`);

  // 2) Gemini + Google Search Grounding 큐레이션
  const prompt = buildAiCuratorPrompt({
    liveTitles,
    existingTopics,
    todayIso: now.toISOString().slice(0, 10),
  });
  const invoke =
    deps.curateWithAi ??
    (async (p: string): Promise<AiCuratorInvokeResult> => {
      const res = await runGeminiResearch({ prompt: p });
      if (!res.ok) return { ok: false, error: res.error };
      return { ok: true, text: res.text, groundingCount: res.groundingSources.length };
    });

  const aiRes = await invoke(prompt);
  if (!aiRes.ok) {
    return {
      status: "no_candidates",
      runId: null,
      seedsUsed: [],
      suggestionCount: 0,
      candidateCount: 0,
      droppedAsDuplicate: 0,
      topics: [],
      requestedTopicCount: topicsPerRun,
      existingTopicsLoaded,
      notes,
      localEdgeCount: 0,
      saturatedCount: 0,
      failedSeeds: [],
      trendSeeds: [],
      reddit: { status: "disabled", requests: 0, titleCount: 0 },
      redditSupported: [],
      error: `AI 큐레이터 호출 실패: ${aiRes.error}`,
    };
  }

  const parsed = parseAiCuratedTopics(aiRes.text);
  const { selected, droppedAsDuplicate } = selectAiCuratedTopics(parsed, {
    existingTopics,
    liveTitles,
    topN: topicsPerRun,
  });

  log(`🤖 [ai_curator] 검색 근거 ${aiRes.groundingCount}건 · 파싱 후보 ${parsed.length}건 · 중복 제외 ${droppedAsDuplicate}건 · 최종 ${selected.length}건`);
  selected.forEach((item, idx) => log(`   ${idx + 1}. [${item.pillar}] ${item.topic} — ${item.reason}`));

  const base = {
    seedsUsed: ["ai_curator:gemini_grounding"],
    suggestionCount: parsed.length,
    candidateCount: parsed.length,
    droppedAsDuplicate,
    topics: selected.map((item) => item.topic),
    requestedTopicCount: topicsPerRun,
    existingTopicsLoaded,
    notes,
    localEdgeCount: 0,
    saturatedCount: 0,
    failedSeeds: [],
    trendSeeds: [],
    reddit: { status: "disabled" as const, requests: 0, titleCount: 0 },
    redditSupported: [],
  };

  if (selected.length === 0) {
    return {
      status: "no_candidates",
      runId: null,
      ...base,
      error: "AI 큐레이터가 유효한 신규 후보를 반환하지 못했습니다(파싱 실패 또는 전부 차단/중복)",
    };
  }

  if (dryRun) {
    return { status: "dry_run", runId: null, ...base };
  }

  const saved = await save({
    startedAt: now,
    seedQueries: ["ai_curator:gemini_grounding"],
    source: "gemini_ai_curator",
    metadata: {
      kind: "kscene_topic",
      track: "kscene",
      mode: "ai_curator",
      groundingCount: aiRes.groundingCount,
    },
    candidatesCount: parsed.length,
    clustersCount: selected.length,
    errorCount: 0,
    ranked: aiCuratedToRankedKeywords(selected),
  });
  if (!saved.persisted || saved.runId === null) {
    return { status: "save_failed", runId: saved.runId, ...base, error: saved.error ?? "ranking 저장 실패" };
  }

  const notification = await notify({
    track: "kscene",
    runId: saved.runId,
    topN: selected.length,
    headerTitle: "🤖 <b>Korea Plain AI 주제 큐레이션 (화·목·토)</b>",
    evergreen: true,
    ...(notes.length > 0 ? { headerNote: notes.join("\n") } : {}),
  });
  if (!notification.sent) {
    return {
      status: "notify_failed",
      runId: saved.runId,
      ...base,
      notification,
      error: `알림 미발송 (${notification.reason ?? "unknown"})`,
    };
  }
  return { status: "notified", runId: saved.runId, ...base, notification };
}
