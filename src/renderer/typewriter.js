/* Reusable human-paced typewriter & streaming buffer for DROPs chat replies. */
(function (rootScope) {
  'use strict';

  // All typewriter timing constants in one place for easy tuning.
  const TYPEWRITER_CONFIG = {
    baseDelayMinMs: 25,
    baseDelayMaxMs: 70,
    spaceFactor: 0.45,
    commaPauseMs: 200,
    sentencePauseMs: 400,
    codeLineDelayMs: 32,
    adaptiveBufferLow: 100,
    adaptiveBufferHigh: 900,
    adaptiveMinFactor: 0.14,
    streamEndFactor: 0.35,
    maxFrameDtMs: 120,
  };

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
  function safeMarkdownSlice(rawText, revealLen) {
    if (revealLen >= rawText.length) return rawText;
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
   * Parses markdown -> sanitized HTML via caller's `renderSanitized`, places a
   * solid/blinking cursor, shows pre-token dots, and cleans up on unmount.
   */
  class TypewriterMessage {
    constructor(opts) {
      this.el = opts.el;
      this.renderSanitized = opts.renderSanitized;
      this.onProgress = opts.onProgress || (() => {});
      this.onComplete = opts.onComplete || (() => {});
      this.isReducedMotion = opts.isReducedMotion || (() => false);
      this.cfg = opts.cfg || TYPEWRITER_CONFIG;

      this.buffer = '';
      this.shown = 0;
      this.streamEnded = false;
      this.completed = false;
      this.destroyed = false;

      this.rafId = 0;
      this.lastTs = 0;
      this.accMs = 0;
      this.nextCharDelay = this.cfg.baseDelayMinMs;
      this.lastParsedLen = -1;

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
      this.stopBtn.textContent = 'Stop';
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
      if (this.destroyed) return;
      const next = String(fullText || '');
      if (!next.startsWith(this.buffer)) {
        this.shown = 0;
        this.lastParsedLen = -1;
      }
      this.buffer = next;
      if (streamEnded) this.streamEnded = true;

      if (this.isReducedMotion()) {
        this.completeNow();
        return;
      }
      if (this.completed && next.length > this.shown) {
        // User skipped animation earlier via Stop/click; keep showing new chunks immediately.
        this.shown = next.length;
        this._paintSanitized(next, true);
        if (this.streamEnded) this._finalize();
        return;
      }
      if (!this.rafId && !this.completed) {
        this._schedule();
      }
    }

    completeNow() {
      if (this.destroyed) return;
      this._cancelLoop();
      this.completed = true;
      this.shown = this.buffer.length;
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
      this._cancelLoop();
      this.completed = true;
      this.shown = this.buffer.length;
      if (this.dotsEl) this.dotsEl.hidden = true;
      if (this.stopBtn) this.stopBtn.remove();
      this.cursorEl?.remove();
      this._paintSanitized(this.buffer, false);
      if (this.bodyEl) this.bodyEl.removeAttribute('aria-hidden');
      if (this.liveRegion) this.liveRegion.textContent = this.buffer;
      this.el?.removeEventListener('click', this._onClick);
      this.el?.classList.remove('is-streaming');
      this.onComplete(this.buffer);
    }

    _paintSanitized(markdownText, withCursor) {
      if (!this.bodyEl) return;
      this.renderSanitized(this.bodyEl, markdownText);
      if (withCursor && this.cursorEl) {
        const lastBlock = this.bodyEl.lastElementChild;
        if (lastBlock && !/^(PRE|TABLE|HR)$/i.test(lastBlock.tagName)) {
          lastBlock.appendChild(this.cursorEl);
        } else {
          this.bodyEl.appendChild(this.cursorEl);
        }
      }
    }

    _schedule() {
      const sched = typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame
        : (fn) => setTimeout(() => fn(Date.now()), 16);
      this.lastTs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const tick = (now) => {
        this.rafId = 0;
        if (this.destroyed || this.completed) return;
        const dt = Math.min(this.cfg.maxFrameDtMs, Math.max(0, now - this.lastTs));
        this.lastTs = now;

        const remaining = this.buffer.length - this.shown;
        if (remaining <= 0) {
          if (this.streamEnded) {
            this._finalize();
            return;
          }
          // Idle waiting for next stream chunk -> blinking cursor.
          if (this.cursorEl) {
            this.cursorEl.classList.remove('is-typing');
            this.cursorEl.classList.add('is-idle');
          }
          this._schedule();
          return;
        }

        if (this.dotsEl && !this.dotsEl.hidden && this.buffer.length > 0) {
          this.dotsEl.hidden = true;
        }
        if (this.cursorEl) {
          this.cursorEl.classList.add('is-typing');
          this.cursorEl.classList.remove('is-idle');
        }

        this.accMs += dt;
        let advanced = false;
        while (this.shown < this.buffer.length && this.accMs >= this.nextCharDelay) {
          this.accMs -= this.nextCharDelay;
          if (isInsideCodeFence(this.buffer, this.shown)) {
            // Code blocks reveal line-by-line at fast speed so long code never drags.
            const nl = this.buffer.indexOf('\n', this.shown);
            this.shown = nl >= 0 ? nl + 1 : this.buffer.length;
            this.nextCharDelay = this.cfg.codeLineDelayMs;
          } else {
            const prev = this.shown > 0 ? this.buffer[this.shown - 1] : '';
            const ch = this.buffer[this.shown];
            this.shown++;
            this.nextCharDelay = computeCharDelayMs(prev, ch, this.buffer.length - this.shown, this.streamEnded, this.cfg);
          }
          advanced = true;
        }

        if (advanced) {
          // Re-parse markdown only at safe boundaries (word/line end or buffer end) to avoid jank.
          const atBoundary = this.shown >= this.buffer.length || /[\s.,!?;:)\]]/.test(this.buffer[this.shown - 1] || '');
          if (atBoundary || this.lastParsedLen < 0) {
            const safe = safeMarkdownSlice(this.buffer, this.shown);
            if (safe.length !== this.lastParsedLen) {
              this.lastParsedLen = safe.length;
              this._paintSanitized(safe, true);
              this.onProgress();
            }
          }
        }

        if (this.shown >= this.buffer.length && this.streamEnded) {
          this._finalize();
          return;
        }
        this._schedule();
      };
      this.rafId = sched(tick);
    }

    _cancelLoop() {
      if (!this.rafId) return;
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.rafId);
      else clearTimeout(this.rafId);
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
