// 승인된 job 1건을 Blogspot(Blogger)에 완전 자동 발행한다. SPRINT_5_DESIGN.md §4/§11.
//
// 흐름: job(approved) 확인 -> 기준 원고(platform=null) 로드 -> blogspot 배리에이션 원고 로드/생성
//   -> 일일 상한 확인 -> HTML 변환 -> BloggerClient.insertPost -> publications 기록.
//
// 멱등성: 배리에이션 article + platform='blogspot'로 이미 published/publishing/pending publication이
// 있으면 재발행하지 않고 그 기록을 돌려준다. 배리에이션 원고 자체도 이미 있으면 다시 만들지 않는다
// (LLM 비용 재지출 방지).
//
// 완전 자동이라 실패를 삼키지 않는다 - 모든 실패 경로가 publications.status='failed' 기록 +
// 구조화된 reason을 남긴다.
//
// 2026-09-15 재배선(BLOGSPOT_ONLY_DESIGN.md 이후 원고 파이프라인과 맞추기 - 아직 BLOGGER_ENABLED는
// 켜지 않았다, 코드만 준비): 이 함수는 원래 prepareManuscript.ts보다 먼저 있던 반자동 업로드 경로의
// 잔재라, 09-05 이후 도입된 두 가지를 몰랐다.
// 1) searchDescription: 배리에이션을 새로 안 만들고 재사용하는 경로(articles 테이블에 이미
//    platform='blogspot' 행이 있음)에서는 검색 설명을 못 구했다 - prepareManuscript.ts처럼
//    job.metadata.channelMeta.blogspot에서 복구한다.
// 2) 이미지: 원고 본문(articles.content)에는 여전히 `[IMAGE: 설명]` 마커 텍스트만 있고, 실제
//    생성된 이미지 URL은 job.metadata.images(prepareManuscript.ts가 저장)에 따로 있다 - HTML
//    변환 전에 substituteConfirmedImages로 마커를 실제 `![설명](url)`로 바꿔 넣는다. A/B 비교로
//    후보가 2장이라 아직 사람이 고르지 않았으면(또는 전부 실패했으면) 마커를 그대로 둔다.

import { parse as parseHtml } from "node-html-parser";
import { koreaplainLabelsFor } from "../../config/koreaplainSeeds.js";
import { loadKoreaplainImagesConfig } from "../../config/koreaplainImages.js";
import { BLOGGER_CONFIG, BLOGSPOT_LABEL_BY_INTERNAL, KOREAPLAIN_BLOGGER_BLOG_ID, normalizeTkmUrl } from "../../config/publishTargets.js";
import { trackOfJob } from "../../notifications/telegramTracks.js";
import { defaultRehostDeps, rehostImagesToPages } from "../../services/images/rehostImagesToPages.js";
import type { RehostResult } from "../../services/images/rehostImagesToPages.js";
import { generateAndHostKoreaplainInfographic } from "../images/extractKoreaplainInfographicSpec.js";
import {
  buildKoreaplainInfographicFigureHtml,
  insertKoreaplainInfographicHtml,
} from "../images/renderKoreaplainCardWebp.js";
import type { KoreaplainPillar } from "../images/renderKoreaplainCardWebp.js";
import { ArticleJobRepository } from "../../repositories/ArticleJobRepository.js";
import { BloggerClient } from "../../services/publish/blogger/BloggerClient.js";
import type { BloggerPublishResult } from "../../services/publish/blogger/BloggerClient.js";
import { convertArticleToHtml } from "../../services/publish/convertArticleToHtml.js";
import {
  listArticlesByJobId,
  updateArticleStatus,
} from "../../services/supabase/repositories/articleRepository.js";
import {
  countTodayPublicationsByPlatform,
  createPublication,
  listPublicationsByArticleIds,
  updatePublicationStatus,
} from "../../services/supabase/repositories/publicationRepository.js";
import { pickFinalArticle } from "../manuscripts/pickFinalArticle.js";
import { splitTrailingHashtags } from "../manuscripts/articleContentParts.js";
import { readJobManuscriptImages } from "../manuscripts/manuscriptManifest.js";
import type { ManuscriptImage } from "../manuscripts/manuscriptManifest.js";
import { manuscriptBodyWithoutImages, substituteConfirmedImages } from "../manuscripts/parseManuscriptBlocks.js";
import type {
  BloggerInsertInput,
  BloggerInsertResult,
  BloggerUpdateInput,
  BloggerUpdateResult,
} from "../../services/publish/blogger/BloggerClient.js";
import type { ArticleJobRow, ArticleRow, PublicationRow } from "../../types/database.js";
import { applyTkmStructure, pickTkmRelated } from "./tkmPostStructure.js";
import { BingWebmasterClient, resolveBingSiteUrl } from "../../services/bing/BingWebmasterClient.js";
import type { BingSubmitResult } from "../../services/bing/BingWebmasterClient.js";
import { TKM_ALL_GUIDES_PATH } from "./tkmPostStructure.js";
import { bloggerTkmSiteDeps, finalizeTkmPost, loadTkmSiteContext } from "./tkmSite.js";
import type { TkmSiteDeps } from "./tkmSite.js";
import { KOREAPLAIN_TRACK } from "../../config/koreaplainTrack.js";

export const BLOGSPOT_PLATFORM = "blogspot";

/** prepareManuscript.ts가 신규 생성 시 job.metadata.channelMeta.blogspot에 저장하는 형태. */
type ChannelMetaEntry = { searchDescription: string | null; slug: string | null; tags: string[] };
type ChannelMetaMap = Record<string, ChannelMetaEntry>;
export type KoreaplainInfographicAsset = {
  imageUrl: string;
  altText: string;
  caption: string;
  variant?: string;
};

const KOREAPLAIN_PILLARS: readonly KoreaplainPillar[] = [
  "Arrival & Transit",
  "Everyday Korea",
  "Food & Ordering",
];

function resolveInfographicPillar(labels: string[]): KoreaplainPillar {
  for (const lbl of labels) {
    if ((KOREAPLAIN_PILLARS as readonly string[]).includes(lbl)) {
      return lbl as KoreaplainPillar;
    }
  }
  return "Everyday Korea";
}

function readCachedInfographicAsset(metadata: Record<string, unknown> | null | undefined): KoreaplainInfographicAsset | null {
  const raw = metadata?.infographicAsset;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.imageUrl !== "string" || !r.imageUrl.trim()) return null;
  return {
    imageUrl: r.imageUrl.trim(),
    altText: typeof r.altText === "string" && r.altText.trim() ? r.altText.trim() : "Korea Plain Visual Guide",
    caption: typeof r.caption === "string" && r.caption.trim() ? r.caption.trim() : "Korea Plain Quick Visual Guide",
    ...(typeof r.variant === "string" ? { variant: r.variant } : {}),
  };
}

const IN_PROGRESS_OR_DONE: readonly PublicationRow["status"][] = ["pending", "publishing", "published"];

export type PublishArticleToBlogspotResult =
  | {
      ok: true;
      publicationId: number;
      url: string;
      isDraft: boolean;
      alreadyDone: boolean;
      /** 새 글을 올린 게 아니라 **이미 있던 글의 본문을 지금 원고로 덮어썼다**(수정 반영). */
      updatedExisting?: boolean;
      /**
       * 이미지를 Pages로 옮기는 중에 생긴 경고(2026-11-12). 발행은 됐지만 이미지가 Supabase URL로
       * 나갔거나 덮어쓰기 때문에 확인이 안 된 경우다 - **조용히 넘기지 않고 알림에 적는다.**
       * 2026-11-12 사고에서 세 job 모두 경고 한 줄 없이 끝나(기록할 자리 자체가 없었다) 사용자는
       * 다음 날 점검 알림까지 404를 몰랐다.
       */
      imageWarnings?: string[];
    }
  | { ok: false; reason: "disabled"; detail: string }
  | { ok: false; reason: "job_not_found" | "job_not_approved" | "base_article_not_found"; detail: string }
  | { ok: false; reason: "daily_limit"; detail: string }
  | { ok: false; reason: "blogger_failed"; detail: string; stage: string };

export type PublishArticleToBlogspotOptions = {
  /** 테스트 주입: 초안 -> 공개 전환(posts.publish). 기본은 BloggerClient.publishPost. */
  publishPost?: (postId: string) => Promise<BloggerPublishResult>;
  /** 테스트 주입: 초안 본문을 공개용으로 덮어쓰기(posts.patch). 기본은 BloggerClient.updatePost. */
  updatePost?: (postId: string, input: BloggerUpdateInput) => Promise<BloggerUpdateResult>;
  /** 테스트 주입: 공개 URL 경로로 postId 되찾기. 기본은 BloggerClient.getPostIdByPath. */
  findPostIdByPath?: (path: string) => Promise<string | null>;
  /** 테스트 주입: job에 속한 article 전부의 publication 조회. 기본은 Supabase. */
  loadJobPublications?: (articleIds: number[]) => Promise<PublicationRow[]>;
  /**
   * 초안이냐 공개냐를 호출부가 정한다(2026-09-19). 생략하면 BLOGGER_CONFIG.publishAsDraft(기본 true).
   *
   * 왜 필요한가: 원고 준비 완료 알림의 **발행 버튼**은 사용자가 이미지까지 반영된 최종 원고를 보고
   * 누르는 것이라 그 호출만 공개(false)여야 한다. 전역 기본값을 뒤집으면 자동 폴링 경로까지 공개로
   * 바뀌어 사람이 안 본 원고가 나간다.
   */
  asDraft?: boolean;
  loadJob?: (jobId: string) => Promise<ArticleJobRow | null>;
  loadArticles?: (jobId: string) => Promise<ArticleRow[]>;
  savePublication?: (input: {
    articleId: number;
    status: PublicationRow["status"];
    publishedUrl: string | null;
  }) => Promise<PublicationRow>;
  countToday?: (platform: string) => Promise<number>;
  /**
   * 발행 성공을 DB에 반영한다(publications.status/URL + articles.status). 테스트 주입 지점 -
   * 없으면 이 함수가 Supabase를 직접 친다.
   */
  markPublished?: (input: { publicationId: number; url: string; articleId: number }) => Promise<void>;
  insertPost?: (input: BloggerInsertInput) => Promise<BloggerInsertResult>;
  /** enabled override (테스트). 생략하면 BLOGGER_CONFIG.enabled. */
  enabled?: boolean;
  /** 테스트 주입: 사용설명서 blogId override. 생략하면 KSCENE_BLOGGER_BLOG_ID. */
  koreaplainBlogId?: string | undefined;
  /**
   * 테스트 주입: 사용설명서 발행 이미지를 Pages로 복사한다. 기본은 rehostImagesToPages(설정이 없으면 건너뛴다).
   * 반환의 images는 url이 치환된 목록이고, complete가 true여야 job에 `imagesRehostedAt`이 남는다.
   */
  rehostImages?: (input: { jobId: string; images: ManuscriptImage[] }) => Promise<RehostResult>;
  /** 테스트 주입: job.metadata 병합(복사 결과 기록). 기본은 ArticleJobRepository.mergeMetadata. */
  saveJobMetadata?: (jobId: string, patch: Record<string, unknown>) => Promise<unknown>;
  /**
   * 사용설명서 사이트 구조 보강(2026-10-27, tkmPostStructure.ts): Related 블록·All Guides 재생성·JSON-LD에 쓰는 Blogger 호출.
   * false면 건너뛴다(소제목 h2는 그대로 적용). 기본은 이 블로그의 BloggerClient.
   */
  tkmSite?: TkmSiteDeps | false;
  /**
   * 사용설명서 글이 공개 발행되면 그 글 URL과 All Guides URL을 Bing URL Submission API로 제출한다(2026-10-27).
   * 테스트 주입 지점. false면 건너뛴다. 기본은 BingWebmasterClient(키는 BING_WEBMASTER_API_KEY, 없으면 조용히 비활성).
   * 실패해도 발행 결과는 그대로 success다(결과는 job.metadata.bingSubmit에만 남는다).
   */
  bing?: { submitUrls: (siteUrl: string, urls: string[]) => Promise<BingSubmitResult> } | false;
  /**
   * Korea Plain 4:5 D+ 인포그래픽 자동 생성·업로드(2026-12-16). 테스트 주입 지점.
   * false면 건너뛴다. 기본은 GEMINI_API_KEY와 KSCENE_IMAGES 설정이 모두 있을 때만 생성한다.
   */
  generateInfographic?:
    | ((input: {
        jobId: string;
        title: string;
        pillar: KoreaplainPillar;
        plainText: string;
      }) => Promise<KoreaplainInfographicAsset | null>)
    | false;
};

export type BingSubmitRecord = {
  at: string;
  urls: string[];
  ok: boolean;
  error?: string;
  skipped?: string;
};

/**
 * 어느 블로그·라벨로 올릴지. **Blogger로 나가는 트랙은 사용설명서 하나뿐이다**(2026-11-18).
 * 그 밖의 트랙은 blogId가 없어 호출부가 `disabled`로 떨어뜨린다 - 옛 한국어 블로그
 * `whynowissue.blogspot.com`이 2026-10-11 폐쇄됐기 때문이다. 다시 Blogger로 내보내려면
 * 살아 있는 blogId를 여기서 돌려주게 고친다.
 */
export function resolveBloggerTarget(
  job: Pick<ArticleJobRow, "category" | "seed_query" | "metadata"> & { keyword?: string | null },
  koreaplainBlogId: string | undefined = KOREAPLAIN_BLOGGER_BLOG_ID
): { track: ReturnType<typeof trackOfJob>; blogId: string | undefined; label: string | undefined; labels: string[] } {
  const track = trackOfJob(job);
  if (track === KOREAPLAIN_TRACK) {
    // 라벨은 글을 낳은 시드가 정한다(koreaplainSeeds.ts) - 시드가 바뀐 옛 job은 기본 라벨. 2026-11-25부터 음식 시드는
    // 상위 라벨 "Food & Dining" + 하위 라벨(Korean Dishes 등) 두 개이고, 시드 없는 봇 직접 입력 음식 글도 같은 두 개를 단다.
    const labels = koreaplainLabelsFor({
      seedQuery: job.seed_query,
      keyword: job.keyword ?? null,
      directInput: (job.metadata as { source?: unknown } | null | undefined)?.source === "keyword_input",
    });
    return { track, blogId: koreaplainBlogId, label: labels[0], labels };
  }
  const label = job.category ? BLOGSPOT_LABEL_BY_INTERNAL[job.category] : undefined;
  return { track, blogId: undefined, label, labels: label ? [label] : [] };
}

/**
 * 초안 편집 URL에서 postId를 뽑는다: `https://www.blogger.com/blog/post/edit/{blogId}/{postId}`.
 * publications 테이블에 postId 컬럼이 없어(마이그레이션은 승인 게이트) URL에서 읽는다.
 */
export function extractPostId(url: string | null | undefined): string | null {
  if (!url) return null;
  const matched = url.match(/\/post\/edit\/\d+\/(\d+)/);
  return matched ? matched[1] : null;
}

/** 공개 URL에서 blog 경로만 뽑는다(posts.getByPath용): .../2026/09/x.html -> /2026/09/x.html */
function urlPath(url: string | null | undefined): string {
  if (!url) return "";
  try {
    return new URL(url).pathname;
  } catch {
    return "";
  }
}

export async function publishArticleToBlogspot(
  jobId: string,
  options: PublishArticleToBlogspotOptions = {}
): Promise<PublishArticleToBlogspotResult> {
  const enabled = options.enabled ?? BLOGGER_CONFIG.enabled;
  if (!enabled) {
    return { ok: false, reason: "disabled", detail: "BLOGGER_ENABLED=false (또는 refresh token 미설정)" };
  }

  const loadJob = options.loadJob ?? ((id) => ArticleJobRepository.findById(id));
  const loadArticles = options.loadArticles ?? listArticlesByJobId;
  const savePublication =
    options.savePublication ??
    (({ articleId, status, publishedUrl }) =>
      createPublication({ article_id: articleId, platform: BLOGSPOT_PLATFORM, status, published_url: publishedUrl }));
  const countToday = options.countToday ?? countTodayPublicationsByPlatform;
  // 어느 블로그로 올릴지는 job 트랙이 정한다. job을 읽은 뒤에 채운다(아래 target) - 기본 구현은 그때 만든 클라이언트를 쓴다.
  let bloggerClient: BloggerClient | null = null;
  const client = (): BloggerClient => (bloggerClient ??= new BloggerClient(target.blogId ? { blogId: target.blogId } : {}));
  let target: ReturnType<typeof resolveBloggerTarget>;
  const insertPost = options.insertPost ?? ((input) => client().insertPost(input));
  const publishPost = options.publishPost ?? ((postId: string) => client().publishPost(postId));
  const updatePost =
    options.updatePost ?? ((postId: string, input: BloggerUpdateInput) => client().updatePost(postId, input));
  const findPostIdByPath = options.findPostIdByPath ?? ((path: string) => client().getPostIdByPath(path));
  const loadJobPublications = options.loadJobPublications ?? listPublicationsByArticleIds;
  const markPublished =
    options.markPublished ??
    (async ({ publicationId, url, articleId }) => {
      await updatePublicationStatus(publicationId, "published", url).catch(() => {});
      await updateArticleStatus(articleId, "published").catch(() => {});
    });

  const job = await loadJob(jobId);
  if (!job) return { ok: false, reason: "job_not_found", detail: `job을 찾을 수 없습니다: ${jobId}` };
  if (job.status !== "approved") {
    return { ok: false, reason: "job_not_approved", detail: `job 상태가 approved가 아닙니다 (현재: ${job.status})` };
  }

  target = resolveBloggerTarget(job, "koreaplainBlogId" in options ? options.koreaplainBlogId : KOREAPLAIN_BLOGGER_BLOG_ID);
  if (!target.blogId) {
    // 폴백 대상을 두지 않는다. 잘못된 블로그로 나가느니 안 나가는 쪽이 낫고,
    // 유일한 폴백이던 whynowissue는 2026-10-11 폐쇄돼 더 이상 존재하지도 않는다.
    const detail =
      target.track === KOREAPLAIN_TRACK
        ? "KSCENE_BLOGGER_BLOG_ID 미설정 - 사용설명서 글은 Korea Plain 블로그 ID가 있어야 발행합니다"
        : `Blogger 발행 대상이 없습니다(track=${target.track}) - 옛 한국어 블로그는 2026-10-11 폐쇄됐습니다`;
    return { ok: false, reason: "disabled", detail };
  }

  const articles = await loadArticles(jobId);
  const picked = pickFinalArticle(articles);
  if (!picked) {
    return { ok: false, reason: "base_article_not_found", detail: `job에 연결된 기준 원고가 없습니다: ${jobId}` };
  }

  // 상위 라벨이 첫 번째다(All Guides가 첫 라벨로 묶는다). 음식 글은 하위 라벨이 하나 더 붙는다(2026-11-25).
  const labels = target.labels;
  // JSON-LD description용 영어 검색 설명(번역 산출물, channelMeta.blogspot). draftMeta는 한글이라 쓰지 않는다.
  const englishSearchDescription =
    ((job.metadata?.channelMeta as ChannelMetaMap | undefined)?.[BLOGSPOT_PLATFORM]?.searchDescription as string | null | undefined) ?? null;

  // 사용설명서: 발행 이미지를 공개 Pages로 복사하고 본문 URL을 치환한다(개편3 §4.3-4). 실패·미설정이면 Supabase URL 그대로
  // 발행한다(발행을 막지 않는다). 원본 URL -> Pages URL 대응을 job.metadata.rehostedBySource에 남겨 재발행·이미지 수정 때
  // 이미 옮긴 것은 다시 옮기지 않는다. 전부 옮겨졌을 때만 `imagesRehostedAt`을 남긴다 - 그 표식이 있어야 storage-cleanup이
  // Supabase 원본을 지운다(없으면 핫링크 보호로 보존).
  let imagesForHtml: ManuscriptImage[] | null = null;
  /** 이미지 복사 경고(발행 결과에 실어 알림에 적고, job에도 남겨 나중에 대조한다). */
  const imageWarnings: string[] = [];
  const resolveImages = async (): Promise<ManuscriptImage[]> => {
    if (imagesForHtml) return imagesForHtml;
    const original = readJobManuscriptImages(job);
    if (target.track !== KOREAPLAIN_TRACK) return (imagesForHtml = original);

    const saved = (job.metadata?.rehostedBySource ?? {}) as Record<string, string>;
    const pending = original.filter((image) => image.url && !saved[image.url]);
    const rehost =
      options.rehostImages ??
      ((input) => rehostImagesToPages({ ...input, config: loadKoreaplainImagesConfig() }, defaultRehostDeps()));
    const saveJobMetadata = options.saveJobMetadata ?? ((id, patch) => ArticleJobRepository.mergeMetadata(id, patch));

    let result: RehostResult | null = null;
    if (pending.length > 0) {
      try {
        result = await rehost({ jobId, images: pending });
      } catch (error) {
        console.warn(`⚠️ [publish] 이미지 복사 실패(Supabase URL로 발행): ${error instanceof Error ? error.message : String(error)}`);
      }
      for (const failure of result?.failures ?? []) console.warn(`⚠️ [publish] 이미지 복사: ${failure}`);
      imageWarnings.push(...(result?.failures ?? []));
      if (!result) imageWarnings.push("이미지 복사가 예외로 끝났습니다(Supabase URL로 발행) - 러너 로그를 보세요");
    }

    const bySource: Record<string, string> = { ...saved };
    for (const image of result?.images ?? []) {
      const source = pending.find((candidate) => candidate.index === image.index)?.url;
      if (source && image.url && image.url !== source) bySource[source] = image.url;
    }
    // 치수는 **이번에 복사한 바이트에서 읽은 것**이 가장 정확하다 - 그게 실제로 서비스되는 파일이다.
    // 이미 옮겨 둔 자리(이번에 복사하지 않은 자리)는 수집 때 기록해 둔 치수를 쓰고, 둘 다 없으면 비운다
    // (치수를 모르는 이미지에는 <img width height>를 붙이지 않는다).
    const sizeByIndex = new Map((result?.images ?? []).map((image) => [image.index, { width: image.width, height: image.height }]));
    imagesForHtml = original.map((image) => {
      const next = image.url && bySource[image.url] ? { ...image, url: bySource[image.url] } : { ...image };
      const fresh = sizeByIndex.get(image.index);
      if (fresh?.width && fresh.height) return { ...next, width: fresh.width, height: fresh.height };
      return next;
    });

    const hasImages = original.some((image) => image.url);
    const allMapped = hasImages && original.every((image) => !image.url || Boolean(bySource[image.url]));
    const grew = Object.keys(bySource).length > Object.keys(saved).length;
    const needsMark = allMapped && !job.metadata?.imagesRehostedAt;
    // 경고는 **있을 때도 없을 때도** 남긴다 - 지난 발행의 경고가 그대로 남아 있으면 거짓 경보가 된다.
    const hadWarnings = Boolean((job.metadata?.imageRehostWarnings as string[] | null | undefined)?.length);
    if (grew || needsMark || imageWarnings.length > 0 || hadWarnings) {
      await saveJobMetadata(jobId, {
        rehostedBySource: bySource,
        imageRehostWarnings: imageWarnings.length > 0 ? imageWarnings : null,
        ...(allMapped ? { imagesRehostedAt: new Date().toISOString() } : {}),
      }).catch((error) => console.warn(`⚠️ [publish] 이미지 복사 기록 실패: ${error instanceof Error ? error.message : String(error)}`));
    }
    return imagesForHtml;
  };

  /**
   * 발행할 본문 HTML을 만든다. prepareManuscript.ts가 job.metadata.images에 저장해 둔 이미지를
   * 본문의 [IMAGE: 설명] 마커 자리에 확정된 것만(정확히 1장) 끼워 넣는다.
   *
   * 채워지지 않고 남은 마커(주로 `— 웹 검색` 자리)는 **초안이냐 공개냐**로 갈린다.
   *  - 초안: 그대로 둔다. 편집 화면에서 "여기에 자료를 넣어라"는 TODO 표시로 쓰인다.
   *  - 공개: **반드시 지운다.** 안 지우면 `[IMAGE: ... — 웹 검색]`이라는 글자가 독자에게 그대로
   *    보인다(convertArticleToHtml의 placeholder 경로가 <p>로 렌더한다).
   */
  let cachedInfographicAsset: KoreaplainInfographicAsset | null = readCachedInfographicAsset(
    job.metadata as Record<string, unknown> | null | undefined
  );
  const resolveInfographicAsset = async (
    articleTitle: string,
    html: string
  ): Promise<KoreaplainInfographicAsset | null> => {
    if (target.track !== KOREAPLAIN_TRACK || options.generateInfographic === false) return null;
    if (cachedInfographicAsset) return cachedInfographicAsset;

    const saveJobMetadata = options.saveJobMetadata ?? ((id, patch) => ArticleJobRepository.mergeMetadata(id, patch));
    const plainText = parseHtml(html).text.replace(/\s+/g, " ").trim();
    const pillar = resolveInfographicPillar(labels);

    try {
      let asset: KoreaplainInfographicAsset | null = null;
      if (options.generateInfographic) {
        asset = await options.generateInfographic({
          jobId,
          title: articleTitle,
          pillar,
          plainText,
        });
      } else {
        const imagesConfig = loadKoreaplainImagesConfig();
        if (imagesConfig.enabled && Boolean(process.env.GEMINI_API_KEY?.trim())) {
          asset = await generateAndHostKoreaplainInfographic({
            jobId,
            title: articleTitle,
            pillar,
            plainText,
            imagesConfig,
          });
        }
      }
      if (asset?.imageUrl) {
        cachedInfographicAsset = asset;
        await saveJobMetadata(jobId, { infographicAsset: asset }).catch((error) =>
          console.warn(`⚠️ [publish] 인포그래픽 메타 저장 실패: ${error instanceof Error ? error.message : String(error)}`)
        );
        return asset;
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.warn(`⚠️ [publish] 4:5 인포그래픽 생성 실패(발행은 계속): ${msg}`);
      imageWarnings.push(`4:5 인포그래픽 생성 실패: ${msg}`);
    }
    return null;
  };

  const buildContentHtml = async (article: ArticleRow, draft: boolean): Promise<string> => {
    const confirmedImages = await resolveImages();
    const bodyWithImages = substituteConfirmedImages(splitTrailingHashtags(article.content ?? "").body, confirmedImages);
    // 치수를 아는 이미지에만 `<img width height>`를 붙인다(2026-11-08, CLS). `loading="lazy"`는 그대로다 -
    // lazy + 치수 없음이 레이아웃 시프트의 전형이고, 치수가 들어가면 브라우저가 받기 전에 자리를 잡는다.
    // 실제 크기는 테마 CSS(`max-width:100%; height:auto`)가 정하므로 반응형은 그대로다(koreaplain 실측 확인).
    const imageSizes: Record<string, { width: number; height: number }> = {};
    for (const image of confirmedImages) {
      if (image.url && image.width && image.height) imageSizes[image.url] = { width: image.width, height: image.height };
    }
    let html = convertArticleToHtml(draft ? bodyWithImages : manuscriptBodyWithoutImages(bodyWithImages), {
      ...(Object.keys(imageSizes).length > 0 ? { imageSizes } : {}),
      semanticHeadings: target.track === KOREAPLAIN_TRACK,
      // 로컬 콜아웃 박스(2026-10-30) - 사용설명서 트랙만. 다른 트랙 HTML은 바뀌지 않는다.
      localCallouts: target.track === KOREAPLAIN_TRACK,
    });
    const infographic = await resolveInfographicAsset(article.title ?? job.keyword, html);
    if (infographic) {
      html = insertKoreaplainInfographicHtml(html, buildKoreaplainInfographicFigureHtml(infographic));
    }
    return html;
  };

  // 사용설명서: 본문에 Related 블록을 넣고(발행 전), 공개 뒤에는 All Guides 재생성 + 본문 마무리(finalizeTkmPost)를 한다.
  // 초안에는 넣지 않는다 - 초안은 공개 주소가 없고 버튼 경로는 공개 발행이다.
  const tkmSite: TkmSiteDeps | null =
    target.track !== KOREAPLAIN_TRACK || options.tkmSite === false ? null : options.tkmSite ?? bloggerTkmSiteDeps(client());
  const withTkmRelated = async (html: string, self: { url: string | null; title: string; published: string | null }): Promise<string> => {
    if (!tkmSite) return html;
    const site = await loadTkmSiteContext(tkmSite);
    if (!site) return html;
    const related = pickTkmRelated({ ...self, labels }, site.posts, site.allGuidesUrl);
    return applyTkmStructure(html, { related, jsonLd: null }).html;
  };
  const finalizeTkm = async (input: { postId: string; url: string; title: string; published: string; html: string }): Promise<string | null> => {
    if (!tkmSite || !input.postId || !input.url) return null;
    const result = await finalizeTkmPost(
      tkmSite,
      { ...input, labels, searchDescription: englishSearchDescription },
      input.html
    );
    for (const warning of result.warnings) console.warn(`⚠️ [tkm] ${warning}`);
    return result.allGuidesUrl;
  };

  // 사용설명서 글이 새로 공개되면 [글 URL, All Guides URL]을 한 번에 Bing에 제출하고 결과를 job.metadata.bingSubmit에 남긴다.
  // 어떤 실패도 던지지 않는다 - 글은 이미 공개됐다.
  const submitToBing = async (postUrl: string, allGuidesUrl: string | null): Promise<void> => {
    if (target.track !== KOREAPLAIN_TRACK || options.bing === false || !postUrl) return;
    try {
      const siteUrl = resolveBingSiteUrl(postUrl);
      if (!siteUrl) return;
      const hubUrl = allGuidesUrl ?? `${siteUrl.replace(/\/$/, "")}${TKM_ALL_GUIDES_PATH}`;
      const urls = [postUrl, hubUrl];
      const result = await (options.bing ?? new BingWebmasterClient()).submitUrls(siteUrl, urls);
      const record: BingSubmitRecord = { at: new Date().toISOString(), urls, ok: "ok" in result && result.ok };
      if ("error" in result) record.error = result.error;
      if ("skipped" in result) record.skipped = result.skipped;
      if (record.error) console.warn(`⚠️ [bing] URL 제출 실패(발행은 성공): ${record.error}`);
      else if (!record.skipped) console.log(`🔎 [bing] URL ${urls.length}개 제출`);
      const saveJobMetadata = options.saveJobMetadata ?? ((id, patch) => ArticleJobRepository.mergeMetadata(id, patch));
      await saveJobMetadata(jobId, { bingSubmit: record }).catch((error) =>
        console.warn(`⚠️ [bing] 제출 기록 실패: ${error instanceof Error ? error.message : String(error)}`)
      );
    } catch (error) {
      console.warn(`⚠️ [bing] 제출 처리 오류(발행은 성공): ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  // 최종 원고 = 작성 단계 원고(2026-09-30 배리에이션 폐지). 과거 배리에이션이 더 새것이면 그것.
  const finalArticle: ArticleRow = picked.final;

  // 이 job의 원고가 블로그에 이미 올라가 있는지 확인한다. **article 한 건이 아니라 job 전체**를
  // 본다(2026-09-19): 수정 반영이 들어오면 배리에이션 article row가 새로 생기는데, 그 row만 보면
  // publication이 없어 "아직 안 올렸다"로 보이고 같은 글이 블로그에 두 번 올라간다.
  const publications = await loadJobPublications(articles.map((article) => article.id));
  const done = publications.find((pub) => IN_PROGRESS_OR_DONE.includes(pub.status));
  if (done) {
    const wantsPublic = (options.asDraft ?? BLOGGER_CONFIG.publishAsDraft) === false;
    // 초안은 편집 URL에 postId가 들어 있다. 공개된 글은 주소만 남아 있어 경로로 되찾는다.
    const postId = extractPostId(done.published_url) ?? (await findPostIdByPath(urlPath(done.published_url)).catch(() => null));

    // 덮어쓸 상황인가:
    //  - 공개 요청인데 아직 초안이다  -> 공개용 본문으로 덮어쓴 뒤 공개 전환(posts.publish).
    //    초안 본문은 "초안 모드"로 만들어져 채워지지 않은 마커가 글자 그대로 남아 있다.
    //  - 이미 공개된 글이다          -> 지금 원고(수정 반영본일 수 있다)로 본문을 갱신한다.
    const shouldRefresh = Boolean(postId) && (done.status === "published" || (wantsPublic && done.status === "pending"));

    if (postId && shouldRefresh) {
      const refreshTitle = finalArticle.title ?? job.keyword;
      const knownUrl = done.status === "published" ? done.published_url : null;
      const refreshHtml = await withTkmRelated(await buildContentHtml(finalArticle, false), {
        url: knownUrl,
        title: refreshTitle,
        published: knownUrl ? done.created_at : null,
      });
      const refreshed = await updatePost(postId, {
        title: refreshTitle,
        contentHtml: refreshHtml,
        labels: labels.length > 0 ? labels : undefined,
      });
      if (!refreshed.ok) {
        return { ok: false, reason: "blogger_failed", detail: `[${refreshed.stage}] ${refreshed.error}`, stage: refreshed.stage };
      }

      if (done.status === "pending") {
        const promoted = await publishPost(postId);
        if (!promoted.ok) {
          return { ok: false, reason: "blogger_failed", detail: `[${promoted.stage}] ${promoted.error}`, stage: promoted.stage };
        }
        const promotedUrl = normalizeTkmUrl(promoted.url);
        await markPublished({ publicationId: done.id, url: promotedUrl, articleId: finalArticle.id });
        const promotedHub = await finalizeTkm({ postId, url: promotedUrl, title: refreshTitle, published: promoted.publishedAt || new Date().toISOString(), html: refreshHtml });
        await submitToBing(promotedUrl, promotedHub);
        return { ok: true, publicationId: done.id, url: promotedUrl, isDraft: false, alreadyDone: false, imageWarnings };
      }

      // 이미 공개돼 있던 글이다 - 주소는 그대로고 본문만 바뀐다(옛 blogspot 기록이면 공개 주소로 맞춰 남긴다).
      const knownPublicUrl = normalizeTkmUrl(done.published_url ?? "");
      await markPublished({ publicationId: done.id, url: knownPublicUrl, articleId: finalArticle.id });
      await finalizeTkm({ postId, url: knownPublicUrl, title: refreshTitle, published: done.created_at, html: refreshHtml });
      return {
        ok: true,
        publicationId: done.id,
        url: knownPublicUrl,
        isDraft: false,
        alreadyDone: false,
        updatedExisting: true,
        imageWarnings,
      };
    }

    return {
      ok: true,
      publicationId: done.id,
      url: normalizeTkmUrl(done.published_url ?? ""),
      isDraft: done.status === "pending",
      alreadyDone: true,
      imageWarnings,
    };
  }

  // 일일 상한(하드 가드). 배리에이션 생성 전에 확인해 LLM 비용도 아낀다.
  const todayCount = await countToday(BLOGSPOT_PLATFORM);
  if (todayCount >= BLOGGER_CONFIG.dailyLimit) {
    return {
      ok: false,
      reason: "daily_limit",
      // "다음 폴링에서 재시도한다"고 쓰면 안 된다 - 폴링은 2026-09-14에 폐지됐고 발행을
      // 재시도하는 스케줄은 하나도 없다. 사람이 버튼을 다시 누르지 않으면 그대로 묻힌다.
      detail: `오늘 Blogspot 발행이 상한(${BLOGGER_CONFIG.dailyLimit})에 도달했습니다. 자동 재시도는 없습니다 - 자정(한국시간)이 지난 뒤 발행 버튼을 다시 눌러주세요.`,
    };
  }

  // articles 테이블엔 searchDescription 컬럼이 없다 - prepareManuscript.ts와 같은 자리
  // (job.metadata.channelMeta.blogspot)에서 복구한다. 재사용 경로(이미 배리에이션이 있음)는 여기서
  // 채워지고, 신규 생성 경로는 아래에서 방금 만든 값으로 덮어쓴다.
  const channelMeta = (job.metadata?.channelMeta as ChannelMetaMap | undefined) ?? {};
  const draftSearchDescription = (job.metadata?.draftMeta as { searchDescription?: unknown } | undefined)?.searchDescription;
  const searchDescription: string | null =
    (typeof draftSearchDescription === "string" ? draftSearchDescription : null) ??
    channelMeta[BLOGSPOT_PLATFORM]?.searchDescription ??
    null;

  const isDraft = options.asDraft ?? BLOGGER_CONFIG.publishAsDraft;
  const postTitle = finalArticle.title ?? job.keyword;
  const baseHtml = await buildContentHtml(finalArticle, isDraft);
  const contentHtml = isDraft ? baseHtml : await withTkmRelated(baseHtml, { url: null, title: postTitle, published: null });

  const inserted = await insertPost({
    title: postTitle,
    contentHtml,
    labels: labels.length > 0 ? labels : undefined,
    searchDescription,
    isDraft,
  });

  if (!inserted.ok) {
    await savePublication({ articleId: finalArticle.id, status: "failed", publishedUrl: null }).catch(() => {});
    return { ok: false, reason: "blogger_failed", detail: `[${inserted.stage}] ${inserted.error}`, stage: inserted.stage };
  }

  // 맞춤 도메인 전환(2026-10-28) 뒤에도 API가 옛 blogspot 주소나 http 주소를 돌려줄 수 있다 - 기록·알림·뷰어에는 공개 주소를 쓴다.
  // 초안 편집 URL(blogger.com)은 TKM 호스트가 아니라 그대로 남는다.
  const insertedUrl = normalizeTkmUrl(inserted.url);
  const publication = await savePublication({
    articleId: finalArticle.id,
    status: inserted.isDraft ? "pending" : "published",
    publishedUrl: insertedUrl,
  });
  // 공개 발행이면 배리에이션 원고 상태도 published로 올린다(기준 원고와 별개). draft면 pending 유지.
  if (!inserted.isDraft) {
    await updateArticleStatus(finalArticle.id, "published").catch(() => {});
    const insertedHub = await finalizeTkm({ postId: inserted.postId, url: insertedUrl, title: postTitle, published: new Date().toISOString(), html: contentHtml });
    await submitToBing(insertedUrl, insertedHub);
  }

  return {
    ok: true,
    publicationId: publication.id,
    url: insertedUrl,
    isDraft: inserted.isDraft,
    alreadyDone: false,
    imageWarnings,
  };
}
