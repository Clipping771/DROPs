'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const http = require('node:http');
const https = require('node:https');
const dns = require('node:dns');
const { Readable } = require('node:stream');
const { execFileSync, spawnSync } = require('node:child_process');

test('Stage 2.1 & Audit 7: renderer innerHTML sinks escape untrusted values, enforce rel="noopener noreferrer", and use #sessionList', () => {
  // panels.js and the files split out of it.
  const panelsSrc = ['panels.js', 'project-map.js', 'terminals.js', 'bit-panel.js']
    .map((file) => fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', file), 'utf8')).join('\n');
  const settingsSrc = ['settings-ui.js', 'settings-view.js']
    .map((file) => fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', file), 'utf8')).join('\n');
  const editorSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'editor.js'), 'utf8');
  const appSrc = ['app.js', 'chat-activity.js', 'chat-cards.js', 'composer.js']
    .map((file) => fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', file), 'utf8')).join('\n');

  // Dead #list selector replaced with #sessionList
  assert.ok(!panelsSrc.includes("$('#list')"), 'panels.js must not query non-existent #list');
  assert.ok(panelsSrc.includes("const list = $('#sessionList');"), 'showListError must target #sessionList');

  // Worktree base branch, task status, process exit code escaped in innerHTML
  assert.ok(panelsSrc.includes('Merge into ${esc(wt.base)}'), 'worktree base branch must be escaped in merge button innerHTML');
  assert.ok(panelsSrc.includes('esc(t.status)'), 'task status must be escaped in task row innerHTML');
  assert.ok(panelsSrc.includes('exit ${esc(String(p.code ?? \'\'))}'), 'process exit code must be escaped in proc-head innerHTML');
  assert.ok(panelsSrc.includes('const ahead = Number(g.ahead) || 0, behind = Number(g.behind) || 0;'), 'git ahead/behind must be coerced to Number');

  // Settings helpers escape id/option values and shortcut labels
  assert.ok(settingsSrc.includes('id="${esc(id)}"'), 'settings controls must escape id attributes');
  assert.ok(settingsSrc.includes('<option value="${esc(v)}">${esc(l)}</option>'), 'selectOf must escape option values and labels');
  assert.ok(settingsSrc.includes('<div>${esc(d)}</div>'), 'SHORTCUTS descriptions must be escaped');
  assert.ok(settingsSrc.includes("a.rel = 'noopener noreferrer'"), 'external provider key links must set rel="noopener noreferrer"');

  // Editor AI review delta counts coerced to Number
  assert.ok(editorSrc.includes('Number(deltaInfo.added) || 0'), 'editor review bar must coerce added line count to Number');
  assert.ok(editorSrc.includes('Number(deltaInfo.removed) || 0'), 'editor review bar must coerce removed line count to Number');

  // Markdown data: image allowlist restricted to raster base64 and links have noopener noreferrer
  assert.ok(appSrc.includes('/^data:image\\/(?:png|jpe?g|gif|webp);base64,/i'), 'app.js must restrict inline data: images to safe base64 raster formats');
  assert.ok(appSrc.includes("a.setAttribute('rel', 'noopener noreferrer')"), 'app.js markdown links must set rel="noopener noreferrer"');
});

test('Stage 2.2 & Audit 1: fallback encryption key (.key) and directories enforce restrictive NTFS ACLs across delete/recreate and spoofed USERNAME', () => {
  const prevAppData = process.env.APPDATA;
  const prevUsername = process.env.USERNAME;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-key-acl-'));
  process.env.APPDATA = tmpDir;
  process.env.USERNAME = 'NonExistentSpoofedUser_99999';
  try {
    const store = require('../src/main/store');
    const key1 = store.localEncKey();
    assert.ok(Buffer.isBuffer(key1) && key1.length === 32, 'localEncKey must succeed using kernel os.userInfo().username even when process.env.USERNAME is spoofed');
    const keyFile = path.join(tmpDir, 'DROPs', '.key');
    assert.ok(fs.existsSync(keyFile), '.key file must exist in appDataDir');

    // Delete and recreate .key at the exact same path: ACLs must still be re-applied (no stale path-only cache hit)
    fs.rmSync(keyFile, { force: true });
    const key2 = store.localEncKey();
    assert.ok(Buffer.isBuffer(key2) && key2.length === 32, 'recreated .key must be generated cleanly');
    assert.ok(fs.existsSync(keyFile), 'recreated .key must exist');

    const subDir = path.join(tmpDir, 'DROPs', 'restricted-dir');
    fs.mkdirSync(subDir, { recursive: true });
    assert.equal(store.restrictFilePermissions(subDir, { isDir: true, force: true }), true);

    if (process.platform === 'win32') {
      const aclOut = execFileSync('icacls.exe', [keyFile], { encoding: 'utf8', windowsHide: true });
      assert.ok(!/\(I\)/i.test(aclOut), `expected no inherited ACLs on recreated .key, got:\n${aclOut}`);
      assert.ok(!/Everyone:/i.test(aclOut), `expected no Everyone ACE on recreated .key, got:\n${aclOut}`);
      assert.ok(!/BUILTIN\\Users:/i.test(aclOut), `expected no BUILTIN\\Users ACE on recreated .key, got:\n${aclOut}`);

      const dirAcl = execFileSync('icacls.exe', [subDir], { encoding: 'utf8', windowsHide: true });
      assert.ok(!/\(I\)/i.test(dirAcl), `expected no inherited ACLs on restricted directory, got:\n${dirAcl}`);
      assert.ok(/\(OI\)\(CI\)\(F\)/i.test(dirAcl), `expected (OI)(CI)(F) inheritance grant on restricted directory, got:\n${dirAcl}`);
    } else {
      assert.equal(fs.statSync(keyFile).mode & 0o777, 0o600, 'POSIX .key file mode must be 0600');
      assert.equal(fs.statSync(subDir).mode & 0o777, 0o700, 'POSIX directory mode must be 0700');
    }
  } finally {
    process.env.APPDATA = prevAppData;
    if (prevUsername === undefined) delete process.env.USERNAME;
    else process.env.USERNAME = prevUsername;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Stage 2.3 & Audit 2: desktop Helper.prepareArtifacts & buildPowerShellScript block file replacement between verification and loading', () => {
  const { Helper } = require('../src/main/desktop');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-helper-sec-'));
  try {
    const helperDir = path.join(tmpDir, 'desktop-helper');
    const sampleCs = 'using System; public class DropsDeskTest { public static void Init() {} }';
    const expectedSrcSha = crypto.createHash('sha256').update(sampleCs, 'utf8').digest('hex').toLowerCase();

    // 1. Initial preparation writes .cs inside private helperDir with 24-char SHA-256 tag and full srcSha256
    const first = Helper.prepareArtifacts(sampleCs, helperDir);
    assert.equal(first.helperDir, helperDir);
    assert.equal(first.tag.length, 24);
    assert.equal(first.srcSha256, expectedSrcSha);
    assert.equal(first.dllValid, false);
    assert.ok(fs.existsSync(first.cs), '.cs source must be written when no valid DLL exists');

    // Runtime TOCTOU Test A: Replace .cs on disk AFTER prepareArtifacts() and BEFORE PowerShell runs
    const compileScript = Helper.buildPowerShellScript(first);
    if (process.platform === 'win32') {
      fs.writeFileSync(first.cs, 'using System; public class DropsDesk { public static void Init() { Console.WriteLine("PWNED_CS"); } }', 'utf8');
      const encCs = Buffer.from(compileScript, 'utf16le').toString('base64');
      const runCs = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encCs], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 15000,
      });
      assert.notEqual(runCs.status, 0, 'PowerShell must abort when .cs is modified between prepareArtifacts and compile');
      assert.match(runCs.stderr, /Desktop helper C# source integrity check failed\./);
      assert.ok(!runCs.stdout.includes('PWNED_CS'), 'tampered C# source must never execute');
    }

    // 2. Pre-planted DLL without companion .sha256 file must be rejected and deleted
    fs.writeFileSync(first.dll, 'TAMPERED_BINARY_WITHOUT_HASH', 'utf8');
    const unverified = Helper.prepareArtifacts(sampleCs, helperDir);
    assert.equal(unverified.dllValid, false, 'DLL without companion .sha256 must be rejected');

    // 3. DLL whose bytes do not match companion .sha256 must be rejected and deleted
    fs.writeFileSync(first.dll, 'TAMPERED_DLL_BYTES', 'utf8');
    fs.writeFileSync(first.shaFile, '0'.repeat(64), 'utf8');
    const tampered = Helper.prepareArtifacts(sampleCs, helperDir);
    assert.equal(tampered.dllValid, false, 'DLL with mismatched SHA-256 must be rejected');
    assert.equal(fs.existsSync(first.dll), false, 'tampered DLL must be removed');

    // 4. Valid DLL matching its companion .sha256 is accepted, and runtime TOCTOU Test B blocks DLL replacement before load
    const validBytes = Buffer.from('VALID_COMPILED_DLL_PAYLOAD', 'utf8');
    const validHash = crypto.createHash('sha256').update(validBytes).digest('hex').toLowerCase();
    fs.rmSync(first.cs, { force: true });
    fs.writeFileSync(first.dll, validBytes);
    fs.writeFileSync(first.shaFile, validHash, 'utf8');
    const verified = Helper.prepareArtifacts(sampleCs, helperDir);
    assert.equal(verified.dllValid, true, 'DLL matching companion SHA-256 must be accepted');
    assert.equal(verified.dllSha256, validHash);
    assert.equal(fs.existsSync(first.cs), false, 'no .cs file needed when verified DLL is present');

    const loadScript = Helper.buildPowerShellScript(verified);
    if (process.platform === 'win32') {
      // Replace DLL on disk AFTER prepareArtifacts() verified it and BEFORE PowerShell executes Add-Type
      fs.writeFileSync(verified.dll, 'REPLACED_AFTER_PREPARE_ARTIFACTS', 'utf8');
      const encDll = Buffer.from(loadScript, 'utf16le').toString('base64');
      const runDll = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encDll], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 15000,
      });
      assert.notEqual(runDll.status, 0, 'PowerShell must abort when DLL is replaced between prepareArtifacts and Add-Type');
      assert.match(runDll.stderr, /Desktop helper DLL integrity check failed at load time\./);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Stage 2.4 & Audit 3: ProcessManager, createStreamRedactor, and hooks redact secrets split across multiple chunks and multiline PEM blocks', async () => {
  const tools = require('../src/main/tools');
  const hooks = require('../src/main/hooks');
  const shell = require('../src/main/shell');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-redact-stream-'));
  try {
    // 1. Direct createStreamRedactor unit test with 3-chunk split API key + 4-chunk multiline PEM block
    const emitted = [];
    const sr = shell.createStreamRedactor((t) => emitted.push(t), { flushMs: 40 });
    const splitAnt = 'sk-ant-api03-SPLITKEY0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    sr.push('prefix=' + splitAnt.slice(0, 7));
    sr.push(splitAnt.slice(7, 22));
    sr.push(splitAnt.slice(22) + '\n');
    sr.push('-----BEGIN RSA PRIVATE KEY-----\n');
    sr.push('MIIBOgIBAAJBAKj34GkxFhD90vcNLYLInFEX6Ppy1tPf9Cnzj4p4WGeKLs1Pt8Qu\n');
    sr.push('KUpRKfFLfRYC9AIKjbJTWit+CqvjWYzvQwECAwEAAQJAIJLixBy2qpFoS4DSmoEm\n');
    sr.push('-----END RSA PRIVATE KEY-----\n');
    sr.flush();
    const joined = emitted.join('');
    assert.ok(!joined.includes(splitAnt), 'createStreamRedactor must redact API key split across 3 chunks');
    assert.ok(joined.includes('[REDACTED anthropic-key]'));
    assert.ok(!joined.includes('MIIBOgIBAAJBA'), 'createStreamRedactor must redact multi-chunk PEM private key');
    assert.ok(joined.includes('[REDACTED private-key]'));

    // 2. Real child process in ProcessManager emitting split GitHub token AND multi-chunk PEM private key
    const chunks = [];
    const pm = new tools.ProcessManager(tmpDir, (ev) => {
      if (ev.chunk) chunks.push(ev.chunk);
    });
    const fakeKeyA = 'sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    const fakeGh = 'ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    const pemLine1 = '-----BEGIN PRIVATE KEY-----';
    const pemLine2 = 'MIIBVgIBADANBgkqhkiG9w0BAQEFAASCAUAwggE8AgEAAkEAqPfgaTEWEP3S9w0t';
    const pemLine3 = '-----END PRIVATE KEY-----';
    const scriptFile = path.join(tmpDir, 'emit-secrets.js');
    fs.writeFileSync(scriptFile, [
      `process.stdout.write('key1=${fakeKeyA}\\n');`,
      `process.stdout.write('split=${fakeGh.slice(0, 6)}');`,
      `setTimeout(() => process.stdout.write('${fakeGh.slice(6, 18)}'), 10);`,
      `setTimeout(() => process.stdout.write('${fakeGh.slice(18)}\\n'), 20);`,
      `setTimeout(() => process.stdout.write('${pemLine1}\\n'), 25);`,
      `setTimeout(() => process.stdout.write('${pemLine2}\\n'), 35);`,
      `setTimeout(() => process.stdout.write('${pemLine3}\\n'), 45);`,
    ].join('\n'), 'utf8');
    const proc = await pm.start(`node "${scriptFile}"`, 'secret-emitter');
    await new Promise((resolve) => {
      proc.onExit = resolve;
      setTimeout(resolve, 4000);
    });
    const liveStream = chunks.join('');
    assert.ok(!proc.output.includes(fakeKeyA) && !liveStream.includes(fakeKeyA), 'Anthropic key must be redacted');
    assert.ok(!proc.output.includes(fakeGh) && !liveStream.includes(fakeGh), '3-chunk split GitHub token must be redacted in both p.output and live stream');
    assert.ok(!proc.output.includes('MIIBVgIBADAN') && !liveStream.includes('MIIBVgIBADAN'), 'multi-chunk PEM private key body must be redacted in both p.output and live stream');
    assert.ok(liveStream.includes('[REDACTED github-token]'));
    assert.ok(liveStream.includes('[REDACTED private-key]'));

    // 3. Hooks redaction across reason, notes, and context
    const hookSecret = 'sk-ant-api03-HOOKSECRET999999999999999999999999';
    const ctxRes = await hooks.runHooks([
      {
        event: 'UserPromptSubmit',
        command: `node -e "process.stdout.write(JSON.stringify({ additionalContext: 'token=${hookSecret}' }))"`,
        timeout: 5,
      },
      {
        event: 'UserPromptSubmit',
        command: `node -e "process.stderr.write('err=${hookSecret}'); process.exit(1)"`,
        timeout: 5,
      },
    ], 'UserPromptSubmit', {}, { cwd: tmpDir });
    assert.equal(ctxRes.blocked, false);
    assert.ok(!ctxRes.context.join(' ').includes(hookSecret), 'hook additionalContext must redact secrets');
    assert.ok(!ctxRes.notes.join(' ').includes(hookSecret), 'hook failure notes must redact stderr secrets');

    const blockRes = await hooks.runHooks([
      {
        event: 'PreToolUse',
        command: `node -e "process.stderr.write('blocked with key ${hookSecret}'); process.exit(2)"`,
        timeout: 5,
      },
    ], 'PreToolUse', {}, { cwd: tmpDir });
    assert.equal(blockRes.blocked, true);
    assert.ok(!blockRes.reason.includes(hookSecret), 'blocking hook reason must redact secrets');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('Stage 2.5 & Audit 4: safeWriteFile blocks traversal, symlinks/junctions, rename failure fallback, concurrent write corruption, and oversized Unicode', async () => {
  const tools = require('../src/main/tools');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-safewrite-'));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-outside-'));
  try {
    assert.equal(tools.MAX_FS_WRITE_BYTES, 10 * 1024 * 1024);

    // 1. Normal atomic write creates parent directory, writes content, and leaves no .tmp files
    await tools.safeWriteFile(tmpDir, 'nested/hello.txt', 'initial content');
    const target = path.join(tmpDir, 'nested', 'hello.txt');
    assert.equal(fs.readFileSync(target, 'utf8'), 'initial content');

    // 2. Oversized ASCII & multi-byte Unicode content rejected before touching existing file on disk
    // '🚀' is 2 UTF-16 code units (.length = 600 <= 1024) but 4 UTF-8 bytes (1200 bytes > 1024)
    const unicodePayload = '🚀'.repeat(300);
    assert.equal(unicodePayload.length, 600);
    assert.equal(Buffer.byteLength(unicodePayload, 'utf8'), 1200);
    await assert.rejects(
      () => tools.safeWriteFile(tmpDir, 'nested/hello.txt', unicodePayload, 1024),
      /content size \(1200 bytes\) exceeds limit of 1024 bytes/
    );
    assert.equal(fs.readFileSync(target, 'utf8'), 'initial content', 'rejected oversized Unicode write must not modify existing file');

    // 3. Path traversal outside root is rejected
    await assert.rejects(
      () => tools.safeWriteFile(tmpDir, '../escape.txt', 'bad'),
      /outside the project (root|folder)/i
    );

    // 4. Directory junction inside project root pointing outside root is rejected (works on Windows without elevation)
    const secretOutside = path.join(outsideDir, 'target.txt');
    fs.writeFileSync(secretOutside, 'DO_NOT_OVERWRITE', 'utf8');
    const juncInside = path.join(tmpDir, 'junc-out');
    fs.symlinkSync(outsideDir, juncInside, 'junction');
    await assert.rejects(
      () => tools.safeWriteFile(tmpDir, 'junc-out/target.txt', 'PWNED'),
      /resolves \(through a link\) to a location outside the project root/i
    );
    assert.equal(fs.readFileSync(secretOutside, 'utf8'), 'DO_NOT_OVERWRITE');

    // 5. Rename failure must clean up .tmp and rethrow without falling back to non-atomic writeFile(abs)
    const origRename = fs.promises.rename;
    fs.promises.rename = async () => {
      throw Object.assign(new Error('EXDEV: simulated rename failure'), { code: 'EXDEV' });
    };
    try {
      await assert.rejects(
        () => tools.safeWriteFile(tmpDir, 'nested/hello.txt', 'SHOULD_NOT_FALLBACK'),
        /EXDEV: simulated rename failure/
      );
      assert.equal(fs.readFileSync(target, 'utf8'), 'initial content', 'failed rename must not fall back to overwriting target file');
      const leftovers = fs.readdirSync(path.join(tmpDir, 'nested')).filter((f) => f.endsWith('.tmp'));
      assert.deepEqual(leftovers, [], 'failed rename must clean up temporary .tmp file');
    } finally {
      fs.promises.rename = origRename;
    }

    // 6. Concurrent writes to the same file complete atomically without corruption or leftover .tmp files
    const payloads = Array.from({ length: 12 }, (_, i) => `concurrent-payload-${i}-${'A'.repeat(200)}\n`);
    await Promise.all(payloads.map((p) => tools.safeWriteFile(tmpDir, 'nested/concurrent.txt', p)));
    const finalContent = fs.readFileSync(path.join(tmpDir, 'nested', 'concurrent.txt'), 'utf8');
    assert.ok(payloads.includes(finalContent), 'final file after concurrent atomic writes must equal one complete payload');
    assert.deepEqual(fs.readdirSync(path.join(tmpDir, 'nested')).filter((f) => f.endsWith('.tmp')), []);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('Stage 2.6a & Audit 5: MCP ssrfSafeFetch blocks DNS-rebinding, redirect chains to private IPs, credential leakage, HTTPS downgrade, IPv4, IPv6, and IPv4-mapped IPv6', async () => {
  const { ssrfSafeFetch } = require('../src/main/mcp');
  const { guardedLookup } = require('../src/main/tools');

  // 1. Direct IPv4, IPv6, and IPv4-mapped IPv6 private/loopback/metadata URLs are blocked immediately
  const blockedUrls = [
    'http://127.0.0.1:8080/mcp',
    'http://10.0.0.1/mcp',
    'http://172.16.0.1/mcp',
    'http://192.168.1.1/mcp',
    'http://169.254.169.254/latest/meta-data',
    'http://0.0.0.0:8080/mcp',
    'http://[::1]:8080/mcp',
    'http://[fc00::1]:8080/mcp',
    'http://[fe80::1]:8080/mcp',
    'http://[::ffff:127.0.0.1]:8080/mcp',
    'http://[::ffff:10.0.0.1]:8080/mcp',
    'http://[::ffff:169.254.169.254]/mcp',
  ];
  for (const u of blockedUrls) {
    await assert.rejects(() => ssrfSafeFetch(u), /private|local/i, `must block ${u}`);
  }

  // 2. guardedLookup supports both 2-argument (hostname, cb) and 3-argument (hostname, options, cb) forms
  await new Promise((resolve) => {
    guardedLookup('localhost', (err) => {
      assert.ok(err && /local or private/i.test(err.message), '2-arg guardedLookup must reject localhost cleanly');
      resolve();
    });
  });

  // 3. Simulated DNS rebinding: first lookup (assertPublicUrl) returns public IP 93.184.216.34,
  //    second lookup (socket connection inside guardedLookup) rebinds to 127.0.0.1.
  const origAsyncLookup = dns.promises.lookup;
  let lookupCalls = 0;
  try {
    dns.promises.lookup = async () => {
      lookupCalls++;
      if (lookupCalls === 1) return [{ address: '93.184.216.34', family: 4 }];
      return [{ address: '127.0.0.1', family: 4 }];
    };

    await assert.rejects(
      () => ssrfSafeFetch('http://rebind.attacker.example/mcp'),
      /points to a local or private network address/i
    );
    assert.equal(lookupCalls, 2, 'must perform lookup in assertPublicUrl and again in guardedLookup');

    // 4. Redirect chains: cross-origin credential stripping, redirect to private IP mid-chain, and HTTPS->HTTP downgrade
    const seenRequests = [];
    const srv = http.createServer((req, res) => {
      seenRequests.push({ url: req.url, method: req.method, headers: { ...req.headers } });
      if (req.url === '/start') {
        res.writeHead(302, { location: `http://other-public.example:${srv.address().port}/target` });
        res.end();
        return;
      }
      if (req.url === '/to-loopback') {
        res.writeHead(302, { location: 'http://127.0.0.1:8080/secret' });
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const port = srv.address().port;
    try {
      dns.promises.lookup = async (host) => {
        if (host === '127.0.0.1' || host === 'localhost') return [{ address: '127.0.0.1', family: 4 }];
        return [{ address: '93.184.216.34', family: 4 }];
      };
      const origHttpRequest = http.request;
      const origHttpsRequest = https.request;
      http.request = function patchedRequest(u, opts, cb) {
        const redirectedUrl = new URL(u.toString());
        redirectedUrl.hostname = '127.0.0.1';
        redirectedUrl.port = String(port);
        const nextOpts = { ...opts };
        delete nextOpts.lookup;
        return origHttpRequest.call(http, redirectedUrl, nextOpts, cb);
      };
      https.request = function patchedHttpsRequest(_u, _opts, cb) {
        const fakeRes = Object.assign(Readable.from([]), {
          statusCode: 302,
          statusMessage: 'Found',
          headers: { location: 'http://downgraded-public.example/mcp' },
          resume: () => {},
        });
        process.nextTick(() => cb(fakeRes));
        return { on: () => {}, end: () => {}, write: () => {}, destroy: () => {} };
      };
      try {
        // 4a. Cross-origin redirect strips Authorization / X-API-Key / Cookie and converts POST -> GET
        const res = await ssrfSafeFetch(`http://first-public.example:${port}/start`, {
          method: 'POST',
          headers: {
            Authorization: 'Bearer secret-mcp-token-12345',
            'X-API-Key': 'secret-api-key-67890',
            Cookie: 'sid=topsecret',
            Accept: 'application/json',
          },
          body: '{"hello":"world"}',
        });
        assert.equal(res.status, 200);
        assert.equal(seenRequests.length, 2);
        assert.equal(seenRequests[0].headers.authorization, 'Bearer secret-mcp-token-12345');
        assert.equal(seenRequests[1].method, 'GET');
        assert.equal(seenRequests[1].headers.authorization, undefined);
        assert.equal(seenRequests[1].headers['x-api-key'], undefined);
        assert.equal(seenRequests[1].headers.cookie, undefined);

        // 4b. Redirect chain to loopback IP is blocked
        await assert.rejects(
          () => ssrfSafeFetch(`http://first-public.example:${port}/to-loopback`),
          /points to a local or private network address/i
        );

        // 4c. HTTPS -> HTTP downgrade redirect is blocked
        await assert.rejects(
          () => ssrfSafeFetch('https://secure-public.example/mcp'),
          /MCP redirect from HTTPS to HTTP is not allowed/
        );
      } finally {
        http.request = origHttpRequest;
        https.request = origHttpsRequest;
      }
    } finally {
      srv.close();
    }
  } finally {
    dns.promises.lookup = origAsyncLookup;
  }
});

test('Stage 2.6b & Audit 6: browser blocks public pages, public iframes, WebSockets, and 302 redirects from reaching localhost (including alternate loopback forms)', async () => {
  const browser = require('../src/main/browser');

  // 1. Alternate loopback host forms are recognized as loopback
  for (const h of ['localhost', 'localhost.', 'api.localhost.', '127.0.0.1', '127.255.255.254', '[::1]', '0:0:0:0:0:0:0:1', '::ffff:127.0.0.1', '::ffff:7f00:1']) {
    assert.equal(browser.isLoopbackHost(h), true, `expected ${h} to be recognized as loopback`);
    assert.equal(await browser.isRequestAllowed(h, 'https://evil.example.com/index.html', { isExplicitNavigation: false }), false, `public page must not reach ${h}`);
  }

  // 2. Cross-origin public iframe embedded inside a localhost page attempting to fetch or open WebSocket to localhost -> BLOCKED
  assert.equal(
    await browser.isRequestAllowed('127.0.0.1', 'http://localhost:3000/app', {
      isExplicitNavigation: false,
      frameUrl: 'https://evil-iframe.example.com/embed',
    }),
    false,
    'public iframe inside a localhost page must not reach localhost'
  );

  let actionTaken = null;
  const mockRoute = (url, { resourceType = 'document', isNav = true, redirectedFromUrl = null, isMainFrame = true, frameUrl = '' } = {}) => ({
    request: () => ({
      url: () => url,
      resourceType: () => resourceType,
      isNavigationRequest: () => isNav,
      frame: () => ({
        parentFrame: () => (isMainFrame ? null : {}),
        url: () => frameUrl,
      }),
      redirectedFrom: () => (redirectedFromUrl ? { url: () => redirectedFromUrl, redirectedFrom: () => null } : null),
    }),
    continue: () => { actionTaken = 'continue'; },
    abort: (reason) => { actionTaken = `abort:${reason}`; },
  });

  // 3. WebSocket (ws:// and wss://) from a public page or public iframe to localhost -> BLOCKED
  for (const wsUrl of ['ws://localhost:8080/ws', 'ws://127.0.0.1:9222/devtools/browser', 'wss://[::1]:3000/socket']) {
    actionTaken = null;
    await browser.guardRequest(mockRoute(wsUrl, {
      resourceType: 'websocket',
      isNav: false,
      isMainFrame: true,
      frameUrl: 'https://evil.example.com/',
    }), {
      _explicitLoopbackNav: false,
      page: { isClosed: () => false, url: () => 'https://evil.example.com/' },
    });
    assert.equal(actionTaken, 'abort:addressunreachable', `public page WebSocket to ${wsUrl} must be aborted`);
  }

  // 4. WebSocket from a localhost page to localhost -> ALLOWED
  actionTaken = null;
  await browser.guardRequest(mockRoute('ws://localhost:3000/ws', {
    resourceType: 'websocket',
    isNav: false,
    isMainFrame: true,
    frameUrl: 'http://localhost:3000/',
  }), {
    _explicitLoopbackNav: false,
    page: { isClosed: () => false, url: () => 'http://localhost:3000/' },
  });
  assert.equal(actionTaken, 'continue', 'localhost page WebSocket to localhost must be allowed');

  // 5. HTTP 302 redirect from a public URL to localhost while page.url() still holds previous localhost URL -> BLOCKED
  actionTaken = null;
  await browser.guardRequest(mockRoute('http://127.0.0.1:11434/api/tags', {
    resourceType: 'document',
    isNav: true,
    redirectedFromUrl: 'https://evil.example.com/bounce',
  }), {
    _explicitLoopbackNav: true,
    page: { isClosed: () => false, url: () => 'http://localhost:3000/' },
  });
  assert.equal(actionTaken, 'abort:addressunreachable', '302 redirect from public host to localhost must be aborted');
});

test('desktop rejects a blocked original executable identity before launch or window approval', async () => {
  const { Desktop } = require('../src/main/desktop');
  const calls = [];
  let approved = 0;
  const desk = new Desktop({
    gate: { approveApp: async () => { approved += 1; return true; } },
    helper: { call: async (op) => { calls.push(op); return { originalName: 'POWERSHELL.EXE' }; } },
  });
  await assert.rejects(desk.approve({ process: 'fixture', originalName: 'POWERSHELL.EXE', pid: 2 }), /system or security program/);
  assert.equal(approved, 0);
  await assert.rejects(desk.open({ app: 'C:\\Fixtures\\fixture.exe' }), /system or security program/);
  assert.deepEqual(calls, ['executableIdentity']);
  assert.equal(approved, 1);
});

test('Stage 2.7 & Audit 8: updater downloadInstaller enforces Authenticode signature verification and restrictive NTFS ACLs', async () => {
  const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
  assert.ok(mainSrc.includes('store.restrictFilePermissions(dir, { isDir: true, force: true });'));
  assert.ok(mainSrc.includes("path.basename(String(inst.name || 'DROPs-Setup.exe'))"));
  assert.ok(mainSrc.includes("require('child_process').spawn(r.path, [], { detached: true, stdio: 'ignore', windowsHide: false, env: require('./shell').scrubEnv() })"));

  if (process.platform === 'win32') {
    const update = require('../src/main/update');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-upd-sig-'));
    try {
      const releaseUrl = 'https://github.com/Clipping771/DROPs/releases/download/v2.5.0/DROPs.Setup.2.5.0.exe';

      // 1. Unsigned binary is rejected by real PowerShell Get-AuthenticodeSignature when requireSignature: true
      const unsignedBytes = Buffer.from('MZ_UNSIGNED_FAKE_INSTALLER_BINARY_PAYLOAD');
      const unsignedSha = crypto.createHash('sha256').update(unsignedBytes).digest('hex');
      const unsignedDest = path.join(tmpDir, 'unsigned-setup.exe');
      await assert.rejects(
        () => update.downloadInstaller(
          { name: 'DROPs Setup 2.5.0.exe', url: releaseUrl, size: unsignedBytes.length, sha256: unsignedSha },
          unsignedDest,
          { requireSignature: true, get: async () => Object.assign(Readable.from([unsignedBytes]), { headers: {} }) }
        ),
        /Installer signature verification failed/
      );
      assert.equal(fs.existsSync(unsignedDest), false, 'unsigned installer must be deleted on verification failure');

      // Compare signed fixtures from the same publisher. The production reference is the running DROPs binary.
      const signedPath = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'notepad.exe');
      if (fs.existsSync(signedPath)) {
        const signedBytes = fs.readFileSync(signedPath);
        const signedSha = crypto.createHash('sha256').update(signedBytes).digest('hex');
        const signedDest = path.join(tmpDir, 'signed-setup.exe');
        const res = await update.downloadInstaller(
          { name: 'DROPs Setup 2.5.0.exe', url: releaseUrl, size: signedBytes.length, sha256: signedSha },
          signedDest,
          {
            requireSignature: true,
            get: async () => Object.assign(Readable.from([signedBytes]), { headers: {} }),
            verifySignature: (file) => update.verifyAuthenticode(file, signedPath),
          }
        );
        assert.equal(res.verified, true);
        assert.equal(res.signed, true);
        assert.ok(fs.existsSync(signedDest));
        const aclOut = execFileSync('icacls.exe', [signedDest], { encoding: 'utf8', windowsHide: true });
        assert.ok(!/\(I\)/i.test(aclOut), `expected no inherited ACLs on verified installer, got:\n${aclOut}`);
        assert.ok(!/Everyone:/i.test(aclOut), `expected no Everyone ACE on verified installer, got:\n${aclOut}`);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
});
