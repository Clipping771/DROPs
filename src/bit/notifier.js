// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');
const { loadProposals } = require('./planner');
const { loadMemory } = require('./memory-store');
const { listInboxTasks } = require('./maintenance');

/**
 * Phase G: Dispatch external notification to Slack/Discord/webhook if configured.
 */
async function dispatchExternalNotification(config, { title, body }) {
  const url = config?.notifications?.webhookUrl;
  if (!url) return { sent: false, reason: 'No webhookUrl configured' };
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 5000);
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: `*[${title}]* ${body}`, content: `**[${title}]** ${body}` }),
      signal: ctrl.signal,
    });
    clearTimeout(t);
    return { sent: res.ok, status: res.status };
  } catch (e) {
    return { sent: false, reason: e.message };
  }
}

// Store delivery state alongside the incident. The generic relay receives an idempotency key.
async function deliverIncidentAlerts(rootDir, config, incidents, nowMs) {
  const alert = config.notifications?.incidentAlerts;
  if (!alert) return;
  const { saveIncident } = require('./incident-maintenance');
  const { checkKillSwitch } = require('./killswitch');
  let attempted = 0;
  for (const incident of incidents) {
    if (attempted === 3) break;
    const stop = checkKillSwitch(rootDir, config);
    if (stop.killed || stop.disabled) break;
    const rollback = ['rolled-back', 'recovery-required'].includes(incident.rollout?.status);
    const kind = rollback ? 'rollout-' + incident.rollout.status
      : incident.deployment && incident.deployment.status !== 'healthy' ? 'deployment-' + incident.deployment.status : incident.status;
    if (!['awaiting-approval', 'blocked', 'interrupted', 'deployment-regressed', 'deployment-unreachable', 'deployment-version-mismatch', 'rollout-rolled-back', 'rollout-recovery-required'].includes(kind)) continue;
    const event = `${incident.id}:${kind}:${rollback ? Date.parse(incident.rollout.startedAt) : incident.attempts ?? 0}`;
    const previous = incident.alertDelivery;
    if (previous?.event === event && (previous.sentAt || nowMs < previous.nextAttemptAt)) continue;
    attempted++;
    const state = { event, attempts: (previous?.event === event ? previous.attempts : 0) + 1, sentAt: null, nextAttemptAt: null, error: null };
    const result = await sendIncidentAlert(alert, event, kind, incident.id);
    if (result.ok) state.sentAt = new Date(nowMs).toISOString();
    else {
      state.nextAttemptAt = nowMs + Math.min(3_600_000, 60_000 * 2 ** Math.min(state.attempts - 1, 6));
      state.error = result.reason;
    }
    incident.alertDelivery = state;
    saveIncident(rootDir, incident);
  }
}

async function sendIncidentAlert(alert, event, kind, incidentId) {
  const title = `Bit incident ${incidentId.slice(0, 12)} is ${kind}`;
  try {
    const pager = alert.channel === 'pagerduty';
    const destination = pager ? 'https://events.pagerduty.com/v2/enqueue' : process.env[alert.urlEnv];
    const url = new URL(destination);
    const local = ['127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.username || url.password || url.hash || (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))) {
      return { ok: false, reason: 'Invalid alert destination' };
    }
    if (alert.channel === 'slack' && url.origin !== 'https://hooks.slack.com') return { ok: false, reason: 'Invalid Slack destination' };
    const key = pager ? process.env[alert.routingKeyEnv] : null;
    if (pager && !key) return { ok: false, reason: 'PagerDuty routing key is missing' };
    const body = pager ? { event_action: 'trigger', routing_key: key, dedup_key: event,
      payload: { summary: title, source: incidentId, severity: 'error' } }
      : alert.channel === 'slack' ? { text: title } : { idempotencyKey: event, incidentId, kind, title };
    const response = await fetch(url, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { 'content-type': 'application/json', 'idempotency-key': event },
      body: JSON.stringify(body),
    });
    await response.body?.cancel();
    return { ok: response.ok, reason: response.ok ? null : `HTTP ${response.status}` };
  } catch { return { ok: false, reason: 'Alert delivery could not complete' }; }
}

function repairMetrics(rootDir, incidents = require('./incident-maintenance').listIncidents(rootDir)) {
  const attempted = incidents.filter((incident) => incident.attempts > 0);
  const terminal = attempted.filter((incident) => ['verified', 'blocked', 'interrupted'].includes(incident.status));
  const verified = terminal.filter((incident) => incident.status === 'verified').length;
  const durations = terminal.filter((incident) => incident.status === 'verified')
    .map((incident) => Date.parse(incident.verifiedAt) - Date.parse(incident.firstSeenAt))
    .filter((ms) => Number.isFinite(ms) && ms >= 0);
  return {
    meanTimeToVerificationMs: durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : null,
    timedVerifications: durations.length,
    observedIncidents: incidents.length,
    attemptedIncidents: attempted.length,
    completedIncidents: terminal.length,
    verifiedIncidents: verified,
    verifiedShare: terminal.length ? verified / terminal.length : null,
    awaitingApproval: incidents.filter((incident) => incident.status === 'awaiting-approval').length,
    deployedHealthy: incidents.filter((incident) => incident.deployment?.status === 'healthy').length,
  };
}

/**
 * Phase G: Build live Bit Dashboard telemetry snapshot.
 */
function buildBitDashboard(rootDir, {
  proposals = loadProposals(path.join(rootDir, '.bit', 'proposals')),
  inbox = listInboxTasks(rootDir),
  incidents = undefined,
} = {}) {
  const { memory } = loadMemory(path.join(rootDir, '.bit', 'memory', 'bit-memory.json'));
  const radarPath = path.join(rootDir, '.bit', 'radar-report.json');
  const radar = fs.existsSync(radarPath) ? JSON.parse(fs.readFileSync(radarPath, 'utf8')) : null;

  const byClass = {};
  for (const f of memory.fixes || []) {
    byClass[f.kind] = (byClass[f.kind] || 0) + 1;
  }

  return {
    pendingProposals: proposals.filter((p) => p.status === 'pending').length,
    appliedProposals: proposals.filter((p) => p.status === 'applied').length,
    rolledBackProposals: proposals.filter((p) => p.status === 'rolled-back').length,
    daily: memory.daily,
    repairMetrics: repairMetrics(rootDir, incidents),
    topErrorClasses: Object.entries(byClass).sort((a, b) => b[1] - a[1]).slice(0, 5),
    inboxCount: inbox.filter((x) => x.status === 'pending').length,
    radarSummary: radar ? { generatedAt: radar.generatedAt, total: radar.total } : null,
  };
}

/**
 * Phase G: Weekly human-readable summary report.
 */
function generateWeeklyReport(rootDir) {
  const dash = buildBitDashboard(rootDir);
  return {
    generatedAt: new Date().toISOString(),
    ...dash,
    summaryText: `Bit Weekly: ${dash.appliedProposals} applied, ${dash.pendingProposals} pending, ${dash.rolledBackProposals} rolled back, ${dash.inboxCount} inbox items.`,
  };
}

module.exports = {
  dispatchExternalNotification,
  deliverIncidentAlerts,
  repairMetrics,
  buildBitDashboard,
  generateWeeklyReport,
};
