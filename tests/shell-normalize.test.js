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

test('a file made with ">" is UTF-8: it can be run and read, also after ">>" and with letters outside English', { skip: process.platform !== 'win32' }, async () => {
  const fs = require('fs'), os = require('os'), path = require('path');
  const shell = require('../src/main/shell');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-redirect-'));
  try {
    fs.writeFileSync(path.join(cwd, 'a.js'), "// Zürich বাংলা\nmodule.exports = 'ü';\n");
    fs.writeFileSync(path.join(cwd, 'log.txt'), 'first\n');
    const r = await shell.run('node -e "process.stdout.write(require(\'fs\').readFileSync(\'a.js\',\'utf8\'))" > b.js; echo second >> log.txt; node -p "require(\'./b.js\') === require(\'./a.js\')"', { cwd, timeoutMs: 60000 });
    assert.match(r.output, /true/);
    assert.match(fs.readFileSync(path.join(cwd, 'b.js'), 'utf8'), /Zürich বাংলা/);
    assert.match(fs.readFileSync(path.join(cwd, 'log.txt'), 'utf8'), /^first\r?\nsecond\r?\n$/);
  } finally { fs.rmSync(cwd, { recursive: true, force: true }); }
});
