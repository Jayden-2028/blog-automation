// job.metadata.writerTrial의 모양. 새 테이블·migration 없이 article_jobs.metadata jsonb의 **한 키**다.
// 쓰는 쪽: 맥미니 폴러(runWriterTrial)와 뷰어 선택 기록(applyTrialPick). 읽는 쪽: 뷰어·집계 스크립트.

import type { WriterTrialKind } from "../../config/writerTrial.js";

export type TrialVariantKey = "g1" | "g2";
export type TrialPaneKey = "current" | TrialVariantKey;
export const TRIAL_PANES: readonly TrialPaneKey[] = ["current", "g1", "g2"];

export type FactVerdict = "correct" | "wrong" | "unsupported";

/** 주장표 한 줄. 코드는 original_sentence를 본문에서 찾아 action대로만 고친다. */
export type FactClaim = {
  claim: string;
  verdict: FactVerdict;
  evidenceUrls: string[];
  /** 틀림일 때 고칠 문장 전체. */
  originalSentence: string | null;
  replacementSentence: string | null;
  /** 근거 없음 중 위험(사건·사고, 개인사, 수치)해서 문장째 지우는 대상. */
  risky: boolean;
  /** 코드가 실제로 본문에 반영했는가. */
  applied: "fixed" | "deleted" | "none" | "not_found";
};

export type FactReview = {
  model: string;
  durationMs: number;
  claims: FactClaim[];
  wrongCount: number;
  unsupportedCount: number;
  fixedCount: number;
  deletedCount: number;
  hedgeBefore: number;
  hedgeAfter: number;
  /** 검수로 바뀐 글자 비율(0~1). */
  changeRate: number;
  warnings: string[];
  /** 검수 호출 자체가 실패하면 사유. 이때 body는 검수 전 원고 그대로다. */
  error?: string;
};

export type TrialVariant = {
  status: "done" | "failed";
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  error?: string;
  model?: string;
  title?: string;
  /** 검수 전 원고. */
  rawBody?: string;
  /** 검수 뒤 원고(검수 실패면 rawBody와 같다). */
  body?: string;
  review?: FactReview;
  exampleCount?: number;
  agyCalls?: number;
  totalTokens?: number | null;
  warning?: string;
};

export type Viability = "as_is" | "minor" | "major" | "unusable";
export const VIABILITIES: readonly Viability[] = ["as_is", "minor", "major", "unusable"];

export type TrialPick = {
  pickedAt: string;
  picked: TrialPaneKey;
  viability: Partial<Record<TrialPaneKey, Viability>>;
  note: string;
};

/** 집계 스크립트가 본문 없이 읽는 variant 요약(본문 포함 variants를 여러 행 받지 않으려고 따로 둔다 - egress). */
export type VariantMetrics = {
  status: "done" | "failed";
  durationMs: number;
  wrongBefore: number;
  wrongAfter: number;
  unsupported: number;
  fixed: number;
  deleted: number;
  hedgeBefore: number;
  hedgeAfter: number;
  changeRate: number;
  reviewFailed: boolean;
  warningCount: number;
};

export function variantMetrics(v: TrialVariant): VariantMetrics {
  const r = v.review;
  return {
    status: v.status,
    durationMs: v.durationMs,
    wrongBefore: r?.wrongCount ?? 0,
    wrongAfter: r ? Math.max(0, r.wrongCount - r.fixedCount) : 0,
    unsupported: r?.unsupportedCount ?? 0,
    fixed: r?.fixedCount ?? 0,
    deleted: r?.deletedCount ?? 0,
    hedgeBefore: r?.hedgeBefore ?? 0,
    hedgeAfter: r?.hedgeAfter ?? 0,
    changeRate: r?.changeRate ?? 0,
    reviewFailed: Boolean(r?.error),
    warningCount: (r?.warnings.length ?? 0) + (v.warning ? 1 : 0),
  };
}

export type WriterTrial = {
  /** 표식 시각. 멱등 가드의 키다. */
  requestedAt: string;
  kind: WriterTrialKind;
  topic: string;
  startedAt?: string;
  claimId?: string;
  attempts?: number;
  finishedAt?: string;
  error?: string;
  variants?: Partial<Record<TrialVariantKey, TrialVariant>>;
  metrics?: Partial<Record<TrialVariantKey, VariantMetrics>>;
  pick?: TrialPick;
};

export function readWriterTrial(metadata: unknown): WriterTrial | null {
  const raw = (metadata as Record<string, unknown> | null | undefined)?.writerTrial;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Partial<WriterTrial>;
  return typeof value.requestedAt === "string" ? (value as WriterTrial) : null;
}

/**
 * 블라인드에 보여 줄 수 있는 원고인가. 사실 검수가 실패한 원고는 검수 전 그대로라 보여 주지 않는다
 * (설계 §2 "제미나이 두 편은 사실 검수를 거친 뒤 보여 준다"). 집계는 reviewFailed로 따로 센다.
 */
export function isShowableVariant(v: TrialVariant | undefined): boolean {
  return Boolean(v && v.status === "done" && v.body && !v.review?.error);
}
