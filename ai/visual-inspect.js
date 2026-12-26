'use strict';
/**
 * Serverless / Express-style API handler: /api/visual-inspect
 *   GET  /api/visual-inspect?action=status -> honest capability diagnostics
 *   POST /api/visual-inspect                 -> real visual website inspection (JSON or SSE stream)
 */

const Inspector = require('./visual-web-inspector.js');

const ORIGIN = process.env.ALLOWED_ORIGIN || '*';
const rateHits = new Map();
const MAX_PER_10MIN = 16;

function writeSse(res, event, data) {
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', ORIGIN);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept');
  if (req.method === 'OPTIONS') return res.status(204).end();

  if (req.method === 'GET') {
    const cap = Inspector.getCapabilityStatus();
    return res.status(200).json({ ok: true, ...cap });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'GET or POST only' });
  }

  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'anon').split(',')[0].trim();
  const now = Date.now();
  const recent = (rateHits.get(ip) || []).filter((t) => now - t < 600000);
  if (recent.length >= MAX_PER_10MIN) {
    return res.status(429).json({ ok: false, error: 'rate_limited', message: 'Visual inspection rate limit reached. Try again in a few minutes.' });
  }
  rateHits.set(ip, [...recent, now]);

  const body = req.body || {};
  const rawUrls = Array.isArray(body.urls) && body.urls.length
    ? body.urls.slice(0, 2)
    : (body.url ? [body.url] : []);

  if (!rawUrls.length) {
    return res.status(400).json({ ok: false, error: 'Missing url or urls array' });
  }

  const query = String(body.query || 'Visually inspect and explain this website').slice(0, 400);
  const maxPages = Math.min(6, Math.max(1, Number(body.maxPages || 3)));
  const maxDepth = Math.min(2, Math.max(0, Number(body.maxDepth !== undefined ? body.maxDepth : 1)));
  const captureMobile = Boolean(body.captureMobile);
  const skipVision = Boolean(body.skipVision);
  const wantStream = Boolean(body.stream) || String(req.headers.accept || '').includes('text/event-stream');

  if (wantStream) {
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') res.flushHeaders();

    let closed = false;
    req.on('close', () => { closed = true; });

    try {
      const result = await Inspector.inspectWebsiteVisual(rawUrls, query, {
        maxPages,
        maxDepth,
        captureMobile,
        skipVision,
        // NEVER accept allowLocalTest from HTTP requests!
        allowLocalTest: false,
        onProgress: (evt) => {
          if (closed) return;
          const evName = evt.stage === 'page_ready' ? 'page_ready' : (evt.stage === 'screenshot_captured' ? 'screenshot' : 'progress');
          writeSse(res, evName, evt);
        },
      });
      if (!closed) {
        writeSse(res, 'result', result);
        writeSse(res, 'done', { ok: result.ok });
        res.end();
      }
    } catch (err) {
      if (!closed) {
        writeSse(res, 'error', { ok: false, error: err.message || 'Visual inspection failed' });
        res.end();
      }
    }
    return;
  }

  try {
    const result = await Inspector.inspectWebsiteVisual(rawUrls, query, {
      maxPages,
      maxDepth,
      captureMobile,
      skipVision,
      allowLocalTest: false,
    });
    return res.status(result.ok ? 200 : 400).json(result);
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || 'Visual inspection failed' });
  }
};
