// Drawings in the chat (show_visual). Each one lives in a sandboxed frame without network or access to DROPs; see src/main/visual.js.
const VISUAL_BOX = 'drops-visual://box/';
const VISUAL_VARS = { text: '--text', muted: '--muted', line: '--line', panel: '--panel', accent: '--accent', ok: '--ok', warn: '--warn', err: '--err' };
const openVisuals = new Map(); // frame -> { id, html, live, height, lastChoice }

function visualTheme() {
  const css = getComputedStyle(document.documentElement);
  const vars = Object.fromEntries(Object.entries(VISUAL_VARS).map(([name, from]) => [name, css.getPropertyValue(from).trim()]));
  vars.font = getComputedStyle(document.body).fontFamily;
  return { vars, scheme: document.documentElement.dataset.theme === 'light' ? 'light' : 'dark' };
}

/** A clicked choice goes into the message box and the user sends it: a drawing never sends anything by itself. */
function takeVisualChoice(state, text) {
  if (!navigator.userActivation?.isActive) return;
  const choice = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  if (!choice) return;
  const input = $('#input');
  const own = input.value.trim();
  input.value = !own || own === state.lastChoice ? choice : `${input.value.replace(/\s+$/, '')}\n${choice}`;
  state.lastChoice = choice;
  autosize(); updateComposer(); input.focus();
}

window.addEventListener('message', (e) => {
  const kind = e.data?.dropsVisual;
  if (!kind) return;
  const [frame, state] = [...openVisuals].find(([f]) => f.contentWindow === e.source) || [];
  if (!frame) return;
  if (!frame.isConnected) { openVisuals.delete(frame); return; }
  const report = (about) => { if (state.live) { state.live = false; api.visualReport(state.id, about); } };
  if (kind === 'waiting' && !state.shown) {
    state.shown = true;
    frame.contentWindow.postMessage({ dropsVisual: 'show', html: state.html, theme: visualTheme() }, '*');
  } else if (kind === 'size') {
    state.wide = Number(e.data.wide) || 0;
    const height = Math.min(900, Math.max(24, Math.round(Number(e.data.height) || 0)));
    if (Math.abs(height - state.height) > 1) {
      state.height = height; frame.style.height = `${height}px`;
      const v = currentView();
      if (v?.el.contains(frame)) autoScroll(v);
    }
  } else if (kind === 'ready') report({ seen: e.data.seen === true || !frame.offsetWidth, wide: state.wide });
  else if (kind === 'error') report({ error: String(e.data.message || 'error') });
  else if (kind === 'choose') takeVisualChoice(state, e.data.text);
});

new MutationObserver(() => {
  const theme = visualTheme();
  for (const [frame] of openVisuals) {
    if (frame.isConnected) frame.contentWindow?.postMessage({ dropsVisual: 'theme', theme }, '*');
    else openVisuals.delete(frame);
  }
}).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] });

// Drawings of older messages start when they come near the screen.
const visualsNear = new IntersectionObserver((entries) => {
  for (const { isIntersecting, target } of entries) if (isIntersecting) { visualsNear.unobserve(target); /** @type {HTMLIFrameElement} */ (target).src = VISUAL_BOX; }
}, { rootMargin: '600px' });

function visualEl(id, title, html, live = false) {
  const fig = h('figure', 'chat-visual');
  fig.dataset.visual = id;
  const frame = h('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.setAttribute('allow', '');
  frame.referrerPolicy = 'no-referrer';
  frame.title = title;
  frame.style.height = '120px';
  openVisuals.set(frame, { id, html, live, height: 120, wide: 0, shown: false, lastChoice: '' });
  fig.append(frame, h('figcaption', '', title));
  if (live) frame.src = VISUAL_BOX; else visualsNear.observe(frame);
  return fig;
}

/** Finished files (show_files): pictures large, below them every file with its size and the buttons to keep it. */
function filesEl(v, id, { title = '', compare = false, files = [] }) {
  const root = v.data.projectDir;
  const box = h('section', 'chat-files');
  box.dataset.files = id;
  box.setAttribute('aria-label', title || 'Files');
  if (title) box.appendChild(h('div', 'chat-files-title', title));
  const name = (f) => f.path.split('/').at(-1);
  const pictures = files.filter((f) => f.image);
  if (pictures.length) {
    const side = compare && pictures.length === 2;
    box.appendChild(screenshotGallery(pictures.map((f, i) => ({ caption: f.caption || (side ? ['Before', 'Now'][i] : name(f)), load: () => loadProjectImage(root, f.path) })), { comparison: side }));
  }
  for (const f of files.filter((x) => x.video)) {
    const film = h('video', 'chat-film');
    Object.assign(film, { controls: true, loop: true, muted: true, playsInline: true, autoplay: !reducedChatMotion.matches });
    film.setAttribute('aria-label', f.caption || name(f));
    box.appendChild(film);
    api.readProjectVideo(root, f.path).then((r) => {
      if (r?.bytes) film.src = URL.createObjectURL(new Blob([r.bytes], { type: r.type }));
      else film.replaceWith(h('div', 'notice', r?.error || 'The film cannot be shown.'));
    }, () => film.replaceWith(h('div', 'notice', 'The film cannot be shown.')));
  }
  const save = async (list, button) => {
    button.disabled = true;
    try {
      const r = await api.saveFiles(root, list.map((f) => f.path));
      if (r?.error) toast(r.error);
      else if (r?.saved) toast(r.saved.length === 1 ? `Saved: ${r.saved[0]}` : `${r.saved.length} files saved`);
    } catch { toast('The file could not be saved.'); }
    button.disabled = false;
  };
  const button = (label, iconName, spoken, run) => {
    const b = h('button', 'btn ghost sm'); b.type = 'button';
    b.innerHTML = `${icon(iconName, 'xs')} ${esc(label)}`;
    b.setAttribute('aria-label', spoken);
    b.onclick = () => run(b);
    return b;
  };
  const list = h('ul', 'chat-files-list');
  for (const f of files) {
    const row = h('li', 'chat-file');
    const words = h('div', 'chat-file-name');
    const label = h('span', '', name(f)); label.title = f.path;
    const size = f.size < 1024 ? `${f.size} B` : f.size < 1048576 ? `${Math.round(f.size / 1024)} KB` : `${(f.size / 1048576).toFixed(1)} MB`;
    words.append(label, h('small', '', f.image || !f.caption ? size : `${f.caption} · ${size}`));
    row.append(words, button('Folder', 'folder', `Show ${name(f)} in its folder`, () => api.reveal(root, f.path).catch(() => toast('The folder could not be opened.'))),
      button('Save', 'download', `Save a copy of ${name(f)}`, (b) => save([f], b)));
    list.appendChild(row);
  }
  box.appendChild(list);
  if (files.length > 1) { const all = button('Save all', 'download', `Save copies of all ${files.length} files`, (b) => save(files, b)); all.classList.add('chat-files-all'); box.appendChild(all); }
  return box;
}
