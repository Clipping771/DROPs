const test = require('node:test');
const assert = require('node:assert/strict');
const { safeUrl } = require('../sanitize');

test('blocks data: and vbscript: URLs (mixed case/whitespace) while allowing https:', () => {
  assert.equal(safeUrl('data:text/html,<script>'), '');
  assert.equal(safeUrl('  DaTa:text/html,hi'), '');
  assert.equal(safeUrl('VbScRiPt:msgbox(1)'), '');
  assert.equal(safeUrl('https://example.com/a'), 'https://example.com/a');
});
