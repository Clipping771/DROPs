// The `drops_settings` tool: what the agent may change for the user, and what it must leave alone.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.APPDATA = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-own-settings-'));
const store = require('../src/main/store');
const { SETTINGS, run } = require('../src/main/own-settings');

function setup(mode, answer = 'allow') {
  const asked = [], sent = [];
  const session = { data: { mode }, isSpecLocked: () => false, emit: (type, p) => sent.push({ type, ...p }),
    askPermission: async (_u, p) => { asked.push(p.summary); return { decision: answer }; },
    deps: { ownSettings: { get: () => store.getSettings(), set: (p) => store.setSettingsAsync(p) } } };
  return { asked, sent, use: (input) => run(session, { id: 'x', input }, (m) => ({ refused: m })) };
}

test('a setting is shown, asked about, saved and told to the window', async () => {
  const s = setup('ask');
  assert.match(await s.use({}), /- theme = dark · Colours of the window \(system, light, dark\)/);
  assert.match(await s.use({ name: 'Theme' }), /^theme = dark/);
  assert.match(await s.use({ name: 'theme', value: 'Light' }), /theme: dark → light/);
  assert.equal(store.getSettings().theme, 'light');
  assert.deepEqual(s.asked, ['Colours of the window (theme): dark → light']);
  assert.equal(s.sent[0].settings.theme, 'light');
  assert.equal(JSON.stringify(s.sent).includes('Enc'), false, 'no key goes along');
  assert.match(await s.use({ name: 'keepAwake', value: 'off' }), /on → off/);
  assert.equal(store.getSettings().keepAwake, false);
  assert.match(await s.use({ name: 'theme', value: 'light' }), /already light/);
  const no = setup('ask', 'deny');
  assert.match((await no.use({ name: 'theme', value: 'dark' })).refused, /left it as it was/);
  assert.equal(store.getSettings().theme, 'light');
});

test('wrong values, and everything that protects the user, are refused', async () => {
  const s = setup('ask'), before = JSON.stringify(store.getSettings());
  for (const [name, value] of [['theme', 'pink'], ['maxSteps', '5'], ['maxSteps', '99999'], ['maxSteps', '12.5'], ['keepAwake', 'maybe'], ['defaultModel', 'a b; rm']]) {
    assert.match((await s.use({ name, value })).refused, /can be:/, name);
  }
  for (const name of ['mode', 'sandbox', 'osSandbox', 'allowCommands', 'denyCommands', 'hooks', 'afterEditCommand', 'mcpServers', 'allowProjectMcp', 'apiKey', 'providerKeys', 'customBaseUrl', 'customProviders', 'ollamaUrl', 'customInstructions', 'computerUse', 'maxCostPerTask', 'autonomousMode', 'trustedSkillHashes', '__proto__', 'constructor']) {
    assert.match((await s.use({ name, value: 'on' })).refused, /cannot be changed from the chat/, name);
  }
  assert.equal(s.asked.length, 0);
  assert.equal(JSON.stringify(store.getSettings()), before);
  assert.match((await setup('plan').use({ name: 'theme', value: 'dark' })).refused, /read-only mode/);
});

test('Full Auto changes the look, but does not switch off a check or choose a model', async () => {
  const s = setup('yolo');
  assert.match(await s.use({ name: 'chatSize', value: 'large' }), /default → large/);
  for (const [name, value] of [['autoVerify', 'off'], ['shellCheckpoints', 'off'], ['evidenceCheck', 'off'], ['qaAgent', 'off'], ['defaultModel', 'some-paid-model']]) {
    assert.match((await s.use({ name, value })).refused, /In Full Auto DROPs does not change/, name);
  }
  assert.equal(store.getSettings().autoVerify, true);
  assert.equal(s.asked.length, 0);
});

test('every setting in the list can really be saved', async () => {
  const s = setup('ask');
  for (const [name, def] of Object.entries(SETTINGS)) {
    const now = store.getSettings()[name];
    const next = def.values ? def.values.find((v) => v !== now) : def.text ? 'ollama:test' : def.max;
    assert.equal(typeof await s.use({ name, value: String(next) }), 'string', name);
    assert.equal(store.getSettings()[name], next, name);
  }
});
