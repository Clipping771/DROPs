'use strict';
// A QR code for one short address, as SVG. One size is enough (version 5, level L, 37 x 37, up to 106 bytes), which
// keeps it small enough to have here instead of a package.
const SIZE = 37, DATA = 108, EXTRA = 26;

function remainder(data) {
  const exp = [1], log = []; for (let i = 0; i < 255; i++) { log[exp[i]] = i; let n = exp[i] * 2; if (n > 255) n ^= 0x11d; exp.push(n); }
  const mul = (a, b) => (a && b ? exp[(log[a] + log[b]) % 255] : 0);
  let gen = [1]; for (let i = 0; i < EXTRA; i++) gen = [...gen, 0].map((g, j) => g ^ (j ? mul(gen[j - 1], exp[i]) : 0));
  const rest = [...data, ...Array(EXTRA).fill(0)];
  for (let i = 0; i < data.length; i++) { const f = rest[i]; if (f) gen.forEach((g, j) => { rest[i + j] ^= mul(g, f); }); }
  return rest.slice(data.length);
}

/** Rows of 0 and 1. */
function qr(text) {
  const bytes = [...Buffer.from(text, 'utf8')]; if (bytes.length > DATA - 2) throw new Error('The address is too long for the QR code.');
  let bits = '0100' + bytes.length.toString(2).padStart(8, '0') + bytes.map((b) => b.toString(2).padStart(8, '0')).join('') + '0000';
  const data = bits.match(/.{8}/g).map((b) => parseInt(b, 2)); for (let i = 0; data.length < DATA; i++) data.push(i % 2 ? 0x11 : 0xec);
  bits = [...data, ...remainder(data)].map((b) => b.toString(2).padStart(8, '0')).join('');
  const m = Array.from({ length: SIZE }, () => Array(SIZE).fill(null)), set = (x, y, v) => { if (x >= 0 && y >= 0 && x < SIZE && y < SIZE) m[y][x] = v ? 1 : 0; };
  for (const [cx, cy] of [[3, 3], [SIZE - 4, 3], [3, SIZE - 4]]) for (let y = -4; y <= 4; y++) for (let x = -4; x <= 4; x++) { const d = Math.max(Math.abs(x), Math.abs(y)); set(cx + x, cy + y, d !== 2 && d !== 4); }
  for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) set(30 + x, 30 + y, Math.max(Math.abs(x), Math.abs(y)) !== 1);
  for (let i = 8; i < SIZE - 8; i++) { set(i, 6, i % 2 === 0); set(6, i, i % 2 === 0); }
  const form = 0b111011111000100; // level L, mask 0, with its own check bits
  for (let i = 0; i < 15; i++) {
    const v = (form >> i) & 1;
    if (i < 6) set(8, i, v); else if (i < 8) set(8, i + 1, v); else set(8, SIZE - 15 + i, v);
    if (i < 8) set(SIZE - 1 - i, 8, v); else if (i === 8) set(7, 8, v); else set(14 - i, 8, v);
  }
  set(8, SIZE - 8, 1);
  let at = 0;
  for (let right = SIZE - 1; right > 0; right -= 2) {
    if (right === 6) right--;
    for (let k = 0; k < SIZE; k++) {
      const y = ((right + 1) & 2) === 0 ? SIZE - 1 - k : k;
      for (const x of [right, right - 1]) if (m[y][x] === null) m[y][x] = (Number(bits[at++] || 0)) ^ ((x + y) % 2 === 0 ? 1 : 0);
    }
  }
  return m;
}

function qrSvg(text) {
  const d = qr(text).flatMap((row, y) => row.map((v, x) => (v ? `M${x + 4} ${y + 4}h1v1h-1z` : ''))).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SIZE + 8} ${SIZE + 8}" shape-rendering="crispEdges" role="img" aria-label="QR code"><path fill="#fff" d="M0 0h${SIZE + 8}v${SIZE + 8}H0z"/><path fill="#000" d="${d}"/></svg>`;
}
module.exports = { qr, qrSvg };
