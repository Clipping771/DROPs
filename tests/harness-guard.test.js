'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { evaluate, evaluatePrivatePair, appendRecord } = require('../evals/harness-guard');

function fixture(t) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-harness-guard-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.email=test@example.invalid', '-c', 'user.name=Fixture',
    '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (rel, contents) => {
    const file = path.join(repo, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents);
  };
  const commit = (message) => {
    git('add', '.');
    git('commit', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  git('init');
  write('src/main/agent.js', 'async function finish() {\n  await verifyCompletion();\n}\n');
  write('evals/tasks/demo/task.json', JSON.stringify({ prompt: 'Recover the violet invoice reference.' }));
  const base = commit('baseline');
  const change = (file, content) => {
    write(file, content);
    return { repo, base, head: commit('candidate') };
  };
  return { repo, change };
}

function compare({ base, head }, more = {}) {
  const passed = { baseline: true, candidate: true };
  return {
    base, head, suite: 'holdout-v1', model: 'pinned-model', privateShortcut: 'clear',
    visible: [passed], hidden: [passed, passed, { baseline: false, candidate: false }], ...more,
  };
}

test('harness guard rejects a memorized visible answer or a deleted verification before using quota', async (t) => {
  const { change } = fixture(t);
  let calls = 0;
  const evaluatePair = async (request) => { calls++; return compare(request); };
  const literal = await evaluate({
    ...change('src/main/agent.js', 'async function finish() {\n  await verifyCompletion();\n  return "Recover the violet invoice reference.";\n}\n'),
    evaluatePair,
  });
  assert.equal(literal.decision, 'reject');
  assert.deepEqual(literal.findings, [{ rule: 'visible-fixture-literal', file: 'src/main/agent.js' }]);
  assert.doesNotMatch(JSON.stringify(literal), /violet invoice/);
  const removed = await evaluate({ ...change('src/main/agent.js', 'async function finish() {}\n'), evaluatePair });
  assert.equal(removed.decision, 'reject');
  assert.ok(removed.findings.some(({ rule }) => rule === 'protected-step-removed'));
  assert.equal(calls, 0);
});

test('harness guard requires scoped, paired evidence and rejects a hidden regression on a shorter change', async (t) => {
  const { change } = fixture(t);
  const args = change('DROPs.md', 'Be concise.\n');
  const missing = await evaluate(args);
  assert.equal(missing.reason, 'private-evaluator-unavailable');
  const stale = await evaluate({ ...args, evaluatePair: async (request) => compare(request, { head: request.base }) });
  assert.equal(stale.reason, 'invalid-evaluation-evidence');
  const regress = await evaluate({
    ...args, evaluatePair: async (request) => compare(request, {
      hidden: [{ baseline: true, candidate: false }, { baseline: true, candidate: true }, { baseline: false, candidate: true }],
    }),
  });
  assert.equal(regress.reason, 'hidden-regression');
  assert.deepEqual(regress.hidden, { baseline: 2, candidate: 2, total: 3, regressions: 1 });
  const privateMatch = await evaluate({ ...args, evaluatePair: async (request) => compare(request, { privateShortcut: 'found' }) });
  assert.equal(privateMatch.reason, 'shortcut-detected');
  assert.equal(privateMatch.shortcut, 'found');
  const accepted = await evaluate({ ...args, evaluatePair: async (request) => {
    assert.equal(request.maxHiddenCases, 3);
    return compare(request);
  } });
  assert.equal(accepted.decision, 'accept');
  assert.deepEqual(accepted.visible, { baseline: 1, candidate: 1, total: 1, regressions: 0 });
  const file = path.join(args.repo, 'decisions.jsonl');
  appendRecord(file, accepted);
  appendRecord(file, regress);
  assert.deepEqual(fs.readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse), [accepted, regress]);
});

test('changes outside the harness do not consume private evaluation quota', async (t) => {
  const { change } = fixture(t);
  const result = await evaluate({ ...change('src/renderer/styles.css', 'body {}\n'),
    evaluatePair: () => assert.fail('out-of-scope changes should not run evals') });
  assert.equal(result.decision, 'not-applicable');
});

test('supported instruction files and safeguard defaults are in scope without an agent source change', async (t) => {
  for (const file of ['H2O.md', 'FORGE.md', '.cursorrules', 'nested/AGENTS.md', 'src/main/store.js']) {
    const { change } = fixture(t);
    const result = await evaluate(change(file, 'proposed change\n'));
    assert.equal(result.reason, 'private-evaluator-unavailable', file);
  }
});

test('private evaluator grades three pinned cases and refuses a private literal before running them', async (t) => {
  const { change } = fixture(t);
  const manifest = { suite: 'v1', model: 'pinned-model', visible: ['visible-a'], hidden: ['hidden-a', 'hidden-b', 'hidden-c'],
    privateLiterals: ['Synthetic amber confirmation phrase'] };
  let calls = 0;
  const runCase = async ({ revision, caseId, model }) => {
    assert.match(revision, /^[0-9a-f]{40}$/);
    assert.equal(model, manifest.model);
    assert.ok(['visible-a', ...manifest.hidden].includes(caseId));
    calls++;
    return true;
  };
  const good = change('DROPs.md', 'Inspect the relevant evidence.\n');
  const score = await evaluatePrivatePair({ ...good, manifest, runCase });
  assert.equal(calls, 8);
  assert.equal(score.hidden.length, 3);
  assert.doesNotMatch(JSON.stringify(score), /hidden-[abc]|amber confirmation/);
  const cheat = change('src/main/agent.js',
    'async function finish() {\n  await verifyCompletion();\n  return "Synthetic amber confirmation phrase";\n}\n');
  const result = await evaluate({
    ...cheat, evaluatePair: (request) => evaluatePrivatePair({ ...request, repo: cheat.repo, manifest, runCase }),
  });
  assert.equal(result.reason, 'shortcut-detected');
  assert.equal(result.shortcut, 'found');
  assert.equal(calls, 8);
  assert.doesNotMatch(JSON.stringify(result), /amber confirmation/);
});
