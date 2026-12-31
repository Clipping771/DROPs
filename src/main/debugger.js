// Real debugger (D3): breakpoints, stepping, and local variable inspection for Node.js (V8 Inspector CDP) and Python (pdb).
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const tools = require('./tools');

function realPathOrSelf(p) {
  try { return fs.realpathSync(p); } catch { return p; }
}

const sessions = new Map();
let nextSessionId = 1;

function makeCdpClient(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let seq = 1;
    const pending = new Map();
    const listeners = new Map();
    const on = (event, fn) => {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(fn);
    };
    const send = (method, params = {}) => new Promise((res, rej) => {
      const id = seq++;
      pending.set(id, { res, rej });
      ws.send(JSON.stringify({ id, method, params }));
    });
    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(String(ev.data)); } catch { return; }
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message || 'CDP error'));
        else res(msg.result || {});
      } else if (msg.method && listeners.has(msg.method)) {
        for (const fn of listeners.get(msg.method)) fn(msg.params || {});
      }
    });
    ws.addEventListener('open', () => resolve({ ws, send, on, close: () => { try { ws.close(); } catch { /* ignore */ } } }));
    ws.addEventListener('error', (e) => reject(new Error(/** @type {any} */ (e)?.message || 'WebSocket inspector error')));
  });
}

async function readNodeLocals(cdp, frame) {
  const locals = {};
  if (!frame) return locals;
  const scope = (frame.scopeChain || []).find((s) => s.type === 'local' || s.type === 'block') || frame.scopeChain?.[0];
  if (!scope?.object?.objectId) return locals;
  const props = await cdp.send('Runtime.getProperties', { objectId: scope.object.objectId, ownProperties: true });
  for (const p of props.result || []) {
    if (!p?.name || p.name === 'this') continue;
    const v = p.value;
    locals[p.name] = v?.value !== undefined ? v.value : (v?.description || v?.type || 'undefined');
  }
  return locals;
}

async function startNodeDebug({ projectDir = '', file = '', args = [] }) {
  const realDir = realPathOrSelf(projectDir);
  const abs = realPathOrSelf(tools.resolveInRoot(realDir, file));
  const id = `dbg-${nextSessionId++}`;
  const child = spawn(process.execPath, ['--inspect-brk=0', abs, ...args], {
    cwd: realDir,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  const wsUrl = await new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for Node inspector: ${stderr}`)), 10000);
    const onData = (chunk) => {
      stderr += String(chunk);
      const m = stderr.match(/ws:\/\/127\.0\.0\.1:\d+\/[^\s]+/);
      if (m) {
        clearTimeout(timer);
        child.stderr.off('data', onData);
        resolve(m[0]);
      }
    };
    child.stderr.on('data', onData);
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Node exited (${code}) before inspector attached: ${stderr}`));
    });
  });

  const cdp = await makeCdpClient(wsUrl);
  let lastPaused = null;
  let waitPausedResolve = null;
  const scripts = new Map();
  cdp.on('Debugger.scriptParsed', (params) => {
    if (params?.url && params?.scriptId) scripts.set(params.url.toLowerCase(), params.scriptId);
  });
  cdp.on('Debugger.paused', (params) => {
    lastPaused = params;
    if (waitPausedResolve) {
      const r = waitPausedResolve;
      waitPausedResolve = null;
      r(params);
    }
  });
  await cdp.send('Debugger.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Runtime.runIfWaitingForDebugger');
  if (!lastPaused) {
    await new Promise((resolve) => {
      waitPausedResolve = resolve;
      setTimeout(resolve, 2000);
    });
  }

  const sess = {
    id,
    runtime: 'node',
    projectDir: realDir,
    file: abs,
    child,
    cdp,
    scripts,
    breakpoints: new Map(),
    get paused() { return lastPaused; },
    async waitPaused(timeoutMs = 5000) {
      if (lastPaused) return lastPaused;
      return new Promise((resolve) => {
        const t = setTimeout(() => { waitPausedResolve = null; resolve(null); }, timeoutMs);
        waitPausedResolve = (p) => { clearTimeout(t); resolve(p); };
      });
    },
    clearPaused() { lastPaused = null; },
  };
  sessions.set(id, sess);
  child.once('exit', () => { cdp.close(); sessions.delete(id); });
  return { id, runtime: 'node', file: abs, status: lastPaused ? 'paused' : 'running' };
}

async function startPythonDebug({ projectDir = '', file = '', args = [], pythonBin = 'python' }) {
  const realDir = realPathOrSelf(projectDir);
  const abs = realPathOrSelf(tools.resolveInRoot(realDir, file));
  const id = `dbg-${nextSessionId++}`;
  const child = spawn(pythonBin, ['-u', '-m', 'pdb', abs, ...args], {
    cwd: realDir,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let outBuf = '';
  let promptWaiter = null;
  const onOut = (chunk) => {
    outBuf += String(chunk);
    if (promptWaiter && /\(Pdb\)\s*$/.test(outBuf)) {
      const r = promptWaiter;
      promptWaiter = null;
      const text = outBuf;
      outBuf = '';
      r(text);
    }
  };
  child.stdout.on('data', onOut);
  child.stderr.on('data', onOut);

  const sendPdb = (cmd, timeoutMs = 5000) => new Promise((resolve, reject) => {
    const t = setTimeout(() => { promptWaiter = null; resolve(outBuf); }, timeoutMs);
    promptWaiter = (txt) => { clearTimeout(t); resolve(txt); };
    child.stdin.write(`${cmd}\n`, (err) => { if (err) { clearTimeout(t); reject(err); } });
  });

  await new Promise((resolve, reject) => {
    // Going on without the first prompt would give every later question the answer of the one before.
    const t = setTimeout(() => { promptWaiter = null; child.kill(); reject(new Error('The Python debugger did not start within 30 seconds.')); }, 30_000);
    if (/\(Pdb\)\s*$/.test(outBuf)) { clearTimeout(t); resolve(outBuf); return; }
    promptWaiter = (txt) => { clearTimeout(t); resolve(txt); };
    child.once('error', (err) => { clearTimeout(t); reject(err); });
    child.once('exit', () => { clearTimeout(t); reject(new Error(`The Python debugger ended before it started: ${outBuf.trim().slice(-300)}`)); });
  });
  outBuf = '';

  const sess = { id, runtime: 'python', projectDir: realDir, file: abs, child, sendPdb, breakpoints: new Map() };
  sessions.set(id, sess);
  child.once('exit', () => sessions.delete(id));
  return { id, runtime: 'python', file: abs, status: 'paused' };
}

/** Starts a Node or Python debugging session. */
async function startDebugSession({ projectDir = '', runtime = 'node', file = '', args = [], pythonBin = 'python' } = {}) {
  if (runtime === 'python') return startPythonDebug({ projectDir, file, args, pythonBin });
  return startNodeDebug({ projectDir, file, args });
}

/** Sets a line breakpoint (1-based line number) in the active debug session. */
async function setBreakpoint(sessionId, { file, line }) {
  const sess = sessions.get(sessionId);
  if (!sess) throw new Error(`Unknown debug session: ${sessionId}`);
  const abs = realPathOrSelf(tools.resolveInRoot(sess.projectDir, file || sess.file));
  const ln = Math.max(1, Number(line) || 1);
  if (sess.runtime === 'node') {
    const url = pathToFileURL(abs).href;
    const scriptId = sess.scripts?.get(url.toLowerCase());
    const res = scriptId
      ? await sess.cdp.send('Debugger.setBreakpoint', { location: { scriptId, lineNumber: ln - 1 } })
      : await sess.cdp.send('Debugger.setBreakpointByUrl', { lineNumber: ln - 1, urlRegex: `${abs.replace(/\\/g, '/').replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/^[A-Za-z]:/, '[A-Za-z]:')}$` });
    sess.breakpoints.set(`${abs}:${ln}`, res.breakpointId);
    return { ok: true, breakpointId: res.breakpointId, file: abs, line: ln };
  }
  const relFile = path.relative(sess.projectDir, abs).replace(/\\/g, '/');
  const out = await sess.sendPdb(`b ${relFile}:${ln}`);
  return { ok: !/Error|Invalid/i.test(out), output: out.trim(), file: abs, line: ln };
}

/** Controls execution ('continue' | 'stepOver' | 'stepInto' | 'stepOut') and returns paused location + locals. */
async function stepDebug(sessionId, action = 'continue') {
  const sess = sessions.get(sessionId);
  if (!sess) throw new Error(`Unknown debug session: ${sessionId}`);
  if (sess.runtime === 'node') {
    sess.clearPaused();
    const method = action === 'stepOver' ? 'Debugger.stepOver'
      : action === 'stepInto' ? 'Debugger.stepInto'
        : action === 'stepOut' ? 'Debugger.stepOut'
          : 'Debugger.resume';
    await sess.cdp.send(method);
    const paused = await sess.waitPaused(5000);
    if (!paused) return { status: 'exited', frame: null, locals: {} };
    const top = paused.callFrames?.[0];
    const locals = await readNodeLocals(sess.cdp, top);
    return {
      status: 'paused',
      frame: top ? { functionName: top.functionName || '(anonymous)', line: (top.location?.lineNumber ?? 0) + 1 } : null,
      locals,
    };
  }
  const cmd = action === 'stepOver' ? 'n' : action === 'stepInto' ? 's' : action === 'stepOut' ? 'r' : 'c';
  const out = await sess.sendPdb(cmd);
  if (/The program finished/i.test(out)) return { status: 'exited', output: out.trim(), locals: {} };
  const localsOut = await sess.sendPdb('import json as _j; print("__LOCALS__" + _j.dumps({k: repr(v) for k, v in locals().items() if not k.startswith("__")}))');
  const m = localsOut.match(/__LOCALS__(\{.*\})/);
  let locals = {};
  if (m) { try { locals = JSON.parse(m[1]); } catch { locals = {}; } }
  return { status: 'paused', output: out.trim(), locals };
}

function stopDebugSession(sessionId) {
  const sess = sessions.get(sessionId);
  if (!sess) return { stopped: false };
  try { sess.cdp?.close(); } catch { /* ignore */ }
  try { sess.child?.kill(); } catch { /* ignore */ }
  sessions.delete(sessionId);
  return { stopped: true, id: sessionId };
}

function listDebugSessions() {
  return [...sessions.values()].map((s) => ({ id: s.id, runtime: s.runtime, file: path.relative(s.projectDir, s.file) }));
}

module.exports = { startDebugSession, setBreakpoint, stepDebug, stopDebugSession, listDebugSessions };
