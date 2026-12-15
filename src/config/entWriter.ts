// writer 3단계(WRITER-STAGE3-2026-12.md) - 엔터·인물·변환기 원고를 누가 쓰는가.
//
// `ENT_WRITER=claude|gemini`. **미설정·빈 값·모르는 값 = claude**(지금 경로와 완전히 같다).
// gemini면 조사가 끝난 대상 job(writerTrialKindOf)을 job-write로 바로 보내지 않고 맥미니 G2 집필 대기열
// (job.metadata.geminiWrite)에 올린다. 표식을 남기는 쪽(Actions)은 repo variable로, 맥미니 폴러는 맥 .env로 읽는다.
// 단 맥 폴러는 이 스위치와 무관하게 **표식이 있는 job은 집는다** - 표식이 곧 요청이다(리허설 강제 플래그 포함).

import type { WriterTrialKind } from "./writerTrial.js";

export type EntWriterMode = "claude" | "gemini";

export function entWriterMode(raw: string | undefined = process.env.ENT_WRITER): EntWriterMode {
  return (raw ?? "").trim().toLowerCase() === "gemini" ? "gemini" : "claude";
}

/** 요청(requestedAt)부터 이 시간 안에 맥 결과가 없으면 Claude 집필로 넘긴다. G2 상한 55분 + 폴러 대기 여유. */
export const GEMINI_WRITE_DEADLINE_MS = 75 * 60 * 1000;

/**
 * 분량 목표(공백 포함). 12/10 사용자 지시 - 블라인드 G2 검수본 평균의 약 70%(엔터 6,355 → 4,500, 인물 9,556 → 6,700).
 * 기계로 자르지 않는다. 목표의 ±25%를 벗어나면 geminiWrite.lengthWarning만 남긴다. 첫 5편을 보고 조정한다.
 */
export const GEMINI_WRITE_TARGET_CHARS: Record<WriterTrialKind, number> = { entertainment: 4500, person: 6700 };
export const GEMINI_WRITE_LENGTH_TOLERANCE = 0.25;

/** 분량 경고 문구. 범위 안이면 null. charCount는 공백 포함. */
export function lengthWarning(charCount: number, target: number, tolerance = GEMINI_WRITE_LENGTH_TOLERANCE): string | null {
  const low = Math.round(target * (1 - tolerance));
  const high = Math.round(target * (1 + tolerance));
  if (charCount >= low && charCount <= high) return null;
  return `분량 ${charCount}자(공백 포함)가 목표 ${target}자의 ±${Math.round(tolerance * 100)}%(${low}~${high}자)를 벗어났다`;
}
