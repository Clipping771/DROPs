'use strict';
// Locks what travels between the phone page and DROPs. The page comes over plain http from a computer at home, and there
// browsers offer no crypto.subtle; so SHA-256 stands here and both sides run this same file. Who listens in the Wi-Fi
// sees only locked text. HMAC in counter mode hides it, a second HMAC over it shows every change.
(function (root) {
  const K = [], H0 = [];
  for (let n = 2; K.length < 64; n++) {
    let prime = true;
    for (let d = 2; d * d <= n; d++) if (n % d === 0) { prime = false; break; }
    if (!prime) continue;
    if (H0.length < 8) H0.push((Math.sqrt(n) % 1) * 2 ** 32 | 0);
    K.push((Math.cbrt(n) % 1) * 2 ** 32 | 0);
  }
  const utf8 = (s) => new TextEncoder().encode(s);
  const join = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };

  /** @param {Uint8Array} data */
  function sha256(data) {
    const size = ((data.length + 72) >> 6) << 6, all = new Uint8Array(size), view = new DataView(all.buffer), h = H0.slice(), w = new Int32Array(64);
    all.set(data); all[data.length] = 0x80;
    view.setUint32(size - 8, Math.floor(data.length / 2 ** 29)); view.setUint32(size - 4, (data.length << 3) >>> 0);
    for (let at = 0; at < size; at += 64) {
      for (let i = 0; i < 16; i++) w[i] = view.getInt32(at + i * 4);
      for (let i = 16; i < 64; i++) {
        const a = w[i - 15], b = w[i - 2];
        w[i] = (w[i - 16] + w[i - 7] + ((a >>> 7 | a << 25) ^ (a >>> 18 | a << 14) ^ a >>> 3) + ((b >>> 17 | b << 15) ^ (b >>> 19 | b << 13) ^ b >>> 10)) | 0;
      }
      let [a, b, c, d, e, f, g, k] = h;
      for (let i = 0; i < 64; i++) {
        const t = (k + ((e >>> 6 | e << 26) ^ (e >>> 11 | e << 21) ^ (e >>> 25 | e << 7)) + (e & f ^ ~e & g) + K[i] + w[i]) | 0;
        const u = (((a >>> 2 | a << 30) ^ (a >>> 13 | a << 19) ^ (a >>> 22 | a << 10)) + (a & b ^ a & c ^ b & c)) | 0;
        k = g; g = f; f = e; e = (d + t) | 0; d = c; c = b; b = a; a = (t + u) | 0;
      }
      [a, b, c, d, e, f, g, k].forEach((x, i) => { h[i] = (h[i] + x) | 0; });
    }
    const out = new Uint8Array(32), o = new DataView(out.buffer); h.forEach((x, i) => o.setInt32(i * 4, x)); return out;
  }
  /** @param {Uint8Array} key at most 64 bytes @param {Uint8Array} data */
  function hmac(key, data) {
    const a = new Uint8Array(64).fill(0x36), b = new Uint8Array(64).fill(0x5c);
    key.forEach((x, i) => { a[i] ^= x; b[i] ^= x; });
    return sha256(join(b, sha256(join(a, data))));
  }
  const toText = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192)); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
  const toBytes = (text) => Uint8Array.from(atob(String(text).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  const random = (n) => root.crypto.getRandomValues(new Uint8Array(n));

  function mix(key, nonce, data) {
    const out = new Uint8Array(data.length), count = new Uint8Array(4);
    for (let i = 0; i * 32 < data.length; i++) {
      new DataView(count.buffer).setUint32(0, i);
      const pad = hmac(key, join(nonce, count));
      for (let j = 0; j < 32 && i * 32 + j < data.length; j++) out[i * 32 + j] = data[i * 32 + j] ^ pad[j];
    }
    return out;
  }
  /** `way` is 'ask' (phone to computer) or 'say' (back): a locked text of one direction opens nothing in the other. */
  function seal(key, way, value) {
    const nonce = random(16), hidden = mix(hmac(key, utf8(`hide ${way}`)), nonce, utf8(JSON.stringify(value)));
    return toText(join(nonce, hmac(hmac(key, utf8(`sign ${way}`)), join(nonce, hidden)), hidden));
  }
  /** The value, or null when the key is another one or a byte was changed. */
  function open(key, way, text) {
    try {
      const all = toBytes(text), nonce = all.slice(0, 16), sign = all.slice(16, 48), hidden = all.slice(48), right = hmac(hmac(key, utf8(`sign ${way}`)), join(nonce, hidden));
      let wrong = sign.length ^ 32; for (let i = 0; i < 32; i++) wrong |= sign[i] ^ right[i];
      return wrong ? null : JSON.parse(new TextDecoder().decode(mix(hmac(key, utf8(`hide ${way}`)), nonce, hidden)));
    } catch { return null; }
  }
  const box = { sha256, hmac, seal, open, random, toText, toBytes };
  if (typeof module === 'object' && module.exports) module.exports = box; else root.Box = box;
})(globalThis);
