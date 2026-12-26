import assert from "node:assert/strict";
import { test } from "node:test";
import { checkDownload, checkManifest, checkPage, readIndex, repoUrl } from "../../src/plugins/format.ts";
import { callPlugin, readManifest, type PluginHost } from "../../src/plugins/sandbox.ts";

const host = (over: Partial<PluginHost> = {}): PluginHost => ({
  fetchText: async (url) => `text of ${url}`,
  select: () => [],
  ...over,
});
const plugin = (search: string, rest = "") =>
  `export default { name: "T", version: "1", hosts: ["example.org"], ${rest} async search(query, cursor) { ${search} } }`;
const search = (code: string, h = host()) => callPlugin(plugin(code), "search", ["q", undefined], h);

test("repository addresses", () => {
  const raw = "https://raw.githubusercontent.com/o/r";
  assert.equal(repoUrl("o/r"), `${raw}/HEAD/plugins.json`);
  assert.equal(repoUrl(" o/r/some/dir/ "), `${raw}/HEAD/some/dir/plugins.json`);
  assert.equal(repoUrl("https://github.com/o/r.git"), `${raw}/HEAD/plugins.json`);
  assert.equal(repoUrl("https://github.com/o/r/tree/dev/dir"), `${raw}/dev/dir/plugins.json`);
  assert.equal(repoUrl("https://github.com/o/r/blob/main/a.js"), `${raw}/main/a.js`);
  assert.equal(repoUrl("example.org/x"), "https://example.org/x/plugins.json");
  assert.equal(repoUrl("http://127.0.0.1:8000"), "http://127.0.0.1:8000/plugins.json");
  for (const bad of ["", "http://example.org/a.js", "file:///etc/passwd", "https://github.com/o", "https://github.com/o/r/issues"]) {
    assert.throws(() => repoUrl(bad), undefined, bad);
  }
});

test("plugins.json entries are relative to it", () => {
  const index = readIndex('{"name":"N","plugins":["a.js","https://x.org/b.js","a.js"]}', "https://e.org/p/plugins.json");
  assert.deepEqual(index, { name: "N", urls: ["https://e.org/p/a.js", "https://x.org/b.js"] });
  assert.throws(() => readIndex("<html>", "https://e.org/"), /JSON/);
});

test("the manifest is read and checked", async () => {
  const m = checkManifest(await readManifest(plugin("", "browse: true,"), host()));
  assert.deepEqual(m, { name: "T", version: "1", description: "", hosts: ["example.org"], browse: true, canDownload: false });
  await assert.rejects(readManifest("export const x = 1", host()), /default export/);
  await assert.rejects(readManifest("export default {", host()));
  for (const hosts of [[], ["*"], ["*.com/x"], ["https://a.org"], ["localhost"]]) {
    assert.throws(() => checkManifest({ name: "T", version: "1", canSearch: true, hosts }), undefined, String(hosts));
  }
});

test("a plugin can fetch, several at once, and catch failures", async () => {
  const h = host({
    fetchText: async (url) => {
      if (url.endsWith("bad")) throw new Error("no such page");
      return `{"n":"${url}"}`;
    },
  });
  const out = await search(
    `const all = await Promise.all(["a", "b"].map((u) => gloss.fetchJson(u)));
     let error; try { await gloss.fetchText("bad") } catch (e) { error = e.message }
     return { all, error, query, first: cursor === undefined, abs: gloss.resolve("/x", "https://e.org/a/b") };`, h);
  assert.deepEqual(out, { all: [{ n: "a" }, { n: "b" }], error: "no such page", query: "q", first: true, abs: "https://e.org/x" });
});

test("a plugin has no way out of the sandbox", async () => {
  const out = await search(
    `return ["fetch", "XMLHttpRequest", "document", "window", "localStorage", "process", "require", "WebSocket", "Worker", "__TAURI_INTERNALS__"]
       .filter((k) => k in globalThis);`);
  assert.deepEqual(out, []);
  assert.equal(await search(`return Function("return typeof process + typeof document")()`), "undefinedundefined");
  await assert.rejects(search(`await import("node:fs")`), /can't import/);
});

test("runaway plugins are stopped, and the next call still works", async () => {
  await assert.rejects(search("while (true) {}"), /too long/);
  await assert.rejects(search("await null; for (;;) await null;"), /too long/);
  await assert.rejects(search("const a = []; for (;;) a.push(new Array(1e5).fill(1));"));
  await assert.rejects(search("const f = () => f() + 1; f();"));
  await assert.rejects(search("for (;;) await gloss.fetchText('x');"), /too many requests/);
  // Ends while requests are still open.
  await assert.rejects(search("gloss.fetchText('x'); throw new Error('gave up')", host({ fetchText: () => new Promise(() => {}) })), /gave up/);
  assert.equal(await search("return 'fine'"), "fine");
});

test("results and downloads are checked", () => {
  const page = checkPage({ results: [{ title: "A", id: 7, url: "u" }, { id: 1 }, null], next: 20 });
  assert.equal(page.results.length, 1);
  assert.equal(page.results[0].id, "7");
  assert.equal(page.next, "20");
  assert.throws(() => checkPage(null), /list of results/);
  const book = { title: "A/B: c", format: "PDF" };
  assert.deepEqual(checkDownload({ url: "u" }, book), { url: "u", name: "A B c.pdf" });
  assert.throws(() => checkDownload({}, book), /where to download/);
});
