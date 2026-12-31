// Codebase intelligence: the import graph, impact of a change, symbols, models, API callers, cycles.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cg = require('../src/main/codegraph');

function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-graph-'));
  const w = (rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
  w('lib/db.ts', "export const prisma = {};\n");
  w('lib/auth.ts', "import { prisma } from './db';\nexport function verifyLogin() { return prisma.user.findUnique(); }\n");
  w('app/login/page.tsx', "import { verifyLogin } from '@/lib/auth';\nexport default function Login() { verifyLogin(); return null; }\n");
  w('app/api/users/[id]/route.ts', "import { prisma } from '../../../../lib/db';\nexport async function GET() { return prisma.user.findMany(); }\n");
  w('app/profile/Profile.tsx', "export function Profile() { return fetch(`/api/users/${1}`); }\n");
  w('tests/auth.test.ts', "import { verifyLogin } from '../lib/auth';\nverifyLogin();\n");
  w('src/a.js', "const b = require('./b');\nmodule.exports = 1;\n");
  w('src/b.js', "const a = require('./a.js');\nmodule.exports = 2;\n");
  w('py/app/main.py', "from .models import User\n");
  w('py/app/models.py', "class User: pass\n");
  w('prisma/schema.prisma', 'model User {\n  id String @id\n  posts Post[]\n}\nmodel Post {\n  id String @id\n  author User @relation(fields: [authorId], references: [id])\n  authorId String\n}\n');
  w('node_modules/x/index.js', "require('../../lib/db');\n");
  return root;
}

test('graph: relative, alias, require and Python imports resolve to project files; packages are ignored', () => {
  const g = cg.buildGraph(project());
  assert.deepEqual([...g.imports.get('app/login/page.tsx')], ['lib/auth.ts'], '@/ alias');
  assert.deepEqual([...g.imports.get('app/api/users/[id]/route.ts')], ['lib/db.ts']);
  assert.deepEqual([...g.imports.get('py/app/main.py')], ['py/app/models.py']);
  assert.ok(!g.files.has('node_modules/x/index.js'), 'packages are not mapped');
  assert.deepEqual(cg.importsOf("import a from 'x'; export { b } from './b'; const c = require(\"./c\"); await import('./d');", 'f.ts'), ['x', './b', './c', './d']);
});

test('impact of a file: direct and indirect dependents, tests to run', () => {
  const root = project();
  const r = cg.impactReport(root, 'lib/db.ts');
  assert.match(r, /Change impact of lib\/db\.ts: 4 files depend on it/);
  assert.match(r, /Imports it directly \(2\): app\/api\/users\/\[id\]\/route\.ts, lib\/auth\.ts/);
  assert.match(r, /Depend on it through others \(2\): app\/login\/page\.tsx \(2\), tests\/auth\.test\.ts \(2\)/);
  assert.match(r, /Tests to run \(1\): tests\/auth\.test\.ts/);
  assert.match(r, /not proof/);
});

test('impact of an API route lists the frontend files that call it', () => {
  const r = cg.impactReport(project(), 'app/api/users/[id]/route.ts');
  assert.match(r, /Calls to its API route \/api\/users\/\[id\] \(1\): app\/profile\/Profile\.tsx/);
});

test('impact of a database model, a symbol, and cycles', () => {
  const root = project();
  const m = cg.impactReport(root, 'User');
  assert.match(m, /database model User \(prisma\/schema\.prisma\)/);
  assert.match(m, /Models related to it \(1\): Post/);
  assert.match(m, /lib\/auth\.ts/);
  const s = cg.impactReport(root, 'verifyLogin');
  assert.match(s, /defined in lib\/auth\.ts; used in 2 other files/);
  assert.match(s, /Tests to run \(1\): tests\/auth\.test\.ts/);
  assert.match(cg.impactReport(root, 'cycles'), /src\/a\.js → src\/b\.js → src\/a\.js|src\/b\.js → src\/a\.js → src\/b\.js/);
  assert.match(cg.impactReport(root, 'lib/nothing.ts'), /Nothing named/);
});

test('context: the repository map ranks files connected to the task, not only files named like it', () => {
  const root = project();
  const map = require('../src/main/context').repoMap(root, 4000, 'fix the login page').split('\n');
  const pos = (f) => map.findIndex((l) => l.startsWith(f));
  assert.equal(pos('app/login/page.tsx'), 0, 'the named file first');
  assert.ok(pos('lib/auth.ts') > 0 && pos('lib/auth.ts') < pos('src/a.js'), 'what the login page imports comes before unrelated files');
});

test('context ranks an exact symbol above pathname word matches and fits the budget', () => {
  const root = project();
  fs.writeFileSync(path.join(root, 'src', 'a.js'), 'export function settleOutstandingInvoice() {}\n');
  const { repoMap } = require('../src/main/context');
  const map = repoMap(root, 80, 'Fix settleOutstandingInvoice');
  assert.match(map, /^src\/a\.js: settleOutstandingInvoice/);
  assert.ok(map.length <= 80);
});

test('cold large repo map keeps the callers and tests of a symbol match', () => {
  const root = project();
  try {
    fs.mkdirSync(path.join(root, 'records'));
    for (let n = 0; n < 4000; n++) fs.writeFileSync(path.join(root, 'records', `${n}.json`), '{}');
    fs.writeFileSync(path.join(root, 'lib', 'auth.ts'), 'export function verifyInvoiceState() { return true; }');
    fs.writeFileSync(path.join(root, 'tests', 'auth.test.ts'), "import { verifyInvoiceState } from '../lib/auth';");
    const { repoMap } = require('../src/main/context');
    const map = repoMap(root, 160, 'verifyInvoiceState');
    assert.match(map, /^lib\/auth.ts: verifyInvoiceState/);
    assert.ok(map.indexOf('tests/auth.test.ts') > 0);
    assert.ok(map.indexOf('src/a.js') === -1 || map.indexOf('tests/auth.test.ts') < map.indexOf('src/a.js'));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('searchCode: ranks files by concept across paths and symbol names', () => {
  const root = project();
  const res = cg.searchCode(root, 'verify user login');
  assert.match(res, /lib\/auth\.ts/);
  assert.match(res, /verifyLogin/);
});

test('codegraph: buildGraph caches results and invalidateGraph clears the cache', () => {
  const root = project();
  const g1 = cg.buildGraph(root, { cache: true });
  const g2 = cg.buildGraph(root, { cache: true });
  assert.strictEqual(g1, g2);
  cg.invalidateGraph(root);
  const g3 = cg.buildGraph(root, { cache: true });
  assert.notStrictEqual(g1, g3);
});

test('tsSymbolReferences: resolves AST-level definitions and usages when TypeScript is available', () => {
  const root = project();
  const g = cg.buildGraph(root);
  const refs = cg.tsSymbolReferences(g, 'verifyLogin');
  if (refs) {
    assert.ok(refs.defined.includes('lib/auth.ts'));
    assert.ok(refs.used.includes('app/login/page.tsx'));
  }
});

test('findReferences & typeCheck: returns exact file:line locations and catches TS diagnostics in-memory', () => {
  const root = project();
  const refs = cg.findReferences(root, 'verifyLogin');
  assert.match(refs, /lib\/auth\.ts:\d+/);
  assert.match(refs, /app\/login\/page\.tsx:\d+/);

  fs.writeFileSync(path.join(root, 'lib', 'broken.ts'), 'export function add(a: number, b: number): number { return a + b; }\nconst x: number = add("bad", 2);\n');
  cg.invalidateGraph(root);
  const diag = cg.typeCheck(root, ['lib/broken.ts']);
  if (!/not installed in this environment/.test(diag)) {
    assert.match(diag, /broken\.ts.*TS\d+:/);
  }
});

test('an agent type check can be stopped while its compiler is still running', { timeout: 8000 }, async () => {
  const root = project();
  const compiler = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc');
  const started = path.join(root, 'compiler-started');
  fs.mkdirSync(path.dirname(compiler), { recursive: true });
  fs.writeFileSync(compiler, "require('node:fs').writeFileSync('compiler-started', String(process.pid)); setTimeout(() => {}, 60000);\n");
  const runs = () => { try { process.kill(Number(fs.readFileSync(started, 'utf8')), 0); return true; } catch { return false; } };
  const stop = new AbortController();
  const check = cg.typeCheckAsync(root, ['lib/auth.ts'], stop.signal);
  const rejected = assert.rejects(check, { name: 'AbortError' });
  try {
    for (let i = 0; !(fs.existsSync(started) && fs.readFileSync(started, 'utf8')) && i < 100; i++) await new Promise((resolve) => setTimeout(resolve, 25));
    assert.ok(runs());
    stop.abort();
    await rejected;
    // Really ended, not only given up: Windows takes a moment, and holds its folder until then.
    for (let i = 0; runs() && i < 100; i++) await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(runs(), false, 'the compiler itself was stopped');
  } finally {
    stop.abort();
    // Not rmSync: it gives up at once when Windows still holds the folder, whatever maxRetries says.
    await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('code_search and impact by name still work right after the repository map (they share the cached graph)', () => {
  const ctxEngine = require('../src/main/context');
  const cg = require('../src/main/codegraph');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-shared-graph-'));
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'auth.js'), 'function verifyLogin() { return true; }\nmodule.exports = { verifyLogin };\n');
  fs.writeFileSync(path.join(dir, 'src', 'app.js'), "const { verifyLogin } = require('./auth');\nverifyLogin();\n");
  ctxEngine.repoMap(dir, 14000, 'fix the login check'); // runs at the start of every request
  assert.match(cg.searchCode(dir, 'verify login'), /src\/auth\.js/);
  assert.match(cg.impactReport(dir, 'verifyLogin'), /defined in src\/auth\.js/);
});

test('graphMap returns touched nodes, edges, blast radius and fallback hubs cleanly', () => {
  const root = project();
  const map = cg.graphMap(root, ['lib/auth.ts']);
  assert.ok(map.totalFiles >= 8);
  const auth = map.nodes.find((n) => n.id === 'lib/auth.ts');
  assert.ok(auth && auth.touched === true, 'touched file is marked');
  assert.ok(map.blastRadius.some((b) => b.id === 'app/login/page.tsx' && b.depth === 1), 'importer appears in blast radius');
  assert.ok(map.edges.some((e) => e.from === 'app/login/page.tsx' && e.to === 'lib/auth.ts'), 'import edge included');

  const idleMap = cg.graphMap(root, []);
  assert.ok(idleMap.nodes.length > 0, 'returns hub nodes when no files are touched');
  assert.equal(idleMap.blastRadius.length, 0);
});

test('codegraph.semanticSearch ranks matching symbols and paths by relevance', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-sem-'));
  try {
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src', 'authToken.js'), 'export function verifyJwtToken() { return true; }\n');
    fs.writeFileSync(path.join(dir, 'src', 'math.js'), 'export function addNumbers(a, b) { return a + b; }\n');
    const hits = cg.semanticSearch(dir, 'jwt token verification');
    assert.ok(hits.length >= 1);
    assert.equal(hits[0].rel, 'src/authToken.js');
    assert.equal(typeof hits[0].inDeg, 'number');

    // Hybrid centrality boost: core module imported by others outranks peripheral mention
    fs.writeFileSync(path.join(dir, 'src', 'core.js'), 'export function dispatchTask() { return 1; }\n');
    fs.writeFileSync(path.join(dir, 'src', 'a.js'), "import { dispatchTask } from './core.js'; export const a = dispatchTask;\n");
    fs.writeFileSync(path.join(dir, 'src', 'b.js'), "import { dispatchTask } from './core.js'; export const b = dispatchTask;\n");
    cg.invalidateGraph(dir);
    const hubHits = cg.semanticSearch(dir, 'dispatchTask');
    assert.equal(hubHits[0].rel, 'src/core.js');
    assert.ok(hubHits[0].inDeg >= 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('codegraph.typeCheck supports .ts extension imports without tsconfig.json', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-ts-ext-'));
  try {
    fs.writeFileSync(path.join(dir, 'events.ts'), 'export type Handler = (x: number) => void;\n');
    fs.writeFileSync(path.join(dir, 'bus.ts'), "import type { Handler } from './events.ts';\nexport const run = (h: Handler) => h(1);\n");
    const out = cg.typeCheck(dir);
    assert.match(out, /No TypeScript errors/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('codegraph.checkAllProblemsAsync detects JSON syntax errors alongside TS/JS checks', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-all-prob-'));
  try {
    fs.writeFileSync(path.join(dir, 'ok.ts'), 'export const x: number = 1;\n');
    fs.writeFileSync(path.join(dir, 'broken.json'), '{\n  "a": 1,\n}\n');
    const out = await cg.checkAllProblemsAsync(dir);
    assert.match(out, /Project diagnostics/);
    assert.match(out, /broken\.json:\d+ — \[json\]/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the links of a project come from the worker in the app: the window does not stand still while they are read', async () => {
  const { spawnSync } = require('node:child_process'), root = project(), data = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-links-'));
  const local = await cg.links(root);
  assert.deepEqual(cg.dependents(local, 'lib/db.ts', 1).map(([f]) => f), ['app/api/users/[id]/route.ts', 'lib/auth.ts']);
  // Every caller inside a run asks for the links; a graph built in the window's own process fails this script.
  const run = spawnSync(process.execPath, ['-e', `
    const m = ${JSON.stringify(path.join(__dirname, '../src/main'))}, cg = require(m + '/codegraph');
    require(m + '/storage-queue').enable(${JSON.stringify(data)}, { dataDir: ${JSON.stringify(data)} });
    const glob = require('fast-glob'), sync = glob.sync; let here = 0; glob.sync = (...a) => { here++; return sync(...a); };
    const { AgentSession } = require(m + '/agent');
    (async () => {
      const run = { cross: { baseline: new Set(), before: [], gen: 0 } };
      await AgentSession.prototype.captureTsBaseline.call({ data: { projectDir: ${JSON.stringify(root)} }, settings: () => ({}) }, run, 'lib/db.ts');
      console.log(JSON.stringify({ here, files: [...run.cross.baseline].sort() })); process.exit(0);
    })();`], { encoding: 'utf8', timeout: 60000, env: { ...process.env, DROPS_USER_DIR: data } });
  const said = JSON.parse(run.stdout.trim().split('\n').at(-1) || '{}');
  assert.equal(said.here, 0, run.stderr);
  assert.ok(said.files.includes('lib/db.ts') && said.files.includes('lib/auth.ts'), JSON.stringify(said));
  for (const dir of [root, data]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});
