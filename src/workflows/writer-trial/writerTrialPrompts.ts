// writer 2단계 시험의 제미나이 프롬프트(G1·G2). **의도적으로 zero-base다** - 저장소의 작성 규격(researcher.md, writer.md,
// core-rules.md, style/*, rules/*, seo-guide, 금지 표현·분량·구조·어조 지침)을 import하거나 인라인하지 않는다.
// 사용자 한 줄 지시문 + 발행본 예시 + (G2만) 운영 조사 파일이 전부다. testWriterTrial.ts가 규격 문장 혼입을 대조한다.
//
// G1: 조사 호출(자체 조사) -> 집필 호출.  G2: 보강 검색 호출(운영 조사 파일에서 부족한 것만) -> 집필 호출.

import type { WriterTrialKind } from "../../config/writerTrial.js";
import type { GeminiPersonExample } from "../gemini-person/geminiPersonPrompts.js";

/**
 * 설계 §2의 사용자 한 줄 지시문. [주제]는 job 키워드(= 브리프가 만들어진 주제)다.
 * targetChars(writer 3단계 운영 집필만): 괄호 안의 "(원고 글자 상한 없음)"을 "(분량은 공백 포함 약 N자)"로 바꾼다 -
 * 설계 §1-2 "한 줄 지시에 분량만 더한다". 시험(G1·G2)과 보강 조사 프롬프트는 넘기지 않으므로 블라인드 때와 같다.
 */
export function trialInstruction(kind: WriterTrialKind, topic: string, targetChars?: number): string {
  const tail = targetChars ? lengthInstruction(targetChars) : "(원고 글자 상한 없음)";
  return kind === "person"
    ? `${topic} 최근 소식과 이전 작품 내용, 배역, 화제, 이슈 총 정리 ${tail}`
    : `${topic} 새 소식과 이전 내용, 출연자, 화제, 이슈 총 정리 ${tail}`;
}

/** 운영 집필 분량 한 줄(괄호 포함). zero-base 테스트가 이 문구만 허용한다. */
export function lengthInstruction(targetChars: number): string {
  return `(분량은 공백 포함 약 ${targetChars.toLocaleString("en-US")}자)`;
}

const RESEARCH_TAIL = "필요한 자료를 직접 판단해 조사하고 정리하라. 출처 URL을 남겨라.";
const OUTPUT_CONTRACT =
  "출력 형식은 이것만 지켜라. 첫 줄은 `# 제목`이고, 그 아래부터 마크다운 본문이다. 그 밖의 설명이나 인사말은 붙이지 마라.";

/**
 * 운영 집필(writer 3단계)의 제목 한 줄(2026-12-23 사용자 지시: "명대사, 총정리, 화제 이슈, 이슈 등처럼 주제 키워드 나열
 * 말고 후킹라인으로"). 위 지시문의 항목 나열("…출연자, 화제, 이슈 총 정리")을 제미나이가 제목 꼬리에 그대로 옮겨 적어
 * 12/13~12/22 엔터·인물 제목 8건이 전부 "…·출연자·이슈 총정리"로 끝났다. 시험(G1·G2 블라인드)에는 넣지 않는다.
 */
export const OPERATIONAL_TITLE_RULE =
  "제목은 주제 요청에 적힌 항목(새 소식, 이전 내용, 출연자, 화제, 이슈, 총정리, 명대사 같은 말)을 나열하지 마라. 이 글에서 독자가 가장 궁금해할 한 지점을 짚어, 눌러 보고 싶어지는 후킹라인 한 문장으로 써라.";

/** G1 호출 1: 자체 조사. */
export function buildG1ResearchPrompt(kind: WriterTrialKind, topic: string): string {
  return [`네이버 블로그 글을 쓰려 한다. 주제 요청은 다음과 같다.`, trialInstruction(kind, topic), RESEARCH_TAIL].join("\n");
}

/** G2 호출 1: 운영 조사 파일을 주고 **부족한 부분만** 웹 검색으로 보강하게 한다. */
export function buildG2SupplementPrompt(kind: WriterTrialKind, topic: string, researchFile: string): string {
  return [
    "네이버 블로그 글을 쓰려 한다. 주제 요청은 다음과 같다.",
    trialInstruction(kind, topic),
    "아래에 이미 조사된 자료가 있다. 이 자료로 충분한 부분은 다시 찾지 말고, 요청에 비해 부족하거나 빠진 부분만 웹 검색으로 조사해 정리하라. 출처 URL을 남겨라.",
    "",
    "[이미 조사된 자료]",
    researchFile,
  ].join("\n");
}

function exampleBlock(kind: WriterTrialKind, examples: readonly GeminiPersonExample[]): string[] {
  if (examples.length === 0) return [];
  const label = kind === "person" ? "인물 글" : "엔터 글";
  return [
    "",
    `아래는 이 블로그에 실제로 발행된 ${label} ${examples.length}편이다. 이 블로그의 글이 어떤 문체와 구성으로 쓰이는지 참고하라.`,
    "다만 다른 주제의 글이니 내용(사실·작품·수치)은 가져오지 말고, 사실은 아래 조사 자료만 따른다.",
    ...examples.flatMap((ex, i) => ["", `[발행본 예시 ${i + 1}]`, ex.title ? `제목: ${ex.title}` : "", ex.body].filter((line) => line !== "")),
  ];
}

/** 집필 호출(G1·G2 공통 모양). G2는 운영 조사 파일과 보강 노트를 함께 준다. */
export function buildTrialWritePrompt(input: {
  kind: WriterTrialKind;
  topic: string;
  researchNotes: string;
  /** G2일 때만: 운영 조사 파일. */
  operationalResearch?: string;
  examples?: readonly GeminiPersonExample[];
  /** writer 3단계 운영 집필만: 분량 목표(공백 포함). 없으면 시험 때 문구 그대로다. */
  targetChars?: number;
}): string {
  const materials = input.operationalResearch
    ? ["[조사 자료 1 - 기존 조사]", input.operationalResearch, "", "[조사 자료 2 - 보강 조사]", input.researchNotes]
    : ["[조사 자료]", input.researchNotes];
  return [
    "아래 자료를 바탕으로 네이버 블로그 글을 한국어로 써라. 주제 요청은 다음과 같다.",
    trialInstruction(input.kind, input.topic, input.targetChars),
    // 분량 목표가 있으면 "분량은 네가 판단" 부분만 뺀다(지시끼리 어긋나지 않게). 그 밖의 문장은 시험 때와 같다.
    input.targetChars ? "글의 구성과 어조는 네가 판단해서 정한다." : "글의 구성, 분량, 어조는 네가 판단해서 정한다.",
    "",
    OUTPUT_CONTRACT,
    // 운영 집필만 제목 한 줄을 더한다(OPERATIONAL_TITLE_RULE). 분량 목표 유무가 운영/시험을 가른다(위 targetChars).
    ...(input.targetChars ? [OPERATIONAL_TITLE_RULE] : []),
    ...exampleBlock(input.kind, input.examples ?? []),
    "",
    ...materials,
  ].join("\n");
}
