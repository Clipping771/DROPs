'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const {
  TYPEWRITER_CONFIG,
  computeCharDelayMs,
  safeMarkdownSlice,
  TypewriterMessage,
} = require('../src/renderer/typewriter');

test('TYPEWRITER_CONFIG and computeCharDelayMs enforce human rhythm, pauses, and adaptive speed', () => {
  assert.equal(TYPEWRITER_CONFIG.baseDelayMinMs, 25);
  assert.equal(TYPEWRITER_CONFIG.baseDelayMaxMs, 70);
  assert.equal(TYPEWRITER_CONFIG.commaPauseMs, 200);
  assert.equal(TYPEWRITER_CONFIG.sentencePauseMs, 400);

  const midRand = () => 0.5; // 47.5ms base
  const normal = computeCharDelayMs('a', 'b', 10, false, TYPEWRITER_CONFIG, midRand);
  const space = computeCharDelayMs('a', ' ', 10, false, TYPEWRITER_CONFIG, midRand);
  const comma = computeCharDelayMs(',', ' ', 10, false, TYPEWRITER_CONFIG, midRand);
  const period = computeCharDelayMs('.', ' ', 10, false, TYPEWRITER_CONFIG, midRand);
  const newline = computeCharDelayMs('\n', 'a', 10, false, TYPEWRITER_CONFIG, midRand);

  assert.ok(space < normal, 'spaces should be faster than letters');
  assert.ok(comma >= 200 && comma < period, 'comma pause should add ~200ms');
  assert.ok(period >= 400, 'sentence punctuation pause should add ~400ms');
  assert.ok(newline >= 400, 'newline pause should add ~400ms');

  const buffered = computeCharDelayMs('a', 'b', 800, false, TYPEWRITER_CONFIG, midRand);
  const ended = computeCharDelayMs('a', 'b', 800, true, TYPEWRITER_CONFIG, midRand);
  assert.ok(buffered < normal, 'large buffer should speed up gradually');
  assert.ok(ended < buffered, 'stream end should finish remaining text faster');
});

test('safeMarkdownSlice prevents raw half-typed syntax from flashing on screen', () => {
  assert.equal(safeMarkdownSlice('Hello **bold** world', 10), 'Hello ');
  assert.equal(safeMarkdownSlice('Use `code` here', 7), 'Use ');
  assert.equal(safeMarkdownSlice('See [link](https://example.com)', 7), 'See ');
  assert.equal(safeMarkdownSlice('Hello **bold** world', 14), 'Hello **bold**');

  const codeText = 'Intro\n```js\nconst x = 1;\nconst y = 2;\n```';
  const midCode = safeMarkdownSlice(codeText, 24);
  assert.ok(midCode.startsWith('Intro\n```js\nconst x = 1;'));
  assert.ok(midCode.endsWith('\n```'), 'unclosed fenced code block should be closed for safe parsing');
});

test('TypewriterMessage handles pre-token dots, reduced-motion, completeNow, and accessibility', () => {
  const attrs = new Map();
  const makeNode = (tag) => {
    const node = {
      tagName: tag.toUpperCase(),
      className: '',
      children: [],
      textContent: '',
      innerHTML: '',
      hidden: false,
      style: {},
      classList: {
        _set: new Set(),
        add(...c) { c.forEach((x) => this._set.add(x)); },
        remove(...c) { c.forEach((x) => this._set.delete(x)); },
      },
      setAttribute(k, v) { attrs.set(this, { ...(attrs.get(this) || {}), [k]: v }); },
      getAttribute(k) { return (attrs.get(this) || {})[k] ?? null; },
      removeAttribute(k) { const cur = attrs.get(this) || {}; delete cur[k]; },
      appendChild(c) { this.children.push(c); return c; },
      replaceChildren(...c) { this.children = c; },
      remove() {},
      addEventListener() {},
      removeEventListener() {},
    };
    return node;
  };
  const prevDoc = global.document;
  global.document = { createElement: makeNode };
  try {
    const host = makeNode('div');
    let rendered = '';
    let completedText = '';
    const tw = new TypewriterMessage({
      el: host,
      renderSanitized: (_el, md) => { rendered = md; },
      isReducedMotion: () => true,
      onComplete: (txt) => { completedText = txt; },
    });

    assert.ok(tw.dotsEl, 'dots should be mounted before first token');
    tw.pushText('Hello **world**!', true);
    assert.equal(rendered, 'Hello **world**!');
    assert.equal(completedText, 'Hello **world**!');
    assert.equal(tw.liveRegion.textContent, 'Hello **world**!');
    assert.equal(tw.bodyEl.getAttribute('aria-hidden'), null);
    tw.destroy();
  } finally {
    global.document = prevDoc;
  }
});
