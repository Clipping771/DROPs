'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const {
  TYPEWRITER_CONFIG,
  graphemeEnds,
  computeCharDelayMs,
  safeMarkdownSlice,
  TypewriterMessage,
} = require('../src/renderer/typewriter');

test('TYPEWRITER_CONFIG and computeCharDelayMs enforce human rhythm, pauses, and adaptive speed', () => {
  assert.equal(TYPEWRITER_CONFIG.baseDelayMinMs, 14);
  assert.equal(TYPEWRITER_CONFIG.baseDelayMaxMs, 34);
  assert.equal(TYPEWRITER_CONFIG.commaPauseMs, 140);
  assert.equal(TYPEWRITER_CONFIG.sentencePauseMs, 260);
  assert.equal(TYPEWRITER_CONFIG.codeCharDelayMs, 3);
  assert.equal(TYPEWRITER_CONFIG.rebuildMinMs, 80);

  const midRand = () => 0.5; // 24ms base
  const normal = computeCharDelayMs('a', 'b', 10, false, TYPEWRITER_CONFIG, midRand);
  const space = computeCharDelayMs('a', ' ', 10, false, TYPEWRITER_CONFIG, midRand);
  const comma = computeCharDelayMs(',', ' ', 10, false, TYPEWRITER_CONFIG, midRand);
  const period = computeCharDelayMs('.', ' ', 10, false, TYPEWRITER_CONFIG, midRand);
  const newline = computeCharDelayMs('\n', 'a', 10, false, TYPEWRITER_CONFIG, midRand);

  assert.ok(space < normal, 'spaces should be faster than letters');
  assert.ok(comma >= 140 && comma < period, 'comma pause should add ~140ms');
  assert.ok(period >= 260, 'sentence punctuation pause should add ~260ms');
  assert.ok(newline >= 260, 'newline pause should add ~260ms');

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
  assert.equal(safeMarkdownSlice('Hello **bo', 10, true), 'Hello ');

  // Grapheme segmentation keeps Bangla conjuncts & vowel signs intact
  const bangla = 'ক্ষ কি কো';
  const ends = graphemeEnds(bangla);
  assert.equal(ends.length, 5); // 'ক্ষ', ' ', 'কি', ' ', 'কো'
  assert.equal(bangla.slice(0, ends[0]), 'ক্ষ');
  assert.equal(bangla.slice(ends[1], ends[2]), 'কি');
  assert.equal(bangla.slice(ends[3], ends[4]), 'কো');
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

test('TypewriterMessage preserves minHeight during streaming rebuilds to avoid layout shift and clears on finalize', () => {
  const makeNode = (tag) => {
    const attrs = new Map();
    const classes = new Set();
    const node = {
      tagName: String(tag || 'div').toUpperCase(),
      children: [],
      style: {},
      offsetHeight: 0,
      textContent: '',
      hidden: false,
      innerHTML: '',
      classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
      removeAttribute: (k) => attrs.delete(k),
      appendChild: (c) => { node.children.push(c); return c; },
      append: (...args) => node.children.push(...args),
      replaceChildren: (...args) => { node.children = [...args]; },
      addEventListener: () => {},
      removeEventListener: () => {},
      remove: () => {},
    };
    return node;
  };
  const prevDoc = global.document;
  global.document = { createElement: makeNode };
  try {
    const host = makeNode('div');
    const tw = new TypewriterMessage({
      el: host,
      renderSanitized: () => {},
      isReducedMotion: () => false,
    });
    tw.bodyEl.offsetHeight = 142;
    tw.buffer = 'Streaming paragraph';
    tw._build();
    assert.equal(tw.bodyEl.style.minHeight, '142px', 'preserves previous height during streaming rebuild');
    tw._finalize();
    assert.equal(tw.bodyEl.style.minHeight, '', 'clears minHeight once finalized');
    tw.destroy();
  } finally {
    global.document = prevDoc;
  }
});

test('TypewriterMessage uses renderIncremental without TreeWalker text-blanking when provided', () => {
  const makeNode = (tag) => {
    const attrs = new Map();
    const classes = new Set();
    const node = {
      tagName: String(tag || 'div').toUpperCase(),
      children: [],
      style: {},
      textContent: '',
      hidden: false,
      innerHTML: '',
      classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
      removeAttribute: (k) => attrs.delete(k),
      appendChild: (c) => { node.children.push(c); return c; },
      replaceChildren: (...args) => { node.children = [...args]; },
      addEventListener: () => {},
      removeEventListener: () => {},
      remove: () => {},
    };
    return node;
  };
  const prevDoc = global.document;
  global.document = { createElement: makeNode };
  try {
    const host = makeNode('div');
    let incCalls = 0;
    let sanCalls = 0;
    let completed = '';
    const tw = new TypewriterMessage({
      el: host,
      renderSanitized: () => { sanCalls++; },
      renderIncremental: (_el, md, state) => { incCalls++; state.markdownOffset = md.length; },
      onComplete: (txt) => { completed = txt; },
      isReducedMotion: () => false,
    });
    tw.pushText('Hello world', false);
    assert.equal(sanCalls, 0, 'should not call full-rebuild renderSanitized during incremental push');
    assert.equal(tw.total, 11);
    tw.completeNow();
    assert.ok(incCalls >= 1, 'should call renderIncremental on completeNow');
    assert.equal(sanCalls, 0, 'should not fall back to full rebuild when incremental handles full buffer');
    tw.pushText('Hello world', true);
    assert.equal(completed, 'Hello world');
    tw.destroy();
  } finally {
    global.document = prevDoc;
  }
});
