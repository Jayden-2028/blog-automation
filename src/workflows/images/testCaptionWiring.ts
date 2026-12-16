// 검증자가 다시 쓴 캡션이 **끝까지 전달되는지** 고정한다(2026-09-24).
//
// 왜 별도 테스트인가: 같은 모양의 결함을 하루에 세 번 반복했다 - 값을 만들어 놓고 읽는 쪽을
// 배선하지 않는 것. 이 캡션도 chooseImage가 돌려주게 해 놓고 collectWebImagesForJob이
// `record.alt`(마커 설명)만 쓰고 있어서, 재수집을 돌려도 캡션이 그대로였다.
//
// 그래서 **manifest까지 도달하는지**를 본다. 중간 함수 하나만 테스트하면 또 놓친다.
import { buildCaptionPrompt } from "./captionFromImage.js";
import type { CaptionFromImageInput } from "./captionFromImage.js";
import type { ImageDeduper } from "./imageFingerprint.js";
import { collectWebImagesForJob as collectWebImagesForJobReal } from "./collectWebImagesForJob.js";

// 캡션 작성기는 Claude 비전 호출이다 - 테스트는 주입한다(2026-12-16).
const collectWebImagesForJob: typeof collectWebImagesForJobReal = (input, options = {}) =>
  collectWebImagesForJobReal(input, { captionWriter: async () => "테스트 캡션", ...options });

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`❌ ${message}`);
}

const BODY = [
  "**소제목**",
  "문단입니다.",
  "",
  "[IMAGE: 예고편 명대사 장면 — 웹 검색]",
  "[IMAGE PROMPT: 연애박사 예고편]",
].join("\n");

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);

async function main(): Promise<void> {
  console.log("▶ 캡션 배선 테스트 시작\n");

  const result = await collectWebImagesForJob(
    { jobId: "test-job", keyword: "연애박사", category: "ott", body: BODY, imagePrompts: ["연애박사 예고편"] },
    {
      searchImages: false,
      searchKinolights: false,
      cropTall: false,
      deduper: undefined,
      runCodex: async () => ({
        ok: true as const,
        durationMs: 0,
        data: {
          slots: [
            {
              index: 1,
              imageUrl: "https://example.com/a.png",
              sourcePage: "https://example.com",
              alt: "수집기가 URL만 보고 쓴 추측",
              caption: "수집기 캡션",
              license: "테스트",
              reusePermission: "official_company",
              rationale: "",
              skipped: false,
              skipReason: "",
              alternates: [],
            },
          ],
        },
      }),
      fetchImage: async () => ({ ok: true, buffer: PNG, contentType: "image/png" }),
      readSize: () => ({ width: 1600, height: 900 }),
      // 판정자는 고르기만 한다. 캡션은 **채택된 이미지를 보는 작성기**가 쓴다(2026-12-16).
      chooseImage: async () => ({ picked: 1, reason: "맞다" }),
      captionWriter: async () => "버스정류장에 나란히 앉은 추영우와 김소현",
      upload: async ({ fileName }) => ({ ok: true as const, url: `https://storage/${fileName}` }),
    }
  );

  assert(result.images.length === 1, `이미지 1장이 나와야 한다 (${result.images.length}장)`);
  const image = result.images[0];
  assert(
    image.description === "버스정류장에 나란히 앉은 추영우와 김소현",
    `검증자 캡션이 manifest까지 와야 한다 (받은 값: "${image.description}")`
  );
  assert(!image.description.includes("명대사"), "마커 설명이 그대로 남으면 안 된다");
  console.log("✅ 작성기가 쓴 캡션이 manifest까지 전달된다");

  // 작성기가 실패하면 **마커 설명으로 떨어지지 않는다**(2026-12-16). 출처를 모르면 빈 캡션이다.
  const fallback = await collectWebImagesForJob(
    { jobId: "test-job", keyword: "연애박사", category: "ott", body: BODY, imagePrompts: ["연애박사 예고편"] },
    {
      searchImages: false,
      searchKinolights: false,
      cropTall: false,
      runCodex: async () => ({
        ok: true as const,
        durationMs: 0,
        data: {
          slots: [
            {
              index: 1,
              imageUrl: "https://example.com/a.png",
              sourcePage: "https://example.com",
              alt: "추측",
              caption: "",
              license: "테스트",
              reusePermission: "official_company",
              rationale: "",
              skipped: false,
              skipReason: "",
              alternates: [],
            },
          ],
        },
      }),
      fetchImage: async () => ({ ok: true, buffer: PNG, contentType: "image/png" }),
      readSize: () => ({ width: 1600, height: 900 }),
      chooseImage: async () => ({ picked: 1, reason: "맞다" }),
      captionWriter: async () => null, // 호출 실패
      upload: async ({ fileName }) => ({ ok: true as const, url: `https://storage/${fileName}` }),
    }
  );
  assert(
    fallback.images[0]?.description === "",
    `작성 실패 시 마커 설명이 아니라 빈 캡션이어야 한다 (받은 값: "${fallback.images[0]?.description}")`
  );
  assert(
    fallback.failures.some((f) => f.includes("사진 기준 캡션 작성에 실패")),
    `폴백 사유가 failures에 남아야 한다 (${JSON.stringify(fallback.failures)})`
  );
  console.log("✅ 작성 실패 시 마커 설명으로 폴백하지 않는다(빈 캡션 + ℹ️ 기록)");

  // 3) 주소를 직접 찍어 준 자리는 요구사항이 캡션이 되면 안 된다(2026-09-24 실측).
  //    "이미지 교체 https://www.sentv.co.kr/..."가 그대로 캡션으로 나갔다.
  {
    const direct = await collectWebImagesForJob(
      {
        jobId: "test-job",
        keyword: "오상욱",
        category: "living",
        body: "문단\n\n[IMAGE: 중계 안내 페이지 — 페이지 캡처]\n[IMAGE PROMPT: https://example.com]",
        imagePrompts: ["https://example.com"],
        requirements: { "1": "이미지 교체 https://cdn.example.com/a.jpg" },
        directUrls: { "1": "https://cdn.example.com/a.jpg" },
      },
      {
        searchImages: false,
        searchKinolights: false,
        cropTall: false,
        fetchImage: async () => ({ ok: true, buffer: PNG, contentType: "image/png" }),
        readSize: () => ({ width: 800, height: 800 }),
        upload: async ({ fileName }) => ({ ok: true as const, url: `https://storage/${fileName}` }),
      }
    );

    assert(direct.images.length === 1, `직접 지정 자리가 채워져야 한다 (${direct.images.length})`);
    const caption = direct.images[0].description;
    assert(!caption.includes("http"), `캡션에 URL이 들어가면 안 된다: "${caption}"`);
    assert(!caption.includes("이미지 교체"), `요구사항 문구가 캡션이 되면 안 된다: "${caption}"`);
    assert(!caption.includes("중계 안내"), `마커 설명이 캡션이 되면 안 된다: "${caption}"`);
    assert(caption === "테스트 캡션", `직접 지정 자리도 작성기를 탄다: "${caption}"`);
    console.log("✅ 직접 지정 자리도 마커 설명·요구사항이 아니라 작성기 캡션을 쓴다");
  }

  // 4) 중복 교체: 판정자가 고른 1순위가 같은 컷이라 2번 후보로 바뀌면, 캡션은 **바뀐 후보(최종 이미지)** 기준으로 쓴다.
  //    (옛 코드는 원래 고른 후보의 캡션이 그대로 남았다.) + 작성기 입력에는 마커 설명·문단이 없다.
  {
    const writerCalls: Record<string, unknown>[] = [];
    let claims = 0;
    const fakeDeduper = {
      planOrder: () => undefined,
      releaseTurn: () => undefined,
      claim: async () => (++claims === 1 ? { duplicate: true as const, against: "자리 9" } : { duplicate: false as const }),
    } as unknown as ImageDeduper;
    const swapped = await collectWebImagesForJob(
      { jobId: "test-job", keyword: "범죄도시5", category: "ott", body: BODY, imagePrompts: ["범죄도시5 빌런"] },
      {
        searchImages: false,
        searchKinolights: false,
        cropTall: false,
        deduper: fakeDeduper,
        runCodex: async () => ({
          ok: true as const,
          durationMs: 0,
          data: {
            slots: [
              {
                index: 1,
                imageUrl: "https://a.example/1.png",
                sourcePage: "https://a.example/p1",
                alt: "추측",
                caption: "",
                license: "테스트",
                reusePermission: "official_company",
                rationale: "",
                skipped: false,
                skipReason: "",
                alternates: [{ imageUrl: "https://b.example/2.png", sourcePage: "https://b.example/p2", license: "테스트" }],
              },
            ],
          },
        }),
        fetchImage: async () => ({ ok: true, buffer: PNG, contentType: "image/png" }),
        readSize: () => ({ width: 1600, height: 900 }),
        // 판정자는 1번을 고르고 1번용 캡션을 쓴다 - 이 캡션이 새 이미지에 붙으면 안 된다.
        chooseImage: async () => ({ picked: 1, reason: "맞다", caption: "마동석과 김재영(1번 후보용 캡션)" }),
        captionWriter: async (input) => {
          writerCalls.push(input as unknown as Record<string, unknown>);
          return `캡션(${input.sourcePage})`;
        },
        upload: async ({ fileName }) => ({ ok: true as const, url: `https://storage/${fileName}` }),
      }
    );
    assert(swapped.images.length === 1, "이미지 1장");
    assert(writerCalls.length === 1, `작성기는 최종 이미지 하나에 대해서만 한 번 호출된다 (${writerCalls.length}회)`);
    assert(writerCalls[0].sourcePage === "https://b.example/p2", `교체된 2번 후보 기준이어야 한다 (${writerCalls[0].sourcePage})`);
    assert(swapped.images[0].description === "캡션(https://b.example/p2)", `캡션은 바뀐 후보 기준: "${swapped.images[0].description}"`);
    assert(!swapped.images[0].description.includes("1번 후보용"), "원래 고른 후보의 캡션이 남으면 안 된다");
    // (b) 작성기에는 마커 설명·문단이 전달되지 않는다.
    const keys = Object.keys(writerCalls[0]).sort().join(",");
    assert(keys === "captionLanguage,filePath,sourcePage,sourceTitle,subject", `작성기 입력 키는 고정이다 (${keys})`);
    const serialized = JSON.stringify(writerCalls[0]);
    assert(!serialized.includes("예고편 명대사") && !serialized.includes("문단입니다"), "마커 설명·문단이 작성기로 새면 안 된다");
    const prompt = buildCaptionPrompt(writerCalls[0] as unknown as CaptionFromImageInput);
    assert(!prompt.includes("예고편 명대사") && !prompt.includes("문단입니다"), "작성기 프롬프트에도 마커 설명·문단이 없다");
    console.log("✅ 중복 교체 시 바뀐 후보 기준으로 캡션을 쓰고, 작성기에는 마커 설명·문단이 전달되지 않는다");
  }

  // 5) 작성기 실패 + 판정자 캡션이 같은 후보일 때만 판정자 캡션을 쓴다. 키노라이츠 출처면 출처만 있는 최소 캡션.
  {
    const run = (sourcePage: string, judgeCaption?: string) =>
      collectWebImagesForJob(
        { jobId: "test-job", keyword: "연애박사", category: "ott", body: BODY, imagePrompts: ["연애박사"] },
        {
          searchImages: false,
          searchKinolights: false,
          cropTall: false,
          runCodex: async () => ({
            ok: true as const,
            durationMs: 0,
            data: {
              slots: [
                { index: 1, imageUrl: "https://a.example/1.png", sourcePage, alt: "x", caption: "", license: "t", reusePermission: "official_company", rationale: "", skipped: false, skipReason: "", alternates: [] },
              ],
            },
          }),
          fetchImage: async () => ({ ok: true, buffer: PNG, contentType: "image/png" }),
          readSize: () => ({ width: 1600, height: 900 }),
          chooseImage: async () => ({ picked: 1, reason: "맞다", ...(judgeCaption ? { caption: judgeCaption } : {}) }),
          captionWriter: async () => null,
          upload: async ({ fileName }) => ({ ok: true as const, url: `https://storage/${fileName}` }),
        }
      );
    const withJudge = await run("https://example.com/p", "판정자 캡션");
    assert(withJudge.images[0].description === "판정자 캡션", `같은 후보면 판정자 캡션: "${withJudge.images[0].description}"`);
    const kino = await run("https://www.kinolights.com/title/1");
    assert(kino.images[0].description === "사진=키노라이츠", `키노라이츠 출처만: "${kino.images[0].description}"`);
    console.log("✅ 작성기 실패 폴백: 판정자 캡션(같은 후보) -> 출처만 -> 빈 캡션");
  }

  // 6) 검색 결과 제목이 최종 채택 후보에서 작성기까지 전달된다(없으면 빈 문자열) - 출처 URL만으로는 인물·작품을 못 확인한다.
  {
    const seen: { sourcePage: string; sourceTitle: string }[] = [];
    await collectWebImagesForJob(
      { jobId: "test-job", keyword: "범죄도시5", category: "ott", body: BODY, imagePrompts: ["범죄도시5 예고편"] },
      {
        searchKinolights: false,
        cropTall: false,
        searchImages: async () => [
          { title: "마동석·김재영 범죄도시5 예고편 - 스포츠경향", link: "https://img.example.net/s.png", thumbnail: "", width: 1600, height: 900, sourcePage: "https://sports.example.com/a" },
        ],
        runCodex: async () => ({
          ok: true as const,
          durationMs: 0,
          data: {
            slots: [
              { index: 1, imageUrl: "https://a.example/1.png", sourcePage: "https://a.example/p1", alt: "x", caption: "", license: "t", reusePermission: "official_company", rationale: "", skipped: false, skipReason: "", alternates: [] },
            ],
          },
        }),
        fetchImage: async () => ({ ok: true, buffer: PNG, contentType: "image/png" }),
        readSize: () => ({ width: 1600, height: 900 }),
        chooseImage: async (i) => ({ picked: i.candidates.find((c) => c.sourcePage === "https://sports.example.com/a")?.number ?? 1, reason: "맞다" }),
        captionWriter: async (input) => {
          seen.push({ sourcePage: input.sourcePage, sourceTitle: input.sourceTitle });
          return "캡션";
        },
        upload: async ({ fileName }) => ({ ok: true as const, url: `https://storage/${fileName}` }),
      }
    );
    assert(seen.length === 1 && seen[0].sourcePage === "https://sports.example.com/a", `검색 후보가 채택돼야 한다 (${JSON.stringify(seen)})`);
    assert(seen[0].sourceTitle === "마동석·김재영 범죄도시5 예고편 - 스포츠경향", `제목이 작성기까지 와야 한다 (${seen[0].sourceTitle})`);
    console.log("✅ 검색 결과 제목이 채택 후보에서 작성기 입력(sourceTitle)까지 전달된다");
  }

  console.log("\n🎉 캡션 배선 테스트 통과");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
