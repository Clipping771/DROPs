// @ts-check
// Models write commands for a Unix shell; on Windows they run in PowerShell, where some of them mean nothing. The few
// forms whose meaning is certain are written the PowerShell way. The approval and the safety check judge the line as the
// model wrote it, so nothing here may do more than that line says.

/** The commands of a line with what joins them: [{ text, by }], by = '', ';', '&&' or '||'. Null when it is a script. */
function segments(line) {
  const out = []; let quote = '', depth = 0, text = '', by = '';
  const end = (next) => { out.push({ text: text.trim(), by }); text = ''; by = next; };
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) { if (c === '`' && quote === '"') text += line[i++]; else if (c === quote) quote = ''; text += line[i]; continue; }
    if (c === '"' || c === "'") quote = c;
    else if ('({'.includes(c)) depth++;
    else if (')}'.includes(c)) depth--;
    else if (!depth && (c === ';' || c === '\n')) { end(';'); continue; }
    else if (!depth && (c === '&' || c === '|') && line[i + 1] === c) { end(c + c); i++; continue; }
    text += c;
  }
  if (quote || depth) return null;
  end('');
  return out.filter((s, i) => s.text || (i > 0 && s.by.length === 2));
}

const PLAIN = String.raw`[\w./\\:@%+,=~-]*`;
const SETTING = String.raw`[A-Za-z_]\w*=(?:"[^"$` + '`' + String.raw`]*"|'[^']*'|${PLAIN})`;
const EXPORT = new RegExp(`^export((?:\\s+${SETTING})+)$`), BEFORE = new RegExp(`^((?:${SETTING}\\s+)+)(?=[A-Za-z.])(.+)$`, 's');
const MKDIR = /^mkdir\s+-p\s+([\w./\\-]+(?:\s+[\w./\\-]+)+)$/, LIST = /^ls\s+-(?=[a-zA-Z1]*$|[a-zA-Z1]*\s)([alhtrF1]+)(?:\s+([\w./\\-]+))?$/;
const quoted = (value) => `'${value.replace(/^(["'])([\s\S]*)\1$/, '$2').replace(/'/g, "''")}'`;
const settings = (text) => [...text.matchAll(new RegExp(SETTING, 'g'))].map(([one]) => { const at = one.indexOf('='); return `$env:${one.slice(0, at)}=${quoted(one.slice(at + 1))}`; }).join('; ');

function translate(text) {
  let s = text.replace(/(^|\s)(\d?|&)>\s*\/dev\/null(?=\s|$)/g, (_, before, from) => `${before}${from === '&' ? '*' : from}>$null`).replace(/(\s-o\s*)\/dev\/null(?=\s|$)/g, '$1NUL');
  let m = EXPORT.exec(s);
  if (m) return settings(m[1]);
  m = BEFORE.exec(s);
  let before = '';
  if (m) { before = `${settings(m[1])}; `; s = m[2]; }
  if (s === 'true') return `${before}$null`;
  if ((m = MKDIR.exec(s))) return `${before}New-Item -ItemType Directory -Force -Path ${m[1].split(/\s+/).map(quoted).join(',')} | Out-Null`;
  if ((m = LIST.exec(s))) return `${before}Get-ChildItem${m[1].includes('a') ? ' -Force' : ''}${m[2] ? ` ${quoted(m[2])}` : ''}`;
  // "curl" is another program's name for Invoke-WebRequest here; the real one comes with Windows.
  if (/^curl\s/.test(s) && /\s(?:-[a-zA-Z]{1,4}|--[a-z][\w-]*)(?=\s|$|=)/.test(s) && !/\s-(?:Uri|UseBasicParsing|Method|OutFile|Headers|Body|TimeoutSec)\b/i.test(s)) s = s.replace(/^curl/, 'curl.exe');
  return before + s;
}

/**
 * One command line for Windows PowerShell.
 * @param {string} command
 * @param {{ chains?: boolean }} [opts] chains: this PowerShell knows "&&" and "||" itself (version 7)
 */
function forPowerShell(command, { chains = false } = {}) {
  const line = String(command || '');
  if (/<<|@['"]|^\s*#/m.test(line)) return line;
  const parts = segments(line);
  if (!parts?.length) return line;
  const texts = parts.map((p) => translate(p.text));
  if (chains || !parts.some((p) => p.by === '||')) {
    return texts.every((t, i) => t === parts[i].text) ? line : parts.map((p, i) => (i ? (p.by === ';' ? '; ' : ` ${p.by} `) : '') + (/^(?:&&|\|\|)$/.test(parts[i + 1]?.by || p.by) && /; /.test(texts[i]) && texts[i] !== p.text ? group(texts[i], chains) : texts[i])).join('');
  }
  if (parts.some((p) => !p.text)) return line; // "a ||" is a mistake to be seen
  // Windows PowerShell 5.1 has no "||": what runs next depends on whether the last command that ran went well.
  let out = '';
  parts.forEach((p, i) => {
    const run = `${texts[i]}; $dropsOk = $?`;
    out += i === 0 ? run : p.by === ';' ? `; ${run}` : `; if (${p.by === '||' ? '-not ' : ''}$dropsOk) { ${run} }`;
  });
  return `${out}; if (-not $dropsOk) { if ($LASTEXITCODE) { exit $LASTEXITCODE } else { exit 1 } }`;
}
/** Several statements between "&&": 7 needs them grouped, 5.1 gets them one after the other in the block "&&" becomes. */
const group = (text, chains) => (chains ? `$(${text})` : text);

/** What to tell the model when a line failed for the shell it was written for, or ''. */
function shellHint(command, output) {
  const line = String(command || '');
  if (/<<-?\s*['"]?\w+/.test(line)) return 'This is PowerShell: it has no here-documents ("<<EOF"). Make the file with write_file.';
  if (/\s-(?:e|c|p)\s+"[^]*[`$]/.test(line) && /SyntaxError|ReferenceError|NameError|unexpected/i.test(String(output))) return 'PowerShell replaces ` and $ inside "…" before the program sees them. Put the code in a file and run that file, or use single quotes outside.';
  if (/\bpython3\b[^\n]*is not recognized/.test(String(output))) return 'On Windows it is called "python" (or "py").';
  if (/is not recognized as the name of a cmdlet/.test(String(output))) return 'This is PowerShell on Windows, not a Unix shell. Use a PowerShell command, or the file tools.';
  return '';
}

module.exports = { forPowerShell, shellHint, segments };
