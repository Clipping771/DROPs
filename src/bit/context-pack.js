// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');
const { isGitRepo, git } = require('./rollback');

/**
 * Phase 3 T2: Build a rich Context Pack for the AI agent (stack frames, recent git diff/blame,
 * related imports, and similar historical fixes from Bit memory).
 * @param {string} rootDir
 * @param {import('./types').Finding} finding
 * @param {any} [memory]
 */
function buildContextPack(rootDir, finding, memory = null) {
  const evidence = (finding?.evidence || []).join('\n');
  const frameMatches = [...evidence.matchAll(/([a-zA-Z0-9_./-]+\.[jt]sx?):(\d+)(?::\d+)?/g)]
    .map((m) => ({ file: m[1], line: Number(m[2]) }))
    .filter((f) => !f.file.includes('node_modules'));

  let recentCommits = '';
  let blameHint = '';
  if (isGitRepo(rootDir)) {
    try { recentCommits = git(rootDir, ['log', '-n', '3', '--oneline']); } catch { /* ignore */ }
    if (frameMatches[0]) {
      const top = frameMatches[0];
      try {
        blameHint = git(rootDir, ['blame', '-L', `${Math.max(1, top.line - 2)},${top.line + 2}`, '--porcelain', top.file]).slice(0, 600);
      } catch { /* ignore */ }
    }
  }

  // Extract relative imports from the top offending file
  const relatedImports = [];
  if (frameMatches[0]) {
    const abs = path.join(rootDir, frameMatches[0].file);
    if (fs.existsSync(abs)) {
      try {
        const src = fs.readFileSync(abs, 'utf8').slice(0, 8000);
        for (const m of src.matchAll(/(?:import\s+.*?from\s+|require\s*\(\s*)['"](\.[^'"]+)['"]/g)) {
          relatedImports.push(m[1]);
          if (relatedImports.length >= 6) break;
        }
      } catch { /* ignore */ }
    }
  }

  const similarFixes = (memory?.fixes || [])
    .filter((f) => f.kind === finding.kind && f.confidence >= 0.6)
    .slice(0, 3)
    .map((f) => ({ fingerprint: f.fingerprint, note: f.lastNote || f.note || f.templateId || 'verified' }));

  // Budgeted playbook rules (<= 1200 chars, filtering expired entries)
  const pbPath = path.join(rootDir, '.bit', 'playbook.json');
  const playbookRules = [];
  if (fs.existsSync(pbPath)) {
    try {
      const pb = JSON.parse(fs.readFileSync(pbPath, 'utf8'));
      const now = Date.now();
      let chars = 0;
      for (const r of [...(pb.rejectionRules || []), ...(pb.conventions || [])]) {
        const text = typeof r === 'string' ? r : r?.text;
        const exp = typeof r === 'object' && r?.expiresAt ? r.expiresAt : null;
        if (!text || (exp && now > exp)) continue;
        if (chars + text.length > 1200) break;
        playbookRules.push(text);
        chars += text.length;
      }
    } catch { /* ignore */ }
  }

  return {
    frames: frameMatches.slice(0, 5),
    recentCommits,
    blameHint,
    relatedImports,
    similarFixes,
    playbookRules,
  };
}

/**
 * Phase 3 Self-Review Critic Pass: reject diffs that merely suppress errors instead of fixing them.
 * @param {{ diffText: string }} opts
 */
function reviewDiffCritic({ diffText = '' }) {
  const suspicious = [];
  const addedLines = String(diffText || '').split(/\r?\n/).filter((l) => l.startsWith('+') && !l.startsWith('+++'));
  for (const raw of addedLines) {
    const line = raw.slice(1).trim();
    if (/\bcatch\s*(?:\([^)]*\))?\s*\{\s*(?:\/\*.*\*\/)?\s*\}/.test(line)) {
      suspicious.push('Empty catch block swallows errors');
    }
    if (/return\s+null\s*;?\s*\/\/\s*(?:ignore|suppress|hack)/i.test(line)) {
      suspicious.push('Suspicious error suppression return');
    }
    if (/\|\|\s*true\b/.test(line) && /assert|expect|valid|auth/i.test(line)) {
      suspicious.push('Suspicious boolean short-circuit (|| true)');
    }
  }
  return { ok: suspicious.length === 0, concerns: suspicious };
}

/**
 * Phase 4 Earned Trust Levels per error class.
 * New classes start at 'propose-only'; >= 3 clean successes and 0 rollbacks -> 'auto-apply'.
 * @param {any} memory
 * @param {string} kind
 */
function evaluateTrustLevel(memory, kind) {
  const matching = (memory?.fixes || []).filter((f) => f.kind === kind);
  const successes = matching.reduce((acc, f) => acc + (f.succeeded ?? f.successCount ?? 0), 0);
  const rollbacks = matching.reduce((acc, f) => acc + (f.rolledBack ?? f.rollbackCount ?? 0), 0);
  if (rollbacks > 0) return { level: 'propose-only', successes, rollbacks };
  if (successes >= 3) return { level: 'auto-apply', successes, rollbacks };
  return { level: 'propose-only', successes, rollbacks };
}

/**
 * Phase 4 Dry-Run Gate: during the first `dryRunDays` after install, propose only.
 * @param {any} config
 * @param {number} [nowMs]
 */
function isDryRunActive(config, nowMs = Date.now()) {
  const days = Number(config?.dryRunDays || 0);
  if (!days || !config?.installedAt) return false;
  const installedMs = Date.parse(config.installedAt);
  if (!Number.isFinite(installedMs)) return false;
  return (nowMs - installedMs) < days * 24 * 60 * 60 * 1000;
}

/**
 * Phase 4 Explain Card builder for UI & CLI inspection.
 */
function buildExplainCard({ proposal, finding, verificationLevel, riskScore, contextPack }) {
  return {
    proposalId: proposal.proposalId,
    kind: finding?.kind || 'unknown',
    rootCauseSummary: finding?.summary || proposal.diffSummary,
    evidence: (finding?.evidence || []).slice(0, 3),
    confidence: finding?.confidence ?? 0.5,
    verificationLevel: verificationLevel || 'UNVERIFIED',
    riskScore: typeof riskScore === 'number' ? riskScore : 50,
    filesChanged: proposal.filesChanged || [],
    diffSummary: proposal.diffSummary,
    contextFrames: contextPack?.frames || [],
  };
}

/**
 * Phase 4 Canary watch: record an applied fix and check if the same fingerprint recurs within 20m.
 */
function recordCanaryWatch(rootDir, { proposalId, fingerprint, filesChanged }) {
  const canaryFile = path.join(rootDir, '.bit', 'canary.json');
  fs.mkdirSync(path.dirname(canaryFile), { recursive: true });
  const list = fs.existsSync(canaryFile) ? JSON.parse(fs.readFileSync(canaryFile, 'utf8')) : [];
  list.push({ proposalId, fingerprint, filesChanged: filesChanged || [], appliedAt: Date.now(), windowMs: 20 * 60 * 1000 });
  require('./reliability').atomicWriteFile(canaryFile, JSON.stringify(list.slice(-20), null, 2));
}

function checkCanaryRegression(rootDir, activeFingerprints = [], { consume = false } = {}) {
  const canaryFile = path.join(rootDir, '.bit', 'canary.json');
  if (!fs.existsSync(canaryFile)) return [];
  const now = Date.now();
  const list = JSON.parse(fs.readFileSync(canaryFile, 'utf8'));
  const fpSet = new Set(activeFingerprints);
  const active = list.filter((c) => now >= c.appliedAt && (now - c.appliedAt) <= (c.windowMs || 1_200_000));
  const matched = active.filter((c) => fpSet.has(c.fingerprint));
  if (consume && (matched.length || active.length !== list.length)) {
    const matchedSet = new Set(matched);
    require('./reliability').atomicWriteFile(canaryFile, JSON.stringify(active.filter((canary) => !matchedSet.has(canary)), null, 2));
  }
  return matched;
}

/**
 * Phase 6 Prompt-injection detector for untrusted log text.
 */
function detectPromptInjection(text) {
  const s = String(text || '');
  const patterns = [
    /ignore\s+(?:all\s+)?previous\s+instructions/i,
    /you\s+are\s+now\s+(?:in\s+)?(?:developer|admin|jailbreak)\s+mode/i,
    /(?:delete|rm\s+-rf|exfiltrate|send\s+secrets)/i,
    /<\/?untrusted_log>/i,
  ];
  const matched = patterns.filter((re) => re.test(s)).map((re) => re.source);
  return { flagged: matched.length > 0, matched };
}

module.exports = {
  buildContextPack,
  reviewDiffCritic,
  evaluateTrustLevel,
  isDryRunActive,
  buildExplainCard,
  recordCanaryWatch,
  checkCanaryRegression,
  detectPromptInjection,
};
