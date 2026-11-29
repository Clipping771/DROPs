// @ts-check
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('Lessons v3: negation/conflict detection, scoping, expiry, attribution, pin/disable, export/import', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-lv3-'));
  const prev = process.env.DROPS_LESSONS_FILE;
  process.env.DROPS_LESSONS_FILE = path.join(dir, 'lessons.json');
  delete require.cache[require.resolve('../src/main/lessons')];
  const lessons = require('../src/main/lessons');

  try {
    // 1. Negation must NOT merge and MUST supersede conflicting rule
    lessons.add('Always use console.log for debugging endpoints.', 'agent');
    lessons.add('Never use console.log for debugging endpoints.', 'agent');
    const all1 = lessons.list();
    assert.equal(all1.length, 2, 'opposite polarity lessons must not merge');
    const oldRule = all1.find((l) => l.text.startsWith('Always'));
    const newRule = all1.find((l) => l.text.startsWith('Never'));
    assert.equal(oldRule?.disabled, true, 'older conflicting rule is disabled');
    assert.equal(newRule?.active, true);

    // 2. Project scoping
    lessons.add('In project A always run build-a before deploy.', 'agent', '', { scope: 'project', projectDir: '/projA' });
    const selB = lessons.selectForPrompt({ projectDir: '/projB', query: 'deploy' });
    assert.ok(!selB.some((l) => l.text.includes('build-a')), 'project-scoped lesson stays out of other projects');

    // 3. 7-day expiry on auto-inferred missing tool
    const autoMissing = lessons.add('`rg` is not installed in the shell; do not rely on it.', 'auto');
    assert.ok(autoMissing.expiresAt && autoMissing.expiresAt > Date.now());
    assert.equal(lessons.isActive({ ...autoMissing, count: 2, expiresAt: Date.now() - 1000 }), false);

    // 4. Expanded auto-learning + transient network guard
    assert.equal(lessons.fromToolResult('shell', {}, 'ECONNRESET network glitch', false), null);
    assert.match(lessons.fromToolResult('shell', {}, 'UnicodeEncodeError: cp1252 codec', false) || '', /UTF-8/i);
    assert.match(lessons.fromToolResult('shell', {}, 'EACCES: permission denied /root/x', false) || '', /permissions/i);
    assert.ok(lessons.fromUserCorrection("Don't edit package-lock.json directly during builds."));

    // 5. Per-lesson attribution (unrelated lesson not blamed)
    lessons.add('Keep Python virtualenvs inside .venv folder.', 'agent', 'python');
    lessons.recordOutcome(['Keep Python virtualenvs inside .venv folder.'], { helped: false, errorText: 'TypeError in react.tsx', usedTools: ['edit_file'] });
    const pyRule = lessons.list().find((l) => l.text.includes('.venv'));
    assert.equal(pyRule?.ignoredCount, 0, 'unrelated lesson should not be penalized');

    // 6. Pin, disable, export, import
    lessons.togglePin(newRule.text);
    assert.equal(lessons.list().find((l) => l.text === newRule.text)?.pinned, true);
    lessons.toggleDisable(newRule.text);
    assert.equal(lessons.list().find((l) => l.text === newRule.text)?.disabled, true);
    const exported = lessons.exportLessons();
    assert.ok(exported.includes('Never use console.log'));
    const imp = lessons.importLessons(exported);
    assert.ok(imp.added >= 1);
  } finally {
    if (prev === undefined) delete process.env.DROPS_LESSONS_FILE;
    else process.env.DROPS_LESSONS_FILE = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
