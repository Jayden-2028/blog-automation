// 제미나이 원고(마크다운)를 우리 원고 형식으로 바꾸는 **기계 변환**(writer 3단계 §1-4). 문장은 한 글자도 바꾸지 않는다.
//
//   `#`~`######` 소제목   -> `**소제목**` 한 줄(발행 렌더가 소제목으로 인정하는 유일한 형태, renderPublishBlocks.ts)
//                          소제목 바로 다음 빈 줄은 지운다(소제목→문단 0줄, output-format.md §7)
//   마크다운 표           -> 글머리 목록(`- **첫 칸**: 둘째 칸` / 3칸 이상이면 `- **첫 칸** — 머리글: 값 · 머리글: 값`)
//   `*`·`+` 글머리        -> `-` 글머리, 들여쓰기는 걷는다
//   번호 목록(`1.`)       -> 그대로 둔다. 렌더가 그 줄을 문단 줄로 그대로 보여 주므로 번호가 살아 있는 편이 낫다
//                          (글머리로 바꾸면 순서 번호가 사라진다)
//   `>` 인용 표시·`---` 구분선 -> 기호만 걷는다
//   본문 끝 "참고 자료/출처" 섹션 -> 본문에서 떼어 URL만 돌려준다(참고 자료는 runWritingStage가 정해진 형식으로 다시 붙인다)
//   해시태그만 있는 줄     -> 떼어 돌려준다(parseDraftFile이 어차피 본문에서 뽑는다)
//
// 마지막에 sanitizeArticleBody(parseDraftFile이 모든 원고에 거는 것과 같은 정리)를 미리 걸어 둔다 - 그래야
// "정규화한 본문 == 저장된 본문(마커 제외)"가 성립하고 테스트로 보장된다(testGeminiWrite.ts).

import { sanitizeArticleBody } from "../writing/sanitizeArticleBody.js";

export type NormalizedGeminiBody = {
  body: string;
  /** 본문 끝 참고 자료 섹션에서 뗀 URL. */
  liftedSourceUrls: string[];
  /** 해시태그만 있던 줄에서 뗀 태그(# 포함). */
  liftedHashtags: string[];
};

const HEADING_RE = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/;
const RULE_RE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const TABLE_LINE_RE = /^\s*\|.*\|\s*$/;
const TABLE_SEPARATOR_RE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const BULLET_RE = /^\s*[*+-]\s+/;
const URL_RE = /https?:\/\/[^\s<>()\]]+/g;
const REFERENCE_HEADING_RE = /^(참고\s*(자료|문헌|링크|출처)?|출처(\s*목록)?|자료\s*출처|references?|sources?)\s*[:：]?$/i;

function plainHeadingText(text: string): string {
  return text.replace(/\*\*/g, "").replace(/__/g, "").trim();
}

function cells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.replace(/<br\s*\/?>/gi, " ").trim());
}

/** 표 한 덩어리를 글머리 목록 줄로. 머리글 행은 3칸 이상일 때 값 앞의 이름표로만 남는다. */
export function tableToBullets(lines: readonly string[]): string[] {
  const rows = lines.filter((l) => !TABLE_SEPARATOR_RE.test(l)).map(cells);
  const hasHeader = lines.length >= 2 && TABLE_SEPARATOR_RE.test(lines[1]);
  const header = hasHeader ? rows[0] : null;
  const data = hasHeader ? rows.slice(1) : rows;
  const out: string[] = [];
  for (const row of data) {
    const filled = row.map((c) => c.trim());
    if (filled.every((c) => !c)) continue;
    const [first, ...rest] = filled;
    const label = plainHeadingText(first ?? "");
    if (rest.length === 0) {
      out.push(`- ${label}`);
      continue;
    }
    if (rest.length === 1) {
      out.push(label ? `- **${label}**: ${rest[0]}` : `- ${rest[0]}`);
      continue;
    }
    const pairs = rest
      .map((value, i) => ({ name: header?.[i + 1]?.trim() ?? "", value }))
      .filter((p) => p.value)
      .map((p) => (p.name ? `${p.name}: ${p.value}` : p.value));
    out.push(label ? `- **${label}** — ${pairs.join(" · ")}` : `- ${pairs.join(" · ")}`);
  }
  return out;
}

function isHashtagOnly(line: string): boolean {
  const tokens = line.trim().split(/\s+/).filter(Boolean);
  return tokens.length > 0 && tokens.every((t) => /^#[^\s#]+$/.test(t));
}

export function normalizeGeminiBody(raw: string): NormalizedGeminiBody {
  const src = raw.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  const liftedHashtags: string[] = [];
  let i = 0;
  while (i < src.length) {
    const line = src[i];
    if (TABLE_LINE_RE.test(line)) {
      const block: string[] = [];
      while (i < src.length && TABLE_LINE_RE.test(src[i])) block.push(src[i++]);
      // 소제목 바로 뒤 표는 소제목 블록에 붙인다(빈 줄을 넣지 않는다).
      const prev = out.length > 0 ? out[out.length - 1].trim() : "";
      if (prev !== "" && !/^\*\*.+\*\*$/.test(prev)) out.push("");
      out.push(...tableToBullets(block));
      out.push("");
      continue;
    }
    i += 1;
    const heading = line.match(HEADING_RE);
    if (heading) {
      const text = plainHeadingText(heading[1]);
      if (!text) continue;
      if (out.length > 0 && out[out.length - 1].trim() !== "") out.push("");
      out.push(`**${text}**`);
      // 소제목 바로 뒤 빈 줄은 지운다 - 소제목과 첫 문단이 한 블록이어야 한다.
      while (i < src.length && src[i].trim() === "") i += 1;
      continue;
    }
    if (RULE_RE.test(line)) {
      out.push("");
      continue;
    }
    if (isHashtagOnly(line)) {
      liftedHashtags.push(...line.trim().split(/\s+/));
      continue;
    }
    let next = line.replace(/^\s{0,3}>\s?/, "");
    if (BULLET_RE.test(next)) next = next.replace(BULLET_RE, "- ");
    out.push(next.replace(/[ \t]+$/, ""));
  }

  // 본문 끝 참고 자료 섹션을 뗀다: 마지막 소제목이 참고/출처이고 그 아래 내용 줄이 전부 URL을 품고 있을 때만.
  let body = out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  const liftedSourceUrls: string[] = [];
  const lines = body.split("\n");
  let lastHeading = -1;
  for (let k = lines.length - 1; k >= 0; k -= 1) {
    if (/^\*\*(.+)\*\*$/.test(lines[k].trim())) {
      lastHeading = k;
      break;
    }
  }
  if (lastHeading >= 0) {
    const title = lines[lastHeading].trim().replace(/^\*\*|\*\*$/g, "");
    const rest = lines.slice(lastHeading + 1).filter((l) => l.trim());
    if (REFERENCE_HEADING_RE.test(title.trim()) && rest.length > 0 && rest.every((l) => /https?:\/\//.test(l))) {
      for (const l of rest) for (const m of l.matchAll(URL_RE)) liftedSourceUrls.push(m[0].replace(/[),.]+$/, ""));
      body = lines.slice(0, lastHeading).join("\n").trim();
    }
  }
  return { body: sanitizeArticleBody(body), liftedSourceUrls: [...new Set(liftedSourceUrls)], liftedHashtags: [...new Set(liftedHashtags)] };
}

/** 본문을 문단 블록(빈 줄 경계)으로 나눈다. parseManuscriptBlocks와 같은 기준. */
export function bodyBlocks(body: string): string[] {
  return body.split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
}
