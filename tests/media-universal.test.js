'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('zlib');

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
