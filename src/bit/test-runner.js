// @ts-check
'use strict';

const { exec, execFile } = require('node:child_process');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

async function runNodeTests(cwd, files, timeoutMs = 120_000) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.DROPS_ACCEPTANCE_DIR;
  delete env.NODE_OPTIONS;
  if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
  // Node imports custom reporters through its module loader, which needs a file URL on Windows.
  const reporter = pathToFileURL(path.join(__dirname, 'node-test-reporter.cjs')).href;
  const args = ['--test', '--test-reporter', reporter, ...(files.length ? ['--', ...files] : [])];
  return await new Promise((resolve) => {
    execFile(process.execPath, args, { cwd, env, timeout: timeoutMs, windowsHide: true }, (error, stdout, stderr) => {
      let report;
      try { report = JSON.parse(stdout); } catch { /* no completed runner report */ }
      const summary = report?.counts;
      const exitCode = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
      const completed = (!error || (typeof error.code === 'number' && !error.killed && !error.signal))
        && ['tests', 'passed', 'failed', 'skipped', 'todo', 'cancelled']
          .every((key) => Number.isSafeInteger(summary?.[key]) && summary[key] >= 0);
      resolve({
        ran: true, completed, exitCode, source: 'node-test-events',
        passed: completed ? summary.passed : 0, failed: completed ? summary.failed : 0,
        skipped: completed ? summary.skipped + summary.todo : 0,
        cancelled: completed ? summary.cancelled : 0,
        output: completed
          ? [...(Array.isArray(report.failures) ? report.failures : []), JSON.stringify(summary)].join('\n')
          : String(stderr || error?.message || '').trim(),
      });
    });
  });
}

/**
 * Parse pass/fail counts from common test runner outputs (node --test TAP, jest, vitest, generic).
 * @param {string} output
 * @param {number} exitCode
 * @returns {{ passed: number, failed: number }}
 */
function parseTestCounts(output, exitCode) {
  const tapPass = output.match(/(?:#|ℹ)\s*pass\s+(\d+)/i);
  const tapFail = output.match(/(?:#|ℹ)\s*fail\s+(\d+)/i);
  if (tapPass || tapFail) {
    return { passed: Number(tapPass?.[1] || 0), failed: Number(tapFail?.[1] || 0) };
  }
  const okLines = (output.match(/^ok\s+\d+[^\r\n]*/gm) || []).filter((line) => !/#\s*(?:skip|todo)\b/i.test(line)).length;
  const notOkLines = (output.match(/^not ok\s+\d+/gm) || []).length;
  if (okLines || notOkLines) return { passed: okLines, failed: notOkLines };

  const jestPass = output.match(/Tests:\s+(?:(\d+)\s+failed,\s*)?(\d+)\s+passed/i);
  if (jestPass) return { passed: Number(jestPass[2] || 0), failed: Number(jestPass[1] || 0) };

  return exitCode === 0 ? { passed: 0, failed: 0 } : { passed: 0, failed: 1 };
}

/**
 * Run host.testCommand inside the isolated worktree directory.
 * @param {{ testCommand: string, cwd: string, timeoutMs?: number }} opts
 * @returns {Promise<{ ran: boolean, completed: boolean, source: string, passed: number, failed: number, cancelled?: number, skipped?: number, exitCode: number, output: string }>}
 */
async function runHostTests({ testCommand, cwd, timeoutMs = 120_000 }) {
  if (!testCommand || testCommand === 'TODO-CONFIRM') {
    return { ran: false, completed: false, source: 'reported-counts', passed: 0, failed: 0, exitCode: -1, output: 'No host.testCommand configured' };
  }
  const direct = /^node[ \t]+--test((?:[ \t]+[\w./-]+)*)[ \t]*$/.exec(testCommand.trim());
  if (direct) {
    const files = direct[1].trim().split(/[ \t]+/).filter(Boolean);
    if (files.every((file) => !file.startsWith('-'))) return runNodeTests(cwd, files, timeoutMs);
  }
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.DROPS_ACCEPTANCE_DIR;
  return await new Promise((resolve) => {
    exec(testCommand, { cwd, env, timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
      const output = `${stdout || ''}\n${stderr || ''}`.trim();
      const exitCode = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
      const counts = parseTestCounts(output, 0);
      const completed = (!err || (typeof err.code === 'number' && !err.killed && !err.signal))
        && counts.passed + counts.failed > 0;
      resolve({ ran: true, completed, source: 'reported-counts', ...counts, exitCode, output });
    });
  });
}

module.exports = { runHostTests, parseTestCounts, runNodeTests };
