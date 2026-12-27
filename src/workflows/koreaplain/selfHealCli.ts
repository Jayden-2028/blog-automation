/**
 * Korea Plain 주간 자가 점검 · 자동 결함 수정 · 결과 리포트 CLI.
 *
 * 1) LIVE 포스트 전수 점검: 3대 필러 분포, 이미지 누락/404, FAQ JSON-LD 누락 탐지
 * 2) --apply 시 안전한 결함 자동 복구:
 *    - 이미지 누락 포스트 -> 자체 4:5 D+ WebP 인포그래픽 자동 선택 + Pages(pages_deploy_lock) 배포 + 삽입
 *    - FAQPage JSON-LD 누락 포스트(회당 최대 5편) -> Gemini로 FAQ + JSON-LD 보강 후 패치
 * 3) 최근 7일 GSC(노출/클릭) + GA4(세션/조회수) 요약 + 애드센스 게이트 달성률 산출
 * 4) --notify 시 @KoreanManualBot 으로 최종 결과만 요약 리포트 발송
 *
 * 사용: npm run koreaplain:self-heal -- [--apply] [--notify] [--publish-drafts] [--faq-limit=N] [--photo-limit=N]
 */

import "dotenv/config";

import { parse as parseHtml } from "node-html-parser";

import { loadKoreaplainImagesConfig } from "../../config/koreaplainImages.js";
import { KOREAPLAIN_TRACK } from "../../config/koreaplainTrack.js";
import { KOREAPLAIN_BLOGGER_BLOG_ID } from "../../config/publishTargets.js";
import { TelegramNotifier, escapeTelegramHtml } from "../../notifications/TelegramNotifier.js";
import { resolveTrackCredentials } from "../../notifications/telegramTracks.js";
import { defaultRehostDeps } from "../../services/images/rehostImagesToPages.js";
import { runGeminiText } from "../../services/llm/runGeminiText.js";
import { BloggerClient } from "../../services/publish/blogger/BloggerClient.js";
import { supabase } from "../../services/supabase/client.js";
import { generateAndHostKoreaplainInfographic } from "../images/extractKoreaplainInfographicSpec.js";
import {
  buildKoreaplainInfographicFigureHtml,
  insertKoreaplainInfographicHtml,
} from "../images/renderKoreaplainCardWebp.js";
import { publishArticleToBlogspot } from "../publish/publishArticleToBlogspot.js";
import {
  DEFAULT_TARGET_PHOTOS,
  countScenePhotos,
  enrichSinglePostScenePhotos,
} from "./enrichAllPhotosCli.js";

const PILLARS = ["Arrival & Transit", "Everyday Korea", "Food & Ordering"] as const;

function parseBoundedIntFlag(argv: string[], prefix: string, fallback: number, min: number, max: number): number {
  const hit = argv.find((a) => a.startsWith(prefix));
  if (!hit) return fallback;
  const n = Number.parseInt(hit.slice(prefix.length), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

async function promotePendingKoreaplainDrafts(): Promise<number> {
  if (!KOREAPLAIN_BLOGGER_BLOG_ID) {
    console.warn("⚠️ [self-heal] KOREAPLAIN_BLOGGER_BLOG_ID 미설정 - 초안 공개 승격을 건너뜁니다");
    return 0;
  }
  const { data: pendingPubs, error: pubErr } = await supabase
    .from("publications")
    .select("article_id, published_url")
    .eq("platform", "blogspot")
    .eq("status", "pending")
    .ilike("published_url", `%/post/edit/${KOREAPLAIN_BLOGGER_BLOG_ID}/%`);
  if (pubErr) {
    console.warn(`⚠️ [self-heal] 보류 초안 조회 실패: ${pubErr.message}`);
    return 0;
  }
  const articleIds = [...new Set((pendingPubs ?? []).map((p) => Number(p.article_id)).filter((n) => Number.isFinite(n)))];
  if (articleIds.length === 0) {
    console.log("ℹ️ [self-heal] 공개 승격할 대기 초안 없음");
    return 0;
  }

  const { data: articleRows, error: artErr } = await supabase
    .from("articles")
    .select("id, job_id")
    .in("id", articleIds);
  if (artErr) {
    console.warn(`⚠️ [self-heal] 초안 article→job 매핑 실패: ${artErr.message}`);
    return 0;
  }
  const jobIds = [...new Set((articleRows ?? []).map((r) => String(r.job_id ?? "")).filter(Boolean))];
  console.log(`▶ [self-heal] 대기 초안 ${jobIds.length}건 LIVE 공개 승격 시작`);

  let promoted = 0;
  for (const jobId of jobIds) {
    try {
      const res = await publishArticleToBlogspot(jobId, { asDraft: false });
      if (res.ok && !res.isDraft) {
        promoted += 1;
        console.log(`✅ [self-heal] 초안 공개 승격 완료 (${jobId}): ${res.url}`);
      } else if (res.ok) {
        console.warn(`⚠️ [self-heal] 초안이 여전히 draft 상태 (${jobId}): ${res.url}`);
      } else {
        console.warn(`⚠️ [self-heal] 초안 공개 승격 실패 (${jobId}): ${res.reason} — ${res.detail}`);
      }
    } catch (err) {
      console.warn(`⚠️ [self-heal] 초안 공개 승격 예외 (${jobId}): ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return promoted;
}

async function checkImageLive(url: string): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    const res = await fetch(url, { method: "HEAD", signal: controller.signal });
    clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}

async function generateFaqBlock(title: string, plainText: string): Promise<string | null> {
  const prompt = `Based on this Korea Plain article, write a concise 4-question FAQ section in HTML + a valid FAQPage JSON-LD script.
Title: ${title}
Article text:
${plainText.slice(0, 4000)}

Rules:
- Use ONLY facts supported by the article. Plain English, practical tone.
- Return ONLY raw HTML (no markdown fences) starting with <h2>Frequently Asked Questions (FAQ)</h2> followed by 4 <h3>/<p> pairs and ending with <script type="application/ld+json">{...}</script>.`;

  const res = await runGeminiText({ prompt, temperature: 0.2 });
  if (!res.ok) return null;
  const cleaned = res.output.replace(/^```(?:html)?\s*\n?/i, "").replace(/\n?```\s*$/, "").trim();
  const match = cleaned.match(/<script\s+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!match) return null;
  try {
    JSON.parse(match[1]);
    return cleaned;
  } catch {
    return null;
  }
}

async function fetchWeeklyAnalytics(): Promise<{
  impressions7d: number | null;
  clicks7d: number | null;
  gaSessions7d: number | null;
  gaViews7d: number | null;
}> {
  const since = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  let impressions7d: number | null = null;
  let clicks7d: number | null = null;
  let gaSessions7d: number | null = null;
  let gaViews7d: number | null = null;

  try {
    const { data } = await supabase
      .from("search_performance_daily")
      .select("impressions,clicks,page_url")
      .gte("date", since)
      .ilike("page_url", "%koreaplain%");
    if (data && data.length > 0) {
      impressions7d = data.reduce((acc, r) => acc + Number(r.impressions ?? 0), 0);
      clicks7d = data.reduce((acc, r) => acc + Number(r.clicks ?? 0), 0);
    }
  } catch {
    // ignore if table/query unavailable
  }

  try {
    const { data } = await supabase
      .from("ga4_performance_daily")
      .select("sessions,page_views,property_label")
      .gte("date", since);
    if (data && data.length > 0) {
      gaSessions7d = data.reduce((acc, r) => acc + Number(r.sessions ?? 0), 0);
      gaViews7d = data.reduce((acc, r) => acc + Number(r.page_views ?? 0), 0);
    }
  } catch {
    // ignore
  }

  return { impressions7d, clicks7d, gaSessions7d, gaViews7d };
}

async function main() {
  const argv = process.argv.slice(2);
  const apply = argv.includes("--apply");
  const notify = argv.includes("--notify");
  const publishDrafts = argv.includes("--publish-drafts");
  const faqLimit = parseBoundedIntFlag(argv, "--faq-limit=", 5, 1, 50);
  const photoLimit = parseBoundedIntFlag(argv, "--photo-limit=", 3, 1, 15);

  let publishedDrafts = 0;
  if (apply && publishDrafts) {
    publishedDrafts = await promotePendingKoreaplainDrafts();
  }

  const blogger = new BloggerClient({ blogId: KOREAPLAIN_BLOGGER_BLOG_ID });
  const listed = await blogger.listLivePosts({ fetchBodies: true });
  if (!listed.ok) {
    throw new Error(`Blogger listLivePosts 실패: ${listed.error}`);
  }

  const posts = listed.posts;
  const pillarCounts: Record<string, number> = {
    "Arrival & Transit": 0,
    "Everyday Korea": 0,
    "Food & Ordering": 0,
    Other: 0,
  };

  const missingImagePosts: typeof posts = [];
  const underPhotoPosts: Array<{ post: (typeof posts)[number]; needed: number; existingDescriptions: string[] }> = [];
  const missingFaqPosts: typeof posts = [];
  let brokenImages = 0;

  for (const post of posts) {
    const primary = post.labels.find((l) => (PILLARS as readonly string[]).includes(l));
    pillarCounts[primary ?? "Other"] += 1;

    const root = parseHtml(post.content ?? "");
    const imgs = root.querySelectorAll("img");
    if (imgs.length === 0) {
      missingImagePosts.push(post);
    } else {
      for (const img of imgs.slice(0, 2)) {
        const src = img.getAttribute("src") ?? "";
        if (src.startsWith("http") && !(await checkImageLive(src))) {
          brokenImages += 1;
        }
      }
    }

    const { photoCount, existingDescriptions } = countScenePhotos(post.content ?? "");
    if (photoCount < DEFAULT_TARGET_PHOTOS) {
      underPhotoPosts.push({ post, needed: DEFAULT_TARGET_PHOTOS - photoCount, existingDescriptions });
    }

    if (!(post.content ?? "").includes("FAQPage")) {
      missingFaqPosts.push(post);
    }
  }

  let healedImages = 0;
  let healedPhotos = 0;
  let healedFaqs = 0;

  if (apply) {
    // 1) 이미지 누락 포스트 자동 4:5 WebP 인포그래픽 보강
    const imagesConfig = loadKoreaplainImagesConfig();
    if (imagesConfig.enabled && missingImagePosts.length > 0) {
      const baseDeps = defaultRehostDeps();
      for (const post of missingImagePosts.slice(0, 5)) {
        const pillar = (post.labels.find((l) => (PILLARS as readonly string[]).includes(l)) ??
          "Everyday Korea") as (typeof PILLARS)[number];
        const plain = parseHtml(post.content ?? "").text.replace(/\s+/g, " ").trim();
        try {
          const asset = await generateAndHostKoreaplainInfographic({
            jobId: `heal-${post.id.slice(-8)}`,
            title: post.title,
            pillar,
            plainText: plain,
            imagesConfig,
            rehostDeps: baseDeps,
          });
          if (!asset) continue;
          const figure = buildKoreaplainInfographicFigureHtml(asset);
          const nextHtml = insertKoreaplainInfographicHtml(post.content ?? "", figure);
          const patched = await blogger.patchPostContent(post.id, nextHtml);
          if (patched.ok) {
            post.content = nextHtml;
            healedImages += 1;
          }
        } catch (err) {
          console.warn(`⚠️ [self-heal] 인포그래픽 보강 실패 (${post.id}): ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }

    // 2) 실사 이미지 5장 미만 포스트 자동 보강
    if (imagesConfig.enabled && underPhotoPosts.length > 0) {
      const baseDeps = defaultRehostDeps();
      for (const item of underPhotoPosts.slice(0, photoLimit)) {
        const res = await enrichSinglePostScenePhotos({
          post: item.post,
          needed: item.needed,
          existingDescriptions: item.existingDescriptions,
          blogger,
          imagesConfig,
          baseDeps,
          jobIdPrefix: "sh",
        });
        if (res.ok) {
          item.post.content = res.nextHtml;
          healedPhotos += 1;
        }
      }
    }

    // 3) FAQ JSON-LD 누락 포스트 자동 보강
    for (const post of missingFaqPosts.slice(0, faqLimit)) {
      const plain = parseHtml(post.content ?? "").text.replace(/\s+/g, " ").trim();
      const faqHtml = await generateFaqBlock(post.title, plain);
      if (!faqHtml) {
        console.warn(`⚠️ [self-heal] FAQ 생성 실패 (${post.id}): ${post.title}`);
        continue;
      }
      const nextHtml = `${post.content ?? ""}\n${faqHtml}`;
      const patched = await blogger.patchPostContent(post.id, nextHtml);
      if (patched.ok) {
        healedFaqs += 1;
        console.log(`✅ [self-heal] FAQ+JSON-LD 보강 (${healedFaqs}/${Math.min(faqLimit, missingFaqPosts.length)}): ${post.title}`);
      } else {
        console.warn(`⚠️ [self-heal] FAQ 패치 실패 (${post.id}): ${patched.error}`);
      }
    }
  }

  const analytics = await fetchWeeklyAnalytics();
  const minCatCount = Math.min(
    pillarCounts["Arrival & Transit"],
    pillarCounts["Everyday Korea"],
    pillarCounts["Food & Ordering"]
  );
  const gscDailyAvg = analytics.impressions7d !== null ? Math.round(analytics.impressions7d / 7) : null;

  const summaryLines = [
    `📊 <b>Korea Plain 주간 자가 점검 &amp; 복구 리포트</b>`,
    ``,
    `<b>1. 블로그 현황 (LIVE ${posts.length}편)</b>`,
    `• Arrival &amp; Transit: ${pillarCounts["Arrival & Transit"]}편 | Everyday Korea: ${pillarCounts["Everyday Korea"]}편 | Food &amp; Ordering: ${pillarCounts["Food & Ordering"]}편`,
    `• 깨진 이미지(404): ${brokenImages}건 | 이미지 누락: ${missingImagePosts.length}편 | 실사 부족(&lt;${DEFAULT_TARGET_PHOTOS}장): ${underPhotoPosts.length}편 | FAQ 누락: ${missingFaqPosts.length}편`,
    ``,
    `<b>2. 자동 복구 결과 (${apply ? "적용" : "dry-run"})</b>`,
    ...(publishedDrafts > 0 ? [`• 초안 → LIVE 공개 승격: <b>${publishedDrafts}편</b>`] : []),
    `• 인포그래픽 WebP 보강: <b>${healedImages}편</b>`,
    `• 실사 이미지 5장 맞춤 보강: <b>${healedPhotos}편</b>`,
    `• FAQ + JSON-LD 자동 보강: <b>발견 ${missingFaqPosts.length}편 / 보강 ${healedFaqs}편</b>`,
    ``,
    `<b>3. GSC &amp; GA4 추이 (최근 집계)</b>`,
    `• GSC 노출: ${analytics.impressions7d ?? "수집 대기"} (일평균 ${gscDailyAvg ?? "-"}회 / 목표 100회+)`,
    `• GSC 클릭: ${analytics.clicks7d ?? "-"} | GA4 세션: ${analytics.gaSessions7d ?? "-"} / 조회: ${analytics.gaViews7d ?? "-"}`,
    ``,
    `<b>4. 애드센스 게이트 판정</b>`,
    `• 5편 미만 카테고리 0개: ${minCatCount >= 5 ? "✅ PASS" : "❌ FAIL"}`,
    `• 깨진 이미지 0건: ${brokenImages === 0 ? "✅ PASS" : "❌ FAIL"}`,
    `• 일 노출 100회+ 회복: ${gscDailyAvg !== null && gscDailyAvg >= 100 ? "✅ PASS" : "⏳ 모니터링 중"}`,
  ];

  const reportText = summaryLines.join("\n");
  console.log(reportText.replace(/<[^>]+>/g, ""));

  if (notify) {
    const notifier = new TelegramNotifier(resolveTrackCredentials(KOREAPLAIN_TRACK));
    await notifier.sendMessages([{ text: reportText }]);
    console.log("\n✅ Telegram 리포트 발송 완료");
  }
}

main().catch((err) => {
  console.error(escapeTelegramHtml(err instanceof Error ? err.message : String(err)));
  process.exit(1);
});
