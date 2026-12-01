// 뷰어 "선택 기록" 요청을 적용한다. GitHub Actions(writer-trial-pick.yml)가 돌린다.
//   WRITER_TRIAL_PICK_JSON='{"jobId":"...","picked":2,"viability":{"1":"as_is",...},"note":""}' npm run writer-trial:apply-pick
// **DB에 쓴다**(article_jobs.metadata.writerTrial.pick) - 사용자가 뷰어에서 버튼을 눌렀을 때만 돈다. 발행·본문 수정은 하지 않는다.
import "dotenv/config";

import { ArticleJobRepository } from "../../repositories/ArticleJobRepository.js";
import { deployManuscriptsPage } from "../manuscripts/deployManuscriptsPage.js";
import { loadManifest } from "../manuscripts/manuscriptManifest.js";
import { writeManuscriptPages } from "../manuscripts/writeManuscriptPages.js";
import { writeCostSnapshot } from "../reports/writeCostSnapshot.js";
import { applyTrialPick, parseTrialPickRequest } from "./applyTrialPick.js";
import { readWriterTrial } from "./writerTrialTypes.js";

async function main(): Promise<void> {
  const raw = process.env.WRITER_TRIAL_PICK_JSON;
  if (!raw) throw new Error("WRITER_TRIAL_PICK_JSON이 필요합니다");
  const request = parseTrialPickRequest(raw);
  console.log(`▶ writer 시험 선택 기록: job ${request.jobId} · 원고 ${request.picked}`);
  const outcome = await applyTrialPick(request, {
    loadTrial: async (jobId) => readWriterTrial((await ArticleJobRepository.findById(jobId))?.metadata),
    mergeJobMetadata: async (jobId, patch) => {
      await ArticleJobRepository.mergeMetadata(jobId, patch);
    },
    publishPage: async () => {
      await writeManuscriptPages(await loadManifest());
      const cost = await writeCostSnapshot();
      if (cost.status === "failed") console.warn(`⚠️ 비용 스냅샷 생성 실패(무시하고 계속): ${cost.error}`);
      const deploy = await deployManuscriptsPage();
      if (deploy.status === "success") console.log(`✅ 배포 완료: ${deploy.url}`);
      else if (deploy.status === "failed") throw new Error(`배포 실패: ${deploy.error}`);
      else console.log(`ℹ️ 배포 건너뜀: ${deploy.reason}`);
    },
  });
  if (outcome.status === "failed") {
    console.error(`❌ ${outcome.reason}`);
    process.exitCode = 1;
    return;
  }
  console.log(`✅ 기록됨 - 선택 ${outcome.pick.picked}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
