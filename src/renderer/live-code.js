/* DROPs renderer — what a model is writing into a tool, shown as code while it comes in: real lines, line numbers, colours. */
(function (scope) {
  'use strict';
  /** @typedef {{ key: string, value: string, done: boolean }} Field */
  /** @typedef {{ text: string, kind: '' | 'a' | 'd' | 'note', lang: string, numbered: boolean }} Part */
  const ESCAPES = /** @type {Record<string, string>} */ ({ n: '\n', t: '\t', r: '', b: '', f: '' });

  /** The texts in a tool's input, in the order they were written. The JSON may stop anywhere: that is what it does while it comes in. */
  function fields(/** @type {string} */ raw) {
    /** @type {Field[]} */
    const out = [];
    /** @type {{ object: boolean, key: string, wantsKey: boolean }[]} */
    const stack = [];
    for (let i = 0; i < raw.length;) {
      const ch = raw[i], top = stack[stack.length - 1];
      if (ch === '{' || ch === '[') { stack.push({ object: ch === '{', key: top?.key || '', wantsKey: ch === '{' }); i++; continue; }
      if (ch === '}' || ch === ']') { stack.pop(); i++; continue; }
      if (ch === ',') { if (top?.object) top.wantsKey = true; i++; continue; }
      if (ch === ':') { if (top) top.wantsKey = false; i++; continue; }
      if (ch !== '"') {
        const word = /^[\w.+-]+/.exec(raw.slice(i, i + 40))?.[0];
        if (word && top && !top.wantsKey) out.push({ key: top.key, value: word, done: true });
        i += word?.length || 1; continue;
      }
      let value = '', done = false;
      for (i++; i < raw.length;) {
        const next = raw.slice(i).search(/["\\]/);
        if (next < 0) { value += raw.slice(i); i = raw.length; break; }
        value += raw.slice(i, i + next); i += next;
        if (raw[i] === '"') { done = true; i++; break; }
        const e = raw[i + 1];
        if (e === undefined) { i = raw.length; break; }
        if (e === 'u') {
          const hex = raw.slice(i + 2, i + 6);
          if (hex.length < 4) { i = raw.length; break; }
          value += String.fromCharCode(parseInt(hex, 16) || 0xfffd); i += 6;
        } else { value += ESCAPES[e] ?? e; i += 2; }
      }
      if (top?.object && top.wantsKey) { if (done) top.key = value; } else out.push({ key: top?.key || '', value, done });
    }
    return out;
  }

  const langOf = (/** @type {string} */ file) => /\.([\w-]+)$/.exec(file)?.[1].toLowerCase() || '';
  /** Before the path is known, the first characters of a page or a data file say what it is. */
  const guess = (/** @type {string} */ text) => /^\s*<(?:!doctype|html|svg|\?xml)/i.test(text) ? 'html' : /^\s*[{[]\s*["[{]/.test(text) ? 'json' : '';

  const CODE_KEY = /^(?:code|script|source|content|python|javascript|html|css|sql|query|command|expression)$/i;
  /** Code sent to a program over MCP has no file name: its own words say which language it is. */
  function codeLang(/** @type {string} */ text) {
    if (guess(text)) return guess(text);
    if (/^\s*(?:import|from) [\w.]+(?: import .+| as \w+)?\s*$|^\s*(?:def|class) \w+.*:\s*$|\bbpy\./m.test(text)) return 'python';
    if (/^\s*using [\w.]+;|\bnamespace \w|\b(?:public|internal|private|static) (?:\w+ )*(?:class|void)\b|\b(?:GameObject|Debug)\./m.test(text)) return 'csharp';
    if (/^\s*(?:select|insert|update|delete|create|with)\b[\s\S]*\b(?:from|into|set|table|as)\b/i.test(text)) return 'sql';
    return /\b(?:const|let|var|function|await|return)\b|=>/.test(text) ? 'javascript' : '';
  }

  /** What to show of a tool's input: a new file, the lines that go and come, a patch, a command, or plain words. */
  function parts(/** @type {string} */ name, /** @type {string} */ raw) {
    const all = fields(raw), path = all.find((f) => (f.key === 'path' || f.key === 'file' || f.key === 'file_path') && f.done)?.value || '';
    /** @type {Part[]} */
    const out = [];
    const add = (/** @type {string} */ text, /** @type {Part['kind']} */ kind, /** @type {string} */ lang, numbered = false) => { out.push({ text, kind, lang, numbered }); };
    if (name === 'write_file') { for (const f of all) if (f.key === 'content') add(f.value, '', langOf(path) || guess(f.value), true); }
    else if (name === 'edit_file' || name === 'multi_edit') { for (const f of all) if (f.key === 'old_string' || f.key === 'new_string') add(f.value, f.key === 'old_string' ? 'd' : 'a', langOf(path)); }
    else if (name === 'apply_patch') {
      let lang = '';
      for (const line of (all.find((f) => f.key === 'patch')?.value || '').split('\n')) {
        const file = /^(?:\*\*\* (?:Update|Add|Delete) File:|\+\+\+|---) (.+)/.exec(line);
        if (file) lang = langOf(file[1].trim());
        const kind = file || /^(?:\*\*\*|@@|diff )/.test(line) ? 'note' : line[0] === '+' ? 'a' : line[0] === '-' ? 'd' : '';
        const text = kind === 'note' ? line : line.slice(/^[ +-]/.test(line) ? 1 : 0), of = kind === 'note' ? '' : lang, last = out[out.length - 1];
        if (last && last.kind === kind && last.lang === of) last.text += `\n${text}`; else add(text, kind, of);
      }
    } else if (name.startsWith('mcp__')) {
      for (const f of all) if (f.value.includes('\n') || CODE_KEY.test(f.key)) add(f.value, '', codeLang(f.value), true); else add(f.key ? `${f.key}: ${f.value}` : f.value, 'note', '');
    } else {
      const command = all.find((f) => f.key === 'command');
      if (command) add(command.value, '', 'bash');
      else for (const f of all) add(f.value, '', '');
    }
    return { path, parts: out.filter((p) => p.text) };
  }

  const plain = (/** @type {string} */ s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  /** Colours lines as one piece. A colour that runs over a line end is opened again on the next line; `open` is what runs on after each line. */
  function piece(/** @type {string[]} */ lines, /** @type {string} */ lang) {
    /** @type {string[]} */
    let running = [];
    return hljs.highlight(lines.join('\n'), { language: lang, ignoreIllegals: true }).value.split('\n').map((line) => {
      const start = running.join('');
      running = running.slice();
      for (const tag of line.match(/<span[^>]*>|<\/span>/g) || []) if (tag === '</span>') running.pop(); else running.push(tag);
      return { html: start + line + '</span>'.repeat(running.length), open: running };
    });
  }

  const SLACK = 8, MOST = 12000;
  /**
   * Colours a text that grows. Colouring costs about 3 ms for a thousand letters, so lines are done once: each call starts at the
   * last line where no colour ran on, a few lines above the end. A page's script and styles go on in their own language.
   */
  function painter(/** @type {string} */ lang) {
    const known = typeof hljs !== 'undefined' && !!lang && !!hljs.getLanguage(lang);
    let at = 0, inside = '';
    return (/** @type {string[]} */ lines, end = lines.length) => {
      const from = at, part = lines.slice(from, end);
      if (!known) { at = Math.max(0, end - 1); return { from, html: part.map(plain) }; }
      const close = inside ? part.findIndex((l) => /<\/(?:script|style)\b/i.test(l)) : 0, own = close < 0 ? part.length : close;
      /** @type {{ html: string, next: string | null }[]} */
      const done = [];
      if (own) for (const l of piece(part.slice(0, own), inside)) done.push({ html: l.html, next: l.open.length ? null : inside });
      if (own < part.length) for (const l of piece(part.slice(own), lang)) done.push({ html: l.html, next: !l.open.length ? '' : l.open.length === 1 ? /language-(javascript|css)/.exec(l.open[0])?.[1] ?? null : null });
      for (let i = done.length - SLACK; i > 0; i--) { const next = done[i - 1].next; if (next !== null) { at = from + i; inside = next; break; } }
      // One comment or text over very many lines: go on without its colour rather than do it all again each time.
      if (at === from && done.length > SLACK && part.reduce((n, l) => n + l.length, 0) > MOST) at = end - SLACK;
      return { from, html: done.map((l) => l.html) };
    };
  }

  const BLOCK = 40;
  /** Draws what came in so far into a box. Only lines that changed are touched; lines stand in blocks, so the browser can skip those out of sight. */
  function view(/** @type {HTMLElement} */ box, /** @type {string} */ name) {
    /** @type {{ html: string, el: HTMLElement }[]} */
    let rows = [];
    /** @type {{ lang: string, paint: ReturnType<typeof painter> }[]} */
    const painters = [];
    box.classList.add('live-code');
    return (/** @type {string} */ raw) => {
      const now = parts(name, raw), follow = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
      let at = 0;
      now.parts.forEach((part, k) => {
        if (painters[k]?.lang !== part.lang) painters[k] = { lang: part.lang, paint: painter(part.lang) };
        const { from, html } = painters[k].paint(part.text.split('\n'));
        for (let i = 0; i < from + html.length; i++, at++) {
          const row = rows[at], text = i < from ? row.html : html[i - from];
          const cls = `lc${part.kind ? ` ${part.kind}` : ''}`, n = part.numbered ? String(i + 1) : '';
          if (row) {
            if (row.html !== text) { row.html = text; row.el.innerHTML = text || ' '; }
            if (row.el.className !== cls) row.el.className = cls;
            if ((row.el.dataset.n || '') !== n) row.el.dataset.n = n;
          } else {
            const el = document.createElement('span'); el.className = cls; el.innerHTML = text || ' ';
            if (n) el.dataset.n = n;
            if (rows.length % BLOCK === 0) box.append(Object.assign(document.createElement('span'), { className: 'lc-block' }));
            rows.push({ html: text, el }); /** @type {Element} */ (box.lastElementChild).append(el);
          }
        }
      });
      for (const row of rows.splice(at)) { const block = row.el.parentElement; row.el.remove(); if (!block?.childElementCount) block?.remove(); }
      if (follow) box.scrollTop = box.scrollHeight;
      return now.path;
    };
  }

  /** The new and the unchanged lines of a finished diff get their colours when the diff comes into sight, so a long chat opens as fast as before. */
  function colourDiff(/** @type {HTMLElement} */ box, /** @type {string} */ file) {
    const lang = langOf(file);
    if (typeof hljs === 'undefined' || !lang || !hljs.getLanguage(lang)) return;
    const eye = new IntersectionObserver((seen) => {
      if (!seen.some((x) => x.isIntersecting)) return;
      eye.disconnect();
      /** @type {HTMLElement[][]} */
      const hunks = [[]];
      for (const el of box.children) if (el.matches('.hh')) hunks.push([]); else if (el.matches('.ln:not(.d)')) hunks[hunks.length - 1].push(/** @type {HTMLElement} */ (el.lastElementChild));
      // A little in every frame: a new file of a thousand lines must not hold up the window.
      const work = hunks.filter((cells) => cells.length).map((cells) => ({ cells, lines: cells.map((c) => c.textContent || ''), paint: painter(lang), end: 0 }));
      const step = () => {
        const job = work[0];
        if (!job || !box.isConnected) return;
        for (let n = 0; job.end < job.lines.length && n < 2500; job.end++) n += job.lines[job.end].length + 1;
        const { from, html } = job.paint(job.lines, job.end);
        html.forEach((x, k) => { job.cells[from + k].innerHTML = x; });
        if (job.end >= job.lines.length) work.shift();
        requestAnimationFrame(step);
      };
      step();
    });
    eye.observe(box);
  }

  const api = { fields, parts, codeLang, painter, view, colourDiff };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else scope.LiveCode = api;
})(typeof window !== 'undefined' ? window : globalThis);
