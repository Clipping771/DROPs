// @ts-check
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { atomicWriteFile } = require('./reliability');

const historyFile = (root) => path.join(root, '.bit', 'observation-history.json');

function monitoringHistory(root) {
  try { return JSON.parse(fs.readFileSync(historyFile(root), 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return { days: [], lastSuccessAt: null, longestGapMs: null };
    throw error;
  }
}

function recordObservationPass(root, successful, now = Date.now()) {
  const history = monitoringHistory(root);
  const timestamp = new Date(now).toISOString();
  const day = timestamp.slice(0, 10);
  let entry = history.days.find((item) => item.day === day);
  if (!entry) {
    entry = { day, successful: 0, unsuccessful: 0 };
    history.days.push(entry);
  }
  if (successful) {
    entry.successful++;
    const last = Date.parse(history.lastSuccessAt);
    if (Number.isFinite(last) && now >= last) history.longestGapMs = Math.max(history.longestGapMs ?? 0, now - last);
    history.lastSuccessAt = timestamp;
  } else entry.unsuccessful++;
  history.days = history.days.sort((a, b) => a.day.localeCompare(b.day)).slice(-90);
  atomicWriteFile(historyFile(root), JSON.stringify(history));
}

module.exports = { monitoringHistory, recordObservationPass };
