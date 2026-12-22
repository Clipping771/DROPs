'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { registerFeatureIpc } = require('../src/main/ipc-features');

test('window requests reach the plugin functions with their arguments in the right place', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipc-plug-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify({ name: 'demo', version: '1.0.0' }));
  const on = {};
  // main.js calls a handler with the arguments only: it checks the sender itself and leaves the event out.
  registerFeatureIpc({ handle: (ch, fn) => { on[ch] = fn; }, store: require('../src/main/store'), getCurrentProject: () => null, pickFolder: async () => dir });
  assert.equal((await on['plugins:inspect'](dir)).name, 'demo');
  assert.equal((await on['plugins:pick']()).version, '1.0.0');
  await assert.rejects(async () => on['plugins:install'](dir, {}), /explicit user approval/);
  // With the real store: installed, listed, removed.
  const { digest } = await on['plugins:inspect'](dir);
  await on['plugins:install'](dir, { approve: true, expectedDigest: digest });
  assert.deepEqual((await on['plugins:list']()).map((p) => `${p.name} ${p.version}`), ['demo 1.0.0']);
  await on['plugins:remove']('demo');
  assert.deepEqual(await on['plugins:list'](), []);
  const main = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  assert.match(main, /return fn\(\.\.\.args\);/);
});
