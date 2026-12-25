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

async function refreshSettings() {
  try {
    settings = await api.getSettings();
  } catch (e) {
    console.error(e);
  }
  $("#key-banner").hidden = !settings || settings.hasApiKey;
}

async function openSettings() {
  await refreshSettings();
  const s = settings;
  const key = $<HTMLInputElement>("#api-key");
  key.value = "";
  key.placeholder = s?.hasApiKey ? `Saved (${s.apiKeyHint}). Type to replace.` : "sk-ant-…";
  $("#api-key-status").textContent = s?.hasApiKey
    ? "A key is saved on this device."
    : "No key saved yet. Create one at platform.claude.com.";
  $<HTMLInputElement>("#language").value = s?.language ?? "English";
  $<HTMLInputElement>("#model").value = s?.model ?? "";
  $<HTMLSelectElement>("#effort").value = s?.effort ?? "low";
  $<HTMLInputElement>("#sync-url").value = s?.syncUrl ?? "";
  const syncKey = $<HTMLInputElement>("#sync-key");
  syncKey.value = "";
  syncKey.placeholder = s?.hasSyncKey ? "Saved. Type to replace." : "eyJ…";
  $<HTMLInputElement>("#sync-code").value = s?.syncCode ?? "";
  showSyncStatus();
  $<HTMLDialogElement>("#settings-dialog").showModal();
}

async function storeSettings(apiKey: string | null, quiet = false) {
  const syncKey = $<HTMLInputElement>("#sync-key").value.trim();
  try {
    settings = await api.saveSettings({
      apiKey,
      model: $<HTMLInputElement>("#model").value,
      effort: $<HTMLSelectElement>("#effort").value,
      language: $<HTMLInputElement>("#language").value,
      syncUrl: $<HTMLInputElement>("#sync-url").value,
      syncKey: syncKey ? syncKey : null,
      syncCode: $<HTMLInputElement>("#sync-code").value,
    });
    $("#key-banner").hidden = settings.hasApiKey;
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
  const key = $<HTMLInputElement>("#api-key").value.trim();
  void storeSettings(key ? key : null);
});

$("#clear-key").addEventListener("click", async () => {
  $<HTMLDialogElement>("#settings-dialog").close();
  await storeSettings("");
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
  const key = $<HTMLInputElement>("#api-key").value.trim();
  if (!(await storeSettings(key ? key : null, true))) return;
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
      if ($<HTMLDialogElement>("#settings-dialog").open) $<HTMLDialogElement>("#settings-dialog").close();
      else if (panelOpen) hidePanels();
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
  renderer: HTMLElement & { setStyles?(css: string): void; next(): Promise<void> };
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
} = { view: null, entry: null, title: "", author: "", selected: null, notes: [] };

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
  $("#reader").hidden = false;
  void catchBackButton(true);

  const view = document.createElement("foliate-view") as FoliateView;
  $("#view-host").append(view);
  reader.view = view;
  reader.entry = entry;

  view.addEventListener("create-overlay", ((e: CustomEvent<{ index: number }>) => {
    for (const { note, index } of reader.notes) {
      if (index === e.detail.index && note.cfi) void view.addAnnotation({ value: note.cfi });
    }
  }) as EventListener);
  view.addEventListener("draw-annotation", ((e: CustomEvent<{ draw: Function }>) => {
    e.detail.draw(Overlayer.highlight, { color: NOTE_COLOR });
  }) as EventListener);
  view.addEventListener("show-annotation", ((e: CustomEvent<{ value: string }>) => {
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
  doc.addEventListener("selectionchange", () => {
    const sel = doc.getSelection();
    if (sel && !sel.isCollapsed && sel.rangeCount && sel.toString().trim()) {
      reader.selected = { range: sel.getRangeAt(0).cloneRange(), index };
      $("#explain-button").hidden = false;
    } else if (reader.selected && reader.selected.range.startContainer.ownerDocument === doc) {
      reader.selected = null;
      $("#explain-button").hidden = true;
    }
  });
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

  if (settings && !settings.hasApiKey) await refreshSettings();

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

// ---------- updates (Android) ----------

function showUpdate() {
  const banner = $("#update-banner");
  const text = $("#update-text");
  const button = $<HTMLButtonElement>("#update-install");
  banner.hidden = !update.url;
  button.hidden = false;
  button.disabled = false;
  button.textContent = "Install";
  if (update.error && update.phase === "failed") {
    text.textContent = update.error;
    button.textContent = "Try again";
  } else if (update.phase === "downloading") {
    text.textContent = `Downloading Gloss ${update.latest}… ${update.percent}%`;
    button.disabled = true;
  } else if (update.phase === "permission") {
    text.textContent = "Allow installs from Gloss in the screen that opened, then tap Install again.";
  } else if (update.phase === "installing") {
    text.textContent = `Confirm the install of Gloss ${update.latest} in Android's installer.`;
  } else {
    text.textContent = `Gloss ${update.latest} is ready to install.`;
  }
  const checkBtn = $<HTMLButtonElement>("#check-update");
  checkBtn.hidden = !isAndroid;
  checkBtn.disabled = update.checking;
  checkBtn.textContent = update.checking ? "Checking…" : "Check for updates";
  const version = $("#app-version");
  version.textContent = update.current ? `Gloss ${update.current}` : "";
  if (isAndroid && update.checkedAt && !update.checking) {
    version.textContent += update.error
      ? ` · ${update.error}`
      : update.url
        ? ` · ${update.latest} is available`
        : " · up to date";
  }
}

onUpdateChange(showUpdate);
$("#update-install").addEventListener("click", () => void installUpdate());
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
