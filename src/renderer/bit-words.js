/* DROPs renderer — Bit's problems in plain words: what is broken and why, for a person who does not program. */
'use strict';

window.BitWords = (() => {
  const short = (text, most = 48) => { const t = String(text || '').trim(); return t.length > most ? `${t.slice(0, most - 1)}…` : t; };
  const last = (url) => { const clean = String(url || '').replace(/[?#].*$/, '').replace(/\/+$/, ''); return clean.split(/[\\/]/).pop() || clean; };
  /**
   * The rules, the first that fits wins: the pattern, a short name, what is broken, why.
   * `away: true` means that no change of the code helps (a server that was off, a port in use).
   * @type {[RegExp, string, (m: RegExpMatchArray, at: string) => string, (m: RegExpMatchArray) => string, boolean?][]}
   */
  const RULES = [
    [/\b(?:GET|POST|PUT|HEAD)\s+(\S+)[^\n]*ERR_(?:CONNECTION_REFUSED|CONNECTION_RESET|EMPTY_RESPONSE|ADDRESS_UNREACHABLE)/i, 'Page did not open', (m) => `${short(last(m[1]))} did not open.`, () => 'Its server was off at that moment.', true],
    [/ERR_(?:INTERNET_DISCONNECTED|NAME_NOT_RESOLVED)|\bENOTFOUND\b/i, 'No connection', () => 'An address could not be reached.', () => 'The internet or that server was not there.', true],
    [/\bEADDRINUSE\b(?:.*?:(\d{2,5})\b)?/i, 'Port in use', () => 'The app could not start.', (m) => `Another program already uses its place${m[1] ? `, port ${m[1]}` : ''}.`, true],
    [/\bECONNREFUSED\b/i, 'No answer', () => 'A server did not answer.', () => 'It was off at that moment.', true],
    [/Cannot find (?:module|package) ['"]([^'"\n]+)['"]|Module not found[^'"\n]*['"]([^'"\n]+)['"]/i, 'Missing part', (_m, at) => `A part of the project is missing${at}.`, (m) => `The code asks for “${short(m[1] || m[2])}”, but it is not there.`],
    [/Cannot (?:read|set) propert(?:y|ies) (?:of|['"][^'"]*['"] of) (?:undefined|null)(?: \((?:reading|setting) ['"]([^'"]+)['"]\))?|(?:undefined|null) is not an object/i, 'Missing value', (_m, at) => `Something is missing${at}.`, (m) => m[1] ? `The code looks for “${short(m[1])}”, but there is nothing to look in.` : 'The code uses a value that is not there.'],
    [/\b([\w$.]+) is not defined/i, 'Unknown name', (_m, at) => `The code stops${at}.`, (m) => `It uses “${short(m[1])}”, which does not exist.`],
    [/\b([\w$.()]+) is not a function/i, 'Wrong call', (_m, at) => `The code stops${at}.`, (m) => `“${short(m[1])}” cannot do what the code asks of it.`],
    [/['"]([^'"\n]+)['"] is not (?:a )?(?:recognized|function)|command not found/i, 'Missing program', () => 'A program is missing.', () => 'The project starts something that is not installed.'],
    [/SyntaxError|Unexpected (?:token|end of|identifier)|\bTS1\d{3}:/i, 'Typing mistake', (_m, at) => `The code cannot be read${at}.`, () => 'There is a typing mistake in it.'],
    [/\bTS\d{4}:|(?:Module )?build failed|CompileError|Failed to compile/i, 'Build fails', (_m, at) => `The project cannot be built${at}.`, () => 'Two parts of the code do not fit together.'],
    [/([^\s'"()]+\.(?:png|jpe?g|gif|svg|webp|ico|css|m?js|woff2?|mp3|mp4))\b[^\n]*\b404\b|\b404\b[^\n]*?([^\s'"()]+\.(?:png|jpe?g|gif|svg|webp|ico|css|m?js|woff2?|mp3|mp4))\b/i, 'Missing file', () => 'A file is missing on a page.', (m) => `The page asks for “${short(last(m[1] || m[2]))}”, but it is not there.`],
    [/\b404\b/, 'Missing page', () => 'A page is missing.', () => 'The app asks for an address that is not there.'],
    [/HTTP\s+5\d\d\b|\(5\d\d\)|Internal Server Error/i, 'Server error', () => 'A page answers with an error.', () => 'The server fails while it makes the page.'],
    [/HTTP\s+40[13]\b|Unauthorized|Forbidden|\bCSRF\b/i, 'No access', () => 'The app was not let in.', () => 'A sign-in or a permission is missing.'],
    [/\bCORS\b|Access-Control-Allow-Origin/i, 'Blocked request', () => 'The browser blocks a request.', () => 'The other address does not allow this page to ask.'],
    [/Missing.*env|process\.env\.([A-Z0-9_]+)/i, 'Missing setting', () => 'A setting is missing.', (m) => m[1] ? `The app needs “${short(m[1])}”.` : 'The app needs a value nobody has filled in.'],
    [/no such table|relation .* does not exist|SQLITE_|Prisma|Postgres/i, 'Database', () => 'The database refuses a request.', () => 'The app and its database do not fit together.'],
    [/ENOENT[^\n]*?['"]([^'"\n]+)['"]|ENOENT/i, 'Missing file', () => 'A file is missing.', (m) => m[1] ? `The app looks for “${short(last(m[1]))}”, but it is not there.` : 'The app looks for a file that is not there.'],
    [/\bE(?:ACCES|PERM)\b/, 'No access', () => 'A file cannot be opened.', () => 'The app has no permission for it.'],
    [/heap out of memory|ENOMEM/i, 'Memory full', () => 'The app ran out of memory.', () => 'It keeps more than the computer can hold.'],
    [/timed? ?out|ETIMEDOUT/i, 'Too slow', () => 'Something took too long.', () => 'The app waited and then gave up.'],
    [/\b(?:FAIL|not ok|AssertionError)\b/i, 'Test fails', () => 'A test fails.', () => 'The project does not do what its test expects.'],
    [/vulnerab|npm audit/i, 'Unsafe package', () => 'A package is not safe.', () => 'There is a newer version without this gap.'],
  ];
  /** The first own file an error names, not one of an installed package. */
  function place(finding) {
    const frame = finding?.frames?.[0];
    if (frame?.file) return { file: frame.file, line: frame.line };
    for (const m of (finding?.evidence || []).join('\n').matchAll(/([\w./\\-]+\.(?:[cm]?[jt]sx?|py|go|rs|html|css|vue|svelte)):(\d+)/g)) if (!/node_modules|^\/\//.test(m[1])) return { file: m[1].replace(/\\/g, '/'), line: Number(m[2]) };
    return null;
  }
  /** @returns {{ name: string, broken: string, why: string, where: string, message: string, away: boolean }} */
  function explain(finding, fallback = '') {
    const text = [finding?.summary, ...(finding?.evidence || [])].filter(Boolean).join('\n') || String(fallback || ''), at = place(finding);
    const message = String(finding?.summary || fallback || '').replace(/^\s*\[[\dT:.Z-]+\]\s*/, '').replace(/^(?:ERROR|FATAL)\s+(?=\w+Error\b)/, '').trim();
    const where = at ? `${at.file}${at.line ? `, line ${at.line}` : ''}` : '';
    for (const [re, name, broken, why, away = false] of RULES) {
      const m = text.match(re);
      if (m) return { name, broken: broken(m, at ? ` in ${last(at.file)}` : ''), why: why(m), where, message, away };
    }
    return { name: 'Something broke', broken: `Something went wrong${at ? ` in ${last(at.file)}` : ''}.`, why: 'Bit saw an error message. You find it under Details.', where, message, away: false };
  }
  return { explain };
})();
