function signup(u) {
  if (!u || !String(u.email || '').includes('@')) throw new Error('Invalid email');
  if (!Number.isFinite(u.age) || u.age < 13) throw new Error('Invalid age');
  return { ok: true, email: u.email.toLowerCase() };
}
module.exports = { signup };
