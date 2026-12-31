// The disk is full or the computer goes off while a list is written: the old list must still be there. A lost list of plugins
// left their hooks running with nothing in the window to remove them; a lost list of shared pages left the pages online.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** Writes only half of any text with this word in it, then fails, for as long as `work` runs. */
async function cutOff(word, work) {
  const real = fs.writeFileSync;
  let cut = 0;
  fs.writeFileSync = /** @type {any} */ ((file, text, ...rest) => {
    if (!String(text).includes(word)) return real(file, text, ...rest);
    cut++;
    real(file, String(text).slice(0, 30), ...rest);
    throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
  });
  try { await work(); } catch { /* it may fail, the old list may not be lost */ } finally { fs.writeFileSync = real; }
  assert.ok(cut > 0, 'the write was cut off');
}

function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-half-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('a cut-off write loses no installed plugin', async (t) => {
  const plugins = require('../src/main/plugins'), dir = folder(t), dataDir = path.join(dir, 'data');
  let settings = {};
  const store = { getSettings: () => settings, setSettings: (patch) => { settings = { ...settings, ...patch }; } };
  const install = (name) => {
    const src = path.join(dir, name);
    fs.mkdirSync(src);
    fs.writeFileSync(path.join(src, 'plugin.json'), JSON.stringify({ name, version: '1.0.0', hooks: { Stop: [{ command: 'echo hi' }] } }));
    return plugins.installPlugin(src, { dataDir, store, approve: true, expectedDigest: plugins.inspectPlugin(src).digest });
  };
  install('one');
  await cutOff('"digest"', () => install('two'));
  assert.ok(plugins.listPlugins({ dataDir }).some((p) => p.name === 'one'));
  assert.equal(plugins.removePlugin('one', { dataDir, store }).removed, true);
  assert.ok(!JSON.stringify(settings.hooks || {}).includes('"one"'));
});

test('a cut-off write loses no shared page', async (t) => {
  const share = require('../src/main/share'), dataDir = folder(t);
  const publish = (id) => share.publishShare({ dataDir, content: 'report', confirm: true, execGh: async () => ({ ok: true, stderr: '', stdout: JSON.stringify({ id, html_url: `https://gist.example/${id}`, public: false }) }) });
  await publish('first');
  await cutOff('gist.example', () => publish('second'));
  assert.match(fs.readFileSync(path.join(dataDir, 'shares.json'), 'utf8'), /gist\.example\/first/);
  assert.doesNotThrow(() => JSON.parse(fs.readFileSync(path.join(dataDir, 'shares.json'), 'utf8')));
});
