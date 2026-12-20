'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const visual = require('../src/main/visual');

test('a drawing that cannot work is refused with the reason, before anyone sees it', () => {
  const bad = [['', /empty/], ['just words', /no elements/], ['```html\n<b>x</b>\n```', /code fence/],
    ['<img src="https://example.com/a.png">', /no network/], ['<script src=//cdn.example.com/d3.js></script>', /no network/],
    ['<style>@import "https://fonts.example.com/x"</style><p>a</p>', /no network/], ['<p>a</p><script>const x = ;</script>', /does not run/], [`<p>${'x'.repeat(61_000)}</p>`, /limit is 60000/]];
  for (const [html, why] of bad) assert.match(String(visual.visualProblem(html)), why, html.slice(0, 40));
  for (const html of ['<svg viewBox="0 0 10 10" xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>', '<p>See https://example.com</p>', '<script type="module">await 1</script><p>a</p>', '<script type="application/json">{"a":1}</script><p>a</p>']) assert.equal(visual.visualProblem(html), null, html);
});

test('the box has no network, and a frame cannot go anywhere else', () => {
  const csp = visual.BOX_HEADERS['content-security-policy'];
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /sandbox allow-scripts$/);
  assert.doesNotMatch(csp, /https?:|allow-same-origin|connect-src|\*/);
  assert.equal(visual.frameMayOpen('drops-visual://box/'), true);
  for (const url of ['https://example.com/', 'file:///C:/Windows/win.ini', 'drops-visual://box/other', 'data:text/html,x']) assert.equal(visual.frameMayOpen(url), false, url);
});

test('the model hears how its drawing came out', async () => {
  const show = async (html, report) => {
    const events = [], meta = {};
    const session = { deps: {}, emit: (type, p) => { events.push(type); if (type === 'visual' && report) setImmediate(() => visual.reportVisual(p.id, report)); } };
    const r = await visual.showVisual(session, { u: { id: 'v1', input: { title: 'Flow', html } }, meta, ctx: {} });
    return { text: r.content, error: !!r.is_error, events, status: meta.status };
  };
  const good = await show('<p>a</p>', { seen: true, wide: 0 });
  assert.deepEqual([good.error, good.events, good.status], [false, ['visual'], 'done']);
  const crashed = await show('<p>a</p>', { error: 'x is not defined' });
  assert.match(crashed.text, /x is not defined/);
  assert.deepEqual([crashed.error, crashed.events, crashed.status], [true, ['visual', 'visual-gone'], 'error']);
  assert.match((await show('<p></p>', { seen: false })).text, /nothing in the drawing is visible/);
  assert.match((await show('<p>a</p>', { seen: true, wide: 90 })).text, /90px wider/);
  assert.deepEqual((await show('<p>a</p><script>const x = ;</script>')).events, ['visual-gone'], 'a broken one is never shown');
});
