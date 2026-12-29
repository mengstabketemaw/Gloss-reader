import "foliate-js/view.js";
import { Overlayer } from "foliate-js/overlayer.js";
import { open as openDialog, ask } from "@tauri-apps/plugin-dialog";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { onBackButtonPress } from "@tauri-apps/api/app";
import type { PluginListener } from "@tauri-apps/api/core";
import * as api from "./api";
import type { BookEntry, ExplainRequest, Note, Turn } from "./api";
import { contextOf } from "./context";
import { readerCSS, type Theme } from "./theme";
import { checkForUpdate, currentVersion, installUpdate, isAndroid, onUpdateChange, update } from "./update";
import { updateView } from "./update-view";
import { addCatalog, allSources, removeCatalog, type BookResult, type BookSource } from "./sources";
import { openPlugins } from "./plugins/dialog";
import { pinWhileSelecting, takeSelectionEvents, type Pager } from "./selection-guard";
import { onSpeechChange, onSpeechError, readAloud, isSpeaking, stopReading } from "./speech";

// ---------- helpers ----------

const $ = <T extends HTMLElement = HTMLElement>(sel: string) =>
  document.querySelector(sel) as T;

const isMobile = /Android|iPhone|iPad/i.test(navigator.userAgent);
if (isMobile) document.body.classList.add("mobile");

const BOOK_EXTENSIONS = ["epub", "pdf", "mobi", "azw3", "azw", "fb2", "fbz", "cbz"];

const isPdfFile = async (file: Blob) =>
  new TextDecoder().decode(await file.slice(0, 5).arrayBuffer()) === "%PDF-";

/** Shrinks a cover image to a small JPEG for the library. */
async function thumbnail(blob: Blob): Promise<Uint8Array | null> {
  try {
    const bitmap = await createImageBitmap(blob);
    const scale = Math.min(1, 420 / bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const jpeg = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.85));
    return jpeg ? new Uint8Array(await jpeg.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

const NOTE_COLOR = "#f2b134";

let toastTimer: number | undefined;
function toast(message: string, ms = 3500) {
  const el = $("#toast");
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (el.hidden = true), ms);
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function escapeHTML(s: string) {
  return s.replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );
}

/** Plain text with light **bold** and *italic* into paragraphs. */
function renderText(text: string): string {
  return text
    .trim()
    .split(/\n{2,}/)
    .map((para) => {
      let html = escapeHTML(para).replace(/\n/g, "<br>");
      html = html.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
      html = html.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
      return `<p>${html}</p>`;
    })
    .join("");
}

/** Book metadata fields can be strings or language maps. */
function langText(x: unknown): string {
  if (!x) return "";
  if (typeof x === "string") return x;
  if (typeof x === "object") {
    const values = Object.values(x as Record<string, unknown>);
    return typeof values[0] === "string" ? values[0] : "";
  }
  return "";
}

function contributorText(x: unknown): string {
  const one = (c: unknown) =>
    typeof c === "string" ? c : langText((c as { name?: unknown })?.name);
  return Array.isArray(x) ? x.map(one).filter(Boolean).join(", ") : one(x);
}

const COVER_COLORS = ["#2f4858", "#33658a", "#86bbd8", "#758e4f", "#f6ae2d", "#f26419", "#6d597a", "#b56576"];
function coverColor(id: string) {
  let n = 0;
  for (const ch of id) n = (n * 31 + ch.charCodeAt(0)) >>> 0;
  return COVER_COLORS[n % COVER_COLORS.length];
}

// ---------- look (theme and font size) ----------

const look = {
  theme: (localStorage.getItem("theme") as Theme) || "light",
  fontScale: Number(localStorage.getItem("fontScale")) || 1,
};

function applyLook() {
  document.documentElement.dataset.theme = look.theme;
  localStorage.setItem("theme", look.theme);
  localStorage.setItem("fontScale", String(look.fontScale));
  $("#font-size-label").textContent = `${Math.round(look.fontScale * 100)}%`;
  document.querySelectorAll<HTMLButtonElement>("[data-theme]").forEach((b) => {
    b.setAttribute("aria-pressed", String(b.dataset.theme === look.theme));
  });
  reader.view?.renderer?.setStyles?.(readerCSS(look.theme, look.fontScale));
}

// ---------- settings ----------

let settings: api.Settings | null = null;

/** Whether the chosen Explain provider has a key. */
const hasKey = (s = settings) => !!s && (s.provider === "gemini" ? s.hasGeminiKey : s.hasApiKey);

function showKeyBanner() {
  const banner = $("#key-banner");
  banner.hidden = !settings || hasKey();
  $("#key-banner-text").textContent =
    settings?.provider === "gemini"
      ? "Add your Gemini API key in Settings so Gloss can explain what you select."
      : "Add an Anthropic or Gemini API key in Settings so Gloss can explain what you select.";
}

async function refreshSettings() {
  try {
    settings = await api.getSettings();
  } catch (e) {
    console.error(e);
  }
  showKeyBanner();
}

function selectTab(name: string) {
  document.querySelectorAll<HTMLButtonElement>("#settings-dialog [role=tab]").forEach((t) => {
    t.setAttribute("aria-selected", String(t.dataset.tab === name));
  });
  document.querySelectorAll<HTMLElement>("#settings-dialog .tab-panel").forEach((p) => {
    p.hidden = p.dataset.panel !== name;
  });
}

document.querySelectorAll<HTMLButtonElement>("#settings-dialog [role=tab]").forEach((t) =>
  t.addEventListener("click", () => selectTab(t.dataset.tab!)),
);

function showProviderFields() {
  const provider = $<HTMLSelectElement>("#provider").value;
  document.querySelectorAll<HTMLElement>("#settings-dialog .provider-fields").forEach((f) => {
    f.hidden = f.dataset.provider !== provider;
  });
}

$("#provider").addEventListener("change", showProviderFields);

async function openSettings(tab = "ai") {
  await refreshSettings();
  const s = settings;
  $<HTMLSelectElement>("#provider").value = s?.provider ?? "claude";
  showProviderFields();
  const key = $<HTMLInputElement>("#api-key");
  key.value = "";
  key.placeholder = s?.hasApiKey ? `Saved (${s.apiKeyHint}). Type to replace.` : "sk-ant-…";
  $("#api-key-status").textContent = s?.hasApiKey
    ? "A key is saved on this device."
    : "No key saved yet. Create one at platform.claude.com.";
  $("#clear-key").hidden = !s?.hasApiKey;
  const geminiKey = $<HTMLInputElement>("#gemini-key");
  geminiKey.value = "";
  geminiKey.placeholder = s?.hasGeminiKey ? "Saved. Type to replace." : "AIza…";
  $("#gemini-key-status").textContent = s?.hasGeminiKey
    ? "A key is saved on this device."
    : "No key saved yet. Create one at aistudio.google.com.";
  $("#clear-gemini-key").hidden = !s?.hasGeminiKey;
  $<HTMLInputElement>("#gemini-model").value = s?.geminiModel ?? "";
  $<HTMLInputElement>("#language").value = s?.language ?? "English";
  $<HTMLInputElement>("#model").value = s?.model ?? "";
  $<HTMLSelectElement>("#effort").value = s?.effort ?? "low";
  $<HTMLInputElement>("#sync-url").value = s?.syncUrl ?? "";
  const syncKey = $<HTMLInputElement>("#sync-key");
  syncKey.value = "";
  syncKey.placeholder = s?.hasSyncKey ? "Saved. Type to replace." : "eyJ…";
  $<HTMLInputElement>("#sync-code").value = s?.syncCode ?? "";
  showSyncStatus();
  selectTab(tab);
  $<HTMLDialogElement>("#settings-dialog").showModal();
}

/** Saves the Settings form. A key left blank keeps the saved one; "" removes it. */
async function storeSettings(keys: { apiKey?: string; geminiKey?: string } = {}, quiet = false) {
  const typed = (id: string) => $<HTMLInputElement>(id).value.trim() || null;
  const syncKey = typed("#sync-key");
  try {
    settings = await api.saveSettings({
      provider: $<HTMLSelectElement>("#provider").value as api.Provider,
      apiKey: keys.apiKey ?? typed("#api-key"),
      geminiKey: keys.geminiKey ?? typed("#gemini-key"),
      geminiModel: $<HTMLInputElement>("#gemini-model").value,
      model: $<HTMLInputElement>("#model").value,
      effort: $<HTMLSelectElement>("#effort").value,
      language: $<HTMLInputElement>("#language").value,
      syncUrl: $<HTMLInputElement>("#sync-url").value,
      syncKey,
      syncCode: $<HTMLInputElement>("#sync-code").value,
    });
    showKeyBanner();
    if (!quiet) toast("Settings saved");
    if (settings.syncReady) scheduleSync(0);
    return true;
  } catch (e) {
    toast(`Couldn't save settings: ${errorText(e)}`, 6000);
    return false;
  }
}

$("#settings-form").addEventListener("submit", (e) => {
  const submitter = (e as SubmitEvent).submitter as HTMLButtonElement | null;
  if (submitter?.value !== "save") return;
  void storeSettings();
});

$("#clear-key").addEventListener("click", async () => {
  $<HTMLDialogElement>("#settings-dialog").close();
  await storeSettings({ apiKey: "" });
});

$("#clear-gemini-key").addEventListener("click", async () => {
  $<HTMLDialogElement>("#settings-dialog").close();
  await storeSettings({ geminiKey: "" });
});

for (const id of ["#library-settings", "#reader-settings", "#banner-settings"]) {
  $(id).addEventListener("click", () => void openSettings());
}

// ---------- sync ----------

const syncState: { running: boolean; again: boolean; timer?: number; lastAt: number; lastError: string } = {
  running: false,
  again: false,
  lastAt: Number(localStorage.getItem("lastSyncAt")) || 0,
  lastError: "",
};

function agoText(ms: number) {
  const mins = Math.round((Date.now() - ms) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  return new Date(ms).toLocaleDateString();
}

function showSyncStatus() {
  const ready = settings?.syncReady;
  const text = !ready
    ? ""
    : syncState.running
      ? "Syncing…"
      : syncState.lastError
        ? "Sync failed"
        : syncState.lastAt
          ? `Synced ${agoText(syncState.lastAt)}`
          : "";
  $("#library-sync").textContent = text;
  $("#library-sync").title = syncState.lastError;
  $("#sync-status").textContent = !ready
    ? "Not set up"
    : syncState.lastError || (syncState.lastAt ? `Last synced ${agoText(syncState.lastAt)}` : "Not synced yet");
}

/** Syncs now. Returns true if anything on this device changed. */
async function syncNow(manual = false): Promise<boolean> {
  if (!settings?.syncReady) return false;
  if (syncState.running) {
    // Something changed while a sync was under way: sync again after it.
    syncState.again = true;
    return false;
  }
  syncState.running = true;
  showSyncStatus();
  try {
    const result = await api.syncNow();
    syncState.lastAt = result.at;
    syncState.lastError = "";
    localStorage.setItem("lastSyncAt", String(result.at));
    if (manual) {
      toast(
        result.received || result.sent
          ? `Synced: ${result.received} change${result.received === 1 ? "" : "s"} received, ${result.sent} sent`
          : "Everything is already in sync",
      );
    }
    return result.received > 0;
  } catch (e) {
    syncState.lastError = errorText(e);
    if (manual) toast(syncState.lastError, 6000);
    return false;
  } finally {
    syncState.running = false;
    showSyncStatus();
    if (syncState.again) {
      syncState.again = false;
      scheduleSync(500);
    }
  }
}

/**
 * Syncs a little later, folding several quick changes into one sync. An
 * earlier sync that is already planned is kept, so a note saved now isn't
 * held back by a page turn's slower schedule.
 */
let syncDueAt = 0;
function scheduleSync(delay = 2000) {
  const due = Date.now() + delay;
  if (syncState.timer !== undefined && syncDueAt <= due) return;
  clearTimeout(syncState.timer);
  syncDueAt = due;
  syncState.timer = window.setTimeout(async () => {
    syncState.timer = undefined;
    const changed = await syncNow();
    if (changed && !$("#library").hidden) void renderLibrary();
  }, delay);
}

function cancelScheduledSync() {
  clearTimeout(syncState.timer);
  syncState.timer = undefined;
}

/** Waits for a sync, but not for long, so opening a book never hangs offline. */
const syncBriefly = (ms = 4000) =>
  Promise.race([syncNow(), new Promise<boolean>((r) => setTimeout(() => r(false), ms))]);

$("#new-sync-code").addEventListener("click", async () => {
  const input = $<HTMLInputElement>("#sync-code");
  if (input.value.trim()) {
    const ok = await ask(
      "Make a new sync code? Your other devices will need the new code too, and notes saved under the old code won't come along.",
      { title: "New sync code", kind: "warning" },
    );
    if (!ok) return;
  }
  input.value = await api.newSyncCode();
});

$("#sync-now").addEventListener("click", async () => {
  if (!(await storeSettings({}, true))) return;
  if (!settings?.syncReady) {
    $("#sync-status").textContent = "Fill in all three fields first.";
    return;
  }
  cancelScheduledSync();
  const changed = await syncNow(true);
  if (changed) void renderLibrary();
});

setInterval(() => {
  if (document.visibilityState === "visible") scheduleSync(0);
  else showSyncStatus();
}, 3 * 60 * 1000);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") scheduleSync(500);
});

// ---------- library ----------

// Android: the back button closes a panel, then returns to the library.
// In the library it is left alone, so it closes the app as usual.
let backListener: PluginListener | null = null;

async function catchBackButton(on: boolean) {
  if (!isMobile) return;
  if (on && !backListener) {
    backListener = await onBackButtonPress(() => {
      const panelOpen = PANELS.some((p) => !$(p).hidden) || !$("#look-menu").hidden;
      const dialog = document.querySelector<HTMLDialogElement>("dialog[open]");
      if (dialog) dialog.close("cancel");
      else if (panelOpen) hidePanels();
      else if (!$("#reader").hidden && isMobile && $("#reader").classList.contains("chrome-hidden")) setChrome(true);
      else void showLibrary();
    }).catch(() => null);
  } else if (!on && backListener) {
    const l = backListener;
    backListener = null;
    await l.unregister().catch(() => {});
  }
}

async function showLibrary() {
  closeReader();
  void catchBackButton(false);
  $("#reader").hidden = true;
  $("#sources").hidden = true;
  $("#library").hidden = false;
  await renderLibrary();
  scheduleSync(1000);
}

const liveNotes = (notes: Note[]) => notes.filter((n) => !n.deleted);

async function renderLibrary() {
  showSyncStatus();
  let books: BookEntry[] = [];
  try {
    books = await api.listBooks();
  } catch (e) {
    toast(`Couldn't load the library: ${errorText(e)}`);
  }
  const grid = $("#books");
  grid.innerHTML = "";
  $("#empty").hidden = books.length > 0;
  for (const book of books) {
    const card = document.createElement("div");
    card.className = "book";
    card.tabIndex = 0;
    card.innerHTML = `
      <div class="cover" style="background:${coverColor(book.id)}">
        <div>${escapeHTML(book.title)}</div>
        <div class="cover-author">${escapeHTML(book.author)}</div>
      </div>
      <div class="book-meta">
        <div class="title" title="${escapeHTML(book.title)}">${escapeHTML(book.title)}</div>
        <div class="muted">${Math.round(book.progress * 100)}%${liveNotes(book.notes).length ? ` · ${liveNotes(book.notes).length} note${liveNotes(book.notes).length > 1 ? "s" : ""}` : ""}</div>
      </div>
      <div class="progress-bar"><div style="width:${book.progress * 100}%"></div></div>
      <button class="remove" title="Remove from library" aria-label="Remove">✕</button>`;
    if (book.hasCover) {
      void api.coverUrl(book.id).then((url) => {
        if (!url) return;
        const cover = card.querySelector(".cover") as HTMLElement;
        const img = document.createElement("img");
        img.alt = "";
        img.onload = () => {
          cover.classList.add("has-image");
          cover.replaceChildren(img);
        };
        img.src = url;
      });
    }
    card.addEventListener("click", () => void openBook(book.id));
    card.addEventListener("keydown", (e) => {
      if (e.key === "Enter") void openBook(book.id);
    });
    card.querySelector(".remove")!.addEventListener("click", async (e) => {
      e.stopPropagation();
      const ok = await ask(`Remove "${book.title}" and its notes from Gloss?`, {
        title: "Remove book",
        kind: "warning",
      });
      if (!ok) return;
      await api.removeBook(book.id);
      void renderLibrary();
    });
    grid.append(card);
  }
}

async function addBook() {
  const picked = await openDialog({
    multiple: false,
    directory: false,
    // Android's picker filters by MIME type and doesn't know most e-book types.
    filters: isMobile ? undefined : [{ name: "E-books", extensions: BOOK_EXTENSIONS }],
  });
  if (!picked) return;
  const path = String(picked);
  toast("Adding book…");
  try {
    // The Rust side reads the file: on Android the picker gives a content://
    // address that only the fs plugin can open.
    const entry = await api.importPath(path);
    await openBook(entry.id);
  } catch (e) {
    toast(`Couldn't add that book: ${errorText(e)}`, 6000);
  }
}

$("#add-book").addEventListener("click", () => void addBook());

// Desktop: drop files on the window to add them.
if (!isMobile) {
  void getCurrentWebview().onDragDropEvent(async (event) => {
    if (event.payload.type !== "drop") return;
    const paths = event.payload.paths.filter((p) =>
      BOOK_EXTENSIONS.some((ext) => p.toLowerCase().endsWith(`.${ext}`)),
    );
    if (!paths.length) {
      toast("Drop an EPUB, PDF, MOBI, AZW3, FB2 or CBZ file.");
      return;
    }
    let last: BookEntry | null = null;
    for (const p of paths) {
      try {
        last = await api.importPath(p);
      } catch (e) {
        toast(errorText(e), 6000);
      }
    }
    if (last && paths.length === 1) void openBook(last.id);
    else void showLibrary();
  });
}

// ---------- reader ----------

interface FoliateView extends HTMLElement {
  open(file: File): Promise<void>;
  init(opts: { lastLocation?: string | null; showTextStart?: boolean }): Promise<void>;
  goTo(target: string | number): Promise<unknown>;
  goToFraction(fraction: number): Promise<void>;
  goLeft(): Promise<void>;
  goRight(): Promise<void>;
  prev(): Promise<void>;
  next(): Promise<void>;
  getCFI(index: number, range: Range): string;
  close(): void;
  addAnnotation(a: { value: string }): Promise<unknown>;
  deleteAnnotation(a: { value: string }): Promise<unknown>;
  resolveNavigation(target: string): { index: number } | Promise<{ index: number }>;
  search(opts: { query: string }): AsyncGenerator<SearchResult | "done">;
  clearSearch(): void;
  isFixedLayout: boolean;
  book: {
    metadata?: { title?: unknown; author?: unknown };
    toc?: TocItem[];
    dir?: string;
    getCover?(): Promise<Blob | null>;
  };
  renderer: HTMLElement & {
    setStyles?(css: string): void;
    next(): Promise<void>;
    containerPosition?: number;
    getContents?(): { doc?: Document }[];
  };
  lastLocation: { cfi?: string; fraction?: number; tocItem?: { label?: string; href?: string } } | null;
}

type SearchResult =
  | { progress: number }
  | { label: string; subitems: { cfi: string; excerpt: { pre: string; match: string; post: string } }[] };

interface TocItem {
  label: string;
  href: string;
  subitems?: TocItem[];
}

interface Selected {
  range: Range;
  index: number;
}

const reader: {
  view: FoliateView | null;
  entry: BookEntry | null;
  title: string;
  author: string;
  selected: Selected | null;
  saveTimer?: number;
  /** Saved notes, with the section each one is in. */
  notes: { note: Note; index: number }[];
  /** When a note highlight was last tapped, so that tap doesn't also turn the page. */
  annotationAt: number;
} = { view: null, entry: null, title: "", author: "", selected: null, notes: [], annotationAt: 0 };

// ---------- full screen (phones) ----------
// While reading on a phone, Android's status and navigation bars are hidden
// and so are Gloss's own bars. A tap in the middle of the page brings Gloss's
// bars back; a swipe from the screen edge shows Android's for a moment.

function setChrome(visible: boolean) {
  $("#reader").classList.toggle("chrome-hidden", !visible);
  if (!visible) $("#look-menu").hidden = true;
}

function enterImmersive() {
  if (!isMobile) return;
  $("#reader").classList.add("immersive");
  setChrome(false);
  void api.setFullscreen(true).catch(() => {});
  if (!localStorage.getItem("tapHintShown")) {
    localStorage.setItem("tapHintShown", "1");
    toast("Tap the middle of the page for the menu. Tap the sides to turn pages.", 5000);
  }
}

function leaveImmersive() {
  if (!isMobile) return;
  $("#reader").classList.remove("immersive", "chrome-hidden");
  void api.setFullscreen(false).catch(() => {});
}

document.addEventListener("visibilitychange", () => {
  // Android can bring its bars back while Gloss is in the background.
  if (document.visibilityState === "visible" && isMobile && reader.view) void api.setFullscreen(true).catch(() => {});
  applyKeepAwake();
});

// ---------- keep the screen on (a choice in the text menu) ----------

let keepAwake = localStorage.getItem("keepScreenOn") === "1";
let awake = false;

/** Holds the screen on while a book is open and Gloss is in front. */
function applyKeepAwake() {
  const want = keepAwake && !!reader.view && document.visibilityState === "visible";
  if (want === awake) return;
  awake = want;
  api.keepScreenOn(want).catch((e) => {
    awake = false;
    if (want) toast(errorText(e), 6000);
  });
}

$<HTMLInputElement>("#keep-screen-on").checked = keepAwake;
$<HTMLInputElement>("#keep-screen-on").addEventListener("change", (e) => {
  keepAwake = (e.target as HTMLInputElement).checked;
  localStorage.setItem("keepScreenOn", keepAwake ? "1" : "0");
  applyKeepAwake();
});

/** Whether a panel or the text menu is open. */
const popupOpen = () => PANELS.some((p) => !$(p).hidden) || !$("#look-menu").hidden;

// A tap anywhere outside a panel or menu closes it.
document.addEventListener("pointerdown", (e) => {
  const target = e.target as Element | null;
  if (!target || $("#reader").hidden || target.closest("dialog")) return;
  if (!$("#look-menu").hidden && !target.closest("#look-menu, #look-button")) $("#look-menu").hidden = true;
  if (PANELS.some((p) => !$(p).hidden) && !target.closest(".panel, #reader header, #explain-button")) hidePanels();
});

// A tap on a dialog's dimmed backdrop closes it.
document.querySelectorAll("dialog").forEach((dialog) =>
  dialog.addEventListener("click", (e) => {
    if (e.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    if (!inside) dialog.close("cancel");
  }),
);

async function sectionOf(cfi: string): Promise<number> {
  try {
    return (await reader.view!.resolveNavigation(cfi)).index;
  } catch {
    return -1;
  }
}

async function showNoteHighlights(notes: Note[]) {
  reader.notes = [];
  for (const note of notes) {
    if (!note.cfi || note.deleted) continue;
    reader.notes.push({ note, index: await sectionOf(note.cfi) });
  }
}

function closeReader() {
  if (reader.view) leaveImmersive();
  hidePanels();
  $("#explain-button").hidden = true;
  reader.selected = null;
  if (reader.view) {
    const v = reader.view;
    if (reader.entry && v.lastLocation?.cfi) {
      void api.saveProgress(reader.entry.id, v.lastLocation.cfi, v.lastLocation.fraction ?? 0);
    }
    try {
      v.close();
    } catch {
      /* already closed */
    }
    v.remove();
  }
  reader.view = null;
  reader.entry = null;
  reader.notes = [];
  applyKeepAwake();
  searchState.runId++;
}

async function openBook(id: string) {
  closeReader();
  cancelScheduledSync();
  await syncBriefly();
  let entry: BookEntry;
  let file: File;
  try {
    entry = await api.getBook(id);
    const bytes = await api.readBook(id);
    file = new File([bytes as BlobPart], entry.fileName);
  } catch (e) {
    toast(`Couldn't open the book: ${errorText(e)}`, 6000);
    return;
  }

  $("#library").hidden = true;
  $("#sources").hidden = true;
  $("#reader").hidden = false;
  void catchBackButton(true);
  enterImmersive();

  const view = document.createElement("foliate-view") as FoliateView;
  $("#view-host").append(view);
  reader.view = view;
  reader.entry = entry;
  applyKeepAwake();

  view.addEventListener("create-overlay", ((e: CustomEvent<{ index: number }>) => {
    for (const { note, index } of reader.notes) {
      if (index === e.detail.index && note.cfi) void view.addAnnotation({ value: note.cfi });
    }
  }) as EventListener);
  view.addEventListener("draw-annotation", ((e: CustomEvent<{ draw: Function }>) => {
    e.detail.draw(Overlayer.highlight, { color: NOTE_COLOR });
  }) as EventListener);
  view.addEventListener("show-annotation", ((e: CustomEvent<{ value: string }>) => {
    reader.annotationAt = Date.now();
    void openNotes(e.detail.value);
  }) as EventListener);

  try {
    const book = (await isPdfFile(file)) ? await (await import("./pdf")).makePDF(file) : file;
    await view.open(book as File);
  } catch (e) {
    toast(`This file couldn't be opened: ${errorText(e)}`, 6000);
    void showLibrary();
    return;
  }

  reader.title = langText(view.book.metadata?.title) || entry.title;
  reader.author = contributorText(view.book.metadata?.author);
  $("#book-title").textContent = reader.title;
  if (reader.title !== entry.title || reader.author !== entry.author) {
    void api.setBookInfo(entry.id, reader.title, reader.author);
  }

  await showNoteHighlights(entry.notes);
  $("#look-menu .row").hidden = view.isFixedLayout;
  if (!entry.hasCover) {
    void Promise.resolve(view.book.getCover?.())
      .then(async (blob) => {
        const jpeg = blob ? await thumbnail(blob) : null;
        if (jpeg) await api.saveCover(entry.id, jpeg);
      })
      .catch(() => {});
  }

  view.addEventListener("load", onSectionLoad as EventListener);
  view.addEventListener("relocate", onRelocate as EventListener);
  view.renderer.setAttribute("flow", "paginated");
  const pager = view.renderer;
  if (typeof pager.containerPosition === "number") {
    pinWhileSelecting(pager as unknown as Pager, () =>
      (pager.getContents?.() ?? []).some(({ doc }) => {
        const sel = doc?.getSelection();
        return !!sel && !sel.isCollapsed;
      }),
    );
  }
  view.renderer.setAttribute("max-inline-size", "720px");
  applyLook();
  buildToc(view.book.toc ?? []);

  try {
    await view.init({ lastLocation: entry.location, showTextStart: true });
  } catch {
    await view.init({ showTextStart: true });
  }
}

function onSectionLoad(e: CustomEvent<{ doc: Document; index: number }>) {
  const { doc, index } = e.detail;
  doc.addEventListener("keydown", onKey);

  // Taps on the page: the sides turn pages, the middle shows or hides the
  // bars on a phone. A tap that closes a panel or clears a selection does
  // only that.
  const down = { x: 0, y: 0, busy: false };
  doc.addEventListener("pointerdown", (ev) => {
    down.x = ev.clientX;
    down.y = ev.clientY;
    down.busy = reader.selected !== null || popupOpen();
    if (popupOpen()) hidePanels();
  });
  doc.addEventListener("click", (ev) => {
    if (down.busy || Math.hypot(ev.clientX - down.x, ev.clientY - down.y) > 12) return;
    if ((ev.target as Element | null)?.closest?.("a, button, input, select, textarea")) return;
    if (doc.getSelection()?.toString().trim()) return;
    const frame = doc.defaultView?.frameElement as HTMLElement | null | undefined;
    const x = (frame?.getBoundingClientRect().left ?? 0) + ev.clientX;
    const at = Date.now();
    setTimeout(() => {
      if (reader.annotationAt >= at - 50) return;
      const v = reader.view;
      if (!v) return;
      const w = window.innerWidth;
      if (x < w * 0.3) void v.goLeft();
      else if (x > w * 0.7) void v.goRight();
      else if (isMobile) setChrome($("#reader").classList.contains("chrome-hidden"));
    }, 0);
  });
  // On a touch screen this also stops foliate-js turning pages while the
  // selection handles are dragged near the edge of the page.
  takeSelectionEvents(
    doc,
    () => {
      const sel = doc.getSelection();
      if (sel && !sel.isCollapsed && sel.rangeCount && sel.toString().trim()) {
        reader.selected = { range: sel.getRangeAt(0).cloneRange(), index };
        $("#explain-button").hidden = false;
      } else if (reader.selected && reader.selected.range.startContainer.ownerDocument === doc) {
        reader.selected = null;
        $("#explain-button").hidden = true;
      }
    },
    isMobile,
  );
}

function onRelocate(e: CustomEvent<{ fraction: number; cfi: string; tocItem?: { label?: string; href?: string } }>) {
  const { fraction, cfi, tocItem } = e.detail;
  $<HTMLInputElement>("#progress").value = String(fraction ?? 0);
  $("#progress-label").textContent = `${Math.round((fraction ?? 0) * 100)}%`;
  $("#chapter-title").textContent = tocItem?.label?.trim() ?? "";
  markTocCurrent(tocItem?.href);
  const entry = reader.entry;
  if (!entry || !cfi) return;
  clearTimeout(reader.saveTimer);
  reader.saveTimer = window.setTimeout(() => {
    void api.saveProgress(entry.id, cfi, fraction ?? 0).catch(console.error);
    scheduleSync(30000);
  }, 800);
}

function onKey(e: KeyboardEvent) {
  const target = e.target as HTMLElement | null;
  if (target?.closest?.("input, textarea, select, dialog")) return;
  const v = reader.view;
  if (!v || $("#reader").hidden) return;
  switch (e.key) {
    case "ArrowLeft":
    case "h":
      void v.goLeft();
      break;
    case "ArrowRight":
    case "l":
      void v.goRight();
      break;
    case "PageUp":
      void v.prev();
      break;
    case "PageDown":
    case " ":
      void v.next();
      break;
    case "e":
    case "E":
      if (reader.selected) void startExplain();
      break;
    case "Escape":
      hidePanels();
      break;
    default:
      return;
  }
  e.preventDefault();
}

document.addEventListener("keydown", onKey);
$("#prev").addEventListener("click", () => void reader.view?.goLeft());
$("#next").addEventListener("click", () => void reader.view?.goRight());
$("#progress").addEventListener("change", (e) => {
  void reader.view?.goToFraction(Number((e.target as HTMLInputElement).value));
});
$("#back").addEventListener("click", () => void showLibrary());

// Look menu
$("#look-button").addEventListener("click", () => {
  $("#look-menu").hidden = !$("#look-menu").hidden;
});
document.querySelectorAll<HTMLButtonElement>("[data-font]").forEach((b) =>
  b.addEventListener("click", () => {
    const step = Number(b.dataset.font) * 0.1;
    look.fontScale = Math.min(2, Math.max(0.7, Math.round((look.fontScale + step) * 10) / 10));
    applyLook();
  }),
);
document.querySelectorAll<HTMLButtonElement>("[data-theme]").forEach((b) =>
  b.addEventListener("click", () => {
    look.theme = b.dataset.theme as Theme;
    applyLook();
  }),
);

// ---------- panels ----------

const PANELS = ["#explain-panel", "#toc-panel", "#notes-panel", "#search-panel"];

function showPanel(id: string) {
  if (id !== "#explain-panel") void stopReading();
  for (const p of PANELS) $(p).hidden = p !== id;
  $("#look-menu").hidden = true;
  $("#reader").classList.add("panel-open");
}

function hidePanels() {
  if (!$("#search-panel").hidden) {
    searchState.runId++;
    reader.view?.clearSearch();
  }
  for (const p of PANELS) $(p).hidden = true;
  $("#reader").classList.remove("panel-open");
  $("#look-menu").hidden = true;
  void stopReading();
  explainState.runId++;
  explainState.busy = false;
}

document.querySelectorAll(".close-panel").forEach((b) => b.addEventListener("click", hidePanels));
$("#explain-close").addEventListener("click", hidePanels);

function buildToc(items: TocItem[]) {
  const nav = $("#toc");
  nav.innerHTML = "";
  const add = (list: TocItem[], level: number) => {
    for (const item of list) {
      const a = document.createElement("a");
      a.href = "#";
      a.textContent = item.label?.trim() || "Untitled";
      a.className = `level-${Math.min(level, 3)}`;
      a.dataset.href = item.href;
      a.addEventListener("click", (e) => {
        e.preventDefault();
        void reader.view?.goTo(item.href);
        if (window.innerWidth <= 720) hidePanels();
      });
      nav.append(a);
      if (item.subitems?.length) add(item.subitems, level + 1);
    }
  };
  add(items, 0);
  if (!items.length) nav.innerHTML = `<p class="muted" style="padding:0 16px">This book has no table of contents.</p>`;
}

function markTocCurrent(href?: string) {
  document.querySelectorAll<HTMLAnchorElement>("#toc a").forEach((a) => {
    a.classList.toggle("current", !!href && a.dataset.href === href);
  });
}

$("#toc-button").addEventListener("click", () => {
  if ($("#toc-panel").hidden) showPanel("#toc-panel");
  else hidePanels();
});

async function openNotes(cfi?: string) {
  showPanel("#notes-panel");
  await renderNotes();
  if (!cfi) return;
  const el = document.querySelector<HTMLElement>(`#notes .note[data-cfi="${CSS.escape(cfi)}"]`);
  if (el) {
    el.scrollIntoView({ block: "center" });
    el.classList.add("flash");
  }
}

async function renderNotes() {
  const box = $("#notes");
  box.innerHTML = "";
  if (!reader.entry) return;
  const entry = await api.getBook(reader.entry.id);
  reader.entry = entry;
  const notes = liveNotes(entry.notes);
  if (!notes.length) {
    box.innerHTML = `<p class="muted" style="padding:0 16px">No notes yet. Explain a passage, then save it as a note.</p>`;
    return;
  }
  for (const note of [...notes].reverse()) {
    const el = document.createElement("div");
    el.className = "note";
    if (note.cfi) el.dataset.cfi = note.cfi;
    el.innerHTML = `
      <div class="note-quote" title="Go to this passage">${escapeHTML(note.selection)}</div>
      <div class="note-text">${renderText(note.explanation)}</div>
      <div class="note-foot">
        <span class="muted small">${escapeHTML(note.chapter ?? "")}</span>
        <div class="spacer"></div>
        <button class="link small delete">Delete</button>
      </div>`;
    el.querySelector(".note-quote")!.addEventListener("click", () => {
      if (note.cfi) void reader.view?.goTo(note.cfi);
    });
    el.querySelector(".delete")!.addEventListener("click", async () => {
      await api.deleteNote(entry.id, note.id);
      if (note.cfi) void reader.view?.deleteAnnotation({ value: note.cfi });
      reader.notes = reader.notes.filter((n) => n.note.id !== note.id);
      void renderNotes();
      scheduleSync();
    });
    box.append(el);
  }
}

$("#notes-button").addEventListener("click", () => {
  if ($("#notes-panel").hidden) void openNotes();
  else hidePanels();
});

// ---------- explain ----------

const explainState: {
  runId: number;
  base: ExplainRequest | null;
  /** Turns after the first user message: answer, question, answer, … */
  turns: Turn[];
  cfi: string | null;
  chapter: string;
  busy: boolean;
} = { runId: 0, base: null, turns: [], cfi: null, chapter: "", busy: false };

$("#explain-button").addEventListener("pointerdown", (e) => e.preventDefault());
$("#explain-button").addEventListener("click", () => void startExplain());

async function startExplain() {
  const sel = reader.selected;
  const view = reader.view;
  if (!sel || !view) return;
  const ctx = contextOf(sel.range);
  if (!ctx.selection) return;

  if (settings && !hasKey()) await refreshSettings();

  const chapter = view.lastLocation?.tocItem?.label?.trim() ?? "";
  let cfi: string | null = null;
  try {
    cfi = view.getCFI(sel.index, sel.range);
  } catch {
    cfi = null;
  }

  explainState.base = {
    selection: ctx.selection,
    before: ctx.before,
    after: ctx.after,
    bookTitle: reader.title,
    author: reader.author,
    chapter,
    followUps: [],
  };
  explainState.turns = [];
  explainState.cfi = cfi;
  explainState.chapter = chapter;
  void stopReading();

  $("#explain-quote").textContent = ctx.selection;
  $("#explain-thread").innerHTML = "";
  $("#explain-meta").textContent = "";
  $<HTMLButtonElement>("#save-note").disabled = true;
  $("#explain-button").hidden = true;
  showPanel("#explain-panel");
  await runExplain();
}

async function runExplain() {
  const base = explainState.base;
  if (!base) return;
  const runId = ++explainState.runId;
  explainState.busy = true;
  setFollowupEnabled(false);

  const thread = $("#explain-thread");
  const answer = document.createElement("div");
  answer.className = "answer thinking";
  thread.append(answer);
  answer.scrollIntoView({ block: "end" });

  let text = "";
  const paint = () => {
    answer.classList.toggle("thinking", !text);
    answer.innerHTML = renderText(text);
    thread.scrollTop = thread.scrollHeight;
  };

  const request: ExplainRequest = { ...base, followUps: explainState.turns };
  try {
    await api.explain(request, (event) => {
      if (runId !== explainState.runId) return;
      switch (event.type) {
        case "delta":
          text += event.text;
          answer.classList.add("streaming");
          paint();
          break;
        case "replace":
          text = event.text;
          paint();
          break;
        case "done":
          answer.classList.remove("streaming", "thinking");
          $("#explain-meta").textContent = event.cached ? "From earlier" : "";
          break;
        case "error":
          answer.classList.remove("streaming", "thinking");
          answer.innerHTML = `<p class="error">${escapeHTML(event.message)}</p>`;
          if (/api key/i.test(event.message)) {
            const btn = document.createElement("button");
            btn.className = "link";
            btn.textContent = "Open Settings";
            btn.addEventListener("click", () => void openSettings());
            answer.append(btn);
          }
          text = "";
          break;
      }
    });
  } catch (e) {
    if (runId === explainState.runId) {
      answer.classList.remove("streaming", "thinking");
      answer.innerHTML = `<p class="error">${escapeHTML(errorText(e))}</p>`;
      text = "";
    }
  }

  if (runId !== explainState.runId) return;
  explainState.busy = false;
  answer.classList.remove("streaming", "thinking");
  if (text) explainState.turns.push({ role: "assistant", text });
  $<HTMLButtonElement>("#save-note").disabled = !explainState.turns.length;
  setFollowupEnabled(true);
}

// Read aloud: the speaker button reads the selection shown in the window.
$("#read-aloud").addEventListener("click", async () => {
  if (isSpeaking()) return void stopReading();
  const text = $("#explain-quote").textContent ?? "";
  try {
    await readAloud(text);
  } catch (e) {
    toast(errorText(e), 7000);
  }
});
onSpeechChange((on) => {
  const b = $("#read-aloud");
  b.setAttribute("aria-pressed", String(on));
  const label = on ? "Stop reading aloud" : "Read the selection aloud";
  b.setAttribute("aria-label", label);
  b.title = label;
});
onSpeechError((message) => toast(message, 7000));

function setFollowupEnabled(on: boolean) {
  $<HTMLInputElement>("#followup-input").disabled = !on;
  $<HTMLButtonElement>("#followup-form button").disabled = !on;
}

$("#followup-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $<HTMLInputElement>("#followup-input");
  const q = input.value.trim();
  if (!q || explainState.busy || !explainState.base) return;
  if (!explainState.turns.length) {
    toast("Wait for the first explanation, or close and try again.");
    return;
  }
  input.value = "";
  const qEl = document.createElement("div");
  qEl.className = "question";
  qEl.textContent = q;
  $("#explain-thread").append(qEl);
  explainState.turns.push({ role: "user", text: q });
  void runExplain();
});

$("#save-note").addEventListener("click", async () => {
  const entry = reader.entry;
  const base = explainState.base;
  if (!entry || !base) return;
  // The note keeps the whole exchange: first answer, then any follow-ups.
  const explanation = explainState.turns
    .map((t) => (t.role === "user" ? `Q: ${t.text}` : t.text))
    .join("\n\n");
  try {
    const note = await api.addNote(entry.id, {
      selection: base.selection,
      explanation,
      cfi: explainState.cfi,
      chapter: explainState.chapter || null,
    });
    if (note.cfi && reader.view) {
      reader.notes.push({ note, index: await sectionOf(note.cfi) });
      void reader.view.addAnnotation({ value: note.cfi });
    }
    toast("Saved to notes");
    scheduleSync();
    $<HTMLButtonElement>("#save-note").disabled = true;
  } catch (e) {
    toast(`Couldn't save the note: ${errorText(e)}`);
  }
});

// ---------- search ----------

const searchState = { runId: 0 };

$("#search-button").addEventListener("click", () => {
  if ($("#search-panel").hidden) {
    showPanel("#search-panel");
    $<HTMLInputElement>("#search-input").focus();
  } else hidePanels();
});

$("#search-form").addEventListener("submit", (e) => {
  e.preventDefault();
  void runSearch($<HTMLInputElement>("#search-input").value.trim());
});

async function runSearch(query: string) {
  const view = reader.view;
  const status = $("#search-status");
  const results = $("#search-results");
  results.innerHTML = "";
  if (!view || !query) return;
  if (view.isFixedLayout) {
    status.textContent = "Search isn't available for PDFs yet.";
    return;
  }
  const runId = ++searchState.runId;
  view.clearSearch();
  status.textContent = "Searching…";
  let count = 0;
  try {
    for await (const result of view.search({ query })) {
      if (runId !== searchState.runId) return;
      if (result === "done") break;
      if ("progress" in result) {
        status.textContent = `Searching… ${Math.round(result.progress * 100)}%`;
        continue;
      }
      const group = document.createElement("div");
      group.className = "group";
      group.textContent = result.label || "";
      results.append(group);
      for (const { cfi, excerpt } of result.subitems) {
        count++;
        const a = document.createElement("a");
        a.href = "#";
        a.innerHTML = `${escapeHTML(excerpt.pre)}<mark>${escapeHTML(excerpt.match)}</mark>${escapeHTML(excerpt.post)}`;
        a.addEventListener("click", (ev) => {
          ev.preventDefault();
          void view.goTo(cfi);
          if (window.innerWidth <= 720) $("#search-panel").hidden = true;
        });
        results.append(a);
      }
    }
  } catch (e) {
    if (runId === searchState.runId) status.textContent = `Search failed: ${errorText(e)}`;
    return;
  }
  if (runId !== searchState.runId) return;
  status.textContent = count ? `${count} result${count > 1 ? "s" : ""}` : "No results.";
}

// ---------- find books (book sources) ----------

const finder: {
  source: BookSource | null;
  query: string;
  next?: string;
  runId: number;
  covers: string[];
} = { source: null, query: "", runId: 0, covers: [] };

function renderSourcePicker() {
  const picker = $("#source-picker");
  picker.innerHTML = "";
  const sources = allSources();
  const wanted = localStorage.getItem("bookSource");
  finder.source = sources.find((s) => s.id === wanted) ?? sources[0];
  for (const source of sources) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "chip";
    chip.textContent = source.name;
    chip.title = source.description;
    chip.setAttribute("aria-pressed", String(source.id === finder.source.id));
    chip.addEventListener("click", () => {
      localStorage.setItem("bookSource", source.id);
      renderSourcePicker();
      void startSourceSearch();
    });
    picker.append(chip);
  }
  const add = document.createElement("button");
  add.type = "button";
  add.className = "chip add-chip";
  add.textContent = "+ Add catalog";
  add.addEventListener("click", () => {
    $<HTMLInputElement>("#catalog-name").value = "";
    $<HTMLInputElement>("#catalog-url").value = "";
    $<HTMLDialogElement>("#catalog-dialog").showModal();
  });
  const plugins = document.createElement("button");
  plugins.type = "button";
  plugins.className = "chip add-chip";
  plugins.textContent = "+ Plugins";
  plugins.addEventListener("click", () => openPlugins(pluginsChanged));
  picker.append(plugins, add);
  const about = document.createElement("div");
  about.className = "source-about muted small";
  about.textContent = finder.source.description;
  if (finder.source.removable) {
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "link small";
    remove.textContent = "Remove this catalog";
    const source = finder.source;
    remove.addEventListener("click", async () => {
      if (!(await ask(`Remove the catalog "${source.name}"?`, { title: "Remove catalog", kind: "warning" }))) return;
      removeCatalog(source.id);
      localStorage.removeItem("bookSource");
      renderSourcePicker();
      clearSourceResults("");
    });
    about.append(" ", remove);
  }
  picker.append(about);
}

/** Shows the new list of sources; searches again if the chosen one went away or was updated. */
function pluginsChanged() {
  const before = finder.source;
  renderSourcePicker();
  if (before?.id !== finder.source?.id || before?.id.startsWith("plugin:")) void startSourceSearch();
}

function clearSourceResults(status: string) {
  finder.runId++;
  for (const url of finder.covers) URL.revokeObjectURL(url);
  finder.covers = [];
  finder.next = undefined;
  $("#source-results").innerHTML = "";
  $("#source-more").hidden = true;
  $("#source-status").textContent = status;
}

async function showSources() {
  closeReader();
  $("#library").hidden = true;
  $("#reader").hidden = true;
  $("#sources").hidden = false;
  void catchBackButton(true);
  renderSourcePicker();
  if (!$("#source-results").childElementCount) void startSourceSearch();
}

/** Searches the chosen source. Some list popular books when the box is empty. */
async function startSourceSearch() {
  const source = finder.source;
  if (!source) return;
  finder.query = $<HTMLInputElement>("#source-query").value.trim();
  if (!finder.query && !source.browse) {
    clearSourceResults("Type a title or author to search.");
    return;
  }
  clearSourceResults(finder.query ? "Searching…" : "Loading books…");
  await loadSourcePage();
}

async function loadSourcePage(cursor?: string) {
  const source = finder.source!;
  const runId = finder.runId;
  const more = $<HTMLButtonElement>("#source-more");
  more.disabled = true;
  try {
    const page = await source.search(finder.query, cursor);
    if (runId !== finder.runId) return;
    finder.next = page.next;
    for (const result of page.results) $("#source-results").append(resultRow(result, source.hosts));
    const count = $("#source-results").childElementCount;
    $("#source-status").textContent = count
      ? finder.query
        ? ""
        : `Popular on ${source.name}`
      : "Nothing found. Try other words.";
  } catch (e) {
    if (runId !== finder.runId) return;
    $("#source-status").textContent = `Couldn't search ${source.name}: ${errorText(e)}`;
  } finally {
    if (runId === finder.runId) {
      more.disabled = false;
      more.hidden = !finder.next;
    }
  }
}

function resultRow(result: BookResult, hosts?: string[]) {
  const row = document.createElement("div");
  row.className = "source-result";
  row.innerHTML = `
    <div class="result-cover" style="background:${coverColor(result.id)}"></div>
    <div class="result-meta">
      <div class="title">${escapeHTML(result.title)}</div>
      <div class="muted small">${escapeHTML(result.author || "Unknown author")} · ${escapeHTML(result.format)}</div>
    </div>
    <button class="primary">Add</button>`;
  if (result.cover) {
    const runId = finder.runId;
    void api
      .remoteImage(result.cover, hosts)
      .then((url) => {
        if (runId !== finder.runId) return URL.revokeObjectURL(url);
        finder.covers.push(url);
        const img = document.createElement("img");
        img.alt = "";
        img.onload = () => row.querySelector(".result-cover")!.replaceChildren(img);
        img.src = url;
      })
      .catch(() => {});
  }
  const button = row.querySelector("button")!;
  let added: BookEntry | null = null;
  button.addEventListener("click", async () => {
    if (added) return void openBook(added.id);
    button.disabled = true;
    button.textContent = "Adding…";
    try {
      const { url, name } = await result.download();
      added = await api.importUrl(url, name, hosts);
      button.textContent = "Read";
      button.classList.remove("primary");
      toast(`Added "${result.title}" to your library`);
    } catch (e) {
      button.textContent = "Add";
      toast(`Couldn't add that book: ${errorText(e)}`, 6000);
    } finally {
      button.disabled = false;
    }
  });
  return row;
}

$("#find-books").addEventListener("click", () => void showSources());
$("#sources-back").addEventListener("click", () => void showLibrary());
$("#source-search").addEventListener("submit", (e) => {
  e.preventDefault();
  void startSourceSearch();
});
$("#source-more").addEventListener("click", () => {
  if (finder.next) void loadSourcePage(finder.next);
});
$("#catalog-form").addEventListener("submit", (e) => {
  const submitter = (e as SubmitEvent).submitter as HTMLButtonElement | null;
  if (submitter?.value !== "save") return;
  try {
    const catalog = addCatalog($<HTMLInputElement>("#catalog-name").value, $<HTMLInputElement>("#catalog-url").value);
    localStorage.setItem("bookSource", catalog.id);
    renderSourcePicker();
    void startSourceSearch();
  } catch (err) {
    e.preventDefault();
    toast(errorText(err), 5000);
  }
});

// ---------- updates (Android) ----------

function showUpdate() {
  const view = updateView(update, isAndroid);
  // The offer shows in the library's banner and in Settings > About.
  $("#update-banner").hidden = !view.offer;
  $("#update-text").textContent = view.text;
  $("#about-update").hidden = !view.offer;
  $("#about-update-text").textContent = view.text;
  for (const id of ["#update-install", "#about-install"]) {
    const button = $<HTMLButtonElement>(id);
    button.textContent = view.button;
    button.disabled = view.busy;
  }
  const checkBtn = $<HTMLButtonElement>("#check-update");
  checkBtn.hidden = !isAndroid;
  checkBtn.disabled = update.checking;
  checkBtn.textContent = update.checking ? "Checking…" : "Check for updates";
  $("#app-version").textContent = view.version;
}

onUpdateChange(showUpdate);
$("#update-install").addEventListener("click", () => void installUpdate());
$("#about-install").addEventListener("click", () => void installUpdate());
$("#check-update").addEventListener("click", () => void checkForUpdate(true));
void currentVersion().then(showUpdate);
if (isAndroid) {
  void checkForUpdate();
  setInterval(() => void checkForUpdate(), 30 * 60 * 1000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void checkForUpdate();
  });
}

// ---------- start ----------

applyLook();
void refreshSettings().then(() => showLibrary());
