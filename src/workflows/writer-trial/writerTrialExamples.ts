// 시험용 발행본 예시 목록(카테고리별). 글 전문은 저장소에 두지 않는다(공개 저장소 - gemini-person/geminiPersonExamples.ts 머리말).
// 읽기·캐시·같은 주제 제외는 기존 loadExamplePosts를 재사용한다.
//
//  - 인물(person): `WRITER_TRIAL_EXAMPLES_PERSON`, 없으면 기존 인물 그림자 트랙의 기본 5편.
//  - 엔터(entertainment·ott·기본 트랙): `WRITER_TRIAL_EXAMPLES_ENTERTAINMENT`(콤마 구분 whyissuenow 글 번호). 기본값이 없다 -
//    사용자가 고른 엔터 발행본 번호를 맥미니 .env에 넣어야 한다. 비면 예시 없이 돌고 variant.warning에 남는다.
// `none`이면 예시 없음.

import type { WriterTrialKind } from "../../config/writerTrial.js";
import { DEFAULT_EXAMPLE_LOG_NOS, exampleLogNos, loadExamplePosts } from "../gemini-person/geminiPersonExamples.js";
import type { ExamplePost, LoadExamplesDeps } from "../gemini-person/geminiPersonExamples.js";

export function trialExampleLogNos(kind: WriterTrialKind, env: NodeJS.ProcessEnv = process.env): string[] {
  if (kind === "person") {
    const raw = env.WRITER_TRIAL_EXAMPLES_PERSON;
    return raw && raw.trim() ? exampleLogNos(raw) : DEFAULT_EXAMPLE_LOG_NOS;
  }
  const raw = env.WRITER_TRIAL_EXAMPLES_ENTERTAINMENT;
  return raw && raw.trim() ? exampleLogNos(raw) : [];
}

export async function loadTrialExamples(
  kind: WriterTrialKind,
  topic: string,
  deps: LoadExamplesDeps & { logNos?: string[] } = {}
): Promise<{ examples: ExamplePost[]; missing: string[]; excludedSamePerson: string[] }> {
  return loadExamplePosts(topic, deps.logNos ?? trialExampleLogNos(kind), deps);
}
