/**
 * Korea Plain(kscene) 트랙 전용 집필·번역 LLM 스위치.
 * 기본값은 "claude"로 두어 기존 동작과 테스트를 100% 보존하고,
 * repo 변수 KOREAPLAIN_WRITING_PROVIDER=gemini 로 켜면 Gemini API(GEMINI_API_KEY)를 사용한다.
 */

export const KOREAPLAIN_WRITING_PROVIDERS = ["claude", "gemini"] as const;
export type KoreaplainWritingProvider = (typeof KOREAPLAIN_WRITING_PROVIDERS)[number];

export function parseKoreaplainWritingProvider(raw: string | undefined): KoreaplainWritingProvider {
  const value = (raw ?? "").trim().toLowerCase();
  return value === "gemini" ? "gemini" : "claude";
}

export function getKoreaplainWritingProvider(env: NodeJS.ProcessEnv = process.env): KoreaplainWritingProvider {
  return parseKoreaplainWritingProvider(env.KOREAPLAIN_WRITING_PROVIDER);
}

export function isKoreaplainGeminiWritingEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return getKoreaplainWritingProvider(env) === "gemini";
}

export const GEMINI_WRITING_MODEL =
  process.env.GEMINI_WRITING_MODEL?.trim() || "gemini-3.6-flash";
