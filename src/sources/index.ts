// The book-source registry: the built-in sources plus OPDS catalogs you add.
// To add a built-in source, write a module that returns a BookSource and list
// it in `builtIns` below.
import { invoke } from "@tauri-apps/api/core";
import { internetArchive } from "./archive";
import { gutenberg } from "./gutenberg";
import { opdsCatalog, type Catalog } from "./opds";
import type { BookSource, FetchText } from "./types";

export type { BookResult, BookSource } from "./types";

export const fetchText: FetchText = (url) => invoke<string>("fetch_text", { url });

const builtIns: BookSource[] = [gutenberg(fetchText), internetArchive(fetchText)];

const KEY = "opdsCatalogs";

export function catalogs(): Catalog[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "[]");
  } catch {
    return [];
  }
}

function saveCatalogs(list: Catalog[]) {
  localStorage.setItem(KEY, JSON.stringify(list));
}

export function addCatalog(name: string, url: string): Catalog {
  const parsed = new URL(url.trim());
  if (parsed.protocol !== "https:" && parsed.hostname !== "127.0.0.1") {
    throw new Error("Catalog addresses must start with https://");
  }
  const catalog = { id: `opds:${Date.now().toString(36)}`, name: name.trim() || parsed.hostname, url: parsed.toString() };
  saveCatalogs([...catalogs(), catalog]);
  return catalog;
}

export function removeCatalog(id: string) {
  saveCatalogs(catalogs().filter((c) => c.id !== id));
}

export function allSources(): BookSource[] {
  return [...builtIns, ...catalogs().map((c) => opdsCatalog(c, fetchText))];
}
