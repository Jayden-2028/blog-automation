// 엔터 주제 제안 Codex 라인(2026-12-10, ENT-CODEX-TOPICS-2026-12.md) 설정.
// 기존 파이프라인(수집 → 6-factor → 선정)과 병행해 비교하는 라인이다 - 이 파일은 기존 라인의 동작을 바꾸지 않는다.

import { writerTrialReviewCodexBinary } from "./writerTrial.js";

/** Codex에게 보여 주는 우리 블로그. */
export const ENT_CODEX_BLOG_ID = "whyissuenow";
export const ENT_CODEX_BLOG_URL = `https://blog.naver.com/${ENT_CODEX_BLOG_ID}`;
export const ENT_CODEX_RSS_URL = `https://rss.blog.naver.com/${ENT_CODEX_BLOG_ID}.xml`;

/** 제안 건수. 기존 라인 알림도 10건이다. */
export const ENT_CODEX_TOPIC_COUNT = 10;
/** 프롬프트에 싣는 최근 글 수 상한(RSS가 50건이라 사실상 전체). */
export const ENT_CODEX_MAX_RSS_POSTS = 50;

/** Codex 1회 상한. 실패하면 1회 더 돈다(총 2회). */
export const ENT_CODEX_ATTEMPT_TIMEOUT_MS = 30 * 60 * 1000;
export const ENT_CODEX_MAX_ATTEMPTS = 2;

/** KST 기준 시각(자정 + N시간 N분). 순서·마감 규칙에 쓴다. */
export const ENT_CODEX_SEND_DEADLINE_KST = { hour: 19, minute: 0 } as const; // 이때까지 기존 라인 run이 completed가 안 되면 Codex 쪽만 보낸다
export const ENT_CODEX_FAIL_DEADLINE_KST = { hour: 19, minute: 30 } as const; // 이때까지 Codex가 못 끝내면 실패 알림 1통

/**
 * 기존 라인 run이 completed가 된 뒤 기다리는 시간. completed는 알림 **발송 전**에 찍히므로(saveRankingHistory → notify),
 * 바로 보내면 두 라인의 메시지가 섞인다. 기존 라인 알림 11통은 실측 약 18초라 3분이면 충분하다.
 */
export const ENT_CODEX_SETTLE_MS = 3 * 60 * 1000;
export const ENT_CODEX_POLL_INTERVAL_MS = 30 * 1000;

/** 알림 헤더. 두 라인을 구분한다. */
export const ENT_CODEX_HEADER_TITLE = "🤖 <b>[Codex 제안] 오늘의 엔터 주제 10</b>";
export const EXISTING_LINE_LABEL = "[기존 파이프라인]";

/** 기존 라인 헤더 앞에 라인 이름을 붙인다. 바뀌는 것은 이 한 줄뿐이다. */
export function labelExistingLineHeader(title: string): string {
  return `${EXISTING_LINE_LABEL} ${title}`;
}

/**
 * Codex 실행 파일: `ENT_CODEX_TOPICS_CLI_PATH`, 없으면 `WRITER_TRIAL_CODEX_CLI_PATH`. 둘 다 비면 undefined(= 기존 해석: CODEX_CLI_PATH → 알려진 경로).
 * 앱 번들 codex(0.171)는 웹 검색이 되고 brew 0.159는 안 된다(2026-12-01 실측, writerTrial.ts).
 */
export function entCodexTopicsBinary(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const own = (env.ENT_CODEX_TOPICS_CLI_PATH ?? "").trim();
  if (own) return own;
  return writerTrialReviewCodexBinary(env.WRITER_TRIAL_CODEX_CLI_PATH);
}

/** 모델은 고정하지 않는다 - `ENT_CODEX_TOPICS_MODEL`이 있을 때만 `-m`으로 넘긴다(없으면 codex 기본 모델). */
export function entCodexTopicsModel(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return (env.ENT_CODEX_TOPICS_MODEL ?? "").trim() || undefined;
}
