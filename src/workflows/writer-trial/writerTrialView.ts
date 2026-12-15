// 뷰어(원고 페이지)가 쓰는 writer 시험 도우미. 원본은 **job.metadata.writerTrial 하나**다 - manifest 행에는 복사하지 않고
// 페이지를 쓰는 순간(writeManuscriptPages -> attachWriterTrials)에 덧입힌다(geminiShadowView와 같은 원칙).
//
// 블라인드: 원고 순서는 job id로 결정적으로 섞고, 페이지 JSON에는 **선택 기록이 있기 전까지 어느 원고가 무엇인지(라벨)를 싣지 않는다**.
// 선택 뒤에만 라벨·검수 수정 목록·검수 전 원고가 실린다. (브라우저 개발자 도구로 몰래 볼 수 있는 구조는 아니다.)

import { createHash } from "node:crypto";

import { supabase } from "../../services/supabase/client.js";
import { parseGeminiBody } from "../gemini-person/geminiShadowView.js";
import type { GeminiBodyBlock } from "../gemini-person/geminiShadowView.js";
import type { ManuscriptManifest } from "../manuscripts/manuscriptManifest.js";
import { parseManuscriptBlocks } from "../manuscripts/parseManuscriptBlocks.js";
import { isShowableVariant, readWriterTrial, TRIAL_PANES } from "./writerTrialTypes.js";
import type { FactClaim, TrialPaneKey, TrialPick, WriterTrial } from "./writerTrialTypes.js";

/** job id 기반 결정적 순서. 같은 job이면 언제 다시 그려도 같다. 순수 함수. */
export function trialOrder(jobId: string): TrialPaneKey[] {
  const bytes = createHash("sha1").update(`writer-trial:${jobId}`).digest();
  const order = [...TRIAL_PANES];
  for (let i = order.length - 1; i > 0; i -= 1) {
    const j = bytes[i] % (i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

export type TrialPaneView = {
  /** 1~3. 화면 라벨 "원고 N". */
  n: number;
  available: boolean;
  title: string;
  blocks: GeminiBodyBlock[];
  charCount: number;
  /** 생성 실패 사유(블라인드가 깨지는 불가피한 경우). */
  error: string | null;
  // ── 선택 기록 뒤에만 채운다 ──
  label?: string;
  rawBlocks?: GeminiBodyBlock[];
  claims?: { claim: string; verdict: string; applied: string; original: string | null; replacement: string | null; urls: string[] }[];
  warnings?: string[];
  stats?: { durationSec: number; wrong: number; unsupported: number; fixed: number; deleted: number; hedgeBefore: number; hedgeAfter: number; changeRatePct: number; reviewError: string | null };
};

export type TrialPageView = {
  panes: TrialPaneView[];
  /** 선택 기록이 있으면(= 라벨 공개). */
  revealed: boolean;
  pick: { n: number; viability: Record<string, string>; note: string; pickedAt: string } | null;
};

export const PANE_LABEL: Record<TrialPaneKey, string> = {
  current: "현행 원고",
  g1: "제미나이 G1 (자체 조사)",
  g2: "제미나이 G2 (우리 조사)",
};

function charCount(text: string): number {
  return text.replace(/\s/g, "").length;
}

function claimView(c: FactClaim) {
  return { claim: c.claim, verdict: c.verdict, applied: c.applied, original: c.originalSentence, replacement: c.replacementSentence, urls: c.evidenceUrls };
}

/**
 * 페이지에 올릴 모양. 시험이 아직 한 편도 안 끝났으면(variants 둘 다 없음) null - 기존 화면 그대로.
 * currentTitle/currentBody는 운영 원고(이미지 마커는 읽기용으로 뺀다).
 */
export function toTrialPageView(
  jobId: string,
  trial: WriterTrial | null | undefined,
  current: { title: string; body: string; imagePrompts?: string[] }
): TrialPageView | null {
  if (!trial?.finishedAt) return null;
  const variants = trial.variants ?? {};
  if (!variants.g1 && !variants.g2) return null;

  const currentBlocks: GeminiBodyBlock[] = [];
  for (const block of parseManuscriptBlocks(current.body, current.imagePrompts ?? [])) {
    if (block.type === "heading") {
      currentBlocks.push({ type: "heading", level: 2, text: block.heading });
      if (block.body.trim()) currentBlocks.push(...parseGeminiBody(block.body));
    } else if (block.type === "text") currentBlocks.push(...parseGeminiBody(block.content));
  }

  const pick = trial.pick ?? null;
  const order = trialOrder(jobId);
  const panes: TrialPaneView[] = order.map((key, i) => {
    const n = i + 1;
    if (key === "current") {
      const view: TrialPaneView = { n, available: true, title: current.title, blocks: currentBlocks, charCount: charCount(current.body.replace(/^\[IMAGE[^\n]*$/gm, "")), error: null };
      if (pick) view.label = PANE_LABEL.current;
      return view;
    }
    const v = variants[key];
    if (!v || !v.body || !isShowableVariant(v)) {
      const error = v?.status === "done" && v.review?.error ? `사실 검수가 실패해 보여 주지 않습니다(${v.review.error})` : (v?.error ?? "생성되지 않았습니다");
      return { n, available: false, title: "", blocks: [], charCount: 0, error, ...(pick ? { label: PANE_LABEL[key] } : {}) };
    }
    const view: TrialPaneView = { n, available: true, title: v.title ?? "", blocks: parseGeminiBody(v.body), charCount: charCount(v.body), error: null };
    if (pick) {
      view.label = PANE_LABEL[key];
      view.rawBlocks = parseGeminiBody(v.rawBody ?? v.body);
      const r = v.review;
      if (r) {
        view.claims = r.claims.filter((c) => c.verdict !== "correct").map(claimView);
        view.warnings = [...(v.warning ? [v.warning] : []), ...r.warnings];
        view.stats = {
          durationSec: Math.round(v.durationMs / 1000),
          wrong: r.wrongCount,
          unsupported: r.unsupportedCount,
          fixed: r.fixedCount,
          deleted: r.deletedCount,
          hedgeBefore: r.hedgeBefore,
          hedgeAfter: r.hedgeAfter,
          changeRatePct: Math.round(r.changeRate * 1000) / 10,
          reviewError: r.error ?? null,
        };
      } else if (v.warning) view.warnings = [v.warning];
    }
    return view;
  });

  let pickView: TrialPageView["pick"] = null;
  if (pick) {
    const nOf = (key: TrialPaneKey): number => order.indexOf(key) + 1;
    pickView = {
      n: nOf(pick.picked),
      viability: Object.fromEntries(Object.entries(pick.viability).map(([k, val]) => [String(nOf(k as TrialPaneKey)), String(val)])),
      note: pick.note,
      pickedAt: pick.pickedAt,
    };
  }
  return { panes, revealed: Boolean(pick), pick: pickView };
}

export type LoadTrials = (jobIds: string[]) => Promise<Map<string, WriterTrial>>;

/** job.metadata->writerTrial 조각만 읽는다(표식 있는 행만 - 나머지는 null이라 egress가 거의 없다). */
/** 시험은 1~2주·수십 건이다. 넉넉히 잡는다. */
const TRIAL_LOAD_LIMIT = 300;

export const loadWriterTrialsFromDb: LoadTrials = async (jobIds) => {
  const out = new Map<string, WriterTrial>();
  if (jobIds.length === 0) return out;
  // id 목록을 .in()에 싣지 않는다 - manifest가 638건이면 URL이 약 23KB가 돼 운영 조회가 실패했다(2026-12-01
  // manuscripts-refresh 두 번). 시험 표식이 있는 행만 최근순으로 읽고 manifest에 있는 id만 남긴다.
  const wanted = new Set(jobIds);
  const { data, error } = await supabase
    .from("article_jobs")
    .select("id, writerTrial:metadata->writerTrial")
    .not("metadata->writerTrial", "is", null)
    .order("created_at", { ascending: false })
    .limit(TRIAL_LOAD_LIMIT);
  if (error) throw new Error(`writerTrial 조회 실패: ${error.message ?? JSON.stringify(error)}`);
  for (const row of (data ?? []) as unknown as { id: string; writerTrial: unknown }[]) {
    if (!wanted.has(row.id)) continue;
    const trial = readWriterTrial({ writerTrial: row.writerTrial });
    if (trial) out.set(row.id, trial);
  }
  return out;
};

/** 시험 job 행에 writerTrial을 덧입힌 새 manifest(원본 불변). 읽기 실패는 던지지 않는다 - 비교용 부가 정보다. */
export async function attachWriterTrials(manifest: ManuscriptManifest, load: LoadTrials = loadWriterTrialsFromDb): Promise<ManuscriptManifest> {
  const ids = manifest.topics.map((t) => t.jobId);
  if (ids.length === 0) return manifest;
  let trials: Map<string, WriterTrial>;
  try {
    trials = await load(ids);
  } catch (error) {
    console.warn(`⚠️ [writer-trial] 시험 원고를 읽지 못해 페이지에서 뺍니다(원고는 그대로): ${error instanceof Error ? error.message : String(error)}`);
    return manifest;
  }
  return {
    topics: manifest.topics.map((topic) => {
      const trial = trials.get(topic.jobId);
      return trial ? { ...topic, manuscript: { ...topic.manuscript, writerTrial: trial } } : topic;
    }),
  };
}

export type { TrialPick };
