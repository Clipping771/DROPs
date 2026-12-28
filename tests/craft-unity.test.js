'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const unity = require('../src/main/craft-unity');
const craft = require('../src/main/craft-3d');

const TOOL = { name: 'execute_code', description: 'Execute arbitrary C# code inside the Unity Editor.', annotations: { destructiveHint: true }, inputSchema: { properties: { action: {}, code: {} }, required: ['action'] } };
const PLAYED = ['DROPS_PLAY', 'frames 90', 'who 0 Ball [Player]', 'who 1 Box', 'idle ;0=0.00,-0.10,0.00;1=0.00,-16.06,0.00', 'camera ok', 'unseen 1',
  ...unity.KEYS.map((k) => `key ${k} ${{ W: ';0=0.00,0.00,0.60', D: ';0=0.60,0.00,0.00' }[k] || ''};1=0.00,-0.90,0.00`)].join('\n');

/** A Unity that answers like the real one (recorded from Unity 6000.7 with the MCP server's own wording). */
function fakeUnity({ input = 1, scripts = 1, broken = false, play = PLAYED, scene = 'Assets/Game.unity', name = 'Unity' } = {}) {
  const sent = [], state = { playing: false };
  const ok = (result) => ({ text: JSON.stringify({ success: true, data: { result } }) });
  const tools = [TOOL, { name: 'read_console', inputSchema: { properties: { action: {} } } }];
  return { sent, state, servers: new Map([[name, { tools, config: { trust: true } }]]),
    call: async (tool, args) => {
      sent.push(args.code || args.action);
      if (/read_console$/.test(tool)) return { text: 'Assets/Ball.cs(4,1): error CS1002: ; expected' };
      if (/DROPS_FACTS/.test(args.code)) return ok(`DROPS_FACTS 6000.7.1f1|${input}|UniversalRenderPipelineAsset|True|${state.playing ? 'True' : 'False'}|False|${broken ? 'True' : 'False'}|${scripts}|False|${scene}`);
      if (/isPlaying = true/.test(args.code)) { state.playing = true; throw new Error('Connection lost while the scripts load'); }
      if (/isPlaying = false/.test(args.code)) { state.playing = false; return ok('stopped'); }
      if (/DROPS_PLAY/.test(args.code)) return ok(play);
      if (/DROPS_SHOT/.test(args.code)) return ok('DROPS_SHOT /9j/AAAA');
      return ok('ok');
    } };
}
const quick = { wait: 1, tries: 3 };

test('the scene is played: what each key does, what falls and what is out of the picture', async () => {
  const mcp = fakeUnity(), got = await unity.tryOut(mcp, 'Unity', undefined, quick);
  assert.match(got.text, /W: Ball \[Player\] moves \(0\.00, 0\.00, 0\.60\)/);
  assert.match(got.text, /D: Ball \[Player\] moves \(0\.60, 0\.00, 0\.00\)/);
  assert.match(got.text, /nothing happened with A, S, UpArrow/);
  assert.match(got.text, /Box fell 16 m/);
  assert.doesNotMatch(got.text, /Box moves/, 'a box that only falls does not answer to keys');
  assert.match(got.text, /Not tried: touching things, winning/);
  assert.equal(got.images.length, 1);
  assert.equal(mcp.state.playing, false, 'Unity is left as it was found');
  assert.ok(mcp.sent.findIndex((c) => /DROPS_SHOT/.test(c)) < mcp.sent.findIndex((c) => /isPlaying = false/.test(c)), 'the picture is of the running game');
  assert.ok(!mcp.sent.includes('screenshot'), 'no file is left among the assets');
});

test('a game whose input class throws is not called working', async () => {
  const bad = 'InvalidOperationException: You are trying to read Input using the UnityEngine.Input class @ Ball.FixedUpdate () (at Assets/Ball.cs:6)';
  const play = `DROPS_PLAY\nframes 90\nwho 0 Ball\nidle \ncamera none\n${unity.KEYS.map((k) => `key ${k} `).join('\n')}\nbad ${bad}`;
  const got = await unity.tryOut(fakeUnity({ play, scene: '' }), 'Unity', undefined, quick);
  for (const re of [/Wrong:/, /Assets\/Ball\.cs:6/, /no key moves anything/, /no camera/, /scene is not saved/]) assert.match(got.text, re);
});

test('scripts that do not compile are named, and the scene is not started', async () => {
  const mcp = fakeUnity({ broken: true }), got = await unity.tryOut(mcp, 'Unity', undefined, quick);
  assert.match(got.text, /do not compile[\s\S]*error CS1002/);
  assert.ok(!mcp.sent.some((c) => /isPlaying = true/.test(c)));
  const still = fakeUnity({ scripts: 0 });
  assert.equal(await unity.tryOut(still, 'Unity', undefined, quick), null);
  assert.ok(!still.sent.some((c) => /isPlaying = true/.test(c)), 'a scene without scripts is only looked at');
});

test('Unity is left out of play mode also when the user stops', async () => {
  const mcp = fakeUnity(), stop = new AbortController(), call = mcp.call;
  mcp.call = async (tool, args, signal) => { if (/DROPS_PLAY/.test(args.code)) { stop.abort(); throw new Error('aborted'); } return call(tool, args, signal); };
  await assert.rejects(unity.tryOut(mcp, 'Unity', stop.signal, quick));
  assert.equal(mcp.state.playing, false);
});

test('game notes and project facts go to a game engine, the modelling notes stay with Blender', async () => {
  const mcp = fakeUnity(), run = {};
  await unity.learn(run, mcp, 'Unity', undefined, false);
  assert.equal(mcp.sent.length, 0, 'not behind the user\'s back');
  await unity.learn(run, mcp, 'Unity', undefined, true); await unity.learn(run, mcp, 'Unity', undefined, true);
  assert.equal(mcp.sent.length, 1, 'read once');
  const notes = craft.notesFor('Unity', [TOOL], run.unity);
  assert.match(notes, /only the new Input System is on/);
  assert.match(notes, /Universal Render Pipeline\/Lit/);
  assert.doesNotMatch(notes, /drops_kit|Subdivision/);
  assert.match(notes, /light and colour before models[\s\S]*never from memory/, 'how a game comes to look real');
  assert.match(craft.notesFor('blender', []), /Subdivision/);
  assert.match(craft.notesFor('blender', []), /same UV layer name/);
  assert.match(unity.inputNote(run, { contents: 'float h = Input.GetAxis("Horizontal");' }), /uses Input\.GetAxis[\s\S]*Keyboard\.current/);
  assert.equal(unity.inputNote(run, { contents: 'var k = Keyboard.current; myInput.GetAxis(1);' }), '');
  assert.equal(unity.inputNote({ unity: { input: 2 } }, { contents: 'Input.GetAxis("x")' }), '');
});

test('DROPs plays at the finish by the rules of any call to that server', async () => {
  const { playedFindings } = require('../src/main/agent-completion');
  const go = async (mode, trust, decision) => {
    const mcp = fakeUnity(), asked = [], findings = [], images = [];
    mcp.servers.get('Unity').config.trust = trust;
    const session = { data: { mode, messages: [], lastUserGoal: { at: 1, text: 'ball game' } }, deps: { mcp }, emit() {}, askPermission: async (_u, p) => { asked.push(p.summary); return { decision }; } };
    const t = { s: {}, run: { gameDirty: new Set(['Unity']) }, opts: { model: 'claude-opus-5-5' }, unityWait: quick };
    return { did: await playedFindings(session, t, findings, images), asked, findings, images, sent: mcp.sent };
  };
  const auto = await go('yolo', true);
  assert.ok(auto.did && !auto.asked.length && /DROPs played the scene/.test(auto.findings[0]) && auto.images.length === 1);
  const far = await go('yolo', false);
  assert.ok(!far.did && !far.sent.length, 'an untrusted server is not used in full auto');
  const no = await go('ask', true, 'deny');
  assert.ok(!no.did && no.asked.length === 1 && !no.sent.length, 'a no means nothing runs');
  assert.ok((await go('ask', true, 'allow')).did);
});

test('a whole turn: the need and the project first, the broken controls found by playing, repaired, played again', async () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { Server } = require('@modelcontextprotocol/sdk/server/index.js');
  const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');
  const { ListToolsRequestSchema, CallToolRequestSchema } = require('@modelcontextprotocol/sdk/types.js');
  const { McpManager } = require('../src/main/mcp');
  const { AgentSession } = require('../src/main/agent');
  const providers = require('../src/main/providers');
  const dead = `DROPS_PLAY\nframes 90\nwho 0 Ball\nidle \ncamera ok\n${unity.KEYS.map((k) => `key ${k} `).join('\n')}\nbad InvalidOperationException: UnityEngine.Input @ Ball.Update () (at Assets/Ball.cs:6)`;
  const inside = fakeUnity({ play: dead }), scripts = [];
  const server = new Server({ name: 'Unity', version: '1' }, { capabilities: { tools: {} } });
  const write = { name: 'create_script', description: 'Create a script', annotations: { destructiveHint: true }, inputSchema: { type: 'object', properties: { path: { type: 'string' }, contents: { type: 'string' } } } };
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [write, { ...TOOL, inputSchema: { type: 'object', properties: { action: { type: 'string' }, code: { type: 'string' } }, required: ['action'] } }] }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    if (params.name === 'create_script') { scripts.push(params.arguments.contents); return { content: [{ type: 'text', text: '{"success":true}' }] }; }
    if (/DROPS_PLAY/.test(params.arguments.code) && /Keyboard/.test(scripts.at(-1))) return { content: [{ type: 'text', text: JSON.stringify({ success: true, data: { result: PLAYED.replace(/^who 1.*\n/m, '') .replace(/;1=[^\n;]*/g, '').replace('unseen 1\n', '') } }) }] };
    const r = await inside.call('mcp__Unity__' + params.name, params.arguments);
    return { content: [{ type: 'text', text: r.text }] };
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  const mcp = new McpManager();
  await mcp.connect('Unity', { command: 'x', trust: true }, false, a);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-t-unity-'));
  const data = { id: 'u', title: 'New session', projectDir: dir, messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {}, mode: 'yolo', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0 } };
  const agent = new AgentSession(data, { send() {}, save() {}, mcp, getSettings: () => ({ completionAudit: false, evidenceCheck: false }), getApiKey: () => 'x', getGeminiKey: () => null });
  const real = providers.callModel, seen = [];
  let step = 0;
  const reply = (...content) => ({ content, model: 'fake', stop_reason: content.some((c) => c.type === 'tool_use') ? 'tool_use' : 'end_turn', usage: {} });
  const script = (contents) => reply({ type: 'tool_use', id: `w${++step}`, name: 'mcp__Unity__create_script', input: { path: 'Assets/Ball.cs', contents } });
  providers.callModel = async (o) => {
    if (!o.tools?.length) return reply({ type: 'text', text: JSON.stringify({ new: true, thing: 'a ball game', purpose: 'roll and collect', search: '', must: ['WASD'], avoid: [] }) });
    const last = JSON.stringify(o.messages.at(-1).content); seen.push(last);
    if (/has NOT run yet/.test(last) || step === 0) return script('float h = Input.GetAxis("Horizontal");');
    if (/no key moves anything/.test(last)) return script('var k = Keyboard.current;');
    return reply({ type: 'text', text: 'The ball game is ready: WASD moves the ball.' });
  };
  try {
    await agent.send('make a small ball game in unity with WASD', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
    const all = seen.join('\n');
    assert.match(all, /has NOT run yet[\s\S]*only the new Input System is on/, 'the need and the project come before the first script');
    assert.match(all, /This uses Input\.GetAxis/, 'said with the call that wrote it');
    assert.match(all, /Ball\.cs:6[\s\S]*no key moves anything/, 'found by playing');
    assert.match(all, /W: Ball \[Player\] moves/, 'played again after the repair');
    assert.match(seen.find((m) => /no key moves anything/.test(m)), /"type":"image"/, 'with the picture of the running game');
    assert.equal(scripts.length, 2);
    assert.equal(inside.state.playing, false);
  } finally { providers.callModel = real; agent.dispose(); await mcp.closeAll(); fs.rmSync(dir, { recursive: true, force: true }); }
});
