'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

// Use isolated temporary directory so tests never pollute real user workspace data
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-platform-test-'));
process.env.COGNI_DATA_DIR = tmpRoot;
process.env.COGNI_STORAGE_DB_PATH = path.join(tmpRoot, 'test-workspace.sqlite');

const Storage = require('./storage.js');
const FileOps = require('./file-ops.js');

function readZipEntryNames(buf) {
  const names = [];
  let i = 0;
  while (i + 30 < buf.length) {
    if (buf.readUInt32LE(i) === 0x04034b50) {
      const compMethod = buf.readUInt16LE(i + 8);
      const compSize = buf.readUInt32LE(i + 18);
      const nameLen = buf.readUInt16LE(i + 26);
      const extraLen = buf.readUInt16LE(i + 28);
      const name = buf.subarray(i + 30, i + 30 + nameLen).toString('utf8');
      const dataStart = i + 30 + nameLen + extraLen;
      const slice = buf.subarray(dataStart, dataStart + compSize);
      const xml = compMethod === 8 ? zlib.inflateRawSync(slice).toString('utf8') : slice.toString('utf8');
      names.push({ name, xml });
      i = dataStart + compSize;
    } else break;
  }
  return names;
}

function makeMockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(k, v) { this.headers[k] = v; },
    status(c) { this.statusCode = c; return this; },
    json(obj) { this.body = obj; return this; },
    end(b) { if (b !== undefined) this.body = b; return this; },
  };
}

(async () => {
  let passed = 0;
  const pass = (label) => { console.log(`[PASS] ${label}`); passed++; };

  // 1. Save conversation & survive FULL SQLite reopen (restart/refresh simulation)
  const rSave = makeMockRes();
  await Storage({
    method: 'POST', headers: { 'x-cogni-user-id': 'alice' }, url: '/api/storage',
    body: {
      action: 'save_conversation',
      conversation: {
        id: 'chat_persist_1',
        title: 'Quarterly Sales Analysis',
        turns: [{ msgId: 'um_1', user: 'Analyze sales', bot: '<p>Done</p>', ts: 1700000000, elapsedMs: 1200 }],
      },
    },
  }, rSave);
  assert.strictEqual(rSave.statusCode, 200);
  Storage.resetDbForTests(); // Simulate full process restart!
  const rGet = makeMockRes();
  await Storage({ method: 'GET', headers: { 'x-cogni-user-id': 'alice' }, url: '/api/storage?action=get_conversation&id=chat_persist_1' }, rGet);
  assert.strictEqual(rGet.statusCode, 200);
  assert.strictEqual(rGet.body.conversation.title, 'Quarterly Sales Analysis');
  assert.strictEqual(rGet.body.conversation.turns[0].msgId, 'um_1');
  pass('Conversation persists across full SQLite DB restart');

  // 2. Cross-user isolation (403 Forbidden)
  const rCross = makeMockRes();
  await Storage({ method: 'GET', headers: { 'x-cogni-user-id': 'bob' }, url: '/api/storage?action=get_conversation&id=chat_persist_1' }, rCross);
  assert.strictEqual(rCross.statusCode, 403);
  pass('Cross-user conversation access blocked with 403');

  // 3. Upload file -> edit v2 -> restore v1 -> verify byte-exact history
  const rUp = makeMockRes();
  await Storage({
    method: 'POST', headers: { 'x-cogni-user-id': 'alice' }, url: '/api/storage',
    body: { action: 'upload_file', fileName: 'sales.csv', contentText: 'Item,Amount\nA,10\nB,20\nA,10', conversationId: 'chat_persist_1' },
  }, rUp);
  assert.strictEqual(rUp.statusCode, 200);
  const fileId = rUp.body.file.id;

  const rV2 = makeMockRes();
  await Storage({
    method: 'POST', headers: { 'x-cogni-user-id': 'alice' }, url: '/api/storage',
    body: { action: 'save_version', fileId, contentText: 'Item,Amount\nA,10\nB,20\nC,30', label: 'Edited v2' },
  }, rV2);
  assert.strictEqual(rV2.body.file.currentVersion, 2);

  const rRest = makeMockRes();
  await Storage({
    method: 'POST', headers: { 'x-cogni-user-id': 'alice' }, url: '/api/storage',
    body: { action: 'restore_version', fileId, version: 1 },
  }, rRest);
  assert.strictEqual(rRest.body.file.currentVersion, 3);
  const loadedV3 = Storage.readFileVersionBuffer('alice', fileId, 3);
  assert.strictEqual(loadedV3.buffer.toString('utf8'), 'Item,Amount\nA,10\nB,20\nA,10');
  const rCrossFile = makeMockRes();
  await Storage({ method: 'GET', headers: { 'x-cogni-user-id': 'bob' }, url: `/api/storage?action=download&fileId=${fileId}` }, rCrossFile);
  assert.strictEqual(rCrossFile.statusCode, 403);
  pass('File upload, immutable v2 edit, v1 restore & cross-user 403 verified');

  // 4. Real PDF 1.4 generation
  const rPdf = makeMockRes();
  await FileOps({
    method: 'POST', headers: { 'x-cogni-user-id': 'alice' },
    body: { op: 'create_pdf', conversationId: 'chat_persist_1', title: 'CogniSphere Report', content: 'Executive summary of Q4 results.\n\nAll targets exceeded.' },
  }, rPdf);
  assert.strictEqual(rPdf.statusCode, 200);
  const pdfBuf = Storage.readFileVersionBuffer('alice', rPdf.body.artifact.id, 1).buffer;
  assert.strictEqual(pdfBuf.subarray(0, 8).toString('binary'), '%PDF-1.4');
  assert.ok(pdfBuf.toString('binary').includes('Page 1 of 1'));
  pass(`Real PDF 1.4 binary generated & verified (${pdfBuf.length} bytes)`);

  // 5. Real OOXML .DOCX generation
  const rDocx = makeMockRes();
  await FileOps({
    method: 'POST', headers: { 'x-cogni-user-id': 'alice' },
    body: { op: 'create_docx', conversationId: 'chat_persist_1', title: 'Project Spec', content: '# Overview\n- Durable SQLite\n- Real DOCX output' },
  }, rDocx);
  assert.strictEqual(rDocx.statusCode, 200);
  const docxBuf = Storage.readFileVersionBuffer('alice', rDocx.body.artifact.id, 1).buffer;
  const docxEntries = readZipEntryNames(docxBuf);
  assert.ok(docxEntries.some((e) => e.name === 'word/document.xml' && e.xml.includes('Durable SQLite')));
  pass(`Real OOXML .docx binary generated & XML verified (${docxBuf.length} bytes)`);

  // 6. Real OOXML .XLSX multi-sheet generation with formula
  const rXlsx = makeMockRes();
  await FileOps({
    method: 'POST', headers: { 'x-cogni-user-id': 'alice' },
    body: {
      op: 'create_xlsx', conversationId: 'chat_persist_1', title: 'Sales Workbook',
      sheets: [
        { name: 'Summary', rows: [['Region', 'Revenue'], ['North', 1200], ['South', 800], ['Total', '=SUM(B2:B3)']] },
        { name: 'Notes', rows: [['Note'], ['Verified']] },
      ],
    },
  }, rXlsx);
  assert.strictEqual(rXlsx.statusCode, 200);
  const xlsxBuf = Storage.readFileVersionBuffer('alice', rXlsx.body.artifact.id, 1).buffer;
  const xlsxEntries = readZipEntryNames(xlsxBuf);
  assert.ok(xlsxEntries.some((e) => e.name === 'xl/worksheets/sheet1.xml' && e.xml.includes('<f>SUM(B2:B3)</f>')));
  assert.ok(xlsxEntries.some((e) => e.name === 'xl/worksheets/sheet2.xml' && e.xml.includes('Verified')));
  pass(`Real OOXML multi-sheet .xlsx binary + formula verified (${xlsxBuf.length} bytes)`);

  // 7. Real OOXML .PPTX multi-slide generation
  const rPptx = makeMockRes();
  await FileOps({
    method: 'POST', headers: { 'x-cogni-user-id': 'alice' },
    body: {
      op: 'create_pptx', conversationId: 'chat_persist_1', title: 'Launch Deck',
      slides: [
        { title: 'CogniSphere AI', bullets: ['Unified workspace', 'Permanent storage'] },
        { title: 'Architecture', bullets: ['SQLite + Disk', 'OOXML + PDF'] },
      ],
    },
  }, rPptx);
  assert.strictEqual(rPptx.statusCode, 200);
  const pptxBuf = Storage.readFileVersionBuffer('alice', rPptx.body.artifact.id, 1).buffer;
  const pptxEntries = readZipEntryNames(pptxBuf);
  assert.ok(pptxEntries.some((e) => e.name === 'ppt/slides/slide1.xml' && e.xml.includes('Unified workspace')));
  assert.ok(pptxEntries.some((e) => e.name === 'ppt/slides/slide2.xml' && e.xml.includes('SQLite + Disk')));
  pass(`Real OOXML multi-slide .pptx binary verified (${pptxBuf.length} bytes)`);

  // 8. Real CSV deduplication + stats
  const rDed = makeMockRes();
  await FileOps({
    method: 'POST', headers: { 'x-cogni-user-id': 'alice' },
    body: { op: 'csv_dedupe', sourceFileId: fileId, conversationId: 'chat_persist_1' },
  }, rDed);
  assert.strictEqual(rDed.statusCode, 200);
  assert.strictEqual(rDed.body.validation.removedDuplicates, 1);
  const revStats = rDed.body.validation.stats.find((s) => s.column === 'Amount');
  assert.strictEqual(revStats.sum, 30);
  assert.strictEqual(revStats.avg, 15);
  pass('Real CSV dedupe (1 removed) + column stats (sum=30, avg=15) verified');

  // 9. Workspace state persistence across restart
  const rWsSave = makeMockRes();
  await Storage({
    method: 'POST', headers: { 'x-cogni-user-id': 'alice' },
    body: { action: 'save_workspace_state', activeConversationId: 'chat_persist_1', lastOpenedFileId: fileId, state: { openFileKind: 'spreadsheet' } },
  }, rWsSave);
  Storage.resetDbForTests();
  const rWsGet = makeMockRes();
  await Storage({ method: 'GET', headers: { 'x-cogni-user-id': 'alice' }, url: '/api/storage?action=get_workspace_state' }, rWsGet);
  assert.strictEqual(rWsGet.body.workspaceState.lastOpenedFileId, fileId);
  pass('Workspace state persists across full SQLite DB restart');

  // Cleanup temp directory
  Storage.resetDbForTests();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  console.log(`\nSummary: ${passed}/${passed} platform storage & file-ops tests passed (0 failed).`);
})().catch((err) => {
  console.error('[FAIL]', err);
  Storage.resetDbForTests();
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (e) {}
  process.exit(1);
});
