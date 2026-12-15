// Telegram 수신기. 발송 전용인 TelegramNotifier와 의도적으로 분리한다.
//
// 구조 원칙(SPRINT_1_DESIGN.md 5~6절): handleCallbackQuery()는 "update가 어떻게 도착했는지"를
// 모른다. 지금은 launchd가 짧게 반복 실행하며 getUpdates로 긁어오지만, 나중에 webhook 서버로
// 바꿔도 핸들러는 그대로 쓴다. 그래서 수신 루프(pollOnce)와 처리(handleCallbackQuery)를 나눠 둔다.
//
// credential은 절대 로그로 출력하지 않는다.

import { getKeywordRankingByRunAndRank } from "../services/supabase/repositories/keywordRankingRepository.js";
import {
  listArticlesByJobId,
  updateArticle,
  updateArticleStatus as updateArticleStatusRepo,
} from "../services/supabase/repositories/articleRepository.js";
import { ArticleJobRepository } from "../repositories/ArticleJobRepository.js";
import { DEFAULT_TELEGRAM_RECEIVER_ID, TelegramOffsetRepository } from "../repositories/TelegramOffsetRepository.js";
import { sendTelegramWithRetry } from "./telegramRetry.js";
import { spawnDetachedTask } from "../jobs/lib/spawnDetachedTask.js";
import { dispatchResearch } from "../workflows/research/dispatchResearch.js";
import { rejectArticleJob } from "../workflows/writing/rejectArticleJob.js";
import { isTransientNetworkError } from "./isTransientNetworkError.js";
import { escapeTelegramHtml } from "./TelegramNotifier.js";
import type { TelegramInlineKeyboardButton } from "./TelegramNotifier.js";
import {
  DEFAULT_TRACK,
  isChannelAllowedForTrack,
  publishActionRowsForTrack,
  resolveTrackCredentials,
  TRACK_LABEL,
  TRACK_PUBLISH_CHANNELS,
  trackJobMetadata,
  trackOfJob,
} from "./telegramTracks.js";
import type { Track } from "./telegramTracks.js";
import { parseArticleReviewCallbackData } from "./articleReviewCallbackData.js";
import { parseKeywordSelectionCallbackData, parsePersonGoCallbackData } from "./telegramCallbackData.js";
import { loadHotStarPerson } from "../workflows/hot-star/loadHotStarPerson.js";
import type { HotStarPersonRef } from "../workflows/hot-star/loadHotStarPerson.js";
import { buildResearchDecisionCallbackData, parseResearchDecisionCallbackData } from "./researchDecisionCallbackData.js";
import { isManualPublishOnly, isPublishActionPaused, MANUAL_PUBLISH_ONLY_REASON, NAVER_PUBLISH_PAUSED_REASON } from "../workflows/publish/manualPublishOnly.js";
import { buildPublishDecisionCallbackData, parsePublishDecisionCallbackData } from "./publishDecisionCallbackData.js";
import type { PublishDecisionAction } from "./publishDecisionCallbackData.js";
import { requestNaverPublish } from "../workflows/publish/naverPublishQueue.js";
import { readEditPending } from "../workflows/manuscripts/viewerEditGuard.js";
import { requestTistoryPublish } from "../workflows/publish/tistoryPublishQueue.js";
import { requestManuscriptExport } from "../workflows/manuscripts/manuscriptExportQueue.js";
import { readJobManuscriptImages, removeManifestTopic } from "../workflows/manuscripts/manuscriptManifest.js";
import { buildReadyKeyboard, withManuscriptPageRow } from "../workflows/manuscripts/notifyManuscriptsReady.js";
import { isAutoApproved, shouldSkipEnglishReview } from "../config/pipelineGate.js";
import { listPublicationsByArticleIds } from "../services/supabase/repositories/publicationRepository.js";
import { describeImageEditRequests, parseImageEditReply } from "../workflows/images/imageEditRequest.js";
import type { ImageEditRequest } from "../workflows/images/imageEditRequest.js";
import { applyImageEditRequest, readImageCandidates, rewriteAcquisitions } from "../workflows/images/applyImageEditRequest.js";
import { removeMarkersAt } from "../workflows/manuscripts/removeTableMarkers.js";
import type { MarkerChange } from "../workflows/images/applyImageEditRequest.js";
import { ACQUISITION_LABEL } from "../workflows/images/imageEditRequest.js";
import { publishArticleToBlogspot } from "../workflows/publish/publishArticleToBlogspot.js";
import type { PublishArticleToBlogspotResult } from "../workflows/publish/publishArticleToBlogspot.js";
import { WRITE_TIMEOUT_MS } from "../workflows/writing/runArticleJob.js";
import { GEMINI_WRITE_DEADLINE_MS } from "../config/entWriter.js";
import { isGeminiWritePending, readGeminiWrite } from "../workflows/gemini-write/geminiWriteTypes.js";
import { isTranslationInProgress, koreaplainStageOf } from "../workflows/translation/koreaplainStage.js";
import type { CreateArticleJobResult } from "../repositories/ArticleJobRepository.js";
import type { ArticleReviewAction } from "./articleReviewCallbackData.js";
import type { ResearchDecisionAction } from "./researchDecisionCallbackData.js";
import type { ArticleJobRow, ArticleJobStatus, ArticleRow, ArticleStatus, KeywordRankingRow } from "../types/database.js";
import { KOREAPLAIN_TRACK } from "../config/koreaplainTrack.js";

const TELEGRAM_API_BASE_URL = "https://api.telegram.org";

/** getUpdates 한 번에 가져올 최대 개수. */
const UPDATES_LIMIT = 100;

// ---------- Telegram API 응답 타입 (필요한 필드만) ----------

export type TelegramCallbackQuery = {
  id: string;
  data?: string;
  message?: {
    message_id: number;
    chat: { id: number | string };
    reply_markup?: { inline_keyboard: { text: string; callback_data?: string }[][] };
  };
  from?: { id: number | string };
};

// 일반 텍스트 메시지(2026-09-15, 수정 피드백 기능) - "수정 필요" 클릭 뒤 사용자가 답장(reply)으로
// 보내는 수정 방향을 받는 데만 쓴다. reply_to_message가 있는 메시지만 다룬다(handleEditFeedbackMessage
// 참고) - Cloudflare Worker도 같은 기준으로 이 update 형태만 릴레이한다(telegram-relay/src/index.ts).
export type TelegramMessage = {
  message_id: number;
  chat: { id: number | string };
  text?: string;
  reply_to_message?: { message_id: number };
};

export type TelegramUpdate = {
  update_id: number;
  callback_query?: TelegramCallbackQuery;
  message?: TelegramMessage;
};

export type HandleCallbackOutcome =
  | { status: "ignored"; reason: "not_a_selection" | "wrong_chat" }
  | { status: "expired" }
  /** Go로 새 job을 만들었다. 제목 생성은 이때만 한다. */
  | { status: "created"; job: ArticleJobRow }
  /** Pass로 거부 이력을 남겼다. */
  | { status: "passed"; job: ArticleJobRow }
  /** 이미 같은 결정이 기록돼 있다(중복 클릭). */
  | { status: "unchanged"; job: ArticleJobRow }
  /** Pass -> Go 또는 Go -> Pass로 마음을 바꿨다. */
  | { status: "changed"; job: ArticleJobRow; from: ArticleJobStatus }
  /** 이미 작업이 진행돼 되돌릴 수 없다. */
  | { status: "locked"; job: ArticleJobRow };

export type HandleCallbackResult = {
  outcome: HandleCallbackOutcome;
  /** 사용자에게 보여줄 짧은 안내(토스트/확인 메시지에 쓴다). */
  message: string;
};

// ---------- 의학 주제 교차확인(원고 검수) callback ----------
// SPRINT_2_DESIGN.md 5-2절. 키워드 선택(위)과는 완전히 다른 대상(article_jobs.id 직접 지정)과
// 다른 액션 집합(confirm/edit/discard)을 다루므로 별도 outcome 타입으로 둔다.

export type HandleArticleReviewOutcome =
  | { status: "ignored"; reason: "not_a_review" | "wrong_chat" }
  | { status: "job_not_found" }
  | { status: "reviewed"; action: ArticleReviewAction; job: ArticleJobRow }
  | { status: "already_reviewed"; action: ArticleReviewAction; job: ArticleJobRow }
  /** 이미 발행됐거나 발행 중이라 반려를 받지 않았다(통합 알림의 🗑, PIPELINE-MERGE §1-b). */
  | { status: "blocked"; action: ArticleReviewAction; job: ArticleJobRow };

export type HandleArticleReviewResult = {
  outcome: HandleArticleReviewOutcome;
  message: string;
};

// ---------- 수정 피드백(일반 텍스트 답장) 처리 - 2026-09-15 ----------
// review:edit(수정 필요) 클릭 뒤, handleArticleReviewCallback이 "이 메시지에 답장으로 방향을
// 적어주세요"를 보내며 그 메시지의 id를 job.metadata.editRequestMessageId에 저장해둔다. 사용자가
// 그 메시지에 답장하면 이 핸들러가 reply_to_message.message_id로 역매칭해 job을 찾고, 답장 본문을
// 피드백 삼아 재작성(job:revise)을 트리거한다.

export type HandleEditFeedbackOutcome =
  | { status: "ignored"; reason: "wrong_chat" | "not_a_reply" | "empty_text" | "no_matching_job" }
  | { status: "accepted"; job: ArticleJobRow };

export type HandleEditFeedbackResult = {
  outcome: HandleEditFeedbackOutcome;
  message: string;
};

// ---------- 자료조사 체크포인트(진행/중단) callback ----------
// SPRINT_2_DESIGN.md 13-3절 ①, 2026-08-28 추가. review(위)와도 완전히 다른 액션 집합
// (write/reject)이라 별도 outcome 타입으로 둔다. write는 review의 confirm/edit/discard와 달리
// 가벼운 상태 변경이 아니라 실제로 runWritingStage(최대 수 분)를 호출한다 - Go 버튼이 제목 생성
// (약 25초)을 콜백 처리 안에서 그대로 실행하는 것과 같은 패턴을 그대로 확장한 것이다.

// ---------- Go -> 자료조사, 원고 작성 -> 집필 : 둘 다 detached 실행 ----------
// 2026-09-01: 자료조사·집필은 각각 10~20분 걸린다. 예전에는 콜백 처리 안에서 동기 실행해서 그동안
// 폴러가 통째로 막혔다(다른 버튼 무반응). 이제 job:research / job:write CLI를 detached 프로세스로
// 띄우고 폴러는 즉시 끝난다. 완료·실패 알림은 그 CLI가 직접 Telegram으로 보낸다.
export type ResearchTriggerResult = { job: ArticleJobRow };

/**
 * 방금 selected가 된 job이면 반환한다(자료조사 자동 시작 대상). 신규 Go(created) 또는
 * rejected -> selected 복구(changed + job.status === "selected")만 해당한다.
 * Pass, 중복 클릭(unchanged), locked, Go -> Pass 전환은 대상이 아니다.
 */
export function jobFromFreshSelection(outcome: HandleCallbackOutcome): ArticleJobRow | null {
  if (outcome.status === "created") return outcome.job;
  if (outcome.status === "changed" && outcome.job.status === "selected") return outcome.job;
  return null;
}

export type HandleResearchDecisionOutcome =
  | { status: "ignored"; reason: "not_a_research_decision" | "wrong_chat" }
  | { status: "job_not_found" }
  /** 이미 조사 단계를 벗어난 job(중복 클릭 등) - write/reject 둘 다 다시 실행하지 않는다. */
  | { status: "already_final"; job: ArticleJobRow }
  | { status: "rejected"; job: ArticleJobRow }
  /** 집필을 detached로 띄웠다. 완료·실패 알림은 job:write CLI가 직접 보낸다. */
  | { status: "write_started"; job: ArticleJobRow }
  /** 오래 writing에 멈춰 있던 job을 재시도로 다시 detached 띄웠다. */
  | { status: "retry_started"; job: ArticleJobRow }
  /** retry 버튼을 눌렀지만 이미 정상 진행 중(임계값 미만)이거나 writing이 아니게 됐다 - 재시도 거부. */
  | { status: "retry_rejected"; job: ArticleJobRow }
  /** 자료 부족으로 막힌 job의 자료조사를 새로 돌렸다(2026-10-02). 끝나면 조사 CLI가 글쓰기까지 이어 부른다. */
  | { status: "rerun_started"; job: ArticleJobRow }
  /** rerun 버튼을 눌렀지만 실패한 job이 아니다(이미 다시 돌고 있거나 끝났다) - 거부. */
  | { status: "rerun_rejected"; job: ArticleJobRow };

export type TelegramInlineKeyboard = { text: string; callback_data: string }[][];

/** 실패 후 되살릴 버튼 문구. 누른 그 동작으로 되돌려야 한다(네이버를 눌렀는데 블로그 버튼이 오면 안 된다). */
const PUBLISH_RETRY_LABEL: Record<PublishDecisionAction, string> = {
  blogspot: "🔵 블로그 발행",
  naver: "🟢 네이버 발행",
  tistory: "🟠 티스토리 발행",
  images: "🖼 이미지 수정",
  export: "⬇️ 맥으로 내려받기",
};

export type HandlePublishDecisionOutcome =
  | { status: "ignored"; reason: "not_a_publish_decision" | "wrong_chat" }
  | { status: "job_not_found" }
  | { status: "published"; url: string }
  | { status: "already_done"; url: string }
  | { status: "failed"; reason: string }
  /** 버튼은 붙었으나 처리 경로가 아직 연결되지 않았다(2026-09-22 네이버 재개 작업 중). */
  | { status: "not_wired"; action: PublishDecisionAction }
  /** 요청 채널이 job 트랙과 맞지 않아 거부했다(엔터→티스토리, 사회→네이버·블로그스팟 등). 버튼은 건드리지 않는다. */
  | { status: "channel_mismatch"; action: PublishDecisionAction }
  /** 뷰어 수정 반영·이미지 교체가 진행 중이라 큐에 넣지 않았다(2026-10-07). 버튼은 되살려 잠시 뒤 다시 누르게 한다. */
  | { status: "edit_pending"; action: PublishDecisionAction }
  /** 반려된 원고라 발행을 받지 않았다(통합 알림에서 🗑 뒤에 남은 오래된 버튼). */
  | { status: "job_rejected"; action: PublishDecisionAction }
  /** person(인물 백과)은 자동 발행 제외 - 수동 복붙 운영(2026-10-14). 오래된 메시지의 발행 버튼이 와도 접수하지 않는다. */
  | { status: "manual_only"; action: PublishDecisionAction }
  /** 여기서 끝낼 수 없어 대기열에만 넣었다(네이버 - 맥의 로컬 폴러가 처리한다). */
  | { status: "queued"; action: PublishDecisionAction };

export type HandleImageEditResult = {
  outcome:
    | { status: "ignored"; reason: "wrong_chat" | "not_a_reply" | "empty_text" | "no_matching_job" }
    | { status: "accepted"; jobId: string; requests: ImageEditRequest[] };
  message: string;
};

export type HandlePublishDecisionResult = {
  outcome: HandlePublishDecisionOutcome;
  message: string;
};

export type HandleResearchDecisionResult = {
  outcome: HandleResearchDecisionOutcome;
  message: string;
  /** message와 함께 보낼 버튼(현재는 재시도 버튼 하나뿐). 없으면 텍스트만 보낸다. */
  replyMarkup?: TelegramInlineKeyboard;
};

/**
 * writer 실패 시 job.status를 "writing"에서 되돌리지 않는 게 의도된 설계다(runArticleJob.ts
 * runWritingStageInner 주석 - 이미 모은 근거·자료조사 파일 재사용). 대신 여기서 "이 정도 지나면
 * 죽은 걸로 본다"는 임계값을 둔다. WRITE_TIMEOUT_MS(20분, runWriter 자체 타임아웃)보다 여유를 둬야
 * 실제로 도는 작업에 재시도 버튼을 잘못 노출하지 않는다.
 */
const WRITE_STUCK_THRESHOLD_MS = WRITE_TIMEOUT_MS + 5 * 60 * 1000;

export type TelegramBotOptions = {
  botToken: string;
  /** 이 chat에서 온 callback만 처리한다. */
  chatId: string;
  receiverId?: string;
  /**
   * 이 봇이 속한 트랙(telegramTracks.ts). 이 봇의 Go 버튼으로 만든 job에 metadata.track으로 새겨,
   * 이후 조사·집필·승인 알림이 같은 봇으로 나가게 한다. 생략하면 메인봇(엔터)이고 metadata는 건드리지 않는다.
   */
  track?: Track;
  /**
   * job이 새로 생겼을 때만 호출된다(중복 클릭으로 토큰을 태우지 않기 위해). 추천 제목을 만들어
   * 반환하면 job.metadata.titleSuggestions에 저장하고 확인 메시지에 함께 보낸다.
   */
  generateTitles?: (job: ArticleJobRow) => Promise<string[]>;

  // 아래는 테스트에서 DB 접근을 대체하기 위한 주입 지점이다.
  // 운영 호출은 전부 생략하고 기본 구현(실제 repository)을 쓴다.
  // buildDailyQueryPool의 loadActiveSeeds, runCreatorAdvisorCollection의 fetchCandidates와 같은 패턴.
  loadRanking?: (runId: number, rank: number) => Promise<KeywordRankingRow | null>;
  createJob?: (ranking: KeywordRankingRow, status: ArticleJobStatus) => Promise<CreateArticleJobResult>;
  /** 핫이슈 스타 "✍️ 인물글"(pgo:) - discovery_runs.metadata.people[rank] 조회. 못 찾으면 null(= 거부). */
  loadPerson?: (runId: number, rank: number) => Promise<HotStarPersonRef | null>;
  /** 인물글 job 생성. 같은 (run, rank)가 이미 있으면 created:false로 기존 job을 돌려준다. */
  createPersonJob?: (person: HotStarPersonRef) => Promise<CreateArticleJobResult>;
  saveTitles?: (jobId: string, titles: string[]) => Promise<void>;
  updateJobStatus?: (jobId: string, status: ArticleJobStatus) => Promise<ArticleJobRow | null>;
  /** 의학 교차확인 처리에 쓴다. jobId로 job을 직접 조회한다(키워드 선택과 달리 run/rank가 없다). */
  loadJobById?: (jobId: string) => Promise<ArticleJobRow | null>;
  /** 테스트 주입: 실제 Blogger 호출을 대체한다. 기본은 publishArticleToBlogspot(공개 발행). */
  publishToBlogspot?: (jobId: string) => Promise<PublishArticleToBlogspotResult>;
  /**
   * 네이버 발행 **예약**. 여기서 실제 발행을 하지 않는다 - 로그인된 브라우저가 필요해
   * GitHub Actions에서 못 돌린다. 맥의 로컬 폴러가 이 요청을 집어 간다.
   */
  requestNaverPublish?: (job: ArticleJobRow) => Promise<{ queued: boolean; reason?: string }>;
  /** 티스토리 발행 **예약**(2026-10-06). 네이버와 같은 구조 - 맥미니 폴러(job:tistory-poll)가 집어 간다. */
  requestTistoryPublish?: (job: ArticleJobRow) => Promise<{ queued: boolean; reason?: string }>;
  /**
   * 맥 보관함 내보내기 **요청**(2026-09-29). 네이버와 같은 이유로 여기서 끝낼 수 없다 -
   * 맥 디스크에 쓰는 일이라 맥의 폴러가 집어 간다.
   */
  requestManuscriptExport?: (job: ArticleJobRow) => Promise<{ queued: boolean; reason?: string }>;
  mergeJobMetadata?: (jobId: string, patch: Record<string, unknown>) => Promise<ArticleJobRow | null>;
  /** 승인(confirm) 시 원고 상태도 함께 바꾸는 데 쓴다(SPRINT_3_DESIGN.md 8절). job의 최신 원고 1건을 찾는다. */
  findLatestArticleByJobId?: (jobId: string) => Promise<ArticleRow | null>;
  updateArticleStatus?: (articleId: number, status: ArticleStatus) => Promise<ArticleRow | null>;
  /**
   * research:write 콜백에서 호출한다. 기본 구현은 job:write CLI를 detached 프로세스로 띄우고 즉시
   * 반환한다(완료·실패 알림은 그 CLI가 직접 보낸다). 테스트에서는 호출 횟수만 세는 no-op를 주입한다.
   */
  triggerWriting?: (jobId: string) => void;
  /**
   * research:write에서 triggerWriting을 띄우기 직전에 호출한다. 기본 구현은 버튼을 "작성 중"
   * 표시로 바꾸고 "원고를 작성합니다" 확인 메시지를 즉시 보낸다 - 클릭이 먹었는지 몰라 여러 번
   * 누르는 실수를 막기 위해서다. 테스트에서는 no-op를 주입한다.
   */
  onWriteStart?: (job: ArticleJobRow, query: TelegramCallbackQuery) => Promise<void>;
  /** research:reject 콜백에서 호출한다. rejectJobCli.ts와 같은 함수를 쓴다. */
  rejectJob?: (jobId: string, reason: string) => Promise<Awaited<ReturnType<typeof rejectArticleJob>>>;
  /**
   * Go로 새 job이 생겼을 때 자료조사를 시작한다. 기본 구현은 job:research CLI를 detached 프로세스로
   * 띄우고 즉시 반환한다. 테스트에서는 호출 횟수만 세는 no-op를 주입한다.
   */
  triggerResearch?: (jobId: string) => void;
  /**
   * review:confirm(승인) 직후 호출한다. 기본은 no-op - 로컬에서는 publish-poll 폴러(10분 주기)가
   * approved job을 알아서 찾아가므로 굳이 즉시 트리거할 필요가 없다. 클라우드 진입점
   * (runTelegramUpdateCli.ts)만 이걸 주입해 job-publish-prepare.yml을 발화한다(2026-09-14 Phase 4 -
   * 폴링 대신 승인 이벤트로 바로 트리거해서 10분 주기 GH Actions 폴링의 분당 과금을 피한다).
   */
  triggerPublishPrepare?: () => void;
  /**
   * 통합 알림의 🗑 반려 직후 호출한다(PIPELINE-MERGE-2026-10.md §1-b). 뷰어 manifest에서 지운 원고를 페이지에서도 빼려고
   * manuscripts-refresh.yml을 발화한다. 기본은 no-op, 클라우드 진입점(runTelegramUpdateCli.ts)이 주입한다.
   */
  triggerManuscriptsRefresh?: () => void;
  /** 반려 시 뷰어 manifest 행 삭제. 기본은 removeManifestTopic. 테스트 주입용. */
  removeManifestTopic?: (jobId: string) => Promise<void>;
  /**
   * 이 job이 이미 발행됐거나 발행 중인지(반려 가드). 기본은 job.status/발행 큐 상태/publications 기록을 본다.
   * 발행된 글은 반려로 되돌릴 수 없으므로 막는다.
   */
  hasPublishHistory?: (job: ArticleJobRow) => Promise<boolean>;
  /**
   * "수정 필요" 뒤 사용자가 답장으로 보낸 피드백을 받으면 호출한다(2026-09-15). 기본 구현은
   * job:revise CLI를 detached 프로세스로 띄우고 즉시 반환한다(완료 알림은 그 CLI가 직접 보낸다).
   * 클라우드 진입점(runTelegramUpdateCli.ts)은 job-revise.yml을 workflow_dispatch로 발화하도록
   * 오버라이드한다(triggerResearch/triggerWriting과 같은 패턴).
   */
  triggerRevision?: (jobId: string, feedback: string) => void;
  /**
   * 사용설명서 트랙(개편3): 한글 원고 승인(✅) 직후, 또는 영어본 재승인에서 "수정 필요" 답장이 오면 영어본 생성(job-translate)을
   * 띄운다. feedback이 있으면 직전 영어본을 그 방향으로 다시 쓴다. 기본은 job:translate CLI를 detached로 띄운다.
   * 클라우드 진입점(runTelegramUpdateCli.ts)은 job-translate.yml을 workflow_dispatch로 발화한다.
   */
  triggerTranslation?: (jobId: string, feedback?: string) => void;
  /**
   * 답장(reply_to_message.message_id)으로 "수정 필요" 요청 메시지를 역매칭해 그 job을 찾는다.
   * 기본 구현은 ArticleJobRepository.findByEditRequestMessageId - status가 review이거나
   * **approved**인 job을 jsonb 필터로 직접 찾는다(승인 후 최종본을 보고 고치는 경우가 있다).
   */
  findJobByEditRequestMessageId?: (messageId: number) => Promise<ArticleJobRow | null>;
  findJobByImageEditRequestMessageId?: (messageId: number) => Promise<ArticleJobRow | null>;
  /** 이미지 수정에서 본문 마커를 고칠 때 쓴다. */
  loadArticlesByJobId?: (jobId: string) => Promise<ArticleRow[]>;
  updateArticleContent?: (articleId: number, content: string) => Promise<unknown>;

  // 아래는 pollOnce의 수신 루프를 테스트에서 대체하기 위한 주입 지점(실 텔레그램/Supabase 호출 방지).
  /** 저장된 offset 조회. 기본은 TelegramOffsetRepository. */
  getStoredOffset?: (receiverId: string) => Promise<number | null>;
  /** offset 갱신. 기본은 TelegramOffsetRepository. */
  advanceStoredOffset?: (updateId: number, receiverId: string) => Promise<unknown>;
  /** 텔레그램 getUpdates 호출. 기본은 실제 API 호출. */
  fetchUpdates?: (offset?: number) => Promise<TelegramUpdate[]>;
  /**
   * 텔레그램 API 실제 호출(sendMessage/answerCallbackQuery/editMessageReplyMarkup 등)을 대체한다.
   * 기본은 실제 fetch. 테스트에서 pollOnce를 끝까지 돌리려면(응답 메시지 발송까지 포함) 이걸
   * 주입해 네트워크 호출을 막는다.
   */
  sendTelegramRequest?: <T = unknown>(method: string, body: Record<string, unknown>) => Promise<T | null>;
};

/** 발행 큐 상태 키 - 이름은 각 큐 모듈의 상수와 같다(naverPublishQueue/tistoryPublishQueue). */
const PUBLISH_QUEUE_KEYS = ["naverPublish", "tistoryPublish"] as const;

/**
 * 이미 발행됐거나 발행 중인가(반려 가드). job.status가 published이거나, 발행 큐에 요청(requested)/완료(done)가 남았거나,
 * publications에 실패가 아닌 기록이 있으면 true. 실패(failed)만 있는 원고는 반려할 수 있다.
 */
async function defaultHasPublishHistory(job: ArticleJobRow): Promise<boolean> {
  if (job.status === "published") return true;
  // 승인 전(selected~review)에는 발행 기록이 있을 수 없다 - DB를 읽지 않는다(옛 초안 단계의 🗑 반려 경로 불변).
  if (job.status !== "approved") return false;
  const metadata = (job.metadata ?? {}) as Record<string, unknown>;
  for (const key of PUBLISH_QUEUE_KEYS) {
    const status = (metadata[key] as { status?: unknown } | undefined)?.status;
    if (status === "requested" || status === "done") return true;
  }
  const articles = await listArticlesByJobId(job.id);
  const publications = await listPublicationsByArticleIds(articles.map((article) => article.id));
  return publications.some((publication) => publication.status !== "failed");
}

export class TelegramBot {
  private readonly botToken: string;
  private readonly chatId: string;
  private readonly receiverId: string;
  readonly track: Track;
  private readonly generateTitles?: (job: ArticleJobRow) => Promise<string[]>;
  private readonly loadRanking: (runId: number, rank: number) => Promise<KeywordRankingRow | null>;
  private readonly createJob: (ranking: KeywordRankingRow, status: ArticleJobStatus) => Promise<CreateArticleJobResult>;
  private readonly loadPerson: (runId: number, rank: number) => Promise<HotStarPersonRef | null>;
  private readonly createPersonJob: (person: HotStarPersonRef) => Promise<CreateArticleJobResult>;
  private readonly saveTitles: (jobId: string, titles: string[]) => Promise<void>;
  private readonly updateJobStatus: (jobId: string, status: ArticleJobStatus) => Promise<ArticleJobRow | null>;
  private readonly loadJobById: (jobId: string) => Promise<ArticleJobRow | null>;
  private readonly publishToBlogspot: (jobId: string) => Promise<PublishArticleToBlogspotResult>;
  private readonly requestNaverPublish: (job: ArticleJobRow) => Promise<{ queued: boolean; reason?: string }>;
  private readonly requestTistoryPublish: (job: ArticleJobRow) => Promise<{ queued: boolean; reason?: string }>;
  private readonly requestManuscriptExport: (job: ArticleJobRow) => Promise<{ queued: boolean; reason?: string }>;
  private readonly mergeJobMetadata: (jobId: string, patch: Record<string, unknown>) => Promise<ArticleJobRow | null>;
  private readonly findLatestArticleByJobId: (jobId: string) => Promise<ArticleRow | null>;
  private readonly updateArticleStatus: (articleId: number, status: ArticleStatus) => Promise<ArticleRow | null>;
  private readonly triggerWriting: (jobId: string) => void;
  private readonly onWriteStart: (job: ArticleJobRow, query: TelegramCallbackQuery) => Promise<void>;
  private readonly triggerResearch: (jobId: string) => void;
  private readonly triggerPublishPrepare: () => void;
  private readonly triggerManuscriptsRefresh: () => void;
  private readonly removeManifestTopic: (jobId: string) => Promise<void>;
  private readonly hasPublishHistory: (job: ArticleJobRow) => Promise<boolean>;
  private readonly triggerRevision: (jobId: string, feedback: string) => void;
  private readonly triggerTranslation: (jobId: string, feedback?: string) => void;
  private readonly findJobByEditRequestMessageId: (messageId: number) => Promise<ArticleJobRow | null>;
  private readonly findJobByImageEditRequestMessageId: (messageId: number) => Promise<ArticleJobRow | null>;
  private readonly loadArticlesByJobId: (jobId: string) => Promise<ArticleRow[]>;
  private readonly updateArticleContent: (articleId: number, content: string) => Promise<unknown>;
  private readonly rejectJob: (jobId: string, reason: string) => Promise<Awaited<ReturnType<typeof rejectArticleJob>>>;
  private readonly getStoredOffset: (receiverId: string) => Promise<number | null>;
  private readonly advanceStoredOffset: (updateId: number, receiverId: string) => Promise<unknown>;
  private readonly fetchUpdates: (offset?: number) => Promise<TelegramUpdate[]>;
  private readonly sendTelegramRequest: <T = unknown>(method: string, body: Record<string, unknown>) => Promise<T | null>;

  constructor(options: TelegramBotOptions) {
    this.botToken = options.botToken;
    this.chatId = options.chatId;
    this.track = options.track ?? DEFAULT_TRACK;
    // 봇마다 getUpdates offset이 독립이다(폴링 경로). 엔터는 기존 값을 그대로 쓴다.
    this.receiverId =
      options.receiverId ??
      (this.track === DEFAULT_TRACK ? DEFAULT_TELEGRAM_RECEIVER_ID : `${DEFAULT_TELEGRAM_RECEIVER_ID}:${this.track}`);
    this.generateTitles = options.generateTitles;
    this.loadRanking = options.loadRanking ?? getKeywordRankingByRunAndRank;
    this.createJob =
      options.createJob ??
      ((ranking, status) =>
        ArticleJobRepository.createFromRanking(ranking, { status, metadata: trackJobMetadata(this.track) }));
    this.loadPerson = options.loadPerson ?? loadHotStarPerson;
    // 인물글 job은 엔터 트랙이다. 설계서의 `track=ent`는 이 저장소의 트랙 이름 `entertainment`를 가리킨다.
    this.createPersonJob =
      options.createPersonJob ??
      ((person) => ArticleJobRepository.createFromHotStarPerson(person, { metadata: { track: "entertainment" } }));
    this.saveTitles =
      options.saveTitles ??
      (async (jobId, titles) => {
        await ArticleJobRepository.mergeMetadata(jobId, { titleSuggestions: titles });
      });
    this.updateJobStatus =
      options.updateJobStatus ?? ((jobId, status) => ArticleJobRepository.updateStatus(jobId, status));
    this.loadJobById = options.loadJobById ?? ((jobId) => ArticleJobRepository.findById(jobId));
    // 버튼으로 누르는 발행은 **공개**다 - 사람이 최종 원고를 보고 결정한 것이므로.
    this.publishToBlogspot =
      options.publishToBlogspot ?? ((jobId) => publishArticleToBlogspot(jobId, { asDraft: false }));
    this.requestNaverPublish = options.requestNaverPublish ?? ((job) => requestNaverPublish(job));
    this.requestTistoryPublish =
      options.requestTistoryPublish ?? ((job) => requestTistoryPublish(job, { source: "telegram" }));
    this.requestManuscriptExport =
      options.requestManuscriptExport ?? ((job) => requestManuscriptExport(job));
    this.mergeJobMetadata =
      options.mergeJobMetadata ?? ((jobId, patch) => ArticleJobRepository.mergeMetadata(jobId, patch));
    this.findLatestArticleByJobId =
      options.findLatestArticleByJobId ??
      (async (jobId) => {
        const articles = await listArticlesByJobId(jobId);
        return articles[articles.length - 1] ?? null;
      });
    this.updateArticleStatus =
      options.updateArticleStatus ?? ((articleId, status) => updateArticleStatusRepo(articleId, status));
    this.triggerWriting =
      options.triggerWriting ?? ((jobId) => spawnDetachedTask("job:write", [jobId]));
    this.rejectJob = options.rejectJob ?? ((jobId, reason) => rejectArticleJob(jobId, reason, "telegram"));
    this.onWriteStart =
      options.onWriteStart ??
      (async (job, query) => {
        await this.markResearchButtonsDecided(query, "write").catch(() => {});
        await this
          .sendMessage(
            `✍️ <b>원고를 작성합니다</b>\n${escapeTelegramHtml(job.keyword)}\n\n` +
              `약 5~15분 뒤에 원고가 도착합니다. 그동안 이 버튼을 다시 누르지 않아도 됩니다.`
          )
          .catch(() => {});
      });
    // 기본 구현은 제공자에 따라 갈린다(2026-11-01, dispatchResearch): claude/gemini면 기존대로
    // (토큰이 있으면 Actions 큐, 없으면 맥 로컬 detached), codex면 맥미니 폴러 대기열에 올린다.
    // 발화는 불 붙이고 잊는 호출이라 실패는 로그로만 남긴다 - 사람이 버튼을 다시 누르는 경로다.
    this.triggerResearch =
      options.triggerResearch ??
      ((jobId) => {
        void dispatchResearch(jobId).catch((error) => {
          console.error(`⚠️ [research] 발화 실패(job ${jobId}):`, error instanceof Error ? error.message : error);
        });
      });
    this.triggerPublishPrepare = options.triggerPublishPrepare ?? (() => {});
    this.triggerManuscriptsRefresh = options.triggerManuscriptsRefresh ?? (() => {});
    this.removeManifestTopic = options.removeManifestTopic ?? ((jobId) => removeManifestTopic(jobId));
    this.hasPublishHistory = options.hasPublishHistory ?? ((job) => defaultHasPublishHistory(job));
    this.triggerRevision =
      options.triggerRevision ?? ((jobId, feedback) => spawnDetachedTask("job:revise", [jobId, feedback]));
    this.triggerTranslation =
      options.triggerTranslation ??
      ((jobId, feedback) => spawnDetachedTask("job:translate", feedback ? [jobId, feedback] : [jobId]));
    this.findJobByEditRequestMessageId =
      options.findJobByEditRequestMessageId ??
      ((messageId) => ArticleJobRepository.findByEditRequestMessageId(messageId, this.track));
    this.findJobByImageEditRequestMessageId =
      options.findJobByImageEditRequestMessageId ??
      ((messageId) => ArticleJobRepository.findByImageEditRequestMessageId(messageId, this.track));
    this.loadArticlesByJobId = options.loadArticlesByJobId ?? ((jobId) => listArticlesByJobId(jobId));
    this.updateArticleContent =
      options.updateArticleContent ?? ((articleId, content) => updateArticle(articleId, { content }));
    this.getStoredOffset =
      options.getStoredOffset ?? ((receiverId) => TelegramOffsetRepository.getLastUpdateId(receiverId));
    this.advanceStoredOffset =
      options.advanceStoredOffset ??
      ((updateId, receiverId) => TelegramOffsetRepository.setLastUpdateId(updateId, receiverId));
    this.fetchUpdates = options.fetchUpdates ?? ((offset) => this.getUpdates(offset));
    this.sendTelegramRequest =
      options.sendTelegramRequest ??
      (async <T = unknown>(method: string, body: Record<string, unknown>): Promise<T | null> => {
        // 흔들리면 다시 보낸다(2026-11-13). 버튼 복원·콜백 응답도 한 번 끊기면 사용자가 누른 것이
        // 아무 일도 없었던 것처럼 끝난다. label은 method만 - URL에는 봇 토큰이 들어 있다.
        const response = await sendTelegramWithRetry(method, () =>
          fetch(`${TELEGRAM_API_BASE_URL}/bot${this.botToken}/${method}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          })
        );

        if (!response.ok) {
          // 오류 응답 본문에는 credential이 포함되지 않으므로 그대로 노출해도 안전하다.
          const bodyText = await response.text().catch(() => "");
          throw new Error(
            `Telegram ${method} 실패: ${response.status} ${response.statusText}${bodyText ? ` - ${bodyText}` : ""}`
          );
        }

        const json = (await response.json()) as { ok: boolean; result?: T; description?: string };
        if (!json.ok) throw new Error(`Telegram ${method} 실패: ${json.description ?? "알 수 없는 오류"}`);
        return json.result ?? null;
      });
  }

  /** track를 생략하면 메인봇(엔터)이다. 받은 봇이 곧 그 트랙이므로 이 봇이 만드는 job에 track을 새긴다. */
  static fromEnv(
    options: Omit<TelegramBotOptions, "botToken" | "chatId" | "track"> = {},
    track: Track = DEFAULT_TRACK
  ): TelegramBot {
    const { botToken, chatId } = resolveTrackCredentials(track);
    return new TelegramBot({ ...options, botToken, chatId, track });
  }

  // ---------- 핵심 처리 ----------

  /**
   * callback query 하나를 처리한다. 수신 경로와 무관하게 동작한다.
   *
   * 어떤 경우에도 예외를 밖으로 던지지 않게 하려는 것이 아니다 - DB 오류 같은 진짜 문제는
   * 호출자(pollOnce)가 update 단위로 잡아 나머지 update 처리를 계속한다.
   */
  async handleCallbackQuery(query: TelegramCallbackQuery): Promise<HandleCallbackResult> {
    // 핫이슈 스타 "✍️ 인물글"(pgo:)은 go/pass와 조회 대상이 달라(keyword_rankings가 아니라 run.metadata.people) 따로 처리한다.
    const personGo = parsePersonGoCallbackData(query.data);
    if (personGo) return this.handlePersonGo(query, personGo);

    const parsed = parseKeywordSelectionCallbackData(query.data);
    if (!parsed) {
      // 봇이 들어 있는 대화에는 다른 기능의 버튼이나 오래된 메시지가 섞일 수 있다. 정상 흐름이다.
      return { outcome: { status: "ignored", reason: "not_a_selection" }, message: "" };
    }

    // 봇 토큰이 유출되지 않아도, 봇이 초대된 다른 대화에서 온 callback은 거부해야 한다.
    const fromChatId = query.message?.chat?.id;
    if (fromChatId !== undefined && String(fromChatId) !== this.chatId) {
      return { outcome: { status: "ignored", reason: "wrong_chat" }, message: "" };
    }

    // callback_data는 참조 키만 담으므로 실제 키워드를 여기서 읽는다.
    // 조회 실패는 곧 "만료됐거나 위조된 callback_data"라는 뜻이다.
    const ranking = await this.loadRanking(parsed.runId, parsed.rank);
    if (!ranking) {
      return {
        outcome: { status: "expired" },
        message: "이미 만료된 항목입니다. 최신 키워드 알림에서 다시 선택해주세요.",
      };
    }

    const desiredStatus: ArticleJobStatus = parsed.action === "go" ? "selected" : "rejected";
    const { job, created } = await this.createJob(ranking, desiredStatus);

    if (created) {
      // Pass는 거부 이력만 남기면 끝이다 - 원고를 쓰지 않을 키워드에 LLM을 쓸 이유가 없다.
      if (parsed.action === "pass") {
        return { outcome: { status: "passed", job }, message: this.buildPassMessage(job) };
      }
      return this.completeGo(job);
    }

    // 여기부터는 이미 같은 (run, rank)에 결정이 기록돼 있는 경우다.
    if (job.status === desiredStatus) {
      return {
        outcome: { status: "unchanged", job },
        message: parsed.action === "go" ? `이미 선택한 키워드입니다.` : `이미 넘긴 키워드입니다.`,
      };
    }

    // 이미 조사/집필이 시작된 job은 되돌리지 않는다. 진행 중인 작업이 버튼 한 번에 사라지면 안 된다.
    if (job.status !== "selected" && job.status !== "rejected") {
      // Go를 이미 선택된 키워드에 다시 누른 경우(중복 탭·재전송)는 조용히 넘긴다 - 방금 "선택 완료"
      // 메시지를 받은 직후라 "변경할 수 없습니다"가 붙으면 불필요한 노이즈다. Pass로 되돌리려는
      // 시도만 "이미 진행 중"이라고 알린다(사용자가 되돌릴 수 없다는 걸 알아야 하므로).
      return {
        outcome: { status: "locked", job },
        message:
          parsed.action === "pass" ? `이미 진행 중이라 되돌릴 수 없습니다 (상태: ${job.status})` : "",
      };
    }

    // selected <-> rejected는 서로 바꿀 수 있다. 잘못 눌렀을 때 되돌릴 방법이 없으면 안 된다.
    const from = job.status;
    const updated = (await this.updateJobStatus(job.id, desiredStatus)) ?? job;

    if (parsed.action === "pass") {
      return { outcome: { status: "changed", job: updated, from }, message: this.buildPassMessage(updated) };
    }

    // rejected -> selected로 되돌렸으면 이제 제목이 필요하다.
    const result = await this.completeGo(updated);
    return { outcome: { status: "changed", job: updated, from }, message: result.message };
  }

  /**
   * "✍️ 인물글"(pgo:<run_id>:<rank>) 처리. 조회 실패 = 거부(go:와 같은 위조 검증 구조)이고, 이후 흐름은 기존 엔터
   * 트랙 그대로다(자료조사 → write 자동 → 통합 알림 → 뷰어까지; 발행 버튼 없음, 수동 복붙 2026-10-14). keyword_rankings 행은 만들지 않는다.
   */
  private async handlePersonGo(
    query: TelegramCallbackQuery,
    parsed: { runId: number; rank: number }
  ): Promise<HandleCallbackResult> {
    const fromChatId = query.message?.chat?.id;
    if (fromChatId !== undefined && String(fromChatId) !== this.chatId) {
      return { outcome: { status: "ignored", reason: "wrong_chat" }, message: "" };
    }

    const person = await this.loadPerson(parsed.runId, parsed.rank);
    if (!person) {
      return {
        outcome: { status: "expired" },
        message: "이미 만료된 항목입니다. 최신 핫이슈 스타 알림에서 다시 선택해주세요.",
      };
    }

    const { job, created } = await this.createPersonJob(person);
    if (created) return this.completeGo(job);

    // 같은 인물 버튼을 다시 누른 경우(중복 탭·재전송). 되돌리기(Pass)가 없는 버튼이라 상태 전환은 하지 않는다.
    return {
      outcome: job.status === "selected" ? { status: "unchanged", job } : { status: "locked", job },
      message: job.status === "selected" ? "이미 선택한 인물입니다." : "",
    };
  }

  /** Go 확정 처리: 제목을 만들어 저장하고 확인 메시지를 만든다. */
  private async completeGo(job: ArticleJobRow): Promise<HandleCallbackResult> {
    let titleSuggestions: string[] = [];

    if (this.generateTitles) {
      try {
        titleSuggestions = await this.generateTitles(job);
        if (titleSuggestions.length > 0) {
          await this.saveTitles(job.id, titleSuggestions);
        }
      } catch (error) {
        // 제목 생성 실패가 선택 자체를 무효로 만들면 안 된다 - job은 이미 만들어졌고,
        // 제목은 나중에 다시 만들 수 있다.
        const reason = error instanceof Error ? error.message : String(error);
        console.error("⚠️ 추천 제목 생성 실패 (job은 정상 생성됨) -", reason);
      }
    }

    return { outcome: { status: "created", job }, message: this.buildConfirmationMessage(job) };
  }

  private buildPassMessage(job: ArticleJobRow): string {
    return `⏭ <b>넘김</b>\n${escapeTelegramHtml(job.keyword)}`;
  }

  private buildResearchFailedMessage(job: ArticleJobRow, error: string): string {
    const titles = this.titleSuggestionsOf(job);
    const lines = [
      `⚠️ <b>자료조사 실패</b>`,
      ``,
      `<b>${escapeTelegramHtml(job.keyword)}</b>`,
      escapeTelegramHtml(error).slice(0, 400),
      ``,
      `다시 시도: <code>npm run job:research -- ${job.id}</code>`,
    ];
    if (titles.length > 0) {
      lines.push(``, `<b>추천 제목</b>`);
      titles.forEach((title, index) => lines.push(`${index + 1}. ${escapeTelegramHtml(title)}`));
    }
    return lines.join("\n");
  }

  private titleSuggestionsOf(job: ArticleJobRow): string[] {
    const raw = (job.metadata as Record<string, unknown> | null)?.titleSuggestions;
    return Array.isArray(raw) ? raw.filter((t): t is string => typeof t === "string") : [];
  }

  /** 주제 + 진행 안내만 남긴다(2026-09-04 사용자 요청) - category/점수/원문은 뺀다. */
  private buildConfirmationMessage(job: ArticleJobRow): string {
    // 2026-09-16 사용자 요청: "자료조사 시작"은 내부 단계명이라 사용자에게 와닿지 않는다 -
    // 실제로 기다리는 결과물(원고 초안)을 기준으로 문구를 바꾼다. 2026-09-15부터 조사 완료 후
    // "원고를 쓸까요?" 확인 없이 곧바로 집필까지 자동 진행되므로(runResearchStageCli.ts의
    // triggerWriting), 성공 경로에서는 이 메시지 다음으로 사용자가 실제로 받는 건 "조사 완료"가
    // 아니라 곧장 초안 준비 완료 알림이다 - 그래서 이 확인 메시지도 조사가 아니라 초안 준비를
    // 기준으로 안내한다. 시간 추정치도 조사(6~13분)+집필(7~11분) 합산 실측에 맞춰 올렸다.
    const lines = [
      `✅ <b>키워드 선택 완료</b>`,
      ``,
      `<b>${escapeTelegramHtml(job.keyword)}</b>`,
      ``,
      `📝 원고 초안을 준비하고 있습니다 (약 15~25분). 완료되면 초안을 보내드립니다. 이 버튼을 다시 누르지 않아도 됩니다.`,
    ];

    return lines.join("\n");
  }

  // ---------- 의학 주제 교차확인(원고 검수) ----------
  // SPRINT_2_DESIGN.md 5-2절. runArticleJob이 의학 주제로 판정한 원고는
  // article_jobs.metadata.requiresMedicalReview=true로 표시된다.
  //
  // 승인 버튼은 모든 원고 공통이다(SPRINT_3_DESIGN.md 8절, 2026-08-28): 예전에는 confirm이
  // requiresMedicalReview만 내리고 job.status는 건드리지 않았다("발행 승인은 이후 검수 단계에서
  // 이어집니다"). 이제 confirm 자체가 그 승인이다 - job.status와 최신 article.status를
  // approved로 전이시킨다. 의학 주제는 여기에 한 겹을 더한다: requiresMedicalReview가 켜져
  // 있으면 승인 시 그것도 함께 내린다. 버튼을 두 벌(발행 승인 / 의학 확인) 만들지 않는 이유는
  // 화면에 버튼 6개가 뜨면 무엇을 눌러야 하는지 알 수 없기 때문이다.
  //
  // ⚠️ 이 변경은 기존 의미를 바꾼다: 이 통합 이전에 confirm이 눌린 job은 requiresMedicalReview만
  // 내려가고 status는 review에 남아 있다 - approved로 만들려면 다시 confirm을 눌러야 한다.

  /**
   * "review:<action>:<jobId>" callback을 처리한다. handleCallbackQuery(키워드 선택)와 완전히
   * 다른 대상·액션 집합이라 별도 메서드로 둔다 - pollOnce가 키워드 선택 파싱이 실패했을 때만
   * 이걸 시도한다.
   */
  async handleArticleReviewCallback(query: TelegramCallbackQuery): Promise<HandleArticleReviewResult> {
    const parsed = parseArticleReviewCallbackData(query.data);
    if (!parsed) {
      return { outcome: { status: "ignored", reason: "not_a_review" }, message: "" };
    }

    const fromChatId = query.message?.chat?.id;
    if (fromChatId !== undefined && String(fromChatId) !== this.chatId) {
      return { outcome: { status: "ignored", reason: "wrong_chat" }, message: "" };
    }

    const job = await this.loadJobById(parsed.jobId);
    if (!job) {
      return { outcome: { status: "job_not_found" }, message: "해당 원고를 찾을 수 없습니다(이미 정리됐을 수 있습니다)." };
    }

    // 2026-09-16 실측 사고: 검수 버튼(승인/수정 필요/반려)은 결정 후에도 재클릭 가능한 상태로
    // 남는다(markReviewButtonsDecided는 라벨만 "✅ 수정 필요"처럼 바꿀 뿐 버튼을 없애지 않는다).
    // 실수로 두 번 누르면(다른 update_id의 진짜 별개 탭 - 웹훅 중복이 아님을 GH Actions 로그로
    // 확인) 매번 전체 로직이 다시 돈다 - "수정 필요"는 새 프롬프트를 또 보내 editRequestMessageId를
    // 덮어써서, 사용자가 먼저 받은 메시지에 답장해도 매칭이 안 되고 그 답장이 영영 무시된다(가장
    // 심각한 사례 - 원고가 통째로 멈춘다). "승인"/"반려"는 데이터가 깨지진 않지만 메시지가 중복
    // 발송된다. 그래서 이미 같은 결정이 내려져 있으면 부작용(재발송/메타데이터 갱신)을 건너뛰고
    // 짧은 안내만 돌려준다.
    if (parsed.action === "discard" && job.status === "rejected") {
      return {
        outcome: { status: "already_reviewed", action: "discard", job },
        message: `🗑 이미 반려된 원고입니다.\n${escapeTelegramHtml(job.keyword)}`,
      };
    }

    // 반려된 원고에 남은 오래된 ✏️ 버튼 - 수정 요청을 받으면 반려한 원고가 다시 살아나 헷갈린다.
    if (parsed.action === "edit" && job.status === "rejected") {
      return {
        outcome: { status: "blocked", action: "edit", job },
        message: `🗑 <b>반려된 원고입니다</b>\n${escapeTelegramHtml(job.keyword)}\n\n수정 요청을 받지 않았습니다.`,
      };
    }

    if (
      parsed.action === "edit" &&
      job.metadata.reviewDecision === "needs_edit" &&
      job.metadata.editRequestMessageId
    ) {
      return {
        outcome: { status: "already_reviewed", action: "edit", job },
        message:
          `✏️ 이미 수정 필요로 표시돼 있습니다.\n${escapeTelegramHtml(job.keyword)}\n\n` +
          `앞서 보낸 "이 메시지에 답장으로 수정 방향을 적어주세요" 메시지에 답장해주세요.`,
      };
    }

    if (parsed.action === "confirm" && job.status === "approved") {
      return {
        outcome: { status: "already_reviewed", action: "confirm", job },
        message: `✅ 이미 승인된 원고입니다.\n${escapeTelegramHtml(job.keyword)}`,
      };
    }

    if (parsed.action === "discard") {
      // 통합 알림의 🗑(PIPELINE-MERGE-2026-10.md §1-b): 발행됐거나 발행 중인 원고는 반려로 되돌릴 수 없다. 이미지는 반려 7일 뒤
      // storage-cleanup이 지우는데, 발행 이력이 있으면 지우면 안 되므로 여기서 먼저 막는다.
      if (await this.hasPublishHistory(job)) {
        return {
          outcome: { status: "blocked", action: "discard", job },
          message:
            `🚫 <b>이미 발행됐거나 발행 중인 원고는 반려할 수 없어요</b>\n${escapeTelegramHtml(job.keyword)}\n\n` +
            `올라간 글은 해당 블로그에서 직접 내려 주세요.`,
        };
      }
      const rejectedAt = new Date().toISOString();
      const updated = (await this.updateJobStatus(job.id, "rejected")) ?? job;
      await this.mergeJobMetadata(job.id, {
        reviewDecision: "discarded",
        reviewedAt: rejectedAt,
        // storage-cleanup이 "반려 후 7일"을 셀 기준(PIPELINE-MERGE §4). rejectArticleJob(조사 단계 중단)과 같은 키를 쓴다.
        rejectedAt,
        rejectedVia: "telegram-review",
        rejectedAtStatus: job.status,
        // 의학 주제였다면 이력에도 남긴다(구 필드명 유지 - 과거 job과 조회 방식을 맞춘다).
        ...(job.metadata.requiresMedicalReview
          ? { medicalReviewDecision: "discarded", medicalReviewedAt: new Date().toISOString() }
          : {}),
      });
      // 뷰어에서 뺀다. 아직 준비 전이라 행이 없어도 오류가 아니다. 삭제가 실패해도 반려 자체는 유효하다 - 폴러·발행 콜백이
      // rejected 상태를 보고 막으므로, 뷰어에 남은 카드는 다음 재배포 때 정리된다.
      let manifestNote = "";
      try {
        await this.removeManifestTopic(job.id);
        if (job.metadata.channelManuscriptsReadyAt) this.triggerManuscriptsRefresh();
      } catch (error) {
        console.error("⚠️ 반려 원고의 뷰어 manifest 행 삭제 실패:", error instanceof Error ? error.message : error);
        manifestNote = "\n\n⚠️ 원고 페이지에서 바로 빠지지 않았을 수 있어요(발행은 막혀 있습니다).";
      }
      return {
        outcome: { status: "reviewed", action: "discard", job: updated },
        message: `🗑 <b>반려됨</b>\n${escapeTelegramHtml(job.keyword)}${manifestNote}`,
      };
    }

    if (parsed.action === "edit") {
      // job.status는 review에 남긴다(승인 아님) - "확인했지만 손볼 곳이 있다"는 뜻이라, 실제로
      // 수정된 뒤 다시 confirm이 눌릴 때까지 계속 검수 대기 상태여야 한다. requiresMedicalReview도
      // 켜져 있었다면 그대로 true로 남긴다(같은 이유).
      //
      // 2026-09-15부터 "수정 후 원고를 다시 만들어주세요"로 끝내지 않고, 답장으로 수정 방향을
      // 받아 자동 재작성한다(사용자 요청). 이 메서드가 직접 sendMessage로 요청 메시지를 보내
      // message_id를 얻어야 해서(반환값이 필요) 기존 return-then-caller-sends 패턴 대신 여기서
      // 바로 보낸다 - message를 빈 문자열로 돌려 respondToArticleReview가 중복 발송하지 않게 한다.
      const timestamp = new Date().toISOString();
      const sent = await this.sendMessage(
        `✏️ <b>수정 필요로 표시함</b>\n${escapeTelegramHtml(job.keyword)}\n\n` +
          `이 메시지에 <b>답장(reply)</b>으로 수정 방향을 적어주세요. 그대로 반영해 다시 작성해 드립니다.`
      ).catch(() => null);
      await this.mergeJobMetadata(job.id, {
        reviewDecision: "needs_edit",
        reviewedAt: timestamp,
        editRequestMessageId: sent?.message_id ?? null,
        ...(job.metadata.requiresMedicalReview
          ? { medicalReviewDecision: "needs_edit", medicalReviewedAt: timestamp }
          : {}),
      });
      return {
        outcome: { status: "reviewed", action: "edit", job },
        message: "",
      };
    }

    // 사용설명서 트랙(개편3): 한글 원고 ✅는 **최종 승인이 아니다** - 영어본을 만들어 한 번 더 승인받는다
    // (RESTRUCTURE-PLAN-2026-10.md §4.3 "한글 승인 -> 영어본 생성 -> 영어본+한글 대역 요약 재승인 -> 발행").
    // 영어본 단계(english_review)의 ✅만 아래 공통 승인 경로를 탄다.
    const isKoreaplain = trackOfJob(job) === KOREAPLAIN_TRACK;
    const ksceneStage = koreaplainStageOf(job);
    if (parsed.action === "confirm" && isKoreaplain && ksceneStage !== "english_review") {
      if (isTranslationInProgress(job)) {
        return {
          outcome: { status: "already_reviewed", action: "confirm", job },
          message: `⏳ 이미 영어본을 만드는 중입니다.\n${escapeTelegramHtml(job.keyword)}\n\n완료되면 영어본 재승인 메시지가 도착합니다.`,
        };
      }
      const startedAt = new Date().toISOString();
      await this.mergeJobMetadata(job.id, {
        reviewDecision: "confirmed",
        reviewedAt: startedAt,
        koreanApprovedAt: (job.metadata.koreanApprovedAt as string | undefined) ?? startedAt,
        ksceneStage: "translating",
        translateStartedAt: startedAt,
      });
      // 영어본 수정 요청 뒤에 생성이 실패했다면 "다시 만들기"가 그 수정 방향을 이어받는다.
      const pendingFeedback =
        ksceneStage === "translation_failed" && typeof job.metadata.translationFeedback === "string"
          ? job.metadata.translationFeedback
          : undefined;
      this.triggerTranslation(job.id, pendingFeedback);
      return {
        outcome: { status: "reviewed", action: "confirm", job },
        message:
          `✅ <b>한글 원고 승인됨</b>\n${escapeTelegramHtml(job.keyword)}\n\n` +
          (shouldSkipEnglishReview(job)
            ? `🌏 영어본을 만들고 이미지까지 준비합니다(약 10분). 완료되면 이미지가 포함된 영어본을 발행 버튼과 함께 보내드립니다.`
            : `🌏 영어본을 만듭니다(약 3~8분). 완료되면 영어본과 한글 대역 요약으로 한 번 더 승인을 요청합니다.`),
      };
    }

    // confirm: 승인이다. job.status와 최신 article.status를 approved로 전이시킨다.
    const timestamp = new Date().toISOString();
    const wasMedical = Boolean(job.metadata.requiresMedicalReview);

    await this.mergeJobMetadata(job.id, {
      reviewDecision: "confirmed",
      reviewedAt: timestamp,
      ...(isKoreaplain ? { englishApprovedAt: timestamp } : {}),
      ...(wasMedical
        ? { requiresMedicalReview: false, medicalReviewDecision: "confirmed", medicalReviewedAt: timestamp }
        : {}),
    });
    const updated = (await this.updateJobStatus(job.id, "approved")) ?? job;

    const article = await this.findLatestArticleByJobId(job.id);
    if (article) {
      await this.updateArticleStatus(article.id, "approved");
    }
    this.triggerPublishPrepare();
    // 이미지 브리프 자동 발송(TelegramBot의 옛 sendImageBrief 주입 지점)은 여기서 뺐다
    // (2026-08-28 재작업): 이미지가 이제 runWritingStage 단계에서 AI로 자동 생성돼 원고에 이미
    // 삽입된 채로 승인 대기 중이었다 - 승인 시점에 "브리프를 만들어드릴게요"를 또 보내면 이미
    // 있는 이미지와 헷갈린다. buildImageBrief/notifyImageBrief 모듈 자체는 남겨뒀다 - 생성된
    // 이미지가 부적절해 사람이 직접 검색한 대체 이미지로 바꾸고 싶을 때 쓸 수동 경로(job:image)로
    // 재활용할 수 있다.

    return {
      outcome: { status: "reviewed", action: "confirm", job: updated },
      message: isKoreaplain
        ? `✅ <b>영어본 승인됨</b>\n${escapeTelegramHtml(job.keyword)}\n\n이미지를 준비한 뒤 🔵 Blogger 발행 버튼을 보내드립니다.`
        : `✅ <b>승인됨</b>\n${escapeTelegramHtml(job.keyword)}` +
          (wasMedical ? "\n의학 정보 교차확인도 함께 완료됐습니다." : ""),
    };
  }

  /**
   * "수정 필요" 뒤 사용자가 보낸 답장 텍스트를 처리한다. callback_query가 아니라 일반 message라
   * processUpdate에서 별도로 분기해 호출한다(handleCallbackQuery류와 완전히 다른 입력 형태).
   */
  async handleEditFeedbackMessage(message: TelegramMessage): Promise<HandleEditFeedbackResult> {
    if (String(message.chat.id) !== this.chatId) {
      return { outcome: { status: "ignored", reason: "wrong_chat" }, message: "" };
    }

    const replyToId = message.reply_to_message?.message_id;
    if (replyToId === undefined) {
      return { outcome: { status: "ignored", reason: "not_a_reply" }, message: "" };
    }

    const feedback = message.text?.trim();
    if (!feedback) {
      return { outcome: { status: "ignored", reason: "empty_text" }, message: "" };
    }

    const job = await this.findJobByEditRequestMessageId(replyToId);
    if (!job) {
      // "수정 필요" 요청과 무관한 답장(다른 메시지에 답장했거나, 이미 처리된 요청)이다 - 조용히
      // 무시한다. 여기서 뭔가를 보내면 봇과 상관없는 대화에도 답장을 달게 된다.
      return { outcome: { status: "ignored", reason: "no_matching_job" }, message: "" };
    }

    // 같은 요청에 두 번째 답장이 와도 재작성을 두 번 트리거하지 않도록 즉시 지운다 - 다음
    // "수정 필요" 클릭이 새 editRequestMessageId를 다시 채운다.
    await this.mergeJobMetadata(job.id, { editRequestMessageId: null, lastEditFeedback: feedback });

    // 사용설명서 트랙의 영어본 재승인 단계에서 온 수정 요청은 **한글 원고를 다시 쓰지 않고** 영어본만 다시 만든다
    // (사실의 기준은 한글 원고 그대로). 한글 검수 단계의 수정 요청은 기존처럼 재작성(job:revise)이다.
    if (trackOfJob(job) === KOREAPLAIN_TRACK && isAutoApproved(job) && koreaplainStageOf(job) === "translating") {
      // 통합 흐름에서 영어본 수정이 이미 돌고 있다 - 한글 재작성(job:revise)으로 새지 않게 막는다.
      return {
        outcome: { status: "ignored", reason: "no_matching_job" },
        message: `⏳ 영어본을 수정하는 중입니다.\n${escapeTelegramHtml(job.keyword)}\n\n완료된 뒤 새 알림에서 다시 요청해 주세요.`,
      };
    }
    if (trackOfJob(job) === KOREAPLAIN_TRACK && koreaplainStageOf(job) === "english_review") {
      // 영어본 재생성이 실패해도 "다시 만들기"가 이 수정 방향을 잃지 않게 남겨 둔다(성공하면 번역 단계가 지운다).
      await this.mergeJobMetadata(job.id, { translationFeedback: feedback });
      this.triggerTranslation(job.id, feedback);
      return {
        outcome: { status: "accepted", job },
        message:
          `🔄 <b>영어본 수정 반영 중</b>\n${escapeTelegramHtml(job.keyword)}\n\n` +
          (isAutoApproved(job)
            ? `말씀하신 방향으로 영어본을 다시 만들고 있습니다. 완료되면 이미지를 맞춰 발행 버튼과 함께 다시 보내드립니다.`
            : `말씀하신 방향으로 영어본을 다시 만들고 있습니다. 완료되면 새 영어본으로 다시 승인을 요청합니다.`),
      };
    }
    this.triggerRevision(job.id, feedback);

    return {
      outcome: { status: "accepted", job },
      message:
        `🔄 <b>수정 반영 중</b>\n${escapeTelegramHtml(job.keyword)}\n\n` +
        `말씀하신 방향으로 다시 작성하고 있습니다. 완료되면 새 초안을 보내드립니다.`,
    };
  }

  // ---------- 자료조사 체크포인트(진행/중단) ----------
  // SPRINT_2_DESIGN.md 13-3절 ①, 2026-08-28 추가.

  /** job이 아직 조사 단계에 머물러 있는지(write/reject 둘 다 아직 유효한지) 확인한다. */
  private isStillAtResearchCheckpoint(job: ArticleJobRow): boolean {
    return job.status === "researching" || job.status === "selected";
  }

  /**
   * writing 상태로 머문 지 WRITE_STUCK_THRESHOLD_MS를 넘었는지(=이전 시도가 죽었다고 볼 수 있는지).
   * 맥미니 제미나이 집필을 기다리는 job(writer 3단계, geminiWrite 대기 중)은 시한(75분)+5분까지 멈춘 것으로 보지 않는다 -
   * 그 전에 [다시 시도]를 주면 맥이 쓰는 중에 Claude 집필이 겹쳐 뜬다.
   */
  private isWriteStuck(job: ArticleJobRow): boolean {
    const elapsedMs = Date.now() - new Date(job.updated_at).getTime();
    const threshold = isGeminiWritePending(readGeminiWrite(job.metadata)) ? GEMINI_WRITE_DEADLINE_MS + 5 * 60 * 1000 : WRITE_STUCK_THRESHOLD_MS;
    return elapsedMs >= threshold;
  }

  /** 작성/조사 실패가 기록돼 있는지(runArticleJob이 실패 때 metadata.lastError에 "[writing] ..."/"[research] ..."를 남긴다). */
  private hasKnownWriteFailure(job: ArticleJobRow): boolean {
    const lastError = (job.metadata as Record<string, unknown> | null)?.lastError;
    return typeof lastError === "string" && (lastError.startsWith("[writing]") || lastError.startsWith("[research]"));
  }

  /**
   * "research:rerun:<jobId>" - 자료 부족으로 글을 못 쓴 job의 자료조사를 처음부터 다시 돌린다(2026-10-02).
   * 실패가 기록된 job만 받는다. 기록(lastError)을 먼저 지워 같은 버튼을 한 번 더 눌러도 조사가 두 번 뜨지
   * 않게 하고, forceFreshResearch로 "2시간 내 조사 파일 재사용"을 끈다(안 끄면 막힌 파일이 그대로 쓰인다).
   */
  private async handleResearchRerun(job: ArticleJobRow): Promise<HandleResearchDecisionResult> {
    const inFlow = job.status === "writing" || job.status === "researching";
    if (!inFlow || !this.hasKnownWriteFailure(job)) {
      return {
        outcome: { status: "rerun_rejected", job },
        message: inFlow ? `⏳ 이미 다시 진행 중이에요.` : `⏭ 이미 다른 단계로 넘어간 작업이에요.`,
      };
    }
    await this.mergeJobMetadata(job.id, { lastError: null, forceFreshResearch: true });
    this.triggerResearch(job.id);
    return {
      outcome: { status: "rerun_started", job },
      message:
        `🔍 <b>자료조사를 다시 시작합니다</b>\n${escapeTelegramHtml(job.keyword)}\n\n` +
        `조사가 끝나면 이어서 원고 작성까지 진행해요.`,
    };
  }

  private buildRetryKeyboard(jobId: string): TelegramInlineKeyboard {
    return [[{ text: "🔄 다시 시도", callback_data: buildResearchDecisionCallbackData("retry", jobId) }]];
  }

  /**
   * "research:retry:<jobId>" - writing에 오래 멈춰 죽은 것으로 보이는 job을 재시도한다. 상태를
   * writing에서 되돌리지 않는 게 의도된 설계라(runArticleJob.ts 참고, 이미 모은 근거·자료조사
   * 파일 재사용) 여기서는 상태를 바꾸지 않고 triggerWriting만 다시 띄운다.
   */
  private async handleWriteRetry(job: ArticleJobRow): Promise<HandleResearchDecisionResult> {
    if (job.status !== "writing") {
      return {
        outcome: { status: "retry_rejected", job },
        message: `⏭ 이미 다른 상태로 진행됐습니다 (상태: ${job.status})`,
      };
    }
    // 작성이 "실패했다고 알려진" job은 기다릴 필요 없이 바로 재시도한다(2026-10-02) - 실패 알림의
    // [다시 시도] 버튼이 25분 뒤에야 먹으면 쓸모가 없다. 판정은 metadata.lastError(실패 시 기록)다.
    const failedKnown = this.hasKnownWriteFailure(job);
    if (!failedKnown && !this.isWriteStuck(job)) {
      // 두 번째 탭 등 경합 - 아직 임계값 전이면 실제로 도는 중일 수 있어 재시도를 거부한다.
      return {
        outcome: { status: "retry_rejected", job },
        message: `⏳ 아직 진행 중일 수 있습니다. 조금 더 기다린 뒤에도 안 오면 다시 시도해주세요.`,
      };
    }
    // 실패 기록을 먼저 지워 같은 버튼을 한 번 더 눌러도 집필이 두 번 뜨지 않게 한다.
    if (failedKnown) await this.mergeJobMetadata(job.id, { lastError: null });
    this.triggerWriting(job.id);
    return {
      outcome: { status: "retry_started", job },
      message:
        `🔄 <b>원고 작성을 다시 시작합니다</b>\n${escapeTelegramHtml(job.keyword)}\n\n` +
        `이전 시도가 응답 없이 멈춘 것으로 보입니다. 완료되면 원고가 도착합니다.`,
    };
  }

  /**
   * "publish:<jobId>" callback을 처리한다 - **원고 준비 완료 알림의 발행 버튼**(2026-09-19).
   *
   * 사람이 원고 페이지에서 이미지까지 본 뒤 누르는 것이므로 **공개 발행**(asDraft: false)이다.
   * 전역 BLOGGER_PUBLISH_AS_DRAFT는 건드리지 않는다 - 그걸 뒤집으면 자동 폴링 경로까지 공개가 돼
   * 사람이 안 본 원고가 나간다.
   *
   * 여기서 바로 발행한다(별도 워크플로우로 넘기지 않는다): 배리에이션 원고가 이미 있으므로 LLM
   * 호출이 없고, 이미지 치환 + HTML 변환 + Blogger API 한 번이라 수 초면 끝난다.
   */
  async handlePublishDecisionCallback(query: TelegramCallbackQuery): Promise<HandlePublishDecisionResult> {
    const parsed = parsePublishDecisionCallbackData(query.data);
    if (!parsed) {
      return { outcome: { status: "ignored", reason: "not_a_publish_decision" }, message: "" };
    }

    const fromChatId = query.message?.chat?.id;
    if (fromChatId !== undefined && String(fromChatId) !== this.chatId) {
      return { outcome: { status: "ignored", reason: "wrong_chat" }, message: "" };
    }

    const job = await this.loadJobById(parsed.jobId);
    if (!job) {
      return { outcome: { status: "job_not_found" }, message: "해당 job을 찾을 수 없습니다(이미 정리됐을 수 있습니다)." };
    }

    // 반려된 원고는 발행하지 않는다(통합 알림 🗑 이후 남은 오래된 알림의 버튼, PIPELINE-MERGE §1-b).
    if (job.status === "rejected" && (parsed.action === "naver" || parsed.action === "tistory" || parsed.action === "blogspot")) {
      return {
        outcome: { status: "job_rejected", action: parsed.action },
        message: `🗑 <b>반려된 원고입니다</b>\n${escapeTelegramHtml(job.keyword)}\n\n발행을 접수하지 않았습니다.`,
      };
    }

    // person은 자동 발행 제외(수동 복붙 운영, 2026-10-14). 이미지 수정·내려받기는 그대로 받는다.
    if (isManualPublishOnly(job) && (parsed.action === "naver" || parsed.action === "tistory" || parsed.action === "blogspot")) {
      return {
        outcome: { status: "manual_only", action: parsed.action },
        message: `✋ <b>자동 발행하지 않는 원고입니다</b>\n${escapeTelegramHtml(job.keyword)}\n\n${escapeTelegramHtml(MANUAL_PUBLISH_ONLY_REASON)}`,
      };
    }

    // 네이버 발행 버튼 일시 해제(2026-10-16 미스클릭 방지) - 새 알림에는 버튼이 안 붙지만 옛 메시지의 버튼은 남아 있다.
    if (isPublishActionPaused(parsed.action)) {
      return {
        outcome: { status: "manual_only", action: parsed.action },
        message: `⏸ <b>발행 버튼이 일시 해제 상태입니다</b>\n${escapeTelegramHtml(job.keyword)}\n\n${escapeTelegramHtml(NAVER_PUBLISH_PAUSED_REASON)}`,
      };
    }

    // 서버 측 트랙-채널 검증(개편2.5 B-2): 버튼은 트랙별로 다르게 붙지만, 오래된 알림의 버튼이나 다른 트랙 채팅의
    // 콜백이 와도 job 트랙에 안 맞는 채널로는 발행하지 않는다.
    if (parsed.action === "naver" || parsed.action === "tistory" || parsed.action === "blogspot") {
      const jobTrack = trackOfJob(job);
      if (!isChannelAllowedForTrack(jobTrack, parsed.action)) {
        return {
          outcome: { status: "channel_mismatch", action: parsed.action },
          message: [
            "🚫 <b>이 원고는 그 채널로 발행할 수 없습니다</b>",
            "",
            `<b>${escapeTelegramHtml(job.keyword)}</b>`,
            // 채널이 하나도 없는 트랙(2026-11-21 티스토리 중단 뒤의 사회, scenepick)은 뷰어 복사가 유일한 길이다.
            TRACK_PUBLISH_CHANNELS[jobTrack].length > 0
              ? `${TRACK_LABEL[jobTrack]} 트랙 원고는 ${TRACK_PUBLISH_CHANNELS[jobTrack].map((c) => PUBLISH_RETRY_LABEL[c]).join(" / ")} 버튼으로만 발행합니다.`
              : `${TRACK_LABEL[jobTrack]} 트랙은 발행 버튼이 없습니다(티스토리 운영 중단, 2026-11-21). 원고 페이지에서 복사해 직접 올려 주세요.`,
          ].join("\n"),
        };
      }
    }

    // 수정 반영·이미지 교체가 진행 중이면 발행을 받지 않는다(2026-10-07). 발행은 DB 원고·이미지를 읽으므로 지금 누르면
    // 반영 직전의 옛 글이 나간다. 10분 넘게 진행 중이면(stale) 반영이 죽은 것으로 보고 막지 않는다.
    if (parsed.action === "naver" || parsed.action === "tistory" || parsed.action === "blogspot") {
      if (readEditPending(job.metadata).state === "pending") {
        return {
          outcome: { status: "edit_pending", action: parsed.action },
          message: [
            "⏳ <b>수정 반영 진행 중 — 잠시 후 다시 누르세요</b>",
            "",
            `<b>${escapeTelegramHtml(job.keyword)}</b>`,
            "뷰어에서 보낸 수정·이미지 교체가 아직 저장되는 중입니다(보통 1~2분). 발행은 접수하지 않았습니다.",
          ].join("\n"),
        };
      }
    }

    // 2026-09-22 네이버 재개로 버튼이 3개가 됐다. **분기가 없으면 어떤 버튼을 눌러도 Blogspot이
    // 발행된다** - 동작별로 확실히 갈라 놓는다.
    if (parsed.action === "naver") {
      // 네이버는 로그인된 브라우저가 필요해 여기(GitHub Actions)서 끝낼 수 없다. 요청만 남기고
      // 맥의 로컬 폴러가 집어 간다 - 맥이 꺼져 있으면 켜질 때 처리된다(요청은 DB에 남는다).
      const queued = await this.requestNaverPublish(job);
      return {
        outcome: { status: "queued", action: "naver" },
        message: [
          queued.queued ? "🟢 <b>네이버 발행을 예약했습니다</b>" : "ℹ️ <b>이미 예약돼 있습니다</b>",
          "",
          `<b>${escapeTelegramHtml(job.keyword)}</b>`,
          queued.queued
            ? "맥이 켜져 있으면 곧 올라갑니다. 완료되면 주소를 보내드립니다."
            : escapeTelegramHtml(queued.reason ?? ""),
        ].join("\n"),
      };
    }

    if (parsed.action === "tistory") {
      // 티스토리도 공식 API가 없다 - 요청만 남기고 맥미니 폴러가 로그인된 브라우저로 올린다. 로그인이 풀려
      // 있으면 폴러가 "대기"로 두고 알려 준다(tistoryPublishQueue.ts).
      const queued = await this.requestTistoryPublish(job);
      return {
        outcome: { status: "queued", action: "tistory" },
        message: [
          queued.queued ? "🟠 <b>티스토리 발행을 예약했습니다</b>" : "ℹ️ <b>이미 예약돼 있습니다</b>",
          "",
          `<b>${escapeTelegramHtml(job.keyword)}</b>`,
          queued.queued
            ? "맥미니가 켜져 있으면 곧 올라갑니다. 뷰어에서 고친 내용은 '💾 수정본 저장'을 누른 것까지만 들어갑니다. 완료되면 주소를 보내드립니다."
            : escapeTelegramHtml(queued.reason ?? ""),
        ].join("\n"),
      };
    }

    if (parsed.action === "export") {
      // 맥 보관함 내보내기는 맥 디스크에 쓰는 일이라 여기(GitHub Actions)서 끝낼 수 없다.
      // 네이버와 같은 구조 - 요청만 남기고 맥의 폴러(job:export-poll)가 집어 간다.
      const queued = await this.requestManuscriptExport(job);
      return {
        outcome: { status: "queued", action: "export" },
        message: [
          queued.queued ? "⬇️ <b>맥으로 내려받기를 요청했습니다</b>" : "ℹ️ <b>이미 요청돼 있습니다</b>",
          "",
          `<b>${escapeTelegramHtml(job.keyword)}</b>`,
          queued.queued
            ? "맥이 켜져 있으면 1분 안에 보관함에 들어옵니다. 끝나면 폴더 경로를 보내드립니다."
            : escapeTelegramHtml(queued.reason ?? ""),
        ].join("\n"),
      };
    }

    if (parsed.action === "images") {
      // 자리 목록을 보여주고 **답장**을 기다린다. 여기서 바로 재수집하지 않는 이유는, 어느
      // 자리가 마음에 안 드는지 사람만 알기 때문이다(빈 자리는 지정 없이도 자동으로 채운다).
      const images = readJobManuscriptImages(job);
      const lines = images.length
        ? images.map((image) => {
            const mark = image.url ? "🖼" : "⬜";
            return `${mark} ${image.index}번 ${escapeTelegramHtml((image.description ?? "").slice(0, 34))}`;
          })
        : ["(이미지 자리가 없습니다)"];
      const empty = images.filter((image) => !image.url).length;

      const sent = await this.sendMessage(
        [
          "🖼 <b>이미지 수정</b>",
          "",
          `<b>${escapeTelegramHtml(job.keyword)}</b>`,
          ...lines,
          "",
          empty > 0 ? `빈 자리 ${empty}개는 지정하지 않아도 다시 채웁니다.` : "빈 자리는 없습니다.",
          "",
          "이 메시지에 <b>답장</b>으로 바꾸고 싶은 자리를 적어주세요.",
          "예) <code>2번은 인물 단독샷으로, 5번은 제품 컷으로</code>",
          "번호만 적으면 그 자리를 그냥 다시 찾습니다. 빈 자리만 채우려면 <code>없음</code>이라고 답장하세요.",
          "원고 페이지의 <b>후보 보기</b>에서 고르려면 <code>1번 후보3</code>처럼 적으세요.",
        ].join("\n")
      ).catch(() => null);

      await this.mergeJobMetadata(job.id, { imageEditRequestMessageId: sent?.message_id ?? null });

      // 안내는 위에서 이미 보냈다 - message를 비워 중복 발송을 막는다.
      return { outcome: { status: "queued", action: "images" }, message: "" };
    }

    if (parsed.action !== "blogspot") {
      return {
        outcome: { status: "not_wired", action: parsed.action },
        message: [
          "🚧 <b>아직 연결되지 않은 동작입니다</b>",
          "",
          `<b>${escapeTelegramHtml(job.keyword)}</b>`,
          "이 버튼을 눌러도 아무 일도 일어나지 않습니다(발행되지 않습니다).",
        ].join("\n"),
      };
    }

    const published = await this.publishToBlogspot(parsed.jobId);

    if (!published.ok) {
      return {
        outcome: { status: "failed", reason: published.reason },
        message: [
          "⚠️ <b>발행하지 못했습니다</b>",
          "",
          `<b>${escapeTelegramHtml(job.keyword)}</b>`,
          escapeTelegramHtml(published.detail),
          "",
          "원고 페이지에서 복사해 직접 발행해 주세요.",
        ].join("\n"),
      };
    }

    // 이미 공개된 글을 또 누른 경우다. 초안이 남아 있으면 publishArticleToBlogspot이
    // posts.publish로 공개 전환하므로 여기까지 오지 않는다(2026-09-19).
    if (published.alreadyDone) {
      return {
        outcome: { status: "already_done", url: published.url },
        message: [
          "ℹ️ <b>이미 발행된 글입니다</b>",
          "",
          `<b>${escapeTelegramHtml(job.keyword)}</b>`,
          escapeTelegramHtml(published.url),
        ].join("\n"),
      };
    }

    // 이미지 복사 경고는 **발행 알림에 적는다**(2026-11-12). 공개 Pages 복사가 삐끗하면 본문 이미지가
    // 404가 되거나 Supabase 핫링크로 나가는데, 전에는 러너 로그에만 남아 사용자가 다음 날 점검
    // 알림까지 몰랐다(그날 세 편 중 가운데 글의 이미지 7장이 조용히 전부 404였다).
    const imageWarnings = published.imageWarnings ?? [];
    return {
      outcome: { status: "published", url: published.url },
      message: [
        published.updatedExisting
          ? "♻️ <b>수정본으로 글을 갱신했습니다</b>"
          : published.isDraft
            ? "📝 <b>초안으로 올렸습니다</b>"
            : "🚀 <b>블로그에 발행했습니다</b>",
        "",
        `<b>${escapeTelegramHtml(job.keyword)}</b>`,
        escapeTelegramHtml(published.url),
        ...(imageWarnings.length > 0
          ? [
              "",
              `⚠️ <b>이미지 처리 경고 ${imageWarnings.length}건</b> - 본문 이미지를 눈으로 확인해 주세요`,
              ...imageWarnings.slice(0, 3).map((warning) => `· ${escapeTelegramHtml(warning)}`),
              `복구: <code>npm run images:repair-pages -- ${escapeTelegramHtml(job.id)} --apply</code>`,
            ]
          : []),
      ].join("\n"),
    };
  }

  /**
   * "research:<action>:<jobId>" callback을 처리한다. handleCallbackQuery/handleArticleReviewCallback과
   * 완전히 다른 대상·액션 집합이라 별도 메서드로 둔다 - pollOnce가 둘 다 실패했을 때만 이걸 시도한다.
   */
  async handleResearchDecisionCallback(query: TelegramCallbackQuery): Promise<HandleResearchDecisionResult> {
    const parsed = parseResearchDecisionCallbackData(query.data);
    if (!parsed) {
      return { outcome: { status: "ignored", reason: "not_a_research_decision" }, message: "" };
    }

    const fromChatId = query.message?.chat?.id;
    if (fromChatId !== undefined && String(fromChatId) !== this.chatId) {
      return { outcome: { status: "ignored", reason: "wrong_chat" }, message: "" };
    }

    const job = await this.loadJobById(parsed.jobId);
    if (!job) {
      return { outcome: { status: "job_not_found" }, message: "해당 job을 찾을 수 없습니다(이미 정리됐을 수 있습니다)." };
    }

    if (parsed.action === "retry") {
      return this.handleWriteRetry(job);
    }
    if (parsed.action === "rerun") {
      return this.handleResearchRerun(job);
    }

    // 작성이 실패한 job(자료 부족 등)은 status가 writing에 남는다 - 실패 알림의 [반려]가 먹어야 한다(2026-10-02).
    const rejectableFailure = parsed.action === "reject" && job.status === "writing" && this.hasKnownWriteFailure(job);
    if (!this.isStillAtResearchCheckpoint(job) && !rejectableFailure) {
      // 중복 클릭이거나, 이미 다른 경로(터미널 등)로 write/reject가 끝난 뒤 눌린 경우다.
      // 집필은 수 분 걸려 사용자가 여러 번 누르기 쉬우므로, 두 번째 탭에도 "지금 진행 중"이라고
      // 분명히 알려준다(무음으로 넘기면 오히려 더 누른다). writing에 임계값 넘게 멈춰 있으면
      // (=이전 시도가 죽은 것으로 보이면) 재시도 버튼을 함께 준다 - 예전엔 터미널로 jobId를 찾아
      // `npm run job:write --`로만 복구할 수 있었다.
      if (job.status === "writing") {
        const stuck = this.isWriteStuck(job);
        return {
          outcome: { status: "already_final", job },
          message: stuck
            ? `⏳ 원고 작성이 오래 응답이 없습니다(이전 시도가 멈췄을 수 있습니다).`
            : `⏳ 이미 원고를 작성 중입니다. 완료되면 원고가 도착합니다.`,
          replyMarkup: stuck ? this.buildRetryKeyboard(job.id) : undefined,
        };
      }
      return {
        outcome: { status: "already_final", job },
        message: `⏭ 이미 처리된 job입니다 (상태: ${job.status})`,
      };
    }

    if (parsed.action === "reject") {
      const result = await this.rejectJob(job.id, "Telegram 버튼으로 중단");
      // result.status는 위 isStillAtResearchCheckpoint 확인 직후라 사실상 항상 "rejected"이지만,
      // 두 확인 사이에 다른 경로로 상태가 바뀌는 경합을 대비해 방어적으로 분기한다.
      if (result.status !== "rejected") {
        return {
          outcome: { status: "already_final", job },
          message: `⏭ 이미 처리된 job입니다 (상태: ${job.status})`,
        };
      }
      return {
        outcome: { status: "rejected", job: result.job },
        message: `🗑 <b>원고 작성이 중단되었습니다.</b>\n${escapeTelegramHtml(job.keyword)}`,
      };
    }

    // write: 집필은 10~20분 걸린다. 폴러 안에서 동기 실행하면 그동안 다른 버튼이 전부 막히고,
    // 사용자는 클릭이 먹었는지 몰라 여러 번 누른다. 그래서:
    //  1) 상태를 즉시 writing으로 바꿔 중복 클릭(같은 배치 두 번째 탭)이 또 집필을 띄우지 못하게 하고
    //  2) onWriteStart로 버튼을 "작성 중" 표시 + "원고를 작성합니다" 확인 메시지를 즉시 보내고
    //  3) triggerWriting(job:write CLI)을 detached 프로세스로 띄우고 폴러는 즉시 끝낸다.
    // 완료·실패 알림은 그 detached CLI가 직접 Telegram으로 보낸다.
    await this.updateJobStatus(job.id, "writing");
    await this.onWriteStart(job, query);
    this.triggerWriting(job.id);
    return { outcome: { status: "write_started", job }, message: "" };
  }

  /**
   * confirm/edit/discard 버튼을 눌린 결과로 갱신한다. 세 버튼 모두 남기되(재확인 흐름을 위해)
   * 눌린 버튼만 체크 표시로 바꾼다.
   */
  private async markReviewButtonsDecided(
    query: TelegramCallbackQuery,
    action: ArticleReviewAction,
    job?: ArticleJobRow
  ): Promise<void> {
    const keyboard = query.message?.reply_markup?.inline_keyboard;
    const messageId = query.message?.message_id;
    if (messageId === undefined) return;

    // 통합 알림(자동 승인 job, PIPELINE-MERGE §1-b)의 ✏️/🗑. 릴레이가 눌린 순간 키보드를 "⏳ 처리 중…" 하나로 덮어쓰므로
    // 아래 라벨 치환(원본 키보드 전제)이 통하지 않는다 - 반려는 한 버튼으로 닫고, 수정 요청은 발행 줄을 포함한 전체를 되살린다.
    if (job && isAutoApproved(job) && (action === "edit" || action === "discard")) {
      const restored =
        action === "discard"
          ? [[{ text: "🗑 반려됨", callback_data: "noop" }]]
          : // 📄 원고 페이지 열기 줄은 공통 버튼이라 빠지면 안 된다 - 이 러너에 Pages 주소 환경변수가 없어
            // buildReadyKeyboard가 링크 줄을 못 만들면 눌린 메시지에 남아 있던 링크 버튼으로 채운다.
            withManuscriptPageRow(
              buildReadyKeyboard(job).map((row) =>
                row.map((button) => {
                  const own = parseArticleReviewCallbackData(button.callback_data);
                  return own?.action === "edit" ? { ...button, text: "✅ 수정 요청됨" } : button;
                })
              ),
              keyboard
            );
      await this.post("editMessageReplyMarkup", {
        chat_id: this.chatId,
        message_id: messageId,
        reply_markup: { inline_keyboard: restored },
      });
      return;
    }

    if (!keyboard) return;

    const LABELS: Record<ArticleReviewAction, string> = {
      confirm: "승인",
      edit: "수정 필요",
      discard: "반려",
    };

    const updated = keyboard.map((row) =>
      row.map((button) => {
        const parsedButton = parseArticleReviewCallbackData(button.callback_data);
        if (!parsedButton) return button;

        const selected = parsedButton.action === action;
        return { ...button, text: selected ? `✅ ${LABELS[parsedButton.action]}` : LABELS[parsedButton.action] };
      })
    );

    await this.post("editMessageReplyMarkup", {
      chat_id: this.chatId,
      message_id: messageId,
      reply_markup: { inline_keyboard: updated },
    });
  }

  /**
   * 원고 작성/중단 버튼을 눌린 결과로 갱신한다. reject 실패 후 재시도가 막히는 것과 달리(위
   * handleResearchDecisionCallback 주석 참고), write 실패 시 job.status가 "writing"으로 남아
   * 버튼으로는 재시도할 수 없다(체크포인트 상태 확인을 벗어난다) - 그래도 버튼은 눌린 채로 표시해
   * 사용자가 무엇을 눌렀는지 알 수 있게 한다. 재시도는 `npm run job:write -- <jobId>`로 한다.
   */
  private async markResearchButtonsDecided(query: TelegramCallbackQuery, action: ResearchDecisionAction): Promise<void> {
    const keyboard = query.message?.reply_markup?.inline_keyboard;
    const messageId = query.message?.message_id;
    if (!keyboard || messageId === undefined) return;

    // 라벨은 버튼이 원래 달고 있던 문구를 쓴다(앞의 이모지만 뗀다) - 같은 reject라도 조사 확인 메시지는
    // "중단", 작성 실패 알림은 "반려"라고 부르므로 동작 이름으로 고정하면 문구가 바뀐다.
    const plain = (text: string) => text.replace(/^[^\p{L}\p{N}]+/u, "");
    const updated = keyboard.map((row) =>
      row.map((button) => {
        const parsedButton = parseResearchDecisionCallbackData(button.callback_data);
        if (!parsedButton) return button;

        const selected = parsedButton.action === action;
        return { ...button, text: selected ? `✅ ${plain(button.text)}` : plain(button.text) };
      })
    );

    await this.post("editMessageReplyMarkup", {
      chat_id: this.chatId,
      message_id: messageId,
      reply_markup: { inline_keyboard: updated },
    });
  }


  /**
   * "🖼 이미지 수정" 안내에 달린 답장을 처리한다(2026-09-22).
   *
   * 지정된 자리의 기존 이미지를 비우고(안 비우면 "채워진 자리"로 보고 건너뛴다) 자리별
   * 요구사항을 남긴 뒤 재수집 게이트를 연다. 실제 수집은 job-publish-prepare가 한다.
   *
   * 읽은 내용을 **되읽어 보여준다** - 느슨하게 파싱하므로 잘못 읽었으면 사용자가 바로 알아야 한다.
   */
  async handleImageEditReply(message: TelegramMessage): Promise<HandleImageEditResult> {
    if (String(message.chat.id) !== this.chatId) {
      return { outcome: { status: "ignored", reason: "wrong_chat" }, message: "" };
    }
    const replyToId = message.reply_to_message?.message_id;
    if (replyToId === undefined) {
      return { outcome: { status: "ignored", reason: "not_a_reply" }, message: "" };
    }
    const text = message.text?.trim();
    if (!text) {
      return { outcome: { status: "ignored", reason: "empty_text" }, message: "" };
    }

    const job = await this.findJobByImageEditRequestMessageId(replyToId);
    if (!job) {
      // 이미지 수정 요청과 무관한 답장이다 - 조용히 넘긴다(다른 핸들러가 볼 수도 있다).
      return { outcome: { status: "ignored", reason: "no_matching_job" }, message: "" };
    }

    // 같은 요청에 두 번째 답장이 와도 두 번 돌지 않게 즉시 지운다.
    await this.mergeJobMetadata(job.id, { imageEditRequestMessageId: null });

    const images = readJobManuscriptImages(job);
    // 자리 번호 상한은 **원고의 이미지 자리 수**다(2026-10-03 실측 사고). 전에는 채워진 이미지 수를
    // 썼는데, 대구 북구 원고는 6자리 중 3자리만 차 있어 상한이 3이 됐고 "5번 AI로 생성하세요"가
    // 조용히 버려졌다 - 빈 자리야말로 고치고 싶은 자리인데 그걸 못 고르게 막은 셈이다.
    // 원고를 못 읽으면 넉넉히 20으로 둔다(자리 번호가 아닌 숫자는 파서가 이미 거른다).
    const markerCount = await this.countJobImageMarkers(job.id).catch(() => 0);
    const maxIndex = markerCount > 0 ? Math.max(markerCount, ...images.map((image) => image.index)) : 20;
    const requests = parseImageEditReply(text, maxIndex);
    const applied = applyImageEditRequest(
      images,
      requests,
      readImageCandidates(job.metadata as Record<string, unknown> | null)
    );
    await this.mergeJobMetadata(job.id, applied.patch);

    // 사용자가 획득 방식을 지시했으면 **본문 마커를 실제로 고친다**(2026-09-22).
    // 어느 자리를 어떻게 채울지는 전부 마커의 `— 웹 검색` 표기로 갈리므로, metadata만 고치면
    // 요청한 방식으로 채우는 코드가 그 자리를 쳐다보지도 않는다.
    const markerChanges = await this.rewriteJobImageMarkers(job.id, requests).catch((error) => {
      console.warn(`⚠️ [telegram] 마커 수정 실패(요구사항만 반영합니다): ${error instanceof Error ? error.message : error}`);
      return [] as MarkerChange[];
    });

    // "5번 표 이미지 삭제하세요" 같은 요청은 **자리를 없앤다**(2026-09-24).
    // 예전에는 삭제를 몰라 '다시 찾기' 요구사항으로만 기록했고, 자리는 빈 칸으로 남았다.
    if (applied.removed.length > 0) {
      await this.removeJobImageMarkers(job.id, applied.removed).catch((error) => {
        console.warn(`⚠️ [telegram] 자리 삭제 실패: ${error instanceof Error ? error.message : error}`);
      });
    }

    this.triggerPublishPrepare();

    const lines = [
      "🖼 <b>이미지를 다시 만듭니다</b>",
      "",
      `<b>${escapeTelegramHtml(job.keyword)}</b>`,
      escapeTelegramHtml(describeImageEditRequests(requests)),
    ];
    if (markerChanges.length > 0) {
      lines.push(
        "",
        ...markerChanges.map((change) => `${change.index}번 방식을 바꿉니다: ${change.from} → ${ACQUISITION_LABEL[change.to]}`)
      );
    }
    if (applied.removed.length > 0) {
      lines.push("", `🗑 자리를 없앴습니다: ${applied.removed.join(", ")}번 (이미지와 마커를 함께 지웠습니다)`);
    }
    if (applied.cleared.length > 0) {
      lines.push("", `기존 이미지를 비운 자리: ${applied.cleared.join(", ")}번`);
    }
    if (applied.unusableUrls.length > 0) {
      // 구글 이미지 검색 결과의 "공유" 링크는 이미지가 아니라 검색 페이지로 연결된다.
      // 그대로 내려받으면 HTML이 와서 자리가 빈다 - 미리 알려주는 편이 낫다.
      lines.push(
        "",
        `⚠️ ${applied.unusableUrls.join(", ")}번에 주신 링크는 우리 쪽에서 받을 수 없는 주소입니다.`,
        "",
        "<b>받을 수 없는 주소</b>",
        "· <code>encrypted-tbn0.gstatic.com/...</code> — 구글 검색 <b>썸네일</b>",
        "· <code>share.google/...</code> — 구글 <b>공유 링크</b>",
        "둘 다 브라우저 밖에서는 404가 오거나 검색 페이지 HTML이 옵니다.",
        "",
        "<b>이렇게 주세요</b>",
        "구글 이미지에서 사진을 눌러 <b>원본 사이트로 이동</b> → 그 사진에 오른쪽 클릭 →",
        "<b>이미지 주소 복사</b>. 주소 끝이 <code>.jpg</code> <code>.png</code> <code>.webp</code>이거나",
        "언론사·공식 사이트 도메인이면 맞습니다(예: <code>images.khan.co.kr/....png</code>).",
        "",
        "지금은 요구사항만 반영해 다시 찾습니다."
      );
    }
    if (applied.missingCandidates.length > 0) {
      lines.push(
        "",
        `⚠️ ${applied.missingCandidates.join(", ")}번은 고르신 후보 번호가 기록에 없습니다. 원고 페이지의 "후보 보기"에서 번호를 다시 확인해 주세요. 지금은 다시 찾기로 처리합니다.`
      );
    }
    lines.push("", "완료되면 원고 준비 알림을 다시 보내드립니다.");

    return {
      outcome: { status: "accepted", jobId: job.id, requests },
      message: lines.join("\n"),
    };
  }


  /** 원고 본문의 이미지 자리 수. 이미지 수정 답장의 자리 번호 상한으로 쓴다. */
  private async countJobImageMarkers(jobId: string): Promise<number> {
    const articles = await this.loadArticlesByJobId(jobId);
    const target = [...articles].reverse().find((article) => article.platform != null) ?? articles[articles.length - 1];
    return (target?.content?.match(/\[IMAGE:/g) ?? []).length;
  }

  /**
   * 사용자가 지시한 획득 방식을 본문 마커에 반영한다. 배리에이션 article을 직접 고친다 -
   * prepareManuscript가 재사용 경로에서 그 본문을 그대로 쓰기 때문이다.
   */
  private async rewriteJobImageMarkers(jobId: string, requests: readonly ImageEditRequest[]): Promise<MarkerChange[]> {
    if (requests.length === 0) return [];
    const articles = await this.loadArticlesByJobId(jobId);
    const target = [...articles].reverse().find((article) => article.platform != null) ?? articles[articles.length - 1];
    if (!target?.content) return [];

    const { body, changes } = rewriteAcquisitions(target.content, requests);
    if (changes.length === 0) return [];
    await this.updateArticleContent(target.id, body);
    return changes;
  }

  /**
   * 사용자가 없애 달라고 한 자리의 **마커를 본문에서 지운다**(2026-09-24).
   *
   * 실측 사고(오상욱): "5번 표 이미지 삭제하세요"를 보냈는데 삭제를 지원하지 않아 요구사항으로만
   * 기록됐고, 자리는 빈 칸으로 남아 사람이 같은 요청을 반복해야 했다.
   */
  private async removeJobImageMarkers(jobId: string, indexes: readonly number[]): Promise<void> {
    if (indexes.length === 0) return;
    const articles = await this.loadArticlesByJobId(jobId);
    // 채널 배리에이션이 이미지 수집 기준이다 - 그쪽을 고친다(rewriteJobImageMarkers와 같은 선택).
    const target = [...articles].reverse().find((article) => article.platform != null) ?? articles[articles.length - 1];
    if (!target?.content) return;

    const { body, removed } = removeMarkersAt(target.content, indexes);
    if (removed === 0) return;
    await this.updateArticleContent(target.id, body);
  }

  /**
   * 발행 버튼을 결과에 맞게 되돌린다.
   *
   * 왜 필요한가(2026-09-21 실측 - 이디야 원고): Cloudflare Worker가 콜백을 받는 순간 버튼을
   * "⏳ 처리 중…" 하나로 잠근다(중복 클릭 방지). 승인 버튼은 러너가 markReviewButtonsDecided로
   * 최종 라벨을 다시 씌우는데, **발행 버튼에는 그게 없었다**. 그래서 발행이 실패하면(일일 상한
   * 등) 버튼이 영영 "처리 중…"에 멈춰 다시 누를 수 없었다 - 자동 재시도도 없으니 원고가 그대로
   * 묻힌다.
   *
   * 실패면 **버튼을 되살린다**(사람이 다시 눌러야 하므로). 성공이면 눌린 표시로 잠근다.
   */
  private async markPublishButtonSettled(
    query: TelegramCallbackQuery,
    outcome: HandlePublishDecisionResult["outcome"]
  ): Promise<void> {
    const messageId = query.message?.message_id;
    const parsed = parsePublishDecisionCallbackData(query.data);
    if (messageId === undefined || !parsed) return;

    // **누른 버튼 하나만** 바꾼다. 2026-09-22 실측: 발행 콜백을 가진 버튼을 전부 갈아끼워서,
    // 이미지 수정을 눌렀는데 블로그·네이버 버튼까지 "✅ 발행됨"으로 잠겼다. 발행되지도 않았는데
    // 발행됐다고 표시되고 다시 누를 수도 없는, 두 겹으로 잘못된 상태였다.
    const settled = (action: PublishDecisionAction): OutgoingButton | null => {
      if (action !== parsed.action) return null; // 다른 버튼은 건드리지 않는다

      switch (outcome.status) {
        case "published":
          return { text: "✅ 발행됨", callback_data: "noop" };
        case "already_done":
          return { text: "✅ 이미 발행됨", callback_data: "noop" };
        case "queued":
          // 네이버는 여기서 끝나지 않는다 - 맥의 폴러가 실제로 올린다. 잠그되 "발행됨"이라고
          // 말하지 않는다. 아직 안 올라갔는데 올라갔다고 하면 사용자가 확인하러 갔다 헛걸음한다.
          //
          // 내려받기는 **잠그지 않는다**(2026-09-29). 이미지 수정 뒤 다시 받는 것이 정상 흐름이라
          // 한 번 누르면 못 누르게 되면 곤란하다. 요청됐다는 표시만 남기고 콜백은 살려 둔다.
          if (action === "export") {
            return { text: "⬇️ 요청됨 (다시)", callback_data: buildPublishDecisionCallbackData(parsed.jobId, action) };
          }
          return { text: action === "tistory" ? "🟠 예약됨" : "🟢 예약됨", callback_data: "noop" };
        case "not_wired":
        case "channel_mismatch":
        case "edit_pending":
        case "job_rejected":
        case "manual_only":
          // 아무 일도 일어나지 않았다 - 버튼을 그대로 되살린다(잠그면 안 된다).
          return null;
        default:
          // 실패·job 없음 - 사람이 다시 눌러야 하므로 되살린다.
          return {
            text: `${PUBLISH_RETRY_LABEL[action]} (재시도)`,
            callback_data: buildPublishDecisionCallbackData(parsed.jobId, action),
          };
      }
    };

    const original = query.message?.reply_markup?.inline_keyboard;
    const hadPublishButton = original?.some((row) =>
      row.some((b) => parsePublishDecisionCallbackData(b.callback_data) !== null)
    );

    type OutgoingButton = { text: string; callback_data?: string; url?: string };
    let keyboard: OutgoingButton[][];
    if (original && hadPublishButton) {
      // "원고 페이지 열기" 같은 링크 버튼과 누르지 않은 발행 버튼은 그대로 둔다.
      keyboard = original.map((row): OutgoingButton[] =>
        row.map((b): OutgoingButton => {
          const own = parsePublishDecisionCallbackData(b.callback_data);
          if (!own) return b;
          return settled(own.action) ?? b;
        })
      );
    } else {
      // Worker가 버튼을 "처리 중…" 하나로 덮어 원본이 없다 - 버튼을 다시 세운다. **트랙에 맞는 구성**으로
      // (엔터=네이버, 사회=티스토리, 블로그스팟 제외 - 개편2.5 B-2). 이 봇이 받은 콜백이므로 봇의 트랙을 쓴다.
      // 누른 것 하나만 결과로 바꾸고 나머지는 원래대로 살린다.
      // 줄 나눔은 notifyManuscriptsReady의 배치와 같게 유지한다 - 한 줄에 4개를 몰면 텔레그램이
      // 글자를 잘라 무슨 버튼인지 안 보인다.
      const job = await this.loadJobById(parsed.jobId).catch(() => null);
      // person은 발행 버튼이 없는 원고(수동 복붙 운영, 2026-10-14) - 트랙 기본 구성에서 발행 채널을 뺀다.
      const rows: PublishDecisionAction[][] = publishActionRowsForTrack(this.track)
        .map((row) => (job && isManualPublishOnly(job) ? row.filter((a) => a === "images" || a === "export") : row))
        .map((row) => row.filter((a) => !isPublishActionPaused(a)))
        .filter((row) => row.length > 0);
      keyboard = rows.map((row) =>
        row.map(
          (action) =>
            settled(action) ?? {
              text: PUBLISH_RETRY_LABEL[action],
              callback_data: buildPublishDecisionCallbackData(parsed.jobId, action),
            }
        )
      );
      // 자동 승인으로 올라온 원고는 ✏️ 수정 요청 / 🗑 반려 줄이 있다 - 잠금 버튼으로 덮인 뒤에도 되살린다.
      // 링크 줄이 없는 상태에서 다시 세우므로 맨 위(= buildReadyKeyboard의 배치와 같은 자리)에 넣는다.
      const reviewRow = job && isAutoApproved(job)
        ? buildReadyKeyboard(job, null).find((row) =>
            row.some((b) => parseArticleReviewCallbackData(b.callback_data) !== null)
          )
        : undefined;
      if (reviewRow) keyboard.unshift(reviewRow);
      // 📄 원고 페이지 열기 줄은 이 분기가 아예 세우지 않았다(2026-11-11). buildReadyKeyboard가 만들어 주면
      // 그것을, 환경변수가 없어 못 만들면 눌린 메시지에 남아 있던 링크 버튼을 맨 위에 되돌린다.
      const linkSources: OutgoingButton[][] = [...(job ? buildReadyKeyboard(job) : []), ...(original ?? [])];
      keyboard = withManuscriptPageRow(keyboard, linkSources);
    }

    await this.post("editMessageReplyMarkup", {
      chat_id: this.chatId,
      message_id: messageId,
      reply_markup: { inline_keyboard: keyboard },
    });
  }

  // ---------- 수신 루프 ----------

  /**
   * 저장된 offset 이후의 update를 한 번 받아 처리한다. launchd가 이 함수를 주기적으로 호출한다.
   *
   * update 하나가 실패해도 나머지를 계속 처리한다. 하나의 깨진 update가 이후 모든 클릭을 막으면
   * 안 되기 때문이다. offset 전진 여부는 실패 원인에 따라 다르다:
   * - 코드/데이터 문제(만료된 callback_data 등)는 재시도해도 똑같이 실패하므로 건너뛰고 전진시킨다.
   * - DNS/네트워크 같은 인프라 장애(isTransientNetworkError)는 재시도하면 성공할 수 있으므로 이
   *   update 이후로는 전진시키지 않는다. 그래야 텔레그램이 다음 폴링에서 그대로 다시 배달한다
   *   (2026-09-02: 이 구분이 없어서 Supabase DNS 장애 중 GO 클릭 3건이 영구 유실됐다).
   */
  /**
   * callback_query 하나를 끝까지 처리한다(3개 파서 순차 시도 + 응답 전송 + 필요시 자료조사 트리거).
   * pollOnce()의 원래 루프 본문을 그대로 뺀 것 - 수신 경로(getUpdates 배치 vs webhook 단건)와
   * 무관하게 재사용하려는 목적(파일 최상단 "구조 원칙" 주석 참고). offset 갱신/배치 에러 처리는
   * 호출자(pollOnce, 또는 webhook 진입점) 책임이다 - 이 메서드는 update 하나만 안다.
   */
  async processUpdate(update: TelegramUpdate): Promise<{
    handled: boolean;
    result?: HandleCallbackResult;
    reviewResult?: HandleArticleReviewResult;
    researchDecisionResult?: HandleResearchDecisionResult;
    publishDecisionResult?: HandlePublishDecisionResult;
    researchTrigger?: ResearchTriggerResult;
    editFeedbackResult?: HandleEditFeedbackResult;
    imageEditResult?: HandleImageEditResult;
  }> {
    if (!update.callback_query) {
      // callback_query가 아니면 콜백 3종 파서를 시도할 이유가 없다 - update.message가 있으면
      // "수정 필요" 답장인지만 확인한다(handleEditFeedbackMessage 참고).
      if (!update.message) return { handled: false };

      // 답장 종류가 둘이다 - 원고 수정 피드백과 이미지 수정. 서로 다른 metadata 키로 job을 찾으므로
      // 남의 답장을 집지 않는다. 이미지 쪽을 먼저 보는 이유는 없다(배타적이라 순서가 결과를
      // 바꾸지 않는다) - 먼저 물어보고 아니면 다음으로 넘긴다.
      const imageEditResult = await this.handleImageEditReply(update.message);
      if (imageEditResult.outcome.status !== "ignored") {
        if (imageEditResult.message) await this.sendMessage(imageEditResult.message).catch(() => {});
        return { handled: true, imageEditResult };
      }

      const editFeedbackResult = await this.handleEditFeedbackMessage(update.message);
      if (editFeedbackResult.message) await this.sendMessage(editFeedbackResult.message).catch(() => {});
      return { handled: editFeedbackResult.outcome.status !== "ignored", editFeedbackResult };
    }

    const result = await this.handleCallbackQuery(update.callback_query);

    // 키워드 선택 형식이 아니면(우리 버튼이 아니거나 "review:"/"research:" 형식) 다음 파서를
    // 시도한다. 세 파서는 서로 배타적이라(각 test*CallbackData.ts로 확인) 이중 처리 위험이 없다.
    if (result.outcome.status === "ignored" && result.outcome.reason === "not_a_selection") {
      const reviewResult = await this.handleArticleReviewCallback(update.callback_query);
      if (reviewResult.outcome.status !== "ignored") {
        await this.respondToArticleReview(update.callback_query, reviewResult);
        return { handled: true, reviewResult };
      }

      const researchResult = await this.handleResearchDecisionCallback(update.callback_query);
      if (researchResult.outcome.status !== "ignored") {
        await this.respondToResearchDecision(update.callback_query, researchResult);
        return { handled: true, researchDecisionResult: researchResult };
      }

      // 발행 버튼(publish:<jobId>)은 네 파서 중 마지막이다. 넷 다 서로 배타적이라
      // (test*CallbackData.ts로 확인) 순서가 결과를 바꾸지 않는다.
      const publishResult = await this.handlePublishDecisionCallback(update.callback_query);
      if (publishResult.outcome.status !== "ignored") {
        await this.answerCallbackQuery(update.callback_query.id, "발행 처리 중...").catch(() => {});
        await this.markPublishButtonSettled(update.callback_query, publishResult.outcome).catch(() => {});
        if (publishResult.message) await this.sendMessage(publishResult.message).catch(() => {});
        return { handled: true, publishDecisionResult: publishResult };
      }
    }

    await this.respondToCallback(update.callback_query, result);

    // Go로 job이 새로 selected가 되면(신규 생성 또는 rejected -> selected 복구) 자료조사를
    // detached 프로세스로 띄운다. 확인 메시지("자료조사 중입니다")는 위 respondToCallback에서
    // 이미 나갔고, 완료(요약 + 원고 작성 버튼)·실패 알림은 job:research CLI가 직접 보낸다.
    // 중복 클릭 등으로 이미 researching 이후로 넘어간 job은 runResearchStage가 skipped로 처리한다.
    const selectedJob = jobFromFreshSelection(result.outcome);
    let researchTrigger: ResearchTriggerResult | undefined;
    if (selectedJob) {
      this.triggerResearch(selectedJob.id);
      researchTrigger = { job: selectedJob };
    }

    return { handled: true, result, researchTrigger };
  }

  async pollOnce(): Promise<{
    processed: number;
    results: HandleCallbackResult[];
    reviewResults: HandleArticleReviewResult[];
    researchDecisionResults: HandleResearchDecisionResult[];
    researchTriggerResults: ResearchTriggerResult[];
    editFeedbackResults: HandleEditFeedbackResult[];
    errors: string[];
  }> {
    const lastUpdateId = await this.getStoredOffset(this.receiverId);
    const updates = await this.fetchUpdates(lastUpdateId === null ? undefined : lastUpdateId + 1);

    const results: HandleCallbackResult[] = [];
    const reviewResults: HandleArticleReviewResult[] = [];
    const researchDecisionResults: HandleResearchDecisionResult[] = [];
    const researchTriggerResults: ResearchTriggerResult[] = [];
    const editFeedbackResults: HandleEditFeedbackResult[] = [];
    const errors: string[] = [];
    let maxUpdateId = lastUpdateId ?? -1;

    for (const update of updates) {
      if (!update.callback_query && !update.message) {
        maxUpdateId = Math.max(maxUpdateId, update.update_id);
        continue;
      }

      try {
        const processed = await this.processUpdate(update);
        if (processed.result) results.push(processed.result);
        if (processed.reviewResult) reviewResults.push(processed.reviewResult);
        if (processed.researchDecisionResult) researchDecisionResults.push(processed.researchDecisionResult);
        if (processed.researchTrigger) researchTriggerResults.push(processed.researchTrigger);
        if (processed.editFeedbackResult) editFeedbackResults.push(processed.editFeedbackResult);

        maxUpdateId = Math.max(maxUpdateId, update.update_id);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        console.error(`⚠️ update ${update.update_id} 처리 실패 -`, reason);
        errors.push(`update ${update.update_id}: ${reason}`);

        if (isTransientNetworkError(error)) {
          // 인프라 장애로 보인다 - 이 update와 이후 update는 offset을 전진시키지 않고 배치를
          // 끝낸다. 텔레그램이 다음 폴링에서 이 지점부터 다시 배달한다.
          break;
        }

        maxUpdateId = Math.max(maxUpdateId, update.update_id);
      }
    }

    if (maxUpdateId > (lastUpdateId ?? -1)) {
      await this.advanceStoredOffset(maxUpdateId, this.receiverId);
    }

    return {
      processed: updates.length,
      results,
      reviewResults,
      researchDecisionResults,
      researchTriggerResults,
      editFeedbackResults,
      errors,
    };
  }

  /** respondToCallback과 같은 원칙(§answerCallbackQuery 만료 무시)으로 검수 결과를 알린다. */
  /** 잠금 버튼으로 덮인 통합 알림 키보드를 원래 구성으로 되돌린다. */
  private async restoreReadyKeyboard(query: TelegramCallbackQuery, job: ArticleJobRow): Promise<void> {
    const messageId = query.message?.message_id;
    if (messageId === undefined) return;
    await this.post("editMessageReplyMarkup", {
      chat_id: this.chatId,
      message_id: messageId,
      reply_markup: { inline_keyboard: buildReadyKeyboard(job) },
    });
  }

  private async respondToArticleReview(query: TelegramCallbackQuery, result: HandleArticleReviewResult): Promise<void> {
    if (result.outcome.status === "ignored") return;

    await this.answerCallbackQuery(query.id, result.message.replace(/<[^>]+>/g, "").slice(0, 200)).catch(() => {});

    if (result.outcome.status === "reviewed" || result.outcome.status === "already_reviewed") {
      await this.markReviewButtonsDecided(query, result.outcome.action, result.outcome.job).catch(() => {});
    } else if (result.outcome.status === "blocked") {
      // 반려가 막혔다 - 눌러서 잠긴 키보드를 원래대로 되살린다(발행 버튼이 사라지면 안 된다).
      await this.restoreReadyKeyboard(query, result.outcome.job).catch(() => {});
    }

    if (result.message) {
      await this.sendMessage(result.message);
    }
  }

  /**
   * 조사 체크포인트 결정(write/reject)을 알린다. write는 onWriteStart에서 이미 버튼 표시 + 확인
   * 메시지를 보냈고 실제 집필은 detached CLI가 돌리므로, 여기서는 answerCallbackQuery(로딩 해제)만
   * 한다. reject는 즉시라 버튼 표시 + "중단됨" 메시지를 여기서 보낸다.
   */
  private async respondToResearchDecision(query: TelegramCallbackQuery, result: HandleResearchDecisionResult): Promise<void> {
    if (result.outcome.status === "ignored") return;

    await this.answerCallbackQuery(query.id, result.message.replace(/<[^>]+>/g, "").slice(0, 200) || "처리 중...").catch(() => {});

    if (result.outcome.status === "rejected") {
      await this.markResearchButtonsDecided(query, "reject").catch(() => {});
    }

    if (result.message) {
      await this.sendMessage(result.message, result.replyMarkup);
    }
  }

  /**
   * 처리 결과를 사용자에게 알린다.
   *
   * answerCallbackQuery는 실패해도 무시한다: Telegram은 callback query에 약 15초 안에 응답하기를
   * 기대하는데, 주기적 폴링 방식에서는 그 시점에 이미 만료돼 있다. 버튼의 로딩 표시만 사라질 뿐
   * 아래의 확인 메시지 발송과 버튼 상태 갱신은 만료와 무관하게 동작한다.
   */
  private async respondToCallback(query: TelegramCallbackQuery, result: HandleCallbackResult): Promise<void> {
    if (result.outcome.status === "ignored") return;

    await this.answerCallbackQuery(query.id, result.message.slice(0, 200)).catch(() => {});

    const decided = result.outcome;
    if (
      decided.status === "created" ||
      decided.status === "passed" ||
      decided.status === "unchanged" ||
      decided.status === "changed"
    ) {
      await this.markButtonDecided(query, decided.job.status).catch(() => {});
    } else if (query.data && parsePersonGoCallbackData(query.data)) {
      // 인물글 버튼: 만료·잠김이어도 릴레이가 덮어쓴 "⏳ 처리 중…" 키보드를 되살려야 다른 인물 버튼이 남는다.
      await this.markButtonDecided(query, "selected").catch(() => {});
    }

    if (result.message) {
      await this.sendMessage(result.message);
    }
  }

  /**
   * 결정된 항목의 버튼을 상태 표시로 바꾼다. 항목마다 메시지가 따로 있으므로 그 메시지의
   * 버튼 두 개(Go/Pass)만 갱신하면 된다.
   *
   * 버튼을 지우지 않고 남겨두는 이유: 잘못 눌렀을 때 반대쪽을 눌러 되돌릴 수 있어야 한다
   * (handleCallbackQuery가 selected <-> rejected 전환을 지원한다).
   */
  private async markButtonDecided(query: TelegramCallbackQuery, status: ArticleJobStatus): Promise<void> {
    const keyboard = query.message?.reply_markup?.inline_keyboard;
    const messageId = query.message?.message_id;
    if (!keyboard || messageId === undefined) return;

    // 인물글 키보드는 한 메시지에 인물 버튼이 최대 5개다. 릴레이가 버튼을 누른 순간 키보드를 "⏳ 처리 중…" 하나로
    // 덮어쓰므로(Worker 무변경), 콜백 payload에 실려 온 원래 키보드로 **나머지 인물 버튼을 되살리고** 누른 것만 ✅로 바꾼다.
    if (query.data && parsePersonGoCallbackData(query.data)) {
      await this.post("editMessageReplyMarkup", {
        chat_id: this.chatId,
        message_id: messageId,
        reply_markup: {
          inline_keyboard: keyboard.map((row) =>
            row.map((button) =>
              button.callback_data === query.data && !button.text.startsWith("✅") ? { ...button, text: `✅ ${button.text.replace(/^✍️\s*/, "")}` } : button
            )
          ),
        },
      });
      return;
    }

    const chosen = status === "rejected" ? "pass" : "go";
    const updated = keyboard.map((row) =>
      row.map((button) => {
        const isGo = button.callback_data?.startsWith("go:") || button.callback_data?.startsWith("sel:");
        const isPass = button.callback_data?.startsWith("pass:");
        if (!isGo && !isPass) return button;

        const selected = (isGo && chosen === "go") || (isPass && chosen === "pass");
        const label = isGo ? "Go" : "Pass";
        return { ...button, text: selected ? `✅ ${label}` : isGo ? "✍️ Go" : "⏭ Pass" };
      })
    );

    await this.post("editMessageReplyMarkup", {
      chat_id: this.chatId,
      message_id: messageId,
      reply_markup: { inline_keyboard: updated },
    });
  }

  // ---------- Telegram API ----------

  private async getUpdates(offset?: number): Promise<TelegramUpdate[]> {
    const body: Record<string, unknown> = {
      limit: UPDATES_LIMIT,
      // callback_query + message(수정 피드백 답장, 2026-09-15). 그 외 update 타입은 offset만
      // 소모하고 처리할 게 없다.
      allowed_updates: ["callback_query", "message"],
    };
    if (offset !== undefined) body.offset = offset;

    const result = await this.post<TelegramUpdate[]>("getUpdates", body);
    return result ?? [];
  }

  private async answerCallbackQuery(callbackQueryId: string, text: string): Promise<void> {
    await this.post("answerCallbackQuery", { callback_query_id: callbackQueryId, text });
  }

  /**
   * message_id를 돌려준다(2026-09-15부터) - "수정 필요" 답장 요청 메시지처럼, 나중에
   * reply_to_message.message_id로 역매칭해야 하는 메시지가 생겨서 필요해졌다. 기존 호출부는
   * 반환값을 그냥 무시하면 되므로 시그니처 확장에 영향받지 않는다.
   */
  async sendMessage(text: string, replyMarkup?: TelegramInlineKeyboard): Promise<{ message_id: number } | null> {
    return this.post<{ message_id: number }>("sendMessage", {
      chat_id: this.chatId,
      text,
      parse_mode: "HTML",
      disable_web_page_preview: true,
      ...(replyMarkup ? { reply_markup: { inline_keyboard: replyMarkup } } : {}),
    });
  }

  private async post<T = unknown>(method: string, body: Record<string, unknown>): Promise<T | null> {
    return this.sendTelegramRequest<T>(method, body);
  }
}
