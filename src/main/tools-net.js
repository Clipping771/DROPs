// @ts-check
// Network SSRF protection for fetch_url: blocks localhost, LAN, cloud metadata, and DNS rebinding.
const dns = require('dns').promises;
const net = require('net');

const BLOCKED_NETS = new net.BlockList();
for (const [a, n] of /** @type {Array<[string, number]>} */ ([['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]])) BLOCKED_NETS.addSubnet(a, n, 'ipv4');
for (const [a, n] of /** @type {Array<[string, number]>} */ ([['::', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 32], ['2001:2::', 48], ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]])) BLOCKED_NETS.addSubnet(a, n, 'ipv6');
const V4_MAPPED_NET = new net.BlockList();
V4_MAPPED_NET.addSubnet('::ffff:0:0', 96, 'ipv6');

function expandIpv6Groups(ip) {
  const [head, tail] = ip.split('::');
  const h = head ? head.split(':').filter(Boolean) : [];
  const t = tail !== undefined ? (tail ? tail.split(':').filter(Boolean) : []) : null;
  const groups = t === null ? h : [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t];
  return groups.length === 8 ? groups.map((g) => parseInt(g, 16)) : null;
}

function isPrivateAddress(ip) {
  const raw = String(ip || '');
  const clean = raw.includes(':') ? raw.replace(/%.*$/, '') : raw;
  const v = net.isIP(clean);
  if (!v) return true;
  if (v === 6) {
    const mapped = clean.toLowerCase().match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    if (V4_MAPPED_NET.check(clean, 'ipv6')) {
      const g = expandIpv6Groups(clean);
      if (!g) return true;
      return isPrivateAddress(`${(g[6] >> 8) & 0xff}.${g[6] & 0xff}.${(g[7] >> 8) & 0xff}.${g[7] & 0xff}`);
    }
    return BLOCKED_NETS.check(clean, 'ipv6');
  }
  return BLOCKED_NETS.check(clean, 'ipv4');
}

async function assertPublicUrl(url) {
  const u = new URL(url);
  if (!/^https?:$/.test(u.protocol)) throw new Error('Only http(s) URLs are supported.');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true, verbatim: true });
  if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) {
    throw new Error(`fetch_url blocked: ${u.hostname} points to a local or private network address. To check a local dev server, run a command (for example curl) with the shell tool instead.`);
  }
}

const MAX_BODY = 20 * 1024 * 1024;
function guardedLookup(hostname, options, cb) {
  if (typeof options === 'function') { cb = options; options = {}; }
  dns.lookup(hostname, { all: true, verbatim: true }).then((addrs) => {
    if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) {
      return cb(new Error(`fetch_url blocked: ${hostname} points to a local or private network address.`));
    }
    if (options && options.all) cb(null, addrs);
    else cb(null, addrs[0].address, addrs[0].family);
  }, cb);
}

function pinnedGet(url, { signal = undefined, headers = {}, timeoutMs = 30000, maxBytes = MAX_BODY } = {}) {
  const u = new URL(url);
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    return Promise.reject(new Error('Only http(s) URLs are supported.'));
  }
  const cleanHost = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(cleanHost) && isPrivateAddress(cleanHost)) {
    return Promise.reject(new Error(`fetch_url blocked: ${u.hostname} points to a local or private network address.`));
  }
  const lib = u.protocol === 'https:' ? require('https') : require('http');
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    const req = lib.request(u, { method: 'GET', headers: { 'accept-encoding': 'gzip, deflate, br', ...headers }, lookup: guardedLookup, signal, timeout: signal ? undefined : timeoutMs }, (res) => {
      const enc = String(res.headers['content-encoding'] || '').toLowerCase();
      const zlib = require('zlib');
      const body = enc === 'gzip' ? res.pipe(zlib.createGunzip()) : enc === 'deflate' ? res.pipe(zlib.createInflate()) : enc === 'br' ? res.pipe(zlib.createBrotliDecompress()) : res;
      if (body !== res) {
        res.on('error', (err) => { body.destroy(); fail(err); });
      }
      const chunks = []; let size = 0;
      body.on('data', (c) => {
        size += c.length;
        if (size > maxBytes) {
          const err = new Error(`fetch_url blocked: response body exceeds ${maxBytes} bytes limit.`);
          req.destroy();
          if (body !== res) res.destroy();
          body.destroy();
          fail(err);
        } else {
          chunks.push(c);
        }
      });
      body.on('error', fail);
      body.on('close', () => {
        if (settled) return;
        settled = true;
        const buf = Buffer.concat(chunks);
        const charset = (String(res.headers['content-type'] || '').match(/charset=([\w-]+)/i) || [])[1] || 'utf-8';
        let text;
        try { text = new TextDecoder(charset).decode(buf); } catch { text = buf.toString('utf8'); }
        resolve({ status: res.statusCode, headers: { get: (n) => { const v = res.headers[String(n).toLowerCase()]; return Array.isArray(v) ? v.join(', ') : v ?? null; } }, text: async () => text, bytes: async () => buf });
      });
    });
    req.on('timeout', () => req.destroy(new Error(`fetch_url timed out after ${Math.round(timeoutMs / 1000)}s.`)));
    req.on('error', fail);
    req.end();
  });
}

const SENSITIVE_REDIRECT_HEADER_RE = /^(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|api-key|x-auth-token)$/i;
function stripRedirectHeaders(headers) {
  const clean = {};
  for (const [k, v] of Object.entries(headers || {})) {
    if (SENSITIVE_REDIRECT_HEADER_RE.test(k) || /(?:secret|token|key|auth|password)/i.test(k)) continue;
    clean[k] = v;
  }
  return clean;
}

async function safeFetch(url, opts = {}, maxHops = 5) {
  let curUrl = url;
  let curOpts = opts;
  const initialU = new URL(curUrl);
  for (let hop = 0; hop <= maxHops; hop++) {
    await assertPublicUrl(curUrl);
    const r = await pinnedGet(curUrl, curOpts);
    const loc = r.status >= 300 && r.status < 400 && r.headers.get('location');
    if (!loc) return r;
    const nextU = new URL(loc, curUrl);
    if (initialU.protocol === 'https:' && nextU.protocol !== 'https:') {
      throw new Error('fetch_url blocked: redirect from HTTPS to non-HTTPS is not allowed.');
    }
    if (nextU.origin !== initialU.origin && curOpts?.headers) {
      curOpts = { ...curOpts, headers: stripRedirectHeaders(curOpts.headers) };
    }
    curUrl = nextU.href;
  }
  throw new Error(`fetch_url: more than ${maxHops} redirects.`);
}

module.exports = { isPrivateAddress, assertPublicUrl, guardedLookup, pinnedGet, stripRedirectHeaders, safeFetch };
