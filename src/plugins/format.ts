// What plugins and plugin repositories look like, and checks on what they send.
import type { BookResult } from "../sources/types.ts";

export interface Manifest {
  name: string;
  version: string;
  description: string;
  /** The only sites the plugin can reach: "example.org" or "*.example.org". */
  hosts: string[];
  /** Lists something useful for an empty search. */
  browse: boolean;
  /** Has its own `download`; otherwise results carry `url`. */
  canDownload: boolean;
}

const HOST = /^(\*\.)?([a-z0-9-]+\.)+[a-z0-9-]+$/;
const text = (x: unknown, max: number) => (typeof x === "string" || typeof x === "number" ? String(x).trim().slice(0, max) : "");

export function checkManifest(raw: unknown): Manifest {
  const m = (raw ?? {}) as Record<string, unknown>;
  const name = text(m.name, 60);
  const version = text(m.version, 30);
  if (!name || !version) throw new Error("The plugin needs a name and a version.");
  if (!m.canSearch) throw new Error(`${name} has no search function.`);
  const hosts = Array.isArray(m.hosts) ? m.hosts.map((h) => String(h).toLowerCase()) : [];
  if (!hosts.length) throw new Error(`${name} doesn't list the sites it uses (hosts).`);
  const bad = hosts.find((h) => !HOST.test(h));
  if (bad) throw new Error(`${name} lists "${bad}", which isn't a site name like example.org.`);
  return { name, version, description: text(m.description, 200), hosts, browse: !!m.browse, canDownload: !!m.canDownload };
}

export type PluginResult = Omit<BookResult, "download"> & { raw: Record<string, unknown> };

export function checkPage(raw: unknown): { results: PluginResult[]; next?: string } {
  const page = raw as { results?: unknown; next?: unknown } | null;
  if (!Array.isArray(page?.results)) throw new Error("The plugin didn't return a list of results.");
  const results = page.results.slice(0, 200).flatMap((r: Record<string, unknown> | null) => {
    const title = text(r?.title, 300);
    if (!r || !title) return [];
    return [{
      id: text(r.id, 500) || title,
      title,
      author: text(r.author, 300),
      cover: text(r.cover, 2000) || undefined,
      format: text(r.format, 12) || "EPUB",
      raw: r,
    }];
  });
  return { results, next: text(page.next, 4000) || undefined };
}

export function checkDownload(raw: unknown, book: { title: string; format: string }): { url: string; name: string } {
  const d = raw as { url?: unknown; name?: unknown } | null;
  const url = text(d?.url, 4000);
  if (!url) throw new Error("The plugin didn't say where to download this book.");
  const name = text(d?.name, 200) || `${book.title}.${book.format.toLowerCase()}`;
  return { url, name: name.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim() };
}

/** Turns what someone types into the address of a repository's plugins.json,
 * or of a single plugin's .js file. Accepts "owner/repo", "owner/repo/folder",
 * GitHub page links and any https address. */
export function repoUrl(input: string): string {
  let s = input.trim().replace(/\/+$/, "");
  if (!s) throw new Error("Enter a GitHub repository or a link.");
  const raw = (owner: string, repo: string, ref: string, path: string) =>
    file(`https://raw.githubusercontent.com/${owner}/${repo.replace(/\.git$/, "")}/${ref}${path ? `/${path}` : ""}`);
  const file = (url: string) => (/\.(js|json)$/i.test(new URL(url).pathname) ? url : `${url.replace(/\/+$/, "")}/plugins.json`);

  if (!/^[a-z]+:\/\//i.test(s)) {
    // GitHub account names have no dots, so "example.org/x" is a web address.
    const m = s.match(/^([\w-]+)\/([\w.-]+)(?:\/(.+))?$/);
    if (m) return raw(m[1], m[2], "HEAD", m[3] ?? "");
    s = `https://${s}`;
  }
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    throw new Error("That isn't a GitHub repository or a link.");
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "127.0.0.1")) {
    throw new Error("Plugin links must start with https://");
  }
  if (/^(www\.)?github\.com$/.test(url.hostname)) {
    const [owner, repo, kind, ref, ...path] = url.pathname.split("/").filter(Boolean);
    if (!owner || !repo) throw new Error("That GitHub link doesn't point to a repository.");
    if (!kind) return raw(owner, repo, "HEAD", "");
    if ((kind === "tree" || kind === "blob" || kind === "raw") && ref) return raw(owner, repo, ref, path.join("/"));
    throw new Error("Use the link to the repository, a folder or a file in it.");
  }
  return file(url.toString());
}

/** Reads a plugins.json: `{ "name": "…", "plugins": ["one.js", …] }`. */
export function readIndex(json: string, indexUrl: string): { name: string; urls: string[] } {
  let data: { name?: unknown; plugins?: unknown };
  try {
    data = JSON.parse(json);
  } catch {
    throw new Error("plugins.json isn't valid JSON.");
  }
  if (!Array.isArray(data?.plugins)) throw new Error("plugins.json has no list of plugins.");
  const urls = data.plugins.slice(0, 200).map((p) => new URL(String(p), indexUrl).toString());
  return { name: text(data.name, 60) || new URL(indexUrl).hostname, urls: [...new Set(urls)] };
}
