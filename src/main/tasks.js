// Independent persistent task management and background execution architecture.
// Every coding task has an independent lifecycle, independent AbortController,
// persistent state, and event stream. Sending new chat messages queues by default,
// steers on explicit request, or runs in an independent side chat.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const brand = require('./brand');
const { isStandaloneQuestion } = require('../shared/mid-run-intent');

const TASKS_DIR = () => path.join(brand.appDataDir(), 'tasks');
const MAX_TASK_CACHE = 500;
const MAX_EVENT_LOG_TASKS = 100;
const fileStamp = (f) => { try { const st = fs.statSync(f); return `${st.mtimeMs}:${st.size}`; } catch { return null; } };

const STATUS = {
  PENDING: 'pending',
  QUEUED: 'queued',
  RUNNING: 'running',
  WAITING_FOR_APPROVAL: 'waiting_for_approval',
  PAUSED: 'paused',
  STEERED: 'steered',
  COMPLETED: 'completed',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
};

function summaryOf(task) {
  return {
    task_id: task.task_id,
    session_id: task.session_id,
    conversation_id: task.conversation_id,
    workspace_id: task.workspace_id,
    agent_id: task.agent_id,
    parent_task_id: task.parent_task_id,
    title: task.title,
    status: task.status,
    created_at: task.created_at,
    queue_order: task.queue_order,
    started_at: task.started_at,
    completed_at: task.completed_at,
    error_info: task.error_info,
    progress: task.progress,
    idempotency_key: task.idempotency_key,
  };
}

class TaskManager {
  constructor(deps = {}) {
    this.deps = deps; // { getAgent, sendEvent, store }
    this.activeTasks = new Map(); // taskId -> { task, abort, promise, processIds: Set }
    this.queues = new Map(); // sessionId -> [taskId]
    this.pendingSplits = new Map(); // sessionId -> split publication and foreground start
    this.subscribers = new Map(); // taskId -> Set(fn)
    this.eventLogs = new Map(); // taskId -> [{ seq, timestamp, type, payload }]
    this.seqCounters = new Map(); // taskId -> int
    this._dir = null;
    this._indexFile = null;
    this._loaded = false;
    this._indexById = new Map(); // taskId -> summary (authoritative in-memory index, uncapped)
    this._idempotencyByKey = new Map(); // idempotency_key -> taskId
    this._taskCache = new Map(); // taskId -> full task object (bounded LRU)
    this._indexDirty = false;
    this._indexTimer = null;
    this._flushGen = 0;
    this.ensureDirs();
    this.recoverStaleTasks();
    this.pruneOrphans();
  }

  _resetIndexForDir(nextDir) {
    if (this._dir === nextDir && this._loaded) return;
    if (this._indexTimer) { clearTimeout(this._indexTimer); this._indexTimer = null; }
    this._dir = nextDir;
    this._indexFile = path.join(nextDir, 'index.json');
    this._indexById.clear();
    this._idempotencyByKey.clear();
    this._taskCache.clear();
    this._indexDirty = false;
    this._loaded = false;
  }

  _ensureLoaded() {
    const dir = TASKS_DIR();
    this._resetIndexForDir(dir);
    if (this._loaded) return;
    this._loaded = true;
    try {
      fs.mkdirSync(dir, { recursive: true });
      const idxFile = this._indexFile;
      if (!fs.existsSync(idxFile) && !fs.existsSync(`${idxFile}.bak`)) {
        require('./store').writeJson(idxFile, { tasks: [] });
      }
      let idxMtime = 0;
      try { idxMtime = fs.statSync(idxFile).mtimeMs; } catch { /* ignore */ }
      const raw = fs.existsSync(idxFile) || fs.existsSync(`${idxFile}.bak`)
        ? require('./store').readJsonWithBackup(idxFile, { tasks: [] })
        : { tasks: [] };
      for (const entry of Array.isArray(raw?.tasks) ? raw.tasks : []) {
        if (!entry || typeof entry.task_id !== 'string') continue;
        this._indexById.set(entry.task_id, entry);
        if (entry.idempotency_key) this._idempotencyByKey.set(entry.idempotency_key, entry.task_id);
      }
      // Reconcile any valid task_<id>.json missing from index.json or newer on disk than index.json.
      let reconciled = false;
      for (const f of fs.readdirSync(dir)) {
        if (!/^task_[\w-]+\.json$/.test(f)) continue;
        const id = f.slice(0, -5);
        const fullPath = path.join(dir, f);
        let st;
        try { st = fs.statSync(fullPath); } catch { continue; }
        if (this._indexById.has(id) && st.mtimeMs <= idxMtime) continue;
        try {
          const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
          if (!parsed || typeof parsed.task_id !== 'string' || typeof parsed.status !== 'string' || parsed.task_id !== id) continue;
          const sum = summaryOf(parsed);
          this._indexById.set(id, sum);
          if (sum.idempotency_key) this._idempotencyByKey.set(sum.idempotency_key, id);
          reconciled = true;
        } catch { /* ignore unreadable/corrupt orphan */ }
      }
      if (reconciled) {
        this._indexDirty = true;
        this.flush();
      }
    } catch (e) {
      console.error('TaskManager: failed to load index:', e.message);
    }
  }

  _sortedSummaries() {
    return [...this._indexById.values()].sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
  }

  _cacheTask(task, stamp = null, size = 0) {
    if (!task?.task_id) return;
    this._taskCache.delete(task.task_id);
    this._taskCache.set(task.task_id, { task, stamp, size });
    while (this._taskCache.size > MAX_TASK_CACHE) {
      const oldest = this._taskCache.keys().next().value;
      if (oldest === undefined) break;
      this._taskCache.delete(oldest);
    }
  }

  _scheduleIndexFlush() {
    if (this._indexTimer) return;
    const gen = this._flushGen;
    const targetFile = this._indexFile;
    this._indexTimer = setTimeout(() => {
      this._indexTimer = null;
      if (!this._indexDirty || gen !== this._flushGen || this._indexFile !== targetFile) return;
      const payload = JSON.stringify({ tasks: this._sortedSummaries() });
      const tmp = `${targetFile}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      this._indexDirty = false;
      fs.promises.mkdir(path.dirname(targetFile), { recursive: true })
        .then(() => fs.promises.writeFile(tmp, payload, 'utf8'))
        .then(() => {
          if (gen !== this._flushGen || this._indexFile !== targetFile) {
            return fs.promises.rm(tmp, { force: true }).catch(() => { });
          }
          return fs.promises.rename(tmp, targetFile);
        })
        .catch(() => {
          this._indexDirty = true;
          fs.promises.rm(tmp, { force: true }).catch(() => { });
        });
    }, 50);
    this._indexTimer.unref?.();
  }

  flush() {
    if (this._indexTimer) { clearTimeout(this._indexTimer); this._indexTimer = null; }
    this._flushGen++;
    if (!this._loaded || !this._indexFile) return;
    if (!this._indexDirty && fs.existsSync(this._indexFile)) return;
    try {
      require('./store').writeJson(this._indexFile, { tasks: this._sortedSummaries() }, { backup: true });
      this._indexDirty = false;
    } catch (e) {
      console.error('TaskManager: flush failed:', e.message);
    }
  }

  /** Removes orphaned task files (files not in the index and older than maxAgeMs). */
  pruneOrphans(maxAgeMs = 24 * 3600_000) {
    try {
      this._ensureLoaded();
      const listed = new Set([...this._indexById.keys()].map((id) => `${id}.json`));
      const cutoff = Date.now() - maxAgeMs;
      let removed = 0;
      for (const f of fs.readdirSync(this._dir)) {
        if (!/^task_[\w-]+\.json$/.test(f) || listed.has(f)) continue;
        const full = path.join(this._dir, f);
        try { if (fs.statSync(full).mtimeMs < cutoff) { fs.rmSync(full); removed++; } } catch { /* in use */ }
      }
      return removed;
    } catch { return 0; }
  }

  ensureDirs() {
    try {
      this._ensureLoaded();
    } catch (e) {
      console.error('TaskManager: failed to ensure dirs:', e.message);
    }
  }

  // Crash / restart recovery. A task that was running when the app stopped is marked failed (never
  // falsely claimed running). A message still waiting in the queue is kept: it goes back into its
  // session's queue, in order, and waits for the user to run or cancel it (nothing starts by itself).
  recoverStaleTasks() {
    try {
      this._ensureLoaded();
      const entries = this._sortedSummaries();
      let changed = false;
      const waiting = entries.filter((e) => e.status === STATUS.QUEUED).sort((a, b) => (a.queue_order ?? a.created_at) - (b.queue_order ?? b.created_at));
      for (const entry of waiting) {
        if (!this.queues.has(entry.session_id)) this.queues.set(entry.session_id, []);
        const q = this.queues.get(entry.session_id);
        if (!q.includes(entry.task_id)) q.push(entry.task_id);
        if (!entry.restored) {
          entry.restored = true;
          changed = true;
        }
        const f = path.join(this._dir, `${entry.task_id}.json`);
        try {
          const full = JSON.parse(fs.readFileSync(f, 'utf8'));
          if (!full.restored) {
            full.restored = true;
            require('./store').writeJson(f, full);
            this._cacheTask(full, fileStamp(f));
          }
        } catch (e) { require('./logger').quiet('tasks', 'restore a task file')(e); }
      }
      for (const entry of entries) {
        if (entry.status === STATUS.RUNNING) {
          entry.status = STATUS.FAILED;
          entry.error_info = 'Worker process terminated unexpectedly (app restart or crash)';
          entry.completed_at = Date.now();
          changed = true;
          // Also update individual task file if it exists
          const f = path.join(this._dir, `${entry.task_id}.json`);
          if (fs.existsSync(f)) {
            try {
              const full = JSON.parse(fs.readFileSync(f, 'utf8'));
              full.status = STATUS.FAILED;
              full.error_info = entry.error_info;
              full.completed_at = entry.completed_at;
              require('./store').writeJson(f, full);
              this._cacheTask(full, fileStamp(f));
            } catch (e) { require('./logger').quiet('tasks', 'reconcile a task file')(e); }
          }
        }
      }
      if (changed) {
        this._indexDirty = true;
        this.flush();
      }
    } catch (e) {
      console.error('TaskManager: stale recovery error:', e.message);
    }
  }

  readIndex() {
    this._ensureLoaded();
    return { tasks: this._sortedSummaries() };
  }

  writeIndex(index) {
    try {
      this._ensureLoaded();
      this._indexById.clear();
      this._idempotencyByKey.clear();
      for (const entry of Array.isArray(index?.tasks) ? index.tasks : []) {
        if (!entry || typeof entry.task_id !== 'string') continue;
        this._indexById.set(entry.task_id, entry);
        if (entry.idempotency_key) this._idempotencyByKey.set(entry.idempotency_key, entry.task_id);
      }
      this._indexDirty = true;
      this.flush();
    } catch (e) {
      console.error('TaskManager: writeIndex failed:', e.message);
    }
  }

  saveTask(task, { isNew = false } = {}) {
    try {
      this._ensureLoaded();
      const f = path.join(this._dir, `${task.task_id}.json`);
      if (isNew || (!this._taskCache.has(task.task_id) && !fs.existsSync(f))) {
        const raw = JSON.stringify(task);
        // On Windows the secured parent grants the same access to newly created
        // files. A separate icacls process for every atomic write is unnecessary.
        // Publish new tasks before returning, but let Windows flush them from its file cache.
        const flushToDisk = !(isNew && process.platform === 'win32');
        require('./store').writeJson(f, task, { privateFile: true, inheritPrivateAcl: true, flushToDisk });
        if (isNew) {
          this._cacheTask(task, null, Buffer.byteLength(raw, 'utf8'));
        } else {
          this._cacheTask(task, fileStamp(f), Buffer.byteLength(raw, 'utf8'));
        }
      } else {
        require('./store').writeJson(f, task);
        this._cacheTask(task, fileStamp(f));
      }
      const summary = summaryOf(task);
      this._indexById.set(task.task_id, summary);
      if (task.idempotency_key) this._idempotencyByKey.set(task.idempotency_key, task.task_id);
      this._indexDirty = true;
      this._scheduleIndexFlush();
    } catch (e) {
      console.error('TaskManager: saveTask failed:', e.message);
      if (isNew) throw e;
    }
  }

  getTask(taskId) {
    const active = this.activeTasks.get(taskId);
    if (active) return active.task;
    this._ensureLoaded();
    const f = path.join(this._dir, `${taskId}.json`);
    const cached = this._taskCache.get(taskId);
    if (cached) {
      const stamp = fileStamp(f);
      if (stamp && (stamp === cached.stamp || (cached.stamp === null && cached.size > 0 && stamp.endsWith(`:${cached.size}`)))) {
        this._cacheTask(cached.task, stamp, cached.size);
        return cached.task;
      }
      this._taskCache.delete(taskId);
    }
    try {
      if (fs.existsSync(f)) {
        const parsed = JSON.parse(fs.readFileSync(f, 'utf8'));
        this._cacheTask(parsed, fileStamp(f));
        return parsed;
      }
    } catch (e) { require('./logger').quiet('tasks', 'read a task file')(e); }
    return null;
  }

  listTasks(filter = {}) {
    this._ensureLoaded();
    const out = [];
    for (const t of this._sortedSummaries()) {
      if (filter.session_id && t.session_id !== filter.session_id) continue;
      if (filter.status && t.status !== filter.status) continue;
      out.push(t);
    }
    return out;
  }

  // Create an independent task
  reusableTask(key) {
    const id = key && this._idempotencyByKey.get(key);
    const existing = id && this._indexById.get(id);
    if (existing && existing.status !== STATUS.FAILED && existing.status !== STATUS.CANCELLED) {
      return this.getTask(id);
    }
    return null;
  }

  createTask({
    session_id,
    conversation_id,
    workspace_id,
    agent_id = 'primary',
    parent_task_id = null,
    prompt,
    images = [],
    opts = {},
    idempotency_key = null,
  }) {
    if (typeof prompt !== 'string' || !prompt.trim()) {
      throw new Error('Task prompt must be a non-empty string.');
    }
    if (prompt.length > 200_000) {
      throw new Error('Task prompt exceeds maximum length (200,000 chars).');
    }
    this._ensureLoaded();
    // Idempotency check: O(1) lookup, avoid duplicate execution
    const existing = this.reusableTask(idempotency_key);
    if (existing) return existing;

    const taskId = 'task_' + crypto.randomUUID();
    const task = {
      task_id: taskId,
      session_id,
      conversation_id: conversation_id || session_id,
      workspace_id,
      agent_id,
      parent_task_id,
      title: prompt.trim().split('\n')[0].slice(0, 80) || 'Coding task',
      prompt,
      images,
      opts: { ...opts },
      status: STATUS.PENDING,
      progress: { percent: 0, step: 0, maxSteps: /** @type {any} */ (opts).maxSteps || 250, currentAction: 'Pending' },
      created_at: Date.now(),
      started_at: null,
      completed_at: null,
      error_info: null,
      execution_metadata: { toolCalls: 0, durationMs: 0, cost: 0, tokens: {} },
      checkpoint_data: {},
      idempotency_key,
    };

    this.saveTask(task, { isNew: true });
    return task;
  }

  // Submit a task into the system. If session has an active running task,
  // queue it by default, unless action === 'steer' or concurrent === true.
  async submitTask(taskParams, { action = 'queue', concurrent = false, front = false, replyId = undefined, quiet = false, work = false, amend = false } = {}) {
    this._ensureLoaded();
    const priorSplit = this.pendingSplits.get(taskParams.session_id);
    if (priorSplit) await priorSplit.catch(() => {});
    const existing = this.reusableTask(taskParams.idempotency_key);
    if (existing) return { task: existing, queued: existing.status === STATUS.QUEUED };
    const task = this.createTask(taskParams);
    const sid = task.session_id;
    if (!this.queues.has(sid)) this.queues.set(sid, []);
    const queue = this.queues.get(sid);

    const isRunning = this.isSessionRunning(sid);

    if (action === 'steer' && isRunning) {
      // Steer active agent safely at turn boundary
      const agent = this.deps.getAgent?.(sid);
      if (agent && agent.busy) {
        agent.steer(task.prompt, task.images, task.task_id, quiet, work, amend);
        task.status = STATUS.STEERED;
        task.execution_metadata.steered = true;
        this.saveTask(task);
        this.emitTaskEvent(task.task_id, 'steered', { text: task.prompt });
        return { task, queued: false, steered: true };
      }
    }

    if (action === 'inline' && typeof this.deps.answerInline === 'function') {
      return this.startInlineReply(task, false, replyId);
    }

    if (isRunning && action === 'split' && typeof this.deps.detachToBackground === 'function') {
      const split = (async () => {
        const info = await this.deps.detachToBackground(sid);
        this.startTask(task);
        return info;
      })();
      this.pendingSplits.set(sid, split);
      let splitInfo;
      try {
        splitInfo = await split;
      } finally {
        if (this.pendingSplits.get(sid) === split) this.pendingSplits.delete(sid);
      }
      return {
        task,
        queued: false,
        split: true,
        backgroundSessionId: splitInfo.bgId,
        backgroundSession: splitInfo.bgSession,
        foregroundSession: splitInfo.fgSession,
        backgroundTaskId: splitInfo.taskId,
      };
    }

    if (isRunning && !concurrent) {
      // Default: Queue message without interrupting active task
      task.status = STATUS.QUEUED;
      if (quiet) task.execution_metadata.quiet = true;
      // Steering left over from the turn that just ended goes first: the user sent it before anything queued.
      if (front) {
        const first = this.getTask(queue[0]);
        task.queue_order = (first?.queue_order ?? first?.created_at ?? task.created_at) - 1;
        queue.unshift(task.task_id);
      } else queue.push(task.task_id);
      const position = front ? 1 : queue.length;
      this.saveTask(task);
      this.emitTaskEvent(task.task_id, 'queued', { queuePosition: position });
      this.notifySession(sid, 'task-queued', { task_id: task.task_id, position });
      return { task, queued: true, position };
    }

    // Run immediately in background
    this.startTask(task);
    return { task, queued: false };
  }

  isSessionRunning(sessionId) {
    for (const active of this.activeTasks.values()) {
      if (active.task.session_id === sessionId && active.task.status === STATUS.RUNNING) {
        return true;
      }
    }
    const a = this.deps.getAgent?.(sessionId);
    return !!(a && a.busy);
  }

  getActiveTaskForSession(sessionId) {
    for (const active of this.activeTasks.values()) {
      if (active.task.session_id === sessionId && active.task.status === STATUS.RUNNING) {
        return active.task;
      }
    }
    return null;
  }

  async startInlineReply(task, fromQueue = false, replyId = undefined) {
    task.status = STATUS.PENDING;
    task.started_at = Date.now();
    task.execution_metadata.inline = true;
    task.progress.currentAction = 'Answering';
    this.saveTask(task);
    const finish = (error = null) => {
      task.status = error ? STATUS.FAILED : STATUS.COMPLETED;
      task.error_info = error;
      task.completed_at = Date.now();
      task.progress.currentAction = error ? 'Reply failed' : 'Answered';
      if (!error) task.progress.percent = 100;
      this.saveTask(task);
      this.notifySession(task.session_id, 'task-ended', { task_id: task.task_id, status: task.status, error });
    };
    try {
      const reply = await this.deps.answerInline(task.session_id, task.prompt, task.images, task.opts, fromQueue ? task.task_id : null, replyId);
      Promise.resolve(reply.completion).then((result) => finish(result?.error), (error) => finish(String(error?.message || error)));
      return { task, queued: false, inline: true, replyId: reply.replyId };
    } catch (err) {
      finish(String(err?.message || err));
      return { error: task.error_info };
    }
  }

  // Start background task execution with its own isolated AbortController
  async startTask(task) {
    const taskId = task.task_id;
    const sid = task.session_id;
    const abort = new AbortController();

    task.status = STATUS.RUNNING;
    task.started_at = Date.now();
    task.progress.currentAction = 'Executing';
    this.saveTask(task);

    const activeRecord = {
      task,
      abort,
      processIds: new Set(),
      promise: null,
    };
    this.activeTasks.set(taskId, activeRecord);

    this.emitTaskEvent(taskId, 'started', { task_id: taskId });
    this.notifySession(sid, 'task-started', { task_id: taskId, title: task.title });

    const runPromise = (async () => {
      let agent = null;
      try {
        agent = this.deps.getAgent?.(sid);
        if (!agent) {
          throw new Error(`Session ${sid} not found.`);
        }

        // Associate task with agent for process tracking & safety
        agent._currentTaskId = taskId;

        const outcome = await agent.send(task.prompt, task.opts, task.images || [], {
          signal: abort.signal,
          abortController: abort, // so agent.stop() works for a task-run turn too
          taskId,
          onProgress: (p) => {
            task.progress = { ...task.progress, ...p };
            this.emitTaskEvent(taskId, 'progress', p);
          },
        });

        if (outcome?.error && !abort.signal.aborted) throw new Error(outcome.error);
        if (abort.signal.aborted) {
          task.status = STATUS.CANCELLED;
          task.completed_at = Date.now();
          this.emitTaskEvent(taskId, 'cancelled', { task_id: taskId });
        } else {
          task.status = STATUS.COMPLETED;
          task.completed_at = Date.now();
          task.progress.percent = 100;
          task.progress.currentAction = 'Completed';
          this.emitTaskEvent(taskId, 'completed', { task_id: taskId });
        }
      } catch (err) {
        if (abort.signal.aborted || err.message === 'aborted') {
          task.status = STATUS.CANCELLED;
          task.error_info = 'Cancelled by user';
        } else {
          task.status = STATUS.FAILED;
          task.error_info = String(err.message || err);
        }
        task.completed_at = Date.now();
        this.emitTaskEvent(taskId, task.status, { task_id: taskId, error: task.error_info });
      } finally {
        const curSid = task.session_id;
        if (agent && agent._currentTaskId === taskId) agent._currentTaskId = null;
        this.activeTasks.delete(taskId);
        let summary = '';
        try {
          const msgs = agent?.data?.messages || [];
          for (let i = msgs.length - 1; i >= 0; i--) {
            if (msgs[i].role === 'assistant') {
              const c = msgs[i].content;
              const txt = typeof c === 'string' ? c : (Array.isArray(c) ? c.filter((b) => b.type === 'text').map((b) => b.text).join(' ') : '');
              if (txt.trim()) { summary = txt.replace(/\s+/g, ' ').trim().slice(0, 140); break; }
            }
          }
        } catch { /* ignore */ }
        if (summary) {
          task.summary = summary;
          if (task.isBackground && agent?.data) agent.data.backgroundSummary = summary;
        }
        try {
          this.saveTask(task);
          this.notifySession(curSid, 'task-ended', {
            task_id: taskId,
            session_id: curSid,
            status: task.status,
            error: task.error_info,
            isBackground: !!task.isBackground,
            title: task.title,
            summary,
          });
        } catch { /* ensure queue always drains */ }

        // Stop leaves the remaining messages available for Run now or Cancel.
        if (!abort.signal.aborted) this.drainQueue(curSid);
      }
    })();

    activeRecord.promise = runPromise;
    return activeRecord;
  }

  // Drain the next queued task for a session. Messages restored after a restart wait for the user.
  drainQueue(sessionId) {
    const queue = this.queues.get(sessionId);
    if (!queue || !queue.length) { this.queues.delete(sessionId); return; }

    if (this.isSessionRunning(sessionId)) return;

    const nextTask = this.getTask(queue[0]);
    if (nextTask?.restored) return;
    queue.shift();
    if (!queue.length) this.queues.delete(sessionId);
    if (nextTask && nextTask.status === STATUS.QUEUED) {
      this.startTask(nextTask);
    }
  }

  /** Queued messages of one session, in order (for the list above the composer). */
  queuedFor(sessionId) {
    return (this.queues.get(sessionId) || []).map((id) => this.getTask(id)).filter((t) => t && t.status === STATUS.QUEUED)
      .map((t) => ({ task_id: t.task_id, title: t.title, prompt: t.prompt, created_at: t.created_at, restored: !!t.restored,
        ...(t.opts?.scheduleId ? { scheduleId: t.opts.scheduleId } : {}), ...(t.execution_metadata?.quiet ? { quiet: true } : {}) }));
  }

  updateQueued(sessionId, taskId, patch) {
    const queue = this.queues.get(sessionId);
    const index = queue?.indexOf(taskId) ?? -1;
    const task = index >= 0 && this.getTask(taskId);
    if (!task || task.status !== STATUS.QUEUED) return { error: 'That message is no longer waiting.' };
    if (typeof patch?.prompt === 'string' && patch.prompt.trim()) {
      task.prompt = patch.prompt.trim();
      task.title = task.prompt.split('\n')[0].slice(0, 80);
    }
    if (patch?.moveFirst === true && index > 0) {
      const first = this.getTask(queue[0]);
      task.queue_order = (first?.queue_order ?? first?.created_at ?? task.created_at) - 1;
      queue.splice(index, 1);
      queue.unshift(taskId);
    }
    this.saveTask(task);
    this.notifySession(sessionId, 'queue-updated', { task_id: taskId });
    return { ok: true, prompt: task.prompt };
  }

  /** The user runs a queued message now: when the session is idle it starts at once; when it is busy,
   *  it is delivered to the running agent as steering. */
  runQueuedNow(taskId) {
    for (const [sid, q] of this.queues) {
      const idx = q.indexOf(taskId);
      if (idx < 0) continue;
      const task = this.getTask(taskId);
      if (!task) return { error: 'Task not found' };
      q.splice(idx, 1);
      if (!q.length) this.queues.delete(sid);
      delete task.restored;
      const agent = this.deps.getAgent?.(sid);
      if (this.isSessionRunning(sid) && agent?.busy) {
        if (typeof this.deps.answerInline === 'function' && isStandaloneQuestion(task.prompt)) {
          this.notifySession(sid, 'queue-updated', { queue: q, steeredTask: taskId });
          return this.startInlineReply(task, true);
        }
        agent.steer(task.prompt, task.images, task.task_id);
        task.status = STATUS.STEERED;
        task.execution_metadata = { ...(task.execution_metadata || {}), steered: true };
        this.saveTask(task);
        this.notifySession(sid, 'queue-updated', { queue: q, steeredTask: taskId });
        return { steered: true };
      }
      task.status = STATUS.QUEUED;
      this.startTask(task);
      return { started: true };
    }
    return { error: 'That message is no longer waiting.' };
  }

  // Explicit user cancellation: cancels ONLY the target task
  cancelTask(taskId) {
    const active = this.activeTasks.get(taskId);
    if (active) {
      if (active.abort.signal.aborted) return true;
      active.abort.abort();
      active.task.status = STATUS.CANCELLED;
      active.task.completed_at = Date.now();
      active.task.error_info = 'Explicitly cancelled by user';
      this.saveTask(active.task);

      // Kill any shell processes and release any pending prompts owned specifically by this task
      const agent = this.deps.getAgent?.(active.task.session_id);
      agent?.drainPending?.('Cancelled by user.');
      if (agent?.procs) {
        const remaining = new Set();
        for (const pid of active.processIds) {
          try { agent.procs.stop(pid); }
          catch (error) {
            remaining.add(pid);
            console.error('Could not stop a cancelled task process:', error.message);
          }
        }
        if (active.processIds.size) {
          setTimeout(() => {
            for (const pid of active.processIds) {
              if (agent.procs.get?.(pid)?.running) remaining.add(pid);
            }
            if (remaining.size) this.notifySession(active.task.session_id, 'notice', {
              message: 'The task was cancelled, but a background process may still be running. Check the terminal panel.',
            });
          }, 1500).unref();
        }
      }

      this.emitTaskEvent(taskId, 'cancelled', { task_id: taskId });
      this.notifySession(active.task.session_id, 'task-cancelled', { task_id: taskId });
      return true;
    }

    // If task was in queue, remove from queue
    for (const [sid, q] of this.queues) {
      const idx = q.indexOf(taskId);
      if (idx >= 0) {
        q.splice(idx, 1);
        if (!q.length) this.queues.delete(sid);
        const task = this.getTask(taskId);
        if (task) {
          task.status = STATUS.CANCELLED;
          task.completed_at = Date.now();
          task.error_info = 'Cancelled while queued';
          this.saveTask(task);
          this.emitTaskEvent(taskId, 'cancelled', { task_id: taskId });
          this.notifySession(sid, 'task-cancelled', { task_id: taskId });
        }
        return true;
      }
    }

    return false;
  }

  /** Removes finished (completed/failed/cancelled) tasks from the index and disk, optionally scoped to one session. */
  clearFinishedTasks(sessionId = null) {
    this._ensureLoaded();
    const done = new Set([STATUS.COMPLETED, STATUS.FAILED, STATUS.CANCELLED, STATUS.STEERED]);
    const removedIds = new Set();
    for (const [id, t] of this._indexById) {
      if (done.has(t.status) && (!sessionId || t.session_id === sessionId)) {
        removedIds.add(id);
      }
    }
    if (!removedIds.size) return 0;
    for (const id of removedIds) {
      try {
        fs.unlinkSync(path.join(this._dir, `${id}.json`));
      } catch (e) {
        if (e?.code !== 'ENOENT') continue;
      }
      const entry = this._indexById.get(id);
      if (entry?.idempotency_key && this._idempotencyByKey.get(entry.idempotency_key) === id) {
        this._idempotencyByKey.delete(entry.idempotency_key);
      }
      this._indexById.delete(id);
      this._taskCache.delete(id);
      this.activeTasks.delete(id);
      this.eventLogs.delete(id);
      this.seqCounters.delete(id);
      this.subscribers.delete(id);
    }
    this._indexDirty = true;
    this.flush();
    return removedIds.size;
  }

  clearHistory() {
    if (this.activeTasks.size) throw new Error('Stop running tasks before clearing history.');
    this._ensureLoaded();
    this._flushGen++;
    this._loaded = false;
    this._resetIndexForDir(this._dir);
    this.queues.clear();
    this.subscribers.clear();
    this.eventLogs.clear();
    this.seqCounters.clear();
    fs.rmSync(this._dir, { recursive: true, force: true });
  }

  // Reorder task in session queue
  reorderQueue(sessionId, fromIndex, toIndex) {
    const queue = this.queues.get(sessionId);
    if (!queue || fromIndex < 0 || fromIndex >= queue.length || toIndex < 0 || toIndex >= queue.length) return false;
    const [moved] = queue.splice(fromIndex, 1);
    queue.splice(toIndex, 0, moved);
    this.notifySession(sessionId, 'queue-reordered', { queue });
    return true;
  }

  // Remove task from queue
  removeFromQueue(sessionId, taskId) {
    const queue = this.queues.get(sessionId);
    if (!queue) return false;
    const idx = queue.indexOf(taskId);
    if (idx >= 0) {
      queue.splice(idx, 1);
      if (!queue.length) this.queues.delete(sessionId);
      const task = this.getTask(taskId);
      if (task) {
        task.status = STATUS.CANCELLED;
        task.completed_at = Date.now();
        this.saveTask(task);
      }
      this.notifySession(sessionId, 'queue-updated', { queue });
      return true;
    }
    return false;
  }

  _pruneEventLogs() {
    if (this.eventLogs.size <= MAX_EVENT_LOG_TASKS) return;
    for (const id of [...this.eventLogs.keys()]) {
      if (this.eventLogs.size <= MAX_EVENT_LOG_TASKS) break;
      if (this.activeTasks.has(id)) continue;
      this.eventLogs.delete(id);
      this.seqCounters.delete(id);
      const subs = this.subscribers.get(id);
      if (!subs || !subs.size) this.subscribers.delete(id);
    }
  }

  cleanupSession(sessionId) {
    if (!sessionId) return;
    for (const [id, active] of [...this.activeTasks.entries()]) {
      if (active.task.session_id === sessionId) this.cancelTask(id);
    }
    const q = [...(this.queues.get(sessionId) || [])];
    for (const id of q) this.cancelTask(id);
    this.queues.delete(sessionId);
    this.clearFinishedTasks(sessionId);
    for (const id of [...this.eventLogs.keys()]) {
      if (this.activeTasks.has(id)) continue;
      const t = this._indexById.get(id) || this._taskCache.get(id)?.task;
      if (!t || t.session_id === sessionId) {
        this.eventLogs.delete(id);
        this.seqCounters.delete(id);
        this.subscribers.delete(id);
      }
    }
  }

  // Event stream management with sequence numbers for reconnect & replay
  emitTaskEvent(taskId, type, payload = {}) {
    const seq = (this.seqCounters.get(taskId) || 0) + 1;
    this.seqCounters.set(taskId, seq);

    if (!this.eventLogs.has(taskId)) {
      this.eventLogs.set(taskId, []);
      this._pruneEventLogs();
    }
    const event = {
      task_id: taskId,
      seq,
      timestamp: Date.now(),
      type,
      payload,
    };

    const log = this.eventLogs.get(taskId);
    log.push(event);
    if (log.length > 500) log.shift();

    const subs = this.subscribers.get(taskId);
    if (subs) {
      for (const fn of subs) {
        try { fn(event); } catch (e) { require('./logger').quiet('tasks', 'task event listener')(e); }
      }
    }

    const task = this.getTask(taskId);
    if (task) {
      this.notifySession(task.session_id, 'task-event', event);
    }
  }

  // Subscribe to task events, optionally replaying from lastSeq
  subscribeTask(taskId, fn, fromSeq = 0) {
    if (!this.subscribers.has(taskId)) this.subscribers.set(taskId, new Set());
    this.subscribers.get(taskId).add(fn);

    const log = this.eventLogs.get(taskId) || [];
    for (const ev of log) {
      if (ev.seq > fromSeq) {
        try { fn(ev); } catch (e) { require('./logger').quiet('tasks', 'task event replay')(e); }
      }
    }

    return () => {
      const subs = this.subscribers.get(taskId);
      if (subs) {
        subs.delete(fn);
        if (!subs.size) this.subscribers.delete(taskId);
      }
    };
  }

  notifySession(sessionId, type, payload) {
    try {
      this.deps.sendEvent?.(sessionId, type, payload);
    } catch (e) { require('./logger').quiet('tasks', 'send a task event')(e); }
  }
}

let instance = null;
function getTaskManager(deps) {
  if (!instance && deps) instance = new TaskManager(deps);
  return instance;
}

module.exports = {
  TaskManager,
  getTaskManager,
  STATUS,
};
