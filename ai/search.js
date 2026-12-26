// Backend Web Search & Official Authoritative Discovery Endpoint: POST /api/search
// Supports optional environment keys securely (never exposed to browser):
//   BRAVE_SEARCH_API_KEY, SERPER_API_KEY, BING_SEARCH_API_KEY, SEARXNG_URL (free self-hosted SearXNG)
// Zero-key, zero-CAPTCHA authoritative free providers verified HTTP 200 OK:
//   - Official AI & Tech RSS/Atom feeds (OpenAI, Google DeepMind, Google AI, Hugging Face, NVIDIA,
//     MIT Technology Review, TechCrunch AI, The Verge AI, Ars Technica AI)
//   - arXiv Atom API (date-sorted submittedDate)
//   - Hacker News Algolia search_by_date (recent tech stories)
//   - OpenAlex Institutions API (free, zero-key official college/university/research-org homepages)
//   - Wikidata API (free, zero-key P856 official website lookup)
//   - DuckDuckGo HTML organic results (zero-key; immediately aborts if CAPTCHA/challenge shown)
//   - Wikipedia (strict topic relevance only, filler words stripped)
//   - GitHub repos (ONLY for code/repo/library/framework/open-source queries)
// Strict SSRF check, self-host rejection, circuit breakers, host diversity & canonical dedup.

const CogniCore = require('./cogni-core.js');

const ORIGIN = process.env.ALLOWED_ORIGIN || '*';
const TIMEOUT = 6800;
const FEED_CACHE_MS = 10 * 60 * 1000;
const hits = new Map();
const searchCache = new Map();
const feedCache = new Map(); // feedUrl -> { ts, items }
const breakerState = new Map(); // provider -> { failures, openUntil, lastError }

const AUTHORITATIVE_AI_FEEDS = [
  { id: 'openai', publisher: 'OpenAI', url: 'https://openai.com/news/rss.xml', boost: 34, tier: 'official' },
  { id: 'deepmind', publisher: 'Google DeepMind', url: 'https://deepmind.google/blog/rss.xml', boost: 34, tier: 'official' },
  { id: 'microsoft', publisher: 'Microsoft Azure Blog', url: 'https://azure.microsoft.com/en-us/blog/feed/', boost: 32, tier: 'official' },
  { id: 'huggingface', publisher: 'Hugging Face', url: 'https://huggingface.co/blog/feed.xml', boost: 32, tier: 'official' },
  { id: 'nvidia', publisher: 'NVIDIA Blog', url: 'https://blogs.nvidia.com/feed/', boost: 30, tier: 'official' },
  { id: 'mit_tech', publisher: 'MIT Technology Review', url: 'https://www.technologyreview.com/topic/artificial-intelligence/feed', boost: 32, tier: 'verified_secondary' },
  { id: 'google_ai', publisher: 'Google AI Blog', url: 'https://blog.google/technology/ai/rss/', boost: 26, tier: 'official' },
  { id: 'arstechnica', publisher: 'Ars Technica', url: 'https://arstechnica.com/ai/feed/', boost: 22, tier: 'verified_secondary' },
  { id: 'techcrunch', publisher: 'TechCrunch', url: 'https://techcrunch.com/category/artificial-intelligence/feed/', boost: 20, tier: 'verified_secondary' },
  { id: 'verge', publisher: 'The Verge', url: 'https://www.theverge.com/rss/ai-artificial-intelligence/index.xml', boost: 18, tier: 'verified_secondary' },
];

async function searchAnthropicNews(query, fetchFn = fetch, parentSignal = null) {
  if (!AI_FEED_DOMAIN_RE.test(query) && !/\banthropic|claude\b/i.test(query)) return [];
  const cached = feedCache.get('https://www.anthropic.com/news');
  if (cached && Date.now() - cached.ts < FEED_CACHE_MS) return cached.items;
  try {
    const sig = parentSignal ? AbortSignal.any([AbortSignal.timeout(TIMEOUT), parentSignal]) : AbortSignal.timeout(TIMEOUT);
    const r = await fetchFn('https://www.anthropic.com/news', {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; CogniSphereAI-Research/1.0)', Accept: 'text/html' },
      signal: sig,
    });
    if (!r.ok) return [];
    const html = await r.text();
    const paths = Array.from(new Set(html.match(/\/news\/[a-z0-9-]+/gi) || []))
      .filter(p => !/^\/news\/(?:announcements|policy|features|safeguards|research|press)$/i.test(p))
      .filter(p => /claude|constitution|agent|safety|safeguard|model|opus|sonnet|hardware|alignment/i.test(p));
    const items = paths.slice(0, 3).map(p => ({
      title: p.replace(/^\/news\//, '').replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase()),
      url: `https://www.anthropic.com${p}`,
      publisher: 'Anthropic',
      publishedTime: '',
      snippet: 'Official Anthropic announcement on Claude models, agents, safety, or standards.',
      provider: 'news:anthropic',
      feedBoost: 34,
      feedTier: 'official',
      relScore: 28,
    }));
    if (items.length) feedCache.set('https://www.anthropic.com/news', { ts: Date.now(), items });
    return items;
  } catch {
    return [];
  }
}

const SELF_HOST_RE = /(?:^|\.)(?:cognisphere|localhost|127\.0\.0\.1|0\.0\.0\.0)$/i;

function decodeXmlEntities(s) {
  return String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;|&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n);
      return Number.isFinite(code) && code > 0 && code < 1114112 ? String.fromCodePoint(code) : ' ';
    });
}

function stripTags(s) {
  return decodeXmlEntities(s).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function normalizeIsoDate(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const isoM = s.match(/(\d{4}-\d{2}-\d{2})/);
  if (isoM) return isoM[1];
  const d = new Date(s);
  if (!Number.isNaN(d.getTime()) && d.getUTCFullYear() >= 1995 && d.getUTCFullYear() <= 2035) {
    return d.toISOString().slice(0, 10);
  }
  return '';
}

function isSelfOrUnsafeUrl(urlStr) {
  if (!urlStr || !CogniCore.isSafePublicUrl(urlStr)) return true;
  try {
    const h = new URL(urlStr).hostname.toLowerCase().replace(/^www\./, '');
    if (SELF_HOST_RE.test(h)) return true;
    return false;
  } catch {
    return true;
  }
}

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
        const delay = 200 * Math.pow(2, attempt) + Math.floor(Math.random() * 100);
        await new Promise(r => setTimeout(r, delay));
      }
    }
  }
  recordProviderFailure(provider, lastErr);
  return { provider, ok: false, reason: lastErr, results: [] };
}

function scoreAuthorityTier(urlStr, queryTokens = []) {
  try {
    const u = new URL(String(urlStr || '').trim());
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const fullLow = u.href.toLowerCase();
    if (SELF_HOST_RE.test(host)) return { score: -100, tier: 'blocked', host };
    let score = 0;
    if (/\.(?:gov|gov\.in|edu|edu\.in|ac\.in)$/i.test(host)) score += 35;
    if (/^(?:openai\.com|deepmind\.google|blog\.google|anthropic\.com|huggingface\.co|blogs\.nvidia\.com|ai\.meta\.com|research\.google|microsoft\.com|arxiv\.org|nature\.com|science\.org|docs\.python\.org|python\.org|nodejs\.org|react\.dev|developer\.mozilla\.org|srkrec\.edu\.in|srkrec\.ac\.in|srkrcodingclub\.in|srkrexams\.in)$/.test(host)) {
      score += 40;
    }
    if (/^(?:technologyreview\.com|arstechnica\.com|techcrunch\.com|theverge\.com|reuters\.com|apnews\.com|bbc\.com|ieee\.org|spectrum\.ieee\.org|acm\.org|dl\.acm\.org|mit\.edu|stanford\.edu|berkeley\.edu|hai\.stanford\.edu)$/.test(host)) {
      score += 28;
    }
    if (/^(?:github\.com|en\.wikipedia\.org)$/.test(host)) score += 10;
    if (/\b(?:shiksha|collegedunia|careers360|quora|reddit|medium\.com|pinterest|youtube\.com|x\.com|twitter\.com|linkedin\.com)\b/i.test(host)) score -= 12;
    queryTokens.forEach(t => {
      if (t.length < 3) return;
      if (host.includes(t)) score += 10;
      else if (fullLow.includes(t)) score += 4;
    });
    const tier = score >= 32 ? 'official' : (score >= 16 ? 'verified_secondary' : 'secondary');
    return { score, tier, host };
  } catch {
    return { score: -100, tier: 'blocked', host: '' };
  }
}

function parseRssOrAtomFeed(xmlText, feedMeta) {
  const xml = String(xmlText || '');
  const items = [];
  // RSS <item> blocks
  const rssBlocks = xml.match(/<item\b[^>]*>[\s\S]*?<\/item>/gi) || [];
  for (const blk of rssBlocks.slice(0, 18)) {
    const titleM = blk.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const linkM = blk.match(/<link[^>]*>([\s\S]*?)<\/link>/i) || blk.match(/<guid[^>]*isPermaLink=["']true["'][^>]*>([\s\S]*?)<\/guid>/i);
    const dateM = blk.match(/<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i) || blk.match(/<dc:date[^>]*>([\s\S]*?)<\/dc:date>/i) || blk.match(/<published[^>]*>([\s\S]*?)<\/published>/i);
    const descM = blk.match(/<description[^>]*>([\s\S]*?)<\/description>/i) || blk.match(/<content:encoded[^>]*>([\s\S]*?)<\/content:encoded>/i);
    const url = decodeXmlEntities(linkM ? linkM[1] : '').trim();
    if (isSelfOrUnsafeUrl(url)) continue;
    const title = stripTags(titleM ? titleM[1] : '').slice(0, 160);
    if (!title) continue;
    items.push({
      title,
      url,
      publisher: feedMeta.publisher,
      publishedTime: normalizeIsoDate(dateM ? stripTags(dateM[1]) : ''),
      snippet: stripTags(descM ? descM[1] : '').slice(0, 320),
      provider: `rss:${feedMeta.id}`,
      feedBoost: feedMeta.boost,
      feedTier: feedMeta.tier,
    });
  }
  if (items.length) return items;

  // Atom <entry> blocks
  const atomBlocks = xml.match(/<entry\b[^>]*>[\s\S]*?<\/entry>/gi) || [];
  for (const blk of atomBlocks.slice(0, 18)) {
    const titleM = blk.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const linkAltM = blk.match(/<link[^>]+rel=["']alternate["'][^>]+href=["']([^"']+)["']/i)
      || blk.match(/<link[^>]+href=["']([^"']+)["']/i);
    const dateM = blk.match(/<published[^>]*>([\s\S]*?)<\/published>/i) || blk.match(/<updated[^>]*>([\s\S]*?)<\/updated>/i);
    const sumM = blk.match(/<summary[^>]*>([\s\S]*?)<\/summary>/i) || blk.match(/<content[^>]*>([\s\S]*?)<\/content>/i);
    const url = decodeXmlEntities(linkAltM ? linkAltM[1] : '').trim();
    if (isSelfOrUnsafeUrl(url)) continue;
    const title = stripTags(titleM ? titleM[1] : '').slice(0, 160);
    if (!title) continue;
    items.push({
      title,
      url,
      publisher: feedMeta.publisher,
      publishedTime: normalizeIsoDate(dateM ? stripTags(dateM[1]) : ''),
      snippet: stripTags(sumM ? sumM[1] : '').slice(0, 320),
      provider: `atom:${feedMeta.id}`,
      feedBoost: feedMeta.boost,
      feedTier: feedMeta.tier,
    });
  }
  return items;
}

async function fetchFeedItemsCached(feedMeta, fetchFn = fetch, parentSignal = null) {
  const cached = feedCache.get(feedMeta.url);
  if (cached && Date.now() - cached.ts < FEED_CACHE_MS) return cached.items;
  const sig = parentSignal ? AbortSignal.any([AbortSignal.timeout(TIMEOUT), parentSignal]) : AbortSignal.timeout(TIMEOUT);
  const r = await fetchFn(feedMeta.url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; CogniSphereAI-Research/1.0)',
      Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
    },
    signal: sig,
  });
  if (!r.ok) return [];
  const xml = await r.text();
  const parsed = parseRssOrAtomFeed(xml, feedMeta);
  if (parsed.length) feedCache.set(feedMeta.url, { ts: Date.now(), items: parsed });
  return parsed;
}

const AI_FEED_DOMAIN_RE = /\b(?:ai|artificial\s+intelligence|machine\s+learning|llm|large\s+language|deep\s+learning|generative|openai|deepmind|anthropic|gemini|gpt|claude|reasoning\s+model|multimodal|agentic|ai\s+agent|coding\s+model|open[- ]source\s+model|hugging\s*face|nvidia|transformer|diffusion|neural|safety|alignment|evaluation|benchmark|edge\s+ai|inference|quantization|robotics)\b/i;
const AI_NOISE_RE = /\b(?:podcast|subscribe|newsletter|video|webinar|job|career|hiring|sponsored|advertisement|promo|discount|deals?|shop|buy now|ticket|summit pass)\b/i;

async function searchAuthoritativeFeeds(query, fetchFn = fetch, parentSignal = null) {
  if (!AI_FEED_DOMAIN_RE.test(query)) return [];
  const qTokens = CogniCore.extractTopicKeywords(query).filter(t => t.length >= 3 && !/^(?:latest|recent|developments?|reliable|websites?|explore|sub|pages?|compare|information|prepare|structured|report|source|links?|artificial|intelligence)$/.test(t));
  const aiGeneric = /\b(?:latest|recent|developments?|advances?|trends?|news|updates?|state\s+of)\b/i.test(query);

  const settled = await Promise.allSettled(
    AUTHORITATIVE_AI_FEEDS.map(fm => fetchFeedItemsCached(fm, fetchFn, parentSignal))
  );
  const all = [];
  settled.forEach((s, idx) => {
    if (s.status !== 'fulfilled' || !Array.isArray(s.value)) return;
    const fm = AUTHORITATIVE_AI_FEEDS[idx];
    const candidates = [];
    for (const item of s.value) {
      if (AI_NOISE_RE.test(item.title)) continue;
      const hay = `${item.title} ${item.snippet}`.toLowerCase();
      let rel = 0;
      if (qTokens.length) {
        qTokens.forEach(t => { if (hay.includes(t)) rel += 12; });
      }
      // Bonus for core AI development topics when user asks broadly about latest AI developments
      if (aiGeneric) {
        if (/\b(?:reasoning|multimodal|agent|agentic|coding|code|open[- ]source|open[- ]weight|efficiency|edge|safety|evaluation|benchmark|model|gemini|gpt|claude|llama|mistral|qwen|deepseek|release|research|launch|introducing|announcing|training|inference)\b/i.test(hay)) {
          rel += 16;
        }
      }
      // Recency bonus (real dates only!)
      if (item.publishedTime) {
        const ageDays = Math.max(0, (Date.now() - new Date(item.publishedTime).getTime()) / 86400000);
        if (Number.isFinite(ageDays)) {
          if (ageDays <= 14) rel += 18;
          else if (ageDays <= 45) rel += 12;
          else if (ageDays <= 120) rel += 6;
        }
      }
      if (rel > 0 || aiGeneric) {
        candidates.push({ ...item, relScore: rel + (fm.boost || 0) });
      }
    }
    candidates.sort((a, b) => (b.relScore - a.relScore) || (b.publishedTime || '').localeCompare(a.publishedTime || ''));
    // Take top 2 per feed so diversity is preserved across publishers
    all.push(...candidates.slice(0, 2));
  });
  return all;
}

async function searchArxiv(query, limit = 3, fetchFn = fetch, parentSignal = null) {
  const isTechOrSci = /\b(?:ai|artificial\s+intelligence|machine\s+learning|llm|reasoning|multimodal|agentic|neural|transformer|quantum|physics|math|algorithm|robotics|nlp|vision|deep\s+learning|safety|evaluation|benchmark|open[- ]source|coding|model|research|paper)\b/i.test(query);
  if (!isTechOrSci) return [];
  const searchExpr = AI_FEED_DOMAIN_RE.test(query)
    ? 'cat:cs.AI+OR+cat:cs.CL+OR+cat:cs.LG'
    : `all:${encodeURIComponent(query)}`;
  const sig = parentSignal ? AbortSignal.any([AbortSignal.timeout(TIMEOUT), parentSignal]) : AbortSignal.timeout(TIMEOUT);
  const r = await fetchFn(`https://export.arxiv.org/api/query?search_query=${searchExpr}&start=0&max_results=${limit}&sortBy=submittedDate&sortOrder=descending`, { signal: sig });
  if (!r.ok) return [];
  const xml = await r.text();
  const entries = xml.split('<entry>').slice(1);
  const out = [];
  for (const entry of entries) {
    const tM = entry.match(/<title>([\s\S]*?)<\/title>/i);
    const idM = entry.match(/<id>([\s\S]*?)<\/id>/i);
    const pubM = entry.match(/<published>([\s\S]*?)<\/published>/i);
    const sumM = entry.match(/<summary>([\s\S]*?)<\/summary>/i);
    const rawUrl = decodeXmlEntities(idM ? idM[1] : '').trim();
    const url = rawUrl.replace(/^http:\/\/arxiv\.org\//i, 'https://arxiv.org/');
    if (isSelfOrUnsafeUrl(url)) continue;
    out.push({
      title: stripTags(tM ? tM[1] : 'arXiv Preprint').slice(0, 160),
      url,
      publisher: 'arXiv',
      publishedTime: normalizeIsoDate(pubM ? pubM[1] : ''),
      snippet: stripTags(sumM ? sumM[1] : '').slice(0, 320),
      provider: 'arxiv',
      feedBoost: 30,
      feedTier: 'official',
    });
  }
  return out;
}

async function searchBrave(query, fetchFn = fetch, parentSignal = null) {
  if (!process.env.BRAVE_SEARCH_API_KEY) return [];
  const sig = parentSignal ? AbortSignal.any([AbortSignal.timeout(TIMEOUT), parentSignal]) : AbortSignal.timeout(TIMEOUT);
  const r = await fetchFn(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=6`, {
    headers: { 'X-Subscription-Token': process.env.BRAVE_SEARCH_API_KEY, Accept: 'application/json' },
    signal: sig,
  });
  if (!r.ok) return [];
  const j = await r.json();
  return (j.web?.results || []).map(x => ({
    title: x.title || '',
    url: x.url || '',
    snippet: x.description || '',
    publishedTime: normalizeIsoDate(x.age || x.page_age || ''),
    provider: 'brave',
  }));
}

async function searchSerper(query, fetchFn = fetch, parentSignal = null) {
  if (!process.env.SERPER_API_KEY) return [];
  const sig = parentSignal ? AbortSignal.any([AbortSignal.timeout(TIMEOUT), parentSignal]) : AbortSignal.timeout(TIMEOUT);
  const r = await fetchFn('https://google.serper.dev/search', {
    method: 'POST',
    headers: { 'X-API-KEY': process.env.SERPER_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ q: query, num: 6 }),
    signal: sig,
  });
  if (!r.ok) return [];
  const j = await r.json();
  return (j.organic || []).map(x => ({
    title: x.title || '',
    url: x.link || '',
    snippet: x.snippet || '',
    publishedTime: normalizeIsoDate(x.date || ''),
    provider: 'serper',
  }));
}

async function searchBing(query, fetchFn = fetch, parentSignal = null) {
  if (!process.env.BING_SEARCH_API_KEY) return [];
  const sig = parentSignal ? AbortSignal.any([AbortSignal.timeout(TIMEOUT), parentSignal]) : AbortSignal.timeout(TIMEOUT);
  const r = await fetchFn(`https://api.bing.microsoft.com/v7.0/search?q=${encodeURIComponent(query)}&count=6`, {
    headers: { 'Ocp-Apim-Subscription-Key': process.env.BING_SEARCH_API_KEY },
    signal: sig,
  });
  if (!r.ok) return [];
  const j = await r.json();
  return (j.webPages?.value || []).map(x => ({
    title: x.name || '',
    url: x.url || '',
    snippet: x.snippet || '',
    publishedTime: normalizeIsoDate(x.dateLastCrawled || ''),
    provider: 'bing',
  }));
}

async function searchSearxng(query, fetchFn = fetch, parentSignal = null) {
  const base = String(process.env.SEARXNG_URL || '').trim().replace(/\/+$/, '');
  if (!base || !/^https?:\/\//i.test(base)) return [];
  const sig = parentSignal ? AbortSignal.any([AbortSignal.timeout(TIMEOUT), parentSignal]) : AbortSignal.timeout(TIMEOUT);
  const r = await fetchFn(`${base}/search?q=${encodeURIComponent(query)}&format=json&language=en`, {
    headers: { Accept: 'application/json' },
    signal: sig,
  });
  if (!r.ok) throw new Error(`searxng_${r.status}`);
  const j = await r.json();
  return (j.results || []).slice(0, 6).map(x => ({
    title: x.title || '',
    url: x.url || '',
    snippet: x.content || '',
    publishedTime: normalizeIsoDate(x.publishedDate || ''),
    provider: 'searxng',
  }));
}

const ENTITY_FILLER_RE = /^(?:about|official|website|websites|webpage|site|sites|url|urls|link|links|portal|homepage|home|info|information|details|detail|page|pages|tell|give|find|show|open|visit|check|please|need|want|know|what|which|where|reliable|explore|compare|report|latest|recent|structured|prepare|search)$/;
const WIKI_UA = 'CogniSphereAI/1.0 (https://github.com/kummithaabhiramreddy/Cognisphere.ai)';
const DDG_BLOCK_RE = /anomaly-modal|cc=botnet|captcha-form|verify you are human|challenge-form/i;

function extractEntityQuery(query) {
  const cleaned = String(query || '')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[^\p{L}\p{N}\s.&'-]/gu, ' ')
    .split(/\s+/)
    .map(w => w.trim())
    .filter(Boolean)
    .filter(w => {
      const low = w.toLowerCase().replace(/^['".-]+|['".-]+$/g, '');
      if (!low || low.length < 2) return false;
      if (ENTITY_FILLER_RE.test(low)) return false;
      if (/^(?:the|and|for|with|from|this|that|into|your|our|are|can|you|has|have)$/.test(low)) return false;
      return true;
    });
  return cleaned.slice(0, 6).join(' ').trim();
}

function getEntityTokens(entityQuery) {
  return String(entityQuery || '')
    .toLowerCase()
    .split(/\s+/)
    .map(t => t.replace(/[^a-z0-9]/g, ''))
    .filter(t => t.length >= 2 && !ENTITY_FILLER_RE.test(t));
}

async function searchDuckDuckGoHtml(query, fetchFn = fetch, parentSignal = null) {
  const q = String(query || '').trim();
  if (!q) return [];
  const sig = parentSignal ? AbortSignal.any([AbortSignal.timeout(TIMEOUT), parentSignal]) : AbortSignal.timeout(TIMEOUT);
  const r = await fetchFn(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
    },
    signal: sig,
  });
  if (!r.ok) return [];
  const html = await r.text();
  // Never attempt to bypass CAPTCHAs or anti-bot challenges
  if (!html || DDG_BLOCK_RE.test(html)) return [];
  const chunks = html.split(/class=["']result\s+results_links/i).slice(1);
  const items = [];
  for (const chunk of chunks.slice(0, 10)) {
    const aM = chunk.match(/<a[^>]+class=["']result__a["'][^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i);
    if (!aM) continue;
    let url = decodeXmlEntities(aM[1]).trim();
    if (url.startsWith('//')) url = `https:${url}`;
    if (/duckduckgo\.com\/y\.js/i.test(url)) continue;
    try {
      const u = new URL(url);
      const uddg = u.searchParams.get('uddg');
      if (uddg) url = uddg;
    } catch {
      continue;
    }
    if (isSelfOrUnsafeUrl(url)) continue;
    const title = stripTags(aM[2]).slice(0, 150);
    if (!title) continue;
    const snipM = chunk.match(/class=["']result__snippet["'][^>]*>([\s\S]*?)<\/(?:a|div)>/i);
    const snippet = snipM ? stripTags(snipM[1]).slice(0, 300) : '';
    items.push({
      title,
      url,
      snippet,
      provider: 'web_ddg',
      relScore: 16,
    });
  }
  return items;
}

async function searchOpenAlexInstitutions(query, fetchFn = fetch, parentSignal = null) {
  const low = String(query || '').toLowerCase();
  const isInstitutionQuery = /\b(?:college|university|institute|school|academy|polytechnic|campus|iit|nit|iiit|bits|edu|official|website|portal)\b/i.test(low);
  if (!isInstitutionQuery) return [];
  const entityQ = extractEntityQuery(query);
  const entityTokens = getEntityTokens(entityQ).filter(t => t.length >= 2);
  if (!entityQ || !entityTokens.length) return [];
  const sig = parentSignal ? AbortSignal.any([AbortSignal.timeout(TIMEOUT), parentSignal]) : AbortSignal.timeout(TIMEOUT);
  const r = await fetchFn(`https://api.openalex.org/institutions?search=${encodeURIComponent(entityQ)}&per-page=4`, {
    headers: { 'User-Agent': WIKI_UA, Accept: 'application/json' },
    signal: sig,
  });
  if (!r.ok) return [];
  const j = await r.json();
  const out = [];
  const coreTokens = entityTokens.filter(t => !/^(?:college|university|institute|school|academy|engineering|technology)$/.test(t));
  const checkTokens = coreTokens.length ? coreTokens : entityTokens;
  for (const inst of (j && Array.isArray(j.results) ? j.results : [])) {
    const homepage = String(inst && inst.homepage_url || '').trim();
    if (!homepage || isSelfOrUnsafeUrl(homepage)) continue;
    const name = String(inst.display_name || '').trim();
    const acronyms = Array.isArray(inst.display_name_acronyms) ? inst.display_name_acronyms.map(a => String(a).toLowerCase()) : [];
    const hay = `${name} ${acronyms.join(' ')} ${homepage}`.toLowerCase();
    const matched = checkTokens.some(tk => hay.includes(tk));
    if (!matched) continue;
    const geo = [inst.geo && inst.geo.city, inst.country_code].filter(Boolean).join(', ');
    out.push({
      title: `${name} — Official Website`,
      url: homepage,
      publisher: name,
      snippet: `${name}${geo ? ` (${geo})` : ''}${inst.type ? ` · ${inst.type}` : ''}. Verified institution record via OpenAlex.`,
      provider: 'openalex_institutions',
      feedBoost: 30,
      feedTier: 'official',
      relScore: 28,
    });
  }
  return out;
}

async function searchWikidataOfficialSite(query, fetchFn = fetch, parentSignal = null) {
  const low = String(query || '').toLowerCase();
  if (/\b(?:latest|breaking|today|news|this\s+week|this\s+month)\b/i.test(low)) return [];
  const entityQ = extractEntityQuery(query);
  const entityTokens = getEntityTokens(entityQ).filter(t => t.length >= 2);
  if (!entityQ || !entityTokens.length || entityTokens.length > 5) return [];
  const sig = parentSignal ? AbortSignal.any([AbortSignal.timeout(TIMEOUT), parentSignal]) : AbortSignal.timeout(TIMEOUT);
  const r = await fetchFn(`https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(entityQ)}&language=en&format=json&limit=3`, {
    headers: { 'User-Agent': WIKI_UA, Accept: 'application/json' },
    signal: sig,
  });
  if (!r.ok) return [];
  const j = await r.json();
  const hitsList = (j && Array.isArray(j.search) ? j.search : []).slice(0, 2);
  if (!hitsList.length) return [];
  const ids = hitsList.map(h => h.id).filter(Boolean).join('|');
  if (!ids) return [];
  const r2 = await fetchFn(`https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${encodeURIComponent(ids)}&props=claims&format=json`, {
    headers: { 'User-Agent': WIKI_UA, Accept: 'application/json' },
    signal: sig,
  });
  if (!r2.ok) return [];
  const j2 = await r2.json();
  const entities = (j2 && j2.entities) || {};
  const out = [];
  for (const h of hitsList) {
    const ent = entities[h.id];
    const p856 = ent && ent.claims && Array.isArray(ent.claims.P856) ? ent.claims.P856 : [];
    const labelLow = `${h.label || ''} ${h.description || ''}`.toLowerCase();
    const coreTokens = entityTokens.filter(t => !/^(?:college|university|institute|school|academy|engineering|technology)$/.test(t));
    const checkTokens = coreTokens.length ? coreTokens : entityTokens;
    if (!checkTokens.some(tk => labelLow.includes(tk))) continue;
    for (const claim of p856.slice(0, 1)) {
      const siteUrl = claim && claim.mainsnak && claim.mainsnak.datavalue && claim.mainsnak.datavalue.value;
      if (typeof siteUrl !== 'string' || isSelfOrUnsafeUrl(siteUrl)) continue;
      out.push({
        title: `${h.label || entityQ} — Official Website`,
        url: siteUrl.trim(),
        publisher: h.label || entityQ,
        snippet: `${h.description || h.label || entityQ}. Official website from Wikidata (${h.id}).`,
        provider: 'wikidata',
        feedBoost: 24,
        feedTier: 'official',
        relScore: 20,
      });
    }
  }
  return out;
}

async function searchOpenSources(query, fetchFn = fetch, parentSignal = null) {
  const out = [];
  const low = String(query || '').toLowerCase();
  const wantsRepo = /\b(github|repo|repository|library|framework|package|sdk|cli|npm|pip|source\s+code|open[- ]source\s+(?:tool|repo|project|framework))\b/i.test(low);
  const sig = (ms = TIMEOUT) => parentSignal ? AbortSignal.any([AbortSignal.timeout(ms), parentSignal]) : AbortSignal.timeout(ms);
  const entityQ = extractEntityQuery(query);
  const qTokens = getEntityTokens(entityQ || query).filter(t => t.length >= 3);

  const tasks = [];
  // Only query GitHub repos when user actually seeks code/repos/libraries (prevents Packt book pollution on AI news!)
  if (wantsRepo) {
    tasks.push(
      fetchFn(`https://api.github.com/search/repositories?q=${encodeURIComponent(query)}&per_page=3`, {
        headers: { Accept: 'application/vnd.github+json' },
        signal: sig(),
      }).then(r => (r.ok ? r.json() : null)).then(gh => {
        if (gh && Array.isArray(gh.items)) {
          gh.items.forEach(item => {
            if (item.homepage && !isSelfOrUnsafeUrl(item.homepage)) {
              out.push({ title: `${item.full_name} (Official Site)`, url: item.homepage, snippet: item.description || '', provider: 'github_homepage', publishedTime: normalizeIsoDate(item.pushed_at || '') });
            }
            if (item.html_url && !isSelfOrUnsafeUrl(item.html_url)) {
              out.push({ title: item.full_name, url: item.html_url, snippet: item.description || '', provider: 'github', publishedTime: normalizeIsoDate(item.pushed_at || '') });
            }
          });
        }
      }).catch(() => {})
    );
  }

  // Date-sorted Hacker News stories (recent real discussions/links, skip Show/Ask noise without URLs)
  tasks.push(
    fetchFn(`https://hn.algolia.com/api/v1/search_by_date?query=${encodeURIComponent(qTokens.slice(0, 4).join(' ') || query)}&tags=story&numericFilters=points>8&hitsPerPage=6`, {
      signal: sig(),
    }).then(r => (r.ok ? r.json() : null)).then(hn => {
      if (hn && Array.isArray(hn.hits)) {
        hn.hits.forEach(h => {
          if (!h || !h.url || isSelfOrUnsafeUrl(h.url)) return;
          if (/^(?:show|ask)\s+hn:/i.test(String(h.title || ''))) return;
          out.push({
            title: String(h.title || '').slice(0, 140),
            url: h.url,
            snippet: `Discussion (${h.points || 0} points, ${h.num_comments || 0} comments).`,
            publishedTime: normalizeIsoDate(h.created_at || ''),
            provider: 'hn_algolia',
          });
        });
      }
    }).catch(() => {})
  );

  // Wikipedia ONLY if query is NOT asking for breaking/latest news OR title actually matches core topic
  if (!/\b(?:latest|breaking|today|this\s+week|this\s+month|reliable\s+websites?)\b/i.test(low) && qTokens.length) {
    tasks.push(
      fetchFn(`https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&origin=*&srlimit=3&srsearch=${encodeURIComponent((entityQ || qTokens.slice(0, 4).join(' ')))}`, {
        headers: { 'User-Agent': WIKI_UA },
        signal: sig(),
      }).then(r => (r.ok ? r.json() : null)).then(wiki => {
        if (wiki && wiki.query && Array.isArray(wiki.query.search)) {
          const coreTokens = qTokens.filter(t => !/^(?:college|university|institute|school|engineering|technology)$/.test(t));
          const checkTokens = coreTokens.length ? coreTokens : qTokens;
          wiki.query.search.slice(0, 3).forEach(s => {
            const tLow = String(s.title || '').toLowerCase();
            if (/wikipedia|reliability of/i.test(tLow)) return;
            if (!checkTokens.some(tk => tLow.includes(tk))) return;
            out.push({
              title: s.title,
              publisher: 'Wikipedia',
              url: `https://en.wikipedia.org/wiki/${encodeURIComponent(String(s.title || '').replace(/\s+/g, '_'))}`,
              snippet: stripTags(s.snippet || '').slice(0, 240),
              provider: 'wikipedia',
            });
          });
        }
      }).catch(() => {})
    );
  }

  // DuckDuckGo Instant Answer (for direct factual/entity official links)
  tasks.push(
    fetchFn(`https://api.duckduckgo.com/?q=${encodeURIComponent(entityQ || query)}&format=json&no_html=1&skip_disambig=1`, {
      signal: sig(),
    }).then(r => (r.ok ? r.json() : null)).then(ddg => {
      if (ddg && ddg.AbstractURL && !isSelfOrUnsafeUrl(ddg.AbstractURL)) {
        out.push({
          title: ddg.Heading || ddg.AbstractSource || 'Reference',
          url: ddg.AbstractURL,
          snippet: String(ddg.AbstractText || '').slice(0, 260),
          provider: 'duckduckgo',
        });
      }
    }).catch(() => {})
  );

  await Promise.allSettled(tasks);
  return out;
}

async function searchWebInternal(rawQuery, opts = {}) {
  const fetchFn = typeof opts.fetchFn === 'function' ? opts.fetchFn : fetch;
  const parentSignal = opts.signal || null;
  const bypassCache = Boolean(opts.bypassCache);
  const disableBrowsing = Boolean(opts.disableBrowsing || String(process.env.DISABLE_WEB_BROWSING || '').toLowerCase() === 'true');
  const limit = Math.min(12, Math.max(1, Number(opts.limit || 6)));
  const query = CogniCore.redactSecrets(String(rawQuery || '').trim()).text.slice(0, 300);

  if (disableBrowsing) {
    return {
      ok: true,
      disabled: true,
      query,
      results: [],
      cached: false,
      cachedAgeSec: 0,
      providerHealth: { browsing: 'disabled' },
      partialFailures: [],
    };
  }
  if (!query) {
    return { ok: false, error: 'Missing query', results: [], providerHealth: {}, partialFailures: [] };
  }

  const now = Date.now();
  const cacheKey = `${query.toLowerCase()}::${limit}`;
  const cachedEntry = !bypassCache ? searchCache.get(cacheKey) : null;
  if (cachedEntry && now - cachedEntry.ts < 120000) {
    return {
      ok: true,
      query,
      results: cachedEntry.results,
      cached: true,
      cachedAgeSec: Math.round((now - cachedEntry.ts) / 1000),
      providerHealth: { cached: 'hit' },
      partialFailures: [],
    };
  }

  const qTokens = CogniCore.extractTopicKeywords(query);
  const coreEntityTokens = getEntityTokens(extractEntityQuery(query))
    .filter(t => t.length >= 3 && !/^(?:college|university|institute|school|academy|engineering|technology|science|arts|official|website|portal|about|latest|recent|developments?|news|updates?)$/.test(t));
  const aiGenericNews = AI_FEED_DOMAIN_RE.test(query) && /\b(?:latest|recent|developments?|advances?|trends?|news|updates?|state\s+of)\b/i.test(query);
  const providerRuns = await Promise.all([
    process.env.BRAVE_SEARCH_API_KEY ? runWithRetryAndBreaker('brave', () => searchBrave(query, fetchFn, parentSignal)) : Promise.resolve({ provider: 'brave', ok: true, skipped: true, results: [] }),
    process.env.SERPER_API_KEY ? runWithRetryAndBreaker('serper', () => searchSerper(query, fetchFn, parentSignal)) : Promise.resolve({ provider: 'serper', ok: true, skipped: true, results: [] }),
    process.env.BING_SEARCH_API_KEY ? runWithRetryAndBreaker('bing', () => searchBing(query, fetchFn, parentSignal)) : Promise.resolve({ provider: 'bing', ok: true, skipped: true, results: [] }),
    process.env.SEARXNG_URL ? runWithRetryAndBreaker('searxng', () => searchSearxng(query, fetchFn, parentSignal)) : Promise.resolve({ provider: 'searxng', ok: true, skipped: true, results: [] }),
    runWithRetryAndBreaker('authoritative_feeds', () => searchAuthoritativeFeeds(query, fetchFn, parentSignal), 0),
    runWithRetryAndBreaker('anthropic_news', () => searchAnthropicNews(query, fetchFn, parentSignal), 0),
    runWithRetryAndBreaker('arxiv', () => searchArxiv(query, 3, fetchFn, parentSignal), 0),
    runWithRetryAndBreaker('openalex_institutions', () => searchOpenAlexInstitutions(query, fetchFn, parentSignal), 0),
    runWithRetryAndBreaker('wikidata', () => searchWikidataOfficialSite(query, fetchFn, parentSignal), 0),
    aiGenericNews ? Promise.resolve({ provider: 'web_ddg', ok: true, skipped: true, results: [] }) : runWithRetryAndBreaker('web_ddg', () => searchDuckDuckGoHtml(query, fetchFn, parentSignal), 0),
    runWithRetryAndBreaker('open_sources', () => searchOpenSources(query, fetchFn, parentSignal), 1),
  ]);

  const providerHealth = {};
  const partialFailures = [];
  providerRuns.forEach(run => {
    if (run.skipped) return;
    providerHealth[run.provider] = run.ok ? `ok:${(run.results || []).length}` : `failed:${run.reason || 'error'}`;
    if (!run.ok) partialFailures.push(run.provider);
  });

  const combined = providerRuns.flatMap(r => r.results || []);
  const seenUrl = new Set();
  const scored = [];
  for (const item of combined) {
    if (!item || isSelfOrUnsafeUrl(item.url)) continue;
    const cleanUrl = String(item.url).trim().replace(/#.*$/, '');
    const canonKey = cleanUrl.toLowerCase().replace(/^https?:\/\/www\./, 'https://').replace(/\/+$/, '');
    if (seenUrl.has(canonKey)) continue;
    seenUrl.add(canonKey);

    const auth = scoreAuthorityTier(cleanUrl, qTokens);
    if (auth.tier === 'blocked' || !auth.host) continue;
    const itemHay = `${item.title || ''} ${cleanUrl} ${item.snippet || ''}`.toLowerCase();
    const isEntityOfficial = /\b(?:official|website|portal|homepage)\b/i.test(query) && coreEntityTokens.length > 0 && coreEntityTokens.length <= 3;
    const entityMatchPenalty = isEntityOfficial && !coreEntityTokens.some(tk => itemHay.includes(tk)) ? -45 : 0;
    const totalScore = auth.score + Number(item.feedBoost || 0) + Number(item.relScore || 0) + (item.publishedTime ? 8 : 0) + entityMatchPenalty;
    scored.push({
      title: String(item.title || auth.host).slice(0, 150),
      url: cleanUrl,
      publisher: item.publisher || auth.host,
      snippet: String(item.snippet || '').slice(0, 320),
      publishedTime: normalizeIsoDate(item.publishedTime || ''),
      sourceTier: item.feedTier || auth.tier,
      authorityScore: totalScore,
      host: auth.host,
      provider: item.provider || 'open',
    });
  }

  scored.sort((a, b) => (b.authorityScore - a.authorityScore) || (b.publishedTime || '').localeCompare(a.publishedTime || ''));

  // Enforce ONE per organization/host FIRST so multi-org requests (e.g. 8 orgs) achieve true diversity!
  const finalResults = [];
  const usedHosts = new Set();
  // Guarantee top representative from each explicitly requested organization when present
  const qLow = query.toLowerCase();
  const explicitOrgMatchers = [
    ['openai', /openai\.com/],
    ['deepmind', /deepmind\.google/],
    ['anthropic', /anthropic\.com/],
    ['microsoft', /microsoft\.com/],
    ['nvidia', /nvidia\.com/],
    ['hugging face', /huggingface\.co/],
    ['arxiv', /arxiv\.org/],
    ['mit technology review', /technologyreview\.com/],
  ];
  for (const [kw, hostRe] of explicitOrgMatchers) {
    if (finalResults.length >= limit) break;
    if (!qLow.includes(kw) && !AI_FEED_DOMAIN_RE.test(query)) continue;
    const match = scored.find(c => hostRe.test(c.host) && !usedHosts.has(c.host));
    if (match) {
      usedHosts.add(match.host);
      finalResults.push(match);
    }
  }
  for (const cand of scored) {
    if (finalResults.length >= limit) break;
    if (usedHosts.has(cand.host)) continue;
    usedHosts.add(cand.host);
    finalResults.push(cand);
  }
  if (finalResults.length < limit) {
    const usedUrls = new Set(finalResults.map(x => x.url));
    for (const cand of scored) {
      if (finalResults.length >= limit) break;
      if (usedUrls.has(cand.url)) continue;
      usedUrls.add(cand.url);
      finalResults.push(cand);
    }
  }

  if (finalResults.length > 0) {
    searchCache.set(cacheKey, { ts: now, results: finalResults });
  } else if (cachedEntry) {
    return {
      ok: true,
      query,
      results: cachedEntry.results,
      cached: true,
      staleFallback: true,
      cachedAgeSec: Math.round((now - cachedEntry.ts) / 1000),
      providerHealth,
      partialFailures,
    };
  }

  return {
    ok: true,
    query,
    results: finalResults,
    cached: false,
    cachedAgeSec: 0,
    providerHealth,
    partialFailures,
  };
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
  const disableBrowsing = Boolean(req.body && req.body.disableBrowsing);
  const limit = Math.min(10, Math.max(1, Number((req.body && req.body.limit) || 6)));
  if (!rawQuery) return res.status(400).json({ ok: false, error: 'Missing query' });

  const out = await searchWebInternal(rawQuery, { bypassCache, disableBrowsing, limit });
  return res.status(out.ok ? 200 : 400).json(out);
};

module.exports.searchWebInternal = searchWebInternal;
module.exports.normalizeIsoDate = normalizeIsoDate;
module.exports.parseRssOrAtomFeed = parseRssOrAtomFeed;
module.exports.AUTHORITATIVE_AI_FEEDS = AUTHORITATIVE_AI_FEEDS;
