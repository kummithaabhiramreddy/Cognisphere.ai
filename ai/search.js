// Backend Web Search & Official Website Discovery Endpoint: POST /api/search
// Supports optional environment keys securely (never exposed to browser):
//   BRAVE_SEARCH_API_KEY, SERPER_API_KEY, BING_SEARCH_API_KEY, SEARXNG_URL (free self-hosted SearXNG)
// Always includes free/open-source providers: Wikipedia, GitHub, DuckDuckGo IA, HackerNews Algolia.
// Features circuit breakers, bounded exponential backoff, and age-labeled fallback cache.

const CogniCore = require('./cogni-core.js');

const ORIGIN = process.env.ALLOWED_ORIGIN || '*';
const TIMEOUT = 6500;
const hits = new Map();
const searchCache = new Map();
const breakerState = new Map(); // provider -> { failures, openUntil, lastError }

function isBreakerOpen(provider) {
  const st = breakerState.get(provider);
  if (!st || !st.openUntil) return false;
  if (Date.now() < st.openUntil) return true;
  breakerState.set(provider, { failures: 0, openUntil: 0, lastError: '' });
  return false;
}

function recordProviderSuccess(provider) {
  breakerState.set(provider, { failures: 0, openUntil: 0, lastError: '' });
}

function recordProviderFailure(provider, errMsg) {
  const prev = breakerState.get(provider) || { failures: 0, openUntil: 0, lastError: '' };
  const failures = prev.failures + 1;
  const openUntil = failures >= 3 ? Date.now() + 45000 : 0;
  breakerState.set(provider, { failures, openUntil, lastError: String(errMsg || 'failed').slice(0, 120) });
}

async function runWithRetryAndBreaker(provider, fn, maxRetries = 1) {
  if (isBreakerOpen(provider)) {
    return { provider, ok: false, skipped: true, reason: 'circuit_open', results: [] };
  }
  let lastErr = '';
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const results = await fn();
      recordProviderSuccess(provider);
      return { provider, ok: true, results: Array.isArray(results) ? results : [] };
    } catch (e) {
      lastErr = e && e.message ? e.message : 'request_failed';
      if (attempt < maxRetries) {
        const delay = 220 * Math.pow(2, attempt) + Math.floor(Math.random() * 120);
        await new Promise(r => setTimeout(r, delay));
      }
    }
  }
  recordProviderFailure(provider, lastErr);
  console.error(`[search-provider:${provider}]`, lastErr);
  return { provider, ok: false, reason: lastErr, results: [] };
}

function scoreAuthorityTier(urlStr, queryTokens = []) {
  try {
    const u = new URL(String(urlStr || '').trim());
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const fullLow = u.href.toLowerCase();
    let score = 0;
    if (/\.(?:gov|gov\.in|edu|edu\.in|ac\.in)$/i.test(host)) score += 35;
    if (/^(?:docs\.python\.org|python\.org|platform\.openai\.com|developers\.openai\.com|openai\.com|developer\.android\.com|careers\.google\.com|buildyourfuture\.withgoogle\.com|srkrcodingclub\.in|srkrec\.ac\.in|srkrec\.edu\.in|srkrexams\.in|nodejs\.org|react\.dev|developer\.mozilla\.org)$/.test(host)) {
      score += 40;
    }
    if (/^(?:github\.com|en\.wikipedia\.org)$/.test(host)) score += 16;
    if (/\b(?:shiksha|collegedunia|careers360|quora|reddit)\b/i.test(host)) score -= 8;
    queryTokens.forEach(t => {
      if (host.includes(t)) score += 18;
      else if (fullLow.includes(t)) score += 6;
    });
    const tier = score >= 30 ? 'official' : (score >= 12 ? 'verified_secondary' : 'secondary');
    return { score, tier, host };
  } catch (e) {
    return { score: -10, tier: 'secondary', host: '' };
  }
}

async function searchBrave(query) {
  if (!process.env.BRAVE_SEARCH_API_KEY) return [];
  const r = await fetch(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=6`, {
    headers: { 'X-Subscription-Token': process.env.BRAVE_SEARCH_API_KEY, Accept: 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT)
  });
  if (!r.ok) return [];
  const j = await r.json();
  return (j.web?.results || []).map(x => ({ title: x.title || '', url: x.url || '', snippet: x.description || '', provider: 'brave' }));
}

async function searchSerper(query) {
  if (!process.env.SERPER_API_KEY) return [];
  const r = await fetch('https://google.serper.dev/search', {
    method: 'POST',
    headers: { 'X-API-KEY': process.env.SERPER_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ q: query, num: 6 }),
    signal: AbortSignal.timeout(TIMEOUT)
  });
  if (!r.ok) return [];
  const j = await r.json();
  return (j.organic || []).map(x => ({ title: x.title || '', url: x.link || '', snippet: x.snippet || '', provider: 'serper' }));
}

async function searchBing(query) {
  if (!process.env.BING_SEARCH_API_KEY) return [];
  const r = await fetch(`https://api.bing.microsoft.com/v7.0/search?q=${encodeURIComponent(query)}&count=6`, {
    headers: { 'Ocp-Apim-Subscription-Key': process.env.BING_SEARCH_API_KEY },
    signal: AbortSignal.timeout(TIMEOUT)
  });
  if (!r.ok) return [];
  const j = await r.json();
  return (j.webPages?.value || []).map(x => ({ title: x.name || '', url: x.url || '', snippet: x.snippet || '', provider: 'bing' }));
}

async function searchSearxng(query) {
  const base = String(process.env.SEARXNG_URL || '').trim().replace(/\/+$/, '');
  if (!base || !/^https?:\/\//i.test(base)) return [];
  const r = await fetch(`${base}/search?q=${encodeURIComponent(query)}&format=json&language=en`, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT)
  });
  if (!r.ok) throw new Error(`searxng_${r.status}`);
  const j = await r.json();
  return (j.results || []).slice(0, 6).map(x => ({ title: x.title || '', url: x.url || '', snippet: x.content || '', provider: 'searxng' }));
}

async function searchOpenSources(query) {
  const out = [];
  const [gh, wiki, ddg, hn] = await Promise.all([
    fetch(`https://api.github.com/search/repositories?q=${encodeURIComponent(query)}&per_page=3`, {
      headers: { Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(TIMEOUT)
    }).then(r => (r.ok ? r.json() : null)).catch(() => null),
    fetch(`https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&origin=*&srlimit=3&srsearch=${encodeURIComponent(query)}`, {
      signal: AbortSignal.timeout(TIMEOUT)
    }).then(r => (r.ok ? r.json() : null)).catch(() => null),
    fetch(`https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`, {
      signal: AbortSignal.timeout(TIMEOUT)
    }).then(r => (r.ok ? r.json() : null)).catch(() => null),
    fetch(`https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(query)}&tags=story&hitsPerPage=3`, {
      signal: AbortSignal.timeout(TIMEOUT)
    }).then(r => (r.ok ? r.json() : null)).catch(() => null)
  ]);

  if (gh && Array.isArray(gh.items)) {
    gh.items.forEach(item => {
      if (item.homepage && /^https?:\/\//i.test(item.homepage)) {
        out.push({ title: `${item.full_name} (Official Site)`, url: item.homepage, snippet: item.description || '', provider: 'github_homepage' });
      }
      if (item.html_url) {
        out.push({ title: item.full_name, url: item.html_url, snippet: item.description || '', provider: 'github' });
      }
    });
  }
  if (wiki && wiki.query && Array.isArray(wiki.query.search)) {
    wiki.query.search.slice(0, 2).forEach(s => {
      out.push({
        title: s.title,
        url: `https://en.wikipedia.org/wiki/${encodeURIComponent(String(s.title || '').replace(/\s+/g, '_'))}`,
        snippet: String(s.snippet || '').replace(/<[^>]+>/g, ''),
        provider: 'wikipedia'
      });
    });
  }
  if (ddg && ddg.AbstractURL && /^https?:\/\//i.test(ddg.AbstractURL)) {
    out.push({
      title: ddg.Heading || ddg.AbstractSource || 'Reference',
      url: ddg.AbstractURL,
      snippet: String(ddg.AbstractText || '').slice(0, 240),
      provider: 'duckduckgo'
    });
  }
  if (hn && Array.isArray(hn.hits)) {
    hn.hits.forEach(h => {
      if (h && h.url && /^https?:\/\//i.test(h.url)) {
        out.push({ title: h.title || 'Discussion', url: h.url, snippet: h.title || '', provider: 'hn_algolia' });
      }
    });
  }
  return out;
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', ORIGIN);
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'POST only' });

  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0] || 'anon';
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter(t => now - t < 600000);
  if (recent.length >= 30) return res.status(429).json({ ok: false, error: 'rate_limited' });
  hits.set(ip, [...recent, now]);

  const rawQuery = String((req.body && req.body.query) || '').trim();
  const bypassCache = Boolean(req.body && req.body.bypassCache);
  const query = CogniCore.redactSecrets(rawQuery).text.slice(0, 300);
  if (!query) return res.status(400).json({ ok: false, error: 'Missing query' });

  const cacheKey = query.toLowerCase();
  const cachedEntry = !bypassCache ? searchCache.get(cacheKey) : null;
  if (cachedEntry && now - cachedEntry.ts < 120000) {
    return res.status(200).json({
      ok: true,
      query,
      results: cachedEntry.results,
      cached: true,
      cachedAgeSec: Math.round((now - cachedEntry.ts) / 1000),
      providerHealth: { cached: 'hit' },
      partialFailures: []
    });
  }

  const qTokens = CogniCore.extractTopicKeywords(query);
  const providerRuns = await Promise.all([
    process.env.BRAVE_SEARCH_API_KEY ? runWithRetryAndBreaker('brave', () => searchBrave(query)) : Promise.resolve({ provider: 'brave', ok: true, skipped: true, results: [] }),
    process.env.SERPER_API_KEY ? runWithRetryAndBreaker('serper', () => searchSerper(query)) : Promise.resolve({ provider: 'serper', ok: true, skipped: true, results: [] }),
    process.env.BING_SEARCH_API_KEY ? runWithRetryAndBreaker('bing', () => searchBing(query)) : Promise.resolve({ provider: 'bing', ok: true, skipped: true, results: [] }),
    process.env.SEARXNG_URL ? runWithRetryAndBreaker('searxng', () => searchSearxng(query)) : Promise.resolve({ provider: 'searxng', ok: true, skipped: true, results: [] }),
    runWithRetryAndBreaker('open_sources', () => searchOpenSources(query), 1)
  ]);

  const providerHealth = {};
  const partialFailures = [];
  providerRuns.forEach(run => {
    if (run.skipped) return;
    providerHealth[run.provider] = run.ok ? 'ok' : `failed:${run.reason || 'error'}`;
    if (!run.ok) partialFailures.push(run.provider);
  });

  const combined = providerRuns.flatMap(r => r.results || []);
  const seenHost = new Set();
  const ranked = [];
  combined.forEach(item => {
    if (!item || !/^https?:\/\//i.test(item.url || '')) return;
    const auth = scoreAuthorityTier(item.url, qTokens);
    if (!auth.host || seenHost.has(auth.host)) return;
    seenHost.add(auth.host);
    ranked.push({
      title: String(item.title || auth.host).slice(0, 120),
      url: item.url,
      snippet: String(item.snippet || '').slice(0, 280),
      sourceTier: auth.tier,
      authorityScore: auth.score,
      provider: item.provider || 'open'
    });
  });
  ranked.sort((a, b) => b.authorityScore - a.authorityScore);
  const limit = Math.min(8, Math.max(1, Number((req.body && req.body.limit) || 5)));
  const finalResults = ranked.slice(0, limit);

  if (finalResults.length > 0) {
    searchCache.set(cacheKey, { ts: now, results: finalResults });
  } else if (cachedEntry) {
    return res.status(200).json({
      ok: true,
      query,
      results: cachedEntry.results,
      cached: true,
      staleFallback: true,
      cachedAgeSec: Math.round((now - cachedEntry.ts) / 1000),
      providerHealth,
      partialFailures
    });
  }

  return res.status(200).json({
    ok: true,
    query,
    results: finalResults,
    cached: false,
    cachedAgeSec: 0,
    providerHealth,
    partialFailures
  });
};
