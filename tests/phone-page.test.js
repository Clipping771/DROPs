'use strict';
// The phone page is a new way into the computer of the user: who is not joined by the QR code must get nothing.
const { test } = require('node:test'), assert = require('node:assert/strict'), crypto = require('node:crypto');
const box = require('../src/phone/box'), { Remote, addresses, isNear, chatLines } = require('../src/main/remote'), { qr } = require('../src/main/qr');

/** A phone as the page is one. */
class Phone {
  constructor(base) { this.base = base; this.key = box.random(32); this.n = 0; this.run = ''; }
  async post(id, text) { const r = await fetch(`${this.base}/do`, { method: 'POST', body: JSON.stringify({ id, box: text }) }); return { code: r.status, text: await r.text() }; }
  async join(url) { const k = box.toBytes(url.split('#p=')[1]), r = await this.post('join', box.seal(k, 'ask', { key: box.toText(this.key), name: 'Pixel <b>' })); if (r.code === 200) { const a = box.open(k, 'say', r.text); this.id = a.id; this.run = a.run; } return r.code; }
  sealed(ask) { return box.seal(this.key, 'ask', { ...ask, n: ++this.n, run: this.run }); }
  async do(ask) { const r = await this.post(this.id, this.sealed(ask)); return r.code === 200 ? box.open(this.key, 'say', r.text) : r.code; }
}
async function started(t, more = {}) {
  const did = []; let saved = [], time = 1e12; const clock = { add: (ms) => { time += ms; } };
  const remote = new Remote({ load: async () => saved, save: async (p) => { saved = structuredClone(p); }, acts: { send: (a) => { did.push(a.text); return { ok: true }; }, fail: () => { throw new Error('no such chat'); } }, now: () => time, ...more });
  await remote.start(0, '127.0.0.1'); t.after(() => remote.stop());
  return { remote, did, clock, base: `http://127.0.0.1:${remote.port}`, saved: () => saved };
}

test('the lock is the real SHA-256 and HMAC, hides the words and shows every change', () => {
  for (const n of [0, 55, 56, 64, 65, 1000]) { const d = crypto.randomBytes(n), k = crypto.randomBytes(32); assert.equal(Buffer.from(box.sha256(d)).toString('hex'), crypto.createHash('sha256').update(d).digest('hex')); assert.equal(Buffer.from(box.hmac(k, d)).toString('hex'), crypto.createHmac('sha256', k).update(d).digest('hex')); }
  const k = box.random(32), s = box.seal(k, 'ask', { text: 'গাড়ি ঠিক করো' }); assert.deepEqual(box.open(k, 'ask', s), { text: 'গাড়ি ঠিক করো' });
  assert.notEqual(box.seal(k, 'ask', 1), box.seal(k, 'ask', 1)); assert.equal(box.open(k, 'say', s), null, 'the other direction'); assert.equal(box.open(box.random(32), 'ask', s), null);
  const b = box.toBytes(s); for (const i of [0, 20, b.length - 1]) { const c = b.slice(); c[i] ^= 1; assert.equal(box.open(k, 'ask', box.toText(c)), null, `byte ${i}`); } assert.equal(box.open(k, 'ask', ''), null);
});

test('only a phone joined by the code gets in, the code works once and for five minutes, and a removed phone is out', async (t) => {
  const { remote, did, clock, base, saved } = await started(t), a = new Phone(base), b = new Phone(base);
  a.id = 'x'; assert.equal(await a.do({ do: 'send', text: 'hack' }), 401); assert.equal(await a.join('http://x/#p=' + box.toText(box.random(32))), 401, 'nobody is joining');
  const { url, svg } = remote.join('192.168.0.5'); assert.match(url, /^http:\/\/192\.168\.0\.5:\d+\/#p=/); assert.match(svg, /^<svg/);
  assert.equal(await b.join('http://x/#p=' + box.toText(box.random(32))), 401, 'a guessed code'); assert.equal(await a.join(url), 200); assert.equal(await b.join(url), 401, 'a photo of the code comes too late');
  assert.deepEqual((await a.do({ do: 'send', text: 'hi' })).value, { ok: true }); assert.deepEqual(did, ['hi']); assert.equal(saved()[0].name, 'Pixel b'); assert.ok(!JSON.stringify(remote.status()).includes(saved()[0].key), 'the window never gets the key');
  assert.match((await a.do({ do: 'fail' })).value.error, /no such chat/); for (const no of ['constructor', 'toString', 'settings']) assert.match((await a.do({ do: no })).value.error, /Not known/);
  const late = remote.join('10.0.0.2').url; clock.add(5 * 60_000 + 1); assert.equal(await b.join(late), 401, 'too late');
  await remote.remove(a.id); assert.equal(await a.do({ do: 'send', text: 'again' }), 401); assert.deepEqual(did, ['hi']); assert.deepEqual(saved(), []);
});

test('a copied request does not run twice, also after a new start; many wrong tries are stopped', async (t) => {
  const { remote, did, base, clock } = await started(t), a = new Phone(base); await a.join(remote.join('10.0.0.2').url);
  const copy = a.sealed({ do: 'send', text: 'pay' }); assert.equal((await a.post(a.id, copy)).code, 200); const second = box.open(a.key, 'say', (await a.post(a.id, copy)).text); assert.equal(second.again, true); assert.deepEqual(did, ['pay']);
  const port = remote.port; await remote.stop(); await assert.rejects(fetch(base)); await remote.start(port, '127.0.0.1'); const old = box.open(a.key, 'say', (await a.post(a.id, copy)).text); assert.equal(old.again, true); assert.deepEqual(did, ['pay']);
  a.run = old.run; a.n = old.last; await a.do({ do: 'send', text: 'after' }); assert.deepEqual(did, ['pay', 'after'], 'the phone goes on after a new start');
  let code; for (let i = 0; i < 22; i++) code = (await a.post('nobody', 'x')).code; assert.equal(code, 429); clock.add(61_000); assert.equal((await a.post('nobody', 'x')).code, 401);
});

test('the page comes only to near addresses, tells nothing about the chats, and long or odd requests are refused', async (t) => {
  const { base } = await started(t); const r = await fetch(base); assert.equal(r.status, 200); assert.match(r.headers.get('content-security-policy'), /default-src 'none'/); assert.equal(r.headers.get('access-control-allow-origin'), null);
  for (const p of ['/box.js', '/phone.js']) assert.equal((await fetch(base + p)).status, 200); for (const p of ['/../main/main.js', '/%2e%2e/main/store.js', '/settings.json', '/do']) assert.equal((await fetch(base + p)).status, 404, p);
  assert.equal((await fetch(`${base}/do`, { method: 'POST', body: 'x'.repeat(70_000) }).catch(() => ({ status: 413 }))).status, 413); assert.equal((await fetch(`${base}/do`, { method: 'POST', body: '{' })).status, 400);
  const far = await started(t, { near: () => false }); await assert.rejects(fetch(far.base));
  for (const ip of ['192.168.1.9', '10.1.1.1', '172.20.0.3', '100.100.1.1', '127.0.0.1', '::ffff:192.168.1.9']) assert.ok(isNear(ip), ip); for (const ip of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '192.169.0.1', '2001:db8::1', '']) assert.ok(!isNear(ip), ip);
  const v4 = (address) => [{ family: 'IPv4', internal: false, address }]; assert.deepEqual(addresses(/** @type {any} */ ({ 'Wi-Fi': v4('192.168.0.5'), 'vEthernet (WSL)': v4('172.20.0.1'), Tailscale: v4('100.90.1.2'), WAN: v4('81.2.3.4') })), [{ ip: '100.90.1.2', kind: 'tailscale' }, { ip: '192.168.0.5', kind: 'home' }]);
});

test('the phone sees words, the step, questions and the last picture, and no notes of DROPs', async (t) => {
  assert.deepEqual(chatLines([{ role: 'user', content: [{ type: 'text', text: 'make a game' }, { type: 'text', text: 'recipe' }] }, { role: 'assistant', content: [{ type: 'text', text: 'I start.' }, { type: 'tool_use', id: '1', name: 'x', input: {} }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: '1', content: 'secret' }] }, { role: 'user', content: '[DROPs retry] again' }, { role: 'assistant', content: 'Done.' }]), [{ who: 'you', text: 'make a game' }, { who: 'drops', text: 'I start.' }, { who: 'drops', text: 'Done.' }]);
  const { remote } = await started(t); remote.track('s', 'turn-start'); remote.track('s', 'tool-start', { name: 'bash', summary: 'npm test' }); remote.track('s', 'text-delta', { text: 'Half' }); remote.track('s', 'permission', { reqId: 'p', commandPreview: 'rm -r old', approval: { title: 'Delete a folder' }, dangerous: true }); remote.track('s', 'question', { reqId: 'q', question: 'Red?', options: ['Yes'] }); remote.track('s', 'tool-end', { images: [{ source: { data: 'AA', media_type: 'image/png' } }] });
  const now = remote.now_('s', (id) => id !== 'q'); assert.equal(now.step, 'bash: npm test'); assert.equal(now.text, 'Half'); assert.deepEqual(now.asks.map((a) => [a.title, a.what, a.danger]), [['Delete a folder', 'rm -r old', true]]); assert.equal(now.picture, true);
  remote.track('s', 'done'); assert.deepEqual(remote.now_('s').asks, []);
  const m = qr('http://192.168.0.105:47615/#p=abc'); assert.equal(m.length, 37); assert.ok(m.every((r) => r.every((v) => v === 0 || v === 1))); assert.throws(() => qr('x'.repeat(200)), /too long/);
});
