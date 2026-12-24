#!/usr/bin/env bash
# Sync test: two devices (separate data folders) and a mock Supabase.
# Needs the same tools as run.sh, and a debug build (run.sh makes one).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
WORK="$(mktemp -d)"
trap 'pkill -f tauri-driver || true; kill $(jobs -p) 2>/dev/null || true; rm -rf "$WORK"' EXIT
BIN="$ROOT/src-tauri/target/debug/gloss-reader"
python3 -I "$ROOT/tests/e2e/make_epub.py" "$WORK/pride.epub"
python3 -I "$ROOT/tests/e2e/mock_api.py" "$WORK/requests.log" 8799 &
python3 -I "$ROOT/tests/e2e/mock_supabase.py" 8798 &
CODE="test1-sync2-code3-abcde"
phase() {
  local home="$WORK/$1"; mkdir -p "$home"
  HOME="$home" XDG_DATA_HOME="$home/data" XDG_CONFIG_HOME="$home/config" \
    ANTHROPIC_API_KEY=test-key ANTHROPIC_BASE_URL=http://127.0.0.1:8799 WEBKIT_DISABLE_COMPOSITING_MODE=1 \
    xvfb-run -a -s "-screen 0 1280x900x24" tauri-driver --port 4444 >/dev/null 2>&1 &
  sleep 3
  node "$ROOT/tests/e2e/e2e_sync.mjs" "$BIN" "$WORK/pride.epub" "$2" "$CODE" http://127.0.0.1:8798 || status=1
  pkill -f tauri-driver || true; pkill -f WebKitWebDriver || true; sleep 1
}
status=0
phase deviceA a1
phase deviceB b
phase deviceA a2
exit $status
