#!/usr/bin/env node
'use strict';

/**
 * CogniSphere AI — Mock-Provider Test Suite for Smart Multi-AI Provider Router (Upgrade 1)
 * Zero real API credits consumed. Tests all 10 required scenarios deterministically.
 */

const assert = require('assert');
const {
  PROVIDER_HEALTH,
  createProviderRouter,
  parseRetryAfterMs,
  fitMessagesToContextWindow,
} = require('./provider-router.js');

const noopSleep = async () => {};
const quietLog = () => {};

function makeMockAdapter(id, opts = {}) {
  let calls = 0;
  return {
    id,
    label: opts.label || `Mock ${id}`,
    requiresApiKey: opts.requiresApiKey !== false,
    envKey: opts.envKey || `${id.toUpperCase()}_API_KEY`,
    contextWindowTokens: opts.contextWindowTokens || 16000,
    supportsStreaming: Boolean(opts.supportsStreaming),
    supportsVision: Boolean(opts.supportsVision),
    getModel: () => opts.model || `${id}-model-v1`,
    isConfigured: () => opts.configured !== false,
    getCalls: () => calls,
    async ask(params) {
      calls++;
      return opts.ask(params, calls);
    },
  };
}

async function runTests() {
  const results = [];
  async function test(name, fn) {
    try {
      await fn();
      results.push({ name, pass: true });
      console.log(`PASS  ${name}`);
    } catch (err) {
      results.push({ name, pass: false, err: err.message });
      console.log(`FAIL  ${name} -> ${err.message}`);
    }
  }

  // 1. Primary provider success + official usage metadata preserved
  await test('1. Primary provider success + official usage metadata', async () => {
    const p1 = makeMockAdapter('p1', {
      ask: async () => ({ text: 'Primary answer', usage: { promptTokens: 12, completionTokens: 8, totalTokens: 20 } }),
    });
    const p2 = makeMockAdapter('p2', { ask: async () => ({ text: 'Secondary answer' }) });
    const router = createProviderRouter([p1, p2], { log: quietLog });
    const res = await router.routeChat({ system: 'sys', messages: [{ role: 'user', content: 'hi' }], sleep: noopSleep });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.provider, 'p1');
    assert.strictEqual(res.switchedProvider, false);
    assert.strictEqual(res.usage.totalTokens, 20);
    assert.strictEqual(p2.getCalls(), 0);
    const snap = router.getHealthSnapshot();
    assert.strictEqual(snap.providers[0].usageReported, true);
    assert.strictEqual(snap.providers[1].usageReported, false);
    assert.strictEqual(snap.providers[1].lastUsage, null);
  });

  // 2. Primary provider timeout -> retries then fails over to secondary
  await test('2. Primary provider timeout -> failover to secondary', async () => {
    const p1 = makeMockAdapter('p1', {
      ask: async () => { const e = new Error('timeout_22000ms'); e.status = 408; throw e; },
    });
    const p2 = makeMockAdapter('p2', { ask: async () => ({ text: 'Backup responded' }) });
    const router = createProviderRouter([p1, p2], { log: quietLog, maxRetriesPerRecoverable: 1 });
    const res = await router.routeChat({ system: 'sys', messages: [{ role: 'user', content: 'q' }], sleep: noopSleep });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.provider, 'p2');
    assert.strictEqual(res.switchedProvider, true);
    assert.strictEqual(p1.getCalls(), 2); // 1 initial + 1 bounded retry
    assert.strictEqual(router.getHealthSnapshot().providers[0].state, PROVIDER_HEALTH.TEMPORARILY_UNAVAILABLE);
  });

  // 3. Rate limit (429) with Retry-After header -> immediate failover + cooldown honored
  await test('3. Rate-limit (429 + Retry-After) -> immediate failover & cooldown', async () => {
    let clock = 100000;
    const p1 = makeMockAdapter('p1', {
      ask: async () => { const e = new Error('Too many requests'); e.status = 429; e.retryAfter = '45'; throw e; },
    });
    const p2 = makeMockAdapter('p2', { ask: async () => ({ text: 'Secondary handled 429' }) });
    const router = createProviderRouter([p1, p2], { log: quietLog, now: () => clock });
    const res = await router.routeChat({ system: 'sys', messages: [{ role: 'user', content: 'q' }], sleep: noopSleep });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.provider, 'p2');
    assert.strictEqual(p1.getCalls(), 1); // No retry loop on 429
    const snap1 = router.getHealthSnapshot().providers[0];
    assert.strictEqual(snap1.state, PROVIDER_HEALTH.RATE_LIMITED);
    assert.strictEqual(snap1.retryAfterConfirmed, true);
    assert.strictEqual(snap1.cooldownRemainingSec, 45);
    // Advance clock past cooldown -> transitions to recovering!
    clock += 46000;
    const snapAfter = router.getHealthSnapshot().providers[0];
    assert.strictEqual(snapAfter.state, PROVIDER_HEALTH.RECOVERING);
    assert.strictEqual(snapAfter.eligible, true);
    assert.strictEqual(parseRetryAfterMs('12'), 12000);
  });

  // 4. Quota exhaustion (402 / insufficient_quota) -> immediate failover
  await test('4. Quota exhaustion -> marks quota_exhausted & fails over', async () => {
    const p1 = makeMockAdapter('p1', {
      ask: async () => { const e = new Error('insufficient_quota: credit balance depleted'); e.status = 402; throw e; },
    });
    const p2 = makeMockAdapter('p2', { ask: async () => ({ text: 'Fallback after quota' }) });
    const router = createProviderRouter([p1, p2], { log: quietLog });
    const res = await router.routeChat({ system: 'sys', messages: [{ role: 'user', content: 'q' }], sleep: noopSleep });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.provider, 'p2');
    assert.strictEqual(p1.getCalls(), 1);
    const snap1 = router.getHealthSnapshot().providers[0];
    assert.strictEqual(snap1.state, PROVIDER_HEALTH.QUOTA_EXHAUSTED);
    assert.strictEqual(snap1.retryAfterConfirmed, false);
  });

  // 5. Secondary provider success when primary is disabled (no API key)
  await test('5. Disabled primary skipped -> secondary succeeds', async () => {
    const p1 = makeMockAdapter('p1', { configured: false, ask: async () => ({ text: 'never' }) });
    const p2 = makeMockAdapter('p2', { ask: async () => ({ text: 'Secondary direct' }) });
    const router = createProviderRouter([p1, p2], { log: quietLog });
    const res = await router.routeChat({ system: 'sys', messages: [{ role: 'user', content: 'q' }], sleep: noopSleep });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.provider, 'p2');
    assert.strictEqual(p1.getCalls(), 0);
    assert.strictEqual(router.getHealthSnapshot().providers[0].state, PROVIDER_HEALTH.DISABLED);
  });

  // 6. All providers unavailable -> honest 502 error (no false success)
  await test('6. All providers unavailable -> returns honest 502', async () => {
    const p1 = makeMockAdapter('p1', {
      ask: async () => { const e = new Error('server down'); e.status = 503; throw e; },
    });
    const p2 = makeMockAdapter('p2', {
      ask: async () => { const e = new Error('ECONNREFUSED'); throw e; },
    });
    const router = createProviderRouter([p1, p2], { log: quietLog, maxRetriesPerRecoverable: 0 });
    const res = await router.routeChat({ system: 'sys', messages: [{ role: 'user', content: 'q' }], sleep: noopSleep });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.status, 502);
    assert.strictEqual(res.error, 'all_providers_unavailable');
  });

  // 7. Invalid API key (401) -> auth_required, zero retry loop, immediate failover
  await test('7. Invalid API key (401) -> auth_required, no retry loop', async () => {
    const p1 = makeMockAdapter('p1', {
      ask: async () => { const e = new Error('Invalid API key provided'); e.status = 401; throw e; },
    });
    const p2 = makeMockAdapter('p2', { ask: async () => ({ text: 'Valid secondary' }) });
    const router = createProviderRouter([p1, p2], { log: quietLog, maxRetriesPerRecoverable: 2 });
    const res = await router.routeChat({ system: 'sys', messages: [{ role: 'user', content: 'q' }], sleep: noopSleep });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.provider, 'p2');
    assert.strictEqual(p1.getCalls(), 1); // MUST NOT retry 401
    assert.strictEqual(router.getHealthSnapshot().providers[0].state, PROVIDER_HEALTH.AUTH_REQUIRED);
  });

  // 8. Streaming interrupted midway -> emits stream_reset & replaces incomplete output cleanly
  await test('8. Mid-stream interruption -> emits stream_reset before replacement', async () => {
    const events = [];
    const p1 = makeMockAdapter('p1', {
      supportsStreaming: true,
      ask: async ({ onChunk }) => {
        onChunk('Partial broken ');
        const e = new Error('socket hang up');
        throw e;
      },
    });
    const p2 = makeMockAdapter('p2', {
      ask: async () => ({ text: 'Complete replacement answer.' }),
    });
    const router = createProviderRouter([p1, p2], { log: quietLog });
    const res = await router.routeChat({
      system: 'sys',
      messages: [{ role: 'user', content: 'stream test' }],
      onChunk: () => {},
      onEvent: (evt) => events.push(evt),
      sleep: noopSleep,
    });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.provider, 'p2');
    assert.strictEqual(res.text, 'Complete replacement answer.');
    const resetEvt = events.find((e) => e.type === 'stream_reset');
    assert.ok(resetEvt, 'Expected stream_reset event');
    assert.strictEqual(resetEvt.fromProvider, 'p1');
    assert.strictEqual(resetEvt.toProvider, 'p2');
  });

  // 9. Conversation continuity & context-window trimming when switching providers
  await test('9. Conversation continuity & context-window compression', async () => {
    let capturedP2 = null;
    const p1 = makeMockAdapter('p1', {
      ask: async () => { const e = new Error('503'); e.status = 503; throw e; },
    });
    const p2 = makeMockAdapter('p2', {
      contextWindowTokens: 2000,
      ask: async ({ system, messages }) => {
        capturedP2 = { system, messages };
        return { text: 'Continued cleanly' };
      },
    });
    const longHistory = Array.from({ length: 20 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `Turn ${i + 1}: ` + 'x'.repeat(240),
    }));
    longHistory.push({ role: 'user', content: 'Final follow-up question' });
    const router = createProviderRouter([p1, p2], { log: quietLog, maxRetriesPerRecoverable: 0 });
    const res = await router.routeChat({ system: 'Keep persona', messages: longHistory, sleep: noopSleep });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.provider, 'p2');
    assert.ok(capturedP2.messages[capturedP2.messages.length - 1].content === 'Final follow-up question');
    assert.ok(res.trimmedMessages > 0, 'Expected older turns condensed');
    assert.ok(/Earlier context summary/i.test(capturedP2.system));

    const directFit = fitMessagesToContextWindow('base', longHistory, 16000);
    assert.strictEqual(directFit.messages[directFit.messages.length - 1].content, 'Final follow-up question');
  });

  // 10. Duplicate-request prevention for active in-flight requestId
  await test('10. Duplicate-request prevention (409 on active requestId)', async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const p1 = makeMockAdapter('p1', {
      ask: async () => { await gate; return { text: 'Done once' }; },
    });
    const router = createProviderRouter([p1], { log: quietLog });
    const first = router.routeChat({ requestId: 'dup_1', system: 'sys', messages: [{ role: 'user', content: 'hi' }], sleep: noopSleep });
    const second = await router.routeChat({ requestId: 'dup_1', system: 'sys', messages: [{ role: 'user', content: 'hi' }], sleep: noopSleep });
    assert.strictEqual(second.ok, false);
    assert.strictEqual(second.duplicate, true);
    assert.strictEqual(second.status, 409);
    release();
    const firstRes = await first;
    assert.strictEqual(firstRes.ok, true);
    assert.strictEqual(p1.getCalls(), 1);
  });

  // 11. HTTP 404 (missing endpoint) -> NEVER retries, NEVER treated as success, marks endpoint_not_found, fails over
  await test('11. HTTP 404 missing endpoint -> no retry, endpoint_not_found, failover', async () => {
    const p1 = makeMockAdapter('stream404', {
      ask: async () => { const e = new Error('upstream_404'); e.status = 404; throw e; },
    });
    const p2 = makeMockAdapter('backup', { ask: async () => ({ text: 'Backup answered' }) });
    const router = createProviderRouter([p1, p2], { log: quietLog, maxRetriesPerRecoverable: 2 });
    const res = await router.routeChat({ system: 'sys', messages: [{ role: 'user', content: 'hi' }], sleep: noopSleep });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.provider, 'backup');
    assert.strictEqual(p1.getCalls(), 1); // MUST NOT retry 404
    const snap1 = router.getHealthSnapshot().providers[0];
    assert.strictEqual(snap1.state, PROVIDER_HEALTH.ENDPOINT_NOT_FOUND);
    assert.strictEqual(snap1.eligible, false);
  });

  // 12. Zero configured providers -> honest 503 no_providers_configured
  await test('12. Zero configured providers -> honest 503 no_providers_configured', async () => {
    const router = createProviderRouter([
      makeMockAdapter('a', { configured: false, ask: async () => ({ text: 'x' }) }),
      makeMockAdapter('b', { configured: false, ask: async () => ({ text: 'y' }) }),
    ], { log: quietLog });
    const res = await router.routeChat({ system: 'sys', messages: [{ role: 'user', content: 'hi' }], sleep: noopSleep });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.status, 503);
    assert.strictEqual(res.error, 'no_providers_configured');
  });

  // 13. chat.js order() disables cognisphereStream unless SEARCH_STREAM_URL is configured
  await test('13. chat.js order() honors SEARCH_STREAM_URL & preserves other providers', async () => {
    const chatMod = require('./chat.js');
    const prev = {
      s: process.env.SEARCH_STREAM_URL,
      g: process.env.GEMINI_API_KEY,
      o: process.env.OPENAI_API_KEY,
      a: process.env.ANTHROPIC_API_KEY,
      l: process.env.OLLAMA_URL,
    };
    try {
      delete process.env.SEARCH_STREAM_URL;
      delete process.env.GEMINI_API_KEY;
      delete process.env.OPENAI_API_KEY;
      delete process.env.ANTHROPIC_API_KEY;
      delete process.env.OLLAMA_URL;
      assert.deepStrictEqual(chatMod.order('hello'), []);

      process.env.GEMINI_API_KEY = 'dummy';
      process.env.OPENAI_API_KEY = 'dummy';
      process.env.ANTHROPIC_API_KEY = 'dummy';
      process.env.OLLAMA_URL = 'http://127.0.0.1:11434';
      const ordGen = chatMod.order('What is the capital of France?');
      assert.deepStrictEqual(ordGen, ['gemini', 'anthropic', 'openai', 'ollama']);
      const ordCode = chatMod.order('Fix this JavaScript bug');
      assert.deepStrictEqual(ordCode, ['openai', 'anthropic', 'gemini', 'ollama']);

      process.env.SEARCH_STREAM_URL = 'https://example.com/api/search-stream';
      assert.ok(chatMod.order('hello').includes('cognisphereStream'));
    } finally {
      Object.entries({ SEARCH_STREAM_URL: prev.s, GEMINI_API_KEY: prev.g, OPENAI_API_KEY: prev.o, ANTHROPIC_API_KEY: prev.a, OLLAMA_URL: prev.l })
        .forEach(([k, v]) => { if (v === undefined) delete process.env[k]; else process.env[k] = v; });
    }
  });

  // 14. Recovery cycle: rate limit -> cooldown -> recovering -> verified success restores available + alert
  await test('14. Upgrade 2: Rate limit -> cooldown -> recovery -> verified restore', async () => {
    let clock = 500000;
    let shouldFail = true;
    const p1 = makeMockAdapter('p1', {
      ask: async () => {
        if (shouldFail) { const e = new Error('429'); e.status = 429; e.retryAfter = '20'; throw e; }
        return { text: 'p1 recovered ok' };
      },
    });
    const p2 = makeMockAdapter('p2', { ask: async () => ({ text: 'p2 took over' }) });
    const router = createProviderRouter([p1, p2], { log: quietLog, now: () => clock });
    const r1 = await router.routeChat({ system: 's', messages: [{ role: 'user', content: 'q1' }], sleep: noopSleep });
    assert.strictEqual(r1.provider, 'p2');
    assert.strictEqual(router.getHealthSnapshot().providers[0].state, PROVIDER_HEALTH.RATE_LIMITED);
    clock += 21000;
    assert.deepStrictEqual(router.checkRecovery(), ['p1']);
    shouldFail = false;
    const r2 = await router.routeChat({ system: 's', messages: [{ role: 'user', content: 'q2' }], sleep: noopSleep });
    assert.strictEqual(r2.provider, 'p1');
    assert.strictEqual(router.getHealthSnapshot().providers[0].state, PROVIDER_HEALTH.AVAILABLE);
    assert.ok(router.alerts.some((a) => a.code === 'provider_recovered'));
  });

  // 15. Per-provider budgets + cost tracking + no cross-provider quota mixing
  await test('15. Upgrade 2: Per-provider budget, cost calc, warnings & isolation', async () => {
    const p1 = makeMockAdapter('p1', {
      ask: async () => ({ text: 'p1 reply', usage: { promptTokens: 1000, completionTokens: 500, totalTokens: 1500 } }),
    });
    const p2 = makeMockAdapter('p2', {
      ask: async () => ({ text: 'p2 reply (no official usage)' }),
    });
    const router = createProviderRouter([p1, p2], {
      log: quietLog,
      alertThresholdPct: 50,
      budgets: { p1: { dailyRequestLimit: 2 } },
      pricing: { p1: { inputCostPer1M: 1.0, outputCostPer1M: 2.0 } },
    });
    await router.routeChat({ system: 's', messages: [{ role: 'user', content: 'one' }], sleep: noopSleep });
    await router.routeChat({ system: 's', messages: [{ role: 'user', content: 'two' }], sleep: noopSleep });
    const r3 = await router.routeChat({ system: 's', messages: [{ role: 'user', content: 'three' }], sleep: noopSleep });
    assert.strictEqual(r3.provider, 'p2'); // p1 hit budget -> routed cleanly to p2!
    const snap = router.getHealthSnapshot();
    const s1 = snap.providers.find((x) => x.id === 'p1');
    const s2 = snap.providers.find((x) => x.id === 'p2');
    assert.strictEqual(s1.state, PROVIDER_HEALTH.BUDGET_EXCEEDED);
    assert.strictEqual(s1.usage.dailyRequests, 2);
    assert.strictEqual(s1.usage.confirmedTotalTokens, 3000);
    assert.strictEqual(s1.usage.source, 'confirmed');
    assert.strictEqual(s1.usage.dailyCostUsd, 0.004); // 2 * (0.001 + 0.001)
    assert.strictEqual(s2.usage.dailyRequests, 1);
    assert.strictEqual(s2.usage.confirmedTotalTokens, null); // NEVER invented!
    assert.strictEqual(s2.usage.source, 'estimated');
    assert.strictEqual(s2.usage.dailyCostUsd, null); // Pricing not configured -> null!
    assert.ok(snap.alerts.some((a) => a.code === 'daily_budget_reached'));
  });

  // 16. Admin policy priority + free-tier preference + max retries
  await test('16. Upgrade 2: Admin priority, primary & free-tier preference', async () => {
    const paid = makeMockAdapter('paid', { requiresApiKey: true, ask: async () => ({ text: 'paid' }) });
    const free = makeMockAdapter('free', { requiresApiKey: false, ask: async () => ({ text: 'free' }) });
    const router = createProviderRouter([paid, free], { log: quietLog });
    router.configurePolicy({ primaryProvider: 'paid', preferFreeTier: true, maxRetriesPerRecoverable: 0 });
    const r1 = await router.routeChat({ system: 's', messages: [{ role: 'user', content: 'q' }], sleep: noopSleep });
    assert.strictEqual(r1.provider, 'free');
    router.configurePolicy({ preferFreeTier: false, primaryProvider: 'paid' });
    const r2 = await router.routeChat({ system: 's', messages: [{ role: 'user', content: 'q2' }], sleep: noopSleep });
    assert.strictEqual(r2.provider, 'paid');
  });

  // 17. /api/providers rejects API key fields (400) and exposes zero secrets
  await test('17. Upgrade 2: /api/providers blocks secret fields & returns safe telemetry', async () => {
    const api = require('./providers.js');
    const mockRes = () => ({
      code: 200, body: null, headers: {},
      setHeader(k, v) { this.headers[k] = v; },
      status(c) { this.code = c; return this; },
      json(b) { this.body = b; return this; },
      end() { return this; },
    });
    const rBad = mockRes();
    await api({ method: 'POST', headers: {}, body: { apiKey: 'sk-should-reject' } }, rBad);
    assert.strictEqual(rBad.code, 400);
    const rGet = mockRes();
    await api({ method: 'GET', headers: {} }, rGet);
    assert.strictEqual(rGet.code, 200);
    assert.strictEqual(rGet.body.ok, true);
    assert.ok(Array.isArray(rGet.body.providers));
    assert.ok(!/sk-should-reject|AIza/i.test(JSON.stringify(rGet.body)));
  });

  // Also ensure zero API keys ever appear in getHealthSnapshot()
  await test('Bonus: Health snapshot never exposes API keys', async () => {
    const router = createProviderRouter([
      makeMockAdapter('secretTest', { envKey: 'TEST_SECRET_KEY', ask: async () => ({ text: 'ok' }) }),
    ], { log: quietLog });
    const txt = JSON.stringify(router.getHealthSnapshot());
    assert.ok(!/sk-|AIza|Bearer/i.test(txt));
  });

  const failed = results.filter((r) => !r.pass);
  console.log(`\nSummary: ${results.length - failed.length}/${results.length} passed (${failed.length} failed)`);
  if (failed.length) process.exit(1);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
