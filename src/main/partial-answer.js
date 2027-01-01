// What a model had written when its answer was cut off, and whether it is only repeating itself.

const CHECK_EVERY = 1500; // characters of new thinking between two looks
const PIECE = 160, REPEATS = 5, WINDOW = 9000;
const KEEP_THOUGHTS = 3000;

// A free model wrote whole programs in its thoughts and then once more into the files: 44,000 tokens and 12 minutes
// before the first file (30 December 2026). In 27 long thoughts, plain thinking had at most 74 lines of code.
const DRAFT_FROM = 15_000, DRAFT_LINES = 100;
const CODE_LINE = /^\s*(?:(?:const|let|var|function|async|if|for|while|return|import|export|class|def|from|await|try|switch|case|public|private|#include)\b.*[;{(:=)]|[}\])]+[;,)]*|<\/?[a-z][\w-]*[^>]*>.*|[.#@]?[\w-][\w .#:>-]*\{.*|[\w-]+\s*:\s*[^;]+;)\s*$/;

// After a failed check a small model looked for the cause in its head for 414 s and never ran anything (30 December 2026).
// Of 1,082 stored thoughts after a failure 21 were longer than this.
const STUCK_FROM = 10_000;

/** True when the thinking has become the program itself. Such a line is short; a long one is no line of a draft. */
function draftsCode(thinking) {
  const text = String(thinking);
  return text.length >= DRAFT_FROM && text.split('\n').filter((l) => l.length < 400 && CODE_LINE.test(l)).length >= DRAFT_LINES;
}

/** True when the end of the thinking has been written word for word several times already. */
function repeatsItself(thinking) {
  const recent = String(thinking).slice(-WINDOW), piece = recent.slice(-PIECE);
  // A row of dashes, spaces or digits is a table or a list, not a thought.
  if (piece.length < PIECE || new Set(piece.match(/[\p{L}]{3,}/gu) || []).size < 5) return false;
  let count = 0;
  for (let at = recent.indexOf(piece); at >= 0; at = recent.indexOf(piece, at + 1)) count++;
  return count >= REPEATS;
}

/**
 * Follows one answer while it is written. `signal` ends the request when the user stops it or the thinking goes in circles;
 * with `canWrite` also when a program is drafted in the thoughts that could be written into its file right away, and with
 * `failed` (the last check failed, nothing was changed since) when it only thinks about the cause and tries nothing.
 */
function followAnswer(signal, { canWrite = false, failed = false } = {}) {
  const circle = new AbortController();
  let drafting = false, stuck = false;
  let text = '', thinking = '', called = false, looked = 0, heard = Date.now();
  return {
    signal: signal ? AbortSignal.any([signal, circle.signal]) : circle.signal,
    note(type, p) {
      if (/-delta$/.test(type)) heard = Date.now();
      if (type === 'text-delta') text += p?.text || '';
      else if (type === 'input-delta') called = true;
      else if (type === 'thinking-delta') {
        thinking += p?.text || '';
        if (!text && !called && thinking.length - looked >= CHECK_EVERY) { looked = thinking.length; if (repeatsItself(thinking)) circle.abort(); else if (canWrite && draftsCode(thinking)) { drafting = true; circle.abort(); } else if (canWrite && failed && thinking.length >= STUCK_FROM) { stuck = true; circle.abort(); } }
      }
    },
    thoughts: () => thinking,
    /** The error of a cut answer, with what was written so far. */
    explain(err) {
      if (circle.signal.aborted && !signal?.aborted) {
        err = drafting ? Object.assign(new Error('The model wrote the program in its thoughts; stream ended by DROPs.'), { code: 'ETHINKDRAFT', partialStream: true })
          : stuck ? Object.assign(new Error('The model only thought about a failed check; stream ended by DROPs.'), { code: 'ETHINKSTUCK', partialStream: true })
          : Object.assign(new Error('The model repeated the same thought again and again; stream ended by DROPs.'), { code: 'ETHINKLOOP', partialStream: true });
      }
      if (!err || typeof err !== 'object') return err;
      if (err.partialText === undefined && text.trim()) err.partialText = text;
      if (thinking.trim()) err.partialThinking = thinking;
      err.silentMs = Date.now() - heard;
      return err;
    },
  };
}

/** What the model reads after a cut that left only thoughts. */
function thoughtsNote(err, { again = false } = {}) {
  if (err.code === 'ETHINKDRAFT') {
    const all = require('./shell').redact(String(err.partialThinking).trim()).text;
    return '[DROPs resume] You were writing the program in your thoughts. Thoughts are lost and everything has to be written a second time, so that answer was stopped. '
      + `What you decided and drafted so far:\n"""\n${all.slice(0, 5000)}\n[...]\n${all.slice(-9000)}\n"""\n`
      + 'Do not start over and do not draft in your thoughts again. ' + (again ? 'This is the second time: write only ONE small file now with write_file, at most 80 lines, the first one the others need. Everything else comes in later answers. '
        : 'Write the first file now with write_file, straight from this, then the next one; a mistake is corrected in the file after a test. ')
      + 'If the user wants code only in the answer, write it in the answer.';
  }
  if (err.code === 'ETHINKSTUCK') {
    return '[DROPs resume] A check failed and you only thought about the cause, so that answer was stopped. Thinking cannot show what the code really does. '
      + `The end of your thoughts so far:\n"""\n${require('./shell').redact(String(err.partialThinking).trim()).text.slice(-KEEP_THOUGHTS)}\n"""\n`
      + 'Do not start over. Take your best guess and do one small experiment now: run the smallest failing case alone and print the values in between, or make the fix you believe in and run the check again. Decide the next step from the real output.';
  }
  const circles = err.code === 'ETHINKLOOP';
  const thoughts = require('./shell').redact(String(err.partialThinking).trim()).text.slice(-(circles ? 600 : KEEP_THOUGHTS));
  return `[DROPs resume] ${circles ? 'You repeated the same thought again and again, so that answer was stopped.' : 'You thought for a long time and that answer was cut off before you wrote or did anything.'} `
    + `The end of your thoughts so far:\n"""\n${thoughts}\n"""\nDo not start over. Decide with what you have and take the next step now: call a tool, for example write a first version of the file, then test it and correct it.`;
}

// Tunnels and gateways give up on a connection that stays silent, ngrok after five minutes. Many servers send a tool
// call only when it is complete, so one long file is one long silence, and the same file again ends the same way.
const LONG_SILENCE_MS = 100_000;
const SMALL_PARTS = '[DROPs resume] The connection was cut after minutes without a sign. That happens when one tool call is very long. '
  + 'Keep every tool call short: write a long file in parts of at most 80 lines, the first with write_file, each further part added with edit_file. Do not write the whole file in one call.';

// "Now I will write ai.js." at the end of an answer without a call. A plain "Done." is a report: the check of the step judges it.
const ANNOUNCES = /\b(?:I(?:'|’)?ll|I will|I am going to|I(?:'|’)m going to|let me|next,? I|now I)\b(?:[^.!?\n]|\.(?=\S)){0,160}[.:!…]*\s*$/i;

/**
 * One request of a helper, with the care the lead has for its own. In a real run three helpers read everything, thought for
 * 90 seconds and 10,000 tokens, and their part ended there with no file: the lead had to do it all again.
 * Returns the message, or null when the helper is asked once more. `state` lives as long as the helper; `part` says
 * that files are expected of it and whether it has changed any.
 */
async function helperAnswer(ask, messages, state, signal, part) {
  const answer = followAnswer(signal, { canWrite: (state.drafts || 0) < 2 });
  const note = (text) => { const last = messages.at(-1); if (last?.role === 'user' && Array.isArray(last.content)) last.content.push({ type: 'text', text }); else messages.push({ role: 'user', content: [{ type: 'text', text }] }); };
  let message;
  try {
    message = await ask({ signal: answer.signal, emit: answer.note, ...(state.drafted ? { effort: 'low' } : {}) });
  } catch (cause) {
    const err = signal?.aborted ? cause : answer.explain(cause);
    if (signal?.aborted || !err?.partialStream) throw err;
    state.drafted = err.code === 'ETHINKDRAFT';
    if (state.drafted) state.drafts = (state.drafts || 0) + 1;
    else if ((state.cuts = (state.cuts || 0) + 1) > 3) throw err;
    if (err.partialText?.trim()) messages.push({ role: 'assistant', content: [{ type: 'text', text: err.partialText }] });
    note(err.partialText?.trim() || !err.partialThinking?.trim() ? '[DROPs resume] The answer was cut off. Go on from where it stopped, without repeating finished work.' : thoughtsNote(err, { again: state.drafts > 1 }));
    if (err.silentMs >= LONG_SILENCE_MS) note(SMALL_PARTS);
    return null;
  }
  state.cuts = 0; state.drafted = false;
  const text = message.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim(), said = Boolean(text), called = message.content.some((b) => b.type === 'tool_use');
  const cut = message.stop_reason === 'max_tokens';
  if (called || message.stop_reason === 'refusal' || (state.asked || 0) >= 2 || !(cut || !said || (part.expected && !part.edited && !state.asked && ANNOUNCES.test(text)))) return message;
  state.asked = (state.asked || 0) + 1;
  const thoughts = answer.thoughts().trim();
  if (said) messages.push({ role: 'assistant', content: message.content.filter((b) => b.type === 'text') });
  note(!said && thoughts ? thoughtsNote({ partialThinking: thoughts, ...(draftsCode(thoughts) ? { code: 'ETHINKDRAFT' } : {}) })
    : cut ? '[DROPs resume] Your answer reached its length limit. Go on with a tool call; write a long file in parts of at most 150 lines.'
      : part.edited ? '[DROPs] Your answer was empty. Go on, or finish with a short report.'
        : '[DROPs] No file was changed, and this part needs one. Write it now with a tool. If it is already there and right, say so in one sentence.');
  return null;
}

module.exports = { helperAnswer, LONG_SILENCE_MS, SMALL_PARTS, draftsCode, followAnswer, repeatsItself, thoughtsNote };
