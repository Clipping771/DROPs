// @ts-check
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { git } = require('../../src/bit/rollback');
const { loadProposals, saveProposal } = require('../../src/bit/planner');
const { listIncidents, saveIncident } = require('../../src/bit/incident-maintenance');

const EVIDENCE = "TypeError: Cannot read properties of undefined (reading 'name')\n    at greet (app.cjs:1:40)";

/** A project in which Bit saw one error, and the commands of the app without its window. */
function setup(t, { commit = true, dirty = false, testCommand = 'node check.cjs', fix = 'good', answer = 'Guards a missing user\n\nRESULT: Guests are greeted again.' } = {}) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'bit-app-repair-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, '../../bit.config.json'), 'utf8'));
  cfg.host.testCommand = testCommand;
  delete cfg.maintenance;
  const write = (/** @type {string} */ name, /** @type {string} */ text) => { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), text); };
  write('.gitignore', '.bit/\n');
  write('.gitattributes', '* text eol=lf\n');
  write('bit.config.json', JSON.stringify(cfg));
  write('src/bit/index.js', '');
  write('app.cjs', 'module.exports = (user) => user.name;\n');
  write('check.cjs', "require('node:assert/strict').equal(require('./app.cjs')(undefined), undefined);\n");
  if (commit) {
    git(root, ['init']); git(root, ['add', '.']);
    git(root, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-m', 'Fixture']);
  }
  if (dirty) write('app.cjs', '// not committed yet\r\nmodule.exports = (user) => user.name;\n');
  const id = 'c'.repeat(64), seen = new Date(Date.now() - 60_000).toISOString();
  const finding = { id: 'f1', fingerprint: `sha256:${id}`, kind: 'null-guard', severity: 'medium', confidence: 0.8, summary: 'Cannot read properties of undefined', evidence: [EVIDENCE], detectedAt: seen };
  saveIncident(root, { id, status: 'awaiting-approval', attempts: 0, occurrences: 1, firstSeenAt: seen, lastSeenAt: seen, finding });

  /** @type {Map<string, Function>} */
  const handlers = new Map();
  /** @type {any[]} */
  const prompts = [];
  /** @type {any} */
  const kit = {};
  /** @type {(event: any) => void} */
  let finish = () => {};
  class FixtureAgent {
    constructor(/** @type {any} */ data) { this.data = data; }
    async send(/** @type {string} */ prompt) {
      prompts.push(prompt);
      kit.look?.(this.data.projectDir);
      if (fix === 'throws') throw new Error('The model did not answer.');
      if (fix !== 'none') fs.writeFileSync(path.join(this.data.projectDir, 'app.cjs'), fix === 'good' ? fs.readFileSync(path.join(this.data.projectDir, 'app.cjs'), 'utf8').replace('user.name', 'user?.name') : 'module.exports = () => 1;\n');
      Object.assign(this.data.usage, { requestsStarted: 1, requests: 1, input: 500, output: 500, cost: 0.01 });
      this.data.turns.push({ text: prompt }); // as in a real session: the request, not the answer
      this.data.messages = [{ role: 'user', content: [{ type: 'text', text: prompt }] }, { role: 'assistant', content: [{ type: 'text', text: answer }] }];
    }
    async dispose() {}
  }
  require('../../src/main/ipc-bit').createBitController({
    handle: (/** @type {string} */ name, /** @type {Function} */ fn) => handlers.set(name, fn), projectRoot: () => root, getCurrentProject: () => root,
    getWin: () => ({ isDestroyed: () => false, webContents: { send: (/** @type {string} */ _topic, /** @type {any} */ event) => {
      if (event.kind === 'fix-failed' || (event.kind === 'state' && event.state === 'WAITING_APPROVAL')) finish(event);
    } } }),
    store: { newSession: (/** @type {string} */ projectDir) => ({ projectDir, usage: {}, turns: [] }) },
    agents: new Map(), AgentSession: FixtureAgent, deps: { getSettings: () => ({}) },
    resolveUtilityModel: async () => 'fixture-model', notify: () => {},
  });
  const call = (/** @type {string} */ name, /** @type {any[]} */ ...args) => /** @type {Function} */ (handlers.get(name))(root, ...args);
  /** Says yes and waits until Bit is done. */
  const repair = async (target = id) => {
    const done = new Promise((resolve) => { finish = resolve; });
    const answer = await call('bit:repair', target);
    if (!answer.ok) return { answer, event: null };
    const event = /** @type {any} */ (await done);
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    return { answer, event };
  };
  const proposalsDir = path.join(root, '.bit', 'proposals');
  return Object.assign(kit, { root, id, finding, prompts, call, repair, proposalsDir, app: () => fs.readFileSync(path.join(root, 'app.cjs'), 'utf8') });
}
const BEFORE = 'module.exports = (user) => user.name;\n';

test('a problem Bit saw is repaired from the app: one yes writes and tests a fix in a copy, a second puts it in', { timeout: 30_000 }, async (t) => {
  const s = setup(t);
  assert.deepEqual((await s.call('bit:details')).repairNeeds, []);
  const { answer, event } = await s.repair();
  assert.equal(answer.status, 'fixing', JSON.stringify(answer));
  assert.equal(event.kind, 'state', JSON.stringify(event));
  assert.match(s.prompts[0], /app\.cjs:1:40/, 'the model gets the evidence');
  assert.equal(s.app(), BEFORE, 'nothing in the project changes before the second yes');

  const waiting = await s.call('bit:details');
  assert.equal(waiting.incidents.length, 0, 'the problem is not shown twice');
  assert.equal(waiting.proposals[0].usable, true);
  assert.match(waiting.proposals[0].diffSummary, /^Guards a missing user/);
  assert.equal(waiting.proposals[0].result, 'Guests are greeted again.');
  assert.equal(waiting.proposals[0].untested, false);
  assert.match(waiting.proposals[0].patch, /user\?\.name/);

  assert.equal((await s.call('bit:decide', { proposalId: answer.proposalId, decision: 'approve' })).status, 'applied');
  assert.match(s.app(), /user\?\.name/);
  assert.equal((await s.call('bit:details')).incidents.length, 0, 'a fixed problem is gone');

  const [incident] = listIncidents(s.root);
  saveIncident(s.root, { ...incident, occurrences: 2, lastSeenAt: new Date(Date.now() + 1000).toISOString() });
  assert.equal((await s.call('bit:details')).incidents.length, 1, 'it comes back when it happens again');
});

test('a repair that did not work leaves the project alone, says why and can be tried again', { timeout: 60_000 }, async (t) => {
  for (const [fix, reason] of [['wrong', /did not pass the tests/], ['none', /changed nothing/]]) {
    const s = setup(t, { fix: String(fix) });
    const { event } = await s.repair();
    assert.equal(event.kind, 'fix-failed');
    const { incidents } = await s.call('bit:details');
    assert.equal(incidents.length, 1);
    assert.match(incidents[0].failedRepair, /** @type {RegExp} */ (reason));
    assert.equal(s.app(), BEFORE);
    assert.equal((await s.repair()).answer.ok, true, 'a second try is allowed');
  }
  const s = setup(t, { fix: 'throws' });
  await s.repair();
  const [proposal] = loadProposals(s.proposalsDir);
  assert.equal(proposal.status, 'pending');
  assert.match(/** @type {any} */ (proposal).pendingReason, /did not answer/);
});

test('a rejected problem stays away until it happens again', async (t) => {
  const s = setup(t);
  const { answer } = await s.repair();
  assert.equal((await s.call('bit:decide', { proposalId: answer.proposalId, decision: 'reject' })).ok, true);
  assert.equal((await s.call('bit:details')).incidents.length, 0);
  assert.equal(s.app(), BEFORE);
});

test('Bit repairs a project without Git, and one with changes that are not committed, in its own copy', { timeout: 60_000 }, async (t) => {
  for (const options of [{ commit: false }, { dirty: true }]) {
    const s = setup(t, options), before = s.app();
    fs.mkdirSync(path.join(s.root, 'node_modules', 'dep'), { recursive: true });
    fs.writeFileSync(path.join(s.root, 'node_modules', 'dep', 'index.js'), '');
    fs.writeFileSync(path.join(s.root, '.env'), 'SECRET=1\n');
    if (options.dirty) fs.appendFileSync(path.join(s.root, '.gitignore'), '.env\nnode_modules/\n');
    /** @type {string[]} */
    const copied = [];
    s.look = (/** @type {string} */ dir) => copied.push(...fs.readdirSync(dir));
    assert.deepEqual((await s.call('bit:details')).repairNeeds, []);
    const { answer, event } = await s.repair();
    assert.equal(event?.kind, 'state', JSON.stringify({ answer, event }));
    assert.ok(copied.includes('app.cjs'));
    assert.ok(!copied.includes('.env'), 'secrets stay out of the copy');
    assert.equal(s.app(), before);
    const [proposal] = (await s.call('bit:details')).proposals;
    assert.deepEqual(proposal.filesChanged, ['app.cjs']);
    assert.deepEqual(fs.readdirSync(path.join(s.root, '.bit', 'worktrees')), [], 'the copy is gone');

    fs.writeFileSync(path.join(s.root, 'app.cjs'), 'changed by the person\n');
    const refused = await s.call('bit:decide', { proposalId: answer.proposalId, decision: 'approve' });
    assert.equal(refused.ok, false, 'a file the person changed meanwhile is not written over');
    assert.equal(s.app(), 'changed by the person\n');
    fs.writeFileSync(path.join(s.root, 'app.cjs'), before);
    assert.equal((await s.call('bit:decide', { proposalId: answer.proposalId, decision: 'approve' })).status, 'applied');
    assert.equal(s.app(), before.replace('user.name', 'user?.name'), 'every other byte stays');
    assert.equal(fs.existsSync(path.join(s.root, '.git')), Boolean(options.dirty), 'Bit makes no Git in the project');
  }
});

test('without tests the fix is shown as not tested; a test that fails is never taken for none', { timeout: 60_000 }, async (t) => {
  const s = setup(t, { commit: false, testCommand: 'TODO-CONFIRM', answer: 'Done.' });
  assert.equal((await s.repair()).event?.kind, 'state');
  const [proposal] = (await s.call('bit:details')).proposals;
  assert.equal(proposal.untested, true);
  assert.equal(proposal.result, '');
  assert.equal(proposal.verificationLevel, 'UNVERIFIED');
  const failing = setup(t, { commit: false, fix: 'wrong' });
  assert.equal((await failing.repair()).event?.kind, 'fix-failed');
});

test('a problem that was ignored stays away until it happens again, and a sleeping Bit repairs nothing', async (t) => {
  const s = setup(t);
  assert.equal((await s.call('bit:ignore', s.id)).ok, true);
  assert.equal((await s.call('bit:details')).incidents.length, 0);
  const [incident] = listIncidents(s.root);
  saveIncident(s.root, { ...incident, lastSeenAt: new Date(Date.now() + 1000).toISOString() });
  assert.equal((await s.call('bit:details')).incidents.length, 1);
  assert.equal((await s.call('bit:ignore', 'd'.repeat(64))).ok, false);
  fs.writeFileSync(path.join(s.root, '.bit', 'KILL'), '');
  assert.equal((await s.repair()).answer.ok, false);
  assert.equal(s.prompts.length, 0);
});

test('a ready-made repair that does not fit goes back to pending with its reason, and Bit can write one instead', { timeout: 30_000 }, async (t) => {
  const s = setup(t);
  const finding = { ...s.finding, evidence: ["TypeError: Cannot read properties of undefined (reading 'name')"] }; // no file and line
  saveProposal(s.proposalsDir, /** @type {any} */ ({ proposalId: 'bit-ready-made', findingFingerprint: finding.fingerprint, finding, source: 'template', templateId: 'fix-null-guard', action: 'apply-template-fix', policyClass: 'REVIEW', filesChanged: [], diffSummary: finding.summary, tests: { ran: false, passed: 0, failed: 0 }, status: 'pending', actor: null, createdAt: new Date().toISOString() }));
  const first = await s.call('bit:decide', { proposalId: 'bit-ready-made', decision: 'approve' });
  assert.equal(first.ok, false);
  assert.match(first.error, /ready-made repair does not fit/);
  const [proposal] = loadProposals(s.proposalsDir);
  assert.equal(proposal.status, 'pending', 'it is not stuck on "approved"');
  assert.equal(proposal.source, 'report-only');
  assert.equal(s.app(), BEFORE);
  const { event } = await s.repair('bit-ready-made');
  assert.equal(event.kind, 'state', JSON.stringify(event));
});

test('an error in the log keeps its stack trace, with the files as the project names them', (t) => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'bit-app-repair-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { collectObservations } = require('../../src/bit/watcher');
  fs.writeFileSync(path.join(root, 'run.log'), [
    'started', "TypeError: Cannot read properties of undefined (reading 'name')", `    at greet (${path.join(root, 'src', 'app.js')}:1:39)`, '    at node:internal/main:5:1',
    'ERROR HTTP 500 at /health', 'ERROR HTTP 500 at /cart', '',
  ].join('\n'));
  const seen = collectObservations({ rootDir: root, logFiles: ['run.log'] });
  assert.equal(seen.length, 3);
  assert.deepEqual(seen.map((o) => o.rawLineCount), [3, 1, 1]);
  assert.match(seen[0].text.replace(/\\/g, '/'), /\(src\/app\.js:1:39\)/);
  assert.ok(!seen[0].text.includes(root));
  assert.deepEqual(collectObservations({ rootDir: root, logFiles: ['run.log'] }), []);
});
