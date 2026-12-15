/**
 * Korea Plain 전용 HTML/CSS → 1600×900 WebP 인포그래픽 카드 렌더러.
 * AI 이미지 생성기가 숫자를 틀리는 문제(07-DECISIONS-AND-PITFALLS.md §3)를 원천 차단하고,
 * 저작권 리스크 0%의 자체 제작 비교표/체크리스트 시각 자료를 생성한다.
 */

import { existsSync } from "node:fs";
import { chromium } from "playwright";

const MAC_CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

export type KoreaplainCardSpec = {
  tag: string;
  title: string;
  subtitle: string;
  rows: Array<[string, string]>;
  tip: string;
};

export type KoreaplainInfographicInput = {
  pillar: "Arrival & Transit" | "Everyday Korea" | "Food & Ordering";
  title: string;
  subtitle: string;
  pill: string;
  cards: KoreaplainCardSpec[];
  footnote?: string;
};

const PILLAR_PALETTE = {
  "Arrival & Transit": { accent: "#0284C7", badgeBg: "#E0F2FE", tipBg: "#EFF6FF", tipFg: "#1E3A8A" },
  "Everyday Korea": { accent: "#059669", badgeBg: "#D1FAE5", tipBg: "#ECFDF5", tipFg: "#065F46" },
  "Food & Ordering": { accent: "#D97706", badgeBg: "#FEF3C7", tipBg: "#FFFBEB", tipFg: "#92400E" },
} as const;

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function buildKoreaplainCardHtml(input: KoreaplainInfographicInput): string {
  const palette = PILLAR_PALETTE[input.pillar] ?? PILLAR_PALETTE["Everyday Korea"];
  const cardsHtml = input.cards
    .slice(0, 3)
    .map((card, idx) => {
      const rowsHtml = card.rows
        .slice(0, 5)
        .map(
          ([label, val]) =>
            `<div class="stat-row"><span class="stat-label">${escapeHtml(label)}</span><span class="stat-val">${escapeHtml(val)}</span></div>`
        )
        .join("");
      return `
      <div class="card${idx === 0 ? " featured" : ""}">
        <div>
          <div class="card-top">
            <div class="card-tag">${escapeHtml(card.tag)}</div>
            <h2>${escapeHtml(card.title)}</h2>
            <div class="card-sub">${escapeHtml(card.subtitle)}</div>
          </div>
          ${rowsHtml}
        </div>
        <div class="tip-box">${escapeHtml(card.tip)}</div>
      </div>`;
    })
    .join("");

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><style>
*{box-sizing:border-box;margin:0;padding:0}
body{width:1600px;height:900px;background:#F8FAFC;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#0F172A;padding:48px 56px;display:flex;flex-direction:column;justify-content:space-between}
.header{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:2px solid #E2E8F0;padding-bottom:20px}
.badge{display:inline-block;background:${palette.badgeBg};color:${palette.accent};font-size:16px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;padding:6px 16px;border-radius:999px;margin-bottom:10px}
h1{font-size:36px;font-weight:800;color:#1E3A8A;line-height:1.2}
.subtitle{font-size:19px;color:#475569;margin-top:6px}
.pill{background:${palette.accent};color:#FFF;padding:12px 24px;border-radius:12px;font-size:19px;font-weight:700;white-space:nowrap}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:26px;margin:28px 0;flex:1}
.card{background:#FFF;border:2px solid #E2E8F0;border-radius:18px;padding:28px;display:flex;flex-direction:column;justify-content:space-between}
.card.featured{border-color:${palette.accent}}
.card-top{border-bottom:1px solid #F1F5F9;padding-bottom:14px;margin-bottom:16px}
.card-tag{font-size:15px;font-weight:700;color:${palette.accent};text-transform:uppercase}
.card h2{font-size:26px;font-weight:800;margin-top:6px}
.card-sub{font-size:16px;color:#64748B;margin-top:4px}
.stat-row{display:flex;justify-content:space-between;padding:10px 0;border-bottom:1px dashed #E2E8F0;font-size:17px;gap:12px}
.stat-row:last-child{border-bottom:none}
.stat-label{color:#64748B}.stat-val{font-weight:700;text-align:right}
.tip-box{background:${palette.tipBg};color:${palette.tipFg};border-radius:10px;padding:14px 16px;font-size:16px;font-weight:600;margin-top:14px}
.footer{display:flex;justify-content:space-between;font-size:16px;color:#64748B;border-top:1px solid #E2E8F0;padding-top:16px}
.brand{font-weight:700;color:#1E3A8A}
</style></head><body>
<div class="header"><div><div class="badge">${escapeHtml(input.pillar)}</div><h1>${escapeHtml(input.title)}</h1><div class="subtitle">${escapeHtml(input.subtitle)}</div></div><div class="pill">${escapeHtml(input.pill)}</div></div>
<div class="grid">${cardsHtml}</div>
<div class="footer"><span>${escapeHtml(input.footnote ?? "* Practical guide for travelers & residents in South Korea.")}</span><span class="brand">koreaplain.com</span></div>
</body></html>`;
}

export async function renderKoreaplainCardWebp(input: KoreaplainInfographicInput): Promise<Buffer> {
  const html = buildKoreaplainCardHtml(input);
  const browser = await chromium.launch({
    headless: true,
    ...(existsSync(MAC_CHROME) ? { executablePath: MAC_CHROME } : {}),
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    await page.setContent(html, { waitUntil: "load" });
    const pngBuf = await page.screenshot({ type: "png" });
    const webpDataUrl = await page.evaluate(async (base64Png) => {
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
      canvas.width = 1600;
      canvas.height = 900;
      const ctx = canvas.getContext("2d");
      ctx?.drawImage(img, 0, 0);
      return canvas.toDataURL("image/webp", 0.86);
    }, pngBuf.toString("base64"));

    const base64Webp = webpDataUrl.split(",")[1] ?? "";
    return Buffer.from(base64Webp, "base64");
  } finally {
    await browser.close();
  }
}
