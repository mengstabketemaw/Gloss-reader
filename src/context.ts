// Gets the text around a selection, so the AI can explain it in context.

export const BEFORE_CHARS = 1500;
export const AFTER_CHARS = 600;

const squash = (s: string) => s.replace(/\s+/g, " ");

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
    selection: squash(range.toString()).trim(),
    before: tail(squash(beforeRange.toString()).trimStart(), BEFORE_CHARS),
    after: head(squash(afterRange.toString()).trimEnd(), AFTER_CHARS),
  };
}
