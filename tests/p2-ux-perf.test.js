// Phase 2 Stage 3 — Independent Adversarial Verification Suite:
// 1. PTY Terminal (ConPTY I/O, resize, interrupt, stop, restart, orphan child-process tree verification,
//    secret redaction across arbitrary chunks, ANSI escapes, multiline PEM, buffer cap, pipe fallback)
// 2. Diff Hunk Review (multi-hunk accept/reject in forward/reverse/mixed order, CRLF/LF, empty files,
//    trailing newlines, Unicode, large files, overlapping/concurrent edits, stale diffs, file deletion, symlinks/junctions)
// 3. Structured Logger (concurrent writes, rotation boundaries, retention limits, interrupted write healing on restart,
//    camelCase/Buffer/Map/Set/Error secret redaction, circular objects, throwing getters, NTFS ACLs, diagnostics export)
// 4. Provider Reliability (first-token & inter-chunk timeouts tested separately for Anthropic, OpenAI, Gemini, and Ollama;
//    cancellation during connection, streaming, and retry backoff; strict retry budgets; partial-stream & duplicate-tool guards)
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFileSync } = require('node:child_process');

const { PtyTerminalManager } = require('../src/main/pty-terminal');
const DiffHunks = require('../src/shared/diff-hunks');
const { StructuredLogger } = require('../src/main/logger');
const providers = require('../src/main/providers');
const ollama = require('../src/main/ollama');
const oai = require('../src/main/oai');
const gemini = require('../src/main/gemini');
const { AgentSession } = require('../src/main/agent');

function isPidAlive(pid) {
  if (!pid || typeof pid !== 'number' || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    if (process.platform !== 'win32') {
      // POSIX kill(pid, 0) also succeeds for an exited child awaiting its parent's wait().
      const state = require('node:child_process').spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8', timeout: 1000 });
      if (state.status === 0 && /^Z/.test(state.stdout.trim())) return false;
    }
    return true;
  } catch (e) {
    return e && e.code === 'EPERM';
  }
}

test('Stage 3.1 (Adversarial PTY Terminal): ConPTY I/O, resize, interrupt, restart, zero-orphan child tree cleanup, ANSI/PEM/chunk redaction, buffer cap, and pipe fallback', async () => {
  const tmpDirA = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-s3-pty-a-'));
  const tmpDirB = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-s3-pty-b-'));
  const origSecret = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'sk-proj-' + 'SecretEnvLeakTest99'.repeat(3);

  const chunks = [];
  const mgr = new PtyTerminalManager({
    flushMs: 20,
    onData: (c) => chunks.push(c),
  });
  let pipeMgr = null;

  try {
    // 1. Start ConPTY session in tmpDirA
    const infoA = mgr.start({ cwd: tmpDirA, cols: 110, rows: 30 });
    assert.equal(infoA.running, true);
    assert.equal(infoA.backend, 'pty');
    assert.ok(infoA.pid > 0);
    assert.equal(mgr.status().backend, 'pty');
    assert.equal(mgr.status().running, true);

    // Calling start() again with the same cwd reuses the running PTY and applies resize
    const reused = mgr.start({ cwd: tmpDirA, cols: 132, rows: 42 });
    assert.equal(reused.pid, infoA.pid, 'Same cwd must reuse running PTY');
    assert.equal(mgr.status().cols, 132);
    assert.equal(mgr.status().rows, 42);

    // 2. Spawn a background child process inside the PTY shell to verify zero-orphan process-tree cleanup on stop()
    const pidFile = path.join(tmpDirA, 'child.pid');
    const secretToken = 'sk-ant-api03-' + 'X'.repeat(86);
    const half1 = secretToken.slice(0, 22);
    const half2 = secretToken.slice(22);
    const marker = 'PTY_MARKER_' + Date.now();
    const doneMarker = `${marker}_DONE`;

    if (process.platform === 'win32') {
      mgr.inputLine(
        `$p = Start-Process -FilePath "${process.execPath.replace(/\\/g, '\\\\')}" -ArgumentList '-e','setInterval(()=>{},1000)' -PassThru -WindowStyle Hidden; ` +
        `Set-Content -Path "${pidFile.replace(/\\/g, '\\\\')}" -Value $p.Id; ` +
        `Write-Output "${marker}:$env:OPENAI_API_KEY"; ` +
        `Write-Host -NoNewline "${half1}"; Write-Host "${half2}"; ` +
        `Write-Output ('${marker}' + '_DONE')`,
      );
    } else {
      mgr.inputLine(
        `"${process.execPath}" -e "setInterval(()=>{},1000)" & echo $! > "${pidFile}"; ` +
        `printf "%s:%s\\n%s%s\\n" "${marker}" "$OPENAI_API_KEY" "${half1}" "${half2}"; ` +
        `printf '%s%s\\n' '${marker}' '_DONE'`,
      );
    }

    const deadline = Date.now() + 18000;
    // The shell assembles this line after the writes. Its echoed command contains only the separate pieces.
    let completed = false;
    while (Date.now() < deadline) {
      const plain = mgr.getOutput({ plain: true });
      completed = plain.split(/\r?\n/).some((line) => line.trim() === doneMarker);
      if (completed) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(completed, 'PTY fixture did not finish writing its output');

    const outPlain = mgr.getOutput({ plain: true });
    assert.ok(outPlain.includes(`${marker}:`), `Marker missing in PTY output: ${outPlain.slice(-400)}`);
    assert.ok(!outPlain.includes('SecretEnvLeakTest99'), 'scrubEnv must strip OPENAI_API_KEY from PTY shell');
    assert.ok(!outPlain.includes(secretToken), 'Secret split across Write-Host calls must be redacted');
    assert.match(outPlain, /\[REDACTED anthropic-key\]/);

    // Verify child process was spawned inside the PTY tree
    assert.ok(fs.existsSync(pidFile), 'Child PID file should exist');
    const childPid = Number(fs.readFileSync(pidFile, 'utf8').trim());
    assert.ok(childPid > 0, `Valid child PID expected, got ${childPid}`);
    assert.equal(isPidAlive(childPid), true, 'Child process should be alive before stop()');

    // 3. Test ANSI-interleaved secret, multiline PEM block, and MAX_BUFFER_CHARS cap
    const ansiSecret = `sk-ant-api03-${'A'.repeat(15)}\x1b[32m${'B'.repeat(75)}\x1b[0m\n`;
    mgr._redactor.push(ansiSecret);
    const pemPart1 = '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA0123456789';
    const pemPart2 = 'abcdefghijklmnopqrstuvwxyzSECRETKEYBODY\n-----END RSA PRIVATE KEY-----\n';
    mgr._redactor.push(pemPart1);
    mgr._redactor.push(pemPart2);

    const afterAnsiPem = mgr.getOutput({ plain: true });
    assert.ok(!afterAnsiPem.includes('B'.repeat(75)), 'ANSI-interleaved secret must be redacted');
    assert.ok(!afterAnsiPem.includes('abcdefghijklmnopqrstuvwxyzSECRETKEYBODY'), 'Multiline PEM split across chunks must be redacted');
    assert.match(afterAnsiPem, /\[REDACTED private-key\]/);

    // Push 130,000 chars through emit to verify MAX_BUFFER_CHARS (100,000) bound
    mgr._redactor.push('Z'.repeat(130_000) + '\n');
    assert.ok(mgr.buffer.length <= 100_000, `Terminal buffer must stay bounded <= 100,000 chars (got ${mgr.buffer.length})`);

    // 4. Test interrupt() and restart in a different directory (tmpDirB), confirming old process tree is killed
    assert.equal(mgr.interrupt(), true);
    const infoB = mgr.start({ cwd: tmpDirB, cols: 90, rows: 24 });
    assert.equal(infoB.running, true);
    assert.equal(infoB.backend, 'pty');
    assert.notEqual(infoB.pid, infoA.pid, 'Switching cwd must restart PTY process');

    // Wait briefly for OS process table cleanup and verify zero orphan processes remain from session A
    const killDeadline = Date.now() + 3000;
    while (Date.now() < killDeadline && (isPidAlive(infoA.pid) || isPidAlive(childPid))) {
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.equal(isPidAlive(infoA.pid), false, 'Old PTY shell process must not remain alive after restart');
    assert.equal(isPidAlive(childPid), false, 'Grandchild process spawned inside PTY must be killed (no orphans)');

    // Stop session B and verify cleanup
    assert.equal(mgr.stop(), true);
    assert.equal(mgr.running, false);
    assert.equal(mgr.status().running, false);
    assert.equal(mgr.status().backend, null);

    // 5. Verify pipe fallback reports backend accurately, executes commands, and redacts secrets
    pipeMgr = new PtyTerminalManager({ flushMs: 15 });
    const pipeInfo = pipeMgr.start({ cwd: tmpDirB, forcePipe: true });
    assert.equal(pipeInfo.running, true);
    assert.equal(pipeInfo.backend, 'pipe');
    assert.equal(pipeMgr.status().backend, 'pipe');
    const pipeSecret = 'ghp_' + '7'.repeat(36);
    const pipeMark = 'PIPE_OK_' + Date.now();
    pipeMgr.write(`echo ${pipeMark}:${pipeSecret}\r`);
    const pipeDeadline = Date.now() + 5000;
    while (Date.now() < pipeDeadline && !pipeMgr.getOutput({ plain: true }).includes(pipeMark)) {
      await new Promise((r) => setTimeout(r, 25));
    }
    const pipeOut = pipeMgr.getOutput({ plain: true });
    assert.ok(pipeOut.includes(pipeMark), 'Pipe fallback should execute commands via write()');
    assert.ok(!pipeOut.includes(pipeSecret), 'Pipe fallback must redact GitHub token');
    assert.match(pipeOut, /\[REDACTED github-token\]/);
    pipeMgr.stop();
    assert.equal(pipeMgr.running, false);
  } finally {
    mgr.stop();
    pipeMgr?.stop();
    if (origSecret === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = origSecret;
    try { fs.rmSync(tmpDirA, { recursive: true, force: true }); } catch { /* ignore */ }
    try { fs.rmSync(tmpDirB, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

test('restarting and stopping the terminal quickly raises no stray EPIPE from the ConPTY output worker', { skip: process.platform !== 'win32' && 'ConPTY is Windows only' }, async () => {
  // node-pty pipes ConPTY output through a worker thread; stopping the terminal while that pipe is busy made the
  // worker throw EPIPE, an uncaught exception in the main process (and this file's intermittent CI failure).
  const stray = [];
  const onErr = (e) => stray.push(String(e?.message || e));
  process.on('uncaughtException', onErr);
  const dirs = [0, 1].map((i) => fs.mkdtempSync(path.join(os.tmpdir(), `drops-pty-epipe-${i}-`)));
  try {
    for (let i = 0; i < 8; i++) {
      const mgr = new PtyTerminalManager({ flushMs: 20, onData: () => {} });
      mgr.start({ cwd: dirs[0], cols: 100, rows: 30 });
      mgr.inputLine('Write-Output hi');
      await new Promise((r) => setTimeout(r, 300 + (i % 4) * 100));
      mgr.interrupt();
      mgr.start({ cwd: dirs[1], cols: 90, rows: 24 });
      await new Promise((r) => setTimeout(r, (i % 3) * 50));
      mgr.stop();
    }
    await new Promise((r) => setTimeout(r, 1500));
    assert.deepEqual(stray, [], 'no uncaught errors from the terminal');
  } finally {
    process.off('uncaughtException', onErr);
    for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ } }
  }
});

test('Stage 3.2 (Adversarial Diff Hunk Review): multi-order accept/reject, CRLF/LF/empty/EOF-newline/Unicode/large files, stale diffs, file deletion, symlinks, junctions, and concurrent writes', async () => {
  // 1. 4-hunk file tested in multiple accept/reject orders (forward, reverse, mixed) with CRLF and Unicode
  const makeDoc = (a, b, c, d, eol = '\r\n', trailing = true) => [
    '// Header 🚀 日本語 العربية',
    `const a = ${a};`,
    'const keep1 = true;',
    'const keep2 = true;',
    `const b = "${b}";`,
    'const keep3 = true;',
    'const keep4 = true;',
    `const c = ${c};`,
    'const keep5 = true;',
    'const keep6 = true;',
    `const d = "${d}";`,
  ].join(eol) + (trailing ? eol : '');

  const origDoc = makeDoc('1', 'orig-b', '3', 'orig-d', '\r\n', true);
  const modDoc = makeDoc('100', 'mod-b-🚀', '300', 'mod-d-日本語', '\r\n', true);

  const initialHunks = DiffHunks.computeHunks(origDoc, modDoc);
  assert.equal(initialHunks.length, 4, 'Should detect 4 distinct hunks');

  // Mixed order:
  // Step 1: Accept hunk 2 (c = 300) -> remaining hunks: 3 (a, b, d)
  let st = DiffHunks.applyHunkDecision(origDoc, modDoc, 2, 'accept');
  assert.equal(st.hunks.length, 3);
  // Step 2: Reject hunk 0 (a reverts to 1) -> remaining hunks: 2 (b, d)
  st = DiffHunks.applyHunkDecision(st.originalText, st.modifiedText, 0, 'reject');
  assert.equal(st.hunks.length, 2);
  // Step 3: Reject hunk 1 (d reverts to orig-d) -> remaining hunks: 1 (b)
  st = DiffHunks.applyHunkDecision(st.originalText, st.modifiedText, 1, 'reject');
  assert.equal(st.hunks.length, 1);
  // Step 4: Accept remaining hunk 0 (b = mod-b-🚀) -> remaining hunks: 0
  st = DiffHunks.applyHunkDecision(st.originalText, st.modifiedText, 0, 'accept');
  assert.equal(st.hunks.length, 0);
  assert.equal(st.modifiedText, makeDoc('1', 'mod-b-🚀', '300', 'orig-d', '\r\n', true));
  assert.equal(st.originalText, st.modifiedText);

  // Reverse order via applySelectedHunks matches exact same output
  const viaSelected = DiffHunks.applySelectedHunks(origDoc, modDoc, [1, 2]);
  assert.equal(viaSelected, makeDoc('1', 'mod-b-🚀', '300', 'orig-d', '\r\n', true));

  // 2. Empty files & trailing newline edge cases
  assert.deepEqual(DiffHunks.computeHunks('', ''), []);
  const fromEmpty = DiffHunks.computeHunks('', 'first\nsecond\n');
  assert.equal(fromEmpty.length, 1);
  assert.equal(fromEmpty[0].added, 2);
  assert.equal(fromEmpty[0].removed, 0);
  const revertToEmpty = DiffHunks.applyHunkDecision('', 'first\nsecond\n', 0, 'reject');
  assert.equal(revertToEmpty.modifiedText, '');
  assert.equal(revertToEmpty.hunks.length, 0);

  const toEmpty = DiffHunks.computeHunks('first\nsecond\n', '');
  assert.equal(toEmpty.length, 1);
  assert.equal(toEmpty[0].removed, 2);
  const revertFromEmpty = DiffHunks.applyHunkDecision('first\nsecond\n', '', 0, 'reject');
  assert.equal(revertFromEmpty.modifiedText, 'first\nsecond\n');

  // No-trailing-newline preservation when rejecting EOF hunk
  const noNlOrig = 'line1\nline2';
  const withNlMod = 'line1\nline2-edited\n';
  const eofRejected = DiffHunks.applyHunkDecision(noNlOrig, withNlMod, 0, 'reject');
  assert.equal(eofRejected.modifiedText, 'line1\nline2');

  // 3. Large file (3,000 lines, 15 hunks) + massive rewrite (6,000 lines triggering MAX_MYERS_D linear fallback)
  const bigOrigLines = Array.from({ length: 3000 }, (_, i) => `const v_${i} = ${i};`);
  const bigModLines = bigOrigLines.slice();
  for (let idx = 50; idx < 3000; idx += 200) bigModLines[idx] = `const v_${idx} = ${idx * 10}; // updated`;
  const bigHunks = DiffHunks.computeHunks(bigOrigLines.join('\n'), bigModLines.join('\n'));
  assert.equal(bigHunks.length, 15);
  const bigPartial = DiffHunks.applySelectedHunks(bigOrigLines.join('\n'), bigModLines.join('\n'), [0, 7, 14]);
  assert.equal(DiffHunks.computeHunks(bigOrigLines.join('\n'), bigPartial).length, 3);

  const hugeRewriteOrig = Array.from({ length: 3000 }, (_, i) => `old_line_${i}`).join('\n');
  const hugeRewriteMod = Array.from({ length: 3000 }, (_, i) => `completely_new_line_${i}`).join('\n');
  const hugeHunks = DiffHunks.computeHunks(hugeRewriteOrig, hugeRewriteMod);
  assert.equal(hugeHunks.length, 1);
  assert.equal(hugeHunks[0].removed, 3000);
  assert.equal(hugeHunks[0].added, 3000);

  // 4. Disk operations: traversal, symlinks, junctions, stale diffs, concurrent modifications, and file deletion
  const projDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-s3-diff-adv-'));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-s3-diff-out-'));
  try {
    const fileRel = 'src/service.js';
    const fileAbs = path.join(projDir, fileRel);
    fs.mkdirSync(path.dirname(fileAbs), { recursive: true });
    fs.writeFileSync(fileAbs, modDoc, 'utf8');

    // Path traversal
    await assert.rejects(
      () => DiffHunks.applyDiffHunkOnDisk({ root: projDir, rel: '../../escape.js', originalText: origDoc, expectedModifiedText: modDoc, hunkIndex: 0, action: 'reject' }),
      /outside the project (root|folder)/i,
    );

    // Directory junction escape
    const outsideFile = path.join(outsideDir, 'outside.js');
    fs.writeFileSync(outsideFile, modDoc, 'utf8');
    fs.symlinkSync(outsideDir, path.join(projDir, 'junc'), 'junction');
    await assert.rejects(
      () => DiffHunks.applyDiffHunkOnDisk({ root: projDir, rel: 'junc/outside.js', originalText: origDoc, expectedModifiedText: modDoc, hunkIndex: 0, action: 'reject' }),
      /outside the project (root|folder)/i,
    );

    // Concurrent hunk modifications to the same file: first succeeds, second detects StaleDiffError instead of corrupting
    const [r1, r2] = await Promise.allSettled([
      DiffHunks.applyDiffHunkOnDisk({ root: projDir, rel: fileRel, originalText: origDoc, expectedModifiedText: modDoc, hunkIndex: 0, action: 'reject' }),
      DiffHunks.applyDiffHunkOnDisk({ root: projDir, rel: fileRel, originalText: origDoc, expectedModifiedText: modDoc, hunkIndex: 1, action: 'reject' }),
    ]);
    const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
    const rejected = [r1, r2].filter((r) => r.status === 'rejected');
    assert.equal(fulfilled.length, 1, 'Exactly one concurrent mutation with identical expectedModifiedText must succeed');
    assert.equal(rejected.length, 1, 'The second concurrent mutation must be rejected as stale');
    assert.equal(rejected[0].reason.code, 'ESTALEDIFF');

    // Sequential partial reject on updated disk state preserves unrelated hunks
    const currentOnDisk = fs.readFileSync(fileAbs, 'utf8');
    const rNext = await DiffHunks.applyDiffHunkOnDisk({
      root: projDir,
      rel: fileRel,
      originalText: origDoc,
      expectedModifiedText: currentOnDisk,
      hunkIndex: 0, // now corresponds to b = "mod-b-🚀"
      action: 'accept',
    });
    assert.equal(rNext.ok, true);
    assert.equal(rNext.remainingHunks, 2);

    // File deleted on disk during review -> throws StaleDiffError
    fs.rmSync(fileAbs, { force: true });
    await assert.rejects(
      () => DiffHunks.applyDiffHunkOnDisk({
        root: projDir,
        rel: fileRel,
        originalText: rNext.originalText,
        expectedModifiedText: currentOnDisk,
        hunkIndex: 0,
        action: 'reject',
      }),
      (err) => err instanceof DiffHunks.StaleDiffError && /deleted on disk/i.test(err.message),
    );
  } finally {
    fs.rmSync(projDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('Stage 3.3 (Adversarial Structured Logger): concurrent writes, rotation, retention, interrupted write recovery, deep redaction (camelCase/Buffer/Map/Set/Error), circular/malformed values, and ACLs', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-s3-log-adv-'));
  const logDir = path.join(dataDir, 'logs');
  const logger = new StructuredLogger({
    logDir,
    fileName: 'drops.jsonl',
    maxBytes: 2200,
    maxFiles: 3,
    version: '2.4.0',
  });
  logger.init({ logDir, appVersion: '2.4.0', maxBytes: 2200, maxFiles: 3 });

  try {
    const antKey = 'sk-ant-api03-' + 'Z'.repeat(86);
    const oaiKey = 'sk-proj-' + 'Q'.repeat(48);
    const ghPat = 'ghp_' + '9'.repeat(36);
    const awsKey = 'AKIA1234567890ABCDEF';
    const jwtTok = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
    const pemKey = '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC9\n-----END PRIVATE KEY-----';

    // 1. Malformed values: circular object, throwing getter, Buffer with secret, Map, Set, BigInt, Symbol, Error with secret & homedir
    const adversarialObj = {
      accessToken: 'custom-access-token-secret-value-12345',
      refreshToken: 'custom-refresh-token-secret-value-67890',
      clientSecret: 'my-oauth-client-secret-value',
      dbPassword: 'super-secret-db-password',
      privateKeyPem: pemKey,
      maxTokensPerTask: 50000,
      input_tokens: 1234,
      bufSecret: Buffer.from(`Bearer ${jwtTok} at ${os.homedir()}`),
      mapData: new Map([['apiKey', antKey], ['safeKey', 'safeVal']]),
      setData: new Set([ghPat, 'public-item']),
      big: 9007199254740993n,
      sym: Symbol('test'),
      nanVal: NaN,
      infVal: Infinity,
      err: Object.assign(new Error(`Failure with ${oaiKey} in ${path.join(os.homedir(), 'app', 'main.js')}`), { code: 'EAUTH' }),
      oversized: 'L'.repeat(12000) + antKey,
    };
    adversarialObj.self = adversarialObj;
    Object.defineProperty(adversarialObj, 'explodingGetter', {
      enumerable: true,
      get() { throw new Error(`Getter boom ${antKey}`); },
    });

    // 2. Concurrent log writes across multiple subsystems triggering multiple rotations
    await Promise.all(
      Array.from({ length: 40 }, (_, i) => Promise.resolve().then(() => {
        logger.info('concurrent', `Entry ${i} aws=${awsKey} path=${path.join(os.homedir(), 'dir', String(i))}`, {
          idx: i,
          ...(i % 5 === 0 ? { adv: adversarialObj } : {}),
        });
      })),
    );

    const files = fs.readdirSync(logDir).filter((f) => f.endsWith('.jsonl')).sort();
    assert.equal(files.length, 3, `Retention limit maxFiles=3 must keep at most 3 files, found: ${files.join(', ')}`);
    assert.ok(!fs.existsSync(path.join(logDir, 'drops.3.jsonl')));

    // 3. Simulate an interrupted write (partial corrupted JSON without trailing '\n') followed by logger restart recovery
    const activePath = path.join(logDir, 'drops.jsonl');
    fs.appendFileSync(activePath, '{"ts":"2026-11-22","level":"error","corrupted_partial_write":true', 'utf8');

    const recoveredLogger = new StructuredLogger({ logDir, fileName: 'drops.jsonl', maxBytes: 2200, maxFiles: 3, version: '2.4.0' });
    recoveredLogger.init({ logDir, appVersion: '2.4.0', maxBytes: 2200, maxFiles: 3 });
    recoveredLogger.warn('recovery', `Recovered cleanly after interrupted write with ${ghPat}`, { recovered: true, maxTokensPerTask: 50000 });

    const recent = recoveredLogger.readRecent({ limit: 50 });
    assert.ok(recent.length >= 5, 'readRecent must skip the interrupted partial line and parse valid entries before and after');
    const lastEntry = recent[recent.length - 1];
    assert.equal(lastEntry.subsystem, 'recovery');
    assert.equal(lastEntry.data.recovered, true);
    assert.equal(lastEntry.data.maxTokensPerTask, 50000, 'Numeric token count keys must not be redacted');

    // Verify adversarial object fields in logged entries
    const advEntry = recent.find((e) => e.data && e.data.adv);
    assert.ok(advEntry, 'Adversarial entry should be present in recent logs');
    assert.equal(advEntry.data.adv.accessToken, '[REDACTED]');
    assert.equal(advEntry.data.adv.refreshToken, '[REDACTED]');
    assert.equal(advEntry.data.adv.clientSecret, '[REDACTED]');
    assert.equal(advEntry.data.adv.dbPassword, '[REDACTED]');
    assert.equal(advEntry.data.adv.privateKeyPem, '[REDACTED]');
    assert.equal(advEntry.data.adv.maxTokensPerTask, 50000);
    assert.equal(advEntry.data.adv.input_tokens, 1234);
    assert.equal(advEntry.data.adv.self, '[Circular]');
    assert.equal(advEntry.data.adv.explodingGetter, '[GetterError]');
    assert.equal(advEntry.data.adv.mapData.apiKey, '[REDACTED]');
    assert.equal(advEntry.data.adv.mapData.safeKey, 'safeVal');

    // 4. Verify zero secrets or unmasked homedir paths exist anywhere on disk across all rotated files and diagnostics export
    const diagPath = path.join(dataDir, 'diag.json');
    recoveredLogger.exportDiagnostics({
      destPath: diagPath,
      settings: adversarialObj,
      sessions: [{ id: 's1', title: `Session ${antKey}`, model: 'auto' }],
      tasks: [{ task_id: 't1', prompt: `Task ${oaiKey}`, error: `Err ${ghPat}` }],
      crashes: [{ kind: 'crash', message: `Crash ${jwtTok}` }],
    });

    const forbiddenLiterals = [
      antKey,
      oaiKey,
      ghPat,
      awsKey,
      jwtTok,
      'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC9',
      'custom-access-token-secret-value-12345',
      'custom-refresh-token-secret-value-67890',
      'my-oauth-client-secret-value',
      'super-secret-db-password',
      os.homedir(),
      os.homedir().replace(/\\/g, '\\\\'),
    ];

    for (const f of [...recoveredLogger.listFiles(), diagPath]) {
      const raw = fs.readFileSync(f, 'utf8');
      for (const secret of forbiddenLiterals) {
        assert.ok(!raw.includes(secret), `Forbidden secret/path "${secret.slice(0, 18)}..." leaked in ${path.basename(f)}`);
      }
    }

    if (process.platform === 'win32') {
      for (const target of [logDir, diagPath]) {
        const aclOut = execFileSync('icacls.exe', [target], { encoding: 'utf8', windowsHide: true });
        assert.doesNotMatch(aclOut, /Everyone:/i);
        assert.doesNotMatch(aclOut, /BUILTIN\\Users:/i);
      }
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Stage 3.4 (Adversarial Provider Reliability): first-token & inter-chunk timeouts for all 4 providers, abort in all 3 phases, bounded retry budgets, partial-stream & duplicate-tool guards', async () => {
  // Helper async iterable that stalls either before first event or after first event
  function createMockStream(events, stallBeforeFirst, signal) {
    return {
      async *[Symbol.asyncIterator]() {
        if (stallBeforeFirst) {
          await new Promise((_, reject) => {
            if (signal?.aborted) return reject(new Error('aborted'));
            signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
          });
        }
        for (const ev of events) {
          yield ev;
        }
        await new Promise((_, reject) => {
          if (signal?.aborted) return reject(new Error('aborted'));
          signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
      },
      finalMessage: async () => ({ content: [], stop_reason: 'end_turn', usage: {} }),
    };
  }

  // 1A. Anthropic first-token timeout vs inter-chunk timeout
  await assert.rejects(
    () => providers.anthropicTurn({
      model: 'claude-sonnet-5-5',
      system: 's',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
      signal: new AbortController().signal,
      emit: () => {},
      state: { compat: false },
      firstTokenTimeoutMs: 60,
      streamStallMs: 300,
      _client: { beta: { messages: { stream: (_p, { signal }) => createMockStream([], true, signal) } } },
    }),
    (err) => err.code === 'ESTREAMSTALL' && err.phase === 'first-token' && !err.partialStream,
  );

  await assert.rejects(
    () => providers.anthropicTurn({
      model: 'claude-sonnet-5-5',
      system: 's',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
      signal: new AbortController().signal,
      emit: () => {},
      state: { compat: false },
      firstTokenTimeoutMs: 400,
      streamStallMs: 60,
      _client: {
        beta: {
          messages: {
            stream: (_p, { signal }) => createMockStream([
              { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
              { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello' } },
            ], false, signal),
          },
        },
      },
    }),
    (err) => err.code === 'ESTREAMSTALL' && err.phase === 'inter-chunk' && err.partialStream === true,
  );

  // 1B. OpenAI first-token timeout vs inter-chunk timeout
  await assert.rejects(
    () => oai.streamOnce({
      model: 'openai:gpt-5',
      system: 's',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
      signal: new AbortController().signal,
      emit: () => {},
      settings: {},
      getKey: () => 'k',
      state: {},
      firstTokenTimeoutMs: 60,
      streamStallMs: 300,
      _client: { chat: { completions: { create: async (_p, { signal }) => createMockStream([], true, signal) } } },
    }),
    (err) => err.code === 'ESTREAMSTALL' && err.phase === 'first-token' && !err.partialStream,
  );

  await assert.rejects(
    () => oai.streamOnce({
      model: 'openai:gpt-5',
      system: 's',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
      signal: new AbortController().signal,
      emit: () => {},
      settings: {},
      getKey: () => 'k',
      state: {},
      firstTokenTimeoutMs: 400,
      streamStallMs: 60,
      _client: {
        chat: {
          completions: {
            create: async (_p, { signal }) => createMockStream([
              { choices: [{ index: 0, delta: { content: 'Partial OAI' } }] },
            ], false, signal),
          },
        },
      },
    }),
    (err) => err.code === 'ESTREAMSTALL' && err.phase === 'inter-chunk' && err.partialStream === true,
  );

  // 1C. Gemini first-token timeout vs inter-chunk timeout
  await assert.rejects(
    () => gemini.streamOnce({
      apiKey: 'k',
      model: 'gemini-3.6-flash',
      system: 's',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
      signal: new AbortController().signal,
      emit: () => {},
      firstTokenTimeoutMs: 60,
      streamStallMs: 300,
      _client: { models: { generateContentStream: async ({ config }) => createMockStream([], true, config.abortSignal) } },
    }),
    (err) => err instanceof gemini.Unavailable && err.code === 'ESTREAMSTALL' && err.phase === 'first-token' && !err.partialStream,
  );

  await assert.rejects(
    () => gemini.streamOnce({
      apiKey: 'k',
      model: 'gemini-3.6-flash',
      system: 's',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
      signal: new AbortController().signal,
      emit: () => {},
      firstTokenTimeoutMs: 400,
      streamStallMs: 60,
      _client: {
        models: {
          generateContentStream: async ({ config }) => createMockStream([
            { candidates: [{ content: { parts: [{ text: 'Partial Gemini' }] } }] },
          ], false, config.abortSignal),
        },
      },
    }),
    (err) => err instanceof gemini.Unavailable && err.code === 'ESTREAMSTALL' && err.phase === 'inter-chunk' && err.partialStream === true,
  );

  // 1D. Ollama first-token timeout vs inter-chunk timeout over live HTTP
  let ollamaMode = 'first-token';
  const ollamaSrv = http.createServer((req, res) => {
    if (ollamaMode === 'first-token') {
      // Never send headers or first chunk
      return;
    }
    res.writeHead(200, { 'content-type': 'application/x-ndjson' });
    res.write(JSON.stringify({ message: { role: 'assistant', content: 'Partial Ollama' }, done: false }) + '\n');
  });
  await new Promise((r) => ollamaSrv.listen(0, '127.0.0.1', r));
  try {
    const port = ollamaSrv.address().port;
    await assert.rejects(
      () => ollama.streamTurn({
        baseUrl: `http://127.0.0.1:${port}`,
        model: 'ollama:qwen3:4b',
        system: 's',
        messages: [{ role: 'user', content: 'hi' }],
        signal: new AbortController().signal,
        emit: () => {},
        firstTokenTimeoutMs: 70,
        streamStallMs: 300,
      }),
      (err) => err.code === 'ESTREAMSTALL' && err.phase === 'first-token' && !err.partialStream,
    );

    ollamaMode = 'inter-chunk';
    await assert.rejects(
      () => ollama.streamTurn({
        baseUrl: `http://127.0.0.1:${port}`,
        model: 'ollama:qwen3:4b',
        system: 's',
        messages: [{ role: 'user', content: 'hi' }],
        signal: new AbortController().signal,
        emit: () => {},
        firstTokenTimeoutMs: 400,
        streamStallMs: 70,
      }),
      (err) => err.code === 'ESTREAMSTALL' && err.phase === 'inter-chunk' && err.partialStream === true,
    );
  } finally {
    ollamaSrv.closeAllConnections?.();
    ollamaSrv.close();
  }

  // 2. Cancellation during (a) connection, (b) streaming, and (c) retry backoff
  // (a) Abort during connection
  const acConn = new AbortController();
  setTimeout(() => acConn.abort(), 30);
  const tConn0 = performance.now();
  await assert.rejects(
    () => providers.anthropicTurn({
      model: 'claude-sonnet-5-5',
      system: 's',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
      signal: acConn.signal,
      emit: () => {},
      state: { compat: false },
      firstTokenTimeoutMs: 5000,
      _client: { beta: { messages: { stream: (_p, { signal }) => createMockStream([], true, signal) } } },
    }),
    /aborted/i,
  );
  assert.ok(performance.now() - tConn0 < 1000, 'Connection abort must exit immediately without waiting for firstTokenTimeoutMs');

  // (b) Abort during active streaming
  const acStream = new AbortController();
  const tStream0 = performance.now();
  await assert.rejects(
    () => oai.streamOnce({
      model: 'openai:gpt-5',
      system: 's',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
      signal: acStream.signal,
      emit: () => { setTimeout(() => acStream.abort(), 20); },
      settings: {},
      getKey: () => 'k',
      state: {},
      firstTokenTimeoutMs: 5000,
      streamStallMs: 5000,
      _client: {
        chat: {
          completions: {
            create: async (_p, { signal }) => createMockStream([
              { choices: [{ index: 0, delta: { content: 'Chunk 1' } }] },
            ], false, signal),
          },
        },
      },
    }),
    /aborted/i,
  );
  assert.ok(performance.now() - tStream0 < 1000, 'Mid-stream abort must exit immediately');

  // (c) Abort during retry backoff sleep
  const acBackoff = new AbortController();
  const tBackoff0 = performance.now();
  let backoffAttempts = 0;
  await assert.rejects(
    () => providers.callWithRetry({
      model: 'claude-sonnet-5-5',
      retryDelays: [5000],
      maxRetryBudgetMs: 10000,
      signal: acBackoff.signal,
      emit: (t) => { if (t === 'notice') setTimeout(() => acBackoff.abort(), 25); },
      _callOne: async () => {
        backoffAttempts++;
        throw Object.assign(new Error('503 overloaded'), { status: 503 });
      },
    }),
    /503 overloaded/,
  );
  assert.equal(backoffAttempts, 1, 'Abort during retry backoff must prevent the next attempt');
  assert.ok(performance.now() - tBackoff0 < 1000, 'Abort during retry backoff must wake up immediately');

  // 3. Strict retry budget enforcement, partial-stream cross-provider fallback prevention, and duplicate tool ID deduplication
  let budgetCalls = 0;
  await assert.rejects(
    () => providers.callWithRetry({
      model: 'claude-sonnet-5-5',
      retryDelays: [40, 200],
      maxRetryBudgetMs: 55,
      signal: new AbortController().signal,
      emit: () => {},
      _callOne: async () => {
        budgetCalls++;
        await new Promise((r) => setTimeout(r, 30));
        throw Object.assign(new Error('503 Service overloaded'), { status: 503 });
      },
    }),
    /503 Service overloaded/,
  );
  assert.equal(budgetCalls, 1, 'Retry must not be scheduled when required delay exceeds remaining retry budget');

  let primaryCalls = 0;
  let fallbackCalls = 0;
  await assert.rejects(
    () => providers.callModel({
      model: 'claude-sonnet-5-5',
      retryDelays: [20],
      signal: new AbortController().signal,
      emit: () => {},
      deps: { getSettings: () => ({ fallbackModels: ['gemini-3.6-flash'] }) },
      _callOne: async ({ model, emit }) => {
        if (model === 'claude-sonnet-5-5') {
          primaryCalls++;
          emit('block-start', { index: 0, blockType: 'tool_use', name: 'write_file', id: 'tool_1' });
          throw Object.assign(new Error('stream stalled mid-tool'), { status: 408, code: 'ESTREAMSTALL' });
        }
        fallbackCalls++;
        return { content: [{ type: 'text', text: 'Fallback reply' }], stop_reason: 'end_turn', usage: {} };
      },
    }),
    (err) => err.partialStream === true && err.code === 'ESTREAMSTALL',
  );
  assert.equal(primaryCalls, 1);
  assert.equal(fallbackCalls, 0);

  // Duplicate tool ID deduplication across batches and sessions
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-s3-dedup-'));
  try {
    const sessA = new AgentSession(
      { id: 's-dedup-a', projectDir: proj, messages: [], turns: [], toolMeta: {}, changes: {}, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 } },
      { send: () => {}, save: () => {}, getSettings: () => ({}) },
    );
    const sessB = new AgentSession(
      { id: 's-dedup-b', projectDir: proj, messages: [], turns: [], toolMeta: {}, changes: {}, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 } },
      { send: () => {}, save: () => {}, getSettings: () => ({}) },
    );
    let execA = 0, execB = 0;
    sessA.runOne = async (u) => { execA++; return { type: 'tool_result', tool_use_id: u.id, content: 'ok-a' }; };
    sessB.runOne = async (u) => { execB++; return { type: 'tool_result', tool_use_id: u.id, content: 'ok-b' }; };
    const ctx = { signal: new AbortController().signal };

    // Same batch duplicate in session A
    const batch1 = [
      { id: 'tool_dup_1', name: 'write_file', input: { path: 'a.txt', content: '1' } },
      { id: 'tool_dup_1', name: 'write_file', input: { path: 'a.txt', content: '1' } },
    ];
    const rBatch1 = await sessA.runTools(batch1, ctx, { model: 'claude-sonnet-5-5' }, {});
    assert.equal(execA, 1);
    assert.equal(rBatch1[0].content, 'ok-a');
    assert.equal(rBatch1[1].is_error, true);

    // Subsequent batch in session A with same ID is also blocked
    const rBatch2 = await sessA.runTools([batch1[0]], ctx, { model: 'claude-sonnet-5-5' }, {});
    assert.equal(execA, 1);
    assert.equal(rBatch2[0].is_error, true);

    // Separate session B has its own isolated _executedToolIds set and can execute tool_dup_1 once
    const rSessB = await sessB.runTools([batch1[0]], ctx, { model: 'claude-sonnet-5-5' }, {});
    assert.equal(execB, 1);
    assert.equal(rSessB[0].content, 'ok-b');

    await sessA.dispose();
    await sessB.dispose();
  } finally {
    fs.rmSync(proj, { recursive: true, force: true });
  }
});
