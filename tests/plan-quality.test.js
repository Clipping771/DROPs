'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const providers = require('../src/main/providers');
const cli = require('../src/cli');
const { AgentSession } = require('../src/main/agent');
const { planProblems, requestAsks, stepParts, checkable } = require('../src/main/plan-quality');

const OK = 'node -e "process.exit(0)"';
const say = (text) => ({ content: [{ type: 'text', text }], model: 'claude-haiku-5-5', stop_reason: 'end_turn', usage: {} });
const save = (id, input) => ({ content: [{ type: 'tool_use', id, name: 'save_plan', input }], model: 'claude-haiku-5-5', stop_reason: 'tool_use', usage: {} });

/** Runs requests against a scripted lead and worker. `lead` and `worker` get the messages of each call. */
async function session({ lead, worker = () => say('Done.'), mode = 'yolo', data: initial = {} }, run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-plan-quality-'));
  const original = providers.callModel;
  let turn = 0;
  providers.callModel = async ({ system, messages, tools }) => (String(system).includes('You are an edit sub-agent')
    ? worker(messages, tools)
    // Asked before a new page: what the user needs. It is no turn of the lead.
    : String(system).includes('what a user really needs') ? say('{"new": false}') : lead(++turn, messages));
  const data = Object.assign(cli.initSessionData({ project: dir, mode }), initial);
  const agent = new AgentSession(data, {
    send: () => {}, save: () => {}, getSettings: () => ({ autoVerify: false, completionAudit: false }),
    getApiKey: () => 'k', getGeminiKey: () => null, getModelStats: () => ({}),
  });
  try {
    await run({ data, ask: (text) => agent.send(text, { model: 'claude-haiku-5-5', effort: 'low', mode }) });
  } finally {
    await agent.dispose();
    providers.callModel = original;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const toolResult = (data, id) => data.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).find((b) => b.type === 'tool_result' && b.tool_use_id === id);
const textOf = (messages) => JSON.stringify(messages);

test('the chess plan a small model really wrote is judged weak, for reasons it can act on', () => {
  const tasks = [
    { id: 'step_setup', content: 'Setup project files and install dependencies', acceptance: 'Dependencies installed successfully' },
    { id: 'step_logic', content: 'Implement chess types, rules integration, and WebAudio sound utility', acceptance: 'Chess logic and sound utility compile' },
    { id: 'step_ui', content: 'Implement UI overlays, move history, AI player, and verify build', acceptance: 'Production build and browser verification pass' },
    { id: 'verify-plan', content: 'Verify the combined result', acceptance: 'npm run build' },
  ];
  const problems = planProblems({ structuredDag: true }, tasks);
  assert.equal(problems.length, 3);
  assert.match(problems[0], /No runnable check: step_setup, step_logic, step_ui\./);
  assert.match(problems[1], /No files named: step_setup, step_logic, step_ui\./);
  assert.match(problems[2], /Too much in one step: step_ui\./);
});

test('a sound plan is accepted: checks, files, document steps, steps that only run something, and requirement checks', () => {
  const tasks = [
    { id: 'a', content: 'Create the rules engine and its types', acceptance: 'npx tsc --noEmit', files: ['src/rules.ts'] },
    { id: 'b', content: 'Write the guide', acceptance: 'Guide explains setup', files: ['README.md'] },
    { id: 'c', content: 'Run the whole test suite', acceptance: 'npm test' },
    { id: 'd', content: 'Add export', acceptance: 'Run check_requirement for FR-2', files: ['src/export.ts'] },
    { id: 'done', status: 'completed', content: 'Old step without details' },
  ];
  assert.deepEqual(planProblems({ structuredDag: true }, tasks), []);
  assert.deepEqual(planProblems({ structuredDag: false }, [{ id: 'step-1', content: 'Map the code' }]), [], 'an outline of plain strings is left alone');
});

test('a check that cannot fail is no check, and the parts of a step are counted', () => {
  for (const text of ['echo done', 'true', 'exit 0', 'ls', 'It works', '', `node -e "console.log('BROWSER-STEP: play it')" && echo RUN_STEP`]) assert.equal(checkable(text), false, text);
  for (const text of ['npm test', 'Run npm run build', 'echo building && npm test', 'test -f dist/index.html']) assert.equal(checkable(text), true, text);
  assert.equal(stepParts('Implement UI overlays, move history, AI player, and verify build'), 4);
  assert.equal(stepParts('Create the board and pieces'), 2);
  assert.equal(stepParts('Add `a, b, c, d` support (one, two, three)'), 1);
});

test('what a request lists is read from any language; prose, code and prohibitions are not steps', () => {
  assert.deepEqual(requestAsks('Build chess:\n- 3D board\n- **Move history**\n* Sound effects\n- Do not add a login\n```\n- not this\n```'), ['3D board', 'Move history', 'Sound effects']);
  assert.deepEqual(requestAsks('১. বোর্ড বানাও\n২. শব্দ যোগ করো'), ['বোর্ড বানাও', 'শব্দ যোগ করো']);
  assert.deepEqual(requestAsks('Fix the login, then add a test.'), []);
});

test('a listed request that no step covers is named, and can be answered for by its number', () => {
  const asks = ['Move history panel', 'Sound effects on capture', 'খেলা সেভ করা'];
  const tasks = [{ id: 'a', content: 'Show the move history', acceptance: 'npm test', files: ['src/History.tsx'] }];
  const plan = { structuredDag: true, goalAlignment: 'Everything is covered.' };
  const [problem, ...rest] = planProblems(plan, tasks, asks);
  assert.deepEqual(rest, []);
  assert.doesNotMatch(problem, /R1:/);
  assert.match(problem, /R2: Sound effects on capture\n- R3: খেলা সেভ করা/);
  assert.deepEqual(planProblems({ ...plan, goalAlignment: 'R2 is left out: no sound files. R3 is done by step a.' }, tasks, asks), []);
});

test('save_plan sends a weak plan back, and runs the repaired one', async () => {
  const weak = { goal: 'Page', files: ['a.js'], verification: OK, steps: [{ id: 'page', content: 'Build page', dependsOn: [], acceptance: 'Page looks right' }] };
  const good = { ...weak, steps: [{ ...weak.steps[0], files: ['a.js'], acceptance: OK }, { id: 'sound', content: 'Add sound effects', dependsOn: ['page'], files: ['b.js'], acceptance: OK }] };
  let workers = 0;
  await session({ lead: (turn) => (turn === 1 ? save('p1', weak) : turn === 2 ? save('p2', good) : say('Finished.')), worker: () => { workers++; return say('Done.'); } }, async ({ data, ask }) => {
    await ask('Make this:\n- a page\n- sound effects');
    const first = toolResult(data, 'p1');
    assert.equal(first.is_error, true);
    assert.match(first.content, /No runnable check: page/);
    assert.match(first.content, /R2: sound effects/);
    assert.ok(!toolResult(data, 'p2').is_error);
    assert.equal(data.plan.warning, undefined);
    assert.equal(workers, 2, 'only the repaired plan was carried out');
    assert.ok(data.todos.every((task) => task.status === 'completed'));
  });
});

test('a model that cannot repair its plan still gets to work; unproved steps are reported as not checked everywhere', async () => {
  const weak = { goal: 'Two parts', files: ['a.js'], verification: OK, steps: [
    { id: 'one', content: 'Build one', dependsOn: [], acceptance: 'One compiles' }, { id: 'two', content: 'Build two', dependsOn: ['one'], acceptance: OK, files: ['b.js'] }] };
  let history = '';
  await session({ lead: (turn) => (turn <= 3 ? save(`p${turn}`, { ...weak, rationale: `try ${turn}` }) : say('Finished.')),
    worker: (messages) => { if (textOf(messages).includes('# Planned Task: two')) history = textOf(messages); return say('Done.'); } }, async ({ data, ask }) => {
    await ask('Build two parts');
    assert.match(data.plan.warning, /The plan still has gaps: No runnable check: one/);
    const task = Object.fromEntries(data.plan.tasks.map((t) => [t.id, t]));
    assert.deepEqual([task.one.status, task.one.unchecked, task.two.status, task.two.unchecked], ['completed', true, 'completed', undefined]);
    assert.match(history, /it had no runnable check: nothing has proved it/);
    assert.doesNotMatch(history, /The acceptance check passed/);
    assert.match(textOf(data.messages), /these had no runnable check, so nothing has proved them: \\"Build one\\"/);
    assert.doesNotMatch(textOf(data.messages), /All planned tasks completed and passed/);
  });
});

// Seen with a small model on 27 December 2026: a queue in one file, over 15 minutes and 98 requests, one helper per step.
test('steps in a row on the same source file go to one helper, and the check of each still runs', async () => {
  const step = (id, files, after = []) => ({ id, content: `Build ${id}`, dependsOn: after, files, acceptance: OK });
  for (const [files, helpers] of /** @type {[string[][], number][]} */ ([[[['queue.js'], ['./queue.js', 'test/queue.test.js']], 1], [[['queue.js'], ['store.js']], 2]])) {
    let workers = 0, ref; const prompts = [];
    await session({ lead: (turn) => (turn === 1 ? save('p1', { goal: 'Queue', files: files.flat(), verification: OK, steps: [step('add', files[0]), { ...step('retry', files[1], ['add']), acceptance: exists('made.txt', 'x') }] }) : say('Finished.')),
      worker: (messages) => { workers++; prompts.push(textOf(messages)); if (workers >= helpers) fs.writeFileSync(path.join(ref.projectDir, 'made.txt'), 'x'); return say('Done.'); } }, async ({ data, ask }) => {
      ref = data;
      await ask('Build a queue');
      const saved = toolResult(data, 'p1');
      assert.ok(!saved.is_error, saved.content);
      assert.equal(workers, helpers);
      if (helpers === 1) assert.match(prompts[0], /1\. add: Build add[\s\S]*2\. retry: Build retry/);
      assert.ok(data.plan.tasks.every((task) => task.status === 'completed' && !task.unchecked), JSON.stringify(data.plan.tasks));
    });
  }
});

// Seen with a small model on 27 December 2026: "make a plan, do not write code yet" was planned and then built at once.
test('a request for a plan only: nothing is written until the user agrees', async () => {
  const file = (name) => ({ content: [{ type: 'tool_use', id: `w-${name}`, name: 'write_file', input: { path: name, content: 'x\n' } }], model: 'claude-haiku-5-5', stop_reason: 'tool_use', usage: {} });
  const steps = [{ id: 'a', content: 'Build a', dependsOn: [], files: ['queue.js'], acceptance: OK }, { id: 'b', content: 'Build b', dependsOn: ['a'], files: ['b.js'], acceptance: OK }];
  for (const [request, yes] of [['Make a plan for queue.js: a job queue. Do not write code yet.', 'ok koro'], ['queue.js er ekta plan banao, ekhono code likho na', 'thik ache']]) {
    let workers = 0;
    await session({ lead: (turn) => [save('p1', { goal: 'Queue', files: ['queue.js', 'b.js'], verification: OK, steps }), file('queue.js'), file('PLAN.md'), say('Here is the plan. Shall I start?')][turn - 1] || say('Finished.'),
      worker: () => { workers++; return say('Done.'); } }, async ({ data, ask }) => {
      await ask(request);
      assert.equal(workers, 0, request);
      assert.match(toolResult(data, 'w-queue.js').content, /DROPs plan only/);
      assert.ok(!toolResult(data, 'w-PLAN.md').is_error, 'the plan itself may be written down');
      assert.ok(!fs.existsSync(path.join(data.projectDir, 'queue.js')));
      assert.doesNotMatch(textOf(data.messages), /unfinished items/, 'open steps are right here');
      await ask(yes);
      assert.equal(workers, 2, `${yes}: now it is carried out`);
      assert.deepEqual(data.lastUserGoal.limits || [], []);
    });
  }
});

test('which requests want a plan only', () => {
  const { wantsPlanOnly } = require('../src/main/user-goal');
  for (const yes of ['Just give me a plan', 'Plan only please: login page', "Write a design for the cache, don't start coding yet", 'login er jonno sudhu plan dao', 'plan koro, ekhon code koro na', 'একটা প্ল্যান বানাও, এখন কোড লিখো না', 'শুধু পরিকল্পনা দাও', 'Give me a proposal. No code yet.']) assert.ok(wantsPlanOnly(yes), yes);
  for (const no of ['Make a plan and build it', 'Build the page. Do not write tests for now.', 'Carry out the plan, do not change the database', 'plan ta kaj kore na, thik koro', 'Design a landing page without creating new files', 'Fix the planner, do not write to the log file', 'ekta page banao, ekhono login lagbe na', 'Add a plan field to the user form']) assert.ok(!wantsPlanOnly(no), no);
});

test('which steps go to one helper', () => {
  const { sameFileSteps } = require('../src/main/planner');
  const step = (id, files, dependsOn = [], more = {}) => ({ id, content: id, status: 'pending', dependsOn, files, ...more });
  const ids = (tasks) => sameFileSteps(tasks[0], tasks).map((task) => task.id).join(' ');
  assert.equal(ids([step('api', ['queue.js']), step('retry', ['queue.js'], ['api']), step('t1', ['test/queue.test.js'], ['retry']), step('t2', ['test/queue.test.js'], ['t1']), step('all', undefined, ['t2'])]), 'api retry t1 t2', 'the tests of a file belong to it');
  assert.equal(ids([step('api', ['a.js']), step('page', ['b.js'], ['api']), step('more', ['a.js'], ['page'])]), 'api', 'another file, and what waits for it');
  assert.equal(ids([step('api', ['a.js', 'b.js']), step('next', ['a.js'], ['api'])]), 'api', 'a step on several files stays alone');
  assert.equal(ids([step('api', undefined), step('next', ['a.js'], ['api'])]), 'api', 'files not known');
  assert.equal(ids([step('api', ['a.js']), step('old', ['a.js'], [], { status: 'blocked' }), step('after', ['a.js'], ['old'])]), 'api');
  assert.equal(ids(Array.from({ length: 20 }, (_, i) => step(`s${i}`, ['a.js'], i ? [`s${i - 1}`] : []))).split(' ').length, 12);
});

test('a sub-agent cannot replace the plan it works for', async () => {
  const plan = { goal: 'The whole game', files: ['a.js'], verification: OK, steps: [{ id: 'board', content: 'Build board', dependsOn: [], files: ['a.js'], acceptance: OK }] };
  let offered; let reply = ''; let call = 0;
  await session({ lead: (turn) => (turn === 1 ? save('p1', plan) : say('Finished.')), worker: (messages, tools) => {
    offered = tools.map((tool) => tool.name);
    if (++call === 1) return save('w1', { goal: 'Only connect the board', files: ['a.js'], steps: ['Fix board'], verification: OK });
    reply = textOf(messages); return say('Done.');
  } }, async ({ data, ask }) => {
    await ask('Build the game');
    assert.ok(!offered.includes('save_plan'));
    assert.match(reply, /save_plan is not available to an edit sub-agent/);
    assert.equal(data.plan.goal, 'The whole game');
    assert.deepEqual(data.plan.steps, ['Build board']);
  });
});

const halfDone = (request) => ({
  lastUserGoal: { text: 'Build the whole chess game', at: 1 },
  plan: { goal: 'The whole chess game', ...(request === undefined ? {} : { request }), steps: ['Set up project', 'Build board'], structuredDag: false, tasks: [
    { id: 'setup', content: 'Set up project', status: 'completed', dependsOn: [], evidence: 'built' },
    { id: 'board', content: 'Build board', status: 'blocked', dependsOn: ['setup'], blocker: 'failed' }] },
});

test('a re-plan continues the job: same goal, finished steps stay, and a reused ID is not taken for finished work', async () => {
  const next = { goal: 'Connect the board', files: ['b.js'], verification: OK, steps: [
    { id: 'squares', content: 'Draw squares', dependsOn: ['setup'], files: ['b.js'], acceptance: OK }] };
  await session({ data: halfDone('Build the whole chess game'), mode: 'plan', lead: (turn) => (turn === 1 ? save('p1', next) : say('Saved.')) }, async ({ data, ask }) => {
    await ask('continue');
    assert.equal(data.plan.goal, 'The whole chess game');
    assert.deepEqual(data.plan.steps, ['Set up project', 'Draw squares']);
    assert.deepEqual(data.plan.tasks.map((t) => [t.id, t.status]), [['setup', 'completed'], ['squares', 'pending'], ['verify-plan', 'pending']]);
  });
  const reused = { ...next, steps: [{ id: 'setup', content: 'Draw squares on canvas', dependsOn: [], files: ['b.js'], acceptance: OK }] };
  await session({ data: halfDone('Build the whole chess game'), mode: 'plan', lead: (turn) => (turn === 1 ? save('p1', reused) : say('Saved.')) }, async ({ data, ask }) => {
    await ask('continue');
    assert.equal(data.plan.tasks.find((t) => t.id === 'setup').status, 'pending');
  });
});

test('a plan for another request starts clean', async () => {
  const other = { goal: 'A notes page', files: ['n.js'], verification: OK, steps: [{ id: 'setup', content: 'Set up project', dependsOn: [], files: ['n.js'], acceptance: OK }] };
  for (const request of ['Build the whole chess game', undefined]) {
    await session({ data: halfDone(request), mode: 'plan', lead: (turn) => (turn === 1 ? save('p1', other) : say('Saved.')) }, async ({ data, ask }) => {
      await ask('Now build a notes page');
      assert.equal(data.plan.goal, 'A notes page');
      assert.deepEqual(data.plan.steps, ['Set up project']);
      assert.equal(data.plan.tasks.length, 2);
      if (request) assert.equal(data.plan.tasks[0].status, 'pending');
    });
  }
});

test('the Continue button of a plan keeps the user\'s real request', async () => {
  const { isPlanContinuation } = require('../src/main/planner');
  const button = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'chat-activity.js'), 'utf8').match(/inp\.value = '(Continue and finish[^']+)'/)[1];
  assert.equal(isPlanContinuation(button), true, 'it resumes the plan');
  await session({ data: halfDone('Build the whole chess game'), mode: 'plan', lead: () => say('Going on.') }, async ({ data, ask }) => {
    await ask(button);
    assert.equal(data.lastUserGoal.text, 'Build the whole chess game');
  });
});

test('listed requests that left no trace in the changed files are named, carefully', () => {
  const { unseenAsks } = require('../src/main/plan-quality');
  const asks = ['list notes', 'search notes', 'export notes to PDF'];
  assert.deepEqual(unseenAsks(['login with email', 'dark mode', 'export to PDF'], 'login.js\nfunction login(email) {}\n.dark { }'), ['export to PDF']);
  assert.deepEqual(unseenAsks(['login with email', 'export to PDF'], 'function login(){}\nfunction exportPdf(){}'), []);
  assert.deepEqual(unseenAsks(asks, 'const x = 1;'), [], 'nothing recognised: nothing is claimed');
  assert.deepEqual(unseenAsks(['login', 'ডার্ক মোড'], 'login'), [], 'a request without Latin words is not judged');
  assert.deepEqual(unseenAsks([], 'x'), []);
  assert.deepEqual(unseenAsks(['run', 'jump', 'three coins'], 'let vx = 0; function jump() {} const coins = []'), [], 'a game that walks has no word for "run"');
  assert.deepEqual(unseenAsks(asks, 'notes.js\nexports.list = () => notes; exports.search = 1'), ['export notes to PDF'], 'the word they share proves nothing');
});

test('"continue" is understood in English, Banglish and Bangla, by the request and by the plan alike', () => {
  const { isPlanContinuation } = require('../src/main/planner');
  const { isContinuationPrompt, continuationKind } = require('../src/main/turn-guards');
  for (const text of ['continue', 'Please continue', 'continue please', 'ok continue koro', 'keep going', 'carry on!', 'finish the rest', 'chalao', 'chaliye jao', 'chaliye jao vai', 'Kaj chalao', 'chalate thako', 'baki ta koro',
    'baki kaj shesh koro', 'shesh koro', 'plan ta continue koro', 'চালিয়ে যাও', 'চালি\u09df\u09c7 যাও।', 'চালাও', 'বাকিটা করো', 'বাকি কাজ শেষ করো', 'দয়া করে শেষ করো', 'এগিয়ে যান']) {
    assert.equal(isContinuationPrompt(text), true, `request kept: ${text}`);
    assert.equal(isPlanContinuation(text), true, `plan resumed: ${text}`);
  }
  // An agreement keeps the request too, but starts only a plan that the user approved.
  for (const text of ['go ahead', 'do it', 'koro', 'hae koro', 'Thik ache koro', 'shuru koro', 'abar cholo', 'cholo', 'hmm koro', 'okay go', "let's go", 'ja korar kor', 'ja valo mone hoy koro', 'চলো', 'হ্যাঁ, করো', 'শুরু করো', 'করে দাও']) {
    assert.equal(isContinuationPrompt(text), true, text);
    assert.deepEqual([isPlanContinuation(text), isPlanContinuation(text, true)], [false, true], text);
  }
  for (const text of ['yes', 'ok', 'thik ache', 'আচ্ছা']) assert.deepEqual([continuationKind(text), isContinuationPrompt(text), isPlanContinuation(text, true)], ['yes', false, true], text);
  for (const text of ['continue with the login page', 'fix koro', 'login ta koro', 'chaliye jao kintu color lal koro', 'koro na', 'chalao na', 'shesh hoyeche?', 'continue?', 'next.js diye banao', 'baki koto', 'plan', 'vai', 'thik koro',
    'ঠিক করো', 'লগইনটা করো', 'চালিয়ে যাও না', 'start the server', 'finish the login', 'go to the settings page', 'cholo login page banai', 'ja ja bolsi shegula koro', 'abar cholche na', ''])
    assert.deepEqual([continuationKind(text), isPlanContinuation(text, true)], [null, false], text);
});

test('"chaliye jao" after a pause keeps the user\'s real request', async () => {
  await session({ data: halfDone('Build the whole chess game'), mode: 'plan', lead: () => say('Going on.') }, async ({ data, ask }) => {
    for (const text of ['chaliye jao', 'বাকিটা করো', 'thik ache koro', 'yes please']) {
      await ask(text);
      assert.equal(data.lastUserGoal.text, 'Build the whole chess game', text);
    }
  });
});

test('things named in passing and things ruled out are kept, in three languages', () => {
  const { inlineParts, requestLimits } = require('../src/main/plan-quality');
  assert.deepEqual(inlineParts('Build a notes app with login, dark mode and export to PDF. It must work offline.'), ['login', 'dark mode', 'export to PDF']);
  assert.deepEqual(inlineParts('Ekta notes app banao, login thakbe, dark mode thakbe, ar PDF export kora jabe.'), ['login', 'dark mode', 'PDF export']);
  assert.deepEqual(inlineParts('একটা অ্যাপ বানাও, লগইন থাকবে, ডার্ক মোড থাকবে, সার্চ থাকবে।').length, 3);
  for (const prose of ['Fix the login, then add a test.', 'The page is slow, ugly and old. Why?', 'Rename a, b and c in utils.js.', 'Write a function that takes name, age and city.', 'Open the page with Chrome and check it.', ''])
    assert.deepEqual(inlineParts(prose), [], prose);
  assert.deepEqual(requestAsks('Features:\na) login\nb) export\n(c) PDF'), ['login', 'export', 'PDF']);
  assert.deepEqual(requestLimits('Make a page:\n- show the list\n- Do not use any library\n- Never store passwords in plain text\nIt must be fast. No external CDN please.'),
    ['Do not use any library', 'Never store passwords in plain text', 'No external CDN please.']);
  for (const limit of ['kono library use korba na.', 'login lagbe na', 'design ta bodlaba na', 'React chhara banao', 'লগইন লাগবে না', 'কোনো লাইব্রেরি ব্যবহার করবে না']) assert.equal(requestLimits(limit).length, 1, limit);
  for (const none of ['Add a login page.', 'login ta kaj kore, thik ache', 'Why does it not work?', 'Show the number of notes']) assert.deepEqual(requestLimits(none), [], none);
});

test('what was ruled out far down in a long request stays in sight, and a packed long request says what is left out', () => {
  const { executionLedgerSections } = require('../src/main/agent-evidence'), { pinRequest } = require('../src/main/user-goal');
  const goal = (text) => executionLedgerSections({ lastUserGoal: { text: text.slice(0, 500), limits: ['Do not use any library'] } });
  assert.match(goal('x'.repeat(600))['limits of the user'], /- Do not use any library/);
  assert.equal(goal('Make a page. Do not use any library')['limits of the user'], undefined, 'it is in the goal line already');
  const filler = 'Some words about the background.\n'.repeat(300);
  const long = `Build a shop.\n${filler}- pay by card\nNever store the card number.\n${filler}\n- LAST: send a receipt`;
  const kept = pinRequest(long);
  assert.ok(kept.length <= 8300 && kept.startsWith('Build a shop.') && kept.endsWith('- LAST: send a receipt'));
  for (const part of ['- pay by card', '- Never store the card number.']) assert.ok(kept.includes(part), part);
  assert.match(kept, /\d+ characters of this long request are left out here/);
  assert.equal(pinRequest('short'), 'short');
});

const exists = (file, text) => `node -e "process.exit(require('fs').readFileSync('${file}','utf8').includes('${text}')?0:1)"`;
const planned = (messages) => /# Planned Tasks?: (?:\w+, )*(\w+)/.exec(textOf(messages.slice(-1)))?.[1];

test('a later step that breaks an earlier one: the earlier step is opened again, repaired, and only then the plan is done', async () => {
  const plan = { goal: 'Two parts', files: ['a.txt', 'b.txt'], verification: OK, steps: [
    { id: 'one', content: 'Write one', dependsOn: [], files: ['a.txt'], acceptance: exists('a.txt', 'good') },
    { id: 'two', content: 'Write two', dependsOn: ['one'], files: ['b.txt'], acceptance: exists('b.txt', 'good') }] };
  const worked = []; let ref;
  await session({ lead: (turn) => (turn === 1 ? save('p1', plan) : say('Finished.')), worker: (messages) => {
    const id = planned(messages), dir = ref.projectDir;
    worked.push(id);
    fs.writeFileSync(path.join(dir, id === 'one' ? 'a.txt' : 'b.txt'), 'good');
    if (id === 'two') fs.writeFileSync(path.join(dir, 'a.txt'), 'broken'); // the side effect nobody mentions
    return say('Done.');
  } }, async ({ data, ask }) => {
    ref = data;
    await ask('Build two parts');
    assert.deepEqual(worked, ['one', 'two', 'one']);
    assert.equal(fs.readFileSync(path.join(data.projectDir, 'a.txt'), 'utf8'), 'good');
    assert.ok(data.plan.tasks.every((task) => task.status === 'completed' && !task.recheck && !task.unchecked));
  });
});

test('steps that keep breaking each other end as not checked, not as an endless loop', async () => {
  const plan = { goal: 'Two parts', files: ['a.txt'], verification: OK, steps: [
    { id: 'one', content: 'Write one', dependsOn: [], files: ['a.txt'], acceptance: exists('a.txt', 'one') },
    { id: 'two', content: 'Write two', dependsOn: ['one'], files: ['a.txt'], acceptance: exists('a.txt', 'two') }] };
  let ref, workers = 0;
  await session({ lead: (turn) => (turn === 1 ? save('p1', plan) : say('Finished.')), worker: (messages) => {
    workers++; fs.writeFileSync(path.join(ref.projectDir, 'a.txt'), planned(messages)); return say('Done.');
  } }, async ({ data, ask }) => {
    ref = data;
    await ask('Build two parts');
    assert.ok(workers <= 8, `${workers} workers`);
    assert.ok(data.plan.tasks.some((task) => task.unchecked), 'one of them is not proved');
    assert.doesNotMatch(textOf(data.messages), /All planned tasks completed and passed/);
  });
});

test('a new plan with another check for a finished step: the check runs, the work is not done twice', async () => {
  const before = halfDone('Build the whole chess game');
  Object.assign(before.plan.tasks[0], { acceptance: 'node --version', evidence: 'old proof' });
  for (const [check, expected] of [[OK, []], [exists('made.txt', 'x'), ['setup']]]) {
    const next = { goal: 'Chess', files: ['b.js'], verification: OK, steps: [{ id: 'setup', content: 'Set up project', dependsOn: [], files: ['made.txt'], acceptance: check }] };
    const worked = []; let ref;
    await session({ data: structuredClone(before), lead: (turn) => (turn === 1 ? save('p1', next) : say('Saved.')), worker: (messages) => {
      worked.push(planned(messages)); fs.writeFileSync(path.join(ref.projectDir, 'made.txt'), 'x'); return say('Done.');
    } }, async ({ data, ask }) => {
      ref = data;
      await ask('continue');
      const setup = data.plan.tasks.find((task) => task.id === 'setup');
      assert.deepEqual([worked, setup.status], [expected, 'completed']);
      assert.notEqual(setup.evidence, 'old proof');
    });
  }
});

test('a plan of eight steps in a row is carried out as written', async () => {
  const steps = Array.from({ length: 8 }, (_, i) => ({ id: `s${i}`, content: `Write part ${i}`, dependsOn: i ? [`s${i - 1}`] : [], files: [`${i}.js`], acceptance: OK }));
  const worked = [];
  await session({ lead: (turn) => (turn <= 3 ? save(`p${turn}`, { goal: 'Parts', files: ['0.js'], verification: OK, steps, rationale: `try ${turn}` }) : say('Finished.')),
    worker: (messages) => { worked.push(planned(messages)); return say('Done.'); } }, async ({ data, ask }) => {
    await ask('Write eight parts');
    assert.deepEqual(worked, steps.map((step) => step.id));
    assert.deepEqual(data.plan.tasks.slice(0, 8).map((task) => [task.id, task.files[0], task.acceptance, task.status]), steps.map((step) => [step.id, step.files[0], OK, 'completed']));
  });
});

test('an approved plan of plain sentences is carried out by the model itself, however short it is', async () => {
  const { planHash } = require('../src/main/agent-shared');
  for (const count of [3, 28]) {
    let workers = 0, turns = 0;
    const steps = Array.from({ length: count }, (_, i) => `Review detail ${i + 1}`);
    await session({ mode: 'yolo', data: { plan: { goal: 'Fixture', steps, structuredDag: false, tasks: steps.map((content, i) => ({ id: `step-${i + 1}`, content, status: 'pending', dependsOn: i ? [`step-${i}`] : [] })) } },
      lead: () => { turns++; return say('Done.'); }, worker: () => { workers++; return say('Done.'); } }, async ({ data, ask }) => {
      data.specApproved = true;
      data.specApprovedHash = planHash(data.plan);
      await ask('The plan is approved. Implement it now step by step, keep the todo list updated, and verify everything at the end.');
      assert.equal(workers, 0, `${count} steps`);
      assert.ok(turns >= 1);
      assert.ok(data.plan.tasks.every((task) => task.status !== 'blocked'));
    });
  }
});

test('a request in Banglish is found again in Bangla letters or English', () => {
  const { unseenAsks } = require('../src/main/plan-quality'), { finder } = require('../src/main/banglish');
  const page = '<h1>দোকানের হিসাব</h1> আজকের লাভ, মোট বিক্রি, মোট খরচ, টাকা যোগ করুন';
  for (const word of ['bikri', 'khoroch', 'labh', 'hisab', 'hishab', 'dokaner', 'taka', 'ajker']) assert.equal(finder(page)(word), true, word);
  for (const word of ['grahok', 'talika', 'chobi', 'mash', 'notun']) assert.equal(finder(page)(word), false, word);
  assert.equal(finder('const sales = [];')('bikri'), true);
  assert.equal(finder('function show() {}')('dekhao'), false, 'an order names nothing');
  assert.deepEqual(unseenAsks(['bikri likhbo', 'khoroch likhbo', 'browser bondho korleo thakbe', 'grahoker talika dekhao'], `${page} browser`), ['grahoker talika dekhao'], 'only what is really missing');
});

// The order of a whole game, as it came (2027-01-01): 19 numbered parts with about 200 points. DROPs kept the first 30
// (only the city), took "Fix broken interactions" for a fault report, and made "NPCs should: avoid vehicles" a rule of the game.
const PARTS = ['CITY', 'ASSETS', 'PLAYER', 'VEHICLE SYSTEM', 'POLICE SYSTEM'];
const LONG = ['MASTER PROMPT: CREATE A 3D OPEN-WORLD GAME', 'Create a complete, fully playable game.',
  ...PARTS.flatMap((name, i) => [`${i + 1}. ${name}`, 'Include:', '', ...Array.from({ length: 9 }, (_, k) => `* ${name.toLowerCase()} thing ${k + 1}.`), '']),
  '6. NPC SYSTEM', 'NPCs should:', '', '* Walk around the city.', '* Avoid vehicles.', '* React to the player.', '',
  '7. TECHNICAL REQUIREMENTS', '', '* Implement real mechanics.', '* Fix broken interactions.', '',
  'DO NOT:', '', '* Create only a static 3D scene.', '* Use images instead of actual 3D models.', '', 'FINAL INSTRUCTION:', 'Start creating the game.'].join('\n');

test('a very long request is kept whole: every point, what is forbidden as forbidden, and who a rule is about', () => {
  const { requestAsks, requestLimits, requestSections } = require('../src/main/plan-quality');
  for (const text of [LONG, LONG.replace(/\n/g, '\r\n')]) {
    const asks = requestAsks(text), limits = requestLimits(text);
    assert.ok(asks.includes('police system thing 9.'), `only ${asks.length} points were kept`);
    assert.ok(!asks.some((x) => /static 3D scene|images instead/.test(x)), 'what is forbidden is no wish');
    assert.ok(limits.includes('DO NOT: Create only a static 3D scene.') && limits.includes('DO NOT: Use images instead of actual 3D models.'), limits.join(' | '));
    assert.ok(!limits.includes('DO NOT:'), 'a heading alone forbids nothing');
    assert.ok(limits.includes('NPCs should: Avoid vehicles.') && !limits.includes('Avoid vehicles.'), limits.join(' | '));
    assert.deepEqual(requestSections(text), [...PARTS, 'NPC SYSTEM', 'TECHNICAL REQUIREMENTS']);
  }
  // A short list stays as it was.
  assert.deepEqual(requestLimits('Build a page:\n- dark mode\n- no login\n- never load a CDN'), ['no login', 'never load a CDN']);
  assert.deepEqual(requestSections('1. dark mode\n2. export to PDF\n3. search'), []);
});

test('an order to build something large is no fault report because one of its points says "fix"', () => {
  const { inferTaskCategory } = require('../src/main/providers');
  assert.equal(inferTaskCategory(LONG), 'feature');
  const { isUserBugReport } = require('../src/main/turn-guards');
  assert.equal(isUserBugReport(LONG), false, 'nothing exists yet that could be broken'); assert.equal(isUserBugReport('Build is broken'), true);
  for (const text of ['Create a new user fails. Fix it.', 'Bug: create account does nothing', 'Build the page and fix the menu.', 'Add a button. Fix the crash on start.']) assert.equal(inferTaskCategory(text), 'bugfix', text);
});

// The order of a real run: three.js was fetched, then the plan was saved with "vendor three.js" as its first step.
test('a step whose files were made in this turn and whose check passes needs no helper; an old file or a syntax check proves nothing', async (t) => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { drivePlanExecution } = require('../src/main/planner'), root = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-done-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'three.js'), 'WebGLRenderer');
  await new Promise((done) => setTimeout(done, 30)); // the time of a file on Windows runs up to some milliseconds ahead of Date.now()
  const looks = `node -e "if(!require('fs').readFileSync('three.js','utf8').includes('WebGLRenderer'))process.exit(1)"`;
  const helpers = async ({ acceptance = looks, at = Date.now() - 60_000, passes = true, files = ['three.js'] } = {}) => {
    let called = 0, checks = 0;
    const tasks = [{ id: 'vendor', content: 'Vendor three.js', status: 'pending', dependsOn: [], acceptance, files }];
    const session = { data: { projectDir: root, plan: { goal: 'g', tasks }, todos: [] }, settings: () => ({}), emit() {}, save() {}, writePlanMarkdown() {}, runWorker: async () => { called++; return { content: 'ok' }; }, runTaskAcceptance: async () => ({ passed: checks++ > 0 || passes, output: 'x' }) };
    assert.equal((await drivePlanExecution(session, { ctx: { turn: { at } }, opts: { model: 'm' }, run: {} })).status, 'completed');
    return called;
  };
  assert.equal(await helpers(), 0);
  assert.equal(await helpers({ at: Date.now() + 60_000 }), 1, 'the file is older than the turn');
  assert.equal(await helpers({ acceptance: 'node --check three.js' }), 1, 'only the syntax');
  assert.equal(await helpers({ passes: false }), 1, 'the check fails');
  assert.equal(await helpers({ files: ['three.js', 'loader.js'] }), 1, 'one file is missing');
});

// A helper wrote world.js in 15 steps, tested it until its limit, and a second helper was sent to do the same again.
test('a helper that runs out of steps is told in time, and the check of the step decides whether its work is done', async (t) => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), providers = require('../src/main/providers'), cli = require('../src/cli'), { AgentSession } = require('../src/main/agent');
  const { drivePlanExecution } = require('../src/main/planner'), root = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-steps-')), real = providers.callModel;
  const data = cli.initSessionData({ project: root, mode: 'yolo' }); data.plan = { goal: 'g', tasks: [{ id: 'world', content: 'Write the world', status: 'pending', dependsOn: [], acceptance: 'node --check world.js', files: ['world.js'] }] };
  const agent = new AgentSession(data, { send: () => {}, save: () => {}, getSettings: () => ({ autoVerify: false }), getApiKey: () => null, getGeminiKey: () => null, getModelStats: () => ({}) });
  t.after(async () => { providers.callModel = real; await agent.dispose(); fs.rmSync(root, { recursive: true, force: true }); });
  let calls = 0; const told = [];
  providers.callModel = async ({ messages }) => {
    calls++; for (const b of messages.at(-1).content) if (b.type === 'text' && /steps are left/.test(b.text)) told.push(b.text);
    const use = calls === 1 ? { name: 'write_file', input: { path: 'world.js', content: 'const a = 1;\n' } } : { name: 'list_dir', input: { path: '.', depth: calls } };
    return { content: [{ type: 'tool_use', id: `c${calls}`, ...use }], model: 'claude-haiku-5-5', stop_reason: 'tool_use', usage: {} };
  };
  const turn = { at: Date.now(), files: {} }, signal = new AbortController().signal, run = { editedFiles: new Set(), diagErrors: new Map(), cross: null, verify: null };
  let checks = 0; agent.runTaskAcceptance = async () => { checks++; return { passed: fs.existsSync(path.join(root, 'world.js')), output: 'ok' }; };
  const end = await drivePlanExecution(agent, { ctx: agent.makeCtx(turn, signal), opts: { model: 'claude-haiku-5-5' }, run });
  assert.equal(end.status, 'completed'); assert.equal(calls, 40, 'one helper, not two'); assert.equal(checks, 1);
  assert.equal(told.length, 2); assert.match(told[0], /20 steps are left.*stop now and answer with a short report/);
});

// Three helpers of a real run read everything, thought for 90 s and ended with no file; that counted as their report.
for (const [kind, cut] of /** @type {const} */ ([['only thinks', false], ['is cut off while it thinks', true], ['announces the file and writes none', false]])) {
  test(`a helper that ${kind} is asked for the file, with its own thoughts`, async (t) => {
    const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), providers = require('../src/main/providers'), cli = require('../src/cli'), { AgentSession } = require('../src/main/agent');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-think-')), real = providers.callModel;
    const agent = new AgentSession(cli.initSessionData({ project: root, mode: 'yolo' }), { send: () => {}, save: () => {}, getSettings: () => ({ autoVerify: false }), getApiKey: () => null, getGeminiKey: () => null, getModelStats: () => ({}) });
    t.after(async () => { providers.callModel = real; await agent.dispose(); fs.rmSync(root, { recursive: true, force: true }); });
    let calls = 0, asked = '';
    providers.callModel = async ({ messages, emit }) => {
      calls++; const say = (content, stop_reason = 'end_turn') => ({ content, model: 'claude-haiku-5-5', stop_reason, usage: {} });
      if (calls === 1) {
        if (kind.startsWith('announces')) return say([{ type: 'text', text: 'Now I will write ai.js.' }]);
        emit('thinking-delta', { text: 'The walkers turn at the crossing, 12 of them.' });
        if (cut) throw Object.assign(new Error('terminated'), { partialStream: true });
        return say([]);
      }
      if (calls === 2) { asked = JSON.stringify(messages.at(-1)); return say([{ type: 'tool_use', id: 'w', name: 'write_file', input: { path: 'ai.js', content: 'const a = 1;\n' } }], 'tool_use'); }
      return say([{ type: 'text', text: 'ai.js is written.' }]);
    };
    const run = { editedFiles: new Set(), diagErrors: new Map(), cross: null, verify: null }, ctx = agent.makeCtx({ at: Date.now(), files: {} }, new AbortController().signal);
    const input = { mode: 'edit', description: 'ai', prompt: 'Write ai.js', allowedFiles: ['ai.js'] };
    const result = await agent.runWorker({ id: 'w1', name: 'task', input }, { name: 'task', input, status: 'running', output: '' }, { model: 'claude-haiku-5-5' }, ctx, run);
    assert.equal(result.is_error, undefined, result.content); assert.ok(fs.existsSync(path.join(root, 'ai.js')), 'the file is there'); assert.equal(calls, 3);
    assert.match(asked, kind.startsWith('announces') ? /No file was changed, and this part needs one/ : /turn at the crossing, 12 of them.*take the next step now/);
  });
}

// A game plan of 7 levels was refused twice and then taken just as it was: 15 steps written out three times.
test('a plan whose only fault is its depth is taken at once; a helper hears when a check reads only the syntax', async () => {
  const steps = Array.from({ length: 8 }, (_, i) => ({ id: `s${i}`, content: `Write part ${i}`, dependsOn: i ? [`s${i - 1}`] : [], files: [`p${i}.js`], acceptance: i ? OK : 'node --check p0.js' }));
  let saves = 0, ref; const prompts = {};
  await session({ lead: () => (saves++ ? say('Finished.') : save('deep', { goal: 'Eight parts', files: steps.map((s) => s.files[0]), verification: OK, steps })), worker: (messages) => {
    const id = planned(messages); prompts[id] = JSON.stringify(messages.at(-1)); fs.writeFileSync(path.join(ref.projectDir, `p${id.slice(1)}.js`), 'const a = 1;'); return say('Done.');
  } }, async ({ data, ask }) => {
    ref = data; await ask('Build eight parts');
    assert.doesNotMatch(textOf(data.messages), /levels deep/);
    assert.equal(data.plan.tasks.filter((task) => /^s\d$/.test(task.id) && task.status === 'completed').length, 8);
    assert.match(prompts.s0, /reads only the syntax.*run the code once yourself/); assert.doesNotMatch(prompts.s1, /reads only the syntax/);
  });
});

// Two helpers were sent to write main.js. Each read and repaired other files for 40 steps; the game had no start.
test('a helper that works on everything but the new file of its step is told that the file is missing', async (t) => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), providers = require('../src/main/providers'), cli = require('../src/cli'), { AgentSession } = require('../src/main/agent');
  const { drivePlanExecution } = require('../src/main/planner'), root = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-start-')), real = providers.callModel;
  const data = cli.initSessionData({ project: root, mode: 'yolo' }); data.plan = { goal: 'g', tasks: [{ id: 'main', content: 'Write the start', status: 'pending', dependsOn: [], acceptance: 'node --check main.js', files: ['main.js', 'old.js'] }] };
  fs.writeFileSync(path.join(root, 'old.js'), 'let a = 0;\n');
  const agent = new AgentSession(data, { send: () => {}, save: () => {}, getSettings: () => ({ autoVerify: false }), getApiKey: () => null, getGeminiKey: () => null, getModelStats: () => ({}) });
  t.after(async () => { providers.callModel = real; await agent.dispose(); fs.rmSync(root, { recursive: true, force: true }); });
  let calls = 0, told = '';
  providers.callModel = async ({ messages }) => {
    calls++; const use = (name, input) => ({ content: [{ type: 'tool_use', id: `c${calls}`, name, input }], model: 'claude-haiku-5-5', stop_reason: 'tool_use', usage: {} });
    if (fs.existsSync(path.join(root, 'main.js'))) return { content: [{ type: 'text', text: 'Written.' }], model: 'claude-haiku-5-5', stop_reason: 'end_turn', usage: {} };
    told = messages.at(-1).content.filter((b) => b.type === 'text' && /does not exist yet/.test(b.text)).map((b) => b.text).join('');
    return told ? use('write_file', { path: 'main.js', content: 'const a = 1;\n' }) : use('write_file', { path: 'old.js', content: `let a = ${calls};\n` });
  };
  const run = { editedFiles: new Set(), diagErrors: new Map(), cross: null, verify: null };
  agent.runTaskAcceptance = async () => ({ passed: fs.existsSync(path.join(root, 'main.js')), output: 'x' });
  const end = await drivePlanExecution(agent, { ctx: agent.makeCtx({ at: Date.now(), files: {} }, new AbortController().signal), opts: { model: 'claude-haiku-5-5' }, run });
  assert.equal(end.status, 'completed'); assert.ok(calls < 20, `${calls} steps`);
  assert.equal(fs.existsSync(path.join(root, 'main.js')), true);
});

// Four helpers repaired the assertions of a test the model had written itself for 15 minutes, while the steps that play the game waited behind it.
test('a failed step that only repairs a test is to stand last; a failed step of the work itself is not', async (t) => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { drivePlanExecution } = require('../src/main/planner'), root = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-last-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fail = async (files, rest = [{ id: 'play', content: 'Play the game', status: 'pending', dependsOn: ['fix'], acceptance: OK, files: ['js/main.js'] }]) => {
    const tasks = [{ id: 'fix', content: 'Repair it', status: 'pending', dependsOn: [], acceptance: 'node x.js', files }, ...rest];
    const session = { data: { projectDir: root, plan: { goal: 'g', tasks }, todos: [] }, settings: () => ({}), emit() {}, save() {}, writePlanMarkdown() {}, runWorker: async () => ({ content: 'ok' }), runTaskAcceptance: async () => ({ passed: false, output: 'x' }) };
    return (await drivePlanExecution(session, { ctx: { turn: { at: Date.now() } }, opts: { model: 'm' }, run: {} })).message;
  };
  assert.match(await fail(['tests/player_headless.mjs']), /only repairs a test.*play.*first/s);
  assert.doesNotMatch(await fail(['js/player.js', 'tests/player.test.js']), /only repairs a test/);
  assert.doesNotMatch(await fail(['tests/player.test.js'], []), /only repairs a test/, 'nothing else is waiting');
});

// Three steps "play the game in the browser" had a check that only printed a line, and counted as proved.
test('a step whose check can only print something is finished, but not proved', async (t) => {
  const os = require('node:os'), fs = require('node:fs'), path = require('node:path'), cli = require('../src/cli'), { AgentSession } = require('../src/main/agent'), root = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-print-'));
  const agent = new AgentSession(cli.initSessionData({ project: root, mode: 'yolo' }), { send: () => {}, save: () => {}, getSettings: () => ({ autoVerify: false }), getApiKey: () => null, getGeminiKey: () => null, getModelStats: () => ({}) });
  t.after(async () => { await agent.dispose(); fs.rmSync(root, { recursive: true, force: true }); });
  const ctx = agent.makeCtx({ at: Date.now(), files: {} }, new AbortController().signal), run = { editedFiles: new Set(), diagErrors: new Map(), cross: null, verify: null };
  for (const [acceptance, unchecked] of [[`node -e "console.log('BROWSER-STEP: play it')"`, true], [`node -e "require('assert')(1)"`, undefined]]) {
    const task = /** @type {any} */ ({ id: 'play', content: 'Play it', acceptance, files: [] });
    assert.equal((await agent.runTaskAcceptance(task, ctx, run, { model: 'claude-haiku-5-5' })).passed, true, task.evidence); assert.equal(task.unchecked, unchecked);
  }
});
