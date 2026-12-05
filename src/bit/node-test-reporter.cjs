'use strict';

// The test runner owns this stream. Individual test output is not evidence.
module.exports = async function* report(source) {
  const failures = [];
  const skipped = [];
  for await (const event of source) {
    if (event.type === 'test:fail' && failures.length < 8) {
      failures.push(`${String(event.data.name || 'Test').slice(0, 120)}: ${String(event.data.details?.error?.message || 'failed').slice(0, 240)}`);
    }
    if (event.type === 'test:pass' && (event.data.skip || event.data.todo) && skipped.length < 8) {
      skipped.push(String(event.data.name || 'Test').slice(0, 120));
    }
    if (event.type === 'test:summary' && !event.data.file) {
      yield JSON.stringify({ counts: event.data.counts, failures, skipped }) + '\n';
    }
  }
};
