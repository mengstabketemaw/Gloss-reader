// Project Gutenberg, through the Gutendex API: over 70,000 free e-books,
// almost all public domain in the US.
import type { BookSource, FetchText, SearchPage } from "./types";

interface GutendexBook {
  id: number;
  title: string;
  authors: { name: string }[];
  formats: Record<string, string>;
  copyright: boolean | null;
}

/** "Austen, Jane" → "Jane Austen" */
export const flipName = (name: string) => {
  const m = name.match(/^([^,]+),\s*(.+)$/);
  return m ? `${m[2]} ${m[1]}` : name;
};

const safeName = (title: string) =>
  title.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "book";

export function parseGutendex(json: string): SearchPage {
  const data = JSON.parse(json) as { results: GutendexBook[]; next: string | null };
  const results = data.results
    .map((b) => {
      const epub = Object.entries(b.formats).find(([type]) => type.startsWith("application/epub+zip"))?.[1];
      if (!epub) return null;
      const cover = Object.entries(b.formats).find(([type]) => type.startsWith("image/"))?.[1];
      return {
        id: String(b.id),
        title: b.title,
        author: b.authors.map((a) => flipName(a.name)).join(", "),
        cover,
        format: "EPUB",
        download: async () => ({ url: epub, name: `${safeName(b.title)}.epub` }),
      };
    })
    .filter((r) => r !== null);
  return { results, next: data.next ?? undefined };
}

export const gutenberg = (fetchText: FetchText): BookSource => ({
  id: "gutenberg",
  name: "Project Gutenberg",
  description: "Over 70,000 free classics, public domain in the US.",
  browse: true,
  async search(query, cursor) {
    const url = cursor ?? `https://gutendex.com/books/?search=${encodeURIComponent(query)}`;
    return parseGutendex(await fetchText(url));
  },
});
