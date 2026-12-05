// @ts-check
'use strict';

const fs = require('fs');
const { resolveTemplateFile } = require('../guardrails');

const id = 'update-failing-snapshot';

function detect(finding) {
  const ev = `${finding?.summary || ''}\n${(finding?.evidence || []).join('\n')}`;
  return finding?.kind === 'snapshot-mismatch' && !/AssertionError|Expected .* toBe/i.test(ev);
}

function transform(worktreeDir, finding) {
  const ev = `${finding.summary}\n${(finding.evidence || []).join('\n')}`;
  const m = ev.match(/Snapshot\s+([^\s:]+\.snap)\s+expected\s+"([^"]+)"\s+got\s+"([^"]+)"/i);
  if (!m) return { applied: false, filesChanged: [], reason: 'Could not extract snapshot diff' };
  const [, relSnap, oldVal, newVal] = m;
  let abs;
  try { abs = resolveTemplateFile(worktreeDir, relSnap); }
  catch (error) { return { applied: false, filesChanged: [], reason: error.message }; }
  const raw = fs.readFileSync(abs, 'utf8');
  if (!raw.includes(oldVal)) return { applied: false, filesChanged: [], reason: 'Previous snapshot value not found' };
  fs.writeFileSync(abs, raw.replace(oldVal, newVal), 'utf8');
  return { applied: true, filesChanged: [relSnap], linesChanged: 1 };
}

module.exports = { id, detect, transform };
