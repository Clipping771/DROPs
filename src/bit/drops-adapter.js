// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const mapping = require('./adapter-mapping.json');
const { scrubValue } = require('./scrub');

function killProcessTree(child) {
  const pid = child?.pid;
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } else {
      try { process.kill(-pid, 'SIGKILL'); } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
  try { child.kill('SIGKILL'); } catch { /* ignore */ }
}

/**
 * Invoke DROPs CLI safely using an argument array (never shell string interpolation).
 * Writes scrubbed input.json into proposalDir and validates JSON output + exit code.
 * @param {{ cliPath: string, proposalDir: string, worktreeDir: string, inputPayload: Record<string, unknown>, timeoutSeconds?: number, extraArgs?: string[] }} opts
 * @returns {Promise<{ ok: boolean, status: 'proposed'|'failed'|'refused'|'failed_timeout'|'unavailable', output: any, error: string|null }>}
 */
async function invokeDropsOnce({ cliPath, proposalDir, worktreeDir, inputPayload, timeoutSeconds = 600, extraArgs = [] }) {
  if (!cliPath || cliPath === 'TODO-CONFIRM') {
    return { ok: false, status: 'unavailable', output: null, error: 'DROPs cliPath is not configured' };
  }
  if (!fs.existsSync(cliPath) && !/^[a-zA-Z0-9_.-]+$/.test(cliPath)) {
    return { ok: false, status: 'unavailable', output: null, error: `DROPs cliPath not found: ${cliPath}` };
  }

  fs.mkdirSync(proposalDir, { recursive: true });
  const inputFile = path.join(proposalDir, 'input.json');
  const outputFile = path.join(proposalDir, 'drops-out.json');
  const scrubbed = scrubValue(inputPayload);
  fs.writeFileSync(inputFile, JSON.stringify(scrubbed, null, 2), 'utf8');

  const isJs = /\.js$/i.test(cliPath);
  const cmd = isJs ? process.execPath : cliPath;
  const args = isJs
    ? [cliPath, ...extraArgs, '-p', worktreeDir, '--mode', 'yolo', '--json', '--timeout', String(timeoutSeconds), `Fix finding from ${inputFile}`]
    : [...extraArgs, '-p', worktreeDir, '--mode', 'yolo', '--json', '--timeout', String(timeoutSeconds), `Fix finding from ${inputFile}`];

  return await new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    let child;
    try {
      child = spawn(cmd, args, {
        cwd: worktreeDir,
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      return resolve({ ok: false, status: 'unavailable', output: null, error: e.message });
    }

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child);
      setTimeout(() => finish(-1), 150);
    }, Math.max(50, timeoutSeconds * 1000));

    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (timedOut) {
        return resolve({ ok: false, status: 'failed_timeout', output: null, error: 'DROPs CLI timed out' });
      }
      if (code !== 0) {
        return resolve({ ok: false, status: 'failed', output: null, error: `DROPs CLI exited with code ${code}: ${(stderr || stdout).slice(0, 300)}` });
      }
      let parsed = null;
      try {
        const rawJson = fs.existsSync(outputFile) ? fs.readFileSync(outputFile, 'utf8') : stdout.trim();
        parsed = JSON.parse(rawJson);
      } catch {
        return resolve({ ok: false, status: 'failed', output: null, error: 'DROPs CLI produced missing or invalid JSON output' });
      }
      if (!parsed || typeof parsed !== 'object') {
        return resolve({ ok: false, status: 'failed', output: null, error: 'DROPs CLI JSON output is not an object' });
      }
      if (parsed.status === 'refused') {
        return resolve({ ok: false, status: 'refused', output: parsed, error: parsed.error || 'Refused by DROPs policy' });
      }
      if (parsed.status === 'failed') {
        return resolve({ ok: false, status: 'failed', output: parsed, error: parsed.error || 'DROPs failed' });
      }
      return resolve({ ok: true, status: 'proposed', output: parsed, error: null });
    };

    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('error', (err) => {
      if (err?.code === 'ENOENT') {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve({ ok: false, status: 'unavailable', output: null, error: `DROPs CLI not found: ${cliPath}` });
        }
        return;
      }
      stderr += String(err);
      finish(-1);
    });
    child.on('close', (code) => finish(code ?? -1));
  });
}

/**
 * Invoke DROPs CLI with at most 1 retry on transient failure (never retries refused/timeout/unavailable).
 * @param {Parameters<typeof invokeDropsOnce>[0]} opts
 */
async function invokeDrops(opts) {
  const first = await invokeDropsOnce(opts);
  if (first.ok || ['refused', 'failed_timeout', 'unavailable'].includes(first.status)) return first;
  return await invokeDropsOnce(opts);
}

module.exports = { mapping, invokeDrops, invokeDropsOnce };
