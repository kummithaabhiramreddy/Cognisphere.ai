'use strict';

/**
 * CogniSphere AI — Smart Multi-AI Provider Router (Upgrade 1)
 *
 * Zero-dependency, production-ready provider routing, health state machine,
 * Retry-After cooldowns, context-window continuity, safe streaming failover,
 * duplicate-request prevention, and sanitized telemetry snapshot.
 *
 * Never logs, exposes, or persists API keys or credentials.
 */

const PROVIDER_HEALTH = Object.freeze({
  AVAILABLE: 'available',
  RECOVERING: 'recovering',
  RATE_LIMITED: 'rate_limited',
  QUOTA_EXHAUSTED: 'quota_exhausted',
  BUDGET_EXCEEDED: 'budget_exceeded',
  TEMPORARILY_UNAVAILABLE: 'temporarily_unavailable',
  AUTH_REQUIRED: 'auth_required',
  ENDPOINT_NOT_FOUND: 'endpoint_not_found',
  INVALID_MODEL: 'invalid_model',
  DISABLED: 'disabled',
});

const DEFAULT_COOLDOWNS_MS = Object.freeze({
  rate_limited: 60 * 1000,            // Fallback if no Retry-After header supplied
  quota_exhausted: 15 * 60 * 1000,    // Conservative recheck window (not a claimed reset time)
  temporarily_unavailable: 35 * 1000,
  auth_required: 10 * 60 * 1000,      // Skip bad keys; recheck periodically in case env rotates
  endpoint_not_found: 30 * 60 * 1000, // Never hammer a permanently missing 404/410 endpoint
  invalid_model: 30 * 60 * 1000,      // Do not repeatedly call an unavailable/invalid model
  timeout: 30 * 1000,
  connection_error: 25 * 1000,
});

function getUtcDayKey(ts) {
  return new Date(ts).toISOString().slice(0, 10);
}

function getUtcMonthKey(ts) {
  return new Date(ts).toISOString().slice(0, 7);
}

/**
 * Extract official rate-limit headers if returned by provider API. Never invents values.
 */
function parseRateLimitHeaders(headers) {
  if (!headers || typeof headers.get !== 'function') return null;
  const pick = (names) => {
    for (const n of names) {
      const v = headers.get(n);
      if (v !== null && v !== undefined && String(v).trim() !== '') return String(v).trim();
    }
    return null;
  };
  const remainingRequests = pick(['x-ratelimit-remaining-requests', 'anthropic-ratelimit-requests-remaining', 'x-ratelimit-remaining']);
  const remainingTokens = pick(['x-ratelimit-remaining-tokens', 'anthropic-ratelimit-tokens-remaining']);
  const limitRequests = pick(['x-ratelimit-limit-requests', 'anthropic-ratelimit-requests-limit', 'x-ratelimit-limit']);
  const resetRequests = pick(['x-ratelimit-reset-requests', 'anthropic-ratelimit-requests-reset', 'x-ratelimit-reset']);
  const resetTokens = pick(['x-ratelimit-reset-tokens', 'anthropic-ratelimit-tokens-reset']);
  if (!remainingRequests && !remainingTokens && !limitRequests && !resetRequests && !resetTokens) return null;
  return {
    remainingRequests: remainingRequests !== null && /^\d+$/.test(remainingRequests) ? Number(remainingRequests) : remainingRequests,
    remainingTokens: remainingTokens !== null && /^\d+$/.test(remainingTokens) ? Number(remainingTokens) : remainingTokens,
    limitRequests: limitRequests !== null && /^\d+$/.test(limitRequests) ? Number(limitRequests) : limitRequests,
    resetRequests,
    resetTokens,
    confirmed: true,
  };
}

/**
 * Parse HTTP Retry-After header value (seconds or HTTP-date).
 * Returns milliseconds >= 0, or null when missing/invalid.
 */
function parseRetryAfterMs(headerVal, nowMs = Date.now()) {
  if (headerVal === undefined || headerVal === null) return null;
  const raw = String(headerVal).trim();
  if (!raw) return null;
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const secs = Number(raw);
    return Number.isFinite(secs) && secs >= 0 ? Math.min(Math.round(secs * 1000), 60 * 60 * 1000) : null;
  }
  const dateMs = Date.parse(raw);
  if (!Number.isNaN(dateMs)) {
    return Math.min(Math.max(0, dateMs - nowMs), 60 * 60 * 1000);
  }
  return null;
}

/**
 * Classify a provider error into structured recovery & health metadata.
 */
function classifyProviderError(err, nowMs = Date.now()) {
  const status = Number(err && (err.status || err.statusCode)) || 0;
  const msg = String((err && err.message) || err || '').toLowerCase();
  const retryAfterMs = parseRetryAfterMs(err && (err.retryAfter ?? err.headers?.['retry-after']), nowMs);

  // Explicit client abort — caller cancelled; never failover
  if (msg.includes('client_disconnected') || msg.includes('user_abort')) {
    return {
      kind: 'client_abort',
      recoverable: false,
      retrySameProvider: false,
      nextState: null,
      cooldownMs: 0,
      retryAfterMs: null,
      reason: 'client_abort',
    };
  }

  // Quota / billing exhaustion
  if (
    status === 402 ||
    /insufficient_quota|quota\s*exceeded|billing|credit\s*balance|exhausted\s*your\s*quota|out\s*of\s*credits/.test(msg)
  ) {
    return {
      kind: 'quota_exhausted',
      recoverable: true, // Recoverable via failover to another provider
      retrySameProvider: false,
      nextState: PROVIDER_HEALTH.QUOTA_EXHAUSTED,
      cooldownMs: retryAfterMs !== null ? retryAfterMs : DEFAULT_COOLDOWNS_MS.quota_exhausted,
      retryAfterMs,
      reason: 'quota_exhausted',
    };
  }

  // Authentication / authorization failure (NEVER retry same provider)
  if (status === 401 || status === 403 || /invalid[_\s-]*api[_\s-]*key|unauthorized|forbidden|authentication/.test(msg)) {
    return {
      kind: 'auth_required',
      recoverable: true, // Fail over to another connected provider
      retrySameProvider: false,
      nextState: PROVIDER_HEALTH.AUTH_REQUIRED,
      cooldownMs: DEFAULT_COOLDOWNS_MS.auth_required,
      retryAfterMs: null,
      reason: status === 403 ? 'forbidden' : 'invalid_api_key',
    };
  }

  // Rate limit (429) — honor Retry-After, failover immediately
  if (status === 429 || /rate[_\s-]*limit|too\s*many\s*requests|resource_exhausted/.test(msg)) {
    return {
      kind: 'rate_limited',
      recoverable: true,
      retrySameProvider: false,
      nextState: PROVIDER_HEALTH.RATE_LIMITED,
      cooldownMs: retryAfterMs !== null ? retryAfterMs : DEFAULT_COOLDOWNS_MS.rate_limited,
      retryAfterMs,
      reason: 'rate_limited',
    };
  }

  // Context too large (413) — skip same-provider retry; fail over to a larger context-window provider
  if (status === 413 || /context[_\s-]*(length|window|too[_\s-]*large)|maximum\s*context|payload\s*too\s*large/.test(msg)) {
    return {
      kind: 'context_too_large',
      recoverable: true,
      retrySameProvider: false,
      nextState: null,
      cooldownMs: 0,
      retryAfterMs: null,
      reason: 'context_too_large',
    };
  }

  // Unsupported capability (e.g. vision or modality rejected) — fail over without poisoning healthy text provider
  if (/unsupported[_\s-]*(capability|modality|image|media|content)|does\s*not\s*support\s*(image|vision|audio|video)/.test(msg)) {
    return {
      kind: 'unsupported_capability',
      recoverable: true,
      retrySameProvider: false,
      nextState: null,
      cooldownMs: 0,
      retryAfterMs: null,
      reason: 'unsupported_capability',
    };
  }

  // Invalid / unavailable model (404 or 400 mentioning model) — never retry same provider; fail over immediately
  if (
    /invalid[_\s-]*model|model[_\s-]*not[_\s-]*found|unknown[_\s-]*model/.test(msg) ||
    ((status === 404 || status === 400) && /model/.test(msg) && /(not\s*found|does\s*not\s*exist|no\s*longer\s*available|unsupported|deprecated|not\s*supported)/.test(msg))
  ) {
    return {
      kind: 'invalid_model',
      recoverable: true,
      retrySameProvider: false,
      nextState: PROVIDER_HEALTH.INVALID_MODEL,
      cooldownMs: DEFAULT_COOLDOWNS_MS.invalid_model,
      retryAfterMs: null,
      reason: 'invalid_model',
    };
  }

  // Permanently missing endpoint (404 / 410) — NEVER retry same provider; fail over immediately
  if (status === 404 || status === 410) {
    return {
      kind: 'endpoint_not_found',
      recoverable: true, // Fail over to another configured provider
      retrySameProvider: false,
      nextState: PROVIDER_HEALTH.ENDPOINT_NOT_FOUND,
      cooldownMs: DEFAULT_COOLDOWNS_MS.endpoint_not_found,
      retryAfterMs: null,
      reason: `endpoint_${status}`,
    };
  }

  // Bad / invalid request (400 / 422) — do NOT retry endlessly or poison healthy provider
  if (status === 400 || status === 422) {
    return {
      kind: 'invalid_request',
      recoverable: false,
      retrySameProvider: false,
      nextState: null,
      cooldownMs: 0,
      retryAfterMs: null,
      reason: `invalid_request_${status}`,
    };
  }

  // Explicit 504 Gateway Timeout
  if (status === 504) {
    return {
      kind: 'timeout',
      recoverable: true,
      retrySameProvider: true,
      nextState: PROVIDER_HEALTH.TEMPORARILY_UNAVAILABLE,
      cooldownMs: DEFAULT_COOLDOWNS_MS.timeout,
      retryAfterMs,
      reason: 'gateway_timeout_504',
    };
  }

  // Timeout
  if (status === 408 || /timeout|aborted|timed\s*out|etimedout/.test(msg)) {
    return {
      kind: 'timeout',
      recoverable: true,
      retrySameProvider: true,
      nextState: PROVIDER_HEALTH.TEMPORARILY_UNAVAILABLE,
      cooldownMs: DEFAULT_COOLDOWNS_MS.timeout,
      retryAfterMs: null,
      reason: 'timeout',
    };
  }

  // Connection / network error
  if (/econnrefused|econnreset|enotfound|fetch\s*failed|network|socket\s*hang/.test(msg)) {
    return {
      kind: 'connection_error',
      recoverable: true,
      retrySameProvider: true,
      nextState: PROVIDER_HEALTH.TEMPORARILY_UNAVAILABLE,
      cooldownMs: DEFAULT_COOLDOWNS_MS.connection_error,
      retryAfterMs: null,
      reason: 'connection_error',
    };
  }

  // Upstream 5xx temporary server error (explicit reasons for 502 / 503)
  if (status >= 500 && status <= 599) {
    const reason = status === 502 ? 'bad_gateway_502' : (status === 503 ? 'service_unavailable_503' : `server_${status}`);
    return {
      kind: 'server_error',
      recoverable: true,
      retrySameProvider: true,
      nextState: PROVIDER_HEALTH.TEMPORARILY_UNAVAILABLE,
      cooldownMs: DEFAULT_COOLDOWNS_MS.temporarily_unavailable,
      retryAfterMs,
      reason,
    };
  }

  // Empty response or unknown transient error — try next provider safely
  return {
    kind: 'unknown_error',
    recoverable: true,
    retrySameProvider: false,
    nextState: PROVIDER_HEALTH.TEMPORARILY_UNAVAILABLE,
    cooldownMs: DEFAULT_COOLDOWNS_MS.temporarily_unavailable,
    retryAfterMs: null,
    reason: msg ? msg.slice(0, 80) : 'provider_error',
  };
}

/**
 * Rough token estimator (~4 chars per token). Conservative for safety.
 */
function estimateTokens(text) {
  const s = String(text || '');
  return s ? Math.ceil(s.length / 4) : 0;
}

/**
 * Fit system instructions + conversation history into a provider's context window.
 * Preserves:
 *   1. System prompt
 *   2. Latest user message (never silently dropped)
 *   3. As many recent turns as fit
 *   4. Compact summary note of trimmed older turns when truncation occurs
 */
function fitMessagesToContextWindow(system, messages, maxContextTokens = 16000, reserveOutputTokens = 1500) {
  const budget = Math.max(800, Number(maxContextTokens || 16000) - Number(reserveOutputTokens || 1500));
  const safeSystem = String(system || '');
  const list = Array.isArray(messages) ? messages.filter((m) => m && typeof m.content === 'string') : [];
  if (!list.length) return { system: safeSystem, messages: [], trimmedCount: 0 };

  const sysTokens = estimateTokens(safeSystem);
  const lastMsg = list[list.length - 1];
  const lastTokens = estimateTokens(lastMsg.content) + 8;

  const maxHistoryBudget = Math.max(200, budget - sysTokens - lastTokens);
  const kept = [];
  let used = 0;

  for (let i = list.length - 2; i >= 0; i--) {
    const m = list[i];
    const t = estimateTokens(m.content) + 8;
    if (used + t > maxHistoryBudget) break;
    kept.unshift(m);
    used += t;
  }

  const trimmedCount = (list.length - 1) - kept.length;
  let finalSystem = safeSystem;

  if (trimmedCount > 0) {
    const older = list.slice(0, trimmedCount);
    const digest = older
      .slice(-6)
      .map((m) => `${m.role === 'assistant' ? 'Assistant' : 'User'}: ${String(m.content).replace(/\s+/g, ' ').slice(0, 120)}`)
      .join(' | ');
    const note = `\n\n[Earlier context summary (${trimmedCount} older message${trimmedCount === 1 ? '' : 's'} condensed for provider context limit): ${digest}]`;
    finalSystem = (safeSystem + note).slice(0, Math.max(1000, budget * 3));
  }

  // Ensure latest message fits even if absurdly large
  let finalLast = lastMsg;
  if (estimateTokens(lastMsg.content) > budget) {
    const maxChars = Math.max(400, (budget - 200) * 4);
    finalLast = { ...lastMsg, content: lastMsg.content.slice(0, maxChars) };
  }

  return {
    system: finalSystem,
    messages: [...kept, finalLast],
    trimmedCount,
  };
}

/**
 * Create a Smart Multi-AI Provider Router instance.
 */
function createProviderRouter(adapterList = [], options = {}) {
  const nowFn = typeof options.now === 'function' ? options.now : () => Date.now();
  const logger = typeof options.log === 'function' ? options.log : (entry) => {
    try { console.log(JSON.stringify({ component: 'provider-router', ...entry })); } catch (e) { }
  };
  let maxRetriesPerRecoverable = Number.isInteger(options.maxRetriesPerRecoverable)
    ? Math.max(0, options.maxRetriesPerRecoverable)
    : 1;
  const maxTotalAttempts = Number.isInteger(options.maxTotalAttempts)
    ? Math.max(1, options.maxTotalAttempts)
    : 8;
  const failureThresholdForCooldown = Number.isInteger(options.failureThresholdForCooldown)
    ? Math.max(1, options.failureThresholdForCooldown)
    : 1;

  // Upgrade 2: Administrator Policy, Budgets, Pricing & Alerts (strictly per-provider, never combined)
  const policy = {
    primaryProvider: options.primaryProvider || null,
    secondaryProvider: options.secondaryProvider || null,
    backupProviders: Array.isArray(options.backupProviders) ? [...options.backupProviders] : [],
    disabledProviders: Array.isArray(options.disabledProviders) ? [...options.disabledProviders] : [],
    allowFailover: options.allowFailover !== false,
    allowPaidProviders: options.allowPaidProviders !== false,
    priorities: options.priorities && typeof options.priorities === 'object' ? { ...options.priorities } : {},
    preferredModels: options.preferredModels && typeof options.preferredModels === 'object' ? { ...options.preferredModels } : {},
    preferFreeTier: Boolean(options.preferFreeTier),
    timeoutMs: Number(options.timeoutMs) > 0 ? Math.min(120000, Number(options.timeoutMs)) : null,
    maxRetriesPerRecoverable,
    budgets: options.budgets && typeof options.budgets === 'object' ? JSON.parse(JSON.stringify(options.budgets)) : {},
    pricing: options.pricing && typeof options.pricing === 'object' ? JSON.parse(JSON.stringify(options.pricing)) : {},
    alertThresholdPct: Math.min(100, Math.max(50, Number(options.alertThresholdPct) || 80)),
  };

  const adapters = new Map();
  const healthMap = new Map();
  const inFlightRequests = new Set();
  const alerts = []; // Ring buffer of max 30 admin alerts
  let lastActiveProviderId = null;

  function pushAlert(level, providerId, code, message) {
    const now = nowFn();
    alerts.unshift({
      id: `alt_${now}_${Math.random().toString(36).slice(2, 6)}`,
      level,
      providerId: providerId || null,
      code,
      message,
      timestamp: new Date(now).toISOString(),
    });
    if (alerts.length > 30) alerts.length = 30;
    logger({ level, event: 'admin_alert', provider: providerId, code, message });
  }

  function rollUsageWindows(st, now) {
    const dayKey = getUtcDayKey(now);
    const monthKey = getUtcMonthKey(now);
    if (st.dayKey !== dayKey) {
      st.dayKey = dayKey;
      st.dailyRequests = 0;
      st.dailyCostUsd = 0;
      st.dailyBudgetWarned = false;
    }
    if (st.monthKey !== monthKey) {
      st.monthKey = monthKey;
      st.monthlyRequests = 0;
      st.monthlyCostUsd = 0;
      st.monthlyBudgetWarned = false;
    }
  }

  function ensureHealth(adapter) {
    let st = healthMap.get(adapter.id);
    if (!st) {
      const now = nowFn();
      st = {
        id: adapter.id,
        label: adapter.label || adapter.id,
        state: adapter.isConfigured() ? PROVIDER_HEALTH.AVAILABLE : PROVIDER_HEALTH.DISABLED,
        consecutiveFailures: 0,
        cooldownUntil: null,
        retryAfterConfirmed: false,
        lastErrorKind: null,
        lastErrorReason: null,
        lastErrorAt: null,
        lastSuccessAt: null,
        verifiedAt: null,
        lastLatencyMs: null,
        totalRequests: 0,
        totalSuccesses: 0,
        totalFailures: 0,
        usageReported: false,
        lastUsage: null, // Official usage metadata only when provider returns it
        // Upgrade 2: Per-provider usage, budget, cost & rate-limit tracking
        dayKey: getUtcDayKey(now),
        monthKey: getUtcMonthKey(now),
        dailyRequests: 0,
        monthlyRequests: 0,
        confirmedPromptTokens: 0,
        confirmedCompletionTokens: 0,
        confirmedTotalTokens: 0,
        estimatedPromptTokens: 0,
        estimatedCompletionTokens: 0,
        dailyCostUsd: null,
        monthlyCostUsd: null,
        dailyBudgetWarned: false,
        monthlyBudgetWarned: false,
        rateLimitInfo: null,
      };
      healthMap.set(adapter.id, st);
    }
    return st;
  }

  function register(adapter) {
    if (!adapter || !adapter.id) throw new Error('Adapter must define an id');
    adapters.set(adapter.id, adapter);
    ensureHealth(adapter);
  }

  adapterList.forEach(register);

  function getBudgetFor(id) {
    const b = policy.budgets && policy.budgets[id];
    if (!b || typeof b !== 'object') return { dailyRequestLimit: null, monthlyRequestLimit: null, dailyCostLimitUsd: null, monthlyCostLimitUsd: null };
    return {
      dailyRequestLimit: Number(b.dailyRequestLimit) > 0 ? Number(b.dailyRequestLimit) : null,
      monthlyRequestLimit: Number(b.monthlyRequestLimit) > 0 ? Number(b.monthlyRequestLimit) : null,
      dailyCostLimitUsd: Number(b.dailyCostLimitUsd) > 0 ? Number(b.dailyCostLimitUsd) : null,
      monthlyCostLimitUsd: Number(b.monthlyCostLimitUsd) > 0 ? Number(b.monthlyCostLimitUsd) : null,
    };
  }

  function getPricingFor(id) {
    const pr = policy.pricing && policy.pricing[id];
    if (!pr || typeof pr !== 'object') return null;
    const inp = Number(pr.inputCostPer1M);
    const out = Number(pr.outputCostPer1M);
    if (!Number.isFinite(inp) && !Number.isFinite(out)) return null;
    return {
      inputCostPer1M: Number.isFinite(inp) && inp >= 0 ? inp : 0,
      outputCostPer1M: Number.isFinite(out) && out >= 0 ? out : 0,
    };
  }

  function evaluateEligibility(adapter) {
    const st = ensureHealth(adapter);
    const now = nowFn();
    rollUsageWindows(st, now);
    const configured = Boolean(adapter.isConfigured());

    if (!configured) {
      st.state = PROVIDER_HEALTH.DISABLED;
      st.cooldownUntil = null;
      return { eligible: false, state: st.state, reason: adapter.requiresApiKey ? 'api_key_missing' : 'not_configured' };
    }

    if (Array.isArray(policy.disabledProviders) && policy.disabledProviders.includes(adapter.id)) {
      st.state = PROVIDER_HEALTH.DISABLED;
      return { eligible: false, state: st.state, reason: 'admin_disabled' };
    }

    if (!policy.allowPaidProviders && adapter.isPaid === true) {
      st.state = PROVIDER_HEALTH.DISABLED;
      return { eligible: false, state: st.state, reason: 'paid_provider_blocked' };
    }

    // Check configured per-provider request/spending budgets (never combines across providers)
    const budget = getBudgetFor(adapter.id);
    if (budget.dailyRequestLimit !== null && st.dailyRequests >= budget.dailyRequestLimit) {
      st.state = PROVIDER_HEALTH.BUDGET_EXCEEDED;
      return { eligible: false, state: st.state, reason: 'daily_request_budget_exceeded' };
    }
    if (budget.monthlyRequestLimit !== null && st.monthlyRequests >= budget.monthlyRequestLimit) {
      st.state = PROVIDER_HEALTH.BUDGET_EXCEEDED;
      return { eligible: false, state: st.state, reason: 'monthly_request_budget_exceeded' };
    }
    if (budget.dailyCostLimitUsd !== null && typeof st.dailyCostUsd === 'number' && st.dailyCostUsd >= budget.dailyCostLimitUsd) {
      st.state = PROVIDER_HEALTH.BUDGET_EXCEEDED;
      return { eligible: false, state: st.state, reason: 'daily_cost_budget_exceeded' };
    }
    if (budget.monthlyCostLimitUsd !== null && typeof st.monthlyCostUsd === 'number' && st.monthlyCostUsd >= budget.monthlyCostLimitUsd) {
      st.state = PROVIDER_HEALTH.BUDGET_EXCEEDED;
      return { eligible: false, state: st.state, reason: 'monthly_cost_budget_exceeded' };
    }

    // If cooldown expired, transition to recovering so router rechecks it
    if (st.cooldownUntil && now >= st.cooldownUntil) {
      st.cooldownUntil = null;
      st.retryAfterConfirmed = false;
      st.state = PROVIDER_HEALTH.RECOVERING;
    }

    if (st.cooldownUntil && now < st.cooldownUntil) {
      return {
        eligible: false,
        state: st.state,
        reason: st.lastErrorKind || st.state,
        cooldownRemainingMs: st.cooldownUntil - now,
      };
    }

    if (st.state === PROVIDER_HEALTH.DISABLED || st.state === PROVIDER_HEALTH.BUDGET_EXCEEDED) {
      st.state = PROVIDER_HEALTH.AVAILABLE;
    }
    return { eligible: true, state: st.state };
  }

  function recordSuccess(adapter, latencyMs, usage, meta = {}) {
    const st = ensureHealth(adapter);
    const now = nowFn();
    rollUsageWindows(st, now);
    const wasRecovering = st.state === PROVIDER_HEALTH.RECOVERING;
    st.state = PROVIDER_HEALTH.AVAILABLE;
    st.consecutiveFailures = 0;
    st.cooldownUntil = null;
    st.retryAfterConfirmed = false;
    st.lastErrorKind = null;
    st.lastErrorReason = null;
    st.lastSuccessAt = new Date(now).toISOString();
    st.verifiedAt = st.lastSuccessAt;
    st.lastLatencyMs = latencyMs;
    st.totalSuccesses += 1;
    st.dailyRequests += 1;
    st.monthlyRequests += 1;
    lastActiveProviderId = adapter.id;

    if (meta && meta.rateLimitInfo) {
      st.rateLimitInfo = meta.rateLimitInfo;
    }

    // Store official usage metadata ONLY when provided by the upstream API
    const hasConfirmed = usage && typeof usage === 'object' && (
      typeof usage.promptTokens === 'number' ||
      typeof usage.completionTokens === 'number' ||
      typeof usage.totalTokens === 'number'
    );

    if (hasConfirmed) {
      const pTok = typeof usage.promptTokens === 'number' ? usage.promptTokens : 0;
      const cTok = typeof usage.completionTokens === 'number' ? usage.completionTokens : 0;
      const tTok = typeof usage.totalTokens === 'number' ? usage.totalTokens : (pTok + cTok);
      st.usageReported = true;
      st.confirmedPromptTokens += pTok;
      st.confirmedCompletionTokens += cTok;
      st.confirmedTotalTokens += tTok;
      st.lastUsage = {
        promptTokens: typeof usage.promptTokens === 'number' ? usage.promptTokens : null,
        completionTokens: typeof usage.completionTokens === 'number' ? usage.completionTokens : null,
        totalTokens: typeof usage.totalTokens === 'number' ? usage.totalTokens : null,
        source: 'confirmed',
        recordedAt: st.lastSuccessAt,
      };
      // Compute cost ONLY when reliable pricing is explicitly configured
      const pricing = getPricingFor(adapter.id);
      if (pricing) {
        const deltaCost = (pTok / 1e6) * pricing.inputCostPer1M + (cTok / 1e6) * pricing.outputCostPer1M;
        st.dailyCostUsd = Number(((st.dailyCostUsd || 0) + deltaCost).toFixed(6));
        st.monthlyCostUsd = Number(((st.monthlyCostUsd || 0) + deltaCost).toFixed(6));
      }
    } else if (meta && (meta.estPromptTokens || meta.estCompletionTokens)) {
      // Clearly track estimates separately from confirmed usage
      st.estimatedPromptTokens += Number(meta.estPromptTokens || 0);
      st.estimatedCompletionTokens += Number(meta.estCompletionTokens || 0);
    }

    if (wasRecovering) {
      pushAlert('info', adapter.id, 'provider_recovered', `${adapter.label} recovered and passed verification.`);
    }

    // Emit budget warnings/reached alerts
    const budget = getBudgetFor(adapter.id);
    if (budget.dailyRequestLimit !== null) {
      const pct = (st.dailyRequests / budget.dailyRequestLimit) * 100;
      if (st.dailyRequests >= budget.dailyRequestLimit) {
        st.state = PROVIDER_HEALTH.BUDGET_EXCEEDED;
        pushAlert('warn', adapter.id, 'daily_budget_reached', `${adapter.label} reached daily request budget (${st.dailyRequests}/${budget.dailyRequestLimit}).`);
      } else if (!st.dailyBudgetWarned && pct >= policy.alertThresholdPct) {
        st.dailyBudgetWarned = true;
        pushAlert('warn', adapter.id, 'daily_budget_warning', `${adapter.label} reached ${Math.round(pct)}% of daily request budget.`);
      }
    }
    if (budget.monthlyRequestLimit !== null && !st.monthlyBudgetWarned && (st.monthlyRequests / budget.monthlyRequestLimit) * 100 >= policy.alertThresholdPct) {
      st.monthlyBudgetWarned = true;
      pushAlert('warn', adapter.id, 'monthly_budget_warning', `${adapter.label} reached ${Math.round((st.monthlyRequests / budget.monthlyRequestLimit) * 100)}% of monthly request budget.`);
    }
  }

  function recordFailure(adapter, classification, rateLimitInfo = null) {
    const st = ensureHealth(adapter);
    const now = nowFn();
    rollUsageWindows(st, now);
    st.totalFailures += 1;
    st.consecutiveFailures += 1;
    st.lastErrorAt = new Date(now).toISOString();
    st.lastErrorKind = classification.kind;
    st.lastErrorReason = classification.reason;
    if (rateLimitInfo) st.rateLimitInfo = rateLimitInfo;

    if (!classification.nextState) return;

    const immediateState = [
      PROVIDER_HEALTH.AUTH_REQUIRED,
      PROVIDER_HEALTH.QUOTA_EXHAUSTED,
      PROVIDER_HEALTH.RATE_LIMITED,
      PROVIDER_HEALTH.ENDPOINT_NOT_FOUND,
      PROVIDER_HEALTH.INVALID_MODEL,
    ].includes(classification.nextState);

    if (immediateState || st.consecutiveFailures >= failureThresholdForCooldown) {
      st.state = classification.nextState;
      st.cooldownUntil = classification.cooldownMs > 0 ? now + classification.cooldownMs : null;
      st.retryAfterConfirmed = classification.retryAfterMs !== null;
      if (classification.nextState === PROVIDER_HEALTH.QUOTA_EXHAUSTED) {
        pushAlert('error', adapter.id, 'quota_exhausted', `${adapter.label} reported quota/billing exhaustion.`);
      } else if (classification.nextState === PROVIDER_HEALTH.AUTH_REQUIRED) {
        pushAlert('error', adapter.id, 'auth_required', `${adapter.label} failed authentication — check server API key.`);
      } else if (classification.nextState === PROVIDER_HEALTH.RATE_LIMITED) {
        pushAlert('warn', adapter.id, 'rate_limited', `${adapter.label} rate limited (429)${st.retryAfterConfirmed ? ' — honoring Retry-After' : ''}.`);
      } else if (classification.nextState === PROVIDER_HEALTH.ENDPOINT_NOT_FOUND) {
        pushAlert('error', adapter.id, 'endpoint_not_found', `${adapter.label} returned HTTP 404/410 — endpoint missing.`);
      } else if (classification.nextState === PROVIDER_HEALTH.INVALID_MODEL) {
        pushAlert('error', adapter.id, 'invalid_model', `${adapter.label} model is unavailable or invalid.`);
      }
    }
  }

  /**
   * Select provider execution order respecting:
   *  1. Admin configured primary -> secondary -> backup
   *  2. Optional free-tier preference (no API key required)
   *  3. Task preferredOrder / numeric priorities
   */
  function selectOrder(queryText, preferredOrder = null) {
    const allIds = Array.from(adapters.keys());
    const base = [];
    const seen = new Set();
    const push = (id) => {
      if (id && adapters.has(id) && !seen.has(id)) {
        seen.add(id);
        base.push(id);
      }
    };

    if (policy.preferFreeTier) {
      allIds.filter((id) => !adapters.get(id).requiresApiKey && adapters.get(id).isConfigured()).forEach(push);
    }
    push(policy.primaryProvider);
    push(policy.secondaryProvider);
    policy.backupProviders.forEach(push);

    const prioritySorted = allIds
      .filter((id) => typeof policy.priorities[id] === 'number')
      .sort((a, b) => policy.priorities[a] - policy.priorities[b]);
    prioritySorted.forEach(push);

    if (Array.isArray(preferredOrder) && preferredOrder.length) {
      preferredOrder.forEach(push);
    }
    allIds.forEach(push);
    return base;
  }

  /**
   * Execute a chat request with automatic failover, Retry-After cooldowns,
   * context-window fitting, duplicate-request guard, and safe streaming resets.
   */
  async function routeChat({
    requestId = '',
    system = '',
    messages = [],
    attachments = [],
    preferredOrder = null,
    requiresVision = false,
    signal = null,
    onEvent = null,
    onChunk = null,
    transformResponse = null,
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  }) {
    const reqId = String(requestId || '').trim() || `req_${nowFn()}_${Math.random().toString(36).slice(2, 7)}`;

    // Duplicate-request prevention for active in-flight requestId
    if (inFlightRequests.has(reqId)) {
      return {
        ok: false,
        duplicate: true,
        status: 409,
        requestId: reqId,
        error: 'duplicate_request',
        text: 'A request with this ID is already in progress.',
        attempts: [],
      };
    }

    inFlightRequests.add(reqId);
    const attempts = [];
    let totalAttempts = 0;
    let lastFailedProviderWithStream = null;
    let lastFailureKind = null;
    const orderedIds = selectOrder(messages[messages.length - 1]?.content || '', preferredOrder);
    const emit = (evt) => {
      if (typeof onEvent === 'function') {
        try { onEvent({ requestId: reqId, timestamp: new Date(nowFn()).toISOString(), ...evt }); } catch (e) { }
      }
    };

    try {
      for (const id of orderedIds) {
        if (totalAttempts >= maxTotalAttempts) break;
        if (signal && signal.aborted) {
          return { ok: false, aborted: true, status: 499, requestId: reqId, error: 'client_abort', attempts };
        }

        const adapter = adapters.get(id);
        if (!adapter) continue;

        const elig = evaluateEligibility(adapter);
        if (!elig.eligible) {
          attempts.push({ provider: id, skipped: true, state: elig.state, reason: elig.reason });
          emit({ type: 'provider_skipped', provider: id, label: adapter.label, state: elig.state, reason: elig.reason });
          continue;
        }

        // Capability check (e.g. image/vision attachment requires a vision-capable provider)
        if (requiresVision && !adapter.supportsVision) {
          attempts.push({ provider: id, skipped: true, state: elig.state, reason: 'unsupported_capability' });
          emit({ type: 'provider_skipped', provider: id, label: adapter.label, state: elig.state, reason: 'unsupported_capability' });
          continue;
        }

        // Fit conversation context to this provider's token budget
        const fitted = fitMessagesToContextWindow(system, messages, adapter.contextWindowTokens || 16000);
        if (fitted.trimmedCount > 0) {
          emit({ type: 'context_trimmed', provider: id, trimmedMessages: fitted.trimmedCount });
        }

        const st = ensureHealth(adapter);
        const maxPerProvider = 1 + maxRetriesPerRecoverable;

        for (let attemptIdx = 0; attemptIdx < maxPerProvider; attemptIdx++) {
          if (totalAttempts >= maxTotalAttempts) break;
          if (signal && signal.aborted) {
            return { ok: false, aborted: true, status: 499, requestId: reqId, error: 'client_abort', attempts };
          }

          totalAttempts += 1;
          st.totalRequests += 1;
          let emittedChars = 0;
          const t0 = nowFn();

          // If a previous provider failed AFTER emitting partial stream chunks, tell client to reset cleanly
          if (lastFailedProviderWithStream) {
            emit({
              type: 'stream_reset',
              fromProvider: lastFailedProviderWithStream,
              toProvider: id,
              reason: lastFailureKind || 'interrupted',
            });
            lastFailedProviderWithStream = null;
          }

          emit({ type: 'provider_attempt', provider: id, label: adapter.label, model: adapter.getModel(), attempt: attemptIdx + 1 });

          try {
            const rawRes = await adapter.ask({
              system: fitted.system,
              messages: fitted.messages,
              attachments,
              signal,
              modelOverride: policy.preferredModels[id] || null,
              timeoutMs: policy.timeoutMs || null,
              onChunk: typeof onChunk === 'function' ? (delta) => {
                if (!delta) return;
                emittedChars += String(delta).length;
                onChunk(delta, id);
              } : null,
            });

            const normalized = typeof rawRes === 'string'
              ? { text: rawRes, usage: null, model: policy.preferredModels[id] || adapter.getModel(), rateLimitInfo: null }
              : {
                  text: String((rawRes && rawRes.text) || ''),
                  usage: (rawRes && rawRes.usage) || null,
                  model: (rawRes && rawRes.model) || policy.preferredModels[id] || adapter.getModel(),
                  rateLimitInfo: (rawRes && rawRes.rateLimitInfo) || null,
                };

            const finalText = typeof transformResponse === 'function'
              ? transformResponse(normalized.text, id)
              : normalized.text;

            if (String(finalText || '').trim()) {
              const latencyMs = Math.max(0, nowFn() - t0);
              const estPromptTokens = estimateTokens(fitted.system) + fitted.messages.reduce((acc, m) => acc + estimateTokens(m.content), 0);
              const estCompletionTokens = estimateTokens(finalText);
              recordSuccess(adapter, latencyMs, normalized.usage, {
                rateLimitInfo: normalized.rateLimitInfo,
                estPromptTokens,
                estCompletionTokens,
              });
              attempts.push({
                provider: id,
                model: normalized.model,
                ok: true,
                latencyMs,
                emittedChars,
                trimmedMessages: fitted.trimmedCount,
                usage: normalized.usage,
              });
              logger({
                level: 'info',
                event: 'provider_success',
                requestId: reqId,
                provider: id,
                model: normalized.model,
                latencyMs,
                attempt: attemptIdx + 1,
                hasUsage: Boolean(normalized.usage),
              });
              return {
                ok: true,
                status: 200,
                requestId: reqId,
                provider: id,
                label: adapter.label,
                model: normalized.model,
                text: finalText,
                usage: normalized.usage,
                latencyMs,
                trimmedMessages: fitted.trimmedCount,
                emittedDuringStream: emittedChars > 0,
                switchedProvider: attempts.some((a) => !a.ok && !a.skipped),
                attempts,
              };
            }

            // Empty output treated as recoverable failure -> failover
            const emptyCls = {
              kind: 'empty_response',
              recoverable: true,
              retrySameProvider: false,
              nextState: PROVIDER_HEALTH.TEMPORARILY_UNAVAILABLE,
              cooldownMs: DEFAULT_COOLDOWNS_MS.temporarily_unavailable,
              retryAfterMs: null,
              reason: 'empty_response',
            };
            if (emittedChars > 0) lastFailedProviderWithStream = id;
            lastFailureKind = 'empty_response';
            recordFailure(adapter, emptyCls);
            attempts.push({ provider: id, ok: false, reason: 'empty_response', emittedChars });
            emit({ type: 'provider_failed', provider: id, reason: 'empty_response', emittedChars });
            break;
          } catch (err) {
            const cls = classifyProviderError(err, nowFn());
            if (cls.kind === 'client_abort' || (signal && signal.aborted)) {
              return { ok: false, aborted: true, status: 499, requestId: reqId, error: 'client_abort', attempts };
            }

            if (emittedChars > 0) {
              lastFailedProviderWithStream = id;
            }
            lastFailureKind = cls.kind;

            recordFailure(adapter, cls, err && err.rateLimitInfo ? err.rateLimitInfo : null);
            attempts.push({
              provider: id,
              ok: false,
              kind: cls.kind,
              reason: cls.reason,
              emittedChars,
              attempt: attemptIdx + 1,
            });
            logger({
              level: 'warn',
              event: 'provider_error',
              requestId: reqId,
              provider: id,
              kind: cls.kind,
              reason: cls.reason,
              emittedChars,
              attempt: attemptIdx + 1,
              nextState: st.state,
            });
            emit({
              type: 'provider_failed',
              provider: id,
              label: adapter.label,
              kind: cls.kind,
              reason: cls.reason,
              emittedChars,
              state: st.state,
            });

            // Non-recoverable request error (e.g. 400 invalid request) — stop immediately
            if (!cls.recoverable) {
              return {
                ok: false,
                status: Number(err && err.status) || 400,
                requestId: reqId,
                error: cls.kind,
                text: 'The request could not be processed because it was invalid for the AI provider.',
                attempts,
              };
            }

            // Retry same provider only if transient & no partial output was already emitted
            if (cls.retrySameProvider && emittedChars === 0 && attemptIdx < maxRetriesPerRecoverable) {
              const backoffMs = Math.min(1800, 250 * Math.pow(2, attemptIdx));
              await sleep(backoffMs);
              continue;
            }
            break;
          }
        }

        if (!policy.allowFailover) break;
      }

      // Distinguish "no providers configured at all" (503) vs "configured providers cooling down/auth failed" vs "attempted & failed" (502)
      const anyAttempted = attempts.some((a) => !a.skipped);
      const anyConfigured = Array.from(adapters.values()).some((a) => a.isConfigured());
      if (!anyAttempted && !anyConfigured) {
        return {
          ok: false,
          status: 503,
          requestId: reqId,
          error: 'no_providers_configured',
          text: 'No live AI provider is currently configured. Add GEMINI_API_KEY, OPENAI_API_KEY, ANTHROPIC_API_KEY, OLLAMA_URL, or SEARCH_STREAM_URL in your server environment.',
          attempts,
        };
      }
      if (!anyAttempted && anyConfigured) {
        const skippedStates = attempts.map((a) => a.state).filter((s) => s && s !== PROVIDER_HEALTH.DISABLED);
        const primarySkip = skippedStates[0] || 'unavailable';
        return {
          ok: false,
          status: primarySkip === PROVIDER_HEALTH.AUTH_REQUIRED ? 401 : 502,
          requestId: reqId,
          error: primarySkip,
          text: primarySkip === PROVIDER_HEALTH.AUTH_REQUIRED
            ? 'Configured AI provider requires a valid API key (authentication failed). Update your server environment variable and click Verify.'
            : 'Configured AI providers are currently cooling down or unavailable. Check the Provider Dashboard and retry shortly.',
          attempts,
        };
      }
      if (lastFailedProviderWithStream) {
        emit({
          type: 'stream_reset',
          fromProvider: lastFailedProviderWithStream,
          toProvider: null,
          reason: 'all_providers_failed',
        });
      }
      return {
        ok: false,
        status: 502,
        requestId: reqId,
        error: 'all_providers_unavailable',
        text: 'All connected AI providers are currently unavailable. Please retry in a moment.',
        attempts,
      };
    } finally {
      inFlightRequests.delete(reqId);
    }
  }

  function configurePolicy(patch = {}) {
    if (!patch || typeof patch !== 'object') return getPolicy();
    if (patch.primaryProvider === null || (typeof patch.primaryProvider === 'string' && (!patch.primaryProvider || adapters.has(patch.primaryProvider)))) {
      policy.primaryProvider = patch.primaryProvider || null;
    }
    if (patch.secondaryProvider === null || (typeof patch.secondaryProvider === 'string' && (!patch.secondaryProvider || adapters.has(patch.secondaryProvider)))) {
      policy.secondaryProvider = patch.secondaryProvider || null;
    }
    if (Array.isArray(patch.backupProviders)) {
      policy.backupProviders = patch.backupProviders.filter((id) => typeof id === 'string' && adapters.has(id));
    }
    if (Array.isArray(patch.disabledProviders)) {
      policy.disabledProviders = [...new Set(patch.disabledProviders.filter((id) => typeof id === 'string' && adapters.has(id)))];
    }
    if (typeof patch.allowFailover === 'boolean') {
      policy.allowFailover = patch.allowFailover;
    }
    if (typeof patch.allowPaidProviders === 'boolean') {
      policy.allowPaidProviders = patch.allowPaidProviders;
    }
    if (patch.priorities && typeof patch.priorities === 'object') {
      Object.entries(patch.priorities).forEach(([id, val]) => {
        if (adapters.has(id) && Number.isFinite(Number(val))) {
          policy.priorities[id] = Number(val);
        }
      });
    }
    if (patch.preferredModels && typeof patch.preferredModels === 'object') {
      Object.entries(patch.preferredModels).forEach(([id, m]) => {
        if (adapters.has(id) && typeof m === 'string') {
          const clean = m.trim().slice(0, 80);
          if (clean) policy.preferredModels[id] = clean;
          else delete policy.preferredModels[id];
        }
      });
    }
    if (typeof patch.preferFreeTier === 'boolean') policy.preferFreeTier = patch.preferFreeTier;
    if (patch.maxRetriesPerRecoverable !== undefined && Number.isInteger(Number(patch.maxRetriesPerRecoverable))) {
      maxRetriesPerRecoverable = Math.min(5, Math.max(0, Number(patch.maxRetriesPerRecoverable)));
      policy.maxRetriesPerRecoverable = maxRetriesPerRecoverable;
    }
    if (patch.timeoutMs !== undefined) {
      const t = Number(patch.timeoutMs);
      policy.timeoutMs = Number.isFinite(t) && t >= 1000 ? Math.min(120000, Math.round(t)) : null;
    }
    if (patch.alertThresholdPct !== undefined && Number.isFinite(Number(patch.alertThresholdPct))) {
      policy.alertThresholdPct = Math.min(100, Math.max(50, Math.round(Number(patch.alertThresholdPct))));
    }
    if (patch.budgets && typeof patch.budgets === 'object') {
      Object.entries(patch.budgets).forEach(([id, b]) => {
        if (!adapters.has(id) || !b || typeof b !== 'object') return;
        policy.budgets[id] = {
          dailyRequestLimit: Number(b.dailyRequestLimit) > 0 ? Math.round(Number(b.dailyRequestLimit)) : null,
          monthlyRequestLimit: Number(b.monthlyRequestLimit) > 0 ? Math.round(Number(b.monthlyRequestLimit)) : null,
          dailyCostLimitUsd: Number(b.dailyCostLimitUsd) > 0 ? Number(b.dailyCostLimitUsd) : null,
          monthlyCostLimitUsd: Number(b.monthlyCostLimitUsd) > 0 ? Number(b.monthlyCostLimitUsd) : null,
        };
      });
    }
    if (patch.pricing && typeof patch.pricing === 'object') {
      Object.entries(patch.pricing).forEach(([id, pr]) => {
        if (!adapters.has(id) || !pr || typeof pr !== 'object') return;
        policy.pricing[id] = {
          inputCostPer1M: Math.max(0, Number(pr.inputCostPer1M) || 0),
          outputCostPer1M: Math.max(0, Number(pr.outputCostPer1M) || 0),
        };
      });
    }
    return getPolicy();
  }

  function getPolicy() {
    return JSON.parse(JSON.stringify(policy));
  }

  function checkRecovery() {
    const due = [];
    for (const adapter of adapters.values()) {
      const elig = evaluateEligibility(adapter);
      if (elig.state === PROVIDER_HEALTH.RECOVERING && elig.eligible) {
        due.push(adapter.id);
      }
    }
    return due;
  }

  function clearAlerts() {
    alerts.length = 0;
  }

  async function verifyProvider(id) {
    const adapter = adapters.get(id);
    if (!adapter) return { ok: false, status: 404, error: 'unknown_provider' };
    if (!adapter.isConfigured()) {
      return { ok: false, status: 400, provider: id, connectionStatus: 'not_configured', error: 'Provider is not configured (missing server environment variable).' };
    }
    const st = ensureHealth(adapter);
    const t0 = nowFn();
    try {
      const model = policy.preferredModels[id] || adapter.getModel();
      let info;
      if (typeof adapter.verify === 'function') {
        info = await adapter.verify({ modelOverride: model, timeoutMs: Math.min(policy.timeoutMs || 10000, 15000) });
      } else {
        const res = await adapter.ask({
          system: 'Reply with OK.',
          messages: [{ role: 'user', content: 'ping' }],
          modelOverride: model,
          timeoutMs: Math.min(policy.timeoutMs || 10000, 15000),
        });
        info = { ok: Boolean((res && res.text) || typeof res === 'string'), model };
      }
      if (!info || !info.ok) {
        throw Object.assign(new Error((info && info.error) || 'verification_failed'), { status: (info && info.status) || 502 });
      }
      const latencyMs = Math.max(0, nowFn() - t0);
      st.state = PROVIDER_HEALTH.AVAILABLE;
      st.consecutiveFailures = 0;
      st.cooldownUntil = null;
      st.retryAfterConfirmed = false;
      st.lastErrorKind = null;
      st.lastErrorReason = null;
      st.verifiedAt = new Date(nowFn()).toISOString();
      st.lastLatencyMs = latencyMs;
      if (info.rateLimitInfo) st.rateLimitInfo = info.rateLimitInfo;
      logger({ level: 'info', event: 'provider_verified', provider: id, model: info.model || model, latencyMs });
      return {
        ok: true,
        status: 200,
        provider: id,
        model: info.model || model,
        latencyMs,
        connectionStatus: 'verified',
        verifiedAt: st.verifiedAt,
        rateLimitInfo: st.rateLimitInfo,
        supportedGenerationMethods: info.supportedGenerationMethods || null,
      };
    } catch (err) {
      const cls = classifyProviderError(err, nowFn());
      recordFailure(adapter, cls, err && err.rateLimitInfo ? err.rateLimitInfo : null);
      logger({ level: 'warn', event: 'provider_verify_failed', provider: id, kind: cls.kind, reason: cls.reason });
      return {
        ok: false,
        status: Number(err && err.status) || 502,
        provider: id,
        connectionStatus: 'verification_failed',
        error: cls.kind,
        reason: cls.reason,
        state: st.state,
      };
    }
  }

  /**
   * Secret-free health, quota, budget & recovery snapshot for dashboards and /api/health.
   */
  function getHealthSnapshot() {
    const now = nowFn();
    const routingOrder = selectOrder('');
    const list = Array.from(adapters.values()).map((adapter, idx) => {
      const st = ensureHealth(adapter);
      const elig = evaluateEligibility(adapter);
      const cooldownRemainingSec = st.cooldownUntil && st.cooldownUntil > now
        ? Math.ceil((st.cooldownUntil - now) / 1000)
        : 0;
      const budget = getBudgetFor(adapter.id);
      const pricingConfigured = Boolean(getPricingFor(adapter.id));
      const configured = Boolean(adapter.isConfigured());
      const adminDisabled = Array.isArray(policy.disabledProviders) && policy.disabledProviders.includes(adapter.id);
      const completedTotal = st.totalSuccesses + st.totalFailures;
      const successRatePct = completedTotal > 0 ? Math.round((st.totalSuccesses / completedTotal) * 100) : null;
      const role = policy.primaryProvider === adapter.id
        ? 'primary'
        : (policy.secondaryProvider === adapter.id ? 'secondary' : 'backup');
      let connectionStatus = 'not_configured';
      if (configured) {
        if (st.verifiedAt && !st.lastErrorKind) connectionStatus = 'verified';
        else if (st.lastErrorKind && (!st.verifiedAt || st.lastErrorAt >= st.verifiedAt)) connectionStatus = 'verification_failed';
        else connectionStatus = 'configured_unverified';
      }
      return {
        id: adapter.id,
        label: adapter.label,
        role,
        model: policy.preferredModels[adapter.id] || adapter.getModel(),
        configured,
        adminDisabled,
        verifiedConnection: Boolean(configured && st.verifiedAt),
        connectionStatus,
        verifiedAt: st.verifiedAt,
        requiresApiKey: Boolean(adapter.requiresApiKey),
        freeTier: adapter.isPaid !== undefined ? !adapter.isPaid : !adapter.requiresApiKey,
        isPaid: Boolean(adapter.isPaid),
        tier: adapter.tier || null,
        envKeyName: adapter.envKey || null,
        priority: typeof policy.priorities[adapter.id] === 'number' ? policy.priorities[adapter.id] : (idx + 1) * 10,
        state: elig.state,
        eligible: elig.eligible,
        supportsStreaming: Boolean(adapter.supportsStreaming),
        supportsVision: Boolean(adapter.supportsVision),
        contextWindowTokens: adapter.contextWindowTokens || null,
        cooldownUntil: st.cooldownUntil ? new Date(st.cooldownUntil).toISOString() : null,
        nextEligibleRetryAt: st.cooldownUntil ? new Date(st.cooldownUntil).toISOString() : null,
        cooldownRemainingSec,
        retryAfterConfirmed: Boolean(st.retryAfterConfirmed),
        lastErrorKind: st.lastErrorKind,
        lastErrorReason: st.lastErrorReason,
        lastErrorAt: st.lastErrorAt,
        lastSuccessAt: st.lastSuccessAt,
        lastLatencyMs: st.lastLatencyMs,
        totalRequests: st.totalRequests,
        totalSuccesses: st.totalSuccesses,
        totalFailures: st.totalFailures,
        successRatePct,
        usage: {
          dayKey: st.dayKey,
          monthKey: st.monthKey,
          dailyRequests: st.dailyRequests,
          monthlyRequests: st.monthlyRequests,
          confirmedTotalTokens: st.usageReported ? st.confirmedTotalTokens : null,
          confirmedPromptTokens: st.usageReported ? st.confirmedPromptTokens : null,
          confirmedCompletionTokens: st.usageReported ? st.confirmedCompletionTokens : null,
          estimatedPromptTokens: st.estimatedPromptTokens,
          estimatedCompletionTokens: st.estimatedCompletionTokens,
          source: st.usageReported ? 'confirmed' : (st.estimatedPromptTokens > 0 ? 'estimated' : 'none'),
          pricingConfigured,
          dailyCostUsd: pricingConfigured ? (st.dailyCostUsd ?? 0) : null,
          monthlyCostUsd: pricingConfigured ? (st.monthlyCostUsd ?? 0) : null,
          rateLimitInfo: st.rateLimitInfo,
        },
        budget,
        usageReported: Boolean(st.usageReported),
        lastUsage: st.lastUsage,
      };
    });

    return {
      activeProviderId: lastActiveProviderId,
      routingOrder,
      connectedCount: list.filter((p) => p.configured).length,
      availableCount: list.filter((p) => p.eligible).length,
      policy: getPolicy(),
      alerts: alerts.slice(0, 15),
      providers: list,
      checkedAt: new Date(now).toISOString(),
    };
  }

  function resetHealth() {
    healthMap.clear();
    alerts.length = 0;
    lastActiveProviderId = null;
    adapters.forEach((a) => ensureHealth(a));
  }

  return {
    register,
    routeChat,
    verifyProvider,
    getHealthSnapshot,
    evaluateEligibility,
    configurePolicy,
    getPolicy,
    checkRecovery,
    clearAlerts,
    resetHealth,
    healthMap,
    adapters,
    inFlightRequests,
    alerts,
  };
}

module.exports = {
  PROVIDER_HEALTH,
  DEFAULT_COOLDOWNS_MS,
  parseRetryAfterMs,
  parseRateLimitHeaders,
  classifyProviderError,
  estimateTokens,
  fitMessagesToContextWindow,
  createProviderRouter,
};
