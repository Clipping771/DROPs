// Non-text files the agent can read: images (sent to the model as images) and PDFs (text extracted
// with Mozilla's pdf.js).
const fsp = require('fs').promises;
const path = require('path');
const zlib = require('zlib');
const { pathToFileURL } = require('url');

const IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_PDF_PAGES = 50;

const imageType = (file) => IMAGE_TYPES[path.extname(file).toLowerCase()] || null;
const isPdf = (file) => path.extname(file).toLowerCase() === '.pdf';

async function readImage(abs) {
  const media_type = imageType(abs);
  const buf = await fsp.readFile(abs);
  if (buf.length > MAX_IMAGE_BYTES) throw new Error(`Image is ${(buf.length / 1048576).toFixed(1)} MB; the limit is 5 MB.`);
  return { type: 'image', source: { type: 'base64', media_type, data: buf.toString('base64') }, bytes: buf.length };
}

// "3", "1-5", "2,4,7-9" → sorted unique page numbers within 1..total.
function parsePages(spec, total) {
  if (!spec) return Array.from({ length: Math.min(total, 20) }, (_, i) => i + 1);
  const set = new Set();
  for (const part of String(spec).split(',')) {
    const m = part.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if (!m) throw new Error(`Invalid pages "${spec}". Use forms like "3", "1-5" or "2,4,7-9".`);
    const a = Number(m[1]), b = Number(m[2] || m[1]);
    const lo = Math.max(1, Math.min(a, b)), hi = Math.min(total, Math.max(a, b));
    for (let p = lo; p <= hi && set.size <= MAX_PDF_PAGES; p++) set.add(p);
  }
  const pages = [...set].sort((x, y) => x - y);
  if (pages.length > MAX_PDF_PAGES) throw new Error(`At most ${MAX_PDF_PAGES} pages per read.`);
  if (!pages.length) throw new Error(`No such pages; the PDF has ${total} page${total === 1 ? '' : 's'}.`);
  return pages;
}

let pdfjsP = null;
function loadPdfjs() {
  if (!pdfjsP) {
    pdfjsP = (async () => {
      const base = path.dirname(require.resolve('pdfjs-dist/package.json'));
      const lib = await import(pathToFileURL(path.join(base, 'legacy', 'build', 'pdf.mjs')).href);
      lib.GlobalWorkerOptions.workerSrc = pathToFileURL(path.join(base, 'legacy', 'build', 'pdf.worker.mjs')).href;
      return lib;
    })();
    pdfjsP.catch(() => { pdfjsP = null; });
  }
  return pdfjsP;
}

async function readPdf(abs, pagesSpec) {
  return readPdfData(new Uint8Array(await fsp.readFile(abs)), path.basename(abs), pagesSpec);
}

async function readPdfData(data, label, pagesSpec) {
  const pdfjs = await loadPdfjs();
  const task = pdfjs.getDocument({ data, isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0 });
  const doc = await task.promise;
  try {
    const total = doc.numPages;
    const pages = parsePages(pagesSpec, total);
    const out = [];
    let chars = 0;
    for (const p of pages) {
      const tc = await (await doc.getPage(p)).getTextContent();
      let text = '';
      for (const it of tc.items) { text += it.str; if (it.hasEOL) text += '\n'; else if (it.str && !/\s$/.test(it.str)) text += ' '; }
      text = text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
      chars += text.length;
      out.push(`--- Page ${p} ---\n${text || '[no text on this page: it may be a scanned image]'}`);
    }
    const shown = pages.length === total ? `all ${total}` : `${pages.join(', ')} of ${total}`;
    let head = `[PDF ${label}: pages ${shown}]`;
    if (!pagesSpec && total > pages.length) head += `\n[showing the first ${pages.length} pages; pass pages (e.g. "${pages.length + 1}-${Math.min(total, pages.length + 20)}") to read more]`;
    if (!chars) head += '\n[no extractable text: the PDF is probably scanned images]';
    return `${head}\n\n${out.join('\n\n')}`;
  } finally { await Promise.resolve(task.destroy?.()).catch(() => {}); }
}

const MAX_ZIP_ENTRIES = 500;
const MAX_ZIP_ENTRY_BYTES = 4 * 1024 * 1024;
const MAX_EXTRACT_CHARS = 120000;

function decodeXmlEntities(s) {
  return String(s || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

function parseZipEntries(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  let eocd = -1;
  const minOffset = Math.max(0, b.length - 65557);
  for (let i = b.length - 22; i >= minOffset; i--) {
    if (b[i] === 0x50 && b[i + 1] === 0x4b && b[i + 2] === 0x05 && b[i + 3] === 0x06) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Invalid or unsupported ZIP archive.');
  const totalEntries = b.readUInt16LE(eocd + 10);
  const cdOffset = b.readUInt32LE(eocd + 16);
  const entries = [];
  let pos = cdOffset;
  const limit = Math.min(totalEntries, MAX_ZIP_ENTRIES);
  for (let i = 0; i < limit && pos + 46 <= b.length; i++) {
    if (b.readUInt32LE(pos) !== 0x02014b50) break;
    const method = b.readUInt16LE(pos + 10);
    const compSize = b.readUInt32LE(pos + 20);
    const uncompSize = b.readUInt32LE(pos + 24);
    const nameLen = b.readUInt16LE(pos + 28);
    const extraLen = b.readUInt16LE(pos + 30);
    const commentLen = b.readUInt16LE(pos + 32);
    const localOffset = b.readUInt32LE(pos + 42);
    const name = b.toString('utf8', pos + 46, pos + 46 + nameLen);
    pos += 46 + nameLen + extraLen + commentLen;
    entries.push({ name, method, compSize, uncompSize, localOffset });
  }
  const readEntry = (entry) => {
    if (!entry || entry.uncompSize > MAX_ZIP_ENTRY_BYTES || entry.compSize > MAX_ZIP_ENTRY_BYTES) {
      throw new Error(`Archive entry ${entry?.name || ''} exceeds 4 MB safety limit.`);
    }
    const lo = entry.localOffset;
    if (lo + 30 > b.length || b.readUInt32LE(lo) !== 0x04034b50) {
      throw new Error(`Corrupt local header for ${entry.name}.`);
    }
    const lNameLen = b.readUInt16LE(lo + 26);
    const lExtraLen = b.readUInt16LE(lo + 28);
    const dataStart = lo + 30 + lNameLen + lExtraLen;
    const slice = b.subarray(dataStart, dataStart + entry.compSize);
    if (entry.method === 0) return slice;
    if (entry.method === 8) return zlib.inflateRawSync(slice, { maxOutputLength: MAX_ZIP_ENTRY_BYTES });
    throw new Error(`Unsupported ZIP compression method (${entry.method}) for ${entry.name}.`);
  };
  return { entries, totalEntries, readEntry };
}

function readDocxData(buf, label) {
  const { entries, readEntry } = parseZipEntries(buf);
  const docEntry = entries.find((e) => e.name === 'word/document.xml') || entries.find((e) => e.name === 'content.xml');
  if (!docEntry) return `[Document ${label}: no text body found]`;
  const xml = readEntry(docEntry).toString('utf8');
  const text = decodeXmlEntities(
    xml
      .replace(/<w:tab\b[^>]*\/>/g, '\t')
      .replace(/<w:(?:br|cr)\b[^>]*\/>/g, '\n')
      .replace(/<\/(?:w:p|text:p|text:h|w:tr|table:table-row)>/g, '\n')
      .replace(/<\/(?:w:tc|table:table-cell)>/g, '\t')
      .replace(/<[^>]+>/g, '')
  )
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return `[Document ${label}]\n\n${(text || '[empty document]').slice(0, MAX_EXTRACT_CHARS)}`;
}

function colIndexFromRef(ref) {
  const letters = String(ref || '').replace(/\d+/g, '').toUpperCase();
  let n = 0;
  for (let i = 0; i < letters.length; i++) n = n * 26 + (letters.charCodeAt(i) - 64);
  return Math.max(0, n - 1);
}

function readXlsxData(buf, label) {
  const { entries, readEntry } = parseZipEntries(buf);
  const sharedEntry = entries.find((e) => e.name === 'xl/sharedStrings.xml');
  const shared = [];
  if (sharedEntry) {
    const sXml = readEntry(sharedEntry).toString('utf8');
    const siMatches = sXml.match(/<si\b[^>]*>[\s\S]*?<\/si>/g) || [];
    for (const si of siMatches) {
      shared.push(decodeXmlEntities(si.replace(/<[^>]+>/g, '')));
    }
  }
  const sheetNames = new Map();
  const wbEntry = entries.find((e) => e.name === 'xl/workbook.xml');
  if (wbEntry) {
    const wbXml = readEntry(wbEntry).toString('utf8');
    const matches = wbXml.matchAll(/<sheet\b[^>]*name="([^"]+)"[^>]*sheetId="(\d+)"/g);
    let idx = 1;
    for (const m of matches) { sheetNames.set(`xl/worksheets/sheet${idx++}.xml`, decodeXmlEntities(m[1])); }
  }
  const sheets = entries
    .filter((e) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(e.name))
    .sort((a, b) => parseInt(a.name.match(/\d+/)?.[0] || '0', 10) - parseInt(b.name.match(/\d+/)?.[0] || '0', 10))
    .slice(0, 15);
  if (!sheets.length) {
    const ods = entries.find((e) => e.name === 'content.xml');
    if (ods) return readDocxData(buf, label);
    return `[Spreadsheet ${label}: no worksheets found]`;
  }
  const out = [];
  for (const s of sheets) {
    const sXml = readEntry(s).toString('utf8');
    const rows = [];
    const rowMatches = sXml.match(/<row\b[^>]*>[\s\S]*?<\/row>/g) || [];
    for (const rXml of rowMatches.slice(0, 500)) {
      const cells = [];
      const cMatches = rXml.matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g);
      for (const cm of cMatches) {
        const attrs = cm[1] || '';
        const body = cm[2] || '';
        const ref = attrs.match(/\br="([^"]+)"/)?.[1] || '';
        const type = attrs.match(/\bt="([^"]+)"/)?.[1] || '';
        const col = ref ? colIndexFromRef(ref) : cells.length;
        let val = '';
        if (type === 'inlineStr') {
          val = decodeXmlEntities(body.replace(/<[^>]+>/g, ''));
        } else {
          const rawV = body.match(/<v>([\s\S]*?)<\/v>/)?.[1] || '';
          val = type === 's' ? (shared[parseInt(rawV, 10)] ?? rawV) : decodeXmlEntities(rawV);
        }
        cells[col] = String(val).replace(/[\r\n]+/g, ' ').trim();
      }
      if (cells.some((c) => c)) rows.push(cells.map((c) => c ?? '').join('\t'));
    }
    const title = sheetNames.get(s.name) || path.basename(s.name, '.xml');
    out.push(`--- Sheet: ${title}${rowMatches.length > 500 ? ` (first 500 of ${rowMatches.length} rows)` : ''} ---\n${rows.join('\n') || '[empty sheet]'}`);
  }
  return `[Spreadsheet ${label}]\n\n${out.join('\n\n').slice(0, MAX_EXTRACT_CHARS)}`;
}

function readPptxData(buf, label) {
  const { entries, readEntry } = parseZipEntries(buf);
  const slides = entries
    .filter((e) => /^ppt\/slides\/slide\d+\.xml$/i.test(e.name))
    .sort((a, b) => parseInt(a.name.match(/\d+/)?.[0] || '0', 10) - parseInt(b.name.match(/\d+/)?.[0] || '0', 10))
    .slice(0, 100);
  if (!slides.length) {
    const odp = entries.find((e) => e.name === 'content.xml');
    if (odp) return readDocxData(buf, label);
    return `[Presentation ${label}: no slides found]`;
  }
  const out = slides.map((sl, idx) => {
    const xml = readEntry(sl).toString('utf8');
    const txt = decodeXmlEntities(xml.replace(/<\/a:p>/g, '\n').replace(/<[^>]+>/g, ''))
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    return `--- Slide ${idx + 1} ---\n${txt || '[no text]'}`;
  });
  return `[Presentation ${label}: ${slides.length} slides]\n\n${out.join('\n\n').slice(0, MAX_EXTRACT_CHARS)}`;
}

function readEpubData(buf, label) {
  const { entries, readEntry } = parseZipEntries(buf);
  const chapters = entries.filter((e) => /\.(?:x?html?|xml)$/i.test(e.name) && !/container\.xml|content\.opf|toc\.ncx/i.test(e.name)).slice(0, 40);
  const out = [];
  for (const ch of chapters) {
    const raw = readEntry(ch).toString('utf8');
    const txt = decodeXmlEntities(raw.replace(/<\/(?:p|div|h[1-6]|li|tr)>/gi, '\n').replace(/<[^>]+>/g, ''))
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (txt) out.push(`--- ${ch.name} ---\n${txt}`);
  }
  return `[EPUB ${label}]\n\n${(out.join('\n\n') || '[no readable chapters]').slice(0, MAX_EXTRACT_CHARS)}`;
}

function readArchiveListing(buf, label) {
  const ext = path.extname(label).toLowerCase();
  if (ext === '.tgz' || label.toLowerCase().endsWith('.tar.gz')) {
    const tar = zlib.gunzipSync(buf, { maxOutputLength: 16 * 1024 * 1024 });
    const items = [];
    for (let pos = 0; pos + 512 <= tar.length && items.length < 300;) {
      const hdr = tar.subarray(pos, pos + 512);
      if (hdr.every((b) => b === 0)) break;
      const name = hdr.toString('utf8', 0, 100).replace(/\0.*$/, '');
      const size = parseInt(hdr.toString('ascii', 124, 136).replace(/\0.*$/, '').trim() || '0', 8) || 0;
      if (name) items.push(`${name} (${size} bytes)`);
      pos += 512 + Math.ceil(size / 512) * 512;
    }
    return `[Archive ${label}: ${items.length} entries]\n${items.join('\n')}`;
  }
  const { entries, totalEntries } = parseZipEntries(buf);
  const list = entries.map((e) => `${e.name} (${e.uncompSize} bytes)`);
  const more = totalEntries > entries.length ? `\n... (${totalEntries - entries.length} more entries)` : '';
  return `[Archive ${label}: ${totalEntries} entries]\n${list.join('\n')}${more}`;
}

function decodeTextBuffer(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) {
    return b.subarray(2).toString('utf16le');
  }
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) {
    const swapped = Buffer.allocUnsafe(b.length - 2);
    for (let i = 2; i + 1 < b.length; i += 2) {
      swapped[i - 2] = b[i + 1];
      swapped[i - 1] = b[i];
    }
    return swapped.toString('utf16le');
  }
  if (!b.subarray(0, 8000).includes(0)) return b.toString('utf8');
  return null;
}

function describeBinaryBuffer(buf, label) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  const head = b.subarray(0, 32);
  let kind = 'Binary file';
  if (b.length >= 26 && head.subarray(0, 2).toString('ascii') === 'BM') {
    kind = `BMP image (${b.readInt32LE(18)}x${Math.abs(b.readInt32LE(22))})`;
  } else if (b.length >= 6 && b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0) {
    kind = `Windows ICO icon (${b.readUInt16LE(4)} frames)`;
  } else if (head.subarray(0, 15).toString('ascii') === 'SQLite format 3') {
    kind = 'SQLite 3 database';
  } else if (head.subarray(0, 4).toString('ascii') === 'ID3\x03' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) {
    kind = 'MP3 audio';
  } else if (head.subarray(0, 4).toString('ascii') === 'RIFF' && head.subarray(8, 12).toString('ascii') === 'WAVE') {
    kind = 'WAV audio';
  } else if (head.subarray(0, 4).toString('ascii') === 'OggS') {
    kind = 'OGG audio/media';
  } else if (head.subarray(4, 8).toString('ascii') === 'ftyp') {
    kind = `MP4/ISO media (${head.subarray(8, 12).toString('ascii').trim()})`;
  } else if (head.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) {
    kind = 'WebM/Matroska media';
  } else if (head.subarray(0, 2).toString('ascii') === 'MZ') {
    kind = 'Windows PE executable/DLL';
  } else if (head.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))) {
    kind = 'ELF executable/library';
  } else if (head.subarray(0, 4).equals(Buffer.from([0x00, 0x61, 0x73, 0x6d]))) {
    kind = 'WebAssembly (.wasm) module';
  } else if (head.subarray(0, 4).toString('ascii') === 'wOF2') {
    kind = 'WOFF2 web font';
  } else if (head.subarray(0, 4).toString('ascii') === 'OTTO' || head.subarray(0, 4).equals(Buffer.from([0x00, 0x01, 0x00, 0x00]))) {
    kind = 'OpenType/TrueType font';
  }
  const strings = (b.subarray(0, 32768).toString('latin1').match(/[\x20-\x7e]{5,}/g) || []).slice(0, 12);
  const preview = strings.length ? `\nReadable strings preview:\n${strings.join('\n').slice(0, 800)}` : '';
  return `[${kind}: ${label}, ${b.length} bytes]${preview}`;
}

async function readAnyFileData(data, label, opts = {}) {
  const b = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const ext = path.extname(String(label || '')).toLowerCase();
  if (ext === '.pdf') return readPdfData(new Uint8Array(b), label, opts.pages);
  if (ext === '.docx' || ext === '.odt') return readDocxData(b, label);
  if (ext === '.xlsx' || ext === '.ods') return readXlsxData(b, label);
  if (ext === '.pptx' || ext === '.odp') return readPptxData(b, label);
  if (ext === '.epub') return readEpubData(b, label);
  if (['.zip', '.jar', '.whl', '.vsix', '.asar', '.tgz'].includes(ext) || String(label || '').toLowerCase().endsWith('.tar.gz')) {
    return readArchiveListing(b, label);
  }
  const text = decodeTextBuffer(b);
  if (text != null) return text.slice(0, MAX_EXTRACT_CHARS);
  return describeBinaryBuffer(b, label);
}

module.exports = {
  IMAGE_TYPES,
  imageType,
  isPdf,
  readImage,
  readPdf,
  readPdfData,
  parsePages,
  MAX_IMAGE_BYTES,
  parseZipEntries,
  readAnyFileData,
  decodeTextBuffer,
  describeBinaryBuffer,
};
