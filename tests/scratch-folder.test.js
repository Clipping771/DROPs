const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const tools = require('../src/main/tools');

test('delete_file removes a folder of this task, and refuses one that was there before', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scratch-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'old')); fs.writeFileSync(path.join(root, 'old', 'keep.txt'), 'x');
  await new Promise((r) => setTimeout(r, 60));
  const at = Date.now(), saved = [];
  await new Promise((r) => setTimeout(r, 60));
  fs.mkdirSync(path.join(root, 'tmp-check', 'deep'), { recursive: true }); fs.writeFileSync(path.join(root, 'tmp-check', 'deep', 'a.txt'), 'x');
  const ctx = { root, turn: { at }, readFiles: new Map(), snapshot: async (f) => { saved.push(path.basename(f)); }, onChange: () => {} };
  const p = await tools.prepare(ctx, 'delete_file', { path: 'tmp-check' });
  assert.strictEqual(p.scratchFolder, true);
  await p.run();
  assert.ok(!fs.existsSync(path.join(root, 'tmp-check')));
  assert.deepStrictEqual(saved, ['a.txt'], 'the file can be brought back');
  await assert.rejects(tools.prepare(ctx, 'delete_file', { path: 'old' }), /not made in this task/);
  await assert.rejects(tools.prepare({ ...ctx, turn: undefined }, 'delete_file', { path: 'old' }), /not made in this task/);
  assert.ok(fs.existsSync(path.join(root, 'old', 'keep.txt')));
});

test('node_modules of this task can be removed, one that was there before cannot; a file made by a command is known as made here', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scratch-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'web', 'node_modules', 'a'), { recursive: true });
  fs.writeFileSync(path.join(root, 'old.json'), '{}');
  await new Promise((r) => setTimeout(r, 60));
  const at = Date.now();
  await new Promise((r) => setTimeout(r, 60));
  fs.mkdirSync(path.join(root, 'node_modules', 'jsdom'), { recursive: true });
  for (let i = 0; i < 400; i++) fs.writeFileSync(path.join(root, 'node_modules', 'jsdom', `${i}.js`), '');
  fs.writeFileSync(path.join(root, 'package.json'), '{}');
  const ctx = { root, turn: { at, files: {} }, readFiles: new Map(), snapshot: async () => {}, onChange: () => {} };
  await (await tools.prepare(ctx, 'delete_file', { path: 'node_modules' })).run();
  assert.ok(!fs.existsSync(path.join(root, 'node_modules')));
  assert.strictEqual((await tools.prepare(ctx, 'delete_file', { path: 'package.json' })).madeHere, true);
  assert.strictEqual((await tools.prepare(ctx, 'delete_file', { path: 'old.json' })).madeHere, false);
  await assert.rejects(async () => { fs.writeFileSync(path.join(root, 'web', 'node_modules', 'a', 'x.js'), ''); await tools.prepare(ctx, 'delete_file', { path: 'web/node_modules' }); }, /not made in this task/);
});
