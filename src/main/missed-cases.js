// The agent tests what it thought of, the tests pass, and it stops. A second reader that did not write the code
// gets the request, the code and the tests, and names the cases the request asks for that no test tries. It judges
// nothing: the agent runs the cases. It can be wrong (in a trial it talked the agent out of a correct error), so a
// case may add a check but never remove one.
const fs = require('fs');
const path = require('path');
const tools = require('./tools');
const providers = require('./providers');
const logger = require('./logger');
const { laterSection } = require('./user-goal');

const TEST_FILE = /(?:^|[\\/])tests?[\\/]|\.(?:test|spec)\./i;
const MAX_CASES = 6;
const plain = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** The changed files as they are now: code first, then tests. Sensitive files and secrets stay out. */
function filesNow(session, files, limit) {
  const root = session.data.projectDir, out = [];
  let left = limit;
  for (const f of files) {
    if (left <= 0) { out.push('…[more files changed]'); break; }
    const abs = path.resolve(root, f), rel = path.relative(root, abs).replace(/\\/g, '/');
    if (rel.startsWith('..') || path.isAbsolute(rel) || tools.isSensitiveFile(rel)) continue;
    let text; try { text = fs.readFileSync(abs, 'utf8'); } catch { continue; }
    if (text.includes('\0')) continue;
    text = require('./shell').redact(text).text;
    const room = Math.min(left, 12000);
    out.push(`## ${rel}\n${text.length > room ? `${text.slice(0, room)}\n…[truncated]` : text}`);
    left -= Math.min(text.length, room);
  }
  return out.join('\n\n');
}

/** Reads the second reader's answer. Cases backed by words of the request come first; the others say so. */
function parseCases(answer, request) {
  let j; try { j = JSON.parse((String(answer).match(/\{[\s\S]*\}/) || ['null'])[0]); } catch { return []; }
  const asked = plain(request), seen = new Set(), cases = [];
  for (const c of Array.isArray(j?.cases) ? j.cases : []) {
    const act = String(c?.do || '').replace(/\s+/g, ' ').trim().slice(0, 300), expect = String(c?.expect || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    if (!act || !expect || seen.has(plain(act))) continue;
    seen.add(plain(act));
    const quote = plain(c.quote);
    cases.push({ act, expect, quote: quote.length >= 8 && asked.includes(quote) ? String(c.quote).replace(/\s+/g, ' ').trim().slice(0, 200) : '' });
  }
  return cases.sort((a, b) => Number(!!b.quote) - Number(!!a.quote)).slice(0, MAX_CASES);
}

/** Cases the request asks for that the agent's own tests do not try; [] when there are none or the call fails. */
async function missedCases(session, t) {
  const request = [session.data.lastUserGoal?.full || t.text, laterSection(session.data)].filter(Boolean).join('\n\n').slice(0, 14000);
  const files = [...t.run.editedFiles];
  const code = filesNow(session, files.filter((f) => !TEST_FILE.test(f)), 26000);
  if (!code) return [];
  const tests = filesNow(session, files.filter((f) => TEST_FILE.test(f)), 12000);
  const prompt = `# What the user asked for\n${request}\n\n# The code now\n${code}\n\n# The tests written for it\n${tests || '(none in the changed files)'}\n\n# Your job\nThe tests pass. Go through the request sentence by sentence and name the cases it asks for that NO test above tries, those most likely to fail in this code first. Think of: a name or id that does not exist, the same thing twice, one step after another without a restart, an empty or odd input, a limit, an error message the request words exactly, what must stay as it was. At most ${MAX_CASES} cases, each one concrete enough to run as it stands (real values, not "invalid input"). Do not report style, and do not invent features. Expect only what the words of the request state: where it lists something as an error, expect the error everywhere, and never expect a mistake to be ignored or allowed unless the request says so.\nReply with JSON only: {"cases": [{"do": "exact call or steps with values", "expect": "exact result the request wants", "quote": "the words of the request that say so"}]}. Use {"cases": []} when the tests leave nothing out.`;
  const model = t.opts.model, limit = AbortSignal.timeout(120000);
  try {
    const res = await session.requestModel('Looking for untested cases', {
      retryDelays: [], model, system: 'You find what the tests of a program leave out. You did not write the program. You reply with JSON only.',
      messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }], tools: [], effort: 'medium',
      signal: t.signal ? AbortSignal.any([t.signal, limit]) : limit, emit: () => {}, deps: session.deps, state: { compat: false }, web: false,
    });
    session.accountSubUsage?.(res.usage, res.model || model);
    return parseCases(res.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n'), request);
  } catch (e) {
    if (t.signal?.aborted) throw e;
    logger.warn?.('missed cases', providers.friendlyError(e, model).message.slice(0, 160));
    return [];
  }
}

/** The cases as lines for the agent's throwaway script. */
function caseLines(cases) {
  return cases.map((c, i) => `${i + 1}. ${c.act}\n   Expected: ${c.expect}${c.quote ? `\n   The request says: "${c.quote}"` : '\n   (Not in the words of the request: decide yourself whether it is right.)'}`).join('\n');
}

module.exports = { missedCases, parseCases, caseLines };
