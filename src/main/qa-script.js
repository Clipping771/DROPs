// @ts-check
// Checks for work that is no app: a library, a command line tool. QA knew only a browser and HTTP, so for a small module
// with a spec it clicked buttons nobody asked for, and the agent built a server to please it.
const fs = require('fs');
const path = require('path');
const fg = require('fast-glob');

const IGNORE = ['**/node_modules/**', '**/.git/**', '**/.drops/**', '**/dist/**', '**/build/**', '**/coverage/**'];
// One of these says there is an app; of the others, which code without a page uses as well, it takes two.
const APP = /\blocalhost:\d|\bdata-testid\b|\b(?:web ?(?:site|app|page)s?|landing page|browser|pages?(?! (?:numbers?|size|count|of)\b)|buttons?|dashboard|sidebar|navbar|clicks?|clicking|end-?points?|front-?end|screens?|REST API)\b|\b(?:GET|POST|PUT|PATCH|DELETE) \/|(?:^|[\s"'`(])\/(?:login|api|admin|signup|register|dashboard)\b/i;
const MAYBE = /\b(forms?|routes?|servers?|UI|HTML|CSS|HTTP|log(?:s|ged)? in|sign(?:s|ed)? (?:in|up))\b/gi;

// What a spec of code itself names: a source file, a call, a class, a command. "FR-1: deals list" could be anything.
const CODE = /\b[\w-]+\.(?:[cm]?js|py|ts|go|rs|java|cs|rb|php)\b|\b[a-z_]\w*\([^)\n]{0,80}\)|\b(?:exports?|function|class|module|library|command[- ]line|CLI|raises?|throws?|stdout|stderr|exit code)\b/;

/** @returns {'app' | 'js' | 'python' | 'none'} what a check of this spec has to use; none: only a test of the agent itself */
function howToCheck(specText, root) {
  const text = String(specText || '');
  if (APP.test(text) || new Set([...text.matchAll(MAYBE)].map((m) => m[1].toLowerCase().replace(/s$/, ''))).size > 1) return 'app';
  let scripts = {}; try { scripts = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).scripts || {}; } catch { /* none */ }
  const files = projectFiles(root);
  if (scripts.dev || scripts.serve || /vite|next|serve|react|webpack|parcel|electron/i.test(scripts.start || '') || files.some((f) => /\.(?:html|vue|svelte|astro|[jt]sx)$/i.test(f))) return 'app';
  if (!CODE.test(text)) return 'app';
  if (files.some((f) => /\.[cm]?js$/i.test(f))) return 'js';
  if (files.some((f) => /\.py$/i.test(f))) return 'python';
  return files.some((f) => /\.(?:ts|go|rs|java|cs|rb|php|c|cpp)$/i.test(f)) ? 'none' : 'app';
}

/** The spec says in which file the code is, so a check can be written before all files are there. */
const namesFile = (specText) => /\b[\w-]+\.(?:[cm]?js|py)\b/.test(String(specText || '').replace(/\b(?:Node|Next|Vue|React|Express|Three)\.js\b/gi, ''));

function projectFiles(root) {
  try { return fg.sync('**/*', { cwd: root, onlyFiles: true, dot: false, ignore: IGNORE, followSymbolicLinks: false, deep: 5 }).slice(0, 400); } catch { return []; }
}

const HELPERS = {
  js: '`await load("./name.js")` gives what that module of the project exports (CommonJS or ES module), `assert` is node:assert/strict, `cli("file.js", "arg")` runs a script of the project and gives { status, stdout, stderr }. The code runs inside an async function in the project folder',
  python: '`load("name.py")` gives that module of the project, `cli("file.py", "arg")` runs a script of the project and gives .returncode, .stdout, .stderr. Use plain assert statements. The code runs in the project folder',
};

/** The task of the QA engineer for a project without an app. */
function scriptPrompt(how, root) {
  const files = projectFiles(root).filter((f) => /\.(?:[cm]?js|json|py|txt|csv|md)$/i.test(f)).slice(0, 80);
  return {
    system: `You are an independent QA engineer. You have NOT seen the code and you do not trust the developer. The project is code without a web page: a library or a command line tool. From the specification alone, write one check per requirement as a short ${how === 'python' ? 'Python' : 'JavaScript'} script that calls the real code and throws when the requirement is not met. ${HELPERS[how]}. Copy module names, function names, arguments and error texts exactly from the specification; the file names of the project follow it. Test what the requirement says, and the wrong input it says must be refused. Do not test anything the specification does not say, such as the shape of an error object or the order of a list. When the specification leaves something open, accept every reading of it. Each check stands alone and starts no server. It runs in a throwaway copy of the project, so it may write files there; to start without a data file it calls remove("name.json"), which deletes a file of that copy if it exists. Reply with JSON only: [{"id":"FR-1","kind":"script","code":"..."}, ...].`,
    files: `Files of the project: ${files.join(', ') || 'none'}`,
  };
}

const EXERCISES = /\b(?:load|cli)\s*\(/, JUDGES = /\bassert\b|\bthrow\b|\braise\b/;
/** A check that calls nothing or judges nothing would always pass. */
const usable = (c) => c?.kind === 'script' && typeof c.code === 'string' && c.code.length < 8000 && EXERCISES.test(c.code) && JUDGES.test(c.code);

const COPY_MARK = '@copy@';
const NOT_RUN = 'QA-NOT-RUN', PASS = 'QA-PASS';
const JS = (code) => `'use strict';
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const copy = ${JSON.stringify(COPY_MARK)};
if (copy) process.chdir(path.resolve(copy));
const own = require('node:module').createRequire(path.resolve('qa.js'));
const lost = (m) => Object.assign(new Error(m), { lost: true });
// assert.rejects does not look at an error that is thrown at once. A spec says "refused with an error", not which of the two.
const rejects = assert.rejects;
assert.rejects = (what, ...rest) => rejects(typeof what === 'function' ? async () => what() : what, ...rest);
async function load(name) {
  const base = path.resolve(String(name));
  const file = ['', '.js', '.cjs', '.mjs', '/index.js'].map((x) => base + x).find((f) => { try { return fs.statSync(f).isFile(); } catch { return false; } });
  if (!file) throw lost('there is no file ' + name);
  try { return own(file); } catch (e) { if (e.code !== 'ERR_REQUIRE_ESM' && !/Cannot use import statement|Unexpected token 'export'/.test(e.message)) throw e; return import(require('node:url').pathToFileURL(file).href); }
}
const home = fs.realpathSync(process.cwd());
const remove = (name) => {
  const file = path.resolve(String(name)); let up; try { up = fs.realpathSync(path.dirname(file)); } catch { return; }
  if ((up + path.sep).startsWith(fs.realpathSync(require('node:os').tmpdir()) + path.sep) && !(up + path.sep).startsWith(path.resolve(home, '../../..') + path.sep)) return; // its own temp folder: left to the system
  if (!copy || !(up + path.sep).startsWith(home + path.sep) || path.join(up, path.basename(file)) === home) throw lost('a check deletes only files of its own copy of the project, not ' + name);
  fs.rmSync(path.join(up, path.basename(file)), { recursive: true, force: true });
};
const cli = (file, ...args) => require('node:child_process').spawnSync(process.execPath, [String(file), ...args.flat().map(String)], { encoding: 'utf8', timeout: 20000, windowsHide: true });
(async () => {
${code}
})().then(() => { console.log('${PASS}'); process.exit(0); }, (e) => {
  console.log(((e && e.lost) || e instanceof ReferenceError && /qa[\\\\/]/.test(String(e.stack).split('\\n')[1]) ? '${NOT_RUN} ' : 'QA-FAIL ') + String(e && e.message || e)); process.exit(1);
});
`;
const PY = (code) => `import sys, os, shutil, tempfile, subprocess, importlib.util
copy = ${JSON.stringify(COPY_MARK)}
if copy: os.chdir(copy)
sys.path.insert(0, os.getcwd())
sys.dont_write_bytecode = True
class Lost(Exception): pass
home = os.path.realpath(os.getcwd())
def remove(name, *_, **__):
    file = os.path.abspath(str(name)); up = os.path.realpath(os.path.dirname(file)); file = os.path.join(up, os.path.basename(file))
    tmp = os.path.realpath(tempfile.gettempdir()) + os.sep
    if (up + os.sep).startswith(tmp) and not (up + os.sep).startswith(os.path.abspath(os.path.join(home, '..', '..', '..')) + os.sep): return
    if not copy or not (up + os.sep).startswith(home + os.sep) or file == home: raise Lost('a check deletes only files of its own copy of the project, not ' + str(name))
    if os.path.isdir(file) and not os.path.islink(file): shutil.rmtree(file)
    elif os.path.lexists(file): os.remove(file)
def load(name):
    file = name if name.endswith('.py') else name.replace('.', '/') + '.py'
    if not os.path.isfile(file): raise Lost('there is no file ' + file)
    spec = importlib.util.spec_from_file_location(os.path.basename(file)[:-3], os.path.abspath(file)); m = importlib.util.module_from_spec(spec); sys.modules[spec.name] = m; spec.loader.exec_module(m); return m
def cli(file, *args): return subprocess.run([sys.executable, file, *map(str, args)], capture_output=True, text=True, timeout=20)
def check():
${code.split('\n').map((l) => `    ${l}`).join('\n')}
try: check()
except Lost as e: print('${NOT_RUN}', e); sys.exit(1)
except Exception as e: print('QA-FAIL', type(e).__name__, e); sys.exit(1)
print('${PASS}')
`;

const COPY_FILES = 4000, COPY_BYTES = 60e6, LEFT_OUT = new Set(['node_modules', '.git', '.drops', '.venv', 'venv', '__pycache__']);
/**
 * A copy of the project for one check, inside .drops: what the check writes or deletes never touches the user's files, and
 * packages are still found, one folder up. A very large project is checked where it is, and then nothing can be deleted.
 */
function copyProject(root, to) {
  let files = 0, bytes = 0;
  const walk = (from, dest) => {
    fs.mkdirSync(dest, { recursive: true });
    for (const e of fs.readdirSync(from, { withFileTypes: true })) {
      if (LEFT_OUT.has(e.name) || e.isSymbolicLink()) continue;
      const a = path.join(from, e.name), b = path.join(dest, e.name);
      if (e.isDirectory()) walk(a, b);
      else if (e.isFile()) {
        bytes += fs.statSync(a).size;
        if (++files > COPY_FILES || bytes > COPY_BYTES) throw new Error('too large');
        fs.copyFileSync(a, b);
      }
    }
  };
  try { walk(root, to); return true; } catch { try { fs.rmSync(to, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch { fs.promises.rm(to, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }).catch(() => {}); } return false; }
}

/** A check deletes with `remove`, whatever it was written with: that one looks where the file really lies. */
const safeDeletes = (code, python) => (python
  ? code.replace(/\b(?:os\.(?:remove|unlink)|shutil\.rmtree)\s*\(/g, 'remove(')
  : code.replace(/\b(?:fs\.(?:promises\.)?|fsp\.)(?:rmSync|unlinkSync|rm|unlink)\s*\(/g, 'remove('));

/** Writes the script beside DROPs' own files in the project. @returns {{ command: string, remove: () => void }} */
function prepare(root, id, code, how) {
  const python = how === 'python', dir = path.join(root, '.drops', 'qa'), name = `${String(id).replace(/[^\w-]/g, '_')}-${process.pid}-${Date.now().toString(36)}.${python ? 'py' : 'cjs'}`;
  const made = [path.join(root, '.drops'), dir].filter((d) => !fs.existsSync(d));
  fs.mkdirSync(dir, { recursive: true });
  if (fs.lstatSync(path.join(root, '.drops')).isSymbolicLink() || fs.lstatSync(dir).isSymbolicLink()) throw new Error('.drops is a link');
  const file = path.join(dir, name);
  const copy = file.replace(/\.\w+$/, '');
  const copied = copyProject(root, copy);
  fs.writeFileSync(file, (python ? PY : JS)(safeDeletes(code, python)).replace(JSON.stringify(COPY_MARK), () => JSON.stringify(copied ? `.drops/qa/${path.basename(copy)}` : '')));
  return {
    command: `${python ? 'python' : 'node'} .drops/qa/${name}`,
    remove: () => {
      fs.rmSync(file, { force: true });
      const cleanMade = () => { for (const d of made.reverse()) try { fs.rmdirSync(d); } catch { /* used by something else now */ } };
      try { fs.rmSync(copy, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); cleanMade(); }
      catch { return fs.promises.rm(copy, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }).then(cleanMade, () => {}); }
    },
  };
}

module.exports = { namesFile, safeDeletes, howToCheck, projectFiles, scriptPrompt, usable, prepare, NOT_RUN, PASS };
