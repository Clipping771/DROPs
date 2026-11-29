'use strict';
const { formatPrice, slugify } = require('./lib/helpers');

function renderItem(item, cfg = { maxItems: 10, asset: 'public/logo.svg' }) {
  const title = item && item.name ? item.name : 'Unnamed';
  const price = formatPrice(item ? item.cents : 0);
  const slug = slugify(title);
  return { title, price, slug, maxItems: cfg.maxItems, asset: cfg.asset, badge: '<span class="badge">Fresh</span>' };
}

function calculateTotal(items = []) {
  return items.reduce((sum, it) => sum + (Number(it.cents) || 0), 0);
}

module.exports = { renderItem, calculateTotal };
