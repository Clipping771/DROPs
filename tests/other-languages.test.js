// Test summaries of programs outside the JavaScript world, and secrets that carry no usual name.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { testCounts, verdict } = require('../src/main/check-verdict');
const { redact } = require('../src/main/shell');

const OUTPUT = {
  'cargo test': ['test a ... FAILED\n\ntest result: FAILED. 5 passed; 1 failed; 0 ignored; 0 measured\n', { pass: 5, fail: 1 }],
  'go test ./...': ['--- FAIL: TestAdd (0.00s)\n    add_test.go:9: got 3\nFAIL\nFAIL\texample.com/x\t0.2s\nFAIL\n', { pass: 0, fail: 1 }],
  'python -m unittest': ['F..\nRan 3 tests in 0.001s\n\nFAILED (failures=1)\n', { pass: 2, fail: 1 }],
  'pytest -q': ['1 failed, 2 passed in 0.12s\n', { pass: 2, fail: 1 }],
  'dotnet test': ['Failed!  - Failed:     1, Passed:     3, Skipped:     0, Total:     4, Duration: 20 ms - x.dll (net8.0)\n', { pass: 3, fail: 1 }],
  'bun test': [' 5 pass\n 1 fail\n 6 expect() calls\n', { pass: 5, fail: 1 }],
  'deno test': ['\nFAILED | 5 passed | 1 failed (12ms)\n', { pass: 5, fail: 1 }],
  rspec: ['5 examples, 2 failures\n', { pass: 3, fail: 2 }],
  phpunit: ['FAILURES!\nTests: 5, Assertions: 9, Failures: 1.\n', { pass: 4, fail: 1 }],
  'mvn test': ['[ERROR] Tests run: 4, Failures: 1, Errors: 0, Skipped: 0\n', { pass: 3, fail: 1 }],
};

test('a failing test run is a failure in every language, also when the line ends well', () => {
  for (const [command, [output, counts]] of Object.entries(OUTPUT)) {
    assert.deepEqual(testCounts(output), counts, command);
    const seen = verdict({ command: `${command}; echo done`, output, isError: false, isCheck: () => false });
    assert.equal(seen.passed, false, command);
    assert.equal(seen.hiddenFail, true, command);
  }
});

test('a good run counts, and ordinary text is no summary', () => {
  assert.deepEqual(testCounts('Ran 3 tests in 0.001s\n\nOK (skipped=1)'), { pass: 2, fail: 0 });
  assert.deepEqual(testCounts('5 passed, 2 warnings in 1.02s'), { pass: 5, fail: 0 });
  assert.deepEqual(testCounts('test result: ok. 5 passed; 0 failed; 0 ignored\ntest result: ok. 2 passed; 0 failed; 0 ignored'), { pass: 7, fail: 0 });
  assert.deepEqual(testCounts('ok  \texample.com/x\t0.2s'), { pass: 1, fail: 0 });
  for (const text of ['compiled ok in 3s', 'He passed 5 tests in 3 days', 'ok', 'FAILED to open the file']) assert.equal(testCounts(text), null, text);
});

test('keys and passwords without a usual name are hidden', () => {
  // Built from parts: no key stands in this file.
  const cai = `cai_${'a1B2'.repeat(5)}`, bot = `123456789:AA${'b1C'.repeat(11)}`;
  assert.equal(redact(`use ${cai} now`).text, 'use [REDACTED cai-key] now');
  assert.equal(redact(`bot ${bot}`).text, 'bot [REDACTED telegram-token]');
  assert.equal(redact('curl -s -u admin:hunter22x http://localhost/x').text, 'curl -s -u admin:[REDACTED password] http://localhost/x');
  for (const text of ['curl -u "$USER:$PASS" http://localhost', 'docker run -u 1000:1000 image', 'the caiman_file is here', '12:30']) assert.equal(redact(text).count, 0, text);
});

test('deleting many files or a whole table at once is flagged; looking and deleting one row are not', () => {
  const { assessCommand } = require('../src/main/shell'); // judges the text only, nothing runs
  for (const cmd of ['find . -name "*.js" -exec rm {} \\;', 'Get-ChildItem -Recurse | Remove-Item -Force', 'ls | xargs rm', 'sqlite3 a.db "delete from users"', 'npx prisma migrate reset --force',
    'php artisan migrate:fresh', 'rails db:drop', 'python manage.py flush --no-input']) assert.equal(assessCommand(cmd).dangerous, true, cmd);
  for (const cmd of ['find . -name "*.js" -exec grep -l foo {} \\;', 'Get-ChildItem -Recurse | Select-Object Name', 'ls | xargs wc -l', 'sqlite3 a.db "delete from users where id = 3"', 'npx prisma migrate dev',
    'php artisan migrate', 'rails db:migrate', 'python manage.py migrate']) assert.equal(assessCommand(cmd).dangerous, false, cmd);
});
