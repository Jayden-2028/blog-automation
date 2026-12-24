// 원고의 `웹 검색` 이미지 자리를 Codex(`codex exec --search`)로 채운다.
//
// 배경(2026-09-16 사용자 결정): 이 자리를 AI로 생성해 봤더니 저품질이 너무 많았다. 실제 사진·
// 공식 자료 화면이 필요한 자리는 만드는 게 아니라 찾는 작업이고, 원고 1건에서 이 자리 비중이
// 예상보다 컸다(09-16 남양주 카페 원고는 5자리 중 3자리).
//
// 역할 분담:
//   Codex - 검색과 판단만 한다. "이 문단이 무엇에 관한 것인지 보여주는 이미지"를 찾아 URL과 출처를 돌려준다.
//   Node  - 내려받기·형식/해상도 검증·파일 배치·메타데이터 기록을 한다.
// 이렇게 가르면 Codex에 파일 쓰기 권한을 줄 필요가 없어(read-only 샌드박스) delegate-codex의
// "저장소 밖에 쓰지 않는다" 규칙을 손대지 않아도 되고, 결과를 코드로 검증할 수 있다.
//
// 판단 기준은 rules/images.md §8-1("바로 위 문단이 무엇에 관한 것인지", 2026-10-02 개정)을 그대로 쓴다 -
// 그래서 슬롯마다 바로 위 문단 원문을 함께 넘긴다.

import { rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { keywordSlug } from "../../config/pipelinePaths.js";
import { mapWithConcurrency } from "../../services/mapWithConcurrency.js";
import { runHeadlessClaude } from "../../services/llm/runHeadlessClaude.js";
import { runClaudeWebSearch } from "../../services/llm/runClaudeWebSearch.js";
import { imageMakerSpecLines } from "./imageMakerSpec.js";
import { fallbackCaption, writeCaptionFromImage } from "./captionFromImage.js";
import type { CaptionFromImageInput } from "./captionFromImage.js";
import { extractYoutubeVideoIds, fetchTrailerFrameCandidates } from "./youtubeTrailerFrames.js";
import {
  describeDroppedCandidates,
  isUsableKoreaplainCandidate,
  koreaplainSourceMode,
  isNoDerivativesLicense,
  usesKoreaplainImagePolicy,
} from "./koreaplainImageSources.js";
import type { KtoSearch } from "../../services/images/ktoPhotoGallery.js";
import { extractTrailingJson } from "../../services/llm/runHeadlessCodex.js";
import type { WebSearchAgent } from "../../services/llm/runHeadlessCodex.js";
import { parseManuscriptBlocks } from "../manuscripts/parseManuscriptBlocks.js";
import { WEB_IMAGES_FILE, readImageSize, readWebImages } from "../manuscripts/exportManuscript.js";
import type { WebImageRecord } from "../manuscripts/exportManuscript.js";
import type { ImageCandidateRecord } from "../manuscripts/manuscriptManifest.js";
import { broadenQuery } from "./broadenQuery.js";
import { createSearchImagesMerged } from "./searchImagesMerged.js";
import { CROP_TRIGGER_RATIO, cropTallImageWithFocus } from "./cropTallImage.js";
import type { ImageCandidate, SearchImages } from "./searchNaverImages.js";
import { ImageDeduper } from "./imageFingerprint.js";
import { describeSearchPools, expandQueriesForPools } from "./imageSearchPools.js";
import { collectPersonWorkStills, personNameOf } from "./kinolightsPersonStills.js";
import {
  dropForeignKinolightsPosters,
  type FetchKinolightsPage,
  type KinolightsPosterCache,
} from "./kinolightsPosterGuard.js";
import { defaultFetchPage, searchKinolightsStills } from "./searchKinolightsStills.js";
import { groupShotsAllowed } from "../../config/imageGroupShots.js";

/** 구글 디스커버는 너비 1200px 이상을 큰 썸네일 조건으로 본다(docs/seo-guide.md). 그 아래는 경고만 한다. */
const PREFERRED_MIN_WIDTH = 1200;
/** 한 자리에 내려받아 비교할 후보 수 상한(2026-09-18 B안). 프롬프트가 길어지고 내려받기도 늘어난다. */
const MAX_CANDIDATES = 4;
/** 동시에 처리할 자리 수(2026-09-21). 판정·내려받기가 전부 외부 호출이라 상한을 둔다. */
const SLOT_CONCURRENCY = 3;
/**
 * 긴 변이 이보다 작으면 본문에 쓸 수 없는 크기로 보고 거부한다(2026-09-17 저녁: 너비→긴 변).
 *
 * 2026-09-21 600 → 400으로 완화(사용자 결정). 600 기준에서 지창욱 인스타 셀카 자리가 540×582
 * 후보를 떨어뜨리고 빈 채로 남았다. **작은 사진 한두 장이 빈 자리보다 낫다** - 나머지 이미지
 * 품질이 받쳐주면 한 장이 작아도 글이 성립한다. 디스커버 썸네일 기준(1200px)은 경고로만 남기고
 * 저장은 하므로, 이 값은 "본문에 넣었을 때 알아볼 수 있는 최소치"로만 쓴다.
 */
const HARD_MIN_WIDTH = 400;
/**
 * 작품·연예(entertainment·ott) 자리의 하한(2026-09-24 사용자 지적).
 *
 * 이 카테고리는 **공식 배포 스틸이 존재한다**(실측: 키노라이츠에 2747x1920). 그런데 일반 검색이
 * 물어 온 700px 기사 캡처가 하한 400을 통과해 그대로 실렸다. 공식 스틸이 있는 판에 기사 사진을
 * 받을 이유가 없으므로 이 카테고리만 하한을 올린다.
 *
 * 다른 카테고리에는 적용하지 않는다 - 사건·정책은 애초에 큰 사진이 없는 경우가 많고, 거기서
 * 하한을 올리면 자리가 빈다(빈 자리가 더 나쁘다는 것이 그동안의 실측이다).
 */
const ARTWORK_MIN_WIDTH = 900;
/**
 * 작품 자리의 **최후 하한**(2026-09-24 실측 보정).
 *
 * 900을 딱딱한 하한으로 쓴 첫 판에서 조연 자리("박혁권·서정연·김민석")가 통째로 비었다.
 * 공식 스틸은 주연 위주라 조연·인물 자리에는 큰 사진이 아예 없다. **빈 자리가 작은 사진보다
 * 나쁘다**는 것이 이 저장소의 기존 결론이므로(HARD_MIN_WIDTH 완화 이력 참고), 900은 **선호**로
 * 두고 거부는 여기서 한다.
 */
const ARTWORK_FALLBACK_MIN_WIDTH = 600;
/** 이 카테고리는 공식 스틸이 존재한다고 보고 하한을 올린다. */
const ARTWORK_CATEGORIES: ReadonlySet<string> = new Set(["entertainment", "ott", "person"]);
/** 가로/세로가 이보다 작으면 정사각·세로다 - 디스커버 썸네일 후보에서 빠진다(images.md §8). */
const MIN_LANDSCAPE_RATIO = 1.3;

/**
 * 재사용 권한 분류. Codex가 자유 문장이 아니라 **이 값 중 하나를 고르게** 한다.
 *
 * 왜 자유 문자열이 아닌가(2026-09-17 실측): 처음엔 Codex가 쓴 `license` 문장을 정규식으로 걸렀는데,
 * 같은 "남의 저작물"을 "설계사 공식 프로젝트 페이지"라고 적어 놓으면 `포트폴리오` 패턴에 안 걸린다.
 * 표현은 무한하고 규정은 유한하니, 판단을 문장이 아니라 **분류**로 받는다. 자유 문장(`license`)은
 * 메타데이터 표기용으로 그대로 두고, 저장 여부는 이 분류로만 결정한다.
 *
 * 배경: 이 블로그는 광고가 붙는 상업적 이용이고 이미지를 크롭·리사이즈해서 쓴다. 첫 배치에서
 * 경찰서 청사 사진이 `CC BY-NC-ND`인 채로 저장됐는데 NC는 광고 블로그에서 위반이고 ND는 크롭조차
 * 막는다. 방송사 공식 포스터·스틸은 허용한다(사용자 결정, 2026-09-17 - 홍보 목적 배포물).
 */
const REUSE_PERMISSIONS = [
  "public_domain", // CC0·퍼블릭도메인
  "public_nuri", // 공공누리
  "cc_by", // CC BY
  "official_press_release", // 정부·공공기관 보도자료·배포 이미지
  "official_company", // 기업·소속사 공식 홈페이지·공식 SNS(프로필 등)
  "official_site_screenshot", // 기업·기관 공식 홈페이지를 찍은 화면
  "broadcaster_promo", // 방송사·배급사 홍보용 공식 포스터·스틸
  "broadcast_capture", // 방송 장면 캡처
  "news_photo", // 언론사 보도사진 - C안에서 허용, 캡션 출처 필수
  "personal_sns", // 개인 SNS 게시물 - C안에서 허용, 캡션 출처 필수
  "cc_nc", // CC NC(비영리) - 허용(C안). 캡션 출처 필수
  "unclear", // 확인 불가 - 허용(C안). 캡션 출처 필수
  "cc_nd", // 변경금지 - 2026-10-01부터 허용(분류는 계속 받는다)
  "paid_stock", // 게티·연합·셔터스톡 등 유료 스톡, 워터마크 - 유일한 거부 대상
] as const;

type ReusePermission = (typeof REUSE_PERMISSIONS)[number];

/**
 * 2026-10-01 사용자 결정: **유료 스톡만 거부한다.** 저작권을 1순위 판단 기준으로 삼지 않는다
 * (`prompts/images/image-maker.md` §5) - 우리가 다루는 키워드는 이미 대중에게 퍼진 내용이고,
 * 공개된 이미지를 비상업 개인 블로그에 쓰는 위험 수위가 낮다는 사용자 판단이다. 그래서 변경금지(ND)
 * 거부도 풀었다. 유료 스톡만 남긴 이유는 저작권이 아니라 **품질과 실제 청구 가능성**이다 -
 * 워터마크가 박혀 쓸 수 없고, 금전 청구가 실제로 오는 유일한 경로다.
 *
 * (이전) 2026-09-17 저녁 사용자 결정(C안): **유료 스톡과 변경금지(ND)만 거부한다.** 나머지는 전부 쓰되
 * 캡션에 출처를 반드시 표기한다. 그 전까지는 공공누리·CC BY·공식 배포물만 허용했는데, 그 기준으로
 * 실측 9자리 중 8자리를 "찾았는데 버렸다" - 소속사 프로필·영화 스틸·보도사진이 전부 탈락했고 그게
 * 정확히 사용자가 원하는 이미지였다. 리스크(언론사 사진의 이론상 청구 가능성)는 사용자가 인지하고
 * 결정했다. 분류 자체는 계속 받는다 - 메타데이터·캡션 출처 표기에 쓴다.
 */
const REJECTED_PERMISSIONS: ReadonlySet<string> = new Set<ReusePermission>(["paid_stock"]);

export type WebImageSlot = {
  index: number;
  description: string;
  /** writer가 남긴 한국어 검색어. */
  query: string | null;
  /** 바로 위 문단(또는 소제목+문단) 원문. 이 문단이 무엇에 관한 것인지 보여주는 것이 판단 기준이다. */
  context: string;
  /**
   * 기획 단계가 이 자리에 붙인 주의사항(2026-10-02). 판정할 때 한 줄로 보여 준다.
   * `description`에 섞지 않는 이유: 설명은 캡션 폴백으로도 나가므로 "표정이 과한 사진 피하기"
   * 같은 지시가 발행 캡션에 새어 나간다.
   */
  caution?: string;
  /**
   * 방송 화면 캡처(자막 포함)를 원하는 자리(2026-10-02). 공식 스틸을 후보에 끼우지 않고, 판정에서
   * "공식 스틸 우선·강제"와 "자막 번인 감점"을 끈다. 예능 사연 자리는 자막 박힌 캡처가 곧 내용이다.
   */
  broadcastCapture?: boolean;
};

/**
 * 끝내 못 채운 자리 하나. 사람이 읽는 `failures` 문장과 달리 **기계가 쓰는 구조체**다 -
 * 이걸로 AI 생성 폴백을 돌린다(2026-09-17).
 *
 * 왜 필요한가(실측): 수집기는 못 찾았을 때 `skipReason`에 "안동 지역 전통 탈춤단이 야외 무대에서
 * 공연하는 일반적 장면을 AI로 만드는 편이 낫다"처럼 **대안까지 적어 준다**. 그런데 지금까지는 그
 * 문장을 로그에 찍고 버렸고, 그 자리는 빈 채로 발행 대기에 올라갔다. 빈 자리보다 AI 이미지가
 * 낫다는 것이 이미 정해진 방침이므로(images.md §8-4) 그 제안을 받아서 쓴다.
 */
export type UnfilledSlot = {
  index: number;
  /** 마커 설명(획득 방식 접미사 제거 전 원문). */
  description: string;
  /** 이 자리가 속한 문단. AI 프롬프트를 지을 때 근거가 된다. */
  context: string;
  /** 수집기가 적은 대안 제안 또는 실패 사유. 비어 있을 수 있다. */
  suggestion: string;
  /**
   * 사용자가 이미지 수정에서 **AI 생성을 직접 지시한** 자리(2026-10-03). 실물 판정(SKIP)을 하지 않는다 -
   * 사람이 이미 정한 것이다. 실측(대구 북구): "3번 주민 항의 장면 AI로 생성하세요"를 두 번 보냈는데
   * 두 번 다 아무것도 안 만들어졌다.
   */
  userRequested?: boolean;
};

export type CollectWebImagesResult = {
  found: WebImageRecord[];
  failures: string[];
  /** 자리별로 판정자가 열어 본 후보(2026-10-02). 뷰어 "후보 보기"와 `N번 후보M` 선택에 쓴다. */
  candidates?: Record<number, ImageCandidateRecord[]>;
  /** 웹에서 못 채운 자리. 호출부가 AI 생성으로 넘긴다. */
  unfilled: UnfilledSlot[];
};

/** 검색을 시작조차 못 했을 때(실행 실패·응답 없음) 전 자리를 미충족으로 돌린다. */
function allUnfilled(slots: WebImageSlot[]): UnfilledSlot[] {
  return slots.map((slot) => ({
    index: slot.index,
    description: slot.description,
    context: slot.context,
    suggestion: "",
  }));
}

export type VerifyImageInput = {
  /** 내려받아 저장한 파일의 절대 경로. 검증자가 직접 열어 본다. */
  filePath: string;
  /**
   * **판정 기준**: 원고 마커가 요구한 것(`[IMAGE: 설명]`). 2026-09-18 이전에는 아래 `alt`로
   * 판정했는데, alt는 수집기가 URL만 보고 쓴 **추측**이라 틀리면 멀쩡한 사진이 탈락했다.
   * 실측: 이청아 자리 1은 실제 이청아 사진을 찾아 놓고 "설명은 선글라스 쓰고 거리인데 실제는
   * 실내 셀카"라는 이유로 버렸다 - 마커는 "최근 공식 프로필 사진"만 요구했는데도.
   */
  markerDescription: string;
  /** 수집기가 적은 설명(alt). **추측이라 틀릴 수 있어** 참고로만 쓴다. */
  alt: string;
  /** 이 자리가 속한 문단. */
  context: string;
  keyword: string;
};

export type VerifyImageResult = { ok: boolean; reason: string };

/** 비전 판정에 넘기는 후보 하나. `number`로 답을 받는다. */
export type ImageChoiceCandidate = {
  number: number;
  filePath: string;
  /** 수집기가 URL만 보고 쓴 추측. 참고용이고 판정 기준이 아니다. */
  alt: string;
  sourcePage: string;
  /**
   * 그 작품의 **공식 스틸**인가(2026-09-24 사용자 결정). 키노라이츠 미디어 섹션에서 온 것.
   * 이 자리는 문단 일치를 느슨하게 본다 - 아래 판정 규칙 2-2 참고.
   */
  official?: boolean;
};

export type ChooseImageInput = {
  candidates: ImageChoiceCandidate[];
  /** 판정 기준: 이 자리가 요구한 것. 기획이 있으면 기획의 대상, 없으면 원고 마커. */
  markerDescription: string;
  context: string;
  /** 기획의 주의사항(2026-10-02). 없으면 생략. */
  caution?: string;
  /** 방송 화면 캡처를 원하는 자리(2026-10-02). 공식 스틸 강제·자막 감점을 끈다. */
  broadcastCapture?: boolean;
  keyword: string;
  /** 이미지 메이커 규격. 없으면 파일에서 읽는다(테스트는 null로 끈다). */
  spec?: string | null;
  /**
   * 캡션을 쓸 언어(2026-10-07). 사용설명서 영어본은 "en" - 다시 쓴 캡션이 발행 캡션·alt로
   * 나가므로 독자 언어여야 한다(실측: 첫 발행 글의 캡션 5개가 전부 한글로 나갔다). 기본 한국어.
   */
  captionLanguage?: "ko" | "en";
  /**
   * true면 판정자는 **고르기만** 하고 캡션은 쓰지 않는다(2026-12-16). 발행 캡션은 최종 채택된 이미지를
   * `captionFromImage.ts`가 따로 보고 쓴다 - 판정자는 마커 설명·문단을 보며 고르므로 같은 호출에서 쓴 캡션에
   * 마커 내용이 샌다(범죄도시5 실측). 관광사진(KTO) 경로는 판정자 캡션을 소개문으로 쓰므로 이 값을 켜지 않는다.
   */
  skipCaption?: boolean;
};

/** `picked`가 null이면 "쓸 만한 것이 없다"는 뜻이다. */
export type ChooseImageResult = {
  picked: number | null;
  reason: string;
  /**
   * 고른 사진을 **실제로 보고 다시 쓴 캡션**(2026-09-24 사용자 지적).
   *
   * 없으면 호출부가 마커 설명을 그대로 쓴다(예전 동작). 왜 필요한가: 캡션을 마커 설명으로
   * 고정한 것은 2026-09-21에 "캡션 드리프트"(사진에 맞춰 캡션이 바뀌어 본문과 어긋남)를
   * 막으려던 것인데, 그 대가로 **검증되지 않은 주장이 캡션으로 굳었다** - 실측(연애박사)에서
   * "예고편 명대사 장면"이라 써 둔 자리에 썸네일이 왔는데 캡션은 그대로였다.
   */
  caption?: string;
};

export type CollectWebImagesOptions = {
  /** 테스트 주입 지점. 기본은 실제 codex 실행. */
  /**
   * 웹 검색 실행기. 기본은 Claude(`claude -p` + WebSearch) - 파이프라인에서도 도는 유일한 경로다.
   * 맥에서 Codex로 돌리고 싶으면 `runHeadlessCodex`를 넣는다(runClaudeWebSearch.ts 주석 참고).
   */
  runCodex?: WebSearchAgent;
  /**
   * 자리별 후보 이미지 검색(2026-09-17 저녁). 기본은 네이버 이미지 검색 API. 후보가 있으면 에이전트는
   * "검색창에 친 결과 중 고르기"를 하고, 없으면 예전처럼 web_search로 직접 찾는다. false면 생략.
   */
  searchImages?: false | SearchImages;
  /** 비용 원장(api_usage)에 Serper 호출을 이 원고에 묶는다(2026-10-06). 없으면 원고당 단가에 안 잡힌다. */
  jobId?: string | null;
  /**
   * 최신순 이미지 검색(2026-10-02). 기획이 `recency: today|recent`로 정한 자리에서만 한 번 더 돌려
   * **맨 앞에** 섞는다. 기본은 꺼짐 - 네이버 최신순(`sort=date`)이 2027-01-25에 없어진다(2026-12-24). 주입하면 돈다.
   */
  searchRecentImages?: false | SearchImages;
  /** 기획이 자리마다 정한 최신성(2026-10-02). 없으면 `any`로 본다. */
  planRecency?: Record<number, "today" | "recent" | "any" | undefined>;
  /**
   * 1:2보다 긴 세로 이미지를 주요 부분만 잘라낸다(2026-09-18). 기본은 Chromium canvas + Claude 초점 판단.
   * false면 자르지 않는다(테스트 - 브라우저를 띄우면 안 된다).
   */
  cropTall?: false | typeof cropTallImageWithFocus;
  /**
   * 한 원고 안에서 같은 컷을 두 번 쓰지 않게 막는다(2026-09-23 사용자 결정, §8-8).
   * 넘기지 않으면 검사하지 않는다 - 호출부가 원고 단위로 하나를 만들어 넘긴다.
   */
  deduper?: ImageDeduper;
  /**
   * job의 카테고리(2026-09-24). 어디를 먼저 뒤질지(서치풀)와 화질 하한을 정한다.
   * 없으면 예전 동작 - 일반 이미지 검색.
   */
  category?: string | null;
  /**
   * 기획 브리프 유형(2026-09-24). 서치풀을 고를 때 **category보다 먼저** 본다 -
   * 인물 중심 원고가 living으로 분류돼 행사 서치풀을 타던 문제(오상욱 실측).
   */
  briefType?: string | null;
  /**
   * 리서치 파일 전문(2026-10-01). 여기서 **유튜브 공식 영상 링크**를 긁어 자동 프레임을 후보에
   * 넣는다 - 작품 자리에서 공식 스틸을 못 찾았을 때의 폴백이다(youtubeTrailerFrames.ts).
   * 없으면 이 경로는 조용히 비활성이고 기존 흐름 그대로다.
   */
  researchText?: string | null;
  /**
   * 기획 단계가 자리마다 정한 검색어(2026-10-02, A안). 있으면 **이것을 그대로 쓴다** -
   * 카테고리 서치풀 확장(expandQueriesForPools)을 건너뛴다. 기획이 이미 문단을 읽고 중의성과
   * 서치풀까지 판단해 만든 질의라, 거기에 또 서치풀 단어를 붙이면 검색어가 길어져 영상 썸네일이
   * 올라온다(R8).
   */
  planQueries?: Record<number, string[]>;
  /**
   * 기획이 알아낸 작품명(2026-11-25, `plannedWorkTitles.ts`). 키노라이츠 수집기에 그대로 넘긴다 -
   * 수집기가 키워드에서 작품명을 추측하다 **가운데에 있는 작품명을 놓치던** 문제를 없앤다.
   * 없으면 예전 동작(추측)뿐이다.
   */
  plannedWorkTitles?: readonly string[];
  /** 테스트 주입 지점. 기본은 실제 HEAD 요청. */
  fetchTrailerFrames?: typeof fetchTrailerFrameCandidates;
  /**
   * 한국관광공사 관광사진 검색(2026-11-25, koreaplain 1순위 출처 - collectKtoPhotos.ts). collectWebImagesForJob만 쓴다.
   * 미지정이면 `KTO_SERVICE_KEY`가 있을 때 실제 API, 없으면 조용히 건너뛴다. false면 끈다(테스트 - 외부 HTTP 금지).
   */
  ktoSearch?: false | KtoSearch;
  /**
   * 작품 공식 스틸 직접 수집(2026-09-24). 작품·연예 카테고리에서만 부른다.
   * false면 건너뛴다(테스트 - 외부 HTTP를 타면 안 된다).
   */
  searchKinolights?: false | typeof searchKinolightsStills;
  /**
   * 인물 글(category=person)의 **작품별** 공식 스틸 수집(2026-11-19, kinolightsPersonStills.ts). 자리의 작품명으로
   * 작품 페이지를 찾아 그 배우의 단독컷을 고른다. `searchKinolights: false`면 이것도 건너뛴다(외부 HTTP 금지).
   * false를 직접 주면 이 경로만 끄고 옛 job 키워드 경로로 돌아간다(테스트용).
   */
  collectPersonStills?: false | typeof collectPersonWorkStills;
  /**
   * 키노라이츠 작품 페이지에서 온 포스터 후보가 그 작품 포스터인지 대조할 때 페이지를 읽는 함수(2026-12-23,
   * kinolightsPosterGuard.ts). 기본은 키노라이츠 수집기와 같은 모바일 fetch. `searchKinolights: false`(외부 HTTP
   * 금지)면 따로 주지 않는 한 이 검사도 건너뛴다. false면 검사하지 않는다.
   */
  kinolightsPosterPage?: false | FetchKinolightsPage;
  /** referer는 그 이미지가 실린 페이지다 - 핫링크 차단을 넘기려면 필요하다(실측: 403 3건). */
  fetchImage?: (input: {
    url: string;
    referer: string;
  }) => Promise<{ ok: boolean; buffer?: Buffer; contentType?: string; error?: string }>;
  readSize?: (buffer: Buffer) => { width: number; height: number } | null;
  /**
   * 내려받은 후보들을 **한 번에 열어 보고 하나를 고른다**(2026-09-18 B안). 기본은 Claude.
   *
   * 왜 한 번에 고르는가: 전에는 후보를 하나만 내려받아 합·불만 판정했고, 떨어지면 그 자리는 끝이었다.
   * 후보를 순차로 여러 번 검증하면 호출이 자리당 최대 4회가 되지만, 한 호출에 같이 열어 고르면
   * **호출은 1회 그대로**이고 비교 판단이라 정확도도 오른다(사용자 결정).
   */
  chooseImage?: (input: ChooseImageInput) => Promise<ChooseImageResult>;
  /**
   * 최종 채택된 이미지를 **보고** 발행 캡션을 쓰는 함수(2026-12-16). 기본은 `writeCaptionFromImage`(Claude 비전 1콜).
   * 마커 설명·문단은 입력에 없다 - 캡션이 마커 내용을 되풀이하지 않게 하는 경계다. null을 돌려주면 호출부가 폴백한다.
   */
  captionWriter?: (input: CaptionFromImageInput) => Promise<string | null>;
  /** false면 비전 검증을 건너뛴다(시간·호출을 아끼고 싶을 때). 기본 true. */
  verify?: boolean;
  /**
   * 캡션·alt를 쓸 언어(2026-10-07). 사용설명서 영어본은 "en" - 수집 에이전트의 alt와 검증자가
   * 다시 쓰는 캡션이 발행본에 그대로 나간다. 기본(미지정)은 한국어.
   */
  captionLanguage?: "ko" | "en";
  /**
   * 사용자가 직접 고른 이미지(주소 지정·`N번 후보M`)인가(2026-10-04). 그렇다면 **같은 컷 검사로 막지 않는다** -
   * 등록만 해서 다른 자리가 이 컷을 다시 쓰지 않게 한다. 실측(겨울왕국3): 사용자가 "3번 후보1 반영"을
   * 보냈는데 중복 검사가 "자리 7과 같은 컷"이라며 버리고 자리를 비웠다. 사람이 눈으로 보고 고른 것이다.
   */
  userChosen?: boolean;
  /**
   * 주면 검증을 통과한 이미지를 여기에 넘겨 영구 저장한다(파이프라인은 Supabase Storage).
   * 주지 않으면 `dir`의 파일이 결과물이다(맥 보관함).
   */
  upload?: (input: {
    index: number;
    fileName: string;
    buffer: Buffer;
    mimeType: string;
  }) => Promise<{ ok: true; url: string; extension?: string; width?: number; height?: number } | { ok: false; error: string }>;
};

/**
 * 본문에서 `웹 검색` 자리와 그 바로 위 문단을 뽑는다. index는 전체 이미지 마커 기준(1부터)이라
 * 내보내기 폴더의 파일 번호와 그대로 맞는다.
 *
 * `alsoInclude`에 적힌 자리는 **획득 방식과 무관하게** 포함한다(2026-09-24). 사람이 이미지
 * 주소를 직접 찍어 준 자리가 그렇다 - 실측 사고: `페이지 캡처` 자리에 쓸 수 있는 이미지 주소를
 * 줬는데, 이 함수가 `웹 검색`만 뽑는 바람에 그 주소를 아무도 읽지 않았다. 사람이 고른 것은
 * 마커 표기보다 우선한다(2026-09-22 결정 "이미지 수정 요청시에는 사용자의 지시대로 해라").
 */
export function buildWebImageSlots(
  body: string,
  imagePrompts: string[],
  alsoInclude: ReadonlySet<number> = new Set(),
  /**
   * 기획 단계가 "웹 검색"으로 정한 자리(2026-10-02, A안). 주면 **이 목록만** 수집한다 -
   * 마커의 획득 방식은 보지 않는다. 획득 방식을 정하는 주체가 기획으로 넘어갔다.
   */
  onlyIndexes?: ReadonlySet<number>
): WebImageSlot[] {
  const blocks = parseManuscriptBlocks(body, imagePrompts);
  const slots: WebImageSlot[] = [];
  let imageIndex = 0;
  let lastText = "";

  for (const block of blocks) {
    if (block.type === "image") {
      imageIndex += 1;
      // `unknown`은 획득 방식 꼬리가 없는 마커다 - 웹 검색으로 받는다(2026-10-01).
      // 꼬리를 지우는 방향(A안)의 준비다. 전에는 AI 생성으로 갔는데 그건 "웹 검색이 기본"이라는
      // 지금 규격과 반대였다.
      const byMarker = block.acquisition === "search" || block.acquisition === "unknown";
      const wanted = onlyIndexes ? onlyIndexes.has(imageIndex) : byMarker;
      if (wanted || alsoInclude.has(imageIndex)) {
        slots.push({ index: imageIndex, description: block.description, query: block.prompt, context: lastText });
      }
      continue;
    }
    lastText = block.type === "heading" ? `${block.heading}\n${block.body}` : block.content;
  }

  return slots;
}

const OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    slots: {
      type: "array",
      items: {
        type: "object",
        properties: {
          index: { type: "integer" },
          imageUrl: { type: "string" },
          sourcePage: { type: "string" },
          alt: { type: "string" },
          caption: { type: "string" },
          license: { type: "string" },
          reusePermission: { type: "string", enum: [...REUSE_PERMISSIONS] },
          rationale: { type: "string" },
          skipped: { type: "boolean" },
          skipReason: { type: "string" },
          alternates: {
            type: "array",
            items: {
              type: "object",
              properties: {
                imageUrl: { type: "string" },
                sourcePage: { type: "string" },
                license: { type: "string" },
              },
              required: ["imageUrl", "sourcePage", "license"],
              additionalProperties: false,
            },
          },
        },
        required: [
          "index",
          "imageUrl",
          "sourcePage",
          "alt",
          "caption",
          "license",
          "reusePermission",
          "rationale",
          "skipped",
          "skipReason",
          "alternates",
        ],
        additionalProperties: false,
      },
    },
  },
  required: ["slots"],
  additionalProperties: false,
} as const;

export function buildPrompt(
  keyword: string,
  slots: WebImageSlot[],
  candidates: Map<number, ImageCandidate[]> = new Map(),
  /** 카테고리별 서치풀을 정하려고 받는다(2026-09-24). 없으면 예전과 같은 일반 검색이다. */
  category: string | null = null,
  /** 브리프 유형. category보다 먼저 본다. */
  briefType: string | null = null,
  /**
   * 이미지 메이커 규격 본문(prompts/images/image-maker.md). 넘기지 않으면 파일에서 읽는다.
   * 테스트는 null을 넘겨 규격 없이 예전 프롬프트만 검사한다.
   */
  spec: string | null | undefined = undefined,
  /** 캡션·alt 언어(2026-10-07). "en"이면 영어 블로그 발행본 - alt·caption·출처 표기를 영어로 쓰게 한다. */
  captionLanguage: "ko" | "en" | null = null
): string {
  const lines = [
    ...imageMakerSpecLines(spec === undefined ? undefined : spec),
    "너는 한국어 블로그 원고에 넣을 **실제 이미지**를 웹에서 찾는다. 이미지를 만들지 않는다.",
    "web_search 도구로 찾고, 각 자리마다 바로 쓸 수 있는 이미지 파일 URL 하나를 고른다.",
    ...(captionLanguage === "en"
      ? [
          "",
          "이 원고는 **영어 블로그 발행본**이다(2026-10-07). `alt`·`caption` 필드는 **영어로** 쓰고, `license`의",
          '출처 표기도 "Photo: Kyunghyang Shinmun"처럼 로마자로 적는다. 검색은 한국 자료를 찾는 것이므로',
          "검색어는 한국어를 써도 된다.",
        ]
      : []),
    "",
    `## 원고 주제: ${keyword}`,
    "",
    "## 고르는 기준",
    "1. **바로 위 문단이 무엇에 관한 것인지**(누구·무엇) 보여주는 이미지여야 한다. 문단의 모든 내용(형량·",
    "   날짜·절차·쟁점)을 한 장에 담을 필요는 없다 - 그걸 담으려다 건물 외관·일반 장면으로 빠진다",
    "   (2026-10-02 사용자 원칙). 다만 대상이 드러나지 않고 분위기만 맞는 사진은 고르지 않는다.",
    "2. **출처 페이지가 이 원고 주제와 실제로 관련이 있어야 한다.** 생김새만 비슷한 이미지를 무관한",
    "   페이지에서 가져오지 않는다 - 그건 스톡 사진을 붙인 것과 같고, 출처를 밝혀도 독자에게 거짓이 된다.",
    "   (실패 예: 한국 카페 사건 기사에 캐나다 공항 스타벅스 매장 소개 페이지의 사진을 고른 경우.)",
    "3. **한국 이야기면 한국에서 찍힌/만들어진 자료여야 한다.** 간판·차량·제복·화폐·문서 양식이 한국이어야",
    "   본문과 따로 놀지 않는다. 해외 자료로 대신하지 않는다.",
    "4. **출처를 분류한다.** `reusePermission`에 아래 분류 중 하나를 **정확히** 고른다(자유롭게 쓰지 말고 값 그대로):",
    "   - `public_domain` / `public_nuri` / `cc_by` / `cc_nc` — 공개 라이선스",
    "   - `official_press_release` — 정부·공공기관 보도자료 사진",
    "   - `official_company` — 기업·소속사 공식 홈페이지·공식 SNS(**연예인 프로필은 대개 여기**)",
    "   - `official_site_screenshot` — 기업·기관 공식 홈페이지를 찍은 화면",
    "   - `broadcaster_promo` — 방송사·배급사·OTT가 배포한 공식 포스터·스틸컷(**영화·드라마 자리는 대개 여기**)",
    "   - `broadcast_capture` — 방송 장면 캡처",
    "   - `news_photo` — 언론사 보도사진",
    "   - `personal_sns` — 개인 SNS 게시물",
    "   - `unclear` — 어디서 온 건지 확인 못 함",
    "   **위 분류는 전부 쓸 수 있다**(2026-09-17 사용자 결정). 캡션에 출처가 붙으므로 `license`에",
    "   \"사진=SM C&C\", \"출처: 뉴시스\", \"@instagram_id\"처럼 **캡션에 그대로 쓸 출처 표기**를 적는다.",
    "   아래 하나만 **건너뛴다**(`skipped: true`):",
    "   - `paid_stock` — 게티이미지·연합뉴스·셔터스톡 등 유료 스톡, 워터마크가 찍힌 이미지",
    "   변경금지(ND)도 2026-10-01부터 쓴다 - 저작권을 1순위 기준으로 삼지 않는다는 사용자 결정이다.",
    "   라이선스가 불확실하다는 이유로 건너뛰지 않는다. 불확실하면 `unclear`로 두고 **쓴다**.",
    "5. **크기는 긴 변 600px 이상이면 된다.** 가로 16:9가 있으면 좋지만 **세로 포스터·인물 프로필을",
    "   세로라는 이유로 버리지 않는다** - 내용이 맞는 세로 사진이 조건 맞는 빈 자리보다 낫다.",
    "   자리 1(대표 이미지)만 가능하면 가로를 고른다.",
    "6. `imageUrl`은 반드시 이미지 파일 자체의 직접 URL이어야 한다(.jpg/.png/.webp 등). 검색 결과",
    "   페이지나 기사 본문 URL을 넣지 않는다. `sourcePage`에 그 이미지가 실린 페이지 URL을 따로 적는다.",
    "",
    "법령 조문·정부 포털·지원금 신청 같은 **행정 절차 화면 캡처는 쓰지 않는다**(2026-09-17 결정).",
    "(기업·기관 **공식 홈페이지 화면**은 예외로 쓸 수 있다 - `official_site_screenshot`.) 그런 자리를",
    "만나면 `skipped: true`로 두되, `skipReason`에 **대신 쓸 현장 실사 이미지를 한 줄로 제안**한다",
    "(예: \"조문 화면 대신 카페 카운터에서 응대하는 직원 사진을 권함\"). 화면을 찾아 넣으려 하지 않는다.",
    "",
    "**아직 열리지 않은 행사·공연**(예: 이틀 뒤 결선 오프닝)은 그 장면 사진이 존재하지 않는다. 그때는 문자",
    "그대로 찾지 말고 **같은 주체의 다른 공연·행사 사진**(예: 안동탈놀이단의 지난 공연)으로 대체한다 -",
    "실측에서 '결선 오프닝'을 문자 그대로 찾다 빈 자리로 끝났다.",
    "",
    // 공공누리는 **정책·행정 주제에서만** 1순위다(2026-10-01). 전에는 카테고리와 무관하게 "먼저
    // 뒤진다"고 지시했는데, 연예·작품 자리에서는 거기에 있을 리 없는 사진을 먼저 찾게 만든다 -
    // 그 자리의 1순위는 공식 스틸이다(image-maker.md §4-1). 저작권으로 서치풀을 정하지 않는다.
    ...(category === "entertainment" || category === "ott" || category === "person"
      ? []
      : [
          "**정책·행정 주제라면 한국 공공저작물을 먼저 뒤진다.** 정부·공공기관 자료는 아래에 공공누리로",
          "풀려 있어 상업적 이용과 변형이 허용된다:",
          "- 정책브리핑 korea.kr (부처 정책 사진·인포그래픽, 대부분 공공누리 제1유형)",
          "- 공공누리 포털 kogl.or.kr (기관 통합 검색)",
          "- 각 부처·지자체 보도자료에 첨부된 사진",
          "검색어에 `공공누리`, `보도자료`, `정책브리핑`을 붙여 보는 것이 효과적이다.",
          "",
        ]),
    ...describeSearchPools(keyword, category, briefType),
    ...(usesKoreaplainImagePolicy(category)
      ? koreaplainSourceMode() === "whitelist"
        ? [
            "",
            "## ⚠️ 이 원고는 사용할 수 있는 출처가 정해져 있다(2026-11-10 사용자 결정) - 위 4번의 \"전부 쓸 수 있다\"를 덮어쓴다",
            "**언론사·상업 사이트·블로그·커뮤니티의 사진은 고르지 않는다.** 코드가 아래 목록 밖의 후보를 전부 버린다.",
            "- 허용: 정부·지자체·공공기관(`*.go.kr`, `korea.kr`), 서울관광재단(`visitseoul.net`), 한국관광공사",
            "  (`visitkorea.or.kr`), 인천국제공항공사(`airport.kr`), 위키미디어(`wikimedia.org`)·위키백과(`wikipedia.org`)",
            "- `imageUrl`과 `sourcePage`가 **둘 다** 위 호스트여야 한다. 목록 밖에서만 찾아지면 `skipped: true`로 두고",
            "  `skipReason`에 \"공공·공식 출처에서 찾지 못함\"과 함께 **대신 그릴 일반 장면을 한 줄로 제안**한다",
            "  (그 자리는 AI 생성으로 넘어간다). 억지로 목록 밖 사진을 고르지 않는다.",
            "- `license`의 영문 출처 표기는 기관명으로 쓴다: \"Photo: Seoul Metropolitan Government\".",
          ]
        : [
            "",
            "## ⚠️ 이 원고는 영문 블로그(Korea Plain)의 음식·생활 글이다(2026-11-25 사용자 결정)",
            "- 엔터 원고와 같이 **웹에서 찾은 실제 사진을 쓴다** - 식당·여행·관광·지자체·위키미디어·블로그 사진 모두 된다.",
            "  음식 자리는 **그 음식이 실제로 담긴 사진**(그릇·상차림 클로즈업)이 1순위다. 사람이 먹는 장면 자리도 실제 사진을 먼저 찾는다.",
            "- **언론사 사진은 고르지 않는다**(코드가 언론사 주소의 후보를 버린다 - 통신사가 라이선스를 추심한다).",
            "- **유료 스톡(워터마크 포함)은 고르지 않는다.** 사진 위에 큰 글자·로고·워터마크가 박힌 것도 피한다.",
            "- `license`의 영문 출처 표기는 사이트·기관명으로 쓴다: \"Photo: Visit Seoul\", \"Photo: Wikimedia Commons\".",
            "- 정말 없으면 `skipped: true` - 그 자리는 **실사 AI 이미지**로 넘어간다.",
          ]
      : []),
    "",
    "## 자리별 지시",
  ];

  for (const slot of slots) {
    lines.push("");
    lines.push(`### 자리 ${slot.index}`);
    lines.push(`- 필요한 이미지: ${slot.description}`);
    if (slot.caution) lines.push(`- 주의: ${slot.caution}`);
    if (slot.broadcastCapture) {
      lines.push("- **그 회차 방송 화면 캡처**를 찾는다(자막이 박혀 있어도 된다 - 자막이 곧 내용이다). 공식 포스터·스틸은 답이 아니다.");
    }
    if (slot.query) {
      lines.push(`- 원고가 제안한 검색어: ${slot.query}`);
      const broader = broadenQuery(slot.query);
      if (broader) {
        lines.push(`  (이 검색어로 안 나오면 **고유명사만 남겨** 다시 찾는다: "${broader}". 연도·"사진"·`);
        lines.push(`  "장면" 같은 수식을 뺀 쪽이 실제로 더 많이 나온다 - 2022년이 아니어도 맥락이 맞으면 쓴다.)`);
      }
    }
    lines.push("- 이 자리가 속한 문단(이 문단이 **무엇에 관한 것인지** 보여주면 된다 - 내용을 다 담을 필요는 없다):");
    lines.push(`  """${slot.context.slice(0, 600)}"""`);
    const found = candidates.get(slot.index) ?? [];
    if (found.length > 0) {
      lines.push("- 이미지 검색 후보(네이버 + 구글, **먼저 여기서 고른다**. 맞는 게 없을 때만 web_search):");
      found.forEach((c, i) => {
        const size = c.width && c.height ? `${c.width}×${c.height}` : "크기 미상";
        lines.push(`  ${i + 1}. [${size}] ${c.title.slice(0, 60)} — ${c.link}`);
        // 출처 페이지는 구글 후보에만 있다. 인물이 맞는지 **얼굴이 아니라 이 주소로** 판단한다.
        if (c.sourcePage) lines.push(`      출처: ${c.sourcePage}`);
      });
      lines.push("  후보를 고르면 `imageUrl`에 그 URL을 그대로 넣고, `sourcePage`는 위에 적힌 것이 있으면 그대로,");
      lines.push("  없으면 네가 확인한 페이지 주소를 적는다(모르면 빈 문자열).");
    }
  }

  lines.push(
    "",
    "## 출력",
    "자리마다 항목 하나씩, 위 스키마대로 JSON만 답한다.",
    "- `license`: 왜 써도 되는지 한 마디(예: \"공공저작물\", \"기관 공식 홈페이지\", \"기업 보도자료\").",
    "- `rationale`: 이 이미지가 그 문단의 무엇을 보여주는지 한 문장.",
    "- 기준에 맞는 이미지를 못 찾았으면 `skipped: true`와 `skipReason`을 채우고 `imageUrl`은 빈 문자열로 둔다.",
    "  억지로 비슷한 것을 고르지 않는다 - 빈 자리가 잘못된 이미지보다 낫다.",
    "- 그 외 자리는 `skipped: false`, `skipReason`은 빈 문자열.",
    "- **`alternates`에 대체 후보를 0~3개 더 담는다**(2026-09-18). 1순위와 같은 기준을 통과한 것만,",
    "  좋은 순서대로. 실제 파일을 열어 보는 건 다음 단계가 하므로, 네가 URL만 보고 1순위를 잘못 골라도",
    "  대체 후보가 있으면 거기서 건질 수 있다. 하나뿐이면 빈 배열로 둔다."
  );

  return lines.join("\n");
}

/** content-type → 저장 확장자. 이미지가 아니면 null. collectKtoPhotos.ts도 같은 규칙을 쓴다. */
export function imageExtensionFor(rawContentType: string): string | null {
  return extensionFor(rawContentType);
}

function extensionFor(rawContentType: string): string | null {
  // 서버가 "image/Jpeg"처럼 대소문자를 섞어 보내기도 한다(실측: 분장놀이 자리 5가 이걸로 탈락).
  const contentType = rawContentType.toLowerCase();
  if (contentType.includes("jpeg") || contentType.includes("jpg")) return "jpg";
  if (contentType.includes("png")) return "png";
  if (contentType.includes("webp")) return "webp";
  // 네이버 뉴스 CDN 등이 avif로 준다(실측: 너말고 자리 6). 브라우저·Storage 모두 받으므로 저장한다.
  // readImageSize가 avif를 못 읽어 크기 검증은 건너뛰지만, 비전 검증은 그대로 돈다.
  if (contentType.includes("avif")) return "avif";
  return null;
}

/**
 * 브라우저가 페이지 안에서 이미지를 불러올 때 실제로 보내는 헤더들.
 *
 * 왜 이만큼 흉내 내는가(2026-09-17 실측): 경복궁 원고 3자리가 전부 HTTP 403으로 막혔다. 원인은
 * **핫링크 차단**이다 - 많은 사이트가 `Referer`가 자기 도메인이 아니면 이미지를 거부한다. UA만
 * 바꿔서는 안 뚫린다. 우리는 Codex가 그 페이지에서 찾은 이미지를 받는 것이므로, 그 페이지를
 * `Referer`로 보내는 것이 실제 상황과도 맞는다(위장이 아니라 출처 그대로다).
 */
const BROWSER_HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
  "Accept-Language": "ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7",
  "Sec-Fetch-Dest": "image",
  "Sec-Fetch-Mode": "no-cors",
  "Sec-Fetch-Site": "same-origin",
};

/** 헤더에 실어도 되는 형태로. ASCII 밖의 글자를 퍼센트 인코딩한다. */
export function safeHeaderUrl(value: string): string {
  try {
    return new URL(value).href;
  } catch {
    // URL로 안 파싱되는 값이라도 헤더를 터뜨리지는 않게 한다.
    return encodeURI(value);
  }
}

async function fetchOnce(
  url: string,
  referer: string | null
): Promise<{ ok: boolean; buffer?: Buffer; contentType?: string; error?: string }> {
  try {
    const headers = { ...BROWSER_HEADERS };
    if (referer) {
      // 헤더 값은 Latin-1만 담을 수 있다. 한글이 든 주소를 그대로 넣으면 요청을 보내기도 전에
      // "Cannot convert argument to a ByteString"으로 터진다(2026-09-21 실측 - 한글 경로를 쓰는
      // 기사 페이지에서 자리가 통째로 비었다). URL로 정규화해 퍼센트 인코딩한다.
      headers.Referer = safeHeaderUrl(referer);
      // 같은 사이트에서 온 것처럼 보이게 한다 - 핫링크 차단은 대개 이 조합을 본다.
      try {
        headers.Origin = new URL(referer).origin;
      } catch {
        // referer가 URL로 안 파싱되면 Origin은 빼고 진행한다.
      }
    }
    const response = await fetch(url, { headers, redirect: "follow" });
    if (!response.ok) return { ok: false, error: `HTTP ${response.status}` };
    return {
      ok: true,
      buffer: Buffer.from(await response.arrayBuffer()),
      contentType: response.headers.get("content-type") ?? "",
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function defaultFetchImage(input: {
  url: string;
  referer: string;
}): Promise<{ ok: boolean; buffer?: Buffer; contentType?: string; error?: string }> {
  const withReferer = await fetchOnce(input.url, input.referer);
  if (withReferer.ok) return withReferer;

  // 반대 방향으로 막는 서버도 있다(크로스 오리진 Referer 자체를 거부). 한 번만 더 시도한다.
  const bare = await fetchOnce(input.url, null);
  if (bare.ok) return bare;

  return { ok: false, error: `${withReferer.error} (Referer 없이 재시도: ${bare.error})` };
}

/**
 * 내려받은 이미지를 **실제로 열어 보고** 그 자리에 맞는지 판정한다.
 *
 * 왜 필요한가(2026-09-17 실측): Codex는 URL과 페이지 맥락만 보고 고를 뿐 **이미지를 보지 않는다.**
 * 대만 OTT에서 가져온 파일은 `alt`에 "공식 포스터"라고 적혀 있었지만 실제 내용은 스틸컷이었다.
 * 설명과 실물이 어긋나면 캡션·ALT가 통째로 거짓말이 되므로 발행 전에 걸러야 한다.
 *
 * 왜 Codex가 아니라 Claude가 보는가: 고른 쪽이 자기 선택을 검수하면 같은 착각을 반복한다. 다른
 * 모델이 독립적으로 보는 편이 낫고, CLAUDE.md의 역할 분담(Claude가 최종 검증)과도 맞는다.
 */
/** 후보를 한 번에 열어 보고 하나를 고른다. 아무것도 안 맞으면 picked: null. */
/**
 * "이 후보가 이미 쓴 컷들 중 하나와 **같은 컷**인가"를 비전으로 묻는다(2026-09-23 사용자 결정 A안).
 *
 * 왜 필요한가: dHash로는 못 가린다는 것이 실측으로 확인됐다. 같은 사진 두 장을 나란히 붙인
 * 합성컷이 매체마다 다르게 잘리면 거리가 27~31로 나오는데, 전혀 다른 사진끼리도 28~36이라
 * 구간이 완전히 겹친다. 좌우를 맞바꿔도, 패널을 나눠 교차 비교해도 갈리지 않았다.
 *
 * 호출 수를 줄이려고 **애매한 구간에서만** 부른다(imageFingerprint.ts의 두 상수 사이).
 */
export async function defaultAskSameCut(input: {
  candidatePath: string;
  against: { key: string; filePath: string }[];
}): Promise<string | null> {
  const prompt = [
    "사진 여러 장을 Read 도구로 **전부 열어 보고**, 맨 위의 후보가 아래 목록 중 하나와",
    "**같은 컷**인지 판정한다.",
    "",
    `후보: ${input.candidatePath}`,
    "",
    "## 이미 원고에 쓴 컷",
    ...input.against.map((entry, i) => `${i + 1}. [${entry.key}] ${entry.filePath}`),
    "",
    "## 같은 컷이란",
    "- **같은 사진**이다. 크기·화질·자른 범위·매체 워터마크가 달라도 같은 컷이다.",
    "- 같은 사진을 **다르게 자르거나 비율을 바꾸거나, 로고·글자·배경을 얹어 포스터로 가공한 것**도 같은 컷이다",
    "  (실측: 공식 스틸과 그 스틸로 만든 공식 포스터가 1번·6번에 함께 들어갔다).",
    "- 두 사진을 나란히 붙인 **합성컷**이라면, 붙인 순서가 좌우 반대여도 같은 컷이다",
    "  (실측: 한 원고의 1번과 2번이 같은 두 장을 순서만 바꿔 붙인 것이었다).",
    "- 같은 인물의 **다른 순간·다른 포즈·다른 옷**은 같은 컷이 아니다. 이건 통과시켜야 한다.",
    "- 같은 행사에서 찍힌 비슷한 사진도, 포즈나 구도가 다르면 다른 컷이다.",
    "",
    "애매하면 **다른 컷으로 본다.** 빈 자리가 중복보다 나쁘기 때문에, 확실할 때만 같다고 답한다.",
    "",
    '마지막 줄에 JSON 한 줄만 답한다: {"same": 2}  (목록의 번호)',
    '같은 것이 없으면 {"same": null}.',
  ].join("\n");

  const result = await runHeadlessClaude({
    prompt,
    allowedTools: ["Read"],
    permissionMode: "acceptEdits",
    timeoutMs: 120_000,
  });
  // 판정을 못 했으면 통과시킨다 - 중복을 놓치는 쪽이 멀쩡한 사진을 버리는 쪽보다 낫다.
  if (!result.ok) return null;

  const parsed = extractTrailingJson(result.output) as { same?: unknown } | null;
  const same = parsed?.same;
  if (typeof same !== "number" || !Number.isInteger(same)) return null;
  return input.against[same - 1]?.key ?? null;
}

/**
 * 판정 기준 5번(단체 사진)과 8번(합성컷). 2026-10-02 사용자 결정으로 **기본은 허용**이다 -
 * 영상물은 배우 2샷·단체샷이 많아 옛 규칙 때문에 자리가 비는 것이 더 손해였다.
 * `IMAGE_GROUP_SHOTS=false`면 옛 문구를 그대로 싣는다(config/imageGroupShots.ts).
 */
export function groupShotRules(allowed: boolean): { group: string[]; composite: string[] } {
  if (allowed) {
    return {
      group: [
        "5. **여러 명이 나온 사진·2샷·단체샷도 합격이다**(2026-10-02 사용자 결정 - 옛 '단독 인물 자리에",
        "   단체 사진 제외' 규칙 폐지). 드라마·영화·OTT·예능·방송은 배우 2샷·단체샷이 공식 스틸의 대부분이다.",
        "   그 자리의 인물이 사진에 나오면 된다. **단체 사진이라는 이유로 자리를 비우지 않는다** - 빈 자리가 더 손해다.",
      ],
      composite: [
        "8. **합성컷(사진 여러 장을 이어 붙인 것)이라는 이유로 떨어뜨리지 않는다**(2026-10-02 폐지).",
        "   고르면 캡션에 누가 나오는지 적는다. 같은 컷 중복 금지는 그대로다 - 다른 자리에 이미 쓴 조합이면 다음 후보.",
      ],
    };
  }
  return {
    group: [
      "5. **단독 인물 자리인데 여러 명이 나온 단체·그룹 사진이면 제외한다** - '~의 모습', '~만' 같은",
      "   표현으로 그 자리가 한 사람만 보여줘야 하는 자리인데, 후보에 그 사람이 다른 여러 사람과",
      "   나란히 나와 있고 그 사람만 알아보기 어려우면 떨어뜨린다. 그 사람이 화면 중심에 크게 혼자",
      "   나온 사진(다른 사람이 배경에 살짝 스쳐도 무방)만 합격이다. 설명 자체가 '둘이 함께', '멤버들과'",
      "   처럼 여러 인물을 요구하면 이 규칙은 적용하지 않는다.",
    ],
    composite: [
      "8. **나란히 붙인 합성컷을 피한다**(2026-09-24 사용자 지적, images.md §8-8). 사진 두세 장을",
      "   좌우로 이어 붙인 이미지는 **단독 사진이 하나라도 있으면 고르지 않는다.** 썸네일에서 전부",
      "   작게 보이고, 같은 조합이 다른 자리에도 들어와 중복이 된다.",
      "   실측 반려: \"방영 정보\" 자리에 배우·감독·배우를 이어 붙인 3분할 이미지가 들어갔다.",
      "   단독 사진이 하나도 없을 때만 합성컷을 쓰고, 그때는 캡션에 누가 있는지 적는다.",
    ],
  };
}

/** 판정자가 캡션을 쓰지 않을 때의 마무리(2026-12-16). 캡션은 채택 뒤 `captionFromImage.ts`가 그 사진을 보고 따로 쓴다. */
function skipCaptionSection(): string[] {
  return [
    "## 정직성 점검",
    "캡션은 네가 쓰지 않는다 - 채택된 사진을 보고 다른 단계가 쓴다. 다만 **사진을 있는 그대로 소개했을 때**",
    "위 문단과 어긋난다면(다른 행사·다른 인물·다른 작품) 그 사진은 이 자리에 맞지 않는 것이다 - `picked: null`로 비운다.",
    "  - **단, `[공식 스틸]`은 예외다**(위 2-0). 문단과 다른 장면이어도 작품 비주얼을 보여주는 것이 목적이다.",
    "",
    '마지막 줄에 JSON 한 줄만 답한다: {"picked": 2, "reason": "한 문장"}',
    '맞는 것이 하나도 없으면 {"picked": null, "reason": "왜 전부 안 되는지 한 문장"}.',
  ];
}

export async function defaultChooseImage(input: ChooseImageInput): Promise<ChooseImageResult> {
  const prompt = [
    ...imageMakerSpecLines(input.spec === undefined ? undefined : input.spec),
    "블로그 원고의 이미지 자리 하나에 넣을 후보 사진을 내려받았다. Read 도구로 **후보를 전부 열어 보고**",
    "그 자리에 가장 맞는 것 하나를 고른다. 맞는 것이 하나도 없으면 고르지 않는다.",
    "",
    `원고 주제: ${input.keyword}`,
    `이 자리에 필요한 것: ${input.markerDescription}`,
    ...(input.caution ? [`주의: ${input.caution}`] : []),
    ...(input.broadcastCapture
      ? [
          "**이 자리는 방송 화면 캡처를 원한다**(사용자 요청 또는 예능 사연 자리). 아래 기준 2-0·2-0-1(공식 스틸",
          "우선·강제)과 7(자막·번인 뒤로 밀기)을 **적용하지 않는다.** 그 회차 방송 화면이면 자막이 박혀 있어도",
          "정답이다 - 자막이 곧 내용이다. 공식 포스터·스틸은 이 자리의 답이 아니다.",
        ]
      : []),
    "이 자리가 속한 문단(이 문단이 **무엇에 관한 것인지** 보여주면 된다 - 내용을 다 담을 필요는 없다):",
    `"""${input.context.slice(0, 600)}"""`,
    "",
    "## 후보",
    ...input.candidates.map(
      (c) =>
        `${c.number}. ${c.filePath}${c.official ? "  **[공식 스틸]**" : ""}\n` +
        `   수집기 설명(추측 - 틀릴 수 있다): ${c.alt}\n   출처: ${c.sourcePage}`
    ),
    "",
    "## 고르는 기준",
    "1. **그 자리가 요구한 것**(위 '이 자리에 필요한 것')을 보여주는가? 이것이 유일한 판정 기준이다.",
    "   수집기 설명은 파일을 열어보지 않고 쓴 추측이라 **틀릴 수 있다** - 추측과 다르다는 이유로",
    "   떨어뜨리지 않는다. (실측 오판: 마커는 '공식 프로필 사진'만 요구했는데 수집기가 '선글라스 쓰고",
    "   거리에서'라고 잘못 적었고, 실내 사진이라는 이유로 진짜 인물 사진을 버렸다.)",
    "2. **같은 주제면 합격이다.** 문단이 사진보다 더 세부적인 것(결말 해석, 타임테이블, 수치)을",
    "   말하더라도 그 이유로 떨어뜨리지 않는다. 제외는 **다른 주제·다른 행사·다른 인물·다른 작품**일 때다.",
    "2-1. **다만 '없으니까 대신 이거'는 안 된다**(2026-09-21 사용자 반려). 마커가 특정 맥락을",
    "   지목했는데(예: '포틀랜드 트레일블레이저스 관련') 후보에 그 맥락이 하나도 없으면, 같은",
    "   인물이 나온 **다른 행사** 사진으로 채우지 말고 `picked: null`로 비운다. 실측 반려: 마커는",
    "   포틀랜드인데 아시안게임 시상식 사진을 넣고 캡션까지 사진에 맞춰 바꿔, 본문은 포틀랜드를",
    "   말하는데 그림은 시상식이 됐다. **빈 자리가 어긋난 사진보다 낫다.**",
    "2-0. **작품 공식 스틸은 문단이 조금 안 맞아도 받는다**(2026-09-24 사용자 결정).",
    "   후보에 `[공식 스틸]`이라고 표시된 것은 **그 작품이 배포한 스틸**이다. 영화·드라마·OTT·",
    "   시리즈·방송 원고에서는 이런 스틸을 **문단과 정확히 일치하지 않아도 채택한다.**",
    "   예: '감독이 유작을 남긴 사연' 문단이나 '예고편에 담긴 설렘' 문단에 작품 스틸이 붙어도 된다.",
    "   독자가 이 글에서 보고 싶은 것은 그 작품의 비주얼이고, 공식 스틸은 어느 문단에 붙어도 그",
    "   작품을 보여준다. 아래 2-1(다른 것으로 때우기 금지)은 **공식 스틸에 적용하지 않는다.**",
    "   단, **다른 작품의 스틸이면 여전히 제외한다** - 느슨해지는 것은 '어느 문단이냐'뿐이다.",
    "2-0-1. **`[공식 스틸]`이 하나라도 있으면 그것을 고른다**(2026-09-24 사용자 결정 - 강제).",
    "   마커 문구에 더 잘 맞는 기사 사진·예고편 썸네일이 있어도 **공식 스틸이 이긴다.**",
    "   실측 반려: 마커가 \"메인 예고편 명대사 장면\"이라 유튜브 예고편 썸네일(1280x720, 로고 번인)을",
    "   골랐는데, 후보에 3000x2000 공식 스틸이 함께 있었다. 독자가 보려는 것은 작품 비주얼이다.",
    "   공식 스틸이 여럿이면 **이미 다른 자리에 쓰지 않은 것** 중에서 문단에 가장 가까운 것을 고른다.",
    "2-1-예외. **제품은 착용샷이 없으면 제품 컷으로 받는다**(2026-09-21 사용자 결정). 마커가",
    "   \"A가 B 브랜드 옷을 입은 사진\"을 요구하는데 그런 착용샷이 없고 **B 제품 자체를 보여주는",
    "   사진**이 있으면 그것을 고른다. 이건 위 2-1이 막는 '다른 것으로 때우기'가 아니다 - 마커가",
    "   지목한 **그 물건이 맞기** 때문이다(다른 행사 사진으로 바꾸는 것과 다르다). 독자가 보려는",
    "   것도 '그 옷이 어떻게 생겼나'다. 단, **다른 브랜드 제품이면 제외한다**(실측: 에르에르를",
    "   찾는데 halfclub·모즈핏 제품이 후보로 왔다).",
    "2-2. **얼굴로 인물을 특정하려 하지 마라.** 너는 한국 선수·배우의 얼굴을 신뢰성 있게 구분하지",
    "   못한다(실측: '이현중이 덩크하는 장면'이라 적고 고른 사진이 다른 선수였다). 그 인물인지는",
    "   **출처 페이지로 판단한다** - 그 인물을 다루는 기사·공식 페이지에 실린 사진이면 맞다고 보고,",
    "   출처가 그 인물과 무관하거나 알 수 없으면 '맞다'고 단정하지 말고 근거에 그렇게 적는다.",
    "3. 한국 이야기인데 외국 간판·차량·지폐 등 다른 나라 맥락이 드러나면 제외.",
    "4. 워터마크, 다른 사이트 로고, 검색 결과 화면, 깨진 이미지, 광고가 섞였으면 제외.",
    ...groupShotRules(groupShotsAllowed()).group,
    "6. 둘 이상이 맞으면 **문단을 더 구체적으로 보여주는 쪽**을, 그래도 비슷하면 큰 쪽을 고른다.",
    "",
    "7. **번인·저화질을 뒤로 민다**(2026-09-24). 매체 로고·자막·워터마크가 찍힌 재가공 이미지와",
    "   같은 장면의 깨끗한 원본이 함께 있으면 **깨끗하고 큰 쪽**을 고른다. 작품 스틸은 공식 배포본이",
    "   보통 1500px 이상이라, 700px짜리 기사 캡처가 유일한 후보가 아니라면 그것을 고르지 않는다.",
    ...groupShotRules(groupShotsAllowed()).composite,
    "",
    ...(input.skipCaption ? skipCaptionSection() : [
    "## 캡션 다시 쓰기 (2026-09-24 사용자 지적, 형식은 2026-10-12 사용자 결정)",
    "고른 사진을 **실제로 보고** 캡션을 쓴다. 마커 설명은 *무엇을 찾아야 했는지*일 뿐이고, 실제로",
    "무엇이 왔는지와 다를 수 있다. 실측 사고: \"예고편 명대사 장면\"이라 적힌 자리에 예고편 썸네일이",
    "왔는데 캡션은 그대로 나갔다 - 독자에게는 거짓말이다.",
    "",
    "- **형식: 간단한 이미지 소개 + 출처. 두 요소뿐이다**(2026-10-12 사용자 결정). 사진 속 상황",
    "  묘사(시선·포즈·동작·표정·옷차림)를 쓰지 않는다. 무엇·누구·어떤 자리(포스터/스틸/제작발표회/",
    "  행사)인지 소개하면 끝이다.",
    "  (X) '신인감독 김연경2' 공식 포스터 - 정면이 아닌 옆으로 시선을 돌린 김연경 감독의 모습. 사진=키노라이츠",
    "  (O) '신인감독 김연경2' 공식 포스터. 사진=키노라이츠",
    "  (X) '신인감독 김연경2' 제작발표회에서 손동작을 취하며 포즈를 취한 김연경 감독. 사진=스타뉴스",
    "  (O) '신인감독 김연경2' 제작발표회의 김연경 감독. 사진=스타뉴스",
    "- **사진에 보이는 것만** 쓴다. 인물·작품·장면을 사진으로 확인할 수 없으면 캡션에 넣지 않는다.",
    ...(input.captionLanguage === "en"
      ? [
          "- **캡션은 영어로 쓴다** - 이 원고는 영어 블로그 발행본이고 독자는 한국어를 모른다.",
          '  출처 표기도 영어로 붙인다: "Photo: Kyunghyang Shinmun", "Source: Yonhap News"처럼 매체명을 로마자로.',
        ]
      : ['- 출처가 분명하면 끝에 출처를 붙인다("사진=ENA", "출처: 뉴시스").']),
    "- **캡션을 정직하게 썼더니 위 문단과 어긋난다면, 그 사진은 이 자리에 맞지 않는 것이다**",
    "  - `picked: null`로 비운다. 캡션을 맞추려고 문단에 없는 말을 지어내지 않는다.",
    "  - **단, `[공식 스틸]`은 예외다**(위 2-0). 비우지 말고 소개+출처로 쓴다",
    "    (예: \"'연애박사' 공식 스틸. 사진=ENA\"). 문단과 다른",
    "    장면이어도 괜찮다 - 작품 비주얼을 보여주는 것이 이 자리의 목적이다.",
    "",
    '마지막 줄에 JSON 한 줄만 답한다: {"picked": 2, "caption": "이미지 소개 + 출처 한 줄", "reason": "한 문장"}',
    '맞는 것이 하나도 없으면 {"picked": null, "reason": "왜 전부 안 되는지 한 문장"}.',
    ]),
  ].join("\n");

  const result = await runHeadlessClaude({
    prompt,
    allowedTools: ["Read"],
    permissionMode: "acceptEdits",
    timeoutMs: 180_000,
  });

  // 검증 자체가 실패하면 1순위를 그대로 쓴다 - 판정을 못 했다고 빈 자리로 두는 건 과하다.
  if (!result.ok) return { picked: input.candidates[0]?.number ?? null, reason: `검증 건너뜀(${result.error})` };

  const parsed = extractTrailingJson(result.output) as { picked?: unknown; reason?: unknown } | null;
  const reason = typeof parsed?.reason === "string" ? parsed.reason : "";
  if (!parsed || !("picked" in parsed)) {
    return { picked: input.candidates[0]?.number ?? null, reason: "검증 결과를 읽지 못해 1순위를 씁니다" };
  }
  if (parsed.picked === null) return { picked: null, reason };
  const picked = typeof parsed.picked === "number" ? parsed.picked : Number.NaN;
  // 사진을 보고 다시 쓴 캡션. 빈 문자열이면 없는 것으로 보고 호출부가 마커 설명을 쓴다.
  const rewritten = typeof (parsed as { caption?: unknown }).caption === "string"
    ? (parsed as { caption: string }).caption.trim()
    : "";
  const caption = rewritten ? { caption: rewritten } : {};
  return Number.isInteger(picked) && input.candidates.some((c) => c.number === picked)
    ? { picked, reason, ...caption }
    : { picked: input.candidates[0]?.number ?? null, reason: "고른 번호가 후보에 없어 1순위를 씁니다" };
}

type CodexSlotResult = {
  index: number;
  imageUrl: string;
  sourcePage: string;
  alt: string;
  caption: string;
  license: string;
  reusePermission: string;
  rationale: string;
  skipped: boolean;
  skipReason: string;
  /** 대체 후보(2026-09-18). 비전 검증이 1순위와 함께 열어 보고 그중 하나를 고른다. */
  alternates: { imageUrl: string; sourcePage: string; license: string }[];
};

function parseCodexSlots(data: unknown): CodexSlotResult[] {
  if (!data || typeof data !== "object") return [];
  const slots = (data as { slots?: unknown }).slots;
  if (!Array.isArray(slots)) return [];
  return slots.filter((slot): slot is CodexSlotResult => !!slot && typeof slot === "object" && "index" in slot);
}

/**
 * 웹 검색 자리를 Codex로 채워 `dir`에 파일과 사이드카(web-images.json)를 쓴다.
 * 이미지가 하나도 안 나와도 예외를 던지지 않는다 - 빈 자리로 남기고 사유를 돌려준다.
 */
export async function collectWebImages(
  input: { keyword: string; dir: string; slots: WebImageSlot[] },
  options: CollectWebImagesOptions = {}
): Promise<CollectWebImagesResult> {
  const runCodex = options.runCodex ?? runClaudeWebSearch;
  const fetchImage = options.fetchImage ?? defaultFetchImage;
  const chooseImage = options.chooseImage ?? defaultChooseImage;
  const verify = options.verify ?? true;
  const failures: string[] = [];
  // 키노라이츠 포스터 대조(2026-12-23). 외부 HTTP를 끈 호출(searchKinolights: false)에서는 기본으로 꺼진다.
  const kinolightsPosterPage =
    options.kinolightsPosterPage !== undefined
      ? options.kinolightsPosterPage
      : options.searchKinolights === false
        ? false
        : defaultFetchPage;
  const kinolightsPosterCache: KinolightsPosterCache = new Map();

  // koreaplain 트랙은 쓸 수 없는 출처의 후보를 버린다(koreaplainImageSources.ts). 2026-11-25부터 기본(`open`)은 **언론사만**
  // 버리고(엔터와 같은 웹 검색), `KOREAPLAIN_IMAGE_SOURCES=whitelist`면 2026-11-10의 공공·공식 화이트리스트 밖을 전부 버린다.
  // 다른 트랙은 이 값이 false라 아래 분기가 한 줄도 실행되지 않는다 - 엔터·사회·인물은 지금 그대로 언론사 사진을 쓴다.
  const enforceSources = usesKoreaplainImagePolicy(options.category);
  const sourceMode = koreaplainSourceMode();
  // 같은 사진이 검색 후보와 에이전트 선택에 둘 다 있을 수 있어 URL로 센다(두 번 세지 않는다).
  const droppedUrls = new Set<string>();
  const dropDisallowed = <T>(items: T[], toCandidate: (item: T) => { imageUrl: string; sourcePage?: string | null }): T[] => {
    if (!enforceSources) return items;
    return items.filter((item) => {
      const candidate = toCandidate(item);
      if (isUsableKoreaplainCandidate(candidate, sourceMode)) return true;
      droppedUrls.add(candidate.imageUrl);
      return false;
    });
  };
  /** 버린 건수를 수집 기록에 **한 줄로** 남긴다 - 사람이 왜 자리가 비었는지 알아야 한다. */
  const noteDroppedCandidates = (): void => {
    if (droppedUrls.size === 0) return;
    failures.push(describeDroppedCandidates(droppedUrls.size, sourceMode));
    droppedUrls.clear();
  };

  if (input.slots.length === 0) return { found: [], failures, unfilled: [] };

  // 자리마다 검색창에 친 결과를 후보로 먼저 모은다. 실패하면 빈 배열 - 에이전트가 직접 찾는다.
  const searchImages = options.searchImages === undefined ? createSearchImagesMerged(options.jobId) : options.searchImages;
  // 최신순 보조 검색은 기본으로 끈다(2026-12-24) - 네이버 검색 API가 2027-01-25부터 최신순(sort=date)을
  // 주지 않는다. 정확도순으로 바꾸면 위 searchImages와 같은 결과를 한 번 더 받을 뿐이다. 주입(테스트)만 남긴다.
  const searchRecent = options.searchRecentImages === undefined ? false : options.searchRecentImages;
  // 검색창에서 미리 받아둔 후보(자리별). 에이전트가 고른 URL이 전부 막히면 여기서 건진다.
  const prefetched = new Map<number, ImageCandidate[]>();

  // 작품 공식 스틸을 **먼저** 한 번 가져와 모든 자리가 함께 쓴다(2026-09-24 사용자 지시).
  //
  // 왜 검색이 아니라 직접 여는가: 이미지 색인은 키노라이츠 작품 페이지의 OG 공유 이미지
  // (1200x630)까지만 긁어 둔다. 미디어 섹션 안의 개별 스틸은 색인에 없어서 검색어에
  // `키노라이츠`를 붙여도 안 나온다. 페이지를 열면 3000x2000 원본이 그대로 있다.
  //
  // 자리마다 부르지 않는다 - 작품은 하나고 스틸 목록도 하나다. 한 번만 받아 공유한다.
  const kinolights = options.searchKinolights === undefined ? searchKinolightsStills : options.searchKinolights;
  let officialStills: ImageCandidate[] = [];

  // 인물 글은 **자리마다 작품이 다르다**(2026-11-19). job 키워드는 인물 이름이라 작품 검증이 성립하지 않는다 -
  // 문가영·한효주·신민아 0장, 수지는 동명 작품 「수지」의 다른 배우 스틸이 '안나' 공식 스틸로 나갔다.
  // 그래서 자리의 작품명으로 찾아 그 작품에서 이 배우의 단독컷을 고른다(kinolightsPersonStills.ts).
  // 작품명이 없는 자리만 아래 job 단위 호출(옛 동작)을 그대로 쓴다.
  const personStills = new Map<number, ImageCandidate[]>();
  const collectPerson = options.collectPersonStills === undefined ? collectPersonWorkStills : options.collectPersonStills;
  const personPath = !!kinolights && !!collectPerson && options.category === "person";
  let jobLevelSlots: ReadonlySet<number> | null = null; // null = 모든 자리(인물 경로 아님)
  if (personPath && collectPerson) {
    const person = await collectPerson({
      keyword: input.keyword,
      slots: input.slots,
      researchText: options.researchText ?? null,
      jobId: options.jobId,
    }).catch(() => null);
    if (person) {
      failures.push(...person.failures);
      for (const [index, stills] of person.bySlot) {
        personStills.set(
          index,
          stills.map((still) => ({
            title: `${input.keyword} 공식 스틸컷(작품 단독컷)`,
            link: still.imageUrl,
            thumbnail: still.imageUrl,
            width: null,
            height: null,
            sourcePage: still.sourcePage,
          }))
        );
      }
      jobLevelSlots = new Set(person.titleless);
    }
  }

  // job 단위 호출은 인물 경로에서 **작품명 없는 자리가 있을 때만** 쓴다(Serper를 아낀다). 인물 이름과 같은
  // 제목의 작품은 인정하지 않는다.
  const needJobLevel = !!kinolights && ARTWORK_CATEGORIES.has(options.category ?? "") && (jobLevelSlots === null || jobLevelSlots.size > 0);
  if (kinolights && needJobLevel) {
    const stills = await kinolights(input.keyword, {
      jobId: options.jobId,
      // 기획이 이미 작품명을 알고 있으면 추측하지 않는다(2026-11-25).
      ...(options.plannedWorkTitles?.length ? { plannedWorkTitles: options.plannedWorkTitles } : {}),
      ...(options.category === "person" ? { excludeWorkTitles: [personNameOf(input.keyword)] } : {}),
    }).catch(() => []);
    officialStills = stills.map((still) => ({
      title: `${input.keyword} 공식 스틸컷`,
      link: still.imageUrl,
      thumbnail: still.imageUrl,
      // 크기는 내려받은 뒤 잰다 - 키노라이츠는 원본만 주고 크기를 알려주지 않는다.
      width: null,
      height: null,
      sourcePage: still.sourcePage,
    }));
    if (officialStills.length > 0) {
      failures.push(`ℹ️ 키노라이츠 공식 스틸 ${officialStills.length}장을 후보에 넣었습니다.`);
    }
  }

  // 공식 스틸을 못 찾았을 때의 폴백: 유튜브 공식 영상의 자동 생성 프레임(2026-10-01).
  //
  // **스틸이 있으면 쓰지 않는다.** 스틸은 3000x2000 원본이고 프레임은 1280x720이다 - 더 나은
  // 것이 손에 있는데 굳이 섞으면 §8-7의 "공식 스틸이 있으면 공식 스틸을 고른다"와 부딪힌다.
  let trailerFrames: ImageCandidate[] = [];
  if (ARTWORK_CATEGORIES.has(options.category ?? "") && officialStills.length === 0 && personStills.size === 0 && options.researchText) {
    const videoIds = extractYoutubeVideoIds(options.researchText);
    if (videoIds.length > 0) {
      const fetchFrames = options.fetchTrailerFrames ?? fetchTrailerFrameCandidates;
      trailerFrames = await fetchFrames(videoIds).catch(() => []);
      failures.push(
        trailerFrames.length > 0
          ? `ℹ️ 유튜브 공식 영상 자동 프레임 ${trailerFrames.length}장을 후보에 넣었습니다(영상 ${videoIds.length}편).`
          : `ℹ️ 리서치의 유튜브 링크 ${videoIds.length}편에서 쓸 수 있는 자동 프레임을 찾지 못했습니다.`
      );
    }
  }

  if (searchImages) {
    await Promise.all(
      input.slots.map(async (slot) => {
        const query = (slot.query ?? slot.description).replace(/\s*—\s*웹\s*검색\s*$/, "").trim();

        // 원고 검색어 + **카테고리 서치풀 질의**를 함께 돌린다(2026-09-24).
        // 원고 검색어만 쓰면 일반 색인에서 기사 사진·재가공 썸네일이 올라온다 - 실측에서
        // `추영우 김소현 연애박사`는 700px 기사 사진을, `연애박사 키노라이츠`는 2747x1920
        // 공식 스틸을 줬다. 순서는 유지한다(원고 검색어가 먼저, 서치풀이 뒤).
        const planned = options.planQueries?.[slot.index];
        const queries =
          planned && planned.length > 0
            ? planned
            : expandQueriesForPools(query, input.keyword, options.category ?? null, options.briefType ?? null);
        const results = await Promise.all(queries.map((q) => searchImages(q).catch(() => [])));

        // 당일·최근 자리는 최신순 결과를 **맨 앞에** 둔다(2026-10-02). 관련도순만 쓰면 몇 년 전
        // 대표 사진이 위를 차지한다 - 구형 당일 원고에 3년 전 취임식 사진이 붙는다.
        const recency = options.planRecency?.[slot.index];
        if (searchRecent && (recency === "today" || recency === "recent") && queries[0]) {
          const recent = await searchRecent(queries[0]).catch(() => []);
          if (recent.length > 0) results.unshift(recent);
        }

        // 질의별 결과를 **번갈아** 섞는다(2026-09-24). 이어 붙이면 원고 검색어 결과가 앞을 다
        // 차지해, 후보를 4장만 내려받는 지금 구조에서는 서치풀 결과가 에이전트에게 보이지도
        // 않는다(실측: 후보가 20 -> 127건으로 늘었는데 상위 4건은 그대로 기사 사진이었다).
        // 번갈아 넣으면 원고 검색어의 자리 특정성과 서치풀의 공식 스틸을 둘 다 위로 올린다.
        const seen = new Set<string>();
        const list: ImageCandidate[] = [];
        const longest = Math.max(0, ...results.map((r) => r.length));
        for (let rank = 0; rank < longest; rank += 1) {
          for (const result of results) {
            const candidate = result[rank];
            if (!candidate || seen.has(candidate.link)) continue;
            seen.add(candidate.link);
            list.push(candidate);
          }
        }

        // 원고가 준 검색어는 "2022년 인스타그램 셀카 사진"처럼 시점·형식까지 박아 넣는 경우가
        // 많아 후보가 0건으로 끝난다(2026-09-21 실측). 그러면 고유명사만 남겨 한 번 더 찾는다 -
        // §8-1-1로 작성 규칙은 고쳤지만 그 전에 쓰인 원고는 검색어가 이미 굳어 있다.
        // 작품·연예는 어차피 긴 변 900px 미만을 거부한다. **고르기 전에** 걸러야 내려받기
        // 자리(자리당 4장)를 작은 사진에 낭비하지 않는다(2026-09-24). 크기를 모르는 후보는
        // 남긴다 - 검색 API가 크기를 안 주는 경우가 있고, 내려받은 뒤 다시 검사한다.
        const isArtwork = ARTWORK_CATEGORIES.has(options.category ?? "");
        const atLeast = (min: number) =>
          list.filter((c) => {
            const longSide = Math.max(c.width ?? 0, c.height ?? 0);
            return longSide === 0 || longSide >= min;
          });
        // 큰 것을 먼저 노리되, 없으면 낮춰서라도 후보를 만든다(빈 자리가 더 나쁘다).
        const preferred = isArtwork ? atLeast(ARTWORK_MIN_WIDTH) : list;
        const quality = preferred.length > 0 ? preferred : isArtwork ? atLeast(ARTWORK_FALLBACK_MIN_WIDTH) : list;

        // 공식 스틸을 **맨 앞에** 둔다 - 이게 이 카테고리의 1순위 서치풀이다(§8-7).
        // 단 방송 화면 캡처를 원하는 자리는 빼 둔다(2026-10-02) - 공식 스틸이 끼면 "공식 스틸이 이긴다"
        // 규칙과 무관하게도 판정자가 그쪽으로 끌린다(이혼숙려캠프 1번 자리가 그렇게 포스터와 같은 스틸이 됐다).
        // 인물 글: 작품명이 있는 자리는 그 작품의 단독컷만, 없는 자리는 job 단위 스틸(있다면)을 쓴다.
        const ownStills = jobLevelSlots === null ? officialStills : (personStills.get(slot.index) ?? (jobLevelSlots.has(slot.index) ? officialStills : []));
        const slotStills = slot.broadcastCapture ? [] : ownStills;
        const slotFrames = slot.broadcastCapture ? [] : trailerFrames;
        const withOfficial = [...slotStills, ...slotFrames, ...quality];
        if (withOfficial.length > 0) {
          prefetched.set(slot.index, withOfficial);
          return;
        }
        if (list.length > 0) {
          prefetched.set(slot.index, [...slotStills, ...list]);
          return;
        }
        if (slotStills.length > 0) {
          prefetched.set(slot.index, slotStills);
          return;
        }
        const broader = broadenQuery(query);
        if (!broader) return;
        const retry = await searchImages(broader);
        if (retry.length > 0) prefetched.set(slot.index, retry);
      })
    );
  }

  // 검색창 후보도 에이전트에게 보여 주기 **전에** 거른다 - 보여 주면 에이전트가 언론사 사진을 1순위로
  // 고르고, 그 뒤 필터가 전부 버려 자리가 비는 데다 대체 후보(alternates)까지 같은 곳에서 오기 쉽다.
  if (enforceSources) {
    for (const [slotIndex, list] of prefetched) {
      prefetched.set(
        slotIndex,
        dropDisallowed(list, (c) => ({ imageUrl: c.link, sourcePage: c.sourcePage }))
      );
    }
  }

  const run = await runCodex({
    prompt: buildPrompt(
      input.keyword,
      input.slots,
      prefetched,
      options.category ?? null,
      options.briefType ?? null,
      undefined,
      options.captionLanguage ?? null
    ),
    outputSchema: OUTPUT_SCHEMA as unknown as Record<string, unknown>,
    search: true,
  });

  // 여기서 끝나더라도 **그때까지 쌓인 기록을 버리지 않는다**(2026-10-01). 전에는 새 배열을 만들어
  // 돌려줘서, 공식 스틸·예고편 프레임을 몇 장 넣었는지 같은 단서가 통째로 사라졌다 - 사람이
  // "왜 비었는지" 보려고 뷰어를 열었을 때 제일 필요한 정보가 그것이다.
  if (!run.ok) {
    failures.push(`웹 검색 에이전트 실행 실패: ${run.error}`);
    noteDroppedCandidates();
    return { found: [], failures, unfilled: allUnfilled(input.slots) };
  }

  const results = parseCodexSlots(run.data);
  if (results.length === 0) {
    failures.push("웹 검색 에이전트가 자리 정보를 돌려주지 않았습니다.");
    noteDroppedCandidates();
    return { found: [], failures, unfilled: allUnfilled(input.slots) };
  }

  const found: WebImageRecord[] = [];

  // 자리마다 후보를 내려받아 **실제로 열어 보고** 고른다. 이 판정이 자리당 최대 3분이라
  // 순차로 돌면 자리 4개짜리 원고에서만 10분 넘게 쓴다(2026-09-21 실측 - 원고 1건 40~50분의
  // 큰 축이었다). 자리끼리는 완전히 독립이고 파일명도 자리 번호로 갈려 충돌하지 않는다.
  // 무제한 병렬이 아니라 상한을 두는 이유는 mapWithConcurrency 주석 참고(429·일시 차단 회피).
  const candidateLog = new Map<number, ImageCandidateRecord[]>();
  const processSlot = async (slot: WebImageSlot): Promise<WebImageRecord | null> => {
    const result = results.find((r) => r.index === slot.index);
    if (!result) {
      failures.push(`[자리 ${slot.index}] 웹 검색 에이전트 응답에 없습니다.`);
      return null;
    }
    if (result.skipped || !result.imageUrl) {
      failures.push(`[자리 ${slot.index}] 찾지 못함: ${result.skipReason || "사유 없음"}`);
      return null;
    }

    // 출처 분류는 내려받기 **전에** 본다 - 쓸 수 없는 자료를 디스크에 남길 이유가 없다.
    // C안: 유료 스톡·ND만 막는다(2026-09-17 사용자 결정). 대체 후보도 같은 기준을 통과한 것만
    // 담으라고 프롬프트에 지시했으므로 자리 단위로 한 번 본다.
    if (REJECTED_PERMISSIONS.has(result.reusePermission)) {
      failures.push(
        `[자리 ${slot.index}] 쓸 수 없는 자료라 건너뜁니다(${result.reusePermission}: ${result.license}) - 유료 스톡이거나 변경 금지(ND)입니다.`
      );
      return null;
    }

    // 1순위 + 대체 후보를 함께 내려받아 **한 번에 비교해 고른다**(2026-09-18 B안).
    // 전에는 1순위 하나만 받아 합·불을 판정했고, 떨어지면 그 자리는 끝이었다.
    // 에이전트가 고른 것 + 대체 후보. 그 뒤에 **미리 받아둔 검색 후보**를 이어 붙인다
    // (2026-09-21 실측): 안은진 원고 자리 6은 에이전트가 후보를 1개만 줬고 그게 핫링크 차단
    // (403)이라 자리가 통째로 비었다. 네이버가 준 직접 이미지 URL 12장이 손에 있었는데 쓰지
    // 않았다. 검색 후보는 색인에서 온 직접 URL이라 대체로 잘 받아진다.
    const agentPicks = [
      { imageUrl: result.imageUrl, sourcePage: result.sourcePage, license: result.license, title: "" },
      ...(result.alternates ?? []).map((alt) => ({ ...alt, title: "" })),
    ];
    const searchFallback = (prefetched.get(slot.index) ?? []).map((candidate) => ({
      imageUrl: candidate.link,
      sourcePage: candidate.sourcePage ?? "",
      // 검색 후보는 출처를 우리가 단정할 수 없다 - 분류는 비워 두고 비전 검증에 맡긴다.
      license: "",
      // 검색 결과 제목(기사·페이지 제목, 키노라이츠는 "<키워드> 공식 스틸컷"). 캡션 작성기가 인물·작품을 확인하는 단서다.
      title: candidate.title ?? "",
    }));
    const seenUrls = new Set(agentPicks.map((c) => c.imageUrl));
    const unfilteredCandidates = [...agentPicks, ...searchFallback.filter((c) => !seenUrls.has(c.imageUrl))];
    // koreaplain: 이미지 주소와 출처 페이지가 둘 다 쓸 수 있는 출처인 후보만 쓴다(open = 언론사 아님, whitelist = 허용 목록). 에이전트가 직접 찾은
    // 후보(웹 검색)는 위 검색창 필터를 거치지 않았으므로 여기서 거른다. 사용자가 주소를 찍어 준 자리
    // (userChosen)도 예외가 아니다 - "어느 경로로도 들어오지 못하게"가 목적이다.
    const allowedCandidates = dropDisallowed(unfilteredCandidates, (c) => c);
    // koreaplain 실제 사진은 톤 보정(크롭·색 보정)을 거친다(2026-11-25, photoGrade.ts). **변경 금지 라이선스(CC BY-ND·공공누리
    // 제3·4유형)는 보정 대신 제외한다** - 고친 사진을 싣는 것 자체가 위반이다. 1순위의 분류(`cc_nd`)와 후보별 라이선스 문구로 본다.
    const ndFilteredCandidates = enforceSources
      ? allowedCandidates.filter(
          (c) => !isNoDerivativesLicense(c.license, c.imageUrl === result.imageUrl ? result.reusePermission : undefined)
        )
      : allowedCandidates;
    if (ndFilteredCandidates.length < allowedCandidates.length) {
      failures.push(
        `[자리 ${slot.index}] ℹ️ 변경 금지(ND) 라이선스 후보 ${allowedCandidates.length - ndFilteredCandidates.length}장을 뺐습니다(톤 보정을 할 수 없는 사진).`
      );
    }
    // 키노라이츠 작품 페이지 옆 목록의 **다른 작품 포스터**를 뺀다(2026-12-23 「사랑이 온다」 사고, kinolightsPosterGuard.ts).
    let rawCandidates = ndFilteredCandidates;
    if (kinolightsPosterPage) {
      const guarded = await dropForeignKinolightsPosters(ndFilteredCandidates, kinolightsPosterPage, kinolightsPosterCache);
      rawCandidates = guarded.kept;
      if (guarded.dropped.length > 0) {
        failures.push(
          `[자리 ${slot.index}] ℹ️ 키노라이츠 작품 페이지(${[...new Set(guarded.dropped.map((d) => d.workKey))].join(", ")})의 대표 포스터가 아닌 포스터 후보 ${guarded.dropped.length}장을 뺐습니다(옆 목록의 다른 작품 포스터).`
        );
      }
    }
    if (rawCandidates.length === 0 && ndFilteredCandidates.length > 0) {
      failures.push(`[자리 ${slot.index}] 후보가 모두 다른 작품 포스터라 비웠습니다.`);
      return null;
    }
    if (enforceSources && rawCandidates.length === 0) {
      // 후보가 전부 허용 밖이었다. 아래의 "후보 N장을 모두 써봤지만" 문구는 내려받기를 시도한 경우의
      // 말이라 여기서는 맞지 않는다 - 이 자리는 호출부가 AI 생성으로 넘긴다.
      failures.push(
        sourceMode === "whitelist"
          ? `[자리 ${slot.index}] 허용 출처의 후보가 없어 비웠습니다(후보 ${unfilteredCandidates.length}장 모두 언론사·상업 사이트 등 허용 밖).`
          : `[자리 ${slot.index}] 쓸 수 있는 후보가 없어 비웠습니다(후보 ${unfilteredCandidates.length}장 모두 언론사 사진이거나 변경 금지 라이선스).`
      );
      return null;
    }

    const readSize = options.readSize ?? readImageSize;
    const stem = `${String(slot.index).padStart(2, "0")}-${keywordSlug(result.alt || slot.description).slice(0, 40).replace(/-+$/, "") || "image"}`;

    type Downloaded = {
      number: number;
      filePath: string;
      buffer: Buffer;
      contentType: string;
      extension: string;
      size: { width: number; height: number } | null;
      imageUrl: string;
      sourcePage: string;
      license: string;
      /** 검색 결과 제목. 없으면 빈 문자열. */
      sourceTitle: string;
    };
    const candidates: Downloaded[] = [];
    // 후보 한 장이 실패한 사유. 자리가 끝내 비었을 때만 보고한다 - 한 장 실패는 정상 과정이다.
    const rejected: string[] = [];

    for (const cand of rawCandidates) {
      if (candidates.length >= MAX_CANDIDATES) break;
      if (!/^https?:\/\//i.test(cand.imageUrl)) {
        rejected.push(`URL 형식이 아님(${cand.imageUrl.slice(0, 60)})`);
        continue;
      }

      // 출처 페이지를 모르면(이미지 검색 후보에서 고른 경우) 이미지 도메인을 출처로 쓴다.
      let sourcePage = cand.sourcePage;
      if (!/^https?:\/\//i.test(sourcePage)) {
        try {
          sourcePage = new URL(cand.imageUrl).origin;
        } catch {
          rejected.push(`URL 형식이 아님(${cand.imageUrl.slice(0, 60)})`);
          continue;
        }
      }

      const downloaded = await fetchImage({ url: cand.imageUrl, referer: sourcePage });
      if (!downloaded.ok || !downloaded.buffer) {
        // URL을 같이 남긴다 - 자동으로 못 받은 이미지는 사람이 브라우저로 직접 저장할 수 있다.
        rejected.push(
          `내려받기 실패: ${downloaded.error ?? "알 수 없는 오류"}\n      이미지: ${cand.imageUrl}\n      출처: ${sourcePage}`
        );
        continue;
      }
      const extension = extensionFor(downloaded.contentType ?? "");
      if (!extension) {
        rejected.push(`이미지가 아님(content-type: ${downloaded.contentType || "없음"})`);
        continue;
      }
      const size = readSize(downloaded.buffer);
      const longSide = size ? Math.max(size.width, size.height) : null;
      // 작품·연예는 공식 스틸이 존재하므로 하한이 조금 높다(2026-09-24). 다만 900은 **선호**이고
      // 거부는 600에서 한다 - 900으로 거부했더니 조연 자리가 통째로 비었다(실측).
      const minLongSide = ARTWORK_CATEGORIES.has(options.category ?? "")
        ? ARTWORK_FALLBACK_MIN_WIDTH
        : HARD_MIN_WIDTH;
      if (longSide !== null && longSide < minLongSide) {
        rejected.push(`너무 작음(${size?.width}×${size?.height}, 긴 변 최소 ${minLongSide}px)`);
        continue;
      }

      const number = candidates.length + 1;
      const filePath = resolve(input.dir, `${stem}-cand${number}.${extension}`);
      await writeFile(filePath, downloaded.buffer);
      candidates.push({
        number,
        filePath,
        buffer: downloaded.buffer,
        contentType: downloaded.contentType ?? `image/${extension}`,
        extension,
        size,
        imageUrl: cand.imageUrl,
        sourcePage,
        license: cand.license || result.license,
        sourceTitle: cand.title ?? "",
      });
    }

    if (candidates.length === 0) {
      // 여기까지 왔다는 건 후보를 **전부** 써보고도 안 됐다는 뜻이다. 사유를 다 남긴다 -
      // 뒤에 사람이 브라우저로 직접 저장할 때 어디서 막혔는지가 단서가 된다.
      const detail = rejected.length ? `\n      - ${rejected.join("\n      - ")}` : "";
      failures.push(
        `[자리 ${slot.index}] 후보 ${rawCandidates.length}장을 모두 써봤지만 쓸 수 있는 것이 없습니다.${detail}`
      );
      return null;
    }

    // 판정자가 볼 후보를 기록한다(2026-10-02 사용자 요청 - "후보를 사용자가 볼 수 있게").
    // 주소만 남긴다 - 파일은 이미 러너에 있지만 저장소에 올리면 원고당 수 MB씩 쌓인다.
    candidateLog.set(
      slot.index,
      candidates.map((c) => ({ number: c.number, url: c.imageUrl, sourcePage: c.sourcePage, ...(c.sourceTitle ? { title: c.sourceTitle } : {}), width: c.size?.width ?? null, height: c.size?.height ?? null }))
    );

    // avif는 검증자(Claude Read)가 열지 못해 "내용을 확인하지 못했다"로 오탈락한다(실측: 너말고 자리 6).
    // 그 형식은 판정 대상에서 빼고, 열 수 있는 후보가 하나도 없으면 1순위를 그대로 쓴다.
    const openable = candidates.filter((c) => c.extension !== "avif");
    let chosen = candidates[0];
    /**
     * 판정자가 쓴 캡션과 그 후보 번호. 발행 캡션의 1순위가 아니다 - 최종 이미지를 보고 쓰는 작성기가 실패했을 때,
     * **판정자가 고른 그 후보가 최종 이미지일 때만** 쓰는 2순위다(2026-12-16). 마커 설명으로는 절대 떨어지지 않는다.
     */
    let judgeCaption = "";
    let judgeCaptionNumber = -1;

    if (verify && openable.length === 0) {
      failures.push(`[자리 ${slot.index}] ⚠️ avif라 비전 검증을 건너뛰고 저장했습니다 - 뷰어에서 한 번 확인하세요.`);
    } else if (verify) {
      const verdict = await chooseImage({
        candidates: openable.map((c) => ({
          number: c.number,
          filePath: c.filePath,
          alt: result.alt || slot.description,
          sourcePage: c.sourcePage,
          // 키노라이츠 미디어 섹션에서 온 것 = 그 작품의 공식 스틸.
          official: /kinolights\.com/i.test(c.sourcePage ?? ""),
        })),
        markerDescription: slot.description,
        context: slot.context,
        caution: slot.caution,
        broadcastCapture: slot.broadcastCapture,
        keyword: input.keyword,
        captionLanguage: options.captionLanguage,
        skipCaption: true,
      });
      if (verdict.picked === null) {
        for (const c of candidates) await rm(c.filePath, { force: true });
        failures.push(
          `[자리 ${slot.index}] 후보 ${openable.length}장 중 쓸 만한 것이 없어 비웠습니다: ${verdict.reason}`
        );
        return null;
      }
      chosen = openable.find((c) => c.number === verdict.picked) ?? openable[0];
      if (verdict.caption) {
        judgeCaption = verdict.caption;
        judgeCaptionNumber = chosen.number;
      }
      if (candidates.length > 1) {
        failures.push(`[자리 ${slot.index}] ℹ️ 후보 ${candidates.length}장 중 ${chosen.number}번 채택: ${verdict.reason}`);
      }
    }

    // 한 원고 안에서 **같은 컷**을 두 번 쓰지 않는다(2026-09-23 사용자 결정, images.md §8-8).
    // URL이 달라도 픽셀이 같으면 중복이다 - 실측(장윤주)에서 매체가 다른 같은 합성컷이 1·2번에
    // 나란히 들어갔고 좌우 순서만 반대였다. 중복이면 **다음 후보로 넘어간다** - 자리를 비우는 것은
    // 마지막 수단이다(빈 자리가 중복보다 나쁘다는 것이 그동안의 실측이다).
    if (options.deduper) {
      const ordered = [chosen, ...candidates.filter((c) => c !== chosen)];
      let accepted: (typeof candidates)[number] | null = null;
      for (const candidate of ordered) {
        const verdict = await options.deduper.claim(
          `자리 ${slot.index}`,
          candidate.buffer,
          candidate.contentType,
          { index: slot.index, filePath: candidate.filePath }
        );
        if (verdict.duplicate && options.userChosen) {
          // 사용자가 고른 것은 그대로 쓴다. 판단은 사람에게 맡기고 기록만 남긴다.
          failures.push(
            `[자리 ${slot.index}] ℹ️ 사용자가 고른 이미지라 그대로 씁니다(같은 컷 검사에서는 ${verdict.against}와 비슷하다고 봤습니다).`
          );
          accepted = candidate;
          break;
        }
        if (!verdict.duplicate) {
          accepted = candidate;
          if (candidate !== chosen) {
            failures.push(`[자리 ${slot.index}] ℹ️ 1순위가 다른 자리와 같은 컷이라 ${candidate.number}번으로 바꿨습니다.`);
          }
          break;
        }
        failures.push(`[자리 ${slot.index}] ⚠️ ${candidate.number}번 후보가 ${verdict.against}와 같은 컷이라 건너뜁니다.`);
      }
      if (!accepted) {
        for (const c of candidates) await rm(c.filePath, { force: true });
        failures.push(`[자리 ${slot.index}] 후보가 전부 다른 자리와 같은 컷이라 비웠습니다.`);
        return null;
      }
      chosen = accepted;
    }

    for (const c of candidates) if (c !== chosen) await rm(c.filePath, { force: true });
    for (const logged of candidateLog.get(slot.index) ?? []) logged.picked = logged.number === chosen.number;

    let { buffer, contentType, extension, size } = chosen;
    const rawExtension = extension;
    const ratio = size ? size.width / size.height : null;
    if (ratio !== null && ratio < MIN_LANDSCAPE_RATIO) {
      failures.push(`[자리 ${slot.index}] ⚠️ 정사각·세로입니다(${size?.width}×${size?.height}) - 디스커버 썸네일 후보에서 빠지지만 저장했습니다.`);
    }
    if (size && size.width < PREFERRED_MIN_WIDTH) {
      failures.push(`[자리 ${slot.index}] ⚠️ 너비 ${size.width}px - 디스커버 큰 썸네일 기준(${PREFERRED_MIN_WIDTH}px) 미달이지만 저장했습니다.`);
    }

    // 1:2보다 긴 세로 이미지는 **왜곡 없이 주요 부분만 잘라낸다**(2026-09-18 사용자 지시).
    // 실측: 국립중앙박물관 웹플라이어가 1080×13861(1:12.8)로 저장됐다 - 본문에 넣으면 스크롤만
    // 내려간다. 비율을 늘려 맞추면 글자가 뭉개지므로 자른다. 고른 뒤에 자른다 - 탈락할 후보를
    // 미리 자르는 건 낭비다.
    const cropTall = options.cropTall === undefined ? cropTallImageWithFocus : options.cropTall;
    if (cropTall && size && ratio !== null && ratio < CROP_TRIGGER_RATIO) {
      const cropped = await cropTall({
        buffer,
        mimeType: contentType,
        width: size.width,
        height: size.height,
        filePath: chosen.filePath,
        alt: result.alt || slot.description,
        context: slot.context,
      });
      if (cropped.ok) {
        failures.push(
          `[자리 ${slot.index}] ⚠️ 너무 길어(${size.width}×${size.height}) 주요 부분만 잘랐습니다 → ${cropped.width}×${cropped.height}.`
        );
        buffer = cropped.buffer;
        contentType = cropped.mimeType;
        extension = extensionFor(cropped.mimeType) ?? extension;
        size = { width: cropped.width, height: cropped.height };
      } else {
        failures.push(`[자리 ${slot.index}] ⚠️ 너무 길지만(${size.width}×${size.height}) 자르지 못해 원본을 씁니다: ${cropped.error}`);
      }
    }

    // 후보 파일명(`-cand1`)을 최종 이름으로 바꾼다. 내보내기 폴더가 이 이름을 그대로 쓴다.
    let fileName = `${stem}.${extension}`;
    const filePath = resolve(input.dir, fileName);
    await writeFile(filePath, buffer);
    if (filePath !== chosen.filePath) await rm(chosen.filePath, { force: true });

    // 발행 캡션은 **최종 채택된 그 이미지(중복 교체·세로 자르기 이후의 바이트)를 보고** 쓴다(2026-12-16 사용자 지시).
    // 마커 설명·문단은 "무엇을 찾을지"에만 쓰이고 여기에는 들어가지 않는다 - 작성기 입력에 아예 없다.
    // 실패하면 마커 설명이 아니라 (같은 후보일 때만) 판정자 캡션 -> 출처만 있는 최소 캡션 -> 빈 캡션 순으로 떨어진다.
    const captionWriter = options.captionWriter ?? writeCaptionFromImage;
    let finalCaption: string | null = null;
    if (extension === "avif") {
      // Claude Read가 avif를 열지 못한다 - 호출하지 않고 바로 폴백한다.
    } else {
      finalCaption = await captionWriter({
        filePath,
        sourcePage: chosen.sourcePage ?? "",
        sourceTitle: chosen.sourceTitle ?? "",
        subject: input.keyword,
        captionLanguage: options.captionLanguage,
      }).catch(() => null);
    }
    if (!finalCaption) {
      if (judgeCaption && judgeCaptionNumber === chosen.number) {
        finalCaption = judgeCaption;
        failures.push(`[자리 ${slot.index}] ℹ️ 사진 기준 캡션 작성에 실패해 판정자가 쓴 캡션을 씁니다.`);
      } else {
        finalCaption = fallbackCaption(chosen.sourcePage ?? "", options.captionLanguage ?? "ko");
        failures.push(
          `[자리 ${slot.index}] ℹ️ 사진 기준 캡션 작성에 실패해 ${finalCaption ? "출처만 있는 최소 캡션" : "빈 캡션"}으로 둡니다 - 뷰어에서 채우세요.`
        );
      }
    }

    // 파이프라인은 러너가 곧 사라지므로 Storage에 올려야 뷰어가 본다. 업로드가 실패하면 채택하지
    // 않는다 - manifest에 URL 없는 항목을 넣으면 뷰어가 "이미지 없음"으로 그릴 뿐이다.
    let storageUrl: string | null = null;
    // 올라간 바이트의 치수(2026-11-08). 최적화가 줄인 뒤의 값이라 후보 치수(`size`)와 다를 수 있다.
    let storedSize: { width: number; height: number } | null = null;
    if (options.upload) {
      const uploaded = await options.upload({ index: slot.index, fileName, buffer, mimeType: contentType });
      if (!uploaded.ok) {
        await rm(filePath, { force: true });
        failures.push(`[자리 ${slot.index}] 업로드 실패: ${uploaded.error}`);
        return null;
      }
      storageUrl = uploaded.url;
      if (uploaded.width && uploaded.height) storedSize = { width: uploaded.width, height: uploaded.height };
      // 업로드가 형식을 바꿨으면(AVIF → WebP) 기록의 이름도 맞춘다(2026-10-08). 안 맞추면 맥 보관함이
      // Storage의 WebP 바이트를 `.avif` 이름으로 저장한다.
      if (uploaded.extension && uploaded.extension !== extension) {
        fileName = `${stem}.${uploaded.extension}`;
      }
    }

    void rawExtension;
    return {
      index: slot.index,
      fileName,
      imageUrl: chosen.imageUrl,
      sourcePage: chosen.sourcePage,
      // alt는 마커가 요구한 것을 기준으로 둔다(2026-09-21). 캡션은 다르다 - 최종 이미지를 보고 쓴 것이다(2026-12-16).
      alt: slot.description,
      caption: finalCaption,
      license: chosen.license || "출처 확인 필요",
      storageUrl,
      storedSize,
    };
  };

  // 등록을 자리 번호 순서로 줄 세운다(2026-09-23). 자리가 3개씩 동시에 도는데, 순서가 없으면
  // 2번이 1번보다 먼저 등록해 서로를 못 본다 - 실측(장윤주)의 중복이 정확히 1·2번이었다.
  options.deduper?.planOrder(input.slots.map((slot) => slot.index));

  // 후보를 못 구해 일찍 빠져나가는 자리가 많다(응답 누락·403·검증 탈락…). 그 자리가 게이트를
  // 안 열면 뒤 자리가 영원히 기다리므로, **어떤 경로로 끝나든** 여기서 연다.
  const processSlotGuarded = async (slot: WebImageSlot) => {
    try {
      return await processSlot(slot);
    } finally {
      options.deduper?.releaseTurn(slot.index);
    }
  };

  const outcomes = await mapWithConcurrency(input.slots, SLOT_CONCURRENCY, processSlotGuarded);
  for (const outcome of outcomes) if (outcome) found.push(outcome);
  noteDroppedCandidates();

  // 못 채운 자리는 실패 지점마다 모으지 않고 **끝에서 한 번에 계산한다.** 실패 경로가 10곳이라
  // (응답 누락/URL 형식/403/크기/비율/검증 탈락/업로드 실패…) 각 지점에 push를 넣으면 언젠가 한
  // 곳을 빠뜨리고, 그 자리만 조용히 빈 채로 나간다. "채워졌다"의 반대가 "못 채웠다"이므로 found를
  // 기준으로 빼는 것이 판정을 한 벌로 유지하는 유일한 방법이다.
  const filledIndexes = new Set(found.map((f) => f.index));
  const unfilled: UnfilledSlot[] = input.slots
    .filter((slot) => !filledIndexes.has(slot.index))
    .map((slot) => ({
      index: slot.index,
      description: slot.description,
      context: slot.context,
      suggestion: results.find((r) => r.index === slot.index)?.skipReason ?? "",
    }));

  if (found.length > 0) {
    // 이번에 찾은 것만 쓰면 지난 실행에서 채운 자리가 사라진다 - 호출부가 빈 자리만 넘길 수 있으므로
    // 기존 사이드카와 index 기준으로 합친다(같은 자리는 이번 결과가 이긴다).
    const previous = await readWebImages(input.dir);
    const merged = [...previous.filter((p) => !found.some((f) => f.index === p.index)), ...found].sort(
      (a, b) => a.index - b.index
    );
    await writeFile(resolve(input.dir, WEB_IMAGES_FILE), `${JSON.stringify({ images: merged }, null, 2)}\n`);
  }

  return { found, failures, unfilled, candidates: Object.fromEntries(candidateLog) };
}
