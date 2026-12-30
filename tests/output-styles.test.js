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

test('output-styles: the chosen style is saved, reaches the prompt, and a personal one is found', () => {
  const user = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-styles-user-')), store = require('../src/main/store');
  fs.mkdirSync(path.join(user, 'output-styles'));
  fs.writeFileSync(path.join(user, 'output-styles', 'mine.md'), 'Say it in one line.');
  const before = store.getSettings().outputStyle;
  try {
    store.setSettings({ outputStyle: 'mine' });
    assert.equal(store.getSettings().outputStyle, 'mine');
    const { AgentSession } = require('../src/main/agent');
    const s = new AgentSession({ id: 'st', title: 'S', projectDir: user, messages: [], turns: [], toolMeta: {}, usage: {} }, { send() {}, save() {}, getSettings: store.getSettings, userDataDir: user });
    assert.match(s.stableSystemPrompt('claude-haiku-4-5'), /# Output style \(mine\)\nSay it in one line\./);
    s.dispose();
  } finally { store.setSettings({ outputStyle: before }); }
});
