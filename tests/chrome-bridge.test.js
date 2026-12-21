'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { ChromeBridge } = require('../src/main/chrome-bridge');

test('A4: Chrome extension manifest v3 is valid and bridge enforces token auth + per-site allowlist', async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'extensions', 'chrome', 'manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.ok(manifest.permissions.includes('activeTab'));

  const bridge = new ChromeBridge();
  const info = await bridge.start();
  try {
    assert.ok(info.port > 0);
    assert.ok(info.token.length >= 32);

    // Rejects unauthenticated poll
    const unauth = await fetch(`http://127.0.0.1:${info.port}/poll`);
    assert.equal(unauth.status, 401);

    // Rejects site not in allowlist
    await assert.rejects(() => bridge.sendAction({ action: 'read', url: 'https://mail.example.com' }), /not allowed/i);

    // Allows site after explicit allowSite, completes round-trip poll -> result
    bridge.allowSite('https://app.example.com/dashboard');
    assert.equal(bridge.isSiteAllowed('https://app.example.com/settings'), true);

    const pending = bridge.sendAction({ action: 'read', url: 'https://app.example.com/dashboard' }, 5000);
    const poll = await fetch(`http://127.0.0.1:${info.port}/poll`, { headers: { 'x-drops-token': info.token } });
    const cmd = await poll.json();
    assert.equal(cmd.action, 'read');

    await fetch(`http://127.0.0.1:${info.port}/result`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-drops-token': info.token },
      body: JSON.stringify({ id: cmd.id, result: { ok: true, title: 'Dashboard' } }),
    });
    const out = await pending;
    assert.equal(out.ok, true);
    assert.equal(out.title, 'Dashboard');

    // Revoking site blocks again
    bridge.revokeSite('https://app.example.com');
    await assert.rejects(() => bridge.sendAction({ action: 'read', url: 'https://app.example.com' }), /not allowed/i);
  } finally {
    await bridge.stop();
  }
});
