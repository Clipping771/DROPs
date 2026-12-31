// @ts-check
// The `drops_settings` tool: the agent shows and changes the settings of DROPs when the user asks for it in the chat.
// Keys, permissions, the sandbox, hooks, servers and money limits are not here: those stay with the user in Settings.
'use strict';
const { isPlanMode, isReviewMode } = require('./agent-modes');

const one = (...values) => ({ values });
const LANGUAGES = ['en', 'bn', 'hi', 'ur', 'ar', 'es', 'fr', 'de', 'pt', 'zh', 'ja', 'id']; // as in Settings
const onOff = { values: [true, false] };
/** Checks and safety copies: turning one off is a decision of the user, so Full Auto cannot do it. */
const guard = { ...onOff, keep: true };

/** @type {Record<string, {about: string, values?: any[], min?: number, max?: number, text?: boolean, keep?: any}>} */
const SETTINGS = {
  theme: { about: 'Colours of the window', ...one('system', 'light', 'dark') },
  uiLanguage: { about: 'Language of the window', ...one(...LANGUAGES) },
  responseLanguage: { about: 'Language DROPs explains in', ...one('auto', ...LANGUAGES) },
  chatSize: { about: 'Text size of the chat', ...one('small', 'default', 'large') },
  chatWidth: { about: 'Width of the chat', ...one('default', 'wide') },
  chatActivity: { about: 'Tool results: in the details only, or in the chat too', ...one('inspector', 'inline') },
  density: { about: 'Space between rows', ...one('default', 'compact') },
  accent: { about: 'Accent colour', ...one('mono', 'ocean', 'emerald', 'violet', 'amber') },
  sendKey: { about: 'Key that sends a message', ...one('enter', 'ctrl-enter') },
  effort: { about: 'Default thinking effort of new chats', ...one(...require('./providers').EFFORTS) },
  notifyApproval: { about: 'Windows message when DROPs needs an answer', ...onOff },
  keepAwake: { about: 'The computer stays awake while DROPs works', ...onOff },
  runInBackground: { about: 'DROPs goes on after its window is closed', ...onOff },
  restoreLastProject: { about: 'Open the last project at the start', ...onOff },
  updateCheck: { about: 'Look for a new version', ...onOff },
  explainMode: { about: 'Explain the work step by step', ...onOff },
  milestoneCommit: { about: 'A git commit after each finished step', ...onOff },
  skillSearch: { about: 'Look for skills online', ...onOff },
  ownSkills: { about: 'Keep what worked as a skill', ...onOff },
  lessons: { about: 'Learn from mistakes', ...onOff },
  maxSteps: { about: 'Most steps for one request', min: 10, max: 2000 },
  compactAt: { about: 'Tokens after which the chat is summarised', min: 20_000, max: 2_000_000 },
  toolTimeoutSeconds: { about: 'Time limit of one tool call, 0 = automatic', min: 0, max: 600 },
  autoVerify: { about: 'Run the project checks after a change', ...guard },
  lightMode: { about: 'Plain code tasks with a short instruction and no reminders', ...onOff },
  qaAgent: { about: 'A second look at finished work', ...guard },
  evidenceCheck: { about: 'Compare the result with every point of the request', ...guard },
  shellCheckpoints: { about: 'A safety copy before commands, so that they can be undone', ...guard },
  defaultModel: { about: 'Model of new chats', text: true, keep: true },
  ollamaDefaultModel: { about: 'First local model when Auto needs one', text: true, keep: true },
  oaiDefaultModel: { about: 'First model of the other providers when Auto needs one', text: true, keep: true },
};
const ELSEWHERE = 'Keys, permissions, sandbox, hooks, MCP servers, cost limits and custom instructions can be changed by the user only: Settings in the DROPs window.';

const show = (v) => (v === true ? 'on' : v === false ? 'off' : v === '' || v === undefined || v === null ? 'not set' : String(v));
const choices = (s) => (s.values === onOff.values ? 'on, off' : s.values ? s.values.map(show).join(', ') : s.text ? 'a model id' : `${s.min} to ${s.max}`);

/** What a model writes for a value, as the value itself; undefined when it does not fit. */
function valueOf(def, raw) {
  const text = String(raw ?? '').trim();
  if (def.values === onOff.values) return /^(on|true|yes|1)$/i.test(text) ? true : /^(off|false|no|0)$/i.test(text) ? false : undefined;
  if (def.values) return def.values.find((v) => String(v).toLowerCase() === text.toLowerCase());
  if (def.text) return /^[\w.:/@+-]{1,200}$/.test(text) ? text : undefined;
  const n = text === '' ? NaN : Number(text);
  return Number.isInteger(n) && n >= (def.min ?? 0) && n <= (def.max ?? Infinity) ? n : undefined;
}

async function run(session, u, fail) {
  const api = session.deps.ownSettings, input = u.input || {};
  if (!api) return fail('The settings can be reached in the DROPs app only.');
  const now = api.get();
  if (!input.name) {
    return `Settings of DROPs:\n${Object.entries(SETTINGS).map(([k, s]) => `- ${k} = ${show(now[k])} · ${s.about} (${choices(s)})`).join('\n')}\n${ELSEWHERE}`;
  }
  const name = Object.keys(SETTINGS).find((k) => k.toLowerCase() === String(input.name).trim().toLowerCase());
  if (!name) return fail(`"${String(input.name).slice(0, 60)}" cannot be changed from the chat. ${ELSEWHERE} Call this tool without a name to see what can.`);
  const def = SETTINGS[name], old = now[name];
  if (input.value === undefined) return `${name} = ${show(old)} · ${def.about} (${choices(def)})`;
  if (isPlanMode(session.data.mode) || isReviewMode(session.data.mode) || session.isSpecLocked()) return fail('This read-only mode cannot change settings.');
  const value = valueOf(def, input.value);
  if (value === undefined) return fail(`${name} can be: ${choices(def)}.`);
  if (value === old) return `${name} is already ${show(old)}.`;
  // Full Auto asks nothing. A page or a file must not be able to switch off the checks or choose a paid model there.
  if (session.data.mode === 'yolo') {
    if (def.keep && value !== true) return fail(`In Full Auto DROPs does not change ${name} by itself. The user can: ${def.text ? 'Settings, or the model button at the message box' : 'in another mode, where DROPs asks first'}.`);
  } else {
    const r = await session.askPermission(u, { kind: 'settings', summary: `${def.about} (${name}): ${show(old)} → ${show(value)}` }, false, 'A setting of DROPs, for all chats');
    if (r.decision === 'deny') return fail(`The user left it as it was.${r.feedback ? ` Their words: ${r.feedback}` : ''}`);
  }
  const saved = await api.set({ [name]: value, ...(name === 'responseLanguage' ? { languageMigrated: true } : {}) }); // else an old "en" counts as never chosen
  session.emit('settings-changed', { settings: Object.fromEntries(Object.keys(SETTINGS).map((k) => [k, saved[k]])) });
  return `${name}: ${show(old)} → ${show(saved[name])}. It counts for all chats${['effort', 'defaultModel'].includes(name) ? ' that are opened from now on' : ''}. To take it back: ${name} = ${show(old)}.`;
}

module.exports = { SETTINGS, run, valueOf };
