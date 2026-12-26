// Unix command lines on Windows: the forms models write most often do what they say.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { forPowerShell, shellHint } = require('../src/main/powershell-line');

test('only forms with a certain meaning are rewritten', () => {
  const same = ['npm test', 'echo "a || b"', 'if (Test-Path x) { a } else { b }', '$x = 5; echo $x', 'git commit -m "it\'s && ok"', 'Get-ChildItem | ForEach-Object { $_ -match "a||b" }', 'curl http://x', 'curl -Uri http://x -Method Post',
    'export PATH=$PATH:/x', 'echo a=b c', 'mkdir -p a', 'cat <<EOF\nhi\nEOF', 'x ||', 'rm -rf dist', "node -e 'a || b'"];
  for (const line of same) assert.equal(forPowerShell(line), line);
  assert.equal(forPowerShell('export A=1 B="x y" && node p.js'), "$env:A='1'; $env:B='x y' && node p.js");
  assert.equal(forPowerShell('NODE_ENV=production npm run build'), "$env:NODE_ENV='production'; npm run build");
  assert.equal(forPowerShell("A='$(rm x)' node p.js"), "$env:A='$(rm x)'; node p.js"); // single quotes: text, never code
  assert.equal(forPowerShell('curl -s http://x -o /dev/null'), 'curl.exe -s http://x -o NUL');
  assert.equal(forPowerShell('npm test 2>/dev/null'), 'npm test 2>$null');
  // Version 7 knows "&&" itself, but a setting before it would swallow the output of what follows.
  assert.equal(forPowerShell('a && b', { chains: true }), 'a && b');
  assert.equal(forPowerShell('a || b', { chains: true }), forPowerShell('a || b'));
  for (const line of ['export A=1 && node p.js', 'A=1 node p.js && node q.js', 'x && A=1 node p.js']) assert.doesNotMatch(forPowerShell(line, { chains: true }), /&&|\|\|/, line);
});

test('a hint names what this shell cannot do', () => {
  assert.match(shellHint('cat > a <<EOF\nx\nEOF', ''), /write_file/);
  assert.match(shellHint('node -e "console.log(`x${1}`)"', 'ReferenceError: x is not defined'), /inside "…"/);
  assert.equal(shellHint('npm test', '3 tests failed'), '');
});

test('the lines run on this computer, with their exit codes', { skip: process.platform !== 'win32' }, async () => {
  const shell = require('../src/main/shell');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-unix-'));
  try {
    fs.writeFileSync(path.join(cwd, 'p.js'), "console.log('FOO is ' + (process.env.FOO || 'none')); process.exit(Number(process.argv[2] || 0));");
    // The letter comes in two pieces.
    fs.writeFileSync(path.join(cwd, 'b.js'), "const b = Buffer.from('বাংলা\\n'); process.stdout.write(b.subarray(0, 4)); setTimeout(() => process.stdout.write(b.subarray(4)), 300);");
    const cases = [['export FOO=bar && node p.js', 0, /FOO is bar/], ['FOO=bar node p.js', 0, /FOO is bar/], ['node p.js 3 || echo saved', 0, /saved/], ['node p.js || echo saved', 0, /^(?![\s\S]*saved)/], ['node p.js 3 || node p.js 4', 4, /FOO/],
      ['node p.js && node p.js 3 || echo saved', 0, /saved/], ['mkdir -p x/y z && ls -la', 0, /z/], ['node p.js 2>/dev/null', 0, /none/], ['node b.js', 0, /^বাংলা\s*$/], ['ls -la p.js', 0, /p\.js/]];
    for (const [line, code, said] of cases) {
      const r = await shell.run(line, { cwd, timeoutMs: 60000 });
      assert.equal(r.code, code, `${line}: ${r.output}`);
      assert.match(r.output, said, line);
    }
  } finally { fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
});
