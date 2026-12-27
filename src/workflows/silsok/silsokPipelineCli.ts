/**
 * 실속계산서 (SilSok Note) 승인 기반 콘텐츠 파이프라인 CLI.
 * - mode=propose : 기존 발행 글과 중복되지 않는 3대 필러 키워드 5개를 뽑아 텔레그램(기존 소셜 봇 기본)으로 제안
 * - mode=draft   : 승인된 키워드로 Gemini 원고(Markdown + frontmatter + 표 + 단계 + FAQ)를 생성해
 *                  draft/silsok-<slug> 브랜치에 커밋하고 PR을 열어 텔레그램으로 승인 링크를 전송
 *
 * 사용:
 *   npm run silsok:pipeline -- --mode propose [--dry-run]
 *   npm run silsok:pipeline -- --mode draft --keyword "청년월세 지원" --category benefits [--slug youth-rent-support] [--dry-run]
 */

import "dotenv/config";

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { runGeminiText } from "../../services/llm/runGeminiText.js";

type SilSokCategory = "tax-refund" | "benefits" | "fixed-costs";

type SeedTopic = {
  keyword: string;
  category: SilSokCategory;
  slug: string;
  calculatorSlug?: string;
  angle: string;
};

const CATEGORY_LABELS: Record<SilSokCategory, string> = {
  "tax-refund": "세금·환급",
  benefits: "지원금·제도",
  "fixed-costs": "고정비·비교",
};

const SEED_POOL: SeedTopic[] = [
  // 세금·환급
  {
    keyword: "연말정산 월세 세액공제 조건 한도 서류",
    category: "tax-refund",
    slug: "year-end-tax-rent-deduction",
    angle: "총급여 기준 공제율·한도와 확정일자 없이도 신청 가능한 조건 정리",
  },
  {
    keyword: "종합소득세 5월 신고 프리랜서 3.3% 환급",
    category: "tax-refund",
    slug: "freelancer-tax-refund-guide",
    angle: "단순경비율 vs 기준경비율, 홈택스 모두채움 환급 절차",
  },
  {
    keyword: "국세 지방세 환급금 숨은 돈 조회 신청",
    category: "tax-refund",
    slug: "unclaimed-tax-refund-lookup",
    angle: "홈택스·위택스·정부24 3분 조회와 환급 계좌 등록 체크리스트",
  },
  {
    keyword: "연금저축 IRP 세액공제 한도 900만원 전략",
    category: "tax-refund",
    slug: "irp-pension-savings-tax-credit",
    angle: "총급여 5,500만원 기준 공제율 차이와 중도해지 주의점",
  },
  {
    keyword: "의료비 세액공제 실손보험 차감 계산법",
    category: "tax-refund",
    slug: "medical-expense-tax-deduction",
    angle: "총급여 3% 문턱 계산과 안경·산후조리원·치과 공제 체크",
  },
  {
    keyword: "근로장려금 반기 신청 조건 지급일 계산",
    category: "tax-refund",
    slug: "eitc-eligibility-payment-guide",
    angle: "단독·홑벌이·맞벌이 소득·재산 요건과 정기 vs 반기 차이",
  },
  // 지원금·제도
  {
    keyword: "퇴직금 계산 기준 평균임금 통상임금 차이",
    category: "benefits",
    slug: "severance-pay-calculation-guide",
    calculatorSlug: "severance",
    angle: "상여금·연차수당 반영 공식과 1년 미만·주15시간 주의사항",
  },
  {
    keyword: "K-패스 기후동행카드 교통비 비교 손익분기점",
    category: "benefits",
    slug: "kpass-vs-climate-card-breakeven",
    angle: "월 이용 횟수·청년·경기/인천 거주자별 유리한 카드 계산",
  },
  {
    keyword: "건강보험 피부양자 탈락 조건 지역가입자 보험료",
    category: "benefits",
    slug: "nhis-dependent-eligibility-guide",
    angle: "소득 2,000만원·재산 5.4억 기준과 임의계속가입 활용법",
  },
  {
    keyword: "국민연금 조기수령 vs 연기연금 손익분기 나이",
    category: "benefits",
    slug: "national-pension-early-vs-delayed",
    angle: "연 6% 감액 vs 7.2% 증액 기준 손익분기 나이 시뮬레이션",
  },
  {
    keyword: "청년도약계좌 중도해지 조건 정부기여금 유지",
    category: "benefits",
    slug: "youth-leap-account-guide",
    angle: "3년 이상 유지 시 비과세·기여금 혜택과 갈아타기 체크",
  },
  {
    keyword: "실업급여 자진퇴사 인정 사유 증빙 서류",
    category: "benefits",
    slug: "unemployment-voluntary-resignation",
    calculatorSlug: "unemployment",
    angle: "임금체불·통근 왕복 3시간·권고사직 증빙 체크리스트",
  },
  // 고정비·비교
  {
    keyword: "주택용 전기요금 누진세 구간 절약 방법",
    category: "fixed-costs",
    slug: "residential-electricity-progressive-rate",
    calculatorSlug: "electricity",
    angle: "하계 vs 기타 계절 누진 구간과 에어컨·제습기 월 요금 체감 계산",
  },
  {
    keyword: "OTT 구독료 할인 가족공유 요금제 비교",
    category: "fixed-costs",
    slug: "ott-subscription-cost-comparison",
    angle: "넷플릭스·디즈니+·유튜브 프리미엄 결합·통신사 할인 비교",
  },
  {
    keyword: "자동차보험 다이렉트 특약 할인 마일리지 정리",
    category: "fixed-costs",
    slug: "direct-car-insurance-discount-tips",
    angle: "주행거리·블랙박스·티맵 안전운전·자녀할인 중복 체크",
  },
  {
    keyword: "신용카드 연회비 대비 고정비 할인 카드 고르는 법",
    category: "fixed-costs",
    slug: "fixed-cost-discount-card-guide",
    angle: "공과금·통신비·관리비 실적 인정 여부와 피킹률 계산법",
  },
  {
    keyword: "생성형 AI 유료 구독료 비교 챗GPT 클로드 제미나이",
    category: "fixed-costs",
    slug: "ai-subscription-plan-comparison",
    angle: "월 $20 요금제별 한도·강점과 가족·직장 중복 지출 줄이는 기준",
  },
  {
    keyword: "전월세 대출 이자 절감 갈아타기 체크리스트",
    category: "fixed-costs",
    slug: "jeonse-loan-refinance-checklist",
    angle: "중도상환수수료 손익분기점과 우대금리 항목 점검",
  },
];

const POSTS_DIR = path.resolve(process.cwd(), "sites/silsok-note/src/content/posts");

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

async function sendTelegramHtml(html: string): Promise<boolean> {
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

function inferCalculatorSlug(category: SilSokCategory, keyword: string): string | undefined {
  if (keyword.includes("실업급여")) return "unemployment";
  if (keyword.includes("퇴직금")) return "severance";
  if (keyword.includes("전기요금") || keyword.includes("누진세")) return "electricity";
  if (keyword.includes("알뜰폰") || keyword.includes("통신")) return "telecom";
  if (keyword.includes("카드") && keyword.includes("소득공제")) return "year-end-tax";
  if (category === "tax-refund") return "year-end-tax";
  if (category === "fixed-costs" && keyword.includes("요금")) return "electricity";
  return undefined;
}

function extractMarkdownFromResponse(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/i);
  return fenced ? fenced[1].trim() : trimmed;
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

async function runPropose(dryRun: boolean): Promise<void> {
  const { picks, counts } = pickProposals(5);
  const lines = [
    "📊 <b>[실속계산서] 이번 회차 키워드 제안</b>",
    `현황: 세금·환급 ${counts["tax-refund"]} · 지원금·제도 ${counts.benefits} · 고정비·비교 ${counts["fixed-costs"]}`,
    "",
  ];
  picks.forEach((p, idx) => {
    lines.push(`${idx + 1}. <b>[${CATEGORY_LABELS[p.category]}]</b> ${escapeHtml(p.keyword)}`);
    lines.push(`   ↳ ${escapeHtml(p.angle)}`);
  });
  lines.push("");
  lines.push("승인 후 GitHub Actions <code>silsok-pipeline</code>에서 <code>mode=draft</code>로 실행하면 PR 초안이 생성됩니다.");
  const message = lines.join("\n");
  console.log(message);
  if (!dryRun) {
    await sendTelegramHtml(message);
  }
}

function runGit(args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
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
    "내용과 수치·기준일을 확인한 뒤 Merge하면 `silsok-deploy` 워크플로가 `silsok-note.pages.dev`에 자동 배포합니다.",
  ].join("\n");

  try {
    prUrl = execFileSync(
      "gh",
      ["pr", "create", "--base", "main", "--head", branchName, "--title", `[실속계산서 초안] ${validation.title}`, "--body", prBody],
      { encoding: "utf8" }
    ).trim();
    console.log(`🔗 PR 생성 완료: ${prUrl}`);
  } catch (err) {
    const repo = process.env.GITHUB_REPOSITORY ?? "Jayden-2028/blog-automation";
    prUrl = `https://github.com/${repo}/compare/main...${branchName}`;
    console.warn(`⚠️ gh pr create 실패, compare 링크로 대체: ${String(err)}`);
  }

  const tgMsg = [
    "📝 <b>[실속계산서] 초안 PR 생성 완료</b>",
    `• 제목: <b>${escapeHtml(validation.title)}</b>`,
    `• 분류: ${CATEGORY_LABELS[category]}`,
    `• 키워드: ${escapeHtml(keyword)}`,
    `• 검토/승인: ${escapeHtml(prUrl)}`,
    "",
    "PR을 Merge하면 Cloudflare Pages에 자동 배포됩니다.",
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
  } else {
    throw new Error(`알 수 없는 mode: ${mode} (propose | draft)`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
