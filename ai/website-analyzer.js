'use strict';
/**
 * CogniSphere AI — Adaptive Website Classification, Finding Synthesis & Prioritization Engine
 * Zero-dependency structured analysis engine.
 *
 * Produces SHORT, NON-REPETITIVE, EVIDENCE-DRIVEN, WEBSITE-SPECIFIC reports:
 *   1. Multi-label website classification (12 categories + primary purpose + audience + priorities)
 *   2. Deduplicated prioritized findings (3–5 highest-impact items linked to real evidence & pages)
 *   3. Honest evidence tagging (Visually observed / Interaction tested / Technically measured /
 *      Inferred / recommended / Not tested / Unable to verify)
 *   4. Dynamic component selection (journey flow, perf chart, checklist, expandable pages)
 */

const CATEGORY_SIGNALS = [
  {
    id: 'marketplace',
    label: 'Marketplace / Job Platform',
    re: /\b(?:workers?|helpers?|contractors?|freelancers?|hire|directory|listings?|vendors?|post\s+(?:a\s+)?job|find\s+(?:a\s+)?(?:worker|service|local|plumber|electrician|mason|painter)|labour|grama|marketplace|talent|apply\s+now)\b/i,
    priorities: [
      'Service/worker discovery by category and location',
      'Worker or provider registration flow and clarity',
      'Trust, verification, and availability indicators',
      'Direct contact or booking path',
    ],
  },
  {
    id: 'ecommerce',
    label: 'E-commerce Store',
    re: /\b(?:add\s+to\s+cart|shopping\s+cart|checkout|buy\s+now|wishlist|price|₹|\$|€|£|shipping|delivery|returns?|products?|catalog|in\s+stock|discount|coupon)\b/i,
    priorities: [
      'Product discovery, search, and filtering',
      'Product pricing, specs, and availability clarity',
      'Cart, checkout, and payment transparency',
      'Delivery, warranty, and return policy visibility',
    ],
  },
  {
    id: 'college_university',
    label: 'College / University Website',
    re: /\b(?:college|university|campus|admissions?|departments?|faculty|placements?|alumni|b\.?tech|m\.?tech|degree|undergraduate|postgraduate|semester|syllabus|affiliation|principal|dean|hostel|library)\b/i,
    priorities: [
      'Academic courses, departments, and syllabus clarity',
      'Admissions eligibility, dates, and application process',
      'Campus facilities, faculty, and placement evidence',
      'Student services, notices, and contact accessibility',
    ],
  },
  {
    id: 'education',
    label: 'Educational Platform',
    re: /\b(?:courses?|curriculum|syllabus|lessons?|tutorials?|students?|enroll|enrol|learn(?:ing)?|quiz|certificate|assignments?|lectures?|academy|university|college|school|classroom)\b/i,
    priorities: [
      'Course discovery and syllabus clarity',
      'Student registration and onboarding flow',
      'Lesson readability and mobile learning UX',
      'Progress tracking and accessibility',
    ],
  },
  {
    id: 'portfolio',
    label: 'Portfolio / Personal Site',
    re: /\b(?:portfolio|my\s+work|selected\s+projects?|case\s+stud(?:y|ies)|about\s+me|resume|cv|skills|experience|freelance|designer|developer|photographer|hire\s+me)\b/i,
    priorities: [
      'Clarity and visual showcase of featured work',
      'Easy navigation across projects and case studies',
      'Skills, experience, and credibility evidence',
      'Direct contact or inquiry action',
    ],
  },
  {
    id: 'dashboard',
    label: 'Dashboard / Admin Panel',
    re: /\b(?:dashboard|analytics|metrics|kpi|reports?|overview|admin\s+panel|sidebar|workspace|chart|telemetry|monitoring|revenue|latency)\b/i,
    priorities: [
      'Data hierarchy and scannability of metrics/charts',
      'Navigation, filtering, and actionable controls',
      'Authentication boundary and state feedback',
      'Asset weight and responsiveness across viewports',
    ],
  },
  {
    id: 'saas',
    label: 'SaaS / Web Application',
    re: /\b(?:pricing|free\s+trial|start\s+free|get\s+started|api|documentation|docs|integrations?|enterprise|sign\s+in|log\s+in|sign\s+up|saas|platform|cloud|serverless|billing|plan)\b/i,
    priorities: [
      'Value proposition clarity on the first screen',
      'Pricing, plan limits, and call-to-action transparency',
      'Documentation and onboarding readiness',
      'Performance, reliability, and mobile layout',
    ],
  },
  {
    id: 'blog_news',
    label: 'News / Blog / Publication',
    re: /\b(?:articles?|breaking\s+news|published|editorial|author|byline|headlines?|newsletter|subscribe|read\s+more|latest\s+stories|blog|journal|magazine|archive)\b/i,
    priorities: [
      'Headline hierarchy and article reading comfort',
      'Publication dates, authorship, and source attribution',
      'Topic navigation and archive discoverability',
      'Asset weight, layout shifts, and mobile readability',
    ],
  },
  {
    id: 'government_public',
    label: 'Public / Standards / Government',
    re: /\b(?:government|ministry|official|public\s+service|citizen|municipal|panchayat|authority|registry|registries|standards?|rfc|protocol|domain\s+names?|policy|portal|schemes?)\b/i,
    priorities: [
      'Clear navigation to core public services and registries',
      'Plain-language guidance and form usability',
      'Credibility, official attribution, and HTTPS security',
      'Accessibility and lightweight mobile delivery',
    ],
  },
  {
    id: 'booking_reservation',
    label: 'Booking / Reservation',
    re: /\b(?:book\s+now|booking|reservation|schedule|appointment|check-?in|check-?out|availability|rooms?|tickets?|seats?|slots?|calendar)\b/i,
    priorities: [
      'Date/slot availability clarity',
      'Reservation flow steps and validation',
      'Pricing, cancellation, and confirmation transparency',
      'Mobile booking usability',
    ],
  },
  {
    id: 'community_social',
    label: 'Community / Social Platform',
    re: /\b(?:community|forum|discussions?|threads?|comments?|members?|groups?|events?|feed|posts?|join\s+(?:the\s+)?community|karma|upvotes?)\b/i,
    priorities: [
      'Discussion discovery and readability',
      'Contribution and moderation guidelines',
      'Account boundary clarity',
      'Mobile browsing comfort',
    ],
  },
  {
    id: 'business_service',
    label: 'Business / Service Website',
    re: /\b(?:services?|solutions?|clients?|consulting|agency|contact\s+us|our\s+team|testimonials?|request\s+(?:a\s+)?quote|enterprise|company)\b/i,
    priorities: [
      'Clear explanation of services offered',
      'Credibility signals and client context',
      'Easy inquiry or contact path',
      'Page speed and mobile presentation',
    ],
  },
  {
    id: 'landing_product',
    label: 'Product / Landing Page',
    re: /\b(?:features?|benefits?|faq|demo|launch|waitlist|early\s+access|download|try\s+now|how\s+it\s+works)\b/i,
    priorities: [
      'Immediate clarity of what the product does',
      'Primary call-to-action visibility',
      'Evidence/proof backing headline claims',
      'Fast first paint and clean mobile layout',
    ],
  },
];

function classifyWebsite(pages = []) {
  const combined = pages.map((p) => {
    const dom = p.dom || {};
    const navText = (dom.navigation || []).map((n) => n.text).join(' ');
    const headText = (dom.headings || []).map((h) => h.text).join(' ');
    const btnText = (dom.buttons || []).map((b) => b.text).join(' ');
    return `${p.title || ''} ${dom.metaDescription || ''} ${navText} ${headText} ${btnText} ${(dom.visibleText || '').slice(0, 2200)}`;
  }).join(' ');

  const scored = [];
  for (const cat of CATEGORY_SIGNALS) {
    const reGlobal = new RegExp(cat.re.source, 'gi');
    const hits = combined.match(reGlobal) || [];
    const uniqHits = new Set(hits.map((h) => h.toLowerCase()));
    const score = uniqHits.size * 2 + Math.min(hits.length, 6);
    if (uniqHits.size >= 2 || (uniqHits.size === 1 && hits.length >= 2)) {
      scored.push({ id: cat.id, label: cat.label, score, priorities: cat.priorities });
    }
  }
  scored.sort((a, b) => b.score - a.score);

  const picked = scored.length
    ? scored.slice(0, 2)
    : [{ id: 'general_info', label: 'Informational Website', score: 1, priorities: ['Purpose clarity', 'Navigation and readability', 'Page speed and reliability', 'Mobile usability'] }];

  const first = pages[0] || {};
  const firstDom = first.dom || {};
  const purpose = (first.explanation && first.explanation.summary)
    || firstDom.metaDescription
    || (firstDom.paragraphs && firstDom.paragraphs[0])
    || `Website titled "${first.title || first.url || 'Website'}".`;

  const audienceMap = {
    college_university: 'Prospective students, current students, parents, and recruiters',
    marketplace: 'People looking to discover providers/workers and providers registering their services',
    ecommerce: 'Online shoppers evaluating and purchasing products',
    education: 'Learners, students, and instructors accessing courses and resources',
    portfolio: 'Recruiters, clients, and collaborators reviewing past work',
    dashboard: 'Operators and analysts monitoring metrics, charts, and records',
    saas: 'Teams and developers evaluating product capabilities, docs, and pricing',
    blog_news: 'Readers browsing articles, updates, and published commentary',
    government_public: 'Citizens, organizations, and technical users accessing official information or registries',
    booking_reservation: 'Visitors checking availability and scheduling reservations',
    community_social: 'Members reading discussions and participating in community topics',
    business_service: 'Prospective clients evaluating services and inquiry options',
    landing_product: 'Visitors evaluating a product offer and deciding whether to take action',
    general_info: 'General visitors seeking clear information from the website',
  };

  const priorities = [];
  const seenP = new Set();
  for (const c of picked) {
    for (const pr of c.priorities) {
      if (!seenP.has(pr)) {
        seenP.add(pr);
        priorities.push(pr);
      }
      if (priorities.length >= 5) break;
    }
  }

  const cleanPurpose = String(purpose).replace(/\s+/g, ' ').trim();
  const cappedPurpose = cleanPurpose.length <= 480
    ? cleanPurpose
    : `${cleanPurpose.slice(0, 477).replace(/\s+\S*$/, '')}…`;
  return {
    categories: picked.map((c) => ({ id: c.id, label: c.label })),
    primaryType: picked[0].id,
    primaryLabel: picked[0].label,
    purpose: cappedPurpose,
    intendedAudience: audienceMap[picked[0].id] || audienceMap.general_info,
    priorities,
  };
}

function makeFindingKey(title) {
  return String(title || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function synthesizeAdaptiveReport({ pages = [], overallAudit = null, additionalPages = [], query = '' } = {}) {
  const validPages = Array.isArray(pages) ? pages : [];
  const home = validPages[0] || {};
  const classification = classifyWebsite(validPages);
  const rel = (overallAudit && overallAudit.technicalReliability) || {};
  const perf = (overallAudit && overallAudit.performance) || {};
  const func = (overallAudit && overallAudit.functionality) || {};

  let hostname = '';
  try { hostname = new URL(home.finalUrl || home.url || '').hostname.replace(/^www\./, ''); } catch { hostname = home.title || 'Website'; }
  const siteName = (home.title && home.title.length <= 56 ? home.title : hostname) || hostname;

  // Compact "What is working well" (max 3 distinct evidence-backed bullets)
  const whatWorksWell = [];
  const openedCount = validPages.filter((p) => p.accessStatus === 'ok').length;
  if (openedCount > 0 && rel.allHttps) whatWorksWell.push('Served cleanly over HTTPS across inspected pages.');
  if (rel.consoleErrors === 0 && perf.measuredPages > 0) whatWorksWell.push('Zero JavaScript console errors detected during loading.');
  if (typeof perf.lcpMs === 'number' && perf.lcpMs <= 1800) whatWorksWell.push(`Fast Largest Contentful Paint (${perf.lcpMs} ms average).`);
  if (validPages.some((p) => p.visualInspected)) whatWorksWell.push(`Visual layout verified with real screenshots across ${validPages.filter((p) => p.visualInspected).length} page(s).`);
  if (rel.brokenImages === 0 && validPages.some((p) => (p.dom?.images || []).length > 0)) whatWorksWell.push('All detected page images loaded without broken links.');

  // Prioritized, deduplicated findings (3–5 highest-impact, strictly evidence-linked)
  const rawFindings = [];
  const addFinding = (f) => {
    if (!f || !f.title) return;
    rawFindings.push({
      id: `fnd_${rawFindings.length + 1}`,
      priorityRank: f.priority === 'High' ? 3 : (f.priority === 'Medium' ? 2 : 1),
      ...f,
    });
  };

  // 1. Access / security / reliability failures first (NEVER hide these!)
  const restricted = validPages.filter((p) => p.accessStatus && p.accessStatus !== 'ok');
  if (restricted.length) {
    const r = restricted[0];
    addFinding({
      title: `Page access restricted (${r.accessStatus.replace(/_/g, ' ')})`,
      priority: 'High',
      category: 'security',
      evidenceType: 'Unable to verify',
      observed: `${restricted.length} page(s) could not be fully inspected (${r.finalUrl || r.url}).`,
      whyItMatters: 'Content and functionality behind access barriers cannot be audited or confirmed.',
      recommendation: 'Verify public accessibility or provide authorized access when auditing restricted routes.',
      pageUrl: r.finalUrl || r.url || '',
      pageTitle: r.title || r.url || '',
      screenshotId: r.screenshots?.[0]?.screenshotId || null,
      details: restricted.map((x) => `${x.finalUrl || x.url}: ${x.accessStatus} ${x.error ? `(${x.error})` : ''}`),
    });
  }

  if (rel.failedRequests > 0) {
    const samplePage = validPages.find((p) => (p.failedRequests || []).length > 0) || home;
    const reqList = (samplePage.failedRequests || []).slice(0, 4);
    addFinding({
      title: 'Failed network requests detected',
      priority: 'High',
      category: 'functionality',
      evidenceType: 'Technically measured',
      observed: `${rel.failedRequests} failed network request(s) occurred during headless browser loading (starting on ${samplePage.title || hostname}).`,
      whyItMatters: 'Failed requests can break assets, styles, API data, or user interactions silently.',
      recommendation: 'Inspect the failing URLs in DevTools Network panel, restore missing assets or fix blocked endpoints, and verify HTTP 200 responses.',
      pageUrl: samplePage.finalUrl || samplePage.url || '',
      pageTitle: samplePage.title || hostname,
      screenshotId: samplePage.screenshots?.[0]?.screenshotId || null,
      details: reqList.map((r) => `${r.url} — ${r.status ? `HTTP ${r.status}` : r.reason}`),
    });
  }

  if (rel.consoleErrors > 0) {
    const samplePage = validPages.find((p) => (p.consoleErrors || []).length > 0) || home;
    addFinding({
      title: 'JavaScript console errors on load',
      priority: 'High',
      category: 'functionality',
      evidenceType: 'Technically measured',
      observed: `${rel.consoleErrors} runtime error(s) logged during page loading.`,
      whyItMatters: 'Uncaught JS errors frequently break buttons, menus, forms, or client-side rendering.',
      recommendation: 'Resolve the logged runtime exceptions and re-verify key interactions with zero console errors.',
      pageUrl: samplePage.finalUrl || samplePage.url || '',
      pageTitle: samplePage.title || hostname,
      screenshotId: samplePage.screenshots?.[0]?.screenshotId || null,
      details: (samplePage.consoleErrors || []).slice(0, 5),
    });
  }

  if (rel.brokenImages > 0) {
    const samplePage = validPages.find((p) => (p.dom?.images || []).some((i) => !i.loaded)) || home;
    addFinding({
      title: 'Broken or unloaded images found',
      priority: 'Medium',
      category: 'design',
      evidenceType: 'Visually observed',
      observed: `${rel.brokenImages} image element(s) failed to finish loading across the inspected pages.`,
      whyItMatters: 'Broken thumbnails reduce visual polish, trust, and clarity for visitors.',
      recommendation: 'Replace dead image URLs with valid assets and provide clean fallback handling.',
      pageUrl: samplePage.finalUrl || samplePage.url || '',
      pageTitle: samplePage.title || hostname,
      screenshotId: samplePage.screenshots?.[0]?.screenshotId || null,
      details: (samplePage.dom?.images || []).filter((i) => !i.loaded).slice(0, 4).map((i) => i.src || i.alt || 'Unnamed image'),
    });
  }

  // 2. Real large-asset / CLS performance issues
  if (Array.isArray(perf.largeAssets) && perf.largeAssets.length > 0) {
    const top = perf.largeAssets[0];
    addFinding({
      title: `Heavy asset slows downloads (${top.name}, ${top.kb} KB)`,
      priority: top.kb >= 700 ? 'Medium' : 'Low',
      category: 'performance',
      evidenceType: 'Technically measured',
      observed: `${perf.largeAssets.length} asset(s) exceed 200 KB (average page transfer: ${perf.transferSizeKb ?? 'N/A'} KB across ${perf.resourceCount ?? 'N/A'} requests).`,
      whyItMatters: 'Large fonts, scripts, or images increase load time and data usage on mobile networks.',
      recommendation: top.name.match(/\.(ttf|otf|woff)/i)
        ? 'Convert uncompressed TTF/OTF fonts to subsetted WOFF2 and enable font-display: swap.'
        : 'Compress, minify, or lazy-load oversized assets to lower total transfer size.',
      pageUrl: home.finalUrl || home.url || '',
      pageTitle: home.title || hostname,
      screenshotId: null,
      details: perf.largeAssets.map((a) => `${a.name} — ${a.kb} KB (${a.type})`),
    });
  }

  if (typeof perf.cls === 'number' && perf.cls >= 0.1) {
    addFinding({
      title: `Noticeable layout shift (CLS ${perf.cls})`,
      priority: perf.cls >= 0.25 ? 'High' : 'Medium',
      category: 'performance',
      evidenceType: 'Technically measured',
      observed: `Measured Cumulative Layout Shift averaged ${perf.cls} (recommended target is ≤0.1).`,
      whyItMatters: 'Elements shifting during load cause mis-clicks and feel unstable, especially on mobile.',
      recommendation: 'Reserve explicit width/height dimensions on images, embeds, and dynamic banners, and preload web fonts.',
      pageUrl: home.finalUrl || home.url || '',
      pageTitle: home.title || hostname,
      screenshotId: null,
      details: [`Measured CLS: ${perf.cls}`, `Average FCP: ${perf.fcpMs ?? 'N/A'} ms`, `Average LCP: ${perf.lcpMs ?? 'N/A'} ms`],
    });
  }

  // 3. Semantic / accessibility / meta issues (deduplicated across all pages!)
  const noH1Pages = validPages.filter((p) => p.accessStatus === 'ok' && !(p.dom?.headings || []).some((h) => String(h.level).toUpperCase() === 'H1'));
  if (noH1Pages.length) {
    addFinding({
      title: noH1Pages.length === 1 ? `Missing main heading (H1) on ${noH1Pages[0].title || 'page'}` : `Missing H1 heading on ${noH1Pages.length} pages`,
      priority: 'Low',
      category: 'accessibility',
      evidenceType: 'Visually observed',
      observed: `No semantic <h1> heading was detected on: ${noH1Pages.map((p) => p.pageLabel || p.title || p.url).join(', ')}.`,
      whyItMatters: 'A clear H1 anchors visual hierarchy, screen-reader navigation, and search-engine understanding.',
      recommendation: 'Add one clear semantic <h1> representing the primary purpose of each page.',
      pageUrl: noH1Pages[0].finalUrl || noH1Pages[0].url || '',
      pageTitle: noH1Pages[0].title || hostname,
      screenshotId: noH1Pages[0].screenshots?.[0]?.screenshotId || null,
      details: noH1Pages.map((p) => p.finalUrl || p.url),
    });
  }

  const noMetaPages = validPages.filter((p) => p.accessStatus === 'ok' && !String(p.dom?.metaDescription || '').trim());
  if (noMetaPages.length) {
    addFinding({
      title: noMetaPages.length === 1 ? 'Missing meta description' : `Missing meta description on ${noMetaPages.length} pages`,
      priority: 'Low',
      category: 'content',
      evidenceType: 'Visually observed',
      observed: `${noMetaPages.length} inspected page(s) lack a descriptive <meta name="description"> tag.`,
      whyItMatters: 'Search snippets and shared link previews lose concise context about what the page offers.',
      recommendation: 'Add a unique 1–2 sentence meta description summarizing each page’s main value.',
      pageUrl: noMetaPages[0].finalUrl || noMetaPages[0].url || '',
      pageTitle: noMetaPages[0].title || hostname,
      screenshotId: null,
      details: noMetaPages.map((p) => p.finalUrl || p.url),
    });
  }

  // 4. Honest unverified interactive-flow notice when buttons/forms exist
  const interactiveCount = validPages.reduce((acc, p) => acc + (p.dom?.buttons || []).length, 0);
  const formsCount = validPages.reduce((acc, p) => acc + (p.dom?.forms || []).length, 0);
  if (formsCount > 0 || interactiveCount > 0) {
    addFinding({
      title: formsCount > 0 ? 'Form & backend submissions not verified passively' : 'Interactive button actions unverified',
      priority: 'Low',
      category: 'functionality',
      evidenceType: 'Not tested',
      observed: `${formsCount} form(s) and ${interactiveCount} interactive control(s) were visible across the inspected pages.`,
      whyItMatters: 'A visible button or form does not guarantee backend persistence, validation, or error handling works.',
      recommendation: classification.primaryType === 'marketplace'
        ? 'Safely verify search/location filtering, registration validation, and contact flows end-to-end.'
        : (classification.primaryType === 'ecommerce'
          ? 'Verify search/filters, cart updates, and checkout validation in a test/staging environment.'
          : 'Run safe end-to-end tests on primary user actions including empty, invalid, and error states.'),
      pageUrl: home.finalUrl || home.url || '',
      pageTitle: home.title || hostname,
      screenshotId: null,
      details: [`Forms detected: ${formsCount}`, `Controls detected: ${interactiveCount}`, 'Passive read-only audit does not submit live data.'],
    });
  }

  // 5. Deduplicate, sort by priority, and keep top 5 highest-impact findings
  const seenKeys = new Set();
  const findings = [];
  rawFindings.sort((a, b) => b.priorityRank - a.priorityRank);
  for (const f of rawFindings) {
    const k = makeFindingKey(f.title);
    if (seenKeys.has(k)) continue;
    seenKeys.add(k);
    findings.push({
      id: f.id,
      title: f.title,
      priority: f.priority,
      category: f.category,
      evidenceType: f.evidenceType,
      observed: f.observed,
      whyItMatters: f.whyItMatters,
      recommendation: f.recommendation,
      pageUrl: f.pageUrl,
      pageTitle: f.pageTitle,
      screenshotId: f.screenshotId,
      details: Array.isArray(f.details) ? f.details : [],
    });
    if (findings.length >= 5) break;
  }

  // Dynamic visual component selection (never force components that lack real data!)
  const components = {
    showJourneyFlow: validPages.length >= 2,
    journeySteps: validPages.slice(0, 5).map((p, idx) => ({
      step: idx + 1,
      label: p.pageLabel || p.title || `Page ${idx + 1}`,
      category: p.category || 'page',
      url: p.finalUrl || p.url || '',
      ok: p.accessStatus === 'ok',
    })),
    showPerfChart: Boolean(perf.measuredPages > 0 && [perf.ttfbMs, perf.domContentLoadedMs, perf.domCompleteMs, perf.fcpMs, perf.lcpMs, perf.loadTimeMs].some((v) => typeof v === 'number' && v > 0)),
    perfBars: perf.measuredPages > 0
      ? [
          { label: 'TTFB', value: perf.ttfbMs },
          { label: 'DCL', value: perf.domContentLoadedMs },
          { label: 'DOMC', value: perf.domCompleteMs },
          { label: 'FCP', value: perf.fcpMs },
          { label: 'LCP', value: perf.lcpMs },
          { label: 'Load', value: perf.loadTimeMs },
        ].filter((b) => typeof b.value === 'number' && b.value > 0)
      : [],
    hasExpandablePages: validPages.length >= 1,
    hasAdditionalPages: Array.isArray(additionalPages) && additionalPages.length > 0,
  };

  const topAction = findings.length
    ? findings[0].recommendation
    : 'Continue verifying key user flows interactively with real test data.';

  const assessmentSummary = (() => {
    if (!openedCount) return 'Unable to access website pages for assessment.';
    const highCount = findings.filter((f) => f.priority === 'High').length;
    if (highCount > 0) return `Core pages loaded, with ${highCount} high-priority issue(s) to address first.`;
    if (findings.some((f) => f.priority === 'Medium')) return 'Site is accessible and functional overall, with targeted speed or UX improvements worth addressing.';
    return 'Clean baseline across inspected pages with minor optional refinements.';
  })();

  const websiteConcept = {
    whatIsIt: classification.purpose,
    whoUsesIt: classification.intendedAudience,
    primaryObjective: `Serves as a ${classification.primaryLabel.toLowerCase()} organized around ${validPages.length} inspected page(s).`,
    pageConnections: validPages.map((p, idx) => ({
      step: idx + 1,
      title: p.pageLabel || p.title || `Page ${idx + 1}`,
      category: p.category || 'page',
      url: p.finalUrl || p.url || '',
      role: (p.explanation && p.explanation.howItConnects) || (idx === 0 ? 'Entry point linking visitors to main sections.' : `Connected ${p.category || 'subpage'} discovered from the site.`),
    })),
    workflowNodes: validPages.slice(0, 6).map((p, idx) => ({
      step: idx + 1,
      label: String(p.pageLabel || p.title || `Page ${idx + 1}`).slice(0, 26),
      category: p.category || 'page',
      ok: p.accessStatus === 'ok',
    })),
  };

  const partialPagesCount = validPages.filter((p) => (p.screenshots || []).some((s) => s.isPartial)).length;
  const interactionsTestedCount = (func.passed || 0) + (func.failed || 0);
  const improvementPlan = findings.map((f) => ({
    id: `imp_${f.id}`,
    problem: f.title,
    change: f.recommendation,
    benefit: f.whyItMatters,
    affectedPage: f.pageTitle || f.pageUrl || hostname,
    pageUrl: f.pageUrl || '',
    priority: f.priority,
    evidenceType: f.evidenceType,
    verificationMethod: f.category === 'performance'
      ? 'Re-run inspection and confirm improved timing/asset size or CLS ≤0.1.'
      : (f.category === 'functionality'
        ? 'Re-test affected flow in DevTools/headless browser with 0 failed requests or errors.'
        : 'Re-inspect affected page screenshot and DOM to confirm change is live.'),
  }));

  return {
    version: '2.0',
    query: String(query || ''),
    website: {
      name: siteName,
      url: home.finalUrl || home.url || '',
      hostname,
      primaryType: classification.primaryType,
      primaryLabel: classification.primaryLabel,
      categories: classification.categories,
      purpose: classification.purpose,
      intendedAudience: classification.intendedAudience,
      priorities: classification.priorities,
      pagesInspected: validPages.length,
      pagesOpened: openedCount,
      screenshotsCaptured: validPages.reduce((acc, p) => acc + (p.screenshots || []).length, 0),
    },
    coverage: {
      discovered: validPages.length + (additionalPages || []).length,
      inspected: openedCount,
      partial: partialPagesCount,
      inaccessible: validPages.length - openedCount,
      screenshots: validPages.reduce((acc, p) => acc + (p.screenshots || []).length, 0),
      interactionsTested: interactionsTestedCount,
    },
    websiteConcept,
    overview: {
      assessment: assessmentSummary,
      whatWorksWell: whatWorksWell.slice(0, 3),
      topNextAction: topAction,
      checksSummary: {
        passed: func.passed || 0,
        failed: func.failed || 0,
        notTested: func.notTested || 0,
        blocked: func.blocked || 0,
      },
    },
    findings,
    improvementPlan,
    components,
    additionalPages: (additionalPages || []).slice(0, 8),
  };
}

module.exports = {
  classifyWebsite,
  synthesizeAdaptiveReport,
};
