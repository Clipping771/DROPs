// @ts-check
'use strict';

const fs = require('node:fs');
const { loadConfig } = require('../bit/config');
const { cleanRevision, trackedFile, policyDigest, writeHandover } = require('../bit/handover');
const { scrubText } = require('../bit/scrub');
const { runProof } = require('./proof-engine');
const { acceptanceFile } = require('../bit/acceptance');

async function prepareHandover(root, planFile) {
  if (fs.statSync(planFile).size > 256 * 1024) throw new Error('Handover plan exceeds the size limit.');
  const plan = JSON.parse(fs.readFileSync(planFile, 'utf8'));
  const loaded = loadConfig(root);
  if (!loaded.valid || !loaded.config.maintenance) throw new Error(loaded.errors.join('; ') || 'Configure Bit maintenance first.');
  const revision = cleanRevision(root);
  const policy = policyDigest(loaded.config);
  if (!Array.isArray(plan?.requirements) || !plan.requirements.length || plan.requirements.length > 30) {
    throw new Error('Provide between 1 and 30 requirements with committed tests.');
  }
  const ids = new Set();
  const independent = loaded.config.maintenance.requireIndependentAcceptance
    || plan.requirements.some((entry) => entry?.acceptance !== undefined);
  const baselines = plan.requirements.map((entry) => {
    if (typeof entry?.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(entry.id) || ids.has(entry.id)
      || typeof entry.text !== 'string' || !entry.text.trim() || entry.text.length > 2000
      || typeof entry.test !== 'string' || !/\.(?:test|spec)\.[cm]?js$/.test(entry.test)) {
      throw new Error('Each requirement needs a unique ID, description, and Node test file.');
    }
    ids.add(entry.id);
    return {
      id: entry.id, text: scrubText(entry.text), test: trackedFile(root, revision, entry.test),
      ...(independent ? { acceptance: { test: entry.acceptance, sha256: acceptanceFile(root, entry.acceptance).sha256 } } : {}),
    };
  });
  const artifacts = {};
  for (const name of ['architecture', 'decisions', 'runbook']) {
    if (plan[name] !== undefined) artifacts[name] = trackedFile(root, revision, plan[name]);
  }
  const proof = await runProof(root, {
    requirements: baselines.map(({ id, text }) => ({ id, text, category: 'functional' })),
    mappings: baselines.map(({ id, test }) => ({ reqId: id, kind: 'test', target: test })),
    independentTests: independent ? Object.fromEntries(baselines.map(({ id, acceptance }) => [id, acceptance])) : undefined,
  });
  if (!proof.overallVerified) {
    const failed = proof.requirements.find((requirement) => requirement.status !== 'PASS');
    throw new Error(`Handover blocked: ${proof.summary}${failed ? ` (${failed.reqId}: ${scrubText(failed.evidence)})` : ''}`);
  }
  if (independent && baselines.some(({ acceptance }) => acceptanceFile(root, acceptance.test).sha256 !== acceptance.sha256)) {
    throw new Error('Acceptance inputs changed during handover verification.');
  }
  if (cleanRevision(root) !== revision || policyDigest(loadConfig(root).config) !== policy) {
    throw new Error('The project or maintenance policy changed during verification.');
  }
  const manifest = {
    version: 1, revision, policyDigest: policy, artifacts, verifiedAt: new Date().toISOString(),
    requirements: baselines.map((baseline, index) => ({
      ...baseline, status: proof.requirements[index].status, runCount: proof.requirements[index].runCount,
    })),
  };
  writeHandover(root, manifest);
  return manifest;
}

module.exports = { prepareHandover };
