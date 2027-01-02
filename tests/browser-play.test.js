const test = require('node:test');
const { after } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const browser = require('../src/main/browser');
const { parseStep } = require('../src/main/browser-play');

after(() => browser.closeAll());

const GAME = `<!doctype html><title>Game</title><body style="margin:0"><button id="go">Start</button><p id="score">0</p>
<input aria-label="Name" id="n"><input type="password" value="hunter2-secret" aria-label="Pass">
<canvas id="c" width="300" height="100" style="position:absolute;left:0;top:200px"></canvas>
<script>let player = { x: 10, stuck: 5 }, running = false, hits = 0; const keys = {};
onkeydown = (e) => { keys[e.code] = true; }; onkeyup = (e) => { keys[e.code] = false; };
go.onclick = () => { running = true; }; c.onclick = () => { score.textContent = ++hits; };
(function f() { if (running && keys.ArrowRight) player.x += 2; requestAnimationFrame(f); })();</script>
<script type="module">let hidden = 1;</script>`;

test('asking whether the browser is there does not load it: the first message does not wait for that', () => {
  const code = `const b = require('./src/main/browser'); const there = b.available(); console.log(there, Object.keys(require.cache).some((f) => f.includes('playwright-core')));`;
  const out = require('node:child_process').execFileSync(process.execPath, ['-e', code], { cwd: require('node:path').join(__dirname, '..'), encoding: 'utf8' });
  assert.equal(out.trim(), `${browser.available()} false`);
});

test('play: a step in words is one action, and a wrong one says how steps are written', () => {
  assert.deepEqual(parseStep('hold ArrowRight 0.5'), { text: 'hold ArrowRight 0.5', kind: 'hold', key: 'ArrowRight', ms: 500 });
  assert.equal(parseStep('fill #name = Ana = B').value, 'Ana = B');
  assert.equal(parseStep('click 120, 80').kind, 'point');
  assert.equal(parseStep('click Save, then close').target, 'Save, then close');
  assert.equal(parseStep('wait 30').ms, 15000, 'no step waits for ever');
  assert.equal(parseStep('wait 500').ms, 500, 'milliseconds were meant');
  assert.equal(parseStep('wait 300ms').ms, 300);
  // What Muse wrote in 8 of 10 runs, and got an error for.
  assert.deepEqual(parseStep('run game.lives = 1'), { text: 'run game.lives = 1', kind: 'run', code: 'game.lives = 1' });
  for (const js of ["localStorage.setItem('cart', '[]'); location.reload();", 'game.player.x=240; game.player.y=120', "addCard('todo', 'Paint')", 'game.coins[0].taken = true']) assert.equal(parseStep(js).code, js);
  assert.equal(parseStep('wait:0.2').ms, 200);
  assert.deepEqual(['fill #code BAD', "fill:#code ' ten '", 'fill #name = Ana'].map((s) => parseStep(s).value), ['BAD', ' ten ', 'Ana']);
  // Written by a small model on 27 December 2026; the whole path was refused for it.
  assert.deepEqual(['fill:বিবরণ=বেতন', 'fill Full name=Ana Lee'].map((s) => [parseStep(s).target, parseStep(s).value]), [['বিবরণ', 'বেতন'], ['Full name', 'Ana Lee']]);
  assert.equal(parseStep('read').code, 'document.body.innerText');
  assert.throws(() => parseStep('fill Name Ana'), /is not a step/, 'where a label ends is not known');
  assert.deepEqual(['read:window.game', 'game.platform.x', 'return typeof addCard', 'read #count'].map((s) => [parseStep(s).kind, parseStep(s).code]),
    [['read', 'window.game'], ['read', 'game.platform.x'], ['read', 'typeof addCard'], ['read', "document.querySelector('#count').textContent"]]);
  for (const bad of ['', 'jump', 'hold ArrowUp', 'wait soon', 'reload now', null]) assert.throws(() => parseStep(bad), /is not a step\. Steps:/, String(bad));
});

test('play: the name of a key alone is that key pressed', () => {
  assert.deepEqual(['W', 'w', 'Space', 'ArrowUp', 'Escape', 'F5', 'Shift+W'].map((k) => [parseStep(k).kind, parseStep(k).key]), ['W', 'w', 'Space', 'ArrowUp', 'Escape', 'F5', 'Shift+W'].map((k) => ['press', k]));
  assert.deepEqual([parseStep('W 2').kind, parseStep('W 2').key, parseStep('W 2').ms], ['hold', 'W', 2000]);
  for (const bad of ['jump', 'Save', 'go']) assert.throws(() => parseStep(bad), /is not a step/);
});

test('play: what a run step gives back is told', async () => {
  const page = { waitForLoadState: async () => {}, evaluate: async (fn, arg) => { const document = { querySelectorAll: () => [] }; global.document = /** @type {any} */ (document); global.Element = /** @type {any} */ (class {}); try { return await fn(arg); } finally { delete global.document; delete global.Element; } } };
  const r = await require('../src/main/browser-play').play(page, { steps: ['run JSON.stringify({ cars: 3 + 4 })', 'run void 0', 'run [1, 2]'], locate: null, signal: undefined });
  assert.equal(r.failed, null); assert.match(r.text, /run JSON\.stringify.*gave: \{"cars":7\}/); assert.match(r.text, /run \[1, 2\].*gave: \[1,2\]/); assert.doesNotMatch(r.text, /void 0.*gave/);
});

test('play: reading and waiting do not count as having used the app', () => {
  const { acts } = require('../src/main/browser-play');
  for (const steps of [undefined, [], ['read #total'], ['wait 1', 'player.x'], ['reload'], ['open /two'], ['nonsense here']]) assert.equal(acts(steps), false, String(steps));
  for (const steps of [['read #total', 'click Save'], 'press Enter', ['fill #name = Ana'], ['reload', 'press a']]) assert.equal(acts(steps), true, String(steps));
});

test('play: does a whole path and shows in numbers what moved, what stopped and what never changed', { timeout: 90_000 }, async (t) => {
  if (!browser.available()) return t.skip('playwright-core not installed');
  const web = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(GAME); });
  await new Promise((r) => web.listen(0, '127.0.0.1', r));
  const k = `play-${process.pid}`;
  try {
    try { await browser.act(k, { action: 'open', url: `http://127.0.0.1:${web.address().port}/` }); }
    catch (e) { if (/No browser could be started/.test(e.message)) return t.skip(e.message); throw e; }
    const x = (text, step) => Number(text.split('\n').findLast((l) => l.startsWith(`${step} | `)).split(' | ')[2]);
    const r = await browser.act(k, { action: 'play', steps: ['hold ArrowRight 0.3', 'click Start', 'hold ArrowRight 0.6', 'wait 0.4', 'click 50,250', 'fill Name = Ana'],
      read: ['player.x', 'player.stuck', "document.querySelector('#score').textContent", 'n.value', 'hidden', "document.querySelector('[type=password]').value"] });
    assert.match(r.text, /Played 6 of 6 steps/);
    assert.equal(x(r.text, 'click Start'), 10, 'nothing moves before the start');
    assert.ok(x(r.text, 'hold ArrowRight 0.6') > 20, r.text);
    assert.equal(x(r.text, 'wait 0.4'), x(r.text, 'fill Name = Ana'), 'it stops when the key is let go');
    assert.match(r.text, /^player\.stuck: stayed 5 the whole time$/m);
    assert.match(r.text, /#score'\)\.textContent: from 0 to 1/);
    assert.match(r.text, /^n\.value: from .*to Ana$/m);
    assert.match(r.text, /"hidden" could not be read .*not reachable from the page/);
    assert.ok(!r.text.includes('hunter2'), 'a password is never shown');
    const again = await browser.act(k, { action: 'play', steps: ['reload', 'click Nowhere at all', 'press a'], read: ['player.x'] });
    assert.match(again.text, /Played 1 of 3 steps/);
    assert.match(again.text, /"click Nowhere at all" could not be done/);
    assert.match(again.issue, /could not be done/);
    assert.equal(x(again.text, 'reload'), 10, 'the same list starts from a clean page');
    const base = `http://127.0.0.1:${web.address().port}`;
    const other = await browser.act(k, { action: 'play', steps: ['open /two', `open http://localhost:${web.address().port}/three`], read: ['location.pathname'] });
    assert.match(other.text, /Played 2 of 2 steps[\s\S]*\/two[\s\S]*\/three/);
    for (const url of ['https://example.com/', 'http://127.0.0.1:1/']) assert.match((await browser.act(k, { action: 'play', steps: [`open ${url}`] })).text, /opens only pages of the same app/, url);
    await browser.act(k, { action: 'open', url: `${base}/` });
    // No steps: the values are read once and nothing is called played. Three such calls used to end the whole task.
    const only = await browser.act(k, { action: 'play', read: ['player.stuck', '#score'] });
    assert.match(only.text, /Nothing was played: there was no step/);
    assert.match(only.text, /^\(start\) \| [\d.]+ \| 5 \| \d+$/m);
    assert.match((await browser.act(k, { action: 'play', steps: [] })).text, /Nothing was played[\s\S]*Steps: "click <target>"/);
    const set = await browser.act(k, { action: 'play', steps: ['player.x = 77; localStorage.setItem("a", "1")', 'click Start', 'hold ArrowRight 0.3', 'run location.reload()', 'run nope()', 'press a'], read: ['player.x', "localStorage.getItem('a') === '1'"] });
    assert.ok(x(set.text, 'hold ArrowRight 0.3') > 77, 'a state is set once and the app goes on from it: ' + set.text);
    assert.equal(x(set.text, 'run location.reload()'), 10);
    assert.match(set.text, /Played 4 of 6 steps/);
    assert.match(set.issue, /"run nope\(\)" could not be done: .*nope is not defined/);
    const asStep = await browser.act(k, { action: 'play', steps: ['click Start', 'read #score', 'wait 0.1'], read: ['player.x'] });
    assert.match(asStep.text, /Played 2 of 2 steps/);
    assert.match(asStep.text, /#score'\)\.textContent: stayed 0 the whole time/);
    for (const w of ['player.x = 5', '(player.x=5, player.x)', "localStorage.setItem('a', '2')"]) await assert.rejects(browser.act(k, { action: 'play', steps: ['wait 0.1'], read: [w] }), /changes the page, and read is done many times/, w);
    // One click at a time: the second one says how the rest goes in one call, once for each opened page.
    const one = [];
    for (const input of [{ action: 'open', url: `http://127.0.0.1:${web.address().port}/` }, { action: 'click', target: 'Start' }, { action: 'fill', target: 'Name', value: 'Ana' }, { action: 'click', target: 'Start' }]) one.push(/in ONE call: action "play"/.test((await browser.act(k, input)).text));
    assert.deepEqual(one, [false, false, true, false]);
    const form = await browser.act(k, { action: 'play', steps: ["run document.body.insertAdjacentHTML('afterbegin', '<select id=size aria-label=Size><option>Small<option>Large</select><label><input type=checkbox id=gift>Gift</label>')", 'select Size = Large', 'check Gift', 'read size.value', 'read gift.checked'] });
    assert.match(form.text, /size\.value: from .*to Large/);
    assert.match(form.text, /gift\.checked: from .*to true/);
    const stop = new AbortController(); setTimeout(() => stop.abort(), 200);
    await assert.rejects(browser.act(k, { action: 'play', steps: ['wait 10'] }, { signal: stop.signal }), 'Stop ends it');
  } finally { await browser.closeKey(k); web.close(); }
});

test('play: never runs on a page that is not on this computer', { timeout: 60_000 }, async (t) => {
  if (!browser.available()) return t.skip('playwright-core not installed');
  const k = `play-out-${process.pid}`;
  try { await assert.rejects(browser.act(k, { action: 'play', steps: ['wait 0.1'], read: ['document.cookie'] }), /only on the app you are building|No browser could be started/); }
  finally { await browser.closeKey(k); }
});

test('the page of the app being built: a value that never became text is a problem, a page about code is not', { timeout: 60_000 }, async (t) => {
  if (!browser.available()) return t.skip('playwright-core not installed');
  const pages = { '/bad': '<ul><li>Tea <button>-</button> [object HTMLSpanElement] <button>+</button></li></ul><p>Total NaN €</p>', '/good': '<p>Tea 2</p><code>x === undefined</code><p hidden>NaN</p><p>In the lesson of today we explain what the word undefined means in JavaScript.</p>' };
  const web = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); r.end(`<!doctype html><title>Shop</title>${pages[q.url] || ''}`); });
  await new Promise((r) => web.listen(0, '127.0.0.1', r));
  const k = `broken-${process.pid}`, at = `http://127.0.0.1:${web.address().port}`;
  try {
    let bad;
    try { bad = await browser.act(k, { action: 'open', url: `${at}/bad` }); }
    catch (e) { if (/No browser could be started/.test(e.message)) return t.skip(e.message); throw e; }
    assert.match(bad.issue, /Broken text: the page shows "\[object HTMLSpanElement\]" in "Tea/);
    assert.match(bad.text, /"NaN" in "Total NaN €"/);
    assert.match(bad.text, /no <meta name="viewport">/);
    const good = await browser.act(k, { action: 'open', url: `${at}/good` });
    assert.equal(good.issue, null);
    assert.ok(!/Broken text|viewport/.test(good.text), `told once: ${good.text}`);
  } finally { await browser.closeKey(k); web.close(); }
});
