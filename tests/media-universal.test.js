'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');
const os = require('os');

const { readAnyFileData, decodeTextBuffer, describeBinaryBuffer } = require('../src/main/media');

function buildZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, content } of files) {
    const nameBuf = Buffer.from(name, 'utf8');
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const comp = zlib.deflateRawSync(raw);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(8, 8); // deflate
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);

    locals.push(lh, nameBuf, comp);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);

    centrals.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + comp.length;
  }
  const cdSize = centrals.reduce((s, b) => s + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

test('readAnyFileData extracts text from docx, xlsx, pptx, and zip archives', async () => {
  const docx = buildZip([
    { name: 'word/document.xml', content: '<w:document><w:body><w:p><w:r><w:t>Hello &amp; Welcome</w:t></w:r></w:p><w:p><w:r><w:t>Second line</w:t></w:r></w:p></w:body></w:document>' },
  ]);
  const docxOut = await readAnyFileData(docx, 'report.docx');
  assert.ok(docxOut.includes('Hello & Welcome'));
  assert.ok(docxOut.includes('Second line'));

  const xlsx = buildZip([
    { name: 'xl/workbook.xml', content: '<workbook><sheets><sheet name="Sales" sheetId="1"/></sheets></workbook>' },
    { name: 'xl/sharedStrings.xml', content: '<sst><si><t>Product</t></si><si><t>Widget</t></si></sst>' },
    { name: 'xl/worksheets/sheet1.xml', content: '<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="B1"><v>42</v></c></row><row><c r="A2" t="s"><v>1</v></c><c r="B2"><v>99</v></c></row></sheetData></worksheet>' },
  ]);
  const xlsxOut = await readAnyFileData(xlsx, 'data.xlsx');
  assert.ok(xlsxOut.includes('Sheet: Sales'));
  assert.ok(xlsxOut.includes('Product\t42'));
  assert.ok(xlsxOut.includes('Widget\t99'));

  const pptx = buildZip([
    { name: 'ppt/slides/slide1.xml', content: '<p:sld><a:p><a:r><a:t>Pitch Deck</a:t></a:r></a:p></p:sld>' },
  ]);
  const pptxOut = await readAnyFileData(pptx, 'deck.pptx');
  assert.ok(pptxOut.includes('Slide 1'));
  assert.ok(pptxOut.includes('Pitch Deck'));

  const zipOut = await readAnyFileData(docx, 'bundle.zip');
  assert.ok(zipOut.includes('word/document.xml'));
});

test('decodeTextBuffer supports UTF-16LE/BE BOM and describeBinaryBuffer identifies magic headers', () => {
  const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Hello UTF16', 'utf16le')]);
  assert.equal(decodeTextBuffer(le), 'Hello UTF16');

  const beBody = Buffer.from('Hi BE', 'utf16le');
  for (let i = 0; i + 1 < beBody.length; i += 2) {
    const tmp = beBody[i]; beBody[i] = beBody[i + 1]; beBody[i + 1] = tmp;
  }
  const be = Buffer.concat([Buffer.from([0xfe, 0xff]), beBody]);
  assert.equal(decodeTextBuffer(be), 'Hi BE');

  const sqlite = Buffer.concat([Buffer.from('SQLite format 3\0users_table'), Buffer.alloc(16)]);
  const desc = describeBinaryBuffer(sqlite, 'app.db');
  assert.ok(desc.includes('SQLite 3 database'));
  assert.ok(desc.includes('users_table'));
});

test('E6: generate_image supports OpenAI and local OpenAI-compatible providers', async () => {
  const { AgentSession } = require('../src/main/agent');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-e6-img-'));
  const realFetch = globalThis.fetch;
  const requests = [];
  const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), headers: init?.headers || {}, body: init?.body ? JSON.parse(init.body) : null });
    return {
      ok: true,
      status: 200,
      json: async () => ({ data: [{ b64_json: pngBytes.toString('base64') }] }),
    };
  };
  const session = new AgentSession(
    { id: 'e6', title: 'E6', mode: 'yolo', projectDir: tmpDir, messages: [], turns: [], usage: { input: 0, output: 0, cost: 0 } },
    {
      send: () => {},
      save: () => {},
      getSettings: () => ({ customBaseUrl: 'http://127.0.0.1:8188/v1' }),
      getProviderKey: (id) => (id === 'openai' ? 'sk-openai-test' : ''),
    },
  );
  try {
    const r1 = await session.runGenerateImage({ id: 'u1', input: { prompt: 'blue drop', path: 'out/openai.png', provider: 'openai', aspect_ratio: '16:9' } }, {}, {});
    assert.equal(r1.is_error, undefined);
    assert.match(r1.content, /openai/);
    assert.equal(requests[0].url, 'https://api.openai.com/v1/images/generations');
    assert.equal(requests[0].body.size, '1536x1024');
    assert.equal(fs.existsSync(path.join(tmpDir, 'out/openai.png')), true);

    const r2 = await session.runGenerateImage({ id: 'u2', input: { prompt: 'local logo', path: 'out/local.png', provider: 'local' } }, {}, {});
    assert.equal(r2.is_error, undefined);
    assert.match(r2.content, /local/);
    assert.equal(requests[1].url, 'http://127.0.0.1:8188/v1/images/generations');
    assert.equal(fs.existsSync(path.join(tmpDir, 'out/local.png')), true);
  } finally {
    globalThis.fetch = realFetch;
    session.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('E5: readAudioVideo transcribes speech and extracts video frames', async () => {
  const { isAudioOrVideo, readAudioVideo } = require('../src/main/media');
  assert.equal(isAudioOrVideo('clip.mp4'), 'video');
  assert.equal(isAudioOrVideo('note.mp3'), 'audio');
  assert.equal(isAudioOrVideo('readme.md'), null);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-e5-av-'));
  const vidPath = path.join(tmpDir, 'demo.mp4');
  fs.writeFileSync(vidPath, Buffer.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]));
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    assert.match(String(url), /\/audio\/transcriptions$/);
    return { ok: true, status: 200, json: async () => ({ text: 'Hello from video speech.' }) };
  };
  const execCmd = async (cmd, args) => {
    if (cmd === 'ffprobe') {
      return { ok: true, stdout: JSON.stringify({ format: { duration: '8.5' }, streams: [{ codec_type: 'video', width: 1280, height: 720 }] }), stderr: '' };
    }
    if (cmd === 'ffmpeg') {
      const pattern = args[args.length - 1];
      const outDir = path.dirname(pattern);
      fs.writeFileSync(path.join(outDir, 'frame-01.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
      fs.writeFileSync(path.join(outDir, 'frame-02.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
      return { ok: true, stdout: '', stderr: '' };
    }
    return { ok: false, stdout: '', stderr: '' };
  };
  try {
    const res = await readAudioVideo(vidPath, 'demo.mp4', { execCmd, openaiKey: 'sk-test' });
    assert.equal(typeof res, 'object');
    assert.match(res.text, /Duration: 8\.5s/);
    assert.match(res.text, /Resolution: 1280x720/);
    assert.match(res.text, /Extracted 2 video frame\(s\)/);
    assert.match(res.text, /Hello from video speech\./);
    assert.equal(res.images.length, 2);
    assert.equal(res.images[0].source.media_type, 'image/jpeg');
  } finally {
    globalThis.fetch = realFetch;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('E3: transcribeAudioBuffer supports local whisper CLI with Bangla language', async () => {
  const { transcribeAudioBuffer } = require('../src/main/media');
  const seenArgs = [];
  const execCmd = async (cmd, args) => {
    seenArgs.push({ cmd, args });
    if (cmd === 'whisper') {
      const outDir = args[args.indexOf('--output_dir') + 1];
      fs.writeFileSync(path.join(outDir, 'voice.txt'), 'হ্যালো, এটা বাংলা টেস্ট।', 'utf8');
      return { ok: true, stdout: '', stderr: '' };
    }
    return { ok: false, stdout: '', stderr: '' };
  };
  const res = await transcribeAudioBuffer(Buffer.from([1, 2, 3, 4]), { lang: 'bn-BD', mimeType: 'audio/webm', execCmd });
  assert.equal(res.ok, true);
  assert.equal(res.engine, 'whisper-local');
  assert.equal(res.text, 'হ্যালো, এটা বাংলা টেস্ট।');
  assert.equal(seenArgs[0].cmd, 'whisper');
  assert.ok(seenArgs[0].args.includes('--language'));
  assert.equal(seenArgs[0].args[seenArgs[0].args.indexOf('--language') + 1], 'bn');
});

test('speaking to DROPs needs no key and no installed whisper: the free reader hears it', async () => {
  const { transcribeAudioBuffer } = require('../src/main/media'), used = [];
  let args = []; const execCmd = async (cmd, a) => { used.push(cmd); args = a; return cmd === 'uv' ? { ok: true, stdout: `DROPS:${JSON.stringify({ seconds: 2, sound: true, heard: true, language: 'bn', lines: [[0, 'গেম'], [1, 'বানাও']] })}\n` } : { ok: false, stdout: '' }; };
  const r = await transcribeAudioBuffer(Buffer.from([1, 2, 3, 4]), { lang: 'en-US', mimeType: 'audio/webm', execCmd });
  assert.deepEqual(used, ['whisper', 'uv']); assert.equal(r.ok, true); assert.equal(r.text, 'গেম বানাও'); assert.equal(r.engine, 'free-local'); assert.equal(args.at(-1), '');
  // "লগইন পেজের রঙ নীল করে দাও" was taken for Nepali (26 %, Bangla 10 %): what the user writes decides between languages that sound alike.
  for (const said of [['gari ta thik koro ar rasta te manush dao'], ['রাস্তাটা ঠিক করো']]) { await transcribeAudioBuffer(Buffer.from([1]), { lang: 'en-US', said, execCmd }); assert.equal(args.at(-1), 'bn', said[0]); }
  await transcribeAudioBuffer(Buffer.from([1]), { lang: 'en-US', said: ['make the road wider'], execCmd }); assert.equal(args.at(-1), '');
  await transcribeAudioBuffer(Buffer.from([1]), { lang: 'bn-BD', execCmd }); assert.equal(args.at(-1), 'bn');
});

test('Bangla that was heard is written in Bangla letters, never in Hindi ones', { skip: !['python', 'python3'].some((p) => { try { return require('node:child_process').spawnSync(p, ['--version']).status === 0; } catch { return false; } }) }, () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/main/hear-see.py'), 'utf8').replace(/\r/g, ''), fn = src.match(/^def bangla_letters[\s\S]*?\n\n/m)?.[0];
  assert.ok(fn, 'the letters are changed in one place');
  const run = (py) => require('node:child_process').spawnSync(py, ['-c', `${fn}\nprint(ascii(bangla_letters("\\u0906\\u092e\\u0940 \\u0926\\u094d\\u0930\\u094b\\u092a OK \\u0935")))`], { encoding: 'utf8' });
  const r = [run('python'), run('python3')].find((x) => x.status === 0);
  const [said] = r.stdout.trim().split(/\r?\n/).map((l) => JSON.parse(l.replace(/^'|'$/g, '"')));
  assert.equal(said, 'আমী দ্রোপ OK ব');
});

// Windows has no Bangla voice: the button read nothing and still said that it had finished.
test('a Bangla answer is read aloud by the free voice on this computer', async () => {
  const { speakAloud, plainSpeech } = require('../src/main/speak'); let args = [], text = '';
  const execCmd = async (cmd, a) => { args = [cmd, ...a]; const at = a.findIndex((x) => x.endsWith('speak.py')); text = fs.readFileSync(a[at + 1], 'utf8'); fs.writeFileSync(a[at + 2], 'RIFFsound'); return { ok: true, stdout: 'DROPS:ok\n' }; };
  const r = await speakAloud('## কাজ শেষ\n\n- **গাড়ি** ঠিক আছে, দেখুন [এখানে](https://a.b/c) `src/car.js`\n\n```js\nlet a = 1;\n```', { execCmd });
  assert.equal(r.ok, true); assert.equal(Buffer.from(r.base64, 'base64').toString(), 'RIFFsound'); assert.equal(args[0], 'uv'); assert.ok(args.includes('piper-tts'));
  assert.match(text, /কাজ শেষ[\s\S]*গাড়ি ঠিক আছে, দেখুন এখানে src\/car\.js/); assert.doesNotMatch(text, /[*#`]|https|let a/);
  assert.ok(!args.some((a) => a.includes('গাড়ি')), 'the words travel in a file, not in the command');
  assert.ok(plainSpeech('ক'.repeat(9000)).length <= 4000);
  const none = await speakAloud('কাজ শেষ', { execCmd: async () => ({ ok: false, stdout: '' }) }); assert.equal(none.ok, false); assert.match(none.error, /uv/);
  assert.equal((await speakAloud('```js\nx\n```', { execCmd })).ok, false, 'nothing to say');
});
