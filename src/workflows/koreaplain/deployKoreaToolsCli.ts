/**
 * Korea Plain 인터랙티브 도구 6종 + 허브 페이지를 Blogger 고정 페이지(/p/...)로 멱등 배포한다.
 * - 기본은 dry-run: `--apply` 없이는 아무것도 수정하지 않는다.
 * - About / Privacy Policy / Contact / Disclaimer / All Guides 페이지는 절대 건드리지 않는다.
 * 사용: npm run koreaplain:deploy-tools -- [--apply]
 */

import "dotenv/config";

import { KOREAPLAIN_BLOGGER_BLOG_ID, normalizeTkmUrl } from "../../config/publishTargets.js";
import { BingWebmasterClient, resolveBingSiteUrl } from "../../services/bing/BingWebmasterClient.js";
import { BloggerClient } from "../../services/publish/blogger/BloggerClient.js";
import {
  KOREA_TOOL_SPECS,
  KOREA_TOOLS_HUB_TITLE,
  buildKoreaToolHtml,
  buildKoreaToolsHubHtml,
} from "./koreaToolsPages.js";
import type { KoreaToolSpec } from "./koreaToolsPages.js";

async function main() {
  const apply = process.argv.includes("--apply");
  if (!KOREAPLAIN_BLOGGER_BLOG_ID) {
    console.error("오류: KSCENE_BLOGGER_BLOG_ID가 설정되지 않았습니다.");
    process.exit(1);
  }

  const blogger = new BloggerClient({ blogId: KOREAPLAIN_BLOGGER_BLOG_ID });
  const listed = await blogger.listPages({ fetchBodies: false });
  if (!listed.ok) {
    console.error(`Blogger listPages 실패: ${listed.error}`);
    process.exit(1);
  }

  const byTitle = new Map(listed.pages.map((p) => [p.title.trim().toLowerCase(), p]));
  console.log(`기존 Blogger 페이지: ${listed.pages.length}건 | 배포 대상 도구: ${KOREA_TOOL_SPECS.length}종 + 허브 1건`);

  if (!apply) {
    for (const spec of KOREA_TOOL_SPECS) {
      const hit = byTitle.get(spec.title.toLowerCase());
      console.log(`  - [dry-run] ${hit ? "UPDATE" : "CREATE"}: ${spec.title}`);
    }
    console.log(`  - [dry-run] ${byTitle.has(KOREA_TOOLS_HUB_TITLE.toLowerCase()) ? "UPDATE" : "CREATE"}: ${KOREA_TOOLS_HUB_TITLE}`);
    return;
  }

  const liveTools: Array<{ spec: KoreaToolSpec; url: string }> = [];
  const urlsToSubmit: string[] = [];

  for (const spec of KOREA_TOOL_SPECS) {
    const existing = byTitle.get(spec.title.toLowerCase());
    const html = buildKoreaToolHtml(spec, existing?.url ? normalizeTkmUrl(existing.url) : undefined);

    if (existing) {
      const patched = await blogger.patchPage(existing.id, spec.title, html);
      if (!patched.ok) {
        throw new Error(`페이지 갱신 실패 (${spec.title}): ${patched.error}`);
      }
      const url = normalizeTkmUrl(existing.url);
      liveTools.push({ spec, url });
      urlsToSubmit.push(url);
      console.log(`✅ [UPDATE] ${spec.title} → ${url}`);
    } else {
      const created = await blogger.insertPage(spec.title, html);
      if (!created.ok) {
        throw new Error(`페이지 생성 실패 (${spec.title}): ${created.error}`);
      }
      const url = normalizeTkmUrl(created.page.url);
      liveTools.push({ spec, url });
      urlsToSubmit.push(url);
      console.log(`✅ [CREATE] ${spec.title} → ${url}`);
    }
  }

  // 허브 페이지 배포
  const hubHtml = buildKoreaToolsHubHtml(liveTools);
  const existingHub = byTitle.get(KOREA_TOOLS_HUB_TITLE.toLowerCase());
  let hubUrl = "";
  if (existingHub) {
    const patched = await blogger.patchPage(existingHub.id, KOREA_TOOLS_HUB_TITLE, hubHtml);
    if (!patched.ok) throw new Error(`허브 페이지 갱신 실패: ${patched.error}`);
    hubUrl = normalizeTkmUrl(existingHub.url);
    console.log(`✅ [UPDATE] ${KOREA_TOOLS_HUB_TITLE} → ${hubUrl}`);
  } else {
    const created = await blogger.insertPage(KOREA_TOOLS_HUB_TITLE, hubHtml);
    if (!created.ok) throw new Error(`허브 페이지 생성 실패: ${created.error}`);
    hubUrl = normalizeTkmUrl(created.page.url);
    console.log(`✅ [CREATE] ${KOREA_TOOLS_HUB_TITLE} → ${hubUrl}`);
  }
  if (hubUrl) urlsToSubmit.push(hubUrl);

  // Bing URL 일괄 제출 (키가 있을 때만)
  const siteUrl = resolveBingSiteUrl(hubUrl || urlsToSubmit[0] || "https://www.koreaplain.com/");
  if (siteUrl && urlsToSubmit.length > 0) {
    const bingRes = await new BingWebmasterClient().submitUrls(siteUrl, urlsToSubmit);
    if ("ok" in bingRes && bingRes.ok) {
      console.log(`🔎 [bing] 도구 페이지 ${urlsToSubmit.length}건 제출 완료`);
    } else if ("skipped" in bingRes) {
      console.log(`ℹ️ [bing] 건너뜀 (${bingRes.skipped})`);
    } else {
      console.warn(`⚠️ [bing] 제출 실패(배포는 성공): ${bingRes.error}`);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
