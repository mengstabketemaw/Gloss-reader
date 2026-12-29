#!/usr/bin/env bash
# End-to-end test: drives the real app through tauri-driver with a mock Claude API.
# Needs: xvfb-run, WebKitWebDriver (webkit2gtk-driver), `cargo install tauri-driver`.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
WORK="$(mktemp -d)"
trap 'kill $(jobs -p) 2>/dev/null || true; rm -rf "$WORK"' EXIT

(cd "$ROOT" && npx tauri build --debug --no-bundle)
python3 -I "$ROOT/tests/e2e/make_epub.py" "$WORK/pride.epub"
python3 -I "$ROOT/tests/e2e/make_pdf.py" "$WORK/darwin.pdf"
python3 -I "$ROOT/tests/e2e/mock_api.py" "$WORK/requests.log" 8799 &
python3 -I "$ROOT/tests/e2e/mock_opds.py" "$WORK/pride.epub" 8797 &
mkdir -p "$WORK/home" "$WORK/shots" "$WORK/bin"
# Stand-ins for the PC's speech program and idle lock, which note what they get.
cat > "$WORK/bin/espeak-ng" <<EOF
#!/bin/sh
cat > "$WORK/heard.txt"
exec sleep 60
EOF
cat > "$WORK/bin/systemd-inhibit" <<EOF
#!/bin/sh
echo held >> "$WORK/inhibit.log"
cat > /dev/null
echo released >> "$WORK/inhibit.log"
EOF
chmod +x "$WORK/bin/espeak-ng" "$WORK/bin/systemd-inhibit"
HOME="$WORK/home" XDG_DATA_HOME="$WORK/home/data" XDG_CONFIG_HOME="$WORK/home/config" \
  ANTHROPIC_API_KEY=test-key ANTHROPIC_BASE_URL=http://127.0.0.1:8799 GLOSS_GEMINI_BASE_URL=http://127.0.0.1:8799 \
  WEBKIT_DISABLE_COMPOSITING_MODE=1 PATH="$WORK/bin:$PATH" \
  xvfb-run -a -s "-screen 0 1280x900x24" tauri-driver --port 4444 &
sleep 6
node "$ROOT/tests/e2e/e2e.mjs" "$ROOT/src-tauri/target/debug/gloss-reader" "$WORK/pride.epub" "$WORK/shots" "$WORK/darwin.pdf" "$WORK/requests.log" "$WORK"
