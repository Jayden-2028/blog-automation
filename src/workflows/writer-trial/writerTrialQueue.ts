// writer 시험 대기열(job.metadata.writerTrial). 구조는 geminiShadowQueue와 같고 같은 pickDue를 재사용한다.
// 본문·조사 파일을 받지 않는다 - 스칼라 조각만 조회한다(egress). 운영 조사가 **끝난 job만** 집는다
// (metadata.researchFileContent가 있는 행만 서버에서 거른다 - 값은 받지 않고 not null 필터만 건다).

import { randomUUID } from "node:crypto";

import { ArticleJobRepository } from "../../repositories/ArticleJobRepository.js";
import { supabase } from "../../services/supabase/client.js";
import { pickDue } from "../gemini-person/geminiShadowQueue.js";
import type { PendingRow } from "../gemini-person/geminiShadowQueue.js";
import { readWriterTrial } from "./writerTrialTypes.js";
import type { WriterTrial } from "./writerTrialTypes.js";

/** 한 번에 도는 시간이 agy 4회 + Codex 2회라 길다. 이보다 오래 안 끝난 진행 표식만 잔재로 본다. */
export const TRIAL_STALE_START_MS = 90 * 60 * 1000;

export async function loadTrialRows(limit = 100): Promise<PendingRow[]> {
  const query = supabase.from("article_jobs") as unknown as {
    select: (columns: string) => {
      not: (column: string, op: string, value: null) => {
        not: (column: string, op: string, value: null) => {
          order: (column: string, o: { ascending: boolean }) => { limit: (n: number) => Promise<{ data: unknown; error: Error | null }> };
        };
      };
    };
  };
  const { data, error } = await query
    .select(
      "id, requestedAt:metadata->writerTrial->>requestedAt, startedAt:metadata->writerTrial->>startedAt, finishedAt:metadata->writerTrial->>finishedAt, attempts:metadata->writerTrial->>attempts"
    )
    .not("metadata->writerTrial->>requestedAt", "is", null)
    .not("metadata->>researchFileContent", "is", null)
    .order("selected_at", { ascending: false })
    .limit(limit);
  if (error) throw error;
  const rows: PendingRow[] = [];
  for (const row of (data ?? []) as unknown as Record<string, string | null>[]) {
    if (!row.requestedAt) continue;
    rows.push({
      id: String(row.id),
      shadow: {
        requestedAt: row.requestedAt,
        ...(row.startedAt ? { startedAt: row.startedAt } : {}),
        ...(row.finishedAt ? { finishedAt: row.finishedAt } : {}),
        ...(row.attempts ? { attempts: Number(row.attempts) } : {}),
      },
    });
  }
  return rows;
}

/** 이번 주기의 할 일. 진행 표식 판정만 시험용 시한(90분)으로 다시 계산한다. */
export function pickDueTrial(rows: readonly PendingRow[], now: Date) {
  // 진행 중인 표식은 pickDue의 40분 시한이 아니라 90분 시한으로 본다: 40분 넘은 것도 아직 진행 중으로 취급하도록 시작 시각을 그만큼 늦춰 보낸다.
  const shifted = rows.map((r) =>
    r.shadow.startedAt && !r.shadow.finishedAt
      ? { ...r, shadow: { ...r.shadow, startedAt: new Date(Date.parse(r.shadow.startedAt) + (TRIAL_STALE_START_MS - 40 * 60 * 1000)).toISOString() } }
      : r
  );
  return pickDue(shifted, now);
}

export type TrialQueueDeps = {
  findJob?: (jobId: string) => Promise<{ metadata: Record<string, unknown> } | null>;
  mergeMetadata?: (jobId: string, patch: Record<string, unknown>) => Promise<unknown>;
  now?: () => Date;
  newClaimId?: () => string;
};

function defaults(deps: TrialQueueDeps) {
  return {
    findJob: deps.findJob ?? ((id: string) => ArticleJobRepository.findById(id)),
    merge: deps.mergeMetadata ?? ((id: string, patch: Record<string, unknown>) => ArticleJobRepository.mergeMetadata(id, patch)),
    now: deps.now ?? (() => new Date()),
  };
}

export async function claimWriterTrial(jobId: string, deps: TrialQueueDeps = {}): Promise<boolean> {
  const { findJob, merge, now } = defaults(deps);
  const current = readWriterTrial((await findJob(jobId))?.metadata);
  if (!current || current.finishedAt) return false;
  const claimId = (deps.newClaimId ?? randomUUID)();
  const next: WriterTrial = {
    ...current,
    startedAt: now().toISOString(),
    claimId,
    attempts: (current.attempts ?? (current.startedAt ? 1 : 0)) + 1,
  };
  await merge(jobId, { writerTrial: next });
  return readWriterTrial((await findJob(jobId))?.metadata)?.claimId === claimId;
}

export async function closeExhaustedTrial(jobId: string, deps: TrialQueueDeps = {}): Promise<void> {
  const { findJob, merge, now } = defaults(deps);
  const current = readWriterTrial((await findJob(jobId))?.metadata);
  if (!current || current.finishedAt) return;
  await merge(jobId, {
    writerTrial: { ...current, finishedAt: now().toISOString(), error: "맥미니 폴러가 두 번 집었지만 끝내지 못했다(90분 초과). 수동 재실행: npm run job:gemini-person-poll -- <jobId> --trial --force" },
  });
}
