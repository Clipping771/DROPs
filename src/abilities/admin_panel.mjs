/* global Buffer, URL, URLSearchParams */
// A whole small admin panel on Node alone: login, roles, search, pages of 50, a form token, and a log of who changed what.
// Use: const { server, db, addUser } = make("shop.db"); server.listen(3000, "127.0.0.1"). Change the table "orders" to yours.
import http from 'node:http'; import { DatabaseSync } from 'node:sqlite'; import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
export function make(file = ':memory:') {
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, pass TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('admin','viewer')));
  CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user INTEGER NOT NULL, csrf TEXT NOT NULL, until INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS orders(id INTEGER PRIMARY KEY, customer TEXT NOT NULL, total REAL NOT NULL, status TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY, at TEXT DEFAULT CURRENT_TIMESTAMP, user TEXT, what TEXT, row INTEGER, before TEXT, after TEXT)`);
  const hash = (p, s = randomBytes(16).toString('hex')) => `${s}:${scryptSync(p, s, 32).toString('hex')}`, same = (p, h) => timingSafeEqual(Buffer.from(hash(p, h.split(':')[0])), Buffer.from(h)), sha = (t) => createHash('sha256').update(t).digest('hex');
  const esc = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`), STATUS = ['new', 'paid', 'sent'];
  const page = (body) => `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width"><title>Admin</title><style>body{font:16px system-ui;margin:2rem auto;max-width:60rem;padding:0 1rem}table{border-collapse:collapse;width:100%}td,th{text-align:left;padding:.5rem;border-bottom:1px solid #ccc}</style>${body}`;
  const server = http.createServer(async (q, r) => {
    const url = new URL(q.url, 'http://x'), send = (c, b, h = {}) => { r.writeHead(c, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'", 'cache-control': 'no-store', ...h }); r.end(b); };
    let raw = ''; for await (const c of q) { raw += c; if (raw.length > 1e4) return send(413, 'Too long'); } const form = new URLSearchParams(raw);
    if (url.pathname === '/login' && q.method === 'POST') { const u = db.prepare('SELECT * FROM users WHERE email=?').get(form.get('email') || ''); if (!u || !same(form.get('pass') || '', u.pass)) return send(401, page('Wrong e-mail or password')); const t = randomBytes(32).toString('hex'); db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(sha(t), u.id, randomBytes(16).toString('hex'), Date.now() + 36e5); return send(303, '', { location: '/admin', 'set-cookie': `s=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=3600` }); }
    const t = /(?:^|; )s=([0-9a-f]{64})/.exec(q.headers.cookie || '')?.[1], me = t && db.prepare('SELECT users.*, csrf FROM sessions JOIN users ON users.id=user WHERE token=? AND until>?').get(sha(t), Date.now());
    if (!me) return send(url.pathname === '/' ? 200 : 401, page('<h1>Sign in</h1><form method=post action=/login><label>E-mail <input name=email></label> <label>Password <input name=pass type=password></label> <button>Sign in</button></form>'));
    if (q.method === 'POST' && url.pathname === '/admin/status') {
      if (form.get('csrf') !== me.csrf) return send(403, 'Form is too old'); if (me.role !== 'admin') return send(403, 'You may only look'); if (!STATUS.includes(form.get('status'))) return send(400, 'Unknown status');
      const row = db.prepare('SELECT * FROM orders WHERE id=?').get(Number(form.get('id'))); if (!row) return send(404, 'No such order');
      db.exec('BEGIN'); try { db.prepare('UPDATE orders SET status=? WHERE id=?').run(form.get('status'), row.id); db.prepare('INSERT INTO audit(user,what,row,before,after) VALUES(?,?,?,?,?)').run(me.email, 'order.status', row.id, row.status, form.get('status')); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; } return send(303, '', { location: '/admin' });
    }
    if (url.pathname !== '/admin') return send(404, 'Not found');
    const find = (url.searchParams.get('q') || '').slice(0, 80), p = Math.max(0, Number(url.searchParams.get('page')) || 0), like = `%${find.replace(/[\\%_]/g, '\\$&')}%`, n = db.prepare("SELECT count(*) n FROM orders WHERE customer LIKE ? ESCAPE '\\'").get(like).n, rows = db.prepare("SELECT * FROM orders WHERE customer LIKE ? ESCAPE '\\' ORDER BY id DESC LIMIT 50 OFFSET ?").all(like, p * 50);
    send(200, page(`<h1>Orders (${n})</h1><form><label>Search <input name=q value="${esc(find)}"></label></form><table><tr><th>No.<th>Customer<th>Total<th>Status</tr>${rows.map((o) => `<tr><td>${o.id}<td>${esc(o.customer)}<td>${o.total}<td>${me.role === 'admin' ? `<form method=post action=/admin/status><input type=hidden name=csrf value=${me.csrf}><input type=hidden name=id value=${o.id}><select name=status aria-label="Status of ${o.id}">${STATUS.map((s) => `<option${s === o.status ? ' selected' : ''}>${s}</option>`).join('')}</select> <button>Save</button></form>` : esc(o.status)}</tr>`).join('')}</table><p>Page ${p + 1} of ${Math.max(1, Math.ceil(n / 50))}</p>`));
  });
  return { server, db, addUser: (e, p, role) => db.prepare('INSERT INTO users(email,pass,role) VALUES(?,?,?)').run(e, hash(p), role) };
}
