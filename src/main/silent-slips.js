'use strict';
// Code that is valid, throws nothing and gives nonsense. A small model then searches the fault everywhere else.
// Only patterns that can never be meant belong here.

/** @returns {string[]} what is wrong, one sentence each */
function silentSlips(content) {
  const code = String(content || ''), found = [];
  // Buffer.from(chunks) of a list of buffers: each buffer becomes the number NaN, so one zero byte.
  for (const [, list] of code.matchAll(/\bBuffer\.from\(\s*([A-Za-z_$][\w$]*)\s*\)/g)) {
    const push = `${list.replace(/\$/g, '\\$&')}\\.push\\(\\s*`;
    const collects = new RegExp(`\\.on\\(\\s*['"]data['"]\\s*,\\s*(?:function\\s*)?\\(?\\s*([\\w$]+)\\s*\\)?\\s*(?:=>)?\\s*\\{?\\s*${push}\\1\\s*\\)`).test(code)
      || new RegExp(`\\bfor\\s+await\\s*\\(\\s*(?:const|let|var)\\s+([\\w$]+)\\s+of\\b[^)]*\\)\\s*\\{?\\s*${push}\\1\\s*\\)`).test(code);
    if (collects) found.push(`\`Buffer.from(${list})\` makes one zero byte out of each chunk, so the text is lost without an error; use \`Buffer.concat(${list})\``);
  }
  // try { list = JSON.parse(read(file)) } catch {} … write(file, list): one damaged character and the next save wipes the file.
  const READ = /\btry\s*\{(?:[^{}]|\{[^{}]*\})*?\bJSON\.parse\((?:[^{};]*?\()?\s*(?:await\s+)?[\w$.]*readFile(?:Sync)?\(\s*([\w$.]+)[^{}]*\}\s*catch\s*(?:\(\s*[\w$]+\s*\)\s*)?\{\s*(?:(?:return|[\w$.]+\s*=)\s*(?:\[\s*\]|\{\s*\})\s*;?\s*)?(?:\/\/[^\n]*\s*|\/\*[^*]*\*\/\s*)?\}/g;
  for (const [, file] of code.matchAll(READ)) {
    const name = file.replace(/[.$]/g, '\\$&');
    if (new RegExp(`\\bwriteFile(?:Sync)?\\(\\s*${name}\\s*,|\\brename(?:Sync)?\\([^;\\n]*,\\s*${name}\\s*\\)`).test(code)) {
      found.push(`a damaged \`${file}\` is read as empty, and the next save then writes over it: everything in it is lost without an error. Start empty only when the file is missing (\`ENOENT\`) and let every other error through, unless the user asked for this`);
    }
  }
  // A hash that is quick to compute is quick to guess. Seen as a way to make a slow check pass.
  const lowScrypt = /\bscrypt(?:Sync)?\s*\(/.test(code) && [...code.matchAll(/\b(?:N|cost)\s*:\s*(?:2\s*\*\*\s*(\d+)|1\s*<<\s*(\d+)|(\d+))/g)].find((m) => (m[3] ? Number(m[3]) : 2 ** Number(m[1] || m[2])) < 16384);
  const lowRounds = [...code.matchAll(/\bpbkdf2(?:Sync)?\s*\(\s*[^,()]+,\s*[^,()]+,\s*([\d_]+)\s*,/g)].find((m) => Number(m[1].replace(/_/g, '')) < 100000);
  const weak = lowScrypt ? `\`${lowScrypt[0]}\` for scrypt (the default is 16384)` : lowRounds ? `${lowRounds[1]} rounds of pbkdf2 (use at least 100000)` : '';
  if (weak && !/\bnode:test\b/.test(code)) found.push(`${weak} makes stored passwords easy to guess. Keep the full strength; if a check is too slow, give the check fewer passwords`);
  return [...new Set(found)];
}

module.exports = { silentSlips };
