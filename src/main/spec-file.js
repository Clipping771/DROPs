// Reads the requirements document a task names: numbered requirements in a table or a list, or plain bullet points.
const fs = require('fs');
const tools = require('./tools');

const ID = String.raw`(?:FR|NFR|SEC|REQ)-\d+`;
const isRequirementId = (id) => new RegExp(`^${ID}$`, 'i').test(String(id || ''));
/** "Loads in 2 seconds", "clean code": often nothing the agent can prove by a command. Listed as open, never nagged about. */
const isSoft = (id) => /^NFR-/i.test(String(id || ''));

// The task asks for what the document describes. "Fix the typo in SPEC.md" does not.
const BUILDS = /\b(?:build|implement|create|make|develop|write|follow|deliver|finish|complete|continue|according to|as described|based on|banao|banaw|baniye|toiri|implement koro|onujayi|onujaee|moto|dekhe)\b|বানাও|তৈরি|অনুযায়ী|মতো/iu;
const SPEC_NAME = /(?:^|[/\\])[^/\\]*(?:spec|requirement|prd|brief|features?|task|assignment)[^/\\]*\.(?:md|txt)$/i;
const SPEC_HEADING = /^#{1,4}\s.*\b(?:requirements?|specification|spec|features?|must have|scope)\b/im;
const OTHER_HEADING = /\b(?:out of scope|non-goals?|not included|background|glossary|references?|notes?|changelog|install\w*|setup|later|future|licen[cs]e)\b/i;

/**
 * Every numbered requirement: `| FR-1 | text |`, `- **FR-1**: text`, `### FR-1 text`. The first of an id counts.
 * @returns {{ id: string, text: string, soft?: boolean }[]}
 */
function numbered(doc) {
  const found = new Map();
  const add = (id, text) => { const clean = String(text || '').replace(/[*_`]/g, '').trim(); if (clean && !found.has(id)) found.set(id, clean); };
  for (const line of doc.split(/\r?\n/)) {
    const row = new RegExp(`^\\|\\s*(${ID})\\s*\\|\\s*([^|]+)`).exec(line) || new RegExp(`^\\s*(?:[-*•]|#{1,6}|\\d{1,2}[.)])?\\s*\\*{0,2}\\[?(${ID})\\]?\\*{0,2}\\s*(?:[:.–—-]|\\s)\\*{0,2}\\s*(\\S.+)$`).exec(line);
    if (row) add(row[1], row[2]);
  }
  return [...found].map(([id, text]) => ({ id, text }));
}

/** The bullet points of a document that has no numbers; sections about something else are left out. */
function bullets(doc) {
  const { listItem } = require('./plan-quality');
  const out = []; let skip = false, code = false;
  for (const line of doc.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) { code = !code; continue; }
    if (code) continue;
    if (/^#{1,6}\s/.test(line)) { skip = OTHER_HEADING.test(line); continue; }
    const item = skip ? '' : listItem(line).replace(/^\[[ x]\]\s*/i, '');
    if (item.length > 2) out.push(item.slice(0, 160));
  }
  return [...new Set(out)];
}

/** The requirements of several documents as one list. A number used twice for different things gets the next free one. */
function together(specs) {
  const out = new Map();
  for (const spec of specs) for (const r of spec.requirements) {
    const same = out.get(r.id);
    if (!same) { out.set(r.id, r); continue; }
    if (same.text === r.text) continue;
    const kind = r.id.replace(/\d+$/, ''), taken = specs.flatMap((s) => s.requirements).concat([...out.values()]).filter((x) => x.id.startsWith(kind)).map((x) => Number(x.id.slice(kind.length)));
    const id = `${kind}${Math.max(...taken) + 1}`;
    out.set(id, { ...r, id, text: `${r.text} (${r.id} in ${spec.name})` });
  }
  return [...out.values()];
}

/**
 * The requirements documents named in the task, read as one.
 * @returns {null | { name: string, doc: string, requirements: { id: string, text: string, soft?: boolean }[], points: string[] }}
 *   points: the bullet points of documents without numbers, or with a single one
 */
function readSpec(root, task) {
  const names = [...new Set(String(task).match(/[\w./-]+\.(?:md|txt)\b/gi) || [])].slice(0, 8);
  const builds = BUILDS.test(String(task)), specs = [];
  for (const name of names) {
    let doc;
    try { doc = fs.readFileSync(tools.resolveInRoot(root, name), 'utf8'); } catch { continue; }
    const requirements = numbered(doc).map((r) => (isSoft(r.id) ? { ...r, soft: true } : r));
    const firm = requirements.filter((r) => !r.soft).length;
    // Four or more are a specification whatever the task says; a short one only when the task is to build it.
    if (firm >= 4 || (builds && requirements.length >= 2)) { specs.push({ name, doc, requirements, points: [] }); continue; }
    if (!builds || !(SPEC_NAME.test(name) || SPEC_HEADING.test(doc))) continue;
    const points = bullets(doc).filter((p) => !new RegExp(`^\\W*${ID}`).test(p));
    if (requirements.length || points.length >= 2) specs.push({ name, doc, requirements, points: points.length >= 2 ? points : [] });
  }
  if (specs.length < 2) return specs[0] || null;
  return { name: specs.map((s) => s.name).join(', '), doc: specs.map((s) => s.doc).join('\n\n'), requirements: together(specs), points: [...new Set(specs.flatMap((s) => s.points))] };
}

module.exports = { readSpec, isRequirementId };
