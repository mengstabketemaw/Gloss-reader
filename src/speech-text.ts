// Turning a selection into what the read-aloud speaks. Kept apart from the
// web view code so it can be tested on its own.

/** Android's engine takes at most 4,000 characters at a time. */
export const MAX_CHUNK = 3000;

/** The selection with its line breaks and runs of spaces made single spaces. */
export function speechText(raw: string): string {
  return raw
    .replace(/\u00ad/g, "") // soft hyphens
    .replace(/(\w)-\s*\n\s*(\w)/g, "$1$2") // a word split across lines
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The text in pieces of at most `max` characters, cut after a sentence where
 * one ends in range, else at a space, so the voice doesn't stop mid-word.
 */
export function speechChunks(text: string, max = MAX_CHUNK): string[] {
  const chunks: string[] = [];
  let rest = speechText(text);
  while (rest.length > max) {
    const window = rest.slice(0, max + 1);
    let cut = -1;
    const sentence = /[.!?;:።？！。][)"'”’»]*\s/g;
    for (let m; (m = sentence.exec(window)); ) cut = m.index + m[0].length - 1;
    if (cut < max / 3) cut = window.lastIndexOf(" ");
    if (cut <= 0) cut = max;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}
