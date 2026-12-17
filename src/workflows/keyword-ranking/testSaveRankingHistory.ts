// saveRankingHistory 재시도·반영 확인 테스트 (2026-12-17 사고 재현).
// 실제 Supabase에 닿지 않는다 - 저장소 함수를 가짜로 주입한다(client 모듈은 import 시 env만 본다).
import assert from "node:assert/strict";
import {
  saveRankingHistory,
  type SaveRankingHistoryRepo,
} from "./saveRankingHistory.js";
import {
  SupabaseRequestError,
  isTransientSupabaseError,
  summarizeErrorValue,
  toSupabaseRequestError,
} from "../../services/supabase/supabaseRequestError.js";
import type { DiscoveryRunRow } from "../../types/database.js";
import type { RankedKeyword } from "../../types/keywordScoring.js";

const startedAt = new Date("2026-12-17T09:00:53.000Z");

function ranked(n: number): RankedKeyword[] {
  return Array.from({ length: n }, (_, i) => ({
    keyword: `키워드${i + 1}`,
    headline: null,
    seedQuery: null,
    category: "entertainment",
    rank: i + 1,
    totalScore: 50,
    scoreBreakdown: {
      trendMomentum: 1,
      newsVelocity: 1,
      contentDemand: 1,
      freshness: 1,
      crossSourceSignal: 1,
      clickPotential: 1,
    },
    trendDirection: "flat",
    relatedCount: 0,
    sources: [],
    reason: "",
    latestPublishedAt: null,
  })) as unknown as RankedKeyword[];
}

function runRow(id: number): DiscoveryRunRow {
  return { id, started_at: startedAt.toISOString(), source: "naver" } as unknown as DiscoveryRunRow;
}

const http522 = () =>
  toSupabaseRequestError({ code: 522, message: { title: "Connection timed out" } }, 522, "discovery_runs insert");
const http400 = () =>
  toSupabaseRequestError({ code: "PGRST204", message: "column not found" }, 400, "discovery_runs insert");

type Calls = { create: number; find: number; update: number; rankings: number; count: number };

function fakeRepo(overrides: Partial<SaveRankingHistoryRepo>, calls: Calls): SaveRankingHistoryRepo {
  return {
    createDiscoveryRun: async () => {
      calls.create += 1;
      return runRow(500);
    },
    findDiscoveryRunByStart: async () => {
      calls.find += 1;
      return null;
    },
    updateDiscoveryRun: async (id) => {
      calls.update += 1;
      return runRow(id);
    },
    createKeywordRankings: async () => {
      calls.rankings += 1;
      return [];
    },
    countKeywordRankingsByRun: async () => {
      calls.count += 1;
      return 0;
    },
    ...overrides,
  };
}

const newCalls = (): Calls => ({ create: 0, find: 0, update: 0, rankings: 0, count: 0 });
const baseInput = {
  startedAt,
  seedQueries: ["a"],
  metadata: { kind: "entertainment" },
  candidatesCount: 10,
  clustersCount: 5,
  errorCount: 0,
  ranked: ranked(3),
};
const quiet = { sleep: async () => {}, delaysMs: [1, 1, 1], log: () => {} };

// 1) 오류 요약은 절대 [object Object]가 아니다 - 이번 사고의 로그.
{
  const err = http522();
  assert.ok(err instanceof SupabaseRequestError);
  assert.equal(err.status, 522);
  assert.ok(!err.message.includes("[object Object]"), err.message);
  assert.match(err.message, /HTTP 522/);
  assert.ok(!summarizeErrorValue({ foo: { bar: 1 } }).includes("[object Object]"));
  assert.equal(isTransientSupabaseError(err), true);
  assert.equal(isTransientSupabaseError(toSupabaseRequestError({ message: "TypeError: fetch failed" }, 0, "x")), true);
  assert.equal(isTransientSupabaseError(http400()), false);
  assert.equal(isTransientSupabaseError(new Error("plain")), false);
  // 기존 분기(error.code === "42P01")가 그대로 동작하도록 code를 보존한다.
  assert.equal(toSupabaseRequestError({ code: "42P01", message: "relation does not exist" }, 404, "x").code, "42P01");
}

// 2) 522 한 번 → 다시 시도해 저장 성공(2026-12-17 재현).
{
  const calls = newCalls();
  let first = true;
  const repo = fakeRepo(
    {
      createDiscoveryRun: async () => {
        calls.create += 1;
        if (first) {
          first = false;
          throw http522();
        }
        return runRow(501);
      },
    },
    calls
  );
  const result = await saveRankingHistory(baseInput, { ...quiet, repo });
  assert.deepEqual(result, { runId: 501, persisted: true });
  assert.equal(calls.create, 2);
  assert.equal(calls.find, 1, "다시 넣기 전에 이미 들어갔는지 확인한다");
  assert.equal(calls.rankings, 1);
}

// 3) 응답만 못 받고 서버엔 들어간 경우 - 다시 넣지 않고 그 run을 쓴다(run 두 벌 방지).
{
  const calls = newCalls();
  const repo = fakeRepo(
    {
      createDiscoveryRun: async () => {
        calls.create += 1;
        throw http522();
      },
      findDiscoveryRunByStart: async () => {
        calls.find += 1;
        return runRow(777);
      },
    },
    calls
  );
  const result = await saveRankingHistory(baseInput, { ...quiet, repo });
  assert.deepEqual(result, { runId: 777, persisted: true });
  assert.equal(calls.create, 1);
}

// 4) 순위 insert가 응답만 실패하고 실제로는 들어갔으면 다시 넣지 않는다(순위 두 벌 방지).
{
  const calls = newCalls();
  const repo = fakeRepo(
    {
      createKeywordRankings: async () => {
        calls.rankings += 1;
        throw toSupabaseRequestError({ message: "bad gateway" }, 502, "keyword_rankings insert");
      },
      countKeywordRankingsByRun: async () => {
        calls.count += 1;
        return 3;
      },
    },
    calls
  );
  const result = await saveRankingHistory(baseInput, { ...quiet, repo });
  assert.equal(result.persisted, true);
  assert.equal(calls.rankings, 1);
  assert.equal(calls.count, 1);
  assert.equal(calls.update, 1, "completed로 마감한다");
}

// 5) 4xx는 다시 시도하지 않는다.
{
  const calls = newCalls();
  const repo = fakeRepo(
    {
      createDiscoveryRun: async () => {
        calls.create += 1;
        throw http400();
      },
    },
    calls
  );
  const result = await saveRankingHistory(baseInput, { ...quiet, repo });
  assert.equal(result.persisted, false);
  assert.equal(result.runId, null);
  assert.equal(calls.create, 1);
  assert.equal(calls.find, 0);
  assert.match(result.error ?? "", /HTTP 400/);
}

// 6) 끝까지 522면 4회 시도 후 실패를 돌려준다(던지지 않는다) - 메시지는 읽을 수 있어야 한다.
{
  const calls = newCalls();
  const sleeps: number[] = [];
  const repo = fakeRepo(
    {
      createDiscoveryRun: async () => {
        calls.create += 1;
        throw http522();
      },
    },
    calls
  );
  const result = await saveRankingHistory(baseInput, {
    repo,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    log: () => {},
  });
  assert.equal(result.persisted, false);
  assert.equal(calls.create, 4);
  assert.deepEqual(sleeps, [2_000, 6_000, 12_000], "워크플로 발화 재시도와 같은 간격");
  assert.match(result.error ?? "", /HTTP 522/);
  assert.ok(!(result.error ?? "").includes("[object Object]"));
}

// 7) 확인 조회까지 실패해도 다시 시도는 계속한다.
{
  const calls = newCalls();
  let n = 0;
  const repo = fakeRepo(
    {
      createDiscoveryRun: async () => {
        calls.create += 1;
        n += 1;
        if (n < 3) throw http522();
        return runRow(900);
      },
      findDiscoveryRunByStart: async () => {
        calls.find += 1;
        throw http522();
      },
    },
    calls
  );
  const result = await saveRankingHistory(baseInput, { ...quiet, repo });
  assert.deepEqual(result, { runId: 900, persisted: true });
  assert.equal(calls.create, 3);
}

console.log("✅ testSaveRankingHistory: 7개 시나리오 통과");
