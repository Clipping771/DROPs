// An answer that is cut off while the model still thinks: its thoughts are not lost, and going in circles is noticed.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { AgentSession } = require('../src/main/agent');
const { draftsCode, repeatsItself } = require('../src/main/partial-answer');

/** A session whose model gives the scripted answers; each gets the request and may stream before it fails. */
async function run(t, answers, mode = 'ask', effort = 'low') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-partial-')), asked = [], efforts = [], notices = [];
  const data = { id: 'p', title: 'P', projectDir: dir, messages: [], turns: [], toolMeta: {}, changes: {}, usage: { input: 0, output: 0, cost: 0 } };
  const session = new AgentSession(data, { send: (_id, type, p) => { if (type === 'notice') notices.push(p?.message || ''); }, save: () => {}, getSettings: () => ({ autoVerify: false }) });
  t.after(() => { session.dispose(); fs.rmSync(dir, { recursive: true, force: true }); });
  session.requestModel = async (_label, request) => {
    asked.push(JSON.stringify(request.messages)); efforts.push(request.effort);
    return answers[Math.min(asked.length, answers.length) - 1](request);
  };
  await session.send('Write the glob matcher', { model: 'claude-haiku-4-5', effort, mode });
  return { asked, efforts, notices, data };
}
const cut = () => Object.assign(new Error('Provider timed out (maximum-duration after 900s).'), { status: 408, partialStream: true });
const done = () => ({ model: 'claude-haiku-4-5', content: [{ type: 'text', text: 'Done.' }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 5 } });
const think = (text) => ({ emit }) => { emit('thinking-delta', { index: 0, text }); throw cut(); };

test('thoughts of a cut answer go into the next request; only the newest are kept', async (t) => {
  const { asked, notices, data } = await run(t, [think('A recursive matcher with a memo table is fast enough.'), think('The leading dot needs its own rule.'), done]);
  assert.equal(asked.length, 3);
  assert.match(asked[1], /recursive matcher with a memo table[\s\S]*Do not start over/);
  assert.match(asked[2], /leading dot needs its own rule/);
  assert.doesNotMatch(asked[2], /memo table/);
  assert.match(notices.join(), /resuming from where it stopped/);
  assert.equal(data.messages.at(-1).content[0].text, 'Done.');
});

test('text that was already written is kept whatever the provider; nothing written is said plainly', async (t) => {
  const { asked } = await run(t, [({ emit }) => { emit('text-delta', { index: 0, text: 'First I looked at the parser.' }); throw cut(); }, done]);
  assert.match(asked[1], /First I looked at the parser/);
  const silent = await run(t, [() => { throw cut(); }, done]);
  assert.match(silent.notices.join(), /asking again/);
  assert.doesNotMatch(silent.notices.join(), /where it stopped/);
});

test('a model that thinks in circles is stopped and told so; long, varied thinking is left alone', async (t) => {
  const round = 'Wait, but the pattern could also contain a nested brace group, so I need to handle the comma inside of it before splitting. Let me think about this again from the start of the pattern. ';
  assert.equal(repeatsItself(round.repeat(12)), true);
  assert.equal(repeatsItself(round.repeat(3)), false);
  assert.equal(repeatsItself('-'.repeat(4000)), false);
  assert.equal(repeatsItself(Array.from({ length: 300 }, (_, i) => `Case ${i}: the word number ${i * 7} is compared with the letter at place ${i * 3}. `).join('')), false);
  const { asked, notices } = await run(t, [({ emit, signal }) => new Promise((_, fail) => {
    signal.addEventListener('abort', () => fail(new Error('aborted')), { once: true });
    for (let i = 0; i < 60 && !signal.aborted; i++) emit('thinking-delta', { index: 0, text: round });
  }), done]);
  assert.equal(asked.length, 2);
  assert.match(asked[1], /You repeated the same thought again and again/);
  assert.match(notices.join(), /going in circles/);
});


test('a program written in the thoughts is stopped and goes into its file; plain thinking and small sketches are left alone', async (t) => {
  const plan = 'The page keeps its bookings in one JSON file. ' + Array.from({ length: 30 }, (_, i) => `Rule ${i}: overlap number ${i * 3} is checked before saving.`).join(' ') + '\n';
  const code = (n) => Array.from({ length: n }, (_, i) => `  const slot${i} = freeSlots(day, ${i});\n  if (slot${i}.length) {\n    rows.push(slot${i}[0]);\n  }`).join('\n') + '\n';
  const words = Array.from({ length: 400 }, (_, i) => `Point ${i}: a booking of ${i} minutes ends before the shop closes, so it may stay.`).join('\n');
  assert.equal(draftsCode(plan + code(200)), true);
  assert.equal(draftsCode(words), false, 'long, but thoughts');
  assert.equal(draftsCode(words + code(15)), false, 'a sketch of 60 lines');
  assert.equal(draftsCode(code(30)), false, 'short');

  const drafts = (all) => ({ emit, signal }) => new Promise((ok, fail) => {
    signal.addEventListener('abort', () => fail(new Error('aborted')), { once: true });
    for (let i = 0; i < all.length && !signal.aborted; i += 1000) emit('thinking-delta', { index: 0, text: all.slice(i, i + 1000) });
    if (!signal.aborted) ok(done());
  });
  const long = plan + code(300);
  const { asked, notices, data } = await run(t, [drafts(long), done]);
  assert.equal(asked.length, 2);
  assert.match(asked[1], /keeps its bookings in one JSON file[\s\S]*\[\.\.\.\][\s\S]*freeSlots[\s\S]*Write the first file now/);
  assert.match(notices.join(), /in its thoughts; asking it to write the file now/);
  assert.equal(data.messages.at(-1).content[0].text, 'Done.');
  // A model that cannot do otherwise is left alone after the second time, and the task does not fail.
  const stubborn = await run(t, [drafts(long)]);
  assert.equal(stubborn.asked.length, 3);
  assert.equal(stubborn.data.messages.at(-1).content[0].text, 'Done.');
  assert.match(stubborn.asked[2], /write only ONE small file now/);
  assert.doesNotMatch(stubborn.asked[1], /ONE small file/);
  // The answer after a stopped draft is asked for with low effort, the ones after it as the user chose.
  const list = () => ({ ...done(), content: [{ type: 'tool_use', id: 'l1', name: 'list_dir', input: { path: '.' } }], stop_reason: 'tool_use' });
  const chosen = await run(t, [drafts(long), list, done], 'ask', 'high');
  assert.deepEqual(chosen.efforts, ['high', 'low', 'high']);
  const planning = await run(t, [drafts(long)], 'plan');
  assert.equal(planning.asked.filter((x) => /in your thoughts/.test(x)).length, 0, 'a plan writes no files');
});

test('a cut after a long silence asks for short tool calls, once; a quick cut does not', async (t) => {
  const real = Date.now;
  t.after(() => { Date.now = real; });
  const silent = ({ emit }) => { emit('text-delta', { index: 0, text: 'I will write the matcher.' }); const now = real(); Date.now = () => now + 300_000; throw Object.assign(new Error('terminated'), { partialStream: true }); };
  const { asked } = await run(t, [silent, () => { const now = Date.now(); Date.now = () => now + 300_000; throw Object.assign(new Error('503'), { status: 503 }); }, done]);
  assert.equal(asked.length, 3);
  assert.match(asked[1], /Keep every tool call short/);
  assert.equal(asked[2].split('Keep every tool call short').length, 2, 'said once');
  Date.now = real;
  const quick = await run(t, [() => { throw cut(); }, done]);
  assert.doesNotMatch(quick.asked[1], /Keep every tool call short/);
});

test('a tunnel that gave up waiting is not called offline', () => {
  const { friendly, tunnelOffline } = require('../src/main/oai');
  const error = (status) => Object.assign(new Error('x'), { status, headers: { 'ngrok-error-code': 'ERR_NGROK_3004' } });
  assert.equal(tunnelOffline(error(404)), true);
  assert.equal(tunnelOffline(error(503)), false);
  const settings = { customProviders: [{ id: 'cp_own', label: 'My server', baseURL: 'https://example.ngrok-free.app/v1', models: [] }] };
  assert.match(friendly(error(503), 'cp_own:bonsai-2:27b-q2_0', settings).message, /still busy/);
  assert.match(friendly(error(404), 'cp_own:bonsai-2:27b-q2_0', settings).message, /tunnel is offline/);
});

// 30 December 2026, a real run (algo-08): two tests failed, then the model only thought, 374 s and 414 s long, about what the
// cause could be. It wrote "let me run a debug script" and never did; the time was over and the task lost.
test('after a failed test a long thought without an action is stopped and an experiment is asked for', { timeout: 60_000 }, async (t) => {
  const use = (id, name, input) => () => ({ model: 'claude-haiku-4-5', content: [{ type: 'tool_use', id, name, input }], stop_reason: 'tool_use', usage: { input_tokens: 10, output_tokens: 5 } });
  const guess = Array.from({ length: 260 }, (_, i) => `Guess ${i}: perhaps the bound at depth ${i * 3} is cut too early, or row ${i * 7} is counted twice; the memo looks sound to me.`).join('\n');
  const thinks = (all) => ({ emit, signal }) => new Promise((ok, fail) => {
    signal.addEventListener('abort', () => fail(new Error('aborted')), { once: true });
    for (let at = 0; at < all.length && !signal.aborted; at += 200) emit('thinking-delta', { index: 0, text: all.slice(at, at + 200) });
    if (!signal.aborted) ok(done());
  });
  const code = use('w1', 'write_file', { path: 'a.js', content: 'module.exports = () => 1;\n' });
  const spec = (want) => use('w2', 'write_file', { path: 'a.test.js', content: `require('node:test')('a', () => require('node:assert').equal(require('./a')(), ${want}));\n` });
  const check = use('s1', 'shell', { command: 'node --test a.test.js' });
  const stopped = (r) => r.asked.filter((x, i) => i && /A check failed and you only thought about the cause/.test(x) && x !== r.asked[i - 1]).length;
  assert.ok(guess.length > 25_000 && !draftsCode(guess) && !repeatsItself(guess), 'neither a draft nor a circle: today nothing ends it');

  const stuck = await run(t, [code, spec(2), check, thinks(guess), done], 'yolo');
  assert.equal(stuck.asked.length, 5, 'the thought was ended and the model asked again');
  assert.match(stuck.asked[4], /A check failed and you only thought about the cause[\s\S]*Guess \d+[\s\S]*one small experiment/);
  assert.match(stuck.notices.join(), /asking it to try something small/);

  // Twice for one answer at most: then it may think to the end.
  const stubborn = await run(t, [code, spec(2), check, thinks(guess)], 'yolo');
  assert.equal(stubborn.asked.length, 6);
  assert.equal(stubborn.data.messages.at(-1).content[0].text, 'Done.');

  for (const [why, answers] of /** @type {[string, any[]][]} */ ([
    ['the test passed', [code, spec(1), check, thinks(guess)]],
    ['no check ran', [code, thinks(guess)]],
    ['a short thought after a failure', [code, spec(2), check, thinks(guess.slice(0, 8000))]],
    ['the code was changed after the failure', [code, spec(2), check, use('w3', 'write_file', { path: 'b.js', content: '1;\n' }), thinks(guess)]],
  ])) {
    const r = await run(t, answers, 'yolo');
    assert.equal(r.asked.length, answers.length, why);
    assert.equal(stopped(r), 0, why);
  }
});
