// What DROPs remembers: rules, decisions, how a model did, and what a small context keeps.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');

const temp = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-memory-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };

test('a rule DROPs noticed never switches off what the user said; rules of two projects leave each other alone', (t) => {
  process.env.DROPS_LESSONS_FILE = path.join(temp(t), 'lessons.json');
  t.after(() => { delete process.env.DROPS_LESSONS_FILE; });
  const lessons = require('../src/main/lessons');
  const active = (projectDir) => lessons.selectForPrompt({ projectDir }).map((l) => l.text);
  const tabs = 'Always use tabs for indentation in python project files', noTabs = 'Do not use tabs for indentation in python project files';
  lessons.add(tabs, 'user', '', { pinned: true });
  for (const source of ['auto', 'auto', 'agent']) lessons.add(noTabs, source);
  assert.deepEqual(active(), [tabs]);
  assert.match(lessons.list().find((l) => l.text === noTabs).conflictNote, /The user said: Always use tabs/);
  lessons.add(noTabs, 'user');
  assert.deepEqual(active(), [noTabs], 'the user may change their mind');

  const run = 'Run database migrations before starting the server tests', never = 'Never run database migrations before starting the server tests';
  lessons.add(run, 'user', '', { projectDir: 'C:/one' });
  lessons.add(never, 'user', '', { projectDir: 'C:/two' });
  assert.ok(active('C:/one').includes(run) && !active('C:/one').includes(never));
  assert.ok(active('C:/two').includes(never) && !active('C:/two').includes(run));

  const commit = 'Write commit messages in English with a short summary', bangla = 'Do not write commit messages in English with a short summary';
  lessons.add(commit, 'user');
  lessons.add(bangla, 'user', '', { projectDir: 'C:/two' });
  assert.ok(active('C:/one').includes(commit), 'an exception for one project changes nothing elsewhere');
  assert.ok(!active('C:/two').includes(commit) && active('C:/two').includes(bangla));
});

test('a lesson noticed once does not switch off one that is in use; one the user switched off stays off', (t) => {
  process.env.DROPS_LESSONS_FILE = path.join(temp(t), 'lessons.json');
  t.after(() => { delete process.env.DROPS_LESSONS_FILE; });
  const lessons = require('../src/main/lessons');
  const yes = 'Restart the preview server after changing configuration files', no = 'Do not restart the preview server after changing configuration files';
  lessons.add(yes, 'agent');
  lessons.add(no, 'auto');
  assert.deepEqual(lessons.selectForPrompt().map((l) => l.text), [yes]);
  lessons.add(no, 'auto');
  assert.deepEqual(lessons.selectForPrompt().map((l) => l.text), [no], 'seen twice, it is in use');
  lessons.toggleDisable(no);
  lessons.add(no, 'auto');
  assert.equal(lessons.selectForPrompt().length, 0);
});

test('decisions: the ones about this request are shown, the rest is counted and named, numbers are never used twice', (t) => {
  const dir = temp(t), ledger = require('../src/main/decision-ledger');
  for (let i = 1; i <= 30; i++) ledger.recordDecision(dir, { title: i === 1 ? 'Database engine' : `Topic number ${i}`, context: '', chosen: i === 1 ? 'PostgreSQL, never SQLite' : `choice ${i}`, reasoning: 'r'.repeat(80), affectedFiles: [] });
  const shown = ledger.promptSection(dir, 1000, 'Add a table to the database');
  assert.match(shown, /ADR-001\] Database engine: PostgreSQL, never SQLite/);
  assert.match(shown, /ADR-030/);
  assert.match(shown, /\d+ more in \.drops\/decisions\.jsonl; read it before you change one of these: Topic/);
  assert.ok(shown.length <= 1000 && shown.endsWith('</engineering_decisions>'));
  const file = ledger.ledgerPath(dir);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^.*ADR-005.*$/m, '{broken'));
  assert.equal(ledger.recordDecision(dir, { title: 'Next', context: '', chosen: 'x', reasoning: '', affectedFiles: [] }).id, 'ADR-031');
});

test('a small context keeps the current step, the goal and the failing check, and says what is missing', () => {
  const { fitSections } = require('../src/main/provider-context');
  const sections = { 'active implementation plan': 'P'.repeat(3000), 'active step': 'Current Focus Step: write the parser', 'task plan': 'T'.repeat(2000), 'latest user goal': 'Latest user request: build a parser',
    'modified files': 'F'.repeat(900), 'unresolved issues': 'Unresolved issues:\n- npm test: 2 failed' };
  for (const room of [400, 800, 2000]) {
    const kept = fitSections(sections, room);
    for (const name of ['active step', 'latest user goal', 'unresolved issues']) assert.equal(kept.get(name), sections[name], `${name} at ${room}`);
    assert.match(kept.get('cut for space'), /active implementation plan|task plan/);
    assert.ok([...kept.values()].reduce((n, x) => n + x.length + 2, 0) <= room + 8, String(room));
  }
  assert.deepEqual(fitSections(sections, 9000), new Map(Object.entries(sections)), 'with room nothing changes');
});

test('the size of a model comes from its server, its name, or what the plain name stands for', () => {
  const { isCompactOrWeakModel: weak } = require('../src/main/agent-prompt'), { rememberSize } = require('../src/main/model-size');
  for (const id of ['ollama:llama3.2:latest', 'ollama:phi4-mini', 'cp:smollm2', 'ollama:tinyllama', 'ollama:gemma3', 'cp:smollm:135m']) assert.equal(weak(id), true, id);
  for (const id of ['ollama:qwen3-coder:480b', 'ollama:llama3.3', 'openrouter:mistral/mistral-large', 'gpt-5-mini', 'cp:my-model', 'cp:bonsai-2:27b-q2_0', 'gemini-3.6-flash']) assert.equal(weak(id), false, id);
  rememberSize('cp:my-model', '3.2B');
  assert.equal(weak('cp:my-model'), true);
  rememberSize('cp:big', '27B');
  assert.equal(weak('cp:big'), false);
});
