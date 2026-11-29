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

/**
 * Phase G: Build live Bit Dashboard telemetry snapshot.
 */
function buildBitDashboard(rootDir) {
  const proposals = loadProposals(path.join(rootDir, '.bit', 'proposals'));
  const { memory } = loadMemory(path.join(rootDir, '.bit', 'memory', 'bit-memory.json'));
  const inbox = listInboxTasks(rootDir);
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
  buildBitDashboard,
  generateWeeklyReport,
};
