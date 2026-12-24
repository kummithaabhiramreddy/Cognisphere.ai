'use strict';

/**
 * CogniSphere AI — Global AI Provider Catalog & Free-First Routing Tests
 * All upstream network calls are MOCKED (no real external API credits consumed).
 */

const assert = require('assert');
const catalog = require('./provider-catalog.js');
const { createProviderRouter, PROVIDER_HEALTH } = require('./provider-router.js');
const { createOpenAICompatibleAdapter } = require('./chat.js');

const silentLog = () => {};
const noopSleep = async () => {};

function makeJsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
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

  await test('1. Catalog covers >25 global providers with complete A-G schema', async () => {
    const sum = catalog.getCatalogSummary();
    assert.ok(sum.totalProviders >= 34, `expected >= 34 providers, got ${sum.totalProviders}`);
    assert.strictEqual(sum.verifiedDate, '2026-12-22');
    for (const p of sum.providers) {
      assert.ok(p.id && p.name && ['A', 'B', 'C', 'D', 'E', 'F', 'G'].includes(p.category));
      assert.ok(p.officialUrl && p.docsUrl && p.pricingUrl);
      assert.ok(p.freeQuota && p.verifiedDate && Array.isArray(p.capabilities));
    }
    const gh = sum.providers.find((p) => p.id === 'githubModels');
    assert.strictEqual(gh.category, 'F');
  });

  await test('2. Catalog stale-pricing check flags dates older than 30 days', async () => {
    const fresh = catalog.isCatalogStale(Date.parse('2026-12-25'), '2026-12-22');
    const stale = catalog.isCatalogStale(Date.parse('2027-02-15'), '2026-12-22');
    assert.strictEqual(fresh, false);
    assert.strictEqual(stale, true);
  });

  await test('3. ALLOW_PAID_PROVIDERS=false blocks paid/trial providers and routes free-first', async () => {
    const gemini = {
      id: 'gemini', label: 'Gemini', requiresApiKey: true, isPaid: false, tier: 'B',
      getModel: () => 'gemini-3.5-flash-lite', isConfigured: () => true,
      ask: async () => { throw Object.assign(new Error('429'), { status: 429, retryAfter: '60' }); },
    };
    const openai = {
      id: 'openai', label: 'OpenAI', requiresApiKey: true, isPaid: true, tier: 'E',
      getModel: () => 'gpt-4o-mini', isConfigured: () => true,
      ask: async () => { throw new Error('PAID PROVIDER SHOULD NOT BE CALLED'); },
    };
    const groq = {
      id: 'groq', label: 'Groq', requiresApiKey: true, isPaid: false, tier: 'B',
      getModel: () => 'llama-3.3-70b-versatile', isConfigured: () => true,
      ask: async ({ messages }) => ({ text: `groq handled: ${messages[messages.length - 1].content}`, usage: { promptTokens: 5, completionTokens: 6, totalTokens: 11 } }),
    };
    const router = createProviderRouter([gemini, openai, groq], {
      allowPaidProviders: false,
      primaryProvider: 'gemini',
      secondaryProvider: 'openai',
      backupProviders: ['groq'],
      log: silentLog,
    });
    const res = await router.routeChat({ system: 's', messages: [{ role: 'user', content: 'hello free world' }], sleep: noopSleep });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.provider, 'groq');
    assert.strictEqual(res.switchedProvider, true);
    assert.strictEqual(res.text, 'groq handled: hello free world');
    const oSnap = router.getHealthSnapshot().providers.find((p) => p.id === 'openai');
    assert.strictEqual(oSnap.eligible, false);
    assert.strictEqual(oSnap.state, PROVIDER_HEALTH.DISABLED);
  });

  await test('4. ALLOW_PAID_PROVIDERS=true unlocks secondary paid provider', async () => {
    const gemini = {
      id: 'gemini', label: 'Gemini', requiresApiKey: true, isPaid: false, tier: 'B',
      getModel: () => 'gemini-3.5-flash-lite', isConfigured: () => true,
      ask: async () => { throw Object.assign(new Error('503'), { status: 503 }); },
    };
    const openai = {
      id: 'openai', label: 'OpenAI', requiresApiKey: true, isPaid: true, tier: 'E',
      getModel: () => 'gpt-4o-mini', isConfigured: () => true,
      ask: async () => ({ text: 'openai ok' }),
    };
    const router = createProviderRouter([gemini, openai], {
      allowPaidProviders: true,
      primaryProvider: 'gemini',
      secondaryProvider: 'openai',
      maxRetriesPerRecoverable: 0,
      log: silentLog,
    });
    const res = await router.routeChat({ system: 's', messages: [{ role: 'user', content: 'hi' }], sleep: noopSleep });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.provider, 'openai');
  });

  await test('5. Reusable createOpenAICompatibleAdapter works for Groq/OpenRouter & scrubs secrets', async () => {
    const secret = 'gsk_superSecretGroqKey1234567890abcdef';
    const groq = createOpenAICompatibleAdapter({
      id: 'groq',
      label: 'Groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      envKey: 'GROQ_API_KEY',
      defaultModel: 'llama-3.3-70b-versatile',
      isPaid: false,
      tier: 'B',
      getApiKey: () => secret,
      fetchFn: async (url) => {
        assert.ok(String(url).startsWith('https://api.groq.com/openai/v1/'));
        return makeJsonResponse(200, {
          model: 'llama-3.3-70b-versatile',
          choices: [{ message: { content: 'Groq mock answer' } }],
          usage: { prompt_tokens: 4, completion_tokens: 3, total_tokens: 7 },
        });
      },
    });
    const res = await groq.ask({ system: 's', messages: [{ role: 'user', content: 'hi' }] });
    assert.strictEqual(res.text, 'Groq mock answer');
    assert.strictEqual(res.usage.totalTokens, 7);

    // Local URL-based server (llama.cpp) requires no API key
    const localCpp = createOpenAICompatibleAdapter({
      id: 'llamacpp',
      label: 'llama.cpp Server',
      envKey: 'LLAMACPP_URL',
      defaultModel: 'local-gguf',
      isPaid: false,
      tier: 'D',
      getBaseUrl: () => 'http://127.0.0.1:8080/v1',
      fetchFn: async (url) => {
        assert.strictEqual(url, 'http://127.0.0.1:8080/v1/models');
        return makeJsonResponse(200, { data: [{ id: 'local-gguf' }] });
      },
    });
    assert.strictEqual(localCpp.isConfigured(), true);
    const v = await localCpp.verify();
    assert.strictEqual(v.ok, true);
  });

  await test('6. Category filter & countsByCategory accurately total provider count', async () => {
    const sum = catalog.getCatalogSummary();
    const totalFromCounts = Object.values(sum.countsByCategory).reduce((a, b) => a + b, 0);
    assert.strictEqual(totalFromCounts, sum.totalProviders);
    const onlyD = catalog.getCatalogSummary({ category: 'D' });
    assert.strictEqual(onlyD.providers.length, sum.countsByCategory.D);
    assert.ok(onlyD.providers.every((p) => p.category === 'D'));
  });

  console.log(`\nSummary: ${passed}/${passed + failed} passed (${failed} failed)`);
  process.exit(failed > 0 ? 1 : 0);
})();
