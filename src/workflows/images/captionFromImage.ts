// 최종 채택된 이미지를 **보고** 발행 캡션을 쓴다(2026-12-16 사용자 지시: "이미지를 보고 캡션을 새로 쓰든지,
// 캡션에 맞춰 이미지를 찾든지 기준을 하나로"). 기준은 하나다: **발행 캡션 = 최종 이미지(바이트) 기준.**
//
// 입력에 마커 설명·문단이 **없다**. 마커는 "무엇을 찾을지"에만 쓰이고, 캡션이 마커 내용을 되풀이하면
// 사진과 다른 문장이 나간다(범죄도시5 실측: 다른 행사 사진에 "마동석과 새 빌런 이강태 역 김재영" 캡션).
// 키워드(작품·인물 이름)는 이름 표기용 힌트일 뿐이고, 사진과 다르면 사진을 따른다.
import { runHeadlessClaude } from "../../services/llm/runHeadlessClaude.js";
import { extractTrailingJson } from "../../services/llm/runHeadlessCodex.js";

export type CaptionFromImageInput = {
  /** 최종 이미지 파일(세로 자르기 이후). */
  filePath: string;
  /** 출처 페이지 URL. 없으면 빈 문자열 - 출처를 생략한다. */
  sourcePage: string;
  /**
   * 출처 페이지 제목(검색 결과의 기사·페이지 제목, 키노라이츠는 "<키워드> 공식 스틸컷"). 없으면 빈 문자열.
   * 출처 URL만으로는 인물·작품을 확인할 수 없어 쓴다(2026-12-16). 사진을 대신하지 않는다 - 사진과 맞지 않으면 사진을 따른다.
   */
  sourceTitle: string;
  /** 작품/키워드 이름. 이름 표기용 힌트일 뿐이다. */
  subject: string;
  captionLanguage?: "ko" | "en";
};

const CAPTION_MAX_CHARS = 200;

/** 출처 페이지 호스트. 못 읽으면 빈 문자열. */
export function hostOf(sourcePage: string): string {
  try {
    return new URL(sourcePage).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** 호스트만으로 확실히 아는 출처 표기. 모르면 null - 추측해서 매체명을 적지 않는다. */
export function knownSourceLabel(sourcePage: string, language: "ko" | "en"): string | null {
  const host = hostOf(sourcePage);
  if (host === "kinolights.com" || host.endsWith(".kinolights.com")) {
    return language === "en" ? "Photo: Kinolights" : "사진=키노라이츠";
  }
  return null;
}

/** 작성기 실패 시의 최소 캡션: 출처를 확실히 알면 출처만, 아니면 빈 문자열. 마커 설명은 쓰지 않는다. */
export function fallbackCaption(sourcePage: string, language: "ko" | "en" = "ko"): string {
  return knownSourceLabel(sourcePage, language) ?? "";
}

export function buildCaptionPrompt(input: CaptionFromImageInput): string {
  const language = input.captionLanguage === "en" ? "en" : "ko";
  const host = hostOf(input.sourcePage);
  return [
    "블로그 원고에 실을 사진 한 장의 캡션을 쓴다. Read 도구로 아래 파일을 **열어 보고**, 그 사진에 보이는 것을 기준으로 쓴다.",
    "",
    `사진 파일: ${input.filePath}`,
    `출처 페이지: ${input.sourcePage || "(없음)"}${host ? `  (도메인: ${host})` : ""}`,
    `출처 페이지 제목: ${input.sourceTitle || "(없음)"}`,
    `작품/키워드 이름: ${input.subject}  <- 이름 표기용 힌트일 뿐이다. 사진이 이 작품·인물과 다르면 사진을 따른다.`,
    "",
    "## 규칙",
    "1. **형식은 '간단한 이미지 소개 + 출처' 두 요소뿐이다**(2026-10-12 사용자 결정). 시선·포즈·동작·표정·옷차림 묘사를 쓰지 않는다.",
    "   무엇·누구·어떤 자리(포스터/스틸/제작발표회/행사)인지 소개하면 끝이다.",
    "   (X) '신인감독 김연경2' 제작발표회에서 손동작을 취하며 포즈를 취한 김연경 감독. 사진=스타뉴스",
    "   (O) '신인감독 김연경2' 제작발표회의 김연경 감독. 사진=스타뉴스",
    "2. **사진에 보이는 것과 출처 페이지로 확인되는 것만** 쓴다. 사진에 없는 인물·장면을 넣지 않는다.",
    "3. **얼굴로 인물을 특정하지 않는다.** 이름·작품명은 출처 페이지 **제목이나 도메인**이 그 인물·작품을 다루고 있을 때만 쓴다.",
    "   (예: 제목이 '마동석·김재영 범죄도시5 예고편'이면 그 이름을 쓸 수 있다.) 단 **사진에 그 인물이 몇 명 보이는지는 사진으로 판단한다** -",
    "   제목에 두 명이 있어도 사진에 한 명이면 한 명만 쓰고, 누가 누구인지 가려 짚지 않는다. 제목으로 확인되지 않으면",
    "   '배우'·'출연진'·'참석자' 같은 일반 표현으로 쓴다.",
    "4. **제목과 사진이 맞지 않으면 사진을 따른다.** 사진이 위 작품/키워드·제목의 것으로 보이지 않거나(다른 행사·다른 작품·다른 인물)",
    "   확인되지 않으면 작품명을 빼거나 보이는 그대로 쓴다. 키워드에 맞추려고 문장을 만들어 내지 않는다.",
    "5. **출처는 출처 페이지 도메인 기준이다.** `kinolights.com`일 때만 " +
      (language === "en" ? '"Photo: Kinolights"' : '"사진=키노라이츠"') +
      "를 붙인다(공식 스틸일 때만 '공식 스틸'이라 쓴다).",
    "   그 외에는 도메인이나 제목(예: 제목 끝 '- 스포츠경향')으로 매체명이 **확실할 때만** 매체명을 붙이고, 모르면 **출처를 생략**한다. 매체를 추측하지 않는다.",
    "6. 획득 방식 꼬리('— 웹 검색' 등)를 쓰지 않는다. 한 줄, " + CAPTION_MAX_CHARS + "자 이내.",
    ...(language === "en"
      ? [
          "7. **캡션은 영어로 쓴다** - 독자는 한국어를 모른다. 출처도 영어로: \"Photo: Kyunghyang Shinmun\", \"Source: Yonhap News\"처럼 매체명을 로마자로.",
        ]
      : ['7. 출처 표기는 "사진=ENA", "출처: 뉴시스" 형식이다.']),
    "",
    '마지막 줄에 JSON 한 줄만 답한다: {"caption": "이미지 소개 + 출처 한 줄"}',
  ].join("\n");
}

/** 응답에서 캡션을 뽑는다. 빈 값·너무 긴 값·여러 줄이면 null. */
export function parseCaptionOutput(output: string): string | null {
  const parsed = extractTrailingJson(output) as { caption?: unknown } | null;
  if (!parsed || typeof parsed.caption !== "string") return null;
  const caption = parsed.caption
    .replace(/\s*[—-]\s*웹 검색\s*$/u, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!caption || caption.length > CAPTION_MAX_CHARS * 2) return null;
  return caption;
}

/**
 * 최종 이미지를 열어 보고 캡션 한 줄을 쓴다. 호출 실패·빈 응답이면 null - 호출부가 폴백한다
 * (마커 설명으로 떨어지지 않는다). 비전 1콜(보통 15~40초).
 */
export async function writeCaptionFromImage(
  input: CaptionFromImageInput,
  run: typeof runHeadlessClaude = runHeadlessClaude
): Promise<string | null> {
  try {
    const result = await run({
      prompt: buildCaptionPrompt(input),
      allowedTools: ["Read"],
      permissionMode: "acceptEdits",
      timeoutMs: 120_000,
    });
    if (!result.ok) return null;
    return parseCaptionOutput(result.output);
  } catch {
    return null;
  }
}
