import assert from "node:assert/strict";
import { test } from "node:test";
import { pinWhileSelecting, takeSelectionEvents } from "../../src/selection-guard.ts";

// A stand-in for foliate-js's paginator. `turn` moves it the way foliate-js
// does (position, then a synchronous "relocate"); `browserScroll` moves it the
// way the WebView does when a selection handle is dragged. Both fire "scroll"
// afterwards, as a browser does.
function fakePager(start = 0) {
  const listeners: Record<string, (() => void)[]> = {};
  const fire = (type: string) => (listeners[type] ?? []).forEach((f) => f());
  const pager = {
    position: start,
    writes: 0,
    get containerPosition() {
      return this.position;
    },
    set containerPosition(v: number) {
      this.writes++;
      this.position = v;
    },
    addEventListener(type: "scroll" | "relocate", f: () => void) {
      (listeners[type] ??= []).push(f);
    },
    turn(to: number) {
      this.position = to;
      fire("relocate");
      fire("scroll");
    },
    browserScroll(to: number) {
      this.position = to;
      fire("scroll");
    },
  };
  return pager;
}

test("a browser scroll during a selection is put back", () => {
  const pager = fakePager(400);
  let selecting = false;
  pinWhileSelecting(pager, () => selecting);
  selecting = true;
  pager.browserScroll(590); // half a page, as in the recording
  assert.equal(pager.position, 400);
  pager.browserScroll(0);
  assert.equal(pager.position, 400);
});

test("page turns made by the reader itself are kept, with or without a selection", () => {
  const pager = fakePager(400);
  let selecting = true;
  pinWhileSelecting(pager, () => selecting);
  pager.turn(800);
  assert.equal(pager.position, 800);
  pager.browserScroll(900);
  assert.equal(pager.position, 800, "the pin follows the last page turn");
  selecting = false;
  pager.turn(1200);
  assert.equal(pager.position, 1200);
});

test("without a selection nothing is touched, so swiping still works", () => {
  const pager = fakePager(400);
  pinWhileSelecting(pager, () => false);
  pager.browserScroll(450);
  pager.browserScroll(520);
  assert.equal(pager.position, 520);
  assert.equal(pager.writes, 0);
});

test("a selection that starts after a swipe pins where the swipe left off", () => {
  const pager = fakePager(0);
  let selecting = false;
  pinWhileSelecting(pager, () => selecting);
  pager.browserScroll(400); // a swipe that settled without a relocate
  selecting = true;
  pager.browserScroll(700);
  assert.equal(pager.position, 400);
});

// Minimal document and window with the capture order a browser uses for
// selectionchange: capturing listeners on the window, then the document.
function fakeFrame() {
  type L = { f: (ev: Event) => void; capture: boolean };
  const winListeners: L[] = [];
  const docListeners: L[] = [];
  const win = {
    addEventListener(type: string, f: (ev: Event) => void, capture?: boolean) {
      if (type === "selectionchange") winListeners.push({ f, capture: !!capture });
    },
  };
  const doc = {
    defaultView: win,
    addEventListener(type: string, f: (ev: Event) => void) {
      if (type === "selectionchange") docListeners.push({ f, capture: false });
    },
  };
  const fire = () => {
    let stopped = false;
    const ev = {
      target: doc,
      stopImmediatePropagation() {
        stopped = true;
      },
    } as unknown as Event;
    for (const l of winListeners.filter((l) => l.capture)) {
      l.f(ev);
      if (stopped) return;
    }
    for (const l of docListeners) {
      l.f(ev);
      if (stopped) return;
    }
  };
  return { doc: doc as unknown as Document, fire };
}

test("on a touch screen the reader's own handler runs and foliate-js's does not", () => {
  const { doc, fire } = fakeFrame();
  const calls: string[] = [];
  // foliate-js adds its listener first, when the section loads.
  doc.addEventListener("selectionchange", () => calls.push("foliate"));
  takeSelectionEvents(doc, () => calls.push("gloss"), true);
  fire();
  assert.deepEqual(calls, ["gloss"]);
});

test("on a computer both handlers still run, so dragging a selection can turn the page", () => {
  const { doc, fire } = fakeFrame();
  const calls: string[] = [];
  doc.addEventListener("selectionchange", () => calls.push("foliate"));
  takeSelectionEvents(doc, () => calls.push("gloss"), false);
  fire();
  assert.deepEqual(calls, ["foliate", "gloss"]);
});
