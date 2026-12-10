// 우리 블로그 RSS에서 최근 글 목록(제목·링크·날짜)만 읽는다. 본문은 읽지 않는다 - Codex가 필요하면 웹 검색으로 직접 본다.
// 파서는 style-learn의 기존 RSS 파서를 재사용한다.

import { ENT_CODEX_MAX_RSS_POSTS, ENT_CODEX_RSS_URL } from "../../config/entCodexTopics.js";
import { parseNaverRss } from "../style-learn/naverPost.js";
import { SOURCE_PACK_USER_AGENT } from "../research/personSourcePack.js";
import type { EntCodexRssPost } from "./entCodexTopicsPrompt.js";

export type EntCodexFetch = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/** RSS를 읽어 최신순 목록을 돌려준다. 실패하면 던진다(호출부가 빈 목록으로 진행할지 정한다). */
export async function fetchEntCodexRssPosts(fetchImpl: EntCodexFetch = (url, init) => fetch(url, init), timeoutMs = 15_000): Promise<EntCodexRssPost[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(ENT_CODEX_RSS_URL, { headers: { "User-Agent": SOURCE_PACK_USER_AGENT, "Accept-Language": "ko-KR,ko;q=0.9" }, signal: controller.signal });
    if (!res.ok) throw new Error(`RSS HTTP ${res.status}`);
    return rssXmlToPosts(await res.text());
  } finally {
    clearTimeout(timer);
  }
}

export function rssXmlToPosts(xml: string): EntCodexRssPost[] {
  return parseNaverRss(xml)
    .slice(0, ENT_CODEX_MAX_RSS_POSTS)
    .map((post) => ({ title: post.title, link: post.link, date: post.publishedDate }));
}
