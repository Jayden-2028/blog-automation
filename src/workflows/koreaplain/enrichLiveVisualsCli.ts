/**
 * 이미지가 비어 있는 LIVE Blogger 포스트에 자체 제작 1600×900 WebP 인포그래픽 카드를 일괄 보강한다.
 *
 * 안전장치:
 * - 기본값은 dry-run(미리보기): `--apply` 없이는 Pages 배포나 Blogger 패치를 절대 하지 않는다.
 * - Pages 배포는 반드시 `rehostImagesToPages` + `defaultRehostDeps()`(Supabase `pages_deploy_lock` +
 *   `manifest.json` 스냅샷 재구성 + 15초 검증)를 경유하므로 기존 글 이미지 증발을 원천 차단한다.
 * - 사용:
 *   npm run koreaplain:enrich-visuals -- [--limit=N] [--post-id=ID] [--apply]
 */

import "dotenv/config";

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as parseHtml } from "node-html-parser";

import { loadKoreaplainImagesConfig } from "../../config/koreaplainImages.js";
import { KOREAPLAIN_BLOGGER_BLOG_ID } from "../../config/publishTargets.js";
import { defaultRehostDeps, rehostImagesToPages } from "../../services/images/rehostImagesToPages.js";
import { runGeminiText } from "../../services/llm/runGeminiText.js";
import { BloggerClient } from "../../services/publish/blogger/BloggerClient.js";
import type { ManuscriptImage } from "../manuscripts/manuscriptManifest.js";
import { renderKoreaplainCardWebp } from "../images/renderKoreaplainCardWebp.js";
import type { KoreaplainInfographicInput } from "../images/renderKoreaplainCardWebp.js";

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

function resolvePillar(labels: string[]): KoreaplainInfographicInput["pillar"] {
  for (const lbl of labels) {
    if (PILLARS.has(lbl)) return lbl as KoreaplainInfographicInput["pillar"];
  }
  return "Everyday Korea";
}

function escapeAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function insertFigureIntoHtml(html: string, imageUrl: string, altText: string, caption: string): string {
  const figureHtml =
    `<figure class="kp-infographic" style="margin:24px 0;text-align:center;">` +
    `<img src="${escapeAttr(imageUrl)}" alt="${escapeAttr(altText)}" width="1600" height="900" loading="lazy" ` +
    `style="max-width:100%;height:auto;border-radius:12px;border:1px solid #E2E8F0;" />` +
    `<figcaption style="font-size:0.88em;color:#64748B;margin-top:8px;">${escapeAttr(caption)}</figcaption>` +
    `</figure>`;

  const firstH2 = html.search(/<h2\b/i);
  if (firstH2 !== -1) {
    return `${html.slice(0, firstH2)}${figureHtml}\n${html.slice(firstH2)}`;
  }
  const firstEndP = html.search(/<\/p>/i);
  if (firstEndP !== -1) {
    const idx = firstEndP + 4;
    return `${html.slice(0, idx)}\n${figureHtml}${html.slice(idx)}`;
  }
  return `${figureHtml}\n${html}`;
}

async function extractCardSpec(
  title: string,
  pillar: KoreaplainInfographicInput["pillar"],
  plainText: string
): Promise<KoreaplainInfographicInput> {
  const prompt = `Extract a concise 3-card comparison or step-summary infographic from this Korea Plain article.
Title: ${title}
Pillar: ${pillar}
Article excerpt:
${plainText.slice(0, 4500)}

Strict rules:
- Use ONLY facts, prices, rules, or steps explicitly present in the article text above. Do NOT invent numbers.
- Keep each card concise (3-4 short key-value rows, max 28 chars per value).
- Return ONLY valid JSON matching:
{
  "title": "Short visual title (max 52 chars)",
  "subtitle": "1-line subtitle (max 75 chars)",
  "pill": "Short highlight badge (max 24 chars)",
  "cards": [
    {"tag": "2 words", "title": "Card title", "subtitle": "Short sub", "rows": [["Label", "Value"]], "tip": "1 short practical tip"}
  ],
  "alt": "Descriptive English alt text for SEO",
  "caption": "Short English caption"
}`;

  const res = await runGeminiText({ prompt, temperature: 0.2 });
  if (!res.ok) throw new Error(`Gemini card extraction failed: ${res.error}`);
  const cleaned = res.output.replace(/^```(?:json)?\s*\n?/i, "").replace(/\n?```\s*$/i, "").trim();
  const parsed = JSON.parse(cleaned) as {
    title: string;
    subtitle: string;
    pill: string;
    cards: KoreaplainInfographicInput["cards"];
  };
  return {
    pillar,
    title: parsed.title || title.slice(0, 52),
    subtitle: parsed.subtitle || "Practical summary from Korea Plain",
    pill: parsed.pill || pillar,
    cards: parsed.cards ?? [],
  };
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
  const tempDir = await mkdtemp(join(tmpdir(), "kp-enrich-"));
  let updated = 0;

  try {
    for (const post of targets) {
      const pillar = resolvePillar(post.labels);
      const plainText = parseHtml(post.content ?? "").text.replace(/\s+/g, " ").trim();
      console.log(`\n▶ 처리 중: ${post.title} (${post.id})`);

      const spec = await extractCardSpec(post.title, pillar, plainText);
      const webpBuffer = await renderKoreaplainCardWebp(spec);
      const localFile = join(tempDir, `${post.id}.webp`);
      await writeFile(localFile, webpBuffer);

      const jobKey = `enrich-${post.id.slice(-8)}`;
      const localUrl = `file://${localFile}`;
      const manifestImage: ManuscriptImage = {
        index: 1,
        description: `${spec.title} — ${spec.subtitle}`,
        prompt: spec.subtitle,
        url: localUrl,
        provider: "koreaplain-card-webp",
        fileName: `${post.id}.webp`,
      };

      const rehostResult = await rehostImagesToPages(
        { jobId: jobKey, images: [manifestImage], config: imagesConfig },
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

      const hostedUrl = rehostResult.images[0]?.url;
      if (!rehostResult.complete || !hostedUrl || hostedUrl.startsWith("file://")) {
        console.error(`⚠️ Pages 배포 실패로 건너뜀 (${post.id}): ${rehostResult.failures.join("; ")}`);
        continue;
      }

      const newHtml = insertFigureIntoHtml(
        post.content ?? "",
        hostedUrl,
        `${spec.title} — ${spec.subtitle}`,
        `${spec.title} (${pillar})`
      );
      const patched = await blogger.patchPostContent(post.id, newHtml);
      if (!patched.ok) {
        console.error(`⚠️ Blogger 패치 실패 (${post.id}): ${patched.error}`);
        continue;
      }

      updated += 1;
      console.log(`✅ 완료 (${updated}/${targets.length}): ${hostedUrl}`);
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }

  console.log(`\n🎉 총 ${updated}/${targets.length}편 이미지 보강 완료!`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
