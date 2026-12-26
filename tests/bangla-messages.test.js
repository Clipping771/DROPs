// What DROPs understands from people who write Bangla or Banglish: a broken thing, a question, a limit, "go on".
const { test } = require('node:test');
const assert = require('node:assert/strict');
const guards = require('../src/main/turn-guards');
const { inferTaskCategory } = require('../src/main/providers');
const { requestLimits } = require('../src/main/plan-quality');

test('a broken thing is told in many ways', () => {
  for (const said of ['page khule na', 'login korle error dekhay', 'ekhono thik hoy nai', 'abar bhenge geche', 'ei part ta dekhte pacchi na', 'app atke jay', 'button e click korle kichu hoy na', 'copy hoy nah', 'phone e vanga dekhay', 'shob button e kaj koro na',
    'notification ashche na', 'chat response copy kora jay na', 'login kaj kore na, error o ashe na', 'ছবি আসছে না', 'বাটন কাজ করছে না', 'অ্যাপ ক্র্যাশ করে', 'এখনো ঠিক হয়নি']) {
    assert.equal(guards.isUserBugReport(said), true, said);
    assert.equal(inferTaskCategory(said), 'bugfix', said);
  }
});

test('a wish, praise or a rule for failures is no report of a bug', () => {
  for (const said of ['login fail hole error dekhabe', 'jodi crash kore tahole log koro', 'jeno page atke na jay', 'ekta contact page banao', 'valo lage nai', 'login page ta ekhono kora hoy nai', 'sob thik ache',
    'ei button ta lagbe na', 'error ashe na ekhon', 'ekhon ar atke jay na', 'crash kore na', 'kono bug nai', 'works now, no crash', 'এখন আর এরর আসে না', 'update kore dao', 'যদি এরর আসে তাহলে দেখাও', 'kaj ta valo hoyeche']) assert.equal(guards.isUserBugReport(said), false, said);
});

test('a question word in the middle makes a question, a request with "?" stays a request', () => {
  for (const said of ['eta kivabe kaj kore?', 'ei file ta kon folder e?']) assert.equal(inferTaskCategory(said), 'question', said);
  for (const said of ['ei page ta ki sundor korte parba?', 'ekta login page banao, parba?']) assert.notEqual(inferTaskCategory(said), 'question', said);
});

test('"tarpor" and "thamo na, choluk" go on; "only this, nothing else" is a limit', () => {
  for (const said of ['tarpor', 'er por ki', 'thamo na, choluk']) assert.equal(guards.isContinuationPrompt(said), true, said);
  assert.equal(guards.isContinuationPrompt('tarpor ekta footer add koro'), false);
  assert.equal(requestLimits('shudhu header bodlao, onno kichu na').length, 1);
  assert.equal(requestLimits('rong bodlao, layout thik rakhba').length, 1);
  assert.equal(requestLimits('header thik koro').length, 0);
  assert.equal(requestLimits('shob button e kaj koro na').length, 0); // a complaint, not a rule
  assert.equal(requestLimits('database e kichu koro na').length, 1);
});
