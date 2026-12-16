/**
 * Korea Plain 글 성격에 따라 4:5 D+ 3종 인포그래픽(timeline / donut / compare) 중 최적 시안을 자동 선택하고,
 * Playwright WebP 렌더링 → Cloudflare Pages 재호스팅까지 일괄 처리한다.
 */

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { KoreaplainImagesConfig } from "../../config/koreaplainImages.js";
import { defaultRehostDeps, rehostImagesToPages } from "../../services/images/rehostImagesToPages.js";
import type { RehostDeps } from "../../services/images/rehostImagesToPages.js";
import { runGeminiText } from "../../services/llm/runGeminiText.js";
import type { ManuscriptImage } from "../manuscripts/manuscriptManifest.js";
import {
  KOREAPLAIN_ICON_NAMES,
  renderKoreaplainCardWebp,
} from "./renderKoreaplainCardWebp.js";
import type {
  KoreaplainCompareInput,
  KoreaplainDonutInput,
  KoreaplainIconName,
  KoreaplainInfographicInput,
  KoreaplainInfographicVariant,
  KoreaplainPillar,
  KoreaplainTimelineInput,
} from "./renderKoreaplainCardWebp.js";

const ICON_SET = new Set<string>(KOREAPLAIN_ICON_NAMES);
const VARIANTS = new Set<string>(["timeline", "donut", "compare"]);

function asRecord(val: unknown): Record<string, unknown> {
  return val && typeof val === "object" && !Array.isArray(val) ? (val as Record<string, unknown>) : {};
}

function asArray(val: unknown): unknown[] {
  return Array.isArray(val) ? val : [];
}

function clipText(val: unknown, maxLen: number, fallback: string): string {
  const s = typeof val === "string" ? val.replace(/\s+/g, " ").trim() : "";
  if (!s) return fallback;
  return s.length > maxLen ? `${s.slice(0, maxLen - 1).trimEnd()}…` : s;
}

function normalizeIcon(val: unknown, fallback: KoreaplainIconName = "spark"): KoreaplainIconName {
  const s = typeof val === "string" ? val.trim().toLowerCase() : "";
  return ICON_SET.has(s) ? (s as KoreaplainIconName) : fallback;
}

function clampPct(val: unknown, fallback = 50): number {
  const n = typeof val === "number" ? val : Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(8, Math.min(100, Math.round(n)));
}

function clampScore(val: unknown, fallback = 3): number {
  const n = typeof val === "number" ? val : Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(1, Math.min(5, Math.round(n)));
}

function normalizeDonutSegments(rawSegments: unknown[]): Array<{ label: string; pct: number }> {
  const base = rawSegments.slice(0, 3).map((item, idx) => {
    const r = asRecord(item);
    const rawPct = typeof r.pct === "number" ? r.pct : Number(r.pct);
    const weight = Number.isFinite(rawPct) && rawPct > 0 ? rawPct : idx === 0 ? 50 : 25;
    return {
      label: clipText(r.label, 22, `Part ${idx + 1}`),
      weight,
    };
  });

  while (base.length < 3) {
    base.push({ label: `Part ${base.length + 1}`, weight: 20 });
  }

  const total = base.reduce((acc, s) => acc + s.weight, 0) || 100;
  const pcts = base.map((s) => Math.max(1, Math.round((s.weight / total) * 100)));
  const diff = 100 - pcts.reduce((acc, p) => acc + p, 0);
  if (diff !== 0) {
    let maxIdx = 0;
    for (let i = 1; i < pcts.length; i += 1) {
      if (pcts[i] > pcts[maxIdx]) maxIdx = i;
    }
    pcts[maxIdx] = Math.max(1, pcts[maxIdx] + diff);
  }

  return base.map((s, idx) => ({ label: s.label, pct: pcts[idx] }));
}

export function normalizeKoreaplainInfographicSpec(
  raw: unknown,
  fallback: { title: string; pillar: KoreaplainPillar }
): { spec: KoreaplainInfographicInput; alt: string; caption: string } {
  const obj = asRecord(raw);
  const rawVariant = typeof obj.variant === "string" ? obj.variant.trim().toLowerCase() : "";
  const variant: KoreaplainInfographicVariant = VARIANTS.has(rawVariant)
    ? (rawVariant as KoreaplainInfographicVariant)
    : "timeline";

  const title = clipText(obj.title, 34, clipText(fallback.title, 34, "Korea Quick Guide"));
  const subtitle = clipText(obj.subtitle, 46, "Practical Visual Cheat-Sheet");
  const tip = clipText(obj.tip, 88, "Local Tip: Keep T-money and KRW cash ready for smooth transit.");
  const alt = clipText(obj.alt, 140, `${title} — ${subtitle} (${fallback.pillar} infographic)`);
  const caption = clipText(obj.caption, 90, `${title} — ${fallback.pillar} Quick Visual Guide`);

  if (variant === "donut") {
    const tilesRaw = asArray(obj.tiles).slice(0, 4).map((item, idx) => {
      const r = asRecord(item);
      return {
        icon: normalizeIcon(r.icon),
        value: clipText(r.value, 14, "Key Info"),
        label: clipText(r.label, 24, `Detail ${idx + 1}`),
      };
    });
    while (tilesRaw.length < 4) {
      tilesRaw.push({ icon: "spark", value: "Check", label: `Note ${tilesRaw.length + 1}` });
    }
    const spec: KoreaplainDonutInput = {
      variant: "donut",
      pillar: fallback.pillar,
      title,
      subtitle,
      badge: clipText(obj.badge, 14, "Visual Mix"),
      donutTitle: clipText(obj.donutTitle, 32, "KEY BREAKDOWN"),
      donutCenterVal: clipText(obj.donutCenterVal, 10, "100%"),
      donutCenterLbl: clipText(obj.donutCenterLbl, 12, "Guide"),
      segments: normalizeDonutSegments(asArray(obj.segments)),
      tiles: tilesRaw,
      tip,
    };
    return { spec, alt, caption };
  }

  if (variant === "compare") {
    const barsRaw = asArray(obj.bars).slice(0, 3).map((item, idx) => {
      const r = asRecord(item);
      return {
        icon: normalizeIcon(r.icon),
        label: clipText(r.label, 14, `Option ${idx + 1}`),
        value: clipText(r.value, 14, "Standard"),
        pct: clampPct(r.pct, 30 + idx * 30),
      };
    });
    while (barsRaw.length < 3) {
      barsRaw.push({ icon: "tag", label: `Option ${barsRaw.length + 1}`, value: "Compare", pct: 50 });
    }

    const optionsRaw = asArray(obj.options).slice(0, 3).map((item, idx) => {
      const r = asRecord(item);
      const metersArr = asArray(r.meters).slice(0, 2).map((mItem, mIdx) => {
        if (Array.isArray(mItem)) {
          return [clipText(mItem[0], 10, mIdx === 0 ? "Value" : "Ease"), clampScore(mItem[1], 3)] as [string, number];
        }
        const mr = asRecord(mItem);
        return [clipText(mr.label, 10, mIdx === 0 ? "Value" : "Ease"), clampScore(mr.score, 3)] as [string, number];
      });
      while (metersArr.length < 2) {
        metersArr.push([metersArr.length === 0 ? "Value" : "Ease", 3]);
      }
      return {
        icon: normalizeIcon(r.icon),
        name: clipText(r.name, 22, `Option ${idx + 1}`),
        value: clipText(r.value, 14, "Standard"),
        badge: clipText(r.badge, 14, idx === 1 ? "Popular" : "Pick"),
        meters: metersArr,
      };
    });
    while (optionsRaw.length < 3) {
      optionsRaw.push({
        icon: "tag",
        name: `Option ${optionsRaw.length + 1}`,
        value: "Standard",
        badge: "Pick",
        meters: [
          ["Value", 3],
          ["Ease", 3],
        ],
      });
    }

    const spec: KoreaplainCompareInput = {
      variant: "compare",
      pillar: fallback.pillar,
      title,
      subtitle,
      badge: clipText(obj.badge, 14, "Compare"),
      barTitle: clipText(obj.barTitle, 32, "COST & EFFORT COMPARISON"),
      bars: barsRaw,
      options: optionsRaw,
      tip,
    };
    return { spec, alt, caption };
  }

  // Default: "timeline"
  const kpisRaw = asArray(obj.kpis).slice(0, 3).map((item, idx) => {
    const r = asRecord(item);
    return {
      icon: normalizeIcon(r.icon),
      value: clipText(r.value, 10, "Quick"),
      label: clipText(r.label, 12, `Stat ${idx + 1}`),
    };
  });
  while (kpisRaw.length < 3) {
    kpisRaw.push({ icon: "spark", value: "Easy", label: `Info ${kpisRaw.length + 1}` });
  }

  const stepsRaw = asArray(obj.steps).slice(0, 4).map((item, idx) => {
    const r = asRecord(item);
    return {
      icon: normalizeIcon(r.icon, "spark"),
      title: clipText(r.title, 28, `Step ${idx + 1}`),
      badge: clipText(r.badge, 14, `Step ${idx + 1}`),
    };
  });
  while (stepsRaw.length < 3) {
    stepsRaw.push({ icon: "spark", title: `Step ${stepsRaw.length + 1}`, badge: "Next" });
  }

  const barsRaw = asArray(obj.bars).slice(0, 4).map((item, idx) => {
    const r = asRecord(item);
    return {
      label: clipText(r.label, 14, `Tier ${idx + 1}`),
      value: clipText(r.value, 14, "Standard"),
      pct: clampPct(r.pct, 25 + idx * 22),
    };
  });
  while (barsRaw.length < 3) {
    barsRaw.push({ label: `Tier ${barsRaw.length + 1}`, value: "Standard", pct: 40 });
  }

  const spec: KoreaplainTimelineInput = {
    variant: "timeline",
    pillar: fallback.pillar,
    title,
    subtitle,
    heroIcon: normalizeIcon(obj.heroIcon, "spark"),
    kpis: kpisRaw,
    steps: stepsRaw,
    barTitle: clipText(obj.barTitle, 32, "TYPICAL COST / TIME"),
    bars: barsRaw,
    tip,
  };
  return { spec, alt, caption };
}

export async function extractKoreaplainInfographicSpec(input: {
  title: string;
  pillar: KoreaplainPillar;
  plainText: string;
}): Promise<{ spec: KoreaplainInfographicInput; alt: string; caption: string }> {
  const iconList = KOREAPLAIN_ICON_NAMES.join(", ");
  const prompt = `Design a mobile-first 4:5 visual infographic spec for this Korea Plain article.
Title: ${input.title}
Pillar: ${input.pillar}
Article excerpt:
${input.plainText.slice(0, 4800)}

Step 1 — Choose the BEST variant for this article:
- "timeline": Best for recipes, airport arrival, step-by-step procedures, ticketing, or trash sorting flows.
- "donut": Best for breakdowns, cost/time splits, rule distributions, etiquette rules, or system overviews.
- "compare": Best for comparing 3 distinct options, routes, passes, cards, or ordering formats.

Strict rules:
1. Visual first, ultra-low text: Keep total words around 20-28 words. NO sentences in rows/cards (only short labels + real numbers/prices/times).
2. Grounded numbers ONLY: Every price (₩), temperature, duration, or rule MUST come directly from the article excerpt above. Never invent facts.
3. Allowed icon names ONLY: ${iconList}
4. Return ONLY valid JSON (no markdown fence) matching the chosen variant schema:

If variant == "timeline":
{
  "variant": "timeline",
  "title": "Short title (max 28 chars)",
  "subtitle": "Short sub (max 38 chars)",
  "heroIcon": "one allowed icon",
  "kpis": [{"icon": "...", "value": "max 8 chars", "label": "max 10 chars"}],
  "steps": [{"icon": "...", "title": "max 24 chars", "badge": "max 12 chars"}],
  "barTitle": "UPPERCASE SHORT TITLE",
  "bars": [{"label": "max 12 chars", "value": "max 12 chars", "pct": 25}],
  "tip": "Local Tip: 1 concise sentence (max 82 chars)",
  "alt": "Descriptive English alt text",
  "caption": "Short English caption"
}
(Provide 3 kpis, 4 steps, 3-4 bars.)

If variant == "donut":
{
  "variant": "donut",
  "title": "Short title (max 28 chars)",
  "subtitle": "Short sub (max 38 chars)",
  "badge": "2 words max",
  "donutTitle": "UPPERCASE SHORT TITLE",
  "donutCenterVal": "max 7 chars",
  "donutCenterLbl": "max 10 chars",
  "segments": [{"label": "max 18 chars", "pct": 55}, {"label": "...", "pct": 30}, {"label": "...", "pct": 15}],
  "tiles": [{"icon": "...", "value": "max 12 chars", "label": "max 20 chars"}],
  "tip": "Local Tip: 1 concise sentence (max 82 chars)",
  "alt": "Descriptive English alt text",
  "caption": "Short English caption"
}
(Provide 3 segments summing to 100 and 4 tiles.)

If variant == "compare":
{
  "variant": "compare",
  "title": "Short title (max 28 chars)",
  "subtitle": "Short sub (max 38 chars)",
  "badge": "Compare",
  "barTitle": "UPPERCASE SHORT TITLE",
  "bars": [{"icon": "...", "label": "max 12 chars", "value": "max 12 chars", "pct": 30}],
  "options": [{"icon": "...", "name": "max 20 chars", "value": "max 12 chars", "badge": "max 12 chars", "meters": [["max 8 chars", 4], ["max 8 chars", 3]]}],
  "tip": "Local Tip: 1 concise sentence (max 82 chars)",
  "alt": "Descriptive English alt text",
  "caption": "Short English caption"
}
(Provide 3 bars and 3 options, each with 2 meters scored 1-5.)`;

  const res = await runGeminiText({ prompt, temperature: 0.2 });
  if (!res.ok) throw new Error(`Gemini infographic spec extraction failed: ${res.error}`);
  const cleaned = res.output.replace(/^```(?:json)?\s*\n?/i, "").replace(/\n?```\s*$/i, "").trim();
  const parsed = JSON.parse(cleaned) as unknown;
  return normalizeKoreaplainInfographicSpec(parsed, { title: input.title, pillar: input.pillar });
}

export async function generateAndHostKoreaplainInfographic(input: {
  jobId: string;
  title: string;
  pillar: KoreaplainPillar;
  plainText: string;
  imagesConfig: KoreaplainImagesConfig;
  rehostDeps?: Partial<RehostDeps>;
}): Promise<{
  imageUrl: string;
  altText: string;
  caption: string;
  variant: KoreaplainInfographicVariant;
} | null> {
  if (!input.imagesConfig.enabled) return null;

  const { spec, alt, caption } = await extractKoreaplainInfographicSpec({
    title: input.title,
    pillar: input.pillar,
    plainText: input.plainText,
  });

  const webpBuffer = await renderKoreaplainCardWebp(spec);
  const tempDir = await mkdtemp(join(tmpdir(), "kp-infographic-"));
  const safeId = input.jobId.replace(/[^a-zA-Z0-9_-]/g, "").slice(-12) || "card";
  const fileName = `infographic-${safeId}.webp`;
  const localFile = join(tempDir, fileName);

  try {
    await writeFile(localFile, webpBuffer);
    const baseDeps = { ...defaultRehostDeps(), ...(input.rehostDeps ?? {}) };
    const manifestImage: ManuscriptImage = {
      index: 0,
      description: `${spec.title} — ${spec.subtitle}`,
      prompt: spec.subtitle,
      url: `file://${localFile}`,
      provider: `koreaplain-4x5-${spec.variant}`,
      fileName,
      width: 1080,
      height: 1350,
    };

    const rehosted = await rehostImagesToPages(
      { jobId: `inf-${safeId}`, images: [manifestImage], config: input.imagesConfig },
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

    const hostedUrl = rehosted.images[0]?.url;
    if (!rehosted.complete || !hostedUrl || hostedUrl.startsWith("file://")) {
      throw new Error(`Infographic Pages upload failed: ${rehosted.failures.join("; ") || "unknown"}`);
    }

    return {
      imageUrl: hostedUrl,
      altText: alt,
      caption,
      variant: spec.variant,
    };
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}
