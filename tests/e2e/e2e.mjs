// Drives the real Gloss Reader binary through tauri-driver (WebDriver).
import { writeFileSync } from "node:fs";
const [, , BIN, EPUB, SHOTS, PDF] = process.argv;
const W = "http://127.0.0.1:4444";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function wd(method, path, body) {
  const res = await fetch(W + path, {
    method,
    headers: { "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json();
  if (json.value && json.value.error) throw new Error(`${path}: ${json.value.error} ${json.value.message}`);
  return json.value;
}

let sid;
const run = (script, args = []) => wd("POST", `/session/${sid}/execute/sync`, { script, args });
const runAsync = (script, args = []) => wd("POST", `/session/${sid}/execute/async`, { script, args });
async function shot(name) {
  const b64 = await wd("GET", `/session/${sid}/screenshot`);
  writeFileSync(`${SHOTS}/${name}.png`, Buffer.from(b64, "base64"));
}
async function waitFor(script, what, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await run(script);
    if (v) return v;
    await sleep(200);
  }
  throw new Error(`timed out waiting for ${what}`);
}
const check = (cond, msg) => {
  console.log(`${cond ? "PASS" : "FAIL"} ${msg}`);
  if (!cond) process.exitCode = 1;
};

const session = await wd("POST", "/session", {
  capabilities: { alwaysMatch: { "tauri:options": { application: BIN } } },
});
sid = session.sessionId;
try {
  await wd("POST", `/session/${sid}/window/rect`, { width: 1200, height: 820 }).catch(() => {});
  await waitFor(`return !!document.querySelector('#add-book')`, "library");
  await waitFor(`return !document.querySelector('#empty').hidden`, "empty message", 5000);
  check(true, "empty library shows the empty message");
  check(await run(`return document.querySelector('#key-banner').hidden === false`), "missing key banner shows when no key is saved");
  await shot("1-library-empty");

  const entry = await runAsync(
    `const done = arguments[arguments.length-1];
     window.__TAURI_INTERNALS__.invoke('import_path', { path: arguments[0] }).then(done, e => done({ error: String(e) }));`,
    [EPUB],
  );
  check(entry && entry.id && !entry.error, `import_path adds the book (${JSON.stringify(entry).slice(0, 80)})`);
  await run(`location.reload()`);
  await waitFor(`return document.querySelectorAll('.book').length === 1`, "book card");
  await run(`document.querySelector('.book').click()`);
  await waitFor(`const v = document.querySelector('foliate-view'); return !!(v && v.renderer && v.renderer.getContents && v.renderer.getContents().length)`, "book pages");
  await sleep(800);
  check((await run(`return document.querySelector('#book-title').textContent`)) === "Pride and Prejudice", "title comes from the book's metadata");
  check((await run(`return document.querySelector('#chapter-title').textContent`)) === "Chapter 1", "chapter name shows");
  await shot("2-reader");

  // Select a phrase inside the book's page.
  const selected = await run(`
    const v = document.querySelector('foliate-view');
    const { doc } = v.renderer.getContents()[0];
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    let node; while ((node = walker.nextNode()) && !node.data.includes('universally acknowledged')) {}
    const start = node.data.indexOf('a truth universally acknowledged');
    const r = doc.createRange(); r.setStart(node, start); r.setEnd(node, start + 'a truth universally acknowledged'.length);
    const sel = doc.getSelection(); sel.removeAllRanges(); sel.addRange(r);
    return sel.toString();`);
  check(selected === "a truth universally acknowledged", "text can be selected in the page");
  await waitFor(`return !document.querySelector('#explain-button').hidden`, "explain button", 3000);
  check(true, "Explain button appears after a selection");
  await shot("3-selection");

  await run(`document.querySelector('#explain-button').click()`);
  await waitFor(`return !document.querySelector('#explain-panel').hidden`, "explain panel");
  const answer = await waitFor(
    `const a = document.querySelector('#explain-thread .answer'); return a && !a.classList.contains('streaming') && !a.classList.contains('thinking') && a.textContent.length > 20 ? a.textContent : ''`,
    "explanation", 15000);
  check(answer.includes("Austen's irony"), `the streamed explanation shows (${answer.slice(0, 60)}…)`);
  check(await run(`return !!document.querySelector('#explain-thread strong')`), "bold text is rendered");
  check((await run(`return document.querySelector('#explain-quote').textContent`)) === "a truth universally acknowledged", "the panel quotes the selection");
  await shot("4-explanation");

  // Follow-up question
  await run(`const i = document.querySelector('#followup-input'); i.value = 'Is this sarcastic?'; document.querySelector('#followup-form').requestSubmit();`);
  await waitFor(`return document.querySelectorAll('#explain-thread .answer').length === 2 && !document.querySelectorAll('#explain-thread .answer')[1].classList.contains('streaming') && document.querySelectorAll('#explain-thread .answer')[1].textContent.length > 20`, "follow-up answer", 15000);
  check(await run(`return document.querySelector('#explain-thread .question').textContent === 'Is this sarcastic?'`), "follow-up question shows in the thread");

  // Same selection again comes from the cache (no new request).
  await run(`document.querySelector('#explain-close').click()`);
  await run(`
    const { doc } = document.querySelector('foliate-view').renderer.getContents()[0];
    const sel = doc.getSelection(); const r = sel.rangeCount ? sel.getRangeAt(0) : null;
    sel.removeAllRanges(); if (r) sel.addRange(r);`);
  await waitFor(`return !document.querySelector('#explain-button').hidden`, "explain button again", 3000);
  await run(`document.querySelector('#explain-button').click()`);
  await waitFor(`return document.querySelector('#explain-meta').textContent === 'From earlier'`, "cached answer", 5000);
  check(true, "asking again about the same text uses the cached answer");

  // Save as note and view notes
  await run(`document.querySelector('#save-note').click()`);
  await sleep(500);
  await run(`document.querySelector('#notes-button').click()`);
  await waitFor(`return document.querySelectorAll('#notes .note').length === 1`, "saved note");
  check(true, "the explanation is saved as a note");
  await waitFor(`
    const c = document.querySelector('foliate-view').renderer.getContents()[0];
    return !!(c.overlayer && c.overlayer.element.querySelectorAll('rect').length);`, "note highlight", 5000);
  check(true, "the saved note is highlighted on the page");
  await shot("5-notes");

  // Contents panel and navigation
  await run(`document.querySelector('#toc-button').click()`);
  await run(`[...document.querySelectorAll('#toc a')].find(a => a.textContent === 'Chapter 2').click()`);
  await waitFor(`return document.querySelector('#chapter-title').textContent === 'Chapter 2'`, "chapter 2");
  check(true, "the contents panel moves to Chapter 2");

  // Search inside the book
  await run(`document.querySelector('#search-button').click()`);
  await run(`document.querySelector('#search-input').value = 'Bennet'; document.querySelector('#search-form').requestSubmit();`);
  const found = await waitFor(`const s = document.querySelector('#search-status').textContent; return /result/.test(s) ? s : ''`, "search results", 10000);
  check(found === "3 results", `search finds every "Bennet" (${found})`);
  await shot("5b-search");
  await run(`[...document.querySelectorAll('#search-results a')].pop().click()`);
  await waitFor(`return document.querySelector('#chapter-title').textContent === 'Chapter 2'`, "search jump", 5000);
  check(true, "a search result opens its place in the book");
  await run(`document.querySelector('#search-panel .close-panel').click()`);

  // Dark theme
  await run(`document.querySelector('#toc-button').click(); document.querySelector('#look-button').click(); document.querySelector('[data-theme=dark]').click(); document.querySelector('#look-button').click();`);
  await sleep(400);
  check((await run(`return document.documentElement.dataset.theme`)) === "dark", "dark theme applies");
  await shot("6-dark-chapter2");

  // Back to the library: progress and note count are kept
  await sleep(1200);
  await run(`document.querySelector('#back').click()`);
  await waitFor(`return document.querySelectorAll('.book').length === 1`, "library again");
  const meta = await run(`return document.querySelector('.book .book-meta .muted').textContent`);
  check(/1 note/.test(meta) && !/^0%/.test(meta), `the library card shows progress and the note (${meta})`);
  await run(`document.querySelector('.book').click()`);
  await waitFor(`return document.querySelector('#chapter-title').textContent === 'Chapter 2'`, "resume position", 8000);
  check(true, "reopening the book resumes in Chapter 2");
  await shot("7-resumed");

  // Phone-sized window: the explanation opens as a bottom sheet.
  await wd("POST", `/session/${sid}/window/rect`, { width: 412, height: 860 });
  await sleep(1200);
  await run(`
    const { doc } = document.querySelector('foliate-view').renderer.getContents()[0];
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    let node; while ((node = walker.nextNode()) && !node.data.includes('waited on')) {}
    const start = node.data.indexOf('waited on');
    const r = doc.createRange(); r.setStart(node, start); r.setEnd(node, start + 'waited on'.length);
    const sel = doc.getSelection(); sel.removeAllRanges(); sel.addRange(r);`);
  await waitFor(`return !document.querySelector('#explain-button').hidden`, "explain button on phone", 3000);
  await shot("8-phone-selection");
  await run(`document.querySelector('#explain-button').click()`);
  await waitFor(`const a = document.querySelector('#explain-thread .answer'); return a && !a.classList.contains('streaming') && a.textContent.length > 20`, "phone answer", 15000);
  const sheet = await run(`const r = document.querySelector('#explain-panel').getBoundingClientRect(); return { top: r.top, bottom: r.bottom, width: r.width, vw: innerWidth, vh: innerHeight }`);
  check(Math.abs(sheet.width - sheet.vw) < 2 && sheet.top > 100, `explanation is a bottom sheet on a phone (${JSON.stringify(sheet)})`);
  await shot("9-phone-explanation");

  // PDF: import, open, select text, explain.
  await wd("POST", `/session/${sid}/window/rect`, { width: 1200, height: 820 });
  await run(`document.querySelector('#explain-close').click(); document.querySelector('#back').click()`);
  const pdfEntry = await runAsync(
    `const done = arguments[arguments.length-1];
     window.__TAURI_INTERNALS__.invoke('import_path', { path: arguments[0] }).then(done, e => done({ error: String(e) }));`,
    [PDF],
  );
  check(pdfEntry && pdfEntry.id && !pdfEntry.error, "a PDF can be added");
  await run(`location.reload()`);
  await waitFor(`return document.querySelectorAll('.book').length === 2`, "two books");
  await run(`[...document.querySelectorAll('.book')].find(b => b.textContent.includes('darwin')).click()`);
  await waitFor(`
    const v = document.querySelector('foliate-view');
    const c = v && v.renderer && v.renderer.getContents && v.renderer.getContents()[0];
    return !!(c && c.doc && c.doc.querySelectorAll('.textLayer span').length > 2);`, "PDF text layer", 20000);
  check((await run(`return document.querySelector('#book-title').textContent`)) === "The Origin of Species", "the PDF's title comes from its metadata");
  await shot("10-pdf");
  const pdfSel = await run(`
    const { doc } = document.querySelector('foliate-view').renderer.getContents()[0];
    const span = [...doc.querySelectorAll('.textLayer span')].find(s => s.textContent.includes('Beagle'));
    const node = span.firstChild; const start = node.data.indexOf('H.M.S. Beagle');
    const r = doc.createRange(); r.setStart(node, start); r.setEnd(node, start + 'H.M.S. Beagle'.length);
    const sel = doc.getSelection(); sel.removeAllRanges(); sel.addRange(r);
    return sel.toString();`);
  check(pdfSel === "H.M.S. Beagle", "text can be selected in a PDF");
  await waitFor(`return !document.querySelector('#explain-button').hidden`, "explain button on PDF", 3000);
  await run(`document.querySelector('#explain-button').click()`);
  await waitFor(`const a = document.querySelector('#explain-thread .answer'); return a && !a.classList.contains('streaming') && a.textContent.length > 20`, "PDF answer", 15000);
  check(true, "Explain works on PDF text");
  await shot("11-pdf-explain");
  await run(`document.querySelector('#explain-close').click(); document.querySelector('#back').click()`);
  await waitFor(`return document.querySelectorAll('.book').length === 2`, "library with two books");
  await waitFor(`return !!document.querySelector('.cover.has-image img')`, "PDF cover", 8000);
  check(true, "the library shows the PDF's first page as its cover");
  await shot("12-library-covers");
} catch (e) {
  console.log("FAIL", e.message);
  process.exitCode = 1;
  await shot("error").catch(() => {});
} finally {
  await wd("DELETE", `/session/${sid}`).catch(() => {});
}
