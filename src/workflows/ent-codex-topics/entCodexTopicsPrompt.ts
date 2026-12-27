// Codex 라인 프롬프트(2026-12-10). **내용 가이드를 넣지 않는다** - 세 가지만 준다:
//   1) "이 블로그에 오늘 새로 올릴 데일리 포스팅 주제 10건을 제안하라" + 오늘 날짜
//   2) 블로그 주소와 RSS 최근 글 목록(제목·링크·날짜) - 블로그 성격을 파악하는 참고 자료일 뿐이라고 못 박는다.
//      2026-12-15 사용자 지시: 목록만 주니 Codex가 올라간 글의 후속편을 제안했다. 원하는 것은 블로그에 맞는 그날의 새 주제다.
//      2026-12-27 사용자 지시: "이 키워드가 네이버 모바일 홈판에 뜰 만한 주제인가 검토 후 추천할 것" - 한 문장을 더했다.
//      (내용 가이드를 넣지 않는다는 원칙의 예외이며, 사용자가 직접 정한 미션이다. 판단 기준은 Codex에 맡긴다.)
//   3) 출력 JSON 형식(파싱을 위한 규격일 뿐 주제 선정 기준이 아니다)
// 원문은 테스트(testEntCodexTopics)가 통째로 고정한다 - 문장을 바꾸면 테스트가 깨지고, 그것이 "가이드를 슬쩍 넣지 않는다"는 장치다.

import { ENT_CODEX_BLOG_URL, ENT_CODEX_TOPIC_COUNT } from "../../config/entCodexTopics.js";

export type EntCodexRssPost = { title: string; link: string; date: string };

export function buildEntCodexTopicsPrompt(input: { today: string; posts: readonly EntCodexRssPost[] }): string {
  const list = input.posts.length > 0 ? input.posts.map((post) => `- ${post.date} ${post.title} ${post.link}`).join("\n") : "(없음)";
  return [
    `오늘은 ${input.today}입니다.`,
    `아래 블로그에 오늘 새로 올릴 데일리 포스팅 주제 ${ENT_CODEX_TOPIC_COUNT}건을 제안하세요.`,
    `최근 글 목록은 이 블로그가 어떤 분야와 독자를 다루는지 파악하는 참고 자료입니다. 이미 올라간 글의 후속편이나 이어 쓰기가 아니라, 오늘 새로 쓸 만한 독립된 주제를 찾으세요. 이미 다룬 주제와 겹치지 않게 합니다.`,
    `각 주제가 네이버 모바일 홈판(메인 피드)에 노출될 만한 주제인지 검토하고, 그럴 만한 주제를 추천하세요. summary에 그렇게 판단한 이유를 담습니다.`,
    ``,
    `블로그: ${ENT_CODEX_BLOG_URL}`,
    ``,
    `최근 글 목록(날짜 제목 링크):`,
    list,
    ``,
    `출력 형식: {"topics": [...]} JSON 하나만 출력합니다. topics는 ${ENT_CODEX_TOPIC_COUNT}개, 각 항목은 {"keyword": 주제어, "headline": 제목 한 줄, "summary": 20자 안팎 한 줄 이유}입니다.`,
  ].join("\n");
}

/** `codex exec --output-schema`용. 구조화 출력은 최상위가 객체여야 해서 배열을 `topics`로 감싼다(프롬프트에도 같은 모양으로 적는다). */
export const ENT_CODEX_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["topics"],
  properties: {
    topics: {
      type: "array",
      minItems: ENT_CODEX_TOPIC_COUNT,
      maxItems: ENT_CODEX_TOPIC_COUNT,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["keyword", "headline", "summary"],
        properties: {
          keyword: { type: "string" },
          headline: { type: "string" },
          summary: { type: "string" },
        },
      },
    },
  },
};
