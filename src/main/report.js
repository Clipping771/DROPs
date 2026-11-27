// Session exports: Markdown transcript, self-contained HTML review report, and shareable JSON.
const { redact } = require('./shell');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const scrubText = (s) => redact(String(s ?? '')).text;
const blocksOf = (m) => (typeof m?.content === 'string' ? [{ type: 'text', text: m.content }] : Array.isArray(m?.content) ? m.content : []);
const isInternal = (t) => /^\[(DROPs verification guard|Request interrupted|Context summary)/.test(String(t ?? ''));

function scrubDeep(val, depth = 0, seen = new WeakSet()) {
  if (val == null) return val;
  if (typeof val === 'string') return redact(val).text;
  if (typeof val !== 'object') return val;
  if (depth > 16 || seen.has(val)) return undefined;
  seen.add(val);
  try {
    if (Array.isArray(val)) return val.map((v) => scrubDeep(v, depth + 1, seen));
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (k.startsWith('_')) continue;
      out[k] = scrubDeep(v, depth + 1, seen);
    }
    return out;
  } finally {
    seen.delete(val);
  }
}

function toMarkdown(data) {
  const lines = [`# ${scrubText(data.title)}`, '', `Project: \`${scrubText(data.projectDir)}\``, ''];
  for (const m of [...(data.archive || []), ...(data.messages || [])]) {
    for (const b of blocksOf(m)) {
      if (b.type === 'text' && !isInternal(b.text)) lines.push(`**${m.role === 'user' ? 'You' : 'DROPs'}:** ${scrubText(b.text)}`, '');
      else if (b.type === 'tool_use') lines.push(`> \`${scrubText(b.name)}\` ${scrubText(JSON.stringify(scrubDeep(b.input))).slice(0, 200)}`, '');
    }
  }
  return lines.join('\n');
}

// Shareable session: strips provider-private data, secrets, and image payloads; keeps transcript, diffs and plan.
function toShareJson(data) {
  const clean = (m) => ({
    role: m.role,
    content: blocksOf(m)
      .filter((b) => b && b.type !== 'thinking')
      .map((b) => (b.type === 'image' ? { type: 'text', text: '[image]' } : scrubDeep(b))),
  });
  return JSON.stringify({
    h2oSession: 1,
    title: scrubText(data.title),
    exported: new Date().toISOString(),
    model: data.model,
    messages: [...(data.archive || []), ...(data.messages || [])].map(clean),
    toolMeta: scrubDeep(data.toolMeta),
    todos: scrubDeep(data.todos),
    changes: scrubDeep(data.changes),
    usage: scrubDeep(data.usage),
  }, null, 2);
}

function diffHtml(d) {
  if (!Array.isArray(d?.hunks)) return '';
  const rows = d.hunks.map((h) => `<tr class="hh"><td colspan="3">${esc(scrubText(h?.header))}</td></tr>` + (Array.isArray(h?.lines) ? h.lines : []).map((l) => {
    const cls = l?.t === '+' ? 'a' : l?.t === '-' ? 'd' : '';
    const prefix = l?.t === '+' ? '+' : l?.t === '-' ? '-' : ' ';
    return `<tr class="${cls}"><td class="n">${esc(l?.o ?? '')}</td><td class="n">${esc(l?.n ?? '')}</td><td><code>${prefix}${esc(scrubText(l?.s))}</code></td></tr>`;
  }).join('')).join('');
  return `<table class="diff">${rows}</table>`;
}

function mdLite(text) {
  return esc(scrubText(text))
    .replace(/```(\w*)\n([\s\S]*?)```/g, (_, l, c) => `<pre><code>${c}</code></pre>`)
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
    .replace(/^#{1,6} (.*)$/gm, '<h4>$1</h4>')
    .replace(/^[-*] (.*)$/gm, '<li>$1</li>')
    .replace(/\n{2,}/g, '<br><br>').replace(/\n/g, '<br>');
}

function toHtml(data) {
  const parts = [];
  for (const m of [...(data.archive || []), ...(data.messages || [])]) {
    const roleCls = m?.role === 'user' ? 'user' : 'assistant';
    const who = roleCls === 'user' ? 'You' : 'DROPs';
    for (const b of blocksOf(m)) {
      if (b?.type === 'text' && !isInternal(b.text)) parts.push(`<div class="msg ${roleCls}"><div class="who">${who}</div><div class="body">${mdLite(b.text)}</div></div>`);
      else if (b?.type === 'tool_use' && b.name !== 'todo_write') {
        const meta = data.toolMeta?.[b.id] || {};
        const summary = meta.summary || b.input?.path || b.input?.command || '';
        const st = meta.status === 'done' ? 'ok' : meta.status === 'error' || meta.status === 'denied' ? 'bad' : '';
        const out = meta.diff ? diffHtml(meta.diff) : meta.output ? `<pre>${esc(scrubText(String(meta.output).slice(0, 4000)))}</pre>` : '';
        const diffBadge = meta.diff ? ` <i class="a">+${Number(meta.diff.added) || 0}</i> <i class="d">−${Number(meta.diff.removed) || 0}</i>` : '';
        parts.push(`<details class="tool ${st}"${meta.diff ? ' open' : ''}><summary><b>${esc(scrubText(b.name))}</b> <span>${esc(scrubText(summary))}</span>${diffBadge}</summary>${out}</details>`);
      }
    }
  }
  const changes = Object.entries(data.changes || {}).map(([f, c]) => `<li><code>${esc(scrubText(f))}</code> <i class="a">+${Number(c?.added) || 0}</i> <i class="d">−${Number(c?.removed) || 0}</i></li>`).join('');
  const todos = (data.todos || []).map((t) => {
    const status = t?.status === 'completed' ? 'completed' : t?.status === 'in_progress' ? 'in_progress' : 'pending';
    return `<li class="${status}">${status === 'completed' ? '✓' : '○'} ${esc(scrubText(t?.content))}</li>`;
  }).join('');
  const u = data.usage || {};
  const inTok = (Number(u.input) || 0) + (Number(u.cacheRead) || 0);
  const outTok = Number(u.output) || 0;
  const costNum = Number(u.cost);
  const costHtml = Number.isFinite(costNum) && costNum > 0 ? ` · cost $${costNum.toFixed(3)}` : '';
  const csp = "default-src 'none'; style-src 'unsafe-inline'; img-src data:;";
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(scrubText(data.title))} — DROPs review</title>
<style>
:root{--bg:#fff;--fg:#18181b;--mut:#6b6b76;--line:#e5e5ea;--card:#fafafb;--add:#16a34a1a;--del:#dc26261a;--acc:#1f6feb}
@media (prefers-color-scheme:dark){:root{--bg:#0b0c0f;--fg:#ececef;--mut:#8a8a96;--line:#ffffff14;--card:#131418;--add:#4ade8020;--del:#f8717120;--acc:#60a5fa}}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.6 'Segoe UI',system-ui,sans-serif}main{max-width:900px;margin:0 auto;padding:32px 20px}
h1{font-size:22px;margin:0 0 4px}.sub{color:var(--mut);margin-bottom:24px}.grid{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:24px}
.card{border:1px solid var(--line);background:var(--card);border-radius:10px;padding:12px 14px}.card h3{margin:0 0 6px;font-size:12px;text-transform:uppercase;color:var(--mut);letter-spacing:.06em}
ul{margin:0;padding-left:18px}li.completed{color:var(--mut)}.msg{margin:14px 0}.who{font-size:12px;color:var(--mut);font-weight:600}.msg.user .body{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:8px 12px}
code{font-family:'Cascadia Code',Consolas,monospace;font-size:12.5px;background:var(--card);border:1px solid var(--line);border-radius:4px;padding:0 4px}pre{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:10px;overflow:auto;font-size:12px}pre code{border:0;padding:0}
details.tool{border:1px solid var(--line);border-radius:8px;margin:6px 0;background:var(--card)}details.tool summary{padding:6px 10px;cursor:pointer}details.tool summary span{color:var(--mut);font-family:Consolas,monospace;font-size:12px}
details.tool.bad{border-color:#dc262666}.a{color:#16a34a;font-style:normal}.d{color:#dc2626;font-style:normal}
table.diff{width:100%;border-collapse:collapse;font:12px Consolas,monospace}table.diff td{padding:0 6px;white-space:pre-wrap;word-break:break-all}table.diff td code{border:0;background:none;padding:0}
table.diff td.n{color:var(--mut);text-align:right;width:36px;user-select:none}tr.a{background:var(--add)}tr.d{background:var(--del)}tr.hh td{color:var(--mut);background:var(--card)}
footer{color:var(--mut);font-size:12px;margin-top:32px;border-top:1px solid var(--line);padding-top:12px}
</style></head><body><main>
<h1>${esc(scrubText(data.title))}</h1><div class="sub">DROPs session review · ${esc(new Date().toLocaleString())}${data.model ? ` · model ${esc(data.model)}` : ''}</div>
<div class="grid"><div class="card"><h3>Files changed</h3>${changes ? `<ul>${changes}</ul>` : '<span class="sub">none</span>'}</div><div class="card"><h3>Plan</h3>${todos ? `<ul style="list-style:none;padding:0">${todos}</ul>` : '<span class="sub">none</span>'}</div></div>
${parts.join('\n')}
<footer>Tokens: ${inTok} in / ${outTok} out${costHtml} · Generated by DROPs</footer>
</main></body></html>`;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
function assertSafeJson(val, depth = 0) {
  if (!val || typeof val !== 'object') return;
  if (depth > 24) throw new Error('Imported session nesting exceeds safe depth.');
  if (Array.isArray(val)) {
    for (let i = 0; i < val.length; i++) assertSafeJson(val[i], depth + 1);
    return;
  }
  for (const k of Object.keys(val)) {
    if (FORBIDDEN_KEYS.has(k)) throw new Error(`Imported session contains forbidden key: ${k}`);
    assertSafeJson(val[k], depth + 1);
  }
}

function sanitizeDiff(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return undefined;
  const hunks = Array.isArray(d.hunks) ? d.hunks.slice(0, 500).map((h) => ({
    header: typeof h?.header === 'string' ? h.header.slice(0, 500) : '',
    lines: Array.isArray(h?.lines) ? h.lines.slice(0, 5000).map((l) => ({
      t: l?.t === '+' || l?.t === '-' || l?.t === ' ' ? l.t : ' ',
      ...(Number.isFinite(l?.o) ? { o: Number(l.o) } : {}),
      ...(Number.isFinite(l?.n) ? { n: Number(l.n) } : {}),
      s: typeof l?.s === 'string' ? l.s : String(l?.s ?? ''),
    })) : [],
  })) : undefined;
  return {
    added: Number(d.added) || 0,
    removed: Number(d.removed) || 0,
    ...(d.isNew ? { isNew: true } : {}),
    ...(hunks ? { hunks } : {}),
  };
}

const stripCtrl = (s) => [...String(s ?? '')].filter((ch) => { const c = ch.charCodeAt(0); return c >= 32 && c !== 127; }).join('');

function validateImportedSession(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Not a valid DROPs session object.');
  assertSafeJson(raw);
  if (raw.h2oSession !== 1 || !Array.isArray(raw.messages)) throw new Error('Not a DROPs session file.');
  if (raw.messages.length > 10000) throw new Error('Imported session has too many messages (max 10000).');
  const title = stripCtrl(typeof raw.title === 'string' ? raw.title : 'Imported session').trim().slice(0, 200) || 'Imported session';
  const model = typeof raw.model === 'string' && raw.model.length <= 128 && /^[A-Za-z0-9._:@/-]+$/.test(raw.model) ? raw.model : undefined;
  const messages = raw.messages.map((m, idx) => {
    if (!m || typeof m !== 'object' || Array.isArray(m)) throw new Error(`Invalid message at index ${idx}.`);
    if (m.role !== 'user' && m.role !== 'assistant') throw new Error(`Invalid message role at index ${idx}.`);
    if (typeof m.content === 'string') return { role: m.role, content: m.content.slice(0, 500000) };
    if (!Array.isArray(m.content) || m.content.length > 200) throw new Error(`Invalid message content at index ${idx}.`);
    const blocks = m.content.map((b) => {
      if (!b || typeof b !== 'object' || Array.isArray(b)) throw new Error(`Invalid content block in message ${idx}.`);
      if (b.type === 'text') return { type: 'text', text: typeof b.text === 'string' ? b.text.slice(0, 500000) : String(b.text ?? '') };
      if (b.type === 'tool_use') {
        const rawIn = b.input && typeof b.input === 'object' && !Array.isArray(b.input) ? b.input : {};
        const inStr = JSON.stringify(rawIn);
        return {
          type: 'tool_use',
          id: typeof b.id === 'string' ? b.id.slice(0, 128) : '',
          name: typeof b.name === 'string' ? b.name.slice(0, 128) : '',
          input: inStr.length > 100_000 ? { _truncated: inStr.slice(0, 100_000) } : rawIn,
        };
      }
      if (b.type === 'tool_result') return {
        type: 'tool_result',
        tool_use_id: typeof b.tool_use_id === 'string' ? b.tool_use_id.slice(0, 128) : '',
        content: typeof b.content === 'string' ? b.content.slice(0, 500000) : Array.isArray(b.content) ? b.content.slice(0, 50).filter((c) => c?.type === 'text').map((c) => ({ type: 'text', text: String(c.text ?? '').slice(0, 100_000) })) : '',
        ...(b.is_error ? { is_error: true } : {}),
      };
      throw new Error(`Unsupported block type in imported message ${idx}: ${String(b.type)}`);
    });
    return { role: m.role, content: blocks };
  });
  let todos = [];
  if (raw.todos !== undefined) {
    if (!Array.isArray(raw.todos) || raw.todos.length > 500) throw new Error('Invalid imported todos.');
    todos = raw.todos.map((t) => {
      if (!t || typeof t !== 'object' || Array.isArray(t) || typeof t.content !== 'string') throw new Error('Invalid todo entry in imported session.');
      const status = t.status === 'completed' || t.status === 'in_progress' || t.status === 'pending' ? t.status : 'pending';
      return { content: t.content.slice(0, 1000), status, ...(typeof t.activeForm === 'string' ? { activeForm: t.activeForm.slice(0, 1000) } : {}) };
    });
  }
  const toolMeta = {};
  if (raw.toolMeta !== undefined) {
    if (!raw.toolMeta || typeof raw.toolMeta !== 'object' || Array.isArray(raw.toolMeta)) throw new Error('Invalid imported toolMeta.');
    for (const [k, v] of Object.entries(raw.toolMeta).slice(0, 5000)) {
      if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
      const entry = {};
      if (typeof v.status === 'string') entry.status = v.status.slice(0, 32);
      if (typeof v.summary === 'string') entry.summary = v.summary.slice(0, 1000);
      if (typeof v.output === 'string') entry.output = v.output.slice(0, 100000);
      const diff = sanitizeDiff(v.diff);
      if (diff) entry.diff = diff;
      if (Array.isArray(v.sources)) {
        entry.sources = v.sources.slice(0, 50).filter((s) => {
          try { const u = new URL(String(s?.url || '')); return u.protocol === 'http:' || u.protocol === 'https:'; } catch { return false; }
        }).map((s) => ({ title: typeof s.title === 'string' ? s.title.slice(0, 300) : '', url: String(s.url) }));
      }
      toolMeta[k] = entry;
    }
  }
  return { title, model, messages, toolMeta, todos };
}

module.exports = { toMarkdown, toHtml, toShareJson, validateImportedSession };
