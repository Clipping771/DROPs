// Local loopback bridge for the owner's own Chrome browser extension (A4). Off by default; per-site allowlist enforced.
const crypto = require('crypto');
const http = require('http');

class ChromeBridge {
  constructor() {
    this.server = null;
    this.port = 0;
    this.token = '';
    this.allowedOrigins = new Set();
    this.queue = [];
    this.pending = new Map();
    this.seq = 1;
  }

  allowSite(originOrUrl) {
    const origin = new URL(String(originOrUrl)).origin;
    if (!/^https?:$/i.test(new URL(origin).protocol)) throw new Error('Only http/https origins can be allowed.');
    this.allowedOrigins.add(origin);
    return origin;
  }

  revokeSite(originOrUrl) {
    const origin = new URL(String(originOrUrl)).origin;
    return this.allowedOrigins.delete(origin);
  }

  isSiteAllowed(originOrUrl) {
    try { return this.allowedOrigins.has(new URL(String(originOrUrl)).origin); } catch { return false; }
  }

  status() {
    return {
      running: Boolean(this.server),
      port: this.port,
      allowedSites: [...this.allowedOrigins],
    };
  }

  async start() {
    if (this.server) return { ...this.status(), token: this.token };
    this.token = crypto.randomBytes(24).toString('hex');
    this.server = http.createServer((req, res) => {
      if (req.headers['x-drops-token'] !== this.token) {
        res.writeHead(401, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: 'Unauthorized' }));
      }
      if (req.method === 'GET' && req.url === '/poll') {
        const next = this.queue.shift() || null;
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify(next));
      }
      if (req.method === 'POST' && req.url === '/result') {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
          try {
            const msg = JSON.parse(body || '{}');
            const waiter = this.pending.get(msg.id);
            if (waiter) {
              this.pending.delete(msg.id);
              waiter.resolve(msg.result);
            }
          } catch { /* ignore */ }
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((resolve) => this.server.listen(0, '127.0.0.1', () => resolve(undefined)));
    this.port = /** @type {import('net').AddressInfo} */ (this.server.address()).port;
    return { ...this.status(), token: this.token };
  }

  async stop() {
    if (!this.server) return { stopped: true };
    for (const w of this.pending.values()) w.reject(new Error('Chrome bridge stopped.'));
    this.pending.clear();
    this.queue = [];
    const srv = this.server;
    this.server = null;
    this.port = 0;
    await new Promise((resolve) => srv.close(() => resolve(undefined)));
    return { stopped: true };
  }

  /** Sends an action to the Chrome extension, strictly requiring the target site to be in allowedOrigins. */
  async sendAction(cmd, timeoutMs = 15000) {
    if (!this.server) throw new Error('Chrome bridge is not running.');
    if (!cmd?.url || !this.isSiteAllowed(cmd.url)) {
      throw new Error(`Site is not allowed for Chrome extension access: ${cmd?.url || '(missing url)'}`);
    }
    const id = `chr-${this.seq++}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Timed out waiting for Chrome extension response.'));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.queue.push({ ...cmd, id });
    });
  }
}

const defaultBridge = new ChromeBridge();
module.exports = { ChromeBridge, defaultBridge };
