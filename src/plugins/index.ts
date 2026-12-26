// Installed plugins and the repositories they come from. A plugin is one .js
// file; Gloss doesn't care who hosts it. See
// https://github.com/mengstabketemaw/gloss-plugins
import { invoke } from "@tauri-apps/api/core";
import type { BookSource } from "../sources/types.ts";
import { checkDownload, checkManifest, checkPage, readIndex, repoUrl, type Manifest } from "./format.ts";
import { callPlugin, readManifest, type PluginHost } from "./sandbox.ts";

/** The official plugins. */
export const OFFICIAL_REPO = repoUrl("mengstabketemaw/gloss-plugins");

const MAX_CODE = 256 * 1024;

export interface Plugin extends Manifest {
  /** Where the file came from. This is the plugin's identity. */
  url: string;
  code: string;
}

export interface Repo {
  url: string;
  name: string;
  plugins: Plugin[];
  /** Files that couldn't be loaded. */
  problems: string[];
}

function read<T>(key: string): T[] {
  try {
    const list = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export const installed = () => read<Plugin>("plugins");
const userRepos = () => read<string>("pluginRepos");
export const repoUrls = () => [OFFICIAL_REPO, ...userRepos().filter((u) => u !== OFFICIAL_REPO)];

function save(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    throw new Error("There's no room to store another plugin.");
  }
}

/** Installs a plugin, or replaces its older version. */
export function install(plugin: Plugin) {
  const list = installed();
  const at = list.findIndex((p) => p.url === plugin.url);
  if (at < 0) list.push(plugin);
  else list[at] = plugin;
  save("plugins", list);
}

export const uninstall = (url: string) => save("plugins", installed().filter((p) => p.url !== url));
export const removeRepo = (url: string) => save("pluginRepos", userRepos().filter((u) => u !== url));

/** Loads a repository, and remembers it if that works. */
export async function addRepo(input: string): Promise<Repo> {
  const url = repoUrl(input);
  const repo = await loadRepo(url);
  if (!repo.plugins.length) throw new Error(repo.problems[0] ?? "There are no plugins there.");
  if (!repoUrls().includes(url)) save("pluginRepos", [...userRepos(), url]);
  return repo;
}

const fetchText = (url: string, hosts?: string[]) => invoke<string>("fetch_text", { url, hosts });

export async function loadRepo(url: string): Promise<Repo> {
  const single = /\.js$/i.test(new URL(url).pathname);
  const { name, urls } = single
    ? { name: new URL(url).pathname.split("/").pop()!, urls: [url] }
    : readIndex(await fetchText(url), url);
  const loaded = await Promise.allSettled(urls.map(loadPlugin));
  return {
    url,
    name,
    plugins: loaded.flatMap((r) => (r.status === "fulfilled" ? [r.value] : [])),
    problems: loaded.flatMap((r, i) =>
      r.status === "rejected" ? [`${urls[i].split("/").pop()}: ${r.reason?.message ?? r.reason}`] : [],
    ),
  };
}

async function loadPlugin(url: string): Promise<Plugin> {
  const code = await fetchText(url);
  if (code.length > MAX_CODE) throw new Error("The plugin is too large.");
  // Only the manifest is read here, so there is no network yet.
  const offline: PluginHost = {
    fetchText: () => Promise.reject(new Error("Plugins can only use the network when searching.")),
    select,
  };
  return { ...checkManifest(await readManifest(code, offline)), url, code };
}

/** Finds elements in HTML. A field is "selector", "selector@attribute" or
 * "@attribute" (of the match itself). Parsing this way runs no scripts and
 * loads nothing. */
export function select(html: string, selector: string, fields: Record<string, string> | null): unknown[] {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const clean = (s: string | null | undefined) => s?.replace(/\s+/g, " ").trim() ?? "";
  return [...doc.querySelectorAll(selector)].map((el) => {
    if (!fields) return clean(el.textContent);
    return Object.fromEntries(
      Object.entries(fields).map(([key, spec]) => {
        const [, sel, attr] = spec.match(/^(.*?)(?:@([\w:-]+))?$/s)!;
        const target = sel.trim() ? el.querySelector(sel) : el;
        return [key, clean(attr ? target?.getAttribute(attr) : target?.textContent)];
      }),
    );
  });
}

export function pluginSource(plugin: Plugin): BookSource {
  const { hosts, code } = plugin;
  const host: PluginHost = { fetchText: (url) => fetchText(url, hosts), select };
  return {
    id: `plugin:${plugin.url}`,
    name: plugin.name,
    description: plugin.description,
    browse: plugin.browse,
    hosts,
    async search(query, cursor) {
      const page = checkPage(await callPlugin(code, "search", [query, cursor], host));
      return {
        next: page.next,
        results: page.results.map(({ raw, ...book }) => ({
          ...book,
          download: async () =>
            checkDownload(plugin.canDownload ? await callPlugin(code, "download", [raw], host) : raw, book),
        })),
      };
    },
  };
}
