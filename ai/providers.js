'use strict';

/**
 * Safe Administrator Quota, Recovery & Priority API: GET / POST /api/providers
 *
 * GET  /api/providers  -> sanitized health, usage, quota, budget, cooldown, policy & alerts snapshot
 * POST /api/providers  -> update runtime routing policy (primary, priority, free-tier pref,
 *                         budgets, pricing, maxRetries, timeoutMs) OR clear_alerts.
 *
 * STRICT SECURITY: Never accepts, stores, logs, or returns API keys or credentials.
 */

const chatHandler = require('./chat.js');

const ORIGIN = process.env.ALLOWED_ORIGIN || '*';
const SECRET_FIELD_RE = /(api[_-]?key|secret|token|password|credential|authorization)/i;

function hasSecretField(obj) {
  if (!obj || typeof obj !== 'object') return false;
  for (const [k, v] of Object.entries(obj)) {
    if (SECRET_FIELD_RE.test(k)) return true;
    if (v && typeof v === 'object' && hasSecretField(v)) return true;
  }
  return false;
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', ORIGIN);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(204).end();

  const router = chatHandler && chatHandler.router;
  if (!router) {
    return res.status(500).json({ ok: false, error: 'Provider router unavailable' });
  }

  if (req.method === 'GET') {
    if (req.query && (req.query.catalog === '1' || req.query.catalog === 'true')) {
      const snap = router.getHealthSnapshot();
      const configuredIds = (snap.providers || []).filter((p) => p.configured).map((p) => p.id);
      return res.status(200).json({
        ok: true,
        ...chatHandler.catalog.getCatalogSummary({
          category: req.query.category || null,
          capability: req.query.capability || null,
          allowPaidProviders: Boolean(snap.policy && snap.policy.allowPaidProviders),
          configuredIds,
        }),
      });
    }
    const recoveringDue = router.checkRecovery();
    return res.status(200).json({
      ok: true,
      recoveringDue,
      ...router.getHealthSnapshot(),
    });
  }

  if (req.method === 'POST') {
    const body = req.body || {};
    if (hasSecretField(body)) {
      return res.status(400).json({
        ok: false,
        error: 'API keys and credentials must only be configured via server environment variables.',
      });
    }

    const action = String(body.action || 'configure').toLowerCase();
    if (action === 'clear_alerts') {
      router.clearAlerts();
      return res.status(200).json({ ok: true, ...router.getHealthSnapshot() });
    }
    if (action === 'check_recovery') {
      const recoveringDue = router.checkRecovery();
      return res.status(200).json({ ok: true, recoveringDue, ...router.getHealthSnapshot() });
    }
    if (action === 'verify') {
      const providerId = String(body.provider || 'gemini').trim();
      const verifyResult = await router.verifyProvider(providerId);
      return res.status(verifyResult.ok ? 200 : (verifyResult.status || 502)).json({
        ...verifyResult,
        snapshot: router.getHealthSnapshot(),
      });
    }
    if (action === 'catalog') {
      const snap = router.getHealthSnapshot();
      const configuredIds = (snap.providers || []).filter((p) => p.configured).map((p) => p.id);
      return res.status(200).json({
        ok: true,
        ...chatHandler.catalog.getCatalogSummary({
          category: body.category || null,
          capability: body.capability || null,
          allowPaidProviders: Boolean(snap.policy && snap.policy.allowPaidProviders),
          configuredIds,
        }),
      });
    }
    if (action === 'configure') {
      const policy = router.configurePolicy(body.policy || body);
      return res.status(200).json({ ok: true, policy, ...router.getHealthSnapshot() });
    }

    return res.status(400).json({ ok: false, error: 'Unsupported action' });
  }

  return res.status(405).json({ ok: false, error: 'GET or POST only' });
};
