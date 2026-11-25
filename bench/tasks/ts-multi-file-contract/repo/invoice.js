const { applyDiscount, roundCents } = require('./math');

function computeTotal(items, { discountPercent = 0, taxRate = 0.1 } = {}) {
  const subtotal = items.reduce((s, it) => s + it.price * (it.qty || 1), 0);
  // Bug: passes taxRate before discount and forgets to clamp negative discounts
  const discounted = applyDiscount(subtotal, discountPercent);
  return roundCents(discounted + subtotal * taxRate);
}

module.exports = { computeTotal };
