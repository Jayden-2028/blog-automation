/**
 * 정적 사이트(예: 실속계산서 silsokmoney.com)의 sitemap-index.xml / sitemap.xml에서
 * 색인 점검 대상 페이지 URL 목록을 수집한다.
 */

export type SitemapFetch = (url: string) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

/** XML 문자열에서 모든 `<loc>...</loc>` URL을 순서·중복 제거하여 추출한다. */
export function extractLocUrls(xml: string): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  const re = /<loc>\s*([^<]+?)\s*<\/loc>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(xml)) !== null) {
    const raw = decodeXmlEntities(match[1].trim());
    if (!raw || seen.has(raw)) continue;
    seen.add(raw);
    urls.push(raw);
  }
  return urls;
}

async function fetchTextSafe(url: string, fetchImpl: SitemapFetch): Promise<string | null> {
  try {
    const res = await fetchImpl(url);
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
}

async function collectFromSitemapUrl(sitemapUrl: string, fetchImpl: SitemapFetch): Promise<string[]> {
  const xml = await fetchTextSafe(sitemapUrl, fetchImpl);
  if (!xml) return [];
  const locs = extractLocUrls(xml);
  if (locs.length === 0) return [];

  if (/<sitemapindex\b/i.test(xml)) {
    const collected: string[] = [];
    const seen = new Set<string>();
    for (const childUrl of locs) {
      const childXml = await fetchTextSafe(childUrl, fetchImpl);
      if (!childXml) continue;
      for (const pageUrl of extractLocUrls(childXml)) {
        if (seen.has(pageUrl)) continue;
        seen.add(pageUrl);
        collected.push(pageUrl);
      }
    }
    return collected;
  }

  return locs;
}

/**
 * `${origin}/sitemap-index.xml` → 실패/빈 결과 시 `${origin}/sitemap.xml` 폴백.
 * 둘 다 비어 있으면 최소한 홈(`${origin}/`)을 돌려준다.
 */
export async function fetchSitemapUrls(origin: string, fetchImpl: SitemapFetch = fetch): Promise<string[]> {
  const cleanOrigin = origin.replace(/\/+$/, "");
  const homeUrl = `${cleanOrigin}/`;

  for (const path of ["/sitemap-index.xml", "/sitemap.xml"]) {
    const urls = await collectFromSitemapUrl(`${cleanOrigin}${path}`, fetchImpl);
    if (urls.length > 0) {
      return [...new Set([homeUrl, ...urls])];
    }
  }
  return [homeUrl];
}
