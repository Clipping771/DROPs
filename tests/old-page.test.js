'use strict';
// Seen with a free model on 28 December 2026: asked for a green button, it was sent back three times for things the page
// already had (no viewport tag, a button without a script), and the finished work was shown as "not finished".
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const browser = require('../src/main/browser');
const { serveStatic } = require('../src/main/harness-discipline');
const { deadBefore, setOlderApart, olderNote } = require('../src/main/old-page');

const skip = !browser.available() && 'no browser here';
const PAGE = '<!doctype html><html lang="en"><head><title>Shop</title><link rel="stylesheet" href="style.css"></head><body><h1>Shop</h1><button class="buy">Buy</button> <button class="back">Back</button></body></html>';
const dirs = [];
after(async () => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); await browser.closeAll?.(); });

/** A static site after a turn: `before` is what the changed files were. */
function site(goal, now, before) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-oldpage-'));
  dirs.push(dir);
  for (const [f, c] of Object.entries({ 'index.html': PAGE, 'style.css': 'button { color: #111; }', ...now })) fs.writeFileSync(path.join(dir, f), c);
  const files = Object.fromEntries(Object.entries(before).map(([f, c]) => [path.join(dir, f), c]));
  return { data: { projectDir: dir, lastUserGoal: { text: goal, full: goal }, turns: [{ files }] }, isStaticSite: () => true };
}
const DEAD = 'clicking "Buy" changed nothing on /';
const GREEN = { 'style.css': 'button { color: #111; }\n.buy { background: green; color: #fff; }' }, WAS = { 'style.css': 'button { color: #111; }' };

test('a button that did nothing before a change of its colour is no open problem', { skip, timeout: 90_000 }, async () => {
  assert.equal(await deadBefore(site('Make the Buy button green, and leave the other button alone.', GREEN, WAS), {}, DEAD), true);
});

test('a dead button stays a problem when it worked before, is new, or is what the request is about', { skip, timeout: 90_000 }, async () => {
  const live = PAGE.replace('</body>', '<script>document.querySelector(".buy").onclick = () => { document.querySelector("h1").textContent = "Bought"; };</script></body>');
  const color = 'Make the Buy button green.';
  assert.equal(await deadBefore(site(color, { ...GREEN }, { ...WAS, 'index.html': live }), {}, DEAD), false, 'its script was removed');
  assert.equal(await deadBefore(site(color, { ...GREEN, 'index.html': live }, WAS), {}, DEAD), false, 'it worked before');
  assert.equal(await deadBefore(site(color, { 'index.html': PAGE }, { 'index.html': null }), {}, DEAD), false, 'the page is new');
  assert.equal(await deadBefore(site(color, { 'index.html': PAGE }, { 'index.html': PAGE.replace('<button class="buy">Buy</button>', '') }), {}, DEAD), false, 'the button is new');
  for (const goal of ['Make the Buy button work.', 'Buy button e click korle cart e jog hobe', 'The Buy button is broken, fix it.']) {
    assert.equal(await deadBefore(site(goal, GREEN, WAS), {}, DEAD), false, goal);
  }
  assert.equal(await deadBefore(site(color, GREEN, WAS), { userReportedBug: true }, DEAD), false);
  assert.equal(await deadBefore(site(color, GREEN, WAS), {}, 'page error: x is not defined on /'), false, 'an error is never set aside');
});

test('design problems the page already had are named, not sent as work', { skip, timeout: 90_000 }, async () => {
  const viewport = { severe: true, text: 'on a phone (375px): no <meta name="viewport">: on a phone the page shows zoomed out and tiny' };
  const added = { severe: true, text: '1 image(s) are broken (did not load): new.png' };
  const look = (design) => ({ url: 'x', issue: `design: ${design[0].text}`, design, errors: [], text: '', images: [] });
  const color = site('Make the Buy button green.', GREEN, WAS);
  const quiet = await setOlderApart(color, {}, look([viewport]));
  assert.equal(quiet.issue, null);
  assert.deepEqual(quiet.design, []);
  assert.match(olderNote(quiet), /before the request too: on a phone.*do not change it/s);
  const both = await setOlderApart(color, {}, look([viewport, added]));
  assert.equal(both.issue, `design: ${added.text}`, 'a new problem stays');
  const broken = await setOlderApart(color, {}, { ...look([viewport]), issue: 'page error on /: x is not defined' });
  assert.equal(broken.issue, 'page error on /: x is not defined');
  for (const goal of ['Make the page responsive for phones.', 'Redesign this page, make it look modern.']) {
    assert.equal((await setOlderApart(site(goal, GREEN, WAS), {}, look([viewport]))).issue, `design: ${viewport.text}`, goal);
  }
});

test('the site is shown as it was and the project itself is not touched', { skip, timeout: 60_000 }, async () => {
  const s = site('Make the Buy button green.', GREEN, WAS), dir = s.data.projectDir, read = () => fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('|'), was = read();
  await deadBefore(s, {}, DEAD);
  assert.equal(read(), was);
  const srv = await serveStatic(dir);
  try { assert.equal((await browser.act('oldpage-self', { action: 'open', url: srv.url })).issue, null); } finally { await browser.act('oldpage-self', { action: 'close' }); await srv.close(); }
});

test('the live preview asking for a page again after its server was stopped is no problem of the next page', { skip, timeout: 60_000 }, async () => {
  const serve = async () => { const s = http.createServer((_q, r) => r.writeHead(200, { 'content-type': 'text/html' }).end(PAGE)); await new Promise((ok) => s.listen(0, '127.0.0.1', () => ok(undefined))); return s; };
  const url = (s) => `http://127.0.0.1:${/** @type {any} */ (s.address()).port}/`, stop = (s) => { s.closeAllConnections(); return new Promise((ok) => s.close(ok)); };
  const old = await serve(), now = await serve(), preview = await serve(), id = 'oldpage-tab', oldUrl = url(old);
  try {
    await browser.act(id, { action: 'open', url: oldUrl });
    await stop(old);
    await browser.previewSync(id, url(preview), { reload: true });
    const page = await browser.act(id, { action: 'open', url: url(now) });
    assert.equal(page.issue, null, page.issue);
    const asked = await browser.act(id, { action: 'open', url: oldUrl }).catch((e) => ({ text: String(e.message) }));
    assert.match(String(asked.text), /ERR_CONNECTION|Could not open|refused/i, 'when the agent itself asks for it, it is said');
  } finally { await browser.act(id, { action: 'close' }); await stop(now); await stop(preview); }
});
