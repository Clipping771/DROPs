// Renders the DROPs app icon (512x512 PNG + multi-resolution Win32 ICO) with Electron. Run: npx electron scripts/make-icon.js
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#111827"/>
      <stop offset="55%" stop-color="#070b14"/>
      <stop offset="100%" stop-color="#030509"/>
    </linearGradient>
    <radialGradient id="aura" cx="50%" cy="58%" r="44%">
      <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.34"/>
      <stop offset="55%" stop-color="#2563eb" stop-opacity="0.14"/>
      <stop offset="100%" stop-color="#000000" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="dropGrad" x1="28%" y1="10%" x2="78%" y2="95%">
      <stop offset="0%" stop-color="#bae6fd"/>
      <stop offset="28%" stop-color="#38bdf8"/>
      <stop offset="68%" stop-color="#2563eb"/>
      <stop offset="100%" stop-color="#1e3a8a"/>
    </linearGradient>
    <linearGradient id="rim" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.18"/>
      <stop offset="100%" stop-color="#ffffff" stop-opacity="0.04"/>
    </linearGradient>
    <linearGradient id="shine" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.72"/>
      <stop offset="100%" stop-color="#ffffff" stop-opacity="0"/>
    </linearGradient>
  </defs>
  <rect x="8" y="8" width="240" height="240" rx="56" fill="url(#bg)"/>
  <rect x="9.5" y="9.5" width="237" height="237" rx="54.5" fill="none" stroke="url(#rim)" stroke-width="3"/>
  <circle cx="128" cy="144" r="96" fill="url(#aura)"/>
  <path d="M128 42c-3.2 0-6 1.5-7.8 4C101.8 70.6 72 111.4 72 143a56 56 0 0 0 112 0c0-31.6-29.8-72.4-48.2-97-1.8-2.5-4.6-4-7.8-4z" fill="url(#dropGrad)"/>
  <path d="M124 62c-13 21-33 50-36 74-1.5 11.5 2 22 9.5 29" stroke="url(#shine)" stroke-width="9" fill="none" stroke-linecap="round"/>
  <path d="M105 170a28 28 0 0 0 46 0" stroke="#7dd3fc" stroke-opacity="0.45" stroke-width="5" fill="none" stroke-linecap="round"/>
</svg>`;

function buildBmpDibFromBgra(bgra, width, height) {
  const xorBytes = width * height * 4;
  const andRowStride = Math.ceil(width / 32) * 4;
  const andBytes = andRowStride * height;
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(width, 4);
  header.writeInt32LE(height * 2, 8);
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  header.writeUInt32LE(0, 16);
  header.writeUInt32LE(xorBytes + andBytes, 20);

  const xor = Buffer.alloc(xorBytes);
  const and = Buffer.alloc(andBytes, 0);
  const rowBytes = width * 4;
  for (let y = 0; y < height; y++) {
    const srcRow = (height - 1 - y) * rowBytes;
    const dstRow = y * rowBytes;
    bgra.copy(xor, dstRow, srcRow, srcRow + rowBytes);
    for (let x = 0; x < width; x++) {
      if (bgra[srcRow + x * 4 + 3] === 0) {
        and[y * andRowStride + (x >> 3)] |= (0x80 >> (x & 7));
      }
    }
  }
  return Buffer.concat([header, xor, and]);
}

function buildIcoBuffer(img) {
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const frames = sizes.map((sz) => {
    const resized = img.resize({ width: sz, height: sz, quality: 'best' });
    return {
      sz,
      data: sz === 256 ? resized.toPNG() : buildBmpDibFromBgra(resized.toBitmap(), sz, sz),
    };
  });
  const header = Buffer.alloc(6 + frames.length * 16);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(frames.length, 4);
  let offset = header.length;
  frames.forEach((f, idx) => {
    const pos = 6 + idx * 16;
    header[pos] = f.sz === 256 ? 0 : f.sz;
    header[pos + 1] = f.sz === 256 ? 0 : f.sz;
    header[pos + 2] = 0;
    header[pos + 3] = 0;
    header.writeUInt16LE(1, pos + 4);
    header.writeUInt16LE(32, pos + 6);
    header.writeUInt32LE(f.data.length, pos + 8);
    header.writeUInt32LE(offset, pos + 12);
    offset += f.data.length;
  });
  return Buffer.concat([header, ...frames.map((f) => f.data)]);
}

app.whenReady().then(async () => {
  const out = path.join(__dirname, '..', 'src', 'assets');
  const srcJpg = path.join(out, 'icon-source.jpg');
  const win = new BrowserWindow({ width: 512, height: 512, show: false, frame: false, transparent: true, useContentSize: true, webPreferences: { offscreen: true } });
  win.webContents.setZoomFactor(1);
  if (fs.existsSync(srcJpg)) {
    const b64 = fs.readFileSync(srcJpg).toString('base64');
    const html = `<html><body style="margin:0;width:512px;height:512px;background:transparent;display:flex;align-items:center;justify-content:center;overflow:hidden"><div style="width:484px;height:484px;border-radius:108px;overflow:hidden;box-shadow:inset 0 0 0 1px rgba(255,255,255,0.08)"><img src="data:image/jpeg;base64,${b64}" style="width:100%;height:100%;object-fit:cover;display:block"/></div></body></html>`;
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  } else {
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<html><body style="margin:0;background:transparent">${svg.replace('<svg ', '<svg width="512" height="512" ')}</body></html>`));
  }
  await new Promise((r) => setTimeout(r, 400));
  const img = (await win.webContents.capturePage()).resize({ width: 512, height: 512 });
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'icon.png'), img.toPNG());
  fs.writeFileSync(path.join(out, 'icon.ico'), buildIcoBuffer(img));
  if (!fs.existsSync(srcJpg)) fs.writeFileSync(path.join(out, 'icon.svg'), svg);
  console.log('wrote', path.join(out, 'icon.png'), path.join(out, 'icon.ico'), img.getSize());
  app.quit();
});
