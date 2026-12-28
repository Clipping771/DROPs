// @ts-check
'use strict';
// What a check wants to see is compared letter by letter with the page. A small model wrote a sentence about the page
// instead ('The page says "Date is in the past" and no booking is added.'), and a right app failed 7 of 7 checks.
// The quoted words of such a sentence are the text; a sentence without any is given back to its author.

const QUOTED = /"([^"\n]{1,160})"|“([^”\n]{1,160})”|`([^`\n]{1,160})`|(?<![\p{L}\p{N}])'([^'\n]{1,160})'(?![\p{L}\p{N}])/gu;
const THING = String.raw`(?:page|app|application|site|list|table|form|booking|entry|entries|item|items|record|row|user|visitor|browser|server|response|message|error|name|text|title|heading|button|link|field|result|output|total|count|data|value|html|tags?|markup)`;
// "The page says", "A new booking appears in the list", "No booking for X is added": words about a page, not words on one.
const SAYS = new RegExp(String.raw`^(?:the|a|an|every|each|all|both|no|its?|after|when|once|user|page|app)\b[\s\S]{0,120}\b(?:shows?|shown|says?|displays?|displayed|lists?|listed|contains?|includes?|appears?|visible|is (?:gone|added|removed|refused|rejected|still|not|kept|stored)|are (?:gone|added|removed|shown|kept)|remains?|disappears?|redirects?|must|should|no longer)\b`, 'i');
const ABOUT = new RegExp(String.raw`\b${THING}\b`, 'i');
const GONE = /\b(?:no|not|never|without|none|gone|removed|absent|disappear\w*|vanish\w*|isn't|doesn't|neither|nor)\b/i;

const flat = (s) => String(s || '').replace(/\s+/g, ' ').trim();

/** Whether `expect` talks about the page. Words that the specification itself has in this form are meant literally. */
function isDescription(expect, spec = '') {
  const text = flat(expect);
  if (text.split(' ').length < 4 || !SAYS.test(text) || !ABOUT.test(text)) return false;
  const quotedInSpec = [...flat(spec).matchAll(QUOTED)].some((m) => (m[1] || m[2] || m[3] || m[4]).includes(text));
  return !quotedInSpec;
}

/** The texts a sentence quotes: those that must be on the page and those that must not. */
function quotedIn(expect) {
  const text = flat(expect), show = [], hide = [];
  let from = 0;
  for (const m of text.matchAll(QUOTED)) {
    const said = flat(m[1] || m[2] || m[3] || m[4]), before = text.slice(from, m.index), rest = text.slice(m.index + m[0].length);
    // Only the clause of this quote decides: 'says "Fully booked" and no booking for "Big Group" is added'.
    const clause = `${before.split(/[,;.]|\b(?:and|but|while)\b/i).at(-1)} ${rest.split(/[,;.]|\b(?:and|but|while)\b|["'“`]/i)[0]}`;
    from = m.index + m[0].length;
    if (said) (GONE.test(clause) ? hide : show).push(said);
  }
  return { show: [...new Set(show)], hide: [...new Set(hide)].filter((h) => !show.some((s) => s.includes(h))) };
}

const STEPS = new Set(['open', 'click', 'double_click', 'fill', 'select', 'check', 'press', 'wait', 'back', 'reload', 'read', 'screenshot', 'watch']);

/**
 * A check with the steps the browser knows. "expectVisible text=Fully booked" is a wish about the page, not a step: its
 * text joins what must be there at the end. null when a step means nothing here.
 */
function withKnownSteps(check) {
  if (!Array.isArray(check?.steps) || check.steps.every((st) => !st || STEPS.has(st.action))) return check;
  const steps = [], also = [...(check.also || [])];
  for (const st of check.steps) {
    if (!st || STEPS.has(st.action)) { steps.push(st); continue; }
    const text = flat(st.text ?? st.value ?? (/^text=/i.test(String(st.target || '')) ? String(st.target).slice(5) : ''));
    // Only at the end: what is wished for in the middle may be gone on the last page.
    const last = check.steps.slice(check.steps.indexOf(st)).every((x) => x && !['open', 'click', 'double_click', 'fill', 'select', 'check', 'press', 'back', 'reload'].includes(x.action));
    if (!/^(?:expect|assert|verify|see|should)/i.test(String(st.action)) || /not|hidden|absent|gone/i.test(String(st.action)) || !text) return null;
    if (last) also.push(text);
  }
  return { ...check, steps, ...(also.length ? { also: [...new Set(also)].filter((x) => x !== flat(check.expect)).slice(0, 6) } : {}) };
}

/**
 * A check whose `expect` is text of the page: as it was, or taken from the sentence. null when the sentence quotes
 * nothing that can be looked for.
 */
function withPageText(asked, spec = '') {
  const check = withKnownSteps(asked);
  if (!check || !isDescription(check.expect, spec)) return check;
  const { show, hide } = quotedIn(check.expect);
  const forbid = flat(check.forbid) || hide[0] || '';
  if (!show.length && !(forbid && check.negative)) return null;
  return { ...check, expect: show[0] || '', ...(show.length > 1 || check.also ? { also: [...show.slice(1), ...(check.also || [])].slice(0, 6) } : {}), ...(forbid ? { forbid } : {}) };
}

const RULE = '"expect" is searched on the page letter by letter: it is a short text that stands there, such as a name your own steps typed or a message the specification quotes, never a sentence about the page. What must not be there goes into "forbid" the same way.';

/** The request to write such checks again. */
const askAgain = (checks) => `These checks would fail on a perfect app: they describe the page in "expect" instead of giving text that stands on it, or have a step whose action does not exist:\n${JSON.stringify(checks).slice(0, 6000)}\n${RULE} Give the same checks again with that corrected, as the same JSON list and nothing else. Actions: ${[...STEPS].join(', ')}.`;

module.exports = { isDescription, withKnownSteps, quotedIn, withPageText, askAgain, RULE };
