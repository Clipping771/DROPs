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
  return [...new Set(found)];
}

module.exports = { silentSlips };
