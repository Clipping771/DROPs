'use strict';
module.exports = {
  formatPrice(cents) {
    return `$${(Number(cents || 0) / 100).toFixed(2)}`;
  },
  slugify(s) {
    return String(s || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  },
};
