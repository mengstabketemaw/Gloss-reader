// Keeps the page still while the reader selects text.
//
// Two things used to move the page under a selection, mostly on Android:
//
// 1. foliate-js turns the page when a pointer selection runs past the page it
//    shows. It tracks "pointer selecting" with pointerdown/pointerup, but on
//    Android a long press ends in pointercancel, so the flag stays on and
//    dragging the selection handles near the edge turns pages, and a backward
//    selection can even jump to the previous chapter.
// 2. The WebView scrolls the paginated column container by itself to keep the
//    dragged handle in view, which leaves the page half shifted.
//
// `takeSelectionEvents` fixes the first on touch screens by handling
// selectionchange before foliate-js sees it. `pinWhileSelecting` fixes the
// second by putting the container back wherever foliate-js last left it.

/** The bits of foliate-js's paginator that the guard uses. */
export interface Pager {
  containerPosition: number;
  addEventListener(type: "scroll" | "relocate", listener: () => void): void;
}

/**
 * Hold `pager` at the position foliate-js last moved it to while
 * `hasSelection()` is true. foliate-js reports every move of its own with a
 * synchronous "relocate" event, before the browser fires "scroll", so its own
 * page turns are never undone; only scrolls the browser makes are.
 */
export function pinWhileSelecting(pager: Pager, hasSelection: () => boolean): void {
  let pinned = pager.containerPosition;
  pager.addEventListener("relocate", () => {
    pinned = pager.containerPosition;
  });
  pager.addEventListener("scroll", () => {
    if (!hasSelection()) {
      pinned = pager.containerPosition;
      return;
    }
    if (pager.containerPosition !== pinned) pager.containerPosition = pinned;
  });
}

/**
 * Run `onChange` for every selectionchange in a book section's document. When
 * `exclusive` is true, the event goes no further, so foliate-js's own handler,
 * which turns pages while a selection is dragged, never runs.
 */
export function takeSelectionEvents(doc: Document, onChange: () => void, exclusive: boolean): void {
  const win = doc.defaultView;
  if (!exclusive || !win) {
    doc.addEventListener("selectionchange", onChange);
    return;
  }
  // selectionchange is fired at the document, and its path starts at the
  // window, so a capturing listener there runs before any on the document.
  win.addEventListener(
    "selectionchange",
    (ev) => {
      if (ev.target !== doc) return;
      ev.stopImmediatePropagation();
      onChange();
    },
    true,
  );
}
