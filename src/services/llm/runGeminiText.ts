/**
 * Gemini API로 텍스트 생성(집필·번역)을 1회 실행하는 얇은 REST 래퍼.
 * runGeminiResearch.ts와 동일하게 Node 22 전역 fetch를 사용하며 google_search 도구 없이 순수 생성만 수행한다.
 */

import { GEMINI_WRITING_MODEL } from "../../config/koreaplainWriting.js";

const API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
export const DEFAULT_GEMINI_TEXT_TIMEOUT_MS = 3 * 60 * 1000;

export type RunGeminiTextOptions = {
  prompt: string;
  model?: string;
  apiKey?: string;
  timeoutMs?: number;
  temperature?: number;
};

export type RunGeminiTextResult =
  | { ok: true; output: string; durationMs: number; model: string }
  | { ok: false; error: string; durationMs: number };

type GeminiTextResponse = {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string }> };
    finishReason?: string;
  }>;
};

export async function runGeminiText(options: RunGeminiTextOptions): Promise<RunGeminiTextResult> {
  const startedAt = Date.now();
  const apiKey = options.apiKey ?? process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return { ok: false, error: "GEMINI_API_KEY가 설정돼 있지 않습니다.", durationMs: Date.now() - startedAt };
  }

  const model = options.model ?? GEMINI_WRITING_MODEL;
  const timeoutMs = options.timeoutMs ?? DEFAULT_GEMINI_TEXT_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(`${API_BASE}/${model}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: options.prompt }] }],
        generationConfig: {
          temperature: options.temperature ?? 0.4,
          maxOutputTokens: 16000,
        },
      }),
      signal: controller.signal,
    });

    const durationMs = Date.now() - startedAt;
    if (!response.ok) {
      const bodyText = await response.text().catch(() => "");
      return {
        ok: false,
        error: `Gemini API가 ${response.status}로 응답했습니다${bodyText ? ` - ${bodyText.slice(0, 400)}` : ""}`,
        durationMs,
      };
    }

    const data = (await response.json()) as GeminiTextResponse;
    const candidate = data.candidates?.[0];
    const output = (candidate?.content?.parts ?? []).map((p) => p.text ?? "").join("").trim();
    if (!output) {
      const reason = candidate?.finishReason ? ` (finishReason: ${candidate.finishReason})` : "";
      return { ok: false, error: `Gemini가 빈 응답을 반환했습니다${reason}`, durationMs };
    }

    return { ok: true, output, durationMs, model };
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    const message = err instanceof Error ? err.message : String(err);
    const label = err instanceof Error && err.name === "AbortError" ? `타임아웃(${timeoutMs}ms)` : message;
    return { ok: false, error: label, durationMs };
  } finally {
    clearTimeout(timer);
  }
}
