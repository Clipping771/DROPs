// @ts-check
const test = require('node:test');
const assert = require('node:assert/strict');
const { TaskManager } = require('../src/main/tasks');

function createHarness() {
  const agents = new Map();
  const events = [];
  const saved = new Map();

  function makeMockAgent(id, projectDir = process.cwd()) {
    let abortCtrl = null;
    let releaseSend = null;
    const pending = new Map();
    const agent = {
      data: {
        id,
        title: 'Session ' + id,
        projectDir,
        model: 'test-model',
        effort: 'medium',
        mode: 'ask',
        messages: [],
        turns: [],
        compactions: [],
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, context: 0, requests: 0 },
      },
      busy: false,
      _executedToolIds: new Set(),
      pending,
      abort: null,
      _currentTaskId: null,
      _release: (reply = 'done') => releaseSend?.(reply),
      askPermission: (reqId) => new Promise((resolve) => {
        pending.set(reqId, resolve);
        events.push({ sessionId: agent.data.id, type: 'permission', reqId });
      }),
      respond: (reqId, decision) => {
        const fn = pending.get(reqId);
        if (fn) { pending.delete(reqId); fn({ decision }); }
      },
      stop: () => {
        abortCtrl?.abort();
        for (const [reqId, fn] of pending.entries()) {
          pending.delete(reqId);
          fn({ decision: 'deny', feedback: 'Cancelled by user.' });
        }
      },
      send: async (prompt, _opts, _images, extra = {}) => {
        agent.busy = true;
        abortCtrl = extra.abortController || new AbortController();
        agent.abort = abortCtrl;
        agent.data.messages.push({ role: 'user', content: prompt });
        agent._executedToolIds.add(`tool_${prompt.slice(0, 8)}`);
        agent.data.usage.cost += prompt.includes('long') ? 1.5 : 0.1;

        if (prompt.includes('long')) {
          await new Promise((resolve) => {
            releaseSend = (reply) => {
              agent.data.messages.push({ role: 'assistant', content: reply });
              resolve();
            };
            abortCtrl.signal.addEventListener('abort', () => {
              resolve();
            }, { once: true });
          });
        } else {
          agent.data.messages.push({ role: 'assistant', content: `Immediate answer to: ${prompt}` });
        }
        agent.busy = false;
        agent.abort = null;
        return agent.data;
      },
    };
    return agent;
  }

  let seq = 0;
  const tm = new TaskManager({
    getAgent: (id) => agents.get(id),
    sendEvent: (id, type, p) => events.push({ sessionId: id, type, ...p }),
    store: { saveSession: (d) => saved.set(d.id, d) },
    detachToBackground: (sid) => {
      const running = agents.get(sid);
      const bgId = `bg-${++seq}`;
      running.data.id = bgId;
      running.data.isBackground = true;
      running.data.parentSessionId = sid;
      agents.delete(sid);
      agents.set(bgId, running);
      for (const active of tm.activeTasks.values()) {
        if (active.task.session_id === sid && active.task.status === 'running') {
          active.task.session_id = bgId;
          active.task.isBackground = true;
        }
      }
      const fg = makeMockAgent(sid, running.data.projectDir);
      agents.set(sid, fg);
      return { bgId, bgSession: running.data, fgSession: fg.data, taskId: running._currentTaskId };
    },
  });

  return { tm, agents, events, makeMockAgent };
}

test('split: message-during-run gets immediate foreground answer and background completes independently with isolated state', async () => {
  const { tm, agents, events, makeMockAgent } = createHarness();
  const fgId = 'fg-1';
  const initialAgent = makeMockAgent(fgId);
  agents.set(fgId, initialAgent);

  // Start long running task
  const r1 = await tm.submitTask({ session_id: fgId, workspace_id: process.cwd(), prompt: 'long running task' }, { action: 'split' });
  assert.equal(r1.queued, false);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(initialAgent.busy, true);

  // Send a new message mid-run -> splits running task to background and runs foreground immediately
  const r2 = await tm.submitTask({ session_id: fgId, workspace_id: process.cwd(), prompt: 'quick question' }, { action: 'split' });
  assert.equal(r2.split, true);
  assert.equal(r2.queued, false);
  const bgId = r2.backgroundSessionId;
  assert.ok(bgId && bgId !== fgId);

  // Wait for foreground task to finish immediately while background is still running
  await new Promise((r) => setTimeout(r, 30));
  const fgAgent = agents.get(fgId);
  const bgAgent = agents.get(bgId);
  assert.equal(fgAgent.busy, false);
  assert.equal(bgAgent.busy, true);
  assert.match(fgAgent.data.messages[1].content, /Immediate answer to: quick question/);

  // Isolated mutable state: separate _executedToolIds and separate usage/cost
  assert.notEqual(fgAgent._executedToolIds, bgAgent._executedToolIds);
  assert.equal(fgAgent.data.usage.cost, 0.1);
  assert.equal(bgAgent.data.usage.cost, 1.5);

  // Now complete background job
  bgAgent._release('Background job finished!');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(bgAgent.busy, false);
  const bgEndEv = events.find((e) => e.sessionId === bgId && e.type === 'task-ended');
  assert.ok(bgEndEv, 'task-ended event emitted for background session');
  assert.equal(bgEndEv.isBackground, true);
  assert.equal(bgEndEv.summary, 'Background job finished!');
});

test('split: a rapid follow-up waits for the foreground task to start', async () => {
  const { tm, agents, makeMockAgent } = createHarness();
  const fgId = 'fg-delayed-split';
  agents.set(fgId, makeMockAgent(fgId));
  const send = (prompt, action = 'queue') => tm.submitTask({
    session_id: fgId, workspace_id: process.cwd(), prompt,
  }, { action });
  await send('long background');
  const detach = tm.deps.detachToBackground;
  let release;
  const save = new Promise((resolve) => { release = resolve; });
  tm.deps.detachToBackground = async (id) => {
    const split = detach(id);
    await save;
    return split;
  };
  const start = send('long foreground', 'split');
  const later = send('quick follow-up');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(agents.get(fgId).data.messages, []);
  release();
  const split = await start;
  assert.equal((await later).queued, true);
  agents.get(fgId)._release();
  agents.get(split.backgroundSessionId)._release();
});

test('split: background approval does not block foreground and stop cancels foreground only', async () => {
  const { tm, agents, events, makeMockAgent } = createHarness();
  const fgId = 'fg-2';
  const initialAgent = makeMockAgent(fgId);
  agents.set(fgId, initialAgent);

  await tm.submitTask({ session_id: fgId, workspace_id: process.cwd(), prompt: 'long task' }, { action: 'split' });
  await new Promise((r) => setTimeout(r, 20));

  const splitRes = await tm.submitTask({ session_id: fgId, workspace_id: process.cwd(), prompt: 'long foreground task' }, { action: 'split' });
  const bgId = splitRes.backgroundSessionId;
  await new Promise((r) => setTimeout(r, 20));

  const bgAgent = agents.get(bgId);
  const fgAgent = agents.get(fgId);

  // Background requests permission -> does not block foreground
  let bgApproved = null;
  bgAgent.askPermission('req-bg-1').then((res) => { bgApproved = res; });
  assert.ok(events.some((e) => e.sessionId === bgId && e.type === 'permission'));

  // Stop foreground only -> background remains running and waiting for its own approval
  const fgActive = tm.getActiveTaskForSession(fgId);
  assert.ok(fgActive);
  tm.cancelTask(fgActive.task_id);
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(fgAgent.busy, false, 'foreground stopped');
  assert.equal(bgAgent.busy, true, 'background still running');

  // Approving background works independently
  bgAgent.respond('req-bg-1', 'allow');
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(bgApproved, { decision: 'allow' });

  bgAgent._release('done');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(bgAgent.busy, false);
});
