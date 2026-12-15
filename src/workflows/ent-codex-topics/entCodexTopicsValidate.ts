// Codex 응답 검증. 정확히 10건, 빈 값 없음, keyword 중복 없음. 하나라도 어긋나면 실패(= 재시도 대상)다.
// 모양은 `{topics: [...]}`(스키마)와 맨 배열 둘 다 받는다 - 모델이 스키마를 벗어나 배열만 내도 내용이 맞으면 쓴다.

import { ENT_CODEX_TOPIC_COUNT } from "../../config/entCodexTopics.js";
import { normalizeForOverlap } from "../keyword-discovery/entertainmentPicksOfDay.js";

export type EntCodexTopic = { keyword: string; headline: string; summary: string };

export type ParseEntCodexTopicsResult = { ok: true; topics: EntCodexTopic[] } | { ok: false; error: string };

export function parseEntCodexTopics(data: unknown): ParseEntCodexTopicsResult {
  const list = Array.isArray(data) ? data : data && typeof data === "object" ? (data as { topics?: unknown }).topics : undefined;
  if (!Array.isArray(list)) return { ok: false, error: "응답에 topics 배열이 없습니다" };
  if (list.length !== ENT_CODEX_TOPIC_COUNT) return { ok: false, error: `제안이 ${list.length}건입니다(정확히 ${ENT_CODEX_TOPIC_COUNT}건이어야 합니다)` };

  const topics: EntCodexTopic[] = [];
  const seen = new Set<string>();
  for (const [index, raw] of list.entries()) {
    const item = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
    const keyword = typeof item?.keyword === "string" ? item.keyword.trim() : "";
    const headline = typeof item?.headline === "string" ? item.headline.trim() : "";
    const summary = typeof item?.summary === "string" ? item.summary.trim() : "";
    if (!keyword || !headline || !summary) return { ok: false, error: `${index + 1}번 항목에 빈 값이 있습니다` };

    const key = normalizeForOverlap(keyword);
    if (seen.has(key)) return { ok: false, error: `keyword가 중복입니다: ${keyword}` };
    seen.add(key);
    topics.push({ keyword, headline, summary });
  }
  return { ok: true, topics };
}
