'use strict';

const toastApi = /** @type {any} */ (window).toast;
const bn = (s) => /[\u0980-\u09ff]/.test(s);
const stack = document.getElementById('stack');
const template = /** @type {HTMLTemplateElement} */ (document.getElementById('card'));
document.documentElement.dataset.theme = location.hash === '#light' ? 'light' : 'dark';

const SHOWN_MS = 8000, STAY_MS = 25000;
const cards = new Map();

const fit = () => { if (cards.size) toastApi.height(stack.getBoundingClientRect().height); };
new ResizeObserver(fit).observe(stack);

function remove(id, then) {
  const card = cards.get(id);
  if (!card) return;
  cards.delete(id);
  clearTimeout(card.timer);
  card.el.classList.add('out');
  setTimeout(() => { card.el.remove(); then?.(); }, 170);
}

function add({ id, title, body, placeholder, stay }) {
  const el = /** @type {HTMLElement} */ (template.content.firstElementChild.cloneNode(true));
  const $ = (sel) => /** @type {any} */ (el.querySelector(sel));
  $('.title').textContent = title;
  $('.body').textContent = body;
  const form = $('.reply'), input = $('input'), send = $('.reply button');
  const card = { el, timer: 0 };
  // It waits while the pointer is on it or a reply is being written.
  const arm = () => {
    clearTimeout(card.timer);
    card.timer = window.setTimeout(() => {
      if (el.matches(':hover') || input.value.trim() || (document.hasFocus() && el.contains(document.activeElement))) arm();
      else remove(id, () => toastApi.act(id, 'close'));
    }, stay ? STAY_MS : SHOWN_MS);
  };
  form.hidden = !placeholder;
  input.placeholder = placeholder;
  input.setAttribute('aria-label', placeholder);
  input.oninput = () => { send.disabled = !input.value.trim(); };
  $('.open').onclick = () => toastApi.act(id, 'open');
  $('.logo').onclick = () => toastApi.act(id, 'open');
  $('.x').onclick = () => remove(id, () => toastApi.act(id, 'close'));
  el.onkeydown = (e) => { if (e.key === 'Escape') $('.x').click(); };
  el.onmouseleave = arm;
  form.onsubmit = (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    toastApi.act(id, 'reply', text);
    const sent = document.createElement('div');
    sent.className = 'sent';
    sent.setAttribute('role', 'status');
    sent.textContent = bn(placeholder) ? 'পাঠানো হয়েছে' : 'Sent';
    form.replaceWith(sent);
    clearTimeout(card.timer);
    card.timer = window.setTimeout(() => remove(id, () => toastApi.act(id, 'close')), 1200);
  };
  cards.set(id, card);
  stack.append(el);
  arm();
}

toastApi.onEvent((type, data) => { if (type === 'add') add(data); else if (type === 'remove') remove(data); });
document.fonts.ready.then(() => toastApi.ready());
