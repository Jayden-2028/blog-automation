// runWritingStage의 G2 시도 한 덩어리(writer 3단계 §1-4). DB·파일을 건드리지 않아 테스트할 수 있다.
// 결과가 draftText면 G2 모드로 저장하고, null이면 Claude 집필로 간다(writerSource가 사유를 담는다).

import { buildG2Draft } from "./buildG2Draft.js";
import type { G2Meta, G2Source, RunMeta } from "./buildG2Draft.js";
import type { WriterPlan } from "./decideWriterPlan.js";
import type { WriterSource } from "./geminiWriteTypes.js";

export type G2Attempt = { writerSource: WriterSource; draft: { text: string; model: string; meta: G2Meta; attempts: number } | null; error?: string };

export async function attemptG2Draft(
  plan: Exclude<WriterPlan, { mode: "wait" }>,
  input: { keyword: string; category: string | null; sources: readonly G2Source[]; verdict: string | null; runMeta?: RunMeta; imagesSpec?: string }
): Promise<G2Attempt> {
  if (plan.mode !== "g2") return { writerSource: plan.source, draft: null };
  const gw = plan.geminiWrite;
  const built = await buildG2Draft({
    keyword: input.keyword,
    category: input.category,
    title: gw.title || input.keyword,
    body: gw.body,
    sources: input.sources,
    verdict: input.verdict,
    runMeta: input.runMeta,
    imagesSpec: input.imagesSpec,
  });
  if (!built.ok) return { writerSource: "claude-fallback:meta", draft: null, error: built.error };
  return { writerSource: "gemini-g2", draft: { text: built.draftText, model: gw.model ?? "gemini", meta: built.meta, attempts: built.attempts } };
}
