// DROPs inside another program: query, run and tool of src/sdk.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.APPDATA = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-sdk-'));
const providers = require('../src/main/providers');
const { query, run, tool } = require('../src/sdk');

const say = (text) => ({ type: 'text', text });
const use = (name, input) => ({ type: 'tool_use', id: `u${Math.random()}`, name, input });
function play(t, steps) {
  const real = providers.callModel, seen = [];
  t.after(() => { providers.callModel = real; });
  providers.callModel = async ({ tools, messages, model }) => {
    seen.push({ tools: (tools || []).map((x) => x.name), text: JSON.stringify(messages) });
    const step = (tools?.length && steps.shift()) || say('Finished.');
    return { content: [step], model, stop_reason: step.type === 'tool_use' ? 'tool_use' : 'end_turn', usage: {} };
  };
  return seen;
}
const folder = () => fs.mkdtempSync(path.join(os.tmpdir(), 'drops-sdk-project-'));
const base = (project, more = {}) => ({ project, model: 'claude-haiku-5-5', effort: 'low', prompt: 'What is the stock of A-7?', ...more });

test('a tool of the program is offered, its input is checked, and its answer reaches the model', async (t) => {
  const got = [], seen = play(t, [use('mcp__program__stock', { id: 7 }), use('mcp__program__stock', { id: 'A-7' }), say('There are 12.')]);
  const stock = tool({ name: 'stock', description: 'Stock of a part', input: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }, readOnly: true, run: ({ id }) => { got.push(id); return { id, pieces: 12 }; } });
  const events = [];
  for await (const e of query(base(folder(), { tools: [stock] }))) events.push(e);
  assert.ok(seen[0].tools.includes('mcp__program__stock'), seen[0].tools.join(' '));
  assert.deepEqual(got, ['A-7'], 'a wrong input never reaches the function');
  assert.match(seen[1].text, /"is_error":true/);
  assert.match(seen[2].text, /pieces[^0-9]+12/);
  const last = events.at(-1);
  assert.equal(last.type, 'result');
  assert.equal(last.answer, 'There are 12.');
  assert.equal(events.filter((e) => e.type === 'tool-start').length, 2);
});

test('nothing that needs a permission is done without approve, and only a real yes counts', async (t) => {
  for (const [approve, there] of [[undefined, false], [() => 'yes', false], [(p) => { assert.equal(p.tool, 'write_file'); return true; }, true]]) {
    play(t, [use('write_file', { path: 'a.txt', content: 'hi' })]);
    const dir = folder();
    await run(base(dir, { prompt: 'Write a.txt', ...(approve ? { approve } : {}) }));
    assert.equal(fs.existsSync(path.join(dir, 'a.txt')), there, String(approve));
  }
});

test('a session goes on where it stopped, two runs wait for each other, and leaving the loop stops the work', async (t) => {
  const dir = folder(), session = path.join(dir, 'chat.json');
  play(t, [say('Noted: blue.')]);
  await run(base(dir, { prompt: 'Remember the colour blue.', session }));
  const seen = play(t, [say('Blue.')]);
  assert.equal((await run(base(dir, { prompt: 'Which colour?', session }))).answer, 'Blue.');
  assert.match(seen[0].text, /Remember the colour blue/);

  let now = 0, most = 0;
  providers.callModel = async ({ model, signal }) => { most = Math.max(most, ++now); await new Promise((r) => { const w = setTimeout(r, 60); signal?.addEventListener('abort', () => { clearTimeout(w); r(); }, { once: true }); }); now--; return { content: [say('ok')], model, stop_reason: 'end_turn', usage: {} }; };
  await Promise.all([run(base(folder())), run(base(folder()))]);
  assert.equal(most, 1);

  let stopped = false, calls = 0;
  providers.callModel = ({ model, signal }) => calls++ ? new Promise((_r, no) => { signal.addEventListener('abort', () => { stopped = true; no(new Error('aborted')); }, { once: true }); })
    : Promise.resolve({ content: [use('list_dir', { path: '.' })], model, stop_reason: 'tool_use', usage: {} });
  for await (const e of query(base(folder()))) if (e.type === 'tool-end') { while (calls < 2) await new Promise((r) => setTimeout(r, 20)); break; }
  assert.equal(stopped, true);

  const ac = new AbortController(); calls = 1;
  setTimeout(() => ac.abort(), 300);
  assert.equal((await run(base(folder(), { signal: ac.signal }))).ok, false);
});

test('wrong options are said at once', async () => {
  const dir = folder();
  await assert.rejects(run({ project: dir }), /prompt must be/);
  await assert.rejects(run(base(dir, { modle: 'x' })), /Unknown option "modle"/);
  await assert.rejects(run(base(dir, { mode: 'god' })), /Unknown mode/);
  await assert.rejects(run(base(path.join(dir, 'no'))), /No such project folder/);
  assert.throws(() => tool({ name: 'a b', description: 'x', run() {} }), /needs a name/);
  assert.throws(() => tool({ name: 'a', run() {} }), /needs a description/);
});
