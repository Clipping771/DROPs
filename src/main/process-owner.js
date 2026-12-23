// @ts-check
// Whose process is it? The agent may end what it started itself. A port that is taken usually belongs to somebody else:
// the user's own server, their editor, another chat. In a test run the model ended "a stale process" that was the
// server of the run beside it, only because it held the port it wanted.
const { execFile } = require('node:child_process');
const path = require('node:path');

const IS_WIN = process.platform === 'win32';
const NUM = String.raw`["']?\d+["']?(?:\s*,\s*["']?\d+["']?)*`;
const PID_FORMS = [
  new RegExp(String.raw`\btaskkill(?:\.exe)?\b([^;|&\n]*)`, 'gi'),
  new RegExp(String.raw`\b(?:Stop-Process|spps)\b([^;|&\n}]*)`, 'gi'),
  new RegExp(String.raw`(?:^|[;&|\n({]|\bsudo\s)\s*kill\b(?!-)([^;|&\n}]*)`, 'gi'),
  new RegExp(String.raw`\b(?:Get-Process|gps)\b([^;|\n)}]*\s-Id\b[^;|\n)}]*)(?=[^;\n]*(?:Stop-Process|spps|\bkill\b))`, 'gi'),
  new RegExp(String.raw`\bprocess\.kill\(\s*(\d+)`, 'gi'),
];
const ENDS = /\b(?:process\.kill|taskkill|Stop-Process|spps|kill|fuser|kill-port)\b/i;
const PORT_FORMS = [
  /-LocalPort\s+["']?(\d{2,5})/gi, /\blsof\b[^;|)\n]*?:(\d{2,5})/gi, /\bfuser\b[^;|\n]*?\b(\d{2,5})\/tcp/gi,
  /\bkill-port\b[^;|&\n]*?\b(\d{2,5})\b/gi, /\b(?:findstr|Select-String|grep)\b[^;|\n]*?:(\d{2,5})\b/gi,
];

/** Which process numbers and ports a command wants to end. A command that only looks names none. */
function targets(command) {
  const cmd = String(command || '');
  /** @type {Set<number>} */ const pids = new Set();
  /** @type {Set<number>} */ const ports = new Set();
  if (!ENDS.test(cmd)) return { pids, ports };
  for (const re of PID_FORMS) {
    for (const m of cmd.matchAll(re)) {
      // "kill -9 4242": the signal is not a process number; "-Id 1,2" and "/PID 1 /PID 2" name several.
      const rest = String(m[1]).replace(/\s-(?:\d+|[A-Z]+\d*)(?=\s|$)/g, ' ').replace(/\d*>+\s*(?:&\d|\S*)/g, ' ');
      for (const list of rest.matchAll(new RegExp(String.raw`(?<![\w.$:%-])${NUM}(?![\w.])`, 'g'))) for (const n of list[0].match(/\d+/g) || []) pids.add(Number(n));
    }
  }
  // Ports count only when the process number itself is looked up in the same line ("netstat | findstr :3000" next to
  // "Stop-Process -Id 42" only looks).
  if (!pids.size) for (const re of PORT_FORMS) for (const m of cmd.matchAll(re)) ports.add(Number(m[1]));
  return { pids, ports };
}

const read = (file, args) => new Promise((resolve) => {
  execFile(file, args, { windowsHide: true, timeout: 15000, maxBuffer: 32e6, encoding: 'utf8' }, (_err, out) => resolve(String(out || '')));
});

/** Every process: number -> { pid, ppid, name, command, started (ms) }. Empty when the system does not tell. */
async function processTable() {
  /** @type {Map<number, {pid: number, ppid: number, name: string, command: string, started: number}>} */ const all = new Map();
  if (IS_WIN) {
    const out = await read('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId)`t$($_.ParentProcessId)`t$(if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { 0 })`t$($_.Name)`t$(([string]$_.CommandLine) -replace \'\\s+\', \' \')" }']);
    for (const line of out.split(/\r?\n/)) {
      const [pid, ppid, started, name, command] = line.split('\t');
      if (/^\d+$/.test(pid)) all.set(Number(pid), { pid: Number(pid), ppid: Number(ppid), name: name || '', command: command || '', started: Number(started) || 0 });
    }
    return all;
  }
  const now = Date.now();
  const out = await read('ps', ['-eo', 'pid=,ppid=,etime=,command=']);
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const age = ((Number(m[3]) || 0) * 86400 + (Number(m[4]) || 0) * 3600 + Number(m[5]) * 60 + Number(m[6])) * 1000;
    all.set(Number(m[1]), { pid: Number(m[1]), ppid: Number(m[2]), name: path.basename(m[7].split(' ')[0]), command: m[7], started: now - age });
  }
  return all;
}

/** The processes that listen on a port. */
async function listeners(port) {
  if (!IS_WIN) return (await read('lsof', ['-nP', '-t', `-iTCP:${port}`, '-sTCP:LISTEN'])).split(/\s+/).filter(Boolean).map(Number);
  const out = await read('netstat', ['-ano', '-p', 'TCP']) + await read('netstat', ['-ano', '-p', 'TCPv6']);
  return [...new Set([...out.matchAll(/^\s*TCP\s+\S+:(\d+)\s+\S+:0\s+\S+\s+(\d+)\s*$/gm)].filter((m) => Number(m[1]) === port).map((m) => Number(m[2])))];
}

/**
 * Started by the agent: a child of one of its background processes, or born while one of its commands ran (a server
 * that a command left behind has lost its parent). DROPs itself and its own helpers are never the agent's, nor is
 * what the user started meanwhile: above it stands a terminal or desktop that was there before the command.
 * @param {number} pid @param {Awaited<ReturnType<typeof processTable>>} all
 * @param {{ roots?: number[], spans?: number[][], self?: number }} own
 */
function isOwn(pid, all, { roots = [], spans = [], self = process.pid }) {
  const p = all.get(pid);
  const seen = new Set();
  let top = p;
  for (let at = p; at && !seen.has(at.pid); at = all.get(at.ppid)) {
    if (roots.includes(at.pid)) return true;
    if (at.pid === self) return false;
    seen.add(at.pid);
    // On Linux and macOS the system's first process takes over what lost its parent.
    if (at === p || !(at.pid <= 1 || /^(?:systemd|init|launchd)$/.test(at.name))) top = at;
    const parent = all.get(at.ppid);
    if (parent && parent.started > at.started + 1000) break; // the number was given out again: not its parent
  }
  // ps tells the age in whole seconds, rounded down: a start looks up to one second later than it was, never earlier.
  const late = IS_WIN ? 50 : 1000;
  const inSpan = (x) => spans.some(([from, to]) => x.started >= from - 50 && x.started < to + late);
  return !!p && !!top && inSpan(p) && inSpan(top);
}

const ASKED = /\b(?:kill|stop|end|close|quit|terminate|shut\s*down|free(?:\s+up)?|restart|bondho|band[ho]*)\b|বন্ধ/i;
const ASKED_WHAT = /\b(?:process(?:es)?|pid|port|server|task|program|app|instance|node|python)\b|\b\d{2,6}\b|প্রসেস|পোর্ট|সার্ভার/i;
/** The user's own words ask for it ("free port 3000", "stop the old server"). */
const userAsked = (text) => String(text || '').split(/[.!?\n;]+/).some((s) => ASKED.test(s) && ASKED_WHAT.test(s) && !/\b(?:do not|don't|never|without)\b/i.test(s));

/**
 * Why a command that ends processes by number or port is refused, or ''.
 * @param {string} command @param {{ roots?: number[], spans?: number[][], self?: number, userText?: string }} own
 */
async function refuseForeign(command, own) {
  const want = targets(command);
  if ((!want.pids.size && !want.ports.size) || userAsked(own.userText)) return '';
  const pids = new Set(want.pids);
  for (const port of want.ports) for (const pid of await listeners(port)) pids.add(pid);
  if (!pids.size) return '';
  const all = await processTable();
  const foreign = [...pids].map((pid) => all.get(pid)).filter((p) => p && !isOwn(p.pid, all, own));
  if (!foreign.length) return '';
  const list = foreign.slice(0, 3).map((p) => `${p?.pid} (${p?.name})`).join(', ');
  return `Not run: you did not start process ${list}. It can be the user's own server or program, so it stays open. `
    + 'If it only holds a port you want, use another free port. If it really has to end, say so in your answer and let the user decide. Your own processes: stop_process.';
}

module.exports = { targets, processTable, listeners, isOwn, userAsked, refuseForeign };
