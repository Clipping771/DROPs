'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

const dbg = require('../src/main/debugger');

test('D3: Node.js real debugger hits breakpoint, inspects locals, steps over, and stops cleanly', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-d3-node-'));
  const script = path.join(dir, 'calc.js');
  fs.writeFileSync(script, [
    'function compute(n) {',
    '  let total = 10;',
    '  total += n * 2;',
    '  return total;',
    '}',
    'compute(7);',
  ].join('\n'), 'utf8');

  let sessionId = null;
  try {
    const start = await dbg.startDebugSession({ projectDir: dir, runtime: 'node', file: 'calc.js' });
    sessionId = start.id;
    assert.equal(start.runtime, 'node');
    assert.equal(dbg.listDebugSessions().length, 1);

    const bp = await dbg.setBreakpoint(sessionId, { file: 'calc.js', line: 3 });
    assert.equal(bp.ok, true);

    const hit = await dbg.stepDebug(sessionId, 'continue');
    assert.equal(hit.status, 'paused');
    assert.equal(hit.frame.line, 3);
    assert.equal(hit.locals.n, 7);
    assert.equal(hit.locals.total, 10);

    const stepped = await dbg.stepDebug(sessionId, 'stepOver');
    assert.equal(stepped.status, 'paused');
    assert.equal(stepped.frame.line, 4);
    assert.equal(stepped.locals.total, 24);
  } finally {
    if (sessionId) dbg.stopDebugSession(sessionId);
    await new Promise((r) => setTimeout(r, 150));
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch { /* ignore */ }
  }
});

const hasPython = spawnSync('python', ['--version'], { stdio: 'ignore', windowsHide: true }).status === 0;

test('D3: Python pdb debugger sets breakpoint and reads local variables', { skip: !hasPython }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-d3-py-'));
  const script = path.join(dir, 'calc.py');
  fs.writeFileSync(script, [
    'def compute(n):',
    '    total = 10',
    '    total += n * 3',
    '    return total',
    'compute(5)',
  ].join('\n'), 'utf8');

  let sessionId = null;
  try {
    const start = await dbg.startDebugSession({ projectDir: dir, runtime: 'python', file: 'calc.py' });
    sessionId = start.id;
    const bp = await dbg.setBreakpoint(sessionId, { file: 'calc.py', line: 3 });
    assert.equal(bp.ok, true);

    const hit = await dbg.stepDebug(sessionId, 'continue');
    assert.equal(hit.status, 'paused');
    assert.equal(hit.locals.n, '5');
    assert.equal(hit.locals.total, '10');
  } finally {
    if (sessionId) dbg.stopDebugSession(sessionId);
    await new Promise((r) => setTimeout(r, 150));
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch { /* ignore */ }
  }
});
