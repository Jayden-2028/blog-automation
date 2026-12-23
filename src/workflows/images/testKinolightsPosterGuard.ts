// 키노라이츠 다른 작품 포스터 거르기 테스트 (2026-12-23 「사랑이 온다」 사고 재현). 외부 HTTP 없음.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { collectWebImages, type ChooseImageInput, type WebImageSlot } from "./collectWebImages.js";
import {
  dropForeignKinolightsPosters,
  kinolightsPosterKey,
  kinolightsWorkKey,
  ownPosterKeyFromHtml,
} from "./kinolightsPosterGuard.js";

// 실제 season/153735 페이지 구조를 줄인 것: JSON-LD 대표 포스터 + 옆 목록의 다른 작품 포스터.
const OWN = "https://file-dit.kinolights.com/fit-in/1200x0/original/content_poster/202607/14/84ce99fe-f0c3-4429-9f31-fcbde4aa8402.webp";
const FOREIGN = "https://file-dit.kinolights.com/fit-in/1920x0/original/content_poster/202610/14/ccd3bc5a-5119-4281-8228-2ab1fb64cec9.webp";
const PAGE_HTML = [
  `<meta property="og:image" content="https://file-dit.kinolights.com/1200x630/original/content_still_cut/202609/02/7470f7c3-9a78-4906-a490-61bd81a5cedc.jpeg"/>`,
  `<script type="application/ld+json">{"@context":"https://schema.org","@type":"TVSeries","name":"사랑이 온다","image":"${OWN}"}</script>`,
  `<img alt="밑도 끝도 없이, 너다" srcSet="${FOREIGN.replace("1920x0", "32x0")} 32w"/>`,
].join("\n");
const WORK_PAGE = "https://kinolights.com/season/153735";

// 1) 키 추출 - 크기 접두사가 달라도 같은 파일이면 같은 키.
assert.equal(kinolightsPosterKey(OWN), "202607/14/84ce99fe-f0c3-4429-9f31-fcbde4aa8402");
assert.equal(kinolightsPosterKey(OWN.replace("fit-in/1200x0", "fit-in/32x0")), kinolightsPosterKey(OWN));
assert.equal(kinolightsPosterKey("https://file.kinolights.com/original/content_still_cut/202609/02/7470f7c3-9a78-4906-a490-61bd81a5cedc.jpeg"), null, "스틸은 대상 아님");
assert.equal(kinolightsWorkKey("https://m.kinolights.com/season/153735/media"), "season/153735");
assert.equal(kinolightsWorkKey("https://file-dit.kinolights.com"), null);
assert.equal(ownPosterKeyFromHtml(PAGE_HTML), kinolightsPosterKey(OWN), "JSON-LD image가 og:image(스틸)보다 먼저");
assert.equal(
  ownPosterKeyFromHtml(`<meta property="og:image" content="${OWN}"/>`),
  kinolightsPosterKey(OWN),
  "JSON-LD가 없으면 og:image 포스터"
);

// 2) 다른 작품 포스터만 빠지고 순서는 유지, 페이지는 한 번만 읽는다.
{
  let fetches = 0;
  const fetchPage = async () => {
    fetches += 1;
    return PAGE_HTML;
  };
  const cands = [
    { imageUrl: FOREIGN, sourcePage: WORK_PAGE },
    { imageUrl: "https://example.com/a.jpg", sourcePage: WORK_PAGE },
    { imageUrl: OWN, sourcePage: "https://m.kinolights.com/season/153735" },
  ];
  const { kept, dropped } = await dropForeignKinolightsPosters(cands, fetchPage);
  assert.deepEqual(kept.map((c) => c.imageUrl), ["https://example.com/a.jpg", OWN]);
  assert.equal(dropped.length, 1);
  assert.equal(dropped[0]!.workKey, "season/153735");
  assert.equal(fetches, 1, "같은 작품 페이지는 한 번만 읽는다");
}

// 3) 확인할 수 없으면 빼지 않는다 - 페이지 못 읽음 / 대표 포스터 없음 / 출처가 작품 페이지 아님.
{
  const cands = [{ imageUrl: FOREIGN, sourcePage: WORK_PAGE }];
  assert.equal((await dropForeignKinolightsPosters(cands, async () => null)).kept.length, 1);
  assert.equal((await dropForeignKinolightsPosters(cands, async () => { throw new Error("net"); })).kept.length, 1);
  assert.equal((await dropForeignKinolightsPosters(cands, async () => "<html></html>")).kept.length, 1);
  const noPage = [{ imageUrl: FOREIGN, sourcePage: "https://file-dit.kinolights.com" }];
  let called = false;
  const r = await dropForeignKinolightsPosters(noPage, async () => {
    called = true;
    return PAGE_HTML;
  });
  assert.equal(r.kept.length, 1);
  assert.equal(called, false, "작품 페이지가 아니면 페이지를 읽지 않는다");
}

// 4) collectWebImages 연결 - 판정자가 첫 후보를 고르는 상황에서도 다른 작품 포스터는 후보에 오르지 않는다.
{
  const dir = await mkdtemp(resolve(tmpdir(), "kino-poster-guard-"));
  try {
    const slot: WebImageSlot = {
      index: 2,
      description: "사랑이 온다 공식 포스터",
      query: "사랑이 온다 포스터",
      context: "드라마 '사랑이 온다'가 시청률 16.2%를 기록했다.",
    } as WebImageSlot;
    const fetched: string[] = [];
    const png = (() => {
      const b = Buffer.alloc(24);
      b.write("\x89PNG\r\n\x1a\n", 0, "binary");
      b.writeUInt32BE(1200, 16);
      b.writeUInt32BE(1600, 20);
      return b;
    })();
    const result = await collectWebImages(
      { keyword: "사랑이 온다 시청률 16.2% 기록", dir, slots: [slot] },
      {
        searchImages: false,
        searchKinolights: false,
        cropTall: false,
        kinolightsPosterPage: async () => PAGE_HTML,
        captionWriter: async () => "드라마 '사랑이 온다' 포스터. 사진=키노라이츠",
        runCodex: async () => ({
          ok: true as const,
          durationMs: 1,
          data: {
            slots: [
              {
                index: 2,
                imageUrl: FOREIGN,
                sourcePage: WORK_PAGE,
                alt: "사랑이 온다 포스터",
                caption: "",
                license: "",
                reusePermission: "broadcaster_promo",
                rationale: "",
                skipped: false,
                skipReason: "",
                alternates: [{ imageUrl: OWN, sourcePage: WORK_PAGE, license: "" }],
              },
            ],
          },
        }),
        fetchImage: async ({ url }) => {
          fetched.push(url);
          return { ok: true as const, buffer: png, contentType: "image/png" };
        },
        chooseImage: async (input: ChooseImageInput) => ({ picked: input.candidates[0]?.number ?? null, reason: "" }),
      }
    );
    assert.ok(!fetched.includes(FOREIGN), "다른 작품 포스터는 내려받지도 않는다");
    assert.equal(result.found.length, 1, JSON.stringify(result.failures));
    assert.deepEqual(fetched, [OWN], "대표 포스터만 내려받는다");
    assert.ok(result.failures.some((f) => f.includes("대표 포스터가 아닌 포스터 후보 1장")), JSON.stringify(result.failures));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

console.log("✅ testKinolightsPosterGuard: 다른 작품 포스터 거르기 통과");
