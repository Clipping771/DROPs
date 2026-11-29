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
