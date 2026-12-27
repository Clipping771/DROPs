// A server started as a plain command is stopped soon, and the model is told how to start it.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tools = require('../src/main/tools');
const { startsServer, watchForServer } = require('../src/main/server-watch');

test('programs that stay open are told from those that end', () => {
  for (const line of ['npm run dev', 'npm start', 'cd web && npm run dev', 'PORT=3000 npm start', 'npx vite', 'npx serve dist', 'python -m http.server 8000', 'python manage.py runserver', 'php -S localhost:8000', 'node server.js', 'flask run', 'npm --prefix web run dev']) assert.equal(startsServer(line), true, line);
  for (const line of ['npm test', 'npm run build', 'npx vite build', 'node --test', 'node --test tests/a.test.js', 'npm start; echo done', 'git status', 'npx tsc', 'echo npm start', 'npm install serve']) assert.equal(startsServer(line), false, line);
});

test('a server is stopped soon with the right way to start it; a script that prints an address and ends is left alone', { timeout: 60000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-server-'));
  const ctx = { root, readFiles: new Map(), snapshot: async () => {}, onChange() {}, serverQuietMs: 1500 };
  const run = async (command, more = {}) => (await tools.prepare({ ...ctx, ...more }, 'shell', { command })).run(() => {});
  try {
    fs.writeFileSync(path.join(root, 'server.js'), "const s = require('http').createServer((q, r) => r.end('x')).listen(0, '127.0.0.1', () => console.log('Listening on http://127.0.0.1:' + s.address().port));");
    fs.writeFileSync(path.join(root, 'talks.js'), "console.log('see http://localhost:1234'); let n = 0; const t = setInterval(() => { console.log('step', ++n); if (n === 4) { clearInterval(t); } }, 600);");
    const started = Date.now(), [server, talks] = await Promise.all([run('node server.js'), run('node talks.js')]);
    assert.ok(Date.now() - started < 40000);
    assert.equal(server.isError, true);
    assert.match(server.text, /started a server \(http:\/\/127\.0\.0\.1:\d+\); it was stopped again\..*start_process/);
    assert.equal(talks.isError, false, talks.text);
    assert.match(talks.text, /step 4/);
    // The user's own stop is still called that.
    const stop = new AbortController(); setTimeout(() => stop.abort(), 700);
    assert.match((await run('node server.js', { signal: stop.signal, serverQuietMs: 20000 })).text, /stopped by user/);
  } finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
});

test('a server that prints nothing is stopped too; a silent script that is no server is left alone', { timeout: 60000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-silent-'));
  const ctx = { root, readFiles: new Map(), snapshot: async () => {}, onChange() {}, serverQuietMs: 1500 };
  const run = async (command) => (await tools.prepare(ctx, 'shell', { command })).run(() => {});
  try {
    fs.writeFileSync(path.join(root, 'app.js'), "require('http').createServer((q, r) => r.end('x')).listen(0, '127.0.0.1');");
    fs.writeFileSync(path.join(root, 'work.js'), "setTimeout(() => console.log('worked'), 3500);");
    const [app, work] = await Promise.all([run('node app.js'), run('node work.js')]);
    assert.match(app.text, /started a server \(it printed nothing\); it was stopped again\..*start_process/);
    assert.equal(work.isError, false, work.text);
    assert.match(work.text, /worked/);
  } finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
  const stopped = async (command) => { const w = watchForServer(command, { quietMs: 40, root }); await new Promise((r) => setTimeout(r, 120)); w?.end(); return !!w?.signal.aborted; };
  for (const line of ['python -m http.server 8080', 'cd web; php -S localhost:8000', 'npx serve dist']) assert.equal(await stopped(line), true, line);
  for (const line of ['python -m http.server --help', 'npm start', 'python report.py']) assert.equal(await stopped(line), false, line);
});
