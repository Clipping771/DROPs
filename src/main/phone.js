// @ts-check
// A short message to the phone of the user when a long task ends or needs an answer while nobody is at the computer.
// The user puts the address in Settings: a topic of the free ntfy app, or a Slack or Discord webhook. Without it nothing
// is ever sent. The message says only what happened, never a word of the project or the chat: it goes over a server of others.
'use strict';

const AWAY_SECONDS = 120;
const EVERY_MS = 60_000; // many chats at work must not make the phone ring all the time

/** The address when it is a safe one, else ''. */
function addressOf(value) {
  let u; try { u = new URL(String(value || '').trim()); } catch { return ''; }
  if (u.protocol !== 'https:' || u.username || u.password || u.hash) return '';
  if (/^(?:localhost|\[|\d+(?:\.\d+){3}$)/.test(u.hostname) || !u.hostname.includes('.') || u.pathname.length < 2) return '';
  return u.href;
}

/** @param {string} address @param {string} text */
async function send(address, text, fetchIt = fetch) {
  const url = addressOf(address);
  if (!url) return { ok: false, error: 'The address must start with https:// and have a name after the slash, for example https://ntfy.sh/a-long-secret-name' };
  const hook = /^(?:hooks\.slack\.com|(?:\w+\.)?discord(?:app)?\.com)$/.test(new URL(url).hostname);
  try {
    const res = await fetchIt(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000), headers: { 'Content-Type': hook ? 'application/json' : 'text/plain; charset=utf-8' }, body: hook ? JSON.stringify({ text, content: text }) : text });
    return res.ok ? { ok: true } : { ok: false, error: `The server answered ${res.status}.` };
  } catch (e) { return { ok: false, error: `Could not be sent: ${e?.name === 'TimeoutError' ? 'no answer in 8 seconds' : e.message}` }; }
}

/** `kind`: 'answer' when the user is needed, 'done' at the end. Sent only while nobody uses the computer. */
function teller({ address, idleSeconds, language = () => 'en', now = Date.now, fetchIt = fetch }) {
  let last = { at: -Infinity, kind: '' };
  return async (kind) => {
    const to = address();
    if (!to || idleSeconds() < AWAY_SECONDS) return { ok: false, skipped: true };
    // A question may follow a "done" at once; the same kind waits a minute.
    if (now() - last.at < EVERY_MS && !(kind === 'answer' && last.kind !== 'answer')) return { ok: false, skipped: true };
    last = { at: now(), kind };
    const bn = language() === 'bn';
    return send(to, kind === 'answer' ? (bn ? 'DROPs-এর আপনার উত্তর দরকার।' : 'DROPs needs your answer.') : (bn ? 'DROPs কাজ শেষ করেছে।' : 'DROPs has finished a task.'), fetchIt);
  };
}

module.exports = { addressOf, send, teller, AWAY_SECONDS };
