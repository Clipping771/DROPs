const { test } = require('node:test');
const assert = require('node:assert/strict');
const { answerFindings } = require('../src/main/agent-completion');

test('truth guard: catches false pass claim when lastVerify is fail (even without edits)', () => {
  const notices = [];
  const findings = [];
  const session = { emit: (_ev, p) => notices.push(p), autoLesson: () => {} };
  const t = { text: 'Run tests', run: { edited: false, lastVerify: 'fail' } };

  answerFindings(session, t, 'All tests passed cleanly!', findings);
  assert.equal(findings.length, 1);
  assert.match(findings[0], /DROPs truth guard/);
  assert.equal(notices.length, 1);

  // Honest failure report is NOT nudged
  const honestFindings = [];
  answerFindings(session, { text: 'Run tests', run: { edited: false, lastVerify: 'fail' } }, 'Tests failed: 1 of 2 failed on calc.test.js.', honestFindings);
  assert.equal(honestFindings.length, 0);

  // After an edit the failed check has its own message; two for one fault only confuse.
  const edited = [];
  answerFindings({ emit() {}, autoLesson() {} }, { text: 'Fix it', run: { edited: true, lastVerify: 'fail' } }, 'All tests passed cleanly!', edited);
  assert.equal(edited.filter((x) => /truth guard/.test(x)).length, 0);
});
