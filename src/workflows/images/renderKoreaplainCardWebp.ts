/**
 * Korea Plain 전용 HTML/SVG → 1080×1350 (4:5 모바일 최적화) WebP 인포그래픽 렌더러.
 * AI 이미지 생성기가 숫자를 틀리는 문제(07-DECISIONS-AND-PITFALLS.md §3)를 원천 차단하고,
 * 글 성격에 따라 D+ 3종(timeline / donut / compare) 중 하나를 자동 선택해 렌더링한다.
 */

import { existsSync } from "node:fs";
import { chromium } from "playwright";

const MAC_CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

export const KOREAPLAIN_INFOGRAPHIC_WIDTH = 1080;
export const KOREAPLAIN_INFOGRAPHIC_HEIGHT = 1350;

export type KoreaplainPillar = "Arrival & Transit" | "Everyday Korea" | "Food & Ordering";
export type KoreaplainInfographicVariant = "timeline" | "donut" | "compare";

export const KOREAPLAIN_ICON_NAMES = [
  "rice",
  "thermometer",
  "pot",
  "cup",
  "can",
  "spa",
  "cafe",
  "clock",
  "won",
  "plane",
  "card",
  "train",
  "bus",
  "taxi",
  "bag",
  "recycle",
  "food",
  "tag",
  "alert",
  "map",
  "phone",
  "ticket",
  "utensils",
  "spark",
] as const;

export type KoreaplainIconName = (typeof KOREAPLAIN_ICON_NAMES)[number];

export type KoreaplainTimelineInput = {
  variant: "timeline";
  pillar: KoreaplainPillar;
  title: string;
  subtitle: string;
  heroIcon: KoreaplainIconName | string;
  kpis: Array<{ icon: KoreaplainIconName | string; value: string; label: string }>;
  steps: Array<{ icon: KoreaplainIconName | string; title: string; badge: string }>;
  barTitle: string;
  bars: Array<{ label: string; value: string; pct: number }>;
  tip: string;
  footnote?: string;
};

export type KoreaplainDonutInput = {
  variant: "donut";
  pillar: KoreaplainPillar;
  title: string;
  subtitle: string;
  badge?: string;
  donutTitle: string;
  donutCenterVal: string;
  donutCenterLbl: string;
  segments: Array<{ label: string; pct: number }>;
  tiles: Array<{ icon: KoreaplainIconName | string; value: string; label: string }>;
  tip: string;
  footnote?: string;
};

export type KoreaplainCompareInput = {
  variant: "compare";
  pillar: KoreaplainPillar;
  title: string;
  subtitle: string;
  badge?: string;
  barTitle: string;
  bars: Array<{ icon: KoreaplainIconName | string; label: string; value: string; pct: number }>;
  options: Array<{
    icon: KoreaplainIconName | string;
    name: string;
    value: string;
    badge: string;
    meters: Array<[string, number]>;
  }>;
  tip: string;
  footnote?: string;
};

export type KoreaplainInfographicInput =
  | KoreaplainTimelineInput
  | KoreaplainDonutInput
  | KoreaplainCompareInput;

const PILLAR_PALETTE: Record<
  KoreaplainPillar,
  { accent: string; dark: string; soft: string; pillBg: string; donut: [string, string, string] }
> = {
  "Arrival & Transit": {
    accent: "#0284C7",
    dark: "#0C4A6E",
    soft: "#EFF6FF",
    pillBg: "#E0F2FE",
    donut: ["#0284C7", "#38BDF8", "#0C4A6E"],
  },
  "Everyday Korea": {
    accent: "#059669",
    dark: "#064E3B",
    soft: "#ECFDF5",
    pillBg: "#D1FAE5",
    donut: ["#059669", "#34D399", "#065F46"],
  },
  "Food & Ordering": {
    accent: "#D97706",
    dark: "#451A03",
    soft: "#FFFBEB",
    pillBg: "#FEF3C7",
    donut: ["#D97706", "#F59E0B", "#78350F"],
  },
};

const SVG_ICON_PATHS: Record<KoreaplainIconName, string> = {
  rice: `<path d="M8 21h24c0 6.5-5.4 11-12 11S8 27.5 8 21Z"/><path d="M12 21c0-3.5 3.6-6 8-6s8 2.5 8 6"/><path d="M15 11l2-3M20 10V6M25 11l-2-3"/>`,
  thermometer: `<path d="M20 7a4 4 0 0 0-4 4v11.5a6.5 6.5 0 1 0 8 0V11a4 4 0 0 0-4-4Z"/><circle cx="20" cy="27.5" r="2.8" fill="currentColor"/><path d="M20 15v10"/>`,
  pot: `<rect x="9" y="16" width="22" height="14" rx="4"/><path d="M6 19h3M31 19h3M15 12l1-3M20 12V8M25 12l-1-3"/>`,
  cup: `<path d="M12 13h16l-2 19H14l-2-19Z"/><path d="M23 7l-3 14"/><rect x="16" y="18" width="4" height="4" rx="1"/><rect x="21" y="23" width="4" height="4" rx="1"/>`,
  can: `<rect x="13" y="9" width="14" height="22" rx="3"/><path d="M13 15h14M13 25h14M18 9l2-2"/>`,
  spa: `<path d="M8 25c3 0 3-2 6-2s3 2 6 2 3-2 6-2 3 2 6 2"/><path d="M8 31c3 0 3-2 6-2s3 2 6 2 3-2 6-2 3 2 6 2"/><path d="M14 17c0-3 2-5 2-8M20 17c0-3 2-5 2-8M26 17c0-3 2-5 2-8"/>`,
  cafe: `<path d="M9 17h16v8a7 7 0 0 1-7 7h-2a7 7 0 0 1-7-7v-8Z"/><path d="M25 19h3.5a3 3 0 0 1 0 6H25"/><path d="M15 11v2M20 10v3"/>`,
  clock: `<circle cx="20" cy="20" r="12"/><path d="M20 13v7l5 3"/>`,
  won: `<path d="M10 12l4 16 6-11 6 11 4-16M8 19h24M8 24h24"/>`,
  plane: `<path d="M6 22l28-8-10 12-5-2-4 5-1-6-8-1Z"/>`,
  card: `<rect x="7" y="11" width="26" height="18" rx="3"/><path d="M7 17h26M12 23h6"/>`,
  train: `<rect x="11" y="7" width="18" height="21" rx="4"/><path d="M11 18h18M15 23h2M23 23h2M14 28l-3 5M26 28l3 5"/>`,
  bus: `<rect x="9" y="9" width="22" height="19" rx="4"/><path d="M9 19h22M14 28v3M26 28v3M14 24h2M24 24h2"/>`,
  taxi: `<path d="M8 22l3-7h18l3 7v7H8v-7Z"/><path d="M16 11h8v4h-8z"/><circle cx="13" cy="25" r="1.5" fill="currentColor"/><circle cx="27" cy="25" r="1.5" fill="currentColor"/>`,
  bag: `<path d="M14 12l2-4h8l2 4"/><path d="M10 15c0-2 2-3 4-3h12c2 0 4 1 4 3l2 14c0 2-2 4-4 4H12c-2 0-4-2-4-4l2-14Z"/><path d="M17 21h6"/>`,
  recycle: `<path d="M16 10l4-4 4 4"/><path d="M29 19l3 5-5 2"/><path d="M11 26l-3-5 5-2"/><path d="M12 16l8-6 8 6M28 24l-8 6-8-6"/>`,
  food: `<path d="M10 18h20v4a9 9 0 0 1-9 9h-2a9 9 0 0 1-9-9v-4Z"/><path d="M15 11c0 2 2 2 2 4M23 11c0 2 2 2 2 4"/>`,
  tag: `<path d="M8 20V10h10l14 14-10 10L8 20Z"/><circle cx="15" cy="15" r="1.8" fill="currentColor"/>`,
  alert: `<path d="M20 8L6 32h28L20 8Z"/><path d="M20 17v7M20 27.5v.5"/>`,
  map: `<path d="M7 11l9-3 8 3 9-3v21l-9 3-8-3-9 3V11Z"/><path d="M16 8v21M24 11v21"/>`,
  phone: `<rect x="12" y="6" width="16" height="28" rx="3"/><path d="M18 29h4M12 11h16"/>`,
  ticket: `<path d="M7 14h26v4a2.5 2.5 0 0 0 0 5v4H7v-4a2.5 2.5 0 0 0 0-5v-4Z"/><path d="M22 14v13"/>`,
  utensils: `<path d="M13 8v10a3 3 0 0 0 6 0V8M16 8v24M26 8v24M26 8c3 0 4 4 4 9h-4"/>`,
  spark: `<path d="M20 6l3.2 10.8L34 20l-10.8 3.2L20 34l-3.2-10.8L6 20l10.8-3.2L20 6Z"/>`,
};

export function renderSvgIcon(name: string, color: string, sizePx = 36): string {
  const key: KoreaplainIconName = (KOREAPLAIN_ICON_NAMES as readonly string[]).includes(name)
    ? (name as KoreaplainIconName)
    : "spark";
  const body = SVG_ICON_PATHS[key].replace(/currentColor/g, color);
  return `<svg viewBox="0 0 40 40" width="${sizePx}" height="${sizePx}" fill="none" stroke="${color}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="display:block;flex-shrink:0;">${body}</svg>`;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function clampPct(pct: number): number {
  if (!Number.isFinite(pct)) return 50;
  return Math.max(8, Math.min(100, Math.round(pct)));
}

function buildFooterHtml(tip: string, footnote: string | undefined, palette: (typeof PILLAR_PALETTE)[KoreaplainPillar]): string {
  return `
    <div class="bottom-area">
      <div class="tip-box" style="background:${palette.pillBg};color:${palette.dark};">${escapeHtml(tip)}</div>
      <div class="footer">
        <span>${escapeHtml(footnote ?? "Practical Korea guide · Zero stock clutter")}</span>
        <span class="brand">koreaplain.com</span>
      </div>
    </div>`;
}

function buildTimelineBodyHtml(
  input: KoreaplainTimelineInput,
  palette: (typeof PILLAR_PALETTE)[KoreaplainPillar]
): string {
  const kpisHtml = input.kpis
    .slice(0, 3)
    .map(
      (k) => `
      <div class="kpi-card">
        <div class="kpi-icon">${renderSvgIcon(k.icon, palette.accent, 34)}</div>
        <div class="kpi-val">${escapeHtml(k.value)}</div>
        <div class="kpi-lbl">${escapeHtml(k.label)}</div>
      </div>`
    )
    .join("");

  const steps = input.steps.slice(0, 4);
  const stepsHtml = steps
    .map(
      (st, idx) => `
      <div class="step-row">
        ${idx < steps.length - 1 ? `<div class="step-line"></div>` : ""}
        <div class="step-node" style="background:${palette.soft};border-color:${palette.accent};">
          ${renderSvgIcon(st.icon, palette.accent, 30)}
        </div>
        <div class="step-text">${escapeHtml(st.title)}</div>
        <div class="step-badge" style="background:${palette.pillBg};color:${palette.dark};">${escapeHtml(st.badge)}</div>
      </div>`
    )
    .join("");

  const barsHtml = input.bars
    .slice(0, 4)
    .map(
      (b) => `
      <div class="bar-row">
        <span class="bar-lbl">${escapeHtml(b.label)}</span>
        <div class="bar-track"><div class="bar-fill" style="width:${clampPct(b.pct)}%;background:${palette.accent};"></div></div>
        <span class="bar-val">${escapeHtml(b.value)}</span>
      </div>`
    )
    .join("");

  return `
    <div class="hero-header" style="background:${palette.dark};">
      <div class="hero-copy">
        <div class="eyebrow">${escapeHtml(input.pillar)}</div>
        <h1>${escapeHtml(input.title)}</h1>
        <div class="subtitle">${escapeHtml(input.subtitle)}</div>
      </div>
      <div class="hero-icon-box">${renderSvgIcon(input.heroIcon, "#FFFFFF", 50)}</div>
    </div>
    <div class="content">
      <div class="kpi-grid">${kpisHtml}</div>
      <div class="panel timeline-panel">${stepsHtml}</div>
      <div class="panel bars-panel">
        <div class="panel-title">${escapeHtml(input.barTitle)}</div>
        <div class="bars-list">${barsHtml}</div>
      </div>
      ${buildFooterHtml(input.tip, input.footnote, palette)}
    </div>`;
}

function buildDonutSvg(
  segments: KoreaplainDonutInput["segments"],
  colors: [string, string, string],
  centerVal: string,
  centerLbl: string
): string {
  const r = 104;
  const c = 2 * Math.PI * r;
  const normalized = segments.slice(0, 3);
  const total = normalized.reduce((sum, s) => sum + Math.max(1, s.pct), 0) || 100;
  let offset = 0;

  const arcs = normalized
    .map((seg, idx) => {
      const share = Math.max(1, seg.pct) / total;
      const dash = share * c;
      const gap = c - dash;
      const circle = `<circle cx="140" cy="140" r="${r}" fill="transparent" stroke="${colors[idx % 3]}" stroke-width="34" stroke-dasharray="${dash.toFixed(1)} ${gap.toFixed(1)}" stroke-dashoffset="${(-offset).toFixed(1)}" />`;
      offset += dash;
      return circle;
    })
    .join("");

  return `<svg viewBox="0 0 280 280" width="270" height="270" style="flex-shrink:0;">
    <g transform="rotate(-90 140 140)">
      <circle cx="140" cy="140" r="${r}" fill="transparent" stroke="#E2E8F0" stroke-width="34" />
      ${arcs}
    </g>
    <text x="140" y="136" text-anchor="middle" font-size="42" font-weight="900" fill="#0F172A">${escapeHtml(centerVal)}</text>
    <text x="140" y="172" text-anchor="middle" font-size="22" font-weight="700" fill="#64748B">${escapeHtml(centerLbl)}</text>
  </svg>`;
}

function buildDonutBodyHtml(
  input: KoreaplainDonutInput,
  palette: (typeof PILLAR_PALETTE)[KoreaplainPillar]
): string {
  const segs = input.segments.slice(0, 3);
  const legendHtml = segs
    .map(
      (seg, idx) => `
      <div class="legend-row">
        <div class="legend-left">
          <span class="legend-dot" style="background:${palette.donut[idx % 3]};"></span>
          <span class="legend-lbl">${escapeHtml(seg.label)}</span>
        </div>
        <span class="legend-pct">${Math.round(seg.pct)}%</span>
      </div>`
    )
    .join("");

  const tilesHtml = input.tiles
    .slice(0, 4)
    .map(
      (t) => `
      <div class="tile-card">
        <div class="tile-icon" style="background:${palette.soft};">${renderSvgIcon(t.icon, palette.accent, 38)}</div>
        <div>
          <div class="tile-val" style="color:${palette.accent};">${escapeHtml(t.value)}</div>
          <div class="tile-lbl">${escapeHtml(t.label)}</div>
        </div>
      </div>`
    )
    .join("");

  return `
    <div class="soft-header" style="background:${palette.soft};border-bottom:2px solid ${palette.pillBg};">
      <div class="hero-copy">
        <div class="eyebrow" style="color:${palette.accent};">${escapeHtml(input.pillar)}</div>
        <h1 style="color:#0F172A;">${escapeHtml(input.title)}</h1>
        <div class="subtitle" style="color:#475569;">${escapeHtml(input.subtitle)}</div>
      </div>
      <div class="header-pill" style="background:${palette.accent};color:#FFFFFF;">${escapeHtml(input.badge ?? "Visual Mix")}</div>
    </div>
    <div class="content">
      <div class="panel donut-panel">
        <div class="panel-title">${escapeHtml(input.donutTitle)}</div>
        <div class="donut-wrap">
          ${buildDonutSvg(segs, palette.donut, input.donutCenterVal, input.donutCenterLbl)}
          <div class="legend-list">${legendHtml}</div>
        </div>
      </div>
      <div class="tiles-grid">${tilesHtml}</div>
      ${buildFooterHtml(input.tip, input.footnote, palette)}
    </div>`;
}

function buildCompareBodyHtml(
  input: KoreaplainCompareInput,
  palette: (typeof PILLAR_PALETTE)[KoreaplainPillar]
): string {
  const barsHtml = input.bars
    .slice(0, 3)
    .map(
      (b) => `
      <div class="cmp-bar-row">
        <div class="cmp-bar-icon" style="background:${palette.soft};">${renderSvgIcon(b.icon, palette.accent, 30)}</div>
        <div class="cmp-bar-main">
          <div class="cmp-bar-top">
            <span class="cmp-bar-lbl">${escapeHtml(b.label)}</span>
            <span class="cmp-bar-val">${escapeHtml(b.value)}</span>
          </div>
          <div class="bar-track" style="height:18px;"><div class="bar-fill" style="width:${clampPct(b.pct)}%;background:${palette.accent};"></div></div>
        </div>
      </div>`
    )
    .join("");

  const optionsHtml = input.options
    .slice(0, 3)
    .map((opt, idx) => {
      const metersHtml = opt.meters
        .slice(0, 2)
        .map(([lbl, rawScore]) => {
          const score = Math.max(1, Math.min(5, Math.round(rawScore)));
          const dots = [1, 2, 3, 4, 5]
            .map((n) => `<span class="meter-dot" style="background:${n <= score ? palette.accent : "#CBD5E1"};"></span>`)
            .join("");
          return `
            <div class="meter-item">
              <span class="meter-lbl">${escapeHtml(lbl)}</span>
              <div class="meter-dots">${dots}</div>
            </div>`;
        })
        .join("");

      return `
        <div class="opt-card${idx === 1 ? " featured" : ""}" style="${idx === 1 ? `border-color:${palette.accent};` : ""}">
          <div class="opt-top">
            <div class="opt-left">
              <div class="opt-icon" style="background:${palette.soft};">${renderSvgIcon(opt.icon, palette.accent, 34)}</div>
              <div>
                <div class="opt-name">${escapeHtml(opt.name)}</div>
                <div class="opt-val" style="color:${palette.accent};">${escapeHtml(opt.value)}</div>
              </div>
            </div>
            <div class="opt-badge" style="background:${palette.pillBg};color:${palette.dark};">${escapeHtml(opt.badge)}</div>
          </div>
          <div class="meter-row">${metersHtml}</div>
        </div>`;
    })
    .join("");

  return `
    <div class="hero-header" style="background:${palette.dark};">
      <div class="hero-copy">
        <div class="eyebrow">${escapeHtml(input.pillar)}</div>
        <h1>${escapeHtml(input.title)}</h1>
        <div class="subtitle">${escapeHtml(input.subtitle)}</div>
      </div>
      <div class="header-pill" style="background:${palette.accent};color:#FFFFFF;">${escapeHtml(input.badge ?? "Compare")}</div>
    </div>
    <div class="content">
      <div class="panel cmp-bars-panel">
        <div class="panel-title">${escapeHtml(input.barTitle)}</div>
        <div class="cmp-bars-list">${barsHtml}</div>
      </div>
      <div class="opt-list">${optionsHtml}</div>
      ${buildFooterHtml(input.tip, input.footnote, palette)}
    </div>`;
}

export function buildKoreaplainCardHtml(input: KoreaplainInfographicInput): string {
  const palette = PILLAR_PALETTE[input.pillar] ?? PILLAR_PALETTE["Everyday Korea"];
  const bodyHtml =
    input.variant === "donut"
      ? buildDonutBodyHtml(input, palette)
      : input.variant === "compare"
        ? buildCompareBodyHtml(input, palette)
        : buildTimelineBodyHtml(input, palette);

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><style>
*{box-sizing:border-box;margin:0;padding:0}
body{width:1080px;height:1350px;overflow:hidden;background:#FAF8F4;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;color:#0F172A;display:flex;flex-direction:column}
.hero-header,.soft-header{padding:34px 48px;display:flex;align-items:center;justify-content:space-between;gap:24px;color:#FFFFFF;flex-shrink:0}
.hero-copy{min-width:0;flex:1}
.eyebrow{font-size:19px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;opacity:.86;margin-bottom:6px}
h1{font-size:40px;font-weight:900;line-height:1.15;letter-spacing:-.02em}
.subtitle{font-size:22px;opacity:.88;margin-top:8px;line-height:1.25}
.hero-icon-box{width:88px;height:88px;border-radius:24px;background:rgba(255,255,255,.15);display:flex;align-items:center;justify-content:center;flex-shrink:0}
.header-pill{padding:12px 24px;border-radius:999px;font-size:21px;font-weight:800;white-space:nowrap;flex-shrink:0}
.content{flex:1;padding:28px 48px 30px;display:flex;flex-direction:column;justify-content:space-between;gap:20px;min-height:0}
.panel{background:#FFFFFF;border:2px solid #E2E8F0;border-radius:22px;padding:22px 28px}
.panel-title{font-size:18px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:#64748B;margin-bottom:16px}
/* Timeline variant */
.kpi-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:18px;flex-shrink:0}
.kpi-card{background:#FFFFFF;border:2px solid #E2E8F0;border-radius:20px;padding:18px 16px;text-align:center;display:flex;flex-direction:column;align-items:center;gap:6px}
.kpi-val{font-size:32px;font-weight:900;color:#0F172A;line-height:1.1}
.kpi-lbl{font-size:19px;font-weight:600;color:#64748B}
.timeline-panel{display:flex;flex-direction:column;justify-content:space-between;gap:18px}
.step-row{position:relative;display:flex;align-items:center;gap:20px}
.step-line{position:absolute;left:28px;top:58px;height:20px;border-left:3px dashed #CBD5E1}
.step-node{position:relative;z-index:1;width:58px;height:58px;border-radius:999px;border:3px solid;display:flex;align-items:center;justify-content:center;flex-shrink:0}
.step-text{flex:1;font-size:25px;font-weight:800;color:#1E293B;line-height:1.2}
.step-badge{padding:8px 18px;border-radius:999px;font-size:21px;font-weight:800;white-space:nowrap;flex-shrink:0}
.bars-list{display:flex;flex-direction:column;gap:14px}
.bar-row{display:flex;align-items:center;gap:16px}
.bar-lbl{width:170px;font-size:21px;font-weight:700;color:#475569;flex-shrink:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bar-track{flex:1;height:20px;background:#F1F5F9;border-radius:999px;overflow:hidden}
.bar-fill{height:100%;border-radius:999px}
.bar-val{width:155px;text-align:right;font-size:22px;font-weight:800;color:#0F172A;flex-shrink:0;white-space:nowrap}
/* Donut variant */
.donut-wrap{display:flex;align-items:center;gap:34px}
.legend-list{flex:1;display:flex;flex-direction:column;gap:20px;min-width:0}
.legend-row{display:flex;align-items:center;justify-content:space-between;gap:14px}
.legend-left{display:flex;align-items:center;gap:14px;min-width:0}
.legend-dot{width:20px;height:20px;border-radius:999px;flex-shrink:0}
.legend-lbl{font-size:24px;font-weight:700;color:#334155;line-height:1.2}
.legend-pct{font-size:26px;font-weight:900;color:#0F172A;flex-shrink:0}
.tiles-grid{display:grid;grid-template-columns:repeat(2,1fr);gap:20px;flex:1}
.tile-card{background:#FFFFFF;border:2px solid #E2E8F0;border-radius:22px;padding:26px 28px;display:flex;flex-direction:column;justify-content:center;gap:20px}
.tile-icon{width:76px;height:76px;border-radius:20px;display:flex;align-items:center;justify-content:center}
.tile-val{font-size:40px;font-weight:900;line-height:1.1}
.tile-lbl{font-size:24px;font-weight:600;color:#475569;margin-top:6px;line-height:1.2}
/* Compare variant */
.cmp-bars-list{display:flex;flex-direction:column;gap:16px}
.cmp-bar-row{display:flex;align-items:center;gap:18px}
.cmp-bar-icon{width:54px;height:54px;border-radius:14px;display:flex;align-items:center;justify-content:center;flex-shrink:0}
.cmp-bar-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:8px}
.cmp-bar-main .bar-track{flex:none;width:100%;height:18px}
.cmp-bar-top{display:flex;justify-content:space-between;align-items:baseline;gap:12px}
.cmp-bar-lbl{font-size:22px;font-weight:700;color:#334155}
.cmp-bar-val{font-size:23px;font-weight:900;color:#0F172A}
.opt-list{display:flex;flex-direction:column;gap:16px;flex:1;justify-content:space-between}
.opt-card{background:#FFFFFF;border:2px solid #E2E8F0;border-radius:22px;padding:24px 28px;flex:1;display:flex;flex-direction:column;justify-content:space-between;gap:14px}
.opt-card.featured{border-width:3px}
.opt-top{display:flex;align-items:center;justify-content:space-between;gap:16px}
.opt-left{display:flex;align-items:center;gap:18px;min-width:0}
.opt-icon{width:62px;height:62px;border-radius:16px;display:flex;align-items:center;justify-content:center;flex-shrink:0}
.opt-name{font-size:24px;font-weight:800;color:#1E293B}
.opt-val{font-size:32px;font-weight:900;line-height:1.15;margin-top:2px}
.opt-badge{padding:10px 20px;border-radius:999px;font-size:20px;font-weight:800;white-space:nowrap;flex-shrink:0}
.meter-row{display:grid;grid-template-columns:repeat(2,1fr);gap:24px;padding-top:14px;border-top:1px solid #F1F5F9}
.meter-item{display:flex;align-items:center;justify-content:space-between;gap:12px}
.meter-lbl{font-size:21px;font-weight:700;color:#64748B}
.meter-dots{display:flex;gap:8px}
.meter-dot{width:16px;height:16px;border-radius:999px}
/* Bottom */
.bottom-area{display:flex;flex-direction:column;gap:12px;flex-shrink:0}
.tip-box{border-radius:16px;padding:18px 24px;font-size:21px;font-weight:700;line-height:1.35}
.footer{display:flex;justify-content:space-between;align-items:center;font-size:18px;font-weight:600;color:#64748B;padding:0 4px}
.brand{font-weight:800;color:#334155}
</style></head><body>
${bodyHtml}
</body></html>`;
}

export async function renderKoreaplainCardWebp(input: KoreaplainInfographicInput): Promise<Buffer> {
  const html = buildKoreaplainCardHtml(input);
  const browser = await chromium.launch({
    headless: true,
    ...(existsSync(MAC_CHROME) ? { executablePath: MAC_CHROME } : {}),
  });
  try {
    const page = await browser.newPage({
      viewport: { width: KOREAPLAIN_INFOGRAPHIC_WIDTH, height: KOREAPLAIN_INFOGRAPHIC_HEIGHT },
    });
    await page.setContent(html, { waitUntil: "load" });
    const pngBuf = await page.screenshot({ type: "png" });
    const webpDataUrl = await page.evaluate(
      async ({ base64Png, w, h }) => {
        const g = globalThis as unknown as {
          Image: new () => { src: string; onload: (() => void) | null };
          document: {
            createElement: (tag: string) => {
              width: number;
              height: number;
              getContext: (type: string) => { drawImage: (img: unknown, x: number, y: number) => void } | null;
              toDataURL: (mime: string, quality: number) => string;
            };
          };
        };
        const img = new g.Image();
        img.src = `data:image/png;base64,${base64Png}`;
        await new Promise<void>((resolve) => {
          img.onload = () => resolve();
        });
        const canvas = g.document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        ctx?.drawImage(img, 0, 0);
        return canvas.toDataURL("image/webp", 0.88);
      },
      { base64Png: pngBuf.toString("base64"), w: KOREAPLAIN_INFOGRAPHIC_WIDTH, h: KOREAPLAIN_INFOGRAPHIC_HEIGHT }
    );

    const base64Webp = webpDataUrl.split(",")[1] ?? "";
    return Buffer.from(base64Webp, "base64");
  } finally {
    await browser.close();
  }
}

function escapeAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function buildKoreaplainInfographicFigureHtml(input: {
  imageUrl: string;
  altText: string;
  caption: string;
}): string {
  return (
    `<figure class="kp-infographic" style="margin:24px 0;text-align:center;">` +
    `<img src="${escapeAttr(input.imageUrl)}" alt="${escapeAttr(input.altText)}" ` +
    `width="${KOREAPLAIN_INFOGRAPHIC_WIDTH}" height="${KOREAPLAIN_INFOGRAPHIC_HEIGHT}" loading="lazy" ` +
    `style="max-width:540px;width:100%;height:auto;border-radius:16px;border:1px solid #E2E8F0;display:block;margin:0 auto;" />` +
    `<figcaption style="font-size:0.88em;color:#64748B;margin-top:8px;">${escapeAttr(input.caption)}</figcaption>` +
    `</figure>`
  );
}

export function insertKoreaplainInfographicHtml(html: string, figureHtml: string): string {
  if (/class=["'][^"']*\bkp-infographic\b/i.test(html)) return html;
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
