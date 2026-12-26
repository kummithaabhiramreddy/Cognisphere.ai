'use strict';

/**
 * CogniSphere AI — Permanent Conversation, File, Artifact & Version Storage Engine
 * Endpoint: /api/storage
 *
 * Durable storage backed by Node built-in `node:sqlite` (DatabaseSync) + disk object store
 * under `./data/uploads/`. Enforces strict user_id partitioning, path-traversal guards,
 * immutable file versioning, safe MIME headers, and honest error reporting.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Auth = require('./auth.js');
const { runMigrations } = require('./migrations.js');

const ORIGIN = process.env.ALLOWED_ORIGIN || '*';
const DATA_DIR = process.env.COGNI_DATA_DIR || path.resolve(__dirname, '..', 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const DB_PATH = process.env.COGNI_STORAGE_DB_PATH || path.join(DATA_DIR, 'cognisphere-workspace.sqlite');
const MAX_UPLOAD_BYTES = 12 * 1024 * 1024; // 12 MB per file
const storageHits = new Map();
const SAFE_INLINE_EXTS = new Set(['pdf', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'txt', 'md', 'csv']);

function checkRateLimit(ip, limit = 120, windowMs = 600000) {
  const now = Date.now();
  const key = String(ip || 'anon').slice(0, 64);
  const recent = (storageHits.get(key) || []).filter((t) => now - t < windowMs);
  if (recent.length >= limit) return false;
  recent.push(now);
  storageHits.set(key, recent);
  return true;
}

function validateMagicBytes(ext, buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return true;
  if (ext === 'pdf') return buf.length >= 5 && buf.subarray(0, 5).toString('binary') === '%PDF-';
  if (/^(?:docx|xlsx|pptx|odt|ods|odp|zip)$/.test(ext)) {
    return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x07);
  }
  if (ext === 'png') return buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  if (ext === 'jpg' || ext === 'jpeg') return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (ext === 'gif') return buf.length >= 6 && /^GIF8[79]a$/.test(buf.subarray(0, 6).toString('binary'));
  if (ext === 'webp') return buf.length >= 12 && buf.subarray(0, 4).toString('binary') === 'RIFF' && buf.subarray(8, 12).toString('binary') === 'WEBP';
  return true;
}

const ALLOWED_EXTENSIONS = new Set([
  'pdf', 'doc', 'docx', 'txt', 'rtf', 'md',
  'xls', 'xlsx', 'csv', 'ods',
  'ppt', 'pptx', 'odp',
  'png', 'jpg', 'jpeg', 'webp', 'gif',
  'json', 'xml', 'zip', 'html', 'css', 'js', 'ts', 'py', 'c', 'cpp', 'h', 'java', 'sql', 'yml', 'yaml', 'log',
]);

const EXT_MIME = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  rtf: 'application/rtf',
  csv: 'text/csv; charset=utf-8',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odp: 'application/vnd.oasis.opendocument.presentation',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  json: 'application/json; charset=utf-8',
  xml: 'application/xml; charset=utf-8',
  zip: 'application/zip',
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'application/javascript; charset=utf-8',
  ts: 'text/plain; charset=utf-8',
  py: 'text/plain; charset=utf-8',
  c: 'text/plain; charset=utf-8',
  cpp: 'text/plain; charset=utf-8',
  h: 'text/plain; charset=utf-8',
  java: 'text/plain; charset=utf-8',
  sql: 'text/plain; charset=utf-8',
  yml: 'text/plain; charset=utf-8',
  yaml: 'text/plain; charset=utf-8',
  log: 'text/plain; charset=utf-8',
};

let _db = null;

function ensureDirs() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

function getDb() {
  if (_db) return _db;
  ensureDirs();
  const sqlite = require('node:sqlite');
  const db = new sqlite.DatabaseSync(DB_PATH);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      title TEXT NOT NULL,
      is_custom_title INTEGER NOT NULL DEFAULT 0,
      page TEXT DEFAULT '',
      turns_json TEXT NOT NULL DEFAULT '[]',
      meta_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_conv_user_updated ON conversations(user_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS files (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      conversation_id TEXT DEFAULT '',
      source_file_id TEXT DEFAULT '',
      original_name TEXT NOT NULL,
      ext TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      kind TEXT NOT NULL,
      is_artifact INTEGER NOT NULL DEFAULT 0,
      current_version INTEGER NOT NULL DEFAULT 1,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'ready',
      meta_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_files_user_conv ON files(user_id, conversation_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS file_versions (
      id TEXT PRIMARY KEY,
      file_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      version_num INTEGER NOT NULL,
      label TEXT NOT NULL,
      storage_name TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      ext TEXT NOT NULL,
      note TEXT DEFAULT '',
      created_at INTEGER NOT NULL,
      UNIQUE(file_id, version_num)
    );
    CREATE INDEX IF NOT EXISTS idx_fver_file ON file_versions(file_id, version_num DESC);

    CREATE TABLE IF NOT EXISTS workspace_state (
      user_id TEXT PRIMARY KEY,
      active_conversation_id TEXT DEFAULT '',
      last_opened_file_id TEXT DEFAULT '',
      state_json TEXT NOT NULL DEFAULT '{}',
      updated_at INTEGER NOT NULL
    );
  `);
  runMigrations(db);
  _db = db;
  return _db;
}

function resetDbForTests() {
  if (_db) {
    try { _db.close(); } catch (e) {}
    _db = null;
  }
}

function sanitizeId(raw, fallback = '') {
  const s = String(raw || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
  return s || fallback;
}

function sanitizeUserId(raw) {
  return String(raw || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_').slice(0, 48);
}

function sanitizeFileName(raw) {
  const base = path.basename(String(raw || 'file.txt')).replace(/[^\w.\- ()]/g, '_').trim();
  return base.slice(0, 140) || 'file.txt';
}

function getExt(fileName) {
  const m = String(fileName || '').toLowerCase().match(/\.([a-z0-9]{1,10})$/);
  return m ? m[1] : 'txt';
}

function classifyKind(ext) {
  if (ext === 'pdf') return 'pdf';
  if (/^(?:doc|docx|rtf|odt)$/.test(ext)) return 'word';
  if (/^(?:xls|xlsx|csv|ods)$/.test(ext)) return 'spreadsheet';
  if (/^(?:ppt|pptx|odp)$/.test(ext)) return 'presentation';
  if (/^(?:png|jpg|jpeg|webp|gif)$/.test(ext)) return 'image';
  if (/^(?:js|ts|py|c|cpp|h|java|sql|html|css|json|xml|yml|yaml)$/.test(ext)) return 'code';
  return 'document';
}

function resolveUser(req) {
  return Auth.resolveVerifiedUser(req, 'storage');
}

function safeDiskPath(storageName) {
  const cleanName = path.basename(String(storageName || ''));
  const resolved = path.resolve(UPLOAD_DIR, cleanName);
  if (!resolved.startsWith(UPLOAD_DIR + path.sep)) {
    throw new Error('Invalid storage path');
  }
  return resolved;
}

function decodeContentBuffer(contentBase64, contentText) {
  if (typeof contentBase64 === 'string' && contentBase64.length > 0) {
    const clean = contentBase64.replace(/^data:[^;]+;base64,/i, '');
    return Buffer.from(clean, 'base64');
  }
  return Buffer.from(String(contentText !== undefined ? contentText : ''), 'utf8');
}

function saveFileRecord({
  userId,
  conversationId = '',
  sourceFileId = '',
  fileName,
  buffer,
  mimeType = '',
  isArtifact = false,
  label = 'Original',
  note = '',
  meta = {},
}) {
  const db = getDb();
  const safeName = sanitizeFileName(fileName);
  const ext = getExt(safeName);
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    const err = new Error(`Unsupported file extension: .${ext}`);
    err.statusCode = 400;
    throw err;
  }
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || '');
  if (buf.length > MAX_UPLOAD_BYTES) {
    const err = new Error(`File exceeds maximum allowed size (${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB).`);
    err.statusCode = 413;
    throw err;
  }
  if (!validateMagicBytes(ext, buf)) {
    const err = new Error(`File content signature does not match .${ext} format.`);
    err.statusCode = 415;
    throw err;
  }

  const now = Date.now();
  const fileId = `fil_${now}_${crypto.randomBytes(4).toString('hex')}`;
  const verId = `fv_${now}_${crypto.randomBytes(4).toString('hex')}`;
  const storageName = `${fileId}_v1.${ext}`;
  const resolvedMime = mimeType || EXT_MIME[ext] || 'application/octet-stream';
  const kind = classifyKind(ext);
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');

  // SHA-256 deduplication per user & conversation (avoids duplicate uploads)
  const dup = db.prepare(`
    SELECT f.* FROM files f
    JOIN file_versions v ON v.file_id = f.id AND v.version_num = f.current_version
    WHERE f.user_id = ? AND f.conversation_id = ? AND v.sha256 = ? AND f.original_name = ?
    LIMIT 1
  `).get(userId, sanitizeId(conversationId), sha256, safeName);
  if (dup && !isArtifact) {
    return { ...formatFileRow(dup), deduplicated: true };
  }

  fs.writeFileSync(safeDiskPath(storageName), buf);

  db.prepare(`
    INSERT INTO files (id, user_id, conversation_id, source_file_id, original_name, ext, mime_type, kind, is_artifact, current_version, size_bytes, status, meta_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 'ready', ?, ?, ?)
  `).run(fileId, userId, sanitizeId(conversationId), sanitizeId(sourceFileId), safeName, ext, resolvedMime, kind, isArtifact ? 1 : 0, buf.length, JSON.stringify(meta || {}), now, now);

  db.prepare(`
    INSERT INTO file_versions (id, file_id, user_id, version_num, label, storage_name, size_bytes, sha256, mime_type, ext, note, created_at)
    VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(verId, fileId, userId, String(label || 'Original').slice(0, 60), storageName, buf.length, sha256, resolvedMime, ext, String(note || '').slice(0, 240), now);

  return formatFileRow(db.prepare('SELECT * FROM files WHERE id = ?').get(fileId));
}

function addFileVersion({ userId, fileId, buffer, label = '', note = '', extOverride = '', mimeOverride = '' }) {
  const db = getDb();
  const row = db.prepare('SELECT * FROM files WHERE id = ?').get(fileId);
  if (!row) {
    const err = new Error('File not found.');
    err.statusCode = 404;
    throw err;
  }
  if (row.user_id !== userId) {
    const err = new Error('Cross-user file access denied.');
    err.statusCode = 403;
    throw err;
  }
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || '');
  if (buf.length > MAX_UPLOAD_BYTES) {
    const err = new Error('File version exceeds maximum size limit.');
    err.statusCode = 413;
    throw err;
  }

  const nextVer = Number(row.current_version || 1) + 1;
  const ext = extOverride ? String(extOverride).toLowerCase().replace(/[^a-z0-9]/g, '') : row.ext;
  const mime = mimeOverride || EXT_MIME[ext] || row.mime_type;
  const storageName = `${row.id}_v${nextVer}.${ext}`;
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  const now = Date.now();
  const verId = `fv_${now}_${crypto.randomBytes(4).toString('hex')}`;
  const verLabel = String(label || `Version ${nextVer}`).slice(0, 60);

  fs.writeFileSync(safeDiskPath(storageName), buf);

  db.prepare(`
    INSERT INTO file_versions (id, file_id, user_id, version_num, label, storage_name, size_bytes, sha256, mime_type, ext, note, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(verId, row.id, userId, nextVer, verLabel, storageName, buf.length, sha256, mime, ext, String(note || '').slice(0, 240), now);

  db.prepare(`
    UPDATE files SET current_version = ?, size_bytes = ?, updated_at = ? WHERE id = ?
  `).run(nextVer, buf.length, now, row.id);

  return {
    file: formatFileRow(db.prepare('SELECT * FROM files WHERE id = ?').get(row.id)),
    version: formatVersionRow(db.prepare('SELECT * FROM file_versions WHERE id = ?').get(verId)),
  };
}

function formatFileRow(r) {
  if (!r) return null;
  let meta = {};
  try { meta = JSON.parse(r.meta_json || '{}'); } catch (e) {}
  return {
    id: r.id,
    conversationId: r.conversation_id || '',
    sourceFileId: r.source_file_id || '',
    name: r.original_name,
    ext: r.ext,
    mimeType: r.mime_type,
    kind: r.kind,
    isArtifact: Boolean(r.is_artifact),
    currentVersion: Number(r.current_version || 1),
    sizeBytes: Number(r.size_bytes || 0),
    status: r.status || 'ready',
    meta,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    downloadUrl: `/api/storage?action=download&fileId=${encodeURIComponent(r.id)}`,
    previewUrl: `/api/storage?action=download&fileId=${encodeURIComponent(r.id)}&inline=1`,
  };
}

function formatVersionRow(v) {
  if (!v) return null;
  return {
    id: v.id,
    fileId: v.file_id,
    version: Number(v.version_num),
    label: v.label,
    sizeBytes: Number(v.size_bytes),
    sha256: v.sha256,
    mimeType: v.mime_type,
    ext: v.ext,
    note: v.note || '',
    createdAt: v.created_at,
    downloadUrl: `/api/storage?action=download&fileId=${encodeURIComponent(v.file_id)}&version=${v.version_num}`,
  };
}

function readFileVersionBuffer(userId, fileId, versionNum = 0) {
  const db = getDb();
  const row = db.prepare('SELECT * FROM files WHERE id = ?').get(fileId);
  if (!row) {
    const err = new Error('File not found.');
    err.statusCode = 404;
    throw err;
  }
  if (row.user_id !== userId) {
    const err = new Error('Cross-user file access denied.');
    err.statusCode = 403;
    throw err;
  }
  const targetVer = versionNum > 0 ? versionNum : Number(row.current_version || 1);
  const ver = db.prepare('SELECT * FROM file_versions WHERE file_id = ? AND version_num = ?').get(fileId, targetVer);
  if (!ver) {
    const err = new Error(`Version ${targetVer} not found.`);
    err.statusCode = 404;
    throw err;
  }
  const diskPath = safeDiskPath(ver.storage_name);
  if (!fs.existsSync(diskPath)) {
    const err = new Error('Stored file payload is missing on disk.');
    err.statusCode = 404;
    throw err;
  }
  return {
    file: formatFileRow(row),
    version: formatVersionRow(ver),
    buffer: fs.readFileSync(diskPath),
  };
}

function parseQuery(req) {
  if (req.query && typeof req.query === 'object') return req.query;
  try {
    const u = new URL(req.url || '/', 'http://localhost');
    return Object.fromEntries(u.searchParams.entries());
  } catch (e) {
    return {};
  }
}

async function handler(req, res) {
  const corsOk = Auth.applyCors(req, res, 'GET, POST, PUT, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(corsOk ? 204 : 403).end();
  if (!corsOk) return Auth.sendSafeError(res, 403, 'cors_denied', 'Origin not allowed.', false);

  if (process.env.VERCEL === '1' && !process.env.COGNI_EXTERNAL_STORAGE_READY) {
    return Auth.sendSafeError(res, 503, 'storage_not_configured', 'Durable cloud database/object storage is not configured on Vercel yet. Local SQLite is disabled on stateless serverless.', false);
  }

  const query = parseQuery(req);
  const reqWithQ = { ...req, query };
  const auth = resolveUser(reqWithQ);
  if (!auth.ok) return res.status(auth.status).json({ ok: false, error: auth.error });
  const { userId } = auth;

  const clientIp = String((req.headers && req.headers['x-real-ip']) || (req.headers && req.headers['x-forwarded-for']) || 'anon').split(',')[0].trim();
  if (!checkRateLimit(clientIp)) {
    return res.status(429).json({ ok: false, error: 'rate_limited' });
  }

  const action = String((req.body && req.body.action) || query.action || '').trim().toLowerCase();

  try {
    const db = getDb();

    // GET /api/storage?action=download&fileId=...(&version=...) (&inline=1)
    if (req.method === 'GET' && action === 'download') {
      const fileId = sanitizeId(query.fileId);
      const version = Number(query.version || 0);
      const wantInline = query.inline === '1' || query.inline === 'true';
      const loaded = readFileVersionBuffer(userId, fileId, version);
      const allowInline = wantInline && SAFE_INLINE_EXTS.has(String(loaded.version.ext || '').toLowerCase());
      const safeDownloadName = loaded.file.name.replace(/[\r\n"]/g, '_');
      res.setHeader('Content-Type', allowInline ? (loaded.version.mimeType || 'application/octet-stream') : (loaded.version.ext === 'html' ? 'text/plain; charset=utf-8' : (loaded.version.mimeType || 'application/octet-stream')));
      res.setHeader('Content-Length', loaded.buffer.length);
      res.setHeader('Content-Disposition', `${allowInline ? 'inline' : 'attachment'}; filename="${safeDownloadName}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
      res.statusCode = 200;
      return res.end(loaded.buffer);
    }

    // GET /api/storage?action=list_conversations
    if ((req.method === 'GET' || req.method === 'POST') && action === 'list_conversations') {
      const rows = db.prepare('SELECT id, title, is_custom_title, page, meta_json, created_at, updated_at, turns_json FROM conversations WHERE user_id = ? ORDER BY updated_at DESC LIMIT 60').all(userId);
      const conversations = rows.map((r) => {
        let turns = [];
        try { turns = JSON.parse(r.turns_json || '[]'); } catch (e) {}
        let meta = {};
        try { meta = JSON.parse(r.meta_json || '{}'); } catch (e) {}
        return {
          id: r.id,
          title: r.title,
          isCustomTitle: Boolean(r.is_custom_title),
          page: r.page || '',
          turnCount: Array.isArray(turns) ? turns.length : 0,
          meta,
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        };
      });
      return res.status(200).json({ ok: true, conversations });
    }

    // GET /api/storage?action=get_conversation&id=...
    if ((req.method === 'GET' || req.method === 'POST') && action === 'get_conversation') {
      const id = sanitizeId((req.body && req.body.id) || query.id);
      const row = db.prepare('SELECT * FROM conversations WHERE id = ?').get(id);
      if (!row) return res.status(404).json({ ok: false, error: 'Conversation not found.' });
      if (row.user_id !== userId) return res.status(403).json({ ok: false, error: 'Cross-user conversation access denied.' });
      let turns = [];
      try { turns = JSON.parse(row.turns_json || '[]'); } catch (e) {}
      let meta = {};
      try { meta = JSON.parse(row.meta_json || '{}'); } catch (e) {}
      const fileRows = db.prepare('SELECT * FROM files WHERE user_id = ? AND conversation_id = ? ORDER BY created_at ASC').all(userId, id);
      return res.status(200).json({
        ok: true,
        conversation: {
          id: row.id,
          title: row.title,
          isCustomTitle: Boolean(row.is_custom_title),
          page: row.page || '',
          turns,
          meta,
          files: fileRows.map(formatFileRow),
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        },
      });
    }

    // POST /api/storage { action: 'save_conversation', conversation, expectedUpdatedAt? }
    if (req.method === 'POST' && action === 'save_conversation') {
      const conv = (req.body && req.body.conversation) || req.body || {};
      const id = sanitizeId(conv.id, `chat_${Date.now()}`);
      const existing = db.prepare('SELECT user_id, created_at, updated_at, sync_version, archived, project_id FROM conversations WHERE id = ?').get(id);
      if (existing && existing.user_id !== userId) {
        return res.status(403).json({ ok: false, error: 'Cross-user conversation overwrite denied.' });
      }
      // Optimistic concurrency guard: reject stale multi-device overwrites with 409 Conflict
      const expectedUpdatedAt = (req.body && req.body.expectedUpdatedAt) || conv.expectedUpdatedAt;
      if (existing && typeof expectedUpdatedAt === 'number' && expectedUpdatedAt > 0 && existing.updated_at !== expectedUpdatedAt) {
        return res.status(409).json({
          ok: false,
          errorCode: 'sync_conflict',
          error: 'This conversation was updated on another device. Refresh to merge latest changes.',
          serverUpdatedAt: existing.updated_at,
          serverSyncVersion: existing.sync_version || 1,
        });
      }
      const now = Date.now();
      const createdAt = existing ? existing.created_at : now;
      const syncVersion = existing ? (Number(existing.sync_version || 1) + 1) : 1;
      const title = String(conv.title || 'Saved Chat').slice(0, 140);
      const isCustom = conv.isCustomTitle ? 1 : 0;
      const page = String(conv.page || '').slice(0, 120);
      const archived = conv.archived !== undefined ? (conv.archived ? 1 : 0) : (existing ? Number(existing.archived || 0) : 0);
      const projectId = conv.projectId !== undefined ? sanitizeId(conv.projectId) : (existing ? String(existing.project_id || '') : '');
      const turns = Array.isArray(conv.turns) ? conv.turns.slice(-100) : [];
      const meta = (conv.meta && typeof conv.meta === 'object') ? conv.meta : {};

      db.prepare(`
        INSERT INTO conversations (id, user_id, title, is_custom_title, page, turns_json, meta_json, archived, project_id, sync_version, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          title = excluded.title,
          is_custom_title = excluded.is_custom_title,
          page = excluded.page,
          turns_json = excluded.turns_json,
          meta_json = excluded.meta_json,
          archived = excluded.archived,
          project_id = excluded.project_id,
          sync_version = excluded.sync_version,
          updated_at = excluded.updated_at
      `).run(id, userId, title, isCustom, page, JSON.stringify(turns), JSON.stringify(meta), archived, projectId, syncVersion, createdAt, now);

      // Sync normalized `messages` table cleanly for queryability & persistence
      const upsertMsg = db.prepare(`
        INSERT INTO messages (id, conversation_id, user_id, seq_num, role, content, versions_json, active_version, status, meta_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          seq_num = excluded.seq_num,
          content = excluded.content,
          versions_json = excluded.versions_json,
          active_version = excluded.active_version,
          status = excluded.status,
          meta_json = excluded.meta_json,
          updated_at = excluded.updated_at
      `);
      turns.forEach((t, idx) => {
        const ts = Number(t.ts || now);
        const uId = sanitizeId(t.msgId, `${id}_u_${idx}`);
        const bId = `${uId}_a`;
        const hasVers = Array.isArray(t.versions) && t.versions.length > 1;
        upsertMsg.run(uId, id, userId, idx * 2, 'user', String(t.user || ''), hasVers ? JSON.stringify(t.versions.map((v) => v.user)) : '[]', Number(t.activeVersionIdx || 0), 'completed', JSON.stringify({ ts }), ts, now);
        upsertMsg.run(bId, id, userId, idx * 2 + 1, 'assistant', String(t.bot || ''), hasVers ? JSON.stringify(t.versions.map((v) => v.bot)) : '[]', Number(t.activeVersionIdx || 0), (t.mqState && t.mqState.failed) ? 'failed' : ((t.mqState && !t.mqState.isComplete) ? 'incomplete' : 'completed'), JSON.stringify({ elapsedMs: t.elapsedMs, mqState: t.mqState || null }), ts, now);
      });

      return res.status(200).json({ ok: true, id, updatedAt: now, syncVersion, savedMessageCount: turns.length * 2 });
    }

    // POST /api/storage { action: 'rename_conversation', id, title }
    if (req.method === 'POST' && action === 'rename_conversation') {
      const id = sanitizeId(req.body && req.body.id);
      const title = String((req.body && req.body.title) || '').trim().slice(0, 140);
      if (!title) return res.status(400).json({ ok: false, error: 'Title is required.' });
      const row = db.prepare('SELECT user_id FROM conversations WHERE id = ?').get(id);
      if (!row) return res.status(404).json({ ok: false, error: 'Conversation not found.' });
      if (row.user_id !== userId) return res.status(403).json({ ok: false, error: 'Cross-user access denied.' });
      const now = Date.now();
      db.prepare('UPDATE conversations SET title = ?, is_custom_title = 1, sync_version = sync_version + 1, updated_at = ? WHERE id = ?').run(title, now, id);
      return res.status(200).json({ ok: true, id, title, updatedAt: now });
    }

    // POST /api/storage { action: 'archive_conversation', id, archived }
    if (req.method === 'POST' && action === 'archive_conversation') {
      const id = sanitizeId(req.body && req.body.id);
      const archived = req.body && req.body.archived === false ? 0 : 1;
      const row = db.prepare('SELECT user_id FROM conversations WHERE id = ?').get(id);
      if (!row) return res.status(404).json({ ok: false, error: 'Conversation not found.' });
      if (row.user_id !== userId) return res.status(403).json({ ok: false, error: 'Cross-user access denied.' });
      const now = Date.now();
      db.prepare('UPDATE conversations SET archived = ?, sync_version = sync_version + 1, updated_at = ? WHERE id = ?').run(archived, now, id);
      return res.status(200).json({ ok: true, id, archived: Boolean(archived), updatedAt: now });
    }

    // GET/POST /api/storage?action=search_conversations&q=...(&includeArchived=1)
    if ((req.method === 'GET' || req.method === 'POST') && action === 'search_conversations') {
      const q = String((req.body && req.body.q) || query.q || '').trim();
      const includeArchived = Boolean((req.body && req.body.includeArchived) || query.includeArchived === '1');
      const like = `%${q}%`;
      const rows = includeArchived
        ? db.prepare('SELECT id, title, archived, project_id, sync_version, updated_at, created_at FROM conversations WHERE user_id = ? AND (title LIKE ? OR turns_json LIKE ?) ORDER BY updated_at DESC LIMIT 60').all(userId, like, like)
        : db.prepare('SELECT id, title, archived, project_id, sync_version, updated_at, created_at FROM conversations WHERE user_id = ? AND archived = 0 AND (title LIKE ? OR turns_json LIKE ?) ORDER BY updated_at DESC LIMIT 60').all(userId, like, like);
      return res.status(200).json({ ok: true, conversations: rows.map((r) => ({ id: r.id, title: r.title, archived: Boolean(r.archived), projectId: r.project_id || '', syncVersion: r.sync_version || 1, updatedAt: r.updated_at, createdAt: r.created_at })) });
    }

    // POST /api/storage { action: 'rename_file', fileId, name }
    if (req.method === 'POST' && action === 'rename_file') {
      const fileId = sanitizeId(req.body && req.body.fileId);
      const nextName = sanitizeFileName(req.body && req.body.name);
      const row = db.prepare('SELECT user_id FROM files WHERE id = ?').get(fileId);
      if (!row) return res.status(404).json({ ok: false, error: 'File not found.' });
      if (row.user_id !== userId) return res.status(403).json({ ok: false, error: 'Cross-user access denied.' });
      const now = Date.now();
      db.prepare('UPDATE files SET original_name = ?, updated_at = ? WHERE id = ?').run(nextName, now, fileId);
      return res.status(200).json({ ok: true, file: formatFileRow(db.prepare('SELECT * FROM files WHERE id = ?').get(fileId)) });
    }

    // GET/POST /api/storage?action=search_files(&q=...&kind=...)
    if ((req.method === 'GET' || req.method === 'POST') && action === 'search_files') {
      const q = String((req.body && req.body.q) || query.q || '').trim();
      const kind = String((req.body && req.body.kind) || query.kind || '').trim().toLowerCase();
      const like = `%${q}%`;
      const rows = kind && kind !== 'all'
        ? db.prepare('SELECT * FROM files WHERE user_id = ? AND kind = ? AND original_name LIKE ? ORDER BY updated_at DESC LIMIT 100').all(userId, kind, like)
        : db.prepare('SELECT * FROM files WHERE user_id = ? AND original_name LIKE ? ORDER BY updated_at DESC LIMIT 100').all(userId, like);
      return res.status(200).json({ ok: true, files: rows.map(formatFileRow) });
    }

    // Memory Center CRUD (separates user-approved memory from auto-generated summaries)
    if (req.method === 'POST' && action === 'save_memory') {
      const content = String((req.body && req.body.content) || '').trim().slice(0, 4000);
      if (!content) return res.status(400).json({ ok: false, error: 'Memory content required.' });
      const kind = ['approved_preference', 'project_context', 'saved_instruction', 'auto_summary'].includes(req.body.kind) ? req.body.kind : 'approved_preference';
      const userApproved = kind === 'auto_summary' ? 0 : (req.body.userApproved === false ? 0 : 1);
      const id = `mem_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      const now = Date.now();
      db.prepare('INSERT INTO memory_records (id, user_id, kind, project_id, content, user_approved, source_conversation_id, meta_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, userId, kind, sanitizeId(req.body.projectId), content, userApproved, sanitizeId(req.body.sourceConversationId), JSON.stringify(req.body.meta || {}), now, now);
      return res.status(201).json({ ok: true, memory: { id, kind, content, userApproved: Boolean(userApproved), projectId: sanitizeId(req.body.projectId), createdAt: now, updatedAt: now } });
    }

    if ((req.method === 'GET' || req.method === 'POST') && action === 'list_memory') {
      const kind = String((req.body && req.body.kind) || query.kind || '').trim();
      const approvedOnly = Boolean((req.body && req.body.approvedOnly) || query.approvedOnly === '1');
      let sql = 'SELECT * FROM memory_records WHERE user_id = ?';
      const params = [userId];
      if (kind && kind !== 'all') { sql += ' AND kind = ?'; params.push(kind); }
      if (approvedOnly) { sql += ' AND user_approved = 1'; }
      sql += ' ORDER BY updated_at DESC LIMIT 120';
      const rows = db.prepare(sql).all(...params);
      return res.status(200).json({ ok: true, memories: rows.map((r) => ({ id: r.id, kind: r.kind, projectId: r.project_id, content: r.content, userApproved: Boolean(r.user_approved), sourceConversationId: r.source_conversation_id, createdAt: r.created_at, updatedAt: r.updated_at })) });
    }

    if (req.method === 'POST' && action === 'update_memory') {
      const id = sanitizeId(req.body && req.body.id);
      const row = db.prepare('SELECT user_id FROM memory_records WHERE id = ?').get(id);
      if (!row) return res.status(404).json({ ok: false, error: 'Memory record not found.' });
      if (row.user_id !== userId) return res.status(403).json({ ok: false, error: 'Cross-user access denied.' });
      const content = String((req.body && req.body.content) || '').trim().slice(0, 4000);
      if (!content) return res.status(400).json({ ok: false, error: 'Content required.' });
      const userApproved = req.body.userApproved !== undefined ? (req.body.userApproved ? 1 : 0) : 1;
      const now = Date.now();
      db.prepare('UPDATE memory_records SET content = ?, user_approved = ?, updated_at = ? WHERE id = ?').run(content, userApproved, now, id);
      return res.status(200).json({ ok: true, id, content, userApproved: Boolean(userApproved), updatedAt: now });
    }

    if ((req.method === 'POST' || req.method === 'DELETE') && action === 'delete_memory') {
      const id = sanitizeId((req.body && req.body.id) || query.id);
      const row = db.prepare('SELECT user_id FROM memory_records WHERE id = ?').get(id);
      if (!row) return res.status(404).json({ ok: false, error: 'Memory record not found.' });
      if (row.user_id !== userId) return res.status(403).json({ ok: false, error: 'Cross-user access denied.' });
      db.prepare('DELETE FROM memory_records WHERE id = ?').run(id);
      return res.status(200).json({ ok: true, deleted: id });
    }

    // Projects & AI task history
    if (req.method === 'POST' && action === 'save_project') {
      const p = (req.body && req.body.project) || req.body || {};
      const name = String(p.name || '').trim().slice(0, 120);
      if (!name) return res.status(400).json({ ok: false, error: 'Project name required.' });
      const id = sanitizeId(p.id, `prj_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`);
      const existing = db.prepare('SELECT user_id, created_at FROM projects WHERE id = ?').get(id);
      if (existing && existing.user_id !== userId) return res.status(403).json({ ok: false, error: 'Cross-user access denied.' });
      const now = Date.now();
      db.prepare(`
        INSERT INTO projects (id, user_id, name, description, instructions, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name, description=excluded.description, instructions=excluded.instructions, updated_at=excluded.updated_at
      `).run(id, userId, name, String(p.description || '').slice(0, 1000), String(p.instructions || '').slice(0, 4000), existing ? existing.created_at : now, now);
      return res.status(200).json({ ok: true, project: { id, name, description: String(p.description || ''), instructions: String(p.instructions || ''), updatedAt: now } });
    }

    if ((req.method === 'GET' || req.method === 'POST') && action === 'list_projects') {
      const rows = db.prepare('SELECT * FROM projects WHERE user_id = ? ORDER BY updated_at DESC').all(userId);
      return res.status(200).json({ ok: true, projects: rows.map((r) => ({ id: r.id, name: r.name, description: r.description, instructions: r.instructions, createdAt: r.created_at, updatedAt: r.updated_at })) });
    }

    if (req.method === 'POST' && action === 'save_task') {
      const t = (req.body && req.body.task) || req.body || {};
      const id = sanitizeId(t.id, `tsk_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`);
      const now = Date.now();
      db.prepare(`
        INSERT INTO ai_tasks (id, user_id, conversation_id, task_type, status, error_text, meta_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET status=excluded.status, error_text=excluded.error_text, meta_json=excluded.meta_json, updated_at=excluded.updated_at
      `).run(id, userId, sanitizeId(t.conversationId), String(t.taskType || 'chat').slice(0, 48), String(t.status || 'pending').slice(0, 24), String(t.errorText || '').slice(0, 500), JSON.stringify(t.meta || {}), now, now);
      return res.status(200).json({ ok: true, id, status: String(t.status || 'pending'), updatedAt: now });
    }

    if ((req.method === 'GET' || req.method === 'POST') && action === 'list_tasks') {
      const convId = sanitizeId((req.body && req.body.conversationId) || query.conversationId);
      const rows = convId
        ? db.prepare('SELECT * FROM ai_tasks WHERE user_id = ? AND conversation_id = ? ORDER BY updated_at DESC LIMIT 80').all(userId, convId)
        : db.prepare('SELECT * FROM ai_tasks WHERE user_id = ? ORDER BY updated_at DESC LIMIT 80').all(userId);
      return res.status(200).json({ ok: true, tasks: rows.map((r) => ({ id: r.id, conversationId: r.conversation_id, taskType: r.task_type, status: r.status, errorText: r.error_text, meta: (() => { try { return JSON.parse(r.meta_json || '{}'); } catch (e) { return {}; } })(), createdAt: r.created_at, updatedAt: r.updated_at })) });
    }

    // Safe, idempotent migration from legacy localStorage sessions (creates recovery backup first!)
    if (req.method === 'POST' && action === 'migrate_local_sessions') {
      const sessions = Array.isArray(req.body && req.body.sessions) ? req.body.sessions : [];
      if (!sessions.length) return res.status(200).json({ ok: true, migrated: 0, skipped: 0, backupId: null });
      const now = Date.now();
      const backupId = `bak_${now}_${crypto.randomBytes(4).toString('hex')}`;
      db.prepare('INSERT INTO migration_backups (id, user_id, source, record_count, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(backupId, userId, 'localStorage_cogniChatSessionsV1', sessions.length, JSON.stringify(sessions), now);

      let migrated = 0;
      let skipped = 0;
      for (const s of sessions) {
        const sid = sanitizeId(s && s.id);
        if (!sid || !Array.isArray(s.turns)) { skipped++; continue; }
        const exists = db.prepare('SELECT id FROM conversations WHERE id = ?').get(sid);
        if (exists) { skipped++; continue; } // Idempotent — never duplicate or overwrite!
        db.prepare('INSERT INTO conversations (id, user_id, title, is_custom_title, page, turns_json, meta_json, archived, project_id, sync_version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 1, ?, ?)')
          .run(sid, userId, String(s.title || 'Migrated Chat').slice(0, 140), s.isCustomTitle ? 1 : 0, String(s.page || ''), JSON.stringify(s.turns), JSON.stringify({ migratedFrom: 'localStorage', backupId }), sanitizeId(s.projectId), Number(s.updatedAt || now), Number(s.updatedAt || now));
        migrated++;
      }
      return res.status(200).json({ ok: true, migrated, skipped, backupId });
    }

    // User preferences CRUD (theme, memory privacy toggle, saved instructions)
    if (req.method === 'POST' && action === 'save_preferences') {
      const p = (req.body && req.body.preferences) || req.body || {};
      const now = Date.now();
      db.prepare(`
        INSERT INTO user_preferences (user_id, display_name, theme, memory_enabled, auto_summary_enabled, saved_instructions, prefs_json, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          display_name=excluded.display_name, theme=excluded.theme, memory_enabled=excluded.memory_enabled,
          auto_summary_enabled=excluded.auto_summary_enabled, saved_instructions=excluded.saved_instructions,
          prefs_json=excluded.prefs_json, updated_at=excluded.updated_at
      `).run(
        userId,
        String(p.displayName || '').slice(0, 80),
        String(p.theme || 'dark').slice(0, 20),
        p.memoryEnabled === false ? 0 : 1,
        p.autoSummaryEnabled === false ? 0 : 1,
        String(p.savedInstructions || '').slice(0, 4000),
        JSON.stringify(p.extra || {}),
        now
      );
      return res.status(200).json({ ok: true, updatedAt: now });
    }

    if ((req.method === 'GET' || req.method === 'POST') && action === 'get_preferences') {
      const row = db.prepare('SELECT * FROM user_preferences WHERE user_id = ?').get(userId);
      if (!row) return res.status(200).json({ ok: true, preferences: { displayName: '', theme: 'dark', memoryEnabled: true, autoSummaryEnabled: true, savedInstructions: '', extra: {} } });
      return res.status(200).json({
        ok: true,
        preferences: {
          displayName: row.display_name,
          theme: row.theme,
          memoryEnabled: Boolean(row.memory_enabled),
          autoSummaryEnabled: Boolean(row.auto_summary_enabled),
          savedInstructions: row.saved_instructions,
          extra: (() => { try { return JSON.parse(row.prefs_json || '{}'); } catch (e) { return {}; } })(),
          updatedAt: row.updated_at,
        },
      });
    }

    // POST /api/storage { action: 'delete_conversation', id }
    if ((req.method === 'POST' || req.method === 'DELETE') && action === 'delete_conversation') {
      const id = sanitizeId((req.body && req.body.id) || query.id);
      const row = db.prepare('SELECT user_id FROM conversations WHERE id = ?').get(id);
      if (!row) return res.status(404).json({ ok: false, error: 'Conversation not found.' });
      if (row.user_id !== userId) return res.status(403).json({ ok: false, error: 'Cross-user delete denied.' });
      db.prepare('DELETE FROM messages WHERE conversation_id = ? AND user_id = ?').run(id, userId);
      db.prepare('DELETE FROM conversations WHERE id = ?').run(id);
      return res.status(200).json({ ok: true, deleted: id });
    }

    // POST /api/storage { action: 'upload_file', fileName, contentBase64|contentText, mimeType, conversationId, meta }
    if (req.method === 'POST' && action === 'upload_file') {
      const { fileName, contentBase64, contentText, mimeType, conversationId, meta, sourceFileId, isArtifact, label, note } = req.body || {};
      if (!fileName) return res.status(400).json({ ok: false, error: 'fileName is required.' });
      const buf = decodeContentBuffer(contentBase64, contentText);
      const saved = saveFileRecord({
        userId,
        conversationId: conversationId || '',
        sourceFileId: sourceFileId || '',
        fileName,
        buffer: buf,
        mimeType: mimeType || '',
        isArtifact: Boolean(isArtifact),
        label: label || 'Original',
        note: note || '',
        meta: (meta && typeof meta === 'object') ? meta : {},
      });
      return res.status(200).json({ ok: true, file: saved });
    }

    // GET/POST /api/storage?action=list_files(&conversationId=...)
    if ((req.method === 'GET' || req.method === 'POST') && action === 'list_files') {
      const convId = sanitizeId((req.body && req.body.conversationId) || query.conversationId);
      const rows = convId
        ? db.prepare('SELECT * FROM files WHERE user_id = ? AND conversation_id = ? ORDER BY updated_at DESC LIMIT 100').all(userId, convId)
        : db.prepare('SELECT * FROM files WHERE user_id = ? ORDER BY updated_at DESC LIMIT 100').all(userId);
      return res.status(200).json({ ok: true, files: rows.map(formatFileRow) });
    }

    // GET/POST /api/storage?action=get_file&fileId=...(&includeText=1)
    if ((req.method === 'GET' || req.method === 'POST') && action === 'get_file') {
      const fileId = sanitizeId((req.body && req.body.fileId) || query.fileId);
      const version = Number((req.body && req.body.version) || query.version || 0);
      const includeText = (req.body && req.body.includeText) || query.includeText === '1';
      const loaded = readFileVersionBuffer(userId, fileId, version);
      const verRows = db.prepare('SELECT * FROM file_versions WHERE file_id = ? ORDER BY version_num DESC').all(fileId);
      const isTextLike = /^(?:txt|md|csv|json|xml|html|css|js|ts|py|c|cpp|h|java|sql|yml|yaml|log)$/.test(loaded.version.ext);
      return res.status(200).json({
        ok: true,
        file: loaded.file,
        activeVersion: loaded.version,
        versions: verRows.map(formatVersionRow),
        ...(includeText && isTextLike ? { textContent: loaded.buffer.toString('utf8') } : {}),
      });
    }

    // POST /api/storage { action: 'save_version', fileId, contentBase64|contentText, label, note }
    if (req.method === 'POST' && action === 'save_version') {
      const { fileId, contentBase64, contentText, label, note } = req.body || {};
      const buf = decodeContentBuffer(contentBase64, contentText);
      const saved = addFileVersion({ userId, fileId: sanitizeId(fileId), buffer: buf, label, note });
      return res.status(200).json({ ok: true, ...saved });
    }

    // POST /api/storage { action: 'restore_version', fileId, version }
    if (req.method === 'POST' && action === 'restore_version') {
      const fileId = sanitizeId((req.body && req.body.fileId) || query.fileId);
      const targetVer = Number((req.body && req.body.version) || 0);
      if (!targetVer || targetVer < 1) return res.status(400).json({ ok: false, error: 'Valid version number required.' });
      const loaded = readFileVersionBuffer(userId, fileId, targetVer);
      const restored = addFileVersion({
        userId,
        fileId,
        buffer: loaded.buffer,
        label: `Restored v${targetVer}`,
        note: `Restored from version ${targetVer}`,
        extOverride: loaded.version.ext,
        mimeOverride: loaded.version.mimeType,
      });
      return res.status(200).json({ ok: true, ...restored });
    }

    // GET/POST /api/storage?action=list_versions&fileId=...
    if ((req.method === 'GET' || req.method === 'POST') && action === 'list_versions') {
      const fileId = sanitizeId((req.body && req.body.fileId) || query.fileId);
      const row = db.prepare('SELECT user_id FROM files WHERE id = ?').get(fileId);
      if (!row) return res.status(404).json({ ok: false, error: 'File not found.' });
      if (row.user_id !== userId) return res.status(403).json({ ok: false, error: 'Cross-user access denied.' });
      const rows = db.prepare('SELECT * FROM file_versions WHERE file_id = ? ORDER BY version_num DESC').all(fileId);
      return res.status(200).json({ ok: true, versions: rows.map(formatVersionRow) });
    }

    // POST/DELETE /api/storage { action: 'delete_file', fileId }
    if ((req.method === 'POST' || req.method === 'DELETE') && action === 'delete_file') {
      const fileId = sanitizeId((req.body && req.body.fileId) || query.fileId);
      const row = db.prepare('SELECT user_id FROM files WHERE id = ?').get(fileId);
      if (!row) return res.status(404).json({ ok: false, error: 'File not found.' });
      if (row.user_id !== userId) return res.status(403).json({ ok: false, error: 'Cross-user file delete denied.' });
      const vers = db.prepare('SELECT storage_name FROM file_versions WHERE file_id = ?').all(fileId);
      for (const v of vers) {
        try {
          const dp = safeDiskPath(v.storage_name);
          if (fs.existsSync(dp)) fs.unlinkSync(dp);
        } catch (e) {}
      }
      db.prepare('DELETE FROM file_versions WHERE file_id = ?').run(fileId);
      db.prepare('DELETE FROM files WHERE id = ?').run(fileId);
      return res.status(200).json({ ok: true, deleted: fileId, removedVersions: vers.length });
    }

    // POST /api/storage { action: 'save_workspace_state', activeConversationId, lastOpenedFileId, state }
    if (req.method === 'POST' && action === 'save_workspace_state') {
      const { activeConversationId = '', lastOpenedFileId = '', state = {} } = req.body || {};
      const now = Date.now();
      db.prepare(`
        INSERT INTO workspace_state (user_id, active_conversation_id, last_opened_file_id, state_json, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          active_conversation_id = excluded.active_conversation_id,
          last_opened_file_id = excluded.last_opened_file_id,
          state_json = excluded.state_json,
          updated_at = excluded.updated_at
      `).run(userId, sanitizeId(activeConversationId), sanitizeId(lastOpenedFileId), JSON.stringify(state || {}), now);
      return res.status(200).json({ ok: true, updatedAt: now });
    }

    // GET/POST /api/storage?action=get_workspace_state
    if ((req.method === 'GET' || req.method === 'POST') && action === 'get_workspace_state') {
      const row = db.prepare('SELECT * FROM workspace_state WHERE user_id = ?').get(userId);
      if (!row) return res.status(200).json({ ok: true, workspaceState: null });
      let state = {};
      try { state = JSON.parse(row.state_json || '{}'); } catch (e) {}
      return res.status(200).json({
        ok: true,
        workspaceState: {
          activeConversationId: row.active_conversation_id || '',
          lastOpenedFileId: row.last_opened_file_id || '',
          state,
          updatedAt: row.updated_at,
        },
      });
    }

    return res.status(400).json({ ok: false, error: `Unknown storage action: ${action || '(missing)'}` });
  } catch (err) {
    const code = Number(err.statusCode || 500);
    return res.status(code).json({ ok: false, error: err.message || 'Storage error' });
  }
}

module.exports = handler;
module.exports.saveFileRecord = saveFileRecord;
module.exports.addFileVersion = addFileVersion;
module.exports.readFileVersionBuffer = readFileVersionBuffer;
module.exports.getDb = getDb;
module.exports.resetDbForTests = resetDbForTests;
module.exports.EXT_MIME = EXT_MIME;
