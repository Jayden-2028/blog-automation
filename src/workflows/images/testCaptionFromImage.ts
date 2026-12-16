// 최종 이미지 기준 캡션 작성기 단위 테스트(2026-12-16). 실행: npm run test:caption-from-image
// Claude 호출 없음 - runHeadlessClaude를 가짜로 주입한다.
import { buildCaptionPrompt, fallbackCaption, parseCaptionOutput, writeCaptionFromImage } from "./captionFromImage.js";
import type { RunHeadlessClaudeResult } from "../../services/llm/runHeadlessClaude.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`❌ ${message}`);
}

async function main(): Promise<void> {
  const input = { filePath: "/tmp/a.jpg", sourcePage: "https://www.kinolights.com/title/1", sourceTitle: "범죄도시5 공식 스틸컷", subject: "범죄도시5" };

  // 프롬프트: 입력 필드만 담고, 출처 규칙(도메인 기준)·얼굴 특정 금지가 있다.
  const prompt = buildCaptionPrompt(input);
  assert(prompt.includes("/tmp/a.jpg") && prompt.includes("kinolights.com") && prompt.includes("범죄도시5"), "파일·출처·이름이 실린다");
  assert(prompt.includes("얼굴로 인물을 특정하지 않는다") && prompt.includes("출처를 생략"), "얼굴 특정 금지·출처 생략 규칙");
  assert(prompt.includes("출처 페이지 제목: 범죄도시5 공식 스틸컷"), "제목이 실린다");
  assert(prompt.includes("제목과 사진이 맞지 않으면 사진을 따른다"), "제목 충돌 시 사진 우선");
  assert(!prompt.includes("마커"), "마커 개념이 프롬프트에 없다");
  assert(buildCaptionPrompt({ ...input, captionLanguage: "en" }).includes("영어로 쓴다"), "영어 모드");
  console.log("✅ 프롬프트");

  // 파싱
  assert(parseCaptionOutput('설명\n{"caption": "공식 스틸. 사진=키노라이츠"}') === "공식 스틸. 사진=키노라이츠", "정상 파싱");
  assert(parseCaptionOutput('{"caption": "   "}') === null, "빈 캡션은 null");
  assert(parseCaptionOutput("JSON 없음") === null, "JSON 없으면 null");
  assert(parseCaptionOutput('{"caption": "제작발표회의 배우 — 웹 검색"}') === "제작발표회의 배우", "획득 방식 꼬리를 떼어 낸다");
  console.log("✅ 응답 파싱");

  // 폴백
  assert(fallbackCaption("https://www.kinolights.com/x") === "사진=키노라이츠", "키노라이츠만 출처 확정");
  assert(fallbackCaption("https://www.kinolights.com/x", "en") === "Photo: Kinolights", "영어 출처");
  assert(fallbackCaption("https://imgnews.naver.net/a.jpg") === "" && fallbackCaption("") === "", "모르는 출처는 빈 캡션");
  console.log("✅ 최소 캡션");

  // 실행: 성공 / 호출 실패 / 빈 응답 / throw
  const ok = (output: string): typeof import("../../services/llm/runHeadlessClaude.js").runHeadlessClaude =>
    (async () => ({ ok: true, output, durationMs: 1 }) as unknown as RunHeadlessClaudeResult);
  let seenTools: string[] | undefined;
  const spy: typeof import("../../services/llm/runHeadlessClaude.js").runHeadlessClaude = async (o) => {
    seenTools = o.allowedTools;
    return { ok: true, output: '{"caption": "스틸. 사진=키노라이츠"}', durationMs: 1 } as unknown as RunHeadlessClaudeResult;
  };
  assert((await writeCaptionFromImage(input, spy)) === "스틸. 사진=키노라이츠" && seenTools?.join() === "Read", "성공 + Read만 허용");
  assert((await writeCaptionFromImage(input, async () => ({ ok: false, error: "x" }) as unknown as RunHeadlessClaudeResult)) === null, "호출 실패는 null");
  assert((await writeCaptionFromImage(input, ok("엉뚱한 응답"))) === null, "빈 응답은 null");
  assert((await writeCaptionFromImage(input, async () => { throw new Error("boom"); })) === null, "throw도 null");
  console.log("✅ 작성기 실행·실패");

  console.log("\n🎉 캡션 작성기 테스트 통과");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
