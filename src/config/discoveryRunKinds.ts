// discovery_runs.metadata.kind 값 모음. 한 테이블에 성격이 다른 run이 섞여 있어, "이 run이 어떤
// 종류인가"를 문자열 리터럴로 여기저기 적어 두면 한 곳만 고쳐졌을 때 조용히 갈라진다.
//
// 지금 쓰는 kind(2026-10-11):
//   entertainment        엔터 키워드 수집(회차는 metadata.round) - Go/Pass 알림, keyword_rankings 있음
//   social_issue         사회 데일리 리포트 - Go/Pass 알림, keyword_rankings 있음
//   kscene_topic         사용설명서 주제 제안 - Go/Pass 알림, keyword_rankings 있음
//   entertainment-hot-star  19시 핫이슈 스타 Top 5 - keyword_rankings 없음. 인물별 `✍️ 인물글` 버튼(pgo:<run_id>:<rank>)은
//                           metadata.people[]를 읽어 category=person job을 만든다(2026-10-13 인물 백과 트랙). Go/Pass 버튼은 없다
//   entertainment-codex  Codex 라인 엔터 주제 제안(2026-12-10, ENT-CODEX-TOPICS-2026-12.md) - keyword_rankings 10행 + Go/Pass 버튼이 있다.
//                           기존 라인과 같은 날 병행 비교용이라 수동 재발송·hot-star·watchdog·선점 목록에는 섞이지 않는다

/** 19시 핫이슈 스타 알림 run(KEYWORD-REFRESH-2026-10.md §B). 키워드 run과 섞이면 안 된다. */
export const HOT_STAR_RUN_KIND = "entertainment-hot-star";

/** Codex 라인 엔터 주제 제안 run(맥미니 `job:ent-codex-topics`). 기존 `entertainment` run과 섞이면 안 된다. */
export const ENT_CODEX_RUN_KIND = "entertainment-codex";

/** 엔터 트랙 키워드 수집 run. */
export const ENTERTAINMENT_RUN_KIND = "entertainment";

/**
 * 엔터 트랙이 소재를 집어 가는 run 전부(2026-11-01). 사회 리포트가 "오늘 엔터가 이미 가져간 것"을
 * 찾을 때 이 목록으로 run을 고른다 - `entertainmentPicksOfDay.ts` 참고.
 */
export const ENTERTAINMENT_RUN_KINDS: readonly string[] = [ENTERTAINMENT_RUN_KIND, HOT_STAR_RUN_KIND];

/**
 * 키워드 선택(Go/Pass) 알림의 **자동 선택**(runId 생략 = "가장 최근 완료 run") 재료가 될 수 없는 run 종류.
 * Codex 라인 run은 keyword_rankings가 있고 Go/Pass도 동작하지만(callback이 run_id를 직접 가리킨다), 기존 라인의 수동
 * 재발송이 그날 Codex run을 집어 "[기존 파이프라인]"으로 잘못 나가는 것을 막으려고 여기 둔다.
 *
 * 왜 필요한가: `fetchTopKeywordsForNotification`은 runId를 생략하면 "가장 최근 완료된 run"을 집는다
 * (`npm run notify:keywords` 수동 재발송 경로가 그렇다 - 2026-10-08에 실제로 쓰였다). 핫이슈 스타 run은
 * keyword_rankings가 없으므로 그게 최신 run이 되면 재발송이 조용히 `no_data`로 끝난다. kind로 걸러 낸다.
 */
export const NOTIFY_ONLY_RUN_KINDS: readonly string[] = [HOT_STAR_RUN_KIND, ENT_CODEX_RUN_KIND];

/** 이 run이 키워드 선택 알림의 재료가 될 수 있는가. kind가 없는 옛 run은 true(하위 호환). */
export function isKeywordSelectionRunKind(kind: unknown): boolean {
  return !(typeof kind === "string" && NOTIFY_ONLY_RUN_KINDS.includes(kind));
}
