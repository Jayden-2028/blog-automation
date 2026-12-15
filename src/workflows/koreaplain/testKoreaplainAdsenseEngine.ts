/**
 * Antigravity 재설계 AdSense 엔진 단위 테스트:
 * 1) adsense_pillars 45개 시드 및 3대 필러 라벨 매핑
 * 2) KOREAPLAIN_WRITING_PROVIDER 스위치
 * 3) KOREAPLAIN_IMAGE_SOURCES=self_plus_kto (외부 웹 이미지 차단)
 * 4) renderKoreaplainCardWebp 1600x900 WebP 생성
 */

import { strict as assert } from "node:assert";
import {
  KOREAPLAIN_ADSENSE_PILLAR_SEEDS,
  KOREAPLAIN_PILLAR_LABELS,
  koreaplainLabelsFor,
} from "../../config/koreaplainSeeds.js";
import { parseKoreaplainWritingProvider } from "../../config/koreaplainWriting.js";
import { isUsableKoreaplainCandidate, koreaplainSourceMode } from "../images/koreaplainImageSources.js";
import { buildKoreaplainCardHtml, renderKoreaplainCardWebp } from "../images/renderKoreaplainCardWebp.js";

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

  // 4. HTML -> 1600x900 WebP 카드 렌더링 검증
  const html = buildKoreaplainCardHtml({
    pillar: "Arrival & Transit",
    title: "Incheon Airport to Seoul Comparison",
    subtitle: "AREX Express vs. All-Stop vs. Airport Limousine Bus",
    pill: "₩4,150 – ₩17,000",
    cards: [
      {
        tag: "Fastest",
        title: "AREX Express",
        subtitle: "Non-stop to Seoul Station",
        rows: [
          ["Time", "43–51 min"],
          ["Fare", "₩11,000"],
        ],
        tip: "Reserved seats & luggage racks included.",
      },
      {
        tag: "Budget",
        title: "AREX All-Stop",
        subtitle: "T-money commuter train",
        rows: [
          ["Time", "59–66 min"],
          ["Fare", "₩4,150–₩4,750"],
        ],
        tip: "Direct stop at Hongik Univ. Station.",
      },
      {
        tag: "Door-to-Door",
        title: "Limousine Bus",
        subtitle: "Myeongdong / Gangnam",
        rows: [
          ["Time", "60–90 min"],
          ["Fare", "₩17,000"],
        ],
        tip: "Best if carrying heavy suitcases.",
      },
    ],
  });
  assert(html.includes("1600px"));
  const webp = await renderKoreaplainCardWebp({
    pillar: "Arrival & Transit",
    title: "Incheon Airport to Seoul Comparison",
    subtitle: "AREX Express vs. All-Stop vs. Airport Limousine Bus",
    pill: "₩4,150 – ₩17,000",
    cards: [
      {
        tag: "Fastest",
        title: "AREX Express",
        subtitle: "Non-stop to Seoul Station",
        rows: [
          ["Time", "43–51 min"],
          ["Fare", "₩11,000"],
        ],
        tip: "Reserved seats & luggage racks included.",
      },
    ],
  });
  assert(webp.subarray(0, 4).toString("ascii") === "RIFF", "WebP RIFF header");
  assert(webp.length > 10000, `WebP size ${webp.length} > 10KB`);
  console.log(`  ✅ Playwright 1600x900 WebP 카드 렌더링 검증 (${(webp.length / 1024).toFixed(1)} KB)`);

  console.log("\n✅ testKoreaplainAdsenseEngine 전체 통과");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
