// @ts-check
// Pure-JS PDF merge, split, and AcroForm filling (no external dependencies).
const zlib = require('node:zlib');

const PDF_MARK = '\n%DROPs document\n';

/** Decodes a PDF literal string (...) or hex string <...>. */
function decodePdfString(raw) {
  if (!raw) return '';
  if (raw.startsWith('<') && raw.endsWith('>')) {
    const hex = raw.slice(1, -1).replace(/\s+/g, '');
    const buf = Buffer.from(hex.length % 2 ? hex + '0' : hex, 'hex');
    if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
      let out = '';
      for (let i = 2; i + 1 < buf.length; i += 2) out += String.fromCharCode((buf[i] << 8) | buf[i + 1]);
      return out;
    }
    return buf.toString('latin1');
  }
  const inner = raw.slice(1, -1);
  return inner.replace(/\\([nrtbf()\\]|[0-7]{1,3})/g, (_, esc) => {
    if (esc === 'n') return '\n';
    if (esc === 'r') return '\r';
    if (esc === 't') return '\t';
    if (esc === 'b') return '\b';
    if (esc === 'f') return '\f';
    if (esc === '(' || esc === ')' || esc === '\\') return esc;
    return String.fromCharCode(parseInt(esc, 8));
  });
}

function encodePdfString(s) {
  const str = String(s ?? '');
  if (/^[\x20-\x7e\r\n\t]*$/.test(str)) {
    return '(' + str.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)') + ')';
  }
  const be = Buffer.alloc(2 + str.length * 2);
  be[0] = 0xfe; be[1] = 0xff;
  for (let i = 0; i < str.length; i++) be.writeUInt16BE(str.charCodeAt(i), 2 + i * 2);
  return '<' + be.toString('hex').toUpperCase() + '>';
}

/** Extracts top-level << ... >> dictionary text from an object body (before `stream`). */
function dictOf(objText) {
  const streamIdx = objText.search(/\bstream\r?\n/);
  const head = streamIdx >= 0 ? objText.slice(0, streamIdx) : objText;
  const start = head.indexOf('<<');
  if (start < 0) return '';
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < head.length; i++) {
    const ch = head[i];
    if (inStr) {
      if (esc) { esc = false; continue; }
      if (ch === '\\') { esc = true; continue; }
      if (ch === ')') inStr = false;
      continue;
    }
    if (ch === '(') { inStr = true; continue; }
    if (ch === '<' && head[i + 1] === '<') { depth++; i++; continue; }
    if (ch === '>' && head[i + 1] === '>') {
      depth--;
      i++;
      if (depth === 0) return head.slice(start, i + 1);
    }
  }
  return '';
}

function parsePdfObjects(buf) {
  const latin = buf.toString('latin1');
  const objects = new Map(); // objNum -> { text, streamBuf? }
  const objRe = /(?:^|[\r\n])\s*(\d+)\s+(\d+)\s+obj\b/g;
  const positions = [];
  let m;
  while ((m = objRe.exec(latin))) {
    positions.push({ num: Number(m[1]), gen: Number(m[2]), bodyStart: m.index + m[0].length });
  }
  for (let i = 0; i < positions.length; i++) {
    const { num, bodyStart } = positions[i];
    const limit = i + 1 < positions.length ? positions[i + 1].bodyStart : latin.length;
    const slice = latin.slice(bodyStart, limit);
    const streamMatch = slice.match(/\bstream\r?\n/);
    if (streamMatch) {
      const sStart = bodyStart + streamMatch.index + streamMatch[0].length;
      const head = slice.slice(0, streamMatch.index);
      const lenMatch = head.match(/\/Length\s+(\d+)\b/);
      let sEnd = -1;
      if (lenMatch) {
        const cand = sStart + Number(lenMatch[1]);
        if (cand <= buf.length) sEnd = cand;
      }
      if (sEnd < 0) {
        const endIdx = latin.indexOf('endstream', sStart);
        sEnd = endIdx >= 0 ? endIdx : sStart;
        while (sEnd > sStart && (buf[sEnd - 1] === 0x0a || buf[sEnd - 1] === 0x0d)) sEnd--;
      }
      objects.set(num, { text: head.trim(), streamBuf: buf.subarray(sStart, sEnd) });
    } else {
      const endObj = slice.indexOf('endobj');
      const body = (endObj >= 0 ? slice.slice(0, endObj) : slice).trim();
      objects.set(num, { text: body });
    }
  }

  // Unpack /Type /ObjStm object streams (PDF 1.5+)
  for (const [, obj] of [...objects.entries()]) {
    if (obj.streamBuf && /\/Type\s*\/ObjStm\b/.test(obj.text)) {
      const firstMatch = obj.text.match(/\/First\s+(\d+)/);
      const nMatch = obj.text.match(/\/N\s+(\d+)/);
      if (!firstMatch || !nMatch) continue;
      let raw = obj.streamBuf;
      if (/\/FlateDecode\b/.test(obj.text)) {
        try { raw = zlib.inflateSync(raw); } catch { continue; }
      }
      const first = Number(firstMatch[1]);
      const n = Number(nMatch[1]);
      const headerNums = raw.subarray(0, first).toString('latin1').trim().split(/\s+/).map(Number);
      const bodyStr = raw.subarray(first).toString('latin1');
      for (let k = 0; k < n && k * 2 + 1 < headerNums.length; k++) {
        const oNum = headerNums[k * 2];
        const off = headerNums[k * 2 + 1];
        const nextOff = k + 1 < n ? headerNums[(k + 1) * 2 + 1] : bodyStr.length;
        if (!objects.has(oNum)) objects.set(oNum, { text: bodyStr.slice(off, nextOff).trim() });
      }
    }
  }

  // Find Root catalog ref
  let rootNum = 0;
  const trailerMatches = [...latin.matchAll(/\/Root\s+(\d+)\s+\d+\s+R\b/g)];
  if (trailerMatches.length) rootNum = Number(trailerMatches[trailerMatches.length - 1][1]);
  if (!rootNum) {
    for (const [num, obj] of objects) {
      if (/\/Type\s*\/Catalog\b/.test(obj.text)) { rootNum = num; break; }
    }
  }
  if (!rootNum || !objects.has(rootNum)) throw new Error('Invalid or unreadable PDF: missing Catalog.');
  return { objects, rootNum };
}

function collectPages(objects, rootNum) {
  const root = objects.get(rootNum);
  const pagesRef = root?.text.match(/\/Pages\s+(\d+)\s+\d+\s+R\b/);
  if (!pagesRef) throw new Error('Invalid PDF: missing Pages tree.');
  const pages = [];
  const walk = (nodeNum, inherited = {}) => {
    const obj = objects.get(nodeNum);
    if (!obj) return;
    const d = dictOf(obj.text) || obj.text;
    const mb = d.match(/\/MediaBox\s*\[[^\]]+\]/)?.[0] || inherited.mediaBox || '';
    const res = d.match(/\/Resources\s*(?:\d+\s+\d+\s+R|<<[\s\S]*>>)/)?.[0] || inherited.resources || '';
    const kidsMatch = d.match(/\/Kids\s*\[([^\]]*)\]/);
    if (kidsMatch && !/\/Type\s*\/Page\b(?!s)/.test(d)) {
      const refs = [...kidsMatch[1].matchAll(/(\d+)\s+\d+\s+R/g)].map((m) => Number(m[1]));
      for (const r of refs) walk(r, { mediaBox: mb, resources: res });
    } else if (/\/Type\s*\/Page\b(?!s)/.test(d)) {
      pages.push({ num: nodeNum, mediaBox: mb, resources: res });
    }
  };
  walk(Number(pagesRef[1]));
  if (!pages.length) throw new Error('PDF contains no pages.');
  return pages;
}

function serializePdf(outObjects, rootNum) {
  const chunks = [Buffer.from('%PDF-1.4\n%\xff\xff\xff\xff\n', 'latin1')];
  const offsets = new Map();
  let pos = chunks[0].length;
  const nums = [...outObjects.keys()].sort((a, b) => a - b);
  for (const num of nums) {
    const obj = outObjects.get(num);
    offsets.set(num, pos);
    const head = Buffer.from(`${num} 0 obj\n${obj.text}`, 'latin1');
    if (obj.streamBuf) {
      const mid = Buffer.from('\nstream\n', 'latin1');
      const tail = Buffer.from('\nendstream\nendobj\n', 'latin1');
      chunks.push(head, mid, obj.streamBuf, tail);
      pos += head.length + mid.length + obj.streamBuf.length + tail.length;
    } else {
      const tail = Buffer.from('\nendobj\n', 'latin1');
      chunks.push(head, tail);
      pos += head.length + tail.length;
    }
  }
  const maxNum = nums[nums.length - 1] || 0;
  const xrefAt = pos;
  const xrefLines = [`xref\n0 ${maxNum + 1}\n0000000000 65535 f \n`];
  for (let i = 1; i <= maxNum; i++) {
    const off = offsets.get(i);
    xrefLines.push(off !== undefined ? `${String(off).padStart(10, '0')} 00000 n \n` : '0000000000 65535 f \n');
  }
  const trailer = `trailer\n<< /Size ${maxNum + 1} /Root ${rootNum} 0 R >>\nstartxref\n${xrefAt}\n%%EOF${PDF_MARK}`;
  chunks.push(Buffer.from(xrefLines.join('') + trailer, 'latin1'));
  return Buffer.concat(chunks);
}

function buildFromPageSelections(selections) {
  const out = new Map();
  const rootNum = 1, pagesNum = 2;
  let nextNum = 3;
  const newKids = [];

  for (const { objects, page } of selections) {
    const map = new Map();
    const copyObj = (oldNum) => {
      if (map.has(oldNum)) return map.get(oldNum);
      const src = objects.get(oldNum);
      if (!src) return oldNum;
      const newNum = nextNum++;
      map.set(oldNum, newNum);
      // Reserve slot first to break cycles
      out.set(newNum, { text: '' });
      // Strip /Parent on pages so they don't pull the old Pages tree
      let txt = src.text;
      if (oldNum === page.num) {
        txt = txt.replace(/\/Parent\s+\d+\s+\d+\s+R\b/, `/Parent ${pagesNum} 0 R`);
        if (!/\/MediaBox\b/.test(txt) && page.mediaBox) txt = txt.replace(/>>\s*$/, ` ${page.mediaBox} >>`);
        if (!/\/Resources\b/.test(txt) && page.resources) txt = txt.replace(/>>\s*$/, ` ${page.resources} >>`);
      }
      const rewritten = txt.replace(/(\d+)\s+0\s+R\b/g, (all, refStr) => {
        const ref = Number(refStr);
        if (ref === pagesNum && oldNum === page.num) return all;
        return `${copyObj(ref)} 0 R`;
      });
      out.set(newNum, src.streamBuf ? { text: rewritten, streamBuf: src.streamBuf } : { text: rewritten });
      return newNum;
    };
    newKids.push(copyObj(page.num));
  }

  out.set(rootNum, { text: `<< /Type /Catalog /Pages ${pagesNum} 0 R >>` });
  out.set(pagesNum, { text: `<< /Type /Pages /Count ${newKids.length} /Kids [ ${newKids.map((n) => `${n} 0 R`).join(' ')} ] >>` });
  return { data: serializePdf(out, rootNum), pageCount: newKids.length };
}

/** Merges multiple PDF buffers into one PDF. */
function mergePdfs(buffers) {
  if (!buffers.length) throw new Error('pdf-merge needs at least one PDF file.');
  const selections = [];
  for (const buf of buffers) {
    const { objects, rootNum } = parsePdfObjects(buf);
    const pages = collectPages(objects, rootNum);
    for (const page of pages) selections.push({ objects, page });
  }
  return buildFromPageSelections(selections);
}

/** Parses 1-based page range spec like "1-2, 4" against totalPages. */
function parsePageRanges(spec, totalPages) {
  const out = [];
  for (const part of String(spec || '').split(',')) {
    const s = part.trim();
    if (!s) continue;
    const m = s.match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if (!m) throw new Error(`Invalid page range "${s}". Use e.g. "1-3,5".`);
    const a = Number(m[1]), b = m[2] ? Number(m[2]) : a;
    if (a < 1 || b > totalPages || a > b) throw new Error(`Page range "${s}" is out of bounds (PDF has ${totalPages} pages).`);
    for (let p = a; p <= b; p++) out.push(p);
  }
  if (!out.length) throw new Error('No pages selected for pdf-split.');
  return out;
}

/** Extracts selected 1-based pages from a PDF buffer. */
function splitPdf(buf, pageSpec) {
  const { objects, rootNum } = parsePdfObjects(buf);
  const pages = collectPages(objects, rootNum);
  const wanted = parsePageRanges(pageSpec, pages.length);
  const selections = wanted.map((p) => ({ objects, page: pages[p - 1] }));
  return buildFromPageSelections(selections);
}

/** Fills AcroForm fields in a PDF buffer by field name (/T). */
function fillPdfForm(buf, fields) {
  const { objects, rootNum } = parsePdfObjects(buf);
  const entries = Object.entries(fields || {});
  if (!entries.length) throw new Error('pdf-fill needs at least one field value.');
  const filled = [];
  for (const [, obj] of objects) {
    const tMatch = obj.text.match(/\/T\s*(\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]+>)/);
    if (!tMatch) continue;
    const name = decodePdfString(tMatch[1]);
    if (!Object.prototype.hasOwnProperty.call(fields, name)) continue;
    const val = fields[name];
    let txt = obj.text.replace(/\/AP\s*(?:\d+\s+\d+\s+R|<<[\s\S]*?>>)/g, '');
    if (/\/FT\s*\/Btn\b/.test(txt) || typeof val === 'boolean') {
      const on = val === true || /^(true|yes|on|1)$/i.test(String(val));
      const state = on ? '/Yes' : '/Off';
      txt = /\/V\s*\/\S+/.test(txt) ? txt.replace(/\/V\s*\/\S+/, `/V ${state}`) : txt.replace(/>>\s*$/, ` /V ${state} >>`);
      txt = /\/AS\s*\/\S+/.test(txt) ? txt.replace(/\/AS\s*\/\S+/, `/AS ${state}`) : txt.replace(/>>\s*$/, ` /AS ${state} >>`);
    } else {
      const enc = encodePdfString(val);
      txt = /\/V\s*(?:\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]+>|\/\S+)/.test(txt)
        ? txt.replace(/\/V\s*(?:\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]+>|\/\S+)/, `/V ${enc}`)
        : txt.replace(/>>\s*$/, ` /V ${enc} >>`);
    }
    obj.text = txt;
    filled.push(name);
  }
  if (!filled.length) throw new Error(`No matching form fields found in PDF (wanted: ${entries.map(([k]) => k).join(', ')}).`);

  // Set /NeedAppearances true on /AcroForm so viewers render the updated field values
  const root = objects.get(rootNum);
  const acroRef = root?.text.match(/\/AcroForm\s+(\d+)\s+\d+\s+R\b/);
  if (acroRef && objects.has(Number(acroRef[1]))) {
    const acro = objects.get(Number(acroRef[1]));
    if (!/\/NeedAppearances\b/.test(acro.text)) acro.text = acro.text.replace(/>>\s*$/, ' /NeedAppearances true >>');
  }
  return { data: serializePdf(objects, rootNum), filled };
}

module.exports = { mergePdfs, splitPdf, fillPdfForm, parsePdfObjects };
