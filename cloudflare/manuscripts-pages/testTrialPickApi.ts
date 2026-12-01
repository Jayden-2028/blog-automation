// /api/trial-pick 테스트. 인증은 editApi와 같으므로(verifyAccessToken 공유) 요청 모양·거절 코드만 본다.
// 실행: npm run test:viewer-trial-pick-api
import { handleTrialPickRequest, validateTrialPickBody } from "./trialPickApi.js";
import type { EditApiEnv } from "./editApi.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`❌ ${message}`);
}

const JOB = "054bfe0b-1234-4abc-8def-0123456789ab";
const ENV: EditApiEnv = { GH_DISPATCH_TOKEN: "gh", ACCESS_TEAM_DOMAIN: "team", OWNER_EMAIL: "o@x.y" };
const GOOD = { jobId: JOB, picked: 2, viability: { "1": "as_is", "2": "minor", "3": "unusable" }, note: " 메모 " };

async function main(): Promise<void> {
  const ok = validateTrialPickBody(GOOD);
  assert(ok.ok && ok.note === "메모" && ok.picked === 2, "정상 본문");
  assert(!validateTrialPickBody({ ...GOOD, jobId: "nope" }).ok, "jobId 검사");
  assert(!validateTrialPickBody({ ...GOOD, picked: 0 }).ok && !validateTrialPickBody({ ...GOOD, picked: 4 }).ok && !validateTrialPickBody({ ...GOOD, picked: "2" }).ok, "원고 번호 범위");
  assert(!validateTrialPickBody({ ...GOOD, viability: { "2": "great" } }).ok, "발행 가능성 값");
  assert(!validateTrialPickBody({ ...GOOD, viability: { "9": "as_is", "2": "as_is" } }).ok, "발행 가능성 키");
  assert(!validateTrialPickBody({ ...GOOD, viability: { "1": "as_is" } }).ok, "고른 원고의 가능성 필수");
  assert(!validateTrialPickBody({ ...GOOD, note: "가".repeat(501) }).ok, "메모 길이");
  const extra = validateTrialPickBody({ ...GOOD, label: "g1" });
  assert(extra.ok && !("label" in extra), "그 밖의 필드는 버린다");
  console.log("✅ 본문 검사");

  const req = (over: Partial<{ method: string; origin: string; cookie: string; body: string }> = {}) =>
    new Request("https://pages.example/api/trial-pick", {
      method: over.method ?? "POST",
      headers: { origin: over.origin ?? "https://pages.example", cookie: over.cookie ?? "", "content-type": "application/json" },
      body: over.method === "GET" ? undefined : (over.body ?? JSON.stringify(GOOD)),
    });
  assert((await handleTrialPickRequest(req(), {})).status === 503, "미설정 503");
  assert((await handleTrialPickRequest(req({ method: "GET" }), ENV)).status === 405, "GET 405");
  assert((await handleTrialPickRequest(req({ origin: "https://evil.example" }), ENV)).status === 403, "다른 출처 403");
  assert((await handleTrialPickRequest(req(), ENV)).status === 401, "토큰 없음 401");
  const bad = await handleTrialPickRequest(req({ cookie: "CF_Authorization=not.a.jwt" }), ENV, async () => new Response("[]"));
  assert(bad.status === 403, `깨진 토큰 403 (${bad.status})`);
  console.log("✅ 거절 코드 - 503/405/403/401");
  console.log("\n✅ 전체 통과");
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
