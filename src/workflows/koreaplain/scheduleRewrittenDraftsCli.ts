/**
 * 리라이트 완료된 Blogger DRAFT 10편에 로컬 WebP 인포그래픽(assets/koreaplain-rewrites/)을
 * korea-manual-images-2026 Pages로 안전 배포(pages_deploy_lock) → 본문 삽입 →
 * 격일(2일 간격, 09:00 KST) 자동 예약 발행(posts.publish publishDate)한다.
 *
 * 사용: npm run koreaplain:schedule-drafts -- [--apply]
 */

import "dotenv/config";

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { loadKoreaplainImagesConfig } from "../../config/koreaplainImages.js";
import { KOREAPLAIN_BLOGGER_BLOG_ID } from "../../config/publishTargets.js";
import { defaultRehostDeps, rehostImagesToPages } from "../../services/images/rehostImagesToPages.js";
import { BloggerClient } from "../../services/publish/blogger/BloggerClient.js";
import type { ManuscriptImage } from "../manuscripts/manuscriptManifest.js";

type RewriteDraftItem = {
  postId: string;
  webpFile: string;
  alt: string;
  caption: string;
};

const REWRITE_ITEMS: readonly RewriteDraftItem[] = [
  {
    postId: "6716927644949715724",
    webpFile: "ktx-guide-comparison.webp",
    alt: "Comparison chart of KTX, SRT, and Express Bus in Korea showing Seoul-Busan travel time, fares, departure stations, and booking apps",
    caption: "KTX vs. SRT vs. Express Bus Comparison (Seoul–Busan)",
  },
  {
    postId: "2026574657918072353",
    webpFile: "tteokbokki-order-guide.webp",
    alt: "Comparison chart of ordering tteokbokki in Korea at street stalls, spicy franchise chains, and mild rose tteokbokki shops",
    caption: "How to Order Tteokbokki in Korea: Stalls vs. Chains vs. Rosé",
  },
  {
    postId: "1968969097990303821",
    webpFile: "chuseok-travel-guide.webp",
    alt: "Chart showing what is open, reduced, or closed in Korea during Chuseok including palaces, convenience stores, malls, KTX trains, and restaurants",
    caption: "Chuseok in Korea: What's Open vs. Closed",
  },
  {
    postId: "5733751831373029698",
    webpFile: "pajeon-ordering-guide.webp",
    alt: "Comparison chart of Haemul Pajeon, Kimchijeon, and Bindaetteok in Korea showing prices, serving sizes, spice levels, and drink pairings",
    caption: "Korean Jeon (Pancake) Ordering Guide",
  },
  {
    postId: "4872080166138490193",
    webpFile: "highway-rest-stop-guide.webp",
    alt: "Overview of Korean highway rest stops (Hyugeso) showing outdoor snacks, food court prices, gas, EV charging, and bus break tips",
    caption: "Korean Highway Rest Stops (Hyugeso) Overview",
  },
  {
    postId: "4638274494833971859",
    webpFile: "restaurant-call-button-guide.webp",
    alt: "Guide to Korean restaurant table tools showing call buttons, table tablets, utensil drawers, self-serve water, and paying at the front counter",
    caption: "Korean Restaurant Ordering & Table Tools",
  },
  {
    postId: "118954677198048397",
    webpFile: "korean-breakfast-guide.webp",
    alt: "Comparison of early-morning breakfast options in Korea before 10 AM including street toast, kimbap, 24-hour gukbap soup, bakeries, and convenience stores",
    caption: "Where to Eat Breakfast in Korea Before 10 AM",
  },
  {
    postId: "1256385110085537025",
    webpFile: "seoul-michelin-booking.webp",
    alt: "Comparison of Michelin Bib Gourmand, Michelin Selected, and 1-to-3 Star restaurants in Seoul showing prices, CatchTable Global booking, and walk-in tips",
    caption: "Seoul Michelin Tiers & CatchTable Global Guide",
  },
  {
    postId: "579621501972882062",
    webpFile: "korean-nunchi-etiquette.webp",
    alt: "Overview of Korean Nunchi social etiquette covering subway cues, dining and cafe norms, and indirect social signals",
    caption: "Korean Nunchi: Everyday Situational Etiquette",
  },
  {
    postId: "6485831522985505671",
    webpFile: "korean-greeting-etiquette.webp",
    alt: "Comparison of Korean greeting etiquette showing 15-degree casual nod, 30-degree bow with two-handed handshake, and 45-degree formal bow",
    caption: "How to Greet People in Korea: Bows & Handshakes",
  },
];

function escapeAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function injectHostedFigure(html: string, imageUrl: string, item: RewriteDraftItem): string {
  const figure =
    `<figure class="kp-infographic" style="margin:24px 0;text-align:center;">` +
    `<img src="${escapeAttr(imageUrl)}" alt="${escapeAttr(item.alt)}" width="1200" height="675" loading="lazy" ` +
    `style="max-width:100%;height:auto;border-radius:12px;border:1px solid #E2E8F0;" />` +
    `<figcaption style="font-size:0.88em;color:#64748B;margin-top:8px;">${escapeAttr(item.caption)}</figcaption>` +
    `</figure>`;

  const placeholderRe = /<!--\s*VISUAL_PLACEHOLDER:[^>]*-->/i;
  if (placeholderRe.test(html)) {
    return html.replace(placeholderRe, figure);
  }
  if (html.includes(imageUrl)) return html;
  const firstH2 = html.search(/<h2\b/i);
  if (firstH2 !== -1) return `${html.slice(0, firstH2)}${figure}\n${html.slice(firstH2)}`;
  return `${figure}\n${html}`;
}

/** 내일 오전 09:00 KST (00:00 UTC)부터 2일(48시간) 간격 예약 시각 계산. */
function computeScheduleDates(count: number, now = new Date()): Date[] {
  const baseUtcMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0);
  return Array.from({ length: count }, (_, idx) => new Date(baseUtcMidnight + idx * 2 * 24 * 60 * 60 * 1000));
}

async function main() {
  const apply = process.argv.includes("--apply");
  const scheduleDates = computeScheduleDates(REWRITE_ITEMS.length);

  console.log(`리라이트 DRAFT 10편 예약 발행 계획 (apply=${apply}):`);
  for (const [idx, item] of REWRITE_ITEMS.entries()) {
    console.log(`  ${idx + 1}. ${item.postId} | ${item.webpFile} | 예약: ${scheduleDates[idx].toISOString()}`);
  }

  if (!apply) {
    console.log("\nℹ️ dry-run 모드입니다. 실제 배포 및 예약 발행을 실행하려면 --apply 를 추가하세요.");
    return;
  }

  const imagesConfig = loadKoreaplainImagesConfig();
  if (!imagesConfig.enabled) {
    throw new Error("KSCENE_IMAGES_PAGES_PROJECT / CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN 설정 필요");
  }

  const blogger = new BloggerClient({ blogId: KOREAPLAIN_BLOGGER_BLOG_ID });
  const baseDeps = defaultRehostDeps();
  const assetsDir = resolve("assets/koreaplain-rewrites");
  let scheduled = 0;

  for (const [idx, item] of REWRITE_ITEMS.entries()) {
    console.log(`\n▶ [${idx + 1}/10] 처리 중: ${item.postId} (${item.webpFile})`);
    const contentRes = await blogger.getPostContent(item.postId);
    if (!contentRes.ok) {
      console.error(`⚠️ 글 조회 실패 (${item.postId}): ${contentRes.error}`);
      continue;
    }

    const localPath = resolve(assetsDir, item.webpFile);
    const localUrl = `file://${localPath}`;
    const manifestImage: ManuscriptImage = {
      index: 1,
      description: item.caption,
      prompt: item.alt,
      url: localUrl,
      provider: "koreaplain-card-webp",
      fileName: item.webpFile,
    };

    const rehostRes = await rehostImagesToPages(
      { jobId: `rewrite-${item.postId.slice(-8)}`, images: [manifestImage], config: imagesConfig },
      {
        ...baseDeps,
        fetchBytes: async (url: string) => {
          if (url.startsWith("file://")) {
            const bytes = await readFile(url.slice("file://".length));
            return { bytes: new Uint8Array(bytes), contentType: "image/webp" };
          }
          return baseDeps.fetchBytes(url);
        },
      }
    );

    const hostedUrl = rehostRes.images[0]?.url;
    if (!rehostRes.complete || !hostedUrl || hostedUrl.startsWith("file://")) {
      console.error(`⚠️ Pages 배포 실패 (${item.postId}): ${rehostRes.failures.join("; ")}`);
      continue;
    }

    const updatedHtml = injectHostedFigure(contentRes.content, hostedUrl, item);
    const patched = await blogger.patchPostContent(item.postId, updatedHtml);
    if (!patched.ok) {
      console.error(`⚠️ 본문 패치 실패 (${item.postId}): ${patched.error}`);
      continue;
    }

    const pubDate = scheduleDates[idx];
    const published = await blogger.publishPost(item.postId, pubDate);
    if (!published.ok) {
      console.error(`⚠️ 예약 발행 실패 (${item.postId}): ${published.error}`);
      continue;
    }

    scheduled += 1;
    console.log(`✅ 예약 완료 (${scheduled}/10): ${hostedUrl} -> ${pubDate.toISOString()} (${published.status})`);
  }

  console.log(`\n🎉 총 ${scheduled}/${REWRITE_ITEMS.length}편 이미지 호스팅 및 격일 예약 발행 완료!`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
