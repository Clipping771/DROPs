// Word, Excel and PDF files made by write_file from Markdown: real formats, read back with DROPs' own readers.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tools = require('../src/main/tools');
const media = require('../src/main/media');
const documents = require('../src/main/documents');
const { AgentSession } = require('../src/main/agent');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const part = (buf, name) => { const { entries, readEntry } = media.parseZipEntries(buf); const e = entries.find((x) => x.name === name); return e ? readEntry(e).toString('utf8') : ''; };
function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-docs-'));
  const ctx = { root, readFiles: new Map(), snapshot: async () => {}, onChange: () => {} };
  const write = async (file, content) => (await tools.prepare(ctx, 'write_file', { path: file, content })).run();
  return { root, ctx, write, bytes: (file) => fs.readFileSync(path.join(root, file)) };
}

test('a .docx is a real Word file: headings, lists, a table, links, Bangla and the project\'s own picture', async () => {
  const p = project();
  fs.mkdirSync(path.join(p.root, 'docs'));
  fs.writeFileSync(path.join(p.root, 'docs', 'logo.png'), PNG);
  const said = await p.write('docs/report.docx', '# Report & <plan>\n\nDate: today\nMot **বিক্রি** [site](https://example.com)\n\n3. three\n4. four\n   - inside\n\n| A | B |\n|---|--:|\n| x | 12 |\n\n![logo](logo.png) ![far](https://example.com/x.png)\n\n- [x] done');
  assert.match(said, /Created docs\/report\.docx, a real docx file .*1 heading, 1 table, 1 picture/);
  assert.match(said, /https:\/\/example\.com\/x\.png" left out/, 'nothing is fetched from the internet');
  const buf = p.bytes('docs/report.docx'), doc = part(buf, 'word/document.xml');
  const text = await media.readAnyFileData(buf, 'report.docx');
  for (const words of ['Report & <plan>', 'বিক্রি', 'inside', '☑ done']) assert.ok(text.includes(words), words);
  assert.match(text, /x\s+12/);
  assert.match(text, /Date: today\nMot /, 'a new line stays a new line');
  assert.match(doc, /w:val="Title"/);
  assert.match(part(buf, 'word/numbering.xml'), /<w:start w:val="3"\/>/, 'a list keeps the number it starts with');
  assert.match(part(buf, 'word/_rels/document.xml.rels'), /Target="https:\/\/example\.com" TargetMode="External"/);
  assert.ok(media.parseZipEntries(buf).entries.some((e) => e.name === 'word/media/image1.png'));
});

test('a .xlsx has a sheet per table, real numbers, days and formulas, and leaves phone numbers alone', async () => {
  const p = project();
  const said = await p.write('sales.xlsx', '# Sales\n| Day | Phone | Price | Count | Sum |\n|---|---|--:|--:|--:|\n| 2026-12-01 | 01711000000 | ৳1,200.50 | 3 | =C2*D2 |\n\n## Costs: [old]/new\n| What | Share |\n|---|---|\n| Rent | 12.5% |\n| **All** | =SUM(B2:B2) |');
  assert.match(said, /sheets: Sales \(1 rows\), Costs.* \(2 rows\); 2 formulas/);
  const buf = p.bytes('sales.xlsx'), one = part(buf, 'xl/worksheets/sheet1.xml'), two = part(buf, 'xl/worksheets/sheet2.xml');
  assert.match(one, /<v>46357<\/v>/, 'a day is a day Excel can count with');
  assert.match(one, /t="inlineStr"><is><t xml:space="preserve">01711000000/);
  assert.match(one, /<v>1200\.5<\/v>/);
  assert.match(one, /<f>C2\*D2<\/f>/);
  assert.match(two, /<v>0\.125<\/v>/);
  assert.doesNotMatch(part(buf, 'xl/workbook.xml').match(/<sheet [^>]*sheetId="2"[^>]*>/)[0].match(/name="([^"]*)"/)[1], /[\\/?*[\]:]/);
  await p.write('list.xlsx', 'name,note\n"Rahim, A","said ""hi"""');
  assert.match(part(p.bytes('list.xlsx'), 'xl/worksheets/sheet1.xml'), /Rahim, A.*said &quot;hi&quot;/);
  await assert.rejects(p.write('bad.xlsx', 'just words'), /needs at least one Markdown table/);
});

test('cells: what is a number and what must stay as it was written', () => {
  const kind = (s) => { const c = documents.cellOf(s); return [c.kind, c.value]; };
  assert.deepEqual(kind('1,20,000'), ['number', 120000]);
  assert.deepEqual(kind('-$5.25'), ['number', -5.25]);
  assert.deepEqual(kind('7%'), ['number', 0.07]);
  for (const s of ['007', '1234567890123456', '2026-02-31', '1.2.3', '+8801711', '5 kg', '-']) assert.deepEqual(kind(s), ['text', s]);
  for (const s of ['=WEBSERVICE("http://x")', "='[other.xlsx]S'!A1", '=cmd|\'/c calc\'!A0', '=HYPERLINK("a")']) assert.equal(documents.cellOf(s).blocked, true, s);
});

test('a .pdf is a real PDF with its text; HTML in it is only text and runs nothing', { timeout: 60_000 }, async () => {
  const p = project();
  const said = await p.write('a.pdf', '# First page\n\nHello\n\n<!-- pagebreak -->\n\n## Second\n\n<div onclick="x()">kept words</div>\n\nDear <customer name>, a List<String> and <b>bold</b>\n\n<script>document.body.textContent = "gone"</script>');
  assert.match(said, /2 pages, 2 headings/);
  assert.match(said, /HTML tags are not used/);
  const text = await media.readPdfData(Uint8Array.from(p.bytes('a.pdf')), 'a.pdf');
  for (const words of ['First page', 'Second', 'kept words', 'Dear <customer name>, a List<String> and bold']) assert.ok(text.includes(words), words);
  assert.doesNotMatch(text, /gone/);
});

test('a document from another program is never replaced, one made here can be, and text tools say what to do', async () => {
  const p = project();
  await p.write('mine.docx', '# One');
  assert.match(await p.write('mine.docx', '# Two'), /Overwrote mine\.docx/);
  fs.writeFileSync(path.join(p.root, 'theirs.docx'), 'made in another program');
  await assert.rejects(p.write('theirs.docx', '# Two'), /made or changed in another program.*theirs-new\.docx/);
  assert.equal(p.bytes('theirs.docx').toString(), 'made in another program');
  await assert.rejects(p.write('slides.ppt', '# Hi'), /\.ppt files cannot be made here/);
  await assert.rejects(tools.prepare(p.ctx, 'edit_file', { path: 'mine.docx', old_string: 'One', new_string: 'Two' }), /is a document, not text/);
  await assert.rejects(p.write('../out.docx', '# Hi'), /outside/i);
  await assert.rejects(p.write('empty.docx', '  '), /no content/);
});

test('undo brings a Word file back byte for byte, and text files stay text', async () => {
  const { keepBytes, bytesOf } = require('../src/main/checkpoint');
  assert.equal(keepBytes(Buffer.from('আমি\r\n')), 'আমি\r\n');
  const { root } = project(), file = path.join(root, 'r.docx');
  const { data: first } = await documents.build('r.docx', '# One', { resolve: (x) => x });
  assert.ok(bytesOf(keepBytes(first)).equals(first));
  const data = { id: 'd', title: 't', projectDir: root, messages: [{ role: 'user', content: 'x' }], archive: [], compactions: [], toolMeta: {}, todos: [], changes: {}, usage: {},
    turns: [{ text: 'x', msgIndex: 0, files: { [file]: keepBytes(first) }, after: { [file]: 'changed' }, at: 1 }] };
  const agent = new AgentSession(data, { send: () => {}, save: () => {}, getSettings: () => ({}), getApiKey: () => 'x', getGeminiKey: () => 'x' });
  fs.writeFileSync(file, 'changed');
  await agent.rewind(0);
  assert.ok(fs.readFileSync(file).equals(first));
  await agent.dispose();
});

test('a .pptx is a real PowerPoint file: one slide per heading, bullets, tables, project pictures, and valid OOXML parts', async () => {
  const p = project();
  fs.mkdirSync(path.join(p.root, 'slides'));
  fs.writeFileSync(path.join(p.root, 'slides', 'chart.png'), PNG);
  const md = [
    '# Intro Deck',
    '',
    'Overview **bold** text [link](https://example.com)',
    '',
    '- Point one',
    '  - Nested point',
    '',
    '## Metrics & Visuals',
    '',
    '| Metric | Value |',
    '|---|--:|',
    '| Users | 42 |',
    '',
    '![chart](chart.png) ![remote](https://example.com/nope.png)',
    '',
    '### Bangla Slide',
    '',
    '1. প্রথম ধাপ',
  ].join('\n');
  const said = await p.write('slides/deck.pptx', md);
  assert.match(said, /Created slides\/deck\.pptx, a real pptx file .*3 slides, 1 table, 1 picture/);
  assert.match(said, /https:\/\/example\.com\/nope\.png" left out/);

  const buf = p.bytes('slides/deck.pptx');
  assert.equal(documents.madeHere(buf, 'deck.pptx'), true);
  assert.match(await p.write('slides/deck.pptx', '# Updated'), /Overwrote slides\/deck\.pptx/);

  const text = await media.readAnyFileData(buf, 'deck.pptx');
  assert.match(text, /\[Presentation deck\.pptx: 3 slides\]/);
  for (const w of ['Intro Deck', 'Point one', 'Nested point', 'Metrics & Visuals', 'Users', '42', 'Bangla Slide', 'প্রথম ধাপ']) {
    assert.ok(text.includes(w), `missing "${w}" in:\n${text}`);
  }

  const ct = part(buf, '[Content_Types].xml');
  assert.match(ct, /presentationml\.presentation\.main\+xml/);
  assert.match(ct, /presentationml\.slideMaster\+xml/);
  assert.match(ct, /presentationml\.slideLayout\+xml/);
  assert.match(ct, /presentationml\.slide\+xml/);
  assert.match(ct, /Extension="png" ContentType="image\/png"/);
  assert.ok(part(buf, 'ppt/presentation.xml').includes('sldId id="256"'));
  assert.ok(part(buf, 'ppt/slides/slide2.xml').includes('<a:tbl>'));
  assert.ok(part(buf, 'ppt/slides/slide2.xml').includes('<p:pic>'));
  assert.ok(media.parseZipEntries(buf).entries.some((e) => e.name === 'ppt/media/image1.png'));
});
