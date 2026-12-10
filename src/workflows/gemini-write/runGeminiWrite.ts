// 맥미니 운영 G2 집필(writer 3단계 §1-2). 블라인드에서 이긴 G2 그대로다:
//   buildG2SupplementPrompt(보강 검색) → buildTrialWritePrompt(+분량 한 줄) → Codex 사실 검수(실패하면 1회 재시도).
// 결과는 job.metadata.geminiWrite에 남기고, 성공·실패 모두 job-write를 깨운다(실패면 job-write가 Claude로 넘긴다).
//
// 늦은 결과는 버린다: 저장이 조건부 갱신이라(geminiWriteTransition.ts) 이미 닫혔거나(시한 초과로 Claude에 넘어감)
// claimId가 내 것이 아니면 지고, 쓰지도 job-write를 깨우지도 않는다.
// 던지지 않는다(폴러가 다음 주기를 계속 돈다).

import { GEMINI_WRITE_TARGET_CHARS, lengthWarning } from "../../config/entWriter.js";
import { agyExtraArgs, geminiPersonModel } from "../../config/geminiPerson.js";
import { writerTrialKindOf } from "../../config/writerTrial.js";
import { ArticleJobRepository } from "../../repositories/ArticleJobRepository.js";
import { runAgy } from "../../services/llm/runAgy.js";
import type { RunAgyResult } from "../../services/llm/runAgy.js";
import type { ArticleJobRow } from "../../types/database.js";
import { parseGeminiPersonOutput } from "../gemini-person/parseGeminiPersonOutput.js";
import { reviewManuscript } from "../writer-trial/factReview.js";
import type { ReviewDeps } from "../writer-trial/factReview.js";
import { loadTrialExamples } from "../writer-trial/writerTrialExamples.js";
import { buildG2SupplementPrompt, buildTrialWritePrompt } from "../writer-trial/writerTrialPrompts.js";
import type { FactReview } from "../writer-trial/writerTrialTypes.js";
import { transitionGeminiWrite } from "./geminiWriteTransition.js";
import type { CasUpdate } from "./geminiWriteTransition.js";
import { readGeminiWrite } from "./geminiWriteTypes.js";
import type { GeminiWrite, GeminiWriteFailure } from "./geminiWriteTypes.js";

const NOTES_LIMIT = 30_000;

export type GeminiWriteDeps = {
  findJob?: (jobId: string) => Promise<ArticleJobRow | null>;
  /** 결과 저장(조건부 갱신). 기본은 updated_at 낙관적 잠금(geminiWriteTransition.ts). */
  casUpdate?: CasUpdate;
  runAgyImpl?: typeof runAgy;
  review?: typeof reviewManuscript;
  reviewDeps?: ReviewDeps;
  loadExamples?: typeof loadTrialExamples;
  /** 끝나면(성공·실패) job-write를 깨운다. 기본은 맥 .env의 GITHUB_TOKEN으로 heavy-pipeline 큐에 올린다. */
  triggerWrite?: (jobId: string) => Promise<"queued" | "no_token">;
  /** 실패·토큰 없음 알림(트랙 봇). */
  notify?: (job: ArticleJobRow, text: string) => Promise<void>;
  now?: () => Date;
  model?: string;
  extraArgs?: string[];
  timeoutMs?: number;
};

export type GeminiWriteRunResult =
  | { status: "skipped"; reason: string }
  | { status: "done" | "failed"; geminiWrite: GeminiWrite; trigger: "queued" | "no_token" }
  | { status: "discarded"; reason: string };

/**
 * 검수 실패인가(설계 §1-2: 근거 URL 0건 또는 판정 0건). reviewManuscript는 호출 실패·주장표 깨짐·근거 URL 0건·맞음/틀림 0건을
 * review.error로 돌려준다. **주장이 하나도 없는 검수**는 거기서 성공으로 끝나므로(시험에서는 그대로 보였다) 운영에서는 여기서 실패로 본다.
 */
export function reviewFailureReason(review: FactReview): string | null {
  if (review.error) return review.error;
  if (review.claims.length === 0) return "검수 판정이 0건이다(주장을 하나도 뽑지 않았다)";
  return null;
}

function esc(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export async function runGeminiWrite(jobId: string, options: { claimId?: string } = {}, deps: GeminiWriteDeps = {}): Promise<GeminiWriteRunResult> {
  const now = deps.now ?? (() => new Date());
  const findJob = deps.findJob ?? ((id: string) => ArticleJobRepository.findById(id));
  const agy = deps.runAgyImpl ?? runAgy;
  const review = deps.review ?? reviewManuscript;
  const model = deps.model ?? geminiPersonModel();
  const base = { model, extraArgs: deps.extraArgs ?? agyExtraArgs(), timeoutMs: deps.timeoutMs };

  let job: ArticleJobRow | null;
  try {
    job = await findJob(jobId);
  } catch (error) {
    return { status: "skipped", reason: `job 조회 실패: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (!job) return { status: "skipped", reason: "job을 찾을 수 없다" };
  const request = readGeminiWrite(job.metadata);
  if (!request?.requestedAt) return { status: "skipped", reason: "geminiWrite 요청이 없다" };
  if (request.status || request.finishedAt) return { status: "skipped", reason: `이미 끝난 요청이다(status=${request.status ?? "?"})` };
  const kind = request.kind ?? writerTrialKindOf(job);
  if (!kind) return { status: "skipped", reason: `대상 카테고리가 아니다(category=${job.category ?? "없음"})` };
  const researchFile = (job.metadata as Record<string, unknown> | null)?.researchFileContent;
  if (typeof researchFile !== "string" || !researchFile.trim()) return { status: "skipped", reason: "researchFileContent 없음" };

  const topic = request.topic ?? job.keyword.trim();
  const targetChars = GEMINI_WRITE_TARGET_CHARS[kind];
  const t0 = Date.now();
  let calls = 0;
  let tokens: number | null = 0;
  const call = async (prompt: string): Promise<Extract<RunAgyResult, { ok: true }>> => {
    calls += 1;
    const r = await agy({ ...base, prompt });
    if (!r.ok) throw new Error(r.error);
    tokens = tokens != null && r.usage.totalTokens != null ? tokens + r.usage.totalTokens : null;
    return r;
  };

  let result: GeminiWrite;
  const fail = (failure: GeminiWriteFailure, error: string, extra: Partial<GeminiWrite> = {}): GeminiWrite => ({
    status: "failed",
    failure,
    error,
    finishedAt: now().toISOString(),
    durationMs: Date.now() - t0,
    model,
    agyCalls: calls,
    totalTokens: tokens,
    targetChars,
    ...extra,
  });

  const loaded = await (deps.loadExamples ?? loadTrialExamples)(kind, topic).catch(() => ({ examples: [], missing: ["전체"], excludedSamePerson: [] }));
  let written: { title: string; body: string; model: string; warning?: string } | null = null;
  try {
    const notesRaw = await call(buildG2SupplementPrompt(kind, topic, researchFile));
    const notes = notesRaw.text.length > NOTES_LIMIT ? `${notesRaw.text.slice(0, NOTES_LIMIT)}\n...(이하 생략)` : notesRaw.text;
    const out = await call(buildTrialWritePrompt({ kind, topic, researchNotes: notes, operationalResearch: researchFile, examples: loaded.examples, targetChars }));
    const parsed = parseGeminiPersonOutput(out.text);
    if (!parsed || !parsed.body.trim()) throw new Error("집필 결과를 제목/본문으로 가르지 못했다(빈 출력)");
    written = { title: parsed.title, body: parsed.body, model: out.model ?? model, ...(parsed.warning ? { warning: parsed.warning } : {}) };
  } catch (error) {
    result = fail("agy", error instanceof Error ? error.message : String(error));
  }

  if (written) {
    // 사실 검수 - 실패(호출 실패·근거 URL 0건·판정 0건)면 1회 재시도한다.
    let reviewed = await review({ title: written.title, body: written.body }, deps.reviewDeps);
    let reviewAttempts = 1;
    if (reviewFailureReason(reviewed.review)) {
      reviewAttempts = 2;
      reviewed = await review({ title: written.title, body: written.body }, deps.reviewDeps);
    }
    const exampleWarning =
      loaded.examples.length === 0 ? "발행본 예시 없이 썼다(예시 목록 env 미설정 또는 읽기 실패)" : loaded.missing.length > 0 ? `발행본 예시 ${loaded.missing.length}편을 읽지 못했다` : null;
    const warning = [written.warning, exampleWarning].filter(Boolean).join(" ") || undefined;
    const reviewError = reviewFailureReason(reviewed.review);
    if (reviewError) {
      result = fail("review", `사실 검수 2회 실패: ${reviewError}`, {
        title: written.title,
        rawBody: written.body,
        review: reviewed.review,
        reviewAttempts,
        model: written.model,
        ...(warning ? { warning } : {}),
      });
    } else {
      const charCount = reviewed.body.length;
      const lw = lengthWarning(charCount, targetChars);
      result = {
        status: "done",
        finishedAt: now().toISOString(),
        durationMs: Date.now() - t0,
        model: written.model,
        title: written.title,
        rawBody: written.body,
        body: reviewed.body,
        review: reviewed.review,
        reviewAttempts,
        agyCalls: calls,
        totalTokens: tokens,
        exampleCount: loaded.examples.length,
        targetChars,
        charCount,
        ...(lw ? { lengthWarning: lw } : {}),
        ...(warning ? { warning } : {}),
      };
    }
  }

  // 저장은 조건부 갱신이다 - 아직 닫히지 않았고 요청·claim이 그대로일 때만 쓴다. 그사이 시한 감시(맥·watchdog·
  // telegram-update·job-write 어느 쪽이든)가 timeout으로 닫았으면 이 결과는 지고 버려진다. 이긴 경우에만 job-write를 깨운다.
  let saved;
  try {
    saved = await transitionGeminiWrite(
      jobId,
      { requestedAt: request.requestedAt, ...(options.claimId ? { claimId: options.claimId } : {}) },
      (fresh) => ({ ...fresh, ...result! }),
      { findJob, casUpdate: deps.casUpdate }
    );
  } catch (error) {
    return { status: "discarded", reason: `저장 실패: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (!saved.won) {
    if (saved.reason === "closed") console.warn(`⚠️ [gemini-write] 늦은 결과를 버립니다(이미 status=${saved.current?.status ?? "없음"}): ${jobId}`);
    return { status: "discarded", reason: saved.reason === "closed" ? `이미 닫힌 요청(status=${saved.current?.status ?? "없음"})` : `저장 조건 불일치(${saved.reason})` };
  }
  const final: GeminiWrite = saved.geminiWrite;

  const trigger = await (deps.triggerWrite ?? defaultTriggerWrite)(jobId).catch((error: unknown) => {
    console.error(`❌ [gemini-write] job-write 발화 실패: ${error instanceof Error ? error.message : String(error)}`);
    return "no_token" as const;
  });
  if (final.status === "failed" || trigger === "no_token") {
    const lines = [
      final.status === "failed" ? "⚠️ <b>제미나이 집필 실패 - Claude로 넘깁니다</b>" : "✅ <b>제미나이 원고 완료</b>",
      `<b>${esc(job.keyword)}</b>`,
      ...(final.status === "failed" ? [esc(`사유(${final.failure}): ${final.error ?? ""}`.slice(0, 400))] : []),
      ...(trigger === "no_token"
        ? ["", "⚠️ job-write를 깨우지 못했습니다(맥미니 .env에 GITHUB_TOKEN 없음 또는 발화 실패). 75분 시한 감시가 이어받거나,", `<code>gh workflow run job-write.yml -f job_id=${jobId}</code>`]
        : []),
    ];
    await deps.notify?.(job, lines.join("\n")).catch(() => {});
  }
  return { status: final.status === "done" ? "done" : "failed", geminiWrite: final, trigger };
}

/** 맥에서 Claude 집필을 돌리지 않는다 - 토큰이 없으면 detached 실행으로 떨어지지 않고 no_token을 돌려준다. */
async function defaultTriggerWrite(jobId: string): Promise<"queued" | "no_token"> {
  if (!process.env.GITHUB_TOKEN) return "no_token";
  const { enqueueAndMaybeDispatch } = await import("../../services/github/pipelineQueue.js");
  await enqueueAndMaybeDispatch({ jobId, workflowFile: "job-write.yml" });
  return "queued";
}
