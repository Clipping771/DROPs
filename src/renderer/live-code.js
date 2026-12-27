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
    } else {
      const command = all.find((f) => f.key === 'command');
      if (command) add(command.value, '', 'bash');
      else for (const f of all) add(f.value, '', '');
    }
    return { path, parts: out.filter((p) => p.text) };
  }

  const plain = (/** @type {string} */ s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  /** Coloured as one piece, then cut into lines: a colour that runs over a line end is opened again on the next line. */
  function colour(/** @type {string} */ text, /** @type {string} */ lang) {
    const known = typeof hljs !== 'undefined' && lang && hljs.getLanguage(lang);
    if (!known) return text.split('\n').map(plain);
    /** @type {string[]} */
    const open = [];
    return hljs.highlight(text, { language: lang, ignoreIllegals: true }).value.split('\n').map((line) => {
      const start = open.join('');
      for (const tag of line.match(/<span[^>]*>|<\/span>/g) || []) if (tag === '</span>') open.pop(); else open.push(tag);
      return start + line + '</span>'.repeat(open.length);
    });
  }

  const WHOLE = 40000, TAIL = 24000, ROWS = 2000;
  /** A long text is coloured only near its end, where it grows; what stands above keeps the colours it has. */
  function tail(/** @type {Part} */ part) {
    if (part.text.length <= WHOLE) return { from: 0, html: colour(part.text, part.lang) };
    const cut = part.text.indexOf('\n', part.text.length - TAIL) + 1, above = part.text.slice(0, cut);
    let lang = part.lang;
    // The end of a page is often its script or its styles.
    if (/^(?:html?|vue|svelte|xml)$/.test(lang)) { const inside = [...above.matchAll(/<(\/?)(script|style)\b/gi)].pop(); if (inside && !inside[1]) lang = inside[2].toLowerCase() === 'style' ? 'css' : 'javascript'; }
    return { from: above.split('\n').length - 1, html: colour(part.text.slice(cut), lang) };
  }

  /** Draws what came in so far into a box. Only lines that changed are touched. */
  function view(/** @type {HTMLElement} */ box, /** @type {string} */ name) {
    /** @type {{ html: string, el: HTMLElement }[]} */
    let rows = [];
    box.classList.add('live-code');
    return (/** @type {string} */ raw) => {
      const now = parts(name, raw), follow = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
      let at = 0;
      const fresh = document.createDocumentFragment();
      for (const part of now.parts) {
        const { from, html } = tail(part), above = from ? part.text.split('\n', from) : [];
        for (let i = 0; i < from + html.length; i++, at++) {
          const row = rows[at], text = i < from ? row?.html ?? plain(above[i]) : html[i - from];
          const cls = `lc${part.kind ? ` ${part.kind}` : ''}`, n = part.numbered ? String(i + 1) : '';
          if (row) {
            if (row.html !== text) { row.html = text; row.el.innerHTML = text || ' '; }
            if (row.el.className !== cls) row.el.className = cls;
            if ((row.el.dataset.n || '') !== n) row.el.dataset.n = n;
          } else {
            const el = document.createElement('span'); el.className = cls; el.innerHTML = text || ' ';
            if (n) el.dataset.n = n;
            rows.push({ html: text, el }); fresh.append(el);
          }
        }
      }
      for (const row of rows.splice(at)) row.el.remove();
      box.append(fresh);
      if (rows.length > ROWS) for (const row of rows.slice(0, -ROWS)) if (row.el.isConnected) row.el.remove();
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
      for (const cells of hunks) {
        const text = cells.map((c) => c.textContent).join('\n');
        if (cells.length && text.length < 200000) colour(text, lang).forEach((html, i) => { if (cells[i]) cells[i].innerHTML = html; });
      }
    });
    eye.observe(box);
  }

  const api = { fields, parts, view, colourDiff };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else scope.LiveCode = api;
})(typeof window !== 'undefined' ? window : globalThis);
