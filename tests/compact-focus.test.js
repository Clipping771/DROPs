const { test } = require('node:test');
const assert = require('node:assert/strict');
const providers = require('../src/main/providers');
const { compactSession } = require('../src/main/agent-compaction');

test('/compact focus: passes compactFocus into compaction summary prompt', async () => {
  const realComplete = providers.complete;
  const prompts = [];
  providers.complete = async (opts) => { prompts.push(opts.prompt); return 'Compacted summary'; };
  try {
    const session = {
      data: {
        id: 's-cf',
        messages: [
          { role: 'user', content: [{ type: 'text', text: 'u1' }] },
          { role: 'assistant', content: [{ type: 'text', text: 'a1' }] },
          { role: 'user', content: [{ type: 'text', text: 'u2' }] },
          { role: 'assistant', content: [{ type: 'text', text: 'a2' }] },
          { role: 'user', content: [{ type: 'text', text: 'u3' }] },
          { role: 'assistant', content: [{ type: 'text', text: 'a3' }] },
        ],
        archive: [],
        compactions: [],
        turns: [{ msgIndex: 0, text: 'u1' }, { msgIndex: 2, text: 'u2' }, { msgIndex: 4, text: 'u3' }],
        todos: [],
        usage: {},
      },
      deps: {},
      settings: () => ({}),
      emit: () => {},
      save: () => {},
      accountSubUsage: () => {},
      trackModelRequest: (_label, fn) => fn(() => {}),
    };
    const ok = await compactSession(session, { model: 'claude-sonnet-4-6', compactFocus: 'keep auth token expiry bug' }, new AbortController().signal, 'manual');
    assert.equal(ok, true);
    assert.match(prompts[0], /<user_focus>\nThe user asks to keep above all: keep auth token expiry bug\n<\/user_focus>/);
  } finally {
    providers.complete = realComplete;
  }
});

// In a real run of eight files every packing was followed by reading all of them again, which filled the window again:
// eight packings in twenty minutes, one file read fourteen times.
test('inside a running task the names of the changed files are copied from the disk into what stays', async (t) => {
  const fs = require('node:fs'), path = require('node:path'), dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'drops-names-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const put = (name, text) => { fs.writeFileSync(path.join(dir, name), text); return path.join(dir, name); };
  const car = put('car.js', "export class Car {\n  constructor(scene, type) {\n    this.scene = scene; this.speed = 0;\n  }\n  drive(dt, input = {}) {\n    if (input.up) { this.speed += dt; }\n    for (const w of this.wheels()) { w.turn(dt); }\n  }\n}\nexport const MAX = 40;\nexport function nearest(cars, pos) {\n  return cars[0];\n}\n");
  const page = put('index.html', '<div id="hud"></div><script type="module" src="car.js"></script>'), text = put('notes.md', '# no code');
  const say = (role, words) => ({ role, content: [{ type: 'text', text: words }] });
  const make = (files) => ({ data: { id: 's-names', projectDir: dir, messages: [say('user', 'Build the game'), ...Array.from({ length: 16 }, (_, i) => say(i % 2 ? 'user' : 'assistant', `step ${i}`))], archive: [], compactions: [], turns: [{ msgIndex: 0, text: 'Build the game', files: Object.fromEntries(files.map((f) => [f, null])) }], todos: [], usage: {} },
    deps: {}, settings: () => ({}), emit() {}, save() {}, accountSubUsage() {}, trackModelRequest: (_label, fn) => fn(() => {}) });
  const real = providers.complete; providers.complete = async () => 'Summary.'; t.after(() => { providers.complete = real; });
  const pack = async (files) => { const s = make(files); assert.equal(await compactSession(s, { model: 'claude-sonnet-4-6' }, new AbortController().signal, 'auto', { inTurn: true }), true); return s.data.messages[0].content[0].text; };
  const kept = await pack([car, page, text]);
  for (const line of ['car.js (', 'export class Car :1', 'has: scene speed', 'constructor(scene, type) :2', 'drive(dt, input = {}) :5', 'export const MAX', 'export function nearest(cars, pos) :11', 'ids: hud']) assert.ok(kept.includes(line), `${line} is missing in:\n${kept}`);
  assert.ok(!/\b(?:if|for)\(.*:\d/.test(kept) && !kept.includes('notes.md'));
  assert.ok(!(await pack([car])).includes('Names in the files'), 'one file needs no map');
  const { changedOutline } = require('../src/main/code-outline');
  // After "continue" the files of the same request still belong to the work; those of an earlier request do not.
  const later = changedOutline({ projectDir: dir, lastUserGoal: { at: 5 }, turns: [{ at: 2, files: { [text]: null } }, { at: 5, files: { [car]: null, [page]: null } }, { at: 9, files: {} }] }); assert.ok(later.includes('drive(') && later.includes('ids: hud'));
  assert.equal(changedOutline({ projectDir: dir, lastUserGoal: { at: 9 }, turns: [{ at: 5, files: { [car]: null, [page]: null } }, { at: 9, files: {} }] }), '');
  const big = put('big.js', Array.from({ length: 3000 }, (_, i) => `export function name${i}(a, b) {}`).join('\n'));
  const all = changedOutline({ projectDir: dir, turns: [{ files: { [big]: null, [car]: null } }] }); assert.ok(all.length < 10_000 && /more names/.test(all) && all.includes('drive('), 'a huge file takes no room from the others');
});
