// geminiWrite 상태 전이는 **조건부 갱신(compare-and-swap) 한 곳**으로만 한다(writer 3단계, 팀장 보강 2).
//
// 같은 요청을 여러 곳이 동시에 닫을 수 있다 - 맥 폴러의 결과 저장(done/failed), 맥 폴러·watchdog·telegram-update의
// 시한 감시(timeout), job-write 자신(시한 넘긴 대기를 timeout으로 닫고 Claude로 쓴다). 누가 이기든 **이긴 쪽 하나만**
// job-write를 깨운다(큐 등록 1회). 읽고-확인하고-쓰는 사이에 다른 쪽이 끼면 둘 다 "내가 닫았다"고 믿고 두 번 깨운다.
//
// 방법(새 migration 없이): 읽은 행의 updated_at을 조건으로 metadata를 통째로 쓴다(낙관적 잠금).
//   UPDATE article_jobs SET metadata=…, updated_at=…
//    WHERE id=… AND updated_at=<읽은 값> AND metadata->geminiWrite->>status IS NULL AND …->>requestedAt=<요청 시각>
// 한 행이 바뀌었으면 이긴 것이다. 0행이면 그사이 누가 행을 건드렸다 - 다시 읽고 판정부터 다시 한다.
// metadata 병합(merge_article_job_metadata)·상태 갱신은 모두 updated_at을 바꾸므로 그사이의 다른 키 쓰기를 덮지 않는다.
// (updated_at을 바꾸지 않는 쓰기는 tistory:inventory 하나뿐이고 엔터·인물 job은 건드리지 않는다.)

import { ArticleJobRepository } from "../../repositories/ArticleJobRepository.js";
import { supabase } from "../../services/supabase/client.js";
import { readGeminiWrite } from "./geminiWriteTypes.js";
import type { GeminiWrite } from "./geminiWriteTypes.js";

export type JobSnapshot = { metadata: Record<string, unknown> | null; updated_at: string };

/** updated_at·status 없음·requestedAt이 그대로일 때만 metadata를 바꾼다. 바뀌었으면 true. */
export type CasUpdate = (jobId: string, expected: { updatedAt: string; requestedAt: string }, nextMetadata: Record<string, unknown>) => Promise<boolean>;

export type TransitionDeps = {
  findJob?: (jobId: string) => Promise<JobSnapshot | null>;
  casUpdate?: CasUpdate;
  attempts?: number;
};

export type TransitionGuard = {
  /** 이 요청에 대한 전이만 한다(새 요청이 덮었으면 진다). */
  requestedAt: string;
  /** 주면 claimId도 같아야 한다(다른 폴러가 집은 요청이면 진다). */
  claimId?: string;
  /** 추가 조건(예: 시한이 지났다, 아직 아무도 안 집었다). */
  allow?: (current: GeminiWrite) => boolean;
};

export type TransitionResult =
  | { won: true; geminiWrite: GeminiWrite }
  | { won: false; reason: "missing" | "closed" | "changed" | "not_allowed" | "contended"; current: GeminiWrite | null };

export const defaultCasUpdate: CasUpdate = async (jobId, expected, nextMetadata) => {
  let stamp = new Date().toISOString();
  if (Date.parse(stamp) === Date.parse(expected.updatedAt)) stamp = new Date(Date.parse(stamp) + 1).toISOString();
  // JSON 경로 필터가 든 체인은 supabase 타입 추론이 너무 깊어진다(TS2589) - 결과 타입만 단언한다.
  const query = supabase.from("article_jobs") as unknown as {
    update: (v: Record<string, unknown>) => {
      eq: (c: string, v: string) => {
        eq: (c: string, v: string) => {
          is: (c: string, v: null) => { eq: (c: string, v: string) => { select: (c: string) => Promise<{ data: unknown[] | null; error: Error | null }> } };
        };
      };
    };
  };
  const { data, error } = await query
    .update({ metadata: nextMetadata, updated_at: stamp })
    .eq("id", jobId)
    .eq("updated_at", expected.updatedAt)
    .is("metadata->geminiWrite->>status", null)
    .eq("metadata->geminiWrite->>requestedAt", expected.requestedAt)
    .select("id");
  if (error) throw error;
  return (data ?? []).length === 1;
};

/**
 * 조건이 맞으면 geminiWrite를 next(current)로 바꾼다. 이긴 쪽만 won=true다 - 깨우기(job-write)는 won일 때만 한다.
 * 이미 닫혔거나(status/finishedAt) 요청·claim이 바뀌었으면 바로 진다. 행이 그사이 바뀌었으면 다시 읽어 attempts번까지.
 */
export async function transitionGeminiWrite(
  jobId: string,
  guard: TransitionGuard,
  next: (current: GeminiWrite) => GeminiWrite,
  deps: TransitionDeps = {}
): Promise<TransitionResult> {
  const findJob = deps.findJob ?? ((id: string) => ArticleJobRepository.findById(id) as Promise<JobSnapshot | null>);
  const cas = deps.casUpdate ?? defaultCasUpdate;
  const attempts = Math.max(1, deps.attempts ?? 5);
  let current: GeminiWrite | null = null;
  for (let i = 0; i < attempts; i += 1) {
    const row = await findJob(jobId);
    current = readGeminiWrite(row?.metadata);
    if (!row || !current?.requestedAt) return { won: false, reason: "missing", current };
    if (current.status || current.finishedAt) return { won: false, reason: "closed", current };
    if (current.requestedAt !== guard.requestedAt || (guard.claimId !== undefined && current.claimId !== guard.claimId)) {
      return { won: false, reason: "changed", current };
    }
    if (guard.allow && !guard.allow(current)) return { won: false, reason: "not_allowed", current };
    const geminiWrite = next(current);
    const ok = await cas(jobId, { updatedAt: row.updated_at, requestedAt: guard.requestedAt }, { ...(row.metadata ?? {}), geminiWrite });
    if (ok) return { won: true, geminiWrite };
  }
  return { won: false, reason: "contended", current };
}
