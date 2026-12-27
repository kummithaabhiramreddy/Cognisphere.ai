/* ==========================================================================
   CogniSphere AI — Adaptive Compact Website Reader (v7.0)
   Clean, borderless ChatGPT-style reading flow directly on the chat canvas:
     · Concise intro summary + immediate key alert (critical issues never hidden)
     · Numbered compact rows: rounded clickable screenshot LEFT, crisp
       website-specific content RIGHT, separated only by thin dividers
     · Zero repeated sections & zero nested card clutter
     · Key findings surfaced upfront, working-well line compact
     · Collapsible "Technical details, performance & full audit" drawer
       containing timing SVG, workflow SVG, SEO/A11y, testing & actions
     · Plain numbered clickable Sources & References
   ========================================================================== */
(function (root) {
  'use strict';

  const AUDIT_INTENT_RE = /\b(?:audit|evaluate|evaluation|review|critique|assess|bugs?|errors?|failures?|failed|broken|slow|speed|performance|ttfb|lcp|fcp|cls|inp|seo|accessibility|a11y|security|https|html|dom|css|lighthouse|vitals|find\s+(?:the\s+)?problems?|what(?:'s|\s+is)\s+wrong|improve\s+(?:this|the|that|my)|fix\s+(?:this|the|that|my)|issues?)\b/i;

  function isAuditMode(queryText) {
    return AUDIT_INTENT_RE.test(String(queryText || ''));
  }

  const URL_RE = /https?:\/\/[^\s<>"{}|\\^`[\]]+/gi;
  const BARE_DOMAIN_RE = /\b((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|org|net|io|dev|app|ai|edu|gov|co|in|uk|me|xyz|info|tech|site|cloud|page|pages|vercel\.app|netlify\.app|github\.io)(?:\/[^\s<>"{}|\\^`[\]]*)?)/gi;
  const VIDEO_HOST_RE = /(?:youtube\.com|youtu\.be|vimeo\.com)/i;
  const FILE_EXT_SKIP_RE = /\.(?:js|mjs|cjs|ts|tsx|jsx|css|html|htm|json|xml|md|txt|pdf|docx?|xlsx?|pptx?|csv|png|jpe?g|webp|gif|svg|zip|mp3|mp4)$/i;
  const VISUAL_INSPECT_VERB_RE = /\b(?:inspect|screenshot|screenshots|capture|visually|visual\s+analysis|evaluate|review|critique|audit|assess|check\s+(?:my|this|the|that)\s+(?:design|site|website|page|ui|ux)|find\s+(?:the\s+)?problems?|improve\s+(?:this|the|that|my)|is\s+(?:this|it)\s+good|analyze\s+(?:this|the|that)\s+(?:site|website|page)|analyse\s+(?:this|the|that)\s+(?:site|website|page)|explain\s+(?:this|the|that)\s+(?:site|website|page)|walk\s+through|browse\s+and\s+explain|read\s+(?:this|the|that)\s+(?:site|website|page)|what\s+is\s+(?:on|present\s+on)\s+(?:this|the|that)\s+(?:site|website|page)|compare\s+(?:these\s+)?(?:two\s+)?(?:sites|websites|pages)|show\s+(?:me\s+)?(?:pages|sections|screenshots?)\s+of|give\s+(?:me\s+)?(?:the\s+|a\s+)?screenshots?|take\s+(?:a\s+)?screenshots?|snap(?:shot)?\s+(?:of\s+)?(?:this|the|that)\s+(?:site|website|page))\b/i;

  function esc(s) {
    return String(s === undefined || s === null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function safeHttpUrl(raw) {
    const s = String(raw || '').trim();
    return /^https?:\/\//i.test(s) ? s : '';
  }

  function itemToText(val) {
    if (val === null || val === undefined) return '';
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
      const s = String(val).trim();
      return s === '[object Object]' ? '' : s;
    }
    if (typeof val === 'object') {
      const head = val.feature || val.name || val.title || val.label || val.element || val.item || val.text || '';
      const body = val.description || val.purpose || val.detail || val.details || val.status || val.note || val.value || '';
      const parts = [head, body].map((x) => String(x || '').trim()).filter(Boolean);
      if (parts.length) return parts.join(': ');
      return Object.values(val).filter((x) => typeof x === 'string' || typeof x === 'number').map((x) => String(x).trim()).filter(Boolean).slice(0, 2).join(' — ');
    }
    return '';
  }

  function shortLabel(str, max = 20) {
    const s = String(str || '').trim();
    if (s.length <= max) return s;
    const cut = s.slice(0, max - 1);
    const sp = cut.lastIndexOf(' ');
    return `${(sp >= Math.floor(max * 0.55) ? cut.slice(0, sp) : cut).trim()}…`;
  }

  function dedupeLines(arr, max = 3) {
    const out = [];
    const seen = new Set();
    for (const raw of (Array.isArray(arr) ? arr : [])) {
      const txt = itemToText(raw).replace(/\s+/g, ' ').trim();
      if (!txt) continue;
      const key = txt.toLowerCase().slice(0, 56);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(txt);
      if (out.length >= max) break;
    }
    return out;
  }

  function extractUrls(text) {
    const src = String(text || '');
    const seen = new Set();
    const out = [];
    const pushClean = (raw, prependHttps) => {
      if (out.length >= 2) return;
      let cleaned = String(raw || '').replace(/[),.;!?]+$/, '').trim();
      if (!cleaned || VIDEO_HOST_RE.test(cleaned)) return;
      if (prependHttps && !/^https?:\/\//i.test(cleaned)) {
        if (FILE_EXT_SKIP_RE.test(cleaned)) return;
        cleaned = `https://${cleaned}`;
      }
      if (seen.has(cleaned.toLowerCase())) return;
      seen.add(cleaned.toLowerCase());
      out.push(cleaned);
    };
    (src.match(URL_RE) || []).forEach((r) => pushClean(r, false));
    if (out.length < 2) {
      (src.replace(URL_RE, ' ').match(BARE_DOMAIN_RE) || []).forEach((r) => pushClean(r, true));
    }
    return out;
  }

  function findRecentUrlFromHistory(history) {
    if (!Array.isArray(history)) return [];
    for (let i = history.length - 1; i >= Math.max(0, history.length - 6); i--) {
      const turn = history[i];
      if (!turn) continue;
      const fromUser = extractUrls(turn.user || '');
      if (fromUser.length) return fromUser.slice(0, 1);
      const fromBot = extractUrls(String(turn.botPlain || turn.bot || '').replace(/<[^>]+>/g, ' ').slice(0, 2000));
      if (fromBot.length) return fromBot.slice(0, 1);
    }
    return [];
  }

  function detectVisualInspectIntent(text, recentHistory = null) {
    const q = String(text || '').trim();
    if (!q) return { shouldInspect: false, urls: [] };
    if (/^(?:Explain\s+this\s+(?:website\s+audit\s+)?finding\s+for|Show\s+concrete,\s+actionable\s+improvements|Generate\s+a\s+prioritized\s+implementation\s+fix\s+plan|Compare\s+the\s+inspected\s+pages\s+of)\b/i.test(q)) {
      return { shouldInspect: false, urls: [] };
    }
    let urls = extractUrls(q);
    const wantsInspect = VISUAL_INSPECT_VERB_RE.test(q);
    const isFollowUpRef = /\b(?:that|this|the|above|previous|same)\s+(?:web)?site\b|\bthat\s+page\b|\bgive\s+me\s+(?:the\s+|a\s+)?screenshots?\b|\btake\s+(?:a\s+)?screenshots?\b/i.test(q);
    if (!urls.length && wantsInspect && isFollowUpRef && recentHistory) {
      urls = findRecentUrlFromHistory(recentHistory);
    }
    if (!urls.length) return { shouldInspect: false, urls: [] };
    const webUrls = urls.filter((u) => !FILE_EXT_SKIP_RE.test(String(u).split('?')[0].split('#')[0]));
    if (!webUrls.length) return { shouldInspect: false, urls: [] };
    return { shouldInspect: true, urls: webUrls, isCompare: webUrls.length >= 2, captureMobile: /\bmobile\b/i.test(q) };
  }

  function renderList(items, max = 6) {
    const clean = dedupeLines(items, max);
    if (!clean.length) return '';
    return `<ul class="wir-list">${clean.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;
  }

  function renderTable(headers, rows) {
    if (!rows || !rows.length) return '';
    return (
      `<div class="wir-table-wrap"><table class="wir-table">` +
      `<thead><tr>${headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>` +
      `<tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c && c.__raw ? c.__raw : esc(c)}</td>`).join('')}</tr>`).join('')}</tbody>` +
      `</table></div>`
    );
  }

  function buildShotCaption(shot, title) {
    const sec = String(shot.section || 'Full Page');
    return sec.includes('(') ? `${title || 'Page'} — ${sec}` : `${title || 'Page'} — ${sec} (${shot.viewport || ''})`;
  }

  function pickAdaptiveSectionTitle(primaryType, siteName, count) {
    const n = String(siteName || 'this website').trim();
    const titles = {
      college_university: `1. What’s on ${shortLabel(n, 38)}`,
      education: `1. Learning sections & content`,
      marketplace: `1. Key pages & user journeys`,
      ecommerce: `1. Storefront & shopping pages`,
      dashboard: `1. Dashboard views & insights`,
      saas: `1. Product pages & capabilities`,
      portfolio: `1. Work & profile pages`,
      blog_news: `1. Featured content & sections`,
      government_public: `1. Key public sections & registries`,
      booking_reservation: `1. Discovery & booking flow`,
      community_social: `1. Community sections & content`,
      business_service: `1. Services & pages reviewed`,
      landing_product: `1. Key sections on the page`,
    };
    const base = titles[primaryType] || `1. What’s on ${shortLabel(n, 36)}`;
    return count > 1 ? `${base} (${count} pages)` : base;
  }

  function isDeveloperNoiseLine(str) {
    return /\b(?:unverified|backend\s+(?:behavior|functionality|submissions?)|robots\.txt|https|html|dom\s+fact|broken\s+image|console\s+error|missing\s+alt|unlabeled\s+input|transfer\s+size|lcp|ttfb|cls|meta\s+desc|canonical|no\s+screenshot\s+captured|vision\s+model\s+note|hidden\s+backend)\b/i.test(String(str || ''));
  }

  function renderCompactPageRow(blk, idx, leadPurposeNorm = '', siteHost = '', auditMode = false) {
    if (!blk) return '';
    const href = safeHttpUrl(blk.url);
    const shots = Array.isArray(blk.screenshots) ? blk.screenshots : [];
    const primary = shots.find((s) => s.kind === 'viewport') || shots[0] || null;
    const extras = shots.filter((s) => s !== primary).slice(0, 3);
    const hasImg = primary && /^data:image\/(?:jpeg|png|webp);base64,/i.test(String(primary.dataUrl || ''));

    let thumbHtml = '';
    if (hasImg) {
      const cap = buildShotCaption(primary, blk.title);
      thumbHtml =
        `<div class="wir-plate-frame wir-shot-trigger" role="button" tabindex="0" title="Click to open screen view" ` +
          `data-screenshot-id="${esc(primary.screenshotId)}" data-full-src="${esc(primary.dataUrl)}" data-caption="${esc(cap)}" ` +
          `data-source-url="${esc(href)}" data-attribution="Captured from ${esc(blk.url || '')}">` +
          `<img src="${esc(primary.dataUrl)}" alt="${esc(cap)}" width="${Number(primary.width) || 1280}" height="${Number(primary.height) || 800}" loading="lazy" />` +
          `<span class="wir-zoom-pill" aria-hidden="true">↗</span>` +
        `</div>`;
    } else {
      thumbHtml =
        `<div class="wir-plate-frame wir-no-shot" aria-label="Screenshot unavailable">` +
          `<span>${esc(blk.accessStatus === 'ok' ? 'Text only' : 'Unavailable')}</span>` +
        `</div>`;
    }

    const rawSummary = String(blk.summary || '').trim();
    const isDupOfIntro = idx === 0 && leadPurposeNorm && rawSummary.toLowerCase().slice(0, 80) === leadPurposeNorm.slice(0, 80);
    const cleanRowTitle = (() => {
      let t = String(blk.title || `Page ${idx + 1}`).trim();
      if (siteHost && /^www\./i.test(t) && /homepage$/i.test(t)) return 'Homepage';
      if (siteHost && t.toLowerCase() === `${siteHost.toLowerCase()} homepage`) return 'Homepage';
      return t;
    })();

    // Keep the top summary right next to the thumbnail as a COMPLETE short sentence (never split mid-sentence!)
    // and place any remaining sentences cleanly BELOW across the full chat width.
    let shortSideNote = '';
    let fullRestSummary = '';
    if (!isDupOfIntro && rawSummary) {
      const sents = rawSummary.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
      if (sents.length) {
        if (sents[0].length <= 210) {
          shortSideNote = sents[0];
          fullRestSummary = sents.slice(1).join(' ');
        } else {
          shortSideNote = blk.intendedUsers
            ? `For ${String(blk.intendedUsers).replace(/\.$/, '').charAt(0).toLowerCase()}${String(blk.intendedUsers).replace(/\.$/, '').slice(1)}.`
            : '';
          fullRestSummary = rawSummary;
        }
      }
    } else if (blk.intendedUsers) {
      shortSideNote = `For ${String(blk.intendedUsers).replace(/\.$/, '').charAt(0).toLowerCase()}${String(blk.intendedUsers).replace(/\.$/, '').slice(1)}.`;
    }

    // Rich full-width website-specific bullets (zero HTML/HTTPS/audit noise in reading mode!)
    const sideLow = shortSideNote.toLowerCase();
    const candidateLines = [
      ...(Array.isArray(blk.visibleSections) ? blk.visibleSections : []),
      ...(Array.isArray(blk.domFacts) ? blk.domFacts : []),
      ...(Array.isArray(blk.importantFeatures) ? blk.importantFeatures : []),
    ]
      .map((line) => itemToText(line).replace(/\s*\(unverified\)\.?/gi, '').replace(/\s*\(backend[^)]*\)/gi, '').trim())
      .filter((line) => {
        if (!line || line.length < 10) return false;
        if (!auditMode && isDeveloperNoiseLine(line)) return false;
        if (sideLow && sideLow.includes(line.toLowerCase().slice(0, 32))) return false;
        return true;
      });
    const fullWidthBullets = dedupeLines(candidateLines, 5);

    // Deduplicate extra section links cleanly (never repeat "GramaSeva ↗ GramaSeva ↗"!)
    const seenExtraLbls = new Set();
    const extraLinks = extras.map((ex, ei) => {
      const exCap = buildShotCaption(ex, cleanRowTitle);
      let shortSec = String(ex.section || `View ${ei + 2}`).replace(/\s*\([^)]*\)\s*$/, '').trim().slice(0, 28);
      if (!shortSec || seenExtraLbls.has(shortSec.toLowerCase())) {
        shortSec = `Section ${ei + 2}`;
      }
      seenExtraLbls.add(shortSec.toLowerCase());
      return (
        `<button type="button" class="wir-inline-shot wir-shot-trigger" ` +
          `data-screenshot-id="${esc(ex.screenshotId)}" data-full-src="${esc(ex.dataUrl)}" data-caption="${esc(exCap)}" ` +
          `data-source-url="${esc(href)}" data-attribution="Captured from ${esc(blk.url || '')}">` +
          `${esc(shortSec)} ↗</button>`
      );
    }).join('');

    const uncert = auditMode
      ? (Array.isArray(blk.uncertainties) ? blk.uncertainties : []).filter((u) => !/^Vision model note:/i.test(String(u)) && !/Hidden backend behavior/i.test(String(u)))
      : [];

    const hasDetailBelow = Boolean(fullRestSummary || fullWidthBullets.length || extraLinks || uncert.length);

    return (
      `<article class="wir-row" id="wir-page-${esc(blk.pageId)}" data-page-id="${esc(blk.pageId)}">` +
        `<div class="wir-row-top">` +
          `<div class="wir-row-media">${thumbHtml}</div>` +
          `<div class="wir-row-summary">` +
            `<div class="wir-row-head">` +
              `<h3 class="wir-row-title">${idx + 1}. ${esc(cleanRowTitle)}</h3>` +
              (href ? `<a class="wir-inline-cite" href="${esc(href)}" target="_blank" rel="noopener noreferrer" title="${esc(href)}">[${idx + 1}]</a>` : '') +
            `</div>` +
            (shortSideNote ? `<p class="wir-row-lead">${esc(shortSideNote)}</p>` : '') +
            (extraLinks ? `<div class="wir-row-shots">${extraLinks}</div>` : '') +
          `</div>` +
        `</div>` +
        (hasDetailBelow
          ? `<div class="wir-row-detail">` +
              (fullRestSummary ? `<p class="wir-detail-prose">${esc(fullRestSummary)}</p>` : '') +
              (fullWidthBullets.length
                ? `<ul class="wir-detail-bullets">${fullWidthBullets.map((h) => `<li>${esc(h)}</li>`).join('')}</ul>`
                : '') +
              (uncert.length ? `<p class="wir-row-warn">Note: ${esc(uncert[0])}</p>` : '') +
            `</div>`
          : '') +
      `</article>`
    );
  }

  function renderTimingChart(bars) {
    const clean = (Array.isArray(bars) ? bars : []).filter((b) => typeof b.value === 'number' && b.value > 0);
    if (!clean.length) return '';
    const maxV = Math.max(...clean.map((b) => b.value), 1);
    const h = clean.length * 28 + 16;
    const rows = clean.map((b, i) => {
      const y = 8 + i * 28;
      const bw = Math.max(10, Math.round((b.value / maxV) * 460));
      return `<text x="0" y="${y + 15}" fill="#a1a1aa" font-size="11.5" font-family="DM Mono,monospace">${esc(b.label)}</text>` +
        `<rect x="64" y="${y + 4}" width="${bw}" height="14" rx="3" fill="#e4e4e7" fill-opacity="0.86"/>` +
        `<text x="${74 + bw}" y="${y + 15}" fill="#f4f4f5" font-size="11.5" font-family="DM Mono,monospace">${esc(b.value)} ms</text>`;
    }).join('');
    return `<div class="wir-diagram-box"><svg viewBox="0 0 640 ${h}" role="img" aria-label="Measured page timing breakdown">${rows}</svg></div>`;
  }

  function renderWorkflowSvg(nodes) {
    const clean = (Array.isArray(nodes) ? nodes : []).slice(0, 5);
    if (clean.length < 2) return '';
    const nw = 152;
    const gap = 24;
    const totalW = clean.length * nw + (clean.length - 1) * gap + 12;
    const inner = clean.map((n, i) => {
      const x = 6 + i * (nw + gap);
      const arr = i > 0 ? `<line x1="${x - gap + 4}" y1="28" x2="${x - 4}" y2="28" stroke="#71717a" stroke-width="1.5"/><polygon points="${x - 8},24 ${x - 2},28 ${x - 8},32" fill="#71717a"/>` : '';
      const stroke = n.ok ? 'rgba(255,255,255,0.34)' : '#f59e0b';
      return `${arr}<rect x="${x}" y="8" width="${nw}" height="40" rx="6" fill="#141418" stroke="${stroke}" stroke-width="1.2"/>` +
        `<text x="${x + nw / 2}" y="25" text-anchor="middle" fill="#71717a" font-size="9" font-family="DM Mono,monospace">STEP ${i + 1}</text>` +
        `<text x="${x + nw / 2}" y="39" text-anchor="middle" fill="#f4f4f5" font-size="11" font-family="Inter,sans-serif">${esc(shortLabel(n.label, 20))}</text>`;
    }).join('');
    return `<div class="wir-diagram-box"><svg viewBox="0 0 ${totalW} 56" role="img" aria-label="Observed user journey diagram">${inner}</svg></div>`;
  }

  function extractKeyFacts(pageBlocks, purpose = '') {
    const corpus = [
      purpose,
      ...(Array.isArray(pageBlocks) ? pageBlocks : []).flatMap((b) => [
        b.summary || '',
        ...(Array.isArray(b.visibleSections) ? b.visibleSections : []),
        ...(Array.isArray(b.domFacts) ? b.domFacts : []),
      ]),
    ].join(' ');
    const patterns = [
      /\b(?:Est\.?|Established|Founded)\s+(?:in\s+)?((?:18|19|20)\d{2})\b/i,
      /\b(NAAC\s+[A-C]\+?(?:\s*\([0-9.]+\/?\d?\))?)/i,
      /\b(\d[\d,]*\+\s*(?:villages?|faculty|graduates?|students?|placement\s+offers?|offers?|publications?|patents?|MOUs?|start-?ups?|programs?|courses?|departments?|acres?))/gi,
      /\b(\d+\s*[- ]acres?)\b/i,
      /\b(UGC\s+autonomous(?:\s+since\s+\d{4})?)/i,
      /\b(English\s+and\s+Telugu|EN\s*(?:&|\/)\s*Telugu)/i,
      /\b(₹\s?[\d.]+\s*(?:Cr|Crore|Lakh)|[\d.]+\s*Cr\s+funded\s+projects?)/i,
    ];
    const facts = [];
    const seen = new Set();
    const push = (raw) => {
      const clean = String(raw || '').replace(/\s+/g, ' ').trim();
      if (!clean || clean.length < 4 || clean.length > 36) return;
      const k = clean.toLowerCase();
      if (seen.has(k)) return;
      seen.add(k);
      facts.push(clean);
    };
    for (const pat of patterns) {
      if (pat.global) {
        let m;
        while ((m = pat.exec(corpus)) !== null && facts.length < 8) push(m[1] || m[0]);
      } else {
        const m = corpus.match(pat);
        if (m) push(m[1] ? (pat.source.startsWith('\\b(?:Est') ? `Est. ${m[1]}` : m[1]) : m[0]);
      }
      if (facts.length >= 6) break;
    }
    return facts.slice(0, 6);
  }

  function renderRelatedOnlineHtml(items = []) {
    const clean = (Array.isArray(items) ? items : []).filter((x) => safeHttpUrl(x && x.url)).slice(0, 4);
    if (!clean.length) return '';
    return (
      `<section class="wir-related">` +
        `<div class="wir-sources-h">Related online sources</div>` +
        `<ul class="wir-related-list">${clean.map((it) => {
          const dom = it.host || '';
          return `<li><a href="${esc(safeHttpUrl(it.url))}" target="_blank" rel="noopener noreferrer">${esc(it.title || dom || it.url)}</a>${dom ? ` <span class="wir-src-dom">· ${esc(dom)}</span>` : ''}</li>`;
        }).join('')}</ul>` +
      `</section>`
    );
  }

  function renderStructuredResultHtml(data) {
    if (!data || !data.ok) {
      return `<div class="wir-callout is-warn">Could not inspect website: ${esc((data && data.error) || 'Unknown error')}</div>`;
    }

    const blocks = Array.isArray(data.contentBlocks) ? data.contentBlocks : [];
    const pageBlocks = blocks.filter((b) => b.type === 'page_explanation');
    const cites = Array.isArray(data.citations) ? data.citations : [];
    const rep = data.adaptiveReport || {};
    const w = rep.website || {};
    const ov = rep.overview || {};
    const cov = rep.coverage || data.discoverySummary || {};
    const audit = data.overallAudit || {};
    const perf = audit.performance || {};
    const func = audit.functionality || {};
    const rel = audit.technicalReliability || {};
    const tc = data.testConditions || null;
    const findings = Array.isArray(rep.findings) ? rep.findings : [];
    const extraPages = Array.isArray(data.additionalPages) ? data.additionalPages : [];
    const cmpBlk = blocks.find((b) => b.type === 'comparison');

    if (data.auditContext && typeof window !== 'undefined') {
      try {
        window.__cogniActiveWebsiteAudit = data.auditContext;
        sessionStorage.setItem('cogni_active_website_audit_v1', JSON.stringify(data.auditContext).slice(0, 120000));
      } catch {}
    }

    const auditMode = isAuditMode(rep.query || data.query || '');
    const siteTitle = w.name || pageBlocks[0]?.title || 'Website';
    const siteUrl = safeHttpUrl(w.url || pageBlocks[0]?.url || '');
    const catLabel = w.primaryLabel || (w.categories || []).map((c) => c.label)[0] || 'Website';
    const shotCount = Number(data.screenshotsCount || cov.screenshots || 0);
    const inspectedCount = Number(cov.inspected || pageBlocks.length);
    const discoveredCount = Number(cov.discovered || pageBlocks.length);
    const highFindings = findings.filter((f) => f.priority === 'High' || f.priority === 'Critical');
    const fmtMs = (v) => (typeof v === 'number' && Number.isFinite(v)) ? `${v} ms` : 'Unavailable';

    // Show upfront defect alert ONLY when user asked for an audit/review (never interrupt normal website reading!)
    const alertParts = [];
    if (auditMode) {
      if (rel.failedRequests > 0) alertParts.push(`${rel.failedRequests} failed network request${rel.failedRequests === 1 ? '' : 's'}`);
      if (rel.consoleErrors > 0) alertParts.push(`${rel.consoleErrors} console error${rel.consoleErrors === 1 ? '' : 's'}`);
      if (rel.brokenImages > 0) alertParts.push(`${rel.brokenImages} broken image${rel.brokenImages === 1 ? '' : 's'}`);
      if (!alertParts.length && highFindings.length) alertParts.push(highFindings[0].title);
    }
    const upfrontAlert = alertParts.length
      ? `<p class="wir-alert-line"><strong>Needs attention first:</strong> ${esc(alertParts.join(' · '))}.</p>`
      : '';

    const globalCtx = JSON.stringify({
      site: siteUrl, name: siteTitle, purpose: w.purpose || '', primaryLabel: w.primaryLabel || '',
      findings: findings.map((f) => `${f.priority}: ${f.title}`),
      pages: pageBlocks.map((b) => `${b.title} (${b.url})`),
      nextPage: extraPages[0] ? extraPages[0].url : '',
    });

    // Main findings rows (concise, directly visible — never hidden!)
    const findingsRowsHtml = findings.slice(0, 5).map((f) => {
      const sCls = f.priority === 'High' || f.priority === 'Critical' ? 'is-high' : (f.priority === 'Medium' ? 'is-medium' : 'is-low');
      const matchPage = pageBlocks.find((b) => b.url === f.pageUrl || b.title === f.pageTitle);
      const ctx = JSON.stringify({ site: siteUrl, purpose: w.purpose || '', finding: f.title, observed: f.observed, pageUrl: f.pageUrl, recommendation: f.recommendation });
      return (
        `<div class="wir-finding-item" data-wir-prio="${esc(f.priority)}">` +
          `<div class="wir-finding-item-head">` +
            `<span class="wir-sev ${sCls}">${esc(f.priority)}</span>` +
            `<span class="wir-finding-name">${esc(f.title)}</span>` +
          `</div>` +
          `<p class="wir-finding-desc">${esc(f.observed)} ${f.recommendation ? `<strong>Fix:</strong> ${esc(f.recommendation)}` : ''}</p>` +
          `<div class="wir-finding-actions">` +
            (matchPage ? `<button type="button" class="wir-link-btn" data-wir-jump="${esc(matchPage.pageId)}">Jump to page</button>` : '') +
            `<button type="button" class="wir-link-btn" data-wir-action="explain" data-wir-ctx="${esc(ctx)}">Explain</button>` +
            `<button type="button" class="wir-link-btn" data-wir-action="improve" data-wir-ctx="${esc(ctx)}">Show fix</button>` +
          `</div>` +
        `</div>`
      );
    }).join('');

    const worksWellLine = Array.isArray(ov.whatWorksWell) && ov.whatWorksWell.length
      ? `<p class="wir-good-line"><strong>Working well:</strong> ${esc(ov.whatWorksWell.slice(0, 3).map((x) => x.replace(/\.$/, '')).join(' · '))}.</p>`
      : '';

    // Detailed technical tables (tucked neatly inside collapsible drawer)
    const funcRows = (Array.isArray(func.tests) ? func.tests : []).map((t) => {
      const cls = t.status === 'Passed' ? 'is-pass' : (t.status === 'Failed' ? 'is-fail' : (t.status === 'Blocked' ? 'is-block' : 'is-skip'));
      return [t.page, t.name, { __raw: `<span class="wir-status ${cls}">${esc(t.status)}</span>` }, t.detail];
    });
    const seoRows = pageBlocks.filter((b) => b.seoA11y).map((b) => {
      const s = b.seoA11y;
      return [b.title, s.hasTitle ? 'Yes' : 'Missing', s.hasMetaDesc ? 'Yes' : 'Missing', s.hasCanonical ? 'Yes' : 'No', s.hasLangAttr ? 'Yes' : 'Missing', String(s.h1Count || 0), String(s.missingAltCount || 0), String(s.unlabeledInputsCount || 0)];
    });
    const techSummaryBits = [];
    if (perf.measuredPages > 0 && typeof perf.lcpMs === 'number') techSummaryBits.push(`LCP ${perf.lcpMs}ms`);
    if (perf.measuredPages > 0 && typeof perf.transferSizeKb === 'number') techSummaryBits.push(`${perf.transferSizeKb} KB`);
    if (funcRows.length) techSummaryBits.push(`${funcRows.length} checks`);
    if (findings.length) techSummaryBits.push(`${findings.length} finding${findings.length === 1 ? '' : 's'}`);

    const leadPurpose = String(w.purpose || pageBlocks[0]?.summary || '').trim();
    const introSub = [
      siteUrl ? `<a class="wir-domain-link" href="${esc(siteUrl)}" target="_blank" rel="noopener noreferrer">${esc(w.hostname || siteUrl)} ↗</a>` : '',
      esc(catLabel),
      `${inspectedCount}${discoveredCount > inspectedCount ? ` of ${discoveredCount}` : ''} page${inspectedCount === 1 ? '' : 's'} read`,
      shotCount ? `${shotCount} screenshot${shotCount === 1 ? '' : 's'}` : 'text/DOM mode',
    ].filter(Boolean).join(' · ');

    const keyFacts = extractKeyFacts(pageBlocks, leadPurpose);
    const keyFactsHtml = keyFacts.length
      ? `<div class="wir-facts" aria-label="Key highlights">${keyFacts.map((kf) => `<span class="wir-fact-chip">${esc(kf)}</span>`).join('')}</div>`
      : '';

    const html =
      `<article class="wir-report" aria-label="Website Reading Summary">` +
        // Clean, borderless intro directly on chat canvas
        `<header class="wir-intro">` +
          `<p class="wir-intro-lead">I read <strong>${esc(siteTitle)}</strong>. ${esc(leadPurpose)}</p>` +
          `<p class="wir-intro-meta">${introSub}</p>` +
          keyFactsHtml +
          upfrontAlert +
        `</header>` +

        // Section 1: Compact thumbnail-LEFT / content-RIGHT rows (same horizontal layout on mobile & desktop!)
        `<section class="wir-section" id="wir-s01">` +
          `<h2 class="wir-h2">${esc(pickAdaptiveSectionTitle(w.primaryType, siteTitle, pageBlocks.length))}</h2>` +
          `<div class="wir-rows">` +
            pageBlocks.map((b, i) => renderCompactPageRow(b, i, leadPurpose.toLowerCase(), w.hostname || '', auditMode)).join('') +
          `</div>` +
        `</section>` +

        // Adaptive full-width overview synthesis (strictly website-related content, natural ChatGPT style!)
        ((() => {
          const allFeatures = dedupeLines(
            pageBlocks.flatMap((b) => Array.isArray(b.importantFeatures) ? b.importantFeatures : [])
              .map((x) => itemToText(x).replace(/\s*\(unverified\)\.?/gi, '').replace(/\s*\(backend[^)]*\)/gi, '').trim())
              .filter((x) => x.length >= 12 && (auditMode || !isDeveloperNoiseLine(x))),
            5
          );
          const flowNotes = Array.isArray(rep.websiteConcept?.pageConnections)
            ? rep.websiteConcept.pageConnections.filter((c) => c && c.title && c.role).slice(0, 4)
            : [];
          if (!allFeatures.length && !flowNotes.length) return '';
          return (
            `<section class="wir-section wir-synthesis">` +
              `<h2 class="wir-h2">How ${esc(shortLabel(siteTitle, 38))} works &amp; what you can do</h2>` +
              (flowNotes.length
                ? `<p class="wir-detail-prose">${esc(flowNotes.map((c) => `${c.title}: ${String(c.role).replace(/\.$/, '')}`).join(' · '))}.</p>`
                : '') +
              (allFeatures.length
                ? `<ul class="wir-detail-bullets">${allFeatures.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>`
                : '') +
            `</section>`
          );
        })()) +

        // Section 2: Key findings shown directly ONLY in audit/review mode (never pollute normal website reading!)
        (auditMode && (findings.length || worksWellLine)
          ? `<section class="wir-section" id="wir-s02">` +
              `<h2 class="wir-h2">2. Key findings &amp; quick takeaways</h2>` +
              worksWellLine +
              (findingsRowsHtml
                ? `<div class="wir-findings-list">${findingsRowsHtml}</div>`
                : `<p class="wir-muted-line">No high-confidence defects detected during passive read-only inspection.</p>`) +
            `</section>`
          : '') +

        // Collapsible deep technical audit (closed by default; neutral label in content-reading mode)
        `<details class="wir-details">` +
          `<summary class="wir-details-summary">` +
            `<span>${auditMode ? 'Technical details, performance &amp; full audit' : 'More pages &amp; technical details'}</span>` +
            `<span class="wir-details-meta">${esc(auditMode ? (techSummaryBits.join(' · ') || 'Expand') : (extraPages.length ? `${extraPages.length} more pages` : 'Optional'))}</span>` +
          `</summary>` +
          `<div class="wir-details-body">` +
            `<nav class="wir-toc" aria-label="Audit sections">` +
              `<a class="wir-toc-link" href="#wir-d-perf">Performance</a>` +
              `<a class="wir-toc-link" href="#wir-d-flow">User journey</a>` +
              `<a class="wir-toc-link" href="#wir-d-func">Functional checks</a>` +
              `<a class="wir-toc-link" href="#wir-d-seo">SEO &amp; A11y</a>` +
              `<a class="wir-toc-link" href="#wir-d-sec">Security</a>` +
            `</nav>` +

            `<div class="wir-actions" style="margin:12px 0 18px;">` +
              `<button type="button" class="wir-btn is-primary" data-wir-action="fix_plan" data-wir-ctx="${esc(globalCtx)}">Generate fix plan</button>` +
              (pageBlocks.length >= 2 ? `<button type="button" class="wir-btn" data-wir-action="compare_pages" data-wir-ctx="${esc(globalCtx)}">Compare pages</button>` : '') +
              (extraPages.length ? `<button type="button" class="wir-btn" data-wir-action="inspect_remaining" data-wir-pending="${esc(JSON.stringify(extraPages.slice(0, 3).map((x) => x.url)))}">Inspect remaining (${extraPages.length})</button>` : '') +
            `</div>` +

            `<div class="wir-sub-block" id="wir-d-perf">` +
              `<h3 class="wir-sub-h">Performance Analysis</h3>` +
              (perf.measuredPages > 0 && perf.measurementSource !== 'http_fallback'
                ? renderTimingChart(rep.components?.perfBars) +
                  renderTable(['Metric', 'Value', 'Context'], [
                    ['TTFB', fmtMs(perf.ttfbMs), 'Response start'],
                    ['DOMContentLoaded', fmtMs(perf.domContentLoadedMs), 'DOM parsed'],
                    ['DOM Complete', fmtMs(perf.domCompleteMs), 'domComplete'],
                    ['Full Load', fmtMs(perf.loadTimeMs), 'loadEventEnd'],
                    ['FCP', fmtMs(perf.fcpMs), 'First Contentful Paint'],
                    ['LCP', fmtMs(perf.lcpMs), 'Largest Contentful Paint'],
                    ['CLS', typeof perf.cls === 'number' ? String(perf.cls) : 'Unavailable', 'Target ≤ 0.1'],
                    ['INP', 'Unavailable', 'Requires live interaction'],
                    ['Requests / Transfer', `${perf.resourceCount ?? 'N/A'} req · ${perf.transferSizeKb ?? 'N/A'} KB`, perf.largeAssets?.length ? `Heavy: ${perf.largeAssets.map((a) => `${a.name} (${a.kb} KB)`).join(', ')}` : 'No assets ≥ 200 KB'],
                  ]) +
                  (tc ? `<p class="wir-muted-line" style="font-size:12px;">Test conditions: ${esc(tc.browser)} (${esc(tc.executionMode || 'browser_cdp')}) · Desktop ${esc(tc.desktopViewport)} · Mobile ${esc(tc.mobileViewport)} · ${esc(tc.networkCondition)} · Pages: ${Number(tc.sampleCount) || 0}.</p>` : '')
                : (perf.measuredPages > 0 && perf.measurementSource === 'http_fallback'
                  ? `<p class="wir-muted-line"><strong>Degraded HTTP/DOM mode:</strong> Live browser rendering metrics (DOMContentLoaded, DOM Complete, FCP, LCP, CLS, INP) are unavailable without Chromium. Raw HTTP fetch time: ${fmtMs(perf.httpElapsedMs)} · HTML payload: ${perf.transferSizeKb ?? 'N/A'} KB.</p>` +
                    (tc && tc.browserError ? `<p class="wir-muted-line" style="font-size:12px;">Browser fallback reason: ${esc(tc.browserError)}</p>` : '')
                  : `<p class="wir-muted-line">Performance API measurements are unavailable in this runtime.</p>`)) +
            `</div>` +

            `<div class="wir-sub-block" id="wir-d-flow">` +
              `<h3 class="wir-sub-h">Site Structure &amp; User Journey</h3>` +
              renderWorkflowSvg(rep.websiteConcept?.workflowNodes) +
              (cmpBlk && Array.isArray(cmpBlk.items) ? renderTable(['Page', 'Headings', 'Nav Links', 'Tables', 'Charts', 'Images Loaded', 'Screenshot'], cmpBlk.items.map((it) => [it.title, it.headingsCount, it.navCount, it.tablesCount, it.chartsCount, it.imagesLoaded, it.visualInspected ? 'Captured' : 'Unavailable'])) : '') +
            `</div>` +

            `<div class="wir-sub-block" id="wir-d-func">` +
              `<h3 class="wir-sub-h">Functional Testing (${func.passed || 0} passed · ${func.failed || 0} failed · ${func.notTested || 0} not tested)</h3>` +
              (funcRows.length ? renderTable(['Page', 'Check', 'Status', 'Observed Detail'], funcRows) : `<p class="wir-muted-line">No automated browser checks executed.</p>`) +
            `</div>` +

            `<div class="wir-sub-block" id="wir-d-seo">` +
              `<h3 class="wir-sub-h">Accessibility &amp; SEO</h3>` +
              (seoRows.length ? renderTable(['Page', 'Title', 'Meta Desc', 'Canonical', 'Lang', 'H1', 'Missing Alt', 'Unlabeled Inputs'], seoRows) : `<p class="wir-muted-line">No DOM SEO/accessibility telemetry captured.</p>`) +
            `</div>` +

            `<div class="wir-sub-block" id="wir-d-sec">` +
              `<h3 class="wir-sub-h">Security &amp; Scope Notes</h3>` +
              renderList([
                `Transport: ${rel.allHttps ? 'All inspected pages loaded over HTTPS.' : 'Mixed or non-HTTPS URL detected.'}`,
                `Access boundaries: ${rel.pagesRestricted || 0} restricted/blocked page(s) respected (no login/CAPTCHA bypass).`,
                `Robots policy: ${tc && tc.robotsRespected ? 'robots.txt Disallow rules respected.' : 'Standard crawl constraints applied.'}`,
                'Passive scope: Forms, payments, and active security scans were NOT executed.',
              ], 4) +
            `</div>` +

            (findings.length
              ? `<div class="wir-sub-block" id="wir-d-road"><h3 class="wir-sub-h">Improvement Roadmap</h3>` +
                  renderList(findings.map((f) => `${f.priority}: ${f.title} — ${f.recommendation}`), 6) +
                `</div>`
              : '') +

            (extraPages.length
              ? `<div class="wir-sub-block"><h3 class="wir-sub-h">Other Discovered Pages (Not Yet Read)</h3>` +
                  `<ul class="wir-list">${extraPages.map((p) => `<li><a href="${esc(safeHttpUrl(p.url))}" target="_blank" rel="noopener noreferrer" class="wir-plain-link">${esc(p.label || p.url)}</a> (${esc(p.category || 'subpage')})</li>`).join('')}</ul></div>`
              : '') +
          `</div>` +
        `</details>` +

        // Plain numbered clickable Sources & References
        `<footer class="wir-sources">` +
          `<div class="wir-sources-h">Sources &amp; References</div>` +
          `<ol class="wir-sources-list">${cites.filter((c) => safeHttpUrl(c.url)).map((c) => `<li><a href="${esc(safeHttpUrl(c.url))}" target="_blank" rel="noopener noreferrer">${esc(c.title || c.domain || c.url)}</a>${c.domain ? ` <span class="wir-src-dom">· ${esc(c.domain)}</span>` : ''}</li>`).join('')}</ol>` +
        `</footer>` +
      `</article>`;

    return html;
  }

  async function inspectViaSse(urls, query, opts = {}, onEvent = () => {}) {
    const r = await fetch('/api/visual-inspect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({ urls, query, stream: true, maxPages: opts.maxPages || 6, maxDepth: opts.maxDepth !== undefined ? opts.maxDepth : 2, captureMobile: Boolean(opts.captureMobile) }),
    });
    if (!r.ok) {
      const errTxt = await r.text().catch(() => '');
      throw new Error(`HTTP ${r.status}: ${errTxt.slice(0, 180)}`);
    }
    if (!r.body || typeof r.body.getReader !== 'function') {
      const json = await r.json();
      onEvent('result', json);
      return json;
    }
    const reader = r.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let finalResult = null;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const frames = buf.split(/\r?\n\r?\n/);
      buf = frames.pop() || '';
      for (const frame of frames) {
        let evName = 'message';
        let dataStr = '';
        for (const line of frame.split(/\r?\n/)) {
          if (line.startsWith('event:')) evName = line.slice(6).trim();
          else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
        }
        if (!dataStr) continue;
        try {
          const parsed = JSON.parse(dataStr);
          if (evName === 'result') finalResult = parsed;
          onEvent(evName, parsed);
        } catch {}
      }
    }
    return finalResult;
  }

  async function runIntoContainer(containerEl, userText, opts = {}) {
    const intent = detectVisualInspectIntent(userText);
    const urls = opts.urls || intent.urls;
    if (!urls || !urls.length) return null;
    containerEl.innerHTML = `<div class="wir-report"><div class="wir-progress"><span class="wir-prog-dot" aria-hidden="true"></span><span class="wir-prog-msg">Opening website…</span></div></div>`;
    const progMsg = containerEl.querySelector('.wir-prog-msg');
    try {
      const result = await inspectViaSse(urls, userText, { captureMobile: intent.captureMobile || opts.captureMobile, maxPages: opts.maxPages || 6 }, (ev, data) => {
        if ((ev === 'progress' || ev === 'screenshot') && data && data.message && progMsg) progMsg.textContent = data.message;
        else if (ev === 'error' && data && data.error && progMsg) progMsg.textContent = `Error: ${data.error}`;
      });
      const html = renderStructuredResultHtml(result);
      containerEl.innerHTML = html;
      // Non-blocking related online context lookup (only distinct external/related links; saved inside turn HTML!)
      let finalHtml = html;
      if (result && result.ok) {
        try {
          const repName = String(result.adaptiveReport?.website?.name || '').trim();
          const inspectedHosts = new Set((result.citations || []).map((c) => {
            try { return new URL(c.url).hostname.replace(/^www\./, '').toLowerCase(); } catch { return ''; }
          }).filter(Boolean));
          if (repName && repName.length >= 3) {
            const relRes = await Promise.race([
              fetch('/api/search', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ query: repName, limit: 5 }),
              }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
              new Promise((rs) => setTimeout(() => rs(null), 4500)),
            ]);
            const stopRel = new Set(['help','helpline','home','page','site','website','official','portal','app','web','platform','online','the','and','for','with','from','human','life','care','info','support','service','services','center','centre','india','provider','emergency','community','system','network']);
            const nameTokens = repName.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((t) => t.length >= 3 && !stopRel.has(t));
            const brandCore = Array.from(inspectedHosts)[0] ? Array.from(inspectedHosts)[0].split('.')[0].replace(/-/g, '') : '';
            const isFreeAppHost = /\.(?:vercel\.app|netlify\.app|github\.io|pages\.dev|web\.app)$/i.test(Array.from(inspectedHosts)[0] || '');
            const extras = ((relRes && Array.isArray(relRes.results)) ? relRes.results : []).filter((it) => {
              if (!it || !safeHttpUrl(it.url)) return false;
              let h = '';
              try { h = new URL(it.url).hostname.replace(/^www\./, '').toLowerCase(); } catch { return false; }
              if (!h || inspectedHosts.has(h) || /youtube\.com|facebook\.com|instagram\.com|nimh\.nih\.gov/i.test(h)) return false;
              const hay = `${it.title || ''} ${it.snippet || ''} ${h}`.toLowerCase();
              const domainMentioned = brandCore && brandCore.length >= 5 && !stopRel.has(brandCore) && hay.includes(brandCore);
              if (isFreeAppHost && !domainMentioned) return false;
              if (domainMentioned) return true;
              if (nameTokens.length < 2) return false;
              const matchedCount = nameTokens.filter((tk) => hay.includes(tk)).length;
              return matchedCount >= 2;
            }).slice(0, 3);
            const relHtml = renderRelatedOnlineHtml(extras);
            const sourcesEl = containerEl.querySelector('.wir-sources');
            if (relHtml && sourcesEl) {
              sourcesEl.insertAdjacentHTML('beforebegin', relHtml);
              finalHtml = containerEl.innerHTML;
            }
          }
        } catch {}
      }
      return { ok: Boolean(result && result.ok), html: finalHtml, result };
    } catch (err) {
      const errHtml = `<div class="wir-callout is-warn">Visual inspection failed: ${esc(err.message || 'Unknown error')}</div>`;
      containerEl.innerHTML = errHtml;
      return { ok: false, html: errHtml, error: err.message };
    }
  }

  function getSavedAuditContext() {
    if (typeof window !== 'undefined' && window.__cogniActiveWebsiteAudit) return window.__cogniActiveWebsiteAudit;
    try {
      const raw = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('cogni_active_website_audit_v1') : '';
      return raw ? JSON.parse(raw) : null;
    } catch { return null; }
  }

  function buildAuditContextForPrompt(userText = '') {
    const ctx = getSavedAuditContext();
    if (!ctx || !ctx.website) return '';
    const q = String(userText || '').toLowerCase();
    if (!/\b(?:website|site|page|homepage|feature|booking|register|registration|worker|service|weakness|issue|finding|improve|performance|ttfb|lcp|fcp|cls|seo|accessibility|compare|audit|dashboard)\b/i.test(q)) return '';
    return `[VERIFIED WEBSITE AUDIT EVIDENCE FOR ${ctx.website.name} (${ctx.website.url}) — cite ONLY verified facts]\n${JSON.stringify(ctx).slice(0, 7500)}`;
  }

  if (typeof document !== 'undefined' && !document.__wirBound) {
    document.__wirBound = true;
    document.addEventListener('click', (e) => {
      const t = e.target;
      if (!t || !t.closest) return;
      const toc = t.closest('.wir-toc-link');
      if (toc) {
        const id = (toc.getAttribute('href') || '').slice(1);
        const dest = id && document.getElementById(id);
        if (dest) { e.preventDefault(); dest.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
        return;
      }
      const zoomBtn = t.closest('[data-wir-zoom-id]');
      if (zoomBtn) {
        e.preventDefault(); e.stopPropagation();
        const sid = zoomBtn.getAttribute('data-wir-zoom-id');
        const wrap = document.querySelector(`.wir-shot-trigger[data-screenshot-id="${sid}"]`);
        if (wrap && root?.CogniVisualEngine?.openLightboxFromTrigger) root.CogniVisualEngine.openLightboxFromTrigger(wrap);
        return;
      }
      const jumpBtn = t.closest('[data-wir-jump]');
      if (jumpBtn) {
        e.preventDefault();
        const target = document.getElementById(`wir-page-${jumpBtn.getAttribute('data-wir-jump')}`);
        if (target) { target.scrollIntoView({ behavior: 'smooth', block: 'start' }); target.classList.add('is-flash'); setTimeout(() => target.classList.remove('is-flash'), 1200); }
        return;
      }
      const actBtn = t.closest('[data-wir-action]');
      if (actBtn) {
        e.preventDefault(); e.stopPropagation();
        const act = actBtn.getAttribute('data-wir-action');
        if (act === 'inspect_remaining') {
          let pending = [];
          try { pending = JSON.parse(actBtn.getAttribute('data-wir-pending') || '[]'); } catch {}
          if (pending[0] && typeof root.cogniSubmitPrompt === 'function') root.cogniSubmitPrompt(`Inspect and evaluate ${pending[0]}`);
          return;
        }
        let ctx = {};
        try { ctx = JSON.parse(actBtn.getAttribute('data-wir-ctx') || '{}'); } catch {}
        const refLabel = (u) => String(u || '').replace(/^https?:\/\//i, '').replace(/\/+$/, '');
        let prompt = '';
        if (act === 'explain') prompt = `Explain this website audit finding for ${refLabel(ctx.site) || 'this website'} in simple practical detail using the evidence already collected (do not re-browse the website):\n- Finding: ${ctx.finding}\n- Observed: ${ctx.observed}\n- Affected page: ${refLabel(ctx.pageUrl)}\n- Suggested fix: ${ctx.recommendation}`;
        else if (act === 'improve') prompt = `Show concrete, actionable improvements to fix "${ctx.finding}" on ${refLabel(ctx.pageUrl || ctx.site)} (do not re-browse the website). Evidence: ${ctx.observed}`;
        else if (act === 'fix_plan') prompt = `Generate a prioritized implementation fix plan for ${ctx.name || refLabel(ctx.site)} (${ctx.primaryLabel || 'website'}) addressing these findings (do not re-browse the website):\n${(ctx.findings || []).map((x) => `- ${x}`).join('\n')}`;
        else if (act === 'compare_pages') prompt = `Compare the inspected pages of ${ctx.name || refLabel(ctx.site)} by purpose, clarity, and user journey (do not re-browse the website):\n${(ctx.pages || []).map((x) => `- ${refLabel(x)}`).join('\n')}`;
        if (prompt && typeof root.cogniSubmitPrompt === 'function') root.cogniSubmitPrompt(prompt);
        return;
      }
      const shot = t.closest('.wir-shot-trigger, .cvr-shot-wrap');
      if (shot) {
        e.preventDefault(); e.stopPropagation();
        if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
        if (root?.CogniVisualEngine?.openLightboxFromTrigger) root.CogniVisualEngine.openLightboxFromTrigger(shot);
      }
    }, true);

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const shot = e.target && e.target.closest ? e.target.closest('.wir-shot-trigger, .cvr-shot-wrap') : null;
      if (!shot) return;
      e.preventDefault(); e.stopPropagation();
      if (root?.CogniVisualEngine?.openLightboxFromTrigger) root.CogniVisualEngine.openLightboxFromTrigger(shot);
    }, true);
  }

  const ENTITY_SITE_SIGNAL_RE = /\b(?:official\s+(?:web)?site|web\s*site|portal|homepage|college|university|institute|academy|polytechnic|iit|nit|iiit|bits|hospital|municipality|panchayat|government\s+portal)\b/i;
  const ENTITY_IMAGE_ONLY_RE = /\b(?:images?|photos?|pictures?|pics?|logos?|wallpapers?|draw|generate\s+(?:an?\s+)?image|create\s+(?:an?\s+)?image)\b/i;
  const ENTITY_CONCEPT_SKIP_RE = /^(?:write|debug|fix|refactor|solve|calculate|compute|create|build|design|compare|list|give\s+me\s+\d+)\b|\b(?:c\s+program|python|javascript|java|sql|html|css|algorithm|equation|integral|derivative|vs\.?\b|difference\s+between|history\s+of)\b/i;
  const NON_OFFICIAL_HOST_RE = /(?:wikipedia\.org|wikidata\.org|youtube\.com|facebook\.com|instagram\.com|twitter\.com|x\.com|linkedin\.com|reddit\.com|quora\.com|shiksha\.com|collegedunia\.com|careers360\.com|justdial\.com|indiamart\.com|glassdoor\.com|indeed\.com|pinterest\.com)/i;
  const ENTITY_STOP_RE = /^(?:about|official|website|websites|webpage|site|url|link|portal|homepage|info|information|details|tell|me|give|find|show|open|visit|read|explain|check|please|what|is|the|of|for|and|in|on|college|university|institute|school|academy|engineering|technology)$/;

  function detectEntityWebsiteIntent(text) {
    const q = String(text || '').trim();
    if (!q || q.length < 4 || q.length > 140 || /\n/.test(q)) return { shouldDiscover: false };
    if (extractUrls(q).length) return { shouldDiscover: false };
    if (ENTITY_IMAGE_ONLY_RE.test(q)) return { shouldDiscover: false };
    if (ENTITY_CONCEPT_SKIP_RE.test(q)) return { shouldDiscover: false };
    if (!ENTITY_SITE_SIGNAL_RE.test(q)) return { shouldDiscover: false };
    // Avoid triggering on generic definitional questions like "what is a college?" or "what is a website?"
    if (/^(?:what|define|explain)\s+(?:is|are)\s+(?:a|an|the)?\s*(?:college|university|website|portal|homepage|institute)\b/i.test(q)) {
      return { shouldDiscover: false };
    }
    return { shouldDiscover: true };
  }

  function pickBestOfficialUrl(results, query) {
    const list = Array.isArray(results) ? results : [];
    const tokens = String(query || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 2 && !ENTITY_STOP_RE.test(t));
    let best = null;
    let bestScore = -999;
    for (const item of list) {
      const url = safeHttpUrl(item && item.url);
      if (!url) continue;
      let host = '';
      try { host = new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { continue; }
      if (NON_OFFICIAL_HOST_RE.test(host)) continue;
      const hay = `${host} ${item.title || ''}`.toLowerCase();
      if (tokens.length && !tokens.some((tk) => hay.includes(tk))) continue;
      let score = 0;
      if (/\.(?:edu\.in|ac\.in|edu|gov\.in|gov)$/i.test(host)) score += 45;
      if (item.sourceTier === 'official') score += 30;
      if (item.provider === 'openalex_institutions' || item.provider === 'wikidata') score += 25;
      if (tokens.some((tk) => host.includes(tk))) score += 20;
      try {
        const p = new URL(url).pathname;
        if (p === '/' || p === '') score += 12;
        if (/login|signin|register|contact/i.test(p)) score -= 20;
      } catch {}
      if (score > bestScore) {
        bestScore = score;
        best = { url, title: item.title || host, host, score };
      }
    }
    return best && bestScore >= 20 ? best : null;
  }

  async function discoverAndRunIntoContainer(containerEl, userText, opts = {}) {
    if (!containerEl) return { ok: false, fallback: true };
    containerEl.innerHTML = `<div class="wir-report"><div class="wir-progress"><span class="wir-prog-dot" aria-hidden="true"></span><span class="wir-prog-msg">Finding official website…</span></div></div>`;
    try {
      const sr = await fetch('/api/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: userText, limit: 6 }),
      });
      if (!sr.ok) return { ok: false, fallback: true };
      const sj = await sr.json();
      const picked = pickBestOfficialUrl(sj && sj.results, userText);
      if (!picked || !picked.url) return { ok: false, fallback: true };
      const msgEl = containerEl.querySelector('.wir-prog-msg');
      if (msgEl) msgEl.textContent = `Opening official website ${picked.host}…`;
      const res = await runIntoContainer(containerEl, userText, { ...opts, urls: [picked.url], maxPages: opts.maxPages || 3 });
      if (res && res.ok) return { ...res, discoveredUrl: picked.url, discoveredHost: picked.host };
      return { ok: false, fallback: true };
    } catch {
      return { ok: false, fallback: true };
    }
  }

  const API = {
    extractUrls,
    detectVisualInspectIntent,
    detectEntityWebsiteIntent,
    pickBestOfficialUrl,
    discoverAndRunIntoContainer,
    renderStructuredResultHtml,
    inspectViaSse,
    runIntoContainer,
    getSavedAuditContext,
    buildAuditContextForPrompt,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  if (root) root.CogniVisualWebReader = API;
})(typeof window !== 'undefined' ? window : null);
