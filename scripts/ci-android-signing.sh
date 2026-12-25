#!/usr/bin/env bash
# Writes the release signing key for the Android build from the GitHub
# secrets (ANDROID_KEYSTORE_BASE64, ANDROID_KEYSTORE_PASSWORD,
# ANDROID_KEY_ALIAS, ANDROID_KEY_PASSWORD). Prints "signed" or "unsigned".
set -euo pipefail
dir="src-tauri/gen/android"
if [[ -z "${ANDROID_KEYSTORE_BASE64:-}" || -z "${ANDROID_KEYSTORE_PASSWORD:-}" || -z "${ANDROID_KEY_ALIAS:-}" ]]; then
  echo "unsigned"
  exit 0
fi
echo "$ANDROID_KEYSTORE_BASE64" | base64 -d > "$RUNNER_TEMP/gloss-release.jks"
cat > "$dir/keystore.properties" <<PROPS
storeFile=$RUNNER_TEMP/gloss-release.jks
storePassword=$ANDROID_KEYSTORE_PASSWORD
keyAlias=$ANDROID_KEY_ALIAS
keyPassword=${ANDROID_KEY_PASSWORD:-$ANDROID_KEYSTORE_PASSWORD}
PROPS
echo "signed"
