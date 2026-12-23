// 키노라이츠 작품 페이지에서 온 "포스터" 후보가 **그 작품의 포스터인지** 확인한다(2026-12-23).
//
// 실측 사고: 「사랑이 온다」 원고(367c47d2) 2번 자리에 다른 드라마 「밑도 끝도 없이, 너다」 포스터가 붙었다.
// 키노라이츠 작품 페이지는 옆 목록에 **다른 작품 포스터를 작게** 싣는데(`<img alt="밑도 끝도 없이, 너다">`),
// 이미지 검색 색인은 그 포스터의 출처를 「사랑이 온다」 페이지(season/153735)로 돌려준다. 고르는 단계는
// "공식 포스터"라는 겉모습만 보고 골랐다. 캡션 작성기는 사진을 보고 다른 작품 이름을 정확히 적었다 -
// 사진 자체가 틀린 것이다.
//
// 판정: 작품 페이지가 대표 이미지로 등록한 포스터(JSON-LD `image`, 없으면 og:image)와 **파일이 같은지**
// 본다. 키노라이츠 포스터 경로(`content_poster/<yyyymm>/<dd>/<uuid>`)는 크기 접두사(`fit-in/1200x0` 등)만
// 다르고 파일 키가 같다. 다르면 다른 작품 포스터로 보고 뺀다.
//
// **확인할 수 없으면 빼지 않는다** - 페이지를 못 읽었거나, 페이지에 대표 포스터가 없거나, 출처가 작품
// 페이지가 아니면(이미지 서버 주소 등) 그대로 둔다. 최근 45일 키노라이츠 포스터 채택 5건 중 4건은
// 대조 가능했고 그중 틀린 것은 위 1건뿐이었다 - 맞는 포스터를 잘못 빼는 쪽이 더 나쁘다.
//
// 비용: 키노라이츠 포스터 후보가 있는 자리에서만 작품 페이지를 한 번 읽는다(원고 안에서 페이지별 캐시).

const POSTER_KEY = /kinolights\.com\/.*?content_poster\/(\d{6}\/\d{2}\/[0-9a-f-]{36})\./i;
const WORK_PAGE = /https?:\/\/(?:m\.)?kinolights\.com\/(season|movie)\/(\d+)/i;

/** 키노라이츠 포스터 URL이면 크기 접두사와 무관한 파일 키를, 아니면 null. */
export function kinolightsPosterKey(url: string): string | null {
  return url.match(POSTER_KEY)?.[1]?.toLowerCase() ?? null;
}

/** 키노라이츠 작품 페이지 주소면 `season/153735` 같은 정규 키를, 아니면 null. */
export function kinolightsWorkKey(url: string): string | null {
  const matched = url.match(WORK_PAGE);
  return matched ? `${matched[1]!.toLowerCase()}/${matched[2]}` : null;
}

/** 작품 페이지 HTML에서 그 작품의 대표 포스터 파일 키. JSON-LD `image`를 먼저, 없으면 og:image를 본다. */
export function ownPosterKeyFromHtml(html: string): string | null {
  for (const block of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const data = JSON.parse(block[1]!) as { image?: unknown };
      const images = Array.isArray(data.image) ? data.image : [data.image];
      for (const image of images) {
        if (typeof image !== "string") continue;
        const key = kinolightsPosterKey(image);
        if (key) return key;
      }
    } catch {
      // 깨진 JSON-LD는 건너뛴다.
    }
  }
  const og = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)?.[1];
  return og ? kinolightsPosterKey(og) : null;
}

export type FetchKinolightsPage = (url: string) => Promise<string | null>;

/** 원고 하나 안에서 작품 페이지를 한 번만 읽는다. 값은 대표 포스터 키(없거나 못 읽으면 null). */
export type KinolightsPosterCache = Map<string, Promise<string | null>>;

export type ForeignPosterDrop<T> = { candidate: T; workKey: string };

/**
 * 키노라이츠 작품 페이지에서 온 포스터 후보 가운데 **그 작품의 대표 포스터가 아닌 것**을 뺀다.
 * 순서는 유지한다. 확인할 수 없는 후보는 남긴다(위 머리말).
 */
export async function dropForeignKinolightsPosters<T extends { imageUrl: string; sourcePage: string }>(
  candidates: T[],
  fetchPage: FetchKinolightsPage,
  cache: KinolightsPosterCache = new Map()
): Promise<{ kept: T[]; dropped: ForeignPosterDrop<T>[] }> {
  const kept: T[] = [];
  const dropped: ForeignPosterDrop<T>[] = [];
  for (const candidate of candidates) {
    const posterKey = kinolightsPosterKey(candidate.imageUrl);
    const workKey = posterKey ? kinolightsWorkKey(candidate.sourcePage) : null;
    if (!posterKey || !workKey) {
      kept.push(candidate);
      continue;
    }
    let own = cache.get(workKey);
    if (!own) {
      own = fetchPage(`https://m.kinolights.com/${workKey}`)
        .then((html) => (html ? ownPosterKeyFromHtml(html) : null))
        .catch(() => null);
      cache.set(workKey, own);
    }
    const ownKey = await own;
    if (ownKey && ownKey !== posterKey) dropped.push({ candidate, workKey });
    else kept.push(candidate);
  }
  return { kept, dropped };
}
