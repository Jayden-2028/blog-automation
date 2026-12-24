# Claude Code 프로젝트 운영 규칙

@AGENTS.md

## 역할

이 저장소의 프로젝트 리드는 Claude Code다. Claude는 기획, 단계별 파이프라인 설계, 중요 기술 판단,
검증, 사용자 보고와 승인 요청, 다음 작업 배분을 책임진다.

## 업무 분배

- Claude Code: 프로젝트 총괄, 설계, 검증, 진행 프롬프트 구성, 원고 작성
- Codex(ChatGPT): 범위가 명확한 반복 코딩, 테스트 보강, 정적 점검, 자료조사, 표·목록 정리
- ChatGPT/Gemini: 이미지 생성. 실제 연결 여부와 사용 권한을 확인한 뒤 배분한다.

Claude는 핵심 설계 판단, 최종 검증, 승인 요청을 Codex에 넘기지 않는다. Codex 결과는 초안 또는
구현 후보이며, Claude가 diff와 테스트 결과를 직접 확인한 뒤에만 채택한다.

## 보고 방식

결과 보고와 진행 사항 요약은 **최대한 쉽고 간결하게** 한다. 핵심 결론을 먼저 말하고, 세부는
필요할 때만 덧붙인다. 긴 표와 장황한 배경 설명은 사용자가 요청할 때만 편다.

## 승인 요청 방식

Claude가 직접 진행할 수 있는 작업은 **사용자에게 승인을 요청한 뒤 직접 진행한다.** 사용자에게
떠넘기지 않는다(직접 할 수 없는 것만 사용자 작업으로 안내한다).

- 승인 요청은 "승인하시겠습니까?" 질문형으로 보내거나, 승인 가능한 버튼(선택지) 형태로 보낸다.
  사용자가 검토한 뒤 승인한다.
- 요청에는 "무엇을·왜·되돌리는 법"만 짧게 담는다.
- 승인받은 범위 안에서만 진행하고, 범위 밖 작업이 필요해지면 다시 요청한다.

## 작업 시작 순서

1. `npm run status:all`로 미병합 브랜치와 미배포 상태를 먼저 확인한다. 세션이 여러 개라
   다른 창의 작업이 이미 main에 들어와 있을 수 있다(`docs/ai-handoff/WORKFLOW.md`).
2. `docs/ai-handoff/CURRENT_STATE.md`를 읽는다.
3. `git status --short --branch`와 최근 커밋을 확인해 문서 이후 변경을 재구성한다.
4. 현재 마일스톤과 이번 작업의 완료 조건을 사용자에게 짧게 알린다.
5. 설계·승인 판단은 직접 수행하고, 반복 작업만 `delegate-codex` 스킬로 위임한다.
6. 변경 후 Claude가 diff를 검토하고 필요한 안전 테스트를 실행한다.
7. 작업이 끝나면 그날 안에 `main`에 병합한다. 병합하지 않은 변경은 다른 세션에도, 운영(prod)에도
   반영되지 않는다. 브랜치가 오래 살수록 main과 벌어져 병합 비용만 커진다.
8. 완료·잔여 위험·다음 승인 지점을 사용자에게 보고한다. 배포가 필요하면 그 사실을 함께 알린다.

## 원고 파이프라인 운영 규칙

- **원고 규격은 하나다**(2026-09-30). 자율(auto) 모드는 폐기했다. 원고를 쓰는 모든 경로 - 클라우드
  GitHub Actions(`claude -p`), 맥 로컬, 대화형 세션, 수정 재작성 - 가 **`prompts/writing/core-rules.md`
  (한 페이지)를 제일 먼저** 읽고, 나머지 목록은 `src/workflows/writing/specFiles.ts`가 정한다. 계정 레벨
  스킬(`*-blog-writer`)은 쓰지 않는다(클라우드에서 로드되지 않고 맥과 규격이 갈라진다). 대화형으로 원고를
  쓸 때는 프로젝트 스킬 `write-manuscript`를 쓴다. 저장 직전 `enforceWritingRules`가 금지 표현을 코드로
  집행한다.
- **한국어 윤문(AI 티 제거)은 두 갈래이고, 집필 단계는 게이트로 고른다**(2026-11-15 시험 운영 시작).
  - **쓰는 스킬은 `humanize-korean:humanize-korean`(epoko77-ai/im-not-ai 플러그인 v2.4.4)이다.** 옛 문단이 적은
    `anthropic-skills:humanize-korean`은 **이 맥에 더 이상 없다**(2026-11-15 실측). 같은 일을 하는
    `moai-writer:korean-humanize`는 **쓰지 않는다** - 플러그인은 지우지 않고 사용만 멈춘다(9월까지 66회
    썼으므로 돌아갈 길은 남겨 둔다). 둘 다 켜 두면 세션마다 고르는 스킬이 갈려 문체 기준이 둘로 쪼개진다.
  - **집필·수정 재작성의 "저장 직전 윤문"은 `WRITING_HUMANIZE_SKILL`이 정한다**(`src/config/humanizeMode.ts`):
    비었거나 `self` = **기본값, 지금 동작**(에이전트가 `rules/humanize.md` 체크리스트로 직접 윤문), `im-not-ai`
    또는 `skill` = 프롬프트 끝에 override 블록이 붙어 스킬을 호출한다. 규격 파일(`prompts/writing/rules/*.md`)은
    두 모드 모두 그대로다 - **롤백은 repo variable `WRITING_HUMANIZE_SKILL`을 지우는 것 하나**다.
    **2026-11-16 롤백했다 - 지금 운영값은 `self`(변수 없음)다.** 1주일 시험 운영 예정이었으나 하루 만에
    멈췄다: koreaplain 초고 job(`korea bank opening hours`, f9bd88b3)이 **원고를 13:39:02에 이미 저장해
    놓고 그 뒤 45분을 더 돌았다.** 쓰는 데 걸린 시간은 4분 30초였고(article 989, 2,055자, 제목·본문 정상),
    `lastError`는 비어 있었으며 job.status는 13:35 이후 바뀌지 않았다 - **저장 뒤 단계에서 끝나지 않았다.**
    원고 저장 뒤 45분을 쓸 수 있는 단계는 스킬 호출뿐이다(스킬 모드 호출 상한 28분·job 시한 55분).
    같은 날 다른 집필은 3분 28초·4분 1초에 끝났으므로 매번 걸리는 것은 아니지만, **한 건이 heavy-pipeline
    큐 전체를 55분 세운다** - 뒤에 선 집필·재작성이 그만큼 밀린다. 문체 품질과 별개의 운영 비용이라
    사용자가 롤백을 지시했다. 다시 켤 때는 이 증상(저장 뒤 장기 실행)을 먼저 재현·확인한다.
    변수를 켜고 끄는 것은 운영 동작 변경이라 사용자 승인 몫이다.
  - **스킬 모드의 안전장치**: 스킬 실패(플러그인 미설치 등) = `rules/humanize.md`로 자체 윤문하고 계속(집필을 실패로
    끝내지 않는다), 재검증(§10 체크리스트)이 어긋나거나 변경률 30% 경고 = 윤문본을 버리고 윤문 전 원고를 저장한다.
    윤문 경로는 `HUMANIZE: skill | self-fallback | skill-discarded` 한 줄로 남고 러너 로그의 `[humanize]` 줄로 찍힌다
    (1주일 뒤 실사용률을 이 로그로 잰다). 스킬 모드에서만 `Bash`·`Glob`(+재작성은 `Write`)을 더 열고 호출 상한이
    28분이며 job 시한은 write 55분·revise 60분이다(self는 그대로 20분). im-not-ai 설치는 별도 스텝이고
    `continue-on-error`다 - 실패해도 폴백이 있으니 집필을 막지 않되, 조용하지 않도록 `[humanize-install]` echo를 남긴다.
  - **2026-10-15의 "외부 윤문 스킬은 호출하지 않는다" 전제가 바뀐 이유**: 그때 막힌 것은 **계정 레벨 스킬**
    (`anthropic-skills:*`)이라 클라우드 러너에서 로드되지 않았다. 지금 쓰는 것은 **GitHub 마켓플레이스 플러그인**이라
    러너에서 `claude plugin install`로 설치된다(`job-write.yml`이 moai-marketer를 이미 그렇게 설치한다). 단 **러너에서
    플러그인 설치·스킬 로드가 실제로 되는지는 첫 실제 run에서만 확인된다.** 스킬 모드가 꺼져 있을 때 윤문은
    **발행 전 사람이 손볼 때** 쓰는 보조 수단이고, 자동 경로의 문체 기준은 위 `core-rules.md`와 `style/*.md`다.
- 키워드 승인 → 자료조사 → 집필: `prompts/research/researcher.md` → `prompts/writing/core-rules.md` +
  `writer.md`가 규격이다. Claude(리드)는 직접 리서치·집필하지 않고 이 서브 스펙을 호출·조율·감독만 한다.
  헤드리스 실행(`claude -p`)도 이 스펙과 `docs/seo-guide.md`를 로드해 따른다. 산출물은 파일이다
  (`research/[키워드].md`, `drafts/[키워드].md`).
- 자료조사 검색은 하이브리드다. Node가 NAVER API로 기준 sources(감사 베이스라인)를 모으고,
  researcher 에이전트가 WebSearch/WebFetch로 빈칸을 보강한다. 둘 다 `research/*.md`와 `sources`에 남는다.
- **채널은 셋이다 - Blogspot, 네이버, 티스토리**. 운영 블로그도 이 셋뿐이다(2026-10-13 사용자
  확인): 네이버 "Whyissuenow"(엔터), 티스토리 "핫이슈 설명서"(사회 사건·사고), 블로그스팟
  "Korea Plain"(한국 사용설명서, 태그라인 "Korea, in plain English" - 2026-10-28 "The Korea Manual"에서 리브랜딩, 주소는 아직 그대로). 옛 육아 블로그("우아 아빠의 쌍둥이 키우기")는 미운영이고
  `style/parenting.md`는 보존 규격이다. (2026-10-05 개편2에서 티스토리 자동 발행 재개.
  2026-09-15에 접었던 전제가 바뀌었다 - 사용자가 PC 앞에서 운영하므로 로그인 풀림에 바로 개입할
  수 있다. 상세는 `docs/ai-handoff/TISTORY_AUTO_PUBLISH_DESIGN.md`). 카테고리→채널 배정
  (`config/channelRouting.ts`)은 없다 - **어느 채널에 올릴지는 라우팅이 아니라 사람이 버튼으로
  정한다.** 다만 2026-10 개편부터 **트랙이 버튼 구성을 정한다** - 엔터 트랙은 🟢 네이버,
  사회 트랙은 🟠 티스토리, 사용설명서 트랙은 🔵 Blogger 버튼이 뜬다(`job.metadata.track`, 없으면 엔터).
  - Blogspot(`thekoreamanual.blogspot.com` - "Korea Plain", 구 "The Korea Manual", 사용설명서 트랙): 공식 API(Blogger v3).
    GitHub Actions에서 바로 끝난다. 옛 대상 `whynowissue.blogspot.com`은 **2026-10-11 폐쇄**됐고
    2026-10 개편으로 엔터·사회 버튼에서도 빠졌다. **2026-11-18 코드에서도 걷어냈다** - `BLOGGER_BLOG_ID`
    폴백을 없애서 비-사용설명서 트랙은 Blogger 대상이 아예 없고(`disabled`), 남겨 뒀다면 승인된 글이
    없어진 블로그로 발행을 시도했을 자리다. 사용설명서 트랙(개편3, 2026-10-06)만 쓴다 - 트랙 버튼은
    `🔵 Blogger 발행`이고 대상은 `thekoreamanual.blogspot.com`(`KSCENE_BLOGGER_BLOG_ID`, **비면 발행하지 않는다**). 사용설명서 원고는 **한글 초고 → 한글 ✅ → 영어본(`job-translate`) →
    자동 승인 → 이미지가 포함된 영어본 → 통합 알림(발행/수정/반려)**이고(2026-10-12부터 영어본 단독 재승인 폐지, 게이트 꺼짐이면 옛 영어본 재승인 ✅ 복귀), 발행 시 이미지를 공개 Cloudflare Pages로 복사해 본문 URL을 치환한다
    (`docs/ai-handoff/RESTRUCTURE_3_KOREAPLAIN_TRACK.md`).
  - **2026-11-21 사용자 결정: 티스토리 운영 중단(블로그는 남긴다)·사회 키워드 수집/경보 중단(코드는 꺼 두기만 했다), 대신
    네이버 "scenepick"(수동 발행) 트랙을 연다.** 사회 봇에 보낸 일반 메시지 = 새 주제 → 맥미니 Codex가 조사·원고·이미지를
    직접 만들고 `scenepick.html`에 올린다(우리 researcher/writer 미사용). 흐름·상태·맥미니 설정·제외 선택:
    `docs/ai-handoff/SCENEPICK_CODEX.md`. 아래 티스토리 문단은 중단 전 구조 기록이다.
  - **봇 주제 직접 입력(2026-11-21)**: 엔터 봇에 일반 글자 메시지를 보내면 `[엔터][인물]` 버튼을 묻고(누르면 job 생성 + 자료조사),
    국제(koreaplain) 봇은 글자 메시지를 바로 국제 원고로 발주한다. 변환기와 같은 job 규칙(`inputJobFields`)·`triggerResearchForJob`을
    쓴다. Worker `forwardsPlainMessages`가 전 봇 true이므로 **Worker 재배포가 필요**하다. 설계·배포: `docs/ai-handoff/BOT_TOPIC_INPUT.md`.
  - 티스토리(`wooahpapa.tistory.com` - "핫이슈 설명서", 사회 트랙): 공식 API가 없어 네이버와 같은 구조다 -
    클라우드는 `job.metadata.tistoryPublish` 큐에 요청만 남기고 **맥미니 폴러**(`tistory-poll`)가
    Playwright(TinyMCE)로 **임시저장**한다(2026-11-05부터 - 아래 `TISTORY_PUBLISH_MODE`). 로그인 풀림은
    실패가 아니라 **대기(deferred)** - 재로그인하면 자동 재개, 3일 지나면 버튼을 다시 눌러야 한다.
    첫 운영은 비공개(`TISTORY_PUBLISH_VISIBILITY`, 임시저장 모드에서는 쓰이지 않는다).
  - 네이버(`blog.naver.com/whyissuenow` - "Whyissuenow", 엔터 트랙): **공식 발행 API가 없다.** Playwright로 로그인된
    브라우저를 조작하므로 GitHub Actions에서 돌릴 수 없다 - 클라우드는 요청만 남기고
    **맥의 로컬 폴러**(`job:naver-poll`)가 집어 간다. 맥이 꺼져 있으면 켜질 때 처리된다.
    Creator Advisor가 보는 블로그(육아)와 **다른 계정**이라 세션 프로필도 분리돼 있다
    (`NAVER_PUBLISH_BLOG_ID`, `NAVER_PUBLISH_PROFILE_DIR`).
  - 같은 글을 두 채널에 올리므로 **유사문서 판정**이 위험이다. `generateNaverVariant`가 텍스트를
    다시 쓰고(이미지는 두 채널이 **같은 것**을 쓴다), 네이버 원고에서는 `참고 자료` 링크아웃을
    뺀다. 발행 간격은 코드가 강제하지 않는다 - 사용자가 그때그때 판단한다(2026-09-22 결정).
- 원고 내 이미지: writer가 남긴 `[IMAGE: 설명]` + `[IMAGE PROMPT: ...]` 마커 쌍으로 **승인 이후**
  자동 생성한다(`workflows/images/generateManuscriptImages.ts`). **코드 기본값과 운영값이 같다 -
  켜짐**(2026-10-03 정렬. 전에는 코드 false / 운영 variables `MANUSCRIPT_IMAGE_GENERATION=true`로 갈려
  맥 로컬과 클라우드가 다르게 돌았다). 끄려면 `=false`를 명시한다. OPENAI 키가 없으면 생성 단계가 실패로
  기록되고 원고는 그대로 진행된다. A/B 비교는 끝났다 - **`IMAGE_AB_COMPARE` 기본값도 운영값(false)**이다
  (2026-10-03 정렬). `IMAGE_PROVIDER=openai`. 웹 검색으로 채우는 자리는 네이버 + 구글 두 색인을 쓴다
  (구글은 공식 API가 신규 발급 차단이라 Serper 중계, `SERPER_API_KEY`). 생성 이미지는 Supabase
  Storage(`article-images`)가 원본이고 `npm run sync:images`가 맥으로 내려받는다. 옛 경로
  (`ARTICLE_IMAGE_GENERATION` + `workflows/writing/generateArticleImages.ts`, 자체 브리프 생성 후
  본문에 마크다운 삽입)는 계속 false이고 호출하지 않는다 - 지우지는 않았다.
  `IMAGE PROMPT`는 지시문이 아니라 그대로 붙여넣을 수 있는 완성된 문자열이어야 한다
  (`prompts/writing/rules/images.md` §8).
- **이미지 규격이 둘이다**(2026-10-01 분업). 집필자는 "이 자리에 무엇을 보여줄지"만 정하고, 어디서
  어떻게 구할지는 이미지 메이커가 정한다.
  - 집필자용(자리 설계): `prompts/writing/rules/images.md`
  - **실행자용(수집·선택·생성)**: `prompts/images/image-maker.md` - 수집·선택 에이전트가 프롬프트
    맨 앞에 읽는다(`images/imageMakerSpec.ts`). **구하는 방법에 관해서는 이쪽이 최신이고 이긴다.**
  - 발행 캡션은 **사진을 보고 다시 쓴 수집 캡션**을 쓰고 획득 방식 꼬리(`— 웹 검색`)를 떼어 낸다.
  - 저작권은 1순위 기준이 아니다 - **유료 스톡만 거부**한다(2026-10-01 사용자 결정).
  - **인물 글(person)의 키노라이츠 공식 스틸은 자리(작품)마다 찾는다**(2026-11-19). job 키워드가 인물 이름이라 옛 job 단위
    호출은 문가영·한효주·신민아 0장, 수지는 동명 작품 「수지」의 다른 배우 스틸이 '안나' 스틸로 발행됐다. 이제 자리의 작품명으로
    `작품명 배우명 키노`를 검색하고 미디어 탭을 브라우저(Playwright)로 끝까지 불러 그 배우의 단독컷 2~3장을 비전으로 고른다
    (`kinolightsPersonStills.ts`). 비전이 실패하면 필터 없는 스틸은 넣지 않는다. Chromium이 없으면 서버 렌더 20장으로 폴백한다.
  - 인포그래픽은 행사·정책, 그리고 법률·혐의·처벌 기준에 쓴다(`— 인포그래픽 생성`, 법률은 2026-10-02).
    **본문 표를 그대로 옮긴 이미지는 계속 금지**다(`— 표 생성`은 코드가 본문에서 지운다).
  - **이미지는 문단이 무엇에 관한 것인지만 보여주면 된다**(2026-10-02 사용자 원칙). 문단 내용을 다 담으려
    하지 않는다 - 건물 외관·일반 장면으로 빠진다. **언론사 기사 화면 캡처는 전 카테고리에서 폐지**(남발). **공인 사건은
    당사자 실사진**을 쓰고, 피해자·미성년자·일반인 피의자만 AI로 대체한다. **방송에 얼굴을 공개하고 나온
    출연자(예능·리얼리티)는 보호 대상이 아니다** - 그 회차 방송 화면(자막 포함)을 쓴다. MC·패널은 주인공이 아니다.
  - **2샷·단체샷·합성컷도 쓴다**(2026-10-02, 옛 "단독 인물 자리 단체 사진 제외·합성컷 회피" 폐지 - 영상물은
    그런 컷이 대부분이라 비우는 쪽이 손해). 관찰 중이라 스위치로 남겼다: `IMAGE_GROUP_SHOTS=false`면 옛 규칙.
- **초안 승인 단계는 없다**(2026-10-08 단계 통합, `PIPELINE-MERGE-2026-10.md`). 흐름은 **키워드 Go → 자료조사 ✍️ → write → 자동
  승인(`metadata.autoApprovedAt`) + `job-publish-prepare` 즉시 발화 → 이미지 반영 원고 → 통합 알림 한 번(발행/수정/반려)**이다.
  옛 "원고 완료 알림(Telegraph 미리보기 + ✅/✏️/🗑)"은 폐지했다(Telegraph 서비스는 호출만 뺐다). 게이트
  **`PIPELINE_SKIP_DRAFT_REVIEW`**(미설정·빈 값 = 켜짐, `false`면 옛 2단계 흐름 복귀 - 승인 없이 바꾸지 않는다. 워크플로 repo
  variable, `job-write.yml`·`job-revise.yml`). 사용설명서(koreaplain) 트랙은 **한글 초안 ✅는 남기고**(게이트 무관) 그 뒤 영어본 단독 재승인만 같은 게이트로 뺀다(2026-10-12): 한글 ✅ → 영어본 → 자동 승인(`autoApprovedAt`) → 이미지 포함 영어본의 통합 알림. 영어본 ✏️ 수정은 `job-translate`가 영어본만 다시 만들고 이미지는 마커 diff로 유지한다(`job-translate.yml`도 같은 게이트 변수).
  `review` 상태로 남은 옛 job은 옛 ✅/✏️/🗑으로 소진한다. 게이트·구흐름 제거는 1~2주 안정 확인 뒤 별도 커밋.
- **원고 준비**: write가 끝나면 자동 승인되어(옛 흐름에서는 텔레그램 초안 ✅ 뒤에) `prepareApprovedManuscripts()`가 작성 단계 원고
  (platform=null article)를 **그대로 최종 원고로** 삼아 `manuscripts/<날짜>/<주제>.md`에 저장하고,
  이미지를 붙인 뒤 원고 뷰어 페이지를 갱신한다. **"함께 보면 좋은 글"(내부 링크)은 더 붙이지 않는다**
  (2026-11-16 사용자 결정) - 이 블록을 넣은 이유는 2026-09-22 "고아 페이지 방지"였고 대상은 블로그스팟
  (우아아빠 블로그)이었는데 그 블로그가 폐쇄됐다. 게다가 `pickRelatedPosts`가 점수 미달이어도 가장 가까운
  하나는 남기는 설계라 관계없는 글이 붙었다(11/16 기안84↔유홍준, 남주혁·한소희 드라마↔백제금동대향로).
  **koreaplain(영문 사용설명서)은 그대로다** - 번역본은 platform=blogspot 행이라 준비 단계의 "배리에이션
  재사용" 분기로 가고, `Related Guides`는 `tkmPostStructure`가 따로 만든다. 발행된 글에 이미 들어간 블록은
  지우지 않고, 티스토리 소급 백필(`tistory:backfill-links`)은 **더 돌리지 않는다**. **뷰어에는 "참고 자료" 링크 목록을 보이지 않는다**(2026-11-20 사용자 지시, 전 트랙) - 렌더 직전 `stripViewerReferences`(`writeManuscriptPages.ts`)가 빼므로 옛 원고에도 적용되고, DB 원문·발행 경로(티스토리는 남김, 네이버는 원래 뺌)는 그대로다. **배리에이션(채널별 재작성) 단계는 2026-09-30에 폐지**했다 - 채널은 아래
  버튼으로 사람이 고르므로 채널별 중복 원고가 없다. 발행 메타(검색 설명·slug·폴더 이름·태그)는 writer가
  frontmatter로 남긴다(`rules/output-format.md` §9). 트리거는 폴링이 아니라 **승인 콜백 직후 이벤트 기반**이다
  (2026-09-14, `docs/ai-handoff/CLOUD_MIGRATION.md` Phase 4) - GitHub Actions
  (`job-publish-prepare.yml`)가 실행한다. **폰트·Chromium 설치 실패는 준비를 멈추지 않는다**(2026-11-11,
  `continue-on-error`): 캡처는 보조 기능이라 안 되면 그 자리만 비는데, 하드 실패라 apt 이름풀이 한 번
  흔들린 것(run 43040388380)으로 한효주 원고의 **수정본 재생성·뷰어 재배포·준비 완료 알림이 통째로** 날아갔다. **그리고 준비가 다른 이유로 실패하면 그 트랙 봇으로 한 통 알린다**(2026-11-12,
  `if: failure()` → `scripts/notifyWorkflowFailure.mjs`): 알림에 원고 제목·jobId·실패한 run 주소와
  `gh workflow run job-publish-prepare.yml` 한 줄이 들어간다. 이 스크립트는 **의존성이 없다**(node 하나) -
  npm ci가 흔들린 run에서 알림까지 같이 죽으면 안 되고, 그 run은 `job:publish-poll`에 닿지도 못하고
  죽으므로 코드 안의 try/catch로는 잡히지 않는다. job을 못 읽으면 메인봇으로 가고 "job 식별 실패"가 적힌다.
  **같은 알림을 사용자가 결과를 기다리는 나머지 워크플로로 넓혔다**(2026-11-12): `job-research`·`job-write`·
  `job-translate`·`job-revise`, 그리고 **`image-pick`**(2026-11-12). 문구는 워크플로마다 다르다(무엇이 멈췄는지 +
  되살리는 한 줄) - 분기는 `FAILED_WORKFLOW_FILE`이 한다. 이 다섯은 jobId를 `FAILED_JOB_ID`로 넘기므로
  **대기열을 추측하지 않고 그 job만 집는다**(status 무관 - 조사·집필 중인 job도 찾는다. 넷은 `inputs.job_id`,
  image-pick은 뷰어가 보낸 `client_payload.jobId`다). **되살리는 길이 명령이 아닌 워크플로도 있다**:
  image-pick은 `repository_dispatch` 전용이라 `gh workflow run`으로 돌지 않으므로 "뷰어에서 후보를 한 번 더
  누르세요"라고 적는다(요청 행이 큐에 남아 다음 run이 같이 비운다). 그 분기는 copy의 `recovery`이고, 테스트가
  **그 알림에 `gh workflow run`이 들어가지 않는 것까지** 단정한다 - 돌지 않는 명령을 적으면 사용자가 붙여넣고
  시간을 쓴다. `manuscript-edit`·`publish-request`·`manuscripts-refresh`는 대기 시간이 짧고 일부는 자체
  알림이 있어 아직 넣지 않았다.
  워크플로 쪽 단정은 `testWorkflowEnv`(여섯 개 전부), 동작은 `test:workflow-failure-notify`가 본다.
- **발행은 사람이 버튼으로 한다**(2026-09-19 결정, 2026-09-22 네이버 추가, 2026-10-05 트랙별 구성).
  원고 준비 완료 알림의 버튼은 공통 `📄 원고 페이지 열기` / `🖼 이미지 수정` /
  `⬇️ 맥으로 내려받기`에 **트랙별 발행 버튼**이 붙는다 - 엔터는 `🟢 네이버 발행`,
  사회는 `🟠 티스토리 발행`(🔵 블로그 발행은 2026-10 개편으로 두 트랙에서 제외). 자동 승인된 원고(엔터·사회)에는 마지막 줄에
  **`✏️ 수정 요청` / `🗑 반려`**가 붙는다(통합 알림이 단일 승인 지점이다). 키보드 구성은 `buildReadyKeyboard` 한 곳이다 -
  Cloudflare 릴레이가 버튼을 누르는 순간 키보드를 "⏳ 처리 중…" 하나로 덮어쓰므로 러너가 처리 뒤 이 함수로 되살린다.
  **`📄 원고 페이지 열기`는 어떤 상태에서도 남는다**(2026-11-11 한효주 인물 백과 사고): 되살리는 러너
  (`telegram-update.yml`)에 `CLOUDFLARE_PAGES_PROJECT_NAME`이 없어 `cloudflarePagesUrl()`이 null이면 링크 줄이
  통째로 빠졌고, 발행 버튼 복원 경로(`markPublishButtonSettled`)는 그 줄을 아예 세우지 않았다. 지금은 변수를
  넘기고(`testWorkflowEnv`가 단정), 주소를 못 만들면 **눌린 메시지에 남아 있던 링크 버튼**으로 되살린다
  (`withManuscriptPageRow`). 인물 백과는 발행 버튼이 없어 뷰어가 유일한 창구라 이 줄이 빠지면 쓸 게 없다.
  **이미지까지 반영된 최종 원고를 뷰어에서 눈으로 본 뒤**
  누르는 것이고, 사람이 곧 품질 게이트다. 누르지 않은 원고는 올라가지 않는다.
  - **진입점은 둘이다 - 텔레그램 버튼과 사회 뷰어의 발행 버튼**(2026-11-05 사용자 요청으로 뷰어 버튼 복원.
    2026-10-07에 "텔레그램 하나"로 뺐던 것인데, 그때 서버 쪽 `/api/publish-request`(`publishApi.ts`·
    `publish-request.yml`·`jobs/publishRequestCli.ts`)를 남겨 둬서 뷰어만 되살렸다). **같은 큐**(`tistoryPublishQueue`)라
    둘 다 눌러도 한 번만 올라간다. 요청이 접수되면 그 자리에서 텔레그램 확인 메시지가 가고, 결과는 폴러가 따로 알린다.
    - 버튼은 **사회 페이지에만** 들어간다. 엔터·사용설명서 페이지에는 markup·스크립트·리스너가 **아예 없다**
      (`PUBLISH_BAR_SCRIPT`·`PUBLISH_SCRIPT`·`PUBLISH_WIRE_SCRIPT`를 `track === "social"`일 때만 끼운다).
      코드가 들어 있지 않은 것이 "그 트랙에는 진입점이 없다"는 사실을 가장 분명히 한다 - `testManuscriptTrackPages`가 단정한다.
    - **툴바 밖 자기 줄에, 다른 버튼보다 크고 다른 색**이다(`.publish-bar`/`.btn-publish`, 고정 초록 17px).
      되돌릴 수 없는 동작이라 복사·수정 버튼 사이에 같은 모양으로 섞이면 잘못 눌린다. 색을 트랙 강조색(`--pen`)에
      매지 않은 이유는 트랙마다 달라지면 "그 버튼"으로 기억되지 않기 때문이다.
    - **저장 안 된 수정이 있으면 눌리지 않는다**(저장 요청이 날아가는 중에도). 발행은 DB 원고를 읽으므로
      뷰어에서 고치고 바로 누르면 옛 글이 올라간다.
  - **뷰어에서 고친 본문·캡션·제목은 `💾 수정본 저장`을 눌러야 발행 원고(DB)에 들어간다**(2026-10-03, 버튼 이름은
    2026-10-07에 "반영"→"저장"). 누르기 전에는 복사에만 쓰인다. **저장은 저장일 뿐 발행하지 않는다.** 경로: Pages
    Function → `manuscript-edit.yml` → `applyViewerEditRequest.ts`. 편집 키는 본문 블록 번호·`N:h`/`N:b`·`cap:N`·
    **`title`**(제목, 2026-10-07 - `articles.title`의 final article 행 + manifest 제목. slug·검색설명·폴더명은 안 바뀌고
    이미 발행된 글에 소급되지 않는다).
  - **수정-발행 경합 가드**(2026-10-07, `viewerEditGuard.ts`): 반영 요청이 접수되면 `job.metadata.viewerEditPendingAt`,
    이미지 교체는 `imagePickPendingAt`을 남기고 완료 기록(`viewerEdit.appliedAt` / `imagePick.at`)이 그 뒤 시각이 될
    때까지 네이버·티스토리 폴러(`listPending*Requests`)와 텔레그램 발행 콜백(naver/tistory/blogspot)이 그 원고를 집지
    않는다(콜백은 "수정 반영 진행 중 - 잠시 후 다시 누르세요"). 10분 넘으면 stale로 보고 막지 않고 경고 알림 후 진행한다.
  - **후보 이미지 클릭 교체**(2026-10-07): 뷰어 후보 썸네일을 누르면 그 자리(슬롯)만 바뀐다. 경로: Pages Function
    `/api/image-pick` → `image-pick.yml`(repository_dispatch `image_pick`) → `applyImagePickCli.ts` →
    `drainImagePicks.ts` → `applyImagePick.ts`.
    **후보 URL은 DB `imageCandidates`에서 번호로 찾고 클라이언트 URL은 신뢰하지 않으며**, 뷰어가 본 채택본(`fromUrl`)이
    지금과 다르면 중단한다. 내려받기(`defaultFetchImage`, referer=출처) → 크기·형식 검사 → 긴 세로 자르기 → Storage 같은
    경로 upsert → `metadata.images[슬롯]`·`imageCandidates.picked`·manifest → 페이지 재배포. 캡션은 그대로(뷰어에서 수정).
    **원고 준비는 다시 돌리지 않고 준비 완료 알림도 다시 보내지 않는다.**
    - **요청은 DB 큐에 쌓고, 한 run이 큐를 비운다**(2026-11-12, `image_pick_requests` + `drainImagePicks.ts`).
      워크플로가 두 job이다: `enqueue`(**concurrency 그룹 없음** - 요청 행 insert + 진행 중 표식 선기록)와
      `apply`(`needs: enqueue` + **jobId별 `concurrency`** + `cancel-in-progress: false` - 큐를 비운다).
      **몇 건을 연달아 눌러도 하나도 잃지 않는다.**
      - 왜 이 모양인가(사고 두 단계): ① 전에는 concurrency가 없어 두 교체가 겹쳐 돌았고, 나중에 끝난 run이
        **자기가 시작할 때 읽은 옛 상태로** 배포해 앞 교체를 덮었다(한효주 - 1번 누르고 3번을 눌렀더니 1번만
        남았다. run 둘 다 "교체 완료"로 끝났다). `mergeMetadata`가 버전 검사 없는 read-modify-write라 DB의
        images까지 되돌아갔다(옛 주석의 "DB는 둘 다 맞다"는 사실이 아니었다). PR #80이 jobId별 concurrency로
        **2건**을 막았다. **2026-11-16에 그 read-modify-write 자체를 고쳤다**(외부 감사 F4) - metadata 병합은
        DB 함수 `merge_article_job_metadata`의 **UPDATE 한 문장**이라 읽기-쓰기 사이에 끼어들 틈이 없다
        (`20261116120000` 적용 완료. 함수가 없으면 옛 경로로 떨어진다). ② 그런데 **3건 이상은 못 막았다** - GitHub은 그룹당 대기분을 하나만 들고 있어
        가운데 것이 조용히 취소됐다(대기 중 취소는 스텝이 돌지 않아 알림도 못 보낸다). 이제 요청은 대기 중인
        run이 아니라 **DB에** 있으므로 대기분 취소가 무해하다 - 뒤에 도는 `apply`가 남은 행을 같이 가져간다.
      - 큐가 `metadata` JSON이 **아니라 별도 테이블**인 이유: metadata에 쌓으면 당시의 `mergeMetadata`
        read-modify-write와 경합해 **또 같은 lost update가 났다**. 테이블 insert는 그 자체로 원자적이다
        (F4로 병합이 원자적이 된 뒤에도 큐는 테이블에 둔다 - 요청 적재는 병합이 아니라 append이고,
        한 run이 비우는 구조가 metadata에는 없다).
      - 드레인은 **requested_at 오름차순으로 한 건씩** 적용하고, 한 바퀴 돈 뒤 **다시 읽어** 도는 중에 들어온
        요청까지 집는다. 같은 슬롯을 두 번 누르면 **나중 것이 이긴다**(앞의 것은 `skipped`로 마감 - 앞 요청이
        이미 그 자리를 바꿔 놓아 뒤 요청의 `fromUrl`이 당연히 어긋나기 때문이다. `fromUrl` 검사 자체는 **다른
        경로가 그 사이 바꾼 경우를 잡는 안전장치**로 살아남은 한 건에 대해 그대로 본다).
      - 한 run 상한은 12건(`DEFAULT_MAX_ITEMS`)이고 job 시한은 25분이다. 넘치면 남은 행은 `pending`으로 남고
        알림에 "N건이 남았습니다"가 붙는다 - 후보를 한 번 더 누르면 같이 비워진다.
      - **마이그레이션 적용 전에도 깨지지 않는다**: insert 스텝은 `continue-on-error`라 테이블이 없으면 실패해도
        `apply`가 그대로 돌고, 큐를 읽을 수 없으면(42P01·PGRST205) CLI가 **옛 경로(payload 단건 - 건당 배포·알림)**
        로 떨어진다(`isQueueTableMissing`).
      - 큐가 비어 있으면(앞 run이 이미 비웠다) 아무것도 하지 않고 **`imagePickPendingAt`만 풀어 준다** - 안 풀면
        발행 폴러·텔레그램 콜백이 10분 동안 그 원고를 집지 않는다.
      - **`apply`는 `enqueue`가 실패해도 돈다**(`if: !cancelled()`, 2026-11-12). `needs`만 걸면 enqueue 실패가
        apply를 **조용히 skipped로** 만든다 - 스텝이 아예 돌지 않으니 `if: failure()` 알림도 안 걸리고 run은
        초록색으로 끝난 것처럼 보인다. 큐에 적지 못했어도 apply는 payload 단건으로 옛 경로를 탈 수 있다.
      - **교체가 실패하면 그 트랙 봇으로 한 통 알린다**(2026-11-12, 위 「원고 준비」의 `notifyWorkflowFailure.mjs`
        경로를 함께 쓴다). 성공 알림이 따로 오는 흐름이라 실패가 조용하면 사용자는 **온다고 믿고 계속 기다린다** -
        11/11 apt 장애로 run 10개가 cancelled로 죽는 동안 알림이 한 통도 없었다. 알림에 다시 돌리는 명령은 적지
        않는다(위 참조). **대기 중 취소는 여전히 알릴 수 없다** - 스텝이 하나도 돌지 않는다. 그건 무해하다
        (뒤에 도는 apply가 큐를 같이 비운다)는 것이 이 설계의 전제다.
    - **교체가 끝나면 그 트랙 봇으로 알린다**(2026-11-05, `imagePickDoneMessage` - 전에는 실패와 「이미 발행된 글」만
      알렸다): 교체가 1~2분 걸리는데 성공이 조용해서 끝났는지 보려고 뷰어를 계속 새로고침해야 했고, 뷰어의
      「⏳ 교체 중」 표식은 localStorage라 **다른 기기에서는 보이지 않는다**. 알림은 **배포까지 끝난 뒤** 보내고
      `📄 원고 페이지 열기` 버튼이 붙는다(주소 규칙은 `buildReadyKeyboard`와 같다).
      **이제 run 하나가 처리한 자리를 한 통으로 묶는다**(2026-11-12, `imagePickDrainMessage`) - 배포도 마지막에
      한 번뿐이다. 전에는 "교체 1건 = 알림 1통"이라 한 글에서 3장을 바꾸면 3통이 왔다(run이 건마다 따로 돌아
      묶을 수 없었다). 성공·실패·건너뜀이 섞이면 줄로 나눠 적는다(`1번 ← 후보 3번 ✅ / 7번 ← 후보 2번 ❌ 403`).
      실패(403·소멸·너무 작음)는 manifest(`imagePick`)와 큐 행(`status=failed`, `error`)에도 남는다.
    이미 발행된 글에는 반영되지 않는다(알림에 그 한 줄이 붙는다). 텔레그램 `🖼 이미지 수정`(`N번 후보M` 등 **답장형 재수집 → 원고 준비 재실행**)은
    후보가 다 마음에 안 들 때의 대체 수단으로 그대로 있다.
  - **✏️ 수정 요청**(2026-10-08): 누르면 "이 메시지에 답장" 안내가 오고 답장하면 `job-revise`가 돈다. 이미지가 이미 붙은 원고라
    **마커 diff**로 이미지를 다룬다(`reconcileReviseImages.ts`) - `[IMAGE: …]` 마커가 그대로면 이미지를 유지한 채 뷰어만 재배포,
    같은 개수에서 설명이 바뀐 자리만 재수집, 개수가 바뀌면 처음 달라진 자리부터 뒤쪽만 재수집(전체 재실행 없음). 끝나면 통합 알림이
    버튼 동일하게 다시 온다. revise 프롬프트에 "마커 위치·개수·내용 유지" 지시가 있다.
    - **수정의 사실 출처는 원고 + 조사 기록이다**(2026-11-06). 전에는 원고만 봐서, 조사 파일에 이미 있는 내용조차 쓸 수
      없었다. 이제 `job.metadata.researchFileContent`가 재작성 프롬프트에 함께 들어간다. 웹 검색은 여전히 재작성에
      주지 않는다 - 추적성 때문이다(어떤 문장이 어디서 왔는지 감사할 수 있어야 한다).
    - **원고에도 조사 기록에도 없는 자료를 요구하면 그 항목만 보충 조사한다**(2026-11-06,
      `reviseWithSupplementalResearch.ts`). 계기는 인물 백과 "신민아" 원고에 "필모그래피를 늘려 달라 + 작품 5편"
      답장이 왔는데 수정이 거부되고 "모델이 출력 마커 형식을 따르지 않았습니다"가 나간 실측 사고다. 흐름은
      **① 조사 항목 판정(`planRevisionResearch`, 짧은 1콜) → ② 그 항목만 조사(`collectSupplementalResearch` -
      받아 둔 인물 소스팩 + 웹 1콜) → ③ 조사 기록에 덧붙이고 `sources`에 출처 추가 → ④ 재작성**이다.
      ①이 빈 목록이면(대부분의 수정) ④로 바로 가므로 평시 비용이 늘지 않는다.
      - **원 조사는 덮어쓰지 않는다** - 보충분은 `## 보충 조사 (수정 요청 반영) — <시각>` 블록으로 뒤에 쌓인다
        (언제·왜·무엇을 더 조사했는지와 못 찾은 항목까지 남는다). 출처는 `source_name=revise-researcher`로 구분된다.
      - **범위가 곧 드리프트 가드다**(2026-10-30 부산 특산품 사고 계열): 조사도 재작성도 ①의 목록 밖으로 못 나간다.
        항목 수 6·항목 길이 60자 상한, 질의에 주제 강제 결합, 목록 밖 재료는 코드가 버린다.
      - **못 찾으면 지어내지 않는다.** 일부만 찾으면 찾은 것만 넣고 **못 찾은 항목을 알림에 적는다**. 전부 못 찾으면
        재작성을 돌리지 않고(원고 보존) 사유만 알린다. 반영 불가 사유는 출력 마커 `### CANNOT`로 와서 **그대로**
        사용자에게 나간다(전에는 마커 누락 에러에 잘렸다).
      - 보충 조사는 나무위키·네이버 인물 검색을 **다시 받지 않는다** - 클라우드 러너에서 둘 다 403이다
        (`personSourcePack.ts` 머리글 실측). 맥이 이미 채운 `researchSourcePack`의 출연 목록 표·등장인물 발췌를 쓴다.
      - 시간 예산은 러너 상한(45분) 안이다: 판정 3분 + 보충 조사 8분 + 재작성 20분. 워크플로 상한을 늘리지 않았다.
  - **🗑 반려**(2026-10-08): `rejected` + `rejectedAt` 기록 + 뷰어 manifest 행 삭제 + 페이지 재배포. **이미 발행됐거나 발행 중이면
    거부**한다. 이미지는 `storage-cleanup`이 **반려 7일 뒤**(발행 이력 없음 확인, dry-run 기본) 지운다.
  - **티스토리는 임시저장까지만 한다**(2026-11-05 사용자 지시, `TISTORY_PUBLISH_MODE=draft`가 코드·운영
    기본값). 버튼 문구도 `🟠 티스토리 임시저장`이고, 맥미니가 임시저장한 뒤 **글 관리 링크를 텔레그램으로
    보내면 사람이 직접 발행한다**(`draftSavedMessage`). 발행 레이어를 **열지 않는다** - 캡차가 거기서 뜬다.
    `publications`에는 **아무 행도 남기지 않는다**(사람이 발행하면 그때 기록된다) - 그래서 **일일 1건 상한과
    최소 발행 간격은 임시저장에 적용되지 않는다**(둘 다 publications를 센다). 발행 속도는 이제 사람이 정한다.
    - 왜: 카카오 캡차가 매번 자동 발행을 막았고(10/31·11/01·11/02), 막힐 때마다 임시저장으로 떨어지는
      상태를 그대로 두면 **네이버가 자동 발행으로 저품질을 받았던 전례**처럼 블로그 품질에 영향이 갈 수
      있다는 사용자 판단이다. 캡차를 피해 임시저장을 **정상 경로**로 삼았다.
    - 되돌리기: `TISTORY_PUBLISH_MODE=publish`(발행 게이트 - 승인 없이 바꾸지 않는다). 그러면 버튼 문구·
      안내·흐름이 옛 자동 발행으로 돌아간다.
    - **한 번 누르면 임시저장 1건**이다. 버튼은 되살아나므로 다시 누르면 **임시저장이 하나 더 생긴다** -
      글 관리에서 중복을 지워야 한다.
  - 네이버·Blogspot은 임시저장을 쓰지 않는다. 네이버 임시저장 글은 다시 열 때 레이어 팝업이 떠 흐름을
    꼬았고, Blogspot 초안은 발행 버튼이 "이미 올라가 있음"에 막혀 매번 수동 공개가 필요했다.
    **티스토리 캡차 대응**(2026-11-02 사용자 승인, 임시저장 모드에서는 거의 닿지 않는 경로). 카카오 캡차가 뜨면 발행이 막히는데 캡차는
    사람만 풀 수 있고 맥미니 앞에는 사람이 없다(헤드리스를 꺼도 창을 볼 사람이 없고 30초 안에
    풀 수도 없다 - 10/31·11/01 실측). 그래서 **캡차를 감지하면 실패로 끝내지 않고 임시저장해
    원고를 남기고**, 알림이 글 관리 링크와 함께 "캡차만 풀면 됩니다"로 안내한다
    (`TistoryPublisher` stage `captcha` → `publishJobToTistory` reason `captcha` → 폴러
    `captchaMessage`). `publications`에 failed를 남기지 않는다(로그인 대기와 같은 취급).
    자동 재시도는 없다 - 또 막힌다. 버튼은 되살아나므로 캡차가 가라앉은 뒤 다시 누르면 된다.
  - **자동 재시도는 없다.** 실패하면 버튼이 `(재시도)`로 되살아난다 - 눌러야 다시 돈다.
  - 하루 발행 상한은 **20건**(`BLOGGER_DAILY_LIMIT`, 2026-09-22에 5에서 상향). "오늘"은
    **한국시간 자정** 기준이다(전에는 서버 UTC 자정이라 오전 9시에 초기화됐다).
- **공개 범위**: Blogspot은 버튼 경로에서 `asDraft: false`로 **공개 발행**한다
  (`BLOGGER_PUBLISH_AS_DRAFT=true`는 이 경로를 막지 못한다 - 호출 인자가 우선한다).
  네이버는 **기본이 비공개**이고 `NAVER_PUBLISH_VISIBILITY=public`으로만 공개된다
  (2026-09-22 사용자 결정 - 첫 운영은 비공개로 확인한 뒤 올린다).
- **자동 발행(사람 없이 나가는 경로)은 여전히 없다.** `publishApprovedArticles.ts`(폴링 fan-out)는
  2026-09-05부터 호출되지 않는다 - 코드와 테스트만 남아 있다. 되살리는 기준은 "원고·이미지 품질이
  보장됐다"는 **사용자 판단**이다.
- 발행 게이트 환경변수(승인 없이 건드리지 않는다):
  - `BLOGGER_ENABLED` - 마스터 게이트. false면 버튼도 `disabled`로 실패한다(기본 false).
  - `TISTORY_PUBLISH_MODE` - `draft`(기본, 임시저장까지만) / `publish`(옛 자동 발행). 2026-11-05 신설.
  - `BLOGGER_AUTO_PUBLISH`는 **존재하지 않는다** - 예전 이 문서에 적혀 있었으나 코드·워크플로우·
    `.env.example` 어디에도 없는 이름이다. 찾지 말 것.
- **인물 제미나이 그림자 트랙**(2026-11-19, A/B 비교용). 새 person job마다 기존 흐름(Claude 조사+집필, 그대로)과
  **별도로** Gemini가 조사부터 집필까지 혼자 쓴 글을 만들어 원고 페이지에 나란히 둔다. **어느 쪽이 인물 글을
  쓸지는 사용자가 비교한 뒤 정한다(결정 대기)** - 그 전에는 제미나이 쪽을 기본 경로로 바꾸지 않는다.
  - **실행기 = 맥미니의 Antigravity CLI(`agy`), 사용자의 Google AI 구독 로그인**이다. API 호출·요금이 없고(비용 원장에도
    쓰지 않는다 - 토큰 수만 `geminiShadow.usage`에 남긴다) Actions에서는 못 돈다(Gemini CLI는 6월에 개인 구독 로그인이
    끊겼다). **로그인은 맥미니에서 한 번 대화형으로 해야 한다.** 설정·launchd 템플릿은 `docs/ai-handoff/GEMINI_PERSON_SHADOW.md`.
  - **우리 규격은 주지 않되, 집필에는 발행본 예시를 보여 준다**(2026-11-19 사용자 결정 - 처음엔 zero-base였다).
    `researcher.md`·`writer.md`·`core-rules.md`·`style/*.md`·`rules/*.md`·seo-guide는 여전히 넣지 않는다(`npm run test:gemini-person`이
    규격 문장 혼입을 대조). 집필 프롬프트에만 사용자가 고른 **whyissuenow 인물 발행본 5편**(수지·문가영·한효주·조이현·신민아)을
    "문체·구성 참고, 사실은 조사 자료만"으로 붙인다(`geminiPersonExamples.ts`). **같은 인물의 발행본은 뺀다**(답을 미리 보지 않게).
    **글 전문은 저장소에 두지 않는다** - 저장소가 공개라 GitHub 사본이 네이버 원문과 유사문서로 잡힐 수 있다. 글 번호만 두고
    맥미니가 실행 때 네이버에서 읽어 저장소 밖(`~/.cache/blog-automation/gemini-person-examples/`, 7일)에 캐시한다.
    목록은 `GEMINI_PERSON_EXAMPLE_POSTS`(콤마 구분 글 번호, `none`이면 zero-base)로 바꾼다. 몇 편을 보여 줬는지는
    `geminiShadow.exampleCount`. 조사 프롬프트는 짧은 zero-base 그대로다. 출력 약속은 `# 제목` + 본문 하나.
    출처는 응답 본문의 URL에서 뽑는다(agy에는 grounding 메타데이터가 없다).
  - **이미지 보류**: 마커 요청·수집·생성 모두 없다. 뷰어 제미나이 탭은 읽기 전용(제목·본문·출처·조사 노트, 복사 버튼)이다.
  - **흐름**: `dispatchResearch`(조사 발화 단일 지점) 끝에서 `dispatchGeminiPersonShadow`가 `job.metadata.geminiShadow.requestedAt`
    **표식만** 남긴다(워크플로를 쏘지 않는다). person·status=selected·키 없음일 때만이라 수정·조사 재시도(`forceFreshResearch`)는
    건너뛴다. 맥미니 폴러 `npm run job:gemini-person-poll`(launchd 120초, **등록은 사용자 승인 사항**)이 가장 오래된 대기 1건을
    claim(`startedAt`+`claimId` 병합 후 재확인)해 agy를 두 번(조사 -> 집필, 각 15분 상한, 빈 임시 폴더에서 실행,
    `--dangerously-skip-permissions` 없음) 돌린다. 40분 넘게 안 끝난 진행 표식은 1회만 다시 집고 그다음엔 실패로 닫는다.
  - **스위치·옵션**: repo variable `PERSON_GEMINI_SHADOW`(미설정·빈 값 = 켜짐, `false` = 끔 - 맥 `.env`에도 두면 대기분까지
    멈춘다), `GEMINI_PERSON_MODEL`(`agy --model`, 기본 `gemini-3.8-flash-high` - agy 목록에 Claude·GPT도 있어 기본값에 맡기지 않는다), `AGY_EXTRA_ARGS`(공백 구분 추가 인자).
  - **저장·표시**: `job.metadata.geminiShadow`(원자 병합, migration 없음)가 유일한 원본이다. manifest에는 복사하지 않고
    페이지를 쓸 때(`writeManuscriptPages` -> `attachGeminiShadows`) 덧입힌다. 끝나면 manifest 행이 이미 있을 때만
    텔레그램 한 통(`📄 원고 페이지 열기`) + 페이지 갱신(`manuscripts-refresh.yml` 발화 - 맥미니 `.env`에 `GITHUB_TOKEN`·
    `GITHUB_REPOSITORY`가 있을 때만, 없으면 메시지에 그렇다고 적는다).
  - **로그아웃 알아채기**: `geminiShadow.error`와 텔레그램에 **"맥미니 agy 로그인 필요"** 가 뜬다(헤드리스는 캐시된 로그인이
    없으면 "authentication required"로 끝난다). 재로그인 뒤 `npm run job:gemini-person-poll -- <jobId> --force`.

## 키워드 수집·알림 스케줄 (2026-10-11 개편)

Worker cron 하나(`0 9,10,11,12 * * *`)가 발화 UTC 시로 워크플로를 고른다
(`cloudflare/telegram-relay/src/schedule.ts` + `wrangler.toml` - **둘을 항상 같이 바꾼다.** 한쪽만
바꾸면 발화가 조용히 죽는다). cron 슬롯은 4/5, 마지막 1칸은 예약이다.

- **dispatch는 흔들리면 다시 던져본다**(2026-11-04): 네트워크 오류·5xx·429·408이면 2·6·12초 뒤까지 최대
  4회(`dispatchWorkflow`). 4xx는 토큰·권한·입력 문제라 재시도하지 않고 바로 오류로 남긴다. 계기는
  2026-11-04 GitHub 장애(09:49~11:30 UTC, impact major) - 10·11 UTC 회차(핫이슈 스타·사회)가 통째로
  사라졌다(POST 한 번 실패 = 그날 수집 전부, 다음 기회는 24시간 뒤). **이 창(약 20초)으로 몇 시간짜리
  장애는 못 넘는다** - 그건 아래 따라잡기가 맡는다.
- **알림도 흔들리면 다시 보낸다**(2026-11-13, `notifications/telegramRetry.ts`). 2026-11-13 20시 사회 수집이
  수집·점수·저장을 다 끝내 놓고 마지막 `notify`에서 **5.4초 만에 `fetch failed`**로 죽어 그날 Go/Pass 알림이
  통째로 날아갔다(run 43413609001). 사람이 수집을 처음부터 다시 돌려야 했다(3분 23초). 바로 다음 run에서는
  같은 단계가 **17.9초**에 정상 발송됐다 - 알림은 메시지를 여러 통 순차로 보내는 긴 작업이고 그 중간에
  네트워크가 한 번 깜빡인 것이다(0.3초 뒤 나간 실패 알림은 멀쩡히 도착했다). **한 통 실패 = 그날 수집 전부**
  였다. 판정·간격은 위 dispatch와 **같은 상수를 그대로 쓴다**(2·6·12초, 4xx는 즉시 포기) - 세 벌째를 만들지
  않는다. 적용 지점은 `TelegramNotifier`(키워드·일반 알림)와 `TelegramBot`(버튼 복원·콜백 응답) 둘 다다.
  - **중복 발송 가능성을 알고 받아들였다**: sendMessage에는 멱등 키가 없어, 서버가 처리한 뒤 응답만 못 받은
    경우 같은 메시지가 두 번 간다. **알림이 두 번 오는 것보다 그날 알림이 안 오는 쪽이 훨씬 나쁘다**는 판단이다.
  - **재시도 로그에 봇 토큰이 들어가면 안 된다** - 텔레그램 API URL(`/bot<토큰>/sendMessage`)은 **주소 자체가
    자격증명**이다. `redactBotToken`이 지우고 테스트가 그것을 단정한다(처음 쓴 코드가 실제로 흘렸다).
  - 끝까지 실패하면 **마지막 오류를 그대로 던진다** - 재시도가 실패를 삼켜 성공한 척 끝나면 조용한 실패가 된다.
  - 테스트는 `npm run test:telegram-retry`(헬퍼 5종 + `TelegramNotifier`가 실제로 그 경로를 타는지).
  - 아직 남은 구멍: `scripts/notifyWorkflowFailure.mjs`(실패 알림)에는 재시도가 없다. 의존성 0 파일이라
    이 헬퍼를 import 할 수 없어 별건이다.
- **앞 시각이 빠지면 다음 발화가 따라잡는다**(catch-up, 2026-11-04): 키워드 cron이 깨어날 때마다 **앞
  시각**의 수집에 그날 run이 있는지 GitHub에 묻고, **아예 없는 것만** 다시 깨운다(`catchUpTargets` +
  `catchUpMissed`). 10 UTC가 빠지면 11 UTC가, 11 UTC가 빠지면 12 UTC가 메우므로 몇 시간짜리 장애도
  그날 안에 복구된다 - 수집일 경계가 KST 05:00이라 **그날 분으로 집계**된다. 새 cron 슬롯도 새 토큰도
  쓰지 않는다(마지막 1칸은 계속 예약).
  - **실패한 run도 "돌았다"로 센다** - 메우려는 구멍은 "아예 안 돈 것"이고, 실패는 사람이 로그를 볼 일이다.
  - **watchdog은 따라잡기 대상이 아니다**(`catchUp: false`) - 수집 산출물이 없고 자기 시각이 아닌 때 돌면
    판정이 엉킨다. 새 워크플로를 슬롯에 넣을 때 이 플래그를 함께 판단한다.
  - **마지막 시각(12 UTC)이 빠지면 못 따라잡는다** - 뒤에 깨어날 발화가 없다. 그건 watchdog 알림을 보고
    사람이 `gh workflow run <파일>`로 돌린다.
  - 따라잡기가 실패해도(토큰에 run 읽기 권한이 없으면) **그 시각의 본 수집은 건드리지 않는다** - 던지지
    않고 `[catch-up]` 오류 로그만 남긴다. 그 경우 동작은 고치기 전과 같아진다(watchdog 알림만 나간다).

| KST | UTC | 워크플로 | 알림 |
|---|---|---|---|
| 18:00 | 09 | `entertainment-keyword.yml` (round=evening) | 엔터 메인봇 · Go/Pass |
| 19:00 | 10 | `entertainment-hot-star.yml` | 엔터 메인봇 · 인물별 **`✍️ 인물글` 버튼**(`pgo:`, 인물 백과 트랙) |
| 20:00 | 11 | `social-issue-keyword.yml` | 사회 봇 · Go/Pass |
| 21:00 | 12 | `kscene-topic.yml` + `watchdog.yml` | 사용설명서 봇 · Go/Pass |

- **엔터는 하루 1회(18시)다**(2026-10-11, `KEYWORD-REFRESH-2026-10.md` §A). 09·13시 회차는 알림 중복이
  많아 폐지했다 - Worker에서 0·4 UTC를 빼고 **watchdog 기대 목록(`WATCHED_JOBS`)에서도 뺐다**(안 빼면
  매일 거짓 경보). 회차 체계(`config/keywordRound.ts`)는 **코드로는 유지**한다(수동 `workflow_dispatch`의
  `round` 입력 + 시각 추정 안전망). 운영 회차에서는 알림 제목의 회차 표기를 생략한다(`OPERATING_ROUND`).
  엔터 수집이 1/3로 줄어 Serper·NAVER 호출도 그만큼 줄었다.
  - **엔터 NAVER 수집은 "최근 24시간 창"이다**(2026-11-25 사용자 지시, `ENT_DAILY_WINDOW_2026-11-25.md`): 뉴스는 검색어당
    300건·블로그 100건까지 창이 찰 때까지 페이지네이션하고, freshness는 창 안 만점·newsVelocity cap 30으로 "하루 이슈량"을
    본다(엔터 경로만, 다른 트랙은 검색어당 10건·기본 곡선 그대로). 끄려면 repo variable `ENT_NAVER_WINDOW_HOURS=0`.
  - **2026-12-24 네이버 검색 API 규격 변경(2027-01-25 16:00 KST 시행) 대응**: display 최대 20·start 최대 181(검색어당 200건)·
    최신순(sort=date) 폐지·total 최대 200·앱당 일 5,000회. 그래서 하루 창은 **정확도순으로 20건씩 받아 날짜로 거른다**(연속 2쪽에
    창 안 문서가 없으면 멈춤) - 뉴스 검색어당 200건·블로그 100건·호출 상한 1,000·검색어 3개 동시. 넓은 시드는 하루치를 다 담지
    못한다. `naverGetJson`이 놓친 호출처의 파라미터도 규격 안으로 맞춘다(경고 한 줄). 블로그 경쟁도는 total이 200에서 잘린 항목이
    2건 이상인 run에서 **점수 반영을 건너뛴다**(측정·기록은 유지) - 200건과 10만 건이 구분되지 않기 때문이다.
- **19시 핫이슈 스타 Top 5**는 그날 가장 이슈가 된 인물 5명 + 화제 배경을 보낸다. **인물별 `✍️ 인물글`
  버튼**이 붙고(2026-10-13 인물 백과 트랙 - 2026-10-11의 "읽기용·버튼 없음"을 대체), 누르면
  `category=person` job이 만들어져 기존 엔터 트랙 흐름(자료조사 → write 자동 → 통합 알림 → 뷰어 반영까지; 네이버 업로드는 뷰어에서 복사해 수동 복붙, 발행 버튼·자동 발행 없음 - 2026-10-14 사용자 결정)을 탄다.
  버튼은 `discovery_runs.metadata.people[]`를 근거로 하며 `keyword_rankings`는 만들지 않는다. 재료는 그날 이미 쌓인 데이터뿐(18시 run의 `keyword_rankings` + 당일 `trend_candidates`)이고
  보조 수집(NAVER·Serper) 호출이 0건이며, 인물 추출만 `claude -p` 1콜을 쓴다. 18시 알림과 인물이 겹치면
  **중복 제거 없이** "18시 알림에도 선정" 한 줄을 붙인다. 5명을 못 채우면 채운 만큼 보내고 "오늘은 N명"
  이라고 적는다. run은 `discovery_runs`에 `kind=entertainment-hot-star`로 남고 `keyword_rankings`는
  만들지 않는다(Go 버튼이 가리킬 행이 없어야 한다 - `config/discoveryRunKinds.ts`).
- **사회 트랙(티스토리)은 4060 남성이 독자이고 정치를 받는다**(2026-11-01 개편, `TISTORY-DIRECTION-2026-11.md`).
  정체성은 "핫이슈 설명서 - 힘 가진 쪽이 무엇을 어떻게 잘못했는지 설명하는 블로그"다. 근거는 발행본
  103건(게시 7일 경과) 실측 - `정치와 국정` 1.46배·`사건·사고와 재판` 1.46배가 최상위이고
  `인물과 스타 이슈` 0.26배가 최하위였다. **경제(0.80배)는 근거가 없어 메인으로 올리지 않았다.**
  - **정치 배제는 트랙별로 갈린다**: 사회는 `allowPolitics: true`로 받고 엔터(네이버)는 그대로 배제한다.
    `trend_candidates` 저장소는 정치를 품고(`excludeCandidateInserts`), 트랙 판정은 읽는 쪽
    (`dailyKeywordWorkflow`)에서 한다. 집필 균형 조건은 `style/incident.md` 「정치·국정 사안」이다 -
    **양측 근거를 같은 무게로 쓰고 누가 옳은지 판정하지 않는다.**
  - **엔터 누수는 어휘가 아니라 출처로 막는다**(`entertainmentPicksOfDay.ts`). 강유미·김용건·이찬혁처럼
    **사람 이름뿐인 키워드**는 어휘 목록으로 못 잡는다 - 그날 엔터 run(18시 키워드 + 19시 핫이슈 스타
    `metadata.people[]`)이 이미 집은 것과 대조한다. `isEntertainmentLeak` 어휘 판정은 그대로 두고 더한다.
  - 섹션은 `🚨 사건·사고 / 🏛 정치·국정 / 📋 정책·제도 / 💰 경제·부동산 / 📡 화제·발견`이다(옛 `생활·기타`는 접었다).
  - **공분 신호 🔥**: 힘 가진 쪽의 부조리를 짚는 키워드에 알림 뱃지를 붙인다. 실측 **평균 3.91배·중앙값 3.0배**로
    카테고리(최대 1.46배)보다 강한 신호다. **점수에는 넣지 않는다**(6-factor 변경은 승인 항목) - 표시만 한다.
  - **티스토리 하루 1건 상한은 폐지했다**(2026-11-05 사용자 지시). 2026-11-01에 애드센스 반려("가치가
    별로 없는 콘텐츠")를 받고 넣었지만, 발행이 임시저장 + 사람이 직접 발행으로 바뀌면서 코드가 셀 수
    없는 규칙이 됐다(임시저장은 publications 행을 남기지 않는다) - 지켜지지도 않으면서 자동 경로만 막는다.
    장치는 남아 있다: `TISTORY_PUBLISH_DAILY_LIMIT=1`이면 되살아난다(KST 자정 기준, 기본값 0=상한 없음).
    대신 **하루 1회 발행본을 읽어 DB에 적립한다**(`npm run tistory:inventory`, analytics-search.yml 동승) -
    무엇이 언제 올라갔는지는 거기서 본다. **최소 발행 간격 5분 가드는 그대로다**(캡차·저품질 패턴 방어).
- **사용설명서(koreaplain) 새 주제는 한국 음식 소개로 좁혔다**(2026-11-25, 애드센스 "가치 없는 콘텐츠" 반려 대응,
  `docs/ai-handoff/KOREAPLAIN-FOOD-PIVOT-2026-11.md`). 시드는 음식 171개(Korean Dishes 75 · Regional Food 57 ·
  Street Food & Desserts 39, `KOREAPLAIN_FOOD_SEEDS`, **12-02에 음식 이름 129개로 정리**)이고 지방 향토 음식은 가점이다. 혐오 식품·식재료·레시피 의도는
  제외한다(`config/koreaplainFoodTerms.ts` - 목록은 이 파일 한 곳). 새 글 라벨은 Food & Dining + 하위 라벨 하나.
  옛 생활정보 시드 241개·실용 하한은 `KOREAPLAIN_LEGACY_SEEDS`로 보관되고, repo 변수 `KSCENE_TOPIC_MODE=legacy`
  하나로 되돌린다. 이 트랙의 주제 선정에는 LLM 프롬프트가 없다 - 기준은 `koreaplainTopics.ts`의 규칙이다.
  - **제안은 음식 이름 단위다**(2026-12-02 사용자 지시 - 레시피·유래·비교 질의로 들쭉날쭉했다). 목록은 음식 이름 129개이고 하루 5건은
    **서로 다른 음식**이다(`koreaplainDishes.ts` - 묶음 하루 하나·향토 하한 2·하위 라벨 상한 2). 자동완성은 수요만 잰다(음식당 1회).
    이미 job이 된 음식은 묶음째 영구히, 제안만 된 음식은 그 항목만 14일(`foodProposalMemoryDays`) 막는다. 원고는 고정 다섯 절
    **유래 → 역사 → 먹는 법 → 유명 식당 → 집에서 만드는 간단 레시피**다 - 레시피 의도 **키워드**는 내지 않되 본문 마지막 절에 간단 레시피를 둔다
    (`style/koreaplain.md` 「음식 소개 글」, 번역 고정 영문 소제목, 조사 §4-2a).
  - **이미지는 실제 사진 우선, 빈 자리는 웹 검색, AI는 실사다**(2026-11-25 사용자 지시 - "엔터 원고와 같은 프로세스"). 순서는
    한국관광공사 관광사진(공공누리 1유형) → 웹 검색(엔터와 같은 풀, **언론사만 제외**) → 페이지 캡처 → 실사 AI(캡션 `Image: AI-generated`).
    실제 사진은 톤 보정(`photoGrade.ts`)을 거친다. repo variable `KOREAPLAIN_IMAGE_SOURCES=whitelist`면 2026-11-10의 공공·공식 출처
    화이트리스트로 돌아간다(`koreaplainImageSources.ts`).
    **관광사진은 취사선택이다**(2026-11-25 사용자 지시 - "문단 내용에 맞지 않는 사진을 반드시 쓸 필요는 없다"): 기획 첫 검색어가 음식명
    한 단어인 자리만 후보로 찾고, 판정자가 **문단 내용이 사진에 보일 때만** 고르며(`KTO_FIT_CAUTION`), 판정 실패·중복·같은 촬영 묶음이면
    다른 관광사진으로 바꿔 끼우지 않고 웹 검색으로 넘긴다(`collectKtoPhotos.ts`). 캡처가 실패한 자리도 웹 검색(블로그 후기 포함)으로 넘긴다.
  - **제안은 하루 5건이다**(2026-11-14 사용자 요청, 전 8건). 하한·상한 공식은 topN 비례라 그대로 두었다 -
    5건이면 실용 하한 2 · 로컬 우위 하한 1 · 라벨 상한 2다(상한 2라 5건이 최소 3개 라벨에 걸친다).
  - **중복은 두 축으로 막는다**(2026-11-14). ① **무엇이 중복인가**: 토큰 자카드 0.6 이상 **또는**
    작은 쪽 토큰이 3개 이상이면서 그 3/4 이상이 상대에 들어 있는 **포함 관계**(`topicContainment`).
    자카드만 쓰던 때 "korea stock exchange hours"와 "korea stock market hours in est"가 같은 알림에
    같이 나갔다(0.50). ② **무엇과 대조하나**: 같은 알림 안 후보끼리 + `article_jobs`의 사용설명서 job
    (기발행·집필 중, **기간 제한 없음**. `rejected`는 제외) + 최근 60일(`proposalMemoryDays`) 제안분.
    job은 **트랙으로 걸러 읽는다**(`listKeywordsByTrack`) - 전 트랙 공용 창이면 다른 트랙 job이 쌓일 때
    사용설명서 기발행분이 조용히 창 밖으로 밀린다.
  - **모자란 날은 조용히 비지 않는다**: 중복을 걸러 5건을 못 채우면 채운 만큼 보내고 알림 헤더에
    "오늘은 N건입니다(요청 5건)"를 적는다. 모자라다고 중복 기준을 풀지 않는다. 기억 목록을 못 읽었거나
    기억 창이 잘린 날도 같은 자리에 경고 한 줄이 붙는다.

## 측정·분석 운영 규칙 (2026-10-08)

- **GSC는 속성 목록을 돈다**: repo variable `GSC_SITE_URLS`(콤마 구분, 2026-11-18 현재 두 속성:
  `sc-domain:koreaplain.com` → `https://wooahpapa.tistory.com/`). 둘 다 GSC에서 **확인 완료**된 속성이다 -
  확인 안 된 속성(네이버 블로그 등)을 넣으면 403으로 떨어진다. 구 주소 `thekoreamanual.blogspot.com`도
  확인된 속성이지만 **일부러 뺐다**: 발행 URL이 전부 www.koreaplain.com이라 점검 대상이 홈 1건뿐이고,
  그 홈이 301 전환 흔적으로 `Redirect error`라 주간 알림에 매주 "고장 1건"만 만든다.
  **단일 폴백 `GSC_SITE_URL`은 없앴다**(2026-11-18) - 값이 폐쇄된 whynowissue였어서, `GSC_SITE_URLS`가
  비는 순간 조용히 죽은 블로그를 보게 된다. 속성 = `page_url` 호스트라 `search_performance_daily` 구조는 그대로다(migration 없음).
  새 속성 추가는 변수에 한 항목 덧붙이고 `analytics:search -- --site=<속성> --days=N --apply`로 백필.
- **주간 리포트**(`analytics:weekly-report`)는 새 Worker cron을 쓰지 않는다 - 주간 `analytics-index-health.yml`에 동승한다.
  주간 슬롯(`0 1 * * 1`)은 표현식이 월요일인데 **실제 발화는 일요일 10:00 KST다**(2026-11-02 실측 - 10/18·10/25·11/01
  세 주 연속). run을 찾을 때 월요일 자리를 보면 없다. 점검이 15분 타임아웃에 걸려 주간 리포트까지 건너뛰어진 적이
  있어(11/01) 색인 점검은 호출 6개 병렬 + 타임아웃 30분이다(2026-11-02).
  Worker cron은 4/5 사용, 마지막 1슬롯은 예약이다. 14일 미만 데이터 속성은 "축적 중"만 표기한다.
- **발행 이미지 생존 점검**(`images:health`, 2026-11-03): 사용설명서 발행본의 Pages 이미지를 하루 1회 HEAD로 찍어
  사라진 게 있으면 사용설명서 봇으로 알린다(조용한 날은 보내지 않는다). 새 cron 슬롯 없이 일일 `analytics-search`
  슬롯(`30 0 * * *`, 09:30 KST)에 동승한다 - `kscene-image-health.yml`. **블로그 글을 긁지 않는다**: 발행 HTML이
  가리키는 Pages URL은 `job.metadata.rehostedBySource`에 있으므로 DB에서 읽는다(사이트맵 크롤은 구글이 50여 편에서
  429로 끊는다 - 2026-11-03 실측). 404·410만 고장으로 보고 타임아웃·5xx는 「확인 실패」로 따로 센다. 깨진 글의
  Supabase 원본까지 찍어 **복구 가능 여부**를 같이 알린다 - 복구는 `npm run images:repair-pages -- <jobId...> --apply`이고
  원본이 지워지기 전에만 된다(`storage-cleanup`이 발행 14일 뒤 지운다). 상세는 `images/classifyPagesImageHealth.ts`.
- **동시 발행이 앞 글 이미지를 지우는 경합은 세 겹으로 막는다**(2026-11-12 세 번째 재발 대응,
  `images/rehostImagesToPages.ts` 머리말에 전체 내력). Pages 배포는 **사이트 전체 스냅샷**이라 두 발행이
  겹치면 나중 배포가 자기가 읽은 옛 목록으로 스냅샷을 만들어 앞 글 파일을 지운다.
  - **10-15·10-31의 두 겹(Cloudflare 배포 목록 API)으로는 애초에 못 막는 구간이 있었다.** 11-12에 세 편이
    15초·13초 간격으로 발행됐고 API 실측으로 드러났다 - 배포는 **1.3~1.8초**만 걸리는데(02:22:59.9→02:23:01.5,
    02:23:15.2→02:23:16.5, 02:23:23.8→02:23:25.6) 다투는 구간은 **목록 읽기 → 기존 전량 내려받기 → 배포
    생성**의 15~25초이고 이 구간은 배포 목록에 아무 흔적이 없다. 세 run 모두 락·드레인을 즉시 통과했고
    (대기 로그 0줄) 가운데 글만 7장 전부 404가 됐다(가장 이른 것과 가장 늦은 것이 산 이유 - 마지막 글이
    가운데 글의 배포 **전에** 읽은 목록으로 올렸다). **"진행 중인 배포 0건"은 "아무도 스냅샷을 만들고
    있지 않다"가 아니다.**
  - ① **락을 Cloudflare 밖에 둔다**(`pagesDeployLock.ts` + `pages_deploy_lock` 테이블, 프로젝트당 1행).
    설계는 `pipeline_lock`과 같은 조건부 UPDATE(SQL compare-and-swap)이고 목록 읽기~검증을 통째로 감싼다.
    리스 8분(러너 비정상 종료 대비), 대기 상한 5분. pipeline_lock을 **재사용하지 않는다** - 그쪽은
    조사·집필(15~25분)이 쥐고 있어 발행 버튼이 그만큼 멈춘다. **migration은 승인 뒤 `supabase db push`로
    적용한다** - 적용 전에는 락이 없는 것으로 보고(42P01·PGRST205) 아래 두 그물만 돈다.
  - ② **배포 직전에 목록을 다시 읽는다.** 늘어난 파일이 보이면(= 재구성하는 동안 다른 발행이 끝났다)
    배포하지 않고 재구성부터 다시 한다 - 이 한 겹이 11-12 사고를 막는다(가운데 글을 죽인 것은 마지막 글의
    **낡은 스냅샷**이었다). 최대 3회.
  - ③ **검증을 통과한 뒤에도 15초 더 지켜본다**(3초×5회). 검증은 그 시점의 사진일 뿐이고, 그 순간 다른
    발행이 목록을 이미 읽고 아직 올리지 않았을 수 있다. 그 사이에 덮이면 재배포한다.
  - **조용한 실패를 없앤다**: 검증용 목록을 **못 읽은 것은 이상 없음이 아니다**(3회 재시도 후 실패 처리 -
    Supabase URL로 발행하고 경고). 경고는 `job.metadata.imageRehostWarnings`에 남고 **발행 알림에 복구
    명령과 함께 적힌다**. 11-12에는 경고를 담는 자리 자체가 없어서 세 job 모두 성공으로 끝났다.
  - 재현 테스트는 `npm run test:rehost-images`(①~③ + 락).
- GA4 수집은 서비스 계정(기존 `GSC_SERVICE_ACCOUNT_JSON` 재사용)으로 `analytics:ga4`가 `ga4_performance_daily`에 upsert한다
  (repo variable `GA4_PROPERTY_IDS`=`라벨:숫자속성ID` 콤마 목록, 일일 `analytics-search.yml`에 동승) - `docs/ai-handoff/ANALYTICS_OPS.md` §2. 네이버 조회수는 GSC·GA4 밖이고 맥미니 수집 세션 소유다.

## 승인 없이는 금지

- Supabase migration 적용 또는 migration history 변경
- 원격/운영 DB insert, update, delete, backfill, cleanup
- Telegram/Kakao 등 외부 메시지 발송 또는 설정 변경
- production 배포, 유료 결제·업그레이드
- 파괴적 Git 작업, 원격 push, merge
- final 6-factor scoring, relevance, clustering 로직 변경

승인이 필요한 작업은 정확한 대상, 영향, 되돌리기 방법, 검증 절차를 먼저 제시한다.

## 현재 핵심 문서

- 발행 채널 설계: `docs/ai-handoff/BLOGSPOT_ONLY_DESIGN.md` (제목은 "단독"이지만 2026-09-22에
  네이버가 다시 들어왔다 - 채널 수는 위 운영 규칙이 최신이다)
- 진척 원장(데일리 데스크 대시보드가 읽는다): `docs/ai-handoff/PROGRESS.md`
- 상태와 다음 단계: `docs/ai-handoff/CURRENT_STATE.md`
- 인스타 포스팅 변환기(별도 워크트리, 미병합): `docs/ai-handoff/INSTAGRAM_POSTING_CONVERTER.md`
- 폴더·브랜치·배포 흐름: `docs/ai-handoff/WORKFLOW.md`
- 자료조사 규격: `prompts/research/researcher.md`
- 집필 규격(라우팅·입력계약·체크리스트): `prompts/writing/writer.md`
  - **한 페이지 핵심 규칙(가장 먼저, 충돌 시 최우선)**: `prompts/writing/core-rules.md`
  - 사실·헤지 상세 사례: `prompts/writing/rules/facts-and-hedging.md`
  - 출력 형식 계약(코드와 직결, 구 writer.md §6~7·9~10): `prompts/writing/rules/output-format.md`
  - 이미지 규칙(마커·획득 방식·프롬프트, 구 output-format §8, 2026-09-30 분리): `prompts/writing/rules/images.md`
  - 카테고리별 문체: `prompts/writing/style/{parenting,entertainment,trend,incident}.md`
- 이미지 메이커 규격(수집·선택·생성 실행자, 2026-10-01 신설): `prompts/images/image-maker.md`
- SEO/AEO/GEO 규칙집: `docs/seo-guide.md` (2026-09-22에 근거 없는 규칙 7가지를 걷어냈다 -
  취소선 항목은 "이미 확인해서 뺀 통설"이니 다시 가져오지 않는다. 문서 제목은 네이버 기준이지만
  구글 기준이 먼저다)
- scenepick(네이버, 맥미니 Codex 발주 트랙, 2026-11-21): `docs/ai-handoff/SCENEPICK_CODEX.md`, 상시 지침 `codex/scenepick/AGENTS.md`
- Codex 위임 양식: `docs/ai-handoff/CODEX_TASK_TEMPLATE.md`
- Codex 위임 스킬: `.claude/skills/delegate-codex/SKILL.md`

문서와 실제 코드가 다르면 실제 저장소 상태를 우선하고 `CURRENT_STATE.md`를 갱신한다. 비밀값이 있는
`.env` 및 세션 프로필은 명시적 필요와 사용자 승인 없이 열거나 출력하지 않는다.
