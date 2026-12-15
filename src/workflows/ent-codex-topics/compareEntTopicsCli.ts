// `npm run ent-topics:compare -- --days 14` - 엔터 주제 제안 두 라인(기존 파이프라인 / Codex) 비교 집계. **읽기 전용**(select만 한다).
import "dotenv/config";

import { pathToFileURL } from "node:url";

import { supabase } from "../../services/supabase/client.js";
import type { ArticleJobRow, DiscoveryRunRow, KeywordRankingRow } from "../../types/database.js";
import { compareEntTopics, formatComparison, lineOfRun } from "./compareEntTopics.js";

export function parseDays(argv: readonly string[]): number {
  const index = argv.indexOf("--days");
  const raw = index >= 0 ? Number(argv[index + 1]) : 14;
  if (!Number.isInteger(raw) || raw < 1 || raw > 365) throw new Error("--days는 1~365 사이 정수여야 합니다");
  return raw;
}

async function main(): Promise<void> {
  const days = parseDays(process.argv.slice(2));
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

  const { data: runRows, error: runError } = await supabase.from("discovery_runs").select("*").gte("started_at", since).order("started_at", { ascending: true });
  if (runError) throw runError;
  const runs = ((runRows ?? []) as DiscoveryRunRow[]).filter((run) => lineOfRun(run) !== null);
  const runIds = runs.map((run) => run.id);

  let rankings: Pick<KeywordRankingRow, "run_id" | "rank" | "keyword">[] = [];
  let jobs: Pick<ArticleJobRow, "source_run_id" | "source_rank" | "status" | "metadata">[] = [];
  if (runIds.length > 0) {
    const rankingResult = await supabase.from("keyword_rankings").select("run_id, rank, keyword").in("run_id", runIds).limit(5000);
    if (rankingResult.error) throw rankingResult.error;
    rankings = rankingResult.data ?? [];
    const jobResult = await supabase.from("article_jobs").select("source_run_id, source_rank, status, metadata").in("source_run_id", runIds).limit(5000);
    if (jobResult.error) throw jobResult.error;
    jobs = (jobResult.data ?? []) as typeof jobs;
  }

  console.log(formatComparison(compareEntTopics({ runs, rankings, jobs }, days)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`❌ [ent-topics:compare] ${error instanceof Error ? error.message : JSON.stringify(error)}`);
    process.exitCode = 1;
  });
}
