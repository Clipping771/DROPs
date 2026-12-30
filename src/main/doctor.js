// /doctor — deterministic environment, git, provider, MCP, hooks, and disk health checks.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

/** The first line a program says, or null. Asked in the background: the window must not stand still meanwhile. */
function runCmd(cmd, args, cwd) {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, encoding: 'utf8', timeout: 3000, windowsHide: true }, (err, out) => resolve(err ? null : String(out).trim().split(/\r?\n/)[0]));
  });
}

/**
 * Runs environment and setup diagnostics without exposing secrets or key values.
 * @param {Record<string, any>} [opts]
 * @returns {Promise<{ ok: boolean, checks: Array<{ name: string, status: 'ok'|'warn'|'error', detail: string }>, summaryText: string }>}
 */
async function runDoctor({
  projectDir = '',
  settings = {},
  keys = {},
  mcpStatus = [],
  hooksInfo = null,
  skillsCount = 0,
  commandsCount = 0,
  execCmd = runCmd,
} = {}) {
  const checks = [];
  const push = (name, status, detail) => checks.push({ name, status, detail });

  push('Node.js', 'ok', process.version);

  const at = projectDir && fs.existsSync(projectDir) ? projectDir : process.cwd();
  const [gitVer, ghVer] = await Promise.all([execCmd('git', ['--version'], at), execCmd('gh', ['--version'], at)]);
  push('Git CLI', gitVer ? 'ok' : 'error', gitVer || 'git not found on PATH');

  push('GitHub CLI (gh)', ghVer ? 'ok' : 'warn', ghVer || 'gh not found (optional for /pr and /ci)');

  if (projectDir && fs.existsSync(projectDir)) {
    const isRepo = fs.existsSync(path.join(projectDir, '.git'));
    push('Workspace', isRepo ? 'ok' : 'warn', `${projectDir}${isRepo ? ' (git repo)' : ' (no .git)'}`);
  } else {
    push('Workspace', 'warn', projectDir ? `Folder missing: ${projectDir}` : 'No project folder open');
  }

  try {
    const st = fs.statfsSync(at);
    const freeGb = (Number(st.bavail) * Number(st.bsize)) / (1024 ** 3);
    push('Disk space', freeGb >= 5 ? 'ok' : freeGb >= 1 ? 'warn' : 'error', `${freeGb.toFixed(1)} GB free`);
  } catch {
    push('Disk space', 'warn', 'Unable to read free disk space');
  }

  const configured = [];
  if (keys.anthropic) configured.push('Claude');
  if (keys.gemini) configured.push('Gemini');
  // The same list the model menu uses; a server the user added has its own name there.
  const { PROVIDERS } = require('./model-ids');
  for (const [id, p] of Object.entries(settings.providers || {})) if (p?.enabled) configured.push(p.label || PROVIDERS[id]?.label || id);
  // Ollama's address is always set, so it says nothing about whether Ollama runs.
  push('Providers', configured.length ? 'ok' : 'warn', configured.length ? configured.join(', ') : 'No key and no server added; only local Ollama models, if Ollama runs');

  if (Array.isArray(mcpStatus) && mcpStatus.length) {
    const failed = mcpStatus.filter((m) => m.status === 'error' || m.error);
    const ready = mcpStatus.filter((m) => m.status === 'connected' || m.status === 'ready');
    push('MCP servers', failed.length ? 'warn' : 'ok', `${ready.length}/${mcpStatus.length} ready${failed.length ? ` (${failed.map((m) => m.name).join(', ')} failed)` : ''}`);
  } else {
    push('MCP servers', 'ok', 'None configured');
  }

  if (hooksInfo?.error) {
    push('Hooks', 'error', hooksInfo.error);
  } else {
    const n = Array.isArray(hooksInfo?.hooks) ? hooksInfo.hooks.length : 0;
    push('Hooks', 'ok', `${n} active hook${n === 1 ? '' : 's'}`);
  }

  push('Skills & commands', 'ok', `${skillsCount} skill${skillsCount === 1 ? '' : 's'}, ${commandsCount} custom command${commandsCount === 1 ? '' : 's'}`);

  const ok = !checks.some((c) => c.status === 'error');
  const tag = { ok: '[OK]', warn: '[WARN]', error: '[ERR]' };
  const summaryText = checks.map((c) => `${tag[c.status]} ${c.name}: ${c.detail}`).join('\n');
  return { ok, checks, summaryText };
}

module.exports = { runDoctor };
