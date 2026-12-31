// A picture the model's server does not take must not end the task. Every request sends the whole chat again, so one
// such picture made each later request fail too, also after "Continue". It stays in the chat; only the request goes
// without it, and the model is told that it has not seen it.
const { STOPPED_BY_ERROR, modelSeesImages } = require('./agent-shared');

const TOOL_NOTE = '[DROPs] A picture from a tool belongs here. This model did not get it, so you have not seen it: do not describe it and do not say that it looks right. Check with what tools report as text, and tell the user that the look was not checked.';
const USER_NOTE = '[DROPs] The user sent a picture here. This model did not get it, so you have not seen it: say so, and ask for its content in words if the work needs it.';

/** Which picture is left out for which model. In memory only: after a restart the picture is tried again. */
const leftOut = new WeakMap();
/** Message -> the copy of it without pictures. The same copy each time, so the start of the request stays the same. */
const copies = new WeakMap();

const isPicture = (block) => block?.type === 'image';
const isOut = (block, model) => !!leftOut.get(block)?.has(model);
const allPictures = (messages) => messages.flatMap((m) => (Array.isArray(m.content) ? m.content.filter(isPicture) : []));

/** The pictures no answer has come to yet: the server has never shown that it takes them. */
function unanswered(messages) {
  let from = messages.length;
  while (from > 0) {
    const m = messages[from - 1];
    const text = Array.isArray(m.content) ? m.content.find((b) => b?.type === 'text')?.text : m.content;
    if (m.role === 'assistant' && !String(text || '').startsWith(STOPPED_BY_ERROR)) break;
    from--;
  }
  return allPictures(messages.slice(from));
}

/** The chat as this model gets it. */
function messagesFor(session, t) {
  const { messages } = session.data, { model } = t.opts, blind = !modelSeesImages(model);
  const hide = (b) => isPicture(b) && (isOut(b, model) || t.run.noPictures === model || (blind && b._toolImage));
  let changed = false;
  const sent = messages.map((m) => {
    if (!Array.isArray(m.content) || !m.content.some(hide)) return m;
    changed = true;
    const content = m.content.map((b) => (hide(b) ? (b._toolImage ? TOOL_NOTE : USER_NOTE) : b));
    const old = copies.get(m);
    if (old && old.key.length === content.length && old.key.every((b, i) => b === content[i])) return old.copy;
    const copy = { ...m, content: content.map((b) => (typeof b === 'string' ? { type: 'text', text: b } : b)) };
    copies.set(m, { key: content, copy });
    return copy;
  });
  return changed ? sent : messages;
}

/**
 * After a failed request: is a picture the likely cause? Yes when the server says so, or when it keeps failing since a
 * picture came that no answer has followed. Then the next try goes without. True when there is something new to try.
 */
function tryWithout(session, t, err) {
  const { run } = t, { model } = t.opts, status = err?.status;
  if (err?.partialStream || run.pictureTrial) return false;
  // An error inside a stream that has begun has no status: its words count.
  const named = (!status || [200, 400, 404, 415, 422, 500, 501].includes(status)) && /\b(?:images?|image_url|vision|multi-?modal)\b/i.test(String(err.message || ''));
  const failing = status === 500 || ([502, 503, 504].includes(status) && run.serverCutoffRetries >= 1); // one more try with it first
  const blind = !modelSeesImages(model);
  const pictures = (named ? allPictures(session.data.messages) : failing ? unanswered(session.data.messages) : [])
    .filter((b) => !isOut(b, model) && !(blind && b._toolImage));
  if (!pictures.length) return false;
  for (const b of pictures) leftOut.set(b, (leftOut.get(b) || new Set()).add(model));
  run.pictureTrial = { model, pictures };
  session.emit('notice', { transient: true, message: 'The model server fails since a picture came; trying without it…' });
  return true;
}

/** The request went through. If it was the one without the picture, the picture was the cause: this turn sends no more of them. */
function worked(session, t) {
  const trial = t.run.pictureTrial;
  t.run.pictureTrial = null;
  if (trial?.model !== t.opts.model) return;
  t.run.noPictures = trial.model;
  session.emit('notice', { message: 'The server of this model did not take a picture, so the work goes on without it. If the look matters, pick a model that reads pictures.' });
}

/** It failed without the picture as well: the picture was not the cause, so it is sent again next time. */
function gaveUp(t) {
  const trial = t.run.pictureTrial;
  t.run.pictureTrial = null;
  for (const b of trial?.pictures || []) leftOut.get(b)?.delete(trial.model);
}

module.exports = { messagesFor, tryWithout, worked, gaveUp };
