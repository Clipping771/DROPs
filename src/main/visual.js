'use strict';
// Drawings in the chat (show_visual): the model writes a small piece of HTML or SVG and the chat shows it in a closed box.
// The box is a page of its own (drops-visual://box/) in a sandboxed frame: no network, no files, no access to DROPs. All it
// can do is tell the chat its height, an error, or the choice a person clicked.
const vm = require('node:vm');

const SCHEME = 'drops-visual', BOX_URL = `${SCHEME}://box/`;
const MAX_VISUAL = 60_000, REPORT_MS = 4000;

const VISUAL_DEF = {
  name: 'show_visual',
  description: 'Show a live drawing inside the chat: a diagram, chart, comparison, animation or design options to choose from. Use it when a picture explains better than text, or before building a look the user must choose ("show me", "dekhao"): offer 2-3 clearly different options, each drawn. Not for files of the project, and not instead of the answer: say the conclusion in text.\n'
    + 'Write only body HTML or one <svg viewBox="0 0 640 H"> with inline <style>/<script>. No links, imports, remote images or fonts: there is no network. The box is about 640px wide, as tall as its content, on the chat background.\n'
    + 'Ready to use, right in dark and light: colours var(--text) --muted --line --panel --accent --ok --warn --err and --c1 to --c5 for data; classes card, row, grid, big, muted, pick; svg text needs no style. Use these instead of fixed colours. No emoji, gradients, glow or thick outlines; small calm motion.\n'
    + 'A choice: <button class="pick" data-choose="Option 2: ripple">...</button> puts that text in the user\'s message box.',
  input_schema: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'What it shows, in a few words, in the user\'s language' },
      html: { type: 'string', description: 'Body HTML or one svg, self-contained, under 60,000 characters' },
    },
    required: ['title', 'html'],
  },
};

const KIT = `:root{--c1:#5b9cf5;--c2:#3fb59b;--c3:#e0a03c;--c4:#d9709a;--c5:#9a86e8}
*{box-sizing:border-box}html,body{margin:0;background:transparent}body{color:var(--text);font:15px/1.5 var(--font);overflow:hidden;padding:2px}
body>*{max-width:100%}svg{display:block;width:100%;height:auto;overflow:visible}svg text{fill:var(--text);font:14px var(--font)}
h1,h2,h3{font-weight:600;margin:0 0 8px;font-size:16px}p{margin:0 0 8px}small,.muted{color:var(--muted);font-size:13px}.big{font-size:24px;font-weight:600}
.card,.pick{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:14px 16px}
.row{display:flex;align-items:center;gap:12px;flex-wrap:wrap}.grid{display:grid;gap:10px;grid-template-columns:repeat(auto-fit,minmax(180px,1fr))}
button,input,select{font:inherit;color:inherit}button{background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:6px 12px;cursor:pointer}
.pick{display:block;width:100%;text-align:left;margin:0 0 10px;padding:14px 16px;border-radius:12px}.grid .pick{margin:0}.card .pick{margin:0;padding:8px 12px;border-radius:8px;text-align:center}
button:hover{border-color:var(--muted)}:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
input[type=range]{accent-color:var(--accent)}table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:6px 10px;border-bottom:1px solid var(--line)}th{color:var(--muted);font-weight:500}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.001ms!important;animation-iteration-count:1!important}}`;

// Runs in the box before the model's code: height, errors, colours and choices.
const HELPER = `(()=>{for(const k of ['RTCPeerConnection','webkitRTCPeerConnection'])try{delete window[k]}catch{}
const send=(kind,more)=>parent.postMessage({dropsVisual:kind,...more},'*');
window.choose=(text)=>send('choose',{text:String(text)});
addEventListener('error',(e)=>/^ResizeObserver loop/.test(e.message)||send('error',{message:String(e.message||'error')}));
addEventListener('unhandledrejection',(e)=>send('error',{message:String(e.reason&&e.reason.message||e.reason)}));
addEventListener('click',(e)=>{const el=e.target.closest&&e.target.closest('[data-choose]');if(el)choose(el.dataset.choose)});
addEventListener('message',(e)=>{if(e.source===parent&&e.data&&e.data.dropsVisual==='theme')paint(e.data.theme)});
// Text nobody can read (white on a white button) gets black or white, whichever shows: models mix up themes easily.
const rgb=(c)=>{const m=c.match(/^rgba?\\((\\d+), (\\d+), (\\d+)(?:, ([\\d.]+))?\\)$/);return m&&{c:[+m[1],+m[2],+m[3]],a:m[4]===undefined?1:+m[4]}};
const light=({c})=>{const [r,g,b]=c.map((v)=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4});return .2126*r+.7152*g+.0722*b};
const ratio=(a,b)=>{const x=light(a),y=light(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05)};
const fixed=new Map();
const readable=()=>{for(const [el,was] of fixed)el.style.color=was;fixed.clear();for(const el of document.body.querySelectorAll('*')){if(el.ownerSVGElement||el.tagName==='svg'||![...el.childNodes].some((n)=>n.nodeType===3&&n.data.trim()))continue;
let at=el,back=null;while(at&&at!==document.documentElement){const s=getComputedStyle(at);if(s.backgroundImage!=='none')break;const c=rgb(s.backgroundColor);if(!c)break;if(c.a>.95){back=c;break}if(c.a>0)break;at=at.parentElement}
const ink=rgb(getComputedStyle(el).color);if(!back||!ink||ratio(ink,back)>=2)continue;const black={c:[17,17,19]},white={c:[255,255,255]};fixed.set(el,el.style.color);el.style.color=ratio(black,back)>ratio(white,back)?'#111113':'#fff'}};
const paint=(t)=>{for(const k in t.vars)document.documentElement.style.setProperty('--'+k,t.vars[k]);document.documentElement.style.colorScheme=t.scheme;if(document.body)readable()};
paint(window.__theme);
addEventListener('DOMContentLoaded',()=>{const b=document.body;readable();const size=()=>send('size',{height:Math.ceil(Math.max(b.offsetHeight,b.scrollHeight)),wide:Math.max(0,b.scrollWidth-innerWidth)});
new ResizeObserver(size).observe(b);for(const c of b.children)new ResizeObserver(size).observe(c);/* not a frame callback: those wait while the box is out of view */size();setTimeout(()=>{size();
const seen=[...b.querySelectorAll('*')].some((el)=>!/^(SCRIPT|STYLE)$/.test(el.tagName)&&el.getBoundingClientRect().height>1)||!!b.innerText.trim();send('ready',{seen})},150)})})()`;

const inScript = (value) => JSON.stringify(value).replace(/</g, '\\u003c');
/** The page in the box: it waits for one drawing from the chat and then becomes that drawing. */
const boxPage = () => `<!doctype html><meta charset="utf-8"><script>(()=>{const kit=${inScript(KIT)},helper=${inScript(HELPER)};
addEventListener('message',function show(e){if(e.source!==parent||!e.data||e.data.dropsVisual!=='show')return;removeEventListener('message',show);
const theme=JSON.stringify(e.data.theme).replace(/</g,'\\\\u003c');document.open();
document.write('<!doctype html><html><head><meta charset="utf-8"><style>'+kit+'</style><script>window.__theme='+theme+';'+helper+'<\\/script></head><body>'+String(e.data.html)+'</body></html>');document.close()});
parent.postMessage({dropsVisual:'waiting'},'*')})()</script>`;

const BOX_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'; sandbox allow-scripts",
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
};

/** Before the app is ready: the box is a site of its own, so it never shares a process or an origin with DROPs. */
const registerScheme = (protocol) => protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true } }]);
const serveBox = (protocol) => protocol.handle(SCHEME, (req) => (req.url === BOX_URL ? new Response(boxPage(), { headers: BOX_HEADERS }) : new Response('', { status: 404 })));
/** A frame in the window may only be the box or an empty static page: a drawing cannot take itself somewhere else. */
const frameMayOpen = (url) => url === BOX_URL || /^about:(blank|srcdoc)$/.test(url);

/** What is wrong with the drawing before it is shown, in words the model can act on; null when it can be tried. */
function visualProblem(html) {
  const text = String(html || '').trim();
  if (!text) return 'html is empty.';
  if (text.length > MAX_VISUAL) return `html has ${text.length} characters; the limit is ${MAX_VISUAL}. Draw less, or make repeated parts with a short script.`;
  if (/^```/.test(text)) return 'html starts with a code fence. Send the HTML itself.';
  if (!/<[a-z][\s\S]*>/i.test(text)) return 'html has no elements. Send HTML or an <svg>.';
  const remote = text.match(/(?:src|href)\s*=\s*["']?\s*((?:https?:)?\/\/[^"'\s>]+)/i) || text.match(/(?:url\(\s*["']?|@import\s+["']?|fetch\(\s*["'`]|import\s+[^;]*?["'])((?:https?:)?\/\/[^"'`)\s]+)/i);
  if (remote) return `it loads ${remote[1].slice(0, 80)}, but the box has no network. Draw it with HTML, SVG and inline script.`;
  for (const [, attrs, code] of text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/type\s*=\s*["']?(?!module|text\/javascript)/i.test(attrs)) continue;
    try { new vm.Script(/type\s*=\s*["']?module/i.test(attrs) ? `(async()=>{${code}\n})` : code); } catch (e) { return `its script does not run: ${e.message}.`; }
  }
  return null;
}

// "Show me first" was answered with three names and a sentence each: nothing to look at, so nothing to choose from.
const DRAWN = /<(?:canvas|svg|img|video)\b|<(div|span|i|b|p|section|figure)\b[^>]*\b(?:class|style)\s*=[^>]*>\s*<\/\1>/gi;
const MAX_UNDRAWN = 2; // a model that cannot draw does not go round in circles
/** Why options to choose from are no picture; null when they are drawn, or when there is no choice. */
function undrawnChoice(html) {
  const text = String(html || ''), options = text.match(/<[a-z]+\b[^>]*\bdata-choose\s*=[^>]*>/gi) || [];
  if (options.length < 2 || /<script\b/i.test(text)) return null;
  // Options that look different themselves (a square and a round button) are the picture.
  if (new Set(options.map((tag) => /\bstyle\s*=\s*(?:"[^"]*"|'[^']*')/i.exec(tag)?.[0] || '')).size > 1) return null;
  if ((text.match(DRAWN) || []).length >= options.length) return null;
  return `the ${options.length} options are only words. The user wants to see them. Give every option its own live picture of that look, clearly different from the others, like this:
<button class="pick" data-choose="Option 1: ..."><canvas data-look="0" width="600" height="180" style="width:100%"></canvas>1. Name</button> ... one per option, then
<script>const looks=[(c,t,w,h)=>{/* draw look 1 at time t */},(c,t,w,h)=>{/* look 2 */}];const all=[...document.querySelectorAll('canvas')].map((el)=>[el.getContext('2d'),looks[el.dataset.look],el.width,el.height]);(function run(t){for(const [c,draw,w,h] of all){c.clearRect(0,0,w,h);draw(c,t/1000,w,h)}requestAnimationFrame(run)})(0)</script>
Is it no question of looks? Then use ask_user instead.`;
}

const waiting = new Map(); // tool id -> what the chat reports about the drawing
/** The chat tells how the drawing came out. */
function reportVisual(id, report) {
  waiting.get(id)?.({ error: String(report?.error || '').slice(0, 300), seen: report?.seen !== false, wide: Number(report?.wide) || 0 });
}

async function showVisual(session, { u, meta, ctx }) {
  const title = String(u.input.title || '').trim().slice(0, 120) || 'Drawing';
  meta.summary = title;
  const end = (problem, text) => {
    meta.status = problem ? 'error' : 'done'; meta.output = text;
    if (problem) session.emit('visual-gone', { id: u.id });
    return { type: 'tool_result', tool_use_id: u.id, ...(problem ? { is_error: true } : {}), content: text };
  };
  const problem = visualProblem(u.input.html);
  if (problem) return end(true, `Not shown: ${problem}`);
  const undrawn = undrawnChoice(u.input.html), turn = session.data?.turns?.length || 0;
  if (undrawn) {
    if (session._undrawn?.turn !== turn) session._undrawn = { turn, times: 0 };
    if (session._undrawn.times++ < MAX_UNDRAWN) return end(true, `Not shown: ${undrawn}`);
  }
  let timer;
  const reported = new Promise((resolve) => {
    waiting.set(u.id, resolve);
    timer = setTimeout(() => resolve(null), REPORT_MS);
    ctx?.signal?.addEventListener?.('abort', () => resolve(null), { once: true });
  });
  session.emit('visual', { id: u.id, title, html: String(u.input.html) });
  const report = await reported;
  clearTimeout(timer); waiting.delete(u.id);
  if (report?.error) return end(true, `Not shown: the drawing stopped with "${report.error}". Fix that and send it again.`);
  if (report && !report.seen) return end(true, 'Not shown: nothing in the drawing is visible. Give the content a size and a colour such as var(--text).');
  return end(false, `Shown in the chat as "${title}".${report?.wide > 4 ? ` It is ${Math.round(report.wide)}px wider than the chat, so its right side is cut off: send a narrower one.` : ''} ${undrawn ? ' The options are only words, with no picture: tell the user that plainly.' : ''} The user sees it; do not describe it again, give the conclusion or the question in one or two sentences.`);
}

module.exports = { VISUAL_DEF, SCHEME, BOX_URL, BOX_HEADERS, boxPage, registerScheme, serveBox, frameMayOpen, visualProblem, undrawnChoice, reportVisual, showVisual };
