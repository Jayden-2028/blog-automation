// 파이프라인 단계 통합 게이트(PIPELINE-MERGE-2026-10.md §2, 2026-10-08).
//
// 키워드 -> (자료조사) -> **이미지 반영된 원고** -> 단일 승인·수정·발행. 옛 "초안 승인" 단계(원고 완료 알림 +
// ✅/✏️/🗑)를 없애고, write가 끝나면 곧바로 원고 준비(job-publish-prepare)로 잇는다.
//
// `PIPELINE_SKIP_DRAFT_REVIEW`
//   · 기본 true(미설정·빈 값 포함) - 새 흐름.
//   · false/0/off/no - 옛 2단계 흐름으로 복귀. 콜백·알림 코드는 양쪽을 1~2주 공존 지원한다.
//
// 사용설명서(koreaplain) 트랙의 **한글 초안 승인은 남긴다**(shouldSkipDraftReview=false). 대신 2026-10-12부터 그 뒤의
// **영어본 단독 재승인**(영어본 + 한글 대역 요약 알림)만 같은 게이트로 뺀다(shouldSkipEnglishReview):
//   한글 원고 -> ✅ 승인 -> 영어본 생성 -> 자동 승인 -> 이미지가 포함된 영어본 -> 통합 알림(발행/수정/반려).

import { trackOfJob } from "../notifications/telegramTracks.js";
import type { ArticleJobRow } from "../types/database.js";
import { KOREAPLAIN_TRACK } from "./koreaplainTrack.js";

export const PIPELINE_SKIP_DRAFT_REVIEW_ENV = "PIPELINE_SKIP_DRAFT_REVIEW";
export const KOREAPLAIN_AUTO_PUBLISH_ENV = "KOREAPLAIN_AUTO_PUBLISH";

/**
 * Korea Plain(kscene) 완전 자동 발행 스위치(2026-12-15).
 * "true"일 때만 한글 초안 승인(✅)과 Blogger 발행 버튼(🔵)을 생략하고 끝까지 자동 발행한다.
 */
export function isKoreaplainAutoPublishEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env[KOREAPLAIN_AUTO_PUBLISH_ENV] ?? "").trim().toLowerCase() === "true";
}

const OFF_VALUES = new Set(["false", "0", "off", "no"]);

/** 환경변수 값 해석. undefined/빈 문자열은 기본값(켜짐)이다 - 워크플로가 `vars.X`를 빈 값으로 넘기는 경우를 막는다. */
export function parseSkipDraftReview(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) return true;
  return !OFF_VALUES.has(normalized);
}

/** 이 job이 초안 승인 단계를 건너뛰는가. 게이트가 꺼져 있거나 사용설명서 트랙이면 false(옛 흐름). */
export function shouldSkipDraftReview(
  job: Pick<ArticleJobRow, "metadata">,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (!parseSkipDraftReview(env[PIPELINE_SKIP_DRAFT_REVIEW_ENV])) return false;
  return trackOfJob(job) !== KOREAPLAIN_TRACK;
}

/**
 * 사용설명서 트랙의 영어본 단독 재승인 단계를 건너뛰는가(2026-10-12 사용자 결정). 게이트가 꺼져 있으면 false(옛 영어 재승인 흐름).
 * 한글 초안 승인은 이 값과 무관하게 그대로다.
 */
export function shouldSkipEnglishReview(
  job: Pick<ArticleJobRow, "metadata">,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (!parseSkipDraftReview(env[PIPELINE_SKIP_DRAFT_REVIEW_ENV])) return false;
  return trackOfJob(job) === KOREAPLAIN_TRACK;
}

/**
 * 자동 승인으로 올라온 job인가(`metadata.autoApprovedAt`). 통합 알림의 ✏️/🗑 버튼·검수 요약은 환경변수가 아니라
 * 이 기록을 본다 - 게이트를 중간에 바꿔도 job마다 자기가 지나온 흐름의 알림을 받는다.
 */
export function isAutoApproved(job: Pick<ArticleJobRow, "metadata">): boolean {
  const value = (job.metadata as Record<string, unknown> | null | undefined)?.autoApprovedAt;
  return typeof value === "string" && value.length > 0;
}
