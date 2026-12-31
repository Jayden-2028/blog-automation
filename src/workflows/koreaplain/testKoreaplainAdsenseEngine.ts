/**
 * Antigravity 재설계 AdSense 엔진 단위 테스트:
 * 1) adsense_pillars 45개 시드 및 3대 필러 라벨 매핑
 * 2) KOREAPLAIN_WRITING_PROVIDER 스위치
 * 3) KOREAPLAIN_IMAGE_SOURCES=self_plus_kto (외부 웹 이미지 차단)
 * 4) normalizeKoreaplainInfographicSpec 정규화 검증 (아이콘 폴백, 도넛 합계 100, 점수 클램프)
 * 5) renderKoreaplainCardWebp 4:5 (1080×1350) D+ 3종(timeline / donut / compare) WebP 렌더링
 */

import { strict as assert } from "node:assert";
import {
  KOREAPLAIN_ADSENSE_PILLAR_SEEDS,
  KOREAPLAIN_PILLAR_LABELS,
  koreaplainLabelsFor,
} from "../../config/koreaplainSeeds.js";
import { parseKoreaplainWritingProvider } from "../../config/koreaplainWriting.js";
import { normalizeKoreaplainInfographicSpec } from "../images/extractKoreaplainInfographicSpec.js";
import { isUsableKoreaplainCandidate, koreaplainSourceMode } from "../images/koreaplainImageSources.js";
import { buildKoreaplainCardHtml, renderKoreaplainCardWebp } from "../images/renderKoreaplainCardWebp.js";
import type { KoreaplainInfographicInput } from "../images/renderKoreaplainCardWebp.js";
import { generateKeywordSummaries } from "../keyword-notification/generateKeywordSummaries.js";
import { loadKoreaplainGeminiSpecBundle, runKoreaplainGeminiWriter } from "../writing/runArticleJob.js";
import { KOREA_TOOL_SPECS, buildKoreaToolHtml, buildKoreaToolsHubHtml } from "./koreaToolsPages.js";
import { parseAiCuratedTopics } from "./curateKoreaplainTopicsWithAi.js";
import { pickSeedsForDay } from "./koreaplainTopics.js";
import { runKoreaplainTopicCollection } from "./runKoreaplainTopicCollection.js";

async function main() {
  // 1. 3대 필러 시드 검증 (필러당 35개 = 105개, 중복 0건)
  assert.equal(KOREAPLAIN_PILLAR_LABELS.length, 3);
  assert.equal(KOREAPLAIN_ADSENSE_PILLAR_SEEDS.length, 105);
  assert.equal(new Set(KOREAPLAIN_ADSENSE_PILLAR_SEEDS.map((s) => s.query)).size, 105);
  for (const pillar of KOREAPLAIN_PILLAR_LABELS) {
    assert.equal(
      KOREAPLAIN_ADSENSE_PILLAR_SEEDS.filter((s) => s.pillarLabel === pillar).length,
      35,
      `${pillar} 시드 개수는 35개여야 함`
    );
  }
  assert.deepEqual(koreaplainLabelsFor({ seedQuery: "incheon airport to seoul" }), ["Arrival & Transit"]);
  assert.deepEqual(koreaplainLabelsFor({ seedQuery: "korean pharmacy otc medicine" }), ["Everyday Korea"]);
  assert.deepEqual(koreaplainLabelsFor({ seedQuery: "how to order korean kiosk" }), ["Food & Ordering"]);
  console.log("  ✅ 3대 필러 105개 시드(필러당 35개) 및 라벨 매핑 검증");

  // 2. Gemini 집필 스위치 검증
  assert.equal(parseKoreaplainWritingProvider(undefined), "claude");
  assert.equal(parseKoreaplainWritingProvider("gemini"), "gemini");
  assert.equal(parseKoreaplainWritingProvider("GEMINI"), "gemini");
  assert.equal(parseKoreaplainWritingProvider("typo"), "claude");
  console.log("  ✅ KOREAPLAIN_WRITING_PROVIDER 스위치 검증");

  // 3. self_plus_kto 이미지 모드 검증
  assert.equal(koreaplainSourceMode({ KOREAPLAIN_IMAGE_SOURCES: "self_plus_kto" }), "self_plus_kto");
  assert.equal(
    isUsableKoreaplainCandidate(
      { imageUrl: "https://shopping.naver.com/item.jpg", sourcePage: "https://blog.naver.com/123" },
      "self_plus_kto"
    ),
    false
  );
  assert.equal(
    isUsableKoreaplainCandidate({ imageUrl: "https://example.com/food.jpg" }, "open"),
    true
  );
  console.log("  ✅ self_plus_kto 외부 웹 이미지 차단 검증");

  // 4. normalizeKoreaplainInfographicSpec 정규화 검증
  const normDonut = normalizeKoreaplainInfographicSpec(
    {
      variant: "donut",
      title: "Sikhye Brew Split",
      subtitle: "Time share across steps",
      segments: [
        { label: "Warm Steep", pct: 70 },
        { label: "Malt Soak", pct: 20 },
        { label: "Boil", pct: 5 },
      ],
      tiles: [{ icon: "nonexistent-icon", value: "60°C", label: "Keep Warm" }],
    },
    { title: "Fallback", pillar: "Food & Ordering" }
  );
  assert.equal(normDonut.spec.variant, "donut");
  if (normDonut.spec.variant === "donut") {
    const sum = normDonut.spec.segments.reduce((acc, s) => acc + s.pct, 0);
    assert.equal(sum, 100, `도넛 세그먼트 합계 100 (실제 ${sum})`);
    assert.equal(normDonut.spec.tiles[0].icon, "spark", "미지원 아이콘은 spark로 폴백");
    assert.equal(normDonut.spec.tiles.length, 4, "타일은 4개로 보정");
  }

  const normCompare = normalizeKoreaplainInfographicSpec(
    {
      variant: "compare",
      bars: [{ icon: "train", label: "AREX", value: "₩4,450", pct: 999 }],
      options: [{ icon: "unknown", name: "Express", value: "₩11,000", badge: "Fast", meters: [["Speed", 9], ["Ease", 0]] }],
    },
    { title: "Airport Transit", pillar: "Arrival & Transit" }
  );
  assert.equal(normCompare.spec.variant, "compare");
  if (normCompare.spec.variant === "compare") {
    assert.equal(normCompare.spec.bars[0].pct, 100, "pct 상한 100 클램프");
    assert.equal(normCompare.spec.options[0].icon, "spark");
    assert.equal(normCompare.spec.options[0].meters[0][1], 5, "도트 점수 상한 5 클램프");
    assert.equal(normCompare.spec.options[0].meters[1][1], 1, "도트 점수 하한 1 클램프");
  }
  console.log("  ✅ normalizeKoreaplainInfographicSpec 아이콘 폴백·도넛 합계·클램프 검증");

  // 5. HTML -> 1080×1350 (4:5) D+ 3종 WebP 렌더링 검증
  const samples: KoreaplainInfographicInput[] = [
    {
      variant: "timeline",
      pillar: "Food & Ordering",
      title: "How Sikhye Is Made",
      subtitle: "Sweet Rice Punch · 4 Visual Steps",
      heroIcon: "cup",
      kpis: [
        { icon: "thermometer", value: "60°C", label: "Keep-Warm" },
        { icon: "clock", value: "5 hrs", label: "Ferment" },
        { icon: "won", value: "₩1.5K", label: "Can Price" },
      ],
      steps: [
        { icon: "rice", title: "Steep Malt & Strain", badge: "2 hrs" },
        { icon: "thermometer", title: "Saccharify Until Float", badge: "60°C · 5h" },
        { icon: "pot", title: "Boil + Sugar & Ginger", badge: "10 min" },
        { icon: "cup", title: "Serve Ice Slushy Cold", badge: "4°C" },
      ],
      barTitle: "PRICE BY FORMAT (KRW)",
      bars: [
        { label: "Home", value: "₩800", pct: 20 },
        { label: "Can", value: "₩1,500", pct: 35 },
        { label: "Sauna", value: "₩3,500", pct: 72 },
        { label: "Café", value: "₩5,000", pct: 100 },
      ],
      tip: "Local Tip: Never boil during steeping — enzymes die above 70°C.",
    },
    {
      variant: "donut",
      pillar: "Everyday Korea",
      title: "Household Waste Split",
      subtitle: "Jongnyangje Bag System",
      badge: "3 Bins",
      donutTitle: "AVERAGE HOME WASTE",
      donutCenterVal: "3 BINS",
      donutCenterLbl: "Mandatory",
      segments: [
        { label: "Clear Recycling", pct: 55 },
        { label: "General Volume Bag", pct: 25 },
        { label: "Food Waste Bag", pct: 20 },
      ],
      tiles: [
        { icon: "bag", value: "Bones", label: "Go in General Bag" },
        { icon: "food", value: "Drained", label: "Wet Food Scraps" },
        { icon: "recycle", value: "No Label", label: "Clear PET Bottles" },
        { icon: "alert", value: "₩100K+", label: "CCTV Litter Fine" },
      ],
      tip: "Local Tip: Chicken bones & eggshells belong in GENERAL trash, not food waste.",
    },
    {
      variant: "compare",
      pillar: "Arrival & Transit",
      title: "Pick Your Airport Ride",
      subtitle: "ICN Terminal 1 to Downtown Seoul",
      badge: "Compare",
      barTitle: "DOOR-TO-DOOR FARE",
      bars: [
        { icon: "train", label: "All-Stop", value: "₩4,450", pct: 18 },
        { icon: "bus", label: "Air Bus", value: "₩17,000", pct: 48 },
        { icon: "taxi", label: "Taxi", value: "₩75,000", pct: 100 },
      ],
      options: [
        {
          icon: "train",
          name: "AREX All-Stop",
          value: "₩4,450",
          badge: "Best Value",
          meters: [
            ["Speed", 4],
            ["Bags", 3],
          ],
        },
        {
          icon: "bus",
          name: "Limousine Bus",
          value: "₩17,000",
          badge: "Hotel Drop",
          meters: [
            ["Speed", 3],
            ["Bags", 5],
          ],
        },
        {
          icon: "taxi",
          name: "Intl / Kakao Taxi",
          value: "₩75,000",
          badge: "Late Night",
          meters: [
            ["Speed", 4],
            ["Bags", 5],
          ],
        },
      ],
      tip: "Local Tip: 3+ travelers with big suitcases often match bus cost using a taxi.",
    },
  ];

  for (const sample of samples) {
    const html = buildKoreaplainCardHtml(sample);
    assert(html.includes("1080px") && html.includes("1350px"), `${sample.variant} HTML 1080x1350 규격`);
    const webp = await renderKoreaplainCardWebp(sample);
    assert(webp.subarray(0, 4).toString("ascii") === "RIFF", `${sample.variant} WebP RIFF header`);
    assert(webp.length > 10000, `${sample.variant} WebP size ${webp.length} > 10KB`);
    console.log(`  ✅ Playwright 1080×1350 WebP [${sample.variant}] 검증 (${(webp.length / 1024).toFixed(1)} KB)`);
  }

  // 6. pickSeedsForDay 3대 필러 균등 분배 검증
  const picked15 = pickSeedsForDay(KOREAPLAIN_ADSENSE_PILLAR_SEEDS, 0, 15);
  assert.equal(picked15.length, 15);
  const pillarCounts = new Map<string, number>();
  for (const seed of picked15) {
    const key = seed.pillarLabel ?? "missing";
    pillarCounts.set(key, (pillarCounts.get(key) ?? 0) + 1);
  }
  assert.equal(pillarCounts.get("Arrival & Transit"), 5);
  assert.equal(pillarCounts.get("Everyday Korea"), 5);
  assert.equal(pillarCounts.get("Food & Ordering"), 5);
  console.log("  ✅ pickSeedsForDay(KOREAPLAIN_ADSENSE_PILLAR_SEEDS, 0, 15) 3대 필러 각 5개 균등 분배 검증");

  // 7. adsense_pillars 수집 모드 격리 검증 (3대 필러 시드 전용 + K-Wave 트렌드 혼입 차단)
  const pillarSeedSet = new Set(KOREAPLAIN_ADSENSE_PILLAR_SEEDS.map((s) => s.query));
  const dryResult = await runKoreaplainTopicCollection({
    mode: "adsense_pillars",
    dryRun: true,
    delayMs: 0,
    redditEnabled: false,
    seedsPerRun: 6,
    topicsPerRun: 3,
    fetchTrendTerms: async () => ["blackpink world tour", "squid game season 3"],
    fetchSuggestions: async (q) => [`how to ${q} guide`, `${q} cost in korea`],
    loadExistingTopics: async () => [],
    log: () => {},
  });
  assert.equal(dryResult.status, "dry_run");
  assert.equal(dryResult.trendSeeds.length, 0, "adsense_pillars 모드에서 K-Wave 트렌드 시드 혼입 금지");
  assert(dryResult.seedsUsed.length > 0 && dryResult.seedsUsed.every((s) => pillarSeedSet.has(s)), "모든 시드가 3대 필러 시드 소속");
  console.log("  ✅ runKoreaplainTopicCollection(adsense_pillars) 시드 격리·트렌드 차단 검증");

  // 8. generateKeywordSummaries Korea Plain Gemini 우선 + 다른 트랙 Claude 유지 검증
  let geminiCalls = 0;
  let claudeCalls = 0;
  const kpSummaries = await generateKeywordSummaries(
    [
      { keyword: "incheon airport to seoul", headline: null, seedQuery: "incheon airport to seoul", category: "kscene" },
      { keyword: "korean trash bag colors", headline: null, seedQuery: "korean trash bag colors", category: "kscene" },
    ],
    {
      env: { GEMINI_API_KEY: "test-key" },
      runGemini: async () => {
        geminiCalls += 1;
        return { ok: true, output: "인천공항에서 서울 시내 이동 방법\n한국 종량제 쓰레기 봉투 색상 정리", durationMs: 1, model: "gemini" };
      },
      runClaude: async () => {
        claudeCalls += 1;
        return { ok: true, output: "unused\nunused", durationMs: 1 };
      },
    }
  );
  assert.equal(geminiCalls, 1, "kscene + GEMINI_API_KEY면 Gemini 호출");
  assert.equal(claudeCalls, 0, "kscene Gemini 성공 시 Claude 미호출");
  assert.equal(kpSummaries.length, 2);

  let entGeminiCalls = 0;
  let entClaudeCalls = 0;
  await generateKeywordSummaries(
    [{ keyword: "김철수 컴백", headline: null, seedQuery: null, category: "entertainment" }],
    {
      env: { GEMINI_API_KEY: "test-key" },
      runGemini: async () => {
        entGeminiCalls += 1;
        return { ok: true, output: "unused", durationMs: 1, model: "gemini" };
      },
      runClaude: async () => {
        entClaudeCalls += 1;
        return { ok: true, output: "가수 김철수 신곡 발표 예정", durationMs: 1 };
      },
    }
  );
  assert.equal(entGeminiCalls, 0, "비-kscene 트랙은 Gemini 미호출");
  assert.equal(entClaudeCalls, 1, "비-kscene 트랙은 기존 Claude 유지");
  console.log("  ✅ generateKeywordSummaries(kscene -> Gemini, 타 트랙 -> Claude) 분기 검증");

  // 9. Korea Plain Gemini 규격 인라인 로더 & 이미지 마커 검증·자동 재시도
  const specBundle = await loadKoreaplainGeminiSpecBundle();
  assert(specBundle.includes("prompts/writing/style/koreaplain.md"), "specBundle에 koreaplain.md 포함");
  assert(specBundle.includes("prompts/writing/rules/images.md"), "specBundle에 images.md 포함");

  const validDraftWith5Markers = [
    "---",
    'keyword: "korea electrical adaptor"',
    'title: "한국 여행 어댑터 가이드"',
    "---",
    "",
    "**전압과 플러그 규격**",
    "한국은 220V 60Hz Type C/F를 사용합니다.",
    "",
    "[IMAGE: 한국 2구 콘센트 모습 — AI 생성]",
    "[IMAGE PROMPT: A photorealistic photograph of a Korean wall outlet, no text, no letters. 16:9]",
    "",
    "[IMAGE: 여행용 멀티 어댑터 — AI 생성]",
    "[IMAGE PROMPT: A photorealistic photograph of a travel plug adapter on a table in Korea, no text, no letters. 16:9]",
    "",
    "[IMAGE: 인천공항 편의점 어댑터 진열대 — AI 생성]",
    "[IMAGE PROMPT: A photorealistic photograph of a convenience store shelf in Korea, no text, no letters. 16:9]",
    "",
    "[IMAGE: 호텔 책상 위 충전기 — AI 생성]",
    "[IMAGE PROMPT: A photorealistic photograph of a charger on a hotel desk in Seoul, no text, no letters. 16:9]",
    "",
    "[IMAGE: 다이소 여행 코너 소품 — AI 생성]",
    "[IMAGE PROMPT: A photorealistic photograph of travel gear inside a Korean shop, no text, no letters. 16:9]",
  ].join("\n");

  const zeroMarkerDraft = "---\nkeyword: \"test\"\ntitle: \"제목\"\n---\n\n**본문**\n마커가 전혀 없습니다.";

  let retryAttempt = 0;
  const retryRes = await runKoreaplainGeminiWriter({
    basePrompt: "base prompt",
    researchBody: "research body",
    specBundle,
    timeoutMs: 1000,
    runGemini: async () => {
      retryAttempt += 1;
      return {
        ok: true,
        output: retryAttempt === 1 ? zeroMarkerDraft : validDraftWith5Markers,
        durationMs: 1,
        model: "gemini",
      };
    },
  });
  assert.equal(retryRes.ok, true, "1차 0마커 -> 2차 5쌍 시 성공");
  if (retryRes.ok) {
    assert.equal(retryRes.attempts, 2);
    assert.equal(retryRes.markerCount, 5);
    assert.equal(retryRes.promptCount, 5);
  }

  let failAttempts = 0;
  const blockedRes = await runKoreaplainGeminiWriter({
    basePrompt: "base prompt",
    researchBody: "research body",
    specBundle,
    timeoutMs: 1000,
    runGemini: async () => {
      failAttempts += 1;
      return { ok: true, output: zeroMarkerDraft, durationMs: 1, model: "gemini" };
    },
  });
  assert.equal(blockedRes.ok, false, "1·2차 모두 0마커면 실패 처리(차단)");
  assert.equal(failAttempts, 2);
  console.log("  ✅ loadKoreaplainGeminiSpecBundle 및 runKoreaplainGeminiWriter 마커 검증·자동 재시도·차단 검증");

  // 10. Korea Plain 인터랙티브 도구 6종 + 허브 HTML/JS/JSON-LD 검증
  assert.equal(KOREA_TOOL_SPECS.length, 6, "도구 6종 확인");
  for (const spec of KOREA_TOOL_SPECS) {
    const html = buildKoreaToolHtml(spec, `https://www.koreaplain.com/p/${spec.id}.html`);
    const jsMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    assert(jsMatch, `${spec.id} 인라인 스크립트 존재`);
    new Function(jsMatch[1]);
    const ldMatches = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
    assert.equal(ldMatches.length, 2, `${spec.id} WebApplication + FAQPage JSON-LD 2종`);
    for (const m of ldMatches) {
      const parsed = JSON.parse(m[1]) as { "@type"?: string };
      assert(parsed["@type"] === "WebApplication" || parsed["@type"] === "FAQPage");
    }
  }
  const hubHtml = buildKoreaToolsHubHtml(
    KOREA_TOOL_SPECS.map((spec) => ({ spec, url: `https://www.koreaplain.com/p/${spec.id}.html` }))
  );
  assert(hubHtml.includes("Free Korea") || hubHtml.includes("kp-tool-hub-grid"), "허브 그리드 렌더링 확인");
  console.log("  ✅ Korea Plain 인터랙티브 도구 6종 + 허브 HTML/JS/JSON-LD 검증");

  // 11. AI 큐레이터(ai_curator) 라벨·차단·자동완성 우회 검증
  assert.deepEqual(koreaplainLabelsFor({ seedQuery: "ai_curator:Arrival & Transit" }), ["Arrival & Transit"]);
  assert.deepEqual(koreaplainLabelsFor({ seedQuery: "ai_curator:Everyday Korea" }), ["Everyday Korea"]);
  assert.deepEqual(koreaplainLabelsFor({ seedQuery: "ai_curator:Food & Ordering" }), ["Food & Ordering"]);

  const rawAiJson = [
    "```json",
    JSON.stringify([
      { topic: "korea pocket wifi vs esim", pillar: "Arrival & Transit", reason: "차단 대상", score: 95 },
      { topic: "does usps ship to south korea", pillar: "Everyday Korea", reason: "잡음 차단 대상", score: 92 },
      { topic: "what is kimchi", pillar: "Food & Ordering", reason: "단순 정의 차단 대상", score: 90 },
      { topic: "t-money refund fee at incheon airport", pillar: "Arrival & Transit", reason: "공항 현금 환불 수수료", toolConnection: "Incheon Airport to Seoul Transit Calculator", score: 91 },
      { topic: "seoul station city airport terminal check in rules", pillar: "Arrival & Transit", reason: "2026 항공사 조건", score: 87 },
      { topic: "wowpass vs namane card foreign card top up", pillar: "Everyday Korea", reason: "수수료 비교", score: 89 },
      { topic: "olive young instant tax refund minimum purchase", pillar: "Everyday Korea", reason: "즉시환급 한도", toolConnection: "Korea VAT Tax Refund Calculator", score: 88 },
      { topic: "korean restaurant kiosk foreign card payment guide", pillar: "Food & Ordering", reason: "무인 키오스크 결제 오류", score: 86 },
      { topic: "how to split bill in korean bbq restaurant", pillar: "Food & Ordering", reason: "더치페이", toolConnection: "Korean Restaurant Bill Split & No-Tip Calculator", score: 84 },
    ]),
    "```",
  ].join("\n");
  const parsedAi = parseAiCuratedTopics(rawAiJson);
  assert.equal(parsedAi.length, 6, `차단 3건 제거 후 6건 남아야 함 (실제 ${parsedAi.length})`);

  let autocompleteCalls = 0;
  let redditCalls = 0;
  const aiDryResult = await runKoreaplainTopicCollection({
    mode: "ai_curator",
    dryRun: true,
    topicsPerRun: 5,
    loadLiveTitles: async () => ["How to Use T-money in Seoul"],
    loadExistingTopics: async () => [],
    fetchSuggestions: async () => {
      autocompleteCalls += 1;
      return [];
    },
    fetchRedditTitles: async () => {
      redditCalls += 1;
      return [];
    },
    curateWithAi: async () => ({ ok: true, text: rawAiJson, groundingCount: 4 }),
    log: () => {},
  });
  assert.equal(aiDryResult.status, "dry_run");
  assert.equal(aiDryResult.topics.length, 5, "AI 큐레이터 최종 5건 선정");
  assert.equal(autocompleteCalls, 0, "ai_curator 모드에서 자동완성 호출 0회");
  assert.equal(redditCalls, 0, "ai_curator 모드에서 레딧 호출 0회");
  console.log("  ✅ AI 큐레이터(ai_curator) 라벨·차단·자동완성/레딧 우회 검증");

  console.log("\n✅ testKoreaplainAdsenseEngine 전체 통과");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
