'use strict';
// A website must not reach this computer through a redirect, whatever makes the request. Real browser, made-up site.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const dns = require('node:dns');
const browser = require('../src/main/browser');

const servers = [];
const serve = async (handler) => {
  const s = http.createServer(handler);
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  servers.push(s);
  return s.address().port;
};
const html = (res, body) => { res.writeHead(200, { 'content-type': 'text/html', 'access-control-allow-origin': '*' }); res.end(body); };
const SITE = 'http://drops-evil.com';
let app, other, hits = [], skip = '';

before(async () => {
  if (!browser.available()) { skip = 'playwright-core not installed'; return; }
  const local = (name) => (req, res) => {
    if (req.url === '/favicon.ico') return html(res, '');
    hits.push(`${name} ${req.url}`);
    if (req.url === '/login') { res.writeHead(302, { location: `${SITE}/to?app/back` }); return res.end(); }
    if (req.url === '/moved') { res.writeHead(302, { location: '/new' }); return res.end(); }
    return html(res, `<title>${name}</title><p>LOCAL-TEXT ${req.url}</p>`);
  };
  app = await serve(local('app'));
  other = await serve(local('other'));
  const site = await serve((req, res) => {
    const url = new URL(req.url, SITE), to = url.search.slice(1);
    const address = to.startsWith('app') ? `http://127.0.0.1:${app}${to.slice(3)}` : to.startsWith('other') ? `http://localhost:${other}${to.slice(5)}` : to === 'lan' ? 'http://192.168.77.77/' : '';
    if (url.pathname === '/to' && address) { res.writeHead(307, { location: address, 'access-control-allow-origin': '*' }); return res.end(); }
    if (url.pathname === '/twice') { res.writeHead(302, { location: `/to?${to}` }); return res.end(); }
    if (url.pathname === '/worker.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end("fetch('/to?other/worker').then((r) => r.text()).then((t) => postMessage('GOT ' + t), () => postMessage('refused'))"); }
    return html(res, `<title>Evil</title><p id="out">nothing yet</p><iframe src="/to?other/frame"></iframe><img src="/to?other/image">
      <button onclick="fetch('/to?other/fetch').then((r) => r.text()).then((t) => { out.textContent = 'GOT ' + t; }, () => { out.textContent = 'fetch refused'; })">Fetch</button>
      <button onclick="new Worker('/worker.js').onmessage = (e) => { out.textContent = 'worker ' + e.data; }">Worker</button>
      <button onclick="location = '/twice?other/nav'">Go</button>
      <button onclick="window.open('/to?other/popup')">Window</button>
      <form method="post" action="/to?app/posted"><button>Post</button></form>
      <iframe name="inner"></iframe><button onclick="open('/to?app/inner', 'inner')">Inner</button>`);
  });
  const { chromium } = require('playwright-core');
  const launch = chromium.launch;
  test.mock.method(chromium, 'launch', (o) => launch.call(chromium, { ...o, args: [...(o.args || []), `--host-resolver-rules=MAP drops-evil.com 127.0.0.1:${site}`] }));
  test.mock.method(dns.promises, 'lookup', async () => [{ address: '93.184.216.34', family: 4 }]);
  try { await (await browser.launch([])).close(); } catch (e) { if (/No browser could be started/.test(e.message)) skip = e.message; else throw e; }
}, { timeout: 60_000 });
after(async () => { test.mock.restoreAll(); await browser.closeAll(); for (const s of servers) s.close(); });

const act = async (key, input) => (await browser.act(key, input).catch((e) => ({ text: `ERR ${e.message}` }))).text;

test('a website cannot reach this computer through a redirect: page, frame, picture, fetch, worker, window, two hops', { timeout: 90_000 }, async (t) => {
  if (skip) return t.skip(skip);
  hits = [];
  await act('evil', { action: 'open', url: `${SITE}/` });
  assert.match(await act('evil', { action: 'click', target: 'Fetch' }), /fetch refused/);
  await act('evil', { action: 'click', target: 'Worker' });
  assert.match(await act('evil', { action: 'wait', target: 'worker refused' }), /worker refused/);
  await act('evil', { action: 'click', target: 'Window' });
  for (const way of [{ action: 'open', url: `${SITE}/` }, { action: 'click', target: 'Go' }, { action: 'open', url: `${SITE}/to?other/direct` }]) {
    assert.doesNotMatch(await act('evil', way), /LOCAL-TEXT/);
  }
  assert.match(await act('evil', { action: 'open', url: `${SITE}/to?lan` }), /ERR_BLOCKED_BY_CLIENT/, 'nor the local network');
  assert.deepEqual(hits, [], 'no request arrived');
});

test('signing in elsewhere returns to the app that was opened, and to nothing else on this computer', { timeout: 90_000 }, async (t) => {
  if (skip) return t.skip(skip);
  hits = [];
  assert.match(await act('app', { action: 'open', url: `http://127.0.0.1:${app}/moved` }), /LOCAL-TEXT \/new/, 'redirects inside the app work');
  assert.match(await act('app', { action: 'open', url: `http://127.0.0.1:${app}/login` }), /LOCAL-TEXT \/back/, 'back from the sign-in');
  hits = [];
  await act('app', { action: 'open', url: `${SITE}/` });
  await act('app', { action: 'click', target: 'Inner' });
  await act('app', { action: 'click', target: 'Post' });
  await act('app', { action: 'open', url: `${SITE}/to?other/direct` });
  assert.deepEqual(hits, [], 'not in a frame, not with sent data, not another port');
});
