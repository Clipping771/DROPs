// @ts-check
'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { scrubAgentEnv } = require('./security');
const { scrubText } = require('./scrub');
const { withCapturedStdio } = require('./subprocess');

function verificationEnv() {
  const env = scrubAgentEnv();
  for (const key of Object.keys(env)) {
    if (/^(?:DROPS_|H2O_|NODE_TEST_CONTEXT$|NODE_OPTIONS$|NODE_PATH$|ELECTRON_RUN_AS_NODE$|DATABASE_URL$|REDIS_URL$)|(?:^|_)DSN$/i.test(key)) {
      delete env[key];
    }
  }
  return env;
}

async function runNodeTests(cwd, files, timeoutMs = TEST_TIMEOUT_MS, signal = undefined) {
  const env = verificationEnv();
  if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
  // Node imports custom reporters through its module loader, which needs a file URL on Windows.
  const reporter = pathToFileURL(path.join(__dirname, 'node-test-reporter.cjs')).href;
  const args = ['--test', '--test-reporter', reporter, ...(files.length ? ['--', ...files] : [])];
  const { completed: exited, exitCode, stdout, stderr } = await captureTestProcess(process.execPath, args, { cwd, env, timeoutMs, signal });
  let report;
  try { report = JSON.parse(stdout); } catch { /* no completed runner report */ }
  const summary = report?.counts;
  const completed = exited && ['tests', 'passed', 'failed', 'skipped', 'todo', 'cancelled']
    .every((key) => Number.isSafeInteger(summary?.[key]) && summary[key] >= 0);
  return {
    ran: true, completed, exitCode, source: 'node-test-events',
    passed: completed ? summary.passed : 0, failed: completed ? summary.failed : 0,
    skipped: completed ? summary.skipped + summary.todo : 0,
    skippedNames: completed && Array.isArray(report.skipped) ? report.skipped.map(scrubText) : [],
    cancelled: completed ? summary.cancelled : 0,
    output: completed
      ? [...(Array.isArray(report.failures) ? report.failures : []), JSON.stringify(summary)].join('\n')
      : String(stderr || '').trim(),
  };
}

const TEST_TIMEOUT_MS = 8 * 60_000;
const TEST_MAX_BUFFER = 16 * 1024 * 1024;

/**
 * Capture local verification with an overall deadline and bounded output. Stop descendants too:
 * npm and several test runners spawn children that outlive a terminated command shell.
 */
function captureTestProcess(command, args, { cwd, env = verificationEnv(), timeoutMs, signal = undefined, shell = false, maxBuffer = TEST_MAX_BUFFER }) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ exitCode: 1, completed: false, stdout: '', stderr: String(signal.reason) });
      return;
    }
    const child = withCapturedStdio((stdio) => spawn(command, args, {
      cwd, env, shell, detached: process.platform !== 'win32', windowsHide: true, stdio,
    }), ['ignore', 'pipe', 'pipe']);
    let stdout = '', stderr = '', bytes = 0, stopped = false, done = false, killTimer;
    const stop = (reason) => {
      if (stopped || done) return;
      stopped = true;
      stderr += `\n${reason}`;
      require('./drops-adapter').killProcessTree(child);
      killTimer = setTimeout(() => finish(1, false), 1000);
    };
    const abort = () => stop(signal.reason || 'Verification cancelled');
    const deadline = setTimeout(() => stop(`Verification exceeded ${timeoutMs} ms`), timeoutMs);
    function finish(code, completed) {
      if (done) return;
      done = true;
      clearTimeout(deadline);
      clearTimeout(killTimer);
      signal?.removeEventListener('abort', abort);
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({ exitCode: code ?? 1, completed: completed && !stopped, stdout, stderr });
    }
    const capture = (data, isError) => {
      if (stopped) return;
      bytes += Buffer.byteLength(data);
      if (bytes > maxBuffer) return stop('Verification exceeded its output limit');
      if (isError) stderr += data;
      else stdout += data;
    };
    child.stdout.setEncoding('utf8').on('data', (data) => capture(data, false));
    child.stderr.setEncoding('utf8').on('data', (data) => capture(data, true));
    child.once('error', (error) => { stderr += String(error); finish(1, false); });
    child.once('close', (code, killedBy) => finish(code, !killedBy && code !== null));
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
  });
}

/**
 * Parse completed test summaries, including cases that did not execute.
 * @param {string} output
 * @param {number} exitCode
 * @returns {{ passed: number, failed: number, skipped?: number, cancelled?: number }}
 */
function parseTestCounts(output, exitCode) {
  const tapPass = output.match(/^(?:#|ℹ)[ \t]*pass[ \t]+(\d+)\s*$/im);
  const tapFail = output.match(/^(?:#|ℹ)[ \t]*fail[ \t]+(\d+)\s*$/im);
  if (tapPass || tapFail) {
    const count = (label) => [...output.matchAll(new RegExp(`^(?:#|ℹ)[ \\t]*${label}[ \\t]+(\\d+)[ \\t\\r]*$`, 'gim'))]
      .reduce((sum, match) => sum + Number(match[1]), 0);
    const skipped = count('skipped') + count('todo');
    const cancelled = count('cancelled');
    return { passed: count('pass'), failed: count('fail'),
      ...(skipped ? { skipped } : {}), ...(cancelled ? { cancelled } : {}) };
  }
  const tapCases = output.match(/^(?:not )?ok[ \t]+\d+[^\r\n]*/gm) || [];
  if (tapCases.length) {
    const executed = tapCases.filter((line) => !/#\s*(?:skip|todo)\b/i.test(line));
    const failed = executed.filter((line) => line.startsWith('not ok')).length;
    const skipped = tapCases.length - executed.length;
    return { passed: executed.length - failed, failed, ...(skipped ? { skipped } : {}) };
  }

  const groups = output.match(/^test result: (?:ok|FAILED)\. .+$/gm);
  const finalSummary = output.match(/^[ \t]*Tests:[ \t]+.*\b\d+[ \t]+total[ \t]*$/im)?.[0] ||
    output.match(/^(?:=+[ \t]*)?(?:\d+[ \t]+(?:passed|failed|errors?|skipped|xfailed|xpassed|deselected|warnings?)(?:, |[ \t]+))+in[ \t]+[\d.]+s\b.*$/im)?.[0];
  if (groups?.length || finalSummary) {
    const summaries = groups || [finalSummary];
    const count = (label) => summaries.reduce((n, line) =>
      n + Number(line.match(new RegExp(`\\b(\\d+)\\s+(?:${label})\\b`, 'i'))?.[1] || 0), 0);
    const failed = count('failed') + count('errors?') + count('xpassed');
    const skipped = count('skipped') + count('ignored') + count('xfailed') + count('deselected') + count('todo');
    return { passed: count('passed'), failed, ...(skipped ? { skipped } : {}) };
  }

  return exitCode === 0 ? { passed: 0, failed: 0 } : { passed: 0, failed: 1 };
}

/**
 * Run host.testCommand inside the isolated worktree directory.
 * @param {{ testCommand: string, cwd: string, timeoutMs?: number, signal?: AbortSignal }} opts
 * @returns {Promise<{ ran: boolean, completed: boolean, source: string, passed: number, failed: number, cancelled?: number, skipped?: number, skippedNames?: string[], exitCode: number, output: string }>}
 */
async function runHostTests({ testCommand, cwd, timeoutMs = TEST_TIMEOUT_MS, signal = undefined }) {
  if (!testCommand || testCommand === 'TODO-CONFIRM') {
    return { ran: false, completed: false, source: 'reported-counts', passed: 0, failed: 0, exitCode: -1, output: 'No host.testCommand configured' };
  }
  const direct = /^node[ \t]+--test((?:[ \t]+[\w./-]+)*)[ \t]*$/.exec(testCommand.trim());
  if (direct) {
    const files = direct[1].trim().split(/[ \t]+/).filter(Boolean);
    if (files.every((file) => !file.startsWith('-'))) return runNodeTests(cwd, files, timeoutMs, signal);
  }
  const result = await captureTestProcess(testCommand, [], { cwd, timeoutMs, signal, shell: true });
  const output = `${result.stdout}\n${result.stderr}`.trim();
  const counts = parseTestCounts(output, 0);
  const completed = result.completed && counts.passed + counts.failed > 0;
  const skippedNames = counts.skipped ? [...output.matchAll(/^(?:not )?ok[ \t]+\d+[ \t]+-[ \t]+([^\r\n]+?)[ \t]+#[ \t]*(?:skip|todo)\b/gim)]
    .slice(0, 8).map((match) => scrubText(match[1].slice(0, 120))) : [];
  return { ran: true, completed, source: 'reported-counts', ...counts, skippedNames, exitCode: result.exitCode, output };
}

module.exports = { captureTestProcess, runHostTests, parseTestCounts, runNodeTests, verificationEnv };
