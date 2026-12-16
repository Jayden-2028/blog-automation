// publishArticleToBlogspot 오케스트레이션 테스트. 모든 의존성(DB/LLM/Blogger)을 주입한다.
import { publishArticleToBlogspot } from "./publishArticleToBlogspot.js";
import { BLOGGER_CONFIG } from "../../config/publishTargets.js";
import { startOfKstDay } from "../../services/supabase/repositories/publicationRepository.js";
import type { ArticleJobRow, ArticleRow, PublicationRow } from "../../types/database.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`❌ ${message}`);
}

/**
 * 기본은 **사용설명서(kscene) 트랙**이다(2026-11-18). Blogger로 나가는 트랙이 그것뿐이라,
 * 상한·초안·본문 변환 같은 일반 동작도 이 경로로 검증한다. metadata는 **덮어쓰지 않고 합친다** -
 * 예전처럼 통째로 갈아 끼우면 `metadata: { draftMeta: ... }`를 넘긴 케이스가 조용히 트랙을 잃고
 * 발행 대상 없음으로 떨어진다. 비-사용설명서를 보려면 `metadata: { track: "entertainment" }`로 명시한다.
 */
function job(overrides: Partial<ArticleJobRow> = {}): ArticleJobRow {
  const { metadata, ...rest } = overrides;
  return {
    id: "job-1",
    source_run_id: 1,
    source_rank: 1,
    keyword: "근로장려금 지급일",
    headline: null,
    seed_query: "근로장려금",
    category: "living",
    total_score: 60,
    score_breakdown: null,
    status: "approved",
    selected_at: "2026-08-31T00:00:00Z",
    selected_via: "telegram",
    created_at: "2026-08-31T00:00:00Z",
    updated_at: "2026-08-31T00:00:00Z",
    ...rest,
    metadata: { track: "kscene", ...((metadata as Record<string, unknown>) ?? {}) },
  } as ArticleJobRow;
}

function article(overrides: Partial<ArticleRow> = {}): ArticleRow {
  return {
    id: 1,
    keyword_id: null,
    job_id: "job-1",
    title: "기준 원고 제목",
    content: "## 섹션\n\n본문 내용입니다. ".repeat(20),
    status: "approved",
    ai_model: "claude",
    platform: null,
    created_at: "2026-08-31T00:00:00Z",
    updated_at: "2026-08-31T00:00:00Z",
    ...overrides,
  };
}

// 2026-11-18: Blogger로 나가는 트랙은 사용설명서 하나뿐이라, 일반 동작(상한·초안·본문 변환)도
// 그 트랙으로 검증한다. 옛 한국어 블로그(whynowissue)가 폐쇄되면서 비-사용설명서 job은
// blogId가 없어 `disabled`로 떨어진다 - 그 사실 자체는 아래 resolveBloggerTarget 케이스에서 본다.
const KSCENE_TEST_BLOG_ID = "506709987398630214";

const baseDeps = {
  enabled: true,
  koreaplainBlogId: KSCENE_TEST_BLOG_ID,
  loadJob: async () => job(),
  loadArticles: async () => [article()],
  loadJobPublications: async () => [] as PublicationRow[],
  savePublication: async (i: { articleId: number; status: PublicationRow["status"]; publishedUrl: string | null }) =>
    ({ id: 99, article_id: i.articleId, platform: "blogspot", status: i.status, published_url: i.publishedUrl, published_at: null, created_at: "x" }) as PublicationRow,
  countToday: async () => 0,
  // 실제 Bing 호출 방지(.env에 키가 있어도 테스트는 네트워크를 타지 않는다). 전용 케이스에서만 스텁을 넣는다.
  bing: false as const,
  generateInfographic: false as const,
  insertPost: async () => ({ ok: true as const, postId: "p1", url: "https://b.example.com/p1.html", isDraft: true }),
};

async function main(): Promise<void> {
  console.log("▶ publishArticleToBlogspot 테스트 시작\n");

  // 1) disabled -> reason: disabled
  const disabled = await publishArticleToBlogspot("job-1", { ...baseDeps, enabled: false });
  assert(disabled.ok === false && disabled.reason === "disabled", "disabled 처리 실패");
  console.log("✅ enabled=false -> disabled");

  // 2) job이 approved가 아니면 skip
  const notApproved = await publishArticleToBlogspot("job-1", { ...baseDeps, loadJob: async () => job({ status: "review" }) });
  assert(notApproved.ok === false && notApproved.reason === "job_not_approved", "미승인 처리 실패");
  console.log("✅ approved 아님 -> job_not_approved");

  // 3) 일일 상한 도달 -> daily_limit.
  const limited = await publishArticleToBlogspot("job-1", {
    ...baseDeps,
    // 설정값을 그대로 읽는다 - 상한을 조정할 때마다 테스트가 깨지면 안 된다(2026-09-21 5 -> 20).
    countToday: async () => BLOGGER_CONFIG.dailyLimit,
  });
  assert(limited.ok === false && limited.reason === "daily_limit", "일일 상한 처리 실패");
  console.log("✅ 일일 상한 -> daily_limit");

  // 4) 정상: 작성 단계 원고 그대로 draft 발행 + 본문 끝 해시태그 줄은 뗀다 + draftMeta의 검색 설명 전달
  let html4 = "";
  let desc4: string | null | undefined;
  const ok = await publishArticleToBlogspot("job-1", {
    ...baseDeps,
    loadJob: async () => job({ metadata: { draftMeta: { searchDescription: "초안 검색 설명", slug: null, shortName: null, tags: [] } } }),
    loadArticles: async () => [article({ content: "본문입니다.\n\n#태그1 #태그2" })],
    insertPost: async (input) => {
      html4 = input.contentHtml;
      desc4 = input.searchDescription;
      return baseDeps.insertPost();
    },
  });
  assert(ok.ok === true && ok.isDraft === true, `정상 발행 실패 (${JSON.stringify(ok)})`);
  assert(!html4.includes("#태그1") && html4.includes("본문입니다."), `해시태그 줄은 본문에서 빠져야 한다 (${html4})`);
  assert(desc4 === "초안 검색 설명", `draftMeta의 검색 설명이 전달돼야 한다 (${desc4})`);
  console.log("✅ 정상 -> 작성 단계 원고 그대로 draft 발행 + 기록");

  // 5) 멱등성: 배리에이션 article이 이미 있고 그 publication이 published면 재발행 안 함
  let insertCalls = 0;
  const already = await publishArticleToBlogspot("job-1", {
    ...baseDeps,
    loadArticles: async () => [article(), article({ id: 2, platform: "blogspot" })],
    loadJobPublications: async (articleIds: number[]) =>
      articleIds.includes(2)
        ? [{ id: 7, article_id: 2, platform: "blogspot", status: "published", published_url: "https://b/x", published_at: null, created_at: "x" } as PublicationRow]
        : [],
    // 주소로도 postId를 못 찾는 옛 기록 - 덮어쓰기 없이 "이미 발행됨"으로 끝나야 한다.
    findPostIdByPath: async () => null,
    insertPost: async () => {
      insertCalls++;
      return baseDeps.insertPost();
    },
  });
  assert(already.ok === true && already.alreadyDone === true, `멱등성 실패 (${JSON.stringify(already)})`);
  assert(insertCalls === 0, "이미 발행된 배리에이션은 insertPost를 호출하면 안 된다");
  console.log("✅ 멱등성 -> 이미 발행됨이면 재발행 없음");

  // 6) Blogger insert 실패 -> failed 기록 + reason blogger_failed
  let savedFailed = false;
  const failed = await publishArticleToBlogspot("job-1", {
    ...baseDeps,
    insertPost: async () => ({ ok: false as const, stage: "insert", error: "quota" }),
    savePublication: async (i) => {
      if (i.status === "failed") savedFailed = true;
      return baseDeps.savePublication(i);
    },
  });
  assert(failed.ok === false && failed.reason === "blogger_failed", "Blogger 실패 처리 실패");
  assert(savedFailed, "실패도 publications에 기록해야 한다");
  console.log("✅ Blogger 실패 -> blogger_failed + failed 기록");

  // 7) 배리에이션 재사용 경로(이미 있음)에서 job.metadata.channelMeta.blogspot의 searchDescription을
  //    복구해 insertPost에 넘겨야 한다(2026-09-15 재배선 - prepareManuscript.ts가 이미 만들어 둔
  //    배리에이션을 재사용할 때 검색 설명을 잃던 문제).
  let insertedSearchDescription: string | null | undefined;
  const reused = await publishArticleToBlogspot("job-1", {
    ...baseDeps,
    loadJob: async () =>
      job({ metadata: { channelMeta: { blogspot: { searchDescription: "복구된 설명", slug: null, tags: [] } } } }),
    loadArticles: async () => [article(), article({ id: 2, platform: "blogspot", content: "재사용 본문" })],
    insertPost: async (input) => {
      insertedSearchDescription = input.searchDescription;
      return baseDeps.insertPost();
    },
  });
  assert(reused.ok === true, `배리에이션 재사용 발행 실패 (${JSON.stringify(reused)})`);
  assert(insertedSearchDescription === "복구된 설명", `재사용 시 searchDescription이 복구돼야 한다 (${insertedSearchDescription})`);
  console.log("✅ 배리에이션 재사용 -> job.metadata.channelMeta에서 searchDescription 복구");

  // 8) 본문의 [IMAGE: 설명] 마커가 job.metadata.images에서 확정된(url 있는) 이미지로 치환돼
  //    contentHtml에 실제 <img>로 들어가야 한다(마커 텍스트가 그대로 발행되면 안 된다).
  let insertedHtml = "";
  const withImages = await publishArticleToBlogspot("job-1", {
    ...baseDeps,
    loadJob: async () => job({ metadata: { images: [{ index: 1, description: "설명", prompt: null, url: "https://img.example.com/1.png", provider: "openai", fileName: "01.png" }] } }),
    loadArticles: async () => [article(), article({ id: 2, platform: "blogspot", content: "본문 시작\n\n[IMAGE: 설명]\n\n본문 끝" })],
    insertPost: async (input) => {
      insertedHtml = input.contentHtml;
      return baseDeps.insertPost();
    },
  });
  assert(withImages.ok === true, `이미지 포함 발행 실패 (${JSON.stringify(withImages)})`);
  assert(insertedHtml.includes("<img src=\"https://img.example.com/1.png\""), `확정 이미지가 HTML에 삽입돼야 한다 (${insertedHtml})`);
  assert(!insertedHtml.includes("[IMAGE:"), "발행 HTML에 마커 텍스트가 그대로 남으면 안 된다");
  console.log("✅ 확정된 자동 생성 이미지가 발행 HTML에 실제 <img>로 삽입됨");

  // 9) A/B 비교로 후보가 2장(아직 미확정)이면 마커를 그대로 두고 발행한다(엉뚱한 이미지 자동 선택 금지).
  let insertedHtmlAb = "";
  const withAbImages = await publishArticleToBlogspot("job-1", {
    ...baseDeps,
    loadJob: async () =>
      job({
        metadata: {
          images: [
            { index: 1, description: "설명", prompt: null, url: "https://img.example.com/a.png", provider: "openai", fileName: "01-openai.png" },
            { index: 1, description: "설명", prompt: null, url: "https://img.example.com/b.png", provider: "gemini", fileName: "01-gemini.png" },
          ],
        },
      }),
    loadArticles: async () => [article(), article({ id: 2, platform: "blogspot", content: "본문 시작\n\n[IMAGE: 설명]\n\n본문 끝" })],
    insertPost: async (input) => {
      insertedHtmlAb = input.contentHtml;
      return baseDeps.insertPost();
    },
  });
  assert(withAbImages.ok === true, "A/B 미확정 케이스도 발행은 진행돼야 한다");
  assert(insertedHtmlAb.includes("[IMAGE:"), "A/B 후보가 2장이면(미확정) 마커를 그대로 두고 발행해야 한다");
  console.log("✅ A/B 비교 미확정(후보 2장) -> 마커 유지한 채 발행");

  // 10) 초안 vs 공개에서 미충족 마커 처리가 갈린다(2026-09-16).
  //     초안: TODO 표시로 남긴다 / 공개: 독자에게 보이면 안 되므로 제거한다.
  const bodyWithWebSearchMarker =
    "본문 시작\n\n[IMAGE: 국가법령정보센터 조문 화면 — 웹 검색]\n\n본문 끝";
  const runWith = async (publishAsDraft: boolean): Promise<string> => {
    const original = BLOGGER_CONFIG.publishAsDraft;
    (BLOGGER_CONFIG as { publishAsDraft: boolean }).publishAsDraft = publishAsDraft;
    let html = "";
    try {
      await publishArticleToBlogspot("job-1", {
        ...baseDeps,
        loadArticles: async () => [article(), article({ id: 2, platform: "blogspot", content: bodyWithWebSearchMarker })],
        insertPost: async (input) => {
          html = input.contentHtml;
          return { ok: true as const, postId: "p", url: "u", isDraft: publishAsDraft };
        },
      });
    } finally {
      (BLOGGER_CONFIG as { publishAsDraft: boolean }).publishAsDraft = original;
    }
    return html;
  };

  const draftHtml = await runWith(true);
  assert(draftHtml.includes("[IMAGE:"), "초안에서는 마커를 TODO로 남겨야 한다");

  const publicHtml = await runWith(false);
  assert(!publicHtml.includes("[IMAGE:"), `공개 발행에서는 마커가 독자에게 보이면 안 된다 (${publicHtml})`);
  assert(publicHtml.includes("본문 시작") && publicHtml.includes("본문 끝"), "마커만 지우고 본문은 살려야 한다");
  console.log("✅ 초안 -> 마커 유지(TODO) / 공개 -> 마커 제거, 본문은 보존");

  // 일일 상한의 "오늘"은 한국시간 자정 기준이어야 한다(2026-09-21).
  // 실제로 도는 곳은 UTC 러너라, 로컬 자정을 쓰면 카운터가 한국시간 오전 9시에 초기화된다.
  // 밤에 상한에 걸린 원고가 다음 날 아침 9시까지 막혀, 사용자가 보는 "오늘"과 어긋났다.
  {
    // 한국시간 2026-09-21 08:00 (= UTC 2026-09-20 23:00). 로컬(UTC) 자정 기준이면 9/20으로
    // 새고, 한국시간 기준이면 9/21이 된다 - 둘이 갈리는 시각이라 여기서 잡힌다.
    const beforeNine = startOfKstDay(new Date("2026-09-20T23:00:00Z"));
    assert(beforeNine.toISOString() === "2026-09-20T15:00:00.000Z", `한국시간 자정이어야 한다 (${beforeNine.toISOString()})`);

    // 한국시간 자정 직후도 같은 날이어야 한다(경계가 하루 밀리면 안 된다).
    const justAfterMidnight = startOfKstDay(new Date("2026-09-20T15:00:00Z"));
    assert(justAfterMidnight.toISOString() === "2026-09-20T15:00:00.000Z", `자정 직후는 그날이어야 한다 (${justAfterMidnight.toISOString()})`);

    // 한국시간 자정 1분 전은 전날이다.
    const justBefore = startOfKstDay(new Date("2026-09-20T14:59:00Z"));
    assert(justBefore.toISOString() === "2026-09-19T15:00:00.000Z", `자정 직전은 전날이어야 한다 (${justBefore.toISOString()})`);
    console.log("✅ 일일 상한의 \"오늘\" - 한국시간 자정 기준");
  }

  // ---- 사용설명서(koreaplain) 트랙(개편3): 블로그 ID·라벨·이미지 복사 ----
  {
    const koreaplainJob = (metadata: Record<string, unknown> = {}) =>
      job({ category: "kscene", seed_query: "korean bbq", metadata: { track: "kscene", ...metadata } });
    const enBody = "Intro.\n\n[IMAGE: Grilling meat — 웹 검색]\n\nBody text.";
    const imgs = [
      { index: 1, description: "Grilling meat", prompt: null, url: "https://sb.example/a/1.webp", provider: "openai", fileName: "1.webp" },
      { index: 2, description: "Side dishes", prompt: null, url: "https://sb.example/a/2.webp", provider: "openai", fileName: "2.webp" },
    ];
    const enArticles = [article(), article({ id: 2, platform: "blogspot", title: "Korean BBQ Etiquette", content: `${enBody}\n\n[IMAGE: Side dishes — AI 생성]` })];

    // 대상 해석(순수)
    const t1 = (await import("./publishArticleToBlogspot.js")).resolveBloggerTarget(koreaplainJob(), "506709987398630214");
    assert(t1.track === "kscene" && t1.blogId === "506709987398630214" && t1.label === "Food & Dining", `사용설명서는 K-Scene blogId와 시드 라벨 (${JSON.stringify(t1)})`);
    const t2 = (await import("./publishArticleToBlogspot.js")).resolveBloggerTarget(job({ category: "living", metadata: { track: "entertainment" } }), "506709987398630214");
    // 2026-11-18: 옛 한국어 블로그(whynowissue)가 폐쇄돼 비-사용설명서 트랙은 Blogger 대상이 없다.
    // 라벨은 그대로 둔다 - 되살릴 때 쓰고, 지우면 라벨 표가 통째로 죽는다.
    assert(t2.track === "entertainment" && t2.blogId === undefined && t2.label === "생활정보", "엔터·사회 job은 Blogger 대상 없음(폐쇄) · 라벨은 유지");
    const t3 = (await import("./publishArticleToBlogspot.js")).resolveBloggerTarget(koreaplainJob(), undefined);
    assert(t3.blogId === undefined, "blogId가 없으면 undefined(whynowissue로 폴백하지 않는다)");
    const t4 = (await import("./publishArticleToBlogspot.js")).resolveBloggerTarget(job({ category: "kscene", seed_query: "예전 시드", metadata: { track: "kscene" } }), "1");
    assert(t4.label === "Living in Korea" && t4.labels.join() === "Living in Korea", "시드를 모르는 옛 job은 기본 라벨");
    // 2026-11-25 한국 음식 전환: 음식 시드 글은 상위 라벨 + 하위 라벨 두 개(상위가 첫 번째), 이전 시드 글은 라벨 하나 그대로.
    assert(t1.labels.join() === "Food & Dining", `이전 시드(korean bbq) 글은 라벨 하나 그대로 (${t1.labels.join()})`);
    const t5 = (await import("./publishArticleToBlogspot.js")).resolveBloggerTarget(job({ category: "kscene", seed_query: "chuncheon dakgalbi", metadata: { track: "kscene" } }), "1");
    assert(t5.label === "Food & Dining" && t5.labels.join("|") === "Food & Dining|Regional Food", `음식 시드는 상위+하위 라벨 (${t5.labels.join("|")})`);
    const t6 = (await import("./publishArticleToBlogspot.js")).resolveBloggerTarget(job({ category: "kscene", seed_query: "hotteok", metadata: { track: "kscene" } }), "1");
    assert(t6.labels.join("|") === "Food & Dining|Street Food & Desserts", `길거리·디저트 하위 라벨 (${t6.labels.join("|")})`);
    console.log("✅ koreaplain 대상 해석 - K-Scene blogId·영문 라벨(음식 시드는 상위+하위), 다른 트랙은 불변, 폴백 없음");

    // blogId 미설정이면 발행 호출 없이 disabled
    let called = 0;
    const noId = await publishArticleToBlogspot("job-1", {
      ...baseDeps, loadJob: async () => koreaplainJob(), loadArticles: async () => enArticles, koreaplainBlogId: undefined,
      insertPost: async () => { called += 1; return baseDeps.insertPost(); },
    });
    assert(noId.ok === false && noId.reason === "disabled" && noId.detail.includes("KSCENE_BLOGGER_BLOG_ID") && called === 0, "KSCENE_BLOGGER_BLOG_ID 없으면 발행하지 않는다");

    // 영어 라벨·이미지 복사 치환·기록
    let inserted: { contentHtml: string; labels?: string[] } | null = null;
    const saved: Record<string, unknown>[] = [];
    const rehostCalls: number[] = [];
    const run = (metadata: Record<string, unknown>, rehost: NonNullable<Parameters<typeof publishArticleToBlogspot>[1]>["rehostImages"]) =>
      publishArticleToBlogspot("job-1", {
        ...baseDeps, koreaplainBlogId: "506709987398630214", asDraft: false, tkmSite: false,
        loadJob: async () => koreaplainJob({ images: imgs, ...metadata }),
        loadArticles: async () => enArticles,
        insertPost: async (input) => { inserted = input; return { ok: true as const, postId: "p", url: "https://thekoreamanual.blogspot.com/p.html", isDraft: false }; },
        rehostImages: rehost,
        saveJobMetadata: async (_id, patch) => { saved.push(patch); },
      });
    const pages = (i: number) => `https://img.pages.dev/abcd/${i}-aaaa.webp`;
    const done = await run({}, async ({ images }) => {
      rehostCalls.push(...images.map((image) => image.index));
      return { images: images.map((image) => ({ ...image, url: pages(image.index) })), rehosted: images.length, complete: true, deployed: true, failures: [] };
    });
    assert(done.ok === true && inserted !== null, `koreaplain 발행 성공 (${JSON.stringify(done)})`);
    const html = (inserted as unknown as { contentHtml: string; labels?: string[] }).contentHtml;
    assert((inserted as unknown as { labels?: string[] }).labels?.join() === "Food & Dining", "영문 라벨");
    assert(html.includes(pages(1)) && html.includes(pages(2)) && !html.includes("sb.example"), `본문 이미지가 Pages 주소로 치환된다 (${html})`);
    const patch = saved[0] as { rehostedBySource: Record<string, string>; imagesRehostedAt?: string };
    assert(patch.rehostedBySource["https://sb.example/a/1.webp"] === pages(1) && typeof patch.imagesRehostedAt === "string", "원본->Pages 대응과 imagesRehostedAt(전부 옮겼을 때) 기록");
    assert(!html.includes("width="), "치수를 모르면 <img>에 width/height를 붙이지 않는다");
    console.log("✅ koreaplain 발행 - 영문 라벨, 이미지 Pages 치환, 복사 기록(imagesRehostedAt)");

    // 복사한 바이트에서 읽은 치수가 발행 HTML의 <img width height>로 들어간다(2026-11-08, CLS).
    // **치수를 아는 자리에만** 붙는다 - 틀린 치수는 없는 것보다 나쁘다. lazy·alt는 그대로다.
    saved.length = 0; inserted = null;
    await run({}, async ({ images }) => ({
      images: images.map((image) => (image.index === 1 ? { ...image, url: pages(1), width: 1600, height: 1200 } : { ...image, url: pages(image.index) })),
      rehosted: images.length, complete: true, deployed: true, failures: [],
    }));
    const sized = (inserted as unknown as { contentHtml: string }).contentHtml;
    assert(sized.includes(`src="${pages(1)}"`) && /1-aaaa\.webp"[^>]*width="1600" height="1200" loading="lazy"/.test(sized), `치수를 아는 이미지에 속성이 붙는다 (${sized})`);
    assert(!/2-aaaa\.webp"[^>]*width=/.test(sized), "치수를 모르는 이미지에는 붙지 않는다");
    assert(sized.split('loading="lazy"').length === 3, "lazy는 두 장 모두 그대로");
    console.log("✅ koreaplain 발행 - 아는 치수만 <img width height>(CLS)");

    // 이미 옮긴 이미지는 다시 옮기지 않는다(재발행)
    saved.length = 0; rehostCalls.length = 0; inserted = null;
    const republish = await run({ rehostedBySource: { "https://sb.example/a/1.webp": pages(1), "https://sb.example/a/2.webp": pages(2) }, imagesRehostedAt: "x" }, async () => {
      rehostCalls.push(-1);
      throw new Error("호출되면 안 된다");
    });
    assert(republish.ok === true && rehostCalls.length === 0 && saved.length === 0, "대응이 있으면 복사를 다시 하지 않고 기록도 다시 쓰지 않는다");
    assert((inserted as unknown as { contentHtml: string }).contentHtml.includes(pages(2)), "저장된 대응으로 치환");

    // 일부만 새 이미지(이미지 수정): 새 것만 복사
    saved.length = 0; rehostCalls.length = 0;
    await run({ rehostedBySource: { "https://sb.example/a/1.webp": pages(1) } }, async ({ images }) => {
      rehostCalls.push(...images.map((image) => image.index));
      return { images: images.map((image) => ({ ...image, url: pages(image.index) })), rehosted: 1, complete: true, deployed: true, failures: [] };
    });
    assert(rehostCalls.join() === "2", "아직 안 옮긴 이미지만 복사한다");

    // 복사 실패/부분 성공: 발행은 계속(Supabase URL), imagesRehostedAt은 남기지 않는다(핫링크 보호 유지)
    saved.length = 0;
    const failedRehost = await run({}, async ({ images }) => ({ images, rehosted: 0, complete: false, deployed: false, failures: ["x"] }));
    assert(failedRehost.ok === true && (inserted as unknown as { contentHtml: string }).contentHtml.includes("sb.example"), "복사에 실패해도 발행은 Supabase URL로 계속한다");
    // 경고는 **발행 결과와 job에 남는다**(2026-11-12 - 전에는 러너 로그에만 있어 사용자가 몰랐다).
    // 아무것도 못 옮겼어도 imagesRehostedAt은 남기지 않는다(핫링크 보호 유지).
    assert(failedRehost.ok === true && failedRehost.imageWarnings?.join() === "x", `경고를 발행 결과에 싣는다 (${JSON.stringify(failedRehost.ok === true ? failedRehost.imageWarnings : null)})`);
    const failedSave = saved[0] as { imageRehostWarnings?: string[] | null; imagesRehostedAt?: string } | undefined;
    assert(saved.length === 1 && failedSave?.imageRehostWarnings?.join() === "x" && !failedSave?.imagesRehostedAt, `경고를 job에 남긴다 (${JSON.stringify(saved)})`);
    saved.length = 0;
    const thrown = await run({}, async () => { throw new Error("wrangler 없음"); });
    assert(thrown.ok === true && thrown.imageWarnings?.length === 1, `복사 단계가 던져도 발행은 계속하고 경고가 남는다 (${JSON.stringify(thrown.ok === true ? thrown.imageWarnings : null)})`);
    assert(!(saved[0] as { imagesRehostedAt?: string } | undefined)?.imagesRehostedAt, "던진 경우에도 imagesRehostedAt은 남기지 않는다");
    saved.length = 0;
    await run({}, async ({ images }) => ({ images: images.map((image) => (image.index === 1 ? { ...image, url: pages(1) } : image)), rehosted: 1, complete: false, deployed: true, failures: ["이미지 2"] }));
    const partial = saved[0] as { rehostedBySource: Record<string, string>; imagesRehostedAt?: string };
    assert(partial.rehostedBySource["https://sb.example/a/1.webp"] === pages(1) && partial.imagesRehostedAt === undefined, "부분 성공은 대응만 기록하고 imagesRehostedAt은 남기지 않는다");
    console.log("✅ 재발행 멱등 / 새 이미지만 복사 / 실패·부분 성공 시 발행 계속 + 핫링크 보호 유지");

    // 엔터·사회 job은 **Blogger로 아예 나가지 않는다**(2026-11-18). 예전에는 옛 한국어 블로그로
    // 나가되 이미지 복사만 건너뛰었는데, 그 블로그가 2026-10-11 폐쇄돼 폴백 자체를 걷어냈다.
    // 그러니 여기서 볼 것은 "이미지 복사를 안 탄다"가 아니라 **발행을 시도조차 안 한다**는 것이다.
    let touched = 0;
    let insertedOther = 0;
    const other = await publishArticleToBlogspot("job-1", {
      ...baseDeps,
      loadJob: async () => job({ metadata: { track: "entertainment", images: imgs } }),
      asDraft: false,
      insertPost: async () => { insertedOther += 1; return baseDeps.insertPost(); },
      rehostImages: async ({ images }) => { touched += 1; return { images, rehosted: 0, complete: false, deployed: false, failures: [] }; },
    });
    assert(other.ok === false && other.reason === "disabled", `엔터·사회 job은 Blogger 대상이 없어 disabled (${JSON.stringify(other)})`);
    assert(insertedOther === 0 && touched === 0, "발행도 이미지 복사도 시도하지 않는다");
    console.log("✅ 다른 트랙은 Blogger 발행 자체를 하지 않는다(폐쇄된 블로그로 나가지 않는다)");

    // ---- 사용설명서 사이트 구조 보강(2026-10-27): h2·Related(이전 글+All Guides)·All Guides 재생성 ----
    const site = "https://tkm.example.com";
    const existing = [
      { url: `${site}/2026/10/korean-dining-etiquette.html`, title: "Korean Dining Etiquette: 3 Key Rules", labels: ["Culture & Etiquette"], published: "2026-10-11T10:00:00+09:00" },
      { url: `${site}/2026/10/how-to-order-korean-bbq.html`, title: "How to Order Korean BBQ at a Restaurant", labels: ["Food & Dining"], published: "2026-10-25T10:00:00+09:00" },
      { url: `${site}/2026/10/korea-taxi-app.html`, title: "What Taxi App Does Korea Use?", labels: ["Travel & Transit"], published: "2026-10-26T10:00:00+09:00" },
      { url: `${site}/2026/10/soju.html`, title: "How to Drink Soju in Korea", labels: ["Food & Dining"], published: "2026-10-16T10:00:00+09:00" },
    ];
    const pagesStore: { id: string; url: string; title: string; status: string; html?: string }[] = [];
    const postPatches: string[] = [];
    const fakeSite = {
      listPosts: async () => existing,
      listPages: async () => pagesStore.map(({ html: _html, ...page }) => page),
      insertPage: async (title: string, html: string) => {
        const page = { id: "pg1", url: `${site}/p/all-guides.html`, title, status: "LIVE", html };
        pagesStore.push(page);
        return page;
      },
      patchPage: async (_id: string, _title: string, html: string) => { pagesStore[0].html = html; },
      patchPostContent: async (_postId: string, html: string) => { postPatches.push(html); },
    };
    let tkmInserted = "";
    const tkmBody = "Intro paragraph about Korean BBQ.\n\n**How to Order**\nPoint at the menu.\n\n**References**\n- [Visit Korea](https://english.visitkorea.or.kr)";
    const tkmRun = await publishArticleToBlogspot("job-1", {
      ...baseDeps, koreaplainBlogId: "506709987398630214", asDraft: false, tkmSite: fakeSite,
      loadJob: async () => koreaplainJob({ channelMeta: { blogspot: { searchDescription: "How to order Korean BBQ.", slug: null, tags: [] } } }),
      loadArticles: async () => [article(), article({ id: 2, platform: "blogspot", title: "Korean BBQ Etiquette at the Table", content: tkmBody })],
      insertPost: async (input) => { tkmInserted = input.contentHtml; return { ok: true as const, postId: "p9", url: `${site}/2026/10/korean-bbq-etiquette.html`, isDraft: false }; },
      rehostImages: async ({ images }) => ({ images, rehosted: 0, complete: false, deployed: false, failures: [] }),
      saveJobMetadata: async () => {},
    });
    assert(tkmRun.ok === true, `koreaplain 구조 보강 발행 성공 (${JSON.stringify(tkmRun)})`);
    assert((tkmInserted.match(/<h2\b/g) ?? []).length >= 3 && !tkmInserted.includes("<strong>How to Order</strong>"), `소제목이 h2로 나간다 (${tkmInserted})`);
    assert(tkmInserted.indexOf("tkm-related") > 0 && tkmInserted.indexOf("tkm-related") < tkmInserted.indexOf(">References<"), "Related 블록은 References 앞");
    assert(tkmInserted.includes(`Previous guide: <a href="${site}/2026/10/korea-taxi-app.html">`), "이전 글 = 지금 가장 최신 글(체인)");
    assert(tkmInserted.includes(`href="${site}/2026/10/how-to-order-korean-bbq.html"`), "제목·라벨이 가까운 글이 Related에");
    assert(!/tkm-related[\s\S]*rel="/.test(tkmInserted.split("References")[0]), "내부 링크에는 rel 속성을 붙이지 않는다");
    assert(pagesStore.length === 1 && pagesStore[0].html?.includes(`${site}/2026/10/korean-bbq-etiquette.html`), "All Guides 페이지를 만들고 방금 글을 포함한다");
    assert(postPatches.length === 1 && postPatches[0].includes(`href="${site}/p/all-guides.html"`), "페이지 주소가 생기면 본문에 All Guides 링크를 채워 patch");
    const ld = JSON.parse(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/.exec(postPatches[0])![1]);
    assert(ld["@type"] === "BlogPosting" && ld.mainEntityOfPage["@id"] === `${site}/2026/10/korean-bbq-etiquette.html` && ld.description === "How to order Korean BBQ.", "공개 뒤 patch에 JSON-LD(공개 URL·영어 검색 설명)");
    // 두 번째 발행: 페이지가 이미 있으니 insert 없이 patch, 본문에 처음부터 All Guides 링크
    postPatches.length = 0;
    await publishArticleToBlogspot("job-1", {
      ...baseDeps, koreaplainBlogId: "506709987398630214", asDraft: false, tkmSite: fakeSite,
      loadJob: async () => koreaplainJob(),
      loadArticles: async () => [article(), article({ id: 2, platform: "blogspot", title: "Korean BBQ Etiquette at the Table", content: tkmBody })],
      insertPost: async (input) => { tkmInserted = input.contentHtml; return { ok: true as const, postId: "p10", url: `${site}/2026/10/next.html`, isDraft: false }; },
      rehostImages: async ({ images }) => ({ images, rehosted: 0, complete: false, deployed: false, failures: [] }),
      saveJobMetadata: async () => {},
    });
    assert(pagesStore.length === 1 && tkmInserted.includes(`${site}/p/all-guides.html`), "페이지는 하나만 유지(멱등), 새 글엔 처음부터 허브 링크");
    assert(postPatches.length === 1 && postPatches[0].includes("application/ld+json") && (postPatches[0].match(/tkm-related/g) ?? []).length === 1, "발행 뒤 patch는 JSON-LD를 붙이는 한 번, Related 블록은 하나");
    console.log("✅ koreaplain 구조 보강 - h2, Related(비슷한 글·이전 글·All Guides), All Guides 생성·재생성, JSON-LD");

    // ---- Bing URL 제출(2026-10-27): [글 URL, All Guides URL] 한 번, 실패해도 발행은 success, 결과는 job.metadata.bingSubmit ----
    const bingRun = async (
      submitUrls: (siteUrl: string, urls: string[]) => Promise<import("../../services/bing/BingWebmasterClient.js").BingSubmitResult>,
      overrides: Record<string, unknown> = {}
    ) => {
      const calls: { siteUrl: string; urls: string[] }[] = [];
      const saved: Record<string, unknown>[] = [];
      const result = await publishArticleToBlogspot("job-1", {
        ...baseDeps, koreaplainBlogId: "506709987398630214", asDraft: false, tkmSite: fakeSite,
        loadJob: async () => koreaplainJob(),
        loadArticles: async () => [article(), article({ id: 2, platform: "blogspot", title: "Korean BBQ Etiquette at the Table", content: tkmBody })],
        insertPost: async () => ({ ok: true as const, postId: "p11", url: `${site}/2026/10/bing.html`, isDraft: false }),
        rehostImages: async ({ images }) => ({ images, rehosted: 0, complete: false, deployed: false, failures: [] }),
        saveJobMetadata: async (_id, patch) => { saved.push(patch); },
        bing: { submitUrls: async (siteUrl, urls) => { calls.push({ siteUrl, urls }); return submitUrls(siteUrl, urls); } },
        ...overrides,
      });
      return { result, calls, saved, record: saved.find((patch) => "bingSubmit" in patch)?.bingSubmit as Record<string, unknown> | undefined };
    };

    const bingOk = await bingRun(async () => ({ ok: true, submitted: 2 }));
    assert(bingOk.result.ok === true, "Bing 성공 케이스 발행 성공");
    assert(bingOk.calls.length === 1 && bingOk.calls[0].siteUrl === `${site}/` && bingOk.calls[0].urls.join() === `${site}/2026/10/bing.html,${site}/p/all-guides.html`, `한 번의 배치로 [글, All Guides] 제출 (${JSON.stringify(bingOk.calls)})`);
    assert(bingOk.record?.ok === true && Array.isArray(bingOk.record.urls) && typeof bingOk.record.at === "string", `bingSubmit 기록 (${JSON.stringify(bingOk.record)})`);

    const bingFail = await bingRun(async () => ({ ok: false, error: "HTTP 400: Quota exceeded", status: 400 }));
    assert(bingFail.result.ok === true && bingFail.calls.length === 1, "Bing 제출이 호출되고 실패해도 발행 결과는 success");
    assert(bingFail.record?.ok === false && String(bingFail.record.error).includes("Quota exceeded"), "실패는 bingSubmit.error에 남는다");

    const bingThrows = await bingRun(async () => { throw new Error("예상 밖 예외"); });
    assert(bingThrows.result.ok === true, "제출이 예외를 던져도 발행은 success");

    const bingSkipped = await bingRun(async () => ({ skipped: "no-key" as const }));
    assert(bingSkipped.result.ok === true && bingSkipped.record?.skipped === "no-key" && bingSkipped.record.ok === false && !("error" in bingSkipped.record), "키 없음 -> skipped 기록, 오류 아님");

    const bingMetaFails = await bingRun(async () => ({ ok: true, submitted: 2 }), { saveJobMetadata: async () => { throw new Error("db down"); } });
    assert(bingMetaFails.result.ok === true, "메타 기록 실패도 발행은 success");

    const bingDraft = await bingRun(async () => ({ ok: true, submitted: 2 }), { asDraft: true, insertPost: async () => ({ ok: true as const, postId: "p12", url: `${site}/draft`, isDraft: true }) });
    assert(bingDraft.calls.length === 0, "초안은 제출하지 않는다");

    const bingOtherTrack = await bingRun(async () => ({ ok: true, submitted: 2 }), { loadJob: async () => job(), koreaplainBlogId: undefined });
    assert(bingOtherTrack.calls.length === 0, "koreaplain이 아닌 트랙은 제출하지 않는다");
    console.log("✅ Bing 제출 - 글+All Guides 1배치, 실패·예외·키 없음에도 발행 success, 초안·다른 트랙은 제외");

    // ---- 4:5 D+ 인포그래픽 자동 생성·캐시 재사용(2026-12-16) ----
    let infoGenCalls = 0;
    let infoInsertedHtml = "";
    const infoSavedPatches: Record<string, unknown>[] = [];
    const infoOk = await publishArticleToBlogspot("job-1", {
      ...baseDeps,
      koreaplainBlogId: "506709987398630214",
      asDraft: true,
      tkmSite: false,
      loadJob: async () => koreaplainJob(),
      loadArticles: async () => [article(), article({ id: 2, platform: "blogspot", title: "Sikhye Guide", content: tkmBody })],
      insertPost: async (input) => {
        infoInsertedHtml = input.contentHtml;
        return { ok: true as const, postId: "p13", url: `${site}/draft-info`, isDraft: true };
      },
      rehostImages: async ({ images }) => ({ images, rehosted: 0, complete: false, deployed: false, failures: [] }),
      saveJobMetadata: async (_id, patch) => {
        infoSavedPatches.push(patch);
      },
      generateInfographic: async () => {
        infoGenCalls += 1;
        return {
          imageUrl: "https://korea-manual-images-2026.pages.dev/infographic-test.webp",
          altText: "How Sikhye Is Made visual flowchart",
          caption: "Sikhye Quick Visual Guide",
          variant: "timeline",
        };
      },
    });
    assert(infoOk.ok === true && infoGenCalls === 1, "신규 글 발행 시 generateInfographic 1회 호출");
    assert(
      infoInsertedHtml.includes('class="kp-infographic"') &&
        infoInsertedHtml.includes('width="1080" height="1350"') &&
        infoInsertedHtml.includes("https://korea-manual-images-2026.pages.dev/infographic-test.webp"),
      "4:5 1080x1350 인포그래픽이 본문에 삽입돼야 한다"
    );
    assert(
      Boolean(infoSavedPatches.find((p) => "infographicAsset" in p)),
      "생성된 infographicAsset이 metadata에 저장돼야 한다"
    );

    let cacheGenCalls = 0;
    let cacheInsertedHtml = "";
    const cacheJob = koreaplainJob();
    cacheJob.metadata = {
      ...(cacheJob.metadata as Record<string, unknown>),
      infographicAsset: {
        imageUrl: "https://korea-manual-images-2026.pages.dev/infographic-cached.webp",
        altText: "Cached 4:5 infographic",
        caption: "Cached visual",
        variant: "donut",
      },
    };
    const cacheOk = await publishArticleToBlogspot("job-1", {
      ...baseDeps,
      koreaplainBlogId: "506709987398630214",
      asDraft: false,
      tkmSite: false,
      loadJob: async () => cacheJob,
      loadArticles: async () => [article(), article({ id: 2, platform: "blogspot", title: "Sikhye Guide", content: tkmBody })],
      insertPost: async (input) => {
        cacheInsertedHtml = input.contentHtml;
        return { ok: true as const, postId: "p14", url: `${site}/2026/12/cached.html`, isDraft: false };
      },
      rehostImages: async ({ images }) => ({ images, rehosted: 0, complete: false, deployed: false, failures: [] }),
      saveJobMetadata: async () => {},
      generateInfographic: async () => {
        cacheGenCalls += 1;
        return null;
      },
    });
    assert(cacheOk.ok === true && cacheGenCalls === 0, "cached infographicAsset이 있으면 재생성하지 않는다");
    assert(
      cacheInsertedHtml.includes("https://korea-manual-images-2026.pages.dev/infographic-cached.webp"),
      "캐시된 인포그래픽 URL이 본문에 삽입돼야 한다"
    );
    console.log("✅ 4:5 D+ 인포그래픽 자동 삽입 및 infographicAsset 캐시 재사용 검증");
  }

  console.log("\n✅ 전체 테스트 통과");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
