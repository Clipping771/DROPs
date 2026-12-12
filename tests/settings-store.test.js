// Dedicated unit tests for settings & store (S1-S15).
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-store-'));
process.env.DROPS_USER_DIR = path.join(tmp, 'user');
process.env.APPDATA = path.join(tmp, 'appdata');

after(() => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
});

test('decrypted provider keys expire while idle and reload from encrypted storage', (t) => {
  const store = require('../src/main/store');
  const oldAppData = process.env.APPDATA;
  process.env.APPDATA = path.join(tmp, 'key-cache');
  t.after(() => { process.env.APPDATA = oldAppData; });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  store.setSettings({ apiKey: 'cache-fixture' });
  assert.equal(store.getApiKey(), 'cache-fixture');
  assert.equal(store._decryptedCacheSize(), 1);
  t.mock.timers.tick(5 * 60_000);
  assert.equal(store._decryptedCacheSize(), 0);
  assert.equal(store.getApiKey(), 'cache-fixture');
  t.mock.timers.tick(5 * 60_000);
  assert.equal(store._decryptedCacheSize(), 0);
});

test('file lock is reentrant and never reclaims an old lock owned by a live process', () => {
  const { withFileLockSync } = require('../src/main/store');
  const file = path.join(tmp, 'locked.json');
  const lock = `${file}.lock`;
  withFileLockSync(file, () => {
    assert.ok(fs.existsSync(lock));
    assert.equal(withFileLockSync(file, () => 42), 42);
  });
  assert.equal(fs.existsSync(lock), false);
  fs.writeFileSync(lock, `${process.pid}:1`);
  assert.throws(() => withFileLockSync(file, () => assert.fail('ran without a lock'), { timeoutMs: 0, staleMs: 0 }), /Timed out/);
  assert.equal(fs.readFileSync(lock, 'utf8'), `${process.pid}:1`);
});

test('legacy greeting titles recover the first task and manual titles remain usable', () => {
  const store = require('../src/main/store');
  const data = store.newSession(tmp);
  data.title = 'hi';
  data.turns = [{ text: 'hi' }, { text: 'hello there 👋' }, { text: 'ki holo' }, { text: 'Fix the settings panel' }];
  store.saveSession(data);
  assert.equal(store.listSessions().find(({ id }) => id === data.id).title, 'Fix the settings panel');
  assert.equal(store.loadSession(data.id).title, 'Fix the settings panel');
  data.titleSource = 'manual';
  store.saveSession(data);
  assert.equal(store.loadSession(data.id).title, 'hi');
  assert.equal(store.listSessions().find(({ id }) => id === data.id).title, 'hi');
});

test('store: DEFAULTS includes UI & safety keys and setSettings strips encrypted fields', () => {
  const store = require('../src/main/store');
  const s = store.getSettings();
  assert.equal(s.lessons, true);
  assert.equal(s.sendKey, 'enter');
  assert.equal(s.chatSize, 'default');
  assert.equal(s.chatWidth, 'standard');
  assert.equal(s.density, 'comfortable');
  assert.equal(s.accent, 'mono');

  // Attempt to inject raw plaintext key directly via apiKeyEnc -> stripped!
  const updated = store.setSettings({ apiKeyEnc: 'raw:c2VjcmV0', theme: 'invalid-theme' });
  assert.equal(updated.hasAnthropic, false);
  assert.equal(updated.theme, 'dark');
});

test('store: rejects non-local http:// custom provider base URLs and allows https:// or localhost', () => {
  const store = require('../src/main/store');
  assert.throws(() => store.setSettings({ customBaseUrl: 'http://evil.example.com/v1' }), /https:\/\//);
  const okHttps = store.setSettings({ customBaseUrl: 'https://api.example.com/v1' });
  assert.equal(okHttps.customBaseUrl, 'https://api.example.com/v1');
  const okLocal = store.setSettings({ customBaseUrl: 'http://127.0.0.1:8080/v1' });
  assert.equal(okLocal.customBaseUrl, 'http://127.0.0.1:8080/v1');
});


test('store refuses to save new keys when secure local storage is unavailable', async (t) => {
  const store = require('../src/main/store');
  const oldAppData = process.env.APPDATA;
  process.env.APPDATA = path.join(tmp, 'unavailable-keyring');
  t.after(() => { process.env.APPDATA = oldAppData; });
  const writeFile = fs.writeFileSync;
  t.mock.method(fs, 'writeFileSync', (file, ...args) => {
    if (typeof file === 'string' && path.basename(file) === '.key') throw new Error('Simulated key file failure');
    return writeFile(file, ...args);
  });
  await assert.rejects(store.setSettingsAsync({ apiKey: 'synthetic-test-key' }), /secure storage is unavailable/);
  assert.equal(store.getSettings().plainKeysSaved, false);
});

test('startup migrates legacy API keys in both settings and the recovery copy', async (t) => {
  const store = require('../src/main/store');
  const oldAppData = process.env.APPDATA;
  process.env.APPDATA = path.join(tmp, 'migrate-legacy-keys');
  t.after(() => { process.env.APPDATA = oldAppData; });
  const file = path.join(require('../src/main/brand').appDataDir(), 'settings.json');
  const value = 'fixture-legacy-key';
  const encoded = 'raw:' + Buffer.from(value).toString('base64');
  const initial = { apiKeyEnc: encoded, providerKeysEnc: { openrouter: encoded }, uiLanguage: 'bn' };
  store.writeJson(file, initial, { privateFile: true });
  store.writeJson(file + '.bak', initial, { privateFile: true });
  await store.init();
  for (const target of [file, file + '.bak']) {
    const settings = JSON.parse(fs.readFileSync(target, 'utf8'));
    assert.match(settings.apiKeyEnc, /^loc:/);
    assert.match(settings.providerKeysEnc.openrouter, /^loc:/);
    assert.equal(settings.uiLanguage, 'bn');
  }
  assert.equal(store.getApiKey(), value);
  assert.equal(store.getProviderKey('openrouter'), value);
});

test('queued saves cannot recreate deleted sessions', async () => {
  const store = require('../src/main/store');
  const session = store.newSession(tmp);
  await store.saveSession(session);
  store.deleteSession(session.id);
  assert.equal(await store.saveSession({ ...session, title: 'Late callback' }), false);
  assert.equal(store.loadSession(session.id), null);
  assert.equal(store.listSessions().some(({ id }) => id === session.id), false);
});

test('desktop sessions and blobs have owner-only permissions', { skip: process.platform === 'win32' }, () => {
  const store = require('../src/main/store');
  const brand = require('../src/main/brand');
  const session = store.newSession(tmp, {});
  session.messages.push({ role: 'assistant', content: [{ type: 'tool_result', content: 'fixture'.repeat(700) }] });
  store.saveSession(session);
  const root = brand.appDataDir();
  const sessions = path.join(root, 'sessions');
  const blobs = path.join(sessions, 'blobs');
  for (const folder of [sessions, blobs]) {
    assert.equal(fs.statSync(folder).mode & 0o777, 0o700);
  }
  assert.equal(fs.statSync(path.join(sessions, `${session.id}.json`)).mode & 0o777, 0o600);
  assert.ok(fs.readdirSync(blobs).some((name) => name.endsWith('.txt')));
  for (const name of fs.readdirSync(blobs)) assert.equal(fs.statSync(path.join(blobs, name)).mode & 0o777, 0o600);
});

test('crossModelGate and parallelPlanning settings validate booleans and persist', () => {
  const store = require('../src/main/store');
  assert.equal(store.getSettings().parallelPlanning, true);
  assert.throws(() => store.setSettings({ crossModelGate: 'yes' }), /must be a boolean/);
  assert.throws(() => store.setSettings({ parallelPlanning: 1 }), /must be a boolean/);
  store.setSettings({ crossModelGate: true, parallelPlanning: false });
  const saved = store.getSettings();
  assert.equal(saved.crossModelGate, true);
  assert.equal(saved.parallelPlanning, false);
  const uiSrc = fs.readFileSync(path.join(__dirname, '../src/renderer/settings-ui.js'), 'utf8');
  assert.match(uiSrc, /defaultCrossModelGate\(s\)/);
});
