/* DROPs Reusable UI Components (Brief §4) */
(function () {
  'use strict';
  let orbUid = 0;

  function outlineIcon(name, size = 20) {
    const s = Number(size) || 20;
    const paths = {
      menu: '<path d="M4 7h16M4 12h16M4 17h10"/>',
      search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
      panelRight: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/>',
      plus: '<path d="M12 5v14M5 12h14"/>',
      mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v4"/>',
      arrowUp: '<path d="m6 11 6-6 6 6M12 5v14"/>',
      arrowRight: '<path d="m13 6 6 6-6 6M5 12h14"/>',
      square: '<rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" stroke="none"/>',
      check: '<path d="m5 12 4.5 4.5L19 7"/>',
      chevronDown: '<path d="m6 9 6 6 6-6"/>',
      reload: '<path d="M20 11a8 8 0 0 0-14.5-4.5M4 5v4h4M4 13a8 8 0 0 0 14.5 4.5M20 19v-4h-4"/>',
      codeMap: '<circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.3 11 15.7 7M8.3 13l7.4 4"/>',
      globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a13 13 0 0 1 0 18M12 3a13 13 0 0 0 0 18"/>',
      terminal: '<path d="m5 8 5 4-5 4M12 16h7"/>',
      git: '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="8" r="2.5"/><path d="M6 8.5v7M18 10.5a6 6 0 0 1-6 6H8.5"/>',
      changes: '<path d="M4 8h10M9 3v10M10 17h10"/>',
    };
    const body = paths[name] || paths.plus;
    return `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  }

  /** Exact signature DropletOrb SVG (§4.1) with unique gradient/filter IDs per instance. */
  function DropletOrb({ size = 'hero', state = 'idle' } = {}) {
    const uid = ++orbUid;
    const isHero = size === 'hero';
    const root = /** @type {HTMLDivElement & {setState(next: string): void}} */ (document.createElement('div'));
    root.className = `droplet-orb ${isHero ? 'is-hero' : 'is-mini'} state-${state}`;

    if (isHero) {
      root.innerHTML = `
        <div class="droplet-glow" aria-hidden="true"></div>
        <div class="droplet-halo droplet-halo-outer" aria-hidden="true"><span class="droplet-halo-dot"></span></div>
        <div class="droplet-halo droplet-halo-inner" aria-hidden="true"><span class="droplet-halo-dot"></span></div>
        <div class="droplet-reflection" aria-hidden="true"></div>
      `;
    }

    const wrap = document.createElement('div');
    wrap.className = 'droplet-svg-wrap';
    wrap.innerHTML = `
      <svg class="droplet-svg" viewBox="0 0 96 112" role="img" aria-label="DROPs">
        <defs>
          <radialGradient id="dg-${uid}" cx="36%" cy="34%" r="78%">
            <stop offset="0" stop-color="#a9cdf8"/><stop offset=".4" stop-color="#2f66cc"/><stop offset="1" stop-color="#050d24"/>
          </radialGradient>
          <linearGradient id="rim-${uid}" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stop-color="#fff" stop-opacity=".5"/><stop offset=".5" stop-color="#fff" stop-opacity=".05"/><stop offset="1" stop-color="#fff" stop-opacity=".2"/>
          </linearGradient>
          <filter id="b4-${uid}"><feGaussianBlur stdDeviation="4"/></filter>
          <filter id="b6-${uid}"><feGaussianBlur stdDeviation="6"/></filter>
        </defs>
        <path d="M48 4C66 28 88 50 88 70a40 40 0 0 1-80 0C8 50 30 28 48 4z" fill="url(#dg-${uid})"/>
        <ellipse cx="58" cy="94" rx="22" ry="9" fill="#6fb0ff" opacity=".26" filter="url(#b6-${uid})"/>
        <ellipse cx="32" cy="58" rx="7" ry="17" fill="#fff" opacity=".32" filter="url(#b4-${uid})" transform="rotate(-18 32 58)"/>
        <path d="M48 4C66 28 88 50 88 70a40 40 0 0 1-80 0C8 50 30 28 48 4z" fill="none" stroke="url(#rim-${uid})" stroke-width="1"/>
      </svg>
    `;
    root.appendChild(wrap);
    root.setState = (next) => {
      root.classList.remove('state-idle', 'state-working', 'state-listening');
      root.classList.add(`state-${next}`);
    };
    return root;
  }

  /** @param {{icon?: string, label?: string, onClick?: (event: MouseEvent) => void}} options */
  function IconButton({ icon, label, onClick } = {}) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ui-icon-btn';
    btn.setAttribute('aria-label', label || '');
    btn.title = label || '';
    btn.innerHTML = outlineIcon(icon, 20);
    if (onClick) btn.onclick = onClick;
    return btn;
  }

  /** @param {{text?: string, trailingIcon?: string, onClick?: (event: MouseEvent) => void}} options */
  function TextButton({ text, trailingIcon, onClick } = {}) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ui-text-btn';
    const span = document.createElement('span');
    span.textContent = text || '';
    btn.appendChild(span);
    if (trailingIcon) {
      const ic = document.createElement('span');
      ic.innerHTML = outlineIcon(trailingIcon, 14);
      btn.appendChild(ic);
    }
    if (onClick) btn.onclick = onClick;
    return btn;
  }

  /** @param {{items?: Array<{id: string, label: string, icon?: string, panelId?: string}>, activeId?: string, onChange?: (id: string) => void}} options */
  function SegmentedControl({ items = [], activeId, onChange } = {}) {
    const nav = document.createElement('div');
    nav.className = 'ui-seg';
    nav.setAttribute('role', 'tablist');
    const initial = items.some((item) => item.id === activeId) ? activeId : items[0]?.id;
    for (const it of items) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ui-seg-btn' + (it.id === initial ? ' is-on' : '');
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', it.id === initial ? 'true' : 'false');
      b.tabIndex = it.id === initial ? 0 : -1;
      if (it.panelId) {
        b.id = `${it.panelId}-tab`;
        b.setAttribute('aria-controls', it.panelId);
      }
      b.dataset.seg = it.id;
      b.title = it.label;
      b.setAttribute('aria-label', it.label);
      b.innerHTML = `${it.icon ? outlineIcon(it.icon, 16) : ''}<span></span>`;
      b.querySelector('span').textContent = it.label;
      b.onclick = () => {
        for (const x of nav.querySelectorAll('button.ui-seg-btn')) {
          const on = x === b;
          x.classList.toggle('is-on', on);
          /** @type {HTMLButtonElement} */ (x).tabIndex = on ? 0 : -1;
          x.setAttribute('aria-selected', on ? 'true' : 'false');
        }
        onChange?.(it.id);
      };
      nav.appendChild(b);
    }
    nav.addEventListener('keydown', (event) => {
      const tabs = [...nav.querySelectorAll('button')].filter((tab) => !tab.hidden);
      const index = tabs.indexOf(/** @type {HTMLButtonElement} */ (event.target));
      if (index === -1) return;
      let next;
      switch (event.key) {
        case 'ArrowLeft': next = (index - 1 + tabs.length) % tabs.length; break;
        case 'ArrowRight': next = (index + 1) % tabs.length; break;
        case 'Home': next = 0; break;
        case 'End': next = tabs.length - 1; break;
        default: return;
      }
      event.preventDefault();
      tabs[next].click();
      tabs[next].focus();
    });
    return nav;
  }

  function StepItem({ status = 'pending', label = '', time = '' } = {}) {
    const row = document.createElement('div');
    row.className = `ui-step is-${status}`;
    const mark = document.createElement('span');
    mark.className = 'ui-step-mark';
    if (status === 'done') mark.innerHTML = outlineIcon('check', 12);
    const lbl = document.createElement('span');
    lbl.className = 'ui-step-label';
    lbl.textContent = label;
    const tm = document.createElement('span');
    tm.className = 'ui-step-time';
    tm.textContent = time;
    row.append(mark, lbl, tm);
    return row;
  }

  /** @param {{name?: string, delta?: string, onClick?: (event: MouseEvent) => void}} options */
  function FileChip({ name = '', delta = '', onClick } = {}) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ui-file-chip';
    const n = document.createElement('span');
    n.textContent = name;
    btn.appendChild(n);
    if (delta) {
      const d = document.createElement('span');
      d.className = 'delta';
      d.textContent = delta;
      btn.appendChild(d);
    }
    if (onClick) btn.onclick = onClick;
    return btn;
  }

  function StatusText({ working = false, text = '' } = {}) {
    const wrap = document.createElement('span');
    wrap.className = 'ui-status' + (working ? ' is-working' : '');
    const dot = document.createElement('span');
    dot.className = 'ui-status-dot';
    const lbl = document.createElement('span');
    lbl.className = 'ui-status-lbl';
    lbl.textContent = text;
    wrap.append(dot, lbl);
    return wrap;
  }

  function DiffView({ lines = [], paired = false } = {}) {
    const wrap = document.createElement('div');
    wrap.className = 'ui-diff' + (paired ? ' is-paired' : '');
    const number = (value) => {
      const cell = document.createElement('span');
      cell.className = 'ui-diff-ln';
      cell.textContent = value == null ? '' : String(value);
      return cell;
    };
    for (const l of lines) {
      const row = document.createElement('div');
      row.className = `ui-diff-row is-${l.type || 'ctx'}`;
      const sign = document.createElement('span');
      sign.className = 'ui-diff-sign';
      sign.textContent = l.type === 'add' ? '+' : l.type === 'del' ? '−' : '';
      const code = document.createElement('span');
      code.className = 'ui-diff-code';
      code.textContent = l.text || '';
      row.appendChild(number(paired ? l.before : l.ln));
      if (paired) row.appendChild(number(l.after));
      row.append(sign, code);
      wrap.appendChild(row);
    }
    return wrap;
  }

  window.DROPsUI = {
    outlineIcon,
    DropletOrb,
    IconButton,
    TextButton,
    SegmentedControl,
    StepItem,
    FileChip,
    StatusText,
    DiffView,
  };
})();
