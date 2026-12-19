// Pictures of page changes: what the user sees does not depend on the model remembering to take screenshots.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { picturesFor, declinesPictures, pageToShow } = require('../src/main/page-pictures');

/** A browser whose "picture" of a page is the page's own text. */
function textBrowser(opened = []) {
  const pages = new Map();
  return { available: () => true, opened, act: async (key, input) => {
    if (input.action === 'open') { opened.push(input.url); const r = await fetch(input.url); pages.set(key, `${r.status} ${await r.text()} ${await fetch(new URL('/style.css', input.url)).then((x) => x.text())}`); return { text: '' }; }
    if (input.action === 'screenshot') return { text: '', images: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: pages.get(key) } }] };
    return {};
  } };
}
function site(t, files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-pictures-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [f, text] of Object.entries({ 'index.html': 'home', 'style.css': 'blue', ...files })) fs.writeFileSync(path.join(dir, f), text);
  const session = { data: { projectDir: dir, messages: [], toolMeta: {} }, isStaticSite: () => true };
  const turn = (edited, originals, more = {}) => ({ s: {}, text: 'make it nicer', run: { editedFiles: new Set(edited), ...more.run },
    turn: { files: Object.fromEntries(Object.entries(originals).map(([f, v]) => [path.join(dir, f), v])) }, ...more.t });
  return { dir, session, turn };
}
const show = (list) => list.map((p) => [p.label, p.source.data]);
const run = (session, t, browser = textBrowser()) => picturesFor(session, t, { browser, settleMs: 0 });

test('a changed page is shown before and after, from the originals the turn saved', async (t) => {
  const { session, turn } = site(t, { 'style.css': 'red' });
  const pictures = await run(session, turn(['style.css'], { 'style.css': 'blue' }));
  assert.deepEqual(show(pictures), [['Before — Home', '200 home blue'], ['After — Home', '200 home red']]);
  assert.equal(pictures[0].comparisonId, pictures[1].comparisonId);
});

test('a new page has no before; a page other than the home page is shown when only that one changed', async (t) => {
  const { session, turn } = site(t, { 'about.html': 'about us' });
  assert.deepEqual(show(await run(session, turn(['about.html'], { 'about.html': null }))), [['about', '200 about us blue']]);
  assert.equal(pageToShow(['style.css']), 'index.html');
  assert.equal(pageToShow(['about.html', 'index.html']), 'index.html');
});

test('nothing is shown when it would not help: same look, no page edited, turned off, or not wanted', async (t) => {
  const { session, turn } = site(t);
  const changed = { 'style.css': 'red' };
  assert.deepEqual(await run(session, turn(['style.css'], { 'style.css': 'blue' })), [], 'the page looks the same');
  const browser = textBrowser();
  assert.deepEqual(await run(session, turn(['server.py'], {}), browser), []);
  assert.deepEqual(await run(session, turn(['style.css'], changed, { t: { s: { pagePictures: false } } }), browser), []);
  assert.deepEqual(await run(session, turn(['style.css'], changed, { t: { text: 'button ta lal koro, screenshot lagbe na' } }), browser), []);
  assert.deepEqual(browser.opened, [], 'and no page is opened for it');
});

test('a page that still has a problem is shown too: the user should see it', async (t) => {
  const { session, turn } = site(t, { 'style.css': 'red' });
  assert.equal((await run(session, turn(['style.css'], { 'style.css': 'blue' }, { run: { uiIssue: 'blank page' } }))).length, 2);
});

test("the model's own captures win; only an After it forgot is added", async (t) => {
  const { session, turn } = site(t, { 'style.css': 'red' });
  const own = (...labels) => ({ run: { screenshotLabels: labels.map((label) => ({ label, comparisonId: 'x' })) } });
  const changed = [['style.css'], { 'style.css': 'blue' }];
  assert.deepEqual(await run(session, turn(...changed, own('Before — Shop', 'After — Shop'))), []);
  assert.deepEqual(await run(session, turn(...changed, own('Home page'))), []);
  assert.deepEqual(show(await run(session, turn(...changed, own('Before — Shop')))), [['After — Shop', '200 home red']]);
});

test('an app with its own dev server: the last check is the result, and the turn before gives the before', async (t) => {
  const { session } = site(t);
  session.isStaticSite = () => false;
  const image = (data) => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data } });
  const turnOf = (look, turn) => ({ s: {}, text: 'x', turn, run: { editedFiles: new Set(['src/App.jsx']), pageLook: image(look) } });
  const first = { snap: 'a', endSnap: 'b' };
  assert.deepEqual(show(await run(session, turnOf('one', first))), [['Home', 'one']]);
  assert.deepEqual(show(await run(session, turnOf('two', { snap: 'b', endSnap: 'c' }))), [['Before — Home', 'one'], ['After — Home', 'two']]);
  assert.deepEqual(show(await run(session, turnOf('three', { snap: 'edited by the user' }))), [['Home', 'three']], 'the user changed the files in between');
});

test('asking for no pictures is understood in English and Banglish, and ordinary requests are not mistaken for it', () => {
  for (const s of ["don't show me screenshots", 'no screenshots please', 'without screenshots', 'chobi lagbe na', 'screenshot dio na', 'স্ক্রিনশট লাগবে না']) assert.equal(declinesPictures(s), true, s);
  for (const s of ['add a picture gallery', 'the images do not load, fix it', 'remove the photo from the header', 'never store the password', 'ekta chobi add koro', 'make a page with no images']) assert.equal(declinesPictures(s), false, s);
});

test('end to end: a model that never thinks of pictures still gets its change shown, and it survives a reload', { timeout: 90000 }, async (t) => {
  const browser = require('../src/main/browser');
  if (!browser.available()) { t.skip('no browser on this machine'); return; }
  const providers = require('../src/main/providers');
  const { AgentSession } = require('../src/main/agent');
  const store = require('../src/main/store');
  const { dir } = site(t, { 'index.html': '<!doctype html><title>Shop</title><link rel="stylesheet" href="style.css"><h1>Fresh fruit</h1><p>Open every day from nine to six.</p><button>Buy now</button>', 'style.css': 'body{font:18px sans-serif;margin:60px;background:#fff;color:#222}button{padding:12px 24px;background:#ddd;border:0}' });
  const steps = [{ name: 'read_file', input: { path: 'style.css' } }, { name: 'edit_file', input: { path: 'style.css', old_string: 'background:#ddd', new_string: 'color:#fff;background:#0a7d3c;border-radius:10px' } }];
  const orig = providers.callModel;
  let i = 0;
  providers.callModel = async () => {
    const s = steps[i++];
    return { content: s ? [{ type: 'tool_use', id: `t${i}`, ...s }] : [{ type: 'text', text: 'The Buy button is green now.' }], model: 'fake', stop_reason: s ? 'tool_use' : 'end_turn', usage: {} };
  };
  const events = [];
  const data = { id: 'pictures-e2e', title: 'New session', projectDir: dir, messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {}, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0 } };
  const agent = new AgentSession(data, { send: (_id, type, p) => events.push({ type, ...p }), save: () => {}, getSettings: () => ({ completionAudit: false, crossModelGate: false, designReview: false, evidenceCheck: false }), getApiKey: () => 'x', getGeminiKey: () => null });
  t.after(() => { providers.callModel = orig; agent.dispose(); });
  await agent.send('make the Buy button green', { model: 'ollama:gemma4:4b', effort: 'low', mode: 'yolo' });
  const shown = events.find((e) => e.type === 'page-pictures')?.pictures;
  assert.deepEqual(shown?.map((p) => p.label), ['Before — Home', 'After — Home'], JSON.stringify(events.filter((e) => /error|notice/.test(e.type)).map((e) => e.message)));
  if (process.env.DROPS_PICTURE_DIR) for (const p of shown) fs.writeFileSync(path.join(process.env.DROPS_PICTURE_DIR, `${p.label.split(' ')[0]}.png`), Buffer.from(p.source.data, 'base64'));
  store.saveSession(data);
  await store.flushSessionWrites?.();
  const again = store.loadSession('pictures-e2e');
  assert.deepEqual(again.toolMeta.t2.pictures.map((p) => p.source.data.length), shown.map((p) => p.source.data.length));
});
