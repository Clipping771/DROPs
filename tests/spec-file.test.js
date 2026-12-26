// The requirements document a task names: short ones, lists, plain bullets, and requirements that are not functional.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { readSpec, isRequirementId } = require('../src/main/spec-file');
const { specRequirements, specPlanNote, mergeRequirements, evidenceNudgeAllowed } = require('../src/main/agent-evidence');

const folder = (t, files) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-spec-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  return dir;
};

test('a short specification, one written as a list, and other kinds of requirements are all read', (t) => {
  const dir = folder(t, { 'three.md': '| FR-1 | Login |\n| FR-2 | Logout |\n| FR-3 | Export |\n', 'list.md': '# App\n- **FR-1**: Log in\n- FR-2: Log out\n### SEC-1 Passwords are hashed\n1. REQ-4 - Works offline\n',
    'nfr.md': '| FR-1 | a |\n| FR-2 | b |\n| FR-3 | c |\n| FR-4 | d |\n| NFR-1 | Loads in 2 seconds |\n| SEC-1 | Passwords are hashed |\n' });
  assert.deepEqual(specRequirements(dir, 'Build three.md').map((r) => r.id), ['FR-1', 'FR-2', 'FR-3']);
  assert.deepEqual(specRequirements(dir, 'Implement list.md').map((r) => `${r.id} ${r.text}`), ['FR-1 Log in', 'FR-2 Log out', 'SEC-1 Passwords are hashed', 'REQ-4 Works offline']);
  assert.deepEqual(specRequirements(dir, 'nfr.md').map((r) => [r.id, !!r.soft]).slice(4), [['NFR-1', true], ['SEC-1', false]]);
  assert.match(specPlanNote(dir, 'Build nfr.md'), /4 functional requirements, plus 2 others[\s\S]*NFR-1: Loads in 2 seconds[\s\S]*SEC-1/);
  assert.equal(specRequirements(dir, 'Fix the typo in three.md').length, 0, 'the task is not to build it');
  assert.deepEqual(['FR-1', 'SEC-12', 'NFR-2', 'step-1', 'FR-1b', ''].map(isRequirementId), [true, true, true, false, false, false]);
});

test('plain bullet points of a specification become a checklist; other documents do not', (t) => {
  const dir = folder(t, { 'SPEC.md': '# Notes\n## Features\n- Users can log in\n- [ ] Export to PDF\n```\n- code\n```\n## Out of scope\n- Payments\n', 'README.md': '# Tool\n- fast\n- small\n', 'plan.md': '# Requirements\n1. Search\n2. Sort\n' });
  assert.deepEqual(readSpec(dir, 'Build the app in SPEC.md').points, ['Users can log in', 'Export to PDF']);
  assert.match(specPlanNote(dir, 'SPEC.md onujayi banao'), /SPEC\.md lists 2 points[\s\S]*- Export to PDF/);
  assert.deepEqual(readSpec(dir, 'create what plan.md says').points, ['Search', 'Sort']);
  for (const task of ['Fix the typo in SPEC.md', 'Write a better README.md', 'Build MISSING.md', 'Build ../../SPEC.md']) assert.equal(readSpec(dir, task), null, task);
});

test('a requirement that no command can prove is listed, but the agent is not sent back for it', () => {
  const [hard, soft] = mergeRequirements([], [{ id: 'FR-1', text: 'a' }, { id: 'NFR-1', text: 'fast', soft: true }]);
  assert.equal(evidenceNudgeAllowed({}, [hard, soft]), true);
  assert.equal(evidenceNudgeAllowed({}, [{ ...hard, status: 'verified' }, soft]), false);
});
