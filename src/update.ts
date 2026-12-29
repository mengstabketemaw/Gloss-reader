// In-app updates on Android, from GitHub Releases (the same approach as
// timlo): the phone checks on start and every few hours; Install downloads
// the release APK and opens Android's installer, which asks you to confirm.
// On a PC the app only shows its version.

import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import type { UpdateState } from "./update-view";

const REPO = "mengstabketemaw/Gloss-reader";
const EVERY_MS = 6 * 3600_000;

export const isAndroid = /android/i.test(navigator.userAgent);

export const update: UpdateState = {
  current: "",
  latest: "",
  /** The APK's download address, when the latest release is newer. */
  url: "",
  /** The latest release is newer but its APK isn't attached yet. */
  pending: false,
  checkedAt: 0,
  checking: false,
  /** idle | downloading | permission | installing | failed */
  phase: "idle",
  percent: 0,
  done: 0,
  total: 0,
  error: "",
};

type Listener = () => void;
const listeners: Listener[] = [];
export const onUpdateChange = (f: Listener) => listeners.push(f);
const changed = () => listeners.forEach((f) => f());

/** -1, 0 or 1, comparing "1.2.3"-style versions. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

export async function currentVersion() {
  if (!update.current) update.current = await getVersion().catch(() => "");
  return update.current;
}

export async function checkForUpdate(force = false) {
  if (!isAndroid || update.checking) return;
  if (!force && Date.now() - update.checkedAt < EVERY_MS) return;
  update.checking = true;
  update.error = "";
  changed();
  try {
    await currentVersion();
    const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { Accept: "application/vnd.github+json" },
    });
    if (r.status === 404) {
      update.latest = "";
      update.url = "";
      update.pending = false;
    } else if (!r.ok) {
      throw new Error(`GitHub answered ${r.status}`);
    } else {
      const rel = await r.json();
      const latest = String(rel.tag_name ?? "").replace(/^v/, "");
      const apk = (rel.assets ?? []).find((a: { name: string }) => a.name.endsWith(".apk"));
      const newer = !!latest && compareVersions(latest, update.current) > 0;
      update.latest = latest;
      update.url = newer && apk ? apk.browser_download_url : "";
      update.pending = newer && !apk;
    }
    update.checkedAt = Date.now();
  } catch (e) {
    update.error = `Couldn't check for updates: ${e instanceof Error ? e.message : String(e)}`;
  } finally {
    update.checking = false;
    changed();
  }
}

let poll: number | undefined;

/** Polls that may fail in a row before the screen says it lost track. */
const MISSES = 10;

export async function installUpdate() {
  if (!update.url) return;
  update.error = "";
  try {
    await invoke("install_update", { url: update.url });
  } catch (e) {
    update.error = String(e);
    update.phase = "failed";
    changed();
    return;
  }
  update.phase = "downloading";
  update.percent = 0;
  update.done = 0;
  update.total = 0;
  changed();
  clearInterval(poll);
  let misses = 0;
  poll = window.setInterval(async () => {
    try {
      const s = await invoke<{ phase: string; percent: number; done: number; total: number; error: string }>(
        "update_state",
      );
      misses = 0;
      update.phase = s.phase;
      update.percent = s.percent;
      update.done = s.done;
      update.total = s.total;
      if (s.phase === "failed") update.error = `The update failed: ${s.error}`;
      if (s.phase !== "downloading") clearInterval(poll);
    } catch (e) {
      // One missed poll used to stop the screen for good, leaving it on
      // "Downloading" while the download carried on or had already failed.
      if (++misses < MISSES) return;
      clearInterval(poll);
      update.phase = "failed";
      update.error = `Lost track of the download: ${e instanceof Error ? e.message : String(e)}`;
    }
    changed();
  }, 400);
}
