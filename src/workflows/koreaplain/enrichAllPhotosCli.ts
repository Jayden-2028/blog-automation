/**
 * 모든 Korea Plain 포스트(LIVE + SCHEDULED)의 비(非)인포그래픽 실사 이미지 수를 목표치(기본 5장)로 보강한다.
 * 기존 이미지·인포그래픽은 그대로 유지하고 부족한 수량만 실사 AI로 생성해
 * korea-manual-images-2026 Pages에 락 배포(pages_deploy_lock) 후 본문 <h2> 위치에 분산 삽입한다.
 *
 * 사용: npm run koreaplain:enrich-all-photos -- [--apply] [--limit=N] [--target=5] [--live-only] [--post-id=ID]
 */

import "dotenv/config";

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parse as parseHtml } from "node-html-parser";

import { loadKoreaplainImagesConfig } from "../../config/koreaplainImages.js";
import type { KoreaplainImagesConfig } from "../../config/koreaplainImages.js";
import { KOREAPLAIN_BLOGGER_BLOG_ID } from "../../config/publishTargets.js";
import { generateImage } from "../../services/images/generateImage.js";
import { defaultRehostDeps, rehostImagesToPages } from "../../services/images/rehostImagesToPages.js";
import type { RehostDeps } from "../../services/images/rehostImagesToPages.js";
import { runGeminiText } from "../../services/llm/runGeminiText.js";
import { BloggerClient } from "../../services/publish/blogger/BloggerClient.js";
import type { BloggerListedPost } from "../../services/publish/blogger/BloggerClient.js";
import { toKoreaplainAiPrompt } from "../images/koreaplainImageSources.js";
import type { ManuscriptImage } from "../manuscripts/manuscriptManifest.js";

export const DEFAULT_TARGET_PHOTOS = 5;
const COST_PER_IMAGE_USD = 0.0036;

export type SceneShot = {
  prompt: string;
  alt: string;
  caption: string;
};

function parseCliArgs(argv: string[]): {
  apply: boolean;
  limit: number | null;
  target: number;
  includeScheduled: boolean;
  postId: string | null;
} {
  let apply = false;
  let limit: number | null = null;
  let target = DEFAULT_TARGET_PHOTOS;
  let includeScheduled = true;
  let postId: string | null = null;

  for (const arg of argv) {
    if (arg === "--apply") apply = true;
    else if (arg === "--live-only") includeScheduled = false;
    else if (arg === "--include-scheduled") includeScheduled = true;
    else if (arg.startsWith("--limit=")) {
      const n = Number.parseInt(arg.slice("--limit=".length), 10);
      if (Number.isFinite(n) && n > 0) limit = n;
    } else if (arg.startsWith("--target=")) {
      const n = Number.parseInt(arg.slice("--target=".length), 10);
      if (Number.isFinite(n) && n > 0) target = n;
    } else if (arg.startsWith("--post-id=")) {
      postId = arg.slice("--post-id=".length).trim() || null;
    }
  }
  return { apply, limit, target, includeScheduled, postId };
}

export function countScenePhotos(html: string): { photoCount: number; existingDescriptions: string[] } {
  const root = parseHtml(html);
  const photoImgs = root.querySelectorAll("img").filter((img) => !img.closest(".kp-infographic"));
  const existingDescriptions: string[] = [];
  for (const img of photoImgs) {
    const alt = (img.getAttribute("alt") ?? "").trim();
    const fig = img.closest("figure");
    const cap = fig?.querySelector("figcaption")?.text.trim() ?? "";
    const desc = [alt, cap].filter(Boolean).join(" / ");
    if (desc) existingDescriptions.push(desc.slice(0, 140));
  }
  return { photoCount: photoImgs.length, existingDescriptions };
}

function escapeAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function normalizeCaption(caption: string, fallbackAlt: string): string {
  const base = (caption || fallbackAlt || "Scene in South Korea.").trim().replace(/\.?\s*Image:\s*AI-generated\.?$/i, "").trim();
  const clean = base.endsWith(".") ? base : `${base}.`;
  return `${clean} Image: AI-generated`;
}

function makeSceneFigure(url: string, shot: SceneShot): string {
  const caption = normalizeCaption(shot.caption, shot.alt);
  return (
    `<figure class="kp-scene-photo" style="margin:24px 0;text-align:center;">` +
    `<img src="${escapeAttr(url)}" alt="${escapeAttr(shot.alt)}" width="1536" height="864" loading="lazy" ` +
    `style="max-width:100%;height:auto;border-radius:12px;" />` +
    `<figcaption style="font-size:0.88em;color:#64748B;margin-top:8px;">${escapeAttr(caption)}</figcaption>` +
    `</figure>`
  );
}

/**
 * 기존 <img>/<figure>를 전혀 건드리지 않고 새 실사 figure들을 본문 <h2>(및 도입부) 위치에 고르게 분산 삽입한다.
 */
export function insertScenePhotosEvenly(html: string, urls: string[], shots: SceneShot[]): string {
  if (urls.length === 0 || urls.length !== shots.length) return html;
  const figures = urls.map((u, idx) => makeSceneFigure(u, shots[idx]));

  // 삽입 후보 오프셋 수집: 도입부(tldr-box 직후 또는 첫 </p> 직후) + 각 <h2> 직전(FAQ 제외 우선)
  const candidates: number[] = [];
  const tldrStart = html.indexOf("tldr-box");
  if (tldrStart !== -1) {
    const tldrEnd = html.indexOf("</div>", tldrStart);
    if (tldrEnd !== -1) candidates.push(tldrEnd + 6);
  }
  if (candidates.length === 0) {
    const firstEndP = html.search(/<\/p>/i);
    if (firstEndP !== -1) candidates.push(firstEndP + 4);
  }

  for (const m of html.matchAll(/<h2\b[^>]*>/gi)) {
    if (m.index !== undefined) candidates.push(m.index);
  }

  // 오프셋을 오름차순으로 정렬·중복 제거
  const sortedSlots = [...new Set(candidates)].sort((a, b) => a - b);

  // 삽입할 위치를 뒤에서부터 골라 인덱스 밀림 없이 삽입
  const insertions: Array<{ pos: number; html: string }> = [];
  if (sortedSlots.length === 0) {
    return `${html}\n${figures.join("\n")}`;
  }

  for (let i = 0; i < figures.length; i++) {
    // <h2>가 모자라면 마지막 슬롯이나 </p>에 분배
    const slotIdx = Math.min(
      sortedSlots.length - 1,
      Math.floor((i * sortedSlots.length) / figures.length)
    );
    insertions.push({ pos: sortedSlots[slotIdx], html: figures[i] });
  }

  // 동일 위치는 순서대로 묶고, 위치 내림차순으로 삽입
  const grouped = new Map<number, string[]>();
  for (const ins of insertions) {
    const list = grouped.get(ins.pos) ?? [];
    list.push(ins.html);
    grouped.set(ins.pos, list);
  }

  let out = html;
  for (const pos of [...grouped.keys()].sort((a, b) => b - a)) {
    const block = (grouped.get(pos) ?? []).join("\n");
    out = `${out.slice(0, pos)}\n${block}\n${out.slice(pos)}`;
  }
  return out;
}

export async function generateSceneShotsWithGemini(
  title: string,
  labels: string[],
  plainText: string,
  needed: number,
  existingDescriptions: string[]
): Promise<SceneShot[] | null> {
  const existingNote =
    existingDescriptions.length > 0
      ? `Already existing photos in this post (DO NOT duplicate these scenes):\n- ${existingDescriptions.join("\n- ")}`
      : "No existing real-world photos in this post yet.";

  const prompt = `Plan exactly ${needed} distinct, concrete photorealistic scene photos in South Korea to illustrate this article.
Title: ${title}
Labels: ${labels.join(", ") || "Korea Plain"}
Article excerpt:
${plainText.slice(0, 4500)}

${existingNote}

Strict rules:
- Return ONLY a valid JSON array of length ${needed}: [{"prompt": "...", "alt": "...", "caption": "..."}].
- Every "prompt" must describe a realistic Korean scene (places, transport, food, objects, actions) in natural daylight/lighting with NO readable text, NO signs/menus/price boards as information, NO close-up recognizable faces, ending with ", no text, no letters, 16:9".
- Every "alt" must be descriptive English (10-20 words).
- Every "caption" must be a concise 1-sentence English caption ending with "Image: AI-generated".
- Make each of the ${needed} shots visually distinct and directly tied to different sections of the article.`;

  const res = await runGeminiText({ prompt, temperature: 0.3 });
  if (!res.ok) {
    console.error(`⚠️ Gemini shot planning failed (${title}): ${res.error}`);
    return null;
  }

  try {
    const cleaned = res.output.replace(/^```(?:json)?\s*\n?/i, "").replace(/\n?```\s*$/, "").trim();
    const parsed = JSON.parse(cleaned) as unknown;
    if (!Array.isArray(parsed) || parsed.length === 0) return null;
    const valid = parsed
      .slice(0, needed)
      .filter((x): x is SceneShot => Boolean(x && typeof x.prompt === "string" && typeof x.alt === "string"))
      .map((x) => ({
        prompt: x.prompt.trim(),
        alt: x.alt.trim(),
        caption: normalizeCaption(typeof x.caption === "string" ? x.caption : x.alt, x.alt),
      }));
    return valid.length === needed ? valid : null;
  } catch (err) {
    console.error(`⚠️ Gemini shot JSON parse failed (${title}): ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

export async function enrichSinglePostScenePhotos(input: {
  post: BloggerListedPost;
  needed: number;
  existingDescriptions: string[];
  blogger: BloggerClient;
  imagesConfig: KoreaplainImagesConfig;
  baseDeps: RehostDeps;
  jobIdPrefix: string;
}): Promise<{ ok: true; added: number; nextHtml: string } | { ok: false; reason: string }> {
  const { post, needed, existingDescriptions, blogger, imagesConfig, baseDeps, jobIdPrefix } = input;
  const plain = parseHtml(post.content ?? "").text.replace(/\s+/g, " ").trim();
  const shots = await generateSceneShotsWithGemini(post.title, post.labels, plain, needed, existingDescriptions);
  if (!shots) return { ok: false, reason: "Gemini 장면 기획 실패" };

  const tempDir = await mkdtemp(join(tmpdir(), "kp-scene-"));
  try {
    const manifestImages: ManuscriptImage[] = [];
    for (const [idx, shot] of shots.entries()) {
      const styledPrompt = toKoreaplainAiPrompt(shot.prompt);
      const gen = await generateImage({ prompt: styledPrompt, quality: "low" });
      if (!gen.ok) {
        return { ok: false, reason: `이미지 생성 실패 (#${idx + 1}): ${gen.error}` };
      }
      const ext = gen.mimeType.includes("webp") ? "webp" : gen.mimeType.includes("jpeg") ? "jpg" : "png";
      const filePath = join(tempDir, `${post.id}-${idx + 1}.${ext}`);
      await writeFile(filePath, gen.imageBuffer);
      manifestImages.push({
        index: idx + 1,
        description: shot.caption,
        prompt: styledPrompt,
        url: `file://${filePath}`,
        provider: gen.provider,
        fileName: `${post.id}-${idx + 1}.${ext}`,
      });
      console.log(`   📸 생성 (${idx + 1}/${shots.length}) [${gen.model}]`);
    }

    const jobId = `${jobIdPrefix}${post.id.slice(-6)}`;
    const rehost = await rehostImagesToPages(
      { jobId, images: manifestImages, config: imagesConfig },
      {
        ...baseDeps,
        fetchBytes: async (url: string) => {
          if (url.startsWith("file://")) {
            const p = url.slice(7);
            const bytes = await readFile(p);
            const ct = p.endsWith(".webp") ? "image/webp" : p.endsWith(".jpg") ? "image/jpeg" : "image/png";
            return { bytes: new Uint8Array(bytes), contentType: ct };
          }
          return baseDeps.fetchBytes(url);
        },
      }
    );

    const hostedUrls = rehost.images.map((i) => i.url ?? "");
    if (!rehost.complete || hostedUrls.some((u) => !u || u.startsWith("file://"))) {
      return { ok: false, reason: `Pages 배포 실패: ${rehost.failures.join("; ")}` };
    }

    const nextHtml = insertScenePhotosEvenly(post.content ?? "", hostedUrls, shots);
    const patched = await blogger.patchPostContent(post.id, nextHtml);
    if (!patched.ok) {
      return { ok: false, reason: `Blogger 패치 실패: ${patched.error}` };
    }
    return { ok: true, added: shots.length, nextHtml };
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

async function main() {
  const { apply, limit, target, includeScheduled, postId } = parseCliArgs(process.argv.slice(2));
  const blogger = new BloggerClient({ blogId: KOREAPLAIN_BLOGGER_BLOG_ID });

  const liveRes = await blogger.listPostsByStatus("live", { fetchBodies: true });
  if (!liveRes.ok) {
    console.error(`Blogger listPostsByStatus(live) 실패: ${liveRes.error}`);
    process.exit(1);
  }

  const allPosts: Array<{ statusLabel: "LIVE" | "SCHEDULED"; post: BloggerListedPost }> = liveRes.posts.map((post) => ({
    statusLabel: "LIVE",
    post,
  }));

  if (includeScheduled) {
    const schedRes = await blogger.listPostsByStatus("scheduled", { fetchBodies: true });
    if (!schedRes.ok) {
      console.error(`Blogger listPostsByStatus(scheduled) 실패: ${schedRes.error}`);
      process.exit(1);
    }
    for (const post of schedRes.posts) {
      allPosts.push({ statusLabel: "SCHEDULED", post });
    }
  }

  const queue: Array<{
    statusLabel: "LIVE" | "SCHEDULED";
    post: BloggerListedPost;
    photoCount: number;
    needed: number;
    existingDescriptions: string[];
  }> = [];

  for (const { statusLabel, post } of allPosts) {
    if (postId && post.id !== postId) continue;
    const { photoCount, existingDescriptions } = countScenePhotos(post.content ?? "");
    const needed = Math.max(0, target - photoCount);
    if (needed > 0) {
      queue.push({ statusLabel, post, photoCount, needed, existingDescriptions });
    }
  }

  const selected = limit !== null ? queue.slice(0, limit) : queue;
  const totalNeededAll = queue.reduce((acc, q) => acc + q.needed, 0);
  const totalNeededSelected = selected.reduce((acc, q) => acc + q.needed, 0);

  console.log(
    `전체 스캔: ${allPosts.length}편 (LIVE ${liveRes.posts.length}편 포함) | 실사 ${target}장 미만 포스트: ${queue.length}편 (총 ${totalNeededAll}장 필요, 약 $${(totalNeededAll * COST_PER_IMAGE_USD).toFixed(2)})`
  );
  if (limit !== null && queue.length > selected.length) {
    console.log(`이번 실행 대상(--limit=${limit}): ${selected.length}편 (${totalNeededSelected}장)`);
  }

  for (const [idx, item] of selected.entries()) {
    console.log(
      `  ${idx + 1}. [${item.statusLabel}] [${item.post.labels[0] ?? "No Label"}] ${item.post.title} (${item.post.id}) — 현재 실사 ${item.photoCount}장 → +${item.needed}장`
    );
  }

  if (!apply) {
    console.log("\nℹ️ dry-run 모드입니다. --apply 를 추가하면 실제 생성·Pages 배포·Blogger 패치를 실행합니다.");
    return;
  }

  if (selected.length === 0) {
    console.log("\n✅ 실사 이미지 보강이 필요한 포스트가 없습니다!");
    return;
  }

  const imagesConfig = loadKoreaplainImagesConfig();
  if (!imagesConfig.enabled) {
    throw new Error("KSCENE_IMAGES_PAGES_PROJECT / CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN 설정 필요");
  }

  const baseDeps = defaultRehostDeps();
  let successPosts = 0;
  let totalAddedPhotos = 0;

  for (const [idx, item] of selected.entries()) {
    console.log(`\n▶ [${idx + 1}/${selected.length}] ${item.post.title} (${item.post.id}) +${item.needed}장`);
    const res = await enrichSinglePostScenePhotos({
      post: item.post,
      needed: item.needed,
      existingDescriptions: item.existingDescriptions,
      blogger,
      imagesConfig,
      baseDeps,
      jobIdPrefix: "sp",
    });
    if (!res.ok) {
      console.error(`⚠️ 건너뜀 (${item.post.id}): ${res.reason}`);
      continue;
    }
    successPosts += 1;
    totalAddedPhotos += res.added;
    console.log(`✅ 완료 (${successPosts}/${selected.length}): +${res.added}장 배포 및 삽입`);
  }

  console.log(`\n🎉 총 ${successPosts}/${selected.length}편, 실사 ${totalAddedPhotos}장 보강 완료!`);
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
