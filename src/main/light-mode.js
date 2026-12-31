// Light mode (setting `lightMode`, off by default): a plain code task goes to the model with a short instruction, the
// file and command tools, and no plan, map, reminders or checks that send it back. Safety guard, approvals, undo,
// project rules, memory and the user's language stay. Whatever needs more than files and commands gets the full mode.
const fs = require('fs');
const path = require('path');
const { isPlanMode, isReviewMode, requiresSandbox } = require('./agent-modes');
const { specPlanNote } = require('./agent-evidence');

const TOOLS = new Set(['read_file', 'write_file', 'edit_file', 'list_dir', 'shell', 'search_tools']);
// Pages, programs, media and services: they need tools or checks that light mode does not have.
const NEEDS_MORE = /https?:\/\/|\b(?:browser|web ?sites?|web ?pages?|pages?|sites?|dashboard|ui|css|html|animations?|games?|3d|blender|unity|unreal|godot|screenshots?|images?|pictures?|photos?|videos?|logo|pdf|docx?|pptx?|excel|slides?|internet|web search|deploy|github|pull requests?|schedule|remind)\b|ওয়েবসাইট|ওয়েবসাইট|পেজ|ছবি|গেম/i;
const WEB_PACKAGES = ['next', 'react', 'vue', 'svelte', 'vite', 'astro', '@angular/core', 'nuxt'];

function isWebProject(root) {
  if (fs.existsSync(path.join(root, 'index.html'))) return true;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')), deps = { ...pkg.dependencies, ...pkg.devDependencies };
    return WEB_PACKAGES.some((d) => d in deps);
  } catch { return false; }
}

/** Whether this turn runs in light mode. A turn that only goes on ("continue", a command that ended) follows the one before it. */
function lightTurn(session, t) {
  const { s, text } = t, { data } = session, mode = t.opts.mode, root = data.projectDir;
  if (s.lightMode !== true || !root || s.hostedReview || s.specFirst || data.bitGuardrails || data.isSubagent || t.noChange) return false;
  if (isPlanMode(mode) || isReviewMode(mode) || requiresSandbox(mode) || session.isSpecLocked() || data.lastUserGoal?.planOnly) return false;
  if (t.lookWork || t.hasImages || data.plan || isWebProject(root)) return false;
  if (t.continuation) return data.lightWork === true;
  const said = String(text || '').toLowerCase();
  if (NEEDS_MORE.test(said) || specPlanNote(root, text)) return false;
  return ![...(session.deps.mcp?.servers?.keys?.() || [])].some((name) => said.includes(String(name).toLowerCase()));
}

/** The whole instruction of a light turn. */
const instruction = ({ place, language, own, project }) => [
  `You are DROPs, a software engineer working in a project folder. ${place} Use the tools to do what the user asks. When you are finished, answer the user in plain text.`,
  'Other tools (browser, web search, connected programs) are found and loaded with `search_tools`. No destructive or irreversible actions unless asked. Never claim that a check passed unless you ran it.',
  language, own, project,
].filter(Boolean).join('\n\n');

module.exports = { TOOLS, lightTurn, instruction };
