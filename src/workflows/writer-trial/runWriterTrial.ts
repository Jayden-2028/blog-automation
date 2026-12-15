// writer 2단계 시험 본체. 시험 job 하나에 대해 G1(제미나이 자체 조사)과 G2(운영 조사 파일 + 보강 검색)를 차례로 쓰고,
// 각각 맥미니 Codex로 사실 검수한 뒤 `job.metadata.writerTrial.variants`에 저장한다. 평가 전용 - 운영 원고·승인·발행은 건드리지 않는다.
//
// 던지지 않는다. 한 variant가 실패해도 다른 하나는 계속 돈다(실패율은 집계 대상이다). claim은 호출 전에 끝나 있다고 가정한다.
// 저장은 매 variant가 끝날 때마다 writerTrial 키 하나를 **다시 읽은 값에 병합**해 쓴다(같은 프로세스가 순차로 쓰므로 경합이 없다).

import { agyExtraArgs, geminiPersonModel } from "../../config/geminiPerson.js";
import { isWriterTrialEnabled, writerTrialKindOf } from "../../config/writerTrial.js";
import { ArticleJobRepository } from "../../repositories/ArticleJobRepository.js";
import { runAgy } from "../../services/llm/runAgy.js";
import type { RunAgyResult } from "../../services/llm/runAgy.js";
import type { ArticleJobRow } from "../../types/database.js";
import { parseGeminiPersonOutput } from "../gemini-person/parseGeminiPersonOutput.js";
import { reviewManuscript } from "./factReview.js";
import type { ReviewDeps } from "./factReview.js";
import { buildG1ResearchPrompt, buildG2SupplementPrompt, buildTrialWritePrompt } from "./writerTrialPrompts.js";
import { loadTrialExamples } from "./writerTrialExamples.js";
import { readWriterTrial, variantMetrics } from "./writerTrialTypes.js";
import type { TrialVariant, TrialVariantKey, WriterTrial } from "./writerTrialTypes.js";

const NOTES_LIMIT = 30_000;

export type WriterTrialDeps = {
  findJob?: (jobId: string) => Promise<ArticleJobRow | null>;
  mergeMetadata?: (jobId: string, patch: Record<string, unknown>) => Promise<unknown>;
  runAgyImpl?: typeof runAgy;
  review?: typeof reviewManuscript;
  reviewDeps?: ReviewDeps;
  loadExamples?: typeof loadTrialExamples;
  hasManifestEntry?: (jobId: string) => Promise<boolean>;
  dispatchRefresh?: () => Promise<"dispatched" | "no_token">;
  notify?: (job: ArticleJobRow, text: string, pageUrl: string | null) => Promise<void>;
  pageUrlFor?: (job: ArticleJobRow) => string | null;
  now?: () => Date;
  isEnabled?: () => boolean;
  model?: string;
  extraArgs?: string[];
  timeoutMs?: number;
};

export type WriterTrialResult =
  | { status: "skipped"; reason: string }
  | { status: "done"; trial: WriterTrial }
  | { status: "failed"; error: string; trial: WriterTrial };

export async function runWriterTrial(jobId: string, options: { force?: boolean } = {}, deps: WriterTrialDeps = {}): Promise<WriterTrialResult> {
  const now = deps.now ?? (() => new Date());
  const findJob = deps.findJob ?? ((id: string) => ArticleJobRepository.findById(id));
  const merge = deps.mergeMetadata ?? ((id: string, patch: Record<string, unknown>) => ArticleJobRepository.mergeMetadata(id, patch));
  const agy = deps.runAgyImpl ?? runAgy;
  const review = deps.review ?? reviewManuscript;
  const model = deps.model ?? geminiPersonModel();
  const base = { model, extraArgs: deps.extraArgs ?? agyExtraArgs(), timeoutMs: deps.timeoutMs };

  if (!(deps.isEnabled ?? (() => isWriterTrialEnabled()))()) return { status: "skipped", reason: "WRITER_TRIAL이 꺼져 있다" };
  let job: ArticleJobRow | null;
  try {
    job = await findJob(jobId);
  } catch (error) {
    return { status: "skipped", reason: `job 조회 실패: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (!job) return { status: "skipped", reason: "job을 찾을 수 없다" };
  const kind = writerTrialKindOf(job);
  if (!kind) return { status: "skipped", reason: `시험 대상이 아니다(category=${job.category ?? "없음"})` };
  const existing = readWriterTrial(job.metadata);
  if (!options.force && existing?.finishedAt) return { status: "skipped", reason: "이미 끝난 실행이 있다(다시 하려면 force)" };
  const researchFile = (job.metadata as Record<string, unknown> | null)?.researchFileContent;
  if (typeof researchFile !== "string" || !researchFile.trim()) return { status: "skipped", reason: "운영 조사가 아직 끝나지 않았다(researchFileContent 없음)" };

  const topic = existing?.topic ?? job.keyword.trim();
  let trial: WriterTrial = {
    ...(existing ?? { requestedAt: now().toISOString() }),
    requestedAt: existing?.requestedAt ?? now().toISOString(),
    kind,
    topic,
    startedAt: existing?.startedAt && !options.force ? existing.startedAt : now().toISOString(),
    variants: options.force ? {} : existing?.variants ?? {},
  };
  delete trial.finishedAt;
  delete trial.error;
  if (options.force) delete trial.pick;

  const save = async (next: WriterTrial): Promise<void> => {
    trial = next;
    await merge(jobId, { writerTrial: next });
  };

  const loaded = await (deps.loadExamples ?? loadTrialExamples)(kind, topic).catch(() => ({ examples: [], missing: ["전체"], excludedSamePerson: [] }));

  const runVariant = async (key: TrialVariantKey): Promise<TrialVariant> => {
    const startedAt = now();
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
    const fail = (error: string): TrialVariant => ({ status: "failed", startedAt: startedAt.toISOString(), finishedAt: now().toISOString(), durationMs: Date.now() - t0, error, model, agyCalls: calls });
    try {
      const notesRaw =
        key === "g1"
          ? await call(buildG1ResearchPrompt(kind, topic))
          : await call(buildG2SupplementPrompt(kind, topic, researchFile));
      const notes = notesRaw.text.length > NOTES_LIMIT ? `${notesRaw.text.slice(0, NOTES_LIMIT)}\n...(이하 생략)` : notesRaw.text;
      const written = await call(
        buildTrialWritePrompt({ kind, topic, researchNotes: notes, ...(key === "g2" ? { operationalResearch: researchFile } : {}), examples: loaded.examples })
      );
      const parsed = parseGeminiPersonOutput(written.text);
      if (!parsed) return fail("집필 결과를 제목/본문으로 가르지 못했다(빈 출력)");
      const reviewed = await review({ title: parsed.title, body: parsed.body }, deps.reviewDeps);
      const warnings = [
        parsed.warning,
        loaded.examples.length === 0 ? "발행본 예시 없이 썼다(예시 목록 env 미설정 또는 읽기 실패)" : loaded.missing.length > 0 ? `발행본 예시 ${loaded.missing.length}편을 읽지 못했다` : null,
      ].filter(Boolean);
      return {
        status: "done",
        startedAt: startedAt.toISOString(),
        finishedAt: now().toISOString(),
        durationMs: Date.now() - t0,
        model: written.model ?? model,
        title: parsed.title,
        rawBody: parsed.body,
        body: reviewed.body,
        review: reviewed.review,
        exampleCount: loaded.examples.length,
        agyCalls: calls,
        totalTokens: tokens,
        ...(warnings.length > 0 ? { warning: warnings.join(" ") } : {}),
      };
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error));
    }
  };

  try {
    await save(trial);
    for (const key of ["g1", "g2"] as const) {
      if (!options.force && trial.variants?.[key]?.status === "done") continue;
      const variant = await runVariant(key);
      // 저장 직전에 다시 읽어 병합한다(뷰어 선택 기록 등 다른 쓰기를 덮지 않는다).
      const fresh = readWriterTrial((await findJob(jobId))?.metadata) ?? trial;
      await save({ ...fresh, variants: { ...(fresh.variants ?? {}), [key]: variant }, metrics: { ...(fresh.metrics ?? {}), [key]: variantMetrics(variant) } });
    }
    const failedAll = Object.values(trial.variants ?? {}).every((v) => v?.status === "failed");
    const fresh = readWriterTrial((await findJob(jobId))?.metadata) ?? trial;
    await save({ ...fresh, finishedAt: now().toISOString(), ...(failedAll ? { error: "G1·G2 모두 실패" } : {}) });
    if (!failedAll) await afterDone(job, trial, deps);
    return failedAll ? { status: "failed", error: trial.error ?? "실패", trial } : { status: "done", trial };
  } catch (error) {
    const message = `예기치 못한 오류: ${error instanceof Error ? error.message : String(error)}`;
    try {
      await save({ ...trial, finishedAt: now().toISOString(), error: message });
    } catch {
      /* 기록 실패는 결과를 바꾸지 않는다 */
    }
    return { status: "failed", error: message, trial };
  }
}

function esc(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

async function afterDone(job: ArticleJobRow, trial: WriterTrial, deps: WriterTrialDeps): Promise<void> {
  try {
    const hasEntry = deps.hasManifestEntry ? await deps.hasManifestEntry(job.id) : false;
    if (!hasEntry) return; // 원고 준비 때 페이지를 그리며 덧입는다.
    const refresh = (await deps.dispatchRefresh?.()) ?? "no_token";
    const pageUrl = deps.pageUrlFor?.(job) ?? null;
    const done = Object.values(trial.variants ?? {}).filter((v) => v?.status === "done").length;
    const tail = refresh === "dispatched" ? "원고 페이지에서 원고 1·2·3을 읽고 발행할 것을 골라 주세요. (페이지 갱신 1~2분)" : "⚠️ 페이지 갱신을 요청하지 못했습니다(GITHUB_TOKEN 없음). 다음 배포 때 나타납니다.";
    await deps.notify?.(job, `🧪 <b>비교 원고 준비됨</b> (${done}/2편)\n<b>${esc(job.keyword)}</b>\n\n${tail}`, pageUrl);
  } catch (error) {
    console.warn(`⚠️ [writer-trial] 완료 뒤처리 실패(결과는 저장됨): ${error instanceof Error ? error.message : String(error)}`);
  }
}
