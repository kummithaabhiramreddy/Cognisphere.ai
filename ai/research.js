// Serverless Autonomous Deep Research Engine: POST /api/research
// Actions: 'plan' | 'research' | 'history' | 'clear'
// Uses free/open-source academic & web sources (OpenAlex, arXiv, Wikipedia, GitHub, endoflife.date, optional SearXNG)
// Enforces strict SSRF validation (CogniCore.isSafePublicUrl) and prompt-injection sanitization.

const CogniCore = require('./cogni-core.js');

const ORIGIN = process.env.ALLOWED_ORIGIN || '*';
const PAGE_TIMEOUT = (CogniCore.OPERATION_TIMEOUTS && CogniCore.OPERATION_TIMEOUTS.page_read) || 10500;
const API_TIMEOUT = (CogniCore.OPERATION_TIMEOUTS && CogniCore.OPERATION_TIMEOUTS.web_search) || 7500;
const hits = new Map();
const evidenceStore = new Map(); // sessionId -> { id, query, depth, retrievedAt, claims, conflicts, sources }
const MAX_SESSIONS = 40;

function extractSafePageFields(htmlRaw, urlStr) {
  const html = String(htmlRaw || '');
  const titleM = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleM ? titleM[1].replace(/\s+/g, ' ').trim().slice(0, 140) : urlStr;
  const pubM = html.match(/<meta[^>]+(?:property=["']article:published_time["']|name=["'](?:date|pubdate|citation_publication_date)["'])[^>]+content=["']([^"']{4,40})["']/i);
  const publishedTime = pubM ? pubM[1].trim() : '';
  const headings = [];
  const hRe = /<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/gi;
  let hm;
  while ((hm = hRe.exec(html)) !== null && headings.length < 12) {
    const ht = hm[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (ht && ht.length >= 3) headings.push(ht.slice(0, 100));
  }
  const stripped = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const safe = CogniCore.sanitizeUntrustedContent(stripped.slice(0, 4000), urlStr);
  return {
    title,
    publishedTime,
    headings,
    excerpt: safe.cleanText,
    hadInjection: safe.hadInjection
  };
}

async function fetchOpenAlexWorks(query, limit = 3, parentSignal = null) {
  try {
    const r = await fetch(`https://api.openalex.org/works?search=${encodeURIComponent(query)}&sort=publication_date:desc&per-page=${limit}`, {
      headers: { Accept: 'application/json', 'User-Agent': 'CogniSphereAI-Research/1.0' },
      signal: parentSignal ? AbortSignal.any([AbortSignal.timeout(API_TIMEOUT), parentSignal]) : AbortSignal.timeout(API_TIMEOUT)
    });
    if (!r.ok) return [];
    const j = await r.json();
    return (j.results || []).map(w => ({
      title: String(w.title || 'Research Work').slice(0, 120),
      publisher: (w.primary_location && w.primary_location.source && w.primary_location.source.display_name) || 'OpenAlex Research',
      url: (w.primary_location && w.primary_location.landing_page_url) || w.doi || w.id || '',
      publishedTime: String(w.publication_date || w.publication_year || ''),
      excerpt: `${w.title || ''}. Published ${w.publication_date || w.publication_year || 'recently'}. Citations: ${w.cited_by_count || 0}.`,
      kind: 'academic'
    })).filter(x => CogniCore.isSafePublicUrl(x.url));
  } catch (e) {
    return [];
  }
}

async function fetchArxivPreprints(query, limit = 3, parentSignal = null) {
  try {
    const r = await fetch(`https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(query)}&start=0&max_results=${limit}&sortBy=submittedDate&sortOrder=descending`, {
      signal: parentSignal ? AbortSignal.any([AbortSignal.timeout(API_TIMEOUT), parentSignal]) : AbortSignal.timeout(API_TIMEOUT)
    });
    if (!r.ok) return [];
    const xml = await r.text();
    const entries = xml.split('<entry>').slice(1);
    const out = [];
    entries.forEach(entry => {
      const tM = entry.match(/<title>([\s\S]*?)<\/title>/i);
      const idM = entry.match(/<id>([\s\S]*?)<\/id>/i);
      const pubM = entry.match(/<published>([\s\S]*?)<\/published>/i);
      const sumM = entry.match(/<summary>([\s\S]*?)<\/summary>/i);
      const url = idM ? idM[1].trim() : '';
      if (!CogniCore.isSafePublicUrl(url)) return;
      out.push({
        title: tM ? tM[1].replace(/\s+/g, ' ').trim() : 'arXiv Preprint',
        publisher: 'arXiv',
        url,
        publishedTime: pubM ? pubM[1].trim().slice(0, 10) : '',
        excerpt: sumM ? sumM[1].replace(/\s+/g, ' ').trim().slice(0, 600) : '',
        kind: 'academic'
      });
    });
    return out;
  } catch (e) {
    return [];
  }
}

async function fetchEndOfLifeSlug(slug, label, parentSignal = null) {
  try {
    const verTo = (CogniCore.OPERATION_TIMEOUTS && CogniCore.OPERATION_TIMEOUTS.version_lookup) || 6000;
    const r = await fetch(`https://endoflife.date/api/${slug}.json`, {
      signal: parentSignal ? AbortSignal.any([AbortSignal.timeout(verTo), parentSignal]) : AbortSignal.timeout(verTo)
    });
    if (!r.ok) return null;
    const arr = await r.json();
    if (!Array.isArray(arr) || !arr.length) return null;
    const top = arr[0];
    return {
      title: `${label} Official Release Tracker`,
      publisher: 'endoflife.date',
      url: `https://endoflife.date/${slug}`,
      publishedTime: String(top.latestReleaseDate || top.releaseDate || ''),
      excerpt: `${label} version ${top.latest || top.cycle} (released ${top.latestReleaseDate || top.releaseDate || 'recent'}). Active cycles tracked: ${arr.slice(0, 3).map(c => c.cycle).join(', ')}.`,
      kind: 'primary'
    };
  } catch (e) {
    return null;
  }
}

async function fetchUrlSafe(urlStr, parentSignal = null) {
  if (!CogniCore.isSafePublicUrl(urlStr)) {
    return { ok: false, url: urlStr, error: 'blocked_unsafe_or_private_url' };
  }
  try {
    const r = await fetch(urlStr, {
      headers: { Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8' },
      redirect: 'follow',
      signal: parentSignal ? AbortSignal.any([AbortSignal.timeout(PAGE_TIMEOUT), parentSignal]) : AbortSignal.timeout(PAGE_TIMEOUT)
    });
    if (!r.ok) return { ok: false, url: urlStr, status: r.status, error: `http_${r.status}` };
    const finalUrl = r.url || urlStr;
    if (!CogniCore.isSafePublicUrl(finalUrl)) {
      return { ok: false, url: urlStr, error: 'blocked_redirect_to_private_url' };
    }
    const robotsHdr = String(r.headers.get('x-robots-tag') || '').toLowerCase();
    if (/noai|noindex/.test(robotsHdr)) {
      return { ok: false, url: finalUrl, error: 'restricted_by_robots_header' };
    }
    const ctype = String(r.headers.get('content-type') || '').toLowerCase();
    if (!/(?:text\/|json|xml|javascript|html)/i.test(ctype) && ctype) {
      return { ok: false, url: finalUrl, error: `unsupported_content_type:${ctype}` };
    }
    const body = await r.text();
    const fields = extractSafePageFields(body, finalUrl);
    return { ok: true, url: finalUrl, ...fields };
  } catch (e) {
    return { ok: false, url: urlStr, error: e && e.message ? e.message : 'fetch_failed' };
  }
}

async function runDeepResearch(query, explicitUrls = [], fetchFn = fetch, opts = {}) {
  const today = new Date().toISOString().slice(0, 10);
  const analysis = CogniCore.analyzeQuery(query);
  const uDom = CogniCore.classifyUniversalDomain(query, analysis);
  const plan = CogniCore.buildResearchPlan(query, analysis, uDom);
  const parentSignal = opts && opts.signal ? opts.signal : null;
  const lifecycle = typeof CogniCore.createRequestLifecycle === 'function'
    ? CogniCore.createRequestLifecycle({
        requestId: opts && opts.requestId ? opts.requestId : '',
        mode: plan.depth || 'standard',
        stages: ['research_plan', 'inspecting', 'searching', 'comparing', 'verifying'],
        onEvent: opts && typeof opts.onEvent === 'function' ? opts.onEvent : null
      })
    : null;
  if (lifecycle) lifecycle.setStage('research_plan', 'completed', `Planned ${plan.depth} research (${plan.subQueries.length || 1} queries)`);

  const evidence = [];
  const failedUrls = [];

  // 1. Direct safe public URL inspection when supplied
  const safeUrls = (explicitUrls || []).filter(u => CogniCore.isSafePublicUrl(u)).slice(0, 3);
  if (safeUrls.length) {
    if (lifecycle) {
      lifecycle.setStage('inspecting', 'active', `Inspecting ${safeUrls[0]}`);
      lifecycle.setProviderState('url_inspector', 'Website Inspector', 'searching', `Reading ${safeUrls.length} link(s)`);
    }
    const pages = await Promise.all(safeUrls.map(u => fetchUrlSafe(u, parentSignal)));
    pages.forEach(pg => {
      if (pg.ok && pg.excerpt) {
        evidence.push({
          title: pg.title,
          publisher: new URL(pg.url).hostname.replace(/^www\./, ''),
          url: pg.url,
          publishedTime: pg.publishedTime,
          retrievedAt: today,
          excerpt: pg.excerpt
        });
      } else {
        failedUrls.push({ url: pg.url, reason: pg.error || 'unavailable' });
      }
    });
    if (lifecycle) {
      lifecycle.setProviderState('url_inspector', 'Website Inspector', evidence.length ? 'completed' : 'failed', `Read ${evidence.length}/${safeUrls.length} page(s)`);
      lifecycle.setStage('inspecting', evidence.length ? 'completed' : 'failed', 'Website inspection finished');
    }
  }

  // 2. Discovery & primary trackers for active research plan
  if (plan.shouldResearch && !(parentSignal && parentSignal.aborted)) {
    const low = query.toLowerCase();
    const tasks = [];
    if (lifecycle) lifecycle.setStage('searching', 'active', 'Searching open & academic sources...');
    if (plan.prefersAcademicFeed || /\bai\s+research\b/i.test(low)) {
      if (lifecycle) lifecycle.setProviderState('openalex', 'OpenAlex Research', 'searching', 'Querying recent papers');
      tasks.push(fetchOpenAlexWorks(plan.topic, 3, parentSignal).then(res => {
        if (lifecycle) lifecycle.setProviderState('openalex', 'OpenAlex Research', res.length ? 'completed' : 'skipped', `${res.length} works`);
        return res;
      }));
      if (lifecycle) lifecycle.setProviderState('arxiv', 'arXiv Preprints', 'searching', 'Checking latest preprints');
      tasks.push(fetchArxivPreprints(plan.topic, 2, parentSignal).then(res => {
        if (lifecycle) lifecycle.setProviderState('arxiv', 'arXiv Preprints', res.length ? 'completed' : 'skipped', `${res.length} preprints`);
        return res;
      }));
    }
    const eolSlugs = [
      [/\breact\b/, 'react', 'React'],
      [/\bangular\b/, 'angular', 'Angular'],
      [/\bpython\b/, 'python', 'Python'],
      [/\bnode\b/, 'nodejs', 'Node.js']
    ];
    eolSlugs.forEach(([re, slug, lbl]) => {
      if (re.test(low)) {
        if (lifecycle) lifecycle.setProviderState(`eol_${slug}`, `${lbl} Release Tracker`, 'searching', 'Checking official version');
        tasks.push(fetchEndOfLifeSlug(slug, lbl, parentSignal).then(x => {
          if (lifecycle) lifecycle.setProviderState(`eol_${slug}`, `${lbl} Release Tracker`, x ? 'completed' : 'failed', x ? 'Verified live version' : 'Unavailable');
          return x ? [x] : [];
        }));
      }
    });

    // Public Wikipedia & GitHub discovery (always used alongside primary sources, never sole authority)
    if (lifecycle) lifecycle.setProviderState('wikipedia', 'Wikipedia Reference', 'searching', 'Checking summary');
    tasks.push(
      fetchFn(`https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrlimit=2&gsrsearch=${encodeURIComponent(plan.subQueries[0] || plan.topic)}&prop=extracts|info&exintro=1&explaintext=1&exchars=900&inprop=url&format=json&origin=*`, {
        signal: parentSignal ? AbortSignal.any([AbortSignal.timeout(API_TIMEOUT), parentSignal]) : AbortSignal.timeout(API_TIMEOUT)
      }).then(r => (r.ok ? r.json() : null)).then(j => {
        const list = Object.values(j?.query?.pages || {}).map(p => ({
          title: p.title || 'Reference',
          publisher: 'Wikipedia',
          url: p.fullurl || `https://en.wikipedia.org/wiki/${encodeURIComponent(String(p.title || '').replace(/\s+/g, '_'))}`,
          publishedTime: '',
          retrievedAt: today,
          excerpt: p.extract || ''
        }));
        if (lifecycle) lifecycle.setProviderState('wikipedia', 'Wikipedia Reference', list.length ? 'completed' : 'skipped', `${list.length} entries`);
        return list;
      }).catch(() => {
        if (lifecycle) lifecycle.setProviderState('wikipedia', 'Wikipedia Reference', 'failed', 'Request failed');
        return [];
      })
    );

    const results = await Promise.allSettled(tasks);
    results.forEach(r => {
      if (r.status === 'fulfilled' && Array.isArray(r.value)) {
        r.value.forEach(it => { if (it && it.url) evidence.push({ ...it, retrievedAt: it.retrievedAt || today }); });
      }
    });
    if (lifecycle) lifecycle.setStage('searching', 'completed', `Collected ${evidence.length} source(s)`);
  }

  if (lifecycle) lifecycle.setStage('verifying', 'active', 'Checking information accuracy & conflicts...');
  const verified = CogniCore.crossVerifyClaims(evidence, query);
  if (lifecycle) {
    lifecycle.setStage('comparing', 'completed', `Compared ${verified.independentSourceCount} source(s)`);
    lifecycle.setStage('verifying', 'completed', `Verified ${verified.claims.length} claim(s)`);
    lifecycle.complete('Research verification finished');
  }
  const sessionId = `res_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const summaryObj = {
    id: sessionId,
    query: CogniCore.redactSecrets(query).text.slice(0, 220),
    plan,
    domain: uDom,
    ...verified,
    failedUrls,
    retrievedAt: today
  };

  if (evidenceStore.size >= MAX_SESSIONS) {
    const oldestKey = evidenceStore.keys().next().value;
    if (oldestKey) evidenceStore.delete(oldestKey);
  }
  evidenceStore.set(sessionId, summaryObj);
  return summaryObj;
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
  if (recent.length >= 25) return res.status(429).json({ ok: false, error: 'rate_limited' });
  hits.set(ip, [...recent, now]);

  const { action = 'research', query = '', urls = [] } = req.body || {};
  if (action === 'history') {
    const sessions = Array.from(evidenceStore.values()).reverse().map(s => ({
      id: s.id,
      query: s.query,
      depth: s.plan?.depth || 'standard',
      sourceCount: s.evidence?.length || 0,
      conflictsCount: s.conflicts?.length || 0,
      retrievedAt: s.retrievedAt
    }));
    return res.status(200).json({ ok: true, sessions });
  }
  if (action === 'clear') {
    evidenceStore.clear();
    return res.status(200).json({ ok: true, cleared: true });
  }

  const cleanQ = CogniCore.redactSecrets(String(query || '').trim()).text.slice(0, 300);
  if (!cleanQ) return res.status(400).json({ ok: false, error: 'Missing query' });

  if (action === 'plan') {
    const analysis = CogniCore.analyzeQuery(cleanQ);
    const uDom = CogniCore.classifyUniversalDomain(cleanQ, analysis);
    return res.status(200).json({ ok: true, plan: CogniCore.buildResearchPlan(cleanQ, analysis, uDom) });
  }

  if (action !== 'research') {
    return res.status(400).json({ ok: false, error: 'Unsupported action' });
  }

  const blockedUrls = (Array.isArray(urls) ? urls : []).filter(u => u && !CogniCore.isSafePublicUrl(u));
  if (blockedUrls.length && (!Array.isArray(urls) || blockedUrls.length === urls.length)) {
    return res.status(400).json({ ok: false, error: 'URLs blocked by SSRF security policy (private/local addresses not allowed)' });
  }

  const wantsSse = Boolean((req.body && req.body.stream === true) || /text\/event-stream/i.test(String(req.headers['accept'] || '')));
  if (wantsSse) {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    const reqCtrl = new AbortController();
    if (typeof req.on === 'function') {
      req.on('close', () => { try { reqCtrl.abort(); } catch (e) { } });
    }
    const report = await runDeepResearch(cleanQ, Array.isArray(urls) ? urls : [], fetch, {
      requestId: String((req.body && req.body.requestId) || ''),
      signal: reqCtrl.signal,
      onEvent: (evt) => {
        if (!reqCtrl.signal.aborted && typeof res.write === 'function') {
          try { res.write(`data: ${JSON.stringify(evt)}\n\n`); } catch (e) { }
        }
      }
    });
    if (!reqCtrl.signal.aborted && typeof res.write === 'function') {
      res.write(`data: ${JSON.stringify({ type: 'report', ok: true, report })}\n\n`);
      res.write('data: [DONE]\n\n');
    }
    return res.end();
  }

  const report = await runDeepResearch(cleanQ, Array.isArray(urls) ? urls : []);
  return res.status(200).json({ ok: true, report });
};

module.exports.runDeepResearch = runDeepResearch;
module.exports.fetchUrlSafe = fetchUrlSafe;
