// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');
const { scrubText } = require('./scrub');

const MAX_EXCERPT = 2000;
const ERROR_LINE_RE = /(?:\b(?:ERROR|FAIL|FAILED|FATAL|Exception|AssertionError|TypeError|SyntaxError|ReferenceError|RangeError|ERR_MODULE_NOT_FOUND|Cannot find module|Cannot read propert|not ok|404|500|502|503|504|ECONNREFUSED|EADDRINUSE|ENOENT|EACCES|ETIMEDOUT|Unhandled(?:Promise)?Rejection|NEXT_NOT_FOUND|SQLITE_ERROR|PrismaClient|PostgresError|ZodError|ValidationError)\b|HTTP\s+[45]\d\d\b|Request failed|status(?:\s+code)?[:=]?\s*[45]\d\d|Hydration failed|Text content does not match|Access-Control-Allow-Origin|\bCORS\b|Invalid hook call|Rendered more hooks|Build failed|Module build failed|\bTS\d{4}:|console error:|page error:|request failed:)/i;

function loadCursors(cursorFile) {
  try { return JSON.parse(fs.readFileSync(cursorFile, 'utf8')); } catch { return {}; }
}

function saveCursors(cursorFile, cursors) {
  fs.mkdirSync(path.dirname(cursorFile), { recursive: true });
  fs.writeFileSync(cursorFile, JSON.stringify(cursors, null, 2), 'utf8');
}

/**
 * Collect new scrubbed observations from watched log files (using byte-offset cursors)
 * and optional test/dependency output.
 * @param {{ rootDir: string, logFiles?: string[], cursorFile?: string, testOutput?: string, depAuditOutput?: string }} opts
 * @returns {Array<{ source: string, text: string, rawLineCount: number }>}
 */
function collectObservations({ rootDir, logFiles = [], cursorFile, testOutput = '', depAuditOutput = '' }) {
  const cFile = cursorFile || path.join(rootDir, '.bit', 'watcher-cursor.json');
  const cursors = loadCursors(cFile);
  const observations = [];
  let cursorsChanged = false;

  for (const rel of logFiles) {
    const abs = path.isAbsolute(rel) ? rel : path.join(rootDir, rel);
    if (!fs.existsSync(abs)) continue;
    const stat = fs.statSync(abs);
    const prevOffset = Number(cursors[rel] || 0);
    const startOffset = stat.size < prevOffset ? 0 : prevOffset;
    if (stat.size === startOffset) continue;

    const fd = fs.openSync(abs, 'r');
    try {
      const len = stat.size - startOffset;
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, startOffset);
      cursors[rel] = stat.size;
      cursorsChanged = true;

      const lines = buf.toString('utf8').split(/\r?\n/).filter((l) => l.trim() && ERROR_LINE_RE.test(l));
      for (const line of lines) {
        observations.push({
          source: `log:${rel}`,
          text: scrubText(line).slice(0, MAX_EXCERPT),
          rawLineCount: 1,
        });
      }
    } finally {
      fs.closeSync(fd);
    }
  }

  if (cursorsChanged) saveCursors(cFile, cursors);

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
