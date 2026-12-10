#!/usr/bin/env bash
# 엔터 주제 제안 Codex 라인 실행기(launchd가 매일 17:20 부른다 - 2026-12-10). 인자는 그대로 npm 스크립트에 넘어간다:
#   run-ent-codex-topics.sh --dry-run   (Codex만 돌려 미리보기, 저장·발송 없음)
#   run-ent-codex-topics.sh --no-wait    (18시 엔터 run을 기다리지 않고 바로 발송)
# Codex 최대 60분 + 18시 run 대기가 있어 한 번에 최대 2시간이다 - caffeinate로 잠들기를 막는다.
# 겹친 발화는 Node 쪽 파일 락(logs/.ent-codex-topics.lock)이 막는다.
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
LOG="$HOME/Library/Logs/blog-automation-ent-codex-topics.log"
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:/usr/bin:/bin"
cd "$REPO"
{
  echo "── $(date '+%Y-%m-%d %H:%M:%S') start"
  OUT=$(caffeinate -i npm run --silent job:ent-codex-topics -- "$@" 2>&1) || true
  echo "$OUT"
  echo "── $(date '+%Y-%m-%d %H:%M:%S') end"
} >> "$LOG" 2>&1
tail -n 2000 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"
