// Serverless Autonomous Deep Research Engine: POST /api/research
// Actions: 'plan' | 'research' | 'history' | 'clear'
// Real multi-stage pipeline:
//   1. Understanding the research question & cleaning topic
//   2. Preparing focused search queries
//   3. Searching real web/RSS/arXiv/configured search APIs (zero fake sources!)
//   4. Opening top discovered pages directly & checking HTTP/MIME/robots/SSRF
//   5. Discovering & exploring relevant same-origin sub-pages
//   6. Extracting structured content + publication dates (JSON-LD, meta, <time>, Last-Modified)
//   7. Comparing & cross-verifying evidence across independent sources
//   8. Exporting strict citation validator & sanitized prompt context block

const CogniCore = require('./cogni-core.js');
const { searchWebInternal, normalizeIsoDate } = require('./search.js');

const ORIGIN = process.env.ALLOWED_ORIGIN || '*';
const PAGE_TIMEOUT = (CogniCore.OPERATION_TIMEOUTS && CogniCore.OPERATION_TIMEOUTS.page_read) || 8500;
const API_TIMEOUT = (CogniCore.OPERATION_TIMEOUTS && CogniCore.OPERATION_TIMEOUTS.web_search) || 7500;
const SELF_HOST_RE = /(?:^|\.)(?:cognisphere|localhost|127\.0\.0\.1|0\.0\.0\.0)$/i;
const SUBPAGE_SKIP_RE = /\b(?:login|signin|sign-in|signup|register|cart|checkout|privacy|terms|cookie|policy|subscribe|newsletter|careers?|jobs?|contact|mailto:|javascript:|tel:|share|twitter|facebook|linkedin|instagram|youtube|rss|feed|\.pdf|\.zip|\.png|\.jpg|\.svg)\b/i;

const hits = new Map();
const evidenceStore = new Map();
const MAX_SESSIONS = 40;

function decodeBasicEntities(s) {
  return String(s || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;|&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n);
      return Number.isFinite(code) && code > 0 && code < 1114112 ? String.fromCodePoint(code) : ' ';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => {
      const code = parseInt(h, 16);
      return Number.isFinite(code) && code > 0 && code < 1114112 ? String.fromCodePoint(code) : ' ';
    });
}

function canonicalizeSourceUrl(urlStr) {
  try {
    const u = new URL(String(urlStr || '').trim());
    u.hash = '';
    u.hostname = u.hostname.toLowerCase().replace(/^www\./, '');
    ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'ref', 'fbclid', 'gclid'].forEach((k) => u.searchParams.delete(k));
    let out = u.toString();
    if (out.endsWith('/') && u.pathname !== '/') out = out.slice(0, -1);
    return out;
  } catch {
    return String(urlStr || '').trim().toLowerCase().replace(/\/+$/, '');
  }
}

function isSelfOrUnsafeUrl(urlStr) {
  if (!urlStr || !CogniCore.isSafePublicUrl(urlStr)) return true;
  try {
    const h = new URL(urlStr).hostname.toLowerCase().replace(/^www\./, '');
    return SELF_HOST_RE.test(h);
  } catch {
    return true;
  }
}

function dedupeSourcesByUrl(sources = []) {
  const seen = new Set();
  const out = [];
  for (const s of sources) {
    if (!s || !s.url || isSelfOrUnsafeUrl(s.url)) continue;
    const key = canonicalizeSourceUrl(s.url);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
  }
  return out;
}

function extractPublishedDateFromHtml(html, headers = null) {
  // Returns { date, source } when internal or string via wrapper below
  const detail = extractPublishedDateDetail(html, headers);
  return detail.date;
}

function extractPublishedDateDetail(html, headers = null) {
  // 1. JSON-LD datePublished / dateModified (highest confidence!)
  const ldMatches = String(html || '').match(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi) || [];
  for (const blk of ldMatches.slice(0, 5)) {
    const dp = blk.match(/"datePublished"\s*:\s*"([^"]{6,40})"/i);
    if (dp) {
      const iso = normalizeIsoDate(dp[1]);
      if (iso) return { date: iso, source: 'jsonld' };
    }
    const dm = blk.match(/"dateModified"\s*:\s*"([^"]{6,40})"/i);
    if (dm) {
      const iso = normalizeIsoDate(dm[1]);
      if (iso) return { date: iso, source: 'jsonld' };
    }
  }
  // 2. Meta tags (both property/name before content AND content before property/name)
  const metaPatterns = [
    /<meta[^>]+(?:property|name)=["'](?:article:published_time|date|pubdate|publish-date|citation_publication_date|dc\.date|dc\.date\.issued|og:updated_time|article:modified_time|sailthru\.date)["'][^>]+content=["']([^"']{6,45})["']/i,
    /<meta[^>]+content=["']([^"']{6,45})["'][^>]+(?:property|name)=["'](?:article:published_time|date|pubdate|publish-date|citation_publication_date|dc\.date|og:updated_time|article:modified_time)["']/i,
  ];
  for (const re of metaPatterns) {
    const m = String(html || '').match(re);
    if (m) {
      const iso = normalizeIsoDate(m[1]);
      if (iso) return { date: iso, source: 'meta' };
    }
  }
  // 3. <time datetime="..."> (lower confidence — related cards can carry older dates!)
  const timeM = String(html || '').match(/<time[^>]+datetime=["']([^"']{6,40})["']/i);
  if (timeM) {
    const iso = normalizeIsoDate(timeM[1]);
    if (iso) return { date: iso, source: 'time' };
  }
  // 4. HTTP Last-Modified header
  if (headers && typeof headers.get === 'function') {
    const lm = headers.get('last-modified');
    if (lm) {
      const iso = normalizeIsoDate(lm);
      if (iso) return { date: iso, source: 'last_modified' };
    }
  }
  return { date: '', source: '' };
}

function extractInternalLinks(html, baseUrl, queryTokens = []) {
  let base;
  try { base = new URL(baseUrl); } catch { return []; }
  const baseHost = base.hostname.toLowerCase().replace(/^www\./, '');
  const baseCanon = canonicalizeSourceUrl(baseUrl);
  const candidates = [];
  const seen = new Set([baseCanon]);
  const aRe = /<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = aRe.exec(String(html || ''))) !== null && candidates.length < 40) {
    const rawHref = decodeBasicEntities(m[1]).trim();
    const anchorText = decodeBasicEntities(m[2].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    if (!rawHref || SUBPAGE_SKIP_RE.test(rawHref) || (anchorText && SUBPAGE_SKIP_RE.test(anchorText))) continue;
    let abs;
    try { abs = new URL(rawHref, baseUrl); } catch { continue; }
    if (!/^https?:$/i.test(abs.protocol)) continue;
    const h = abs.hostname.toLowerCase().replace(/^www\./, '');
    if (h !== baseHost || isSelfOrUnsafeUrl(abs.href)) continue;
    if (abs.pathname === '/' || abs.pathname === base.pathname) continue;
    const canon = canonicalizeSourceUrl(abs.href);
    if (seen.has(canon)) continue;
    seen.add(canon);

    const hay = `${abs.pathname} ${anchorText}`.toLowerCase();
    let score = 0;
    if (/\/(?:research|news|blog|paper|model|release|safety|eval|agent|coding|multimodal|reasoning|docs|technical|announcement|article|post|report|index)\b/i.test(abs.pathname)) {
      score += 12;
    }
    if (anchorText.length >= 10 && anchorText.length <= 90) score += 6;
    queryTokens.forEach(t => { if (t.length >= 3 && hay.includes(t)) score += 10; });
    if (score >= 10) candidates.push({ url: abs.href, label: anchorText.slice(0, 80) || abs.pathname, score });
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates.slice(0, 4);
}

function extractAuthorFromHtml(html) {
  const s = String(html || '');
  const metaM = s.match(/<meta[^>]+(?:name|property)=["'](?:author|article:author|dc\.creator)["'][^>]+content=["']([^"']{2,100})["']/i)
    || s.match(/<meta[^>]+content=["']([^"']{2,100})["'][^>]+(?:name|property)=["'](?:author|article:author|dc\.creator)["']/i);
  if (metaM) return decodeBasicEntities(metaM[1]).replace(/\s+/g, ' ').trim();
  const ldM = s.match(/"author"\s*:\s*\{[^}]*"name"\s*:\s*"([^"]{2,100})"/i);
  if (ldM) return decodeBasicEntities(ldM[1]).replace(/\s+/g, ' ').trim();
  return '';
}

function extractPageImages(html, baseUrl, publisher = '') {
  const s = String(html || '');
  const out = [];
  const seen = new Set();
  const skipRe = /(?:sprite|spacer|pixel|tracking|analytics|beacon|favicon|avatar|emoji|icon[-_]|logo[-_]?(?:small|tiny)|1x1|badge|\.svg(?:\?|$))/i;
  const resolveUrl = (raw) => {
    const clean = decodeBasicEntities(String(raw || '').trim());
    if (!clean || /^data:|^javascript:/i.test(clean)) return '';
    try {
      const u = new URL(clean, baseUrl);
      if (u.protocol !== 'https:') return '';
      if (isSelfOrUnsafeUrl(u.toString())) return '';
      return u.toString();
    } catch { return ''; }
  };
  const pushImg = (rawUrl, alt = '', caption = '') => {
    const url = resolveUrl(rawUrl);
    if (!url || seen.has(url) || skipRe.test(url)) return;
    seen.add(url);
    out.push({
      url,
      alt: decodeBasicEntities(alt).replace(/\s+/g, ' ').trim().slice(0, 140),
      caption: decodeBasicEntities(caption).replace(/\s+/g, ' ').trim().slice(0, 180),
      sourceUrl: baseUrl,
      attribution: publisher || '',
      origin: 'website_image',
    });
  };

  // og:image / twitter:image first
  const ogImg = s.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']{8,400})["']/i)
    || s.match(/<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']{8,400})["']/i);
  if (ogImg) pushImg(ogImg[1], 'Featured page image');

  // Content <img> tags
  const imgRe = /<img\b[^>]*>/gi;
  let m;
  while ((m = imgRe.exec(s)) !== null && out.length < 6) {
    const tag = m[0];
    const srcM = tag.match(/\b(?:src|data-src)=["']([^"']{8,400})["']/i);
    if (!srcM) continue;
    const wM = tag.match(/\bwidth=["']?(\d+)/i);
    const hM = tag.match(/\bheight=["']?(\d+)/i);
    if ((wM && Number(wM[1]) < 80) || (hM && Number(hM[1]) < 80)) continue;
    const altM = tag.match(/\balt=["']([^"']{0,200})["']/i);
    pushImg(srcM[1], altM ? altM[1] : '');
  }
  return out;
}

function chooseVisualLayout(images = []) {
  const n = Array.isArray(images) ? images.length : 0;
  if (n <= 0) return 'none';
  if (n === 1) return 'single';
  if (n === 2) return 'side_by_side';
  if (n <= 4) return 'bento_grid';
  return 'gallery';
}

function extractSupportingPassages(text, maxPassages = 3) {
  const clean = String(text || '').replace(/<\/?untrusted_data[^>]*>/gi, ' ').replace(/\s+/g, ' ').trim();
  const sents = clean
    .split(/(?<=[.!?])\s+/)
    .map((x) => x.trim())
    .filter((x) => x.length >= 25 && x.length <= 280);
  return sents.slice(0, maxPassages);
}

function buildSourceRegistry(report) {
  const evList = Array.isArray(report && report.evidence) ? report.evidence : [];
  const retrievedAt = (report && report.retrievedAt) || new Date().toISOString().slice(0, 10);
  return evList.map((ev, idx) => {
    let domain = '';
    try { domain = new URL(ev.url).hostname.replace(/^www\./, '').toLowerCase(); } catch { domain = ev.publisher || ''; }
    const sourceType = (CogniCore && typeof CogniCore.classifySourceType === 'function')
      ? CogniCore.classifySourceType(ev.url, ev.title)
      : 'Reference';
    return {
      sourceId: `S${idx + 1}`,
      citeNumber: idx + 1,
      title: ev.title || domain || 'Source',
      url: ev.url,
      domain,
      author: ev.author || '',
      publishedDate: ev.publishedTime || '',
      retrievedAt,
      passages: Array.isArray(ev.passages) && ev.passages.length ? ev.passages : extractSupportingPassages(ev.excerpt || ''),
      images: Array.isArray(ev.images) ? ev.images : [],
      sourceType,
      reliabilityNote: ev.sourceStatus === 'metadata_only' ? 'Summary/metadata only — full page body not opened.' : 'Page content fetched and sanitized.',
      hadInjection: Boolean(ev.hadInjection),
    };
  });
}

function getScreenshotCapabilityStatus() {
  return {
    available: false,
    reason: 'Headless browser rendering (Playwright/Chromium) is not installed on this server; real page text and accessible og:image/content images are extracted directly instead. No fake screenshots are generated.',
  };
}

function extractSafePageFields(htmlRaw, urlStr, headers = null) {
  const html = String(htmlRaw || '');
  const ogTitleM = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']{4,180})["']/i);
  const titleM = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const rawTitle = (ogTitleM && ogTitleM[1]) || (titleM && titleM[1]) || urlStr;
  const title = decodeBasicEntities(rawTitle).replace(/\s+/g, ' ').trim().slice(0, 150);

  const siteNameM = html.match(/<meta[^>]+property=["']og:site_name["'][^>]+content=["']([^"']{2,80})["']/i);
  const ldPubM = html.match(/"publisher"\s*:\s*\{[^}]*"name"\s*:\s*"([^"]{2,80})"/i);
  let fallbackHost = '';
  try { fallbackHost = new URL(urlStr).hostname.replace(/^www\./, ''); } catch { /* ignore */ }
  const publisher = decodeBasicEntities((siteNameM && siteNameM[1]) || (ldPubM && ldPubM[1]) || fallbackHost).trim().slice(0, 80);

  const descM = html.match(/<meta[^>]+(?:name=["']description["']|property=["']og:description["'])[^>]+content=["']([^"']{10,360})["']/i);
  const description = descM ? decodeBasicEntities(descM[1]).replace(/\s+/g, ' ').trim() : '';
  const pubDetail = extractPublishedDateDetail(html, headers);
  const publishedTime = pubDetail.date;
  const publishedSource = pubDetail.source;

  const cleanedHtml = html
    .replace(/<(script|style|noscript|svg|nav|header|footer|aside|form)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');

  const articleM = cleanedHtml.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i);
  const mainM = cleanedHtml.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
  const contentCandidate = (articleM && articleM[1].replace(/<[^>]+>/g, ' ').trim().length >= 180)
    ? articleM[1]
    : ((mainM && mainM[1].replace(/<[^>]+>/g, ' ').trim().length >= 180) ? mainM[1] : cleanedHtml);

  const headings = [];
  const hRe = /<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/gi;
  let hm;
  while ((hm = hRe.exec(contentCandidate)) !== null && headings.length < 10) {
    const ht = decodeBasicEntities(hm[1].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
    if (ht && ht.length >= 3) headings.push(ht.slice(0, 100));
  }
  const tablesCount = (contentCandidate.match(/<table\b/gi) || []).length;
  const listsCount = (contentCandidate.match(/<(?:ul|ol)\b/gi) || []).length;

  const stripped = decodeBasicEntities(contentCandidate.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
  const wordCount = stripped ? stripped.split(/\s+/).length : 0;
  const safe = CogniCore.sanitizeUntrustedContent(stripped.slice(0, 4200), urlStr);
  const author = extractAuthorFromHtml(html);
  const images = extractPageImages(html, urlStr, publisher);
  const passages = extractSupportingPassages(safe.cleanText, 3);
  return {
    title,
    publisher,
    author,
    description,
    publishedTime,
    publishedSource,
    headings,
    tablesCount,
    listsCount,
    wordCount,
    excerpt: safe.cleanText,
    passages,
    images,
    hadInjection: safe.hadInjection,
    rawHtmlForLinks: html,
  };
}

async function fetchUrlSafe(urlStr, parentSignal = null, fetchFn = fetch) {
  if (isSelfOrUnsafeUrl(urlStr)) {
    return { ok: false, url: urlStr, error: 'blocked_unsafe_or_private_url' };
  }
  try {
    const validParentSig = (typeof AbortSignal !== 'undefined' && parentSignal instanceof AbortSignal) ? parentSignal : null;
    const sig = validParentSig ? AbortSignal.any([AbortSignal.timeout(PAGE_TIMEOUT), validParentSig]) : AbortSignal.timeout(PAGE_TIMEOUT);
    const r = await fetchFn(urlStr, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; CogniSphereAI-Research/1.0)',
        Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8',
      },
      redirect: 'follow',
      signal: sig,
    });
    if (!r.ok) return { ok: false, url: urlStr, status: r.status, error: `http_${r.status}` };
    const finalUrl = r.url || urlStr;
    if (isSelfOrUnsafeUrl(finalUrl)) {
      return { ok: false, url: urlStr, error: 'blocked_redirect_to_private_url' };
    }
    const robotsHdr = String(r.headers?.get?.('x-robots-tag') || '').toLowerCase();
    if (/noai/.test(robotsHdr)) {
      return { ok: false, url: finalUrl, error: 'restricted_by_robots_header' };
    }
    const ctype = String(r.headers?.get?.('content-type') || '').toLowerCase();
    if (ctype && !/(?:text\/|json|xml|javascript|html)/i.test(ctype)) {
      return { ok: false, url: finalUrl, error: `unsupported_content_type:${ctype}` };
    }
    const body = await r.text();
    if (/verify you are human|captcha|cf-challenge/i.test(body.slice(0, 2500)) && body.length < 30000) {
      return { ok: false, url: finalUrl, error: 'blocked_by_bot_protection' };
    }
    const fields = extractSafePageFields(body, finalUrl, r.headers);
    if (fields.wordCount < 20 && !fields.description) {
      return { ok: false, url: finalUrl, error: 'empty_or_js_only_page' };
    }
    return { ok: true, url: finalUrl, ...fields };
  } catch (e) {
    return { ok: false, url: urlStr, error: e && e.message ? e.message : 'fetch_failed' };
  }
}

async function fetchEndOfLifeSlug(slug, label, parentSignal = null, fetchFn = fetch) {
  try {
    const verTo = (CogniCore.OPERATION_TIMEOUTS && CogniCore.OPERATION_TIMEOUTS.version_lookup) || 6000;
    const r = await fetchFn(`https://endoflife.date/api/${slug}.json`, {
      signal: parentSignal ? AbortSignal.any([AbortSignal.timeout(verTo), parentSignal]) : AbortSignal.timeout(verTo),
    });
    if (!r.ok) return null;
    const arr = await r.json();
    if (!Array.isArray(arr) || !arr.length) return null;
    const top = arr[0];
    return {
      title: `${label} Official Release Tracker`,
      publisher: 'endoflife.date',
      url: `https://endoflife.date/${slug}`,
      publishedTime: normalizeIsoDate(top.latestReleaseDate || top.releaseDate || ''),
      excerpt: `${label} version ${top.latest || top.cycle} (released ${top.latestReleaseDate || top.releaseDate || 'recent'}). Active cycles tracked: ${arr.slice(0, 3).map(c => c.cycle).join(', ')}.`,
      kind: 'primary',
      pageOpened: true,
    };
  } catch {
    return null;
  }
}

async function runDeepResearch(query, explicitUrls = [], fetchFn = fetch, opts = {}) {
  const today = new Date().toISOString().slice(0, 10);
  const reqId = String((opts && opts.requestId) || `res_${Date.now().toString(36)}`);
  const parentSignal = opts && opts.signal ? opts.signal : null;
  const disableBrowsing = Boolean((opts && opts.disableBrowsing) || String(process.env.DISABLE_WEB_BROWSING || '').toLowerCase() === 'true');
  const emitUserEvent = opts && typeof opts.onEvent === 'function' ? opts.onEvent : null;
  let seq = 0;
  const emit = (activityId, status, displayMessage, extra = {}) => {
    if (!emitUserEvent || (parentSignal && parentSignal.aborted)) return;
    try {
      emitUserEvent({
        type: 'stage',
        eventId: `${reqId}_r${++seq}`,
        activityId,
        requestId: reqId,
        operationType: 'research',
        phase: 'research',
        status,
        displayMessage,
        description: displayMessage,
        timestamp: new Date().toISOString(),
        ...extra,
      });
    } catch { /* ignore */ }
  };

  emit('research:understand', 'running', 'Understanding the research question…');
  const analysis = CogniCore.analyzeQuery(query);
  const uDom = CogniCore.classifyUniversalDomain(query, analysis);
  const plan = CogniCore.buildResearchPlan(query, analysis, uDom);
  const maxSources = Math.min(10, Math.max(3, Number(plan.requestedSourceCount || plan.maxSources || 5)));
  emit('research:understand', 'completed', `Understood research focus: ${plan.topic.slice(0, 96)}`);

  if (disableBrowsing) {
    emit('research:search', 'failed', 'Web browsing is disabled for this request');
    const disabledSummary = {
      id: reqId,
      query: CogniCore.redactSecrets(query).text.slice(0, 220),
      plan,
      domain: uDom,
      browsingDisabled: true,
      evidence: [],
      claims: [],
      conflicts: [],
      independentSourceCount: 0,
      failedUrls: [],
      subPagesExplored: [],
      searchQueries: [],
      stats: { searched: 0, found: 0, opened: 0, subPages: 0, dated: 0, failed: 0 },
      retrievedAt: today,
    };
    return disabledSummary;
  }

  const searchQueries = (plan.subQueries && plan.subQueries.length ? plan.subQueries : [plan.topic]).slice(0, 3);
  emit('research:queries', 'completed', `Prepared ${searchQueries.length} search quer${searchQueries.length > 1 ? 'ies' : 'y'}`);

  const evidence = [];
  const failedUrls = [];
  const subPagesExplored = [];
  const discoveredPool = [];
  const qTokens = CogniCore.extractTopicKeywords(plan.topic || query);

  // 1. Direct safe public URLs supplied by user
  const safeExplicit = (explicitUrls || []).filter(u => !isSelfOrUnsafeUrl(u)).slice(0, 4);
  safeExplicit.forEach(u => discoveredPool.push({ url: u, title: u, publisher: '', snippet: '', publishedTime: '', sourceTier: 'official', fromExplicit: true }));

  // 2. Real web / RSS / arXiv / configured API discovery
  if (plan.shouldResearch && !(parentSignal && parentSignal.aborted)) {
    emit('research:search', 'running', 'Searching authoritative web & research sources…');
    const searchRuns = await Promise.allSettled(
      searchQueries.slice(0, 2).map(sq => searchWebInternal(`${sq} ${/\banthropic|microsoft|arxiv|mit\s+technology\s+review/i.test(query) ? 'OpenAI Google DeepMind Anthropic Microsoft NVIDIA Hugging Face arXiv MIT Technology Review' : ''}`.trim(), { fetchFn, signal: parentSignal, limit: maxSources + 2, disableBrowsing }))
    );
    searchRuns.forEach(sr => {
      if (sr.status === 'fulfilled' && sr.value && Array.isArray(sr.value.results)) {
        sr.value.results.forEach(item => {
          if (item && item.url && !isSelfOrUnsafeUrl(item.url)) discoveredPool.push(item);
        });
      }
    });

    // Release trackers for explicit software version queries
    const low = query.toLowerCase();
    const eolSlugs = [
      [/\breact\b/, 'react', 'React'],
      [/\bangular\b/, 'angular', 'Angular'],
      [/\bpython\b/, 'python', 'Python'],
      [/\bnode(?:\.js)?\b/, 'nodejs', 'Node.js'],
    ];
    const eolPromises = [];
    for (const [re, slug, lbl] of eolSlugs) {
      if (re.test(low)) eolPromises.push(fetchEndOfLifeSlug(slug, lbl, parentSignal, fetchFn));
    }
    if (eolPromises.length) {
      const eolRes = await Promise.allSettled(eolPromises);
      eolRes.forEach(er => {
        if (er.status === 'fulfilled' && er.value) evidence.push({ ...er.value, retrievedAt: today });
      });
    }
  }

  const dedupedPool = dedupeSourcesByUrl(discoveredPool).slice(0, maxSources + 4);
  if (!dedupedPool.length && !evidence.length) {
    emit('research:search', 'failed', 'No reliable live sources returned for this query');
  } else {
    emit('research:search', 'completed', 'Web & source search completed');
    emit('research:found', 'completed', `Found ${dedupedPool.length + evidence.length} candidate source${(dedupedPool.length + evidence.length) !== 1 ? 's' : ''}`);
  }

  // 3. Actually OPEN top discovered pages (real HTTP fetch, content & date extraction!)
  const toOpen = dedupedPool.slice(0, maxSources);
  const openedPages = [];
  if (toOpen.length && !(parentSignal && parentSignal.aborted)) {
    emit('research:open', 'running', `Opening ${toOpen.length} selected website${toOpen.length > 1 ? 's' : ''}…`);
    const openSettled = await Promise.allSettled(
      toOpen.map(cand => fetchUrlSafe(cand.url, parentSignal, fetchFn).then(pg => ({ cand, pg })))
    );
    for (const s of openSettled) {
      if (s.status !== 'fulfilled') continue;
      const { cand, pg } = s.value;
      if (pg.ok) {
        // Prefer authoritative JSON-LD / meta date, then official RSS/Atom feed pubDate, and generic <time>/Last-Modified only as fallback!
        const highConfPageDate = (pg.publishedSource === 'jsonld' || pg.publishedSource === 'meta') ? pg.publishedTime : '';
        const pubDate = highConfPageDate || cand.publishedTime || pg.publishedTime || '';
        const mergedExcerpt = (pg.excerpt && pg.excerpt.length >= 120) ? pg.excerpt : (cand.snippet || pg.description || '');
        const entry = {
          title: pg.title && pg.title !== pg.url ? pg.title : (cand.title || pg.url),
          publisher: pg.publisher || cand.publisher || '',
          url: pg.url,
          publishedTime: pubDate,
          retrievedAt: today,
          excerpt: mergedExcerpt.slice(0, 1800),
          headings: pg.headings || [],
          wordCount: pg.wordCount || 0,
          pageOpened: true,
          sourceStatus: 'page_opened',
          sourceTier: cand.sourceTier || 'verified_secondary',
          subPages: [],
          _rawHtml: pg.rawHtmlForLinks || '',
        };
        openedPages.push(entry);
        evidence.push(entry);
      } else {
        failedUrls.push({ url: cand.url, title: cand.title || '', reason: pg.error || 'unavailable' });
        // Honest fallback ONLY when we have verified metadata/snippet from official RSS/arXiv/API (clearly labeled!)
        if (cand.snippet && cand.snippet.length >= 45 && (cand.sourceTier === 'official' || /rss:|atom:|arxiv|news:anthropic/i.test(String(cand.provider || '')))) {
          evidence.push({
            title: cand.title || cand.url,
            publisher: cand.publisher || '',
            url: cand.url,
            publishedTime: cand.publishedTime || '',
            retrievedAt: today,
            excerpt: cand.snippet,
            headings: [],
            wordCount: cand.snippet.split(/\s+/).length,
            pageOpened: false,
            sourceStatus: 'metadata_only',
            openError: pg.error || 'unavailable',
            sourceTier: cand.sourceTier || 'verified_secondary',
            subPages: [],
          });
        }
      }
    }
    emit(
      'research:open',
      openedPages.length > 0 ? 'completed' : 'failed',
      openedPages.length > 0
        ? `Opened ${openedPages.length}/${toOpen.length} website${toOpen.length > 1 ? 's' : ''}`
        : `Could not directly open ${toOpen.length} website${toOpen.length > 1 ? 's' : ''}`
    );
  }

  // 4. Explore relevant same-origin SUB-PAGES inside opened websites
  if (openedPages.length && !(parentSignal && parentSignal.aborted)) {
    const subCandidates = [];
    for (const parent of openedPages.slice(0, 4)) {
      if (!parent._rawHtml) continue;
      const links = extractInternalLinks(parent._rawHtml, parent.url, qTokens);
      if (links.length) subCandidates.push({ parent, url: links[0].url, label: links[0].label });
    }
    if (subCandidates.length) {
      emit('research:subpages', 'running', `Exploring ${subCandidates.length} relevant sub-page${subCandidates.length > 1 ? 's' : ''}…`);
      const subSettled = await Promise.allSettled(
        subCandidates.slice(0, 4).map(sc => fetchUrlSafe(sc.url, parentSignal, fetchFn).then(pg => ({ sc, pg })))
      );
      let subOk = 0;
      for (const s of subSettled) {
        if (s.status !== 'fulfilled') continue;
        const { sc, pg } = s.value;
        if (pg.ok && pg.excerpt && pg.excerpt.length >= 100) {
          subOk++;
          const spInfo = {
            title: pg.title || sc.label,
            url: pg.url,
            publishedTime: pg.publishedTime || '',
            excerpt: pg.excerpt.slice(0, 700),
            parentUrl: sc.parent.url,
          };
          subPagesExplored.push(spInfo);
          sc.parent.subPages.push({ title: spInfo.title, url: spInfo.url, publishedTime: spInfo.publishedTime });
          // Append concise sub-page detail directly into parent evidence excerpt so LLM sees sub-page facts too!
          sc.parent.excerpt = `${sc.parent.excerpt}\n[Sub-page: ${spInfo.title} (${spInfo.url})]: ${spInfo.excerpt}`.slice(0, 2400);
        }
      }
      emit(
        'research:subpages',
        subOk > 0 ? 'completed' : 'failed',
        subOk > 0
          ? `Explored ${subOk} relevant sub-page${subOk > 1 ? 's' : ''}`
          : 'No additional accessible sub-pages found'
      );
    }
  }

  // Strip internal _rawHtml before verifying/storing/returning
  evidence.forEach(ev => { delete ev._rawHtml; });

  const dedupedEvidence = dedupeSourcesByUrl(evidence);
  const datedCount = dedupedEvidence.filter(ev => Boolean(ev.publishedTime)).length;
  emit('research:extract', 'completed', `Extracted information from ${dedupedEvidence.length} verified source${dedupedEvidence.length !== 1 ? 's' : ''}`);
  emit('research:dates', 'completed', `Verified publication dates on ${datedCount}/${dedupedEvidence.length} source${dedupedEvidence.length !== 1 ? 's' : ''}`);

  emit('research:compare', 'running', 'Comparing evidence across sources…');
  const verifiedCore = CogniCore.crossVerifyClaims(dedupedEvidence, plan.topic || query);

  // Merge rich fields back (crossVerifyClaims strips custom props like pageOpened/subPages/sourceStatus)
  const metaByUrl = new Map(dedupedEvidence.map(e => [canonicalizeSourceUrl(e.url), e]));
  const enrichedEvidence = (verifiedCore.evidence || []).map(ev => {
    const extra = metaByUrl.get(canonicalizeSourceUrl(ev.url)) || {};
    return {
      ...ev,
      publisher: ev.publisher || extra.publisher || '',
      publishedTime: extra.publishedTime || ev.publishedTime || '',
      headings: extra.headings || [],
      wordCount: extra.wordCount || 0,
      pageOpened: Boolean(extra.pageOpened),
      sourceStatus: extra.sourceStatus || (extra.pageOpened ? 'page_opened' : 'metadata_only'),
      subPages: extra.subPages || [],
    };
  });

  emit('research:compare', 'completed', `Compared ${enrichedEvidence.length} independent source${enrichedEvidence.length !== 1 ? 's' : ''}`);
  const stats = {
    searched: searchQueries.length,
    found: dedupedPool.length,
    opened: openedPages.length,
    subPages: subPagesExplored.length,
    dated: datedCount,
    failed: failedUrls.length,
  };
  emit(
    'research:complete',
    enrichedEvidence.length > 0 ? 'completed' : 'failed',
    enrichedEvidence.length > 0
      ? `Research completed (${openedPages.length} opened · ${subPagesExplored.length} sub-page${subPagesExplored.length === 1 ? '' : 's'} · ${enrichedEvidence.length} source${enrichedEvidence.length === 1 ? '' : 's'})`
      : 'Research could not verify any live sources'
  );

  const sessionId = `res_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const summaryObj = {
    id: sessionId,
    query: CogniCore.redactSecrets(query).text.slice(0, 220),
    plan,
    domain: uDom,
    ...verifiedCore,
    evidence: enrichedEvidence,
    independentSourceCount: enrichedEvidence.length,
    failedUrls,
    subPagesExplored,
    searchQueries,
    browsingDisabled: false,
    stats,
    retrievedAt: today,
  };

  if (evidenceStore.size >= MAX_SESSIONS) {
    const oldestKey = evidenceStore.keys().next().value;
    if (oldestKey) evidenceStore.delete(oldestKey);
  }
  evidenceStore.set(sessionId, summaryObj);
  return summaryObj;
}

function formatVerifiedEvidenceForPrompt(report) {
  if (!report) return '';
  if (report.browsingDisabled) {
    return [
      '<verified_research_evidence status="browsing_disabled">',
      'LIVE WEB BROWSING IS DISABLED for this request. No web search or page visits occurred.',
      'MANDATORY: Tell the user clearly that live web browsing is currently disabled, distinguish existing background knowledge from verified current information, and DO NOT invent any URLs, article titles, publication dates, or claim to have browsed websites.',
      '</verified_research_evidence>',
    ].join('\n');
  }
  const evList = Array.isArray(report.evidence) ? report.evidence : [];
  if (!evList.length) {
    return [
      '<verified_research_evidence status="unavailable">',
      `Live web search/browsing attempted (${(report.searchQueries || []).length} queries, ${(report.failedUrls || []).length} failed URLs) but returned 0 verified accessible sources.`,
      'MANDATORY: Honestly disclose that live sources could not be retrieved right now. Clearly separate existing background knowledge from verified current facts. NEVER invent URLs, publishers, article titles, or publication dates.',
      '</verified_research_evidence>',
    ].join('\n');
  }

  const lines = [
    `<verified_research_evidence retrieved="${report.retrievedAt}" opened="${report.stats?.opened || 0}" subpages="${report.stats?.subPages || 0}" sources="${evList.length}">`,
    'STRICT CITATION RULES:',
    '- You MUST cite ONLY URLs listed verbatim below. Do NOT invent any website, title, author, date, or URL.',
    '- NEVER cite CogniSphere AI itself as a source.',
    '- When a source is marked `metadata_only`, do not pretend you read the full webpage body — cite only the provided feed/abstract excerpt.',
    '- Build comparison tables comparing the ACTUAL subject/developments/models/technologies asked about (NOT simply comparing website names).',
    '- Place compact inline citations like `[1]` or `[2]` IMMEDIATELY beside each factual claim or paragraph they support (never place sources ONLY at the end).',
    '- Distinguish clearly between **Verified Facts** (from the sources below), **Analysis**, and **Recommendations**.',
    '- End with ONE compact `## Sources & References` section listing each used source ONCE (Title · Publisher · Date if available · Direct URL).',
    '',
  ];
  evList.forEach((ev, idx) => {
    const num = idx + 1;
    const subTxt = (ev.subPages || []).length
      ? ` | Sub-pages opened: ${ev.subPages.map(sp => `${sp.title} (${sp.url})`).join('; ')}`
      : '';
    lines.push(
      `[SOURCE ${num}] Title: ${ev.title} | Publisher: ${ev.publisher || 'Web'} | Date: ${ev.publishedTime || 'date unavailable'} | Status: ${ev.sourceStatus || 'page_opened'} | URL: ${ev.url}${subTxt}`,
      `Excerpt: ${String(ev.excerpt || '').slice(0, 1250)}`,
      ''
    );
  });
  if ((report.failedUrls || []).length) {
    lines.push(`Inaccessible URLs (do NOT cite as read): ${report.failedUrls.slice(0, 4).map(f => `${f.url} (${f.reason})`).join(', ')}`);
  }
  lines.push('</verified_research_evidence>');
  return lines.join('\n');
}

function validateResponseCitations(text, verifiedSources = []) {
  const allowed = new Set();
  (verifiedSources || []).forEach(s => {
    if (!s || !s.url) return;
    allowed.add(canonicalizeSourceUrl(s.url));
    if (Array.isArray(s.subPages)) {
      s.subPages.forEach(sp => { if (sp && sp.url) allowed.add(canonicalizeSourceUrl(sp.url)); });
    }
  });
  const urlRe = /https?:\/\/[^\s)>"'\]]+/gi;
  const cited = [];
  const unverified = [];
  const seen = new Set();
  let m;
  while ((m = urlRe.exec(String(text || ''))) !== null) {
    const raw = m[0].replace(/[.,;:!?]+$/, '');
    const canon = canonicalizeSourceUrl(raw);
    if (seen.has(canon)) continue;
    seen.add(canon);
    cited.push(raw);
    if (allowed.size && !allowed.has(canon)) {
      unverified.push(raw);
    } else if (!allowed.size) {
      unverified.push(raw);
    }
  }
  return { citedUrls: cited, unverifiedUrls: unverified, allVerified: unverified.length === 0 };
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

  const { action = 'research', query = '', urls = [], disableBrowsing = false } = req.body || {};
  if (action === 'history') {
    const sessions = Array.from(evidenceStore.values()).reverse().map(s => ({
      id: s.id,
      query: s.query,
      depth: s.plan?.depth || 'standard',
      sourceCount: s.evidence?.length || 0,
      conflictsCount: s.conflicts?.length || 0,
      retrievedAt: s.retrievedAt,
    }));
    return res.status(200).json({ ok: true, sessions });
  }
  if (action === 'clear') {
    evidenceStore.clear();
    return res.status(200).json({ ok: true, cleared: true });
  }

  const cleanQ = CogniCore.redactSecrets(String(query || '').trim()).text.slice(0, 400);
  if (!cleanQ) return res.status(400).json({ ok: false, error: 'Missing query' });

  if (action === 'plan') {
    const analysis = CogniCore.analyzeQuery(cleanQ);
    const uDom = CogniCore.classifyUniversalDomain(cleanQ, analysis);
    return res.status(200).json({ ok: true, plan: CogniCore.buildResearchPlan(cleanQ, analysis, uDom) });
  }

  if (action !== 'research') {
    return res.status(400).json({ ok: false, error: 'Unsupported action' });
  }

  const blockedUrls = (Array.isArray(urls) ? urls : []).filter(u => u && isSelfOrUnsafeUrl(u));
  if (blockedUrls.length && (!Array.isArray(urls) || blockedUrls.length === urls.length)) {
    return res.status(400).json({ ok: false, error: 'URLs blocked by SSRF security policy (private/local addresses not allowed)' });
  }

  const wantsSse = Boolean((req.body && req.body.stream === true) || /text\/event-stream/i.test(String(req.headers['accept'] || '')));
  if (wantsSse) {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    const reqCtrl = new AbortController();
    if (typeof res.on === 'function') {
      res.on('close', () => { if (!res.writableEnded) { try { reqCtrl.abort(); } catch { /* ignore */ } } });
    }
    const report = await runDeepResearch(cleanQ, Array.isArray(urls) ? urls : [], fetch, {
      requestId: String((req.body && req.body.requestId) || ''),
      disableBrowsing: Boolean(disableBrowsing),
      signal: reqCtrl.signal,
      onEvent: (evt) => {
        if (!reqCtrl.signal.aborted && typeof res.write === 'function') {
          try { res.write(`data: ${JSON.stringify(evt)}\n\n`); } catch { /* ignore */ }
        }
      },
    });
    if (!reqCtrl.signal.aborted && typeof res.write === 'function') {
      res.write(`data: ${JSON.stringify({ type: 'report', ok: true, report })}\n\n`);
      res.write('data: [DONE]\n\n');
    }
    return res.end();
  }

  const report = await runDeepResearch(cleanQ, Array.isArray(urls) ? urls : [], fetch, { disableBrowsing: Boolean(disableBrowsing) });
  return res.status(200).json({ ok: true, report });
};

module.exports.runDeepResearch = runDeepResearch;
module.exports.fetchUrlSafe = fetchUrlSafe;
module.exports.extractSafePageFields = extractSafePageFields;
module.exports.extractPublishedDateFromHtml = extractPublishedDateFromHtml;
module.exports.extractInternalLinks = extractInternalLinks;
module.exports.formatVerifiedEvidenceForPrompt = formatVerifiedEvidenceForPrompt;
module.exports.validateResponseCitations = validateResponseCitations;
module.exports.canonicalizeSourceUrl = canonicalizeSourceUrl;
module.exports.dedupeSourcesByUrl = dedupeSourcesByUrl;
module.exports.extractPageImages = extractPageImages;
module.exports.extractAuthorFromHtml = extractAuthorFromHtml;
module.exports.chooseVisualLayout = chooseVisualLayout;
module.exports.buildSourceRegistry = buildSourceRegistry;
module.exports.getScreenshotCapabilityStatus = getScreenshotCapabilityStatus;
