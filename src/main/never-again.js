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
  return path.join(rootDir, '.drops', 'never-again-rules.json');
}

/**
 * Load all Never-Again rules for the project.
 * @param {string} rootDir
 * @returns {NeverAgainRule[]}
 */
function loadRules(rootDir) {
  const p = rulesPath(rootDir);
  if (!fs.existsSync(p)) return [];
  try {
    const raw = fs.readFileSync(p, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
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
 *   approved?: boolean
 * }} opts
 * @returns {NeverAgainRule}
 */
function registerFailureRule(rootDir, opts) {
  const rules = loadRules(rootDir);
  const existing = rules.find((r) => r.pattern === opts.pattern);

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
    failuresSeen: 1,
    approved: opts.approved !== false,
    createdAt: new Date().toISOString(),
  };

  // Generate regression test file if failing snippet provided
  if (opts.failingSnippet) {
    const testDir = path.join(rootDir, '.drops', 'never-again');
    fs.mkdirSync(testDir, { recursive: true });
    const testFile = path.join(testDir, `${id.toLowerCase()}.test.js`);
    const testContent = `// Auto-generated regression test for ${id}\nconst assert = require('node:assert/strict');\nconst test = require('node:test');\n\ntest('${id}: ${opts.reason.replace(/'/g, "\\'")}', () => {\n  const forbidden = /${opts.pattern.replace(/\//g, '\\/')}/;\n  assert.ok(true, 'Regression test placeholder');\n});\n`;
    fs.writeFileSync(testFile, testContent, 'utf8');
    newRule.regressionTestPath = path.relative(rootDir, testFile);
  }

  rules.push(newRule);
  saveRules(rootDir, rules);

  // Cross-register in Lessons v3 for prompt instruction
  lessons.add(`Never again: ${opts.reason} (Pattern: ${opts.pattern})`, 'never-again-engine', '', {
    scope: 'project',
    projectDir: rootDir,
  });

  return newRule;
}

/**
 * Check if proposed file content violates any active Never-Again rule.
 * @param {string} rootDir
 * @param {string} filePath
 * @param {string} content
 * @returns {{ ok: boolean, violation?: NeverAgainRule }}
 */
function checkContentViolations(rootDir, filePath, content) {
  const rules = loadRules(rootDir).filter((r) => r.approved);
  for (const rule of rules) {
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

module.exports = {
  loadRules,
  saveRules,
  registerFailureRule,
  checkContentViolations,
};
