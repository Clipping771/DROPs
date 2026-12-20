// @ts-check
// User-defined named agents (D5): loaded from .drops/agents/*.{md,json} and ~/.drops/agents/*.{md,json}.
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function parseFrontmatter(raw) {
  const m = String(raw || '').replace(/^\ufeff/, '').match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { meta: {}, body: String(raw || '').trim() };
  /** @type {Record<string, any>} */
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1].trim().toLowerCase();
    /** @type {any} */
    let val = kv[2].trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    if (key === 'tools') {
      if (val.startsWith('[') && val.endsWith(']')) {
        val = val.slice(1, -1).split(',').map((s) => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
      } else {
        val = val.split(',').map((s) => s.trim()).filter(Boolean);
      }
    }
    meta[key] = val;
  }
  return { meta, body: m[2].trim() };
}

function parseAgentFile(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const fallbackName = path.basename(filePath, path.extname(filePath)).toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
  if (filePath.endsWith('.json')) {
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object') return null;
    const toolList = Array.isArray(data.tools) ? data.tools.map(String).filter(Boolean) : [];
    return {
      name: String(data.name || fallbackName).trim(),
      description: String(data.description || '').trim(),
      model: data.model ? String(data.model).trim() : '',
      tools: toolList,
      mode: data.mode === 'edit' ? 'edit' : 'research',
      instructions: String(data.instructions || data.prompt || '').trim(),
      source: filePath,
    };
  }
  const { meta, body } = parseFrontmatter(raw);
  const toolList = Array.isArray(meta.tools) ? meta.tools : [];
  return {
    name: String(meta.name || fallbackName).trim(),
    description: String(meta.description || '').trim(),
    model: meta.model ? String(meta.model).trim() : '',
    tools: toolList,
    mode: meta.mode === 'edit' ? 'edit' : 'research',
    instructions: body,
    source: filePath,
  };
}

/** Loads custom agents; project .drops/agents overrides global ~/.drops/agents on the same name. */
function loadCustomAgents(projectDir, userHome = os.homedir()) {
  const dirs = [];
  if (userHome) dirs.push(path.join(userHome, '.drops', 'agents'));
  if (projectDir) dirs.push(path.join(projectDir, '.drops', 'agents'));
  const byName = new Map();
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => /\.(md|json)$/i.test(f)).sort(); } catch { continue; }
    for (const f of files) {
      try {
        const agent = parseAgentFile(path.join(dir, f));
        if (agent?.name) byName.set(agent.name.toLowerCase(), agent);
      } catch { /* ignore malformed agent file */ }
    }
  }
  return [...byName.values()];
}

function getCustomAgent(projectDir, name, userHome = os.homedir()) {
  const want = String(name || '').trim().toLowerCase();
  if (!want) return null;
  return loadCustomAgents(projectDir, userHome).find((a) => a.name.toLowerCase() === want) || null;
}

function formatCustomAgentsPrompt(projectDir, userHome = os.homedir()) {
  const list = loadCustomAgents(projectDir, userHome);
  if (!list.length) return '';
  return '\n\n# Custom agents (.drops/agents)\nCall `task` with `agent: "<name>"` to run a user-defined agent:\n'
    + list.map((a) => `- ${a.name}${a.description ? `: ${a.description}` : ''}${a.tools.length ? ` [tools: ${a.tools.join(', ')}]` : ''}`).join('\n');
}

module.exports = { parseFrontmatter, parseAgentFile, loadCustomAgents, getCustomAgent, formatCustomAgentsPrompt };
