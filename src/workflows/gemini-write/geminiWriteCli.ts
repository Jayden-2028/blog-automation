// writer 3단계 운영 도구.
//
//   npm run gemini-write:force -- <jobId>         리허설 강제 플래그(geminiWrite.force)만 단다. ENT_WRITER가 claude여도
//                                                  이 job은 조사가 끝나면 맥미니 G2로 간다. 조사 중(selected/researching)인
//                                                  job에 건다 - 텔레그램에서 Go를 누르고 조사가 끝나기 전에 실행한다.
//   npm run gemini-write:force -- <jobId> --now   조사가 이미 끝난 job을 지금 맥미니 G2 대기열에 올린다(status=writing).
//                                                  발행된·승인된·반려된 job은 거부한다.
//   npm run gemini-write:expire                   75분 시한 감시 한 바퀴(watchdog.yml과 맥 폴러가 부른다).
//
// 운영 DB에 쓴다 - 리허설은 사용자 승인 사항이다(WRITER-STAGE3 §4).
import "dotenv/config";

import { ArticleJobRepository } from "../../repositories/ArticleJobRepository.js";
import { expireGeminiWrites } from "./geminiWriteQueue.js";
import { readGeminiWrite } from "./geminiWriteTypes.js";
import { routeWritingAfterResearch } from "./routeWritingAfterResearch.js";

async function main(): Promise<void> {
  const [command, jobId] = process.argv.slice(2);
  if (command === "expire") {
    const r = await expireGeminiWrites();
    console.log(`[gemini-write:expire] 넘김 ${r.expired.length}건${r.skipped ? ` (건너뜀: ${r.skipped})` : ""}${r.errors.length ? `, 오류 ${r.errors.length}건` : ""}`);
    if (r.errors.length > 0) process.exitCode = 1;
    return;
  }
  if (command !== "force" || !jobId) {
    console.log("사용법: npm run gemini-write:force -- <jobId> [--now]  |  npm run gemini-write:expire");
    process.exitCode = 1;
    return;
  }
  const job = await ArticleJobRepository.findById(jobId);
  if (!job) throw new Error(`job을 찾을 수 없습니다: ${jobId}`);
  if (["review", "approved", "published", "rejected"].includes(job.status)) throw new Error(`이미 처리된 job입니다(상태: ${job.status})`);
  const prev = readGeminiWrite(job.metadata);
  await ArticleJobRepository.mergeMetadata(jobId, { geminiWrite: { ...(prev ?? {}), force: true, disabled: false } });
  console.log(`✅ 강제 플래그를 달았습니다: ${job.keyword} (${job.status})`);
  if (process.argv.includes("--now")) {
    // G2로 못 보내면 아무것도 발화하지 않는다(리허설 도구가 Claude 집필을 띄우지 않게).
    const routed = await routeWritingAfterResearch(jobId, { mode: () => "gemini", triggerWriting: async () => undefined });
    console.log(routed.route === "gemini" ? "✅ 맥미니 G2 대기열에 올렸습니다" : `⚠️ G2로 보내지 못했습니다(아무것도 발화하지 않음): ${routed.reason}`);
    if (routed.route !== "gemini") process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(`❌ ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
