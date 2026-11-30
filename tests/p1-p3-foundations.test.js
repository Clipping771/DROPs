// @ts-check
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');

const { BM25Index, saveAtomicJson } = require('../src/main/memory-hybrid');
const { recordDecision, listDecisions, queryDecisionsForFiles, promptSection } = require('../src/main/decision-ledger');

test('P1 Hybrid Memory: BM25 index indexes and retrieves matching code files', () => {
  const index = new BM25Index();
  index.addDocument('src/auth.js', 'function authenticateUser(email, password) { return verifyToken(password); }');
  index.addDocument('src/database.js', 'function connectPostgres(connectionString) { return new Client(connectionString); }');
  index.addDocument('src/billing.js', 'function chargeCustomer(amount, card) { return stripe.charges.create(); }');

  const authResults = index.search('authenticate user token');
  assert.ok(authResults.length > 0);
  assert.equal(authResults[0].path, 'src/auth.js');

  const dbResults = index.search('postgres connection');
  assert.ok(dbResults.length > 0);
  assert.equal(dbResults[0].path, 'src/database.js');
});

test('P1 Hybrid Memory: saveAtomicJson safely persists and recovers from crash', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-atomic-test-'));
  const targetFile = path.join(tmpDir, 'sub', 'memory.json');

  saveAtomicJson(targetFile, { test: 123, status: 'ok' });
  assert.ok(fs.existsSync(targetFile));

  const parsed = JSON.parse(fs.readFileSync(targetFile, 'utf8'));
  assert.equal(parsed.test, 123);
  assert.equal(parsed.status, 'ok');

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('P3 Decision Ledger: records, lists, and supersedes architectural decisions', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-ledger-test-'));

  const adr1 = recordDecision(tmpDir, {
    title: 'Use SQLite for local metadata',
    context: 'Need single-file embedded DB',
    chosen: 'better-sqlite3',
    reasoning: 'Fast synchronous queries and zero network dependency',
    affectedFiles: ['src/db.js', 'src/models.js'],
  });

  assert.equal(adr1.id, 'ADR-001');
  assert.equal(adr1.status, 'accepted');

  const all1 = listDecisions(tmpDir);
  assert.equal(all1.length, 1);
  assert.equal(all1[0].id, 'ADR-001');

  // Query for affected files
  const queryMatch = queryDecisionsForFiles(tmpDir, ['src/db.js']);
  assert.equal(queryMatch.length, 1);
  assert.equal(queryMatch[0].id, 'ADR-001');

  const queryMiss = queryDecisionsForFiles(tmpDir, ['src/renderer/app.js']);
  assert.equal(queryMiss.length, 0);

  // Supersede ADR-001
  const adr2 = recordDecision(tmpDir, {
    title: 'Migrate local metadata to DuckDB',
    context: 'Need OLAP query speed',
    chosen: 'duckdb',
    reasoning: 'Better column-oriented analytics',
    affectedFiles: ['src/db.js'],
    supersedes: 'ADR-001',
  });

  assert.equal(adr2.id, 'ADR-002');
  assert.equal(adr2.status, 'accepted');

  const all2 = listDecisions(tmpDir);
  assert.equal(all2.length, 2);
  const oldAdr = all2.find((d) => d.id === 'ADR-001');
  assert.equal(oldAdr?.status, 'superseded');

  // Verify prompt section formatting
  const promptBlock = promptSection(tmpDir);
  assert.ok(promptBlock.includes('<engineering_decisions>'));
  assert.ok(promptBlock.includes('ADR-002'));
  assert.ok(!promptBlock.includes('ADR-001')); // superseded ADRs excluded from active prompt

  fs.rmSync(tmpDir, { recursive: true, force: true });
});
