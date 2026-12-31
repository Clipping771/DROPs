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

test('the window can only ask for what it uses: no channel without a caller, none that runs a command elsewhere unasked', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const folder = path.join(__dirname, '../src/renderer');
  const used = fs.readdirSync(folder).filter((f) => /\.(js|html)$/.test(f) && !/bundle/.test(f)).map((f) => read(`src/renderer/${f}`)).join('\n');
  const offered = [...read('src/main/preload.js').matchAll(/^\s+(\w+): (?:invoke|on|\()/gm)].map((m) => m[1]);
  assert.ok(offered.length > 150, 'the list was read');
  // pluginsInspect: the window reads a plugin through pluginsPick. termWrite always answers no, and ui.test.js checks that it does.
  assert.deepEqual(offered.filter((n) => !['pluginsInspect', 'termWrite'].includes(n) && !new RegExp(`\\b${n}\\b`).test(used)), []);
  const channels = [];
  registerFeatureIpc({ handle: (ch) => channels.push(ch), store: {}, getCurrentProject: () => null, pickFolder: async () => null });
  assert.deepEqual(channels.filter((ch) => /^(?:ssh|chrome|debug):/.test(ch)), []);
});

test('every channel of the main process has a door in preload: a feature nobody can reach is not kept', () => {
  const dir = path.join(__dirname, '../src/main'), preload = fs.readFileSync(path.join(dir, 'preload.js'), 'utf8');
  const channels = fs.readdirSync(dir).filter((f) => f.endsWith('.js')).flatMap((f) => [...fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/^\s*handle\(\s*'([\w-]+:[\w-]+)'/gm)].map((m) => m[1]));
  assert.ok(channels.length > 150, 'the list was read');
  assert.deepEqual(channels.filter((ch) => !preload.includes(`'${ch}'`)), []);
});
