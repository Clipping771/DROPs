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
  assert.match(one, /<f>C2\*D2<\/f><v>3601\.5<\/v>/);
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
  await assert.rejects(tools.prepare(p.ctx, 'edit_file', { path: 'a.pdf', old_string: 'One', new_string: 'Two' }), /is a document, not text/);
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

test('edit_file edits text and cells in Word/Excel files made elsewhere while keeping design, comments and charts', async () => {
  const p = project();
  // Build a third-party .docx (no DROPs creator) with split runs, a comment reference, and a chart/drawing part
  const extDocx = documents.edit(await (async () => {
    const { data } = await documents.build('tmp.docx', '# Header\n\nKeep me.', { resolve: (x) => x });
    return data;
  })(), 'tmp.docx', [{ old_string: 'Keep me.', new_string: 'Keep me.' }]).data;
  const entriesD = media.parseZipEntries(extDocx);
  const filesD = {};
  for (const e of entriesD.entries) filesD[e.name] = entriesD.readEntry(e);
  filesD['docProps/core.xml'] = Buffer.from('<?xml version="1.0"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>Microsoft Word</dc:creator></cp:coreProperties>');
  filesD['word/comments.xml'] = Buffer.from('<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="1"><w:p><w:r><w:t>Reviewer note</w:t></w:r></w:p></w:comment></w:comments>');
  filesD['word/document.xml'] = Buffer.from(
    filesD['word/document.xml'].toString('utf8').replace(
      /<w:p>[\s\S]*?<\/w:p>(?=<w:sectPr)/,
      '<w:p><w:commentRangeStart w:id="1"/><w:r><w:rPr><w:b/></w:rPr><w:t>Total </w:t></w:r><w:r><w:t>Revenue</w:t></w:r><w:commentRangeEnd w:id="1"/><w:drawing>CHART_KEEP</w:drawing></w:p>',
    ),
  );
  // Zip using a quick helper via documents.edit-compatible zip
  const writeZip = (map) => {
    const zlib = require('node:zlib');
    const CRC = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
    const crc = (b) => { let c = ~0; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; };
    const parts = [], idx = []; let at = 0;
    for (const [n, c] of Object.entries(map)) {
      const raw = Buffer.isBuffer(c) ? c : Buffer.from(c, 'utf8'), d = zlib.deflateRawSync(raw), id = Buffer.from(n, 'utf8');
      const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(8, 8);
      h.writeUInt32LE(crc(raw), 14); h.writeUInt32LE(d.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(id.length, 26);
      const e = Buffer.alloc(46); e.writeUInt32LE(0x02014b50, 0); e.writeUInt16LE(20, 4); h.copy(e, 6, 4, 30); e.writeUInt32LE(at, 42);
      parts.push(h, id, d); idx.push(e, id); at += 30 + id.length + d.length;
    }
    const dir = Buffer.concat(idx), end = Buffer.alloc(22), n = Object.keys(map).length;
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(n, 8); end.writeUInt16LE(n, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(at, 16);
    return Buffer.concat([...parts, dir, end]);
  };

  fs.writeFileSync(path.join(p.root, 'ext.docx'), writeZip(filesD));
  // write_file still refuses third-party doc, but edit_file succeeds and preserves comments & drawing!
  await assert.rejects(p.write('ext.docx', '# Overwrite'), /made or changed in another program/);
  const editWordRes = await (await tools.prepare(p.ctx, 'edit_file', { path: 'ext.docx', old_string: 'Total Revenue', new_string: 'Net Income' })).run();
  assert.match(editWordRes, /preserving existing formatting, comments and charts/);
  const editedDocx = p.bytes('ext.docx');
  assert.equal(part(editedDocx, 'word/comments.xml').includes('Reviewer note'), true);
  assert.equal(part(editedDocx, 'word/document.xml').includes('<w:drawing>CHART_KEEP</w:drawing>'), true);
  assert.equal(part(editedDocx, 'word/document.xml').includes('<w:b/>'), true);
  const wordText = await media.readAnyFileData(editedDocx, 'ext.docx');
  assert.match(wordText, /Net Income/);

  // Third-party .xlsx with sharedStrings and chart part
  const baseXlsx = (await documents.build('tmp.xlsx', '# Budget\n| Item | Cost |\n|---|--:|\n| Rent | 500 |', { resolve: (x) => x })).data;
  const entriesX = media.parseZipEntries(baseXlsx);
  const filesX = {};
  for (const e of entriesX.entries) filesX[e.name] = entriesX.readEntry(e);
  filesX['docProps/core.xml'] = Buffer.from('<?xml version="1.0"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>Microsoft Excel</dc:creator></cp:coreProperties>');
  filesX['xl/charts/chart1.xml'] = Buffer.from('<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"/>');
  fs.writeFileSync(path.join(p.root, 'ext.xlsx'), writeZip(filesX));
  await assert.rejects(p.write('ext.xlsx', '| A |\n|---|\n| 1 |'), /made or changed in another program/);
  await (await tools.prepare(p.ctx, 'multi_edit', {
    path: 'ext.xlsx',
    edits: [
      { old_string: 'Budget!B2', new_string: '750' },
      { old_string: 'Rent', new_string: 'Lease' },
    ],
  })).run();
  const editedXlsx = p.bytes('ext.xlsx');
  assert.equal(part(editedXlsx, 'xl/charts/chart1.xml').includes('chartSpace'), true);
  assert.match(part(editedXlsx, 'xl/worksheets/sheet1.xml'), /<v>750<\/v>/);
  assert.match(part(editedXlsx, 'xl/worksheets/sheet1.xml'), /Lease/);
});

test('real OOXML charts in Excel (.xlsx) and Word (.docx) from Markdown tables', async () => {
  const p = project();
  const xlsxSaid = await p.write('charts.xlsx', '# Revenue\n| Quarter | Sales | Target |\n|---|--:|--:|\n| Q1 | 120 | 100 |\n| Q2 | 150 | 130 |\n<!-- chart: column title="Quarterly Sales" -->');
  assert.match(xlsxSaid, /1 chart/);
  const xBuf = p.bytes('charts.xlsx');
  assert.match(part(xBuf, 'xl/charts/chart1.xml'), /<c:barChart><c:barDir val="col"\/>/);
  assert.match(part(xBuf, 'xl/charts/chart1.xml'), /Quarterly Sales/);
  assert.match(part(xBuf, 'xl/charts/chart1.xml'), /'Revenue'!\$B\$2:\$B\$3/);
  assert.match(part(xBuf, 'xl/drawings/drawing1.xml'), /<xdr:wsDr/);
  assert.match(part(xBuf, 'xl/worksheets/sheet1.xml'), /<drawing r:id="rId1"\/>/);
  assert.match(part(xBuf, '[Content_Types].xml'), /drawingml\.chart\+xml/);

  const docxSaid = await p.write('charts.docx', '# Report\n\n| Month | Users |\n|---|--:|\n| Jan | 50 |\n| Feb | 85 |\n<!-- chart: line title="User Growth" -->');
  assert.match(docxSaid, /1 chart/);
  const dBuf = p.bytes('charts.docx');
  assert.match(part(dBuf, 'word/charts/chart1.xml'), /<c:lineChart>/);
  assert.match(part(dBuf, 'word/charts/chart1.xml'), /User Growth/);
  assert.match(part(dBuf, 'word/document.xml'), /<c:chart[^>]*r:id="chart1"\/>/);
  assert.match(part(dBuf, '[Content_Types].xml'), /drawingml\.chart\+xml/);
});

test('a .docx can use an owner template .docx to keep its styles, headers, theme and page setup', async () => {
  const p = project();
  const base = (await documents.build('brand.docx', '# Brand', { resolve: (x) => x })).data;
  const entries = media.parseZipEntries(base);
  const files = {};
  for (const e of entries.entries) files[e.name] = entries.readEntry(e);
  files['word/styles.xml'] = Buffer.from(files['word/styles.xml'].toString('utf8').replace(/1F2937/g, '8B1E3F'));
  files['word/header1.xml'] = Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>ACME CORP CONFIDENTIAL</w:t></w:r></w:p></w:hdr>');
  files['word/_rels/document.xml.rels'] = Buffer.from(files['word/_rels/document.xml.rels'].toString('utf8').replace('</Relationships>', '<Relationship Id="rIdHdr" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/></Relationships>'));
  files['word/document.xml'] = Buffer.from(files['word/document.xml'].toString('utf8').replace('<w:sectPr>', '<w:sectPr><w:headerReference w:type="default" r:id="rIdHdr"/>'));
  files['[Content_Types].xml'] = Buffer.from(files['[Content_Types].xml'].toString('utf8').replace('</Types>', '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/></Types>'));

  const zlib = require('node:zlib');
  const CRC = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
  const crc = (b) => { let c = ~0; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; };
  const parts = [], idx = []; let at = 0;
  for (const [n, c] of Object.entries(files)) {
    const raw = Buffer.isBuffer(c) ? c : Buffer.from(c, 'utf8'), d = zlib.deflateRawSync(raw), id = Buffer.from(n, 'utf8');
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(8, 8);
    h.writeUInt32LE(crc(raw), 14); h.writeUInt32LE(d.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(id.length, 26);
    const e = Buffer.alloc(46); e.writeUInt32LE(0x02014b50, 0); e.writeUInt16LE(20, 4); h.copy(e, 6, 4, 30); e.writeUInt32LE(at, 42);
    parts.push(h, id, d); idx.push(e, id); at += 30 + id.length + d.length;
  }
  const dir = Buffer.concat(idx), end = Buffer.alloc(22), n = Object.keys(files).length;
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(n, 8); end.writeUInt16LE(n, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(at, 16);
  fs.writeFileSync(path.join(p.root, 'brand-template.docx'), Buffer.concat([...parts, dir, end]));

  const said = await p.write('proposal.docx', '<!-- template: brand-template.docx -->\n# Q4 Proposal\n\nNew content here.');
  assert.match(said, /template: brand-template\.docx/);
  const outBuf = p.bytes('proposal.docx');
  assert.match(part(outBuf, 'word/styles.xml'), /8B1E3F/);
  assert.match(part(outBuf, 'word/header1.xml'), /ACME CORP CONFIDENTIAL/);
  assert.match(part(outBuf, 'word/document.xml'), /<w:headerReference w:type="default" r:id="rIdHdr"\/>/);
  assert.match(await media.readAnyFileData(outBuf, 'proposal.docx'), /Q4 Proposal/);

  await assert.rejects(p.write('bad.docx', '<!-- template: missing.docx -->\n# Hi'), /Template not found/);
});

test('PDF tools: merge, split, and fill AcroForm fields without external libraries', { timeout: 60_000 }, async () => {
  const p = project();
  await p.write('one.pdf', '# Page One\n\nAlpha content');
  await p.write('two.pdf', '# Page Two\n\nBeta content\n\n<!-- pagebreak -->\n\n# Page Three\n\nGamma content');

  const mergedSaid = await p.write('merged.pdf', '<!-- pdf-merge: one.pdf, two.pdf -->');
  assert.match(mergedSaid, /3 pages/);
  const mergedText = await media.readPdfData(Uint8Array.from(p.bytes('merged.pdf')), 'merged.pdf');
  for (const w of ['Alpha content', 'Beta content', 'Gamma content']) assert.ok(mergedText.includes(w), `missing "${w}" in merged PDF`);

  const splitSaid = await p.write('part.pdf', '<!-- pdf-split: merged.pdf pages="2-3" -->');
  assert.match(splitSaid, /2 pages/);
  const splitText = await media.readPdfData(Uint8Array.from(p.bytes('part.pdf')), 'part.pdf');
  assert.doesNotMatch(splitText, /Alpha content/);
  assert.match(splitText, /Beta content/);
  assert.match(splitText, /Gamma content/);

  // Minimal AcroForm PDF with text field "Customer" and checkbox "Agree"
  const formPdf = Buffer.from(
    '%PDF-1.4\n' +
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm 5 0 R >>\nendobj\n' +
    '2 0 obj\n<< /Type /Pages /Count 1 /Kids [ 3 0 R ] >>\nendobj\n' +
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [ 6 0 R 7 0 R ] >>\nendobj\n' +
    '5 0 obj\n<< /Fields [ 6 0 R 7 0 R ] >>\nendobj\n' +
    '6 0 obj\n<< /Type /Annot /Subtype /Widget /FT /Tx /T (Customer) /V () /Rect [50 700 250 720] >>\nendobj\n' +
    '7 0 obj\n<< /Type /Annot /Subtype /Widget /FT /Btn /T (Agree) /V /Off /AS /Off /Rect [50 660 70 680] >>\nendobj\n' +
    'trailer\n<< /Root 1 0 R >>\n%%EOF\n',
    'latin1',
  );
  fs.writeFileSync(path.join(p.root, 'form.pdf'), formPdf);
  const filledSaid = await p.write('filled.pdf', '<!-- pdf-fill: form.pdf -->\n{"Customer": "Rahim (VIP)", "Agree": true}');
  assert.match(filledSaid, /filled 2 form field\(s\): Customer, Agree/);
  const filledStr = p.bytes('filled.pdf').toString('latin1');
  assert.match(filledStr, /\/T \(Customer\).*\/V \(Rahim \\\(VIP\\\)\)/s);
  assert.match(filledStr, /\/T \(Agree\).*\/V \/Yes/s);
  assert.match(filledStr, /\/NeedAppearances true/);
});

test('Excel formulas store calculated <v> results inside the file for previews', async () => {
  const p = project();
  const said = await p.write('calc.xlsx', '# Summary\n| Item | Price | Qty | Total | Status |\n|---|--:|--:|--:|---|\n| Pen | 10 | 3 | =B2*C2 | =IF(D2>=25,"Bulk","Small") |\n| Book | 25 | 2 | =B3*C3 | =IF(D3>=25,"Bulk","Small") |\n| All | =AVERAGE(B2:B3) | =SUM(C2:C3) | =SUM(D2:D3) | =CONCAT("Items:",COUNT(D2:D3)) |');
  assert.match(said, /8 formulas with calculated results/);
  const buf = p.bytes('calc.xlsx');
  const sh = part(buf, 'xl/worksheets/sheet1.xml');
  assert.match(sh, /<f>B2\*C2<\/f><v>30<\/v>/);
  assert.match(sh, /<f>B3\*C3<\/f><v>50<\/v>/);
  assert.match(sh, /<f>SUM\(D2:D3\)<\/f><v>80<\/v>/);
  assert.match(sh, /<f>AVERAGE\(B2:B3\)<\/f><v>17\.5<\/v>/);
  assert.match(sh, /t="str"><f>IF\(D2&gt;=25,&quot;Bulk&quot;,&quot;Small&quot;\)<\/f><v>Bulk<\/v>/);
  assert.match(sh, /t="str"><f>CONCAT\(&quot;Items:&quot;,COUNT\(D2:D3\)\)<\/f><v>Items:2<\/v>/);
  const text = await media.readAnyFileData(buf, 'calc.xlsx');
  assert.match(text, /80/);
  assert.match(text, /Bulk/);
});
