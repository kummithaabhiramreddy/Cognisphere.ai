'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-chat-att-test-'));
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
  const req = { method: 'POST', headers: { 'x-cogni-user-id': userId }, body };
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
    const tinyPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64'
    );

    const makeTextPdf = async (title, lines) => {
      return FileOps.createPdfFromText({ title, content: lines.join('\n'), addPageNumbers: false });
    };

    const makeEmptyPdf = async () => {
      const doc = await PDFDocument.create();
      doc.addPage([612, 792]);
      return Buffer.from(await doc.save());
    };

    const pdfA = Storage.saveFileRecord({
      userId: 'alice',
      fileName: 'report_a.pdf',
      buffer: await makeTextPdf('Quarterly Report', ['Revenue grew 18 percent in Q1.', 'Customer retention reached 94 percent.', 'Shared clause line.']),
    });
    const pdfB = Storage.saveFileRecord({
      userId: 'alice',
      fileName: 'report_b.pdf',
      buffer: await makeTextPdf('Quarterly Report B', ['Revenue grew 22 percent in Q2.', 'Shared clause line.']),
    });

    await test('1. Upload PDF and extract inline summary data', async () => {
      const res = await callFileOp('alice', { op: 'file_summary_data', sourceFileId: pdfA.id });
      assert.strictEqual(res.statusCode, 200);
      assert.strictEqual(res.body.pageCount, 1);
      assert.strictEqual(res.body.likelyScanned, false);
      assert.ok(res.body.text.includes('Revenue grew 18 percent'));
    });

    await test('2. Convert PDF to DOCX (valid OOXML) & reject scanned/empty PDF honestly', async () => {
      const conv = await callFileOp('alice', { op: 'pdf_to_docx', sourceFileId: pdfA.id });
      assert.strictEqual(conv.statusCode, 200);
      assert.strictEqual(conv.body.validation.valid, true);
      assert.strictEqual(conv.body.artifact.ext, 'docx');
      const docxBuf = Storage.readFileVersionBuffer('alice', conv.body.artifact.id, 0).buffer;
      const ex = await DocOps.docxExtract(docxBuf);
      assert.ok(ex.text.includes('Quarterly Report'));
      assert.ok(ex.text.includes('Customer retention'));

      const scanned = Storage.saveFileRecord({ userId: 'alice', fileName: 'scanned.pdf', buffer: await makeEmptyPdf() });
      const reject = await callFileOp('alice', { op: 'pdf_to_docx', sourceFileId: scanned.id });
      assert.strictEqual(reject.statusCode, 422);
      assert.strictEqual(reject.body.errorCode, 'no_embedded_text');
    });

    await test('3. Merge two uploaded PDFs into validated combined PDF', async () => {
      const mrg = await callFileOp('alice', { op: 'pdf_merge', sourceFileIds: [pdfA.id, pdfB.id], title: 'merged_reports' });
      assert.strictEqual(mrg.statusCode, 200);
      assert.strictEqual(mrg.body.validation.pageCount, 2);
      assert.strictEqual(mrg.body.validation.valid, true);
    });

    await test('4. DOCX create, extract, export to PDF and TXT', async () => {
      const created = await callFileOp('alice', {
        op: 'create_docx',
        title: 'Design Spec',
        blocks: [
          { type: 'heading', level: 2, text: 'Architecture' },
          { type: 'p', text: 'Uses **modular** handlers and *strict* validation.' },
          { type: 'table', rows: [['Layer', 'Role'], ['Storage', 'SQLite WAL']] },
        ],
      });
      assert.strictEqual(created.statusCode, 200);
      const txtRes = await callFileOp('alice', { op: 'docx_to_txt', sourceFileId: created.body.artifact.id });
      assert.strictEqual(txtRes.statusCode, 200);
      assert.strictEqual(txtRes.body.artifact.ext, 'txt');
      const txtVal = Storage.readFileVersionBuffer('alice', txtRes.body.artifact.id, 0).buffer.toString('utf8');
      assert.ok(txtVal.includes('Architecture') && txtVal.includes('Storage'));

      const pdfRes = await callFileOp('alice', { op: 'docx_to_pdf', sourceFileId: created.body.artifact.id });
      assert.strictEqual(pdfRes.statusCode, 200);
      assert.strictEqual(pdfRes.body.validation.valid, true);
    });

    await test('5. Clean Excel workbook (missing rows, whitespace, duplicates, rename sheet, to CSV)', async () => {
      const wbCreated = await callFileOp('alice', {
        op: 'create_xlsx',
        title: 'MessyData',
        sheets: [{
          name: 'RawData',
          rows: [
            ['Name', 'Score'],
            ['  Alice  ', 90],
            ['', ''],
            ['Alice', 90],
            ['Bob', ''],
          ],
        }],
      });
      assert.strictEqual(wbCreated.statusCode, 200);

      const cleaned = await callFileOp('alice', { op: 'xlsx_clean_missing', sourceFileId: wbCreated.body.artifact.id, fillZero: true });
      assert.strictEqual(cleaned.statusCode, 200);
      assert.strictEqual(cleaned.body.validation.removedEmptyRows, 1);
      assert.ok(cleaned.body.validation.trimmedCells >= 1);
      assert.strictEqual(cleaned.body.validation.filledCells, 1);

      const ded = await callFileOp('alice', { op: 'xlsx_dedupe', sourceFileId: cleaned.body.artifact.id });
      assert.strictEqual(ded.statusCode, 200);
      assert.strictEqual(ded.body.validation.removedDuplicates, 1);

      const renamed = await callFileOp('alice', { op: 'xlsx_rename_sheet', sourceFileId: ded.body.artifact.id, newSheetName: 'CleanScores' });
      assert.strictEqual(renamed.statusCode, 200);
      assert.strictEqual(renamed.body.validation.oldName, 'RawData');
      assert.strictEqual(renamed.body.validation.newName, 'CleanScores');

      const csv = await callFileOp('alice', { op: 'xlsx_to_csv', sourceFileId: renamed.body.artifact.id });
      assert.strictEqual(csv.statusCode, 200);
      const csvText = Storage.readFileVersionBuffer('alice', csv.body.artifact.id, 0).buffer.toString('utf8');
      assert.ok(csvText.includes('Bob,0'));
    });

    await test('6. PPTX create, inspect & convert to PDF', async () => {
      const ppt = await callFileOp('alice', {
        op: 'create_pptx',
        title: 'Summary Deck',
        slides: [
          { title: 'Introduction', bullets: ['Scope', 'Goals'] },
          { title: 'Results', bullets: ['All tests green'] },
        ],
      });
      assert.strictEqual(ppt.statusCode, 200);
      const pdfOut = await callFileOp('alice', { op: 'pptx_to_pdf', sourceFileId: ppt.body.artifact.id });
      assert.strictEqual(pdfOut.statusCode, 200);
      assert.strictEqual(pdfOut.body.validation.valid, true);
      assert.strictEqual(pdfOut.body.validation.slideCount, 2);
    });

    await test('7. Image to PDF conversion (PNG) produces valid PDF', async () => {
      const img = Storage.saveFileRecord({ userId: 'alice', fileName: 'diagram.png', buffer: tinyPng });
      const pdfOut = await callFileOp('alice', { op: 'image_to_pdf', sourceFileId: img.id, title: 'Diagram' });
      assert.strictEqual(pdfOut.statusCode, 200);
      assert.strictEqual(pdfOut.body.validation.valid, true);
    });

    await test('8. Code file version edit & restore preserves original v1', async () => {
      const codeFile = Storage.saveFileRecord({ userId: 'alice', fileName: 'app.js', buffer: Buffer.from('const x = 1;\n') });
      const v2 = Storage.addFileVersion({ userId: 'alice', fileId: codeFile.id, buffer: Buffer.from('const x = 2;\n'), label: 'Updated value' });
      assert.strictEqual(v2.version.version, 2);
      assert.strictEqual(Storage.readFileVersionBuffer('alice', codeFile.id, 1).buffer.toString('utf8'), 'const x = 1;\n');
      assert.strictEqual(Storage.readFileVersionBuffer('alice', codeFile.id, 2).buffer.toString('utf8'), 'const x = 2;\n');
    });

    let seqPdfId = '';
    await test('9. Sequential edits on one generated file: PNG -> PDF -> rotate -> page numbers', async () => {
      const img = Storage.saveFileRecord({ userId: 'alice', fileName: 'seq.png', buffer: tinyPng });
      const genPdf = await callFileOp('alice', { op: 'image_to_pdf', sourceFileId: img.id });
      seqPdfId = genPdf.body.artifact.id;
      assert.strictEqual(genPdf.body.artifact.currentVersion, 1);

      const rot = await callFileOp('alice', { op: 'pdf_rotate', sourceFileId: seqPdfId, angle: 90, saveAsNewVersion: true });
      assert.strictEqual(rot.statusCode, 200);
      assert.strictEqual(rot.body.artifact.currentVersion, 2);

      const num = await callFileOp('alice', { op: 'pdf_add_page_numbers', sourceFileId: seqPdfId, saveAsNewVersion: true });
      assert.strictEqual(num.statusCode, 200);
      assert.strictEqual(num.body.artifact.currentVersion, 3);

      const v1Info = await DocOps.pdfInspect(Storage.readFileVersionBuffer('alice', seqPdfId, 1).buffer);
      const v3Info = await DocOps.pdfInspect(Storage.readFileVersionBuffer('alice', seqPdfId, 3).buffer);
      assert.strictEqual(v1Info.pages[0].rotation, 0);
      assert.strictEqual(v3Info.pages[0].rotation, 90);
    });

    await test('10. Persistence across DB close/reopen keeps generated files and all versions', async () => {
      Storage.resetDbForTests();
      const loaded = Storage.readFileVersionBuffer('alice', seqPdfId, 3);
      assert.strictEqual(loaded.file.currentVersion, 3);
      assert.strictEqual(loaded.buffer.subarray(0, 5).toString('binary'), '%PDF-');
    });

    await test('11. Multiple attachments: compare two PDFs detects shared & unique lines', async () => {
      const cmp = await callFileOp('alice', { op: 'compare_files', sourceFileIds: [pdfA.id, pdfB.id] });
      assert.strictEqual(cmp.statusCode, 200);
      assert.ok(cmp.body.comparison.commonLines >= 1);
      assert.ok(cmp.body.comparison.onlyInACount >= 1);
      assert.ok(cmp.body.comparison.onlyInBCount >= 1);
    });

    await test('12. Security & corrupted/unsupported files rejected + frontend router verified', async () => {
      const bob = await callFileOp('bob', { op: 'pdf_to_docx', sourceFileId: pdfA.id });
      assert.strictEqual(bob.statusCode, 403);
      assert.throws(() => Storage.saveFileRecord({ userId: 'alice', fileName: 'fake.pdf', buffer: Buffer.from('not-pdf') }), (e) => e.statusCode === 415);
      assert.throws(() => Storage.saveFileRecord({ userId: 'alice', fileName: 'evil.exe', buffer: Buffer.from('MZ') }), (e) => e.statusCode === 400);

      // Verify frontend chat-attachments.js router logic in isolated VM
      const store = {};
      const sandbox = {
        window: {},
        localStorage: {
          getItem: (k) => store[k] || null,
          setItem: (k, v) => { store[k] = String(v); },
        },
        console,
      };
      vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '..', 'chat-attachments.js'), 'utf8'), sandbox);
      const CF = sandbox.window.CogniChatFiles;
      assert.ok(CF && typeof CF.matchConversationalOp === 'function');
      const m1 = CF.matchConversationalOp('Convert this image into PDF', [{ id: 'fil_1', name: 'pic.png', ext: 'png', kind: 'image' }], null);
      assert.strictEqual(m1.op, 'image_to_pdf');
      const m2 = CF.matchConversationalOp('Now rotate the PDF pages', [], { activeFileId: 'fil_2', name: 'pic.pdf', ext: 'pdf', kind: 'pdf', version: 1 });
      assert.strictEqual(m2.op, 'pdf_rotate');
      const m3 = CF.matchConversationalOp('compress pdf', [{ id: 'fil_2', name: 'pic.pdf', ext: 'pdf', kind: 'pdf' }], null);
      assert.strictEqual(m3.kind, 'unsupported');
      const m4 = CF.matchConversationalOp('compare these files', [
        { id: 'fil_1', name: 'a.pdf', ext: 'pdf', kind: 'pdf' },
        { id: 'fil_2', name: 'b.pdf', ext: 'pdf', kind: 'pdf' },
      ], null);
      assert.strictEqual(m4.op, 'compare_files');
      const cardHtml = CF.buildUserAttachmentCardHtml({ name: 'sales.xlsx', ext: 'xlsx', size: 2048, durableFileId: 'fil_9' });
      assert.ok(cardHtml.includes('cs-chat-att-card') && cardHtml.includes('Open'));
    });

    console.log(`\nALL 12 CHAT-ATTACHMENT E2E TESTS PASSED (${passed}/${passed})`);
  } finally {
    try { Storage.resetDbForTests(); } catch (e) {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
  }
}

run().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
