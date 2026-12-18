// Discipline the harness enforces itself, so a small model cannot skip it (DROPs' goal: small models doing
// excellent work through the architecture, not through hoping the model follows its prompt).
//  1. Plan first: a request with several parts gets a todo_write plan before the first edit.
//  2. DROPs looks itself: after a static web page or game changes, DROPs serves it, opens it in the browser and
//     hands the model what a user would see (problems, visible text, a screenshot) before it may finish.
'use strict';
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const providers = require('./providers');

// ---------- 1. Plan first ----------

// Things that are built from several parts (a game, an app, a page) and words that ask for a broad improvement.
const BIG = /\b(game|games|app|apps|website|site|dashboard|page|pages|landing|system|features?|3d|aaa|engine|editor|clone|portal|store|shop)\b/i;
const BIG_BN = ['গেম', 'অ্যাপ', 'এপ', 'ওয়েবসাইট', 'সাইট', 'ড্যাশবোর্ড', 'পেজ', 'সিস্টেম', 'ফিচার', 'থ্রিডি'];
const IMPROVE = /\b(improve|better|upgrade|polish|redesign|rewrite|overhaul|advanced|unnoto|unnot|sundor|valo kor|better kor|smart)\b/i;
const IMPROVE_BN = ['উন্নত', 'সুন্দর', 'ভালো কর', 'বানাও', 'তৈরি'];
const MISSING = /\b(nai|missing|lacks?|no)\b/i;
const MAKE = /\b(make|build|create|develop|design|banao|bana|toiri|quality)\b/i;
// "make the shop page" is one change; "make a chess game" has many parts. Only the latter needs a plan from "make".
const MANY_PARTS = /\b(game|games|app|apps|website|dashboard|system|3d|aaa|engine|editor|clone|portal)\b/i;

/** Whether a request has several parts, so the agent must write a plan before its first edit. */
function needsPlan(text) {
  const t = String(text || '').trim();
  if (t.length < 12) return false;
  const category = providers.inferTaskCategory(t);
  if (category === 'question') return false;
  const listed = (t.match(/^\s*(?:\d+[.)]|[-*•])\s+/gm) || []).length >= 2;
  if (listed || t.length > 280) return true;
  const big = BIG.test(t) || BIG_BN.some((w) => t.includes(w));
  const improve = IMPROVE.test(t) || IMPROVE_BN.some((w) => t.includes(w));
  if (big && (category === 'feature' || improve || MISSING.test(t))) return true;
  if (MAKE.test(t) && (MANY_PARTS.test(t) || BIG_BN.some((w) => t.includes(w)))) return true;
  const parts = (t.match(/\b(and|also|then|plus|ar|abar|tarpor)\b|,/gi) || []).length;
  return category === 'feature' && parts >= 3;
}

const PLAN_GATED = new Set(['write_file', 'edit_file', 'multi_edit', 'apply_patch', 'delete_file', 'move_file', 'rename_symbol', 'notebook_edit']);

/** Refuses the first edit of a multi-part request until there is a plan. Returns the refusal text or null. */
function planGate(session, run, toolName) {
  if (!run?.planRequired || !PLAN_GATED.has(toolName) || run.edited) return null;
  const steps = (session.data.todos || []).filter((x) => !String(x.id || '').startsWith('follow-up-'));
  const plannedNow = (session.data.todosUpdatedAt || 0) >= (run.startedAt || 0) && steps.length >= 2;
  const planOpen = steps.some((x) => x.status === 'pending' || x.status === 'in_progress');
  // One refusal is the reminder. A model that insists still gets to work (and is checked when it finishes):
  // refusing the same call again would trip the loop guard and end the run with nothing done.
  if (plannedNow || planOpen || (run.planBlocks || 0) >= 1) return null;
  run.planBlocks = (run.planBlocks || 0) + 1;
  session.emit?.('notice', { message: 'Plan first: this request has several parts; DROPs asked the agent for a plan before its first edit.' });
  return '[DROPs plan first] This request has several parts, so plan before editing. Call `todo_write` with 3-8 concrete steps '
    + '(each one a change you will make and then check; the last step: open the result and check it the way the user would), '
    + 'mark the first step in_progress, then make this edit again.';
}

// ---------- 2. DROPs looks at the page itself ----------

const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.wasm': 'application/wasm', '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.woff2': 'font/woff2',
  '.woff': 'font/woff', '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8',
};

/** Serves `root` read-only on 127.0.0.1 (a random port). Never serves dotfiles or anything outside root. */
function serveStatic(root) {
  const base = path.resolve(root);
  const server = http.createServer((req, res) => {
    let rel;
    try { rel = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname); } catch { res.writeHead(400).end(); return; }
    if (rel.endsWith('/')) rel += 'index.html';
    const abs = path.resolve(base, '.' + rel);
    const inside = abs === base || abs.startsWith(base + path.sep);
    if (!inside || rel.split('/').some((part) => part.startsWith('.') && part !== '.')) { res.writeHead(404).end(); return; }
    fs.readFile(abs, (err, data) => {
      if (err) { res.writeHead(404).end(); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(data);
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({
      url: `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`,
      close: () => /** @type {Promise<void>} */ (new Promise((r) => { server.closeAllConnections?.(); server.close(() => r(undefined)); })),
    }));
  });
}

/** Whether the model can be shown a screenshot (small local models often cannot read images). */
function canSeeImages(model) {
  const p = providers.providerOf(model);
  return !!model && p !== 'ollama' && !String(model).startsWith('lmstudio:');
}

/**
 * DROPs serves the static site, opens it, waits for it to draw, and captures what a user would see.
 * Returns { url, issue, text, images } or null when it cannot look (no browser, not a static site).
 */
async function lookAtStaticSite(session, signal, { browser = require('./browser'), settleMs = 1500 } = {}) {
  if (!session.isStaticSite?.() || !browser.available()) return null;
  const srv = await serveStatic(session.data.projectDir);
  const key = `${session.data.projectDir}::selfcheck::${Date.now()}`;
  try {
    const url = `${srv.url}/`;
    const opened = await browser.act(key, { action: 'open', url }, { signal });
    // Let scripts, WebGL scenes and animations draw their first frames before the capture.
    await new Promise((r) => setTimeout(r, settleMs));
    const shot = await browser.act(key, { action: 'screenshot' }, { signal });
    await session.emitFrame?.(key, 'DROPs checks the page').catch?.(() => {});
    const errors = String(shot.text || opened.text || '').split('\n').filter((l) => /error|failed|exception|uncaught/i.test(l)).slice(0, 6);
    return {
      url,
      issue: shot.issue || opened.issue || null,
      errors,
      text: String(shot.visibleText || opened.visibleText || shot.text || opened.text || '').slice(0, 1500),
      images: Array.isArray(shot.images) ? shot.images : [],
    };
  } finally {
    await browser.act(key, { action: 'close' }).catch(() => {});
    await srv.close();
  }
}

/** The message that hands the model DROPs' own look at the page. */
function selfCheckMessage(look, goal, withImage) {
  const problems = look.issue ? `Problem a user would hit: ${look.issue}` : look.errors.length ? `Errors on the page:\n${look.errors.join('\n')}` : 'No errors in the console or on the page.';
  return `[DROPs checked the page itself] DROPs served the project and opened it in the browser (${look.url}).\n${problems}\n`
    + `What the page shows:\n${look.text || '(nothing readable: the page may be blank or drawn only on a canvas)'}\n\n`
    + (withImage ? 'The screenshot DROPs took is attached. ' : '')
    + `Compare it with what the user asked for${goal ? ` ("${goal.slice(0, 300)}")` : ''}: is every requested part there, and does it look finished `
    + '(layout, sizes, lighting and contrast, nothing blank, broken or overlapping)? Fix anything wrong or missing, then finish. '
    + 'If it is right, say briefly what you saw. Do not claim anything this check did not show.';
}

module.exports = { needsPlan, planGate, PLAN_GATED, serveStatic, lookAtStaticSite, selfCheckMessage, canSeeImages };
