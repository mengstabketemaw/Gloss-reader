// The Plugins dialog: installed plugins, and what each repository offers.
import { addRepo, install, installed, loadRepo, OFFICIAL_REPO, removeRepo, repoUrls, uninstall, type Plugin, type Repo } from "./index.ts";

type Loaded = Repo | { url: string; error: string } | { url: string; loading: true };

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

let repos: Loaded[] = [];
let opened = 0;
let onChange: () => void = () => {};

/** `changed` runs after a plugin is installed, updated or removed. */
export function openPlugins(changed: () => void) {
  onChange = changed;
  const run = ++opened;
  repos = repoUrls().map((url) => ({ url, loading: true }));
  status("");
  render();
  $<HTMLDialogElement>("#plugins-dialog").showModal();
  for (const url of repoUrls()) {
    void loadRepo(url)
      .catch((e) => ({ url, error: errorText(e) }))
      .then((repo) => {
        if (run !== opened) return;
        repos = repos.map((r) => (r.url === url ? repo : r));
        render();
      });
  }
}

function status(text: string) {
  $("#plugins-status").textContent = text;
}

function button(label: string, action: () => void, className = "") {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = label;
  b.className = className;
  b.addEventListener("click", () => {
    try {
      action();
      status("");
    } catch (e) {
      status(errorText(e));
    }
    render();
  });
  return b;
}

function line(text: string, className: string) {
  const el = document.createElement("div");
  el.className = className;
  el.textContent = text;
  return el;
}

function heading(text: string, action?: HTMLElement) {
  const el = document.createElement("div");
  el.className = "plugin-heading";
  const h = document.createElement("h3");
  h.textContent = text;
  el.append(h, ...(action ? [action] : []));
  return el;
}

function row(plugin: Plugin, ...buttons: HTMLElement[]) {
  const el = document.createElement("div");
  el.className = "plugin-row";
  const meta = document.createElement("div");
  meta.className = "result-meta";
  meta.append(
    line(`${plugin.name} ${plugin.version}`, "title"),
    line(plugin.description, "small"),
    line(`Connects to ${plugin.hosts.join(", ")}`, "muted small"),
  );
  el.append(meta, ...buttons);
  return el;
}

function render() {
  const list = $("#plugins-list");
  list.replaceChildren();
  const mine = installed();
  const offered = new Map(repos.flatMap((r) => ("plugins" in r ? r.plugins : [])).map((p) => [p.url, p]));

  if (mine.length) {
    list.append(heading("Installed"));
    for (const plugin of mine) {
      const latest = offered.get(plugin.url);
      const actions = [button("Remove", () => (uninstall(plugin.url), onChange()))];
      if (latest && latest.version !== plugin.version) {
        const added = latest.hosts.filter((h) => !plugin.hosts.includes(h));
        const update = button(`Update to ${latest.version}`, () => (install(latest), onChange()), "primary");
        actions.unshift(update);
        const el = row(plugin, ...actions);
        if (added.length) el.firstElementChild!.append(line(`The update also connects to ${added.join(", ")}`, "small"));
        list.append(el);
      } else list.append(row(plugin, ...actions));
    }
  }

  for (const repo of repos) {
    const official = repo.url === OFFICIAL_REPO;
    const name = official ? "Official plugins" : "name" in repo ? repo.name : repo.url;
    const forget = official
      ? undefined
      : button("Remove list", () => {
          removeRepo(repo.url);
          repos = repos.filter((r) => r.url !== repo.url);
        }, "link small");
    list.append(heading(name, forget));
    if ("loading" in repo) list.append(line("Loading…", "muted small"));
    else if ("error" in repo) list.append(line(`Couldn't load this list: ${repo.error}`, "muted small"));
    else {
      const fresh = repo.plugins.filter((p) => !mine.some((m) => m.url === p.url));
      for (const p of fresh) list.append(row(p, button("Install", () => (install(p), onChange()), "primary")));
      if (!fresh.length && repo.plugins.length) list.append(line("All installed.", "muted small"));
      for (const problem of repo.problems) list.append(line(`Couldn't load ${problem}`, "muted small"));
    }
  }
}

$("#plugins-close").addEventListener("click", () => $<HTMLDialogElement>("#plugins-dialog").close());
$("#plugins-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = $<HTMLInputElement>("#plugins-repo");
  const add = $<HTMLButtonElement>("#plugins-add");
  add.disabled = true;
  status("Loading…");
  try {
    const repo = await addRepo(input.value);
    repos = [...repos.filter((r) => r.url !== repo.url), repo];
    input.value = "";
    status("");
    render();
  } catch (err) {
    status(`Couldn't add that: ${errorText(err)}`);
  } finally {
    add.disabled = false;
  }
});
