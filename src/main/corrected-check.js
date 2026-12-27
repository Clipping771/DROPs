'use strict';
// "assert total == 2900" failed, the model saw that it had added up wrong, and "assert total == 2800" passed. The old line can
// never pass, so right work was sent back until it gave up. But an expectation can also be bent to fit wrong code:
// the new line settles the old one for the work that goes on, and the card says which expectation was changed.

const ONE_LINER = /^\s*(?:node(?:\.exe)?\s+(?:--?[\w-]+(?:=\S+)?\s+)*?(?:-e|--eval)|(?:python3?|py)\s+-c)\s/i;
const VALUE = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|(?<![\w.])-?\d+(?:\.\d+)?/g;
/** The script in the outer quotes of the command. */
const body = (command) => /^\s*\S+\s+(?:-\S+\s+)+(["'])([\s\S]*)\1\s*$/.exec(command)?.[2] || '';
// "assert x == 1", "assert.equal(x, 1)", "self.assertEqual(x, 1)", and "a.equal(x, 1)" where assert has a short name.
const ASSERTS = /^\s*assert\b|\bassert(?:\.\w+)?\s*\(|\.(?:assert\w+|(?:not)?(?:deep)?(?:strict)?equals?|ok|match)\s*\(/i;

/**
 * What changed from the failed script to the one that passed, when that is only values in its own assertions:
 * "2900.0 -> 2800.0"; otherwise ''.
 */
function changedExpectation(failed, passed) {
  if (!ONE_LINER.test(failed) || !ONE_LINER.test(passed)) return '';
  const lines = (command) => body(command).replace(/;\s*(?=\S)/g, '\n').split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.trim());
  const a = lines(failed), b = lines(passed), changed = [];
  if (!a.length || a.length !== b.length) return '';
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    if (!ASSERTS.test(a[i]) || a[i].replace(VALUE, '?') !== b[i].replace(VALUE, '?')) return '';
    const was = a[i].match(VALUE) || [], now = b[i].match(VALUE) || [];
    was.forEach((v, n) => { if (v !== now[n]) changed.push(`${v} -> ${now[n]}`); });
  }
  return changed.slice(0, 3).join(', ');
}

module.exports = { changedExpectation };
