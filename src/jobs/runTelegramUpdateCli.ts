// 텔레그램 webhook 릴레이(Cloudflare Worker → GitHub repository_dispatch)가 전달한 update 1건을
// 처리하는 진입점. 로컬 telegramPollJob.ts는 getUpdates로 배치를 긁어와 offset을 관리하지만,
// 여기는 이미 정해진 update 딱 1건만 받는다 - TelegramBot.processUpdate()가 그 하나를
// pollOnce()와 동일한 핸들러로 처리한다(TelegramBot.ts 최상단 "구조 원칙" 주석 참고, 수신 경로와
// 무관하게 재사용).
//
// 무거운 작업(triggerResearch/triggerWriting/triggerRevision)은 로컬처럼 detached 프로세스로 못
// 띄운다 - 이 CLI가 도는 GH Actions 러너는 이 job이 끝나면 통째로 내려가서, 그 안에서 던진
// 백그라운드 프로세스도 같이 죽는다.
//
// 2026-09-16: heavy-pipeline(job-research/write/revise) 세 워크플로우는 GitHub API를 직접 부르지
// 않고 pipelineQueue.ts의 DB 큐를 거친다. GitHub Actions concurrency 큐는 "실행 중 1개 + 대기
// 1개"까지만 허용해서, 대기가 그 이상 쌓이면 조용히 취소한다 - 09-15/09-16 이틀 연속 이 경로로
// 원고가 유실됐다(대기 후 디스패치하는 이전 완화책도 대기 상한이 실제 소요 시간보다 짧아 뚫렸다).
// enqueueAndMaybeDispatch는 GitHub 큐에 전혀 의존하지 않고 우리 DB에서 순서를 직접 관리한다 -
// 몇 건이 몰리든 취소 없이 순서대로 처리된다(pipelineQueue.ts 상단 주석 참고).
//
// job-publish-prepare.yml은 heavy-pipeline이 아니다(별도 concurrency group, 충돌 이력 없음) -
// 그대로 dispatchGithubWorkflow 직접 호출을 쓴다.
import "dotenv/config";

import { TelegramBot } from "../notifications/TelegramBot.js";
import type { TelegramUpdate } from "../notifications/TelegramBot.js";
import { DEFAULT_TRACK, parseTrack } from "../notifications/telegramTracks.js";
import { handleInstagramUpdate } from "../workflows/instagram-capture/instagramWebhookHandler.js";
import { createExtractDeps } from "../workflows/input-extract/createExtractDeps.js";
import { extractLinkSource } from "../workflows/input-extract/extractLinkSource.js";
import { insertInboxEntry } from "../services/supabase/repositories/instagramInboxRepository.js";
import { TelegramNotifier } from "../notifications/TelegramNotifier.js";
import { generateTitleSuggestions } from "../workflows/keyword-notification/generateTitleSuggestions.js";
import { dispatchGithubWorkflow } from "../services/github/dispatchWorkflow.js";
import { enqueueAndMaybeDispatch } from "../services/github/pipelineQueue.js";
import { dispatchResearch } from "../workflows/research/dispatchResearch.js";
import { ArticleJobRepository } from "../repositories/ArticleJobRepository.js";
import { handleScenepickTopic } from "../workflows/scenepick/scenepickIntake.js";
import { findScenepickJobByMessageId } from "../workflows/scenepick/scenepickQueue.js";
import { handleSilsokUpdate } from "../workflows/silsok/silsokTelegramHandler.js";
import type { SilSokInlineKeyboard, SilSokUpdateInput } from "../workflows/silsok/silsokTelegramHandler.js";
import { handleTopicMessage, handleTopicPick } from "../workflows/topic-intake/topicIntake.js";
import type { TopicIntakeDeps, TopicIntakeOutcome } from "../workflows/topic-intake/topicIntake.js";
import { editTopicPrompt, findTopicJobByMessageId, sendTopicPrompt } from "../workflows/topic-intake/topicIntakeIo.js";
import { triggerResearchForJob } from "../workflows/instagram-capture/triggerResearch.js";

async function runTopicIntake(update: TelegramUpdate, track: "entertainment" | "kscene"): Promise<TopicIntakeOutcome> {
  const deps: TopicIntakeDeps = {
    bot: track,
    allowedChatId: (track === "kscene" ? process.env.KSCENE_TELEGRAM_CHAT_ID : process.env.TELEGRAM_CHAT_ID) || null,
    createJob: async (fields) => (await ArticleJobRepository.createManual(fields)).job,
    findByMessageId: (bot, messageId) => findTopicJobByMessageId(bot, messageId),
    triggerResearch: (jobId) => triggerResearchForJob(jobId),
    sendPrompt: (text, replyTo) => sendTopicPrompt(track, text, replyTo),
    reply: (text) => TelegramNotifier.fromEnv(track).sendMessages([{ text }]),
    editPromptMessage: (chatId, messageId, text) => editTopicPrompt(track, chatId, messageId, text),
  };
  // 엔터 봇만 버튼이 있다. 국제 봇은 글자 메시지만 본다.
  if (update.callback_query) return track === "entertainment" ? handleTopicPick(update, deps) : { handled: false };
  return handleTopicMessage(update as Parameters<typeof handleTopicMessage>[0], deps);
}

async function main(): Promise<void> {
  const raw = process.env.TELEGRAM_UPDATE_JSON;
  if (!raw) {
    throw new Error("TELEGRAM_UPDATE_JSON 환경변수가 없습니다.");
  }

  let update: TelegramUpdate;
  try {
    update = JSON.parse(raw);
  } catch (error) {
    throw new Error(`TELEGRAM_UPDATE_JSON 파싱 실패: ${error instanceof Error ? error.message : String(error)}`);
  }

  // Worker가 webhook 경로(/webhook/<track>)로 정한 값이다. 없으면(개편 전 dispatch·수동 실행) 메인봇.
  // **모르는 값은 던진다** - 조용히 엔터로 처리하면 사회 봇에서 누른 버튼의 응답이 메인봇으로 간다.
  const rawTrack = (update as { track?: unknown }).track;

  // 인스타 변환기 봇(2026-10-06 웹훅 전환): 잡 트랙이 아니라 봇 경로다. 수신함에 넣고 끝낸다 - 캡처는 맥이 한다.
  if (rawTrack === "instagram") {
    const botToken = process.env.INSTAGRAM_BOT_TOKEN;
    if (!botToken) throw new Error("INSTAGRAM_BOT_TOKEN이 없습니다.");
    const api = async (method: string, body: Record<string, unknown>): Promise<unknown> => {
      const res = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`Telegram ${method} 실패: ${res.status}`);
      return res.json();
    };
    const outcome = await handleInstagramUpdate(update as Parameters<typeof handleInstagramUpdate>[0], {
      allowedChatId: process.env.INSTAGRAM_BOT_CHAT_ID || null,
      insertInbox: (row) => insertInboxEntry(row),
      // 블로그·뉴스·유튜브 링크는 클라우드(여기)에서 읽는다. YOUTUBE_API_KEY·NAVER 키가 없으면 해당 경로만 붙여넣기 안내로 떨어진다.
      extractLink: (url, hint) => extractLinkSource(url, hint, createExtractDeps()),
      sendMessage: (chatId, text, replyMarkup) =>
        new TelegramNotifier({ botToken, chatId }).sendMessages([{ text, replyMarkup }]),
      editReplyMarkup: (chatId, messageId, replyMarkup) =>
        api("editMessageReplyMarkup", { chat_id: chatId, message_id: messageId, reply_markup: replyMarkup }),
    });
    console.log(`✅ [telegram-update] instagram: ${JSON.stringify(outcome)}`);
    return;
  }

  const track = rawTrack === undefined ? DEFAULT_TRACK : parseTrack(rawTrack);
  if (!track) {
    throw new Error(`알 수 없는 track: ${JSON.stringify(rawTrack)}`);
  }

  // scenepick 주제 접수(2026-11-21 사용자 결정): 사회 봇 채팅의 일반 글자 메시지(답장·명령 아님)는 전부 새 주제다. job을 만들고
  // 맥미니 Codex 대기열에 올린 뒤 끝낸다 - triggerResearch를 부르지 않는다(조사·집필·이미지 전부 Codex 몫). 답장·버튼은 아래
  // TelegramBot으로 그대로 간다. 사회 봇의 일반 메시지는 Worker가 이날부터 넘긴다(track.ts forwardsPlainMessages).
  if (track === "social") {
    const socialToken = process.env.SOCIAL_TELEGRAM_BOT_TOKEN;
    const socialApi = async (method: string, body: Record<string, unknown>): Promise<void> => {
      if (!socialToken) throw new Error("SOCIAL_TELEGRAM_BOT_TOKEN이 없습니다.");
      const res = await fetch(`https://api.telegram.org/bot${socialToken}/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(`Telegram ${method} 실패 (${res.status}): ${text.slice(0, 200)}`);
      }
    };

    const silsokOutcome = await handleSilsokUpdate(update as SilSokUpdateInput, {
      allowedChatId: process.env.SOCIAL_TELEGRAM_CHAT_ID || null,
      dispatchWorkflow: (workflowFile, inputs) => dispatchGithubWorkflow({ workflowFile, inputs }),
      sendMessage: async (chatId: string, html: string, replyMarkup?: SilSokInlineKeyboard) => {
        await socialApi("sendMessage", {
          chat_id: chatId,
          text: html,
          parse_mode: "HTML",
          disable_web_page_preview: true,
          ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
        });
      },
      editReplyMarkup: async (chatId: string, messageId: number, replyMarkup: SilSokInlineKeyboard) => {
        await socialApi("editMessageReplyMarkup", {
          chat_id: chatId,
          message_id: messageId,
          reply_markup: replyMarkup,
        });
      },
    });
    if (silsokOutcome.handled) {
      console.log(`✅ [telegram-update] silsok 처리 완료: ${JSON.stringify(silsokOutcome)}`);
      return;
    }

    const scenepick = await handleScenepickTopic(update as Parameters<typeof handleScenepickTopic>[0], {
      allowedChatId: process.env.SOCIAL_TELEGRAM_CHAT_ID || null,
      createJob: async (fields) => (await ArticleJobRepository.createManual(fields)).job,
      findByMessageId: (messageId) => findScenepickJobByMessageId(messageId),
      reply: (text) => TelegramNotifier.fromEnv("social").sendMessages([{ text }]),
    });
    if (scenepick.handled) {
      console.log(`✅ [telegram-update] scenepick 주제 접수: ${JSON.stringify(scenepick)}`);
      return;
    }
  }

  // 엔터·국제 봇의 주제 직접 입력(2026-11-21 사용자 결정, topic-intake/topicIntake.ts): 엔터 봇은 일반 글자 메시지에 [엔터][인물]
  // 버튼을 묻고 누르면 job을 만들며, 국제 봇은 바로 국제 job을 만든다. 둘 다 변환기와 같은 job 규칙·자료조사 발화를 쓴다.
  // 답장(수정 피드백)·기존 버튼은 handled=false라 아래 TelegramBot으로 그대로 간다.
  if (track === "entertainment" || track === "kscene") {
    const topicTrack = track;
    const outcome = await runTopicIntake(update, topicTrack);
    if (outcome.handled) {
      console.log(`✅ [telegram-update] ${topicTrack} 주제 입력: ${JSON.stringify(outcome)}`);
      return;
    }
  }

  const pendingDispatches: Promise<void>[] = [];

  const enqueueHeavy = (jobId: string, workflowFile: string, extraInputs: Record<string, string> = {}): void => {
    const promise = enqueueAndMaybeDispatch({ jobId, workflowFile, inputs: extraInputs }).catch((error) => {
      console.error(`⚠️ ${workflowFile} 큐 등록 실패:`, error instanceof Error ? error.message : error);
    });
    pendingDispatches.push(promise);
  };

  // 자료조사 발화는 제공자가 실행 위치까지 정한다(2026-11-01, dispatchResearch): claude/gemini는
  // 지금처럼 heavy-pipeline 큐 -> job-research.yml, codex는 Actions로 보내지 않고 맥미니 폴러
  // 대기열(job.metadata.localResearch)에 올린다. Codex CLI와 구독 로그인이 맥에만 있어서다.
  const dispatchResearchForJob = (jobId: string): void => {
    const promise = dispatchResearch(jobId)
      .then((result) => {
        if (result.route === "macmini-codex") {
          console.log(
            result.queued
              ? `📥 [research] 맥미니 Codex 조사 대기열에 올렸습니다 (job ${jobId})`
              : `ℹ️ [research] 맥미니 조사 대기열 유지: ${result.reason} (job ${jobId})`
          );
        }
      })
      .catch((error) => {
        console.error("⚠️ 자료조사 발화 실패:", error instanceof Error ? error.message : error);
      });
    pendingDispatches.push(promise);
  };

  const dispatchPublishPrepare = (): void => {
    const promise = dispatchGithubWorkflow({ workflowFile: "job-publish-prepare.yml", inputs: {} }).catch((error) => {
      console.error("⚠️ job-publish-prepare.yml 발화 실패:", error instanceof Error ? error.message : error);
    });
    pendingDispatches.push(promise);
  };

  // 통합 알림 🗑 반려 뒤 뷰어 페이지에서 그 원고를 뺀다(PIPELINE-MERGE-2026-10.md §1-b). manifest 행을 지운 다음 재배포한다.
  const dispatchManuscriptsRefresh = (): void => {
    const promise = dispatchGithubWorkflow({ workflowFile: "manuscripts-refresh.yml", inputs: {} }).catch((error) => {
      console.error("⚠️ manuscripts-refresh.yml 발화 실패:", error instanceof Error ? error.message : error);
    });
    pendingDispatches.push(promise);
  };

  // 사용설명서 트랙 영어본 생성(개편3). heavy-pipeline 큐를 타지 않는다 - 가벼운 텍스트 변환이라 긴 집필 뒤에 줄 서지 않게
  // job별 concurrency를 쓰는 별도 워크플로다(job-translate.yml 머리말).
  const dispatchTranslation = (jobId: string, feedback?: string): void => {
    const promise = dispatchGithubWorkflow({
      workflowFile: "job-translate.yml",
      inputs: { job_id: jobId, feedback: feedback ?? "" },
    }).catch((error) => {
      console.error("⚠️ job-translate.yml 발화 실패:", error instanceof Error ? error.message : error);
    });
    pendingDispatches.push(promise);
  };

  const bot = TelegramBot.fromEnv(
    {
      generateTitles: (job) =>
        generateTitleSuggestions({ keyword: job.keyword, headline: job.headline, category: job.category }),
      triggerResearch: (jobId) => dispatchResearchForJob(jobId),
      triggerWriting: (jobId) => enqueueHeavy(jobId, "job-write.yml"),
      triggerPublishPrepare: () => dispatchPublishPrepare(),
      triggerManuscriptsRefresh: () => dispatchManuscriptsRefresh(),
      triggerRevision: (jobId, feedback) => enqueueHeavy(jobId, "job-revise.yml", { feedback }),
      triggerTranslation: (jobId, feedback) => dispatchTranslation(jobId, feedback),
    },
    track
  );

  const result = await bot.processUpdate(update);
  await Promise.all(pendingDispatches);

  if (!result.handled) {
    console.log("· [telegram-update] callback_query/message가 없는(또는 무관한) update - 무시");
    return;
  }
  console.log("✅ [telegram-update] 처리 완료:", JSON.stringify({
    hasResult: Boolean(result.result),
    hasReviewResult: Boolean(result.reviewResult),
    hasResearchDecisionResult: Boolean(result.researchDecisionResult),
    triggeredResearch: Boolean(result.researchTrigger),
    hasEditFeedbackResult: Boolean(result.editFeedbackResult),
  }));
}

main().catch((error) => {
  console.error("❌ [telegram-update] 실패:", error instanceof Error ? error.message : error);
  process.exit(1);
});
