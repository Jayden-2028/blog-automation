// Supabase(PostgREST) 쓰기 실패를 "읽을 수 있고, 다시 해 볼지 판단할 수 있는" 오류로 바꾼다.
//
// 2026-12-17 실측 사고: 18시 엔터 수집이 수집·점수까지 다 끝내 놓고 결과 저장(discovery_runs insert)
// 한 번이 **HTTP 522**(Supabase 앞단 Cloudflare가 원 서버에 닿지 못함)로 실패했다. 그날 Supabase 5xx는
// 이 1건뿐이었다. 재시도가 없어 그날 엔터 Go/Pass 알림이 통째로 빠졌고, 로그에는 원인 대신
// `[object Object]`만 남았다 - postgrest-js는 오류 응답 본문이 JSON이면 그 객체를 그대로 error로
// 돌려주는데, 522 본문의 message가 문자열이 아니어서 메시지 추출이 뭉개졌다. HTTP 상태 코드는
// `{ error, status }`의 status에만 있고 error 객체에는 없다.
//
// 그래서 저장소 함수는 error를 그대로 던지지 않고 이 클래스로 감싸 던진다:
// - message에 라벨·HTTP 상태·코드·본문 요약이 들어간다(로그에서 바로 원인이 보인다).
// - status를 들고 있어 `isTransientSupabaseError`가 재시도 여부를 판단할 수 있다.
// - code·details·hint는 원래 PostgrestError 그대로 남긴다(`error.code === "42P01"` 같은 기존 분기 유지).
import { isRetryableStatus } from "../github/dispatchWorkflow.js";

const BODY_SUMMARY_MAX = 300;

export class SupabaseRequestError extends Error {
  /** HTTP 상태. fetch 자체가 실패하면(연결 끊김·DNS) postgrest-js가 0을 준다. */
  readonly status: number;
  readonly code?: string;
  readonly details?: string;
  readonly hint?: string;

  constructor(message: string, fields: { status: number; code?: string; details?: string; hint?: string }) {
    super(message);
    this.name = "SupabaseRequestError";
    this.status = fields.status;
    this.code = fields.code;
    this.details = fields.details;
    this.hint = fields.hint;
  }
}

function asString(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  return undefined;
}

/** 어떤 모양의 오류든 한 줄 요약으로. 문자열 message가 없으면 JSON으로 펼친다(절대 `[object Object]`가 되지 않게). */
export function summarizeErrorValue(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  if (error && typeof error === "object") {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) return message.slice(0, BODY_SUMMARY_MAX);
    try {
      return JSON.stringify(error).slice(0, BODY_SUMMARY_MAX);
    } catch {
      return Object.prototype.toString.call(error);
    }
  }
  return String(error);
}

/**
 * postgrest-js의 `{ error, status }`를 SupabaseRequestError로 감싼다.
 * @param label 로그에 찍을 작업 이름(예: "discovery_runs insert").
 */
export function toSupabaseRequestError(error: unknown, status: number, label: string): SupabaseRequestError {
  const obj = error && typeof error === "object" ? (error as Record<string, unknown>) : {};
  const code = asString(obj.code);
  const statusText = status > 0 ? `HTTP ${status}` : "연결 실패";
  const codeText = code ? ` [${code}]` : "";
  return new SupabaseRequestError(`${label} 실패 (${statusText}${codeText}): ${summarizeErrorValue(error)}`, {
    status,
    code,
    details: asString(obj.details),
    hint: asString(obj.hint),
  });
}

/**
 * 다시 해 볼 만한 실패인가. 연결 실패(status 0)·408·429·5xx(Cloudflare 52x 포함)만 그렇다.
 * 4xx는 스키마·권한·입력 문제라 다시 보내도 같은 답이 온다. 판정 기준은 워크플로 발화
 * 재시도(`dispatchWorkflow.isRetryableStatus`)와 같다.
 */
export function isTransientSupabaseError(error: unknown): boolean {
  if (!(error instanceof SupabaseRequestError)) return false;
  return error.status === 0 || isRetryableStatus(error.status);
}
