'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const dns = require('node:dns');
const logins = require('../src/main/browser-logins');
const browser = require('../src/main/browser');

after(async () => { await browser.closeAll(); logins.setVault(null); });

test('a site is the name its owner holds; this computer and shared hosts are no site', () => {
  const cases = { 'github.com': 'github.com', 'www.github.com': 'github.com', 'accounts.google.com': 'google.com', 'shop.daraz.com.bd': 'daraz.com.bd', 'a.b.co.uk': 'b.co.uk',
    'me.github.io': 'me.github.io', 'github.io': '', 'x.vercel.app': 'x.vercel.app', localhost: '', 'app.localhost': '', '127.0.0.1': '', '10.0.0.4': '', '::1': '', com: '', 'nas.local': '' };
  for (const [host, site] of Object.entries(cases)) assert.equal(logins.siteOf(host), site, host);
  const state = { cookies: [{ domain: '.github.com' }, { domain: 'evilgithub.com' }, { domain: 'github.com.evil.net' }], origins: [{ origin: 'https://gist.github.com' }, { origin: 'https://ads.net' }] };
  assert.deepEqual(logins.keepOnly(state, ['github.com']), { cookies: [{ domain: '.github.com' }], origins: [{ origin: 'https://gist.github.com' }] });
});

test('a sign-in comes back after the browser closed, only for the chosen site and project, and is gone when forgotten', { timeout: 90_000 }, async (t) => {
  if (!browser.available()) return t.skip('playwright-core not installed');
  const page = `<!doctype html><title>Shop</title><h1 id="who"></h1><label>Password <input type="password" id="p"></label><button onclick="document.cookie='sid=SECRET-COOKIE; path=/; max-age=9999';localStorage.setItem('tok','SECRET-TOKEN');show()">Sign in</button>
    <script>function show(){who.textContent=document.cookie.includes('sid=')&&localStorage.getItem('tok')?'Hello Ann':'Please sign in'} show()</script>`;
  const web = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(page); });
  await new Promise((r) => web.listen(0, '127.0.0.1', r));
  // Two made-up public names that lead to the server above.
  const { chromium } = require('playwright-core');
  const launch = chromium.launch;
  t.mock.method(chromium, 'launch', (o) => launch.call(chromium, { ...o, args: [...(o.args || []), `--host-resolver-rules=MAP drops-shop.com 127.0.0.1:${web.address().port},MAP drops-other.com 127.0.0.1:${web.address().port}`] }));
  t.mock.method(dns.promises, 'lookup', async () => [{ address: '93.184.216.34', family: 4 }]);
  const saved = new Map();
  logins.setVault({ get: async (k) => saved.get(k) || null, set: async (k, v) => { if (v) saved.set(k, structuredClone(v)); else saved.delete(k); } });
  const A = `logins-a-${process.pid}`, C = `logins-c-${process.pid}`;
  const open = async (key, host) => (await browser.act(key, { action: 'open', url: `http://${host}/` })).text;
  try {
    let text;
    try { text = await open(A, 'drops-other.com'); } catch (e) { if (/No browser could be started/.test(e.message)) return t.skip(e.message); throw e; }
    assert.match(text, /Please sign in/);
    await browser.act(A, { action: 'click', target: 'Sign in' });
    await open(A, 'drops-shop.com');
    text = (await browser.act(A, { action: 'fill', target: 'Password', value: 'hunter2-typed' })).text;
    assert.ok(!text.includes('hunter2-typed'), 'a typed password is not read back to the model');
    assert.match(text, /filled in, hidden/);
    await browser.act(A, { action: 'click', target: 'Sign in' });
    assert.equal(saved.size, 0, 'nothing is kept until the user says so');
    assert.deepEqual(await browser.loginInfo(A), { site: 'drops-shop.com', sites: [] });
    assert.deepEqual((await browser.rememberLogin(A, 'drops-shop.com', true)).sites, ['drops-shop.com']);
    await assert.rejects(browser.rememberLogin(A, 'localhost', true), /cannot be remembered/);
    await browser.closeKey(A);
    assert.ok(JSON.stringify(saved.get(A)).includes('SECRET-COOKIE') && !JSON.stringify(saved.get(A)).includes('drops-other'), 'only the chosen site is kept');

    text = await open(A, 'drops-shop.com');
    assert.match(text, /Hello Ann/, 'still signed in after closing');
    assert.match(text, /signed in here with their own account/);
    assert.ok(!/SECRET/.test(text), 'the model never sees the sign-in itself');
    assert.match(await open(A, 'drops-other.com'), /Please sign in/);
    assert.match(await open(C, 'drops-shop.com'), /Please sign in/, 'another project does not get it');

    await open(A, 'drops-shop.com');
    assert.deepEqual((await browser.rememberLogin(A, 'drops-shop.com', false)).sites, []);
    assert.equal(saved.size, 0);
    assert.match((await browser.act(A, { action: 'read' })).text, /Please sign in/, 'signed out at once');
    await browser.closeKey(A);
    assert.equal(saved.size, 0, 'closing does not bring it back');
  } finally { await browser.closeAll(); web.close(); }
});
