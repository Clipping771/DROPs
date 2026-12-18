/* global window, document, location */
'use strict';
// Fills the approval prompt from the main process and sends back the choice. The page has no other
// powers: its preload exposes only window.approval.read and window.approval.answer.
(async () => {
  const token = location.hash.slice(1);
  const $ = (id) => document.getElementById(id);
  const data = await window.approval.read(token);
  if (!data) { window.approval.answer(token, 0); return; }
  document.documentElement.dataset.theme = data.dark ? 'dark' : 'light';
  $('msg').textContent = data.message;
  $('detail').textContent = data.detail;
  $('detail').hidden = !data.detail;
  $('cancel').textContent = data.cancel;
  $('ok').textContent = data.action;
  let sent = false;
  const answer = (r) => { if (sent) return; sent = true; window.approval.answer(token, r); };
  $('cancel').addEventListener('click', () => answer(0));
  $('ok').addEventListener('click', (e) => { if (e.isTrusted) answer(1); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); answer(0); } });
  document.body.classList.add('ready');
  $('cancel').focus();
})();
