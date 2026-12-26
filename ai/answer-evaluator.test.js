'use strict';
const assert = require('assert');
const Eval = require('../answer-evaluator.js');
const Reader = require('../visual-web-reader.js');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`[PASS] ${name}`);
}

test('1. Evaluation intent detection recognizes review/audit/evaluate/improve prompts', () => {
  for (const q of [
    'Evaluate this website',
    'Review this project',
    'Analyse this website design',
    'Check my design',
    'Is this good?',
    'Find problems in my UI',
    'Improve this landing page',
    'Compare these options',
  ]) {
    assert.strictEqual(Eval.detectEvaluationIntent(q), true, `Expected true: ${q}`);
  }
  assert.strictEqual(Eval.detectEvaluationIntent('What is a binary tree?'), false);
});

test('2. Dynamic layout selector chooses appropriate layout per domain (no forced template)', () => {
  assert.strictEqual(Eval.chooseOptimalLayout({ query: 'Inspect https://example.com', hasUrls: true }), 'website_analysis');
  assert.strictEqual(Eval.chooseOptimalLayout({ query: 'Compare https://a.com https://b.com', hasUrls: true, isCompare: true }), 'product_or_site_comparison');
  assert.strictEqual(Eval.chooseOptimalLayout({ query: 'Review this project' }), 'project_evaluation');
  assert.strictEqual(Eval.chooseOptimalLayout({ query: 'Summarize this PDF', hasAttachments: true }), 'document_analysis');
  assert.strictEqual(Eval.chooseOptimalLayout({ query: 'Write a C program for merge sort' }), 'programming');
  assert.strictEqual(Eval.chooseOptimalLayout({ query: 'Calculate 15% of 240' }), 'numerical');
  assert.strictEqual(Eval.chooseOptimalLayout({ query: 'Explain CPU and GPU architecture' }), 'technical_explanation');
  assert.strictEqual(Eval.chooseOptimalLayout({ query: 'Hello there, how are you?' }), 'general_text');
});

test('3. Dual evaluator audits Content & Presentation separately using real DOM/evidence', () => {
  const res = Eval.evaluateContentAndPresentation({
    isWebpage: true,
    pageUrl: 'https://example.com/',
    screenshots: [{ screenshotId: 'ss1' }],
    dom: {
      metaDescription: '',
      visibleText: 'Short page',
      headings: [{ level: 'H1', text: 'One' }, { level: 'H1', text: 'Two' }],
      paragraphs: [],
      images: [{ loaded: false, alt: '' }, { loaded: true, alt: '' }],
      navigation: Array.from({ length: 14 }, (_, i) => ({ text: `Link ${i}` })),
      buttons: [{ text: 'Buy Now' }],
      tables: [{ headers: ['A'] }],
    },
  });
  assert.strictEqual(res.content.label, 'Content Evaluation');
  assert.strictEqual(res.presentation.label, 'Presentation Evaluation');
  assert.ok(res.content.issues.some((x) => /meta description/i.test(x)));
  assert.ok(res.content.issues.some((x) => /NOT verified/i.test(x)));
  assert.ok(res.presentation.issues.some((x) => /Multiple \(2\) H1/i.test(x)));
  assert.ok(res.presentation.issues.some((x) => /broken/i.test(x)));
  assert.ok(res.presentation.issues.some((x) => /missing descriptive alt/i.test(x)));
  assert.ok(res.presentation.issues.some((x) => /High navigation count/i.test(x)));
});

test('4. Horizontal image-left/explanation-right HTML & dual evaluation cards render cleanly', () => {
  const html = Reader.renderStructuredResultHtml({
    ok: true,
    browserName: 'Google Chrome',
    visualInspected: true,
    pagesCount: 1,
    screenshotsCount: 1,
    citations: [{ index: 1, label: 'Homepage', title: 'Test Site', url: 'https://example.com/', domain: 'example.com', visualInspected: true }],
    contentBlocks: [
      { type: 'heading', level: 1, text: 'Website Visual Analysis' },
      {
        type: 'page_explanation',
        blockId: 'exp_1',
        pageId: 'page_1',
        number: 1,
        title: 'Homepage',
        url: 'https://example.com/',
        domain: 'example.com',
        citationLabel: 'Homepage',
        visualInspected: true,
        screenshots: [{ screenshotId: 'ss_1', pageId: 'page_1', pageUrl: 'https://example.com/', section: 'Viewport', kind: 'viewport', viewport: '1280x800', width: 1280, height: 800, sizeBytes: 42000, dataUrl: 'data:image/jpeg;base64,/9j/4AAQ', explanationBlockId: 'exp_1' }],
        summary: 'Homepage overview text.',
        visibleEvidence: ['Clear dark header'],
        importantFeatures: ['Navigation links'],
        domFacts: ['H1: Welcome'],
        evaluation: {
          content: { label: 'Content Evaluation', strengths: ['Clear topic'], issues: ['Thin copy'], improvements: ['Add details'] },
          presentation: { label: 'Presentation Evaluation', strengths: ['Clean H1'], issues: ['No mobile shot'], improvements: ['Test mobile'] },
        },
        uncertainties: [],
      },
    ],
  });
  assert.ok(html.includes('wir-report'));
  assert.ok(html.includes('wir-cover'));
  assert.ok(html.includes('wir-toc'));
  assert.ok(html.includes('wir-plate-frame'));
  assert.ok(html.includes('Complete Page Analysis'));
  assert.ok(html.includes('Improvement Roadmap'));
  assert.ok(html.includes('Sources and Evidence'));
  assert.ok(html.includes('wir-inline-cite'));
});

test('5. Every website URL (even bare URL without explicit screenshot verb) routes to real browser pipeline', () => {
  for (const q of [
    'Evaluate https://example.com/ design and content',
    'Review https://example.com/',
    'Audit https://example.com/ UX',
    'Check this design https://example.com/',
    'https://example.com/',
    'gramaseva.vercel.app',
  ]) {
    const d = Reader.detectVisualInspectIntent(q);
    assert.strictEqual(d.shouldInspect, true, `Expected visual inspect trigger: ${q}`);
    assert.ok(d.urls.length >= 1);
  }
  assert.strictEqual(Reader.detectVisualInspectIntent('https://example.com/report.pdf').shouldInspect, false);
});

console.log(`\nALL ANSWER EVALUATOR & HORIZONTAL LAYOUT TESTS PASSED (${passed}/${passed})`);
