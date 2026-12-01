// Cloudflare Pages Function 로직 - POST /api/trial-pick (writer 2단계 시험 선택 기록, 2026-12).
// 라우트 파일은 functions/api/trial-pick.ts - 그쪽은 이 함수를 부르기만 한다(테스트: npm run test:viewer-trial-pick-api).
//
// editApi.ts와 같은 세 가지만 한다: ① 요청자가 운영자 본인인지(Access JWT) ② 요청 모양 검사 ③ GitHub repository_dispatch.
// DB에는 손대지 않는다 - 기록은 GitHub Actions(writer-trial-pick.yml -> applyTrialPickCli.ts)가 한다.
// 원고 번호(1~3)만 받는다 - 어느 번호가 무엇인지는 서버(trialOrder)가 job id로 다시 계산한다. 환경변수·인증 규칙은 editApi.ts와 같다.

import { verifyAccessToken } from "./editApi.js";
import type { EditApiEnv } from "./editApi.js";

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BODY_BYTES = 4000;
const VIABILITIES = new Set(["as_is", "minor", "major", "unusable"]);
const MAX_NOTE = 500;

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function readAccessToken(request: Request): string | null {
  const header = request.headers.get("cf-access-jwt-assertion");
  if (header) return header;
  const cookie = request.headers.get("cookie") ?? "";
  const match = cookie.match(/(?:^|;\s*)CF_Authorization=([^;]+)/);
  return match ? match[1] : null;
}

export type TrialPickBody = { jobId: string; picked: number; viability: Record<string, string>; note: string };

export function validateTrialPickBody(body: unknown): ({ ok: true } & TrialPickBody) | { ok: false; reason: string } {
  if (!body || typeof body !== "object") return { ok: false, reason: "요청 형식이 아닙니다" };
  const { jobId, picked, viability, note } = body as Record<string, unknown>;
  if (typeof jobId !== "string" || !UUID_RE.test(jobId)) return { ok: false, reason: "jobId가 올바르지 않습니다" };
  if (!Number.isInteger(picked) || (picked as number) < 1 || (picked as number) > 3) return { ok: false, reason: "원고 번호가 올바르지 않습니다" };
  if (!viability || typeof viability !== "object" || Array.isArray(viability)) return { ok: false, reason: "발행 가능성이 없습니다" };
  const clean: Record<string, string> = {};
  for (const [key, value] of Object.entries(viability as Record<string, unknown>)) {
    if (!/^[1-3]$/.test(key) || typeof value !== "string" || !VIABILITIES.has(value)) return { ok: false, reason: `발행 가능성 항목이 올바르지 않습니다: ${key}` };
    clean[key] = value;
  }
  if (!clean[String(picked)]) return { ok: false, reason: "고른 원고의 발행 가능성이 없습니다" };
  if (note !== undefined && typeof note !== "string") return { ok: false, reason: "메모가 올바르지 않습니다" };
  const text = typeof note === "string" ? note.trim() : "";
  if (text.length > MAX_NOTE) return { ok: false, reason: "메모가 너무 깁니다" };
  return { ok: true, jobId, picked: picked as number, viability: clean, note: text };
}

export async function handleTrialPickRequest(
  request: Request,
  env: EditApiEnv,
  fetchImpl: FetchLike = fetch,
  nowMs: number = Date.now()
): Promise<Response> {
  if (request.method !== "POST") return json(405, { ok: false, error: "POST만 받습니다" });
  if (!env.GH_DISPATCH_TOKEN || !env.ACCESS_TEAM_DOMAIN || !env.OWNER_EMAIL) {
    return json(503, { ok: false, code: "not_configured", error: "선택 기록이 아직 설정되지 않았습니다(Pages 환경변수)" });
  }

  const origin = request.headers.get("origin");
  if (!origin || origin !== new URL(request.url).origin) return json(403, { ok: false, error: "출처가 다릅니다" });

  const token = readAccessToken(request);
  if (!token) return json(401, { ok: false, error: "로그인 정보가 없습니다" });
  let auth: Awaited<ReturnType<typeof verifyAccessToken>>;
  try {
    auth = await verifyAccessToken(token, env, fetchImpl, nowMs);
  } catch (error) {
    return json(502, { ok: false, error: error instanceof Error ? error.message : "인증 확인 실패" });
  }
  if (!auth.ok) return json(403, { ok: false, error: `인증 실패: ${auth.reason}` });

  const text = await request.text();
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) return json(413, { ok: false, error: "요청이 너무 큽니다" });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return json(400, { ok: false, error: "JSON이 아닙니다" });
  }
  const checked = validateTrialPickBody(body);
  if (!checked.ok) return json(400, { ok: false, error: checked.reason });

  const owner = env.GITHUB_OWNER || "Jayden-2028";
  const repo = env.GITHUB_REPO || "blog-automation";
  const res = await fetchImpl(`https://api.github.com/repos/${owner}/${repo}/dispatches`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.GH_DISPATCH_TOKEN}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "User-Agent": "blog-automation-manuscripts-pages",
    },
    body: JSON.stringify({
      event_type: "writer_trial_pick",
      client_payload: { jobId: checked.jobId, picked: checked.picked, viability: checked.viability, note: checked.note },
    }),
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 200);
    return json(502, { ok: false, error: `GitHub 요청 실패(${res.status}) ${detail}`.trim() });
  }
  return json(202, { ok: true });
}
