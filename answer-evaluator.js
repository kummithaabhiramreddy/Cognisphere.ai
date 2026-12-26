/* ==========================================================================
   CogniSphere AI — Intelligent Answer Layout & Dual Content/Presentation Evaluator
   Works across BOTH Node.js backend and vanilla browser frontend.
   Zero fake scores · Zero decorative templates · Strictly evidence-based.
   ========================================================================== */
(function (root) {
  'use strict';

  const EVAL_INTENT_RE = /\b(?:evaluate\s+(?:this|my|the|it)|review\s+(?:this|my|the|it|project|website|site|page|design|answer|report)|analy[sz]e\s+(?:this|my|the|it|website|site|page|project|design)|check\s+(?:my|this|the)\s+(?:design|website|site|page|project|answer|ui|ux|code)|is\s+this\s+good|find\s+(?:the\s+)?problems?|critique|audit|improve\s+(?:this|my|the|it)|what(?:'s|\s+is)\s+wrong\s+with|compare\s+(?:these|those|the)\s+(?:options?|sites?|websites?|products?|tools?))\b/i;

  function detectEvaluationIntent(query) {
    const q = String(query || '').trim();
    return Boolean(q && EVAL_INTENT_RE.test(q));
  }

  /**
   * Dynamically chooses the best response layout for any question without forcing
   * every response into one fixed template.
   */
  function chooseOptimalLayout(ctx = {}) {
    const q = String(ctx.query || '').trim();
    if (ctx.hasUrls && ctx.isCompare) return 'product_or_site_comparison';
    if (ctx.hasUrls) return 'website_analysis';
    if (ctx.isEval || detectEvaluationIntent(q)) return 'project_evaluation';
    if (ctx.hasAttachments) return 'document_analysis';
    if (ctx.hasCode || /\b(?:write|debug|fix|implement|refactor)\s+(?:a\s+|an\s+|the\s+)?(?:c|c\+\+|python|java|javascript|typescript|sql|html|css|program|code|function|script)\b/i.test(q)) {
      return 'programming';
    }
    if (ctx.hasNumbers || /\b(?:calculate|compute|solve|equation|derivative|integral|% of|\d+\s*[\+\-\*\/]\s*\d+)\b/i.test(q)) {
      return 'numerical';
    }
    if (/\b(?:compare|vs\.?|versus|difference\s+between)\b/i.test(q)) {
      return 'comparison';
    }
    if (/\b(?:latest|recent|research|sources?|citations?|2025|2026|report)\b/i.test(q)) {
      return 'research';
    }
    if (/\b(?:architecture|diagram|flowchart|pipeline|workflow|how\s+does|explain\s+how|cpu|gpu|neural\s+network|photosynthesis)\b/i.test(q)) {
      return 'technical_explanation';
    }
    return 'general_text';
  }

  /**
   * Deterministic evidence-based dual evaluator used when evaluating any webpage,
   * document, or assistant answer WITHOUT relying on fake numeric scores.
   * Separately audits:
   *   1) Content quality (accuracy, completeness, missing info, sources, utility)
   *   2) Presentation quality (hierarchy, image relevance/placement, responsiveness, clutter)
   */
  function evaluateContentAndPresentation(input = {}) {
    const dom = input.dom || {};
    const screenshots = Array.isArray(input.screenshots) ? input.screenshots : [];
    const hasMetaDesc = Boolean(dom.metaDescription && String(dom.metaDescription).trim().length >= 20);
    const headings = Array.isArray(dom.headings) ? dom.headings : [];
    const paragraphs = Array.isArray(dom.paragraphs) ? dom.paragraphs : [];
    const images = Array.isArray(dom.images) ? dom.images : [];
    const brokenImages = images.filter((i) => !i.loaded).length;
    const missingAlt = images.filter((i) => i.loaded && !String(i.alt || '').trim()).length;
    const nav = Array.isArray(dom.navigation) ? dom.navigation : [];
    const tables = Array.isArray(dom.tables) ? dom.tables : [];
    const buttons = Array.isArray(dom.buttons) ? dom.buttons : [];
    const h1Count = headings.filter((h) => String(h.level || '').toUpperCase() === 'H1').length;
    const textLen = String(dom.visibleText || input.text || '').trim().length;
    const sourcesCount = Number(input.sourcesCount || 0) + (input.pageUrl ? 1 : 0);

    // Dimension A — Content Evaluation
    const contentStrengths = [];
    const contentIssues = [];
    const contentImprovements = [];

    if (headings.length >= 2) contentStrengths.push(`Organized around ${headings.length} visible headings.`);
    if (hasMetaDesc) contentStrengths.push('Includes a descriptive meta description explaining page purpose.');
    if (paragraphs.length >= 2) contentStrengths.push(`Provides ${paragraphs.length} readable prose paragraph(s).`);
    if (tables.length >= 1) contentStrengths.push(`Contains ${tables.length} structured data table(s).`);
    if (sourcesCount >= 1) contentStrengths.push('Direct source URL is attached for verification.');

    if (textLen < 160) {
      contentIssues.push('Very sparse visible text; key details or context may be missing.');
      contentImprovements.push('Add clear introductory copy describing purpose, audience, and next steps.');
    }
    if (!hasMetaDesc && input.isWebpage) {
      contentIssues.push('Missing or very short meta description (weak search/context summary).');
      contentImprovements.push('Add a concise 1–2 sentence <meta name="description"> summarizing the page.');
    }
    if (input.isWebpage && buttons.length > 0) {
      contentIssues.push('Interactive button/control labels are visually present, but backend behavior is NOT verified by passive inspection.');
      contentImprovements.push('Verify each interactive control end-to-end (loading, success, and error states) before claiming it works.');
    }
    if (input.injectionDetected) {
      contentIssues.push('Detected text resembling prompt-injection instructions; treated strictly as untrusted data.');
    }
    if (!contentIssues.length) {
      contentImprovements.push('Cross-verify key factual claims against primary documentation or authoritative sources.');
    }

    // Dimension B — Presentation Evaluation
    const presStrengths = [];
    const presIssues = [];
    const presImprovements = [];

    if (h1Count === 1) presStrengths.push('Single clear H1 heading establishes strong visual hierarchy.');
    if (screenshots.length >= 1) presStrengths.push(`${screenshots.length} real screenshot(s) captured and paired beside this explanation.`);
    if (nav.length >= 2 && nav.length <= 10) presStrengths.push(`Clean navigation structure with ${nav.length} top-level item(s).`);
    if (images.length > 0 && brokenImages === 0) presStrengths.push(`All ${images.length} detected image(s) loaded without broken links.`);

    if (h1Count === 0 && input.isWebpage) {
      presIssues.push('No visible H1 heading detected, reducing top-of-page hierarchy clarity.');
      presImprovements.push('Add a single semantic <h1> describing the primary page topic.');
    } else if (h1Count > 1) {
      presIssues.push(`Multiple (${h1Count}) H1 headings found, which can dilute visual hierarchy.`);
      presImprovements.push('Keep one primary <h1> per page and use <h2>/<h3> for sub-sections.');
    }
    if (brokenImages > 0) {
      presIssues.push(`${brokenImages} broken or unloaded image(s) detected.`);
      presImprovements.push('Fix or remove failing image URLs and add fallback placeholders.');
    }
    if (missingAlt > 0) {
      presIssues.push(`${missingAlt} image(s) missing descriptive alt text (accessibility gap).`);
      presImprovements.push('Add concise alt text describing the visual purpose of each content image.');
    }
    if (nav.length > 12) {
      presIssues.push(`High navigation count (${nav.length} links) can crowd smaller viewports.`);
      presImprovements.push('Group secondary links into dropdowns or footer navigation for cleaner mobile UX.');
    }
    if (!screenshots.length && input.isWebpage) {
      presIssues.push('No real screenshot available; visual spacing, contrast, and layout alignment could not be verified.');
      presImprovements.push('Inspect with headless browser rendering to audit contrast, overlap, and mobile framing.');
    }
    if (tables.length >= 1) {
      presImprovements.push('Wrap wide tables in horizontal-scroll containers on mobile viewports to avoid overflow.');
    }
    if (!presImprovements.length) {
      presImprovements.push('Verify spacing, contrast, and image aspect ratios on both desktop and mobile viewports.');
    }

    return {
      content: {
        label: 'Content Evaluation',
        strengths: contentStrengths.slice(0, 5),
        issues: contentIssues.slice(0, 5),
        improvements: contentImprovements.slice(0, 5),
      },
      presentation: {
        label: 'Presentation Evaluation',
        strengths: presStrengths.slice(0, 5),
        issues: presIssues.slice(0, 5),
        improvements: presImprovements.slice(0, 5),
      },
    };
  }

  const API = {
    detectEvaluationIntent,
    chooseOptimalLayout,
    evaluateContentAndPresentation,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  if (root) root.CogniAnswerEvaluator = API;
})(typeof window !== 'undefined' ? window : null);
