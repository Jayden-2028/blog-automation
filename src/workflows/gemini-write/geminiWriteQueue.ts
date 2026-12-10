// 운영 G2 집필 대기열(job.metadata.geminiWrite)과 75분 시한 감시(writer 3단계 §1-2·§1-3).
//
// 대기열: 요청(requestedAt)이 있고 status가 없는 행. 본문·조사 파일을 받지 않는다 - 스칼라 조각만 조회한다(egress).
//   집는 것은 아직 아무도 집지 않은(startedAt 없음) 가장 오래된 1건이다. 집다 죽은 잔재를 다시 집지 않는다 -
//   75분 시한 감시가 Claude로 넘기므로 다시 쓸 시간이 없다.
// 시한 감시: requestedAt에서 75분이 지나도 끝나지 않은 행을 status=timeout으로 닫고 job-write를 깨운다
//   (job-write가 Claude로 쓴다). 늦게 끝난 맥 결과는 runGeminiWrite가 저장 직전 재조회로 버린다.
//   **job-write를 깨울 수 없는 곳(토큰 없음)에서는 닫지도 않는다** - 닫고 못 깨우면 job이 timeout 상태로 멈춘다.

import { randomUUID } from "node:crypto";

import { GEMINI_WRITE_DEADLINE_MS } from "../../config/entWriter.js";
import { ArticleJobRepository } from "../../repositories/ArticleJobRepository.js";
import { supabase } from "../../services/supabase/client.js";
import { isGeminiWriteExpired, isGeminiWritePending, readGeminiWrite } from "./geminiWriteTypes.js";
import type { GeminiWrite } from "./geminiWriteTypes.js";

export type GeminiWriteRow = { id: string; requestedAt: string; startedAt?: string };

export async function loadGeminiWriteRows(limit = 50): Promise<GeminiWriteRow[]> {
  // 별칭이 든 select 문자열은 supabase 타입 추론이 너무 깊어져(TS2589) 결과 타입을 직접 단언한다(geminiShadowQueue와 같다).
  const query = supabase.from("article_jobs") as unknown as {
    select: (columns: string) => {
      not: (column: string, op: string, value: null) => {
        is: (column: string, value: null) => {
          order: (column: string, o: { ascending: boolean }) => { limit: (n: number) => Promise<{ data: unknown; error: Error | null }> };
        };
      };
    };
  };
  const { data, error } = await query
    .select("id, requestedAt:metadata->geminiWrite->>requestedAt, startedAt:metadata->geminiWrite->>startedAt")
    .not("metadata->geminiWrite->>requestedAt", "is", null)
    .is("metadata->geminiWrite->>status", null)
    .order("selected_at", { ascending: false })
    .limit(limit);
  if (error) throw error;
  const rows: GeminiWriteRow[] = [];
  for (const row of (data ?? []) as unknown as Record<string, string | null>[]) {
    if (!row.requestedAt) continue;
    rows.push({ id: String(row.id), requestedAt: row.requestedAt, ...(row.startedAt ? { startedAt: row.startedAt } : {}) });
  }
  return rows;
}

/** 이번 주기에 집을 1건(가장 오래된, 아무도 집지 않은, 시한 전). 순수 함수. */
export function pickDueGeminiWrite(rows: readonly GeminiWriteRow[], now: Date, deadlineMs = GEMINI_WRITE_DEADLINE_MS): string | null {
  const sorted = [...rows].sort((a, b) => a.requestedAt.localeCompare(b.requestedAt));
  for (const row of sorted) {
    if (row.startedAt) continue;
    if (isGeminiWriteExpired({ requestedAt: row.requestedAt }, now, deadlineMs)) continue; // 시한 감시 몫
    return row.id;
  }
  return null;
}

export type GeminiWriteQueueDeps = {
  findJob?: (jobId: string) => Promise<{ metadata: Record<string, unknown> } | null>;
  mergeMetadata?: (jobId: string, patch: Record<string, unknown>) => Promise<unknown>;
  now?: () => Date;
  newClaimId?: () => string;
};

function defaults(deps: GeminiWriteQueueDeps) {
  return {
    findJob: deps.findJob ?? ((id: string) => ArticleJobRepository.findById(id)),
    merge: deps.mergeMetadata ?? ((id: string, patch: Record<string, unknown>) => ArticleJobRepository.mergeMetadata(id, patch)),
    now: deps.now ?? (() => new Date()),
  };
}

/** 집는다. 병합 뒤 다시 읽어 내 claimId가 아니면 null. 성공하면 claimId. */
export async function claimGeminiWrite(jobId: string, deps: GeminiWriteQueueDeps = {}): Promise<string | null> {
  const { findJob, merge, now } = defaults(deps);
  const current = readGeminiWrite((await findJob(jobId))?.metadata);
  if (!isGeminiWritePending(current) || current?.startedAt) return null;
  const claimId = (deps.newClaimId ?? randomUUID)();
  await merge(jobId, { geminiWrite: { ...current, startedAt: now().toISOString(), claimId } satisfies GeminiWrite });
  return readGeminiWrite((await findJob(jobId))?.metadata)?.claimId === claimId ? claimId : null;
}

export type ExpireDeps = GeminiWriteQueueDeps & {
  loadRows?: () => Promise<GeminiWriteRow[]>;
  /** job-write를 깨운다. 깨울 수 없는 곳이면 false를 돌려주는 canTrigger로 미리 막는다. */
  triggerWrite?: (jobId: string) => Promise<void>;
  canTrigger?: () => boolean;
  deadlineMs?: number;
};

export type ExpireResult = { expired: string[]; skipped: "no_token" | null; errors: string[] };

/**
 * 시한 감시 한 바퀴. 던지지 않는다(붙어 있는 본 작업 - 폴러·watchdog - 을 흔들지 않는다).
 * 기본 triggerWrite는 heavy-pipeline 큐(job-write.yml)이고 GITHUB_TOKEN이 있어야 한다.
 */
export async function expireGeminiWrites(deps: ExpireDeps = {}): Promise<ExpireResult> {
  const { findJob, merge, now } = defaults(deps);
  const deadlineMs = deps.deadlineMs ?? GEMINI_WRITE_DEADLINE_MS;
  const canTrigger = deps.canTrigger ?? (() => Boolean(process.env.GITHUB_TOKEN && process.env.GITHUB_REPOSITORY));
  const result: ExpireResult = { expired: [], skipped: null, errors: [] };
  try {
    const rows = await (deps.loadRows ?? (() => loadGeminiWriteRows()))();
    const due = rows.filter((r) => isGeminiWriteExpired({ requestedAt: r.requestedAt }, now(), deadlineMs));
    if (due.length === 0) return result;
    if (!canTrigger()) {
      result.skipped = "no_token";
      return result;
    }
    const trigger =
      deps.triggerWrite ??
      (async (id: string) => {
        const { enqueueAndMaybeDispatch } = await import("../../services/github/pipelineQueue.js");
        await enqueueAndMaybeDispatch({ jobId: id, workflowFile: "job-write.yml" });
      });
    for (const row of due) {
      try {
        // 다시 읽어 아직 대기 중일 때만 닫는다(그사이 맥이 끝냈으면 맥이 이미 job-write를 깨웠다).
        const current = readGeminiWrite((await findJob(row.id))?.metadata);
        if (!current || !isGeminiWritePending(current) || !isGeminiWriteExpired(current, now(), deadlineMs)) continue;
        await merge(row.id, {
          geminiWrite: {
            ...current,
            status: "timeout",
            finishedAt: now().toISOString(),
            error: `요청 뒤 ${Math.round(deadlineMs / 60000)}분 안에 맥미니 결과가 없어 Claude 집필로 넘겼다${current.startedAt ? "(집필 중이었음)" : "(맥이 집지 않음)"}`,
          } satisfies GeminiWrite,
        });
        await trigger(row.id);
        result.expired.push(row.id);
        console.warn(`⏰ [gemini-write] 시한 초과 - Claude 집필로 넘깁니다: ${row.id}`);
      } catch (error) {
        result.errors.push(`${row.id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  } catch (error) {
    result.errors.push(error instanceof Error ? error.message : String(error));
  }
  for (const e of result.errors) console.error(`❌ [gemini-write] 시한 감시 오류: ${e}`);
  return result;
}
