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

  function showToast(msg) {
    if (typeof window.showCogniToast === 'function') {
      window.showCogniToast(msg);
      return;
    }
    const toast = document.getElementById('cogniToast');
    if (!toast) return;
    toast.textContent = msg;
    toast.classList.add('show');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => toast.classList.remove('show'), 2200);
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
      }
    }, true);

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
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
      submitBtn.click();
    } else {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    }
    setTimeout(() => renderSidebarHistory(true), 250);
  }

  function stopGeneration() {
    try {
      if (window.__cogniActiveAbort && typeof window.__cogniActiveAbort.abort === 'function') {
        window.__cogniActiveAbort.abort();
      }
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
      (input && input.disabled)
    );
    btn.classList.toggle('show', isBusy);
  }

  /* ========================================================================
     2. MOUNT ENHANCEMENTS (Welcome categories, Header, Composer tools)
     ======================================================================== */
  function renderWelcomeCards() {
    const grid = document.getElementById('csStarterGrid');
    const catRow = document.getElementById('csCatRow');
    if (!grid || !catRow) return;
    catRow.querySelectorAll('.cs-cat-pill').forEach((p) => {
      p.classList.toggle('active', p.getAttribute('data-cat') === activeCategory);
    });
    const cards = STARTER_CARDS[activeCategory] || STARTER_CARDS.all;
    grid.innerHTML = cards.map((c) => `
      <button type="button" class="cs-starter-card" data-prompt="${escapeHtml(c.prompt)}">
        <span class="cs-starter-title">${escapeHtml(c.title)}</span>
        <span class="cs-starter-desc">${escapeHtml(c.desc)}</span>
      </button>
    `).join('');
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

  function enhanceMountedUI() {
    forceChatboxOpen();

    // Ensure accessibility name/id on any unnamed CogniSphere input to eliminate DevTools warning
    const input = document.getElementById('askCognispherePillInput');
    if (input) {
      if (input.placeholder !== 'Message CogniSphere AI...') input.placeholder = 'Message CogniSphere AI...';
      if (!input.getAttribute('name')) input.setAttribute('name', 'cogniPrompt');
      if (!input.getAttribute('aria-label')) input.setAttribute('aria-label', 'Message CogniSphere AI');
    }

    // Header enhancements: sidebar toggle + active project badge + Workspace panel button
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
        btn.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><line x1="9" y1="4" x2="9" y2="20"/></svg>';
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (window.innerWidth <= 860) document.body.classList.add('cs-mobile-sidebar-open');
          else document.body.classList.remove('cs-sidebar-collapsed');
        });
        titleWrap.prepend(btn);

        const projPill = document.createElement('span');
        projPill.id = 'csHeaderProjectPill';
        projPill.className = 'cs-header-project-pill';
        titleWrap.appendChild(projPill);
      }

      const actions = header.querySelector('.cogni-ai-actions');
      if (actions && !document.getElementById('csOpenWorkspaceBtn')) {
        const wsBtn = document.createElement('button');
        wsBtn.type = 'button';
        wsBtn.id = 'csOpenWorkspaceBtn';
        wsBtn.className = 'cs-header-ws-btn';
        wsBtn.title = 'Open Split Artifact Workspace';
        wsBtn.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><line x1="15" y1="4" x2="15" y2="20"/></svg><span>Workspace</span>';
        wsBtn.addEventListener('click', () => {
          if (document.body.classList.contains('cs-artifact-open')) closeArtifactPanel();
          else openEditorArtifact('Scratchpad.md', 'markdown', artifactState.content || '# Workspace Notes\n\nPaste code, draft documents, or click "Open in Workspace" on any code response.\n');
        });
        actions.prepend(wsBtn);
      }
    }

    // Welcome screen: categorized starter cards
    const welcomeHero = document.getElementById('cogniWelcomeHero');
    if (welcomeHero) {
      const sub = welcomeHero.querySelector('.cogni-welcome-sub');
      if (sub && /portfolio/i.test(sub.textContent || '')) {
        sub.textContent = 'Chat, learn, code, solve math, research, analyze files & manage projects in one place';
      }
      if (!document.getElementById('csCatRow')) {
        const catRow = document.createElement('div');
        catRow.id = 'csCatRow';
        catRow.className = 'cs-cat-row';
        catRow.innerHTML = STARTER_CATEGORIES.map((c) => `
          <button type="button" class="cs-cat-pill ${c.id === activeCategory ? 'active' : ''}" data-cat="${c.id}">${escapeHtml(c.label)}</button>
        `).join('');
        catRow.addEventListener('click', (e) => {
          const pill = e.target.closest('.cs-cat-pill[data-cat]');
          if (!pill) return;
          activeCategory = pill.getAttribute('data-cat');
          renderWelcomeCards();
        });
        welcomeHero.appendChild(catRow);

        const grid = document.createElement('div');
        grid.id = 'csStarterGrid';
        grid.className = 'cs-starter-grid';
        grid.addEventListener('click', (e) => {
          const card = e.target.closest('.cs-starter-card[data-prompt]');
          if (card) submitPrompt(card.getAttribute('data-prompt'));
        });
        welcomeHero.appendChild(grid);
        renderWelcomeCards();
      }
    }

    // Composer enhancements: multiline textarea, voice button, stop button, footer hints
    const composerShell = document.querySelector('.cogni-composer-shell');
    const inputRow = document.querySelector('.ask-cognisphere-input-row.chrome-composer');
    const submitBtn = document.getElementById('askCognispherePillSubmit');
    if (composerShell && !document.getElementById('csMultilineTextarea')) {
      const ta = document.createElement('textarea');
      ta.id = 'csMultilineTextarea';
      ta.className = 'cs-multiline-textarea';
      ta.name = 'cogniPromptMultiline';
      ta.placeholder = 'Message CogniSphere AI... (Shift+Enter for new line)';
      ta.setAttribute('aria-label', 'Multiline message input');
      ta.addEventListener('input', () => {
        const inp = document.getElementById('askCognispherePillInput');
        if (inp) inp.value = ta.value;
      });
      ta.addEventListener('keydown', (e) => {
        const settings = loadSettings();
        if (e.key === 'Enter' && !e.shiftKey && settings.enterToSend) {
          e.preventDefault();
          const inp = document.getElementById('askCognispherePillInput');
          if (inp) inp.value = ta.value;
          ta.value = '';
          setMultilineMode(false);
          document.getElementById('askCognispherePillSubmit')?.click();
        } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          const inp = document.getElementById('askCognispherePillInput');
          if (inp) inp.value = ta.value;
          ta.value = '';
          setMultilineMode(false);
          document.getElementById('askCognispherePillSubmit')?.click();
        }
      });
      ta.addEventListener('paste', handleClipboardPaste);
      composerShell.prepend(ta);
    }

    if (input && !input.dataset.csEnhanced) {
      input.dataset.csEnhanced = '1';
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && e.shiftKey) {
          e.preventDefault();
          e.stopPropagation();
          setMultilineMode(true);
          const ta = document.getElementById('csMultilineTextarea');
          if (ta) {
            ta.value += '\n';
            ta.setSelectionRange(ta.value.length, ta.value.length);
          }
        }
      }, true);
      input.addEventListener('paste', handleClipboardPaste);
    }

    if (inputRow && submitBtn && !document.getElementById('csVoiceBtn')) {
      const stopBtn = document.createElement('button');
      stopBtn.type = 'button';
      stopBtn.id = 'csStopGenBtn';
      stopBtn.className = 'cs-stop-gen-btn';
      stopBtn.title = 'Stop generating (Esc)';
      stopBtn.innerHTML = '<span class="cs-stop-square"></span><span>Stop</span>';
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

      const mlBtn = document.createElement('button');
      mlBtn.type = 'button';
      mlBtn.id = 'csMultilineToggleBtn';
      mlBtn.className = 'cs-composer-aux-btn';
      mlBtn.title = 'Expand multiline editor (Shift+Enter)';
      mlBtn.setAttribute('aria-label', 'Toggle multiline input');
      mlBtn.innerHTML = '<svg viewBox="0 0 24 24"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>';
      mlBtn.addEventListener('click', () => {
        setMultilineMode(!document.body.classList.contains('cs-multiline-mode'));
      });
      inputRow.insertBefore(mlBtn, voiceBtn);
    }

    const sideDock = document.querySelector('.cogni-side-dock');
    if (sideDock && !document.getElementById('csComposerFooter')) {
      const foot = document.createElement('div');
      foot.id = 'csComposerFooter';
      foot.className = 'cs-composer-footer';
      foot.innerHTML = `
        <span class="cs-composer-note">CogniSphere AI can make mistakes. Verify important details.</span>
        <span class="cs-composer-hints">Enter send · Shift+Enter newline · Esc stop</span>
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
    if (plusBtn && /browser tabs/i.test(plusBtn.title || '')) {
      plusBtn.title = 'Attach files, images, audio, video or URL';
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
      showToast(`Attached ${files.length} file${files.length > 1 ? 's' : ''}`);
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

  function openSessionViaNativeHistory(chatId, op) {
    const histDrawer = document.getElementById('cogniHistoryDrawer');
    const menuPopover = document.getElementById('cogniAiMenuPopover');
    const wasOpen = Boolean(histDrawer && histDrawer.classList.contains('active'));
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
        } else {
          card.click();
        }
      }
      if (!wasOpen && histDrawer) histDrawer.classList.remove('active');
      if (menuPopover) menuPopover.classList.remove('active');
      setTimeout(() => renderSidebarHistory(true), 80);
      closeMobileSidebar();
    }, 45);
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
     6. SPLIT ARTIFACT & FILE PREVIEW WORKSPACE
     ======================================================================== */
  function openEditorArtifact(title, lang, content) {
    artifactState = { title: title || 'Scratchpad.md', lang: lang || 'text', content: String(content || ''), kind: 'editor', blobUrl: '' };
    document.getElementById('csArtifactTitle').textContent = artifactState.title;
    document.getElementById('csArtifactLang').textContent = artifactState.lang.toUpperCase();
    const body = document.getElementById('csArtifactBody');
    body.innerHTML = `<textarea id="csArtifactEditor" class="cs-artifact-editor" spellcheck="false" aria-label="Workspace editor"></textarea>`;
    const ed = document.getElementById('csArtifactEditor');
    ed.value = artifactState.content;
    ed.addEventListener('input', () => { artifactState.content = ed.value; });
    document.getElementById('csArtifactCopyBtn').style.display = '';
    document.getElementById('csArtifactDownloadBtn').style.display = '';
    document.body.classList.add('cs-artifact-open');
  }

  function openFileArtifact(fileEntry) {
    const blob = sessionFileBlobs.get(fileEntry.id);
    document.getElementById('csArtifactTitle').textContent = fileEntry.name;
    document.getElementById('csArtifactLang').textContent = (fileEntry.ext || 'FILE').toUpperCase();
    const body = document.getElementById('csArtifactBody');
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
  }

  function closeArtifactPanel() {
    document.body.classList.remove('cs-artifact-open');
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
    document.getElementById('csModalTitle').textContent = title;
    document.getElementById('csModalBody').innerHTML = html;
    document.getElementById('csModalBackdrop').classList.add('open');
    closeMobileSidebar();
  }

  function closeModal() {
    document.getElementById('csModalBackdrop').classList.remove('open');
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
        ${meta.library.length ? '<button type="button" class="cs-sm-btn danger" id="csLibClearBtn">Clear Library List</button>' : ''}
      </div>
      <div class="cs-artifact-note">TXT, MD, CSV, JSON, source code, images, and PDFs preview inline in the Split Workspace during your session. DOCX/XLSX/PPTX are parsed for Q&amp;A via the backend without claiming inline editing.</div>
      <div style="display:flex;flex-direction:column;gap:8px;">${listHtml}</div>
    `);

    document.getElementById('csLibUploadBtn')?.addEventListener('click', () => {
      document.getElementById('cogniHiddenFileInput')?.click();
      closeModal();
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
            openFileArtifact(entry);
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

  function openToolsModal() {
    const tools = [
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
        <button type="button" class="cs-sm-btn" id="csSetRefreshHealth">Refresh</button>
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
        <strong>Optional (.env keys):</strong> Gemini, OpenAI, Ollama, Brave, Serper, Bing, SearXNG, Unsplash, Pexels.</p>
      </div>
      <div class="cs-row">
        <button type="button" class="cs-sm-btn primary" id="csRunProbeBtn">Run Safe Backend Probe</button>
      </div>
      <pre id="csProbePre" class="cs-probe-pre" style="display:none;"></pre>
    `);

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
      else document.body.classList.toggle('cs-sidebar-collapsed');
    });
    document.getElementById('csSidebarBackdrop').addEventListener('click', closeMobileSidebar);
    document.getElementById('csNewChatBtn').addEventListener('click', () => {
      triggerMenuAction('new');
      setTimeout(() => {
        renderSidebarHistory(true);
        document.getElementById('askCognispherePillInput')?.focus();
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
    document.getElementById('csHistoryBtn').addEventListener('click', () => triggerMenuAction('history'));
    document.getElementById('csToolsBtn').addEventListener('click', openToolsModal);
    document.getElementById('csSettingsBtn').addEventListener('click', openSettingsModal);
    document.getElementById('csHelpBtn').addEventListener('click', openHelpModal);

    document.getElementById('csProjectFilterClear').addEventListener('click', () => {
      activeProjectFilter = '';
      renderSidebarHistory(true);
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
    document.getElementById('csArtifactCloseBtn').addEventListener('click', closeArtifactPanel);
    document.getElementById('csArtifactCopyBtn').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(artifactState.content || '');
        showToast('Workspace content copied');
      } catch (e) {
        showToast('Copy failed');
      }
    });
    document.getElementById('csArtifactDownloadBtn').addEventListener('click', () => {
      if (artifactState.kind === 'file' && artifactState.blobUrl) {
        const a = document.createElement('a');
        a.href = artifactState.blobUrl;
        a.download = artifactState.title;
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

  // Boot cleanly (loop-proof — NO aggressive MutationObserver)
  applySettings(loadSettings());
  installGlobalGuards();
  bindWorkspaceEvents();
  initDragAndDrop();
  initArtifactResizer();

  let mountRetries = 0;
  function ensureMounted() {
    lockCloseApi();
    enhanceMountedUI();
    renderSidebarHistory();
    enhanceCodeCards();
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

  document.addEventListener('click', () => {
    setTimeout(() => {
      syncExternalTabState();
      renderSidebarHistory();
      enhanceCodeCards();
      syncStopButton();
      scrubPortfolioUiLabels();
    }, 180);
  });

  // Gentle signature-guarded poll (zero DOM writes when unchanged)
  setInterval(() => {
    syncExternalTabState();
    renderSidebarHistory();
    enhanceCodeCards();
    syncStopButton();
    scrubPortfolioUiLabels();
  }, 1200);
})();
