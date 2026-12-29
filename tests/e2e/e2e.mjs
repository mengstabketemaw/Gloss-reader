// Drives the real Gloss Reader binary through tauri-driver (WebDriver).
import { writeFileSync } from "node:fs";
import { readFileSync } from "node:fs";
import { existsSync } from "node:fs";
const [, , BIN, EPUB, SHOTS, PDF, LOG, WORK] = process.argv;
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

  // Read aloud: the speaker button reads the selection, and stops on a second tap.
  const pressed = () => run(`return document.querySelector('#read-aloud').getAttribute('aria-pressed')`);
  await run(`document.querySelector('#read-aloud').click()`);
  await waitFor(`return document.querySelector('#read-aloud').getAttribute('aria-pressed') === 'true'`, "reading aloud", 3000);
  await sleep(500);
  check(existsSync(`${WORK}/heard.txt`) && readFileSync(`${WORK}/heard.txt`, "utf8") === "a truth universally acknowledged", "read aloud speaks the selected text");
  await sleep(2500);
  check((await pressed()) === "true", "the button stays a stop button while the voice is still speaking");
  await shot("4b-reading-aloud");
  await run(`document.querySelector('#read-aloud').click()`);
  check((await pressed()) === "false", "a second tap stops reading aloud");
  await run(`document.querySelector('#read-aloud').click()`);
  await waitFor(`return document.querySelector('#read-aloud').getAttribute('aria-pressed') === 'true'`, "reading aloud again", 3000);

  // Keep screen on: the text menu's switch holds the idle lock while reading.
  const inhibit = () => (existsSync(`${WORK}/inhibit.log`) ? readFileSync(`${WORK}/inhibit.log`, "utf8").trim().split("\n") : []);
  await run(`document.querySelector('#look-button').click()`);
  check(await run(`return document.querySelector('#keep-screen-on').checked === false`), "keep screen on is off by default");
  await run(`document.querySelector('#keep-screen-on').click()`);
  await sleep(600);
  check(inhibit().join(",") === "held", "turning on keep screen on holds the idle lock");
  check(await run(`return localStorage.getItem('keepScreenOn') === '1'`), "the keep screen on choice is remembered");
  await shot("4c-keep-screen-on");
  await run(`document.querySelector('#keep-screen-on').click()`);
  await sleep(600);
  check(inhibit().join(",") === "held,released", "turning it off lets the screen turn off again");
  await run(`document.querySelector('#keep-screen-on').click()`);
  await sleep(600);

  // Same selection again comes from the cache (no new request).
  await run(`document.querySelector('#explain-close').click()`);
  check((await pressed()) === "false", "closing the explanation stops reading aloud");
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
  await sleep(300);
  check(inhibit().join(",") === "held,released,held,released", "leaving the book lets the screen turn off");
  const meta = await run(`return document.querySelector('.book .book-meta .muted').textContent`);
  check(/1 note/.test(meta) && !/^0%/.test(meta), `the library card shows progress and the note (${meta})`);
  await run(`document.querySelector('.book').click()`);
  await waitFor(`return document.querySelector('#chapter-title').textContent === 'Chapter 2'`, "resume position", 8000);
  check(true, "reopening the book resumes in Chapter 2");
  await sleep(300);
  check(inhibit().at(-1) === "held", `reopening the book keeps the screen on again (${inhibit().join(",")})`);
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

  // Settings: tabs, and a tap on the backdrop closes it.
  await run(`document.querySelector('#library-settings').click()`);
  await waitFor(`return document.querySelector('#settings-dialog').open`, "settings dialog");
  check(await run(`return !document.querySelector('[data-panel=ai]').hidden && document.querySelector('[data-panel=sync]').hidden`), "Settings opens on the AI tab");
  await run(`document.querySelector('[data-tab=sync]').click()`);
  check(await run(`return document.querySelector('[data-panel=ai]').hidden && !document.querySelector('[data-panel=sync]').hidden`), "the Sync tab shows only the sync settings");
  await shot("13-settings-sync-tab");
  await run(`document.querySelector('#settings-dialog').dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 3, clientY: 3 }))`);
  check(await run(`return !document.querySelector('#settings-dialog').open`), "a tap outside Settings closes it");

  // Gemini as the Explain provider.
  await run(`document.querySelector('#library-settings').click()`);
  await waitFor(`return document.querySelector('#settings-dialog').open`, "settings dialog again");
  await run(`const p = document.querySelector('#provider'); p.value = 'gemini'; p.dispatchEvent(new Event('change'));`);
  check(await run(`return !document.querySelector('.provider-fields[data-provider=gemini]').hidden && document.querySelector('.provider-fields[data-provider=claude]').hidden`), "choosing Gemini shows the Gemini fields");
  await run(`document.querySelector('#gemini-key').value = 'test-gemini-key'; document.querySelector('#save-settings').click();`);
  await waitFor(`return !document.querySelector('#settings-dialog').open`, "settings closed");
  const s2 = await runAsync(`const done = arguments[arguments.length-1]; window.__TAURI_INTERNALS__.invoke('get_settings').then(done);`);
  check(s2.provider === "gemini" && s2.hasGeminiKey && s2.geminiModel === "gemini-2.5-flash-lite", `Gemini is saved as the provider (${JSON.stringify({ p: s2.provider, k: s2.hasGeminiKey, m: s2.geminiModel })})`);
  await shot("14-gemini-settings");
  await run(`[...document.querySelectorAll('.book')].find(b => b.textContent.includes('Pride')).click()`);
  await waitFor(`const v = document.querySelector('foliate-view'); return !!(v && v.lastLocation && v.renderer.getContents()[0])`, "book open", 20000);
  await sleep(800);
  await run(`
    const { doc } = document.querySelector('foliate-view').renderer.getContents()[0];
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    let node; while ((node = walker.nextNode()) && !node.data.includes('Bennet')) {}
    const start = node.data.indexOf('Bennet');
    const r = doc.createRange(); r.setStart(node, start); r.setEnd(node, start + 'Bennet'.length);
    const sel = doc.getSelection(); sel.removeAllRanges(); sel.addRange(r);`);
  await waitFor(`return !document.querySelector('#explain-button').hidden`, "explain button (Gemini)", 3000);
  await run(`document.querySelector('#explain-button').click()`);
  const gAnswer = await waitFor(`const a = document.querySelector('#explain-thread .answer'); return a && !a.classList.contains('streaming') && a.textContent.length > 10 && a.textContent`, "Gemini answer", 15000);
  check(gAnswer.includes("Gemini says"), `the explanation comes from Gemini (${gAnswer.slice(0, 50)})`);
  const geminiCall = readFileSync(LOG, "utf8").trim().split("\n").map((l) => JSON.parse(l)).find((r) => r.path.includes(":streamGenerateContent"));
  check(!!geminiCall && geminiCall.gkey === "test-gemini-key" && geminiCall.path.includes("gemini-2.5-flash-lite") && !!geminiCall.body.systemInstruction, "Gloss calls Gemini with the saved key and model");
  await shot("15-gemini-explain");

  // Taps outside a panel or menu close it, inside the page too.
  await run(`
    const { doc } = document.querySelector('foliate-view').renderer.getContents()[0];
    doc.getSelection().removeAllRanges();
    doc.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 50, clientY: 50 }));`);
  check(await run(`return document.querySelector('#explain-panel').hidden`), "a tap on the page closes the explanation");
  await run(`document.querySelector('#toc-button').click()`);
  check(await run(`return !document.querySelector('#toc-panel').hidden`), "contents panel opens");
  await run(`document.querySelector('#view-host').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))`);
  check(await run(`return document.querySelector('#toc-panel').hidden`), "a tap outside the contents panel closes it");
  await run(`document.querySelector('#look-button').click()`);
  await run(`document.querySelector('#view-host').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))`);
  check(await run(`return document.querySelector('#look-menu').hidden`), "a tap outside the text menu closes it");

  // A tap on the left side of the page turns back a page (the book is open at its end).
  await sleep(300);
  const before = await run(`return document.querySelector('foliate-view').lastLocation.cfi`);
  await run(`
    const { doc } = document.querySelector('foliate-view').renderer.getContents()[0];
    const left = doc.defaultView.frameElement.getBoundingClientRect().left;
    const x = innerWidth * 0.15 - left, y = 300;
    doc.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: x, clientY: y }));
    doc.body.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: x, clientY: y }));`);
  await waitFor(`return document.querySelector('foliate-view').lastLocation.cfi !== ${JSON.stringify(before)}`, "page turn by tap", 5000);
  check(true, "a tap on the side of the page turns the page");

  // Phone full screen: the bars slide away without moving the text.
  await run(`document.querySelector('#reader').classList.add('immersive', 'chrome-hidden')`);
  await sleep(500);
  const immersive = await run(`const h = document.querySelector('#reader header').getBoundingClientRect(); const f = document.querySelector('#reader .footer').getBoundingClientRect(); const v = document.querySelector('#view-host').getBoundingClientRect(); return { hb: h.bottom, ft: f.top, vh: v.height, ih: innerHeight }`);
  check(immersive.hb <= 1 && immersive.ft >= immersive.ih - 1 && Math.abs(immersive.vh - immersive.ih) < 2, `in full screen the page fills the screen and the bars are hidden (${JSON.stringify(immersive)})`);
  await shot("16-immersive");
  await run(`document.querySelector('#reader').classList.remove('immersive', 'chrome-hidden'); document.querySelector('#back').click()`);
  await waitFor(`return !document.querySelector('#library').hidden`, "library");

  // Find books: an OPDS catalog.
  await run(`document.querySelector('#find-books').click()`);
  await waitFor(`return !document.querySelector('#sources').hidden && document.querySelectorAll('#source-picker .chip').length >= 3`, "find books screen");
  check(await run(`return [...document.querySelectorAll('#source-picker .chip')].map(c => c.textContent).join('|').startsWith('Project Gutenberg|Internet Archive')`), "Find books lists Project Gutenberg and Internet Archive");
  await waitFor(`return document.querySelector('#source-status').textContent.length > 0`, "gutenberg status", 40000);
  await run(`[...document.querySelectorAll('#source-picker .chip')].find(c => c.textContent.includes('Add catalog')).click()`);
  await waitFor(`return document.querySelector('#catalog-dialog').open`, "catalog dialog");
  await run(`document.querySelector('#catalog-name').value = 'Test catalog'; document.querySelector('#catalog-url').value = 'http://127.0.0.1:8797/opds'; document.querySelector('#catalog-form button[value=save]').click();`);
  await waitFor(`return [...document.querySelectorAll('#source-picker .chip[aria-pressed=true]')].some(c => c.textContent === 'Test catalog')`, "catalog chosen");
  check(true, "an OPDS catalog can be added");
  await run(`document.querySelector('#source-query').value = 'pride'; document.querySelector('#source-search button').click();`);
  await waitFor(`return [...document.querySelectorAll('.source-result .title')].some(t => t.textContent === 'Pride and Prejudice')`, "OPDS result", 10000);
  check(true, "searching the catalog finds the book");
  await waitFor(`return !!document.querySelector('.source-result .result-cover img')`, "result cover", 8000);
  check(true, "the result shows the catalog's cover");
  await shot("17-find-books");
  await run(`document.querySelector('.source-result button').click()`);
  await waitFor(`return document.querySelector('.source-result button').textContent === 'Read'`, "book added", 15000);
  const count = await runAsync(`const done = arguments[arguments.length-1]; window.__TAURI_INTERNALS__.invoke('list_books').then(b => done(b.length));`);
  // The catalog serves the same file that is already in the library, so it is
  // recognised rather than added twice.
  check(count === 2, `the downloaded book is recognised as one already in the library (${count} books)`);
  const refused = await runAsync(`const done = arguments[arguments.length-1]; window.__TAURI_INTERNALS__.invoke('fetch_text', { url: 'http://example.com/feed' }).then(() => done('fetched'), e => done(String(e)));`);
  check(/https/.test(refused), "book sources refuse plain http addresses");

  // A plugin from a list of plugins.
  const chip = (label) => `[...document.querySelectorAll('#source-picker .chip')].find(c => c.textContent === '${label}')`;
  await run(`${chip("+ Plugins")}.click()`);
  await waitFor(`return document.querySelector('#plugins-dialog').open`, "plugins dialog");
  await run(`document.querySelector('#plugins-repo').value = 'http://127.0.0.1:8797/plugins'; document.querySelector('#plugins-add').click()`);
  const pluginButton = (label) => `[...document.querySelectorAll('.plugin-row')].find(r => r.textContent.includes('Test plugin') && r.querySelector('button').textContent === '${label}')?.querySelector('button')`;
  await waitFor(`return !!${pluginButton("Install")}`, "plugin offered", 15000);
  await shot("18-plugins");
  await run(`${pluginButton("Install")}.click()`);
  await waitFor(`return !!${pluginButton("Remove")}`, "plugin installed");
  await run(`document.querySelector('#plugins-close').click(); ${chip("Test plugin")}.click()`);
  await waitFor(`return [...document.querySelectorAll('.source-result .title')].some(t => t.textContent === 'Plugin Pride')`, "plugin result", 15000);
  check(true, "a plugin added from a link finds a book");
  const blocked = await runAsync(`const done = arguments[arguments.length-1]; window.__TAURI_INTERNALS__.invoke('fetch_text', { url: 'http://127.0.0.1:8797/books.html', hosts: ['example.org'] }).then(() => done('fetched'), e => done(String(e)));`);
  check(/isn't in its list/.test(blocked), "a plugin can't reach sites it doesn't list");
  await run(`document.querySelector('.source-result button').click()`);
  await waitFor(`return document.querySelector('.source-result button').textContent === 'Read'`, "plugin book added", 15000);
  await run(`document.querySelector('.source-result button').click()`);
  await waitFor(`return !document.querySelector('#reader').hidden && document.querySelector('#book-title').textContent === 'Pride and Prejudice'`, "downloaded book opens", 20000);
  check(true, "the downloaded book opens from the result");
} catch (e) {
  console.log("FAIL", e.message);
  process.exitCode = 1;
  await shot("error").catch(() => {});
} finally {
  await wd("DELETE", `/session/${sid}`).catch(() => {});
}
