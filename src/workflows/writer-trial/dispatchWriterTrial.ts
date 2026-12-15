// 시험 대상 job에 `job.metadata.writerTrial.requestedAt` **표식만** 남긴다(dispatchGeminiPersonShadow와 같은 구조).
// 호출 지점은 dispatchResearch 한 곳이다. 이 함수는 던지지 않는다 - 기존 조사 발화를 흔들지 않는다.
//
// 규칙: WRITER_TRIAL이 켜져 있을 때만 / 대상 카테고리(writerTrialKindOf) / status=selected / 재조사(forceFreshResearch) 아님 / 멱등.

import { entWriterMode } from "../../config/entWriter.js";
import type { EntWriterMode } from "../../config/entWriter.js";
import { isWriterTrialEnabled, writerTrialKindOf } from "../../config/writerTrial.js";
import { ArticleJobRepository } from "../../repositories/ArticleJobRepository.js";
import type { ArticleJobRow } from "../../types/database.js";
import { readWriterTrial } from "./writerTrialTypes.js";

export type DispatchWriterTrialResult = { dispatched: true } | { dispatched: false; reason: string };

export type DispatchWriterTrialDeps = {
  isEnabled?: () => boolean;
  /** writer 3단계: ENT_WRITER=gemini면 시험을 건너뛴다(운영 G2와 시험이 함께 켜져 agy 작업이 두 배가 되는 것을 막는다). */
  entWriter?: () => EntWriterMode;
  findJob?: (jobId: string) => Promise<ArticleJobRow | null>;
  mergeMetadata?: (jobId: string, patch: Record<string, unknown>) => Promise<unknown>;
  now?: () => Date;
};

export async function dispatchWriterTrial(jobId: string, deps: DispatchWriterTrialDeps = {}): Promise<DispatchWriterTrialResult> {
  try {
    if (!(deps.isEnabled ?? (() => isWriterTrialEnabled()))()) return { dispatched: false, reason: "switch_off" };
    if ((deps.entWriter ?? (() => entWriterMode()))() === "gemini") return { dispatched: false, reason: "ent_writer_gemini" };
    const findJob = deps.findJob ?? ((id: string) => ArticleJobRepository.findById(id));
    const merge = deps.mergeMetadata ?? ((id: string, patch: Record<string, unknown>) => ArticleJobRepository.mergeMetadata(id, patch));

    const job = await findJob(jobId);
    if (!job) return { dispatched: false, reason: "job_not_found" };
    const kind = writerTrialKindOf(job);
    if (!kind) return { dispatched: false, reason: "not_target" };
    if (job.status !== "selected") return { dispatched: false, reason: `status_${job.status}` };
    if ((job.metadata as Record<string, unknown> | null)?.forceFreshResearch) return { dispatched: false, reason: "re_research" };
    if (readWriterTrial(job.metadata)) return { dispatched: false, reason: "already_requested" };

    const topic = job.keyword.trim();
    await merge(jobId, { writerTrial: { requestedAt: (deps.now ?? (() => new Date()))().toISOString(), kind, topic } });
    return { dispatched: true };
  } catch (error) {
    console.warn(`⚠️ [writer-trial] 표식 실패(기존 흐름은 영향 없음): ${error instanceof Error ? error.message : String(error)}`);
    return { dispatched: false, reason: "error" };
  }
}
