'use strict';
const assert = require('assert');
const Analyzer = require('./website-analyzer.js');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`[PASS] ${name}`);
}

const mkPage = (title, url, text, extra = {}) => ({
  pageId: `p_${Math.random().toString(36).slice(2, 6)}`,
  title,
  pageLabel: title,
  url,
  finalUrl: url,
  category: extra.category || 'homepage',
  accessStatus: extra.accessStatus || 'ok',
  visualInspected: extra.visualInspected !== false,
  screenshots: extra.screenshots || [{ screenshotId: `ss_${title.slice(0, 3)}`, dataUrl: 'data:image/jpeg;base64,abc' }],
  consoleErrors: extra.consoleErrors || [],
  failedRequests: extra.failedRequests || [],
  performance: extra.performance || { measured: true, ttfbMs: 30, domContentLoadedMs: 280, fcpMs: 320, lcpMs: 420, loadTimeMs: 510, cls: 0.02, resourceCount: 8, transferSizeKb: 220, largeAssets: [] },
  dom: {
    metaDescription: extra.metaDescription !== undefined ? extra.metaDescription : 'Test description',
    headings: extra.headings || [{ level: 'H1', text: title }],
    paragraphs: extra.paragraphs || ['Intro text about the website.'],
    navigation: extra.navigation || [{ text: 'Home', href: url }],
    buttons: extra.buttons || [],
    forms: extra.forms || [],
    images: extra.images || [],
    visibleText: text,
  },
});

test('1. Classifies village-worker marketplace with location/registration priorities', () => {
  const c = Analyzer.classifyWebsite([mkPage('GramaSeva', 'https://gramaseva.example/', 'Find local workers plumbers electricians mason in your village. Worker registration and hire local helpers.')]);
  assert.strictEqual(c.primaryType, 'marketplace');
  assert.ok(c.priorities.some((p) => /location|registration/i.test(p)));
});

test('2. Classifies e-commerce store with catalog/cart/checkout priorities', () => {
  const c = Analyzer.classifyWebsite([mkPage('ShopFast', 'https://shop.example/', 'Add to cart shopping cart checkout ₹999 in stock free delivery returns wishlist discount.')]);
  assert.strictEqual(c.primaryType, 'ecommerce');
  assert.ok(c.priorities.some((p) => /cart|checkout/i.test(p)));
});

test('3. Classifies educational platform, portfolio, SaaS dashboard, and news blog distinctly', () => {
  assert.strictEqual(Analyzer.classifyWebsite([mkPage('EduLearn', 'https://edu.example/', 'Courses curriculum syllabus lessons tutorials enroll students certificate learning')]).primaryType, 'education');
  assert.strictEqual(Analyzer.classifyWebsite([mkPage('Alex Dev', 'https://alex.example/', 'Portfolio my work selected projects case studies resume skills hire me developer')]).primaryType, 'portfolio');
  assert.strictEqual(Analyzer.classifyWebsite([mkPage('OpsBoard', 'https://ops.example/', 'Dashboard analytics metrics KPI reports telemetry monitoring latency revenue charts')]).primaryType, 'dashboard');
  assert.strictEqual(Analyzer.classifyWebsite([mkPage('Daily Tech', 'https://news.example/', 'Breaking news articles editorial byline author published latest stories newsletter subscribe')]).primaryType, 'blog_news');
});

test('4. Deduplicates cross-page findings & keeps top 5 prioritized items with real evidence types', () => {
  const p1 = mkPage('Home', 'https://site.example/', 'Find local workers marketplace', {
    headings: [], metaDescription: '', failedRequests: [{ url: 'https://site.example/app.js', status: 404, reason: 'Not Found' }],
    forms: [{ action: '/reg', fields: [] }], buttons: [{ text: 'Register' }],
  });
  const p2 = mkPage('Workers', 'https://site.example/workers', 'Worker directory', { headings: [], metaDescription: '', category: 'services' });
  const rep = Analyzer.synthesizeAdaptiveReport({
    pages: [p1, p2],
    overallAudit: {
      functionality: { passed: 5, failed: 1, notTested: 1, blocked: 0 },
      performance: { measuredPages: 2, ttfbMs: 40, domContentLoadedMs: 320, fcpMs: 380, lcpMs: 490, loadTimeMs: 650, cls: 0.14, resourceCount: 12, transferSizeKb: 1400, largeAssets: [{ name: 'font.ttf', kb: 1100, type: 'font' }] },
      technicalReliability: { allHttps: true, consoleErrors: 0, failedRequests: 1, brokenImages: 0 },
    },
    additionalPages: [{ url: 'https://site.example/contact', label: 'Contact', category: 'contact' }],
  });
  assert.ok(rep.findings.length >= 3 && rep.findings.length <= 5);
  assert.strictEqual(rep.findings[0].priority, 'High');
  assert.strictEqual(rep.findings[0].evidenceType, 'Technically measured');
  assert.strictEqual(rep.components.showJourneyFlow, true);
  assert.strictEqual(rep.components.showPerfChart, true);
  assert.strictEqual(rep.components.hasAdditionalPages, true);
  // Deduplicated H1 finding should appear at most once
  assert.ok(rep.findings.filter((f) => /H1/i.test(f.title)).length <= 1);
});

test('5. Handles inaccessible pages honestly & disables journey/perf charts when absent', () => {
  const blocked = mkPage('Blocked', 'https://private.example/', '', { accessStatus: 'captcha_gated', visualInspected: false, screenshots: [] });
  const rep = Analyzer.synthesizeAdaptiveReport({
    pages: [blocked],
    overallAudit: {
      functionality: { passed: 0, failed: 0, notTested: 0, blocked: 1 },
      performance: { measuredPages: 0 },
      technicalReliability: { allHttps: true, consoleErrors: 0, failedRequests: 0, brokenImages: 0 },
    },
  });
  assert.strictEqual(rep.findings[0].evidenceType, 'Unable to verify');
  assert.strictEqual(rep.components.showJourneyFlow, false);
  assert.strictEqual(rep.components.showPerfChart, false);
});

test('6. Classifies college website with courses/admissions/placements & builds observed workflow concept', () => {
  const c = Analyzer.classifyWebsite([mkPage('ABC Engineering College', 'https://college.example/', 'Courses departments B.Tech admissions faculty placements campus library hostel alumni.')]);
  assert.strictEqual(c.primaryType, 'college_university');
  assert.ok(c.priorities.some((p) => /courses|admissions|placement/i.test(p)));
  const rep = Analyzer.synthesizeAdaptiveReport({
    pages: [
      mkPage('Home', 'https://college.example/', 'College campus admissions courses'),
      mkPage('Admissions', 'https://college.example/admissions', 'B.Tech admissions dates eligibility', { category: 'academics' }),
    ],
    overallAudit: { functionality: { passed: 4, failed: 0, notTested: 0, blocked: 0 }, performance: { measuredPages: 2 }, technicalReliability: { allHttps: true, consoleErrors: 0, failedRequests: 0, brokenImages: 0 } },
  });
  assert.ok(rep.websiteConcept && rep.websiteConcept.workflowNodes.length === 2);
});

console.log(`\nALL ADAPTIVE WEBSITE ANALYZER TESTS PASSED (${passed}/${passed})`);
