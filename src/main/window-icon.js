// Windows icon, taskbar and Start-menu shortcut helpers (moved out of main.js, unchanged).
// The logo itself is the asset files in src/assets; this only finds them and points Windows at a stable copy.
const { app, shell, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');

function resolveAssetPath(filename) {
  const base = path.join(__dirname, '..', 'assets', filename);
  const unpacked = base.replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);
  if (unpacked !== base && fs.existsSync(unpacked)) return unpacked;
  return base;
}
function ensureStableWindowsIconPath() {
  const srcIco = resolveAssetPath('icon.ico');
  if (!fs.existsSync(srcIco)) return null;
  try {
    const destDir = app.getPath('userData');
    fs.mkdirSync(destDir, { recursive: true });
    const stableIco = path.join(destDir, 'icon.ico');
    const srcBuf = fs.readFileSync(srcIco);
    let needsCopy = !fs.existsSync(stableIco);
    if (!needsCopy) {
      try {
        const curBuf = fs.readFileSync(stableIco);
        needsCopy = !curBuf.equals(srcBuf);
      } catch { needsCopy = true; }
    }
    if (needsCopy) fs.writeFileSync(stableIco, srcBuf);
    return stableIco;
  } catch {
    return srcIco;
  }
}
function healWindowsShortcuts(stableIco) {
  if (process.platform !== 'win32' || !stableIco || typeof shell.readShortcutLink !== 'function') return;
  const exeTarget = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
  const appData = process.env.APPDATA || app.getPath('appData');
  const tempPrefix = ( path.resolve(app.getPath('temp')) + path.sep ).toLowerCase();
  const isTempPath = (p) => !!p && path.resolve(p).toLowerCase().startsWith(tempPrefix);
  // A copy that runs from the temp folder (a test, a trial checkout) is gone tomorrow: it must not claim the user's shortcuts.
  if (isTempPath(exeTarget)) return;
  const startMenu = path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs');
  const startMenuLnk = path.join(startMenu, 'DROPs.lnk');
  // Electron makes this one itself for notifications, under our app id. Windows may take the taskbar icon from it, so a
  // dead target there turns the icon into a white page.
  const electronLnk = path.join(startMenu, 'Electron.lnk');
  if (!fs.existsSync(startMenuLnk) && !process.env.NODE_TEST_CONTEXT) {
    try {
      shell.writeShortcutLink(startMenuLnk, 'create', {
        target: exeTarget,
        cwd: path.dirname(exeTarget),
        args: app.isPackaged ? '' : `"${path.resolve(__dirname, '..', '..')}"`,
        description: 'DROPs',
        icon: stableIco,
        iconIndex: 0,
        appUserModelId: 'dev.drops.agent',
      });
    } catch { /* ignore */ }
  }
  const candidates = [
    startMenuLnk,
    electronLnk,
    path.join(appData, 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned', 'TaskBar', 'DROPs.lnk'),
  ];
  for (const lnkPath of candidates) {
    if (!fs.existsSync(lnkPath)) continue;
    try {
      const info = shell.readShortcutLink(lnkPath);
      if (lnkPath === electronLnk && info.appUserModelId !== 'dev.drops.agent') continue; // another Electron app's
      const targetBad = !info.target || !fs.existsSync(info.target) || isTempPath(info.target);
      const iconBad = !info.icon || info.icon === ',0' || isTempPath(info.icon) || !fs.existsSync(info.icon)
        || path.resolve(info.icon).toLowerCase() !== path.resolve(stableIco).toLowerCase();
      if (targetBad || iconBad || info.appUserModelId !== 'dev.drops.agent') {
        const nextTarget = targetBad ? exeTarget : info.target;
        shell.writeShortcutLink(lnkPath, 'replace', {
          target: nextTarget,
          cwd: path.dirname(nextTarget),
          args: targetBad ? (app.isPackaged ? '' : `"${path.resolve(__dirname, '..', '..')}"`) : (info.args || ''),
          description: info.description || 'DROPs',
          icon: stableIco,
          iconIndex: 0,
          appUserModelId: 'dev.drops.agent',
        });
      }
    } catch { /* ignore locked shortcut */ }
  }
}
function applyWindowsTaskbarDetails(targetWin, stableIco, winIcon) {
  if (process.platform !== 'win32' || !targetWin || targetWin.isDestroyed()) return;
  try {
    if (stableIco) {
      const exeTarget = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
      const relaunchCommand = app.isPackaged
        ? `"${exeTarget}"`
        : `"${process.execPath}" "${path.resolve(__dirname, '..', '..')}"`;
      targetWin.setAppDetails({
        appId: 'dev.drops.agent',
        appIconPath: stableIco,
        appIconIndex: 0,
        relaunchCommand,
        relaunchDisplayName: 'DROPs',
      });
    }
  } catch { /* ignore */ }
  if (winIcon) {
    try { targetWin.setIcon(winIcon); } catch { /* ignore */ }
  } else if (stableIco) {
    try { targetWin.setIcon(stableIco); } catch { /* ignore */ }
  }
}
function resolveWindowIcon() {
  for (const name of ['icon.png', 'icon.ico']) {
    const p = (process.platform === 'win32' && name === 'icon.ico' && ensureStableWindowsIconPath()) || resolveAssetPath(name);
    if (!p || !fs.existsSync(p)) continue;
    const img = nativeImage.createFromPath(p);
    if (!img.isEmpty()) return img;
  }
  return undefined;
}

module.exports = { resolveAssetPath, ensureStableWindowsIconPath, healWindowsShortcuts, applyWindowsTaskbarDetails, resolveWindowIcon };
