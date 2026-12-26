// Undo in a folder without git: what a command deleted, moved or overwrote comes back.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AgentSession } = require('../src/main/agent');
const tools = require('../src/main/tools');

function session(files) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'drops-undo-')));
  for (const [name, content] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), content); }
  const turn = { text: 'a', msgIndex: 0, files: {} };
  const data = { id: 's', title: 't', projectDir: root, mode: 'yolo', messages: [{ role: 'user', content: 'a' }], archive: [], compactions: [], toolMeta: {}, todos: [], changes: {}, usage: {}, turns: [turn] };
  const s = new AgentSession(data, { save() {}, getSettings: () => ({}), send() {} });
  const ctx = { root, turn, readFiles: new Map(), onChange() {}, snapshot: async (abs) => { if (!(abs in turn.files)) turn.files[abs] = fs.existsSync(abs) ? require('../src/main/checkpoint').keepBytes(fs.readFileSync(abs)) : null; } };
  return {
    s, turn, run: async (command) => (await tools.prepare(ctx, 'shell', { command })).run(() => {}),
    read: (name) => { try { return fs.readFileSync(path.join(root, name), 'utf8'); } catch { return null; } },
    write: (name, text) => fs.writeFileSync(path.join(root, name), text),
    end: async () => { await s.dispose({ save: false }); fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); },
  };
}

test('files a command deleted, moved or overwrote come back', async () => {
  const p = session({ 'a.txt': 'one', 'dir/লেখা.txt': 'আমার', 'b.txt': 'two', 'c.txt': 'three', 'keep.txt': 'same' });
  try {
    await p.run('rm a.txt; cd dir; rm "লেখা.txt"');
    await p.run('mv b.txt moved.txt');
    await p.run('echo new > c.txt');
    assert.deepEqual([p.read('a.txt'), p.read('dir/লেখা.txt'), p.read('b.txt'), p.read('moved.txt')], [null, null, null, 'two']);
    assert.match(p.read('c.txt'), /new/);
    const r = await p.s.rewind(0);
    assert.deepEqual([p.read('a.txt'), p.read('dir/লেখা.txt'), p.read('b.txt'), p.read('c.txt'), p.read('moved.txt')], ['one', 'আমার', 'two', 'three', null]);
    assert.deepEqual(r.kept, []);
  } finally { await p.end(); }
});

test('what the user wrote afterwards stays, and commands that only read keep no copy', async () => {
  const p = session({ 'a.txt': 'one', 'b.txt': 'two' });
  try {
    await p.run('cat a.txt; cp a.txt copy.txt; node -e "1 > 0"');
    assert.deepEqual(p.turn.files, {});
    await p.run('rm b.txt');
    p.write('b.txt', 'written by the user');
    assert.deepEqual((await p.s.rewind(0)).kept, ['b.txt']);
    assert.equal(p.read('b.txt'), 'written by the user');
  } finally { await p.end(); }
});

test('a file DROPs edited and a command then deleted with its folder comes back', async () => {
  const p = session({ 'e.txt': '' });
  try {
    const abs = path.join(p.s.data.projectDir, 'src', 'লেখা.txt');
    p.turn.files[abs] = 'আগের\n'; p.turn.after = { [abs]: 'নতুন\n' };
    assert.deepEqual((await p.s.rewind(0)).kept, []);
    assert.equal(p.read('src/লেখা.txt'), 'আগের\n');
  } finally { await p.end(); }
});
