// @ts-check
'use strict';

const fs = require('fs');
const { resolveTemplateFile } = require('../guardrails');

const id = 'fix-null-guard';

function detect(finding) {
  return finding?.kind === 'null-guard' && /Cannot read propert|TypeError:.*(?:null|undefined)/i.test(finding.evidence?.[0] || finding.summary || '');
}

function transform(worktreeDir, finding) {
  const ev = `${finding.summary}\n${(finding.evidence || []).join('\n')}`;
  const locM = ev.match(/([a-zA-Z0-9_./\\-]+\.(?:js|ts|mjs|cjs)):(\d+)/);
  if (!locM) return { applied: false, filesChanged: [], reason: 'No file:line location in finding' };
  const rel = locM[1].replace(/\\/g, '/');
  const lineNo = Number(locM[2]);
  let abs;
  try { abs = resolveTemplateFile(worktreeDir, rel); }
  catch (error) { return { applied: false, filesChanged: [], reason: error.message }; }

  const raw = fs.readFileSync(abs, 'utf8');
  const lines = raw.split(/\r?\n/);
  const idx = lineNo - 1;
  if (idx < 0 || idx >= lines.length) return { applied: false, filesChanged: [], reason: 'Line out of range' };
  const line = lines[idx];
  const readingProp = ev.match(/\(reading\s+['"]([a-zA-Z_$][\w$]*)['"]\)/i)?.[1];
  const propAccess = readingProp
    ? line.match(new RegExp(`\\b([a-zA-Z_$][\\w$]*)\\.(${readingProp})\\b`))
    : line.match(/\b([a-zA-Z_$][\w$]*)\.([a-zA-Z_$][\w$]*)/);
  if (!propAccess) return { applied: false, filesChanged: [], reason: 'No simple property access found on line' };
  lines[idx] = line.replace(`${propAccess[1]}.${propAccess[2]}`, `${propAccess[1]}?.${propAccess[2]}`);
  if (lines[idx] === line) return { applied: false, filesChanged: [], reason: 'Line unchanged' };
  fs.writeFileSync(abs, lines.join(raw.includes('\r\n') ? '\r\n' : '\n'), 'utf8');
  return { applied: true, filesChanged: [rel], linesChanged: 1 };
}

module.exports = { id, detect, transform };
