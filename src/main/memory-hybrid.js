// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');
const codegraph = require('./codegraph');

/**
 * Standard BM25 tokenization: lowercases, removes non-alphanumeric, splits words.
 * @param {string} text
 * @returns {string[]}
 */
function tokenize(text) {
  if (!text || typeof text !== 'string') return [];
  // Split camelCase and PascalCase into separate word tokens, and lowercase
  const expanded = text.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
  return expanded
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}_.-]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

/**
 * BM25 index for fast in-memory hybrid keyword retrieval over workspace files.
 */
class BM25Index {
  constructor(k1 = 1.5, b = 0.75) {
    this.k1 = k1;
    this.b = b;
    /** @type {Map<string, { len: number, path: string, content: string }>} */
    this.docs = new Map();
    /** @type {Map<string, Map<string, number>>} term -> docPath -> termFrequency */
    this.inverted = new Map();
    this.avgDocLen = 0;
  }

  /**
   * Add or replace a document in the index.
   * @param {string} docPath
   * @param {string} content
   */
  addDocument(docPath, content) {
    if (!docPath || typeof content !== 'string') return;
    const tokens = tokenize(content);
    const len = tokens.length;
    if (len === 0) return;

    // Remove old terms if doc already exists
    if (this.docs.has(docPath)) {
      this.removeDocument(docPath);
    }

    this.docs.set(docPath, { len, path: docPath, content });

    // Calculate term frequencies
    /** @type {Map<string, number>} */
    const tfMap = new Map();
    for (const t of tokens) {
      tfMap.set(t, (tfMap.get(t) || 0) + 1);
    }

    for (const [term, freq] of tfMap.entries()) {
      if (!this.inverted.has(term)) {
        this.inverted.set(term, new Map());
      }
      this.inverted.get(term)?.set(docPath, freq);
    }

    // Update average document length
    let totalLen = 0;
    for (const d of this.docs.values()) totalLen += d.len;
    this.avgDocLen = totalLen / Math.max(1, this.docs.size);
  }

  /**
   * Remove a document from the index.
   * @param {string} docPath
   */
  removeDocument(docPath) {
    const existing = this.docs.get(docPath);
    if (!existing) return;
    this.docs.delete(docPath);

    for (const [term, postList] of this.inverted.entries()) {
      postList.delete(docPath);
      if (postList.size === 0) this.inverted.delete(term);
    }
  }

  /**
   * Query the BM25 index.
   * @param {string} query
   * @param {number} topK
   * @returns {Array<{ path: string, score: number, snippet: string }>}
   */
  search(query, topK = 10) {
    const queryTokens = tokenize(query);
    if (!queryTokens.length || !this.docs.size) return [];

    const scores = new Map();
    const N = this.docs.size;

    for (const term of queryTokens) {
      const posting = this.inverted.get(term);
      if (!posting) continue;

      const df = posting.size;
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));

      for (const [docPath, freq] of posting.entries()) {
        const doc = this.docs.get(docPath);
        if (!doc) continue;
        const numerator = freq * (this.k1 + 1);
        const denominator = freq + this.k1 * (1 - this.b + this.b * (doc.len / Math.max(1, this.avgDocLen)));
        const termScore = idf * (numerator / denominator);
        scores.set(docPath, (scores.get(docPath) || 0) + termScore);
      }
    }

    const sorted = Array.from(scores.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, topK);

    return sorted.map(([p, score]) => {
      const doc = this.docs.get(p);
      const lines = (doc?.content || '').split('\n');
      const snippet = lines.slice(0, 10).join('\n');
      return { path: p, score: Math.round(score * 100) / 100, snippet };
    });
  }
}

/** Cache of workspace indexes: rootDir -> BM25Index */
const workspaceIndexes = new Map();

/**
 * Build or retrieve a cached BM25 index for a workspace root.
 * @param {string} rootDir
 * @param {string[]} [fileList]
 * @returns {BM25Index}
 */
function getOrBuildIndex(rootDir, fileList) {
  const kept = workspaceIndexes.get(rootDir) || { idx: new BM25Index(), seen: new Map() };
  const { idx, seen } = kept;
  const files = new Set(fileList || scanCandidateFiles(rootDir));
  for (const rel of [...seen.keys()]) if (!files.has(rel)) { idx.removeDocument(rel); seen.delete(rel); }
  for (const rel of files) {
    let state = '';
    try {
      const full = path.join(rootDir, rel), stat = fs.statSync(full);
      state = `${stat.mtimeMs}:${stat.size}`;
      if (seen.get(rel) === state) continue;
      idx.removeDocument(rel);
      if (stat.size < 500000) idx.addDocument(rel, fs.readFileSync(full, 'utf8'));
    } catch { idx.removeDocument(rel); }
    seen.set(rel, state);
  }

  workspaceIndexes.set(rootDir, kept);
  return idx;
}

/**
 * Scan workspace for text/code files (excluding node_modules, .git, etc.).
 * @param {string} rootDir
 * @returns {string[]}
 */
function scanCandidateFiles(rootDir) {
  const result = [];
  const skip = new Set(['node_modules', '.git', 'dist', 'build', '.bit', '.drops', '.turbo']);

  function walk(dir, relPrefix = '') {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      if (skip.has(ent.name)) continue;
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        walk(path.join(dir, ent.name), rel);
      } else if (ent.isFile() && /\.(js|ts|jsx|tsx|json|html|css|md|py|go|rs|c|cpp|h|java)$/i.test(ent.name)) {
        result.push(rel);
        if (result.length >= 1000) return; // budget limit
      }
    }
  }

  walk(rootDir);
  return result;
}

/**
 * Hybrid retrieval combining BM25 keyword search + AST Symbol & Graph references.
 * @param {string} rootDir
 * @param {string} query
 * @param {{ topK?: number, symbolWeight?: number }} [opts]
 * @returns {Array<{ path: string, score: number, reason: string, snippet?: string }>}
 */
function hybridSearch(rootDir, query, opts = {}) {
  const topK = opts.topK || 10;
  const index = getOrBuildIndex(rootDir);
  const bm25Results = index.search(query, topK * 2);

  // AST Symbol match via codegraph
  /** @type {Map<string, { path: string, score: number, reason: string, snippet?: string }>} */
  const combined = new Map();

  // 1. Ingest BM25 scores
  for (const r of bm25Results) {
    combined.set(r.path, {
      path: r.path,
      score: r.score,
      reason: 'keyword match (BM25)',
      snippet: r.snippet,
    });
  }

  // 2. Query AST Symbol graph for words in query
  const tokens = tokenize(query).filter((t) => t.length >= 3);
  let g;
  try { g = codegraph.buildGraph(rootDir); } catch { /* ignore */ }

  if (g) {
    for (const tok of tokens) {
      try {
        const uses = codegraph.symbolUses(g, tok);
        if (uses) {
          const files = [...(uses.defined || []), ...(uses.used || [])];
          for (const f of files) {
            const existing = combined.get(f);
            if (existing) {
              existing.score += 2.5; // Boost score if token is an exact AST identifier
              existing.reason += ` + AST symbol '${tok}'`;
            } else {
              combined.set(f, {
                path: f,
                score: 3.0,
                reason: `AST symbol declaration/reference '${tok}'`,
              });
            }
          }
        }
      } catch { /* ignore AST query errors */ }
    }
  }

  return Array.from(combined.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}

/**
 * Atomic persistent write of memory objects.
 * Prevents corruption on unexpected process shutdown.
 * @param {string} filePath
 * @param {any} data
 */
function saveAtomicJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

module.exports = {
  tokenize,
  BM25Index,
  getOrBuildIndex,
  hybridSearch,
  saveAtomicJson,
};
