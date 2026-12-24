// 네이버 뉴스·블로그 검색으로 "최근 N시간 창" 문서를 모으는 공통 헬퍼(2026-11-25, 2026-12-24 개정).
//
// 왜: 엔터 키워드 수집(18:00 KST 1회)은 검색어마다 sort=date 최신 10건만 가져왔다. "캐스팅" 같은
// 검색어는 18시 직전 몇 분 사이 기사 10건만 잡고, 그날 오전·오후에 나온 캐스팅·공개일 확정·예고편
// 공개 기사를 놓쳤다(수지 '현혹' 공개일 확정 Top 10 탈락, '천천히 강렬하게' 예고편 공개 수집 0건).
// 사용자 지시(2026-11-25): "18시 직전 10분보다 그날 하루 종일 가장 이슈가 되었던 뉴스를 찾자."
//
// **2026-12-24 개정 - 네이버 검색 API 규격 변경(2027-01-25 16:00 KST 시행) 대응.**
// display 최대 20 · start 최대 181(검색어당 200건) · sort=date 미제공이 된다. 옛 설계는 최신순으로
// 받다가 창 밖 문서가 처음 나오면 멈췄는데, 최신순이 없으면 그 판정이 성립하지 않는다(정확도순에서는
// 오래된 글이 첫 쪽에도 섞인다). 그래서 지금은:
// - sort=sim, display=20으로 start=1, 21, 41 ... 181까지(최대 10쪽 · 200건) 받는다.
// - 창 판정은 **멈출 근거가 아니라 거르는 기준**이다 - 창 밖 문서는 버리고 계속 넘긴다.
// - 대신 **연속 `staleStopPages`쪽(기본 2)에 창 안 문서가 한 건도 없으면** 그 검색어는 멈춘다
//   (stopReason "window"). 정확도순 뒤쪽이 통째로 옛 글이면 더 넘겨도 호출만 쓴다.
// - 검색어당 상한(maxDocs, 최대 200)·전체 호출 예산(NaverCallBudget)에서도 멈춘다.
// - **앞쪽 legacyKeepCount건(기본 10)은 창과 무관하게 남긴다** - 문서가 적은 시드의 커버리지 보존.
//   그 바깥의 7일 컷은 collectNaverCandidates의 dropStaleRawKeywords가 그대로 맡는다.
// - 날짜를 모르는 문서("unknown")는 버리지 않고, 멈출 근거로도 쓰지 않는다(창 안처럼 센다).
//
// 넓은 시드("넷플릭스" 등)는 하루치 기사가 200건을 넘으므로 이제 하루를 다 담지 못한다 - 정확도 상위
// 200건 중 창 안 문서만 남는다. 규격상 더 받을 방법이 없다.
//
// 웹문서(webkr)는 날짜가 없어 이 헬퍼를 쓰지 않는다(기존대로 10건).

import { NAVER_SEARCH_MAX_DISPLAY, NAVER_SEARCH_MAX_RESULTS, NAVER_SEARCH_MAX_START, sleep } from "./naverClient.js";

export { NAVER_SEARCH_MAX_DISPLAY, NAVER_SEARCH_MAX_RESULTS, NAVER_SEARCH_MAX_START };
/** 연속으로 이만큼의 쪽에 창 안 문서가 없으면 그 검색어를 멈춘다. */
export const DEFAULT_STALE_STOP_PAGES = 2;
/** 창과 무관하게 남기는 앞쪽 문서 수 = 창 도입 전 displayPerQuery 기본값. */
export const DEFAULT_LEGACY_KEEP_COUNT = 10;

/** 창 판정. "unknown"은 날짜를 읽지 못한 경우다. */
export type WindowVerdict = "in" | "out" | "unknown";

export type DailyWindowStopReason = "window" | "exhausted" | "cap" | "startLimit" | "budget" | "pageError";

/**
 * 뉴스·블로그 페이지네이션이 함께 쓰는 호출 예산. **첫 페이지는 항상 보장**하고(기존 커버리지 유지),
 * 추가 페이지만 예산 안에서 허용한다. 첫 페이지 몫은 미리 예약해 두어, 앞 검색어가 예산을 다 써서
 * 뒤 검색어가 첫 페이지조차 못 받는 일이 없게 한다.
 */
export class NaverCallBudget {
  readonly maxCalls: number;
  private reservedFirstPages: number;
  private usedCalls = 0;
  private deniedExtraPages = 0;

  constructor(maxCalls: number, reservedFirstPages: number) {
    this.maxCalls = maxCalls;
    this.reservedFirstPages = Math.max(0, reservedFirstPages);
  }

  /** 첫 페이지 호출. 예산과 무관하게 항상 허용한다. */
  consumeFirstPage(): void {
    this.usedCalls++;
    if (this.reservedFirstPages > 0) this.reservedFirstPages--;
  }

  /** 추가 페이지 호출. 남은 첫 페이지 예약분을 침범하면 거절한다. */
  tryConsumeExtraPage(): boolean {
    if (this.usedCalls + this.reservedFirstPages + 1 > this.maxCalls) {
      this.deniedExtraPages++;
      return false;
    }
    this.usedCalls++;
    return true;
  }

  get used(): number {
    return this.usedCalls;
  }

  get denied(): number {
    return this.deniedExtraPages;
  }
}

export type PaginateUntilWindowOptions<T> = {
  /** (start, display) 페이지 한 장을 받는다. sort=sim 고정은 호출자 몫이다. */
  fetchPage: (start: number, display: number) => Promise<T[]>;
  verdict: (item: T) => WindowVerdict;
  /** 검색어당 받을 최대 문서 수(위치 기준). 규격상 200을 넘지 못한다. */
  maxDocs: number;
  legacyKeepCount?: number;
  /** 연속 몇 쪽에 창 안 문서가 없으면 멈출지. 기본 DEFAULT_STALE_STOP_PAGES. */
  staleStopPages?: number;
  budget?: NaverCallBudget;
  /** 추가 페이지 사이 지연(ms). rate limit 보호. */
  requestDelayMs?: number;
};

export type PaginateUntilWindowResult<T> = {
  items: T[];
  pages: number;
  /** 받은 문서 수(창 밖으로 버린 것 포함). */
  fetched: number;
  /** 창 밖이라 버린 문서 수(legacyKeepCount 안쪽은 버리지 않으므로 세지 않는다). */
  droppedOutOfWindow: number;
  stopReason: DailyWindowStopReason;
  /** 추가 페이지가 실패해 그때까지 받은 것으로 끝낸 경우의 오류. */
  pageError?: string;
};

/**
 * 창이 찰 때까지 페이지를 넘긴다. **첫 페이지 실패는 그대로 던진다**(provider의 기존 검색어 단위
 * 실패 처리를 따른다). 추가 페이지 실패는 그때까지 받은 문서로 끝낸다 - 하루치 중 뒤쪽 일부를
 * 잃는 쪽이 검색어 전체를 잃는 것보다 낫다.
 */
export async function paginateUntilWindow<T>(
  options: PaginateUntilWindowOptions<T>
): Promise<PaginateUntilWindowResult<T>> {
  const legacyKeepCount = options.legacyKeepCount ?? DEFAULT_LEGACY_KEEP_COUNT;
  const maxDocs = Math.max(1, Math.min(NAVER_SEARCH_MAX_RESULTS, Math.floor(options.maxDocs)));
  const staleStopPages = Math.max(1, Math.floor(options.staleStopPages ?? DEFAULT_STALE_STOP_PAGES));
  const items: T[] = [];
  let fetched = 0;
  let pages = 0;
  let droppedOutOfWindow = 0;
  let stalePages = 0;
  let start = 1;

  for (;;) {
    const display = Math.min(NAVER_SEARCH_MAX_DISPLAY, maxDocs - fetched);

    if (pages > 0) {
      if (options.budget && !options.budget.tryConsumeExtraPage()) {
        return { items, pages, fetched, droppedOutOfWindow, stopReason: "budget" };
      }
      if (options.requestDelayMs && options.requestDelayMs > 0) await sleep(options.requestDelayMs);
    } else {
      options.budget?.consumeFirstPage();
    }

    let page: T[];
    try {
      page = await options.fetchPage(start, display);
    } catch (error) {
      if (pages === 0) throw error;
      const message = error instanceof Error ? error.message : String(error);
      return { items, pages, fetched, droppedOutOfWindow, stopReason: "pageError", pageError: message };
    }
    pages++;

    let inWindowOnPage = 0;
    page.forEach((item, index) => {
      const position = fetched + index;
      const verdict = options.verdict(item);
      // 날짜를 모르는 문서는 멈출 근거로 쓰지 않는다 - 창 밖이 아닌 것은 전부 "창 안 쪽"으로 센다.
      if (verdict !== "out") inWindowOnPage++;
      if (verdict !== "out" || position < legacyKeepCount) {
        items.push(item);
      } else {
        droppedOutOfWindow++;
      }
    });
    fetched += page.length;
    stalePages = inWindowOnPage === 0 ? stalePages + 1 : 0;

    if (page.length < display) return { items, pages, fetched, droppedOutOfWindow, stopReason: "exhausted" };
    if (fetched >= maxDocs) return { items, pages, fetched, droppedOutOfWindow, stopReason: "cap" };
    if (stalePages >= staleStopPages) return { items, pages, fetched, droppedOutOfWindow, stopReason: "window" };

    const nextStart = start + display;
    if (nextStart > NAVER_SEARCH_MAX_START) {
      return { items, pages, fetched, droppedOutOfWindow, stopReason: "startLimit" };
    }
    start = nextStart;
  }
}

// ---------- 창 판정 ----------

const HOUR_MS = 60 * 60 * 1000;
const KST_OFFSET_MS = 9 * HOUR_MS;

/** 뉴스 pubDate(RFC 822) 판정. 미래 시각(시차·오기재)은 창 안으로 본다. */
export function newsWindowVerdict(pubDate: string | undefined, now: Date, windowHours: number): WindowVerdict {
  if (!pubDate) return "unknown";
  const publishedMs = new Date(pubDate).getTime();
  if (Number.isNaN(publishedMs)) return "unknown";
  return now.getTime() - publishedMs <= windowHours * HOUR_MS ? "in" : "out";
}

/** KST 기준 yyyyMMdd. */
export function toKstCompactDate(date: Date): string {
  const kst = new Date(date.getTime() + KST_OFFSET_MS);
  const y = kst.getUTCFullYear();
  const m = String(kst.getUTCMonth() + 1).padStart(2, "0");
  const d = String(kst.getUTCDate()).padStart(2, "0");
  return `${y}${m}${d}`;
}

/**
 * 블로그 postdate(yyyyMMdd) 판정. 블로그는 **날짜까지만** 준다 - 시각이 없어 창 시작 시각과 직접
 * 비교할 수 없으므로, 창 시작 시각이 속한 KST 날짜 이후에 쓴 글을 창 안으로 본다. 그래서 18시 실행·
 * 24시간 창이면 블로그는 어제 0시부터 약 42시간을 받는다(뉴스보다 넓다).
 */
export function blogWindowVerdict(postdate: string | undefined, now: Date, windowHours: number): WindowVerdict {
  if (!postdate || !/^\d{8}$/.test(postdate)) return "unknown";
  const windowStartDate = toKstCompactDate(new Date(now.getTime() - windowHours * HOUR_MS));
  return postdate >= windowStartDate ? "in" : "out";
}

// ---------- provider 옵션·통계 ----------

export type NaverDailyWindowProviderOptions = {
  windowHours: number;
  /** 검색어당 최대 문서 수. */
  maxDocsPerQuery: number;
  legacyKeepCount?: number;
  budget?: NaverCallBudget;
  /** 창 기준 시각. 테스트에서만 고정한다. */
  now?: Date;
  /**
   * 동시에 처리할 검색어 수(기본 DEFAULT_DAILY_WINDOW_CONCURRENCY). 검색어 안의 쪽은 순차다.
   * 2026-12-24: display 100→20으로 쪽이 5배가 되어, 순차로는 호출당 ~1.2초(12/24 실측 170회 ≈ 5분)라
   * 작업 시한을 넘긴다. 3이면 초당 많아야 ~12회로 앱 한도(초당 20회) 안이다.
   */
  concurrency?: number;
};

export const DEFAULT_DAILY_WINDOW_CONCURRENCY = 3;

/**
 * items를 최대 `concurrency`개씩 동시에 처리한다. 결과는 입력 순서대로다. worker 안에서 각 항목 사이
 * `delayMs`를 쉰다(rate limit 보호).
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
  delayMs = 0
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const lanes = Math.max(1, Math.min(Math.floor(concurrency), items.length));
  await Promise.all(
    Array.from({ length: lanes }, async () => {
      let first = true;
      for (;;) {
        const index = next++;
        if (index >= items.length) return;
        if (!first && delayMs > 0) await sleep(delayMs);
        first = false;
        results[index] = await worker(items[index], index);
      }
    })
  );
  return results;
}

export type DailyWindowQueryStat = {
  query: string;
  pages: number;
  fetched: number;
  kept: number;
  droppedOutOfWindow: number;
  stopReason: DailyWindowStopReason;
};
