// The browser tool drives a real headless browser: open, fill, click, read, screenshot, and it reports
// console errors, failed requests and sideways scrolling. Skips when no browser can be started.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const browser = require('../src/main/browser');

const LOGIN = `<!doctype html><html lang="en"><head><title>Shop login</title></head><body>
<h1>Log in</h1>
<form id="f"><label for="email">Email</label><input id="email" data-testid="login-email">
<label for="pw">Password</label><input id="pw" type="password">
<button data-testid="login-submit">Log in</button></form>
<p role="alert" id="err" hidden></p>
<script>
document.getElementById('f').onsubmit = (e) => { e.preventDefault();
  if (document.getElementById('pw').value === 'secret1') location.href = '/dashboard';
  else { const p = document.getElementById('err'); p.hidden = false; p.textContent = 'Wrong password'; } };
</script></body></html>`;
const DASH = `<!doctype html><html><head><title>Dashboard</title></head><body><h1>Welcome back</h1>
<a href="/missing">Reports</a><div style="width:900px">wide table</div>
<script>console.error('chart failed to load'); fetch('/api/broken');</script></body></html>`;

let srv, base;
const key = 'test-' + process.pid;

async function start() {
  srv = http.createServer((req, res) => {
    if (req.url === '/' || req.url === '/login') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(LOGIN); }
    if (req.url === '/dashboard') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(DASH); }
    res.writeHead(500, { 'content-type': 'text/plain' }); res.end('boom');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
}

test('browser: watch shows how something moves, only the part that moves, and says when nothing does', { timeout: 60_000 }, async (t) => {
  if (!browser.available()) return t.skip('playwright-core not installed');
  const page = `<!doctype html><title>Move</title><body style="margin:0"><h1>Still</h1><div id="dot" style="position:absolute;left:600px;top:400px;width:20px;height:20px;background:red"></div>
    <script>const t0 = performance.now(); (function f(t) { dot.style.left = 600 + ((t - t0) / 1000 * 100) % 200 + 'px'; requestAnimationFrame(f); })(t0);</script>`;
  const orbit = `<!doctype html><title>Round</title><body style="margin:0"><canvas id="c" width="300" height="300"></canvas><script>const g = c.getContext('2d');
    (function f(t) { g.clearRect(0, 0, 300, 300); for (const k of [0, Math.PI]) { const a = t / 1000 * 4 + k; g.beginPath(); g.arc(150 + 90 * Math.cos(a), 150 + 70 * Math.sin(a), 12 + 6 * Math.sin(a), 0, 7); g.fill(); } requestAnimationFrame(f); })(0);</script>`;
  const web = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(req.url === '/orbit' ? orbit : page); });
  await new Promise((r) => web.listen(0, '127.0.0.1', r));
  const k = `watch-${process.pid}`;
  try {
    try { await browser.act(k, { action: 'open', url: `http://127.0.0.1:${web.address().port}/` }); }
    catch (e) { if (/No browser could be started/.test(e.message)) return t.skip(e.message); throw e; }
    const moving = await browser.act(k, { action: 'watch', seconds: 1 });
    const [, w, h, x, y] = moving.text.match(/part of the page that moves \((\d+)x(\d+) pixels at (\d+),(\d+)\)/).map(Number);
    assert.ok(x > 500 && x + w <= 860 && w >= 120 && y > 300 && y <= 400 && y + h >= 420 && y + h < 520, `only the moving part: ${w}x${h} at ${x},${y}`);
    const png = Buffer.from(moving.images[0].source.data, 'base64');
    assert.ok(png.readUInt32BE(16) > 1000, 'four pictures side by side');
    if (process.env.DROPS_PICTURE_DIR) require('node:fs').writeFileSync(require('node:path').join(process.env.DROPS_PICTURE_DIR, 'watch.png'), png);
    assert.match((await browser.act(k, { action: 'watch', target: 'Still', seconds: 0.5 })).text, /Nothing moved in "Still"/);
    // A film is a real one, of the page or of one element, and it is longer than one picture.
    const { film } = await browser.act(k, { action: 'video', target: '#dot', seconds: 1 });
    assert.ok(['.mp4', '.webm'].includes(film.ext) && film.data.length > 500 && film.pictures > 3 && film.width >= 160 && film.width === film.height, JSON.stringify({ ...film, data: film.data.length }));
    // Two equal shapes that circle each other are told apart, and the way they go is said in words: a small model cannot see it.
    await browser.act(k, { action: 'open', url: `http://127.0.0.1:${web.address().port}/orbit` });
    const round = (await browser.act(k, { action: 'watch', seconds: 1.5 })).text;
    assert.equal((round.match(/^[AB]: .*goes round, clockwise, size changes between \d+ and \d+/gm) || []).length, 2, round.slice(-900));
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 200);
    await assert.rejects(browser.act(k, { action: 'watch', seconds: 10 }, { signal: stop.signal }), 'Stop ends it');
  } finally { await browser.closeKey(k); web.close(); }
});

test('a question about how a page moves points the model at watch', () => {
  const { asksAboutMotion } = require('../src/main/agent-turn');
  for (const text of ['http://localhost:3000/ er animation ta kivabe nore', 'how does the logo on https://example.com move?', 'https://example.com এর অ্যানিমেশন দেখো']) assert.ok(asksAboutMotion(text), text);
  for (const text of ['add an animation to the button', 'read https://example.com/docs and summarise it']) assert.ok(!asksAboutMotion(text), text);
});

after(async () => { await browser.closeAll(); srv?.close(); });

test('browser: a user journey with errors, layout and a screenshot', { timeout: 120_000 }, async (t) => {
  if (!browser.available()) return t.skip('playwright-core not installed');
  await start();
  let r;
  try { r = await browser.act(key, { action: 'open', url: base + '/login' }); }
  catch (e) { if (/No browser could be started/.test(e.message)) return t.skip(e.message); throw e; }
  assert.match(r.text, /Title: Shop login/);
  assert.match(r.text, /testid=login-email/);
  assert.match(r.text, /label="Password"/);

  // Wrong password: the on-screen message is reported.
  await browser.act(key, { action: 'fill', target: 'testid=login-email', value: 'a@b.co' });
  await browser.act(key, { action: 'fill', target: 'Password', value: 'nope' });
  r = await browser.act(key, { action: 'click', target: 'Log in' });
  assert.match(r.text, /Messages shown: Wrong password/);

  // Right password: the page changes, and its console error, failed request and overflow are caught.
  await browser.act(key, { action: 'fill', target: 'Password', value: 'secret1' });
  r = await browser.act(key, { action: 'press', target: 'Password', key: 'Enter' });
  assert.match(r.text, /URL: .*\/dashboard/);
  assert.match(r.text, /Welcome back/);
  assert.match(r.text, /console error: chart failed to load/);
  assert.match(r.text, /HTTP 500 GET .*\/api\/broken/);

  r = await browser.act(key, { action: 'read', width: 375 });
  assert.match(r.text, /scrolls sideways/);

  r = await browser.act(key, { action: 'click', target: 'Reports' });
  assert.match(r.text, /HTTP 500/);

  const shot = await browser.act(key, { action: 'screenshot' });
  assert.equal(shot.images[0].source.media_type, 'image/png');
  assert.ok(shot.images[0].source.data.length > 1000);

  await assert.rejects(browser.act(key, { action: 'open', url: 'file:///etc/passwd' }), /http/);
  await assert.rejects(browser.act(key, { action: 'fly' }), /Unknown browser action/);
});

test('browser: a 3D page is drawn, on Windows by the graphics card and not by the CPU', { timeout: 120_000 }, async (t) => {
  assert.deepEqual(browser.graphicsArgs('win32'), ['--use-angle=d3d11', '--enable-gpu']);
  assert.deepEqual(browser.graphicsArgs('linux'), [], 'unchanged where it was not measured');
  if (!browser.available()) return t.skip('playwright-core not installed');
  const page = `<!doctype html><title>3D</title><canvas id="c" width="400" height="300"></canvas><p id="out"></p><script>
    const g = document.getElementById('c').getContext('webgl', { preserveDrawingBuffer: true });
    g.clearColor(1, 0, 0, 1); g.clear(g.COLOR_BUFFER_BIT);
    const px = new Uint8Array(4); g.readPixels(10, 10, 1, 1, g.RGBA, g.UNSIGNED_BYTE, px);
    const info = g.getExtension('WEBGL_debug_renderer_info');
    document.getElementById('out').textContent = 'pixel ' + px.join(',') + ' by ' + (info ? g.getParameter(info.UNMASKED_RENDERER_WEBGL) : 'unknown');</script>`;
  const gl = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(page); });
  await new Promise((r) => gl.listen(0, '127.0.0.1', r));
  const glKey = key + '-gl';
  try {
    let r;
    try { r = await browser.act(glKey, { action: 'open', url: `http://127.0.0.1:${gl.address().port}/` }); }
    catch (e) { if (/No browser could be started/.test(e.message)) return t.skip(e.message); throw e; }
    const line = r.text.match(/pixel .*/)?.[0] || '';
    assert.match(line, /^pixel 255,0,0,255 by /);
    t.diagnostic(line); // a PC without a graphics card, such as a CI machine, may still say SwiftShader
    const shot = await browser.frame(glKey);
    assert.ok(shot.data.length > 1000);
    if (process.env.DROPS_SHOT) require('node:fs').writeFileSync(process.env.DROPS_SHOT, Buffer.from(shot.data, 'base64'));
  } finally { await browser.closeKey(glKey); gl.close(); }
});

test('browser: where the graphics options leave no WebGL, it starts without them', { timeout: 120_000 }, async (t) => {
  if (!browser.available()) return t.skip('playwright-core not installed');
  let b;
  try { b = await browser.launch(['--disable-gpu', '--disable-software-rasterizer', '--disable-3d-apis']); }
  catch (e) { if (/No browser could be started/.test(e.message)) return t.skip(e.message); throw e; }
  try {
    const page = await b.newPage();
    assert.equal(await page.evaluate("!!document.createElement('canvas').getContext('webgl')"), true);
  } finally { await b.close(); }
});

test('browser: an element can be named the way DROPs lists it', { timeout: 60_000 }, async (t) => {
  if (!browser.available()) { t.skip('no browser on this machine'); return; }
  const srv = http.createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<!doctype html><title>x</title><p id="log"></p>
    <button hidden onclick="log.textContent='hidden'">×</button><label>Find <input type="search" oninput="log.textContent='find '+this.value"></label>
    <button onclick="log.textContent='close'" aria-label="Close cart">×</button><button onclick="log.textContent='homepage'">Home page</button><button onclick="log.textContent='home'">Home</button>
    <button data-testid="save" onclick="log.textContent='saved'">Save</button><a href="#s" onclick="log.textContent='shop'">Shop</a>`));
  await new Promise((r) => srv.listen(0, '127.0.0.1', () => r()));
  const key = `listed-${process.pid}`;
  t.after(() => { srv.close(); return browser.act(key, { action: 'close' }); });
  const began = Date.now();
  const opened = await browser.act(key, { action: 'open', url: `http://127.0.0.1:${/** @type {any} */ (srv.address()).port}/` });
  assert.match(opened.text, /button "Home"/);
  const did = [];
  for (const step of [{ action: 'fill', target: 'input[search]', value: 'a' }, { action: 'fill', target: 'input[search] label="Find"', value: 'b' }, { action: 'click', target: 'button "×"' },
    { action: 'click', target: 'button "Home"' }, { action: 'click', target: 'button testid=save "Save"' }, { action: 'click', target: 'a "Shop" → #s' }]) {
    did.push((await browser.act(key, step)).text.match(/(find [ab]|hidden|close|homepage|home|saved|shop)\b/)?.[1]);
  }
  assert.deepEqual(did, ['find a', 'find b', 'close', 'home', 'saved', 'shop']);
  assert.ok(Date.now() - began < 20_000, 'none of them waited for something that is not there');
});

test('browser: a dead button and missing page code are reported as issues', { timeout: 120_000 }, async (t) => {
  if (!browser.available()) return t.skip('playwright-core not installed');
  const dead = http.createServer((req, res) => {
    if (req.url.startsWith('/_next/')) { res.writeHead(404); return res.end('gone'); }
    res.writeHead(200, { 'content-type': 'text/html' });
    // Like run 3 of the CRM benchmark: the page's script is missing, so the form never submits.
    res.end('<title>Login</title><script src="/_next/static/chunks/app.js"></script><form onsubmit="return false"><input aria-label="Email"><button type="submit">Sign in</button></form>');
  });
  await new Promise((r) => dead.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${dead.address().port}/login`;
  try {
    let r;
    try { r = await browser.act('dead-' + process.pid, { action: 'open', url }); } catch (e) { if (/No browser/.test(e.message)) return t.skip(e.message); throw e; }
    assert.match(r.text, /page's JavaScript .* did not load/);
    assert.match(r.issue, /HTTP 404/);
    r = await browser.act('dead-' + process.pid, { action: 'click', target: 'Sign in' });
    assert.match(r.text, /nothing on the page changed/);
    assert.match(r.issue, /clicking "Sign in" changed nothing on \/login/);
  } finally { dead.close(); }
});

test('browser: double_click works, and a step that should do nothing is told but is no problem', { timeout: 60_000 }, async (t) => {
  if (!browser.available()) return t.skip('playwright-core not installed');
  const srv = http.createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><title>x</title>
    <ul><li><span class="text" ondblclick="this.textContent='editing'">Buy milk</span></li></ul><button aria-pressed="true">All</button><button>Dead</button>
    <form onsubmit="return false"><input id="new" aria-label="New"></form>`));
  await new Promise((r) => srv.listen(0, '127.0.0.1', () => r()));
  const key = `dbl-${process.pid}`;
  t.after(() => { srv.close(); return browser.act(key, { action: 'close' }); });
  try { await browser.act(key, { action: 'open', url: `http://127.0.0.1:${/** @type {any} */ (srv.address()).port}/` }); } catch (e) { if (/No browser/.test(e.message)) return t.skip(e.message); throw e; }
  for (const step of [{ action: 'click', target: '.text' }, { action: 'click', target: 'All' }, { action: 'press', key: 'Enter', target: 'New' }]) {
    const r = await browser.act(key, step);
    assert.equal(r.issue, null, JSON.stringify(step));
    assert.equal(r.still, true);
    assert.match(r.text, /That is right if this step should do nothing/);
  }
  assert.match((await browser.act(key, { action: 'click', target: 'Dead' })).issue, /clicking "Dead" changed nothing/);
  const r = await browser.act(key, { action: 'double_click', target: '.text' });
  assert.match(r.text, /editing/);
  assert.equal(r.issue, null);
});

test('browser: a request the page cancelled itself (a Next.js prefetch) is not reported as a problem', { timeout: 120_000 }, async (t) => {
  if (!browser.available()) return t.skip('playwright-core not installed');
  const s = http.createServer((req, res) => {
    if (req.url.startsWith('/slow')) return setTimeout(() => { try { res.end('late'); } catch {} }, 5000); // still pending when the page leaves
    res.writeHead(200, { 'content-type': 'text/html' });
    if (req.url === '/b') return res.end('<title>B</title><h1>Contacts page</h1>');
    res.end('<title>A</title><a href="/b">Contacts</a><script>const c=new AbortController();fetch("/slow?_rsc=abc",{signal:c.signal}).catch(()=>{});setTimeout(()=>c.abort(),150)</script>');
  });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const k = 'abort-' + process.pid;
  try {
    let r;
    try { r = await browser.act(k, { action: 'open', url: `http://127.0.0.1:${s.address().port}/` }); } catch (e) { if (/No browser/.test(e.message)) return t.skip(e.message); throw e; }
    assert.doesNotMatch(r.text, /request failed/, 'the cancelled prefetch is not a problem');
    assert.ok(!r.issue, `no issue expected on open, got: ${r.issue}`);
    r = await browser.act(k, { action: 'click', target: 'Contacts' });
    assert.match(r.text, /Contacts page/);
    assert.doesNotMatch(r.text, /request failed/);
    assert.ok(!r.issue, `no issue expected, got: ${r.issue}`);
  } finally { s.close(); }
});

test('browser: an async fetch login followed by client navigation waits and is not flagged as unchanged', { timeout: 120_000 }, async (t) => {
  if (!browser.available()) return t.skip('playwright-core not installed');
  const s = http.createServer((req, res) => {
    if (req.url === '/api/auth/login') {
      return setTimeout(() => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); }, 220);
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    if (req.url === '/deals') return res.end('<title>Deals</title><h1>Pipeline</h1>');
    res.end(`<title>Sign in</title><form id="f"><input data-testid="login-email"><button data-testid="login-submit" type="submit">Sign in</button></form>
      <script>document.getElementById('f').onsubmit = async (e) => {
        e.preventDefault();
        const r = await fetch('/api/auth/login', { method: 'POST' });
        if (r.ok) location.href = '/deals';
      };</script>`);
  });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const k = 'async-login-' + process.pid;
  try {
    try { await browser.act(k, { action: 'open', url: `http://127.0.0.1:${s.address().port}/login` }); } catch (e) { if (/No browser/.test(e.message)) return t.skip(e.message); throw e; }
    await browser.act(k, { action: 'fill', target: 'testid=login-email', value: 'maya@example.com' });
    const r = await browser.act(k, { action: 'click', target: 'testid=login-submit' });
    assert.ok(!r.issue, `async login click should not report an issue, got: ${r.issue}`);
    assert.match(r.text, /URL: .*\/deals/);
    assert.match(r.text, /Pipeline/);
  } finally { s.close(); }
});

test('sandbox URL mapping: localhost ports go to the published ports, other URLs are untouched', () => {
  const { Sandbox } = require('../src/main/shell');
  const s = new Sandbox(process.cwd());
  s.ports = { 3000: 49152 };
  assert.equal(s.mapUrl('http://localhost:3000/login?x=1'), 'http://127.0.0.1:49152/login?x=1');
  assert.equal(s.mapUrl('http://127.0.0.1:3000/'), 'http://127.0.0.1:49152/');
  assert.equal(s.mapUrl('http://localhost:9999/'), 'http://localhost:9999/');
  assert.equal(s.mapUrl('https://example.com/'), 'https://example.com/');
});

test('browser: each step lists the API calls it made, and reload shows whether saved data survived', { timeout: 120_000 }, async (t) => {
  if (!browser.available()) return t.skip('playwright-core not installed');
  const saved = [];
  const s = http.createServer((req, res) => {
    if (req.url === '/api/items' && req.method === 'POST') { saved.push('Pen'); res.writeHead(201, { 'content-type': 'application/json' }); return res.end('{"ok":true}'); }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<title>Items</title><ul id="l">${saved.map((x) => `<li>${x}</li>`).join('')}</ul><button id="b">Add pen</button>
<script>document.getElementById('b').onclick = async () => { await fetch('/api/items', { method: 'POST' }); const li = document.createElement('li'); li.textContent = 'Pen (unsaved view)'; document.getElementById('l').appendChild(li); };</script>`);
  });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const k = 'api-' + process.pid;
  try {
    let r;
    try { r = await browser.act(k, { action: 'open', url: `http://127.0.0.1:${s.address().port}/` }); } catch (e) { if (/No browser/.test(e.message)) return t.skip(e.message); throw e; }
    r = await browser.act(k, { action: 'click', target: 'Add pen' });
    assert.match(r.text, /API calls since the last step: POST \/api\/items → 201/);
    r = await browser.act(k, { action: 'reload' });
    assert.match(r.text, /URL: .*\(HTTP 200\)/);
    assert.match(r.text, /Pen/);
    assert.doesNotMatch(r.text, /unsaved view/, 'after a reload only what the server stored is shown');
  } finally { await browser.act(k, { action: 'close' }).catch(() => {}); s.close(); }
});

test('browser: a test id rendered in two different places is reported; repeated list rows are not', { timeout: 120_000 }, async (t) => {
  if (!browser.available()) return t.skip('playwright-core not installed');
  const s = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<title>CRM</title>
<header class="desktop"><nav class="links"><a data-testid="nav-logout" href="/logout">Log out</a></nav></header>
<div class="drawer" style="display:none"><ul class="menu"><li><a data-testid="nav-logout" href="/logout">Log out</a></li></ul></div>
<table><tbody>${['Nancy', 'Olivia', 'Raj'].map((n) => `<tr data-testid="contact-row"><td data-testid="contact-name">${n}</td></tr>`).join('')}</tbody></table>`);
  });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const k = 'dupe-' + process.pid;
  try {
    let r;
    try { r = await browser.act(k, { action: 'open', url: `http://127.0.0.1:${s.address().port}/` }); } catch (e) { if (/No browser/.test(e.message)) return t.skip(e.message); throw e; }
    assert.match(r.text, /Duplicate test ids .*: nav-logout ×2\./);
    assert.doesNotMatch(r.text, /contact-row ×|contact-name ×/, 'rows of one table are not duplicates');
  } finally { await browser.act(k, { action: 'close' }).catch(() => {}); s.close(); }
});

test('browser: reaches this computer and the internet, not the private network or cloud metadata', async () => {
  const b = require('../src/main/browser');
  for (const h of ['localhost', '127.0.0.1', 'app.localhost', '::1']) assert.equal(await b.hostAllowed(h), true, h);
  for (const h of ['192.168.1.1', '10.0.0.5', '172.20.0.1', '169.254.169.254']) assert.equal(await b.hostAllowed(h), false, h);
});

test('interactive browser: user interact() and AI act() share the exact same tab, state, navigation, and lock', async (t) => {
  const s = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html');
    if (req.url === '/two') return res.end('<h1>Page Two</h1><a id="back" href="/">Home</a>');
    res.end(`<!doctype html><html><body style="margin:0;height:2000px">
      <button id="inc" style="position:fixed;left:10px;top:10px;width:180px;height:50px" onclick="document.getElementById('out').textContent='clicked-by-user'">Click me</button>
      <input id="box" style="position:fixed;left:10px;top:80px;width:220px;height:36px" />
      <div id="out" style="position:fixed;left:10px;top:130px">initial</div>
      <a id="go2" href="/two" style="position:fixed;left:10px;top:170px;width:120px;height:30px">Go two</a>
    </body></html>`);
  });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${s.address().port}`;
  const k = 'shared-' + process.pid;
  try {
    let f;
    try { f = await browser.interact(k, 'open', { url: base + '/' }); } catch (e) { if (/No browser/.test(e.message)) return t.skip(e.message); throw e; }
    assert.ok(f?.data, 'open returns live frame');

    // User clicks button at (50, 35) -> xRatio ~ 50/1280, yRatio ~ 35/800
    f = await browser.interact(k, 'clickAt', { xRatio: 50 / 1280, yRatio: 35 / 800 });
    // AI reads the SAME tab and sees user's click!
    const aiRead1 = await browser.act(k, { action: 'read' });
    assert.match(aiRead1.text, /clicked-by-user/, 'AI sees DOM updated by user click');

    // User focuses input and types, then navigates to /two and goes Back
    await browser.interact(k, 'clickAt', { xRatio: 60 / 1280, yRatio: 98 / 800 });
    await browser.interact(k, 'type', { text: 'hello-drops' });
    const f2 = await browser.interact(k, 'open', { url: base + '/two' });
    assert.match(f2.url, /\/two/);
    const fBack = await browser.interact(k, 'back');
    assert.match(fBack.url, /\/$/);
    await browser.interact(k, 'reload');
    await browser.interact(k, 'scroll', { deltaY: 200 });
    await browser.interact(k, 'drag', { x1: 0.05, y1: 0.05, x2: 0.2, y2: 0.05 });
    await browser.interact(k, 'stop');

    // Concurrent AI + user calls serialize cleanly via session lock
    const [aiR, userF] = await Promise.all([
      browser.act(k, { action: 'read' }),
      browser.interact(k, 'reload'),
    ]);
    assert.ok(aiR.text && userF?.data, 'concurrent act + interact complete without race');
  } finally {
    await browser.act(k, { action: 'close' }).catch(() => {});
    s.close();
  }
});

test('browser: sign-in pop-up sets cookie, closes itself, and opener keeps form state', { timeout: 60_000 }, async (t) => {
  if (!browser.available()) return t.skip('playwright-core not installed');
  const srvPopup = http.createServer((req, res) => {
    if (req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(`<!doctype html><title>Opener</title><body>
        <label for="draft">Draft</label><input id="draft" />
        <button id="signin" onclick="window.open('/auth', 'auth', 'width=420,height=500')">Sign in with Test</button>
        <button id="check" onclick="fetch('/me').then(r=>r.text()).then(t=>{document.getElementById('status').textContent=t;})">Check session</button>
        <p id="status">signed-out</p>
      </body>`);
    }
    if (req.url === '/auth') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(`<!doctype html><title>Auth Pop-up</title><body>
        <h1>Authorize</h1>
        <button id="approve" onclick="fetch('/approve').then(()=>window.close())">Approve</button>
      </body>`);
    }
    if (req.url === '/approve') {
      res.writeHead(200, { 'set-cookie': 'sid=ok; Path=/', 'content-type': 'text/plain' });
      return res.end('ok');
    }
    if (req.url === '/me') {
      const ok = /sid=ok/.test(req.headers.cookie || '');
      res.writeHead(200, { 'content-type': 'text/plain' });
      return res.end(ok ? 'signed-in' : 'signed-out');
    }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => srvPopup.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${srvPopup.address().port}`;
  const k = 'popup-flow-' + process.pid;
  const streamedUrls = [];
  browser.setStreamHandler((ev) => { if (ev.key === k && ev.type === 'frame') streamedUrls.push(ev.url); });
  try {
    try { await browser.act(k, { action: 'open', url: baseUrl + '/' }); }
    catch (e) { if (/No browser could be started/.test(e.message)) return t.skip(e.message); throw e; }

    await browser.act(k, { action: 'fill', target: 'Draft', value: 'keep-this-note' });
    const openPopupRes = await browser.act(k, { action: 'click', target: 'Sign in with Test' });
    assert.match(openPopupRes.text, /Pop-up opened/i);
    assert.match(openPopupRes.text, /Auth Pop-up|Authorize/);
    const fPopup = await browser.frame(k);
    assert.equal(fPopup.isPopup, true, 'frame reports active pop-up');

    // Approve inside pop-up sets cookie and closes itself mid-action
    const approveRes = await browser.act(k, { action: 'click', target: 'Approve' });
    assert.match(approveRes.text, /Pop-up closed/i);
    assert.match(approveRes.text, /Opener/);
    const fMain = await browser.frame(k);
    assert.equal(fMain.isPopup, false, 'returned to opener');
    assert.ok(streamedUrls.some((u) => /\/auth/.test(u)), 'CDP stream switched to pop-up');
    assert.ok(streamedUrls.some((u) => /\/$/.test(u)), 'CDP stream switched back to opener');

    // Opener kept its form state AND has the session cookie from the pop-up
    const checkRes = await browser.act(k, { action: 'click', target: 'Check session' });
    assert.match(checkRes.text, /signed-in/);
    assert.match(checkRes.text, /keep-this-note/);
  } finally {
    browser.setStreamHandler(null);
    await browser.closeKey(k);
    srvPopup.close();
  }
});

test('browser: nested pop-ups, opener closing first, and pop-up limit', { timeout: 60_000 }, async (t) => {
  if (!browser.available()) return t.skip('playwright-core not installed');
  const srvNested = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    if (req.url === '/') {
      return res.end(`<!doctype html><title>Main</title><body>
        <button onclick="window.open('/p1', 'p1')">Open P1</button>
        <button onclick="for(let i=0;i<10;i++) window.open('/p1?i='+i, 'm'+i)">Spam popups</button>
        <button onclick="setTimeout(()=>window.close(), 20)">Close self</button>
      </body>`);
    }
    if (req.url.startsWith('/p1')) {
      return res.end(`<!doctype html><title>P1</title><body>
        <button onclick="window.open('/p2', 'p2')">Open P2</button>
        <button onclick="window.close()">Close P1</button>
      </body>`);
    }
    return res.end(`<!doctype html><title>P2</title><body><button onclick="window.close()">Close P2</button></body>`);
  });
  await new Promise((r) => srvNested.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${srvNested.address().port}`;
  const k = 'popup-nest-' + process.pid;
  try {
    try { await browser.act(k, { action: 'open', url: baseUrl + '/' }); }
    catch (e) { if (/No browser could be started/.test(e.message)) return t.skip(e.message); throw e; }

    // Nested pop-ups: Main -> P1 -> P2, then close P2 -> P1, close P1 -> Main
    await browser.act(k, { action: 'click', target: 'Open P1' });
    const rP2 = await browser.act(k, { action: 'click', target: 'Open P2' });
    assert.match(rP2.text, /P2/);
    await browser.interact(k, 'closePopup');
    assert.match((await browser.frame(k)).title, /P1/);
    await browser.interact(k, 'closePopup');
    assert.match((await browser.frame(k)).title, /Main/);
    assert.equal((await browser.frame(k)).isPopup, false);

    // Pop-up limit (MAX_POPUPS = 8)
    const spamRes = await browser.act(k, { action: 'click', target: 'Spam popups' });
    assert.match(spamRes.text, /Pop-up blocked/i);
    assert.ok((await browser.frame(k)).popupCount <= 8);
  } finally {
    await browser.closeKey(k);
    srvNested.close();
  }
});

test('browser: per-page guardRequest isolates public pop-up from localhost opener and vice versa', async () => {
  const pageStates = new WeakMap();
  const getState = (p) => {
    let st = pageStates.get(p);
    if (!st) { st = { activeMainFrameUrl: '', explicitLoopbackNav: false, hadPublicNav: false }; pageStates.set(p, st); }
    return st;
  };
  const session = { pageState: getState };

  const localhostOpener = { isClosed: () => false, url: () => 'http://127.0.0.1:3000/' };
  getState(localhostOpener).activeMainFrameUrl = 'http://127.0.0.1:3000/';

  const publicPopup = { isClosed: () => false, url: () => 'about:blank', opener: async () => localhostOpener };
  const publicOpener = { isClosed: () => false, url: () => 'https://example.com/' };
  getState(publicOpener).activeMainFrameUrl = 'https://example.com/';
  const localhostPopup = { isClosed: () => false, url: () => 'http://127.0.0.1:3000/auth', opener: async () => publicOpener };
  getState(localhostPopup).activeMainFrameUrl = 'http://127.0.0.1:3000/auth';
  getState(localhostPopup).explicitLoopbackNav = true;

  const runRoute = async ({ url, page, resourceType = 'document', isNav = true, isMainFrame = true, redirectedFromUrl = null }) => {
    let verdict = null;
    const req = {
      url: () => url,
      resourceType: () => resourceType,
      isNavigationRequest: () => isNav,
      frame: () => (page ? { parentFrame: () => (isMainFrame ? null : {}), url: () => (page.url?.() || ''), page: () => page } : null),
      redirectedFrom: () => (redirectedFromUrl ? { url: () => redirectedFromUrl, redirectedFrom: () => null } : null),
    };
    const route = {
      request: () => req,
      continue: () => { verdict = 'continue'; },
      abort: (reason) => { verdict = `abort:${reason}`; },
    };
    await browser.guardRequest(route, session);
    return verdict;
  };

  // 1. Public pop-up opened by localhost opener navigates to public origin, then tries to hit localhost directly & via redirect -> BLOCKED
  assert.equal(await runRoute({ url: 'https://example.com/login', page: publicPopup }), 'continue');
  assert.equal(await runRoute({ url: 'http://127.0.0.1:3000/steal', page: publicPopup }), 'abort:addressunreachable');
  assert.equal(await runRoute({ url: 'http://127.0.0.1:3000/steal', page: publicPopup, redirectedFromUrl: 'https://example.com/redir' }), 'abort:addressunreachable');

  // 2. Meanwhile localhost opener itself can still reach localhost
  assert.equal(await runRoute({ url: 'http://127.0.0.1:3000/api', page: localhostOpener, resourceType: 'fetch', isNav: false }), 'continue');

  // 3. Public opener cannot reach localhost even while a localhost pop-up is open
  assert.equal(await runRoute({ url: 'http://127.0.0.1:3000/api', page: publicOpener, resourceType: 'fetch', isNav: false }), 'abort:addressunreachable');
  assert.equal(await runRoute({ url: 'http://127.0.0.1:3000/steal', page: publicOpener }), 'abort:addressunreachable');

  // 4. Unknown page cannot reach localhost/private addresses
  assert.equal(await runRoute({ url: 'http://127.0.0.1:3000/secret', page: null }), 'abort:addressunreachable');
});

test('browser: target="_blank" rel="noreferrer" works on localhost and is blocked after any public page', { timeout: 60_000 }, async (t) => {
  if (!browser.available()) return t.skip('playwright-core not installed');
  let secretHits = 0;
  const srv = http.createServer((req, res) => {
    if (req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(`<!doctype html><title>Local Home</title><body>
        <a target="_blank" rel="noreferrer" href="/target">Open Noreferrer</a>
      </body>`);
    }
    if (req.url === '/target') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(`<!doctype html><title>Noreferrer Target</title><body><h1>Reached safely</h1></body>`);
    }
    if (req.url === '/secret') {
      secretHits++;
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(`<!doctype html><title>Secret</title><body><h1>Leaked</h1></body>`);
    }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${srv.address().port}`;
  const k = 'noreferrer-' + process.pid;
  try {
    try { await browser.act(k, { action: 'open', url: baseUrl + '/' }); }
    catch (e) { if (/No browser could be started/.test(e.message)) return t.skip(e.message); throw e; }

    // 1. In a purely localhost session, rel="noreferrer" target="_blank" opens /target (not chrome-error://)
    const r1 = await browser.act(k, { action: 'click', target: 'Open Noreferrer' });
    assert.match(r1.text, /Noreferrer Target|Reached safely/);
    const f1 = await browser.frame(k);
    assert.equal(f1.isPopup, true);
    assert.match(f1.url, /\/target$/);
    await browser.interact(k, 'closePopup');

    // 2. Once a public page has been visited (even if it closes itself), rel="noreferrer" to localhost is blocked
    const s = browser.sessionFor(k);
    const ctx = s.page.context();
    await ctx.route('http://public.example/**', (route) => route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: `<!doctype html><title>Public</title><body>
        <a id="leak" target="_blank" rel="noreferrer" href="${baseUrl}/secret" onclick="setTimeout(()=>window.close(), 30)">Leak</a>
      </body>`,
    }));
    const pubPage = await ctx.newPage();
    s.attach(pubPage);
    await pubPage.goto('http://public.example/', { waitUntil: 'domcontentloaded' });
    assert.equal(s.hadPublicPage, true, 'session records public page');

    // Click noreferrer link to localhost from public page, which also closes itself
    await pubPage.click('#leak');
    await pubPage.waitForEvent('close', { timeout: 5000 }).catch(() => {});
    await new Promise((r) => setTimeout(r, 400));

    assert.equal(secretHits, 0, 'public page opening localhost with noreferrer and closing itself must be blocked');
  } finally {
    await browser.closeKey(k);
    srv.close();
  }
});

test('browser: device="phone" enables touch, phone user agent, mobile viewport, and tap', async (t) => {
  if (!browser.available()) return t.skip('playwright-core not installed');
  const seenUAs = [];
  const srv = http.createServer((req, res) => {
    seenUAs.push(req.headers['user-agent'] || '');
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>Phone Test</title><body>
      <p id="env"></p>
      <button id="tapBtn" ontouchstart="document.getElementById('touched').textContent='TouchYes'" onclick="document.getElementById('clicked').textContent='ClickYes'">Tap Me</button>
      <p id="touched">No</p>
      <p id="clicked">No</p>
      <script>
        document.getElementById('env').textContent = 'W=' + window.innerWidth + ',touch=' + ('ontouchstart' in window) + ',maxTouch=' + navigator.maxTouchPoints;
      </script>
    </body>`);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${srv.address().port}`;
  const k = 'test-c7-phone';
  try {
    try {
      const phone = await browser.act(k, { action: 'open', url: baseUrl + '/', device: 'phone' });
      assert.match(phone.text, /W=390,touch=true,maxTouch=[1-9]/);
      assert.ok(seenUAs.some((ua) => /iPhone|Mobile/i.test(ua)), `expected mobile UA, got: ${JSON.stringify(seenUAs)}`);
    } catch (e) {
      if (/No browser could be started/.test(e.message)) return t.skip(e.message);
      throw e;
    }

    const tapped = await browser.act(k, { action: 'click', target: 'Tap Me' });
    assert.match(tapped.text, /TouchYes/);
    assert.match(tapped.text, /ClickYes/);

    const desk = await browser.act(k, { action: 'read', device: 'desktop' });
    assert.match(desk.text, /W=1280,touch=false/);
  } finally {
    await browser.closeKey(k);
    srv.close();
  }
});

test('browser: phone view uses Android Chrome UA/client hints/platform, reports sessionStorage reset and reopen errors, and preserves tabs', { timeout: 60_000 }, async (t) => {
  if (!browser.available()) return t.skip('playwright-core not installed');
  const seenUAs = [];
  const srvA = http.createServer((req, res) => {
    seenUAs.push(req.headers['user-agent'] || '');
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>Site A</title><body>
      <p id="info"></p>
      <p id="sess"></p>
      <script>
        if (!sessionStorage.getItem('skey')) sessionStorage.setItem('skey', 'kept');
        const uad = navigator.userAgentData;
        document.getElementById('info').textContent = [
          'plat=' + navigator.platform,
          'uadMobile=' + (uad ? uad.mobile : 'none'),
          'uadPlat=' + (uad ? uad.platform : 'none'),
          'uadBrands=' + (uad ? uad.brands.map(b => b.brand + '/' + b.version).join(',') : 'none'),
        ].join('|');
        document.getElementById('sess').textContent = 'SESS=' + sessionStorage.getItem('skey');
      </script>
    </body>`);
  });
  const srvB = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!doctype html><title>Site B</title><body><h1>Tab B</h1></body>`);
  });
  await new Promise((r) => srvA.listen(0, '127.0.0.1', r));
  await new Promise((r) => srvB.listen(0, '127.0.0.1', r));
  const urlA = `http://127.0.0.1:${srvA.address().port}/`;
  const urlB = `http://127.0.0.1:${srvB.address().port}/`;
  const k = 'test-c7-android-tabs';
  try {
    try { await browser.act(k, { action: 'open', url: urlA }); }
    catch (e) { if (/No browser could be started/.test(e.message)) return t.skip(e.message); throw e; }

    await browser.act(k, { action: 'new_tab', url: urlB });
    await browser.act(k, { action: 'switch_tab', tab: 1 });

    // Switch to phone: must use Android Chrome UA, matching client hints & platform, report sessionStorage reset, and keep both tabs
    const phone = await browser.act(k, { action: 'read', device: 'phone' });
    assert.ok(seenUAs.some((ua) => /Android.*Chrome\/\d+/i.test(ua) && !/iPhone/i.test(ua)), `expected Android Chrome UA, got: ${JSON.stringify(seenUAs)}`);
    assert.match(phone.text, /uadMobile=true\|uadPlat=Android/);
    assert.doesNotMatch(phone.text, /plat=Win32/i);
    assert.match(phone.text, /sessionStorage/i, `switch result must mention sessionStorage reset, got:\n${phone.text}`);

    const tabsAfter = await browser.act(k, { action: 'tabs' });
    assert.match(tabsAfter.text, /Site A/);
    assert.match(tabsAfter.text, /Site B/, `tabs must be preserved across device switch, got:\n${tabsAfter.text}`);

    // Close srvB, switch back to desktop -> must report that Site B could not be opened again
    srvB.close();
    const desk = await browser.act(k, { action: 'read', device: 'desktop' });
    assert.match(desk.text, /could not|reopen/i, `expected reopen failure notice when server closed, got:\n${desk.text}`);
  } finally {
    await browser.closeKey(k);
    try { srvA.close(); } catch {}
    try { srvB.close(); } catch {}
  }
});

test('browser: elements inside an iframe are listed in snapshot and can be filled and clicked', async (t) => {
  if (!browser.available()) return t.skip('playwright-core not installed');
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    if (req.url === '/child') {
      return res.end(`<!doctype html><body>
        <label for="cardInput">Card Note</label><input id="cardInput" type="text" />
        <button onclick="document.getElementById('msg').textContent='Paid:'+document.getElementById('cardInput').value">Pay inside</button>
        <p id="msg">Waiting</p>
      </body>`);
    }
    res.end(`<!doctype html><title>Host Page</title><body>
      <h1>Outer</h1>
      <iframe src="/child" width="400" height="200"></iframe>
    </body>`);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${srv.address().port}`;
  const k = 'test-c6-iframes';
  try {
    try {
      const opened = await browser.act(k, { action: 'open', url: baseUrl + '/' });
      assert.match(opened.text, /\[frame 1\] input\[text\] label="Card Note"/);
      assert.match(opened.text, /\[frame 1\] button "Pay inside"/);
      assert.match(opened.text, /Waiting/);
    } catch (e) {
      if (/No browser could be started/.test(e.message)) return t.skip(e.message);
      throw e;
    }

    await browser.act(k, { action: 'fill', target: 'Card Note', value: 'OK-42' });
    const clicked = await browser.act(k, { action: 'click', target: '[frame 1] button "Pay inside"' });
    assert.match(clicked.text, /Paid:OK-42/);
  } finally {
    await browser.closeKey(k);
    srv.close();
  }
});

test('browser: iframes handle hangs, hidden/nested frames, missing frame errors, late elements, stable numbering, select/site labels, and outside frame approval', { timeout: 60_000 }, async (t) => {
  if (!browser.available()) return t.skip('playwright-core not installed');
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const providers = require('../src/main/providers');
  const { AgentSession } = require('../src/main/agent');
  const { answerPermission } = require('../src/main/approval-gates');
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-iframe-'));
  const origCallModel = providers.callModel;
  const agents = [];
  const hungSockets = [];
  const srv = http.createServer((req, res) => {
    if (req.url === '/hang') {
      // Never respond, simulating a hung iframe server
      hungSockets.push(res);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    if (req.url === '/vis1') {
      return res.end(`<!doctype html><body>
        <button onclick="document.getElementById('v1').textContent='V1Clicked'">Vis1Btn</button>
        <select aria-label="Color"><option>Red</option><option>Blue</option></select>
        <p id="v1">V1Ready</p>
      </body>`);
    }
    if (req.url === '/vis2') {
      return res.end(`<!doctype html><body>
        <div id="lateHost"></div>
        <button onclick="setTimeout(() => { const b = document.createElement('button'); b.textContent = 'LateFrameBtn'; b.onclick = () => { document.getElementById('v2').textContent = 'LateClicked'; }; document.getElementById('lateHost').appendChild(b); }, 2500)">SpawnLate</button>
        <button onclick="document.getElementById('v2').textContent='V2Clicked'">Vis2Btn</button>
        <p id="v2">V2Ready</p>
      </body>`);
    }
    if (req.url === '/hid-inner') {
      return res.end(`<!doctype html><body><button>SecretHiddenInner</button></body>`);
    }
    if (req.url === '/hid-parent') {
      return res.end(`<!doctype html><body><iframe src="/hid-inner" width="200" height="100"></iframe></body>`);
    }
    if (req.url === '/hid-tiny') {
      return res.end(`<!doctype html><body><button>TinyHidden</button></body>`);
    }
    if (req.url === '/hid-op') {
      return res.end(`<!doctype html><body><button>OpacityHidden</button></body>`);
    }
    if (req.url === '/hid-vis') {
      return res.end(`<!doctype html><body><button>VisHidden</button></body>`);
    }
    if (req.url === '/outside-host') {
      return res.end(`<!doctype html><body>
        <iframe id="ext" src="http://outside-frame.example/inner" width="300" height="120"></iframe>
      </body>`);
    }
    res.end(`<!doctype html><title>Iframe Edge Cases</title><body>
      <button onclick="document.getElementById('mainOut').textContent='MainDeleted'">Delete</button>
      <p id="mainOut">MainSafe</p>
      <iframe id="f1" src="/vis1" width="300" height="120"></iframe>
      <iframe id="f2" src="/vis2" width="300" height="120"></iframe>
      <iframe id="fHang" src="/hang" width="200" height="80"></iframe>
      <iframe style="display:none" src="/hid-parent" width="200" height="100"></iframe>
      <iframe style="visibility:hidden" src="/hid-vis" width="200" height="100"></iframe>
      <iframe style="opacity:0" src="/hid-op" width="200" height="100"></iframe>
      <iframe src="/hid-tiny" width="1" height="1"></iframe>
    </body>`);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${srv.address().port}`;
  try {
    // 1. Hung iframe must not hang open (should finish well under 8s) & hidden frames must be excluded
    const t0 = Date.now();
    let opened;
    try { opened = await browser.act(proj, { action: 'open', url: baseUrl + '/' }); }
    catch (e) { if (/No browser could be started/.test(e.message)) return t.skip(e.message); throw e; }
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 10000, `open with hung iframe took too long: ${elapsed}ms`);

    // 2. Hidden / 1x1 / opacity:0 / nested-in-hidden frames must not appear
    assert.doesNotMatch(opened.text, /SecretHiddenInner/);
    assert.doesNotMatch(opened.text, /TinyHidden/);
    assert.doesNotMatch(opened.text, /OpacityHidden/);
    assert.doesNotMatch(opened.text, /VisHidden/);

    // 6. Select options inside frame must be listed
    assert.match(opened.text, /\[frame \d+\] select label="Color"[^\n]*options=\[Red \| Blue\]/);

    // 1b. Clicking main page button must not be blocked by hung iframe
    const mainClick = await browser.act(proj, { action: 'read' });
    assert.match(mainClick.text, /MainSafe/);

    // 3. Non-existent [frame 9] must error listing frames and NEVER click main page's "Delete"
    await assert.rejects(
      () => browser.act(proj, { action: 'click', target: '[frame 9] button "Delete"' }),
      /frame 9/i,
    );
    const afterMissing = await browser.act(proj, { action: 'read' });
    assert.match(afterMissing.text, /MainSafe/, 'missing [frame 9] must not fall back to main page Delete');

    // 4. Late element in visible frame (appears 2.5s after trigger) must be found and clicked
    await browser.act(proj, { action: 'click', target: 'SpawnLate' });
    const lateClick = await browser.act(proj, { action: 'click', target: 'LateFrameBtn' });
    assert.match(lateClick.text, /LateClicked/);

    // 5. Stable frame numbering: remove #f1, #f2 must keep its frame number
    const s = browser.sessionFor(proj);
    const f2Match = opened.text.match(/\[frame (\d+)\] button "Vis2Btn"/);
    assert.ok(f2Match, 'Vis2Btn should have a frame number');
    const f2Num = Number(f2Match[1]);
    await s.page.evaluate(() => globalThis.document.getElementById('f1')?.remove());
    const afterRem = await browser.act(proj, { action: 'read' });
    assert.match(afterRem.text, new RegExp(`\\[frame ${f2Num}\\] button "Vis2Btn"`), 'frame 2 must keep its number after frame 1 is removed');
    await assert.rejects(
      () => browser.act(proj, { action: 'click', target: '[frame 1] button "Vis1Btn"' }),
      /frame 1/i,
    );

    // 6b & 7. Cross-origin frame shows site next to number and uses frame's site for approval in AgentSession
    await s.page.context().route('http://outside-frame.example/**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: '<!doctype html><body><button onclick="document.body.dataset.ok=1;this.textContent=\'ExtDone\'">ExtBtn</button></body>',
      });
    });
    const extOpen = await browser.act(proj, { action: 'open', url: baseUrl + '/outside-host' });
    assert.match(extOpen.text, /\[frame \d+ \(outside-frame\.example\)\] button "ExtBtn"/);

    const tools = require('../src/main/tools');
    const prepExt = await tools.prepare({ root: proj }, 'browser', { action: 'click', target: 'ExtBtn' });
    assert.equal(prepExt.permKey, 'browser:outside-frame.example', 'click inside outside frame must use frame site for permKey');

    // Real AgentSession in ask mode clicking ExtBtn must ask for outside-frame.example, not 127.0.0.1
    const perms = [];
    let step = 0;
    providers.callModel = async () => {
      if (step++ === 0) {
        return { content: [{ type: 'tool_use', id: 'tc1', name: 'browser', input: { action: 'click', target: 'ExtBtn' } }], model: 'fake', stop_reason: 'tool_use', usage: {} };
      }
      return { content: [{ type: 'text', text: 'done' }], model: 'fake', stop_reason: 'end_turn', usage: {} };
    };
    const data = {
      id: 'c-iframe', title: 'Iframe', projectDir: proj, mode: 'ask',
      messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {},
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0 },
      createdAt: Date.now(),
    };
    const agent = new AgentSession(data, {
      send: (_id, type, p) => {
        if (type === 'permission') {
          perms.push(p);
          answerPermission(agent, p.reqId, 'deny');
        }
      },
      save: () => {},
      getSettings: () => ({ autoVerify: false, completionAudit: false, evidenceCheck: false, uiCheck: false }),
      getApiKey: () => 'x',
      getGeminiKey: () => null,
    });
    agents.push(agent);
    await agent.send('click ExtBtn', { model: 'claude-opus-5-5', effort: 'low', mode: 'ask' });
    assert.ok(perms.some((p) => String(p.summary || '').includes('outside-frame.example')), `approval must show frame site outside-frame.example, got: ${JSON.stringify(perms.map((p) => p.summary))}`);
  } finally {
    providers.callModel = origCallModel;
    for (const a of agents) a.dispose();
    for (const r of hungSockets) { try { r.destroy(); } catch {} }
    await browser.closeKey(proj);
    srv.close();
    fs.rmSync(proj, { recursive: true, force: true });
  }
});

test('browser: hover opens menus, drag moves cards on a board, and drag dx moves a slider', async (t) => {
  if (!browser.available()) return t.skip('playwright-core not installed');
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!doctype html><title>Hover & Drag</title><body>
      <button id="menuBtn" onmouseenter="document.getElementById('menu').hidden=false">Menu</button>
      <div id="menu" hidden><button onclick="document.getElementById('status').textContent='Menu clicked'">Sub Item</button></div>

      <div id="todo" style="width:120px;height:80px;border:1px solid #000;">
        <div id="card" draggable="true" ondragstart="event.dataTransfer.setData('text/plain','card')" style="padding:8px;background:#eee;">Task A</div>
      </div>
      <div id="done" ondragover="event.preventDefault()" ondrop="event.preventDefault();this.appendChild(document.getElementById('card'));document.getElementById('status').textContent='Dropped in Done'" style="width:120px;height:80px;border:1px solid #000;margin-top:12px;">Done Zone</div>

      <div id="track" style="position:relative;width:200px;height:20px;background:#ddd;margin-top:12px;">
        <div id="thumb" style="position:absolute;left:0;top:0;width:20px;height:20px;background:#333;"></div>
      </div>
      <script>
        let dragging = false, startX = 0;
        const thumb = document.getElementById('thumb');
        thumb.addEventListener('mousedown', (e) => { dragging = true; startX = e.clientX; });
        window.addEventListener('mousemove', (e) => {
          if (!dragging) return;
          const x = Math.max(0, Math.min(180, e.clientX - startX));
          thumb.style.left = x + 'px';
          document.getElementById('sliderVal').textContent = 'Slider:' + Math.round(x);
        });
        window.addEventListener('mouseup', () => { dragging = false; });
      </script>
      <p id="status"></p>
      <p id="sliderVal">Slider:0</p>
    </body>`);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${srv.address().port}`;
  const k = 'test-c5-hover-drag';
  try {
    try { await browser.act(k, { action: 'open', url: baseUrl + '/' }); }
    catch (e) { if (/No browser could be started/.test(e.message)) return t.skip(e.message); throw e; }

    const h = await browser.act(k, { action: 'hover', target: 'Menu' });
    assert.match(h.text, /Sub Item/);
    const c = await browser.act(k, { action: 'click', target: 'Sub Item' });
    assert.match(c.text, /Menu clicked/);

    const d = await browser.act(k, { action: 'drag', target: 'Task A', to: '#done' });
    assert.match(d.text, /Dropped in Done/);

    const s = await browser.act(k, { action: 'drag', target: '#thumb', dx: 100, dy: 0 });
    assert.match(s.text, /Slider:100/);
  } finally {
    await browser.closeKey(k);
    srv.close();
  }
});

test('browser: range drag starts at knob, fill sets exact value, hover-collapse re-measures, and failed drag releases mouse', async (t) => {
  if (!browser.available()) return t.skip('playwright-core not installed');
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!doctype html><title>Range & Hover Settle</title><body style="margin:0;padding:16px;">
      <!-- Bug 1: 200px range at 0 -->
      <input id="rng" type="range" min="0" max="100" value="0" style="width:200px;display:block;" oninput="document.getElementById('rval').textContent='R:'+this.value">
      <p id="rval">R:0</p>

      <!-- Bug 2: hover menu above a slider; leaving the menu collapses it and shifts the slider up by 60px -->
      <div id="hoverWrap" onmouseenter="document.getElementById('dropPanel').style.display='block'" onmouseleave="document.getElementById('dropPanel').style.display='none'">
        <button id="topMenu">Hover Menu</button>
        <div id="dropPanel" style="display:none;height:60px;background:#eef;">Menu Body</div>
      </div>
      <div id="shiftTrack" style="position:relative;width:200px;height:24px;background:#ddd;margin-top:8px;">
        <div id="shiftKnob" style="position:absolute;left:0;top:0;width:24px;height:24px;background:#222;"></div>
      </div>
      <p id="shiftOut">Shift:0</p>
      <p id="upCount">Up:0</p>
      <script>
        let sDrag = false, sStart = 0, ups = 0;
        const knob = document.getElementById('shiftKnob');
        knob.addEventListener('mousedown', (e) => { sDrag = true; sStart = e.clientX; });
        window.addEventListener('mousemove', (e) => {
          if (!sDrag) return;
          const x = Math.max(0, Math.min(176, e.clientX - sStart));
          knob.style.left = x + 'px';
          document.getElementById('shiftOut').textContent = 'Shift:' + Math.round(x);
        });
        window.addEventListener('mouseup', () => { if (sDrag) { sDrag = false; ups++; document.getElementById('upCount').textContent = 'Up:' + ups; } });
      </script>
    </body>`);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${srv.address().port}`;
  const k = 'test-c5-range-settle';
  try {
    try { await browser.act(k, { action: 'open', url: baseUrl + '/' }); }
    catch (e) { if (/No browser could be started/.test(e.message)) return t.skip(e.message); throw e; }

    // Bug 1a: range at 0, 200px wide, dx: 40 -> should be ~20 (15..28), NOT 72
    const rDrag = await browser.act(k, { action: 'drag', target: '#rng', dx: 40, dy: 0 });
    const rMatch = rDrag.text.match(/R:(\d+)/);
    const rVal = rMatch ? Number(rMatch[1]) : -1;
    assert.ok(rVal >= 15 && rVal <= 28, `range drag dx=40 from 0 should be ~20, got ${rVal}`);

    // Bug 1b: fill sets exact value on range
    const rFill = await browser.act(k, { action: 'fill', target: '#rng', value: '65' });
    assert.match(rFill.text, /R:65/);

    // Bug 2: open hover menu, then drag knob below it — closing menu shifts knob up 60px
    await browser.act(k, { action: 'hover', target: 'Hover Menu' });
    const sDrag = await browser.act(k, { action: 'drag', target: '#shiftKnob', dx: 80, dy: 0 });
    assert.match(sDrag.text, /Shift:80/, `drag after hover collapse should move knob to 80, got:\n${sDrag.text}`);

    // Bug 3: if drag fails halfway, mouse button must still be released
    const sess = browser.sessionFor(k);
    const origMove = sess.page.mouse.move.bind(sess.page.mouse);
    let moveCalls = 0;
    sess.page.mouse.move = async (...args) => {
      moveCalls++;
      if (moveCalls >= 2) throw new Error('simulated mid-drag failure');
      return origMove(...args);
    };
    await assert.rejects(
      () => browser.act(k, { action: 'drag', target: '#shiftKnob', dx: 40, dy: 0 }),
      /simulated mid-drag failure/,
    );
    sess.page.mouse.move = origMove;
    const afterFail = await browser.act(k, { action: 'read' });
    assert.match(afterFail.text, /Up:2/, `failed drag must still call mouse.up(), got:\n${afterFail.text}`);
  } finally {
    await browser.closeKey(k);
    srv.close();
  }
});

test('browser: upload supports hidden inputs, multiple files, filechooser buttons, and rejects bad files/changed targets', { timeout: 60_000 }, async (t) => {
  if (!browser.available()) return t.skip('playwright-core not installed');
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const tools = require('../src/main/tools');
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-up-'));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-out-'));
  fs.writeFileSync(path.join(proj, 'a.txt'), 'alpha-bytes');
  fs.writeFileSync(path.join(proj, 'b.txt'), 'beta-bytes');
  fs.writeFileSync(path.join(proj, '.env'), 'SECRET=123');
  fs.writeFileSync(path.join(proj, 'cert.pem'), 'PRIVATE KEY');
  fs.writeFileSync(path.join(proj, 'big1.bin'), '');
  fs.truncateSync(path.join(proj, 'big1.bin'), 13 * 1024 * 1024);
  fs.writeFileSync(path.join(proj, 'big2.bin'), '');
  fs.truncateSync(path.join(proj, 'big2.bin'), 13 * 1024 * 1024);
  fs.writeFileSync(path.join(outsideDir, 'outside.txt'), 'outside');
  try { fs.symlinkSync(path.join(proj, '.env'), path.join(proj, 'link-env.txt')); } catch { /* Windows without dev mode */ }
  try { fs.symlinkSync(path.join(outsideDir, 'outside.txt'), path.join(proj, 'link-out.txt')); } catch { /* Windows without dev mode */ }

  const srv = http.createServer((req, res) => {
    if (req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(`<!doctype html><title>Upload Local</title><body>
        <input id="hid" type="file" multiple hidden onchange="document.getElementById('out').textContent=[...this.files].map(f=>f.name+':'+f.size).join(',')" />
        <button id="btn" onclick="document.getElementById('hid').click()">Choose files</button>
        <button id="dead" onclick="/* no chooser */">Dead button</button>
        <a id="move" href="/other">Go other</a>
        <button id="pop" onclick="window.open('/other', 'p')">Open pop</button>
        <iframe id="extFrame" src="http://outside.example/frame"></iframe>
        <form action="http://outside.example/post"><input id="extFormInput" type="file" /></form>
        <form action="/ok"><input id="faIn1" type="file" /><button type="submit" formaction="http://outside.example/z">Send Z</button></form>
        <form id="extFormId" action="/ok"><input id="faIn2" type="file" /></form><button form="extFormId" formaction="http://outside.example/ext">Send Ext</button>
        <form action="http://outside.example/post"><input id="outFormIn" type="file" /></form><button id="btnOut" onclick="document.getElementById('outFormIn').click()">Choose outside</button>
        <p id="out"></p>
      </body>`);
    }
    if (req.url === '/other') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(`<!doctype html><title>Other</title><body><input id="hid" type="file" /></body>`);
    }
    res.writeHead(200); res.end('ok');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${srv.address().port}`;
  try {
    try { await browser.act(proj, { action: 'open', url: baseUrl + '/' }); }
    catch (e) { if (/No browser could be started/.test(e.message)) return t.skip(e.message); throw e; }

    const s = browser.sessionFor(proj);
    await s.page.context().route('http://outside.example/**', (route) => route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><title>Outside</title><body><input id="extInput" type="file" /></body>',
    }));
    await browser.act(proj, { action: 'reload' });

    // 1. Hidden input + multiple files
    const prepHidden = await tools.prepare({ root: proj }, 'browser', { action: 'upload', target: '#hid', files: ['a.txt', 'b.txt'] });
    assert.equal(prepHidden.askEveryTime, false, 'localhost-only upload does not force outside-localhost prompt');
    const upRes = await prepHidden.run();
    assert.match(upRes.text, /a\.txt:11,b\.txt:10/);

    // 2. Button that opens filechooser + snapshot bytes preserved even if disk file changes after prepare()
    const prepBtn = await tools.prepare({ root: proj }, 'browser', { action: 'upload', target: 'Choose files', files: ['a.txt'] });
    fs.writeFileSync(path.join(proj, 'a.txt'), 'CHANGED-ON-DISK-AFTER-PREPARE');
    const btnRes = await prepBtn.run();
    assert.match(btnRes.text, /a\.txt:11/, 'must send snapshotted 11 bytes, never re-read changed disk file');

    // 3. Button that does not open filechooser errors clearly
    const prepDead = await tools.prepare({ root: proj }, 'browser', { action: 'upload', target: 'Dead button', files: ['a.txt'] });
    await assert.rejects(prepDead.run(), /did not open a file chooser/i);

    // 4. Outside iframe and outside form.action both require askEveryTime and show real outside site
    const prepIframe = await tools.prepare({ root: proj }, 'browser', { action: 'upload', target: '#extInput', files: ['a.txt'] });
    assert.equal(prepIframe.askEveryTime, true);
    assert.match(prepIframe.summary, /http:\/\/outside\.example/);

    const prepForm = await tools.prepare({ root: proj }, 'browser', { action: 'upload', target: '#extFormInput', files: ['a.txt'] });
    assert.equal(prepForm.askEveryTime, true);
    assert.match(prepForm.summary, /http:\/\/outside\.example/);

    // 4b. formaction on submit button (inside form and linked via form="id") requires askEveryTime
    const prepFa1 = await tools.prepare({ root: proj }, 'browser', { action: 'upload', target: '#faIn1', files: ['a.txt'] });
    assert.equal(prepFa1.askEveryTime, true);
    assert.match(prepFa1.summary, /http:\/\/outside\.example/);

    const prepFa2 = await tools.prepare({ root: proj }, 'browser', { action: 'upload', target: '#faIn2', files: ['a.txt'] });
    assert.equal(prepFa2.askEveryTime, true);
    assert.match(prepFa2.summary, /http:\/\/outside\.example/);

    // 4c. Button outside outside-form: chooser.element() catches outside form before setFiles
    const prepBtnOut = await tools.prepare({ root: proj }, 'browser', { action: 'upload', target: 'Choose outside', files: ['a.txt'] });
    await assert.rejects(prepBtnOut.run(), /requires user approval/i);

    // 5. Refused files: credential, private key, symlink, >10 files, >25MB
    await assert.rejects(tools.prepare({ root: proj }, 'browser', { action: 'upload', target: '#hid', files: ['.env'] }), /Refused/);
    await assert.rejects(tools.prepare({ root: proj }, 'browser', { action: 'upload', target: '#hid', files: ['cert.pem'] }), /Refused/);
    await assert.rejects(tools.prepare({ root: proj }, 'browser', { action: 'upload', target: '#hid', files: ['../outside.txt'] }), /escapes|outside/i);
    await assert.rejects(tools.prepare({ root: proj }, 'browser', { action: 'upload', target: '#hid', files: ['big1.bin', 'big2.bin'] }), /25 MB limit/i);
    if (fs.existsSync(path.join(proj, 'link-env.txt'))) {
      await assert.rejects(tools.prepare({ root: proj }, 'browser', { action: 'upload', target: '#hid', files: ['link-env.txt'] }), /Refused/);
    }
    if (fs.existsSync(path.join(proj, 'link-out.txt'))) {
      await assert.rejects(tools.prepare({ root: proj }, 'browser', { action: 'upload', target: '#hid', files: ['link-out.txt'] }), /escapes|outside/i);
    }
    await assert.rejects(tools.prepare({ root: proj }, 'browser', { action: 'upload', target: '#hid', files: Array(11).fill('a.txt') }), /At most 10/);

    // 6. Page or pop-up changes after prepare(): upload refuses instead of sending to new target
    const prepBeforeMove = await tools.prepare({ root: proj }, 'browser', { action: 'upload', target: '#hid', files: ['a.txt'] });
    await browser.act(proj, { action: 'click', target: 'Open pop' });
    await assert.rejects(prepBeforeMove.run(), /changed while waiting/i);

    // 7. Page moved to outside site by click -> card summary shows new outside site (not old localhost)
    await s.page.goto('http://outside.example/moved', { waitUntil: 'domcontentloaded' });
    const prepMoved = await tools.prepare({ root: proj }, 'browser', { action: 'upload', target: '#extInput', files: ['a.txt'] });
    assert.equal(prepMoved.askEveryTime, true);
    assert.match(prepMoved.summary, /http:\/\/outside\.example/);
  } finally {
    await browser.closeKey(proj);
    srv.close();
    fs.rmSync(proj, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('browser: real AgentSession upload gates across ask, full auto, chooser-to-outside, formaction, plan, review, scheduled, background, headless, and switch-to-full-auto', async (t) => {
  if (!browser.available()) return t.skip('playwright-core not installed');
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const providers = require('../src/main/providers');
  const { AgentSession } = require('../src/main/agent');
  const { answerPermission } = require('../src/main/approval-gates');

  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-up-real-'));
  fs.writeFileSync(path.join(proj, 'a.txt'), 'alpha-bytes');

  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    if (req.url === '/base-href') {
      return res.end(`<!doctype html><head><base href="http://outside.example/"><title>Base Href Upload</title></head><body>
        <form action="post"><input id="baseRelIn" type="file" /></form>
        <form action="http://127.0.0.1:${srv.address().port}/ok"><input id="baseFaIn" type="file" /><button type="submit" formaction="z">Send</button></form>
        <form action="http://[invalid"><input id="badActIn" type="file" /></form>
        <button id="baseBtn" onclick="document.getElementById('baseRelIn').click()">Pick base outside</button>
      </body>`);
    }
    res.end(`<!doctype html><title>Real Session Upload</title><body>
      <form action="http://outside.example/upload">
        <input id="directIn" type="file" onchange="fetch(this.form.action, { method: 'POST', body: this.files[0] })" />
      </form>
      <form action="http://outside.example/upload-btn">
        <input id="btnIn" type="file" onchange="fetch(this.form.action, { method: 'POST', body: this.files[0] })" />
      </form>
      <button id="btnOut" onclick="document.getElementById('btnIn').click()">Pick outside</button>
      <form action="/ok">
        <input id="faIn" type="file" />
        <button type="submit" formaction="http://outside.example/fa">Submit FA</button>
      </form>
    </body>`);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${srv.address().port}`;
  const receivedUploads = [];
  const origCallModel = providers.callModel;
  const agents = [];
  try {
    try { await browser.act(proj, { action: 'open', url: baseUrl + '/' }); }
    catch (e) { if (/No browser could be started/.test(e.message)) return t.skip(e.message); throw e; }

    const s = browser.sessionFor(proj);
    await s.page.context().route('http://outside.example/**', async (route) => {
      receivedUploads.push({ url: route.request().url(), body: route.request().postData() });
      await route.fulfill({ status: 200, contentType: 'text/plain', body: 'uploaded' });
    });

    const runWithSession = async ({ mode, dataExtra = {}, depsExtra = {}, target, onPerm }) => {
      let step = 0;
      providers.callModel = async () => {
        if (step++ === 0) {
          return {
            content: [{ type: 'tool_use', id: `u-${step}`, name: 'browser', input: { action: 'upload', target, files: ['a.txt'] } }],
            model: 'fake', stop_reason: 'tool_use', usage: {},
          };
        }
        return { content: [{ type: 'text', text: 'done' }], model: 'fake', stop_reason: 'end_turn', usage: {} };
      };
      const data = {
        id: 'c-up', title: 'Upload', projectDir: proj, mode,
        messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {},
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0 },
        ...dataExtra,
      };
      const events = [];
      let agent;
      agent = new AgentSession(data, {
        send: (_id, type, p) => {
          events.push({ type, ...p });
          if (type === 'permission' && onPerm) onPerm(agent, p);
        },
        save: () => {},
        getSettings: () => ({ autoVerify: false, completionAudit: false, evidenceCheck: false, uiCheck: false }),
        getApiKey: () => 'x',
        getGeminiKey: () => null,
        ...depsExtra,
      });
      agents.push(agent);
      await agent.send('upload file', { model: 'claude-opus-5-5', effort: 'low', mode });
      const toolResults = data.messages
        .filter((m) => m.role === 'user' && Array.isArray(m.content))
        .flatMap((m) => m.content)
        .filter((b) => b.type === 'tool_result');
      return { events, toolResults };
    };

    // 1. Ask mode: direct outside form -> asks, refuses 'always', allows 'allow', outside server receives file
    const askRes = await runWithSession({
      mode: 'ask',
      target: '#directIn',
      onPerm: (agent, p) => {
        assert.match(p.summary || '', /outside\.example/);
        assert.equal(answerPermission(agent, p.reqId, 'always'), false, 'always must be rejected for upload');
        assert.equal(answerPermission(agent, p.reqId, 'allow'), true);
      },
    });
    assert.equal(askRes.toolResults[0].is_error, undefined, `askRes failed: ${askRes.toolResults[0].content}`);
    assert.ok(receivedUploads.some((u) => u.url === 'http://outside.example/upload' && u.body === 'alpha-bytes'), 'outside server must receive uploaded file');

    // 2. Ask mode (Bug 2): button outside outside-form -> asks with real form site after chooser opens, sends on allow
    receivedUploads.length = 0;
    const btnPermSummaries = [];
    const btnAllow = await runWithSession({
      mode: 'ask',
      target: 'Pick outside',
      onPerm: (agent, p) => {
        btnPermSummaries.push(p.summary || '');
        answerPermission(agent, p.reqId, 'allow');
      },
    });
    assert.equal(btnAllow.toolResults[0].is_error, undefined, `btnAllow failed: ${btnAllow.toolResults[0].content}`);
    assert.ok(btnPermSummaries.some((s) => /outside\.example/.test(s)), `must ask with real outside.example site, got: ${JSON.stringify(btnPermSummaries)}`);
    assert.ok(receivedUploads.some((u) => u.url === 'http://outside.example/upload-btn' && u.body === 'alpha-bytes'), 'outside server must receive file after chooser approval');

    // 3. Ask mode (Bug 3): formaction outside localhost -> asks with outside site
    let faAsked = false;
    const faRes = await runWithSession({
      mode: 'ask',
      target: '#faIn',
      onPerm: (agent, p) => {
        faAsked = true;
        assert.match(p.summary || '', /outside\.example/);
        answerPermission(agent, p.reqId, 'allow');
      },
    });
    assert.equal(faAsked, true);
    assert.equal(faRes.toolResults[0].is_error, undefined);

    // 4. Full Auto (yolo) mode still asks for outside upload (both direct and via chooser button)
    let yoloAsked = false;
    const yoloRes = await runWithSession({
      mode: 'yolo',
      target: '#directIn',
      onPerm: (agent, p) => {
        yoloAsked = true;
        answerPermission(agent, p.reqId, 'allow');
      },
    });
    assert.equal(yoloAsked, true);
    assert.equal(yoloRes.toolResults[0].is_error, undefined);

    receivedUploads.length = 0;
    let yoloBtnAsked = false;
    const yoloBtnDeny = await runWithSession({
      mode: 'yolo',
      target: 'Pick outside',
      onPerm: (agent, p) => {
        yoloBtnAsked = true;
        assert.match(p.summary || '', /outside\.example/);
        answerPermission(agent, p.reqId, 'deny');
      },
    });
    assert.equal(yoloBtnAsked, true, 'yolo mode must still ask after chooser opens outside-form input');
    assert.equal(yoloBtnDeny.toolResults[0].is_error, true);
    assert.equal(receivedUploads.length, 0, 'denied chooser upload must not send file');

    // 5. Plan & Review modes refuse without asking
    for (const m of ['plan', 'review']) {
      let asked = false;
      const r = await runWithSession({ mode: m, target: '#directIn', onPerm: () => { asked = true; } });
      assert.equal(asked, false);
      assert.equal(r.toolResults[0].is_error, true, `${m} must refuse upload`);
    }

    // 6. Scheduled, background, and headless (noChat) runs refuse without asking
    for (const extra of [{ dataExtra: { scheduleId: 'sched-1' } }, { dataExtra: { isBackground: true } }, { depsExtra: { noChat: true } }]) {
      let asked = false;
      const r = await runWithSession({ mode: 'ask', target: '#directIn', ...extra, onPerm: () => { asked = true; } });
      assert.equal(asked, false);
      assert.equal(r.toolResults[0].is_error, true);
    }

    // 7. Switching to Full Auto while waiting denies instead of approving
    receivedUploads.length = 0;
    const switchRes = await runWithSession({
      mode: 'ask',
      target: '#directIn',
      onPerm: (agent) => { setTimeout(() => agent.skipPendingApprovals(), 10); },
    });
    assert.equal(switchRes.toolResults[0].is_error, true, 'switching to full auto while waiting must deny');
    assert.equal(receivedUploads.length, 0);

    // 8. <base href="http://outside.example/"> with relative action, relative formaction, and outside-form button
    await browser.act(proj, { action: 'open', url: baseUrl + '/base-href' });
    for (const [label, target, expectedRe] of [
      ['base relative action', '#baseRelIn', /outside\.example/],
      ['base relative formaction', '#baseFaIn', /outside\.example/],
      ['base chooser button', 'Pick base outside', /outside\.example/],
      ['unparseable action', '#badActIn', /http:\/\/\[invalid/],
    ]) {
      let asked = false;
      const r = await runWithSession({
        mode: 'yolo',
        target,
        onPerm: (agent, p) => {
          asked = true;
          assert.match(p.summary || '', expectedRe, `${label} must show expected target`);
          answerPermission(agent, p.reqId, 'allow');
        },
      });
      assert.equal(asked, true, `${label} must ask in yolo mode`);
      assert.equal(r.toolResults[0].is_error, undefined, `${label} failed: ${r.toolResults[0].content}`);
    }
  } finally {
    providers.callModel = origCallModel;
    for (const a of agents) a.dispose();
    await browser.closeKey(proj);
    srv.close();
    fs.rmSync(proj, { recursive: true, force: true });
  }
});

test('browser: download saves into project only after asking with name and size, and enforces path, size, and mode gates', async (t) => {
  if (!browser.available()) return t.skip('playwright-core not installed');
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const providers = require('../src/main/providers');
  const tools = require('../src/main/tools');
  const { AgentSession } = require('../src/main/agent');
  const { answerPermission } = require('../src/main/approval-gates');

  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-dl-'));
  const srv = http.createServer((req, res) => {
    if (req.url === '/file') {
      res.writeHead(200, {
        'content-type': 'text/plain',
        'content-disposition': 'attachment; filename="report.txt"',
      });
      return res.end('hello-report!');
    }
    if (req.url === '/huge') {
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-disposition': 'attachment; filename="huge.bin"',
      });
      return res.end(Buffer.alloc(26 * 1024 * 1024, 65));
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!doctype html><title>Download Test</title><body>
      <a id="dl" href="/file" download="report.txt">Download Report</a>
      <a id="dlHuge" href="/huge" download="huge.bin">Download Huge</a>
      <a href="data:text/plain,picture" download="p.png">Save Picture</a>
      <a href="http://outside.example/file">Away</a>
    </body>`);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${srv.address().port}`;
  const origCallModel = providers.callModel;
  const agents = [];
  try {
    try { await browser.act(proj, { action: 'open', url: baseUrl + '/' }); }
    catch (e) { if (/No browser could be started/.test(e.message)) return t.skip(e.message); throw e; }

    // 1. Unsafe paths rejected in prepare()
    await assert.rejects(tools.prepare({ root: proj }, 'browser', { action: 'download', target: 'Download Report', path: '../evil.txt' }), /outside the project/i);
    await assert.rejects(tools.prepare({ root: proj }, 'browser', { action: 'download', target: 'Download Report', path: '.env' }), /protected path/i);
    await assert.rejects(tools.prepare({ root: proj }, 'browser', { action: 'download', target: 'Download Report', path: '.git/config' }), /protected path/i);

    const runWithSession = async ({ mode, dataExtra = {}, depsExtra = {}, input, onPerm }) => {
      let step = 0;
      providers.callModel = async () => {
        if (step++ === 0) {
          return {
            content: [{ type: 'tool_use', id: `d-${step}`, name: 'browser', input }],
            model: 'fake', stop_reason: 'tool_use', usage: {},
          };
        }
        return { content: [{ type: 'text', text: 'done' }], model: 'fake', stop_reason: 'end_turn', usage: {} };
      };
      const data = {
        id: 'c-dl', title: 'Download', projectDir: proj, mode,
        messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {},
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0 },
        ...dataExtra,
      };
      let agent;
      agent = new AgentSession(data, {
        send: (_id, type, p) => { if (type === 'permission' && onPerm) onPerm(agent, p); },
        save: () => {},
        getSettings: () => ({ autoVerify: false, completionAudit: false, evidenceCheck: false, uiCheck: false }),
        getApiKey: () => 'x',
        getGeminiKey: () => null,
        ...depsExtra,
      });
      agents.push(agent);
      await agent.send('download file', { model: 'claude-opus-5-5', effort: 'low', mode });
      return data.messages
        .filter((m) => m.role === 'user' && Array.isArray(m.content))
        .flatMap((m) => m.content)
        .filter((b) => b.type === 'tool_result');
    };

    // 2. Ask mode: shows name & size, refuses 'always', saves on 'allow'
    const askRes = await runWithSession({
      mode: 'ask',
      input: { action: 'download', target: 'Download Report' },
      onPerm: (agent, p) => {
        assert.match(p.summary || '', /report\.txt/);
        assert.match(p.summary || '', /13 B/);
        assert.equal(answerPermission(agent, p.reqId, 'always'), false);
        assert.equal(answerPermission(agent, p.reqId, 'allow'), true);
      },
    });
    assert.equal(askRes[0].is_error, undefined, `askRes failed: ${askRes[0].content}`);
    assert.equal(fs.readFileSync(path.join(proj, 'report.txt'), 'utf8'), 'hello-report!');

    // 3. Deny does not save
    const denyRes = await runWithSession({
      mode: 'ask',
      input: { action: 'download', target: 'Download Report', path: 'downloads/denied.txt' },
      onPerm: (agent, p) => {
        assert.match(p.summary || '', /denied\.txt/);
        assert.match(p.summary || '', /13 B/);
        answerPermission(agent, p.reqId, 'deny');
      },
    });
    assert.equal(denyRes[0].is_error, true);
    assert.equal(fs.existsSync(path.join(proj, 'downloads', 'denied.txt')), false);

    // 4. Full Auto saves a new picture or data file from a page on this computer without asking; everything else is still asked
    const yolo = async (input) => {
      const asked = [];
      const r = await runWithSession({ mode: 'yolo', input: { action: 'download', ...input }, onPerm: (agent, p) => { asked.push(p.summary || ''); answerPermission(agent, p.reqId, 'deny'); } });
      return { asked, error: r[0].is_error, content: String(r[0].content) };
    };
    const custom = await yolo({ target: 'Download Report', path: 'downloads/custom.txt' });
    assert.deepEqual([custom.asked, custom.error], [[], undefined], custom.content);
    assert.equal(fs.readFileSync(path.join(proj, 'downloads', 'custom.txt'), 'utf8'), 'hello-report!');
    // a picture the page made itself, with the full path of the project in front: into the project, not into a folder "C_"
    const made = await yolo({ target: 'Save Picture', path: path.join(proj, 'pics', 'plate.png') });
    assert.deepEqual([made.asked, made.error], [[], undefined], made.content);
    assert.equal(fs.readFileSync(path.join(proj, 'pics', 'plate.png'), 'utf8'), 'picture');
    // still asked: a file that is there already, a program, settings, notes, a hidden folder
    for (const file of ['downloads/custom.txt', 'run.cmd', 'package.json', 'AGENTS.md', '.vscode/a.txt']) {
      const full = path.join(proj, file);
      const now = () => fs.existsSync(full) && fs.readFileSync(full, 'utf8');
      const before = now();
      const r = await yolo({ target: 'Download Report', path: file });
      assert.equal(r.asked.length, 1, `${file} must be asked: ${r.content}`);
      assert.match(r.asked[0], /13 B/);
      assert.equal(r.error, true);
      assert.equal(now(), before);
    }
    // still asked: a local link that leads to another site, and a page from outside that makes the picture itself
    const s = browser.sessionFor(proj);
    await s.page.context().route('http://outside.example/**', (route) => route.fulfill(route.request().url().endsWith('/file')
      ? { status: 200, contentType: 'text/plain', headers: { 'content-disposition': 'attachment; filename="away.txt"' }, body: 'from outside' }
      : { status: 200, contentType: 'text/html', body: '<a href="data:text/plain,picture" download="p.png">Save Picture</a>' }));
    const away = await yolo({ target: 'Away', path: 'away.txt' });
    assert.deepEqual([away.asked.length, away.error], [1, true], away.content);
    assert.match(away.asked[0], /outside\.example/);
    await s.page.goto('http://outside.example/');
    const outside = await yolo({ target: 'Save Picture', path: 'outside.png' });
    assert.deepEqual([outside.asked.length, outside.error], [1, true], outside.content);
    assert.equal(fs.existsSync(path.join(proj, 'outside.png')), false);
    await s.page.goto(baseUrl + '/');

    // 5. >25 MB download is refused without asking or saving
    let hugeAsked = false;
    const hugeRes = await runWithSession({
      mode: 'ask',
      input: { action: 'download', target: 'Download Huge' },
      onPerm: () => { hugeAsked = true; },
    });
    assert.equal(hugeAsked, false);
    assert.equal(hugeRes[0].is_error, true);
    assert.match(String(hugeRes[0].content), /25 MB limit/i);
    assert.equal(fs.existsSync(path.join(proj, 'huge.bin')), false);

    // 6. Plan, review, scheduled, background, headless refuse without asking
    for (const cfg of [
      { mode: 'plan' }, { mode: 'review' },
      { mode: 'ask', dataExtra: { scheduleId: 's1' } },
      { mode: 'ask', dataExtra: { isBackground: true } },
      { mode: 'ask', depsExtra: { noChat: true } },
    ]) {
      let asked = false;
      const r = await runWithSession({ ...cfg, input: { action: 'download', target: 'Download Report', path: 'blocked.txt' }, onPerm: () => { asked = true; } });
      assert.equal(asked, false);
      assert.equal(r[0].is_error, true);
      assert.equal(fs.existsSync(path.join(proj, 'blocked.txt')), false);
    }

    // 7. Switching to Full Auto while waiting denies instead of saving
    const switchRes = await runWithSession({
      mode: 'ask',
      input: { action: 'download', target: 'Download Report', path: 'switched.txt' },
      onPerm: (agent) => { setTimeout(() => agent.skipPendingApprovals(), 10); },
    });
    assert.equal(switchRes[0].is_error, true);
    assert.equal(fs.existsSync(path.join(proj, 'switched.txt')), false);
  } finally {
    providers.callModel = origCallModel;
    for (const a of agents) a.dispose();
    await browser.closeKey(proj);
    srv.close();
    fs.rmSync(proj, { recursive: true, force: true });
  }
});

test('browser: download enforces host approval, page vs file, streaming size limit, overwrite/checkpoint, executable warning, and path rules', { timeout: 30_000 }, async (t) => {
  if (!browser.available()) return t.skip('playwright-core not installed');
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const providers = require('../src/main/providers');
  const tools = require('../src/main/tools');
  const { AgentSession } = require('../src/main/agent');
  const { answerPermission } = require('../src/main/approval-gates');

  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-dl2-'));
  fs.writeFileSync(path.join(proj, 'app.js'), 'console.log("orig");');
  let outsideHits = 0;
  let endlessDestroyed = false;
  let fastSentMb = 0;

  const srv = http.createServer((req, res) => {
    if (req.url === '/page') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end('<!doctype html><title>Just a Page</title><body><p>Not a file</p></body>');
    }
    if (req.url === '/app.js') {
      res.writeHead(200, { 'content-type': 'application/javascript', 'content-disposition': 'attachment; filename="app.js"' });
      return res.end('console.log("replaced");');
    }
    if (req.url === '/run.exe') {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="run.exe"' });
      return res.end('MZ-fake');
    }
    if (req.url === '/endless') {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="endless.bin"' });
      const chunk = Buffer.alloc(1024 * 1024, 66); // 1 MB
      let sent = 0;
      const iv = setInterval(() => {
        if (res.destroyed || sent >= 40) { clearInterval(iv); res.end(); return; }
        sent++;
        res.write(chunk);
      }, 25);
      res.on('close', () => { endlessDestroyed = true; clearInterval(iv); });
      return;
    }
    if (req.url === '/endless-fast') {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="fast.bin"' });
      const chunk = Buffer.alloc(1024 * 1024, 67);
      const iv = setInterval(() => {
        if (res.destroyed) { clearInterval(iv); return; }
        fastSentMb++;
        res.write(chunk);
      }, 20);
      res.on('close', () => { clearInterval(iv); });
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!doctype html><title>DL2</title><body>
      <a id="dlEndless" href="/endless" download="endless.bin">Endless</a>
      <a id="dlExe" href="/run.exe" download="run.exe">Exe</a>
      <a id="dlApp" href="/app.js" download="app.js">App</a>
    </body>`);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${srv.address().port}`;
  const origCallModel = providers.callModel;
  const agents = [];
  try {
    try { await browser.act(proj, { action: 'open', url: baseUrl + '/' }); }
    catch (e) { if (/No browser could be started/.test(e.message)) return t.skip(e.message); throw e; }

    const s = browser.sessionFor(proj);
    await s.page.context().route('http://outside.example/**', (route) => {
      outsideHits++;
      return route.fulfill({ status: 200, contentType: 'text/plain', body: 'ok' });
    });

    // Bug 6: trailing dots/spaces, 8.3 short names, Windows reserved names
    for (const bad of ['.env.', '.git./hooks/pre-commit', '.env ', 'GIT~1/config', 'CON', 'nul.txt']) {
      await assert.rejects(
        tools.prepare({ root: proj }, 'browser', { action: 'download', target: 'App', path: bad }),
        /protected|reserved|invalid|short/i,
        `must reject bad path: ${bad}`,
      );
    }

    const runWithSession = async ({ mode = 'ask', input, onPerm }) => {
      let step = 0;
      providers.callModel = async () => {
        if (step++ === 0) {
          return { content: [{ type: 'tool_use', id: `d2-${step}`, name: 'browser', input }], model: 'fake', stop_reason: 'tool_use', usage: {} };
        }
        return { content: [{ type: 'text', text: 'done' }], model: 'fake', stop_reason: 'end_turn', usage: {} };
      };
      const data = {
        id: 'c-dl2', title: 'DL2', projectDir: proj, mode,
        messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {},
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0 },
      };
      let agent;
      agent = new AgentSession(data, {
        send: (_id, type, p) => { if (type === 'permission' && onPerm) onPerm(agent, p); },
        save: () => {},
        getSettings: () => ({ autoVerify: false, completionAudit: false, evidenceCheck: false, uiCheck: false }),
        getApiKey: () => 'x',
        getGeminiKey: () => null,
      });
      agents.push(agent);
      await agent.send('dl', { model: 'claude-opus-5-5', effort: 'low', mode });
      return {
        data,
        results: data.messages.filter((m) => m.role === 'user' && Array.isArray(m.content)).flatMap((m) => m.content).filter((b) => b.type === 'tool_result'),
      };
    };

    // Bug 1: outside url in ask mode must ask BEFORE sending network request
    const denyOutside = await runWithSession({
      input: { action: 'download', url: 'http://outside.example/f?data=SECRET' },
      onPerm: (agent, p) => { answerPermission(agent, p.reqId, 'deny'); },
    });
    assert.equal(denyOutside.results[0].is_error, true);
    assert.equal(outsideHits, 0, 'must not hit outside.example before host approval');

    // Bug 2: url that is a normal HTML page must not navigate user's page and must say it is a page
    const beforeUrl = s.page.url();
    const pageRes = await runWithSession({
      mode: 'yolo',
      input: { action: 'download', url: baseUrl + '/page' },
      onPerm: () => {},
    });
    assert.equal(pageRes.results[0].is_error, true);
    assert.match(String(pageRes.results[0].content), /page, not a.*file|web page/i);
    assert.equal(s.page.url(), beforeUrl, 'user page must not navigate');

    // Bug 3: endless stream >25 MB cancels while arriving without waiting for full stream
    const endlessRes = await runWithSession({
      input: { action: 'download', target: 'Endless' },
      onPerm: () => {},
    });
    assert.equal(endlessRes.results[0].is_error, true);
    assert.match(String(endlessRes.results[0].content), /25 MB/i);
    assert.equal(endlessDestroyed, true, 'endless download stream must be aborted');

    // Truly endless URL stream (no 40MB cap) must abort quickly well below 100 MB, not wait for 30s timeout
    const t0 = Date.now();
    const fastRes = await runWithSession({
      mode: 'yolo',
      input: { action: 'download', url: baseUrl + '/endless-fast' },
      onPerm: () => {},
    });
    const elapsed = Date.now() - t0;
    assert.equal(fastRes.results[0].is_error, true);
    assert.match(String(fastRes.results[0].content), /25 MB/i);
    assert.ok(fastSentMb < 80, `server sent ${fastSentMb} MB before abort`);
    assert.ok(elapsed < 10_000, `aborted in ${elapsed} ms`);
    assert.equal(fs.existsSync(path.join(proj, 'fast.bin')), false, 'partial file must not remain in project');

    // Bug 4: overwriting app.js shows "Replaces app.js", records in changes, supports rewind, and stops if destination changes while waiting
    const ovRes = await runWithSession({
      input: { action: 'download', target: 'App', path: 'app.js' },
      onPerm: (agent, p) => {
        assert.match(p.summary || '', /Replaces app\.js/);
        answerPermission(agent, p.reqId, 'allow');
      },
    });
    assert.equal(ovRes.results[0].is_error, undefined);
    assert.equal(fs.readFileSync(path.join(proj, 'app.js'), 'utf8'), 'console.log("replaced");');
    assert.ok(ovRes.data.changes['app.js'], 'overwritten file must be tracked in session.data.changes');
    await agents[agents.length - 1].rewind(0);
    assert.equal(fs.readFileSync(path.join(proj, 'app.js'), 'utf8'), 'console.log("orig");', 'rewind must restore original app.js');

    const destChangedRes = await runWithSession({
      input: { action: 'download', target: 'App', path: 'app.js' },
      onPerm: (agent, p) => {
        fs.writeFileSync(path.join(proj, 'app.js'), 'console.log("edited-while-waiting");');
        answerPermission(agent, p.reqId, 'allow');
      },
    });
    assert.equal(destChangedRes.results[0].is_error, true);
    assert.match(String(destChangedRes.results[0].content), /changed while waiting/i);
    assert.equal(fs.readFileSync(path.join(proj, 'app.js'), 'utf8'), 'console.log("edited-while-waiting");');

    // Bug 5: executable download warns it can run on the computer
    const exeRes = await runWithSession({
      input: { action: 'download', target: 'Exe' },
      onPerm: (agent, p) => {
        assert.match(`${p.summary || ''} ${p.reason || ''}`, /can run on (?:the|your) computer/i);
        answerPermission(agent, p.reqId, 'deny');
      },
    });
    assert.equal(exeRes.results[0].is_error, true);
  } finally {
    providers.callModel = origCallModel;
    for (const a of agents) a.dispose();
    await browser.closeKey(proj);
    srv.close();
    fs.rmSync(proj, { recursive: true, force: true });
  }
});

test('browser: multiple tabs isolate pop-up badge/limit, reuse blank tab, report 0 tabs on tabs, and sync active host for approvals', async (t) => {
  if (!browser.available()) return t.skip('playwright-core not installed');
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const tools = require('../src/main/tools');
  const { AgentSession } = require('../src/main/agent');
  const providers = require('../src/main/providers');

  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-tabs-'));
  const srvA = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    if (req.url === '/pop') return res.end('<!doctype html><title>Popup</title><body><p>Pop Body</p></body>');
    res.end('<!doctype html><title>Site A</title><body><button onclick="window.open(\'/pop\',\'p\')">Open Pop</button><p>Page A</p></body>');
  });
  const srvB = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!doctype html><title>Site B</title><body><p>Page B</p></body>');
  });
  await new Promise((r) => srvA.listen(0, '127.0.0.1', r));
  await new Promise((r) => srvB.listen(0, '127.0.0.1', r));
  const urlA = `http://127.0.0.1:${srvA.address().port}`;
  const urlB = `http://127.0.0.1:${srvB.address().port}`;
  const hostA = `127.0.0.1:${srvA.address().port}`;
  const hostB = `127.0.0.1:${srvB.address().port}`;
  const origCallModel = providers.callModel;
  const agents = [];
  try {
    // Bug 2: new_tab in fresh session reuses initial about:blank (no extra empty tab)
    try { await browser.act(proj, { action: 'new_tab', url: urlA + '/' }); }
    catch (e) { if (/No browser could be started/.test(e.message)) return t.skip(e.message); throw e; }

    const tFresh = await browser.act(proj, { action: 'tabs' });
    assert.match(tFresh.text, /Open tabs \(1\)/, `fresh new_tab must reuse about:blank, got:\n${tFresh.text}`);

    // Bug 1: 9 plain tabs do not show Pop-up badge and do not count against MAX_POPUPS (8)
    await browser.act(proj, { action: 'new_tab', url: urlB + '/' });
    for (let i = 3; i <= 9; i++) await browser.act(proj, { action: 'new_tab', url: urlA + '/' });
    const fTab9 = await browser.frame(proj);
    assert.equal(fTab9.isPopup, false, 'plain tab must not have Pop-up badge');

    const popRes = await browser.act(proj, { action: 'click', target: 'Open Pop' });
    assert.match(popRes.text, /Pop Body/, 'real pop-up must not be blocked by 9 plain tabs');
    const fPop = await browser.frame(proj);
    assert.equal(fPop.isPopup, true, 'real pop-up must have Pop-up badge');
    await browser.act(proj, { action: 'close_tab' }); // close pop-up

    // Close extra tabs down to 2 (tab 1 = Site A, tab 2 = Site B)
    for (let i = 9; i >= 3; i--) await browser.act(proj, { action: 'close_tab', tab: i });

    // Bug 4: after switch_tab and close_tab, active host (not last opened hostB) is used for permKey & "the page on ..."
    await browser.act(proj, { action: 'switch_tab', tab: 1 });
    const prepSwitched = await tools.prepare({ root: proj }, 'browser', { action: 'read' });
    assert.equal(prepSwitched.permKey, `browser:${hostA}`, 'switch_tab must update active host for permKey');
    const readSwitched = await prepSwitched.run();
    assert.match(readSwitched.text, new RegExp(`the page on ${hostA}`), 'switch_tab must update "the page on ..."');

    // Switch to tab 2 (Site B), then close_tab -> returns to tab 1 (Site A)
    await browser.act(proj, { action: 'switch_tab', tab: 2 });
    const prepTab2 = await tools.prepare({ root: proj }, 'browser', { action: 'read' });
    assert.equal(prepTab2.permKey, `browser:${hostB}`);
    await browser.act(proj, { action: 'close_tab' });

    // Verify with real AgentSession that permKey / "the page on ..." uses Site A after close_tab
    let step = 0;
    providers.callModel = async () => {
      if (step++ === 0) return { content: [{ type: 'tool_use', id: 'r1', name: 'browser', input: { action: 'read' } }], model: 'fake', stop_reason: 'tool_use', usage: {} };
      return { content: [{ type: 'text', text: 'done' }], model: 'fake', stop_reason: 'end_turn', usage: {} };
    };
    const data = { id: 'c-t4', title: 'Tabs', projectDir: proj, mode: 'yolo', messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {}, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0 } };
    const agent = new AgentSession(data, { send: () => {}, save: () => {}, getSettings: () => ({ autoVerify: false, completionAudit: false, evidenceCheck: false, uiCheck: false }), getApiKey: () => 'x', getGeminiKey: () => null });
    agents.push(agent);
    await agent.send('read active tab', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
    const readRes = data.messages.filter((m) => m.role === 'user' && Array.isArray(m.content)).flatMap((m) => m.content).find((b) => b.type === 'tool_result');
    assert.match(String(readRes.content), new RegExp(`the page on ${hostA}`), 'close_tab must sync active host to Site A');

    // Bug 3: closing last tab -> "tabs" reports no open tabs (does not open a blank page)
    await browser.act(proj, { action: 'close_tab' });
    const tEmpty = await browser.act(proj, { action: 'tabs' });
    assert.match(tEmpty.text, /No open tabs/i, `tabs after closing last tab must say no open tabs, got:\n${tEmpty.text}`);
  } finally {
    providers.callModel = origCallModel;
    for (const a of agents) a.dispose();
    await browser.closeKey(proj);
    srvA.close();
    srvB.close();
    fs.rmSync(proj, { recursive: true, force: true });
  }
});

test('browser: the text that is named exactly is used, not a button that only contains it', { timeout: 60_000 }, async (t) => {
  if (!browser.available()) return t.skip('playwright-core not installed');
  const srv = http.createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><title>x</title><ul><li>
    <span ondblclick="this.textContent='editing'">Buy milk</span><button aria-label="Delete: Buy milk" onclick="this.closest('li').remove()">x</button></li></ul>
    <button onclick="this.textContent='sent'">Send the order</button>`));
  await new Promise((r) => srv.listen(0, '127.0.0.1', () => r()));
  const key = `exact-${process.pid}`;
  t.after(() => { srv.close(); return browser.act(key, { action: 'close' }); });
  try { await browser.act(key, { action: 'open', url: `http://127.0.0.1:${/** @type {any} */ (srv.address()).port}/` }); } catch (e) { if (/No browser/.test(e.message)) return t.skip(e.message); throw e; }
  const r = await browser.act(key, { action: 'double_click', target: 'Buy milk' });
  assert.match(r.text, /editing/, 'the item was double-clicked, not deleted');
  assert.doesNotMatch(r.text, /was not found by that exact name/);
  const send = await browser.act(key, { action: 'click', target: 'order' });
  assert.match(send.text, /sent/);
  assert.match(send.text, /"order" was not found by that exact name; the control "send the order" was used/);
  assert.doesNotMatch((await browser.act(key, { action: 'read' })).text, /was not found by that exact name/);
});

test('browser: the live preview leaves a page the agent opened itself where it is', { timeout: 60_000 }, async (t) => {
  if (!browser.available()) return t.skip('playwright-core not installed');
  let loads = 0;
  const own = http.createServer((req, res) => { if (req.url === '/') loads++; res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>own</title>own'); });
  const preview = http.createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>preview</title>preview'));
  for (const s of [own, preview]) await new Promise((r) => s.listen(0, '127.0.0.1', () => r()));
  const url = (s) => `http://127.0.0.1:${/** @type {any} */ (s.address()).port}/`, key = `preview-${process.pid}`;
  t.after(() => { own.close(); preview.close(); return browser.act(key, { action: 'close' }); });
  try { await browser.previewSync(key, url(preview)); await browser.act(key, { action: 'read' }); } catch (e) { if (/No browser/.test(e.message)) return t.skip(e.message); throw e; }
  assert.match((await browser.act(key, { action: 'read' })).text, /preview/, 'an empty browser shows the preview');
  await browser.act(key, { action: 'open', url: url(own) });
  await browser.previewSync(key, url(preview), { reload: true });
  assert.equal((await browser.act(key, { action: 'read' })).url, url(own));
  assert.equal(loads, 2, 'it was loaded again to show the edit');
});

test('browser: gotoExplicit backs off when waitForLoadState resolves immediately during an interrupting navigation', async () => {
  const s = browser.sessionFor('goto-retry-test');
  const start = Date.now();
  let calls = 0;
  const fakePage = {
    async goto(url) {
      calls++;
      if (Date.now() - start < 100) {
        throw new Error(`page.goto: Navigation to "${url}" is interrupted by another navigation to "${url}"`);
      }
      return { ok: true };
    },
    async waitForLoadState() { /* resolves immediately in 0ms */ },
    async waitForURL() {},
  };
  const res = await s.gotoExplicit(fakePage, 'http://127.0.0.1:4321/index.html');
  assert.deepEqual(res, { ok: true });
  assert.ok(calls >= 2);
});

// Seen once in a full test run with a busy processor: neither kind of film could be opened, and the user got an error.
test('a film that could not be made is tried once more in a fresh page', async () => {
  const { record } = require('../src/main/browser-video');
  const play = async (fails) => {
    let pages = 0;
    const cdp = { on: (_name, take) => take({ data: 'AAAA', sessionId: 1 }), send: async () => {}, detach: async () => {} };
    const page = { context: () => ({ newCDPSession: async () => cdp }), viewportSize: () => ({ width: 100, height: 100 }) };
    const browser = { newContext: async () => ({ close: async () => {}, newPage: async () => ({ evaluate: async () => { if (++pages <= fails) throw new Error('This browser could not make a film that plays.'); return { ext: '.webm', data: 'QUJD', width: 160, height: 160 }; } }) }) };
    return { film: await record({ browser, page, seconds: 1 }).catch((e) => e), pages };
  };
  const once = await play(1), never = await play(9);
  assert.equal(String(once.film.data), 'ABC');
  assert.ok(never.film instanceof Error);
  assert.equal(never.pages, 2, 'not again and again');
});
