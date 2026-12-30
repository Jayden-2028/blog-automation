// 성과 수집의 순수 로직 테스트. 외부 호출 없음. 실행: npm run test:search-performance
import { buildAssertion, mapAnalyticsRows, SearchConsoleClient } from "../../services/searchConsole/SearchConsoleClient.js";
import { mapWithConcurrency } from "../../services/mapWithConcurrency.js";
import { aggregateRows, attachJobIds, normalizePageUrl, reportDate } from "./normalizeSearchRows.js";
import { buildHealthMessage, buildReport, classifyCoverage } from "./classifyIndexHealth.js";
import { buildSiteMessage, buildWeeklyReport, siteOf } from "./weeklyReport.js";
import type { PerfRow } from "./weeklyReport.js";
import { mapGa4Rows } from "../../services/ga4/Ga4Client.js";
import { belongsToSite, isSilsokSite, resolveSiteUrls, siteLabel, trackOfSite, withTkmAliases } from "./siteUrls.js";
import { extractLocUrls, fetchSitemapUrls } from "./fetchSitemapUrls.js";
import { sendMessagesByTrack } from "./sendByTrack.js";
import type { Track } from "../../notifications/telegramTracks.js";
import type { SearchAnalyticsRow } from "../../services/searchConsole/SearchConsoleClient.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`❌ ${message}`);
}

const POST = "https://whynowissue.blogspot.com/2026/09/blog-post_21.html";

// --- 1. 주소 정규화 - 모바일 파라미터가 같은 글로 합쳐지는 근거 -------------------------------
{
  assert(normalizePageUrl(`${POST}?m=1`) === POST, "?m=1이 떨어져야 한다");
  assert(normalizePageUrl(`${POST}#comments`) === POST, "프래그먼트가 떨어져야 한다");
  assert(normalizePageUrl(`${POST}?m=1&utm_source=x`) === POST, "추적 파라미터도 떨어져야 한다");
  assert(normalizePageUrl("주소가아님") === "주소가아님", "파싱 실패는 원본 유지");
  console.log("✅ 주소 정규화 - ?m=1·프래그먼트·추적 파라미터 제거");
}

// --- 2. 모바일/데스크톱 합산 - 순위는 노출 가중 평균이어야 한다 -------------------------------
{
  const rows: SearchAnalyticsRow[] = [
    { date: "2026-09-18", pageUrl: POST, query: "공무원 수당", clicks: 3, impressions: 40, ctr: 0.075, position: 8.2 },
    { date: "2026-09-18", pageUrl: `${POST}?m=1`, query: "공무원 수당", clicks: 5, impressions: 61, ctr: 0.082, position: 7.4 },
  ];
  const merged = aggregateRows(rows);

  assert(merged.length === 1, `한 줄로 합쳐져야 한다 (${merged.length}줄)`);
  assert(merged[0].clicks === 8 && merged[0].impressions === 101, "클릭·노출은 단순 합");
  // 단순 평균이면 7.8. 노출 가중이면 (8.2*40 + 7.4*61)/101 = 7.7168...
  const expected = (8.2 * 40 + 7.4 * 61) / 101;
  assert(Math.abs(merged[0].position - expected) < 1e-9, `순위가 노출 가중 평균이어야 한다 (${merged[0].position})`);
  assert(Math.abs(merged[0].position - 7.8) > 0.05, "단순 평균(7.8)이 되면 안 된다");
  assert(Math.abs(merged[0].ctr - 8 / 101) < 1e-9, "CTR은 합산 후 다시 계산해야 한다");
  console.log("✅ 모바일/데스크톱 합산 - 순위는 노출 가중 평균, CTR은 재계산");
}

// --- 3. 다른 검색어·다른 글은 합치지 않는다 ----------------------------------------------------
{
  const rows: SearchAnalyticsRow[] = [
    { date: "2026-09-18", pageUrl: POST, query: "a", clicks: 1, impressions: 10, ctr: 0.1, position: 5 },
    { date: "2026-09-18", pageUrl: POST, query: "b", clicks: 1, impressions: 10, ctr: 0.1, position: 5 },
    { date: "2026-09-19", pageUrl: POST, query: "a", clicks: 1, impressions: 10, ctr: 0.1, position: 5 },
  ];
  assert(aggregateRows(rows).length === 3, "날짜·검색어가 다르면 별개 행이다");
  console.log("✅ 날짜·검색어가 다르면 합치지 않는다");
}

// --- 4. job 매칭 - 저장된 주소에 파라미터가 있든 없든 붙는다 -----------------------------------
{
  const merged = aggregateRows([
    { date: "2026-09-18", pageUrl: `${POST}?m=1`, query: "q", clicks: 1, impressions: 2, ctr: 0.5, position: 3 },
    { date: "2026-09-18", pageUrl: "https://whynowissue.blogspot.com/2026/09/없는글.html", query: "q", clicks: 1, impressions: 2, ctr: 0.5, position: 3 },
  ]);
  const attached = attachJobIds(merged, new Map([[POST, "job-abc"]]));

  assert(attached.find((r) => r.pageUrl === POST)?.jobId === "job-abc", "정규화 후 job이 붙어야 한다");
  assert(attached.find((r) => r.pageUrl !== POST)?.jobId === null, "모르는 글은 null - 저장은 하되 매칭만 비운다");
  console.log("✅ job 매칭 - 모바일 주소도 붙고, 모르는 글은 null로 저장");
}

// --- 5. 조회 날짜 - GSC 지연만큼 뒤로 물린다 ----------------------------------------------------
{
  // 2026-09-21 09:00 KST == 2026-09-21T00:00:00Z
  assert(reportDate(new Date("2026-09-21T00:00:00Z")) === "2026-09-18", `3일 전이어야 한다 (${reportDate(new Date("2026-09-21T00:00:00Z"))})`);
  // KST 경계: 2026-09-21 08:00 KST == 전날 23:00Z. KST 기준으로 계산해야 하루가 안 밀린다.
  assert(reportDate(new Date("2026-09-20T23:00:00Z")) === "2026-09-18", "KST 자정 이후면 같은 날로 계산해야 한다");
  console.log("✅ 조회 날짜 - KST 기준 3일 전");
}

// --- 6. 응답 매핑 - 형태가 깨진 행은 버리고 나머지는 살린다 -------------------------------------
{
  const mapped = mapAnalyticsRows({
    rows: [
      { keys: ["2026-09-18", POST, "질의"], clicks: 2.0, impressions: 30.0, ctr: 0.0666, position: 6.5 },
      { keys: ["2026-09-18", POST] }, // 축이 모자란 행
      { clicks: 1 }, // keys 없음
    ],
  });
  assert(mapped.length === 1, `깨진 행은 버려야 한다 (${mapped.length}건)`);
  assert(mapped[0].clicks === 2 && mapped[0].impressions === 30, "지표가 정수로 들어와야 한다");
  assert(mapAnalyticsRows({}).length === 0, "rows 없으면 빈 배열");
  console.log("✅ 응답 매핑 - 깨진 행 격리");
}

// --- 7. JWT 서명 - 환경변수를 거치며 굳은 "\\n"을 되돌린다 ---------------------------------------
{
  // 테스트 전용 키(이 저장소 밖에서 쓰이지 않는다).
  const { generateKeyPairSync } = await import("node:crypto");
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

  const normal = buildAssertion({ client_email: "a@b.iam.gserviceaccount.com", private_key: pem }, new Date("2026-09-21T00:00:00Z"));
  const escaped = buildAssertion(
    { client_email: "a@b.iam.gserviceaccount.com", private_key: pem.replace(/\n/g, "\\n") },
    new Date("2026-09-21T00:00:00Z")
  );
  assert(normal === escaped, "줄바꿈이 문자열로 굳은 키도 같은 서명이 나와야 한다");
  assert(normal.split(".").length === 3, "JWT는 세 토막이어야 한다");

  const claim = JSON.parse(Buffer.from(normal.split(".")[1], "base64url").toString());
  assert(claim.scope.endsWith("webmasters.readonly"), "읽기 전용 스코프여야 한다");
  assert(claim.exp - claim.iat === 3600, "만료는 1시간");
  console.log("✅ JWT 서명 - 굳은 줄바꿈 복원, 읽기 전용 스코프");
}

// --- 8. 색인 상태 분류 - 고장만 고장으로 본다 ---------------------------------------------------
{
  // 실제 우리 블로그에서 나온 상태값들(2026-09-21 실측).
  assert(classifyCoverage("Redirect error") === "broken", "리디렉션 오류는 고장");
  assert(classifyCoverage("Not found (404)") === "broken", "404는 고장");
  assert(classifyCoverage("Server error (5xx)") === "broken", "5xx는 고장");
  assert(classifyCoverage("Blocked by robots.txt") === "broken", "robots 차단은 고장");
  assert(classifyCoverage("Excluded by 'noindex' tag") === "broken", "noindex는 고장");

  assert(classifyCoverage("Submitted and indexed") === "indexed", "색인 완료");
  assert(classifyCoverage("Indexed, not submitted in sitemap") === "indexed", "사이트맵 밖이어도 색인은 색인");

  // **여기가 핵심이다** - 신생 블로그의 정상 상태를 고장으로 치면 매주 거짓 경보가 된다.
  assert(classifyCoverage("Discovered - currently not indexed") === "pending", "발견됨은 고장이 아니다");
  assert(classifyCoverage("Crawled - currently not indexed") === "pending", "크롤링됨은 고장이 아니다");
  assert(classifyCoverage("URL is unknown to Google") === "pending", "모르는 URL은 고장이 아니다");

  // 모르는 상태를 고장으로 치지 않는다(구글이 문구를 바꿔도 거짓 경보가 안 나야 한다).
  assert(classifyCoverage("어떤 새로운 상태") === "pending", "모르는 상태는 대기로 떨어진다");
  assert(classifyCoverage("") === "pending", "빈 문자열도 대기");
  console.log("✅ 색인 상태 분류 - 대기와 고장을 가른다(거짓 경보 방지)");
}

// --- 9. 알림 문구 - 평소엔 짧게, 고장이면 목록을 붙인다 -----------------------------------------
{
  const inspect = (url: string, coverageState: string) => ({
    url, coverageState, verdict: "NEUTRAL", robotsTxtState: "", pageFetchState: "",
    lastCrawlTime: null as string | null, googleCanonical: null,
  });

  const healthy = buildReport([
    inspect("https://b.com/a.html", "Submitted and indexed"),
    inspect("https://b.com/b.html", "Discovered - currently not indexed"),
  ]);
  const healthyMsg = buildHealthMessage(healthy, 2);
  assert(!healthyMsg.includes("고장 발견"), "고장이 없으면 경보 제목이 아니어야 한다");
  assert(healthyMsg.includes("색인됨 1"), "집계가 들어가야 한다");
  assert(!healthyMsg.includes("손봐야 할 글"), "고장이 없으면 목록을 붙이지 않는다");

  const broken = inspect("https://b.com/2026/09/57.html", "Redirect error");
  broken.lastCrawlTime = "2026-09-20T18:07:42Z"; // KST 2026-09-21 03:07
  const brokenMsg = buildHealthMessage(buildReport([broken]), 1);
  assert(brokenMsg.includes("고장 발견"), "고장이 있으면 제목이 바뀌어야 한다");
  assert(brokenMsg.includes("/2026/09/57.html") && brokenMsg.includes("Redirect error"), "어느 글이 왜인지 나와야 한다");

  // **마지막 크롤링 시각이 반드시 있어야 한다**(2026-09-21 실측): API가 보는 건 과거 기록이라,
  // 시각이 없으면 이미 해결된 문제로 사람을 불러내게 된다. 실제로 홈페이지가 API로는 고장인데
  // GSC 실시간 테스트는 통과했다.
  assert(brokenMsg.includes("2026-09-21 03:07"), `마지막 크롤링 시각(KST)이 나와야 한다 (${brokenMsg})`);
  assert(brokenMsg.includes("실제 URL 테스트"), "현재 상태를 확인하라는 안내가 있어야 한다");

  // 전부 대기인 신생 블로그 - 걱정할 일이 아님을 같이 알린다(오늘 우리 상태가 이것이다).
  const freshMsg = buildHealthMessage(buildReport([inspect("https://b.com/a.html", "URL is unknown to Google")]), 1);
  assert(freshMsg.includes("2~4주"), "전부 대기면 기다리면 된다는 안내가 있어야 한다");
  assert(buildHealthMessage(healthy, 2, "wooahpapa.tistory.com").includes("wooahpapa.tistory.com"), "속성 이름이 제목에 붙는다");
  console.log("✅ 알림 문구 - 정상이면 짧게, 고장이면 목록 첨부");
}

// --- 8. 다중 속성 - 목록 해석·단일 폴백·타 채널 job 매칭 무해성 -------------------------------
{
  const A = "https://whynowissue.blogspot.com/";
  const B = "https://thekoreamanual.blogspot.com/";
  const T = "https://wooahpapa.tistory.com/";

  assert(resolveSiteUrls({ GSC_SITE_URLS: `${A}, ${B} ,,${T},${A}` }).join("|") === [A, B, T].join("|"), "콤마 분리·공백/빈칸/중복 제거·순서 유지");
  assert(resolveSiteUrls({ GSC_SITE_URL: A }).join("|") === A, "GSC_SITE_URLS가 없으면 단일 값 폴백");
  assert(resolveSiteUrls({ GSC_SITE_URLS: "  ", GSC_SITE_URL: A }).join("|") === A, "빈 목록은 단일 값 폴백");
  assert(resolveSiteUrls({ GSC_SITE_URLS: B, GSC_SITE_URL: A }).join("|") === B, "목록이 있으면 목록이 이긴다");
  assert(resolveSiteUrls({}).length === 0, "둘 다 없으면 빈 목록");

  assert(siteLabel(T) === "wooahpapa.tistory.com" && siteLabel("sc-domain:x.com") === "x.com", "표시 이름");

  assert(belongsToSite(`${A}2026/09/a.html`, A) && !belongsToSite(`${B}2026/10/b.html`, A), "접두어 속성 소속");
  assert(belongsToSite("https://m.x.com/a", "sc-domain:x.com") && !belongsToSite("https://notx.com/a", "sc-domain:x.com"), "도메인 속성은 하위 도메인까지, 접미 우연 일치는 제외");

  // 타 채널 URL이 매칭표에 섞여 있어도 각 행은 자기 URL로만 붙고, 없으면 null(무해).
  const merged = aggregateRows([
    { date: "2026-10-05", pageUrl: `${B}2026/10/guide.html?m=1`, query: "q", clicks: 1, impressions: 3, ctr: 0.3, position: 4 },
    { date: "2026-10-05", pageUrl: `${T}12`, query: "q", clicks: 0, impressions: 5, ctr: 0, position: 9 },
  ]);
  const attached = attachJobIds(merged, new Map([[`${A}2026/09/x.html`, "job-a"], [`${B}2026/10/guide.html`, "job-b"]]));
  assert(attached[0].jobId === "job-b", "TKM 글은 자기 job에 붙는다");
  assert(attached[1].jobId === null, "매칭표에 없는 티스토리 글은 null로 비켜 간다");
  console.log("✅ 다중 속성 - 목록 해석·단일 폴백·소속 판정·타 채널 job 매칭 무해");
}

// --- 8b. Korea Plain 맞춤 도메인 전환(2026-10-28) - 새 속성 소속·두 호스트 job 매칭·주간 리포트 이어 붙이기 ----------
{
  const OLD = "https://thekoreamanual.blogspot.com";
  const NEW = "https://www.koreaplain.com";
  assert(belongsToSite(`${NEW}/2026/10/a.html`, "sc-domain:koreaplain.com"), "도메인 속성은 www 글을 포함");
  assert(belongsToSite("https://koreaplain.com/", "sc-domain:koreaplain.com"), "도메인 속성은 apex도 포함");
  assert(belongsToSite(`${NEW}/2026/10/a.html`, `${NEW}/`), "URL 접두어 속성");
  assert(!belongsToSite(`${OLD}/2026/10/a.html`, "sc-domain:koreaplain.com") && !belongsToSite(`${OLD}/2026/10/a.html`, `${NEW}/`), "옛 blogspot 주소는 새 속성 밖");
  assert(siteLabel("sc-domain:koreaplain.com") === "koreaplain.com" && siteLabel(`${NEW}/`) === "www.koreaplain.com", "표시 이름");

  // publications가 옛 주소로 남아 있어도(전환 전) 새 주소 행이 같은 job에 붙고, 새 주소로 바뀐 뒤에도 옛 행이 붙는다.
  const rows = aggregateRows([
    { date: "2026-10-20", pageUrl: `${OLD}/2026/10/a.html`, query: "q", clicks: 1, impressions: 3, ctr: 0.3, position: 4 },
    { date: "2026-10-30", pageUrl: `${NEW}/2026/10/a.html`, query: "q", clicks: 2, impressions: 5, ctr: 0.4, position: 3 },
    { date: "2026-10-30", pageUrl: "https://wooahpapa.tistory.com/12", query: "q", clicks: 0, impressions: 1, ctr: 0, position: 9 },
  ]);
  for (const stored of [`${OLD}/2026/10/a.html`, `${NEW}/2026/10/a.html`]) {
    const attached = attachJobIds(rows, withTkmAliases(new Map([[stored, "job-a"], ["https://wooahpapa.tistory.com/12", "job-t"]])));
    assert(attached[0].jobId === "job-a" && attached[1].jobId === "job-a", `두 호스트 모두 같은 job (${stored})`);
    assert(attached[2].jobId === "job-t", "티스토리 매칭 그대로");
  }
  const aliased = withTkmAliases(new Map([[`${NEW}/x.html`, "j1"], [`${OLD}/x.html`, "j2"]]));
  assert(aliased.get(`${OLD}/x.html`) === "j2" && aliased.get(`${NEW}/x.html`) === "j1", "이미 있는 키는 덮어쓰지 않는다");

  // 주간 리포트: 도메인 속성 이름(koreaplain.com)에 www 행과 전환 전 blogspot 행이 함께 모인다.
  const perf = (date: string, url: string, clicks: number) => ({ date, page_url: url, query: "q", clicks, impressions: clicks * 10, position: 5 });
  const weeks = buildWeeklyReport(
    [perf("2026-10-27", `${OLD}/a.html`, 1), perf("2026-10-30", `${NEW}/a.html`, 2), perf("2026-10-30", "https://wooahpapa.tistory.com/1", 3), perf("2026-10-30", "https://other.example/1", 9)],
    "2026-11-01",
    ["koreaplain.com", "wooahpapa.tistory.com"]
  );
  const kp = weeks.find((week) => week.site === "koreaplain.com")!;
  assert(kp.current.clicks === 3, `새 속성에 옛·새 행 합산 (${kp.current.clicks})`);
  assert(weeks.find((week) => week.site === "wooahpapa.tistory.com")!.current.clicks === 3 && weeks.length === 2, "다른 속성 분리·목록 밖 제외");
  const transitional = buildWeeklyReport([perf("2026-10-27", `${OLD}/a.html`, 1)], "2026-11-01", ["thekoreamanual.blogspot.com"]);
  assert(transitional[0].current.clicks === 1, "변수 바꾸기 전(blogspot 속성)에는 옛 행이 그 속성에 그대로");
  console.log("✅ 맞춤 도메인 - 새 속성 소속·두 호스트 job 매칭·주간 리포트 연속");
}

// --- 9. 주간 리포트 - 추이·축적 중 분기·경보·속성 분리 ----------------------------------------
{
  const A = "https://a.blogspot.com/p1.html";
  const T = "https://t.tistory.com/1";
  const mk = (date: string, page_url: string, clicks: number, impressions = clicks * 10): PerfRow =>
    ({ date, page_url, query: "q" + (clicks % 3), clicks, impressions, position: 5 });
  const end = "2026-10-20";
  const days = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => {
    const d = new Date("2026-10-20T00:00:00Z"); d.setUTCDate(d.getUTCDate() - (to - i)); return d.toISOString().slice(0, 10);
  });

  // A: 14일 이상, 전주 20/일 → 이번 주 2/일(급락). T: 3일치만.
  const rows: PerfRow[] = [
    ...days(0, 13).map((d, i) => mk(d, A, i < 7 ? 20 : 2)),
    ...days(0, 2).map((d) => mk(d, T, 1)),
  ];
  const weeks = buildWeeklyReport(rows, end, ["a.blogspot.com", "t.tistory.com", "empty.example"]);
  const a = weeks.find((w) => w.site === "a.blogspot.com")!;
  const t = weeks.find((w) => w.site === "t.tistory.com")!;
  const e = weeks.find((w) => w.site === "empty.example")!;

  assert(siteOf(A) === "a.blogspot.com", "호스트가 속성");
  assert(!a.accumulating && a.previous.clicks === 140 && a.current.clicks === 14, `주 합계 (${a.previous.clicks}/${a.current.clicks})`);
  assert(a.alerts.length === 1 && a.alerts[0].includes("급락"), "클릭 급락 경보");
  assert(t.accumulating && t.alerts.length === 0, "3일치는 축적 중, 경보 없음");
  assert(e.accumulating && e.current.clicks === 0, "데이터 없는 속성도 항목은 있다");
  assert(buildSiteMessage(t, end).includes("축적 중") && !buildSiteMessage(t, end).includes("(전주"), "축적 중이면 추이 생략");
  assert(buildSiteMessage(a, end).includes("<b>⚠") === false && buildSiteMessage(a, end).includes("⚠️ <b>클릭 급락"), "경보는 굵게");
  assert(buildSiteMessage(e, end).includes("노출 기록이 없습니다"), "빈 속성 문구");
  // 목록에서 빠진(폐쇄한) 속성의 과거 행은 리포트에 나오지 않는다.
  const closed = buildWeeklyReport([...rows, mk("2026-10-19", "https://closed.blogspot.com/x.html", 5)], end, ["a.blogspot.com", "t.tistory.com"]);
  assert(!closed.some((w) => w.site === "closed.blogspot.com") && closed.length === 2, "목록 밖 호스트 제외");
  console.log("✅ 주간 리포트 - 추이·축적 중 분기·경보·속성 분리");
}

// --- 10. GA4 응답 매핑 - 날짜 형식·깨진 행 격리 -------------------------------------------------
{
  const rows = mapGa4Rows({
    rows: [
      { dimensionValues: [{ value: "20261008" }, { value: "Organic Search" }], metricValues: [{ value: "3" }, { value: "2" }, { value: "7" }] },
      { dimensionValues: [{ value: "bad" }, { value: "Direct" }], metricValues: [{ value: "1" }, { value: "1" }, { value: "1" }] },
      { dimensionValues: [{ value: "20261008" }], metricValues: [] },
    ],
  });
  assert(rows.length === 1, `정상 행만 남는다 (${rows.length})`);
  assert(rows[0].date === "2026-10-08" && rows[0].channelGroup === "Organic Search", "날짜 YYYY-MM-DD 변환");
  assert(rows[0].sessions === 3 && rows[0].totalUsers === 2 && rows[0].pageViews === 7, "지표 매핑");
  assert(mapGa4Rows({}).length === 0, "rows 없으면 빈 배열(데이터 없음)");
  console.log("✅ GA4 응답 매핑 - 날짜 변환·깨진 행 격리");
}

// --- 11. URL Inspection 일시 오류 재시도 - 500 한 번은 넘어간다 ---------------------------------
{
  // 2026-11-01 실측: 티스토리 글 1건이 500("Internal error encountered")으로 떨어졌다. URL
  // 문제가 아니라 구글 쪽 일시 오류라 다시 물으면 통한다 - 그걸 "검사 실패"로 보고하면 안 된다.
  const { generateKeyPairSync } = await import("node:crypto");
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const serviceAccountJson = JSON.stringify({ client_email: "a@b.iam.gserviceaccount.com", private_key: pem });

  const reply = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

  const makeClient = (inspectReplies: Response[]) => {
    const calls: string[] = [];
    const fetchImpl = (async (input: unknown) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("oauth2.googleapis.com")) return reply({ access_token: "tok", expires_in: 3600 });
      return inspectReplies.shift() ?? reply({ error: { message: "replies 소진" } }, 500);
    }) as unknown as typeof fetch;
    const client = new SearchConsoleClient({
      serviceAccountJson,
      siteUrl: "https://wooahpapa.tistory.com/",
      fetchImpl,
      retryDelayMs: 0,
    });
    return { client, calls };
  };

  const indexed = { inspectionResult: { indexStatusResult: { verdict: "PASS", coverageState: "Submitted and indexed" } } };

  const transient = makeClient([reply({ error: { message: "Internal error encountered." } }, 500), reply(indexed)]);
  const recovered = await transient.client.inspectUrl("https://wooahpapa.tistory.com/entry/a");
  assert(recovered.ok, "500 뒤 재시도가 성공하면 ok여야 한다");
  assert(recovered.ok && recovered.data.coverageState === "Submitted and indexed", "재시도 응답을 돌려줘야 한다");
  const inspectCalls = transient.calls.filter((u) => u.includes("urlInspection")).length;
  assert(inspectCalls === 2, `inspect를 두 번만 불러야 한다 (${inspectCalls})`);

  // 영구 오류(403 소유권 미확인)는 다시 묻지 않는다 - 할당량만 쓴다.
  const permanent = makeClient([reply({ error: { message: "You do not own this site" } }, 403)]);
  const refused = await permanent.client.inspectUrl("https://example.com/x");
  assert(!refused.ok, "403은 실패로 남아야 한다");
  const permanentCalls = permanent.calls.filter((u) => u.includes("urlInspection")).length;
  assert(permanentCalls === 1, `403은 한 번만 물어야 한다 (${permanentCalls})`);

  console.log("✅ URL Inspection 재시도 - 500은 한 번 더, 403은 그대로 실패");
}

// --- 12. 병렬 점검 - 순서가 섞이지 않는다 -------------------------------------------------------
{
  // 색인 점검은 호출을 6개씩 병렬로 돌린다(구글 응답이 호출당 6.5초라 순차로는 타임아웃).
  // 결과를 주소와 짝지어 보고하므로 **입력 순서가 유지돼야** 엉뚱한 글에 상태가 붙지 않는다.
  const order = ["a", "b", "c", "d", "e", "f", "g"];
  const out = await mapWithConcurrency(order, 6, async (item, index) => {
    await new Promise((resolve) => setTimeout(resolve, (order.length - index) * 2));
    return item.toUpperCase();
  });
  assert(out.join("") === "ABCDEFG", `입력 순서를 유지해야 한다 (${out.join("")})`);
  console.log("✅ 병렬 점검 - 늦게 끝난 호출이 앞자리를 밀어내지 않는다");
}

// --- 13. 속성 → 트랙 매핑, 트랙별 봇 발송 -----------------------------------------------------
{
  // 세 채널: GSC 속성 문자열·표시 이름(siteLabel)·GA4 라벨 모두 같은 트랙으로.
  assert(trackOfSite("sc-domain:koreaplain.com") === "kscene", "koreaplain 도메인 속성 → 사용설명서");
  assert(trackOfSite("https://www.koreaplain.com/") === "kscene" && trackOfSite("koreaplain.com") === "kscene", "URL·표시 이름도 사용설명서");
  assert(trackOfSite("https://wooahpapa.tistory.com/") === "social" && trackOfSite("wooahpapa.tistory.com") === "social", "티스토리 → 사회");
  assert(isSilsokSite("sc-domain:silsokmoney.com") && isSilsokSite("https://silsok-note.pages.dev/"), "silsok 호스트 판별");
  assert(trackOfSite("sc-domain:silsokmoney.com") === "social" && trackOfSite("https://silsokmoney.com/") === "social", "silsokmoney → 사회 봇");
  assert(trackOfSite("https://blog.naver.com/whyissuenow") === "entertainment", "네이버 → 엔터(자리만 있다)");
  assert(trackOfSite("tkm") === "kscene" && trackOfSite("tistory") === "social", "GA4 라벨");
  assert(trackOfSite("silsok") === "social", "GA4 라벨 silsok");
  // 옛 blogspot 주소(2026-10-28 전환 전 과거 데이터)도 같은 트랙.
  assert(trackOfSite("https://thekoreamanual.blogspot.com/") === "kscene" && trackOfSite("thekoreamanual.blogspot.com") === "kscene", "옛 blogspot → 사용설명서");
  // 모르는 속성·읽을 수 없는 값은 null(호출자가 기본 봇 + 경고).
  assert(trackOfSite("sc-domain:unknown.example") === null && trackOfSite("") === null, "모르는 속성은 null");
  assert(trackOfSite("https://nottistory.com/") === null && trackOfSite("evil-koreaplain.com") === null, "접미 우연 일치는 제외");

  // 발송 분기 - 발송 함수를 주입한다(실제 텔레그램으로 보내지 않는다).
  const quiet = { log: () => {}, warn: (m: string) => warns.push(m), error: (m: string) => errors.push(m) } as unknown as Console;
  const warns: string[] = [];
  const errors: string[] = [];
  const sentTo: { track: Track; text: string }[] = [];
  const send = async (track: Track, messages: { text: string }[]): Promise<void> => {
    for (const m of messages) sentTo.push({ track, text: m.text });
  };

  const ok = await sendMessagesByTrack(
    [
      { siteUrl: "sc-domain:koreaplain.com", text: "K" },
      { siteUrl: "https://wooahpapa.tistory.com/", text: "S" },
    ],
    send,
    quiet
  );
  assert(ok.sent === 2 && ok.failed === 0, "둘 다 나간다");
  assert(sentTo.map((x) => `${x.track}:${x.text}`).join("|") === "kscene:K|social:S", `서로 다른 봇으로 간다 (${sentTo.map((x) => x.track)})`);
  assert(warns.length === 0, "알려진 속성은 경고 없음");

  // 모르는 속성: 버리지 않고 기본 봇(엔터)으로 + "트랙 미상" 경고.
  sentTo.length = 0;
  const unknown = await sendMessagesByTrack([{ siteUrl: "sc-domain:new-blog.example", text: "N" }], send, quiet);
  assert(unknown.sent === 1 && sentTo.map((x) => x.track).join("|") === "entertainment", "모르는 속성은 기본 봇으로");
  const warnLines = warns.slice();
  assert(warnLines.length === 1 && warnLines[0].includes("트랙 미상") && warnLines[0].includes("new-blog.example"), "트랙 미상 경고 한 줄");

  // 한쪽 발송이 던져도 다른 쪽은 간다.
  sentTo.length = 0;
  const flaky = async (track: Track, messages: { text: string }[]): Promise<void> => {
    if (track === "kscene") throw new Error("boom");
    return send(track, messages);
  };
  const partial = await sendMessagesByTrack(
    [
      { siteUrl: "sc-domain:koreaplain.com", text: "K" },
      { siteUrl: "https://wooahpapa.tistory.com/", text: "S" },
    ],
    flaky,
    quiet
  );
  assert(partial.sent === 1 && partial.failed === 1, "하나 실패·하나 성공");
  const sentTracks: string[] = sentTo.map((x) => x.track);
  assert(sentTracks.join("|") === "social", "실패 뒤에도 사회 봇 발송은 계속된다");
  assert(errors.length === 1 && errors[0].includes("boom"), "실패는 로그에 남는다");

  // forceTrack 옵션: 모든 속성을 지정된 봇(예: social)으로 경고 없이 통합 발송한다.
  sentTo.length = 0;
  warns.length = 0;
  const forced = await sendMessagesByTrack(
    [
      { siteUrl: "sc-domain:koreaplain.com", text: "K" },
      { siteUrl: "sc-domain:silsokmoney.com", text: "M" },
      { siteUrl: "https://wooahpapa.tistory.com/", text: "T" },
    ],
    send,
    quiet,
    { forceTrack: "social" }
  );
  assert(forced.sent === 3 && forced.failed === 0, "강제 트랙 3건 모두 성공");
  assert(
    sentTo.map((x) => `${x.track}:${x.text}`).join("|") === "social:K|social:M|social:T",
    `모든 속성이 social 봇으로 통합 발송돼야 한다 (${sentTo.map((x) => x.track).join(",")})`
  );
  assert(warns.length === 0, "forceTrack 사용 시 경고 없음");
  console.log("✅ 속성→트랙 매핑·트랙별 봇 발송 - 3채널·옛 blogspot·미상(기본 봇+경고)·부분 실패·forceTrack");
}

// --- 14. sitemap-index / sitemap.xml URL 수집 -------------------------------------------------
{
  const parsed = extractLocUrls(`<urlset><url><loc>https://silsokmoney.com/a/?x=1&amp;y=2</loc></url><url><loc>https://silsokmoney.com/a/?x=1&amp;y=2</loc></url></urlset>`);
  assert(parsed.length === 1 && parsed[0] === "https://silsokmoney.com/a/?x=1&y=2", "엔티티 디코딩 + 중복 제거");

  const fixtures: Record<string, string> = {
    "https://silsokmoney.com/sitemap-index.xml": `<sitemapindex><sitemap><loc>https://silsokmoney.com/sitemap-0.xml</loc></sitemap></sitemapindex>`,
    "https://silsokmoney.com/sitemap-0.xml": `<urlset><url><loc>https://silsokmoney.com/calculators/</loc></url><url><loc>https://silsokmoney.com/posts/a/</loc></url></urlset>`,
  };
  const fakeFetch = async (url: string) => ({
    ok: url in fixtures,
    status: url in fixtures ? 200 : 404,
    text: async () => fixtures[url] ?? "",
  });

  const urls = await fetchSitemapUrls("https://silsokmoney.com", fakeFetch);
  assert(
    urls.join("|") === "https://silsokmoney.com/|https://silsokmoney.com/calculators/|https://silsokmoney.com/posts/a/",
    `sitemap-index 재귀 수집 실패 (${urls.join("|")})`
  );

  const fallback = await fetchSitemapUrls("https://empty.example", async () => ({ ok: false, status: 404, text: async () => "" }));
  assert(fallback.length === 1 && fallback[0] === "https://empty.example/", "실패 시 홈 URL 폴백");
  console.log("✅ sitemap-index 재귀 수집·엔티티 디코딩·폴백 검증");
}

console.log("\n🎉 성과 수집 로직 테스트 통과");
