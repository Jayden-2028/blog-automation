// writer 2단계 시험(WRITER-STAGE2-2026-12.md) 설정. 평가 전용이다 - 운영 집필·자동 승인·발행은 건드리지 않는다.

import { DEFAULT_TRACK, trackOfJob } from "../notifications/telegramTracks.js";

/**
 * 켜는 스위치. repo variable `WRITER_TRIAL` - **미설정·빈 값 = 꺼짐**(PERSON_GEMINI_SHADOW와 반대다. 새 시험이라 명시적으로 켠다).
 * 켜짐 값: true/1/on/yes. 표식을 남기는 쪽(Actions)은 repo variable로, 맥미니 폴러는 맥 .env로 읽는다 - 둘 다 켜야 돈다.
 */
export function isWriterTrialEnabled(raw: string | undefined = process.env.WRITER_TRIAL): boolean {
  return ["true", "1", "on", "yes"].includes((raw ?? "").trim().toLowerCase());
}

export type WriterTrialKind = "entertainment" | "person";

const TRIAL_CATEGORIES = new Set(["entertainment", "ott", "person"]);

/**
 * 시험 대상인가: 네이버 엔터 계열(entertainment·ott·person) + 카테고리 없음이면서 엔터 트랙(기본 트랙)인 job.
 * 카테고리 없음이라도 사회·사용설명서 트랙이면 제외한다.
 */
export function writerTrialKindOf(job: { category: string | null; metadata?: unknown }): WriterTrialKind | null {
  const category = job.category;
  if (category === "person") return "person";
  if (category && TRIAL_CATEGORIES.has(category)) return "entertainment";
  if (category === null || category === undefined) return trackOfJob(job) === DEFAULT_TRACK ? "entertainment" : null;
  return null;
}

/** 사실 검수 모델. 맥미니 codex 기본(~/.codex/config.toml)도 gpt-6-sol이지만 명시한다. */
export const DEFAULT_WRITER_TRIAL_REVIEW_MODEL = "gpt-6-sol";
/**
 * 사실 검수에 쓸 codex 실행 파일(선택). 2026-12-01 리허설 실측: 맥미니 brew codex 0.159.2는 웹 검색이
 * "timed out negotiating with the code-mode host"로 실패하고, ChatGPT 앱에 든 codex(0.171)는 된다.
 * 다른 Codex 작업(scenepick·조사)에 영향을 주지 않으려고 검수만 따로 바꿀 수 있게 둔다. 비면 기존 해석(CODEX_CLI_PATH 등).
 */
export function writerTrialReviewCodexBinary(raw: string | undefined = process.env.WRITER_TRIAL_CODEX_CLI_PATH): string | undefined {
  return (raw ?? "").trim() || undefined;
}

export function writerTrialReviewModel(raw: string | undefined = process.env.WRITER_TRIAL_REVIEW_MODEL): string {
  return (raw ?? "").trim() || DEFAULT_WRITER_TRIAL_REVIEW_MODEL;
}
