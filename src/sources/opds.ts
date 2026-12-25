// Any OPDS catalog (OPDS 1.x, Atom): a Calibre server, a library, a
// publisher. Uses foliate-js's OPDS helpers.
import { getFeed, getOpenSearch, getSearch, REL } from "foliate-js/opds.js";
import type { BookResult, BookSource, FetchText, SearchPage } from "./types";

const FORMATS: [string, string, string][] = [
  // [MIME type, label, file extension], best first
  ["application/epub+zip", "EPUB", "epub"],
  ["application/pdf", "PDF", "pdf"],
  ["application/x-mobipocket-ebook", "MOBI", "mobi"],
  ["application/vnd.amazon.ebook", "AZW3", "azw3"],
  ["application/x-fictionbook+xml", "FB2", "fb2"],
  ["application/vnd.comicbook+zip", "CBZ", "cbz"],
];

const parseXML = (text: string) => {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.getElementsByTagName("parsererror").length) throw new Error("The catalog sent something that isn't OPDS.");
  return doc;
};

const abs = (href: string, base: string) => new URL(href, base).toString();

interface OpdsLink {
  rel?: string[] | string;
  href: string;
  type?: string;
  title?: string;
}

const rels = (l: OpdsLink) => [l.rel ?? []].flat();

/** Builds the search address for a catalog from its root feed. */
async function searchTemplate(rootUrl: string, fetchText: FetchText): Promise<(q: string) => string> {
  const root = parseXML(await fetchText(rootUrl));
  const feed = getFeed(root) as { links: OpdsLink[] };
  const link = feed.links.find((l) => rels(l).includes("search"));
  if (!link) throw new Error("This catalog doesn't offer search.");
  const href = abs(link.href, rootUrl);
  if (link.type?.includes("opensearchdescription")) {
    const os = getOpenSearch(parseXML(await fetchText(href))) as { search(m: Map<unknown, unknown>): string };
    return (q) => abs(os.search(new Map([[null, new Map([["searchTerms", q]])]])), href);
  }
  const s = (await getSearch(link)) as { search(m: Map<unknown, unknown>): string };
  return (q) => abs(s.search(new Map([[null, new Map([["searchTerms", q]])]])), rootUrl);
}

export function parseResults(xml: string, feedUrl: string): SearchPage {
  const feed = getFeed(parseXML(xml)) as {
    links: OpdsLink[];
    publications?: { metadata: { title: string; author: { name: string }[] }; links: OpdsLink[]; images: OpdsLink[] }[];
  };
  const results: BookResult[] = [];
  for (const [i, pub] of (feed.publications ?? []).entries()) {
    const acq = pub.links.filter((l) => rels(l).some((r) => r.startsWith(REL.ACQ)) && l.type);
    const best = FORMATS.map(([type, label, ext]) => {
      const l = acq.find((a) => a.type!.split(";")[0].trim() === type);
      return l ? { l, label, ext } : null;
    }).find((x) => x);
    if (!best) continue;
    const title = pub.metadata.title || "Untitled";
    results.push({
      id: `${i}:${best.l.href}`,
      title,
      author: pub.metadata.author.map((a) => a.name).join(", "),
      cover: pub.images[0] ? abs(pub.images[0].href, feedUrl) : undefined,
      format: best.label,
      download: async () => ({
        url: abs(best.l.href, feedUrl),
        name: `${title.replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 80) || "book"}.${best.ext}`,
      }),
    });
  }
  const next = feed.links.find((l) => rels(l).includes("next"));
  return { results, next: next ? abs(next.href, feedUrl) : undefined };
}

export interface Catalog {
  id: string;
  name: string;
  url: string;
}

export function opdsCatalog(catalog: Catalog, fetchText: FetchText): BookSource {
  let template: Promise<(q: string) => string> | null = null;
  return {
    id: catalog.id,
    name: catalog.name,
    description: catalog.url,
    removable: true,
    async search(query, cursor) {
      let url = cursor;
      if (!url) {
        template ??= searchTemplate(catalog.url, fetchText).catch((e) => {
          template = null;
          throw e;
        });
        url = (await template)(query);
      }
      return parseResults(await fetchText(url), url);
    },
  };
}
