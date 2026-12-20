// @ts-check
// Word, Excel, PowerPoint and PDF files from Markdown. write_file calls this for .docx, .xlsx, .pptx and .pdf, so a model needs no new
// tool and no library: it writes the Markdown it already knows and the user gets a file that opens in Word, Excel or PowerPoint.
const zlib = require('node:zlib');
const path = require('node:path');
const fs = require('node:fs');

const DOCUMENT = /\.(docx|xlsx|pdf|pptx)$/i;
// Names that promise a format nobody here can write: plain text under them is a file that does not open.
const NOT_WRITABLE = /\.(doc|xls|ppt|odt|ods|odp)$/i;
const AUTHOR = 'DROPs';
const PDF_MARK = '\n%DROPs document\n';

const isDocument = (file) => DOCUMENT.test(String(file || ''));
const isEditable = (file) => /\.(docx|xlsx)$/i.test(String(file || ''));
const unxml = (s) => plain(String(s ?? '').replace(/&apos;/g, "'"));

const xml = (s) => Buffer.from(String(s ?? ''), 'utf8').toString('utf8').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: '\u00a0', copy: '©', reg: '®', euro: '€', mdash: '—', ndash: '–', hellip: '…', times: '×' };
const plain = (s) => String(s ?? '').replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (all, e) => {
  if (e[0] !== '#') return entities[e.toLowerCase()] ?? all;
  const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : all;
});

// ---------- zip ----------
const CRC = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
function crc32(buf) { let c = ~0; for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return ~c >>> 0; }

/** @param {Record<string, string | Buffer>} files */
function zip(files) {
  const parts = [], index = [];
  let at = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const data = zlib.deflateRawSync(raw), id = Buffer.from(name, 'utf8');
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x0800, 6); head.writeUInt16LE(8, 8);
    head.writeUInt16LE(0x21, 12); // 1 January 1980: the same content gives the same file
    head.writeUInt32LE(crc32(raw), 14); head.writeUInt32LE(data.length, 18); head.writeUInt32LE(raw.length, 22); head.writeUInt16LE(id.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(20, 4); head.copy(entry, 6, 4, 30); entry.writeUInt32LE(at, 42);
    parts.push(head, id, data); index.push(entry, id);
    at += 30 + id.length + data.length;
  }
  const dir = Buffer.concat(index), end = Buffer.alloc(22), n = Object.keys(files).length;
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(n, 8); end.writeUInt16LE(n, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, dir, end]);
}

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006';
const core = (title) => `${XML}<cp:coreProperties xmlns:cp="${PKG}/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${xml(title)}</dc:title><dc:creator>${AUTHOR}</dc:creator><cp:lastModifiedBy>${AUTHOR}</cp:lastModifiedBy></cp:coreProperties>`;
const rels = (list) => `${XML}<Relationships xmlns="${PKG}/relationships">${list.map(([id, type, target, outside]) => `<Relationship Id="${id}" Type="${type.startsWith('http') ? type : `${REL}/${type}`}" Target="${xml(target)}"${outside ? ' TargetMode="External"' : ''}/>`).join('')}</Relationships>`;
const rootRels = (main) => rels([['rId1', 'officeDocument', main], ['rId2', `${PKG}/relationships/metadata/core-properties`, 'docProps/core.xml']]);
const contentTypes = (kind, parts, extra = '') => `${XML}<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${extra}${parts.map(([name, type]) => `<Override PartName="/${name}" ContentType="application/vnd.openxmlformats-officedocument.${kind}.${type}+xml"/>`).join('')}<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`;

/** Was this file made here and not changed elsewhere since? Writing it anew would drop the user's own changes. */
function madeHere(buf, file) {
  try {
    if (/\.pdf$/i.test(file)) return buf.subarray(-64).toString('latin1').includes(PDF_MARK.trim());
    const { entries, readEntry } = require('./media').parseZipEntries(buf);
    const c = entries.find((e) => e.name === 'docProps/core.xml');
    const text = c ? readEntry(c).toString('utf8') : '';
    return text.includes(`<dc:creator>${AUTHOR}</dc:creator>`) && text.includes(`<cp:lastModifiedBy>${AUTHOR}</cp:lastModifiedBy>`);
  } catch { return false; }
}

// ---------- pictures ----------
function imageSize(b) {
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { type: 'png', w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i + 9 < b.length;) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { type: 'jpeg', h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
      i += m === 0xff ? 1 : (m >= 0xd0 && m <= 0xd9) || m === 1 ? 2 : 2 + b.readUInt16BE(i + 2);
    }
  }
  return null;
}
/** A picture of the project, or null with a note: nothing is fetched from the internet for a document. */
function loadImage(href, { resolve, notes }) {
  const leftOut = (why) => { notes.add(`picture "${String(href).slice(0, 80)}" left out: ${why}`); return null; };
  if (/^[a-z][a-z0-9+.-]+:/i.test(href)) return leftOut('only PNG and JPEG files of the project can be used');
  try {
    const abs = resolve(decodeURIComponent(href));
    if (fs.statSync(abs).size > 10_000_000) return leftOut('larger than 10 MB');
    const data = fs.readFileSync(abs), size = imageSize(data);
    return size?.w && size.h ? { ...size, data } : leftOut('not a PNG or JPEG file');
  } catch { return leftOut('file not found in the project'); }
}

const lexer = (text) => require('marked').marked.lexer(String(text).replace(/^\ufeff/, '').replace(/\r\n?/g, '\n'), { gfm: true, breaks: true }); // in a document a new line is a new line
// Only tags people really use for formatting are taken out: "<your name>" and "List<String>" are words of the text.
const TAG = /<\/?(?:a|abbr|article|aside|b|big|blockquote|body|button|caption|center|cite|code|col|colgroup|dd|del|details|div|dl|dt|em|figcaption|figure|font|footer|form|h[1-6]|head|header|hr|html|i|iframe|img|input|ins|kbd|label|li|link|main|mark|meta|nav|object|ol|p|pre|q|s|script|section|small|span|strike|strong|style|sub|summary|sup|svg|table|tbody|td|tfoot|th|thead|title|tr|u|ul|video|!doctype)\b[^>]*>/gi;
/** The words of an HTML block: tags mean nothing in a document, but what they hold must not vanish. */
function htmlText(raw, notes) {
  const text = plain(raw.replace(/<!--[\s\S]*?(?:-->|$)/g, '').replace(/<(script|style|head)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, '').replace(TAG, ' ')).replace(/\s+/g, ' ').trim();
  if (text) notes.add('HTML tags are not used in documents, only their text was kept: write Markdown instead');
  return text;
}
const inlineHtml = (raw) => raw.replace(/<!--[\s\S]*?-->/g, '').replace(TAG, '');
const PAGE_BREAK = /^<!--\s*page ?break\s*-->$/i;
const CHART_TAG = /^<!--\s*chart(?:\s*:\s*(bar|column|line|pie))?(?:\s+title="([^"]*)")?\s*-->$/i;
const TEMPLATE_TAG = /^<!--\s*template\s*:\s*(.+?)\s*-->$/i;
const LINE_BREAK = /^<br\s*\/?>$/i;
const CHART_COLORS = ['1D4ED8', '0F766E', 'B45309', '6D28D9', 'BE123C', '0369A1'];

function chartDataFromRows(rows, sheetName) {
  if (!rows || rows.length < 2 || rows[0].length < 2) return null;
  const cols = rows[0].length;
  const categories = rows.slice(1).map((r) => plain(r[0]?.text ?? ''));
  const series = [];
  for (let c = 1; c < cols; c++) {
    const vals = rows.slice(1).map((r) => {
      const cell = cellOf(r[c]?.text ?? '');
      return cell.kind === 'number' ? cell.value : 0;
    });
    const hasNumeric = rows.slice(1).some((r) => {
      const cell = cellOf(r[c]?.text ?? '');
      return cell.kind === 'number' || cell.kind === 'formula';
    });
    if (hasNumeric) {
      series.push({ colIndex: c, name: plain(rows[0][c]?.text ?? `Series ${c}`), values: vals });
    }
  }
  if (!series.length) return null;
  return { sheetName, rowCount: rows.length, categories, series };
}

function buildChartXml({ kind = 'column', title = '', sheetName = '', rowCount = 0, categories = [], series = [] }) {
  const C_NS = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
  const A_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main';
  const qSheet = sheetName ? `'${sheetName.replace(/'/g, "''")}'` : '';
  const ptsStr = (list) => `<c:ptCount val="${list.length}"/>${list.map((v, i) => `<c:pt idx="${i}"><c:v>${xml(v)}</c:v></c:pt>`).join('')}`;
  const ptsNum = (list) => `<c:formatCode>General</c:formatCode><c:ptCount val="${list.length}"/>${list.map((v, i) => `<c:pt idx="${i}"><c:v>${Number.isFinite(v) ? v : 0}</c:v></c:pt>`).join('')}`;
  const serXml = series.map((s, i) => {
    const color = CHART_COLORS[i % CHART_COLORS.length];
    const col = colName(s.colIndex);
    const tx = qSheet
      ? `<c:tx><c:strRef><c:f>${xml(qSheet)}!$${col}$1</c:f><c:strCache>${ptsStr([s.name])}</c:strCache></c:strRef></c:tx>`
      : `<c:tx><c:v>${xml(s.name)}</c:v></c:tx>`;
    const cat = qSheet
      ? `<c:cat><c:strRef><c:f>${xml(qSheet)}!$A$2:$A$${rowCount}</c:f><c:strCache>${ptsStr(categories)}</c:strCache></c:strRef></c:cat>`
      : `<c:cat><c:strLit>${ptsStr(categories)}</c:strLit></c:cat>`;
    const val = qSheet
      ? `<c:val><c:numRef><c:f>${xml(qSheet)}!$${col}$2:$${col}$${rowCount}</c:f><c:numCache>${ptsNum(s.values)}</c:numCache></c:numRef></c:val>`
      : `<c:val><c:numLit>${ptsNum(s.values)}</c:numLit></c:val>`;
    return `<c:ser><c:idx val="${i}"/><c:order val="${i}"/>${tx}<c:spPr><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></c:spPr>${cat}${val}</c:ser>`;
  }).join('');
  const titleXml = title
    ? `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="1400" b="1"/><a:t>${xml(title)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>`
    : '';
  const axes = `<c:catAx><c:axId val="1"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="${kind === 'bar' ? 'l' : 'b'}"/><c:crossAx val="2"/></c:catAx><c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="${kind === 'bar' ? 'b' : 'l'}"/><c:crossAx val="1"/></c:valAx>`;
  const plot = kind === 'pie'
    ? `<c:pieChart><c:varyColors val="1"/>${serXml}<c:firstSliceAng val="0"/></c:pieChart>`
    : kind === 'line'
      ? `<c:lineChart><c:grouping val="standard"/>${serXml}<c:axId val="1"/><c:axId val="2"/></c:lineChart>${axes}`
      : `<c:barChart><c:barDir val="${kind === 'bar' ? 'bar' : 'col'}"/><c:grouping val="clustered"/>${serXml}<c:axId val="1"/><c:axId val="2"/></c:barChart>${axes}`;
  return `${XML}<c:chartSpace xmlns:c="${C_NS}" xmlns:a="${A_NS}" xmlns:r="${REL}"><c:roundedCorners val="0"/><c:chart>${titleXml}<c:plotArea><c:layout/>${plot}</c:plotArea><c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend><c:plotVisOnly val="1"/></c:chart></c:chartSpace>`;
}
const nameOnly = (file) => path.basename(file).replace(DOCUMENT, '');
const firstTitle = (tokens, file) => plain(tokens.find((t) => t.type === 'heading')?.text || nameOnly(file)).replace(/[*_`]/g, '');
const countOf = (tokens) => ({ headings: tokens.filter((t) => t.type === 'heading').length, tables: tokens.filter((t) => t.type === 'table').length });

// ---------- Word ----------
const W_NS = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${REL}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"`;
const fonts = (f) => `<w:rFonts w:ascii="${f}" w:hAnsi="${f}" w:eastAsia="${f}" w:cs="${f === 'Consolas' ? f : 'Nirmala UI'}"/>`; // cs: Bangla, Hindi and other such scripts
const points = (pt) => `<w:sz w:val="${pt * 2}"/><w:szCs w:val="${pt * 2}"/>`;
const BOLD = '<w:b/><w:bCs/>';
const GREY = '<w:shd w:val="clear" w:color="auto" w:fill="F3F4F6"/>';
const wStyle = (id, name, ppr, rpr, next = 'Normal') => `<w:style w:type="paragraph" w:styleId="${id}"${id === 'Normal' ? ' w:default="1"' : ''}><w:name w:val="${name}"/>${id === 'Normal' ? '' : `<w:basedOn w:val="Normal"/><w:next w:val="${next}"/>`}<w:qFormat/><w:pPr>${ppr}</w:pPr><w:rPr>${rpr}</w:rPr></w:style>`;
const wHeading = (n, pt, before, after) => wStyle(`Heading${n}`, `heading ${n}`, `<w:keepNext/><w:keepLines/><w:spacing w:before="${before}" w:after="${after}" w:line="259" w:lineRule="auto"/><w:outlineLvl w:val="${n - 1}"/>`, `${BOLD}<w:color w:val="1F2937"/>${points(pt)}`);
const STYLES = `${XML}<w:styles ${W_NS}><w:docDefaults><w:rPrDefault><w:rPr>${fonts('Calibri')}${points(11)}<w:lang w:val="en-US" w:bidi="bn-BD"/></w:rPr></w:rPrDefault></w:docDefaults>${[
  wStyle('Normal', 'Normal', '<w:spacing w:after="120" w:line="276" w:lineRule="auto"/>', ''),
  wStyle('Title', 'Title', '<w:keepNext/><w:spacing w:before="0" w:after="200" w:line="240" w:lineRule="auto"/>', `${BOLD}<w:color w:val="111827"/>${points(24)}`),
  wHeading(1, 17, 360, 120), wHeading(2, 14, 280, 80), wHeading(3, 12, 220, 60), wHeading(4, 11, 180, 40),
  wStyle('ListParagraph', 'List Paragraph', '<w:spacing w:after="60"/>', '', 'ListParagraph'),
  wStyle('Quote', 'Quote', '<w:pBdr><w:left w:val="single" w:sz="18" w:space="10" w:color="D1D5DB"/></w:pBdr><w:ind w:left="240"/>', '<w:color w:val="4B5563"/>'),
  wStyle('Code', 'Code', `${GREY}<w:spacing w:after="0" w:line="252" w:lineRule="auto"/>`, `${fonts('Consolas')}${points(9.5)}`, 'Code'),
  wStyle('TableText', 'Table Text', '<w:spacing w:before="50" w:after="50" w:line="252" w:lineRule="auto"/>', points(10), 'TableText'),
].join('')}<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="1D4ED8"/><w:u w:val="single"/></w:rPr></w:style></w:styles>`;
const PAGE = { w: 11906, h: 16838, margin: 1304 }; // A4, 2.3 cm around
const TEXT_WIDTH = PAGE.w - 2 * PAGE.margin;
const GAP = '<w:spacing w:after="60" w:line="120" w:lineRule="exact"/>';

function docx(text, file, ctx) {
  const tokens = lexer(text);
  const links = [], media = {}, starts = [], extraOverrides = []; // starts: one numbering per ordered list, so that each begins at its own number
  let drawing = 0, charts = 0, lastTable = null;
  const wordChart = (t, directive) => {
    const m = directive.match(CHART_TAG);
    const kind = (m?.[1] || 'column').toLowerCase();
    const title = m?.[2] || '';
    const rows = [t.header.map((c) => ({ text: plain(c.text) })), ...t.rows.map((r) => r.map((c) => ({ text: plain(c.text) })))];
    const cd = chartDataFromRows(rows, '');
    if (!cd) { ctx.notes.add('chart skipped: table needs at least one numeric column'); return ''; }
    charts++;
    const rId = `chart${charts}`;
    const cPath = `word/charts/chart${charts}.xml`;
    media[cPath] = buildChartXml({ kind, title, ...cd });
    links.push([rId, `${REL}/chart`, `charts/chart${charts}.xml`]);
    extraOverrides.push(`<Override PartName="/${cPath}" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`);
    const cx = 5400000, cy = 3200000;
    return p('', `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${100 + charts}" name="Chart ${charts}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="${rId}"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`, GAP);
  };
  const run = (s, f = {}) => {
    const rpr = `${f.link ? '<w:rStyle w:val="Hyperlink"/>' : ''}${f.code ? fonts('Consolas') : ''}${f.b ? BOLD : ''}${f.i ? '<w:i/><w:iCs/>' : ''}${f.s ? '<w:strike/>' : ''}${f.code ? GREY : ''}`;
    return `<w:r>${rpr ? `<w:rPr>${rpr}</w:rPr>` : ''}<w:t xml:space="preserve">${xml(s)}</w:t></w:r>`;
  };
  const newLine = '<w:r><w:br/></w:r>';
  const picture = (t) => {
    const img = loadImage(t.href, ctx);
    if (!img) return run(`[${plain(t.text) || 'picture'}]`, { i: true });
    const id = ++drawing, name = `image${id}.${img.type}`, unit = 9525; // one pixel in Word's measure
    const scale = Math.min(1, (TEXT_WIDTH * 635) / (img.w * unit), 7_500_000 / (img.h * unit));
    const cx = Math.round(img.w * unit * scale), cy = Math.round(img.h * unit * scale);
    media[`word/media/${name}`] = img.data;
    links.push([`img${id}`, 'image', `media/${name}`]);
    return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${id}" name="Picture ${id}" descr="${xml(plain(t.text))}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="${name}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="img${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  };
  const inline = (list, f = {}) => (list || []).map((t) => {
    switch (t.type) {
      case 'strong': return inline(t.tokens, { ...f, b: true });
      case 'em': return inline(t.tokens, { ...f, i: true });
      case 'del': return inline(t.tokens, { ...f, s: true });
      case 'codespan': return run(plain(t.text), { ...f, code: true });
      case 'br': return newLine;
      case 'image': return picture(t);
      case 'html': return LINE_BREAK.test(t.raw.trim()) ? newLine : run(inlineHtml(t.raw), f);
      case 'checkbox': return run(t.checked ? '☑ ' : '☐ ');
      case 'link': {
        if (!/^(?:https?:|mailto:|tel:)/i.test(t.href)) return inline(t.tokens, f);
        const id = `link${links.length + 1}`;
        links.push([id, 'hyperlink', t.href, true]);
        return `<w:hyperlink r:id="${id}">${inline(t.tokens, { ...f, link: true })}</w:hyperlink>`;
      }
      default: return t.tokens ? inline(t.tokens, f) : run(plain(t.text ?? t.raw).replace(/\n/g, ' '), f);
    }
  }).join('');
  const p = (style, content, extra = '') => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}${extra}</w:pPr>${content}</w:p>`;
  const table = (t) => {
    const cols = t.header.length, all = [t.header, ...t.rows];
    // Room by what is in them, with a floor so that a short column still holds a word.
    const need = t.header.map((_, c) => Math.min(60, Math.max(6, ...all.map((r) => plain(r[c]?.text).length)))), sum = need.reduce((a, b) => a + b, 0);
    const rough = need.map((n) => Math.max(Math.min(900, TEXT_WIDTH / cols), (TEXT_WIDTH * n) / sum)), total = rough.reduce((a, b) => a + b, 0);
    const widths = rough.map((x) => Math.round((x / total) * TEXT_WIDTH));
    const row = (r, head) => `<w:tr><w:trPr><w:cantSplit/>${head ? '<w:tblHeader/>' : ''}</w:trPr>${r.map((c, i) => `<w:tc><w:tcPr><w:tcW w:w="${widths[i]}" w:type="dxa"/>${head ? GREY : ''}</w:tcPr>${p('TableText', inline(c.tokens, head ? { b: true } : {}), t.align[i] && t.align[i] !== 'left' ? `<w:jc w:val="${t.align[i]}"/>` : '')}</w:tc>`).join('')}</w:tr>`;
    const borders = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="D1D5DB"/>`).join('');
    return `<w:tbl><w:tblPr><w:tblW w:w="${TEXT_WIDTH}" w:type="dxa"/><w:tblBorders>${borders}</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${widths.map((x) => `<w:gridCol w:w="${x}"/>`).join('')}</w:tblGrid>${row(t.header, true)}${t.rows.map((r) => row(r, false)).join('')}</w:tbl>${p('', '', GAP)}`;
  };
  const list = (t, level) => {
    let num = 1;
    if (t.ordered) { starts.push(Number(t.start) || 1); num = starts.length + 1; }
    return t.items.map((item) => {
      const own = `<w:numPr><w:ilvl w:val="${Math.min(level, 8)}"/><w:numId w:val="${num}"/></w:numPr>`;
      const box = item.task ? run(item.checked ? '☑ ' : '☐ ') : '';
      const out = [];
      for (const x of item.tokens) {
        if (x.type === 'checkbox' || x.type === 'space') continue;
        if (x.type === 'text' || x.type === 'paragraph') {
          out.push(p('ListParagraph', (out.length ? '' : box) + inline(x.tokens || [x]), out.length || item.task ? `<w:ind w:left="${360 * (level + 1)}"${item.task && !out.length ? ' w:hanging="300"' : ''}/>` : own));
          continue;
        }
        if (!out.length) out.push(p('ListParagraph', box, own));
        out.push(x.type === 'list' ? list(x, level + 1) : blocks([x]));
      }
      return out.join('') || p('ListParagraph', box, own);
    }).join('');
  };
  const titleAt = tokens.findIndex((x) => x.type !== 'space');
  const blocks = (all, style = '') => all.map((t) => {
    switch (t.type) {
      case 'heading': return p(t.depth === 1 && t === tokens[titleAt] ? 'Title' : `Heading${Math.min(4, t.depth)}`, inline(t.tokens));
      case 'paragraph': case 'text': return p(style, inline(t.tokens || [t]));
      case 'list': return list(t, 0) + p('', '', GAP);
      case 'table': lastTable = t; return table(t);
      case 'blockquote': return blocks(t.tokens, 'Quote');
      case 'code': return p('', '', GAP) + t.text.split('\n').map((l) => p('Code', run(l))).join('') + p('', '', GAP);
      case 'hr': return p('', '', '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="D1D5DB"/></w:pBdr>');
      case 'html': {
        const rawTrim = t.raw.trim();
        if (PAGE_BREAK.test(rawTrim)) return '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
        if (TEMPLATE_TAG.test(rawTrim)) return '';
        if (CHART_TAG.test(rawTrim) && lastTable) return wordChart(lastTable, rawTrim);
        return htmlText(t.raw, ctx.notes) && p(style, run(htmlText(t.raw, ctx.notes)));
      }
      default: return t.tokens ? blocks(t.tokens, style) : '';
    }
  }).join('');
  const body = blocks(tokens);
  const levels = (ordered, start) => Array.from({ length: 9 }, (_, l) => `<w:lvl w:ilvl="${l}"><w:start w:val="${l ? 1 : start}"/><w:numFmt w:val="${ordered ? ['decimal', 'lowerLetter', 'lowerRoman'][l % 3] : 'bullet'}"/><w:lvlText w:val="${ordered ? `%${l + 1}.` : ['•', '–', '▪'][l % 3]}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${360 * (l + 1)}" w:hanging="300"/></w:pPr></w:lvl>`).join('');
  const numbering = `${XML}<w:numbering ${W_NS}>${[0, ...starts].map((start, i) => `<w:abstractNum w:abstractNumId="${i}"><w:multiLevelType w:val="multilevel"/>${levels(i > 0, start)}</w:abstractNum>`).join('')}${[0, ...starts].map((_, i) => `<w:num w:numId="${i + 1}"><w:abstractNumId w:val="${i}"/></w:num>`).join('')}</w:numbering>`;
  const fld = (type) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;

  const tplToken = tokens.find((t) => t.type === 'html' && TEMPLATE_TAG.test(t.raw.trim()));
  const tplRelPath = tplToken ? tplToken.raw.trim().match(TEMPLATE_TAG)[1] : '';
  if (tplRelPath) {
    let tplBuf;
    try { tplBuf = fs.readFileSync(ctx.resolve(tplRelPath)); } catch { throw new Error(`Template not found in project: ${tplRelPath}`); }
    const { entries, readEntry } = require('./media').parseZipEntries(tplBuf);
    const tplMap = {};
    for (const e of entries) tplMap[e.name] = readEntry(e);
    if (!tplMap['word/document.xml']) throw new Error(`Invalid .docx template: ${tplRelPath}`);

    const tplDoc = tplMap['word/document.xml'].toString('utf8');
    const sectMatch = tplDoc.match(/<w:sectPr\b[\s\S]*<\/w:sectPr>/);
    const sectPr = sectMatch ? sectMatch[0] : `<w:sectPr><w:pgSz w:w="${PAGE.w}" w:h="${PAGE.h}"/><w:pgMar w:top="${PAGE.margin}" w:right="${PAGE.margin}" w:bottom="${PAGE.margin}" w:left="${PAGE.margin}"/></w:sectPr>`;
    const tplDocOpen = tplDoc.match(/<w:document\b[^>]*>/)?.[0] || `<w:document ${W_NS}>`;

    // Keep template design parts (styles, theme, headers, footers, settings, fonts, media)
    const out = {};
    for (const [k, v] of Object.entries(tplMap)) {
      if (k === 'word/document.xml' || k === 'docProps/core.xml' || k === '[Content_Types].xml' || k === 'word/_rels/document.xml.rels') continue;
      out[k] = v;
    }
    // Remap our generated rIds to avoid colliding with template rIds
    let docBody = body;
    const ourRels = [['drops_nums', 'numbering', 'numbering.xml']];
    if (!out['word/styles.xml']) { out['word/styles.xml'] = STYLES; ourRels.push(['drops_styles', 'styles', 'styles.xml']); }
    out['word/numbering.xml'] = numbering;
    for (const [id, type, target, outside] of links) {
      const newId = `drops_${id}`;
      docBody = docBody.split(`r:id="${id}"`).join(`r:id="${newId}"`);
      ourRels.push([newId, type, target, outside]);
    }
    for (const [mPath, mBuf] of Object.entries(media)) {
      if (!out[mPath]) { out[mPath] = mBuf; continue; }
      const alt = mPath.replace(/^word\/media\//, 'word/media/drops_');
      out[alt] = mBuf;
      const base = path.basename(mPath), altBase = path.basename(alt);
      for (const r of ourRels) if (r[2] === `media/${base}`) r[2] = `media/${altBase}`;
    }

    const tplRelsStr = tplMap['word/_rels/document.xml.rels']?.toString('utf8') || '';
    const tplRelItems = [];
    const rRe = /<Relationship\b[^>]*\/>/g;
    let rm;
    while ((rm = rRe.exec(tplRelsStr))) {
      if (/Type="[^"]*\/numbering"/i.test(rm[0])) continue;
      tplRelItems.push(rm[0]);
    }
    const ourRelItems = ourRels.map(([id, type, target, outside]) => `<Relationship Id="${id}" Type="${type.startsWith('http') ? type : `${REL}/${type}`}" Target="${xml(target)}"${outside ? ' TargetMode="External"' : ''}/>`);
    out['word/_rels/document.xml.rels'] = `${XML}<Relationships xmlns="${PKG}/relationships">${[...tplRelItems, ...ourRelItems].join('')}</Relationships>`;

    const tplCt = tplMap['[Content_Types].xml']?.toString('utf8') || '';
    const ctEntries = [...(tplCt.match(/<(?:Default|Override)\b[^>]*\/>/g) || [])];
    const ensureCt = (tag, keyAttr, keyVal) => {
      if (!ctEntries.some((x) => x.includes(`${keyAttr}="${keyVal}"`))) ctEntries.push(tag);
    };
    ensureCt('<Default Extension="png" ContentType="image/png"/>', 'Extension', 'png');
    ensureCt('<Default Extension="jpeg" ContentType="image/jpeg"/>', 'Extension', 'jpeg');
    ensureCt('<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>', 'PartName', '/word/numbering.xml');
    for (const ov of extraOverrides) {
      const pn = ov.match(/PartName="([^"]+)"/)?.[1];
      if (pn) ensureCt(ov, 'PartName', pn);
    }
    out['[Content_Types].xml'] = `${XML}<Types xmlns="${PKG}/content-types">${ctEntries.join('')}</Types>`;
    out['_rels/.rels'] = tplMap['_rels/.rels'] || rootRels('word/document.xml');
    out['docProps/core.xml'] = core(firstTitle(tokens, file));
    out['word/document.xml'] = `${XML}${tplDocOpen}<w:body>${docBody}${sectPr}</w:body></w:document>`;
    return {
      data: zip(out),
      made: { ...countOf(tokens), charts, template: path.basename(tplRelPath) },
      pictures: drawing,
    };
  }

  return {
    data: zip({
      '[Content_Types].xml': contentTypes('wordprocessingml', [['word/document.xml', 'document.main'], ['word/styles.xml', 'styles'], ['word/numbering.xml', 'numbering'], ['word/footer1.xml', 'footer']], '<Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/>' + extraOverrides.join('')),
      '_rels/.rels': rootRels('word/document.xml'),
      'docProps/core.xml': core(firstTitle(tokens, file)),
      'word/document.xml': `${XML}<w:document ${W_NS}><w:body>${body}<w:sectPr><w:footerReference w:type="default" r:id="foot"/><w:pgSz w:w="${PAGE.w}" w:h="${PAGE.h}"/><w:pgMar w:top="${PAGE.margin}" w:right="${PAGE.margin}" w:bottom="${PAGE.margin}" w:left="${PAGE.margin}" w:header="640" w:footer="640" w:gutter="0"/></w:sectPr></w:body></w:document>`,
      'word/_rels/document.xml.rels': rels([['styles', 'styles', 'styles.xml'], ['nums', 'numbering', 'numbering.xml'], ['foot', 'footer', 'footer1.xml'], ...links]),
      'word/styles.xml': STYLES,
      'word/numbering.xml': numbering,
      'word/footer1.xml': `${XML}<w:ftr ${W_NS}><w:p><w:pPr><w:jc w:val="center"/></w:pPr>${fld('begin')}<w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>${fld('separate')}<w:r><w:t>1</w:t></w:r>${fld('end')}</w:p></w:ftr>`,
      ...media,
    }),
    made: { ...countOf(tokens), charts }, pictures: drawing,
  };
}

// ---------- Excel ----------
const colName = (i) => { let s = ''; for (let n = i + 1; n; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
const colIndex = (name) => [...name.toUpperCase()].reduce((n, ch) => n * 26 + (ch.charCodeAt(0) - 64), 0) - 1;

/** Safe recursive-descent evaluator for common Excel formulas so previews show calculated values. */
function evalExcelFormula(formula, getVal) {
  const s = String(formula || '').trim();
  let pos = 0;
  const skip = () => { while (pos < s.length && /\s/.test(s[pos])) pos++; };
  const peek = () => { skip(); return s[pos] || ''; };
  const numOf = (v) => (typeof v === 'number' ? v : typeof v === 'boolean' ? (v ? 1 : 0) : (v === '' || v == null ? 0 : Number(v)));

  const parseRef = (tok) => {
    const m = tok.match(/^\$?([A-Z]{1,3})\$?(\d+)$/i);
    return m ? { c: colIndex(m[1]), r: Number(m[2]) - 1 } : null;
  };
  const rangeVals = (a, b) => {
    const out = [];
    for (let r = Math.min(a.r, b.r); r <= Math.max(a.r, b.r); r++) {
      for (let c = Math.min(a.c, b.c); c <= Math.max(a.c, b.c); c++) out.push(getVal(r, c));
    }
    return out;
  };
  const numsIn = (args) => args.flat().filter((v) => typeof v === 'number' && Number.isFinite(v));

  const callFn = (name, rawArgs) => {
    const fn = name.toUpperCase();
    const nums = numsIn(rawArgs);
    switch (fn) {
      case 'SUM': return nums.reduce((a, b) => a + b, 0);
      case 'PRODUCT': return nums.length ? nums.reduce((a, b) => a * b, 1) : 0;
      case 'AVERAGE': case 'AVG': return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : undefined;
      case 'MIN': return nums.length ? Math.min(...nums) : 0;
      case 'MAX': return nums.length ? Math.max(...nums) : 0;
      case 'COUNT': return nums.length;
      case 'COUNTA': return rawArgs.flat().filter((v) => v !== '' && v !== undefined && v !== null).length;
      case 'MEDIAN': {
        if (!nums.length) return undefined;
        const sorted = [...nums].sort((a, b) => a - b);
        const mid = Math.floor(sorted.length / 2);
        return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
      }
      case 'ROUND': { const n = numOf(rawArgs[0]), d = Math.trunc(numOf(rawArgs[1] ?? 0)); const f = 10 ** d; return Math.round(n * f) / f; }
      case 'ABS': return Math.abs(numOf(rawArgs[0]));
      case 'INT': return Math.floor(numOf(rawArgs[0]));
      case 'FLOOR': { const n = numOf(rawArgs[0]), sig = numOf(rawArgs[1] ?? 1); return sig ? Math.floor(n / sig) * sig : 0; }
      case 'CEILING': { const n = numOf(rawArgs[0]), sig = numOf(rawArgs[1] ?? 1); return sig ? Math.ceil(n / sig) * sig : 0; }
      case 'SQRT': { const n = numOf(rawArgs[0]); return n >= 0 ? Math.sqrt(n) : undefined; }
      case 'POWER': return numOf(rawArgs[0]) ** numOf(rawArgs[1]);
      case 'IF': return rawArgs[0] ? (rawArgs[1] ?? true) : (rawArgs[2] ?? false);
      case 'AND': return rawArgs.flat().every(Boolean);
      case 'OR': return rawArgs.flat().some(Boolean);
      case 'NOT': return !rawArgs[0];
      case 'LEN': return String(rawArgs[0] ?? '').length;
      case 'TRIM': return String(rawArgs[0] ?? '').trim().replace(/\s+/g, ' ');
      case 'UPPER': return String(rawArgs[0] ?? '').toUpperCase();
      case 'LOWER': return String(rawArgs[0] ?? '').toLowerCase();
      case 'CONCAT': case 'CONCATENATE': return rawArgs.flat().map((v) => (v == null ? '' : String(v))).join('');
      default: throw new Error('unsupported');
    }
  };

  let expr;
  const primary = () => {
    skip();
    if (s[pos] === '(') { pos++; const v = expr(); skip(); if (s[pos] !== ')') throw new Error(')'); pos++; return v; }
    if (s[pos] === '"') {
      pos++;
      let str = '';
      while (pos < s.length) {
        if (s[pos] === '"' && s[pos + 1] === '"') { str += '"'; pos += 2; }
        else if (s[pos] === '"') { pos++; return str; }
        else str += s[pos++];
      }
      throw new Error('"');
    }
    const numM = s.slice(pos).match(/^(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?%?/i);
    if (numM) {
      pos += numM[0].length;
      return numM[0].endsWith('%') ? Number(numM[0].slice(0, -1)) / 100 : Number(numM[0]);
    }
    const idM = s.slice(pos).match(/^\$?[A-Z_][A-Z0-9_.$]*/i);
    if (!idM) throw new Error('token');
    const id = idM[0];
    pos += id.length;
    if (peek() === '(') {
      pos++;
      const args = [];
      if (peek() !== ')') {
        while (true) {
          skip();
          const rangeM = s.slice(pos).match(/^(\$?[A-Z]{1,3}\$?\d+)\s*:\s*(\$?[A-Z]{1,3}\$?\d+)/i);
          if (rangeM) {
            const ahead = s.slice(pos + rangeM[0].length).trimStart()[0];
            if (!ahead || ahead === ',' || ahead === ')') {
              pos += rangeM[0].length;
              args.push(rangeVals(parseRef(rangeM[1]), parseRef(rangeM[2])));
            } else args.push(expr());
          } else args.push(expr());
          if (peek() === ',') { pos++; continue; }
          break;
        }
      }
      if (peek() !== ')') throw new Error(')');
      pos++;
      return callFn(id, args);
    }
    if (/^true$/i.test(id)) return true;
    if (/^false$/i.test(id)) return false;
    const ref = parseRef(id);
    if (ref) return getVal(ref.r, ref.c);
    throw new Error('id');
  };
  const unary = () => { const c = peek(); if (c === '+') { pos++; return numOf(unary()); } if (c === '-') { pos++; return -numOf(unary()); } return primary(); };
  const power = () => { let v = unary(); while (peek() === '^') { pos++; v = numOf(v) ** numOf(unary()); } return v; };
  const mult = () => {
    let v = power();
    while (peek() === '*' || peek() === '/') {
      const op = s[pos++];
      const r = numOf(power());
      if (op === '*') v = numOf(v) * r;
      else { if (r === 0) return undefined; v = numOf(v) / r; }
    }
    return v;
  };
  const add = () => {
    let v = mult();
    while (peek() === '+' || peek() === '-') {
      const op = s[pos++];
      const r = numOf(mult());
      v = op === '+' ? numOf(v) + r : numOf(v) - r;
    }
    return v;
  };
  const concat = () => { let v = add(); while (peek() === '&') { pos++; v = String(v ?? '') + String(add() ?? ''); } return v; };
  expr = () => {
    let v = concat();
    skip();
    const cmpM = s.slice(pos).match(/^(<=|>=|<>|=|<|>)/);
    if (cmpM) {
      pos += cmpM[1].length;
      const r = concat();
      const op = cmpM[1];
      if (op === '=') v = v === r;
      else if (op === '<>') v = v !== r;
      else if (op === '<') v = numOf(v) < numOf(r);
      else if (op === '>') v = numOf(v) > numOf(r);
      else if (op === '<=') v = numOf(v) <= numOf(r);
      else if (op === '>=') v = numOf(v) >= numOf(r);
    }
    return v;
  };
  try {
    const res = expr();
    skip();
    if (pos !== s.length) return undefined;
    if (typeof res === 'number' && !Number.isFinite(res)) return undefined;
    return res;
  } catch { return undefined; }
}
// Formulas that reach out of the sheet (the web, other files, programs) stay text: the content may come from a web page.
const REACHES_OUT = /\b(?:WEBSERVICE|FILTERXML|RTD|CALL|REGISTER(?:\.ID)?|DDE|IMAGE|IMPORT\w*|HYPERLINK|INDIRECT)\s*\(|[|[\]]|https?:|\\\\/i;

/** What a cell means: "1,200" is a number, "12%" a share, "2026-12-20" a day; "01711…" and long ids stay as written. */
function cellOf(text) {
  const s = text.trim();
  if (!s) return { kind: 'empty' };
  if (s[0] === '=' && s.length > 1) return REACHES_OUT.test(s) ? { kind: 'text', value: s, blocked: true } : { kind: 'formula', value: s.slice(1) };
  const day = s.match(/^(\d{4})-(\d\d)-(\d\d)$/);
  if (day) {
    const at = new Date(Date.UTC(+day[1], +day[2] - 1, +day[3]));
    if (+day[1] > 1900 && at.toISOString().slice(0, 10) === s) return { kind: 'number', value: at.getTime() / 86_400_000 + 25_569, format: 'yyyy-mm-dd' };
  }
  const m = s.match(/^(-?)([$€£৳₹¥]?)\s?(-?)(\d{1,3}(?:,\d{2,3})+|\d+)(\.\d+)?\s?(%?)$/);
  if (!m || (m[1] && m[3])) return { kind: 'text', value: s };
  const digits = m[4].replace(/,/g, '');
  if ((digits.length > 1 && digits[0] === '0') || digits.length + (m[5]?.length || 0) > 15) return { kind: 'text', value: s };
  const value = Number(`${m[1] || m[3]}${digits}${m[5] || ''}`), places = m[5] ? `.${'0'.repeat(Math.min(6, m[5].length - 1))}` : '';
  if (m[6]) return { kind: 'number', value: Number((value / 100).toPrecision(15)), format: `0${places}%` };
  if (m[2]) return { kind: 'number', value, format: `"${m[2]}"#,##0${places}` };
  return { kind: 'number', value, format: m[4].includes(',') ? `#,##0${places}` : places ? `0${places}` : '' };
}

function csvRows(text) {
  const rows = [[]];
  let cell = '', quoted = false;
  const s = String(text).replace(/^\ufeff/, '').replace(/\r\n?/g, '\n').trim(), sep = s.split('\n')[0].includes('\t') ? '\t' : ',';
  const endCell = () => { rows[rows.length - 1].push(cell); cell = ''; };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (s[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === sep) endCell();
    else if (c === '\n') { endCell(); rows.push([]); } else cell += c;
  }
  endCell();
  return rows;
}

/** Markdown tables, each under its "# Sheet name" heading, or plain CSV. */
function sheetsOf(text, file) {
  const BOLD_CELL = /^(\*\*|__)([\s\S]+)\1$/;
  const cells = (row) => row.map((c) => {
    const raw = c.text.trim();
    return { bold: BOLD_CELL.test(raw), text: plain(raw.replace(BOLD_CELL, '$2').replace(/^`([\s\S]*)`$/, '$1').replace(/<br\s*\/?>/gi, '\n').replace(/\\([|*_`\\])/g, '$1')) };
  });
  const sheets = [];
  let name = '', pendingChart = null, dropped = false;
  for (const t of lexer(text)) {
    if (t.type === 'heading') name = plain(t.text).replace(/[*_`]/g, '');
    else if (t.type === 'html' && CHART_TAG.test(t.raw.trim())) {
      const m = t.raw.trim().match(CHART_TAG);
      const spec = { kind: (m?.[1] || 'column').toLowerCase(), title: m?.[2] || '' };
      if (sheets.length && !sheets[sheets.length - 1].chart) sheets[sheets.length - 1].chart = spec;
      else pendingChart = spec;
    } else if (t.type === 'table') {
      sheets.push({ name, align: t.align, rows: [cells(t.header), ...t.rows.map(cells)], chart: pendingChart });
      name = ''; pendingChart = null;
    } else if (t.type !== 'space') dropped = true;
  }
  if (sheets.length) return { sheets, dropped };
  const rows = csvRows(text);
  if (rows.length < 2 || rows[0].length < 2) throw new Error('An .xlsx file needs at least one Markdown table (| Name | Price |, then |---|---|, then the rows), each under a "# Sheet name" heading, or CSV lines.');
  return { sheets: [{ name: nameOnly(file), align: [], rows: rows.map((r) => r.map((c) => ({ text: c, bold: false }))) }], dropped: false };
}

function xlsx(text, file, ctx) {
  const { sheets, dropped } = sheetsOf(text, file);
  if (dropped) ctx.notes.add('text outside the tables was left out: a sheet holds only tables and their headings');
  const formats = [], looks = ['|none|']; // the first is Excel's own default and stays plain
  const look = (format, kind, align) => {
    const key = [format, kind || '', align].join('|');
    if (!looks.includes(key)) looks.push(key);
    if (format && !formats.includes(format)) formats.push(format);
    return looks.indexOf(key);
  };
  const used = new Set();
  let formulas = 0, charts = 0;
  const chartFiles = {}, chartOverrides = [];
  const parts = sheets.map((sheet, n) => {
    let name = sheet.name.replace(/[\\/?*[\]:]/g, ' ').replace(/^'+|'+$/g, '').trim().slice(0, 31) || `Sheet${n + 1}`;
    for (let k = 2, base = name; used.has(name.toLowerCase()); k++) name = `${base.slice(0, 26)} (${k})`;
    used.add(name.toLowerCase());
    const cols = Math.max(...sheet.rows.map((r) => r.length)), width = Array(cols).fill(8), lastFormat = [];
    const parsed = sheet.rows.map((r, y) => r.map((c) => {
      const said = c.text.trim();
      const v = y ? cellOf(c.text) : said ? { kind: 'text', value: said } : { kind: 'empty' };
      return { c, said, v };
    }));
    const calc = new Map();
    for (let r = 0; r < parsed.length; r++) {
      for (let c = 0; c < parsed[r].length; c++) {
        const { v } = parsed[r][c];
        if (v.kind === 'number') calc.set(`${r},${c}`, v.value);
        else if (v.kind === 'text') calc.set(`${r},${c}`, v.value);
      }
    }
    for (let pass = 0; pass < 12; pass++) {
      let changed = false;
      for (let r = 0; r < parsed.length; r++) {
        for (let c = 0; c < parsed[r].length; c++) {
          const { v } = parsed[r][c];
          if (v.kind !== 'formula') continue;
          const next = evalExcelFormula(v.value, (rr, cc) => calc.get(`${rr},${cc}`));
          if (next !== undefined && calc.get(`${r},${c}`) !== next) { calc.set(`${r},${c}`, next); changed = true; }
        }
      }
      if (!changed) break;
    }
    const rows = parsed.map((r, y) => `<row r="${y + 1}">${r.map(({ c, said, v }, x) => {
      if (v.blocked) ctx.notes.add(`"${said.slice(0, 60)}" was kept as text: formulas may not reach outside the file`);
      const shown = Math.max(...c.text.split('\n').map((l) => [...l].length));
      width[x] = Math.max(width[x], v.kind === 'formula' ? 13 : Math.min(60, shown + 3));
      // A formula looks like the numbers above it, or like the first cell it uses (price x count is money; a ratio is not).
      if (v.kind === 'formula') {
        const from = /\/|COUNT/i.test(v.value) ? undefined : v.value.match(/\$?([A-Z]{1,3})\$?\d/)?.[1];
        lastFormat[x] ??= lastFormat[[...Array(cols).keys()].find((i) => colName(i) === from) ?? -1];
      } else if (v.kind === 'number') lastFormat[x] = v.format;
      const ref = `${colName(x)}${y + 1}`, s = look((v.kind === 'formula' ? lastFormat[x] : v.format) || '', y ? c.bold && 'b' : 'head', sheet.align[x] || (v.format === 'yyyy-mm-dd' ? 'left' : ''));
      if (v.kind === 'empty') return `<c r="${ref}" s="${s}"/>`;
      if (v.kind === 'number') return `<c r="${ref}" s="${s}"><v>${v.value}</v></c>`;
      if (v.kind === 'formula') {
        formulas++;
        const cached = calc.get(`${y},${x}`);
        if (typeof cached === 'number' && Number.isFinite(cached)) return `<c r="${ref}" s="${s}"><f>${xml(v.value)}</f><v>${cached}</v></c>`;
        if (typeof cached === 'boolean') return `<c r="${ref}" s="${s}" t="b"><f>${xml(v.value)}</f><v>${cached ? 1 : 0}</v></c>`;
        if (typeof cached === 'string') return `<c r="${ref}" s="${s}" t="str"><f>${xml(v.value)}</f><v>${xml(cached)}</v></c>`;
        return `<c r="${ref}" s="${s}"><f>${xml(v.value)}</f></c>`;
      }
      return `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${xml(v.value)}</t></is></c>`;
    }).join('')}</row>`).join('');
    let drawingXml = '';
    if (sheet.chart) {
      const cd = chartDataFromRows(sheet.rows, name);
      if (!cd) ctx.notes.add('chart skipped: table needs at least one numeric column');
      else {
        charts++;
        const cPath = `xl/charts/chart${charts}.xml`, dPath = `xl/drawings/drawing${charts}.xml`;
        chartFiles[cPath] = buildChartXml({ ...sheet.chart, ...cd });
        chartFiles[dPath] = `${XML}<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><xdr:twoCellAnchor><xdr:from><xdr:col>${cols + 1}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>1</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>${cols + 9}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>16</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${charts + 1}" name="Chart ${charts}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="${REL}" r:id="rId1"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor></xdr:wsDr>`;
        chartFiles[`xl/drawings/_rels/drawing${charts}.xml.rels`] = rels([['rId1', 'chart', `../charts/chart${charts}.xml`]]);
        chartFiles[`xl/worksheets/_rels/sheet${n + 1}.xml.rels`] = rels([['rId1', 'drawing', `../drawings/drawing${charts}.xml`]]);
        chartOverrides.push(`<Override PartName="/${dPath}" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`, `<Override PartName="/${cPath}" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`);
        drawingXml = '<drawing r:id="rId1"/>';
      }
    }
    const wide = width.reduce((a, b) => a + b, 0) > 95;
    return { name, body: `${XML}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><dimension ref="A1:${colName(cols - 1)}${sheet.rows.length}"/><sheetViews><sheetView${n ? '' : ' tabSelected="1"'} workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>${width.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${rows}</sheetData><pageSetup paperSize="9" orientation="${wide ? 'landscape' : 'portrait'}" fitToHeight="0"/>${drawingXml}</worksheet>` };
  });
  const xfs = looks.map((key) => {
    const [format, kind, align] = key.split('|');
    return `<xf numFmtId="${format ? 164 + formats.indexOf(format) : 0}" fontId="${['b', 'head'].includes(kind) ? 1 : 0}" fillId="${kind === 'head' ? 2 : 0}" borderId="${key === looks[0] ? 0 : 1}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment${align ? ` horizontal="${align}"` : ''} vertical="top" wrapText="1"/></xf>`;
  });
  const font = (b) => `<font>${b}<sz val="11"/><name val="Calibri"/></font>`;
  return {
    data: zip({
      '[Content_Types].xml': contentTypes('spreadsheetml', [['xl/workbook.xml', 'sheet.main'], ['xl/styles.xml', 'styles'], ...parts.map((_, i) => [`xl/worksheets/sheet${i + 1}.xml`, 'worksheet'])], chartOverrides.join('')),
      '_rels/.rels': rootRels('xl/workbook.xml'),
      'docProps/core.xml': core(nameOnly(file)),
      'xl/workbook.xml': `${XML}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><bookViews><workbookView/></bookViews><sheets>${parts.map((s, i) => `<sheet name="${xml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets><calcPr calcId="0" fullCalcOnLoad="1"/></workbook>`,
      'xl/_rels/workbook.xml.rels': rels([...parts.map((_, i) => [`rId${i + 1}`, 'worksheet', `worksheets/sheet${i + 1}.xml`]), ['styles', 'styles', 'styles.xml']]),
      'xl/styles.xml': `${XML}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${formats.length ? `<numFmts count="${formats.length}">${formats.map((f, i) => `<numFmt numFmtId="${164 + i}" formatCode="${xml(f)}"/>`).join('')}</numFmts>` : ''}<fonts count="2">${font('')}${font('<b/>')}</fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF3F4F6"/></patternFill></fill></fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border>${['left', 'right', 'top', 'bottom'].map((side) => `<${side} style="thin"><color rgb="FFD1D5DB"/></${side}>`).join('')}<diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs></styleSheet>`,
      ...Object.fromEntries(parts.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, s.body])),
      ...chartFiles,
    }),
    made: { sheets: parts.map((s, i) => `${s.name} (${sheets[i].rows.length - 1} rows)`), formulas, charts }, pictures: 0,
  };
}

// ---------- PDF ----------
const PDF_CSS = `@page{size:A4;margin:20mm 20mm 18mm}*{box-sizing:border-box}body{margin:0;font:11pt/1.5 Calibri,"Segoe UI","Nirmala UI","Noto Sans Bengali",Arial,sans-serif;color:#1f2937;overflow-wrap:anywhere}
h1,h2,h3,h4,h5,h6{color:#111827;line-height:1.25;margin:1.3em 0 .4em;break-after:avoid}h1{font-size:20pt}body>h1:first-child{font-size:24pt;margin-top:0}h2{font-size:15pt}h3{font-size:12.5pt}h4,h5,h6{font-size:11pt}p{margin:0 0 .65em}ul,ol{margin:0 0 .7em;padding-left:1.6em}li{margin:.15em 0}li>p{margin:0 0 .25em}li:has(>input){list-style:none;margin-left:-1.3em}
table{border-collapse:collapse;width:100%;margin:.4em 0 1em;font-size:10pt}th,td{border:1px solid #d1d5db;padding:5px 8px;text-align:left;vertical-align:top}[align=right]{text-align:right}[align=center]{text-align:center}th{background:#f3f4f6}thead{display:table-header-group}tr,img{break-inside:avoid}
code,pre{font-family:Consolas,"Courier New",monospace;font-size:9.5pt;background:#f3f4f6}code{padding:1px 4px;border-radius:3px}pre{padding:10px 12px;white-space:pre-wrap;border-radius:6px}pre code{padding:0}blockquote{margin:0 0 .8em;padding:.1em 0 .1em 14px;border-left:3px solid #d1d5db;color:#4b5563}img{max-width:100%;max-height:220mm}a{color:#1d4ed8}hr{border:0;border-top:1px solid #d1d5db;margin:1.2em 0}.page{break-after:page}`;

async function pdf(text, file, ctx) {
  const trimmed = String(text ?? '').trim();
  const pdfTools = require('./pdf-tools');
  const mergeM = trimmed.match(/^<!--\s*pdf-merge\s*:\s*([\s\S]+?)\s*-->/i);
  if (mergeM) {
    const paths = mergeM[1].split(/[,\n]+/).map((s) => s.trim()).filter(Boolean);
    const bufs = paths.map((p) => {
      try { return fs.readFileSync(ctx.resolve(p)); } catch { throw new Error(`PDF not found in project: ${p}`); }
    });
    const { data, pageCount } = pdfTools.mergePdfs(bufs);
    return { data, made: { pages: pageCount, headings: 0, tables: 0 }, pictures: 0 };
  }
  const splitM = trimmed.match(/^<!--\s*pdf-split\s*:\s*(.+?)\s+pages="([^"]+)"\s*-->/i);
  if (splitM) {
    let srcBuf;
    try { srcBuf = fs.readFileSync(ctx.resolve(splitM[1].trim())); } catch { throw new Error(`PDF not found in project: ${splitM[1].trim()}`); }
    const { data, pageCount } = pdfTools.splitPdf(srcBuf, splitM[2]);
    return { data, made: { pages: pageCount, headings: 0, tables: 0 }, pictures: 0 };
  }
  const fillM = trimmed.match(/^<!--\s*pdf-fill\s*:\s*(.+?)\s*-->\s*([\s\S]*)$/i);
  if (fillM) {
    let srcBuf;
    try { srcBuf = fs.readFileSync(ctx.resolve(fillM[1].trim())); } catch { throw new Error(`PDF not found in project: ${fillM[1].trim()}`); }
    const body = fillM[2].trim();
    let fields = {};
    if (body.startsWith('{')) {
      try { fields = JSON.parse(body); } catch { throw new Error('pdf-fill body must be valid JSON or "Field: Value" lines.'); }
    } else {
      for (const line of body.split('\n')) {
        const kv = line.match(/^([^:=]+)\s*[:=]\s*(.+)$/);
        if (kv) fields[kv[1].trim()] = kv[2].trim();
      }
    }
    const { data, filled } = pdfTools.fillPdfForm(srcBuf, fields);
    ctx.notes.add(`filled ${filled.length} form field(s): ${filled.join(', ')}`);
    return { data, made: { pages: 1, headings: 0, tables: 0 }, pictures: 0 };
  }

  const tokens = lexer(text), { Marked } = require('marked');
  let pictures = 0;
  const md = new Marked({ renderer: {
    html: (t) => (PAGE_BREAK.test(t.raw.trim()) ? '<div class="page"></div>' : LINE_BREAK.test(t.raw.trim()) ? '<br>' : t.block ? `<p>${xml(htmlText(t.raw, ctx.notes))}</p>` : xml(inlineHtml(t.raw))),
    image: (t) => {
      const img = loadImage(t.href, ctx);
      if (!img) return `<em>[${xml(plain(t.text) || 'picture')}]</em>`;
      pictures++;
      return `<img alt="${xml(plain(t.text))}" src="data:image/${img.type};base64,${img.data.toString('base64')}">`;
    },
  } });
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${xml(firstTitle(tokens, file))}</title><style>${PDF_CSS}</style></head><body>${md.parser(tokens)}</body></html>`;
  const browser = await require('./browser').launch([]);
  try {
    // Only this text: no scripts, and no request leaves the page.
    const context = await browser.newContext({ javaScriptEnabled: false });
    await context.route('**/*', (route) => route.abort());
    const page = await context.newPage();
    await page.setContent(html, { waitUntil: 'load', timeout: 20_000 });
    const data = await page.pdf({ preferCSSPageSize: true, printBackground: true, displayHeaderFooter: true, headerTemplate: '<span></span>', tagged: true, outline: true,
      footerTemplate: '<div style="width:100%;text-align:center;font:9px Calibri,Arial;color:#6b7280"><span class="pageNumber"></span></div>' });
    const pages = (data.toString('latin1').match(/\/Type\s*\/Page\b(?!s)/g) || []).length;
    return { data: Buffer.concat([data, Buffer.from(PDF_MARK)]), made: { pages, ...countOf(tokens) }, pictures };
  } finally { await browser.close().catch(() => {}); }
}

// ---------- PowerPoint ----------
const P_NS = `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${REL}" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"`;
const PPT_THEME = `${XML}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="DROPs Theme"><a:themeElements><a:clrScheme name="DROPs"><a:dk1><a:srgbClr val="111827"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1F2937"/></a:dk2><a:lt2><a:srgbClr val="F3F4F6"/></a:lt2><a:accent1><a:srgbClr val="1D4ED8"/></a:accent1><a:accent2><a:srgbClr val="0F766E"/></a:accent2><a:accent3><a:srgbClr val="B45309"/></a:accent3><a:accent4><a:srgbClr val="6D28D9"/></a:accent4><a:accent5><a:srgbClr val="BE123C"/></a:accent5><a:accent6><a:srgbClr val="0369A1"/></a:accent6><a:hlink><a:srgbClr val="1D4ED8"/></a:hlink><a:folHlink><a:srgbClr val="4338CA"/></a:folHlink></a:clrScheme><a:fontScheme name="DROPs"><a:majorFont><a:latin typeface="Calibri"/><a:ea typeface="Calibri"/><a:cs typeface="Nirmala UI"/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface="Calibri"/><a:cs typeface="Nirmala UI"/></a:minorFont></a:fontScheme><a:fmtScheme name="DROPs"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="28575"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
const PPT_LAYOUT = `${XML}<p:sldLayout ${P_NS} type="blank" preserve="1"><p:cSld name="Blank"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;
const PPT_MASTER = `${XML}<p:sldMaster ${P_NS}><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle><a:lvl1pPr algn="l"><a:defRPr sz="2800" b="1"><a:solidFill><a:srgbClr val="111827"/></a:solidFill><a:latin typeface="Calibri"/><a:cs typeface="Nirmala UI"/></a:defRPr></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr marL="342900" indent="-228600"><a:defRPr sz="1600"><a:solidFill><a:srgbClr val="1F2937"/></a:solidFill><a:latin typeface="Calibri"/><a:cs typeface="Nirmala UI"/></a:defRPr></a:lvl1pPr></p:bodyStyle><p:otherStyle><a:defPPr><a:defRPr sz="1400"><a:solidFill><a:srgbClr val="1F2937"/></a:solidFill></a:defRPr></a:defPPr></p:otherStyle></p:txStyles></p:sldMaster>`;

function pptRuns(tokens, { sz = 1600, bold = false, italic = false, color = '1F2937', mono = false } = {}) {
  const out = [];
  const add = (text, s) => {
    const clean = plain(text);
    if (!clean) return;
    const parts = clean.split('\n');
    parts.forEach((p, idx) => {
      if (idx) out.push('<a:br/>');
      if (!p) return;
      const font = s.mono ? 'Consolas' : 'Calibri';
      out.push(`<a:r><a:rPr lang="en-US" sz="${s.sz}"${s.bold ? ' b="1"' : ''}${s.italic ? ' i="1"' : ''}${s.underline ? ' u="sng"' : ''} dirty="0"><a:solidFill><a:srgbClr val="${s.color}"/></a:solidFill><a:latin typeface="${font}"/><a:ea typeface="${font}"/><a:cs typeface="${s.mono ? 'Consolas' : 'Nirmala UI'}"/></a:rPr><a:t>${xml(p)}</a:t></a:r>`);
    });
  };
  const walk = (list, s) => {
    for (const t of list || []) {
      if (t.type === 'strong') walk(t.tokens, { ...s, bold: true });
      else if (t.type === 'em') walk(t.tokens, { ...s, italic: true });
      else if (t.type === 'codespan') add(t.text, { ...s, mono: true, color: '111827' });
      else if (t.type === 'link') walk(t.tokens, { ...s, color: '1D4ED8', underline: true });
      else if (t.type === 'del') walk(t.tokens, s);
      else if (t.type === 'br') out.push('<a:br/>');
      else if (t.type === 'html') add(inlineHtml(t.raw), s);
      else if (t.type === 'text' && t.tokens) walk(t.tokens, s);
      else add(t.text ?? t.raw ?? '', s);
    }
  };
  walk(tokens, { sz, bold, italic, color, mono, underline: false });
  return out.join('') || `<a:endParaRPr lang="en-US" sz="${sz}"/>`;
}

function pptTextBox(id, name, x, y, cx, cy, paragraphsXml, { fill = '' } = {}) {
  const fillXml = fill ? `<a:solidFill><a:srgbClr val="${fill}"/></a:solidFill>` : '<a:noFill/>';
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${xml(name)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fillXml}<a:ln><a:noFill/></a:ln></p:spPr><p:txBody><a:bodyPr wrap="square" rtlCol="0" lIns="91440" tIns="45720" rIns="91440" bIns="45720"/><a:lstStyle/>${paragraphsXml}</p:txBody></p:sp>`;
}

function pptTable(id, x, y, cx, cy, tbl) {
  const cols = tbl.header.length || 1;
  const colW = Math.max(457200, Math.floor(cx / cols));
  const grid = Array.from({ length: cols }, () => `<a:gridCol w="${colW}"/>`).join('');
  const allRows = [tbl.header, ...tbl.rows];
  const rowH = Math.max(320000, Math.min(540000, Math.floor(cy / allRows.length)));
  const bdr = (side) => `<a:ln${side} w="12700" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:srgbClr val="D1D5DB"/></a:solidFill></a:ln${side}>`;
  const cellBorders = `${bdr('L')}${bdr('R')}${bdr('T')}${bdr('B')}`;
  const trXml = allRows.map((row, ri) => {
    const isHead = ri === 0;
    const cells = Array.from({ length: cols }, (_, ci) => {
      const c = row[ci] || { tokens: [] };
      const align = tbl.align?.[ci] === 'right' ? 'r' : tbl.align?.[ci] === 'center' ? 'ctr' : 'l';
      const runs = pptRuns(c.tokens, { sz: 1300, bold: isHead, color: isHead ? '111827' : '1F2937' });
      const bg = isHead ? 'F3F4F6' : (ri % 2 === 0 ? 'F9FAFB' : 'FFFFFF');
      return `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr algn="${align}"/>${runs}</a:p></a:txBody><a:tcPr marL="91440" marR="91440" marT="45720" marB="45720" anchor="ctr">${cellBorders}<a:solidFill><a:srgbClr val="${bg}"/></a:solidFill></a:tcPr></a:tc>`;
    }).join('');
    return `<a:tr h="${rowH}">${cells}</a:tr>`;
  }).join('');
  return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Table ${id}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${rowH * allRows.length}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1" bandRow="1"/><a:tblGrid>${grid}</a:tblGrid>${trXml}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
}

function pptPicture(id, rId, img, box) {
  const scale = Math.min(box.cx / img.w, box.cy / img.h);
  const cx = Math.max(1, Math.round(img.w * scale));
  const cy = Math.max(1, Math.round(img.h * scale));
  const x = Math.round(box.x + (box.cx - cx) / 2);
  const y = Math.round(box.y + (box.cy - cy) / 2);
  return `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Picture ${id}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${rId}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
}

function pptx(text, file, ctx) {
  const tokens = lexer(text);
  const slides = [];
  let cur = null;
  const ensureSlide = (title = '') => {
    if (!cur) { cur = { title, blocks: [], images: [] }; slides.push(cur); }
    return cur;
  };
  const pushList = (list, level, out) => {
    for (const item of list.items || []) {
      const inline = [];
      for (const sub of item.tokens || []) {
        if (sub.type === 'text' && sub.tokens) inline.push(...sub.tokens);
        else if (sub.type === 'paragraph' && sub.tokens) inline.push(...sub.tokens);
        else if (sub.type !== 'list' && sub.type !== 'space') inline.push(sub);
      }
      const prefix = item.task ? `${item.checked ? '☑' : '☐'} ` : '';
      if (prefix) inline.unshift({ type: 'text', text: prefix });
      if (inline.length) out.push({ kind: 'bullet', level, ordered: !!list.ordered, tokens: inline });
      for (const sub of item.tokens || []) if (sub.type === 'list') pushList(sub, Math.min(level + 1, 4), out);
    }
  };
  const fallbackTitle = firstTitle(tokens, file);
  let tableCount = 0;
  for (const t of tokens) {
    if (t.type === 'space') continue;
    if (t.type === 'heading') {
      cur = { title: plain(t.text).replace(/[*_`]/g, ''), blocks: [], images: [] };
      slides.push(cur);
      continue;
    }
    if (t.type === 'hr' || (t.type === 'html' && PAGE_BREAK.test(t.raw.trim()))) {
      cur = null;
      continue;
    }
    const s = ensureSlide(slides.length ? '' : fallbackTitle);
    if (t.type === 'paragraph') {
      const kept = [];
      for (const sub of t.tokens || []) {
        if (sub.type === 'image') {
          const img = loadImage(sub.href, ctx);
          if (img) s.images.push(img);
          else kept.push({ type: 'em', tokens: [{ type: 'text', text: `[${plain(sub.text) || 'picture'}]` }] });
        } else kept.push(sub);
      }
      if (kept.length) s.blocks.push({ kind: 'p', tokens: kept });
    } else if (t.type === 'list') {
      pushList(t, 0, s.blocks);
    } else if (t.type === 'table') {
      tableCount++;
      s.blocks.push({ kind: 'table', table: t });
    } else if (t.type === 'code') {
      s.blocks.push({ kind: 'code', text: t.text });
    } else if (t.type === 'blockquote') {
      s.blocks.push({ kind: 'quote', text: plain(t.text) });
    } else if (t.type === 'html' && !LINE_BREAK.test(t.raw.trim())) {
      const txt = htmlText(t.raw, ctx.notes);
      if (txt) s.blocks.push({ kind: 'p', tokens: [{ type: 'text', text: txt }] });
    }
  }
  if (!slides.length) slides.push({ title: fallbackTitle, blocks: [], images: [] });

  const mediaFiles = {};
  const usedExts = new Set();
  let imgCounter = 0;
  const slideFiles = {};
  const slideRelFiles = {};
  const contentParts = [
    ['ppt/presentation.xml', 'presentationml.presentation.main'],
    ['ppt/slideMasters/slideMaster1.xml', 'presentationml.slideMaster'],
    ['ppt/slideLayouts/slideLayout1.xml', 'presentationml.slideLayout'],
    ['ppt/theme/theme1', 'theme'], // handled below via override
  ];
  // Build each slide
  const MX = 685800, SW = 12192000;
  slides.forEach((s, idx) => {
    const shapes = [];
    let shapeId = 2;
    if (s.title) {
      shapes.push(pptTextBox(shapeId++, 'Title', MX, 457200, SW - 2 * MX, 780000, `<a:p>${pptRuns([{ type: 'text', text: s.title }], { sz: 2800, bold: true, color: '111827' })}</a:p>`));
    }
    const contentTop = s.title ? 1371600 : 548640;
    const contentH = 6400800 - contentTop;
    const hasImgs = s.images.length > 0;
    const hasBlocks = s.blocks.length > 0;
    const textW = hasImgs ? 6400000 : SW - 2 * MX;
    const textBlocks = s.blocks.filter((b) => b.kind !== 'table');
    const tables = s.blocks.filter((b) => b.kind === 'table');

    let curY = contentTop;
    if (textBlocks.length) {
      const boxH = tables.length ? Math.floor(contentH * 0.48) : contentH;
      const pXml = textBlocks.map((b) => {
        if (b.kind === 'bullet') {
          const marL = 342900 + b.level * 274320;
          const bu = b.ordered ? '<a:buAutoNum type="arabicPeriod"/>' : '<a:buChar char="•"/>';
          return `<a:p><a:pPr lvl="${b.level}" marL="${marL}" indent="-228600" spcAft="800">${bu}</a:pPr>${pptRuns(b.tokens, { sz: 1600 })}</a:p>`;
        }
        if (b.kind === 'code') {
          return `<a:p><a:pPr spcAft="1000"/><a:r><a:rPr lang="en-US" sz="1200" dirty="0"><a:solidFill><a:srgbClr val="111827"/></a:solidFill><a:latin typeface="Consolas"/><a:cs typeface="Consolas"/></a:rPr><a:t>${xml(b.text)}</a:t></a:r></a:p>`;
        }
        if (b.kind === 'quote') {
          return `<a:p><a:pPr marL="228600" spcAft="1000"/><a:r><a:rPr lang="en-US" sz="1500" i="1" dirty="0"><a:solidFill><a:srgbClr val="4B5563"/></a:solidFill><a:latin typeface="Calibri"/><a:cs typeface="Nirmala UI"/></a:rPr><a:t>${xml(b.text)}</a:t></a:r></a:p>`;
        }
        return `<a:p><a:pPr spcAft="1000"/>${pptRuns(b.tokens, { sz: 1600 })}</a:p>`;
      }).join('');
      shapes.push(pptTextBox(shapeId++, 'Body', MX, curY, textW, boxH, pXml));
      curY += boxH + 150000;
    }
    if (tables.length) {
      const eachH = Math.max(900000, Math.floor((contentTop + contentH - curY) / tables.length));
      for (const tb of tables) {
        shapes.push(pptTable(shapeId++, MX, curY, textW, eachH - 120000, tb.table));
        curY += eachH;
      }
    }
    const slideRels = [['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml']];
    if (hasImgs) {
      const imgX = hasBlocks ? MX + textW + 250000 : MX;
      const imgW = hasBlocks ? (SW - MX - imgX) : (SW - 2 * MX);
      const perH = Math.floor(contentH / s.images.length);
      s.images.forEach((img, ii) => {
        imgCounter++;
        const ext = img.type === 'jpeg' ? 'jpg' : img.type;
        usedExts.add(ext);
        const mediaName = `ppt/media/image${imgCounter}.${ext}`;
        mediaFiles[mediaName] = img.data;
        const rId = `rId${slideRels.length + 1}`;
        slideRels.push([rId, 'image', `../media/image${imgCounter}.${ext}`]);
        shapes.push(pptPicture(shapeId++, rId, img, { x: imgX, y: contentTop + ii * perH, cx: imgW, cy: perH - 80000 }));
      });
    }
    const n = idx + 1;
    slideFiles[`ppt/slides/slide${n}.xml`] = `${XML}<p:sld ${P_NS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${shapes.join('')}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
    slideRelFiles[`ppt/slides/_rels/slide${n}.xml.rels`] = rels(slideRels);
  });

  const extraExt = [...usedExts].map((e) => `<Default Extension="${e}" ContentType="image/${e === 'jpg' ? 'jpeg' : e}"/>`).join('');
  const overrides = [
    ...contentParts.slice(0, 3).map(([n, t]) => `<Override PartName="/${n}" ContentType="application/vnd.openxmlformats-officedocument.${t}+xml"/>`),
    '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>',
    ...slides.map((_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`),
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>',
  ].join('');
  return {
    data: zip({
      '[Content_Types].xml': `${XML}<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${extraExt}${overrides}</Types>`,
      '_rels/.rels': rootRels('ppt/presentation.xml'),
      'docProps/core.xml': core(nameOnly(file)),
      'ppt/presentation.xml': `${XML}<p:presentation ${P_NS}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`).join('')}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
      'ppt/_rels/presentation.xml.rels': rels([['rId1', 'slideMaster', 'slideMasters/slideMaster1.xml'], ...slides.map((_, i) => [`rId${i + 2}`, 'slide', `slides/slide${i + 1}.xml`])]),
      'ppt/slideMasters/slideMaster1.xml': PPT_MASTER,
      'ppt/slideMasters/_rels/slideMaster1.xml.rels': rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId2', 'theme', '../theme/theme1.xml']]),
      'ppt/slideLayouts/slideLayout1.xml': PPT_LAYOUT,
      'ppt/slideLayouts/_rels/slideLayout1.xml.rels': rels([['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml']]),
      'ppt/theme/theme1.xml': PPT_THEME,
      ...slideFiles,
      ...slideRelFiles,
      ...mediaFiles,
    }),
    made: { slides: slides.length, headings: slides.length, tables: tableCount },
    pictures: imgCounter,
  };
}

function editDocxZip(fileMap, edits, rel) {
  const partNames = Object.keys(fileMap).filter((n) => /^word\/(document|header\d*|footer\d*)\.xml$/i.test(n));
  if (!partNames.length) throw new Error(`${rel} has no readable Word document body.`);
  for (const ed of edits) {
    const oldStr = String(ed.old_string ?? '');
    const newStr = String(ed.new_string ?? '');
    if (!oldStr) throw new Error('old_string must not be empty.');
    let totalMatches = 0;
    for (const name of partNames) {
      const src = fileMap[name].toString('utf8');
      const next = src.replace(/<w:p\b[\s\S]*?<\/w:p>/g, (para) => {
        const segs = [];
        const re = /<w:t(\b[^>]*)>([\s\S]*?)<\/w:t>/g;
        let m;
        while ((m = re.exec(para))) {
          segs.push({ fullStart: m.index, fullEnd: m.index + m[0].length, attrs: m[1], inner: m[2], text: unxml(m[2]) });
        }
        if (!segs.length) return para;
        const fullText = segs.map((s) => s.text).join('');
        if (!fullText.includes(oldStr)) return para;

        // Find all occurrences in this paragraph
        const hits = [];
        let from = 0;
        while (true) {
          const idx = fullText.indexOf(oldStr, from);
          if (idx === -1) break;
          hits.push(idx);
          from = idx + oldStr.length;
          if (!ed.replace_all) break;
        }
        totalMatches += hits.length;
        if (!ed.replace_all && totalMatches > 1) return para;

        // Apply replacements from right to left so character offsets stay valid
        const texts = segs.map((s) => s.text);
        const segStarts = [];
        let acc = 0;
        for (const t of texts) { segStarts.push(acc); acc += t.length; }
        for (let hi = hits.length - 1; hi >= 0; hi--) {
          const mStart = hits[hi], mEnd = mStart + oldStr.length;
          let placed = false;
          for (let si = 0; si < texts.length; si++) {
            const sStart = segStarts[si], sEnd = sStart + texts[si].length;
            if (sEnd <= mStart || sStart >= mEnd) continue;
            const localStart = Math.max(0, mStart - sStart);
            const localEnd = Math.min(texts[si].length, mEnd - sStart);
            const before = texts[si].slice(0, localStart);
            const after = texts[si].slice(localEnd);
            if (!placed) {
              texts[si] = before + newStr + after;
              placed = true;
            } else {
              texts[si] = before + after;
            }
          }
        }
        let out = '', cursor = 0;
        for (let si = 0; si < segs.length; si++) {
          out += para.slice(cursor, segs[si].fullStart);
          const attrs = /xml:space=/.test(segs[si].attrs) ? segs[si].attrs : `${segs[si].attrs} xml:space="preserve"`;
          out += `<w:t${attrs}>${xml(texts[si])}</w:t>`;
          cursor = segs[si].fullEnd;
        }
        return out + para.slice(cursor);
      });
      fileMap[name] = Buffer.from(next, 'utf8');
    }
    if (!totalMatches) throw new Error(`"${oldStr.slice(0, 80)}" not found in ${rel}.`);
    if (totalMatches > 1 && !ed.replace_all) {
      throw new Error(`"${oldStr.slice(0, 80)}" matched ${totalMatches} times in ${rel}. Provide more context or set replace_all: true.`);
    }
  }
  return zip(fileMap);
}

function editXlsxZip(fileMap, edits, rel) {
  const sstXml = fileMap['xl/sharedStrings.xml']?.toString('utf8') || '';
  const sst = [];
  if (sstXml) {
    const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
    let m;
    while ((m = siRe.exec(sstXml))) {
      const parts = [];
      const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
      let tm;
      while ((tm = tRe.exec(m[1]))) parts.push(unxml(tm[1]));
      sst.push(parts.join(''));
    }
  }
  const sheetList = [];
  const wbXml = fileMap['xl/workbook.xml']?.toString('utf8') || '';
  const relsXml = fileMap['xl/_rels/workbook.xml.rels']?.toString('utf8') || '';
  const relMap = new Map();
  let rm;
  const relRe = /<Relationship\b[^>]*\bId="([^"]+)"[^>]*\bTarget="([^"]+)"/g;
  while ((rm = relRe.exec(relsXml))) relMap.set(rm[1], rm[2].replace(/^\/?xl\//, 'xl/').replace(/^(?!xl\/)/, 'xl/'));
  const shRe = /<sheet\b[^>]*\bname="([^"]+)"[^>]*\br:id="([^"]+)"/g;
  while ((rm = shRe.exec(wbXml))) {
    const target = relMap.get(rm[2]);
    if (target && fileMap[target]) sheetList.push({ name: unxml(rm[1]), path: target });
  }
  if (!sheetList.length) {
    for (const p of Object.keys(fileMap).filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(n)).sort()) {
      sheetList.push({ name: path.basename(p, '.xml'), path: p });
    }
  }
  if (!sheetList.length) throw new Error(`${rel} has no worksheets.`);

  const formatCell = (ref, styleAttr, newStr) => {
    const c = cellOf(newStr);
    if (c.blocked) throw new Error(`Formula not allowed in ${rel}: ${newStr}`);
    if (c.kind === 'formula') return `<c r="${ref}"${styleAttr}><f>${xml(c.value)}</f></c>`;
    if (c.kind === 'number') return `<c r="${ref}"${styleAttr}><v>${c.value}</v></c>`;
    return `<c r="${ref}"${styleAttr} t="inlineStr"><is><t xml:space="preserve">${xml(c.value)}</t></is></c>`;
  };
  const cellText = (attrs, body) => {
    const tMatch = attrs.match(/\bt="([^"]+)"/);
    const t = tMatch ? tMatch[1] : '';
    if (t === 's') {
      const v = body.match(/<v>([^<]*)<\/v>/);
      return v ? (sst[Number(v[1])] ?? '') : '';
    }
    if (t === 'inlineStr') {
      const parts = [];
      const re = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
      let m;
      while ((m = re.exec(body))) parts.push(unxml(m[1]));
      return parts.join('');
    }
    const f = body.match(/<f\b[^>]*>([\s\S]*?)<\/f>/);
    if (f) return '=' + unxml(f[1]);
    const v = body.match(/<v>([\s\S]*?)<\/v>/);
    return v ? unxml(v[1]) : '';
  };

  for (const ed of edits) {
    const oldStr = String(ed.old_string ?? '');
    const newStr = String(ed.new_string ?? '');
    if (!oldStr) throw new Error('old_string must not be empty.');
    const refMatch = oldStr.match(/^(?:([^!]+)!)?([A-Z]{1,3}\d+)$/i);
    if (refMatch) {
      const wantSheet = refMatch[1]?.trim().toLowerCase();
      const wantRef = refMatch[2].toUpperCase();
      const targetSheet = wantSheet ? sheetList.find((s) => s.name.toLowerCase() === wantSheet) : sheetList[0];
      if (!targetSheet) throw new Error(`Sheet "${refMatch[1]}" not found in ${rel}.`);
      const src = fileMap[targetSheet.path].toString('utf8');
      let found = false;
      const next = src.replace(new RegExp(`<c\\b([^>]*\\br="${wantRef}"[^>]*)>([\\s\\S]*?)<\\/c>|<c\\b([^>]*\\br="${wantRef}"[^>]*)\\/>`), (all, a1, b1, a2) => {
        found = true;
        const attrs = a1 ?? a2 ?? '';
        const sMatch = attrs.match(/\bs="(\d+)"/);
        const styleAttr = sMatch ? ` s="${sMatch[1]}"` : '';
        return formatCell(wantRef, styleAttr, newStr);
      });
      if (!found) throw new Error(`Cell ${oldStr} not found in ${rel}.`);
      fileMap[targetSheet.path] = Buffer.from(next, 'utf8');
      continue;
    }

    let totalMatches = 0;
    for (const sh of sheetList) {
      const src = fileMap[sh.path].toString('utf8');
      const next = src.replace(/<c\b([^>]*)>([\s\S]*?)<\/c>/g, (all, attrs, body) => {
        if (cellText(attrs, body) !== oldStr) return all;
        totalMatches++;
        if (!ed.replace_all && totalMatches > 1) return all;
        const rMatch = attrs.match(/\br="([^"]+)"/);
        if (!rMatch) return all;
        const sMatch = attrs.match(/\bs="(\d+)"/);
        return formatCell(rMatch[1], sMatch ? ` s="${sMatch[1]}"` : '', newStr);
      });
      fileMap[sh.path] = Buffer.from(next, 'utf8');
    }
    if (!totalMatches) throw new Error(`"${oldStr.slice(0, 80)}" not found in ${rel}.`);
    if (totalMatches > 1 && !ed.replace_all) {
      throw new Error(`"${oldStr.slice(0, 80)}" matched ${totalMatches} cells in ${rel}. Use Sheet!A1 or set replace_all: true.`);
    }
  }
  return zip(fileMap);
}

/**
 * Edits text or cells inside an existing .docx or .xlsx file while keeping styles, comments, charts and other parts intact.
 * @param {Buffer} buf @param {string} file @param {Array<{old_string: string, new_string: string, replace_all?: boolean}>} edits
 */
function edit(buf, file, edits) {
  const { entries, readEntry } = require('./media').parseZipEntries(buf);
  const fileMap = {};
  for (const e of entries) fileMap[e.name] = readEntry(e);
  const ext = path.extname(file).toLowerCase();
  const data = ext === '.docx' ? editDocxZip(fileMap, edits, file) : editXlsxZip(fileMap, edits, file);
  return { data };
}

/**
 * Makes the file. Returns its bytes and, in words, what is in it and what was left out.
 * @param {string} file @param {string} text @param {{ resolve: (rel: string) => string }} project
 */
async function build(file, text, { resolve }) {
  if (!String(text ?? '').trim()) throw new Error('The document has no content.');
  const ctx = { resolve, notes: new Set() };
  const ext = path.extname(file).toLowerCase();
  const { data, made, pictures } = /** @type {any} */ (ext === '.docx' ? docx(text, file, ctx) : ext === '.xlsx' ? xlsx(text, file, ctx) : ext === '.pptx' ? pptx(text, file, ctx) : await pdf(text, file, ctx));
  const many = (n, word) => (n ? `${n} ${word}${n === 1 ? '' : 's'}` : '');
  const summary = made.sheets ? `sheets: ${made.sheets.join(', ')}${made.formulas ? `; ${many(made.formulas, 'formula')} with calculated results` : ''}${made.charts ? `; ${many(made.charts, 'chart')}` : ''}`
    : made.slides ? ([many(made.slides, 'slide'), many(made.tables, 'table'), many(pictures, 'picture')].filter(Boolean).join(', ') || '1 slide')
    : [many(made.pages, 'page'), many(made.headings, 'heading'), many(made.tables, 'table'), many(made.charts, 'chart'), many(pictures, 'picture'), made.template ? `template: ${made.template}` : ''].filter(Boolean).join(', ') || 'text only';
  return { data, summary, notes: [...ctx.notes] };
}

module.exports = { isDocument, isEditable, NOT_WRITABLE, build, edit, madeHere, cellOf };
