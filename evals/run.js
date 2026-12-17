#!/usr/bin/env node
// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const TASKS_DIR = path.join(__dirname, 'tasks');
const RESULTS_DIR = path.join(__dirname, 'results');

function parseArgs(argv) {
  const opts = { limit: 0, task: '', model: '', timeout: 120, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--limit' && argv[i + 1]) opts.limit = Math.max(0, Number(argv[++i]) || 0);
    else if (a === '--task' && argv[i + 1]) opts.task = String(argv[++i]);
    else if (a === '--model' && argv[i + 1]) opts.model = String(argv[++i]);
    else if (a === '--timeout' && argv[i + 1]) opts.timeout = Math.max(5, Number(argv[++i]) || 120);
    else if (a === '--dry-run') opts.dryRun = true;
  }
  return opts;
}

function loadTasks(tasksDir = TASKS_DIR, filterId = '') {
  if (!fs.existsSync(tasksDir)) return [];
  return fs.readdirSync(tasksDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && (!filterId || d.name === filterId))
    .map((d) => {
      const dir = path.join(tasksDir, d.name);
      const meta = JSON.parse(fs.readFileSync(path.join(dir, 'task.json'), 'utf8'));
      return { id: d.name, dir, repoDir: path.join(dir, 'repo'), ...meta };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}

function evaluateTaskChecks(workDir, task) {
  const failures = [];
  let checkExitCode = 0;

  if (task.check) {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(task.check, { cwd: workDir, env, shell: true, encoding: 'utf8', timeout: 30_000 });
    checkExitCode = r.status ?? 1;
    if (checkExitCode !== 0) {
      failures.push(`Check exited ${checkExitCode}: ${(r.stderr || r.stdout || '').trim().slice(0, 300)}`);
    }
  }
  for (const rel of task.filesExist || []) {
    if (!fs.existsSync(path.join(workDir, rel))) {
      failures.push(`Missing expected file: ${rel}`);
    }
  }
  for (const [rel, needle] of Object.entries(task.fileContains || {})) {
    const abs = path.join(workDir, rel);
    const body = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
    if (!body.includes(needle)) failures.push(`Expected "${needle}" in ${rel}`);
  }
  for (const [rel, needle] of Object.entries(task.fileNotContains || {})) {
    const abs = path.join(workDir, rel);
    const body = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
    if (body.includes(needle)) failures.push(`Forbidden "${needle}" still present in ${rel}`);
  }

  return { passed: failures.length === 0, checkExitCode, failures };
}

function runHeadlessCli(workDir, task, opts) {
  const args = [
    path.join(ROOT, 'src', 'cli.js'),
    '-p', workDir,
    '--mode', 'yolo',
    '--json',
    '--timeout', String(opts.timeout),
  ];
  if (opts.model) args.push('--model', opts.model);
  args.push(task.prompt);

  const t0 = Date.now();
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, args, {
    cwd: ROOT,
    env,
    encoding: 'utf8',
    timeout: (opts.timeout + 15) * 1000,
    maxBuffer: 4 * 1024 * 1024,
  });
  const durationMs = Date.now() - t0;
  let parsed = null;
  try {
    const raw = String(r.stdout || '').trim();
    const idx = raw.indexOf('{');
    if (idx >= 0) parsed = JSON.parse(raw.slice(idx));
  } catch { /* non-JSON error output */ }

  const u = parsed?.usage || {};
  const tokens = {
    input: Number(u.input) || 0,
    output: Number(u.output) || 0,
    cacheRead: Number(u.cacheRead) || 0,
    cacheWrite: Number(u.cacheWrite) || 0,
    total: (Number(u.input) || 0) + (Number(u.output) || 0),
  };
  return {
    cliExitCode: r.status ?? 1,
    durationMs,
    tokens,
    cost: Number(u.cost) || 0,
    error: parsed?.errors?.[0] || (r.status !== 0 ? String(r.stderr || '').trim().slice(0, 300) : ''),
  };
}

function shortCommit() {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim() || 'nogit';
  } catch {
    return 'nogit';
  }
}

function summarizeResults(results, meta = {}) {
  const total = results.length;
  const passed = results.filter((r) => r.passed).length;
  const totalMs = results.reduce((s, r) => s + (r.durationMs || 0), 0);
  const totalTokens = results.reduce((s, r) => s + (r.tokens?.total || 0), 0);
  const totalCost = results.reduce((s, r) => s + (r.cost || 0), 0);
  return {
    ...meta,
    score: `${passed}/${total}`,
    passed,
    total,
    passRate: total ? Number(((passed / total) * 100).toFixed(1)) : 0,
    totalDurationMs: totalMs,
    totalTokens,
    totalCost: Number(totalCost.toFixed(6)),
    results,
  };
}

function formatMarkdown(summary) {
  const lines = [
    `# DROPs Eval Report (${summary.date})`,
    '',
    `- **Commit:** \`${summary.commit}\``,
    `- **Mode:** ${summary.dryRun ? 'dry-run (fixture check only)' : `headless CLI (${summary.model || 'auto'})`}`,
    `- **Score:** **${summary.score}** (${summary.passRate}%)`,
    `- **Total Time:** ${(summary.totalDurationMs / 1000).toFixed(1)}s`,
    `- **Total Tokens:** ${summary.totalTokens}`,
    '',
    '| Task | Category | Result | Time (s) | Tokens | Notes |',
    '| --- | --- | --- | ---: | ---: | --- |',
  ];
  for (const r of summary.results) {
    const note = r.passed ? 'ok' : (r.error || r.failures?.[0] || 'failed').replace(/\|/g, '/').replace(/\s+/g, ' ').slice(0, 90);
    lines.push(`| \`${r.id}\` | ${r.category} | ${r.passed ? 'PASS' : 'FAIL'} | ${(r.durationMs / 1000).toFixed(1)} | ${r.tokens?.total || 0} | ${note} |`);
  }
  return lines.join('\n') + '\n';
}

function saveResults(summary, outDir = RESULTS_DIR) {
  fs.mkdirSync(outDir, { recursive: true });
  const base = `${summary.date}_${summary.commit}${summary.dryRun ? '_dryrun' : ''}`;
  const jsonPath = path.join(outDir, `${base}.json`);
  const mdPath = path.join(outDir, `${base}.md`);
  fs.writeFileSync(jsonPath, JSON.stringify(summary, null, 2) + '\n');
  fs.writeFileSync(mdPath, formatMarkdown(summary));
  return { jsonPath, mdPath };
}

function runSuite(opts = parseArgs(process.argv.slice(2))) {
  const all = loadTasks(TASKS_DIR, opts.task);
  const tasks = opts.limit > 0 ? all.slice(0, opts.limit) : all;
  const results = [];

  for (const task of tasks) {
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), `drops-eval-${task.id}-`));
    try {
      fs.cpSync(task.repoDir, workDir, { recursive: true });
      const cliRes = opts.dryRun
        ? { cliExitCode: 0, durationMs: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, cost: 0, error: '' }
        : runHeadlessCli(workDir, task, opts);
      const tCheck0 = Date.now();
      const checkRes = evaluateTaskChecks(workDir, task);
      const durationMs = cliRes.durationMs + (opts.dryRun ? Date.now() - tCheck0 : 0);
      const row = {
        id: task.id,
        category: task.category,
        passed: checkRes.passed,
        cliExitCode: cliRes.cliExitCode,
        checkExitCode: checkRes.checkExitCode,
        durationMs,
        tokens: cliRes.tokens,
        cost: cliRes.cost,
        error: cliRes.error,
        failures: checkRes.failures,
      };
      results.push(row);
      console.log(`${row.passed ? 'PASS' : 'FAIL'} ${row.id} (${(row.durationMs / 1000).toFixed(1)}s, ${row.tokens.total} tok)`);
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  }

  const date = new Date().toISOString().slice(0, 10);
  const summary = summarizeResults(results, { date, commit: shortCommit(), model: opts.model || 'auto', dryRun: opts.dryRun });
  const saved = saveResults(summary);
  console.log(`\nScore: ${summary.score} (${summary.passRate}%) | Time: ${(summary.totalDurationMs / 1000).toFixed(1)}s | Tokens: ${summary.totalTokens}`);
  console.log(`Saved: ${saved.jsonPath}`);
  return summary;
}

if (require.main === module) {
  const summary = runSuite();
  process.exitCode = summary.passed === summary.total ? 0 : 1;
}

module.exports = { parseArgs, loadTasks, evaluateTaskChecks, summarizeResults, formatMarkdown, saveResults, runSuite };
