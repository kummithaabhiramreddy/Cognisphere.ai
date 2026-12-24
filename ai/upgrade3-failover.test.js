'use strict';

/**
 * CogniSphere AI — Upgrade 3: Intelligent Multi-Provider AI Failover & Reliability Engine
 * Comprehensive 20-test suite (mocked adapters & mock fetch — NO real paid API calls).
 */

const assert = require('assert');
const { createProviderRouter, classifyProviderError, PROVIDER_HEALTH } = require('./provider-router.js');
const { createGeminiAdapter, createOpenAIAdapter } = require('./chat.js');

const noopSleep = async () => {};
const silentLog = () => {};

function makeSseResponse(events, headers = {}) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const evt of events) {
        controller.enqueue(encoder.encode(`data: ${typeof evt === 'string' ? evt : JSON.stringify(evt)}\n\n`));
      }
      controller.close();
    },
  });
  return {
    ok: true,
    status: 200,
    headers: { get: (k) => headers[k.toLowerCase()] || null },
    body: stream,
  };
}

function makeJsonResponse(status, body, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => headers[k.toLowerCase()] || null },
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

function makeAdapter(id, opts = {}) {
  return {
    id,
    label: opts.label || id,
    requiresApiKey: opts.requiresApiKey !== false,
    envKey: opts.envKey || `${id.toUpperCase()}_API_KEY`,
    contextWindowTokens: opts.contextWindowTokens || 32000,
    supportsStreaming: opts.supportsStreaming !== false,
    supportsVision: opts.supportsVision !== false,
    getModel: () => opts.model || `${id}-model`,
    isConfigured: () => (opts.configured !== undefined ? opts.configured : true),
    enabled() { return this.isConfigured(); },
    verify: opts.verify,
    ask: opts.ask || (async () => ({ text: `${id} ok`, usage: null })),
  };
}

(async () => {
  let passed = 0;
  let failed = 0;

  async function test(name, fn) {
    try {
      await fn();
      passed++;
      console.log(`PASS  ${name}`);
    } catch (err) {
      failed++;
      console.error(`FAIL  ${name}: ${err.message}`);
    }
  }

  // 1. Gemini success (mocked)
  await test('1. Gemini success (mocked generateContent)', async () => {
    const gem = createGeminiAdapter({
      getApiKey: () => 'AQ.' + 'G'.repeat(40),
      getModel: () => 'gemini-3.5-flash-lite',
      fetchFn: async () => makeJsonResponse(200, {
        candidates: [{ content: { parts: [{ text: 'Hello from Gemini mock' }] } }],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
      }),
    });
    const r = createProviderRouter([gem], { primaryProvider: 'gemini', log: silentLog });
    const res = await r.routeChat({ system: 'sys', messages: [{ role: 'user', content: 'hi' }], sleep: noopSleep });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.provider, 'gemini');
    assert.strictEqual(res.model, 'gemini-3.5-flash-lite');
    assert.strictEqual(res.usage.totalTokens, 15);
  });

  // 2. OpenAI success (mocked non-streaming + verify)
  await test('2. OpenAI success (mocked chat/completions + verify)', async () => {
    const openai = createOpenAIAdapter({
      getApiKey: () => 'sk-test' + 'A'.repeat(28),
      getModel: () => 'gpt-4o-mini',
      fetchFn: async (url) => {
        if (String(url).includes('/v1/models/')) return makeJsonResponse(200, { id: 'gpt-4o-mini' });
        return makeJsonResponse(200, {
          model: 'gpt-4o-mini-2026',
          choices: [{ message: { content: 'Hello from OpenAI mock' } }],
          usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
        });
      },
    });
    const r = createProviderRouter([openai], { secondaryProvider: 'openai', log: silentLog });
    const v = await r.verifyProvider('openai');
    assert.strictEqual(v.ok, true);
    assert.strictEqual(v.connectionStatus, 'verified');
    const res = await r.routeChat({ system: 'sys', messages: [{ role: 'user', content: 'hi' }], sleep: noopSleep });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.provider, 'openai');
    assert.strictEqual(res.model, 'gpt-4o-mini-2026');
    assert.strictEqual(res.usage.totalTokens, 20);
  });

  // 3. Gemini -> OpenAI failover
  await test('3. Gemini to OpenAI automatic failover', async () => {
    const gem = makeAdapter('gemini', { ask: async () => { throw Object.assign(new Error('503'), { status: 503 }); } });
    const oai = makeAdapter('openai', { ask: async () => ({ text: 'OpenAI backup answer', usage: { promptTokens: 5, completionTokens: 4, totalTokens: 9 } }) });
    const r = createProviderRouter([gem, oai], { primaryProvider: 'gemini', secondaryProvider: 'openai', maxRetriesPerRecoverable: 0, log: silentLog });
    const res = await r.routeChat({ system: 'sys', messages: [{ role: 'user', content: 'q' }], sleep: noopSleep });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.provider, 'openai');
    assert.strictEqual(res.switchedProvider, true);
  });

  // 4. OpenAI -> Anthropic backup failover
  await test('4. OpenAI to Anthropic backup failover', async () => {
    const gem = makeAdapter('gemini', { configured: false });
    const oai = makeAdapter('openai', { ask: async () => { throw Object.assign(new Error('502'), { status: 502 }); } });
    const ant = makeAdapter('anthropic', { ask: async () => ({ text: 'Anthropic backup ok' }) });
    const r = createProviderRouter([gem, oai, ant], { primaryProvider: 'gemini', secondaryProvider: 'openai', backupProviders: ['anthropic'], maxRetriesPerRecoverable: 0, log: silentLog });
    const res = await r.routeChat({ system: 'sys', messages: [{ role: 'user', content: 'q' }], sleep: noopSleep });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.provider, 'anthropic');
    assert.strictEqual(res.switchedProvider, true);
  });

  // 5. All providers unavailable
  await test('5. All providers unavailable returns honest 502', async () => {
    const gem = makeAdapter('gemini', { ask: async () => { throw Object.assign(new Error('503'), { status: 503 }); } });
    const oai = makeAdapter('openai', { ask: async () => { throw Object.assign(new Error('504'), { status: 504 }); } });
    const r = createProviderRouter([gem, oai], { maxRetriesPerRecoverable: 0, log: silentLog });
    const res = await r.routeChat({ system: 'sys', messages: [{ role: 'user', content: 'q' }], sleep: noopSleep });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.status, 502);
    assert.strictEqual(res.error, 'all_providers_unavailable');
  });

  // 6. Auth failure (401) — no repeated retry on same provider
  await test('6. Authentication failure (401) marks auth_required without retry loop', async () => {
    let calls = 0;
    const gem = makeAdapter('gemini', { ask: async () => { calls++; throw Object.assign(new Error('invalid_api_key'), { status: 401 }); } });
    const r = createProviderRouter([gem], { maxRetriesPerRecoverable: 3, log: silentLog });
    await r.routeChat({ system: 'sys', messages: [{ role: 'user', content: 'q' }], sleep: noopSleep });
    assert.strictEqual(calls, 1);
    const snap = r.getHealthSnapshot().providers[0];
    assert.strictEqual(snap.state, PROVIDER_HEALTH.AUTH_REQUIRED);
    const res2 = await r.routeChat({ system: 'sys', messages: [{ role: 'user', content: 'q2' }], sleep: noopSleep });
    assert.strictEqual(res2.status, 401);
    assert.strictEqual(res2.error, 'auth_required');
  });

  // 7. Rate limiting (429 + Retry-After)
  await test('7. Rate limit (429 + Retry-After) honors cooldown and fails over', async () => {
    let clock = 100000;
    const gem = makeAdapter('gemini', { ask: async () => { throw Object.assign(new Error('rate_limit'), { status: 429, retryAfter: '45' }); } });
    const oai = makeAdapter('openai', { ask: async () => ({ text: 'ok' }) });
    const r = createProviderRouter([gem, oai], { now: () => clock, primaryProvider: 'gemini', secondaryProvider: 'openai', log: silentLog });
    const res = await r.routeChat({ system: 'sys', messages: [{ role: 'user', content: 'q' }], sleep: noopSleep });
    assert.strictEqual(res.provider, 'openai');
    const gSnap = r.getHealthSnapshot().providers.find((p) => p.id === 'gemini');
    assert.strictEqual(gSnap.state, PROVIDER_HEALTH.RATE_LIMITED);
    assert.strictEqual(gSnap.cooldownRemainingSec, 45);
    assert.strictEqual(gSnap.retryAfterConfirmed, true);
  });

  // 8. Quota exhaustion (402)
  await test('8. Quota exhaustion (402) marks quota_exhausted and fails over', async () => {
    const gem = makeAdapter('gemini', { ask: async () => { throw Object.assign(new Error('insufficient_quota'), { status: 402 }); } });
    const oai = makeAdapter('openai', { ask: async () => ({ text: 'fallback ok' }) });
    const r = createProviderRouter([gem, oai], { primaryProvider: 'gemini', secondaryProvider: 'openai', log: silentLog });
    const res = await r.routeChat({ system: 'sys', messages: [{ role: 'user', content: 'q' }], sleep: noopSleep });
    assert.strictEqual(res.provider, 'openai');
    assert.strictEqual(r.getHealthSnapshot().providers[0].state, PROVIDER_HEALTH.QUOTA_EXHAUSTED);
  });

  // 9. Timeout (408 / 504)
  await test('9. Timeout & 504 gateway timeout classified and fail over cleanly', async () => {
    assert.strictEqual(classifyProviderError(Object.assign(new Error('gw'), { status: 504 })).reason, 'gateway_timeout_504');
    const gem = makeAdapter('gemini', { ask: async () => { throw Object.assign(new Error('timeout_1000ms'), { status: 408 }); } });
    const oai = makeAdapter('openai', { ask: async () => ({ text: 'after timeout' }) });
    const r = createProviderRouter([gem, oai], { primaryProvider: 'gemini', secondaryProvider: 'openai', maxRetriesPerRecoverable: 0, log: silentLog });
    const res = await r.routeChat({ system: 'sys', messages: [{ role: 'user', content: 'q' }], sleep: noopSleep });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.provider, 'openai');
  });

  // 10. Invalid model classification & failover (404 mentioning model)
  await test('10. Invalid model (404 model not available) -> invalid_model, no retry, failover', async () => {
    let calls = 0;
    const gem = makeAdapter('gemini', {
      ask: async () => { calls++; throw Object.assign(new Error('This model models/old-model is no longer available'), { status: 404 }); },
    });
    const oai = makeAdapter('openai', { ask: async () => ({ text: 'served by openai' }) });
    const r = createProviderRouter([gem, oai], { primaryProvider: 'gemini', secondaryProvider: 'openai', maxRetriesPerRecoverable: 2, log: silentLog });
    const res = await r.routeChat({ system: 'sys', messages: [{ role: 'user', content: 'q' }], sleep: noopSleep });
    assert.strictEqual(calls, 1);
    assert.strictEqual(res.provider, 'openai');
    assert.strictEqual(r.getHealthSnapshot().providers[0].state, PROVIDER_HEALTH.INVALID_MODEL);
    assert.strictEqual(classifyProviderError(Object.assign(new Error('context length exceeded'), { status: 413 })).kind, 'context_too_large');
  });

  // 11. Context preservation across failover
  await test('11. Context preservation (system + history) passed to backup provider', async () => {
    let captured = null;
    const gem = makeAdapter('gemini', { ask: async () => { throw Object.assign(new Error('500'), { status: 500 }); } });
    const oai = makeAdapter('openai', { ask: async (args) => { captured = args; return { text: 'ctx ok' }; } });
    const r = createProviderRouter([gem, oai], { primaryProvider: 'gemini', secondaryProvider: 'openai', maxRetriesPerRecoverable: 0, log: silentLog });
    const history = [
      { role: 'user', content: 'My project is Aurora' },
      { role: 'assistant', content: 'Got it, Aurora!' },
      { role: 'user', content: 'What is my project name?' },
    ];
    await r.routeChat({ system: 'Be concise.', messages: history, sleep: noopSleep });
    assert.ok(captured.system.includes('Be concise.'));
    assert.strictEqual(captured.messages.length, 3);
    assert.strictEqual(captured.messages[0].content, 'My project is Aurora');
  });

  // 12. Streaming failover (OpenAI SSE streaming adapter)
  await test('12. OpenAI SSE streaming yields progressive chunks & usage metadata', async () => {
    const chunks = [];
    const openai = createOpenAIAdapter({
      getApiKey: () => 'sk-test' + 'B'.repeat(28),
      getModel: () => 'gpt-4o-mini',
      fetchFn: async () => makeSseResponse([
        { model: 'gpt-4o-mini', choices: [{ delta: { content: 'Hello ' } }] },
        { model: 'gpt-4o-mini', choices: [{ delta: { content: 'world!' } }] },
        { model: 'gpt-4o-mini', choices: [], usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 } },
        '[DONE]',
      ]),
    });
    const r = createProviderRouter([openai], { primaryProvider: 'openai', log: silentLog });
    const res = await r.routeChat({
      system: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      onChunk: (d) => chunks.push(d),
      sleep: noopSleep,
    });
    assert.strictEqual(res.ok, true);
    assert.deepStrictEqual(chunks, ['Hello ', 'world!']);
    assert.strictEqual(res.text, 'Hello world!');
    assert.strictEqual(res.usage.totalTokens, 10);
  });

  // 13. Partial-output reset on mid-stream interruption
  await test('13. Partial-output mid-stream failure emits stream_reset before replacement', async () => {
    const events = [];
    const gem = makeAdapter('gemini', {
      ask: async ({ onChunk }) => { onChunk('Partial...'); throw Object.assign(new Error('network drop'), { status: 503 }); },
    });
    const oai = makeAdapter('openai', {
      ask: async ({ onChunk }) => { onChunk('Clean full answer'); return { text: 'Clean full answer' }; },
    });
    const r = createProviderRouter([gem, oai], { primaryProvider: 'gemini', secondaryProvider: 'openai', maxRetriesPerRecoverable: 0, log: silentLog });
    const res = await r.routeChat({
      system: 'sys',
      messages: [{ role: 'user', content: 'q' }],
      onEvent: (e) => events.push(e),
      onChunk: () => {},
      sleep: noopSleep,
    });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.provider, 'openai');
    assert.ok(events.some((e) => e.type === 'stream_reset' && e.fromProvider === 'gemini' && e.toProvider === 'openai'));
  });

  // 14. Duplicate request protection (409)
  await test('14. Duplicate requestId blocked with 409 while in flight', async () => {
    let release;
    const gem = makeAdapter('gemini', { ask: async () => new Promise((res) => { release = () => res({ text: 'done' }); }) });
    const r = createProviderRouter([gem], { log: silentLog });
    const p1 = r.routeChat({ requestId: 'dup_u3', system: 'sys', messages: [{ role: 'user', content: 'hi' }] });
    const p2 = await r.routeChat({ requestId: 'dup_u3', system: 'sys', messages: [{ role: 'user', content: 'hi' }] });
    assert.strictEqual(p2.duplicate, true);
    assert.strictEqual(p2.status, 409);
    release();
    const r1 = await p1;
    assert.strictEqual(r1.ok, true);
  });

  // 15. Cancellation (AbortSignal prevents failover)
  await test('15. Cancellation stops immediately without failing over', async () => {
    const ctrl = new AbortController();
    let oaiCalled = false;
    const gem = makeAdapter('gemini', {
      ask: async () => { ctrl.abort(new Error('user_abort')); throw new Error('user_abort'); },
    });
    const oai = makeAdapter('openai', { ask: async () => { oaiCalled = true; return { text: 'should not run' }; } });
    const r = createProviderRouter([gem, oai], { primaryProvider: 'gemini', secondaryProvider: 'openai', log: silentLog });
    const res = await r.routeChat({ system: 'sys', messages: [{ role: 'user', content: 'hi' }], signal: ctrl.signal, sleep: noopSleep });
    assert.strictEqual(res.aborted, true);
    assert.strictEqual(oaiCalled, false);
  });

  // 16. Provider recovery requires verification/success after cooldown
  await test('16. Recovery moves to recovering after cooldown & restores available only on success', async () => {
    let clock = 200000;
    let okNow = false;
    const gem = makeAdapter('gemini', {
      ask: async () => {
        if (!okNow) throw Object.assign(new Error('429'), { status: 429, retryAfter: '10' });
        return { text: 'recovered!' };
      },
    });
    const r = createProviderRouter([gem], { now: () => clock, log: silentLog });
    await r.routeChat({ system: 'sys', messages: [{ role: 'user', content: 'q1' }], sleep: noopSleep });
    assert.strictEqual(r.getHealthSnapshot().providers[0].state, PROVIDER_HEALTH.RATE_LIMITED);
    clock += 11000;
    assert.strictEqual(r.getHealthSnapshot().providers[0].state, PROVIDER_HEALTH.RECOVERING);
    okNow = true;
    const res = await r.routeChat({ system: 'sys', messages: [{ role: 'user', content: 'q2' }], sleep: noopSleep });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(r.getHealthSnapshot().providers[0].state, PROVIDER_HEALTH.AVAILABLE);
  });

  // 17. Dashboard telemetry (roles, routingOrder, successRatePct, adminDisabled, allowFailover)
  await test('17. Dashboard snapshot includes roles, routingOrder, successRatePct & admin controls', async () => {
    const gem = makeAdapter('gemini', { supportsVision: true });
    const oai = makeAdapter('openai', { supportsVision: true });
    const oll = makeAdapter('ollama', { requiresApiKey: false, supportsVision: false });
    const r = createProviderRouter([gem, oai, oll], { primaryProvider: 'gemini', secondaryProvider: 'openai', backupProviders: ['ollama'], log: silentLog });
    await r.routeChat({ system: 'sys', messages: [{ role: 'user', content: 'hi' }] });
    const snap = r.getHealthSnapshot();
    assert.deepStrictEqual(snap.routingOrder, ['gemini', 'openai', 'ollama']);
    assert.strictEqual(snap.providers.find((p) => p.id === 'gemini').role, 'primary');
    assert.strictEqual(snap.providers.find((p) => p.id === 'openai').role, 'secondary');
    assert.strictEqual(snap.providers.find((p) => p.id === 'gemini').successRatePct, 100);

    // Disable gemini & verify vision skips ollama
    r.configurePolicy({ disabledProviders: ['gemini'], allowFailover: false });
    const visionRes = await r.routeChat({ system: 'sys', messages: [{ role: 'user', content: 'describe' }], requiresVision: true });
    assert.strictEqual(visionRes.provider, 'openai');
    assert.strictEqual(r.getHealthSnapshot().providers.find((p) => p.id === 'gemini').adminDisabled, true);
  });

  // 18. Secret protection (OpenAI key scrubbed from verify, error & snapshot)
  await test('18. Secret protection scrubs OpenAI API keys everywhere', async () => {
    const fakeKey = 'sk-proj-' + 'Z'.repeat(32);
    const openai = createOpenAIAdapter({
      getApiKey: () => fakeKey,
      fetchFn: async () => makeJsonResponse(401, { error: { message: `Invalid key ${fakeKey}` } }),
    });
    const r = createProviderRouter([openai], { log: silentLog });
    const v = await r.verifyProvider('openai');
    const serialized = JSON.stringify({ v, snap: r.getHealthSnapshot() });
    assert.strictEqual(serialized.includes(fakeKey), false);
    assert.strictEqual(v.ok, false);
  });

  // 19. Cost calculation (exact only when pricing configured, null otherwise)
  await test('19. Cost tracking computes USD only when pricing is explicitly configured', async () => {
    const gem = makeAdapter('gemini', { ask: async () => ({ text: 'ok', usage: { promptTokens: 100000, completionTokens: 50000, totalTokens: 150000 } }) });
    const r = createProviderRouter([gem], { log: silentLog });
    await r.routeChat({ system: 'sys', messages: [{ role: 'user', content: 'q' }] });
    assert.strictEqual(r.getHealthSnapshot().providers[0].usage.dailyCostUsd, null);
    r.configurePolicy({ pricing: { gemini: { inputCostPer1M: 1, outputCostPer1M: 2 } } });
    await r.routeChat({ system: 'sys', messages: [{ role: 'user', content: 'q2' }] });
    assert.strictEqual(r.getHealthSnapshot().providers[0].usage.dailyCostUsd, 0.2);
  });

  // 20. Budget enforcement (daily request + cost limits trigger budget_exceeded and failover)
  await test('20. Budget enforcement blocks provider at limit and fails over to secondary', async () => {
    const gem = makeAdapter('gemini', { ask: async () => ({ text: 'g1', usage: { promptTokens: 1000, completionTokens: 1000, totalTokens: 2000 } }) });
    const oai = makeAdapter('openai', { ask: async () => ({ text: 'o1' }) });
    const r = createProviderRouter([gem, oai], {
      primaryProvider: 'gemini',
      secondaryProvider: 'openai',
      budgets: { gemini: { dailyRequestLimit: 1 } },
      log: silentLog,
    });
    const res1 = await r.routeChat({ system: 'sys', messages: [{ role: 'user', content: 'first' }] });
    assert.strictEqual(res1.provider, 'gemini');
    assert.strictEqual(r.getHealthSnapshot().providers[0].state, PROVIDER_HEALTH.BUDGET_EXCEEDED);
    const res2 = await r.routeChat({ system: 'sys', messages: [{ role: 'user', content: 'second' }] });
    assert.strictEqual(res2.provider, 'openai');
  });

  console.log(`\nSummary: ${passed}/${passed + failed} passed (${failed} failed)`);
  process.exit(failed > 0 ? 1 : 0);
})();
