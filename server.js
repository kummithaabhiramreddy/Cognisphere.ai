#!/usr/bin/env node
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT_DIR = __dirname;

// Load .env cleanly without external dependencies
function loadEnvFile(envPath) {
  if (!fs.existsSync(envPath)) return;
  try {
    const raw = fs.readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (key && process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
  } catch (err) {
    console.warn('[env] Could not read .env:', err.message);
  }
}

loadEnvFile(path.join(ROOT_DIR, '.env'));

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';
const MAX_BODY_BYTES = 16 * 1024 * 1024; // 16 MB for multimodal uploads

// Load all CogniSphere serverless handlers
const apiHandlers = {
  '/api/chat': require('./ai/chat.js'),
  '/api/providers': require('./ai/providers.js'),
  '/api/search': require('./ai/search.js'),
  '/api/research': require('./ai/research.js'),
  '/api/media': require('./ai/media.js'),
  '/api/image': require('./ai/image-gen.js'),
  '/api/memory': require('./ai/memory.js'),
  '/api/multimodal': require('./ai/multimodal.js'),
  '/api/agent': require('./ai/agent.js'),
  '/api/storage': require('./ai/storage.js'),
  '/api/files': require('./ai/file-ops.js'),
  '/api/auth': require('./ai/auth.js'),
  '/api/orchestrate': require('./ai/orchestrator.js'),
  '/api/visual-inspect': require('./ai/visual-inspect.js'),
};

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

// Public browser assets allowed inside /ai
const PUBLIC_AI_FILES = new Set([
  'cognisphere-pill.js',
  'cognisphere-pill.css',
  'cogni-core.js',
  'multi-question.js',
  'cognisphere-icon.svg',
]);

function enhanceResponse(res) {
  res.status = function status(code) {
    res.statusCode = code;
    return res;
  };
  res.json = function json(payload) {
    if (!res.headersSent) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
    }
    res.end(JSON.stringify(payload));
    return res;
  };
  res.send = function send(payload) {
    if (payload === undefined || payload === null) {
      res.end();
      return res;
    }
    if (typeof payload === 'object' && !Buffer.isBuffer(payload)) {
      return res.json(payload);
    }
    if (!res.headersSent) {
      res.setHeader('Content-Type', typeof payload === 'string' ? 'text/plain; charset=utf-8' : 'application/octet-stream');
    }
    res.end(payload);
    return res;
  };
  return res;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        const err = new Error('Payload too large');
        err.statusCode = 413;
        req.destroy(err);
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        const err = new Error('Invalid JSON body');
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function getHealthSnapshot() {
  let sqliteAvailable = false;
  try {
    const sqlite = require('node:sqlite');
    sqliteAvailable = Boolean(sqlite && sqlite.DatabaseSync);
  } catch (e) {
    sqliteAvailable = false;
  }

  const chatHandler = apiHandlers['/api/chat'];
  const routerSnapshot = chatHandler && chatHandler.router && typeof chatHandler.router.getHealthSnapshot === 'function'
    ? chatHandler.router.getHealthSnapshot()
    : null;

  return {
    ok: true,
    service: 'CogniSphere AI Platform',
    version: '2.2.0',
    runtime: 'node',
    nodeVersion: process.version,
    uptimeSeconds: Math.round(process.uptime()),
    maxUploadMB: Math.round(MAX_BODY_BYTES / (1024 * 1024)),
    timestamp: new Date().toISOString(),
    endpoints: ['/api/health', ...Object.keys(apiHandlers)],
    capabilities: {
      sqliteMemory: sqliteAvailable,
      chatProviders: {
        gemini: Boolean(process.env.GEMINI_API_KEY),
        openai: Boolean(process.env.OPENAI_API_KEY),
        anthropic: Boolean(process.env.ANTHROPIC_API_KEY),
        ollama: Boolean(process.env.OLLAMA_URL),
        cognisphereStream: /^https?:\/\//i.test(String(process.env.SEARCH_STREAM_URL || '').trim()),
      },
      searchProviders: {
        brave: Boolean(process.env.BRAVE_SEARCH_API_KEY),
        serper: Boolean(process.env.SERPER_API_KEY),
        bing: Boolean(process.env.BING_SEARCH_API_KEY),
        searxng: Boolean(process.env.SEARXNG_URL),
        openWeb: true, // Wikipedia, GitHub, DuckDuckGo IA, HackerNews
      },
      mediaProviders: {
        unsplash: Boolean(process.env.UNSPLASH_ACCESS_KEY),
        pexels: Boolean(process.env.PEXELS_API_KEY),
        wikimediaAndMaps: true,
      },
      imageProviders: {
        cloudflare: Boolean(process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_API_TOKEN),
        nvidia: Boolean(process.env.NVIDIA_API_KEY),
        aihorde: true,
        local: /^https?:\/\//i.test(String(process.env.LOCAL_IMAGE_URL || '').trim()),
        puterClientOptional: true,
        freeOnlyEnforced: true,
      },
      deepResearch: true,
      multimodalParser: true,
      autonomousAgent: true,
    },
    providerRouter: routerSnapshot,
  };
}

function serveStaticFile(req, res, pathname) {
  let reqPath = decodeURIComponent(pathname || '/');
  if (reqPath === '/') reqPath = '/index.html';

  // Block path traversal & hidden dotfiles
  if (reqPath.includes('\0') || reqPath.includes('..')) {
    res.statusCode = 403;
    res.end('Forbidden');
    return;
  }
  const parts = reqPath.split('/').filter(Boolean);
  if (parts.some((p) => p.startsWith('.'))) {
    res.statusCode = 403;
    res.end('Forbidden');
    return;
  }

  // Only allow browser-facing files inside /ai (never expose backend handlers/tests)
  if (parts[0] === 'ai') {
    if (parts.length !== 2 || !PUBLIC_AI_FILES.has(parts[1])) {
      res.statusCode = 403;
      res.end('Forbidden');
      return;
    }
  }

  // Block direct static access to server/api/config files
  const blockedTop = new Set(['api', 'data', 'server.js', 'package.json', 'package-lock.json', 'vercel.json', 'README.md']);
  if (blockedTop.has(parts[0])) {
    res.statusCode = 403;
    res.end('Forbidden');
    return;
  }

  const filePath = path.resolve(ROOT_DIR, '.' + reqPath);
  if (!filePath.startsWith(ROOT_DIR + path.sep)) {
    res.statusCode = 403;
    res.end('Forbidden');
    return;
  }

  fs.stat(filePath, (statErr, stats) => {
    if (statErr || !stats.isFile()) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const etag = `W/"${stats.size.toString(16)}-${Math.floor(stats.mtimeMs).toString(16)}"`;
    const isCodeAsset = ext === '.html' || ext === '.css' || ext === '.js' || ext === '.mjs';
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', isCodeAsset ? 'no-cache' : 'public, max-age=300');
    if (req.headers['if-none-match'] === etag) {
      res.statusCode = 304;
      res.end();
      return;
    }

    res.statusCode = 200;
    res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');

    const compressible = stats.size >= 1024 && (isCodeAsset || ext === '.json' || ext === '.svg' || ext === '.md' || ext === '.txt');
    const acceptEnc = String(req.headers['accept-encoding'] || '');
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
      if (!res.headersSent) res.statusCode = 500;
      res.end('Internal server error');
    });
    if (compressible && /\bgzip\b/i.test(acceptEnc)) {
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      const gz = zlib.createGzip({ level: 6 });
      gz.on('error', () => { if (!res.writableEnded) res.end(); });
      stream.pipe(gz).pipe(res);
    } else {
      stream.pipe(res);
    }
  });
}

const server = http.createServer(async (req, res) => {
  enhanceResponse(res);

  // Security headers (microphone allowed on same origin for Web Speech voice input)
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), geolocation=(), microphone=(self)');

  const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || `${HOST}:${PORT}`}`);
  const pathname = parsedUrl.pathname.replace(/\/+$/, '') || '/';

  // CORS support for API routes (uses explicit ALLOWED_ORIGIN allowlist in production)
  if (pathname.startsWith('/api/')) {
    const authMod = require('./ai/auth.js');
    const corsOk = authMod.applyCors(req, res, 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.statusCode = corsOk ? 204 : 403;
      res.end();
      return;
    }
    if (!corsOk) {
      return authMod.sendSafeError(res, 403, 'cors_denied', 'Origin not allowed.', false);
    }
  }

  // Health endpoint
  if (pathname === '/api/health' && req.method === 'GET') {
    return res.status(200).json(getHealthSnapshot());
  }

  // API endpoints
  const handler = apiHandlers[pathname];
  if (handler) {
    const isStreamRoute = pathname === '/api/chat' || pathname === '/api/research';
    req.setTimeout(isStreamRoute ? 120000 : 45000);
    res.setTimeout(isStreamRoute ? 120000 : 45000);
    req.query = Object.fromEntries(parsedUrl.searchParams.entries());
    try {
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method || '')) {
        req.body = await readJsonBody(req);
      } else {
        req.body = {};
      }
      await handler(req, res);
      if (!res.writableEnded) {
        res.end();
      }
    } catch (err) {
      const code = Number(err.statusCode) || 500;
      console.error(`[api:${pathname}]`, err.message);
      if (!res.headersSent) {
        res.status(code).json({
          ok: false,
          error: code >= 500 ? 'Internal server error' : err.message,
        });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
    return;
  }

  // Unknown API path
  if (pathname.startsWith('/api/')) {
    return res.status(404).json({ ok: false, error: `Unknown API route: ${pathname}` });
  }

  // Static frontend assets
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return res.status(405).end('Method not allowed');
  }
  serveStaticFile(req, res, pathname);
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Try setting PORT=3001 (or another free port).`);
  } else {
    console.error('Server error:', err);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  const health = getHealthSnapshot();
  const chatReady = Object.entries(health.capabilities.chatProviders)
    .filter(([, v]) => v)
    .map(([k]) => k)
    .join(', ') || 'none configured (add API key or OLLAMA_URL in .env)';
  const searchReady = Object.entries(health.capabilities.searchProviders)
    .filter(([, v]) => v)
    .map(([k]) => k)
    .join(', ');
  console.log('\n=================================================');
  console.log('  CogniSphere AI Platform is running!');
  console.log(`  URL:     http://${HOST}:${PORT}`);
  console.log(`  Health:  http://${HOST}:${PORT}/api/health`);
  console.log(`  Chat:    ${chatReady}`);
  console.log(`  Search:  ${searchReady}`);
  console.log(`  Memory:  ${health.capabilities.sqliteMemory ? 'node:sqlite active' : 'in-memory fallback'}`);
  console.log('=================================================\n');
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    console.log(`\nReceived ${sig}, shutting down...`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  });
}
