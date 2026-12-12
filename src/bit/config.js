// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');

const TOP_KEYS = new Set([
  'version', 'enabled', 'approvers', 'wakeIntervalMinutes', 'wakeOnAppStart',
  'wakeOnLogError', 'passTimeoutMinutes', 'model', 'drops', 'host',
  'allowedActions', 'forbiddenActions', 'approvalRequiredFor',
  'budget', 'circuitBreaker', 'memory', 'logging', 'killSwitchFile',
  'verify', 'maintenance', 'trust', 'dryRunDays', 'installedAt', 'plugins', 'webhook', 'notifications', 'offsite', 'observability',
]);

const NESTED_KEYS = {
  model: new Set(['source', 'frontier', 'note', 'maxInputTokensPerCall', 'temperature']),
  drops: new Set(['cliPath', 'cliRuntime', 'headless', 'timeoutSeconds', 'worktreeRoot']),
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

  if (!Number.isFinite(cfg.wakeIntervalMinutes) || cfg.wakeIntervalMinutes < 15) {
    errors.push('wakeIntervalMinutes must be a number >= 15');
  }
  if (!Number.isFinite(cfg.passTimeoutMinutes) || cfg.passTimeoutMinutes <= 0) {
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

  if (Array.isArray(cfg.verify?.steps) && cfg.verify.steps.some((step) =>
    step?.parallelGroup !== undefined && (typeof step.parallelGroup !== 'string' || !step.parallelGroup.trim()))) {
    errors.push('verify.steps parallelGroup must be a non-empty string when supplied');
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
  if (cfg.drops?.cliRuntime !== undefined && !require('./drops-adapter').bundledArchive(cfg.drops.cliPath, cfg.drops.cliRuntime)) {
    errors.push('drops.cliRuntime must point to the installed DROPs executable beside the configured CLI archive.');
  }

  if (cfg.observability !== undefined) {
    const sources = cfg.observability;
    checkKeys(sources, new Set(['sentry', 'datadog', 'cloudwatch']), 'observability', errors);
    const slug = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value);
    const envName = (value) => typeof value === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(value);
    if (!cfg.maintenance) errors.push('Observability connectors require maintenance configuration.');
    if (sources?.sentry !== undefined) {
      const v = sources.sentry;
      checkKeys(v, new Set(['org', 'project', 'tokenEnv']), 'observability.sentry', errors);
      if (!slug(v?.org) || !slug(v?.project) || !envName(v?.tokenEnv)) errors.push('Sentry needs org, project, and tokenEnv');
    }
    if (sources?.datadog !== undefined) {
      const v = sources.datadog;
      checkKeys(v, new Set(['monitor', 'apiKeyEnv', 'appKeyEnv']), 'observability.datadog', errors);
      if (!Number.isSafeInteger(v?.monitor) || v.monitor < 1 || !envName(v.apiKeyEnv) || !envName(v.appKeyEnv)) errors.push('Datadog needs a positive monitor ID and key variable names');
    }
    if (sources?.cloudwatch !== undefined) {
      const v = sources.cloudwatch;
      checkKeys(v, new Set(['alarm']), 'observability.cloudwatch', errors);
      if (typeof v?.alarm !== 'string' || !/^[A-Za-z0-9_][A-Za-z0-9_.:/ -]{0,254}$/.test(v.alarm)) errors.push('CloudWatch needs a valid alarm name');
    }
  }

  if (cfg.offsite !== undefined) {
    checkKeys(cfg.offsite, new Set(['bucket', 'prefix']), 'offsite', errors);
    if (typeof cfg.offsite?.bucket !== 'string' || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(cfg.offsite.bucket)) {
      errors.push('offsite.bucket must be a plain S3 bucket name');
    }
    if (cfg.offsite?.prefix !== undefined && (typeof cfg.offsite.prefix !== 'string' ||
      !/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(cfg.offsite.prefix) || cfg.offsite.prefix.length > 160)) {
      errors.push('offsite.prefix must contain only plain folder names');
    }
  }

  if (cfg.notifications?.incidentAlerts !== undefined) {
    checkKeys(cfg.notifications.incidentAlerts, new Set(['channel', 'urlEnv', 'routingKeyEnv']), 'notifications.incidentAlerts', errors);
    const alerts = cfg.notifications.incidentAlerts;
    if (!['slack', 'webhook', 'pagerduty'].includes(alerts?.channel)) errors.push('notifications.incidentAlerts.channel must be slack, webhook, or pagerduty');
    const envName = (name) => typeof name === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name);
    if (alerts?.channel === 'pagerduty' ? !envName(alerts.routingKeyEnv) : !envName(alerts?.urlEnv)) {
      errors.push('Configure the incident alert credential as an environment variable name.');
    }
    if (!cfg.maintenance) errors.push('Incident alerts require the maintenance incident pipeline.');
  }

  if ('maintenance' in cfg) {
    checkKeys(cfg.maintenance, new Set(['reproCommand', 'reproRuns', 'smokeCommand', 'healthUrl', 'github', 'monitorHealth', 'watchDeployment', 'requireHandover', 'requireIndependentAcceptance', 'rollout', 'prometheus']), 'maintenance', errors);
    for (const key of ['reproCommand', 'smokeCommand']) {
      if (typeof cfg.maintenance?.[key] !== 'string' || !cfg.maintenance[key].trim()) {
        errors.push(`maintenance.${key} must be a non-empty command`);
      }
    }
    if (cfg.maintenance?.reproRuns !== undefined &&
        (!Number.isInteger(cfg.maintenance.reproRuns) || cfg.maintenance.reproRuns < 2 || cfg.maintenance.reproRuns > 5)) {
      errors.push('maintenance.reproRuns must be an integer from 2 to 5');
    }
    if (cfg.maintenance?.prometheus !== undefined) {
      const source = cfg.maintenance.prometheus;
      checkKeys(source, new Set(['url', 'tokenEnv', 'checks']), 'maintenance.prometheus', errors);
      try {
        const url = new URL(source.url);
        const loopback = ['127.0.0.1', '[::1]'].includes(url.hostname);
        if (url.username || url.password || url.search || url.hash || !url.pathname.endsWith('/api/v1/query')
            || (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:'))) throw new Error('Invalid URL');
      } catch { errors.push('Prometheus needs an HTTPS or HTTP loopback /api/v1/query URL'); }
      if (source?.tokenEnv !== undefined && (typeof source.tokenEnv !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(source.tokenEnv))) {
        errors.push('Prometheus tokenEnv must be an environment variable name');
      }
      if (!Array.isArray(source?.checks) || source.checks.length < 1 || source.checks.length > 5 ||
          source.checks.some((check) => typeof check?.name !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(check.name)
            || typeof check.query !== 'string' || !check.query.trim() || check.query.length > 512 || !Number.isFinite(check.above)) ||
          new Set(source.checks.map((check) => check.name)).size !== source.checks.length) {
        errors.push('Prometheus needs one to five uniquely named checks with a query and a finite above threshold');
      }
    }
    if (cfg.maintenance?.rollout !== undefined) {
      const rollout = cfg.maintenance.rollout;
      checkKeys(rollout, new Set(['adapterEnv', 'probeDelayMs']), 'maintenance.rollout', errors);
      if (typeof rollout?.adapterEnv !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(rollout.adapterEnv) || !cfg.maintenance.healthUrl) {
        errors.push('maintenance.rollout needs a healthUrl and a valid adapterEnv name');
      }
      if (rollout?.probeDelayMs !== undefined && (!Number.isInteger(rollout.probeDelayMs) || rollout.probeDelayMs < 0 || rollout.probeDelayMs > 30_000)) {
        errors.push('maintenance.rollout.probeDelayMs must be an integer from 0 to 30000');
      }
    }
    if (cfg.maintenance?.healthUrl !== undefined) {
      try {
        const url = new URL(cfg.maintenance.healthUrl);
        if (url.username || url.password || url.hash || url.search ||
          (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname)))) {
          throw new Error('Invalid URL');
        }
      } catch { errors.push('maintenance.healthUrl must be HTTPS or an HTTP loopback fixture URL, with no credentials, query, or fragment'); }
    }
    if (cfg.maintenance?.requireHandover !== undefined && typeof cfg.maintenance.requireHandover !== 'boolean') {
      errors.push('maintenance.requireHandover must be a boolean');
    }
    if (cfg.maintenance?.requireIndependentAcceptance !== undefined &&
        (typeof cfg.maintenance.requireIndependentAcceptance !== 'boolean' ||
          (cfg.maintenance.requireIndependentAcceptance && !cfg.maintenance.requireHandover))) {
      errors.push('maintenance.requireIndependentAcceptance must be a boolean and requires requireHandover when enabled');
    }
    if (cfg.maintenance?.monitorHealth !== undefined &&
        (typeof cfg.maintenance.monitorHealth !== 'boolean' || (cfg.maintenance.monitorHealth && !cfg.maintenance.healthUrl))) {
      errors.push('maintenance.monitorHealth must be a boolean and requires maintenance.healthUrl when enabled');
    }
    if (cfg.maintenance?.watchDeployment !== undefined && typeof cfg.maintenance.watchDeployment !== 'boolean') {
      errors.push('maintenance.watchDeployment must be a boolean');
    }
    if (cfg.maintenance?.github !== undefined) {
      const github = cfg.maintenance.github;
      checkKeys(github, new Set(['repository', 'base']), 'maintenance.github', errors);
      if (typeof github?.repository !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(github.repository)) {
        errors.push('maintenance.github.repository must be an owner/repository name');
      }
      if (typeof github?.base !== 'string' || !github.base.trim() || github.base.startsWith('-')) {
        errors.push('maintenance.github.base must be a Git branch name');
      }
    }
    if (typeof testCmd !== 'string' || !testCmd.trim() || testCmd === 'TODO-CONFIRM') {
      errors.push('Maintenance needs host.testCommand');
    }
    if (typeof cfg.drops?.cliPath !== 'string' || !cfg.drops.cliPath.trim() || cfg.drops.cliPath === 'TODO-CONFIRM') {
      errors.push('Maintenance needs drops.cliPath');
    }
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
