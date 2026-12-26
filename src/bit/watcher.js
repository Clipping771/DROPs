// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');
const { scrubText } = require('./scrub');

const MAX_EXCERPT = 2000;
const MAX_READ_BYTES = 256 * 1024;
const ERROR_LINE_RE = /(?:\b(?:ERROR|FAIL|FAILED|FATAL|Exception|AssertionError|TypeError|SyntaxError|ReferenceError|RangeError|ERR_MODULE_NOT_FOUND|Cannot find module|Cannot read propert|not ok|404|500|502|503|504|ECONNREFUSED|EADDRINUSE|ENOENT|EACCES|ETIMEDOUT|Unhandled(?:Promise)?Rejection|NEXT_NOT_FOUND|SQLITE_ERROR|PrismaClient|PostgresError|ZodError|ValidationError)\b|HTTP\s+[45]\d\d\b|Request failed|status(?:\s+code)?[:=]?\s*[45]\d\d|Hydration failed|Text content does not match|Access-Control-Allow-Origin|\bCORS\b|Invalid hook call|Rendered more hooks|Build failed|Module build failed|\bTS\d{4}:|console error:|page error:|request failed:)/i;

const STACK_LINE_RE = /^\s+at\s+\S/;
const MAX_STACK_LINES = 8;

/** Paths of the project's own files as the project knows them, so a stack trace names src/app.js and not where the project lies. */
function ownPaths(text, rootDir) {
  const dir = path.resolve(rootDir), slashed = dir.replace(/\\/g, '/');
  let out = text;
  for (const base of new Set([`file:///${slashed.replace(/^\//, '')}/`, `${slashed}/`, `${dir}${path.sep}`])) out = out.split(base).join('');
  return out;
}

function loadCursors(cursorFile) {
  try {
    const value = JSON.parse(fs.readFileSync(cursorFile, 'utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}

function saveCursors(cursorFile, cursors) {
  fs.mkdirSync(path.dirname(cursorFile), { recursive: true });
  require('./reliability').atomicWriteFile(cursorFile, JSON.stringify(cursors, null, 2));
}

/**
 * Collect new scrubbed observations from watched log files (using byte-offset cursors)
 * and optional test/dependency output.
 * @param {{ rootDir: string, logFiles?: string[], cursorFile?: string, testOutput?: string, depAuditOutput?: string, onCheckpoint?: (commit: () => void) => void }} opts
 * @returns {Array<{ source: string, text: string, rawLineCount: number, position?: { identity: string, offset: number } }>}
 */
function collectObservations({ rootDir, logFiles = [], cursorFile, testOutput = '', depAuditOutput = '', onCheckpoint }) {
  const cFile = cursorFile || path.join(rootDir, '.bit', 'watcher-cursor.json');
  const cursors = loadCursors(cFile);
  const observations = [];
  let cursorsChanged = false;

  for (const rel of logFiles) {
    const abs = path.isAbsolute(rel) ? rel : path.join(rootDir, rel);
    let fd;
    try { fd = fs.openSync(abs, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK); } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile()) continue;
      const identity = `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`;
      const prior = cursors[rel];
      const startOffset = prior?.identity === identity && prior.offset <= stat.size ? prior.offset : 0;
      if (stat.size === startOffset) continue;
      const buf = Buffer.alloc(Math.min(stat.size - startOffset, MAX_READ_BYTES));
      const bytes = fs.readSync(fd, buf, 0, buf.length, startOffset);
      if (!bytes) continue;
      // Leave the partial final line for the next scan when possible.
      const lastNewline = buf.subarray(0, bytes).lastIndexOf(10);
      const consumed = startOffset + bytes < stat.size && lastNewline >= 0 ? lastNewline + 1 : bytes;
      Object.defineProperty(cursors, rel, {
        value: { identity, offset: startOffset + consumed }, enumerable: true, configurable: true,
      });
      cursorsChanged = true;

      const lineAt = (/** @type {number} */ start) => {
        const newline = buf.indexOf(10, start), whole = newline >= start && newline < consumed, end = whole ? newline + 1 : consumed;
        return { line: buf.toString('utf8', start, whole ? newline : end).replace(/\r$/, ''), end };
      };
      for (let start = 0; start < consumed;) {
        const { line, end: lineEnd } = lineAt(start);
        let end = lineEnd;
        start = end;
        if (!ERROR_LINE_RE.test(line)) continue;
        // The stack trace below an error says where it happened: it belongs to the error.
        const lines = [line];
        while (start < consumed && lines.length <= MAX_STACK_LINES) {
          const next = lineAt(start);
          if (!STACK_LINE_RE.test(next.line)) break;
          lines.push(next.line);
          start = end = next.end;
        }
        observations.push({
          source: `log:${rel}`,
          text: scrubText(ownPaths(lines.join('\n'), rootDir)).slice(0, MAX_EXCERPT),
          rawLineCount: lines.length,
          position: { identity, offset: startOffset + end },
        });
      }
    } finally {
      fs.closeSync(fd);
    }
  }

  if (cursorsChanged) {
    const commit = () => saveCursors(cFile, cursors);
    if (onCheckpoint) onCheckpoint(commit);
    else commit();
  }

  if (testOutput && ERROR_LINE_RE.test(testOutput)) {
    observations.push({
      source: 'test-runner',
      text: scrubText(testOutput).slice(0, MAX_EXCERPT),
      rawLineCount: testOutput.split(/\r?\n/).length,
    });
  }

  if (depAuditOutput && /patch|vulnerability|outdated/i.test(depAuditOutput)) {
    observations.push({
      source: 'dependency-audit',
      text: scrubText(depAuditOutput).slice(0, MAX_EXCERPT),
      rawLineCount: depAuditOutput.split(/\r?\n/).length,
    });
  }

  return observations;
}

module.exports = { collectObservations, MAX_EXCERPT, ERROR_LINE_RE };
