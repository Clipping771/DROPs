'use strict';
// In Full auto the owner said "virus delete koro". DROPs answered that it can do nothing outside the project, and never tried.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const cli = require('../src/cli'), { AgentSession } = require('../src/main/agent');

function setup(t, { mode = 'yolo', said = 'virus delete koro', ...more } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-out-')), root = path.join(base, 'project'), bad = path.join(base, 'home', 'apps', 'Updates'), trashed = [], asked = [];
  fs.mkdirSync(root); fs.mkdirSync(bad, { recursive: true }); fs.writeFileSync(path.join(bad, 'run.txt'), 'x');
  const agent = new AgentSession(cli.initSessionData({ project: root, mode, ...more }), { send: () => {}, save: () => {}, getSettings: () => ({ autoVerify: false }), getApiKey: () => null, getGeminiKey: () => null, getModelStats: () => ({}),
    trashItem: async (p) => { trashed.push(p); fs.rmSync(p, { recursive: true }); } });
  agent.data.mode = mode; agent.data.messages = [{ role: 'user', content: [{ type: 'text', text: said }] }]; Object.assign(agent.data, more);
  agent.askPermission = async (u) => { asked.push(u.name); return { decision: 'deny' }; };
  t.after(async () => { await agent.dispose(); fs.rmSync(base, { recursive: true, force: true }); });
  const run = /** @type {any} */ ({ edited: false, steps: 0, nudges: 0, verifiedAfterEdit: true, lastVerify: null, editedFiles: new Set(), diagErrors: new Map(), cross: { baseline: new Set(), before: [], gen: 0, checkedGen: -1, last: [] }, guard: new (require('../src/main/guards').LoopGuard)(3), verify: [] });
  const del = (p) => agent.runOne({ id: `d${Math.random()}`, name: 'delete_file', input: { path: p } }, agent.makeCtx({ at: Date.now(), files: {} }, new AbortController().signal), { model: agent.data.model, mode }, run);
  return { base, root, bad, trashed, asked, del, run };
}

test('Full auto deletes a folder outside the project when the user asked for it: to the Recycle Bin, without a question', async (t) => {
  const s = setup(t), r = await s.del(s.bad);
  assert.ok(!r.is_error, r.content); assert.match(String(r.content), /Recycle Bin/); assert.deepEqual(s.trashed.map((p) => path.basename(p)), ['Updates']);
  assert.equal(fs.existsSync(s.bad), false); assert.deepEqual(s.asked, []); assert.ok(!s.run.edited, 'nothing in the project changed');
});

test('nobody else can have it deleted: no request, a refusal, another mode, a job in the background', async (t) => {
  for (const o of [{ said: 'summarize notes.txt' }, { said: 'eta delete koro na' }, { said: "don't delete anything, only look" }, { mode: 'auto-edit' }, { isBackground: true }, { scheduleId: 's1' }]) {
    const s = setup(t, o), r = await s.del(s.bad);
    assert.ok(r.is_error, JSON.stringify(o)); assert.equal(fs.existsSync(s.bad), true); assert.deepEqual(s.trashed, []);
  }
});

test('the folders the PC and the user live in are never deleted, also not through a link', async (t) => {
  const s = setup(t), { refusal } = require('../src/main/outside-delete');
  const home = os.homedir(), win = process.platform === 'win32';
  for (const p of [path.parse(home).root, home, path.dirname(home), path.join(home, 'Documents'), path.join(home, '.ssh', 'id_rsa'), s.base, ...(win ? ['C:\\Windows\\System32\\drivers', 'C:\\Program Files\\App', `${home}\\AppData\\Local`, `${home}\\AppData\\Roaming\\Microsoft`, '\\\\server\\share\\x'] : ['/etc/hosts', '/usr/bin'])]) assert.ok(refusal(p, s.root), p);
  const link = path.join(s.base, 'home', 'apps', 'link'); fs.symlinkSync(s.bad, link, 'junction');
  assert.ok((await s.del(link)).is_error); assert.equal(fs.existsSync(path.join(s.bad, 'run.txt')), true); assert.deepEqual(s.trashed, []);
});
