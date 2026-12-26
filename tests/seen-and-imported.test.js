// A file DROPs itself showed whole in the prompt counts as read, and a call without its import is named at once.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { AgentSession } = require('../src/main/agent');
const tools = require('../src/main/tools');
const { missingImports } = require('../src/main/missing-import');

function project(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-seen-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [rel, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); }
  return dir;
}
/** One request to a scripted model that overwrites a file at once; returns what the tool said and the first prompt. */
async function overwrite(t, dir, rel, request) {
  const asked = [], data = { id: 's', title: 'S', projectDir: dir, messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {}, usage: { input: 0, output: 0, cost: 0 } };
  const session = new AgentSession(data, { send: () => {}, save: () => {}, getSettings: () => ({ autoVerify: false }) });
  t.after(() => session.dispose());
  session.requestModel = async (_label, r) => {
    asked.push(r);
    const content = asked.length === 1 ? [{ type: 'tool_use', id: 'w1', name: 'write_file', input: { path: rel, content: 'module.exports = 2;\n' } }] : [{ type: 'text', text: 'Done.' }];
    return { model: 'claude-haiku-4-5', content, stop_reason: asked.length === 1 ? 'tool_use' : 'end_turn', usage: { input_tokens: 10, output_tokens: 5 } };
  };
  await session.send(request, { model: 'claude-haiku-4-5', effort: 'low', mode: 'yolo' });
  const result = data.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).find((b) => b.type === 'tool_result' && b.tool_use_id === 'w1');
  return { said: JSON.stringify(result), system: asked[0].system };
}

test('a file shown whole in the prompt can be written without reading it again', async (t) => {
  const dir = project(t, { 'src/a.js': 'module.exports = 1;\n' });
  const { said, system } = await overwrite(t, dir, 'src/a.js', 'Change src/a.js so that it exports 2.');
  assert.match(system, /Prefetched Context[\s\S]*module\.exports = 1;/);
  assert.match(said, /Overwrote src\/a\.js/);
});

test('a file shown only in part, or not at all, must still be read first; the prompt says that it is cut', async (t) => {
  const long = Array.from({ length: 80 }, (_, i) => `const v${i} = ${i};`).join('\n');
  const dir = project(t, { 'src/long.js': long, 'src/hidden.js': 'module.exports = 1;\n' });
  const cut = await overwrite(t, dir, 'src/long.js', 'Change src/long.js so that it exports 2.');
  assert.match(cut.said, /have not read it/);
  assert.match(cut.system, /shown in part: 80 lines/);
  assert.equal(fs.readFileSync(path.join(dir, 'src/long.js'), 'utf8'), long);
  const other = await overwrite(t, dir, 'src/hidden.js', 'Change the hidden file so that it exports 2.');
  assert.match(other.said, /have not read it/);
});

test('an edit that calls a function of another file without importing it is told so', async (t) => {
  const dir = project(t, { 'src/orders.js': 'function summarize(o) { return o; }\nmodule.exports = { summarize };\n', 'src/html.js': 'function html(o) {\n  return o;\n}\nmodule.exports = { html };\n' });
  const ctx = { root: dir, readFiles: new Map([[path.join(dir, 'src', 'orders.js'), fs.statSync(path.join(dir, 'src/orders.js')).mtimeMs]]), snapshot: async () => {}, onChange: () => {} };
  const edit = async (a, b) => (await tools.prepare(ctx, 'edit_file', { path: 'src/html.js', old_string: a, new_string: b })).run();
  assert.match(await edit('  return o;', '  return summarize(o);'), /syntax OK, but `summarize` is called and never imported here; \.\/orders\.js exports it/);
  assert.doesNotMatch(await edit('function html', "const { summarize } = require('./orders');\nfunction html"), /never imported/);
});

test('names that are declared, belong to something else, or only stand in a text are never reported', (t) => {
  const dir = project(t, { 'lib.js': 'exports.sum = 1; exports.fetch = 2;\nexport function sort() {}\nmodule.exports = { $: 1, run, stop: 3 };\n' });
  const lib = path.join(dir, 'lib.js'), here = path.join(dir, 'x.js');
  const names = (code) => missingImports(here, `require('./y');\n${code}`, [lib]).map((m) => m.name);
  assert.deepEqual(names('sum(1); stop(2); $(3);').sort(), ['$', 'stop', 'sum']);
  for (const fine of ['function sum(a) { return a; }\nsum(1);', 'const sum = (a) => a; sum(1);', "const { sum } = require('./lib'); sum(1);", "import { sum } from './lib';\nsum(1);", "import sum from './lib';\nsum(1);",
    'function f(sum) { return sum(1); }', 'list.sort(); a?.run();', 'class A { run() { return 1; } }', 'log(`the sum (of all) is ${x ? `a "b` : 1}`);', "// sum(1)\nlog('stop(1)');", 'fetch(1);', 'var sum; sum(1);', 'const x = { run(a) { return a; } };', '({ stop }) => stop(1);']) assert.deepEqual(names(fine), [], fine);
  assert.deepEqual(missingImports(here, 'sum(1);', [lib]), [], 'a page script without imports');
  assert.deepEqual(names('const all = [...run()];'), ['run'], 'three dots are no property');
});
