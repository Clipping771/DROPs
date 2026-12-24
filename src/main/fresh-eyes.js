'use strict';
// Who has worked on a picture for an hour sees what it should be, not what it is: a model calls its own crooked picture
// good, and names the same faults at once when it is shown the picture as somebody else's work. So before the user gets a
// picture made in this run, it is shown once to a model that knows only what was ordered (the working model itself, without
// its history, or the user's critic model). It only advises: the working model decides, and the user always gets the file.
const fs = require('node:fs');
const discipline = require('./harness-discipline');
const providers = require('./providers');
const { goalText } = require('./user-goal');

const LIMIT_MS = 150_000; // a model on the user's own computer thinks for about a minute over a picture
const MAX_LOOKS = 3; // in one run

function lookPrompt(goal) {
  return `Somebody ordered: "${goal}". This is one of the pictures that were delivered. You did not make it; judge it for the customer.\n`
    + 'First say in one line what you would take it for if nobody had told you.\n'
    + 'Then compare it with the real thing, part by part: is each part there, in the right place, joined to its neighbour, of the right shape and size? '
    + '(For a chart, a page or a text: is it right, complete and readable?) Name only what you can see in the picture and what matters to the customer, '
    + 'the worst first, at most 5, one line each: part, what is wrong, how it should be. Leave out what a picture cannot show: sizes in numbers, names, files, moving parts, the far side. Do not ask for more than was ordered.\n'
    + 'Last line: DELIVER or FIX.';
}

/** The judgement in the reply: null when there is none, '' when the picture is good, else the faults. */
function readJudgement(text) {
  const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const verdict = (lines.at(-1) || '').replace(/[^a-z]/gi, '').toUpperCase();
  if (verdict === 'DELIVER') return '';
  if (verdict !== 'FIX' || lines.length < 2) return null;
  return lines.slice(0, -1).slice(0, 7).map((l) => l.replace(/^[-*\d.)\s]+/, '').slice(0, 320)).join('\n- ');
}

/**
 * Faults somebody else sees in a picture the run made (`{ abs, file, mtime }`), or '' (good, seen before, not made in
 * this run, switched off, or nobody could look).
 */
async function freshLook(session, { run, opts, signal }, picture) {
  const s = session.settings?.() || {};
  const model = opts?.model || session.data.model;
  if (!run?.startedAt || s.uiCheck === false || s.designReview === false || !(picture.mtime >= run.startedAt)) return '';
  const looked = (run.freshLooks ||= new Map());
  if (looked.get(picture.abs) === picture.mtime || (run.freshCount || 0) >= MAX_LOOKS) return '';
  const critic = providers.criticModelFor(model, s);
  const who = [...new Set([critic, model])].filter((m) => m && discipline.canSeeImages(m) && !run.reviewersDown?.has(m));
  if (!who.length) return '';
  looked.set(picture.abs, picture.mtime);
  run.freshCount = (run.freshCount || 0) + 1;
  const { source } = await require('./media').readImage(picture.abs);
  for (const m of who) {
    const limit = AbortSignal.timeout(LIMIT_MS);
    try {
      const res = await session.requestModel('Fresh look', {
        model: m, system: 'You judge finished pictures for the customer who ordered them: honest, concrete, short.',
        messages: [{ role: 'user', content: [{ type: 'image', source }, { type: 'text', text: lookPrompt(goalText(session.data, 700)) }] }],
        tools: [], effort: 'low', signal: signal ? AbortSignal.any([signal, limit]) : limit, retryDelays: [],
        emit: () => {}, deps: session.deps, state: { compat: false }, web: false,
      });
      session.accountSubUsage?.(res.usage, res.model || m);
      const faults = readJudgement(res.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n'));
      if (faults === null) continue;
      if (faults) session.emit('notice', { internal: true, message: `A fresh look at ${picture.file} found faults; the agent looks at them.` });
      return faults;
    } catch (e) {
      if (signal?.aborted) throw e;
      (run.reviewersDown ||= new Set()).add(m);
      require('./logger').quiet('agent', 'fresh-look')(e);
    }
  }
  return '';
}

const advice = (file, faults) => `Somebody who saw only ${file} and the order, not your work, says:\n- ${faults}\n`
  + 'Open the picture and check each point with your own eyes. Repair the real ones, worst first, at their cause, not with a patch over them, and save the picture again. '
  + 'What you cannot repair, tell the user plainly in your answer.';

/** Before a card: the faults of the first picture that was made in this run and has not been looked at. */
async function beforeCard(session, call, files) {
  for (const f of files) {
    if (!f.image) continue;
    let mtime = 0;
    try { mtime = fs.statSync(f.abs).mtimeMs; } catch { continue; }
    const faults = await freshLook(session, { run: call.run, opts: call.opts, signal: call.ctx?.signal }, { abs: f.abs, file: f.path, mtime });
    if (faults) return advice(f.path, faults);
  }
  return '';
}

module.exports = { freshLook, beforeCard, advice, readJudgement, lookPrompt, MAX_LOOKS };
