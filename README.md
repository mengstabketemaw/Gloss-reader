# Gloss Reader

An e-book reader for Linux and Android. Select any word or passage, tap
**Explain**, and Claude explains what it means right there in the book, using
the text around it. You can ask follow-up questions and save explanations as
notes.

## Download

Install the APK from the latest
[release](https://github.com/mengstabketemaw/Gloss-reader/releases/latest).
After that, Gloss updates itself: when a newer release is out, the library
shows **Install**, which downloads it and opens Android's installer. (The
first time, Android asks you to allow installs from Gloss.) Settings shows
your version and has **Check for updates**.

Every push to `main` also builds the app: open the repo's **Actions** tab,
pick the latest **Build** run, and download **gloss-reader-android** (a signed
release APK once the signing secrets are set, otherwise a debug APK) or
**gloss-reader-linux** (an AppImage and a `.deb`).

## Releases and signing

Android only installs an update that is signed with the same key as the app
already on the phone, so releases are signed with your own key, kept in the
repo's secrets.

1. Make a key once (or use one you have): `scripts/android-key.sh`. It prints
   the values below.
2. In GitHub, open the repo's **Settings → Secrets and variables → Actions**
   and add these repository secrets:

   | Secret | Value |
   | --- | --- |
   | `ANDROID_KEYSTORE_BASE64` | the key file in base64: `base64 -w0 android-release.jks` |
   | `ANDROID_KEYSTORE_PASSWORD` | the key store's password |
   | `ANDROID_KEY_ALIAS` | the key's alias (`gloss` if `android-key.sh` made it) |
   | `ANDROID_KEY_PASSWORD` | the key's own password (often the same) |

3. Publish a version, either way:
   - **From a computer:** `scripts/release.sh 0.3.0` (needs `gh` signed in). It
     bumps the version, commits and pushes, and publishes a GitHub Release;
     GitHub then builds the signed APK and the AppImage and attaches them.
   - **With the Release button:** once the version bump is on `main`, open the
     repo's **Actions** tab (on the web or in GitHub's phone app), choose
     **Release button**, then **Run workflow** on `main`. It makes the tag and
     the release for the version in `src-tauri/tauri.conf.json`, then builds
     and attaches the signed APK and the AppImage. It stops with an error if
     that version is already released.

Without the secrets, the push builds fall back to a debug APK with a warning,
and a release fails with an error that names the missing secrets. A debug APK
is signed with a different key, so moving from it to a release means
uninstalling the debug app once (your library and notes on that phone go with
it; synced notes come back after you set up sync again).

## What works now

- Library: add EPUB, PDF, MOBI, AZW3, FB2 and CBZ books (button, or drag and
  drop on desktop). Books are copied into the app's data folder, so they reopen
  later. Covers show in the library.
- Reading: paginated pages, table of contents, progress slider, keyboard paging
  (arrows, Page Up/Down, space), light, sepia and dark themes, font size.
- Search inside a book, with every match listed by chapter.
- Remembers where you stopped in each book.
- On Android, the back button closes a panel, then returns to the library.
- Full screen on phones: while you read, Android's status and navigation bars
  and Gloss's own bars are hidden. Tap the middle of the page for Gloss's
  menu, tap the left or right side to turn pages, or swipe in from the edge to
  see Android's bars for a moment.
- Popups and panels close when you tap anywhere outside them.
- Find books: search free, legal sources and add a book in one tap (see Book
  sources below).
- Sync: your place in each book and your notes stay the same on your PC and
  phone, through your own Supabase project (see Sync below).
- Explain with Claude or Gemini (choose in Settings → AI): select text and
  tap **Explain** (or press `E`). The explanation
  streams into a side panel on desktop and a bottom sheet on a phone.
  - Follow-up questions about the same passage.
  - **Save as note**, with a Notes panel that jumps back to the passage.
    Saved passages are highlighted on the page; tap a highlight to see its note.
  - Asking again about the same passage reuses the earlier answer.
  - **Read aloud**: the speaker button at the top of the explanation reads the
    selected text out loud; tap it again (it shows a square) to stop. Closing
    the explanation stops it too. On Android it uses the phone's own
    text-to-speech voice. On a PC it uses espeak-ng (`sudo pacman -S
    espeak-ng`), espeak or speech-dispatcher's `spd-say`, whichever is
    installed.
- **Keep screen on** (in the **Aa** menu, off at first): the screen stays on
  while a book is open. On Linux this holds an idle lock with
  `systemd-inhibit`, which hypridle, GNOME and KDE respect.

## How the explanation works

When you tap Explain, the app sends the chosen model (Claude by default, or
Gemini):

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

### Gemini

Choose **Gemini (Google)** under Settings → AI and paste a Gemini API key from
Google AI Studio. The model is `gemini-2.5-flash-lite` by default, a fast and
inexpensive one; any Gemini model name works. The request goes from the Rust
side too (`src-tauri/src/gemini.rs`), to Gemini's `streamGenerateContent`
endpoint, with the same prompt and context as Claude. The Gemini key is stored
the same way as the Anthropic key.

### API key

Add your Anthropic API key in **Settings → AI**. It is stored only on the device, in
the app's config folder (`~/.config/com.mengstab.glossreader/settings.json` on
Linux, readable only by you). Each explanation is billed to your Anthropic
account.

On a desktop you can skip the key in Settings and sign in instead:

```bash
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
```

## Sync between your PC and phone

Gloss syncs reading positions and notes (not the book files) through a
Supabase project you own. A free project is enough, and you can use one you
already have.

1. In Supabase, open your project's **SQL Editor**, paste the contents of
   [`supabase/gloss_sync.sql`](supabase/gloss_sync.sql) and run it. It adds one
   table and two functions, and changes nothing else.
2. In **Project Settings → API**, copy the **Project URL** and the **anon
   public** key.
3. On your PC, open Gloss's **Settings → Sync between devices**, paste the URL
   and key, tap **New code**, and save. Note the code.
4. On your phone, enter the same URL, key and code.

Add the same book file on both devices: books are matched by their contents,
so a position or note shows up once that book is in the library. Gloss syncs
when it starts, when you open or close a book, after you save or delete a
note, a little after you turn pages, and every few minutes.

Good to know:

- Only a hash of the sync code is sent, and the table can't be read with the
  anon key directly: the app goes through the two functions, which only return
  rows for that hash. Anyone with your sync code, URL and key could read your
  notes, so keep the code private.
- Notes are stored as plain text in your Supabase project.
- When the same thing changes on both devices, the most recent change wins.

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

The easiest way is the APK from the latest release (see Download).

The Android project is in `src-tauri/gen/android` (it holds the updater and
the signing setup). To build on your own machine, you need Android Studio (SDK and NDK), JDK 17, and the Rust
Android targets:

```bash
rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android
export ANDROID_HOME="$HOME/Android/Sdk"
export NDK_HOME="$ANDROID_HOME/ndk/$(ls -1 $ANDROID_HOME/ndk | tail -1)"

npm run tauri android dev      # on a connected phone or emulator
npm run tauri android build -- --apk --target aarch64
```

On Android, select text with a long press, then tap **✦ Explain** at the
bottom of the screen.

## Book sources

**Find books** in the library searches these sources and adds a book with one
tap:

- **Project Gutenberg** (through the Gutendex API): over 70,000 free books,
  public domain in the US. With an empty search it lists popular books.
- **Internet Archive**: books that anyone may download. Lending-only books are
  left out.
- **Your own OPDS catalogs**: tap **+ Add catalog** and paste the address of
  any OPDS catalog, such as your Calibre server or a library's or publisher's
  catalog. Only add catalogs you're allowed to download from.

Gloss only ships sources that are legal to download from; it will not include
shadow libraries.

Catalogs and book files are fetched by the Rust side (`src-tauri/src/sources.rs`),
over `https://` only, so the sites' cross-origin rules don't get in the way and
book pages still can't reach the internet.

### Plugins

More sites come as plugins. In **Find books**, tap **+ Plugins** to install an
official one, or enter any GitHub repository (`owner/repo`) or link that has
Gloss plugins. Gloss treats them all the same, whoever wrote them.

A plugin is one JavaScript file. It runs in a sandbox (QuickJS in WebAssembly)
with no access to your books, notes or keys, and can only reach the sites it
lists, which Gloss shows before you install it. Updates are never installed by
themselves.

To write your own, see the
[gloss-plugins](https://github.com/mengstabketemaw/gloss-plugins) repository, which
also holds the official plugins.

## Project layout

```
index.html, src/          the web front end (TypeScript, Vite)
  main.ts                 library, reader, panels, explain UI
  context.ts              gets the text around a selection
  pdf.ts                  PDF pages and their selectable text (pdf.js)
  theme.ts                styles injected into book pages
  api.ts                  typed calls to the Rust commands
  speech.ts, speech-text.ts  read aloud, and cutting text into pieces to speak
  sources/                built-in book sources: Gutenberg, Internet Archive, OPDS
  plugins/                the plugin sandbox, installing, and the Plugins dialog
src-tauri/src/
  library.rs              book storage, progress and notes
  settings.rs             settings and the API key
  explain.rs              the Claude request and streaming
  gemini.rs               the Gemini request and streaming
  sources.rs              fetching catalogs and downloading books
  android.rs              calls into Android (updates, full screen, speech, screen on)
  speech.rs               read aloud: Android's text-to-speech or a PC speech program
  screen.rs               keeping the screen on while reading
  sync.rs                 syncing positions and notes through Supabase
supabase/gloss_sync.sql   the table and functions sync needs
tests/e2e/                end-to-end test with a mock API
```

Book rendering uses [foliate-js](https://github.com/johnfactotum/foliate-js)
(MIT) and [pdf.js](https://github.com/mozilla/pdf.js) (Apache-2.0).

## Tests

```bash
npm test                            # plugin sandbox, update view, read-aloud text
(cd src-tauri && cargo test)        # unit tests
tests/e2e/run.sh                    # drives the real app (needs xvfb, webkit2gtk-driver, tauri-driver)
tests/e2e/run_sync.sh               # two devices syncing through a mock Supabase (after run.sh)
```

The end-to-end test imports a sample EPUB and PDF, selects text, and checks the
streamed explanation, a follow-up, the cache, notes and their highlights,
search, the contents panel, themes, resuming, covers, the phone layout, the
Settings tabs, Gemini, closing popups by tapping outside, tap-to-turn, the
full-screen layout, reading aloud and keeping the screen on (with stand-ins for
espeak-ng and systemd-inhibit) and adding a book from an OPDS catalog and from a plugin, against local mocks
of the Claude and Gemini APIs and an OPDS catalog.

## Next ideas

- Search and note highlights for PDFs (they work for the other formats).
- An optional small Go server that holds the API key, so phones don't need one.
