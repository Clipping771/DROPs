// ---------- theme & appearance ----------
function applyThemeAttr(t) {
  S.theme = t;
  document.documentElement.dataset.theme = t;
  Editor.setTheme(t);
  Panels.syncTermTheme?.(t);
  Panels.renderStatus();
}
async function setTheme(mode) { const t = await api.setTheme(mode); S.settings.theme = mode; applyThemeAttr(t); }
function toggleTheme() { setTheme(S.theme === 'dark' ? 'light' : 'dark'); }
// Appearance settings live as data attributes on <html>; styles.css reads them.
function applyAppearance(s = {}) {
  const d = document.documentElement.dataset;
  d.chatSize = s.chatSize || 'default';
  d.chatWidth = s.chatWidth || 'default';
  d.chatActivity = s.chatActivity === 'inline' ? 'inline' : 'inspector';
  d.density = s.density || 'default';
  d.accent = (!s.accent || s.accent === 'blue') ? 'mono' : s.accent;
}
const sendWithCtrl = () => S.settings?.sendKey === 'ctrl-enter';
function applySendKey() {
  const hint = $('#hint');
  if (hint) hint.textContent = sendWithCtrl()
    ? 'Ctrl+Enter to send · Enter for a new line · messages sent while the agent works steer it live'
    : 'Enter to send · Shift+Enter for a new line · messages sent while the agent works steer it live';
}
function toggleInspector() {
  const b = $('#body');
  if (S.lens === 'focus' || S.lens === 'mission') { setLens('default'); b.classList.remove('no-insp'); }
  else if (window.innerWidth <= 1280) b.classList.toggle('force-insp');
  else b.classList.toggle('no-insp');
  const open = (window.innerWidth <= 1280 ? b.classList.contains('force-insp') : !b.classList.contains('no-insp')) && S.lens !== 'focus' && S.lens !== 'mission';
  S.userClosedInsp = !open;
  S.userInspLock = true;
  $('#inspToggle').classList.toggle('on', open);
  const bOpen = open && $('#browserBody') && !$('#browserBody').hidden;
  b.classList.toggle('browser-stage', !!bOpen);
  if (!bOpen) {
    b.classList.remove('browser-wide');
    const wb = $('.stage-wide-btn');
    if (wb) { wb.classList.remove('on'); wb.innerHTML = icon('maximize', 'xs'); wb.title = S.activeStageTab === 'browser' ? 'Expand browser stage' : 'Expand panel'; wb.setAttribute('aria-label', wb.title); }
    api.browserStream?.(currentView()?.data?.projectDir || S.project || 'default', 'stop').catch(() => {});
  }
}
function fillModelSelect(sel) {
  sel.innerHTML = '';
  const provs = [...new Set(S.info.models.map((x) => x.provider))];
  for (const prov of provs) {
    const items = S.info.models.filter((x) => x.provider === prov);
    const usable = items.some(modelUsable);
    const g = h('optgroup'); g.label = prov + (usable ? '' : /ollama|lm studio/i.test(prov) ? ' (not running)' : ' (add key in Settings)');
    for (const m of items) {
      const o = h('option', '', m.note ? `${m.label} · ${m.note}` : m.label);
      o.value = m.id;
      o.disabled = !!m.disabled;
      if (m.id.startsWith('__')) o.className = 'status-opt';
      g.appendChild(o);
    }
    sel.appendChild(g);
  }
}
let modelRefreshSeq = 0;
async function reloadModels(force = false) {
  const seq = ++modelRefreshSeq;
  const info = await api.info(force);
  if (seq !== modelRefreshSeq) return;
  S.info = info;
  keepChosenModel(S.settings.defaultModel);
  keepChosenModel(currentView()?.data.model);
  const sel = $('#modelSel');
  const keep = sel.value || currentView()?.data.model || S.settings.defaultModel;
  fillModelSelect(sel);
  if (keep) sel.value = keep;
  if (!sel.value || sel.selectedOptions[0]?.disabled) sel.value = usableModel(S.settings.defaultModel);
  const defaultSelect = $('#setModel');
  if (defaultSelect) {
    const preferred = defaultSelect.value || S.settings.defaultModel;
    fillModelSelect(defaultSelect);
    defaultSelect.value = usableModel(preferred);
  }
  syncPills();
}
