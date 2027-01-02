'use strict';
// DROPs on the phone: a small page that this computer serves to phones in the same Wi-Fi or the same Tailscale network.
// Off until the user switches it on. Who can open the page can do nothing with it: every request is locked with the key
// of a phone that was joined by the QR code on the screen of this computer, and the key itself never travels.
// A phone may write, look, stop and answer once. It cannot change settings, the mode of a chat, or allow something for always.
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const box = require('../phone/box');

const PORT = 47615, JOIN_MS = 5 * 60_000, MAX_BODY = 64 * 1024, MAX_PHONES = 8, MAX_WRONG = 20;
const PAGE = { '/': ['index.html', 'text/html; charset=utf-8'], '/box.js': ['box.js', 'text/javascript; charset=utf-8'], '/phone.js': ['phone.js', 'text/javascript; charset=utf-8'] };
const HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" };

const plain = (ip) => String(ip || '').replace(/^::ffff:/, '');
const isTailscale = (ip) => { const [a, b] = plain(ip).split('.').map(Number); return a === 100 && b >= 64 && b < 128; };
/** Addresses that cannot come from the open internet. */
function isNear(ip) {
  const p = plain(ip), [a, b] = p.split('.').map(Number);
  return p === '::1' || a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b < 32) || isTailscale(p);
}

/** Where a phone reaches this computer: Tailscale first (works from everywhere), then Wi-Fi and cable; never the nets of Docker and the like. */
function addresses(nets = os.networkInterfaces()) {
  const all = [];
  for (const [name, list] of Object.entries(nets)) {
    if (/vEthernet|WSL|docker|virtual|vmware|vbox|hyper-?v|^br-|^veth/i.test(name)) continue;
    for (const n of list || []) if (n.family === 'IPv4' && !n.internal && isNear(n.address)) all.push({ ip: n.address, kind: isTailscale(n.address) ? 'tailscale' : 'home' });
  }
  return all.sort((a, b) => Number(b.kind === 'tailscale') - Number(a.kind === 'tailscale'));
}

/** What one chat shows on a phone: words of the user and of DROPs, no tool output. */
function chatLines(messages = [], most = 40) {
  const out = [];
  for (const m of messages) {
    const blocks = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content || [];
    if (m.role === 'user') {
      if (blocks.some((b) => b.type === 'tool_result')) continue;
      const text = String(blocks.find((b) => b.type === 'text')?.text || '');
      if (text && !/^(?:\[DROPs|\[Untrusted hook output|Plan graph error: |Your previous tool call had malformed JSON|<mentioned_)/.test(text)) out.push({ who: 'you', text: text.replace(/^\[User steering\] /, '').slice(0, 6000) });
    } else if (m.role === 'assistant') {
      const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n\n').trim();
      if (text) out.push({ who: 'drops', text: text.slice(0, 12000) });
    }
  }
  return out.slice(-most);
}

class Remote {
  /**
   * @param {{ load: () => Promise<any[]>, save: (phones: any[]) => Promise<void>, acts: Record<string, (ask: any) => any>, onChange?: (what: string, phone?: any) => void, now?: () => number, near?: (ip: string) => boolean }} deps
   */
  constructor(deps) {
    this.deps = deps; this.now = deps.now || Date.now; this.near = deps.near || isNear;
    this.server = null; this.port = 0; this.phones = []; this.joining = null; this.run = ''; this.last = new Map(); this.wrong = new Map(); this.live = new Map();
  }

  async start(port = PORT, host = '0.0.0.0') {
    if (this.server) return this.status();
    this.phones = (await this.deps.load()) || []; this.run = crypto.randomBytes(9).toString('hex'); this.last.clear(); this.wrong.clear();
    const server = http.createServer((req, res) => { this.serve(req, res).catch(() => { if (!res.headersSent) res.writeHead(500, HEADERS); res.end(); }); });
    server.requestTimeout = 15_000; server.headersTimeout = 10_000; server.maxConnections = 60;
    await new Promise((resolve, reject) => { server.once('error', (e) => reject(/** @type {any} */ (e).code === 'EADDRINUSE' ? new Error(`Another program already uses port ${port}. Is a second DROPs open?`) : e)); server.listen(port, host, () => resolve(undefined)); });
    this.server = server; this.port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
    return this.status();
  }

  async stop() {
    const server = this.server; this.server = null; this.port = 0; this.joining = null;
    if (server) { server.closeAllConnections?.(); await new Promise((r) => server.close(() => r(undefined))); }
  }

  status() {
    return { on: !!this.server, port: this.port, addresses: addresses(), phones: this.phones.map(({ id, name, at, seen }) => ({ id, name, at, seen })), joining: !!this.joining && this.joining.until > this.now() };
  }

  /** A key for one phone and five minutes. It stands behind the # of the address, which browsers never send. */
  join(ip = addresses()[0]?.ip) {
    if (!this.server) throw new Error('Switch the phone page on first.');
    if (!ip) throw new Error('This computer is in no network that a phone could reach. Connect it to your Wi-Fi.');
    if (this.phones.length >= MAX_PHONES) throw new Error(`${MAX_PHONES} phones are joined already. Remove one first.`);
    const key = box.random(32); this.joining = { key, until: this.now() + JOIN_MS };
    const url = `http://${ip}:${this.port}/#p=${box.toText(key)}`;
    return { url, svg: require('./qr').qrSvg(url), until: this.joining.until };
  }

  async remove(id) { this.phones = this.phones.filter((p) => p.id !== id); this.last.delete(id); await this.deps.save(this.phones); this.deps.onChange?.('removed'); }

  /** Keeps what a chat is doing right now. */
  track(sessionId, type, p = {}) {
    if (!this.server) return;
    let s = this.live.get(sessionId); if (!s) this.live.set(sessionId, s = { step: '', text: '', asks: new Map(), picture: null });
    if (type === 'turn-start') { s.step = ''; s.text = ''; }
    else if (type === 'block-start' && p.blockType === 'text') s.text = '';
    else if (type === 'text-delta') s.text = (s.text + (p.text || '')).slice(-12000);
    else if (type === 'tool-start') s.step = `${p.name || ''}${p.summary ? `: ${p.summary}` : ''}`.slice(0, 300);
    else if (type === 'tool-end') { const source = (p.images || []).at(-1)?.source; if (source?.data) s.picture = { data: source.data, type: source.media_type || 'image/png' }; }
    else if (type === 'question') s.asks.set(p.reqId, { id: p.reqId, kind: 'question', title: String(p.question || '').slice(0, 2000), options: (p.options || []).map((o) => String(o).slice(0, 300)) });
    else if (type === 'permission') s.asks.set(p.reqId, { id: p.reqId, kind: 'permission', title: String(p.approval?.title || p.summary || p.name || '').slice(0, 300), what: String(p.commandPreview || p.approval?.target || p.summary || '').slice(0, 2000), why: String(p.reason || '').slice(0, 500), danger: !!p.dangerous });
    else if (type === 'permission-expired') s.asks.delete(p.reqId);
    else if (type === 'done') { s.step = ''; s.text = ''; s.asks.clear(); }
  }
  now_(sessionId, waits = (_id) => true) { const s = this.live.get(sessionId); return { step: s?.step || '', text: s?.text || '', asks: [...(s?.asks.values() || [])].filter((a) => waits(a.id)), picture: !!s?.picture }; }
  picture(sessionId) { return this.live.get(sessionId)?.picture || null; }

  async serve(req, res) {
    const ip = plain(req.socket.remoteAddress), say = (code, /** @type {string | Buffer} */ body = '', type = 'text/plain; charset=utf-8') => { res.writeHead(code, { ...HEADERS, 'Content-Type': type }); res.end(body); };
    if (!this.near(ip)) { req.socket.destroy(); return; }
    const page = req.method === 'GET' && PAGE[req.url];
    if (page) return say(200, await fs.promises.readFile(path.join(__dirname, '..', 'phone', page[0])), page[1]);
    if (req.method !== 'POST' || req.url !== '/do') return say(404, 'Not found');
    const bad = this.wrong.get(ip); if (bad && bad.until > this.now() && bad.n >= MAX_WRONG) return say(429, 'Too many wrong tries. Wait a minute.');
    const parts = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > MAX_BODY) return say(413, 'Too long'); parts.push(c); }
    let ask; try { ask = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { return say(400, 'Not understood'); }
    const answer = await this.answer(String(ask?.id || ''), String(ask?.box || ''));
    if (answer === null) {
      const w = bad && bad.until > this.now() ? bad : { n: 0, until: this.now() + 60_000 }; w.n++; this.wrong.set(ip, w);
      return say(401, 'This phone is not joined');
    }
    return say(200, answer);
  }

  /** The locked answer, or null for a phone that is not joined or a text that was changed. */
  async answer(id, text) {
    if (id === 'join') return this.joinPhone(text);
    const phone = this.phones.find((p) => p.id === id); if (!phone) return null;
    const key = box.toBytes(phone.key), ask = box.open(key, 'ask', text); if (!ask) return null;
    // A copied request must not run twice: each carries the number of this start of DROPs and counts up.
    if (ask.run !== this.run || !(ask.n > (this.last.get(id) || 0))) return box.seal(key, 'say', { n: ask.n, run: this.run, last: this.last.get(id) || 0, again: true });
    this.last.set(id, ask.n); phone.seen = this.now();
    let value;
    try { const act = Object.hasOwn(this.deps.acts, String(ask.do)) ? this.deps.acts[ask.do] : null; value = act ? await act(ask) : { error: 'Not known.' }; } catch (e) { value = { error: e?.message || 'That did not work.' }; }
    if (!this.phones.includes(phone)) return null; // removed meanwhile
    return box.seal(key, 'say', { n: ask.n, run: this.run, value });
  }

  async joinPhone(text) {
    const j = this.joining; if (!j || j.until <= this.now()) return null;
    const ask = box.open(j.key, 'ask', text); if (!ask || typeof ask.key !== 'string' || box.toBytes(ask.key).length !== 32) return null;
    this.joining = null; // for one phone only
    const phone = { id: crypto.randomBytes(8).toString('hex'), key: ask.key, name: String(ask.name || 'Phone').replace(/[^\p{L}\p{N} .,()-]/gu, '').slice(0, 40) || 'Phone', at: this.now(), seen: this.now() };
    this.phones = [...this.phones, phone]; await this.deps.save(this.phones); this.deps.onChange?.('joined', phone);
    return box.seal(j.key, 'say', { id: phone.id, run: this.run });
  }
}

module.exports = { Remote, addresses, isNear, chatLines, PORT };
