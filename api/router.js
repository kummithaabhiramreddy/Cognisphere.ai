'use strict';

// Unified Vercel Serverless Function Router (keeps total functions at 2: health + router,
// well under Vercel Hobby plan's 12-function limit, while preserving every /api/* route).
const ROUTES = {
  agent: require('../ai/agent.js'),
  auth: require('../ai/auth.js'),
  chat: require('../ai/chat.js'),
  files: require('../ai/file-ops.js'),
  image: require('../ai/image-gen.js'),
  media: require('../ai/media.js'),
  memory: require('../ai/memory.js'),
  multimodal: require('../ai/multimodal.js'),
  orchestrate: require('../ai/orchestrator.js'),
  providers: require('../ai/providers.js'),
  research: require('../ai/research.js'),
  search: require('../ai/search.js'),
  storage: require('../ai/storage.js'),
  'visual-inspect': require('../ai/visual-inspect.js'),
};

function resolveRouteName(req) {
  if (req && req.query && req.query.__route) {
    return String(Array.isArray(req.query.__route) ? req.query.__route[0] : req.query.__route)
      .replace(/^\/+|\/+$/g, '')
      .toLowerCase();
  }
  const rawUrl = String((req && req.url) || '');
  try {
    const u = new URL(rawUrl, 'http://localhost');
    const qRoute = u.searchParams.get('__route');
    if (qRoute) return String(qRoute).replace(/^\/+|\/+$/g, '').toLowerCase();
    const m = u.pathname.match(/^\/api\/([^/?#]+)/i);
    if (m && m[1] !== 'router') return m[1].toLowerCase();
  } catch {
    const m = rawUrl.match(/^\/api\/([^/?#]+)/i);
    if (m && m[1] !== 'router') return m[1].toLowerCase();
  }
  return '';
}

module.exports = async (req, res) => {
  const route = resolveRouteName(req);

  // Strip internal __route query param before forwarding to handler
  if (req && req.query && Object.prototype.hasOwnProperty.call(req.query, '__route')) {
    delete req.query.__route;
  }
  if (req && typeof req.url === 'string' && req.url.includes('__route=')) {
    try {
      const u = new URL(req.url, 'http://localhost');
      u.searchParams.delete('__route');
      const qs = u.searchParams.toString();
      req.url = `/api/${route}${qs ? `?${qs}` : ''}`;
    } catch { /* keep req.url as-is */ }
  }

  const handler = ROUTES[route];
  if (!handler) {
    res.setHeader('Access-Control-Allow-Origin', process.env.ALLOWED_ORIGIN || '*');
    if (req.method === 'OPTIONS') return res.status(204).end();
    return res.status(404).json({ ok: false, error: `Unknown API route: /api/${route || ''}` });
  }

  return handler(req, res);
};

module.exports.ROUTES = ROUTES;
