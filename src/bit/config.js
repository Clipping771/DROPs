// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');

const TOP_KEYS = new Set([
  'version', 'enabled', 'approvers', 'wakeIntervalMinutes', 'wakeOnAppStart',
  'wakeOnLogError', 'passTimeoutMinutes', 'model', 'drops', 'host',
  'allowedActions', 'forbiddenActions', 'approvalRequiredFor',
  'budget', 'circuitBreaker', 'memory', 'logging', 'killSwitchFile',
  'verify', 'trust', 'dryRunDays', 'installedAt', 'plugins', 'webhook', 'notifications',
]);

const NESTED_KEYS = {
  model: new Set(['source', 'frontier', 'note', 'maxInputTokensPerCall', 'temperature']),
  drops: new Set(['cliPath', 'headless', 'timeoutSeconds', 'worktreeRoot']),
  host: new Set(['testCommand', 'logFiles', 'branchPrefix']),
  budget: new Set(['maxFixesPerDay', 'maxProposalsPerDay', 'maxTokensPerDay', 'maxCostPerDayUsd']),
  circuitBreaker: new Set(['maxRollbacksPer24h']),
  memory: new Set(['path', 'maxBytes', 'maxFixRecords']),
  logging: new Set(['auditPath', 'rotateAtBytes']),
};

function checkKeys(obj, allowed, prefix, errors) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    errors.push(`${prefix || 'config'} must be an object`);
    return;
  }
  for (const k of Object.keys(obj)) {
    if (!allowed.has(k)) errors.push(`Unknown config field: ${prefix ? `${prefix}.${k}` : k}`);
  }
}

/**
 * Validate a parsed bit.config.json object against Spec Section 6 + approvers contract.
 * @param {unknown} raw
 * @returns {{ valid: boolean, errors: string[], reportOnlyReasons: string[] }}
 */
function validateConfig(raw) {
  const errors = [];
  const reportOnlyReasons = [];

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { valid: false, errors: ['Config must be a JSON object'], reportOnlyReasons };
  }
  /** @type {Record<string, any>} */
  const cfg = raw;
  checkKeys(cfg, TOP_KEYS, '', errors);

  if (cfg.version !== 1) errors.push('version must be 1');
  if (typeof cfg.enabled !== 'boolean') errors.push('enabled must be a boolean');

  if (!Array.isArray(cfg.approvers) || cfg.approvers.length === 0) {
    errors.push('approvers must be a non-empty array of strings');
  } else if (cfg.approvers.some((a) => typeof a !== 'string' || !a.trim())) {
    errors.push('approvers must contain only non-empty strings');
  }

  if (typeof cfg.wakeIntervalMinutes !== 'number' || cfg.wakeIntervalMinutes < 15) {
    errors.push('wakeIntervalMinutes must be a number >= 15');
  }
  if (typeof cfg.passTimeoutMinutes !== 'number' || cfg.passTimeoutMinutes <= 0) {
    errors.push('passTimeoutMinutes must be a positive number');
  }

  for (const [section, allowed] of Object.entries(NESTED_KEYS)) {
    if (!(section in cfg)) { errors.push(`Missing config section: ${section}`); continue; }
    checkKeys(cfg[section], allowed, section, errors);
  }

  if (cfg.budget && typeof cfg.budget === 'object') {
    for (const k of ['maxFixesPerDay', 'maxProposalsPerDay', 'maxTokensPerDay', 'maxCostPerDayUsd']) {
      if (typeof cfg.budget[k] !== 'number' || cfg.budget[k] < 0) {
        errors.push(`budget.${k} must be a non-negative number`);
      }
    }
  }

  if (cfg.circuitBreaker && (typeof cfg.circuitBreaker.maxRollbacksPer24h !== 'number' || cfg.circuitBreaker.maxRollbacksPer24h < 1)) {
    errors.push('circuitBreaker.maxRollbacksPer24h must be >= 1');
  }

  if (cfg.memory && typeof cfg.memory === 'object') {
    if (typeof cfg.memory.maxBytes !== 'number' || cfg.memory.maxBytes <= 0) errors.push('memory.maxBytes must be > 0');
    if (typeof cfg.memory.maxFixRecords !== 'number' || cfg.memory.maxFixRecords <= 0) errors.push('memory.maxFixRecords must be > 0');
  }

  if (cfg.logging && (typeof cfg.logging.rotateAtBytes !== 'number' || cfg.logging.rotateAtBytes <= 0)) {
    errors.push('logging.rotateAtBytes must be > 0');
  }

  if (cfg.model && (typeof cfg.model.maxInputTokensPerCall !== 'number' || cfg.model.maxInputTokensPerCall <= 0)) {
    errors.push('model.maxInputTokensPerCall must be > 0');
  }
  if (cfg.drops && (typeof cfg.drops.timeoutSeconds !== 'number' || cfg.drops.timeoutSeconds <= 0)) {
    errors.push('drops.timeoutSeconds must be > 0');
  }

  const applyEnabled = Array.isArray(cfg.allowedActions) && cfg.allowedActions.includes('apply-template-fix');
  const testCmd = cfg.host?.testCommand;
  if (applyEnabled && (typeof testCmd !== 'string' || !testCmd.trim())) {
    errors.push('host.testCommand is required when apply-template-fix is enabled');
  } else if (testCmd === 'TODO-CONFIRM') {
    reportOnlyReasons.push('host.testCommand is TODO-CONFIRM (report-only)');
  }

  if (cfg.drops?.cliPath === 'TODO-CONFIRM') {
    reportOnlyReasons.push('drops.cliPath is TODO-CONFIRM (report-only)');
  }

  if (typeof cfg.killSwitchFile !== 'string' || !cfg.killSwitchFile.trim()) {
    errors.push('killSwitchFile must be a non-empty string');
  }

  return { valid: errors.length === 0, errors, reportOnlyReasons };
}

/**
 * Load and validate bit.config.json from a project root.
 * @param {string} rootDir
 */
function loadConfig(rootDir) {
  const filePath = path.join(rootDir, 'bit.config.json');
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const validation = validateConfig(raw);
  return { filePath, config: raw, ...validation };
}

module.exports = { validateConfig, loadConfig };
