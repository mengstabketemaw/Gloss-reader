import assert from "node:assert/strict";
import { test } from "node:test";
import { readerCSS } from "../../src/theme.ts";

test("words are never split across lines with a hyphen", () => {
  for (const theme of ["light", "sepia", "dark"] as const) {
    const css = readerCSS(theme, 1);
    assert.doesNotMatch(css, /hyphens:\s*auto/);
    assert.match(css, /html, body, body \* \{\s*hyphens: none !important;\s*-webkit-hyphens: none !important;/);
  }
});
