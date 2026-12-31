// Tool calls that a model wrote into its answer as text, and JSON that is almost right.
const { CUT_OFF } = require('./tool-input');
const { realTool } = require('./tool-names');

function escapeControlCharsInJsonStrings(str) {
  let out = '';
  let inStr = false;
  let esc = false;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (esc) { out += ch; esc = false; continue; }
    if (ch === '\\' && inStr) { out += ch; esc = true; continue; }
    if (ch === '"') { inStr = !inStr; out += ch; continue; }
    if (inStr && ch === '\n') { out += '\\n'; continue; }
    if (inStr && ch === '\r') { out += '\\r'; continue; }
    if (inStr && ch === '\t') { out += '\\t'; continue; }
    out += ch;
  }
  return out;
}

function parseToolJson(raw) {
  if (!raw || typeof raw !== 'string' || !raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    const cleaned = raw.trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '')
      .replace(/,\s*([}\]])/g, '$1');
    try { return JSON.parse(cleaned); } catch { /* continue repair */ }
    const escaped = escapeControlCharsInJsonStrings(cleaned).replace(/,\s*([}\]])/g, '$1');
    try { return JSON.parse(escaped); } catch { /* continue truncated brace repair */ }
    let repaired = escaped;
    let inStr = false, esc = false;
    const stack = [];
    for (let i = 0; i < repaired.length; i++) {
      const ch = repaired[i];
      if (esc) { esc = false; continue; }
      if (ch === '\\' && inStr) { esc = true; continue; }
      if (ch === '"') { inStr = !inStr; continue; }
      if (inStr) continue;
      if (ch === '{') stack.push('}');
      else if (ch === '[') stack.push(']');
      else if ((ch === '}' || ch === ']') && stack.length && stack[stack.length - 1] === ch) stack.pop();
    }
    const cut = inStr; // the text itself was cut: closing it would run half a command or write half a file
    if (inStr) repaired += '"';
    repaired = repaired.replace(/,\s*$/, '');
    while (stack.length) repaired += stack.pop();
    const input = JSON.parse(repaired);
    if (cut && input && typeof input === 'object' && !Array.isArray(input)) input[CUT_OFF] = true;
    return input;
  }
}

const TAGGED = /<tool_call>\s*([\s\S]*?)\s*(?:<\/tool_call>|(?=<tool_call>)|$)/gi;
// <function=read_file><parameter=path>a.js</parameter></function>, and the same with <invoke name="…">
const NAMED = /<(?:function=|invoke name=["'])([\w.-]+)["']?>([\s\S]*?)<\/(?:function|invoke)>/gi;
const PARAMETER = /<parameter(?:=| name=["'])([\w.-]+)["']?>([\s\S]*?)<\/parameter>/gi;
const SAYS_CALL = /<tool_call>|<function=|<invoke name=|\[TOOL_CALLS\]/i;

/** The calls one JSON text holds: { name, arguments }, { function: { name, arguments } }, or a list of them. */
function jsonCalls(raw) {
  let parsed;
  try { parsed = parseToolJson(raw); } catch { return []; }
  const calls = (Array.isArray(parsed) ? parsed : [parsed]).map((one) => {
    const words = [one?.name, one?.function?.name, one?.tool_name, one?.tool, one?.function, one?.action];
    const name = words.find((x) => x && typeof x === 'string'), cut = one?.[CUT_OFF];
    let args = one?.arguments ?? one?.input ?? one?.parameters ?? one?.function?.arguments ?? one?.args ?? one?.tool_input ?? one?.action_input ?? {};
    if (typeof args === 'string') { try { args = parseToolJson(args); } catch { return null; } }
    if (!name || typeof name !== 'string') return null;
    return { name: name.trim(), input: { ...(args && typeof args === 'object' ? args : {}), ...(cut ? { [CUT_OFF]: true } : {}) } };
  });
  return calls.every(Boolean) ? calls : [];
}

function namedCalls(raw) {
  const calls = [];
  for (const [, name, body] of raw.matchAll(NAMED)) {
    const input = {};
    // One line break belongs to the tag on each side; indentation belongs to the text.
    for (const [, key, value] of body.matchAll(PARAMETER)) input[key] = value.replace(/^\r?\n/, '').replace(/\r?\n$/, '');
    calls.push({ name, input });
  }
  return calls;
}

const NAMES_TOOL = /"(?:name|tool|tool_name|function|action)"\s*:/;
/** GLM: the name, then <arg_key>path</arg_key><arg_value>a.js</arg_value> for every field. */
function keyedCall(raw) {
  const name = raw.match(/^\s*([\w.-]+)\s*(?=<arg_key>)/)?.[1];
  if (!name) return [];
  const input = {};
  for (const [, key, value] of raw.matchAll(/<arg_key>\s*([\w.-]+)\s*<\/arg_key>\s*<arg_value>([\s\S]*?)<\/arg_value>/g)) input[key] = value.replace(/^\r?\n/, '').replace(/\r?\n$/, '');
  return [{ name, input }];
}

/**
 * Calls written as in Python: read_file(path="a.js"), read_file({"path": "a.js"}), a list of them, or a dict with
 * single quotes. Only plain values are read and nothing is computed; anything else gives no call at all.
 */
function pythonCalls(raw) {
  const s = String(raw).trim();
  let i = 0;
  const stop = () => { throw new Error('no plain call'); };
  const space = () => { while (/\s/.test(s[i] || '')) i++; };
  const take = (ch) => { space(); if (s[i] !== ch) stop(); i++; };
  const word = () => { space(); const m = /^[A-Za-z_][\w.-]*/.exec(s.slice(i, i + 120)); if (!m) return stop(); i += m[0].length; return m[0]; };
  const inside = (end, one) => { for (;;) { space(); if (s[i] === end) { i++; return; } one(); space(); if (s[i] === ',') i++; else if (s[i] !== end) stop(); } };
  const string = () => {
    const quote = s.startsWith('"""', i) || s.startsWith("'".repeat(3), i) ? s.slice(i, i + 3) : s[i];
    let out = '';
    for (i += quote.length; i < s.length; i++) {
      if (s.startsWith(quote, i)) { i += quote.length; return out; }
      if (s[i] !== '\\') { out += s[i]; continue; }
      const next = s[++i], code = next === 'u' ? /^[\da-f]{4}/i.exec(s.slice(i + 1, i + 5)) : next === 'x' ? /^[\da-f]{2}/i.exec(s.slice(i + 1, i + 3)) : null;
      if (code) { out += String.fromCharCode(Number.parseInt(code[0], 16)); i += code[0].length; }
      else out += { n: '\n', t: '\t', r: '\r', '\\': '\\', "'": "'", '"': '"', '/': '/', '\n': '' }[next] ?? `\\${next}`;
    }
    return stop();
  };
  const value = () => {
    space();
    if (s[i] === '"' || s[i] === "'") return string();
    if (s[i] === '[') { const list = []; i++; inside(']', () => list.push(value())); return list; }
    if (s[i] === '{') { const map = {}; i++; inside('}', () => { space(); const key = string(); take(':'); map[key] = value(); }); return map; }
    const number = /^-?\d+(?:\.\d+)?/.exec(s.slice(i, i + 40));
    if (number) { i += number[0].length; return Number(number[0]); }
    const plain = { True: true, true: true, False: false, false: false, None: null, null: null }, name = word();
    return name in plain ? plain[name] : stop();
  };
  const call = () => {
    const name = word(), input = {};
    take('(');
    inside(')', () => {
      space();
      if (s[i] === '{') Object.assign(input, value());
      else { const key = word(); take('='); input[key] = value(); }
    });
    return { name, input };
  };
  try {
    const calls = [];
    if (s[0] === '{' || /^\[\s*\{/.test(s)) { const found = value(); space(); return i < s.length ? [] : jsonCalls(JSON.stringify(found)); }
    if (s[0] === '[') { i++; inside(']', () => calls.push(call())); } else while (i < s.length) { calls.push(call()); space(); if (s[i] === ';') i++; space(); }
    space();
    return i < s.length ? [] : calls;
  } catch { return []; }
}

/** What stands inside the marks of a call, whichever way it is written. */
function callsIn(body) {
  if (/<function=|<invoke name=/i.test(body)) return namedCalls(body);
  if (/<arg_key>/.test(body)) return keyedCall(body);
  const plain = body.trim().replace(/^```\w*\s*\n?([\s\S]*?)\n?\s*```$/, '$1').trim();
  const json = /^[[{]/.test(plain) ? jsonCalls(plain) : [];
  return json.length ? json : pythonCalls(plain);
}

const BAR = '[|\uff5c]', GAP = '[_\u2581 ]';
const DEEPSEEK = new RegExp(`<${BAR}tool${GAP}call${GAP}begin${BAR}>(?:function<${BAR}tool${GAP}sep${BAR}>)?\\s*([\\w.-]+)(?::\\d+)?\\s*(?:<${BAR}tool${GAP}(?:sep|call${GAP}argument${GAP}begin)${BAR}>)?\\s*([\\s\\S]*?)\\s*<${BAR}tool${GAP}call${GAP}end${BAR}>`, 'g');
const HARMONY = /(?:<\|start\|>assistant)?<\|channel\|>\s*\w+\s+to=([\w.-]+)[^{]*?<\|message\|>\s*(\{[\s\S]*?\})\s*(?:<\|call\|>|<\|end\|>|$)/g;
const AN_EXAMPLE = /\b(?:for example|for instance|e\.g|example|like this|looks? like|format|syntax|jemon|udahoron)\b|উদাহরণ|যেমন/i;

/**
 * The ways of other model families. A call must end the answer and name an offered tool: everything before it is what
 * the model said, and a call in the middle of a text is something to read.
 */
function otherFormats(src, real, offered) {
  const nothing = { calls: [], cleanedText: src };
  const take = (found, start) => {
    const calls = real(found);
    return offered(calls) ? { calls, cleanedText: src.slice(0, start).trim() } : null;
  };
  const fenced = (at) => (src.slice(0, at).match(/```/g) || []).length % 2 === 1;
  for (const format of [DEEPSEEK, HARMONY]) {
    const all = [...src.matchAll(format)];
    if (!all.length || fenced(all[0].index)) continue;
    const calls = all.flatMap(([, name, args]) => { try { return [{ name, input: parseToolJson(args.replace(/^```(?:json)?\s*|\s*```$/g, '')) }]; } catch { return []; } });
    const start = format === DEEPSEEK ? src.search(new RegExp(`<${BAR}tool${GAP}calls?${GAP}(?:section${GAP})?begin${BAR}>`)) : all[0].index;
    return (calls.length === all.length && take(calls, start)) || nothing;
  }
  const marked = /(?:<\|python_tag\|>|<\|?tool_call\|?>|\bfunctools(?=\s*\[))\s*([\s\S]*?)\s*(?:<\|?\/?tool_call\|?>|<\|eom_id\|>|<\|eot_id\|>)?\s*$/.exec(src);
  if (marked && !fenced(marked.index)) return take(callsIn(marked[1]), marked.index) || nothing;
  const react = /(?:^|\n)\s*Action\s*:\s*`?([\w.-]+)`?\s*\n\s*Action Input\s*:\s*([\s\S]+?)\s*(?:\n\s*Observation\s*:?\s*)?$/i.exec(src);
  if (react && !fenced(react.index)) { const args = callsIn(`{"name":"x","arguments":${react[2].replace(/^```(?:json)?\s*|\s*```$/g, '')}}`); return (args.length === 1 && !args[0].input[CUT_OFF] && take([{ name: react[1], input: args[0].input }], react.index)) || nothing; }
  // <read_file><path>a.js</path></read_file>
  const tagged = /<([a-z_]+)>\s*((?:<([a-z_]+)>[\s\S]*?<\/\3>\s*)+)<\/\1>\s*$/.exec(src);
  if (tagged && !fenced(tagged.index)) {
    const input = {};
    for (const [, key, text] of tagged[2].matchAll(/<([a-z_]+)>([\s\S]*?)<\/\1>/g)) input[key] = text.replace(/^\r?\n/, '').replace(/\r?\n$/, '');
    const got = take([{ name: tagged[1], input }], tagged.index);
    if (got) return got;
  }
  // Without any mark: a last paragraph, or a last code block that says json or tool_code, which is a call and nothing else.
  const block = /(?:^|\n)[ \t]*```(?:json|tool_call|tool_code|tool)[ \t]*\n((?:(?!```)[\s\S])*?)\n?[ \t]*```\s*$/i.exec(src);
  const last = block || /(?:^|\n[ \t]*\n)([ \t]*(?:[[{]|[A-Za-z_][\w.]*\()(?:(?!\n[ \t]*\n[A-Za-z])[\s\S])*)$/.exec(src);
  if (!last || fenced(last.index) || AN_EXAMPLE.test(src.slice(0, last.index).split(/\n\s*\n/).at(-1))) return nothing;
  const found = callsIn(last[1]);
  return (!found.some((c) => c.input[CUT_OFF]) && take(found, last.index)) || nothing;
}

/**
 * Tool calls that a small model wrote into its answer instead of sending them: <tool_call> with JSON or with
 * <function=…>, <invoke name=…>, [TOOL_CALLS], the ways of other families, or an answer that is nothing but the JSON of a call.
 * @param {string} text
 * @param {string[]} [known] the tools that were offered; outside <tool_call> only these are taken for calls
 */
function extractTextToolCalls(text, known = []) {
  const src = String(text || '');
  const calls = [];
  const real = (list) => list.map((c) => ({ ...c, name: realTool(c.name, known) }));
  const offered = (list) => list.length > 0 && list.every((c) => known.includes(c.name));
  // An answer that is only JSON, also inside one fence.
  const whole = src.trim().replace(/^```(?:json|tool_call|tool_code)?\s*\n([\s\S]*?)\n\s*```$/i, '$1').trim();
  if (/^[[{]/.test(whole) && NAMES_TOOL.test(whole)) {
    const found = real(jsonCalls(whole));
    if (offered(found) && !found.some((c) => c.input[CUT_OFF])) return { calls: found, cleanedText: '' };
  }
  if (!SAYS_CALL.test(src)) return otherFormats(src, real, offered);
  const rest = src.replace(TAGGED, (full, body) => {
    const found = real(callsIn(body));
    if (!found.length) return full;
    calls.push(...found);
    return '';
  });
  // Without <tool_call> around it, only what ends the answer is a call: a quoted page or an example in a code block
  // ("write <function=…> like this") is something to read.
  const tail = rest.match(/(?:\s*(?:<\/?(?:function_calls|(?:minimax:)?tool_calls?)>|<(?:function=|invoke name=["'])[\w.-]+["']?>(?:(?!<(?:function=|invoke name=))[\s\S])*?<\/(?:function|invoke)>))+\s*$/i)?.[0]
    || rest.match(/\[TOOL_CALLS\]\s*(?:\[[\s\S]*\]|\{[\s\S]*\})\s*$/)?.[0] || '';
  const before = rest.slice(0, rest.length - tail.length);
  const inCodeBlock = (before.match(/```/g) || []).length % 2 === 1;
  const found = !tail || inCodeBlock ? [] : real(callsIn(tail.replace(/^\s*\[TOOL_CALLS\]\s*/i, '')));
  const cleaned = offered(found) ? before : rest;
  if (offered(found)) calls.push(...found);
  return { calls, cleanedText: calls.length ? cleaned.replace(/<\/?(?:function_calls|(?:minimax:)?tool_calls?)>/gi, '').trim() : src };
}

module.exports = { parseToolJson, extractTextToolCalls };
