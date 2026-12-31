const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const browser = require('../src/main/browser');
const { integrationFindings } = require('../src/main/agent-completion');

const LONG = 'Build an order page. The list shows every order with its total, a click opens the order, the form adds a new one, and after a reload the new order is still in the list with the right total at the end.';

/** A session with just what the check reads, in a throwaway folder. */
function make(files, request = LONG) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'integration-'));
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
  const notices = [];
  const session = { data: { projectDir: dir, lastUserGoal: { text: request, full: request } }, isStaticSite: () => fs.existsSync(path.join(dir, 'index.html')) && !fs.existsSync(path.join(dir, 'package.json')), emit: (type, p) => notices.push([type, p]) };
  const ask = async (run, s = {}) => { const out = []; await integrationFindings(session, { s, run, text: request }, out); return out; };
  return { ask, notices, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const run = (files, more = {}) => ({ edited: true, editedFiles: new Set(files), ...more });

test('integration check: one whole path through the running app, once, with the files that use the change', async (t) => {
  if (!browser.available()) return t.skip('playwright-core not installed');
  const p = make({ 'index.html': '<script type="module" src="main.js"></script>', 'main.js': "import { total } from './total.js';\ntotal();", 'total.js': 'export function total() {}' });
  try {
    const r = run(['index.html', 'total.js']);
    const [msg, ...rest] = await p.ask(r);
    assert.equal(rest.length, 0);
    assert.match(msg, /\[DROPs integration check\][\s\S]*"action": "play"/);
    assert.match(msg, /were not changed: main\.js\./);
    assert.match(msg, /no new rule, refusal or feature the request does not ask for/);
    assert.ok(!/In a game:/.test(msg));
    assert.deepEqual(await p.ask(r), [], 'asked once');
    assert.equal(p.notices.length, 1);
  } finally { p.done(); }
});

test('integration check: a game is asked for movement, end and a new start, also in a short request', async (t) => {
  if (!browser.available()) return t.skip('playwright-core not installed');
  const p = make({ 'index.html': '<canvas>', 'game.js': 'let x = 1;' }, 'ekta snake game banao');
  try { assert.match((await p.ask(run(['game.js'])))[0], /In a game: while a key is held the position changes/); } finally { p.done(); }
});

test('integration check: stays quiet when it has nothing to add', async (t) => {
  if (!browser.available()) return t.skip('playwright-core not installed');
  const p = make({ 'index.html': '<p>', 'style.css': 'p{}', 'app.js': '' });
  try {
    assert.deepEqual(await p.ask(run(['style.css'])), [], 'only looks changed');
    assert.deepEqual(await p.ask(run(['tests/app.test.js'])), [], 'only tests changed');
    assert.deepEqual(await p.ask(run(['app.js'], { played: true })), [], 'the path was already walked');
    assert.deepEqual(await p.ask(run(['app.js'], { uiIssue: 'console error' })), [], 'a known problem comes first');
    assert.deepEqual(await p.ask(run(['app.js'], { isSubagent: true })), []);
    assert.deepEqual(await p.ask(run(['app.js']), { uiCheck: false }), [], 'the owner switched page checks off');
    assert.deepEqual(await p.ask({ edited: false, editedFiles: new Set() }), []);
  } finally { p.done(); }
  const small = make({ 'index.html': '<button>', 'app.js': '' }, 'make the button blue');
  try { assert.deepEqual(await small.ask(run(['index.html'])), [], 'a small wish has no path'); } finally { small.done(); }
  const api = make({ 'package.json': '{}', 'server.js': '' });
  try { assert.deepEqual(await api.ask(run(['server.js'])), [], 'no page in the change'); } finally { api.done(); }
});
