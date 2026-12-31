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

test('looks to choose from must be drawn: names with a sentence are sent back, twice at most', async () => {
  const words = (style = '') => ['Quantum Vortex Orbits', 'Constellation Web', 'Fluid Chroma Nebula'].map((n, i) => `<button class="pick"${style} data-choose="Option ${i + 1}: ${n}"><b>${i + 1}. ${n}</b><p class="muted">Swirling orbits and neon.</p></button>`).join('');
  for (const html of [words(), words(' style="background:#000"'), `<div class="card" style="background:#000"><h3>Options</h3>${words()}</div>`, `<svg viewBox="0 0 9 9"><circle r="4"/></svg>${words()}`]) assert.match(String(visual.undrawnChoice(html)), /3 options/, html.slice(0, 60));
  const option = (n, inside, attrs = '') => `<button class="pick" ${attrs} data-choose="Option ${n}">${inside}</button>`;
  for (const html of [
    option(1, '<svg viewBox="0 0 9 9"></svg>A') + option(2, '<svg viewBox="0 0 9 9"></svg>B'), option(1, '<canvas></canvas>A') + option(2, '<canvas></canvas>B'),
    option(1, 'A') + option(2, 'B') + '<script>document.querySelectorAll(".pick").forEach((b) => b.prepend(document.createElement("canvas")))</script>',
    option(1, '<div class="dot"></div>A') + option(2, '<div class="ring"></div>B'), option(1, 'Save', 'style="border-radius:0"') + option(2, 'Save', 'style="border-radius:20px"'),
    option(1, 'only one'), words().replace(/ data-choose="[^"]*"/g, ''),
  ]) assert.equal(visual.undrawnChoice(html), null, html.slice(0, 80));
  const session = { deps: {}, data: { turns: [{}] }, emit: (type, p) => { if (type === 'visual') setImmediate(() => visual.reportVisual(p.id, { seen: true, wide: 0 })); } };
  const send = async (html) => visual.showVisual(session, { u: { id: 'v2', input: { title: 'Looks', html } }, meta: {}, ctx: {} });
  for (const time of [1, 2]) { const r = await send(words()); assert.equal(r.is_error, true, `time ${time}`); assert.match(r.content, /<canvas/, 'it shows how'); }
  const third = await send(words());
  assert.equal(third.is_error, undefined, 'a model that cannot draw does not go round in circles');
  assert.match(third.content, /only words/);
  session.data.turns.push({});
  assert.equal((await send(words())).is_error, true, 'the next request starts afresh');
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

test('a picture made in this run is seen by somebody who did not make it before the user gets it', async () => {
  const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
  const { showFiles } = require('../src/main/show-files');
  const eyes = require('../src/main/fresh-eyes');
  assert.equal(eyes.readJudgement('An apple.\nDELIVER'), '');
  assert.equal(eyes.readJudgement('**FIX**'), null, 'a verdict without a reason is none');
  for (const none of ['', 'It looks fine to me.', undefined]) assert.equal(eyes.readJudgement(none), null);
  assert.equal(eyes.readJudgement('A heart.\n1. Stem: floats.\n**FIX**'), 'A heart.\n- Stem: floats.');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-t-eyes-'));
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const save = (f, at) => { fs.writeFileSync(path.join(root, f), png); fs.utimesSync(path.join(root, f), new Date(at), new Date(at)); };
  const now = Date.now(), asked = [], events = [];
  let reply = 'A red heart.\n- Stem: floats above the fruit.\nFIX', settings = {};
  const session = { data: { projectDir: root, model: 'cp_x:some-30b', lastUserGoal: { text: 'draw an apple' } }, settings: () => settings, deps: {}, emit: (type) => events.push(type),
    requestModel: async (_what, o) => { asked.push(o); if (reply instanceof Error) throw reply; return { content: [{ type: 'text', text: reply }], usage: {} }; } };
  const show = (run, files, more = {}) => showFiles(session, { u: { id: 'f', input: { files: files.map((p) => ({ path: p })), ...more } }, meta: {}, run, opts: { model: 'cp_x:some-30b' }, ctx: {} });
  const count = () => { const n = events.filter((e) => e === 'files').length; events.length = 0; return n; };
  try {
    save('apple.png', now); save('photo.png', now - 60_000);
    let run = { startedAt: now - 1000 };
    const first = await show(run, ['apple.png']);
    assert.match(first.content, /Not shown to the user yet[\s\S]*floats above the fruit/);
    assert.deepEqual([first.is_error, count(), asked.length], [true, 0, 1]);
    assert.match(asked[0].messages[0].content[1].text, /draw an apple/);
    assert.equal(asked[0].messages.length, 1, 'no history: it is judged as somebody else\'s work');
    assert.ok(!(await show(run, ['apple.png'])).is_error, 'the same picture is not held back twice');
    assert.deepEqual([count(), asked.length], [1, 1]);
    for (let i = 1; i < 6; i++) { save('apple.png', now + i * 1000); await show(run, ['apple.png']); }
    assert.deepEqual([asked.length, count()], [eyes.MAX_LOOKS, 3], 'never for ever: after three looks the user gets it');
    asked.length = 0; run = { startedAt: now - 1000 };
    assert.ok(!(await show(run, ['photo.png'])).is_error);
    assert.equal(asked.length, 0, 'the user\'s own picture is not judged');
    save('new.png', now); await show(run, ['photo.png', 'new.png'], { compare: true });
    assert.equal(asked.length, 1); count();
    for (const other of ['An apple.\nDELIVER', '', new Error('offline')]) { reply = other; assert.ok(!(await show({ startedAt: now - 1000 }, ['new.png'])).is_error); assert.equal(count(), 1); }
    asked.length = 0; settings = { designReview: false }; await show({ startedAt: now - 1000 }, ['new.png']);
    assert.equal(asked.length, 0, 'it can be switched off');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
