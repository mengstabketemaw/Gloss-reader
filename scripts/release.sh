#!/usr/bin/env bash
# Publish a release: bump the version, commit and push, then publish a GitHub
# Release for it. GitHub then builds the signed APK and the AppImage and
# attaches them to the release, and phones running Gloss offer the update.
#
#   scripts/release.sh 0.2.0
#
# Needs a clean tree on main, `gh` signed in, and the signing secrets set on
# the repo (see the README). Every release must be signed with the same key.
#
# If the version bump is already on main, the "Release button" workflow in the
# Actions tab publishes it instead, with no local tools.
set -euo pipefail
die() { echo "release: $*" >&2; exit 1; }

version=${1:-}
version=${version#v}
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "usage: scripts/release.sh X.Y.Z"
tag="v$version"
cd "$(dirname "$0")/.."

[[ $(git branch --show-current) == main ]] || die "switch to main first"
git diff --quiet && git diff --cached --quiet || die "commit or stash your changes first"
gh auth status >/dev/null 2>&1 || die "gh isn't signed in (run: gh auth login)"
gh release view "$tag" >/dev/null 2>&1 && die "$tag already exists"
git fetch -q origin main
[[ $(git rev-list --count HEAD..origin/main) == 0 ]] || die "origin/main has commits you don't; pull first"

current=$(node -p "require('./src-tauri/tauri.conf.json').version")
newest=$(printf '%s\n%s\n' "$current" "$version" | sort -V | tail -1)
[[ $version != "$current" && $newest == "$version" ]] || die "$version must be newer than $current"

echo "== $current -> $version"
node -e '
  const fs = require("fs"), v = process.argv[1];
  for (const f of ["src-tauri/tauri.conf.json", "package.json"]) {
    const j = JSON.parse(fs.readFileSync(f)); j.version = v;
    fs.writeFileSync(f, JSON.stringify(j, null, 2) + "\n");
  }' "$version"
sed -i "0,/^version = \".*\"/s//version = \"$version\"/" src-tauri/Cargo.toml
npm install --package-lock-only --silent
(cd src-tauri && cargo update -p gloss-reader --offline -q 2>/dev/null || cargo update -p gloss-reader -q)

git add src-tauri/tauri.conf.json src-tauri/Cargo.toml src-tauri/Cargo.lock package.json package-lock.json
git commit -q -m "Release $tag"
git push -q origin main
gh release create "$tag" --target "$(git rev-parse HEAD)" --title "Gloss Reader $version" --generate-notes
echo "== published $tag; GitHub is building the APK and AppImage for it (Actions tab)"
