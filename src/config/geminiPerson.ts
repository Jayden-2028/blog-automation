// 인물 제미나이 그림자 트랙(Gemini shadow) 설정. 상세는 workflows/gemini-person/runGeminiPerson.ts 머리 주석.
//
// 목적: person 원고마다 "기존 파이프라인(Claude 조사+집필)"과 "Gemini가 처음부터 끝까지 혼자 쓴 글"을
// 나란히 놓고 비교해, 나중에 사용자가 어느 쪽이 인물 글을 쓸지 정한다. 기존 흐름은 건드리지 않는다.
//
// 실행은 **맥미니의 Antigravity CLI(`agy`)** 가 한다 - 사용자의 Google AI 구독 로그인으로 돌아 API 요금이 없다.

/**
 * `agy --model`에 넘길 값. 기본은 **`gemini-4-carbon-high`**(2026-12-01 맥미니 `agy models` 실측 - `gemini-4-{carbon,neon,hydrogen}-{low,medium,high}`,
 * neon/hydrogen은 xhigh도 있다. 이전 기본 `gemini-3.8-flash-high`는 11/30 요금제 변경 뒤 목록에서 사라졌다. 세 high 모델 모두 실호출 성공,
 * 글 품질 우선으로 carbon. 한도·속도가 문제면 `gemini-4-neon-high`로 내린다). 비워 두면 안 된다: agy 목록에는 Claude·GPT 모델도 있어서 agy 기본값에 맡기면
 * "제미나이 버전"이 제미나이가 아닐 수 있다. 바꾸려면 맥미니 `.env`의 `GEMINI_PERSON_MODEL`.
 */
export const DEFAULT_GEMINI_PERSON_MODEL = "gemini-4-carbon-high";

export function geminiPersonModel(raw: string | undefined = process.env.GEMINI_PERSON_MODEL): string {
  const value = (raw ?? "").trim();
  return value || DEFAULT_GEMINI_PERSON_MODEL;
}

/** `AGY_EXTRA_ARGS` - 공백으로 나눈 추가 인자(예: `--mode plan`). 따옴표 묶음은 지원하지 않는다. */
export function agyExtraArgs(raw: string | undefined = process.env.AGY_EXTRA_ARGS): string[] {
  return (raw ?? "").split(/\s+/).filter(Boolean);
}

/**
 * 끄는 스위치. repo variable `PERSON_GEMINI_SHADOW` - 미설정·빈 값 = **켜짐**, `false`(또는 0/off/no) = 꺼짐.
 * 큐에 올리는 쪽(Actions)은 repo variable로, 맥미니 폴러는 맥의 .env로 읽는다 - 둘 다 같은 값이어야 완전히 꺼진다.
 */
export function isGeminiPersonShadowEnabled(raw: string | undefined = process.env.PERSON_GEMINI_SHADOW): boolean {
  const value = (raw ?? "").trim().toLowerCase();
  return !["false", "0", "off", "no"].includes(value);
}
