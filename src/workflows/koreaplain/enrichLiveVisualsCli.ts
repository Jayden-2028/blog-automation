/**
 * 이미지가 비어 있는 LIVE Blogger 포스트에 자체 제작 4:5 (1080×1350) D+ WebP 인포그래픽을 일괄 보강한다.
 *
 * 안전장치:
 * - 기본값은 dry-run(미리보기): `--apply` 없이는 Pages 배포나 Blogger 패치를 절대 하지 않는다.
 * - Pages 배포는 반드시 `rehostImagesToPages` + `defaultRehostDeps()`(Supabase `pages_deploy_lock` +
 *   `manifest.json` 스냅샷 재구성 + 15초 검증)를 경유하므로 기존 글 이미지 증발을 원천 차단한다.
 * - 사용:
 *   npm run koreaplain:enrich-visuals -- [--limit=N] [--post-id=ID] [--apply]
 */

import "dotenv/config";

import { parse as parseHtml } from "node-html-parser";

import { loadKoreaplainImagesConfig } from "../../config/koreaplainImages.js";
import { KOREAPLAIN_BLOGGER_BLOG_ID } from "../../config/publishTargets.js";
import { defaultRehostDeps } from "../../services/images/rehostImagesToPages.js";
import { BloggerClient } from "../../services/publish/blogger/BloggerClient.js";
import { generateAndHostKoreaplainInfographic } from "../images/extractKoreaplainInfographicSpec.js";
import {
  buildKoreaplainInfographicFigureHtml,
  insertKoreaplainInfographicHtml,
} from "../images/renderKoreaplainCardWebp.js";
import type { KoreaplainPillar } from "../images/renderKoreaplainCardWebp.js";

const PILLARS = new Set(["Arrival & Transit", "Everyday Korea", "Food & Ordering"]);

function parseCliArgs(argv: string[]): { apply: boolean; limit: number | null; postId: string | null } {
  let apply = false;
  let limit: number | null = null;
  let postId: string | null = null;
  for (const arg of argv) {
    if (arg === "--apply") apply = true;
    else if (arg.startsWith("--limit=")) {
      const n = Number.parseInt(arg.slice("--limit=".length), 10);
      if (Number.isFinite(n) && n > 0) limit = n;
    } else if (arg.startsWith("--post-id=")) {
      postId = arg.slice("--post-id=".length).trim() || null;
    }
  }
  return { apply, limit, postId };
}

function resolvePillar(labels: string[]): KoreaplainPillar {
  for (const lbl of labels) {
    if (PILLARS.has(lbl)) return lbl as KoreaplainPillar;
  }
  return "Everyday Korea";
}

async function main() {
  const { apply, limit, postId } = parseCliArgs(process.argv.slice(2));
  const blogger = new BloggerClient({ blogId: KOREAPLAIN_BLOGGER_BLOG_ID });
  const listed = await blogger.listLivePosts({ fetchBodies: true });
  if (!listed.ok) {
    console.error(`Blogger listLivePosts 실패: ${listed.error}`);
    process.exit(1);
  }

  let targets = listed.posts.filter((post) => {
    if (postId && post.id !== postId) return false;
    const root = parseHtml(post.content ?? "");
    return root.querySelectorAll("img").length === 0;
  });

  if (limit !== null) targets = targets.slice(0, limit);

  console.log(`이미지 없는 LIVE 포스트: ${targets.length}편 (전체 LIVE ${listed.posts.length}편)`);
  for (const [idx, post] of targets.entries()) {
    console.log(`  ${idx + 1}. [${post.labels[0] ?? "No Label"}] ${post.title} (${post.id})`);
  }

  if (!apply) {
    console.log("\nℹ️ dry-run 모드입니다. 실제 생성·Pages 배포·Blogger 패치를 실행하려면 --apply 를 추가하세요.");
    return;
  }

  const imagesConfig = loadKoreaplainImagesConfig();
  if (!imagesConfig.enabled) {
    console.error("오류: KSCENE_IMAGES_PAGES_PROJECT / CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN 설정이 필요합니다.");
    process.exit(1);
  }

  const baseDeps = defaultRehostDeps();
  let updated = 0;

  for (const post of targets) {
    const pillar = resolvePillar(post.labels);
    const plainText = parseHtml(post.content ?? "").text.replace(/\s+/g, " ").trim();
    console.log(`\n▶ 처리 중: ${post.title} (${post.id})`);

    try {
      const asset = await generateAndHostKoreaplainInfographic({
        jobId: `enrich-${post.id.slice(-8)}`,
        title: post.title,
        pillar,
        plainText,
        imagesConfig,
        rehostDeps: baseDeps,
      });
      if (!asset) {
        console.error(`⚠️ 인포그래픽 생성 건너뜀 (${post.id})`);
        continue;
      }

      const figureHtml = buildKoreaplainInfographicFigureHtml(asset);
      const newHtml = insertKoreaplainInfographicHtml(post.content ?? "", figureHtml);
      const patched = await blogger.patchPostContent(post.id, newHtml);
      if (!patched.ok) {
        console.error(`⚠️ Blogger 패치 실패 (${post.id}): ${patched.error}`);
        continue;
      }

      updated += 1;
      console.log(`✅ 완료 (${updated}/${targets.length}, variant=${asset.variant}): ${asset.imageUrl}`);
    } catch (err) {
      console.error(`⚠️ 처리 실패로 건너뜀 (${post.id}): ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  console.log(`\n🎉 총 ${updated}/${targets.length}편 이미지 보강 완료!`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
