'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const browser = require('../src/main/browser');
const { LoopGuard } = require('../src/main/guards');

const PAGE = `<!doctype html><title>Notes</title><p id="log">-</p>
<label><input type="checkbox" id="theme" onchange="log.textContent='dark '+this.checked"> Dark mode</label>
<main><textarea id="note" oninput="log.textContent='note '+this.value"></textarea></main>
<input name="email" oninput="log.textContent='mail '+this.value"><input type="password" aria-label="Pass" value="hunter2-secret">
<canvas id="game" width="50" height="50" onclick="log.textContent='canvas'"></canvas>
<button onclick="log.textContent='at ten'">10:30</button><button onclick="log.textContent='paid'">Pay: 5.00 &gt;</button>`;

test('browser: elements are found by the names a small model uses for them', { timeout: 90_000 }, async (t) => {
  if (!browser.available()) return t.skip('no browser on this machine');
  const srv = http.createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE));
  await new Promise((r) => srv.listen(0, '127.0.0.1', () => r()));
  const key = `names-${process.pid}`;
  t.after(() => { srv.close(); return browser.act(key, { action: 'close' }); });
  await browser.act(key, { action: 'open', url: `http://127.0.0.1:${/** @type {any} */ (srv.address()).port}/` });
  for (const [step, shows] of /** @type {[any, RegExp][]} */ ([
    [{ action: 'fill', target: 'textarea', value: 'one' }, /note one/],
    [{ action: 'fill', target: 'body main textarea', value: 'two' }, /note two/],
    [{ action: 'click', target: 'label="Dark mode"' }, /dark true/],
    [{ action: 'fill', target: 'name=email', value: 'a@b.c' }, /mail a@b\.c/],
    [{ action: 'click', target: 'canvas' }, /canvas/],
    // A time or a price has the signs of a selector and is still the words on the button.
    [{ action: 'click', target: '10:30' }, /at ten/],
    [{ action: 'click', target: 'Pay: 5.00 >' }, /paid/],
    [{ action: 'click', target: 'button"10:30"' }, /at ten/],
    [{ action: 'click', target: 'main > textarea' }, /at ten/],
  ])) assert.match((await browser.act(key, step)).text, shows, step.target);

  const missing = await browser.act(key, { action: 'click', target: 'Checkout' }).then((r) => r.text, (e) => e.message);
  assert.match(missing, /There is no "Checkout" on this page/);
  assert.match(missing, /#note/, 'says what is there');
  assert.doesNotMatch(missing, /hunter2/, 'and never what the user typed into a password field');
});

test('loop guard: a field that is not found does not lock the whole browser', () => {
  const guard = new LoopGuard();
  for (const target of ['notes', 'notes box', 'the box']) {
    guard.check('browser', { action: 'fill', target });
    guard.record('browser', { action: 'fill', target }, false, 'There is no such field');
  }
  assert.equal(guard.check('browser', { action: 'read' }), null);
  assert.equal(guard.check('browser', { action: 'open', url: 'http://localhost:1/' }), null);

  const same = new LoopGuard();
  let blocked = null;
  for (let i = 0; i < 4 && !blocked; i++) {
    blocked = same.check('browser', { action: 'click', target: 'Save' });
    if (!blocked) same.record('browser', { action: 'click', target: 'Save' }, false, 'nope');
  }
  assert.match(String(blocked), /Loop guard/, 'the same failing click is still held back');
});

test('opening a picture or a file of the project in the browser says what to do instead', async () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), tools = require('../src/main/tools');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-open-'));
  try {
    const open = (/** @type {string} */ url) => tools.prepare(/** @type {any} */ ({ root, cwd: root, readFiles: new Map() }), 'browser', { action: 'open', url });
    await assert.rejects(open('file:///C:/village/reference.jpg'), /valid http\(s\) url\. read_file shows you a picture/);
    await assert.rejects(open('file:///C:/village/index.html'), /valid http\(s\) url\. .*start_process/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
