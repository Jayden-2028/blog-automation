/**
 * 실속계산서 (SilSok Note) 승인 기반 콘텐츠 파이프라인 CLI.
 * - mode=propose : 기존 발행 글과 중복되지 않는 3대 필러 키워드 5개를
 *                  헤더 1건 + 개별 카드 5건(인라인 [✅ 초안 작성][⏭ 건너뛰기] 버튼 포함)으로 텔레그램 발송
 * - mode=draft   : 승인된 키워드로 Gemini 원고(Markdown + frontmatter + 표 + 단계 + FAQ)를 생성해
 *                  draft/silsok-<slug> 브랜치에 커밋하고 PR을 열어 핵심 요약 + [🚀 바로 발행][🗑 반려][전문 보기] 버튼 전송
 * - mode=publish : PR을 squash merge(--delete-branch)하고 silsok-deploy.yml을 명시 호출해 자동 배포 후 텔레그램 알림
 * - mode=reject  : 열린 PR을 닫고(--delete-branch) 텔레그램 완료 알림
 *
 * 사용:
 *   npm run silsok:pipeline -- --mode propose [--dry-run]
 *   npm run silsok:pipeline -- --mode draft --keyword "청년월세 지원" --category benefits [--slug youth-rent-support] [--dry-run]
 *   npm run silsok:pipeline -- --mode publish --pr 123 [--dry-run]
 *   npm run silsok:pipeline -- --mode reject --pr 123 [--dry-run]
 */

import "dotenv/config";

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { BingWebmasterClient, normalizeSiteUrl } from "../../services/bing/BingWebmasterClient.js";
import { dispatchGithubWorkflow } from "../../services/github/dispatchWorkflow.js";
import { runGeminiText } from "../../services/llm/runGeminiText.js";
import type { SilSokInlineKeyboard } from "./silsokTelegramHandler.js";
import {
  CATEGORY_LABELS,
  SEED_POOL,
  inferCalculatorSlug,
  type SeedTopic,
  type SilSokCategory,
} from "./silsokTopics.js";

const POSTS_DIR = path.resolve(process.cwd(), "sites/silsok-note/src/content/posts");
const SITE_URL = process.env.SILSOK_SITE_URL?.trim() || "https://silsokmoney.com";

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx === -1) return undefined;
  return process.argv[idx + 1];
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function resolveTelegramCredentials(): { token: string; chatId: string; source: string } | null {
  const silsokToken = process.env.SILSOK_TELEGRAM_BOT_TOKEN?.trim();
  const silsokChatId = process.env.SILSOK_TELEGRAM_CHAT_ID?.trim();
  if (silsokToken && silsokChatId) {
    return { token: silsokToken, chatId: silsokChatId, source: "SILSOK_TELEGRAM_*" };
  }
  const socialToken = process.env.SOCIAL_TELEGRAM_BOT_TOKEN?.trim();
  const socialChatId = process.env.SOCIAL_TELEGRAM_CHAT_ID?.trim();
  if (socialToken && socialChatId) {
    return { token: socialToken, chatId: socialChatId, source: "SOCIAL_TELEGRAM_*" };
  }
  return null;
}

async function sendTelegramHtml(html: string, replyMarkup?: SilSokInlineKeyboard): Promise<boolean> {
  const creds = resolveTelegramCredentials();
  if (!creds) {
    console.warn("⚠️ 텔레그램 토큰/채팅 ID가 없어 알림 전송을 건너뜁니다.");
    return false;
  }
  const res = await fetch(`https://api.telegram.org/bot${creds.token}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      chat_id: creds.chatId,
      text: html,
      parse_mode: "HTML",
      disable_web_page_preview: true,
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    console.error(`❌ 텔레그램 전송 실패 (${res.status}, ${creds.source}): ${body.slice(0, 300)}`);
    return false;
  }
  console.log(`📨 텔레그램 알림 전송 완료 (${creds.source})`);
  return true;
}

function readExistingPosts(): { slugs: Set<string>; titles: string[]; counts: Record<SilSokCategory, number> } {
  const slugs = new Set<string>();
  const titles: string[] = [];
  const counts: Record<SilSokCategory, number> = { "tax-refund": 0, benefits: 0, "fixed-costs": 0 };

  if (!fs.existsSync(POSTS_DIR)) return { slugs, titles, counts };
  for (const file of fs.readdirSync(POSTS_DIR)) {
    if (!file.endsWith(".md")) continue;
    slugs.add(file.replace(/\.md$/, "").replace(/^\d{4}-\d{2}-\d{2}-/, ""));
    const raw = fs.readFileSync(path.join(POSTS_DIR, file), "utf8");
    const titleMatch = raw.match(/^title:\s*"?(.+?)"?\s*$/m);
    if (titleMatch) titles.push(titleMatch[1]);
    const catMatch = raw.match(/^category:\s*"?(tax-refund|benefits|fixed-costs)"?\s*$/m);
    if (catMatch) counts[catMatch[1] as SilSokCategory]++;
  }
  return { slugs, titles, counts };
}

function pickProposals(limit = 5): { picks: SeedTopic[]; counts: Record<SilSokCategory, number> } {
  const { slugs, titles, counts } = readExistingPosts();
  const titleBlob = titles.join(" ").toLowerCase();

  const available = SEED_POOL.filter((item) => {
    if (slugs.has(item.slug)) return false;
    const headToken = item.keyword.split(" ").slice(0, 2).join(" ").toLowerCase();
    return !titleBlob.includes(headToken);
  });

  // 글 수가 적은 카테고리부터 균형 있게 라운드 로빈 선택
  const orderedCats = (Object.keys(counts) as SilSokCategory[]).sort((a, b) => counts[a] - counts[b]);
  const buckets = new Map<SilSokCategory, SeedTopic[]>();
  for (const cat of orderedCats) {
    buckets.set(
      cat,
      available.filter((t) => t.category === cat)
    );
  }

  const picks: SeedTopic[] = [];
  while (picks.length < limit) {
    let added = false;
    for (const cat of orderedCats) {
      const list = buckets.get(cat);
      if (list && list.length > 0 && picks.length < limit) {
        picks.push(list.shift()!);
        added = true;
      }
    }
    if (!added) break;
  }
  return { picks, counts };
}

function sanitizeSlug(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return cleaned || `guide-${Date.now()}`;
}

function extractMarkdownFromResponse(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

function extractSummaryBullets(markdown: string): string[] {
  const secondDelim = markdown.indexOf("\n---", 4);
  if (!markdown.startsWith("---\n") || secondDelim === -1) return [];
  const fm = markdown.slice(4, secondDelim);
  const blockMatch = /^summaryBullets:\s*\n((?:\s*-\s*.+\n?)+)/m.exec(fm);
  if (!blockMatch) return [];
  return blockMatch[1]
    .split("\n")
    .map((line) => line.replace(/^\s*-\s*/, "").replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1").trim())
    .filter(Boolean)
    .slice(0, 3);
}

function validateGeneratedPost(content: string): { ok: true; title: string } | { ok: false; error: string } {
  if (!content.startsWith("---\n")) return { ok: false, error: "frontmatter 시작(---)이 없습니다." };
  const secondDelim = content.indexOf("\n---", 4);
  if (secondDelim === -1) return { ok: false, error: "frontmatter 닫힘(---)이 없습니다." };
  const fm = content.slice(4, secondDelim);
  const body = content.slice(secondDelim + 4).trim();
  for (const field of ["title:", "description:", "pubDate:", "category:"]) {
    if (!fm.includes(field)) return { ok: false, error: `필수 frontmatter 누락: ${field}` };
  }
  if (body.length < 700) return { ok: false, error: `본문이 너무 짧습니다(${body.length}자).` };
  if (!body.includes("|")) return { ok: false, error: "비교표(Markdown Table)가 없습니다." };
  const titleMatch = fm.match(/^title:\s*"?(.+?)"?\s*$/m);
  return { ok: true, title: titleMatch?.[1] ?? "(제목 미확인)" };
}

function buildDraftPrompt(input: {
  keyword: string;
  category: SilSokCategory;
  todayIso: string;
  calculatorSlug?: string;
}): string {
  const calcLine = input.calculatorSlug ? `calculatorSlug: "${input.calculatorSlug}"\n` : "";
  return `당신은 한국 생활 금융 블로그 '실속계산서 (SilSok Note)'의 에디터입니다.
아래 타깃 키워드에 맞춰 **독자가 즉시 돈을 아끼거나 환급·지원금을 계산할 수 있는 실전 한국어 가이드**를 Astro Content Collection Markdown 파일 전문으로 작성하세요.

[입력 정보]
- 타깃 키워드: ${input.keyword}
- 카테고리 slug: ${input.category} (${CATEGORY_LABELS[input.category]})
- 작성일(pubDate): ${input.todayIso}

[엄격한 형식 규칙]
1. 반드시 \`---\` 로 시작하고 \`---\` 로 닫히는 YAML frontmatter만 포함하세요. 코드블록(\`\`\`)으로 감싸지 마세요.
2. frontmatter 필수 필드:
\`\`\`yaml
---
title: "자연스럽고 구체적인 한글 제목 (32자 내외)"
description: "검색 스니펫용 핵심 요약 (90~135자, 따옴표 내부에 큰따옴표 사용 금지)"
pubDate: ${input.todayIso}
category: "${input.category}"
${calcLine}summaryBullets:
  - "핵심 결론 1"
  - "핵심 결론 2"
  - "핵심 결론 3"
faqs:
  - q: "실제 독자가 많이 묻는 질문 1?"
    a: "명확하고 간결한 답변 1"
  - q: "실제 독자가 많이 묻는 질문 2?"
    a: "명확하고 간결한 답변 2"
  - q: "실제 독자가 많이 묻는 질문 3?"
    a: "명확하고 간결한 답변 3"
---
\`\`\`
3. 본문(1,800~2,600자 한국어)은 아래 구조를 지키세요:
   - 짧은 도입부 (독자의 문제·놓치기 쉬운 포인트)
   - \`## ... 비교표\` (Markdown 표 4~6행)
   - \`## 단계별 확인·신청 방법\` (번호 목록 4~5단계)
   - \`## 실전 예시 계산\` 또는 핵심 주의사항 (구체적 숫자 예시)
   - \`> **현실 체크:** ...\` 인용 블록 1개 (예외·탈락·함정 조건)
4. 허구의 통계, 확인되지 않은 최신 개정 금액을 단정하지 마세요. 변동 가능한 기준은 "관할 기관·최신 고시 기준 확인 필요"로 안전하게 표기하고, 계산 원리와 체크리스트를 중심으로 명확하게 작성하세요.
5. 과장 광고, 이모지 남발, AI 말투("결론적으로", "요약하자면")를 쓰지 마세요.`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runPropose(dryRun: boolean): Promise<void> {
  const { picks, counts } = pickProposals(5);
  const header = [
    "📊 <b>[실속계산서] 이번 회차 키워드 제안</b>",
    `현황: 세금·환급 ${counts["tax-refund"]} · 지원금·제도 ${counts.benefits} · 고정비·비교 ${counts["fixed-costs"]}`,
    "",
    "아래 카드에서 <b>[✅ 초안 작성]</b>을 누르면 Gemini가 원고 PR을 만들어 드립니다.",
    "직접 주제를 쓰려면: <code>/silsok 원하는 키워드</code>",
    "새 제안 받기: <code>/silsok</code>",
  ].join("\n");

  console.log(header);
  if (!dryRun) {
    await sendTelegramHtml(header);
  }

  for (let i = 0; i < picks.length; i += 1) {
    const p = picks[i];
    const cardText = [
      `📌 <b>[${CATEGORY_LABELS[p.category]}]</b> ${escapeHtml(p.keyword)}`,
      `↳ ${escapeHtml(p.angle)}`,
    ].join("\n");
    const replyMarkup: SilSokInlineKeyboard = {
      inline_keyboard: [
        [
          { text: "✅ 초안 작성", callback_data: `ss:go:${p.slug}` },
          { text: "⏭ 건너뛰기", callback_data: `ss:skip:${p.slug}` },
        ],
      ],
    };

    if (dryRun) {
      console.log(`--- 카드 ${i + 1} ---`);
      console.log(cardText);
      console.log(JSON.stringify(replyMarkup));
    } else {
      await sleep(250);
      await sendTelegramHtml(cardText, replyMarkup);
    }
  }
}

function runGit(args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

function runGh(args: string[]): string {
  return execFileSync("gh", args, { encoding: "utf8" }).trim();
}

function extractPrNumber(prUrl: string): number | null {
  const match = /\/pull\/(\d+)(?:\/|$)/.exec(prUrl);
  if (!match) return null;
  const num = Number(match[1]);
  return Number.isInteger(num) && num > 0 ? num : null;
}

async function runDraft(dryRun: boolean): Promise<void> {
  const keyword = getArg("--keyword")?.trim();
  const category = (getArg("--category")?.trim() ?? "tax-refund") as SilSokCategory;
  if (!keyword) {
    throw new Error("--keyword 인자가 필요합니다.");
  }
  if (!["tax-refund", "benefits", "fixed-costs"].includes(category)) {
    throw new Error(`유효하지 않은 카테고리: ${category}`);
  }

  const matchedSeed = SEED_POOL.find((s) => s.keyword === keyword);
  const slugInput = getArg("--slug")?.trim() || matchedSeed?.slug || "";
  const slug = sanitizeSlug(slugInput || `post-${Date.now()}`);
  const todayIso = new Date().toISOString().slice(0, 10);
  const calculatorSlug = matchedSeed?.calculatorSlug ?? inferCalculatorSlug(category, keyword);

  const prompt = buildDraftPrompt({ keyword, category, todayIso, calculatorSlug });
  console.log(`✍️ Gemini 원고 생성 시작: [${category}] ${keyword}`);
  const gen = await runGeminiText({ prompt, temperature: 0.35 });
  if (!gen.ok) {
    throw new Error(`Gemini 생성 실패: ${gen.error}`);
  }

  const markdown = extractMarkdownFromResponse(gen.output);
  const validation = validateGeneratedPost(markdown);
  if (!validation.ok) {
    throw new Error(`생성된 원고 검증 실패: ${validation.error}`);
  }

  const relPath = `sites/silsok-note/src/content/posts/${todayIso}-${slug}.md`;
  const absPath = path.resolve(process.cwd(), relPath);
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, `${markdown}\n`, "utf8");
  console.log(`✅ 초안 저장 완료: ${relPath} (제목: ${validation.title})`);

  if (dryRun) {
    console.log("ℹ️ dry-run 모드: 브랜치/PR 생성 및 텔레그램 알림을 건너뜁니다.");
    return;
  }

  const branchName = `draft/silsok-${todayIso}-${slug}`;
  runGit(["config", "user.name", "github-actions[bot]"]);
  runGit(["config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com"]);
  runGit(["checkout", "-B", branchName]);
  runGit(["add", relPath]);
  runGit(["commit", "-m", `draft(silsok): ${validation.title}`]);
  runGit(["push", "-u", "origin", branchName, "--force"]);

  let prUrl = "";
  const prBody = [
    `## 실속계산서 초안 PR`,
    `- **키워드:** ${keyword}`,
    `- **카테고리:** ${CATEGORY_LABELS[category]} (\`${category}\`)`,
    `- **파일:** \`${relPath}\``,
    "",
    "텔레그램 **[🚀 바로 발행]** 버튼 또는 GitHub Merge로 `silsokmoney.com`에 배포할 수 있습니다.",
  ].join("\n");

  try {
    prUrl = runGh([
      "pr",
      "create",
      "--base",
      "main",
      "--head",
      branchName,
      "--title",
      `[실속계산서 초안] ${validation.title}`,
      "--body",
      prBody,
    ]);
    console.log(`🔗 PR 생성 완료: ${prUrl}`);
  } catch (err) {
    console.warn(`⚠️ gh pr create 실패, 기존 열린 PR 조회 시도: ${String(err)}`);
    try {
      const existingUrl = runGh([
        "pr",
        "list",
        "--head",
        branchName,
        "--json",
        "url",
        "--jq",
        ".[0].url",
      ]);
      if (existingUrl) {
        prUrl = existingUrl;
        console.log(`🔗 기존 PR 재사용: ${prUrl}`);
      }
    } catch (lookupErr) {
      console.warn(`⚠️ 기존 PR 조회 실패: ${String(lookupErr)}`);
    }
    if (!prUrl) {
      const repo = process.env.GITHUB_REPOSITORY ?? "Jayden-2028/blog-automation";
      prUrl = `https://github.com/${repo}/compare/main...${branchName}`;
    }
  }

  const prNumber = extractPrNumber(prUrl);
  const bullets = extractSummaryBullets(markdown);
  const msgLines = [
    "📝 <b>[실속계산서] 초안 PR 준비 완료</b>",
    `• 제목: <b>${escapeHtml(validation.title)}</b>`,
    `• 분류: ${CATEGORY_LABELS[category]}`,
    `• 키워드: ${escapeHtml(keyword)}`,
  ];
  if (bullets.length > 0) {
    msgLines.push("", "<b>핵심 요약 미리보기</b>");
    bullets.forEach((b) => msgLines.push(`• ${escapeHtml(b)}`));
  }
  msgLines.push("", `PR: ${escapeHtml(prUrl)}`);

  const replyMarkup: SilSokInlineKeyboard | undefined = prNumber
    ? {
        inline_keyboard: [
          [
            { text: "🚀 바로 발행 (PR 병합)", callback_data: `ss:pub:${prNumber}` },
            { text: "🗑 반려 (PR 닫기)", callback_data: `ss:rej:${prNumber}` },
          ],
          [{ text: "📄 GitHub에서 원고 전문 보기", url: `${prUrl}/files` }],
        ],
      }
    : undefined;

  await sendTelegramHtml(msgLines.join("\n"), replyMarkup);
}

type PrInfo = { state: string; title: string; url: string; files?: Array<{ path: string }> };

function getPrInfo(prNumber: number): PrInfo {
  const raw = runGh(["pr", "view", String(prNumber), "--json", "state,title,url,files"]);
  return JSON.parse(raw) as PrInfo;
}

function extractPublishedPostUrls(info: PrInfo): string[] {
  const base = SITE_URL.replace(/\/$/, "");
  const urls = new Set<string>([`${base}/`]);
  for (const file of info.files ?? []) {
    const match = /^sites\/silsok-note\/src\/content\/posts\/([^/]+)\.md$/.exec(file.path);
    if (match) {
      urls.add(`${base}/posts/${match[1]}/`);
    }
  }
  return [...urls];
}

async function runPublish(dryRun: boolean): Promise<void> {
  const prRaw = getArg("--pr")?.trim();
  if (!prRaw || !/^[1-9]\d*$/.test(prRaw)) {
    throw new Error("--pr 인자(양의 정수 PR 번호)가 필요합니다.");
  }
  const prNumber = Number(prRaw);
  const info = getPrInfo(prNumber);
  console.log(`🔎 PR #${prNumber} 상태: ${info.state} (${info.title})`);

  if (info.state === "MERGED") {
    const msg = [
      "ℹ️ <b>[실속계산서] 이미 발행(병합)된 PR입니다</b>",
      `• PR #${prNumber}: ${escapeHtml(info.title)}`,
      `• 사이트: ${escapeHtml(SITE_URL)}/`,
    ].join("\n");
    console.log(msg);
    if (!dryRun) await sendTelegramHtml(msg);
    return;
  }

  if (info.state !== "OPEN") {
    throw new Error(`PR #${prNumber}가 열려 있지 않습니다 (현재 상태: ${info.state}).`);
  }

  if (dryRun) {
    console.log(`ℹ️ dry-run 모드: PR #${prNumber} 병합 및 배포 호출을 건너뜁니다.`);
    return;
  }

  runGh(["pr", "merge", String(prNumber), "--squash", "--delete-branch"]);
  console.log(`✅ PR #${prNumber} squash merge 완료`);

  // GitHub Actions의 GITHUB_TOKEN 병합은 push 트리거를 깨우지 못하므로 silsok-deploy.yml을 명시 호출한다.
  let deployNotice = "Cloudflare Pages 자동 배포(`silsok-deploy.yml`)를 호출했습니다. 약 1분 내 반영됩니다.";
  try {
    await dispatchGithubWorkflow({ workflowFile: "silsok-deploy.yml", inputs: {} });
    console.log("🚀 silsok-deploy.yml dispatch 완료");
  } catch (err) {
    console.warn(`⚠️ silsok-deploy.yml dispatch 실패(수동 배포 필요): ${String(err)}`);
    deployNotice = "⚠️ 자동 배포 호출에 실패했습니다. GitHub Actions에서 <code>silsok-deploy</code>를 수동 실행해 주세요.";
  }

  // Bing URL 자동 제출 (BING_WEBMASTER_API_KEY가 없으면 조용히 건너뜀)
  try {
    const urls = extractPublishedPostUrls(info);
    const bingRes = await new BingWebmasterClient().submitUrls(normalizeSiteUrl(SITE_URL), urls);
    if ("ok" in bingRes && bingRes.ok) {
      console.log(`🔎 [bing] 실속계산서 URL ${bingRes.submitted}건 제출 완료: ${urls.join(", ")}`);
    } else if ("skipped" in bingRes) {
      console.log(`ℹ️ [bing] 건너뜀 (${bingRes.skipped})`);
    } else {
      console.warn(`⚠️ [bing] 제출 실패(발행은 성공): ${bingRes.error}`);
    }
  } catch (err) {
    console.warn(`⚠️ [bing] 제출 중 예외(발행은 성공): ${String(err)}`);
  }

  const tgMsg = [
    "🚀 <b>[실속계산서] 발행 완료</b>",
    `• 제목: <b>${escapeHtml(info.title)}</b>`,
    `• PR #${prNumber}: ${escapeHtml(info.url)}`,
    `• 사이트: ${escapeHtml(SITE_URL)}/`,
    "",
    deployNotice,
  ].join("\n");
  await sendTelegramHtml(tgMsg);
}

async function runReject(dryRun: boolean): Promise<void> {
  const prRaw = getArg("--pr")?.trim();
  if (!prRaw || !/^[1-9]\d*$/.test(prRaw)) {
    throw new Error("--pr 인자(양의 정수 PR 번호)가 필요합니다.");
  }
  const prNumber = Number(prRaw);
  const info = getPrInfo(prNumber);
  console.log(`🔎 PR #${prNumber} 상태: ${info.state} (${info.title})`);

  if (info.state === "OPEN") {
    if (dryRun) {
      console.log(`ℹ️ dry-run 모드: PR #${prNumber} 닫기를 건너뜁니다.`);
      return;
    }
    runGh(["pr", "close", String(prNumber), "--delete-branch"]);
    console.log(`🗑 PR #${prNumber} 닫기 완료`);
  } else {
    console.log(`ℹ️ PR #${prNumber}는 이미 ${info.state} 상태입니다.`);
  }

  if (dryRun) return;

  const tgMsg = [
    "🗑 <b>[실속계산서] 초안 반려 완료</b>",
    `• 제목: <b>${escapeHtml(info.title)}</b>`,
    `• PR #${prNumber}: ${escapeHtml(info.url)}`,
    `• 상태: ${info.state === "OPEN" ? "CLOSED (브랜치 삭제)" : escapeHtml(info.state)}`,
  ].join("\n");
  await sendTelegramHtml(tgMsg);
}

async function main() {
  const mode = (getArg("--mode") ?? "propose").trim();
  const dryRun = process.argv.includes("--dry-run");
  if (mode === "propose") {
    await runPropose(dryRun);
  } else if (mode === "draft") {
    await runDraft(dryRun);
  } else if (mode === "publish") {
    await runPublish(dryRun);
  } else if (mode === "reject") {
    await runReject(dryRun);
  } else {
    throw new Error(`알 수 없는 mode: ${mode} (propose | draft | publish | reject)`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
