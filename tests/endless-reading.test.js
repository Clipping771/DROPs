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
const notes = (data, steps, seconds = 40) => { const run = {}; return steps.map((uses, i) => (endlessReadingNote(data, run, uses, 1e6 + i * seconds * 1000) ? i + 1 : 0)).filter(Boolean); };

test('only a row of reading steps inside a started task is pointed out, a few times at most', () => {
  assert.deepEqual(notes({ todos }, Array(6).fill(read)), [5]);
  assert.deepEqual(notes({ todos }, [read, read, read, read, edit, read, read, read, read]), [], 'an edit starts the count again');
  assert.deepEqual(notes({ todos }, Array(8).fill(check)), [], 'running tests is not reading');
  assert.deepEqual(notes({ todos: [{ content: 'x', status: 'pending' }] }, Array(9).fill(read)), [], 'looking around before the work starts is fine');
  for (const mode of ['plan', 'architect', 'review']) assert.deepEqual(notes({ todos, mode }, Array(9).fill(read)), [], mode);
  assert.deepEqual(notes({ todos }, Array(40).fill(read)), [5, 10, 15, 20]);
  assert.deepEqual(notes({ todos }, Array(4).fill(read), 200), [3], 'slow steps count sooner');
  assert.deepEqual(notes({ todos }, Array(20).fill(read), 5), [], 'quick looks at the start are normal');
  assert.deepEqual(notes({ todos }, Array(30).fill(read), 5), [25], 'but not for minutes on end');
});

test('the model gets the reminder with its tool results', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-reading-'));
  for (let i = 0; i < 9; i++) fs.writeFileSync(path.join(dir, `f${i}.txt`), `file ${i}\n`);
  const orig = providers.callModel;
  let step = 0; const heard = [];
  const now = Date.now; let clock = now();
  Date.now = () => clock;
  providers.callModel = async ({ messages }) => {
    clock += 40_000;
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
  t.after(() => { Date.now = now; providers.callModel = orig; agent.dispose(); fs.rmSync(dir, { recursive: true, force: true }); });
  await agent.send('fix the drag', { model: 'ollama:gemma4:4b', effort: 'low', mode: 'yolo' });
  assert.deepEqual(heard, [6], 'once, after five reading steps');
});

test('a helper agent at its step limit is told to write its report, and what it found is not lost', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-helper-'));
  fs.writeFileSync(path.join(dir, 'a.txt'), 'the answer is in a.txt\n');
  const orig = providers.callModel;
  const data = { id: 'helper', title: 'x', projectDir: dir, messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {}, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0 } };
  const agent = new AgentSession(data, { send: () => {}, save: () => {}, getSettings: () => ({}), getApiKey: () => 'x', getGeminiKey: () => null });
  t.after(() => { providers.callModel = orig; agent.dispose(); fs.rmSync(dir, { recursive: true, force: true }); });
  const help = async (obeys) => {
    let step = 0;
    providers.callModel = async ({ messages }) => {
      step++;
      if (obeys && messages.at(-1).content.some((b) => b.type === 'text' && /report now/.test(b.text))) return { content: [{ type: 'text', text: 'It is in a.txt.' }], model: 'fake', stop_reason: 'end_turn', usage: {} };
      return { content: [{ type: 'text', text: `Looked at a.txt (${step}).` }, { type: 'tool_use', id: `h${step}`, name: 'read_file', input: { path: 'a.txt' } }], model: 'fake', stop_reason: 'tool_use', usage: {} };
    };
    const r = await agent.runTask({ id: `task-${obeys}`, input: { description: 'find it', prompt: 'Where is the answer?' } }, {}, { model: 'ollama:gemma4:4b', effort: 'low' });
    return { text: String(r.content), error: !!r.is_error, step };
  };
  const told = await help(true);
  assert.deepEqual([told.text, told.error, told.step], ['It is in a.txt.', false, 24]);
  const stubborn = await help(false);
  assert.equal(stubborn.error, false);
  assert.match(stubborn.text, /step limit[\s\S]*Looked at a\.txt/);
});

test('browser and start_process before any edit count toward endlessReadingNote', () => {
  const browseSteps = [
    [{ name: 'read_file' }],
    [{ name: 'read_file' }],
    [{ name: 'start_process' }],
    [{ name: 'browser' }],
    [{ name: 'browser' }],
  ];
  assert.deepEqual(notes({ todos }, browseSteps, 40), [5], 'inspecting via server+browser without editing should remind');
  const afterEditRun = { edited: true };
  const postEdit = browseSteps.map((u, i) => (endlessReadingNote({ todos }, afterEditRun, u, 1e6 + i * 40_000) ? i + 1 : 0)).filter(Boolean);
  assert.deepEqual(postEdit, [], 'browser verification after an edit is normal');
});

// One real run of a game: nine files of 2,000 lines before the first start, and "3 of 10" in the plan when steps 4 to 8 were written.
test('a plan that stays behind the work is asked for, and much new code is started before more is written', () => {
  const { driftNote } = require('../src/main/harness-discipline');
  const write = (n, size = 9000) => [{ name: 'write_file', input: { path: `js/part${n}.js`, content: 'x'.repeat(size) } }], look = [{ name: 'read_file', input: { path: 'a.js' } }];
  const data = { mode: 'yolo', todos: [{ content: 'Build the city', status: 'in_progress' }, { content: 'Cars', status: 'pending' }] }, run = {}, said = [];
  for (let i = 1; i <= 14; i++) { const note = driftNote(data, run, write(i)); if (note) said.push([i, note]); assert.equal(driftNote(data, run, look), null, 'reading is no progress'); }
  assert.deepEqual(said.map(([i]) => i), [4, 13]);
  assert.match(said[0][1], /4 files are written and nothing was started/); assert.match(said[1][1], /12 steps changed files, but the plan still says "Build the city"/);
  // A plan kept in step, work that is tried, and small work hear nothing.
  const kept = {}; for (let i = 1; i <= 30; i++) { data.todos[0].content = `part ${Math.floor(i / 8)}`; assert.equal(driftNote(data, kept, i % 3 ? write(1, 50) : [{ name: 'browser', input: {} }]), null); }
  assert.equal(driftNote({ mode: 'plan', todos: data.todos }, {}, write(1)), null);
  const none = {}; for (let i = 1; i <= 14; i++) assert.equal(driftNote({ mode: 'yolo', todos: [] }, none, write(1, 50)), null);
});

// The second run of the same game: ten minutes and 64 web pages in search of models, most of them already on the disk.
test('a long search for files ends in building, with the list of what is there', (t) => {
  const fs = require('node:fs'), path = require('node:path'), dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'drops-hunt-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { driftNote } = require('../src/main/harness-discipline'), { assetsOutline } = require('../src/main/code-outline');
  const put = (n) => { fs.mkdirSync(path.dirname(path.join(dir, n)), { recursive: true }); fs.writeFileSync(path.join(dir, n), 'x'); };
  const data = { projectDir: dir, mode: 'yolo', lastUserGoal: { at: Date.now() - 1000 }, turns: [], todos: [{ content: 'Build the city', status: 'in_progress' }] }, page = [{ name: 'fetch_url', input: { url: 'x' } }], run = { planRequired: true };
  assert.equal(assetsOutline(data), ''); put('assets/models/taxi.glb'); put('assets/models/bus.glb'); put('node_modules/a/b.png'); put('notes.txt');
  const said = []; for (let i = 1; i <= 90; i++) { const n = driftNote(data, run, page); if (n) said.push([i, n]); }
  assert.deepEqual(said.map(([i]) => i), [20, 40, 60]); assert.match(said[0][1], /assets\/models\/ \(2\): bus\.glb, taxi\.glb/); assert.doesNotMatch(said[0][1], /node_modules|notes/);
  // Research without a build, and searches between which something is built, are left alone; files from before the request are no news.
  const free = {}; for (let i = 0; i < 50; i++) assert.equal(driftNote(data, free, page), null);
  const builds = { planRequired: true }; for (let i = 1; i <= 50; i++) { data.todos[0].content = `s${i}`; assert.equal(driftNote(data, builds, i % 15 ? page : [{ name: 'write_file', input: { path: 'a.js', content: 'x' } }]), null); }
  assert.equal(assetsOutline({ ...data, lastUserGoal: { at: Date.now() + 60_000 } }), '');
});

// The words of a real run: the same checks failed for 20 minutes while the test page was rewritten, never the game.
test('the same failed checks again and again are named, with what was changed meanwhile', () => {
  const { sameFailNote, failedChecks } = require('../src/main/harness-discipline');
  const out = (n, more = '') => `Visible text:\nbooting\nFAIL walk moves player \u2014 moved ${n}m\nPASS jump arcs \u2014 peak 1.0${n}\nFAIL F enters vehicle \u2014 near=sedan at ${n},1${more}`;
  const edit = [{ name: 'edit_file', input: { path: 'tools/qatest.html' } }], look = [{ name: 'browser', input: { action: 'wait' } }];
  const data = { mode: 'yolo' }, run = {}, said = [];
  for (let i = 1; i <= 9; i++) { assert.equal(sameFailNote(data, run, edit, [{ content: 'Edited' }]), null); const n = sameFailNote(data, run, look, [{ content: out(i) }]); if (n) said.push([i, n]); }
  assert.deepEqual(said.map(([i]) => i), [4, 8]);
  assert.match(said[0][1], /4 checks in a row.*"walk moves player", "F enters vehicle"\. Changed in between: tools\/qatest\.html/);
  const same = {}; sameFailNote(data, same, edit, [{}]); for (let i = 0; i < 9; i++) assert.equal(sameFailNote(data, same, look, [{ content: out(1) }]), null, 'nothing was changed in between');
  const better = {}; for (let i = 1; i <= 9; i++) { sameFailNote(data, better, edit, [{}]); assert.equal(sameFailNote(data, better, look, [{ content: i % 3 ? out(i) : 'PASS walk\nPASS car' }]), null, 'it passed in between'); }
  assert.equal(failedChecks('The build failed to start.\nno list here'), null);
  for (const n of [3, 9]) assert.deepEqual([...(failedChecks(`not ok ${n} - a car drives\nok 4 - b`) || [])], ['a car drives']);
});
