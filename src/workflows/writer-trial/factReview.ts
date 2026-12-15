// 제미나이 원고 사실 검수(설계 §3). 맥미니 Codex(gpt-6-sol, 웹 검색 live, read-only)가 **주장표**만 만들고,
// 본문을 고치는 것은 **코드**다 - 모델에게 원고 전문을 다시 쓰게 하면 "고친 곳 외에는 한 글자도 바꾸지 않는다"를 보장할 수 없다.
//
//  - 틀림(wrong): 바른 값으로 문장을 **고친다**(replacementSentence로 originalSentence를 교체).
//  - 근거 없음(unsupported): 위험(risky - 사건·사고, 개인사, 수치)할 때만 문장째 **지운다**. 아니면 그대로 둔다.
//  - 단서 문구("확인되지 않았다/알려졌다/보도됐다/~라는 말이 있다")로 바꾸는 수정은 금지다. 코드는 거부하지 않고
//    검수 전후 개수를 세어 늘면 경고한다. 변경률이 15%를 넘어도 경고한다.

import { writerTrialReviewCodexBinary, writerTrialReviewModel } from "../../config/writerTrial.js";
import { runHeadlessCodex } from "../../services/llm/runHeadlessCodex.js";
import type { RunHeadlessCodexOptions, RunHeadlessCodexResult } from "../../services/llm/runHeadlessCodex.js";
import type { FactClaim, FactReview, FactVerdict } from "./writerTrialTypes.js";

export const FACT_REVIEW_TIMEOUT_MS = 25 * 60 * 1000;
export const CHANGE_RATE_WARN = 0.15;

const HEDGE_RE = /확인되지 않|알려졌|알려져 있|보도됐|보도되었|라는 말이 있|라는 말도 있/g;
export function countHedges(text: string): number {
  return (text.match(HEDGE_RE) ?? []).length;
}

const OUTPUT_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    claims: {
      type: "array",
      items: {
        type: "object",
        properties: {
          claim: { type: "string" },
          verdict: { type: "string", enum: ["correct", "wrong", "unsupported"] },
          evidence_urls: { type: "array", items: { type: "string" } },
          original_sentence: { type: ["string", "null"] },
          replacement_sentence: { type: ["string", "null"] },
          risky: { type: "boolean" },
        },
        required: ["claim", "verdict", "evidence_urls", "original_sentence", "replacement_sentence", "risky"],
        additionalProperties: false,
      },
    },
  },
  required: ["claims"],
  additionalProperties: false,
};

export function buildFactReviewPrompt(title: string, body: string): string {
  return [
    "아래 블로그 원고의 사실관계를 검수하라. 웹 검색을 써서 확인한다. 원고를 다시 쓰지 말고 주장표만 만든다.",
    "",
    "절차:",
    "1. 원고에서 구체적 주장(날짜, 수치, 회차, 출연자, 인용, 수상, 흥행)을 뽑는다.",
    "2. 주장마다 correct(맞음) / wrong(틀림) / unsupported(근거 없음)로 판정하고 근거 URL을 붙인다.",
    "3. wrong이면 original_sentence에 원고의 해당 문장을 **원문 그대로 한 글자도 바꾸지 말고** 옮기고, replacement_sentence에 바른 값으로 고친 같은 문장을 쓴다.",
    "4. unsupported는 위험할 때(사건·사고, 개인사, 수치)만 risky=true로 표시하고 original_sentence에 그 문장을 원문 그대로 옮긴다. 위험하지 않으면 risky=false이고 문장은 null이다.",
    '5. 고칠 때 "확인되지 않았다", "알려졌다", "보도됐다", "~라는 말이 있다" 같은 단서 문구로 바꾸지 않는다. 바른 값으로 단정해서 고친다.',
    "6. correct인 주장은 문장 필드를 null로 둔다.",
    "",
    '최종 응답은 JSON 객체 하나다: {"claims": [...]}. 그 밖의 설명·코드블록을 붙이지 않는다.',
    "",
    `[제목] ${title}`,
    "[원고]",
    body,
  ].join("\n");
}

function asStr(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v : null;
}

/** codex 응답 data에서 주장표를 읽는다. 모양이 깨졌으면 null. */
export function parseClaims(data: unknown): Omit<FactClaim, "applied">[] | null {
  const list = (data as { claims?: unknown } | null)?.claims;
  if (!Array.isArray(list)) return null;
  const out: Omit<FactClaim, "applied">[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const verdict = r.verdict;
    if (verdict !== "correct" && verdict !== "wrong" && verdict !== "unsupported") continue;
    out.push({
      claim: asStr(r.claim) ?? "",
      verdict: verdict as FactVerdict,
      evidenceUrls: Array.isArray(r.evidence_urls) ? r.evidence_urls.filter((u): u is string => typeof u === "string") : [],
      originalSentence: asStr(r.original_sentence),
      replacementSentence: asStr(r.replacement_sentence),
      risky: r.risky === true,
    });
  }
  return out;
}

/** 문장 하나를 지우고 그 자리의 공백·빈 줄만 정리한다(다른 곳의 공백은 건드리지 않는다). */
function removeSentence(text: string, sentence: string): string {
  const idx = text.indexOf(sentence);
  let before = text.slice(0, idx);
  let after = text.slice(idx + sentence.length);
  if (before.endsWith(" ") && after.startsWith(" ")) after = after.slice(1);
  else if (/[ \t]$/.test(before) && after.startsWith("\n")) before = before.replace(/[ \t]+$/, "");
  if (before.endsWith("\n\n") && after.startsWith("\n\n")) after = after.replace(/^\n+/, "");
  else if (before === "" || before.endsWith("\n")) after = after.replace(/^[ \t]+/, "");
  return before + after;
}

/** 주장표를 본문에 적용한다. 원문 문장을 못 찾으면 not_found로 남기고 본문은 건드리지 않는다. 순수 함수. */
export function applyClaims(body: string, claims: readonly Omit<FactClaim, "applied">[]): { body: string; claims: FactClaim[] } {
  let next = body;
  const out: FactClaim[] = [];
  for (const claim of claims) {
    let applied: FactClaim["applied"] = "none";
    const original = claim.originalSentence;
    if (claim.verdict === "wrong" && original && claim.replacementSentence) {
      if (next.includes(original)) {
        next = next.replace(original, () => claim.replacementSentence as string);
        applied = "fixed";
      } else applied = "not_found";
    } else if (claim.verdict === "unsupported" && claim.risky && original) {
      if (next.includes(original)) {
        next = removeSentence(next, original);
        applied = "deleted";
      } else applied = "not_found";
    }
    out.push({ ...claim, applied });
  }
  return { body: next.trim(), claims: out };
}

function sentences(text: string): string[] {
  return text.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
}

/** 검수 전 문장 중 검수 뒤에 그대로 남지 못한 문장의 글자 비율(다중집합 대조). 순수 함수. */
export function changeRate(before: string, after: string): number {
  const pool = new Map<string, number>();
  for (const s of sentences(after)) pool.set(s, (pool.get(s) ?? 0) + 1);
  let total = 0;
  let changed = 0;
  for (const s of sentences(before)) {
    total += s.length;
    const left = pool.get(s) ?? 0;
    if (left > 0) pool.set(s, left - 1);
    else changed += s.length;
  }
  return total === 0 ? 0 : changed / total;
}

export type ReviewDeps = { runCodex?: (options: RunHeadlessCodexOptions) => Promise<RunHeadlessCodexResult>; model?: string; binary?: string };

/** 검수 한 번. 던지지 않는다 - 실패하면 error를 담고 body는 검수 전 그대로다. */
export async function reviewManuscript(
  input: { title: string; body: string },
  deps: ReviewDeps = {}
): Promise<{ body: string; review: FactReview }> {
  const model = deps.model ?? writerTrialReviewModel();
  const run = deps.runCodex ?? runHeadlessCodex;
  const hedgeBefore = countHedges(input.body);
  const fail = (error: string, durationMs: number): { body: string; review: FactReview } => ({
    body: input.body,
    review: { model, durationMs, claims: [], wrongCount: 0, unsupportedCount: 0, fixedCount: 0, deletedCount: 0, hedgeBefore, hedgeAfter: hedgeBefore, changeRate: 0, warnings: ["검수 실패 - 검수 전 원고 그대로입니다"], error },
  });
  const result = await run({ prompt: buildFactReviewPrompt(input.title, input.body), outputSchema: OUTPUT_SCHEMA, search: true, timeoutMs: FACT_REVIEW_TIMEOUT_MS, model, binary: deps.binary ?? writerTrialReviewCodexBinary(), isolated: true });
  if (!result.ok) return fail(result.error, result.durationMs);
  const parsed = parseClaims(result.data);
  if (!parsed) return fail("검수 응답에서 주장표를 읽지 못했다", result.durationMs);
  // 근거 URL이 하나도 없으면 웹 검색이 안 된 검수다(2026-12-01 리허설: 검색 실패인데 34건을 전부 "근거 없음"으로 매겨
  // 위험 문장 23개를 지웠다 - 변경률 28%). 그런 판정은 반영하지 않고 검수 전 원고를 그대로 둔다.
  // 맞음·틀림 판정이 하나도 없어도 같다 - 검색이 됐다면 구체적 주장 중 몇 개는 확인된다.
  if (parsed.length > 0 && (!parsed.some((c) => c.evidenceUrls.length > 0) || !parsed.some((c) => c.verdict !== "unsupported"))) {
    return fail(`주장 ${parsed.length}건에 근거 URL이나 맞음·틀림 판정이 없다 - 웹 검색이 안 된 검수로 보고 반영하지 않았다`, result.durationMs);
  }

  const applied = applyClaims(input.body, parsed);
  const hedgeAfter = countHedges(applied.body);
  const rate = changeRate(input.body, applied.body);
  const warnings: string[] = [];
  if (hedgeAfter > hedgeBefore) warnings.push(`단서 문구가 검수 전 ${hedgeBefore}개에서 ${hedgeAfter}개로 늘었다`);
  if (rate > CHANGE_RATE_WARN) warnings.push(`검수 변경률 ${(rate * 100).toFixed(1)}%가 ${CHANGE_RATE_WARN * 100}%를 넘었다`);
  const notFound = applied.claims.filter((c) => c.applied === "not_found").length;
  if (notFound > 0) warnings.push(`고치려던 문장 ${notFound}개를 본문에서 찾지 못해 반영하지 못했다`);
  return {
    body: applied.body,
    review: {
      model,
      durationMs: result.durationMs,
      claims: applied.claims,
      wrongCount: applied.claims.filter((c) => c.verdict === "wrong").length,
      unsupportedCount: applied.claims.filter((c) => c.verdict === "unsupported").length,
      fixedCount: applied.claims.filter((c) => c.applied === "fixed").length,
      deletedCount: applied.claims.filter((c) => c.applied === "deleted").length,
      hedgeBefore,
      hedgeAfter,
      changeRate: rate,
      warnings,
    },
  };
}
