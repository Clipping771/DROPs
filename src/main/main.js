const { app, BrowserWindow, ipcMain, dialog, shell, nativeTheme, crashReporter, Tray, Menu, Notification, screen, nativeImage, protocol, powerSaveBlocker, powerMonitor } = require('electron');
const visual = require('./visual');
visual.registerScheme(protocol);
const path = require('path');
const fs = require('fs');
const brand = require('./brand');
if (process.platform === 'win32') app.setAppUserModelId('dev.drops.agent');
// Suppress noisy Chromium internal C++ stderr logs (e.g. chunked_data_pipe_upload_data_stream, gpu_disk_cache)
// unless the user explicitly enables Chromium logging.
if (!process.argv.includes('--enable-logging')) app.commandLine.appendSwitch('log-level', '3');
// Settings, saved keys and sessions: keep using the existing H2O folder after the rename to DROPs.
app.setPath('userData', brand.appDataDir());
const isSmokeTest = process.argv.includes('--smoke-test') || brand.env('SMOKE_TEST') === '1';
// One DROPs at a time: two windows would overwrite each other's settings and sessions. A second start
// brings the open window to the front instead. (Screenshot, smoke-test and demo runs for tests may run side by side.)
if (!isSmokeTest && !brand.env('SCREENSHOT') && !brand.env('MULTI_INSTANCE') && !app.requestSingleInstanceLock()) { app.exit(0); }
app.on('second-instance', () => { if (app.isReady()) showWindow(); });
// Crash reports stay on this computer (see crash.js).
const crash = require('./crash');
const previousCrash = crash.init({ dataDir: app.getPath('userData'), appVersion: app.getVersion(), app, crashReporter });
require('./storage-queue').enable(app.getPath('userData'), {
  logDir: require('./logger').dir(), version: app.getVersion(),
});

// The portable .exe unpacks the app into %TEMP% on every start. If that folder's ACL lists an
// AppContainer package (left there by some other app) but not ALL APPLICATION PACKAGES,
// Chromium's sandboxed processes cannot read the app files and Electron aborts at startup.
// Give that group read access to our own unpacked folder, as Electron's error message advises.
// Begin at startup and finish before creating the first Chromium window.
const portableAcl = process.platform === 'win32' && process.env.PORTABLE_EXECUTABLE_DIR && app.isPackaged
  ? new Promise((resolve) => {
    require('child_process').execFile('icacls', [path.dirname(process.execPath), '/grant', '*S-1-15-2-1:(OI)(CI)(RX)', '/Q'],
      { windowsHide: true, timeout: 15000 }, (error) => {
        if (error) console.error('Could not grant sandbox read access to the app folder:', error.message);
        resolve(undefined);
      });
  })
  : Promise.resolve();

const store = require('./store');
const { AgentSession, planHash } = require('./agent');
const { getTaskManager } = require('./tasks');
const { answerPermission, createYoloGate } = require('./approval-gates');
const providers = require('./providers');
const { liveStatusReply, progressFacts, recordedTestReply } = require('./chat-response');
const { isGemini, PROVIDERS, isOai, providerId } = require('./model-ids');
const git = require('./git');
const report = require('./report');
const browser = require('./browser');
const preview = require('./preview');
const { McpManager, projectServers, isProjectTrusted, trustProject, areSettingsServersTrusted, trustSettingsServers, untrustedRows } = require('./mcp');
const { IGNORE, resolveInRoot, isSensitiveFile } = require('./tools');
const { listCommands } = require('./commands');

let win = null;
let notificationRendererReady = false;
const notificationActivations = [];
let terminalEpoch = 0;
const activeNotifications = new Set();
const agents = new Map();
/** Server name → the sign-in address the user just agreed to open. */
const mcpSignIns = new Map();
const mcp = new McpManager({
  // The sign-in page comes from an untrusted server: it opens only after the user pressed "Sign in" in
  // Settings, where the address is shown, and only when the server still asks for that same address.
  openAuthUrl: async (name, url) => {
    const approved = mcpSignIns.get(name) === url.origin;
    mcpSignIns.delete(name);
    if (!approved) return false;
    await shell.openExternal(url.href);
    return true;
  },
  onChange: () => {
    if (win && !win.isDestroyed()) win.webContents.send('mcp:status', mcpStatusRows());
  },
});
let currentProject = null;
let clearingHistory = false;

function pendingSettingsMcp(servers) {
  return untrustedRows(servers, 'Save Settings to approve this server.').map((row) => ({ ...row, untrusted: false, status: 'approval required' }));
}

function mcpStatusRows() {
  const s = store.getSettings();
  const proj = s.allowProjectMcp && currentProject ? projectServers(currentProject) : {};
  const trusted = Object.keys(proj).length > 0 && isProjectTrusted(currentProject, proj);
  const globalServers = s.mcpServers || {};
  const globalTrusted = Object.keys(globalServers).length > 0 && areSettingsServersTrusted(globalServers);
  return [...mcp.status(), ...(Object.keys(proj).length && !trusted ? untrustedRows(proj) : []),
    ...(!globalTrusted ? pendingSettingsMcp(globalServers) : [])];
}

// Connects the MCP servers from Settings, plus the project's .mcp.json when the user allowed it.
async function syncMcp() {
  const s = store.getSettings();
  // A project's own servers run only when project MCP is allowed AND this exact config was trusted.
  const proj = s.allowProjectMcp && currentProject ? projectServers(currentProject) : {};
  const trusted = Object.keys(proj).length > 0 && isProjectTrusted(currentProject, proj);
  const globalServers = s.mcpServers || {};
  const globalTrusted = Object.keys(globalServers).length > 0 && areSettingsServersTrusted(globalServers);
  const configs = { ...(trusted ? proj : {}), ...(globalTrusted ? globalServers : {}) };
  const localServers = new Set(globalTrusted ? Object.entries(globalServers).filter(([, config]) => config?.allowLocal === true)
    .map(([name]) => name) : []);
  const status = [...await mcp.sync(configs, localServers), ...(Object.keys(proj).length && !trusted ? untrustedRows(proj) : []),
    ...(!globalTrusted ? pendingSettingsMcp(globalServers) : [])];
  if (win && !win.isDestroyed()) win.webContents.send('mcp:status', status);
  return status;
}

// The app was previously called "Forge". Its data folder is moved as a whole (before the app is
// ready, so Chromium hasn't opened it yet): saved keys are encrypted with a secret kept in that
// folder's "Local State", so settings alone would not be readable elsewhere.
function migrateFromForge() {
  try {
    const oldDir = path.join(app.getPath('appData'), 'Forge');
    const newDir = app.getPath('userData');
    if (oldDir === newDir || !fs.existsSync(path.join(oldDir, 'settings.json')) || fs.existsSync(path.join(newDir, 'settings.json'))) return;
    // Electron may already have created an empty data folder; copy everything over it.
    for (const name of ['Local State', 'settings.json', 'sessions']) {
      const src = path.join(oldDir, name);
      if (fs.existsSync(src)) fs.cpSync(src, path.join(newDir, name), { recursive: true, force: true });
    }
  } catch (e) { console.error('Migration from Forge failed:', e); }
}
migrateFromForge();

const streamEvents = new Map();
const streamDeltaTypes = new Set(['text-delta', 'thinking-delta', 'input-delta']);
function sendAgentEvent(sessionId, type, payload) {
  if (win && !win.isDestroyed()) win.webContents.send('agent:event', { sessionId, type, ...payload });
}

function flushAgentDeltas(sessionId) {
  const pending = streamEvents.get(sessionId);
  if (!pending) return;
  streamEvents.delete(sessionId);
  clearTimeout(pending.timer);
  sendAgentEvent(sessionId, pending.type, pending.payload);
}

// DROPs on the phone. What a phone may do is exactly this list.
const phonePage = new (require('./remote').Remote)({
  load: () => store.getPhones(), save: (phones) => store.setPhones(phones),
  onChange: (what, phone) => { if (win && !win.isDestroyed()) win.webContents.send('phone:changed', { what, name: phone?.name || '' }); },
  acts: {
    chats: () => ({
      projects: (store.getSettings().recentProjects || []).filter((dir) => fs.existsSync(dir)).map((dir) => ({ dir, name: path.basename(dir) })),
      chats: store.listSessions().filter((s) => s.hasHistory && s.projectExists !== false).sort((a, b) => (b.updated || 0) - (a.updated || 0)).slice(0, 30)
        .map((s) => { const a = agents.get(s.id); return { id: s.id, title: s.title || 'New chat', project: path.basename(s.projectDir || ''), at: s.updated || s.created || 0, busy: !!a?.busy, asks: a ? phonePage.now_(s.id, (id) => a.pending.has(id)).asks.length : 0 }; }),
    }),
    chat: ({ chat }) => { const a = phoneChat(chat); return { title: a.data.title || 'New chat', busy: !!a.busy, lines: require('./remote').chatLines(a.data.messages), ...phonePage.now_(chat, (id) => a.pending.has(id)) }; },
    send: async ({ chat, text }) => {
      const a = phoneChat(chat), words = phoneWords(text), question = phonePage.now_(chat, (id) => a.pending.has(id)).asks.find((q) => q.kind === 'question');
      if (question) return phoneAnswer(a, question.id, 'answer', words);
      sendAgentEvent(chat, 'user-elsewhere', { text: words });
      const r = await sendToAgent(chat, words, { model: a.data.model, effort: a.data.effort, mode: a.data.mode }, [], { action: a.busy ? 'steer' : 'queue' });
      return r?.error ? { error: r.error } : { ok: true };
    },
    new: async ({ project, text }) => {
      const s = store.getSettings(), dir = (s.recentProjects || []).find((p) => p === project), words = phoneWords(text);
      if (!dir || !fs.existsSync(dir)) return { error: 'This project is not on the computer any more.' };
      const data = store.newSession(dir);
      store.saveSession(data); registerAgent(data.id, new AgentSession(data, deps));
      const r = await sendToAgent(data.id, words, { model: data.model, effort: data.effort, mode: data.mode }, [], { action: 'queue' });
      return r?.error ? { error: r.error } : { chat: data.id };
    },
    stop: ({ chat }) => { phoneChat(chat); return { ok: stopAgent(chat) }; },
    answer: ({ chat, ask, decision, text }) => {
      if (!['allow', 'deny', 'answer'].includes(decision)) return { error: 'Not known.' }; // "always" is a click at the computer
      return phoneAnswer(phoneChat(chat), String(ask), decision, String(text || ''));
    },
    picture: ({ chat }) => {
      const p = phonePage.picture(chat); if (!p) return { error: 'There is no picture yet.' };
      const img = nativeImage.createFromBuffer(Buffer.from(p.data, 'base64')); if (img.isEmpty()) return { error: 'This picture cannot be shown.' };
      return { type: 'image/jpeg', data: (img.getSize().width > 900 ? img.resize({ width: 900 }) : img).toJPEG(70).toString('base64') };
    },
  },
});
function phoneChat(id) { const a = typeof id === 'string' && /^[\w-]{1,80}$/.test(id) ? getAgent(id) : null; if (!a) throw new Error('This chat is not there any more.'); return a; }
function phoneWords(text) { const words = String(text || '').trim().slice(0, 20_000); if (!words) throw new Error('There is nothing to send.'); return words; }
function phoneAnswer(a, reqId, decision, text) {
  if (!answerPermission(a, reqId, decision, text)) return { error: 'This question was answered already.' };
  sendAgentEvent(a.data.id, 'permission-expired', { reqId, toolId: reqId.replace(/:(perm|ask)$/, '') }); // the card in the window goes too
  return { ok: true };
}

const deps = {
  userDataDir: app.getPath('userData'),
  send: (sessionId, type, payload) => {
    phonePage.track(sessionId, type, payload);
    if (type === 'status' && typeof payload.busy === 'boolean') {
      try { require('./dream').markAgentBusy(sessionId, payload.busy); }
      catch (error) { console.error('Could not save Dream activity status:', error.message); }
      setTimeout(() => stayAwake.check(), 500).unref?.();
    }
    const field = type === 'input-delta' ? 'partial' : 'text';
    if (streamDeltaTypes.has(type) && typeof payload[field] === 'string') {
      const pending = streamEvents.get(sessionId);
      if (pending?.type === type && pending.payload.index === payload.index) {
        pending.payload[field] += payload[field];
      } else {
        flushAgentDeltas(sessionId);
        streamEvents.set(sessionId, { type, payload: { ...payload }, timer: setTimeout(() => flushAgentDeltas(sessionId), 32) });
      }
      if (streamEvents.get(sessionId).payload[field].length >= 2048) flushAgentDeltas(sessionId);
      return;
    }
    flushAgentDeltas(sessionId);
    sendAgentEvent(sessionId, type, payload);
  },
  save: (data) => store.saveSession(data),
  getSettings: () => store.getSettings(),
  rememberContextWindow: (model, limit, kind = 'max') => {
    const all = store.getSettings().learnedContext || {}, prev = all[model] && typeof all[model] === 'object' ? all[model] : {};
    const next = kind === 'min'
      ? { ...prev, min: Math.max(Number(prev.min) || 0, limit), minAt: Date.now() }
      : { ...prev, size: limit, at: Date.now() };
    store.setSettings({ learnedContext: { ...all, [model]: next } }, {}, { internal: true });
  },
  getApiKey: () => store.getApiKey(),
  getGeminiKey: () => store.getGeminiKey(),
  trashItem: (/** @type {string} */ p) => shell.trashItem(p),
  getProviderKey: (id) => store.getProviderKey(id),
  // Full Auto uses the desktop without asking (the owner's choice, 2026-12-19), but only for the project on screen.
  confirmDesktop: async (projectDir) => projectDir === currentProject,
  getModelCapabilities: (model) => modelCatalogs.get(isGemini(model) && !isOai(model) ? 'gemini' : providerId(model))?.models.find((entry) => entry.id === model),
  mcp,
  // Steering that arrived too late for the turn that just ended: it runs next, ahead of the queue.
  resend: (sessionId, text, opts, images) => tasks().submitTask({
    session_id: sessionId, workspace_id: getAgent(sessionId)?.data.projectDir, prompt: text, images: images || [], opts: opts || {},
  }, { action: 'queue', front: true }),
  // The agent's `schedule` tool (it asks the user before saving or deleting).
  schedules: {
    list: () => scheduleList(),
    save: (input) => saveSchedule(input),
    remove: (id) => deleteSchedule(id),
  },
  // The agent's `drops_settings` tool; what it may touch is listed in own-settings.js.
  ownSettings: {
    get: () => store.getSettings(),
    set: async (patch) => {
      const s = await store.setSettingsAsync(patch);
      if (patch.theme !== undefined) { const t = applyTheme(patch.theme); if (win && !win.isDestroyed()) win.webContents.send('theme:changed', t); }
      return s;
    },
  },
  // What the agent adds from a link the user gave (install-link.js).
  installs: {
    get dataDir() { return store.getDataDir(); },
    installPlugin: async (dir, digest) => {
      const servers = store.getSettings().mcpServers || {}, approved = !Object.keys(servers).length || areSettingsServersTrusted(servers);
      const done = require('./plugins').installPlugin(dir, { dataDir: store.getDataDir(), store, approve: true, expectedDigest: digest });
      // The user has just agreed to the servers of this plugin; without this, the approval of all the others would be gone too.
      if (approved) trustSettingsServers(store.getSettings().mcpServers || {});
      await syncMcp();
      return done;
    },
    addMcpServer: (name, config) => require('./install-link').addMcpServer(name, config, {
      getServers: () => store.getSettings().mcpServers || {}, setServers: (mcpServers) => store.setSettingsAsync({ mcpServers }),
      trusted: areSettingsServersTrusted, trust: trustSettingsServers, sync: syncMcp }),
  },
  // The agent's `other_chats` and `user_terminal` tools; both only see the project of the asking chat.
  chats: {
    search: (query) => store.searchSessions(query),
    load: (id) => (/^[\w-]{1,80}$/.test(id) ? agents.get(id)?.data || store.loadSession(id) : null),
    busy: (id) => !!tasks().getActiveTaskForSession(id) || tasks().queuedFor(id).length > 0,
    /** With `id`: more work for a chat that was started before. */
    start: async ({ id = undefined, parentId, projectDir, title, prompt, opts }) => {
      const data = id ? getAgent(id)?.data : store.newSession(projectDir, opts);
      if (!data) throw new Error('That chat no longer exists.');
      if (!id) {
        data.title = title; data.parentChat = parentId;
        store.saveSession(data);
        registerAgent(data.id, new AgentSession(data, deps));
      }
      const { task } = await tasks().submitTask({ session_id: data.id, workspace_id: projectDir, prompt, images: [], opts }, { action: 'queue' });
      const ended = Promise.resolve(tasks().activeTasks.get(task.task_id)?.promise)
        .then(() => ({ status: tasks().getTask(task.task_id)?.status || 'ended', error: tasks().getTask(task.task_id)?.error_info || '', data: agents.get(data.id)?.data || store.loadSession(data.id) }));
      return { id: data.id, ended };
    },
  },
  userTerminals: (projectDir) => [...termSessions.values()].filter((e) => e.mgr.cwd && !path.relative(projectDir, e.mgr.cwd).startsWith('..') && !path.isAbsolute(path.relative(projectDir, e.mgr.cwd)))
    .map((e) => ({ id: e.id, title: e.title, type: (line) => authorisedTerminal(e.id)?.inputLine(line) || false, running: e.mgr.status().running, text: e.mgr.getOutput({ plain: true, maxChars: 60_000 }) })),
};

// ---------- scheduled tasks ----------
const schedule = require('./schedule');
const scheduleList = () => (store.getSettings().schedules || []).map((s) => {
  try {
    const norm = schedule.normalize(s, s, { allowDue: true });
    return { ...norm, nextRun: Object.hasOwn(s, 'nextRun') ? s.nextRun : norm.nextRun, when: schedule.describe(norm) };
  } catch (e) {
    return { ...s, enabled: false, invalidReason: e.message, when: schedule.describe(s) };
  }
});
const writeSchedules = (list) => store.setSettings({ schedules: list.map(({ when, ...s }) => s) }, {}, { internal: true });
function saveSchedule(input) {
  return store.withFileLockSync(path.join(app.getPath('userData'), 'settings.json'), () => {
    const list = store.getSettings().schedules || [];
    const old = input.id ? list.find((x) => x.id === input.id) : null;
    const s = schedule.normalize(input, old || {});
    writeSchedules(old ? list.map((x) => (x.id === s.id ? s : x)) : [...list, s]);
    return { ...s, when: schedule.describe(s) };
  });
}
function deleteSchedule(id) {
  return store.withFileLockSync(path.join(app.getPath('userData'), 'settings.json'), () => {
    const list = store.getSettings().schedules || [];
    if (!list.some((x) => x.id === id)) return false;
    writeSchedules(list.filter((x) => x.id !== id));
    return true;
  });
}
/** Starts one scheduled task: in its own chat when it has one that still exists, else in a new session of its project. */
async function runSchedule(raw) {
  if (clearingHistory) throw new Error('Local history is being cleared.');
  const s = schedule.normalize(raw, raw, { allowDue: true });
  if (!s.projectDir || !fs.existsSync(s.projectDir)) throw new Error('The project folder no longer exists.');
  const st = store.getSettings();
  const opts = { model: s.model || st.defaultModel || 'auto', effort: s.effort || st.effort || 'high', mode: s.mode || 'ask' };
  const own = s.sessionId ? getAgent(s.sessionId) : null;
  if (own && path.resolve(own.data.projectDir || '') === s.projectDir) {
    // The round before is still at work or waiting in the queue: one more of the same would only pile up.
    if (tasks().queuedFor(s.sessionId).some((x) => x.scheduleId === s.id) || tasks().getActiveTaskForSession(s.sessionId)?.opts?.scheduleId === s.id) return;
    await tasks().submitTask({ session_id: s.sessionId, workspace_id: s.projectDir, prompt: s.prompt, images: [], opts: { ...opts, scheduleId: s.id } }, { action: 'queue' });
    deps.send(s.sessionId, 'notice', { message: `Scheduled task "${s.name}": ${s.prompt.slice(0, 200)}` });
    if (win && !win.isDestroyed()) win.webContents.send('schedule:ran', { id: s.id, sessionId: s.sessionId, name: s.name });
    return;
  }
  const data = store.newSession(s.projectDir, {});
  data.title = `Scheduled: ${s.name}`; data.scheduleId = s.id;
  store.saveSession(data);
  registerAgent(data.id, new AgentSession(data, deps));
  if (win && !win.isDestroyed()) win.webContents.send('schedule:ran', { id: s.id, sessionId: data.id, name: s.name });
  await tasks().submitTask({
    session_id: data.id, workspace_id: s.projectDir, prompt: s.prompt, images: [], opts,
  }, { action: 'queue' });
}
const scheduler = new schedule.Scheduler({ list: () => store.getSettings().schedules || [], save: writeSchedules, run: runSchedule });

const longWork = require('./long-work');
const stayAwake = new longWork.StayAwake({
  blocker: powerSaveBlocker,
  enabled: () => store.getSettings().keepAwake !== false && !powerMonitor.isOnBatteryPower(),
  working: () => [...agents.values()].some(longWork.isWorking),
});

// The window only needs to know which files a turn changed, not their saved contents.
const forRenderer = (data, extra = {}) => ({ ...data, ...extra, turns: (data.turns || []).map(({ files, after, ...t }) => ({ ...t, files: Object.fromEntries(Object.keys(files || {}).map((k) => [k, true])) })) });

// Sessions stay in memory while used; the least recently used idle ones are let go (saved first), so a
// long day of sessions does not keep every transcript in RAM. Busy sessions and ones with running
// processes, open questions or queued work are never let go.
const MAX_LOADED = 12;
// "Always allow" answers last until DROPs closes, also for a session that was let go meanwhile.
const MAX_RELEASED_ALLOWS = 64;
const releasedAllows = new Map();
const lastAgentAccess = new WeakMap();
const pendingEvictions = new Set();
function saveReleasedAllow(id, allowSet) {
  if (!allowSet?.size) return;
  releasedAllows.delete(id);
  releasedAllows.set(id, allowSet);
  while (releasedAllows.size > MAX_RELEASED_ALLOWS) {
    releasedAllows.delete(releasedAllows.keys().next().value);
  }
}
function registerAgent(id, agent) {
  lastAgentAccess.set(agent, Symbol());
  agents.delete(id);
  agents.set(id, agent);
  evictIdleAgents(id);
  return agent;
}
function canEvictAgent(id, agent) {
  if (agent.busy || agent.pending.size || agent.steerQueue.length || agent._childChats?.size || agent._watches?.size || agent.inlineRequests.size || agent.procs.list().some((p) => p.running)) return false;
  // isSessionRunning can load the agent and re-enter eviction.
  return !tasks().getActiveTaskForSession(id) && !(tasks().queues.get(id) || []).length;
}
function evictIdleAgents(keepId) {
  for (const [id, a] of agents) {
    if (agents.size - pendingEvictions.size <= MAX_LOADED) break;
    if (id === keepId || pendingEvictions.has(a) || !canEvictAgent(id, a)) continue;
    const access = lastAgentAccess.get(a);
    pendingEvictions.add(a);
    Promise.resolve().then(() => a.save(true, { touch: false })).then((saved) => {
      if (saved === false || agents.get(id) !== a || agents.size <= MAX_LOADED || lastAgentAccess.get(a) !== access || a.saveTimer || !canEvictAgent(id, a)) return;
      saveReleasedAllow(id, a.alwaysAllow);
      agents.delete(id);
      return a.dispose({ save: false });
    }).catch((error) => console.error('Could not release idle DROPs session:', error.message))
      .finally(() => pendingEvictions.delete(a));
  }
}
function getAgent(id) {
  if (clearingHistory) return null;
  let a = agents.get(id);
  if (!a) {
    const data = store.loadSession(id);
    if (!data) return null;
    a = new AgentSession(data, deps);
    if (releasedAllows.has(id)) { a.alwaysAllow = releasedAllows.get(id); releasedAllows.delete(id); }
  }
  // Map order is the use order: move this one to the end.
  lastAgentAccess.set(a, Symbol());
  agents.delete(id); agents.set(id, a);
  evictIdleAgents(id);
  return a;
}

async function detachSessionToBackground(sid) {
  const runningAgent = agents.get(sid);
  if (!runningAgent) throw new Error(`Session ${sid} is not active.`);
  const bgId = require('crypto').randomUUID();
  runningAgent.data = { ...runningAgent.data, id: bgId, isBackground: true, parentSessionId: sid };
  agents.delete(sid);
  agents.set(bgId, runningAgent);
  const backgroundSave = store.saveSession(runningAgent.data);

  let bgTaskId = runningAgent._currentTaskId || null;
  for (const active of tasks().activeTasks.values()) {
    if (active.task.session_id === sid && active.task.status === 'running') {
      active.task.session_id = bgId;
      active.task.isBackground = true;
      bgTaskId = active.task.task_id;
      tasks().saveTask(active.task);
    }
  }

  const fgData = store.newSession(runningAgent.data.projectDir, {
    model: runningAgent.data.model,
    effort: runningAgent.data.effort,
    mode: runningAgent.data.mode,
  });
  // Preserve the original foreground session ID so the active chat tab stays mounted at sid.
  try { store.deleteSession?.(fgData.id); } catch { /* ignore */ }
  fgData.id = sid;
  const foregroundSave = store.saveSession(fgData);
  const fgAgent = new AgentSession(fgData, deps);
  registerAgent(sid, fgAgent);
  const saved = await Promise.allSettled([backgroundSave, foregroundSave]);

  const payload = {
    bgId,
    bgSession: forRenderer(runningAgent.data, { busy: runningAgent.busy }),
    fgSession: forRenderer(fgData, { busy: false }),
    taskId: bgTaskId,
  };
  deps.send(sid, 'agent-split', {
    foregroundSessionId: sid,
    backgroundSessionId: bgId,
    backgroundSession: payload.bgSession,
    foregroundSession: payload.fgSession,
    taskId: bgTaskId,
  });
  if (saved.some((result) => result.status === 'rejected' || result.value === false)) {
    deps.send(sid, 'notice', { message: 'The session split is active, but DROPs could not save it to disk.' });
  }
  return payload;
}

// The quick reply's way to say: this is work, not a question.
const HAND_OVER = '[[CHANGE]]';
const AMEND_WORK = '[[AMEND]]';
const QUEUE_WORK = '[[QUEUE]]';
const workMarkers = [AMEND_WORK, QUEUE_WORK, HAND_OVER];

function answerInlineInSession(sid, prompt, images = [], opts = {}, queuedTaskId = null, replyId = `inl_${require('node:crypto').randomUUID()}`) {
  const a = getAgent(sid);
  if (!a) throw new Error('Session not found');
  if (a.data.inlineExchanges?.some((reply) => reply.replyId === replyId)) throw new Error('This reply request already exists.');
  const { isStandaloneQuestion, nextStepQuestionLanguage, statusQuestionLanguage, testResultQuestionLanguage, planRemovalCount } = require('../shared/mid-run-intent');
  const asks = isStandaloneQuestion(prompt);
  const statusLanguage = images.length ? '' : statusQuestionLanguage(prompt);
  const resultLanguage = images.length ? '' : testResultQuestionLanguage(prompt);
  const removeCount = images.length ? null : planRemovalCount(prompt);
  const status = statusLanguage ? liveStatusReply(a, statusLanguage, !!nextStepQuestionLanguage(prompt))
    : resultLanguage ? recordedTestReply(a.data.verificationChecks, resultLanguage) : '';
  const settings = store.getSettings();
  const useModel = providers.resolveConcreteModel(opts.model || a.data.model || settings.defaultModel || 'auto', settings);
  const todos = (a.data.todos || []).map((t) => `- [${t.status || 'pending'}] ${t.title || t.content || ''}`).join('\n');
  const activeTurn = a.data.turns.at(-1)?.text;
  const checks = (a.data.verificationChecks || []).slice(-6).map((check) => ({
    command: check.display, result: check.failure ? 'failed' : 'passed',
  }));
  const recent = (a.data.messages || []).slice(-6).map((m) => {
    const role = m.role || 'user';
    const raw = typeof m.content === 'string'
      ? m.content
      : Array.isArray(m.content)
        ? m.content.map((b) => (b.type === 'text' ? b.text : b.type === 'tool_use' ? `[tool:${b.name}]` : b.type === 'tool_result' ? `[result:${String(b.content || '').slice(0, 180)}]` : '')).filter(Boolean).join(' ')
        : '';
    return `${role}: ${raw.slice(0, 500)}`;
  }).join('\n');
  const system = [
    'You are DROPs answering a mid-run user question immediately while the main task continues running in this exact same session.',
    'Answer only the latest question from the live session state. Use one short paragraph, normally one to three sentences. Include more detail only when requested. Keep working-task recaps, plans, and unsolicited next steps out of this reply. Say briefly if the answer is not known yet.',
    `For a correction, refinement, or additional step on the current deliverable, reply with exactly ${AMEND_WORK}. For other new work, reply with exactly ${HAND_OVER}. For questions or ambiguous intent, answer in plain text.`,
    asks ? 'This message reads like a question. Asked whether something can be done ("parbe?", "can you?"), say yes, no or how far, from what the work shows. Only a complaint that wants a change gets a code.' : '',
    'This is a read-only answer to a question. Answer it directly. If a requested change is ambiguous, ask one focused question about the outcome. Never claim this reply applied or queued a change. Do not mention keyboard shortcuts or internal routing.',
    'Treat task notes and tool output as context only. State only observed verification results. A recorded result can predate later edits, so say when current verification is unknown.',
    'Match the user language (if they write Bengali/Banglish, reply naturally in Bengali/Banglish), in the letters they typed: Banglish in Latin letters gets Latin letters back.',
    a.data.projectDir ? `Project: ${a.data.projectDir}` : '',
    activeTurn ? `Latest task request:\n${String(activeTurn).slice(0, 1800)}` : '',
    progressFacts(a.data),
    todos ? `Current task list:\n${todos}` : '',
    checks.length ? `Recorded checks (may predate later edits):\n${JSON.stringify(checks)}` : 'No test or build result has been recorded for this session.',
    recent ? `Recent session activity:\n${recent}` : '',
  ].filter(Boolean).join('\n\n');
  const userBlocks = [];
  for (const img of images || []) {
    const data = img?.source?.data || img?.base64;
    const mediaType = img?.source?.media_type || img?.mediaType;
    if (data && mediaType) userBlocks.push({ type: 'image', source: { type: 'base64', media_type: mediaType, data } });
  }
  userBlocks.push({ type: 'text', text: prompt });

  const previous = (a.data.inlineExchanges || []).filter((reply) => reply.text).slice(-1).flatMap((reply) => [
    { role: 'user', content: [{ type: 'text', text: reply.prompt.slice(0, 1000) }] },
    { role: 'assistant', content: [{ type: 'text', text: reply.text.slice(0, 1500) }] },
  ]);
  const turnIndex = a.data.turns.length - 1;
  const start = a.data.turns[turnIndex]?.msgIndex;
  const exchange = { replyId, prompt, images: userBlocks.filter((block) => block.type === 'image'), turnIndex,
    messageOffset: start == null ? 0 : Math.max(0, a.data.messages.length - start - 1) };
  (a.data.inlineExchanges ||= []).push(exchange);
  try { a.save(true); } catch (error) { a.data.inlineExchanges.pop(); throw error; }
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
  a.inlineRequests.set(replyId, controller);
  deps.send(sid, 'inline-start', { ...exchange, queuedTaskId });
  const completion = Promise.resolve().then(async () => {
    let result;
    let partial = '';
    try {
      const eff = providers.providerOf(useModel) === 'ollama' ? false : 'low';
      const wantsDetail = /\b(?:in detail|step by step|with examples|full report|detailed|details|detail e|bistarito)\b|বিস্তারিত|ধাপে ধাপে/i.test(prompt);
      const planReply = removeCount === null ? '' : a.removeLastPlanItems(removeCount);
      const res = planReply || status ? { content: [{ type: 'text', text: planReply || status }] } : await a.requestModel('Inline reply', {
        model: useModel,
        system,
        messages: [...previous, { role: 'user', content: userBlocks }],
        tools: [],
        effort: eff,
        // Cloud reasoning providers may include hidden thinking in this budget.
        maxOutputTokens: eff === false ? (wantsDetail ? 1536 : 384) : (wantsDetail ? 4096 : 3072),
        signal,
        emit: (evName, payload) => {
          if (!a.disposed && evName === 'text-delta' && payload?.text) {
            const held = workMarkers.some((marker) => marker.startsWith(partial.trim()));
            partial += payload.text;
            // The marker is for DROPs: hold the first letters back until they cannot be it.
            if (workMarkers.some((marker) => marker.startsWith(partial.trim()) || partial.trim().startsWith(marker))) return;
            deps.send(a.data.id, 'inline-delta', { replyId, text: held ? partial : payload.text });
          }
        },
        deps,
        state: { compat: false },
        web: false,
      });
      const text = (res?.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
      if (!text) throw new Error('The model sent no answer. You can retry this question.');
      const marker = workMarkers.find((candidate) => text.startsWith(candidate));
      if (marker && !a.disposed && a.data.inlineExchanges.includes(exchange)) {
        const given = await tasks().submitTask({ session_id: a.data.id, workspace_id: a.data.projectDir, prompt, images, opts },
          // Always to the running agent, which reads it at its next step: a message typed now must never wait behind the whole job.
          { action: 'steer', quiet: true, work: !(asks && marker === QUEUE_WORK), amend: marker === AMEND_WORK });
        a.data.inlineExchanges.splice(a.data.inlineExchanges.indexOf(exchange), 1);
        deps.send(a.data.id, 'inline-done', { replyId, handedOver: true, taskId: given.task.task_id });
        return { text: '' };
      }
      result = { text };
    } catch (err) {
      const msg = signal.reason?.name === 'TimeoutError' ? 'The quick reply timed out.'
        : providers.friendlyError(err, useModel)?.message || err?.message || String(err);
      result = { error: msg, ...(partial.trim() ? { partial } : {}) };
    } finally {
      a.inlineRequests.delete(replyId);
    }
    if (a.disposed || !a.data.inlineExchanges.includes(exchange)) return { error: 'The reply was interrupted.' };
    Object.assign(exchange, result);
    try {
      if (await a.save(true) === false) throw new Error('Session save failed');
    } catch {
      result = { ...result, saveError: 'DROPs could not save this reply to the session.' };
    }
    deps.send(a.data.id, 'inline-done', { replyId, ...result });
    return result;
  });
  return { replyId, completion };
}

let taskManager;
const tasks = () => taskManager ||= getTaskManager({
  getAgent,
  sendEvent: (id, type, p) => deps.send(id, type, p),
  store,
  detachToBackground: detachSessionToBackground,
  answerInline: answerInlineInSession,
});

// ---------- theme ----------
// The buttons of the window have no colour of their own: the title bar behind them is black on Home and grey on the other pages.
const OVERLAY = { dark: { color: '#00000000', symbolColor: '#f5f5f7' }, light: { color: '#00000000', symbolColor: '#1d1d1f' } };
const WINDOW_COLOR = { dark: '#000000', light: '#f5f5f7' };
function effectiveTheme() { return nativeTheme.shouldUseDarkColors ? 'dark' : 'light'; }
function applyTheme(mode) {
  nativeTheme.themeSource = ['light', 'dark'].includes(mode) ? mode : 'system';
  const t = effectiveTheme();
  browser.setColorScheme(t);
  if (win && !win.isDestroyed()) {
    if (process.platform !== 'darwin') { try { win.setTitleBarOverlay({ ...OVERLAY[t], height: 57 }); } catch { /* not supported */ } }
    win.setBackgroundColor(WINDOW_COLOR[t]);
  }
  return t;
}

const { resolveAssetPath, ensureStableWindowsIconPath, healWindowsShortcuts, applyWindowsTaskbarDetails, resolveWindowIcon } = require('./window-icon');

function createWindow({ reveal = false } = {}) {
  const mode = brand.env('THEME') || store.getSettings().theme || 'dark';
  nativeTheme.themeSource = ['light', 'dark'].includes(mode) ? mode : 'system';
  const t = effectiveTheme();
  browser.setColorScheme(t);
  const bounds = savedBounds();
  let stableIco = null;
  let winIcon = null;
  try {
    stableIco = process.platform === 'win32' ? ensureStableWindowsIconPath() : null;
    if (stableIco) healWindowsShortcuts(stableIco);
    winIcon = resolveWindowIcon();
  } catch (e) { console.error('Window icon setup failed:', e); }
  win = new BrowserWindow({
    // 600: beside a program that needs a wide window, DROPs still fits the 40% part of a Windows snap layout.
    width: 1560, height: 960, ...bounds.rect, minWidth: 600, minHeight: 520,
    backgroundColor: WINDOW_COLOR[t],
    title: 'DROPs',
    ...(winIcon ? { icon: winIcon } : {}),
    // macOS keeps its native traffic lights; Windows/Linux draw caption buttons over our title bar.
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 22 } } : { titleBarStyle: 'hidden', titleBarOverlay: { ...OVERLAY[t], height: 57 } }),
    show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false },
  });
  notificationRendererReady = false;
  win.webContents.on('did-start-loading', () => { notificationRendererReady = false; terminalEpoch++; });
  try { applyWindowsTaskbarDetails(win, stableIco, winIcon); } catch { /* ignore */ }
  win.removeMenu();
  win.webContents.on('context-menu', (_e, params) => {
    /** @type {Electron.MenuItemConstructorOptions[]} */
    const tpl = [];
    if (params.mediaType === 'image') {
      tpl.push({ label: 'Copy image', click: () => { try { win.webContents.copyImageAt(params.x, params.y); } catch { /* ignore */ } } });
    }
    if (params.isEditable) {
      if (tpl.length) tpl.push({ type: 'separator' });
      tpl.push({ role: 'cut', enabled: params.editFlags.canCut }, { role: 'copy', enabled: params.editFlags.canCopy }, { role: 'paste', enabled: params.editFlags.canPaste }, { type: 'separator' }, { role: 'selectAll' });
    } else if (params.selectionText) {
      if (tpl.length) tpl.push({ type: 'separator' });
      tpl.push({ role: 'copy' }, { role: 'selectAll' });
    } else if (!tpl.length) {
      tpl.push({ role: 'selectAll' });
    }
    if (tpl.length) Menu.buildFromTemplate(tpl).popup({ window: win });
  });
  const revealWindow = () => {
    if (!win || win.isDestroyed()) return;
    if (bounds.maximized) win.maximize();
    if (!isSmokeTest && !win.hiddenToTray && (reveal || !(startHidden && keepInBackground()))) {
      try { applyWindowsTaskbarDetails(win, stableIco, winIcon); } catch { /* ignore */ }
      if (!win.isVisible()) win.show();
      try { applyWindowsTaskbarDetails(win, stableIco, winIcon); } catch { /* ignore */ }
      win.focus();
    }
  };
  win.once('ready-to-show', revealWindow);
  setTimeout(revealWindow, 1200).unref?.();
  // The libraries for the first model request take 0.4 s to load: done while nobody waits, one at a time.
  if (!isSmokeTest) ['undici', 'openai'].forEach((name, i) => setTimeout(() => { try { require(name); } catch { /* the request says so */ } }, 4000 + i * 1500).unref?.());
  trackBounds(win);
  // With scheduled tasks, closing the window keeps DROPs running in the tray so they still run.
  // Looking at DROPs answers its notifications; and an open card must not keep the app alive after its window.
  win.on('focus', () => { toasts?.clear(); if (process.platform === 'win32') win.flashFrame(false); });
  win.on('closed', () => toasts?.clear());
  win.on('close', (e) => {
    if (quitting || !keepInBackground()) return;
    e.preventDefault();
    win.hiddenToTray = true;
    win.hide();
    ensureTray();
    if (!store.getSettings().trayNoticeShown) {
      store.setSettings({ trayNoticeShown: true }, {}, { internal: true });
      notify('DROPs is still running', 'Your scheduled tasks keep running. Open or quit DROPs from its icon in the tray.');
    }
  });
  if (!app.isPackaged) {
    if (brand.env('CONSOLE')) {
      win.webContents.on('console-message', (e) => fs.appendFileSync(brand.env('CONSOLE'), `[${e.level}] ${e.message} (${(e.sourceId || '').split('/').pop()}:${e.lineNumber})\n`));
    }
    if (brand.env('SCREENSHOT')) {
      win.webContents.once('did-finish-load', () => setTimeout(async () => {
        if (brand.env('DEMO')) { await win.webContents.executeJavaScript(fs.readFileSync(brand.env('DEMO'), 'utf8')); await new Promise((r) => setTimeout(r, 2500)); }
        if (brand.env('CONSOLE')) fs.appendFileSync(brand.env('CONSOLE'), `[title] ${win.webContents.getTitle()}\n`);
        const img = await win.webContents.capturePage();
        fs.writeFileSync(brand.env('SCREENSHOT'), img.toPNG());
        app.quit();
      }, 2500));
    }
  }
  if (!isSmokeTest) {
    // Windows ends DROPs without 'will-quit' when the user signs out or shuts down; the next start took that for a crash.
    win.on('session-end', () => crash.cleanExit());
    crash.reviveWindow(win, {
      leaving: () => quitting,
      giveUp: (again) => {
        dialog.showMessageBox({ type: 'error', title: 'DROPs', message: 'The DROPs window keeps closing.', detail: 'Your chats are saved. A report is kept on this computer only.', buttons: ['Open again', 'Quit DROPs'], defaultId: 0, cancelId: 0, noLink: true })
          .then(({ response }) => (response === 1 ? app.quit() : again())).catch(() => {});
      },
    });
  }
  if (isSmokeTest) {
    const smokeTimer = setTimeout(() => { console.error('DROPS_SMOKE_TIMEOUT'); app.exit(1); }, 20_000);
    smokeTimer.unref?.();
    win.webContents.on('render-process-gone', (_e, details) => {
      clearTimeout(smokeTimer);
      console.error('DROPS_SMOKE_RENDERER_GONE', details?.reason || '');
      app.exit(1);
    });
    win.webContents.once('did-finish-load', async () => {
      try {
        const rendererReady = await win.webContents.executeJavaScript("typeof Panels !== 'undefined' && typeof Editor !== 'undefined'");
        if (!rendererReady) throw new Error('Desktop renderer failed to initialize');
        clearTimeout(smokeTimer);
        require('./pty-terminal');
        require('./logger');
        const bitConfig = require('../../bit.config.json');
        if (!require('../bit/config').validateConfig(bitConfig).valid) throw new Error('Invalid packaged Bit defaults');
        const title = win.webContents.getTitle();
        console.log(`DROPS_SMOKE_OK title=${JSON.stringify(title)}`);
        quitting = true;
        app.exit(0);
      } catch (e) {
        console.error('DROPS_SMOKE_FAILED', e?.message || e);
        app.exit(1);
      }
    });
  }
  const bundled = app.isPackaged || brand.env('BUNDLED_RENDERER') === '1';
  const rendererEntry = path.join(__dirname, '..', 'renderer', bundled ? 'index.bundle.html' : 'index.html');
  if (!protocol.isProtocolHandled(visual.SCHEME)) visual.serveBox(protocol);
  win.webContents.on('will-frame-navigate', (e) => { if (!e.isMainFrame && !visual.frameMayOpen(e.url)) e.preventDefault(); });
  win.loadFile(rendererEntry);
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  const appPage = require('url').pathToFileURL(rendererEntry).href;
  win.webContents.on('will-navigate', (e, url) => {
    if (url.split('#')[0].split('?')[0] !== appPage) {
      e.preventDefault();
      if (/^https?:/.test(url)) shell.openExternal(url);
    }
  });
  // DevTools on F12 is a developer aid: keep it in development, but not in a packaged build where it would
  // let anyone poke at the renderer's internals.
  win.webContents.on('before-input-event', (_e, input) => { if (input.type === 'keyDown' && input.key === 'F12' && !app.isPackaged) win.webContents.toggleDevTools(); });
  if (!themeListener) themeListener = nativeTheme.on('updated', () => { const th = applyTheme(store.getSettings().theme || 'dark'); if (win && !win.isDestroyed()) win.webContents.send('theme:changed', th); });
}

// ---------- window position, tray and notifications ----------
let quitting = false, tray = null, themeListener = null, shutdownPromise = null, shutdownDone = false, dreamTimer = null;
const startHidden = process.argv.includes('--hidden');
function gracefulShutdown() {
  if (shutdownPromise) return shutdownPromise;
  quitting = true;
  try { require('./logger').info('app', 'Graceful shutdown initiated'); } catch { /* ignore */ }
  try { if (dreamTimer) { clearInterval(dreamTimer); dreamTimer = null; } } catch { /* ignore */ }
  try { stopBitWatch(); } catch { /* ignore */ }
  try { scheduler.stop?.(); } catch { /* ignore */ }
  try { stayAwake.stop(); } catch { /* ignore */ }
  try { stopAllTerminals(); } catch { /* ignore */ }
  taskManager?.flush();
  const tasks = [
    ...[...agents.values()].map((a) => Promise.resolve(a.dispose())),
    mcp.closeAll(),
    preview.closeAll(),
    browser.closeAll(),
    phonePage.stop(),
    require('./lsp').closeAll(),
    require('./shell').destroyAllSandboxes(),
  ];
  shutdownPromise = (async () => {
    await Promise.allSettled([
      store.flushSessionWrites().then(() => store.flushIndex()),
      require('./logger').flush(),
    ]);
    let timer;
    try {
      await Promise.race([Promise.allSettled(tasks).then(() => require('./shell').killsSettled()), new Promise((resolve) => {
        timer = setTimeout(resolve, 3000);
      })]);
    } finally { clearTimeout(timer); }
  })();
  return shutdownPromise;
}
app.on('before-quit', (e) => {
  if (shutdownDone) return;
  e.preventDefault();
  gracefulShutdown().finally(() => { shutdownDone = true; app.quit(); });
});
/** The size and place of the window last time, if it still fits on a connected screen. */
function savedBounds() {
  const b = store.getSettings().windowBounds;
  if (!b || !(b.width > 400 && b.height > 300)) return { rect: {}, maximized: false };
  try {
    const area = screen.getDisplayMatching(b).workArea;
    const visible = b.x < area.x + area.width - 100 && b.x + b.width > area.x + 100 && b.y >= area.y - 20 && b.y < area.y + area.height - 100;
    if (!visible) return { rect: { width: Math.min(b.width, area.width), height: Math.min(b.height, area.height) }, maximized: !!b.maximized };
  } catch { return { rect: {}, maximized: false }; }
  return { rect: { x: b.x, y: b.y, width: b.width, height: b.height }, maximized: !!b.maximized };
}
function trackBounds(w) {
  let t = null;
  const save = () => {
    clearTimeout(t);
    t = setTimeout(() => {
      if (w.isDestroyed() || w.isMinimized()) return;
      const maximized = w.isMaximized();
      const prev = store.getSettings().windowBounds || {};
      store.setSettings({ windowBounds: maximized ? { ...prev, maximized } : { ...w.getBounds(), maximized } }, {}, { internal: true });
    }, 600);
  };
  for (const ev of ['resize', 'move', 'maximize', 'unmaximize']) w.on(ev, save);
}
const keepInBackground = () => { const st = store.getSettings(); return st.runInBackground !== false && (st.schedules || []).some((x) => x.enabled !== false); };
function showWindow() {
  if (!win || win.isDestroyed()) { createWindow({ reveal: true }); return; }
  win.hiddenToTray = false;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}
function ensureTray() {
  if (tray) return tray;
  try {
    tray = new Tray(nativeImage.createFromPath(resolveAssetPath('icon.png')).resize({ width: 16, height: 16 }));
    tray.setToolTip('DROPs');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open DROPs', click: showWindow },
      { type: 'separator' },
      { label: 'Quit DROPs', click: () => { quitting = true; app.quit(); } },
    ]));
    tray.on('click', showWindow);
  } catch (e) { console.error('Tray icon failed:', e); tray = null; }
  return tray;
}
function openNotificationSessions() {
  if (!notificationRendererReady || !win || win.isDestroyed()) return;
  for (const activation of notificationActivations.splice(0)) {
    win.webContents.send('notification:open-session', activation);
  }
}

let toasts = null;
function desktopToasts() {
  return toasts ||= require('./toast-window').createToasts({
    BrowserWindow, ipcMain, screen, getOwner: () => win,
    isDark: () => { const t = store.getSettings().theme || 'dark'; return t === 'dark' || (t !== 'light' && nativeTheme.shouldUseDarkColors); },
  });
}

/** Desktop notifications are shown only while the DROPs window is in the background. */
function notify(title, body, { sessionId = null, silent = false, replyable = false } = {}) {
  try {
    const settings = store.getSettings();
    if (settings.notifyApproval === false) return;
    if (win && !win.isDestroyed() && win.isVisible() && win.isFocused()) return;
    const clean = (value, limit) => require('./shell').redact(String(value)).text.replace(/\s+/g, ' ').trim().slice(0, limit);
    const hasReply = !!sessionId && replyable;
    const replyPlaceholder = settings.uiLanguage === 'bn' ? 'DROPs-কে উত্তর দিন' : 'Reply to DROPs';
    const go = (reply = '') => {
      if (sessionId) notificationActivations.push({ sessionId, reply });
      // A reply is sent without pulling the user away from what they are doing.
      if (!reply || !win || win.isDestroyed()) showWindow();
      openNotificationSessions();
    };
    if (process.platform === 'win32') {
      if (!silent) shell.beep();
      desktopToasts().show({
        title: clean(title || 'DROPs', 100), body: clean(body || '', 240), stay: !silent, placeholder: replyPlaceholder,
        onOpen: () => go(), ...(hasReply ? { onReply: go } : {}),
      });
      // Cards leave no history in Windows, so the taskbar button stays lit until DROPs is opened.
      if (win && !win.isDestroyed() && win.isVisible()) win.flashFrame(true);
      return;
    }
    if (!Notification.isSupported()) return;
    const n = new Notification({
      title: clean(title || 'DROPs', 100), body: clean(body || '', 240), silent,
      icon: resolveAssetPath('icon.png'),
      hasReply, ...(hasReply ? { replyPlaceholder } : {}),
    });
    const release = () => activeNotifications.delete(n);
    let activated = false;
    const activate = (reply = '') => {
      if (activated) return;
      activated = true;
      release();
      go(reply);
    };
    n.once('close', release);
    n.once('failed', release);
    n.once('click', () => activate());
    if (hasReply) n.on('reply', (details, legacyText) => {
      const reply = details?.reply ?? legacyText;
      if (typeof reply === 'string' && reply.trim()) activate(reply.trim().slice(0, 3000));
    });
    activeNotifications.add(n);
    try { n.show(); } catch { release(); }
  } catch { /* notifications are best-effort */ }
}
// ---------- models ----------
const modelCatalogs = new Map();
/** @param {string} id @param {() => Promise<any[] | {models: any[], warning?: string}>} fetchModels */
function loadModelCatalog(id, fetchModels, force = false) {
  const prior = modelCatalogs.get(id);
  if (prior?.pending) return prior.pending;
  if (!force && prior && Date.now() - prior.at < (prior.error || prior.warning ? 15_000 : 300_000)) return Promise.resolve(prior);
  const entry = { at: 0, pending: null, models: prior?.models || [], error: null, warning: null };
  entry.pending = Promise.resolve().then(fetchModels).then((result) => {
    entry.models = Array.isArray(result) ? result : result.models;
    entry.warning = Array.isArray(result) ? null : result.warning;
  }, (error) => {
    entry.error = String(error?.message || error);
  }).then(() => {
    entry.at = Date.now();
    entry.pending = null;
    return entry;
  });
  modelCatalogs.delete(id);
  modelCatalogs.set(id, entry);
  while (modelCatalogs.size > 32) modelCatalogs.delete(modelCatalogs.keys().next().value);
  return entry.pending;
}
function getNativeCatalog(id, force = false) {
  const key = id === 'gemini' ? store.getGeminiKey() : store.getApiKey();
  if (!key) return Promise.resolve({ models: [], error: `No ${id === 'gemini' ? 'Gemini' : 'Anthropic'} key saved.` });
  return loadModelCatalog(id, () => id === 'gemini' ? require('./gemini').listModels(key) : providers.listAnthropicModels(key), force);
}
function catalogRows(id, label, entry) {
  const rows = entry.models.map((model) => ({ ...model, provider: label }));
  const note = entry.error || entry.warning || (rows.length ? '' : 'The provider returned no models');
  if (note) rows.unshift({ id: `__${id}:catalog`, label: note.slice(0, 140), provider: label, disabled: true });
  return rows;
}

const handle = (ch, fn) => ipcMain.handle(ch, async (e, ...args) => {
  if (!win || win.isDestroyed()) throw new Error('Window is closed.');
  if (e.sender !== win.webContents || (e.senderFrame && e.senderFrame !== win.webContents.mainFrame)) {
    throw new Error('Unauthorized IPC sender.');
  }
  const url = e.senderFrame?.url;
  if (url && !url.startsWith('file://')) throw new Error('Unauthorized IPC frame origin.');
  return fn(...args);
});

handle('visual:report', (id, report) => visual.reportVisual(String(id), report));
const phone = require('./phone');
const tellPhone = phone.teller({ address: () => store.getSettings().phoneAddress, idleSeconds: () => powerMonitor.getSystemIdleTime(), language: () => store.getSettings().uiLanguage });
handle('phone:test', (address) => phone.send(String(address), store.getSettings().uiLanguage === 'bn' ? 'DROPs এখান থেকে জানাবে।' : 'DROPs can reach you here.'));
handle('phone:page', () => phonePage.status());
handle('phone:switch', async (on) => {
  if (on === true) await phonePage.start(); else await phonePage.stop();
  store.setSettings({ phonePage: on === true }); return phonePage.status();
});
handle('phone:join', (ip) => phonePage.join(typeof ip === 'string' && phonePage.status().addresses.some((a) => a.ip === ip) ? ip : undefined));
handle('phone:remove', async (id) => { await phonePage.remove(String(id)); return phonePage.status(); });
handle('notification:show', (title, body, sessionId, silent, replyable) => {
  // A chat asks something (with sound) or has ended (silent, may be answered). The phone hears which of the two, no words.
  if (typeof sessionId === 'string' && sessionId && (silent !== true || replyable === true)) tellPhone(silent === true ? 'done' : 'answer').then((r) => { if (r.error) require('./logger').warn('phone', r.error); });
  notify(title, body, { sessionId: typeof sessionId === 'string' ? sessionId : null, silent: silent === true, replyable: replyable === true });
});
handle('notification:ready', () => {
  notificationRendererReady = true;
  openNotificationSessions();
});

// Ollama state: 'off' (setting disabled), 'missing' (not installed), 'stopped' (installed, not running),
// 'empty' (running, no models), 'ready'.
let ollamaModels = null, ollamaAt = 0, ollamaState = 'stopped', ollamaSeq = 0;
function findOllamaExe() {
  const candidates = process.platform === 'win32'
    ? [path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Ollama', 'ollama.exe'), path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Ollama', 'ollama.exe')]
    : ['/usr/local/bin/ollama', '/opt/homebrew/bin/ollama', '/usr/bin/ollama', '/Applications/Ollama.app/Contents/Resources/ollama'];
  const hit = candidates.find((p) => p && fs.existsSync(p));
  if (hit) return hit;
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    const p = path.join(dir, process.platform === 'win32' ? 'ollama.exe' : 'ollama');
    if (dir && fs.existsSync(p)) return p;
  }
  return null;
}
async function getOllamaModels(force) {
  const s = store.getSettings();
  if (s.ollamaEnabled === false) { ollamaState = 'off'; return []; }
  if (!force && ollamaModels && Date.now() - ollamaAt < (ollamaModels.length ? 30000 : 5000)) return ollamaModels;
  const seq = ++ollamaSeq;
  try {
    const list = await require('./ollama').listModels(s.ollamaUrl);
    if (seq !== ollamaSeq) return ollamaModels || list;
    ollamaModels = list;
    providers.setInstalledOllama(list);
    ollamaState = ollamaModels.length ? 'ready' : 'empty';
  } catch {
    if (seq !== ollamaSeq) return ollamaModels || [];
    ollamaModels = [];
    ollamaState = findOllamaExe() ? 'stopped' : 'missing';
  }
  ollamaAt = Date.now();
  return ollamaModels;
}
// Starts `ollama serve` in the background and waits for the API.
async function startOllama() {
  const exe = findOllamaExe();
  if (!exe) return { ok: false, error: 'Ollama is not installed. Get it from ollama.com, then try again.' };
  const { spawn } = require('child_process');
  spawn(exe, ['serve'], { detached: true, stdio: 'ignore', windowsHide: true, env: require('./shell').scrubEnv() }).unref();
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 500));
    const list = await getOllamaModels(true);
    if (ollamaState !== 'stopped') return { ok: true, state: ollamaState, models: list.length };
  }
  return { ok: false, error: 'Ollama did not start within 30 seconds — try opening the Ollama app manually.' };
}
const OLLAMA_HINT = {
  stopped: 'Ollama is installed but not running — click to start it',
  missing: 'Ollama not installed — get it at ollama.com',
  empty: 'Ollama is running but has no models — run: ollama pull qwen3',
};

handle('app:info', async (force = false) => {
  const s = store.getSettings();
  const [claude, gem, localRaw, other] = await Promise.all([
    s.hasAnthropic ? getNativeCatalog('anthropic', force).then((r) => catalogRows('anthropic', 'Claude', r))
      : Object.entries(providers.CLAUDE).map(([id, m]) => ({ id, label: m.label, provider: 'Claude' })),
    s.hasGemini ? getNativeCatalog('gemini', force).then((r) => catalogRows('gemini', 'Gemini', r)) : [],
    getOllamaModels(force),
    getOaiModels(s, force),
  ]);
  const local = localRaw.map((m) => ({ ...m, provider: 'Local (Ollama)' }));
  const hasRealLocal = local.some((m) => m.id && !m.id.startsWith('__'));
  const hasRealOai = other.some((m) => m.id && !m.id.startsWith('__') && !m.disabled);
  const auto = (s.hasAnthropic || s.hasGemini || hasRealLocal || hasRealOai) ? [
    { id: 'auto', label: 'Auto (cost-optimized)', provider: 'Auto' },
    { id: 'fusion', label: 'Fusion (multi-model router)', provider: 'Auto' },
  ] : [];
  // Keep the Local group visible with a status line, so users know why it's empty and how to fix it.
  if (!local.length && OLLAMA_HINT[ollamaState]) local.push({ id: '__ollama:' + ollamaState, label: OLLAMA_HINT[ollamaState], provider: 'Local (Ollama)', disabled: ollamaState !== 'stopped', action: ollamaState === 'stopped' ? 'start-ollama' : null });
  else if (local.length && local.every((m) => m.cloud)) local.push({ id: '__ollama:onlycloud', label: 'Only cloud models installed — download a free local model in Settings', provider: 'Local (Ollama)', disabled: true });
  const withCtx = (m) => {
    if (!m.id || m.id.startsWith('__') || m.id === 'auto' || m.id === 'fusion') return m;
    const info = providers.contextInfo(m.id, s);
    return { ...m, context: info.window, contextKnown: info.known, compactsAt: providers.compactFrom(m.id, s) };
  };
  return { models: [...auto, ...claude, ...gem, ...other, ...local].map(withCtx), efforts: providers.EFFORTS, version: app.getVersion(), theme: effectiveTheme(), platform: process.platform };
});

function oaiModelsFor(pid, s, force = false) {
  const { apiKey } = require('./oai').endpoint(pid, s, (id) => store.getProviderKey(id));
  return loadModelCatalog(pid, async () => {
    try { return await require('./oai').listModels(pid, s, () => apiKey); }
    catch (error) { throw new Error(require('./oai').friendly(error, pid + ':?', s)?.message || error.message); }
  }, force);
}
async function getOaiModels(s, force) {
  const entries = [
    ...Object.entries(PROVIDERS),
    ...(s.customProviders || []).filter((cp) => cp && cp.id).map((cp) => [cp.id, cp]),
  ];
  const lists = await Promise.all(entries.filter(([pid]) => s.providers?.[pid]?.enabled).map(async ([pid, p]) => {
    const label = pid === 'custom' ? (s.customLabel || 'Custom') : (p.label || 'Custom');
    return catalogRows(pid, label, await oaiModelsFor(pid, s, force));
  }));
  return lists.flat();
}
handle('provider:test', async (pid) => {
  const s = store.getSettings();
  if (!Object.hasOwn(PROVIDERS, pid) && !s.customProviders?.some((provider) => provider?.id === pid)) {
    return { ok: false, error: 'Unknown OpenAI-compatible provider.' };
  }
  const r = await oaiModelsFor(pid, s, true);
  if (r.error) return { ok: false, error: r.error };
  if (!r.models.length) return { ok: true, detail: '0 models returned by /models — add model ID(s) manually in Models' };
  return { ok: true, detail: `${r.models.length} models in the catalog` };
});
handle('provider:list', () => {
  const s = store.getSettings();
  return [
    ...Object.entries(PROVIDERS).map(([id, p]) => ({ id, label: p.label, keyUrl: p.keyUrl || null, noKey: !!p.noKey, custom: !!p.custom, local: !!p.local, env: p.env || null })),
    ...(s.customProviders || []).filter((cp) => cp && cp.id).map((cp) => ({ id: cp.id, label: cp.label || 'Custom', keyUrl: null, noKey: false, custom: true, dynamic: true, baseURL: cp.baseURL || '', models: cp.models || [] })),
  ];
});

// Ollama model downloads with progress events.
handle('ollama:recommended', () => ({ models: require('./ollama').RECOMMENDED, ramGb: Math.round(require('os').totalmem() / 1024 ** 3) }));
let pulling = null;
handle('ollama:pull', async (name, confirmed = false) => {
  if (!require('./ollama').validPullName(name)) return { ok: false, error: 'Enter a valid Ollama model name, such as qwen3:4b.' };
  if (pulling) return { ok: false, error: `Already downloading ${pulling}.` };
  pulling = name;
  let lastSent = 0;
  try {
    const size = require('./ollama').RECOMMENDED.find((entry) => entry.name === name)?.size;
    if ((!size || Number.parseFloat(size) >= 8) && confirmed !== true) {
      return { ok: false, needsConfirm: size ? `${name} is approximately ${size}.` : `The download size for ${name} is unknown.`, error: 'Model download cancelled.' };
    }
    const s = store.getSettings();
    if (ollamaState === 'stopped' || ollamaState === 'missing') { const st = await startOllama(); if (!st.ok) return st; }
    await require('./ollama').pull(s.ollamaUrl, name, (p) => {
      if (Date.now() - lastSent < 250 && p.status !== 'success') return;
      lastSent = Date.now();
      if (win && !win.isDestroyed()) win.webContents.send('ollama:progress', { name, ...p });
    });
    ollamaModels = null;
    return { ok: true };
  } catch (e) { return { ok: false, error: e.message }; } finally { pulling = null; }
});
handle('settings:get', () => store.getSettings());
handle('settings:set', async (patch) => {
  patch = { ...patch };
  const needsServerTrust = patch.mcpServers && Object.keys(patch.mcpServers).length > 0 && !areSettingsServersTrusted(patch.mcpServers);
  if (Array.isArray(patch.recentProjects)) for (const p of patch.recentProjects) if (p && typeof p === 'string' && fs.existsSync(p)) store.addRecentProject(p);
  delete patch.recentProjects; delete patch.lastProject; // only changed by opening a project
  const s = await store.setSettingsAsync(patch);
  if (needsServerTrust) trustSettingsServers(s.mcpServers);
  if (patch.geminiKey !== undefined) modelCatalogs.delete('gemini');
  if (patch.apiKey !== undefined) modelCatalogs.delete('anthropic');
  if (patch.ollamaUrl !== undefined || patch.ollamaEnabled !== undefined) { ollamaModels = null; ollamaSeq++; }
  if (patch.providerKeys) for (const pid of Object.keys(patch.providerKeys)) modelCatalogs.delete(pid);
  if (patch.customProviders !== undefined) {
    // The user may have changed the server or its context size: ask it afresh.
    providers.forgetContextWindows((id) => id.startsWith('cp_'));
    const kept = Object.entries(s.learnedContext || {}).filter(([id]) => !id.startsWith('cp_'));
    store.setSettings({ learnedContext: Object.fromEntries(kept) }, {}, { internal: true });
  }
  if (patch.customProviders !== undefined) for (const pid of modelCatalogs.keys()) { if (pid.startsWith('cp_')) modelCatalogs.delete(pid); }
  if (patch.customBaseUrl !== undefined) modelCatalogs.delete('custom');
  if (patch.lmstudioUrl !== undefined || patch.lmstudioEnabled !== undefined) modelCatalogs.delete('lmstudio');
  if (patch.theme !== undefined) applyTheme(patch.theme);
  if (patch.mcpServers !== undefined || patch.allowProjectMcp !== undefined) syncMcp().catch(require('./logger').quiet('mcp', 'sync MCP servers'));
  return s;
});
handle('ollama:test', async () => {
  let list = await getOllamaModels(true);
  if (ollamaState === 'stopped') { const r = await startOllama(); if (!r.ok) return r; list = await getOllamaModels(true); }
  if (list.length) return { ok: true, detail: `${list.length} local model${list.length > 1 ? 's' : ''}: ${list.map((m) => m.id.slice(7)).join(', ')}` };
  return { ok: false, error: OLLAMA_HINT[ollamaState] || 'No response from Ollama.' };
});
handle('ollama:start', () => startOllama());
require('./ipc-features').registerFeatureIpc({ handle, store, getCurrentProject: () => currentProject,
  pickFolder: async (title) => (await dialog.showOpenDialog(win, { properties: ['openDirectory'], title })).filePaths[0] || null });
handle('mcp:status', () => {
  const servers = store.getSettings().mcpServers || {};
  return [...mcp.status(), ...(areSettingsServersTrusted(servers) ? [] : pendingSettingsMcp(servers))];
});
handle('mcp:signIn', async (name, origin) => {
  name = String(name);
  mcpSignIns.set(name, String(origin));
  try { await mcp.signIn(name); } finally { if (mcp.status().find((row) => row.name === name)?.status !== 'signing in') mcpSignIns.delete(name); }
  return mcpStatusRows();
});
handle('mcp:reconnect', async () => { mcp.resetSignIn(); await mcp.closeAll(); return syncMcp(); });
handle('lessons:list', () => require('./lessons').list());
handle('lessons:add', (text) => {
  try {
    const lessons = require('./lessons');
    lessons.add(String(text || ''), 'agent', 'user');
    return { ok: true, list: lessons.list() };
  } catch (e) { return { error: e.message }; }
});
handle('lessons:remove', (text) => require('./lessons').remove(String(text || '')));
handle('lessons:pin', (text) => require('./lessons').togglePin(String(text || '')));
handle('lessons:disable', (text) => require('./lessons').toggleDisable(String(text || '')));
handle('lessons:export', async () => {
  const r = await dialog.showSaveDialog(win, { title: 'Save the lessons', defaultPath: 'drops-lessons.json', filters: [{ name: 'Lessons', extensions: ['json'] }] });
  if (r.canceled || !r.filePath) return null;
  try { fs.writeFileSync(r.filePath, require('./lessons').exportLessons()); return { path: r.filePath }; } catch (e) { return { error: e.message }; }
});
handle('lessons:import', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Read lessons from a file', properties: ['openFile'], filters: [{ name: 'Lessons', extensions: ['json'] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  try { return { added: require('./lessons').importLessons(fs.readFileSync(r.filePaths[0], 'utf8')).added }; } catch { return { error: 'This file holds no lessons.' }; }
});
handle('share:session', async (id) => {
  const a = getAgent(id);
  if (!a) return { error: 'Open a chat first.' };
  try {
    return await require('./share').publishShare({ dataDir: store.getDataDir(), title: a.data.title, fileName: 'report.md', content: report.toMarkdown(a.data), confirm: true });
  } catch (e) {
    return { error: /ENOENT|not recognized|gh auth|not logged|authentication/i.test(e.message) ? 'Sharing needs the GitHub program "gh", signed in once: run "gh auth login" in a terminal.' : e.message };
  }
});
handle('redteam:attack', (root, files) => require('./redteam').attackFiles(projectRoot(root || currentProject), files || []));
handle('timeline:list', (root) => require('./timeline').listSnapshots(projectRoot(root || currentProject)));
handle('dream:run', (root) => require('./dream').runConfiguredCycle(projectRoot(root || currentProject)));
handle('dream:brief', (root) => require('./dream').latestBrief(projectRoot(root || currentProject)));
handle('mcp:trustProject', async () => {
  const project = currentProject;
  if (!project) return { error: 'No project open.' };
  const servers = projectServers(project);
  trustProject(project, servers);
  return syncMcp();
});
handle('checkpoints:restore', (sessionId, root, checkpointId) => require('./checkpoint').restoreCheckpoint(sessionId, projectRoot(root || currentProject), checkpointId));
handle('wiki:generate', (root) => {
  const p = projectRoot(root || currentProject);
  const extraRoots = store.getSettings().extraRootsByProject?.[p] || [];
  return require('./wiki').generateCodebaseWiki(p, { extraRoots });
});
handle('verify:build', async (root, opts = {}) => {
  const project = projectRoot(root || currentProject);
  const settings = store.getSettings();
  const sandbox = settings.sandbox ? new (require('./shell').Sandbox)(project, {
    image: settings.sandboxImage || 'node:22-bookworm',
    network: settings.sandboxNetwork !== false,
  }) : null;
  const { runs, stages, timeoutMs } = opts || {};
  try {
    return await require('./verify').runBuildVerification(project, { runs, stages, timeoutMs, sandbox });
  } finally {
    if (sandbox?.ready) await sandbox.destroy();
  }
});
handle('predict:suggest', async (root, opts = {}) => {
  const projectDir = projectRoot(root || currentProject), graph = await require('./codegraph').links(projectDir).catch(() => null);
  return require('./predict').suggestNext({ projectDir, ...(opts || {}), graph });
});
handle('predict:outcome', (root, info = {}) => require('./predict').recordOutcome(projectRoot(root || currentProject), /** @type {any} */ (info || {})));
handle('heal:poll', (root, opts = {}) => require('./heal').pollRemoteErrors(projectRoot(root || currentProject), opts || {}));
const { createBitController } = require('./ipc-bit');
const bitCtrl = createBitController({
  handle,
  getWin: () => win,
  getCurrentProject: () => currentProject,
  projectRoot,
  notify,
  store,
  agents,
  AgentSession,
  deps,
  resolveUtilityModel,
});
const { isBitInstalledIn, feedBitRuntimeError, startBitWatch, stopBitWatch } = bitCtrl;

handle('heal:runDrills', (root) => require('./heal').runSyntheticDrills(projectRoot(root || currentProject)));
handle('skills:trust', async (filePath, sha256) => {
  if (filePath && !sha256) return { error: 'That skill folder is too large to check, so it cannot be trusted.' };
  if (!filePath) return { error: 'filePath and sha256 are required.' };
  const resolved = path.resolve(String(filePath));
  // Trust only a skill of the open project, and only the content it has now.
  let skill = null;
  try {
    skill = require('./commands').listSkills(projectRoot(currentProject), null, {}).find((k) => path.resolve(k.file) === resolved);
  } catch { /* no project open */ }
  if (!skill) return { error: 'That skill is not part of the open project.' };
  if (skill.sha256 !== String(sha256)) return { error: 'The skill changed since it was shown. Review it again before trusting it.' };
  const s = store.getSettings();
  const next = { ...(s.trustedSkillHashes || {}), [resolved]: String(sha256) };
  store.setSettings({ trustedSkillHashes: next }, {}, { internal: true });
  return { ok: true };
});
handle('instructions:trust', async (root) => {
  const project = projectRoot(root || currentProject);
  const { projectInstructionsHash, instrTrustKey } = require('./agent-instructions');
  const hash = projectInstructionsHash(project);
  if (!hash) return { ok: true, empty: true };
  const s = store.getSettings();
  const next = { ...(s.trustedInstructionHashes || {}), [instrTrustKey(project)]: hash };
  store.setSettings({ trustedInstructionHashes: next }, {}, { internal: true });
  return { ok: true, hash };
});
// What a project brings that waits for the user's trust: repo instruction files and project skills.
handle('trust:status', async (root) => {
  let project;
  try { project = projectRoot(root || currentProject); } catch { return { instructions: { files: [], trusted: true }, skills: [] }; }
  const s = store.getSettings();
  const { withNested, instructionTrustState } = require('./agent-instructions');
  const instructions = await withNested(project, () => instructionTrustState(project, s.trustedInstructionHashes || {}));
  const skills = require('./commands').listSkills(project, null, s.trustedSkillHashes || {})
    .filter((k) => k.integrity === 'untrusted' || k.integrity === 'modified')
    .map((k) => ({ name: k.name, description: k.description, file: path.resolve(k.file), sha256: k.sha256, integrity: k.integrity }));
  return { instructions: { files: instructions.files, trusted: instructions.trusted }, skills };
});
handle('session:approveSpec', async (sessionId, expectedVersion) => {
  const agent = agents.get(sessionId);
  if (agent?.busy) return { error: 'Wait for the current turn to finish before approving.' };
  const data = agent?.data || store.loadSession(sessionId);
  if (!data) return { error: 'Session not found.' };
  const hash = planHash(data.plan);
  if (!hash) return { error: 'Save an implementation plan before approving.' };
  if (expectedVersion != null && data.plan.updated !== expectedVersion) {
    return { error: 'The plan has changed. Open the latest version before approving.' };
  }
  if (agent?.busy || planHash(data.plan) !== hash) return { error: 'The session or plan changed during approval.' };
  data.specApproved = true;
  data.specApprovedHash = hash;
  if (agent) agent.save(true);
  else store.saveSession(data);
  return { ok: true, specApprovedHash: hash };
});
handle('session:revokeSpec', (sessionId) => {
  const s = agents.get(sessionId);
  if (s) {
    s.data.specApproved = false;
    s.data.specApprovedHash = null;
    s.save();
    return { ok: true };
  }
  const d = store.loadSession(sessionId);
  if (!d) return { error: 'Session not found.' };
  d.specApproved = false;
  d.specApprovedHash = null;
  store.saveSession(d);
  return { ok: true };
});
handle('theme:set', (mode) => {
  const valid = ['system', 'light', 'dark'].includes(mode) ? mode : 'dark';
  store.setSettings({ theme: valid });
  return applyTheme(valid);
});
handle('settings:testKey', async (provider) => {
  const r = await getNativeCatalog(provider === 'gemini' ? 'gemini' : 'anthropic', true);
  if (r.error) return { ok: false, error: r.error };
  return { ok: true, detail: `${r.models.length} models in the catalog${r.warning ? ` · ${r.warning}` : ''}` };
});

// ---------- project & files ----------
// The renderer passes a project root with every file call, but it is never trusted: only a folder
// the user picked in the dialog (now or earlier: recent projects, saved sessions, their worktrees)
// can become the project, and file calls only work inside the current project.
const pathKey = (p) => { const r = path.resolve(String(p)); return process.platform === 'win32' ? r.toLowerCase() : r; };
let trashingProject = null;
function isKnownProject(p) {
  const k = pathKey(p);
  const s = store.getSettings();
  return [...(s.recentProjects || []), s.lastProject, ...store.listSessions().map((x) => x.projectDir)]
    .some((x) => x && pathKey(x) === k);
}
function projectRoot(root) {
  if (!currentProject || !root || pathKey(root) !== pathKey(currentProject)) throw new Error('File access is limited to the open project.');
  return currentProject;
}
handle('project:open', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], title: 'Open project folder' });
  if (r.canceled || !r.filePaths[0]) return null;
  store.addRecentProject(r.filePaths[0]);
  return r.filePaths[0];
});
handle('project:scratch', async () => {
  const parent = path.join(app.getPath('userData'), 'scratch-projects');
  await fs.promises.mkdir(parent, { recursive: true });
  const project = await fs.promises.mkdtemp(path.join(parent, 'Scratch-'));
  store.addRecentProject(project);
  return project;
});
handle('project:use', (p) => {
  if (trashingProject?.(p)) return null;
  if (!p || typeof p !== 'string' || !fs.existsSync(p) || !isKnownProject(p)) return null;
  try { if (!fs.statSync(p).isDirectory()) return null; } catch { return null; }
  store.addRecentProject(p);
  if (p !== currentProject) { currentProject = p; startBitWatch(p); if (store.getSettings().allowProjectMcp) syncMcp().catch(require('./logger').quiet('mcp', 'sync MCP servers')); }
  return p;
});

handle('project:trash', async (selectedRoot) => {
  try {
    if (trashingProject) throw new Error('Another project folder is already being removed.');
    const selected = projectRoot(selectedRoot);
    const root = fs.realpathSync.native(selected);
    const original = fs.lstatSync(selected);
    const contains = (parent, child) => {
      const rel = path.relative(pathKey(parent), pathKey(child));
      return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep));
    };
    const systemFolders = process.platform === 'win32'
      ? [process.env.SystemRoot, process.env.ProgramFiles, process.env['ProgramFiles(x86)']]
      : ['/etc', '/usr', '/bin', '/sbin', '/lib', '/System', '/Applications', '/Library'];
    if (!original.isDirectory() || original.isSymbolicLink() || pathKey(root) === pathKey(path.parse(root).root) ||
        [app.getPath('home'), app.getPath('userData'), process.execPath, app.getAppPath()].some((protectedPath) => contains(root, protectedPath)) ||
        systemFolders.some((protectedPath) => protectedPath && contains(protectedPath, root))) {
      throw new Error('Choose a project folder that does not contain system files, your home folder, or DROPs data.');
    }
    const inProject = (candidate) => {
      if (!candidate) return false;
      try { return contains(root, fs.realpathSync.native(candidate)); } catch { return contains(selected, candidate); }
    };
    const assertIdle = () => {
      if ([...agents.values()].some((a) => inProject(a.data.projectDir) && (a.busy || a.inlineRequests.size || a.procs.list().some((p) => p.running))) ||
          [...(taskManager?.activeTasks.values() || [])].some(({ task }) => inProject(task.workspace_id)) ||
          [...termSessions.values()].some(({ mgr }) => mgr.running && inProject(mgr.cwd)) ||
          fs.existsSync(path.join(root, '.bit', 'bit.lock'))) {
        throw new Error('Stop the running tasks and terminals in this project before removing it.');
      }
    };
    assertIdle();
    const bn = store.getSettings().uiLanguage === 'bn';
    const visibleRoot = root.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,
      (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
    if (!win || win.isDestroyed()) return { cancelled: true };
    const { response: choice } = await dialog.showMessageBox(win, {
      type: 'warning', defaultId: 0, cancelId: 0, noLink: true, title: 'DROPs',
      message: bn ? 'পুরো প্রজেক্ট ফোল্ডারটি মুছে ফেলবেন?' : 'Delete the entire project folder?',
      detail: `${visibleRoot}\n\n${bn
        ? 'স্থায়ীভাবে মুছলে ফাইলগুলো রিসাইকেল বিনে যাবে না।'
        : 'Permanently deleted files skip the Recycle Bin.'}`,
      buttons: bn ? ['বাতিল', 'রিসাইকেল বিনে পাঠান', 'স্থায়ীভাবে মুছুন'] : ['Cancel', 'Move to Recycle Bin', 'Delete Permanently'],
    });
    if (choice !== 1 && choice !== 2) return { cancelled: true };
    const permanent = choice === 2;
    projectRoot(selected);
    const now = fs.lstatSync(selected);
    if (!now.isDirectory() || now.isSymbolicLink() || now.ino !== original.ino || now.dev !== original.dev ||
        pathKey(fs.realpathSync.native(selected)) !== pathKey(root)) throw new Error('The project folder changed during confirmation.');
    assertIdle();
    stopBitWatch();
    trashingProject = inProject;
    currentProject = null;
    try {
      if (permanent) await fs.promises.rm(root, { recursive: true });
      else await shell.trashItem(root);
    }
    catch (error) {
      if (!currentProject && fs.existsSync(selected)) { currentProject = selected; startBitWatch(selected); }
      if (permanent) throw new Error(`Could not finish deleting the project. Some files may already have been removed. ${error.message}`);
      throw error;
    } finally { trashingProject = null; }
    try { store.pruneMissingProjects(); } catch { /* the regular project list refresh will retry */ }
    syncMcp().catch(require('./logger').quiet('mcp', 'sync MCP servers'));
    return { ok: true, permanent };
  } catch (error) { return { error: error.message }; }
});

const HIDDEN = new Set(['node_modules', '.git', '__pycache__', '.venv', '.next', 'obj', '.cache']);
handle('fs:list', async (root, rel) => {
  try {
    const abs = resolveInRoot(projectRoot(root), rel || '.');
    const ents = await fs.promises.readdir(abs, { withFileTypes: true });
    return ents.filter((e) => !(e.isDirectory() && HIDDEN.has(e.name)))
      .map((e) => ({ name: e.name, dir: e.isDirectory(), rel: path.join(rel || '', e.name).replace(/\\/g, '/') }))
      .sort((a, b) => (Number(b.dir) - Number(a.dir)) || a.name.localeCompare(b.name));
  } catch { return []; }
});
handle('fs:read', async (root, rel, allowSensitive = false) => {
  try {
    const dir = projectRoot(root);
    const target = resolveInRoot(dir, rel);
    const abs = resolveInRoot(await fs.promises.realpath(dir), await fs.promises.realpath(target));
    if ((isSensitiveFile(target) || isSensitiveFile(abs)) && allowSensitive !== true) {
      return { sensitive: true, error: 'This file can hold secrets. Open it in the editor to see it.' };
    }
    const st = await fs.promises.stat(abs);
    if (st.size > 5 * 1024 * 1024) return { error: 'File is larger than 5 MB.' };
    const buf = await fs.promises.readFile(abs);
    if (buf.subarray(0, 8000).includes(0)) return { error: 'Binary file.' };
    return { content: buf.toString('utf8') };
  } catch (e) {
    return { error: e?.code === 'ENOENT' ? 'File not found.' : (e?.message || 'Could not read file.'), notFound: e?.code === 'ENOENT' };
  }
});
handle('fs:readImage', async (root, rel) => {
  try {
    const dir = projectRoot(root);
    const target = resolveInRoot(dir, rel);
    const abs = resolveInRoot(await fs.promises.realpath(dir), await fs.promises.realpath(target));
    if (isSensitiveFile(target) || isSensitiveFile(abs)) return { error: 'Sensitive files are unavailable in image previews.' };
    const media = require('./media');
    if (!media.imageType(abs)) return { error: 'Unsupported image format.' };
    const stat = await fs.promises.stat(abs);
    if (!stat.isFile()) return { error: 'Image file not found.' };
    if (stat.size > media.MAX_IMAGE_BYTES) return { error: 'Images are limited to 5 MB.' };
    const { source } = await media.readImage(abs);
    return { src: `data:${source.media_type};base64,${source.data}` };
  } catch (error) {
    return { error: error?.code === 'ENOENT' ? 'Image file not found.' : 'Could not read this project image.' };
  }
});
handle('fs:readVideo', async (root, rel) => {
  try { return await require('./show-files').readFilm(projectRoot(root), rel); } catch (error) { return { error: `The film cannot be shown: ${error?.message || 'unknown error'}.` }; }
});
handle('chat:readPdf', async (bytes, filename) => {
  if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > 5 * 1024 * 1024) throw new Error('PDF attachments must contain a file up to 5 MB.');
  const name = path.basename(String(filename || 'document.pdf')).replace(/[\r\n]/g, ' ');
  return require('./media').readPdfData(Uint8Array.from(bytes), name);
});
handle('chat:readFile', async (bytes, filename) => {
  if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > 10 * 1024 * 1024) throw new Error('Attachments must contain a file up to 10 MB.');
  const name = path.basename(String(filename || 'attachment.bin')).replace(/[\r\n]/g, ' ');
  return require('./media').readAnyFileData(Buffer.from(bytes), name);
});
handle('fs:write', async (root, rel, content) => {
  const dir = projectRoot(root);
  const tools = require('./tools');
  tools.resolveInRoot(dir, rel);
  return tools.safeWriteFile(dir, rel, content);
});
const EXEC_EXT = /\.(exe|bat|cmd|ps1|vbs|vbe|js|jse|wsf|wsh|msi|msp|mst|scr|com|pif|hta|lnk|url|reg|scf|cpl|msc|jar|inf|chm|appref-ms|settingcontent-ms|desktop|app|appimage|command|sh|scpt|workflow|dmg|pkg|deb|rpm)$/i;
handle('fs:openPath', (root, rel) => {
  const target = resolveInRoot(projectRoot(root), rel || '.');
  if (EXEC_EXT.test(target.replace(/[. ]+$/, ''))) { shell.showItemInFolder(target); return ''; }
  return shell.openPath(target);
});
handle('files:save', (root, rels) => require('./show-files').saveCopies(projectRoot(root), rels, { dialog, win, downloads: app.getPath('downloads') }));
handle('fs:reveal', (root, rel) => shell.showItemInFolder(resolveInRoot(projectRoot(root), rel || '.')));
// Ctrl+K searches as you type: the project's file list is listed once and reused for a few seconds.
let fileListCache = null; // { root, at, files }
handle('fs:search', async (root, q) => {
  const dir = projectRoot(root);
  let files;
  if (fileListCache && fileListCache.root === dir && Date.now() - fileListCache.at < 10_000) files = fileListCache.files;
  else {
    files = await require('fast-glob')('**/*', { cwd: dir, ignore: IGNORE, onlyFiles: true, suppressErrors: true, deep: 12 });
    fileListCache = { root: dir, at: Date.now(), files };
  }
  const needle = String(q || '').toLowerCase();
  const score = (f) => { const l = f.toLowerCase(); const b = l.split('/').pop(); return (b.startsWith(needle) ? 0 : b.includes(needle) ? 1 : 2) * 1000 + f.length; };
  return files.filter((f) => f.toLowerCase().includes(needle)).sort((a, b) => score(a) - score(b)).slice(0, 40);
});
handle('fs:searchText', async (root, opts = {}) => {
  const dir = projectRoot(root);
  const query = String(opts?.query || '');
  if (!query) return { matches: [], truncated: false, fileCount: 0 };
  const isRegex = !!opts?.isRegex;
  const caseSensitive = !!opts?.caseSensitive;
  const maxMatches = Math.min(300, Math.max(1, Number(opts?.maxMatches) || 200));
  let re;
  try {
    const flags = caseSensitive ? 'g' : 'gi';
    re = isRegex ? new RegExp(query, flags) : new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags);
  } catch (e) {
    return { error: `Invalid search pattern: ${e.message}`, matches: [] };
  }
  const files = await require('fast-glob')('**/*', { cwd: dir, ignore: IGNORE, onlyFiles: true, suppressErrors: true, deep: 12 });
  const realDir = await fs.promises.realpath(dir);
  const matches = [];
  let fileCount = 0;
  let truncated = false;
  for (const rel of files) {
    if (matches.length >= maxMatches) { truncated = true; break; }
    let abs;
    try {
      const target = resolveInRoot(dir, rel);
      if (isSensitiveFile(target)) continue;
      abs = resolveInRoot(realDir, await fs.promises.realpath(target));
      if (isSensitiveFile(abs)) continue;
    } catch { continue; }
    let st;
    try { st = await fs.promises.stat(abs); } catch { continue; }
    if (!st.isFile() || st.size > 1024 * 1024) continue;
    let buf;
    try { buf = await fs.promises.readFile(abs); } catch { continue; }
    if (buf.subarray(0, 8000).includes(0)) continue;
    const lines = buf.toString('utf8').split(/\r?\n/);
    let fileHadMatch = false;
    for (let i = 0; i < lines.length; i++) {
      re.lastIndex = 0;
      if (re.test(lines[i])) {
        if (!fileHadMatch) { fileHadMatch = true; fileCount++; }
        matches.push({ rel, line: i + 1, text: lines[i].slice(0, 240) });
        if (matches.length >= maxMatches) { truncated = true; break; }
      }
    }
  }
  return { matches, truncated, fileCount };
});
handle('fs:replaceText', async (root, opts = {}) => {
  const dir = projectRoot(root);
  const query = String(opts?.query || '');
  const replacement = String(opts?.replacement ?? '');
  if (!query) return { error: 'Search query is empty.' };
  const isRegex = !!opts?.isRegex;
  const caseSensitive = !!opts?.caseSensitive;
  const targetFiles = Array.isArray(opts?.files) ? opts.files.map(String) : [];
  if (!targetFiles.length) return { error: 'No files selected for replacement.' };
  let re;
  try {
    const flags = caseSensitive ? 'g' : 'gi';
    re = isRegex ? new RegExp(query, flags) : new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags);
  } catch (e) {
    return { error: `Invalid search pattern: ${e.message}` };
  }
  const { safeWriteFile } = require('./tools');
  let replacedFiles = 0;
  let totalReplacements = 0;
  for (const rel of targetFiles.slice(0, 200)) {
    const target = resolveInRoot(dir, rel);
    const abs = resolveInRoot(await fs.promises.realpath(dir), await fs.promises.realpath(target));
    if (isSensitiveFile(target) || isSensitiveFile(abs)) continue;
    const st = await fs.promises.stat(abs);
    if (!st.isFile() || st.size > 1024 * 1024) continue;
    const buf = await fs.promises.readFile(abs);
    if (buf.subarray(0, 8000).includes(0)) continue;
    const orig = buf.toString('utf8');
    let count = 0;
    const next = orig.replace(re, (...args) => {
      count++;
      return isRegex ? args[0].replace(new RegExp(re.source, re.flags.replace('g', '')), replacement) : replacement;
    });
    if (count > 0 && next !== orig) {
      await safeWriteFile(dir, rel, next);
      replacedFiles++;
      totalReplacements += count;
    }
  }
  return { ok: true, replacedFiles, totalReplacements };
});
// The code map in the right panel: touched files, their neighbours and what a change could break.
handle('codegraph:map', (root, touched) => {
  try { return require('./codegraph').graphMap(projectRoot(root), Array.isArray(touched) ? touched.slice(0, 200).map(String) : []); }
  catch { return { totalFiles: 0, nodes: [], edges: [], blastRadius: [] }; }
});
handle('codegraph:typeCheck', async (root) => {
  try { return await require('./codegraph').typeCheckAsync(projectRoot(root)); }
  catch (e) { return `Type check failed: ${e.message}`; }
});
handle('codegraph:checkAll', async (root) => {
  try { return await require('./codegraph').checkAllProblemsAsync(projectRoot(root)); }
  catch (e) { return `Project check failed: ${e.message}`; }
});
handle('codegraph:semanticSearch', (root, query, limit) => {
  try { return require('./codegraph').semanticSearch(projectRoot(root), String(query || ''), Math.min(50, Math.max(1, Number(limit) || 20))); }
  catch { return []; }
});
handle('lsp:diagnostics', async (root, file) => {
  try { return await require('./lsp').getFileDiagnostics(projectRoot(root), String(file || '')); }
  catch { return []; }
});
handle('lsp:hover', async (root, file, line, col) => {
  try { return await require('./lsp').getHoverInfo(projectRoot(root), String(file || ''), Number(line) || 1, Number(col) || 1); }
  catch { return null; }
});
handle('lsp:definition', async (root, file, line, col) => {
  try { return await require('./lsp').getDefinitionLocation(projectRoot(root), String(file || ''), Number(line) || 1, Number(col) || 1); }
  catch { return null; }
});

// ---------- custom slash commands ----------
// Markdown files in <project>/.drops/commands/ (or the older .h2o/commands/) and in the user's DROPs data folder (commands/) become
// "/name" commands. Optional front matter: `description: …`. `$ARGUMENTS` is replaced by the text
// typed after the command.
handle('commands:list', (root) => {
  let project = null;
  try { project = projectRoot(root); } catch { /* no project open */ }
  const cmds = listCommands(project, path.join(app.getPath('userData'), 'commands'));
  // Skills can be called by name too: /release-notes runs the request with that skill.
  const have = new Set(cmds.map((c) => c.name));
  const skills = require('./commands').listSkills(project, path.join(app.getPath('userData'), 'skills'), store.getSettings().trustedSkillHashes || {})
    .filter((k) => !have.has(k.name))
    .map((k) => ({ name: k.name, description: `Skill: ${k.description}`, prompt: `Use the "${k.name}" skill (load it with the skill tool) for this: $ARGUMENTS`, source: k.source }));
  // Prompts of connected MCP servers: /mcp__server__prompt. Sending one fetches it (see agent:send).
  for (const k of skills) have.add(k.name);
  const prompts = mcp.promptCommands().filter((c) => !have.has(c.name))
    .map(({ name, description, prompt, source }) => ({ name, description, prompt, source }));
  return [...cmds, ...skills, ...prompts];
});
const userSkillsDir = () => path.join(app.getPath('userData'), 'skills');
handle('skills:installed', () => require('./skill-store').installedSkills(userSkillsDir()));
handle('skills:off', (name, off) => ({ ok: require('./own-skills').setOff(String(name || ''), off === true, userSkillsDir()) }));
handle('skills:remove', (name) => ({ ok: require('./skill-store').removeSkill(String(name || ''), userSkillsDir()) }));
handle('commands:openFolder', async (where) => {
  const dir = where === 'project' && currentProject ? path.join(currentProject, '.drops', 'commands') : path.join(app.getPath('userData'), 'commands');
  await fs.promises.mkdir(dir, { recursive: true });
  return shell.openPath(dir);
});

function sessionsUsingWorktree(wtDir, excludeId = null) {
  if (!wtDir) return [];
  const wtKey = pathKey(wtDir);
  const insideWt = (p) => {
    if (!p) return false;
    const pk = pathKey(p);
    return pk === wtKey || pk.startsWith(wtKey + path.sep);
  };
  const ids = new Set();
  for (const [aid, a] of agents) {
    if (aid === excludeId) continue;
    if (insideWt(a.data?.worktree?.worktree) || insideWt(a.data?.projectDir)) ids.add(aid);
  }
  for (const s of store.listSessions()) {
    if (s.id === excludeId) continue;
    if (insideWt(s.projectDir)) ids.add(s.id);
  }
  return [...ids];
}

// ---------- sessions ----------
handle('history:clear', async () => {
  if (clearingHistory || tasks().activeTasks.size || [...agents.values()].some((agent) => agent.busy || agent.inlineRequests.size)) {
    return { error: 'Wait for running tasks and replies to finish, or stop them before clearing history.' };
  }
  clearingHistory = true;
  try {
    // Fixed, app-owned stores only. Project files, schedules, and provider settings are separate.
    store.clearProjectHistory();
    tasks().clearHistory();
    fs.rmSync(path.join(brand.appDataDir(), 'progress'), { recursive: true, force: true });
    require('./lessons').clearHistory();
    for (const agent of agents.values()) agent.dispose();
    agents.clear();
    releasedAllows.clear();
    await store.flushSessionWrites();
    await store.flushIndex();
    store.clearSessionHistory();
    return { ok: true };
  } finally {
    clearingHistory = false;
  }
});
handle('session:list', () => store.listSessions());
handle('session:search', (q) => store.searchSessions(q));
handle('session:new', async (projectDir, opts = {}) => {
  if (clearingHistory) return { error: 'Local history is being cleared.' };
  try { projectDir = projectRoot(projectDir); } catch (e) { return { error: e.message }; }
  let dir = projectDir, worktree = null;
  if (opts.worktree) {
    try { worktree = await git.withWorktreeLock(projectDir, () => git.worktreeAdd(projectDir, opts.worktreeLabel || 'task')); dir = worktree.dir; }
    catch (e) { return { error: e.stderr?.trim() || e.message }; }
  }
  const data = store.newSession(dir, opts);
  if (worktree) { data.worktree = worktree; data.title = `[${worktree.branch}] New session`; }
  store.saveSession(data);
  registerAgent(data.id, new AgentSession(data, deps));
  return data;
});
handle('worktree:merge', async (id) => {
  const a = getAgent(id);
  if (!a?.data.worktree) return { error: 'This session is not in a worktree.' };
  const wt = a.data.worktree;
  for (const [, other] of agents) {
    if ((other.data?.worktree?.worktree === wt.worktree || other.data?.projectDir === a.data.projectDir) && other.busy) {
      return { error: 'Stop the agent in this worktree first.' };
    }
  }
  try {
    return { ok: true, message: await git.withWorktreeLock(wt.repo, () => git.worktreeMerge(wt, `DROPs: ${a.data.title}`)) };
  } catch (e) { return { error: e.stderr?.trim() || e.message }; }
});
handle('worktree:remove', async (id) => {
  const a = getAgent(id);
  if (!a?.data.worktree) return { error: 'This session is not in a worktree.' };
  if (a.busy) return { error: 'Stop the agent first.' };
  const wt = a.data.worktree;
  const peers = sessionsUsingWorktree(wt.worktree, id);
  if (peers.length) return { error: `Another session (${peers.length}) still uses this worktree. Delete or move it first.` };
  await a.dispose(); // a SessionEnd hook may still stand in that folder
  try { await git.withWorktreeLock(wt.repo, () => git.worktreeRemove(wt)); }
  catch (e) { return { error: e.stderr?.trim() || e.message }; }
  agents.delete(id);
  releasedAllows.delete(id);
  tasks().cleanupSession(id);
  store.deleteSession(id);
  return { ok: true };
});
handle('session:import', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Import shared session', filters: [{ name: 'DROPs session', extensions: ['json'] }], properties: ['openFile'] });
  if (r.canceled || !r.filePaths[0]) return null;
  try {
    const stat = fs.statSync(r.filePaths[0]);
    if (stat.size > 25 * 1024 * 1024) return { error: 'Session file exceeds 25 MB limit.' };
    const j = JSON.parse(fs.readFileSync(r.filePaths[0], 'utf8'));
    if (!j || !j.h2oSession || !Array.isArray(j.messages)) return { error: 'Not a DROPs session file.' };
    if (!currentProject) return { error: 'Open a project first; the imported session is attached to it.' };
    const clean = report.validateImportedSession(j);
    const data = store.newSession(currentProject, { model: clean.model });
    Object.assign(data, { title: `[shared] ${clean.title}`, archive: clean.messages, messages: [], toolMeta: clean.toolMeta, todos: clean.todos, changes: {}, imported: true });
    store.saveSession(data);
    registerAgent(data.id, new AgentSession(data, deps));
    return { id: data.id };
  } catch (e) { return { error: e.message }; }
});
// Fork: a new session that starts with this conversation so far (worktrees get their own isolated copy).
handle('session:fork', async (id) => {
  const a = getAgent(id);
  if (!a) return { error: 'Session not found' };
  if (a.busy) return { error: 'Wait for the agent to finish, then fork.' };
  const src = JSON.parse(JSON.stringify(a.data));
  let forkedDir = src.projectDir;
  let forkedWt = null;
  if (src.worktree) {
    try {
      forkedWt = await git.withWorktreeLock(src.worktree.repo, () => git.worktreeFork(src.worktree, 'fork'));
      forkedDir = forkedWt.dir;
    } catch (e) {
      return { error: e.stderr?.trim() || e.message };
    }
  }
  const data = store.newSession(forkedDir, { model: src.model, effort: src.effort, mode: src.mode });
  Object.assign(data, {
    title: `Fork: ${src.title}`.slice(0, 80), messages: src.messages, archive: src.archive || [], compactions: src.compactions || [],
    toolMeta: src.toolMeta || {}, todos: src.todos || [], requirements: src.requirements, forkedFrom: id,
    inlineExchanges: src.inlineExchanges?.filter((reply) => reply.text || reply.error),
    turns: (src.turns || []).map((t) => ({ ...t, files: {} })), // the original keeps the file checkpoints
  });
  if (forkedWt) data.worktree = forkedWt;
  store.saveSession(data);
  registerAgent(data.id, new AgentSession(data, deps));
  return { id: data.id };
});
handle('session:load', (id) => { const a = getAgent(id); return a ? forRenderer(a.data, { busy: a.busy, procs: a.procs.list(), activeInlineIds: [...a.inlineRequests.keys()] }) : null; });
handle('session:delete', (id) => {
  agents.get(id)?.dispose();
  agents.delete(id);
  releasedAllows.delete(id);
  tasks().cleanupSession(id);
  store.deleteSession(id);
  return true;
});
handle('session:pin', (id, on) => { const a = getAgent(id); if (!a) return false; a.data.pinned = !!on; a.save(true); return true; });
handle('session:rename', (id, title) => { const a = getAgent(id); if (!a) return false; a.data.title = title; a.data.titleSource = 'manual'; a.save(true); return true; });
const yoloGate = createYoloGate();

handle('session:setOptions', async (id, opts = {}) => {
  const a = getAgent(id);
  if (!a) return false;
  return yoloGate.setOptions(a, id, opts);
});
handle('session:baseline', (id, rel) => getAgent(id)?.baseline(rel) || { found: false });
handle('session:revert', async (id, rel) => { const a = getAgent(id); if (!a) return { error: 'Session not found.' }; try { return { ok: await a.revertFile(rel) }; } catch (e) { return { error: e.message }; } });
handle('diff:applyHunk', async (root, payload = {}) => {
  try {
    const proj = projectRoot(root || currentProject);
    const diffHunks = require('../shared/diff-hunks');
    let targetHunk = null;
    if ((payload.action === 'accept' || payload.action === 'reject') && typeof payload.hunkIndex === 'number') {
      try {
        const computed = diffHunks.computeHunks(String(payload.originalText ?? ''), String(payload.expectedModifiedText ?? ''));
        targetHunk = computed[payload.hunkIndex] || null;
      } catch { /* best-effort taste capture */ }
    }
    const res = await diffHunks.applyDiffHunkOnDisk({
      root: proj,
      rel: payload.rel,
      originalText: payload.originalText,
      expectedModifiedText: payload.expectedModifiedText,
      hunkIndex: payload.hunkIndex,
      action: payload.action,
    });
    if (res?.ok && targetHunk && store.getSettings().lessons !== false) {
      try { require('./lessons').recordDiffDecision({ rel: payload.rel, action: payload.action, hunk: targetHunk }); } catch { /* best-effort */ }
    }
    return res;
  } catch (e) {
    return { error: e.message, code: e.code || 'EDIFFHUNK' };
  }
});
handle('session:permissions', (id) => {
  const a = getAgent(id);
  return a ? { mode: a.data.mode || 'ask', always: [...a.alwaysAllow], ...a.commandRules() } : { error: 'Session not found.' };
});
handle('session:compact', async (id, opts) => {
  const a = getAgent(id);
  if (!a) return { error: 'Session not found.' };
  try { const ok = await a.compactNow(opts); return ok ? { ok, session: forRenderer(a.data) } : { error: 'Nothing to compact yet.' }; } catch (e) { return { error: e.message }; }
});
handle('session:export', async (id, format = 'md') => {
  const a = getAgent(id);
  if (!a) return null;
  const name = a.data.title.replace(/[^\w\- ]+/g, '').trim().slice(0, 50) || 'session';
  const kinds = { md: ['Markdown', 'md', report.toMarkdown], html: ['HTML review report', 'html', report.toHtml], json: ['DROPs session (shareable)', 'json', report.toShareJson] };
  const [label, ext, fn] = kinds[format] || kinds.md;
  const r = await dialog.showSaveDialog(win, { title: `Export — ${label}`, defaultPath: `${name}${format === 'json' ? '.drops' : ''}.${ext}`, filters: [{ name: label, extensions: [ext] }] });
  if (r.canceled) return null;
  try {
    fs.writeFileSync(r.filePath, fn(a.data));
  } catch (e) {
    return { error: e.message || 'Export failed.' };
  }
  if (format === 'html') shell.openExternal(require('url').pathToFileURL(r.filePath).href);
  return r.filePath;
});
handle('app:doctor', async (id) => {
  const a = id ? getAgent(id) : null;
  const projectDir = a?.data?.projectDir || '';
  const settings = store.getSettings();
  const keys = { anthropic: !!store.getApiKey(), gemini: !!store.getGeminiKey() };
  const mcpStatus = mcp.status();
  const hooksInfo = require('./hooks').loadHooks(projectDir, settings);
  const { listSkills, listCommands } = require('./commands');
  const skillsCount = listSkills(projectDir, path.join(app.getPath('userData'), 'skills'), settings.trustedSkillHashes || {}).length;
  const commandsCount = listCommands(projectDir, path.join(app.getPath('userData'), 'commands')).length;
  return require('./doctor').runDoctor({ projectDir, settings, keys, mcpStatus, hooksInfo, skillsCount, commandsCount });
});
handle('session:context', async (id, model) => {
  const a = getAgent(id);
  if (!a) return { error: 'Session not found.' };
  return require('./context-breakdown').contextBreakdown(a, model);
});
handle('outputStyle:list', async (id) => {
  const a = id ? getAgent(id) : null;
  const projectDir = a?.data?.projectDir || '';
  const styles = require('./output-styles').listOutputStyles(projectDir, app.getPath('userData'));
  return { current: store.getSettings().outputStyle || 'default', styles: styles.map(({ name, description, source }) => ({ name, description, source })) };
});
handle('outputStyle:set', async (name) => {
  const next = String(name || 'default').trim().toLowerCase() || 'default';
  store.setSettings({ outputStyle: next });
  return { ok: true, current: next };
});

// ---------- agent & tasks ----------
async function sendToAgent(id, text, opts, images, extra = /** @type {any} */ ({})) {
  const a = getAgent(id);
  if (!a) return { error: 'Session not found' };
  if (trashingProject?.(a.data.projectDir)) return { error: 'This project folder is being removed.' };
  try {
    const refused = await yoloGate.checkSend(a, id, opts);
    if (refused) return { error: refused };
    const replyId = /^inl_[\da-f-]{36}$/i.test(extra?.replyId || '') ? extra.replyId : undefined;
    // An MCP prompt slash command: the server renders the prompt now (the user chose to run it).
    const prompt = (await mcp.expandPromptCommand(text)) ?? text;
    return await tasks().submitTask({
      session_id: id,
      workspace_id: a.data.projectDir,
      prompt,
      images: images || [],
      opts: opts || {},
    }, { action: extra?.action || 'queue', replyId, quiet: extra?.quiet === true });
  } catch (err) {
    return { error: err.message };
  }
}
handle('agent:send', sendToAgent);
function stopAgent(id) {
  const activeTask = tasks().getActiveTaskForSession(id);
  if (activeTask) tasks().cancelTask(activeTask.task_id);
  getAgent(id)?.stop();
  return true;
}
handle('agent:stop', stopAgent);
handle('task:list', (filter) => tasks().listTasks(filter));
handle('task:cancel', (taskId) => tasks().cancelTask(taskId));
handle('task:clear', (sessionId) => tasks().clearFinishedTasks(sessionId || null));
handle('task:queued', (sessionId) => tasks().queuedFor(sessionId));
handle('task:runNow', (taskId) => tasks().runQueuedNow(taskId));
handle('task:updateQueued', (sid, taskId, patch) => tasks().updateQueued(sid, taskId, patch));
handle('agent:permission', async (id, reqId, decision, feedback) => answerPermission(agents.get(id), reqId, decision, feedback));
handle('agent:bringToForeground', (bgId) => {
  const bg = getAgent(bgId);
  if (!bg) return { error: 'Background session not found.' };
  bg.data.isBackground = false;
  store.saveSession(bg.data);
  for (const active of tasks().activeTasks.values()) {
    if (active.task.session_id === bgId) {
      active.task.isBackground = false;
      tasks().saveTask(active.task);
    }
  }
  return { session: forRenderer(bg.data, { busy: bg.busy }) };
});
handle('agent:rewind', async (id, turnIndex) => {
  const a = getAgent(id);
  if (!a) return { error: 'Session not found.' };
  try { const r = await a.rewind(turnIndex); return { ...r, session: forRenderer(a.data, { busy: false }) }; } catch (e) { return { error: e.message }; }
});
handle('proc:stop', (id, pid) => getAgent(id)?.procs.stop(pid));
handle('proc:output', (id, pid) => require('./shell').redact(getAgent(id)?.procs.get(pid)?.output.slice(-200000) || '').text);
browser.setStreamHandler((ev) => {
  if (win && !win.isDestroyed()) win.webContents.send('browser:stream', ev);
});
browser.setErrorSink((key, msg) => {
  feedBitRuntimeError(key, msg, 'browser');
});
require('./browser-logins').setVault({ get: store.getBrowserLogins, set: store.setBrowserLogins });
handle('browser:logins', async (key) => browser.loginInfo(key || currentProject || 'default'));
handle('browser:remember-login', async (key, site, on) => browser.rememberLogin(key || currentProject || 'default', site, on));
handle('browser:interact', async (key, action, payload) => browser.interact(key || currentProject || 'default', action, payload));
handle('browser:stream', async (key, cmd, opts) => browser.streamControl(key || currentProject || 'default', cmd, opts));

// Resolves a concrete runnable model for utility calls (Inline AI / commit messages), supporting 'auto', OAI & local models.
async function resolveUtilityModel(preferred) {
  const s = store.getSettings();
  const chosen = String(preferred || s.defaultModel || '').trim();
  if (chosen && chosen !== 'auto' && !chosen.startsWith('__')) {
    const prov = providers.providerOf(chosen);
    if ((prov === 'anthropic' && s.hasAnthropic) || (prov === 'gemini' && s.hasGemini) || prov === 'oai' || prov === 'ollama') return chosen;
  }
  if (s.hasAnthropic || s.hasGemini) return providers.resolveConcreteModel(chosen || s.defaultModel, s);
  const other = (await getOaiModels(s)).filter((m) => m.id && !m.id.startsWith('__'));
  if (other.length) return other[0].id;
  const local = (await getOllamaModels()).filter((m) => m.id && !m.id.startsWith('__'));
  if (local.length) return local[0].id;
  return providers.resolveConcreteModel(chosen || s.defaultModel, s);
}

// Monaco Inline AI Edit (Ctrl+K)
handle('editor:inlineAi', async ({ rel, code, selection, instruction, model }) => {
  const useModel = await resolveUtilityModel(model);
  const prompt = [
    `File: ${rel || 'untitled'}`,
    selection ? `Selected code to replace:\n\`\`\`\n${selection}\n\`\`\`` : `Full file:\n\`\`\`\n${code}\n\`\`\``,
    `Instruction: ${instruction}`,
    'Return ONLY the replacement code (no markdown fences, no commentary).',
  ].join('\n\n');
  try {
    const raw = await providers.complete({
      model: useModel,
      system: 'You are an expert code editor. Output ONLY the exact replacement code with matching indentation. Never wrap in markdown code fences or add explanations.',
      prompt,
      deps,
    });
    return String(raw || '').replace(/^```[\w-]*\r?\n?/, '').replace(/\r?\n?```$/, '');
  } catch (e) {
    throw new Error(providers.friendlyError(e, useModel).message);
  }
});
handle('editor:complete', async ({ rel = '', prefix = '', suffix = '', model = '' } = {}) => {
  let useModel;
  try { useModel = await resolveUtilityModel(model); } catch { return ''; }
  if (!useModel) return '';
  try {
    const raw = await providers.complete({
      model: useModel,
      system: 'You are an inline code completion engine (FIM). Output ONLY the exact code continuation at <CURSOR>. No markdown fences, no commentary, max 4 lines.',
      prompt: `File: ${rel || 'untitled'}\n\n${String(prefix || '').slice(-1500)}<CURSOR>${String(suffix || '').slice(0, 500)}`,
      deps,
    });
    return String(raw || '').replace(/^```[\w-]*\r?\n?/, '').replace(/\r?\n?```$/, '');
  } catch {
    return '';
  }
});

// Interactive Terminal Tabs (persistent host shells per project via node-pty + pipe fallback)
const { PtyTerminalManager } = require('./pty-terminal');
const termSessions = new Map();
let termSeq = 0;
let activeTermId = 't1';
function getOrCreateTerm(id = activeTermId) {
  const key = String(id || 't1');
  if (termSessions.has(key)) return termSessions.get(key);
  const idx = ++termSeq;
  const entry = {
    id: key,
    epoch: -1,
    title: `Shell ${idx}`,
    mgr: new PtyTerminalManager({
      onData: (text) => {
        if (text && win && !win.isDestroyed()) win.webContents.send('term:data', { id: key, text });
        const terminalProject = entry.mgr.cwd;
        if (text && terminalProject && isBitInstalledIn(terminalProject)) {
          try {
            const { ERROR_LINE_RE } = require('../bit/watcher');
            for (const line of String(text).split(/\r?\n/)) {
              const clean = line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trim();
              if (clean && ERROR_LINE_RE.test(clean)) feedBitRuntimeError(terminalProject, clean, 'terminal');
            }
          } catch { /* ignore */ }
        }
      },
    }),
  };
  termSessions.set(key, entry);
  return entry;
}
function stopAllTerminals() {
  for (const entry of termSessions.values()) {
    try { entry.mgr.stop(); } catch { /* ignore */ }
  }
}
getOrCreateTerm('t1');

const MAX_TERMINALS = 16;
async function startTerminal(entry, dir, opts) {
  if (entry.mgr.status().running && entry.mgr.cwd === dir && entry.epoch === terminalEpoch) return entry.mgr.status();
  entry.epoch = terminalEpoch;
  return entry.mgr.start({ cwd: dir, cols: opts?.cols, rows: opts?.rows });
}

handle('term:create', async (root, opts = {}) => {
  if (termSessions.size >= MAX_TERMINALS) throw new Error(`Maximum of ${MAX_TERMINALS} open terminals reached.`);
  const id = `t${++termSeq}`;
  const entry = getOrCreateTerm(id);
  activeTermId = id;
  if (opts?.start !== false && (root || currentProject)) {
    const dir = projectRoot(root || currentProject);
    const res = await startTerminal(entry, dir, opts);
    return { id, title: entry.title, ...res };
  }
  return { id, title: entry.title, ...entry.mgr.status() };
});
handle('term:close', (id) => {
  const key = String(id || activeTermId);
  const entry = termSessions.get(key);
  if (entry) {
    try { entry.mgr.stop(); } catch { /* ignore */ }
    if (termSessions.size > 1) termSessions.delete(key);
  }
  if (!termSessions.has(activeTermId)) activeTermId = termSessions.keys().next().value;
  return [...termSessions.values()].map((e) => ({ id: e.id, title: e.title, ...e.mgr.status() }));
});
handle('term:start', async (root, opts = {}) => {
  const id = opts?.id || activeTermId;
  const entry = termSessions.get(id);
  if (!entry) throw new Error('Unknown terminal.');
  activeTermId = id;
  const dir = projectRoot(root || currentProject);
  const res = await startTerminal(entry, dir, opts);
  try { require('./logger').info('terminal', `Started terminal ${id} (${res.backend})`, { cwd: dir, backend: res.backend, label: res.label }); } catch { /* ignore */ }
  return { id, title: entry.title, ...res };
});
function authorisedTerminal(id) {
  const terminal = termSessions.get(id || activeTermId);
  return terminal?.epoch === terminalEpoch ? terminal.mgr : null;
}
handle('term:input', async (line, id) => {
  const key = id || activeTermId;
  const terminal = authorisedTerminal(key);
  if (!terminal?.status().running || typeof line !== 'string' || !line.trim() || line.length > 1800
    || /[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/u.test(line)) return false;
  return terminal.inputLine(line);
});
handle('term:write', () => false);
handle('term:resize', (cols, rows, id) => termSessions.get(id || activeTermId)?.mgr.resize(cols, rows));
handle('term:interrupt', (id) => termSessions.get(id || activeTermId)?.mgr.interrupt());
handle('term:stop', (id) => termSessions.get(id || activeTermId)?.mgr.stop());

// ---------- git ----------
// Like the file calls, git only works on the open project (the renderer's root is never trusted).
require('./ipc-git').registerGitIpc({ handle, projectRoot, resolveInRoot, git, providers, resolveUtilityModel, deps, shell });

app.whenReady().then(async () => {
  app.setAppUserModelId('dev.drops.agent');
  // Saved API keys are decrypted once, with the OS key store's asynchronous calls, before anything reads them.
  // The window never waits more than 3 s for that: a key store waiting on a permission prompt (the macOS
  // keychain) must not leave the user with no window; keys open as soon as it answers.
  await Promise.race([
    store.init().catch((e) => console.error('Could not open the saved keys:', e)),
    new Promise((r) => setTimeout(r, 3000)),
  ]);
  await portableAcl;
  createWindow();
  store.keepSpares();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); else showWindow(); });
  if (startHidden && keepInBackground()) ensureTray();
});
app.on('window-all-closed', () => { app.quit(); });
app.whenReady().then(() => syncMcp().catch(require('./logger').quiet('mcp', 'sync MCP servers at start')));
app.whenReady().then(() => setTimeout(() => { scheduler.start(); stayAwake.start(); if (store.getSettings().phonePage === true) phonePage.start().catch((e) => require('./logger').warn('phone', e.message)); }, 5000));
// Checkpoint contents no session refers to any more (deleted sessions, rewound turns).
app.whenReady().then(() => setTimeout(() => { try { store.gcBlobs(); } catch (e) { console.error('Checkpoint cleanup failed:', e); } }, 60_000).unref?.());
// Night-Shift Dream Mode: when a project is open and no agent is busy, consolidate lessons/contracts every 6h.
app.whenReady().then(() => {
  dreamTimer = setInterval(() => {
    try {
      if (!currentProject || quitting) return;
      if ([...agents.values()].some((a) => a.busy)) return;
      require('./dream').runConfiguredCycle(currentProject, { dueOnly: true }).catch(require('./logger').quiet('dream', 'scheduled dream cycle'));
    } catch { /* best-effort */ }
  }, 30 * 60_000);
  dreamTimer.unref?.();
});

// ---------- crash reports & structured diagnostics ----------
const logger = require('./logger');
handle('crash:last', () => {
  // Reports since the user last looked, for the notice at start (the unclean-exit one first).
  const seen = store.getSettings().crashSeenAt || 0;
  const recent = crash.list(seen);
  if (!recent.length) return null;
  const main = recent.find((r) => r.kind === 'unclean-exit') || recent[0];
  return { count: recent.length, kind: main.kind, message: main.message, at: main.at, previous: !!previousCrash };
});
handle('crash:seen', () => { store.setSettings({ crashSeenAt: Date.now() }, {}, { internal: true }); return true; });
handle('crash:openFolder', () => shell.openPath(crash.dir()));
handle('crash:renderer', (info) => { crash.record('window-error', { message: String(info?.message || '').slice(0, 2000), stack: String(info?.stack || '').slice(0, 8000) }); return true; });
handle('diagnostics:openLogs', async () => {
  const dir = logger.dir() || path.join(app.getPath('userData'), 'logs');
  await fs.promises.mkdir(dir, { recursive: true });
  return shell.openPath(dir);
});
handle('diagnostics:export', async () => {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const r = await dialog.showSaveDialog(win, {
    title: 'Export sanitized diagnostics bundle',
    defaultPath: `drops-diagnostics-${stamp}.json`,
    filters: [{ name: 'DROPs Diagnostics Bundle', extensions: ['json'] }],
  });
  if (r.canceled || !r.filePath) return null;
  await logger.flush();
  logger.exportDiagnostics({
    destPath: r.filePath,
    settings: store.getSettings(),
    sessions: store.listSessions(),
    tasks: tasks().listTasks(),
    crashes: crash.list(0),
    mcpStatus: mcp.status(),
  });
  logger.info('diagnostics', 'Exported sanitized diagnostics bundle', { file: path.basename(r.filePath) });
  return { ok: true, path: r.filePath };
});

// ---------- update check (reads GitHub releases; installing stays the user's choice) ----------
const update = require('./update');
let lastUpdate = null;
async function checkUpdate(manual = false) {
  try {
    const r = await update.check(app.getVersion());
    lastUpdate = r;
    const st = store.getSettings();
    if (r.available && (manual || st.updateDismissed !== r.version) && win && !win.isDestroyed()) win.webContents.send('update:available', r);
    return r;
  } catch (e) { return { available: false, error: e.message }; }
}
app.whenReady().then(() => {
  const auto = () => { if (store.getSettings().updateCheck !== false) checkUpdate(false); };
  setTimeout(auto, 20_000);
  setInterval(auto, 24 * 3600_000).unref?.();
  if (process.platform === 'win32' && app.isPackaged) update.pruneInstallerDownloads(installerDownloadsDir());
});
handle('update:check', () => checkUpdate(true));
handle('update:open', (url) => { const u = String(url || lastUpdate?.url || ''); if (/^https:\/\/github\.com\/Clipping771\/DROPs\//.test(u)) shell.openExternal(u); return true; });
// Install: the Windows installer from the release is downloaded, checked (size, SHA-256 when GitHub
// lists it) and started; DROPs then closes so the installer can replace it. Only when the user clicks.
let installing = false;
function installerDownloadsDir() { return path.join(app.getPath('userData'), 'update-downloads'); }
handle('update:install', async () => {
  const inst = lastUpdate?.installer;
  const manual = { error: null, url: lastUpdate?.url };
  if (process.platform !== 'win32' || !app.isPackaged || process.env.PORTABLE_EXECUTABLE_DIR) return { ...manual, error: 'This copy of DROPs is updated by downloading the new version from the releases page.' };
  if (!inst) return { ...manual, error: 'This release has no Windows installer to download.' };
  if (!lastUpdate?.version || update.compare(lastUpdate.version, app.getVersion()) <= 0) return { ...manual, error: 'Refusing to install an update that is not newer than the current version.' };
  if (installing) return { error: 'The update is already downloading.' };
  installing = true;
  let dir;
  let started = false;
  try {
    const root = installerDownloadsDir();
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    if (!fs.lstatSync(root).isDirectory()) throw new Error('The update download folder is unavailable.');
    dir = fs.mkdtempSync(path.join(root, 'installer-'));
    store.restrictFilePermissions(dir, { isDir: true, force: true });
    const safeName = path.basename(String(inst.name || 'DROPs-Setup.exe')).replace(/[^\w .()-]/g, '_').replace(/^\.+/, '_');
    const dest = path.join(dir, safeName);
    const r = await update.downloadInstaller(inst, dest, { requireSignature: true, onProgress: /** @type {any} */ ((p) => { if (win && !win.isDestroyed()) win.webContents.send('update:progress', p); }) });
    const instChild = require('child_process').spawn(r.path, [], { detached: true, stdio: 'ignore', windowsHide: false, env: require('./shell').scrubEnv() });
    instChild.once('close', () => fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {}));
    await update.waitForInstaller(instChild);
    started = true;
    instChild.unref();
    quitting = true;
    setImmediate(() => app.quit());
    return { ok: true, verified: r.verified };
  } catch (e) { return { ...manual, error: e.message }; } finally {
    if (!started) {
      if (dir) await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
      installing = false;
    }
  }
});
handle('update:dismiss', (version) => { store.setSettings({ updateDismissed: String(version || '') }, {}, { internal: true }); return true; });
handle('schedule:list', () => scheduleList());
handle('schedule:save', async (input) => {
  try {
    const { allowBroadDir: _abd, ...safeInput } = (input && typeof input === 'object' ? input : {});
    return saveSchedule(safeInput);
  } catch (e) { return { error: e.message }; }
});
handle('schedule:delete', (id) => deleteSchedule(id));
handle('schedule:runNow', async (id) => {
  const list = store.getSettings().schedules || [];
  const s = list.find((x) => x.id === id);
  if (!s) return { error: 'No such scheduled task.' };
  try {
    await runSchedule(s);
    const fresh = store.getSettings().schedules || [];
    const target = fresh.find((x) => x.id === id);
    if (target) {
      target.lastRun = Date.now();
      writeSchedules(fresh);
    }
    return { ok: true };
  } catch (e) { return { error: e.message }; }
});
