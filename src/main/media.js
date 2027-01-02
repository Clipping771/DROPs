// Non-text files the agent can read: images (sent to the model as images) and PDFs (text extracted
// with Mozilla's pdf.js).
const { isUtf8 } = require('buffer');
const fsp = require('fs').promises;
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { execFile } = require('child_process');
const { pathToFileURL } = require('url');

const AUDIO_EXTS = new Set(['.mp3', '.wav', '.ogg', '.m4a', '.flac', '.aac', '.wma', '.opus']);
const VIDEO_EXTS = new Set(['.mp4', '.webm', '.mov', '.mkv', '.avi']);
const isAudioOrVideo = (file) => {
  const ext = path.extname(String(file || '')).toLowerCase();
  return AUDIO_EXTS.has(ext) ? 'audio' : VIDEO_EXTS.has(ext) ? 'video' : null;
};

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

// Windows-1252 gives every byte a character of its own, so a text read this way goes back byte for byte.
const OLD_LETTERS = new TextDecoder('windows-1252').decode(Uint8Array.from({ length: 256 }, (_, i) => i));
const OLD_BYTES = new Map([...OLD_LETTERS].map((letter, i) => [letter, i]));
/** A text from before UTF-8 ("caf\u00e9" as one byte): not valid UTF-8, and not a UTF-8 file with a damaged spot either. */
function isOldEncoding(buf) {
  if (isUtf8(buf)) return false;
  let bad = 0, good = 0;
  for (const letter of buf.toString('utf8')) { if (letter === '\uFFFD') bad++; else if (letter > '\u007f') good++; }
  return bad > good;
}
/** The bytes of a text in the old encoding, or null when it has a letter that encoding does not know. */
function toOldEncoding(text) {
  const out = Buffer.allocUnsafe(text.length);
  for (let i = 0; i < text.length; i++) {
    const byte = OLD_BYTES.get(text[i]);
    if (byte === undefined) return null;
    out[i] = byte;
  }
  return out;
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
  if (!b.subarray(0, 8000).includes(0)) return isOldEncoding(b) ? new TextDecoder('windows-1252').decode(b) : b.toString('utf8');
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

function runToolCmd(cmd, args, timeoutMs = 20000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

async function transcribeWithOpenAi(buf, fileName, apiKey, baseUrl = 'https://api.openai.com/v1') {
  const form = new FormData();
  form.append('file', new Blob([buf]), fileName);
  form.append('model', 'whisper-1');
  const resp = await fetch(`${baseUrl.replace(/\/$/, '')}/audio/transcriptions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}` },
    body: form,
  });
  if (!resp.ok) return '';
  const data = await resp.json().catch(() => null);
  return String(data?.text || '').trim();
}

async function transcribeWithGemini(buf, ext, apiKey) {
  const mime = { '.mp3': 'audio/mp3', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.flac': 'audio/flac', '.aac': 'audio/aac', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime' }[ext] || 'audio/mp3';
  const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      contents: [{ parts: [{ text: 'Transcribe all speech in this media verbatim. If there is no speech, reply "(no speech)".' }, { inlineData: { mimeType: mime, data: buf.toString('base64') } }] }],
    }),
  });
  if (!resp.ok) return '';
  const json = await resp.json().catch(() => null);
  return String(json?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
}

/** Hears and sees a film or sound file with free programs on this computer (hear-see.py through uv). Null when uv is not there or it fails. */
async function hearAndSee(filePath, { kind, pictures, execCmd = runToolCmd, model = '', speaks = '' }) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'drops-hear-'));
  try {
    // The script leaves the archive of the app first: Python cannot read inside it.
    const script = path.join(dir, 'hear_see.py'); await fsp.writeFile(script, await fsp.readFile(path.join(__dirname, 'hear-see.py')));
    const r = await execCmd('uv', ['run', '--no-project', '--python', '3.12', '--with', 'faster-whisper', '--with', 'av<16', '--with', 'pillow', 'python', '-I', script, path.resolve(filePath), dir, pictures ? '12' : '0', model || 'small', speaks], 540_000);
    const said = String(r.stdout || '').split(/\r?\n/).filter((l) => l.startsWith('DROPS:')).at(-1); if (!said) return null;
    const got = JSON.parse(said.slice(6)), { lines: inLines, clock } = require('./browser-film'), words = inLines(got.lines), lines = [], images = [];
    lines.push(`Length: ${clock(got.seconds)}${got.width ? `, ${got.width}x${got.height}` : ''}${got.language ? `, spoken language: ${got.language}` : ''}`);
    if (got.sheet) { images.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: (await fsp.readFile(path.join(dir, 'sheet.jpg'))).toString('base64') }, _toolImage: true }); lines.push(`${got.times.length} pictures of it are shown below on one sheet, each with its time.`); }
    if (got.until) lines.push(`Only the first ${clock(got.until)} were heard.`);
    return { lines, images, said: got.lines.map((l) => l[1]).join(' ').trim(), transcript: words.text, silent: kind === 'video' && !got.sound ? true : !!got.heard && !got.lines.length };
  } catch { return null; } finally { await fsp.rm(dir, { recursive: true, force: true }).catch(() => {}); }
}

/** Reads audio/video metadata, transcribes speech when possible, and extracts up to 4 video keyframes via ffmpeg (E5). */
async function readAudioVideo(filePath, label, opts = {}) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  const kind = isAudioOrVideo(filePath) || 'media';
  const buf = await fsp.readFile(filePath);
  const baseDesc = describeBinaryBuffer(buf, label);
  const execCmd = opts.execCmd || runToolCmd;
  const lines = [baseDesc];
  const images = [];

  let durationSec = 0;
  const probe = await execCmd('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=width,height,codec_type', '-of', 'json', filePath], 10000);
  if (probe.ok && probe.stdout) {
    try {
      const info = JSON.parse(probe.stdout);
      durationSec = Number(info?.format?.duration) || 0;
      const vs = (info?.streams || []).find((s) => s.codec_type === 'video');
      if (durationSec > 0) lines.push(`Duration: ${durationSec.toFixed(1)}s`);
      if (vs?.width && vs?.height) lines.push(`Resolution: ${vs.width}x${vs.height}`);
    } catch { /* ignore */ }
  }

  if (kind === 'video') {
    const tmpFrames = await fsp.mkdtemp(path.join(os.tmpdir(), 'drops-vid-'));
    try {
      const fpsFilter = durationSec > 4 ? `fps=${(4 / durationSec).toFixed(4)}` : 'fps=1';
      const ff = await execCmd('ffmpeg', ['-y', '-i', filePath, '-vf', `${fpsFilter},scale='min(960,iw)':-2`, '-frames:v', '4', path.join(tmpFrames, 'frame-%02d.jpg')], 25000);
      if (ff.ok) {
        const files = (await fsp.readdir(tmpFrames)).filter((f) => f.endsWith('.jpg')).sort().slice(0, 4);
        for (const f of files) {
          const data = (await fsp.readFile(path.join(tmpFrames, f))).toString('base64');
          images.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data }, _toolImage: true });
        }
        if (images.length) lines.push(`Extracted ${images.length} video frame(s) (shown below).`);
      }
    } finally {
      fs.rmSync(tmpFrames, { recursive: true, force: true });
    }
  }

  let transcript = '';
  if (buf.length <= 20 * 1024 * 1024) {
    if (opts.openaiKey) transcript = await transcribeWithOpenAi(buf, path.basename(filePath), opts.openaiKey, opts.openaiBaseUrl).catch(() => '');
    if (!transcript && opts.geminiKey) transcript = await transcribeWithGemini(buf, ext, opts.geminiKey).catch(() => '');
  }
  if (!transcript) {
    const tmpTxt = await fsp.mkdtemp(path.join(os.tmpdir(), 'drops-wh-'));
    try {
      const wh = await execCmd('whisper', [filePath, '--output_format', 'txt', '--output_dir', tmpTxt, '--model', 'base'], 45000);
      if (wh.ok) {
        const txtFile = (await fsp.readdir(tmpTxt)).find((f) => f.endsWith('.txt'));
        if (txtFile) transcript = (await fsp.readFile(path.join(tmpTxt, txtFile), 'utf8')).trim();
      }
    } finally {
      fs.rmSync(tmpTxt, { recursive: true, force: true });
    }
  }
  // Without these programs or keys: uv brings a free reader that hears and sees the file on this computer.
  if (!transcript || (kind === 'video' && !images.length)) {
    const own = await hearAndSee(filePath, { kind, pictures: kind === 'video' && !images.length, execCmd });
    if (own) { lines.push(...own.lines); images.push(...own.images); if (own.transcript || own.silent) { transcript ||= own.transcript || '(nobody speaks in it)'; } }
  }
  if (transcript) lines.push(`Transcript:\n${transcript.slice(0, 20000)}`);
  else lines.push('Transcript: unavailable. A free reader comes with the program uv: install it (Windows: winget install astral-sh.uv) and read the file again, or add an OpenAI/Gemini key.');

  return images.length ? { text: lines.join('\n'), images } : lines.join('\n');
}

/** Transcribes a recorded audio buffer (E3 voice input fallback, including Bangla). */
async function transcribeAudioBuffer(buf, opts = {}) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (!b.length) return { ok: false, text: '', error: 'Empty audio recording.' };
  const lang = String(opts.lang || 'en').trim();
  const shortLang = lang.split(/[-_]/)[0].toLowerCase();
  const mimeType = String(opts.mimeType || 'audio/webm');
  const ext = mimeType.includes('ogg') ? '.ogg' : mimeType.includes('wav') ? '.wav' : mimeType.includes('mp4') ? '.m4a' : '.webm';
  const execCmd = opts.execCmd || runToolCmd;

  // 1. Local whisper CLI first (offline, supports Bangla with --language bn)
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'drops-voice-'));
  try {
    const audioFile = path.join(tmpDir, `voice${ext}`);
    await fsp.writeFile(audioFile, b);
    const args = [audioFile, '--output_format', 'txt', '--output_dir', tmpDir, '--model', 'base'];
    if (shortLang && shortLang !== 'auto') args.push('--language', shortLang);
    const wh = await execCmd('whisper', args, 45000);
    if (wh.ok) {
      const txtFile = (await fsp.readdir(tmpDir)).find((f) => f.endsWith('.txt'));
      if (txtFile) {
        const text = (await fsp.readFile(path.join(tmpDir, txtFile), 'utf8')).trim();
        if (text) return { ok: true, text, engine: 'whisper-local' };
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 2. OpenAI Whisper / Gemini fallback when local whisper is not installed
  if (opts.openaiKey) {
    const form = new FormData();
    form.append('file', new Blob([b], { type: mimeType }), `voice${ext}`);
    form.append('model', 'whisper-1');
    if (shortLang && shortLang !== 'auto') form.append('language', shortLang);
    const resp = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: { authorization: `Bearer ${opts.openaiKey}` },
      body: form,
    }).catch(() => null);
    if (resp?.ok) {
      const data = await resp.json().catch(() => null);
      const text = String(data?.text || '').trim();
      if (text) return { ok: true, text, engine: 'openai' };
    }
  }
  if (opts.geminiKey) {
    const text = await transcribeWithGemini(b, ext, opts.geminiKey).catch(() => '');
    if (text) return { ok: true, text, engine: 'gemini' };
  }
  // 3. The free reader on this computer. It finds the language by itself: the setting says English for many who speak Bangla.
  const wrote = (opts.said || []).map(String).join(' '), bangla = shortLang === 'bn' || /[\u0980-\u09ff]/.test(wrote) || require('./banglish').isBanglish(wrote);
  const own = await fsp.mkdtemp(path.join(os.tmpdir(), 'drops-voice-'));
  try {
    const file = path.join(own, `voice${ext}`); await fsp.writeFile(file, b);
    const heard = await hearAndSee(file, { kind: 'audio', pictures: false, execCmd, speaks: bangla ? 'bn' : '' });
    if (heard?.said) return { ok: true, text: heard.said, engine: 'free-local' };
    if (heard) return { ok: false, text: '', error: 'No words were heard. Speak a little closer to the microphone and try again.' };
  } finally { await fsp.rm(own, { recursive: true, force: true }).catch(() => {}); }
  return { ok: false, text: '', error: 'Speaking needs the free program uv (Windows: winget install astral-sh.uv) or an OpenAI/Gemini key.' };
}

module.exports = {
  IMAGE_TYPES,
  AUDIO_EXTS,
  VIDEO_EXTS,
  isAudioOrVideo,
  imageType,
  isPdf,
  readImage,
  readPdf,
  readPdfData,
  parsePages,
  MAX_IMAGE_BYTES,
  parseZipEntries,
  readAnyFileData,
  readAudioVideo, hearAndSee,
  transcribeAudioBuffer,
  decodeTextBuffer,
  isOldEncoding,
  toOldEncoding,
  describeBinaryBuffer,
};
