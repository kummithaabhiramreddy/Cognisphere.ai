'use strict';

/**
 * CogniSphere AI — Zero-Dependency Cloud Persistence Adapter
 *   - Database: Turso (LibSQL HTTP Pipeline API v2, native `fetch`)
 *   - Object Storage: Supabase Storage REST (NO card required) OR Cloudflare R2 (optional S3 SigV4)
 *
 * Strictly zero npm dependencies; works identically on local Node.js (>=22.5)
 * and Vercel serverless functions. Never logs or returns secret tokens/keys.
 */

const crypto = require('crypto');

function getTursoConfig() {
  const rawUrl = String(process.env.TURSO_DATABASE_URL || '').trim();
  const authToken = String(process.env.TURSO_AUTH_TOKEN || '').trim();
  const httpBase = normalizeTursoHttpBase(rawUrl);
  return {
    configured: Boolean(httpBase && authToken),
    httpBase,
    authToken,
  };
}

function getR2Config() {
  const accountId = String(process.env.R2_ACCOUNT_ID || '').trim();
  const accessKeyId = String(process.env.R2_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = String(process.env.R2_SECRET_ACCESS_KEY || '').trim();
  const bucket = String(process.env.R2_BUCKET_NAME || '').trim();
  const validAccount = /^[a-z0-9]{16,64}$/i.test(accountId);
  const validBucket = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/i.test(bucket);
  const configured = Boolean(validAccount && validBucket && accessKeyId && secretAccessKey);
  return {
    configured,
    accountId,
    accessKeyId,
    secretAccessKey,
    bucket,
    endpoint: validAccount ? `https://${accountId}.r2.cloudflarestorage.com` : '',
    region: 'auto',
    service: 's3',
  };
}

function isTursoConfigured() {
  return getTursoConfig().configured;
}

function isR2Configured() {
  return getR2Config().configured;
}

function getSupabaseStorageConfig() {
  const rawUrl = String(process.env.SUPABASE_URL || '').trim();
  const serviceKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const bucket = String(process.env.SUPABASE_STORAGE_BUCKET || 'cognisphere-uploads').trim();
  const httpBase = normalizeTursoHttpBase(rawUrl);
  const validBucket = /^[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]$/i.test(bucket);
  const configured = Boolean(httpBase && serviceKey && validBucket);
  return {
    configured,
    httpBase,
    serviceKey,
    bucket,
  };
}

function isSupabaseStorageConfigured() {
  return getSupabaseStorageConfig().configured;
}

function getObjectStorageProvider() {
  if (isSupabaseStorageConfigured()) return 'supabase';
  if (isR2Configured()) return 'r2';
  return 'none';
}

function isObjectStorageConfigured() {
  return getObjectStorageProvider() !== 'none';
}

function isCloudReady() {
  return isTursoConfigured() && isObjectStorageConfigured();
}

function getCloudStatus() {
  const turso = getTursoConfig();
  const r2 = getR2Config();
  const supa = getSupabaseStorageConfig();
  const provider = getObjectStorageProvider();
  let tursoHost = '';
  if (turso.httpBase) {
    try { tursoHost = new URL(turso.httpBase).hostname; } catch (e) { tursoHost = ''; }
  }
  return {
    tursoConfigured: turso.configured,
    tursoHost: turso.configured ? tursoHost : '',
    supabaseStorageConfigured: supa.configured,
    supabaseBucket: supa.configured ? supa.bucket : '',
    r2Configured: r2.configured,
    r2Bucket: r2.configured ? r2.bucket : '',
    objectStorageProvider: provider,
    cloudReady: turso.configured && provider !== 'none',
  };
}

/**
 * Converts `libsql://host` or `https://host` into `https://host` and blocks unsafe targets.
 */
function normalizeTursoHttpBase(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  let normalized = s;
  if (/^libsql:\/\//i.test(normalized)) {
    normalized = normalized.replace(/^libsql:\/\//i, 'https://');
  }
  let parsed;
  try {
    parsed = new URL(normalized);
  } catch (e) {
    return '';
  }
  if (parsed.protocol !== 'https:') return '';
  if (parsed.username || parsed.password) return '';
  const host = parsed.hostname.toLowerCase();
  // Block loopback / link-local / private IP literals for SSRF safety
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host === '::1' ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(?:1[6-9]|2\d|3[01])\./.test(host) ||
    /^\[?(?:fc|fd|fe[89ab])[0-9a-f]/i.test(host)
  ) {
    return '';
  }
  return `${parsed.protocol}//${parsed.host}`;
}

// ---------- Turso LibSQL HTTP Pipeline v2 ----------

function encodeTursoArg(val) {
  if (val === null || val === undefined) return { type: 'null' };
  if (typeof val === 'boolean') return { type: 'integer', value: val ? '1' : '0' };
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return { type: 'null' };
    if (Number.isInteger(val)) return { type: 'integer', value: String(val) };
    return { type: 'float', value: val };
  }
  if (typeof val === 'bigint') return { type: 'integer', value: val.toString() };
  if (Buffer.isBuffer(val)) return { type: 'blob', base64: val.toString('base64') };
  if (val instanceof Uint8Array) return { type: 'blob', base64: Buffer.from(val).toString('base64') };
  return { type: 'text', value: String(val) };
}

function decodeTursoCell(cell) {
  if (!cell || cell.type === 'null') return null;
  if (cell.type === 'integer') return Number(cell.value);
  if (cell.type === 'float') return Number(cell.value);
  if (cell.type === 'blob') return Buffer.from(String(cell.base64 || ''), 'base64');
  return String(cell.value ?? '');
}

function decodeTursoResult(resultObj) {
  const cols = Array.isArray(resultObj && resultObj.cols) ? resultObj.cols.map((c) => c.name) : [];
  const rawRows = Array.isArray(resultObj && resultObj.rows) ? resultObj.rows : [];
  const rows = rawRows.map((rawRow) => {
    const obj = {};
    for (let i = 0; i < cols.length; i += 1) {
      obj[cols[i]] = decodeTursoCell(rawRow[i]);
    }
    return obj;
  });
  return {
    columns: cols,
    rows,
    rowsAffected: Number((resultObj && resultObj.affected_row_count) || 0),
    lastInsertRowid: resultObj && resultObj.last_insert_rowid != null ? Number(resultObj.last_insert_rowid) : null,
  };
}

async function tursoPipeline(statements, opts = {}) {
  const cfg = getTursoConfig();
  if (!cfg.configured) {
    const err = new Error('Turso database is not configured (set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN).');
    err.statusCode = 503;
    throw err;
  }
  const fetchFn = opts.fetchImpl || global.fetch;
  if (typeof fetchFn !== 'function') {
    throw new Error('Global fetch is unavailable in this Node runtime.');
  }
  const requests = statements.map((st) => ({
    type: 'execute',
    stmt: {
      sql: String(st.sql || ''),
      ...(Array.isArray(st.args) && st.args.length ? { args: st.args.map(encodeTursoArg) } : {}),
    },
  }));
  requests.push({ type: 'close' });

  const timeoutMs = Number(opts.timeoutMs || 15000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    res = await fetchFn(`${cfg.httpBase}/v2/pipeline`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.authToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ requests }),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    const err = new Error(`Turso HTTP error ${res.status}`);
    err.statusCode = res.status >= 400 && res.status < 600 ? 502 : 500;
    throw err;
  }
  const data = await res.json();
  const results = Array.isArray(data && data.results) ? data.results : [];
  const out = [];
  for (let i = 0; i < statements.length; i += 1) {
    const entry = results[i];
    if (!entry) {
      out.push({ columns: [], rows: [], rowsAffected: 0, lastInsertRowid: null });
      continue;
    }
    if (entry.type === 'error') {
      const msg = (entry.error && entry.error.message) || 'Turso SQL execution error';
      const err = new Error(msg);
      err.statusCode = 500;
      throw err;
    }
    out.push(decodeTursoResult(entry.response && entry.response.result));
  }
  return out;
}

async function tursoExecute(sql, args = [], opts = {}) {
  const [res] = await tursoPipeline([{ sql, args }], opts);
  return res;
}

const CLOUD_SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    display_name TEXT NOT NULL DEFAULT '',
    password_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS user_preferences (
    user_id TEXT PRIMARY KEY,
    display_name TEXT NOT NULL DEFAULT '',
    theme TEXT NOT NULL DEFAULT 'dark',
    memory_enabled INTEGER NOT NULL DEFAULT 1,
    auto_summary_enabled INTEGER NOT NULL DEFAULT 1,
    saved_instructions TEXT NOT NULL DEFAULT '',
    prefs_json TEXT NOT NULL DEFAULT '{}',
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    title TEXT NOT NULL,
    is_custom_title INTEGER NOT NULL DEFAULT 0,
    page TEXT DEFAULT '',
    turns_json TEXT NOT NULL DEFAULT '[]',
    meta_json TEXT NOT NULL DEFAULT '{}',
    archived INTEGER NOT NULL DEFAULT 0,
    project_id TEXT NOT NULL DEFAULT '',
    sync_version INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_conversations_user_updated ON conversations(user_id, updated_at DESC)`,
  `CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    seq_num INTEGER NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    versions_json TEXT NOT NULL DEFAULT '[]',
    active_version INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'completed',
    meta_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_messages_conv_seq ON messages(conversation_id, seq_num ASC)`,
  `CREATE INDEX IF NOT EXISTS idx_messages_user ON messages(user_id, updated_at DESC)`,
  `CREATE TABLE IF NOT EXISTS files (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    conversation_id TEXT DEFAULT '',
    source_file_id TEXT DEFAULT '',
    original_name TEXT NOT NULL,
    ext TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    current_version INTEGER NOT NULL DEFAULT 1,
    is_artifact INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'ready',
    meta_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_files_user_updated ON files(user_id, updated_at DESC)`,
  `CREATE TABLE IF NOT EXISTS file_versions (
    id TEXT PRIMARY KEY,
    file_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    version_num INTEGER NOT NULL,
    storage_name TEXT NOT NULL,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    sha256 TEXT NOT NULL DEFAULT '',
    ext TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    UNIQUE(file_id, version_num)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_file_versions_file ON file_versions(file_id, version_num DESC)`,
  `CREATE TABLE IF NOT EXISTS message_attachments (
    id TEXT PRIMARY KEY,
    message_id TEXT NOT NULL,
    file_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    version_num INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    UNIQUE(message_id, file_id, version_num)
  )`,
  `CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    instructions TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS memory_records (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'approved_preference',
    project_id TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL,
    user_approved INTEGER NOT NULL DEFAULT 0,
    source_conversation_id TEXT NOT NULL DEFAULT '',
    meta_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS ai_tasks (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL DEFAULT '',
    task_type TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    error_text TEXT NOT NULL DEFAULT '',
    meta_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS workspace_state (
    user_id TEXT PRIMARY KEY,
    active_conversation_id TEXT DEFAULT '',
    last_opened_file_id TEXT DEFAULT '',
    state_json TEXT NOT NULL DEFAULT '{}',
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS migration_backups (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    source TEXT NOT NULL,
    record_count INTEGER NOT NULL DEFAULT 0,
    payload_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at INTEGER NOT NULL
  )`,
];

let _cloudSchemaReady = false;
async function ensureCloudSchema(opts = {}) {
  if (_cloudSchemaReady && !opts.force) return { ok: true, cached: true };
  await tursoPipeline(CLOUD_SCHEMA_STATEMENTS.map((sql) => ({ sql })), opts);
  _cloudSchemaReady = true;
  return { ok: true, cached: false, statementCount: CLOUD_SCHEMA_STATEMENTS.length };
}

// ---------- Cloudflare R2 (AWS SigV4 S3 Client) ----------

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

function sanitizeObjectKey(rawKey) {
  const key = String(rawKey || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!key || key.length > 512) throw new Error('Invalid object key.');
  const segments = key.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || /[\0\r\n]/.test(seg)) {
      throw new Error('Unsafe object key rejected.');
    }
  }
  return segments.map((s) => encodeURIComponent(s).replace(/%2D/g, '-').replace(/%5F/g, '_').replace(/%2E/g, '.')).join('/');
}

function signR2Request({ method, key, payload = Buffer.alloc(0), contentType = '', cfg, now = new Date() }) {
  const safeKey = sanitizeObjectKey(key);
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const host = `${cfg.accountId}.r2.cloudflarestorage.com`;
  const canonicalUri = `/${cfg.bucket}/${safeKey}`;
  const payloadHash = sha256Hex(payload);

  const headerPairs = [
    ['host', host],
    ['x-amz-content-sha256', payloadHash],
    ['x-amz-date', amzDate],
  ];
  if (contentType) headerPairs.push(['content-type', contentType]);
  headerPairs.sort((a, b) => a[0].localeCompare(b[0]));

  const canonicalHeaders = headerPairs.map(([k, v]) => `${k}:${v}\n`).join('');
  const signedHeaders = headerPairs.map(([k]) => k).join(';');
  const canonicalRequest = [
    method.toUpperCase(),
    canonicalUri,
    '',
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${cfg.region}/${cfg.service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmacSha256(`AWS4${cfg.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, cfg.region);
  const kService = hmacSha256(kRegion, cfg.service);
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  const authorization = `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  const headers = {
    Authorization: authorization,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
    ...(contentType ? { 'Content-Type': contentType } : {}),
  };

  return {
    url: `${cfg.endpoint}${canonicalUri}`,
    headers,
    signedHeaders,
    canonicalUri,
    payloadHash,
  };
}

async function r2PutObject(key, buffer, contentType = 'application/octet-stream', opts = {}) {
  const cfg = getR2Config();
  if (!cfg.configured) {
    const err = new Error('Cloudflare R2 is not configured (set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME).');
    err.statusCode = 503;
    throw err;
  }
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || '');
  const signed = signR2Request({ method: 'PUT', key, payload: buf, contentType, cfg, now: opts.now });
  const fetchFn = opts.fetchImpl || global.fetch;
  const res = await fetchFn(signed.url, { method: 'PUT', headers: signed.headers, body: buf });
  if (!res.ok) {
    const err = new Error(`Cloudflare R2 PUT failed (${res.status})`);
    err.statusCode = 502;
    throw err;
  }
  return { ok: true, key, sizeBytes: buf.length, etag: res.headers && res.headers.get ? (res.headers.get('etag') || '') : '' };
}

async function r2GetObject(key, opts = {}) {
  const cfg = getR2Config();
  if (!cfg.configured) {
    const err = new Error('Cloudflare R2 is not configured.');
    err.statusCode = 503;
    throw err;
  }
  const signed = signR2Request({ method: 'GET', key, payload: Buffer.alloc(0), cfg, now: opts.now });
  const fetchFn = opts.fetchImpl || global.fetch;
  const res = await fetchFn(signed.url, { method: 'GET', headers: signed.headers });
  if (res.status === 404) return null;
  if (!res.ok) {
    const err = new Error(`Cloudflare R2 GET failed (${res.status})`);
    err.statusCode = 502;
    throw err;
  }
  const arr = await res.arrayBuffer();
  return {
    buffer: Buffer.from(arr),
    contentType: (res.headers && res.headers.get && res.headers.get('content-type')) || 'application/octet-stream',
  };
}

async function r2DeleteObject(key, opts = {}) {
  const cfg = getR2Config();
  if (!cfg.configured) {
    const err = new Error('Cloudflare R2 is not configured.');
    err.statusCode = 503;
    throw err;
  }
  const signed = signR2Request({ method: 'DELETE', key, payload: Buffer.alloc(0), cfg, now: opts.now });
  const fetchFn = opts.fetchImpl || global.fetch;
  const res = await fetchFn(signed.url, { method: 'DELETE', headers: signed.headers });
  if (!res.ok && res.status !== 404) {
    const err = new Error(`Cloudflare R2 DELETE failed (${res.status})`);
    err.statusCode = 502;
    throw err;
  }
  return { ok: true, key };
}

// ---------- Supabase Storage REST Client (No-Card Free Private Bucket) ----------

async function supabasePutObject(key, buffer, contentType = 'application/octet-stream', opts = {}) {
  const cfg = getSupabaseStorageConfig();
  if (!cfg.configured) {
    const err = new Error('Supabase Storage is not configured (set SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_STORAGE_BUCKET).');
    err.statusCode = 503;
    throw err;
  }
  const safeKey = sanitizeObjectKey(key);
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || '');
  const fetchFn = opts.fetchImpl || global.fetch;
  const url = `${cfg.httpBase}/storage/v1/object/${encodeURIComponent(cfg.bucket)}/${safeKey}`;
  const res = await fetchFn(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.serviceKey}`,
      apikey: cfg.serviceKey,
      'Content-Type': contentType,
      'x-upsert': 'true',
    },
    body: buf,
  });
  if (!res.ok) {
    const err = new Error(`Supabase Storage PUT failed (${res.status})`);
    err.statusCode = 502;
    throw err;
  }
  return { ok: true, key, sizeBytes: buf.length, provider: 'supabase' };
}

async function supabaseGetObject(key, opts = {}) {
  const cfg = getSupabaseStorageConfig();
  if (!cfg.configured) {
    const err = new Error('Supabase Storage is not configured.');
    err.statusCode = 503;
    throw err;
  }
  const safeKey = sanitizeObjectKey(key);
  const fetchFn = opts.fetchImpl || global.fetch;
  const url = `${cfg.httpBase}/storage/v1/object/authenticated/${encodeURIComponent(cfg.bucket)}/${safeKey}`;
  const res = await fetchFn(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${cfg.serviceKey}`,
      apikey: cfg.serviceKey,
    },
  });
  if (res.status === 404 || res.status === 400) return null;
  if (!res.ok) {
    const err = new Error(`Supabase Storage GET failed (${res.status})`);
    err.statusCode = 502;
    throw err;
  }
  const arr = await res.arrayBuffer();
  return {
    buffer: Buffer.from(arr),
    contentType: (res.headers && res.headers.get && res.headers.get('content-type')) || 'application/octet-stream',
    provider: 'supabase',
  };
}

async function supabaseDeleteObject(key, opts = {}) {
  const cfg = getSupabaseStorageConfig();
  if (!cfg.configured) {
    const err = new Error('Supabase Storage is not configured.');
    err.statusCode = 503;
    throw err;
  }
  const safeKey = sanitizeObjectKey(key);
  const fetchFn = opts.fetchImpl || global.fetch;
  const url = `${cfg.httpBase}/storage/v1/object/${encodeURIComponent(cfg.bucket)}/${safeKey}`;
  const res = await fetchFn(url, {
    method: 'DELETE',
    headers: {
      Authorization: `Bearer ${cfg.serviceKey}`,
      apikey: cfg.serviceKey,
    },
  });
  if (!res.ok && res.status !== 404) {
    const err = new Error(`Supabase Storage DELETE failed (${res.status})`);
    err.statusCode = 502;
    throw err;
  }
  return { ok: true, key, provider: 'supabase' };
}

// Unified object storage helpers (prefers Supabase Storage, falls back to R2)
async function cloudPutObject(key, buffer, contentType = 'application/octet-stream', opts = {}) {
  const provider = getObjectStorageProvider();
  if (provider === 'supabase') return supabasePutObject(key, buffer, contentType, opts);
  if (provider === 'r2') return r2PutObject(key, buffer, contentType, opts);
  const err = new Error('No cloud object storage provider is configured.');
  err.statusCode = 503;
  throw err;
}

async function cloudGetObject(key, opts = {}) {
  const provider = getObjectStorageProvider();
  if (provider === 'supabase') return supabaseGetObject(key, opts);
  if (provider === 'r2') return r2GetObject(key, opts);
  const err = new Error('No cloud object storage provider is configured.');
  err.statusCode = 503;
  throw err;
}

async function cloudDeleteObject(key, opts = {}) {
  const provider = getObjectStorageProvider();
  if (provider === 'supabase') return supabaseDeleteObject(key, opts);
  if (provider === 'r2') return r2DeleteObject(key, opts);
  const err = new Error('No cloud object storage provider is configured.');
  err.statusCode = 503;
  throw err;
}

function resetSchemaCacheForTests() {
  _cloudSchemaReady = false;
}

module.exports = {
  getTursoConfig,
  getR2Config,
  getSupabaseStorageConfig,
  isTursoConfigured,
  isR2Configured,
  isSupabaseStorageConfigured,
  getObjectStorageProvider,
  isObjectStorageConfigured,
  isCloudReady,
  getCloudStatus,
  normalizeTursoHttpBase,
  encodeTursoArg,
  decodeTursoCell,
  decodeTursoResult,
  tursoPipeline,
  tursoExecute,
  ensureCloudSchema,
  CLOUD_SCHEMA_STATEMENTS,
  sanitizeObjectKey,
  signR2Request,
  r2PutObject,
  r2GetObject,
  r2DeleteObject,
  supabasePutObject,
  supabaseGetObject,
  supabaseDeleteObject,
  cloudPutObject,
  cloudGetObject,
  cloudDeleteObject,
  resetSchemaCacheForTests,
};
