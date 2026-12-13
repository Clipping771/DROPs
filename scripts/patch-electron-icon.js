// @ts-check
// Embeds src/assets/icon.ico into node_modules/electron/dist/electron.exe on Windows
// so running `npm start` displays the DROPs icon on the Windows taskbar instead of Electron's atom icon.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

if (process.platform !== 'win32') process.exit(0);

const root = path.resolve(__dirname, '..');
const electronExe = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
const rceditExe = path.join(root, 'node_modules', 'electron-winstaller', 'vendor', 'rcedit.exe');
const icoPath = path.join(root, 'src', 'assets', 'icon.ico');
const stampFile = path.join(root, 'node_modules', 'electron', 'dist', '.drops-icon-stamp');

if (!fs.existsSync(electronExe) || !fs.existsSync(rceditExe) || !fs.existsSync(icoPath)) process.exit(0);

try {
  const icoStat = fs.statSync(icoPath);
  const exeStat = fs.statSync(electronExe);
  const stamp = `${icoStat.size}:${Math.floor(icoStat.mtimeMs)}:${exeStat.size}`;
  if (fs.existsSync(stampFile) && fs.readFileSync(stampFile, 'utf8').trim() === stamp) {
    process.exit(0);
  }
  const { withCapturedStdio } = require('../src/main/shell');
  withCapturedStdio((stdio) => execFileSync(rceditExe, [electronExe, '--set-icon', icoPath], { stdio, timeout: 15000 }));
  const nextExeStat = fs.statSync(electronExe);
  fs.writeFileSync(stampFile, `${icoStat.size}:${Math.floor(icoStat.mtimeMs)}:${nextExeStat.size}`, 'utf8');
} catch {
  // Non-fatal (e.g. electron.exe is currently running and locked by Windows)
}
