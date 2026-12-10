// job.metadata.geminiWrite의 모양(writer 3단계, 운영 G2 집필). 새 테이블·migration 없이 metadata jsonb의 **한 키**다.
//
//   force만 있음                       -> 리허설 강제 플래그(스위치가 꺼져 있어도 조사 뒤 G2로 보낸다). 아직 요청 전.
//   requestedAt 있고 status 없음        -> 대기·진행 중(맥 폴러가 startedAt+claimId를 적는다)
//   status=done                       -> body(검수 뒤)가 job-write의 G2 모드 입력이다
//   status=failed                     -> failure(agy|review) 사유로 Claude 집필로 넘어간다
//   status=timeout                    -> 75분 시한 초과. 늦게 온 맥 결과는 버린다
//
// 쓰는 쪽: Actions(요청·시한 초과·job-write의 writerSource), 맥 폴러(집필 결과). 맥은 저장 직전에 status를 다시 읽는다.

import type { WriterTrialKind } from "../../config/writerTrial.js";
import type { FactReview } from "../writer-trial/writerTrialTypes.js";

export type GeminiWriteFailure = "agy" | "review";
/** Claude 대체 사유 네 가지(설계 §1-4·§3). */
export type ClaudeFallbackReason = GeminiWriteFailure | "meta" | "timeout";
export type WriterSource = "gemini-g2" | "claude" | `claude-fallback:${ClaudeFallbackReason}`;

export type GeminiWrite = {
  /** 리허설용 job 단위 강제 플래그. ENT_WRITER가 claude여도 이 job은 G2로 보낸다. */
  force?: boolean;
  /** 이 job은 G2로 보내지 않는다(스위치가 켜져 있어도). */
  disabled?: boolean;
  requestedAt?: string;
  kind?: WriterTrialKind;
  topic?: string;
  startedAt?: string;
  claimId?: string;
  finishedAt?: string;
  status?: "done" | "failed" | "timeout";
  failure?: GeminiWriteFailure;
  error?: string;
  model?: string;
  title?: string;
  /** 검수 전 원고. */
  rawBody?: string;
  /** 검수 뒤 원고 - job-write G2 모드의 입력. */
  body?: string;
  review?: FactReview;
  /** 검수 호출 횟수(1회 재시도 포함). */
  reviewAttempts?: number;
  durationMs?: number;
  agyCalls?: number;
  totalTokens?: number | null;
  exampleCount?: number;
  targetChars?: number;
  /** body의 공백 포함 글자 수. */
  charCount?: number;
  lengthWarning?: string;
  warning?: string;
};

export function readGeminiWrite(metadata: unknown): GeminiWrite | null {
  const raw = (metadata as Record<string, unknown> | null | undefined)?.geminiWrite;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  return raw as GeminiWrite;
}

/** 맥 결과를 기다리는 중인가(요청됐고 아직 끝나지 않았다). */
export function isGeminiWritePending(gw: GeminiWrite | null | undefined): boolean {
  return Boolean(gw && typeof gw.requestedAt === "string" && !gw.status && !gw.finishedAt);
}

/** 요청부터 시한을 넘겼는가. requestedAt을 못 읽으면 넘긴 것으로 본다(영원히 기다리지 않는다). */
export function isGeminiWriteExpired(gw: GeminiWrite, now: Date, deadlineMs: number): boolean {
  const at = Date.parse(gw.requestedAt ?? "");
  return !Number.isFinite(at) || now.getTime() - at >= deadlineMs;
}

/** 뷰어 머리에 붙이는 원고 출처 한 줄. 모르는 값이면 null(옛 원고는 표시하지 않는다). */
export function writerSourceLabel(source: unknown): string | null {
  if (source === "gemini-g2") return "원고: 제미나이";
  if (source === "claude") return "원고: Claude";
  const reasons: Record<string, string> = { agy: "제미나이 실행 실패", review: "사실 검수 실패", meta: "메타 생성 실패", timeout: "시한 초과" };
  const m = typeof source === "string" ? source.match(/^claude-fallback:(\w+)$/) : null;
  return m ? `원고: Claude(대체: ${reasons[m[1]] ?? m[1]})` : null;
}
