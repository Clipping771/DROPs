// @ts-check
// Lessons v2: Contextual, utility-scored self-learning + Diff-Taste distillation.
// Stores learned rules, causal utility stats (helped vs ignored), project/stack context tags,
// and coding-style preferences distilled from the user's hunk-level diff Accept/Reject decisions.
const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX_LESSONS = 80;
const MAX_TEXT = 300;
const PROMPT_BUDGET = 3500; // characters of lessons put into the system prompt
const TASTE_BUDGET = 700;

function file() {
  const brand = require('./brand');
  if (brand.env('LESSONS_FILE')) return brand.env('LESSONS_FILE');
  // Test runs never touch the user's real lessons.
  if (process.env.NODE_TEST_CONTEXT) return path.join(os.tmpdir(), `drops-lessons-test-${process.pid}.json`);
  return path.join(brand.homeDir(), 'lessons.json');
}

function loadStore() {
  try {
    const f = file();
    if (!fs.existsSync(f)) return { version: 2, lessons: [], taste: {} };
    const data = require('./store').readJsonWithBackup(f, { version: 2, lessons: [], taste: {} });
    const lessons = Array.isArray(data?.lessons) ? data.lessons.filter((l) => l && typeof l.text === 'string') : [];
    const taste = data?.taste && typeof data.taste === 'object' && !Array.isArray(data.taste) ? data.taste : {};
    return { version: 2, lessons, taste };
  } catch {
    return { version: 2, lessons: [], taste: {} };
  }
}

function load() {
  return loadStore().lessons;
}

function saveStore(lessons, taste) {
  const curTaste = taste !== undefined ? taste : loadStore().taste;
  require('./store').writeJson(file(), { version: 2, lessons, taste: curTaste || {} }, { pretty: true, backup: true });
}

/** Words that identify a lesson, so near-duplicates merge instead of piling up. */
function keyOf(text) {
  const stop = new Set(['the', 'a', 'an', 'to', 'of', 'in', 'and', 'or', 'is', 'are', 'it', 'for', 'on', 'with', 'use', 'do', 'not', 'be', 'when', 'before', 'instead', 'that', 'this']);
  return [...new Set(String(text).toLowerCase().replace(/[^a-z0-9_\-\s]/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !stop.has(w)))].sort();
}

function similar(a, b) {
  const A = new Set(a), B = new Set(b);
  if (!A.size || !B.size) return false;
  let both = 0; for (const w of A) if (B.has(w)) both++;
  return both / Math.min(A.size, B.size) >= 0.7;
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
  ['win32', /\b(windows|win32|powershell|cmd|conpty|icacls|ntfs)\b/i],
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

/** Score for ordering and pruning: combines frequency, recency, and causal utility. */
const score = (l) => {
  const helped = l.helpedCount || 0;
  const ignored = l.ignoredCount || 0;
  const utilityBoost = helped * 2.5 - Math.min(ignored, 8) * 0.75;
  return (l.count || 1) * 2
    + (l.source === 'agent' ? 1 : 0)
    + utilityBoost
    + Math.max(0, 30 - (Date.now() - (l.last || 0)) / 86_400_000) / 10;
};

/**
 * Record a lesson; a near-duplicate bumps the existing one instead. Returns the stored lesson.
 * `source` is 'agent' (the model's own words) or 'auto' (an event the loop detected).
 */
function add(text, source = 'agent', context = '') {
  const clean = String(text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
  if (clean.length < 12) throw new Error('A lesson needs a short, specific sentence (what to do or avoid, and when).');
  return require('./store').withFileLockSync(file(), () => {
    const storeState = loadStore();
    const lessons = storeState.lessons;
    const key = keyOf(clean);
    const now = Date.now();
    const newTags = extractTags(clean, context);
    let hit = lessons.find((l) => similar(keyOf(l.text), key));
    if (hit) {
      hit.count = (hit.count || 1) + 1;
      hit.last = now;
      hit.tags = [...new Set([...(Array.isArray(hit.tags) ? hit.tags : []), ...newTags])];
      // The agent's own wording is usually more specific than an automatic note: prefer it.
      if (source === 'agent' && hit.source === 'auto') { hit.text = clean; hit.source = 'agent'; }
    } else {
      hit = {
        text: clean,
        source,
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

/**
 * Governance: a lesson the loop inferred by itself (source 'auto') stays pending until the same mistake
 * happens again (count >= 2); one the agent wrote after fixing its own mistake is active at once.
 */
const isActive = (l) => !l.disabled && (l.source === 'agent' || (l.count || 1) >= 2);
function list() {
  return load().sort((a, b) => score(b) - score(a)).map((l) => ({
    ...l,
    active: isActive(l),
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

/** Records whether injected lessons correlated with a clean run or repeated failure. */
function recordOutcome(injectedTexts, { helped = true } = {}) {
  const listTexts = Array.isArray(injectedTexts) ? injectedTexts.filter(Boolean) : [];
  if (!listTexts.length) return;
  try {
    require('./store').withFileLockSync(file(), () => {
      const storeState = loadStore();
      let changed = false;
      const set = new Set(listTexts);
      for (const l of storeState.lessons) {
        if (!set.has(l.text)) continue;
        if (helped) l.helpedCount = (l.helpedCount || 0) + 1;
        else l.ignoredCount = (l.ignoredCount || 0) + 1;
        changed = true;
      }
      if (changed) saveStore(storeState.lessons, storeState.taste);
    });
  } catch { /* best-effort */ }
}

// --- Diff-Taste Distillation ---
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
];

/** Extracts and stores coding-style preferences from hunk-level Accept/Reject decisions. */
function recordDiffDecision({ rel = '', action = 'accept', hunk = null } = {}) {
  if (!hunk || !Array.isArray(hunk.lines)) return null;
  if (action !== 'accept' && action !== 'reject') return null;
  const changedLines = hunk.lines
    .filter((l) => l && (l.type === 'add' || l.type === 'del'))
    .map((l) => String(l.text || ''));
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

/** Returns distilled natural-language coding-style rules learned from hunk decisions. */
function tasteRules() {
  const { taste } = loadStore();
  const out = [];
  for (const sig of TASTE_SIGNALS) {
    const stat = taste?.[sig.id];
    if (!stat) continue;
    const total = (stat.accept || 0) + (stat.reject || 0);
    if (total < 3) continue;
    const acceptRatio = (stat.accept || 0) / total;
    if (acceptRatio >= 0.75 && sig.preferAccept) {
      out.push({ id: sig.id, rule: sig.preferAccept, confidence: Math.round(acceptRatio * 100), total });
    } else if (acceptRatio <= 0.25 && sig.preferReject) {
      out.push({ id: sig.id, rule: sig.preferReject, confidence: Math.round((1 - acceptRatio) * 100), total });
    }
  }
  return out;
}

/** Lessons repeated 3+ times that are strong candidates to synthesize into reusable skills. */
function skillCandidates(minCount = 3) {
  return load()
    .filter((l) => isActive(l) && (l.count || 1) >= minCount)
    .sort((a, b) => score(b) - score(a))
    .map((l) => ({ text: l.text, count: l.count, tags: l.tags || extractTags(l.text, l.context) }));
}

function relevanceBoost(lesson, projectTags, queryTokens) {
  let boost = 0;
  const lTags = Array.isArray(lesson.tags) && lesson.tags.length ? lesson.tags : extractTags(lesson.text, lesson.context);
  if (projectTags.size && lTags.length) {
    let matches = 0;
    for (const t of lTags) if (projectTags.has(t)) matches++;
    boost += matches * 3;
    // Slight penalty if the lesson belongs strictly to a different OS/language stack.
    if (matches === 0 && (lTags.includes('python') || lTags.includes('rust') || lTags.includes('go'))) boost -= 1.5;
  }
  if (queryTokens.size) {
    const lKeys = keyOf(lesson.text);
    for (const k of lKeys) if (queryTokens.has(k)) boost += 2;
  }
  return boost;
}

/**
 * Selects the most relevant lessons and distilled diff-taste preferences for the system prompt.
 * Calling with no arguments remains 100% compatible with legacy callers.
 */
function selectForPrompt(ctx = {}) {
  const storeState = loadStore();
  const active = storeState.lessons.filter(isActive);
  const projectTags = detectProjectTags(ctx?.projectDir);
  const queryTokens = new Set(keyOf(ctx?.query || ''));
  const ranked = [...active].sort((a, b) => (
    (score(b) + relevanceBoost(b, projectTags, queryTokens))
    - (score(a) + relevanceBoost(a, projectTags, queryTokens))
  ));
  const selected = [];
  let used = 0;
  for (const l of ranked) {
    const line = `- ${l.text}${(l.count || 1) > 1 ? ` (seen ${l.count}×)` : ''}`;
    if (used + line.length > PROMPT_BUDGET) break;
    selected.push(l);
    used += line.length;
  }
  return selected;
}

/** The lessons section of the system prompt: active lessons + distilled coding taste. */
function promptSection(ctx = {}) {
  const selected = selectForPrompt(ctx);
  const parts = [];
  if (selected.length) {
    const lines = selected.map((l) => `- ${l.text}${(l.count || 1) > 1 ? ` (seen ${l.count}×)` : ''}`);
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

/** Lessons the loop can infer from a tool result without asking the model. */
function fromToolResult(name, input, output, sandboxed) {
  const out = String(output || '');
  if (!/^(shell|powershell)$/.test(name)) return null;
  const m = out.match(/(?:^|\n)(?:bash: )?(?:line \d+: )?([A-Za-z0-9_.-]+): (?:command )?not found/);
  if (m && !/^(npm|node|npx)$/.test(m[1])) {
    return `\`${m[1]}\` is not installed in the ${sandboxed ? 'Docker sandbox' : 'shell'}; do not rely on it, use a command that exists (or install it first).`;
  }
  return null;
}

module.exports = {
  file,
  load,
  add,
  list,
  remove,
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
  keyOf,
  similar,
};
