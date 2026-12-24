# Gloss Reader

An e-book reader for Linux and Android. Select any word or passage, tap
**Explain**, and Claude explains what it means right there in the book, using
the text around it. You can ask follow-up questions and save explanations as
notes.

## What works now

- Library: add EPUB, MOBI, AZW3, FB2 and CBZ books (button, or drag and drop on
  desktop). Books are copied into the app's data folder, so they reopen later.
- Reading: paginated pages, table of contents, progress slider, keyboard paging
  (arrows, Page Up/Down, space), light, sepia and dark themes, font size.
- Remembers where you stopped in each book.
- Explain: select text and tap **Explain** (or press `E`). The explanation
  streams into a side panel on desktop and a bottom sheet on a phone.
  - Follow-up questions about the same passage.
  - **Save as note**, with a Notes panel that jumps back to the passage.
  - Asking again about the same passage reuses the earlier answer.

## How the explanation works

When you tap Explain, the app sends Claude:

- the selected text,
- about 1,500 characters before it and 600 characters after it,
- the book's title, author and current chapter.

The prompt asks for a short explanation of what the selection means *at this
point in the book*, covering idioms, allusions and old or technical words, and
tells it not to reveal anything from later in the book. Explanations are
written in the language you choose in Settings (English by default).

The request is made from the Rust side (`src-tauri/src/explain.rs`) with the
official Anthropic Rust SDK and streamed to the page over a Tauri channel, so
the API key never enters the web view.

- Model: `claude-opus-5-6` by default (changeable in Settings). It requires
  30-day data retention on your Anthropic organization.
- Depth: low effort by default, for quick answers. Settings has medium and high.
- If the model declines a passage, the API retries on a fallback model by
  itself (`server-side-fallback-2026-07-01`, `fallbacks: "default"`).

### API key

Add your Anthropic API key in **Settings**. It is stored only on the device, in
the app's config folder (`~/.config/com.mengstab.glossreader/settings.json` on
Linux, readable only by you). Each explanation is billed to your Anthropic
account.

On a desktop you can skip the key in Settings and sign in instead:

```bash
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
```

## Run it on Arch Linux

```bash
sudo pacman -S --needed webkit2gtk-4.1 base-devel curl wget file openssl \
  appmenu-gtk-module libappindicator-gtk3 librsvg xdotool rustup nodejs npm
rustup default stable

npm install
npm run tauri dev
```

Build a release binary (and an AppImage):

```bash
npm run tauri build -- --bundles appimage
# binary: src-tauri/target/release/gloss-reader
```

## Run it on Android

Not tested yet. You need Android Studio (SDK and NDK), JDK 17, and the Rust
Android targets:

```bash
rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android
export ANDROID_HOME="$HOME/Android/Sdk"
export NDK_HOME="$ANDROID_HOME/ndk/$(ls -1 $ANDROID_HOME/ndk | tail -1)"

npm run tauri android init
npm run tauri android dev      # on a connected phone or emulator
npm run tauri android build -- --apk
```

On Android, select text with a long press, then tap **✦ Explain** at the
bottom of the screen.

## Project layout

```
index.html, src/          the web front end (TypeScript, Vite)
  main.ts                 library, reader, panels, explain UI
  context.ts              gets the text around a selection
  theme.ts                styles injected into book pages
  api.ts                  typed calls to the Rust commands
src-tauri/src/
  library.rs              book storage, progress and notes
  settings.rs             settings and the API key
  explain.rs              the Claude request and streaming
tests/e2e/                end-to-end test with a mock API
```

Book rendering uses [foliate-js](https://github.com/johnfactotum/foliate-js)
(MIT).

## Tests

```bash
cd src-tauri && cargo test          # unit tests
tests/e2e/run.sh                    # drives the real app (needs xvfb, webkit2gtk-driver, tauri-driver)
```

The end-to-end test imports a sample book, selects text, checks the streamed
explanation, a follow-up, the cache, notes, the contents panel, themes,
resuming, and the phone layout, against a local mock of the Claude API.

## Next ideas

- PDF support (foliate-js can use pdf.js).
- Highlights drawn on the page for saved notes.
- Sync of progress and notes between PC and phone.
- An optional small Go server that holds the API key, so phones don't need one.
