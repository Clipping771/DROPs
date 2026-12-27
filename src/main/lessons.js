// @ts-check
// Lessons v3: Scoped, conflict-aware, expiring, attributed self-learning + Diff-Taste distillation.
const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX_LESSONS = 80;
const MAX_TEXT = 500;
const PROMPT_BUDGET = 3500;
const TASTE_BUDGET = 800;
const TOOL_MISSING_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const NEGATION_RE = /\b(do not|don't|never|avoid|not|no|stop|without|skip|instead of|na|korbe na|korba na)\b/i;

function file() {
  const brand = require('./brand');
  if (brand.env('LESSONS_FILE')) return brand.env('LESSONS_FILE');
  if (process.env.NODE_TEST_CONTEXT) return path.join(os.tmpdir(), `drops-lessons-test-${process.pid}.json`);
  return path.join(brand.homeDir(), 'lessons.json');
}

function loadStore() {
  try {
    const f = file();
    if (!fs.existsSync(f)) return { version: 3, lessons: [], taste: {} };
    const data = require('./store').readJsonWithBackup(f, { version: 3, lessons: [], taste: {} });
    const lessons = Array.isArray(data?.lessons) ? data.lessons.filter((l) => l && typeof l.text === 'string') : [];
    const taste = data?.taste && typeof data.taste === 'object' && !Array.isArray(data.taste) ? data.taste : {};
    return { version: 3, lessons, taste };
  } catch {
    return { version: 3, lessons: [], taste: {} };
  }
}

function load() {
  return loadStore().lessons;
}

function clearHistory() {
  const target = file();
  fs.rmSync(`${target}.bak`, { force: true });
  fs.rmSync(target, { force: true });
}

function saveStore(lessons, taste) {
  const curTaste = taste !== undefined ? taste : loadStore().taste;
  require('./store').writeJson(file(), { version: 3, lessons, taste: curTaste || {} }, { pretty: true, backup: true });
}

function polarityOf(text) {
  return NEGATION_RE.test(String(text || '')) ? -1 : 1;
}

function keyOf(text) {
  const stop = new Set(['the', 'a', 'an', 'to', 'of', 'in', 'and', 'or', 'is', 'are', 'it', 'for', 'on', 'with', 'use', 'do', 'not', 'be', 'when', 'before', 'instead', 'that', 'this', 'never', 'avoid', 'always']);
  return [...new Set(String(text).toLowerCase().replace(/[^\p{L}\p{M}\p{N}_\-\s]/gu, ' ').split(/\s+/).filter((w) => w.length > 2 && !stop.has(w)))].sort();
}

function overlapRatio(a, b) {
  const A = new Set(a), B = new Set(b);
  if (!A.size || !B.size) return 0;
  let both = 0;
  for (const w of A) if (B.has(w)) both++;
  return both / Math.min(A.size, B.size);
}

/**
 * True only when two lessons share >= 70% keywords AND have matching polarity
 * (never merges opposite-meaning rules like "use X" vs "do not use X").
 */
function similar(a, b, textA = '', textB = '') {
  if (textA && textB && polarityOf(textA) !== polarityOf(textB)) return false;
  return overlapRatio(a, b) >= 0.7;
}

function isConflicting(textA, textB) {
  if (polarityOf(textA) === polarityOf(textB)) return false;
  return overlapRatio(keyOf(textA), keyOf(textB)) >= 0.6;
}

/** @type {Array<[string, RegExp]>} */
const STACK_PATTERNS = [
  ['typescript', /\b(ts|tsc|tsconfig|typescript|\.tsx?)\b/i],
  ['node', /\b(node|npm|npx|package\.json|commonjs|esm)\b/i],
  ['electron', /\b(electron|ipc|preload|browserwindow|asar)\b/i],
  ['python', /\b(python|pytest|pip|venv|pyproject|\.py)\b/i],
  ['rust', /\b(rust|cargo|rustc|\.rs)\b/i],
  ['go', /\b(golang|go test|go\.mod|\.go)\b/i],
  ['docker', /\b(docker|container|sandbox|fuser|apt-get)\b/i],
  ['git', /\b(git|worktree|branch|commit|rebase|diff)\b/i],
  ['browser', /\b(playwright|chromium|browser|dom|css|html)\b/i],
  ['win32', /\b(windows|win32|powershell|cmd|conpty|icacls|ntfs|cp1252|utf-8)\b/i],
];

function extractTags(text, context = '') {
  const combined = `${text || ''} ${context || ''}`;
  const tags = [];
  for (const [tag, re] of STACK_PATTERNS) {
    if (re.test(combined)) tags.push(tag);
  }
  return tags;
}

function detectProjectTags(projectDir) {
  const tags = new Set();
  if (process.platform === 'win32') tags.add('win32');
  if (!projectDir || !fs.existsSync(projectDir)) return tags;
  try {
    if (fs.existsSync(path.join(projectDir, 'package.json'))) {
      tags.add('node');
      const pkg = fs.readFileSync(path.join(projectDir, 'package.json'), 'utf8');
      if (/electron/i.test(pkg)) tags.add('electron');
      if (/typescript/i.test(pkg)) tags.add('typescript');
      if (/playwright/i.test(pkg)) tags.add('browser');
    }
    if (fs.existsSync(path.join(projectDir, 'tsconfig.json'))) tags.add('typescript');
    if (fs.existsSync(path.join(projectDir, 'pyproject.toml')) || fs.existsSync(path.join(projectDir, 'requirements.txt'))) tags.add('python');
    if (fs.existsSync(path.join(projectDir, 'Cargo.toml'))) tags.add('rust');
    if (fs.existsSync(path.join(projectDir, 'go.mod'))) tags.add('go');
    if (fs.existsSync(path.join(projectDir, '.git'))) tags.add('git');
  } catch { /* best-effort */ }
  return tags;
}

const score = (l) => {
  if (l.pinned) return 1000 + (l.helpedCount || 0);
  const helped = l.helpedCount || 0;
  const ignored = l.ignoredCount || 0;
  // What the user said outranks what DROPs noticed by itself, however often it was noticed.
  const own = l.source === 'user' ? 100 : 0;
  const ageDays = Math.max(0, (Date.now() - (l.last || 0)) / 86_400_000);
  const decay = Math.max(0, 30 - ageDays) / 10;
  const utilityBoost = (helped - ignored) * 2.0;
  return (l.count || 1) * 2 + (l.source === 'agent' || l.source === 'user' ? 1 : 0) + utilityBoost + decay + own;
};

/**
 * Record a lesson with polarity-safe merge, conflict detection, scoping, and optional expiry.
 * @param {string} text
 * @param {string} [source]
 * @param {string} [context]
 * @param {{ scope?: 'global'|'project'|'language', projectDir?: string, pinned?: boolean, expiresAt?: number|null }} [opts]
 */
function add(text, source = 'agent', context = '', opts = {}) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
  if (clean.length < 12) throw new Error('A lesson needs a short, specific sentence (what to do or avoid, and when).');
  return require('./store').withFileLockSync(file(), () => {
    const storeState = loadStore();
    const lessons = storeState.lessons;
    const key = keyOf(clean);
    const now = Date.now();
    const newTags = extractTags(clean, context);
    const scope = opts.scope || (opts.projectDir ? 'project' : (newTags.length ? 'language' : 'global'));
    const expiresAt = opts.expiresAt !== undefined
      ? opts.expiresAt
      : (source === 'auto' && /is not installed in the/i.test(clean) ? now + TOOL_MISSING_TTL_MS : null);

    const home = scope === 'project' ? opts.projectDir || '' : '';
    let hit = lessons.find((l) => (!opts.projectDir || !l.projectDir || l.projectDir === opts.projectDir) && (l.text === clean || similar(keyOf(l.text), key, l.text, clean)));
    // Opposite rules on one topic: the newer one counts, but only where both apply, only once it is in use itself, and
    // what DROPs noticed never outranks what the user said or pinned.
    const fromUser = source === 'user' || opts.pinned || hit?.source === 'user' || hit?.pinned;
    const inUse = source !== 'auto' || !!hit;
    let overruled = '';
    for (const existing of lessons) {
      if (existing === hit || existing.disabled || !isConflicting(existing.text, clean)) continue;
      const theirs = existing.scope === 'project' ? existing.projectDir || '' : '';
      if (home && theirs && home !== theirs) continue;
      if (!fromUser && (existing.source === 'user' || existing.pinned)) { overruled = existing.text; continue; }
      if (!inUse) continue;
      // A rule for one project is an exception to the general rule there, and changes nothing elsewhere.
      if (home && !theirs) { existing.exceptIn = [...new Set([...(existing.exceptIn || []), home])]; continue; }
      existing.disabled = true;
      existing.conflictNote = `Superseded by: ${clean.slice(0, 100)}`;
    }
    // Switched off by the user in Settings: noticing the same thing again does not switch it on.
    const keepOff = hit?.disabled && !hit.conflictNote && source !== 'user';
    if (hit) {
      hit.count = (hit.count || 1) + 1;
      hit.last = now;
      hit.disabled = !!keepOff || !!overruled;
      if (overruled) hit.conflictNote = `The user said: ${overruled.slice(0, 100)}`;
      else if (!keepOff) delete hit.conflictNote;
      if (expiresAt) hit.expiresAt = expiresAt;
      hit.tags = [...new Set([...(Array.isArray(hit.tags) ? hit.tags : []), ...newTags])];
      if ((source === 'agent' || source === 'user') && hit.source === 'auto') { hit.text = clean; hit.source = source; }
    } else {
      hit = {
        text: clean,
        source,
        scope,
        projectDir: opts.projectDir || '',
        pinned: Boolean(opts.pinned),
        disabled: !!overruled,
        ...(overruled ? { conflictNote: `The user said: ${overruled.slice(0, 100)}` } : {}),
        expiresAt,
        context: String(context || '').slice(0, 80),
        tags: newTags,
        count: 1,
        helpedCount: 0,
        ignoredCount: 0,
        first: now,
        last: now,
      };
      lessons.push(hit);
    }
    lessons.sort((a, b) => score(b) - score(a));
    saveStore(lessons.slice(0, MAX_LESSONS), storeState.taste);
    return hit;
  });
}

const isExpired = (l, now = Date.now()) => Boolean(l.expiresAt && now > l.expiresAt);
const isActive = (l, now = Date.now()) => !l.disabled && !isExpired(l, now) && (l.source === 'agent' || l.source === 'user' || (l.count || 1) >= 2);

function list() {
  const now = Date.now();
  return load().sort((a, b) => score(b) - score(a)).map((l) => ({
    ...l,
    expired: isExpired(l, now),
    active: isActive(l, now),
    lowUtility: (l.ignoredCount || 0) >= 5 && (l.helpedCount || 0) === 0,
  }));
}

function remove(text) {
  return require('./store').withFileLockSync(file(), () => {
    const storeState = loadStore();
    const lessons = storeState.lessons;
    const i = lessons.findIndex((l) => l.text === text);
    if (i >= 0) { lessons.splice(i, 1); saveStore(lessons, storeState.taste); }
    return list();
  });
}

function togglePin(text) {
  return require('./store').withFileLockSync(file(), () => {
    const storeState = loadStore();
    const hit = storeState.lessons.find((l) => l.text === text);
    if (hit) { hit.pinned = !hit.pinned; saveStore(storeState.lessons, storeState.taste); }
    return list();
  });
}

function toggleDisable(text) {
  return require('./store').withFileLockSync(file(), () => {
    const storeState = loadStore();
    const hit = storeState.lessons.find((l) => l.text === text);
    if (hit) { hit.disabled = !hit.disabled; saveStore(storeState.lessons, storeState.taste); }
    return list();
  });
}

function exportLessons() {
  return JSON.stringify(loadStore(), null, 2);
}

function importLessons(rawJson) {
  const parsed = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;
  const incoming = Array.isArray(parsed?.lessons) ? parsed.lessons : [];
  let added = 0;
  for (const l of incoming) {
    if (l?.text && String(l.text).trim().length >= 12) {
      add(l.text, l.source || 'user', l.context || 'import', { scope: l.scope, projectDir: l.projectDir, pinned: l.pinned });
      added += 1;
    }
  }
  return { added, list: list() };
}

/**
 * Per-lesson attribution: when a turn fails, only blame lessons whose tags/keywords
 * overlap with the failed tool/error context instead of blaming every injected lesson.
 */
function recordOutcome(injectedTexts, { helped = true, errorText = '', usedTools = [] } = {}) {
  const listTexts = Array.isArray(injectedTexts) ? injectedTexts.filter(Boolean) : [];
  if (!listTexts.length) return;
  try {
    require('./store').withFileLockSync(file(), () => {
      const storeState = loadStore();
      let changed = false;
      const set = new Set(listTexts);
      const errTokens = new Set([...keyOf(errorText), ...extractTags(errorText), ...usedTools.map((t) => String(t).toLowerCase())]);
      for (const l of storeState.lessons) {
        if (!set.has(l.text)) continue;
        if (helped) {
          l.helpedCount = (l.helpedCount || 0) + 1;
          changed = true;
        } else {
          const lTokens = [...keyOf(l.text), ...(l.tags || [])];
          const related = !errTokens.size || lTokens.some((tok) => errTokens.has(tok));
          if (related) {
            l.ignoredCount = (l.ignoredCount || 0) + 1;
            changed = true;
          }
        }
      }
      if (changed) saveStore(storeState.lessons, storeState.taste);
    });
  } catch { /* best-effort */ }
}

// --- Diff-Taste Distillation (8 signals, min sample threshold = 3) ---
const TASTE_SIGNALS = [
  {
    id: 'debug_logs',
    match: (lines) => lines.some((l) => /\bconsole\.(log|debug)\s*\(/.test(l)),
    preferAccept: 'Keep helpful diagnostic logging when requested.',
    preferReject: 'Avoid leaving debug console.log statements in edited code.',
  },
  {
    id: 'inline_comments',
    match: (lines) => lines.filter((l) => /^\s*(\/\/|#)/.test(l)).length >= 2,
    preferAccept: 'Include concise explanatory comments on non-obvious logic.',
    preferReject: 'Keep edits minimal without adding extra explanatory comments.',
  },
  {
    id: 'defensive_try_catch',
    match: (lines) => lines.some((l) => /\btry\s*\{|\bcatch\s*\(/.test(l)),
    preferAccept: 'Wrap risky I/O or external calls in explicit try/catch handling.',
    preferReject: 'Avoid speculative try/catch wrappers unless errors are expected.',
  },
  {
    id: 'small_focused_hunks',
    match: (lines) => lines.length > 0 && lines.length <= 8,
    preferAccept: 'Prefer small, surgical hunks over broad rewrites.',
    preferReject: null,
  },
  {
    id: 'async_await',
    match: (lines) => lines.some((l) => /\basync\b.*\bawait\b|\bawait\s+/.test(l)),
    preferAccept: 'Prefer clean async/await over nested .then() chains.',
    preferReject: 'Avoid unnecessary async wrappers when synchronous code works.',
  },
  {
    id: 'type_annotations',
    match: (lines) => lines.some((l) => /@param|@returns|:\s*(?:string|number|boolean|Record<)/.test(l)),
    preferAccept: 'Include explicit type annotations or JSDoc types on new helpers.',
    preferReject: 'Avoid verbose type boilerplate when inference is clear.',
  },
  {
    id: 'unit_tests',
    match: (lines) => lines.some((l) => /\b(?:test|it)\s*\(|assert\./.test(l)),
    preferAccept: 'Add focused unit tests alongside bug fixes or new behavior.',
    preferReject: null,
  },
  {
    id: 'early_returns',
    match: (lines) => lines.some((l) => /^\s*if\s*\([^)]+\)\s*return\b/.test(l)),
    preferAccept: 'Use shallow nesting and early returns for guard clauses.',
    preferReject: null,
  },
];

function recordDiffDecision({ rel = '', action = 'accept', hunk = null } = {}) {
  if (!hunk || !Array.isArray(hunk.lines)) return null;
  if (action !== 'accept' && action !== 'reject') return null;
  const changedLines = hunk.lines.filter((l) => l && (l.type === 'add' || l.type === 'del')).map((l) => String(l.text || ''));
  if (!changedLines.length) return null;

  const addedLines = hunk.lines.filter((l) => l && l.type === 'add').map((l) => String(l.text || ''));
  const inspect = addedLines.length ? addedLines : changedLines;
  const triggered = TASTE_SIGNALS.filter((sig) => sig.match(inspect)).map((sig) => sig.id);
  if (!triggered.length) return null;

  return require('./store').withFileLockSync(file(), () => {
    const storeState = loadStore();
    const taste = storeState.taste || {};
    const now = Date.now();
    for (const id of triggered) {
      const cur = taste[id] || { accept: 0, reject: 0, last: now, sampleExt: '' };
      cur[action === 'accept' ? 'accept' : 'reject'] += 1;
      cur.last = now;
      if (rel) cur.sampleExt = path.extname(String(rel)) || cur.sampleExt;
      taste[id] = cur;
    }
    saveStore(storeState.lessons, taste);
    return taste;
  });
}

function tasteRules(minSamples = 3) {
  const { taste } = loadStore();
  const out = [];
  for (const sig of TASTE_SIGNALS) {
    const st = taste[sig.id];
    if (!st) continue;
    const total = (st.accept || 0) + (st.reject || 0);
    if (total < minSamples) continue;
    const accRate = (st.accept || 0) / total;
    if (accRate >= 0.7 && sig.preferAccept) {
      out.push({ id: sig.id, rule: sig.preferAccept, confidence: Math.round(accRate * 100), total });
    } else if (accRate <= 0.3 && sig.preferReject) {
      out.push({ id: sig.id, rule: sig.preferReject, confidence: Math.round((1 - accRate) * 100), total });
    }
  }
  return out;
}

function skillCandidates(minCount = 3) {
  return load().filter((l) => isActive(l) && (l.count || 1) >= minCount).sort((a, b) => score(b) - score(a));
}

function relevanceInfo(lesson, projectTags, queryTokens) {
  const reasons = [];
  if (lesson.pinned) reasons.push('pinned');
  const tags = Array.isArray(lesson.tags) ? lesson.tags : [];
  let boost = 0;
  for (const t of tags) {
    if (projectTags.has(t)) { boost += 3; reasons.push(`stack:${t}`); }
  }
  const lTokens = keyOf(lesson.text);
  let qHits = 0;
  for (const tok of lTokens) if (queryTokens.has(tok)) qHits++;
  if (qHits) { boost += Math.min(qHits, 4) * 2; reasons.push('query match'); }
  if ((lesson.helpedCount || 0) > (lesson.ignoredCount || 0)) reasons.push('high utility');
  return { boost, reasons };
}

function selectForPrompt(ctx = {}) {
  const storeState = loadStore();
  const now = Date.now();
  const active = storeState.lessons.filter((l) => {
    if (!isActive(l, now)) return false;
    if (l.scope === 'project' && l.projectDir && ctx?.projectDir && l.projectDir !== ctx.projectDir) return false;
    if (ctx?.projectDir && l.exceptIn?.includes(ctx.projectDir)) return false;
    return true;
  });
  const projectTags = detectProjectTags(ctx?.projectDir);
  const queryTokens = new Set(keyOf(ctx?.query || ''));
  const ranked = active
    .map((l) => {
      const rel = relevanceInfo(l, projectTags, queryTokens);
      return { lesson: l, totalScore: score(l) + rel.boost, reasons: rel.reasons };
    })
    .sort((a, b) => b.totalScore - a.totalScore);

  const selected = [];
  let used = 0;
  for (const item of ranked) {
    const l = item.lesson;
    const line = `- ${l.text}${(l.count || 1) > 1 ? ` (seen ${l.count}×)` : ''}`;
    if (used + line.length > PROMPT_BUDGET) break;
    selected.push({ ...l, whyInjected: item.reasons.length ? item.reasons.join(', ') : 'general' });
    used += line.length;
  }
  return selected;
}

function promptSection(ctx = {}) {
  const selected = selectForPrompt(ctx);
  const parts = [];
  const own = selected.filter((l) => l.source === 'user');
  if (own.length) {
    parts.push(`# Standing rules from the user\nThe user said these earlier or just now, and DROPs keeps them for every task here. Follow each one without being reminded; what the user says now comes first.\n${own.map((l) => `- ${l.text}`).join('\n')}`);
  }
  const learned = selected.filter((l) => l.source !== 'user');
  if (learned.length) {
    const lines = learned.map((l) => `- ${l.text}${(l.count || 1) > 1 ? ` (seen ${l.count}×)` : ''}`);
    parts.push(`# Lessons from your past runs\nYou made these mistakes before and learned from them. Apply them; do not repeat the mistakes.\n${lines.join('\n')}`);
  }
  const tastes = tasteRules();
  if (tastes.length) {
    let tUsed = 0;
    const tLines = [];
    for (const t of tastes) {
      const line = `- ${t.rule} (${t.confidence}% from ${t.total} diff reviews)`;
      if (tUsed + line.length > TASTE_BUDGET) break;
      tLines.push(line);
      tUsed += line.length;
    }
    if (tLines.length) {
      parts.push(`# Learned coding style (from your diff decisions)\n${tLines.join('\n')}`);
    }
  }
  return parts.join('\n\n');
}

/**
 * Infer auto-lessons from tool failures (command not found, permissions, encoding, timeouts, npm/pip install).
 * Transient network blips (ECONNRESET/ENOTFOUND) are ignored so one offline glitch never becomes a permanent rule.
 */
function fromToolResult(name, input, output, sandboxed) {
  const out = String(output || '');
  if (!/^(shell|powershell)$/.test(name)) return null;
  if (/\b(?:ECONNRESET|ENOTFOUND|EAI_AGAIN)\b/i.test(out)) return null;

  const m = out.match(/(?:^|\n)(?:bash: )?(?:line \d+: )?([A-Za-z0-9_.-]+): (?:command )?not found/);
  if (m && !/^(npm|node|npx)$/.test(m[1])) {
    return `\`${m[1]}\` is not installed in the ${sandboxed ? 'Docker sandbox' : 'shell'}; do not rely on it, use a command that exists (or install it first).`;
  }
  if (/\b(?:EACCES|permission denied)\b/i.test(out)) {
    return 'Avoid commands targeting protected/system paths without permissions; stay inside the project root.';
  }
  if (/UnicodeEncodeError|cp1252|charmap codec can't encode/i.test(out)) {
    return 'On Windows, set PYTHONIOENCODING=utf-8 or pass UTF-8 encoding explicitly when reading/printing non-ASCII text.';
  }
  if (/\[command timed out and was stopped\]|\bETIMEDOUT\b/i.test(out)) {
    return 'Avoid broad recursive shell commands that time out; target specific project directories or use grep/glob.';
  }
  if (/\bERESOLVE\b|npm ERR!|pip.*(?:ResolutionImpossible|Could not find a version)/i.test(out)) {
    return 'Check package compatibility or lockfile constraints before installing/upgrading dependencies.';
  }
  return null;
}

/**
 * Detect explicit user corrections ("na, evabe na", "don't do X", "always use Y") and distill a rule.
 */
function fromUserCorrection(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length < 15 || clean.length > 260) return null;
  if (/^(?:no,\s*|na,\s*|don'?t\b|never\b|stop\b|always\b|instead\b|evabe na\b|korbe na\b)/i.test(clean)) {
    return clean;
  }
  return null;
}

// Words that make a sentence a rule for all later work, wherever they stand in it: English, Bangla in Latin letters, Bangla.
// "kono vabei kaj kore na" (it does not work at all) is a complaint, so such words count only with a request behind them.
const STANDING_RE = new RegExp([
  String.raw`\b(?:from now on|from here on|in (?:the )?future|keep in mind|don['’]?t ever|(?:please )?always (?:use|write|answer|reply|run|delete|keep|ask|show|add|make|do|check|put))\b`,
  String.raw`^(?:please |and |also )?remember(?: that| to| this|:)`,
  String.raw`\b(?:ekhon|akhon|aj|ajke) (?:theke|thake)\b`,
  String.raw`\bmone (?:rakho|rakhbe|rakhben|rekho|rekhe dao)\b`,
  String.raw`\bkono ?(?:vabei|bhabei) jeno\b`,
  String.raw`\b(?:kokhono|kokhonoi|kokhonou|shob ?shomoy|sob ?somoy|protibar)\b.*\b\w+(?:be|ben|ba|iyo|io)(?: na)?\b`,
  'এখন থেকে|আজ থেকে|মনে রাখ|মনে রেখ|(?:কোনোভাবেই|কোনভাবেই) যেন|(?:কখনো|কখনোই|সবসময়|সব সময়|প্রতিবার)[^।]*(?:বে|বেন|বা|ও)(?: না)?$',
].join('|'), 'iu');

/**
 * A rule the user gives for all later work ("from now on…", "mone rakho…"), in their own words, or null. Only the
 * sentence that holds the rule is kept. Questions are not rules, and text with a password or key is never stored.
 */
function standingRule(text) {
  const own = String(text || '').replace(/<pasted_content[\s\S]*?<\/pasted_content[^>]*>|```[\s\S]*?(?:```|$)/g, '\n').replace(/^>.*$/gm, '');
  for (const part of own.split(/\n+|(?<=[.!?।])\s+/)) {
    const rule = part.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').replace(/\s+/g, ' ').trim();
    if (rule.length < 15 || rule.length > 260 || /\?$/.test(rule) || !STANDING_RE.test(rule.replace(/[.!।]+$/, ''))) continue;
    return require('./shell').redact(rule).count ? null : rule;
  }
  return null;
}

module.exports = {
  file,
  load,
  clearHistory,
  add,
  list,
  remove,
  togglePin,
  toggleDisable,
  exportLessons,
  importLessons,
  isActive,
  promptSection,
  selectForPrompt,
  recordOutcome,
  recordDiffDecision,
  tasteRules,
  skillCandidates,
  extractTags,
  detectProjectTags,
  fromToolResult,
  fromUserCorrection,
  standingRule,
  isConflicting,
  keyOf,
  similar,
};
