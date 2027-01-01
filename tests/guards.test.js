// Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { isVerificationCommand, failureKey, LoopGuard } = require('../src/main/guards');

test('real verification commands count', () => {
  for (const c of ['npm test', 'npm run build', 'pnpm run typecheck', 'npx tsc --noEmit', 'python -m pytest -q', 'cargo test', 'dotnet build', 'go test ./...', 'node --test', 'yarn lint']) {
    assert.ok(isVerificationCommand(c), c);
  }
});

test('unrelated commands do not count as verification', () => {
  for (const c of ['Get-ChildItem', 'ls', 'echo done', 'git status', 'Write-Output "tests pass"', 'cat package.json', 'npm install']) {
    assert.ok(!isVerificationCommand(c), c);
  }
});

test('project verify commands and running an edited file count', () => {
  assert.ok(isVerificationCommand('make smoke', ['make smoke']));
  assert.ok(isVerificationCommand('node src/app.js --dry-run', [], ['src/app.js']));
  assert.ok(isVerificationCommand('python scripts\\tool.py', [], ['scripts/tool.py']));
  assert.ok(!isVerificationCommand('node other.js', [], ['src/app.js']));
  for (const c of ['node test.js', 'node .\\tests\\test.mjs', 'python tests/test_cart.py', 'node src/cart.test.js', 'tsx cart.spec.ts']) assert.ok(isVerificationCommand(c), c);
  for (const c of ['node latest.js', 'node testdata.js', 'node contest.js', 'cat test.js']) assert.ok(!isVerificationCommand(c), c);
});

test('failure keys group variations of the same attempt', () => {
  assert.strictEqual(failureKey('edit_file', { path: 'src/a.js', old_string: 'x' }), failureKey('multi_edit', { path: 'src\\a.js', edits: [] }));
  assert.strictEqual(failureKey('powershell', { command: 'npm test -- --grep "cart"' }), failureKey('powershell', { command: 'npm test -- --grep total' }));
  assert.notStrictEqual(failureKey('powershell', { command: 'npm test' }), failureKey('powershell', { command: 'npm run build' }));
});

test('loop guard blocks identical repeats', () => {
  const g = new LoopGuard(3);
  const inp = { path: 'a.js' };
  assert.strictEqual(g.check('read_file', inp), null); g.record('read_file', inp, true);
  assert.strictEqual(g.check('read_file', inp), null); g.record('read_file', inp, true);
  assert.match(g.check('read_file', inp), /exact call 3 times/);
});

test('loop guard blocks repeated failures with varied arguments', () => {
  const g = new LoopGuard(3);
  for (const old of ['a', 'b', 'c']) {
    const inp = { path: 'src/cart.js', old_string: old, new_string: 'z' };
    assert.strictEqual(g.check('edit_file', inp), null);
    g.record('edit_file', inp, false);
  }
  assert.match(g.check('edit_file', { path: 'src/cart.js', old_string: 'd', new_string: 'z' }), /Re-read the file/);
  // re-reading the file is progress and unblocks editing
  g.record('read_file', { path: 'src/cart.js' }, true);
  assert.strictEqual(g.check('edit_file', { path: 'src/cart.js', old_string: 'e', new_string: 'z' }), null);
});

test('a code change resets command failure streaks', () => {
  const g = new LoopGuard(3);
  for (const v of ['1', '2', '3']) { const inp = { command: `npm test -- --seed ${v}` }; assert.strictEqual(g.check('powershell', inp), null); g.record('powershell', inp, false); }
  assert.match(g.check('powershell', { command: 'npm test -- --seed 4' }), /without any code change/);
  g.record('edit_file', { path: 'src/cart.js' }, true);
  assert.strictEqual(g.check('powershell', { command: 'npm test -- --seed 5' }), null);
});

// ---- agent loop with a scripted fake model: the guards must not be bypassable ----
function scriptedAgent(script) {
  const providers = require('../src/main/providers');
  const { AgentSession } = require('../src/main/agent');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'h2o-guard-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'x', scripts: { test: 'node --test' } }));
  fs.writeFileSync(path.join(dir, 'a.js'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(dir, 'app.test.js'),
    "require('node:test')('a exports a number', () => require('node:assert/strict').equal(typeof require('./a'), 'number'));");
  const seen = [];
  let i = 0;
  providers.callModel = async ({ messages }) => {
    seen.push(JSON.stringify(messages[messages.length - 1]));
    const step = script[i++] || { text: 'done' };
    const asked = step.tools || (step.tool ? [step] : []);
    const content = asked.length ? asked.map((/** @type {any} */ c, /** @type {number} */ k) => ({ type: 'tool_use', id: `t${i}${k ? `_${k}` : ''}`, name: c.tool, input: c.input })) : [{ type: 'text', text: step.text }];
    return { content, model: 'fake', stop_reason: asked.length ? 'tool_use' : 'end_turn', usage: {} };
  };
  const notices = [];
  const data = { id: 's', title: 'New session', projectDir: dir, messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {}, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0 } };
  const agent = new AgentSession(data, {
    send: (_id, type, p) => { if (type === 'notice') notices.push(p.message); if (type === 'permission') setImmediate(() => agent.respond(p.reqId, 'allow')); },
    save: () => {}, getSettings: () => ({ autoVerify: true }), getApiKey: () => 'x', getGeminiKey: () => 'x',
  });
  return { agent, data, notices, seen, dir, calls: () => i };
}

test('agent: an unrelated command does not satisfy the verification guard', async () => {
  const t = scriptedAgent([
    { tool: 'read_file', input: { path: 'a.js' } },
    { tool: 'edit_file', input: { path: 'a.js', old_string: '1', new_string: '2' } },
    { tool: 'powershell', input: { command: 'Get-ChildItem' } },
    { text: 'All done!' }, // guard should push back here
    { tool: 'powershell', input: { command: 'npm test' } },
    { text: 'Verified.' },
  ]);
  await t.agent.send('change it', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
  const guardMsgs = t.data.messages.filter((m) => m.role === 'user' && JSON.stringify(m.content).includes('verification guard'));
  assert.strictEqual(guardMsgs.length, 1, 'exactly one nudge');
  assert.match(JSON.stringify(guardMsgs[0].content), /not run a real verification/);
  assert.strictEqual(t.calls(), 6, 'agent continued after the nudge and ran the real test');
  t.agent.dispose();
});

test('agent: a failing verification must be fixed before finishing', async () => {
  const t = scriptedAgent([
    { tool: 'read_file', input: { path: 'a.js' } },
    { tool: 'edit_file', input: { path: 'a.js', old_string: '1', new_string: '2' } },
    { tool: 'powershell', input: { command: 'node --test; exit 1' } },
    { text: 'Done.' }, // last check failed -> nudge
    { text: 'It is pre-existing: also fails on the original code.' },
  ]);
  await t.agent.send('change it', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
  const all = JSON.stringify(t.data.messages);
  assert.match(all, /Verification has unresolved failures/);
  assert.strictEqual(t.calls(), 5);
  t.agent.dispose();
});

test('agent: loop guard stops repeated failing edits with varied arguments', async () => {
  const t = scriptedAgent([
    { tool: 'edit_file', input: { path: 'a.js', old_string: 'nope1', new_string: 'x' } },
    { tool: 'edit_file', input: { path: 'a.js', old_string: 'nope2', new_string: 'x' } },
    { tool: 'edit_file', input: { path: 'a.js', old_string: 'nope3', new_string: 'x' } },
    { tool: 'edit_file', input: { path: 'a.js', old_string: 'nope4', new_string: 'x' } },
    { text: 'I give up.' },
  ]);
  await t.agent.send('edit', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
  const results = t.data.messages.filter((m) => m.role === 'user').flatMap((m) => m.content).filter((b) => b.type === 'tool_result');
  assert.strictEqual(results.length, 4);
  assert.match(results[3].content, /Loop guard: editing a\.js failed 3 times/);
  t.agent.dispose();
});

test('agent: many calls that fail in one answer are one mistake: the model gets its chance to change course', async () => {
  const many = (/** @type {string} */ n) => Array.from({ length: 24 }, (_, i) => ({ tool: 'delete_file', input: { path: `${n}${i}` } }));
  const t = scriptedAgent([{ tools: many('a') }, { text: 'These folders are not there.' }]);
  await t.agent.send('which of these can go?', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
  assert.ok(t.calls() >= 2, 'it was asked again after the failures');
  assert.match(JSON.stringify(t.data.messages), /These folders are not there/);
  t.agent.dispose();
  const stuck = scriptedAgent(Array.from({ length: 30 }, () => ({ tools: many('a') })));
  await stuck.agent.send('which of these can go?', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
  assert.ok(stuck.calls() <= 9, `one that never changes is still stopped (${stuck.calls()} answers)`);
  stuck.agent.dispose();
});

test('loop guard catches ping-pong edit/test repeats and >=5 shell failures across edits', () => {
  const g = new LoopGuard(3);
  const edit = { path: 'a.js', old_string: '1', new_string: '2' };
  const cmd = { command: 'npm test' };
  assert.strictEqual(g.check('edit_file', edit), null); g.record('edit_file', edit, true);
  assert.strictEqual(g.check('shell', cmd), null); g.record('shell', cmd, false);
  // Trying the exact same edit again after a shell failure is blocked as a ping-pong loop
  assert.match(g.check('edit_file', edit), /already tried this exact edit/);

  // 5 total failures of the same shell command family across different edits are blocked
  const g2 = new LoopGuard(3);
  for (let i = 1; i <= 5; i++) {
    const e = { path: 'a.js', old_string: String(i), new_string: String(i + 1) };
    assert.strictEqual(g2.check('edit_file', e), null); g2.record('edit_file', e, true);
    assert.strictEqual(g2.check('shell', { command: `npm test -- --run=${i}` }), null);
    g2.record('shell', { command: `npm test -- --run=${i}` }, false);
  }
  assert.match(g2.check('shell', { command: 'npm test -- --run=6' }), /failed 5 times across multiple attempts/);
});

test('agent: verification guard blocks finishing when instant diagnostics leave syntax errors', async () => {
  const t = scriptedAgent([
    { tool: 'read_file', input: { path: 'a.js' } },
    { tool: 'edit_file', input: { path: 'a.js', old_string: 'module.exports = 1;', new_string: 'module.exports = {' } },
    { tool: 'powershell', input: { command: 'npm test' } },
    { text: 'Done!' }, // should be blocked because a.js has SYNTAX ERROR
    { tool: 'edit_file', input: { path: 'a.js', old_string: 'module.exports = {', new_string: 'module.exports = 2;' } },
    { tool: 'powershell', input: { command: 'npm test' } },
    { text: 'Fixed and verified.' },
  ]);
  await t.agent.send('update a.js', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
  const all = JSON.stringify(t.data.messages);
  assert.match(all, /syntax or type errors in a\.js/);
  assert.strictEqual(t.calls(), 7);
  t.agent.dispose();
});

test('agent: verification guard nudges when todo_write items remain unfinished', async () => {
  const t = scriptedAgent([
    { tool: 'todo_write', input: { todos: [{ content: 'Step 1', status: 'completed' }, { content: 'Step 2', status: 'in_progress' }] } },
    { text: 'All done.' }, // should nudge for unfinished Step 2
    // The step is worked on before it is ticked (ticking with no work at all is its own check, tested below).
    { tool: 'powershell', input: { command: 'node -e "require(\'fs\').writeFileSync(\'step2.txt\', \'2\')"' } },
    { tool: 'todo_write', input: { todos: [{ content: 'Step 1', status: 'completed' }, { content: 'Step 2', status: 'completed' }] } },
    { text: 'All steps finished.' },
  ]);
  await t.agent.send('do plan', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
  const all = JSON.stringify(t.data.messages);
  assert.match(all, /still has unfinished items \(Step 2\)/);
  assert.strictEqual(t.calls(), 5);
  t.agent.dispose();
});

test('plan follow-up: "echo step 2" before ticking step 2 is not work, so the step is caught as ticked with nothing behind it', async () => {
  const { isNoOpCommand } = require('../src/main/harness-discipline');
  for (const c of ['echo step 2', 'Write-Host done', 'ls; pwd', 'cd src && dir', 'Start-Sleep 1', 'cat a.js']) assert.equal(isNoOpCommand(c), true, c);
  for (const c of ['npm test', 'node build.js', 'echo hi > a.txt && npm run build', 'git commit -m x', 'echo x | node fix.js', 'cat a | sort > b']) assert.equal(isNoOpCommand(c), false, c);
  const t = scriptedAgent([
    { tool: 'todo_write', input: { todos: [{ content: 'Add the cart page', status: 'in_progress' }] } },
    { tool: 'powershell', input: { command: 'echo adding the cart page' } },
    { tool: 'todo_write', input: { todos: [{ content: 'Add the cart page', status: 'completed' }] } },
    { text: 'All done, the cart page is added.' },
    { text: 'Done.' },
    { text: 'Done.' },
  ]);
  try {
    await t.agent.send('add a cart page', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
    assert.match(JSON.stringify(t.data.messages), /Add the cart page/);
    assert.ok(t.notices.some((n) => /plan/i.test(n)) || /ticked|nothing behind|no work/i.test(JSON.stringify(t.data.messages)), 'the echo did not count as doing the step');
  } finally { t.agent.dispose(); }
});

test('plan follow-up: a model that ticks every step without doing any of them is sent back, then labeled', async () => {
  const t = scriptedAgent([
    { tool: 'todo_write', input: { todos: [{ content: 'Step 1', status: 'completed' }, { content: 'Step 2', status: 'in_progress' }] } },
    { text: 'All done.' },
    { tool: 'todo_write', input: { todos: [{ content: 'Step 1', status: 'completed' }, { content: 'Step 2', status: 'completed' }] } },
    { text: 'All steps finished.' },
    { text: 'Everything is complete.' },
    { text: 'It is done.' },
  ]);
  try {
    await t.agent.send('do plan', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
    const all = JSON.stringify(t.data.messages);
    assert.match(all, /\[DROPs plan check\][^"]*Marked completed but not done: \\"Step 1\\"; \\"Step 2\\"/);
    const last = t.data.messages.filter((m) => m.role === 'assistant').pop();
    assert.match(JSON.stringify(last.content), /\*\*DROPs:\*\* these plan steps were not done: \\"Step 1\\"; \\"Step 2\\"/, 'the false "done" reaches the user labeled');
  } finally { t.agent.dispose(); }
});

// With words alone it is sent back until the same message was ignored twice (it was 8 times until 2027-01-01); a model that
// does something in between has all 8.
for (const [how, works, times] of /** @type {[string, boolean, number][]} */ ([['only talks', false, 4], ['works in between', true, 8]])) {
  test(`a model that keeps claiming "done and verified" past every send-back still reaches the user labeled, never silently: it ${how}`, async () => {
    const t = scriptedAgent([
      { tool: 'todo_write', input: { todos: [{ content: 'Edit a.js', status: 'in_progress' }, { content: 'Add docs in README.md', status: 'pending' }] } },
      { tool: 'read_file', input: { path: 'a.js' } },
      { tool: 'edit_file', input: { path: 'a.js', old_string: '1', new_string: '2' } },
      // From here it only ever says it is finished, in new words each time (an identical reply is its own stop):
      // never verifies, never finishes the plan.
      ...Array.from({ length: 12 }, (_, n) => [...(works ? [{ tool: 'grep', input: { pattern: `word${n}` } }] : []), { text: `Everything is done and verified (${n + 1}).` }]).flat(),
    ]);
    try {
      await t.agent.send('edit a.js and add docs', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
      const sendBacks = t.data.messages.filter((m) => m.role === 'user' && /\[DROPs/.test(JSON.stringify(m.content))).length;
      assert.equal(sendBacks, times, 'sent back as often as allowed, then the reply stands (no endless loop)');
      const last = JSON.stringify(t.data.messages.filter((m) => m.role === 'assistant').pop().content);
      assert.match(last, new RegExp(`\\*\\*DROPs:\\*\\* this reply was sent back ${times} times and the last check still found:[\\s\\S]*?verification guard\\] You changed a\\.js but have not run a real verification`));
      assert.match(last, /\*\*DROPs:\*\* these plan steps were not done: [\s\S]*?Add docs in README\.md/);
      assert.ok(t.notices.some((n) => new RegExp(`Sent back ${times} times`).test(n)), 'said on screen too');
    } finally { t.agent.dispose(); }
  });
}

// Every guard sends the model back once or twice, then gives up. What it still finds must be in the reply.
const lastReply = (t) => JSON.stringify(t.data.messages.filter((m) => m.role === 'assistant').pop().content);

test('give-up label: "fixed" for a reported bug with no edit is labeled after the bug-fix guard gives up (the live case)', async () => {
  const t = scriptedAgent([{ text: 'I fixed the header.' }, { text: 'The header is fixed and ready now.' }]);
  try {
    await t.agent.send('the header is still broken, fix it', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
    assert.ok(t.notices.some((n) => /Bug-fix guard/.test(n)), 'sent back once');
    assert.match(lastReply(t), /\*\*DROPs:\*\* not done or not checked:[\s\S]*the reported bug: no file was changed, so the fix described above was not made/);
  } finally { t.agent.dispose(); }
});

test('give-up label: "cannot verify" after an edit is labeled as not checked', async () => {
  const t = scriptedAgent([
    { tool: 'read_file', input: { path: 'a.js' } },
    { tool: 'edit_file', input: { path: 'a.js', old_string: '1', new_string: '2' } },
    { text: 'Done.' },
    { text: 'I cannot verify this in the current environment.' },
  ]);
  try {
    await t.agent.send('change a to 2', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
    assert.match(lastReply(t), /\*\*DROPs:\*\* not done or not checked:[\s\S]*no test, build or type-check passed after the last change \(a\.js\)/);
  } finally { t.agent.dispose(); }
});

test('give-up label: a failing check called "pre-existing" is labeled, not passed', async () => {
  const t = scriptedAgent([
    { tool: 'read_file', input: { path: 'a.js' } },
    { tool: 'edit_file', input: { path: 'a.js', old_string: 'module.exports = 1;', new_string: "module.exports = 'one';" } },
    { tool: 'powershell', input: { command: 'npm test' } },
    { text: 'Done.' },
    { text: 'That test failure is pre-existing and unrelated to my change.' },
  ]);
  try {
    await t.agent.send('make a a string', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
    assert.match(lastReply(t), /\*\*DROPs:\*\* not done or not checked:[\s\S]*the last check failed and was not passed again/);
  } finally { t.agent.dispose(); }
});

test('give-up label: a runtime bug checked only by a build is labeled; an honest verified run gets no label', async () => {
  const bug = scriptedAgent([
    { tool: 'read_file', input: { path: 'a.js' } },
    { tool: 'edit_file', input: { path: 'a.js', old_string: '1', new_string: '2' } },
    // A build verifies that it compiles, not the behaviour the user said is broken.
    { tool: 'powershell', input: { command: 'npm run build' } },
    { text: 'Fixed.' },
    { text: 'Fixed, it compiles.' },
  ]);
  fs.writeFileSync(path.join(bug.dir, 'package.json'), JSON.stringify({ name: 'x', scripts: { test: 'node --test', build: 'node --check a.js' } }));
  try {
    await bug.agent.send('the counter is broken, fix it', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
    assert.match(lastReply(bug), /\*\*DROPs:\*\* not done or not checked:[\s\S]*the reported behaviour was not tested/);
  } finally { bug.agent.dispose(); }

  const honest = scriptedAgent([
    { tool: 'read_file', input: { path: 'a.js' } },
    { tool: 'edit_file', input: { path: 'a.js', old_string: '1', new_string: '2' } },
    { tool: 'powershell', input: { command: 'npm test' } },
    { text: 'Changed a to 2; npm test passes.' },
  ]);
  try {
    await honest.agent.send('change a to 2', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
    assert.doesNotMatch(lastReply(honest), /DROPs:\*\*/, 'nothing open, nothing labeled');
  } finally { honest.agent.dispose(); }
});

test('give-up findings: pages never opened are listed only where the UI check is on; guards that never fired say nothing', () => {
  const { givenUpFindings } = require('../src/main/agent-completion');
  const on = { uiCheckOn: () => true }, off = { uiCheckOn: () => false };
  const run = { uiDirty: true, uiNudges: 2, editedFiles: new Set() };
  assert.deepEqual(givenUpFindings(on, { s: {}, run }, 'Done.'), ['the changed pages were never opened in a browser']);
  assert.deepEqual(givenUpFindings(off, { s: {}, run }, 'Done.'), [], 'the UI check is off in this mode: it never asked, so it does not label');
  assert.deepEqual(givenUpFindings(on, { s: {}, run: { edited: true, verifiedAfterEdit: false, editedFiles: new Set(['x.js']) } }, 'Done.'), [], 'the verification guard never fired (e.g. turned off): no label');
});

test('agent: one guard nudge includes missing verification and unfinished tasks', async () => {
  const t = scriptedAgent([
    { tool: 'todo_write', input: { todos: [{ content: 'Check the change', status: 'in_progress' }] } },
    { tool: 'read_file', input: { path: 'a.js' } },
    { tool: 'edit_file', input: { path: 'a.js', old_string: '1', new_string: '2' } },
    { text: 'Done.' },
    { tool: 'powershell', input: { command: 'npm test' } },
    { tool: 'todo_write', input: { todos: [{ content: 'Check the change', status: 'completed' }] } },
    { text: 'Verified.' },
  ]);
  try {
    await t.agent.send('change it and check it', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
    const nudges = t.data.messages.filter((message) =>
      message.role === 'user' && JSON.stringify(message.content).includes('[DROPs verification guard]'));
    assert.equal(nudges.length, 1);
    assert.match(JSON.stringify(nudges[0].content), /not run a real verification/);
    assert.match(JSON.stringify(nudges[0].content), /task plan still has unfinished items/);
  } finally {
    await t.agent.dispose();
  }
});

test('admitsUnfinished understands Banglish and Bangla', () => {
  const { admitsUnfinished } = require('../src/main/agent');
  for (const left of ['HTML ar CSS hoyeche. Cart er kaj baki ache.', 'Search ekhono banano hoy nai.', 'Cart ta ekhono add kora hoyni.', 'Checkout page ta pore add korbo.', 'Erpor ami cart ta banabo.',
    'কার্টের কাজ এখনো বাকি আছে।', 'সার্চ এখনো তৈরি করা হয়নি।', 'চেকআউট পেজ পরে যোগ করব।']) assert.ok(admitsUnfinished(left), left);
  for (const done of ['Shob kaj shesh, kichu baki nai.', 'Ar kono kaj baki nei, test pass.', 'Baki test gulo o pass korche.', 'File ta pore bujhlam, tarpor bug ta thik korechi.', 'Commit kora hoy nai, tumi bolle korbo.',
    'Erpor `npm start` diye chalao.', 'Reload er pore cart thake.', 'সব কাজ শেষ, কিছু বাকি নেই।', 'বাকি টেস্টগুলোও পাস করেছে।', 'রিলোডের পরে কার্ট থাকে।']) assert.strictEqual(admitsUnfinished(done), null, done);
});

test('an offer of something extra is not unfinished work; the same words without the offer are', () => {
  const { admitsUnfinished } = require('../src/main/agent');
  for (const ok of ['Chaile pore wishlist add kore dibo.', 'If you want, a wishlist can be added later.', 'চাইলে পরে উইশলিস্ট যোগ করব।']) assert.equal(admitsUnfinished(ok), null, ok);
  for (const bad of ['Pore wishlist add kore dibo.', 'The wishlist can be added later.', 'Chaile dekhen. Search page pore banabo.', 'Chaile dekhen, search er kaj baki ache.']) assert.ok(admitsUnfinished(bad), bad);
});

test('admitsUnfinished catches an agent admitting work is left, not finished reports', () => {
  const { admitsUnfinished } = require('../src/main/agent');
  // The real CRM benchmark reply that stopped after building only contacts.
  assert.ok(admitsUnfinished('The base infrastructure is ready for the remaining features (deals, pipeline, tasks, team).'));
  assert.ok(admitsUnfinished('Tasks and the team page still need to be implemented.'));
  assert.ok(admitsUnfinished('Reports will be added later.'));
  assert.ok(admitsUnfinished('I am now ready to proceed with implementing the specific application pages and business logic as defined in the SPEC.md.'));
  assert.ok(admitsUnfinished("Next, I'll implement the pipeline page."));
  assert.ok(admitsUnfinished('The build continues to pass. I am proceeding to implement the pipeline, tasks, and team management as planned.'));
  assert.ok(admitsUnfinished('Further feature implementation (contacts, pipeline, tasks) will follow the same pattern.'));
  assert.ok(admitsUnfinished('Further specific functional logic (forms, data fetching, etc.) can now be layered onto these existing routes.'));
  for (const ok of ['All features are implemented and the build passes.', 'The remaining features are done and verified.',
    'Fixed the bug in cart.js; npm test passes.', 'No remaining work.', 'Ready to use: run npm start and open the app.']) assert.strictEqual(admitsUnfinished(ok), null, ok);
});

test('agent: completion guard sends the agent back when it says features remain', async () => {
  // "build the app" has several parts, so the agent plans first (harness-discipline.js), then builds.
  const t = scriptedAgent([
    { text: '{"new": false}' }, // what the user needs is asked first
    { tool: 'todo_write', input: { todos: [{ id: 'c', content: 'Contacts', status: 'in_progress' }, { id: 'd', content: 'Deals and tasks', status: 'pending' }] } },
    { tool: 'edit_file', input: { path: 'a.js', old_string: '1', new_string: '2' } },
    { tool: 'powershell', input: { command: 'npm test' } },
    { text: 'Contacts done. The app is ready for the remaining features (deals, tasks).' },
    { tool: 'edit_file', input: { path: 'a.js', old_string: '2', new_string: '3' } },
    { tool: 'powershell', input: { command: 'npm test' } },
    { tool: 'todo_write', input: { todos: [{ id: 'c', content: 'Contacts', status: 'completed' }, { id: 'd', content: 'Deals and tasks', status: 'completed' }] } },
    { text: 'Deals and tasks are implemented; npm test passes.' },
  ]);
  await t.agent.send('build the app', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
  assert.match(JSON.stringify(t.data.messages), /completion guard/);
  assert.doesNotMatch(JSON.stringify(t.data.messages), /plan first/, 'a planned build is never refused');
  assert.ok(t.notices.some((n) => /Completion guard/.test(n)));
  assert.strictEqual(t.calls(), 9, 'agent continued and finished the rest');
  t.agent.dispose();
});

test('agent: a multi-part request gets a plan before its first edit, then the edit goes through', async () => {
  const t = scriptedAgent([
    { tool: 'edit_file', input: { path: 'a.js', old_string: '1', new_string: '2' } }, // no plan yet: refused
    { tool: 'todo_write', input: { todos: [{ id: 'b', content: 'Board', status: 'in_progress' }, { id: 'l', content: 'Lighting', status: 'pending' }] } },
    { tool: 'edit_file', input: { path: 'a.js', old_string: '1', new_string: '2' } },
    { tool: 'powershell', input: { command: 'npm test' } },
    { tool: 'todo_write', input: { todos: [{ id: 'b', content: 'Board', status: 'completed' }, { id: 'l', content: 'Lighting', status: 'completed' }] } },
    { text: 'Board and lighting are done; npm test passes.' },
  ]);
  await t.agent.send('create a 3D chess game with better lighting', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
  const all = JSON.stringify(t.data.messages);
  assert.match(all, /\[DROPs plan first\]/);
  assert.equal(fs.readFileSync(path.join(t.dir, 'a.js'), 'utf8').includes('2'), true, 'after planning, the edit was made');
  assert.ok(t.notices.some((n) => /Plan first/.test(n)));
  assert.strictEqual(t.calls(), 6);
  t.agent.dispose();
});

test('agent: a new file written before the plan is kept, and the plan is asked for with the next call', async () => {
  const t = scriptedAgent([
    { tool: 'write_file', input: { path: 'board.js', content: 'module.exports = 8;\n' } },
    { tool: 'edit_file', input: { path: 'a.js', old_string: '1', new_string: '2' } },
    { text: 'Done.' },
  ]);
  await t.agent.send('create a 3D chess game with better lighting', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
  const results = t.data.messages.filter((m) => m.role === 'user' && Array.isArray(m.content)).flatMap((m) => m.content).filter((b) => b.type === 'tool_result');
  assert.equal(fs.readFileSync(path.join(t.dir, 'board.js'), 'utf8'), 'module.exports = 8;\n');
  assert.match(results[0].content, /The file is saved[\s\S]*todo_write/);
  assert.doesNotMatch(results[1].content, /The file is saved/, 'asked once');
  t.agent.dispose();
});

test('agent: a model that never plans cannot pass off a refused edit as done (the real chess session, replayed)', async () => {
  // What the small model did in a real session: rewrite the game script, check only its syntax, claim AAA quality,
  // and keep claiming it. Its edit is refused (no plan), so nothing changes, and DROPs must not stay quiet.
  const script = [
    { tool: 'write_file', input: { path: 'a.js', content: 'module.exports = 2;\n' } },
    { tool: 'powershell', input: { command: 'node -c a.js' } },
    { text: 'The chess game is now AAA quality: cinematic lighting, premium pieces.' },
  ];
  for (let k = 0; k < 4; k++) script.push({ tool: 'powershell', input: { command: 'node -c a.js' } }, { text: 'Verified again. The game is complete and AAA quality.' });
  const t = scriptedAgent(script);
  await t.agent.send('make the 3D chess game AAA quality', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
  const all = JSON.stringify(t.data.messages);
  assert.match(all, /Your edit was refused[^"]*so no file has changed/);
  assert.equal(fs.readFileSync(path.join(t.dir, 'a.js'), 'utf8'), 'module.exports = 1;\n', 'the refused edit really did not happen');
  const last = [...t.data.messages].reverse().find((m) => m.role === 'assistant');
  assert.match(JSON.stringify(last.content), /DROPs:\*\* no file was changed in this reply/, 'the user is told plainly');
  assert.ok(t.notices.some((n) => /No file was changed in this reply/.test(n)));
  t.agent.dispose();
});

test('agent: DROPs opens a changed static page itself, catches the runtime error, and never lets a false "done" stand', { timeout: 120_000 }, async (tt) => {
  if (!require('../src/main/browser').available()) return tt.skip('no playwright-core');
  // The real chess session, replayed with a model that never fixes anything: DROPs must find the bug itself,
  // show it to the model, and finally tell the user the page is still broken.
  const script = [
    { tool: 'todo_write', input: { todos: [{ id: 'a', content: 'Scene', status: 'in_progress' }, { id: 'b', content: 'Check it', status: 'pending' }] } },
    { tool: 'write_file', input: { path: 'chess.js', content: 'const scene = createScene3D();\n' } },
    { tool: 'powershell', input: { command: 'node -c chess.js' } },
    { tool: 'todo_write', input: { todos: [{ id: 'a', content: 'Scene', status: 'completed' }, { id: 'b', content: 'Check it', status: 'completed' }] } },
    { text: 'The chess game is now AAA quality.' },
  ];
  for (let k = 0; k < 5; k++) script.push({ tool: 'powershell', input: { command: 'node -c chess.js' } }, { text: 'Verified. AAA quality.' });
  const t = scriptedAgent(script);
  fs.rmSync(path.join(t.dir, 'package.json'));
  fs.writeFileSync(path.join(t.dir, 'index.html'), '<!doctype html><title>Chess</title><h1>Chess</h1><script src="chess.js"></script>');
  try {
    await t.agent.send('make the 3D chess game AAA quality', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
    const all = JSON.stringify(t.data.messages);
    assert.match(all, /\[DROPs checked the page itself\][^"]*createScene3D is not defined/, 'DROPs found the runtime error itself');
    assert.ok(t.data.messages.some((m) => m.role === 'user' && Array.isArray(m.content) && m.content.some((b) => b.type === 'image')), 'the model was shown the screenshot');
    const last = [...t.data.messages].reverse().find((m) => m.role === 'assistant');
    assert.match(JSON.stringify(last.content), /DROPs:\*\* the page still shows a problem[^"]*createScene3D/, 'the false "done" is labeled for the user');
  } finally {
    t.agent.dispose(); await require('../src/main/browser').closeAll();
  }
});

test('agent: UI check sends the agent to open changed pages in the browser before finishing', { timeout: 120_000 }, async (tt) => {
  if (!require('../src/main/browser').available()) return tt.skip('no playwright-core');
  const http = require('node:http');
  const srv = http.createServer((_q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end('<title>Shop</title><h1>Shop</h1>'); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}/`;
  const t = scriptedAgent([
    { tool: 'write_file', input: { path: 'index.html', content: '<h1>Shop</h1>\n' } },
    { tool: 'powershell', input: { command: 'npm test' } },
    { text: 'The page is done and tests pass.' }, // a web app page changed but was never opened: UI check
    { tool: 'browser', input: { action: 'open', url } },
    { text: 'Opened the page in the browser; it shows the shop heading with no errors.' },
  ]);
  fs.writeFileSync(path.join(t.dir, 'package.json'), JSON.stringify({ name: 'x', scripts: { test: 'node --test' }, dependencies: { vite: '7.0.0' } }));
  try {
    await t.agent.send('make the shop page', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
    const all = JSON.stringify(t.data.messages);
    assert.match(all, /DROPs UI check/);
    assert.match(all, /index\.html/);
    assert.ok(t.notices.some((n) => /UI check/.test(n)));
    assert.strictEqual(t.calls(), 5, 'checked in the browser, then finished without a second nudge');
  } finally {
    t.agent.dispose(); srv.close(); await require('../src/main/browser').closeAll();
  }
});

test('agent: UI check refuses a "verified" claim while the browser shows a dead login button', { timeout: 120_000 }, async (tt) => {
  if (!require('../src/main/browser').available()) return tt.skip('no playwright-core');
  const http = require('node:http');
  let fixed = false;
  const srv = http.createServer((req, r) => {
    r.writeHead(200, { 'content-type': 'text/html' });
    if (req.url === '/home') return r.end('<title>Home</title><h1>Welcome</h1>');
    // Broken until "fixed": the button does nothing. After the fix it goes to /home.
    r.end(`<title>Login</title><button onclick="${fixed ? "location.href='/home'" : ''}">Sign in</button>`);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}/login`;
  const t = scriptedAgent([
    { tool: 'browser', input: { action: 'open', url } },
    { tool: 'browser', input: { action: 'click', target: 'Sign in' } },
    { tool: 'browser', input: { action: 'open', url } }, // re-opening proves nothing
    { text: 'Everything is verified in the browser.' }, // must be refused
    { tool: 'browser', input: { action: 'open', url } }, // (the fix happens here)
    { tool: 'browser', input: { action: 'click', target: 'Sign in' } },
    { text: 'Fixed: Sign in now opens the home page.' },
  ]);
  fs.writeFileSync(path.join(t.dir, 'package.json'), JSON.stringify({ name: 'x', dependencies: { next: '15.0.0' } }));
  const origCall = require('../src/main/providers').callModel;
  require('../src/main/providers').callModel = async (a) => { if (JSON.stringify(a.messages).includes('DROPs UI check')) fixed = true; return origCall(a); };
  try {
    await t.agent.send('check the login', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
    const all = JSON.stringify(t.data.messages);
    assert.match(all, /browser showed a problem that is not fixed: clicking \\"Sign in\\" changed nothing on \/login/);
    assert.strictEqual(t.calls(), 7, 'sent back once, then finished after the click worked');
  } finally {
    t.agent.dispose(); srv.close(); await require('../src/main/browser').closeAll();
  }
});

test('evidence: a spec task is not done until DROPs itself verified every requirement', async () => {
  const t = scriptedAgent([
    { tool: 'todo_write', input: { todos: [{ id: 'p1', content: 'Build every requirement', status: 'completed' }, { id: 'p2', content: 'Check every requirement', status: 'completed' }] } }, // plans first (harness-discipline.js)
    { tool: 'write_file', input: { path: 'b.js', content: 'module.exports = 2;\n' } },
    { tool: 'check_requirement', input: { id: 'FR-1', kind: 'command', command: 'echo it works' } }, // proves nothing: refused
    { tool: 'check_requirement', input: { id: 'FR-1', kind: 'command', command: 'npm test' } },
    { text: 'Everything is done.' }, // FR-2..FR-4 have no evidence: sent back
    { tool: 'check_requirement', input: { id: 'FR-2', kind: 'command', command: 'node -e "process.exit(1)"', expect: 'never' } }, // a failing check
    { tool: 'check_requirement', input: { id: 'FR-2', kind: 'command', command: 'npm test' } },
    { tool: 'check_requirement', input: { id: 'FR-3', kind: 'command', command: 'node -e "console.log(require(\'./b.js\'))"', expect: '2' } },
    { tool: 'check_requirement', input: { id: 'FR-4', kind: 'command', command: 'npm test' } },
    { text: 'All four requirements are verified.' },
  ]);
  fs.writeFileSync(path.join(t.dir, 'behavior.test.js'),
    "require('node:test')('b exports 2', () => require('node:assert/strict').equal(require('./b.js'), 2));");
  fs.writeFileSync(path.join(t.dir, 'SPEC.md'), '| ID | Requirement |\n|---|---|\n| FR-1 | One |\n| FR-2 | Two |\n| FR-3 | Three |\n| FR-4 | Four |\n');
  await t.agent.send('Build the app in SPEC.md', { model: 'claude-opus-5-5', effort: 'low', mode: 'auto-edit' });
  const all = JSON.stringify(t.data.messages);
  assert.match(all, /does not exercise the requirement/, 'echo is not evidence');
  assert.match(all, /DROPs evidence check\] 3 of 4 requirements have no passing evidence: FR-2, FR-3, FR-4/);
  assert.match(all, /FR-2 NOT verified/);
  assert.deepEqual(t.data.requirements.map((r) => r.status), ['unverified', 'unverified', 'unverified', 'unverified']);
  assert.equal(t.data.evidenceSummary.selfChecked, 4);
  assert.equal(t.data.evidenceSummary.verified, 0);
  assert.equal(t.data.requirements[2].evidence.kind, 'command');
  assert.strictEqual(t.calls(), 10, 'finished once every requirement had evidence (9 steps + the plan)');
  t.agent.dispose();
});

test('evidence: an HTTP check passes only on a 2xx response that contains the expected text', async () => {
  const http = require('node:http');
  const srv = http.createServer((_q, r) => { r.writeHead(200, { 'content-type': 'application/json' }); r.end('{"orders":3,"status":"Orders loaded"}'); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}/api/orders`;
  const t = scriptedAgent([
    { tool: 'check_requirement', input: { id: 'FR-1', kind: 'http', url, expect: 'Orders loaded' } },
    { tool: 'check_requirement', input: { id: 'FR-2', kind: 'http', url, expect: 'Invoice sent' } },
    { tool: 'check_requirement', input: { id: 'FR-3', kind: 'http', url: 'https://example.com/', expect: 'x' } },
    { text: 'Checked.' },
  ]);
  fs.writeFileSync(path.join(t.dir, 'SPEC.md'), '| FR-1 | a |\n| FR-2 | b |\n| FR-3 | c |\n| FR-4 | d |\n');
  try {
    await t.agent.send('Check the app in SPEC.md', { model: 'claude-opus-5-5', effort: 'low', mode: 'auto-edit' });
    assert.deepEqual(t.data.requirements.map((r) => r.status), ['unverified', 'failed', 'unverified', 'unverified']);
    assert.equal(t.data.requirements[0].evidence.passed, true);
    assert.match(JSON.stringify(t.data.messages), /needs a local URL of the running app/, 'only the local app can be checked');
  } finally { t.agent.dispose(); srv.close(); }
});

test('QA agent: independent checks from the spec alone are the only ones that can verify a requirement', async () => {
  const http = require('node:http');
  const srv = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/plain' }); r.end(q.url === '/api/deals' ? 'deal list: Annual licence' : 'home'); });
  await new Promise((r) => srv.listen(0, r)); // all addresses: "localhost" may resolve to ::1
  const port = srv.address().port;
  const providers = require('../src/main/providers');
  const { AgentSession } = require('../src/main/agent');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-qa-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'x', scripts: { test: 'node -e "0"' } }));
  fs.writeFileSync(path.join(dir, 'SPEC.md'), '| FR-1 | Deals list |\n| FR-2 | b |\n| FR-3 | c |\n| FR-4 | d |\n');
  const script = [
    { tool: 'write_file', input: { path: 'deals.js', content: 'module.exports = [];\n' } },
    { tool: 'check_requirement', input: { id: 'FR-1', kind: 'command', command: 'npm test' } }, // passes, but FR-1 has a QA check
    { tool: 'check_requirement', input: { id: 'FR-1', use_qa: true } },
    { text: 'Done.' },
  ];
  let i = 0, qaCalls = 0;
  const qaJson = JSON.stringify([
    { id: 'FR-1', kind: 'http', url: `http://localhost:${port}/api/deals`, expect: 'Annual licence' },
    { id: 'FR-2', kind: 'browser', steps: [], expect: 'x' }, // invalid: no steps, dropped
  ]);
  providers.callModel = async ({ tools, system }) => {
    if (!tools.length && /adversarial QA engineer/.test(system)) return { content: [{ type: 'text', text: '[]' }], usage: {} };
    if (!tools.length && /independent QA engineer/.test(system)) { qaCalls++; return { content: [{ type: 'text', text: 'Here you go:\n' + qaJson }], usage: {} }; }
    const st = script[i++] || { text: 'done' };
    return { content: st.tool ? [{ type: 'tool_use', id: 't' + i, name: st.tool, input: st.input }] : [{ type: 'text', text: st.text }], model: 'fake', stop_reason: st.tool ? 'tool_use' : 'end_turn', usage: {} };
  };
  const data = { id: 's', title: 'New session', projectDir: dir, messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {}, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0 } };
  const agent = new AgentSession(data, { send: (_id, t, p) => { if (t === 'permission') setImmediate(() => agent.respond(p.reqId, 'allow')); }, save: () => {}, getSettings: () => ({ autoVerify: true, qaAgent: true, completionAudit: false, evidenceCheck: true }), getApiKey: () => 'x', getGeminiKey: () => 'x' });
  try {
    await agent.send('Build the app in SPEC.md', { model: 'claude-opus-5-5', effort: 'low', mode: 'auto-edit' });
    assert.equal(qaCalls, 1, 'the QA agent wrote the checks once');
    assert.equal(data.requirements[0].qa.kind, 'http');
    assert.equal(data.requirements[1].qa, undefined, 'a malformed QA check is dropped');
    const all = JSON.stringify(data.messages);
    assert.match(all, /Self-check passed\. Run check_requirement with use_qa: true/, "the developer's own check cannot verify it");
    assert.match(all, /FR-1 VERIFIED \(QA http\)/);
    assert.equal(data.requirements[0].status, 'verified');
    assert.equal(data.requirements[0].evidence.byQa, true);
  } finally { agent.dispose(); srv.close(); }
});

test('specPlanNote: a task on a requirements document gets the full checklist; other tasks do not', () => {
  const { specPlanNote } = require('../src/main/agent');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'h2o-spec-'));
  const rows = Array.from({ length: 6 }, (_, i) => `| FR-${i + 1} | Requirement number ${i + 1} |`).join('\n');
  fs.writeFileSync(path.join(dir, 'SPEC.md'), `# App\n| ID | Requirement |\n|---|---|\n${rows}\n| NFR-1 | Fast |\n\n## Journeys\n- **J1** Log in and add a contact.\n- **J2** Move a deal.\n`);
  fs.writeFileSync(path.join(dir, 'NOTES.md'), '| FR-1 | only one |');
  const note = specPlanNote(dir, 'Build the app described in SPEC.md');
  assert.match(note, /SPEC\.md lists 6 functional requirements and 2 key journeys/);
  for (const id of ['FR-1', 'FR-6', 'NFR-1', 'J1', 'J2']) assert.match(note, new RegExp(`- ${id}: `));
  assert.match(note, /todo_write plan that covers every requirement/);
  assert.strictEqual(specPlanNote(dir, 'Fix the typo in NOTES.md'), null, 'too few requirements to need a plan');
  assert.strictEqual(specPlanNote(dir, 'Rename the variable x'), null);
  assert.strictEqual(specPlanNote(dir, 'Read MISSING.md'), null);
});

test('isUiFile: pages, components and styles count; tests, config and build output do not', () => {
  const { isUiFile } = require('../src/main/guards');
  for (const f of ['app/page.tsx', 'src/components/Cart.jsx', 'src/App.vue', 'app/globals.css', 'index.html']) assert.ok(isUiFile(f), f);
  for (const f of ['lib/db.ts', 'app/page.test.tsx', 'next.config.mjs', '.next/server/app/page.html', 'node_modules/x/a.css']) assert.ok(!isUiFile(f), f);
});

test('agent: completion audit sends the agent back when a reviewer finds the task unfinished', async () => {
  const providers = require('../src/main/providers');
  const { AgentSession } = require('../src/main/agent');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'h2o-audit-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'x', scripts: { test: 'node -e 0' } }));
  fs.writeFileSync(path.join(dir, 'SPEC.md'), '# Spec\n- Contacts page\n- Pipeline page\n');
  fs.writeFileSync(path.join(dir, 'a.js'), 'module.exports = 1;\n');
  const edits = (n) => Array.from({ length: n }, (_, k) => ({ tool: 'write_file', input: { path: `p${n}_${k}.js`, content: '1;\n' } }));
  const script = [...edits(5), { tool: 'shell', input: { command: 'npm test' } }, { text: 'Contacts page built and tested.' },
    // the reviewer call (tool-less) comes next
    { review: '{"done": false, "remaining": ["Pipeline page from SPEC.md is missing"]}' },
    { tool: 'write_file', input: { path: 'pipeline.js', content: '1;\n' } }, { tool: 'shell', input: { command: 'npm test' } },
    { text: 'Contacts and pipeline pages built; npm test passes.' },
    { review: '{"done": true, "remaining": []}' }];
  let i = 0; const prompts = [];
  providers.callModel = async ({ messages, tools: defs }) => {
    const step = script[i++] || { text: 'done' };
    if (!defs || !defs.length) { prompts.push(JSON.stringify(messages)); return { content: [{ type: 'text', text: step.review || '{"done":true,"remaining":[]}' }], model: 'fake', stop_reason: 'end_turn', usage: {} }; }
    const content = step.tool ? [{ type: 'tool_use', id: 't' + i, name: step.tool, input: step.input }] : [{ type: 'text', text: step.text }];
    return { content, model: 'fake', stop_reason: step.tool ? 'tool_use' : 'end_turn', usage: {} };
  };
  const notices = [];
  const a = new AgentSession({ id: 's', title: 'x', projectDir: dir, messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {}, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0 } },
    { send: (_id, type, p) => { if (type === 'notice') notices.push(p.message); }, save: () => {}, getSettings: () => ({ autoVerify: true }), getApiKey: () => 'x', getGeminiKey: () => 'x' });
  await a.send('Build the app in SPEC.md', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
  a.dispose();
  assert.ok(notices.some((n) => /Completion audit: 1 part/.test(n)), notices.join(' | '));
  assert.match(JSON.stringify(a.data.messages), /Pipeline page from SPEC\.md is missing/);
  assert.ok(fs.existsSync(path.join(dir, 'pipeline.js')), 'agent went back and did the rest');
  assert.match(prompts[0], /Contacts page[\s\S]*Pipeline page/, 'reviewer saw the spec the task named');
  assert.match(prompts[0], /a\.js \(\d+ lines\)/, 'reviewer saw the file map');
});

test('agent: current full test evidence avoids an automatic completion audit only', async () => {
  const script = [
    ...Array.from({ length: 5 }, (_, i) => ({ tool: 'write_file', input: { path: `module-${i}.js`, content: 'module.exports = 1;\n' } })),
    { tool: 'verify_build', input: {} },
    { text: 'The modules are ready and the project tests pass.' },
  ];
  for (const explicit of [false, true]) {
    const t = scriptedAgent(script);
    if (explicit) t.agent.deps.getSettings = () => ({ autoVerify: true, completionAudit: true });
    let audits = 0;
    t.agent.auditCompletion = async () => { audits++; return { done: true, remaining: [] }; };
    try {
      await t.agent.send('Create the modules', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
      assert.equal(audits, explicit ? 1 : 0);
    } finally { t.agent.dispose(); }
  }
});

test('project frames: a project opened through a link or short path still matches the real path in a stack', () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { projectFrames } = require('../src/main/guards');
  const real = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-frames-'));
  const link = real + '-link';
  fs.symlinkSync(real, link, 'junction');
  try {
    const stack = `TypeError: x\n    at f (${path.join(fs.realpathSync.native(real), 'lib.js')}:3:9)\n    at node:internal/main:1:1`;
    assert.deepEqual(projectFrames(stack, link), ['lib.js:3']);
    assert.deepEqual(projectFrames(stack, real), ['lib.js:3']);
  } finally { fs.rmSync(link, { force: true, recursive: false }); }
});

test('project profile: an unreadable folder in the project does not crash the request', { skip: process.platform === 'win32' && 'needs POSIX permissions' }, () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-noread-'));
  fs.mkdirSync(path.join(dir, 'locked'));
  fs.writeFileSync(path.join(dir, 'app.csproj'), '<Project />');
  fs.chmodSync(path.join(dir, 'locked'), 0o000);
  try {
    const p = require('../src/main/context').projectProfile(dir);
    assert.ok(typeof p.text === 'string');
  } finally { fs.chmodSync(path.join(dir, 'locked'), 0o755); }
});

// ---- Cross-file regression guard ----
test('newDiagnostics ignores pre-existing errors and line shifts, and reports new ones', () => {
  const { diagnosticLines, newDiagnostics } = require('../src/main/guards');
  const before = diagnosticLines('main.ts(3,7): error TS2322: Type \'number\' is not assignable to type \'string\'.\nsome noise');
  const after = diagnosticLines([
    'main.ts(5,7): error TS2322: Type \'number\' is not assignable to type \'string\'.', // moved, not new
    'main.ts(2,1): error TS2554: Expected 3 arguments, but got 2.',
    'src/x.ts:4 — TS2304: Cannot find name \'y\'.',
  ].join('\n'));
  assert.strictEqual(after.length, 3);
  assert.deepStrictEqual(newDiagnostics(before, after), [after[1], after[2]]);
});

test('agent: cross-file guard catches a signature change that breaks an importer, ignoring old errors', { timeout: 120_000 }, async () => {
  const t = scriptedAgent([
    { tool: 'read_file', input: { path: 'lib.ts' } },
    { tool: 'edit_file', input: { path: 'lib.ts', old_string: 'b: number)', new_string: 'b: number, c: number)' } },
    { tool: 'powershell', input: { command: 'npm test' } },
    { text: 'Done.' }, // main.ts now calls add() with too few arguments -> guard
    { tool: 'read_file', input: { path: 'main.ts' } },
    { tool: 'edit_file', input: { path: 'main.ts', old_string: 'add(1, 2)', new_string: 'add(1, 2, 3)' } },
    { tool: 'powershell', input: { command: 'npm test' } },
    { text: 'Fixed the caller.' },
  ]);
  fs.writeFileSync(path.join(t.dir, 'lib.ts'), 'export function add(a: number, b: number): number {\n  return a + b;\n}\n');
  // A pre-existing, unrelated error must not be blamed on the agent.
  fs.writeFileSync(path.join(t.dir, 'main.ts'), "import { add } from './lib';\nexport const total: number = add(1, 2);\nexport const label: string = 5;\n");
  try {
    await t.agent.send('add a third parameter to add', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
    const all = JSON.stringify(t.data.messages);
    const guardMsgs = t.data.messages.filter((m) => m.role === 'user' && JSON.stringify(m.content).includes('cross-file guard'));
    assert.strictEqual(guardMsgs.length, 1, 'exactly one cross-file nudge');
    const text = JSON.stringify(guardMsgs[0].content);
    assert.match(text, /main\.ts/);
    assert.match(text, /TS2554/);
    assert.doesNotMatch(text, /TS2322/, 'the pre-existing error is not reported');
    assert.ok(t.notices.some((n) => /Cross-file guard/.test(n)));
    assert.match(all, /Fixed the caller/, 'the agent fixed the caller and finished');
    const afterFix = t.data.messages.slice(t.data.messages.findIndex((m) => JSON.stringify(m.content).includes('add(1, 2, 3)')));
    assert.ok(!afterFix.some((m) => m.role === 'user' && /DROPs (cross-file|verification) guard/.test(JSON.stringify(m.content))), 'no further nudges once the caller is fixed');
  } finally { t.agent.dispose(); }
});

test('budget-model P0: compact toolDefs, shell log compression, and accurate contextWindow', () => {
  const providers = require('../src/main/providers');
  const tools = require('../src/main/tools');
  const t = scriptedAgent([{ text: 'ok' }]);
  try {
    const fullDefs = t.agent.toolDefs('claude-opus-5-5');
    const compactDefs = t.agent.toolDefs('ollama:qwen3:8b');
    assert.ok(compactDefs.length < fullDefs.length, 'compact mode omits non-essential meta tools');
    assert.ok(!compactDefs.some((d) => d.name === 'computer' || d.name === 'generate_image'));
    assert.ok(JSON.stringify(compactDefs).length < JSON.stringify(fullDefs).length * 0.65, 'compact schemas cut token overhead');

    // Finished files as a card: a small model has the tool at hand, a large one finds it with search_tools, a terminal has no chat.
    const has = (defs) => defs.some((d) => d.name === 'show_files');
    assert.deepEqual([has(compactDefs), has(fullDefs), has(t.agent.searchableBuiltinDefs())], [true, false, true]);
    t.agent.deps.noChat = true;
    assert.deepEqual([has(t.agent.toolDefs('ollama:qwen3:8b')), has(t.agent.searchableBuiltinDefs())], [false, false]);
    delete t.agent.deps.noChat;

    const noisyLines = Array.from({ length: 220 }, (_, i) => `ok ${i + 1} - passing test case number ${i + 1} with extra padding text`).join('\n');
    const errLog = `${noisyLines}\nnot ok 221 - login fails\nAssertionError: expected 200 to equal 401\n    at tests/auth.test.js:42:5\n[exit code 1]`;
    const compressed = tools.compressShellOutput(errLog, true);
    assert.ok(compressed.includes('not ok 221 - login fails'));
    assert.ok(compressed.includes('AssertionError: expected 200 to equal 401'));
    assert.ok(compressed.includes('verbose/passing lines omitted'));
    assert.ok(compressed.length < errLog.length);

    assert.equal(providers.contextWindow('deepseek:deepseek-chat'), 65_536);
    assert.equal(providers.contextWindow('openai:gpt-4o'), 128_000);
    assert.equal(providers.contextWindow('lmstudio:qwen-7b'), 32_768);
    assert.equal(providers.contextWindow('claude-opus-5-5'), 1_000_000);
  } finally { t.agent.dispose(); }
});

test('budget-model P1: parseToolJson repairs unescaped newlines & truncated braces, and extractTextToolCalls parses <tool_call>', () => {
  const ollama = require('../src/main/ollama');
  const withNewline = '{"path":"a.js","content":"line1\nline2",}';
  assert.deepEqual(ollama.parseToolJson(withNewline), { path: 'a.js', content: 'line1\nline2' });

  const truncated = '{"path":"b.js","offset":10';
  assert.deepEqual(ollama.parseToolJson(truncated), { path: 'b.js', offset: 10 });

  const text = 'Checking file now.\n<tool_call>\n{"name": "read_file", "arguments": {"path": "src/app.js"}}\n</tool_call>';
  const res = ollama.extractTextToolCalls(text);
  assert.equal(res.calls.length, 1);
  assert.equal(res.calls[0].name, 'read_file');
  assert.deepEqual(res.calls[0].input, { path: 'src/app.js' });
  assert.equal(res.cleanedText, 'Checking file now.');
});

test('budget-model P2: criticModelFor routes budget/local workers to stronger cross-family critic when available', () => {
  const providers = require('../src/main/providers');
  const critic = providers.criticModelFor('ollama:qwen3:8b', { hasAnthropic: true, hasGemini: true });
  assert.notEqual(critic, 'ollama:qwen3:8b');
  assert.ok(['anthropic', 'gemini'].includes(providers.providerOf(critic)));
  assert.equal(providers.criticModelFor('ollama:qwen3:8b', { ollamaEnabled: true }), 'ollama:qwen3:8b');
  const frontierCritic = providers.criticModelFor('claude-opus-5-5', { hasAnthropic: true, hasGemini: true });
  assert.notEqual(providers.familyOf(frontierCritic), 'anthropic');
  assert.equal(providers.providerOf(frontierCritic), 'gemini');
});

test('per-edit diagnostics catch CSS/HTML syntax issues and runBestOfN merges first passing worktree', async () => {
  const { execFileSync } = require('node:child_process');
  const providers = require('../src/main/providers');
  const t = scriptedAgent([
    { tool: 'write_file', input: { path: 'bad.css', content: 'body { color: red;\n' } },
    { tool: 'write_file', input: { path: 'bad.html', content: '<html><script>console.log(1)</html>\n' } },
    { text: 'Checked.' },
  ]);
  try {
    await t.agent.send('write css and html', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
    const all = JSON.stringify(t.data.messages);
    assert.match(all, /CSS SYNTAX WARNING/);
    assert.match(all, /HTML SYNTAX WARNING/);
  } finally { t.agent.dispose(); }

  // Best-of-N test in a fresh temp git repo
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-bon-'));
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@drops.local'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'DROPs Test'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'val.js'), 'module.exports = () => 0;\n');
  fs.writeFileSync(path.join(dir, 'val.test.js'), 'const assert = require("node:assert/strict"); assert.equal(require("./val")(), 42);\n');
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir });

  const { AgentSession } = require('../src/main/agent');
  const origCall = providers.callModel;
  providers.callModel = async (a) => {
    const s = JSON.stringify(a.messages);
    if (!s.includes('Candidate #2')) return { content: [{ type: 'text', text: 'Done.' }], stop_reason: 'end_turn', usage: {} };
    if (!s.includes('"tool_use_id":"bon_r"')) return { content: [{ type: 'tool_use', id: 'bon_r', name: 'read_file', input: { path: 'val.js' } }], stop_reason: 'tool_use', usage: {} };
    if (!s.includes('"tool_use_id":"bon_w"')) return { content: [{ type: 'tool_use', id: 'bon_w', name: 'write_file', input: { path: 'val.js', content: 'module.exports = () => 42;\n' } }], stop_reason: 'tool_use', usage: {} };
    if (!s.includes('"tool_use_id":"bon_t"')) return { content: [{ type: 'tool_use', id: 'bon_t', name: 'powershell', input: { command: 'node val.test.js' } }], stop_reason: 'tool_use', usage: {} };
    return { content: [{ type: 'text', text: 'Done.' }], stop_reason: 'end_turn', usage: {} };
  };
  const session = new AgentSession(
    { id: 'bon-root', projectDir: dir, messages: [], turns: [], usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 }, mode: 'yolo', effort: 'low' },
    { save: () => {}, send: () => {}, getSettings: () => ({ hasAnthropic: true, qaAgent: false }), getApiKey: () => 'k', getGeminiKey: () => null },
  );
  try {
    const res = await session.runBestOfN('make val.js return 42', {
      n: 2,
      model: 'claude-opus-5-5',
      verifyCmd: 'node val.test.js',
      mode: 'yolo',
    });
    assert.equal(res.ok, true, JSON.stringify({ res, val2: fs.readFileSync(path.join(dir, 'val.js'), 'utf8') }));
    assert.equal(res.winner, 2, JSON.stringify(res));
    assert.equal(res.merged, true, JSON.stringify(res));
    assert.match(fs.readFileSync(path.join(dir, 'val.js'), 'utf8'), /42/);
  } finally {
    providers.callModel = origCall;
    session.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('LoopGuard detects unchanged errors across edits, runtime assumptions, and non-git shell guard', async () => {
  const g = new LoopGuard(3);
  const errOut = 'TypeError: global.gc is not a function\n    at Object.<anonymous> (test/a.test.js:5:10)';
  g.record('powershell', { command: 'node --test' }, false, errOut);
  g.record('edit_file', { path: 'a.js', old_string: 'x', new_string: 'y' }, true);
  g.record('powershell', { command: 'node --test' }, false, errOut);
  assert.equal(g.sameErrStreak, 2);
  assert.equal(g.shouldEscalate(), true);
  const adv = g.recoveryAdvice('shell:node', errOut, process.cwd());
  assert.match(adv, /Runtime assumption error/);
  assert.match(adv, /Unchanged error across 2 verification attempts/);

  for (let i = 0; i < 3; i++) g.record('powershell', { command: 'node --test' }, false, errOut);
  assert.equal(g.shouldStopSafely(), true);

  const t = scriptedAgent([
    { tool: 'powershell', input: { command: 'cd src && GIT_PAGER=cat git diff' } },
    { tool: 'powershell', input: { command: '$env:GIT_PAGER="cat"; git rev-parse HEAD' } },
    { text: 'Checked.' },
  ]);
  try {
    await t.agent.send('check diff', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
    assert.match(JSON.stringify(t.data.messages), /Not a Git repository/);
  } finally { t.agent.dispose(); }

  const { isNonGitRepoCommand } = require('../src/main/guards');
  assert.equal(isNonGitRepoCommand('cd app && git status', false), true);
  assert.equal(isNonGitRepoCommand('GIT_PAGER=cat git log -n 5', false), true);
  assert.equal(isNonGitRepoCommand('$env:FOO="1"; git rev-parse --is-inside-work-tree', false), true);
  assert.equal(isNonGitRepoCommand('git init', false), false);
  assert.equal(isNonGitRepoCommand('echo "git status"', false), false);
  assert.equal(isNonGitRepoCommand('git status', true), false);
});

test('LoopGuard detects circular A->B->A debugging, exposes recovery metrics, and allows productive debugging', () => {
  const { LoopGuard } = require('../src/main/guards');
  const g = new LoopGuard(3);
  const editA = { path: 'app.js', old_string: 'x=1', new_string: 'x=2' };
  const editB = { path: 'app.js', old_string: 'x=2', new_string: 'x=1' };

  assert.equal(g.check('edit_file', editA), null);
  g.record('edit_file', editA, true, 'ok');
  g.record('shell', { command: 'npm test' }, false, 'TypeError: bad A');

  assert.equal(g.check('edit_file', editB), null);
  g.record('edit_file', editB, true, 'ok');
  g.record('shell', { command: 'npm test' }, false, 'ReferenceError: bad B');

  // Productive debugging: error signature changed, so shouldStopSafely must remain false
  assert.equal(g.shouldStopSafely(), false);

  // Oscillating back to editA after verification failed triggers circular debugging block
  const block = g.check('edit_file', editA);
  assert.match(block, /circular debugging/i);
  const metrics = g.getMetrics();
  assert.equal(metrics.toolErrors, 2);
  assert.equal(metrics.circularEdits, 1);
  assert.equal(metrics.loopBlocks, 1);

  // Fixing the issue and passing verification increments recoveredErrors
  g.record('shell', { command: 'npm test' }, true, 'all pass');
  assert.equal(g.getMetrics().recoveredErrors, 1);

  const tsGuard = new LoopGuard(3);
  tsGuard.record('shell', { command: 'node --experimental-strip-types --test' }, false, "ERR_MODULE_NOT_FOUND: Cannot find module '/tmp/bus' imported from '/tmp/test/bus.test.ts'");
  tsGuard.record('shell', { command: 'node --experimental-strip-types --test' }, false, "ERR_MODULE_NOT_FOUND: Cannot find module '/tmp/bus' imported from '/tmp/test/bus.test.ts'");
  const tsAdvice = tsGuard.recoveryAdvice('shell:node', "ERR_MODULE_NOT_FOUND: Cannot find module '/tmp/bus' imported from '/tmp/test/bus.test.ts'", process.cwd());
  assert.match(tsAdvice, /\.ts extension/i);
});

test('remember after passing verification does not reset verifiedAfterEdit or trigger verification guard', async () => {
  const t = scriptedAgent([
    { tool: 'write_file', input: { path: 'app.js', content: 'console.log(1);\n' } },
    { tool: 'shell', input: { command: 'node app.js' } },
    { tool: 'remember', input: { note: 'Run node app.js to verify' } },
    { text: 'Done.' },
  ]);
  try {
    await t.agent.send('create and verify app.js', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
    assert.doesNotMatch(JSON.stringify(t.data.messages), /DROPs verification guard/);
  } finally { t.agent.dispose(); }
});

test('Phase 4: criticSelectionFor matrix covers all worker families and availability combinations', () => {
  const providers = require('../src/main/providers');
  const allProv = { hasAnthropic: true, hasGemini: true, providers: { openai: { enabled: true } } };
  const workers = ['claude-opus-5-5', 'openai:gpt-5', 'gemini-4-hydrogen', 'ollama:qwen3:8b', 'lmstudio:qwen2.5-coder'];

  // 1. All providers available -> always cross-family
  for (const w of workers) {
    const sel = providers.criticSelectionFor(w, allProv);
    assert.equal(sel.mode, 'cross-family', `Expected cross-family for ${w}`);
    assert.notEqual(sel.criticFamily, providers.familyOf(w));
    assert.ok(sel.model);
  }

  // 2. Only one family (anthropic) available -> same-family for claude, cross-family for non-anthropic
  const onlyAnthropic = { hasAnthropic: true };
  const claudeSame = providers.criticSelectionFor('claude-opus-5-5', onlyAnthropic);
  assert.equal(claudeSame.mode, 'same-family');
  assert.equal(claudeSame.criticFamily, 'anthropic');
  assert.notEqual(claudeSame.model, 'claude-opus-5-5');

  // 3. Only one model configured -> unavailable
  const singleModel = { fusionModels: ['claude-opus-5-5'] };
  const unavail = providers.criticSelectionFor('claude-opus-5-5', singleModel);
  assert.equal(unavail.mode, 'unavailable');
  assert.equal(unavail.model, null);

  // 4. No providers configured -> unavailable
  const none = providers.criticSelectionFor('claude-opus-5-5', {});
  assert.equal(none.mode, 'unavailable');
  assert.equal(none.model, null);
});

test('Phase 4: cross-model gate agreement, double-disagree escalation, retry-on-null, and 8k-token cap', async () => {
  const { AgentSession } = require('../src/main/agent');
  const providers = require('../src/main/providers');
  const cli = require('../src/cli');
  const { buildExecutionLedger } = require('../src/main/agent-evidence');

  const makeRun = async ({ criticResponses, settingsOverride = {}, withEdit = true }) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-gate-'));
    const origCall = providers.callModel;
    const gateEvents = [];
    const notices = [];
    let workerStep = 0;
    let criticStep = 0;
    let lastCriticPromptLen = 0;
    providers.callModel = async ({ system, tools, messages }) => {
      if (!tools.length && String(system).includes('strict, fair reviewer')) {
        lastCriticPromptLen = String(messages?.[0]?.content?.[0]?.text || '').length;
        const resp = criticResponses[Math.min(criticStep++, criticResponses.length - 1)];
        return { content: [{ type: 'text', text: resp }], model: 'gemini-4-hydrogen', usage: { input_tokens: 100, output_tokens: 20 } };
      }
      workerStep++;
      if (withEdit && workerStep <= 6) {
        if (workerStep === 1) {
          return { content: [{ type: 'tool_use', id: `w${workerStep}`, name: 'write_file', input: { path: 'a.js', content: 'console.log(1);\n' } }], model: 'claude-opus-5-5', stop_reason: 'tool_use', usage: {} };
        }
        return { content: [{ type: 'tool_use', id: `w${workerStep}`, name: 'shell', input: { command: 'node a.js' } }], model: 'claude-opus-5-5', stop_reason: 'tool_use', usage: {} };
      }
      if (!withEdit && workerStep <= 6) {
        return { content: [{ type: 'tool_use', id: `r${workerStep}`, name: 'list_dir', input: { path: '.' } }], model: 'claude-opus-5-5', stop_reason: 'tool_use', usage: {} };
      }
      return { content: [{ type: 'text', text: 'All done.' }], model: 'claude-opus-5-5', stop_reason: 'end_turn', usage: {} };
    };
    const data = cli.initSessionData({ project: dir, mode: 'yolo' });
    const agent = new AgentSession(data, {
      send: (_id, type, payload) => {
        if (type === 'gate-verdict') gateEvents.push(payload);
        if (type === 'notice') notices.push(payload.message);
      },
      save: () => {},
      getSettings: () => ({
        hasAnthropic: true, hasGemini: true, completionAudit: true, autoVerify: true, ...settingsOverride,
      }),
      getApiKey: () => 'k', getGeminiKey: () => 'g', getModelStats: () => ({}),
    });
    try {
      await agent.send('Build and check a.js', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
      return { data, gateEvents, notices, criticStep, lastCriticPromptLen, ledger: buildExecutionLedger(data).join('\n'), agent };
    } finally {
      await agent.dispose();
      providers.callModel = origCall;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  // 1. Critic agrees -> proceeds & records done
  const agreed = await makeRun({ criticResponses: ['{"done": true, "remaining": []}'] });
  assert.equal(agreed.data.gateDecisions.length, 1);
  assert.equal(agreed.data.gateDecisions[0].verdict, 'done');
  assert.equal(agreed.data.gateDecisions[0].mode, 'cross-family');
  assert.match(agreed.ledger, /Cross-model gate decisions:/);
  // Lower-cost tiebreak picks gemini-4-hydrogen over claude-opus-5-5 for openai:gpt-5
  assert.equal(providers.criticSelectionFor('openai:gpt-5', { hasAnthropic: true, hasGemini: true }).model, 'gemini-4-hydrogen');

  // 2. Critic disagrees once then agrees -> agent sent back then proceeds
  const retried = await makeRun({ criticResponses: ['{"done": false, "remaining": ["Add edge test"]}', '{"done": true, "remaining": []}'] });
  assert.equal(retried.criticStep, 2);
  assert.equal(retried.data.gateDecisions.at(-1).verdict, 'done');

  // 3. Critic disagrees twice -> escalates with both verdicts side-by-side in card & chat text, verdict !== 'done'
  const escalated = await makeRun({ criticResponses: ['{"done": false, "remaining": ["Missing X"]}', '{"done": false, "remaining": ["Still missing X"]}'] });
  const escEv = escalated.gateEvents.find((e) => e.escalated);
  assert.ok(escEv, 'Expected escalation event');
  assert.match(escEv.workerClaim, /claude-opus-5-5/);
  assert.match(escEv.criticFindings, /gemini-4-hydrogen.*Still missing X/);
  assert.equal(escalated.data.gateDecisions.at(-1).verdict, 'escalated');
  assert.match(JSON.stringify(escalated.data.messages), /Cross-model gate escalation/);

  // 4. Audit returns null twice -> retries once, records unavailable, continues, tells user
  const unavail = await makeRun({ criticResponses: ['not valid json', 'still not json'] });
  assert.equal(unavail.criticStep, 2);
  assert.equal(unavail.data.gateDecisions[0].verdict, 'unavailable');
  assert.ok(unavail.notices.some((n) => /Completion audit unavailable/i.test(n)));

  // 5. crossModelGate: false -> does not record gateDecisions, and labels single-model audit as self-review
  const gateOff = await makeRun({
    criticResponses: ['{"done": false, "remaining": ["Add test"]}', '{"done": true, "remaining": []}'],
    settingsOverride: { crossModelGate: false, hasAnthropic: false, hasGemini: false, fusionModels: ['claude-opus-5-5'] },
  });
  assert.equal(gateOff.data.gateDecisions, undefined);
  assert.match(JSON.stringify(gateOff.data.messages), /A self-review of the task/);
  assert.doesNotMatch(JSON.stringify(gateOff.data.messages), /An independent review of the task/);

  // 6. No edits -> gate does not run
  const noEdits = await makeRun({ criticResponses: ['{"done": true, "remaining": []}'], withEdit: false });
  assert.equal(noEdits.criticStep, 0);
  assert.equal(noEdits.data.gateDecisions, undefined);

  // 7. Fix 6: real 8,000-token cap fires on large inputs and preserves JSON instruction tail
  const { AgentSession: AS2 } = require('../src/main/agent');
  const providers2 = require('../src/main/providers');
  const cli2 = require('../src/cli');
  const bigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-gate-cap-'));
  fs.writeFileSync(path.join(bigDir, 'SPEC.md'), 'R'.repeat(20000));
  const origCall2 = providers2.callModel;
  let capturedPrompt = '';
  providers2.callModel = async ({ messages }) => {
    capturedPrompt = String(messages?.[0]?.content?.[0]?.text || '');
    return { content: [{ type: 'text', text: '{"done": true, "remaining": []}' }], model: 'gemini-4-hydrogen', usage: {} };
  };
  const capAgent = new AS2(cli2.initSessionData({ project: bigDir, mode: 'yolo' }), {
    send: () => {}, save: () => {}, getSettings: () => ({}), getApiKey: () => null, getGeminiKey: () => 'g', getModelStats: () => ({}),
  });
  try {
    const v = await capAgent.auditCompletion(`Read SPEC.md ${'T'.repeat(25000)}`, 'A'.repeat(15000), 'gemini-4-hydrogen', new AbortController().signal);
    assert.deepEqual(v, { done: true, remaining: [] });
    assert.ok(Math.ceil(capturedPrompt.length / 4) <= 8000, `Expected <= 8000 tokens, got ${Math.ceil(capturedPrompt.length / 4)}`);
    assert.match(capturedPrompt, /Reply with JSON only:/);
  } finally {
    await capAgent.dispose();
    providers2.callModel = origCall2;
    fs.rmSync(bigDir, { recursive: true, force: true });
  }

  // 8. Fix 7: verify-scorecard does not leak previous turn's criticModel when gate did not run
  const scorecards = [];
  const dir7 = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-gate-turn-'));
  const origCall7 = providers2.callModel;
  let t7 = 0;
  let gateEnabled = true;
  providers2.callModel = async ({ system, tools }) => {
    if (!tools.length && String(system).includes('strict, fair reviewer')) {
      return { content: [{ type: 'text', text: '{"done": true, "remaining": []}' }], model: 'gemini-4-hydrogen', usage: {} };
    }
    t7++;
    if (t7 <= 6 || (t7 >= 8 && t7 <= 13)) {
      if (t7 === 1 || t7 === 8) return { content: [{ type: 'tool_use', id: `w${t7}`, name: 'write_file', input: { path: 'a.js', content: `console.log(${t7});\n` } }], model: 'claude-opus-5-5', stop_reason: 'tool_use', usage: {} };
      return { content: [{ type: 'tool_use', id: `s${t7}`, name: 'shell', input: { command: 'node a.js' } }], model: 'claude-opus-5-5', stop_reason: 'tool_use', usage: {} };
    }
    return { content: [{ type: 'text', text: 'Done.' }], model: 'claude-opus-5-5', stop_reason: 'end_turn', usage: {} };
  };
  const a7 = new AS2(cli2.initSessionData({ project: dir7, mode: 'yolo' }), {
    send: (_id, type, payload) => { if (type === 'verify-scorecard') scorecards.push(payload); },
    save: () => {},
    getSettings: () => ({ hasAnthropic: true, hasGemini: true, completionAudit: true, crossModelGate: gateEnabled, autoVerify: true }),
    getApiKey: () => 'k', getGeminiKey: () => 'g', getModelStats: () => ({}),
  });
  try {
    await a7.send('Turn 1 with gate', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
    assert.equal(scorecards[0].criticModel, 'gemini-4-hydrogen');
    gateEnabled = false;
    await a7.send('Turn 2 without gate', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
    assert.equal(scorecards[1].criticModel, null);
  } finally {
    await a7.dispose();
    providers2.callModel = origCall7;
    fs.rmSync(dir7, { recursive: true, force: true });
  }
});

test('continuation, stale-QA invalidation, fatigue-refusal, and anti-repetition guards work end-to-end', async () => {
  const { isContinuationPrompt, isUserBugReport, isFatigueOrRefusal, isRepeatedAssistantReply } = require('../src/main/agent');

  assert.equal(isContinuationPrompt('continue'), true);
  assert.equal(isContinuationPrompt('taratari'), true);
  assert.equal(isContinuationPrompt('fix all controllers'), false);

  assert.equal(isUserBugReport('controller ulta oita fix kor'), true);
  assert.equal(isUserBugReport('kaj korche na'), true);
  assert.equal(isUserBugReport('hello'), false);

  assert.equal(isFatigueOrRefusal('Kintu ekhon ami khub e klanto. Shubho ratri!'), true);
  assert.equal(isFatigueOrRefusal('Fixed steering in main.ts and verified.'), false);
  assert.equal(isFatigueOrRefusal("I'm exhausted, let's stop here."), true);
  assert.equal(isFatigueOrRefusal('Honestly I am completely exhausted.'), true);
  assert.equal(isFatigueOrRefusal('undo() returns true, then false once exhausted.'), false, 'a list that is used up is not a tired agent');
  assert.equal(isFatigueOrRefusal('The mail is sent again until the retries are exhausted.'), false);

  const canned = 'Server active at http://localhost:5173/ — QA 44/44 checks passed, build exit 0, no chunk warning.';
  assert.equal(isRepeatedAssistantReply(canned, canned), true);
  assert.equal(isRepeatedAssistantReply('Fixed on-foot movement in player.ts.', canned), false);

  // End-to-end: bug report clears stale unresolvedIssues, continuation preserves lastUserGoal,
  // and fatigue/refusal triggers a focus guard nudge back to the model.
  const t = scriptedAgent([
    { text: 'Ami khub e klanto, shubho ratri!' },
    { text: 'Checked both vehicle and on-foot controllers.' },
  ]);
  try {
    t.data.unresolvedIssues = ['C:\\sem: old parser error'];
    t.data.plan = { goal: 'Old parser QA check', steps: ['Finish parser QA'], files: [] };
    await t.agent.send('controller ulta oita fix kor', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
    assert.deepEqual(t.data.unresolvedIssues, []);
    assert.equal(t.data.lastUserGoal.text, 'controller ulta oita fix kor');
    const allMsgs = JSON.stringify(t.data.messages);
    assert.match(allMsgs, /DROPs focus guard/);
    assert.match(allMsgs, /DROPs bug report/);

    await t.agent.send('continue', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
    const afterContinue = JSON.stringify(t.data.messages);
    assert.match(afterContinue, /DROPs continuation/);
    assert.match(afterContinue, /controller ulta oita fix kor/);
  } finally {
    await t.agent.dispose();
  }
});

test('architecture fixes: bug prompts avoid tier-0 free downgrade, 429 falls back across cloud providers, and ledger prioritizes latest user goal', async () => {
  const providers = require('../src/main/providers');
  const { executionLedgerSections } = require('../src/main/agent-evidence');

  // 1. Bug/symptom questions should not be routed as trivial tier-0
  assert.notEqual(providers.initialTier('why is steering reversed'), 0);
  assert.notEqual(providers.initialTier('controller ulta ken'), 0);

  // 2. Explore phase prefers paid scout over $0 :free model when paid models exist
  const scout = providers.selectFusionModel({
    phase: 'explore',
    settings: {
      hasAnthropic: true,
      hasGemini: true,
      fusionModels: ['openai:muse-ember:free', 'gemini-4-hydrogen', 'claude-haiku-5-5'],
    },
  });
  assert.notEqual(scout, 'openai:muse-ember:free');

  // 3. executionLedgerSections puts latest user goal first and skips saved plan once completed
  const sections = executionLedgerSections({
    lastUserGoal: { text: 'fix on-foot human controls' },
    todos: [{ id: 't1', content: 'Old parser QA', status: 'pending' }],
    plan: { goal: 'Old parser QA' },
  });
  assert.match(sections['latest user goal'] || '', /fix on-foot human controls/);
  assert.match(sections['saved plan'] || '', /Old parser QA/);
  const completedSections = executionLedgerSections({
    lastUserGoal: { text: 'fix on-foot human controls' },
    planCompleted: true,
    plan: { goal: 'Old parser QA' },
  });
  assert.equal(completedSections['saved plan'], undefined);

  // 4. Cross-provider 429 fallback switches to another cloud provider even without Ollama
  const { AgentSession } = require('../src/main/agent');
  const cli = require('../src/cli');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-429-cloud-'));
  const origCall = providers.callModel;
  const seenModels = [];
  providers.callModel = async ({ model }) => {
    seenModels.push(model);
    if (seenModels.length === 1) {
      const err = new Error('429 rate limit');
      err.status = 429;
      throw err;
    }
    return { content: [{ type: 'text', text: 'Recovered on fallback provider.' }], model, stop_reason: 'end_turn', usage: {} };
  };
  const agent = new AgentSession(cli.initSessionData({ project: dir, mode: 'yolo' }), {
    send: () => {},
    save: () => {},
    getSettings: () => ({ hasAnthropic: true, hasGemini: true, autoFallback: true, ollamaEnabled: false, autoVerify: false }),
    getApiKey: () => 'k',
    getGeminiKey: () => 'g',
    getModelStats: () => ({}),
  });
  try {
    await agent.send('fix controls', { model: 'gemini-4-hydrogen', effort: 'low', mode: 'yolo' });
    assert.equal(seenModels.length, 2);
    assert.notEqual(seenModels[1], seenModels[0]);
  } finally {
    await agent.dispose();
    providers.callModel = origCall;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// A fake MCP server like Blender's: a tool that changes the scene, a screenshot tool, a text summary tool.
function fakeBlender({ trust = true } = {}) {
  const tools = [
    { name: 'execute_blender_code', inputSchema: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] } },
    { name: 'get_screenshot_of_window_as_image', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
    // The real server lists this one too: window panels and their sizes, nothing about the scene.
    { name: 'get_screenshot_of_window_as_json', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
    { name: 'get_objects_summary', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
    { name: 'render_viewport_to_path', inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
  ];
  const server = { name: 'blender', status: 'connected', config: { trust }, tools };
  const full = (t) => `mcp__blender__${t}`;
  const calls = [];
  return {
    calls,
    toolDefs: () => tools.map((t) => ({ name: full(t.name), description: t.name, input_schema: t.inputSchema, _mcp: { server: 'blender', tool: t.name, trusted: trust, readOnly: !!t.annotations?.readOnlyHint } })),
    find: (n) => { const t = tools.find((x) => full(x.name) === n); return t ? { server, tool: t } : null; },
    call: async (n) => {
      calls.push(n);
      if (n.endsWith('as_image')) return { text: '[image image/png]', images: [{ type: 'image', media_type: 'image/png', data: 'iVBORw0KGgo=' }], server: 'blender', tool: 'shot' };
      if (n.endsWith('objects_summary')) return { text: 'Objects: Cube (mesh), Camera, Light. No sphere.', server: 'blender', tool: 'sum' };
      return { text: 'ok', server: 'blender', tool: 'exec' };
    },
    resourceServers: () => [],
  };
}

test('MCP self-check: after a change in Blender, DROPs takes the screenshot itself and hands it to the model', async () => {
  const t = scriptedAgent([
    { tool: 'mcp__blender__execute_blender_code', input: { code: 'bpy.ops.mesh.primitive_uv_sphere_add()' } },
    { text: 'Added the red sphere.' },
    { text: 'The screenshot shows the sphere: it matches.' },
  ]);
  const mcp = fakeBlender();
  t.agent.deps.mcp = mcp;
  try {
    await t.agent.send('add a red sphere to the scene', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
    assert.deepEqual(mcp.calls, ['mcp__blender__execute_blender_code', 'mcp__blender__get_screenshot_of_window_as_image', 'mcp__blender__get_objects_summary'], 'DROPs called the screenshot tool, not the one needing a path, and the list of objects');
    const back = t.data.messages.find((m) => m.role === 'user' && JSON.stringify(m.content).includes('[DROPs looked at the result in blender]'));
    assert.ok(back, 'the model was handed the look');
    assert.ok(back.content.some((c) => c.type === 'image'), 'with the screenshot for a model that can see');
    assert.match(JSON.stringify(back.content), /add a red sphere/);
    assert.match(JSON.stringify(back.content), /Cube \(mesh\), Camera, Light/, 'and what the scene holds, as a screenshot can be covered or old');
    assert.ok(t.notices.some((n) => /looked at the result in blender/.test(n)));
  } finally { t.agent.dispose(); }
});

test('MCP self-check: a small local model gets the text summary; a model that looked itself is not asked again', async () => {
  const { pickMcpLook, noteMcpWork } = require('../src/main/harness-discipline');
  const mcp = fakeBlender();
  assert.equal(pickMcpLook(mcp, 'blender', true), 'mcp__blender__get_screenshot_of_window_as_image');
  assert.equal(pickMcpLook(mcp, 'blender', false), 'mcp__blender__get_objects_summary', 'text for a model that cannot see');
  const run = {};
  noteMcpWork(run, 'blender', { name: 'get_objects_summary', annotations: { readOnlyHint: true } }, true);
  assert.equal(run.mcpDirty, undefined, 'reading changes nothing');
  noteMcpWork(run, 'blender', { name: 'execute_blender_code' }, false);
  assert.equal(run.mcpDirty, undefined, 'a failed call changed nothing');
  noteMcpWork(run, 'blender', { name: 'execute_blender_code' }, true);
  assert.deepEqual([...run.mcpDirty], ['blender']);
  noteMcpWork(run, 'blender', { name: 'get_screenshot_of_window_as_image' }, true);
  assert.equal(run.mcpDirty.size, 0, 'the model looked itself');
  noteMcpWork(run, 'blender', { name: 'get_screenshot_of_window_as_json' }, true);
  assert.equal(run.mcpDirty.size, 0, 'reading the window layout changes nothing');
  noteMcpWork(run, 'blender', { name: 'execute_blender_code' }, true);
  noteMcpWork(run, 'blender', { name: 'get_screenshot_of_window_as_json' }, true);
  assert.equal(run.mcpDirty.size, 1, 'and is no look at the result');

  const t = scriptedAgent([
    { tool: 'mcp__blender__execute_blender_code', input: { code: 'x' } },
    { text: '{"new": false}' }, // DROPs asks first whether something new is to be designed
    { tool: 'mcp__blender__get_screenshot_of_window_as_image', input: {} },
    { text: 'Added it; the screenshot shows it.' },
  ]);
  const m2 = fakeBlender();
  t.agent.deps.mcp = m2;
  try {
    await t.agent.send('add a sphere', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
    assert.equal(m2.calls.length, 2, 'DROPs did not look again');
  } finally { t.agent.dispose(); }
});

test('MCP self-check: full auto never calls an untrusted server to look', async () => {
  const { mcpLookFindings } = require('../src/main/agent-completion');
  const mcp = fakeBlender({ trust: false });
  const session = { deps: { mcp }, data: { mode: 'yolo' }, alwaysAllow: new Set(), emit: () => {} };
  const findings = [];
  await mcpLookFindings(session, { s: {}, run: { mcpDirty: new Set(['blender']) }, opts: { model: 'claude-opus-5-5' } }, findings, []);
  assert.deepEqual(findings, []);
  assert.deepEqual(mcp.calls, []);
});

test('LoopGuard detects interleaved read/shell no-edit cycles and resets after an edit', () => {
  const g = new LoopGuard(3);
  const runCycle = () => {
    assert.equal(g.check('read_file', { path: 'a.js' }), null);
    g.record('read_file', { path: 'a.js' }, true, 'ok');
    assert.equal(g.check('shell', { command: 'node --test' }), null);
    g.record('shell', { command: 'node --test' }, true, 'pass');
  };
  for (let i = 0; i < 4; i++) runCycle();
  const blockMsg = g.check('shell', { command: 'node --test' });
  assert.match(String(blockMsg), /Loop guard:.*since your last edit/i);
  // Making a real edit resets the no-edit cycle counter
  assert.equal(g.check('edit_file', { path: 'a.js', old_string: '1', new_string: '2' }), null);
  g.record('edit_file', { path: 'a.js', old_string: '1', new_string: '2' }, true, 'edited');
  assert.equal(g.check('shell', { command: 'node --test' }), null);
});

test('loop guard: a check that fails with something new after each fix goes on; the same failure again stops', () => {
  const step = (g, n, output) => {
    const edit = { path: 'a.js', old_string: `x${n}`, new_string: `y${n}` }, cmd = { command: 'node check.js' };
    const blocked = g.check('edit_file', edit); g.record('edit_file', edit, true);
    const stopped = g.check('shell', cmd); g.record('shell', cmd, false, output);
    return blocked || stopped || g.exactStopReason();
  };
  const g = new LoopGuard(3);
  for (let i = 0; i < 7; i++) assert.equal(step(g, i, `AssertionError at check.js:${35 + i * 20} duration_ms ${i}`), null, `fault ${i} is a new one`);
  let stopped = null;
  for (let i = 7; i < 11; i++) stopped ||= step(g, i, `AssertionError at check.js:155 duration_ms ${i}`);
  assert.match(stopped, /failed 3 times with the same arguments/);
  // Outputs that always differ (random numbers) cannot keep it going for ever.
  const r = new LoopGuard(3); let end = 0;
  while (end < 30 && !step(r, end, `value ${end * 7919}`)) end++;
  assert.ok(end >= 8 && end <= 14, `stopped after ${end}`);
  // Without an edit in between, another output is no progress.
  const q = new LoopGuard(3), cmd = { command: 'node check.js' };
  for (let i = 0; i < 3; i++) { q.check('shell', cmd); q.record('shell', cmd, false, `value ${i * 13}`); }
  assert.ok(q.exactStopReason());
});

test('a command that only names a check, or asks a runner for help, is no check', () => {
  const list = ['npm test'];
  for (const c of ['echo "npm test"', 'Write-Host "npm run build passed"', 'git commit -m "fix npm test"', 'git add . && git commit -m "npm test is green"', 'grep -r "npm run build" .',
    'Select-String -Path package.json -Pattern "npm run build|test"', 'cat package.json | grep "npm test"', 'npm test --help', 'npm test -- --help', 'npx jest --listTests', 'pytest --collect-only', 'pytest --version'])
    assert.equal(isVerificationCommand(c, list, []), false, c);
  for (const c of ['npm test', 'cd web && npm test', 'echo start; npm test', 'npm test 2>&1 | grep fail', 'npm test | tail -5', 'echo y | npm test', 'cmd /c "npm test"', 'echo "$(npm test)"',
    'npx jest --version; npx jest', 'if ($true) { npm test }', 'git stash; npm run build', 'npm run test:unit && echo ok', 'git bisect run npm test'])
    assert.equal(isVerificationCommand(c, list, []), true, c);
  assert.equal(isVerificationCommand('node app.js --version', [], ['app.js']), true, 'the project\'s own program answers');
  assert.equal(isVerificationCommand('echo "node app.js"', [], ['app.js']), false);
  assert.equal(isVerificationCommand('grep -q ready out.txt', ['grep -q ready out.txt']), true, 'the user chose this check');
});

test('two different downloads that begin with the same setting are not one failure, and one edit sent to multi_edit is done', () => {
  const { failureKey } = require('../src/main/guards'), key = (command) => failureKey('shell', { command });
  const quiet = "$ProgressPreference='SilentlyContinue'; ";
  assert.notEqual(key(`${quiet}Invoke-WebRequest -Uri https://a.example/a.glb`), key(`${quiet}npm run build`));
  assert.equal(key(`${quiet}npm run build`), key('npm run build'));
  const { repairInput } = require('../src/main/tool-input'), schema = require('../src/main/tools').TOOL_DEFS?.find((x) => x.name === 'multi_edit')?.input_schema
    || { type: 'object', properties: { path: { type: 'string' }, edits: { type: 'array', items: { type: 'object', properties: { old_string: { type: 'string' }, new_string: { type: 'string' } } } } }, required: ['path', 'edits'] };
  const one = { path: 'a.html', old_string: 'x', new_string: 'y' }; repairInput(one, schema);
  assert.deepEqual(one, { path: 'a.html', edits: [{ old_string: 'x', new_string: 'y' }] });
});
