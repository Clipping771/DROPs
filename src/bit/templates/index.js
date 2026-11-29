// @ts-check
'use strict';

const TEMPLATE_CONTRACT = Object.freeze(['detect', 'transform', 'verify']);

const TEMPLATES = [
  require('./fix-broken-import-path'),
  require('./fix-null-guard'),
  require('./bump-patch-dependency'),
  require('./fix-config-typo'),
  require('./fix-missing-asset-path'),
  require('./update-failing-snapshot'),
  require('./fix-dead-internal-link'),
];

function getTemplate(id) {
  return TEMPLATES.find((t) => t.id === id) || null;
}

function findMatchingTemplate(finding) {
  return TEMPLATES.find((t) => t.detect(finding)) || null;
}

/**
 * Enforce Spec Section 10 hard cap: <= 5 files and <= 100 changed lines.
 * @param {{ applied: boolean, filesChanged: string[], linesChanged?: number }} result
 */
function checkTemplateCaps(result) {
  if (!result || !result.applied) return { ok: false, reason: 'Template made no changes' };
  if ((result.filesChanged || []).length > 5) return { ok: false, reason: 'Template exceeded 5-file cap' };
  if ((result.linesChanged || 0) > 100) return { ok: false, reason: 'Template exceeded 100-line cap' };
  return { ok: true };
}

module.exports = {
  TEMPLATE_CONTRACT,
  TEMPLATES,
  getTemplate,
  findMatchingTemplate,
  checkTemplateCaps,
};
