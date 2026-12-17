// 엔터 트랙 키워드 수집 job - 연예 가십 + 영화·드라마·예능·OTT 카테고리.
//
// 2026-10-05 개편(RESTRUCTURE-PLAN-2026-10.md §2.2): **자체 수집으로 독립했다.** 전에는 social job이
// 먼저 trend_candidates를 채워 두면 이 job이 읽기만 했다(social 18:00 -> ent 19:00 순서 의존). 엔터가
// social과 무관하게 먼저 도므로 구글 트렌드·다음 실시간을 직접 수집한다. 회차는 KEYWORD_ROUND 또는
// 실행 시각으로 정해져 알림 제목과 run metadata에 남는다(config/keywordRound.ts).
//
// **운영은 하루 1회(KST 18:00)다**(2026-10-11, KEYWORD-REFRESH-2026-10.md §A). 회차마다 수집을 자체
// 수행하므로 오전·오후 run을 전제하는 데가 없고(이월·소진 상태를 두지 않는다), 1회만 돌아도 pool 구성은
// 그대로다. Serper·NAVER 호출은 회차 수에 비례하므로 엔터 수집분이 약 1/3로 줄었다.
//
// Creator Advisor만은 여기서 크롤링하지 않는다 - 로그인된 브라우저 프로필이 필요해 클라우드에서
// 못 돌고, 맥미니 폴러가 따로 trend_candidates에 넣는다. collectionSources에는 남겨 두어 그 값을
// 읽어 쓴다(buildDailyQueryPool은 collectionSources만 본다). 회차마다 CA 신선도가 다르다는 점은
// 설계서 §2.3 참고.
import "dotenv/config";

import { labelExistingLineHeader } from "../config/entCodexTopics.js";
import { resolveEntDailyWindowConfig } from "../config/entertainmentDailyWindow.js";
import { formatEntertainmentHeader, resolveKeywordRound } from "../config/keywordRound.js";
import { notifyPipelineFailure } from "../notifications/notifyPipelineFailure.js";
import { LocalScheduler } from "../scheduler/LocalScheduler.js";
import type { SchedulerJob } from "../scheduler/Scheduler.js";
import { runDailyKeywordWorkflow } from "../workflows/dailyKeywordWorkflow.js";

const NON_FATAL_STAGES = new Set(["trendCollect", "competition"]);

const job: SchedulerJob = {
  name: "entertainment-keyword",
  execute: async () => {
    const round = resolveKeywordRound();
    console.log(`▶ 엔터 키워드 수집 - ${round.label}`);

    // 하루 창(2026-11-25 사용자 지시): 18시 직전 최신 10건 대신 최근 24시간 뉴스·블로그를 모으고,
    // freshness·newsVelocity를 "하루 이슈량" 기준으로 채점한다. ENT_NAVER_WINDOW_HOURS=0이면 꺼진다.
    const dailyWindow = resolveEntDailyWindowConfig();
    console.log(
      dailyWindow
        ? `   하루 창 ${dailyWindow.windowHours}h · 검색어당 뉴스 ${dailyWindow.maxNewsPerQuery}/블로그 ${dailyWindow.maxBlogPerQuery}건 · 호출 상한 ${dailyWindow.maxCalls}`
        : "   하루 창 꺼짐(ENT_NAVER_WINDOW_HOURS<=0) - 검색어당 최신 10건·기본 점수 곡선"
    );

    const result = await runDailyKeywordWorkflow({
      // 커뮤니티(더쿠·루리웹·에펨코리아)도 이 회차에 함께 수집한다(§2.4 - 독립 커뮤니티 알림 폐지).
      // 엔터·OTT로 분류된 것만 이 알림에 오르고, 사회 계열은 trend_candidates에 남아 20시 리포트가 수거한다.
      // news_feed_ent(2026-11-11, R1)는 엔터 트랙만 쓴다 - "연예 데스크가 오늘 무엇을 냈나"를
      // 직접 읽는 유일한 소스다. 소스 자체가 기본 꺼짐이라(ENT_NEWS_FEED_ENABLED) 여기 적어 두는
      // 것만으로는 아무 일도 일어나지 않고, 변수를 켜면 그날부터 들어온다.
      collectionSources: ["creator_advisor", "google_trends", "daum_realtime", "community", "news_feed_ent"],
      // CA는 크롤링하지 않고 맥미니가 넣어 둔 값을 읽기만 한다. 구글·다음은 기본값(켜짐)으로 직접 수집한다.
      trendCollectOptions: { enabled: false },
      includeCategories: ["entertainment", "ott"],
      // 동적 소스 유래 후보에 엔터 게이트를 건다(2026-10-16, A-3). 기본은 preview - 무엇이 떨어질지
      // 로그·run metadata에만 남긴다. 1주 실측 후 ENT_TREND_GATE_APPLY로 켠다.
      // 사회 트랙은 켜지 않는다 - 거기선 전 분야 트렌드가 들어오는 것이 정상이다.
      entertainmentTrendGate: true,
      // topic 라벨 충돌 판정(2026-11-11, R2). 같은 키워드가 그날 엔터 카드와 비엔터 카드에 동시에
      // 올라왔으면 엔터 사안이 아니라고 본다. 기본은 preview - 무엇이 빠질지 run metadata에만
      // 남긴다(ENT_TOPIC_CONFLICT_DROP로 켠다). 사회 트랙은 켜지 않는다.
      entertainmentTopicConflict: true,
      entertainmentDailyWindow: dailyWindow,
      metadata: { kind: "entertainment", round: round.round },
      // 헤더 앞에 "[기존 파이프라인]"만 붙인다(2026-12-10, Codex 라인과 병행 비교 - ENT-CODEX-TOPICS-2026-12.md). 그 밖의 알림 로직은 그대로다.
      notifyOptions: { headerTitle: labelExistingLineHeader(formatEntertainmentHeader(round)) },
    });

    console.log("\n▶ stage log");
    for (const entry of result.stageLog) {
      const detail = entry.error ? ` - ${entry.error}` : "";
      console.log(`   [${entry.stage}] ${entry.status} (${entry.durationMs}ms)${detail}`);
    }

    if (result.relevance) {
      console.log(
        `\n▶ relevance filter: ${result.relevance.totalBefore}건 → ${result.relevance.totalAfter}건 ` +
          `(제외 ${result.relevance.droppedCount}건)`
      );
    }

    if (result.trendGate) {
      const mode = result.trendGate.applied ? "적용" : "preview";
      console.log(
        `\n▶ 엔터 트렌드 게이트(${mode}): 동적 소스 후보 ${result.trendGate.evaluated}건 중 ` +
          `비엔터 확정 ${result.trendGate.strictDrops.length}건 / 엔터 신호 없음 ${result.trendGate.looseDrops.length}건`
      );
    }

    if (result.newsFeedEntCollection && result.newsFeedEntCollection.status !== "skipped") {
      const feed = result.newsFeedEntCollection;
      console.log(
        `\n\u25b6 \uc5f0\uc608 \ub274\uc2a4 \ud53c\ub4dc: ${feed.status} \u2014 \uc2a4\ud1a0\ub9ac ${feed.fetchedCount}\uac74 \u2192 \uc2dc\ub4dc ${feed.upsertedCount}\uac74` +
          ` (\ub2e4\uc74c \ub7ad\ud0b9 \ub9e4\uce6d ${feed.daumMatchedCount}/${feed.daumRankedCount}, \uc774\uc288 \uad6c LLM ${feed.llmPhraseCount} / \uacf5\uc720\ud1a0\ud070 ${feed.fallbackPhraseCount})` +
          (feed.error ? ` \u2014 ${feed.error}` : "")
      );
      for (const [source, error] of Object.entries(feed.sourceErrors)) {
        console.log(`   \u26a0\ufe0f \ub274\uc2a4 \ud53c\ub4dc "${source}" \uc870\ud68c \uc2e4\ud328(\ube44\uce58\uba85\uc801) - ${error}`);
      }
    }

    if (result.topicConflict) {
      const mode = result.topicConflict.applied ? "적용" : "preview";
      console.log(
        `\n▶ topic 라벨 충돌(${mode}): 동적 시드 ${result.topicConflict.evaluated}건 중 ` +
          `${result.topicConflict.conflicts.length}건이 엔터·비엔터 카드 동시 등록`
      );
    }

    if (result.topicQuery) {
      const { status, requested, llmCount, fallbackCount, error } = result.topicQuery;
      console.log(
        `\n▶ 주제어 추출: ${status} — 요청 ${requested}건 / LLM ${llmCount}건 / 폴백 ${fallbackCount}건` +
          (error ? ` (${error})` : "")
      );
      if (requested > 0 && llmCount === 0) {
        console.log("   ⚠️ 전량 폴백 - 이 run의 경쟁도·중복 판정은 신뢰도가 낮다.");
      }
    }

    if (result.communityCollection?.status === "failed") {
      console.log(`\n⚠️ 커뮤니티 수집 실패(비치명적) - ${result.communityCollection.error}`);
    }
    for (const [site, error] of Object.entries(result.communityCollection?.sourceErrors ?? {})) {
      console.log(`\n⚠️ 커뮤니티 "${site}" 조회 실패(비치명적, 나머지로 진행) - ${error}`);
    }

    const failedStage = result.stageLog.find(
      (entry) => entry.status === "failed" && !NON_FATAL_STAGES.has(entry.stage)
    );
    if (failedStage) {
      const message = `"${failedStage.stage}" 단계 실패: ${failedStage.error}`;
      await notifyPipelineFailure(message, result.stageLog);
      throw new Error(message);
    }

    // 결과 저장이 끝내 실패하면(재시도 후에도) run을 실패로 끝낸다(2026-12-17). 전에는 알림만 건너뛰고
    // run은 초록색으로 끝나서, 실패 알림에는 "reason: unknown"만 적혔고 GitHub 목록에서도 정상으로 보였다.
    if (!result.notification?.sent && result.saved && !result.saved.persisted) {
      const message = `결과 저장 실패로 키워드 알림을 보내지 못했습니다 - ${result.saved.error ?? "원인 미상"}`;
      await notifyPipelineFailure(message, result.stageLog);
      throw new Error(message);
    }

    if (!result.notification?.sent) {
      const reason = result.notification?.reason ?? "unknown";
      console.log(`\n⚠️ Telegram 미발송 (reason: ${reason})`);
      if (reason !== "dry_run") {
        await notifyPipelineFailure(`키워드 알림이 발송되지 않았습니다 (reason: ${reason})`, result.stageLog);
      }
      return;
    }

    console.log(
      `\n✅ 완료 — run #${result.saved?.runId}, 키워드 ${result.notification.payload?.items.length}건 Telegram 발송`
    );
  },
};

new LocalScheduler().run(job).catch(() => {
  process.exit(1);
});
