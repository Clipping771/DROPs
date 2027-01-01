// @ts-check
// Reliability guards. Kept separate so they can be unit-tested without a model.
//
// Verification guard: only commands that really verify the work count (the project's own
// test/build/type-check/lint commands, known test runners, or running a file that was edited).
// Running `ls` or `echo done` no longer satisfies it, and a failing check must be fixed.
//
// Loop guard: besides identical repeats, it tracks *failure patterns* — the same tool failing on
// the same target (same file, same command family) with different arguments. Progress resets it:
// a successful edit clears command-failure streaks (re-running tests after a fix is legitimate),
// and re-reading a file clears that file's edit-failure streak.

const VERIFY_RE = new RegExp([
  String.raw`\b(npm|pnpm|yarn|bun)\s+(run\s+)?(test|tests|build|lint|typecheck|type-check|check|verify|ci|e2e)\b`,
  String.raw`\bnpx\s+(tsc|vitest|jest|mocha|eslint|playwright|ava|tap)\b`,
  String.raw`\b(tsc|vitest|jest|mocha|eslint|pytest|mypy|pyright|ruff|flake8|tox|nox|rspec|phpunit|pest)\b`,
  String.raw`\bnode\s+--test\b`, String.raw`\b(python3?|py)\s+-m\s+(pytest|unittest|mypy|py_compile|compileall)\b`,
  String.raw`\b(python3?|py)\s+-c\s+.*\b(assert|unittest)\b`,
  String.raw`\bcargo\s+(test|check|build|clippy)\b`, String.raw`\bgo\s+(test|build|vet)\b`,
  String.raw`\bdotnet\s+(build|test)\b`, String.raw`\b(mvn|mvnw|gradle|gradlew)\b.*\b(test|build|verify|check|compile)\b`,
  String.raw`\bmake\s+(test|check|build|all)?\b`, String.raw`\bphp\s+artisan\s+test\b`, String.raw`\bflutter\s+(test|analyze)\b`,
  // A test file run directly: node test.js, python tests/test_cart.py, node cart.test.js
  String.raw`\b(node|tsx|bun|deno\s+run|python3?|py|ruby|php)\s+(?:[\w.-]+/)*(?:tests?|test_\w+|[\w-]+[._-](?:test|spec))\.(?:[cm]?[jt]s|py|rb|php)\b`,
  String.raw`\bdeno\s+(test|check|lint)\b`, String.raw`\bswift\s+(build|test)\b`,
].join('|'), 'i');

const norm = (s) => s.toLowerCase().replace(/\\/g, '/').replace(/\s+/g, ' ').trim();

const SYNTAX_ONLY_RE = /^(?:node\s+(?:--check|-c)\b|python3?\s+-m\s+py_compile\b)\s+[^&|;]+$/i;

// Commands that print, search, list or commit: `echo "npm test"` names a check and runs none.
const TALKS_ONLY = /^(?:echo|printf|write-(?:host|output)|findstr|e?grep|rg|select-string|sls|cat|type|get-(?:content|childitem|command)|ls|dir|head|tail|where(?:-object)?|which|test-path|gh|git(?!\s+bisect\s+run\b))(?:\.exe)?(?=\s|$)/i;
// Asked for its help, version or list of tests, a runner runs none of them.
const INFO_FLAG = /\s--(?:help|version|listtests|list-tests|collect-only)(?=\s|$)/i;

/** The command without the parts that only talk; unchanged when there are none. A pipeline is looked at piece by piece. */
function withoutTalk(cmd) {
  const parts = require('./check-verdict').commandParts(cmd).flatMap((p) => p.text.match(/(?:"[^"]*"|'[^']*'|[^|"']|["'])+/g) || []).map((p) => p.trim());
  const runs = parts.filter((p) => !TALKS_ONLY.test(p) || /\$\(/.test(p) || /\(/.test(p.replace(/"[^"]*"|'[^']*'/g, '')));
  return runs.length === parts.length ? String(cmd) : runs.join(' ; ');
}

function isVerificationCommand(cmd, verifyList = [], editedFiles = []) {
  if (!cmd) return false;
  if (verifyList.some((v) => norm(v) && norm(cmd).startsWith(norm(v)) && !INFO_FLAG.test(cmd))) return true;
  cmd = withoutTalk(cmd);
  let c = norm(cmd);
  if (!INFO_FLAG.test(c) && verifyList.some((v) => c.includes(norm(v)))) return true;
  // Syntax checks say nothing about behaviour, also when several are chained. `node --check index.html` fails for
  // every HTML file, and counted as a failed test.
  if (/\s(?:--check|-c|py_compile)\s/.test(c)) c = c.split(/\s*(?:&&|\|\||;|\n)\s*/).filter((part) => !SYNTAX_ONLY_RE.test(part)).join(' ; ');
  if (!c) return false;
  if (VERIFY_RE.test(INFO_FLAG.test(c) ? c.split(/\s*(?:&&|\|\||;)\s*/).filter((part) => !INFO_FLAG.test(part)).join(' ; ') : c)) return true;
  // Running a file that was just edited (node app.js, python script.py, ./tool.ps1 …)
  return editedFiles.some((f) => {
    const n = norm(f);
    const base = n.split('/').pop();
    const stem = base.replace(/\.[^.]+$/, '');
    return /\b(node|python3?|py|deno|bun|ruby|php|go run|dotnet run|pwsh|powershell)\b/.test(c)
      && (c.includes(n) || c.includes(base) || (stem.length >= 3 && new RegExp(`\\b${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(c)));
  });
}

// What "the same thing" means for failure-pattern detection.
function failureKey(name, input = {}) {
  switch (name) {
    case 'edit_file': case 'multi_edit': case 'write_file': case 'notebook_edit': case 'delete_file': case 'move_file': case 'rename_symbol': case 'read_file':
      return `${name === 'read_file' ? 'read' : 'edit'}:${norm(input.path || '')}`;
    case 'shell': case 'powershell': case 'start_process': {
      // Command family: first two meaningful words, ignoring quotes, flags, numbers and paths.
      // Changing into the folder first is no part of what is done, and another test file is another check.
      const line = norm(input.command || '').replace(/^cd\s+(?:"[^"]+"|'[^']+'|\S+)\s*(?:&&|;)\s*/, '')
        .replace(/^(?:\$\w+\s*=\s*(?:'[^']*'|"[^"]*"|\$?\w+)\s*;\s*)+/, ''); // "$ProgressPreference='SilentlyContinue';" is a setting, not what is done
      const tests = [...new Set(line.match(/[\w./*-]*(?:test|spec)[\w./*-]*\.(?:[cm]?[jt]sx?|py|rb|go)\b/g) || [])].slice(0, 3);
      const words = line.replace(/["'`]/g, ' ').split(/[\s;|&]+/)
        .filter((w) => w && !w.startsWith('-') && !/^\d+$/.test(w) && !w.includes('/') && !w.includes('.'));
      return `shell:${[...words.slice(0, 2), ...tests].join(' ')}`;
    }
    case 'fetch_url': try { const u = new URL(input.url); return `fetch:${u.host}${u.pathname}`; } catch { return `fetch:${input.url}`; }
    case 'grep': return `grep:${norm(input.pattern || '')}`;
    case 'glob': return `glob:${norm(input.pattern || '')}`;
    // A page and its elements: a field that is not found says nothing about opening the page again or reading it.
    case 'browser': case 'app': return `${name}:${input.action || ''}:${norm(String(input.target || input.url || '')).slice(0, 120)}`;
    default: return `${name}`;
  }
}

const EDIT_CALLS = new Set(['edit_file', 'multi_edit', 'apply_patch', 'write_file', 'notebook_edit', 'delete_file', 'move_file', 'rename_symbol']);

function errorSignature(output) {
  const lines = String(output || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /(?:Error|Exception|FAIL|not ok|AssertionError|TypeError|SyntaxError|ReferenceError|error TS\d+)/i.test(l));
  const raw = (lines.slice(0, 3).join(' | ') || String(output || '').slice(0, 200))
    .replace(/\b\d+ms\b/g, 'Nms')
    .replace(/:\d+:\d+/g, ':L:C')
    .replace(/[A-Za-z]:\\[^\s'"]+/g, '<PATH>')
    .replace(/\s+/g, ' ')
    .trim();
  return raw.slice(0, 140);
}

const FAIL_ROW = 10;

// What a failure says, without what differs on every run (times, process numbers): line numbers and counts stay.
const failureText = (output) => String(output || '').replace(/duration_ms[^\n]*/g, '').replace(/\(node:\d+\)|\b\d+(?:\.\d+)?\s*m?s\b|0x[0-9a-f]+|\d{1,2}:\d{2}:\d{2}(?:\.\d+)?/gi, '').replace(/\s+/g, ' ').trim().slice(0, 4000);
const MAX_NEW_FAILURES = 8;

class LoopGuard {
  constructor(limit = 3) {
    this.limit = limit;
    this.failRow = 0; // failed calls in a row, whatever their arguments
    this.lastFailName = '';
    this.calls = [];
    this.fails = new Map();
    this.exactFails = new Map(); // exact call sig -> consecutive failure count
    this.lastExactErr = new Map(); // exact call sig -> last error snippet
    this.lastStopReason = null;
    this.editHistory = new Map();
    this.recentEditSigs = new Map(); // fileKey -> recent edit sigs (detects A -> B -> A circular edits)
    this.totalShellFails = new Map();
    this.seenFailures = new Map(); // shell key -> the different failures it has shown
    this.shellFailsSinceEdit = false;
    this.lastShellErrSig = '';
    this.sameErrStreak = 0;
    this.sigCountsSinceEdit = new Map();
    this.metrics = {
      toolErrors: 0,
      recoveredErrors: 0,
      loopBlocks: 0,
      circularEdits: 0,
      maxSameErrStreak: 0,
    };
  }
  /** Measurable recovery metrics for observability and benchmarking. */
  getMetrics() {
    const { toolErrors, recoveredErrors, loopBlocks, circularEdits, maxSameErrStreak } = this.metrics;
    return {
      toolErrors,
      recoveredErrors,
      recoveryRate: toolErrors > 0 ? Math.round((recoveredErrors / toolErrors) * 1000) / 1000 : 1,
      loopBlocks,
      circularEdits,
      maxSameErrStreak,
    };
  }
  // Returns a reason string when the call must be blocked, else null.
  check(name, input) {
    if (['process_output', 'todo_write'].includes(name)) return null;
    const sig = name + ':' + JSON.stringify(input);
    this.calls.push(sig);
    if (this.calls.length > 200) this.calls.splice(0, this.calls.length - 200);
    let n = 0;
    for (let i = this.calls.length - 1; i >= 0 && this.calls[i] === sig; i--) n++;
    // The same key again and again is how a game is played.
    const limit = name === 'browser' && input?.action === 'press' ? this.limit * 4 : this.limit;
    if (n >= limit) {
      this.metrics.loopBlocks++;
      const ef = this.exactFails.get(sig) || 0;
      if (ef >= this.limit - 1) {
        const lastErr = this.lastExactErr.get(sig);
        this.lastStopReason = `Stopped after \`${name}\` failed ${this.limit} times with the same arguments.${lastErr ? ` Last error: ${lastErr}` : ''}`;
      }
      return `Loop guard: you made this exact call ${n} times in a row with no progress. Stop repeating it — re-read the relevant code, try a different approach, or ask the user.`;
    }
    if (EDIT_CALLS.has(name) && name !== 'delete_file' && (this.editHistory.get(sig) || 0) >= 1 && this.shellFailsSinceEdit) {
      const fileKey = failureKey(name, input);
      const seq = this.recentEditSigs.get(fileKey) || [];
      const isCircular = seq.length >= 2 && seq[seq.length - 1] !== sig && seq.includes(sig);
      if (isCircular) this.metrics.circularEdits++;
      this.metrics.loopBlocks++;
      return isCircular
        ? 'Loop guard: circular debugging detected (oscillating back to an earlier edit that already failed verification). Stop reverting between failed states — re-read the error and diagnose the root cause.'
        : 'Loop guard: you already tried this exact edit earlier and verification still failed. Try a different approach instead of repeating the same change.';
    }
    // Guessing: every call is new, and every one fails (file names that do not exist, one after the other).
    if (this.failRow >= FAIL_ROW * 2 || (this.failRow >= FAIL_ROW && name === this.lastFailName)) {
      this.metrics.loopBlocks++;
      return `Loop guard: the last ${this.failRow} calls all failed. Stop guessing. Look at what is really there (list_dir on "." or glob "**/*"), then use only names you have seen, or tell the user what is missing.`;
    }
    const key = failureKey(name, input);
    if (key.startsWith('shell:') && (this.totalShellFails.get(key) || 0) >= this.limit + 2) {
      this.metrics.loopBlocks++;
      return `Loop guard: \`${key.slice(6)}\` has failed ${this.totalShellFails.get(key)} times across multiple attempts. Re-read the relevant code and error output carefully, or ask the user.`;
    }
    const f = this.fails.get(key) || 0;
    if (f >= this.limit) {
      this.metrics.loopBlocks++;
      // A tool of a server does many different things: hold it back once, then let a changed call through. Blocked for good,
      // a call that was right at last never got its chance.
      if (/^(?:mcp__|browser:|app:)/.test(key)) this.fails.set(key, this.limit - 1);
      const what = key.startsWith('edit:') ? `editing ${input.path} failed ${f} times in a row. Re-read the file with read_file to see its exact current content before editing again`
        : key.startsWith('shell:') ? `\`${key.slice(6)}\` commands failed ${f} times in a row without any code change in between. Read the error output carefully, fix the cause in the code, then run it again — or explain the blocker to the user`
          : `this kind of call failed ${f} times in a row. Change approach`;
      return `Loop guard: ${what}.`;
    }
    const ef = this.exactFails.get(sig) || 0;
    if (ef >= this.limit) {
      this.metrics.loopBlocks++;
      const lastErr = this.lastExactErr.get(sig);
      const reason = `Loop guard: \`${name}\` failed ${ef} times with the exact same arguments. Stopping to avoid an infinite loop.${lastErr ? ` Last error: ${lastErr}` : ''}`;
      this.lastStopReason = reason;
      return reason;
    }
    if (!EDIT_CALLS.has(name) && name !== 'delete_file') {
      const sinceEdit = this.sigCountsSinceEdit.get(sig) || 0;
      if (sinceEdit >= this.limit + 1) {
        this.metrics.loopBlocks++;
        if (sinceEdit >= this.limit + 3) {
          this.lastStopReason = `Stopped after repeating \`${name}\` ${sinceEdit} times since your last edit without making any new changes.`;
        }
        return `Loop guard: you already ran this exact \`${name}\` call ${sinceEdit} times since your last edit without making changes. Stop repeating checks — make the next needed edit or give your final answer now.`;
      }
    }
    return null;
  }
  record(name, input, ok, output = '') {
    if (['process_output', 'todo_write'].includes(name)) return;
    const key = failureKey(name, input);
    const sig = name + ':' + JSON.stringify(input);
    this.failRow = ok ? 0 : this.failRow + 1;
    if (!ok) this.lastFailName = name;
    if (ok) {
      const hadFail = (this.fails.get(key) || 0) > 0 || (key.startsWith('shell:') && (this.totalShellFails.get(key) || 0) > 0);
      if (hadFail) this.metrics.recoveredErrors++;
      this.fails.delete(key);
      this.exactFails.delete(sig);
      this.lastExactErr.delete(sig);
      if (this.lastStopReason && this.lastStopReason.includes(`\`${name}\``)) this.lastStopReason = null;
      // Progress resets related streaks.
      if (key.startsWith('read:')) this.fails.delete('edit:' + key.slice(5));
      if (key.startsWith('edit:')) for (const k of [...this.fails.keys()]) if (k.startsWith('shell:')) this.fails.delete(k);
      if (EDIT_CALLS.has(name)) {
        const sig = name + ':' + JSON.stringify(input);
        this.editHistory.set(sig, (this.editHistory.get(sig) || 0) + 1);
        const seq = this.recentEditSigs.get(key) || [];
        seq.push(sig);
        if (seq.length > 8) seq.shift();
        this.recentEditSigs.set(key, seq);
        // A deleted file starts from nothing: writing the same check script again is no failed edit tried twice.
        if (name === 'delete_file') {
          for (const old of seq) this.editHistory.delete(old);
          this.recentEditSigs.delete(key);
        }
        this.shellFailsSinceEdit = false;
        this.editedSince = new Set(this.exactFails.keys());
        this.sigCountsSinceEdit.clear();
      } else if (name === 'delete_file') {
        this.sigCountsSinceEdit.clear();
      } else {
        this.sigCountsSinceEdit.set(sig, (this.sigCountsSinceEdit.get(sig) || 0) + 1);
      }
      if (key.startsWith('shell:')) {
        this.totalShellFails.delete(key);
        this.shellFailsSinceEdit = false;
        this.lastShellErrSig = '';
        this.sameErrStreak = 0;
      }
    } else {
      this.metrics.toolErrors++;
      // The same check fails with something new after an edit: one fault is fixed and the next one shows. That is progress,
      // not a loop; it was stopped in the middle of the work. A failure seen before counts as before.
      if (key.startsWith('shell:') || key.startsWith('mcp__')) {
        const seen = this.seenFailures.get(key) || new Set(), text = failureText(output);
        // Another call to the same tool that fails for another reason is a step on, not the same mistake again.
        if (text && key.startsWith('mcp__') && seen.size && !seen.has(text) && seen.size <= MAX_NEW_FAILURES) this.fails.delete(key);
        if (text && seen.size && (key.startsWith('shell:') ? !this.shellFailsSinceEdit : this.editedSince?.has(sig)) && !seen.has(text) && seen.size <= MAX_NEW_FAILURES) {
          this.exactFails.delete(sig);
          this.totalShellFails.delete(key);
          if (!key.startsWith('shell:')) this.fails.delete(key);
        }
        if (text) this.seenFailures.set(key, seen.add(text));
      }
      this.fails.set(key, (this.fails.get(key) || 0) + 1);
      const ef = (this.exactFails.get(sig) || 0) + 1;
      this.exactFails.set(sig, ef);
      this.editedSince?.delete(sig);
      const snippet = String(output || '').replace(/\s+/g, ' ').trim().slice(0, 240);
      if (snippet) this.lastExactErr.set(sig, snippet);
      if (ef >= this.limit) {
        this.lastStopReason = `Stopped after \`${name}\` failed ${ef} times with the same arguments.${snippet ? ` Last error: ${snippet}` : ''}`;
      }
      if (key.startsWith('shell:')) {
        this.totalShellFails.set(key, (this.totalShellFails.get(key) || 0) + 1);
        this.shellFailsSinceEdit = true;
        const errSig = errorSignature(output);
        if (errSig && errSig === this.lastShellErrSig) this.sameErrStreak++;
        else { this.lastShellErrSig = errSig; this.sameErrStreak = errSig ? 1 : 0; }
        if (this.sameErrStreak > this.metrics.maxSameErrStreak) this.metrics.maxSameErrStreak = this.sameErrStreak;
      }
    }
  }
  /** True when repeated failures indicate the current model tier is struggling and escalation is warranted. */
  shouldEscalate() {
    if (this.sameErrStreak >= 2) return true;
    for (const n of this.fails.values()) if (n >= 2) return true;
    for (const n of this.totalShellFails.values()) if (n >= 3) return true;
    return false;
  }
  /** Returns a stop-and-report reason when the exact same failing call repeats `limit` (3) times. */
  exactStopReason() {
    return this.lastStopReason;
  }
  /** True when failures exceed safe retry bounds and the agent should stop and report the blocker. */
  shouldStopSafely() {
    if (this.sameErrStreak >= this.limit + 2) return true;
    for (const n of this.fails.values()) if (n >= this.limit + 1) return true;
    for (const n of this.totalShellFails.values()) if (n >= this.limit + 3) return true;
    return false;
  }
  /** Produces a structured Observe -> Diagnose -> Plan -> Modify -> Verify directive for a failing check. */
  recoveryAdvice(key, output, root) {
    const f = this.fails.get(key) || 0;
    if (f < 2 && this.sameErrStreak < 2) return null;
    const frames = projectFrames(output, root);
    const where = frames.length ? ` Inspect these project frames first: ${frames.join(', ')}.` : '';
    const extra = [];
    if (/global\.gc is not a function|Cannot find module|ERR_MODULE_NOT_FOUND/i.test(String(output || ''))) {
      const tsHint = /ERR_MODULE_NOT_FOUND.*\.ts\b/i.test(String(output || ''))
        ? ' Note: in Node native TypeScript (--experimental-strip-types), relative ESM imports must include the .ts extension (e.g. ./bus.ts).'
        : '';
      extra.push(`Runtime assumption error detected — do NOT rely on unavailable runtime flags (e.g., global.gc) or uninstalled modules; test deterministically using public APIs/counters/mocks.${tsHint}`);
    }
    if (this.sameErrStreak >= 2) {
      extra.push(`Unchanged error across ${this.sameErrStreak} verification attempts — previous edits did not alter the failing condition.`);
    }
    return `[DROPs recovery] Failure #${Math.max(f, this.sameErrStreak)} for ${key}.${where}${extra.length ? ' ' + extra.join(' ') : ''} Follow the recovery cycle: (1) Observe the exact error output, (2) Diagnose the root cause (do not guess), (3) Plan an alternative approach different from previous edits, (4) Modify and Verify with the smallest focused check.`;
  }
}

/** Returns true when a shell command invokes git (excluding init/clone/version) outside a git repo. */
function isNonGitRepoCommand(command, isGitRepo) {
  if (isGitRepo) return false;
  const segments = String(command || '').split(/(?:&&|\|\||[;\r\n|])+/).map((s) => s.trim()).filter(Boolean);
  for (const seg of segments) {
    const cleaned = seg
      .replace(/^(?:cd\s+[^&;|]+\s*)$/i, '')
      .replace(/^(?:\$env:[A-Za-z_]\w*\s*=\s*(?:"[^"]*"|'[^']*'|\S+)\s*)+/i, '')
      .replace(/^(?:[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|\S+)\s+)+/, '')
      .trim();
    const m = cleaned.match(/^git(?:\.exe)?\s+([A-Za-z0-9_-]+)/i);
    if (m && !/^(?:init|clone|help|--version|-v|--help)$/i.test(m[1])) return true;
  }
  return false;
}

/** A file a user sees in a web app: pages, components, styles, templates (not tests or config). */
function isUiFile(p) {
  const f = String(p).replace(/\\/g, '/');
  if (/(^|\/)(node_modules|\.next|dist|build)\//.test(f) || /\.(test|spec)\.[jt]sx?$/.test(f)) return false;
  return /\.(tsx|jsx|vue|svelte|astro|html|css|scss)$/.test(f);
}

// ---- Root-cause debugging ----
/**
 * The places in this project's own code where a failure happened, from a stack trace or compiler
 * output (Node/TS stacks, tsc "file(line,col)", Python 'File "x", line n'). Library and runtime frames
 * are skipped. Returns up to five "path:line" strings, innermost first, relative to the project.
 */
function projectFrames(output, root) {
  const text = String(output || '');
  const norm = (p) => String(p).replace(/\\/g, '/');
  // A stack trace names the real path, which can differ from the project path as given: a symlink
  // (macOS /var is /private/var) or a Windows short name (C:\Users\RUNNER~1). Both spellings count.
  const roots = [root];
  try { if (root) roots.push(require('fs').realpathSync.native(root)); } catch { /* not on disk */ }
  const rootsN = [...new Set(roots.filter(Boolean).map((r) => norm(r).replace(/\/+$/, '').toLowerCase()))];
  const out = [];
  const add = (file, line) => {
    let p = norm(file).replace(/^file:\/\/\/?/, '').replace(/^\.\//, '');
    if (/^https?:\/\//i.test(p)) return;
    if (/node_modules|^node:|internal\/|webpack-internal|<anonymous>|\.next\/|site-packages|\/lib\/python/i.test(p)) return;
    if (/^[^/]*:\d/.test(p)) return; // part of a URL (host:port/...), not a file
    const r = rootsN.find((x) => p.toLowerCase().startsWith(x + '/'));
    if (r) p = p.slice(r.length + 1);
    if (/^[a-z]:\//i.test(p) || p.startsWith('/')) return; // outside the project
    const key = `${p}:${line}`;
    if (!out.includes(key)) out.push(key);
  };
  for (const m of text.matchAll(/((?:[a-zA-Z]:)?[\w.@/\\-]+\.(?:m?[jt]sx?|cjs|vue|svelte)):(\d+)(?::\d+)?/g)) add(m[1], m[2]);
  for (const m of text.matchAll(/([\w./\\-]+\.tsx?)\((\d+),\d+\)/g)) add(m[1], m[2]);
  for (const m of text.matchAll(/File "([^"]+)", line (\d+)/g)) add(m[1], m[2]);
  return out.slice(0, 5);
}

/** The engineer's debugging procedure, given when the same check keeps failing. */
const DEBUG_PROTOCOL = "[DROPs debug] This has failed more than once. Stop changing code by guesswork and debug it like an engineer: 1) Reproduce it with the smallest command and read the whole error and stack trace. 2) Open the first frame in this project's code and trace the bad value back to where it is created. 3) Write two or three possible root causes. 4) Test each one with evidence (read the code, print the value, run a focused test) before editing. 5) Fix the root cause, not the line where it surfaced. 6) Add a regression test that fails without the fix. 7) Run the original failing check again.";

// ---- Cross-file regression guard ----
// Diagnostics as printed by codegraph.typeCheck ("file:line — TS2345: msg") or by tsc ("file(l,c): error TS2345: msg").
const DIAG_LS = /^(.+?):(\d+) — (TS\d+): (.*)$/;
const DIAG_TSC = /^(.+?)\((\d+),\d+\): error (TS\d+): (.*)$/;

/** The individual diagnostic lines in a type-check report. */
function diagnosticLines(out) {
  return String(out || '').split(/\r?\n/).map((l) => l.trim()).filter((l) => DIAG_LS.test(l) || DIAG_TSC.test(l));
}

/** A line-number-independent identity for a diagnostic, so code moving up or down is not a "new" error. */
function diagnosticKey(line) {
  const m = DIAG_LS.exec(line) || DIAG_TSC.exec(line);
  if (!m) return line;
  return `${m[1].replace(/\\/g, '/').toLowerCase()}|${m[3]}|${m[4].trim()}`;
}

/** Diagnostics in `after` that were not already present in `before` (counted, so a second copy of an old error is new). */
function newDiagnostics(before, after) {
  const counts = new Map();
  for (const l of before || []) { const k = diagnosticKey(l); counts.set(k, (counts.get(k) || 0) + 1); }
  const fresh = [];
  for (const l of after || []) {
    const k = diagnosticKey(l);
    const n = counts.get(k) || 0;
    if (n > 0) counts.set(k, n - 1);
    else fresh.push(l);
  }
  return fresh;
}

/** Ensures every tool failure gives the model a clear, actionable message and next step. */
function formatActionableToolError(name, input, rawMsg) {
  const base = String(rawMsg || '').trim() || `Tool \`${name}\` failed without details.`;
  if (/Next step:|Re-read|Check the path|Invalid input:/i.test(base)) return base;
  const target = input?.path || input?.to || input?.file || input?.command || '';
  if (/outside the project root/i.test(base)) {
    return `${base} (Next step: use a relative path inside the project root instead of an external path.)`;
  }
  if (/ENOENT|no such file|file not found|cannot find the (file|path)/i.test(base)) {
    return `${base} (Next step: verify the path${target ? ` "${target}"` : ''} with glob or list_dir before retrying.)`;
  }
  if (/EACCES|EPERM|permission denied|access is denied/i.test(base)) {
    return `${base} (Next step: check file permissions or whether another process holds a lock.)`;
  }
  if (/ETIMEDOUT|timed out|timeout/i.test(base) && !base.includes('[DROPs]')) {
    return `${base} (Next step: narrow the scope, increase timeout, or use start_process for long-running servers.)`;
  }
  if (name === 'edit_file' && /not found|no match|did not match/i.test(base)) {
    return `${base} (Next step: call read_file on "${input?.path || 'target'}" to check its exact current lines before editing.)`;
  }
  return base;
}

module.exports = { isVerificationCommand, failureKey, LoopGuard, formatActionableToolError, isUiFile, isNonGitRepoCommand, projectFrames, DEBUG_PROTOCOL, diagnosticLines, diagnosticKey, newDiagnostics };
