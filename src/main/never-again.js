// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');
const lessons = require('./lessons');
const { saveAtomicJson } = require('./memory-hybrid');

/**
 * @typedef {Object} NeverAgainRule
 * @property {string} id Unique rule identifier, e.g. "NAR-001"
 * @property {string} pattern Regex or string describing the forbidden pattern
 * @property {string} reason Why this pattern caused failure in the past
 * @property {string} [filePath] Project-relative source file. Legacy rules apply across changed files.
 * @property {string} [regressionTestPath] Path to generated regression test
 * @property {number} failuresSeen Number of times this failure occurred
 * @property {boolean} approved Whether developer approved this rule
 * @property {string} createdAt ISO timestamp
 */

/**
 * Returns path to project's never-again rules file.
 * @param {string} rootDir
 * @returns {string}
 */
function rulesPath(rootDir) {
  return require('./tools').resolveInRoot(rootDir, '.drops/never-again-rules.json');
}

/**
 * Load all Never-Again rules for the project.
 * @param {string} rootDir
 * @returns {NeverAgainRule[]}
 */
function loadRules(rootDir) {
  const p = rulesPath(rootDir);
  try {
    const raw = fs.readFileSync(p, 'utf8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.some((r) => typeof r?.pattern !== 'string' || !r.pattern)) {
      throw new Error('Invalid Never-Again rules file.');
    }
    return parsed;
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

/**
 * Save Never-Again rules atomically.
 * @param {string} rootDir
 * @param {NeverAgainRule[]} rules
 */
function saveRules(rootDir, rules) {
  const p = rulesPath(rootDir);
  saveAtomicJson(p, rules);
}

/**
 * Register a candidate Never-Again rule from a failure.
 * Also registers candidate lesson in Lessons v3.
 * 
 * @param {string} rootDir
 * @param {{
 *   pattern: string,
 *   reason: string,
 *   failingSnippet?: string,
 *   filePath?: string,
 *   approved?: boolean
 * }} opts
 * @returns {NeverAgainRule}
 */
function registerFailureRule(rootDir, opts) {
  if (typeof opts?.pattern !== 'string' || !opts.pattern.trim() || opts.pattern.length > 512 ||
      typeof opts.reason !== 'string' || !opts.reason.trim() || opts.reason.length > 1000) {
    throw new Error('A rule needs a pattern up to 512 characters and a reason up to 1000 characters.');
  }
  const expression = new RegExp(opts.pattern, 'i');
  if (opts.failingSnippet !== undefined && (typeof opts.failingSnippet !== 'string' ||
      opts.failingSnippet.length > 64 * 1024 || !expression.test(opts.failingSnippet))) {
    throw new Error('The pattern must match the supplied failing snippet.');
  }
  const filePath = opts.filePath === undefined ? undefined : projectRelativeFile(rootDir, opts.filePath);
  const lockTarget = rulesPath(rootDir);
  fs.mkdirSync(path.dirname(lockTarget), { recursive: true });
  return require('./store').withFileLockSync(lockTarget, () => registerRule(rootDir, opts, filePath));
}

function projectRelativeFile(rootDir, file) {
  if (typeof file !== 'string' || !file.trim() || path.isAbsolute(file) || path.win32.isAbsolute(file)) {
    throw new Error('Use a project-relative file path.');
  }
  const resolved = require('./tools').resolveInRoot(rootDir, file);
  const relative = path.relative(rootDir, resolved).split(path.sep).join('/');
  if (!relative) throw new Error('A Never-Again rule must target a file.');
  return relative;
}

/** @param {string} rootDir @param {Parameters<typeof registerFailureRule>[1]} opts @param {string} [filePath] */
function registerRule(rootDir, opts, filePath) {
  const rules = loadRules(rootDir);
  const existing = rules.find((r) => r.pattern === opts.pattern && r.filePath === filePath);

  if (existing) {
    existing.failuresSeen += 1;
    saveRules(rootDir, rules);
    return existing;
  }

  const id = `NAR-${String(rules.length + 1).padStart(3, '0')}`;
  /** @type {NeverAgainRule} */
  const newRule = {
    id,
    pattern: opts.pattern,
    reason: opts.reason,
    ...(filePath ? { filePath } : {}),
    failuresSeen: 1,
    approved: opts.approved !== false,
    createdAt: new Date().toISOString(),
  };

  if (filePath && newRule.approved) newRule.regressionTestPath = writeRegressionTest(rootDir, newRule);

  rules.push(newRule);
  try { saveRules(rootDir, rules); }
  catch (error) {
    if (newRule.regressionTestPath) {
      try { fs.unlinkSync(require('./tools').resolveInRoot(rootDir, newRule.regressionTestPath)); } catch { /* retain the original save error */ }
    }
    throw error;
  }

  // Cross-register in Lessons v3 for prompt instruction
  lessons.add(`Never again: ${opts.reason} (Pattern: ${opts.pattern})`, 'never-again-engine', '', {
    scope: 'project',
    projectDir: rootDir,
  });

  return newRule;
}

/** @param {string} rootDir @param {NeverAgainRule} rule */
function writeRegressionTest(rootDir, rule) {
  const rel = '.drops/never-again/' + rule.id.toLowerCase() + '.test.cjs';
  const file = require('./tools').resolveInRoot(rootDir, rel);
  const testContent = [
    "const assert = require('node:assert/strict');",
    "const fs = require('node:fs');",
    "const path = require('node:path');",
    "const test = require('node:test');",
    '',
    'test(' + JSON.stringify(rule.id + ': ' + rule.reason) + ', () => {',
    "  const root = fs.realpathSync(path.resolve(__dirname, '../..'));",
    '  const target = fs.realpathSync(path.resolve(root, ' + JSON.stringify(rule.filePath) + '));',
    '  const rel = path.relative(root, target);',
    "  assert.ok(rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));",
    '  const stat = fs.statSync(target);',
    "  assert.ok(stat.isFile() && stat.size <= 2 * 1024 * 1024, 'Expected a source file up to 2 MiB');",
    "  assert.doesNotMatch(fs.readFileSync(target, 'utf8'), new RegExp(" + JSON.stringify(rule.pattern) + ", 'i'));",
    '});',
    '',
  ].join('\n');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, testContent, { flag: 'wx' });
  return rel;
}

/**
 * Check if proposed file content violates any active Never-Again rule.
 * @param {string} rootDir
 * @param {string} filePath
 * @param {string} content
 * @returns {{ ok: boolean, violation?: NeverAgainRule }}
 */
function checkContentViolations(rootDir, filePath, content, rules = loadRules(rootDir)) {
  for (const rule of rules) {
    if (!rule.approved || (rule.filePath && rule.filePath !== filePath)) continue;
    try {
      const re = new RegExp(rule.pattern, 'i');
      if (re.test(content)) {
        return { ok: false, violation: rule };
      }
    } catch {
      // Fallback to substring
      if (content.toLowerCase().includes(rule.pattern.toLowerCase())) {
        return { ok: false, violation: rule };
      }
    }
  }
  return { ok: true };
}

/** @param {string} rootDir @param {string[]} changedFiles @param {{ includeRegisteredFiles?: boolean }} [options] */
function verifyFiles(rootDir, changedFiles, { includeRegisteredFiles = false } = {}) {
  let rules;
  try { rules = loadRules(rootDir).filter((rule) => rule.approved); }
  catch (error) { return ['Never-Again rules could not load: ' + error.message]; }
  if (!rules.length) return [];
  const failures = [];
  const targets = new Set(changedFiles);
  if (includeRegisteredFiles) {
    for (const rule of rules) if (rule.filePath) targets.add(rule.filePath);
  }
  for (const file of targets) {
    let relative;
    try {
      relative = projectRelativeFile(rootDir, file);
      if (!rules.some((rule) => !rule.filePath || rule.filePath === relative)) continue;
      const full = require('./tools').resolveInRoot(rootDir, relative);
      const stat = fs.statSync(full);
      if (!stat.isFile() || stat.size > 2 * 1024 * 1024) throw new Error('Expected a source file up to 2 MiB.');
      const { violation } = checkContentViolations(rootDir, relative, fs.readFileSync(full, 'utf8'), rules);
      if (violation) failures.push(relative + ' violates Never-Again rule [' + violation.id + ']: ' + violation.reason);
    } catch (error) {
      if (error.code !== 'ENOENT' || rules.some((rule) => rule.filePath && rule.filePath === relative)) {
        failures.push('Never-Again could not verify ' + file + ': ' + error.message);
      }
    }
  }
  return failures;
}

module.exports = {
  loadRules,
  saveRules,
  registerFailureRule,
  checkContentViolations,
  verifyFiles,
};
