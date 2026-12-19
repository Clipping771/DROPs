// A small model read for 25 minutes after it had found all three bugs, and ran out of time before the tests.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { endlessReadingNote } = require('../src/main/harness-discipline');
const providers = require('../src/main/providers');
const { AgentSession } = require('../src/main/agent');

const read = [{ name: 'read_file' }], edit = [{ name: 'read_file' }, { name: 'edit_file' }], check = [{ name: 'shell' }];
const todos = [{ content: 'Fix the stuck drag', status: 'in_progress' }];
const notes = (data, steps) => { const run = {}; return steps.map((uses, i) => (endlessReadingNote(data, run, uses) ? i + 1 : 0)).filter(Boolean); };

test('only a row of reading steps inside a started task is pointed out, a few times at most', () => {
  assert.deepEqual(notes({ todos }, Array(6).fill(read)), [5]);
  assert.deepEqual(notes({ todos }, [read, read, read, read, edit, read, read, read, read]), [], 'an edit starts the count again');
  assert.deepEqual(notes({ todos }, Array(8).fill(check)), [], 'running tests is not reading');
  assert.deepEqual(notes({ todos: [{ content: 'x', status: 'pending' }] }, Array(9).fill(read)), [], 'looking around before the work starts is fine');
  for (const mode of ['plan', 'architect', 'review']) assert.deepEqual(notes({ todos, mode }, Array(9).fill(read)), [], mode);
  assert.deepEqual(notes({ todos }, Array(40).fill(read)), [5, 10, 15]);
});

test('the model gets the reminder with its tool results', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-reading-'));
  for (let i = 0; i < 9; i++) fs.writeFileSync(path.join(dir, `f${i}.txt`), `file ${i}\n`);
  const orig = providers.callModel;
  let step = 0; const heard = [];
  providers.callModel = async ({ messages }) => {
    const last = messages.at(-1);
    if (last.role === 'user' && last.content.some((b) => b.type === 'text' && /steps only read files/.test(b.text))) heard.push(step);
    step++;
    const use = (name, input) => ({ content: [{ type: 'tool_use', id: `u${step}`, name, input }], model: 'fake', stop_reason: 'tool_use', usage: {} });
    if (step === 1) return use('todo_write', { todos: [{ id: 'a', content: 'Fix the drag', status: 'in_progress' }] });
    if (step <= 7) return use('read_file', { path: `f${step}.txt` });
    return { content: [{ type: 'text', text: 'Nothing to change.' }], model: 'fake', stop_reason: 'end_turn', usage: {} };
  };
  const data = { id: 'reading', title: 'x', projectDir: dir, messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {}, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0 } };
  const agent = new AgentSession(data, { send: () => {}, save: () => {}, getSettings: () => ({ completionAudit: false, crossModelGate: false }), getApiKey: () => 'x', getGeminiKey: () => null });
  t.after(() => { providers.callModel = orig; agent.dispose(); fs.rmSync(dir, { recursive: true, force: true }); });
  await agent.send('fix the drag', { model: 'ollama:gemma4:4b', effort: 'low', mode: 'yolo' });
  assert.deepEqual(heard, [6], 'once, after five reading steps');
});
