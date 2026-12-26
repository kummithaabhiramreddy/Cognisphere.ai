/* ==========================================================================
   CogniSphere AI — Dynamic Contextual Image Placement Engine
   Analyses actual response sections, decides whether visuals genuinely help,
   retrieves verified images per section via /api/media, deduplicates URLs,
   and inserts responsive captioned figures IMMEDIATELY beside matching text.
   Zero hardcoded images · Zero fixed counts · Safe degradation on failure.
   ========================================================================== */
(function (root) {
  'use strict';

  const imgCache = new Map();
  const CACHE_TTL_MS = 5 * 60 * 1000;

  const NON_VISUAL_QUERY_RE = /^(?:hi+|helo|hello+|hey+|thanks?|thank\s+you|ok(?:ay)?|bye)\b|\b(?:no\s+images?|text\s+only|without\s+images?)\b|\b(?:calculate|compute|solve|evaluate|derivative|integral|equation|percentage|% of)\b|\b(?:write|debug|fix|refactor)\s+(?:a\s+|an\s+|the\s+)?(?:c|c\+\+|python|java|javascript|typescript|sql|html|css|bash|script|program|code|function)\b/i;

  const NON_VISUAL_HEADING_RE = /^(?:sources|references|sources\s*(?:&|and)\s*references|conclusion|summary|final\s+answer|verification|sample\s+output|example\s+output|how\s+the\s+code\s+works|step\s+\d+:\s*substitute|given\s+values|formula|next\s+steps|key\s+takeaways?|limitations?|why\s+it\s+matters|core\s+philosophy|design\s+philosophy|workload\s+suitability|when\s+to\s+use|pros\s+and\s+cons|advantages|disadvantages|benefits|trade[-\s]?offs?|bottom\s+line|quick\s+comparison|at\s+a\s+glance|comparison)\b/i;

  // High-signal concrete visual concepts (hardware, biology, architecture, astronomy, geography, physics, devices, anatomy, landmarks)
  const VISUAL_SIGNAL_RE = /\b(?:neural\s+network|transformer|architecture|diagram|pipeline|cpu|gpu|processor|chip|motherboard|ram|ssd|hardware|circuit|transistor|server|data\s+center|datacenter|satellite|rocket|telescope|galaxy|planet|solar\s+system|black\s+hole|nebula|earth|mars|moon|volcano|glacier|coral\s+reef|rainforest|desert|mountain|ocean|cell|dna|chloroplast|photosynthesis|mitochondria|human\s+heart|brain|anatomy|skeleton|lung|microscope|bacteria|virus|atom|molecule|crystal|bridge|tower|temple|castle|cathedral|pyramid|museum|stadium|skyline|city|building|campus|college|university|aircraft|airplane|engine|turbine|windmill|solar\s+panel|battery|electric\s+car|robot|drone|camera|lens|spectrum|prism|wave|magnet|battery|train|ship|submarine|ecosystem|food\s+web|water\s+cycle|cloud\s+formation|earthquake|tornado)\b/i;

  const STOP_WORDS = new Set([
    'the','and','for','with','from','that','this','are','was','were','have','has','had','not','but','can','will',
    'about','into','over','under','between','through','during','before','after','above','below','how','what','why',
    'when','where','which','who','step','section','overview','introduction','explanation','understanding','guide',
    'basics','details','detailed','key','main','important','modern','real','world','applications','using','used','works','work',
    'big','picture','closer','look','inside','deep','dive','beyond','behind','heart','role','roles','two','three','four','five',
    'stage','stages','part','parts','type','types','phase','phases','core','philosophy','suitability','workload','matters',
    'complete','simple','quick','full','brief','general','cellular','power','plants','kitchen','factory','engine','vs','versus',
    'difference','differences','comparison','compare','architectural','architecture','system','systems','process','processes',
  ]);

  const QUERY_NORMALIZE_MAP = {
    cpu: 'cpu processor',
    gpu: 'gpu graphics card',
    chloroplast: 'chloroplast diagram',
    chloroplasts: 'chloroplast plant cell',
    photosynthesis: 'photosynthesis leaf',
    mitochondria: 'mitochondria cell',
    ram: 'computer ram memory',
    ssd: 'ssd solid state drive',
    motherboard: 'computer motherboard',
  };

  function esc(s) {
    return String(s === undefined || s === null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function cleanHeading(raw) {
    return String(raw || '')
      .replace(/^\d+[\.\)]\s*/, '')
      .replace(/^#+\s*/, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function buildSectionQuery(heading, bodyText = '', rootQuery = '') {
    const cleanH = cleanHeading(heading);
    const sigReGlobal = new RegExp(VISUAL_SIGNAL_RE.source, 'gi');
    const headingSignals = (cleanH.match(sigReGlobal) || []).map((s) => s.toLowerCase().trim());
    const bodySignals = (String(bodyText || '').slice(0, 600).match(sigReGlobal) || []).map((s) => s.toLowerCase().trim());
    const rootSignals = (String(rootQuery || '').match(sigReGlobal) || []).map((s) => s.toLowerCase().trim());

    // Prefer concrete visual signals in heading first; if heading is generic ("The Two Main Stages"),
    // anchor to the strongest concrete visual concept from the section body or root prompt!
    const primarySignal = headingSignals[0] || bodySignals[0] || rootSignals[0] || '';
    if (primarySignal) {
      const normalized = QUERY_NORMALIZE_MAP[primarySignal] || primarySignal;
      // Add one helpful non-redundant qualifier from heading or root signals (max 3-4 words)
      const GENERIC_SECOND_SIGNAL = new Set(['architecture', 'diagram', 'pipeline', 'hardware', 'processor', 'chip', 'system']);
      const secondSignal = headingSignals.find((s) => s !== primarySignal && !GENERIC_SECOND_SIGNAL.has(s))
        || (headingSignals.length === 0 ? bodySignals.find((s) => s !== primarySignal && !GENERIC_SECOND_SIGNAL.has(s)) : '')
        || '';
      if (secondSignal && !normalized.includes(secondSignal)) {
        return `${primarySignal} ${secondSignal}`.slice(0, 42).trim();
      }
      return normalized;
    }

    const words = `${cleanH}`
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
    return words.slice(0, 3).join(' ');
  }

  function buildFallbackSignalQuery(heading, bodyText = '', rootQuery = '') {
    const sigReGlobal = new RegExp(VISUAL_SIGNAL_RE.source, 'gi');
    const m = `${cleanHeading(heading)} ${String(bodyText || '').slice(0, 400)} ${String(rootQuery || '')}`.match(sigReGlobal);
    if (!m || !m.length) return '';
    const first = m[0].toLowerCase().trim();
    return first;
  }

  function extractShortCaption(bodyText, heading) {
    const cleaned = String(bodyText || '')
      .replace(/(?:^|\s)[•·▪▸–—*]+(?:\s*)/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const sents = cleaned
      .split(/(?<=[.!?])\s+/)
      .map((x) => x.replace(/^[•·▪▸\-*\d.)\s]+/, '').trim())
      .filter((x) => x.length >= 30 && x.length <= 165 && !/^what\s+happens\s*:/i.test(x));
    if (sents.length) return sents[0];
    return `Visual context illustrating ${cleanHeading(heading) || 'this concept'}.`;
  }

  function chooseLayout(count) {
    const n = Number(count) || 0;
    if (n <= 0) return 'none';
    if (n === 1) return 'single';
    if (n === 2) return 'side_by_side';
    if (n === 3) return 'bento_3';
    if (n === 4) return 'grid_2x2';
    return 'carousel';
  }

  /**
   * Dynamic Image Decision Engine.
   * Accepts `{ query, sections: [{ id, heading, text }], hasCodeOnly, hasExistingImages }`.
   * Returns `{ shouldAddImages, totalPlanned, layout, plans: [{ sectionId, heading, query, caption }] }`.
   */
  function analyzeVisualNeeds({ query = '', sections = [], hasCodeOnly = false, hasExistingImages = false } = {}) {
    const q = String(query || '').trim();
    if (!q || hasCodeOnly || hasExistingImages || NON_VISUAL_QUERY_RE.test(q)) {
      return { shouldAddImages: false, totalPlanned: 0, layout: 'none', plans: [], reason: 'non_visual_or_opted_out' };
    }

    const candidates = [];
    for (let i = 0; i < (Array.isArray(sections) ? sections : []).length; i++) {
      const sec = sections[i] || {};
      const heading = cleanHeading(sec.heading || '');
      const text = String(sec.text || '').trim();
      if (!heading || NON_VISUAL_HEADING_RE.test(heading)) continue;
      if (text.length < 35) continue;
      const combined = `${heading} ${text.slice(0, 420)}`;
      const headingMatches = heading.match(new RegExp(VISUAL_SIGNAL_RE.source, 'gi')) || [];
      const matches = combined.match(new RegExp(VISUAL_SIGNAL_RE.source, 'gi')) || [];
      if (!matches.length) continue;
      // Skip abstract subheadings with no concrete visual signal in heading itself and weak body signal
      if (!headingMatches.length && matches.length < 2) continue;
      const secQuery = buildSectionQuery(heading, text, q);
      if (!secQuery) continue;
      const fallbackQuery = buildFallbackSignalQuery(heading, text, q);
      candidates.push({
        sectionId: sec.id || `sec_${i}`,
        heading,
        query: secQuery,
        fallbackQuery: fallbackQuery && fallbackQuery !== secQuery ? fallbackQuery : '',
        caption: extractShortCaption(text, heading),
        score: matches.length + (headingMatches.length ? 2 : 0),
        index: i,
      });
    }

    if (!candidates.length) {
      return { shouldAddImages: false, totalPlanned: 0, layout: 'none', plans: [], reason: 'no_concrete_visual_concepts' };
    }

    // Deduplicate identical section queries and pick up to 4 most visually distinct sections
    const seenQ = new Set();
    const picked = [];
    for (const c of candidates) {
      if (seenQ.has(c.query)) continue;
      seenQ.add(c.query);
      picked.push(c);
      if (picked.length >= 4) break;
    }

    return {
      shouldAddImages: picked.length > 0,
      totalPlanned: picked.length,
      layout: chooseLayout(picked.length),
      plans: picked,
      reason: 'visual_concepts_detected',
    };
  }

  async function retrieveImageForQuery(searchQuery, opts = {}) {
    const cleanQ = String(searchQuery || '').trim().toLowerCase();
    if (!cleanQ) return null;
    const hit = imgCache.get(cleanQ);
    if (hit && Date.now() - hit.ts < CACHE_TTL_MS) return hit.images;

    const fetchFn = opts.fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!fetchFn) return null;

    const timeoutMs = Number(opts.timeoutMs || 5500);
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let timer = null;
    try {
      const fetchPromise = Promise.resolve(fetchFn('/api/media', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'images', query: cleanQ, subject: cleanQ, limit: 3 }),
        ...(ctrl ? { signal: ctrl.signal } : {}),
      }));
      const timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(() => {
          if (ctrl) { try { ctrl.abort(); } catch {} }
          reject(new Error('image_fetch_timeout'));
        }, timeoutMs);
      });
      const r = await Promise.race([fetchPromise, timeoutPromise]);
      if (!r || !r.ok) return null;
      const data = await r.json();
      const imgs = (data && Array.isArray(data.images) ? data.images : [])
        .filter((im) => im && /^https:\/\//i.test(String(im.thumb || im.orig || im.url || '')))
        .map((im) => ({
          url: String(im.thumb || im.orig || im.url),
          origUrl: String(im.orig || im.thumb || im.url),
          alt: String(im.title || searchQuery).slice(0, 120),
          sourceUrl: String(im.sourceUrl || im.orig || ''),
          sourceName: String(im.source || im.attribution || 'Verified Public Source'),
          origin: im.origin || 'retrieved_image',
        }));
      imgCache.set(cleanQ, { ts: Date.now(), images: imgs });
      return imgs;
    } catch {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  const REAL_ENTITY_PHOTO_RE = /\b(?:college|university|campus|school|institute|temple|cathedral|mosque|church|museum|stadium|bridge|tower|castle|monument|city|skyline|building|hospital|airport|station)\b/i;

  function buildContextualImagePrompt(plan, rootQuery = '') {
    const topic = cleanHeading(plan && plan.heading || rootQuery || '');
    const hint = String(plan && plan.caption || '').replace(/\s+/g, ' ').trim().slice(0, 140);
    return `Clean, accurate educational illustration explaining ${topic}${hint ? `: ${hint}` : ''}. Crisp modern editorial diagram style, dark-friendly balanced lighting, high clarity, minimal text labels, no watermarks.`.slice(0, 320);
  }

  async function generateContextualImage(promptText, opts = {}) {
    const prompt = String(promptText || '').trim();
    if (!prompt) return null;
    const fetchFn = opts.fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!fetchFn) return null;
    const timeoutMs = Number(opts.genTimeoutMs || 28000);
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let timer = null;
    try {
      const req = Promise.resolve(fetchFn('/api/image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt, aspectRatio: '16:9', style: 'illustration' }),
        ...(ctrl ? { signal: ctrl.signal } : {}),
      }));
      const tmo = new Promise((_, reject) => {
        timer = setTimeout(() => {
          if (ctrl) { try { ctrl.abort(); } catch {} }
          reject(new Error('ai_gen_timeout'));
        }, timeoutMs);
      });
      const r = await Promise.race([req, tmo]);
      if (!r || !r.ok) return null;
      const data = await r.json();
      const firstImg = data && (data.image || (Array.isArray(data.images) && data.images[0])) || null;
      const url = firstImg && (firstImg.dataUrl || firstImg.url || (firstImg.base64 ? `data:${firstImg.mimeType || 'image/png'};base64,${firstImg.base64}` : '')) || '';
      if (!url || !/^(?:https:\/\/|data:image\/(?:png|jpeg|webp);base64,)/i.test(url)) return null;
      return {
        url,
        origUrl: url,
        alt: prompt.slice(0, 120),
        sourceUrl: '',
        sourceName: data.provider ? `AI Generated (${data.provider})` : 'AI Generated',
        origin: 'ai_generated',
        genPrompt: prompt,
      };
    } catch {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function buildStructuredImageBlock(plan, image) {
    return {
      type: 'image',
      imageId: `cimg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      sectionId: plan.sectionId,
      url: image.url,
      origUrl: image.origUrl || image.url,
      alt: plan.heading || image.alt || 'Supporting visual',
      title: plan.heading,
      caption: plan.caption,
      sourceUrl: image.sourceUrl || '',
      sourceName: image.sourceName || 'Public Source',
      origin: image.origin || 'retrieved_image',
      genPrompt: image.genPrompt || '',
      layout: 'single',
    };
  }

  function buildContextualFigureHtml(block) {
    const u = String(block && block.url || '');
    if (!block || !/^(?:https:\/\/|data:image\/(?:png|jpeg|webp);base64,)/i.test(u)) return '';
    const originLabel = block.origin === 'website_image'
      ? 'Website Image'
      : (block.origin === 'screenshot'
        ? 'Screenshot'
        : (block.origin === 'ai_generated' ? 'AI Illustration' : 'Retrieved Image'));
    const safeSrcLink = block.sourceUrl && /^https:\/\//i.test(block.sourceUrl)
      ? `<a href="${esc(block.sourceUrl)}" target="_blank" rel="noopener noreferrer">${esc(block.sourceName || 'Source')} ↗</a>`
      : esc(block.sourceName || '');
    const fullSrc = /^(?:https:\/\/|data:image\/(?:png|jpeg|webp);base64,)/i.test(String(block.origUrl || '')) ? block.origUrl : u;
    const capText = [block.title, block.caption].filter(Boolean).join(' — ');
    return (
      `<figure class="cs-ctx-fig" data-ctx-img-id="${esc(block.imageId)}" data-section-id="${esc(block.sectionId)}">` +
        `<div class="cs-ctx-img-wrap" role="button" tabindex="0" title="Click to expand" ` +
          `data-full-src="${esc(fullSrc)}" data-caption="${esc(capText)}" ` +
          `data-source-url="${esc(block.sourceUrl || '')}" data-attribution="${esc(block.sourceName || '')}">` +
          `<img src="${esc(u)}" alt="${esc(block.alt)}" width="640" height="360" loading="lazy" decoding="async" onerror="this.closest('.cs-ctx-fig')?.remove()" />` +
          `<span class="cs-ctx-origin">${esc(originLabel)}</span>` +
        `</div>` +
        `<figcaption class="cs-ctx-cap">` +
          `<div class="cs-ctx-title">${esc(block.title)}</div>` +
          `<div class="cs-ctx-desc">${esc(block.caption)}</div>` +
          (block.genPrompt ? `<div class="cs-ctx-prompt"><strong>Prompt:</strong> ${esc(block.genPrompt)}</div>` : '') +
          (safeSrcLink ? `<div class="cs-ctx-attr">Source: ${safeSrcLink}</div>` : '') +
        `</figcaption>` +
      `</figure>`
    );
  }

  function getHeadingLevel(el) {
    if (!el || el.nodeType !== 1) return 0;
    const tag = el.tagName;
    if (tag === 'H1') return 1;
    if (tag === 'H2') return 2;
    if (tag === 'H3') return 3;
    if (tag === 'H4') return 4;
    if (tag === 'DIV') {
      if (el.className && /cogni-(?:copy|code|table|micro|diagram|bot-actions|exec-fold|live-flow)|cs-ctx|cid-gen|cs-doc/.test(String(el.className))) {
        return 0;
      }
      const st = String(el.getAttribute && el.getAttribute('style') || '');
      if (/font-weight\s*:\s*(?:600|700|800|bold)/i.test(st)) {
        const fsMatch = st.match(/font-size\s*:\s*(\d+(?:\.\d+)?)px/i);
        const fs = fsMatch ? Number(fsMatch[1]) : 0;
        if (fs >= 15) return 1;
        if (fs >= 14.2) return 2;
        if (fs >= 13.2) return 3;
        if (fs >= 12.8) return 4;
      }
    }
    return 0;
  }

  function isSkippedNonProseEl(el) {
    if (!el || el.nodeType !== 1) return true;
    const cls = String(el.className || '');
    if (/cogni-(?:table-card|micro-sources|bot-actions|exec-fold|copy-card|code-card)|cs-ctx|cid-gen|cs-doc/.test(cls)) return true;
    if (el.tagName === 'HR' || el.tagName === 'SCRIPT' || el.tagName === 'STYLE' || el.tagName === 'BUTTON') return true;
    const st = String(el.getAttribute && el.getAttribute('style') || '');
    if (el.tagName === 'DIV' && /height\s*:\s*\d+px/i.test(st) && !(el.textContent || '').trim()) return true;
    return false;
  }

  function hasRealContentImage(bodyEl) {
    const imgs = Array.from(bodyEl.querySelectorAll('img'));
    return imgs.some((img) => {
      const src = String((img.getAttribute && img.getAttribute('src')) || img.src || '');
      const alt = String((img.getAttribute && img.getAttribute('alt')) || img.alt || '');
      if (/^data:image\/svg/i.test(src)) return false;
      if (/^(?:architecture|system|data|bar|dynamic)?\s*(?:diagram|chart|flowchart|tree)|^mermaid/i.test(alt.trim())) return false;
      if (!img.closest) return true;
      return !img.closest(
        '.cogni-micro-sources, .cogni-bot-actions-bar, .cogni-code-card, .cogni-copy-card-header, .cs-icon, ' +
        '.cogni-diagram-card, .cogni-diagram-stage, .mermaid, .cpd-card, .cvis-diagram-card, [data-diagram-kind], [data-diagram-id]'
      );
    });
  }

  function countNonDiagramCodeBlocks(bodyEl) {
    const nodes = Array.from(bodyEl.querySelectorAll('pre, .cogni-code-card:not(.is-output)'));
    return nodes.filter((el) => {
      if (!el.closest) return true;
      return !el.closest('.cogni-diagram-card, .cogni-diagram-stage, .mermaid, .cpd-card, .cvis-diagram-card, [data-diagram-kind], [data-diagram-id]');
    }).length;
  }

  /**
   * Walks a completed/streamed DOM response body, extracts headings (semantic h2/h3
   * AND CogniSphere formatPlainAiText styled heading divs) + adjacent prose/bullets,
   * retrieves unique verified images per visual section, and inserts each <figure> RIGHT
   * after its matching section content — never bunching all images at top or bottom.
   */
  async function enhanceResponseElement(botMsgEl, query = '', opts = {}) {
    if (!botMsgEl || botMsgEl.dataset.ctxImgDone === '1') return { placed: 0 };
    const bodyEl = botMsgEl.querySelector('.cogni-main-body-copy')
      || botMsgEl.querySelector('.cogni-response-body')
      || botMsgEl;
    if (bodyEl.querySelector('.cs-ctx-fig, .cid-gen-img, .cs-doc-card')) {
      botMsgEl.dataset.ctxImgDone = '1';
      botMsgEl.dataset.ctxImgReason = 'already_has_media_card';
      return { placed: 0 };
    }

    const children = Array.from(bodyEl.children || []);
    const allHeadings = children
      .map((el) => ({ el, level: getHeadingLevel(el) }))
      .filter((x) => x.level >= 2 && x.level <= 3);

    const effectiveHeadings = allHeadings.length
      ? allHeadings
      : children.map((el) => ({ el, level: getHeadingLevel(el) })).filter((x) => x.level >= 1 && x.level <= 3);

    if (!effectiveHeadings.length) {
      botMsgEl.dataset.ctxImgReason = 'no_headings';
      return { placed: 0 };
    }

    const codeBlockCount = countNonDiagramCodeBlocks(bodyEl);
    const sections = effectiveHeadings.map((hObj, idx) => {
      const hEl = hObj.el;
      const myLevel = hObj.level;
      const nextTextParts = [];
      let anchorEl = hEl;
      let cur = hEl.nextSibling;
      while (cur) {
        if (cur.nodeType === 1) {
          const curLevel = getHeadingLevel(cur);
          if (curLevel > 0 && curLevel <= myLevel) break;
          if (/cogni-micro-sources|cogni-bot-actions/.test(String(cur.className || ''))) break;
          const isDiagram = /diagram|flowchart|mermaid/i.test(String(cur.className || '')) || (cur.hasAttribute && cur.hasAttribute('data-diagram-id'));
          if (isDiagram) {
            // Keep anchor advancing past diagram only if we haven't seen prose below it yet
            if (anchorEl === hEl) anchorEl = cur;
          } else if (!isSkippedNonProseEl(cur)) {
            const txt = (cur.textContent || '').trim();
            if (txt) {
              nextTextParts.push(txt);
              // Prefer anchoring after prose/bullet elements (not after subheading or empty wrapper)
              if (curLevel === 0) anchorEl = cur;
            }
          }
        } else if (cur.nodeType === 3) {
          const t = (cur.nodeValue || '').trim();
          if (t) nextTextParts.push(t);
        }
        cur = cur.nextSibling;
      }
      return {
        id: `sec_${idx}`,
        heading: hEl.textContent || '',
        text: nextTextParts.join(' ').trim(),
        anchorEl,
      };
    });

    const decision = analyzeVisualNeeds({
      query,
      sections,
      hasCodeOnly: codeBlockCount > 0 && sections.length <= codeBlockCount,
      hasExistingImages: hasRealContentImage(bodyEl),
    });
    botMsgEl.dataset.ctxImgSections = String(sections.length);
    botMsgEl.dataset.ctxImgReason = String(decision.reason || '');
    if (!decision.shouldAddImages) {
      botMsgEl.dataset.ctxImgDone = '1';
      botMsgEl.dataset.ctxImgPlaced = '0';
      return { placed: 0, reason: decision.reason };
    }

    botMsgEl.dataset.ctxImgDone = '1';
    const usedUrls = new Set();
    const placedBlocks = [];
    let aiGeneratedCount = 0;

    for (const plan of decision.plans) {
      const sec = sections.find((s) => s.id === plan.sectionId);
      if (!sec || !sec.anchorEl || !sec.anchorEl.isConnected) continue;

      const ph = document.createElement('div');
      ph.className = 'cs-ctx-loading';
      ph.textContent = `Finding visual for "${plan.heading}"…`;
      sec.anchorEl.insertAdjacentElement('afterend', ph);

      let candidates = await retrieveImageForQuery(plan.query, opts);
      let chosen = Array.isArray(candidates)
        ? candidates.find((c) => !usedUrls.has(c.url) && !usedUrls.has(c.origUrl))
        : null;

      if (!chosen && plan.fallbackQuery) {
        candidates = await retrieveImageForQuery(plan.fallbackQuery, opts);
        chosen = Array.isArray(candidates)
          ? candidates.find((c) => !usedUrls.has(c.url) && !usedUrls.has(c.origUrl))
          : null;
      }

      // Live AI illustration fallback ONLY for conceptual/educational topics when no real photo is found
      // (never fabricate fake photos of real-world colleges, campuses, buildings, or landmarks!)
      const isRealEntityPhoto = REAL_ENTITY_PHOTO_RE.test(`${plan.heading} ${plan.query} ${query}`);
      if (!chosen && !isRealEntityPhoto && aiGeneratedCount < 1 && opts.allowAiFallback !== false) {
        ph.textContent = `Generating AI illustration for "${plan.heading}"…`;
        const genPrompt = buildContextualImagePrompt(plan, query);
        const generated = await generateContextualImage(genPrompt, opts);
        if (generated) {
          chosen = generated;
          aiGeneratedCount++;
        }
      }

      if (!chosen) {
        ph.remove();
        continue;
      }
      usedUrls.add(chosen.url);
      usedUrls.add(chosen.origUrl);

      const block = buildStructuredImageBlock(plan, chosen);
      const html = buildContextualFigureHtml(block);
      if (!html) {
        ph.remove();
        continue;
      }
      ph.outerHTML = html;
      placedBlocks.push(block);
    }

    botMsgEl.dataset.ctxImgPlaced = String(placedBlocks.length);
    return { placed: placedBlocks.length, layout: decision.layout, blocks: placedBlocks };
  }

  function clearCache() {
    imgCache.clear();
  }

  function openContextualFigureLightbox(wrapEl) {
    if (!wrapEl) return;
    const fig = wrapEl.closest ? wrapEl.closest('.cs-ctx-fig') : null;
    const img = wrapEl.querySelector ? wrapEl.querySelector('img') : null;
    const fullSrc = wrapEl.getAttribute('data-full-src') || (img && (img.currentSrc || img.src)) || '';
    if (!fullSrc || !/^(?:https?:\/\/|data:image\/(?:png|jpeg|webp);base64,)/i.test(fullSrc)) return;
    if (!wrapEl.getAttribute('data-full-src')) wrapEl.setAttribute('data-full-src', fullSrc);
    if (!wrapEl.getAttribute('data-caption') && fig) {
      const t = fig.querySelector('.cs-ctx-title')?.textContent?.trim() || '';
      const d = fig.querySelector('.cs-ctx-desc')?.textContent?.trim() || '';
      wrapEl.setAttribute('data-caption', [t, d].filter(Boolean).join(' — '));
    }
    if (!wrapEl.getAttribute('data-source-url') && fig) {
      const a = fig.querySelector('.cs-ctx-attr a');
      if (a && a.href) wrapEl.setAttribute('data-source-url', a.href);
      if (a && a.textContent && !wrapEl.getAttribute('data-attribution')) {
        wrapEl.setAttribute('data-attribution', a.textContent.replace(/\s*↗\s*$/, '').trim());
      }
    }
    if (root && root.CogniVisualEngine && typeof root.CogniVisualEngine.openLightboxFromTrigger === 'function') {
      root.CogniVisualEngine.openLightboxFromTrigger(wrapEl);
    } else if (fullSrc) {
      window.open(fullSrc, '_blank', 'noopener,noreferrer');
    }
  }

  if (typeof document !== 'undefined' && !document.__csCtxLightboxBound) {
    document.__csCtxLightboxBound = true;
    document.addEventListener('click', (e) => {
      const target = e.target;
      if (!target || !target.closest) return;
      // Ignore clicks on explicit attribution links inside figcaption
      if (target.closest('.cs-ctx-attr a')) return;
      const wrap = target.closest('.cs-ctx-img-wrap')
        || (target.closest('.cs-ctx-fig img') ? target.closest('.cs-ctx-fig img').parentElement : null);
      if (!wrap) return;
      e.preventDefault();
      e.stopPropagation();
      if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
      openContextualFigureLightbox(wrap);
    }, true);
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const wrap = e.target && e.target.closest ? e.target.closest('.cs-ctx-img-wrap') : null;
      if (!wrap) return;
      e.preventDefault();
      e.stopPropagation();
      openContextualFigureLightbox(wrap);
    }, true);
  }

  const API = {
    analyzeVisualNeeds,
    buildSectionQuery,
    extractShortCaption,
    chooseLayout,
    retrieveImageForQuery,
    buildStructuredImageBlock,
    buildContextualFigureHtml,
    enhanceResponseElement,
    openContextualFigureLightbox,
    buildContextualImagePrompt,
    generateContextualImage,
    clearCache,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  if (root) root.CogniContextualImages = API;
})(typeof window !== 'undefined' ? window : null);
