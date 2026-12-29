// A message to the phone while the user is away, and a command typed into the terminal of the user.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.APPDATA = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-phone-'));
const phone = require('../src/main/phone');
const terminal = require('../src/main/user-terminal');
const { authorize } = require('../src/main/agent-tool-exec');

test('the phone hears only while the user is away, without a word of the work, and not all the time', async () => {
  const sent = []; let idle = 0, now = 1_000_000, address = 'https://ntfy.sh/my-long-secret';
  const tell = phone.teller({ address: () => address, idleSeconds: () => idle, now: () => now, fetchIt: async (url, o) => { sent.push([url, o.body, o.redirect]); return { ok: true, status: 200 }; } });
  assert.equal((await tell('done')).skipped, true, 'somebody is at the computer');
  idle = 500;
  assert.equal((await tell('done')).ok, true);
  assert.deepEqual(sent[0], ['https://ntfy.sh/my-long-secret', 'DROPs has finished a task.', 'error']);
  assert.equal((await tell('done')).skipped, true, 'one a minute');
  assert.equal((await tell('answer')).ok, true, 'a question does not wait');
  assert.equal((await tell('answer')).skipped, true);
  now += 61_000;
  assert.equal((await tell('done')).ok, true);
  address = '';
  now += 61_000;
  assert.equal((await tell('done')).skipped, true, 'no address, nothing is sent');
  assert.equal(sent.length, 3);
  let body = ''; await phone.send('https://discord.com/api/webhooks/1/x', 'Hi', async (_u, o) => { body = o.body; return { ok: true }; });
  assert.deepEqual(JSON.parse(body), { text: 'Hi', content: 'Hi' });
  assert.match((await phone.send('https://ntfy.sh/x-y', 'Hi', async () => ({ ok: false, status: 429 }))).error, /429/);
});

test('only a safe address can be saved', () => {
  const store = require('../src/main/store');
  for (const bad of ['http://ntfy.sh/a', 'https://ntfy.sh', 'https://me:pw@ntfy.sh/a', 'https://localhost/a', 'https://192.168.1.5/a', 'https://[::1]/a', 'ntfy', 'file:///c:/x']) {
    assert.equal(phone.addressOf(bad), '', bad);
    assert.throws(() => store.setSettings({ phoneAddress: bad }), /phone address/, bad);
  }
  store.setSettings({ phoneAddress: 'https://ntfy.sh/a-name' });
  assert.equal(store.getSettings().phoneAddress, 'https://ntfy.sh/a-name');
  store.setSettings({ phoneAddress: '' });
});

function session(list, { mode = 'yolo', answer = 'allow', ...more } = {}) {
  const asked = [], ends = [];
  const s = { data: { mode, projectDir: process.cwd(), ...more.data }, deps: { userTerminals: () => list() }, procs: { sandbox: more.sandbox || null }, approvedCommands: new Set(), alwaysAllow: new Set(),
    isSpecLocked: () => false, settings: () => ({}), commandRules: () => ({ allow: [], deny: require('../src/main/shell').parseRules('git push*') }), emit: (type, p) => ends.push({ type, ...p }),
    askPermission: async (_u, p) => { asked.push(p.summary); return { decision: answer }; } };
  const use = (input) => { const u = { id: 'x', name: 'user_terminal', input }; return terminal.run(s, { u, meta: {}, ctx: { signal: null }, run: {}, fail: (m) => ({ refused: m }) }, authorize); };
  return { use, asked };
}
const said = (r) => r.refused || r.content || r;

test('a command goes through the same gate as every other one, and only into a waiting shell', async () => {
  const PROMPT = process.platform === 'win32' ? 'PS C:\\app> ' : 'me@pc:~$ ', typed = [];
  let text = `old\n${PROMPT}`;
  const list = () => [{ id: 't1', title: 'Shell 1', running: true, text, type: (c) => { typed.push(c); text += `${c}\nhello\n${PROMPT}`; return true; } }];
  assert.match(said(await session(list).use({})), /What the user sees[\s\S]*old/);
  assert.match(said(await session(list).use({ command: 'echo hello' })), /has ended[\s\S]*hello/);
  assert.deepEqual(typed, ['echo hello']);
  assert.match(said(await session(list).use({ command: 'git push origin main' })), /deny rule/);
  assert.match(said(await session(list).use({ command: process.platform === 'win32' ? 'Remove-Item -Recurse -Force C:\\' : 'rm -rf /' })), /Full auto blocked/);
  assert.match(said(await session(list).use({ command: 'echo a\nrm x' })), /one line/);
  assert.match(said(await session(list, { mode: 'plan' }).use({ command: 'echo a' })), /Plan mode/);
  assert.match(said(await session(list, { sandbox: {} }).use({ command: 'echo a' })), /sandbox/);
  assert.match(said(await session(list, { data: { parentChat: 'p' } }).use({ command: 'echo a' })), /Only the chat/);
  const no = session(list, { mode: 'ask', answer: 'deny' });
  await no.use({ command: 'node x.js' });
  assert.match(no.asked[0], /In your terminal "Shell 1": node x\.js/);
  text = 'Password: ';
  assert.match(said(await session(list).use({ command: 'hunter2' })), /does not wait for a command/);
  text = 'loading 50% ';
  assert.match(said(await session(list).use({ command: 'echo a' })), /does not wait for a command/);
  assert.deepEqual(typed, ['echo hello']);
});

test('a real terminal takes the command, and a program that runs in it gets nothing', { timeout: 90_000 }, async (t) => {
  const { PtyTerminalManager } = require('../src/main/pty-terminal');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-pty-')), mgr = new PtyTerminalManager({});
  t.after(() => mgr.stop());
  await mgr.start({ cwd, cols: 100, rows: 30 });
  const list = () => [{ id: 't1', title: 'Shell 1', running: mgr.running, text: mgr.getOutput({ plain: true, maxChars: 60_000 }), type: (c) => mgr.inputLine(c) }];
  for (let i = 0; i < 100 && !terminal.waits(list()[0].text); i++) await new Promise((r) => setTimeout(r, 200));
  if (process.platform !== 'win32' && !terminal.waits(list()[0].text)) return t.skip('this machine has a prompt of its own kind');
  assert.ok(terminal.waits(list()[0].text), JSON.stringify(list()[0].text.slice(-300)));
  const s = session(list);
  const r = said(await s.use({ command: 'node -e "console.log(6*7)"', seconds: 30 }));
  assert.match(r, /has ended[\s\S]*\n42/, r);
  assert.match(said(await s.use({ command: 'node -e "setTimeout(()=>{},8000)"', seconds: 2 })), /still runs/);
  assert.match(said(await s.use({ command: 'echo no' })), /does not wait for a command/);
});
