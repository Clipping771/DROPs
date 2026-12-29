// @ts-check
// DROPs inside your own Node program: the same agent as the app and the command line, without a window.
//
//   const { query, run, tool } = require('<DROPs>/src/sdk.js');
//   for await (const e of query({ prompt: 'Why does the login fail?', project: 'C:/app' })) {
//     if (e.type === 'text-delta') process.stdout.write(e.text);
//     if (e.type === 'result') console.log(e.ok, e.answer);
//   }
//
// Without `approve` nothing that needs a permission is done. docs/SDK.md has every option.
const fs = require('node:fs');
const path = require('node:path');

const MODES = ['ask', 'auto-edit', 'plan', 'review', 'spec', 'sandbox', 'auto-review', 'yolo'];
const OPTIONS = ['prompt', 'project', 'model', 'effort', 'mode', 'tools', 'approve', 'allowDangerous', 'session', 'signal',
  'timeoutMs', 'maxSteps', 'maxCost', 'maxTokens', 'fallback', 'language', 'requireVerification', 'mcpConfig'];

/**
 * A tool of your program. `run` gets the checked input and returns text or anything JSON can hold.
 * @param {{ name: string, description: string, input?: Record<string, any>, run: (input: any, info: { signal?: AbortSignal }) => any, readOnly?: boolean, destructive?: boolean }} t
 */
function tool(t) {
  if (!t || !/^[a-zA-Z][\w-]{0,47}$/.test(String(t.name))) throw new TypeError('A tool needs a name of letters, digits, _ or - (at most 48, a letter first).');
  if (!t.description || typeof t.description !== 'string') throw new TypeError(`Tool "${t.name}" needs a description: the model chooses by it.`);
  if (typeof t.run !== 'function') throw new TypeError(`Tool "${t.name}" needs a run function.`);
  const input = t.input || { type: 'object', properties: {} };
  if (input.type !== 'object') throw new TypeError(`The input of tool "${t.name}" must be a JSON schema with type "object".`);
  return { name: t.name, description: t.description, input, run: t.run, readOnly: !!t.readOnly && !t.destructive, destructive: !!t.destructive };
}

/** The options of the command line for the options of the SDK; a wrong one is said at once, before anything runs. */
function optionsOf(options) {
  if (!options || typeof options !== 'object') throw new TypeError('query needs an object with a prompt.');
  const wrong = Object.keys(options).find((k) => !OPTIONS.includes(k));
  if (wrong) throw new TypeError(`Unknown option "${wrong}". Possible: ${OPTIONS.join(', ')}.`);
  if (typeof options.prompt !== 'string' || !options.prompt.trim()) throw new TypeError('prompt must be a text.');
  const project = path.resolve(options.project || process.cwd());
  if (!fs.statSync(project, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`No such project folder: ${project}`);
  if (options.mode !== undefined && !MODES.includes(options.mode)) throw new TypeError(`Unknown mode "${options.mode}". Possible: ${MODES.join(', ')}.`);
  if (options.approve !== undefined && typeof options.approve !== 'function') throw new TypeError('approve must be a function.');
  const tools = (options.tools || []).map(tool);
  if (new Set(tools.map((t) => t.name)).size !== tools.length) throw new TypeError('Two tools have the same name.');
  const o = require('./cli').parseArgs([]);
  Object.assign(o, { task: options.prompt, project, projectExplicit: true, tools, allowDangerous: options.allowDangerous === true });
  for (const k of ['model', 'effort', 'mode']) if (options[k] !== undefined) { o[k] = options[k]; o[`${k}Explicit`] = true; }
  for (const k of ['timeoutMs', 'maxSteps', 'maxCost', 'maxTokens', 'requireVerification', 'mcpConfig']) if (options[k] !== undefined) o[k] = options[k];
  if (options.fallback !== undefined) o.fallback = [].concat(options.fallback).join(',');
  if (options.language !== undefined) o.lang = options.language;
  if (options.session !== undefined) {
    o.save = path.resolve(options.session);
    if (fs.existsSync(o.save)) o.resume = o.save;
  }
  return o;
}

// One after the other: at its end a run closes the sandboxes and helper programs of the whole process.
let line = Promise.resolve();

/** Runs a task and gives what happens, step by step; the last event has the type "result". Leaving the loop stops the task. */
async function* query(options) {
  const o = optionsOf(options), before = line, stop = new AbortController();
  /** @type {() => void} */ let free = () => {};
  line = new Promise((r) => { free = () => r(undefined); });
  const signal = options.signal ? AbortSignal.any([options.signal, stop.signal]) : stop.signal;
  /** @type {any[]} */ const events = [];
  let wake = () => {}, over = false, failed = null, job = Promise.resolve();
  try {
    await before;
    job = require('./cli').runHeadless(o, {
      signal,
      onEvent: (e) => { events.push(e); wake(); },
      approve: options.approve ? async (p) => (await options.approve({ kind: p.kind, tool: p.name, input: p.input, summary: p.summary, dangerous: !!p.dangerous, reason: p.reason || '' })) === true : null,
    }).then((r) => { events.push({ type: 'result', ...r, ts: Date.now() }); }, (e) => { failed = e; }).then(() => { over = true; wake(); });
    while (!over || events.length) {
      if (events.length) yield events.shift();
      else await new Promise((r) => { wake = () => r(undefined); if (over || events.length) wake(); });
    }
    if (failed) throw failed;
  } finally {
    stop.abort();
    await job;
    free();
  }
}

/** The same without the steps: waits for the end and gives the result. */
async function run(options) {
  let result = null;
  for await (const e of query(options)) if (e.type === 'result') result = e;
  return result;
}

/** Connects the tools of the program like an MCP server, but inside this process. */
async function connectTools(mcp, tools) {
  const { Server } = require('@modelcontextprotocol/sdk/server/index.js');
  const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');
  const { ListToolsRequestSchema, CallToolRequestSchema } = require('@modelcontextprotocol/sdk/types.js');
  const server = new Server({ name: 'program', version: '1.0.0' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.input, annotations: { readOnlyHint: t.readOnly, destructiveHint: t.destructive } })) }));
  const checks = new Map();
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, extra) => {
    const t = tools.find((x) => x.name === params.name);
    const say = (text, isError = false) => ({ content: [{ type: 'text', text }], isError });
    if (!t) return say(`No tool "${params.name}".`, true);
    try {
      if (!checks.has(t)) { const { AjvJsonSchemaValidator } = require('@modelcontextprotocol/sdk/validation/ajv'); checks.set(t, new AjvJsonSchemaValidator().getValidator(t.input)); }
      const ok = checks.get(t)(params.arguments || {});
      if (!ok.valid) return say(`Wrong input: ${ok.errorMessage}`, true);
      const out = await t.run(ok.data, { signal: extra.signal });
      return say(typeof out === 'string' ? out : JSON.stringify(out ?? null, null, 2));
    } catch (e) { return say(String(e?.message || e), true); }
  });
  const [here, there] = InMemoryTransport.createLinkedPair();
  await server.connect(there);
  const entry = await mcp.connect('program', { trust: true, readOnlyTools: tools.filter((t) => t.readOnly).map((t) => t.name) }, false, here);
  if (entry.status !== 'connected') throw new Error(`The tools could not be connected: ${entry.error}`);
}

module.exports = { query, run, tool, connectTools };
