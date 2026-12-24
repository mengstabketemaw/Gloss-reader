// Two "devices" (separate data folders) sync progress and notes through a
// mock Supabase. Run one phase per app session: a1, b, a2.
const [, , BIN, EPUB, PHASE, CODE, SUPA] = process.argv;
const W = "http://127.0.0.1:4444";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function wd(method, path, body) {
  const res = await fetch(W + path, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const json = await res.json();
  if (json.value && json.value.error) throw new Error(`${path}: ${json.value.error} ${json.value.message}`);
  return json.value;
}
let sid;
const run = (script, args = []) => wd("POST", `/session/${sid}/execute/sync`, { script, args });
const call = (cmd, args) => wd("POST", `/session/${sid}/execute/async`, {
  script: `const done = arguments[arguments.length-1];
    window.__TAURI_INTERNALS__.invoke(arguments[0], arguments[1]).then(v => done({ ok: v }), e => done({ error: String(e) }));`,
  args: [cmd, args],
});
async function waitFor(script, what, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await run(script); if (v) return v; await sleep(200); }
  throw new Error(`timed out waiting for ${what}`);
}
const check = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"} [${PHASE}] ${msg}`); if (!cond) process.exitCode = 1; };
const dump = async () => (await fetch(`${SUPA}/dump`)).json();

sid = (await wd("POST", "/session", { capabilities: { alwaysMatch: { "tauri:options": { application: BIN } } } })).sessionId;
try {
  await waitFor(`return !!document.querySelector('#add-book')`, "library");
  const saved = await call("save_settings", { update: { apiKey: null, model: "", effort: "low", language: "English", syncUrl: SUPA, syncKey: "anon-test", syncCode: CODE } });
  check(saved.ok && saved.ok.syncReady, "sync settings are saved");
  if (PHASE !== "a2") {
    const added = await call("import_path", { path: EPUB });
    check(!!added.ok, "the book is added");
  }
  await run(`location.reload()`);
  await waitFor(`return document.querySelectorAll('.book').length === 1`, "book card");

  if (PHASE === "a1") {
    await run(`document.querySelector('.book').click()`);
    await waitFor(`const v = document.querySelector('foliate-view'); return !!(v && v.renderer && v.renderer.getContents && v.renderer.getContents().length)`, "pages");
    await sleep(500);
    await run(`
      const { doc } = document.querySelector('foliate-view').renderer.getContents()[0];
      const w = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT); let n;
      while ((n = w.nextNode()) && !n.data.includes('Netherfield Park')) {}
      const i = n.data.indexOf('Netherfield Park'); const r = doc.createRange(); r.setStart(n, i); r.setEnd(n, i + 16);
      const s = doc.getSelection(); s.removeAllRanges(); s.addRange(r);`);
    await waitFor(`return !document.querySelector('#explain-button').hidden`, "explain button");
    await run(`document.querySelector('#explain-button').click()`);
    await waitFor(`const a = document.querySelector('#explain-thread .answer'); return a && !a.classList.contains('streaming') && !a.classList.contains('thinking') && a.textContent.length > 20`, "answer", 15000);
    await run(`document.querySelector('#save-note').click()`);
    await sleep(500);
    await run(`document.querySelector('#explain-close').click(); document.querySelector('#toc-button').click()`);
    await run(`[...document.querySelectorAll('#toc a')].find(a => a.textContent === 'Chapter 2').click()`);
    await waitFor(`return document.querySelector('#chapter-title').textContent === 'Chapter 2'`, "chapter 2");
    await sleep(1500);
    await run(`document.querySelector('#back').click()`);
    let rows = [];
    for (let i = 0; i < 40 && !rows.some((r) => r.kind === "note"); i++) { await sleep(250); rows = await dump(); }
    if (!rows.length) console.log("sync status:", await run(`return document.querySelector('#library-sync').textContent + ' | ' + document.querySelector('#library-sync').title`));
    check(rows.some((r) => r.kind === "progress") && rows.some((r) => r.kind === "note" && !r.data.deleted), `progress and the note reach the server (${rows.length} rows)`);
  }

  if (PHASE === "b") {
    const meta = await waitFor(`const t = document.querySelector('.book .book-meta .muted')?.textContent ?? ''; return /1 note/.test(t) ? t : ''`, "synced note count", 10000);
    check(!/^0%/.test(meta), `the other device's progress and note arrive (${meta})`);
    await run(`document.querySelector('.book').click()`);
    await waitFor(`return document.querySelector('#chapter-title').textContent === 'Chapter 2'`, "synced position", 10000);
    check(true, "opening the book goes to where the other device stopped");
    await run(`document.querySelector('#notes-button').click()`);
    await waitFor(`return document.querySelectorAll('#notes .note').length === 1`, "synced note");
    check((await run(`return document.querySelector('#notes .note-quote').textContent`)) === "Netherfield Park", "the synced note shows in Notes");
    await run(`document.querySelector('#notes .note .delete').click()`);
    await waitFor(`return document.querySelectorAll('#notes .note').length === 0`, "note deleted");
    await sleep(2800);
    const rows = await dump();
    check(rows.some((r) => r.kind === "note" && r.data.deleted), "deleting the note syncs to the server");
  }

  if (PHASE === "a2") {
    const meta = await waitFor(`const t = document.querySelector('.book .book-meta .muted')?.textContent ?? ''; return /note/.test(t) ? '' : t`, "note removed on device A", 10000);
    check(!/note/.test(meta), `the deletion reaches the first device (${meta})`);
    await run(`document.querySelector('#library-settings').click()`);
    await sleep(300);
    check((await run(`return document.querySelector('#sync-status').textContent`)).startsWith("Last synced"), "Settings shows when it last synced");
  }
} catch (e) {
  console.log(`FAIL [${PHASE}]`, e.message);
  process.exitCode = 1;
} finally {
  await wd("DELETE", `/session/${sid}`).catch(() => {});
}
