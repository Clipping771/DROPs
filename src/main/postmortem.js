// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Generate an actionable incident postmortem file when recurrent failures occur.
 * 
 * @param {string} rootDir
 * @param {{
 *   incidentId: string,
 *   fingerprint: string,
 *   failuresCount: number,
 *   errorSummary: string,
 *   attemptedFixes?: string[],
 *   suggestedStrategy?: string
 * }} opts
 * @returns {string} Relative path of the generated postmortem report
 */
function generatePostmortem(rootDir, opts) {
  const dir = path.join(rootDir, '.drops', 'postmortems');
  fs.mkdirSync(dir, { recursive: true });

  const fileName = `incident-${opts.incidentId || Date.now()}.md`;
  const fullPath = path.join(dir, fileName);

  const markdown = `# Postmortem Report — Incident ${opts.incidentId}
**Date:** ${new Date().toISOString()}  
**Error Fingerprint:** \`${opts.fingerprint}\`  
**Failure Recurrence Count:** ${opts.failuresCount}

---

## 1. Incident Summary
${opts.errorSummary || 'Repeated failure without successful automatic resolution.'}

## 2. Attempted Fixes
${(opts.attemptedFixes && opts.attemptedFixes.length) ? opts.attemptedFixes.map((f, i) => `${i + 1}. ${f}`).join('\n') : '- Automated fixes failed to pass verification.'}

## 3. Root Cause Analysis
The automated maintainer/agent failed consecutive verification attempts. Instead of silently suppressing this error, this report documents the architectural root cause.

## 4. Suggested Strategy & Prevention
${opts.suggestedStrategy || 'Inspect dependencies, update typing constraints, and add regression tests before re-attempting.'}
`;

  fs.writeFileSync(fullPath, markdown, 'utf8');
  return path.relative(rootDir, fullPath);
}

module.exports = {
  generatePostmortem,
};
