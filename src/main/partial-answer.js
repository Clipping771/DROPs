// What a model had written when its answer was cut off, and whether it is only repeating itself.

const CHECK_EVERY = 1500; // characters of new thinking between two looks
const PIECE = 160, REPEATS = 5, WINDOW = 9000;
const KEEP_THOUGHTS = 3000;

/** True when the end of the thinking has been written word for word several times already. */
function repeatsItself(thinking) {
  const recent = String(thinking).slice(-WINDOW), piece = recent.slice(-PIECE);
  // A row of dashes, spaces or digits is a table or a list, not a thought.
  if (piece.length < PIECE || new Set(piece.match(/[\p{L}]{3,}/gu) || []).size < 5) return false;
  let count = 0;
  for (let at = recent.indexOf(piece); at >= 0; at = recent.indexOf(piece, at + 1)) count++;
  return count >= REPEATS;
}

/** Follows one answer while it is written. `signal` ends the request when the user stops it or the thinking goes in circles. */
function followAnswer(signal) {
  const circle = new AbortController();
  let text = '', thinking = '', called = false, looked = 0;
  return {
    signal: signal ? AbortSignal.any([signal, circle.signal]) : circle.signal,
    note(type, p) {
      if (type === 'text-delta') text += p?.text || '';
      else if (type === 'input-delta') called = true;
      else if (type === 'thinking-delta') {
        thinking += p?.text || '';
        if (!text && !called && thinking.length - looked >= CHECK_EVERY) { looked = thinking.length; if (repeatsItself(thinking)) circle.abort(); }
      }
    },
    /** The error of a cut answer, with what was written so far. */
    explain(err) {
      if (circle.signal.aborted && !signal?.aborted) {
        err = Object.assign(new Error('The model repeated the same thought again and again; stream ended by DROPs.'), { code: 'ETHINKLOOP', partialStream: true });
      }
      if (!err || typeof err !== 'object') return err;
      if (err.partialText === undefined && text.trim()) err.partialText = text;
      if (thinking.trim()) err.partialThinking = thinking;
      return err;
    },
  };
}

/** What the model reads after a cut that left only thoughts. */
function thoughtsNote(err) {
  const circles = err.code === 'ETHINKLOOP';
  const thoughts = require('./shell').redact(String(err.partialThinking).trim()).text.slice(-(circles ? 600 : KEEP_THOUGHTS));
  return `[DROPs resume] ${circles ? 'You repeated the same thought again and again, so that answer was stopped.' : 'You thought for a long time and that answer was cut off before you wrote or did anything.'} `
    + `The end of your thoughts so far:\n"""\n${thoughts}\n"""\nDo not start over. Decide with what you have and take the next step now: call a tool, for example write a first version of the file, then test it and correct it.`;
}

module.exports = { followAnswer, repeatsItself, thoughtsNote };
