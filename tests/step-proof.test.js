// A tick against what ran: which commands count as the check of a step.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { noteCommand, stepProof, judgeTicks, unprovenSteps } = require('../src/main/step-proof');

const ran = (...list) => { const run = {}; for (const [command, ok] of list) noteCommand(run, command, ok); return run; };
const step = (acceptance, more = {}) => ({ content: 'Add the list', status: 'completed', acceptance, ...more });

test('the check of a step counts when it, a line with it, or a wider one of its kind passed last', () => {
  assert.equal(stepProof(step('node a.js'), ran()), 'never');
  assert.equal(stepProof(step('node a.js'), ran(['node b.js', true])), 'never');
  assert.equal(stepProof(step('Run `node a.js`'), ran(['node  a.js', true])), 'passed');
  assert.equal(stepProof(step('node a.js'), ran(['npm ci && node a.js', true])), 'passed');
  assert.equal(stepProof(step('node a.js'), ran(['node a.js', false])), 'failed');
  assert.equal(stepProof(step('node --test a.test.js'), ran(['npm test', true])), 'passed');
  assert.equal(stepProof(step('npm run build'), ran(['npm test', true])), 'never');
  assert.equal(stepProof(step('The list is shown'), ran()), 'none');
  assert.equal(stepProof(step('npm test'), {}, [{ display: 'npm test', failure: null, checkedAt: 5 }]), 'passed');
});

test('a check cannot be lost by leaving it out of the next list, and the model cannot clear the mark itself', () => {
  const before = [{ content: 'Add the list', status: 'in_progress', acceptance: 'node a.js' }];
  const [ticked] = judgeTicks(before, [{ content: 'Add the list', status: 'completed', unchecked: false }], ran(), []);
  assert.deepEqual([ticked.acceptance, ticked.unchecked], ['node a.js', true]);
  assert.equal(unprovenSteps([ticked], ran(), []).length, 1);
  const [proved] = judgeTicks([ticked], [{ content: 'Add the list', status: 'completed' }], ran(['node a.js', true]), []);
  assert.equal(proved.unchecked, undefined);
  assert.equal(judgeTicks([proved], [proved], ran(), [])[0].unchecked, undefined, 'proved in an earlier run');
  const plain = { content: 'Write', status: 'completed' };
  assert.deepEqual(judgeTicks([], [plain], ran(), []), [plain]);
});
