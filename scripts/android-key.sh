#!/usr/bin/env bash
# Makes a release signing key for the Android app (once), and prints the
# values for the repo's GitHub secrets. Keep the key and its password safe:
# an APK signed with another key can't update the installed app.
#
#   scripts/android-key.sh [path/to/key.jks]
set -euo pipefail
key=${1:-$HOME/.config/gloss-reader/android-release.jks}
alias=gloss
if [[ ! -f $key ]]; then
  mkdir -p "$(dirname "$key")"
  echo "Making a new key at $key. keytool asks for a password (use the same one twice)."
  keytool -genkeypair -v -keystore "$key" -alias "$alias" -keyalg RSA -keysize 4096 -validity 10000 \
    -dname "CN=Gloss Reader"
fi
chmod 600 "$key"
b64="$key.base64.txt"
base64 -w0 "$key" > "$b64"
chmod 600 "$b64"
cat <<MSG

Add these secrets in GitHub: the repo's Settings > Secrets and variables > Actions > New repository secret.

  ANDROID_KEYSTORE_BASE64    the contents of $b64
  ANDROID_KEYSTORE_PASSWORD  the password you chose
  ANDROID_KEY_ALIAS          $alias (or your key's alias, if you used an existing key)
  ANDROID_KEY_PASSWORD       the key's password (the same one, unless you set it apart)

With gh:  gh secret set ANDROID_KEYSTORE_BASE64 < "$b64"
Then delete $b64 and back up $key.
MSG
