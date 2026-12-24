// Gets the text around a selection, so the AI can explain it in context.

export const BEFORE_CHARS = 1500;
export const AFTER_CHARS = 600;

const squash = (s: string) => s.replace(/\s+/g, " ");

const BREAKS = new Set([
  "BR", "P", "DIV", "LI", "H1", "H2", "H3", "H4", "H5", "H6",
  "BLOCKQUOTE", "TR", "DT", "DD", "SECTION", "ARTICLE", "PRE", "TD", "TH",
]);

/**
 * The text of a range, with a space wherever a line or block ends, so that
 * "end of line<br>next line" doesn't become "end of linenext line" (PDF text
 * layers and headings would otherwise run together).
 */
export function rangeText(range: Range): string {
  const out: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      out.push((node as Text).data);
      return;
    }
    const name = (node as Element).tagName;
    if (name === "SCRIPT" || name === "STYLE") return;
    for (const child of Array.from(node.childNodes)) walk(child);
    if (name && BREAKS.has(name.toUpperCase())) out.push(" ");
  };
  walk(range.cloneContents());
  return out.join("");
}

/** Cuts at a word boundary so the context doesn't start mid-word. */
function tail(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(text.length - max);
  const space = cut.indexOf(" ");
  return space > 0 && space < 40 ? cut.slice(space + 1) : cut;
}

function head(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return space > max - 40 ? cut.slice(0, space) : cut;
}

export interface SelectionContext {
  selection: string;
  before: string;
  after: string;
}

/** Text before and after `range` inside its document's body. */
export function contextOf(range: Range): SelectionContext {
  const doc = range.startContainer.ownerDocument!;
  const body = doc.body ?? doc.documentElement;

  const beforeRange = doc.createRange();
  beforeRange.setStart(body, 0);
  beforeRange.setEnd(range.startContainer, range.startOffset);

  const afterRange = doc.createRange();
  afterRange.setStart(range.endContainer, range.endOffset);
  afterRange.setEnd(body, body.childNodes.length);

  return {
    selection: squash(rangeText(range)).trim(),
    before: tail(squash(rangeText(beforeRange)).trimStart(), BEFORE_CHARS),
    after: head(squash(rangeText(afterRange)).trimEnd(), AFTER_CHARS),
  };
}
