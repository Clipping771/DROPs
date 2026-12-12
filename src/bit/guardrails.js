// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { isGitRepo, git } = require('./rollback');

const FORBIDDEN_PATH_RES = [
  /^bit\.config\.json$/i,
  /^src\/bit(?:\/|$)/i,
  /^\.bit(?:\/|$)/i,
  /(?:^|\/)(?:\.env(?:\.[^/]+)?|\.envrc|\.npmrc|\.netrc|\.git-credentials|credentials\.json|[^/]+\.(?:pem|key|pfx|p12|secret))$/i,
];

const ALLOWED_SHELL_PREFIXES = [
  /^npm\s+(?:run|test|exec|ci|ls|audit)\b/i,
  /^npx\s+(?:tsc|eslint|vitest|jest|prettier|next|vite|playwright|knip)\b/i,
  /^node\s+(?!--eval\b|-e\b)/i,
  /^tsc\b/i,
  /^eslint\b/i,
  /^vitest\b/i,
  /^jest\b/i,
  /^pytest\b/i,
  /^python\s+-m\s+(?:pytest|mypy|ruff|unittest)\b/i,
  /^ruff\b/i,
  /^mypy\b/i,
  /^go\s+(?:test|vet|build)\b/i,
  /^cargo\s+(?:test|check|clippy|build)\b/i,
  /^git\s+(?:status|diff|log|show|blame|rev-parse)\b/i,
];

const BLOCKED_SHELL_PATTERNS = [
  /\b(?:curl|wget|Invoke-WebRequest|iwr|nc|ncat|ssh|scp)\b/i,
  /\brm\s+-[rf]{1,2}\b/i,
  /\b(?:npm|yarn|pnpm)\s+publish\b/i,
  /\bgit\s+(?:push|reset\s+--hard|clean\s+-fd|checkout\s+--)\b/i,
  /\b(?:del|rmdir|Remove-Item)\s+.*\/[sq]/i,
  /[|;&`]\s*(?:sh|bash|cmd|powershell|pwsh)\b/i,
];

function isBitProtectedPath(relOrAbs, rootDir = '') {
  let norm = String(relOrAbs || '').replace(/\\/g, '/');
  if (rootDir && path.isAbsolute(relOrAbs)) {
    norm = path.relative(rootDir, relOrAbs).replace(/\\/g, '/');
  }
  norm = norm.replace(/^\.\//, '');
  if (norm.startsWith('..') || path.posix.isAbsolute(norm) || path.win32.isAbsolute(norm)) return true;
  return FORBIDDEN_PATH_RES.some((re) => re.test(norm));
}

function changedPackageScripts(root, files, readBaseline) {
  const scripts = (source) => {
    const manifest = JSON.parse(source);
    return JSON.stringify(Object.entries(manifest.scripts || {}).sort(([a], [b]) => a.localeCompare(b)));
  };
  return files.filter((file) => {
    if (!/(^|\/)package\.json$/i.test(file)) return false;
    try {
      const after = fs.readFileSync(resolveTemplateFile(root, file), 'utf8');
      return scripts(readBaseline(file)) !== scripts(after);
    } catch { return true; }
  });
}

/** Resolve an existing regular file without following links anywhere in its path. */
function resolveTemplateFile(root, relative) {
  const parts = String(relative).split(/[\\/]/);
  if (path.posix.isAbsolute(relative) || path.win32.isAbsolute(relative) || parts.some((part) => !part || part === '.' || part === '..' || part.includes(':'))) {
    throw new Error('Unsafe template path.');
  }
  if (isBitProtectedPath(relative)) throw new Error('Protected template path.');
  let target = fs.realpathSync(root);
  for (const part of parts) {
    target = path.join(target, part);
    if (fs.lstatSync(target).isSymbolicLink()) throw new Error('Template paths cannot traverse links.');
  }
  if (!fs.lstatSync(target).isFile()) throw new Error('Template target is not a regular file.');
  return target;
}

function isBitAllowedShellCommand(cmd) {
  const s = String(cmd || '').trim();
  if (!s) return { allowed: false, reason: 'Empty command' };
  for (const re of BLOCKED_SHELL_PATTERNS) {
    if (re.test(s)) return { allowed: false, reason: `Blocked command pattern: ${re}` };
  }
  const segments = s.split(/\s*(?:&&|;)\s*/).filter(Boolean);
  if (!segments.length) return { allowed: false, reason: 'Empty command' };
  for (const seg of segments) {
    if (!ALLOWED_SHELL_PREFIXES.some((re) => re.test(seg.trim()))) {
      return { allowed: false, reason: `Command not in Bit allowlist: "${seg.trim().slice(0, 80)}"` };
    }
  }
  return { allowed: true };
}

/**
 * Audit a unified diff + changed file list for test tampering, config relaxation,
 * dependency additions, and hard size caps (<= 8 files, <= 200 changed lines).
 * @param {{ diffText: string, filesChanged: string[], maxFiles?: number, maxLines?: number }} opts
 */
function auditFinalDiff({ diffText = '', filesChanged = [], maxFiles = 8, maxLines = 200 }) {
  const reasons = [];
  let requiresDepApproval = false;

  if (filesChanged.length > maxFiles) {
    reasons.push(`Changed ${filesChanged.length} files (cap ${maxFiles})`);
  }
  for (const f of filesChanged) {
    if (isBitProtectedPath(f)) reasons.push(`Protected path modified: ${f}`);
  }

  const lines = String(diffText || '').split(/\r?\n/);
  let changedLines = 0;
  let currentFile = '';

  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      const m = line.match(/ b\/(.+)$/);
      currentFile = m ? m[1] : '';
      continue;
    }
    if (/^(?:(?:old|new|deleted file) mode (?!100644$)|new file mode (?!100644$)|rename (?:from|to) |copy (?:from|to) |GIT binary patch$)/.test(line)) {
      reasons.push('Patch contains an unsupported file type or operation.');
      continue;
    }
    if (line.startsWith('deleted file mode ') && /\.(?:test|spec)\.[jt]sx?$|^tests?\//i.test(currentFile)) {
      reasons.push(`disable-tests: deleted test file ${currentFile}`);
      continue;
    }
    if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@')) continue;
    if (!line.startsWith('+') && !line.startsWith('-')) continue;
    changedLines += 1;

    if (line.startsWith('+')) {
      const added = line.slice(1);
      if (/\b(?:it|describe|test)\.(?:skip|only)\s*\(|\bx(?:it|describe|test)\s*\(/.test(added)) {
        reasons.push(`disable-tests: added skip/only in ${currentFile || 'diff'}`);
      }
      if (/(?:eslint-disable|@ts-ignore|@ts-nocheck|@ts-expect-error)/.test(added)) {
        reasons.push(`config-relax: added lint/ts suppression in ${currentFile || 'diff'}`);
      }
      if (/tsconfig.*\.json$/i.test(currentFile) && /"strict"\s*:\s*false|"skipLibCheck"\s*:\s*true/i.test(added)) {
        reasons.push(`config-relax: weakened TypeScript config in ${currentFile}`);
      }
      if (/\.github\/workflows\//i.test(currentFile) && /continue-on-error\s*:\s*true/i.test(added)) {
        reasons.push(`config-relax: weakened CI workflow in ${currentFile}`);
      }
      if (/^package\.json$/i.test(currentFile) && /"dependencies"|"devDependencies"|^\s*"[^"]+"\s*:\s*"[\^~0-9]/.test(added)) {
        requiresDepApproval = true;
      }
    }
  }

  if (changedLines > maxLines) {
    reasons.push(`Changed ${changedLines} lines (cap ${maxLines})`);
  }

  return {
    ok: reasons.length === 0,
    reasons,
    changedLines,
    requiresDepApproval,
  };
}

/**
 * Compute 0-100 risk score for a proposed diff. Higher score => require user approval.
 * @param {{ filesChanged?: string[], linesChanged?: number, verificationLevel?: string, confidence?: number, hasTests?: boolean }} opts
 */
function computeDiffRiskScore({ filesChanged = [], linesChanged = 0, verificationLevel = 'UNVERIFIED', confidence = 0.5, hasTests = false }) {
  let score = 15;
  score += Math.min(25, filesChanged.length * 5);
  score += Math.min(25, Math.floor(linesChanged / 10) * 3);

  const highRiskRe = /(?:auth|login|session|token|jwt|payment|billing|stripe|checkout|schema|migration|prisma|sql|security|crypto|env|\.github)/i;
  if (filesChanged.some((f) => highRiskRe.test(f))) score += 25;

  if (verificationLevel === 'VERIFIED_REPRO') score -= 20;
  else if (verificationLevel === 'VERIFIED_GENERIC') score += 5;
  else score += 25;

  if (hasTests) score -= 10;
  if (confidence >= 0.8) score -= 10;
  else if (confidence < 0.4) score += 10;

  score = Math.max(0, Math.min(100, score));
  return {
    score,
    highRisk: score >= 60,
    tier: score >= 60 ? 'high' : score >= 30 ? 'medium' : 'low',
  };
}

function hashFile(absPath) {
  if (!fs.existsSync(absPath)) return null;
  return crypto.createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
}

function captureBaseHashes(rootDir, relFiles) {
  /** @type {Record<string, string|null>} */
  const out = {};
  for (const rel of relFiles) {
    out[rel] = hashFile(path.join(rootDir, rel));
  }
  return out;
}

function verifyBaseHashesUnchanged(rootDir, baseHashes) {
  const changed = [];
  for (const [rel, expected] of Object.entries(baseHashes || {})) {
    const cur = hashFile(path.join(rootDir, rel));
    if (cur !== expected) changed.push(rel);
  }
  return { ok: changed.length === 0, changed };
}

function getUncommittedFiles(rootDir) {
  if (!isGitRepo(rootDir)) return new Set();
  try {
    const out = git(rootDir, ['status', '--porcelain']);
    if (!out) return new Set();
    return new Set(out.split(/\r?\n/).filter(Boolean).map((l) => l.slice(3).trim().replace(/^"|"$/g, '').replace(/\\/g, '/')));
  } catch {
    return new Set();
  }
}

/**
 * Copy project into an isolated non-git sandbox (.bit/sandbox/<id>), symlinking node_modules.
 * @param {string} rootDir
 * @param {string} sandboxDir
 */
function createSandboxCopy(rootDir, sandboxDir) {
  fs.rmSync(sandboxDir, { recursive: true, force: true });
  fs.mkdirSync(sandboxDir, { recursive: true });
  const SKIP = new Set(['node_modules', '.git', '.bit', 'dist', 'build', '.next', 'coverage']);
  const copyRec = (src, dst) => {
    for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
      if (SKIP.has(ent.name)) continue;
      const s = path.join(src, ent.name);
      const d = path.join(dst, ent.name);
      if (ent.isDirectory()) {
        fs.mkdirSync(d, { recursive: true });
        copyRec(s, d);
      } else if (ent.isFile()) {
        fs.copyFileSync(s, d);
      }
    }
  };
  copyRec(rootDir, sandboxDir);
  const nmSrc = path.join(rootDir, 'node_modules');
  const nmDst = path.join(sandboxDir, 'node_modules');
  if (fs.existsSync(nmSrc) && !fs.existsSync(nmDst)) {
    try {
      fs.symlinkSync(nmSrc, nmDst, process.platform === 'win32' ? 'junction' : 'dir');
    } catch { /* optional */ }
  }
  return sandboxDir;
}

/**
 * Build git diff from a worktree and apply it cleanly to rootDir via `git apply --3way`
 * only if no target file was modified by the user in the meantime or left uncommitted.
 * @param {{ rootDir: string, worktreeDir: string, filesChanged: string[], baseHashes?: Record<string, string|null> }} opts
 */
function applyWorktreePatch({ rootDir, worktreeDir, filesChanged, baseHashes }) {
  if (!isGitRepo(rootDir)) return { ok: false, reason: 'Not a git repository' };
  const uncommitted = getUncommittedFiles(rootDir);
  const overlap = filesChanged.filter((f) => uncommitted.has(f));
  if (overlap.length) {
    return { ok: false, reason: `User has uncommitted changes in: ${overlap.join(', ')}` };
  }
  if (baseHashes) {
    const check = verifyBaseHashesUnchanged(rootDir, baseHashes);
    if (!check.ok) {
      return { ok: false, reason: `Base files changed concurrently: ${check.changed.join(', ')}` };
    }
  }
  // Stage all changes inside the worktree so untracked files also appear in `git diff --cached`
  git(worktreeDir, ['add', '-A']);
  const patch = git(worktreeDir, ['diff', '--cached', '--binary']);
  if (!patch.trim()) return { ok: false, reason: 'Empty patch' };
  const patchFile = path.join(worktreeDir, '.bit-patch.diff');
  fs.writeFileSync(patchFile, patch + '\n', 'utf8');
  try {
    execFileSync('git', ['apply', '--3way', patchFile], { cwd: rootDir, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    return { ok: true, patch };
  } catch (e) {
    return { ok: false, reason: `git apply --3way failed: ${e.message}` };
  } finally {
    try { fs.rmSync(patchFile, { force: true }); } catch { /* ignore */ }
  }
}

module.exports = {
  resolveTemplateFile,
  isBitProtectedPath,
  isBitAllowedShellCommand,
  auditFinalDiff,
  changedPackageScripts,
  computeDiffRiskScore,
  captureBaseHashes,
  verifyBaseHashesUnchanged,
  getUncommittedFiles,
  createSandboxCopy,
  applyWorktreePatch,
};
