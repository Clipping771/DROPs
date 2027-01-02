// Computer use: the safety rules, and a real Windows app driven through UI Automation.
// The mouse/keyboard test moves the real pointer, so it runs only with DROPS_DESKTOP_INPUT=1.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { Desktop, sensitiveText, blockedKeys } = require('../src/main/desktop');

const WIN = process.platform === 'win32';

test('computer use: never types card numbers or keys; Windows-key and app-switching combos are blocked', () => {
  assert.equal(sensitiveText('4111 1111 1111 1111'), 'a card number');
  assert.equal(sensitiveText('Order 1234 5678 to Dhaka'), null);
  assert.equal(sensitiveText('hello world'), null);
  assert.ok(blockedKeys('win+r'));
  assert.ok(blockedKeys('alt+tab'));
  assert.ok(blockedKeys('ctrl+shift+esc'));
  assert.equal(blockedKeys('ctrl+s'), null);
  assert.equal(blockedKeys('enter'), null);
});

function buildApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-desk-app-'));
  const exe = path.join(dir, 'dropsdesktest.exe');
  const src = path.join(__dirname, 'fixtures', 'desk-app.cs');
  execFileSync('powershell.exe', ['-NoProfile', '-Command', `Add-Type -Path '${src}' -OutputAssembly '${exe}' -OutputType WindowsApplication -ReferencedAssemblies System.Windows.Forms,System.Drawing`], { stdio: 'ignore', timeout: 120_000 });
  return exe;
}

function desk(answers = {}) {
  const asked = { apps: [], actions: [], resumes: [] }; const frames = [];
  const d = new Desktop({
    gate: {
      approveApp: async (p, note) => { asked.apps.push([p, note]); return answers.app !== false; },
      approveAction: async (t) => { asked.actions.push(t); return !!answers.action; },
      resume: async (r) => { asked.resumes.push(r); return !!answers.resume; },
    },
    onFrame: (f) => frames.push(f),
  });
  return { d, asked, frames };
}
const kill = (pid) => { try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } };

test('computer use: open an approved app, read it, click and fill by name, refuse passwords and blocked apps, ask before Delete', { skip: !WIN, timeout: 240_000 }, async (t) => {
  const exe = buildApp();
  const { d, asked, frames } = desk({ action: false });
  let pid;
  try {
    const opened = await d.act({ action: 'open', app: exe });
    pid = d.target.pid;
    assert.match(opened.text, /Opened dropsdesktest: "DROPs Desk Test"/);
    assert.deepEqual(asked.apps.map((a) => a[0]), [exe], 'the user approved the exact executable path');
    const read = await d.act({ action: 'read' });
    assert.match(read.text, /Button "Add"/);
    assert.match(read.text, /password field: DROPs never types here/);
    assert.match(read.text, /Count: 0/);

    let c1;
    try {
      c1 = await d.act({ action: 'click', target: 'Add' });
    } catch (e) {
      if (!process.env.CI && /no window in front/i.test(String(e?.message || e))) {
        return t.skip('Windows session has no active foreground desktop');
      }
      throw e;
    }
    assert.match(c1.text, /Clicked Button "Add" \(invoke, without moving the mouse\)\. The window changed\./);
    await d.act({ action: 'type', target: 'Note', text: 'hello' });
    await d.act({ action: 'click', target: 'Add' });
    assert.match((await d.act({ action: 'read' })).text, /Count: 2 · hello/);

    await assert.rejects(d.act({ action: 'type', target: 'Password', text: 'secret' }), /password field/);
    await assert.rejects(d.act({ action: 'type', target: 'Note', text: 'card 4111 1111 1111 1111' }), /never types a card number/);

    await assert.rejects(d.act({ action: 'click', target: 'Delete all' }), /did not allow clicking "Delete all"/);
    assert.match(asked.actions[0], /Click "Delete all"/);
    assert.doesNotMatch((await d.act({ action: 'read' })).text, /Deleted/, 'not clicked without the OK');

    await assert.rejects(d.act({ action: 'focus', app: 'explorer' }), /system or security program|No open window/);
    await assert.rejects(d.act({ action: 'open', app: 'regedit' }), /system or security program/);
    await assert.rejects(d.act({ action: 'key', keys: 'win+r' }), /Windows key/);

    const shot = await d.act({ action: 'screenshot' });
    assert.equal(shot.images.length, 1);
    assert.match(shot.text, /Screenshot of dropsdesktest/);
    const list = await d.act({ action: 'windows' });
    assert.match(list.text, /dropsdesktest: "DROPs Desk Test"/);
    assert.doesNotMatch(list.text.replace(/dropsdesktest.*\n?/g, ''), /"/, 'titles of apps the user did not approve stay hidden');
    assert.ok(frames.length >= 3, 'the live pane got frames');
  } finally { if (pid) kill(pid); d.close(); }
});

test('computer use: several steps in one call pass the same checks, stop at the first that fails, and say what was done', { skip: !WIN, timeout: 240_000 }, async (t) => {
  const exe = buildApp();
  const { d, asked } = desk({ action: false });
  let pid;
  const click = (target) => ({ action: 'click', target }), read = { action: 'read' };
  try {
    let r;
    try { r = await d.act({ action: 'steps', steps: [{ action: 'open', app: exe }, { action: 'type', target: 'Note', text: 'hello' }, click('Add'), click('Add'), read] }); } catch (e) {
      if (!process.env.CI && /no window in front/i.test(String(e?.message || e))) return t.skip('Windows session has no active foreground desktop');
      throw e;
    } finally { pid = d.target?.pid; }
    assert.match(r.text, /^1\. Opened[\s\S]*\n5\. [\s\S]*Count: 2 · hello/);
    assert.equal(asked.apps.length, 1, 'the app is asked for once, as with single actions');

    // A dangerous button in the middle still asks; nothing after it happens.
    await assert.rejects(d.act({ action: 'steps', steps: [click('Add'), click('Delete all'), click('Add')] }), (e) => {
      assert.match(e.message, /^Step 2 \(click\) failed: The user did not allow clicking "Delete all"\. The 1 after it was not done\.\nDone before it, do not repeat:\n1\. Clicked/);
      return true;
    });
    assert.match((await d.act(read)).text, /Count: 3 · hello/);
    await assert.rejects(d.act({ action: 'steps', steps: [{ action: 'type', target: 'Password', text: 'x' }] }), /password field/);
    await assert.rejects(d.act({ action: 'steps', steps: [{ action: 'focus', app: 'regedit' }, click('Add')] }), /Nothing was done before it/);

    // A list that is wrong does nothing at all; a list a small model sent as text is read.
    await assert.rejects(d.act({ action: 'steps', steps: [click('Add'), { target: 'Add' }] }), /Step 2 needs an action[\s\S]*Nothing was done/);
    await assert.rejects(d.act({ action: 'steps', steps: [{ action: 'steps', steps: [click('Add')] }] }), /Nothing was done/);
    await assert.rejects(d.act({ action: 'steps', steps: Array(21).fill(click('Add')) }), /At most 20 steps/);
    await assert.rejects(d.act({ action: 'steps', steps: [click('Add')] }, AbortSignal.abort()), /Stopped/);
    await d.act({ action: 'steps', steps: JSON.stringify([click('Add')]) });
    assert.match((await d.act(read)).text, /Count: 4 · hello/);

    // Waiting for something by its name, or for it to go.
    assert.match((await d.act({ action: 'wait', target: 'Add', seconds: 5 })).text, /"Add" is there now/);
    await assert.rejects(d.act({ action: 'wait', target: 'Add', gone: true, seconds: 1 }), /"Add" was still there after 1 s/);
    await assert.rejects(d.act({ action: 'wait', target: 'Finished', seconds: 1 }), /did not show up after 1 s/);

    // A part in full size; clicks keep the coordinates of the whole screenshot.
    await d.act({ action: 'screenshot' });
    const whole = d.lastShot, z = await d.act({ action: 'zoom', x: 10, y: 10, x2: 110, y2: 60 });
    const png = Buffer.from(z.images[0].source.data, 'base64');
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [Math.round(100 / whole.scale), Math.round(50 / whole.scale)]);
    assert.equal(d.lastShot, whole);
    await assert.rejects(d.act({ action: 'zoom', x: 10, y: 10, x2: 99999, y2: 60 }), /outside the screenshot/);
  } finally { if (pid) kill(pid); d.close(); }
});

// Every click was followed by a fixed wait and then by a second call of the model, only to see what the click had done.
test('computer use: a click answers quickly and says what it changed, and the numbers of the last read stay right', { skip: !WIN, timeout: 240_000 }, async (t) => {
  const exe = buildApp(), { d } = desk({ action: true }); let pid;
  try {
    await d.act({ action: 'open', app: exe }); pid = d.target.pid;
    const blind = await d.act({ action: 'click', target: 'Add' }).catch((e) => { if (!process.env.CI && /no window in front/i.test(e.message)) return null; throw e; }); if (!blind) return t.skip('Windows session has no active foreground desktop');
    assert.doesNotMatch(blind.text, /Count: 1/, 'nothing was read yet: nothing to compare with');
    const read = (await d.act({ action: 'read' })).text, add = Number(/\[(\d+)\] Button "Add"/.exec(read)[1]), times = [];
    for (let i = 2; i < 7; i++) { const at = performance.now(), r = await d.act({ action: 'click', element: add }); times.push(performance.now() - at); assert.match(r.text, new RegExp(`Now: \\[\\d+\\] Text "Count: ${i}"`)); assert.doesNotMatch(r.text, /Delete all/, 'only what is new'); }
    times.sort((a, b) => a - b); assert.ok(times[2] < (process.env.CI ? 1500 : 600), `a click took ${Math.round(times[2])} ms`);
    const many = await d.act({ action: 'steps', steps: [{ action: 'click', element: add }, { action: 'type', target: 'Note', text: 'hi' }, { action: 'click', element: add }] }); assert.equal(many.text.split('Now:').length, 2, 'once, after the last step'); assert.match(many.text, /Count: 8 · hi/);
    assert.match((await d.act({ action: 'click', target: 'Delete all' })).text, /Now: \[\d+\] Text "Deleted"/);
  } finally { if (pid) kill(pid); d.close(); }
});

test('computer use: the user can say no to an app', { skip: !WIN, timeout: 120_000 }, async () => {
  const exe = buildApp();
  const { d } = desk({ app: false });
  try {
    await assert.rejects(d.act({ action: 'open', app: exe }), /did not allow DROPs to open/);
    assert.equal(d.target, null);
  } finally { d.close(); }
});

test('computer use: real mouse and keyboard (moves the pointer; DROPS_DESKTOP_INPUT=1)', { skip: !WIN || process.env.DROPS_DESKTOP_INPUT !== '1', timeout: 180_000 }, async () => {
  const exe = buildApp();
  const { d } = desk({ action: true });
  let pid;
  try {
    await d.act({ action: 'open', app: exe }); pid = d.target.pid;
    await d.act({ action: 'screenshot' });
    const note = (await d.h.call('find', { hwnd: d.target.hwnd, name: 'Note' })).matches[0];
    const toImg = (r, winRect) => [((r[0] + r[2]) / 2 - winRect[0]) * d.lastShot.scale, ((r[1] + r[3]) / 2 - winRect[1]) * d.lastShot.scale];
    const [nx, ny] = toImg(note.rect, d.lastShot.rect);
    await d.act({ action: 'click', x: nx, y: ny });
    await d.act({ action: 'type', text: 'typed' });
    await d.act({ action: 'key', keys: 'end' });
    await d.act({ action: 'screenshot' });
    const add = (await d.h.call('find', { hwnd: d.target.hwnd, name: 'Add' })).matches[0];
    const [ax, ay] = toImg(add.rect, d.lastShot.rect);
    const r = await d.act({ action: 'click', x: ax, y: ay });
    assert.match(r.text, /Clicked Button "Add"\. The window changed\./);
    assert.match((await d.act({ action: 'read' })).text, /Count: 1 · typed/);
  } catch (err) {
    if (d.lastCursorDiag) console.error('[desktop-test:cursorDiag]', JSON.stringify(d.lastCursorDiag));
    throw err;
  } finally { if (pid) kill(pid); d.close(); }
});

test('desktop focus & coordinate ordering: brings occluded target to front before checkPoint and refuses occluded points after focus', async () => {
  function createMockHelper({ targetStaysOccluded = false, movedAfterFocus = false, occludeAfterDanger = false, updatedElemRect = null } = {}) {
    const targetWin = { hwnd: 101, pid: 2001, process: 'dropsdesktest', title: 'DROPs Desk Test', rect: [100, 100, 520, 360] };
    const movedWin = { ...targetWin, rect: [300, 220, 720, 480] };
    const braveWin = { hwnd: 202, pid: 9001, process: 'brave', title: 'Brave', rect: [0, 0, 1920, 1080] };
    let focused = false;
    let approvedDanger = false;
    const ops = [];
    let frameSeq = 0;

    return {
      ops,
      stop() {},
      async call(op, args = {}) {
        ops.push({ op, args });
        if (op === 'info') {
          return { ok: true, window: movedAfterFocus && focused ? movedWin : { ...targetWin } };
        }
        if (op === 'state') {
          return {
            ok: true,
            esc: false,
            cursor: [10, 10],
            foreground: focused ? { ...targetWin } : { ...braveWin },
          };
        }
        if (op === 'focus') {
          focused = true;
          return { ok: true, window: movedAfterFocus ? movedWin : { ...targetWin } };
        }
        if (op === 'shot') {
          frameSeq++;
          return { ok: true, data: '', hash: `h${frameSeq}`, width: 420, height: 260, scale: 1, rect: movedAfterFocus && focused ? movedWin.rect : targetWin.rect };
        }
        if (op === 'at') {
          if (targetStaysOccluded || (occludeAfterDanger && approvedDanger)) {
            return { ok: true, window: { ...braveWin }, element: null };
          }
          if (!focused) {
            return { ok: true, window: { ...braveWin }, element: null };
          }
          const rect = movedAfterFocus ? movedWin.rect : targetWin.rect;
          if (movedAfterFocus && (args.x < rect[0] || args.y < rect[1] || args.x > rect[2] || args.y > rect[3])) {
            return { ok: true, window: { ...braveWin }, element: null };
          }
          if (occludeAfterDanger) {
            approvedDanger = true;
            return { ok: true, window: { ...targetWin }, element: { name: 'Delete all', type: 'Button', pid: 2001 } };
          }
          return { ok: true, window: { ...targetWin }, element: { name: 'Add', type: 'Button', pid: 2001 } };
        }
        if (op === 'find') {
          return { ok: true, matches: [{ n: 0, name: 'Close', type: 'Button', pid: 2001, enabled: true, rect: [120, 120, 180, 150] }] };
        }
        if (op === 'element') {
          return { ok: true, element: { n: 0, name: 'Close', type: 'Button', pid: 2001, enabled: true, rect: updatedElemRect || [120, 120, 180, 150] } };
        }
        if (op === 'invoke') return { ok: true, how: 'none' };
        if (op === 'click' || op === 'scroll' || op === 'drag') return { ok: true, cursor: [args.x, args.y] };
        return { ok: true };
      },
    };
  }

  // 1. Occluded behind Brave initially: coordinate click must focus first, use fresh rect after move, then pass checkPoint
  const h1 = createMockHelper({ movedAfterFocus: true });
  const d1 = new Desktop({ gate: { approveApp: async () => true, approveAction: async () => true, resume: async () => true }, helper: h1 });
  d1.allowed.add('dropsdesktest');
  d1.target = { hwnd: 101, pid: 2001, process: 'dropsdesktest', title: 'DROPs Desk Test', rect: [100, 100, 520, 360] };
  await d1.act({ action: 'screenshot' });
  const res = await d1.act({ action: 'click', x: 50, y: 40 });
  assert.match(res.text, /Clicked Button "Add"/);
  const focusIdx = h1.ops.findIndex((o) => o.op === 'focus');
  const atIdx = h1.ops.findIndex((o) => o.op === 'at');
  const clickOp = h1.ops.find((o) => o.op === 'click');
  assert.ok(focusIdx >= 0 && atIdx > focusIdx, 'focus must run before checkPoint (at)');
  assert.deepEqual([clickOp.args.x, clickOp.args.y], [350, 260], 'coordinate mapping must use post-focus window rect');

  // 2. Scroll and drag (pointer) must also focus before checkPoint
  const h2 = createMockHelper();
  const d2 = new Desktop({ gate: { approveApp: async () => true, approveAction: async () => true, resume: async () => true }, helper: h2 });
  d2.allowed.add('dropsdesktest');
  d2.target = { hwnd: 101, pid: 2001, process: 'dropsdesktest', title: 'DROPs Desk Test', rect: [100, 100, 520, 360] };
  await d2.act({ action: 'screenshot' });
  await d2.act({ action: 'scroll', x: 40, y: 40, amount: 2 });
  assert.ok(h2.ops.findIndex((o) => o.op === 'focus') < h2.ops.findIndex((o) => o.op === 'at'));
  h2.ops.length = 0;
  await d2.act({ action: 'drag', x: 40, y: 40, x2: 80, y2: 80 });
  assert.ok(h2.ops.findIndex((o) => o.op === 'focus') < h2.ops.findIndex((o) => o.op === 'at'));

  // 3. Security restriction preserved: if another window still covers point after focus, click & drag fail closed
  const h3 = createMockHelper({ targetStaysOccluded: true });
  const d3 = new Desktop({ gate: { approveApp: async () => true, approveAction: async () => true, resume: async () => true }, helper: h3 });
  d3.allowed.add('dropsdesktest');
  d3.target = { hwnd: 101, pid: 2001, process: 'dropsdesktest', title: 'DROPs Desk Test', rect: [100, 100, 520, 360] };
  await d3.act({ action: 'screenshot' });
  await assert.rejects(d3.act({ action: 'click', x: 50, y: 40 }), /That point is over brave, not dropsdesktest/);
  assert.equal(h3.ops.some((o) => o.op === 'click'), false);
  await assert.rejects(d3.act({ action: 'drag', x: 40, y: 40, x2: 80, y2: 80 }), /That point is over brave, not dropsdesktest/);
  assert.equal(h3.ops.some((o) => o.op === 'drag'), false);

  // 4. Dangerous coordinate click re-verifies foreground & checkPoint after user approval prompt
  const h4 = createMockHelper({ occludeAfterDanger: true });
  const d4 = new Desktop({ gate: { approveApp: async () => true, approveAction: async () => true, resume: async () => true }, helper: h4 });
  d4.allowed.add('dropsdesktest');
  d4.target = { hwnd: 101, pid: 2001, process: 'dropsdesktest', title: 'DROPs Desk Test', rect: [100, 100, 520, 360] };
  await d4.act({ action: 'screenshot' });
  await assert.rejects(d4.act({ action: 'click', x: 50, y: 40 }), /That point is over brave, not dropsdesktest/);
  assert.equal(h4.ops.some((o) => o.op === 'click'), false);

  // 5. Element-fallback click refreshes element bounds after beforeInput()
  const h5 = createMockHelper({ updatedElemRect: [210, 220, 250, 260] });
  const d5 = new Desktop({ gate: { approveApp: async () => true, approveAction: async () => true, resume: async () => true }, helper: h5 });
  d5.allowed.add('dropsdesktest');
  d5.target = { hwnd: 101, pid: 2001, process: 'dropsdesktest', title: 'DROPs Desk Test', rect: [100, 100, 520, 360] };
  await d5.act({ action: 'click', target: 'Close' });
  const elClick = h5.ops.find((o) => o.op === 'click');
  assert.deepEqual([elClick.args.x, elClick.args.y], [230, 240], 'element fallback must click refreshed element center');
});

// ---------- through the agent ----------
const providers = require('../src/main/providers');
const { AgentSession } = require('../src/main/agent');
const realCallModel = providers.callModel;
function agentWith(script, settings = {}, onEvent = () => {}) {
  let i = 0;
  providers.callModel = async (o) => {
    if (!o.tools.length) return { content: [{ type: 'text', text: '[]' }], usage: {} };
    const st = script[i++] || { text: 'done' };
    return { content: st.tool ? [{ type: 'tool_use', id: 't' + i, name: st.tool, input: st.input }] : [{ type: 'text', text: st.text }], stop_reason: st.tool ? 'tool_use' : 'end_turn', usage: {} };
  };
  const data = { id: 's', title: 'x', projectDir: os.tmpdir(), messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {}, usage: {} };
  const agent = new AgentSession(data, { send: (_id, type, p) => onEvent(agent, type, p), save: () => {}, getSettings: () => ({ autoVerify: false, completionAudit: false, uiCheck: false, ...settings }), getApiKey: () => 'x', getGeminiKey: () => '' });
  return { agent, data };
}
const results = (data) => data.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === 'tool_result').map((b) => String(b.content));

test('computer tool: asks for each app in Ask mode, then reads and clicks; off in Settings means off', { skip: !WIN, timeout: 240_000 }, async (t) => {
  const exe = buildApp();
  const perms = []; let pid;
  const { agent, data } = agentWith([
    { tool: 'computer', input: { action: 'open', app: exe } },
    { tool: 'computer', input: { action: 'click', target: 'Add' } },
    { tool: 'computer', input: { action: 'read' } },
    { text: 'Done' },
  ], {}, (a, type, p) => { if (type === 'permission') { perms.push(p); setImmediate(() => a.respond(p.reqId, 'allow')); } });
  try {
    await agent.send('Open the test app and press Add', { model: 'claude-opus-5-5', effort: 'low', mode: 'ask' });
    pid = agent.desktop?.target?.pid;
    assert.equal(perms.length, 1);
    assert.equal(perms[0].kind, 'computer');
    assert.ok(perms[0].summary.includes(`Let DROPs use ${exe}`));
    const r = results(data);
    if (!process.env.CI && /no window in front/i.test(String(r[1] || ''))) {
      return t.skip('Windows session has no active foreground desktop');
    }
    assert.match(r[1], /Clicked Button "Add"/);
    assert.match(r[2], /Count: 1/);
  } finally { if (pid) kill(pid); agent.dispose(); providers.callModel = realCallModel; }

  const off = agentWith([{ tool: 'computer', input: { action: 'windows' } }, { text: 'ok' }], { computerUse: false });
  try {
    await off.agent.send('x', { model: 'claude-opus-5-5', effort: 'low', mode: 'yolo' });
    assert.match(results(off.data)[0], /turned off in Settings/);
  } finally { off.agent.dispose(); providers.callModel = realCallModel; }
});

test('mouse takeover tracking: distinguishes automation moves from external moves, clears stale cursor, preserves Esc latch, and stays fail-closed across repeated runs', async () => {
  function createTakeoverHarness({ dropAfterInputCursor = false, returnClampedCursor = null } = {}) {
    const win = { hwnd: 501, pid: 3001, process: 'dropsdesktest', title: 'DROPs Desk Test', rect: [100, 100, 520, 360] };
    let cursor = [40, 40];
    let esc = false;
    let tick = 1000;
    let frame = 0;
    let typed = '';
    let noteText = '';
    const ops = [];

    return {
      ops,
      setExternalCursor(x, y, advanceTick = true) { cursor = [x, y]; if (advanceTick) tick += 50; },
      pressEsc() { esc = true; tick += 50; },
      getState() { return { cursor: [...cursor], esc, tick, typed, noteText }; },
      stop() {},
      async call(op, args = {}) {
        ops.push({ op, args });
        if (op === 'info' || op === 'focus') return { ok: true, window: { ...win } };
        if (op === 'windows') return { ok: true, windows: [{ ...win }] };
        if (op === 'launch') return { ok: true, pid: win.pid };
        if (op === 'state') {
          const out = { ok: true, esc, cursor: [...cursor], inputTick: tick, foreground: { ...win } };
          if (args.consumeEsc !== false) esc = false;
          return out;
        }
        if (op === 'shot') return { ok: true, data: '', hash: `h${++frame}`, width: 420, height: 260, scale: 1, rect: [...win.rect] };
        if (op === 'find') {
          if (args.name === 'Note') return { ok: true, matches: [{ n: 0, name: 'Note', type: 'Edit', pid: win.pid, enabled: true, rect: [120, 120, 380, 145] }] };
          if (args.name === 'Add') return { ok: true, matches: [{ n: 1, name: 'Add', type: 'Button', pid: win.pid, enabled: true, rect: [120, 240, 220, 280] }] };
          return { ok: true, matches: [{ n: 2, name: 'Delete all', type: 'Button', pid: win.pid, enabled: true, rect: [240, 240, 340, 280] }] };
        }
        if (op === 'at') {
          const isDel = args.x >= 240 && args.x <= 340 && args.y >= 240 && args.y <= 280;
          return { ok: true, window: { ...win }, element: { name: isDel ? 'Delete all' : 'Note', type: isDel ? 'Button' : 'Edit', pid: win.pid } };
        }
        if (op === 'focused') return { ok: true, element: { name: 'Note', type: 'Edit', pid: win.pid, password: false } };
        if (op === 'click') {
          if (dropAfterInputCursor) { cursor = [args.x, args.y]; return { ok: true }; }
          const settled = returnClampedCursor ? returnClampedCursor(args.x, args.y) : [args.x, args.y];
          cursor = settled;
          tick += 10;
          return { ok: true, cursor: [...settled], targetCursor: [args.x, args.y], inputTick: tick };
        }
        if (op === 'scroll' || op === 'drag') {
          const tx = op === 'drag' ? args.x2 : args.x;
          const ty = op === 'drag' ? args.y2 : args.y;
          cursor = [tx, ty];
          tick += 10;
          return { ok: true, cursor: [...cursor], targetCursor: [tx, ty], inputTick: tick };
        }
        if (op === 'type') {
          typed += args.text || '';
          noteText += args.text || '';
          tick += 10;
          return { ok: true, cursor: [...cursor], inputTick: tick };
        }
        if (op === 'keys') {
          tick += 10;
          return { ok: true, cursor: [...cursor], inputTick: tick };
        }
        return { ok: true };
      },
    };
  }

  // 1. Rapid automation sequence (click -> type -> key -> click -> scroll -> drag) synchronizes cursor without false takeover
  const h1 = createTakeoverHarness();
  const d1 = new Desktop({ gate: { approveApp: async () => true, approveAction: async () => true, resume: async () => false }, helper: h1 });
  d1.allowed.add('dropsdesktest');
  d1.target = { hwnd: 501, pid: 3001, process: 'dropsdesktest', title: 'DROPs Desk Test', rect: [100, 100, 520, 360] };
  await d1.act({ action: 'screenshot' });
  await d1.act({ action: 'click', x: 150, y: 32 });
  assert.equal(d1.lastCursorDiag.origin, 'none');
  await d1.act({ action: 'type', text: 'hello' });
  assert.equal(d1.lastCursorDiag.origin, 'automation-synced');
  assert.equal(d1.lastCursorDiag.delta, 0);
  await d1.act({ action: 'key', keys: 'end' });
  await d1.act({ action: 'click', x: 70, y: 160 });
  assert.equal(d1.lastCursorDiag.origin, 'automation-synced');
  await d1.act({ action: 'scroll', x: 80, y: 100, amount: 2 });
  await d1.act({ action: 'drag', x: 40, y: 40, x2: 120, y2: 120 });
  assert.deepEqual(d1.lastCursor, [220, 220]);

  // 2. Settled cursor slightly offset from requested point stays synced; missing cursor clears safely instead of going stale
  const h2 = createTakeoverHarness({ returnClampedCursor: (x, y) => [x - 2, y + 3] });
  const d2 = new Desktop({ gate: { approveApp: async () => true, approveAction: async () => true, resume: async () => false }, helper: h2 });
  d2.allowed.add('dropsdesktest');
  d2.target = { hwnd: 501, pid: 3001, process: 'dropsdesktest', title: 'DROPs Desk Test', rect: [100, 100, 520, 360] };
  await d2.act({ action: 'screenshot' });
  await d2.act({ action: 'click', x: 100, y: 50 });
  assert.deepEqual(d2.lastAutoCursor, [200, 150]);
  assert.deepEqual(d2.lastCursor, [198, 153]);
  await d2.act({ action: 'type', text: 'ok' });
  assert.equal(d2.lastCursorDiag.delta, 0);

  const hNoCur = {
    async call(op) {
      if (op === 'info' || op === 'focus') return { ok: true, window: { hwnd: 501, pid: 3001, process: 'dropsdesktest', title: 'DROPs', rect: [100, 100, 520, 360] } };
      if (op === 'state') return { ok: true, esc: false, cursor: null, foreground: { hwnd: 501, pid: 3001, process: 'dropsdesktest', title: 'DROPs', rect: [100, 100, 520, 360] } };
      if (op === 'shot') return { ok: true, data: '', hash: 'h1', width: 420, height: 260, scale: 1, rect: [100, 100, 520, 360] };
      if (op === 'at') return { ok: true, window: { hwnd: 501, pid: 3001, process: 'dropsdesktest' }, element: { name: 'Note', type: 'Edit', pid: 3001 } };
      return { ok: true };
    },
    stop() {},
  };
  const dNoCur = new Desktop({ gate: { approveApp: async () => true, approveAction: async () => true, resume: async () => false }, helper: hNoCur });
  dNoCur.allowed.add('dropsdesktest');
  dNoCur.target = { hwnd: 501, pid: 3001, process: 'dropsdesktest', title: 'DROPs', rect: [100, 100, 520, 360] };
  dNoCur.lastCursor = [10, 10];
  await dNoCur.afterInput({}, { op: 'click', targetCursor: [200, 200] });
  assert.equal(dNoCur.lastCursor, null, 'missing post-input cursor must clear stale state');

  // 3. Genuine external mouse movement (>25px) stops automation immediately (with OR without inputTick advance), while <=25px is allowed
  for (const advanceTick of [true, false]) {
    const hExt = createTakeoverHarness();
    let resumeCalls = 0;
    const dExt = new Desktop({ gate: { approveApp: async () => true, approveAction: async () => true, resume: async () => { resumeCalls++; return false; } }, helper: hExt });
    dExt.allowed.add('dropsdesktest');
    dExt.target = { hwnd: 501, pid: 3001, process: 'dropsdesktest', title: 'DROPs Desk Test', rect: [100, 100, 520, 360] };
    await dExt.act({ action: 'screenshot' });
    await dExt.act({ action: 'click', x: 150, y: 32 }); // moves to (250, 132)
    hExt.setExternalCursor(310, 200, advanceTick);
    let stoppedErr = null;
    await assert.rejects(dExt.act({ action: 'type', text: 'must-not-type' }), (e) => { stoppedErr = e; return /user moved the mouse and took over/.test(e.message); });
    assert.equal(resumeCalls, 1);
    assert.equal(hExt.getState().typed, '', 'type must never execute after takeover');
    assert.equal(stoppedErr.cursorDiag.triggered, true);
    assert.equal(stoppedErr.cursorDiag.threshold, 25);
    assert.equal(stoppedErr.cursorDiag.origin, advanceTick ? 'external-input' : 'external-cursor-shift');
  }

  const hJitter = createTakeoverHarness();
  const dJitter = new Desktop({ gate: { approveApp: async () => true, approveAction: async () => true, resume: async () => false }, helper: hJitter });
  dJitter.allowed.add('dropsdesktest');
  dJitter.target = { hwnd: 501, pid: 3001, process: 'dropsdesktest', title: 'DROPs Desk Test', rect: [100, 100, 520, 360] };
  await dJitter.act({ action: 'screenshot' });
  await dJitter.act({ action: 'click', x: 150, y: 32 });
  hJitter.setExternalCursor(262, 144, false); // sqrt(12^2 + 12^2) ~= 16.97 <= 25
  await dJitter.act({ action: 'type', text: 'within-threshold' });
  assert.equal(hJitter.getState().typed, 'within-threshold');

  // 4. Stale cursor clears across resetRequest(), focus, open(), and danger approval; after()/ensureForeground() preserve Esc latch
  const hLife = createTakeoverHarness();
  const dLife = new Desktop({ gate: { approveApp: async () => true, approveAction: async () => true, resume: async () => false }, helper: hLife });
  dLife.allowed.add('dropsdesktest');
  dLife.target = { hwnd: 501, pid: 3001, process: 'dropsdesktest', title: 'DROPs Desk Test', rect: [100, 100, 520, 360] };
  await dLife.act({ action: 'screenshot' });
  await dLife.act({ action: 'click', x: 150, y: 32 });
  hLife.setExternalCursor(800, 600);
  dLife.resetRequest();
  assert.equal(dLife.lastCursor, null);
  await dLife.act({ action: 'type', text: 'after-reset' });

  // User moves cursor while clicking danger prompt for "Delete all" at (190, 160) -> (290, 260): approval resets stale cursor
  await dLife.act({ action: 'click', x: 190, y: 160 });
  assert.equal(dLife.lastCursorDiag.delta, 0);

  // Esc pressed before after() finishes is NOT swallowed by after()'s state poll and triggers on the next beforeInput()
  hLife.pressEsc();
  await dLife.after('Clicked', 'prev-hash');
  assert.equal(hLife.getState().esc, true, 'after() must use consumeEsc: false');
  await assert.rejects(dLife.act({ action: 'type', text: 'after-esc' }), /user pressed Esc/);

  // 5. Five consecutive full sequences pass cleanly without stale state leakage
  const sharedHelper = createTakeoverHarness();
  const reused = new Desktop({ gate: { approveApp: async () => true, approveAction: async () => true, resume: async () => false }, helper: sharedHelper });
  for (let run = 0; run < 5; run++) {
    reused.resetRequest();
    await reused.act({ action: 'open', app: 'dropsdesktest' });
    await reused.act({ action: 'screenshot' });
    const note = (await reused.h.call('find', { hwnd: reused.target.hwnd, name: 'Note' })).matches[0];
    const [nx, ny] = [((note.rect[0] + note.rect[2]) / 2 - reused.lastShot.rect[0]), ((note.rect[1] + note.rect[3]) / 2 - reused.lastShot.rect[1])];
    await reused.act({ action: 'click', x: nx, y: ny });
    await reused.act({ action: 'type', text: `r${run}` });
    await reused.act({ action: 'key', keys: 'end' });
    await reused.act({ action: 'screenshot' });
    const add = (await reused.h.call('find', { hwnd: reused.target.hwnd, name: 'Add' })).matches[0];
    const [ax, ay] = [((add.rect[0] + add.rect[2]) / 2 - reused.lastShot.rect[0]), ((add.rect[1] + add.rect[3]) / 2 - reused.lastShot.rect[1])];
    await reused.act({ action: 'click', x: ax, y: ay });
  }
});

test('desktop permission can be scoped to the approved process instead of its name', async () => {
  const approvals = [];
  const d = new Desktop({
    bindApprovalToProcess: true,
    gate: { approveApp: async (app) => { approvals.push(app); return approvals.length === 1; } },
  });
  const first = { process: 'Paint', pid: 111, hwnd: 'a' };
  await d.approve(first);
  await d.approve({ ...first, hwnd: 'b' });
  await assert.rejects(d.approve({ ...first, pid: 222, hwnd: 'c' }), /did not allow/);
  assert.deepEqual(approvals, ['Paint', 'Paint']);
});
