// The window is moved, sized and drawn by the same process that saves settings and reads projects: it must not wait there.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const src = path.join(__dirname, '..', 'src', 'main');

/** Runs a script in a process of its own, so nothing of it stays in this one. */
const alone = (code, env = {}) => {
  const r = cp.spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', timeout: 60000, windowsHide: true, env: { ...process.env, ...env } });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim().split('\n').at(-1));
};

test('opening a project saves the settings without waiting for icacls, and only their owner can read them', { skip: process.platform !== 'win32' && 'icacls is a Windows program' }, () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-spare-'));
  try {
    const seen = alone(`
      const cp = require('child_process'), fs = require('fs'), path = require('path'), real = cp.execFileSync; let waits = 0;
      cp.execFileSync = (f, ...a) => { if (/icacls/i.test(f)) waits++; return real(f, ...a); };
      const store = require(${JSON.stringify(path.join(src, 'store.js'))}), dir = store.getDataDir(); fs.mkdirSync(dir, { recursive: true });
      const spare = () => fs.readdirSync(dir).filter((n) => n.startsWith('.spare.'));
      fs.writeFileSync(path.join(dir, '.spare.999999.0123abcd.tmp'), ''); // of a DROPs that was ended by force
      (async () => {
        store.keepSpares(); const old = spare().includes('.spare.999999.0123abcd.tmp');
        for (let i = 0; i < 100 && waits === 0; i++) await new Promise((r) => setTimeout(r, 40));
        const a = path.join(dir, 'a'), b = path.join(dir, 'b'); fs.mkdirSync(a); fs.mkdirSync(b);
        store.addRecentProject(a); store.addRecentProject(b); const file = path.join(dir, 'settings.json'), before = fs.statSync(file).mtimeMs, ino = fs.statSync(file).ino;
        store.addRecentProject(b);
        console.log(JSON.stringify({ waits, old, same: fs.statSync(file).mtimeMs === before && fs.statSync(file).ino === ino, last: store.getSettings().lastProject === b, acl: real('icacls.exe', [file], { encoding: 'utf8' }), bak: real('icacls.exe', [file + '.bak'], { encoding: 'utf8' }), dir }));
        process.exit(0);
      })();`, { APPDATA: data, LOCALAPPDATA: data });
    assert.equal(seen.waits, 0, 'no save waited for icacls');
    assert.equal(seen.last, true);
    assert.equal(seen.same, true, 'the same project again writes nothing');
    assert.equal(seen.old, false, 'an empty file left behind earlier is cleared');
    for (const acl of [seen.acl, seen.bak]) {
      assert.doesNotMatch(acl, /\(I\)/, 'nothing is taken over from the folder');
      assert.equal(acl.split('\n').filter((l) => /:\(/.test(l)).length, 3, `only the user, SYSTEM and Administrators:\n${acl}`);
    }
    assert.deepEqual(fs.readdirSync(seen.dir).filter((n) => n.startsWith('.spare.')), [], 'no spare file stays behind');
  } finally { fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('the project map, code search and impact come from a worker, the same as made here and fresh after a change', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-beside-')), data = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-beside-data-'));
  try {
    for (let i = 0; i < 30; i++) fs.writeFileSync(path.join(root, `part${i}.js`), `${i ? `const x = require('./part${i - 1}');\n` : ''}function login${i}() { return ${i}; }\nmodule.exports = { login${i} };\n`);
    const seen = alone(`
      const q = require(${JSON.stringify(path.join(src, 'storage-queue.js'))}), cg = require(${JSON.stringify(path.join(src, 'codegraph.js'))}), root = ${JSON.stringify(root)}, no = () => { throw new Error('made here'); };
      (async () => {
        const here = [require(${JSON.stringify(path.join(src, 'context.js'))}).repoMap(root, 6000, 'fix login7'), cg.searchCode(root, 'login7', 5), cg.impactReport(root, 'part3.js')];
        const plain = await q.code('repoMap', [], () => 'here');
        q.enable(${JSON.stringify(data)}, {});
        const there = [await q.code('repoMap', [root, 6000, 'fix login7'], no), await q.code('searchCode', [root, 'login7', 5], no), await q.code('impactReport', [root, 'part3.js'], no)];
        require('fs').writeFileSync(require('path').join(root, 'fresh.js'), 'function brandNewCheckout() {}'); cg.invalidateGraph(root);
        const fresh = await q.code('searchCode', [root, 'brandNewCheckout', 5], no);
        const stop = new AbortController(), check = cg.typeCheckAsync(root, ['part1.js'], stop.signal); setTimeout(() => stop.abort(), 5);
        const stopped = await check.then(() => 'answered', (e) => e.name), types = await cg.typeCheckAsync(root, ['part1.js']);
        console.log(JSON.stringify({ same: here.map((x, i) => x === there[i]), plain, fresh, stopped, types })); process.exit(0);
      })();`, { APPDATA: data, LOCALAPPDATA: data });
    assert.deepEqual(seen.same, [true, true, true]);
    assert.equal(seen.plain, 'here', 'without workers it is made here');
    assert.match(seen.fresh, /fresh\.js/);
    assert.equal(seen.stopped, 'AbortError', 'Stop does not wait for the compiler');
    assert.match(seen.types, /TypeScript/);
  } finally { for (const d of [root, data]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
