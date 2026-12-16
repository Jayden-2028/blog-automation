// manifest(Supabase manuscript_manifest_topics, manuscriptManifest.ts) -> 열람용 index.html.
// file://로도, Cloudflare Pages로도 열리는 정적 페이지라 서버·번들러가 없다 -
// scripts/statusDashboard.ts와 같은 관례(문자열 템플릿 -> writeFile)를 따른다.
//
// 2026-09-15 재설계(BLOGSPOT_ONLY_DESIGN.md §4): 채널 단계가 사라져 트리가 날짜 -> 주제 2단이 됐고,
// 레이아웃·디자인을 사용자가 지정한 참조 파일
// (~/Documents/blog-manuscripts/naver-parenting/viewer.html)과 같은 구성으로 맞췄다.
// 포인트 컬러(--pen)만 그 파일의 벽돌색 대신 오렌지다. 참조 파일이 라이트 전용이라 여기도
// 다크 모드 분기를 두지 않는다(color-scheme:light로 고정해 브라우저가 반전시키지 않게 한다).
//
// 원고 본문은 Node에서 미리 parseManuscriptBlocks로 텍스트/이미지 블록으로 나눠 JSON에 담는다.
// 브라우저 쪽 JS가 같은 정규식을 다시 구현하면 화면에 보이는 것과 "복사" 버튼이 복사하는 것이
// 어긋날 위험이 있어, 파싱은 한 곳(parseManuscriptBlocks)에서만 한다.
//
// 이미지는 manifest의 images[](Supabase Storage 공개 URL)를 본문 마커 자리에 끼워 그린다 -
// 본문 자체에는 손대지 않는다(generateManuscriptImages.ts 주석 참고). A/B 비교 모드에서는 같은
// index에 provider만 다른 이미지가 2장 들어오므로 나란히 보여주고 어느 쪽인지 라벨을 붙인다.
//
// 수정(편집) 결과는 먼저 브라우저 localStorage에 남는다(2026-09-05 사용자 결정). "📤 수정본 반영"을
// 누르면 바뀐 항목만 Pages Function(functions/api/manuscript-edit.ts)으로 보내고, GitHub Actions가
// 발행 원고(DB)에 옮겨 적은 뒤 페이지를 다시 배포한다(2026-10-03, applyViewerEditRequest.ts).

import { parseManuscriptBlocks } from "./parseManuscriptBlocks.js";
import type { ManuscriptBlock } from "./parseManuscriptBlocks.js";
import { topicTrack } from "./manuscriptManifest.js";
import type { ManuscriptImage, ManuscriptManifest, ManuscriptTopicEntry, ViewerEditRecord, ImagePickRecord } from "./manuscriptManifest.js";
import { toGeminiPageView } from "../gemini-person/geminiShadowView.js";
import type { GeminiPageView } from "../gemini-person/geminiShadowView.js";
import { toTrialPageView } from "../writer-trial/writerTrialView.js";
import { writerSourceLabel } from "../gemini-write/geminiWriteTypes.js";
import type { TrialPageView } from "../writer-trial/writerTrialView.js";
import { DEFAULT_TRACK } from "../../notifications/telegramTracks.js";
import { TISTORY_CONFIG } from "../../config/publishTargets.js";
import type { Track } from "../../notifications/telegramTracks.js";

/**
 * 페이지 머리말·사이드바 문구. 엔터는 개편 전 문구 그대로다.
 * 사회는 발행 채널이 티스토리다(2026-10-06 자동 발행 재개) - 🟠 티스토리 버튼으로 올리므로 안내 문구가 엔터와 다르다.
 * 사회만 **뷰어에도 버튼이 있다**(2026-11-05 사용자 요청으로 복원 - 2026-10-07에 "진입점은 텔레그램 하나"로 뺐던 것).
 * 엔터·사용설명서는 그대로 텔레그램 버튼 하나이고 `hint`만 안내한다.
 */
// pen/penSoft는 강조색(--pen, --pen-soft)이다. 트랙을 한눈에 구분하려고 페이지마다 다르게 둔다(2026-10-05 사용자 요청):
// 엔터(네이버용) 다크 그린, 사회 네이비. 사용설명서는 기존 오렌지를 유지한다.
const TRACK_PAGE_COPY: Record<Track, { title: string; heading: string; meta: string; hint: string; pen: string; penSoft: string }> = {
  entertainment: {
    title: "원고 뷰어", heading: "왜지금 NAVER &amp; Blogger", meta: "원고 확인 → 텔레그램 버튼으로 발행", hint: "발행은 텔레그램의 🟢 네이버 발행 버튼으로만 됩니다",
    pen: "#1B5E3A", penSoft: "#E4F0E8",
  },
  // 2026-11-21 사용자 결정으로 티스토리 운영을 멈췄다. 페이지는 보관용으로 남기고 발행 버튼(PUBLISH_BUTTONS.social)은 뺐다.
  social: {
    title: "사회 이슈 원고 뷰어", heading: "사회 이슈 · 티스토리(보관)", meta: "티스토리 운영 중단(2026-11-21) — 보관용 페이지", hint: "티스토리 발행은 2026-11-21에 중단됐습니다. 필요하면 복사해 직접 올리세요",
    pen: "#1F3A68", penSoft: "#E7ECF5",
  },
  kscene: {
    title: "사용설명서 원고 뷰어", heading: "Korea Plain", meta: "원고 확인 → 🔵 Blogger 버튼으로 발행", hint: "발행은 아래 🔵 Blogger 버튼 또는 텔레그램 버튼으로 됩니다(같은 경로 - 되돌릴 수 없습니다)",
    pen: "#E8590C", penSoft: "#FDF0E6",
  },
  // 네이버 scenepick(2026-11-21): 맥미니 Codex가 쓰고 그린 원고. 발행 버튼이 없다 - 본문 복사 + 이미지 받기로 직접 올린다.
  // 강조색은 다른 세 페이지(그린·네이비·오렌지)와 겹치지 않는 보라로 둔다.
  scenepick: {
    title: "scenepick 원고 뷰어", heading: "scenepick · 네이버", meta: "네이버 블로그 scenepick 수동 발행용 — 본문 복사 + 이미지 받기",
    hint: "발행 버튼이 없습니다 — 본문을 복사하고 이미지를 받아 네이버 scenepick에 직접 올리세요(수정은 복사에만 적용, 저장 미지원)",
    pen: "#5B3A8C", penSoft: "#EFE8F7",
  },
};

export type RenderManuscriptPageOptions = {
  /** 이 트랙의 원고만 그린다. 생략하면 엔터(기존 index.html). */
  track?: Track;
};

const CATEGORY_LABEL: Record<string, string> = {
  incident: "사건사고",
  entertainment: "연예",
  ott: "OTT",
  parenting: "육아",
  living: "생활정보",
  community: "이슈",
  kscene: "사용설명서",
};

type PageTopic = {
  jobId: string;
  keyword: string;
  category: string | null;
  categoryLabel: string;
  date: string;
  title: string;
  sourceTag: "instagram" | null;
  /** 원고 출처 한 줄(writer 3단계). 옛 원고는 null. */
  writerLabel: string | null;
  sourceUrl: string | null;
  searchDescription: string | null;
  slug: string | null;
  tags: string[];
  blocks: ManuscriptBlock[];
  images: ManuscriptImage[];
  /** 이미지 수집 기록(2026-10-01). `[자리 N]`으로 시작하면 그 자리 것이다. */
  imageNotes: string[];
  /** 자리별로 판정자가 열어 본 후보(2026-10-02). 키는 자리 번호 문자열. */
  imageCandidates: Record<string, { number: number; url: string; sourcePage: string; width?: number | null; height?: number | null; picked?: boolean }[]>;
  /** 공백 제외 본문 글자수(참조 파일의 "본문 N자(공백 제외)"와 같은 기준). */
  charCount: number;
  /** 마지막 "수정본 반영" 결과(2026-10-03). 없으면 null. */
  viewerEdit: ViewerEditRecord | null;
  /** 마지막 후보 클릭 교체 결과(2026-10-07). 없으면 null. */
  imagePick: ImagePickRecord | null;
  /**
   * 인물 제미나이 그림자 버전(2026-11-19). 있을 때만 "기존 | 제미나이" 탭이 뜬다. 이미지·수정·저장·발행은 없다 -
   * 비교용 읽기 전용 화면이다(workflows/gemini-person).
   */
  gemini: GeminiPageView | null;
  /** writer 2단계 시험(2026-12). 있으면 "원고 1·2·3" 블라인드 탭 + 선택 기록 UI가 기존 화면을 대신한다. */
  trial: TrialPageView | null;
  /** 근거 자료(scenepick, 2026-11-21). 본문 밖에만 보여준다 - 복사 대상이 아니다. 없으면 빈 배열. */
  sources: { title: string; url: string; publishedAt: string | null }[];
  // 네이버 배리에이션(manifest의 naver 필드)은 뷰어에 싣지 않는다 - 배리에이션 단계는 2026-09-30에
  // 폐지됐고(generateNaverVariant 삭제) 새 원고는 전부 null이라 버튼이 영원히 "없음"으로만 떴다(2026-10-03).
};

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** <script type="application/json"> 안에 JSON을 안전하게 넣는다 - "</script" 시퀀스만 깨뜨린다. */
/**
 * 뷰어 발행 버튼이 붙는 트랙과 그 채널(2026-11-05). **엔터는 없다** - 네이버는 뷰어에서 복사해
 * 직접 올리는 채널이라 버튼이 가리킬 곳이 없다. 사회=티스토리, 사용설명서=Blogger.
 *
 * 트랙 차이는 전부 "JS 식 네 개"로 모아 둔다 - 아래 세 빌더는 이 식들을 그대로 끼워 넣기만 한다.
 * 그래서 채널이 하나 더 늘어도 markup·리스너·요청 코드를 다시 쓰지 않는다.
 */
type PublishButtonSpec = {
  /** /api/publish-request의 channel. publishApi.ts·publishRequestCli.ts의 CHANNELS에 있어야 한다. */
  channel: "tistory" | "blogspot";
  /** 버튼 element id. 트랙별로 달라 테스트가 "이 트랙에 버튼이 있는가"를 id로 단정한다. */
  id: string;
  /** 요청 중 라벨에 쓰는 표식. */
  mark: string;
  /** 평상시 버튼 라벨(JS 식). */
  labelExpr: string;
  /** 버튼 옆 안내(JS 식). */
  noteExpr: string;
  /** confirm 문구(JS 식). */
  askExpr: string;
  /** 요청이 받아들여진 뒤의 버튼 라벨(JS 식). */
  doneExpr: string;
};

/** 티스토리 뷰어 버튼(2026-11-05 복원). **2026-11-21 티스토리 운영 중단으로 쓰지 않는다** - 지우지 않고 남긴다. */
export const SOCIAL_TISTORY_BUTTON: PublishButtonSpec = {
  // 티스토리는 맥미니 폴러가 올린다(큐). 임시저장 모드(TISTORY_PUBLISH_MODE=draft)면 문구가 전부 바뀐다.
  channel: "tistory",
  id: "publish-tistory",
  mark: "🟠",
  labelExpr: "TISTORY_DRAFT_ONLY ? '🟠 티스토리 임시저장' : '🟠 티스토리 발행'",
  noteExpr:
    "TISTORY_DRAFT_ONLY ? '맥미니가 티스토리에 임시저장하고 글 관리 링크를 텔레그램으로 보냅니다 — 발행은 직접 해주세요' : '맥미니가 티스토리에 올리고 결과를 텔레그램으로 보냅니다'",
  askExpr:
    'TISTORY_DRAFT_ONLY ? "이 원고를 티스토리에 임시저장합니다.\\n맥미니가 올린 뒤 글 관리 링크를 텔레그램(사회 봇)으로 보냅니다.\\n발행은 직접 해주세요. 계속할까요?" : "이 원고를 티스토리에 발행 요청합니다.\\n맥미니가 올리고 결과를 텔레그램(사회 봇)으로 알립니다. 계속할까요?"',
  doneExpr: 'TISTORY_DRAFT_ONLY ? "🟠 임시저장 요청됨" : "🟠 발행 요청됨"',
};

const PUBLISH_BUTTONS: Partial<Record<Track, PublishButtonSpec>> = {
  // 사회(티스토리) 버튼은 2026-11-21 사용자 결정(티스토리 운영 중단)으로 뺐다. social.html은 보관용으로 남는다.
  // 되살리기 = `social: SOCIAL_TISTORY_BUTTON,` 한 줄 + telegramTracks.ts의 사회 채널 복원.
  // scenepick은 처음부터 버튼이 없다(네이버 수동 발행 - 본문 복사 + 이미지 받기).
  //
  // Blogger는 맥미니를 거치지 않는다 - GitHub Actions가 Blogger API로 그 자리에서 올린다(텔레그램
  // 🔵 버튼과 같은 경로). 임시저장 모드가 없으므로 문구도 하나뿐이다.
  kscene: {
    channel: "blogspot",
    id: "publish-blogspot",
    mark: "🔵",
    labelExpr: "'🔵 Blogger 발행'",
    noteExpr: "'Korea Plain 블로그에 올리고 주소를 텔레그램으로 보냅니다'",
    askExpr:
      '"이 원고를 Blogger(Korea Plain)에 발행합니다.\\n올린 뒤 주소를 텔레그램(사용설명서 봇)으로 보냅니다.\\n되돌릴 수 없습니다. 계속할까요?"',
    doneExpr: '"🔵 발행 요청됨"',
  },
};

/** 발행 버튼 리스너 연결. markup·함수와 같은 이유로 버튼이 있는 트랙 페이지에만 넣는다. */
function publishWireScript(spec: PublishButtonSpec): string {
  return `      var pubBtn = document.getElementById("${spec.id}");
      if (pubBtn) pubBtn.addEventListener("click", function () { submitPublish(topic, pubBtn); });`;
}

/**
 * 발행(임시저장) 바 markup. publishScript와 같은 이유로 **버튼이 있는 트랙 페이지에만** 끼운다 -
 * 다른 트랙 페이지에는 버튼 markup도 들어 있지 않아야 한다.
 */
function publishBarScript(spec: PublishButtonSpec): string {
  return `      // 발행 바 - **툴바 밖 자기 줄에** 둔다(2026-11-05 사용자 요청으로 복원).
      // 2026-10-07에 "진입점은 텔레그램 하나"로 뺐던 버튼이다 - 그때 서버 쪽 publishApi·워크플로·CLI를
      // 남겨 둬서 여기만 되살리면 된다. 되돌릴 수 없는 동작이라 복사·수정 버튼 사이에 섞지 않는다.
      //
      // **저장 안 된 수정이 있으면 누를 수 없다**: 발행은 DB 원고를 읽으므로, 뷰어에서 고치고 바로 누르면
      // 옛 글이 올라간다. 저장 요청이 날아가는 중(sentAt)에도 막는다 - 그 사이 올리면 경합이다.
      var pubBlocked = pendingCount > 0 || !!sentAt;
      var pubLabel = ${spec.labelExpr};
      h += '<div class="publish-bar">';
      h += '<button class="btn-publish" id="${spec.id}"' + (pubBlocked ? ' disabled' : '') + '>' + pubLabel + '</button>';
      h += '<span class="publish-note' + (pubBlocked ? ' bad' : '') + '">' + (pubBlocked
        ? '먼저 💾 수정본 저장을 누르고, 저장이 끝난 뒤(1~2분) 새로고침하고 누르세요'
        : (${spec.noteExpr})) + '</span>';
      h += '</div>';

`;
}

/**
 * 뷰어 발행 요청 스크립트. **버튼이 있는 트랙 페이지에만** 끼운다(2026-11-05) - 엔터 페이지에는
 * 발행 진입점이 없어야 하고, 코드가 들어 있지 않은 것이 그 사실을 가장 분명히 한다
 * (testManuscriptTrackPages가 그걸 단정한다).
 *
 * 템플릿 리터럴 안에 두지 않는다 - 중첩되면 \\n 같은 이스케이프가 한 겹 더 꼬인다.
 */
function publishScript(spec: PublishButtonSpec): string {
  return `    /**
     * 뷰어 발행 요청(2026-11-05 복원). **텔레그램 버튼과 같은 경로**로 간다 - 둘 다 눌러도 한 번만
     * 올라간다. 결과 알림도 텔레그램으로 같이 온다.
     *
     * 저장 안 된 수정은 호출부가 버튼으로 막지만 여기서 한 번 더 본다 - 버튼이 활성인 채로 화면이
     * 오래 떠 있었을 수 있다(수정은 localStorage에 쌓이고 화면은 그대로다).
     */
    function submitPublish(topic, btn) {
      var pending = Object.keys(pendingEdits(topic, loadEdits(topic.jobId) || {})).length;
      if (pending > 0) { toast("먼저 💾 수정본 저장을 눌러주세요 (" + pending + "곳 미저장)"); return; }
      if (loadSent(topic.jobId)) { toast("수정본 저장이 끝날 때까지 기다렸다가(1~2분) 새로고침 후 눌러주세요"); return; }
      if (location.protocol === "file:") { toast("온라인 원고 페이지에서만 요청할 수 있습니다"); return; }
      var ask = ${spec.askExpr};
      if (!window.confirm(ask)) return;
      var label = btn.textContent;
      btn.disabled = true;
      btn.textContent = "${spec.mark} 요청 중…";
      function fail(msg) { btn.disabled = false; btn.textContent = label; toast(msg); }
      fetch("/api/publish-request", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jobId: topic.jobId, channel: "${spec.channel}" }),
      }).then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (body) {
          if (res.status === 202) {
            // 버튼은 **되살리지 않는다** - 다시 누르면 요청이 하나 더 간다. 큐가 중복을 막지만
            // 임시저장 모드에서는 글이 하나 더 생길 수 있다(새로고침하면 버튼이 돌아온다).
            btn.textContent = ${spec.doneExpr};
            toast("요청했습니다 — 결과는 텔레그램으로 옵니다");
            return;
          }
          fail((body && body.error) || ("요청 실패(" + res.status + ")"));
        });
      }).catch(function () {
        fail("요청 실패 — 로그인이 만료됐을 수 있습니다. 새로고침 후 다시 누르세요");
      });
    }

`;
}

function safeJson(data: unknown): string {
  return JSON.stringify(data).replace(/<\/script/gi, "<\\/script");
}

function toPageTopic(entry: ManuscriptTopicEntry): PageTopic {
  const m = entry.manuscript;
  const trial = toTrialPageView(entry.jobId, m.writerTrial, { title: m.title, body: m.body, imagePrompts: m.imagePrompts });
  return {
    jobId: entry.jobId,
    keyword: entry.keyword,
    category: entry.category,
    categoryLabel: (entry.category && CATEGORY_LABEL[entry.category]) || entry.category || "미분류",
    date: entry.date,
    title: m.title,
    sourceTag: m.sourceTag ?? null,
    writerLabel: writerSourceLabel(m.writerSource),
    sourceUrl: m.sourceUrl ?? null,
    searchDescription: m.searchDescription,
    slug: m.slug,
    tags: m.tags,
    blocks: parseManuscriptBlocks(m.body, m.imagePrompts),
    images: m.images,
    imageNotes: m.imageNotes ?? [],
    imageCandidates: m.imageCandidates ?? {},
    charCount: m.body.replace(/\s/g, "").length,
    viewerEdit: m.viewerEdit ?? null,
    imagePick: m.imagePick ?? null,
    // 시험 화면이 있으면 옛 "기존 | 제미나이" 탭은 접는다(같은 제미나이 원고가 두 군데 보이지 않게).
    gemini: trial ? null : toGeminiPageView(m.geminiShadow),
    trial,
    sources: (m.sources ?? [])
      .filter((source) => source && typeof source.url === "string" && /^https?:\/\//i.test(source.url))
      .map((source) => ({ title: String(source.title ?? ""), url: source.url, publishedAt: source.publishedAt ?? null })),
  };
}

export function renderManuscriptPage(
  manifest: ManuscriptManifest,
  generatedAt: Date = new Date(),
  options: RenderManuscriptPageOptions = {}
): string {
  const track = options.track ?? DEFAULT_TRACK;
  const copy = TRACK_PAGE_COPY[track];
  // 이 트랙에 뷰어 발행 버튼이 있는가(없으면 markup·함수·리스너를 아예 넣지 않는다).
  const publishButton = PUBLISH_BUTTONS[track];
  const topics = manifest.topics
    .filter((topic) => topicTrack(topic) === track)
    .sort(
    (a, b) => b.date.localeCompare(a.date) || b.readyAt.localeCompare(a.readyAt)
  );
  const pageTopics = topics.map(toPageTopic);

  const generated = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Seoul",
    dateStyle: "short",
    timeStyle: "short",
  }).format(generatedAt);

  // kstDateString(prepareManuscript.ts)과 같은 포맷(en-CA -> YYYY-MM-DD)으로 오늘 날짜를 계산해,
  // 그 날짜 그룹만 기본으로 펼쳐 둔다. 오늘 준비된 원고가 없으면 가장 최근 날짜를 펼쳐서,
  // 페이지를 열자마자 전부 접혀 비어 보이는 것을 막는다.
  const todayKst = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(generatedAt);

  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${copy.title}</title>
<style>
  :root{color-scheme:light;
        --bg:#FAF7F2;--fg:#2B2621;--muted:#8C8178;--line:#E2D9CB;--card:#F3EDE2;
        --pen:${copy.pen};--pen-soft:${copy.penSoft};--warn:#8A6A22;
        --ig:#C13584;--ig-soft:#FCE4EC;
        --font:"Pretendard","Apple SD Gothic Neo","Noto Sans KR",system-ui,sans-serif;}
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--fg);
       font:14px/1.65 var(--font);word-break:keep-all;-webkit-font-smoothing:antialiased}

  /* 모바일 상단바(햄버거) - 참조 파일엔 없지만 사용자가 폰으로도 본다. 데스크톱에선 숨긴다. */
  .topbar{display:flex;align-items:center;gap:10px;padding:10px 12px;border-bottom:1px solid var(--line);
          position:sticky;top:0;background:var(--bg);z-index:20}
  .topbar-title{font-weight:700;font-size:15px;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .nav-toggle-btn{border:1px solid var(--line);background:var(--card);color:var(--fg);border-radius:8px;
                  width:40px;height:40px;min-width:40px;font-size:18px;line-height:1;cursor:pointer}
  .backdrop{display:none;position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:29}
  body.nav-open .backdrop{display:block}

  aside{position:fixed;top:0;left:0;bottom:0;width:85vw;max-width:300px;background:var(--bg);
        border-right:1px solid var(--line);overflow-y:auto;padding:18px 14px;z-index:30;
        transform:translateX(-100%);transition:transform .2s ease}
  body.nav-open aside{transform:translateX(0)}
  aside h1{font-size:15px;margin:0 0 3px;letter-spacing:-.025em}
  aside .meta{color:var(--muted);font-size:12px;margin-bottom:18px;line-height:1.55}
  .empty{color:var(--muted);padding:16px;font-size:13px}

  .navgroup{margin-bottom:6px}
  .navgroup-title{font-size:11.5px;font-weight:700;color:var(--muted);letter-spacing:.02em;
          padding:8px 10px;cursor:pointer;border-radius:7px;
          display:flex;align-items:center;justify-content:space-between;user-select:none}
  .navgroup-title:hover{background:var(--card)}
  .navgroup-title .arrow{display:inline-block;transition:transform .15s;color:var(--muted);font-size:10px}
  .navgroup.open .navgroup-title .arrow{transform:rotate(90deg)}
  .navgroup-items{display:none;padding-top:2px}
  .navgroup.open .navgroup-items{display:block}
  .navgroup-title .cnt{font-weight:400;opacity:.75;margin-left:4px}
  .navbtn{display:block;width:100%;text-align:left;background:none;border:none;color:var(--fg);
          padding:9px 10px;border-radius:7px;cursor:pointer;font:inherit;font-size:13px;margin-bottom:2px}
  .navbtn:hover{background:var(--card)}
  .navbtn.active{background:var(--pen);color:#fff}

  main{padding:20px 16px 90px}
  .wrap{max-width:780px}
  .placeholder{color:var(--muted);padding:8px}
  .cat-badge{display:inline-block;font-size:11px;font-weight:700;color:var(--pen);
          border:1px solid var(--pen);border-radius:5px;padding:2px 8px;margin-bottom:8px}
  /* 인스타그램 수동 큐레이션 원고 배지(2026-09-21) - 사용자가 직접 고른 소재임을 한눈에 구분. */
  .src-badge{display:inline-block;font-size:11px;font-weight:700;color:#fff;background:var(--ig);
          border-radius:5px;padding:2px 8px;margin:0 0 8px 6px;text-decoration:none;vertical-align:middle}
  .doc-title{font-size:19px;font-weight:800;letter-spacing:-.025em;margin:0 0 4px;line-height:1.4}
  .doc-title.ig{background:var(--ig-soft);padding:4px 10px;border-radius:6px;
          box-shadow:inset 3px 0 0 var(--ig);margin-left:-10px}
  .doc-sub{color:var(--muted);font-size:12.5px;margin:0 0 18px}
  .doc-sub code{font-family:ui-monospace,Menlo,monospace;font-size:11.5px}
  .doc-sub .bad{color:var(--warn);font-weight:700}

  .thumbrow{display:flex;gap:16px;align-items:flex-start;margin-bottom:18px;flex-wrap:wrap}
  .thumbrow img{width:184px;height:184px;object-fit:cover;border-radius:8px;flex:0 0 auto;
                border:1px solid var(--line);background:var(--card)}
  .thumbrow .tx{font-size:12.5px;color:var(--muted);line-height:1.8;flex:1 1 220px;min-width:0}
  .thumbrow .tx b{color:var(--fg)}

  .meta-grid{display:grid;grid-template-columns:82px 1fr auto;gap:7px 10px;align-items:start;
             background:var(--card);border:1px solid var(--line);border-radius:9px;padding:13px 15px;margin-bottom:16px}
  .k{color:var(--muted);font-size:12.5px;padding-top:3px}
  .v{font-size:13.5px;min-width:0;overflow-wrap:anywhere}
  .mini{border:1px solid var(--line);background:#fff;color:var(--fg);border-radius:5px;
        padding:3px 9px;font:inherit;font-size:12px;cursor:pointer;white-space:nowrap}
  .mini:hover{border-color:var(--pen);color:var(--pen)}

  .toolbar{display:flex;gap:8px;margin-bottom:20px;flex-wrap:wrap}
  .btn{border:1px solid var(--line);background:#fff;color:var(--fg);border-radius:8px;
       padding:9px 15px;font:inherit;font-size:13px;cursor:pointer;min-height:38px}
  .btn:hover{border-color:var(--pen)}
  .btn.primary{background:var(--pen);border-color:var(--pen);color:#fff}
  .btn.primary:hover{opacity:.9}
  .btn.active{background:var(--warn);border-color:var(--warn);color:#fff}
  .edited-badge{font-size:12px;color:var(--warn);align-self:center}
  /* 발행(임시저장) 버튼. **툴바 버튼들과 일부러 다르게** 생겼다(2026-11-05 사용자 요청) - 되돌릴 수 없는
     동작이라 복사·수정 버튼 사이에서 같은 모양으로 섞이면 잘못 눌린다. 자기 줄을 쓰고, 색은 팔레트의
     트랙 강조색(--pen)이 아니라 고정 초록이다(트랙마다 달라지면 "그 버튼"으로 기억되지 않는다). */
  .publish-bar{margin:14px 0 4px;padding:14px 16px;border:1px solid #BFD8C2;border-radius:12px;
          background:#F1F8F2;display:flex;flex-wrap:wrap;gap:10px 14px;align-items:center}
  .btn-publish{font-size:17px;font-weight:800;letter-spacing:-.2px;padding:14px 26px;border-radius:10px;
          border:1px solid #1F7A3A;background:#22873F;color:#fff;cursor:pointer;line-height:1.2;
          box-shadow:0 1px 0 rgba(0,0,0,.06)}
  .btn-publish:hover:enabled{background:#1C7236}
  .btn-publish:disabled{background:#C9D6CC;border-color:#C9D6CC;color:#6B726D;cursor:not-allowed;box-shadow:none}
  .publish-note{font-size:13px;color:#2F5A3A}
  .publish-note.bad{color:var(--warn);font-weight:700}
  .edit-result{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:9px 13px;
               font-size:12.5px;margin:-8px 0 16px;line-height:1.7}
  .edit-result ul{margin:4px 0 0;padding-left:18px;color:var(--warn)}
  .edit-result .bad{color:var(--warn);font-weight:700}

  #preview{background:#fff;border:1px solid var(--line);border-radius:10px;padding:26px 24px}
  #preview p{margin:0 0 1.15em;font-size:15px;line-height:1.95;white-space:pre-wrap}
  /* 발행 서식과 같은 비율로 보여준다(renderPublishBlocks.ts): 본문 15px, 소제목 19px,
     소제목 아래 간격 0, 해시태그 앞 두 줄. 화면에서 본 간격이 복사 결과와 같아야 한다. */
  #preview p.h{font-weight:800;font-size:19px;margin:0;letter-spacing:-.02em}
  #preview p.tags-line{color:var(--muted);font-size:15px;margin-top:2.3em}
  .editable[contenteditable="true"]{outline:2px dashed var(--pen);outline-offset:4px;
                                    padding:4px;border-radius:6px}

  figure.cut{margin:1.15em 0}  /* 위아래 한 줄씩 - 규칙 4 */
  figure.cut img{width:100%;height:auto;display:block;border-radius:8px;background:var(--card)}
  figure.cut figcaption{font-size:12.5px;color:#6B6259;margin-top:8px;line-height:1.6}
  figure.cut figcaption .cap{margin-right:8px}
  figure.cut figcaption .cap.editing{outline:2px dashed var(--pen);outline-offset:3px;border-radius:4px;
                                     padding:1px 3px;background:#fff;color:var(--fg)}
  figure.cut figcaption .cap-edit{vertical-align:baseline}
  .cutlab{display:inline-block;font-size:11px;font-weight:700;color:var(--muted);
          border:1px solid var(--line);border-radius:4px;padding:1px 7px;margin-right:8px;
          font-family:ui-monospace,Menlo,monospace}
  .cutpair{display:grid;grid-template-columns:1fr 1fr;gap:10px}
  @media (max-width:560px){.cutpair{grid-template-columns:1fr}}
  .cutpair .one{min-width:0}
  .cutpair .who{font-size:11px;font-weight:700;color:var(--pen);margin-bottom:4px;
                font-family:ui-monospace,Menlo,monospace}
  .cands{margin-top:8px;font-size:12px}
  .cands summary{cursor:pointer;color:var(--muted,#666)}
  .candgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:8px;margin-top:8px}
  .cand img{width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:6px;border:1px solid #ddd;background:#f3f3f3}
  .cand.picked img{border:2px solid #2e7d32}
  .cand .cand-pick{display:block;width:100%;padding:0;border:0;background:none;cursor:pointer;position:relative}
  .cand .cand-pick:hover img{outline:2px solid var(--pen);outline-offset:1px}
  .cand .cand-pick:disabled{cursor:progress;opacity:.55}
  .doc-title.editable[contenteditable="true"]{outline-offset:2px}
  .title-row{display:flex;align-items:flex-start;gap:8px}
  .title-row .doc-title{flex:1;min-width:0}
  .title-row .title-edit{flex:none;margin-top:3px}
  .edited-badge.unsaved{font-weight:700;background:var(--warn-soft,#FFF4D6);padding:4px 8px;border-radius:6px}
  .title-note{display:none;font-size:12px;color:var(--muted,#666);margin:0 0 6px}
  body.editing .title-note,.title-note.on{display:block}
  .pub-hint{font-size:12px;color:var(--muted,#666);align-self:center}
  .cand-note{margin-top:6px;font-size:12px;line-height:1.5;color:var(--muted,#666)}
  .cand-note.bad{color:#b3261e}
  .cand-note.busy{color:var(--pen);font-weight:600}
  .candlab{margin-top:2px;line-height:1.4}
  .missing{border:1px dashed var(--pen);border-radius:8px;background:var(--pen-soft);
           padding:11px 14px;font-size:12.5px;color:var(--pen)}
  .prompt-inline{font-family:ui-monospace,Menlo,monospace;font-size:12px;line-height:1.6;
                 background:var(--card);border:1px solid var(--line);border-radius:6px;
                 padding:8px 10px;margin-top:8px;white-space:pre-wrap;overflow-wrap:anywhere;color:#6B6259}

  /* 인물 제미나이 비교 탭(2026-11-19) - 기존 원고와 Gemini 단독 원고를 같은 자리에서 오간다. 읽기 전용이다. */
  .shadow-tabs{display:flex;gap:6px;margin:0 0 16px}
  .shadow-tab{border:1px solid var(--line);background:#fff;color:var(--fg);border-radius:999px;padding:6px 16px;
              font:inherit;font-size:13px;font-weight:600;cursor:pointer}
  .shadow-tab.on{background:var(--pen);border-color:var(--pen);color:#fff}
  .shadow-note{background:var(--pen-soft);border-radius:8px;padding:9px 12px;font-size:12.5px;line-height:1.6;margin:0 0 14px;color:var(--fg)}
  .shadow-err{background:#FBEAEA;border:1px solid #E5B5B5;border-radius:8px;padding:9px 12px;font-size:13px;margin:0 0 14px;color:#7A2B2B}
  .shadow-body p{margin:0 0 14px;font-size:15px;line-height:1.85;white-space:pre-wrap}
  .shadow-body p.h{font-size:19px;font-weight:800;margin:26px 0 8px;line-height:1.5}
  .shadow-body ul{margin:0 0 14px;padding-left:22px;font-size:15px;line-height:1.85}
  .shadow-src{font-size:13px;line-height:1.7;word-break:break-all}
  .src-list{margin:10px 0 4px;font-size:13px}
  .src-list summary{cursor:pointer;color:var(--muted)}
  figure.cut .cap-note{font-size:12.5px;color:var(--muted);margin-top:6px;text-align:center}
  .shadow-notes{white-space:pre-wrap;font-size:12.5px;line-height:1.7}


  /* writer 2단계 시험(2026-12) - 원고 1·2·3 블라인드 탭 + 선택 기록 */
  .trial-badge{display:inline-block;font-size:11.5px;font-weight:700;border-radius:999px;padding:2px 10px;background:var(--pen);color:#fff;margin-left:6px}
  .trial-pick{border:1px solid var(--line);border-radius:10px;background:#fff;padding:14px 16px;margin:28px 0 8px}
  .trial-pick h3{margin:0 0 10px;font-size:15px}
  .trial-pick .row{display:flex;flex-wrap:wrap;gap:6px 14px;align-items:center;margin:6px 0;font-size:13.5px}
  .trial-pick select,.trial-pick textarea{font:inherit;font-size:13.5px;border:1px solid var(--line);border-radius:6px;padding:4px 6px}
  .trial-pick textarea{width:100%;min-height:54px;box-sizing:border-box}
  .trial-rev{font-size:12.5px;line-height:1.7;margin:10px 0}
  .trial-rev table{font-size:12.5px}
  .trial-rev .warn{color:#8A5A00}

  h2.sec{font-size:15px;margin:34px 0 12px;letter-spacing:-.025em}
  table{border-collapse:collapse;width:100%;font-size:13px}
  th,td{text-align:left;padding:9px 11px;border-bottom:1px solid var(--line);vertical-align:top;line-height:1.6}
  th{width:88px;color:var(--muted);font-weight:600;white-space:nowrap}
  td.copycol{width:56px;text-align:right}
  pre{background:#F2EBE0;border:1px solid var(--line);border-radius:8px;padding:12px 14px;
      font-family:ui-monospace,Menlo,monospace;font-size:12px;line-height:1.6;white-space:pre-wrap;
      overflow-wrap:anywhere;margin:0 0 10px}
  .toast{position:fixed;bottom:24px;left:50%;transform:translateX(-50%);background:#2B2621;color:#fff;
         padding:10px 20px;border-radius:9px;font-size:13px;opacity:0;pointer-events:none;
         transition:opacity .15s;z-index:40;max-width:90vw;text-align:center}
  .toast.show{opacity:1}

  /* 데스크톱: 상단바를 없애고 사이드바를 참조 파일처럼 항상 보이는 고정 패널로 */
  @media (min-width:860px){
    .topbar,.backdrop{display:none}
    body{display:flex;height:100vh}
    aside{position:static;transform:none;width:262px;flex:0 0 262px;height:100vh;z-index:auto}
    main{flex:1;overflow-y:auto;padding:26px 34px 90px}
  }
</style>
</head>
<body>
  <div class="topbar">
    <button type="button" class="nav-toggle-btn" id="nav-toggle" aria-label="원고 목록 열기">☰</button>
    <div class="topbar-title">${copy.title}</div>
  </div>
  <div class="backdrop" id="backdrop"></div>
  <aside id="sidebar">
    <h1>${copy.heading}</h1>
    <p class="meta">${copy.meta}<br>생성 ${escapeHtml(generated)} (KST)</p>
    <div id="nav"></div>
  </aside>
  <main id="main"><div class="wrap" id="wrap"><div class="placeholder">${pageTopics.length === 0 ? "아직 준비된 원고가 없습니다." : "왼쪽에서 원고를 선택하세요."}</div></div></main>
  <div class="toast" id="toast"></div>

  <script id="manuscript-data" type="application/json">${safeJson(pageTopics)}</script>
  <script>
    var DATA = JSON.parse(document.getElementById("manuscript-data").textContent);
    var TODAY = ${safeJson(todayKst)};
    // 이 페이지의 트랙. 사회(social)만 🟠 티스토리 발행 버튼이 붙는다(TISTORY_AUTO_PUBLISH_DESIGN.md §5).
    var TRACK = ${safeJson(track)};
    var PUBLISH_HINT = ${safeJson(copy.hint)};
    // 티스토리가 임시저장까지만 하는지(2026-11-05, TISTORY_PUBLISH_MODE). 버튼 문구·확인창이 이걸 따른다 -
    // 임시저장만 하는데 "발행"이라고 적으면 거짓말이 된다.
    var TISTORY_DRAFT_ONLY = ${safeJson(TISTORY_CONFIG.publishMode === "draft")};
    var wrap = document.getElementById("wrap");
    var toastEl = document.getElementById("toast");

    function setNavOpen(open) { document.body.classList.toggle("nav-open", open); }
    document.getElementById("nav-toggle").addEventListener("click", function () {
      setNavOpen(!document.body.classList.contains("nav-open"));
    });
    document.getElementById("backdrop").addEventListener("click", function () { setNavOpen(false); });

    function toast(msg) {
      toastEl.textContent = msg;
      toastEl.classList.add("show");
      setTimeout(function () { toastEl.classList.remove("show"); }, 1500);
    }

    function esc(v) {
      return String(v == null ? "" : v)
        .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
    }

    function copyText(text) {
      navigator.clipboard.writeText(text).then(
        function () { toast("복사했습니다"); },
        function () { toast("복사 실패 - 브라우저 권한을 확인하세요"); }
      );
    }

    /** rich HTML을 text/html + text/plain 둘 다로 복사한다. file://에서 Clipboard API가 막히면
     *  contenteditable 선택 영역 + execCommand("copy") 폴백, 그마저 안 되면 plain text만. */
    function copyRich(html, text) {
      if (navigator.clipboard && window.ClipboardItem) {
        try {
          var item = new ClipboardItem({
            "text/html": new Blob([html], { type: "text/html" }),
            "text/plain": new Blob([text], { type: "text/plain" }),
          });
          navigator.clipboard.write([item]).then(
            function () { toast("복사했습니다(서식 포함)"); },
            function () { copyRichFallback(html, text); }
          );
          return;
        } catch (e) { /* fall through */ }
      }
      copyRichFallback(html, text);
    }

    function copyRichFallback(html, text) {
      try {
        var box = document.createElement("div");
        box.setAttribute("contenteditable", "true");
        box.style.position = "fixed";
        box.style.left = "-9999px";
        box.innerHTML = html;
        document.body.appendChild(box);
        var range = document.createRange();
        range.selectNodeContents(box);
        var sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        var ok = document.execCommand("copy");
        sel.removeAllRanges();
        document.body.removeChild(box);
        if (ok) { toast("복사했습니다(서식 포함)"); return; }
      } catch (e) { /* fall through */ }
      copyText(text);
    }

    // ---- 이미지 로컬 저장(2026-09-29 사용자 요청) ----
    // 이미지는 Supabase Storage 공개 URL이고 맥의 launchd(manuscript-export)가 30분마다
    // 보관함으로 내려받는다. 그 주기를 기다리지 않고, 또 맥이 아닌 기기에서도 이 화면에서 바로
    // 받으려고 붙인 버튼이다.
    //
    // 이 버튼은 낱장으로 받는다(2026-09-29 사용자 결정). 브라우저가 "파일 여러 개를
    // 다운로드하시겠습니까"를 한 번 묻고, 허용하면 그대로 다운로드 폴더에 떨어진다.
    // 묶음으로 받는 🗂 버튼은 2026-11-06에 **더한** 것이고, 이 경로를 대체하지 않는다 -
    // 한 장만 필요할 때가 있고, fetch가 막혔을 때의 ?download= 폴백도 여기에만 있다.
    //
    // 파일명은 manifest의 fileName(보관함·sync:images와 같은 이름)을 쓴다. 본문 순서가 이름 앞의
    // 번호라, 받은 순서 그대로 편집기에 올리면 된다.

    function saveBlob(blob, fileName) {
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      // 즉시 해제하면 사파리에서 저장이 취소되는 일이 있어 한 박자 늦춘다.
      setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    }

    /** 파일명 충돌 방지 - A/B 비교처럼 같은 이름이 두 번 나오면 뒤엣것에 -2를 붙인다. */
    function uniqueName(used, name) {
      if (!used[name]) { used[name] = 1; return name; }
      used[name] += 1;
      var dot = name.lastIndexOf(".");
      var stem = dot > 0 ? name.slice(0, dot) : name;
      var ext = dot > 0 ? name.slice(dot) : "";
      return stem + "-" + used[name] + ext;
    }

    /** fetch가 막혔을 때의 폴백 - Storage의 ?download= 로 서버가 파일명을 정해 내려보낸다. */
    function downloadViaLink(shot, fileName) {
      var url = shot.url + (shot.url.indexOf("?") >= 0 ? "&" : "?")
        + "download=" + encodeURIComponent(fileName);
      var a = document.createElement("a");
      a.href = url;
      a.rel = "noopener";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    }

    function downloadImages(topic, btn) {
      var shots = (topic.images || []).filter(function (s) { return s.url; });
      if (shots.length === 0) { toast("내려받을 이미지가 없습니다"); return; }

      var label = btn.textContent;
      btn.disabled = true;

      var used = {};
      var saved = 0;
      var failed = 0;
      var chain = Promise.resolve();

      shots.forEach(function (s, i) {
        chain = chain.then(function () {
          btn.textContent = "⬇️ 내려받는 중 " + (i + 1) + "/" + shots.length;
          var name = uniqueName(used, s.fileName || (i + 1) + ".jpg");
          return fetch(s.url).then(function (res) {
            if (!res.ok) throw new Error(String(res.status));
            return res.blob();
          }).then(function (blob) {
            saveBlob(blob, name);
            saved += 1;
          }).catch(function () {
            // CORS·네트워크로 fetch가 막힌 경우. 링크로 한 번 더 시도한다(성공 여부는 알 수 없어
            // 저장한 것으로 센다 - 실패하면 브라우저가 그 자리에서 알려준다).
            try { downloadViaLink(s, name); saved += 1; } catch (e) { failed += 1; }
          }).then(function () {
            // 한꺼번에 몰아치면 브라우저가 뒤엣것을 흘린다. 한 박자씩 띄운다.
            return new Promise(function (done) { setTimeout(done, 250); });
          });
        });
      });

      chain.then(function () {
        btn.disabled = false;
        btn.textContent = label;
        toast(failed === 0
          ? "이미지 " + saved + "장을 내려받았습니다"
          : "이미지 " + saved + "장 저장 · " + failed + "장 실패");
      });
    }

    // ---- 이미지 묶음(ZIP) 저장(2026-11-06 사용자 요청) ----
    // 2026-09-29에는 "낱장으로만, zip으로 묶지 않는다"였다. 그 결정을 지우지 않고 **ZIP을 더한다** -
    // 한 장만 필요할 때는 낱장이 빠르고, 네이버·인물 백과처럼 **복붙으로 올리는 경로**에서는 매번
    // 전부 받으므로 한 장씩 저장 창을 지나는 일이 반복 작업이었다.
    //
    // 왜 브라우저에서 묶는가(Pages Function이 아니라):
    //  · 뷰어 이미지는 전 트랙이 Supabase Storage 공개 URL 하나뿐이고, 그 응답이
    //    \`access-control-allow-origin: *\`를 보내므로 브라우저가 바이트를 읽을 수 있다(2026-11-06 확인).
    //  · Pages Function에는 DB 자격증명이 없다 - Access 토큰 검증과 GitHub dispatch만 한다
    //    (editApi.ts). 서버에서 묶으려면 Supabase 비밀값을 Pages 환경에 새로 넣거나 클라이언트가
    //    보낸 URL을 그대로 받아 와야 한다(후자는 임의 주소를 대신 받아 주는 구멍이다).
    //  · JPEG·PNG는 이미 압축돼 있어 deflate가 거의 줄이지 못한다. 무압축(store) ZIP이면 외부
    //    스크립트(JSZip 등 100KB대) 없이 아래 코드로 끝나고, file://로 연 페이지에서도 된다.

    var CRC_TABLE = null;
    function crc32(bytes) {
      if (!CRC_TABLE) {
        CRC_TABLE = new Int32Array(256);
        for (var n = 0; n < 256; n += 1) {
          var c = n;
          for (var k = 0; k < 8; k += 1) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
          CRC_TABLE[n] = c;
        }
      }
      var crc = -1;
      for (var i = 0; i < bytes.length; i += 1) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ bytes[i]) & 0xFF];
      return (crc ^ -1) >>> 0;
    }

    /**
     * 무압축(store) ZIP 한 덩이. entries는 [{ name, bytes }]다.
     * ZIP64는 쓰지 않는다 - 한 원고의 이미지는 몇 장이라 4GB·65535개에 닿지 않는다.
     * 파일명이 한글이라 general purpose flag의 bit 11(UTF-8)을 세운다 - 이 비트가 없으면
     * 윈도 탐색기가 CP949로 읽어 이름이 깨진다.
     */
    function buildZip(entries, at) {
      var enc = new TextEncoder();
      var dosTime = ((at.getHours() << 11) | (at.getMinutes() << 5) | (at.getSeconds() >> 1)) & 0xFFFF;
      var dosDate = (((at.getFullYear() - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate()) & 0xFFFF;
      var parts = [];
      var centrals = [];
      var offset = 0;
      entries.forEach(function (entry) {
        var nameBytes = enc.encode(entry.name);
        var size = entry.bytes.length;
        var crc = crc32(entry.bytes);

        var local = new Uint8Array(30 + nameBytes.length);
        var lv = new DataView(local.buffer);
        lv.setUint32(0, 0x04034b50, true);
        lv.setUint16(4, 20, true);
        lv.setUint16(6, 0x0800, true);
        lv.setUint16(8, 0, true);
        lv.setUint16(10, dosTime, true);
        lv.setUint16(12, dosDate, true);
        lv.setUint32(14, crc, true);
        lv.setUint32(18, size, true);
        lv.setUint32(22, size, true);
        lv.setUint16(26, nameBytes.length, true);
        local.set(nameBytes, 30);
        parts.push(local, entry.bytes);

        var central = new Uint8Array(46 + nameBytes.length);
        var cv = new DataView(central.buffer);
        cv.setUint32(0, 0x02014b50, true);
        cv.setUint16(4, 20, true);
        cv.setUint16(6, 20, true);
        cv.setUint16(8, 0x0800, true);
        cv.setUint16(10, 0, true);
        cv.setUint16(12, dosTime, true);
        cv.setUint16(14, dosDate, true);
        cv.setUint32(16, crc, true);
        cv.setUint32(20, size, true);
        cv.setUint32(24, size, true);
        cv.setUint16(28, nameBytes.length, true);
        cv.setUint32(42, offset, true);
        central.set(nameBytes, 46);
        centrals.push(central);
        offset += local.length + size;
      });

      var centralSize = centrals.reduce(function (sum, c) { return sum + c.length; }, 0);
      var end = new Uint8Array(22);
      var ev = new DataView(end.buffer);
      ev.setUint32(0, 0x06054b50, true);
      ev.setUint16(8, entries.length, true);
      ev.setUint16(10, entries.length, true);
      ev.setUint32(12, centralSize, true);
      ev.setUint32(16, offset, true);
      return new Blob(parts.concat(centrals, [end]), { type: "application/zip" });
    }

    /** 파일명에 쓸 수 없는 글자를 걷어낸다(윈도 기준이 가장 좁다). 한글은 그대로 둔다. */
    var BAD_NAME_CHARS = '/\\\\:*?"<>|';
    function safeName(value) {
      var out = "";
      var text = String(value == null ? "" : value);
      for (var i = 0; i < text.length; i += 1) {
        var ch = text.charAt(i);
        if (BAD_NAME_CHARS.indexOf(ch) < 0 && ch.charCodeAt(0) >= 32) out += ch;
      }
      return out.replace(/\\s+/g, "-").replace(/-{2,}/g, "-").replace(/^[.-]+/, "").replace(/[.-]+$/, "");
    }

    /**
     * ZIP 파일명 = 날짜 + 짧은 영어 키워드(slug 앞 네 단어, 40자 이내).
     * 2026-12-13: 제미나이 제목(80자 안팎, 따옴표·물결·쉼표 섞임)을 그대로 넣었더니 크롬이 같은
     * ZIP을 받아 놓고 버렸다 - 같은 바이트를 영어 이름으로 주면 저장됐다(실측). 그래서 제목을 빼고
     * 영어 slug만 쓴다. 안에 든 이미지 파일명(번호-설명)은 보관함과 같아야 하므로 그대로 둔다.
     */
    function zipFileNameFor(topic) {
      var words = String(topic.slug || "").toLowerCase().split("-").filter(function (w) {
        return w && /^[a-z0-9]+$/.test(w);
      });
      var stem = "";
      for (var i = 0; i < words.length && i < 4; i += 1) {
        var next = stem ? stem + "-" + words[i] : words[i];
        if (next.length > 40) break;
        stem = next;
      }
      return topic.date + "-" + (stem || "images") + ".zip";
    }

    function extOf(url) {
      var match = String(url == null ? "" : url).split("?")[0].match(/\\.([a-zA-Z0-9]{2,4})$/);
      return match ? "." + match[1].toLowerCase() : ".jpg";
    }

    /**
     * 그 원고의 이미지를 전부 ZIP 하나로. 낱장 저장(downloadImages)과 **같은 파일명**을 쓴다 -
     * 보관함·sync:images와 같은 이름이라 받은 순서 그대로 편집기에 올리면 된다.
     *
     * 빠지는 장이 있어도 묶음을 포기하지 않고 **몇 장이 왜 빠졌는지 말한다**. 404·CORS로 한 장
     * 못 받았는데 조용히 넘어가면 편집기에서야 비는 걸 알게 된다. 한 장도 못 받으면 ZIP을 아예
     * 만들지 않고 낱장 버튼으로 안내한다(낱장은 fetch가 막혀도 \`?download=\` 링크로 한 번 더 간다).
     */
    function downloadImagesZip(topic, btn) {
      var shots = (topic.images || []).filter(function (s) { return s.url; });
      if (shots.length === 0) { toast("내려받을 이미지가 없습니다"); return; }

      var label = btn.textContent;
      btn.disabled = true;

      var used = {};
      var entries = [];
      var failed = [];
      var chain = Promise.resolve();

      shots.forEach(function (s, i) {
        chain = chain.then(function () {
          btn.textContent = "🗂 묶는 중 " + (i + 1) + "/" + shots.length;
          var name = uniqueName(used, s.fileName || (i + 1 < 10 ? "0" : "") + (i + 1) + extOf(s.url));
          return fetch(s.url).then(function (res) {
            if (!res.ok) throw new Error(String(res.status));
            return res.arrayBuffer();
          }).then(function (buf) {
            entries.push({ name: name, bytes: new Uint8Array(buf) });
          }).catch(function (error) {
            failed.push(name);
            try { console.warn("ZIP 제외: " + name + " - " + (error && error.message ? error.message : error)); } catch (e) {}
          });
        });
      });

      chain.then(function () {
        btn.disabled = false;
        btn.textContent = label;
        if (entries.length === 0) {
          toast("이미지를 한 장도 받지 못했습니다 - ⬇️ 이미지 낱장으로 받아 보세요");
          return;
        }
        saveBlob(buildZip(entries, new Date()), zipFileNameFor(topic));
        toast(failed.length === 0
          ? "이미지 " + entries.length + "장을 ZIP으로 받았습니다"
          : "ZIP " + entries.length + "장 · " + failed.length + "장 빠짐(" + failed.join(", ") + ")");
      });
    }

    function findTopic(jobId) {
      for (var i = 0; i < DATA.length; i++) if (DATA[i].jobId === jobId) return DATA[i];
      return null;
    }

    /**
     * 그 자리에 대한 수집 기록. 파이프라인이 "[자리 N] …" 꼴로 남긴다.
     * 왜 보여주는가: 전까지 이 문장들은 러너 로그에만 있어 **왜 비었는지 아무도 몰랐다**.
     */
    function notesFor(topic, n) {
      var prefix = "[자리 " + n + "]";
      return (topic.imageNotes || []).filter(function (line) { return line.indexOf(prefix) === 0; })
        .map(function (line) { return line.slice(prefix.length).trim(); });
    }

    /** 자리에 매이지 않은 기록(원고 전체). 검색 엔진 장애·공식 스틸 수집 같은 것들이다. */
    function generalNotes(topic) {
      return (topic.imageNotes || []).filter(function (line) { return line.indexOf("[자리 ") !== 0; });
    }

    /** 본문 마커 index(1부터)에 해당하는 이미지들. A/B 비교면 provider별로 2장이 나온다. */
    function imagesFor(topic, n) {
      return (topic.images || []).filter(function (img) { return img.index === n; });
    }
    function imageBlocks(topic) {
      return topic.blocks.filter(function (b) { return b.type === "image"; });
    }
    /** 대표 이미지(가장 앞선 성공 이미지). 없으면 null. */
    function heroImage(topic) {
      var made = (topic.images || []).filter(function (img) { return img.url; });
      return made.length > 0 ? made[0] : null;
    }

    function editStorageKey(jobId) { return "manuscript-edit:" + jobId; }
    function loadEdits(jobId) {
      try { var raw = localStorage.getItem(editStorageKey(jobId)); return raw ? JSON.parse(raw) : null; }
      catch (e) { return null; }
    }
    function saveEdits(jobId, texts) {
      try { localStorage.setItem(editStorageKey(jobId), JSON.stringify(texts)); } catch (e) {}
    }
    function clearEdits(jobId) {
      try { localStorage.removeItem(editStorageKey(jobId)); } catch (e) {}
    }

    /** 태그를 본문 맨 끝에 붙는 해시태그 한 줄로 만든다("#태그1 #태그2 ..."). */
    function hashtagLine(tags) {
      return tags.map(function (t) { return "#" + t; }).join(" ");
    }

    /** 원고 안의 이미지 프롬프트를 전부 모아 한 번에 복사할 수 있는 텍스트로. 번호는 캡션 표와 맞춘다. */
    function promptPack(topic) {
      var parts = [];
      imageBlocks(topic).forEach(function (block, i) {
        var head = "[이미지 " + (i + 1) + "] " + block.description;
        var body = block.prompt ? block.prompt : "(프롬프트 미상 - 원본 원고를 확인하세요)";
        parts.push(head + "\\n" + body);
      });
      return parts.join("\\n\\n---\\n\\n");
    }

    function metaRow(label, value) {
      return '<div class="k">' + esc(label) + '</div>'
        + '<div class="v">' + esc(value) + '</div>'
        + '<button class="mini" data-copy="' + esc(value) + '">복사</button>';
    }

    function findEditable(i, field) {
      var sel = '.editable[data-block-index="' + i + '"]';
      sel += field ? '[data-field="' + field + '"]' : ':not([data-field])';
      return document.querySelector(sel);
    }

    function isListLine(line) { return /^\\s*[-*]\\s+/.test(line); }
    function stripListMarker(line) { return line.replace(/^\\s*[-*]\\s+/, ""); }

    // 굵게/이탤릭/링크 표기를 실제 태그로 - renderPublishBlocks.ts와 같은 규칙.
    // URL 안의 짝 맞는 괄호는 URL의 일부다(위키백과 "..._(2026년_영화)"). 짝 없는 ")"가 링크의 끝이다
    // - 발행 변환기와 같은 패턴이어야 한다(2026-10-03, 거기서 404 링크로 실측된 버그).
    // 이 블록은 템플릿 문자열 안이라 역따옴표를 쓸 수 없다.
    function inlineHtml(text) {
      return esc(text)
        .replace(/\\*\\*(.+?)\\*\\*/g, "<b>$1</b>")
        .replace(/\\*(.+?)\\*/g, "<i>$1</i>")
        .replace(/\\[([^\\]]+)\\]\\((https?:\\/\\/(?:[^\\s()]|\\([^\\s()]*\\))+)\\)/g, '<a href="$2">$1</a>');
    }

    var BODY_PX = 15, HEADING_PX = 19, SPACER = "<p>&nbsp;</p>";

    function linesToHtml(lines) {
      if (lines.length > 0 && lines.every(isListLine)) {
        return '<ul style="font-size:' + BODY_PX + 'px">' + lines.map(function (l) { return "<li>" + inlineHtml(stripListMarker(l)) + "</li>"; }).join("") + "</ul>";
      }
      return '<p style="font-size:' + BODY_PX + 'px">' + lines.map(inlineHtml).join("<br>") + "</p>";
    }

    /**
     * 블록 하나(수정 중이면 편집된 값)를 rich HTML로. **서버의 renderPublishBlocks.ts와 같은 서식**이다
     * (본문 15px / 소제목 19px, 소제목 아래 간격 없음) - 한쪽만 고치면 "화면에서 복사한 것"과
     * "자동 발행된 것"이 달라진다. 블록 사이 빈 줄은 collectRichHtml이 넣는다.
     */
    function blockHtml(block, i) {
      if (block.type === "heading") {
        var hEl = findEditable(i, "h"), bEl = findEditable(i, "b");
        var headingText = (hEl ? hEl.innerText : block.heading).trim();
        var bodyLines = (bEl ? bEl.innerText : block.body || "").split("\\n")
          .map(function (l) { return l.trim(); }).filter(Boolean);
        var head = '<p style="font-size:' + HEADING_PX + 'px"><b>' + inlineHtml(headingText) + "</b></p>";
        if (bodyLines.length === 0) return head;
        // 줄바꿈으로 이어 붙인다 - 발행 변환기 출력과 글자 단위로 같아야 testManuscriptViewerCopy가 통과한다.
        return head + "\\n" + linesToHtml(bodyLines);
      }
      var el = findEditable(i, null);
      var text = (el ? el.innerText : block.content).trim();
      return linesToHtml(text.split("\\n").map(function (l) { return l.trim(); }).filter(Boolean));
    }

    /** 블록 하나를 plain text로. 소제목-문단은 줄바꿈 1개, 블록 사이는 2개(writer.md §6). */
    function blockPlain(block, i) {
      if (block.type === "heading") {
        var hEl = findEditable(i, "h"), bEl = findEditable(i, "b");
        var headingText = (hEl ? hEl.innerText : block.heading).trim();
        var bodyText = (bEl ? bEl.innerText : block.body || "").trim();
        return bodyText ? headingText + "\\n" + bodyText : headingText;
      }
      var el = findEditable(i, null);
      return (el ? el.innerText : block.content).trim();
    }

    /** 본문 복사에 이미지 자리를 [[이미지 N]] 마커로 남긴다(붙여넣은 뒤 그 자리에 이미지를 올리고
     *  마커 줄을 지우는 용도) - 번호는 캡션 표/프롬프트 팩과 같은 순서다. */
    function collectRichHtml(topic) {
      var parts = [], n = 0;
      // 뒤에 붙은 빈 문단 개수를 원하는 만큼 맞춘다(renderPublishBlocks.ts의 setSpacers와 같은 규칙).
      function setSpacers(want) {
        var have = 0;
        for (var k = parts.length - 1; k >= 0 && parts[k] === SPACER; k -= 1) have += 1;
        while (have > want) { parts.pop(); have -= 1; }
        while (have < want) { parts.push(SPACER); have += 1; }
      }
      topic.blocks.forEach(function (block, i) {
        if (block.type === "image") {
          n += 1;
          parts.push('<p style="font-size:' + BODY_PX + 'px">[[이미지 ' + n + "]]</p>");
          setSpacers(1); // 규칙 4 - 이미지 아래 한 줄
          return;
        }
        var html = blockHtml(block, i);
        if (!html) return;
        parts.push(html);
        // 소제목만 있고 본문이 없는 블록은 아래에 빈 줄을 넣지 않는다(규칙 3).
        if (!(block.type === "heading" && !(block.body || "").trim())) setSpacers(1);
      });
      if (topic.tags && topic.tags.length > 0) {
        setSpacers(2); // 규칙 5 - 해시태그 앞 두 줄
        parts.push('<p style="font-size:' + BODY_PX + 'px">' + esc(hashtagLine(topic.tags)) + "</p>");
      } else {
        setSpacers(0);
      }
      return parts.join("\\n");
    }

    function collectPlainText(topic) {
      var parts = [], n = 0;
      topic.blocks.forEach(function (block, i) {
        if (block.type === "image") { n += 1; parts.push("[[이미지 " + n + "]]"); return; }
        var text = blockPlain(block, i);
        if (text) parts.push(text);
      });
      // 규칙 5 - 평문으로 붙여넣을 때도 해시태그 앞은 두 줄이다(블록 사이는 한 줄).
      if (topic.tags && topic.tags.length > 0) parts.push("", hashtagLine(topic.tags));
      return parts.join("\\n\\n");
    }

    /**
     * 판정자가 열어 본 후보(2026-10-02 사용자 요청). 썸네일과 번호가 나온다. 접지 않고 **항상 펼쳐
     * 둔다**(2026-10-03 사용자 결정 - 매번 펼치는 클릭이 번거롭다). 이미지 수정에서 "N번 후보M"으로
     * 고르면 그 주소를 그대로 쓴다. 외부 주소를 그대로 띄우므로 핫링크를 막는 사이트는 안 보일 수
     * 있다 - 그때를 위해 출처 링크를 함께 둔다.
     */
    function candidatesHtml(topic, n) {
      var list = (topic.imageCandidates || {})[String(n)] || [];
      if (list.length === 0) return "";
      var busy = pickBusy(topic, n);
      var items = list.map(function (c) {
        var size = c.width && c.height ? c.width + "×" + c.height : "";
        // 썸네일 클릭 = 이 자리를 그 후보로 교체(2026-10-07). 원본 보기는 아래 별도 링크라 클릭과 섞이지 않는다.
        // 이미 채택된 후보는 누를 수 없다. 교체 요청이 가 있는 동안엔 모두 잠근다(같은 자리에 두 요청이 겹치지 않게).
        var img = '<img src="' + esc(c.url) + '" alt="후보 ' + c.number + '" loading="lazy" referrerpolicy="no-referrer">';
        var thumb = c.picked
          ? img
          : '<button type="button" class="cand-pick" data-slot="' + n + '" data-cand="' + c.number + '"'
            + (busy ? ' disabled' : '') + ' title="클릭하면 ' + n + '번 이미지를 이 후보로 교체합니다">' + img + '</button>';
        return '<div class="cand' + (c.picked ? ' picked' : '') + '">' + thumb
          + '<div class="candlab">후보 ' + c.number + (c.picked ? ' ✅ 채택' : '') + (size ? ' · ' + esc(size) : '')
          + ' · <a href="' + esc(c.url) + '" target="_blank" rel="noopener noreferrer">원본 보기</a>'
          + ' · <a href="' + esc(c.sourcePage) + '" target="_blank" rel="noopener noreferrer">출처</a></div></div>';
      }).join("");
      return '<details class="cands" open><summary>후보 ' + list.length + '장 — 마음에 드는 후보를 클릭하면 이 자리 이미지가 교체됩니다</summary>'
        + '<div class="candgrid">' + items + '</div>' + pickNoteHtml(topic, n, busy) + '</details>';
    }

    /** 자리별 교체 요청 표식(localStorage). 값은 {at, from} - from은 보낼 때 본 채택 이미지 주소. */
    function pickKey(jobId, n) { return "image-pick-sent:" + jobId + ":" + n; }
    function loadPickSent(jobId, n) {
      try { var raw = localStorage.getItem(pickKey(jobId, n)); return raw ? JSON.parse(raw) : null; } catch (e) { return null; }
    }
    function markPickSent(jobId, n, from) {
      try { localStorage.setItem(pickKey(jobId, n), JSON.stringify({ at: new Date().toISOString(), from: from })); } catch (e) {}
    }
    function clearPickSent(jobId, n) { try { localStorage.removeItem(pickKey(jobId, n)); } catch (e) {} }

    /**
     * 그 자리가 교체 처리 중인가. 서버가 끝낸 기록(imagePick.at, 성공이든 실패든)이 보낸 시각 뒤이거나, 채택 이미지 주소가
     * 보낼 때와 달라졌으면(= 재배포로 교체가 보임) 표식을 지운다. 10분이 지나도 안 풀리면 포기하고 푼다.
     */
    function pickBusy(topic, n) {
      var sent = loadPickSent(topic.jobId, n);
      if (!sent) return false;
      var rec = topic.imagePick;
      var shots = imagesFor(topic, n);
      var nowUrl = shots[0] && shots[0].url ? shots[0].url : "";
      var finished = rec && rec.index === n && rec.at >= sent.at;
      if (finished || nowUrl !== sent.from || Date.now() - Date.parse(sent.at) > 600000) { clearPickSent(topic.jobId, n); return false; }
      return true;
    }

    function pickNoteHtml(topic, n, busy) {
      if (busy) return '<div class="cand-note busy">⏳ 교체 중 — 1~2분 뒤 새로고침하세요</div>';
      var rec = topic.imagePick;
      if (!rec || rec.index !== n) return "";
      if (rec.status === "failed") {
        return '<div class="cand-note bad">⚠️ 마지막 교체 실패(후보 ' + rec.candidateNumber + '): ' + esc(rec.error || "알 수 없는 오류")
          + ' — 다른 후보를 고르거나, 후보가 다 마음에 안 들면 텔레그램 🖼 이미지 수정으로 다시 수집하세요.</div>';
      }
      return '<div class="cand-note">✅ 후보 ' + rec.candidateNumber + '번으로 교체됨 · ' + (rec.captionRewritten ? '캡션도 새 사진에 맞춰 다시 썼습니다 — 위 캡션을 한 번 확인하세요.' : '캡션은 그대로입니다 — 위 캡션을 확인하고 필요하면 수정하세요.')
        + (rec.alreadyPublished ? ' <b>이미 발행된 글에는 반영되지 않았습니다.</b>' : '') + '</div>';
    }

    function submitPick(topic, n, candNumber, btn) {
      if (location.protocol === "file:") { toast("온라인 원고 페이지에서만 교체할 수 있습니다"); return; }
      if (pickBusy(topic, n)) { toast(n + "번 이미지 교체가 진행 중입니다 — 1~2분 뒤 새로고침하세요"); return; }
      var shots = imagesFor(topic, n);
      var from = shots[0] && shots[0].url ? shots[0].url : "";
      if (!window.confirm(n + "번 이미지를 후보 " + candNumber + "번으로 교체합니다.\\n캡션도 새 사진에 맞춰 다시 씁니다(작성에 실패하면 옛 캡션이 남으니 교체 후 확인해 주세요).\\n이미 발행된 글에는 반영되지 않습니다. 계속할까요?")) return;
      btn.disabled = true;
      function fail(msg) { btn.disabled = false; toast(msg); }
      fetch("/api/image-pick", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jobId: topic.jobId, index: n, candidateNumber: candNumber, fromUrl: from }),
      }).then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (body) {
          if (res.status === 202) {
            markPickSent(topic.jobId, n, from);
            toast("교체 요청을 보냈습니다 — 1~2분 뒤 새로고침하세요");
            render(topic.jobId);
            return;
          }
          fail((body && body.error) || ("교체 요청 실패(" + res.status + ")"));
        });
      }).catch(function () {
        fail("교체 요청 실패 — 로그인이 만료됐을 수 있습니다. 새로고침 후 다시 누르세요");
      });
    }

    /** 캡션 수정의 localStorage 키(자리 번호별). 본문 수정(블록 인덱스 키)과 같은 객체에 산다. */
    function captionKey(n) { return "cap:" + n; }

    /**
     * 그 자리의 캡션. 이 브라우저에서 고친 값이 있으면 그것, 아니면 **수집된 이미지의 것**(2026-09-24.
     * 검증자가 실제 사진을 보고 다시 쓴 값이라 마커 원문보다 정확하다). 마커 원문은 획득 방식 꼬리
     * (" — 웹 검색")까지 붙어 있어 검토할 때 헷갈린다 - 수집 전이거나 캡션이 없으면 그 꼬리만 떼어 쓴다.
     */
    function captionFor(topic, n, block, edits) {
      if (edits && edits[captionKey(n)] != null) return edits[captionKey(n)];
      var shots = imagesFor(topic, n);
      return (shots[0] && shots[0].description)
        // 템플릿 문자열 안이라 역슬래시를 두 번 쓴다. 한 번만 쓰면 \\s가 s로 바뀌어 꼬리가 하나도 안
        // 떨어졌다(2026-10-03 발견 - 빈 자리 캡션에 "— AI 생성"이 그대로 보이던 원인).
        || String(block.description || "").replace(/\\s*—\\s*(웹 검색|AI 생성|표 생성|인포그래픽 생성|페이지 캡처)\\s*$/, "").trim()
        || "캡션 없음";
    }

    /** 캡션 줄 - 번호 라벨 + 캡션 + 자리별 수정 버튼(2026-10-03 사용자 요청). */
    function figcaptionHtml(n, caption) {
      return '<figcaption>' + '<span class="cutlab">' + n + '</span>'
        + '<span class="cap" data-cap="' + n + '">' + esc(caption) + '</span>'
        + '<button type="button" class="mini cap-edit" data-cap="' + n + '">수정</button></figcaption>';
    }

    /** 이미지 한 장(또는 A/B 두 장)을 figure로. url이 없으면 사유와 프롬프트를 대신 보여준다. */
    function figureHtml(topic, n, block, edits) {
      var html = figureCore(topic, n, block, edits);
      var at = html.lastIndexOf("</figure>");
      return at < 0 ? html : html.slice(0, at) + candidatesHtml(topic, n) + html.slice(at);
    }

    function figureCore(topic, n, block, edits) {
      var shots = imagesFor(topic, n);
      var caption = captionFor(topic, n, block, edits);
      var figcaption = figcaptionHtml(n, caption);

      if (shots.length === 0) {
        var why = notesFor(topic, n);
        var body = why.length > 0
          ? '<div class="missing">비어 있는 이유 — ' + esc(why.join(" / ")) + '</div>'
          : '<div class="missing">이미지 미생성 — 아래 프롬프트로 직접 만들어 이 자리에 넣으세요.</div>';
        if (block.prompt) body += '<div class="prompt-inline">' + esc(block.prompt) + '</div>';
        return '<figure class="cut">' + body + figcaption + '</figure>';
      }

      var usable = shots.filter(function (s) { return s.url; });
      if (usable.length === 0) {
        var why = shots[0].error ? esc(shots[0].error) : "생성 실패";
        return '<figure class="cut"><div class="missing">이미지 생성 실패 — ' + why + '</div>' + figcaption + '</figure>';
      }

      var inner;
      // 독자용 이미지 설명(scenepick의 meta.images[].caption, 2026-11-21) - 그림 아래 한 줄. 다른 트랙 이미지에는 없다.
      var capNote = usable[0].caption ? '<div class="cap-note">' + esc(usable[0].caption) + '</div>' : '';
      if (usable.length === 1) {
        inner = '<img src="' + esc(usable[0].url) + '" alt="' + esc(caption) + '" loading="lazy">';
      } else {
        // A/B 비교: provider별로 나란히. 어느 쪽이 나은지 보고 고르는 게 이 화면의 목적이다.
        inner = '<div class="cutpair">' + usable.map(function (s) {
          return '<div class="one"><div class="who">' + esc(s.provider || "?") + '</div>'
            + '<img src="' + esc(s.url) + '" alt="' + esc(caption) + '" loading="lazy"></div>';
        }).join("") + '</div>';
      }
      return '<figure class="cut">' + inner + capNote + figcaption + '</figure>';
    }

    // ---- 수정본 반영(2026-10-03) ----
    // 뷰어 수정은 localStorage에 남고, "📤 수정본 반영"을 누르면 바뀐 항목만 서버(/api/manuscript-edit)로
    // 보낸다. 서버는 from(고치기 전 값)을 지금 원고와 대조한 뒤 발행 원고(DB)를 고치고 페이지를 다시
    // 배포한다(GitHub Actions, 1~2분). 다시 배포된 페이지에서는 원본이 곧 수정본이라 아래 prune이
    // 수정 기록을 저절로 비운다.

    /** 서버(applyViewerEdits.ts normalizeEditText)와 같은 비교 기준. */
    function normalizeText(v) {
      return String(v == null ? "" : v).replace(/\\r\\n?/g, "\\n").replace(/\\u00a0/g, " ").replace(/[ \\t]+\\n/g, "\\n").trim();
    }

    /** 키가 가리키는 지금 원고의 값(수정 전). 모르는 키면 null. */
    function originalFor(topic, key) {
      if (key === "title") return topic.title || topic.keyword;
      if (key.indexOf("cap:") === 0) {
        var n = Number(key.slice(4));
        var imgBlock = imageBlocks(topic)[n - 1];
        return imgBlock ? captionFor(topic, n, imgBlock, null) : null;
      }
      var parts = key.split(":");
      var block = topic.blocks[Number(parts[0])];
      if (!block) return null;
      if (block.type === "heading") return parts[1] === "h" ? block.heading : parts[1] === "b" ? block.body : null;
      if (block.type === "text") return parts[1] ? null : block.content;
      return null;
    }

    /** 원본과 다른 항목만 { 키: { from, to } }로. */
    function pendingEdits(topic, edits) {
      var out = {};
      Object.keys(edits || {}).forEach(function (key) {
        var from = originalFor(topic, key);
        if (from == null) return;
        if (normalizeText(from) === normalizeText(edits[key])) return;
        out[key] = { from: from, to: edits[key] };
      });
      return out;
    }

    /** 원본과 같아진 항목을 지운다(반영돼 다시 배포됐거나, 고쳤다가 되돌린 경우). 남은 수정을 돌려준다. */
    function pruneEdits(topic) {
      var edits = loadEdits(topic.jobId);
      if (!edits) return null;
      var kept = {};
      Object.keys(pendingEdits(topic, edits)).forEach(function (key) { kept[key] = edits[key]; });
      if (Object.keys(kept).length === 0) { clearEdits(topic.jobId); clearSent(topic.jobId); return null; }
      saveEdits(topic.jobId, kept);
      return kept;
    }

    function sentKey(jobId) { return "manuscript-edit-sent:" + jobId; }
    function loadSent(jobId) { try { return localStorage.getItem(sentKey(jobId)); } catch (e) { return null; } }
    function markSent(jobId) { try { localStorage.setItem(sentKey(jobId), new Date().toISOString()); } catch (e) {} }
    function clearSent(jobId) { try { localStorage.removeItem(sentKey(jobId)); } catch (e) {} }

    function kstTime(iso) {
      try {
        return new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso));
      } catch (e) { return iso; }
    }

    /** 키를 사람이 읽는 이름으로("3:h" -> "3번 블록 소제목"). */
    function editLabel(key) {
      if (key === "title") return "제목";
      if (key.indexOf("cap:") === 0) return "이미지 " + key.slice(4) + " 캡션";
      var parts = key.split(":");
      var n = Number(parts[0]) + 1;
      return parts[1] === "h" ? n + "번째 블록 소제목" : parts[1] === "b" ? n + "번째 블록 본문" : n + "번째 문단";
    }

    /** 마지막 반영 결과(서버가 manifest에 남긴 viewerEdit). 건너뛴 항목과 사유를 함께 보여준다. */
    function viewerEditHtml(topic) {
      var rec = topic.viewerEdit;
      if (!rec || !rec.appliedAt) return "";
      var h = '<div class="edit-result"><b>💾 뷰어 수정 저장</b> ' + esc(kstTime(rec.appliedAt))
        + ' · ' + (rec.applied || []).length + '곳 저장';
      var skipped = rec.skipped || [];
      if (skipped.length > 0) {
        h += ' · <span class="bad">' + skipped.length + '곳 건너뜀</span><ul>'
          + skipped.map(function (s) { return '<li>' + esc(editLabel(s.key)) + ' — ' + esc(s.reason) + '</li>'; }).join("")
          + '</ul>';
      }
      return h + '</div>';
    }

    function submitEdits(topic, btn) {
      var pending = pendingEdits(topic, loadEdits(topic.jobId));
      var count = Object.keys(pending).length;
      if (count === 0) { toast("저장할 수정이 없습니다"); return; }
      if (location.protocol === "file:") { toast("온라인 원고 페이지에서만 저장할 수 있습니다"); return; }
      if (!window.confirm("고친 " + count + "곳을 저장합니다.\\n발행되지 않습니다 — 발행은 텔레그램 버튼으로만 됩니다.\\n(저장본이 화면에 보이기까지 1~2분) 계속할까요?")) return;
      var label = btn.textContent;
      btn.disabled = true;
      btn.textContent = "💾 보내는 중…";
      function fail(msg) { btn.disabled = false; btn.textContent = label; toast(msg); }
      fetch("/api/manuscript-edit", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jobId: topic.jobId, edits: pending }),
      }).then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (body) {
          if (res.status === 202) {
            markSent(topic.jobId);
            toast("저장 요청을 보냈습니다 — 발행되지 않습니다. 1~2분 뒤 새로고침하세요");
            render(topic.jobId);
            return;
          }
          fail((body && body.error) || ("저장 실패(" + res.status + ")"));
        });
      }).catch(function () {
        // Access 로그인이 만료되면 로그인 화면으로 돌려보내져(다른 출처) fetch 자체가 실패한다.
        fail("저장 요청 실패 — 로그인이 만료됐을 수 있습니다. 새로고침 후 다시 누르세요");
      });
    }

    // ---- 제미나이 비교 탭(2026-11-19) ----
    // 같은 주제의 Gemini 단독 원고. 읽기 전용 - 이미지·수정·저장·발행이 없다. 탭 선택은 이 브라우저 메모리에만 둔다.
    var viewMode = {};

    function shadowTabsHtml(topic, mode) {
      if (topic.trial) return '<div class="shadow-tabs"><button type="button" class="shadow-tab" data-mode="trial">← 원고 1·2·3 비교로</button></div>';
      if (!topic.gemini) return "";
      return '<div class="shadow-tabs">'
        + '<button type="button" class="shadow-tab' + (mode === "orig" ? " on" : "") + '" data-mode="orig">기존</button>'
        + '<button type="button" class="shadow-tab' + (mode === "gemini" ? " on" : "") + '" data-mode="gemini">제미나이</button>'
        + '</div>';
    }

    function wireShadowTabs(topic) {
      wrap.querySelectorAll(".shadow-tab").forEach(function (btn) {
        btn.addEventListener("click", function () {
          viewMode[topic.jobId] = btn.getAttribute("data-mode");
          render(topic.jobId);
        });
      });
    }

    function geminiPlain(g) {
      var parts = [];
      g.blocks.forEach(function (b) {
        if (b.type === "heading") parts.push(b.text);
        else parts.push(b.lines.join("\\n"));
      });
      return parts.join("\\n\\n");
    }

    function geminiRichHtml(g) {
      var parts = [];
      g.blocks.forEach(function (b) {
        if (b.type === "heading") parts.push('<p style="font-size:' + HEADING_PX + 'px"><b>' + inlineHtml(b.text) + "</b></p>");
        else parts.push(linesToHtml(b.lines));
        parts.push(SPACER);
      });
      parts.pop();
      return parts.join("\\n");
    }

    function geminiBodyHtml(g) {
      return g.blocks.map(function (b) {
        if (b.type === "heading") return '<p class="h">' + inlineHtml(b.text) + '</p>';
        if (b.lines.length > 0 && b.lines.every(isListLine)) {
          return '<ul>' + b.lines.map(function (l) { return "<li>" + inlineHtml(stripListMarker(l)) + "</li>"; }).join("") + '</ul>';
        }
        return '<p>' + b.lines.map(inlineHtml).join("<br>") + '</p>';
      }).join("");
    }

    function geminiSourceLines(g) {
      return g.sources.map(function (s) { return (s.title ? s.title + " - " : "") + s.url; }).join("\\n");
    }

    function renderGemini(topic) {
      var g = topic.gemini;
      document.querySelectorAll(".navbtn").forEach(function (b) {
        b.classList.toggle("active", b.getAttribute("data-job-id") === topic.jobId);
      });
      history.replaceState(null, "", "#" + topic.jobId);

      var h = shadowTabsHtml(topic, "gemini");
      h += '<div class="shadow-note">🤖 <b>제미나이 단독 버전</b> — 우리 작성 규칙 없이 Gemini(Antigravity)가 조사부터 집필까지 혼자 쓴 글입니다. 기존 원고와 비교용이며 이미지·수정·발행은 없습니다.'
        + (g.model ? ' · 모델 ' + esc(g.model) : '') + (g.finishedAt ? ' · ' + esc(kstTime(g.finishedAt)) : '')
        + (g.totalTokens != null ? ' · ' + g.totalTokens.toLocaleString('en-US') + ' 토큰' : '') + '</div>';
      if (g.error) h += '<div class="shadow-err">⚠️ 이 실행은 끝까지 가지 못했습니다 — ' + esc(g.error) + '</div>';
      if (g.warning) h += '<div class="shadow-note">' + esc(g.warning) + '</div>';

      if (g.title) h += '<div class="doc-title">' + esc(g.title) + '</div>';
      h += '<div class="doc-sub">' + esc(topic.date) + ' · 본문 ' + g.charCount + '자(공백 제외) · <code>' + esc(topic.jobId.slice(0, 8)) + '</code></div>';

      if (g.blocks.length > 0) {
        h += '<div class="toolbar">';
        h += '<button class="btn primary" id="g-body">📋 본문 복사 (서식 유지)</button>';
        h += '<button class="btn" id="g-body-plain">📋 본문 복사 (서식 없음)</button>';
        if (g.title) h += '<button class="btn" id="g-title">📋 제목 복사</button>';
        h += '</div>';
        h += '<div class="shadow-body" id="g-preview">' + geminiBodyHtml(g) + '</div>';
      }

      h += '<h2 class="sec">출처 ' + g.sources.length + '건</h2>';
      if (g.sources.length > 0) {
        h += '<div class="toolbar"><button class="btn" id="g-src">📋 출처 복사</button></div><div class="shadow-src">'
          + g.sources.map(function (s) {
              return '<div>' + (s.title ? esc(s.title) + ' — ' : '') + '<a href="' + esc(s.url) + '" target="_blank" rel="noopener">' + esc(s.url) + '</a></div>';
            }).join("") + '</div>';
      } else {
        h += '<div class="empty">출처가 기록되지 않았습니다.</div>';
      }

      if (g.researchNotes) {
        h += '<h2 class="sec">조사 노트</h2><div class="toolbar"><button class="btn" id="g-notes">📋 조사 노트 복사</button></div>'
          + '<details><summary>펼치기</summary><div class="shadow-notes">' + esc(g.researchNotes) + '</div></details>';
      }

      wrap.innerHTML = h;
      wireShadowTabs(topic);
      var on = function (id, fn) { var el = document.getElementById(id); if (el) el.addEventListener("click", fn); };
      on("g-body", function () { copyRich(geminiRichHtml(g), geminiPlain(g)); });
      on("g-body-plain", function () { copyText(geminiPlain(g)); });
      on("g-title", function () { copyText(g.title); });
      on("g-src", function () { copyText(geminiSourceLines(g)); });
      on("g-notes", function () { copyText(g.researchNotes); });
      document.getElementById("main").scrollTop = 0;
      window.scrollTo(0, 0);
    }


    // ---- writer 2단계 시험(2026-12): 원고 1·2·3 블라인드 탭 + 선택 기록 ----
    // 선택을 기록하기 전에는 어느 원고가 무엇인지 화면에도 페이지 데이터에도 없다. 기록(= /api/trial-pick -> GitHub Actions) 뒤
    // 다시 그려진 페이지에서 라벨과 검수 수정 목록이 공개된다. 읽기 전용이다 - 이 화면에서는 발행·수정·이미지가 없다.
    var trialPane = {};
    var trialRaw = {};
    var VIA_LABEL = { as_is: "그대로 발행", minor: "조금 손봄", major: "많이 손봄", unusable: "못 씀" };
    var VERDICT_LABEL = { wrong: "틀림", unsupported: "근거 없음" };
    var APPLIED_LABEL = { fixed: "고침", deleted: "지움", none: "그대로 둠", not_found: "문장 못 찾음" };

    function trialRecordedKey(jobId) { return "trialPickSent:" + jobId; }
    function trialSent(jobId) { try { return localStorage.getItem(trialRecordedKey(jobId)); } catch (e) { return null; } }

    function trialTabsHtml(topic, cur) {
      var t = topic.trial;
      var h = '<div class="shadow-tabs">';
      t.panes.forEach(function (p) {
        h += '<button type="button" class="shadow-tab' + (p.n === cur ? " on" : "") + '" data-pane="' + p.n + '">원고 ' + p.n + (t.revealed && p.label ? "" : "") + '</button>';
      });
      if (t.revealed) h += '<button type="button" class="shadow-tab" data-pane="orig">운영 원고 화면</button>';
      return h + '</div>';
    }

    function trialReviewHtml(p) {
      if (!p.stats) return p.warnings && p.warnings.length ? '<div class="trial-rev warn">' + p.warnings.map(esc).join("<br>") + '</div>' : "";
      var s = p.stats;
      var h = '<div class="trial-rev"><b>사실 검수</b> · 실행 ' + s.durationSec + '초 · 틀림 ' + s.wrong + '건(고침 ' + s.fixed + ') · 근거 없음 ' + s.unsupported
        + '건(지움 ' + s.deleted + ') · 단서 문구 ' + s.hedgeBefore + ' → ' + s.hedgeAfter + ' · 변경률 ' + s.changeRatePct + '%';
      if (s.reviewError) h += '<br><span class="warn">검수 실패: ' + esc(s.reviewError) + '</span>';
      if (p.warnings && p.warnings.length) h += '<br><span class="warn">' + p.warnings.map(esc).join("<br>") + '</span>';
      if (p.claims && p.claims.length) {
        h += '<table><tr><th>판정</th><th>주장</th><th>처리</th></tr>' + p.claims.map(function (c) {
          return '<tr><td>' + esc(VERDICT_LABEL[c.verdict] || c.verdict) + '</td><td>' + esc(c.claim)
            + (c.original ? '<br><small>원문: ' + esc(c.original) + '</small>' : '')
            + (c.replacement ? '<br><small>수정: ' + esc(c.replacement) + '</small>' : '')
            + '</td><td>' + esc(APPLIED_LABEL[c.applied] || c.applied) + '</td></tr>';
        }).join("") + '</table>';
      }
      return h + '</div>';
    }

    function trialPickFormHtml(topic) {
      var t = topic.trial;
      if (t.revealed) {
        var pk = t.pick;
        var h = '<div class="trial-pick"><h3>선택 기록</h3><div class="row">발행할 원고: <b>원고 ' + pk.n + '</b></div>';
        Object.keys(pk.viability).sort().forEach(function (n) { h += '<div class="row">원고 ' + esc(n) + ' — ' + esc(VIA_LABEL[pk.viability[n]] || pk.viability[n]) + '</div>'; });
        if (pk.note) h += '<div class="row">메모: ' + esc(pk.note) + '</div>';
        return h + '<div class="row"><small>' + esc(kstTime(pk.pickedAt)) + ' 기록</small></div></div>';
      }
      var sent = trialSent(topic.jobId);
      if (sent) return '<div class="trial-pick"><h3>선택 기록</h3><div class="row">기록 요청을 보냈습니다(' + esc(kstTime(sent)) + '). 1~2분 뒤 새로고침하면 라벨과 검수 내용이 공개됩니다.</div></div>';
      var h2 = '<div class="trial-pick"><h3>이 중 무엇을 발행하시겠습니까?</h3><div class="row">';
      t.panes.forEach(function (p) {
        if (p.available) h2 += '<label><input type="radio" name="tp-pick" value="' + p.n + '"> 원고 ' + p.n + '</label>';
      });
      h2 += '</div>';
      t.panes.forEach(function (p) {
        if (!p.available) return;
        h2 += '<div class="row">원고 ' + p.n + ' 발행 가능성: <select data-via="' + p.n + '"><option value="">선택</option>'
          + '<option value="as_is">그대로</option><option value="minor">조금 손봄</option><option value="major">많이 손봄</option><option value="unusable">못 씀</option></select></div>';
      });
      h2 += '<div class="row"><textarea id="tp-note" maxlength="500" placeholder="한 줄 메모(선택)"></textarea></div>'
        + '<div class="toolbar"><button class="btn primary" id="tp-submit">선택 기록</button></div></div>';
      return h2;
    }

    function submitTrialPick(topic, btn) {
      var t = topic.trial;
      var radio = wrap.querySelector('input[name="tp-pick"]:checked');
      if (!radio) { toast("발행할 원고를 고르세요"); return; }
      var via = {};
      var missing = false;
      t.panes.forEach(function (p) {
        if (!p.available) return;
        var el = wrap.querySelector('select[data-via="' + p.n + '"]');
        if (!el || !el.value) missing = true; else via[String(p.n)] = el.value;
      });
      if (missing) { toast("원고별 발행 가능성을 모두 고르세요"); return; }
      if (location.protocol === "file:") { toast("온라인 원고 페이지에서만 기록할 수 있습니다"); return; }
      var noteEl = document.getElementById("tp-note");
      var label = btn.textContent;
      btn.disabled = true;
      btn.textContent = "보내는 중…";
      function fail(msg) { btn.disabled = false; btn.textContent = label; toast(msg); }
      fetch("/api/trial-pick", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jobId: topic.jobId, picked: Number(radio.value), viability: via, note: noteEl ? noteEl.value : "" }),
      }).then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (body) {
          if (res.status === 202) {
            try { localStorage.setItem(trialRecordedKey(topic.jobId), new Date().toISOString()); } catch (e) {}
            toast("선택 기록 요청을 보냈습니다 — 1~2분 뒤 새로고침하세요");
            render(topic.jobId);
            return;
          }
          fail((body && body.error) || ("기록 실패(" + res.status + ")"));
        });
      }).catch(function () { fail("기록 요청 실패 — 로그인이 만료됐을 수 있습니다. 새로고침 후 다시 누르세요"); });
    }

    function renderTrial(topic) {
      var t = topic.trial;
      var cur = trialPane[topic.jobId] || 1;
      var pane = t.panes[cur - 1];
      document.querySelectorAll(".navbtn").forEach(function (b) {
        b.classList.toggle("active", b.getAttribute("data-job-id") === topic.jobId);
      });
      history.replaceState(null, "", "#" + topic.jobId);

      var showRaw = Boolean(trialRaw[topic.jobId + ":" + cur]);
      var blocks = showRaw && pane.rawBlocks ? pane.rawBlocks : pane.blocks;
      var g = { blocks: blocks, title: pane.title };

      var h = trialTabsHtml(topic, cur);
      h += '<div class="shadow-note">🧪 <b>writer 비교 시험</b> — 같은 주제의 원고 세 편입니다. ' + (t.revealed ? '선택이 기록돼 라벨을 공개합니다.' : '어느 원고가 무엇인지는 선택을 기록한 뒤 공개됩니다.') + ' 읽기 전용입니다(발행·수정·이미지 없음).</div>';
      if (t.revealed && pane.label) h += '<div class="cat-badge">' + esc(pane.label) + (t.pick && t.pick.n === cur ? '<span class="trial-badge">선택함</span>' : '') + '</div>';
      if (!pane.available) {
        h += '<div class="shadow-err">⚠️ 이 원고는 만들어지지 않았습니다 — ' + esc(pane.error || "") + '</div>';
      } else {
        if (pane.title) h += '<div class="doc-title">' + esc(pane.title) + '</div>';
        h += '<div class="doc-sub">' + esc(topic.date) + ' · 본문 ' + pane.charCount + '자(공백 제외) · <code>' + esc(topic.jobId.slice(0, 8)) + '</code></div>';
        h += '<div class="toolbar"><button class="btn primary" id="t-body">📋 본문 복사 (서식 유지)</button>'
          + '<button class="btn" id="t-body-plain">📋 본문 복사 (서식 없음)</button>'
          + (pane.title ? '<button class="btn" id="t-title">📋 제목 복사</button>' : '')
          + (t.revealed && pane.rawBlocks ? '<button class="btn" id="t-raw">' + (showRaw ? '검수 뒤 원고 보기' : '검수 전 원고 보기') + '</button>' : '')
          + '</div>';
        h += '<div class="shadow-body" id="t-preview">' + geminiBodyHtml(g) + '</div>';
        if (t.revealed) h += trialReviewHtml(pane);
      }
      h += trialPickFormHtml(topic);

      wrap.innerHTML = h;
      wrap.querySelectorAll(".shadow-tab").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var v = btn.getAttribute("data-pane");
          if (v === "orig") { viewMode[topic.jobId] = "trial-orig"; render(topic.jobId); return; }
          trialPane[topic.jobId] = Number(v);
          render(topic.jobId);
        });
      });
      var on = function (id, fn) { var el = document.getElementById(id); if (el) el.addEventListener("click", fn); };
      on("t-body", function () { copyRich(geminiRichHtml(g), geminiPlain(g)); });
      on("t-body-plain", function () { copyText(geminiPlain(g)); });
      on("t-title", function () { copyText(pane.title); });
      on("t-raw", function () { trialRaw[topic.jobId + ":" + cur] = !showRaw; render(topic.jobId); });
      on("tp-submit", function () { submitTrialPick(topic, document.getElementById("tp-submit")); });
      document.getElementById("main").scrollTop = 0;
      window.scrollTo(0, 0);
    }

${publishButton ? publishScript(publishButton) : ""}
    function render(jobId) {
      var topic = findTopic(jobId);
      if (!topic) return;
      if (topic.trial && viewMode[jobId] !== "trial-orig") { renderTrial(topic); return; }
      if (topic.gemini && viewMode[jobId] === "gemini") { renderGemini(topic); return; }

      document.querySelectorAll(".navbtn").forEach(function (b) {
        b.classList.toggle("active", b.getAttribute("data-job-id") === jobId);
      });
      history.replaceState(null, "", "#" + jobId);

      var edits = pruneEdits(topic);
      var pendingCount = edits ? Object.keys(pendingEdits(topic, edits)).length : 0;
      var sentAt = loadSent(jobId);
      // 서버 반영 기록이 보낸 시각보다 뒤면 그 요청은 끝났다.
      if (sentAt && topic.viewerEdit && topic.viewerEdit.appliedAt >= sentAt) { clearSent(jobId); sentAt = null; }
      var blocks = imageBlocks(topic);
      var madeCount = (topic.images || []).filter(function (i) { return i.url; }).length;

      var sub = [esc(topic.date), esc(topic.categoryLabel), "본문 " + topic.charCount + "자(공백 제외)"];
      sub.push(blocks.length > 0
        ? "이미지 " + blocks.length + "자리 · 생성 " + madeCount + "장"
        : '<span class="bad">이미지 자리 없음</span>');
      if (topic.writerLabel) sub.push(esc(topic.writerLabel));
      sub.push("<code>" + esc(topic.jobId.slice(0, 8)) + "</code>");

      var h = shadowTabsHtml(topic, "orig");
      h += '<div class="cat-badge">' + esc(topic.categoryLabel) + '</div>';
      if (topic.sourceTag === "instagram") {
        h += '<a class="src-badge" href="' + esc(topic.sourceUrl || "#") + '" target="_blank" rel="noopener">'
          + '📷 인스타 소스</a>';
      }
      // 제목은 편집 키 "title"을 쓴다(2026-10-07). 수정 모드(✏️)에서 글자를 직접 고친다 - 한 줄이라 Enter는 막는다.
      var shownTitle = edits && edits.title != null ? edits.title : (topic.title || topic.keyword);
      h += '<div class="title-row"><div class="doc-title editable' + (topic.sourceTag === "instagram" ? " ig" : "") + '" data-title="1">'
        + esc(shownTitle) + '</div><button type="button" class="mini title-edit">수정</button></div>';
      h += '<div class="title-note' + (edits && edits.title != null ? ' on' : '') + '">제목 변경은 저장 후 발행하는 글부터 적용됩니다 — 이미 발행된 글의 제목은 바뀌지 않습니다.</div>';
      h += '<div class="doc-sub">' + sub.join(" · ") + '</div>';
      h += viewerEditHtml(topic);

      // 초안 자동 저장 안내와 "채울 항목" 표는 2026-10-03에 뺐다(사용자 요청). 이 주석은 페이지에 실리므로 옛 문구를 그대로 적지 않는다.
      // 초안 저장은 2026-09-19부터 하지 않고 발행은 텔레그램 버튼이라 안내가 옛 흐름이었다. 빈 자리의
      // 사유·검색어는 본문의 그 자리(figureCore)에 이미 뜬다. 퍼머링크·검색 설명은 아래 메타 표에 있다.
      var hero = heroImage(topic);
      if (hero) {
        h += '<div class="thumbrow">';
        h += '<img src="' + esc(hero.url) + '" alt="' + esc(hero.description) + '">';
        h += '<div class="tx"><b>대표 이미지</b><br>' + esc(hero.description)
           + '<br><span style="color:var(--pen)">' + esc(hero.provider || "") + '</span> · '
           + esc(hero.fileName) + '</div>';
        h += '</div>';
      }

      h += '<div class="meta-grid">';
      h += metaRow("제목", shownTitle);
      if (topic.searchDescription) h += metaRow("검색 설명", topic.searchDescription);
      if (topic.slug) h += metaRow("슬러그", topic.slug);
      if (topic.tags && topic.tags.length) h += metaRow("태그", topic.tags.join(", "));
      h += '</div>';
      // 근거 자료(scenepick, 2026-11-21) - 사실 확인용이다. 본문 복사에 섞이지 않게 본문 밖에 접어 둔다.
      if (topic.sources && topic.sources.length > 0) {
        h += '<details class="src-list"><summary>출처 ' + topic.sources.length + '건 (확인용 · 본문 복사에 들어가지 않음)</summary><div class="shadow-src">'
          + topic.sources.map(function (s) {
              return '<div>' + (s.title ? esc(s.title) + ' — ' : '') + '<a href="' + esc(s.url) + '" target="_blank" rel="noopener">' + esc(s.url) + '</a>'
                + (s.publishedAt ? ' <span style="color:var(--muted)">(' + esc(s.publishedAt) + ')</span>' : '') + '</div>';
            }).join("") + '</div></details>';
      }

      h += '<div class="toolbar">';
      h += '<button class="btn primary" id="c-body">📋 본문 복사 (서식 유지)</button>';
      // 서식 없는 복사(2026-10-16 사용자 요청 복원): 폰트·볼드 없이 text/plain만. 문단 구분·줄바꿈·
      // [[이미지 N]] 마커는 collectPlainText가 유지한다(서식 유지 복사의 text/plain과 같은 내용).
      h += '<button class="btn" id="c-body-plain">📋 본문 복사 (서식 없음)</button>';
      // 네이버 복사 버튼과 배리에이션 없음 문구는 2026-10-03에 뺐다 - 배리에이션
      // 단계가 09-30에 폐지돼 새 원고는 전부 "없음"으로만 떴다. 네이버 발행은 텔레그램 버튼이 한다.
      if (blocks.length > 0) h += '<button class="btn" id="c-prompt">🖼 이미지 프롬프트 복사(' + blocks.length + '장)</button>';
      // 이미지 받기 둘(2026-11-06) - 묶음(ZIP)과 낱장. 복붙으로 올리는 경로는 매번 전부 받으므로
      // ZIP을 앞에 두고, 한 장만 바꿀 때 쓰는 낱장 버튼은 라벨만 구분해 그대로 남긴다.
      if (madeCount > 0) {
        h += '<button class="btn" id="dl-zip">🗂 이미지 ZIP(' + madeCount + '장)</button>';
        h += '<button class="btn" id="dl-images">⬇️ 이미지 낱장(' + madeCount + '장)</button>';
      }
      h += '<button class="btn" id="edit-toggle">✏️ 수정</button>';
      // 수정은 localStorage에만 남는다 - 💾 저장을 눌러야 DB 원고에 들어간다. 저장은 저장일 뿐 발행하지 않는다(2026-10-07):
      // 발행 진입점은 텔레그램 버튼 하나다. 저장하고 곧바로 발행 버튼을 누르는 경합은 서버가 막는다(viewerEditGuard).
      if (edits) {
        h += '<button class="btn primary" id="submit-edits">💾 수정본 저장(' + pendingCount + '곳)</button>';
        h += '<button class="btn" id="revert">↩️ 원본으로</button>';
        h += '<span class="edited-badge' + (sentAt ? '' : ' unsaved') + '">' + (sentAt
          ? '저장 요청 ' + esc(kstTime(sentAt)) + ' — 1~2분 뒤 새로고침하면 저장본이 보입니다(발행되지 않음)'
          : '⚠️ 저장 안 됨 — 💾 저장해야 발행에 반영됩니다 · 저장 전까지 복사에만 적용') + '</span>';
      }
      h += '<span class="pub-hint">' + esc(PUBLISH_HINT) + '</span>';
      h += '</div>';

${publishButton ? publishBarScript(publishButton) : ""}
      if (blocks.length > 0) {
        h += '<h2 class="sec">캡션 ' + blocks.length + '줄</h2><table><tbody>';
        blocks.forEach(function (block, i) {
          var n = i + 1;
          var shots = imagesFor(topic, n);
          var file = shots.length > 0 ? shots[0].fileName : "";
          // 본문 그림 아래 캡션과 같은 값(수정본 포함)을 보여준다 - 표와 그림이 다르면 어느 쪽이 맞는지 헷갈린다.
          var caption = captionFor(topic, n, block, edits);
          h += '<tr><th>이미지 ' + n + '</th><td>' + esc(caption)
             + (file ? '<br><span style="color:var(--muted);font-size:12px">' + esc(file) + '</span>' : "")
             + '</td><td class="copycol"><button class="mini" data-copy="' + esc(caption) + '">복사</button></td></tr>';
        });
        h += '</tbody></table>';
      }

      h += '<div id="preview">';
      var n = 0;
      topic.blocks.forEach(function (block, i) {
        if (block.type === "image") {
          n += 1;
          h += figureHtml(topic, n, block, edits);
        } else if (block.type === "heading") {
          var headText = edits && edits[i + ":h"] != null ? edits[i + ":h"] : block.heading;
          h += '<p class="h editable" data-block-index="' + i + '" data-field="h">' + esc(headText) + '</p>';
          if (block.body) {
            var headBody = edits && edits[i + ":b"] != null ? edits[i + ":b"] : block.body;
            h += '<p class="editable" data-block-index="' + i + '" data-field="b">' + esc(headBody) + '</p>';
          }
        } else {
          var text = edits && edits[i] != null ? edits[i] : block.content;
          h += '<p class="editable" data-block-index="' + i + '">' + esc(text) + '</p>';
        }
      });
      if (topic.tags && topic.tags.length > 0) {
        h += '<p class="tags-line">' + esc(hashtagLine(topic.tags)) + '</p>';
      }
      h += '</div>';

      if (blocks.length > 0) {
        h += '<h2 class="sec">이미지 생성 프롬프트</h2><pre>' + esc(promptPack(topic)) + '</pre>';
      }

      wrap.innerHTML = h;
      wire(topic);
      document.getElementById("main").scrollTop = 0;
      window.scrollTo(0, 0);
    }

    function currentTexts() {
      var texts = {};
      document.querySelectorAll(".editable").forEach(function (el) {
        if (el.dataset.title) { texts.title = el.innerText.replace(/\\s*\\n+\\s*/g, " ").trim(); return; }
        var key = el.dataset.blockIndex + (el.dataset.field ? ":" + el.dataset.field : "");
        texts[key] = el.innerText;
      });
      return texts;
    }

    function wire(topic) {
      wireShadowTabs(topic);
      wrap.querySelectorAll("[data-copy]").forEach(function (b) {
        b.addEventListener("click", function () { copyText(b.getAttribute("data-copy")); });
      });

      document.getElementById("c-body").addEventListener("click", function () {
        copyRich(collectRichHtml(topic), collectPlainText(topic));
      });

      document.getElementById("c-body-plain").addEventListener("click", function () {
        copyText(collectPlainText(topic));
      });

      // 캡션 자리별 수정(2026-10-03). 누르면 그 캡션만 편집 상태가 되고, 다시 누르면 저장한다.
      // 본문 수정(edit-toggle)과 같은 localStorage 객체에 cap:N 키로 산다 - 한쪽을 저장할 때
      // 다른 쪽을 지우지 않도록 둘 다 기존 값에 합쳐 쓴다.
      wrap.querySelectorAll(".cap-edit").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var n = btn.getAttribute("data-cap");
          var span = wrap.querySelector('.cap[data-cap="' + n + '"]');
          if (!span) return;
          if (span.getAttribute("contenteditable") !== "true") {
            span.setAttribute("contenteditable", "true");
            span.classList.add("editing");
            span.focus();
            btn.textContent = "저장";
            return;
          }
          var merged = loadEdits(topic.jobId) || {};
          merged[captionKey(n)] = span.innerText.trim();
          saveEdits(topic.jobId, merged);
          render(topic.jobId);
        });
      });

      wrap.querySelectorAll(".cand-pick").forEach(function (btn) {
        btn.addEventListener("click", function () {
          submitPick(topic, Number(btn.getAttribute("data-slot")), Number(btn.getAttribute("data-cand")), btn);
        });
      });

      var promptBtn = document.getElementById("c-prompt");
      if (promptBtn) promptBtn.addEventListener("click", function () { copyText(promptPack(topic)); });

      var dlBtn = document.getElementById("dl-images");
      if (dlBtn) dlBtn.addEventListener("click", function () { downloadImages(topic, dlBtn); });

      var zipBtn = document.getElementById("dl-zip");
      if (zipBtn) zipBtn.addEventListener("click", function () { downloadImagesZip(topic, zipBtn); });

      var editing = false;
      var editBtn = document.getElementById("edit-toggle");
      editBtn.addEventListener("click", function () {
        editing = !editing;
        editBtn.classList.toggle("active", editing);
        document.body.classList.toggle("editing", editing);
        editBtn.textContent = editing ? "✅ 편집 종료" : "✏️ 수정";
        document.querySelectorAll(".editable").forEach(function (el) {
          el.setAttribute("contenteditable", editing ? "true" : "false");
        });
        // 캡션 수정(cap:N)을 지우지 않도록 기존 값 위에 본문 텍스트를 덮어쓴다.
        if (!editing) { saveEdits(topic.jobId, Object.assign({}, loadEdits(topic.jobId) || {}, currentTexts())); render(topic.jobId); }
      });

      // 제목 옆 수정 버튼(2026-10-08) - 캡션 수정과 같다: 누르면 제목만 편집 상태가 되고, 다시 누르면 수정으로 남긴다(저장은 💾로).
      var titleBtn = wrap.querySelector(".title-edit");
      var titleBox = wrap.querySelector(".doc-title[data-title]");
      if (titleBtn && titleBox) {
        titleBtn.addEventListener("click", function () {
          if (titleBox.getAttribute("contenteditable") !== "true") {
            titleBox.setAttribute("contenteditable", "true");
            titleBox.classList.add("editing");
            titleBox.focus();
            titleBtn.textContent = "확인";
            document.querySelector(".title-note").classList.add("on");
            return;
          }
          var merged = loadEdits(topic.jobId) || {};
          merged.title = titleBox.innerText.replace(/\\s*\\n+\\s*/g, " ").trim();
          saveEdits(topic.jobId, merged);
          render(topic.jobId);
        });
      }
      var titleEl = wrap.querySelector(".doc-title[data-title]");
      if (titleEl) titleEl.addEventListener("keydown", function (ev) { if (ev.key === "Enter") ev.preventDefault(); });

${publishButton ? publishWireScript(publishButton) : ""}
      var submitBtn = document.getElementById("submit-edits");
      if (submitBtn) submitBtn.addEventListener("click", function () { submitEdits(topic, submitBtn); });

      var revertBtn = document.getElementById("revert");
      if (revertBtn) revertBtn.addEventListener("click", function () {
        clearEdits(topic.jobId);
        render(topic.jobId);
      });
    }

    // ---- 좌측 트리: 날짜 그룹 -> 주제 (참조 파일의 시리즈 그룹 구조와 같다) ----
    var nav = document.getElementById("nav");
    if (DATA.length === 0) {
      nav.innerHTML = '<div class="empty">아직 준비된 원고가 없습니다.</div>';
    } else {
      var curDate = null, curItems = null, openedOne = false;
      DATA.forEach(function (topic, i) {
        if (topic.date !== curDate) {
          curDate = topic.date;
          var count = DATA.filter(function (t) { return t.date === curDate; }).length;
          // 오늘 날짜 그룹만 펼친다. 오늘 준비된 원고가 없으면 첫(=가장 최근) 그룹을 펼친다.
          var shouldOpen = curDate === TODAY || (!openedOne && i === 0);
          if (shouldOpen) openedOne = true;
          var group = document.createElement("div");
          group.className = "navgroup" + (shouldOpen ? " open" : "");
          var title = document.createElement("div");
          title.className = "navgroup-title";
          title.innerHTML = '<span>' + esc(curDate) + '<span class="cnt">(' + count + ')</span></span>'
                          + '<span class="arrow">▶</span>';
          var items = document.createElement("div");
          items.className = "navgroup-items";
          title.onclick = function () { group.classList.toggle("open"); };
          group.appendChild(title);
          group.appendChild(items);
          nav.appendChild(group);
          curItems = items;
        }
        var b = document.createElement("button");
        b.className = "navbtn";
        b.setAttribute("data-job-id", topic.jobId);
        b.textContent = (topic.sourceTag === "instagram" ? "📷 " : "") + topic.keyword;
        b.onclick = function () { render(topic.jobId); setNavOpen(false); };
        curItems.appendChild(b);
      });
    }

    // URL 해시(#jobId)가 있으면 그 원고를 바로 연다(텔레그램 딥링크). 채널이 붙은 옛 링크
    // (#jobId:blogspot)도 앞부분만 떼어 받아준다. 없으면 첫 주제.
    (function openInitial() {
      var hash = location.hash.replace(/^#/, "").split(":")[0];
      if (hash && findTopic(hash)) {
        var btn = document.querySelector('.navbtn[data-job-id="' + hash + '"]');
        if (btn && btn.parentNode && btn.parentNode.parentNode) btn.parentNode.parentNode.classList.add("open");
        render(hash);
        return;
      }
      if (DATA.length > 0) render(DATA[0].jobId);
    })();
  </script>
</body>
</html>
`;
}
