// Output styles: built-in and custom (.drops/output-styles/*.md) response styles.
const fs = require('fs');
const path = require('path');

const BUILTIN_STYLES = [
  { name: 'default', description: 'Standard warm, direct engineering style', source: 'builtin', body: '' },
  {
    name: 'concise',
    description: 'Ultra-short answers: bullets, code, and exact results only',
    source: 'builtin',
    body: 'Be maximally concise. Use short bullets or a single sentence, put code/commands/paths in backticks, and skip narrative explanations unless asked.',
  },
  {
    name: 'explanatory',
    description: 'Briefly explain the why and key trade-offs as you work',
    source: 'builtin',
    body: 'Explain the reasoning and trade-offs behind non-obvious architectural or debugging choices in 1-3 clear sentences so the user learns how the system works.',
  },
  {
    name: 'banglish',
    description: 'Natural Romanised Bangla (Banglish) with code in backticks',
    source: 'builtin',
    body: 'Write explanations and summaries in simple, natural Romanised Bangla (Banglish), keeping code identifiers, commands, file paths, and error messages in backticks.',
  },
];

function parseStyleFile(fileName, text) {
  let body = String(text || '').replace(/^\uFEFF/, '');
  let name = '';
  let description = '';
  const fm = body.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (fm) {
    name = ((fm[1].match(/^name:\s*(.+)$/m) || [])[1] || '').trim();
    description = ((fm[1].match(/^description:\s*(.+)$/m) || [])[1] || '').trim();
    body = body.slice(fm[0].length);
  }
  body = body.trim();
  if (!body) return null;
  const slug = (name || path.basename(fileName, path.extname(fileName))).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  if (!slug) return null;
  if (!description) description = body.split('\n')[0].replace(/^#+\s*/, '').slice(0, 80);
  return { name: slug, description: description.slice(0, 160), body: body.slice(0, 8000) };
}

function readStyleDir(dir, source) {
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.md')); } catch { return []; }
  return files.slice(0, 50).map((f) => {
    try {
      const parsed = parseStyleFile(f, fs.readFileSync(path.join(dir, f), 'utf8'));
      return parsed && { ...parsed, source };
    } catch { return null; }
  }).filter(Boolean);
}

function listOutputStyles(projectDir = '', userDir = '') {
  const project = projectDir ? require('./brand').PROJECT_DIRS.flatMap((d) => readStyleDir(path.join(projectDir, d, 'output-styles'), 'project')) : [];
  const user = userDir ? readStyleDir(path.join(userDir, 'output-styles'), 'user') : [];
  const seen = new Set();
  return [...project, ...user, ...BUILTIN_STYLES].filter((s) => (seen.has(s.name) ? false : seen.add(s.name)));
}

function resolveOutputStylePrompt(styleName, projectDir = '', userDir = '') {
  const wanted = String(styleName || '').trim().toLowerCase();
  if (!wanted || wanted === 'default') return '';
  const match = listOutputStyles(projectDir, userDir).find((s) => s.name === wanted);
  if (!match || !match.body) return '';
  return `# Output style (${match.name})\n${match.body}`;
}

module.exports = { BUILTIN_STYLES, listOutputStyles, resolveOutputStylePrompt };
