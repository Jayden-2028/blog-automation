# 엔터 주제 제안 Codex 라인 (2026-12-10)

기존 파이프라인과 Codex 라인이 같은 시간대에 오늘자 엔터 주제 10건씩을 따로 제안하고, 2주(12/11~12/24) 뒤 비교한다.
설계 원본: `ENT-CODEX-TOPICS-2026-12.md`(저장소 밖 노트). 대상 블로그는 네이버 `blog.naver.com/whyissuenow`.

## 흐름 (KST)

| 시각 | 기존 파이프라인 (바뀐 것: 헤더 앞 "[기존 파이프라인]") | Codex 라인 (맥미니) |
|---|---|---|
| 17:20 | - | launchd → `job:ent-codex-topics` 시작. RSS 최근 글 목록 → Codex 10건 → DB 저장 |
| 18:00 | Worker cron → `entertainment-keyword.yml` → 헤더 + 항목 10통 | 같은 프로세스가 18시 엔터 run(kind=entertainment, round=evening)의 completed를 기다린다 |
| 18:10 전후 | 발송 끝 | run completed + 3분 뒤 "[Codex 제안] 오늘의 엔터 주제 10" 헤더 + 항목 10통 |

- 19:00까지 18시 run이 completed가 안 되면 Codex 쪽만 보낸다. Codex가 끝내지 못하면(2회 실패 또는 19:30 마감) 실패 알림 1통.
- 하루 1회(멱등): 오늘 `metadata.sentAt`이 있는 Codex run이 있으면 건너뛴다. 저장만 되고 못 보낸 run은 생성 없이 발송만 한다.
- Go/Pass는 기존 흐름 그대로다(`go:<run_id>:<rank>` → `keyword_rankings` 행 → `article_jobs`). 같은 주제를 양쪽에서 Go하면 job이 둘 생긴다 - 비교가 목적이라 거르지 않는다.

## 저장 (migration 없음)

- `discovery_runs` 1행: `status=completed`, `source=codex`, `metadata={kind:"entertainment-codex", date, items[{rank,keyword,headline,summary}], attempts, ..., sentAt?}`
- `keyword_rankings` 10행: rank 1~10, `category=entertainment`, `total_score=0`, `score_breakdown=null`, `seed_query=keyword`, `reason=summary`, `sources=["codex"]`
- kind 격리: `config/discoveryRunKinds.ts`의 `ENT_CODEX_RUN_KIND`, `NOTIFY_ONLY_RUN_KINDS`에 등록 → 수동 재발송(`notify:keywords`)이 집지 않는다. hot-star·watchdog·선점 목록(`ENTERTAINMENT_RUN_KINDS`)은 kind를 정확히 비교하므로 섞이지 않는다.

## Codex 실행

- 프롬프트는 날짜·블로그 주소·RSS 최근 글 목록·출력 형식만 담는다(내용 가이드 없음). 원문은 `testEntCodexTopics`가 고정한다.
- `runHeadlessCodex({isolated:true, search:true})`: 임시 작업장(저장소 밖)에서 `--ignore-user-config --skip-git-repo-check --sandbox read-only -c tools.web_search=true`. `.env`에 닿지 않는다. 시도당 30분, 실패·검증 실패 시 1회 재시도.
- 바이너리: `ENT_CODEX_TOPICS_CLI_PATH`, 없으면 `WRITER_TRIAL_CODEX_CLI_PATH`. **앱 번들 codex**를 가리켜야 한다(brew 0.159는 웹 검색 실패).

## 맥미니 설치 (사용자/팀장이 맥미니에서)

```bash
cd <맥미니 저장소 경로>          # 이 PR 병합 뒤
git pull
npm ci                            # 의존성이 바뀐 게 없으면 생략 가능
```

`.env`에 둘 키 (값은 직접): `ENT_CODEX_TOPICS_CLI_PATH`(앱 번들 codex 경로 - `WRITER_TRIAL_CODEX_CLI_PATH`가 이미 있으면 생략 가능), 선택 `ENT_CODEX_TOPICS_MODEL`. `SUPABASE_*`, 엔터 봇 `TELEGRAM_*`는 기존 값을 쓴다.

수동 확인:

```bash
npm run job:ent-codex-topics -- --dry-run     # Codex만 돌려 메시지 미리보기. DB 저장·텔레그램 발송 없음
npm run job:ent-codex-topics -- --no-wait     # 실제 1회 실행: 저장 + 18시 run을 기다리지 않고 바로 발송
```

launchd 등록 (매일 17:20, 맥미니 시각이 KST인지 `date`로 먼저 확인):

```bash
sed -e "s#REPO_PATH#$PWD#g" -e "s#HOME_PATH#$HOME#g" scripts/macmini/com.blogautomation.ent-codex-topics.plist.template > ~/Library/LaunchAgents/com.blogautomation.ent-codex-topics.plist
launchctl enable gui/$(id -u)/com.blogautomation.ent-codex-topics
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.blogautomation.ent-codex-topics.plist
```

해제: `launchctl bootout gui/$(id -u)/com.blogautomation.ent-codex-topics && rm ~/Library/LaunchAgents/com.blogautomation.ent-codex-topics.plist`. `install-launchd.sh` 목록에는 일부러 넣지 않았다(전체 install이 승인 없이 켜지 않게).
로그: `~/Library/Logs/blog-automation-ent-codex-topics.log`.

## 비교 집계 (읽기 전용)

```bash
npm run ent-topics:compare -- --days 14
```

라인별 run 수·제안 수·Go·Pass·무응답·발행 수와 두 라인이 겹친 주제 수(공백·가운뎃점·따옴표 제거 후 일치). Go/Pass 판정: `article_jobs`가 `rejected`이고 `metadata.rejectedAt`이 없으면 Pass, 있으면(Go 뒤 🗑 반려) Go, 그 밖의 상태는 Go, 행이 없으면 무응답. 발행 = `status=published`.

## 테스트

`SUPABASE_URL=http://127.0.0.1:1 SUPABASE_SERVICE_ROLE_KEY=dummy npm run test:ent-codex-topics` (더미 env, 외부 호출 없음).
