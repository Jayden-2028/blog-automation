// approved 대기열을 비우는 폴러. launchd가 주기적으로 실행한다. SPRINT_5_DESIGN.md §5.
//
// 2026-09-05: 반자동 업로드(Playwright/API, publishApprovedArticles)는 원고 품질이 아직 재작성
// 수준으로 손봐야 하는 상태라 일단 중단한다 - 대신 채널 3종(네이버/티스토리/블로거) 원고를 준비해
// 로컬 페이지(manuscripts/index.html)에서 사람이 직접 복사해 붙여넣는다(prepareApprovedManuscripts).
// publishApprovedArticles.ts와 각 채널 발행 코드는 지우지 않았다 - 원고 품질이 올라오면 이 파일의
// 호출부만 되돌리면 반자동 업로드를 재개할 수 있다.
//
// telegram-poll과 같은 구조(짧게 반복 실행 + caffeinate + 파일 락)는 그대로 유지한다 - 배리에이션
// LLM(티스토리·블로거)도 수 분 걸려 콜백 안에서 돌리면 위험하기는 마찬가지다.
//
// 처리 시각 분산: 폴링 주기(launchd StartInterval 600) + 아래 랜덤 지터.
import "dotenv/config";

import { resolve } from "node:path";

import { acquireSingleInstanceLock } from "./lib/singleInstanceLock.js";
import { prepareApprovedManuscripts } from "../workflows/manuscripts/prepareApprovedManuscripts.js";
import { notifyManuscriptsReady } from "../workflows/manuscripts/notifyManuscriptsReady.js";
import { recordPublishPollError, recordPublishPollStage } from "./lib/publishPollState.js";
import { notifySerperOutage } from "../workflows/images/notifySerperOutage.js";
import { isKoreaplainAutoPublishEnabled } from "../config/pipelineGate.js";
import { KOREAPLAIN_TRACK } from "../config/koreaplainTrack.js";
import { trackOfJob } from "../notifications/telegramTracks.js";
import { publishArticleToBlogspot } from "../workflows/publish/publishArticleToBlogspot.js";

const MAX_JITTER_MS = 90_000;

async function main(): Promise<void> {
  const lock = acquireSingleInstanceLock(resolve("logs/.publish-poll.lock"));
  if (!lock) return;

  // 랜덤 지터. 이전 실행이 락으로 걸러진 뒤라 여기서 자도 겹치지 않는다.
  await new Promise((r) => setTimeout(r, Math.floor(Math.random() * MAX_JITTER_MS)));

  const results = await prepareApprovedManuscripts({
    onStage: (stage, jobs) => recordPublishPollStage(stage, jobs),
  });
  if (results.length === 0) return; // 대기열 없음 - 조용히 종료

  console.log(`▶ [publish-poll] approved job ${results.length}건 처리`);
  let hadFailure = false;
  for (const { job, result } of results) {
    if (result.status === "success") {
      console.log(`   ✅ ${job.keyword} - 원고 준비 완료(이미지 ${result.topic.manuscript.images.length}장)`);
    } else {
      console.log(`   ❌ ${job.keyword} - ${result.reason}`);
      hadFailure = true;
    }
  }

  recordPublishPollStage("준비 완료 알림");
  await notifyManuscriptsReady(results);

  if (isKoreaplainAutoPublishEnabled()) {
    const autoTargets = results.filter(
      ({ job, result }) => result.status === "success" && trackOfJob(job) === KOREAPLAIN_TRACK
    );
    for (const [idx, { job }] of autoTargets.entries()) {
      console.log(`▶ [KOREAPLAIN_AUTO_PUBLISH] (${idx + 1}/${autoTargets.length}) Blogger 자동 발행 중: ${job.keyword}`);
      const pub = await publishArticleToBlogspot(job.id);
      if (pub.ok) {
        console.log(`✅ 자동 발행 완료: ${pub.url}`);
      } else {
        console.error(`⚠️ 자동 발행 실패/건너뜀 (${job.id}): ${pub.reason} (${pub.detail})`);
      }
      if (idx < autoTargets.length - 1) {
        await new Promise((r) => setTimeout(r, 15_000));
      }
    }
  }

  // 구글 이미지 검색이 멈췄으면 여기서 한 번 알린다. 수집은 네이버만으로 조용히 계속 돌기 때문에,
  // 알리지 않으면 무료 크레딧이 소진돼도 아무도 모른 채 이미지 품질만 떨어진다.
  if (await notifySerperOutage()) {
    console.warn("⚠️ [publish-poll] 구글 이미지 검색 장애 - 텔레그램으로 알렸습니다.");
  }

  if (hadFailure) {
    // Telegram 알림은 notifyManuscriptsReady가 job별로 이미 보냈다 - 여기는 launchd 로그용.
    const failedLines = results
      .filter(({ result }) => result.status === "failed")
      .map(({ job, result }) => `${job.keyword}: ${result.status === "failed" ? result.reason : ""}`);
    console.error(failedLines.join("\n"));
    process.exitCode = 1;
  }
}

main().catch((error) => {
  // 실패 알림이 읽는 상태 파일에 원인을 남긴다(2026-11-20). 기록 실패는 삼킨다.
  recordPublishPollError(error);
  console.error("❌ [publish-poll] 실패:", error instanceof Error ? error.message : error);
  process.exit(1);
});
