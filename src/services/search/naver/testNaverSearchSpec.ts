// 네이버 검색 API 규격 변경(2027-01-25 16:00 KST) 대응 오프라인 테스트. 네트워크·DB 접근 없음 -
// globalThis.fetch를 가짜로 바꾸고 경쟁도 측정기는 fake로 주입한다(자격증명도 더미).
//
// 고정하는 것:
// 1) naverGetJson이 검색 경로의 display>20·start>181·sort=date를 규격 안으로 맞춘다(지역 검색·DataLab 제외)
// 2) naverSearchItems가 20건씩 쪽을 넘겨 원하는 건수(최대 200)까지 받는다
// 3) mapWithConcurrency가 동시 실행 수를 지키고 결과를 입력 순서로 돌려준다
// 4) 경쟁도 total이 200에서 잘린 항목이 2건 이상이면 그 run은 점수에 반영하지 않는다(applyToScore=true일 때)

process.env.SUPABASE_URL ??= "http://localhost:54321";
process.env.SUPABASE_SERVICE_ROLE_KEY ??= "test-only-not-a-real-key";
process.env.NAVER_CLIENT_ID = "dummy-id";
process.env.NAVER_CLIENT_SECRET = "dummy-secret";
process.env.BLOG_COMPETITION_APPLY_TO_SCORE = "true";

const { naverGetJson, naverSearchItems, normalizeNaverSearchParams, NAVER_API_HUB_BASE_URL } = await import("./naverClient.js");
const { mapWithConcurrency } = await import("./naverDailyWindow.js");
const { rankKeywords } = await import("../../../workflows/dailyKeywordWorkflow.js");

import type { KeywordCluster } from "../../../workflows/keyword-ranking/clustering/KeywordClusterer.js";
import type { KeywordCandidate } from "../../../types/keywordDiscovery.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`❌ ${message}`);
}

type FetchCall = { path: string; params: URLSearchParams };

function installFakeFetch(handler: (call: FetchCall) => unknown): { calls: FetchCall[]; restore: () => void } {
  const realFetch = globalThis.fetch;
  const calls: FetchCall[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const call = { path: url.pathname, params: url.searchParams };
    calls.push(call);
    return new Response(JSON.stringify(handler(call)), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return { calls, restore: () => (globalThis.fetch = realFetch) };
}

function testNormalize(): void {
  const blog = normalizeNaverSearchParams("/search/v1/blog", { query: "q", display: 100, start: 901, sort: "date" });
  assert(blog.params.display === 20 && blog.params.start === 181 && blog.params.sort === "sim", "검색 경로는 규격으로 맞춘다");
  assert(blog.adjusted.join(",") === "display,start,sort", `맞춘 항목 기록 (실제 ${blog.adjusted})`);

  const ok = normalizeNaverSearchParams("/search/v1/news", { query: "q", display: 20, start: 181, sort: "sim" });
  assert(ok.adjusted.length === 0 && ok.params.display === 20, "규격 안 요청은 그대로");

  const local = normalizeNaverSearchParams("/search/v1/local", { query: "q", display: 100, sort: "date" });
  assert(local.adjusted.length === 0 && local.params.display === 100, "지역 검색은 변경 없음(규격 제외)");

  const trend = normalizeNaverSearchParams("/search-trend/v1/search", { display: 100 });
  assert(trend.adjusted.length === 0, "DataLab은 검색 API가 아니다");
  console.log("✅ 검색 경로 파라미터를 규격(display 20·start 181·sort sim) 안으로 맞춘다");
}

async function testNaverGetJsonClamps(): Promise<void> {
  const fake = installFakeFetch(() => ({ items: [] }));
  try {
    await naverGetJson(`${NAVER_API_HUB_BASE_URL}/search/v1/image`, { params: { query: "q", display: 100, sort: "date" } });
  } finally {
    fake.restore();
  }
  assert(fake.calls[0].params.get("display") === "20", "naverGetJson이 display를 20으로 보낸다");
  assert(fake.calls[0].params.get("sort") === "sim", "naverGetJson이 sort=date를 sim으로 보낸다");
  console.log("✅ naverGetJson이 놓친 호출처도 규격 안으로 보낸다");
}

async function testSearchItems(): Promise<void> {
  const make = (total: number) =>
    installFakeFetch((call) => {
      const start = Number(call.params.get("start") ?? "1");
      const display = Number(call.params.get("display"));
      const count = Math.max(0, Math.min(display, total - (start - 1)));
      return { total: Math.min(total, 200), items: Array.from({ length: count }, (_, i) => ({ n: start + i })) };
    });

  {
    const fake = make(1000);
    let items: { n: number }[];
    try {
      items = await naverSearchItems<{ n: number }>(`${NAVER_API_HUB_BASE_URL}/search/v1/blog`, { query: "q", sort: "sim" }, 100);
    } finally {
      fake.restore();
    }
    assert(items.length === 100 && fake.calls.length === 5, `100건 = 20건 x 5쪽 (실제 ${items.length}건 ${fake.calls.length}쪽)`);
    assert(fake.calls.map((c) => c.params.get("start") ?? "1").join(",") === "1,21,41,61,81", "start 1,21,41,61,81");
    assert(fake.calls.every((c) => c.params.get("display") === "20"), "display 20");
    assert(items.map((i) => i.n).join(",") === Array.from({ length: 100 }, (_, i) => i + 1).join(","), "순서대로 이어 붙인다");
  }
  {
    const fake = make(1000);
    let items: unknown[];
    try {
      items = await naverSearchItems(`${NAVER_API_HUB_BASE_URL}/search/v1/news`, { query: "q", sort: "sim" }, 30);
    } finally {
      fake.restore();
    }
    assert(items.length === 30 && fake.calls.map((c) => c.params.get("display")).join(",") === "20,10", "30건 = 20 + 10");
  }
  {
    const fake = make(25);
    let items: unknown[];
    try {
      items = await naverSearchItems(`${NAVER_API_HUB_BASE_URL}/search/v1/blog`, { query: "q", sort: "sim" }, 100);
    } finally {
      fake.restore();
    }
    assert(items.length === 25 && fake.calls.length === 2, "결과가 25건이면 2쪽에서 끝");
  }
  {
    const fake = make(5000);
    let items: unknown[];
    try {
      items = await naverSearchItems(`${NAVER_API_HUB_BASE_URL}/search/v1/blog`, { query: "q", sort: "sim" }, 1000);
    } finally {
      fake.restore();
    }
    assert(items.length === 200 && fake.calls.length === 10, "최대 200건(10쪽)");
    assert(fake.calls.every((c) => Number(c.params.get("start") ?? "1") <= 181), "start 181을 넘지 않는다");
  }
  console.log("✅ naverSearchItems: 20건씩 쪽을 넘겨 원하는 건수(최대 200)까지 받는다");
}

async function testConcurrency(): Promise<void> {
  let running = 0;
  let peak = 0;
  const results = await mapWithConcurrency(
    [5, 1, 4, 2, 3, 0],
    3,
    async (ms, index) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, ms * 3));
      running--;
      return index;
    }
  );
  assert(peak === 3, `동시 실행은 3을 넘지 않는다 (실제 ${peak})`);
  assert(results.join(",") === "0,1,2,3,4,5", "결과는 입력 순서다");
  console.log("✅ mapWithConcurrency: 동시 실행 수를 지키고 입력 순서로 돌려준다");
}

function candidate(keyword: string, source: string): KeywordCandidate {
  return { keyword, category: "entertainment", source, trendScore: 1, sourceUrl: null, publishedAt: new Date().toISOString(), metadata: { query: keyword } };
}
function cluster(keyword: string): KeywordCluster<KeywordCandidate> {
  return { representativeKeyword: keyword, items: [candidate(keyword, "naver_news"), candidate(keyword, "naver_blog"), candidate(keyword, "naver_web")] };
}

async function rankWithTotals(totals: Record<string, number>) {
  const keywords = Object.keys(totals);
  // rankKeywords가 부르는 트렌드 조회(DataLab)가 밖으로 나가지 않게 막는다 - 실패는 비치명으로 처리된다.
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new Error("offline test - network blocked");
  }) as typeof fetch;
  try {
    return await rankKeywordsWith(keywords, totals);
  } finally {
    globalThis.fetch = realFetch;
  }
}

function rankKeywordsWith(keywords: string[], totals: Record<string, number>) {
  return rankKeywords(keywords.map(cluster), keywords, {
    topN: keywords.length,
    competition: {
      probeTopN: 30,
      run: async (items) => new Map(items.map((item) => [item.keyword, { query: item.keyword, total: totals[item.keyword], source: "llm" as const }])),
    },
  });
}

async function testCompetitionCap(): Promise<void> {
  // 규격 변경 뒤: 포화 키워드 둘이 200으로 잘려 온다 -> 이번 run은 반영하지 않는다.
  const capped = await rankWithTotals({ "포화 키워드 하나": 200, "포화 키워드 둘": 200, "희소 키워드": 40 });
  assert(capped.competition, "competition 결과가 있어야 한다");
  assert(capped.competition.totalCappedCount === 2, `잘린 항목 2건 (실제 ${capped.competition.totalCappedCount})`);
  assert(capped.competition.applied === false, "잘린 항목이 2건 이상이면 applied=false");
  assert(capped.competition.entries.every((e) => e.scoreApplied === false), "어떤 항목도 점수에 반영하지 않는다");
  assert(capped.competition.entries.every((e) => e.blogTotal !== null), "측정·기록은 그대로 한다");

  // 규격 변경 전: 실제 total이 마침 200인 항목이 하나뿐이면 지금처럼 반영한다.
  const single = await rankWithTotals({ "키워드 가": 200, "키워드 나": 54_000, "키워드 다": 40 });
  assert(single.competition?.applied === true && single.competition.totalCappedCount === 1, "200이 한 건이면 그대로 반영");
  assert(single.competition.entries.some((e) => e.scoreApplied), "반영된 항목이 있다");
  console.log("✅ 경쟁도: total 200 잘림이 2건 이상이면 그 run은 점수에 반영하지 않는다(측정은 유지)");
}

console.log("▶ 네이버 검색 API 규격(2027-01-25) 대응 테스트 (오프라인)\n");
testNormalize();
await testNaverGetJsonClamps();
await testSearchItems();
await testConcurrency();
await testCompetitionCap();
console.log("\n✅ 네이버 검색 API 규격 대응 테스트 완료");
