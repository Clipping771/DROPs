// The agent ends only processes it started itself (src/main/process-owner.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const owner = require('../src/main/process-owner');
const tools = require('../src/main/tools');

const pids = (c) => [...owner.targets(c).pids];
const ports = (c) => [...owner.targets(c).ports];

test('the processes a command wants to end are found, and looking ends nothing', () => {
  assert.deepEqual(pids('Stop-Process -Id 121232 -Force -ErrorAction SilentlyContinue; Start-Sleep -Milliseconds 500; netstat -ano | findstr :3456'), [121232]);
  assert.deepEqual(pids('Stop-Process -Id 11,22 -Force'), [11, 22]);
  assert.deepEqual(pids('taskkill /PID 4242 /T /F'), [4242]);
  assert.deepEqual(pids('taskkill //F //PID 4242 //PID 4343 2>&1'), [4242, 4343]);
  assert.deepEqual(pids('sleep 1 && kill -9 4242 2>/dev/null'), [4242]);
  assert.deepEqual(pids('kill -SIGTERM 4242 4343'), [4242, 4343]);
  assert.deepEqual(pids('Get-Process -Id 42 | Stop-Process'), [42]);
  assert.deepEqual(pids('node -e "process.kill(4242)"'), [4242]);
  assert.deepEqual(ports('Get-NetTCPConnection -LocalPort 3000 | ForEach-Object { Stop-Process -Id $_.OwningProcess }'), [3000]);
  assert.deepEqual(ports('kill $(lsof -ti:3000)'), [3000]);
  assert.deepEqual(ports('lsof -ti:3000 | xargs kill -9'), [3000]);
  assert.deepEqual(ports('npx kill-port 3000'), [3000]);
  assert.deepEqual(ports('kill-port 3000'), [3000]);
  assert.deepEqual(ports('fuser -k 3000/tcp'), [3000]);
  for (const c of ['netstat -ano | findstr :3456', 'Get-Process -Id 42', 'lsof -i :3000', 'git commit -m "kill 42 bugs"', '$p = Start-Process node -PassThru; Stop-Process -Id $p.Id', 'node a.js & pid=$!; kill $pid', 'npm test']) {
    assert.deepEqual([pids(c), ports(c)], [[], []], c);
  }
});

test('only what the agent started is its own', () => {
  const all = new Map([[1, 0, 10], [10, 1, 1000], [20, 10, 2000], [21, 20, 2100], [30, 1, 3500], [40, 1, 5000], [50, 10, 1100], [60, 21, 900], [70, 1, 2500]].map(([pid, ppid, started]) => [pid, { pid, ppid, started, name: 'x', command: '' }]));
  const own = { roots: [20], spans: [[3000, 4000]], self: 10 };
  assert.ok(owner.isOwn(20, all, own), 'its background process');
  assert.ok(owner.isOwn(21, all, own), 'a child of it');
  assert.ok(owner.isOwn(30, all, own), 'left behind by a command');
  assert.ok(!owner.isOwn(40, all, own), 'started by somebody else');
  assert.ok(!owner.isOwn(70, all, own), 'started just before the command');
  assert.ok(!owner.isOwn(10, all, own), 'DROPs itself');
  assert.ok(!owner.isOwn(50, all, own), 'a helper of DROPs');
  assert.ok(!owner.isOwn(60, all, own), 'the number of its parent was given out again');
});

test('the words of the user open it, a ban does not', () => {
  for (const yes of ['port 3000 is taken, kill the process', 'Please free port 3000', 'stop the old server and start again', '3000 port ta bondho koro']) assert.ok(owner.userAsked(yes), yes);
  for (const no of ['Build a webhook receiver on port 3000', 'Do not stop my server. Add a route.', 'fix the bug', '']) assert.ok(!owner.userAsked(no), no);
});

test('the shell leaves a foreign server alone and ends its own', { timeout: 90000 }, async () => {
  const procs = new tools.ProcessManager(__dirname);
  const ctx = (text) => ({ root: __dirname, readFiles: new Map(), procs, turn: { text, files: {} } });
  const serve = "const s=require('net').createServer().listen(0,'127.0.0.1',()=>console.log('port '+s.address().port))";
  const child = spawn(process.execPath, ['-e', serve], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  try {
    const port = Number(/port (\d+)/.exec(String(await new Promise((r) => child.stdout.once('data', r))))?.[1]);
    const end = process.platform === 'win32' ? `Stop-Process -Id ${child.pid} -Force` : `kill -9 ${child.pid}`;
    const byPort = process.platform === 'win32' ? `Get-NetTCPConnection -LocalPort ${port} | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }` : `kill -9 $(lsof -ti:${port})`;
    for (const command of [end, byPort]) {
      const call = await tools.prepare(ctx('Build a server'), 'shell', { command });
      await assert.rejects(call.run(), /Not run: you did not start process \d+[\s\S]*another free port/, command);
    }
    assert.equal(child.exitCode ?? child.signalCode, null, 'it still runs');
    const own = await procs.start(`node -e "console.log('up '+process.pid);setInterval(()=>{},1000)"`, 'own');
    while (own.running && !/up \d+/.test(own.output)) await new Promise((r) => setTimeout(r, 50));
    const pid = Number(/up (\d+)/.exec(own.output)?.[1]);
    const gone = new Promise((r) => { own.onExit = r; });
    const mine = await tools.prepare(ctx('Build a server'), 'shell', { command: process.platform === 'win32' ? `Stop-Process -Id ${pid} -Force` : `kill -9 ${pid}` });
    assert.equal((await mine.run()).isError, false);
    await gone;
    const asked = await tools.prepare(ctx(`Please stop process ${child.pid}`), 'shell', { command: end });
    const died = new Promise((r) => { child.once('exit', r); });
    assert.equal((await asked.run()).isError, false);
    await died;
  } finally { child.kill('SIGKILL'); procs.stopAll(); }
});

test('a program the user starts while a command of the agent runs is the user\'s', () => {
  const { isOwn } = require('../src/main/process-owner');
  const p = (pid, ppid, name, started) => [pid, { pid, ppid, name, command: name, started }];
  const all = new Map([p(4, 1, process.platform === 'win32' ? 'explorer.exe' : 'systemd', 1000), p(10, 4, 'terminal', 2000), p(11, 10, 'node', 50000),
    p(20, 999, 'node', 50000), p(21, 20, 'node', 51000), p(30, 4, 'editor', 50000)]);
  const own = { spans: [[49000, 60000]], self: 77 };
  assert.equal(isOwn(11, all, own), false, 'started in the terminal of the user, which was open before');
  assert.equal(isOwn(20, all, own), true, 'left behind by a command of the agent: its parent is gone');
  assert.equal(isOwn(21, all, own), true, 'the child of such a program');
  if (process.platform === 'win32') assert.equal(isOwn(30, all, own), false, 'opened from the desktop');
});
