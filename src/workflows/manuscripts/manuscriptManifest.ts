// 원고 열람 페이지(manuscripts/index.html)가 읽는 인덱스. 날짜 -> 주제(job) 구조를 담아,
// renderManuscriptPage가 이것 하나만 보고 트리를 그릴 수 있게 한다.
//
// job 1건 = topic 1건(jobId로 upsert). 재실행해도 같은 topic 슬롯을 덮어쓴다(중복 생성 방지).
//
// 2026-09-15 Blogspot 단독 운영(BLOGSPOT_ONLY_DESIGN.md §2): 주제 하나에 원고도 하나다.
// DB의 `channels`(jsonb 배열) 컬럼은 **그대로 둔다** - 컬럼을 바꾸면 migration이 필요하고 그건
// 승인 게이트다(CLAUDE.md). 대신 읽기/쓰기 경계에서만 배열 1칸 <-> 단일 객체로 매핑한다.
// 과거에 쌓인 행(channel이 "tistory"였던 것 포함)도 [0]을 집으면 그대로 읽히므로 뷰어에서
// 사라지지 않는다 - 그 행의 channel 필드는 무시한다.
//
// 2026-09-15: 로컬 파일(manuscripts/manifest.json) 대신 Supabase manuscript_manifest_topics
// 테이블에 저장한다. GitHub Actions(job-publish-prepare.yml)는 매번 새로 체크아웃되는 일회용
// 컴퓨터라 로컬 파일이 실행마다 없는 상태로 시작했고, 그 결과 새로 승인된 job만 담긴 "거의 빈"
// 목록으로 페이지를 통째로 다시 배포해 이미 준비돼 있던 다른 원고들이 사라지는 사고가 실제로
// 발생했다(4건, docs/ai-handoff/CURRENT_STATE.md 참고). job_id로 upsert하는 행 단위 저장이라
// 서로 다른 실행 환경(로컬/GitHub Actions)이 동시에 처리해도 서로의 행을 지우지 않는다 - 이 파일이
// 내보내는 함수 시그니처(loadManifest/saveManifest/upsertTopicEntry)는 그대로라 호출부(
// buildManuscriptPageCli.ts/prepareApprovedManuscripts.ts)는 변경이 필요 없다.
//
// 스키마: supabase/migrations/20260915013000_manuscript_manifest_topics.sql.

import { supabase } from "../../services/supabase/client.js";
import type { ArticleJobRow, ManuscriptManifestTopicRow } from "../../types/database.js";
import { DEFAULT_TRACK, parseTrack } from "../../notifications/telegramTracks.js";
import type { Track } from "../../notifications/telegramTracks.js";
import type { GeminiShadow } from "../gemini-person/geminiShadowTypes.js";
import type { WriterTrial } from "../writer-trial/writerTrialTypes.js";

/** 자동 생성된 이미지 1장. index는 본문 [IMAGE: ] 마커 순서(1부터)와 일치한다. */
export type ManuscriptImage = {
  index: number;
  /** [IMAGE: 설명]의 설명. 뷰어에서 캡션으로도 쓴다. */
  description: string;
  /** [IMAGE PROMPT: ...]. 생성에 실제로 쓴 프롬프트. */
  prompt: string | null;
  /** Supabase Storage 공개 URL. 생성/업로드에 실패하면 null(원고 자체는 그대로 진행한다). */
  url: string | null;
  /** "openai" | "gemini". A/B 비교 모드에서는 같은 index가 provider만 다르게 2장 들어온다. */
  provider: string | null;
  /** 로컬 미러 파일명(npm run sync:images가 이 이름으로 내려받는다). */
  fileName: string;
  /** 생성 실패 사유(있으면). 뷰어가 "이미지 없음" 자리에 보여준다. */
  error?: string | null;
  /**
   * 웹에서 찾아온 이미지일 때의 출처(2026-09-18). 생성 이미지에는 없다.
   * 발행 시 출처 표기가 필요하고, 보관함의 image-metadata.md도 이 값을 쓴다.
   */
  sourcePage?: string | null;
  /** 재사용 근거(예: "공공누리 제1유형", "삼성전자 공식 홈페이지"). */
  license?: string | null;
  /**
   * 실제로 올라간 파일의 픽셀 치수(2026-11-08). 발행 HTML의 `<img width height>`에 쓴다 - 치수가 있어야
   * 브라우저가 이미지를 받기 전에 자리를 잡아 레이아웃 시프트(CLS)가 안 난다. **모르면 비워 둔다**:
   * 틀린 치수는 없는 것보다 나쁘다. 최적화·크롭을 거친 **최종 바이트** 기준이다.
   */
  width?: number | null;
  height?: number | null;
  /**
   * 독자에게 보일 이미지 아래 짧은 설명(2026-11-21, scenepick). Codex가 납품하는 `meta.images[].caption`
   * (예: "AI 생성 이미지입니다.")이다. description은 alt·뷰어 캡션으로 이미 쓰이므로 따로 둔다 - 뷰어가 그림 아래 한 줄로 보여준다.
   * 다른 트랙 이미지에는 없다.
   */
  caption?: string | null;
};

/** 원고의 근거 자료 1건(2026-11-21, scenepick). 사용자 사실 확인용이다 - **본문(body)에 넣지 않는다**(복사 대상이 아니다). */
export type ManuscriptSource = {
  title: string;
  url: string;
  publishedAt?: string | null;
  checkedAt?: string | null;
};

export type ManuscriptEntry = {
  title: string;
  searchDescription: string | null;
  slug: string | null;
  /** 로컬 보관함 폴더로 쓸 짧은 한글 키워드(2026-09-18). 없으면 키워드로 폴백한다. */
  shortName?: string | null;
  tags: string[];
  body: string;
  /**
   * body에 등장하는 [IMAGE: 설명] 마커와 같은 순서로 짝을 맞추는 이미지 제작 프롬프트
   * (job.metadata.imagePrompts, parseDraftFile.ts가 본문에서 빼내 둔 것). parseManuscriptBlocks가
   * 렌더링 시 이 배열과 본문의 마커 개수를 대조한다 - 개수가 안 맞으면 프롬프트 없이 보여준다.
   * images가 채워지면 그쪽이 우선이고, 이 배열은 과거 행 폴백으로 남는다.
   */
  imagePrompts: string[];
  /** 자동 생성된 이미지. 아직 생성 전이거나 과거 행이면 빈 배열. */
  images: ManuscriptImage[];
  /**
   * 이미지 수집 기록(2026-10-01). **왜 그 자리가 비었는지**를 사람이 보게 하려고 싣는다.
   *
   * 그 전까지 이 문장들은 `console.warn`으로만 나갔다 - GitHub Actions 로그를 열어 보지 않는 한
   * 아무도 못 봤고, 뷰어는 "채울 자리"만 보여줄 뿐 이유를 말하지 않았다. 사용자가 규칙을 고쳐
   * 가며 품질을 올리려면 **무엇이 왜 실패했는지**가 눈에 보여야 한다.
   *
   * `[자리 N] …`으로 시작하는 줄은 그 자리의 기록이고, 나머지는 원고 전체에 대한 기록이다.
   */
  imageNotes?: string[];
  /**
   * 자리별로 판정자가 실제로 열어 본 후보(2026-10-02 사용자 요청). 뷰어가 "후보 보기"로 띄우고,
   * 사용자가 이미지 수정에서 `1번 후보3`처럼 고르면 그 주소를 그대로 쓴다. 키는 자리 번호 문자열.
   */
  imageCandidates?: Record<string, ImageCandidateRecord[]>;
  /** PIPELINE_ROOT 기준 상대 경로(표시용). 본문 자체는 body에 인라인으로 들어 있다. */
  filePath: string;
  /**
   * 네이버 블로그용 배리에이션(2026-09-18 사용자 요청). 텍스트만 다르고 **이미지는 위 images를
   * 그대로 공유한다** - 그래서 body의 [IMAGE: ] 마커 개수·순서가 위 body와 반드시 같다
   * (generateNaverVariant가 검증하고, 다르면 배리에이션을 버린다).
   * 생성 전이거나 실패했으면 null - 뷰어는 그때 네이버 복사 버튼을 숨긴다.
   */
  naver?: { title: string; body: string; tags: string[] } | null;
  /**
   * 원고 출처 표기(2026-09-21). "instagram"이면 뷰어가 별도 배지를 보여준다 - 사용자가 직접
   * 인스타그램에서 고른 소재라는 걸 한눈에 구분하기 위해서다(일반 키워드 발굴과 다른 신뢰도/맥락).
   */
  sourceTag?: "instagram" | null;
  /** sourceTag가 있을 때만 의미 있다. 배지 클릭/표시에 쓸 원본 링크. */
  sourceUrl?: string | null;
  /**
   * 이 원고가 속한 트랙(2026-10-08 사회 트랙 분리). 뷰어가 페이지를 가르는 기준이다. 전용 컬럼 대신 이미
   * jsonb인 channels[0]에 싣는다 - 컬럼을 늘리면 migration(승인 게이트)이 필요하다. 없으면 엔터(과거 행 포함).
   */
  track?: Track | null;
  /**
   * 마지막 "뷰어 수정본 반영" 결과(2026-10-03). 뷰어가 언제 무엇이 발행 원고에 들어갔고 무엇을 왜
   * 건너뛰었는지 보여준다 - 반영은 비동기(GitHub Actions)라 버튼을 누른 화면에서는 결과를 모른다.
   */
  viewerEdit?: ViewerEditRecord | null;
  /** 마지막 "후보 이미지 클릭 교체" 결과(2026-10-07). 실패 사유도 여기 남아 뷰어가 보여준다. */
  imagePick?: ImagePickRecord | null;
  /**
   * 인물 제미나이 그림자 버전(2026-11-19, workflows/gemini-person). **저장하지 않는다** - 원본은
   * job.metadata.geminiShadow 하나이고, 페이지를 쓰는 순간(writeManuscriptPages -> attachGeminiShadows)에만
   * 메모리에서 덧입는다. saveManifest가 떼어 내므로 manifest 행에는 남지 않는다.
   */
  geminiShadow?: GeminiShadow | null;
  /** writer 2단계 시험(2026-12, workflows/writer-trial). geminiShadow와 같이 **저장하지 않고** 페이지를 쓸 때만 덧입는다. */
  writerTrial?: WriterTrial | null;
  /**
   * 근거 자료 목록(2026-11-21, scenepick). 뷰어가 본문 밖 "출처" 칸에 보여준다 - 본문 복사·이미지 받기에 섞이지 않게
   * body와 따로 둔다(네이버에 붙여넣는 글에는 참고 링크를 넣지 않는다). 다른 트랙은 비어 있다.
   */
  sources?: ManuscriptSource[] | null;
  /** 원고 출처(writer 3단계, job.metadata.writerSource). "gemini-g2" | "claude" | "claude-fallback:<사유>". 옛 원고는 없다. */
  writerSource?: string | null;
};

/** 후보 클릭 교체 1건의 처리 결과. */
export type ImagePickRecord = {
  /** 처리가 **끝난** 시각(성공이든 실패든). 발행 가드가 imagePickPendingAt과 비교한다. */
  at: string;
  index: number;
  candidateNumber: number;
  status: "done" | "failed";
  error?: string;
  /** 이 교체가 이미 발행된 글이라 발행본에는 반영되지 않는다. */
  alreadyPublished?: boolean;
  /** 교체한 사진을 보고 캡션도 새로 썼는가(2026-12-16). false면 캡션 작성에 실패해 옛 캡션이 남았다. */
  captionRewritten?: boolean;
};

export type ViewerEditRecord = {
  appliedAt: string;
  applied: string[];
  skipped: { key: string; reason: string }[];
};

/** 판정자가 열어 본 후보 한 장. 주소만 남긴다 - 파일은 저장하지 않는다(저장소 용량). */
export type ImageCandidateRecord = {
  number: number;
  url: string;
  sourcePage: string;
  /** 검색 결과 제목(2026-12-16). 후보 교체 때 캡션 작성기가 인물·작품 확인에 쓴다. 옛 기록에는 없다. */
  title?: string;
  width?: number | null;
  height?: number | null;
  /** 이 자리에 채택된 후보인가. */
  picked?: boolean;
};

export type ManuscriptTopicEntry = {
  jobId: string;
  keyword: string;
  category: string | null;
  /** Asia/Seoul 기준 YYYY-MM-DD. */
  date: string;
  readyAt: string;
  manuscript: ManuscriptEntry;
};

/** topic이 속한 트랙. 값이 없거나 모르는 값이면 엔터다(개편 전 행). */
export function topicTrack(topic: ManuscriptTopicEntry): Track {
  return parseTrack(topic.manuscript.track) ?? DEFAULT_TRACK;
}

export type ManuscriptManifest = {
  topics: ManuscriptTopicEntry[];
};

const EMPTY_MANIFEST: ManuscriptManifest = { topics: [] };

const EMPTY_ENTRY: ManuscriptEntry = {
  title: "",
  searchDescription: null,
  slug: null,
  shortName: null,
  tags: [],
  body: "",
  imagePrompts: [],
  images: [],
  imageNotes: [],
  filePath: "",
  naver: null,
};

/**
 * jsonb `channels` 배열의 첫 칸을 단일 원고로 읽는다. 과거 행은 channel/imagePrompts만 있고
 * images가 없으므로 기본값으로 채운다 - 그래야 뷰어가 옛 원고에서도 터지지 않는다.
 */
function rowToTopic(row: ManuscriptManifestTopicRow): ManuscriptTopicEntry {
  const raw = ((row.channels as Partial<ManuscriptEntry>[] | null) ?? [])[0];
  return {
    jobId: row.job_id,
    keyword: row.keyword,
    category: row.category,
    date: row.date,
    readyAt: row.ready_at,
    manuscript: raw
      ? {
          ...EMPTY_ENTRY,
          ...raw,
          tags: raw.tags ?? [],
          imagePrompts: raw.imagePrompts ?? [],
          images: raw.images ?? [],
          imageNotes: raw.imageNotes ?? [],
        }
      : { ...EMPTY_ENTRY },
  };
}

export async function loadManifest(): Promise<ManuscriptManifest> {
  const { data, error } = await supabase
    .from("manuscript_manifest_topics")
    .select("*")
    .order("date", { ascending: false })
    .order("ready_at", { ascending: false });
  if (error) throw error;
  if (!data) return { ...EMPTY_MANIFEST };
  return { topics: data.map(rowToTopic) };
}

/**
 * manifest.topics 전부를 job_id로 upsert한다(삭제는 하지 않는다). 호출자가 loadManifest()로
 * 읽은 것을 그대로 다시 저장하는 패턴이 흔한데, 이때 다른 실행이 그 사이 새로 추가한 행이 있어도
 * 이 함수는 그 행을 모른 채 자기가 아는 행만 upsert하므로 지우지 않는다 - 전체 겹어쓰기(overwrite)
 * 방식이었다면 재현됐을 유실을 원천적으로 막는다.
 */
export function withoutGeminiShadow(entry: ManuscriptEntry): ManuscriptEntry {
  if (!("geminiShadow" in entry) && !("writerTrial" in entry)) return entry;
  const { geminiShadow: _dropped, writerTrial: _dropped2, ...rest } = entry;
  return rest;
}

export async function saveManifest(manifest: ManuscriptManifest): Promise<void> {
  if (manifest.topics.length === 0) return;
  const now = new Date().toISOString();
  const rows = manifest.topics.map((topic) => ({
    job_id: topic.jobId,
    keyword: topic.keyword,
    category: topic.category,
    date: topic.date,
    ready_at: topic.readyAt,
    // geminiShadow는 job.metadata가 원본이다 - 복사본을 남기면 job 쪽이 갱신돼도 낡은 값이 굳는다.
    channels: [withoutGeminiShadow(topic.manuscript)],
    updated_at: now,
  }));
  const { error } = await supabase.from("manuscript_manifest_topics").upsert(rows, { onConflict: "job_id" });
  if (error) throw error;
}

/**
 * 뷰어 manifest에서 job의 topic 행을 지운다(반려 처리, PIPELINE-MERGE-2026-10.md §1-b). saveManifest는 upsert만 하므로
 * 지우려면 이 함수가 필요하다. 행이 없어도 오류가 아니다(아직 준비 전에 반려한 경우).
 */
export async function removeManifestTopic(jobId: string): Promise<void> {
  const { error } = await supabase.from("manuscript_manifest_topics").delete().eq("job_id", jobId);
  if (error) throw error;
}

/** 같은 jobId의 기존 topic을 새 entry로 교체한다(없으면 추가). 순수 함수 - DB 접근 없음. */
/**
 * 수집 기록은 **빈 값으로 덮어쓰지 않는다**(2026-11-25).
 *
 * 왜: `prepareManuscript`가 manifest에 쓰는 `imageNotes`는 **그 실행에서 쌓인 `imageFailures`**다.
 * 그런데 수집·캡처·생성은 멱등 게이트로 묶여 있어(`!job.metadata?.webImagesReadyAt` 등) 두 번째
 * 실행에서는 아예 돌지 않고, 기획도 캐시된 `imagePlan`을 써서 기획 노트조차 생기지 않는다. 그래서
 * 준비가 한 번 더 돌면 기록이 **빈 배열로 지워졌다** - 10/20 이후 0줄 24건 중 18건이 그것이다
 * (`webImagesReadyAt`은 있으니 수집은 돌았다는 뜻이다). 뷰어에서 "왜 이 자리가 비었나"를 볼 수
 * 없고, 스틸 삽입률을 이 기록으로 재기 때문에 측정까지 흔들린다.
 *
 * **누적이 아니라 보존이다.** 새 실행이 기록을 남겼으면 그것으로 바꾸고, 아무것도 남기지 않았으면
 * 앞 기록을 그대로 둔다. 이미지를 다시 수집하지 않은 실행의 기록은 앞 실행 것이 맞다. 여러 실행의
 * 기록을 모으는 안(`metadata.imageNotes`에 append)은 범위 밖이다 - 그때는 자리 번호가 바뀐 재작성에서
 * 옛 기록이 섞이는 문제를 따로 다뤄야 한다.
 */
function keepImageNotes(previous: string[] | undefined, next: string[] | undefined): string[] | undefined {
  if (next && next.length > 0) return next;
  return previous && previous.length > 0 ? previous : next;
}

export function upsertTopicEntry(manifest: ManuscriptManifest, entry: ManuscriptTopicEntry): ManuscriptManifest {
  const previous = manifest.topics.find((t) => t.jobId === entry.jobId);
  const merged: ManuscriptTopicEntry = previous
    ? {
        ...entry,
        manuscript: {
          ...entry.manuscript,
          imageNotes: keepImageNotes(previous.manuscript.imageNotes, entry.manuscript.imageNotes),
        },
      }
    : entry;
  return { topics: [...manifest.topics.filter((t) => t.jobId !== entry.jobId), merged] };
}

/**
 * 이전 실행(prepareManuscript)이 job.metadata.images에 저장해 둔 자동 생성 이미지를 읽는다 -
 * prepareManuscript.ts(재생성 방지)와 publishArticleToBlogspot.ts(본문에 실제 이미지 삽입) 둘 다
 * 같은 데이터를 봐야 해서 여기 하나로 모은다(2026-09-15).
 */
export function readJobManuscriptImages(job: ArticleJobRow): ManuscriptImage[] {
  const raw = job.metadata?.images;
  if (!Array.isArray(raw)) return [];
  return raw.filter((image): image is ManuscriptImage => !!image && typeof image === "object" && "index" in image);
}
