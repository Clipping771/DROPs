const fs = require('fs');
const tools = require('./tools');

/** Built-in tools offered only once used or loaded through `search_tools`. */
function optInToolNames() {
  return new Set([
    'swarm', 'run_workflow', 'mark_chapter', 'generate_wiki', 'install_bit',
    'computer', 'app', 'generate_image', 'schedule', 'ship_check', 'other_chats', 'watch_work', 'user_terminal', 'drops_settings', 'find_breaking_change',
    'impact', 'audit', 'verify_build', 'wrap_up', 'remember', 'show_files',
    'notebook_edit', 'apply_patch', 'learn_lesson', 'send_process_input', 'free_asset',
  ]);
}

/** Read a short ±5-line code snippet around a failing file:line frame for immediate error context. */
function readFrameSnippet(root, frame) {
  const m = String(frame || '').match(/^(.+?):(\d+)(?::\d+)?$/);
  if (!root || !m) return '';
  try {
    const abs = tools.resolveInRoot(root, m[1]);
    const lineNo = Math.max(1, Number(m[2]));
    const lines = fs.readFileSync(abs, 'utf8').split(/\r?\n/);
    const from = Math.max(0, lineNo - 6);
    const to = Math.min(lines.length, lineNo + 5);
    const snippet = lines.slice(from, to).map((l, idx) => `${from + idx + 1}${from + idx + 1 === lineNo ? ' >' : '  '}\t${l}`).join('\n');
    return snippet ? `\n[DROPs] Code around ${m[1]}:${lineNo}:\n${snippet.slice(0, 700)}` : '';
  } catch { return ''; }
}

module.exports = { optInToolNames, readFrameSnippet };
