// NAVER API HUB(https://naverapihub.apigw.ntruss.com) 공통 HTTP/인증 모듈.
// NAVER Cloud Platform의 API Gateway(NCP APIGW) 인증 방식을 사용하며,
// 구형 NAVER Developers Open API(openapi.naver.com, X-Naver-Client-Id 헤더 방식)와는 다르다.
// 뉴스/블로그/웹문서 검색, 검색어트렌드 등 모든 Naver API 호출이 이 모듈을 거친다.
// credential(NAVER_CLIENT_ID / NAVER_CLIENT_SECRET)은 절대 로그로 출력하지 않는다.

// NAVER API HUB 공식 base URL. 모든 provider가 이 상수를 기준으로 endpoint 경로를 구성한다.
export const NAVER_API_HUB_BASE_URL = "https://naverapihub.apigw.ntruss.com";

export type NaverCredentials = {
  clientId: string;
  clientSecret: string;
};

export function getNaverCredentials(): NaverCredentials {
  const clientId = process.env.NAVER_CLIENT_ID;
  const clientSecret = process.env.NAVER_CLIENT_SECRET;

  if (!clientId || !clientSecret) {
    throw new Error(
      "Missing NAVER_CLIENT_ID or NAVER_CLIENT_SECRET. Copy .env.example to .env and fill in your Naver API HUB credentials."
    );
  }

  return { clientId, clientSecret };
}

// NAVER API HUB(NCP APIGW) 인증 헤더. 구형 X-Naver-Client-Id/Secret 헤더는 사용하지 않는다.
function buildNaverHeaders(
  credentials: NaverCredentials,
  extra?: Record<string, string>
): Record<string, string> {
  return {
    "X-NCP-APIGW-API-KEY-ID": credentials.clientId,
    "X-NCP-APIGW-API-KEY": credentials.clientSecret,
    ...extra,
  };
}

// 응답 본문에는 credential이 포함되지 않지만, 안전을 위해 에러 메시지에는 상태 코드/경로만 남긴다.
async function handleNaverResponse<T>(response: Response, path: string): Promise<T> {
  if (!response.ok) {
    // Naver 오류 응답은 보통 { errorMessage, errorCode } JSON을 포함한다. 진단을 돕기 위해 본문을 함께 남기되,
    // credential 값은 응답 본문에 포함되지 않으므로 그대로 노출해도 안전하다.
    const bodyText = await response.text().catch(() => "");
    throw new Error(
      `Naver API request failed: ${response.status} ${response.statusText} (${path})${
        bodyText ? ` - ${bodyText}` : ""
      }`
    );
  }
  return (await response.json()) as T;
}

export type NaverGetJsonOptions = {
  params?: Record<string, string | number | undefined>;
};

// ---------- 검색 API 규격(2027-01-25 16:00 KST 시행) ----------
//
// NAVER Cloud 공지(2026-12): NAVER API HUB 검색 API 전체에 아래 제한이 걸린다. 넘기면 오류가 난다.
// - display 최대 20, start 최대 181 → 검색어당 최대 200건
// - sort=date(최신순) 미제공
// - 응답 total 최대 200
// - 앱당 일 5,000회 · 초당 20회(우리 사용량은 하루 수백~1천여 회, 호출이 순차라 초당 한도에 닿지 않는다)
// - 지역 검색(local)은 변경 없음
//
// 호출하는 쪽을 규격에 맞게 고쳤지만, 놓친 곳이 오류로 죽지 않도록 naverGetJson이 검색 경로의
// 파라미터를 마지막으로 한 번 더 맞춘다(normalizeNaverSearchParams). 맞춘 일이 있으면 경로당 한 번 경고를 남긴다.

/** 검색 API display 상한. */
export const NAVER_SEARCH_MAX_DISPLAY = 20;
/** 검색 API start 상한. */
export const NAVER_SEARCH_MAX_START = 181;
/** 검색어당 받을 수 있는 최대 문서 수(start 181 + display 20 - 1). */
export const NAVER_SEARCH_MAX_RESULTS = 200;
/** 응답 total 상한. 이 값이면 "200건 이상"일 수 있다. */
export const NAVER_SEARCH_TOTAL_CAP = 200;

const NAVER_SEARCH_PATH_PREFIX = "/search/v1/";
const NAVER_SEARCH_EXEMPT_PATHS = new Set(["/search/v1/local"]);

/** 검색 API 경로인지(지역 검색 제외). DataLab(/search-trend/...)은 해당하지 않는다. */
export function isNaverSearchPath(pathname: string): boolean {
  return pathname.startsWith(NAVER_SEARCH_PATH_PREFIX) && !NAVER_SEARCH_EXEMPT_PATHS.has(pathname);
}

export type NaverSearchParamAdjustment = "display" | "start" | "sort";

/**
 * 검색 경로의 파라미터를 2027-01-25 규격 안으로 맞춘다. 검색 경로가 아니면 그대로 돌려준다.
 * - display > 20 → 20
 * - start > 181 → 181
 * - sort=date → sim(최신순 미제공)
 */
export function normalizeNaverSearchParams(
  pathname: string,
  params: Record<string, string | number | undefined>
): { params: Record<string, string | number | undefined>; adjusted: NaverSearchParamAdjustment[] } {
  if (!isNaverSearchPath(pathname)) return { params, adjusted: [] };
  const next = { ...params };
  const adjusted: NaverSearchParamAdjustment[] = [];

  const display = Number(next.display);
  if (next.display !== undefined && Number.isFinite(display) && display > NAVER_SEARCH_MAX_DISPLAY) {
    next.display = NAVER_SEARCH_MAX_DISPLAY;
    adjusted.push("display");
  }
  const start = Number(next.start);
  if (next.start !== undefined && Number.isFinite(start) && start > NAVER_SEARCH_MAX_START) {
    next.start = NAVER_SEARCH_MAX_START;
    adjusted.push("start");
  }
  if (next.sort === "date") {
    next.sort = "sim";
    adjusted.push("sort");
  }
  return { params: next, adjusted };
}

const warnedAdjustments = new Set<string>();

// 뉴스/블로그/웹문서 검색 등 GET + query string 기반 API 호출용 wrapper.
export async function naverGetJson<T>(
  url: string,
  options: NaverGetJsonOptions = {}
): Promise<T> {
  const credentials = getNaverCredentials();
  const target = new URL(url);

  const normalized = normalizeNaverSearchParams(target.pathname, options.params ?? {});
  if (normalized.adjusted.length > 0) {
    const key = `${target.pathname}:${normalized.adjusted.join(",")}`;
    if (!warnedAdjustments.has(key)) {
      warnedAdjustments.add(key);
      console.warn(
        `⚠️ naverGetJson: ${target.pathname} 파라미터를 검색 API 규격에 맞췄다(${normalized.adjusted.join(", ")}) - 호출처를 고쳐야 한다`
      );
    }
  }

  for (const [key, value] of Object.entries(normalized.params)) {
    if (value === undefined) continue;
    target.searchParams.set(key, String(value));
  }

  const response = await fetch(target, {
    method: "GET",
    headers: buildNaverHeaders(credentials),
  });

  return handleNaverResponse<T>(response, target.pathname);
}

export type NaverSearchPageResponse<TItem> = { total?: number; items?: TItem[] };

/**
 * 검색 결과를 `wanted`건까지 20건씩 페이지를 넘겨 받는다(display 20 규격 대응). 최대 200건.
 * 한 페이지가 20건보다 적게 오면(결과 끝) 거기서 멈춘다. 첫 페이지 실패는 던지고, 뒤 페이지 실패는
 * 그때까지 받은 것으로 끝낸다.
 */
export async function naverSearchItems<TItem>(
  url: string,
  params: { query: string; sort?: "sim" } & Record<string, string | number | undefined>,
  wanted: number,
  options: { requestDelayMs?: number } = {}
): Promise<TItem[]> {
  const limit = Math.max(1, Math.min(NAVER_SEARCH_MAX_RESULTS, Math.floor(wanted)));
  const items: TItem[] = [];
  for (let start = 1; start <= NAVER_SEARCH_MAX_START && items.length < limit; start += NAVER_SEARCH_MAX_DISPLAY) {
    const display = Math.min(NAVER_SEARCH_MAX_DISPLAY, limit - items.length);
    if (start > 1 && options.requestDelayMs && options.requestDelayMs > 0) await sleep(options.requestDelayMs);
    let page: TItem[];
    try {
      const body = await naverGetJson<NaverSearchPageResponse<TItem>>(url, {
        params: { ...params, display, start: start > 1 ? start : undefined },
      });
      page = body.items ?? [];
    } catch (error) {
      if (start === 1) throw error;
      break;
    }
    items.push(...page);
    if (page.length < display) break;
  }
  return items;
}

// 검색어트렌드(DataLab) 등 POST + JSON body 기반 API 호출용 wrapper.
export async function naverPostJson<T>(url: string, body: unknown): Promise<T> {
  const credentials = getNaverCredentials();

  const response = await fetch(url, {
    method: "POST",
    headers: buildNaverHeaders(credentials, { "Content-Type": "application/json" }),
    body: JSON.stringify(body),
  });

  return handleNaverResponse<T>(response, new URL(url).pathname);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Naver 검색 API는 매칭된 검색어를 <b>...</b>로 감싸고 일부 문자를 HTML entity로 반환한다.
export function stripNaverMarkup(text: string): string {
  const withoutTags = text.replace(/<\/?b>/gi, "");
  return withoutTags
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

// 뉴스 검색 pubDate (RFC 822 형식, 예: "Mon, 26 Sep 2016 07:50:00 +0900")를 ISO 문자열로 변환.
export function parseRfc822Date(pubDate: string): string | undefined {
  const parsed = new Date(pubDate);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
}

// 블로그 검색 postdate (yyyyMMdd 형식, 예: "20241231")를 ISO 문자열로 변환.
export function parseCompactDate(compactDate: string): string | undefined {
  const match = /^(\d{4})(\d{2})(\d{2})$/.exec(compactDate);
  if (!match) return undefined;

  const [, year, month, day] = match;
  const parsed = new Date(`${year}-${month}-${day}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
}
