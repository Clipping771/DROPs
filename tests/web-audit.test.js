const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { auditWebFiles } = require('../src/main/web-audit');
const guards = require('../src/main/guards');
const oai = require('../src/main/oai');

test('auditWebFiles catches missing assets, duplicate IDs, and missing JS #id references', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-webaudit-'));
  try {
    fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><html><head>
      <link rel="stylesheet" href="missing.css">
      <script src="app.js" defer></script>
    </head><body>
      <div id="app"></div>
      <div id="dup"></div><span id="dup"></span>
    </body></html>`);
    fs.writeFileSync(path.join(dir, 'styles.css'), '.ok-card { display: block; }');
    fs.writeFileSync(path.join(dir, 'app.js'), `
      const app = document.getElementById('app');
      const ghost = document.querySelector('#ghostBtn');
      const dyn = document.createElement('div');
      dyn.id = 'dynBox';
      dyn.className = 'inspector-section ok-card is-active';
      dyn.className = \`card-\${type}\`;
      const ok = document.getElementById('dynBox');
    `);

    const issues = auditWebFiles(dir, new Set(['index.html', 'app.js']));
    assert.ok(issues.some((x) => x.includes('missing.css')), 'flags missing stylesheet');
    assert.ok(issues.some((x) => x.includes('duplicate id="dup"')), 'flags duplicate HTML id');
    assert.ok(issues.some((x) => x.includes('#ghostBtn')), 'flags missing #ghostBtn in index.html');
    assert.ok(issues.some((x) => x.includes('.inspector-section')), 'flags missing component CSS class');
    assert.ok(!issues.some((x) => x.includes('.ok-card')), 'allows defined CSS class');
    assert.ok(!issues.some((x) => x.includes('.is-active')), 'ignores state prefix is-*');
    assert.ok(!issues.some((x) => x.includes('#dynBox')), 'allows dynamically assigned id="dynBox"');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('auditWebFiles returns empty array when web files are consistent', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-webaudit-ok-'));
  try {
    fs.writeFileSync(path.join(dir, 'styles.css'), 'body { margin: 0; }');
    fs.writeFileSync(path.join(dir, 'index.html'), '<link rel="stylesheet" href="styles.css"><div id="root"></div><script src="app.js"></script>');
    fs.writeFileSync(path.join(dir, 'app.js'), 'document.getElementById("root").textContent = "ok";');

    assert.deepEqual(auditWebFiles(dir, new Set(['index.html', 'styles.css', 'app.js'])), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('oai.streamOnce sends reasoning_effort for reasoning-capable custom models', async () => {
  let seenParams = null;
  const fakeClient = {
    chat: {
      completions: {
        create: async (params) => {
          seenParams = params;
          return (async function* () {
            yield { choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] };
          })();
        },
      },
    },
  };
  await oai.streamOnce({
    model: 'custom:hy4-flash',
    system: 'sys',
    messages: [{ role: 'user', content: 'hi' }],
    tools: [],
    effort: 'low',
    settings: { customBaseUrl: 'https://example.invalid/v1', providers: { custom: { reasoning: true } } },
    getKey: () => 'k',
    state: {},
    _client: fakeClient,
  });
  assert.equal(seenParams.reasoning_effort, 'low');
});

test('the effort setting reaches a thinking model on the user\'s own server, and no other custom endpoint', async () => {
  const sent = async (baseURL, effort) => {
    let seen = null;
    const _client = { chat: { completions: { create: async (params) => { seen = params; return (async function* () { yield { choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }; })(); } } } };
    await oai.streamOnce({ model: 'cp_own:muse-glimmer-1.5', system: 's', messages: [{ role: 'user', content: 'hi' }], tools: [], effort,
      settings: { customProviders: [{ id: 'cp_own', label: 'Own', baseURL }] }, getKey: () => 'k', state: {}, _client });
    return seen.reasoning_effort;
  };
  assert.equal(await sent('https://box.ngrok-free.dev/v1', 'medium'), 'medium');
  assert.equal(await sent('https://box.ngrok-free.dev/v1', 'max'), 'high');
  assert.equal(await sent('https://api.example.com/v1', 'medium'), undefined);
});

test('guards.isVerificationCommand rejects syntax-only checks unless explicitly configured', () => {
  assert.equal(guards.isVerificationCommand('node --check app.js', [], ['app.js']), false);
  assert.equal(guards.isVerificationCommand('python -m py_compile main.py', [], ['main.py']), false);
  assert.equal(guards.isVerificationCommand('node app.js', [], ['app.js']), true);
  assert.equal(guards.isVerificationCommand('npm test', [], ['app.js']), true);
});

test('McpManager filters tools by allowTools/denyTools globs and exposes readOnly/destructive hints', () => {
  const { McpManager } = require('../src/main/mcp');
  const mgr = new McpManager();
  mgr.servers.set('gws', {
    name: 'gws',
    status: 'connected',
    config: { trust: false, allowTools: ['gmail_*', 'drive_*'], denyTools: ['*_delete*'] },
    tools: [
      { name: 'gmail_list', description: 'List mail', annotations: { readOnlyHint: true } },
      { name: 'gmail_delete', description: 'Delete mail', annotations: { destructiveHint: true } },
      { name: 'calendar_list', description: 'List events' },
    ],
  });
  const defs = mgr.toolDefs();
  assert.deepEqual(defs.map((d) => d._mcp.tool), ['gmail_list']);
  assert.equal(defs[0]._mcp.readOnly, true);
  assert.equal(mgr.find('mcp__gws__gmail_delete'), null);
});
