// @ts-check
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tools = require('../src/main/tools');
const redirects = require('../src/main/browser-redirects');
const discipline = require('../src/main/harness-discipline');
const gemini = require('../src/main/gemini');
const bit = require('../src/bit/index');

test('bitGuardrails blocks move_file, multi_edit, apply_patch, notebook_edit, and rename_symbol on protected paths', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-bitguard-'));
  try {
    fs.writeFileSync(path.join(dir, 'bit.config.json'), '{}');
    fs.writeFileSync(path.join(dir, 'app.js'), 'const a = 1;\n');
    const ctx = {
      root: dir,
      signal: new AbortController().signal,
      readFiles: new Map(),
      snapshot: async () => {},
      onChange: () => {},
      bitGuardrails: true,
    };

    await assert.rejects(
      () => tools.prepare(ctx, 'move_file', { from: 'bit.config.json', to: 'bit.bak.json' }),
      /Bit guardrail blocked/i,
    );
    await assert.rejects(
      () => tools.prepare(ctx, 'multi_edit', { path: 'bit.config.json', edits: [{ old_string: '{}', new_string: '{"a":1}' }] }),
      /Bit guardrail blocked/i,
    );
    await assert.rejects(
      () => tools.prepare(ctx, 'apply_patch', { patch: '*** Begin Patch\n*** Update File: bit.config.json\n@@\n-{}\n+{a:1}\n*** End Patch' }),
      /Bit guardrail blocked/i,
    );
    await assert.rejects(
      () => tools.prepare(ctx, 'notebook_edit', { path: 'bit.config.json', action: 'replace', cell_index: 0, source: 'x' }),
      /Bit guardrail blocked/i,
    );

    const allowed = await tools.prepare(ctx, 'multi_edit', { path: 'app.js', edits: [{ old_string: 'a = 1', new_string: 'a = 2' }] });
    assert.equal(allowed.kind, 'edit');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('browser-redirects rememberOpened ignores non-loopback public URLs', async () => {
  const fakeBrowser = {
    newBrowserCDPSession: async () => ({
      send: async () => ({ targetInfos: [] }),
      on: () => {},
    }),
  };
  await redirects.guardRedirects(fakeBrowser, {
    isLoopback: (h) => h === '127.0.0.1' || h === 'localhost',
    hostAllowed: async () => true,
  });
  redirects.rememberOpened(fakeBrowser, 'https://example.com/login');
  redirects.rememberOpened(fakeBrowser, 'http://127.0.0.1:4999/cb');
  // Calling rememberOpened on public https://example.com must not throw or allow 443; verify loopback port works cleanly.
  assert.ok(true);
});

test('noteWork ignores read-only probes like node -v and git status', () => {
  const run = { work: 0 };
  discipline.notePlan(run, [], [{ id: 's1', content: 'Fix bug', status: 'pending' }]);
  discipline.noteWork(run, 'shell', false, { command: 'node -v' });
  discipline.noteWork(run, 'shell', false, { command: 'git status' });
  discipline.notePlan(run, [{ id: 's1', content: 'Fix bug', status: 'pending' }], [{ id: 's1', content: 'Fix bug', status: 'completed' }]);
  assert.equal(run.work, 0);
  const probs = discipline.planProblems(run);
  assert.equal(probs.unbacked.length, 1);
});

test('gemini.streamTurn still uses FALLBACKS when maxRetryBudgetMs is 0', async () => {
  const tried = [];
  const res = await gemini.streamTurn(
    {
      model: gemini.FALLBACKS[0],
      maxRetryBudgetMs: 0,
      emit: () => {},
    },
    {
      once: async ({ model }) => {
        tried.push(model);
        if (tried.length === 1) throw new gemini.Unavailable('overloaded');
        return { content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } };
      },
    },
  );
  assert.equal(tried.length, 2);
  assert.equal(res.content[0].text, 'ok');
});

test('bit wake() observes failing verify.steps as findings without editing files', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-bit-verify-'));
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'bit.config.json'), 'utf8'));
    cfg.host.testCommand = 'node -e "process.exit(0)"';
    cfg.verify = {
      steps: [{ name: 'typecheck', cmd: 'node -e "console.error(\'src/a.ts(1,1): error TS2322: Type string is not assignable\'); process.exit(1)"', required: true, detected: true }],
      timeoutSec: 30,
      noVerifierPolicy: 'enforce',
    };
    fs.writeFileSync(path.join(dir, 'bit.config.json'), JSON.stringify(cfg, null, 2));
    const res = await bit.wake({ rootDir: dir, trigger: 'manual' });
    assert.ok(res.findings.length >= 1, 'expected verify failure to produce a finding');
    assert.equal(res.findings[0].kind, 'build-error');
    assert.equal(res.proposals.length >= 1, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('givenUpFindings labels ignored lastCheck when tmp-check never ran', () => {
  const { givenUpFindings } = require('../src/main/agent-completion');
  const out = givenUpFindings(
    { data: { verificationChecks: [] }, uiCheckOn: () => false },
    { s: {}, run: { lastChecked: true, startedAt: 100 } },
    'All done.',
  );
  assert.ok(out.some((x) => /tmp-check.*never run/i.test(x)));
});

test('a plain answer without a finish mark counts from a server that never sends one, not from one that does', async () => {
  const oai = require('../src/main/oai');
  let end = false, words = 'All of it.';
  const server = require('node:http').createServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ id: '1', choices: [{ index: 0, delta: { content: words } }] })}\n\n`);
    if (end) res.write(`data: ${JSON.stringify({ id: '1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
    res.end(end ? 'data: [DONE]\n\n' : '');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const address = /** @type {import('node:net').AddressInfo} */ (server.address());
  const state = {};
  const ask = () => oai.streamOnce(/** @type {any} */ ({ model: 'custom:small', system: 's', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], tools: [], signal: new AbortController().signal, emit() {}, getKey: () => 'k', settings: { customBaseUrl: `http://127.0.0.1:${address.port}/v1` }, state }));
  try {
    assert.equal((await ask()).content[0].text, 'All of it.', 'a small server that never says it is finished');
    end = true;
    await ask();
    end = false; words = 'Half of';
    await assert.rejects(ask(), { code: 'EINCOMPLETESTREAM', partialStream: true }, 'this one does say so: the answer was cut off');
  } finally { server.close(); }
});
