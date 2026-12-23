'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const visual = require('../src/main/visual');

test('a drawing that cannot work is refused with the reason, before anyone sees it', () => {
  const bad = [['', /empty/], ['just words', /no elements/], ['```html\n<b>x</b>\n```', /code fence/],
    ['<img src="https://example.com/a.png">', /no network/], ['<script src=//cdn.example.com/d3.js></script>', /no network/],
    ['<style>@import "https://fonts.example.com/x"</style><p>a</p>', /no network/], ['<p>a</p><script>const x = ;</script>', /does not run/], [`<p>${'x'.repeat(61_000)}</p>`, /limit is 60000/]];
  for (const [html, why] of bad) assert.match(String(visual.visualProblem(html)), why, html.slice(0, 40));
  for (const html of ['<svg viewBox="0 0 10 10" xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>', '<p>See https://example.com</p>', '<script type="module">await 1</script><p>a</p>', '<script type="application/json">{"a":1}</script><p>a</p>']) assert.equal(visual.visualProblem(html), null, html);
});

test('the box has no network, and a frame cannot go anywhere else', () => {
  const csp = visual.BOX_HEADERS['content-security-policy'];
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /sandbox allow-scripts$/);
  assert.doesNotMatch(csp, /https?:|allow-same-origin|connect-src|\*/);
  assert.equal(visual.frameMayOpen('drops-visual://box/'), true);
  for (const url of ['https://example.com/', 'file:///C:/Windows/win.ini', 'drops-visual://box/other', 'data:text/html,x']) assert.equal(visual.frameMayOpen(url), false, url);
});

test('the model hears how its drawing came out', async () => {
  const show = async (html, report) => {
    const events = [], meta = {};
    const session = { deps: {}, emit: (type, p) => { events.push(type); if (type === 'visual' && report) setImmediate(() => visual.reportVisual(p.id, report)); } };
    const r = await visual.showVisual(session, { u: { id: 'v1', input: { title: 'Flow', html } }, meta, ctx: {} });
    return { text: r.content, error: !!r.is_error, events, status: meta.status };
  };
  const good = await show('<p>a</p>', { seen: true, wide: 0 });
  assert.deepEqual([good.error, good.events, good.status], [false, ['visual'], 'done']);
  const crashed = await show('<p>a</p>', { error: 'x is not defined' });
  assert.match(crashed.text, /x is not defined/);
  assert.deepEqual([crashed.error, crashed.events, crashed.status], [true, ['visual', 'visual-gone'], 'error']);
  assert.match((await show('<p></p>', { seen: false })).text, /nothing in the drawing is visible/);
  assert.match((await show('<p>a</p>', { seen: true, wide: 90 })).text, /90px wider/);
  assert.deepEqual((await show('<p>a</p><script>const x = ;</script>')).events, ['visual-gone'], 'a broken one is never shown');
});

test('finished files are shown from the project only, never secrets, and a copy never replaces something', async () => {
  const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
  const { showFiles, saveCopies } = require('../src/main/show-files');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-t-files-')), root = path.join(dir, 'project'), out = path.join(dir, 'out');
  fs.mkdirSync(path.join(root, 'art'), { recursive: true }); fs.mkdirSync(out);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  for (const f of ['old.png', 'new.png']) fs.writeFileSync(path.join(root, 'art', f), png);
  fs.writeFileSync(path.join(root, 'car.glb'), 'model'); fs.writeFileSync(path.join(root, '.env'), 'KEY=1'); fs.writeFileSync(path.join(root, 'empty.txt'), ''); fs.writeFileSync(path.join(dir, 'outside.txt'), 'x');
  const show = async (input) => { const events = [], meta = {}; const r = await showFiles({ data: { projectDir: root }, emit: (type, p) => events.push({ type, ...p }) }, { u: { id: 'f1', input }, meta }); return { text: r.content, error: !!r.is_error, events, meta }; };
  try {
    const good = await show({ title: 'The car', compare: true, files: [{ path: 'art/old.png', caption: 'Before' }, { path: path.join(root, 'art', 'new.png') }] });
    assert.deepEqual([good.error, good.events[0].type, good.events[0].compare, good.events[0].files.map((f) => [f.path, f.image])], [false, 'files', true, [['art/old.png', true], ['art/new.png', true]]]);
    assert.deepEqual(good.meta.shown.files, good.events[0].files, 'kept for the next time the chat is opened');
    const mixed = await show({ compare: true, files: [{ path: 'car.glb' }, { path: '.env' }, { path: '../outside.txt' }, { path: 'none.png' }, { path: 'art' }, { path: 'empty.txt' }] });
    assert.deepEqual(mixed.events[0].files.map((f) => f.path), ['car.glb']);
    for (const why of [/\.env: it can hold secrets/, /outside\.txt: /, /none\.png: it does not exist/, /art: it is a folder/, /empty\.txt: it is empty/, /Not side by side/]) assert.match(mixed.text, why);
    const none = await show({ files: [{ path: '.env' }] });
    assert.deepEqual([none.error, none.events.length], [true, 0]);
    const ui = (answer) => ({ dialog: { showSaveDialog: async () => answer, showOpenDialog: async () => answer }, win: null, downloads: out });
    assert.equal((await saveCopies(root, ['art/new.png', 'car.glb'], ui({ filePaths: [out] }))).saved.length, 2);
    fs.writeFileSync(path.join(out, 'car.glb'), 'mine');
    const again = await saveCopies(root, ['art/new.png', 'car.glb'], ui({ filePaths: [out] }));
    assert.deepEqual(again.saved.map((f) => path.basename(f)), ['new (2).png', 'car (2).glb']);
    assert.equal(fs.readFileSync(path.join(out, 'car.glb'), 'utf8'), 'mine');
    assert.deepEqual(await saveCopies(root, ['car.glb'], ui({ canceled: true })), { canceled: true });
    assert.deepEqual((await saveCopies(root, ['car.glb'], ui({ filePath: path.join(root, 'car.glb') }))).saved.length, 1, 'onto itself: nothing breaks');
    assert.equal(fs.readFileSync(path.join(root, 'car.glb'), 'utf8'), 'model');
    for (const bad of ['.env', '../outside.txt']) assert.ok((await saveCopies(root, [bad], ui({ filePath: path.join(out, 'x') }))).error, bad);
    assert.equal(fs.existsSync(path.join(out, 'x')), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
