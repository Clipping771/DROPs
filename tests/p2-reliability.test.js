// Phase 2 Priority 1 regression tests: TaskManager O(1) index & zero truncation,
// bounded Maps/caches, cross-session file & worktree locks, and concurrent writes.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('path');
const { execFileSync } = require('child_process');

test('TaskManager: 1000 tasks complete fast without 200-entry index truncation and recover on restart', async () => {
  const prevAppData = process.env.APPDATA;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-tm-1k-'));
  process.env.APPDATA = dir;
  try {
    const { TaskManager, STATUS } = require('../src/main/tasks');
    const m = new TaskManager({ getAgent: () => null, sendEvent: () => {} });
    // "Fast" means creating a task does not get slower as tasks pile up (no index rewrite per task, no scan of all
    // tasks): the last 200 take about as long as the first 200. That holds on any disk; a fixed 3.5s limit failed
    // on slow Windows CI disks (4.4s) while creation was linear. A loose total limit still catches a disaster.
    const t0 = performance.now();
    const ids = [];
    const slices = [];
    let sliceStart = t0;
    for (let i = 0; i < 1000; i++) {
      const task = m.createTask({ session_id: `s${i % 5}`, workspace_id: dir, prompt: `Task #${i}` });
      ids.push(task.task_id);
      if ((i + 1) % 200 === 0) { const now = performance.now(); slices.push(now - sliceStart); sliceStart = now; }
    }
    const elapsedMs = performance.now() - t0;
    // Growth shows in BOTH late slices; one slow-disk moment shows in one (Windows CI: 263 208 209 229 777), so the
    // lower of the two late slices is compared. A version that rescans all tasks per create still fails this.
    const early = Math.min(slices[0], slices[1]), late = Math.min(slices[3], slices[4]);
    assert.ok(late <= early * 3 + 100, `creating tasks must not slow down as they pile up: per-200 ms ${slices.map((x) => x.toFixed(0)).join(' ')}`);
    assert.ok(elapsedMs < 20000, `Expected 1000-task creation well under 20s, took ${elapsedMs.toFixed(1)}ms`);
    const listed = m.listTasks();
    assert.equal(listed.length, 1000, 'all 1000 tasks must remain indexed (no 200-entry truncation)');
    assert.equal(m.getTask(ids[0]).title, 'Task #0');
    assert.equal(m.getTask(ids[999]).title, 'Task #999');
    if (process.platform === 'win32') {
      const file = path.join(dir, 'DROPs', 'tasks', `${ids[0]}.json`);
      const acls = execFileSync('icacls.exe', [file], { encoding: 'utf8', windowsHide: true });
      assert.match(acls, /\(I\)\(F\)/i, 'the task inherits the private storage directory ACL');
      assert.doesNotMatch(acls, /(?:Everyone|Builtin\\Users|Authenticated Users):/i);
    }

    // Restart before explicit flush: reconciliation recovers every task from disk.
    const restarted = new TaskManager({ getAgent: () => null, sendEvent: () => {} });
    assert.equal(restarted.listTasks().length, 1000, 'restarted TaskManager retains all 1000 tasks');

    // Flush explicitly and verify index.json has all 1000 entries.
    restarted.flush();
    const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'DROPs', 'tasks', 'index.json'), 'utf8'));
    assert.equal(onDisk.tasks.length, 1000);

    // Clear one session's finished tasks leaves remaining sessions intact.
    restarted.saveTask({ ...restarted.getTask(ids[0]), status: STATUS.COMPLETED });
    const cleared = restarted.clearFinishedTasks('s0');
    assert.equal(cleared, 1);
    assert.equal(restarted.listTasks().length, 999);
  } finally {
    process.env.APPDATA = prevAppData;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('TaskManager: bounds eventLogs, subscribers, and empty queues', () => {
  const prevAppData = process.env.APPDATA;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-tm-bound-'));
  process.env.APPDATA = dir;
  try {
    const { TaskManager } = require('../src/main/tasks');
    const m = new TaskManager({ getAgent: () => null, sendEvent: () => {} });
    for (let i = 0; i < 150; i++) {
      const id = `task_ev_${i}`;
      m.emitTaskEvent(id, 'progress', { step: i });
      const unsub = m.subscribeTask(id, () => {});
      unsub();
      assert.equal(m.subscribers.has(id), false, 'empty subscriber set is cleaned up');
    }
    assert.ok(m.eventLogs.size <= 100, `eventLogs size ${m.eventLogs.size} must stay <= 100`);

    m.queues.set('sess-q', ['task_q1']);
    assert.equal(m.removeFromQueue('sess-q', 'task_q1'), true);
    assert.equal(m.queues.has('sess-q'), false, 'empty queue entry is removed');
  } finally {
    process.env.APPDATA = prevAppData;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AgentSession: cross-session withFileLocks serializes same-file edits in same project and cleans up', async () => {
  const { AgentSession, _projectFileLocksSize } = require('../src/main/agent');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-cross-lock-'));
  const deps = { send: () => {}, save: () => {}, getSettings: () => ({}), getApiKey: () => '', getGeminiKey: () => '' };
  const s1 = new AgentSession({ id: 'a1', title: '1', projectDir: root, messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {}, usage: {} }, deps);
  const s2 = new AgentSession({ id: 'a2', title: '2', projectDir: path.join(root, '.'), messages: [], archive: [], compactions: [], turns: [], toolMeta: {}, todos: [], changes: {}, usage: {} }, deps);
  const events = [];
  const fileKey = path.join(root, 'shared.txt').toLowerCase();
  try {
    await Promise.all([
      s1.withFileLocks([fileKey], null, async () => {
        events.push('s1:start');
        await new Promise((r) => setTimeout(r, 40));
        events.push('s1:end');
      }),
      s2.withFileLocks([fileKey], null, async () => {
        events.push('s2:start');
        await new Promise((r) => setTimeout(r, 15));
        events.push('s2:end');
      }),
    ]);
    const s1End = events.indexOf('s1:end');
    const s2Start = events.indexOf('s2:start');
    assert.ok(s2Start > s1End || events.indexOf('s2:end') < events.indexOf('s1:start'), `overlapping locks must serialize: ${events.join(',')}`);
    assert.equal(_projectFileLocksSize(), 0, 'empty project lock map entry must be cleaned up');
  } finally {
    s1.dispose(); s2.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('git: worktreeFork isolates forked branch/dir with uncommitted changes and withWorktreeLock serializes', async () => {
  const git = require('../src/main/git');
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-wt-fork-'));
  const g = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { stdio: 'pipe' }).toString();
  try {
    g('init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(repo, 'base.txt'), 'base\n');
    g('add', '-A');
    g('commit', '-qm', 'init');
    g('config', 'user.email', 't@t');
    g('config', 'user.name', 't');

    const wt1 = await git.worktreeAdd(repo, 'orig');
    fs.writeFileSync(path.join(wt1.dir, 'wip.txt'), 'uncommitted work\n');

    const wt2 = await git.worktreeFork(wt1, 'fork');
    assert.notEqual(wt1.worktree, wt2.worktree);
    assert.notEqual(wt1.branch, wt2.branch);
    assert.equal(fs.readFileSync(path.join(wt2.dir, 'wip.txt'), 'utf8'), 'uncommitted work\n');

    // Editing fork must not modify original worktree.
    fs.writeFileSync(path.join(wt2.dir, 'wip.txt'), 'forked edit\n');
    assert.equal(fs.readFileSync(path.join(wt1.dir, 'wip.txt'), 'utf8'), 'uncommitted work\n');

    const seq = [];
    await Promise.all([
      git.withWorktreeLock(repo, async () => { seq.push('1a'); await new Promise((r) => setTimeout(r, 25)); seq.push('1b'); }),
      git.withWorktreeLock(repo, async () => { seq.push('2a'); await new Promise((r) => setTimeout(r, 10)); seq.push('2b'); }),
    ]);
    assert.ok(seq.indexOf('1b') < seq.indexOf('2a'), `worktree lock must serialize: ${seq.join(',')}`);

    await git.worktreeRemove(wt2);
    await git.worktreeRemove(wt1);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(path.join(path.dirname(repo), '.drops-worktrees', path.basename(repo)), { recursive: true, force: true });
  }
});

test('schedule, lessons, and model-stats preserve concurrent edits and recover via .bak', async () => {
  const { Scheduler } = require('../src/main/schedule');
  let schedules = [
    { id: 's1', name: 'A', prompt: 'run', repeat: 'daily', time: '09:00', enabled: true, nextRun: 1000 },
  ];
  let savedList = null;
  const sch = new Scheduler({
    list: () => schedules.map((x) => ({ ...x })),
    save: (next) => { savedList = next; },
    run: async () => {
      // Simulate user adding a second schedule and renaming 's1' while run() awaits.
      await new Promise((r) => setTimeout(r, 20));
      schedules[0] = { ...schedules[0], name: 'Renamed by user', time: '10:30', nextRun: 999999999 };
      schedules.push({ id: 's2', name: 'Added during tick', prompt: 'new', repeat: 'daily', time: '12:00', enabled: true, nextRun: 50000 });
    },
    now: () => 2000,
  });
  await sch.tick();
  assert.equal(savedList.length, 2, 'concurrently added schedule s2 must not be lost');
  assert.equal(savedList[0].name, 'Renamed by user', 'concurrently edited schedule name must be preserved');
  assert.equal(savedList[0].nextRun, 999999999, 'concurrently updated nextRun must not be clobbered');
  assert.equal(savedList[0].lastRun, 2000);

  // Lessons + model-stats concurrent writes and corrupt JSON recovery.
  const prevAppData = process.env.APPDATA;
  const prevLessonFile = process.env.DROPS_LESSONS_FILE;
  const prevOldLessonFile = process.env.H2O_LESSONS_FILE;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-concurrent-meta-'));
  process.env.APPDATA = dir;
  const lessonPath = path.join(dir, 'lessons.json');
  process.env.DROPS_LESSONS_FILE = lessonPath;
  delete process.env.H2O_LESSONS_FILE;
  try {
    const lessons = require('../src/main/lessons');
    const store = require('../src/main/store');
    const sentences = [
      'Docker containers require non-root user permissions during multi-stage builds.',
      'PostgreSQL vacuum analyze keeps query planner statistics accurate daily.',
      'Webpack splits vendor bundles into asynchronous chunks automatically.',
      'ESLint flat configs enforce strict global declarations cleanly.',
      'Vitest mocks timers without polluting parallel worker contexts.',
      'Prisma migrations lock schema changes inside transactional boundaries.',
      'Redis sentinel failover updates client socket endpoints promptly.',
      'GraphQL resolvers batch nested dataloader requests efficiently.',
      'Tailwind purges unused utility classes during production bundling.',
      'Electron preload scripts expose narrow IPC channels safely.',
      'Playwright waits for network idle before screenshotting pages.',
      'TypeScript incremental compilation caches project graph state.',
    ];
    for (const s of sentences) lessons.add(s, 'agent');
    assert.equal(lessons.load().length, 12);
    // Add one more so .bak has 12, then corrupt primary lessons.json.
    lessons.add('Kubernetes readiness probes prevent routing traffic early.', 'agent');
    fs.writeFileSync(lessonPath, '{CORRUPT_JSON', 'utf8');
    const recoveredLessons = lessons.load();
    assert.equal(recoveredLessons.length, 12, 'corrupt lessons.json must recover from .bak');

    for (let i = 0; i < 15; i++) {
      store.recordModelOutcome({ model: 'claude-sonnet-5-5', category: 'bugfix', passed: i % 2 === 0, cost: 0.01, seconds: 2 });
    }
    store.recordModelOutcome({ model: 'claude-sonnet-5-5', category: 'bugfix', passed: true, cost: 0.01, seconds: 2 });
    const statsFile = path.join(dir, 'DROPs', 'model-stats.json');
    fs.writeFileSync(statsFile, '{CORRUPT_STATS', 'utf8');
    const recoveredStats = store.getModelStats();
    assert.equal(recoveredStats['claude-sonnet-5-5'].total, 15, 'corrupt model-stats.json must recover from .bak');
  } finally {
    process.env.APPDATA = prevAppData;
    if (prevLessonFile === undefined) delete process.env.DROPS_LESSONS_FILE; else process.env.DROPS_LESSONS_FILE = prevLessonFile;
    if (prevOldLessonFile !== undefined) process.env.H2O_LESSONS_FILE = prevOldLessonFile;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('bounded caches: gemini dailyExhausted TTL, store blobHashes byte limit, codegraph cap, ProcessManager exited cap, LspClient didClose', async () => {
  const gemini = require('../src/main/gemini');
  gemini.markDailyExhausted('gemini-test-model', 50, 1000);
  assert.equal(gemini.isDailyExhausted('gemini-test-model', 1020), true);
  assert.equal(gemini.isDailyExhausted('gemini-test-model', 1060), false);
  gemini.dailyExhausted.clear();

  const store = require('../src/main/store');
  const prevAppData = process.env.APPDATA;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-cache-caps-'));
  process.env.APPDATA = dir;
  try {
    for (let i = 0; i < 600; i++) {
      store.newSession(dir);
    }
    // Blob cache capped at <= 500 entries and <= 16 MB
    const bigChunk = 'x'.repeat(300 * 1024); // > 256 KB skipped from RAM cache
    const ses = store.newSession(dir);
    ses.turns = [{ user: 'u', files: { [path.join(dir, 'big.txt')]: bigChunk } }];
    store.saveSession(ses);
    const stats = store._blobCacheStats();
    assert.ok(stats.count <= 500 && stats.bytes <= 16 * 1024 * 1024, `blob cache stats out of bounds: ${JSON.stringify(stats)}`);
  } finally {
    process.env.APPDATA = prevAppData;
    fs.rmSync(dir, { recursive: true, force: true });
  }

  const cg = require('../src/main/codegraph');
  const repos = [];
  try {
    cg.invalidateGraph();
    for (let i = 0; i < 12; i++) {
      const r = fs.mkdtempSync(path.join(os.tmpdir(), `drops-cg-${i}-`));
      fs.writeFileSync(path.join(r, 'a.js'), 'module.exports = 1;\n');
      repos.push(r);
      cg.buildGraph(r, { cache: true });
    }
    assert.ok(cg._graphCacheSize() <= 8, `graphCache size ${cg._graphCacheSize()} must stay <= 8`);
  } finally {
    cg.invalidateGraph();
    for (const r of repos) fs.rmSync(r, { recursive: true, force: true });
  }

  const { ProcessManager } = require('../src/main/tools');
  const pm = new ProcessManager(os.tmpdir());
  for (let i = 0; i < 40; i++) {
    pm.procs.set(`p${i}`, { id: `p${i}`, running: false, code: 0, output: 'done' });
  }
  pm._pruneExited();
  assert.ok(pm.procs.size <= 30, `ProcessManager exited procs ${pm.procs.size} must stay <= 30`);

  const { LspClient, MAX_OPENED_DOCS } = require('../src/main/lsp');
  const tmpLsp = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-lsp-cap-'));
  const sentNotifications = [];
  try {
    const client = new LspClient(tmpLsp, { id: 'test', cmd: 'node' });
    client.notify = (method, params) => sentNotifications.push({ method, params });
    const f = path.join(tmpLsp, 'f.js');
    fs.writeFileSync(f, 'const x = 1;\n');
    for (let i = 0; i <= MAX_OPENED_DOCS + 5; i++) {
      const p = path.join(tmpLsp, `f${i}.js`);
      fs.writeFileSync(p, `const v${i} = ${i};\n`);
      client.syncDocument(p, 'javascript');
    }
    assert.equal(client.opened.size, MAX_OPENED_DOCS);
    assert.ok(sentNotifications.filter((n) => n.method === 'textDocument/didClose').length >= 6);
  } finally {
    fs.rmSync(tmpLsp, { recursive: true, force: true });
  }
});
