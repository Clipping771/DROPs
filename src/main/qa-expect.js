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

/**
 * A check whose `expect` is text of the page: as it was, or taken from the sentence. null when the sentence quotes
 * nothing that can be looked for.
 */
function withPageText(check, spec = '') {
  if (!isDescription(check.expect, spec)) return check;
  const { show, hide } = quotedIn(check.expect);
  const forbid = flat(check.forbid) || hide[0] || '';
  if (!show.length && !(forbid && check.negative)) return null;
  return { ...check, expect: show[0] || '', ...(show.length > 1 ? { also: show.slice(1, 6) } : {}), ...(forbid ? { forbid } : {}) };
}

const RULE = '"expect" is searched on the page letter by letter: it is a short text that stands there, such as a name your own steps typed or a message the specification quotes, never a sentence about the page. What must not be there goes into "forbid" the same way.';

/** The request to write such checks again. */
const askAgain = (checks) => `These checks describe the page in "expect" instead of giving text that stands on it, so they would fail on a perfect app:\n${JSON.stringify(checks).slice(0, 6000)}\n${RULE} Give the same checks again with that corrected, as the same JSON list and nothing else.`;

module.exports = { isDescription, quotedIn, withPageText, askAgain, RULE };
