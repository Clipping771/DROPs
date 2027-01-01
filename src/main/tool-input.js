// @ts-check
// Small slips of a model in a tool call, put right before the call is judged: another program's name for a field
// ("file_path"), "done" for "completed", null for "not given". What is meant must be certain; anything else stays
// as it is and the check of the input tells the model what is wrong.

/** Names other coding programs give the same field. Used only where the right one is missing. */
const OTHER_NAMES = {
  path: ['file_path', 'filepath', 'filePath', 'file_name', 'filename', 'file', 'target_file', 'dir', 'directory'],
  content: ['contents', 'file_text', 'file_content', 'text'],
  old_string: ['old_str', 'oldString', 'old_text', 'oldText', 'old', 'search'],
  new_string: ['new_str', 'newString', 'new_text', 'newText', 'new', 'replace', 'replacement'],
  command: ['cmd', 'script', 'commandline'],
  pattern: ['query', 'regex', 'search', 'glob_pattern'],
  todos: ['items', 'tasks', 'list'],
  from: ['source', 'src', 'old_path', 'source_path'],
  to: ['destination', 'dest', 'new_path', 'destination_path'],
};
const SAME_WORD = { done: 'completed', complete: 'completed', finished: 'completed', doing: 'in_progress', active: 'in_progress', started: 'in_progress', working: 'in_progress', todo: 'pending', not_started: 'pending', open: 'pending' };

/** The mark a provider sets when a call ended in the middle of a text: running it would write half a file. */
const CUT_OFF = 'cut_off_in_the_middle';
const CUT_OFF_NOTE = 'the call ended in the middle of its text, so nothing was done. Send it again; when the text is long, write the first part with write_file and add the rest with edit_file';

/** { label, description } where a plain text was asked for, as other programs want their choices: its words. */
function asWords(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item) || !Object.keys(item).every((k) => /^(?:label|title|name|text|value|id|description)$/.test(k))) return item;
  const name = [item.label, item.title, item.name, item.text, item.value].find((x) => typeof x === 'string' && x.trim());
  if (!name) return item;
  return typeof item.description === 'string' && item.description.trim() ? `${name.trim()}: ${item.description.trim()}` : name.trim();
}

function repairValue(value, schema) {
  if (schema.type === 'integer' && typeof value === 'string' && /^\s*-?\d+(?:\.0+)?\s*$/.test(value)) return parseInt(value, 10);
  if (schema.type === 'boolean' && typeof value === 'string' && /^\s*(?:true|false)\s*$/i.test(value)) return value.trim().toLowerCase() === 'true';
  if (schema.type === 'string' && typeof value === 'number') return String(value);
  if (schema.type === 'string' && schema.enum && typeof value === 'string' && !schema.enum.includes(value)) {
    const word = value.trim().toLowerCase().replace(/[\s-]+/g, '_');
    return [word, SAME_WORD[word]].find((x) => schema.enum.includes(x)) ?? value;
  }
  if (schema.type === 'array') {
    let list = value;
    if (typeof list === 'string' && /^\s*[[{]/.test(list)) { try { list = JSON.parse(list); } catch { return value; } }
    if (list && typeof list === 'object' && !Array.isArray(list) && schema.items?.type === 'object') list = [list];
    if (Array.isArray(list) && schema.items) return list.map((item) => repairValue(schema.items.type === 'string' ? asWords(item) : item, schema.items));
    return list;
  }
  if (schema.type === 'object') repairInput(value, schema);
  return value;
}

/** Repairs the input in place, so that the transcript and everything behind it see the same call. */
function repairInput(input, schema) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !schema?.properties) return;
  const props = schema.properties, required = schema.required || [];
  for (const [name, others] of Object.entries(OTHER_NAMES)) {
    if (!props[name] || input[name] != null) continue;
    const given = others.filter((other) => !props[other] && input[other] != null);
    if (given.length !== 1) continue; // two candidates: nobody knows which one is meant
    input[name] = input[given[0]];
    delete input[given[0]];
  }
  // One edit sent to the tool for several, in the shape of edit_file.
  if (props.edits && !props.old_string && input.edits == null && typeof input.old_string === 'string' && typeof input.new_string === 'string') {
    input.edits = [{ old_string: input.old_string, new_string: input.new_string, ...(typeof input.replace_all === 'boolean' ? { replace_all: input.replace_all } : {}) }];
    delete input.old_string; delete input.new_string; delete input.replace_all;
  }
  // A new plan whose steps all come without a status: nothing of it is done yet.
  if (props.todos && Array.isArray(input.todos) && input.todos.length && input.todos.every((t) => t && typeof t === 'object' && typeof t.content === 'string' && t.status == null)) {
    for (const t of input.todos) t.status = 'pending';
  }
  for (const [name, prop] of Object.entries(props)) {
    if (input[name] === null && !required.includes(name)) delete input[name];
    if (input[name] === undefined || input[name] === null) continue;
    // The content of a JSON file sent as an object instead of its text.
    if (name === 'content' && prop.type === 'string' && typeof input[name] === 'object' && /\.json$/i.test(String(input.path || ''))) input[name] = `${JSON.stringify(input[name], null, 2)}\n`;
    else input[name] = repairValue(input[name], prop);
  }
}

module.exports = { repairInput, CUT_OFF, CUT_OFF_NOTE };
