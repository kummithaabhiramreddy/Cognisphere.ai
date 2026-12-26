'use strict';

/**
 * CogniSphere AI — Phase 3 Document Processing Engine
 * Uses verified permissive-license libraries installed in package.json:
 *   - pdf-lib (MIT): PDF merge, split, reorder, delete, extract, rotate, page numbers, annotate, PNG/JPG->PDF
 *   - mammoth (BSD-2-Clause): DOCX -> HTML/text extraction with honest warnings
 *   - docx (MIT): structured DOCX generation (headings, bold/italic, lists, tables, alignment)
 *   - xlsx / SheetJS CE 0.20.3 (Apache-2.0): multi-sheet XLSX/CSV read, write, dedupe, formula inspection
 *   - pptxgenjs (MIT): PPTX presentation generation (slides, bullets, notes, images)
 *
 * Security: never executes uploaded code; validates magic bytes & ownership via caller.
 */

const zlib = require('zlib');
const { PDFDocument, StandardFonts, rgb, degrees } = require('pdf-lib');
const mammoth = require('mammoth');
const docxLib = require('docx');
const XLSX = require('xlsx');
const PptxGenJS = require('pptxgenjs');

// ==================== PDF OPERATIONS (pdf-lib, MIT) ====================

async function loadPdfStrict(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 5 || buffer.subarray(0, 5).toString('binary') !== '%PDF-') {
    const err = new Error('Invalid or corrupted PDF file (missing %PDF- signature).');
    err.statusCode = 415;
    throw err;
  }
  try {
    return await PDFDocument.load(buffer, { ignoreEncryption: false });
  } catch (e) {
    const err = new Error(`Could not parse PDF: ${e.message || 'corrupted or encrypted PDF'}`);
    err.statusCode = 422;
    throw err;
  }
}

async function pdfInspect(buffer) {
  const doc = await loadPdfStrict(buffer);
  const pages = doc.getPages().map((p, idx) => {
    const { width, height } = p.getSize();
    return {
      page: idx + 1,
      width: Math.round(width),
      height: Math.round(height),
      rotation: p.getRotation().angle || 0,
    };
  });
  return {
    pageCount: doc.getPageCount(),
    title: doc.getTitle() || '',
    author: doc.getAuthor() || '',
    subject: doc.getSubject() || '',
    pages,
  };
}

async function pdfMergeBuffers(buffers) {
  if (!Array.isArray(buffers) || buffers.length < 2) {
    const err = new Error('Merging requires at least 2 PDF files.');
    err.statusCode = 400;
    throw err;
  }
  const merged = await PDFDocument.create();
  for (const buf of buffers) {
    const src = await loadPdfStrict(buf);
    const copied = await merged.copyPages(src, src.getPageIndices());
    copied.forEach((p) => merged.addPage(p));
  }
  const bytes = await merged.save();
  return { buffer: Buffer.from(bytes), pageCount: merged.getPageCount() };
}

function parsePageIndices(spec, totalPages) {
  // Accepts array of 1-based page numbers OR range string like "1-2,4"
  const out = [];
  if (Array.isArray(spec)) {
    for (const n of spec) {
      const i = Number(n) - 1;
      if (Number.isInteger(i) && i >= 0 && i < totalPages) out.push(i);
    }
    return out;
  }
  const parts = String(spec || '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const part of parts) {
    const m = part.match(/^(\d+)\s*-\s*(\d+)$/);
    if (m) {
      const a = Math.max(1, Number(m[1]));
      const b = Math.min(totalPages, Number(m[2]));
      const step = a <= b ? 1 : -1;
      for (let p = a; step > 0 ? p <= b : p >= b; p += step) out.push(p - 1);
    } else if (/^\d+$/.test(part)) {
      const p = Number(part);
      if (p >= 1 && p <= totalPages) out.push(p - 1);
    }
  }
  return out;
}

async function pdfReorder(buffer, pageOrder) {
  const src = await loadPdfStrict(buffer);
  const indices = parsePageIndices(pageOrder, src.getPageCount());
  if (!indices.length) {
    const err = new Error('No valid page numbers provided for reorder.');
    err.statusCode = 400;
    throw err;
  }
  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, indices);
  copied.forEach((p) => out.addPage(p));
  return { buffer: Buffer.from(await out.save()), pageCount: out.getPageCount() };
}

async function pdfExtractPages(buffer, pagesSpec) {
  const src = await loadPdfStrict(buffer);
  const indices = parsePageIndices(pagesSpec, src.getPageCount());
  if (!indices.length) {
    const err = new Error('No valid page range specified to extract.');
    err.statusCode = 400;
    throw err;
  }
  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, indices);
  copied.forEach((p) => out.addPage(p));
  return { buffer: Buffer.from(await out.save()), pageCount: out.getPageCount(), extractedPages: indices.map((i) => i + 1) };
}

async function pdfDeletePages(buffer, pagesToDelete) {
  const src = await loadPdfStrict(buffer);
  const delSet = new Set(parsePageIndices(pagesToDelete, src.getPageCount()));
  const keep = src.getPageIndices().filter((i) => !delSet.has(i));
  if (!keep.length) {
    const err = new Error('Cannot delete every page from a PDF.');
    err.statusCode = 400;
    throw err;
  }
  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, keep);
  copied.forEach((p) => out.addPage(p));
  return { buffer: Buffer.from(await out.save()), pageCount: out.getPageCount(), deletedCount: src.getPageCount() - keep.length };
}

async function pdfSplit(buffer, ranges = []) {
  const src = await loadPdfStrict(buffer);
  const total = src.getPageCount();
  const specs = (Array.isArray(ranges) && ranges.length)
    ? ranges
    : Array.from({ length: total }, (_, i) => String(i + 1));
  const parts = [];
  for (const spec of specs) {
    const idxs = parsePageIndices(spec, total);
    if (!idxs.length) continue;
    const doc = await PDFDocument.create();
    const copied = await doc.copyPages(src, idxs);
    copied.forEach((p) => doc.addPage(p));
    parts.push({
      label: String(spec),
      pages: idxs.map((i) => i + 1),
      buffer: Buffer.from(await doc.save()),
    });
  }
  if (!parts.length) {
    const err = new Error('Split ranges matched zero pages.');
    err.statusCode = 400;
    throw err;
  }
  return parts;
}

async function pdfRotate(buffer, angleDeg = 90, pagesSpec = '') {
  const src = await loadPdfStrict(buffer);
  const angle = Number(angleDeg);
  if (![90, 180, 270, -90, -180, -270].includes(angle)) {
    const err = new Error('Rotation angle must be a multiple of 90 degrees.');
    err.statusCode = 400;
    throw err;
  }
  const targets = pagesSpec ? new Set(parsePageIndices(pagesSpec, src.getPageCount())) : null;
  let rotatedCount = 0;
  src.getPages().forEach((page, idx) => {
    if (!targets || targets.has(idx)) {
      const cur = page.getRotation().angle || 0;
      page.setRotation(degrees((cur + angle + 360) % 360));
      rotatedCount++;
    }
  });
  return { buffer: Buffer.from(await src.save()), pageCount: src.getPageCount(), rotatedCount };
}

async function pdfAddPageNumbers(buffer, position = 'bottom-center') {
  const doc = await loadPdfStrict(buffer);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pages = doc.getPages();
  const total = pages.length;
  pages.forEach((page, idx) => {
    const { width, height } = page.getSize();
    const label = `Page ${idx + 1} of ${total}`;
    const size = 9;
    const textW = font.widthOfTextAtSize(label, size);
    let x = (width - textW) / 2;
    let y = 20;
    if (position === 'bottom-right') x = Math.max(24, width - textW - 36);
    if (position === 'bottom-left') x = 36;
    if (position === 'top-center') y = Math.max(24, height - 24);
    if (position === 'top-right') { x = Math.max(24, width - textW - 36); y = Math.max(24, height - 24); }
    page.drawText(label, { x, y, size, font, color: rgb(0.35, 0.35, 0.4) });
  });
  return { buffer: Buffer.from(await doc.save()), pageCount: total };
}

async function pdfAddAnnotation(buffer, { page = 1, text = '', x = 48, y = 720, size = 12, colorHex = '#111827' } = {}) {
  const cleanText = String(text || '').trim();
  if (!cleanText) {
    const err = new Error('Annotation text is required.');
    err.statusCode = 400;
    throw err;
  }
  const doc = await loadPdfStrict(buffer);
  const pages = doc.getPages();
  const idx = Math.max(0, Math.min(pages.length - 1, Number(page) - 1));
  const target = pages[idx];
  const { width, height } = target.getSize();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const fontSize = Math.max(6, Math.min(48, Number(size) || 12));
  const m = String(colorHex || '').match(/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  const col = m ? rgb(parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255) : rgb(0.07, 0.09, 0.15);
  const safeX = Math.max(8, Math.min(width - 20, Number(x) || 48));
  const safeY = Math.max(8, Math.min(height - 12, Number(y) || height - 48));
  // Strip non-WinAnsi chars cleanly so pdf-lib never throws encoding errors
  const asciiText = cleanText.replace(/[^\x20-\x7E\xA0-\xFF]/g, ' ');
  target.drawText(asciiText, { x: safeX, y: safeY, size: fontSize, font, color: col, maxWidth: Math.max(60, width - safeX - 16) });
  return { buffer: Buffer.from(await doc.save()), pageCount: pages.length, annotatedPage: idx + 1 };
}

async function imageBufferToPdf(imgBuf, ext = 'jpg', title = 'Image Document') {
  const doc = await PDFDocument.create();
  if (title) doc.setTitle(String(title).slice(0, 120));
  const low = String(ext || '').toLowerCase();
  let embedded;
  if (low === 'png' || (imgBuf.length >= 8 && imgBuf[0] === 0x89 && imgBuf[1] === 0x50)) {
    embedded = await doc.embedPng(imgBuf);
  } else if (low === 'jpg' || low === 'jpeg' || (imgBuf.length >= 3 && imgBuf[0] === 0xff && imgBuf[1] === 0xd8)) {
    embedded = await doc.embedJpg(imgBuf);
  } else {
    const err = new Error(`Image-to-PDF supports PNG and JPEG natively (received .${low}). Convert WEBP/GIF to PNG in the Image Editor first.`);
    err.statusCode = 400;
    throw err;
  }
  const pageW = 612;
  const pageH = 792;
  const pad = 36;
  const scale = Math.min((pageW - pad * 2) / embedded.width, (pageH - pad * 2) / embedded.height, 1);
  const drawW = embedded.width * scale;
  const drawH = embedded.height * scale;
  const page = doc.addPage([pageW, pageH]);
  page.drawImage(embedded, {
    x: (pageW - drawW) / 2,
    y: (pageH - drawH) / 2,
    width: drawW,
    height: drawH,
  });
  return { buffer: Buffer.from(await doc.save()), pageCount: 1, width: embedded.width, height: embedded.height };
}

// ==================== DOCX OPERATIONS (mammoth + docx) ====================

async function docxExtract(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
    const err = new Error('Invalid or corrupted DOCX file (expected ZIP/OOXML signature).');
    err.statusCode = 415;
    throw err;
  }
  const [htmlRes, textRes] = await Promise.all([
    mammoth.convertToHtml({ buffer }),
    mammoth.extractRawText({ buffer }),
  ]);
  const warnings = (htmlRes.messages || []).map((m) => m.message).filter(Boolean);
  return {
    html: htmlRes.value || '',
    text: textRes.value || '',
    warnings,
    wordCount: (textRes.value || '').trim().split(/\s+/).filter(Boolean).length,
  };
}

function parseInlineRuns(text) {
  const { TextRun } = docxLib;
  const runs = [];
  const src = String(text || '');
  // Supports **bold** and *italic* inline Markdown markers
  const re = /(\*\*[^*]+\*\*|\*[^*]+\*)/g;
  let last = 0;
  let m;
  while ((m = re.exec(src)) !== null) {
    if (m.index > last) runs.push(new TextRun({ text: src.slice(last, m.index) }));
    const tok = m[0];
    if (tok.startsWith('**')) runs.push(new TextRun({ text: tok.slice(2, -2), bold: true }));
    else runs.push(new TextRun({ text: tok.slice(1, -1), italics: true }));
    last = re.lastIndex;
  }
  if (last < src.length || !runs.length) runs.push(new TextRun({ text: src.slice(last) }));
  return runs;
}

function mapAlignment(align) {
  const { AlignmentType } = docxLib;
  const a = String(align || '').toLowerCase();
  if (a === 'center') return AlignmentType.CENTER;
  if (a === 'right') return AlignmentType.RIGHT;
  if (a === 'justify') return AlignmentType.JUSTIFIED;
  return AlignmentType.LEFT;
}

async function createStructuredDocx({ title = 'Document', content = '', blocks = null } = {}) {
  const { Document, Packer, Paragraph, HeadingLevel, Table, TableRow, TableCell, WidthType, TextRun } = docxLib;
  const children = [];
  if (title) {
    children.push(new Paragraph({ text: String(title), heading: HeadingLevel.HEADING_1 }));
  }

  if (Array.isArray(blocks) && blocks.length) {
    for (const blk of blocks) {
      if (!blk || !blk.type) continue;
      if (blk.type === 'heading') {
        const lvl = Number(blk.level) === 1 ? HeadingLevel.HEADING_1 : (Number(blk.level) === 3 ? HeadingLevel.HEADING_3 : HeadingLevel.HEADING_2);
        children.push(new Paragraph({ text: String(blk.text || ''), heading: lvl, alignment: mapAlignment(blk.align) }));
      } else if (blk.type === 'bullet') {
        children.push(new Paragraph({ children: parseInlineRuns(blk.text), bullet: { level: Number(blk.level) || 0 } }));
      } else if (blk.type === 'numbered') {
        children.push(new Paragraph({ children: [new TextRun({ text: `${blk.index || 1}. ` }), ...parseInlineRuns(blk.text)] }));
      } else if (blk.type === 'table' && Array.isArray(blk.rows) && blk.rows.length) {
        const tableRows = blk.rows.map((r) => new TableRow({
          children: (Array.isArray(r) ? r : [r]).map((c) => new TableCell({
            children: [new Paragraph({ children: parseInlineRuns(String(c ?? '')) })],
          })),
        }));
        children.push(new Table({ rows: tableRows, width: { size: 100, type: WidthType.PERCENTAGE } }));
      } else {
        children.push(new Paragraph({ children: parseInlineRuns(blk.text), alignment: mapAlignment(blk.align) }));
      }
    }
  } else {
    const lines = String(content || '').replace(/\r\n/g, '\n').split('\n');
    let tableBuf = [];
    const flushTable = () => {
      if (!tableBuf.length) return;
      const rows = tableBuf
        .filter((ln) => !/^\|?\s*[-:| ]+\s*\|?$/.test(ln))
        .map((ln) => ln.replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim()));
      if (rows.length) {
        children.push(new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          rows: rows.map((r) => new TableRow({
            children: r.map((c) => new TableCell({ children: [new Paragraph({ children: parseInlineRuns(c) })] })),
          })),
        }));
      }
      tableBuf = [];
    };
    for (const raw of lines) {
      const tr = raw.trim();
      if (/^\|.+\|$/.test(tr)) {
        tableBuf.push(tr);
        continue;
      }
      flushTable();
      if (!tr) { children.push(new Paragraph({ text: '' })); continue; }
      if (/^###\s+/.test(tr)) children.push(new Paragraph({ text: tr.replace(/^###\s+/, ''), heading: HeadingLevel.HEADING_3 }));
      else if (/^##\s+/.test(tr)) children.push(new Paragraph({ text: tr.replace(/^##\s+/, ''), heading: HeadingLevel.HEADING_2 }));
      else if (/^#\s+/.test(tr)) children.push(new Paragraph({ text: tr.replace(/^#\s+/, ''), heading: HeadingLevel.HEADING_1 }));
      else if (/^[-*•]\s+/.test(tr)) children.push(new Paragraph({ children: parseInlineRuns(tr.replace(/^[-*•]\s+/, '')), bullet: { level: 0 } }));
      else children.push(new Paragraph({ children: parseInlineRuns(tr) }));
    }
    flushTable();
  }

  const doc = new Document({
    sections: [{ properties: {}, children }],
  });
  const buf = await Packer.toBuffer(doc);
  return Buffer.from(buf);
}

// ==================== EXCEL / CSV OPERATIONS (SheetJS CE 0.20.3) ====================

function readWorkbookFromBuffer(buffer, ext = 'xlsx') {
  try {
    const low = String(ext || '').toLowerCase();
    if (low === 'csv') {
      return XLSX.read(buffer.toString('utf8'), { type: 'string', raw: false });
    }
    return XLSX.read(buffer, { type: 'buffer', cellFormula: true, cellDates: true });
  } catch (e) {
    const err = new Error(`Could not parse spreadsheet (.${ext}): ${e.message || 'corrupted file'}`);
    err.statusCode = 422;
    throw err;
  }
}

function inspectWorkbook(buffer, ext = 'xlsx') {
  const wb = readWorkbookFromBuffer(buffer, ext);
  const sheets = wb.SheetNames.map((name) => {
    const ws = wb.Sheets[name];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', blankrows: false });
    let formulaCount = 0;
    const formulas = [];
    for (const [addr, cell] of Object.entries(ws || {})) {
      if (addr[0] === '!') continue;
      if (cell && cell.f) {
        formulaCount++;
        if (formulas.length < 30) formulas.push({ cell: addr, formula: `=${cell.f}`, cachedValue: cell.v !== undefined ? cell.v : null });
      }
    }
    // Count duplicate data rows
    let duplicateCount = 0;
    if (rows.length > 1) {
      const seen = new Set();
      for (let i = 1; i < rows.length; i++) {
        const key = JSON.stringify(rows[i].map((c) => String(c ?? '').trim().toLowerCase()));
        if (seen.has(key)) duplicateCount++;
        else seen.add(key);
      }
    }
    return {
      name,
      rowCount: rows.length,
      colCount: rows.reduce((m, r) => Math.max(m, Array.isArray(r) ? r.length : 0), 0),
      rows: rows.slice(0, 500),
      truncated: rows.length > 500,
      formulaCount,
      formulas,
      duplicateCount,
    };
  });
  return {
    sheetNames: wb.SheetNames,
    sheetCount: wb.SheetNames.length,
    sheets,
    formulaEngineNote: 'SheetJS CE preserves and reads Excel formulas plus cached values; basic SUM/AVERAGE/MIN/MAX/COUNT formulas are evaluated in the grid preview. Full Excel recalculation is not embedded.',
  };
}

function buildWorkbookBuffer(sheets = [], format = 'xlsx') {
  const wb = XLSX.utils.book_new();
  const safeSheets = (Array.isArray(sheets) && sheets.length) ? sheets : [{ name: 'Sheet1', rows: [['Empty']] }];
  safeSheets.forEach((sh, idx) => {
    const cleanName = String(sh.name || `Sheet${idx + 1}`).replace(/[\[\]:*?/\\]/g, '').slice(0, 31) || `Sheet${idx + 1}`;
    const aoa = (Array.isArray(sh.rows) ? sh.rows : []).map((r) => (Array.isArray(r) ? r : [r]).map((val) => {
      if (typeof val === 'string' && val.startsWith('=')) return { t: 'n', f: val.slice(1) };
      if (typeof val === 'string' && val.trim() !== '' && /^-?\d+(?:\.\d+)?$/.test(val.trim())) return Number(val.trim());
      return val;
    }));
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    // Ensure formula cells explicitly carry `.f` after aoa_to_sheet conversion
    aoa.forEach((row, rIdx) => row.forEach((cell, cIdx) => {
      if (cell && typeof cell === 'object' && cell.f) {
        const addr = XLSX.utils.encode_cell({ r: rIdx, c: cIdx });
        ws[addr] = { t: 'n', f: cell.f };
      }
    }));
    XLSX.utils.book_append_sheet(wb, ws, cleanName);
  });
  if (String(format).toLowerCase() === 'csv') {
    const first = wb.Sheets[wb.SheetNames[0]];
    return Buffer.from(XLSX.utils.sheet_to_csv(first), 'utf8');
  }
  return Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
}

function workbookDedupeSheet(buffer, ext = 'xlsx', sheetIndex = 0) {
  const wb = readWorkbookFromBuffer(buffer, ext);
  const name = wb.SheetNames[Math.max(0, Math.min(wb.SheetNames.length - 1, Number(sheetIndex) || 0))];
  const ws = wb.Sheets[name];
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', blankrows: false });
  if (rows.length <= 1) return { buffer: buildWorkbookBuffer([{ name, rows }], ext === 'csv' ? 'csv' : 'xlsx'), removed: 0, sheetName: name, rowCount: rows.length };
  const [header, ...body] = rows;
  const seen = new Set();
  const kept = [];
  let removed = 0;
  for (const r of body) {
    const key = JSON.stringify(r.map((c) => String(c ?? '').trim().toLowerCase()));
    if (seen.has(key)) removed++;
    else { seen.add(key); kept.push(r); }
  }
  const allSheets = wb.SheetNames.map((n) => ({
    name: n,
    rows: n === name ? [header, ...kept] : XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: '', blankrows: false }),
  }));
  return {
    buffer: buildWorkbookBuffer(allSheets, ext === 'csv' ? 'csv' : 'xlsx'),
    removed,
    sheetName: name,
    rowCount: kept.length + 1,
  };
}

// ==================== POWERPOINT OPERATIONS (pptxgenjs + ZIP reader) ====================

async function createPptxPresentation(slides = [], title = 'Presentation') {
  const pres = new PptxGenJS();
  pres.title = String(title || 'Presentation').slice(0, 120);
  pres.layout = 'LAYOUT_16x9';

  const safeSlides = (Array.isArray(slides) && slides.length)
    ? slides
    : [{ title: title || 'Presentation', bullets: ['Generated by CogniSphere AI'] }];

  for (let i = 0; i < safeSlides.length; i++) {
    const sl = safeSlides[i] || {};
    const slide = pres.addSlide();
    slide.background = { color: sl.bgColor || '0F172A' };
    // Subtle accent bar
    slide.addShape(pres.ShapeType.rect, { x: 0, y: 0, w: '100%', h: 0.1, fill: { color: '38BDF8' } });
    // Title
    slide.addText(String(sl.title || `Slide ${i + 1}`), {
      x: 0.65, y: 0.45, w: 8.7, h: 0.9,
      fontSize: 28, bold: true, color: 'F8FAFC', fontFace: 'Arial',
    });
    // Bullets or body text
    const bullets = Array.isArray(sl.bullets)
      ? sl.bullets.filter(Boolean)
      : String(sl.body || '').split('\n').map((s) => s.trim()).filter(Boolean);
    if (bullets.length) {
      const hasImg = Boolean(sl.imageData && /^data:image\/(?:png|jpeg|jpg);base64,/i.test(sl.imageData));
      slide.addText(
        bullets.map((b) => ({ text: String(b), options: { bullet: true, breakLine: true, fontSize: 17, color: 'E2E8F0' } })),
        { x: 0.7, y: 1.55, w: hasImg ? 5.2 : 8.6, h: 3.6, fontFace: 'Arial', valign: 'top' }
      );
      if (hasImg) {
        slide.addImage({ data: sl.imageData, x: 6.1, y: 1.55, w: 3.3, h: 3.0 });
      }
    } else if (sl.imageData && /^data:image\/(?:png|jpeg|jpg);base64,/i.test(sl.imageData)) {
      slide.addImage({ data: sl.imageData, x: 1.5, y: 1.5, w: 7.0, h: 3.6 });
    }
    if (sl.notes) slide.addNotes(String(sl.notes));
    // Slide number footer
    slide.addText(`${i + 1} / ${safeSlides.length}`, {
      x: 8.5, y: 5.15, w: 1.1, h: 0.3, fontSize: 10, color: '94A3B8', align: 'right',
    });
  }

  const out = await pres.write({ outputType: 'nodebuffer' });
  return Buffer.from(out);
}

// Lightweight ZIP central-directory reader to extract slide text from real .pptx files
function extractZipEntriesText(zipBuf, matcher) {
  const results = [];
  let eocd = -1;
  for (let i = zipBuf.length - 22; i >= Math.max(0, zipBuf.length - 65558); i--) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return results;
  const count = zipBuf.readUInt16LE(eocd + 10);
  let ptr = zipBuf.readUInt32LE(eocd + 16);
  for (let i = 0; i < count && ptr + 46 <= zipBuf.length; i++) {
    if (zipBuf.readUInt32LE(ptr) !== 0x02014b50) break;
    const method = zipBuf.readUInt16LE(ptr + 10);
    const compSize = zipBuf.readUInt32LE(ptr + 20);
    const nameLen = zipBuf.readUInt16LE(ptr + 28);
    const extraLen = zipBuf.readUInt16LE(ptr + 30);
    const commentLen = zipBuf.readUInt16LE(ptr + 32);
    const localOff = zipBuf.readUInt32LE(ptr + 42);
    const name = zipBuf.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8');
    ptr += 46 + nameLen + extraLen + commentLen;
    if (!matcher(name)) continue;
    if (localOff + 30 > zipBuf.length) continue;
    const lNameLen = zipBuf.readUInt16LE(localOff + 26);
    const lExtraLen = zipBuf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const raw = zipBuf.subarray(dataStart, dataStart + compSize);
    try {
      const content = method === 0 ? raw : zlib.inflateRawSync(raw);
      results.push({ name, text: content.toString('utf8') });
    } catch (e) {}
  }
  return results;
}

function inspectPptxBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
    const err = new Error('Invalid or corrupted PPTX file (expected ZIP/OOXML signature).');
    err.statusCode = 415;
    throw err;
  }
  const entries = extractZipEntriesText(buffer, (n) => /^ppt\/slides\/slide\d+\.xml$/i.test(n));
  entries.sort((a, b) => {
    const na = Number((a.name.match(/slide(\d+)/i) || [])[1] || 0);
    const nb = Number((b.name.match(/slide(\d+)/i) || [])[1] || 0);
    return na - nb;
  });
  const slides = entries.map((e, idx) => {
    const texts = [];
    const re = /<a:t[^>]*>([\s\S]*?)<\/a:t>/g;
    let m;
    while ((m = re.exec(e.text)) !== null) {
      const t = m[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").trim();
      if (t) texts.push(t);
    }
    return {
      slideNumber: idx + 1,
      title: texts[0] || `Slide ${idx + 1}`,
      bullets: texts.slice(1).filter((t) => !/^\d+\s*\/\s*\d+$/.test(t)),
    };
  });
  return {
    slideCount: slides.length,
    slides,
    visualEditingSupported: false,
    note: 'Extracted slide titles and text from PPTX XML. You can add/reorder/delete slides and export a clean new PPTX via PptxGenJS; arbitrary complex PowerPoint animations/shapes are not visually re-rendered.',
  };
}

function extractPdfTextBestEffort(buffer) {
  // Zero-dependency PDF text extractor (handles uncompressed and FlateDecode Tj/TJ streams).
  // Honestly returns empty text when a PDF is scanned/image-only or uses unsupported CMap encodings.
  const raw = buffer.toString('latin1');
  const chunks = [];
  const collectTextOps = (streamStr) => {
    const parenRe = /\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj/g;
    let m;
    while ((m = parenRe.exec(streamStr)) !== null) {
      const t = m[1].replace(/\\n/g, '\n').replace(/\\r/g, '').replace(/\\([()\\])/g, '$1').trim();
      if (t) chunks.push(t);
    }
    const arrRe = /\[([\s\S]*?)\]\s*TJ/g;
    while ((m = arrRe.exec(streamStr)) !== null) {
      const inner = m[1];
      const parts = [];
      const pr = /\(([^()\\]*(?:\\.[^()\\]*)*)\)/g;
      let pm;
      while ((pm = pr.exec(inner)) !== null) {
        parts.push(pm[1].replace(/\\([()\\])/g, '$1'));
      }
      const joined = parts.join('').trim();
      if (joined) chunks.push(joined);
    }
  };

  let idx = 0;
  while (idx < raw.length) {
    const sStart = raw.indexOf('stream', idx);
    if (sStart < 0) break;
    let dataStart = sStart + 6;
    if (raw[dataStart] === '\r' && raw[dataStart + 1] === '\n') dataStart += 2;
    else if (raw[dataStart] === '\n' || raw[dataStart] === '\r') dataStart += 1;
    const sEnd = raw.indexOf('endstream', dataStart);
    if (sEnd < 0) break;
    const sliceBuf = buffer.subarray(dataStart, sEnd);
    const header = raw.slice(Math.max(0, sStart - 220), sStart);
    let decoded = null;
    if (/\/FlateDecode\b/.test(header)) {
      try { decoded = zlib.inflateSync(sliceBuf).toString('latin1'); } catch (e) {}
    } else if (!/\/DCTDecode|\/JPXDecode|\/CCITTFaxDecode/.test(header)) {
      decoded = sliceBuf.toString('latin1');
    }
    if (decoded) collectTextOps(decoded);
    idx = sEnd + 9;
  }
  const text = chunks.join('\n').replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, ' ').replace(/[ \t]+/g, ' ').trim();
  return {
    text,
    likelyScanned: text.length < 20,
    note: text.length < 20
      ? 'Little or no embedded text found (likely scanned/image-only PDF). OCR engine is not bundled locally.'
      : 'Extracted embedded PDF text streams; complex visual layouts/tables/fonts are simplified.',
  };
}

function workbookCleanMissing(buffer, ext = 'xlsx', sheetIndex = 0, fillNumericZero = false) {
  const wb = readWorkbookFromBuffer(buffer, ext);
  const name = wb.SheetNames[Math.max(0, Math.min(wb.SheetNames.length - 1, Number(sheetIndex) || 0))];
  const ws = wb.Sheets[name];
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', blankrows: true });
  let removedEmptyRows = 0;
  let trimmedCells = 0;
  let filledCells = 0;
  const cleaned = [];
  rows.forEach((r, rIdx) => {
    const rowArr = Array.isArray(r) ? r.map((c) => {
      if (typeof c === 'string') {
        const t = c.trim();
        if (t !== c) trimmedCells++;
        return t;
      }
      return c;
    }) : [];
    const nonEmpty = rowArr.some((c) => String(c ?? '').trim() !== '');
    if (!nonEmpty && rIdx > 0) { removedEmptyRows++; return; }
    if (fillNumericZero && rIdx > 0) {
      for (let i = 0; i < rowArr.length; i++) {
        if (rowArr[i] === '' || rowArr[i] === null || rowArr[i] === undefined) { rowArr[i] = 0; filledCells++; }
      }
    }
    cleaned.push(rowArr);
  });
  const allSheets = wb.SheetNames.map((n) => ({
    name: n,
    rows: n === name ? cleaned : XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: '', blankrows: false }),
  }));
  return {
    buffer: buildWorkbookBuffer(allSheets, ext === 'csv' ? 'csv' : 'xlsx'),
    sheetName: name,
    removedEmptyRows,
    trimmedCells,
    filledCells,
    rowCount: cleaned.length,
  };
}

function workbookRenameSheet(buffer, ext = 'xlsx', sheetIndex = 0, newName = 'Renamed') {
  const wb = readWorkbookFromBuffer(buffer, ext);
  const idx = Math.max(0, Math.min(wb.SheetNames.length - 1, Number(sheetIndex) || 0));
  const oldName = wb.SheetNames[idx];
  const cleanNew = String(newName || 'Sheet').replace(/[\[\]:*?/\\]/g, '').trim().slice(0, 31) || 'Sheet';
  const allSheets = wb.SheetNames.map((n, i) => ({
    name: i === idx ? cleanNew : n,
    rows: XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: '', blankrows: false }),
  }));
  return {
    buffer: buildWorkbookBuffer(allSheets, 'xlsx'),
    oldName,
    newName: cleanNew,
  };
}

async function extractTextForCompare(fileMeta, buffer) {
  const ext = String((fileMeta && fileMeta.ext) || '').toLowerCase();
  if (ext === 'docx') {
    const ex = await docxExtract(buffer);
    return { text: ex.text || '', meta: { words: ex.wordCount } };
  }
  if (ext === 'pdf') {
    const info = await pdfInspect(buffer);
    const ex = extractPdfTextBestEffort(buffer);
    return { text: ex.text || '', meta: { pages: info.pageCount, likelyScanned: ex.likelyScanned } };
  }
  if (/^(?:xlsx|xls|ods|csv)$/.test(ext)) {
    const wb = inspectWorkbook(buffer, ext);
    const text = wb.sheets.map((s) => `[Sheet: ${s.name}] ${s.rowCount} rows x ${s.colCount} cols\n` + s.rows.slice(0, 200).map((r) => r.join(', ')).join('\n')).join('\n\n');
    return { text, meta: { sheets: wb.sheetCount, rows: wb.sheets[0] ? wb.sheets[0].rowCount : 0 } };
  }
  if (ext === 'pptx') {
    const p = inspectPptxBuffer(buffer);
    const text = p.slides.map((s) => `Slide ${s.slideNumber}: ${s.title}\n${s.bullets.join('\n')}`).join('\n\n');
    return { text, meta: { slides: p.slideCount } };
  }
  return { text: buffer.toString('utf8'), meta: { lines: buffer.toString('utf8').split(/\r?\n/).length } };
}

async function compareTwoFiles(fileA, bufA, fileB, bufB) {
  const [a, b] = await Promise.all([
    extractTextForCompare(fileA, bufA),
    extractTextForCompare(fileB, bufB),
  ]);
  const linesA = new Set(a.text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean));
  const linesB = new Set(b.text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean));
  const onlyInA = [...linesA].filter((l) => !linesB.has(l)).slice(0, 20);
  const onlyInB = [...linesB].filter((l) => !linesA.has(l)).slice(0, 20);
  const common = [...linesA].filter((l) => linesB.has(l)).length;
  return {
    fileA: { name: fileA.name, ext: fileA.ext, ...a.meta, lineCount: linesA.size },
    fileB: { name: fileB.name, ext: fileB.ext, ...b.meta, lineCount: linesB.size },
    commonLines: common,
    onlyInA,
    onlyInB,
    onlyInACount: [...linesA].filter((l) => !linesB.has(l)).length,
    onlyInBCount: [...linesB].filter((l) => !linesA.has(l)).length,
  };
}

module.exports = {
  pdfInspect,
  pdfMergeBuffers,
  pdfReorder,
  pdfExtractPages,
  pdfDeletePages,
  pdfSplit,
  pdfRotate,
  pdfAddPageNumbers,
  pdfAddAnnotation,
  imageBufferToPdf,
  extractPdfTextBestEffort,
  docxExtract,
  createStructuredDocx,
  inspectWorkbook,
  buildWorkbookBuffer,
  workbookDedupeSheet,
  workbookCleanMissing,
  workbookRenameSheet,
  createPptxPresentation,
  inspectPptxBuffer,
  compareTwoFiles,
};
