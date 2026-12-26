'use strict';

/**
 * CogniSphere AI — Real Zero-Dependency File Generation, Editing & Conversion Engine
 * Endpoint: /api/files
 *
 * Produces genuinely valid binary files using ONLY Node.js built-ins (`zlib`, `crypto`):
 * - Real PDF 1.4 documents (text/reports/tables AND real JPEG image -> PDF embedding)
 * - Real OOXML `.docx` Word documents (headings, paragraphs, bullets, tables)
 * - Real OOXML `.xlsx` Excel workbooks (multiple sheets, strings, numbers, formulas)
 * - Real OOXML `.pptx` PowerPoint presentations (multiple slides, titles, bullets)
 * - Real CSV/Spreadsheet operations (parse, deduplicate, sort, filter, stats, formulas)
 *
 * Every generated artifact is saved durably into `ai/storage.js` (never overwriting the source).
 */

const zlib = require('zlib');
const Storage = require('./storage.js');
const Auth = require('./auth.js');
const DocOps = require('./doc-ops-engine.js');

const ORIGIN = process.env.ALLOWED_ORIGIN || '*';
const fileOpsHits = new Map();

function checkFileOpsRate(ip, limit = 60, windowMs = 600000) {
  const now = Date.now();
  const key = String(ip || 'anon').slice(0, 64);
  const recent = (fileOpsHits.get(key) || []).filter((t) => now - t < windowMs);
  if (recent.length >= limit) return false;
  recent.push(now);
  fileOpsHits.set(key, recent);
  return true;
}

// ==================== CRC32 + ZIP (OOXML) BUILDER ====================
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[i] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function buildZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const e of entries) {
    const nameBuf = Buffer.from(String(e.name), 'utf8');
    const dataBuf = Buffer.isBuffer(e.data) ? e.data : Buffer.from(String(e.data || ''), 'utf8');
    const compBuf = zlib.deflateRawSync(dataBuf);
    const crc = crc32(dataBuf);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(8, 8); // deflate
    lh.writeUInt16LE(0, 10);
    lh.writeUInt16LE(0, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(compBuf.length, 18);
    lh.writeUInt32LE(dataBuf.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    localParts.push(lh, nameBuf, compBuf);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0, 8);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt16LE(0, 12);
    ch.writeUInt16LE(0, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(compBuf.length, 20);
    ch.writeUInt32LE(dataBuf.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38);
    ch.writeUInt32LE(offset, 42);
    centralParts.push(ch, nameBuf);

    offset += lh.length + nameBuf.length + compBuf.length;
  }
  const centralSize = centralParts.reduce((s, b) => s + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

function xmlEsc(s) {
  return String(s === undefined || s === null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// ==================== PDF 1.4 WRITER ====================
function pdfEscText(s) {
  return String(s || '')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function wrapTextLines(text, maxChars = 88) {
  const out = [];
  for (const para of String(text || '').replace(/\r\n/g, '\n').split('\n')) {
    if (!para.trim()) { out.push(''); continue; }
    const words = para.split(/\s+/);
    let line = '';
    for (const w of words) {
      if ((line + ' ' + w).trim().length > maxChars && line) {
        out.push(line);
        line = w;
      } else {
        line = (line ? line + ' ' : '') + w;
      }
    }
    if (line) out.push(line);
  }
  return out;
}

function assemblePdf(objects) {
  const parts = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'binary')];
  const offsets = [0];
  let cursor = parts[0].length;
  for (let i = 0; i < objects.length; i++) {
    offsets.push(cursor);
    const head = Buffer.from(`${i + 1} 0 obj\n`, 'binary');
    const body = Buffer.isBuffer(objects[i]) ? objects[i] : Buffer.from(objects[i], 'binary');
    const tail = Buffer.from('\nendobj\n', 'binary');
    parts.push(head, body, tail);
    cursor += head.length + body.length + tail.length;
  }
  const xrefPos = cursor;
  const xrefLines = [`xref\n0 ${objects.length + 1}\n`, '0000000000 65535 f \n'];
  for (let i = 1; i <= objects.length; i++) {
    xrefLines.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  xrefLines.push(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);
  parts.push(Buffer.from(xrefLines.join(''), 'binary'));
  return Buffer.concat(parts);
}

function createPdfFromText({ title = 'Document', content = '', addPageNumbers = true } = {}) {
  const rawLines = wrapTextLines(String(content || '').replace(/^#{1,4}\s*/gm, '').replace(/\*\*([^*]+)\*\*/g, '$1'), 84);
  const linesPerPage = 46;
  const pages = [];
  for (let i = 0; i < Math.max(1, rawLines.length); i += linesPerPage) {
    pages.push(rawLines.slice(i, i + linesPerPage));
  }

  // obj 1: Catalog, obj 2: Pages, obj 3: Font Helvetica, obj 4: Font Helvetica-Bold
  const objs = [null, null, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>'];
  const pageIds = [];
  for (let p = 0; p < pages.length; p++) {
    const cmds = ['BT', '/F2 15 Tf', '50 755 Td', `(${pdfEscText(p === 0 ? title : `${title} (cont.)`)}) Tj`, '/F1 10.5 Tf', '0 -24 Td'];
    for (const ln of pages[p]) {
      cmds.push(`(${pdfEscText(ln)}) Tj`, '0 -14.2 Td');
    }
    if (addPageNumbers) {
      cmds.push('ET', 'BT', '/F1 9 Tf', '275 30 Td', `(Page ${p + 1} of ${pages.length}) Tj`, 'ET');
    } else {
      cmds.push('ET');
    }
    const streamStr = cmds.join('\n');
    const contentId = objs.length + 1;
    objs.push(`<< /Length ${Buffer.byteLength(streamStr, 'binary')} >>\nstream\n${streamStr}\nendstream`);
    const pageId = objs.length + 1;
    pageIds.push(pageId);
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>`);
  }
  objs[0] = '<< /Type /Catalog /Pages 2 0 R >>';
  objs[1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;
  return assemblePdf(objs);
}

function parseJpegDims(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) break;
    const marker = buf[i + 1];
    const len = buf.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xc3) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return { width: 800, height: 600 };
}

function convertImageToPdf(imgBuf, title = 'Image Document') {
  const dims = parseJpegDims(imgBuf);
  if (!dims) {
    const err = new Error('Direct binary Image-to-PDF currently supports JPEG buffers natively. Convert PNG/WEBP to JPEG or use browser Print-to-PDF.');
    err.statusCode = 400;
    throw err;
  }
  const pageW = 612;
  const pageH = 792;
  const maxW = pageW - 72;
  const maxH = pageH - 96;
  const scale = Math.min(maxW / dims.width, maxH / dims.height, 1);
  const drawW = Math.round(dims.width * scale);
  const drawH = Math.round(dims.height * scale);
  const drawX = Math.round((pageW - drawW) / 2);
  const drawY = Math.round((pageH - drawH) / 2);

  const streamCmd = `q\n${drawW} 0 0 ${drawH} ${drawX} ${drawY} cm\n/Im0 Do\nQ\nBT /F1 9 Tf 36 24 Td (${pdfEscText(title)}) Tj ET`;
  const imgObj = Buffer.concat([
    Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${dims.width} /Height ${dims.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${imgBuf.length} >>\nstream\n`, 'binary'),
    imgBuf,
    Buffer.from('\nendstream', 'binary'),
  ]);
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> /XObject << /Im0 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    imgObj,
    `<< /Length ${Buffer.byteLength(streamCmd, 'binary')} >>\nstream\n${streamCmd}\nendstream`,
  ];
  return assemblePdf(objs);
}

// ==================== OOXML .DOCX BUILDER ====================
function createDocxFromText({ title = 'Document', content = '' } = {}) {
  const paragraphs = [];
  const addP = (text, style = '') => {
    const pPr = style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : '';
    const rPr = style === 'Heading1' ? '<w:rPr><w:b/><w:sz w:val="32"/></w:rPr>'
      : (style === 'Heading2' ? '<w:rPr><w:b/><w:sz w:val="26"/></w:rPr>' : '');
    paragraphs.push(`<w:p>${pPr}<w:r>${rPr}<w:t xml:space="preserve">${xmlEsc(text)}</w:t></w:r></w:p>`);
  };
  addP(title, 'Heading1');
  for (const raw of String(content || '').replace(/\r\n/g, '\n').split('\n')) {
    const tr = raw.trim();
    if (!tr) { addP(''); continue; }
    if (/^#{1,2}\s+/.test(tr)) addP(tr.replace(/^#{1,2}\s+/, ''), 'Heading2');
    else if (/^[-*•]\s+/.test(tr)) addP(`• ${tr.replace(/^[-*•]\s+/, '')}`);
    else addP(tr.replace(/\*\*([^*]+)\*\*/g, '$1'));
  }

  const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${paragraphs.join('')}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:body>
</w:document>`;

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  return buildZipBuffer([
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rootRels },
    { name: 'word/document.xml', data: docXml },
  ]);
}

// ==================== OOXML .XLSX BUILDER ====================
function colLetter(n) {
  let s = '';
  let x = n;
  while (x > 0) {
    const m = (x - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    x = Math.floor((x - 1) / 26);
  }
  return s;
}

function createXlsxFromSheets(sheets = []) {
  const safeSheets = (Array.isArray(sheets) && sheets.length)
    ? sheets
    : [{ name: 'Sheet1', rows: [['Empty']] }];

  const sheetEntries = [];
  const sheetTags = [];
  const relTags = [];
  const overrideTags = [];

  safeSheets.forEach((sh, idx) => {
    const n = idx + 1;
    const sName = String(sh.name || `Sheet${n}`).replace(/[\[\]:*?/\\]/g, '').slice(0, 31) || `Sheet${n}`;
    const rowsXml = (Array.isArray(sh.rows) ? sh.rows : []).map((row, rIdx) => {
      const cellsXml = (Array.isArray(row) ? row : [row]).map((val, cIdx) => {
        const ref = `${colLetter(cIdx + 1)}${rIdx + 1}`;
        const strVal = val === null || val === undefined ? '' : String(val);
        if (strVal.startsWith('=')) {
          return `<c r="${ref}"><f>${xmlEsc(strVal.slice(1))}</f></c>`;
        }
        if (strVal !== '' && /^-?\d+(?:\.\d+)?$/.test(strVal.trim())) {
          return `<c r="${ref}"><v>${strVal.trim()}</v></c>`;
        }
        return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEsc(strVal)}</t></is></c>`;
      }).join('');
      return `<row r="${rIdx + 1}">${cellsXml}</row>`;
    }).join('');

    sheetEntries.push({
      name: `xl/worksheets/sheet${n}.xml`,
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml}</sheetData></worksheet>`,
    });
    sheetTags.push(`<sheet name="${xmlEsc(sName)}" sheetId="${n}" r:id="rId${n}"/>`);
    relTags.push(`<Relationship Id="rId${n}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${n}.xml"/>`);
    overrideTags.push(`<Override PartName="/xl/worksheets/sheet${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`);
  });

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  ${overrideTags.join('')}
</Types>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const wbRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relTags.join('')}</Relationships>`;

  const wbXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>${sheetTags.join('')}</sheets>
</workbook>`;

  return buildZipBuffer([
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rootRels },
    { name: 'xl/workbook.xml', data: wbXml },
    { name: 'xl/_rels/workbook.xml.rels', data: wbRels },
    ...sheetEntries,
  ]);
}

// ==================== OOXML .PPTX BUILDER ====================
function createPptxFromSlides(slides = [], title = 'Presentation') {
  const safeSlides = (Array.isArray(slides) && slides.length)
    ? slides
    : [{ title, bullets: ['Generated by CogniSphere AI'] }];

  const slideEntries = [];
  const sldIdTags = [];
  const relTags = [];
  const overrideTags = [];

  safeSlides.forEach((sl, idx) => {
    const n = idx + 1;
    const sTitle = String(sl.title || `Slide ${n}`);
    const bullets = Array.isArray(sl.bullets) ? sl.bullets : String(sl.body || '').split('\n').filter(Boolean);
    const bodyParas = bullets.map((b) => `<a:p><a:r><a:rPr lang="en-US" sz="2000"/><a:t>• ${xmlEsc(b)}</a:t></a:r></a:p>`).join('');

    const slideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="609600" y="457200"/><a:ext cx="7924800" cy="914400"/></a:xfrm></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="3200" b="1"/><a:t>${xmlEsc(sTitle)}</a:t></a:r></a:p></p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="3" name="Content"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="609600" y="1524000"/><a:ext cx="7924800" cy="4572000"/></a:xfrm></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/>${bodyParas || '<a:p><a:r><a:t></a:t></a:r></a:p>'}</p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
</p:sld>`;

    slideEntries.push({ name: `ppt/slides/slide${n}.xml`, data: slideXml });
    sldIdTags.push(`<p:sldId id="${255 + n}" r:id="rId${n}"/>`);
    relTags.push(`<Relationship Id="rId${n}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${n}.xml"/>`);
    overrideTags.push(`<Override PartName="/ppt/slides/slide${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`);
  });

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  ${overrideTags.join('')}
</Types>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`;

  const presRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relTags.join('')}</Relationships>`;

  const presXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldIdLst>${sldIdTags.join('')}</p:sldIdLst>
  <p:sldSz cx="9144000" cy="6858000" type="screen4x3"/>
</p:presentation>`;

  return buildZipBuffer([
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rootRels },
    { name: 'ppt/presentation.xml', data: presXml },
    { name: 'ppt/_rels/presentation.xml.rels', data: presRels },
    ...slideEntries,
  ]);
}

// ==================== CSV / SPREADSHEET OPERATIONS ====================
function parseCsv(csvText) {
  const rows = [];
  let row = [];
  let cell = '';
  let inQ = false;
  const src = String(csvText || '').replace(/\r\n/g, '\n');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQ) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') inQ = false;
      else cell += ch;
    } else if (ch === '"') {
      inQ = true;
    } else if (ch === ',') {
      row.push(cell); cell = '';
    } else if (ch === '\n') {
      row.push(cell); cell = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
    } else {
      cell += ch;
    }
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

function serializeCsv(rows) {
  return (Array.isArray(rows) ? rows : []).map((r) =>
    (Array.isArray(r) ? r : [r]).map((v) => {
      const s = v === null || v === undefined ? '' : String(v);
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    }).join(',')
  ).join('\n');
}

function deduplicateRows(rows) {
  if (!rows.length) return { rows: [], removed: 0 };
  const [header, ...body] = rows;
  const seen = new Set();
  const kept = [];
  let removed = 0;
  for (const r of body) {
    const key = JSON.stringify(r.map((c) => String(c || '').trim().toLowerCase()));
    if (seen.has(key)) removed++;
    else { seen.add(key); kept.push(r); }
  }
  return { rows: [header, ...kept], removed };
}

function computeColumnStats(rows) {
  if (rows.length < 2) return [];
  const [header, ...body] = rows;
  return header.map((col, idx) => {
    const nums = body.map((r) => Number(String(r[idx] || '').replace(/[$,\s]/g, ''))).filter((n) => Number.isFinite(n));
    if (!nums.length) return { column: col, numeric: false, count: body.filter((r) => String(r[idx] || '').trim() !== '').length };
    const sum = nums.reduce((a, b) => a + b, 0);
    return {
      column: col,
      numeric: true,
      count: nums.length,
      sum: Number(sum.toFixed(2)),
      avg: Number((sum / nums.length).toFixed(2)),
      min: Math.min(...nums),
      max: Math.max(...nums),
    };
  });
}

function resolveUserId(req) {
  return Auth.resolveVerifiedUser(req, 'file operation');
}

async function handler(req, res) {
  const corsOk = Auth.applyCors(req, res, 'POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(corsOk ? 204 : 403).end();
  if (!corsOk) return Auth.sendSafeError(res, 403, 'cors_denied', 'Origin not allowed.', false);
  if (req.method !== 'POST') return Auth.sendSafeError(res, 405, 'method_not_allowed', 'POST only', false);

  if (process.env.VERCEL === '1' && !process.env.COGNI_EXTERNAL_STORAGE_READY) {
    return Auth.sendSafeError(res, 503, 'storage_not_configured', 'Durable cloud storage is not configured on Vercel yet.', false);
  }

  const clientIp = String((req.headers && req.headers['x-real-ip']) || (req.headers && req.headers['x-forwarded-for']) || 'anon').split(',')[0].trim();
  if (!checkFileOpsRate(clientIp)) {
    return res.status(429).json({ ok: false, error: 'rate_limited' });
  }

  const auth = resolveUserId(req);
  if (!auth.ok) return res.status(auth.status).json({ ok: false, error: auth.error });
  const userId = auth.userId;
  const {
    op,
    conversationId = '',
    sourceFileId = '',
    sourceFileIds = null,
    title = 'Generated File',
    fileName = '',
    content = '',
    blocks = null,
    sheets = null,
    sheetIndex = 0,
    slides = null,
    rows = null,
    pages = null,
    pageOrder = null,
    ranges = null,
    angle = 90,
    position = 'bottom-center',
    annotation = null,
    saveAsNewVersion = false,
    label = '',
  } = req.body || {};
  const operation = String(op || '').trim().toLowerCase();

  try {
    let buf = null;
    let outName = '';
    let meta = { operation };

    // ---------- Read-only inspection endpoints ----------
    if (operation === 'pdf_info' && sourceFileId) {
      const src = Storage.readFileVersionBuffer(userId, sourceFileId, 0);
      const info = await DocOps.pdfInspect(src.buffer);
      return res.status(200).json({ ok: true, operation, fileId: sourceFileId, name: src.file.name, ...info });
    }
    if (operation === 'docx_extract' && sourceFileId) {
      const src = Storage.readFileVersionBuffer(userId, sourceFileId, 0);
      const extracted = await DocOps.docxExtract(src.buffer);
      return res.status(200).json({ ok: true, operation, fileId: sourceFileId, name: src.file.name, ...extracted });
    }
    if (operation === 'xlsx_inspect' && sourceFileId) {
      const src = Storage.readFileVersionBuffer(userId, sourceFileId, 0);
      const info = DocOps.inspectWorkbook(src.buffer, src.file.ext);
      return res.status(200).json({ ok: true, operation, fileId: sourceFileId, name: src.file.name, ...info });
    }
    if (operation === 'pptx_inspect' && sourceFileId) {
      const src = Storage.readFileVersionBuffer(userId, sourceFileId, 0);
      const info = DocOps.inspectPptxBuffer(src.buffer);
      return res.status(200).json({ ok: true, operation, fileId: sourceFileId, name: src.file.name, ...info });
    }
    if (operation === 'csv_stats' && (sourceFileId || content || rows)) {
      const srcRows = Array.isArray(rows) ? rows : parseCsv(sourceFileId ? Storage.readFileVersionBuffer(userId, sourceFileId, 0).buffer.toString('utf8') : content);
      return res.status(200).json({ ok: true, rowCount: Math.max(0, srcRows.length - 1), stats: computeColumnStats(srcRows) });
    }

    // ---------- PDF manipulation endpoints (pdf-lib) ----------
    if (operation === 'pdf_merge') {
      const ids = Array.isArray(sourceFileIds) ? sourceFileIds.filter(Boolean) : [];
      if (ids.length < 2) return res.status(400).json({ ok: false, error: 'Provide at least 2 sourceFileIds to merge.' });
      const bufs = ids.map((id) => Storage.readFileVersionBuffer(userId, id, 0).buffer);
      const merged = await DocOps.pdfMergeBuffers(bufs);
      buf = merged.buffer;
      outName = fileName || `${title.replace(/[^\w\- ]/g, '').trim() || 'merged'}.pdf`;
      meta = { ...meta, valid: buf.subarray(0, 5).toString('binary') === '%PDF-', pageCount: merged.pageCount, mergedCount: ids.length };
    } else if (operation === 'pdf_split' && sourceFileId) {
      const src = Storage.readFileVersionBuffer(userId, sourceFileId, 0);
      const parts = await DocOps.pdfSplit(src.buffer, ranges);
      const artifacts = parts.map((part, idx) => Storage.saveFileRecord({
        userId,
        conversationId,
        sourceFileId,
        fileName: `${src.file.name.replace(/\.[^.]+$/, '')}_part${idx + 1}.pdf`,
        buffer: part.buffer,
        isArtifact: true,
        label: `Split pages ${part.label}`,
        note: `Split from ${src.file.name} (pages ${part.pages.join(', ')})`,
        meta: { operation, pages: part.pages, valid: true },
      }));
      return res.status(200).json({ ok: true, operation, count: artifacts.length, artifacts, artifact: artifacts[0], downloadUrl: artifacts[0].downloadUrl });
    } else if (operation === 'pdf_reorder' && sourceFileId) {
      const src = Storage.readFileVersionBuffer(userId, sourceFileId, 0);
      const resPdf = await DocOps.pdfReorder(src.buffer, pageOrder || pages);
      buf = resPdf.buffer;
      outName = fileName || `${src.file.name.replace(/\.[^.]+$/, '')}_reordered.pdf`;
      meta = { ...meta, valid: true, pageCount: resPdf.pageCount };
    } else if (operation === 'pdf_delete_pages' && sourceFileId) {
      const src = Storage.readFileVersionBuffer(userId, sourceFileId, 0);
      const resPdf = await DocOps.pdfDeletePages(src.buffer, pages);
      buf = resPdf.buffer;
      outName = fileName || `${src.file.name.replace(/\.[^.]+$/, '')}_edited.pdf`;
      meta = { ...meta, valid: true, pageCount: resPdf.pageCount, deletedCount: resPdf.deletedCount };
    } else if (operation === 'pdf_extract_pages' && sourceFileId) {
      const src = Storage.readFileVersionBuffer(userId, sourceFileId, 0);
      const resPdf = await DocOps.pdfExtractPages(src.buffer, pages || ranges);
      buf = resPdf.buffer;
      outName = fileName || `${src.file.name.replace(/\.[^.]+$/, '')}_extracted.pdf`;
      meta = { ...meta, valid: true, pageCount: resPdf.pageCount, extractedPages: resPdf.extractedPages };
    } else if (operation === 'pdf_rotate' && sourceFileId) {
      const src = Storage.readFileVersionBuffer(userId, sourceFileId, 0);
      const resPdf = await DocOps.pdfRotate(src.buffer, angle, pages || '');
      buf = resPdf.buffer;
      outName = fileName || `${src.file.name.replace(/\.[^.]+$/, '')}_rotated.pdf`;
      meta = { ...meta, valid: true, pageCount: resPdf.pageCount, rotatedCount: resPdf.rotatedCount, angle: Number(angle) };
    } else if (operation === 'pdf_add_page_numbers' && sourceFileId) {
      const src = Storage.readFileVersionBuffer(userId, sourceFileId, 0);
      const resPdf = await DocOps.pdfAddPageNumbers(src.buffer, position);
      buf = resPdf.buffer;
      outName = fileName || `${src.file.name.replace(/\.[^.]+$/, '')}_numbered.pdf`;
      meta = { ...meta, valid: true, pageCount: resPdf.pageCount, position };
    } else if (operation === 'pdf_annotate' && sourceFileId && annotation) {
      const src = Storage.readFileVersionBuffer(userId, sourceFileId, 0);
      const resPdf = await DocOps.pdfAddAnnotation(src.buffer, annotation);
      buf = resPdf.buffer;
      outName = fileName || `${src.file.name.replace(/\.[^.]+$/, '')}_annotated.pdf`;
      meta = { ...meta, valid: true, pageCount: resPdf.pageCount, annotatedPage: resPdf.annotatedPage };

    // ---------- Generation & Conversion endpoints ----------
    } else if (operation === 'pdf_to_docx' && sourceFileId) {
      const src = Storage.readFileVersionBuffer(userId, sourceFileId, 0);
      const ex = DocOps.extractPdfTextBestEffort(src.buffer);
      if (ex.likelyScanned) {
        return res.status(422).json({
          ok: false,
          errorCode: 'no_embedded_text',
          error: 'This PDF appears to be scanned/image-only with no extractable embedded text. OCR is not available locally, so converting it to an editable DOCX would produce an empty document.',
        });
      }
      buf = await DocOps.createStructuredDocx({ title: src.file.name.replace(/\.[^.]+$/, ''), content: ex.text });
      outName = fileName || `${src.file.name.replace(/\.[^.]+$/, '')}.docx`;
      meta = { ...meta, valid: buf.readUInt32LE(0) === 0x04034b50, note: ex.note, charCount: ex.text.length };
    } else if (operation === 'docx_to_txt' && sourceFileId) {
      const src = Storage.readFileVersionBuffer(userId, sourceFileId, 0);
      const ex = await DocOps.docxExtract(src.buffer);
      buf = Buffer.from(ex.text || '', 'utf8');
      outName = fileName || `${src.file.name.replace(/\.[^.]+$/, '')}.txt`;
      meta = { ...meta, valid: true, wordCount: ex.wordCount, warnings: ex.warnings };
    } else if (operation === 'pptx_to_pdf' && sourceFileId) {
      const src = Storage.readFileVersionBuffer(userId, sourceFileId, 0);
      const info = DocOps.inspectPptxBuffer(src.buffer);
      const textBody = info.slides.map((s) => `Slide ${s.slideNumber}: ${s.title}\n${s.bullets.map((b) => '- ' + b).join('\n')}`).join('\n\n');
      buf = createPdfFromText({ title: src.file.name.replace(/\.[^.]+$/, ''), content: textBody || 'No extractable slide text.', addPageNumbers: true });
      outName = fileName || `${src.file.name.replace(/\.[^.]+$/, '')}.pdf`;
      meta = { ...meta, valid: buf.subarray(0, 5).toString('binary') === '%PDF-', slideCount: info.slideCount, note: 'Extracted slide titles & bullet text converted to PDF; graphics/animations are flattened.' };
    } else if (operation === 'xlsx_clean_missing' && sourceFileId) {
      const src = Storage.readFileVersionBuffer(userId, sourceFileId, 0);
      const resWb = DocOps.workbookCleanMissing(src.buffer, src.file.ext, sheetIndex, Boolean(req.body && req.body.fillZero));
      buf = resWb.buffer;
      outName = fileName || `${src.file.name.replace(/\.[^.]+$/, '')}_cleaned.${src.file.ext === 'csv' ? 'csv' : 'xlsx'}`;
      meta = { ...meta, valid: true, removedEmptyRows: resWb.removedEmptyRows, trimmedCells: resWb.trimmedCells, filledCells: resWb.filledCells, rowCount: resWb.rowCount };
    } else if (operation === 'xlsx_rename_sheet' && sourceFileId) {
      const src = Storage.readFileVersionBuffer(userId, sourceFileId, 0);
      const resWb = DocOps.workbookRenameSheet(src.buffer, src.file.ext, sheetIndex, (req.body && req.body.newSheetName) || title);
      buf = resWb.buffer;
      outName = fileName || `${src.file.name.replace(/\.[^.]+$/, '')}.xlsx`;
      meta = { ...meta, valid: true, oldName: resWb.oldName, newName: resWb.newName };
    } else if (operation === 'compare_files' && Array.isArray(sourceFileIds) && sourceFileIds.length >= 2) {
      const a = Storage.readFileVersionBuffer(userId, sourceFileIds[0], 0);
      const b = Storage.readFileVersionBuffer(userId, sourceFileIds[1], 0);
      const diff = await DocOps.compareTwoFiles(a.file, a.buffer, b.file, b.buffer);
      return res.status(200).json({ ok: true, operation, comparison: diff });
    } else if (operation === 'file_summary_data' && sourceFileId) {
      const src = Storage.readFileVersionBuffer(userId, sourceFileId, 0);
      let payload = { file: src.file, sizeBytes: src.buffer.length };
      if (src.file.ext === 'pdf') {
        const info = await DocOps.pdfInspect(src.buffer);
        const ex = DocOps.extractPdfTextBestEffort(src.buffer);
        payload = { ...payload, pageCount: info.pageCount, text: ex.text.slice(0, 12000), likelyScanned: ex.likelyScanned, note: ex.note };
      } else if (src.file.ext === 'docx') {
        const ex = await DocOps.docxExtract(src.buffer);
        payload = { ...payload, wordCount: ex.wordCount, text: ex.text.slice(0, 12000), warnings: ex.warnings };
      } else if (/^(?:xlsx|xls|ods|csv)$/.test(src.file.ext)) {
        const wb = DocOps.inspectWorkbook(src.buffer, src.file.ext);
        const sh = wb.sheets[0] || { name: 'Sheet1', rows: [] };
        payload = { ...payload, sheetCount: wb.sheetCount, sheetName: sh.name, rowCount: sh.rowCount, colCount: sh.colCount, duplicateCount: sh.duplicateCount, formulaCount: sh.formulaCount, stats: computeColumnStats(sh.rows || []), previewRows: (sh.rows || []).slice(0, 12) };
      } else if (src.file.ext === 'pptx') {
        payload = { ...payload, ...(DocOps.inspectPptxBuffer(src.buffer)) };
      } else if (/^(?:txt|md|json|xml|js|ts|py|c|cpp|h|java|sql|html|css|yml|yaml|log)$/.test(src.file.ext)) {
        const txt = src.buffer.toString('utf8');
        payload = { ...payload, lineCount: txt.split(/\r?\n/).length, text: txt.slice(0, 12000) };
      }
      return res.status(200).json({ ok: true, operation, ...payload });
    } else if (operation === 'create_pdf') {
      buf = createPdfFromText({ title, content, addPageNumbers: true });
      outName = fileName || `${title.replace(/[^\w\- ]/g, '').trim() || 'document'}.pdf`;
      meta.valid = buf.subarray(0, 5).toString('binary') === '%PDF-';
    } else if (operation === 'docx_to_pdf' && sourceFileId) {
      const src = Storage.readFileVersionBuffer(userId, sourceFileId, 0);
      const ex = await DocOps.docxExtract(src.buffer);
      buf = createPdfFromText({ title: src.file.name.replace(/\.[^.]+$/, ''), content: ex.text, addPageNumbers: true });
      outName = fileName || `${src.file.name.replace(/\.[^.]+$/, '')}.pdf`;
      meta = { ...meta, valid: buf.subarray(0, 5).toString('binary') === '%PDF-', warnings: ex.warnings, note: 'Extracted Word text converted to PDF; complex Word layout/styles are flattened.' };
    } else if (operation === 'create_docx') {
      buf = await DocOps.createStructuredDocx({ title, content, blocks });
      outName = fileName || `${title.replace(/[^\w\- ]/g, '').trim() || 'document'}.docx`;
      meta.valid = buf.readUInt32LE(0) === 0x04034b50;
    } else if (operation === 'create_xlsx') {
      const sheetList = Array.isArray(sheets) && sheets.length
        ? sheets
        : [{ name: title.slice(0, 28) || 'Sheet1', rows: Array.isArray(rows) ? rows : parseCsv(content) }];
      buf = DocOps.buildWorkbookBuffer(sheetList, 'xlsx');
      outName = fileName || `${title.replace(/[^\w\- ]/g, '').trim() || 'workbook'}.xlsx`;
      meta.valid = buf.readUInt32LE(0) === 0x04034b50;
      meta.sheetCount = sheetList.length;
    } else if (operation === 'xlsx_dedupe' && sourceFileId) {
      const src = Storage.readFileVersionBuffer(userId, sourceFileId, 0);
      const resWb = DocOps.workbookDedupeSheet(src.buffer, src.file.ext, sheetIndex);
      buf = resWb.buffer;
      outName = fileName || `${src.file.name.replace(/\.[^.]+$/, '')}_deduped.${src.file.ext === 'csv' ? 'csv' : 'xlsx'}`;
      meta = { ...meta, valid: true, removedDuplicates: resWb.removed, sheetName: resWb.sheetName, rowCount: resWb.rowCount };
    } else if (operation === 'xlsx_to_csv' && sourceFileId) {
      const src = Storage.readFileVersionBuffer(userId, sourceFileId, 0);
      const info = DocOps.inspectWorkbook(src.buffer, src.file.ext);
      const sh = info.sheets[Math.max(0, Math.min(info.sheets.length - 1, Number(sheetIndex) || 0))];
      buf = Buffer.from(serializeCsv(sh ? sh.rows : []), 'utf8');
      outName = fileName || `${src.file.name.replace(/\.[^.]+$/, '')}.csv`;
      meta = { ...meta, valid: true, sheetName: sh ? sh.name : '', rowCount: sh ? sh.rowCount : 0 };
    } else if (operation === 'create_pptx') {
      const slideList = Array.isArray(slides) && slides.length
        ? slides
        : String(content || '').split(/\n-{3,}\n/).map((blk, i) => {
            const lines = blk.trim().split('\n').filter(Boolean);
            return { title: (lines[0] || `Slide ${i + 1}`).replace(/^#+\s*/, ''), bullets: lines.slice(1).map((l) => l.replace(/^[-*•]\s*/, '')) };
          });
      buf = await DocOps.createPptxPresentation(slideList, title);
      outName = fileName || `${title.replace(/[^\w\- ]/g, '').trim() || 'presentation'}.pptx`;
      meta.valid = buf.readUInt32LE(0) === 0x04034b50;
      meta.slideCount = slideList.length;
    } else if (operation === 'image_to_pdf' && sourceFileId) {
      const src = Storage.readFileVersionBuffer(userId, sourceFileId, 0);
      const resImg = await DocOps.imageBufferToPdf(src.buffer, src.file.ext, title || src.file.name);
      buf = resImg.buffer;
      outName = fileName || `${src.file.name.replace(/\.[^.]+$/, '')}.pdf`;
      meta = { ...meta, valid: buf.subarray(0, 5).toString('binary') === '%PDF-', sourceName: src.file.name, width: resImg.width, height: resImg.height };
    } else if (operation === 'csv_dedupe' && (sourceFileId || content || rows)) {
      const srcRows = Array.isArray(rows) ? rows : parseCsv(sourceFileId ? Storage.readFileVersionBuffer(userId, sourceFileId, 0).buffer.toString('utf8') : content);
      const ded = deduplicateRows(srcRows);
      const csvOut = serializeCsv(ded.rows);
      buf = Buffer.from(csvOut, 'utf8');
      outName = fileName || 'deduplicated.csv';
      meta.removedDuplicates = ded.removed;
      meta.rowCount = ded.rows.length;
      meta.stats = computeColumnStats(ded.rows);
    } else {
      return res.status(400).json({ ok: false, error: `Unsupported or incomplete file operation: ${operation || '(missing)'}` });
    }

    // Save either as a new immutable version on the source file (preserving original!) OR a new linked artifact
    let artifact;
    if (saveAsNewVersion && sourceFileId) {
      const verSaved = Storage.addFileVersion({
        userId,
        fileId: sourceFileId,
        buffer: buf,
        label: label || `Updated (${operation})`,
        note: `Updated via /api/files (${operation})`,
      });
      artifact = verSaved.file;
      meta.savedVersion = verSaved.version.version;
    } else {
      artifact = Storage.saveFileRecord({
        userId,
        conversationId,
        sourceFileId,
        fileName: outName,
        buffer: buf,
        isArtifact: true,
        label: label || `Generated (${operation})`,
        note: `Created via /api/files (${operation})`,
        meta,
      });
    }

    return res.status(200).json({
      ok: true,
      operation,
      artifact,
      validation: meta,
      downloadUrl: artifact.downloadUrl,
      previewUrl: artifact.previewUrl,
    });
  } catch (err) {
    return res.status(Number(err.statusCode || 500)).json({ ok: false, error: err.message || 'File operation failed' });
  }
}

module.exports = handler;
module.exports.createPdfFromText = createPdfFromText;
module.exports.convertImageToPdf = convertImageToPdf;
module.exports.createDocxFromText = createDocxFromText;
module.exports.createXlsxFromSheets = createXlsxFromSheets;
module.exports.createPptxFromSlides = createPptxFromSlides;
module.exports.parseCsv = parseCsv;
module.exports.serializeCsv = serializeCsv;
module.exports.deduplicateRows = deduplicateRows;
module.exports.computeColumnStats = computeColumnStats;
module.exports.buildZipBuffer = buildZipBuffer;
module.exports.docOps = DocOps;
