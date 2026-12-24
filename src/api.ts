// Typed wrappers around the Rust commands in src-tauri.
import { Channel, invoke } from "@tauri-apps/api/core";

export interface Note {
  id: string;
  selection: string;
  explanation: string;
  cfi: string | null;
  chapter: string | null;
  createdAt: number;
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
}

export interface Settings {
  hasApiKey: boolean;
  apiKeyHint: string;
  model: string;
  effort: string;
  language: string;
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

export const importBook = (bytes: Uint8Array, name: string) =>
  invoke<BookEntry>("import_book", bytes, {
    headers: { "x-file-name": encodeURIComponent(name) },
  });

export const importPath = (path: string) =>
  invoke<BookEntry>("import_path", { path });

export const listBooks = () => invoke<BookEntry[]>("list_books");

export const getBook = (id: string) => invoke<BookEntry>("get_book", { id });

export const readBook = (id: string) => invoke<ArrayBuffer>("read_book", { id });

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

export const saveCover = (id: string, jpeg: Uint8Array) =>
  invoke<void>("save_cover", jpeg, { headers: { "x-book-id": id } });

export const readCover = (id: string) => invoke<ArrayBuffer>("read_cover", { id });

export const getSettings = () => invoke<Settings>("get_settings");

export const saveSettings = (update: {
  apiKey: string | null;
  model: string;
  effort: string;
  language: string;
}) => invoke<Settings>("save_settings", { update });

/** Streams an explanation; `onEvent` gets each piece as it arrives. */
export function explain(request: ExplainRequest, onEvent: (e: ExplainEvent) => void) {
  const channel = new Channel<ExplainEvent>();
  channel.onmessage = onEvent;
  return invoke<void>("explain", { request, onEvent: channel });
}
