'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { renderItem, calculateTotal } = require('./src/app');
const { formatPrice, slugify } = require('./src/lib/helpers');

test('fixture 1: formatPrice formats cents', () => {
  assert.equal(formatPrice(250), '$2.50');
});
test('fixture 2: formatPrice handles zero', () => {
  assert.equal(formatPrice(0), '$0.00');
});
test('fixture 3: slugify normalizes text', () => {
  assert.equal(slugify('Tea Masala!'), 'tea-masala');
});
test('fixture 4: renderItem returns title and price', () => {
  const out = renderItem({ name: 'Cardamom', cents: 499 });
  assert.equal(out.title, 'Cardamom');
  assert.equal(out.price, '$4.99');
});
test('fixture 5: renderItem handles null item safely', () => {
  const out = renderItem(null);
  assert.equal(out.title, 'Unnamed');
});
test('fixture 6: calculateTotal sums cents', () => {
  assert.equal(calculateTotal([{ cents: 100 }, { cents: 250 }]), 350);
});
test('fixture 7: app.config.json has valid maxItems', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'app.config.json'), 'utf8'));
  assert.equal(typeof cfg.maxItems, 'number');
});
test('fixture 8: public/logo.svg exists', () => {
  assert.equal(fs.existsSync(path.join(__dirname, 'public/logo.svg')), true);
});
