// Renders the DROPs app icon (512x512 PNG + multi-resolution Win32 ICO) with Electron. Run: npx electron scripts/make-icon.js
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#0f1b2e"/>
      <stop offset="0.55" stop-color="#09111f"/>
      <stop offset="1" stop-color="#04070e"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.5" cy="0.28" r="0.68">
      <stop offset="0" stop-color="#2563eb" stop-opacity="0.26"/>
      <stop offset="1" stop-color="#04070e" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="drop" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ffffff"/>
      <stop offset="1" stop-color="#e4efff"/>
    </linearGradient>
  </defs>
  <rect x="8" y="8" width="240" height="240" rx="56" fill="url(#bg)"/>
  <rect x="8" y="8" width="240" height="240" rx="56" fill="url(#glow)"/>
  <rect x="9.5" y="9.5" width="237" height="237" rx="54.5" fill="none" stroke="rgba(147, 197, 253, 0.18)" stroke-width="3"/>
  <path d="M128 46c-3 0-5.6 1.4-7.4 3.8C103 73 74 112 74 142a54 54 0 0 0 108 0c0-30-29-69-46.6-92.2-1.8-2.4-4.4-3.8-7.4-3.8z" fill="url(#drop)"/>
  <path d="M101 146a27 27 0 0 0 24 26" stroke="#0c182c" stroke-opacity="0.72" stroke-width="11" fill="none" stroke-linecap="round"/>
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
  const win = new BrowserWindow({ width: 512, height: 512, show: false, frame: false, transparent: true, useContentSize: true, webPreferences: { offscreen: true } });
  win.webContents.setZoomFactor(1);
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<html><body style="margin:0;background:transparent">${svg.replace('<svg ', '<svg width="512" height="512" ')}</body></html>`));
  await new Promise((r) => setTimeout(r, 400));
  const img = (await win.webContents.capturePage()).resize({ width: 512, height: 512 });
  const out = path.join(__dirname, '..', 'src', 'assets');
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'icon.png'), img.toPNG());
  fs.writeFileSync(path.join(out, 'icon.ico'), buildIcoBuffer(img));
  fs.writeFileSync(path.join(out, 'icon.svg'), svg);
  console.log('wrote', path.join(out, 'icon.png'), path.join(out, 'icon.ico'), img.getSize());
  app.quit();
});
