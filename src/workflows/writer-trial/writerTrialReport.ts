// writer 2단계 시험 집계(설계 §5). 선택률, 발행 가능성, 검수 전후 틀린 주장 수, 실패율, 실행 시간.
// 순수 함수 - 입력은 metadata.writerTrial에서 본문을 뺀 요약(metrics·pick·kind·error)이다.

import type { TrialPaneKey, TrialPick, TrialVariantKey, VariantMetrics, Viability } from "./writerTrialTypes.js";

export type TrialReportRow = {
  jobId: string;
  kind: string;
  finishedAt: string | null;
  error: string | null;
  metrics: Partial<Record<TrialVariantKey, VariantMetrics>>;
  pick: Pick<TrialPick, "picked" | "viability"> | null;
};

export type TrialReport = {
  jobs: number;
  finished: number;
  picked: number;
  selectionRate: Record<TrialPaneKey, number>;
  geminiSelectionRate: number;
  viability: Record<TrialPaneKey, Record<Viability, number>>;
  perVariant: Record<TrialVariantKey, { done: number; failed: number; failureRate: number; avgWrongBefore: number; avgWrongAfter: number; avgDurationMin: number; maxDurationMin: number; reviewFailed: number; hedgeIncreased: number; changeOver15: number }>;
  /** §5 첫 줄 판정 재료: 제미나이 선택률 ≥ 70% 이고 검수 뒤 편당 틀린 주장 ≤ 0.5. */
  convertSignal: boolean;
};

const PANES: TrialPaneKey[] = ["current", "g1", "g2"];
const VIAS: Viability[] = ["as_is", "minor", "major", "unusable"];
const rate = (n: number, d: number): number => (d === 0 ? 0 : Math.round((n / d) * 1000) / 1000);
const avg = (xs: number[]): number => (xs.length === 0 ? 0 : Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 100) / 100);

export function aggregateTrials(rows: readonly TrialReportRow[]): TrialReport {
  const finished = rows.filter((r) => r.finishedAt);
  const picked = finished.filter((r) => r.pick);
  const selection = Object.fromEntries(PANES.map((p) => [p, rate(picked.filter((r) => r.pick?.picked === p).length, picked.length)])) as Record<TrialPaneKey, number>;
  const viability = Object.fromEntries(
    PANES.map((p) => [p, Object.fromEntries(VIAS.map((v) => [v, picked.filter((r) => r.pick?.viability[p] === v).length]))])
  ) as TrialReport["viability"];

  const perVariant = {} as TrialReport["perVariant"];
  for (const key of ["g1", "g2"] as const) {
    const ms = finished.map((r) => r.metrics[key]).filter((m): m is VariantMetrics => Boolean(m));
    const done = ms.filter((m) => m.status === "done");
    perVariant[key] = {
      done: done.length,
      failed: ms.length - done.length,
      failureRate: rate(ms.length - done.length, ms.length),
      avgWrongBefore: avg(done.map((m) => m.wrongBefore)),
      avgWrongAfter: avg(done.map((m) => m.wrongAfter)),
      avgDurationMin: avg(ms.map((m) => m.durationMs / 60000)),
      maxDurationMin: Math.round(Math.max(0, ...ms.map((m) => m.durationMs / 60000)) * 10) / 10,
      reviewFailed: done.filter((m) => m.reviewFailed).length,
      hedgeIncreased: done.filter((m) => m.hedgeAfter > m.hedgeBefore).length,
      changeOver15: done.filter((m) => m.changeRate > 0.15).length,
    };
  }
  const geminiSelectionRate = rate(picked.filter((r) => r.pick?.picked === "g1" || r.pick?.picked === "g2").length, picked.length);
  const worstAfter = Math.min(perVariant.g1.avgWrongAfter || Infinity, perVariant.g2.avgWrongAfter || Infinity);
  return {
    jobs: rows.length,
    finished: finished.length,
    picked: picked.length,
    selectionRate: selection,
    geminiSelectionRate,
    viability,
    perVariant,
    convertSignal: picked.length > 0 && geminiSelectionRate >= 0.7 && Number.isFinite(worstAfter) && worstAfter <= 0.5,
  };
}

export function formatReport(r: TrialReport): string {
  const pct = (x: number): string => `${Math.round(x * 100)}%`;
  const lines = [
    `writer 2단계 시험 집계 - 시험 job ${r.jobs}건 · 생성 끝남 ${r.finished}건 · 선택 기록 ${r.picked}건`,
    "",
    `선택률: 현행 ${pct(r.selectionRate.current)} · G1 ${pct(r.selectionRate.g1)} · G2 ${pct(r.selectionRate.g2)} (제미나이 합계 ${pct(r.geminiSelectionRate)})`,
    "",
    "발행 가능성(건수) 그대로/조금/많이/못씀:",
    ...(["current", "g1", "g2"] as const).map((p) => `  ${p}: ${VIAS.map((v) => r.viability[p][v]).join(" / ")}`),
    "",
    "제미나이 원고(편당):",
    ...(["g1", "g2"] as const).map((k) => {
      const v = r.perVariant[k];
      return `  ${k}: 성공 ${v.done} · 실패 ${v.failed}(실패율 ${pct(v.failureRate)}) · 틀린 주장 검수 전 ${v.avgWrongBefore} → 후 ${v.avgWrongAfter} · 실행 평균 ${v.avgDurationMin}분(최대 ${v.maxDurationMin}분) · 검수 실패 ${v.reviewFailed} · 단서 문구 증가 ${v.hedgeIncreased} · 변경률 15% 초과 ${v.changeOver15}`;
    }),
    "",
    `판정 신호(설계 §5): ${r.convertSignal ? "전환 조건 충족(제미나이 선택률 70% 이상, 검수 뒤 편당 틀린 주장 0.5 이하)" : "전환 조건 미충족 또는 표본 부족"}`,
  ];
  return lines.join("\n");
}
