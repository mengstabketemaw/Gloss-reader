// Runs plugin code inside QuickJS (a JavaScript engine compiled to
// WebAssembly). A plugin sees only the language itself and the `gloss` helpers
// below: no page, no Tauri commands, no files, no network of its own.
// Every call gets a fresh engine, so plugins keep nothing between calls.
import {
  newQuickJSWASMModuleFromVariant,
  type QuickJSDeferredPromise,
  type QuickJSWASMModule,
} from "quickjs-emscripten-core";

export interface PluginHost {
  fetchText(url: string): Promise<string>;
  /** See `gloss.select`. `fields` is null to get each match's text. */
  select(html: string, selector: string, fields: Record<string, string> | null): unknown[];
}

const MEMORY = 64 * 1024 * 1024;
const STACK = 512 * 1024;
/** Longest a plugin may compute without waiting for the network. */
const CPU_MS = 2000;
const TOTAL_MS = 60_000;
const MAX_FETCHES = 50;

let engine: Promise<QuickJSWASMModule> | null = null;
const loadEngine = () =>
  (engine ??= import("@jitl/quickjs-singlefile-browser-release-sync")
    .then((m) => newQuickJSWASMModuleFromVariant(m.default))
    .catch((e) => {
      engine = null;
      throw e;
    }));

const HELPERS = `
globalThis.gloss = Object.freeze({
  fetchText: (url) => __fetch(String(url)),
  fetchJson: async (url) => JSON.parse(await __fetch(String(url))),
  select: (html, selector, fields) =>
    JSON.parse(__select(String(html), String(selector), JSON.stringify(fields ?? null))),
  resolve: (href, base) => __resolve(String(href), String(base)),
});
globalThis.console = Object.freeze(Object.fromEntries(["log", "info", "warn", "error", "debug"].map((k) =>
  [k, (...a) => __log(a.map((x) => typeof x === "string" ? x : JSON.stringify(x) ?? String(x)).join(" "))])));
`;

const MANIFEST = `({ name: p.name, version: p.version, description: p.description, hosts: p.hosts, browse: p.browse,
  canSearch: typeof p.search === "function", canDownload: typeof p.download === "function" })`;

const entry = (action: string) => `
import("plugin").then(async (m) => {
  const p = m.default;
  if (!p || typeof p !== "object") throw new Error("The plugin has no default export.");
  return ${action};
}).then((v) => __done(true, JSON.stringify(v ?? null)),
        (e) => __done(false, String((e && e.message) || e)));
`;

export const readManifest = (code: string, host: PluginHost) => run(code, MANIFEST, host);

export const callPlugin = (code: string, method: "search" | "download", args: unknown[], host: PluginHost) =>
  // JSON would turn a missing cursor into null, which skips default parameters.
  run(code, `p.${method}(${args.map((a) => JSON.stringify(a) ?? "undefined").join(", ")})`, host);

async function run(code: string, action: string, host: PluginHost): Promise<unknown> {
  const quickjs = await loadEngine();
  const runtime = quickjs.newRuntime();
  let deadline = 0;
  runtime.setMemoryLimit(MEMORY);
  runtime.setMaxStackSize(STACK);
  runtime.setInterruptHandler(() => performance.now() > deadline);
  runtime.setModuleLoader((name) =>
    name === "plugin" ? code : { error: new Error(`Plugins can't import "${name}".`) },
  );
  const ctx = runtime.newContext();
  const waiting = new Set<QuickJSDeferredPromise>();
  let closed = false;
  let fetches = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    const json = await new Promise<string>((resolve, reject) => {
      const fail = (error: unknown) => {
        const message = (error as { message?: string })?.message ?? String(error);
        reject(new Error(message === "interrupted" ? "The plugin took too long." : message));
      };
      timer = setTimeout(() => fail("The plugin took too long."), TOTAL_MS);

      /** Runs plugin code that is ready to continue. */
      const pump = () => {
        deadline = performance.now() + CPU_MS;
        const result = runtime.executePendingJobs();
        if (result.error) fail(result.error.consume((h) => ctx.dump(h)));
      };
      const settle = (promise: QuickJSDeferredPromise, how: "resolve" | "reject", text: string) => {
        if (closed) return;
        waiting.delete(promise);
        (how === "resolve" ? ctx.newString(text) : ctx.newError(text)).consume((h) => promise[how](h));
        promise.dispose();
        pump();
      };
      const define = (name: string, fn: Parameters<typeof ctx.newFunction>[1]) =>
        ctx.newFunction(name, fn).consume((h) => ctx.setProp(ctx.global, name, h));

      define("__fetch", (url) => {
        const address = ctx.getString(url);
        if (++fetches > MAX_FETCHES) throw new Error("The plugin made too many requests.");
        const promise = ctx.newPromise();
        waiting.add(promise);
        host.fetchText(address).then(
          (text) => settle(promise, "resolve", text),
          (e) => settle(promise, "reject", e instanceof Error ? e.message : String(e)),
        );
        return promise.handle;
      });
      define("__select", (html, selector, fields) =>
        ctx.newString(
          JSON.stringify(host.select(ctx.getString(html), ctx.getString(selector), JSON.parse(ctx.getString(fields)))),
        ),
      );
      define("__resolve", (href, base) =>
        ctx.newString(new URL(ctx.getString(href), ctx.getString(base)).toString()),
      );
      define("__log", (text) => console.log("[plugin]", ctx.getString(text)));
      define("__done", (ok, text) => {
        const value = ctx.getString(text);
        if (ctx.dump(ok)) resolve(value);
        else fail(value);
      });

      for (const source of [HELPERS, entry(action)]) {
        deadline = performance.now() + CPU_MS;
        ctx.unwrapResult(ctx.evalCode(source)).dispose();
      }
      pump();
    });
    return JSON.parse(json);
  } finally {
    closed = true;
    clearTimeout(timer);
    for (const promise of waiting) promise.dispose();
    ctx.dispose();
    runtime.dispose();
  }
}
