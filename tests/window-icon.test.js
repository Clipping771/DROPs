// The shortcuts Windows takes the DROPs taskbar icon from: broken ones are repaired, other apps' are left alone.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const OURS = 'dev.drops.agent';

/** Runs the repair against a pretend Start Menu. links: name -> shortcut; exe: where DROPs runs from, below the test folder. */
function heal(links, exe = 'app/electron.exe') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'win-icon-'));
  const at = (p) => path.join(root, p);
  const menu = at('appdata/Microsoft/Windows/Start Menu/Programs');
  for (const d of [menu, at('app'), at('temp/trial'), at('other')]) fs.mkdirSync(d, { recursive: true });
  for (const f of ['app/electron.exe', 'temp/trial/electron.exe', 'other/other.exe', 'icon.ico', 'other/other.ico']) fs.writeFileSync(at(f), 'x');
  const store = new Map();
  for (const [name, l] of Object.entries(links)) {
    fs.writeFileSync(path.join(menu, name), 'lnk');
    store.set(path.join(menu, name), { ...l, target: at(l.target), icon: l.icon ? at(l.icon) : '' });
  }
  const written = [];
  const electron = {
    app: { getPath: (n) => at(n === 'temp' ? 'temp' : 'appdata'), isPackaged: false },
    shell: { readShortcutLink: (p) => store.get(p), writeShortcutLink: (p, _how, l) => { written.push(path.basename(p)); store.set(p, l); return true; } },
    nativeImage: {},
  };
  const file = require.resolve('../src/main/window-icon');
  const load = Module._load, platform = Object.getOwnPropertyDescriptor(process, 'platform'), execPath = process.execPath;
  const env = { APPDATA: process.env.APPDATA, PORTABLE_EXECUTABLE_FILE: process.env.PORTABLE_EXECUTABLE_FILE };
  delete require.cache[file];
  try {
    Module._load = function (id, ...rest) { return id === 'electron' ? electron : load.call(this, id, ...rest); };
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    process.execPath = at(exe);
    process.env.APPDATA = at('appdata');
    delete process.env.PORTABLE_EXECUTABLE_FILE;
    require(file).healWindowsShortcuts(at('icon.ico'));
  } finally {
    Module._load = load;
    Object.defineProperty(process, 'platform', platform);
    process.execPath = execPath;
    for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    delete require.cache[file];
    fs.rmSync(root, { recursive: true, force: true });
  }
  return { written, at, link: (name) => store.get(path.join(menu, name)) };
}

const good = { target: 'app/electron.exe', icon: 'icon.ico', args: '"x"', appUserModelId: OURS };

test("Electron's own shortcut with our app id is repaired when its program is gone", () => {
  const r = heal({ 'DROPs.lnk': good, 'Electron.lnk': { target: 'temp/deleted/electron.exe', icon: '', args: '', appUserModelId: OURS } });
  assert.deepEqual(r.written, ['Electron.lnk'], 'the good shortcut is not written again');
  const l = r.link('Electron.lnk');
  assert.equal(l.target, r.at('app/electron.exe'));
  assert.equal(l.icon, r.at('icon.ico'));
  assert.match(l.args, /^".+"$/, 'it opens DROPs, not a bare Electron');
  assert.equal(l.appUserModelId, OURS);
});

test('a shortcut into the temp folder is repaired although that program still exists', () => {
  const r = heal({ 'DROPs.lnk': good, 'Electron.lnk': { ...good, target: 'temp/trial/electron.exe' } });
  assert.deepEqual(r.written, ['Electron.lnk']);
  assert.equal(r.link('Electron.lnk').target, r.at('app/electron.exe'));
});

test("another app's Electron shortcut is never touched, even a broken one", () => {
  const r = heal({ 'DROPs.lnk': good, 'Electron.lnk': { target: 'other/gone.exe', icon: 'other/other.ico', args: '', appUserModelId: 'com.other.app' } });
  assert.deepEqual(r.written, []);
});

test('DROPs started from the temp folder changes no shortcut', () => {
  const r = heal({ 'DROPs.lnk': { ...good, target: 'app/gone.exe' }, 'Electron.lnk': { ...good, target: 'app/gone.exe' } }, 'temp/trial/electron.exe');
  assert.deepEqual(r.written, []);
});
