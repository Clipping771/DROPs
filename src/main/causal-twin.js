// @ts-check
// Live Causal Digital Twin & Self-Healing Runtime Monitor:
// 1. Maps UI selectors / IPC channels / API routes / symbols -> handler files -> downstream blast radius.
// 2. Observes live runtime console/network/terminal errors and creates deduplicated micro-fix tickets.
const fs = require('fs');
const codegraph = require('./codegraph');
const guards = require('./guards');

const MAX_RUNTIME_TICKETS = 50;

/**
 * Traces a UI selector, IPC channel, API route, or symbol through the repository's code graph
 * to show entry points, handler files, and downstream blast radius before editing.
 */
function traceCausalChain(projectDir, query) {
  const q = String(query || '').trim();
  if (!projectDir || !fs.existsSync(projectDir)) throw new Error('Valid projectDir is required.');
  if (!q) throw new Error('Query (selector, route, IPC channel, or symbol) is required.');

  const graph = codegraph.buildGraph(projectDir);
  const entryMatches = [];
  const qLower = q.toLowerCase();
  for (const [file, text] of graph.text || []) {
    const lines = String(text || '').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].toLowerCase().includes(qLower)) {
        entryMatches.push({
          file: String(file).replace(/\\/g, '/'),
          line: i + 1,
          text: lines[i].trim().slice(0, 140),
        });
        if (entryMatches.length >= 20) break;
      }
    }
    if (entryMatches.length >= 20) break;
  }

  const handlerFiles = [...new Set(entryMatches.map((m) => m.file).filter(Boolean))];
  const impactedSet = new Set();
  for (const f of handlerFiles) {
    impactedSet.add(f);
    try {
      const deps = codegraph.dependents(graph, f);
      for (const d of Array.isArray(deps) ? deps : []) impactedSet.add(d);
    } catch { /* best-effort */ }
  }

  const impactedFiles = [...impactedSet];
  const riskLevel = impactedFiles.length >= 8 ? 'high' : impactedFiles.length >= 3 ? 'medium' : 'low';

  return {
    query: q,
    indexedFiles: graph?.files?.size || 0,
    entryMatches,
    handlerFiles,
    impactedFiles,
    blastRadiusCount: impactedFiles.length,
    riskLevel,
  };
}

class SelfHealingMonitor {
  constructor(projectDir) {
    this.projectDir = projectDir;
    /** @type {Map<string, { id: string, signature: string, source: string, message: string, frames: string[], count: number, firstSeen: number, lastSeen: number, status: string }>} */
    this.tickets = new Map();
  }

  recordRuntimeError({ source = 'browser', message = '', stack = '', url = '' } = {}) {
    const msg = String(message || '').trim().slice(0, 500);
    if (!msg) return null;
    const combined = `${msg}\n${stack || ''}`;
    const frames = this.projectDir ? guards.projectFrames(combined, this.projectDir) : [];
    const signature = `${source}:${msg.replace(/\d+/g, '#').slice(0, 140)}`;
    const now = Date.now();
    const existing = this.tickets.get(signature);
    if (existing) {
      existing.count += 1;
      existing.lastSeen = now;
      if (frames.length && !existing.frames.length) existing.frames = frames;
      return existing;
    }
    const ticket = {
      id: `heal_${now.toString(36)}_${require('crypto').randomBytes(4).toString('hex')}`,
      signature,
      source,
      message: msg,
      url: String(url || '').slice(0, 200),
      frames,
      count: 1,
      firstSeen: now,
      lastSeen: now,
      status: 'open',
    };
    this.tickets.set(signature, ticket);
    while (this.tickets.size > MAX_RUNTIME_TICKETS) {
      const oldest = this.tickets.keys().next().value;
      if (oldest === undefined) break;
      this.tickets.delete(oldest);
    }
    return ticket;
  }

  listTickets() {
    return [...this.tickets.values()].sort((a, b) => b.lastSeen - a.lastSeen);
  }

  markResolved(id) {
    for (const t of this.tickets.values()) {
      if (t.id === id) { t.status = 'resolved'; return true; }
    }
    return false;
  }
}

module.exports = {
  traceCausalChain,
  SelfHealingMonitor,
};
