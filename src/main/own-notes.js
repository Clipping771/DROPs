// "Clean up this project: remove files nobody needs." A program can show that no code uses a text or a document. That nobody
// needs it, it cannot: a free model deleted the owner's own notes (28 December 2026). Such a file goes when the user names it.
const path = require('node:path');

const DOCUMENT = /\.(?:txt|md|markdown|rtf|docx?|odt|pdf|xlsx?|ods|csv|pptx?|odp|eml)$/i;
const MADE_BY_TOOLS = /(?:^|\/)(?:tmp|temp|cache|\.cache|dist|build|out|coverage|node_modules|logs?)\/|(?:^|\/)(?:robots|cmakelists|requirements[\w.-]*)\.txt$/i;
const EVERYTHING = /\b(?:delete|remove|clear|wipe)\s+(?:everything|all)\b|\b(?:shob|sob)(?:\s?kichu)?\s+(?:much|delete|remove)/i;

/** True when the user's words speak of this file: its name, a word of its name or folder, or its kind (".txt", "md files"). */
function named(words, rel) {
  const text = String(words || '').toLowerCase(), file = rel.toLowerCase();
  if (EVERYTHING.test(text) || text.includes(path.posix.basename(file))) return true;
  const kind = path.posix.extname(file).slice(1);
  if (new RegExp(`(?:\\.|\\b)${kind}\\b`).test(text.replace(/[\w-]+\.\w+/g, ' '))) return true;
  return file.slice(0, -kind.length - 1).split(/[^\p{L}\p{N}]+/u).some((word) => word.length > 3 && text.includes(word));
}

/** Why a file stays, or '' when it may go. `size` 0: there is nothing in it to lose. */
function keepReason(words, name, size) {
  const rel = String(name || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!size || !DOCUMENT.test(rel) || MADE_BY_TOOLS.test(rel) || named(words, rel)) return '';
  return `${rel} was not deleted. It is a text or a document, and only the user knows whether someone still needs it; they did not name it. `
    + 'Leave it, go on with the rest, and say in your final answer that you kept it and that it goes when they say so.';
}

module.exports = { keepReason };
