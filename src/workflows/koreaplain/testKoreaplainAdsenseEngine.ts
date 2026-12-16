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

async function main() {
  // 1. 3대 필러 시드 검증
  assert.equal(KOREAPLAIN_PILLAR_LABELS.length, 3);
  assert.equal(KOREAPLAIN_ADSENSE_PILLAR_SEEDS.length, 45);
  assert.deepEqual(koreaplainLabelsFor({ seedQuery: "incheon airport to seoul" }), ["Arrival & Transit"]);
  assert.deepEqual(koreaplainLabelsFor({ seedQuery: "korean pharmacy otc medicine" }), ["Everyday Korea"]);
  assert.deepEqual(koreaplainLabelsFor({ seedQuery: "how to order korean kiosk" }), ["Food & Ordering"]);
  console.log("  ✅ 3대 필러 45개 시드 및 라벨 매핑 검증");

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

  console.log("\n✅ testKoreaplainAdsenseEngine 전체 통과");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
