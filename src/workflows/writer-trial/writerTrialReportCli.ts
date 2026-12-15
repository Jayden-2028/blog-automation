// writer 2단계 시험 집계를 출력한다(읽기 전용). 실행: npm run writer-trial:report [-- --json]
// 본문을 받지 않는다 - metadata.writerTrial의 요약 조각(metrics·pick·kind·finishedAt·error)만 조회한다(egress).
import "dotenv/config";

import { supabase } from "../../services/supabase/client.js";
import { aggregateTrials, formatReport } from "./writerTrialReport.js";
import type { TrialReportRow } from "./writerTrialReport.js";

async function main(): Promise<void> {
  const query = supabase.from("article_jobs") as unknown as {
    select: (c: string) => {
      not: (c: string, op: string, v: null) => { order: (c: string, o: { ascending: boolean }) => { limit: (n: number) => Promise<{ data: unknown; error: Error | null }> } };
    };
  };
  const { data, error } = await query
    .select("id, kind:metadata->writerTrial->>kind, finishedAt:metadata->writerTrial->>finishedAt, err:metadata->writerTrial->>error, metrics:metadata->writerTrial->metrics, pick:metadata->writerTrial->pick")
    .not("metadata->writerTrial->>requestedAt", "is", null)
    .order("selected_at", { ascending: false })
    .limit(200);
  if (error) throw error;
  const rows: TrialReportRow[] = ((data ?? []) as unknown as Record<string, unknown>[]).map((r) => ({
    jobId: String(r.id),
    kind: String(r.kind ?? ""),
    finishedAt: typeof r.finishedAt === "string" ? r.finishedAt : null,
    error: typeof r.err === "string" ? r.err : null,
    metrics: (r.metrics as TrialReportRow["metrics"]) ?? {},
    pick: (r.pick as TrialReportRow["pick"]) ?? null,
  }));
  const report = aggregateTrials(rows);
  console.log(process.argv.includes("--json") ? JSON.stringify(report, null, 2) : formatReport(report));
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
