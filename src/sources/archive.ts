// Internet Archive: books that anyone may download (lending-only books are
// left out), as EPUB.
import type { BookSource, FetchText, SearchPage } from "./types";

const ROWS = 20;

interface Doc {
  identifier: string;
  title?: string;
  creator?: string | string[];
}

export function searchUrl(query: string, page: number) {
  const q =
    `(${query}) AND mediatype:texts AND format:EPUB` +
    " AND NOT access-restricted-item:true AND NOT collection:inlibrary AND NOT collection:printdisabled";
  const params = new URLSearchParams({ q, rows: String(ROWS), page: String(page), output: "json" });
  for (const f of ["identifier", "title", "creator"]) params.append("fl[]", f);
  return `https://archive.org/advancedsearch.php?${params}`;
}

/** The book file in an item's file list: an EPUB, or failing that a PDF. */
export function pickFile(files: { name: string; format?: string }[]) {
  const ok = (f: { name: string }) => !/_encrypted|_lcp/i.test(f.name);
  return (
    files.find((f) => ok(f) && f.name.toLowerCase().endsWith(".epub")) ??
    files.find((f) => ok(f) && f.name.toLowerCase().endsWith(".pdf"))
  );
}

export function parseSearch(json: string, page: number, fetchText: FetchText): SearchPage {
  const data = JSON.parse(json) as { response: { numFound: number; docs: Doc[] } };
  const { numFound, docs } = data.response;
  const results = docs.map((d) => ({
    id: d.identifier,
    title: d.title ?? d.identifier,
    author: [d.creator ?? []].flat().join(", "),
    cover: `https://archive.org/services/img/${encodeURIComponent(d.identifier)}`,
    format: "EPUB",
    download: async () => {
      const meta = JSON.parse(
        await fetchText(`https://archive.org/metadata/${encodeURIComponent(d.identifier)}`),
      ) as { files?: { name: string }[] };
      const file = pickFile(meta.files ?? []);
      if (!file) throw new Error("This item has no downloadable book file.");
      return {
        url: `https://archive.org/download/${encodeURIComponent(d.identifier)}/${file.name.split("/").map(encodeURIComponent).join("/")}`,
        name: file.name.split("/").pop()!,
      };
    },
  }));
  return { results, next: page * ROWS < numFound ? String(page + 1) : undefined };
}

export const internetArchive = (fetchText: FetchText): BookSource => ({
  id: "archive",
  name: "Internet Archive",
  description: "Free-to-download books and older works.",
  async search(query, cursor) {
    const page = Number(cursor ?? "1");
    return parseSearch(await fetchText(searchUrl(query, page)), page, fetchText);
  },
});
