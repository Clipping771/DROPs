// A model that says nothing, or says "done" without doing anything, does not end the work.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.APPDATA = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-silent-test-'));
const providers = require('../src/main/providers');
const { AgentSession } = require('../src/main/agent');

const text = (t) => ({ content: [{ type: 'text', text: t }], stop_reason: 'end_turn' });
const use = (name, input) => ({ content: [{ type: 'tool_use', id: `t${Math.random()}`, name, input }], stop_reason: 'tool_use' });
const EMPTY = { content: [], stop_reason: 'end_turn' }, THINKS = { content: [{ type: 'thinking', thinking: 'I should write the file.' }], stop_reason: 'end_turn' };
const WRITE = use('write_file', { path: 'hello.txt', content: 'hello\n' });

/** Runs one request against a scripted model. */
async function run(script, { ask = 'Create hello.txt with the text hello.', messages = [], before = undefined, effort = 'low' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-silent-')), sent = [], efforts = [], events = [], real = providers.callModel;
  let i = 0;
  before?.(dir);
  providers.callModel = async ({ tools, messages: m, effort: e }) => {
    if (!tools.length) return { ...text('[]'), model: 'fake', usage: {} };
    sent.push(JSON.stringify(m)); efforts.push(e);
    if (script[i] instanceof Error) throw script[i++];
    return { ...structuredClone((typeof script[i] === 'function' ? script[i++](dir) : script[i++]) || text('It is there.')), model: 'fake', usage: {} };
  };
  const data = { id: 's', title: 'New session', projectDir: dir, messages, archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {}, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0 } };
  const agent = new AgentSession(data, { send: (_id, type, p) => events.push({ type, ...p }), save() {}, getSettings: () => ({ evidenceCheck: false, lessons: false }), getApiKey: () => 'x', getGeminiKey: () => null });
  try {
    await agent.send(ask, { model: 'claude-opus-5-5', effort, mode: 'yolo' });
    return { data, sent, efforts, events, files: fs.readdirSync(dir, { recursive: true }).map((f) => String(f).replace(/\\/g, '/')).filter((f) => !f.startsWith('.')).sort(), made: fs.existsSync(path.join(dir, 'hello.txt')), last: JSON.stringify(data.messages.at(-1).content), done: events.find((e) => e.type === 'done') };
  } finally { providers.callModel = real; agent.dispose(); fs.rmSync(dir, { recursive: true, force: true }); }
}

test('an empty answer, or one that only thinks, is asked again and the work gets done', async () => {
  for (const silent of [EMPTY, THINKS]) {
    const r = await run([silent, WRITE]);
    assert.ok(r.made, 'the file was written');
    assert.match(r.sent[1], /\[DROPs report\] Your last reply was empty/);
    assert.doesNotMatch(JSON.stringify(r.data.messages), /no response/);
  }
  const middle = await run([WRITE, EMPTY, THINKS, text('It is there.')]);
  assert.match(middle.sent[2], /If work is left, do the next step now/, 'in the middle of the work it may go on, not only report');
  const roles = middle.data.messages.map((m) => m.role);
  assert.ok(roles.every((x, i) => x !== roles[i - 1]), `user and assistant take turns: ${roles}`);
});

test('a model that stays silent is given up after a few tries, and the chat says so', async () => {
  const r = await run(Array.from({ length: 30 }, () => THINKS));
  assert.equal(r.sent.length, 4);
  assert.match(r.last, /\(no response\)/);
  assert.equal(r.done.emptyResponse, true, 'the window shows the button to try again');
});

test('"done" without any work is sent back; when it stays so, the answer carries a label', async () => {
  const back = await run([text('Done: hello.txt was created.'), WRITE]);
  assert.ok(back.made);
  assert.match(back.sent[1], /you changed no file and ran no command/);
  const never = await run(Array.from({ length: 9 }, () => text('Done: hello.txt was created.')));
  assert.equal(never.sent.length, 3);
  assert.match(never.last, /no file was changed and no command ran/);
  for (const [ask, reply] of [['What does this project do?', 'It was created to test things.'], ['Fix the date.', 'Which date do you mean: the one that was added in the list?'],
    ['Create hello.txt', 'hello.txt is already there, so nothing was changed.'], ['Write a short poem about rain', 'Rain on the roof,\nthe street is a river.']]) {
    assert.equal((await run([text(reply)], { ask })).sent.length, 1, ask);
  }
});

test('the last check leaves no script behind and costs no request for that; a file of the user with that name stays', async () => {
  const SRC = use('write_file', { path: 'src/a.js', content: 'exports.up = (s) => String(s).toUpperCase();\n' });
  const TST = use('write_file', { path: 'a.test.js', content: "require('node:test')('up', () => require('node:assert').equal(require('./src/a').up('x'), 'X'));\n" });
  const script = (body) => [SRC, TST, use('shell', { command: 'node --test a.test.js' }), text('Every name works.'), use('write_file', { path: 'tmp-check.js', content: body }), use('shell', { command: "node -e \"require('fs').copyFileSync('src/a.js','src/tmp-check-old.js')\"; node tmp-check.js" })];
  const ask = 'Write a.js with up(name) that works for every name, and a test.';
  const good = await run([...script("console.log('ok', require('./src/a').up('b'));\n"), text('a.js works for every name; the test passes.')], { ask });
  assert.match(good.sent.at(-2) + good.sent.at(-3), /DROPs last check/);
  assert.equal(good.sent.length, 7, 'no request more than the script gave');
  assert.deepEqual(good.files, ['a.test.js', 'src', 'src/a.js']);
  assert.equal(good.done.result?.state, 'verified');
  const bad = await run([...script("console.log('FAIL'); process.exit(1);\n"), ...Array.from({ length: 12 }, () => text('Everything works.'))], { ask });
  assert.ok(bad.sent.length > 7, 'a script that fails is not passed over');
  assert.notEqual(bad.done.result?.state, 'verified');
  assert.deepEqual(bad.files, ['a.test.js', 'src', 'src/a.js']);
  const mine = await run([SRC, TST, use('shell', { command: 'node --test a.test.js' }), text('Every name works.'), text('Every name works.')], { ask, before: (dir) => fs.writeFileSync(path.join(dir, 'tmp-check.js'), '1;') });
  assert.ok(mine.files.includes('tmp-check.js'));
  // The time a file was made is not enough: one that appears while the agent works, and that it never named, is not its own.
  const late = await run([SRC, TST, use('shell', { command: 'node --test a.test.js' }), (dir) => { fs.writeFileSync(path.join(dir, 'tmp-check.js'), '1;'); return text('Every name works.'); }, text('Every name works.')], { ask });
  assert.ok(late.files.includes('tmp-check.js'));
});

// 30 December 2026, in the first real run of the benchmark: the check had passed and DROPs had removed the script, then it
// sent the agent back because the plan still said "clean up tmp-check.js". Three requests and 20 seconds for nothing.
test('plan steps about the throwaway script are settled when it passed; a step about the work itself is not', async () => {
  const SRC = use('write_file', { path: 'src/a.js', content: 'exports.up = (s) => String(s).toUpperCase();\n' });
  const TST = use('write_file', { path: 'a.test.js', content: "require('node:test')('up', () => require('node:assert').equal(require('./src/a').up('x'), 'X'));\n" });
  const ask = 'Write a.js with up(name) that works for every name, and a test.';
  const go = (step, body = "console.log('ok', require('./src/a').up('b'));\n") => run([SRC, TST, use('shell', { command: 'node --test a.test.js' }), text('Every name works.'),
    use('todo_write', { todos: [{ content: 'Write a.js and its test', status: 'completed' }, { content: 'Break-attempt tmp-check.js on 8 inputs', status: 'in_progress' }, { content: step, status: 'pending' }] }),
    use('write_file', { path: 'tmp-check.js', content: body }), use('shell', { command: 'node tmp-check.js' }), ...Array.from({ length: 12 }, () => text('a.js works for every name; the test passes.'))], { ask });
  const unfinished = (r) => r.sent.some((x) => /plan still has unfinished items/.test(x));
  const good = await go('Clean up tmp-check.js and report');
  assert.ok(!unfinished(good), 'nothing is left to do');
  assert.ok(good.data.todos.every((x) => x.status === 'completed'));
  assert.ok(unfinished(await go('Add the README')), 'real work that is open');
  assert.ok(unfinished(await go('Put the inputs of tmp-check.js into a.test.js')), 'a step that also names a file of the project');
  assert.ok(unfinished(await go('Clean up tmp-check.js and report', "console.log('FAIL'); process.exit(1);\n")), 'the script failed');
});

// 30 December 2026, 11 real runs: the last check took 28% of all the time and never raised the score. Its first answer alone took
// up to 157 s: up to 29,000 characters of thinking and a script of up to 176 lines. In one run it led to 1,127 s of extras nobody asked for.
test('the last check is short: one answer with low effort, a small script, and no work beyond the request', async () => {
  const SRC = use('write_file', { path: 'src/a.js', content: 'exports.up = (s) => String(s).toUpperCase();\n' });
  const TST = use('write_file', { path: 'a.test.js', content: "require('node:test')('up', () => require('node:assert').equal(require('./src/a').up('x'), 'X'));\n" });
  const r = await run([SRC, TST, use('shell', { command: 'node --test a.test.js' }), text('Every name works.'),
    use('write_file', { path: 'tmp-check.js', content: "console.log('ok', require('./src/a').up('b'));\n" }), use('shell', { command: 'node tmp-check.js' }), text('a.js works for every name; the test passes.')],
  { ask: 'Write a.js with up(name) that works for every name, and a test.', effort: 'medium' });
  const at = r.sent.findIndex((x) => /\[DROPs last check\]/.test(x));
  assert.equal(at, 4);
  assert.deepEqual(r.efforts.map((x) => x === 'low'), [false, false, false, false, true, false, false], 'only the answer that writes the script');
  assert.match(r.sent[at], /at most 40 lines/);
  assert.match(r.sent[at], /only what breaks something the request asks for/i);
  assert.equal(r.done.result?.state, 'verified');
});

test('a tool call the server could not read is asked for again, also when part of the answer was shown', async () => {
  for (const [message, extra] of [['500 parse Glimmer call to write_file: missing ATEM function_calls wrapper', { status: 500, partialStream: true }], ['error parsing tool call: raw=..., err=invalid character', { status: 500 }], ['parse Glimmer call to write_file: x', {}]]) {
    const r = await run([Object.assign(new Error(message), extra), WRITE]);
    assert.ok(r.made, message);
    assert.match(r.sent[1], /Your last tool call did not arrive/);
  }
  const never = await run(Array.from({ length: 9 }, () => Object.assign(new Error('500 parse Glimmer call to write_file: x'), { status: 500 })));
  assert.equal(never.sent.length, 3, 'two more tries, then the error is shown');
  assert.ok(never.events.some((e) => e.type === 'error'));
  assert.equal(providers.unreadableCall(Object.assign(new Error('invalid tool calls in messages.3'), { status: 400 })), false, 'a refused request is our mistake');
  assert.equal(providers.unreadableCall(Object.assign(new Error('Internal server error'), { status: 500 })), false);
});

test('a chat that ended while a tool ran can go on: the call gets a result', async () => {
  const r = await run([WRITE], { ask: 'continue', messages: [{ role: 'user', content: 'Create hello.txt' }, { role: 'assistant', content: [{ type: 'tool_use', id: 'dead', name: 'write_file', input: { path: 'hello.txt', content: 'x' } }] }] });
  const first = JSON.parse(r.sent[0]);
  assert.deepEqual([first[2].role, first[2].content[0].type, first[2].content[0].tool_use_id], ['user', 'tool_result', 'dead']);
  assert.ok(r.made);
});

test('a model that goes round in circles is stopped and the work goes on', async () => {
  const { detectRepetitionLoop, callWithRetry } = providers;
  const unit = 'Wait, maybe the file has to be written first. Let me think again. ';
  assert.equal(detectRepetitionLoop(unit.repeat(6), 8), null, 'thinking may go over a thing a few times');
  assert.ok(detectRepetitionLoop(unit.repeat(8), 8));
  assert.equal(detectRepetitionLoop('-'.repeat(900), 8), null, 'a drawing');
  let sentOut = 0;
  const res = await callWithRetry({ model: 'm', maxRetryBudgetMs: 0, emit() {}, _callOne: async ({ emit, signal }) => {
    for (let i = 0; i < 5000; i++) { signal.throwIfAborted(); emit('thinking-delta', { index: 0, text: unit }); sentOut = i; }
    return { content: [{ type: 'text', text: 'late' }], usage: {} };
  } });
  assert.ok(sentOut < 40, `stopped after ${sentOut} pieces`);
  assert.equal(res.looped, true);
  const LOOPED = { ...text('Round and round.\n\n[DROPs stopped a model repetition loop.]'), looped: true };
  const r = await run([LOOPED, WRITE]);
  assert.ok(r.made);
  assert.match(r.sent[1], /Your last reply repeated itself and was stopped/);
  assert.equal((await run(Array.from({ length: 9 }, () => LOOPED), { ask: 'What is this?' })).sent.length, 3, 'given up after two more tries');
});

test('a long job goes on when the server never says how full the context is', async () => {
  const model = 'cp_quiet:m', LIMIT = 16384, parts = 14;
  let refused = 0;
  const size = (m) => Math.round(m.length / 3.6);
  const steps = Array.from({ length: parts }, (_, k) => [use('read_file', { path: `in${k}.txt` }), use('write_file', { path: `out${k}.txt`, content: 'KEEP-ME-77\n' })]).flat();
  const real = providers.callModel, realComplete = providers.complete;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-silent-'));
  for (let k = 0; k < parts; k++) fs.writeFileSync(path.join(dir, `in${k}.txt`), `part ${k} has a line with words\n`.repeat(300));
  let i = 0, forgot = 0;
  providers.complete = async () => 'Goal: write the out files.';
  providers.callModel = async ({ tools, system, messages }) => {
    if (!tools.length) return { ...text('[]'), model: 'fake', usage: {} };
    const sent = JSON.stringify(messages), n = size(sent + system + JSON.stringify(tools));
    if (n > LIMIT) { refused++; throw Object.assign(new Error(`This model's maximum context length is ${LIMIT} tokens. However, your messages resulted in ${n} tokens.`), { status: 400 }); }
    if (!sent.includes('KEEP-ME-77')) forgot++;
    return { ...structuredClone(steps[i++] || text('Every out file is written.')), model: 'fake', usage: {} };
  };
  const data = { id: 'q', title: 't', projectDir: dir, messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {}, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0 } };
  const set = { evidenceCheck: false, lessons: false, customProviders: [{ id: 'cp_quiet', label: 'Q', baseURL: 'http://127.0.0.1:9/v1', models: [] }] };
  const agent = new AgentSession(data, { send() {}, save() {}, getSettings: () => set, getApiKey: () => 'x', getGeminiKey: () => null, getProviderKey: () => 'none' });
  try {
    await agent.send('For each inN.txt write outN.txt. Every out file holds the mark KEEP-ME-77.', { model, effort: 'low', mode: 'yolo' });
    assert.equal(fs.readdirSync(dir).filter((f) => f.startsWith('out')).length, parts);
    assert.ok(data.compactions.length > 0, 'older steps were summarized');
    assert.ok(refused <= 2, `refused ${refused} times`);
    assert.equal(forgot, 0, 'the wish of the user stays in every request');
  } finally { providers.callModel = real; providers.complete = realComplete; agent.dispose(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the end of a long output, where the error stands, reaches the summary of older steps', () => {
  const { transcriptText } = require('../src/main/context');
  const out = `> npm test\n${'ok a test that passed\n'.repeat(600)}not ok 601 - total is 12, expected 10`;
  const t = transcriptText([{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', is_error: true, content: out }] }]);
  assert.match(t, /> npm test/);
  assert.match(t, /total is 12, expected 10/);
  assert.ok(t.length < 4300, String(t.length));
});

test('a server that cuts answers off when its context is full, without saying so, is understood', async () => {
  const model = 'cp_wall:m', LIMIT = 16384, parts = 12, remembered = [];
  const steps = Array.from({ length: parts }, (_, k) => [use('read_file', { path: `in${k}.txt` }), use('write_file', { path: `out${k}.txt`, content: 'KEEP-ME-77\n' })]).flat();
  const real = providers.callModel, realComplete = providers.complete;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-silent-'));
  for (let k = 0; k < parts; k++) fs.writeFileSync(path.join(dir, `in${k}.txt`), `part ${k} has a line with words\n`.repeat(300));
  let i = 0, cut = 0;
  providers.complete = async () => 'Goal: write the out files.';
  providers.callModel = async ({ tools, system, messages }) => {
    if (!tools.length) return { ...text('[]'), model: 'fake', usage: {} };
    const n = Math.min(LIMIT - 18, Math.round((JSON.stringify(messages) + system + JSON.stringify(tools)).length / 3.6));
    if (n + 600 > LIMIT) { cut++; return { content: [{ type: 'text', text: 'I will now wri' }], stop_reason: 'max_tokens', model: 'fake', usage: { input_tokens: n, output_tokens: LIMIT - n } }; }
    return { ...structuredClone(steps[i++] || text('Every out file is written.')), model: 'fake', usage: { input_tokens: n, output_tokens: 40 } };
  };
  const data = { id: 'w', title: 't', projectDir: dir, messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {}, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0 } };
  const set = { evidenceCheck: false, lessons: false, customProviders: [{ id: 'cp_wall', label: 'W', baseURL: 'http://127.0.0.1:9/v1', models: [] }] };
  const agent = new AgentSession(data, { send() {}, save() {}, getSettings: () => set, getApiKey: () => 'x', getGeminiKey: () => null, getProviderKey: () => 'none', rememberContextWindow: (m, n) => remembered.push([m, n]) });
  try {
    await agent.send('For each inN.txt write outN.txt. Every out file holds the mark KEEP-ME-77.', { model, effort: 'low', mode: 'yolo' });
    assert.equal(fs.readdirSync(dir).filter((f) => f.startsWith('out')).length, parts);
    assert.deepEqual(remembered[0], [model, LIMIT], 'known for the next chat too');
    assert.ok(cut <= 2, `cut ${cut} times`);
    assert.doesNotMatch(JSON.stringify(data.messages), /I will now wri/, 'the piece of an answer is not kept');
  } finally { providers.callModel = real; providers.complete = realComplete; providers.forgetContextWindows((id) => id === model); agent.dispose(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a tool call cut in the middle because the chat is full: DROPs makes room before it asks again', async () => {
  const model = 'cp_cut:m', LIMIT = 16384, parts = 12, real = providers.callModel, realComplete = providers.complete;
  const steps = Array.from({ length: parts }, (_, k) => [use('read_file', { path: `in${k}.txt` }), use('write_file', { path: `out${k}.txt`, content: 'KEEP-ME-77\n' })]).flat();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-silent-'));
  for (let k = 0; k < parts; k++) fs.writeFileSync(path.join(dir, `in${k}.txt`), `part ${k} has a line with words\n`.repeat(200));
  let i = 0, cut = 0; const remembered = [];
  providers.complete = async () => 'Goal: write the out files.';
  providers.callModel = async ({ tools, system, messages }) => {
    if (!tools.length) return { ...text('[]'), model: 'fake', usage: {} };
    const n = Math.round((JSON.stringify(messages) + system + JSON.stringify(tools)).length / 3.6);
    if (n + 600 > LIMIT) { cut++; throw Object.assign(new Error('500 parse Glimmer call to write_file: missing ATEM function_calls wrapper'), { status: 500 }); }
    return { ...structuredClone(steps[i++] || text('Every out file is written.')), model: 'fake', usage: { input_tokens: n, output_tokens: 40 } };
  };
  const data = { id: 'u', title: 't', projectDir: dir, messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {}, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0 } };
  const set = { evidenceCheck: false, lessons: false, customProviders: [{ id: 'cp_cut', label: 'W', baseURL: 'http://127.0.0.1:9/v1', models: [] }] };
  const agent = new AgentSession(data, { send() {}, save() {}, getSettings: () => set, getApiKey: () => 'x', getGeminiKey: () => null, getProviderKey: () => 'none', rememberContextWindow: (m, n) => remembered.push([m, n]) });
  try {
    await agent.send('For each inN.txt write outN.txt. Every out file holds the mark KEEP-ME-77.', { model, effort: 'low', mode: 'yolo' });
    assert.equal(fs.readdirSync(dir).filter((f) => f.startsWith('out')).length, parts);
    assert.ok(cut <= 3, `cut ${cut} times`);
    assert.ok(remembered.length === (cut >= 2 ? 1 : 0) && remembered.every(([, n]) => n === LIMIT), 'kept as the size of the server only after a second cut');
  } finally { providers.callModel = real; providers.complete = realComplete; providers.forgetContextWindows((id) => id === model); agent.dispose(); fs.rmSync(dir, { recursive: true, force: true }); }
});
