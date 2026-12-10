// job-write G2 모드의 형식 맞추기(writer 3단계 §1-4). 제미나이 문장은 그대로 두고:
//   ① 기계 변환(normalizeGeminiBody)
//   ② Claude 1콜 - 발행 메타와 이미지 자리를 **JSON으로만** 받는다(본문을 다시 쓰지 않는다). 깨지면 1회 재시도.
//   ③ 코드가 문단 번호 뒤에 `[IMAGE: …]` + `[IMAGE PROMPT: …]` 쌍을 끼우고, writer 산출물과 같은 draft 파일 형식
//      (frontmatter + 본문 + 해시태그 + <!-- 사용한 출처 -->)을 만든다. 이후는 parseDraftFile부터 기존 경로 그대로다.

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { PIPELINE_ROOT } from "../../config/pipelinePaths.js";
import { runHeadlessClaude } from "../../services/llm/runHeadlessClaude.js";
import { normalizeShortName, normalizeSlug } from "../writing/parseDraftFile.js";
import { bodyBlocks, normalizeGeminiBody } from "./normalizeGeminiBody.js";

export const MIN_IMAGE_SLOTS = 5;
export const MAX_HASHTAGS = 5;
const META_TIMEOUT_MS = 8 * 60 * 1000;

export type G2ImageSlot = { afterParagraph: number; description: string; method: "웹 검색" | "AI 생성"; prompt: string };
export type G2Meta = {
  searchDescription: string;
  slug: string | null;
  shortName: string | null;
  tags: string[];
  hashtags: string[];
  images: G2ImageSlot[];
};

function oneLine(value: string): string {
  return value.replace(/\s*\n\s*/g, " ").replace(/\s+/g, " ").trim();
}

/** 마커 정규식이 `]`에서 끊기므로 대괄호를 소괄호로 바꾼다. 획득 방식 꼬리는 코드가 붙이니 떼어 낸다. */
function markerText(value: string): string {
  return oneLine(value).replace(/\[/g, "(").replace(/\]/g, ")").replace(/\s*[—–-]\s*(웹\s*검색|AI\s*생성|페이지\s*캡처|표\s*생성|인포그래픽\s*생성)\s*$/i, "").trim();
}

function readImagesSpec(): string {
  try {
    return readFileSync(join(PIPELINE_ROOT, "prompts/writing/rules/images.md"), "utf8");
  } catch {
    return "";
  }
}

export function buildG2MetaPrompt(input: { keyword: string; category: string | null; title: string; blocks: readonly string[]; imagesSpec?: string }): string {
  const numbered = input.blocks.map((b, i) => `[${i + 1}]\n${b}`).join("\n\n");
  return [
    "아래 블로그 원고는 이미 완성됐다. **본문을 다시 쓰거나 고치지 마라.** 너는 발행 메타와 이미지 자리만 정해서 JSON 하나로 돌려준다.",
    "",
    "돌려줄 JSON(다른 글·코드블록 없이 이 객체 하나):",
    "{",
    '  "searchDescription": "155자 이내 한 줄. 핵심 키워드 + 글의 요점",',
    '  "slug": "영문 소문자 kebab-case 4~7단어. 한글 발음을 로마자로 옮기지 말고 뜻을 영어로 번역한다(고유명사는 통용 표기)",',
    '  "shortName": "로컬 보관함 폴더 이름. 사람이 부를 법한 짧은 한글 2~8자",',
    '  "tags": ["발행 태그 3~8개, # 없이"],',
    `  "hashtags": ["#핵심단어", "... ${MAX_HASHTAGS}개 이하, 가장 핵심 단어만"],`,
    '  "images": [{"afterParagraph": 3, "description": "이 자리에 무엇이 들어가는가(사람이 읽는 설명)", "method": "웹 검색", "prompt": "그대로 붙여넣을 검색어 또는 영어 생성 프롬프트"}]',
    "}",
    "",
    "이미지 자리 규칙:",
    `- 최소 ${MIN_IMAGE_SLOTS}자리. afterParagraph는 아래 원고의 문단 번호 [N]이고, 그 문단 **바로 뒤**에 이미지가 들어간다. 한곳에 몰지 말고 섹션 전환 지점마다 나눈다.`,
    '- method는 "웹 검색" 또는 "AI 생성" 둘 중 하나다. description·prompt 쓰는 법과 획득 방식 판정은 아래 [이미지 규격]을 따른다.',
    "- 이미지는 바로 위 문단이 무엇에 관한 것인지를 보여 준다.",
    "",
    `[키워드] ${input.keyword}`,
    `[카테고리] ${input.category ?? "없음"}`,
    `[제목] ${input.title}`,
    "",
    "[원고 - 문단 번호 포함]",
    numbered,
    ...(input.imagesSpec ? ["", "[이미지 규격 - prompts/writing/rules/images.md]", input.imagesSpec] : []),
  ].join("\n");
}

/** 응답 텍스트에서 JSON 객체를 꺼낸다(코드블록·앞뒤 군말 허용). */
function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*\n([\s\S]*?)\n```/i);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("JSON 객체가 없다");
  return JSON.parse(candidate.slice(start, end + 1));
}

function methodOf(raw: unknown): G2ImageSlot["method"] | null {
  const v = typeof raw === "string" ? raw.replace(/\s+/g, "").toLowerCase() : "";
  if (v === "웹검색" || v === "web" || v === "search" || v === "websearch") return "웹 검색";
  if (v === "ai생성" || v === "ai") return "AI 생성";
  return null;
}

/** 메타 JSON을 검증한다. 이미지 자리가 최소 개수에 못 미치면 실패다(재시도·Claude 대체 대상). 순수 함수. */
export function parseG2Meta(text: string, blockCount: number): { ok: true; meta: G2Meta } | { ok: false; error: string } {
  let data: Record<string, unknown>;
  try {
    const parsed = extractJson(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { ok: false, error: "JSON 객체가 아니다" };
    data = parsed as Record<string, unknown>;
  } catch (error) {
    return { ok: false, error: `JSON 파싱 실패: ${error instanceof Error ? error.message : String(error)}` };
  }
  const str = (v: unknown): string => (typeof v === "string" ? oneLine(v) : "");
  const searchDescription = str(data.searchDescription).replace(/#/g, "").slice(0, 200);
  if (!searchDescription) return { ok: false, error: "searchDescription이 없다" };
  const tags = (Array.isArray(data.tags) ? data.tags : []).map(str).map((t) => t.replace(/^#/, "")).filter(Boolean).slice(0, 10);
  const hashtags = [
    ...new Set(
      (Array.isArray(data.hashtags) ? data.hashtags : [])
        .map(str)
        .map((t) => t.replace(/\s+/g, "").replace(/^#*/, "#"))
        .filter((t) => /^#[^\s#]+$/.test(t))
    ),
  ].slice(0, MAX_HASHTAGS);
  const images: G2ImageSlot[] = [];
  for (const raw of Array.isArray(data.images) ? data.images : []) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const after = Number(r.afterParagraph);
    const method = methodOf(r.method);
    const description = markerText(str(r.description));
    const prompt = markerText(str(r.prompt));
    if (!Number.isInteger(after) || after < 1 || after > blockCount || !method || !description || !prompt) continue;
    images.push({ afterParagraph: after, description, method, prompt });
  }
  const need = Math.min(MIN_IMAGE_SLOTS, blockCount);
  if (images.length < need) return { ok: false, error: `쓸 수 있는 이미지 자리가 ${images.length}개다(최소 ${need}개)` };
  return {
    ok: true,
    meta: {
      searchDescription,
      slug: normalizeSlug(str(data.slug)),
      shortName: normalizeShortName(str(data.shortName)),
      tags: tags.length > 0 ? tags : hashtags.map((h) => h.slice(1)),
      hashtags,
      images,
    },
  };
}

/** 문단 번호 뒤에 마커 쌍을 끼운다. 같은 번호가 여럿이면 받은 순서대로 이어 붙인다. 순수 함수. */
export function insertImageMarkers(body: string, images: readonly G2ImageSlot[]): string {
  const blocks = bodyBlocks(body);
  const byAfter = new Map<number, G2ImageSlot[]>();
  for (const img of images) byAfter.set(img.afterParagraph, [...(byAfter.get(img.afterParagraph) ?? []), img]);
  const out: string[] = [];
  blocks.forEach((block, i) => {
    out.push(block);
    for (const img of byAfter.get(i + 1) ?? []) out.push(`[IMAGE: ${img.description} — ${img.method}]\n[IMAGE PROMPT: ${img.prompt}]`);
  });
  return out.join("\n\n");
}

export type G2Source = { title: string; url: string };

/** writer 산출물과 같은 draft 파일 텍스트(output-format.md §9). 순수 함수. */
export function buildG2DraftText(input: {
  keyword: string;
  title: string;
  bodyWithMarkers: string;
  meta: G2Meta;
  hashtags: readonly string[];
  sources: readonly G2Source[];
  verdict: string | null;
}): string {
  const fm = (v: string): string => oneLine(v).replace(/^["']|["']$/g, "");
  const lines = [
    "---",
    `keyword: ${fm(input.keyword)}`,
    "skill_used: gemini-g2",
    `title: ${fm(input.title)}`,
    `search_description: ${fm(input.meta.searchDescription)}`,
    ...(input.meta.slug ? [`slug: ${input.meta.slug}`] : []),
    ...(input.meta.shortName ? [`short_name: ${input.meta.shortName}`] : []),
    ...(input.verdict ? [`verdict_from_research: ${fm(input.verdict)}`] : []),
    "---",
    "",
    input.bodyWithMarkers,
  ];
  if (input.hashtags.length > 0) lines.push("", input.hashtags.join(" "));
  if (input.sources.length > 0) {
    lines.push("", "<!-- 사용한 출처", ...input.sources.map((s, i) => `${i + 1}. ${oneLine(s.title).replace(/--/g, "-") || s.url} — ${s.url}`), "-->");
  }
  return lines.join("\n") + "\n";
}

export type RunMeta = (prompt: string) => Promise<{ ok: true; output: string } | { ok: false; error: string }>;

const defaultRunMeta: RunMeta = async (prompt) => {
  const r = await runHeadlessClaude({ prompt, timeoutMs: META_TIMEOUT_MS });
  return r.ok ? { ok: true, output: r.output } : { ok: false, error: r.error };
};

export type BuildG2DraftResult =
  | { ok: true; draftText: string; normalizedBody: string; meta: G2Meta; attempts: number }
  | { ok: false; error: string; attempts: number };

/** ①~③ 전체. 메타 호출이 깨지면 1회 재시도하고, 그래도 안 되면 ok:false(호출 쪽이 Claude 집필로 넘긴다). */
export async function buildG2Draft(input: {
  keyword: string;
  category: string | null;
  title: string;
  body: string;
  sources: readonly G2Source[];
  verdict: string | null;
  runMeta?: RunMeta;
  imagesSpec?: string;
}): Promise<BuildG2DraftResult> {
  const normalized = normalizeGeminiBody(input.body);
  const blocks = bodyBlocks(normalized.body);
  if (blocks.length === 0) return { ok: false, error: "제미나이 본문이 비었다", attempts: 0 };
  const prompt = buildG2MetaPrompt({ keyword: input.keyword, category: input.category, title: input.title, blocks, imagesSpec: input.imagesSpec ?? readImagesSpec() });
  const runMeta = input.runMeta ?? defaultRunMeta;
  let lastError = "";
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const r = await runMeta(prompt);
    if (!r.ok) {
      lastError = `메타 호출 실패: ${r.error}`;
      continue;
    }
    const parsed = parseG2Meta(r.output, blocks.length);
    if (!parsed.ok) {
      lastError = parsed.error;
      continue;
    }
    const hashtags = parsed.meta.hashtags.length > 0 ? parsed.meta.hashtags : normalized.liftedHashtags.slice(0, MAX_HASHTAGS);
    const seen = new Set<string>();
    const sources: G2Source[] = [];
    for (const s of [...input.sources, ...normalized.liftedSourceUrls.map((url) => ({ title: url, url }))]) {
      if (!/^https?:\/\//.test(s.url) || seen.has(s.url)) continue;
      seen.add(s.url);
      sources.push(s);
      if (sources.length >= 10) break;
    }
    return {
      ok: true,
      attempts: attempt,
      normalizedBody: normalized.body,
      meta: parsed.meta,
      draftText: buildG2DraftText({
        keyword: input.keyword,
        title: input.title,
        bodyWithMarkers: insertImageMarkers(normalized.body, parsed.meta.images),
        meta: parsed.meta,
        hashtags,
        sources,
        verdict: input.verdict,
      }),
    };
  }
  return { ok: false, error: lastError || "메타 생성 실패", attempts: 2 };
}
