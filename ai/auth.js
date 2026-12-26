'use strict';

/**
 * CogniSphere AI — Signed Session Authentication, CORS & Safe Error Helpers
 * Endpoint: /api/auth
 *
 * Zero-dependency server-side auth built on Node `crypto` (`scryptSync`, `timingSafeEqual`,
 * HMAC-SHA256 signed HttpOnly cookies) + `node:sqlite` users table.
 *
 * Security model:
 * - Production (`VERCEL=1`, `NODE_ENV=production`, or `COGNI_AUTH_REQUIRED=1`):
 *   FAIL-CLOSED. Never trusts `x-cogni-user-id` from browser; never invents a default user.
 *   Requires a valid signed session cookie (`cogni_session`) or `Authorization: Bearer <token>`.
 * - Local dev (none of the above set):
 *   Still rejects invalid/tampered tokens with 401; supports local header only for dev tests.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const SESSION_COOKIE_NAME = 'cogni_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const DATA_DIR = process.env.COGNI_DATA_DIR || path.resolve(__dirname, '..', 'data');
const AUTH_DB_PATH = process.env.COGNI_AUTH_DB_PATH || path.join(DATA_DIR, 'cognisphere-workspace.sqlite');

// Ephemeral fallback secret for local dev only if AUTH_SECRET isn't set (never hardcoded!)
let _ephemeralDevSecret = null;
function getSigningSecret() {
  const envSecret = String(process.env.AUTH_SECRET || process.env.COGNI_SESSION_SECRET || '').trim();
  if (envSecret.length >= 16) return envSecret;
  if (isAuthRequired()) {
    // Fail loudly in production when AUTH_SECRET is missing instead of using weak/hardcoded secret
    return '';
  }
  if (!_ephemeralDevSecret) {
    _ephemeralDevSecret = crypto.randomBytes(32).toString('hex');
  }
  return _ephemeralDevSecret;
}

function isProductionEnv() {
  return process.env.VERCEL === '1' || process.env.NODE_ENV === 'production';
}

function isAuthRequired() {
  return process.env.COGNI_AUTH_REQUIRED === '1' || isProductionEnv();
}

function parseAllowedOrigins() {
  const raw = String(process.env.ALLOWED_ORIGIN || '').trim();
  if (!raw) return isProductionEnv() ? [] : ['*'];
  return raw.split(',').map((s) => s.trim()).filter(Boolean);
}

function applyCors(req, res, methods = 'GET, POST, PUT, PATCH, DELETE, OPTIONS') {
  const allowed = parseAllowedOrigins();
  const reqOrigin = String((req && req.headers && req.headers.origin) || '').trim();
  res.setHeader('Access-Control-Allow-Methods', methods);
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Authorization, x-cogni-user-id');
  res.setHeader('Vary', 'Origin');
  if (allowed.includes('*')) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    return true;
  }
  if (reqOrigin && allowed.includes(reqOrigin)) {
    res.setHeader('Access-Control-Allow-Origin', reqOrigin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    return true;
  }
  // Same-origin or server-to-server request (no Origin header)
  if (!reqOrigin) return true;
  return false;
}

function sendSafeError(res, status, code, message, retryable = false) {
  return res.status(status).json({
    ok: false,
    error: String(message || 'Request failed'),
    errorCode: String(code || 'request_error'),
    retryable: Boolean(retryable),
  });
}

function sanitizeUserId(raw) {
  return String(raw || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_').slice(0, 48);
}

function parseCookies(req) {
  const out = {};
  const raw = String((req && req.headers && req.headers.cookie) || '');
  if (!raw) return out;
  for (const pair of raw.split(';')) {
    const eq = pair.indexOf('=');
    if (eq < 0) continue;
    const k = pair.slice(0, eq).trim();
    const v = pair.slice(eq + 1).trim();
    try { out[k] = decodeURIComponent(v); } catch (e) { out[k] = v; }
  }
  return out;
}

function b64urlEncode(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function b64urlDecode(str) {
  const pad = '='.repeat((4 - (String(str).length % 4)) % 4);
  return Buffer.from(String(str).replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64');
}

function signSessionToken(payload) {
  const secret = getSigningSecret();
  if (!secret) throw new Error('AUTH_SECRET is not configured (min 16 characters required).');
  const now = Date.now();
  const body = {
    sub: String(payload.id || payload.sub || ''),
    email: String(payload.email || ''),
    name: String(payload.displayName || payload.name || ''),
    iat: now,
    exp: now + SESSION_TTL_MS,
  };
  const bodyB64 = b64urlEncode(JSON.stringify(body));
  const sig = crypto.createHmac('sha256', secret).update(bodyB64).digest();
  return `${bodyB64}.${b64urlEncode(sig)}`;
}

function verifySessionToken(token) {
  const secret = getSigningSecret();
  if (!secret || !token || typeof token !== 'string') return { ok: false, reason: 'missing_or_unconfigured' };
  const parts = token.split('.');
  if (parts.length !== 2) return { ok: false, reason: 'malformed_token' };
  const [bodyB64, sigB64] = parts;
  const expected = crypto.createHmac('sha256', secret).update(bodyB64).digest();
  let actual;
  try { actual = b64urlDecode(sigB64); } catch (e) { return { ok: false, reason: 'invalid_encoding' }; }
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
    return { ok: false, reason: 'invalid_signature' };
  }
  let payload;
  try { payload = JSON.parse(b64urlDecode(bodyB64).toString('utf8')); } catch (e) { return { ok: false, reason: 'invalid_payload' }; }
  if (!payload || !payload.sub || typeof payload.exp !== 'number') return { ok: false, reason: 'invalid_claims' };
  if (Date.now() > payload.exp) return { ok: false, reason: 'expired_token' };
  return { ok: true, user: { id: sanitizeUserId(payload.sub), email: payload.email || '', displayName: payload.name || '' } };
}

function extractPresentedToken(req) {
  const authHdr = String((req && req.headers && req.headers.authorization) || '').trim();
  if (/^Bearer\s+/i.test(authHdr)) return authHdr.replace(/^Bearer\s+/i, '').trim();
  const cookies = parseCookies(req);
  if (cookies[SESSION_COOKIE_NAME]) return cookies[SESSION_COOKIE_NAME];
  return '';
}

/**
 * Resolves the verified user identity for private API endpoints.
 * - If a token is presented, it MUST be valid (invalid/expired -> 401 always).
 * - If `isAuthRequired()` (production or COGNI_AUTH_REQUIRED=1), missing token -> 401 (NEVER falls back to header/default!).
 * - In local dev mode only, allows x-cogni-user-id header while still blocking header/body mismatch (403).
 */
function resolveVerifiedUser(req, scopeLabel = 'resource') {
  const presented = extractPresentedToken(req);
  if (presented) {
    const check = verifySessionToken(presented);
    if (!check.ok) {
      return { ok: false, status: 401, code: check.reason, error: 'Invalid or expired session. Please sign in again.' };
    }
    const bodyUid = sanitizeUserId((req.body && req.body.userId) || (req.query && req.query.userId));
    if (bodyUid && bodyUid !== check.user.id) {
      return { ok: false, status: 403, code: 'user_mismatch', error: `Cross-user ${scopeLabel} access denied.` };
    }
    return { ok: true, userId: check.user.id, user: check.user, authenticated: true };
  }

  if (isAuthRequired()) {
    return { ok: false, status: 401, code: 'auth_required', error: 'Authentication required. Please sign in.' };
  }

  // Local development fallback ONLY (never active when NODE_ENV=production, VERCEL=1, or COGNI_AUTH_REQUIRED=1)
  const hUid = sanitizeUserId(req.headers && req.headers['x-cogni-user-id']);
  const bUid = sanitizeUserId((req.body && req.body.userId) || (req.query && req.query.userId));
  if (hUid && bUid && hUid !== bUid) {
    return { ok: false, status: 403, code: 'user_mismatch', error: `Cross-user ${scopeLabel} access denied (userId mismatch).` };
  }
  return { ok: true, userId: hUid || bUid || 'default', user: null, authenticated: false };
}

function setSessionCookie(res, token) {
  const flags = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (isProductionEnv()) flags.push('Secure');
  res.setHeader('Set-Cookie', flags.join('; '));
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  const parts = String(storedHash || '').split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  const derived = crypto.scryptSync(String(password), salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
}

let _authDb = null;
function getAuthDb() {
  if (_authDb) return _authDb;
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  const sqlite = require('node:sqlite');
  const db = new sqlite.DatabaseSync(AUTH_DB_PATH);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      display_name TEXT NOT NULL DEFAULT '',
      password_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);
  _authDb = db;
  return _authDb;
}

function resetAuthDbForTests() {
  if (_authDb) {
    try { _authDb.close(); } catch (e) {}
    _authDb = null;
  }
}

const authHits = new Map();
function checkAuthRate(ip, limit = 30, windowMs = 600000) {
  const now = Date.now();
  const key = String(ip || 'anon').slice(0, 64);
  const recent = (authHits.get(key) || []).filter((t) => now - t < windowMs);
  if (recent.length >= limit) return false;
  recent.push(now);
  authHits.set(key, recent);
  return true;
}

async function handler(req, res) {
  const corsOk = applyCors(req, res, 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(corsOk ? 204 : 403).end();
  if (!corsOk) return sendSafeError(res, 403, 'cors_denied', 'Origin not allowed.', false);

  const clientIp = String((req.headers && req.headers['x-real-ip']) || (req.headers && req.headers['x-forwarded-for']) || 'anon').split(',')[0].trim();
  if (!checkAuthRate(clientIp)) {
    return sendSafeError(res, 429, 'rate_limited', 'Too many authentication attempts. Please try again later.', true);
  }

  let query = req.query || {};
  if (!Object.keys(query).length && req.url) {
    try { query = Object.fromEntries(new URL(req.url, 'http://localhost').searchParams.entries()); } catch (e) {}
  }
  const action = String((req.body && req.body.action) || query.action || (req.method === 'GET' ? 'me' : '')).toLowerCase();

  try {
    if (action === 'me' && req.method === 'GET') {
      const token = extractPresentedToken(req);
      if (!token) return sendSafeError(res, 401, 'auth_required', 'Not signed in.', false);
      const check = verifySessionToken(token);
      if (!check.ok) return sendSafeError(res, 401, check.reason, 'Session invalid or expired.', false);
      return res.status(200).json({ ok: true, user: check.user });
    }

    if (action === 'logout' && req.method === 'POST') {
      clearSessionCookie(res);
      return res.status(200).json({ ok: true });
    }

    if (!getSigningSecret()) {
      return sendSafeError(res, 503, 'auth_not_configured', 'Server authentication secret (AUTH_SECRET) is not configured.', false);
    }

    if (process.env.VERCEL === '1' && !process.env.COGNI_AUTH_DB_PATH) {
      return sendSafeError(res, 503, 'db_not_configured', 'Persistent user database is not configured for serverless production.', false);
    }

    const db = getAuthDb();

    if (action === 'register' && req.method === 'POST') {
      const email = String((req.body && req.body.email) || '').trim().toLowerCase();
      const password = String((req.body && req.body.password) || '');
      const displayName = String((req.body && req.body.displayName) || '').trim().slice(0, 80);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return sendSafeError(res, 400, 'invalid_email', 'Please provide a valid email address.', false);
      }
      if (password.length < 8 || password.length > 128) {
        return sendSafeError(res, 400, 'weak_password', 'Password must be between 8 and 128 characters.', false);
      }
      const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
      if (existing) {
        return sendSafeError(res, 409, 'email_exists', 'An account with this email already exists.', false);
      }
      const now = Date.now();
      const id = `usr_${now}_${crypto.randomBytes(5).toString('hex')}`;
      db.prepare('INSERT INTO users (id, email, display_name, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, email, displayName || email.split('@')[0], hashPassword(password), now, now);
      const user = { id, email, displayName: displayName || email.split('@')[0] };
      const token = signSessionToken(user);
      setSessionCookie(res, token);
      return res.status(201).json({ ok: true, user, token });
    }

    if (action === 'login' && req.method === 'POST') {
      const email = String((req.body && req.body.email) || '').trim().toLowerCase();
      const password = String((req.body && req.body.password) || '');
      const row = db.prepare('SELECT id, email, display_name, password_hash FROM users WHERE email = ?').get(email);
      if (!row || !verifyPassword(password, row.password_hash)) {
        return sendSafeError(res, 401, 'invalid_credentials', 'Invalid email or password.', false);
      }
      const user = { id: row.id, email: row.email, displayName: row.display_name || '' };
      const token = signSessionToken(user);
      setSessionCookie(res, token);
      return res.status(200).json({ ok: true, user, token });
    }

    return sendSafeError(res, 400, 'unknown_action', `Unknown auth action: ${action || '(missing)'}`, false);
  } catch (err) {
    return sendSafeError(res, 500, 'auth_internal_error', 'Authentication service encountered an error.', true);
  }
}

module.exports = handler;
module.exports.applyCors = applyCors;
module.exports.sendSafeError = sendSafeError;
module.exports.resolveVerifiedUser = resolveVerifiedUser;
module.exports.signSessionToken = signSessionToken;
module.exports.verifySessionToken = verifySessionToken;
module.exports.isAuthRequired = isAuthRequired;
module.exports.isProductionEnv = isProductionEnv;
module.exports.resetAuthDbForTests = resetAuthDbForTests;
