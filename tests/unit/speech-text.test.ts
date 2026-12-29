import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_CHUNK, speechChunks, speechText } from "../../src/speech-text.ts";

test("line breaks, runs of spaces and soft hyphens are evened out", () => {
  assert.equal(speechText("  The quick\n\nbrown\tfox  "), "The quick brown fox");
  assert.equal(speechText("extra\u00adordinary"), "extraordinary");
  assert.equal(speechText("a hyphen-\nated word"), "a hyphenated word");
});

test("a short selection is read in one piece", () => {
  assert.deepEqual(speechChunks("It was the best of times."), ["It was the best of times."]);
});

test("an empty selection reads nothing", () => {
  assert.deepEqual(speechChunks(" \n "), []);
});

test("a long selection is cut after sentences, within the limit", () => {
  const sentence = "This sentence is exactly fifty characters long ok. ";
  const text = sentence.repeat(200);
  const chunks = speechChunks(text, 1000);
  assert.ok(chunks.length > 1);
  for (const c of chunks) {
    assert.ok(c.length <= 1000, `chunk of ${c.length}`);
    assert.ok(c.endsWith("."), "ends at a sentence");
  }
  assert.equal(chunks.join(" "), speechText(text));
});

test("with no sentence end in reach, it cuts at a space, not mid-word", () => {
  const text = Array.from({ length: 400 }, (_, i) => `word${i}`).join(" ");
  const chunks = speechChunks(text, 500);
  for (const c of chunks) {
    assert.ok(c.length <= 500);
    assert.match(c, /^word\d+( word\d+)*$/);
  }
  assert.equal(chunks.join(" "), text);
});

test("Amharic sentence ends count too", () => {
  const text = "ሰላም ነው። ".repeat(500);
  for (const c of speechChunks(text, 300)) assert.ok(c.endsWith("።"));
});

test("text with no spaces at all is still cut to the limit", () => {
  const chunks = speechChunks("x".repeat(2500), 1000);
  assert.deepEqual(chunks.map((c) => c.length), [1000, 1000, 500]);
});

test("the default limit stays under Android's 4,000 characters", () => {
  assert.ok(MAX_CHUNK < 4000);
});
