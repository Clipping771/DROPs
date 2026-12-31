'use strict';
// A test that was already red says nothing about this work. Seen with a small model on 27 December 2026: it spent eight
// calls trying to prove that, two of them were refused by Full auto, and right work was shown as failed. DROPs proves it
// itself: the same test command runs in a copy of the project as it was before this request.
const fs = require('node:fs');
const path = require('node:path');
const { commandParts, testCounts, TEST_RUNNER } = require('./check-verdict');

const MAX_COMMANDS = 3, MAX_FILES = 4000;
// The request is about something broken: a test that still fails is then the task itself.
const ABOUT_A_FAULT = /\b(?:fix\w*|bugs?|fail\w*|errors?|broken|debug\w*|crash\w*|wrong|red tests?|(?:tests?|suite|build|ci|checks?|all|everything)\b[^.\n]{0,20}\bgreen|not working|thik|vul|bhul|somossa|shomossa|nosto|kaj kor\w* na)\b|ঠিক|ভুল|সমস্যা|বাগ|নষ্ট|কাজ কর\S* না/iu;
// What a test says when the thing it asks for is not there yet: it may be the request, written down as a test.
const NOT_BUILT_YET = /Cannot find (?:module|package)|is not a (?:function|constructor)|is not defined|No module named|ImportError|AttributeError|does not provide an export|undefined/i;
const plain = (s) => String(s || '').replace(/\x1b\[[0-9;]*m/g, '').replace(/\\\\/g, '\\').replace(/\\/g, '/');

/** The failing tests of an output, each with its file and what it said: [{ name, file, why }]. Only what names its file is known. */
function failingTests(output) {
  const lines = plain(output).split(/\r?\n/), out = [];
  for (let i = 0; i < lines.length; i++) {
    // Newer versions of Node: "test at test/a.test.js:2:1", then the name with its time, then the error and the call stack.
    const at = /^\s*test at (.+?):\d+:\d+\s*$/.exec(lines[i]), named = at && /^\s*✖ (.+?)(?: \([\d.]+ms\))?\s*$/.exec(lines[i + 1] || '');
    if (named) {
      let end = i + 2;
      while (end < lines.length && !/^\S/.test(lines[end])) end++; // all it says is indented; what follows is not its own
      out.push({ name: named[1], file: at[1], why: lines.slice(i + 2, end).filter((l) => !/^\s*at /.test(l)).join(' ').replace(/\s+/g, ' ').trim() });
      i = end - 1;
      continue;
    }
    const tap = /^\s*not ok \d+ - (.+?)\s*$/.exec(lines[i]), py = /^FAILED (\S+?\.py)::(\S+)(?: - (.*))?$/.exec(lines[i]);
    if (py) { out.push({ name: py[2], file: py[1], why: py[3] || '' }); continue; }
    if (!tap) continue;
    let end = i + 1;
    while (end < lines.length && !/^\s*(?:not ok|ok) \d+ - |^\s*\.\.\.\s*$|^# (?:tests|Subtest)/.test(lines[end])) end++;
    const body = lines.slice(i + 1, end);
    const file = /location:\s*['"]?(.+?):\d+:\d+['"]?\s*$/.exec(body.find((l) => /^\s*location:/.test(l)) || '')?.[1] || '';
    // The error itself: without the time, the place on disk and the call stack.
    const from = body.findIndex((l) => /^\s*error:/.test(l)), to = body.findIndex((l, n) => n > from && /^\s*stack:/.test(l));
    out.push({ name: tap[1], file, why: from < 0 ? '' : body.slice(from, to < 0 ? undefined : to).filter((l) => !/^\s*(?:duration_ms|location):/.test(l)).join(' ').replace(/\s+/g, ' ').trim() });
  }
  return out;
}

/** The test commands of a line, as they were written, without what cuts their output. [] when the line checks anything else too. */
function testCommands(command) {
  const parts = commandParts(command).map((p) => p.text).filter((p) => !/^cd\s/i.test(p));
  return parts.length && parts.every((p) => TEST_RUNNER.test(p)) ? parts.map((p) => p.split(/\s\|\s/)[0].replace(/\s+2>&1\s*$/, '').trim()) : [];
}

/** Puts the files of this request back to what they were, inside the copy. */
function undoIn(copy, root, files) {
  const { bytesOf } = require('./checkpoint');
  for (const [abs, content] of Object.entries(files || {})) {
    const rel = path.relative(root, abs);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
    const file = path.join(copy, rel);
    if (content === null) fs.rmSync(file, { force: true });
    else { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, bytesOf(content)); }
  }
}

/** Whether a test file reads, directly or through others, something this request changed. */
function touches(g, file, edited) {
  const cg = require('./codegraph'), rel = file.toLowerCase();
  if (![...g.files].some((f) => f.toLowerCase() === rel)) return true; // not known: no proof
  return edited.some((f) => f.toLowerCase() === rel || cg.dependents(g, f, 12).some(([by]) => by.toLowerCase() === rel));
}

/**
 * The names of the failing tests when every one of them failed before this request in the same way and reads nothing
 * that was changed; otherwise null. The project itself is never touched.
 * @returns {Promise<string[] | null>}
 */
async function failedBefore(session, run, { command, output, signal }) {
  const root = session.data.projectDir, turn = session.data.turns?.at(-1);
  const goal = session.data.lastUserGoal;
  if (!root || !run.edited || run.userReportedBug || !turn?.files || session.procs?.sandbox || ABOUT_A_FAULT.test(goal?.full || goal?.text || 'fix')) return null;
  const commands = testCommands(command), now = failingTests(output), counts = testCounts(output);
  if (commands.length !== 1 || !now.length || counts?.fail !== now.length || now.some((t) => !t.file || !t.why || NOT_BUILT_YET.test(t.why))) return null;
  const edited = Object.keys(turn.files).map((abs) => path.relative(root, abs).replace(/\\/g, '/'));
  // A folder has several names: behind a link, and on Windows the short one (RUNNER~1), which only the system itself spells out.
  const names = [fs.realpathSync.native(root), fs.realpathSync(root), root].map(plain);
  const rel = (file) => { for (const b of names) if (file.toLowerCase().startsWith(b.toLowerCase() + '/')) return file.slice(b.length + 1); return path.isAbsolute(file) ? '' : file; };
  try {
    if (now.some((t) => !rel(t.file))) return null;
    const g = await require('./codegraph').links(root, true);
    if (now.some((t) => touches(g, rel(t.file), edited))) return null;
    const before = await runBefore(session, run, commands[0], turn, signal);
    return before && now.every((t) => before.some((b) => b.name === t.name && b.why === t.why)) ? [...new Set(now.map((t) => t.name))] : null;
  } catch { return null; }
}

/** The failing tests of the project as it was before this request. Each command runs once per request. */
async function runBefore(session, run, command, turn, signal) {
  const known = (run.failedBefore ||= new Map());
  if (known.has(command)) return known.get(command);
  if (known.size >= MAX_COMMANDS) return null;
  known.set(command, null);
  const shell = require('./shell'), root = session.data.projectDir;
  if (command.includes(root) || shell.assessCommand(command, root).dangerous) return null;
  const { withProjectCopy } = require('./dream');
  const result = await withProjectCopy(root, async (copy) => {
    undoIn(copy, root, turn.files);
    return shell.run(command, { cwd: copy, timeoutMs: 60_000, signal });
  }, { maxFiles: MAX_FILES, modules: true });
  if (!result || result.killed) return null;
  known.set(command, failingTests(result.output));
  return known.get(command);
}

module.exports = { ABOUT_A_FAULT, failedBefore, failingTests, testCommands };
