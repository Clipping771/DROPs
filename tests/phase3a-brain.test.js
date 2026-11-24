// Phase 3A tests: Contextual & utility-scored lessons, Diff-Taste distillation,
// Skill synthesis candidates, and Plain-English Living Contracts.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('lessons v2: contextual ranking, causal utility scoring, and skill synthesis candidates', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-lessons-v2-'));
  const proj = path.join(dir, 'ts-app');
  fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, 'package.json'), JSON.stringify({ name: 'demo', devDependencies: { typescript: '^7.0.0' } }));
  fs.writeFileSync(path.join(proj, 'tsconfig.json'), '{}');

  const prev = process.env.DROPS_LESSONS_FILE;
  process.env.DROPS_LESSONS_FILE = path.join(dir, 'lessons.json');
  try {
    const lessons = require('../src/main/lessons');
    lessons.add('Always run pytest -q inside virtualenv before committing python changes.', 'agent', 'python');
    lessons.add('Run npm run typecheck after editing TypeScript files to catch signature mismatches.', 'agent', 'typescript');
    lessons.add('Check tsconfig.json paths before moving files.', 'agent', 'typescript');

    // Contextual selection prioritizes TypeScript lessons for a TypeScript project
    const selected = lessons.selectForPrompt({ projectDir: proj, query: 'fix typescript typecheck error' });
    assert.ok(selected[0].text.includes('typecheck'));

    // Causal utility scoring: helped boosts, repeated ignored flags lowUtility
    lessons.recordOutcome([selected[0].text], { helped: true });
    for (let i = 0; i < 5; i++) {
      lessons.recordOutcome(['Always run pytest -q inside virtualenv before committing python changes.'], { helped: false });
    }
    const listed = lessons.list();
    const py = listed.find((l) => l.text.includes('pytest'));
    assert.equal(py.lowUtility, true, 'ignored lesson with 0 helpedCount is marked lowUtility');

    // Skill synthesis candidate after 3+ occurrences
    lessons.add('Run npm run typecheck after editing TypeScript files to catch signature mismatches.', 'agent');
    lessons.add('Run npm run typecheck after editing TypeScript files to catch signature mismatches.', 'agent');
    const cands = lessons.skillCandidates(3);
    assert.ok(cands.some((c) => c.text.includes('typecheck')));
  } finally {
    if (prev === undefined) delete process.env.DROPS_LESSONS_FILE;
    else process.env.DROPS_LESSONS_FILE = prev;
  }
});

test('lessons v2: diff-taste distillation learns style preferences from hunk accept/reject decisions', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-taste-'));
  const prev = process.env.DROPS_LESSONS_FILE;
  process.env.DROPS_LESSONS_FILE = path.join(dir, 'lessons.json');
  try {
    const lessons = require('../src/main/lessons');
    const debugHunk = {
      lines: [
        { type: 'add', text: '  console.log("debug value:", x);' },
      ],
    };
    // User rejects debug console.log hunks 3 times
    lessons.recordDiffDecision({ rel: 'src/app.js', action: 'reject', hunk: debugHunk });
    lessons.recordDiffDecision({ rel: 'src/api.js', action: 'reject', hunk: debugHunk });
    lessons.recordDiffDecision({ rel: 'src/util.js', action: 'reject', hunk: debugHunk });

    const rules = lessons.tasteRules();
    const debugRule = rules.find((r) => r.id === 'debug_logs');
    assert.ok(debugRule, 'debug_logs preference should be distilled after 3 consistent rejections');
    assert.equal(debugRule.confidence, 100);
    const prompt = lessons.promptSection();
    assert.match(prompt, /Learned coding style/);
    assert.match(prompt, /Avoid leaving debug console\.log/);
  } finally {
    if (prev === undefined) delete process.env.DROPS_LESSONS_FILE;
    else process.env.DROPS_LESSONS_FILE = prev;
  }
});

test('contracts: parses plain-English Living Contracts from DROPs.md and flags violations', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-contracts-'));
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'DROPs.md'), [
    '# Project Notes',
    '',
    '## Living Contracts',
    '- Never return raw err.stack in API responses.',
    '- Never use innerHTML or eval in source files.',
    '- Avoid leaving console.log in src files.',
    '- Every JS file must match /use strict|@ts-check/.',
    '- Custom rule: forbid /TODO_BLOCKER/',
  ].join('\n'));

  fs.writeFileSync(path.join(dir, 'src', 'bad.js'), [
    'function handler(req, res, err) {',
    '  console.log("debug");',
    '  document.body.innerHTML = req.query.q;',
    '  // TODO_BLOCKER',
    '  return res.json({ error: err.stack });',
    '}',
  ].join('\n'));

  fs.writeFileSync(path.join(dir, 'src', 'good.js'), [
    '// @ts-check',
    'function safeHandler(req, res) {',
    '  return res.json({ ok: true });',
    '}',
  ].join('\n'));

  const contracts = require('../src/main/contracts');
  const parsed = contracts.parseContracts(dir);
  assert.equal(parsed.length, 5);

  const badRes = contracts.verifyFiles(dir, ['src/bad.js']);
  assert.equal(badRes.failed, 5);
  assert.ok(badRes.violations.some((v) => v.kind === 'no_raw_stack_trace'));
  assert.ok(badRes.violations.some((v) => v.kind === 'no_unsafe_dom_eval'));
  assert.ok(badRes.violations.some((v) => v.kind === 'no_console_log'));
  assert.ok(badRes.violations.some((v) => v.kind === 'regex-require'));
  assert.ok(badRes.violations.some((v) => v.kind === 'regex-forbid'));
  assert.match(contracts.formatViolations(badRes), /Living Contract VIOLATION/);

  const goodRes = contracts.verifyFiles(dir, ['src/good.js']);
  assert.equal(goodRes.failed, 0);
  assert.equal(goodRes.violations.length, 0);

  const prompt = contracts.promptSection(dir);
  assert.match(prompt, /Living Project Contracts/);
  assert.match(prompt, /\[auto-enforced\]/);
});
