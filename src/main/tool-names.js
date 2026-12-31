// @ts-check
// Models learned the tools of other coding programs: they say "Read" or "bash" where DROPs says read_file or shell.
// The right name is put in before anything looks at the call, so permissions and limits see the tool that really runs.

const SAME_TOOL = {
  read_file: ['read', 'view', 'view_file', 'open_file', 'cat', 'get_file', 'read_file_content'],
  write_file: ['write', 'create_file', 'create', 'save_file', 'write_to_file', 'new_file', 'file_write'],
  edit_file: ['edit', 'str_replace', 'replace_in_file', 'search_replace', 'search_and_replace', 'replace', 'file_edit'],
  list_dir: ['ls', 'list', 'list_files', 'list_directory', 'listdir', 'dir'],
  glob: ['file_search', 'find_files', 'glob_file_search', 'glob_search'],
  grep: ['grep_search', 'search_files', 'search_code', 'search_file_content', 'ripgrep', 'rg'],
  shell: ['bash', 'sh', 'terminal', 'cmd', 'exec', 'run', 'run_command', 'run_shell', 'run_shell_command', 'run_terminal_cmd', 'run_in_terminal', 'execute_command', 'execute_bash', 'shell_command', 'powershell'],
  delete_file: ['remove_file', 'rm'],
  move_file: ['rename_file', 'mv'],
  todo_write: ['todo', 'todos', 'update_todos', 'write_todos', 'update_plan', 'manage_todo_list'],
  fetch_url: ['web_fetch', 'webfetch', 'fetch', 'read_url'],
  web_search: ['websearch', 'google_search', 'search_web'],
};
const REAL = new Map(Object.entries(SAME_TOOL).flatMap(([real, others]) => others.map((other) => [other, real])));

/**
 * @param {string} name as the model wrote it
 * @param {string[]} known the tools it was offered; a name that leads to none of them stays as it is
 */
function realTool(name, known) {
  const said = String(name || '').trim();
  if (!said || known.includes(said)) return said || name;
  const bare = said.replace(/^(?:functions?|tools?|default_api)[.:]/i, '').replace(/:\d+$/, '');
  const plain = bare.replace(/([a-z\d])([A-Z])/g, '$1_$2').toLowerCase().replace(/[\s-]+/g, '_');
  return [bare, plain, REAL.get(plain), REAL.get(plain.replace(/_tool$/, ''))].find((x) => x && known.includes(x)) || said;
}

module.exports = { realTool };
