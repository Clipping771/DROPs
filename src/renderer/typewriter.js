/* Reusable human-paced, grapheme-safe typewriter & streaming buffer for DROPs chat replies. */
(function (rootScope) {
  'use strict';

  // All typewriter timing constants in one place for easy tuning.
  const TYPEWRITER_CONFIG = {
    baseDelayMinMs: 14,
    baseDelayMaxMs: 34,
    spaceFactor: 0.6,
    commaPauseMs: 140,
    sentencePauseMs: 260,
    codeCharDelayMs: 3,
    rebuildMinMs: 80,
    adaptiveBufferLow: 100,
    adaptiveBufferHigh: 900,
    adaptiveMinFactor: 0.14,
    streamEndFactor: 0.35,
    maxFrameDtMs: 120,
  };

  const GRAPHEME_SEG = typeof Intl !== 'undefined' && Intl.Segmenter
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;
  const INLINE_TAGS = /^(STRONG|EM|B|I|A|CODE|SPAN|DEL|S|U|MARK)$/;

  /** End offset of every grapheme, so Bangla conjuncts and emoji are never split. */
  function graphemeEnds(str) {
    const ends = [];
    if (GRAPHEME_SEG) {
      for (const { index, segment } of GRAPHEME_SEG.segment(str)) {
        ends.push(index + segment.length);
      }
    } else {
      let i = 0;
      for (const ch of str) {
        i += ch.length;
        ends.push(i);
      }
    }
    return ends;
  }

  /**
   * Compute per-character delay in ms with human rhythm, punctuation pauses,
   * and adaptive catch-up as the unrevealed streaming buffer grows.
   */
  function computeCharDelayMs(prevChar, char, remaining, streamEnded, cfg = TYPEWRITER_CONFIG, rand = Math.random) {
    let delay = cfg.baseDelayMinMs + rand() * (cfg.baseDelayMaxMs - cfg.baseDelayMinMs);
    if (char === ' ' || char === '\t') delay *= cfg.spaceFactor;
    if (prevChar === ',' || prevChar === ';' || prevChar === ':') delay += cfg.commaPauseMs;
    else if (prevChar === '.' || prevChar === '!' || prevChar === '?' || prevChar === '।' || prevChar === '\n') {
      delay += cfg.sentencePauseMs;
    }

    // Adaptive catch-up: as buffered text grows, scale delay down smoothly so we never lag far behind.
    if (remaining > cfg.adaptiveBufferLow) {
      const t = Math.min(1, (remaining - cfg.adaptiveBufferLow) / Math.max(1, cfg.adaptiveBufferHigh - cfg.adaptiveBufferLow));
      const factor = 1 - t * (1 - cfg.adaptiveMinFactor);
      delay *= factor;
    }
    if (streamEnded && remaining > 0) {
      delay *= cfg.streamEndFactor;
    }
    return Math.max(4, delay);
  }

  /**
   * Check whether `index` in `text` falls inside a fenced code block (``` or ~~~).
   */
  function isInsideCodeFence(text, index) {
    const slice = text.slice(0, index);
    const fences = slice.match(/^(?: {0,3})(?:```|~~~)/gm);
    return !!(fences && fences.length % 2 === 1);
  }

  /**
   * Prepare a markdown-safe slice up to `revealLen` so raw half-typed syntax
   * (like `**bo`, `` `co ``, or `[lin`) never flashes on screen.
   */
  function safeMarkdownSlice(rawText, revealLen, force = false) {
    if (!force && revealLen >= rawText.length) return rawText;
    let slice = rawText.slice(0, revealLen);

    // If inside an unclosed fenced code block, keep the block valid by closing the fence.
    if (isInsideCodeFence(rawText, revealLen)) {
      return slice + '\n```';
    }

    // Hold back any trailing unclosed inline markdown delimiter on the active line.
    const lastNl = slice.lastIndexOf('\n');
    const lineStart = lastNl + 1;
    const line = slice.slice(lineStart);
    const patterns = [
      { open: /\*\*[^*\n]*$/, countRe: /\*\*/g },
      { open: /__[^_\n]*$/, countRe: /__/g },
      { open: /`[^`\n]*$/, countRe: /`/g },
      { open: /\[[^\]\n]*$/, countRe: /\[|\]/g },
    ];
    let trimAt = slice.length;
    for (const p of patterns) {
      const m = line.match(p.open);
      if (m) {
        const matches = line.match(p.countRe) || [];
        const isUnclosed = p.countRe.source === '\\[|\\]'
          ? (line.lastIndexOf('[') > line.lastIndexOf(']'))
          : (matches.length % 2 === 1);
        if (isUnclosed) {
          trimAt = Math.min(trimAt, lineStart + m.index);
        }
      }
    }
    if (trimAt < slice.length) {
      slice = slice.slice(0, trimAt);
    }
    return slice;
  }

  /**
   * Reusable controller for a single animating bot message.
   * Parses markdown -> sanitized HTML at most every `rebuildMinMs`, then reveals
   * text nodes grapheme-by-grapheme so only the frontier text node mutates per frame.
   */
  class TypewriterMessage {
    constructor(opts) {
      this.el = opts.el;
      this.renderSanitized = opts.renderSanitized;
      this.renderIncremental = typeof opts.renderIncremental === 'function' ? opts.renderIncremental : null;
      this.onProgress = opts.onProgress || (() => {});
      this.onComplete = opts.onComplete || (() => {});
      this.isReducedMotion = opts.isReducedMotion || (() => false);
      this.cfg = opts.cfg || TYPEWRITER_CONFIG;

      this.buffer = '';
      this.shown = 0;
      this.streamEnded = false;
      this.completed = false;
      this.destroyed = false;
      this.finalized = false;

      /** @type {any} */
      this.rafId = 0;
      this.lastTs = 0;
      this.accMs = 0;
      this.nextCharDelay = this.cfg.baseDelayMinMs;

      this.nodes = [];
      this.total = 0;
      this.front = 0;
      this.dirty = false;
      this.lastBuild = 0;
      this._targetEnds = [];
      this._lastIncrementalLen = -1;
      this._streamState = { text: '', shown: 0, markdownOffset: 0, markdownAnchor: null };

      // Accessible live region updated once on completion (animating body is aria-hidden).
      this.liveRegion = null;
      this.bodyEl = null;
      this.stopBtn = null;
      this.dotsEl = null;
      this.cursorEl = null;

      this._mountControls();
    }

    _mountControls() {
      if (!this.el || typeof document === 'undefined') return;
      this.el.classList.add('tw-host');

      this.bodyEl = document.createElement('div');
      this.bodyEl.className = 'tw-body md';
      this.bodyEl.setAttribute('aria-hidden', 'true');

      this.dotsEl = document.createElement('span');
      this.dotsEl.className = 'tw-dots';
      this.dotsEl.setAttribute('aria-hidden', 'true');
      this.dotsEl.innerHTML = '<i></i><i></i><i></i>';

      this.stopBtn = document.createElement('button');
      this.stopBtn.type = 'button';
      this.stopBtn.className = 'tw-stop-btn';
      this.stopBtn.setAttribute('aria-label', 'Stop animation');
      this.stopBtn.title = 'Show full text immediately';
      this.stopBtn.onclick = (e) => {
        e.stopPropagation();
        this.completeNow();
      };

      this.liveRegion = document.createElement('span');
      this.liveRegion.className = 'sr-only';
      this.liveRegion.setAttribute('aria-live', 'polite');

      this.cursorEl = document.createElement('span');
      this.cursorEl.className = 'tw-cursor is-idle';
      this.cursorEl.setAttribute('aria-hidden', 'true');

      // Click or tap on the animating message completes it immediately (unless selecting text/clicking link).
      this._onClick = (e) => {
        if (this.completed) return;
        const sel = typeof window !== 'undefined' && window.getSelection?.()?.toString();
        if (sel) return;
        if (e.target?.closest?.('a, button')) return;
        this.completeNow();
      };
      this.el.addEventListener('click', this._onClick);

      this.el.replaceChildren(this.dotsEl, this.bodyEl, this.stopBtn, this.liveRegion);
    }

    pushText(fullText, streamEnded = false) {
      if (this.destroyed || this.finalized) return;
      const next = String(fullText || '');
      if (!next.startsWith(this.buffer)) {
        this.shown = 0;
        this._lastIncrementalLen = -1;
        this._streamState = { text: next, shown: 0, markdownOffset: 0, markdownAnchor: null };
        if (this.renderIncremental && this.bodyEl) this.bodyEl.innerHTML = '';
      }
      this.buffer = next;
      if (this.renderIncremental) {
        this._targetEnds = graphemeEnds(next);
        this.total = this._targetEnds.length;
        if (this.dotsEl && next.length > 0) this.dotsEl.hidden = true;
      }
      if (streamEnded) this.streamEnded = true;

      if (this.isReducedMotion()) {
        this.completeNow();
        return;
      }
      if (this.completed) {
        // User pressed Stop: show new chunks instantly.
        this._paintSanitized(next, false);
        if (this.streamEnded) this._finalize();
        return;
      }
      this.dirty = true;
      if (!this.rafId) this._schedule();
    }

    completeNow() {
      if (this.destroyed) return;
      this._cancelLoop();
      this.completed = true;
      this.dirty = false;
      if (this.dotsEl) this.dotsEl.hidden = true;
      this._paintSanitized(this.buffer, false);
      if (this.streamEnded) {
        this._finalize();
      } else {
        // Backend is still streaming, keep liveRegion silent until stream ends; remove cursor & Stop button.
        if (this.stopBtn) this.stopBtn.hidden = true;
        this.cursorEl?.remove();
      }
      this.onProgress();
    }

    _finalize() {
      if (this.finalized) return;
      this.finalized = true;
      this._cancelLoop();
      this.completed = true;
      this.dirty = false;
      if (this.dotsEl) this.dotsEl.hidden = true;
      if (this.stopBtn) this.stopBtn.remove();
      this.cursorEl?.remove();
      if (!this.renderIncremental || this._lastIncrementalLen !== this.buffer.length) {
        this._paintSanitized(this.buffer, false);
      }
      if (this.bodyEl) {
        this.bodyEl.style.minHeight = '';
        this.bodyEl.removeAttribute('aria-hidden');
      }
      if (this.liveRegion) {
        this.liveRegion.textContent = this.buffer;
        this.liveRegion.remove();
      }
      this.el?.removeEventListener('click', this._onClick);
      this.el?.classList.remove('is-streaming');
      this.onComplete(this.buffer);
    }

    _paintSanitized(markdownText, withCursor) {
      if (!this.bodyEl) return;
      this.cursorEl?.remove();
      if (this.renderIncremental && markdownText === this.buffer) {
        this._streamState.text = markdownText;
        this._streamState.shown = markdownText.length;
        this._lastIncrementalLen = markdownText.length;
        this.renderIncremental(this.bodyEl, markdownText, this._streamState);
      } else {
        this.renderSanitized(this.bodyEl, markdownText);
      }
      if (withCursor && this.cursorEl) {
        this._attachCursor();
      }
    }

    _attachCursor() {
      if (!this.cursorEl || !this.bodyEl) return;
      const lastBlock = this.bodyEl.lastElementChild;
      if (lastBlock && !/^(PRE|TABLE|HR)$/i.test(lastBlock.tagName)) {
        lastBlock.appendChild(this.cursorEl);
      } else {
        this.bodyEl.appendChild(this.cursorEl);
      }
    }

    _charAtIncremental(k) {
      const start = k ? this._targetEnds[k - 1] : 0;
      const end = this._targetEnds[k] ?? start;
      const ch = this.buffer.slice(start, end);
      const prevStart = k > 1 ? this._targetEnds[k - 2] : 0;
      const prev = k ? this.buffer.slice(prevStart, start) : '\n';
      return { ch, prev, code: isInsideCodeFence(this.buffer, start) };
    }

    // Parse + sanitize ONCE per rebuild, then collect text nodes for grapheme reveal.
    _build() {
      this.dirty = false;
      this.lastBuild = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (!this.bodyEl) return;
      const prevH = this.bodyEl.offsetHeight || this.bodyEl.getBoundingClientRect?.().height || 0;
      if (prevH > 0) this.bodyEl.style.minHeight = `${Math.ceil(prevH)}px`;
      this.cursorEl?.remove();
      const src = this.streamEnded
        ? this.buffer
        : safeMarkdownSlice(this.buffer, this.buffer.length, true);
      this.renderSanitized(this.bodyEl, src);

      if (typeof document !== 'undefined' && typeof NodeFilter !== 'undefined') {
        const walker = document.createTreeWalker(this.bodyEl, NodeFilter.SHOW_TEXT);
        const found = [];
        for (let n; (n = walker.nextNode()); ) {
          if (n.parentElement?.closest?.('button')) continue;
          if (n.data.trim()) found.push(n);
        }

        this.nodes = [];
        this.total = 0;
        this.front = 0;
        for (const node of found) {
          const full = node.data;
          const ends = graphemeEnds(full);
          const p = node.parentElement;
          this.nodes.push({
            node, full, ends, count: 0, start: this.total,
            code: !!p?.closest?.('pre'),
            blockStart: !node.previousSibling && !!p && !INLINE_TAGS.test(p.tagName),
          });
          this.total += ends.length;
          node.data = '';
        }
      } else {
        const ends = graphemeEnds(src);
        this.nodes = src ? [{ node: { data: '' }, full: src, ends, count: 0, start: 0, code: false, blockStart: true }] : [];
        this.total = ends.length;
        this.front = 0;
      }

      this.shown = Math.min(this.shown, this.total);
      this._setShown(this.shown);
      if (this.dotsEl && this.buffer.length > 0) this.dotsEl.hidden = true;
    }

    // Reveal first k graphemes: only the frontier text node changes per frame.
    _setShown(k) {
      this.shown = k;
      const nodes = this.nodes;
      for (let i = this.front; i < nodes.length; i++) {
        const n = nodes[i];
        const c = Math.max(0, Math.min(n.ends.length, k - n.start));
        if (c !== n.count) {
          n.count = c;
          n.node.data = c ? n.full.slice(0, n.ends[c - 1]) : '';
        }
        if (c < n.ends.length) {
          this.front = i;
          this._placeCursor(n.node);
          return;
        }
      }
      this.front = Math.max(0, nodes.length - 1);
      this._placeCursor(nodes.length ? nodes[nodes.length - 1].node : null);
    }

    _placeCursor(node) {
      const c = this.cursorEl;
      if (!c || !this.bodyEl) return;
      if (!node || !node.parentNode) {
        this.bodyEl.appendChild(c);
        return;
      }
      if (node.nextSibling !== c) node.parentNode.insertBefore(c, node.nextSibling);
    }

    _charAt(k) {
      let i = this.front;
      while (i < this.nodes.length - 1 && k >= this.nodes[i].start + this.nodes[i].ends.length) i++;
      const n = this.nodes[i];
      const j = k - n.start;
      const ch = n.full.slice(j ? n.ends[j - 1] : 0, n.ends[j]);
      const prev = j ? n.full.slice(j > 1 ? n.ends[j - 2] : 0, n.ends[j - 1]) : (n.blockStart ? '\n' : '');
      return { ch, prev, code: n.code };
    }

    _schedule() {
      const cfg = this.cfg;
      const sched = typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame
        : (fn) => setTimeout(() => fn(typeof performance !== 'undefined' ? performance.now() : Date.now()), 16);
      this.lastTs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const tick = (now) => {
        /** @type {any} */
      this.rafId = 0;
        if (this.destroyed || this.completed) return;
        const dt = Math.min(cfg.maxFrameDtMs, Math.max(0, now - this.lastTs));
        this.lastTs = now;

        let remaining = this.total - this.shown;
        if (this.renderIncremental) {
          this.dirty = false;
        } else if (this.dirty && (remaining < 8 || now - this.lastBuild >= cfg.rebuildMinMs)) {
          this._build();
          remaining = this.total - this.shown;
        }

        if (remaining <= 0) {
          if (this.streamEnded && !this.dirty) {
            this._finalize();
            return;
          }
          // Idle waiting for next stream chunk -> blinking cursor.
          this.cursorEl?.classList.remove('is-typing');
          this.cursorEl?.classList.add('is-idle');
          this.rafId = sched(tick);
          return;
        }

        this.cursorEl?.classList.add('is-typing');
        this.cursorEl?.classList.remove('is-idle');

        this.accMs += dt;
        let k = this.shown;
        let moved = false;
        while (k < this.total && this.accMs >= this.nextCharDelay) {
          this.accMs -= this.nextCharDelay;
          const { ch, prev, code } = this.renderIncremental ? this._charAtIncremental(k) : this._charAt(k);
          k++;
          this.nextCharDelay = code
            ? cfg.codeCharDelayMs
            : computeCharDelayMs(prev, ch, this.total - k, this.streamEnded, cfg);
          moved = true;
        }
        if (moved) {
          if (this.renderIncremental) {
            this.shown = k;
            const revealLen = k ? this._targetEnds[k - 1] : 0;
            const safe = this.streamEnded && k >= this.total
              ? this.buffer
              : safeMarkdownSlice(this.buffer, revealLen, false);
            if (safe.length !== this._lastIncrementalLen && this.bodyEl) {
              this._lastIncrementalLen = safe.length;
              this.cursorEl?.remove();
              this._streamState.text = this.buffer;
              this._streamState.shown = safe.length;
              this.renderIncremental(this.bodyEl, safe, this._streamState);
              this._attachCursor();
              this.onProgress();
            }
          } else {
            this._setShown(k);
            this.onProgress();
          }
        }

        if (this.shown >= this.total && this.streamEnded && !this.dirty) {
          this._finalize();
          return;
        }
        this.rafId = sched(tick);
      };
      this.rafId = sched(tick);
    }

    _cancelLoop() {
      if (!this.rafId) return;
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.rafId);
      else clearTimeout(this.rafId);
      /** @type {any} */
      this.rafId = 0;
    }

    destroy() {
      this.destroyed = true;
      this._cancelLoop();
      this.el?.removeEventListener('click', this._onClick);
    }
  }

  const exported = {
    TYPEWRITER_CONFIG,
    graphemeEnds,
    computeCharDelayMs,
    isInsideCodeFence,
    safeMarkdownSlice,
    TypewriterMessage,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  } else {
    rootScope.DROPsTypewriter = exported;
  }
})(typeof window !== 'undefined' ? window : globalThis);
