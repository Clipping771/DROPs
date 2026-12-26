// Files as they really lie on people's disks: old encodings, a wrong path, a slash in front.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tools = require('../src/main/tools');

function project(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-odd-'));
  for (const [name, content] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), content); }
  const ctx = { root, readFiles: new Map(), snapshot: async () => {}, onChange() {}, files: new Map() };
  return {
    call: async (name, input) => (await tools.prepare(ctx, name, input)).run(new AbortController().signal),
    bytes: (name) => fs.readFileSync(path.join(root, name)),
    end: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

test('an edit keeps every byte of a file from before UTF-8', async () => {
  const old = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x20, 0x80, 0x35, 0x0d, 0x0a, 0x6f, 0x6b, 0x0d, 0x0a]); // café €5, ok
  const p = project({ 'a.txt': old, 'japanese.txt': Buffer.from([0x93, 0xfa, 0x96, 0x7b, 0x0a, 0x6f, 0x6b, 0x0a]) });
  try {
    assert.match(await p.call('read_file', { path: 'a.txt' }), /café €5/);
    await p.call('edit_file', { path: 'a.txt', old_string: 'ok', new_string: 'olé' });
    assert.deepEqual(p.bytes('a.txt'), Buffer.concat([old.subarray(0, 9), Buffer.from([0x6f, 0x6c, 0xe9, 0x0d, 0x0a])]));
    await p.call('edit_file', { path: 'japanese.txt', old_string: 'ok', new_string: 'no' }); // another old encoding: untouched all the same
    assert.deepEqual(p.bytes('japanese.txt').subarray(0, 5), Buffer.from([0x93, 0xfa, 0x96, 0x7b, 0x0a]));
    await assert.rejects(p.call('edit_file', { path: 'a.txt', old_string: 'olé', new_string: 'ভালো' }), /old encoding/);
    await p.call('write_file', { path: 'a.txt', content: 'café ভালো\n' });
    assert.equal(p.bytes('a.txt').toString('utf8'), 'café ভালো\r\n');
  } finally { p.end(); }
});

test('UTF-8 stays UTF-8, also with one damaged spot in it', async () => {
  const p = project({ 'b.txt': 'বাংলা café\nok\n', 'c.txt': Buffer.concat([Buffer.from('আমার লেখা '), Buffer.from([0xff]), Buffer.from('\nok\n')]) });
  try {
    await p.call('edit_file', { path: 'b.txt', old_string: 'ok', new_string: 'olé' });
    assert.equal(p.bytes('b.txt').toString('utf8'), 'বাংলা café\nolé\n');
    assert.match(await p.call('read_file', { path: 'c.txt' }), /আমার লেখা/);
  } finally { p.end(); }
});

test('a wrong path names the file that was probably meant', async () => {
  const p = project({ 'src/app.js': 'x', 'src/pages/Home.tsx': 'x', '.env.local': 'A=1' });
  try {
    await assert.rejects(p.call('read_file', { path: 'app.js' }), /File not found: app\.js\. Did you mean src\/app\.js\?/);
    await assert.rejects(p.call('read_file', { path: 'src/pages/Home.jsx' }), /Did you mean src\/pages\/Home\.tsx\?/);
    await assert.rejects(p.call('edit_file', { path: 'app.js', old_string: 'x', new_string: 'y' }), /Did you mean src\/app\.js\?/);
    await assert.rejects(p.call('read_file', { path: 'nothing-like-it.js' }), /File not found: nothing-like-it\.js\.$/);
    if (process.platform === 'win32') await assert.rejects(p.call('read_file', { path: '/src/app.js' }), /outside the project root .*without a slash in front: "src\/app\.js"/);
  } finally { p.end(); }
});


test('a missing file is called missing also when the project folder has a second name', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-odd-')), root = path.join(base, 'link');
  fs.mkdirSync(path.join(base, 'real/src'), { recursive: true });
  fs.writeFileSync(path.join(base, 'real/src/app.js'), 'x');
  fs.symlinkSync(path.join(base, 'real'), root, 'junction');
  const read = async (file) => (await tools.prepare({ root, readFiles: new Map() }, 'read_file', { path: file })).run();
  try {
    await assert.rejects(read('app.js'), /File not found: app\.js\. Did you mean src\/app\.js\?/);
    assert.match(await read('src/app.js'), /x/);
    await assert.rejects(read('../secret.txt'), /outside the project root/);
  } finally { fs.unlinkSync(root); fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
});
