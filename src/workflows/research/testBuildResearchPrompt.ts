// buildResearchPrompt 테스트. Node가 조율만 하는지(규격은 researcher.md 참조, 컨텍스트+경로만 주입) 확인.

import { buildResearchPrompt } from "./buildResearchPrompt.js";
import type { SourceInsert } from "../../types/database.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`❌ ${message}`);
}

function main(): void {
  console.log("▶ buildResearchPrompt 테스트 시작\n");

  const baseline: SourceInsert[] = [
    { job_id: "j1", title: "질병관리청 안내", url: "https://kdca.go.kr/a", authority: "official" },
    { job_id: "j1", title: "맘카페 후기", url: "https://cafe.naver.com/b", authority: "community" },
  ];

  const prompt = buildResearchPrompt({
    job: { keyword: "아기 밤중수유 끊는 시기", headline: "밤중수유 언제 끊나", category: "parenting" },
    baselineSources: baseline,
    outputPath: "/repo/research/아기-밤중수유-끊는-시기.md",
    today: "2026-09-01",
  });

  assert(prompt.includes("prompts/research/researcher.md"), "규격 문서를 Read하라는 지시가 있어야 한다");
  assert(prompt.includes("아기 밤중수유 끊는 시기"), "키워드가 프롬프트에 있어야 한다");
  assert(prompt.includes("2026-09-01"), "오늘 날짜가 프롬프트에 있어야 한다");
  assert(prompt.includes("parenting"), "topic(category)이 프롬프트에 있어야 한다");
  assert(prompt.includes("/repo/research/아기-밤중수유-끊는-시기.md"), "정확한 출력 경로가 박혀 있어야 한다");
  assert(prompt.includes("https://kdca.go.kr/a") && prompt.includes("https://cafe.naver.com/b"), "baseline 출처 URL이 나열돼야 한다");
  assert(prompt.includes("[official]") && prompt.includes("[community]"), "baseline 등급이 표시돼야 한다");
  assert(prompt.includes("WebSearch"), "빈칸 보강에 WebSearch를 쓰라는 지시가 있어야 한다");
  console.log("✅ 규격 참조 + 컨텍스트 + baseline + 정확한 경로 주입");

  // baseline이 비면 그 사실을 알린다.
  const empty = buildResearchPrompt({
    job: { keyword: "x", headline: null, category: null },
    baselineSources: [],
    outputPath: "/repo/research/x.md",
    today: "2026-09-01",
  });
  assert(empty.includes("없음") && empty.includes("직접 조사"), "baseline이 비면 '전부 직접 조사' 안내");
  console.log("✅ baseline 비었을 때 안내");

  // 재조사 안내(2026-10-02): 있을 때만, 무엇이 모자랐는지 그대로 들어간다.
  const retry = buildResearchPrompt({
    job: { keyword: "x", headline: null, category: null },
    baselineSources: [],
    outputPath: "/repo/research/x.md",
    today: "2026-10-02",
    retryHint: "공식 자료(공공기관·법원 등)가 1건뿐이에요. 2건 이상 있어야 해요.",
  });
  assert(retry.includes("재조사") && retry.includes("공식 자료(공공기관·법원 등)가 1건뿐"), "재조사 안내에 모자란 점이 들어가야 한다");
  assert(!empty.includes("재조사"), "일반 조사에는 재조사 안내가 없어야 한다");
  console.log("✅ 재조사 안내 - 모자랐던 점 전달, 일반 조사에는 없음");

  // 인물 백과(2026-10-13): category로 분기한다. brief type(celebrity)이 있어도 researcher.md를 싣지 않는다.
  const person = buildResearchPrompt({
    job: { keyword: "진선규", headline: "100일의 거짓말", category: "person" },
    baselineSources: [],
    outputPath: "/repo/research/진선규.md",
    today: "2026-10-13",
    personBackground: "신작 공개 이후 연기 재조명",
    brief: {
      type: "celebrity",
      questions: ["Q?"],
      autocomplete: [],
    } as unknown as NonNullable<Parameters<typeof buildResearchPrompt>[0]["brief"]>,
  });
  assert(person.includes("prompts/research/person-researcher.md"), "person은 person-researcher.md를 읽혀야 한다");
  assert(!person.includes("- prompts/research/researcher.md"), "person은 researcher.md를 읽히면 안 된다");
  assert(!person.includes("celebrity") && !person.includes("§4-1"), "person은 브리프 프로파일 오버라이드를 싣지 않는다");
  assert(person.includes("/repo/research/진선규.md") && person.includes("신작 공개 이후 연기 재조명"), "person: 출력 경로와 background 주입");
  // 종합 키워드 입력 툴(2026-10-19): 인물 트랙으로 보낸 링크·긴 글의 소스 본문도 person 프롬프트에 실린다.
  const personWithSource = buildResearchPrompt({
    job: { keyword: "진선규", headline: null, category: "person" },
    baselineSources: [],
    outputPath: "/repo/research/진선규.md",
    today: "2026-10-19",
    userSourceText: "배우 진선규가 ...(블로그 발췌)",
    userSourceUrl: "https://m.blog.naver.com/x/1",
  });
  assert(personWithSource.includes("사용자 제공 소스 텍스트") && personWithSource.includes("블로그 발췌"), "person: userSourceText 주입");
  assert(!person.includes("사용자 제공 소스 텍스트"), "person: 소스 없으면 절 생략");
  assert(!buildResearchPrompt({ job: { keyword: "x", headline: null, category: "entertainment" }, baselineSources: [], outputPath: "/r/x.md", today: "2026-10-13" }).includes("person-researcher"), "다른 카테고리는 person 규격을 싣지 않는다");
  console.log("✅ person 분기 - person-researcher.md만, 브리프 오버라이드 없음");

  console.log("\n✅ buildResearchPrompt 테스트 완료");
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}

// --- 기획 브리프 주입(2026-09-17) - 질문·유형 프로파일·미해결 기록 지시가 실린다 ----------------
{
  const withBrief = buildResearchPrompt({
    job: { keyword: "국중박 분장놀이", headline: null, category: "entertainment" },
    baselineSources: [],
    outputPath: "/tmp/r.md",
    today: "2026-09-17",
    brief: {
    type: "event" as const,
    hook: "모델 이혜정이 간돌검 분장으로 결선에 올랐다",
    questions: ["무슨 행사인가", "왜 화제인가", "눈에 띄는 출품작은", "언제 어디서", "직접 가서 볼 수 있나"],
    action: "9월 19일 열린마당 현장 관람",
    autocomplete: ["국중박 분장놀이 결선", "국중박 분장놀이 상금"],
    generatedAt: "2026-09-17T00:00:00.000Z",
  },
  });
  for (const needle of ["Q5. 직접 가서 볼 수 있나", "`event` 프로파일", "Q{n} 미해결", "국중박 분장놀이 상금"]) {
    if (!withBrief.includes(needle)) throw new Error(`❌ 브리프 지시가 빠졌습니다: ${needle}`);
  }
  const withoutBrief = buildResearchPrompt({
    job: { keyword: "k", headline: null, category: null },
    baselineSources: [],
    outputPath: "/tmp/r.md",
    today: "2026-09-17",
  });
  if (withoutBrief.includes("기획 브리프")) throw new Error("❌ 브리프 없는데 브리프 블록이 붙었습니다");
  console.log("✅ 기획 브리프 주입 - 질문·프로파일·미해결 지시, 없으면 생략");
}


// --- 인스타 원본 자료가 프롬프트에 실린다 -----------------------------------------------------
// 사용자가 직접 고른 게시물이 1차 근거인데 조용히 사라지면 그 job은 근거 없이 조사된다.
{
  const CONTEXT = "@whyissuenow 게시물: 카페 대란 현장 사진 3장 + 캡션 원문";
  const prompt = buildResearchPrompt({
    job: { keyword: "카페 대란", headline: null, category: "community" },
    baselineSources: [],
    outputPath: "/tmp/r.md",
    today: "2026-09-24",
    sourceContext: CONTEXT,
  });
  if (!prompt.includes(CONTEXT)) throw new Error("❌ 인스타 원본 자료가 빠졌습니다");
  // 없으면 블록 자체가 붙지 않는다.
  const without = buildResearchPrompt({
    job: { keyword: "k", headline: null, category: null },
    baselineSources: [],
    outputPath: "/tmp/r.md",
    today: "2026-09-24",
  });
  if (without.includes("원본 자료")) throw new Error("❌ 원본 자료가 없는데 블록이 붙었습니다");
  console.log("✅ 인스타 원본 자료 - 주입, 없으면 생략");

  // 사용설명서(koreaplain) 분기 + 🌏 국제(변환기 출처, 2026-10-29) 보강
  const koreaplainBase = { job: { keyword: "남산 케이블카 타는 법", headline: null, category: "kscene" }, baselineSources: [] as SourceInsert[], outputPath: "/tmp/r.md", today: "2026-10-29" };
  const koreaplainGo = buildResearchPrompt({ ...koreaplainBase, job: { ...koreaplainBase.job, keyword: "how to ride namsan cable car" } });
  assert(koreaplainGo.includes("category=kscene(해외 독자용 한국 사용설명서)") && koreaplainGo.includes("keyword는 영문 검색 질의다"), "koreaplain 분기");
  assert(!koreaplainGo.includes("한글일 수 있다"), "Go 버튼 job(변환기 아님)에는 보강 줄이 없다");
  const koreaplainConverter = buildResearchPrompt({ ...koreaplainBase, converterSource: true, userSourceText: "케이블카 안내문" });
  for (const needle of ["keyword·소스 텍스트가 한글일 수 있다", "영문 질의로도 바꿔", "사용자가 보낸 소재가 곧 주제다", "에버그린 제한 때문에 소재를 버리거나", "사용자 제공 소스 텍스트", "케이블카 안내문"]) {
    assert(koreaplainConverter.includes(needle), `국제(변환기) 보강: ${needle}`);
  }
  assert(koreaplainConverter.includes("category=kscene(해외 독자용 한국 사용설명서)"), "기존 koreaplain 분기는 유지된 채 보강만 덧붙는다");
  const nonKoreaplainConverter = buildResearchPrompt({ ...koreaplainBase, job: { ...koreaplainBase.job, category: "incident" }, converterSource: true });
  assert(!nonKoreaplainConverter.includes("한글일 수 있다"), "koreaplain이 아니면 converterSource는 무시");
  // 현지 관행 조사(2026-10-30 로컬 정체성 개정 §F) - 집필 레이어 3개의 유일한 재료다.
  for (const needle of [
    "현지 관행 조사",
    "## 12. 현지 관행 (Local practice)",
    "local_practice_rows: N",
    "검색 하한은 8회",
    "공식 페이지 4건 하한은 그대로",
    "수치·요금·시간의 근거로는 쓰지 않는다",
    "관행 미확보",
  ]) {
    assert(koreaplainGo.includes(needle), `현지 관행 지시: ${needle}`);
  }
  assert(koreaplainConverter.includes("현지 관행 조사"), "변환기 job에도 현지 관행 지시가 붙는다");
  const nonKoreaplain = buildResearchPrompt({ ...koreaplainBase, job: { ...koreaplainBase.job, category: "incident" } });
  assert(!nonKoreaplain.includes("현지 관행 조사") && !nonKoreaplain.includes("local_practice_rows"), "koreaplain이 아니면 현지 관행 지시가 없다");
  // 한국 음식 소개 전환(2026-11-25) + 고정 구성(2026-12-02): koreaplain job에 음식 체크리스트·다섯 절 순서·간단 레시피 수집 지시가 붙고,
  // 다른 트랙에는 없다. 옛 "레시피 미수집" 지시는 남지 않는다(집필의 마지막 절이 레시피다).
  assert(koreaplainGo.includes("음식 소개 주제(researcher.md §4-2a") && koreaplainGo.includes("유래 → 역사 → 먹는 법 → 유명 식당 → 집에서 만드는 간단 레시피"), "koreaplain 음식 소개 지시");
  assert(koreaplainGo.includes("**간단 레시피**") && !koreaplainGo.includes("레시피는 모으지 않는다"), "간단 레시피 수집 지시(옛 미수집 지시 없음)");
  assert(!nonKoreaplain.includes("음식 소개 주제"), "koreaplain이 아니면 음식 소개 지시가 없다");
  console.log("✅ koreaplain 분기 + 🌏 국제(변환기) 한글 입력 보강 + 현지 관행 §12");
}
