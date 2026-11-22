/* UMD module for hunk-level diff parsing, partial hunk acceptance/rejection, and atomic disk updates.
   Works in both Node.js (CommonJS require) and the browser renderer (window.DiffHunks). */
'use strict';

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.DiffHunks = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : typeof window !== 'undefined' ? window : this, function () {
  class StaleDiffError extends Error {
    constructor(message) {
      super(message || 'File was modified on disk since this diff was loaded. Reload the diff before applying hunk changes.');
      this.name = 'StaleDiffError';
      this.code = 'ESTALEDIFF';
    }
  }

  function detectEol(text) {
    if (typeof text !== 'string') return '\n';
    const crlf = (text.match(/\r\n/g) || []).length;
    const lf = (text.match(/(?<!\r)\n/g) || []).length;
    return crlf > lf ? '\r\n' : '\n';
  }

  function splitLines(text) {
    const str = String(text ?? '');
    if (str === '') return { lines: [], hasTrailingNewline: false, eol: '\n' };
    const eol = detectEol(str);
    const norm = str.replace(/\r\n/g, '\n');
    const hasTrailingNewline = norm.endsWith('\n');
    const rawLines = norm.split('\n');
    if (hasTrailingNewline) rawLines.pop();
    return { lines: rawLines, hasTrailingNewline, eol };
  }

  function joinLines(lines, hasTrailingNewline, eol = '\n') {
    if (!lines.length) return '';
    return lines.join(eol) + (hasTrailingNewline ? eol : '');
  }

  /**
   * Myers / LCS line diff producing edit operations:
   * { type: 'equal' | 'delete' | 'insert', origIdx, modIdx, line }
   */
  function diffLines(origLines, modLines) {
    const N = origLines.length;
    const M = modLines.length;

    // Trim common prefix and suffix for O(D) speed on large files
    let start = 0;
    while (start < N && start < M && origLines[start] === modLines[start]) start++;
    let endOrig = N - 1;
    let endMod = M - 1;
    while (endOrig >= start && endMod >= start && origLines[endOrig] === modLines[endMod]) {
      endOrig--;
      endMod--;
    }

    const prefixOps = [];
    for (let i = 0; i < start; i++) {
      prefixOps.push({ type: 'equal', origIdx: i, modIdx: i, line: origLines[i] });
    }

    const suffixOps = [];
    for (let i = endOrig + 1, j = endMod + 1; i < N && j < M; i++, j++) {
      suffixOps.push({ type: 'equal', origIdx: i, modIdx: j, line: origLines[i] });
    }

    const a = origLines.slice(start, endOrig + 1);
    const b = modLines.slice(start, endMod + 1);
    const n = a.length;
    const m = b.length;

    if (n === 0 && m === 0) return [...prefixOps, ...suffixOps];
    if (n === 0) {
      const mid = b.map((line, k) => ({ type: 'insert', origIdx: start, modIdx: start + k, line }));
      return [...prefixOps, ...mid, ...suffixOps];
    }
    if (m === 0) {
      const mid = a.map((line, k) => ({ type: 'delete', origIdx: start + k, modIdx: start, line }));
      return [...prefixOps, ...mid, ...suffixOps];
    }

    // Standard Myers O((N+M)D) shortest edit script with fallback cap for massive rewrites
    const max = n + m;
    const MAX_MYERS_D = 600;
    const offset = max;
    const v = new Int32Array(2 * max + 1);
    v.fill(-1);
    v[offset + 1] = 0;
    const trace = [];

    let found = false;
    for (let d = 0; d <= max; d++) {
      if (d > MAX_MYERS_D) {
        const delOps = a.map((line, k) => ({ type: 'delete', origIdx: start + k, modIdx: start, line }));
        const insOps = b.map((line, k) => ({ type: 'insert', origIdx: start + n, modIdx: start + k, line }));
        return [...prefixOps, ...delOps, ...insOps, ...suffixOps];
      }
      trace.push(new Int32Array(v));
      for (let k = -d; k <= d; k += 2) {
        const idx = offset + k;
        let x;
        if (k === -d || (k !== d && v[idx - 1] < v[idx + 1])) {
          x = v[idx + 1];
        } else {
          x = v[idx - 1] + 1;
        }
        let y = x - k;
        while (x < n && y < m && a[x] === b[y]) {
          x++;
          y++;
        }
        v[idx] = x;
        if (x >= n && y >= m) {
          found = true;
          break;
        }
      }
      if (found) break;
    }

    const midOps = [];
    let x = n;
    let y = m;
    for (let d = trace.length - 1; d >= 0; d--) {
      const vd = trace[d];
      const k = x - y;
      const idx = offset + k;
      let prevK;
      if (k === -d || (k !== d && vd[idx - 1] < vd[idx + 1])) {
        prevK = k + 1;
      } else {
        prevK = k - 1;
      }
      const prevX = vd[offset + prevK];
      const prevY = prevX - prevK;
      while (x > prevX && y > prevY) {
        x--;
        y--;
        midOps.push({ type: 'equal', origIdx: start + x, modIdx: start + y, line: a[x] });
      }
      if (d > 0) {
        if (x === prevX) {
          y--;
          midOps.push({ type: 'insert', origIdx: start + x, modIdx: start + y, line: b[y] });
        } else {
          x--;
          midOps.push({ type: 'delete', origIdx: start + x, modIdx: start + y, line: a[x] });
        }
      }
    }
    midOps.reverse();
    return [...prefixOps, ...midOps, ...suffixOps];
  }

  function simpleHash(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  /**
   * Computes discrete change hunks between `originalText` and `modifiedText`.
   * Adjacent edits separated by <= `mergeGap` unchanged lines are grouped into a single hunk.
   */
  function computeHunks(originalText, modifiedText, { mergeGap = 1 } = {}) {
    const orig = splitLines(originalText);
    const mod = splitLines(modifiedText);

    if (orig.lines.length === mod.lines.length && orig.lines.every((l, i) => l === mod.lines[i])) {
      return [];
    }

    const ops = diffLines(orig.lines, mod.lines);
    const rawClusters = [];
    let i = 0;
    while (i < ops.length) {
      if (ops[i].type === 'equal') {
        i++;
        continue;
      }
      let end = i;
      while (end < ops.length) {
        if (ops[end].type !== 'equal') {
          end++;
          continue;
        }
        let eqCount = 0;
        let scan = end;
        while (scan < ops.length && ops[scan].type === 'equal') {
          eqCount++;
          scan++;
        }
        if (scan < ops.length && eqCount <= mergeGap) {
          end = scan;
        } else {
          break;
        }
      }
      rawClusters.push(ops.slice(i, end));
      i = end;
    }

    return rawClusters.map((cluster, idx) => {
      const origIndices = [];
      const modIndices = [];
      const origChunk = [];
      const modChunk = [];
      const previewLines = [];
      let added = 0;
      let removed = 0;

      let firstOrigIdx = cluster[0].origIdx;
      let firstModIdx = cluster[0].modIdx;

      for (const op of cluster) {
        if (op.type === 'equal') {
          origIndices.push(op.origIdx);
          modIndices.push(op.modIdx);
          origChunk.push(op.line);
          modChunk.push(op.line);
          previewLines.push(' ' + op.line);
        } else if (op.type === 'delete') {
          origIndices.push(op.origIdx);
          origChunk.push(op.line);
          removed++;
          previewLines.push('-' + op.line);
        } else if (op.type === 'insert') {
          modIndices.push(op.modIdx);
          modChunk.push(op.line);
          added++;
          previewLines.push('+' + op.line);
        }
      }

      const origStart0 = origIndices.length ? origIndices[0] : firstOrigIdx;
      const origCount = origChunk.length;
      const modStart0 = modIndices.length ? modIndices[0] : firstModIdx;
      const modCount = modChunk.length;

      const origStart = origCount === 0 ? origStart0 + 1 : origStart0 + 1;
      const modStart = modCount === 0 ? modStart0 + 1 : modStart0 + 1;
      const header = `@@ -${origStart},${origCount} +${modStart},${modCount} @@`;
      const fingerprint = simpleHash(`${header}\n${previewLines.join('\n')}`);

      return {
        id: `hunk-${idx}-${fingerprint}`,
        index: idx,
        fingerprint,
        origStart0,
        origStart,
        origCount,
        modStart0,
        modStart,
        modCount,
        added,
        removed,
        header,
        origLines: origChunk,
        modLines: modChunk,
        preview: previewLines.join('\n'),
      };
    });
  }

  /**
   * Applies an 'accept' or 'reject' decision to a single hunk at `hunkIndex`.
   * - `decision === 'reject'`: Reverts that hunk in `modifiedText` back to `originalText`'s lines,
   *   returning `{ originalText, modifiedText: nextModified, hunks }`.
   * - `decision === 'accept'`: Advances `originalText` (the review baseline) for that hunk to match
   *   `modifiedText`, returning `{ originalText: nextOriginal, modifiedText, hunks }`.
   */
  function applyHunkDecision(originalText, modifiedText, hunkIndex, decision) {
    const hunks = computeHunks(originalText, modifiedText);
    if (!Number.isInteger(hunkIndex) || hunkIndex < 0 || hunkIndex >= hunks.length) {
      throw new Error(`Invalid hunk index ${hunkIndex} (available hunks: ${hunks.length}).`);
    }
    const hunk = hunks[hunkIndex];
    const orig = splitLines(originalText);
    const mod = splitLines(modifiedText);

    if (decision === 'reject') {
      const touchesEof = hunk.modStart0 + hunk.modCount >= mod.lines.length;
      const nextModLines = mod.lines.slice();
      nextModLines.splice(hunk.modStart0, hunk.modCount, ...hunk.origLines);
      const nextHadTrailing = nextModLines.length > 0
        ? (touchesEof ? orig.hasTrailingNewline : (mod.lines.length > 0 ? mod.hasTrailingNewline : orig.hasTrailingNewline))
        : false;
      const nextModified = joinLines(nextModLines, nextHadTrailing, mod.eol || orig.eol);
      return {
        originalText,
        modifiedText: nextModified,
        hunks: computeHunks(originalText, nextModified),
      };
    }

    if (decision === 'accept') {
      const touchesEof = hunk.origStart0 + hunk.origCount >= orig.lines.length;
      const nextOrigLines = orig.lines.slice();
      nextOrigLines.splice(hunk.origStart0, hunk.origCount, ...hunk.modLines);
      const nextHadTrailing = nextOrigLines.length > 0
        ? (touchesEof ? mod.hasTrailingNewline : (orig.lines.length > 0 ? orig.hasTrailingNewline : mod.hasTrailingNewline))
        : false;
      const nextOriginal = joinLines(nextOrigLines, nextHadTrailing, orig.eol || mod.eol);
      return {
        originalText: nextOriginal,
        modifiedText,
        hunks: computeHunks(nextOriginal, modifiedText),
      };
    }

    throw new Error(`Unsupported hunk decision "${decision}". Expected "accept" or "reject".`);
  }

  /**
   * Produces a file containing ONLY the hunks whose 0-based indices are in `acceptedIndices`,
   * reverting all other hunks to `originalText`.
   */
  function applySelectedHunks(originalText, modifiedText, acceptedIndices) {
    const acceptSet = new Set(Array.isArray(acceptedIndices) ? acceptedIndices : [...(acceptedIndices || [])]);
    const hunks = computeHunks(originalText, modifiedText);
    const orig = splitLines(originalText);
    const mod = splitLines(modifiedText);
    const nextModLines = mod.lines.slice();

    // Walk in reverse hunk order so earlier indices in nextModLines stay valid
    for (let i = hunks.length - 1; i >= 0; i--) {
      if (!acceptSet.has(i)) {
        const h = hunks[i];
        nextModLines.splice(h.modStart0, h.modCount, ...h.origLines);
      }
    }
    const hasTrailing = nextModLines.length > 0
      ? (mod.lines.length > 0 ? mod.hasTrailingNewline : orig.hasTrailingNewline)
      : false;
    return joinLines(nextModLines, hasTrailing, mod.eol || orig.eol);
  }

  // Per-file mutex in Node.js main process to prevent concurrent diff-hunk write races
  const _diskLocks = new Map();
  async function withDiffFileLock(key, fn) {
    const normKey = process.platform === 'win32' ? String(key).toLowerCase() : String(key);
    while (_diskLocks.has(normKey)) {
      await _diskLocks.get(normKey);
    }
    let release;
    const p = new Promise((r) => { release = r; });
    _diskLocks.set(normKey, p);
    try {
      return await fn();
    } finally {
      if (_diskLocks.get(normKey) === p) _diskLocks.delete(normKey);
      release();
    }
  }

  /**
   * Main-process disk operation for hunk accept/reject with:
   * - Path traversal & project root boundary check (`resolveInRoot`)
   * - Symlink rejection (`fsp.lstat`)
   * - Per-file concurrency lock (`withDiffFileLock`)
   * - Stale-diff detection (`StaleDiffError` if file on disk differs from `expectedModifiedText`)
   * - Atomic write via `safeWriteFile`
   */
  async function applyDiffHunkOnDisk({ root, rel, originalText, expectedModifiedText, hunkIndex = 0, action }) {
    if (typeof require !== 'function') throw new Error('applyDiffHunkOnDisk is only available in Node.js.');
    const fs = require('fs');
    const fsp = fs.promises;
    const tools = require('../main/tools');

    if (!root || typeof root !== 'string') throw new Error('Project root is required.');
    if (!rel || typeof rel !== 'string') throw new Error('Relative file path is required.');

    const abs = tools.resolveInRoot(root, rel);
    return withDiffFileLock(abs, async () => {
      const lst = await fsp.lstat(abs).catch((e) => {
        if (e && e.code === 'ENOENT') return null;
        throw e;
      });
      if (!lst) {
        throw new StaleDiffError(`File "${rel}" was deleted on disk since this diff was opened. Reload the diff before applying hunk changes.`);
      }
      if (lst.isSymbolicLink()) {
        throw new Error(`Refusing to modify symbolic link: ${rel}`);
      }

      const diskText = await fsp.readFile(abs, 'utf8');
      if (typeof expectedModifiedText === 'string' && diskText !== expectedModifiedText) {
        throw new StaleDiffError(`File "${rel}" was modified on disk since this diff was opened. Reload the diff before applying hunk changes.`);
      }

      const baseText = String(originalText ?? '');
      if (action === 'reject') {
        const res = applyHunkDecision(baseText, diskText, hunkIndex, 'reject');
        await tools.safeWriteFile(root, rel, res.modifiedText);
        return {
          ok: true,
          action: 'reject',
          originalText: res.originalText,
          modifiedText: res.modifiedText,
          hunks: res.hunks,
          remainingHunks: res.hunks.length,
        };
      }

      if (action === 'accept') {
        const res = applyHunkDecision(baseText, diskText, hunkIndex, 'accept');
        return {
          ok: true,
          action: 'accept',
          originalText: res.originalText,
          modifiedText: res.modifiedText,
          hunks: res.hunks,
          remainingHunks: res.hunks.length,
        };
      }

      if (action === 'reject-all') {
        await tools.safeWriteFile(root, rel, baseText);
        return {
          ok: true,
          action: 'reject-all',
          originalText: baseText,
          modifiedText: baseText,
          hunks: [],
          remainingHunks: 0,
        };
      }

      if (action === 'accept-all') {
        return {
          ok: true,
          action: 'accept-all',
          originalText: diskText,
          modifiedText: diskText,
          hunks: [],
          remainingHunks: 0,
        };
      }

      throw new Error(`Unsupported diff review action "${action}".`);
    });
  }

  return {
    StaleDiffError,
    detectEol,
    splitLines,
    joinLines,
    diffLines,
    computeHunks,
    applyHunkDecision,
    applySelectedHunks,
    applyDiffHunkOnDisk,
    withDiffFileLock,
  };
});
