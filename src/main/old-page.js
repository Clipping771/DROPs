// @ts-check
'use strict';
// A fault the page already had is not this work's fault. Asked for a green button, a model was sent to put a viewport tag
// into another file, and the finished work was called "not finished" because a button without any script did nothing when
// clicked, as before. DROPs looks at the static site as it was before this request and compares.
const path = require('node:path');
const { ABOUT_A_FAULT } = require('./old-failure');
const { goalText } = require('./user-goal');

const TEXT_FILE = /\.(?:html?|css|m?js|json|svg|txt|md)$/i;
// The request says what the page should do: a dead button may be exactly what it is about.
const ABOUT_DOING = /\b(?:click\w*|press\w*|tap(?:s|ped|ping)?|works?|working|opens?|submit\w*|saves?|sends?|adds?|cart|calculat\w*|counts?|counter|toggle\w*|dropdowns?|menu|links?|goes to|go to|shows?|hides?|interactive|functional\w*|java ?script|js|alert|chap\w*|kaj)\b|ক্লিক|চাপ|কাজ|দেখা/iu;
const ABOUT_PHONES = /\b(?:phones?|mobiles?|responsive|small screens?|tablets?)\b|ফোন|মোবাইল/iu;

/** The files of a static site as they were before this turn, for serveStatic: name -> content, null for a new file. */
function originalsOf(root, files) {
  const originals = new Map();
  for (const [abs, text] of Object.entries(files || {})) {
    if (TEXT_FILE.test(abs)) originals.set(path.relative(root, path.resolve(root, abs)).replace(/\\/g, '/').toLowerCase(), text);
  }
  return originals;
}

/** Whether the page there is one this turn did not create. */
const wasThere = (originals, pathname) => {
  const name = decodeURIComponent(pathname).replace(/^\//, '').toLowerCase();
  return originals.get(!name || name.endsWith('/') ? `${name}index.html` : name) !== null;
};

/** Runs `use(act)` on the site as it was; null when there is nothing to compare with. */
async function onOldSite(session, signal, pathname, browser, use) {
  const root = session.data.projectDir, files = session.data.turns?.at(-1)?.files;
  if (!files || !session.isStaticSite?.() || session.procs?.sandbox) return null;
  const originals = originalsOf(root, files);
  if (!originals.size || !wasThere(originals, pathname)) return null;
  const srv = await require('./harness-discipline').serveStatic(root, originals), key = `${root}::oldpage::${Date.now()}`;
  const act = (input) => browser.act(key, input, { signal });
  try {
    await act({ action: 'open', url: srv.url + pathname });
    return await use(act);
  } catch (e) {
    if (signal?.aborted) throw e;
    return null;
  } finally {
    await act({ action: 'close' }).catch(() => {});
    await srv.close();
  }
}

const scriptsOf = (html) => (String(html || '').match(/<script\b[\s\S]*?(?:<\/script>|$)|\son\w+\s*=\s*(?:"[^"]*"|'[^']*')/gi) || []).join('\n');

/** Whether this turn left everything that runs on the page alone. */
function onlyLooksChanged(session) {
  const fs = require('node:fs'), files = session.data.turns?.at(-1)?.files || {};
  return Object.entries(files).every(([abs, before]) => {
    if (/\.(?:css|md|txt|svg)$/i.test(abs)) return true;
    if (!/\.html?$/i.test(abs) || before === null) return !/\.(?:html?|[cm]?[jt]sx?|vue|svelte)$/i.test(abs);
    try { return scriptsOf(before) === scriptsOf(fs.readFileSync(path.resolve(session.data.projectDir, abs), 'utf8')); } catch { return false; }
  });
}

/** Whether a click that changed nothing did nothing before this request either, and the request is not about that. */
async function deadBefore(session, run, issue, signal, browser = require('./browser')) {
  const [, target, pathname] = /^clicking "(.+)" changed nothing on (\/.*)$/.exec(issue || '') || [];
  if (!target || run.userReportedBug) return false;
  const goal = goalText(session.data, 2000);
  if (ABOUT_DOING.test(goal) || ABOUT_A_FAULT.test(goal) || !onlyLooksChanged(session)) return false;
  const known = (run.deadBefore ||= new Map());
  if (!known.has(issue)) known.set(issue, await onOldSite(session, signal, pathname, browser, async (act) => (await act({ action: 'click', target })).issue === issue));
  return !!known.get(issue);
}

/**
 * Takes design problems that the page had before out of a look at it. They go to `look.older`: to be named, not fixed.
 * A request for a new look, for phones or about a fault gets the whole list.
 */
async function setOlderApart(session, run, look, signal, browser = require('./browser')) {
  if (!look.design?.length) return look;
  const goal = goalText(session.data, 2000);
  if (run.lookWork || run.userReportedBug || ABOUT_PHONES.test(goal) || ABOUT_A_FAULT.test(goal) || require('./design-idea').isLookWork(goal)) return look;
  const before = await onOldSite(session, signal, '/', browser, async (act) => {
    const desk = (await act({ action: 'design' })).design?.issues || [], phone = (await act({ action: 'design', width: 375, height: 812 })).design?.issues || [];
    return new Set([...desk.map((i) => i.text), ...phone.map((i) => `on a phone (375px): ${i.text}`)]);
  });
  if (!before?.size) return look;
  const older = look.design.filter((i) => before.has(i.text)), design = look.design.filter((i) => !before.has(i.text));
  if (!older.length) return look;
  const severe = design.find((i) => i.severe);
  return { ...look, design, older, issue: /^design: /.test(look.issue || '') ? (severe ? `design: ${severe.text}` : null) : look.issue };
}

/** What the model is told about them. */
const olderNote = (look) => (look.older?.length ? `\n\nThe page had this before the request too: ${look.older.slice(0, 4).map((i) => i.text).join('; ')}. It is not part of the task: do not change it, name it in one line of your answer.` : '');

module.exports = { originalsOf, deadBefore, setOlderApart, olderNote };
