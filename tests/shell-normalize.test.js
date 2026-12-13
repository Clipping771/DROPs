'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const { normalizePowerShell51Chaining } = require('../src/main/shell');
const { recordVerification } = require('../src/main/agent-evidence');

test('normalizePowerShell51Chaining converts unquoted && to ; if ($?) while preserving quoted &&', () => {
  assert.equal(
    normalizePowerShell51Chaining('cd app && npm run build'),
    'cd app; if ($?) { npm run build }'
  );
  assert.equal(
    normalizePowerShell51Chaining('a && b && c'),
    'a; if ($?) { b; if ($?) { c } }'
  );
  assert.equal(
    normalizePowerShell51Chaining('echo "a && b"'),
    'echo "a && b"'
  );
});

test('recordVerification ignores PowerShell && syntax noise and clears matching rechecks across cd prefixes', () => {
  const data = {};
  const run = {};

  recordVerification(data, run, {
    command: 'cd app && npm run build',
    passed: false,
    output: "The token '&&' is not a valid statement separator in this version.",
  });
  assert.equal((data.unresolvedIssues || []).length, 0);

  recordVerification(data, run, {
    command: 'cd app; npm run build',
    passed: false,
    output: 'Error: build failed',
  });
  assert.equal(data.unresolvedIssues.length, 1);

  const msg = recordVerification(data, run, {
    command: 'npm run build',
    passed: true,
    output: 'built ok',
  });
  assert.ok(msg.includes('Recheck passed'));
  assert.equal(data.unresolvedIssues.length, 0);
});
