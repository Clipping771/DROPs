/* DROPs renderer — formulas, diagrams, tables, quoting and prompt history in the chat. */
'use strict';

// ---------- formulas: $x$, $$x$$, \(x\) and \[x\] become MathML, which Chromium draws itself ----------
function mathHtml(tex, display) {
  try { return temml.renderToString(tex.trim(), { displayMode: display, throwOnError: true, trust: false }); }
  catch { return `<code>${esc(tex)}</code>`; }
}
marked.use({
  extensions: [
    {
      name: 'mathBlock', level: 'block',
      start: (src) => src.match(/(?:^|\n) {0,3}(?:\$\$|\\\[)/)?.index,
      tokenizer(src) {
        const m = /^ {0,3}(?:\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\])[ \t]*(?:\n+|$)/.exec(src);
        return m ? { type: 'mathBlock', raw: m[0], tex: m[1] ?? m[2] } : undefined;
      },
      renderer: (token) => `<div class="md-math">${mathHtml(token.tex, true)}</div>\n`,
    },
    {
      name: 'mathInline', level: 'inline',
      start: (src) => src.match(/\$|\\\(/)?.index,
      tokenizer(src) {
        // As in Pandoc: no space inside the dollars and no digit after them, so "$5 and $10" stays money.
        const m = /^(?:\$\$([^$\n]+?)\$\$|\$(?![\s$])((?:\\.|[^$\\\n])+?)(?<!\s)\$(?!\d)|\\\((.+?)\\\))/.exec(src);
        return m ? { type: 'mathInline', raw: m[0], tex: m[1] ?? m[2] ?? m[3] } : undefined;
      },
      renderer: (token) => mathHtml(token.tex, false),
    },
  ],
});

// ---------- diagrams: a ```mermaid block is drawn; its code stays one click away ----------
let mermaidLoading = null, chartCount = 0, chartQueue = Promise.resolve();
function loadMermaid() {
  return mermaidLoading ||= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = location.pathname.endsWith('index.bundle.html') ? 'mermaid.bundle.js' : '../../node_modules/mermaid/dist/mermaid.min.js';
    script.onload = () => resolve(globalThis.mermaid);
    script.onerror = () => { mermaidLoading = null; reject(new Error('The diagram library did not load.')); };
    document.head.appendChild(script);
  });
}
/**
 * Models often leave out the quotes Mermaid needs around a label with brackets: A[streak(days, today)].
 * Shapes that are made of brackets, such as A[(database)] and A[[step]], stay as they are.
 */
function quoteChartLabels(source) {
  if (!/^\s*(?:flowchart|graph)\b/m.test(source)) return source;
  const quote = (text) => `"${text.trim().replace(/"/g, '#quot;')}"`;
  return source
    .replace(/(\b\w+)\[(?![[(/\\"])([^\]\n]*[(){}"][^\]\n]*)\]/g, (_, id, text) => `${id}[${quote(text)}]`)
    .replace(/(\b\w+)\{(?![{"])([^}\n]*[()[\]"][^}\n]*)\}/g, (_, id, text) => `${id}{${quote(text)}}`)
    .replace(/\|(?!")([^|\n]*[()[\]{}"][^|\n]*)\|/g, (_, text) => `|${quote(text)}|`);
}
/** One at a time: a diagram that cannot be read must not take the next one with it. */
function drawChart(pre, source) {
  chartQueue = chartQueue.then(() => drawChartNow(pre, source));
}
async function drawChartNow(pre, source) {
  try {
    const lib = await loadMermaid();
    lib.initialize({ startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true, htmlLabels: false,
      theme: 'base', fontFamily: getComputedStyle(document.body).fontFamily, themeVariables: document.documentElement.dataset.theme === 'light'
        ? { primaryColor: '#f4f5f7', primaryTextColor: '#1b1d22', primaryBorderColor: '#9aa1ad', lineColor: '#6b7280', edgeLabelBackground: '#ffffff' }
        : { darkMode: true, background: '#0b0c0f', primaryColor: '#1b1d22', primaryTextColor: '#e8e8ea', primaryBorderColor: '#5b616e', lineColor: '#8b919d', edgeLabelBackground: '#0b0c0f' } });
    const draw = (text) => lib.render(`chat-chart-${++chartCount}`, text);
    const { svg } = await draw(source).catch((error) => {
      const quoted = quoteChartLabels(source);
      if (quoted === source) throw error;
      return draw(quoted);
    });
    if (!pre.isConnected) return;
    const chart = h('div', 'md-chart');
    chart.setAttribute('role', 'img');
    chart.setAttribute('aria-label', 'Diagram');
    chart.innerHTML = DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true }, ADD_TAGS: ['style'] });
    pre.appendChild(chart);
    pre.classList.add('is-chart');
    const flip = h('button', 'btn ghost sm', 'Code'); flip.type = 'button';
    flip.onclick = () => { flip.textContent = pre.classList.toggle('is-chart') ? 'Code' : 'Diagram'; };
    pre.querySelector(':scope > .code-head > span')?.after(flip);
  } catch { /* not valid Mermaid: the code stays, as before */ }
}

// ---------- code blocks ----------
const SHELL_LANG = /^(?:sh|bash|shell|zsh|console|powershell|ps1|pwsh|cmd|bat)$/i;
function codeTools(pre, code, lang, head) {
  if (/^mermaid$/i.test(lang)) { drawChart(pre, code.textContent); return; }
  if (SHELL_LANG.test(lang)) {
    const run = h('button', 'btn ghost sm', 'To terminal'); run.type = 'button';
    run.title = 'Put this in the terminal. It runs when you press Enter.';
    run.onclick = () => {
      Panels.switchTab('terminal');
      const box = $('#termBody .term-in');
      if (!box) { toast('The terminal is not ready.'); return; }
      box.value = code.textContent.trim().split('\n').map((line) => line.replace(/^\$ /, '')).join(' ; ');
      box.focus();
    };
    head.append(run);
  }
  const wrap = h('button', 'btn ghost sm', 'Wrap'); wrap.type = 'button';
  wrap.title = 'Break long lines'; wrap.setAttribute('aria-pressed', 'false');
  wrap.onclick = () => wrap.setAttribute('aria-pressed', String(pre.classList.toggle('is-wrapped')));
  head.append(wrap);
}

/** The table as spreadsheet cells: Excel and Sheets paste it into columns. */
function tableText(table) {
  return [...table.rows].map((row) => [...row.cells].map((cell) => cell.innerText.trim().replace(/\s+/g, ' ')).join('\t')).join('\n');
}
function addTableCopy(wrap) {
  if (wrap.querySelector(':scope > .table-copy')) return;
  const b = h('button', 'btn ghost sm table-copy'); b.type = 'button';
  b.innerHTML = icon('copy', 'xs'); b.title = 'Copy table'; b.setAttribute('aria-label', 'Copy table');
  b.onclick = () => copyWithTick(b, tableText(wrap.querySelector('table')), 'Could not copy this table.');
  wrap.appendChild(b);
}

// ---------- quoting: select text in the chat, then Quote ----------
function quoteSelection() {
  const selection = getSelection();
  let text = selection && !selection.isCollapsed ? selection.toString().trim() : '';
  // Each sign of a formula comes out on a line of its own.
  if (text && selection.rangeCount) {
    const copy = selection.getRangeAt(0).cloneContents();
    if (copy.querySelector('math') && !copy.querySelector('p, li, tr, pre')) text = copy.textContent.trim();
  }
  const node = selection?.anchorNode;
  const host = node instanceof Element ? node : node?.parentElement;
  const old = $('#quoteBtn');
  if (!text || !host?.closest('#threads .md, #threads .bubble')) { old?.remove(); return; }
  const box = selection.getRangeAt(0).getBoundingClientRect();
  const b = old || h('button', 'btn sm', 'Quote'); b.id = 'quoteBtn'; b.type = 'button';
  b.title = 'Ask about this text';
  b.onmousedown = (e) => e.preventDefault(); // keeps the selection
  b.onclick = () => {
    const input = $('#input');
    const quoted = text.split('\n').map((line) => `> ${line}`).join('\n');
    input.value = `${input.value.trim() ? `${input.value.trimEnd()}\n\n` : ''}${quoted}\n\n`;
    b.remove(); selection.removeAllRanges();
    autosize(); updateComposer(); input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  };
  document.body.appendChild(b);
  b.style.left = `${Math.max(8, Math.min(innerWidth - b.offsetWidth - 8, box.left + box.width / 2 - b.offsetWidth / 2))}px`;
  b.style.top = `${box.top > 48 ? box.top - b.offsetHeight - 6 : box.bottom + 6}px`;
}
document.addEventListener('mouseup', () => setTimeout(quoteSelection, 0));
document.addEventListener('selectionchange', () => { if (getSelection()?.isCollapsed) $('#quoteBtn')?.remove(); });
document.addEventListener('scroll', () => $('#quoteBtn')?.remove(), true);

// ---------- earlier messages: Arrow Up in an empty message box ----------
const recall = { at: -1, text: '' };
function recallPrompt(e, input) {
  if (!['ArrowUp', 'ArrowDown'].includes(e.key) || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return false;
  const active = recall.at >= 0 && input.value === recall.text;
  if (!active && (e.key !== 'ArrowUp' || input.value)) return false;
  const past = [...new Set((currentView()?.data.turns || []).map((turn) => String(turn.text || '').trim()).filter(Boolean).reverse())];
  const next = (active ? recall.at : -1) + (e.key === 'ArrowUp' ? 1 : -1);
  if (next >= past.length) return active;
  recall.at = next; recall.text = next < 0 ? '' : past[next];
  input.value = recall.text;
  input.setSelectionRange(input.value.length, input.value.length);
  return true;
}

// ---------- what the agent is doing, and how full its memory is ----------
/** "Writing app.js · 84 lines" while a file is still being written, from the half-sent arguments. */
function writingLabel(name, raw) {
  if (!['write_file', 'edit_file', 'multi_edit', 'apply_patch'].includes(name)) return '';
  const file = raw.match(/"(?:path|file)"\s*:\s*"((?:\\.|[^"\\])+)"/)?.[1];
  if (!file) return '';
  const lines = (raw.match(/(?<!\\)(?:\\\\)*\\n/g) || []).length;
  return `${name === 'write_file' ? 'Writing' : 'Editing'} ${baseName(file.replace(/\\\\/g, '/'))}${lines > 1 ? ` · ${lines} lines` : ''}`;
}
function renderContextMeter() {
  const meter = $('#ctxMeter');
  if (!meter) return;
  const used = currentView()?.data.usage?.context || 0, max = contextMax();
  meter.hidden = meter.previousElementSibling.hidden = !used || !max;
  if (meter.hidden) return;
  const pct = Math.max(1, Math.min(100, Math.round(used / max * 100)));
  meter.textContent = `${pct}% context`;
  meter.title = `${fmtTok(used)} of ${fmtTok(max)} tokens used. Older messages are summarised when it fills up.`;
  meter.classList.toggle('is-high', pct >= 75);
}
