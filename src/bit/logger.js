// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { scrubValue } = require('./scrub');

const DEFAULT_ROTATE_BYTES = 5 * 1024 * 1024;

/**
 * Build a contract-shaped AuditRecord (always includes `actor`).
 * @param {{ event: string, actor?: string|null, proposalId?: string|null, policyClass?: import('./types').PolicyClass|null, traceId?: string|null, details?: Record<string, unknown> }} opts
 * @returns {import('./types').AuditRecord}
 */
function createAuditRecord({ event, actor = 'system', proposalId = null, policyClass = null, traceId = null, details = {} }) {
  return scrubValue({
    timestamp: new Date().toISOString(),
    event,
    actor,
    proposalId,
    policyClass,
    ...(traceId ? { traceId } : {}),
    details,
  });
}

/**
 * Append a redacted JSONL audit record, rotating at rotateAtBytes (default 5 MB).
 * @param {string} auditPath
 * @param {import('./types').AuditRecord} record
 * @param {{ rotateAtBytes?: number }} [opts]
 * @returns {{ rotated: boolean }}
 */
function appendAudit(auditPath, record, opts = {}) {
  const rotateAt = opts.rotateAtBytes ?? DEFAULT_ROTATE_BYTES;
  fs.mkdirSync(path.dirname(auditPath), { recursive: true });
  let rotated = false;

  if (fs.existsSync(auditPath)) {
    const size = fs.statSync(auditPath).size;
    if (size >= rotateAt) {
      const rotatedPath = `${auditPath}.${Date.now()}.bak`;
      fs.renameSync(auditPath, rotatedPath);
      rotated = true;
    }
  }

  let prevHash = 'GENESIS';
  if (fs.existsSync(auditPath)) {
    const lines = fs.readFileSync(auditPath, 'utf8').split(/\r?\n/).filter(Boolean);
    if (lines.length) {
      try { prevHash = JSON.parse(lines[lines.length - 1]).hash || prevHash; } catch { /* ignore */ }
    }
  }

  const safeRecord = scrubValue(record);
  const payloadStr = JSON.stringify({ ...safeRecord, prevHash });
  const hash = crypto.createHash('sha256').update(payloadStr).digest('hex');
  fs.appendFileSync(auditPath, JSON.stringify({ ...safeRecord, prevHash, hash }) + '\n', 'utf8');
  return { rotated };
}

function verifyAuditChain(auditPath) {
  if (!fs.existsSync(auditPath)) return { ok: true, count: 0 };
  const lines = fs.readFileSync(auditPath, 'utf8').split(/\r?\n/).filter(Boolean);
  let expectedPrev = 'GENESIS';
  for (let i = 0; i < lines.length; i++) {
    try {
      const rec = JSON.parse(lines[i]);
      if (!rec.hash) continue; // backward-compatible with pre-chain records
      const { hash, ...rest } = rec;
      if (rec.prevHash && rec.prevHash !== expectedPrev && i > 0) {
        return { ok: false, brokenAt: i, reason: 'prevHash mismatch' };
      }
      const computed = crypto.createHash('sha256').update(JSON.stringify(rest)).digest('hex');
      if (computed !== hash) return { ok: false, brokenAt: i, reason: 'hash mismatch' };
      expectedPrev = hash;
    } catch {
      return { ok: false, brokenAt: i, reason: 'corrupt JSONL' };
    }
  }
  return { ok: true, count: lines.length };
}

/**
 * Read the last N audit records for status reporting.
 * @param {string} auditPath
 * @param {number} [limit]
 * @returns {import('./types').AuditRecord[]}
 */
function readAuditTail(auditPath, limit = 10) {
  if (!fs.existsSync(auditPath)) return [];
  const lines = fs.readFileSync(auditPath, 'utf8').split(/\r?\n/).filter(Boolean);
  return lines.slice(-limit).map((l) => {
    try { return JSON.parse(l); } catch { return null; }
  }).filter(Boolean);
}

module.exports = { createAuditRecord, appendAudit, readAuditTail, verifyAuditChain, DEFAULT_ROTATE_BYTES };
