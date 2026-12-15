// Cloudflare Pages Function - POST /api/trial-pick (writer 2단계 시험 선택 기록, 2026-12).
// image-pick.ts와 같은 구조 - 로직은 cloudflare/manuscripts-pages/trialPickApi.ts에 있다.
import { handleTrialPickRequest } from "../../cloudflare/manuscripts-pages/trialPickApi";
import type { EditApiEnv } from "../../cloudflare/manuscripts-pages/editApi";

export const onRequest = (context: { request: Request; env: EditApiEnv }): Promise<Response> =>
  handleTrialPickRequest(context.request, context.env);
