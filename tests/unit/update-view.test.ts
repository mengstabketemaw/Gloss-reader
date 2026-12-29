import assert from "node:assert/strict";
import { test } from "node:test";
import { downloadProgress, updateView, type UpdateState } from "../../src/update-view.ts";

const state = (over: Partial<UpdateState> = {}): UpdateState => ({
  current: "0.3.0",
  latest: "0.3.1",
  url: "https://example.org/gloss-reader-0.3.1.apk",
  pending: false,
  checkedAt: 1,
  checking: false,
  phase: "idle",
  percent: 0,
  done: 0,
  total: 0,
  error: "",
  ...over,
});

test("a newer version with an APK is offered for download and install", () => {
  const v = updateView(state(), true);
  assert.equal(v.offer, true);
  assert.equal(v.version, "Gloss 0.3.0 · 0.3.1 is available");
  assert.equal(v.text, "Gloss 0.3.1 is ready to download and install.");
  assert.equal(v.button, "Download and install");
  assert.equal(v.busy, false);
});

test("nothing is offered when up to date", () => {
  const v = updateView(state({ latest: "0.3.0", url: "" }), true);
  assert.equal(v.offer, false);
  assert.equal(v.version, "Gloss 0.3.0 · up to date");
});

test("a release whose APK isn't attached yet isn't called up to date", () => {
  const v = updateView(state({ url: "", pending: true }), true);
  assert.equal(v.offer, false);
  assert.match(v.version, /0\.3\.1 is still being built/);
});

test("download progress, permission and installer steps", () => {
  const dl = updateView(state({ phase: "downloading", percent: 42, done: 15_000_000, total: 36_354_831 }), true);
  assert.equal(dl.text, "Downloading Gloss 0.3.1… 14.3 of 34.7 MB");
  assert.equal(dl.busy, true);
  assert.equal(updateView(state({ phase: "permission" }), true).button, "Install");
  assert.equal(updateView(state({ phase: "installing" }), true).button, "Install again");
});

test("a failed install can be tried again, and a failed check shows on the version line", () => {
  const failed = updateView(state({ phase: "failed", error: "The update failed: HTTP 404" }), true);
  assert.equal(failed.offer, true);
  assert.equal(failed.button, "Try again");
  assert.equal(failed.text, "The update failed: HTTP 404");
  const check = updateView(state({ url: "", error: "Couldn't check for updates: offline" }), true);
  assert.equal(check.offer, false);
  assert.equal(check.version, "Gloss 0.3.0 · Couldn't check for updates: offline");
});

test("on a computer only the version shows", () => {
  const v = updateView(state(), false);
  assert.equal(v.offer, false);
  assert.equal(v.version, "Gloss 0.3.0");
});

test("download progress in megabytes", () => {
  assert.equal(downloadProgress(0, 0), "starting");
  assert.equal(downloadProgress(524_288, 0), "0.5 MB");
  assert.equal(downloadProgress(36_354_831, 36_354_831), "34.7 of 34.7 MB");
});
