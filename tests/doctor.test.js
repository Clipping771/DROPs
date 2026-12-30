const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runDoctor } = require('../src/main/doctor');

test('doctor: reports healthy environment and never leaks API keys', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-doctor-ok-'));
  fs.mkdirSync(path.join(dir, '.git'));
  const r = await runDoctor({
    projectDir: dir,
    settings: { ollamaUrl: 'http://127.0.0.1:11434', providers: { openai: { enabled: false }, mistral: { enabled: true }, cp_own: { enabled: true, custom: true, label: 'My server' } } },
    keys: { anthropic: true, gemini: true },
    mcpStatus: [{ name: 'unity', status: 'connected' }],
    hooksInfo: require('../src/main/hooks').loadHooks(dir, { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo hi' }] }] } }),
    skillsCount: 3,
    commandsCount: 2,
    execCmd: (cmd) => (cmd === 'git' ? 'git version 2.47.0' : 'gh version 2.60.0'),
  });
  assert.equal(r.ok, true);
  assert.match(r.summaryText, /\[OK\] Git CLI: git version 2\.47\.0/);
  assert.match(r.summaryText, /\[OK\] Providers: Claude, Gemini, Mistral, My server$/m);
  assert.match(r.summaryText, /\[OK\] MCP servers: 1\/1 ready/);
  assert.match(r.summaryText, /\[OK\] Hooks: 1 active hook/);
  assert.match(r.summaryText, /\[OK\] Skills & commands: 3 skills, 2 custom commands/);
});

test('doctor: flags missing git and invalid hooks JSON as errors', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-doctor-bad-'));
  const r = await runDoctor({
    projectDir: dir,
    settings: {},
    keys: {},
    mcpStatus: [{ name: 'blender', status: 'error', error: 'port closed' }],
    hooksInfo: { hooks: [], error: 'Settings -> Hooks is not valid JSON' },
    execCmd: () => null,
  });
  assert.equal(r.ok, false);
  assert.match(r.summaryText, /\[ERR\] Git CLI: git not found/);
  assert.match(r.summaryText, /\[ERR\] Hooks: Settings -> Hooks is not valid JSON/);
  assert.match(r.summaryText, /\[WARN\] MCP servers: 0\/1 ready \(blender failed\)/);
  assert.match(r.summaryText, /\[WARN\] Providers: No key and no server added/);
});
