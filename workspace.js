/* ==========================================================================
   COGNISPHERE AI — WORKSPACE CONTROLLER (v2)
   Loop-proof, zero-dependency layer over CogniSphere Pill & Core engines.
   Preserves all existing IDs, storage keys (cogniChatSessionsV1), and APIs.
   ========================================================================== */

(function () {
  'use strict';

  const CHAT_SESSIONS_KEY = 'cogniChatSessionsV1';
  const META_KEY = 'cogniWorkspaceMetaV1';
  const SETTINGS_KEY = 'cogniWorkspaceSettingsV1';
  const LAST_VIEW_KEY = 'csLastViewState_v1';
  let currentActiveChatId = '';
  let didAttemptViewRestore = false;
  let isRestoringView = false;
  const BLOCKED_PORTFOLIO_PAGES = /^(?:academics|help|geargo|gramaseva|byteloop|admins|resume|certificates|ai-future|index)\.html$/i;

  const STARTER_CATEGORIES = [
    { id: 'all', label: 'Featured' },
    { id: 'learn', label: 'Learn & Explain' },
    { id: 'code', label: 'Coding & Debug' },
    { id: 'math', label: 'Mathematics' },
    { id: 'research', label: 'Research' },
    { id: 'writing', label: 'Writing & Docs' },
    { id: 'planning', label: 'Files & Planning' },
  ];

  const STARTER_CARDS = {
    all: [
      { title: 'Code & Output', desc: 'Explain Python decorators with an example', prompt: 'Explain Python decorators with a clean example and expected output.' },
      { title: 'Math & Graphing', desc: 'Solve 2x² - 5x - 3 = 0 step by step with plot', prompt: 'Solve 2x^2 - 5x - 3 = 0 step by step and show the plot' },
      { title: 'Deep Research', desc: 'Latest stable Python and Node.js versions', prompt: 'Research the latest stable Python and Node.js versions with verified sources' },
      { title: 'Visual Diagrams', desc: 'Draw a BST for 50, 30, 70, 20, 40, 60, 80', prompt: 'Draw a binary search tree diagram for values 50, 30, 70, 20, 40, 60, 80' },
    ],
    learn: [
      { title: 'Beginner Concept', desc: 'Explain how HTTP & REST APIs work simply', prompt: 'Explain how HTTP and REST APIs work in simple beginner-friendly English with an example.' },
      { title: 'Compare Technologies', desc: 'PostgreSQL vs MongoDB in a clear table', prompt: 'Compare PostgreSQL and MongoDB with a concise comparison table and when to use each.' },
      { title: 'Exam-Ready Note', desc: 'Crisp 5-mark answer on DBMS normalization', prompt: 'Give a structured 5-mark answer on DBMS normalization (1NF, 2NF, 3NF) with examples.' },
      { title: 'Analogy Walkthrough', desc: 'Explain recursion like teaching a beginner', prompt: 'Explain recursion step by step using a simple real-world analogy and a short Python example.' },
    ],
    code: [
      { title: 'Write & Explain', desc: 'Python script to parse CSV sales totals', prompt: 'Write a clean Python program to read a CSV file of sales and compute total and average revenue, with expected output.' },
      { title: 'Debug Code', desc: 'Spot & fix common async/await JS errors', prompt: 'Explain the top 3 common async/await bugs in JavaScript with buggy code, fixed code, and why it failed.' },
      { title: 'SQL Practice', desc: 'Write JOIN & GROUP BY queries clearly', prompt: 'Show practical SQL INNER JOIN, LEFT JOIN, and GROUP BY examples using students and courses tables.' },
      { title: 'Algorithm Visual', desc: 'Binary search explained with dry run', prompt: 'Explain binary search in Python with a step-by-step dry run on [2, 5, 8, 12, 16, 23, 38].' },
    ],
    math: [
      { title: 'Quadratic Solver', desc: 'Roots, discriminant, steps & graph', prompt: 'Solve 2x^2 - 5x - 3 = 0 step by step and show the plot' },
      { title: 'Calculus Step-by-Step', desc: 'Derivative and integral of x^3 + 2x', prompt: 'Find the derivative and indefinite integral of x^3 + 2x with clear steps.' },
      { title: 'Trigonometry & Geometry', desc: 'Pythagorean theorem with right-triangle example', prompt: 'Calculate the hypotenuse of a right triangle with sides 6 and 8 and explain the formula.' },
      { title: 'Quick Percentages', desc: 'Compute compound discount & percentage change', prompt: 'What is 15% of 240 and what is the percentage increase from 120 to 168?' },
    ],
    research: [
      { title: 'Current Versions', desc: 'Check latest stable Python & Node.js releases', prompt: 'Research the latest stable Python and Node.js versions with verified sources' },
      { title: 'Official Docs Lookup', desc: 'JavaScript AbortController usage & patterns', prompt: 'Search official documentation for JavaScript AbortController and summarize usage with an example.' },
      { title: 'Tech Comparison', desc: 'React vs Vue architecture & tradeoffs', prompt: 'Research and compare React vs Vue in 2026 with sources and key tradeoffs.' },
      { title: 'Read a Website', desc: 'Summarize any public URL you paste', prompt: 'Read https://example.com and summarize what the page says honestly.' },
    ],
    writing: [
      { title: 'Professional Email', desc: 'Draft a crisp project update message', prompt: 'Write a concise, professional project status update email summarizing completed milestones, blockers, and next steps.' },
      { title: 'Documentation Spec', desc: 'Create a README template for a web app', prompt: 'Draft a clean, structured README.md template for a full-stack Node.js and vanilla JS web app.' },
      { title: 'Rewrite & Tighten', desc: 'Polish a rough paragraph for clarity', prompt: 'Give me 3 clear principles and a before/after example for rewriting technical explanations so they are easier to read.' },
      { title: 'Meeting Notes', desc: 'Turn messy notes into action items', prompt: 'Create a clean meeting notes template with decisions, action items, owners, and due dates.' },
    ],
    planning: [
      { title: 'Study Roadmap', desc: '4-week roadmap to master SQL & databases', prompt: 'Build a practical 4-week study roadmap for learning SQL and relational database design from scratch.' },
      { title: 'Project Architecture', desc: 'Design a personal AI workspace backend', prompt: 'Design a clean folder structure and API architecture for a lightweight Node.js AI assistant platform.' },
      { title: 'Analyze Uploaded File', desc: 'Summarize or extract data from PDF/CSV/DOCX', prompt: 'How do I attach a PDF, CSV, or image here and ask questions about its contents?' },
      { title: 'Save to Memory', desc: 'Remember your active project stack & goals', prompt: 'Remember my project CogniWorkspace uses Node.js, vanilla JS, and a dark obsidian theme.' },
    ],
  };

  const LANG_EXT = {
    python: 'py', py: 'py',
    javascript: 'js', js: 'js',
    typescript: 'ts', ts: 'ts',
    html: 'html', css: 'css',
    sql: 'sql', json: 'json',
    bash: 'sh', sh: 'sh', shell: 'sh',
    java: 'java', c: 'c', cpp: 'cpp',
    markdown: 'md', md: 'md',
    yaml: 'yml', yml: 'yml',
    text: 'txt', txt: 'txt',
  };

  // In-session file previews (Blob URLs cannot persist across reload)
  const sessionFileBlobs = new Map();
  let activeCategory = 'all';
  let searchQuery = '';
  let activeProjectFilter = '';
  let artifactState = { title: 'Workspace', lang: 'text', content: '', kind: 'editor', blobUrl: '' };
  let recognition = null;
  let isRecording = false;
  let cachedHealth = null;
  let lastHistorySig = '';
  let dragDepth = 0;

  /* ========================================================================
     PERSISTENCE HELPERS
     ======================================================================== */
  function escapeHtml(s) {
    return String(s || '').replace(/[&<>'"]/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;',
    }[ch] || ch));
  }

  function loadSessions() {
    try {
      const raw = localStorage.getItem(CHAT_SESSIONS_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch (e) {
      return [];
    }
  }

  function saveSessions(list) {
    try {
      localStorage.setItem(CHAT_SESSIONS_KEY, JSON.stringify(list.slice(0, 60)));
    } catch (e) { }
  }

  function loadMeta() {
    const fallback = { pinnedIds: [], projectMap: {}, projects: [], library: [] };
    try {
      const raw = localStorage.getItem(META_KEY);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return {
        pinnedIds: Array.isArray(parsed.pinnedIds) ? parsed.pinnedIds : [],
        projectMap: parsed.projectMap && typeof parsed.projectMap === 'object' ? parsed.projectMap : {},
        projects: Array.isArray(parsed.projects) ? parsed.projects : [],
        library: Array.isArray(parsed.library) ? parsed.library : [],
      };
    } catch (e) {
      return fallback;
    }
  }

  function saveMeta(meta) {
    try {
      localStorage.setItem(META_KEY, JSON.stringify(meta));
    } catch (e) { }
  }

  function loadSettings() {
    const defaults = {
      fontScale: 1,
      compact: false,
      reduceMotion: false,
      enterToSend: true,
      artifactWidth: 440,
    };
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      return raw ? { ...defaults, ...JSON.parse(raw) } : defaults;
    } catch (e) {
      return defaults;
    }
  }

  function saveSettings(s) {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
    } catch (e) { }
    applySettings(s);
  }

  function applySettings(s) {
    document.documentElement.style.setProperty('--cs-font-scale', String(s.fontScale || 1));
    document.documentElement.style.setProperty('--cs-artifact-w', `${Math.min(760, Math.max(320, Number(s.artifactWidth) || 440))}px`);
    document.body.classList.toggle('cs-compact', Boolean(s.compact));
    document.body.classList.toggle('cs-reduce-motion', Boolean(s.reduceMotion));
  }

  function showToast(/* msg */) {
    // Floating header toast notifications disabled globally by user preference
  }

  /* ========================================================================
     1. PERMANENT APP SHELL (× NEVER closes or removes page)
     ======================================================================== */
  function forceChatboxOpen() {
    const dropdown = document.getElementById('askCognispherePillDropdown');
    const wrap = document.getElementById('askCognispherePillWrap');
    if (dropdown) {
      if (dropdown.classList.contains('minimized')) dropdown.classList.remove('minimized');
      if (!dropdown.classList.contains('open')) dropdown.classList.add('open');
    }
    if (wrap && !wrap.classList.contains('card-is-open')) wrap.classList.add('card-is-open');
    if (!document.body.classList.contains('ai-card-open')) document.body.classList.add('ai-card-open');
  }

  function lockCloseApi() {
    window.closeCognisphereCard = function () {
      forceChatboxOpen();
    };
  }

  function installGlobalGuards() {
    lockCloseApi();

    document.addEventListener('click', (e) => {
      if (e.target.closest('#cogniAiCloseBtn, #cogniAiMinimizeBtn, #cogniDragHandle')) {
        e.preventDefault();
        e.stopPropagation();
        forceChatboxOpen();
        return;
      }
      const opt = e.target.closest('.cogni-page-opt[data-page], .cogni-mention-item[data-page]');
      if (opt) {
        const p = (opt.getAttribute('data-page') || '').trim();
        if (BLOCKED_PORTFOLIO_PAGES.test(p)) {
          e.preventDefault();
          e.stopPropagation();
          document.getElementById('cogniMentionPopup')?.classList.remove('active');
          document.getElementById('cogniPagesPopover')?.classList.remove('active');
          document.getElementById('askCognispherePillInput')?.focus();
        }
        return;
      }

      // Keep website/source links opening in a new browser tab; let trees, diagrams, images, maps & cards
      // open in the full-page #cogniVisualLightbox overlay right across the entire CogniSphere page (NOT Split Workspace).
      if (e.button === 0) {
        const inChat = e.target.closest('#cogniAiChatBody, .cogni-ai-chat-body, .cs-modal-body, #csWritingExpandBackdrop');
        if (inChat) {
          const link = e.target.closest('a[href]');
          if (link && !link.hasAttribute('download')) {
            let rawHref = (link.getAttribute('href') || '').trim();
            if (/^\/\//.test(rawHref)) rawHref = 'https:' + rawHref;
            if (/^https?:\/\//i.test(rawHref)) {
              link.setAttribute('target', '_blank');
              link.setAttribute('rel', 'noopener noreferrer');
              link.setAttribute('data-bypass-workspace', '1');
              if (link.getAttribute('onclick')) {
                e.preventDefault();
                e.stopPropagation();
                window.open(rawHref, '_blank', 'noopener,noreferrer');
              }
              return;
            }
          }

          const tsJump = e.target.closest('.cogni-ts-jump-btn[data-jump-url]');
          if (tsJump) {
            const url = (tsJump.getAttribute('data-jump-url') || '').trim();
            if (/^https?:\/\//i.test(url)) {
              e.preventDefault();
              e.stopPropagation();
              window.open(url, '_blank', 'noopener,noreferrer');
              return;
            }
          }

          // Clicking any diagram/tree/map/design/profile/image ensures the full-page overlay is promoted to document.body
          if (e.target.closest('.cogni-diagram-card, .cogni-map-card, .cogni-design-expand-btn, .cogni-profile-card, .cogni-visual-img-card, .cs-ctx-img-wrap, .cvr-shot-wrap, .wir-shot-trigger')) {
            setTimeout(ensureLightboxFullPage, 0);
            setTimeout(ensureLightboxFullPage, 60);
          }

          // Design card inline SVG export button
          const designExpBtn = e.target.closest('.cogni-design-export-btn');
          if (designExpBtn) {
            const dCard = designExpBtn.closest('.cogni-design-card');
            const svgEl = dCard && dCard.querySelector('svg');
            if (svgEl) {
              e.preventDefault();
              e.stopPropagation();
              downloadSvgClean(svgEl, dCard.getAttribute('data-title') || dCard.getAttribute('data-design-type') || 'diagram');
              return;
            }
          }
        }

        // Intercept Download button inside full-page lightbox so trees, diagrams, plots & images reliably download
        const lbOverlay = document.getElementById('cogniVisualLightbox');
        if (lbOverlay && lbOverlay.classList.contains('open')) {
          const dlBtn = e.target.closest('#cogniVisualLightbox [data-lb-act="dlsvg"]');
          if (dlBtn) {
            e.preventDefault();
            e.stopPropagation();
            const titleText = (lbOverlay.querySelector('.cogni-lightbox-title')?.textContent || 'diagram').trim();
            const svgEl = lbOverlay.querySelector('.cogni-lightbox-stage svg');
            if (svgEl) {
              downloadSvgClean(svgEl, titleText);
              return;
            }
            const imgEl = lbOverlay.querySelector('.cogni-lightbox-stage img.cogni-lb-main-img, .cogni-lightbox-stage img');
            if (imgEl && (imgEl.currentSrc || imgEl.getAttribute('src'))) {
              downloadImageClean(imgEl.currentSrc || imgEl.getAttribute('src'), titleText);
              return;
            }
            showToast('Nothing downloadable in this view');
            return;
          }

          // Keep lightbox full-page across Zoom / Prev / Next / tab switches
          if (e.target.closest('#cogniVisualLightbox [data-lb-act], #cogniVisualLightbox .cogni-lb-design-tab, #cogniVisualLightbox .cogni-lb-cat-chip, #cogniVisualLightbox .cogni-lb-gal-thumb')) {
            setTimeout(ensureLightboxFullPage, 10);
          }

          // Click outside the full-page lightbox dialog to close it
          if (e.target === lbOverlay) {
            lbOverlay.classList.remove('open');
            document.body.classList.remove('cs-lightbox-docked');
            if (window.CogniZoomPan && window.CogniZoomPan.clearExpanded) window.CogniZoomPan.clearExpanded('lightbox');
            return;
          }
        }
      }
    }, true);

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const lb = document.getElementById('cogniVisualLightbox');
        if (lb && lb.classList.contains('open')) {
          lb.classList.remove('open');
          document.body.classList.remove('cs-lightbox-docked');
          if (window.CogniZoomPan && window.CogniZoomPan.clearExpanded) window.CogniZoomPan.clearExpanded('lightbox');
          return;
        }
        const modal = document.getElementById('csModalBackdrop');
        if (modal && modal.classList.contains('open')) {
          closeModal();
          return;
        }
        if (window.__cogniActiveAbort && typeof window.__cogniActiveAbort.abort === 'function') {
          stopGeneration();
          return;
        }
        if (document.body.classList.contains('cs-multiline-mode')) {
          setMultilineMode(false);
        }
      }
    });
  }

  function closeMobileSidebar() {
    document.body.classList.remove('cs-mobile-sidebar-open');
  }

  function triggerMenuAction(action) {
    forceChatboxOpen();
    const el = document.querySelector(`.cogni-menu-item[data-chat-action="${action}"]`);
    if (el) {
      el.click();
    } else {
      document.getElementById('cogniAiMenuBtn')?.click();
      setTimeout(() => document.querySelector(`.cogni-menu-item[data-chat-action="${action}"]`)?.click(), 50);
    }
    closeMobileSidebar();
  }

  function submitPrompt(promptText) {
    forceChatboxOpen();
    setMultilineMode(false);
    const input = document.getElementById('askCognispherePillInput');
    const submitBtn = document.getElementById('askCognispherePillSubmit');
    if (!input) return;
    input.value = promptText;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    if (submitBtn && !submitBtn.disabled) {
      document.body.classList.add('cs-is-generating');
      document.getElementById('csStopGenBtn')?.classList.add('show');
      submitBtn.click();
    } else {
      document.body.classList.add('cs-is-generating');
      document.getElementById('csStopGenBtn')?.classList.add('show');
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    }
    setTimeout(() => renderSidebarHistory(true), 250);
  }

  function stopGeneration() {
    try {
      if (window.__cogniActiveAbort && typeof window.__cogniActiveAbort.abort === 'function') {
        window.__cogniActiveAbort.abort();
      }
      document.querySelectorAll('.cogni-cancel-research-btn').forEach((c) => {
        try { c.click(); } catch (e) { }
      });
      document.getElementById('cogniStopDomBtn')?.click();
      showToast('Generation stopped');
    } catch (e) { }
    syncStopButton();
  }

  function syncStopButton() {
    const btn = document.getElementById('csStopGenBtn');
    const input = document.getElementById('askCognispherePillInput');
    if (!btn) return;
    const isBusy = Boolean(
      document.querySelector('#cogniAiChatBody .cogni-ai-status-wrap') ||
      document.querySelector('#cogniAiChatBody .cogni-cancel-research-btn') ||
      (input && input.disabled)
    );
    btn.classList.toggle('show', isBusy);
    document.body.classList.toggle('cs-is-generating', isBusy);
  }

  /* ========================================================================
     2. MOUNT ENHANCEMENTS (Welcome categories, Header, Composer tools)
     ======================================================================== */
  function renderWelcomeCards() {
    const grid = document.getElementById('csStarterGrid');
    if (!grid) return;
    const wandIcon = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 4V2"/><path d="M15 16v-2"/><path d="M8 9h2"/><path d="M20 9h2"/><path d="M17.8 11.8L19 13"/><path d="M15 9h0"/><path d="M17.8 6.2L19 5"/><path d="M3 21l9-9"/><path d="M12.2 6.2L11 5"/></svg>';
    grid.innerHTML = `
      <div class="cs-starter-card" data-prompt="Help me write a clear, accurate, step-by-step response to my next question with practical examples.">
        <div class="cs-starter-card-copy">
          <span class="cs-starter-title">Smart Response Assistant</span>
          <span class="cs-starter-desc">Create instant, accurate AI replies.</span>
        </div>
        <button type="button" class="cs-starter-gen-btn is-primary" data-prompt="Help me write a clear, accurate, step-by-step response to my next question with practical examples.">
          ${wandIcon}<span>Generate</span>
        </button>
      </div>
      <div class="cs-starter-card" data-prompt="Research the latest verified advancements in artificial intelligence and summarize key insights with sources.">
        <div class="cs-starter-card-copy">
          <span class="cs-starter-title">Intelligent Research Assistant</span>
          <span class="cs-starter-desc">Research topics and get key insights.</span>
        </div>
        <button type="button" class="cs-starter-gen-btn" data-prompt="Research the latest verified advancements in artificial intelligence and summarize key insights with sources.">
          ${wandIcon}<span>Generate</span>
        </button>
      </div>
    `;
  }

  let deepSearchActive = false;

  async function populateHeaderModelSelect() {
    const sel = document.getElementById('csHeaderModelSelect');
    if (!sel) return;
    try {
      const r = await fetch('/api/providers', { cache: 'no-store' });
      if (!r.ok) return;
      const d = await r.json();
      const providers = Array.isArray(d.providers) ? d.providers : [];
      const configured = providers.filter((p) => p.configured && !p.adminDisabled);
      const currentPrimary = (d.policy && d.policy.primaryProvider) || '';
      const opts = ['<option value="">CogniSphere AI · Auto</option>'];
      configured.forEach((p) => {
        const shortLabel = String(p.label || p.id).replace(/\s*\(.*?\)\s*/g, '').replace(/\s+Adapter$/i, '').replace(/^Google\s+/i, '');
        opts.push(`<option value="${escapeHtml(p.id)}" ${p.id === currentPrimary ? 'selected' : ''}>CogniSphere AI · ${escapeHtml(shortLabel)}</option>`);
      });
      sel.innerHTML = opts.join('');
    } catch (e) { }
  }

  function shareCurrentConversation() {
    const chatBody = document.getElementById('cogniAiChatBody');
    const msgs = chatBody ? Array.from(chatBody.querySelectorAll('.cogni-msg')) : [];
    if (!msgs.length) {
      showToast('Start a conversation before sharing');
      return;
    }
    const transcript = msgs.map((m) => {
      const role = m.classList.contains('user') ? 'User' : 'CogniSphere AI';
      const txt = (m.querySelector('.cogni-msg-bubble')?.innerText || '').trim();
      return txt ? `${role}:\n${txt}` : '';
    }).filter(Boolean).join('\n\n---\n\n');
    if (!transcript) {
      showToast('Nothing to copy yet');
      return;
    }
    navigator.clipboard.writeText(transcript)
      .then(() => showToast('Conversation copied to share'))
      .catch(() => showToast('Could not copy conversation'));
  }

  function focusComposerWithText(prefill, selectEnd = true) {
    const ta = document.getElementById('csMultilineTextarea');
    const inp = document.getElementById('askCognispherePillInput');
    if (ta) {
      ta.value = prefill;
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      ta.focus();
      if (selectEnd) ta.setSelectionRange(ta.value.length, ta.value.length);
    } else if (inp) {
      inp.value = prefill;
      inp.focus();
    }
  }

  function setMultilineMode(enabled) {
    const input = document.getElementById('askCognispherePillInput');
    const ta = document.getElementById('csMultilineTextarea');
    if (!input || !ta) return;
    if (enabled) {
      ta.value = input.value;
      document.body.classList.add('cs-multiline-mode');
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    } else {
      input.value = ta.value;
      document.body.classList.remove('cs-multiline-mode');
      input.focus();
    }
  }

  function ensureExternalLinksOpenInNewTab() {
    const scope = document.getElementById('cogniAiChatBody');
    if (!scope) return;
    scope.querySelectorAll('a[href]').forEach((a) => {
      const href = String(a.getAttribute('href') || '').trim();
      if (/^https?:\/\//i.test(href) || /^\/\//.test(href)) {
        if (a.getAttribute('target') !== '_blank') a.setAttribute('target', '_blank');
        a.setAttribute('rel', 'noopener noreferrer');
        a.setAttribute('data-bypass-workspace', '1');
      }
    });
  }

  function syncHeaderChatTitle() {
    const titleEl = document.getElementById('csAutoChatTitle');
    if (!titleEl) return;
    const nativeName = document.getElementById('cogniHeaderChatName');
    const chatBody = document.getElementById('cogniAiChatBody');
    const welcomeHero = document.getElementById('cogniWelcomeHero');
    const isWelcome = welcomeHero && !welcomeHero.classList.contains('hidden');
    let nextTitle = 'CogniSphere AI';
    if (!isWelcome) {
      const fromNative = (nativeName && nativeName.textContent || '').trim();
      if (fromNative && !/^cognisphere/i.test(fromNative) && !/portfolio/i.test(fromNative)) {
        nextTitle = fromNative;
      } else if (chatBody) {
        const firstUser = chatBody.querySelector('.cogni-msg.user .cogni-msg-bubble, .cid-user-bubble');
        const txt = (firstUser && (firstUser.innerText || firstUser.textContent) || '').replace(/\s+/g, ' ').trim();
        if (txt) nextTitle = txt.length > 54 ? txt.slice(0, 52).trim() + '…' : txt;
      }
    }
    if (titleEl.textContent !== nextTitle) {
      titleEl.textContent = nextTitle;
      titleEl.title = nextTitle;
    }
  }

  function enhanceMountedUI() {
    forceChatboxOpen();

    // Ensure accessibility name/id on any unnamed CogniSphere input to eliminate DevTools warning
    const input = document.getElementById('askCognispherePillInput');
    if (input) {
      if (input.placeholder !== 'Ask CogniSphere anything...') input.placeholder = 'Ask CogniSphere anything...';
      if (!input.getAttribute('name')) input.setAttribute('name', 'cogniPrompt');
      if (!input.getAttribute('aria-label')) input.setAttribute('aria-label', 'Ask CogniSphere anything');
    }

    // Header enhancements: model selector dropdown (left) + Workspace / Share / Help (right)
    const header = document.getElementById('cogniAiHeader');
    if (header) {
      const titleWrap = header.querySelector('.cogni-ai-title');
      if (titleWrap && !document.getElementById('csSidebarOpenBtn')) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.id = 'csSidebarOpenBtn';
        btn.className = 'cs-sidebar-open-btn';
        btn.title = 'Open sidebar';
        btn.setAttribute('aria-label', 'Open sidebar');
        btn.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>';
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (window.innerWidth <= 860) document.body.classList.add('cs-mobile-sidebar-open');
          else document.body.classList.toggle('cs-rail-mode');
        });
        titleWrap.prepend(btn);

        const modelSelWrap = document.createElement('div');
        modelSelWrap.className = 'cs-header-model-wrap';
        modelSelWrap.innerHTML = `<span id="csAutoChatTitle" class="cs-auto-chat-title" title="CogniSphere AI">CogniSphere AI</span>`;
        titleWrap.appendChild(modelSelWrap);

        const projPill = document.createElement('span');
        projPill.id = 'csHeaderProjectPill';
        projPill.className = 'cs-header-project-pill';
        titleWrap.appendChild(projPill);
        syncHeaderChatTitle();
      }

      const actions = header.querySelector('.cogni-ai-actions');
      if (actions && !document.getElementById('csOpenWorkspaceBtn')) {
        const helpHdrBtn = document.createElement('button');
        helpHdrBtn.type = 'button';
        helpHdrBtn.id = 'csHeaderHelpBtn';
        helpHdrBtn.className = 'cs-header-icon-btn';
        helpHdrBtn.title = 'Help & Diagnostics';
        helpHdrBtn.setAttribute('aria-label', 'Help and Diagnostics');
        helpHdrBtn.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>';
        helpHdrBtn.addEventListener('click', openHelpModal);

        const shareBtn = document.createElement('button');
        shareBtn.type = 'button';
        shareBtn.id = 'csHeaderShareBtn';
        shareBtn.className = 'cs-header-icon-btn';
        shareBtn.title = 'Copy conversation to share';
        shareBtn.setAttribute('aria-label', 'Share conversation');
        shareBtn.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/></svg>';
        shareBtn.addEventListener('click', shareCurrentConversation);

        const wsBtn = document.createElement('button');
        wsBtn.type = 'button';
        wsBtn.id = 'csOpenWorkspaceBtn';
        wsBtn.className = 'cs-header-ws-btn';
        wsBtn.title = 'Open Split Artifact Workspace';
        wsBtn.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><line x1="15" y1="4" x2="15" y2="20"/></svg><span>Workspace</span>';
        wsBtn.addEventListener('click', () => {
          if (document.body.classList.contains('cs-artifact-open')) closeArtifactPanel();
          else openEditorArtifact('Scratchpad.md', 'markdown', artifactState.content || '# Workspace Notes\n\nPaste code, draft documents, or click "Open in Workspace" on any code response.\n');
        });
        actions.prepend(helpHdrBtn);
        actions.prepend(shareBtn);
        actions.prepend(wsBtn);
      }
    }

    // Welcome screen: EXACT Proxyum monochrome layout (no large floating logo, 2 starter cards, 3 quick actions)
    const welcomeHero = document.getElementById('cogniWelcomeHero');
    if (welcomeHero) {
      const titleEl = welcomeHero.querySelector('.cogni-welcome-title');
      if (titleEl && titleEl.textContent.trim() !== 'Welcome to CogniSphere!') {
        titleEl.textContent = 'Welcome to CogniSphere!';
      }
      const sub = welcomeHero.querySelector('.cogni-welcome-sub');
      if (sub && sub.textContent.trim() !== 'Your Intelligent AI Workspace 👋') {
        sub.textContent = 'Your Intelligent AI Workspace 👋';
      }
      if (!document.getElementById('csStarterGrid')) {
        const startersWrap = document.createElement('div');
        startersWrap.id = 'csStartersWrap';
        startersWrap.className = 'cs-starters-wrap';

        const startersLabel = document.createElement('div');
        startersLabel.className = 'cs-starters-label';
        startersLabel.textContent = 'Starters';
        startersWrap.appendChild(startersLabel);

        const grid = document.createElement('div');
        grid.id = 'csStarterGrid';
        grid.className = 'cs-starter-grid';
        grid.addEventListener('click', (e) => {
          const btn = e.target.closest('[data-prompt]');
          if (btn) submitPrompt(btn.getAttribute('data-prompt'));
        });
        startersWrap.appendChild(grid);
        welcomeHero.appendChild(startersWrap);

        const quickRow = document.createElement('div');
        quickRow.id = 'csQuickRow';
        quickRow.className = 'cs-quick-row';
        quickRow.innerHTML = `
          <button type="button" class="cs-quick-pill" data-prompt="Research current market trends in artificial intelligence and summarize the top insights with sources.">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>
            <span>Market Trend Research</span>
          </button>
          <button type="button" class="cs-quick-pill" data-prompt="Generate a structured executive report comparing Python, JavaScript, and Go for modern backend development.">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>
            <span>Generate Reports</span>
          </button>
          <button type="button" class="cs-quick-pill" data-prompt="Draw a clean binary search tree diagram using 50, 30, 70, 20, 40, 60, 80 and explain the traversal orders.">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/></svg>
            <span>Create Data Visual</span>
          </button>
        `;
        quickRow.addEventListener('click', (e) => {
          const pill = e.target.closest('.cs-quick-pill[data-prompt]');
          if (pill) submitPrompt(pill.getAttribute('data-prompt'));
        });
        welcomeHero.appendChild(quickRow);
        renderWelcomeCards();
      }
    }

    // Composer enhancements: large Proxyum rectangular composer + bottom toolbar
    const composerShell = document.querySelector('.cogni-composer-shell');
    const inputRow = document.querySelector('.ask-cognisphere-input-row.chrome-composer');
    const submitBtn = document.getElementById('askCognispherePillSubmit');
    if (composerShell && !document.getElementById('csMultilineTextarea')) {
      const ta = document.createElement('textarea');
      ta.id = 'csMultilineTextarea';
      ta.className = 'cs-multiline-textarea';
      ta.name = 'cogniPromptMultiline';
      ta.rows = 2;
      ta.placeholder = 'Ask CogniSphere anything...';
      ta.setAttribute('aria-label', 'Ask CogniSphere anything');
      const getComposerMinH = () => (window.innerWidth <= 860 ? 34 : 54);
      const autoResize = () => {
        const minH = getComposerMinH();
        const maxH = window.innerWidth <= 860 ? 88 : 180;
        ta.style.height = 'auto';
        ta.style.height = Math.min(maxH, Math.max(minH, ta.scrollHeight)) + 'px';
      };
      ta.addEventListener('input', () => {
        const inp = document.getElementById('askCognispherePillInput');
        if (inp) inp.value = ta.value;
        window.__cogniPendingMultilinePrompt = ta.value;
        autoResize();
      });
      ta.addEventListener('keydown', (e) => {
        const settings = loadSettings();
        if (e.key === 'Enter' && !e.shiftKey && settings.enterToSend) {
          e.preventDefault();
          let val = ta.value.replace(/\r\n/g, '\n').trim();
          if (!val) return;
          if (deepSearchActive && !/^deep\s+research/i.test(val)) {
            val = `Research with verified sources: ${val}`;
          }
          // Preserve exact multiline text (\n, \n\n, indentation, headings, code blocks) —
          // HTML <input type="text"> silently strips every newline!
          window.__cogniPendingMultilinePrompt = val;
          const inp = document.getElementById('askCognispherePillInput');
          if (inp) inp.value = val;
          ta.value = '';
          ta.style.height = `${getComposerMinH()}px`;
          document.body.classList.add('cs-is-generating');
          document.getElementById('csStopGenBtn')?.classList.add('show');
          document.getElementById('askCognispherePillSubmit')?.click();
          dismissMobileKeyboard();
        }
      });
      ta.addEventListener('paste', handleClipboardPaste);
      composerShell.prepend(ta);
      if (window.innerWidth <= 860) {
        ta.setAttribute('rows', '1');
        ta.style.height = '34px';
      }
    }

    if (input && !input.dataset.csEnhanced) {
      input.dataset.csEnhanced = '1';
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey && input.value.trim()) {
          document.body.classList.add('cs-is-generating');
          document.getElementById('csStopGenBtn')?.classList.add('show');
          setTimeout(dismissMobileKeyboard, 30);
        }
      }, true);
      input.addEventListener('paste', handleClipboardPaste);
    }

    // Intercept Send button click so textarea value + Deep Search mode always feed into native submit
    if (submitBtn && !submitBtn.dataset.csTaSynced) {
      submitBtn.dataset.csTaSynced = '1';
      submitBtn.addEventListener('click', () => {
        const ta = document.getElementById('csMultilineTextarea');
        const inp = document.getElementById('askCognispherePillInput');
        if (ta && inp) {
          let val = ta.value.replace(/\r\n/g, '\n').trim();
          if (val) {
            if (deepSearchActive && !/^deep\s+research|^research with verified/i.test(val)) {
              val = `Research with verified sources: ${val}`;
            }
            window.__cogniPendingMultilinePrompt = val;
            inp.value = val;
            ta.value = '';
            ta.style.height = `${window.innerWidth <= 860 ? 34 : 54}px`;
          }
        }
        // Auto-close mobile virtual keyboard right after Send so answer has full screen space
        setTimeout(dismissMobileKeyboard, 30);
      }, true);
    }

    if (inputRow && submitBtn && !document.getElementById('csVoiceBtn')) {
      const attachPill = document.createElement('button');
      attachPill.type = 'button';
      attachPill.id = 'csAttachToolbarBtn';
      attachPill.className = 'cs-tb-pill';
      attachPill.title = 'Attach files (max 20 per message)';
      attachPill.innerHTML = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg><span>Attach</span>';
      attachPill.addEventListener('click', () => document.getElementById('cogniHiddenFileInput')?.click());

      const deepBtn = document.createElement('button');
      deepBtn.type = 'button';
      deepBtn.id = 'csDeepSearchBtn';
      deepBtn.className = 'cs-tb-pill';
      deepBtn.title = 'Toggle Deep Search mode (verified web research)';
      deepBtn.innerHTML = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><line x1="20" y1="20" x2="16.5" y2="16.5"/></svg><span>Deep Search</span>';
      deepBtn.addEventListener('click', () => {
        deepSearchActive = !deepSearchActive;
        deepBtn.classList.toggle('is-active', deepSearchActive);
        showToast(deepSearchActive ? 'Deep Search enabled for next message' : 'Deep Search turned off');
        document.getElementById('csMultilineTextarea')?.focus();
      });

      const imgBtn = document.createElement('button');
      imgBtn.type = 'button';
      imgBtn.id = 'csGenImgToolbarBtn';
      imgBtn.className = 'cs-tb-pill';
      imgBtn.title = 'Request verified image links';
      imgBtn.innerHTML = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M21 16l-5-5-4 4-2.5-2.5L3 19"/></svg><span>Generate Image</span>';
      imgBtn.addEventListener('click', () => {
        focusComposerWithText('Show me verified image links for ');
      });

      const plusNative = document.getElementById('cogniComposerPlusBtn');
      if (plusNative && plusNative.nextSibling) {
        inputRow.insertBefore(imgBtn, plusNative.nextSibling);
        inputRow.insertBefore(deepBtn, imgBtn);
        inputRow.insertBefore(attachPill, deepBtn);
      } else {
        inputRow.insertBefore(attachPill, submitBtn);
        inputRow.insertBefore(deepBtn, submitBtn);
        inputRow.insertBefore(imgBtn, submitBtn);
      }

      const stopBtn = document.createElement('button');
      stopBtn.type = 'button';
      stopBtn.id = 'csStopGenBtn';
      stopBtn.className = 'cs-stop-gen-btn';
      stopBtn.title = 'Stop generating (Esc)';
      stopBtn.setAttribute('aria-label', 'Stop generating');
      stopBtn.innerHTML = '<span class="cs-stop-square"></span>';
      stopBtn.addEventListener('click', stopGeneration);
      inputRow.insertBefore(stopBtn, submitBtn);

      const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
      const voiceBtn = document.createElement('button');
      voiceBtn.type = 'button';
      voiceBtn.id = 'csVoiceBtn';
      voiceBtn.className = 'cs-composer-aux-btn';
      voiceBtn.title = SpeechRec ? 'Voice input' : 'Voice input not supported in this browser';
      voiceBtn.setAttribute('aria-label', 'Voice input');
      voiceBtn.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg>';
      if (!SpeechRec) {
        voiceBtn.style.opacity = '0.4';
        voiceBtn.style.cursor = 'not-allowed';
      } else {
        voiceBtn.addEventListener('click', () => toggleVoiceInput(voiceBtn, SpeechRec));
      }
      inputRow.insertBefore(voiceBtn, stopBtn);

      // Clean white Send arrow icon (matches Proxyum reference)
      submitBtn.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" stroke="none"><path d="M12 3l8 16-8-4-8 4z"/></svg>';
    }

    const sideDock = document.querySelector('.cogni-side-dock');
    if (sideDock && !document.getElementById('csComposerFooter')) {
      const foot = document.createElement('div');
      foot.id = 'csComposerFooter';
      foot.className = 'cs-composer-footer';
      foot.innerHTML = `
        <span class="cs-composer-note">Don't enter sensitive info. AI may generate inaccurate or incomplete responses.</span>
      `;
      sideDock.appendChild(foot);
    }

    // Hook file input change to record files in Library & keep preview blobs
    const hiddenFileInput = document.getElementById('cogniHiddenFileInput');
    if (hiddenFileInput && !hiddenFileInput.dataset.csTracked) {
      hiddenFileInput.dataset.csTracked = '1';
      hiddenFileInput.addEventListener('change', () => {
        trackUploadedFiles(hiddenFileInput.files);
      });
    }

    // Update browser URL input placeholder & clean portfolio labels from popups/menus
    const urlInput = document.getElementById('cogniBrowserUrlInput');
    if (urlInput && /help\.html/i.test(urlInput.placeholder || '')) {
      urlInput.placeholder = 'Open any website URL (e.g. https://example.com)';
    }
    const plusBtn = document.getElementById('cogniComposerPlusBtn');
    if (plusBtn) {
      plusBtn.title = 'Attach files';
      plusBtn.setAttribute('aria-label', 'Attach files');
    }
    const popHead = document.querySelector('#cogniBrowserAllPopup .cogni-browser-all-head span');
    if (popHead) {
      const labelSpan = popHead.querySelector('span');
      if (labelSpan && /browser tabs/i.test(labelSpan.textContent || '')) {
        labelSpan.textContent = 'Attach Files & Open URL';
      }
    }
    const menuTitle = document.getElementById('cogniMenuChatTitle');
    if (menuTitle && /portfolio/i.test(menuTitle.textContent || '')) {
      menuTitle.textContent = 'CogniSphere AI';
    }
  }

  /* ========================================================================
     3. VOICE INPUT, DRAG-DROP & CLIPBOARD PASTE
     ======================================================================== */
  function toggleVoiceInput(btn, SpeechRec) {
    if (isRecording && recognition) {
      recognition.stop();
      return;
    }
    try {
      recognition = new SpeechRec();
      recognition.lang = 'en-US';
      recognition.interimResults = true;
      recognition.continuous = false;
      const input = document.getElementById('askCognispherePillInput');
      const baseText = input ? input.value.trim() : '';

      recognition.onstart = () => {
        isRecording = true;
        btn.classList.add('recording');
        showToast('Listening...');
      };
      recognition.onresult = (evt) => {
        let transcript = '';
        for (let i = 0; i < evt.results.length; i++) {
          transcript += evt.results[i][0].transcript;
        }
        const combined = (baseText ? baseText + ' ' : '') + transcript.trim();
        if (input) input.value = combined;
        const ta = document.getElementById('csMultilineTextarea');
        if (ta) ta.value = combined;
      };
      recognition.onerror = () => showToast('Voice recognition unavailable');
      recognition.onend = () => {
        isRecording = false;
        btn.classList.remove('recording');
      };
      recognition.start();
    } catch (e) {
      showToast('Could not start voice input');
    }
  }

  function forwardFilesToNativeInput(fileList) {
    const files = Array.from(fileList || []).filter(Boolean);
    if (!files.length) return;
    const hiddenFileInput = document.getElementById('cogniHiddenFileInput');
    if (!hiddenFileInput) {
      showToast('Attachment input not ready yet');
      return;
    }
    try {
      const dt = new DataTransfer();
      files.forEach((f) => dt.items.add(f));
      hiddenFileInput.files = dt.files;
      hiddenFileInput.dispatchEvent(new Event('change', { bubbles: true }));
    } catch (e) {
      trackUploadedFiles(files);
      showToast('Added to Library (use + button to attach)');
    }
  }

  function handleClipboardPaste(e) {
    const items = e.clipboardData && e.clipboardData.files;
    if (items && items.length > 0) {
      e.preventDefault();
      forwardFilesToNativeInput(items);
    }
  }

  function initDragAndDrop() {
    const overlay = document.getElementById('csDropOverlay');
    if (!overlay) return;
    window.addEventListener('dragenter', (e) => {
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
      e.preventDefault();
      dragDepth++;
      overlay.classList.add('active');
    });
    window.addEventListener('dragover', (e) => {
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
      e.preventDefault();
    });
    window.addEventListener('dragleave', () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) overlay.classList.remove('active');
    });
    window.addEventListener('drop', (e) => {
      if (!e.dataTransfer || !e.dataTransfer.files || !e.dataTransfer.files.length) return;
      e.preventDefault();
      dragDepth = 0;
      overlay.classList.remove('active');
      forwardFilesToNativeInput(e.dataTransfer.files);
    });
  }

  function trackUploadedFiles(fileList) {
    const files = Array.from(fileList || []).filter(Boolean);
    if (!files.length) return;
    const meta = loadMeta();
    files.forEach((f) => {
      const id = `file_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const ext = (f.name.split('.').pop() || '').toLowerCase();
      const canText = /^(?:txt|md|csv|json|js|ts|py|java|c|cpp|h|html|css|sql|xml|yml|yaml|log)$/i.test(ext);
      const isImg = /^image\//i.test(f.type || '') || /^(?:png|jpe?g|webp|gif|svg)$/i.test(ext);
      const isPdf = f.type === 'application/pdf' || ext === 'pdf';
      const entry = {
        id,
        name: f.name,
        ext: ext || 'file',
        type: f.type || 'application/octet-stream',
        size: f.size,
        addedAt: Date.now(),
        previewable: canText || isImg || isPdf,
        projectId: activeProjectFilter || '',
      };
      meta.library.unshift(entry);
      if (isImg || isPdf) {
        try {
          sessionFileBlobs.set(id, { kind: isImg ? 'image' : 'pdf', url: URL.createObjectURL(f), text: '' });
        } catch (e) { }
      } else if (canText && f.size <= 512 * 1024) {
        f.text().then((txt) => {
          sessionFileBlobs.set(id, { kind: 'text', url: '', text: txt });
        }).catch(() => { });
      }
      // Persist uploaded file durably via /api/storage (Phase 3 workspace ready)
      if (window.CogniStore && typeof window.CogniStore.uploadFile === 'function') {
        window.CogniStore.uploadFile(f, (typeof activeSessionId === 'string' ? activeSessionId : '') || '')
          .then((saved) => {
            if (!saved || !saved.id) return;
            const curMeta = loadMeta();
            const item = curMeta.library.find((x) => x.id === id);
            if (item) {
              item.durableFileId = saved.id;
              item.currentVersion = saved.currentVersion || 1;
              saveMeta(curMeta);
            }
            if (window.CogniChatFiles && typeof window.CogniChatFiles.addConversationFile === 'function') {
              window.CogniChatFiles.addConversationFile(window.__cogniActiveChatId || 'global', saved);
            }
          })
          .catch(() => { });
      }
    });
    meta.library = meta.library.slice(0, 60);
    saveMeta(meta);
    updateSidebarBadges();
  }

  /* ========================================================================
     4. CODE BLOCK "OPEN IN WORKSPACE" ENHANCEMENT
     ======================================================================== */
  function enhanceCodeCards() {
    const chatBody = document.getElementById('cogniAiChatBody');
    if (!chatBody) return;
    chatBody.querySelectorAll('.cogni-copy-card, pre').forEach((node) => {
      if (node.dataset.csWsBound) return;
      node.dataset.csWsBound = '1';
      if (node.classList.contains('cogni-copy-card')) {
        const badgeText = (node.querySelector('.cogni-copy-badge, .cogni-copy-type, .cogni-copy-label')?.textContent || 'text').trim().toLowerCase();
        const headRight = node.querySelector('.cogni-copy-actions, .cogni-copy-header');
        const codeEl = node.querySelector('pre code, pre, .cogni-copy-content');
        if (!headRight || !codeEl) return;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'cs-code-ws-btn';
        btn.textContent = 'Workspace';
        btn.title = 'Open snippet in split workspace editor';
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const lang = Object.keys(LANG_EXT).find((k) => badgeText.includes(k)) || 'text';
          const ext = LANG_EXT[lang] || 'txt';
          openEditorArtifact(`snippet.${ext}`, lang, codeEl.textContent || '');
        });
        headRight.appendChild(btn);
      }
    });
  }

  /* ========================================================================
     5. TIME-GROUPED CONVERSATION SIDEBAR (Search, Pin, Rename, Project, Delete)
     ======================================================================== */
  function getTimeGroup(ts, isPinned) {
    if (isPinned) return 'Pinned';
    const d = new Date(ts || 0);
    const now = new Date();
    const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startYest = startToday - 86400000;
    const start7 = startToday - 6 * 86400000;
    const start30 = startToday - 29 * 86400000;
    const t = d.getTime();
    if (t >= startToday) return 'Today';
    if (t >= startYest) return 'Yesterday';
    if (t >= start7) return 'Previous 7 Days';
    if (t >= start30) return 'Previous 30 Days';
    return 'Older';
  }

  function updateSidebarBadges() {
    const meta = loadMeta();
    const pCount = document.getElementById('csProjectsCount');
    const lCount = document.getElementById('csLibraryCount');
    if (pCount) pCount.textContent = String(meta.projects.length);
    if (lCount) lCount.textContent = String(meta.library.length);

    const filterBar = document.getElementById('csProjectFilterBar');
    const filterName = document.getElementById('csProjectFilterName');
    const headerPill = document.getElementById('csHeaderProjectPill');
    const activeProj = meta.projects.find((p) => p.id === activeProjectFilter);
    if (filterBar && filterName) {
      filterBar.classList.toggle('show', Boolean(activeProj));
      if (activeProj) filterName.textContent = `Project: ${activeProj.name}`;
    }
    if (headerPill) {
      headerPill.classList.toggle('show', Boolean(activeProj));
      if (activeProj) headerPill.textContent = activeProj.name;
    }
  }

  function renderSidebarHistory(force = false) {
    const container = document.getElementById('csHistoryScroll');
    if (!container) return;
    const sessions = loadSessions();
    const meta = loadMeta();
    const activeTitle = (document.getElementById('cogniHeaderChatName')?.textContent || '').trim();
    const q = searchQuery.trim().toLowerCase();

    const sig = JSON.stringify({
      q, activeProjectFilter, activeTitle,
      pins: meta.pinnedIds,
      pm: meta.projectMap,
      list: sessions.map((s) => [s.id, s.title, s.updatedAt]),
    });
    if (!force && sig === lastHistorySig) return;
    lastHistorySig = sig;
    updateSidebarBadges();

    const filtered = sessions.filter((s) => {
      if (activeProjectFilter && meta.projectMap[s.id] !== activeProjectFilter) return false;
      if (!q) return true;
      const inTitle = String(s.title || '').toLowerCase().includes(q);
      const inTurns = Array.isArray(s.turns) && s.turns.some((t) => String(t.user || '').toLowerCase().includes(q));
      return inTitle || inTurns;
    });

    if (!filtered.length) {
      container.innerHTML = `<div class="cs-recent-empty">${q ? 'No matching conversations.' : (activeProjectFilter ? 'No chats assigned to this project yet.' : 'No saved chats yet.<br>Ask anything to begin.')}</div>`;
      return;
    }

    const order = ['Pinned', 'Today', 'Yesterday', 'Previous 7 Days', 'Previous 30 Days', 'Older'];
    const groups = {};
    filtered.forEach((s) => {
      const pinned = meta.pinnedIds.includes(s.id);
      const g = getTimeGroup(s.updatedAt, pinned);
      if (!groups[g]) groups[g] = [];
      groups[g].push({ ...s, pinned });
    });

    let html = '';
    order.forEach((label) => {
      const items = groups[label];
      if (!items || !items.length) return;
      html += `<div class="cs-group-label">${label}</div>`;
      html += items.map((s) => {
        const title = s.title || (s.turns && s.turns[0] && s.turns[0].user) || 'New chat';
        const isCurrent = Boolean(activeTitle && title === activeTitle);
        return `
          <div class="cs-recent-item ${isCurrent ? 'active' : ''}" data-chat-id="${escapeHtml(s.id)}" title="${escapeHtml(title)}">
            <span class="cs-recent-title-wrap">
              ${s.pinned ? '<span class="cs-pin-dot" title="Pinned">★</span>' : ''}
              ${s.branchedFrom ? '<span class="cs-branch-dot" title="Branched chat" style="opacity:0.75;margin-right:3px;font-size:11px;">⎇</span>' : ''}
              <span class="cs-recent-title">${escapeHtml(title)}</span>
            </span>
            <span class="cs-recent-actions">
              <button type="button" class="cs-recent-act ${s.pinned ? 'pinned' : ''}" data-op="pin" title="${s.pinned ? 'Unpin' : 'Pin'}">★</button>
              <button type="button" class="cs-recent-act" data-op="rename" title="Rename">✎</button>
              <button type="button" class="cs-recent-act" data-op="project" title="Assign to Project">📁</button>
              <button type="button" class="cs-recent-act danger" data-op="delete" title="Delete">×</button>
            </span>
          </div>
        `;
      }).join('');
    });
    container.innerHTML = html;
  }

  function openSessionViaNativeHistory(chatId, op, silent = false) {
    const histDrawer = document.getElementById('cogniHistoryDrawer');
    const menuPopover = document.getElementById('cogniAiMenuPopover');
    const wasOpen = Boolean(histDrawer && histDrawer.classList.contains('active'));
    const prevVisibility = histDrawer ? histDrawer.style.visibility : '';
    const prevPointer = histDrawer ? histDrawer.style.pointerEvents : '';
    if (silent && histDrawer) {
      histDrawer.style.visibility = 'hidden';
      histDrawer.style.pointerEvents = 'none';
    }
    if (!wasOpen) {
      document.querySelector('.cogni-menu-item[data-chat-action="history"]')?.click();
    }
    setTimeout(() => {
      const card = document.querySelector(`#cogniHistoryList .cogni-history-card[data-chat-id="${CSS.escape(chatId)}"]`);
      if (card) {
        if (op === 'delete') {
          card.querySelector('.cogni-history-icon-btn[data-hist-op="delete"]')?.click();
          const meta = loadMeta();
          meta.pinnedIds = meta.pinnedIds.filter((id) => id !== chatId);
          delete meta.projectMap[chatId];
          saveMeta(meta);
          if (currentActiveChatId === chatId) {
            currentActiveChatId = '';
            writeLastViewState({ mode: 'welcome', chatId: '', firstUserText: '', scrollTop: 0, savedAt: Date.now() });
          }
        } else {
          currentActiveChatId = chatId;
          if (!silent) {
            writeLastViewState({ mode: 'chat', chatId, firstUserText: '', scrollTop: 0, savedAt: Date.now() });
          }
          card.click();
        }
      }
      if (!wasOpen && histDrawer) histDrawer.classList.remove('active');
      if (silent && histDrawer) {
        histDrawer.style.visibility = prevVisibility;
        histDrawer.style.pointerEvents = prevPointer;
      }
      if (menuPopover) menuPopover.classList.remove('active');
      if (op !== 'delete' && !silent && window.innerWidth <= 860) {
        closeArtifactPanel();
      }
      setTimeout(() => renderSidebarHistory(true), 80);
      closeMobileSidebar();
    }, 45);
  }

  function readLastViewState() {
    try {
      const raw = localStorage.getItem(LAST_VIEW_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (e) {
      return null;
    }
  }

  function writeLastViewState(state) {
    try {
      localStorage.setItem(LAST_VIEW_KEY, JSON.stringify(state));
    } catch (e) { /* ignore quota errors */ }
  }

  function resolveActiveChatId(chatBody) {
    const sessions = loadSessions();
    if (!sessions.length) return '';
    if (currentActiveChatId && sessions.some((s) => s.id === currentActiveChatId)) {
      return currentActiveChatId;
    }
    const firstUserEl = chatBody && chatBody.querySelector('.cogni-msg.user .cogni-msg-bubble');
    const firstUserText = (firstUserEl && (firstUserEl.innerText || firstUserEl.textContent) || '').replace(/\s+/g, ' ').trim();
    if (firstUserText) {
      const match = sessions.find((s) => {
        const u0 = s.turns && s.turns[0] && String(s.turns[0].user || '').replace(/\s+/g, ' ').trim();
        return u0 && u0 === firstUserText;
      });
      if (match) {
        currentActiveChatId = match.id;
        return match.id;
      }
    }
    const nativeTitle = (document.getElementById('cogniHeaderChatName')?.textContent || '').trim();
    if (nativeTitle && !/^cognisphere/i.test(nativeTitle)) {
      const byTitle = sessions.find((s) => String(s.title || '').trim() === nativeTitle);
      if (byTitle) {
        currentActiveChatId = byTitle.id;
        return byTitle.id;
      }
    }
    return '';
  }

  function saveCurrentViewState() {
    if (isRestoringView) return;
    const chatBody = document.getElementById('cogniAiChatBody');
    const welcomeHero = document.getElementById('cogniWelcomeHero');
    if (!chatBody) return;
    const hasMsgs = Boolean(chatBody.querySelector('.cogni-msg'));
    const isWelcome = !hasMsgs || (welcomeHero && !welcomeHero.classList.contains('hidden'));
    if (isWelcome) return;
    const firstUserEl = chatBody.querySelector('.cogni-msg.user .cogni-msg-bubble');
    const firstUserText = (firstUserEl && (firstUserEl.innerText || firstUserEl.textContent) || '').replace(/\s+/g, ' ').trim().slice(0, 160);
    const chatId = resolveActiveChatId(chatBody);
    if (!chatId && !firstUserText) return;
    writeLastViewState({
      mode: 'chat',
      chatId,
      firstUserText,
      scrollTop: Math.max(0, Math.round(chatBody.scrollTop || 0)),
      savedAt: Date.now()
    });
  }

  function bindScrollPersistence() {
    const chatBody = document.getElementById('cogniAiChatBody');
    if (!chatBody || chatBody.dataset.csScrollPersistBound) return;
    chatBody.dataset.csScrollPersistBound = '1';
    let scrollTimer = null;
    chatBody.addEventListener('scroll', () => {
      if (isRestoringView) return;
      clearTimeout(scrollTimer);
      scrollTimer = setTimeout(saveCurrentViewState, 160);
    }, { passive: true });
  }

  function restoreLastViewState() {
    if (didAttemptViewRestore) return;
    const chatBody = document.getElementById('cogniAiChatBody');
    const histMenuBtn = document.querySelector('.cogni-menu-item[data-chat-action="history"]');
    if (!chatBody || !histMenuBtn) return;
    didAttemptViewRestore = true;

    const saved = readLastViewState();
    if (!saved || saved.mode !== 'chat') return;
    if (chatBody.querySelector('.cogni-msg')) return;

    const sessions = loadSessions();
    if (!sessions.length) return;

    let target = saved.chatId ? sessions.find((s) => s.id === saved.chatId) : null;
    if (!target && saved.firstUserText) {
      target = sessions.find((s) => {
        const u0 = s.turns && s.turns[0] && String(s.turns[0].user || '').replace(/\s+/g, ' ').trim().slice(0, 160);
        return u0 && u0 === saved.firstUserText;
      });
    }
    if (!target) return;

    isRestoringView = true;
    currentActiveChatId = target.id;
    const targetScroll = Number(saved.scrollTop) || 0;
    openSessionViaNativeHistory(target.id, 'open', true);

    const applyRestoredUi = () => {
      enhanceCodeCards();
      enhanceDocumentCards();
      renderActivityBars();
      ensureLightboxFullPage();
      ensureExternalLinksOpenInNewTab();
      syncHeaderChatTitle();
      renderSidebarHistory(true);
      const cb = document.getElementById('cogniAiChatBody');
      if (cb && targetScroll > 0) cb.scrollTop = targetScroll;
    };

    const finishChatReveal = () => {
      const cb = document.getElementById('cogniAiChatBody');
      if (cb && cb.querySelector('.cogni-msg')) {
        applyRestoredUi();
        document.documentElement.classList.remove('cs-restoring-chat');
        return true;
      }
      return false;
    };

    // Reveal the restored chat on the VERY frame messages appear (zero Welcome flash!)
    let rafTries = 0;
    const pollReveal = () => {
      if (finishChatReveal() || ++rafTries > 40) {
        document.documentElement.classList.remove('cs-restoring-chat');
        return;
      }
      requestAnimationFrame(pollReveal);
    };
    requestAnimationFrame(pollReveal);

    setTimeout(() => {
      applyRestoredUi();
      document.documentElement.classList.remove('cs-restoring-chat');
    }, 120);
    setTimeout(() => {
      applyRestoredUi();
      document.documentElement.classList.remove('cs-restoring-chat');
      isRestoringView = false;
    }, 320);
  }

  function renameSavedChat(chatId) {
    const sessions = loadSessions();
    const target = sessions.find((s) => s.id === chatId);
    if (!target) return;
    openModal('Rename Conversation', `
      <div class="cs-field">
        <label for="csRenameInput">Conversation title</label>
        <input id="csRenameInput" class="cs-input" type="text" maxlength="80" value="${escapeHtml(target.title || '')}" />
      </div>
      <div class="cs-row" style="justify-content:flex-end;">
        <button type="button" class="cs-sm-btn" id="csRenameCancel">Cancel</button>
        <button type="button" class="cs-sm-btn primary" id="csRenameSave">Save title</button>
      </div>
    `);
    const inp = document.getElementById('csRenameInput');
    inp?.focus();
    inp?.select();
    document.getElementById('csRenameCancel')?.addEventListener('click', closeModal);
    document.getElementById('csRenameSave')?.addEventListener('click', () => {
      const nextTitle = (inp?.value || '').trim().slice(0, 80);
      if (!nextTitle) return;
      target.title = nextTitle;
      target.isCustomTitle = true;
      saveSessions(sessions);
      const headerName = document.getElementById('cogniHeaderChatName');
      if (headerName && headerName.textContent.trim() !== nextTitle) {
        // Keep active header synchronized if same chat is currently loaded
        if (headerName.style.display !== 'none') headerName.textContent = nextTitle;
      }
      closeModal();
      renderSidebarHistory(true);
      showToast('Conversation renamed');
    });
  }

  /* ========================================================================
     6. SPLIT ARTIFACT & FILE PREVIEW WORKSPACE (with Chrome-style Back/Forward)
     ======================================================================== */
  const wsNav = { stack: [], index: -1, restoring: false };

  function syncWsNavButtons(label) {
    const backBtn = document.getElementById('csWsBackBtn');
    const fwdBtn = document.getElementById('csWsForwardBtn');
    const pathEl = document.getElementById('csWsNavPath');
    if (backBtn) backBtn.disabled = wsNav.index <= 0;
    if (fwdBtn) fwdBtn.disabled = wsNav.index < 0 || wsNav.index >= wsNav.stack.length - 1;
    if (pathEl && label) {
      pathEl.textContent = label;
      pathEl.title = label;
    }
  }

  function pushWsHistory(entry) {
    if (wsNav.restoring || !entry) {
      syncWsNavButtons(entry && entry.label ? entry.label : undefined);
      return;
    }
    const cur = wsNav.stack[wsNav.index];
    if (cur && cur.key === entry.key) {
      syncWsNavButtons(entry.label);
      return;
    }
    wsNav.stack = wsNav.stack.slice(0, wsNav.index + 1);
    wsNav.stack.push(entry);
    if (wsNav.stack.length > 30) wsNav.stack.shift();
    wsNav.index = wsNav.stack.length - 1;
    syncWsNavButtons(entry.label);
  }

  function replayWsEntry(entry) {
    if (!entry) return;
    wsNav.restoring = true;
    try {
      if (entry.kind === 'editor') openEditorArtifact(entry.title, entry.lang, entry.content);
      else if (entry.kind === 'external') openExternalInWorkspace(entry.url, entry.title, entry.hintKind);
      else if (entry.kind === 'file' && entry.fileEntry) openFileArtifact(entry.fileEntry);
      else if (entry.kind === 'view') {
        if (entry.view === 'history') openHistoryModal();
        else if (entry.view === 'projects') openProjectsModal();
        else if (entry.view === 'library') openLibraryModal();
        else if (entry.view === 'tools') openToolsModal();
        else if (entry.view === 'settings') openSettingsModal();
        else if (entry.view === 'help') openHelpModal();
        else if (entry.view === 'providers') openProvidersModal();
        else if (entry.view === 'catalog') openProviderCatalogView(entry.cat || 'ALL');
      } else if (entry.kind === 'modal' && entry.title && entry.html) {
        openModal(entry.title, entry.html);
      }
      syncWsNavButtons(entry.label || entry.title || 'Workspace');
    } finally {
      wsNav.restoring = false;
    }
  }

  function navigateWsHistory(delta) {
    const nextIdx = wsNav.index + delta;
    if (nextIdx < 0 || nextIdx >= wsNav.stack.length) return;
    wsNav.index = nextIdx;
    replayWsEntry(wsNav.stack[nextIdx]);
  }

  function openEditorArtifact(title, lang, content) {
    stopProviderAutoRefresh();
    providerModalGeneration++;
    const lb = document.getElementById('cogniVisualLightbox');
    if (lb) lb.classList.remove('open');
    const modal = document.getElementById('csModalBackdrop');
    if (modal) modal.classList.remove('open');
    document.body.classList.remove('cs-lightbox-docked', 'cs-panel-docked');
    artifactState = { title: title || 'Scratchpad.md', lang: lang || 'text', content: String(content || ''), kind: 'editor', blobUrl: '' };
    pushWsHistory({ kind: 'editor', key: `editor:${artifactState.title}`, label: artifactState.title, title: artifactState.title, lang: artifactState.lang, content: artifactState.content });
    const titleEl = document.getElementById('csArtifactTitle');
    if (titleEl) titleEl.textContent = artifactState.title;
    const langEl = document.getElementById('csArtifactLang');
    if (langEl) langEl.textContent = artifactState.lang.toUpperCase();
    const body = document.getElementById('csArtifactBody');
    body.innerHTML = `<textarea id="csArtifactEditor" class="cs-artifact-editor" spellcheck="false" aria-label="Workspace editor"></textarea>`;
    const ed = document.getElementById('csArtifactEditor');
    ed.value = artifactState.content;
    ed.addEventListener('input', () => { artifactState.content = ed.value; });
    document.getElementById('csArtifactCopyBtn').style.display = '';
    document.getElementById('csArtifactCopyBtn').textContent = 'Copy';
    document.getElementById('csArtifactDownloadBtn').style.display = '';
    const extBtn = document.getElementById('csArtifactOpenExtBtn');
    if (extBtn) extBtn.style.display = 'none';
    document.body.classList.add('cs-artifact-open');
  }

  function slugifyDownloadName(title, fallback = 'cognisphere-diagram') {
    const clean = String(title || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
    return clean || fallback;
  }

  function downloadSvgClean(svgEl, title = 'diagram') {
    try {
      const clone = svgEl.cloneNode(true);
      clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      clone.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink');

      const vbAttr = (clone.getAttribute('viewBox') || '').trim();
      let vbX = 0, vbY = 0, vbW = 0, vbH = 0;
      if (vbAttr) {
        const parts = vbAttr.split(/[\s,]+/).map(Number);
        if (parts.length === 4 && parts.every(Number.isFinite) && parts[2] > 0 && parts[3] > 0) {
          [vbX, vbY, vbW, vbH] = parts;
        }
      }
      if (!vbW || !vbH) {
        const rect = svgEl.getBoundingClientRect();
        vbW = Math.max(Math.round(rect.width) || 800, 320);
        vbH = Math.max(Math.round(rect.height) || 500, 240);
        clone.setAttribute('viewBox', `0 0 ${vbW} ${vbH}`);
      }
      clone.setAttribute('width', String(Math.round(vbW)));
      clone.setAttribute('height', String(Math.round(vbH)));

      // Add a solid dark background rect if none exists so white labels render clearly in viewers/slides
      const firstChild = clone.firstElementChild;
      const hasBgRect = firstChild && firstChild.tagName && firstChild.tagName.toLowerCase() === 'rect'
        && (firstChild.getAttribute('width') === '100%' || Number(firstChild.getAttribute('width')) >= vbW * 0.9);
      if (!hasBgRect) {
        const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        bg.setAttribute('x', String(vbX));
        bg.setAttribute('y', String(vbY));
        bg.setAttribute('width', String(vbW));
        bg.setAttribute('height', String(vbH));
        bg.setAttribute('fill', '#0d0d0d');
        clone.insertBefore(bg, clone.firstChild);
      }

      const xml = '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(clone);
      const blob = new Blob([xml], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const filename = `${slugifyDownloadName(title, 'diagram')}.svg`;
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        a.remove();
        URL.revokeObjectURL(url);
      }, 2000);
      showToast(`Downloaded ${filename}`);
    } catch (err) {
      showToast('Download failed');
    }
  }

  async function downloadImageClean(srcUrl, title = 'image') {
    const safeUrl = String(srcUrl || '').trim();
    if (!safeUrl) return;
    const extMatch = safeUrl.split(/[?#]/)[0].match(/\.(png|jpe?g|webp|gif|svg)$/i);
    const ext = extMatch ? extMatch[1].toLowerCase().replace('jpeg', 'jpg') : 'png';
    const filename = `${slugifyDownloadName(title, 'image')}.${ext}`;
    try {
      const res = await fetch(safeUrl);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        a.remove();
        URL.revokeObjectURL(url);
      }, 2000);
      showToast(`Downloaded ${filename}`);
    } catch (err) {
      if (/^https?:\/\//i.test(safeUrl)) {
        window.open(safeUrl, '_blank', 'noopener,noreferrer');
        showToast('Opened image — right-click to save');
      } else {
        showToast('Download failed');
      }
    }
  }

  function ensureLightboxFullPage() {
    const lb = document.getElementById('cogniVisualLightbox');
    if (!lb) return;
    if (lb.parentElement !== document.body) {
      document.body.appendChild(lb);
    }
    document.body.classList.remove('cs-lightbox-docked');
    if (lb.classList.contains('open')) {
      document.body.classList.remove('cs-artifact-open');
      const dlBtn = lb.querySelector('[data-lb-act="dlsvg"]');
      if (dlBtn) {
        const hasDownloadable = Boolean(lb.querySelector('.cogni-lightbox-stage svg, .cogni-lightbox-stage img'));
        dlBtn.style.display = hasDownloadable ? 'inline-flex' : 'none';
        dlBtn.setAttribute('title', 'Download');
        dlBtn.setAttribute('aria-label', 'Download');
      }
    }
  }

  function openExternalInWorkspace(rawUrl, title = '', hintKind = '') {
    let safeUrl = String(rawUrl || '').trim();
    if (/^\/\//.test(safeUrl)) safeUrl = 'https:' + safeUrl;
    if (!/^(https?:\/\/|data:image\/|blob:)/i.test(safeUrl)) return;
    // Website links open in a new browser tab; never force-open inside Split Workspace
    window.open(safeUrl, '_blank', 'noopener,noreferrer');
    return;

    // Close any open modal (e.g. Global Provider Catalog) or docked lightbox so the preview is clearly visible
    const modal = document.getElementById('csModalBackdrop');
    if (modal && modal.classList.contains('open')) closeModal();
    const lb = document.getElementById('cogniVisualLightbox');
    if (lb && lb.classList.contains('open')) lb.classList.remove('open');
    document.body.classList.remove('cs-lightbox-docked');
    closeMobileSidebar();

    // Auto-convert YouTube & Vimeo URLs to official embed URLs so videos play inside the workspace
    let embedUrl = '';
    const ytMatch = safeUrl.match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/i);
    const vimeoMatch = safeUrl.match(/vimeo\.com\/(?:video\/)?(\d{6,12})/i);
    if (ytMatch) embedUrl = `https://www.youtube-nocookie.com/embed/${ytMatch[1]}`;
    else if (vimeoMatch) embedUrl = `https://player.vimeo.com/video/${vimeoMatch[1]}`;

    const lower = safeUrl.split(/[?#]/)[0].toLowerCase();
    const isImage = hintKind === 'image' || /^data:image\//i.test(safeUrl) || /\.(png|jpe?g|webp|gif|svg|avif|bmp|ico)$/i.test(lower);
    const isVideo = Boolean(embedUrl) || hintKind === 'video' || /\.(mp4|webm|mov|m4v|ogv)$/i.test(lower);
    const isAudio = hintKind === 'audio' || /\.(mp3|wav|ogg|m4a|aac|flac)$/i.test(lower);
    const isPdf = hintKind === 'pdf' || /\.pdf$/i.test(lower);

    let displayTitle = String(title || '').trim();
    if (!displayTitle) {
      try { displayTitle = new URL(safeUrl).hostname.replace(/^www\./, ''); } catch (e) { displayTitle = 'External Preview'; }
    }

    const kindLabel = isImage ? 'IMAGE' : (isVideo ? 'VIDEO' : (isAudio ? 'AUDIO' : (isPdf ? 'PDF' : 'WEB')));
    artifactState = {
      title: displayTitle,
      lang: kindLabel.toLowerCase(),
      content: /^https?:\/\//i.test(safeUrl) ? safeUrl : '',
      kind: 'external',
      blobUrl: /^https?:\/\//i.test(safeUrl) ? '' : safeUrl,
      externalUrl: /^https?:\/\//i.test(safeUrl) ? safeUrl : '',
    };

    const titleEl = document.getElementById('csArtifactTitle');
    if (titleEl) titleEl.textContent = displayTitle;
    const langEl = document.getElementById('csArtifactLang');
    if (langEl) langEl.textContent = kindLabel;

    const copyBtn = document.getElementById('csArtifactCopyBtn');
    const dlBtn = document.getElementById('csArtifactDownloadBtn');
    const extBtn = document.getElementById('csArtifactOpenExtBtn');
    if (copyBtn) {
      copyBtn.style.display = /^https?:\/\//i.test(safeUrl) ? '' : 'none';
      copyBtn.textContent = /^https?:\/\//i.test(safeUrl) ? 'Copy URL' : 'Copy';
    }
    if (dlBtn) dlBtn.style.display = isImage ? '' : 'none';
    if (extBtn) {
      if (/^https?:\/\//i.test(safeUrl)) {
        extBtn.href = safeUrl;
        extBtn.style.display = '';
      } else {
        extBtn.style.display = 'none';
      }
    }

    const body = document.getElementById('csArtifactBody');

    if (isImage) {
      body.innerHTML = `<div class="cs-ext-media-wrap"><img src="${escapeHtml(safeUrl)}" alt="${escapeHtml(displayTitle)}" class="cs-artifact-preview-img" /></div>`;
    } else if (embedUrl) {
      body.innerHTML = `<iframe src="${escapeHtml(embedUrl)}" title="${escapeHtml(displayTitle)}" class="cs-ext-frame" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>`;
    } else if (isVideo) {
      body.innerHTML = `<div class="cs-ext-media-wrap"><video src="${escapeHtml(safeUrl)}" controls playsinline></video></div>`;
    } else if (isAudio) {
      body.innerHTML = `<div class="cs-ext-media-wrap"><audio src="${escapeHtml(safeUrl)}" controls></audio></div>`;
    } else {
      body.innerHTML = `<iframe src="${escapeHtml(safeUrl)}" title="${escapeHtml(displayTitle)}" class="cs-ext-frame" sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox" referrerpolicy="no-referrer"></iframe>`;
    }
    document.body.classList.add('cs-artifact-open');
    const navLabel = /^https?:\/\//i.test(safeUrl) ? safeUrl : displayTitle;
    pushWsHistory({ kind: 'external', key: `ext:${safeUrl}`, label: navLabel, url: safeUrl, title: displayTitle, hintKind });
  }

  window.openExternalInWorkspace = openExternalInWorkspace;

  function openFileArtifact(fileEntry) {
    stopProviderAutoRefresh();
    providerModalGeneration++;
    const lb = document.getElementById('cogniVisualLightbox');
    if (lb) lb.classList.remove('open');
    const modal = document.getElementById('csModalBackdrop');
    if (modal) modal.classList.remove('open');
    document.body.classList.remove('cs-lightbox-docked', 'cs-panel-docked');
    const blob = sessionFileBlobs.get(fileEntry.id);
    const titleEl = document.getElementById('csArtifactTitle');
    if (titleEl) titleEl.textContent = fileEntry.name;
    const langEl = document.getElementById('csArtifactLang');
    if (langEl) langEl.textContent = (fileEntry.ext || 'FILE').toUpperCase();
    const body = document.getElementById('csArtifactBody');
    const extBtn = document.getElementById('csArtifactOpenExtBtn');
    if (extBtn) extBtn.style.display = 'none';
    const copyBtn = document.getElementById('csArtifactCopyBtn');
    if (copyBtn) copyBtn.textContent = 'Copy';
    artifactState = { title: fileEntry.name, lang: fileEntry.ext, content: '', kind: 'file', blobUrl: blob?.url || '' };

    if (!blob) {
      body.innerHTML = `<div class="cs-artifact-note">Binary preview is available during the current browser session only. Re-upload <strong>${escapeHtml(fileEntry.name)}</strong> to preview or analyze it again.</div>`;
      document.getElementById('csArtifactCopyBtn').style.display = 'none';
      document.getElementById('csArtifactDownloadBtn').style.display = 'none';
    } else if (blob.kind === 'image') {
      body.innerHTML = `<img src="${blob.url}" alt="${escapeHtml(fileEntry.name)}" class="cs-artifact-preview-img" />`;
      document.getElementById('csArtifactCopyBtn').style.display = 'none';
      document.getElementById('csArtifactDownloadBtn').style.display = '';
    } else if (blob.kind === 'pdf') {
      body.innerHTML = `<iframe src="${blob.url}" title="${escapeHtml(fileEntry.name)}" class="cs-artifact-preview-pdf"></iframe>`;
      document.getElementById('csArtifactCopyBtn').style.display = 'none';
      document.getElementById('csArtifactDownloadBtn').style.display = '';
    } else if (blob.kind === 'text') {
      openEditorArtifact(fileEntry.name, fileEntry.ext || 'text', blob.text || '');
      return;
    } else {
      body.innerHTML = `<div class="cs-artifact-note"><strong>${escapeHtml(fileEntry.name)}</strong> is analyzed by the CogniSphere backend parser. Inline editing in the browser is not supported for <code>.${escapeHtml(fileEntry.ext)}</code> files.</div>`;
      document.getElementById('csArtifactCopyBtn').style.display = 'none';
      document.getElementById('csArtifactDownloadBtn').style.display = 'none';
    }
    document.body.classList.add('cs-artifact-open');
    pushWsHistory({ kind: 'file', key: `file:${fileEntry.id || fileEntry.name}`, label: fileEntry.name, fileEntry });
  }

  function closeArtifactPanel() {
    stopProviderAutoRefresh();
    providerModalGeneration++;
    const lb = document.getElementById('cogniVisualLightbox');
    if (lb) lb.classList.remove('open');
    const modal = document.getElementById('csModalBackdrop');
    if (modal) modal.classList.remove('open');
    document.body.classList.remove('cs-artifact-open', 'cs-lightbox-docked', 'cs-panel-docked');
  }

  function initArtifactResizer() {
    const resizer = document.getElementById('csArtifactResizer');
    if (!resizer) return;
    resizer.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const onMove = (ev) => {
        const w = Math.min(760, Math.max(320, window.innerWidth - ev.clientX));
        document.documentElement.style.setProperty('--cs-artifact-w', `${w}px`);
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        const cur = parseInt(getComputedStyle(document.documentElement).getPropertyValue('--cs-artifact-w'), 10);
        if (cur) saveSettings({ ...loadSettings(), artifactWidth: cur });
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });
  }

  /* ========================================================================
     7. MODALS (Projects, Library, Explore Tools, Settings, Help & Diagnostics)
     ======================================================================== */
  function openModal(title, html) {
    const panel = document.getElementById('csArtifactPanel');
    const backdrop = document.getElementById('csModalBackdrop');
    if (panel && backdrop && backdrop.parentElement !== panel) {
      panel.appendChild(backdrop);
    }
    const lb = document.getElementById('cogniVisualLightbox');
    if (lb) lb.classList.remove('open');
    document.body.classList.remove('cs-lightbox-docked');
    document.getElementById('csModalTitle').textContent = title;
    document.getElementById('csModalBody').innerHTML = html;
    if (backdrop) backdrop.classList.add('open');
    document.body.classList.add('cs-artifact-open', 'cs-panel-docked');
    const viewMap = {
      'Chat History': 'history',
      'Projects': 'projects',
      'Library & Saved Files': 'library',
      'Explore Tools': 'tools',
      'Settings': 'settings',
      'Help & Diagnostics': 'help',
      'AI Provider Quota & Recovery Manager': 'providers',
      'Global AI Provider Catalog': 'catalog',
    };
    const mappedView = viewMap[title];
    if (mappedView) {
      pushWsHistory({ kind: 'view', key: `view:${mappedView}`, label: title, view: mappedView });
    } else {
      pushWsHistory({ kind: 'modal', key: `modal:${title}`, label: title, title, html });
    }
    closeMobileSidebar();
  }

  function openHistoryModal(filterText = '') {
    const sessions = loadSessions().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    const meta = loadMeta();
    const q = String(filterText || '').trim().toLowerCase();
    const filtered = sessions.filter((s) => {
      if (!q) return true;
      const t = String(s.title || '').toLowerCase();
      const turnsTxt = (s.turns || []).map((x) => `${x.user || ''} ${x.bot || ''}`).join(' ').toLowerCase();
      return t.includes(q) || turnsTxt.includes(q);
    });

    const groups = {};
    const order = ['Pinned', 'Today', 'Yesterday', 'Previous 7 Days', 'Previous 30 Days', 'Older'];
    filtered.forEach((s) => {
      const pinned = meta.pinnedIds.includes(s.id);
      const g = getTimeGroup(s.updatedAt, pinned);
      if (!groups[g]) groups[g] = [];
      groups[g].push({ ...s, pinned });
    });

    let listHtml = '';
    if (!filtered.length) {
      listHtml = `<div class="cs-recent-empty">${q ? 'No matching conversations.' : 'No saved conversations yet.'}</div>`;
    } else {
      order.forEach((lbl) => {
        const items = groups[lbl];
        if (!items || !items.length) return;
        listHtml += `<div class="cs-group-label" style="margin-top:8px;">${lbl}</div>`;
        listHtml += items.map((s) => {
          const title = s.title || (s.turns && s.turns[0] && s.turns[0].user) || 'New chat';
          const turnsCount = Array.isArray(s.turns) ? s.turns.length : 0;
          const projName = meta.projectMap[s.id] ? ((meta.projects.find((p) => p.id === meta.projectMap[s.id]) || {}).name || '') : '';
          return `
            <div class="cs-item-card" data-ws-hist-id="${escapeHtml(s.id)}">
              <div style="min-width:0;flex:1;cursor:pointer;" class="cs-ws-hist-open">
                <h4>${s.pinned ? '★ ' : ''}${escapeHtml(title)}</h4>
                <p>${turnsCount} message${turnsCount === 1 ? '' : 's'}${projName ? ` · 📁 ${escapeHtml(projName)}` : ''}</p>
              </div>
              <div class="cs-row" style="gap:4px;flex-shrink:0;">
                <button type="button" class="cs-sm-btn cs-ws-hist-pin" data-id="${escapeHtml(s.id)}" title="${s.pinned ? 'Unpin' : 'Pin'}">${s.pinned ? 'Unpin' : 'Pin'}</button>
                <button type="button" class="cs-sm-btn cs-ws-hist-ren" data-id="${escapeHtml(s.id)}" title="Rename">Rename</button>
                <button type="button" class="cs-sm-btn danger cs-ws-hist-del" data-id="${escapeHtml(s.id)}" title="Delete">×</button>
              </div>
            </div>
          `;
        }).join('');
      });
    }

    openModal('Chat History', `
      <div class="cs-row" style="gap:6px;">
        <input id="csWsHistSearch" class="cs-input" type="search" placeholder="Search conversations..." value="${escapeHtml(filterText)}" style="flex:1;" />
        <button type="button" class="cs-sm-btn primary" id="csWsHistNewBtn">+ New Chat</button>
      </div>
      <div class="cs-provider-list" style="margin-top:8px;">${listHtml}</div>
    `);

    const sInput = document.getElementById('csWsHistSearch');
    if (sInput) {
      sInput.addEventListener('input', () => {
        const val = sInput.value;
        wsNav.restoring = true;
        openHistoryModal(val);
        wsNav.restoring = false;
        const ni = document.getElementById('csWsHistSearch');
        if (ni) { ni.focus(); ni.setSelectionRange(val.length, val.length); }
      });
    }
    document.getElementById('csWsHistNewBtn')?.addEventListener('click', () => {
      document.getElementById('csNewChatBtn')?.click();
    });
    const body = document.getElementById('csModalBody');
    body.querySelectorAll('.cs-ws-hist-open').forEach((el) => {
      el.addEventListener('click', () => {
        const id = el.closest('[data-ws-hist-id]')?.getAttribute('data-ws-hist-id');
        if (id) openSessionViaNativeHistory(id, 'open');
      });
    });
    body.querySelectorAll('.cs-ws-hist-pin').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-id');
        const m = loadMeta();
        if (m.pinnedIds.includes(id)) m.pinnedIds = m.pinnedIds.filter((x) => x !== id);
        else m.pinnedIds.unshift(id);
        saveMeta(m);
        renderSidebarHistory(true);
        wsNav.restoring = true;
        openHistoryModal(sInput?.value || '');
        wsNav.restoring = false;
      });
    });
    body.querySelectorAll('.cs-ws-hist-ren').forEach((btn) => {
      btn.addEventListener('click', () => renameSavedChat(btn.getAttribute('data-id')));
    });
    body.querySelectorAll('.cs-ws-hist-del').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-id');
        openSessionViaNativeHistory(id, 'delete');
        setTimeout(() => {
          wsNav.restoring = true;
          openHistoryModal(sInput?.value || '');
          wsNav.restoring = false;
        }, 120);
      });
    });
  }

  function closeModal() {
    stopProviderAutoRefresh();
    providerModalGeneration++;
    const backdrop = document.getElementById('csModalBackdrop');
    if (backdrop) backdrop.classList.remove('open');
    if (document.body.classList.contains('cs-panel-docked')) {
      document.body.classList.remove('cs-panel-docked', 'cs-artifact-open');
    }
  }

  function openProjectsModal() {
    const meta = loadMeta();
    const listHtml = meta.projects.length
      ? meta.projects.map((p) => {
        const count = Object.values(meta.projectMap).filter((id) => id === p.id).length;
        return `
          <div class="cs-item-card">
            <div>
              <h4>${escapeHtml(p.name)}</h4>
              <p>${escapeHtml(p.description || 'No description')} · ${count} chat${count === 1 ? '' : 's'}</p>
            </div>
            <div class="cs-row">
              <button type="button" class="cs-sm-btn primary" data-proj-op="open" data-proj-id="${escapeHtml(p.id)}">Filter</button>
              <button type="button" class="cs-sm-btn danger" data-proj-op="delete" data-proj-id="${escapeHtml(p.id)}">Delete</button>
            </div>
          </div>
        `;
      }).join('')
      : '<div class="cs-recent-empty">No projects yet. Create one to group related conversations and files.</div>';

    openModal('Projects', `
      <div class="cs-field">
        <label for="csNewProjName">Create a new project</label>
        <input id="csNewProjName" class="cs-input" type="text" placeholder="e.g., Data Structures Exam Prep" maxlength="60" />
      </div>
      <div class="cs-field">
        <label for="csNewProjDesc">Description (optional)</label>
        <input id="csNewProjDesc" class="cs-input" type="text" placeholder="Goals, tech stack, or context..." maxlength="160" />
      </div>
      <div class="cs-row">
        <button type="button" class="cs-sm-btn primary" id="csCreateProjBtn">+ Create Project</button>
        ${activeProjectFilter ? '<button type="button" class="cs-sm-btn" id="csClearProjFilterModalBtn">Show all chats</button>' : ''}
      </div>
      <div style="display:flex;flex-direction:column;gap:8px;">${listHtml}</div>
    `);

    document.getElementById('csCreateProjBtn')?.addEventListener('click', () => {
      const name = (document.getElementById('csNewProjName')?.value || '').trim();
      const desc = (document.getElementById('csNewProjDesc')?.value || '').trim();
      if (!name) return;
      const m = loadMeta();
      m.projects.unshift({ id: 'proj_' + Date.now(), name, description: desc, createdAt: Date.now() });
      saveMeta(m);
      showToast(`Created project "${name}"`);
      openProjectsModal();
      renderSidebarHistory(true);
    });
    document.getElementById('csClearProjFilterModalBtn')?.addEventListener('click', () => {
      activeProjectFilter = '';
      closeModal();
      renderSidebarHistory(true);
    });
    document.getElementById('csModalBody').querySelectorAll('[data-proj-op]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pid = btn.getAttribute('data-proj-id');
        const op = btn.getAttribute('data-proj-op');
        if (op === 'open') {
          activeProjectFilter = pid;
          closeModal();
          renderSidebarHistory(true);
        } else if (op === 'delete') {
          const m = loadMeta();
          m.projects = m.projects.filter((x) => x.id !== pid);
          Object.keys(m.projectMap).forEach((k) => { if (m.projectMap[k] === pid) delete m.projectMap[k]; });
          saveMeta(m);
          if (activeProjectFilter === pid) activeProjectFilter = '';
          openProjectsModal();
          renderSidebarHistory(true);
          showToast('Project deleted');
        }
      });
    });
  }

  function openAssignProjectModal(chatId) {
    const meta = loadMeta();
    const current = meta.projectMap[chatId] || '';
    const options = meta.projects.map((p) => `<option value="${escapeHtml(p.id)}" ${p.id === current ? 'selected' : ''}>${escapeHtml(p.name)}</option>`).join('');
    openModal('Assign Conversation to Project', `
      ${meta.projects.length ? `
        <div class="cs-field">
          <label for="csAssignProjSelect">Select project</label>
          <select id="csAssignProjSelect" class="cs-select">
            <option value="">None (General)</option>
            ${options}
          </select>
        </div>
        <div class="cs-row" style="justify-content:flex-end;">
          <button type="button" class="cs-sm-btn" id="csAssignCancel">Cancel</button>
          <button type="button" class="cs-sm-btn primary" id="csAssignSave">Save</button>
        </div>
      ` : '<div class="cs-recent-empty">Create a project first from the Projects sidebar tab.</div>'}
    `);
    document.getElementById('csAssignCancel')?.addEventListener('click', closeModal);
    document.getElementById('csAssignSave')?.addEventListener('click', () => {
      const val = document.getElementById('csAssignProjSelect')?.value || '';
      const m = loadMeta();
      if (val) m.projectMap[chatId] = val;
      else delete m.projectMap[chatId];
      saveMeta(m);
      closeModal();
      renderSidebarHistory(true);
      showToast('Project assignment updated');
    });
  }

  function openLibraryModal() {
    const meta = loadMeta();
    const listHtml = meta.library.length
      ? meta.library.map((f) => {
        const kb = Math.max(1, Math.round((f.size || 0) / 1024));
        const live = sessionFileBlobs.has(f.id);
        return `
          <div class="cs-item-card">
            <div>
              <h4>${escapeHtml(f.name)}</h4>
              <p>.${escapeHtml(f.ext)} · ${kb} KB · ${live ? 'Ready to preview' : 'Metadata saved'}</p>
            </div>
            <div class="cs-row">
              <button type="button" class="cs-sm-btn primary" data-lib-op="preview" data-lib-id="${escapeHtml(f.id)}">Preview</button>
              <button type="button" class="cs-sm-btn danger" data-lib-op="remove" data-lib-id="${escapeHtml(f.id)}">Remove</button>
            </div>
          </div>
        `;
      }).join('')
      : '<div class="cs-recent-empty">No files uploaded yet. Click <strong>+ Upload File</strong>, paste an image, or drag-and-drop any file into the chat.</div>';

    openModal('Library & Saved Files', `
      <div class="cs-row">
        <button type="button" class="cs-sm-btn primary" id="csLibUploadBtn">+ Upload File</button>
        <button type="button" class="cs-sm-btn" id="csLibDurableBtn">Open Durable Library</button>
        ${meta.library.length ? '<button type="button" class="cs-sm-btn danger" id="csLibClearBtn">Clear Library List</button>' : ''}
      </div>
      <div class="cs-artifact-note">PDF, DOCX, XLSX, CSV, PPTX, images, and code files open in the Phase 3 Split-Pane Document Workspace alongside chat with immutable version history. Complex imported Office layouts/animations are flagged honestly rather than silently altered.</div>
      <div style="display:flex;flex-direction:column;gap:8px;">${listHtml}</div>
    `);

    document.getElementById('csLibUploadBtn')?.addEventListener('click', () => {
      document.getElementById('cogniHiddenFileInput')?.click();
      closeModal();
    });
    document.getElementById('csLibDurableBtn')?.addEventListener('click', () => {
      closeModal();
      if (window.CogniStore && typeof window.CogniStore.openLibrary === 'function') {
        window.CogniStore.openLibrary();
      }
    });
    document.getElementById('csLibClearBtn')?.addEventListener('click', () => {
      const m = loadMeta();
      m.library = [];
      saveMeta(m);
      openLibraryModal();
      updateSidebarBadges();
    });
    document.getElementById('csModalBody').querySelectorAll('[data-lib-op]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const fid = btn.getAttribute('data-lib-id');
        const op = btn.getAttribute('data-lib-op');
        const m = loadMeta();
        if (op === 'preview') {
          const entry = m.library.find((x) => x.id === fid);
          if (entry) {
            closeModal();
            if (entry.durableFileId && window.CogniDocWS && typeof window.CogniDocWS.openFile === 'function') {
              window.CogniDocWS.openFile(entry.durableFileId);
            } else {
              openFileArtifact(entry);
            }
          }
        } else if (op === 'remove') {
          m.library = m.library.filter((x) => x.id !== fid);
          saveMeta(m);
          sessionFileBlobs.delete(fid);
          openLibraryModal();
          updateSidebarBadges();
        }
      });
    });
  }

  let providerAutoRefreshTimer = null;
  let providerModalGeneration = 0;

  function stopProviderAutoRefresh() {
    if (providerAutoRefreshTimer) {
      clearTimeout(providerAutoRefreshTimer);
      providerAutoRefreshTimer = null;
    }
  }

  async function fetchLiveProviderSnapshot() {
    try {
      const r = await fetch('/api/providers', { cache: 'no-store' });
      if (r.ok) {
        const d = await r.json();
        if (d && Array.isArray(d.providers)) return d;
      }
    } catch (e) { }
    await checkBackendHealth();
    return cachedHealth && cachedHealth.providerRouter ? cachedHealth.providerRouter : null;
  }

  async function openProvidersModal(isRefresh = false) {
    stopProviderAutoRefresh();
    const myGen = ++providerModalGeneration;
    const snap = await fetchLiveProviderSnapshot();
    // If the user closed the modal or navigated to Global Catalog while fetching, discard stale render
    if (myGen !== providerModalGeneration) return;
    if (isRefresh) {
      const backdrop = document.getElementById('csModalBackdrop');
      const title = document.getElementById('csModalTitle')?.textContent || '';
      if (!backdrop || !backdrop.classList.contains('open') || !/Provider Quota/i.test(title)) return;
    }
    const providers = snap && Array.isArray(snap.providers) ? snap.providers : [];
    const policy = (snap && snap.policy) || {};
    const alerts = (snap && Array.isArray(snap.alerts)) ? snap.alerts : [];
    const activeId = snap && snap.activeProviderId ? snap.activeProviderId : 'none yet';

    const stateLabel = {
      available: 'Available',
      recovering: 'Recovering',
      rate_limited: 'Rate Limited',
      quota_exhausted: 'Quota Exhausted',
      budget_exceeded: 'Budget Exceeded',
      temporarily_unavailable: 'Temp Unavailable',
      auth_required: 'Auth Required',
      endpoint_not_found: 'Endpoint Missing (404)',
      invalid_model: 'Invalid Model',
      disabled: 'Disabled',
    };

    const byId = {};
    providers.forEach((p) => { byId[p.id] = p; });
    const coreIds = new Set(['gemini', 'openai', 'anthropic', 'ollama', 'cognisphereStream']);
    const visibleProviders = providers.filter((p) => coreIds.has(p.id) || p.configured);
    const flowOrder = (Array.isArray(snap && snap.routingOrder) && snap.routingOrder.length
      ? snap.routingOrder
      : providers.map((p) => p.id)
    ).filter((id) => byId[id] && (coreIds.has(id) || byId[id].configured));
    const shortName = {
      gemini: 'Gemini',
      openai: 'OpenAI',
      anthropic: 'Anthropic',
      ollama: 'Ollama',
      groq: 'Groq',
      openrouter: 'OpenRouter',
      mistral: 'Mistral',
      nvidia: 'NVIDIA NIM',
      zhipu: 'Z.AI GLM',
      requesty: 'Requesty',
      ovhcloud: 'OVHcloud',
      scaleway: 'Scaleway',
      cognisphereStream: 'Search Stream',
    };
    const flowHtml = flowOrder.length
      ? `<div class="cs-prov-flow" aria-label="Provider failover chain">
          ${flowOrder.map((id, i) => {
            const p = byId[id];
            if (!p) return '';
            let cls = '';
            if (p.adminDisabled || !p.configured) cls = '';
            else if (p.connectionStatus === 'verified' && p.eligible) cls = 'is-verified';
            else if (['auth_required', 'quota_exhausted', 'endpoint_not_found', 'invalid_model', 'budget_exceeded'].includes(p.state)) cls = 'is-error';
            else if (['rate_limited', 'temporarily_unavailable'].includes(p.state)) cls = 'is-warn';
            else cls = 'is-configured';
            const tag = p.adminDisabled ? ' (off)' : (!p.configured ? '' : (p.connectionStatus === 'verified' ? ' ✓' : ''));
            const arrow = i < flowOrder.length - 1 ? '<span class="cs-flow-arrow">→</span>' : '';
            return `<span class="cs-flow-node ${cls}" title="${escapeHtml(p.label)} · ${escapeHtml(stateLabel[p.state] || p.state)}">${escapeHtml(shortName[id] || p.label)}${tag}</span>${arrow}`;
          }).join('')}
        </div>`
      : '';

    const rowsHtml = visibleProviders.length
      ? visibleProviders.map((p) => {
        const u = p.usage || {};
        const b = p.budget || {};
        let usageLine = 'Tokens: Not reported by provider';
        if (u.source === 'confirmed' && u.confirmedTotalTokens !== null) {
          usageLine = `Tokens (confirmed): ${u.confirmedTotalTokens} total (in ${u.confirmedPromptTokens ?? 0} / out ${u.confirmedCompletionTokens ?? 0})`;
        } else if (u.source === 'estimated') {
          usageLine = `Tokens (estimated only): ~${(u.estimatedPromptTokens || 0) + (u.estimatedCompletionTokens || 0)} (not officially reported)`;
        }
        const costLine = u.pricingConfigured
          ? `Cost (configured pricing): $${Number(u.dailyCostUsd || 0).toFixed(4)} today · $${Number(u.monthlyCostUsd || 0).toFixed(4)} month`
          : '';
        const rlLine = u.rateLimitInfo
          ? `Official rate limit: ${u.rateLimitInfo.remainingRequests ?? '?'}/${u.rateLimitInfo.limitRequests ?? '?'} req remaining`
          : '';
        const keyText = p.requiresApiKey
          ? `API key (${p.envKeyName || 'server env'})`
          : (p.envKeyName ? `Self-hosted / URL (${p.envKeyName})` : 'No API key required');
        const cooldownText = p.cooldownRemainingSec > 0
          ? `Cooldown: ${p.cooldownRemainingSec}s${p.retryAfterConfirmed ? ' (Retry-After)' : ' (recheck backoff)'} · Next retry: ${new Date(p.nextEligibleRetryAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
          : '';
        const lastOk = p.lastSuccessAt
          ? `${new Date(p.lastSuccessAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}${p.lastLatencyMs !== null ? ` (${p.lastLatencyMs}ms)` : ''}`
          : 'No requests yet';
        const dailyText = b.dailyRequestLimit
          ? `${u.dailyRequests ?? 0}/${b.dailyRequestLimit} today`
          : `${u.dailyRequests ?? 0} today`;
        const monthlyText = b.monthlyRequestLimit
          ? `${u.monthlyRequests ?? 0}/${b.monthlyRequestLimit} month`
          : `${u.monthlyRequests ?? 0} month`;
        const dailyPct = b.dailyRequestLimit ? Math.min(100, Math.round(((u.dailyRequests || 0) / b.dailyRequestLimit) * 100)) : 0;
        const connLabels = {
          verified: 'Verified',
          configured_unverified: 'Configured (Unverified)',
          verifying: 'Verifying...',
          verification_failed: 'Verification Failed',
          not_configured: 'Not Configured',
        };
        const connText = connLabels[p.connectionStatus] || (p.verifiedConnection ? 'Verified' : (p.configured ? 'Configured (Unverified)' : 'Not Configured'));
        const lastVerifiedText = p.verifiedAt
          ? new Date(p.verifiedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
          : 'Not verified yet';
        const errDetail = p.lastErrorKind
          ? `${p.lastErrorKind}${p.lastErrorReason && p.lastErrorReason !== p.lastErrorKind ? ` (${p.lastErrorReason})` : ''}`
          : '';
        const lastFailText = p.lastErrorAt
          ? `${new Date(p.lastErrorAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}${errDetail ? ` — ${errDetail}` : ''}`
          : '';
        const rateText = p.successRatePct !== null && p.successRatePct !== undefined
          ? `${p.successRatePct}% ok (${p.totalSuccesses ?? 0}/${(p.totalSuccesses ?? 0) + (p.totalFailures ?? 0)})`
          : 'No completed calls';
        const roleBadge = p.role === 'primary'
          ? '<span class="cs-prov-pill role-primary" style="margin-left:4px;">Primary</span>'
          : (p.role === 'secondary'
            ? '<span class="cs-prov-pill role-secondary" style="margin-left:4px;">Secondary</span>'
            : '<span class="cs-prov-pill" style="margin-left:4px;">Backup</span>');
        const isCurrent = snap && snap.activeProviderId === p.id;
        return `
          <div class="cs-provider-card ${isCurrent ? 'is-active' : ''}" data-provider-card="${escapeHtml(p.id)}">
            <div class="cs-provider-top">
              <div>
                <strong>${escapeHtml(p.label)}</strong>
                ${roleBadge}
                <span class="cs-prov-pill" style="margin-left:4px;">P${escapeHtml(p.priority)}</span>
                ${p.freeTier ? '<span class="cs-prov-pill st-available" style="margin-left:4px;">Free Tier</span>' : ''}
                ${isCurrent ? '<span class="cs-prov-pill active" style="margin-left:4px;">Last Active</span>' : ''}
                <div class="cs-provider-model">${escapeHtml(p.model || 'default')} · <span class="cs-prov-conn-label">${escapeHtml(connText)}</span>${p.adminDisabled ? ' · Disabled by admin' : ''}</div>
              </div>
              <div class="cs-row" style="gap:5px;flex-wrap:nowrap;">
                ${p.configured ? `<button type="button" class="cs-sm-btn cs-prov-toggle-btn" data-toggle-provider="${escapeHtml(p.id)}" data-disabled="${p.adminDisabled ? '1' : '0'}">${p.adminDisabled ? 'Enable' : 'Disable'}</button>` : ''}
                ${p.configured ? `<button type="button" class="cs-sm-btn cs-prov-verify-btn" data-verify-provider="${escapeHtml(p.id)}">Verify</button>` : ''}
                <span class="cs-prov-pill st-${escapeHtml(p.state)}">${escapeHtml(stateLabel[p.state] || p.state)}</span>
              </div>
            </div>
            <div class="cs-provider-meta">
              <span>${escapeHtml(keyText)} · Requests: ${escapeHtml(dailyText)} · ${escapeHtml(monthlyText)} · ${escapeHtml(rateText)}</span>
              ${b.dailyRequestLimit ? `<div class="cs-budget-bar"><div class="cs-budget-fill ${dailyPct >= 90 ? 'crit' : (dailyPct >= 75 ? 'warn' : '')}" style="width:${dailyPct}%;"></div></div>` : ''}
              <span>Last verified: ${escapeHtml(lastVerifiedText)} · Last success: ${escapeHtml(lastOk)}</span>
              ${lastFailText ? `<span style="color:#fecaca;">Last failure: ${escapeHtml(lastFailText)}</span>` : ''}
              <span>${escapeHtml(usageLine)}</span>
              ${costLine ? `<span>${escapeHtml(costLine)}</span>` : ''}
              ${rlLine ? `<span>${escapeHtml(rlLine)}</span>` : ''}
              ${cooldownText ? `<span style="color:#fde68a;">${escapeHtml(cooldownText)}</span>` : ''}
            </div>
          </div>
        `;
      }).join('')
      : '<div class="cs-recent-empty">Live provider telemetry unavailable (backend offline or still connecting).</div>';

    const alertsHtml = alerts.length
      ? `<div class="cs-item-card" style="flex-direction:column;gap:6px;">
          <div style="display:flex;justify-content:space-between;align-items:center;width:100%;">
            <h4>Recent Alerts (${alerts.length})</h4>
            <button type="button" class="cs-sm-btn" id="csProvClearAlertsBtn">Clear</button>
          </div>
          <div class="cs-alerts-list">${alerts.slice(0, 6).map((a) => `<div class="cs-alert-row ${escapeHtml(a.level)}">${escapeHtml(a.message)}</div>`).join('')}</div>
        </div>`
      : '';

    const primaryOpts = ['<option value="">Auto</option>']
      .concat(visibleProviders.map((p) => `<option value="${escapeHtml(p.id)}" ${policy.primaryProvider === p.id ? 'selected' : ''}>${escapeHtml(p.label)}</option>`))
      .join('');
    const secondaryOpts = ['<option value="">None</option>']
      .concat(visibleProviders.map((p) => `<option value="${escapeHtml(p.id)}" ${policy.secondaryProvider === p.id ? 'selected' : ''}>${escapeHtml(p.label)}</option>`))
      .join('');

    const paidGuardText = policy.allowPaidProviders === false ? 'Free-only guard ON' : 'Paid allowed';
    openModal('AI Provider Quota & Recovery Manager', `
      <div class="cs-row" style="justify-content:space-between;flex-wrap:wrap;gap:6px;">
        <span style="font-size:12.5px;color:var(--cs-muted);">
          Connected: <strong style="color:#fff;">${snap ? snap.connectedCount : 0}</strong> ·
          Eligible: <strong style="color:#fff;">${snap ? snap.availableCount : 0}</strong> ·
          Last active: <strong style="color:#fff;">${escapeHtml(activeId)}</strong> ·
          Failover: <strong style="color:#fff;">${policy.allowFailover === false ? 'Off' : 'On'}</strong> ·
          <strong style="color:${policy.allowPaidProviders === false ? '#86efac' : '#fde68a'};">${paidGuardText}</strong>
        </span>
        <div class="cs-row" style="gap:6px;">
          <button type="button" class="cs-sm-btn" id="csProvCatalogBtn">Global Catalog</button>
          <button type="button" class="cs-sm-btn primary" id="csProvRefreshBtn">Refresh Now</button>
        </div>
      </div>
      ${flowHtml}
      <div class="cs-item-card" style="flex-direction:column;gap:8px;">
        <div class="cs-row" style="justify-content:space-between;width:100%;flex-wrap:wrap;gap:8px;">
          <label style="font-size:12px;color:#cbd5e1;display:flex;align-items:center;gap:6px;">
            Primary:
            <select id="csPolPrimary" class="cs-select" style="width:145px;padding:4px 8px;">${primaryOpts}</select>
          </label>
          <label style="font-size:12px;color:#cbd5e1;display:flex;align-items:center;gap:6px;">
            Secondary:
            <select id="csPolSecondary" class="cs-select" style="width:145px;padding:4px 8px;">${secondaryOpts}</select>
          </label>
          <label style="font-size:12px;color:#cbd5e1;display:flex;align-items:center;gap:6px;">
            Max retries:
            <input id="csPolRetries" type="number" min="0" max="5" class="cs-input" style="width:54px;padding:4px 6px;" value="${escapeHtml(policy.maxRetriesPerRecoverable ?? 1)}" />
          </label>
          <label style="font-size:12px;color:#cbd5e1;display:flex;align-items:center;gap:5px;cursor:pointer;">
            <input id="csPolFailover" type="checkbox" ${policy.allowFailover === false ? '' : 'checked'} />
            Auto failover
          </label>
          <label style="font-size:12px;color:#cbd5e1;display:flex;align-items:center;gap:5px;cursor:pointer;">
            <input id="csPolFreeTier" type="checkbox" ${policy.preferFreeTier ? 'checked' : ''} />
            Prefer free tier
          </label>
          <button type="button" class="cs-sm-btn primary" id="csPolSaveBtn">Save Policy</button>
        </div>
      </div>
      <div class="cs-artifact-note">API keys stay strictly server-side in environment variables. Quotas are never combined across providers, and token counts distinguish <strong>confirmed</strong> API usage from estimates.</div>
      ${alertsHtml}
      <div class="cs-provider-list">${rowsHtml}</div>
    `);

    document.getElementById('csProvRefreshBtn')?.addEventListener('click', () => openProvidersModal(true));
    document.getElementById('csProvCatalogBtn')?.addEventListener('click', () => openProviderCatalogView('ALL'));
    document.getElementById('csModalBody').querySelectorAll('.cs-prov-toggle-btn[data-toggle-provider]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const pid = btn.getAttribute('data-toggle-provider');
        const currentlyDisabled = btn.getAttribute('data-disabled') === '1';
        const curList = Array.isArray(policy.disabledProviders) ? [...policy.disabledProviders] : [];
        const nextList = currentlyDisabled
          ? curList.filter((id) => id !== pid)
          : [...new Set([...curList, pid])];
        try {
          const r = await fetch('/api/providers', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'configure', policy: { disabledProviders: nextList } }),
          });
          if (r.ok) showToast(`${pid} ${currentlyDisabled ? 'enabled' : 'disabled'}`);
        } catch (e) {
          showToast('Backend offline');
        }
        openProvidersModal(true);
      });
    });
    document.getElementById('csModalBody').querySelectorAll('.cs-prov-verify-btn[data-verify-provider]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const pid = btn.getAttribute('data-verify-provider');
        btn.disabled = true;
        btn.textContent = 'Verifying...';
        const card = btn.closest('[data-provider-card]');
        const connEl = card ? card.querySelector('.cs-prov-conn-label') : null;
        if (connEl) connEl.textContent = 'Verifying...';
        try {
          const r = await fetch('/api/providers', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'verify', provider: pid }),
          });
          const d = await r.json().catch(() => ({}));
          if (r.ok && d.ok) showToast(`${pid} verified (${d.model || 'ok'})`);
          else showToast(`${pid} failed: ${d.error || 'unavailable'}`);
        } catch (e) {
          showToast('Verification request failed');
        }
        openProvidersModal(true);
      });
    });
    document.getElementById('csProvClearAlertsBtn')?.addEventListener('click', async () => {
      try {
        await fetch('/api/providers', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'clear_alerts' }),
        });
      } catch (e) { }
      openProvidersModal(true);
    });
    document.getElementById('csPolSaveBtn')?.addEventListener('click', async () => {
      const primaryProvider = document.getElementById('csPolPrimary')?.value || null;
      const secondaryProvider = document.getElementById('csPolSecondary')?.value || null;
      const maxRetriesPerRecoverable = Number(document.getElementById('csPolRetries')?.value ?? 1);
      const allowFailover = Boolean(document.getElementById('csPolFailover')?.checked);
      const preferFreeTier = Boolean(document.getElementById('csPolFreeTier')?.checked);
      try {
        const r = await fetch('/api/providers', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'configure', policy: { primaryProvider, secondaryProvider, maxRetriesPerRecoverable, allowFailover, preferFreeTier } }),
        });
        if (r.ok) showToast('Routing policy updated');
        else showToast('Could not update policy');
      } catch (e) {
        showToast('Backend offline');
      }
      openProvidersModal(true);
    });

    // Non-stacking 15s auto-refresh that pauses while user hovers/interacts with controls
    const scheduleNextRefresh = () => {
      stopProviderAutoRefresh();
      providerAutoRefreshTimer = setTimeout(() => {
        const backdrop = document.getElementById('csModalBackdrop');
        const title = document.getElementById('csModalTitle')?.textContent || '';
        if (!backdrop || !backdrop.classList.contains('open') || !/Provider Quota/i.test(title)) {
          stopProviderAutoRefresh();
          return;
        }
        const modalEl = backdrop.querySelector('.cs-modal');
        if (modalEl && (modalEl.matches(':hover') || modalEl.contains(document.activeElement))) {
          scheduleNextRefresh();
          return;
        }
        openProvidersModal(true);
      }, 15000);
    };
    scheduleNextRefresh();
  }

  async function openProviderCatalogView(selectedCat = 'ALL') {
    stopProviderAutoRefresh();
    providerModalGeneration++;
    let data = null;
    try {
      const qs = selectedCat && selectedCat !== 'ALL' ? `&category=${encodeURIComponent(selectedCat)}` : '';
      const r = await fetch(`/api/providers?catalog=1${qs}`, { cache: 'no-store' });
      if (r.ok) data = await r.json();
    } catch (e) { }
    if (!data || !Array.isArray(data.providers)) {
      openModal('Global AI Provider Catalog', '<div class="cs-recent-empty">Catalog unavailable (backend offline).</div>');
      return;
    }
    const counts = data.countsByCategory || {};
    const labels = data.categoryLabels || {};
    const chips = ['ALL', 'A', 'B', 'C', 'D', 'E', 'F', 'G'].map((c) => {
      const label = c === 'ALL' ? `All (${data.totalProviders})` : `${c}: ${counts[c] || 0}`;
      const active = selectedCat === c ? 'primary' : '';
      return `<button type="button" class="cs-sm-btn ${active} cs-cat-chip" data-cat="${c}" title="${escapeHtml(labels[c] || 'All providers')}">${escapeHtml(label)}</button>`;
    }).join('');
    const rows = data.providers.map((p) => {
      const cardTxt = p.creditCardRequired === true ? 'Card req.' : (p.creditCardRequired === false ? 'No card' : 'Unverified');
      const statusBadge = p.configured
        ? '<span class="cs-prov-pill st-available">Configured</span>'
        : (p.adapterReady ? '<span class="cs-prov-pill">Adapter Ready</span>' : '<span class="cs-prov-pill st-disabled">Catalog Only</span>');
      return `
        <div class="cs-catalog-row">
          <div class="cs-catalog-head">
            <div>
              <strong>${escapeHtml(p.name)}</strong>
              <span class="cs-prov-pill cat-${escapeHtml(p.category)}" style="margin-left:5px;">${escapeHtml(p.category)} · ${escapeHtml(p.categoryLabel || '')}</span>
              ${statusBadge}
            </div>
            <div class="cs-row" style="gap:6px;font-size:11px;">
              <a href="${escapeHtml(p.docsUrl)}" rel="noopener noreferrer" style="color:#7dd3fc;">Docs</a>
              <a href="${escapeHtml(p.pricingUrl)}" rel="noopener noreferrer" style="color:#86efac;">Pricing</a>
            </div>
          </div>
          <div class="cs-provider-meta">
            <span>Quota: ${escapeHtml(p.freeQuota)}</span>
            <span>${escapeHtml(cardTxt)} · India: ${escapeHtml(p.indiaAvailable)} · Caps: ${escapeHtml((p.capabilities || []).join(', '))}${p.envKey ? ` · Env: <code>${escapeHtml(p.envKey)}</code>` : ''}</span>
          </div>
        </div>
      `;
    }).join('');

    openModal('Global AI Provider Catalog', `
      <div class="cs-row" style="justify-content:space-between;flex-wrap:wrap;gap:6px;">
        <span style="font-size:12px;color:var(--cs-muted);">
          Verified: <strong style="color:#fff;">${escapeHtml(data.verifiedDate)}</strong>${data.stale ? ' <strong style="color:#fde68a;">(stale — reverify!)</strong>' : ''} ·
          Total: <strong style="color:#fff;">${escapeHtml(data.totalProviders)}</strong> ·
          Adapter-ready: <strong style="color:#fff;">${escapeHtml(data.adapterReadyCount)}</strong> ·
          ALLOW_PAID_PROVIDERS: <strong style="color:${data.allowPaidProviders ? '#fde68a' : '#86efac'};">${data.allowPaidProviders ? 'true' : 'false'}</strong>
        </span>
        <button type="button" class="cs-sm-btn" id="csCatBackBtn">← Back to Dashboard</button>
      </div>
      <div class="cs-row" style="flex-wrap:wrap;gap:5px;">${chips}</div>
      <div class="cs-artifact-note">A = Permanent free · B = Limited free · C = Trial credits · D = Local OSS · E = Paid only · F = Discontinued · G = Unverified. Pricing/terms change often — reverify before enabling.</div>
      <div class="cs-provider-list">${rows}</div>
    `);
    document.getElementById('csCatBackBtn')?.addEventListener('click', () => openProvidersModal());
    document.getElementById('csModalBody').querySelectorAll('.cs-cat-chip').forEach((btn) => {
      btn.addEventListener('click', () => openProviderCatalogView(btn.getAttribute('data-cat')));
    });
  }

  function openToolsModal() {
    const tools = [
      { title: 'AI Providers', desc: 'Live multi-AI router health, models, failover & cooldown status', run: () => openProvidersModal() },
      { title: 'Deep Research', desc: 'OpenAlex, arXiv, Wikipedia & endoflife.date with sources', run: () => submitPrompt('Research the latest stable Python and Node.js versions with verified sources') },
      { title: 'Math & Graphing', desc: 'Quadratic solver, calculus, trig & inline SVG plots', run: () => submitPrompt('Solve x^2 - 5x + 6 = 0 step by step and show the plot') },
      { title: 'Code Workspace', desc: 'Open split editor scratchpad with Copy & Download', run: () => openEditorArtifact('playground.py', 'python', '# Write or paste code here\nprint("Hello, CogniSphere AI!")\n') },
      { title: 'Diagram Builder', desc: 'Dynamic SVG trees, linked lists & architecture diagrams', run: () => submitPrompt('Draw a binary search tree diagram for values 50, 30, 70, 20, 40, 60, 80') },
      { title: 'Website Reader', desc: 'Read & summarize public URLs with SSRF guards', run: () => { document.getElementById('askCognispherePillInput').value = 'Read https://'; document.getElementById('askCognispherePillInput').focus(); } },
      { title: 'Memory Center', desc: 'Inspect, edit, pause or clear persistent memory', run: () => triggerMenuAction('memory-center') },
      { title: 'Library & Files', desc: 'Upload, preview & manage workspace attachments', run: () => openLibraryModal() },
      { title: 'Export Chat', desc: 'Download current conversation transcript', run: () => triggerMenuAction('download') },
    ];
    openModal('Explore Tools', `
      <div class="cs-tools-grid">
        ${tools.map((t, i) => `<button type="button" class="cs-tool-card" data-tool-idx="${i}"><strong>${escapeHtml(t.title)}</strong><span>${escapeHtml(t.desc)}</span></button>`).join('')}
      </div>
    `);
    document.getElementById('csModalBody').querySelectorAll('.cs-tool-card').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-tool-idx'));
        closeModal();
        tools[idx]?.run();
      });
    });
  }

  function openSettingsModal() {
    const s = loadSettings();
    const caps = cachedHealth?.capabilities || {};
    const providers = Object.entries(caps.chatProviders || {}).filter(([, v]) => v).map(([k]) => k).join(', ') || 'client fallback';
    const search = Object.entries(caps.searchProviders || {}).filter(([, v]) => v).map(([k]) => k).join(', ') || 'offline';

    openModal('Workspace Settings', `
      <div class="cs-setting-row">
        <div class="cs-setting-info">
          <strong>Text size</strong>
          <span>Adjust reading scale across messages</span>
        </div>
        <select id="csSetFont" class="cs-select" style="width:120px;">
          <option value="0.92" ${s.fontScale < 0.96 ? 'selected' : ''}>Small</option>
          <option value="1" ${s.fontScale >= 0.96 && s.fontScale <= 1.04 ? 'selected' : ''}>Default</option>
          <option value="1.1" ${s.fontScale > 1.04 ? 'selected' : ''}>Large</option>
        </select>
      </div>
      <div class="cs-setting-row">
        <div class="cs-setting-info">
          <strong>Compact message density</strong>
          <span>Tighter line spacing for long technical answers</span>
        </div>
        <input type="checkbox" id="csSetCompact" ${s.compact ? 'checked' : ''} />
      </div>
      <div class="cs-setting-row">
        <div class="cs-setting-info">
          <strong>Reduce motion</strong>
          <span>Minimize animations and transitions</span>
        </div>
        <input type="checkbox" id="csSetMotion" ${s.reduceMotion ? 'checked' : ''} />
      </div>
      <div class="cs-setting-row">
        <div class="cs-setting-info">
          <strong>Enter sends message</strong>
          <span>Shift+Enter inserts a new line</span>
        </div>
        <input type="checkbox" id="csSetEnter" ${s.enterToSend ? 'checked' : ''} />
      </div>
      <div class="cs-setting-row">
        <div class="cs-setting-info">
          <strong>Backend status</strong>
          <span>Chat: ${escapeHtml(providers)} · Search: ${escapeHtml(search)} · SQLite: ${caps.sqliteMemory ? 'active' : 'fallback'}</span>
        </div>
        <div class="cs-row">
          <button type="button" class="cs-sm-btn primary" id="csSetOpenProviders">AI Providers</button>
          <button type="button" class="cs-sm-btn" id="csSetRefreshHealth">Refresh</button>
        </div>
      </div>
      <div class="cs-row" style="justify-content:space-between;padding-top:6px;">
        <button type="button" class="cs-sm-btn" id="csExportAllJson">Export All Chats (JSON)</button>
        <button type="button" class="cs-sm-btn danger" id="csResetWsMeta">Clear Projects &amp; Pins</button>
      </div>
    `);

    document.getElementById('csSetFont')?.addEventListener('change', (e) => saveSettings({ ...loadSettings(), fontScale: Number(e.target.value) || 1 }));
    document.getElementById('csSetCompact')?.addEventListener('change', (e) => saveSettings({ ...loadSettings(), compact: e.target.checked }));
    document.getElementById('csSetMotion')?.addEventListener('change', (e) => saveSettings({ ...loadSettings(), reduceMotion: e.target.checked }));
    document.getElementById('csSetEnter')?.addEventListener('change', (e) => saveSettings({ ...loadSettings(), enterToSend: e.target.checked }));
    document.getElementById('csSetOpenProviders')?.addEventListener('click', async () => {
      await checkBackendHealth();
      openProvidersModal();
    });
    document.getElementById('csSetRefreshHealth')?.addEventListener('click', async () => {
      await checkBackendHealth();
      openSettingsModal();
    });
    document.getElementById('csExportAllJson')?.addEventListener('click', () => {
      downloadFile('cognisphere-chats-backup.json', JSON.stringify(loadSessions(), null, 2), 'application/json');
      showToast('Exported chats backup');
    });
    document.getElementById('csResetWsMeta')?.addEventListener('click', () => {
      saveMeta({ pinnedIds: [], projectMap: {}, projects: [], library: [] });
      activeProjectFilter = '';
      renderSidebarHistory(true);
      showToast('Projects and pins cleared');
    });
  }

  function openHelpModal() {
    openModal('Help, Shortcuts & Diagnostics', `
      <div class="cs-item-card" style="flex-direction:column;gap:6px;">
        <h4>Keyboard Shortcuts</h4>
        <p><code>Enter</code> Send message · <code>Shift+Enter</code> Multiline editor &amp; newline · <code>Esc</code> Stop generation / close modal · <code>Ctrl+V</code> Paste image or file</p>
      </div>
      <div class="cs-item-card" style="flex-direction:column;gap:6px;">
        <h4>Capabilities &amp; Honest Notes</h4>
        <p><strong>Built-in &amp; active:</strong> Chat, math/KaTeX, SVG diagrams, SQLite memory, PDF/DOCX/PPTX/XLSX/TXT parsing, web search (open APIs), deep research, autonomous agent planning.<br>
        <strong>Optional (.env keys):</strong> Gemini, OpenAI, Anthropic, Ollama, Brave, Serper, Bing, SearXNG, Unsplash, Pexels.</p>
      </div>
      <div class="cs-row">
        <button type="button" class="cs-sm-btn primary" id="csRunProbeBtn">Run Safe Backend Probe</button>
        <button type="button" class="cs-sm-btn" id="csHelpProvidersBtn">AI Providers Dashboard</button>
      </div>
      <pre id="csProbePre" class="cs-probe-pre" style="display:none;"></pre>
    `);

    document.getElementById('csHelpProvidersBtn')?.addEventListener('click', async () => {
      await checkBackendHealth();
      openProvidersModal();
    });
    document.getElementById('csRunProbeBtn')?.addEventListener('click', async () => {
      const pre = document.getElementById('csProbePre');
      pre.style.display = 'block';
      pre.textContent = 'Running endpoint checks...';
      const lines = [];
      const test = async (label, url, init) => {
        const t0 = performance.now();
        try {
          const r = await fetch(url, init);
          const ms = Math.round(performance.now() - t0);
          lines.push(`${r.ok ? 'PASS' : 'FAIL'}  ${label.padEnd(20)} HTTP ${r.status}  ${ms}ms`);
        } catch (err) {
          lines.push(`FAIL  ${label.padEnd(20)} ${err.message}`);
        }
      };
      await test('GET /api/health', '/api/health');
      await test('GET /api/memory', '/api/memory?userId=diag_probe');
      await test('POST /api/research', '/api/research', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'plan', query: 'Compare React vs Vue' }) });
      await test('POST /api/agent', '/api/agent', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'plan', goal: 'Summarize notes', userId: 'diag_probe' }) });
      await test('GET /api/multimodal', '/api/multimodal?action=list&userId=diag_probe');
      pre.textContent = lines.join('\n');
    });
  }

  function downloadFile(filename, content, mime = 'text/plain;charset=utf-8') {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /* ========================================================================
     8. EXTERNAL SPLIT-VIEW GUARD & HEALTH CHECK
     ======================================================================== */
  function syncExternalTabState() {
    const shell = document.getElementById('cogniPageSlideShell');
    const frame = document.getElementById('cogniPageSlideFrame');
    const shellUrl = (shell && shell.dataset.active === 'true' && shell.style.display !== 'none')
      ? String(document.getElementById('cogniChromeUrlInput')?.value || '')
      : '';
    const frameUrl = (frame && frame.dataset.active === 'true' && frame.style.display !== 'none')
      ? String(frame.dataset.targetUrl || frame.getAttribute('src') || '')
      : '';
    const isExternal = (/^https?:\/\//i.test(shellUrl) && !shellUrl.startsWith(window.location.origin)) ||
      (/^https?:\/\//i.test(frameUrl) && !frameUrl.startsWith(window.location.origin));
    if (document.body.classList.contains('cogni-has-external-tab') !== isExternal) {
      document.body.classList.toggle('cogni-has-external-tab', isExternal);
    }
  }

  async function checkBackendHealth() {
    const badge = document.getElementById('csHealthBadge');
    const text = document.getElementById('csHealthText');
    try {
      const r = await fetch('/api/health', { cache: 'no-store' });
      if (!r.ok) throw new Error('offline');
      const d = await r.json();
      cachedHealth = d;
      badge.classList.remove('offline');
      badge.classList.add('online');
      text.textContent = d.capabilities?.sqliteMemory ? 'Online · SQLite active' : 'Online · Local API';
    } catch (e) {
      cachedHealth = null;
      badge.classList.remove('online');
      badge.classList.add('offline');
      text.textContent = 'Offline (Client mode)';
    }
  }

  /* ========================================================================
     9. WIRE SIDEBAR, ARTIFACT & MODAL EVENTS + BOOT
     ======================================================================== */
  function bindWorkspaceEvents() {
    document.getElementById('csCollapseSidebarBtn').addEventListener('click', () => {
      if (window.innerWidth <= 860) closeMobileSidebar();
      else document.body.classList.toggle('cs-rail-mode');
    });
    document.getElementById('csSearchRailBtn')?.addEventListener('click', () => {
      document.body.classList.remove('cs-rail-mode');
      if (window.innerWidth <= 860) document.body.classList.add('cs-mobile-sidebar-open');
      setTimeout(() => document.getElementById('csSearchChatsInput')?.focus(), 140);
    });
    document.getElementById('csImgGenRailBtn')?.addEventListener('click', () => {
      closeMobileSidebar();
      focusComposerWithText('Show me verified image links for ');
    });
    document.getElementById('csResearchRailBtn')?.addEventListener('click', () => {
      closeMobileSidebar();
      deepSearchActive = true;
      document.getElementById('csDeepSearchBtn')?.classList.add('is-active');
      showToast('Deep Search mode enabled');
      document.getElementById('csMultilineTextarea')?.focus();
    });
    document.getElementById('csCodingRailBtn')?.addEventListener('click', () => {
      closeMobileSidebar();
      focusComposerWithText('Write clean code with expected output for: ');
    });
    document.getElementById('csRailHelpBtn')?.addEventListener('click', openHelpModal);
    document.getElementById('csRailSettingsBtn')?.addEventListener('click', openSettingsModal);
    document.getElementById('csSidebarBackdrop').addEventListener('click', closeMobileSidebar);
    document.getElementById('csNewChatBtn').addEventListener('click', () => {
      currentActiveChatId = '';
      writeLastViewState({ mode: 'welcome', chatId: '', firstUserText: '', scrollTop: 0, savedAt: Date.now() });
      triggerMenuAction('new');
      if (window.innerWidth <= 860) {
        closeArtifactPanel();
        closeMobileSidebar();
      }
      setTimeout(() => {
        renderSidebarHistory(true);
        (document.getElementById('csMultilineTextarea') || document.getElementById('askCognispherePillInput'))?.focus();
      }, 90);
    });

    const searchInp = document.getElementById('csSearchChatsInput');
    const searchClear = document.getElementById('csSearchClearBtn');
    searchInp.addEventListener('input', () => {
      searchQuery = searchInp.value;
      searchClear.classList.toggle('show', Boolean(searchQuery));
      renderSidebarHistory(true);
    });
    searchClear.addEventListener('click', () => {
      searchQuery = '';
      searchInp.value = '';
      searchClear.classList.remove('show');
      renderSidebarHistory(true);
      searchInp.focus();
    });

    document.getElementById('csProjectsBtn').addEventListener('click', openProjectsModal);
    document.getElementById('csLibraryBtn').addEventListener('click', openLibraryModal);
    document.getElementById('csMemoryBtn').addEventListener('click', () => triggerMenuAction('memory-center'));
    document.getElementById('csHistoryBtn').addEventListener('click', () => openHistoryModal(''));
    document.getElementById('csWsBackBtn')?.addEventListener('click', () => navigateWsHistory(-1));
    document.getElementById('csWsForwardBtn')?.addEventListener('click', () => navigateWsHistory(1));
    document.getElementById('csWsTopCloseBtn')?.addEventListener('click', closeArtifactPanel);
    document.getElementById('csToolsBtn').addEventListener('click', openToolsModal);
    document.getElementById('csSettingsBtn').addEventListener('click', openSettingsModal);
    document.getElementById('csHelpBtn').addEventListener('click', openHelpModal);

    document.getElementById('csProjectFilterClear').addEventListener('click', () => {
      activeProjectFilter = '';
      renderSidebarHistory(true);
    });
    window.addEventListener('cogni:sessions-updated', () => {
      try { renderSidebarHistory(true); } catch (err) {}
    });

    document.getElementById('csHistoryScroll').addEventListener('click', (e) => {
      const actBtn = e.target.closest('.cs-recent-act[data-op]');
      const row = e.target.closest('.cs-recent-item[data-chat-id]');
      if (!row) return;
      const cid = row.getAttribute('data-chat-id');
      if (actBtn) {
        e.stopPropagation();
        const op = actBtn.getAttribute('data-op');
        if (op === 'pin') {
          const m = loadMeta();
          if (m.pinnedIds.includes(cid)) m.pinnedIds = m.pinnedIds.filter((x) => x !== cid);
          else m.pinnedIds.unshift(cid);
          saveMeta(m);
          renderSidebarHistory(true);
        } else if (op === 'rename') {
          renameSavedChat(cid);
        } else if (op === 'project') {
          openAssignProjectModal(cid);
        } else if (op === 'delete') {
          openSessionViaNativeHistory(cid, 'delete');
        }
        return;
      }
      openSessionViaNativeHistory(cid, 'open');
    });

    // Artifact panel controls
    document.getElementById('csArtifactCloseBtn')?.addEventListener('click', closeArtifactPanel);
    document.getElementById('csArtifactCopyBtn').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(artifactState.content || '');
        showToast('Workspace content copied');
      } catch (e) {
        showToast('Copy failed');
      }
    });
    document.getElementById('csArtifactDownloadBtn').addEventListener('click', () => {
      if ((artifactState.kind === 'file' || artifactState.kind === 'external') && (artifactState.blobUrl || artifactState.externalUrl)) {
        const a = document.createElement('a');
        a.href = artifactState.blobUrl || artifactState.externalUrl;
        a.download = artifactState.title || 'preview';
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.click();
        return;
      }
      downloadFile(artifactState.title || 'snippet.txt', artifactState.content || '');
      showToast('File downloaded');
    });

    // Modal backdrop close
    document.getElementById('csModalCloseBtn').addEventListener('click', closeModal);
    document.getElementById('csModalBackdrop').addEventListener('click', (e) => {
      if (e.target.id === 'csModalBackdrop') closeModal();
    });
  }

  // ========================================================================
  // 10. REAL-TIME PROVIDER ACTIVITY + WRITING / RESEARCH / EMAIL CARDS
  // ========================================================================
  const realActivityRuns = [];
  let activeActivityRun = null;

  function fmtTimeShort(ts) {
    try {
      const d = ts ? new Date(ts) : new Date();
      return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch (e) {
      return '';
    }
  }

  // Centralized Dynamic Provider Identity Registry (accessible dark-mode accents)
  const PROVIDER_IDENTITIES = {
    openai: { label: 'OpenAI', accent: '#34d399', tint: 'rgba(52, 211, 153, 0.12)' },
    gemini: { label: 'Google Gemini', accent: '#60a5fa', tint: 'rgba(96, 165, 250, 0.12)' },
    anthropic: { label: 'Anthropic Claude', accent: '#fb923c', tint: 'rgba(251, 146, 60, 0.12)' },
    deepseek: { label: 'DeepSeek', accent: '#22d3ee', tint: 'rgba(34, 211, 238, 0.12)' },
    groq: { label: 'Groq', accent: '#facc15', tint: 'rgba(250, 204, 21, 0.12)' },
    mistral: { label: 'Mistral AI', accent: '#f97316', tint: 'rgba(249, 115, 22, 0.12)' },
    nvidia: { label: 'NVIDIA NIM', accent: '#a3e635', tint: 'rgba(163, 230, 53, 0.12)' },
    openrouter: { label: 'OpenRouter', accent: '#a78bfa', tint: 'rgba(167, 139, 250, 0.12)' },
    cloudflare: { label: 'Cloudflare Workers AI', accent: '#fb923c', tint: 'rgba(251, 146, 60, 0.12)' },
    zhipu: { label: 'Z.AI (Zhipu GLM)', accent: '#38bdf8', tint: 'rgba(56, 189, 248, 0.12)' },
    requesty: { label: 'Requesty', accent: '#c084fc', tint: 'rgba(192, 132, 252, 0.12)' },
    ollama: { label: 'Ollama (Local)', accent: '#a1a1aa', tint: 'rgba(161, 161, 170, 0.14)' },
    ovhcloud: { label: 'OVHcloud AI', accent: '#60a5fa', tint: 'rgba(96, 165, 250, 0.12)' },
    scaleway: { label: 'Scaleway', accent: '#c084fc', tint: 'rgba(192, 132, 252, 0.12)' },
  };

  function getProviderIdentity(id, fallbackLabel) {
    const key = String(id || '').toLowerCase().trim();
    if (PROVIDER_IDENTITIES[key]) return PROVIDER_IDENTITIES[key];
    // Deterministic accessible fallback identity for any newly added provider
    const label = fallbackLabel || (id ? String(id) : 'CogniSphere Router');
    let hash = 0;
    for (let i = 0; i < key.length; i++) hash = ((hash << 5) - hash + key.charCodeAt(i)) | 0;
    const hue = Math.abs(hash) % 360;
    return {
      label,
      accent: key ? `hsl(${hue}, 68%, 68%)` : '#b8b8b8',
      tint: key ? `hsla(${hue}, 68%, 68%, 0.12)` : 'rgba(255,255,255,0.08)',
    };
  }

  function prettifyProviderName(id) {
    return getProviderIdentity(id).label;
  }

  // Smart user-respecting auto-scroll: only follows stream when user is near the bottom
  function installSmartScrollManager() {
    if (window.__csSmartScrollInstalled) return;
    window.__csSmartScrollInstalled = true;
    let userPinnedBottom = true;

    const getScrollEl = () => document.getElementById('cogniAiChatBody');
    const isNearBottom = (el, threshold = 150) => {
      if (!el) return true;
      return (el.scrollHeight - el.scrollTop - el.clientHeight) <= threshold;
    };

    const ensureJumpBtn = () => {
      let btn = document.getElementById('csJumpLatestBtn');
      if (!btn) {
        btn = document.createElement('button');
        btn.type = 'button';
        btn.id = 'csJumpLatestBtn';
        btn.className = 'cs-jump-latest-btn';
        btn.setAttribute('aria-label', 'Jump to latest message');
        btn.textContent = '↓ Jump to latest';
        btn.hidden = true;
        btn.addEventListener('click', () => {
          const el = getScrollEl();
          if (el) {
            userPinnedBottom = true;
            el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
          }
          btn.hidden = true;
        });
        document.body.appendChild(btn);
      }
      return btn;
    };

    const bindScrollListener = () => {
      const el = getScrollEl();
      if (!el || el.dataset.csScrollBound) return;
      el.dataset.csScrollBound = '1';
      el.addEventListener('scroll', () => {
        userPinnedBottom = isNearBottom(el, 140);
        const btn = document.getElementById('csJumpLatestBtn');
        if (btn && userPinnedBottom) btn.hidden = true;
      }, { passive: true });
    };

    window.cogniSmartScrollToBottom = (el, force = false) => {
      bindScrollListener();
      const target = el || getScrollEl();
      if (!target) return false;
      if (force || userPinnedBottom || isNearBottom(target, 160)) {
        target.scrollTop = target.scrollHeight;
        const btn = document.getElementById('csJumpLatestBtn');
        if (btn) btn.hidden = true;
        return true;
      }
      const btn = ensureJumpBtn();
      btn.hidden = false;
      return false;
    };

    window.cogniIsNearChatBottom = () => isNearBottom(getScrollEl(), 150);
    setTimeout(bindScrollListener, 400);
  }
  installSmartScrollManager();
  window.CogniProviderIdentities = {
    map: PROVIDER_IDENTITIES,
    get: getProviderIdentity,
  };

  const PHASE_LABELS = {
    understanding: 'Request Understanding',
    routing: 'AI Routing',
    files: 'File Processing',
    research: 'Research',
    diagram: 'Diagram Construction',
    response: 'Response',
  };
  const PHASE_ORDER = ['understanding', 'files', 'routing', 'research', 'diagram', 'response'];

  function upsertActivity(run, { eventId, activityId, phase, label, status, detail, ts }) {
    if (!run || !activityId) return false;
    if (eventId && run.seenEventIds.has(eventId)) return false;
    if (eventId) run.seenEventIds.add(eventId);

    const normStatus = (st) => {
      const s = String(st || '').toLowerCase();
      if (/^(completed|done|sent|ready|finished)$/.test(s)) return 'completed';
      if (/^(failed|error)$/.test(s)) return 'failed';
      if (/^(cancelled|canceled|aborted)$/.test(s)) return 'cancelled';
      if (/^(pending|queued|waiting)$/.test(s)) return 'pending';
      return 'running';
    };

    const nextStatus = normStatus(status);
    const existing = run.activities.get(activityId);
    if (existing) {
      // Prevent regressing a completed activity back to running on late duplicate events
      if (existing.status === 'completed' && nextStatus === 'running') return false;
      const unchanged = existing.status === nextStatus && existing.detail === String(detail || existing.detail) && existing.label === String(label || existing.label);
      if (unchanged) return false;
      existing.status = nextStatus;
      if (label) existing.label = String(label);
      if (detail) existing.detail = String(detail);
      existing.time = fmtTimeShort(ts || Date.now());
      return true;
    }

    run.activities.set(activityId, {
      activityId,
      phase: phase || 'understanding',
      label: String(label || activityId),
      status: nextStatus,
      detail: String(detail || ''),
      time: fmtTimeShort(ts || Date.now()),
    });
    return true;
  }

  function installRealActivityObserver() {
    if (window.__csFetchObserved || typeof window.fetch !== 'function') return;
    window.__csFetchObserved = true;
    const origFetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      const isChat = /\/api\/chat(?:\?|$)/i.test(url) && (!init || !init.method || String(init.method).toUpperCase() === 'POST');
      if (!isChat) return origFetch(input, init);

      let attCount = 0;
      try {
        const parsedBody = init && typeof init.body === 'string' ? JSON.parse(init.body) : null;
        if (parsedBody && Array.isArray(parsedBody.attachments)) attCount = parsedBody.attachments.length;
      } catch (e) { }

      const run = {
        id: 'act_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        startedAt: Date.now(),
        provider: '',
        model: '',
        status: 'Understanding your question…',
        state: 'active',
        latencyMs: 0,
        tokens: null,
        hasStreamedText: false,
        activities: new Map(),
        seenEventIds: new Set(),
        diagramNodes: 0,
        diagramEdges: 0,
      };
      upsertActivity(run, {
        activityId: 'understanding:req',
        phase: 'understanding',
        label: 'Understanding question',
        status: 'completed',
        detail: attCount > 0 ? `Received with ${attCount} attached file${attCount > 1 ? 's' : ''}` : 'Analyzing request',
        ts: run.startedAt,
      });
      if (attCount > 0) {
        upsertActivity(run, {
          activityId: 'files:attachments',
          phase: 'files',
          label: 'Processing files',
          status: 'running',
          detail: `${attCount} file${attCount > 1 ? 's' : ''} included`,
          ts: run.startedAt,
        });
      }
      realActivityRuns.push(run);
      if (realActivityRuns.length > 25) realActivityRuns.shift();
      activeActivityRun = run;

      try {
        const res = await origFetch(input, init);
        const ctype = String((res.headers && res.headers.get('content-type')) || '').toLowerCase();
        if (!res.ok) {
          run.state = 'failed';
          run.status = `HTTP ${res.status} error`;
          run.latencyMs = Date.now() - run.startedAt;
          upsertActivity(run, { activityId: 'routing:error', phase: 'routing', label: 'AI router', status: 'failed', detail: `Request failed (HTTP ${res.status})` });
          if (activeActivityRun === run) activeActivityRun = null;
          renderActivityBars();
          return res;
        }
        const clone = res.clone();
        if (ctype.includes('text/event-stream') && clone.body && typeof clone.body.getReader === 'function') {
          (async () => {
            try {
              const reader = clone.body.getReader();
              const dec = new TextDecoder();
              let buf = '';
              let dirty = false;
              const handleLine = (line) => {
                const tr = line.trim();
                if (!tr.startsWith('data:')) return;
                const payload = tr.slice(5).trim();
                if (!payload || payload === '[DONE]') return;
                try {
                  const obj = JSON.parse(payload);
                  if (obj.eventId && run.seenEventIds.has(obj.eventId)) return;

                  if (obj.type === 'response_start') {
                    run.status = 'Connecting…';
                    if (window.CogniProgressiveDiagram && typeof window.CogniProgressiveDiagram.beginTurn === 'function') {
                      window.CogniProgressiveDiagram.beginTurn(obj.requestId || '');
                    }
                    dirty = upsertActivity(run, { eventId: obj.eventId, activityId: 'routing:select', phase: 'routing', label: 'Selecting AI provider', status: 'running', detail: 'Choosing best available model', ts: obj.timestamp }) || dirty;
                  } else if (obj.type === 'provider_selected' || obj.type === 'provider') {
                    if (obj.provider) run.provider = obj.provider;
                    if (obj.model) run.model = obj.model;
                    const pName = prettifyProviderName(obj.provider || obj.label);
                    const pState = String(obj.state || obj.status || 'running').toLowerCase();
                    if (/completed/.test(pState)) {
                      dirty = upsertActivity(run, { eventId: obj.eventId, activityId: `provider:${obj.provider || 'primary'}`, phase: 'routing', label: pName, status: 'completed', detail: obj.model || obj.description || 'Connected', ts: obj.timestamp }) || dirty;
                    } else if (/failed/.test(pState)) {
                      dirty = upsertActivity(run, { eventId: obj.eventId, activityId: `provider:${obj.provider || 'primary'}`, phase: 'routing', label: pName, status: 'failed', detail: obj.description || 'Unavailable', ts: obj.timestamp }) || dirty;
                    } else if (/skipped/.test(pState)) {
                      dirty = upsertActivity(run, { eventId: obj.eventId, activityId: `provider:${obj.provider || 'primary'}`, phase: 'routing', label: pName, status: 'cancelled', detail: obj.description || 'Skipped', ts: obj.timestamp }) || dirty;
                    } else {
                      run.status = 'Connecting…';
                      dirty = upsertActivity(run, { eventId: obj.eventId, activityId: 'routing:select', phase: 'routing', label: 'Selecting AI provider', status: 'completed', detail: `Selected ${pName}`, ts: obj.timestamp }) || dirty;
                      dirty = upsertActivity(run, { activityId: `provider:${obj.provider || 'primary'}`, phase: 'routing', label: `Connecting to ${pName}`, status: 'running', detail: obj.model || 'Negotiating stream', ts: obj.timestamp }) || dirty;
                    }
                  } else if (obj.type === 'text_delta' || obj.type === 'token') {
                    // Never create a new row per token — immediately hide thinking dots on first text delta!
                    run.hasStreamedText = true;
                    if (window.UniversalActivityIndicator && typeof window.UniversalActivityIndicator.onFirstText === 'function') {
                      window.UniversalActivityIndicator.onFirstText(run.id);
                    }
                    if (run.state === 'active' && run.status !== 'Streaming response…') {
                      run.status = 'Streaming response…';
                      dirty = true;
                    }
                  } else if (obj.type === 'stage' && obj.description) {
                    const st = String(obj.stage || '').toLowerCase();
                    if (st === 'search' || st === 'research' || st === 'browsing') {
                      run.status = obj.description;
                      dirty = upsertActivity(run, { eventId: obj.eventId, activityId: `research:${st}`, phase: 'research', label: st === 'search' ? 'Searching the web' : 'Reviewing sources', status: obj.status || 'running', detail: obj.description, ts: obj.timestamp }) || dirty;
                    } else if (st === 'domain') {
                      dirty = upsertActivity(run, { eventId: obj.eventId, activityId: 'understanding:domain', phase: 'understanding', label: 'Identifying task type', status: obj.status || 'completed', detail: obj.description, ts: obj.timestamp }) || dirty;
                    }
                  } else if (obj.type === 'stream_reset') {
                    run.status = 'Switching provider…';
                    dirty = upsertActivity(run, { activityId: 'routing:failover', phase: 'routing', label: 'Switching provider', status: 'running', detail: 'Restarting stream cleanly on backup', ts: obj.timestamp }) || dirty;
                  } else if (obj.type === 'metadata') {
                    if (obj.provider) run.provider = obj.provider;
                    if (obj.model) run.model = obj.model;
                    if (obj.usage && typeof obj.usage.totalTokens === 'number') run.tokens = obj.usage.totalTokens;
                  } else if (obj.type === 'final' || obj.type === 'response_complete') {
                    if (obj.provider) run.provider = obj.provider;
                    if (obj.model) run.model = obj.model;
                    run.latencyMs = obj.latencyMs || (Date.now() - run.startedAt);
                    if (obj.usage && typeof obj.usage.totalTokens === 'number') run.tokens = obj.usage.totalTokens;
                    run.state = 'completed';
                    run.status = `Completed (${(run.latencyMs / 1000).toFixed(1)}s)`;
                    if (run.provider) {
                      upsertActivity(run, { activityId: `provider:${run.provider}`, phase: 'routing', label: `Connected to ${prettifyProviderName(run.provider)}`, status: 'completed', detail: run.model || 'Ready' });
                    }
                    if (attCount > 0) {
                      upsertActivity(run, { activityId: 'files:attachments', phase: 'files', label: 'Processing files', status: 'completed', detail: `${attCount} file${attCount > 1 ? 's' : ''} analyzed` });
                    }
                    dirty = upsertActivity(run, {
                      eventId: obj.eventId,
                      activityId: 'response:stream',
                      phase: 'response',
                      label: 'Response completed',
                      status: 'completed',
                      detail: `${run.latencyMs}ms${run.tokens ? ` · ${run.tokens} tokens` : ''}`,
                      ts: obj.timestamp,
                    }) || dirty;
                    if (activeActivityRun === run) activeActivityRun = null;
                  } else if (obj.type === 'error' && !obj.recoverable) {
                    run.state = 'failed';
                    run.status = obj.error || 'Failed';
                    run.latencyMs = Date.now() - run.startedAt;
                    dirty = upsertActivity(run, { eventId: obj.eventId, activityId: 'response:stream', phase: 'response', label: 'Generation failed', status: 'failed', detail: obj.error || 'Error', ts: obj.timestamp }) || dirty;
                    if (activeActivityRun === run) activeActivityRun = null;
                  } else if (obj.type === 'error' && obj.recoverable) {
                    run.status = 'Switching provider…';
                    dirty = upsertActivity(run, { eventId: obj.eventId, activityId: `provider:${obj.provider || 'primary'}`, phase: 'routing', label: prettifyProviderName(obj.provider || 'Provider'), status: 'failed', detail: 'Unavailable — trying backup', ts: obj.timestamp }) || dirty;
                  } else if (obj.type === 'research_event') {
                    dirty = upsertActivity(run, {
                      eventId: obj.eventId,
                      activityId: obj.activityId || 'research:step',
                      phase: 'research',
                      label: obj.displayMessage || obj.description || 'Researching…',
                      status: obj.status || 'running',
                      detail: obj.displayMessage || obj.description || '',
                      ts: obj.timestamp,
                    }) || dirty;
                  } else if (obj.type === 'research_sources' && Array.isArray(obj.verifiedSources)) {
                    run.verifiedSources = obj.verifiedSources;
                    run.browsingDisabled = Boolean(obj.browsingDisabled);
                    dirty = true;
                  } else if (obj.type === 'metadata' && Array.isArray(obj.verifiedSources)) {
                    run.verifiedSources = obj.verifiedSources;
                    run.unverifiedCitations = Array.isArray(obj.unverifiedCitations) ? obj.unverifiedCitations : [];
                    run.browsingDisabled = Boolean(obj.browsingDisabled);
                  } else if (obj.type && obj.type.startsWith('diagram_')) {
                    if (window.CogniProgressiveDiagram && typeof window.CogniProgressiveDiagram.handleEvent === 'function') {
                      window.CogniProgressiveDiagram.handleEvent(obj);
                    }
                    if (obj.type === 'diagram_node') run.diagramNodes++;
                    if (obj.type === 'diagram_edge') run.diagramEdges++;
                    // Diagram progress renders natively on its own Live Flowchart card (no redundant row inside .uai-feed)
                  }
                  if (dirty) {
                    dirty = false;
                    renderActivityBars();
                  }
                } catch (e) { }
              };
              while (true) {
                const { value, done } = await reader.read();
                if (done) break;
                buf += dec.decode(value, { stream: true });
                const parts = buf.split('\n');
                buf = parts.pop() || '';
                parts.forEach(handleLine);
              }
              if (buf) handleLine(buf);
            } catch (e) {
              if (activeActivityRun === run) activeActivityRun = null;
            }
          })();
        } else {
          clone.json().then((d) => {
            if (d && d.provider) run.provider = d.provider;
            if (d && d.model) run.model = d.model;
            run.latencyMs = Date.now() - run.startedAt;
            if (d && d.usage && typeof d.usage.totalTokens === 'number') run.tokens = d.usage.totalTokens;
            run.state = 'completed';
            run.status = `Completed (${(run.latencyMs / 1000).toFixed(1)}s)`;
            upsertActivity(run, { activityId: 'response:stream', phase: 'response', label: 'Response completed', status: 'completed', detail: `${run.model || 'model'} · ${run.latencyMs}ms`, ts: Date.now() });
            if (activeActivityRun === run) activeActivityRun = null;
            renderActivityBars();
          }).catch(() => { });
        }
        return res;
      } catch (err) {
        const isCancel = err && err.name === 'AbortError';
        run.state = isCancel ? 'cancelled' : 'failed';
        run.status = isCancel ? 'Cancelled' : 'Connection error';
        run.latencyMs = Date.now() - run.startedAt;
        upsertActivity(run, { activityId: 'response:stream', phase: 'response', label: isCancel ? 'Generation cancelled' : 'Connection error', status: isCancel ? 'cancelled' : 'failed', detail: isCancel ? 'Stopped by user' : 'Network interruption' });
        if (activeActivityRun === run) activeActivityRun = null;
        renderActivityBars();
        throw err;
      }
    };
  }

  function renderActivityBars() {
    const chatBody = document.getElementById('cogniAiChatBody');
    if (!chatBody || !realActivityRuns.length) return;
    const botMsgs = Array.from(chatBody.querySelectorAll('.cogni-msg.bot'));
    if (!botMsgs.length) return;

    const latestBot = botMsgs[botMsgs.length - 1];
    const latestRun = realActivityRuns[realActivityRuns.length - 1];
    if (latestBot && latestRun && !latestBot.dataset.csActivityId) {
      latestBot.dataset.csActivityId = latestRun.id;
    }

    const uai = window.UniversalActivityIndicator;
    botMsgs.forEach((msg) => {
      const aid = msg.dataset.csActivityId;
      if (!aid) return;
      const run = realActivityRuns.find((r) => r.id === aid);
      if (!run) return;
      // Remove any legacy card/button bars so ONLY clean progressive inline activity rows appear!
      msg.querySelectorAll('.cs-activity-bar').forEach((oldBar) => oldBar.remove());
      const bubble = msg.querySelector(':scope > .cogni-msg-bubble') || msg;
      if (!uai) return;

      if (run.hasStreamedText && typeof uai.onFirstText === 'function') {
        uai.onFirstText(run.id, bubble);
      } else if (!run.activities.size && run.state === 'active' && typeof uai.showThinking === 'function') {
        uai.showThinking(run.id, bubble);
      }

      // Forward ONLY real tool/external operations to the compact collapsible pill (no internal checklist!)
      for (const ev of run.activities.values()) {
        if (!['research', 'files', 'image_generation', 'image_analysis', 'media', 'database', 'api'].includes(ev.phase || '') && ev.status !== 'failed' && ev.status !== 'cancelled') {
          continue;
        }
        const displayMsg = ev.detail && !ev.label.toLowerCase().includes(ev.detail.toLowerCase())
          ? (ev.phase === 'research' || ev.phase === 'files' ? ev.detail : ev.label)
          : ev.label;
        uai.update({
          requestId: run.id,
          activityId: ev.activityId,
          operationType: ev.phase || 'text',
          status: ev.status,
          provider: ev.activityId.startsWith('provider:') ? ev.activityId.slice(9) : run.provider,
          model: run.model,
          displayMessage: displayMsg,
        }, bubble);
      }

      if (run.state === 'completed') {
        uai.completeAll(run.id);
        renderVerifiedSourcesSection(bubble, run);
      }
    });
  }

  function renderVerifiedSourcesSection(bubble, run) {
    if (!bubble || !run || !Array.isArray(run.verifiedSources) || !run.verifiedSources.length) return;
    // Never show premature/duplicate sources inside visual website reader responses or before answer body exists
    if (bubble.querySelector('.cvr-wrap, .cvr-sources-section, .cs-sources-section, .cogni-micro-sources')) return;
    const bodyText = String(bubble.textContent || '');
    if (bodyText.trim().length < 24) return;
    const urlHits = (bodyText.match(/https?:\/\/[^\s)>"'\]]+/gi) || []).length;
    const linkHits = bubble.querySelectorAll('a[href^="https://"], a[href^="http://"]').length;
    if (/\b(?:sources\s*(?:&|and)\s*references|references|verified\s+sources)\b/i.test(bodyText) && (linkHits >= 1 || urlHits >= 1)) {
      return;
    }
    const qStop = new Set(['what','are','the','latest','key','new','how','why','for','and','with','from','about','this','that','explain','tell','state','future','current','development','developments','update','updates','feature','features','model','models','ai','2024','2025','2026','2027']);
    const qWords = String((run && run.query) || '').toLowerCase().replace(/[^a-z0-9.\s-]+/g, ' ').split(/\s+/).filter((w) => w.length >= 3 && !qStop.has(w));
    const seen = new Set();
    const clean = run.verifiedSources.filter((s) => {
      if (!s || !/^https?:\/\//i.test(String(s.url || ''))) return false;
      try {
        const h = new URL(s.url).hostname.replace(/^www\./i, '').toLowerCase();
        if (!h || /^(?:localhost|127\.0\.0\.1|cognisphere)/i.test(h)) return false;
        if (qWords.length && /github\.com/i.test(h)) {
          const hay = `${s.title || ''} ${s.url || ''} ${s.snippet || ''}`.toLowerCase();
          if (!qWords.some((w) => hay.includes(w))) return false;
        }
        const key = s.url.replace(/#.*$/, '').replace(/\/+$/, '').toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      } catch { return false; }
    });
    if (!clean.length) return;
    const esc = (v) => String(v || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const sec = document.createElement('section');
    sec.className = 'cs-sources-section';
    sec.dataset.responseId = String(run.id || '');
    sec.setAttribute('aria-label', 'Sources and References');
    sec.innerHTML = `<h3 class="cs-sources-heading">Sources &amp; References</h3><ol class="cs-sources-list">${
      clean.map((s, idx) => {
        const citeNum = idx + 1;
        let host = '';
        try { host = new URL(s.url).hostname.replace(/^www\./i, ''); } catch { host = ''; }
        const label = s.title || host || s.url;
        return `<li class="cs-source-item" id="cs-src-${esc(run.id || 'r')}-${citeNum}" data-cite-id="${citeNum}">` +
          `<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer" class="cs-source-link">${esc(label)}</a>` +
          (host && !label.toLowerCase().includes(host.toLowerCase()) ? ` <span class="cs-source-host-plain">— ${esc(host)}</span>` : '') +
          `</li>`;
      }).join('')
    }</ol>`;
    // Bind any inline citation links [n] matching a verified source URL to highlight its source card
    const bodyRoot = bubble.querySelector('.cogni-main-body-copy');
    if (bodyRoot) {
      bodyRoot.querySelectorAll('a[href^="http"]').forEach((a) => {
        const matchIdx = clean.findIndex((s) => s.url.replace(/#.*$/, '').replace(/\/+$/, '').toLowerCase() === a.href.replace(/#.*$/, '').replace(/\/+$/, '').toLowerCase());
        if (matchIdx >= 0 && /^\[?\d+\]?$/.test(String(a.textContent || '').trim())) {
          a.classList.add('cs-inline-cite');
          a.title = `Source [${matchIdx + 1}]: ${clean[matchIdx].title || clean[matchIdx].url}`;
        }
      });
    }
    const actionsBar = bubble.querySelector('.cogni-bot-actions-bar');
    if (actionsBar && actionsBar.parentNode === bubble) bubble.insertBefore(sec, actionsBar);
    else bubble.appendChild(sec);
  }

  const WRITING_META_HEADING_RE = /^(?:sources(?:\s*(?:&|and)\s*references)?|references|citations|related\s+questions|suggested\s+follow-?ups?|follow-?up\s+questions|further\s+reading|next\s+steps?\s*&\s*sources)\s*:?\s*$/i;
  const WRITING_PENCIL_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>';
  const WRITING_COPY_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
  const WRITING_EXPAND_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>';

  function getWritingBodyEl(bubble) {
    if (!bubble) return null;
    const direct = bubble.querySelector('.cogni-main-body-copy');
    if (direct) return direct;
    return null;
  }

  function isMetaHeadingNode(node) {
    if (!node || node.nodeType !== 1) return false;
    const tag = node.tagName;
    if (!/^H[1-6]$|^P$|^DIV$|^STRONG$|^B$/.test(tag)) return false;
    const txt = (node.innerText || node.textContent || '').replace(/[#*_`]/g, '').trim();
    if (!txt || txt.length > 64) return false;
    if (tag === 'DIV' && node.children.length > 2) return false;
    return WRITING_META_HEADING_RE.test(txt);
  }

  function measureContentSignals(userText, bodyEl) {
    const q = String(userText || '').trim();
    if (!bodyEl) return null;
    const clone = bodyEl.cloneNode(true);
    // Strip trailing sources/references/related sections so metadata never inflates length
    const kids = Array.from(clone.children);
    for (let i = 0; i < kids.length; i++) {
      if (isMetaHeadingNode(kids[i])) {
        for (let k = i; k < kids.length; k++) kids[k].remove();
        break;
      }
    }
    const fullText = (clone.innerText || clone.textContent || '').replace(/\s+/g, ' ').trim();
    const totalChars = fullText.length;
    if (!totalChars) return null;

    // Count real content words (strip trailing sources/follow-ups so metadata never inflates length)
    let codeChars = 0;
    clone.querySelectorAll('.cogni-micro-sources, .cogni-ref-links, .cogni-deep-audit, .cogni-followup-block, .cogni-followup-wrap, .cogni-followup-section, .cogni-followup-row, .cogni-followup-chip, .cogni-next-actions, [class*="followup"], [class*="next-action"]').forEach((node) => {
      node.remove();
    });
    clone.querySelectorAll('pre, .cogni-code-card, .cogni-copy-card').forEach((node) => {
      codeChars += ((node.innerText || node.textContent || '').length);
    });
    const proseText = (clone.innerText || clone.textContent || '').replace(/\s+/g, ' ').trim();
    const words = proseText ? proseText.split(/\s+/).filter(Boolean).length : 0;
    const hasRichStructure = Boolean(bodyEl.querySelector('table, .cogni-table-card, pre, .cogni-code-card, .katex-display, mjx-container'));

    let headings = bodyEl.querySelectorAll('h1, h2, h3, h4').length;
    if (headings < 2) {
      // CogniSphere Markdown renderer sometimes renders headings as bold div/p lines
      const headingLikes = Array.from(clone.querySelectorAll('div, p')).filter((el) => {
        if (el.querySelector('p, div, ul, ol, table')) return false;
        const t = (el.innerText || el.textContent || '').trim();
        if (!t || t.length > 90 || t.length < 4) return false;
        const fw = (el.getAttribute('style') || '');
        const hasBoldTag = el.children.length === 1 && (el.children[0].tagName === 'STRONG' || el.children[0].tagName === 'B');
        return (/font-weight\s*:\s*(?:700|600|bold)/i.test(fw) || hasBoldTag) && !/[.!?]$/.test(t);
      });
      headings = Math.max(headings, headingLikes.length);
    }

    const listItems = clone.querySelectorAll('li').length;
    const paragraphs = Array.from(clone.querySelectorAll('p, div')).filter((el) => {
      if (el.children.length > 3 || el.querySelector('div, ul, ol, table, pre')) return false;
      const t = (el.innerText || el.textContent || '').trim();
      return t.length >= 65 && !WRITING_META_HEADING_RE.test(t);
    }).length;
    const numberedSteps = (proseText.match(/(?:^|\s)\d+[.)]\s+[A-Z]/g) || []).length;
    const codeRatio = totalChars > 0 ? (codeChars / totalChars) : 0;

    return {
      q,
      proseText,
      totalChars,
      words,
      headings,
      listItems: Math.max(listItems, numberedSteps),
      paragraphs,
      codeRatio,
      hasRichStructure
    };
  }

  function isStandaloneWritingArtifactPrompt(userText, bodyEl) {
    if (bodyEl && bodyEl.querySelector('.cogni-copy-card.is-prompt, [data-copy-type="prompt"]')) {
      return true;
    }
    const q = String(userText || '').trim();
    if (!q) return false;

    // Exclude questions asking to explain/teach/define/compare/code (even if they mention "prompt", "email", or "write")
    if (/\b(?:write|create|generate|give|make)\s+(?:a\s+|an\s+|me\s+)?(?:c|c\+\+|java|python|js|javascript|ts|typescript|html|css|sql|bash|go|rust|code|program|script\s+(?:in|for\s+node|for\s+python)|function|algorithm|query|regex)\b/i.test(q)) {
      if (!/\bprompt\b/i.test(q)) return false;
    }
    if (/^\s*(?:what\s+is|what\s+are|how\s+does|how\s+do|why\s+does|why\s+is|explain|define|describe|compare|difference\s+between|tell\s+me\s+about)\b/i.test(q) && !/\b(?:prompt|e-?mail|letter|draft|rewrite|compose)\b/i.test(q)) {
      return false;
    }
    if (/^\s*(?:what\s+is|what\s+are|how\s+does|how\s+do|explain|define)\s+(?:an?\s+|the\s+)?(?:e-?mail|prompt|letter|essay|article|blog|resume|cover\s+letter)\b/i.test(q)) {
      return false;
    }

    // Explicit AI-generated prompt requests (image prompt, video prompt, Midjourney prompt, system prompt, etc.)
    if (/\b(?:prompt|prompts)\b/i.test(q) && /\b(?:write|create|generate|give|make|craft|build|design|enhance|improve|rewrite|draft|need|for\s+me|ai\s+prompt|image\s+prompt|video\s+prompt|photo\s+prompt|midjourney|chatgpt\s+prompt|system\s+prompt|detailed\s+prompt)\b/i.test(q)) {
      return true;
    }

    // Explicit email, letter, application, draft, message, speech, rewrite/polish & standalone written documents
    if (/\b(?:e-?mail|cover\s+letter|application\s+letter|leave\s+letter|resignation\s+letter|formal\s+letter|informal\s+letter|thank[\s-]you\s+note|invitation\s+letter|offer\s+letter|reference\s+letter|apology\s+letter)\b/i.test(q)) {
      return true;
    }
    if (/\b(?:draft|compose|rewrite|rephrase|proofread|polish)\b/i.test(q)) {
      return true;
    }
    if (/\b(?:write|generate|create)\s+(?:(?:me|us)\s+)?(?:(?:a|an|the|my|this)\s+)?(?:(?:short|long|formal|informal|professional|polite|friendly|detailed|brief|quick|simple|creative|persuasive|concise|compelling|sample|cold|follow-?up|sick\s+leave|leave|resignation|apology|welcome|thank[\s-]you)\s+){0,2}(?:e-?mail|mail|letter|application|message|reply|note|notice|invitation|speech|essay|article|blog(?:\s+post)?|story|poem|caption|tweet|post|linkedin\s+post|bio|proposal|resume|cv|memo|press\s+release|apology|announcement|script|paragraph|draft)\b/i.test(q)) {
      return true;
    }

    return false;
  }

  function shouldUseWritingCard(userText, bodyEl) {
    const s = measureContentSignals(userText, bodyEl);
    if (!s) return false;
    if (/verification status:\s*live verification/i.test(s.proseText)) return false;

    // #303030 Writing Card appears ONLY for AI-generated prompts, emails, letters, drafts & standalone written artifacts.
    // All explanations, tutorials, comparisons, tables, formulas, Q&A stay flat on plain #000000.
    return isStandaloneWritingArtifactPrompt(userText, bodyEl);
  }

  // Strictly detach ONLY metadata (sources, citations, follow-ups, research audits) outside the Writing Card.
  // Content (headings, paragraphs, lists, tables, math & syntax-highlighted code) stays seamlessly inside!
  const NON_PLAIN_SELECTOR = '.cogni-micro-sources, .cogni-ref-links, .cogni-deep-audit, .cogni-followup-block, .cogni-followup-wrap, .cogni-followup-section, .cogni-followup-row, .cogni-followup-chip, .cogni-next-actions, [class*="followup"], [class*="next-action"]';

  function ensureDetachedMetaContainer(card) {
    let detached = card.nextElementSibling;
    if (!detached || !detached.classList.contains('cs-writing-detached-meta')) {
      detached = document.createElement('div');
      detached.className = 'cs-writing-detached-meta';
      card.parentNode.insertBefore(detached, card.nextSibling);
    }
    return detached;
  }

  function detachTrailingMetaFromWritingBody(bodyEl, card) {
    if (!bodyEl || !card || !card.parentNode) return;

    // 1. Collect top-level non-plain blocks (code, tables, sources, follow-ups, math) OUTSIDE the card
    const nonPlainNodes = [];
    Array.from(bodyEl.querySelectorAll(NON_PLAIN_SELECTOR)).forEach((el) => {
      if (!bodyEl.contains(el)) return;
      // Only take outermost matching nodes (avoid pulling nested child twice)
      let p = el.parentElement;
      while (p && p !== bodyEl) {
        if (p.matches && p.matches(NON_PLAIN_SELECTOR)) return;
        p = p.parentElement;
      }
      nonPlainNodes.push(el);
    });

    // 2. Also split trailing meta headings (Sources / References / Related / Follow-ups)
    const kids = Array.from(bodyEl.children);
    let splitIdx = -1;
    for (let i = 0; i < kids.length; i++) {
      const el = kids[i];
      if (isMetaHeadingNode(el) && i >= Math.max(1, Math.floor(kids.length * 0.35))) {
        splitIdx = i;
        break;
      }
    }

    if (!nonPlainNodes.length && splitIdx === -1) return;

    const detached = ensureDetachedMetaContainer(card);
    nonPlainNodes.forEach((node) => {
      if (node && node.parentNode && bodyEl.contains(node)) {
        detached.appendChild(node);
      }
    });
    if (splitIdx !== -1) {
      for (let k = splitIdx; k < kids.length; k++) {
        if (kids[k] && bodyEl.contains(kids[k])) {
          detached.appendChild(kids[k]);
        }
      }
    }
  }

  function reattachDetachedMeta(bodyEl, card) {
    if (!bodyEl || !card) return;
    const next = card.nextElementSibling;
    if (next && next.classList.contains('cs-writing-detached-meta')) {
      while (next.firstChild) {
        bodyEl.appendChild(next.firstChild);
      }
      next.remove();
    }
  }

  function getWritingCardCleanText(bodyEl) {
    if (!bodyEl) return '';
    const clone = bodyEl.cloneNode(true);
    clone.querySelectorAll('.cs-doc-toolbar, .cogni-bot-actions-bar, .cogni-copy-raw-src, .cogni-copy-card-header, ' + NON_PLAIN_SELECTOR).forEach((el) => el.remove());
    return (clone.innerText || clone.textContent || '')
      .replace(/\s+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function getWritingCardCleanHtml(bodyEl) {
    if (!bodyEl) return '';
    const clone = bodyEl.cloneNode(true);
    clone.querySelectorAll('.cs-doc-toolbar, .cogni-bot-actions-bar, .cogni-copy-raw-src, ' + NON_PLAIN_SELECTOR).forEach((el) => el.remove());
    return clone.innerHTML;
  }

  function buildWritingToolbarInnerHtml(label, opts) {
    const isContinuation = Boolean(opts && opts.continuation);
    if (isContinuation) {
      return `
        <div class="cs-doc-tools cs-doc-tools-corner">
          <button type="button" class="cs-doc-icon-btn" data-doc-act="copy" title="Copy section" aria-label="Copy section">
            ${WRITING_COPY_SVG}
          </button>
        </div>
      `;
    }
    return `
      <span class="cs-doc-type">${WRITING_PENCIL_SVG}<span>${escapeHtml(label)}</span></span>
      <div class="cs-doc-tools">
        <button type="button" class="cs-doc-icon-btn" data-doc-act="copy" title="Copy" aria-label="Copy">
          ${WRITING_COPY_SVG}
        </button>
        <button type="button" class="cs-doc-icon-btn" data-doc-act="expand" title="Expand" aria-label="Expand">
          ${WRITING_EXPAND_SVG}
        </button>
      </div>
    `;
  }

  function openExpandedWritingView(label, bodyHtml, plainText) {
    const existing = document.getElementById('csWritingExpandBackdrop');
    if (existing) existing.remove();
    const bd = document.createElement('div');
    bd.id = 'csWritingExpandBackdrop';
    bd.className = 'cs-writing-expand-backdrop';
    bd.setAttribute('role', 'dialog');
    bd.setAttribute('aria-modal', 'true');
    bd.setAttribute('aria-label', label);
    bd.innerHTML = `
      <div class="cs-writing-expand-sheet">
        <div class="cs-doc-toolbar cs-writing-expand-toolbar">
          <span class="cs-doc-type">${WRITING_PENCIL_SVG}<span>${escapeHtml(label)}</span></span>
          <div class="cs-doc-tools">
            <button type="button" class="cs-doc-icon-btn" data-exp-act="copy" title="Copy" aria-label="Copy">
              ${WRITING_COPY_SVG}
            </button>
            <button type="button" class="cs-doc-icon-btn" data-exp-act="close" title="Close" aria-label="Close">
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          </div>
        </div>
        <div class="cs-writing-expand-body cs-writing-card-body">${bodyHtml}</div>
      </div>
    `;
    const onEsc = (e) => {
      if (e.key === 'Escape') closeExp();
    };
    const closeExp = () => {
      bd.remove();
      document.removeEventListener('keydown', onEsc);
    };
    bd.addEventListener('click', (e) => { if (e.target === bd) closeExp(); });
    bd.querySelector('[data-exp-act="close"]').addEventListener('click', closeExp);
    bd.querySelector('[data-exp-act="copy"]').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(plainText);
        showToast('Copied');
      } catch (err) {
        showToast('Copy failed');
      }
    });
    document.addEventListener('keydown', onEsc);
    document.body.appendChild(bd);
  }

  function detachTrailingMetaFromNode(bodyEl, anchorNode) {
    if (!bodyEl || !anchorNode || !anchorNode.parentNode) return;

    const nonPlainNodes = [];
    Array.from(bodyEl.querySelectorAll(NON_PLAIN_SELECTOR)).forEach((el) => {
      if (!bodyEl.contains(el)) return;
      let p = el.parentElement;
      while (p && p !== bodyEl) {
        if (p.matches && p.matches(NON_PLAIN_SELECTOR)) return;
        p = p.parentElement;
      }
      nonPlainNodes.push(el);
    });

    const kids = Array.from(bodyEl.children);
    let splitIdx = -1;
    for (let i = 0; i < kids.length; i++) {
      const el = kids[i];
      if (isMetaHeadingNode(el) && i >= Math.max(1, Math.floor(kids.length * 0.35))) {
        splitIdx = i;
        break;
      }
    }

    if (!nonPlainNodes.length && splitIdx === -1) return;

    const detached = ensureDetachedMetaContainer(anchorNode);
    nonPlainNodes.forEach((node) => {
      if (node && node.parentNode && bodyEl.contains(node)) {
        detached.appendChild(node);
      }
    });
    if (splitIdx !== -1) {
      for (let k = splitIdx; k < kids.length; k++) {
        if (kids[k] && bodyEl.contains(kids[k])) {
          detached.appendChild(kids[k]);
        }
      }
    }
  }

  function wrapBodyInWritingCard(msg, bubble, bodyEl) {
    // Clean any legacy bubble-level card wrapper so sources/follow-ups/footer stay strictly outside
    bubble.classList.remove('cs-doc-card');
    delete bubble.dataset.docKind;
    bubble.querySelector(':scope > .cs-doc-toolbar')?.remove();

    const existingStream = bubble.querySelector('.cs-wce-stream-layout');
    if (existingStream) {
      msg.classList.add('has-writing-card', 'has-wce-stream');
      return existingStream;
    }

    let card = bodyEl.closest('.cs-writing-card');
    if (card && bubble.contains(card)) {
      msg.classList.add('has-writing-card');
      detachTrailingMetaFromWritingBody(bodyEl, card);
      return card;
    }

    // 1. Detach trailing sources/citations/follow-ups OUTSIDE before partitioning blocks
    const anchor = document.createComment('cs-wce-anchor');
    bodyEl.parentNode.insertBefore(anchor, bodyEl);
    detachTrailingMetaFromNode(bodyEl, bodyEl);

    // 2. Mount typed independent blocks (heading/text/list/quote/code/output/math/table/diagram/chart/image)
    const engine = window.CogniWritingCardEngine;
    let blocks = [];
    if (engine && typeof engine.mountIndependentBlocks === 'function') {
      blocks = engine.mountIndependentBlocks(bodyEl);
    }

    const hasStandalone = Boolean(
      engine &&
      typeof engine.isStandaloneCardType === 'function' &&
      blocks.some((blk) => engine.isStandaloneCardType(blk.dataset?.blockType))
    );

    // 3A. Prose-only response -> single clean #303030 Writing Card
    if (!hasStandalone || !engine || typeof engine.partitionStreamRuns !== 'function') {
      card = document.createElement('div');
      card.className = 'cs-writing-card';
      card.dataset.csWritingCard = '1';

      const tb = document.createElement('div');
      tb.className = 'cs-doc-toolbar';
      tb.innerHTML = buildWritingToolbarInnerHtml('Writing');

      const inner = document.createElement('div');
      inner.className = 'cs-writing-card-body';

      anchor.parentNode.insertBefore(card, anchor);
      anchor.remove();
      inner.appendChild(bodyEl);
      card.appendChild(tb);
      card.appendChild(inner);

      msg.classList.add('has-writing-card');
      msg.classList.remove('has-wce-stream');
      return card;
    }

    // 3B. Mixed response -> top-level transparent stream directly on #000000:
    //     - Consecutive raw prose runs -> clean #303030 Writing Card(s)
    //     - Standalone rich cards (code, output, math, table, diagram, chart, image) -> directly on #000000
    const stream = document.createElement('div');
    stream.className = 'cs-wce-stream-layout';
    stream.dataset.csWceStream = '1';

    const LARGE_PROSE_WORDS = 120;
    const runs = engine.partitionStreamRuns(blocks);
    let proseCardCount = 0;

    runs.forEach((run) => {
      if (run.kind === 'standalone') {
        stream.appendChild(run.block);
      } else if (run.kind === 'label') {
        const hasText = run.blocks.some((b) => String(b.textContent || '').replace(/\u00a0/g, ' ').trim().length > 0);
        if (!hasText) return;
        const lblWrap = document.createElement('div');
        lblWrap.className = 'cs-wce-section-label';
        run.blocks.forEach((b) => lblWrap.appendChild(b));
        stream.appendChild(lblWrap);
      } else {
        const joinedText = run.blocks
          .map((b) => String(b.textContent || '').replace(/\u00a0/g, ' ').trim())
          .filter(Boolean)
          .join(' ');
        const hasMedia = run.blocks.some((b) =>
          Boolean(b.querySelector && b.querySelector('img, svg, canvas, table, .katex, .katex-display, iframe, video, audio'))
        );
        if (!joinedText && !hasMedia) return;

        const runWords = joinedText ? joinedText.split(/\s+/).filter(Boolean).length : 0;

        // Only LARGE prose sections get a #303030 Writing Card; short prose stays flat on plain #000000
        if (runWords < LARGE_PROSE_WORDS) {
          const plainWrap = document.createElement('div');
          plainWrap.className = 'cs-wce-plain-section cs-wce-blocks-root';
          run.blocks.forEach((b) => plainWrap.appendChild(b));
          stream.appendChild(plainWrap);
          return;
        }

        const isFirst = proseCardCount === 0;
        proseCardCount += 1;

        const segCard = document.createElement('div');
        segCard.className = isFirst ? 'cs-writing-card' : 'cs-writing-card is-continuation';
        segCard.dataset.csWritingCard = '1';

        const tb = document.createElement('div');
        tb.className = isFirst ? 'cs-doc-toolbar' : 'cs-doc-toolbar is-continuation';
        tb.innerHTML = buildWritingToolbarInnerHtml('Writing', { continuation: !isFirst });

        const inner = document.createElement('div');
        inner.className = 'cs-writing-card-body cs-wce-blocks-root';
        run.blocks.forEach((b) => inner.appendChild(b));

        segCard.appendChild(tb);
        segCard.appendChild(inner);
        stream.appendChild(segCard);
      }
    });

    anchor.parentNode.insertBefore(stream, anchor);
    anchor.remove();
    bodyEl.remove();

    msg.classList.add('has-writing-card', 'has-wce-stream');
    return stream;
  }

  function unwrapWritingCard(msg, bubble) {
    bubble.classList.remove('cs-doc-card');
    delete bubble.dataset.docKind;
    bubble.querySelector(':scope > .cs-doc-toolbar')?.remove();

    bubble.querySelectorAll('.cs-wce-stream-layout').forEach((stream) => {
      const restored = document.createElement('div');
      restored.className = 'cogni-main-body-copy';
      const blocks = Array.from(stream.querySelectorAll('.cs-wce-block'))
        .sort((a, b) => Number(a.dataset.blockIndex || 0) - Number(b.dataset.blockIndex || 0));
      blocks.forEach((b) => restored.appendChild(b));
      stream.parentNode.insertBefore(restored, stream);
      reattachDetachedMeta(restored, restored);
      stream.remove();
    });

    bubble.querySelectorAll('.cs-writing-card').forEach((card) => {
      const bodyEl = card.querySelector('.cogni-main-body-copy') || card.querySelector('.cs-writing-card-body');
      if (bodyEl && card.parentNode) {
        reattachDetachedMeta(bodyEl, card);
        card.parentNode.insertBefore(bodyEl, card);
      }
      card.remove();
    });
    msg.classList.remove('has-writing-card', 'has-wce-stream', 'has-doc-card');
  }

  function enhanceDocumentCards() {
    const chatBody = document.getElementById('cogniAiChatBody');
    if (!chatBody) return;
    const allMsgs = Array.from(chatBody.querySelectorAll('.cogni-msg'));
    allMsgs.forEach((msg, idx) => {
      if (!msg.classList.contains('bot')) return;
      const bubble = msg.querySelector('.cogni-msg-bubble');
      if (!bubble) return;

      // Always remove legacy bubble-level card so metadata is NEVER boxed inside Writing Card
      bubble.classList.remove('cs-doc-card');
      delete bubble.dataset.docKind;
      bubble.querySelector(':scope > .cs-doc-toolbar')?.remove();

      // Keep Writing Cards always expanded inline (never collapsed); header Expand opens fullscreen view
      bubble.querySelectorAll('.cs-writing-card .cogni-copy-card.is-collapsible').forEach((cc) => {
        cc.classList.remove('is-collapsible');
        cc.classList.add('is-expanded');
      });

      // Already partitioned into independent top-level stream layout — keep intact
      if (bubble.querySelector('.cs-wce-stream-layout')) {
        msg.classList.add('has-writing-card', 'has-wce-stream');
        return;
      }

      const bodyEl = getWritingBodyEl(bubble);
      if (!bodyEl) {
        msg.classList.remove('has-writing-card', 'has-wce-stream', 'has-doc-card');
        return;
      }

      // Prevent mid-stream Writing Card flicker: wait until message finishes (footer added)
      const isComplete = Boolean(bubble.querySelector('.cogni-bot-actions-bar'));
      if (!isComplete) return;

      let userText = '';
      for (let j = idx - 1; j >= 0; j--) {
        if (allMsgs[j].classList.contains('user')) {
          userText = (allMsgs[j].querySelector('.cogni-msg-bubble')?.innerText || '').trim();
          break;
        }
      }

      if (!shouldUseWritingCard(userText, bodyEl)) {
        unwrapWritingCard(msg, bubble);
        return;
      }

      wrapBodyInWritingCard(msg, bubble, bodyEl);
    });

    if (window.CogniWritingCardEngine && typeof window.CogniWritingCardEngine.enhanceAll === 'function') {
      window.CogniWritingCardEngine.enhanceAll(chatBody);
    }

    // Single capture-phase delegate handles icon-only Copy & Expand cleanly across streaming DOM swaps
    if (!chatBody.dataset.csDocDelegated) {
      chatBody.dataset.csDocDelegated = '1';
      chatBody.addEventListener('click', async (e) => {
        const btn = e.target.closest('.cs-writing-card [data-doc-act]');
        if (!btn) return;
        const card = btn.closest('.cs-writing-card');
        const targetEl = card && (card.querySelector('.cogni-main-body-copy') || card.querySelector('.cs-writing-card-body'));
        if (!card || !targetEl) return;
        e.stopPropagation();
        const act = btn.getAttribute('data-doc-act');
        if (act === 'copy') {
          try {
            await navigator.clipboard.writeText(getWritingCardCleanText(targetEl));
            showToast('Copied');
          } catch (err) {
            showToast('Copy failed');
          }
        } else if (act === 'expand') {
          const streamRoot = card.closest('.cs-wce-stream-layout');
          const expandSource = streamRoot || targetEl;
          const expHtml = streamRoot
            ? `<div class="cs-wce-stream-layout">${getWritingCardCleanHtml(streamRoot)}</div>`
            : getWritingCardCleanHtml(expandSource);
          openExpandedWritingView('Writing', expHtml, getWritingCardCleanText(expandSource));
        }
      }, true);
    }
  }

  function dismissMobileKeyboard() {
    if (window.innerWidth > 860) return;
    const ta = document.getElementById('csMultilineTextarea');
    const inp = document.getElementById('askCognispherePillInput');
    if (ta && document.activeElement === ta) ta.blur();
    if (inp && document.activeElement === inp) inp.blur();
    if (document.activeElement && /^(INPUT|TEXTAREA)$/i.test(document.activeElement.tagName || '')) {
      document.activeElement.blur();
    }
    document.body.classList.remove('cs-kb-open');
    setTimeout(() => {
      if (window.scrollY !== 0) window.scrollTo(0, 0);
    }, 60);
  }

  function installMobileKeyboardManager() {
    if (window.__csMobileKbInstalled) return;
    window.__csMobileKbInstalled = true;
    const root = document.documentElement;
    let baselineH = window.innerHeight || 0;

    const syncViewport = () => {
      if (window.innerWidth > 860) {
        root.style.removeProperty('--cs-vv-h');
        root.style.removeProperty('--cs-vv-top');
        document.body.classList.remove('cs-kb-open');
        return;
      }
      const vv = window.visualViewport;
      const vh = vv ? Math.round(vv.height) : window.innerHeight;
      const vTop = vv ? Math.max(0, Math.round(vv.offsetTop)) : 0;
      if (!vv || vh > baselineH) baselineH = vh;
      const activeTag = document.activeElement && document.activeElement.tagName;
      const inputFocused = activeTag === 'TEXTAREA' || activeTag === 'INPUT';
      const kbShrunk = (baselineH - vh) >= 110;
      const kbOpen = kbShrunk || (inputFocused && window.innerWidth <= 860);

      root.style.setProperty('--cs-vv-h', `${vh}px`);
      root.style.setProperty('--cs-vv-top', `${vTop}px`);
      document.body.classList.toggle('cs-kb-open', kbOpen);

      if (kbOpen) {
        if (window.scrollY !== 0) window.scrollTo(0, 0);
        const cb = document.getElementById('cogniAiChatBody');
        if (cb && (cb.scrollHeight - cb.scrollTop - cb.clientHeight) < 180) {
          cb.scrollTop = cb.scrollHeight;
        }
      }
    };

    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', syncViewport, { passive: true });
      window.visualViewport.addEventListener('scroll', syncViewport, { passive: true });
    }
    window.addEventListener('resize', () => {
      if (window.innerWidth > 860 || window.innerHeight > baselineH) baselineH = window.innerHeight;
      syncViewport();
    }, { passive: true });
    window.addEventListener('orientationchange', () => {
      setTimeout(() => { baselineH = window.innerHeight; syncViewport(); }, 250);
    }, { passive: true });
    document.addEventListener('focusin', (e) => {
      if (e.target && (e.target.id === 'csMultilineTextarea' || e.target.id === 'askCognispherePillInput')) {
        setTimeout(syncViewport, 80);
        setTimeout(syncViewport, 280);
      }
    });
    document.addEventListener('focusout', (e) => {
      if (e.target && (e.target.id === 'csMultilineTextarea' || e.target.id === 'askCognispherePillInput')) {
        setTimeout(syncViewport, 120);
      }
    });
    syncViewport();
  }

  // Boot cleanly (loop-proof — NO aggressive MutationObserver)
  installRealActivityObserver();
  applySettings(loadSettings());
  installGlobalGuards();
  installMobileKeyboardManager();
  bindWorkspaceEvents();
  initDragAndDrop();
  initArtifactResizer();

  let mountRetries = 0;
  function replaceLegacyChatImagesWithLinks() {
    const chatBody = document.getElementById('cogniAiChatBody');
    if (!chatBody) return;
    chatBody.querySelectorAll('.cogni-visual-img-card').forEach((card) => {
      const url = (card.getAttribute('data-full-src') || card.getAttribute('data-source-url') || card.querySelector('img')?.src || '').trim();
      const caption = (card.getAttribute('data-caption') || card.getAttribute('title') || 'View image').trim();
      if (/^https?:\/\//i.test(url)) {
        const row = document.createElement('div');
        row.style.cssText = 'margin:4px 0;font-size:13px;';
        const a = document.createElement('a');
        a.href = url;
        a.rel = 'noopener noreferrer';
        a.style.cssText = 'color:#38bdf8;text-decoration:underline;';
        a.textContent = `View image: ${caption} ↗`;
        row.appendChild(a);
        card.replaceWith(row);
      } else {
        card.remove();
      }
    });
    // Also clean empty legacy carousels
    chatBody.querySelectorAll('.cogni-visual-carousel').forEach((car) => {
      if (!car.children.length) car.remove();
    });
  }

  function ensureMounted() {
    lockCloseApi();
    enhanceMountedUI();
    renderSidebarHistory();
    enhanceCodeCards();
    enhanceDocumentCards();
    renderActivityBars();
    ensureLightboxFullPage();
    ensureExternalLinksOpenInNewTab();
    bindScrollPersistence();
    restoreLastViewState();
    syncHeaderChatTitle();
    replaceLegacyChatImagesWithLinks();
    syncExternalTabState();
    syncStopButton();
    const ready = Boolean(
      document.getElementById('askCognispherePillDropdown') &&
      document.getElementById('csStarterGrid') &&
      document.getElementById('csVoiceBtn') &&
      document.getElementById('csOpenWorkspaceBtn')
    );
    if (!ready && mountRetries < 25) {
      mountRetries++;
      setTimeout(ensureMounted, 150);
    }
  }

  window.addEventListener('DOMContentLoaded', () => {
    ensureMounted();
    checkBackendHealth();
  });

  window.addEventListener('load', ensureMounted);
  window.addEventListener('storage', (e) => {
    if (e.key === CHAT_SESSIONS_KEY || e.key === META_KEY) renderSidebarHistory(true);
  });

  function scrubPortfolioUiLabels() {
    const menuTitle = document.getElementById('cogniMenuChatTitle');
    if (menuTitle && /portfolio/i.test(menuTitle.textContent || '')) {
      menuTitle.textContent = 'CogniSphere AI';
    }
    const menuMeta = document.getElementById('cogniMenuChatMeta');
    if (menuMeta && /abhiram reddy portfolio/i.test(menuMeta.textContent || '')) {
      menuMeta.textContent = menuMeta.textContent.replace(/abhiram reddy portfolio/gi, 'Workspace Ready');
    }
    const headerChat = document.getElementById('cogniHeaderChatName');
    if (headerChat && /portfolio/i.test(headerChat.textContent || '')) {
      headerChat.textContent = 'CogniSphere AI';
    }
  }

  window.addEventListener('beforeunload', saveCurrentViewState);
  window.addEventListener('pagehide', saveCurrentViewState);

  document.addEventListener('click', () => {
    setTimeout(() => {
      syncExternalTabState();
      renderSidebarHistory();
      enhanceCodeCards();
      enhanceDocumentCards();
      renderActivityBars();
      ensureLightboxFullPage();
      ensureExternalLinksOpenInNewTab();
      bindScrollPersistence();
      syncHeaderChatTitle();
      replaceLegacyChatImagesWithLinks();
      syncStopButton();
      scrubPortfolioUiLabels();
      saveCurrentViewState();
    }, 180);
  });

  // Gentle signature-guarded poll (zero DOM writes when unchanged)
  setInterval(() => {
    syncExternalTabState();
    renderSidebarHistory();
    enhanceCodeCards();
    enhanceDocumentCards();
    renderActivityBars();
    ensureLightboxFullPage();
    ensureExternalLinksOpenInNewTab();
    bindScrollPersistence();
    syncHeaderChatTitle();
    syncStopButton();
    scrubPortfolioUiLabels();
    saveCurrentViewState();
  }, 1200);
})();
