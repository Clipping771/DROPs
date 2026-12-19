'use strict';

// Stopping a command must end everything it started, not just its shell.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { run } = require('../src/main/shell');
const { killProcessTree } = require('../src/bit/drops-adapter');

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(check, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (check()) return true; await new Promise((r) => setTimeout(r, 50)); }
  return check();
}
// A parent that starts a child, like npm does. The child writes its pid and would live for 30 seconds.
function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-stop-'));
  fs.writeFileSync(path.join(dir, 'child.js'), "require('fs').writeFileSync('pid', String(process.pid)); setTimeout(() => {}, 30000);");
  fs.writeFileSync(path.join(dir, 'parent.js'), "require('child_process').spawn(process.execPath, ['child.js'], { stdio: 'inherit' }); setTimeout(() => {}, 30000);");
  const pid = () => { try { return Number(fs.readFileSync(path.join(dir, 'pid'), 'utf8')); } catch { return 0; } };
  return { dir, pid };
}
async function cleanUp({ dir, pid }) {
  if (pid() && alive(pid())) process.kill(pid(), 'SIGKILL');
  // A folder that is still locked must not hide why the test failed.
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* left in temp */ }
}

test('Stop ends the whole command, also what it started', async () => {
  const f = fixture();
  try {
    const stop = new AbortController();
    const result = run('node parent.js', { cwd: f.dir, signal: stop.signal });
    assert.ok(await until(() => f.pid() > 0, 15000), 'the command started');
    stop.abort();
    assert.equal((await result).killed, 'aborted');
    assert.ok(await until(() => !alive(f.pid()), 5000), 'the process the command started is gone');
  } finally { await cleanUp(f); }
});

test('Bit ends the whole process tree of a run it stops', async () => {
  const f = fixture();
  try {
    // Through a shell, as npm scripts are: Windows ends a Node parent's children by itself, a shell's it does not.
    const child = spawn('node child.js', { cwd: f.dir, shell: true, stdio: 'ignore', windowsHide: true, detached: process.platform !== 'win32' });
    assert.ok(await until(() => f.pid() > 0, 15000), 'the run started');
    killProcessTree(child);
    assert.ok(await until(() => !alive(f.pid()), 5000), 'the process the run started is gone');
  } finally { await cleanUp(f); }
});
