/* DROPs renderer — the project map: files as a graph you can zoom and filter. Moved out of panels.js unchanged. */
'use strict';
const ProjectMap = (() => {
  // ---------- codebase impact map ----------
  let mapSeq = 0, mapSelectedId = null, mapFilter = '', mapProject, mapViewportObserver;
  const mapCamera = { zoom: 1, x: 0, y: 0 };
  function resetMapCamera() { Object.assign(mapCamera, { zoom: 1, x: 0, y: 0 }); }

  function wireMapViewport(host, controls) {
    const zoomOut = $('[data-map-zoom="out"]', controls);
    const fit = $('[data-map-zoom="fit"]', controls);
    const zoomIn = $('[data-map-zoom="in"]', controls);
    const scaleLabel = $('.map-scale', controls);
    const minZoom = 0.001, maxZoom = 1000, step = 1.3;
    let graph, bounds, drag;
    const update = () => {
      const { zoom, x, y } = mapCamera;
      const width = host.clientWidth, height = host.clientHeight;
      if (graph && width > 0 && height > 0) {
        const fitted = Math.min(Math.max(1, width - 24) / bounds.width, Math.max(1, height - 24) / bounds.height);
        const w = width / (fitted * zoom), h = height / (fitted * zoom);
        graph.setAttribute('viewBox', `${bounds.width / 2 + x - w / 2} ${bounds.height / 2 + y - h / 2} ${w} ${h}`);
      }
      const label = graph ? `${Number((zoom * 100).toPrecision(4)).toLocaleString()}%` : '—';
      if (scaleLabel.textContent !== label) scaleLabel.textContent = label;
      zoomOut.disabled = !graph || zoom <= minZoom;
      zoomIn.disabled = !graph || zoom >= maxZoom;
      fit.disabled = !graph || (zoom === 1 && x === 0 && y === 0);
    };
    const zoomAt = (factor, clientX, clientY) => {
      if (!graph || !host.clientWidth) return;
      const old = mapCamera.zoom;
      const next = Math.min(maxZoom, Math.max(minZoom, old * factor));
      if (old === next) return;
      if (Number.isFinite(clientX) && Number.isFinite(clientY)) {
        const rect = host.getBoundingClientRect();
        const delta = (1 - old / next) * graph.viewBox.baseVal.width / host.clientWidth;
        mapCamera.x += (clientX - rect.left - rect.width / 2) * delta;
        mapCamera.y += (clientY - rect.top - rect.height / 2) * delta;
      }
      mapCamera.zoom = next;
      update();
    };
    const reset = () => { resetMapCamera(); update(); };
    zoomOut.onclick = () => zoomAt(1 / step);
    zoomIn.onclick = () => zoomAt(step);
    fit.onclick = reset;
    host.addEventListener('wheel', (event) => {
      if (!graph || !event.deltaY) return;
      event.preventDefault();
      if (drag?.active) return;
      const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? host.clientHeight : 1);
      const exponent = Math.max(-1, Math.min(1, -pixels * 0.0025));
      zoomAt(Math.exp(exponent), event.clientX, event.clientY);
    }, { passive: false });
    host.onpointerdown = (event) => {
      if (!graph || !host.clientWidth || !event.isPrimary || event.button !== 0) return;
      drag = {
        id: event.pointerId, x: event.clientX, y: event.clientY, startX: mapCamera.x, startY: mapCamera.y,
        scale: graph.viewBox.baseVal.width / host.clientWidth, active: false,
      };
    };
    host.onpointermove = (event) => {
      if (drag?.id !== event.pointerId) return;
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      if (!drag.active) {
        if (Math.hypot(dx, dy) < 4) return;
        drag.active = true;
        host.setPointerCapture(event.pointerId);
        host.classList.add('is-panning');
      }
      mapCamera.x = drag.startX - dx * drag.scale;
      mapCamera.y = drag.startY - dy * drag.scale;
      update();
    };
    const endDrag = (event) => {
      if (drag?.id !== event.pointerId) return;
      drag = null;
      host.classList.remove('is-panning');
    };
    host.onpointerup = host.onpointercancel = host.onlostpointercapture = endDrag;
    host.onpointerleave = (event) => { if (!drag?.active) endDrag(event); };
    host.onkeydown = (event) => {
      if (event.target !== host || !graph) return;
      if (event.key === '+' || event.key === '=') zoomAt(step);
      else if (event.key === '-') zoomAt(1 / step);
      else if (event.key === '0') reset();
      else return;
      event.preventDefault();
    };
    mapViewportObserver = new ResizeObserver(update);
    mapViewportObserver.observe(host);
    return (svg, size) => {
      graph = svg;
      bounds = size;
      host.tabIndex = graph ? 0 : -1;
      update();
    };
  }
  function sessionTouchedFiles(v) {
    const out = new Set();
    const normRel = (p) => {
      if (!p || typeof p !== 'string') return '';
      let s = p.replace(/\\/g, '/').replace(/^\.\//, '');
      if (S.project) {
        const root = S.project.replace(/\\/g, '/').replace(/\/+$/, '') + '/';
        if (s.toLowerCase().startsWith(root.toLowerCase())) s = s.slice(root.length);
      }
      return s;
    };
    for (const k of Object.keys(v?.data?.changes || {})) out.add(normRel(k));
    for (const m of Object.values(v?.data?.toolMeta || {})) {
      const p = normRel(m?.input?.path);
      if (p) out.add(p);
    }
    for (const f of S.git?.files || []) { const p = normRel(f.path); if (p) out.add(p); }
    return [...out].filter(Boolean);
  }
  async function renderMap() {
    const box = $('#mapBody');
    if (!box) return;
    const seq = ++mapSeq;
    const project = S.project;
    if (mapProject !== project) {
      mapProject = project;
      mapFilter = '';
      mapSelectedId = null;
      resetMapCamera();
      mapViewportObserver?.disconnect();
      box.replaceChildren();
    }
    if (!project) {
      const emp = h('div', 'map-empty', 'Open a project folder to see its imports and dependents.');
      const b = h('button', 'btn sm', 'Open project folder');
      b.type = 'button';
      b.onclick = pickProject;
      emp.append(b);
      box.replaceChildren(emp);
      return;
    }
    if (!box.querySelector('.map-wrap')) box.replaceChildren(h('div', 'map-empty', 'Mapping imports and dependents…'));
    const v = currentView();
    const res = await api.codeMap?.(project, sessionTouchedFiles(v)).catch(() => null);
    if (seq !== mapSeq || S.project !== project) return;
    if (!res || !res.nodes?.length) {
      mapViewportObserver?.disconnect();
      const empty = h('div', 'map-empty', res ? 'No source modules were indexed in this folder.' : 'Could not load the dependency graph.');
      const refresh = h('button', 'btn sm', 'Refresh map');
      refresh.type = 'button';
      refresh.onclick = () => renderMap();
      empty.appendChild(refresh);
      box.replaceChildren(empty);
      return;
    }
    const ch = v?.data?.changes || {};
    const wrap = h('div', 'map-wrap');
    const impacted = res.blastRadius;
    const touched = res.nodes.filter((n) => n.touched).length;
    wrap.innerHTML = `
      <header class="map-head">
        <div class="map-heading">
          <span class="map-heading-icon" aria-hidden="true">${icon('network', 'sm')}</span>
          <div><h2>Codebase Impact Map</h2><p>${esc(baseName(project))}</p></div>
        </div>
        <button type="button" class="ui-icon-btn map-ref" title="Refresh map" aria-label="Refresh map">${icon('refresh', 'sm')}</button>
      </header>
      <div class="map-toolbar">
        <label class="map-search-row">${icon('search', 'sm')}<input class="map-filter" type="search" aria-label="Search mapped files or symbols" placeholder="Find files or symbols…" /></label>
        <div class="map-stats"><span><b>${res.totalFiles}</b> indexed${res.truncated ? ' (partial scan)' : ''}</span><span><b>${touched}</b> touched</span><span><b>${impacted.length}${impacted.length === 40 ? '+' : ''}</b> potential impact</span></div>
      </div>
      <div class="map-workspace">
        <section class="map-canvas" aria-label="Dependency graph">
          <div class="map-canvas-bar">
            <span class="map-count" role="status"></span>
            <div class="map-zoom" role="group" aria-label="Graph zoom">
              <button type="button" data-map-zoom="out" aria-label="Zoom out" title="Zoom out">−</button>
              <span class="map-scale" aria-label="Current zoom">100%</span>
              <button type="button" data-map-zoom="in" aria-label="Zoom in" title="Zoom in">+</button>
              <button type="button" data-map-zoom="fit" aria-label="Fit graph" title="Fit graph (0)">Fit</button>
            </div>
          </div>
          <div class="map-graph-host" tabindex="0" aria-label="Graph canvas. Scroll to zoom, drag to pan, or press plus, minus, and zero to zoom or fit."></div>
          <div class="map-legend"><span><i class="lg-dot mod"></i>Edited</span><span><i class="lg-dot tch"></i>Touched</span><span><i class="lg-dot bls"></i>Potential impact</span><span><i class="lg-dot hub"></i>Module</span><span class="map-legend-direction">${icon('arrowRight', 'xs')}Imports</span></div>
        </section>
        <aside class="map-inspector" aria-label="File details">
          <div class="map-detail-host"></div>
          <section class="map-related"></section>
        </aside>
      </div>`;
    $('.map-ref', wrap).onclick = () => renderMap();
    const filterInp = $('.map-filter', wrap);
    const svgHost = $('.map-graph-host', wrap);
    const detailHost = $('.map-detail-host', wrap);
    const related = $('.map-related', wrap);
    mapViewportObserver?.disconnect();
    const setGraph = wireMapViewport(svgHost, $('.map-zoom', wrap));

    const paintDetail = (node) => {
      detailHost.replaceChildren();
      if (!node) return;
      const d = h('div', 'map-detail');
      d.innerHTML = `
        <h3>Selected file</h3>
        <div class="map-detail-top"><span aria-hidden="true">${icon('fileCode', 'sm')}</span>
          <div><div class="map-detail-name">${esc(node.label)}</div><div class="map-detail-path">${esc(node.dir === '.' ? 'Project root' : node.dir)}</div></div>
        </div>
        <dl class="map-detail-meta"><div><dt>Dependents</dt><dd>${node.inDeg}</dd></div><div><dt>Imports</dt><dd>${node.outDeg}</dd></div></dl>
        ${node.syms?.length ? '<div class="map-symbols"><h4>Symbols</h4><div class="map-detail-syms"></div></div>' : ''}
        <div class="map-detail-acts">
          <button type="button" class="btn sm primary md-open" ${node.exists === false ? 'disabled' : ''}>${icon('fileCode', 'xs')}Open file</button>
          <button type="button" class="btn sm ghost md-at">${icon('at', 'xs')}Mention</button>
          ${ch[node.id] ? `<button type="button" class="btn sm ghost md-diff">${icon('diff', 'xs')}Diff</button>` : ''}
        </div>`;
      const symbols = $('.map-detail-syms', d);
      for (const symbol of node.syms || []) symbols.appendChild(h('code', '', symbol));
      $('.md-open', d).onclick = () => Editor.openFile(node.id);
      $('.md-at', d).onclick = () => insertAtCursor(`@${node.id} `);
      const diff = $('.md-diff', d);
      if (diff) diff.onclick = () => Editor.openSessionDiff(node.id);
      detailHost.appendChild(d);
    };

    const drawGraph = () => {
      const q = mapFilter.trim().toLowerCase();
      const filtered = q ? res.nodes.filter((n) => n.id.toLowerCase().includes(q) || (n.syms || []).some((symbol) => symbol.toLowerCase().includes(q))) : res.nodes;
      const shown = filtered.slice(0, 18);
      $('.map-count', wrap).textContent = q
        ? `${shown.length} of ${filtered.length} matches`
        : `${shown.length} shown · ${res.nodes.length} mapped`;
      svgHost.replaceChildren();
      if (!shown.length) {
        svgHost.appendChild(h('div', 'map-empty', 'No mapped files or symbols match this search.'));
        paintDetail(null);
        setGraph(null, null);
        return;
      }

      const selected = shown.find((n) => n.id === mapSelectedId) || shown.find((n) => n.touched) || shown[0];
      mapSelectedId = selected.id;
      const pos = new Map();
      const W = 540, NW = 148, NH = 40;
      let columns;
      if (shown.some((n) => n.touched || n.blast > 0)) {
        columns = [
          shown.filter((n) => !n.touched && n.blast > 0),
          shown.filter((n) => n.touched),
          shown.filter((n) => !n.touched && !n.blast),
        ].filter((col) => col.length);
      } else {
        const count = shown.length === 1 ? 1 : shown.length <= 6 ? 2 : 3;
        columns = Array.from({ length: count }, (_, i) => shown.filter((_, j) => j % count === i));
      }
      const maxRows = Math.max(...columns.map((col) => col.length));
      const H = Math.max(250, maxRows * 62 + 28);
      const centers = [[270], [152, 388], [91, 270, 449]][columns.length - 1];
      columns.forEach((col, i) => {
        const gap = (H - 36) / col.length;
        col.forEach((node, row) => pos.set(node.id, { x: centers[i], y: 18 + gap * (row + 0.5) }));
      });
      const graph = buildMapSvg(W, H, NW, NH, shown, res.edges, pos, ch, paintDetail);
      svgHost.appendChild(graph);
      paintDetail(selected);
      setGraph(graph, { width: W, height: H });
    };

    related.appendChild(h('h3', '', impacted.length ? 'Potential dependents' : 'Connected files'));
    const list = h('div', 'map-blast');
    for (const node of impacted.length ? impacted.slice(0, 12) : res.nodes.slice(0, 8)) {
      const row = h('button', 'row map-b-row');
      row.type = 'button';
      row.innerHTML = `${icon('fileCode', 'ficon')}<span class="t mono"></span><span class="meta"></span>`;
      $('.t', row).textContent = node.id;
      $('.meta', row).textContent = impacted.length ? (node.depth === 1 ? 'Direct' : 'Indirect') : `${node.inDeg} in · ${node.outDeg} out`;
      row.title = `Open ${node.id}`;
      row.onclick = () => Editor.openFile(node.id);
      list.appendChild(row);
    }
    related.appendChild(list);

    const oldFilter = $('.map-filter', box);
    const retainFilterFocus = oldFilter && document.activeElement === oldFilter;
    const caret = retainFilterFocus ? oldFilter.selectionStart : null;
    filterInp.value = mapFilter;
    filterInp.oninput = () => { mapFilter = filterInp.value; resetMapCamera(); drawGraph(); };
    box.replaceChildren(wrap);
    drawGraph();
    if (retainFilterFocus) {
      filterInp.focus({ preventScroll: true });
      if (caret !== null) filterInp.setSelectionRange(caret, caret);
    }
  }
  function buildMapSvg(W, H, NW, NH, nodes, edges, pos, ch, onSelect) {
    const el = (name) => document.createElementNS('http://www.w3.org/2000/svg', name);
    const svg = el('svg');
    svg.setAttribute('class', 'map-svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.innerHTML = '<defs><marker id="map-import-arrow" viewBox="0 0 9 9" refX="8" refY="4.5" markerWidth="7" markerHeight="7" orient="auto"><path d="M1 1.5 7 4.5 1 7.5" /></marker></defs>';
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const edgeEls = [];
    const nodeEls = new Map();
    for (const e of edges) {
      const a = pos.get(e.from), b = pos.get(e.to);
      if (!a || !b || e.from === e.to) continue;
      const from = byId.get(e.from), to = byId.get(e.to);
      const isBlast = from.blast > 0 && to.touched;
      const isActive = from.touched || to.touched;
      const path = el('path');
      let route;
      if (a.x === b.x) {
        const side = a.x < W / 2 ? -1 : 1;
        const start = a.x + side * NW / 2;
        const outside = start + side * 16;
        route = `M${start} ${a.y} C${outside} ${a.y}, ${outside} ${b.y}, ${start + side * 2} ${b.y}`;
      } else {
        const direction = Math.sign(b.x - a.x);
        const start = a.x + direction * NW / 2;
        const end = b.x - direction * (NW / 2 + 2);
        const mid = (start + end) / 2;
        route = `M${start} ${a.y} C${mid} ${a.y}, ${mid} ${b.y}, ${end} ${b.y}`;
      }
      path.setAttribute('d', route);
      path.setAttribute('class', 'map-edge' + (isBlast ? ' blast' : isActive ? ' active' : ''));
      path.setAttribute('marker-end', 'url(#map-import-arrow)');
      svg.appendChild(path);
      edgeEls.push({ el: path, from: e.from, to: e.to });
    }

    const highlight = (id) => {
      svg.classList.toggle('has-hover', !!id);
      const neighbors = new Set([id]);
      for (const edge of edgeEls) {
        const hit = edge.from === id || edge.to === id;
        edge.el.classList.toggle('hl', hit);
        if (hit) { neighbors.add(edge.from); neighbors.add(edge.to); }
      }
      for (const [nodeId, nodeEl] of nodeEls) nodeEl.classList.toggle('hl', neighbors.has(nodeId));
    };
    const select = (node) => {
      mapSelectedId = node.id;
      for (const [id, nodeEl] of nodeEls) {
        nodeEl.classList.toggle('selected', id === node.id);
        nodeEl.setAttribute('aria-pressed', String(id === node.id));
      }
      onSelect(node);
    };

    for (const n of nodes) {
      const p = pos.get(n.id);
      const cls = ch[n.id] ? 'modified' : n.touched ? 'touched' : n.blast > 0 ? 'blast' : 'hub';
      const g = el('g');
      const selected = n.id === mapSelectedId;
      g.setAttribute('class', `map-node ${cls}` + (selected ? ' selected' : ''));
      g.setAttribute('transform', `translate(${p.x - NW / 2}, ${p.y - NH / 2})`);
      g.setAttribute('role', 'button');
      g.setAttribute('tabindex', '0');
      g.setAttribute('aria-label', n.id);
      g.setAttribute('aria-pressed', String(selected));
      const tip = el('title');
      tip.textContent = `${n.id} · ${n.inDeg} dependents · ${n.outDeg} imports`;
      const rect = el('rect');
      rect.setAttribute('width', String(NW));
      rect.setAttribute('height', String(NH));
      rect.setAttribute('rx', '8');
      const dot = el('circle');
      dot.setAttribute('class', 'map-node-dot');
      dot.setAttribute('cx', '13');
      dot.setAttribute('cy', '20');
      dot.setAttribute('r', '3');
      const text = el('text');
      text.setAttribute('class', 'map-node-label');
      text.setAttribute('x', '23');
      text.setAttribute('y', '24');
      text.textContent = n.label.length > 18 ? n.label.slice(0, 17) + '…' : n.label;
      g.append(tip, rect, dot, text);
      g.onmouseenter = g.onfocus = () => highlight(n.id);
      g.onmouseleave = () => { if (document.activeElement !== g) highlight(null); };
      g.onblur = () => highlight(null);
      g.onclick = () => select(n);
      g.ondblclick = () => { if (n.exists !== false) Editor.openFile(n.id); };
      g.onkeydown = (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          select(n);
        }
      };
      svg.appendChild(g);
      nodeEls.set(n.id, g);
    }
    return svg;
  }

  return { renderMap };
})();
