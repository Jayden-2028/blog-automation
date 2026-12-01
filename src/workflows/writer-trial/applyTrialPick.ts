// 뷰어 "선택 기록" 1건을 job.metadata.writerTrial.pick에 적는다(순수 로직 - DB·배포는 주입).
// 경로: 뷰어 버튼 -> Pages Function(/api/trial-pick, Access 검증) -> repository_dispatch(writer_trial_pick)
//       -> .github/workflows/writer-trial-pick.yml -> applyTrialPickCli.ts -> 이 함수.
// 원고 번호(1~3)를 라벨로 바꾸는 것은 여기서 한다(trialOrder) - 클라이언트는 번호만 안다.
// 기록은 한 번만 된다(이미 있으면 거절) - 라벨이 공개된 뒤 바꾸면 블라인드 평가가 오염된다.

import { VIABILITIES, isShowableVariant, readWriterTrial } from "./writerTrialTypes.js";
import type { TrialPaneKey, TrialPick, Viability, WriterTrial } from "./writerTrialTypes.js";
import { trialOrder } from "./writerTrialView.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type TrialPickRequest = { jobId: string; picked: number; viability: Record<string, string>; note: string };

export function parseTrialPickRequest(raw: unknown): TrialPickRequest {
  const value = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!value || typeof value !== "object") throw new Error("요청 형식이 아닙니다");
  const { jobId, picked, viability, note } = value as Record<string, unknown>;
  if (typeof jobId !== "string" || !UUID_RE.test(jobId)) throw new Error("jobId가 UUID가 아닙니다");
  if (!Number.isInteger(picked) || (picked as number) < 1 || (picked as number) > 3) throw new Error("원고 번호가 1~3이 아닙니다");
  if (!viability || typeof viability !== "object" || Array.isArray(viability)) throw new Error("viability가 객체가 아닙니다");
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(viability as Record<string, unknown>)) {
    if (!/^[1-3]$/.test(k) || typeof v !== "string" || !(VIABILITIES as readonly string[]).includes(v)) throw new Error(`viability 항목이 올바르지 않습니다: ${k}`);
    clean[k] = v;
  }
  const text = typeof note === "string" ? note.trim().slice(0, 500) : "";
  return { jobId, picked: picked as number, viability: clean, note: text };
}

export type ApplyTrialPickDeps = {
  loadTrial: (jobId: string) => Promise<WriterTrial | null>;
  mergeJobMetadata: (jobId: string, patch: Record<string, unknown>) => Promise<unknown>;
  publishPage: () => Promise<void>;
  now?: () => Date;
};

export type ApplyTrialPickOutcome = { status: "recorded"; pick: TrialPick } | { status: "failed"; reason: string };

export async function applyTrialPick(request: TrialPickRequest, deps: ApplyTrialPickDeps): Promise<ApplyTrialPickOutcome> {
  const trial = await deps.loadTrial(request.jobId);
  if (!trial) return { status: "failed", reason: "시험 대상 job이 아닙니다(writerTrial 없음)" };
  if (trial.pick) return { status: "failed", reason: "이미 선택이 기록돼 있습니다(한 번만 기록됩니다)" };
  const order = trialOrder(request.jobId);
  const keyOf = (n: number): TrialPaneKey => order[n - 1];
  const picked = keyOf(request.picked);
  const available = new Set<TrialPaneKey>(["current", ...(["g1", "g2"] as const).filter((k) => isShowableVariant(trial.variants?.[k]))]);
  if (!available.has(picked)) return { status: "failed", reason: "만들어지지 않은 원고는 고를 수 없습니다" };

  const viability: Partial<Record<TrialPaneKey, Viability>> = {};
  for (const [n, v] of Object.entries(request.viability)) {
    const key = keyOf(Number(n));
    if (available.has(key)) viability[key] = v as Viability;
  }
  if (!viability[picked]) return { status: "failed", reason: "고른 원고의 발행 가능성이 없습니다" };

  const pick: TrialPick = { pickedAt: (deps.now ?? (() => new Date()))().toISOString(), picked, viability, note: request.note };
  // 방금 읽은 writerTrial에 pick만 얹는다(키 하나 원자 병합).
  const fresh = readWriterTrial({ writerTrial: await deps.loadTrial(request.jobId) }) ?? trial;
  await deps.mergeJobMetadata(request.jobId, { writerTrial: { ...fresh, pick } });
  await deps.publishPage();
  return { status: "recorded", pick };
}
