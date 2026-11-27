// @ts-check
// Red-Team Arena: adversarial self-attack engine that probes newly edited files
// for security sinks, concurrency hazards, unhandled edge cases, and contract violations.
const fs = require('fs');
const path = require('path');
const contracts = require('./contracts');

const ATTACK_PROBES = [
  {
    id: 'command_injection',
    severity: 'high',
    vector: 'Shell / Command Injection',
    re: /\b(?:exec|execSync|spawn|spawnSync)\s*\(\s*(?:`[^`]*\$\{|['"][^'"]*['"]\s*\+|[\s\S]{0,160}?\bshell\s*:\s*true\b)/,
    detail: 'Dynamic command string or shell:true detected; prefer execFile/execFileSync with argument array.',
  },
  {
    id: 'dom_xss_sink',
    severity: 'high',
    vector: 'DOM XSS Sink',
    re: /\.innerHTML\s*=|\binsertAdjacentHTML\s*\(|\bdangerouslySetInnerHTML\b|\beval\s*\(|new\s+Function\s*\(/,
    detail: 'Unsafe DOM/eval sink found; verify strict sanitization or textContent.',
  },
  {
    id: 'path_traversal_sink',
    severity: 'high',
    vector: 'Unvalidated Path Join / FS Write',
    re: /fs\.(?:writeFile|writeFileSync|rm|rmSync|unlink|unlinkSync)\s*\(\s*path\.join\([^)]*(?:req\.|input\.|params\.|query\.)/,
    detail: 'User-controlled path segment passed directly to filesystem mutation without resolveInRoot.',
  },
  {
    id: 'prototype_pollution',
    severity: 'medium',
    vector: 'Prototype Pollution Vector',
    re: /\[(?:key|k|prop|field)\]\s*=\s*(?:val|value|src\[|obj\[)/,
    detail: 'Dynamic bracket assignment without __proto__/constructor/prototype guard.',
  },
  {
    id: 'unbounded_collection',
    severity: 'low',
    vector: 'Unbounded In-Memory Map/Array Growth',
    re: /new\s+Map\s*\(\s*\)/,
    checkContext: (content) => !/MAX_|limit|cap|delete\(|clear\(/i.test(content),
    detail: 'Map instantiated without visible size cap or eviction policy.',
  },
  {
    id: 'unhandled_json_parse',
    severity: 'medium',
    vector: 'Unhandled JSON.parse Crash',
    re: /JSON\.parse\s*\(/,
    checkContext: (_content, lineText, prevLines) => {
      const windowText = [...prevLines.slice(-3), lineText].join('\n');
      return !/\btry\s*\{/.test(windowText) && !/\.catch\s*\(/.test(windowText);
    },
    detail: 'JSON.parse without nearby try/catch can crash on malformed input.',
  },
];

function isTestOrVendor(rel) {
  const norm = String(rel || '').replace(/\\/g, '/');
  return /(?:^|\/)(?:node_modules|dist|tests?|__tests__)\/|\.(?:test|spec)\.[jt]sx?$/i.test(norm);
}

/**
 * Runs all adversarial static + contract probes against `relPaths` inside `projectDir`.
 * Returns `{ attacksRun, survived, score, findings }`.
 */
function attackFiles(projectDir, relPaths = []) {
  const files = (Array.isArray(relPaths) ? relPaths : [relPaths]).filter(Boolean);
  const findings = [];
  let attacksRun = 0;

  for (const rel of files) {
    if (isTestOrVendor(rel)) continue;
    const abs = path.isAbsolute(rel) ? rel : path.join(projectDir, rel);
    const normRel = path.relative(projectDir, abs).replace(/\\/g, '/');
    if (normRel.startsWith('..') || !fs.existsSync(abs)) continue;
    let content = '';
    try {
      if (fs.statSync(abs).isDirectory()) continue;
      content = fs.readFileSync(abs, 'utf8');
    } catch { continue; }

    const lines = content.split(/\r?\n/);
    for (const probe of ATTACK_PROBES) {
      attacksRun++;
      for (let i = 0; i < lines.length; i++) {
        if (!probe.re.test(lines[i])) continue;
        if (probe.checkContext && !probe.checkContext(content, lines[i], lines.slice(0, i))) continue;
        findings.push({
          id: probe.id,
          severity: probe.severity,
          vector: probe.vector,
          file: normRel,
          line: i + 1,
          snippet: lines[i].trim().slice(0, 120),
          detail: probe.detail,
        });
        break; // max 1 finding per probe per file to keep reports focused
      }
    }
  }

  // Also include Living Contracts violations as Red-Team findings
  const cRes = contracts.verifyFiles(projectDir, files);
  attacksRun += cRes.executable;
  for (const v of cRes.violations) {
    findings.push({
      id: `contract_${v.kind}`,
      severity: 'high',
      vector: 'Living Contract Breach',
      file: v.file,
      line: v.line,
      snippet: v.snippet,
      detail: `${v.reason} (Contract: "${v.contract}")`,
    });
  }

  const penalty = findings.reduce((acc, f) => acc + (f.severity === 'high' ? 30 : f.severity === 'medium' ? 15 : 5), 0);
  const score = Math.max(0, 100 - penalty);
  return {
    attacksRun,
    survived: findings.length === 0,
    score,
    findings,
  };
}

function formatReport(res) {
  if (!res) return '';
  if (res.survived) {
    return `[Red-Team Arena] Tried ${res.attacksRun} adversarial probes — 0 vulnerabilities found (score: ${res.score}/100).`;
  }
  const lines = res.findings.slice(0, 10).map(
    (f) => `- [${f.severity.toUpperCase()}] ${f.vector} at ${f.file}:${f.line} — ${f.detail}`,
  );
  return `[Red-Team Arena] ${res.findings.length} finding(s) across ${res.attacksRun} probes (score: ${res.score}/100):\n${lines.join('\n')}`;
}

module.exports = {
  ATTACK_PROBES,
  attackFiles,
  formatReport,
};
