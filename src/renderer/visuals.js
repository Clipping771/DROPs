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
