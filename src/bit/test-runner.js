// @ts-check
'use strict';

const { exec } = require('child_process');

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
 * @returns {Promise<{ ran: boolean, passed: number, failed: number, exitCode: number, output: string }>}
 */
async function runHostTests({ testCommand, cwd, timeoutMs = 120_000 }) {
  if (!testCommand || testCommand === 'TODO-CONFIRM') {
    return { ran: false, passed: 0, failed: 0, exitCode: -1, output: 'No host.testCommand configured' };
  }
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return await new Promise((resolve) => {
    exec(testCommand, { cwd, env, timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
      const output = `${stdout || ''}\n${stderr || ''}`.trim();
      const exitCode = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
      const counts = parseTestCounts(output, exitCode);
      resolve({ ran: true, ...counts, exitCode, output });
    });
  });
}

module.exports = { runHostTests, parseTestCounts };
