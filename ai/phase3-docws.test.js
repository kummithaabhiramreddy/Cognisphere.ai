'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Isolated temp storage dir so tests never pollute real ./data/
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-phase3-test-'));
process.env.COGNI_DATA_DIR = tmpDir;
process.env.COGNI_STORAGE_DB_PATH = path.join(tmpDir, 'test.sqlite');
process.env.COGNI_AUTH_REQUIRED = '0';

const { PDFDocument } = require('pdf-lib');
const Storage = require('./storage.js');
const FileOps = require('./file-ops.js');
const DocOps = require('./doc-ops-engine.js');

function mockRes() {
  const out = { statusCode: 200, headers: {}, body: null };
  out.setHeader = (k, v) => { out.headers[k.toLowerCase()] = v; };
  out.status = (c) => { out.statusCode = c; return out; };
  out.json = (d) => { out.body = d; return out; };
  out.end = () => out;
  return out;
}

async function callFileOp(userId, body) {
  const req = {
    method: 'POST',
    headers: { 'x-cogni-user-id': userId },
    body,
  };
  const res = mockRes();
  await FileOps(req, res);
  return res;
}

async function run() {
  let passed = 0;
  async function test(name, fn) {
    await fn();
    passed++;
    console.log(`[PASS] ${name}`);
  }

  try {
    // Minimal 1x1 PNG buffer for real PNG->PDF test
    const tinyPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64'
    );

    // Helper: create real 3-page PDF
    const make3PagePdf = async () => {
      const doc = await PDFDocument.create();
      doc.setTitle('Phase 3 Sample');
      for (let i = 1; i <= 3; i++) {
        const p = doc.addPage([612, 792]);
        p.drawText(`Page ${i} content`, { x: 50, y: 700, size: 16 });
      }
      return Buffer.from(await doc.save());
    };

    const pdf3Buf = await make3PagePdf();
    const savedPdf = Storage.saveFileRecord({ userId: 'alice', fileName: 'sample.pdf', buffer: pdf3Buf });

    await test('PDF: inspect, rotate, page numbers, annotate, save immutable v2', async () => {
      const info = await callFileOp('alice', { op: 'pdf_info', sourceFileId: savedPdf.id });
      assert.strictEqual(info.statusCode, 200);
      assert.strictEqual(info.body.pageCount, 3);

      const rot = await callFileOp('alice', { op: 'pdf_rotate', sourceFileId: savedPdf.id, angle: 90, saveAsNewVersion: true });
      assert.strictEqual(rot.statusCode, 200);
      assert.strictEqual(rot.body.artifact.currentVersion, 2);
      const rotInfo = await callFileOp('alice', { op: 'pdf_info', sourceFileId: savedPdf.id });
      assert.strictEqual(rotInfo.body.pages[0].rotation, 90);

      const num = await callFileOp('alice', { op: 'pdf_add_page_numbers', sourceFileId: savedPdf.id, saveAsNewVersion: true });
      assert.strictEqual(num.statusCode, 200);
      assert.strictEqual(num.body.artifact.currentVersion, 3);

      const ann = await callFileOp('alice', {
        op: 'pdf_annotate',
        sourceFileId: savedPdf.id,
        annotation: { page: 1, text: 'Reviewed OK', x: 50, y: 650, size: 14 },
        saveAsNewVersion: true,
      });
      assert.strictEqual(ann.statusCode, 200);
      assert.strictEqual(ann.body.validation.annotatedPage, 1);

      // Verify original v1 untouched (rotation 0)
      const v1 = Storage.readFileVersionBuffer('alice', savedPdf.id, 1);
      const v1Info = await DocOps.pdfInspect(v1.buffer);
      assert.strictEqual(v1Info.pages[0].rotation, 0);
    });

    await test('PDF: delete page, extract, reorder, split & merge', async () => {
      const del = await callFileOp('alice', { op: 'pdf_delete_pages', sourceFileId: savedPdf.id, pages: [2] });
      assert.strictEqual(del.statusCode, 200);
      assert.strictEqual(del.body.validation.pageCount, 2);

      const ext = await callFileOp('alice', { op: 'pdf_extract_pages', sourceFileId: savedPdf.id, pages: '1,3' });
      assert.strictEqual(ext.statusCode, 200);
      assert.strictEqual(ext.body.validation.pageCount, 2);

      const reo = await callFileOp('alice', { op: 'pdf_reorder', sourceFileId: savedPdf.id, pageOrder: [3, 1, 2] });
      assert.strictEqual(reo.statusCode, 200);
      assert.strictEqual(reo.body.validation.pageCount, 3);

      const spl = await callFileOp('alice', { op: 'pdf_split', sourceFileId: savedPdf.id, ranges: ['1', '2-3'] });
      assert.strictEqual(spl.statusCode, 200);
      assert.strictEqual(spl.body.count, 2);

      const mrg = await callFileOp('alice', { op: 'pdf_merge', sourceFileIds: [spl.body.artifacts[0].id, spl.body.artifacts[1].id], title: 'remerged' });
      assert.strictEqual(mrg.statusCode, 200);
      assert.strictEqual(mrg.body.validation.pageCount, 3);
    });

    await test('Image-to-PDF supports PNG natively via pdf-lib', async () => {
      const imgRec = Storage.saveFileRecord({ userId: 'alice', fileName: 'pixel.png', buffer: tinyPng });
      const res = await callFileOp('alice', { op: 'image_to_pdf', sourceFileId: imgRec.id });
      assert.strictEqual(res.statusCode, 200);
      assert.strictEqual(res.body.validation.valid, true);
      assert.strictEqual(res.body.validation.width, 1);
    });

    await test('DOCX: structured create, mammoth extract (HTML/text/warnings), docx_to_pdf', async () => {
      const created = await callFileOp('alice', {
        op: 'create_docx',
        title: 'Project Report',
        blocks: [
          { type: 'heading', level: 2, text: 'Summary', align: 'center' },
          { type: 'p', text: 'Contains **bold** and *italic* text.' },
          { type: 'bullet', text: 'First bullet item' },
          { type: 'table', rows: [['Metric', 'Value'], ['Users', '1200']] },
        ],
      });
      assert.strictEqual(created.statusCode, 200);
      const ex = await callFileOp('alice', { op: 'docx_extract', sourceFileId: created.body.artifact.id });
      assert.strictEqual(ex.statusCode, 200);
      assert.ok(ex.body.html.includes('<strong>bold</strong>'));
      assert.ok(ex.body.html.includes('<em>italic</em>'));
      assert.ok(ex.body.html.includes('<table'));
      assert.ok(ex.body.text.includes('First bullet item'));
      assert.ok(Array.isArray(ex.body.warnings));

      const pdfOut = await callFileOp('alice', { op: 'docx_to_pdf', sourceFileId: created.body.artifact.id });
      assert.strictEqual(pdfOut.statusCode, 200);
      assert.strictEqual(pdfOut.body.validation.valid, true);
    });

    await test('Excel/CSV: multi-sheet create, inspect formulas/dupes, dedupe & xlsx_to_csv', async () => {
      const created = await callFileOp('alice', {
        op: 'create_xlsx',
        title: 'SalesBook',
        sheets: [
          {
            name: 'Q1',
            rows: [
              ['Item', 'Amount'],
              ['Widget', 100],
              ['Widget', 100],
              ['Gadget', 250],
              ['Total', '=SUM(B2:B4)'],
            ],
          },
          { name: 'Notes', rows: [['Note'], ['Verified']] },
        ],
      });
      assert.strictEqual(created.statusCode, 200);
      const insp = await callFileOp('alice', { op: 'xlsx_inspect', sourceFileId: created.body.artifact.id });
      assert.strictEqual(insp.statusCode, 200);
      assert.strictEqual(insp.body.sheetCount, 2);
      assert.strictEqual(insp.body.sheets[0].formulaCount, 1);
      assert.strictEqual(insp.body.sheets[0].duplicateCount, 1);

      const ded = await callFileOp('alice', { op: 'xlsx_dedupe', sourceFileId: created.body.artifact.id, sheetIndex: 0 });
      assert.strictEqual(ded.statusCode, 200);
      assert.strictEqual(ded.body.validation.removedDuplicates, 1);

      const csv = await callFileOp('alice', { op: 'xlsx_to_csv', sourceFileId: created.body.artifact.id, sheetIndex: 0 });
      assert.strictEqual(csv.statusCode, 200);
      const csvBuf = Storage.readFileVersionBuffer('alice', csv.body.artifact.id, 0).buffer.toString('utf8');
      assert.ok(csvBuf.includes('Gadget,250'));
    });

    await test('PPTX: pptxgenjs multi-slide create & honest XML inspect', async () => {
      const created = await callFileOp('alice', {
        op: 'create_pptx',
        title: 'Launch Deck',
        slides: [
          { title: 'Overview', bullets: ['Fast', 'Secure'], notes: 'Intro slide' },
          { title: 'Roadmap', bullets: ['Phase 3', 'Phase 4'] },
        ],
      });
      assert.strictEqual(created.statusCode, 200);
      const insp = await callFileOp('alice', { op: 'pptx_inspect', sourceFileId: created.body.artifact.id });
      assert.strictEqual(insp.statusCode, 200);
      assert.strictEqual(insp.body.slideCount, 2);
      assert.strictEqual(insp.body.visualEditingSupported, false);
      assert.strictEqual(insp.body.slides[0].title, 'Overview');
      assert.ok(insp.body.slides[0].bullets.includes('Fast'));
    });

    await test('Security: cross-user access blocked (403) and corrupted files rejected (415/422)', async () => {
      const bobTry = await callFileOp('bob', { op: 'pdf_rotate', sourceFileId: savedPdf.id, angle: 90 });
      assert.strictEqual(bobTry.statusCode, 403);

      assert.throws(() => Storage.saveFileRecord({ userId: 'alice', fileName: 'bad.pdf', buffer: Buffer.from('not a pdf') }), (e) => e.statusCode === 415);
      assert.throws(() => Storage.saveFileRecord({ userId: 'alice', fileName: 'bad.exe', buffer: Buffer.from('MZ') }), (e) => e.statusCode === 400);
      await assert.rejects(() => DocOps.docxExtract(Buffer.from('garbage')), (e) => e.statusCode === 415);
      await assert.rejects(() => DocOps.loadPdfStrict ? DocOps.loadPdfStrict(Buffer.from('x')) : DocOps.pdfInspect(Buffer.from('x')), (e) => e.statusCode === 415);
    });

    await test('Vendored browser assets exist in /vendor/ with non-zero bytes', async () => {
      const expected = [
        'vendor/pdfjs/pdf.min.mjs',
        'vendor/pdfjs/pdf.worker.min.mjs',
        'vendor/pdfjs/pdf_viewer.css',
        'vendor/pdf-lib.min.js',
        'vendor/mammoth.browser.min.js',
        'vendor/docx.iife.js',
        'vendor/xlsx.full.min.js',
        'vendor/pptxgen.bundle.js',
        'vendor/cropper.min.js',
        'vendor/purify.min.js',
        'document-workspace.js',
        'document-workspace.css',
      ];
      for (const rel of expected) {
        const p = path.resolve(__dirname, '..', rel);
        assert.ok(fs.existsSync(p) && fs.statSync(p).size > 1000, `Missing or empty asset: ${rel}`);
      }
    });

    console.log(`\nALL PHASE 3 TESTS PASSED (${passed}/${passed})`);
  } finally {
    try { Storage.resetDbForTests(); } catch (e) {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
  }
}

run().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
