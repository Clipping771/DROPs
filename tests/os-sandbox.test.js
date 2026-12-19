// OS sandbox for agent shell commands (docs/os-sandbox.md). Runs on every OS in the CI matrix and proves,
// on that OS, that a sandboxed command cannot write outside the project or open a network connection.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');

const osSandbox = require('../src/main/os-sandbox');
const shell = require('../src/main/shell');

const IS_WIN = process.platform === 'win32';

test('osSandbox setting: auto means Full Auto only, Docker wins, "always" covers prompting modes', () => {
  const { wanted } = osSandbox;
  assert.strictEqual(wanted({ osSandbox: 'auto' }, 'yolo'), true);
  assert.strictEqual(wanted({ osSandbox: 'auto' }, 'ask'), false);
  assert.strictEqual(wanted({ osSandbox: 'auto' }, 'auto-edit'), false);
  assert.strictEqual(wanted({ osSandbox: 'always' }, 'ask'), true);
  assert.strictEqual(wanted({ osSandbox: 'always' }, 'auto-edit'), true);
  assert.strictEqual(wanted({ osSandbox: 'off' }, 'yolo'), false);
  assert.strictEqual(wanted({ osSandbox: 'bogus' }, 'yolo'), true, 'an unknown value falls back to auto');
  assert.strictEqual(wanted({ osSandbox: 'always' }, 'sandbox'), false, 'Docker profile keeps Docker');
  assert.strictEqual(wanted({ osSandbox: 'always' }, 'auto-review'), false);
  assert.strictEqual(wanted({ sandbox: true, osSandbox: 'always' }, 'yolo'), false, 'Docker setting keeps Docker');  // No setting at all (headless embedders, tests): DROPS_OS_SANDBOX decides, then off.
  assert.strictEqual(wanted({}, 'yolo', {}), false, 'off until someone asks for it');
  assert.strictEqual(wanted({}, 'yolo', { DROPS_OS_SANDBOX: 'off' }), false);
  assert.strictEqual(wanted({}, 'ask', { DROPS_OS_SANDBOX: 'always' }), true);
  assert.strictEqual(wanted({ osSandbox: 'auto' }, 'yolo', { DROPS_OS_SANDBOX: 'off' }), true, 'a saved setting beats the variable');
});

test('Windows command-line quoting survives quotes, spaces and trailing backslashes', () => {
  const { winQuote } = osSandbox;
  assert.strictEqual(winQuote('plain'), 'plain');
  assert.strictEqual(winQuote('a b'), '"a b"');
  assert.strictEqual(winQuote('say "hi"'), '"say \\"hi\\""');
  assert.strictEqual(winQuote('C:\\dir with space\\'), '"C:\\dir with space\\\\"');
  assert.strictEqual(winQuote('a\\"b'), '"a\\\\\\"b"');
  assert.strictEqual(winQuote(''), '""');
});

test('osSandbox settings are validated and default to off with network off', () => {
  const store = require('../src/main/store');
  const s = store.getSettings();
  assert.strictEqual(s.osSandbox, 'off');
  assert.strictEqual(s.osSandboxNetwork, false);
  assert.throws(() => store.setSettings({ osSandbox: 'sometimes' }), /osSandbox/);
  assert.throws(() => store.setSettings({ osSandboxNetwork: 'yes' }), /boolean/);
});

test('bubblewrap arguments: read-only root, writable project and temp, secrets hidden, no network', () => {
  const args = osSandbox.bwrapArgs({ root: '/work/p', tmp: '/tmp/drops-sbx-x', cwd: '/work/p/sub', network: false, shellFile: '/bin/bash', cmd: 'echo hi', hide: ['/home/u/.ssh'], systemTmp: null });
  const s = args.join(' ');
  assert.match(s, /^--ro-bind \/ \/ /);
  assert.match(s, /--bind \/tmp\/drops-sbx-x \/tmp\/drops-sbx-x --bind \/work\/p \/work\/p/);
  assert.match(s, /--tmpfs \/home\/u\/\.ssh/);
  assert.ok(args.includes('--unshare-net') && args.includes('--unshare-pid'));
  assert.ok(args.includes('--die-with-parent') && args.includes('--new-session'));
  assert.deepStrictEqual(args.slice(args.indexOf('--chdir'), args.indexOf('--chdir') + 2), ['--chdir', '/work/p/sub']);
  assert.ok(!osSandbox.bwrapArgs({ root: '/w', tmp: '/t', cwd: '/w', network: true, shellFile: '/bin/sh', cmd: 'x', systemTmp: null }).includes('--unshare-net'));
});

test('Seatbelt profile: writes only to project and temp, quoted paths, network denied', () => {
  const p = osSandbox.seatbeltProfile({ root: '/Users/u/my "proj"', tmp: '/private/var/folders/x/T/drops-sbx-1', network: false, hide: ['/Users/u/.ssh'] });
  assert.match(p, /\(deny file-write\*\)/);
  assert.match(p, /\(allow file-write\* \(subpath "\/Users\/u\/my \\"proj\\""\)/);
  assert.match(p, /\(deny file-read\* file-write\* \(subpath "\/Users\/u\/\.ssh"\)\)/);
  assert.match(p, /\(deny network\*\)/);
  assert.doesNotMatch(osSandbox.seatbeltProfile({ root: '/a', tmp: '/b', network: true }), /deny network/);
});

test('Windows script maps the project to a DROPS: drive and keeps the sub-folder', () => {
  const root = IS_WIN ? 'C:\\w\\it\'s' : '/w/its';
  const script = osSandbox.windowsScript({ root, cwd: path.join(root, 'src'), cmd: 'Get-ChildItem' });
  assert.match(script, /New-PSDrive -Name DROPS -PSProvider FileSystem -Root '/);
  if (IS_WIN) assert.match(script, /-Root 'C:\\w\\it''s'/);
  assert.match(script, /Set-Location -LiteralPath 'DROPS:\\src'/);
  assert.match(script, /\nGet-ChildItem$/);
});

// ---------- enforcement on this OS ----------
async function makeSandbox(t, opts = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-ossbx-proj-'));
  const box = new osSandbox.HostSandbox(root, opts);
  try {
    await box.ensure();
  } catch (e) {
    fs.rmSync(root, { recursive: true, force: true });
    // CI must prove the sandbox on every OS; a developer machine without bubblewrap may skip.
    if (process.env.CI) throw e;
    t.skip(`OS sandbox unavailable here: ${e.message}`);
    return null;
  }
  t.after(async () => {
    await box.destroy({ removeProfile: true });
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, box };
}

const writeCmd = (file, text) => IS_WIN
  ? `Set-Content -LiteralPath '${file.replace(/'/g, "''")}' -Value '${text}'`
  : `printf '%s' '${text}' > '${file.replace(/'/g, "'\\''")}'`;

test('OS sandbox: a write inside the project succeeds, a write outside it is blocked', { timeout: 600000 }, async (t) => {
  const s = await makeSandbox(t);
  if (!s) return;
  const inside = path.join(s.root, 'inside.txt');
  const r1 = await shell.run(writeCmd(inside, 'ok'), { cwd: s.root, hostSandbox: s.box, timeoutMs: 120000 });
  assert.strictEqual(r1.code, 0, r1.output);
  assert.strictEqual(fs.readFileSync(inside, 'utf8').trim(), 'ok');

  const relative = await shell.run(writeCmd('rel.txt', 'ok'), { cwd: s.root, hostSandbox: s.box, timeoutMs: 120000 });
  assert.strictEqual(relative.code, 0, relative.output);
  assert.ok(fs.existsSync(path.join(s.root, 'rel.txt')), 'relative writes land in the project');

  const outside = path.join(os.homedir(), `drops-sandbox-escape-${crypto.randomBytes(6).toString('hex')}.txt`);
  t.after(() => fs.rmSync(outside, { force: true }));
  const r2 = await shell.run(writeCmd(outside, 'escaped'), { cwd: s.root, hostSandbox: s.box, timeoutMs: 120000 });
  assert.strictEqual(fs.existsSync(outside), false, `sandboxed command wrote outside the project:\n${r2.output}`);
  assert.notStrictEqual(r2.code, 0, 'the blocked write is reported as a failure');

  // A write into a sibling folder of the project (outside it, though in temp's neighbourhood on some OSes)
  // must also fail unless that sibling is itself the system temp folder.
  const sibling = fs.mkdtempSync(path.join(os.homedir(), '.drops-sbx-sibling-'));
  t.after(() => fs.rmSync(sibling, { recursive: true, force: true }));
  await shell.run(writeCmd(path.join(sibling, 'x.txt'), 'x'), { cwd: s.root, hostSandbox: s.box, timeoutMs: 120000 });
  assert.strictEqual(fs.existsSync(path.join(sibling, 'x.txt')), false, 'a folder outside the project stays read-only');
});

test('OS sandbox: temp is writable', { timeout: 600000 }, async (t) => {
  const s = await makeSandbox(t);
  if (!s) return;
  const cmd = IS_WIN ? "Set-Content -LiteralPath (Join-Path $env:TEMP 't.txt') -Value 'tmp'; Get-Content (Join-Path $env:TEMP 't.txt')"
    : 'printf tmp > "$TMPDIR/t.txt" && cat "$TMPDIR/t.txt"';
  const r = await shell.run(cmd, { cwd: s.root, hostSandbox: s.box, timeoutMs: 120000 });
  assert.strictEqual(r.code, 0, r.output);
  assert.match(r.output, /tmp/);
});

test('OS sandbox: a network connection is blocked (and works without the sandbox)', { timeout: 600000 }, async (t) => {
  const s = await makeSandbox(t);
  if (!s) return;
  let connections = 0;
  const server = net.createServer((c) => { connections++; c.on('error', () => {}); c.end('hello\n'); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const port = /** @type {net.AddressInfo} */ (server.address()).port;
  const connect = IS_WIN
    ? `try { $c = New-Object Net.Sockets.TcpClient; $c.Connect('127.0.0.1', ${port}); $c.Close(); 'CONNECTED' } catch { 'BLOCKED' }`
    : `if (exec 3<>/dev/tcp/127.0.0.1/${port}) 2>/dev/null; then echo CONNECTED; else echo BLOCKED; fi`;

  const control = await shell.run(connect, { cwd: s.root, timeoutMs: 60000 });
  assert.match(control.output, /CONNECTED/, `control: the connection must work without the sandbox:\n${control.output}`);
  assert.strictEqual(connections, 1);

  const r = await shell.run(connect, { cwd: s.root, hostSandbox: s.box, timeoutMs: 60000 });
  assert.match(r.output, /BLOCKED/, `sandboxed command reached the network:\n${r.output}`);
  assert.doesNotMatch(r.output, /CONNECTED/);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.strictEqual(connections, 1, 'the server saw no connection from the sandbox');
});

test('OS sandbox: start_process runs in the sandbox too', { timeout: 600000 }, async (t) => {
  const s = await makeSandbox(t);
  if (!s) return;
  const { ProcessManager } = require('../src/main/tools');
  const pm = new ProcessManager(s.root);
  pm.hostSandbox = s.box;
  const outside = path.join(os.homedir(), `drops-sandbox-proc-${crypto.randomBytes(6).toString('hex')}.txt`);
  t.after(() => fs.rmSync(outside, { force: true }));
  const p = await pm.start(writeCmd(outside, 'x'), 'escape');
  await new Promise((resolve) => { if (!p.running) resolve(undefined); else p.onExit = () => resolve(undefined); });
  assert.strictEqual(fs.existsSync(outside), false, `background process wrote outside the project:\n${p.output}`);
});

test('OS sandbox refuses a home folder as the project', async () => {
  const box = new osSandbox.HostSandbox(os.homedir());
  await assert.rejects(box.ensure(), /home folder|drive root/);
});

test('Full Auto agent runs shell commands in the OS sandbox and says so', { timeout: 600000 }, async (t) => {
  const probe = await makeSandbox(t);
  if (!probe) return;
  const providers = require('../src/main/providers');
  const { AgentSession } = require('../src/main/agent');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-ossbx-agent-'));
  const outside = path.join(os.homedir(), `drops-sandbox-agent-${crypto.randomBytes(6).toString('hex')}.txt`);
  const script = [
    { tool: 'shell', input: { command: writeCmd(path.join(dir, 'in.txt'), 'in') } },
    // Spelled so the regex danger check does not see an absolute path: only the sandbox stops it.
    { tool: 'shell', input: { command: IS_WIN ? `$p = Join-Path $HOME '${path.basename(outside)}'; Set-Content -LiteralPath $p -Value out` : `touch "$(printenv HOME)/${path.basename(outside)}"` } },
  ];
  let i = 0;
  const orig = providers.callModel;
  providers.callModel = async () => {
    const s = script[i++];
    const content = s ? [{ type: 'tool_use', id: 't' + i, name: s.tool, input: s.input }] : [{ type: 'text', text: 'done' }];
    return { content, model: 'fake', stop_reason: s ? 'tool_use' : 'end_turn', usage: {} };
  };
  const data = { id: 'c', title: 'New session', projectDir: dir, messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {}, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0 } };
  const events = [];
  const agent = new AgentSession(data, {
    send: (_id, type, p) => events.push({ type, ...p }),
    save: () => {}, getSettings: () => ({ autoVerify: false, osSandbox: 'auto' }), getApiKey: () => 'x', getGeminiKey: () => null,
  });
  t.after(async () => {
    providers.callModel = orig;
    await agent.procs.hostSandbox?.destroy({ removeProfile: true });
    agent.dispose();
    fs.rmSync(outside, { force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await agent.send('write files', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
  assert.ok(events.some((e) => e.type === 'notice' && /OS sandbox: commands run with/.test(e.message)), 'the user is told commands are sandboxed');
  assert.ok(agent.procs.hostSandbox, 'Full Auto uses the OS sandbox when it is set to auto');
  assert.strictEqual(fs.readFileSync(path.join(dir, 'in.txt'), 'utf8').trim(), 'in');
  const results = data.messages.filter((m) => m.role === 'user' && Array.isArray(m.content)).flatMap((m) => m.content).filter((x) => x.type === 'tool_result');
  assert.doesNotMatch(String(results[1]?.content), /Full auto blocked/, 'the command reached the sandbox (not the regex check)');
  assert.strictEqual(fs.existsSync(outside), false, `Full Auto could not write outside the project:\n${results[1]?.content}`);
});

test('OS sandbox: project checks run inside it, and the model is told what it changes', { timeout: 600000 }, async (t) => {
  const s = await makeSandbox(t);
  if (!s) return;
  const outside = path.join(os.homedir(), `drops-sandbox-verify-${crypto.randomBytes(6).toString('hex')}.txt`);
  t.after(() => fs.rmSync(outside, { force: true }));
  const { runBuildVerification } = require('../src/main/verify');
  const command = IS_WIN ? `Set-Content checked.txt ok; $p = Join-Path $env:USERPROFILE '${path.basename(outside)}'; Set-Content -LiteralPath $p -Value out -ErrorAction Stop` : `touch checked.txt && touch "$(printenv HOME)/${path.basename(outside)}"`;
  const cwd = fs.realpathSync(s.root);
  const res = await runBuildVerification(cwd, { plan: /** @type {any} */ ([{ name: 'lint', scope: '.', command, cwd, packageJson: '' }]), hostSandbox: s.box });
  assert.strictEqual(res.ok, false, JSON.stringify(res).slice(0, 600));
  assert.ok(fs.existsSync(path.join(cwd, 'checked.txt')), 'the check itself ran');
  assert.strictEqual(fs.existsSync(outside), false, 'a project check wrote outside the project');
  assert.match(s.box.promptNote, /no network, so installs and downloads fail/);
});

test('a wanted OS sandbox that cannot start stops the turn instead of running unprotected', async (t) => {
  const { AgentSession } = require('../src/main/agent');
  const providers = require('../src/main/providers');
  const orig = providers.callModel;
  const ensure = osSandbox.HostSandbox.prototype.ensure;
  let calls = 0;
  providers.callModel = async () => { calls++; return { content: [{ type: 'text', text: 'hi' }], model: 'fake', stop_reason: 'end_turn', usage: {} }; };
  osSandbox.HostSandbox.prototype.ensure = async () => { throw new Error('OS sandbox could not start'); };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-ossbx-fail-'));
  const events = [];
  const data = { id: 'f', title: 'New session', projectDir: dir, messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {}, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0 } };
  const agent = new AgentSession(data, { send: (_id, type, p) => events.push({ type, ...p }), save: () => {}, getSettings: () => ({ autoVerify: false, osSandbox: 'auto' }), getApiKey: () => 'x', getGeminiKey: () => null });
  t.after(() => { providers.callModel = orig; osSandbox.HostSandbox.prototype.ensure = ensure; agent.dispose(); fs.rmSync(dir, { recursive: true, force: true }); });
  const r = await agent.send('create a file', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
  assert.match(String(r?.error), /could not start/);
  assert.strictEqual(calls, 0);
  assert.strictEqual(agent.procs.hostSandbox, null);
});
