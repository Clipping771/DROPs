/* Dev-only Phase 1 Gallery bootstrap */
'use strict';
(function () {
  const UI = window.DROPsUI;
  const root = document.getElementById('galleryRoot');
  if (!root || !UI) return;

  function section(title, build) {
    const box = document.createElement('section');
    box.className = 'gal-box';
    const lbl = document.createElement('div');
    lbl.className = 't-section';
    lbl.textContent = title;
    box.appendChild(lbl);
    build(box);
    root.appendChild(box);
  }

  section('DropletOrb — Hero Idle & Listening', (box) => {
    const row = document.createElement('div');
    row.className = 'gal-row';
    row.style.justifyContent = 'space-around';
    const orbIdle = UI.DropletOrb({ size: 'hero', state: 'idle' });
    const orbListen = UI.DropletOrb({ size: 'hero', state: 'listening' });
    row.append(orbIdle, orbListen);
    box.appendChild(row);
  });

  section('DropletOrb — Mini Idle & Working', (box) => {
    const row = document.createElement('div');
    row.className = 'gal-row';
    row.append(
      UI.DropletOrb({ size: 'mini', state: 'idle' }),
      UI.DropletOrb({ size: 'mini', state: 'working' })
    );
    box.appendChild(row);
  });

  section('Glass, IconButton, TextButton & SegmentedControl', (box) => {
    const glass = document.createElement('div');
    glass.className = 'glass';
    glass.style.cssText = 'border-radius:var(--r-card);padding:14px 16px;margin-top:14px;display:flex;align-items:center;gap:12px;flex-wrap:wrap;';
    glass.append(
      UI.IconButton({ icon: 'menu', label: 'Menu' }),
      UI.IconButton({ icon: 'search', label: 'Search' }),
      UI.IconButton({ icon: 'panelRight', label: 'Session details' }),
      UI.TextButton({ text: 'Undo to checkpoint' }),
      UI.SegmentedControl({
        activeId: 'preview',
        items: [
          { id: 'preview', label: 'Preview', icon: 'globe' },
          { id: 'map', label: 'Code map', icon: 'codeMap' },
          { id: 'term', label: 'Terminal', icon: 'terminal' },
          { id: 'changes', label: 'Changes', icon: 'changes' },
        ],
      })
    );
    box.appendChild(glass);
  });

  section('StepItem States, FileChip & StatusText', (box) => {
    const col = document.createElement('div');
    col.style.marginTop = '14px';
    col.append(
      UI.StepItem({ status: 'done', label: 'Plan the game', time: '0:08' }),
      UI.StepItem({ status: 'active', label: 'Test the controls in the browser', time: 'now' }),
      UI.StepItem({ status: 'pending', label: 'Save checkpoint', time: '' })
    );
    const row = document.createElement('div');
    row.className = 'gal-row';
    row.append(
      UI.FileChip({ name: 'game.js', delta: '+118' }),
      UI.FileChip({ name: 'index.html', delta: '+42' }),
      UI.StatusText({ working: false, text: 'Idle · $0.00' }),
      UI.StatusText({ working: true, text: 'Working · 1:12 · $0.04' })
    );
    box.append(col, row);
  });

  section('Monochrome DiffView', (box) => {
    const wrap = document.createElement('div');
    wrap.style.cssText = 'margin-top:14px;border:1px solid var(--hairline);border-radius:var(--r-card);overflow:hidden;padding:10px 0;';
    wrap.appendChild(UI.DiffView({
      lines: [
        { ln: 14, type: 'ctx', text: 'function update(dt) {' },
        { ln: 15, type: 'del', text: '  player.x += input.x * 4;' },
        { ln: 15, type: 'add', text: '  player.x += input.x * SPEED * dt;' },
        { ln: 16, type: 'add', text: '  player.x = clamp(player.x, 0, W - SIZE);' },
        { ln: 17, type: 'ctx', text: '  collect();' },
      ],
    }));
    box.appendChild(wrap);
  });
})();
