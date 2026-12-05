// @ts-check
// Plain-English Living Contracts: parses natural-language invariants from DROPs.md / H2O.md
// (under `## Contracts`, `## Living Contracts`, or `## Invariants`) and compiles them into fast,
// deterministic probes run automatically after file edits.
const fs = require('fs');
const path = require('path');

const CONTRACT_HEADING_RE = /^##\s+(?:Living\s+)?(?:Contracts|Invariants)\s*$/i;
const NEXT_HEADING_RE = /^##\s+/;

function contractFiles(projectDir) {
  if (!projectDir) return [];
  const brand = require('./brand');
  const primary = brand.memoryFile(projectDir);
  const candidates = [primary, 'DROPs.md', 'H2O.md', 'AGENTS.md'];
  const seen = new Set();
  const out = [];
  for (const name of candidates) {
    if (!name || seen.has(name)) continue;
    seen.add(name);
    try {
      const abs = require('./tools').resolveInRoot(projectDir, name);
      const stat = fs.statSync(abs);
      if (stat.isFile() && stat.size <= 1024 * 1024) out.push(abs);
    } catch { /* ignore unavailable project files */ }
  }
  return out;
}

/** Extracts plain-English contract bullets from project memory files. */
function parseContracts(projectDir) {
  const contracts = [];
  for (const abs of contractFiles(projectDir)) {
    let raw = '';
    try { raw = fs.readFileSync(abs, 'utf8'); } catch { continue; }
    const lines = raw.split(/\r?\n/);
    let inSection = false;
    for (const line of lines) {
      if (CONTRACT_HEADING_RE.test(line.trim())) {
        inSection = true;
        continue;
      }
      if (inSection && NEXT_HEADING_RE.test(line.trim())) {
        inSection = false;
        continue;
      }
      if (!inSection) continue;
      const m = line.match(/^\s*(?:[-*]|\d+\.)\s+(.+)$/);
      if (m && m[1].trim()) {
        contracts.push({ text: m[1].trim(), source: path.basename(abs) });
      }
    }
  }
  return contracts;
}

function isTestFile(rel) {
  const norm = String(rel || '').replace(/\\/g, '/');
  return /(?:^|\/)(?:tests?|__tests__)\/|\.(?:test|spec)\.[jt]sx?$/i.test(norm);
}

function isSourceCodeFile(rel) {
  return /\.(?:[cm]?[jt]sx?|py|go|rs|html|css)$/i.test(String(rel || ''));
}

function findMatchingLines(content, regex) {
  const hits = [];
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (regex.test(lines[i])) {
      hits.push({ line: i + 1, snippet: lines[i].trim().slice(0, 120) });
      if (hits.length >= 3) break;
    }
  }
  return hits;
}

const BUILTIN_PROBES = [
  {
    id: 'no_raw_stack_trace',
    matchContract: (t) => /\b(stack\s*trace|raw\s*stack|err\.stack|error\.stack)\b/i.test(t) && /\b(never|no|avoid|must\s*not|don'?t)\b/i.test(t),
    checkFile: (rel, content) => {
      if (isTestFile(rel) || !isSourceCodeFile(rel)) return [];
      return findMatchingLines(content, /(?:res\.(?:json|send)\s*\([^)]*|return\s*\{[^}]*)\b(?:err|error|e)\.stack\b/);
    },
    reason: 'Raw error stack trace exposed in response/return value.',
  },
  {
    id: 'no_unsafe_dom_eval',
    matchContract: (t) => /\b(innerHTML|eval|dangerouslySetInnerHTML|xss|unsafe\s*dom)\b/i.test(t) && /\b(never|no|avoid|forbid|must\s*not|don'?t)\b/i.test(t),
    checkFile: (rel, content) => {
      if (isTestFile(rel) || !isSourceCodeFile(rel)) return [];
      return findMatchingLines(content, /(?:\.innerHTML\s*=|\beval\s*\(|new\s+Function\s*\(|dangerouslySetInnerHTML)/);
    },
    reason: 'Unsafe DOM sink or dynamic code execution detected.',
  },
  {
    id: 'no_console_log',
    matchContract: (t) => /\bconsole\.log\b/i.test(t) && /\b(never|no|avoid|forbid|must\s*not|remove|don'?t)\b/i.test(t),
    checkFile: (rel, content) => {
      if (isTestFile(rel) || !isSourceCodeFile(rel)) return [];
      if (/\bin\s+src\b/i.test(rel) === false && !String(rel).replace(/\\/g, '/').startsWith('src/')) {
        // Still check non-test source files when contract applies globally
      }
      return findMatchingLines(content, /\bconsole\.log\s*\(/);
    },
    reason: 'Debug console.log found in source file.',
  },
  {
    id: 'no_hardcoded_secrets',
    matchContract: (t) => /\b(hardcoded\s*secrets?|api\s*keys?|private\s*keys?|tokens?)\b/i.test(t) && /\b(never|no|avoid|forbid|must\s*not|don'?t)\b/i.test(t),
    checkFile: (rel, content) => {
      if (isTestFile(rel)) return [];
      return findMatchingLines(content, /(?:sk-(?:ant|proj)-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{30,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|-----BEGIN (?:RSA |EC )?PRIVATE KEY-----)/);
    },
    reason: 'Potential hardcoded secret or private key detected.',
  },
  {
    id: 'require_use_strict_or_ts_check',
    matchContract: (t) => /\b@ts-check\b/i.test(t) && /\b(must|always|require|every)\b/i.test(t),
    checkFile: (rel, content) => {
      if (isTestFile(rel) || !/\.[cm]?js$/i.test(rel)) return [];
      if (/^\s*\/\/\s*@ts-check\b/m.test(content)) return [];
      return [{ line: 1, snippet: 'Missing // @ts-check header' }];
    },
    reason: 'Missing // @ts-check directive.',
  },
];

const isUnsafeRegex = (pat) => /(\([^)]*[+*][^)]*\)\s*[+*?{]|\*\+|\+\*)/.test(pat);

/** Compiles a single plain-English contract string into an executable probe (or advisory-only if non-deterministic). */
function compileContract(contractText) {
  const text = String(contractText || '').trim();
  // Explicit pattern contract: `forbid /regex/` or `must match /regex/`
  const forbidMatch = text.match(/forbid\s+\/(.+?)\/([gimsuy]*)/i);
  if (forbidMatch && !isUnsafeRegex(forbidMatch[1])) {
    try {
      const re = new RegExp(forbidMatch[1], forbidMatch[2].replace(/[gy]/g, ''));
      return {
        text,
        kind: 'regex-forbid',
        checkFile: (rel, content) => (isTestFile(rel) ? [] : findMatchingLines(content, re)),
        reason: `Matched forbidden pattern /${forbidMatch[1]}/`,
      };
    } catch { /* fall through */ }
  }
  const requireMatch = text.match(/must\s+match\s+\/(.+?)\/([gimsuy]*)/i);
  if (requireMatch && !isUnsafeRegex(requireMatch[1])) {
    try {
      const re = new RegExp(requireMatch[1], requireMatch[2].replace(/[gy]/g, ''));
      return {
        text,
        kind: 'regex-require',
        checkFile: (rel, content) => {
          if (isTestFile(rel) || !isSourceCodeFile(rel)) return [];
          return re.test(content) ? [] : [{ line: 1, snippet: `Missing required pattern /${requireMatch[1]}/` }];
        },
        reason: `Missing required pattern /${requireMatch[1]}/`,
      };
    } catch { /* fall through */ }
  }

  for (const p of BUILTIN_PROBES) {
    if (p.matchContract(text)) {
      return { text, kind: p.id, checkFile: p.checkFile, reason: p.reason };
    }
  }
  return { text, kind: 'advisory', checkFile: null, reason: '' };
}

/** Verifies modified files against all executable Living Contracts in `projectDir`. */
function verifyFiles(projectDir, relPaths = []) {
  const rawContracts = parseContracts(projectDir);
  if (!rawContracts.length) return { total: 0, executable: 0, passed: 0, failed: 0, violations: [] };
  const compiled = rawContracts.map((c) => compileContract(c.text));
  const execProbes = compiled.filter((c) => typeof c.checkFile === 'function');
  const violations = [];
  const files = (Array.isArray(relPaths) ? relPaths : [relPaths]).filter(Boolean);

  for (const rel of files) {
    let normRel;
    let content = '';
    try {
      const abs = require('./tools').resolveInRoot(projectDir, rel);
      normRel = path.relative(projectDir, abs).replace(/\\/g, '/');
      const stat = fs.statSync(abs);
      if (!stat.isFile() || stat.size > 2 * 1024 * 1024) continue;
      content = fs.readFileSync(abs, 'utf8');
    } catch { continue; }
    for (const probe of execProbes) {
      const hits = probe.checkFile(normRel, content);
      for (const h of hits) {
        violations.push({
          contract: probe.text,
          kind: probe.kind,
          file: normRel,
          line: h.line,
          snippet: h.snippet,
          reason: probe.reason,
        });
      }
    }
  }

  return {
    total: rawContracts.length,
    executable: execProbes.length,
    passed: Math.max(0, execProbes.length - new Set(violations.map((v) => v.contract)).size),
    failed: new Set(violations.map((v) => v.contract)).size,
    violations,
  };
}

function promptSection(projectDir) {
  const list = parseContracts(projectDir);
  if (!list.length) return '';
  const compiled = list.map((c) => compileContract(c.text));
  const lines = compiled.map((c) => `- ${c.text}${c.kind !== 'advisory' ? ' [auto-enforced]' : ''}`);
  return `# Living Project Contracts (never violate these)\n${lines.join('\n')}`;
}

function formatViolations(result) {
  if (!result?.violations?.length) return '';
  const lines = result.violations.slice(0, 8).map(
    (v) => `- [${v.file}:${v.line}] ${v.reason} (Contract: "${v.contract}")`,
  );
  return `\n[Living Contract VIOLATION — fix before finishing]\n${lines.join('\n')}`;
}

module.exports = {
  parseContracts,
  compileContract,
  verifyFiles,
  promptSection,
  formatViolations,
};
