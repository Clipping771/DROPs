const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { listOutputStyles, resolveOutputStylePrompt } = require('../src/main/output-styles');

test('output-styles: lists built-ins and loads project custom styles', () => {
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-styles-proj-'));
  const dir = path.join(proj, '.drops', 'output-styles');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'terse-qa.md'), '---\nname: terse-qa\ndescription: QA style\n---\nAlways report PASS or FAIL first.');

  const list = listOutputStyles(proj, '');
  assert.ok(list.some((s) => s.name === 'default'));
  assert.ok(list.some((s) => s.name === 'concise'));
  assert.ok(list.some((s) => s.name === 'banglish'));
  assert.ok(list.some((s) => s.name === 'terse-qa' && s.source === 'project'));

  assert.equal(resolveOutputStylePrompt('default', proj), '');
  assert.match(resolveOutputStylePrompt('terse-qa', proj), /# Output style \(terse-qa\)\nAlways report PASS or FAIL first\./);
  assert.match(resolveOutputStylePrompt('concise', proj), /# Output style \(concise\)/);
});
