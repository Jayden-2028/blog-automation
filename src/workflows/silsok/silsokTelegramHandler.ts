/**
 * 실속계산서 (SilSok Note) 텔레그램 버튼 콜백·명령 핸들러.
 * 기존 소셜 봇(/webhook/social → telegram-update.yml → runTelegramUpdateCli.ts)에서
 * `ss:` 접두 콜백과 `/silsok`·`/실속` 명령만 가로채고, 나머지는 `{ handled: false }`로 넘겨
 * 기존 scenepick / TelegramBot 흐름에 일절 간섭하지 않는다.
 */

import { CATEGORY_LABELS, findSeedBySlug, inferCategoryFromKeyword } from "./silsokTopics.js";

export type SilSokInlineButton =
  | { text: string; callback_data: string }
  | { text: string; url: string };

export type SilSokInlineKeyboard = {
  inline_keyboard: SilSokInlineButton[][];
};

export type SilSokCallbackAction =
  | { action: "go"; slug: string }
  | { action: "skip"; slug: string }
  | { action: "publish"; prNumber: number }
  | { action: "reject"; prNumber: number };

export type SilSokCommandAction =
  | { action: "propose" }
  | { action: "custom_draft"; keyword: string };

export type SilSokUpdateInput = {
  callback_query?: {
    id?: string;
    data?: string;
    message?: {
      message_id?: number;
      chat?: { id?: number | string };
    };
  };
  message?: {
    message_id?: number;
    chat?: { id?: number | string };
    text?: string;
    reply_to_message?: unknown;
  };
} | null | undefined;

export type SilSokTelegramDeps = {
  allowedChatId: string | null;
  dispatchWorkflow: (workflowFile: string, inputs: Record<string, string>) => Promise<void>;
  sendMessage: (chatId: string, html: string, replyMarkup?: SilSokInlineKeyboard) => Promise<void>;
  editReplyMarkup: (chatId: string, messageId: number, replyMarkup: SilSokInlineKeyboard) => Promise<void>;
};

export type SilSokUpdateOutcome =
  | { handled: false }
  | { handled: true; action: "go"; slug: string; keyword: string }
  | { handled: true; action: "skip"; slug: string }
  | { handled: true; action: "unknown_slug"; slug: string }
  | { handled: true; action: "publish"; prNumber: number }
  | { handled: true; action: "reject"; prNumber: number }
  | { handled: true; action: "propose" }
  | { handled: true; action: "custom_draft"; keyword: string; category: string };

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function lockKeyboard(text: string): SilSokInlineKeyboard {
  return { inline_keyboard: [[{ text, callback_data: "noop" }]] };
}

export function parseSilsokCallback(data: string | undefined): SilSokCallbackAction | null {
  if (!data || typeof data !== "string") return null;
  if (data.startsWith("ss:go:")) {
    const slug = data.slice("ss:go:".length).trim();
    return slug ? { action: "go", slug } : null;
  }
  if (data.startsWith("ss:skip:")) {
    const slug = data.slice("ss:skip:".length).trim();
    return slug ? { action: "skip", slug } : null;
  }
  if (data.startsWith("ss:pub:")) {
    const raw = data.slice("ss:pub:".length).trim();
    if (!/^[1-9]\d*$/.test(raw)) return null;
    return { action: "publish", prNumber: Number(raw) };
  }
  if (data.startsWith("ss:rej:")) {
    const raw = data.slice("ss:rej:".length).trim();
    if (!/^[1-9]\d*$/.test(raw)) return null;
    return { action: "reject", prNumber: Number(raw) };
  }
  return null;
}

export function parseSilsokCommand(text: string | undefined): SilSokCommandAction | null {
  if (!text || typeof text !== "string") return null;
  const trimmed = text.trim();
  const match = /^\/(?:silsok|실속)(?:@[A-Za-z0-9_]+)?(?:\s+([\s\S]+))?$/.exec(trimmed);
  if (!match) return null;
  const keyword = (match[1] ?? "").replace(/\s+/g, " ").trim();
  if (!keyword) return { action: "propose" };
  return { action: "custom_draft", keyword };
}

function isAllowedChat(chatId: number | string | undefined, allowedChatId: string | null): chatId is number | string {
  if (!allowedChatId || chatId === undefined) return false;
  return String(chatId) === String(allowedChatId);
}

async function safeEditMarkup(
  deps: SilSokTelegramDeps,
  chatId: string,
  messageId: number | undefined,
  markup: SilSokInlineKeyboard
): Promise<void> {
  if (typeof messageId !== "number") return;
  try {
    await deps.editReplyMarkup(chatId, messageId, markup);
  } catch (error) {
    console.warn(`⚠️ [silsok] 버튼 갱신 실패(무시): ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function handleSilsokUpdate(
  update: SilSokUpdateInput,
  deps: SilSokTelegramDeps
): Promise<SilSokUpdateOutcome> {
  if (!update || typeof update !== "object") return { handled: false };

  // 1) 인라인 버튼 콜백 처리
  if (update.callback_query) {
    const cb = parseSilsokCallback(update.callback_query.data);
    if (!cb) return { handled: false };

    const rawChatId = update.callback_query.message?.chat?.id;
    if (!isAllowedChat(rawChatId, deps.allowedChatId)) return { handled: false };
    const chatId = String(rawChatId);
    const messageId = update.callback_query.message?.message_id;

    if (cb.action === "skip") {
      await safeEditMarkup(deps, chatId, messageId, lockKeyboard("⏭ 건너뜀"));
      return { handled: true, action: "skip", slug: cb.slug };
    }

    if (cb.action === "go") {
      const seed = findSeedBySlug(cb.slug);
      if (!seed) {
        await safeEditMarkup(deps, chatId, messageId, lockKeyboard("⚠️ 알 수 없는 키워드"));
        await deps.sendMessage(
          chatId,
          `⚠️ <b>[실속계산서]</b> 알 수 없는 키워드 슬러그입니다: <code>${escapeHtml(cb.slug)}</code>`
        );
        return { handled: true, action: "unknown_slug", slug: cb.slug };
      }

      await deps.dispatchWorkflow("silsok-pipeline.yml", {
        mode: "draft",
        keyword: seed.keyword,
        category: seed.category,
        slug: seed.slug,
      });
      await safeEditMarkup(deps, chatId, messageId, lockKeyboard("✅ 초안 작성 요청됨"));
      await deps.sendMessage(
        chatId,
        [
          "✍️ <b>[실속계산서] 초안 작성을 시작했습니다</b>",
          `• 분류: ${CATEGORY_LABELS[seed.category]}`,
          `• 키워드: <b>${escapeHtml(seed.keyword)}</b>`,
          "",
          "보통 1~2분 뒤 PR 미리보기와 [🚀 바로 발행] · [🗑 반려] 버튼이 도착합니다.",
        ].join("\n")
      );
      return { handled: true, action: "go", slug: seed.slug, keyword: seed.keyword };
    }

    if (cb.action === "publish") {
      await deps.dispatchWorkflow("silsok-pipeline.yml", {
        mode: "publish",
        pr_number: String(cb.prNumber),
      });
      await safeEditMarkup(deps, chatId, messageId, lockKeyboard("🚀 발행 처리 중…"));
      return { handled: true, action: "publish", prNumber: cb.prNumber };
    }

    if (cb.action === "reject") {
      await deps.dispatchWorkflow("silsok-pipeline.yml", {
        mode: "reject",
        pr_number: String(cb.prNumber),
      });
      await safeEditMarkup(deps, chatId, messageId, lockKeyboard("🗑 반려 처리 중…"));
      return { handled: true, action: "reject", prNumber: cb.prNumber };
    }
  }

  // 2) 명령어 처리 (답장은 기존 수정 피드백이므로 제외)
  const msg = update.message;
  if (!msg || typeof msg !== "object" || msg.reply_to_message) return { handled: false };

  const cmd = parseSilsokCommand(msg.text);
  if (!cmd) return { handled: false };

  if (!isAllowedChat(msg.chat?.id, deps.allowedChatId)) return { handled: false };
  const chatId = String(msg.chat.id);

  if (cmd.action === "propose") {
    await deps.dispatchWorkflow("silsok-pipeline.yml", { mode: "propose" });
    await deps.sendMessage(
      chatId,
      "📊 <b>[실속계산서]</b> 키워드 제안 카드를 준비하고 있습니다. 잠시 후 5개 카드가 도착합니다."
    );
    return { handled: true, action: "propose" };
  }

  const category = inferCategoryFromKeyword(cmd.keyword);
  await deps.dispatchWorkflow("silsok-pipeline.yml", {
    mode: "draft",
    keyword: cmd.keyword,
    category,
  });
  await deps.sendMessage(
    chatId,
    [
      "✍️ <b>[실속계산서] 직접 입력 키워드 초안 작성 시작</b>",
      `• 자동 분류: ${CATEGORY_LABELS[category]}`,
      `• 키워드: <b>${escapeHtml(cmd.keyword)}</b>`,
      "",
      "완료되면 PR 미리보기와 발행/반려 버튼이 도착합니다.",
    ].join("\n")
  );
  return { handled: true, action: "custom_draft", keyword: cmd.keyword, category };
}
