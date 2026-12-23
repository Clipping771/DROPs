// Context engine: project profile, repository map, and conversation compaction.
const fs = require('fs');
const path = require('path');
const fg = require('fast-glob');
const { execFileSync } = require('child_process');
const { IGNORE } = require('./tools');

const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
const exists = (p) => fs.existsSync(p);

/** The branch of the repository around a folder, read from .git/HEAD: this runs on every model step, a git process each time does not. */
function gitBranch(root) {
  for (let dir = path.resolve(root); ; dir = path.dirname(dir)) {
    let git = path.join(dir, '.git');
    if (exists(git)) {
      const link = /^gitdir:\s*(.+?)\s*$/m.exec(read(git) || ''); // a worktree or submodule: a file that names the folder
      if (link) git = path.resolve(dir, link[1]);
      const head = (read(path.join(git, 'HEAD')) || '').trim();
      const branch = /^ref: refs\/heads\/(.+)$/.exec(head)?.[1];
      if (branch && branch !== '.invalid') return branch;
      if (/^[0-9a-f]{40,64}$/.test(head)) return 'HEAD';
      // Another storage format, or a damaged folder: git itself decides.
      return execFileSync('git', ['-C', root, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8', windowsHide: true, timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'], env: require('./shell').scrubEnv() }).trim();
    }
    if (path.dirname(dir) === dir) throw new Error('not a git repository');
  }
}

// ---------- project profile ----------
function projectProfile(root) {
  const lines = [];
  const verify = [];
  const pkg = read(path.join(root, 'package.json'));
  if (pkg) {
    try {
      const j = JSON.parse(pkg);
      const pm = exists(path.join(root, 'pnpm-lock.yaml')) ? 'pnpm' : exists(path.join(root, 'yarn.lock')) ? 'yarn' : exists(path.join(root, 'bun.lockb')) || exists(path.join(root, 'bun.lock')) ? 'bun' : 'npm';
      const deps = Object.keys({ ...j.dependencies, ...j.devDependencies });
      const fw = ['next', 'react', 'vue', 'svelte', '@angular/core', 'electron', 'express', 'fastify', 'nestjs', 'vite', 'typescript', 'jest', 'vitest', 'mocha', 'playwright', 'tailwindcss', 'prisma'].filter((d) => deps.includes(d) || deps.includes('@nestjs/core') && d === 'nestjs');
      lines.push(`- Node.js project "${j.name || ''}" (package manager: ${pm})${fw.length ? `; uses ${fw.join(', ')}` : ''}`);
      const scripts = j.scripts || {};
      const names = Object.keys(scripts);
      if (names.length) lines.push(`- package.json scripts: ${names.join(', ')}`);
      for (const s of ['typecheck', 'lint', 'test', 'build']) if (scripts[s]) verify.push(`${pm} run ${s}`);
      if (!scripts.typecheck && deps.includes('typescript') && exists(path.join(root, 'tsconfig.json'))) verify.push('npx tsc --noEmit');
    } catch { /* bad json */ }
  }
  if (exists(path.join(root, 'pyproject.toml')) || exists(path.join(root, 'requirements.txt')) || exists(path.join(root, 'setup.py'))) {
    lines.push('- Python project' + (exists(path.join(root, 'pyproject.toml')) ? ' (pyproject.toml)' : ''));
    if (exists(path.join(root, 'tests')) || exists(path.join(root, 'pytest.ini'))) verify.push('python -m pytest -q');
  }
  if (exists(path.join(root, 'Cargo.toml'))) { lines.push('- Rust project (Cargo)'); verify.push('cargo check', 'cargo test'); }
  if (exists(path.join(root, 'go.mod'))) { lines.push('- Go module'); verify.push('go build ./...', 'go test ./...'); }
  // suppressErrors: an unreadable folder (e.g. /tmp/snap-private-tmp) must not crash the request.
  const sln = fg.sync(['*.sln', '*.csproj', '*/*.csproj'], { cwd: root, deep: 2, suppressErrors: true });
  if (sln.length) { lines.push(`- .NET project (${sln.slice(0, 3).join(', ')})`); verify.push('dotnet build', 'dotnet test'); }
  if (exists(path.join(root, 'Makefile'))) lines.push('- Has a Makefile');
  if (exists(path.join(root, 'Dockerfile'))) lines.push('- Has a Dockerfile');
  let git = '';
  try {
    git = gitBranch(root);
    lines.push(`- Git repository, branch \`${git}\``);
  } catch { lines.push('- Not a git repository (DROPs checkpoints still protect your files)'); }
  return { text: lines.join('\n'), verify: [...new Set(verify)], branch: git };
}

// ---------- repository map ----------
const SYMBOL_RES = {
  js: [/^\s*export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|class|const|let|interface|type|enum)\s+([A-Za-z_$][\w$]*)/, /^\s*(?:async\s+)?function\*?\s+([A-Za-z_$][\w$]*)\s*\(/, /^\s*class\s+([A-Za-z_$][\w$]*)/, /^(?:module\.)?exports\.([A-Za-z_$][\w$]*)\s*=/],
  py: [/^(?:async\s+)?def\s+([A-Za-z_]\w*)/, /^class\s+([A-Za-z_]\w*)/],
  go: [/^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/, /^type\s+([A-Za-z_]\w*)/],
  rs: [/^\s*pub\s+(?:async\s+)?fn\s+([A-Za-z_]\w*)/, /^\s*(?:pub\s+)?(?:struct|enum|trait)\s+([A-Za-z_]\w*)/],
  cs: [/^\s*(?:public|internal)\s+(?:static\s+|sealed\s+|abstract\s+|partial\s+)*(?:class|interface|record|struct|enum)\s+([A-Za-z_]\w*)/],
  java: [/^\s*public\s+(?:final\s+|abstract\s+)*(?:class|interface|enum|record)\s+([A-Za-z_]\w*)/],
};
const EXT = { '.js': 'js', '.jsx': 'js', '.ts': 'js', '.tsx': 'js', '.mjs': 'js', '.cjs': 'js', '.vue': 'js', '.svelte': 'js', '.py': 'py', '.go': 'go', '.rs': 'rs', '.cs': 'cs', '.java': 'java', '.kt': 'java' };

// The map is rebuilt for every request (and on each model switch): keep the file list for a few
// seconds, each file's symbols until it changes, and the import graph until any source file changes.
const listCache = new Map(); // root -> { at, entries }
const symCache = new Map(); // abs -> { stamp, syms, imports }
const graphCache = new Map(); // root -> { stamp, graph }
function listEntries(root) {
  const hit = listCache.get(root);
  if (hit && Date.now() - hit.at < 5000) return hit.entries;
  const entries = fg.sync('**/*', { cwd: root, ignore: [...IGNORE, '**/*.min.*', '**/*.lock', '**/package-lock.json', '**/*.map', '**/coverage/**'], onlyFiles: true, followSymbolicLinks: false, dot: false, stats: true, suppressErrors: true, deep: 10 });
  listCache.set(root, { at: Date.now(), entries });
  if (listCache.size > 20) listCache.delete(listCache.keys().next().value);
  return entries;
}
function inspectSource(abs, lang, stats) {
  const stamp = `${stats?.mtimeMs}:${stats?.size}`;
  const hit = symCache.get(abs);
  if (hit && stats && hit.stamp === stamp) return hit;
  const syms = [];
  let imports = [];
  if ((stats?.size ?? fs.statSync(abs).size) < 300_000) {
    const text = fs.readFileSync(abs, 'utf8');
    if (lang === 'js' || lang === 'py') imports = require('./codegraph').importsOf(text, abs);
    const seen = new Set();
    for (const line of text.split('\n')) {
      for (const re of SYMBOL_RES[lang]) {
        const m = line.match(re);
        if (m && !seen.has(m[1])) { seen.add(m[1]); syms.push(m[1]); break; }
      }
      if (syms.length >= 14) { syms.push('…'); break; }
    }
  }
  if (symCache.size > 20000) symCache.clear();
  const result = { stamp, syms, imports };
  symCache.set(abs, result);
  return result;
}
function cachedGraph(root, entries) {
  if (entries.length >= 4000) return require('./codegraph').getCachedGraph(root);
  let h = 2166136261;
  for (const e of entries) {
    const s = `${e.path}:${e.stats?.mtimeMs || 0}:${e.stats?.size || 0}`;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  }
  const stamp = `${entries.length}:${(h >>> 0).toString(36)}`;
  const hit = graphCache.get(root);
  if (hit && hit.stamp === stamp) return hit.graph;
  // Keep only the edges the map needs. The graph itself is shared (codegraph caches it for impact and
  // code_search, which need every file's text), so it must not be changed here.
  const full = require('./codegraph').buildGraph(root, { cache: true });
  const graph = { imports: full.imports, importedBy: full.importedBy };
  graphCache.set(root, { stamp, graph });
  if (graphCache.size > 5) graphCache.delete(graphCache.keys().next().value);
  return graph;
}

function repoMap(root, budget = 14000, query = '') {
  let entries = [];
  try { entries = [...listEntries(root)]; } catch { return ''; }
  const total = entries.length;
  const queryText = String(query || '').replace(/\\/g, '/').toLowerCase();
  const terms = (value) => value.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().match(/[a-z0-9]{3,}/g) || [];
  const ordinary = new Set(['the', 'and', 'for', 'with', 'fix', 'bug', 'how', 'this', 'that', 'when', 'where', 'please', 'refactor', 'implement', 'across']);
  const kw = new Set(terms(String(query || '')).filter((word) => !ordinary.has(word)).slice(0, 60));
  const identifiers = new Set(queryText.match(/[a-z0-9_]{3,}/g) || []);
  const score = new Map();
  const matches = new Map();
  for (const entry of entries) {
    const file = entry.path.replace(/\\/g, '/');
    const low = file.toLowerCase();
    const fileTerms = new Set(terms(file));
    let direct = file.includes('/') && queryText.includes(low) ? 450 : 0;
    for (const word of kw) if (low.includes(word) || fileTerms.has(word)) direct += 70;
    matches.set(entry, direct);
    const source = /^(src|lib|app)\//i.test(low) || !low.includes('/');
    const secondary = /^(tests?|__tests__|bench|docs|examples)\//i.test(low);
    score.set(entry, direct + (source ? 20 : 0) - (secondary ? 15 : 0));
  }
  const sortByScore = (a, b) => score.get(b) - score.get(a) || (b.stats?.mtimeMs || 0) - (a.stats?.mtimeMs || 0) || a.path.localeCompare(b.path);
  entries.sort(sortByScore);
  // Inspect a bounded sample on cold starts. On large trees, rotate through directories so that
  // one large package cannot consume all symbol lookups.
  const sampledImports = new Map();
  if (kw.size) {
    const sourceEntries = entries.filter((entry) => EXT[path.extname(entry.path).toLowerCase()]);
    const priority = sourceEntries.filter((entry) => matches.get(entry) > 0).slice(0, 300);
    const remainder = new Map();
    for (const entry of sourceEntries) {
      const folder = path.posix.dirname(entry.path.replace(/\\/g, '/'));
      if (!remainder.has(folder)) remainder.set(folder, []);
      remainder.get(folder).push(entry);
    }
    const sample = new Set(priority);
    let groups = [...remainder.values()];
    for (let i = 0; sample.size < 700 && groups.length; i++) {
      groups = groups.filter((files) => files.length > i);
      for (const files of groups) {
        sample.add(files[i]);
        if (sample.size >= 700) break;
      }
    }
    for (const entry of sample) {
      const file = entry.path;
      try {
        const { syms, imports } = inspectSource(path.join(root, file), EXT[path.extname(file).toLowerCase()], entry.stats);
        if (total >= 4000 && imports.length) sampledImports.set(file.replace(/\\/g, '/'), imports);
        const symbolScore = Math.max(0, ...syms.map((name) => {
          const words = new Set(terms(name).filter((word) => kw.has(word)));
          return identifiers.has(name.toLowerCase()) && words.size ? 240 : words.size * 48;
        }));
        matches.set(entry, matches.get(entry) + symbolScore);
        score.set(entry, score.get(entry) + symbolScore);
      } catch { /* unreadable file */ }
    }
  }
  const related = new Map();
  if ([...matches.values()].some(Boolean)) {
    try {
      const g = cachedGraph(root, entries);
      const anchors = new Set(entries.filter((e) => matches.get(e) > 0).sort(sortByScore).slice(0, 16)
        .map(({ path: file }) => file.replace(/\\/g, '/')));
      const addCaller = (file) => {
        const test = /(?:^|\/)(?:tests?|__tests__|spec)\/|\.(?:test|spec)\./i.test(file);
        related.set(file, Math.max(test ? 66 : 46, related.get(file) || 0));
      };
      if (g) {
        for (const file of anchors) {
          for (const d of g.imports.get(file) || []) related.set(d, Math.max(36, related.get(d) || 0));
          for (const d of g.importedBy.get(file) || []) addCaller(d);
        }
      } else if (sampledImports.size) {
        // A cold large repository still contributes dependency context within the symbol scan budget.
        const paths = new Set(entries.map((entry) => entry.path.replace(/\\/g, '/')));
        const { resolveImport } = require('./codegraph');
        for (const [file, specs] of sampledImports) {
          for (const spec of specs) {
            const dep = resolveImport(spec, file, paths, root);
            if (!dep) continue;
            if (anchors.has(file)) related.set(dep, Math.max(36, related.get(dep) || 0));
            if (anchors.has(dep)) addCaller(file);
          }
        }
      }
    } catch { /* the map still works without the graph */ }
  }
  for (const entry of entries) score.set(entry, score.get(entry) + (related.get(entry.path.replace(/\\/g, '/')) || 0));
  entries.sort(sortByScore);
  const out = [];
  let used = 0;
  for (const e of entries) {
    const f = e.path;
    if (used + f.length + (out.length ? 1 : 0) > budget) break;
    const lang = EXT[path.extname(f).toLowerCase()];
    let syms = [];
    if (lang) {
      try { syms = inspectSource(path.join(root, f), lang, e.stats).syms; } catch { /* unreadable */ }
    }
    let line = syms.length ? `${f}: ${syms.join(', ')}` : f;
    if (used + line.length + (out.length ? 1 : 0) > budget) line = f;
    used += line.length + (out.length ? 1 : 0);
    out.push(line);
  }
  const notice = `… (${total} files total; map truncated — use glob/grep)`;
  if (out.length < total && used + notice.length + (out.length ? 1 : 0) <= budget) out.push(notice);
  return out.join('\n');
}

// ---------- compaction ----------
// Renders messages as plain text for the summarizer (avoids tool pairing rules).
function transcriptText(messages, limit = 400_000) {
  const { redact } = require('./shell');
  const parts = [];
  for (const m of messages) {
    const blocks = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content || [];
    for (const b of blocks) {
      if (b.type === 'text') parts.push(`${m.role.toUpperCase()}: ${redact(b.text).text}`);
      else if (b.type === 'tool_use') parts.push(`ASSISTANT called ${b.name}(${redact(JSON.stringify(b.input).slice(0, 2400)).text})`);
      else if (b.type === 'tool_result') {
        const t = typeof b.content === 'string' ? b.content : (b.content || []).map((c) => c.text || '').join('\n');
        parts.push(`TOOL RESULT${b.is_error ? ' (error)' : ''}: ${redact(t.length > 4000 ? `${t.slice(0, 2000)}\n…\n${t.slice(-2000)}` : t).text}`); // errors stand at the end
      } else if (b.type === 'image') parts.push(`${m.role.toUpperCase()}: [image]`);
    }
  }
  let s = parts.join('\n');
  if (s.length > limit) s = '…(earliest part omitted)…\n' + s.slice(-limit);
  return s;
}

const SUMMARY_SYSTEM = `You compress a coding session so the agent can continue seamlessly with a much shorter context. Write a dense, factual handoff in Markdown with these sections:
## Goal — what the user wants overall, including constraints and preferences they stated.
## Done so far — concrete changes made (files, functions), commands run and their results.
## Current state — what works, what is broken, failing tests/errors verbatim if relevant.
## Key facts — architecture notes, file paths, APIs, decisions and their reasons the agent must remember.
## Next steps — the remaining plan.
Be specific (paths, names, numbers). No pleasantries.`;

/**
 * Shortens tool results in place, oldest first, until about `tokens` are saved. Needs no model. The newest messages
 * keep much more, so the running step still has what it just read. Returns the tokens saved.
 */
function trimToolResults(messages, tokens) {
  const want = tokens * 4;
  let saved = 0;
  const cut = (text, keep) => {
    if (text.length <= keep + 200) return text;
    const next = `${text.slice(0, Math.floor(keep * 0.7))}\n… [shortened to fit the model's context; run or read it again if you need it] …\n${text.slice(-Math.floor(keep * 0.3))}`;
    saved += text.length - next.length;
    return next;
  };
  const pass = (list, keep) => {
    for (const m of list) for (const b of Array.isArray(m.content) ? m.content : []) {
      if (saved >= want) return;
      if (b.type !== 'tool_result') continue;
      if (typeof b.content === 'string') b.content = cut(b.content, keep);
      else for (const part of b.content || []) if (part.type === 'text') part.text = cut(part.text, keep);
    }
  };
  pass(messages.slice(0, -4), 500);
  pass(messages, 4000);
  return Math.round(saved / 4);
}

module.exports = { trimToolResults, projectProfile, gitBranch, repoMap, transcriptText, SUMMARY_SYSTEM };
