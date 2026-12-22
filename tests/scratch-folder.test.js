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
