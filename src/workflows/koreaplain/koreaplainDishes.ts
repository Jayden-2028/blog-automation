// 사용설명서 트랙 음식 모드의 **음식 이름 단위 제안**(2026-12-02). 순수 로직 - 네트워크·DB 없음(tsx 테스트로 단정한다).
//
// 왜 바꿨나(사용자 지시 2026-12-02): 2026-11-25 음식 전환 뒤 매일 21시 제안 5건이 "jeonju bibimbap history"·"bulgogi vs galbi"·
// "types of tteok"·"is tteokbokki spicy"처럼 **같은 음식의 레시피·유래·비교·특징 질의**로 들쭉날쭉했다. 자동완성 질의를 그대로
// 주제로 올렸기 때문이다. 이제
//   · **제안 한 건 = 음식 하나**다. 키워드는 음식 이름 목록(KOREAPLAIN_FOOD_SEEDS)의 이름 그대로다("tteokbokki", "jeonju bibimbap").
//     의도 변형(레시피·유래·비교) 키워드는 내지 않는다 - 원고가 고정 구성(유래 → 역사 → 먹는 법 → 유명 식당 → 간단 레시피)으로
//     그 각도를 전부 한 글에 담는다(prompts/writing/style/koreaplain.md 「음식 소개 글」).
//   · **하루 5건은 서로 다른 음식**이다 - 같은 묶음(family: dolsot bibimbap·jeonju bibimbap → bibimbap)은 하루에 하나만.
//   · 자동완성은 후보를 만들지 않는다. 그 음식 이름으로 영문 자동완성을 한 번 불러 **수요(그 음식이 든 제안 수)**만 잰다.
//
// 중복(기존 축 유지 + 음식 단위로 맞춤):
//   · **이미 job이 된 음식**(기발행·집필 중, rejected 제외, 기간 제한 없음) - 그 **묶음** 전체를 다시 내지 않는다. 옛 키워드
//     "hamheung vs pyongyang naengmyeon"이 있으면 naengmyeon·mul naengmyeon·jinju naengmyeon이 모두 빠진다("같은 음식이 이미
//     발행·집필됐으면 제외").
//   · **제안만 하고 고르지 않은 음식** - 기억 기간(KOREAPLAIN_TOPIC_CONFIG.foodProposalMemoryDays) 동안 **그 항목만** 다시 내지 않는다.
//     묶음으로 막지 않는 이유: 하루 5건 × 기억 기간이 목록(129개)을 넘으면 뽑을 것이 마른다.
//   · 옛 키워드·한글 직접 입력도 음식으로 읽는다: 로마자 표기 흔들림(kimbap·topokki·hamheung)과 영어 이름(army stew)을 접고,
//     한글 음식명·지역명은 config/koreaplainDishHangul.ts 사전으로 로마자로 옮긴 뒤 본다.

import { KOREAN_DISH_HANGUL, KOREAN_REGION_HANGUL } from "../../config/koreaplainDishHangul.js";
import {
  KOREAN_FOOD_REGIONS,
  foodMatchTokens,
  isAversiveFoodTopic,
  isFoodNoiseTopic,
  isFoodServiceTopic,
  isRegionalFoodTopic,
  isSaturatedFoodTopic,
} from "../../config/koreaplainFoodTerms.js";
import { KOREAPLAIN_FOOD_SEEDS, type KoreaplainSeed } from "../../config/koreaplainSeeds.js";
import type { TopicCandidate, TopicScore } from "./koreaplainTopics.js";

// ---------- 표기 접기 ----------

/** 낱말 하나의 흔한 로마자 흔들림 → 목록 표기. */
const TOKEN_ALIASES: Readonly<Record<string, string>> = {
  kimbap: "gimbap", topokki: "tteokbokki", ddeokbokki: "tteokbokki", tteokboki: "tteokbokki", jajangmyeon: "jjajangmyeon",
  jajangmyun: "jjajangmyeon", jjajangmyun: "jjajangmyeon", kalbi: "galbi", naengmyun: "naengmyeon", samgyupsal: "samgyeopsal",
  hamheung: "hamhung", pyeongyang: "pyongyang", chigae: "jjigae", jigae: "jjigae", odeng: "eomuk",
  ddeok: "tteok", champong: "jjamppong", jjambbong: "jjamppong", jjampong: "jjamppong", bulgoki: "bulgogi", bibimbab: "bibimbap",
  mandoo: "mandu", hoddeok: "hotteok", hotteock: "hotteok", soondubu: "sundubu", soondae: "sundae",
};

/** 여러 낱말짜리 흔들림 → 목록 표기(붙여 쓴 것 포함). 토큰화 전에 문자열로 바꾼다. */
const PHRASE_ALIASES: readonly (readonly [string, string])[] = [
  ["dak galbi", "dakgalbi"], ["jjim dak", "jjimdak"], ["kimchijjigae", "kimchi jjigae"], ["doenjangjjigae", "doenjang jjigae"],
  ["budaejjigae", "budae jjigae"], ["dak hanmari", "dakhanmari"], ["haemul tang", "haemultang"], ["seafood pancake", "haemul pajeon"],
  ["hodugwaja", "hodu gwaja"], ["gyeranppang", "gyeran ppang"], ["bingsu", "patbingsu"],
];

/** 사전에 다른 이름으로 실려 있지만 음식 하나가 아니라 범주인 말 - 접지 않는다("korean bbq"는 galbi가 아니다). */
const CATEGORY_NAMES = new Set(["korean bbq", "korean barbecue", "korean food", "traditional korean food"]);

/** 한글 음식·지역 이름 → 로마자. 음식은 그 사전 항목의 표기 중 **목록에 있는 것**을 고른다(김치볶음밥 → kimchi bokkeumbap). */
let hangulTable: readonly (readonly [string, string])[] | null = null;
let englishNameAliases: readonly (readonly [string, string])[] | null = null;

function catalogPhraseSet(): Set<string> {
  const set = new Set<string>();
  for (const seed of KOREAPLAIN_FOOD_SEEDS) {
    set.add(foldPlain(seed.query));
    set.add(dishFamilyOf(seed));
  }
  return set;
}

function buildHangulTables(): void {
  if (hangulTable && englishNameAliases) return;
  const catalog = catalogPhraseSet();
  const table: [string, string][] = [];
  const english: [string, string][] = [];
  for (const entry of KOREAN_DISH_HANGUL) {
    const variants = entry.romanized.map((variant) => variant.toLowerCase());
    const canonical = variants.find((variant) => catalog.has(foldPlain(variant))) ?? variants[0];
    if (!canonical) continue;
    table.push([entry.hangul, canonical]);
    // 여러 낱말짜리 다른 이름만(army stew → budae jjigae). 목록 표기 안에 든 조각("jeju black pork"의 black pork)은 접지 않는다 -
    // 접으면 "jeju black pork"가 "jeju jeju black pork"가 된다.
    for (const variant of variants) {
      if (variant !== canonical && variant.includes(" ") && !canonical.includes(variant) && !CATEGORY_NAMES.has(variant)) {
        english.push([variant, canonical]);
      }
    }
  }
  for (const region of KOREAN_REGION_HANGUL) if (region.romanized[0]) table.push([region.hangul, region.romanized[0].toLowerCase()]);
  table.sort((a, b) => b[0].length - a[0].length);
  english.sort((a, b) => b[0].length - a[0].length);
  hangulTable = table;
  englishNameAliases = english;
}

/** 한글 이름을 로마자로 옮긴다(긴 이름 먼저). 못 옮긴 한글은 지운다. */
function romanizeHangul(text: string): string {
  if (!/[가-힣]/.test(text)) return text;
  buildHangulTables();
  let out = text;
  for (const [hangul, roman] of hangulTable!) out = out.split(hangul).join(` ${roman} `);
  return out.replace(/[가-힣]+/g, " ");
}

/** 별칭 없이 토큰만(목록 표기끼리 비교할 때). */
function foldPlain(text: string): string {
  return foodMatchTokens(text)
    .map((token) => TOKEN_ALIASES[token] ?? token)
    .filter((token) => token !== "korea")
    .join(" ");
}

/** 음식 비교용 토큰: 한글 → 로마자, 여러 낱말 흔들림·영어 이름 접기, 낱말 흔들림 접기, korea 빼기. */
export function dishTokens(text: string): string[] {
  buildHangulTables();
  let out = ` ${romanizeHangul(text).toLowerCase().replace(/[^a-z0-9\s-]/g, " ").replace(/-/g, " ").replace(/\s+/g, " ")} `;
  for (const [from, to] of [...PHRASE_ALIASES, ...englishNameAliases!]) out = out.split(` ${from} `).join(` ${to} `);
  return foodMatchTokens(out)
    .map((token) => TOKEN_ALIASES[token] ?? token)
    .filter((token) => token !== "korea");
}

// ---------- 묶음 ----------

const REGION_PHRASES = KOREAN_FOOD_REGIONS.map((region) => foodMatchTokens(region)).filter((phrase) => phrase.length > 0);

/** 음식 묶음 키. `family`가 있으면 그것, 없으면 이름에서 지역명을 뺀 것(jeonju bibimbap → bibimbap). */
export function dishFamilyOf(seed: Pick<KoreaplainSeed, "query" | "family">): string {
  if (seed.family) return foldPlain(seed.family);
  const tokens = foldPlain(seed.query).split(" ").filter(Boolean);
  const kept: string[] = [];
  for (let index = 0; index < tokens.length; ) {
    const region = REGION_PHRASES.find((phrase) => phrase.every((token, offset) => tokens[index + offset] === token));
    if (region && region.length < tokens.length) {
      index += region.length;
      continue;
    }
    kept.push(tokens[index]);
    index += 1;
  }
  return (kept.length > 0 ? kept : tokens).join(" ");
}

type PhraseIndexItem = { tokens: string[]; entry: string | null; family: string };

const phraseIndexCache = new WeakMap<readonly KoreaplainSeed[], PhraseIndexItem[]>();

function phraseIndex(catalog: readonly KoreaplainSeed[]): PhraseIndexItem[] {
  const cached = phraseIndexCache.get(catalog);
  if (cached) return cached;
  const items: PhraseIndexItem[] = [];
  const seen = new Set<string>();
  for (const seed of catalog) {
    const family = dishFamilyOf(seed);
    const entryTokens = dishTokens(seed.query);
    items.push({ tokens: entryTokens, entry: seed.query, family });
    seen.add(entryTokens.join(" "));
  }
  // 묶음 이름만 나온 글("sundubu")도 그 묶음으로 읽는다 - 목록 항목과 같은 문구면 항목 쪽이 이미 있다.
  for (const seed of catalog) {
    const family = dishFamilyOf(seed);
    if (seen.has(family)) continue;
    seen.add(family);
    items.push({ tokens: family.split(" "), entry: null, family });
  }
  phraseIndexCache.set(catalog, items);
  return items;
}

/**
 * 글·키워드에 든 음식(목록 항목·묶음). 겹치는 일치는 **긴 쪽이 이긴다** - "kimchi jjigae"는 kimchi가 아니라 kimchi jjigae다.
 * "hamheung vs pyongyang naengmyeon" → 항목 pyongyang naengmyeon, 묶음 naengmyeon.
 */
export function dishesInText(
  text: string,
  catalog: readonly KoreaplainSeed[] = KOREAPLAIN_FOOD_SEEDS
): { entries: string[]; families: string[] } {
  const tokens = dishTokens(text);
  const matches: { start: number; length: number; item: PhraseIndexItem }[] = [];
  for (const item of phraseIndex(catalog)) {
    if (item.tokens.length === 0 || item.tokens.length > tokens.length) continue;
    for (let start = 0; start + item.tokens.length <= tokens.length; start += 1) {
      if (item.tokens.every((token, offset) => tokens[start + offset] === token)) matches.push({ start, length: item.tokens.length, item });
    }
  }
  matches.sort((a, b) => b.length - a.length || Number(Boolean(b.item.entry)) - Number(Boolean(a.item.entry)) || a.start - b.start);
  const taken = new Set<number>();
  const entries = new Set<string>();
  const families = new Set<string>();
  for (const match of matches) {
    const span = Array.from({ length: match.length }, (_, offset) => match.start + offset);
    if (span.some((position) => taken.has(position))) continue;
    span.forEach((position) => taken.add(position));
    if (match.item.entry) entries.add(match.item.entry);
    families.add(match.item.family);
  }
  return { entries: [...entries], families: [...families] };
}

// ---------- 수요·점수 ----------

/** 점수: 기본 10 + 수요 70 + 지역 향토 20(= 100), 초포화 일반형 -10. 6-factor가 아니다 - 같은 컬럼에 채워 넣을 뿐이다. */
export const DISH_SCORE_WEIGHTS = { base: 10, demand: 70, regional: 20, saturation: 10 } as const;
/** 이 수만큼 그 음식이 든 자동완성 제안이 있으면 수요 만점. 구글 자동완성은 한 번에 최대 10개를 준다. */
export const DISH_DEMAND_FULL = 8;

export type DishCandidate = TopicCandidate & { family: string };

/**
 * 음식 하나의 후보. `suggestions`는 그 음식 이름으로 부른 영문 자동완성 결과다. 그 음식이 든 제안 수(hits)와 처음 나온 자리
 * (bestPosition)를 센다. 혐오 각도·잡음·서비스 질의는 세지 않는다. 레시피 질의도 **수요로는 센다** - 사람들이 그 음식을 찾는다는
 * 신호다(주제로 올리지 않을 뿐이다).
 */
export function buildDishCandidate(seed: KoreaplainSeed, suggestions: readonly string[]): DishCandidate {
  const family = dishFamilyOf(seed);
  const nameTokens = dishTokens(seed.query);
  const familyTokens = family.split(" ");
  let hits = 0;
  let bestPosition = 10;
  suggestions.forEach((suggestion, position) => {
    const tokens = dishTokens(suggestion);
    const has = (phrase: readonly string[]) =>
      phrase.length > 0 && tokens.some((_, start) => phrase.every((token, offset) => tokens[start + offset] === token));
    if (!has(nameTokens) && !has(familyTokens)) return;
    const normalized = suggestion.toLowerCase();
    if (isAversiveFoodTopic(normalized) || isFoodNoiseTopic(normalized) || isFoodServiceTopic(normalized)) return;
    hits += 1;
    bestPosition = Math.min(bestPosition, position);
  });
  return {
    topic: seed.query,
    seed: seed.query,
    label: seed.label,
    ...(seed.subLabel ? { subLabel: seed.subLabel } : {}),
    hits,
    bestPosition,
    family,
  };
}

export function scoreDish(candidate: Pick<TopicCandidate, "topic" | "hits">): TopicScore {
  const demand = Math.round((Math.min(candidate.hits, DISH_DEMAND_FULL) / DISH_DEMAND_FULL) * DISH_SCORE_WEIGHTS.demand);
  const localEdge = isRegionalFoodTopic(candidate.topic) ? DISH_SCORE_WEIGHTS.regional : 0;
  const saturation = isSaturatedFoodTopic(candidate.topic) ? DISH_SCORE_WEIGHTS.saturation : 0;
  const total = Math.max(0, Math.min(100, DISH_SCORE_WEIGHTS.base + demand + localEdge - saturation));
  return {
    total,
    demand,
    crossSignal: 0,
    specificity: 0,
    intent: 0,
    localEdge,
    saturation,
    operational: 0,
    meaningSaturation: 0,
    foodAngle: 0,
    mode: "food",
  };
}

// ---------- 중복 차단 ----------

export type DishBlocklist = {
  /** 이미 job이 된 음식의 묶음 - 묶음 전체를 막는다. */
  families: Set<string>;
  /** 기억 기간 안에 제안된 항목 - 그 항목만 막는다. */
  entries: Set<string>;
};

export function dishBlocklist(
  jobTopics: readonly string[],
  proposalTopics: readonly string[],
  catalog: readonly KoreaplainSeed[] = KOREAPLAIN_FOOD_SEEDS
): DishBlocklist {
  const families = new Set<string>();
  const entries = new Set<string>();
  for (const topic of jobTopics) dishesInText(topic, catalog).families.forEach((family) => families.add(family));
  for (const topic of proposalTopics) dishesInText(topic, catalog).entries.forEach((entry) => entries.add(entry));
  return { families, entries };
}

export function isBlockedDish(seed: KoreaplainSeed, blocklist: DishBlocklist): boolean {
  return blocklist.entries.has(seed.query) || blocklist.families.has(dishFamilyOf(seed));
}

// ---------- 선정 ----------

/** 향토 하한 기본값 - 5건이면 2건(음식 모드 이전 규칙과 같은 크기). */
export function defaultRegionalDishFloor(topN: number): number {
  return Math.min(topN, Math.max(1, Math.round(topN / 3)));
}

/**
 * 점수순으로 topN을 뽑는다. 규칙: ① **같은 묶음은 하루 하나**(어떤 단계에서도 풀지 않는다) ② 지역 향토 음식 하한(5건이면 2)
 * ③ 하위 라벨 상한(5건이면 2) ④ 상한 때문에 자리가 남으면 묶음 규칙만 지키고 채운다. 동점은 들어온 순서(날짜 회전)를 따른다.
 */
export function selectDishes(
  candidates: readonly DishCandidate[],
  options: { topN: number; perLabelCap?: number; regionalFloor?: number }
): (DishCandidate & { score: TopicScore })[] {
  const scored = candidates
    .map((candidate, order) => ({ ...candidate, score: scoreDish(candidate), order }))
    .sort((a, b) => b.score.total - a.score.total || a.order - b.order);
  const cap = options.perLabelCap ?? Math.max(2, Math.ceil(options.topN / 3));
  const regionalFloor = Math.min(options.regionalFloor ?? defaultRegionalDishFloor(options.topN), options.topN);
  const selected: typeof scored = [];
  const families = new Set<string>();
  const perLabel = new Map<string, number>();
  const bucket = (candidate: DishCandidate) => candidate.subLabel ?? candidate.label;
  const canTake = (candidate: (typeof scored)[number], respectCap: boolean) =>
    !selected.includes(candidate) &&
    !families.has(candidate.family) &&
    (!respectCap || (perLabel.get(bucket(candidate)) ?? 0) < cap);
  const take = (candidate: (typeof scored)[number]) => {
    selected.push(candidate);
    families.add(candidate.family);
    perLabel.set(bucket(candidate), (perLabel.get(bucket(candidate)) ?? 0) + 1);
  };

  for (const candidate of scored) {
    if (selected.filter((item) => item.score.localEdge > 0).length >= regionalFloor || selected.length >= options.topN) break;
    if (candidate.score.localEdge > 0 && canTake(candidate, true)) take(candidate);
  }
  for (const candidate of scored) {
    if (selected.length >= options.topN) break;
    if (canTake(candidate, true)) take(candidate);
  }
  for (const candidate of scored) {
    if (selected.length >= options.topN) break;
    if (canTake(candidate, false)) take(candidate);
  }
  return selected
    .sort((a, b) => b.score.total - a.score.total || a.order - b.order)
    .map(({ order: _order, ...rest }) => rest);
}
