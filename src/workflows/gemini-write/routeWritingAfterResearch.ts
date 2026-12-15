// 조사가 끝난 job을 누가 쓸지 가른다(writer 3단계 §1-1). 조사 → 집필 발화 지점 두 곳(runResearchStageCli,
// 맥미니 Codex 조사 폴러 researchPollJob)이 triggerWritingForJob 대신 이 함수를 부른다.
//
//   ENT_WRITER=gemini(또는 job의 geminiWrite.force) + 대상 job(writerTrialKindOf) + disabled 아님
//     -> job-write를 큐에 올리지 않고 metadata.geminiWrite = {requestedAt, kind, topic}, status=writing.
//        맥 폴러가 G2로 쓰고 끝나면 job-write를 깨운다. 75분 안에 안 끝나면 시한 감시가 Claude로 넘긴다.
//   그 밖 -> 지금처럼 triggerWritingForJob(job-write, Claude 집필).
//
// 인물 blocked 게이트(runWritingStage와 같은 판정)를 여기서도 먼저 건다 - 막힐 글을 맥으로 보내지 않는다.
// 막히면 job-write로 보내 기존 실패 알림(자료 부족 + 자료조사 다시 하기/반려)이 그대로 나가게 한다.
// 이 함수는 판정·기록이 실패해도 던지지 않고 job-write로 떨어진다 - 조사 끝난 job을 잃지 않는다.

import { entWriterMode } from "../../config/entWriter.js";
import type { EntWriterMode } from "../../config/entWriter.js";
import { writerTrialKindOf } from "../../config/writerTrial.js";
import { ArticleJobRepository } from "../../repositories/ArticleJobRepository.js";
import type { ArticleJobRow, ArticleJobStatus } from "../../types/database.js";
import { triggerWritingForJob } from "../research/triggerWriting.js";
import { personBlockedWriteError } from "../writing/personWriteGate.js";
import { readGeminiWrite } from "./geminiWriteTypes.js";
import type { GeminiWrite } from "./geminiWriteTypes.js";

export type RouteWritingResult = { route: "gemini" } | { route: "claude"; reason: string };

export type RouteWritingDeps = {
  mode?: () => EntWriterMode;
  findJob?: (jobId: string) => Promise<ArticleJobRow | null>;
  mergeMetadata?: (jobId: string, patch: Record<string, unknown>) => Promise<unknown>;
  updateStatus?: (jobId: string, status: ArticleJobStatus) => Promise<unknown>;
  triggerWriting?: (jobId: string) => Promise<void>;
  now?: () => Date;
};

/** G2로 보낼지 판정만 한다(순수). null이면 G2, 문자열이면 Claude로 가는 사유. */
export function geminiWriteIneligibility(job: ArticleJobRow, mode: EntWriterMode): string | null {
  const gw = readGeminiWrite(job.metadata);
  if (gw?.disabled) return "geminiWrite.disabled";
  if (mode !== "gemini" && !gw?.force) return "switch_off";
  if (!writerTrialKindOf(job)) return "not_target";
  const research = (job.metadata as Record<string, unknown> | null)?.researchFileContent;
  if (typeof research !== "string" || !research.trim()) return "no_research_file";
  if (personBlockedWriteError(job.category, research)) return "person_blocked";
  return null;
}

export async function routeWritingAfterResearch(jobId: string, deps: RouteWritingDeps = {}): Promise<RouteWritingResult> {
  const trigger = deps.triggerWriting ?? triggerWritingForJob;
  let reason = "error";
  try {
    const job = await (deps.findJob ?? ((id: string) => ArticleJobRepository.findById(id)))(jobId);
    if (!job) reason = "job_not_found";
    else {
      const blocked = geminiWriteIneligibility(job, (deps.mode ?? (() => entWriterMode()))());
      if (blocked === null) {
        const prev = readGeminiWrite(job.metadata);
        // 다시 조사한 job(자료조사 다시 하기)이면 지난 결과를 덮는다 - 새 조사 파일로 새로 쓴다. 강제 플래그는 남긴다.
        const next: GeminiWrite = {
          ...(prev?.force ? { force: true } : {}),
          requestedAt: (deps.now ?? (() => new Date()))().toISOString(),
          kind: writerTrialKindOf(job) ?? undefined,
          topic: job.keyword.trim(),
        };
        await (deps.mergeMetadata ?? ((id: string, patch: Record<string, unknown>) => ArticleJobRepository.mergeMetadata(id, patch)))(jobId, { geminiWrite: next });
        await (deps.updateStatus ?? ((id: string, s: ArticleJobStatus) => ArticleJobRepository.updateStatus(id, s)))(jobId, "writing");
        console.log(`▶ [gemini-write] 맥미니 G2 집필 대기열에 올렸습니다: ${jobId}${prev?.force ? " (리허설 강제 플래그)" : ""}`);
        return { route: "gemini" };
      }
      reason = blocked;
    }
  } catch (error) {
    reason = `error: ${error instanceof Error ? error.message : String(error)}`;
    console.warn(`⚠️ [gemini-write] 분기 판정 실패 - Claude 집필로 보냅니다: ${reason}`);
  }
  await trigger(jobId);
  return { route: "claude", reason };
}
