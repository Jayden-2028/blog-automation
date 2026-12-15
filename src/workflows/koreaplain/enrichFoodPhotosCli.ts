/**
 * 음식 글 7편(LIVE 4편 + 예약 3편)에 실사 AI 음식 사진 3장씩을 생성·Pages 안전 배포·본문 삽입한다.
 * 기존 비교 인포그래픽(<figure class="kp-infographic">)은 그대로 유지하여
 * [실사 음식 사진 3장 + 비교 인포그래픽 1장] 하이브리드 구성을 완성한다.
 *
 * 사용: npm run koreaplain:enrich-food-photos -- [--apply] [--limit=N]
 */

import "dotenv/config";

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadKoreaplainImagesConfig } from "../../config/koreaplainImages.js";
import { KOREAPLAIN_BLOGGER_BLOG_ID } from "../../config/publishTargets.js";
import { generateImage } from "../../services/images/generateImage.js";
import { defaultRehostDeps, rehostImagesToPages } from "../../services/images/rehostImagesToPages.js";
import { BloggerClient } from "../../services/publish/blogger/BloggerClient.js";
import { toKoreaplainAiPrompt } from "../images/koreaplainImageSources.js";
import type { ManuscriptImage } from "../manuscripts/manuscriptManifest.js";

type FoodPhotoShot = {
  prompt: string;
  alt: string;
  caption: string;
};

type FoodPostTarget = {
  postId: string;
  label: string;
  shots: [FoodPhotoShot, FoodPhotoShot, FoodPhotoShot];
};

const FOOD_TARGETS: readonly FoodPostTarget[] = [
  {
    postId: "6364970004444198741",
    label: "Sikhye",
    shots: [
      {
        prompt: "Two chilled glass bowls of Korean sikhye sweet rice punch with floating white rice grains and pine nuts on a rustic wooden tray, soft natural window light",
        alt: "Chilled Korean sikhye sweet rice punch garnished with floating rice grains and pine nuts",
        caption: "Chilled Korean sikhye with floating rice grains and pine nuts. Image: AI-generated",
      },
      {
        prompt: "Close-up of Korean barley malt powder yeotgireum in a ceramic bowl next to steamed white rice and golden sikhye broth in a traditional Korean kitchen",
        alt: "Barley malt powder and cooked rice used to brew traditional sikhye",
        caption: "Barley malt (yeotgireum) and rice grains, the base ingredients of sikhye. Image: AI-generated",
      },
      {
        prompt: "Korean jjimjilbang snack setup with a cold glass of sikhye, three roasted brown sauna eggs on a small plate, and a pinch of salt on a wooden bench",
        alt: "Cold sikhye served alongside roasted eggs in a Korean sauna snack setting",
        caption: "Sikhye paired with roasted eggs, a classic Korean jjimjilbang snack. Image: AI-generated",
      },
    ],
  },
  {
    postId: "1516653671411233868",
    label: "Busan Milmyeon",
    shots: [
      {
        prompt: "A stainless steel bowl of Busan mul-milmyeon icy wheat noodles in slushy chilled beef broth topped with red chili paste, sliced beef, cucumber julienne, pickled radish, and half a boiled egg on a Korean restaurant table",
        alt: "Bowl of Busan mul-milmyeon cold wheat noodles in icy broth with toppings",
        caption: "Busan mul-milmyeon served in icy slushy broth with sliced beef and egg. Image: AI-generated",
      },
      {
        prompt: "Close-up of Busan bibim-milmyeon spicy mixed cold wheat noodles glossy with red gochujang sauce, shredded cucumber, and sesame seeds lifted with metal chopsticks",
        alt: "Spicy mixed Busan bibim-milmyeon noodles lifted with metal Korean chopsticks",
        caption: "Bibim-milmyeon tossed in sweet-and-spicy chili sauce. Image: AI-generated",
      },
      {
        prompt: "Overhead table spread at a casual Busan noodle diner showing two bowls of milmyeon, a steamer basket of plump Korean pork mandu dumplings, and a small kettle of hot broth",
        alt: "Busan milmyeon served with steamed pork dumplings and hot broth on a restaurant table",
        caption: "Milmyeon is commonly ordered alongside steamed mandu dumplings in Busan. Image: AI-generated",
      },
    ],
  },
  {
    postId: "5021033805672329183",
    label: "Types of Tteok",
    shots: [
      {
        prompt: "Assorted colorful Korean tteok rice cakes arranged neatly on a ceramic platter including green mugwort songpyeon, soybean-powder injeolmi, layered sirutteok, and white baekseolgi, natural daylight",
        alt: "Platter of assorted traditional Korean tteok rice cakes",
        caption: "An assortment of traditional Korean tteok rice cakes. Image: AI-generated",
      },
      {
        prompt: "Close-up of chewy Korean injeolmi rice cake squares generously dusted with golden roasted soybean powder on a stoneware plate with wooden picks",
        alt: "Chewy Korean injeolmi rice cakes coated in roasted soybean powder",
        caption: "Injeolmi coated in nutty roasted soybean powder (konggomul). Image: AI-generated",
      },
      {
        prompt: "Freshly steamed Korean half-moon songpyeon rice cakes in pastel green, pink, and white resting on fragrant pine needles inside a traditional steamer",
        alt: "Steamed half-moon Korean songpyeon rice cakes over pine needles",
        caption: "Half-moon songpyeon steamed over pine needles. Image: AI-generated",
      },
    ],
  },
  {
    postId: "3311459181938436983",
    label: "Pyongyang vs Hamheung Naengmyeon",
    shots: [
      {
        prompt: "Side by side comparison on a wooden Korean dining table: on the left a brass bowl of Pyongyang mul-naengmyeon with clear subtle broth and buckwheat noodles, on the right a bowl of Hamheung bibim-naengmyeon coated in vibrant red spicy sauce with marinated skate fish",
        alt: "Pyongyang mul-naengmyeon in clear broth next to spicy Hamheung bibim-naengmyeon",
        caption: "Pyongyang mul-naengmyeon (left) vs. spicy Hamheung bibim-naengmyeon (right). Image: AI-generated",
      },
      {
        prompt: "Close-up of rustic speckled buckwheat Pyongyang naengmyeon noodles resting in crystal-clear chilled beef and radish broth with sliced Korean pear, boiled beef brisket, and half an egg",
        alt: "Close-up of Pyongyang naengmyeon buckwheat noodles in clear beef broth",
        caption: "Delicate buckwheat noodles in clear Pyongyang-style broth. Image: AI-generated",
      },
      {
        prompt: "Korean restaurant table scene with metal scissors cutting chewy cold naengmyeon noodles in a bowl, next to small bottles of vinegar and yellow mustard",
        alt: "Cutting cold Korean naengmyeon noodles with kitchen scissors next to vinegar and mustard",
        caption: "Locals cut chewy naengmyeon noodles once and season lightly with vinegar and mustard. Image: AI-generated",
      },
    ],
  },
  {
    postId: "2026574657918072353",
    label: "Tteokbokki",
    shots: [
      {
        prompt: "Steaming plate of glossy red Korean tteokbokki chewy rice cakes and folded fish cakes garnished with scallions and sesame seeds on a classic mint-green bunsik melamine plate",
        alt: "Glossy red Korean tteokbokki with fish cakes and scallions on a bunsik plate",
        caption: "Classic sweet-and-spicy street-style tteokbokki with fish cakes. Image: AI-generated",
      },
      {
        prompt: "Korean street food bunsik combo tteo-tui-sun on a counter: red tteokbokki, crispy deep-fried gim-mari seaweed rolls and sweet potato tuigim, sliced sundae blood sausage, and fish cake skewers in hot broth",
        alt: "Korean street food combo of tteokbokki, fried tuigim snacks, sundae, and fish cake skewers",
        caption: "The classic 'Tteo-Tui-Sun' street food combo: tteokbokki, fried snacks, and sundae. Image: AI-generated",
      },
      {
        prompt: "A warm cast-iron pot of creamy orange Korean rose tteokbokki topped with melted mozzarella cheese, wide glass noodles, and mini sausages on a modern Seoul cafe table",
        alt: "Creamy Korean rose tteokbokki topped with melted mozzarella cheese and wide glass noodles",
        caption: "Creamy, mild rosé tteokbokki topped with melted cheese. Image: AI-generated",
      },
    ],
  },
  {
    postId: "5733751831373029698",
    label: "Haemul Pajeon",
    shots: [
      {
        prompt: "Golden crispy Korean haemul pajeon seafood scallion pancake loaded with long green onions, squid rings, and plump shrimp served hot on a dark stoneware plate with soy-vinegar dipping sauce",
        alt: "Crispy golden Korean haemul pajeon loaded with green onions, squid, and shrimp",
        caption: "Crispy golden haemul pajeon packed with green onions and seafood. Image: AI-generated",
      },
      {
        prompt: "Traditional Korean makgeolli rice wine poured from a dented golden brass kettle into a small hammered brass bowl next to a freshly pan-fried pajeon on a wooden tavern table",
        alt: "Cloudy Korean makgeolli poured from a brass kettle beside a seafood scallion pancake",
        caption: "Chilled makgeolli served in brass bowls, the classic rainy-day pairing for pajeon. Image: AI-generated",
      },
      {
        prompt: "Close-up of crispy torn piece of Korean haemul pajeon held with metal chopsticks dipping into a small saucer of soy-vinegar sauce with pickled onions",
        alt: "Dipping a crispy piece of haemul pajeon into soy-vinegar onion sauce with chopsticks",
        caption: "Tear bite-sized pieces with chopsticks and dip lightly into soy-vinegar sauce. Image: AI-generated",
      },
    ],
  },
  {
    postId: "118954677198048397",
    label: "Korean Breakfast",
    shots: [
      {
        prompt: "Warm Korean street toast sandwich griddled golden brown, sliced in half showing fluffy egg, shredded cabbage, melted cheddar cheese, and ham in a paper wrapper on a morning cafe counter",
        alt: "Korean griddled street toast sandwich filled with egg, cabbage, ham, and cheese",
        caption: "Griddled Korean street toast—a popular early-morning grab-and-go breakfast. Image: AI-generated",
      },
      {
        prompt: "Freshly sliced Korean tuna kimbap roll showing rice, sesame-oiled seaweed, tuna mayo, yellow pickled radish, carrot, and egg neatly plated next to a small bowl of warm broth",
        alt: "Freshly sliced Korean tuna kimbap roll with pickled radish and vegetables",
        caption: "Fresh tuna kimbap rolls available from 7 AM at neighborhood bunsik diners. Image: AI-generated",
      },
      {
        prompt: "Steaming earthenware ttukbaegi bowl of milky white Korean seolleongtang ox-bone soup topped with sliced beef and chopped green onions, served with a bowl of white rice and red kkakdugi radish kimchi",
        alt: "Steaming bowl of Korean seolleongtang ox-bone soup with rice and radish kimchi",
        caption: "24-hour seolleongtang (ox-bone soup)—a mild, hearty Korean morning meal. Image: AI-generated",
      },
    ],
  },
];

function escapeAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function makePhotoFigure(url: string, shot: FoodPhotoShot): string {
  return (
    `<figure class="kp-food-photo" style="margin:24px 0;text-align:center;">` +
    `<img src="${escapeAttr(url)}" alt="${escapeAttr(shot.alt)}" width="1536" height="864" loading="lazy" ` +
    `style="max-width:100%;height:auto;border-radius:12px;" />` +
    `<figcaption style="font-size:0.88em;color:#64748B;margin-top:8px;">${escapeAttr(shot.caption)}</figcaption>` +
    `</figure>`
  );
}

function insertThreePhotos(html: string, urls: string[], shots: readonly FoodPhotoShot[]): string {
  // Remove any previous kp-food-photo blocks for idempotency
  let out = html.replace(/<figure\s+class="kp-food-photo"[\s\S]*?<\/figure>\s*/gi, "");

  const fig1 = makePhotoFigure(urls[0], shots[0]);
  const fig2 = makePhotoFigure(urls[1], shots[1]);
  const fig3 = makePhotoFigure(urls[2], shots[2]);

  // Photo 1: right after tldr-box (if present) or after first </p>
  const tldrEnd = out.indexOf("</div>");
  if (out.includes("tldr-box") && tldrEnd !== -1) {
    out = `${out.slice(0, tldrEnd + 6)}\n${fig1}\n${out.slice(tldrEnd + 6)}`;
  } else {
    const firstP = out.search(/<\/p>/i);
    out = firstP !== -1 ? `${out.slice(0, firstP + 4)}\n${fig1}\n${out.slice(firstP + 4)}` : `${fig1}\n${out}`;
  }

  // Photo 2 & Photo 3: insert before the 2nd and 4th <h2> headings (fallback: before last <h2>)
  const h2Matches = [...out.matchAll(/<h2\b/gi)].map((m) => m.index ?? -1).filter((i) => i >= 0);
  if (h2Matches.length >= 4) {
    const idx3 = h2Matches[3];
    const idx2 = h2Matches[1];
    out = `${out.slice(0, idx3)}${fig3}\n${out.slice(idx3)}`;
    out = `${out.slice(0, idx2)}${fig2}\n${out.slice(idx2)}`;
  } else if (h2Matches.length >= 2) {
    const idxLast = h2Matches[h2Matches.length - 1];
    const idxMid = h2Matches[Math.floor(h2Matches.length / 2)];
    out = `${out.slice(0, idxLast)}${fig3}\n${out.slice(idxLast)}`;
    out = `${out.slice(0, idxMid)}${fig2}\n${out.slice(idxMid)}`;
  } else {
    out = `${out}\n${fig2}\n${fig3}`;
  }

  return out;
}

async function main() {
  const apply = process.argv.includes("--apply");
  const limitArg = process.argv.find((a) => a.startsWith("--limit="));
  const limit = limitArg ? Number.parseInt(limitArg.slice("--limit=".length), 10) : null;
  const targets = limit && Number.isFinite(limit) ? FOOD_TARGETS.slice(0, limit) : FOOD_TARGETS;

  console.log(`음식 글 실사 AI 3장 보강 대상: ${targets.length}편 (apply=${apply})`);
  for (const [idx, t] of targets.entries()) {
    console.log(`  ${idx + 1}. ${t.label} (${t.postId}) — 3 shots`);
  }
  if (!apply) {
    console.log("\nℹ️ dry-run 모드입니다. --apply 를 추가하면 실제 생성·Pages 배포·Blogger 패치를 실행합니다.");
    return;
  }

  const imagesConfig = loadKoreaplainImagesConfig();
  if (!imagesConfig.enabled) throw new Error("Pages 이미지 호스팅 설정 누락");

  const blogger = new BloggerClient({ blogId: KOREAPLAIN_BLOGGER_BLOG_ID });
  const baseDeps = defaultRehostDeps();
  const tempDir = await mkdtemp(join(tmpdir(), "kp-food-"));
  let completed = 0;

  try {
    for (const [tIdx, target] of targets.entries()) {
      console.log(`\n▶ [${tIdx + 1}/${targets.length}] ${target.label} (${target.postId})`);
      const postRes = await blogger.getPostContent(target.postId);
      if (!postRes.ok) {
        console.error(`⚠️ 글 조회 실패: ${postRes.error}`);
        continue;
      }

      const manifestImages: ManuscriptImage[] = [];
      let genFailed = false;

      for (const [sIdx, shot] of target.shots.entries()) {
        const styledPrompt = toKoreaplainAiPrompt(shot.prompt);
        const gen = await generateImage({ prompt: styledPrompt, quality: "low" });
        if (!gen.ok) {
          console.error(`⚠️ 이미지 생성 실패 (${target.label} #${sIdx + 1}): ${gen.error}`);
          genFailed = true;
          break;
        }
        const ext = gen.mimeType.includes("webp") ? "webp" : gen.mimeType.includes("jpeg") ? "jpg" : "png";
        const filePath = join(tempDir, `${target.postId}-${sIdx + 1}.${ext}`);
        await writeFile(filePath, gen.imageBuffer);
        manifestImages.push({
          index: sIdx + 1,
          description: shot.caption,
          prompt: styledPrompt,
          url: `file://${filePath}`,
          provider: gen.provider,
          fileName: `${target.postId}-${sIdx + 1}.${ext}`,
        });
        console.log(`   📸 생성 완료 (${sIdx + 1}/3) [${gen.model}]`);
      }

      if (genFailed || manifestImages.length !== 3) continue;

      const rehost = await rehostImagesToPages(
        { jobId: `foodai-${target.postId.slice(-6)}`, images: manifestImages, config: imagesConfig },
        {
          ...baseDeps,
          fetchBytes: async (url: string) => {
            if (url.startsWith("file://")) {
              const p = url.slice(7);
              const bytes = await readFile(p);
              const ct = p.endsWith(".webp") ? "image/webp" : p.endsWith(".jpg") ? "image/jpeg" : "image/png";
              return { bytes: new Uint8Array(bytes), contentType: ct };
            }
            return baseDeps.fetchBytes(url);
          },
        }
      );

      const hostedUrls = rehost.images.map((i) => i.url ?? "");
      if (!rehost.complete || hostedUrls.some((u) => !u || u.startsWith("file://"))) {
        console.error(`⚠️ Pages 배포 실패 (${target.label}): ${rehost.failures.join("; ")}`);
        continue;
      }

      const nextHtml = insertThreePhotos(postRes.content, hostedUrls, target.shots);
      const patched = await blogger.patchPostContent(target.postId, nextHtml);
      if (!patched.ok) {
        console.error(`⚠️ Blogger 패치 실패 (${target.label}): ${patched.error}`);
        continue;
      }

      completed += 1;
      console.log(`✅ 완료 (${completed}/${targets.length}): ${target.label} — 3장 배포 및 삽입`);
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }

  console.log(`\n🎉 총 ${completed}/${targets.length}편 음식 실사 AI 3장 보강 완료!`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
