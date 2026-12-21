'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');

const share = require('../src/main/share');

test('A6: publishShare is private by default, requires confirm, redacts secrets, and withdrawShare deletes it', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-a6-share-'));
  const calls = [];
  const execGh = async (args, opts = {}) => {
    calls.push({ args, stdin: opts.stdin });
    if (args[0] === 'api' && args[1] === 'gists') {
      return { ok: true, stdout: JSON.stringify({ id: 'abc123def', html_url: 'https://gist.github.com/abc123def', public: false }), stderr: '' };
    }
    return { ok: true, stdout: '', stderr: '' };
  };

  try {
    await assert.rejects(() => share.publishShare({ dataDir, content: 'hi', confirm: false, execGh }), /confirmation/i);

    const entry = await share.publishShare({
      dataDir,
      title: 'Test Report',
      fileName: 'summary.md',
      content: 'Report body with secret sk-ant-secret1234567890abcdef',
      confirm: true,
      execGh,
    });
    assert.equal(entry.id, 'abc123def');
    assert.equal(entry.public, false);
    const body = JSON.parse(calls[0].stdin);
    assert.equal(body.public, false);
    assert.equal(body.files['summary.md'].content.includes('sk-ant-secret1234567890abcdef'), false);
    assert.equal(share.listShares(dataDir).length, 1);

    const wd = await share.withdrawShare('abc123def', { dataDir, execGh });
    assert.equal(wd.withdrawn, true);
    assert.deepEqual(calls[1].args, ['api', '--method', 'DELETE', 'gists/abc123def']);
    assert.equal(share.listShares(dataDir).length, 0);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
