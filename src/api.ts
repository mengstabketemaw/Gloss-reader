// Typed wrappers around the Rust commands in src-tauri.
import { Channel, convertFileSrc, invoke } from "@tauri-apps/api/core";

export interface Note {
  id: string;
  selection: string;
  explanation: string;
  cfi: string | null;
  chapter: string | null;
  createdAt: number;
  updatedAt: number;
  deleted: boolean;
}

export interface BookEntry {
  id: string;
  fileName: string;
  title: string;
  author: string;
  addedAt: number;
  lastOpened: number;
  location: string | null;
  progress: number;
  notes: Note[];
  hasCover: boolean;
  progressUpdatedAt: number;
}

export type Provider = "claude" | "gemini";

export interface Settings {
  provider: Provider;
  hasGeminiKey: boolean;
  geminiModel: string;
  hasApiKey: boolean;
  apiKeyHint: string;
  model: string;
  effort: string;
  language: string;
  syncUrl: string;
  hasSyncKey: boolean;
  syncCode: string;
  syncReady: boolean;
}

export interface SyncResult {
  received: number;
  sent: number;
  at: number;
}

export interface Turn {
  role: "user" | "assistant";
  text: string;
}

export interface ExplainRequest {
  selection: string;
  before: string;
  after: string;
  bookTitle: string;
  author: string;
  chapter: string;
  followUps: Turn[];
}

export type ExplainEvent =
  | { type: "delta"; text: string }
  | { type: "replace"; text: string }
  | { type: "done"; cached: boolean; model: string }
  | { type: "error"; message: string };

export const importPath = (path: string) =>
  invoke<BookEntry>("import_path", { path });

export const listBooks = () => invoke<BookEntry[]>("list_books");

export const getBook = (id: string) => invoke<BookEntry>("get_book", { id });

/** Binary IPC answers arrive as an ArrayBuffer on desktop, but can arrive as
 * a plain array of numbers on Android, so accept both. */
function toBytes(x: unknown): Uint8Array {
  if (x instanceof ArrayBuffer) return new Uint8Array(x);
  if (x instanceof Uint8Array) return x;
  if (Array.isArray(x)) return Uint8Array.from(x as number[]);
  throw new Error("The app sent the file in an unexpected form");
}

export const bookPaths = (id: string) =>
  invoke<{ book: string; cover: string | null }>("book_paths", { id });

/** A book's bytes: loaded straight from disk through the asset protocol,
 * or over IPC if that doesn't work. */
export async function readBook(id: string): Promise<Uint8Array> {
  try {
    const { book } = await bookPaths(id);
    const res = await fetch(convertFileSrc(book));
    if (res.ok) {
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length) return bytes;
    }
  } catch {
    /* fall back to IPC */
  }
  return toBytes(await invoke("read_book", { id }));
}

/** A URL for the book's cover image, or null. */
export async function coverUrl(id: string): Promise<string | null> {
  try {
    const { cover } = await bookPaths(id);
    if (cover) return convertFileSrc(cover);
  } catch {
    /* fall back to IPC */
  }
  try {
    const bytes = toBytes(await invoke("read_cover", { id }));
    return URL.createObjectURL(new Blob([bytes as BlobPart], { type: "image/jpeg" }));
  } catch {
    return null;
  }
}

export const setBookInfo = (id: string, title: string, author: string) =>
  invoke<void>("set_book_info", { id, title, author });

export const saveProgress = (id: string, location: string, progress: number) =>
  invoke<void>("save_progress", { id, location, progress });

export const addNote = (
  id: string,
  note: { selection: string; explanation: string; cfi: string | null; chapter: string | null },
) => invoke<Note>("add_note", { id, note });

export const deleteNote = (id: string, noteId: string) =>
  invoke<void>("delete_note", { id, noteId });

export const removeBook = (id: string) => invoke<void>("remove_book", { id });

// Sent as a plain array: Android's IPC can't carry raw binary request bodies.
export const saveCover = (id: string, jpeg: Uint8Array) =>
  invoke<void>("save_cover", { id, jpeg: Array.from(jpeg) });

export const getSettings = () => invoke<Settings>("get_settings");

export const saveSettings = (update: {
  provider?: Provider;
  apiKey: string | null;
  geminiKey?: string | null;
  geminiModel?: string | null;
  model: string;
  effort: string;
  language: string;
  syncUrl?: string | null;
  syncKey?: string | null;
  syncCode?: string | null;
}) => invoke<Settings>("save_settings", { update });

export const syncNow = () => invoke<SyncResult>("sync_now");

export const newSyncCode = () => invoke<string>("new_sync_code");

/** Streams an explanation; `onEvent` gets each piece as it arrives. */
export function explain(request: ExplainRequest, onEvent: (e: ExplainEvent) => void) {
  const channel = new Channel<ExplainEvent>();
  channel.onmessage = onEvent;
  return invoke<void>("explain", { request, onEvent: channel });
}

/** Downloads a book from a book source and adds it to the library. */
export const importUrl = (url: string, name: string, hosts?: string[]) =>
  invoke<BookEntry>("import_url", { url, name, hosts });

/** A search result's cover, fetched by the app, as a blob URL. */
export async function remoteImage(url: string, hosts?: string[]): Promise<string> {
  const bytes = toBytes(await invoke("fetch_image", { url, hosts }));
  return URL.createObjectURL(new Blob([bytes as BlobPart]));
}

/** Android: hides or shows the status and navigation bars. */
export const setFullscreen = (on: boolean) => invoke<void>("set_fullscreen", { on });

/** Keeps the screen on (Android, and Linux through systemd-inhibit), or lets it turn off. */
export const keepScreenOn = (on: boolean) => invoke<void>("keep_screen_on", { on });
