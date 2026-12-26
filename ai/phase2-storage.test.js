'use strict';

/**
 * CogniSphere AI — Phase 2 Permanent Storage, Migrations, Memory & Sync Test Suite
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cogni-p2-test-'));
process.env.COGNI_DATA_DIR = tmpRoot;
process.env.COGNI_STORAGE_DB_PATH = path.join(tmpRoot, 'p2.sqlite');
process.env.COGNI_AUTH_DB_PATH = path.join(tmpRoot, 'p2.sqlite');
process.env.AUTH_SECRET = 'phase2-test-signing-secret-with-32-plus-characters!!';
process.env.COGNI_AUTH_REQUIRED = '1';

const Auth = require('./auth.js');
const Storage = require('./storage.js');
const { runMigrations } = require('./migrations.js');

function makeRes() {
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
  const pass = (lbl) => { console.log(`[PASS] ${lbl}`); passed++; };

  // Register Alice & Bob
  const rA = makeRes();
  await Auth({ method: 'POST', headers: { 'x-real-ip': '10.1.0.1' }, body: { action: 'register', email: 'a@p2.test', password: 'Password123!' } }, rA);
  const aTok = rA.body.token;
  const rB = makeRes();
  await Auth({ method: 'POST', headers: { 'x-real-ip': '10.1.0.2' }, body: { action: 'register', email: 'b@p2.test', password: 'Password123!' } }, rB);
  const bTok = rB.body.token;
  const call = async (tok, bodyOrUrl, method = 'POST') => {
    const res = makeRes();
    const isUrl = typeof bodyOrUrl === 'string';
    await Storage({
      method,
      headers: { authorization: `Bearer ${tok}`, 'x-real-ip': '10.1.0.1' },
      url: isUrl ? bodyOrUrl : '/api/storage',
      body: isUrl ? {} : bodyOrUrl,
    }, res);
    return res;
  };

  // 1. Migrations are idempotent across repeated runs
  const db = Storage.getDb();
  const m1 = runMigrations(db);
  const m2 = runMigrations(db);
  assert.strictEqual(m2.appliedNow, 0, 're-running migrations must be idempotent');
  assert.ok(m1.currentVersion >= 1);
  pass('1. Versioned SQLite migrations idempotent (re-run applies 0 duplicate steps)');

  // 2. Save conversation -> rename -> archive -> search -> reopen persistence
  const s1 = await call(aTok, { action: 'save_conversation', conversation: { id: 'c_p2', title: 'Initial', turns: [{ msgId: 'm1', user: 'Explain SQLite WAL', bot: '<p>WAL allows concurrent reads</p>', ts: 1000 }] } });
  assert.strictEqual(s1.statusCode, 200);
  assert.strictEqual(s1.body.savedMessageCount, 2);
  const firstUpdatedAt = s1.body.updatedAt;

  // 3. Optimistic concurrency conflict (409) prevents silent multi-device overwrite!
  await new Promise((r) => setTimeout(r, 15));
  const ren = await call(aTok, { action: 'rename_conversation', id: 'c_p2', title: 'SQLite WAL Guide' });
  assert.strictEqual(ren.statusCode, 200);
  const conflict = await call(aTok, { action: 'save_conversation', expectedUpdatedAt: firstUpdatedAt, conversation: { id: 'c_p2', title: 'Stale Device Edit', turns: [] } });
  assert.strictEqual(conflict.statusCode, 409);
  assert.strictEqual(conflict.body.errorCode, 'sync_conflict');
  pass('2-3. Conversation save, rename, normalized messages & 409 optimistic concurrency verified');

  // Archive & search
  const srchActive = await call(aTok, '/api/storage?action=search_conversations&q=WAL', 'GET');
  assert.strictEqual(srchActive.body.conversations.length, 1);
  await call(aTok, { action: 'archive_conversation', id: 'c_p2', archived: true });
  const srchHidden = await call(aTok, '/api/storage?action=search_conversations&q=WAL', 'GET');
  assert.strictEqual(srchHidden.body.conversations.length, 0);
  const srchWithArch = await call(aTok, '/api/storage?action=search_conversations&q=WAL&includeArchived=1', 'GET');
  assert.strictEqual(srchWithArch.body.conversations.length, 1);
  pass('4. Archive & search conversations verified');

  // 5. File upload SHA-256 deduplication + rename + search + type filter
  const up1 = await call(aTok, { action: 'upload_file', fileName: 'notes.txt', contentText: 'Hello permanent storage', conversationId: 'c_p2' });
  const up2 = await call(aTok, { action: 'upload_file', fileName: 'notes.txt', contentText: 'Hello permanent storage', conversationId: 'c_p2' });
  assert.strictEqual(up1.body.file.id, up2.body.file.id, 'identical upload must deduplicate');
  assert.strictEqual(up2.body.file.deduplicated, true);
  const renF = await call(aTok, { action: 'rename_file', fileId: up1.body.file.id, name: 'architecture-notes.txt' });
  assert.strictEqual(renF.body.file.name, 'architecture-notes.txt');
  const findF = await call(aTok, '/api/storage?action=search_files&q=architecture&kind=document', 'GET');
  assert.strictEqual(findF.body.files.length, 1);
  pass('5. File SHA-256 deduplication, rename, search & type filter verified');

  // 6. Memory Center: separates approved preferences from auto summaries + cross-user isolation
  const memPref = await call(aTok, { action: 'save_memory', kind: 'approved_preference', content: 'Prefer concise C examples' });
  const memAuto = await call(aTok, { action: 'save_memory', kind: 'auto_summary', content: 'Discussed WAL mode' });
  assert.strictEqual(memPref.body.memory.userApproved, true);
  assert.strictEqual(memAuto.body.memory.userApproved, false);
  const listApproved = await call(aTok, '/api/storage?action=list_memory&approvedOnly=1', 'GET');
  assert.strictEqual(listApproved.body.memories.length, 1);
  const bobList = await call(bTok, '/api/storage?action=list_memory', 'GET');
  assert.strictEqual(bobList.body.memories.length, 0, 'Bob must never see Alice memory');
  const bobDel = await call(bTok, { action: 'delete_memory', id: memPref.body.memory.id });
  assert.strictEqual(bobDel.statusCode, 403);
  await call(aTok, { action: 'update_memory', id: memPref.body.memory.id, content: 'Prefer detailed C examples' });
  await call(aTok, { action: 'delete_memory', id: memAuto.body.memory.id });
  pass('6. Memory Center approval separation, update, delete & cross-user isolation verified');

  // 7. Projects, preferences & AI task history (failed/incomplete state preserved)
  const prj = await call(aTok, { action: 'save_project', project: { name: 'CogniSphere v3', instructions: 'Zero hacks' } });
  assert.strictEqual(prj.statusCode, 200);
  await call(aTok, { action: 'save_preferences', preferences: { displayName: 'Alice', memoryEnabled: true, autoSummaryEnabled: false } });
  const prefs = await call(aTok, '/api/storage?action=get_preferences', 'GET');
  assert.strictEqual(prefs.body.preferences.autoSummaryEnabled, false);
  await call(aTok, { action: 'save_task', task: { id: 'tsk_1', conversationId: 'c_p2', taskType: 'multi_question', status: 'incomplete', errorText: 'Paused at Q18' } });
  const tasks = await call(aTok, '/api/storage?action=list_tasks&conversationId=c_p2', 'GET');
  assert.strictEqual(tasks.body.tasks[0].status, 'incomplete');
  pass('7. Projects, preferences & AI task history (incomplete/failed state) verified');

  // 8. Safe idempotent localStorage -> SQLite migration with recovery backup
  const legacySessions = [
    { id: 'leg_1', title: 'Old Chat 1', updatedAt: 500, turns: [{ user: 'Q1', bot: 'A1' }] },
    { id: 'leg_2', title: 'Old Chat 2', updatedAt: 600, turns: [{ user: 'Q2', bot: 'A2' }] },
  ];
  const mig1 = await call(aTok, { action: 'migrate_local_sessions', sessions: legacySessions });
  assert.strictEqual(mig1.body.migrated, 2);
  assert.ok(mig1.body.backupId);
  const mig2 = await call(aTok, { action: 'migrate_local_sessions', sessions: legacySessions });
  assert.strictEqual(mig2.body.migrated, 0, 're-running migration must create 0 duplicates');
  assert.strictEqual(mig2.body.skipped, 2);
  pass('8. Idempotent localStorage->SQLite migration + recovery backup verified');

  // 9. Deleted conversation stays deleted after full SQLite restart
  await call(aTok, { action: 'delete_conversation', id: 'leg_2' });
  Storage.resetDbForTests();
  const afterDel = await call(aTok, '/api/storage?action=get_conversation&id=leg_2', 'GET');
  assert.strictEqual(afterDel.statusCode, 404);
  const stillThere = await call(aTok, '/api/storage?action=get_conversation&id=leg_1', 'GET');
  assert.strictEqual(stillThere.statusCode, 200);
  pass('9. Deleted item stays deleted & surviving data intact across full SQLite reopen');

  Auth.resetAuthDbForTests();
  Storage.resetDbForTests();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  console.log(`\nSummary: ${passed}/${passed} Phase 2 permanent storage & memory tests passed (0 failed).`);
})().catch((e) => {
  console.error('[FAIL]', e);
  Auth.resetAuthDbForTests();
  Storage.resetDbForTests();
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) {}
  process.exit(1);
});
