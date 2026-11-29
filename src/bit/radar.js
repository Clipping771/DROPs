// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');
const { atomicWriteFile } = require('./reliability');
const { addInboxTask } = require('./maintenance');
const { classifyDocDomain } = require('./security');

/**
 * Phase D: Build Project Profile from package.json + README.md.
 * @param {string} rootDir
 */
function buildProjectProfile(rootDir) {
  let name = path.basename(rootDir);
  /** @type {Array<{ name: string, version: string, ecosystem: string }>} */
  const dependencies = [];
  const pkgPath = path.join(rootDir, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (pkg.name) name = pkg.name;
      for (const [dep, ver] of Object.entries({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) })) {
        dependencies.push({ name: dep, version: String(ver).replace(/^[\^~>=< ]+/, ''), ecosystem: 'npm' });
      }
    } catch { /* ignore */ }
  }
  const readmePath = path.join(rootDir, 'README.md');
  const readmeExcerpt = fs.existsSync(readmePath) ? fs.readFileSync(readmePath, 'utf8').slice(0, 1200) : '';
  return { name, ecosystem: 'npm', dependencies, readmeExcerpt };
}

/**
 * Query OSV vulnerability database directly via API (never via web search).
 * @param {Array<{ name: string, version: string, ecosystem?: string }>} deps
 */
async function queryOsvVulnerabilities(deps = []) {
  const url = 'https://api.osv.dev/v1/querybatch';
  if (!classifyDocDomain(url).allowed || !deps.length) return [];
  const queries = deps.slice(0, 40).map((d) => ({
    package: { name: d.name, ecosystem: d.ecosystem || 'npm' },
    version: d.version,
  }));
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10_000);
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ queries }),
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return [];
    const data = await res.json();
    const findings = [];
    (data?.results || []).forEach((r, idx) => {
      for (const v of r?.vulns || []) {
        findings.push({
          type: 'security',
          pkg: deps[idx]?.name,
          id: v.id,
          summary: v.summary || `Vulnerability ${v.id} in ${deps[idx]?.name}`,
          source: `https://osv.dev/vulnerability/${v.id}`,
        });
      }
    });
    return findings;
  } catch {
    return [];
  }
}

/**
 * Classify a Radar item into one of 4 actionable categories.
 * @param {{ type?: string, bump?: string, summary?: string, title?: string, source?: string }} item
 * @returns {'security-patch'|'minor-update'|'major-deprecation'|'feature-idea'}
 */
function classifyRadarItem(item) {
  if (item.type === 'security' || /CVE-|GHSA-|vulnerability/i.test(`${item.summary || ''} ${item.title || ''}`)) {
    return 'security-patch';
  }
  if (item.bump === 'major' || /deprecat|breaking/i.test(`${item.summary || ''} ${item.title || ''}`)) {
    return 'major-deprecation';
  }
  if (item.bump === 'minor' || item.type === 'release') {
    return 'minor-update';
  }
  return 'feature-idea';
}

/**
 * Generate Weekly Radar Report and route feature ideas into Task Inbox (never direct code).
 * Enforces weekly search/item caps.
 * @param {string} rootDir
 * @param {Array<any>} items
 * @param {{ maxItems?: number }} [opts]
 */
function generateWeeklyRadarReport(rootDir, items = [], opts = {}) {
  const maxItems = opts.maxItems ?? 25;
  const capped = items.slice(0, maxItems).map((it) => ({ ...it, category: classifyRadarItem(it) }));
  const report = {
    generatedAt: new Date().toISOString(),
    total: capped.length,
    securityPatches: capped.filter((x) => x.category === 'security-patch'),
    minorUpdates: capped.filter((x) => x.category === 'minor-update'),
    majorDeprecations: capped.filter((x) => x.category === 'major-deprecation'),
    featureIdeas: capped.filter((x) => x.category === 'feature-idea'),
  };

  for (const idea of report.featureIdeas.slice(0, 5)) {
    addInboxTask(rootDir, {
      title: idea.title || idea.summary || 'Radar Feature Idea',
      description: `${idea.summary || ''}${idea.source ? `\nSource: ${idea.source}` : ''}`.trim(),
      category: 'feature-idea',
      priority: 'low',
      source: 'radar',
    });
  }

  atomicWriteFile(path.join(rootDir, '.bit', 'radar-report.json'), JSON.stringify(report, null, 2) + '\n');
  return report;
}

module.exports = {
  buildProjectProfile,
  queryOsvVulnerabilities,
  classifyRadarItem,
  generateWeeklyRadarReport,
};
