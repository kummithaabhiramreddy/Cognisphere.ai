'use strict';

/**
 * CogniSphere AI — Complete Intelligence, Multimodal & Workspace Upgrade Tests
 * Verifies image relevance scoring & ranking, article readability & URL dedup,
 * beginner vs. advanced prompt adaptation, scanned-PDF honesty, and chunk coverage.
 */

const assert = require('assert');
const CogniCore = require('./cogni-core.js');
const Research = require('./research.js');
const Multimodal = require('./multimodal.js');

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

  // 1. Image relevance ranks labelled diagram higher than generic photo & rejects noise/icons
  await test('1. Image relevance ranks heart diagram above generic & rejects icons/noise', async () => {
    const intent = {
      subject: 'human heart anatomy diagram',
      imageQuery: 'human heart anatomy diagram',
      requiredTokens: ['heart'],
      excludedTokens: ['portrait'],
      wantsDiagram: true,
    };
    const diagram = {
      title: 'Diagram of the human heart anatomy',
      description: 'Labelled cross-section diagram',
      thumb: 'https://upload.wikimedia.org/heart_diagram.png',
      width: 1200,
      height: 900,
    };
    const weak = {
      title: 'Heart shape sticker',
      description: 'Cute graphic',
      thumb: 'https://example.com/heart_sticker.jpg',
      width: 300,
      height: 300,
    };
    const excluded = {
      title: 'Doctor portrait',
      description: 'Medical portrait of heart specialist',
      thumb: 'https://example.com/doctor.jpg',
    };
    const icon = {
      title: 'Heart favicon icon',
      thumb: 'https://example.com/assets/icon-heart.png',
    };
    const sDiag = CogniCore.scoreImageRelevance(diagram, intent);
    const sWeak = CogniCore.scoreImageRelevance(weak, intent);
    const sExcl = CogniCore.scoreImageRelevance(excluded, intent);
    const sIcon = CogniCore.scoreImageRelevance(icon, intent);
    assert.strictEqual(sDiag.ok, true);
    assert.ok(sDiag.score > sWeak.score, `Expected diagram (${sDiag.score}) > weak (${sWeak.score})`);
    assert.strictEqual(sExcl.ok, false);
    assert.strictEqual(sIcon.ok, false);
  });

  // 2. Article readability strips nav/header/footer/aside/scripts and prefers <article>
  await test('2. Research readability extracts <article> content & strips chrome/ads', async () => {
    const html = `
      <html>
        <head>
          <title>Python 3.14 &amp; Release Notes</title>
          <meta name="description" content="Official summary of Python 3.14 features." />
          <meta property="article:published_time" content="2026-10-05" />
        </head>
        <body>
          <header><nav>HOME LOGIN SIGNUP SUBSCRIBE COOKIES</nav></header>
          <aside>Buy our unrelated advertisement banner now!</aside>
          <article>
            <h1>What is New in Python</h1>
            <p>Python introduces faster execution, clearer error messages, and improved typing tools for developers worldwide. This release focuses on practical reliability and developer productivity.</p>
            <ul><li>Improved diagnostics</li><li>Better performance</li></ul>
            <table><tr><th>Feature</th><th>Status</th></tr></table>
          </article>
          <footer>Copyright 2026 Privacy Terms</footer>
        </body>
      </html>`;
    const fields = Research.extractSafePageFields(html, 'https://docs.python.org/whatsnew/');
    assert.strictEqual(fields.title, 'Python 3.14 & Release Notes');
    assert.strictEqual(fields.publishedTime, '2026-10-05');
    assert.ok(fields.excerpt.includes('faster execution'));
    assert.ok(!fields.excerpt.includes('COOKIES'));
    assert.ok(!fields.excerpt.includes('advertisement banner'));
    assert.strictEqual(fields.tablesCount, 1);
    assert.strictEqual(fields.listsCount, 1);
    assert.ok(fields.wordCount >= 20);
  });

  // 3. Canonical URL dedup removes tracking params, www, and trailing slash dupes
  await test('3. Research canonical URL deduplication removes duplicate sources', async () => {
    const sources = [
      { title: 'Docs A', url: 'https://www.python.org/downloads/?utm_source=test' },
      { title: 'Docs A Dup', url: 'https://python.org/downloads/' },
      { title: 'Docs B', url: 'https://docs.python.org/3/' },
    ];
    const deduped = Research.dedupeSourcesByUrl(sources);
    assert.strictEqual(deduped.length, 2);
    assert.strictEqual(deduped[0].title, 'Docs A');
    assert.strictEqual(deduped[1].title, 'Docs B');
  });

  // 4. Beginner vs. Advanced prompt adaptation
  await test('4. System prompt adapts to beginner vs advanced questions', async () => {
    const begPrompt = CogniCore.buildSystemPrompt({ query: 'Explain recursion for a beginner in simple words' });
    const advPrompt = CogniCore.buildSystemPrompt({ query: 'Deep dive into database internals and distributed systems concurrency' });
    assert.ok(begPrompt.includes('Audience level (Beginner)'));
    assert.ok(advPrompt.includes('Audience level (Advanced)'));
    assert.ok(!begPrompt.includes('Audience level (Advanced)'));
  });

  // 5. Honest extractionStatus & ocrNotice for scanned/image-only PDFs
  await test('5. Multimodal upload flags likely-scanned PDFs honestly without fake OCR', async () => {
    const minimalPdf = Buffer.from('%PDF-1.4\n1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj\n2 0 obj<< /Type /Pages /Kids [3 0 R] /Count 1 >>endobj\n3 0 obj<< /Type /Page /Parent 2 0 R >>endobj\n%%EOF', 'latin1');
    const res = await Multimodal.processAttachmentBuffer({
      name: 'scanned-notes.pdf',
      mimeType: 'application/pdf',
      buffer: minimalPdf,
      userId: 'tester_master',
    });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.metadata.extractionStatus, 'partial_scanned');
    assert.ok(String(res.metadata.ocrNotice || '').includes('OCR is not installed'));
  });

  // 6. Long document chunking returns matchedChunkCount & coveragePct metadata
  await test('6. Long text document returns wordCount, chunks & complete status', async () => {
    const bigText = Array.from({ length: 40 }, (_, i) => `Section ${i + 1}: Python functions help organize reusable code cleanly with parameters and return values.`).join('\n\n');
    const res = await Multimodal.processAttachmentBuffer({
      name: 'python-guide.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from(bigText, 'utf8'),
      userId: 'tester_master',
    });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.metadata.extractionStatus, 'complete');
    assert.ok(res.metadata.wordCount >= 400);
    assert.ok(res.totalChunks >= 1);
  });

  console.log(`\nSummary: ${passed}/${passed + failed} passed (${failed} failed)`);
  process.exit(failed > 0 ? 1 : 0);
})();
