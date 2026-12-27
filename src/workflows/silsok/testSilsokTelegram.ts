import assert from "node:assert/strict";

import { SEED_POOL, inferCategoryFromKeyword } from "./silsokTopics.js";
import {
  handleSilsokUpdate,
  parseSilsokCallback,
  parseSilsokCommand,
  type SilSokInlineKeyboard,
  type SilSokTelegramDeps,
} from "./silsokTelegramHandler.js";

function createFakeDeps(allowedChatId: string | null = "123456") {
  const dispatches: Array<{ workflowFile: string; inputs: Record<string, string> }> = [];
  const messages: Array<{ chatId: string; html: string; replyMarkup?: SilSokInlineKeyboard }> = [];
  const edits: Array<{ chatId: string; messageId: number; replyMarkup: SilSokInlineKeyboard }> = [];

  const deps: SilSokTelegramDeps = {
    allowedChatId,
    dispatchWorkflow: async (workflowFile, inputs) => {
      dispatches.push({ workflowFile, inputs });
    },
    sendMessage: async (chatId, html, replyMarkup) => {
      messages.push({ chatId, html, replyMarkup });
    },
    editReplyMarkup: async (chatId, messageId, replyMarkup) => {
      edits.push({ chatId, messageId, replyMarkup });
    },
  };

  return { deps, dispatches, messages, edits };
}

async function main() {
  // 1) 모든 SEED_POOL의 callback_data가 텔레그램 64바이트 제한 이하인지 확인
  for (const seed of SEED_POOL) {
    const goLen = Buffer.byteLength(`ss:go:${seed.slug}`, "utf8");
    const skipLen = Buffer.byteLength(`ss:skip:${seed.slug}`, "utf8");
    assert.ok(goLen <= 64, `ss:go:${seed.slug} 길이 초과 (${goLen})`);
    assert.ok(skipLen <= 64, `ss:skip:${seed.slug} 길이 초과 (${skipLen})`);
  }
  console.log(`  ✅ SEED_POOL ${SEED_POOL.length}개 callback_data 64바이트 제한 검증`);

  // 2) parseSilsokCallback
  assert.deepEqual(parseSilsokCallback("ss:go:eitc-eligibility-payment-guide"), {
    action: "go",
    slug: "eitc-eligibility-payment-guide",
  });
  assert.deepEqual(parseSilsokCallback("ss:skip:eitc-eligibility-payment-guide"), {
    action: "skip",
    slug: "eitc-eligibility-payment-guide",
  });
  assert.deepEqual(parseSilsokCallback("ss:pub:120"), { action: "publish", prNumber: 120 });
  assert.deepEqual(parseSilsokCallback("ss:rej:42"), { action: "reject", prNumber: 42 });
  assert.equal(parseSilsokCallback("ss:pub:0"), null);
  assert.equal(parseSilsokCallback("ss:pub:abc"), null);
  assert.equal(parseSilsokCallback("ss:go:"), null);
  assert.equal(parseSilsokCallback("kw:go:123"), null);
  assert.equal(parseSilsokCallback("noop"), null);
  console.log("  ✅ parseSilsokCallback 검증");

  // 3) parseSilsokCommand
  assert.deepEqual(parseSilsokCommand("/silsok"), { action: "propose" });
  assert.deepEqual(parseSilsokCommand("/실속"), { action: "propose" });
  assert.deepEqual(parseSilsokCommand("/silsok@my_social_bot"), { action: "propose" });
  assert.deepEqual(parseSilsokCommand("/silsok 청년월세   지원 조건"), {
    action: "custom_draft",
    keyword: "청년월세 지원 조건",
  });
  assert.deepEqual(parseSilsokCommand("/실속 연말정산 의료비"), {
    action: "custom_draft",
    keyword: "연말정산 의료비",
  });
  assert.equal(parseSilsokCommand("/start"), null);
  assert.equal(parseSilsokCommand("연말정산 질문이 있어요"), null);
  console.log("  ✅ parseSilsokCommand 검증");

  // 4) 카테고리 추론
  assert.equal(inferCategoryFromKeyword("프리랜서 3.3% 종소세 환급"), "tax-refund");
  assert.equal(inferCategoryFromKeyword("청년월세 지원금 신청"), "benefits");
  assert.equal(inferCategoryFromKeyword("알뜰폰 요금제 비교"), "fixed-costs");
  console.log("  ✅ inferCategoryFromKeyword 검증");

  // 5) go 콜백
  {
    const seed = SEED_POOL[0];
    const { deps, dispatches, messages, edits } = createFakeDeps("123456");
    const out = await handleSilsokUpdate(
      { callback_query: { id: "c1", data: `ss:go:${seed.slug}`, message: { message_id: 10, chat: { id: 123456 } } } },
      deps
    );
    assert.deepEqual(out, { handled: true, action: "go", slug: seed.slug, keyword: seed.keyword });
    assert.equal(dispatches.length, 1);
    assert.equal(dispatches[0].workflowFile, "silsok-pipeline.yml");
    assert.deepEqual(dispatches[0].inputs, {
      mode: "draft",
      keyword: seed.keyword,
      category: seed.category,
      slug: seed.slug,
    });
    assert.equal(edits.length, 1);
    assert.equal(messages.length, 1);
  }

  // 6) skip 콜백
  {
    const seed = SEED_POOL[0];
    const { deps, dispatches, edits } = createFakeDeps("123456");
    const out = await handleSilsokUpdate(
      { callback_query: { id: "c2", data: `ss:skip:${seed.slug}`, message: { message_id: 11, chat: { id: 123456 } } } },
      deps
    );
    assert.deepEqual(out, { handled: true, action: "skip", slug: seed.slug });
    assert.equal(dispatches.length, 0);
    assert.equal(edits.length, 1);
  }

  // 7) unknown slug
  {
    const { deps, dispatches, messages, edits } = createFakeDeps("123456");
    const out = await handleSilsokUpdate(
      { callback_query: { id: "c3", data: "ss:go:no-such-slug", message: { message_id: 12, chat: { id: 123456 } } } },
      deps
    );
    assert.deepEqual(out, { handled: true, action: "unknown_slug", slug: "no-such-slug" });
    assert.equal(dispatches.length, 0);
    assert.equal(edits.length, 1);
    assert.equal(messages.length, 1);
  }

  // 8) publish & reject 콜백
  {
    const { deps, dispatches, edits } = createFakeDeps("123456");
    const pubOut = await handleSilsokUpdate(
      { callback_query: { id: "c4", data: "ss:pub:118", message: { message_id: 13, chat: { id: 123456 } } } },
      deps
    );
    assert.deepEqual(pubOut, { handled: true, action: "publish", prNumber: 118 });
    assert.deepEqual(dispatches[0].inputs, { mode: "publish", pr_number: "118" });

    const rejOut = await handleSilsokUpdate(
      { callback_query: { id: "c5", data: "ss:rej:119", message: { message_id: 14, chat: { id: 123456 } } } },
      deps
    );
    assert.deepEqual(rejOut, { handled: true, action: "reject", prNumber: 119 });
    assert.deepEqual(dispatches[1].inputs, { mode: "reject", pr_number: "119" });
    assert.equal(edits.length, 2);
  }

  // 9) propose & custom_draft 명령
  {
    const { deps, dispatches, messages } = createFakeDeps("123456");
    const pOut = await handleSilsokUpdate({ message: { chat: { id: 123456 }, text: "/silsok" } }, deps);
    assert.deepEqual(pOut, { handled: true, action: "propose" });
    assert.deepEqual(dispatches[0].inputs, { mode: "propose" });

    const cOut = await handleSilsokUpdate(
      { message: { chat: { id: 123456 }, text: "/실속 알뜰폰 번호이동 주의사항" } },
      deps
    );
    assert.deepEqual(cOut, {
      handled: true,
      action: "custom_draft",
      keyword: "알뜰폰 번호이동 주의사항",
      category: "fixed-costs",
    });
    assert.deepEqual(dispatches[1].inputs, {
      mode: "draft",
      keyword: "알뜰폰 번호이동 주의사항",
      category: "fixed-costs",
    });
    assert.equal(messages.length, 2);
  }

  // 10) chatId 불일치 · 답장 · 무관한 메시지/콜백 (scenepick 비간섭)
  {
    const { deps, dispatches } = createFakeDeps("123456");
    assert.deepEqual(
      await handleSilsokUpdate(
        { callback_query: { data: `ss:go:${SEED_POOL[0].slug}`, message: { message_id: 1, chat: { id: 999999 } } } },
        deps
      ),
      { handled: false }
    );
    assert.deepEqual(
      await handleSilsokUpdate({ message: { chat: { id: 999999 }, text: "/silsok" } }, deps),
      { handled: false }
    );
    assert.deepEqual(
      await handleSilsokUpdate(
        { message: { chat: { id: 123456 }, text: "/silsok 수정해줘", reply_to_message: { message_id: 5 } } },
        deps
      ),
      { handled: false }
    );
    assert.deepEqual(
      await handleSilsokUpdate({ message: { chat: { id: 123456 }, text: "드라마 촬영지 주제 추천" } }, deps),
      { handled: false }
    );
    assert.deepEqual(
      await handleSilsokUpdate(
        { callback_query: { data: "review:approve:abc", message: { message_id: 2, chat: { id: 123456 } } } },
        deps
      ),
      { handled: false }
    );
    assert.equal(dispatches.length, 0);
  }
  console.log("  ✅ handleSilsokUpdate 전 케이스 및 scenepick 비간섭 검증");
  console.log("\n✅ testSilsokTelegram 전체 통과");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
