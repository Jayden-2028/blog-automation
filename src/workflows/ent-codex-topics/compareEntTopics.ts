// 엔터 주제 제안 두 라인 비교 집계(2026-12-10). **읽기 전용** - 순수 집계 함수만 있고, DB 조회는 CLI가 주입한다.
//
// 라인: 기존 파이프라인(kind=entertainment, round=evening) / Codex(kind=entertainment-codex).
// 제안 = 알림으로 나간 rank 1~10. Go/Pass/무응답은 그 (run, rank)에 article_jobs 행이 있는지로 센다:
//   - status=rejected 이면서 metadata.rejectedAt이 없다 → Pass 버튼
//   - status=rejected 이면서 metadata.rejectedAt이 있다 → Go 뒤에 🗑 반려한 job이므로 Go로 센다
//   - 그 밖의 status → Go(selected~approved), published는 Go이면서 발행까지 간 것
//   - 행 없음 → 무응답
// 겹침: 같은 날 두 라인의 keyword를 normalizeForOverlap(공백·가운뎃점·따옴표 제거, 소문자)해서 일치하는 쌍.

import { ENT_CODEX_RUN_KIND, ENTERTAINMENT_RUN_KIND } from "../../config/discoveryRunKinds.js";
import { OPERATING_ROUND } from "../../config/keywordRound.js";
import type { ArticleJobRow, DiscoveryRunRow, KeywordRankingRow } from "../../types/database.js";
import { normalizeForOverlap } from "../keyword-discovery/entertainmentPicksOfDay.js";

export type EntLine = "existing" | "codex";
export const ENT_LINE_LABEL: Record<EntLine, string> = { existing: "기존 파이프라인", codex: "Codex" };
const SENT_TOP_N = 10;

export type LineStats = {
  runs: number;
  proposed: number;
  go: number;
  pass: number;
  noResponse: number;
  published: number;
};

export type DayOverlap = { date: string; keywords: string[] };

export type EntTopicsComparison = {
  days: number;
  existing: LineStats;
  codex: LineStats;
  overlapTotal: number;
  overlapByDay: DayOverlap[];
};

export type CompareInput = {
  runs: readonly DiscoveryRunRow[];
  rankings: readonly Pick<KeywordRankingRow, "run_id" | "rank" | "keyword">[];
  jobs: readonly Pick<ArticleJobRow, "source_run_id" | "source_rank" | "status" | "metadata">[];
};

export function lineOfRun(run: Pick<DiscoveryRunRow, "metadata">): EntLine | null {
  const kind = run.metadata?.kind;
  if (kind === ENT_CODEX_RUN_KIND) return "codex";
  if (kind === ENTERTAINMENT_RUN_KIND && run.metadata?.round === OPERATING_ROUND) return "existing";
  return null;
}

export type Decision = "go" | "pass" | "none";

export function decisionOf(job: Pick<ArticleJobRow, "status" | "metadata"> | undefined): Decision {
  if (!job) return "none";
  if (job.status === "rejected") return job.metadata?.rejectedAt ? "go" : "pass";
  return "go";
}

export function kstDay(iso: string): string {
  return new Date(iso).toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" });
}

const emptyStats = (): LineStats => ({ runs: 0, proposed: 0, go: 0, pass: 0, noResponse: 0, published: 0 });

export function compareEntTopics(input: CompareInput, days: number): EntTopicsComparison {
  const stats: Record<EntLine, LineStats> = { existing: emptyStats(), codex: emptyStats() };
  const runLine = new Map<number, { line: EntLine; day: string }>();
  for (const run of input.runs) {
    const line = lineOfRun(run);
    if (!line || run.status !== "completed") continue;
    runLine.set(run.id, { line, day: kstDay(run.started_at) });
    stats[line].runs += 1;
  }

  const jobByKey = new Map<string, Pick<ArticleJobRow, "status" | "metadata">>();
  for (const job of input.jobs) jobByKey.set(`${job.source_run_id}:${job.source_rank}`, job);

  const keywordsByDay: Record<EntLine, Map<string, Set<string>>> = { existing: new Map(), codex: new Map() };
  for (const row of input.rankings) {
    const meta = runLine.get(row.run_id);
    if (!meta || row.rank < 1 || row.rank > SENT_TOP_N) continue;
    const s = stats[meta.line];
    s.proposed += 1;

    const job = jobByKey.get(`${row.run_id}:${row.rank}`);
    const decision = decisionOf(job);
    if (decision === "go") s.go += 1;
    else if (decision === "pass") s.pass += 1;
    else s.noResponse += 1;
    if (job?.status === "published") s.published += 1;

    const set = keywordsByDay[meta.line].get(meta.day) ?? new Set<string>();
    set.add(normalizeForOverlap(row.keyword));
    keywordsByDay[meta.line].set(meta.day, set);
  }

  const overlapByDay: DayOverlap[] = [];
  const displayName = new Map<string, string>();
  for (const row of input.rankings) if (!displayName.has(normalizeForOverlap(row.keyword))) displayName.set(normalizeForOverlap(row.keyword), row.keyword);
  for (const [day, codexSet] of [...keywordsByDay.codex.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const existingSet = keywordsByDay.existing.get(day);
    if (!existingSet) continue;
    const both = [...codexSet].filter((key) => existingSet.has(key));
    if (both.length > 0) overlapByDay.push({ date: day, keywords: both.map((key) => displayName.get(key) ?? key) });
  }

  return {
    days,
    existing: stats.existing,
    codex: stats.codex,
    overlapTotal: overlapByDay.reduce((sum, day) => sum + day.keywords.length, 0),
    overlapByDay,
  };
}

export function formatComparison(result: EntTopicsComparison): string {
  const pct = (n: number, d: number) => (d > 0 ? `${Math.round((n / d) * 100)}%` : "-");
  const line = (name: string, s: LineStats) =>
    `${name.padEnd(8)} run ${s.runs} · 제안 ${s.proposed} · Go ${s.go}(${pct(s.go, s.proposed)}) · Pass ${s.pass} · 무응답 ${s.noResponse} · 발행 ${s.published}`;
  const lines = [
    `엔터 주제 제안 비교 - 최근 ${result.days}일`,
    line(ENT_LINE_LABEL.existing, result.existing),
    line(ENT_LINE_LABEL.codex, result.codex),
    `겹친 주제 ${result.overlapTotal}건` + (result.overlapByDay.length > 0 ? "" : " (없음)"),
    ...result.overlapByDay.map((day) => `  ${day.date}: ${day.keywords.join(", ")}`),
  ];
  return lines.join("\n");
}
