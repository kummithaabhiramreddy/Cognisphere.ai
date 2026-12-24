#!/usr/bin/env node
'use strict';

/**
 * CogniSphere AI — Google Gemini Integration Test Suite (Upgrade 2.3)
 * Uses injected mock fetch so zero real API credits are consumed.
 * Tests all 9 required Gemini scenarios + model verification probe.
 */

const assert = require('assert');
const { createGeminiAdapter } = require('./chat.js');
const { createProviderRouter, PROVIDER_HEALTH } = require('./provider-router.js');

const noopSleep = async () => {};
const quietLog = () => {};

function makeSseStream(chunks) {
  const enc = new TextEncoder();
  let i = 0;
  return {
    getReader() {
      return {
        async read() {
          if (i >= chunks.length) return { done: true, value: undefined };
          const val = enc.encode(chunks[i++]);
          return { done: false, value: val };
        },
      };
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

  // 1. Missing API key -> disabled, not_configured, skipped cleanly
  await test('1. Missing GEMINI_API_KEY -> disabled & not_configured', async () => {
    const gem = createGeminiAdapter({ getApiKey: () => '', getModel: () => 'gemini-2.5-flash' });
    assert.strictEqual(gem.isConfigured(), false);
    const router = createProviderRouter([gem], { log: quietLog });
    const snap = router.getHealthSnapshot().providers[0];
    assert.strictEqual(snap.state, PROVIDER_HEALTH.DISABLED);
    assert.strictEqual(snap.connectionStatus, 'not_configured');
    assert.strictEqual(snap.verifiedConnection, false);
    const res = await router.routeChat({ system: 's', messages: [{ role: 'user', content: 'hi' }], sleep: noopSleep });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.status, 503);
  });

  // 2. Invalid API key (401/403) -> auth_required, zero retry loop, key never leaked
  await test('2. Invalid GEMINI_API_KEY (401) -> auth_required, no retry, secret scrubbed', async () => {
    let calls = 0;
    const fakeKey = 'AIzaSyFakeSecretKey1234567890abcdef';
    const gem = createGeminiAdapter({
      getApiKey: () => fakeKey,
      getModel: () => 'gemini-2.5-flash',
      fetchFn: async () => {
        calls++;
        return {
          ok: false,
          status: 401,
          headers: { get: () => null },
          text: async () => `API key not valid: ${fakeKey}`,
        };
      },
    });
    const backup = {
      id: 'openai', label: 'Backup OpenAI', requiresApiKey: true, envKey: 'OPENAI_API_KEY',
      getModel: () => 'gpt-4o-mini', isConfigured: () => true,
      ask: async () => ({ text: 'Backup handled request' }),
    };
    const router = createProviderRouter([gem, backup], { log: quietLog, maxRetriesPerRecoverable: 2 });
    const res = await router.routeChat({ system: 'sys', messages: [{ role: 'user', content: 'hello' }], sleep: noopSleep });
    assert.strictEqual(calls, 1); // No retry loop on 401
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.provider, 'openai');
    const snapJson = JSON.stringify(router.getHealthSnapshot());
    assert.ok(!snapJson.includes(fakeKey), 'Secret key MUST NOT appear in health snapshot!');
    assert.strictEqual(router.getHealthSnapshot().providers[0].state, PROVIDER_HEALTH.AUTH_REQUIRED);
    assert.strictEqual(router.getHealthSnapshot().providers[0].connectionStatus, 'verification_failed');
  });

  // 3. Successful Gemini request + official usageMetadata + verified connectionStatus
  await test('3. Successful Gemini generateContent + official usage + verified status', async () => {
    let seenUrl = '';
    let seenHeaderKey = '';
    const gem = createGeminiAdapter({
      getApiKey: () => 'AIzaSyValidMockKey1234567890abcdef',
      getModel: () => 'gemini-2.5-flash',
      fetchFn: async (url, init) => {
        seenUrl = url;
        seenHeaderKey = init.headers['x-goog-api-key'];
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => ({
            candidates: [{ content: { parts: [{ text: 'Hello from Gemini mock.' }] } }],
            usageMetadata: { promptTokenCount: 14, candidatesTokenCount: 6, totalTokenCount: 20 },
          }),
        };
      },
    });
    const router = createProviderRouter([gem], { log: quietLog });
    // Before any request: configured_unverified (NOT falsely shown as verified/connected!)
    assert.strictEqual(router.getHealthSnapshot().providers[0].connectionStatus, 'configured_unverified');
    const res = await router.routeChat({ system: 'Be brief', messages: [{ role: 'user', content: 'Say hi' }], sleep: noopSleep });
    assert.strictEqual(res.ok, true);
    assert.ok(seenUrl.includes('/v1beta/models/gemini-2.5-flash:generateContent'));
    assert.strictEqual(seenHeaderKey, 'AIzaSyValidMockKey1234567890abcdef');
    assert.strictEqual(res.text, 'Hello from Gemini mock.');
    assert.strictEqual(res.usage.totalTokens, 20);
    const snap = router.getHealthSnapshot().providers[0];
    assert.strictEqual(snap.connectionStatus, 'verified');
    assert.strictEqual(snap.verifiedConnection, true);
    assert.strictEqual(snap.usage.source, 'confirmed');
  });

  // 4. Streaming response via streamGenerateContent?alt=sse
  await test('4. Gemini SSE streaming (streamGenerateContent?alt=sse)', async () => {
    let seenUrl = '';
    const chunks = [];
    const gem = createGeminiAdapter({
      getApiKey: () => 'AIzaSyStreamMockKey1234567890abcdef',
      getModel: () => 'gemini-2.5-flash',
      fetchFn: async (url) => {
        seenUrl = url;
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          body: makeSseStream([
            'data: {"candidates":[{"content":{"parts":[{"text":"Part 1 "}]}}]}\n\n',
            'data: {"candidates":[{"content":{"parts":[{"text":"Part 2"}]}}],"usageMetadata":{"promptTokenCount":5,"candidatesTokenCount":4,"totalTokenCount":9}}\n\n',
          ]),
        };
      },
    });
    const router = createProviderRouter([gem], { log: quietLog });
    const res = await router.routeChat({
      system: 'sys',
      messages: [{ role: 'user', content: 'stream' }],
      onChunk: (d) => chunks.push(d),
      sleep: noopSleep,
    });
    assert.strictEqual(res.ok, true);
    assert.ok(seenUrl.includes(':streamGenerateContent?alt=sse'));
    assert.deepStrictEqual(chunks, ['Part 1 ', 'Part 2']);
    assert.strictEqual(res.text, 'Part 1 Part 2');
    assert.strictEqual(res.usage.totalTokens, 9);
  });

  // 5. Timeout handling -> retries once then marks temporarily_unavailable & fails over
  await test('5. Gemini timeout -> bounded retry & failover', async () => {
    let calls = 0;
    const gem = createGeminiAdapter({
      getApiKey: () => 'AIzaSyTimeoutMockKey1234567890abcd',
      getModel: () => 'gemini-2.5-flash',
      fetchFn: async () => {
        calls++;
        const e = new Error('timeout_22000ms');
        e.status = 408;
        throw e;
      },
    });
    const backup = {
      id: 'ollama', label: 'Ollama', requiresApiKey: false,
      getModel: () => 'llama3.2', isConfigured: () => true,
      ask: async () => ({ text: 'Ollama backup reply' }),
    };
    const router = createProviderRouter([gem, backup], { log: quietLog, maxRetriesPerRecoverable: 1 });
    const res = await router.routeChat({ system: 's', messages: [{ role: 'user', content: 'q' }], sleep: noopSleep });
    assert.strictEqual(calls, 2);
    assert.strictEqual(res.provider, 'ollama');
    assert.strictEqual(router.getHealthSnapshot().providers[0].state, PROVIDER_HEALTH.TEMPORARILY_UNAVAILABLE);
  });

  // 6. Rate limit (429 + Retry-After) -> cooldown honored & immediate failover
  await test('6. Gemini rate limit (429 + Retry-After) -> cooldown & failover', async () => {
    let clock = 1000000;
    const gem = createGeminiAdapter({
      getApiKey: () => 'AIzaSyRateMockKey1234567890abcdef',
      getModel: () => 'gemini-2.5-flash',
      fetchFn: async () => ({
        ok: false,
        status: 429,
        headers: { get: (h) => (h.toLowerCase() === 'retry-after' ? '30' : null) },
        text: async () => 'RESOURCE_EXHAUSTED',
      }),
    });
    const backup = {
      id: 'anthropic', label: 'Anthropic', requiresApiKey: true,
      getModel: () => 'claude-3-5-haiku-latest', isConfigured: () => true,
      ask: async () => ({ text: 'Anthropic backup ok' }),
    };
    const router = createProviderRouter([gem, backup], { log: quietLog, now: () => clock });
    const res = await router.routeChat({ system: 's', messages: [{ role: 'user', content: 'q' }], sleep: noopSleep });
    assert.strictEqual(res.provider, 'anthropic');
    const gSnap = router.getHealthSnapshot().providers[0];
    assert.strictEqual(gSnap.state, PROVIDER_HEALTH.RATE_LIMITED);
    assert.strictEqual(gSnap.cooldownRemainingSec, 30);
    assert.strictEqual(gSnap.retryAfterConfirmed, true);
  });

  // 7. Automatic failover + conversation history continuity
  await test('7. Gemini 500 -> backup failover preserves full conversation history', async () => {
    let backupSeen = null;
    const gem = createGeminiAdapter({
      getApiKey: () => 'AIzaSy500MockKey1234567890abcdefg',
      getModel: () => 'gemini-2.5-flash',
      fetchFn: async () => ({
        ok: false,
        status: 500,
        headers: { get: () => null },
        text: async () => 'Internal error',
      }),
    });
    const backup = {
      id: 'openai', label: 'OpenAI', requiresApiKey: true,
      getModel: () => 'gpt-4o-mini', isConfigured: () => true,
      ask: async ({ system, messages }) => {
        backupSeen = { system, messages };
        return { text: 'Backup continued conversation' };
      },
    };
    const history = [
      { role: 'user', content: 'My favorite language is Python.' },
      { role: 'assistant', content: 'Got it, Python.' },
      { role: 'user', content: 'Which language did I mention?' },
    ];
    const router = createProviderRouter([gem, backup], { log: quietLog, maxRetriesPerRecoverable: 0 });
    const res = await router.routeChat({ system: 'Helpful tutor', messages: history, sleep: noopSleep });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.provider, 'openai');
    assert.strictEqual(backupSeen.messages.length, 3);
    assert.ok(backupSeen.system.includes('Helpful tutor'));
    assert.strictEqual(backupSeen.messages[0].content, 'My favorite language is Python.');
  });

  // 8. Secret protection across verify() + error messages + snapshot
  await test('8. Secret protection in verify() and error responses', async () => {
    const secret = 'AIzaSyUltraSecretKey9876543210zyxwv';
    const logged = [];
    const gem = createGeminiAdapter({
      getApiKey: () => secret,
      getModel: () => 'gemini-2.5-flash',
      fetchFn: async () => ({
        ok: false,
        status: 403,
        headers: { get: () => null },
        text: async () => `Forbidden for key ${secret}`,
      }),
    });
    const router = createProviderRouter([gem], { log: (e) => logged.push(JSON.stringify(e)) });
    const vr = await router.verifyProvider('gemini');
    assert.strictEqual(vr.ok, false);
    assert.strictEqual(vr.connectionStatus, 'verification_failed');
    const combined = JSON.stringify(vr) + JSON.stringify(router.getHealthSnapshot()) + logged.join('\n');
    assert.ok(!combined.includes(secret), 'API key leaked!');
  });

  // 9. Model verification probe (200 ok + 404 model not found)
  await test('9. verify() confirms model availability (200 ok & 404 missing)', async () => {
    const gemOk = createGeminiAdapter({
      getApiKey: () => 'AIzaSyVerifyOkKey1234567890abcdef',
      getModel: () => 'gemini-3.5-flash-lite',
      fetchFn: async (url) => {
        assert.ok(url.includes('/v1beta/models/gemini-3.5-flash-lite'));
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => ({ name: 'models/gemini-3.5-flash-lite', supportedGenerationMethods: ['generateContent'] }),
        };
      },
    });
    const rOk = createProviderRouter([gemOk], { log: quietLog });
    const vOk = await rOk.verifyProvider('gemini');
    assert.strictEqual(vOk.ok, true);
    assert.strictEqual(vOk.connectionStatus, 'verified');
    assert.strictEqual(rOk.getHealthSnapshot().providers[0].connectionStatus, 'verified');

    const gem404 = createGeminiAdapter({
      getApiKey: () => 'AIzaSyVerify404Key1234567890abcde',
      getModel: () => 'nonexistent-model',
      fetchFn: async () => ({ ok: false, status: 404, headers: { get: () => null }, text: async () => 'Model not found' }),
    });
    const r404 = createProviderRouter([gem404], { log: quietLog });
    const v404 = await r404.verifyProvider('gemini');
    assert.strictEqual(v404.ok, false);
    assert.strictEqual(v404.error, 'invalid_model');
    assert.strictEqual(r404.getHealthSnapshot().providers[0].state, PROVIDER_HEALTH.INVALID_MODEL);
  });

  const failed = results.filter((r) => !r.pass);
  console.log(`\nSummary: ${results.length - failed.length}/${results.length} passed (${failed.length} failed)`);
  if (failed.length) process.exit(1);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
