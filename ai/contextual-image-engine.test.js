'use strict';

const assert = require('assert');
const Ctx = require('../contextual-image-engine.js');

async function run() {
  let passed = 0;
  async function test(name, fn) {
    await fn();
    passed++;
    console.log(`[PASS] ${name}`);
  }

  await test('1. Single concrete visual concept -> 1 contextual image planned', () => {
    const d = Ctx.analyzeVisualNeeds({
      query: 'Explain photosynthesis',
      sections: [
        { id: 's1', heading: '1. Plant Photosynthesis Process', text: 'Leaves use chlorophyll inside chloroplasts to capture sunlight and convert carbon dioxide and water into glucose.' },
        { id: 's2', heading: 'Summary', text: 'Photosynthesis sustains oxygen levels and plant growth worldwide.' },
      ],
    });
    assert.strictEqual(d.shouldAddImages, true);
    assert.strictEqual(d.totalPlanned, 1);
    assert.strictEqual(d.layout, 'single');
    assert.strictEqual(d.plans[0].sectionId, 's1');
  });

  await test('2. Two distinct visual concepts -> side_by_side layout (CPU vs GPU)', () => {
    const d = Ctx.analyzeVisualNeeds({
      query: 'Compare CPU and GPU',
      sections: [
        { id: 's1', heading: 'CPU Processor', text: 'A CPU processor excels at sequential logic tasks with high clock speed cores.' },
        { id: 's2', heading: 'GPU Computing', text: 'A GPU processor executes thousands of parallel matrix operations simultaneously.' },
      ],
    });
    assert.strictEqual(d.totalPlanned, 2);
    assert.strictEqual(d.layout, 'side_by_side');
  });

  await test('3. Three and four distinct visual concepts -> bento_3 and grid_2x2', () => {
    const secs = [
      { id: 's1', heading: 'Solar Panel', text: 'A solar panel converts sunlight directly into usable electricity via photovoltaic cells.' },
      { id: 's2', heading: 'Wind Turbine', text: 'A windmill turbine converts kinetic wind energy into rotational electrical power.' },
      { id: 's3', heading: 'Battery Storage', text: 'Grid-scale battery packs stabilize renewable output during cloudy or calm hours.' },
    ];
    assert.strictEqual(Ctx.analyzeVisualNeeds({ query: 'Clean energy', sections: secs }).layout, 'bento_3');
    secs.push({ id: 's4', heading: 'Electric Car', text: 'An electric car draws energy directly from its onboard battery pack.' });
    assert.strictEqual(Ctx.analyzeVisualNeeds({ query: 'Clean energy', sections: secs }).layout, 'grid_2x2');
  });

  await test('4. Long technical explanation mixes prose-only and visual sections accurately', () => {
    const d = Ctx.analyzeVisualNeeds({
      query: 'Explain artificial intelligence systems',
      sections: [
        { id: 's1', heading: 'Neural Network Architecture', text: 'A neural network passes input tensors through interconnected hidden layers to extract patterns.' },
        { id: 's2', heading: 'Key Takeaways', text: 'Good evaluation prevents overfitting and ensures reliable real-world performance.' },
        { id: 's3', heading: 'Data Center Infrastructure', text: 'Modern AI workloads run inside large data center racks equipped with high-bandwidth accelerators.' },
        { id: 's4', heading: 'Sources & References', text: 'See official documentation links below.' },
      ],
    });
    assert.deepStrictEqual(d.plans.map((p) => p.sectionId), ['s1', 's3']);
  });

  await test('5. Pure mathematical answer -> 0 images', () => {
    const d = Ctx.analyzeVisualNeeds({
      query: 'Calculate 15% of 240',
      sections: [{ id: 's1', heading: 'Formula', text: 'Multiply 240 by 0.15 to get 36.' }],
    });
    assert.strictEqual(d.shouldAddImages, false);
    assert.strictEqual(d.totalPlanned, 0);
  });

  await test('6. Pure coding answer -> 0 images', () => {
    const d = Ctx.analyzeVisualNeeds({
      query: 'Write a C program for binary search',
      hasCodeOnly: true,
      sections: [{ id: 's1', heading: 'Binary Search', text: 'Uses two pointers inside a sorted array.' }],
    });
    assert.strictEqual(d.shouldAddImages, false);
  });

  await test('7. Text-only opt-out ("no images") -> 0 images', () => {
    const d = Ctx.analyzeVisualNeeds({
      query: 'Explain photosynthesis with no images',
      sections: [{ id: 's1', heading: 'Chloroplast', text: 'Chloroplasts absorb sunlight inside plant leaves to produce energy.' }],
    });
    assert.strictEqual(d.shouldAddImages, false);
  });

  await test('8. Existing images already in response -> 0 duplicate injections', () => {
    const d = Ctx.analyzeVisualNeeds({
      query: 'Explain human heart',
      hasExistingImages: true,
      sections: [{ id: 's1', heading: 'Human Heart', text: 'The human heart pumps oxygenated blood through four chambers.' }],
    });
    assert.strictEqual(d.shouldAddImages, false);
  });

  await test('9. Meaningful caption & origin badge HTML (never "Image 1" or "Related picture")', () => {
    const blk = Ctx.buildStructuredImageBlock(
      { sectionId: 's1', heading: 'Neural Network Architecture', caption: 'Input data passes through interconnected hidden layers before output.' },
      { url: 'https://upload.wikimedia.org/demo.png', origUrl: 'https://upload.wikimedia.org/demo.png', alt: 'NN', sourceUrl: 'https://en.wikipedia.org/wiki/Neural_network', sourceName: 'Wikipedia', origin: 'website_image' }
    );
    const html = Ctx.buildContextualFigureHtml(blk);
    assert.ok(html.includes('Website Image'));
    assert.ok(html.includes('Neural Network Architecture'));
    assert.ok(html.includes('Wikipedia'));
    assert.ok(html.includes('loading="lazy"'));
    assert.ok(!/Image 1|Related picture/i.test(html));
  });

  await test('10. Unsafe non-HTTPS image URLs rejected', () => {
    const html = Ctx.buildContextualFigureHtml({ url: 'http://127.0.0.1/evil.png', title: 'Bad', caption: 'Bad' });
    assert.strictEqual(html, '');
  });

  await test('11. Image retrieval caches repeated queries & degrades cleanly on failure', async () => {
    Ctx.clearCache();
    let calls = 0;
    const okFetch = async () => {
      calls++;
      return { ok: true, json: async () => ({ images: [{ thumb: 'https://example.org/a.png', title: 'Heart', source: 'Wikimedia' }] }) };
    };
    const r1 = await Ctx.retrieveImageForQuery('human heart', { fetchImpl: okFetch });
    const r2 = await Ctx.retrieveImageForQuery('human heart', { fetchImpl: okFetch });
    assert.strictEqual(calls, 1);
    assert.strictEqual(r1[0].url, r2[0].url);

    const failRes = await Ctx.retrieveImageForQuery('failing query', { fetchImpl: async () => { throw new Error('network down'); } });
    assert.strictEqual(failRes, null);
  });

  await test('12. Slow provider timeout returns null gracefully without throwing', async () => {
    Ctx.clearCache();
    const res = await Ctx.retrieveImageForQuery('slow query', {
      timeoutMs: 30,
      fetchImpl: () => new Promise(() => {}),
    });
    assert.strictEqual(res, null);
  });

  await test('13. formatPlainAiText styled <div> headings + flex bullets + diagram cards place inline images correctly', async () => {
    Ctx.clearCache();
    const makeEl = (tag, attrs = {}, text = '', children = []) => {
      const el = {
        nodeType: 1,
        tagName: tag.toUpperCase(),
        className: attrs.className || '',
        style: attrs.style || '',
        textContent: text,
        dataset: {},
        isConnected: true,
        nextSibling: null,
        inserted: [],
        getAttribute(k) { return k === 'style' ? this.style : (attrs[k] || ''); },
        hasAttribute(k) { return Boolean(attrs[k]); },
        closest() { return null; },
        insertAdjacentElement(_pos, node) { this.inserted.push(node); },
      };
      return el;
    };
    const makeDocNodes = () => {
      const hCpu = makeEl('div', { style: 'font-size:13.5px;font-weight:700;color:#ffffff;margin:10px 0 4px;' }, 'CPU Architecture');
      const dCpu = makeEl('div', { className: 'cogni-diagram-card' }, 'mermaid');
      const subCpu = makeEl('div', { style: 'font-size:13px;font-weight:700;color:#e2e8f0;margin:8px 0 4px;' }, 'Core Components and Their Roles');
      const bCpu = makeEl('div', { style: 'margin-bottom:5px;display:flex;gap:8px;' }, '• The CPU processor coordinates instructions via the ALU, control unit, and cache.');
      const hGpu = makeEl('div', { style: 'font-size:13.5px;font-weight:700;color:#ffffff;margin:10px 0 4px;' }, 'GPU Architecture');
      const bGpu = makeEl('div', { style: 'margin-bottom:5px;display:flex;gap:8px;' }, '• A GPU processor runs thousands of parallel shader cores for matrix math.');
      const hCmp = makeEl('div', { style: 'font-size:13.5px;font-weight:700;color:#ffffff;margin:10px 0 4px;' }, 'Architectural Comparison');
      const tCmp = makeEl('div', { className: 'cogni-copy-card cogni-table-card' }, 'table');
      const seq = [hCpu, dCpu, subCpu, bCpu, hGpu, bGpu, hCmp, tCmp];
      for (let i = 0; i < seq.length - 1; i++) seq[i].nextSibling = seq[i + 1];
      return { seq, bCpu, bGpu, tCmp };
    };
    const { seq, bCpu, bGpu, tCmp } = makeDocNodes();
    const bodyEl = {
      children: seq,
      querySelector(sel) { return sel.includes('cs-ctx-fig') ? null : null; },
      querySelectorAll(sel) { return sel.includes('img') ? [] : []; },
    };
    const botMsgEl = {
      dataset: {},
      querySelector(sel) { return sel === '.cogni-response-body' ? bodyEl : null; },
    };
    const origDoc = global.document;
    global.document = { createElement: () => ({ className: '', textContent: '', outerHTML: '', remove() {} }) };
    try {
      let idx = 0;
      const res = await Ctx.enhanceResponseElement(botMsgEl, 'Explain CPU and GPU architecture with clear sections', {
        fetchImpl: async () => {
          idx++;
          return {
            ok: true,
            json: async () => ({
              images: [{ thumb: `https://upload.wikimedia.org/sample_${idx}.png`, title: `Sample ${idx}`, source: 'Wikimedia Commons', sourceUrl: `https://commons.wikimedia.org/wiki/File:${idx}` }],
            }),
          };
        },
      });
      assert.strictEqual(res.placed, 2);
      assert.strictEqual(res.layout, 'side_by_side');
      assert.strictEqual(bCpu.inserted.length, 1);
      assert.strictEqual(bGpu.inserted.length, 1);
      assert.strictEqual(tCmp.inserted.length, 0);
      assert.ok(bCpu.inserted[0].outerHTML.includes('CPU Architecture'));
      assert.ok(bGpu.inserted[0].outerHTML.includes('GPU Architecture'));
    } finally {
      global.document = origDoc;
    }
  });

  await test('14. Diagram fallback SVG <img> and diagram <pre> do NOT suppress contextual images', async () => {
    Ctx.clearCache();
    const makeEl = (tag, attrs = {}, text = '') => ({
      nodeType: 1,
      tagName: tag.toUpperCase(),
      className: attrs.className || '',
      style: attrs.style || '',
      src: attrs.src || '',
      alt: attrs.alt || '',
      textContent: text,
      dataset: {},
      isConnected: true,
      nextSibling: null,
      inserted: [],
      getAttribute(k) { return k === 'style' ? this.style : (attrs[k] || ''); },
      hasAttribute(k) { return Boolean(attrs[k]); },
      closest(sel) {
        if (attrs._insideDiagram && sel.includes('cogni-diagram-card')) return {};
        return null;
      },
      insertAdjacentElement(_pos, node) { this.inserted.push(node); },
    });
    const hCpu = makeEl('div', { style: 'font-size:13.5px;font-weight:700;' }, 'CPU Architecture');
    const bCpu = makeEl('div', { style: 'display:flex;gap:8px;' }, '• The CPU processor executes sequential instructions through its ALU and registers.');
    const diagImg = makeEl('img', { src: 'data:image/svg+xml;utf8,<svg/>', alt: 'Architecture Diagram', _insideDiagram: true });
    const diagPre = makeEl('pre', { _insideDiagram: true }, 'graph TD');
    hCpu.nextSibling = bCpu;
    const bodyEl = {
      children: [hCpu, bCpu],
      querySelector() { return null; },
      querySelectorAll(sel) {
        if (sel === 'img') return [diagImg];
        if (sel.includes('pre')) return [diagPre];
        return [];
      },
    };
    const botMsgEl = { dataset: {}, querySelector(sel) { return sel === '.cogni-response-body' ? bodyEl : null; } };
    const origDoc = global.document;
    global.document = { createElement: () => ({ className: '', textContent: '', outerHTML: '', remove() {} }) };
    try {
      const res = await Ctx.enhanceResponseElement(botMsgEl, 'Explain CPU architecture', {
        fetchImpl: async () => ({
          ok: true,
          json: async () => ({ images: [{ thumb: 'https://upload.wikimedia.org/cpu.png', title: 'CPU', source: 'Wikimedia Commons' }] }),
        }),
      });
      assert.strictEqual(res.placed, 1);
      assert.strictEqual(bCpu.inserted.length, 1);
      assert.strictEqual(botMsgEl.dataset.ctxImgPlaced, '1');
    } finally {
      global.document = origDoc;
    }
  });

  await test('15. Nested .cogni-response-body > .cogni-gathered-card > .cogni-main-body-copy resolves headings accurately', async () => {
    Ctx.clearCache();
    const makeEl = (tag, attrs = {}, text = '') => ({
      nodeType: 1,
      tagName: tag.toUpperCase(),
      className: attrs.className || '',
      style: attrs.style || '',
      textContent: text,
      dataset: {},
      isConnected: true,
      nextSibling: null,
      inserted: [],
      getAttribute(k) { return k === 'style' ? this.style : (attrs[k] || ''); },
      hasAttribute(k) { return Boolean(attrs[k]); },
      closest() { return null; },
      insertAdjacentElement(_pos, node) { this.inserted.push(node); },
    });
    const h1 = makeEl('div', { style: 'font-size:13.5px;font-weight:700;color:#ffffff;' }, 'What Is Photosynthesis?');
    const p1 = makeEl('div', { style: 'margin-bottom:5px;' }, 'Photosynthesis allows plants to convert sunlight inside chloroplasts into chemical energy.');
    const h2 = makeEl('div', { style: 'font-size:13.5px;font-weight:700;color:#ffffff;' }, 'Inside the Chloroplast');
    const p2 = makeEl('div', { style: 'margin-bottom:5px;' }, 'Chloroplasts contain thylakoid stacks packed with chlorophyll pigments.');
    h1.nextSibling = p1; p1.nextSibling = h2; h2.nextSibling = p2;
    const mainCopy = {
      children: [h1, p1, h2, p2],
      querySelector() { return null; },
      querySelectorAll() { return []; },
    };
    const botMsgEl = {
      dataset: {},
      querySelector(sel) {
        if (sel === '.cogni-main-body-copy') return mainCopy;
        if (sel === '.cogni-response-body') return { children: [{ className: 'cogni-gathered-card' }], querySelector() { return null; }, querySelectorAll() { return []; } };
        return null;
      },
    };
    const origDoc = global.document;
    global.document = { createElement: () => ({ className: '', textContent: '', outerHTML: '', remove() {} }) };
    try {
      let n = 0;
      const res = await Ctx.enhanceResponseElement(botMsgEl, 'Explain plant photosynthesis and chloroplasts', {
        fetchImpl: async () => {
          n++;
          return { ok: true, json: async () => ({ images: [{ thumb: `https://upload.wikimedia.org/p_${n}.png`, title: `Plant ${n}`, source: 'Wikimedia Commons' }] }) };
        },
      });
      assert.strictEqual(res.placed, 2);
      assert.strictEqual(p1.inserted.length, 1);
      assert.strictEqual(p2.inserted.length, 1);
    } finally {
      global.document = origDoc;
    }
  });

  await test('16. Query relevance: strips fluff, anchors generic headings, skips meta headings, cleans bullets & uses fallbackQuery', async () => {
    Ctx.clearCache();
    // Fluff stripping + normalization
    assert.strictEqual(Ctx.buildSectionQuery('Detailed CPU Architecture', 'CPU cores execute logic.', 'CPU vs GPU'), 'cpu processor');
    assert.strictEqual(Ctx.buildSectionQuery('Detailed GPU Architecture', 'GPU parallel shaders.', 'CPU vs GPU'), 'gpu graphics card');
    // Anchoring generic heading to section visual signal (never bare "two stages")
    const stagesQ = Ctx.buildSectionQuery('The Two Main Stages', 'Chloroplasts absorb sunlight during photosynthesis.', 'Explain photosynthesis');
    assert.ok(!/^two stages$/i.test(stagesQ), `got bad query: ${stagesQ}`);
    assert.ok(/chloroplast|photosynthesis/i.test(stagesQ), `expected topic anchor in: ${stagesQ}`);
    // Caption bullet cleanup
    const cap = Ctx.extractShortCaption('•What happens: Chlorophyll absorbs sunlight. Plants convert light energy into glucose molecules.', 'Stages');
    assert.ok(!cap.startsWith('•'), `leading bullet remained: ${cap}`);
    assert.ok(!/^What happens:/i.test(cap), `meta prefix remained: ${cap}`);
    // Meta headings filtered
    const d = Ctx.analyzeVisualNeeds({
      query: 'CPU vs GPU',
      sections: [
        { id: 'm1', heading: 'Why It Matters', text: 'Choosing between a CPU and GPU matters for performance.' },
        { id: 'm2', heading: 'Core Philosophy', text: 'A CPU favors latency while a GPU favors throughput.' },
        { id: 'm3', heading: 'Workload Suitability', text: 'A GPU is suitable for AI training tasks.' },
        { id: 'v1', heading: 'Detailed CPU Architecture', text: 'A CPU processor coordinates sequential instructions and caches.' },
      ],
    });
    assert.deepStrictEqual(d.plans.map((p) => p.sectionId), ['v1']);
    assert.strictEqual(d.plans[0].query, 'cpu processor');
    assert.strictEqual(d.plans[0].fallbackQuery, 'cpu');
    // Verify fallbackQuery runs cleanly when primary returns []
    const queried = [];
    const mockEl = {
      nodeType: 1, tagName: 'DIV', className: '', style: 'font-size:13.5px;font-weight:700;',
      textContent: 'Detailed CPU Architecture', dataset: {}, isConnected: true, nextSibling: null,
      inserted: [], getAttribute(k) { return k === 'style' ? this.style : ''; }, hasAttribute() { return false; },
      closest() { return null; }, insertAdjacentElement(_p, n) { this.inserted.push(n); },
    };
    const bodyEl = {
      nodeType: 1, tagName: 'DIV', className: '', style: 'margin-bottom:5px;',
      textContent: 'A CPU processor coordinates sequential instructions through registers and caches.', dataset: {}, isConnected: true, nextSibling: null,
      inserted: [], getAttribute(k) { return k === 'style' ? this.style : ''; }, hasAttribute() { return false; },
      closest() { return null; }, insertAdjacentElement(_p, n) { this.inserted.push(n); },
    };
    mockEl.nextSibling = bodyEl;
    const container = { children: [mockEl, bodyEl], querySelector() { return null; }, querySelectorAll() { return []; } };
    const botMsgEl = { dataset: {}, querySelector(s) { return s === '.cogni-main-body-copy' ? container : null; } };
    const origDoc = global.document;
    global.document = { createElement: () => ({ className: '', textContent: '', outerHTML: '', remove() {} }) };
    try {
      const res = await Ctx.enhanceResponseElement(botMsgEl, 'CPU architecture', {
        fetchImpl: async (_url, init) => {
          const body = JSON.parse(init.body);
          queried.push(body.query);
          if (body.query === 'cpu') {
            return { ok: true, json: async () => ({ images: [{ thumb: 'https://upload.wikimedia.org/cpu_fallback.png', title: 'CPU', source: 'Wikimedia Commons' }] }) };
          }
          return { ok: true, json: async () => ({ images: [] }) };
        },
      });
      assert.deepStrictEqual(queried, ['cpu processor', 'cpu']);
      assert.strictEqual(res.placed, 1);
      assert.ok(bodyEl.inserted[0].outerHTML.includes('width="640" height="360"'));
    } finally {
      global.document = origDoc;
    }
  });

  console.log(`\nALL CONTEXTUAL IMAGE ENGINE TESTS PASSED (${passed}/${passed})`);
}

run().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
