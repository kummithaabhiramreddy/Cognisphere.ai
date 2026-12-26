/* ==========================================================================
   CogniSphere AI — UniversalActivityIndicator v3.0
   Clean, Minimal, ChatGPT/Claude-Style Streaming Activity UX
   - Ordinary questions: ZERO checklist! Shows ONLY a subtle 3-dot thinking
     indicator that disappears the instant the first text token arrives.
   - Real Tool Operations ONLY (web research, file reading, images, APIs):
     Renders ONE compact, collapsed-by-default secondary <details> pill
     ("Searching the web…" -> "Searched 8 sources ▾").
   - NEVER displays internal routing, provider-selection logs, task-type
     labels, "Connected to...", "Response completed", or hidden reasoning.
   - Strictly deduplicated by eventId + activityId + normalized label.
   ========================================================================== */

(function () {
  'use strict';

  // Only genuine user-facing tool/external operations belong in the collapsible pill
  const VISIBLE_TOOL_OPS = new Set([
    'research',
    'files',
    'image_generation',
    'image_analysis',
    'media',
    'database',
    'api',
  ]);

  const DOMAIN_COPY = {
    text: { pending: 'Thinking…', running: 'Thinking…', completed: '', failed: 'Could not generate a response', cancelled: 'Generation stopped' },
    routing: { pending: 'Thinking…', running: 'Thinking…', completed: '', failed: 'Provider unavailable', cancelled: 'Generation stopped' },
    image_generation: { pending: 'Preparing image…', running: 'Generating image…', completed: 'Image generated', failed: 'Image generation failed', cancelled: 'Generation stopped' },
    image_analysis: { pending: 'Receiving image…', running: 'Analyzing image…', completed: 'Image analyzed', failed: 'Image analysis failed', cancelled: 'Analysis stopped' },
    research: { pending: 'Preparing web search…', running: 'Searching the web…', completed: 'Web research complete', failed: 'Web search unavailable', cancelled: 'Research stopped' },
    files: { pending: 'Reading uploaded document…', running: 'Analyzing document…', completed: 'Document analyzed', failed: 'Could not read document', cancelled: 'File analysis stopped' },
    media: { pending: 'Processing media…', running: 'Analyzing media…', completed: 'Media processed', failed: 'Media processing failed', cancelled: 'Processing stopped' },
    code: { pending: 'Thinking…', running: 'Writing code…', completed: '', failed: 'Code step failed', cancelled: 'Generation stopped' },
    math: { pending: 'Thinking…', running: 'Calculating…', completed: '', failed: 'Calculation failed', cancelled: 'Calculation stopped' },
    database: { pending: 'Connecting to database…', running: 'Querying database…', completed: 'Query completed', failed: 'Query failed', cancelled: 'Query cancelled' },
    api: { pending: 'Calling service…', running: 'Calling external API…', completed: 'API response received', failed: 'API request failed', cancelled: 'Request cancelled' },
    diagram: { pending: 'Planning diagram…', running: 'Building diagram…', completed: '', failed: 'Could not build diagram', cancelled: 'Diagram stopped' },
  };

  // requestId -> { seenEventIds, steps: Map<activityId, { status, msg, op }>, containerEl, foldEl, thinkingEl, hasText, finished }
  const activeStates = new Map();

  function normalizeStatus(st) {
    const s = String(st || '').toLowerCase();
    if (/^(completed|done|ready|finished)$/.test(s)) return 'completed';
    if (/^(failed|error)$/.test(s)) return 'failed';
    if (/^(cancelled|canceled|aborted)$/.test(s)) return 'cancelled';
    if (/^(pending|queued|waiting)$/.test(s)) return 'pending';
    return 'running';
  }

  function iconGlyph(status) {
    if (status === 'completed') return '✓';
    if (status === 'failed') return '✕';
    if (status === 'cancelled') return '⏹';
    if (status === 'pending') return '○';
    return '●';
  }

  function isInternalNoise(evt) {
    const op = String(evt.operationType || evt.phase || 'text').toLowerCase();
    const act = String(evt.activityId || '').toLowerCase();
    const msg = String(evt.displayMessage || '').toLowerCase();
    const st = normalizeStatus(evt.status);
    // Always show genuine terminal failures even for routing/text
    if (st === 'failed' || st === 'cancelled') return false;
    if (!VISIBLE_TOOL_OPS.has(op)) return true;
    if (/^(?:routing:|understanding:|provider:|response:)/.test(act)) return true;
    if (/^(?:understanding (?:the )?(?:question|research question)|selecting ai provider|identifying task type|connected to |connecting to (?:google|openai|anthropic|gemini|mistral|groq|openrouter|nvidia)|response completed|generating response|streaming live text)/i.test(msg)) {
      return true;
    }
    return false;
  }

  function resolveMessage(evt) {
    let msg = String(evt.displayMessage || '').trim();
    if (!msg) {
      const op = String(evt.operationType || evt.phase || 'text').toLowerCase();
      const table = DOMAIN_COPY[op] || DOMAIN_COPY.text;
      msg = table[normalizeStatus(evt.status)] || '';
    }
    const status = normalizeStatus(evt.status);
    if (status === 'completed') msg = msg.replace(/(?:…|\.{3})\s*$/, '').trim();
    return msg;
  }

  function ensureThinkingEl(containerEl) {
    if (!containerEl) return null;
    let el = containerEl.querySelector(':scope > .uai-thinking');
    if (!el) {
      el = document.createElement('div');
      el.className = 'uai-thinking';
      el.setAttribute('role', 'status');
      el.setAttribute('aria-label', 'Thinking');
      el.innerHTML = '<span class="uai-dot"></span><span class="uai-dot"></span><span class="uai-dot"></span>';
      const streamBody = containerEl.querySelector('.cogni-stream-body');
      if (streamBody && streamBody.parentNode === containerEl) containerEl.insertBefore(el, streamBody);
      else containerEl.prepend(el);
    }
    return el;
  }

  function ensureToolFold(containerEl, reqId) {
    if (!containerEl) return null;
    const all = containerEl.querySelectorAll(':scope > .uai-tool-fold');
    let fold = all[0] || null;
    if (all.length > 1) {
      for (let i = 1; i < all.length; i++) all[i].remove();
    }
    if (!fold) {
      fold = document.createElement('details');
      fold.className = 'uai-tool-fold';
      fold.dataset.uaiReq = String(reqId || '');
      fold.innerHTML = `<summary class="uai-tool-summary"><span class="uai-tool-dot" aria-hidden="true"></span><span class="uai-tool-label"></span><span class="uai-tool-chev" aria-hidden="true">▾</span></summary><div class="uai-tool-list"></div>`;
      if (typeof fold.addEventListener === 'function') {
        fold.addEventListener('toggle', () => { fold.dataset.uaiUserToggled = '1'; });
      }
      const streamBody = containerEl.querySelector('.cogni-stream-body');
      if (streamBody && streamBody.parentNode === containerEl) containerEl.insertBefore(fold, streamBody);
      else containerEl.prepend(fold);
    }
    return fold;
  }

  function getOrCreateState(reqId) {
    let st = activeStates.get(reqId);
    if (!st) {
      st = { seenEventIds: new Set(), steps: new Map(), containerEl: null, foldEl: null, thinkingEl: null, hasText: false, finished: false };
      activeStates.set(reqId, st);
      if (activeStates.size > 40) activeStates.delete(activeStates.keys().next().value);
    }
    return st;
  }

  function summarizeSteps(st) {
    const arr = Array.from(st.steps.values());
    if (!arr.length) return { label: '', running: false, failed: false };
    const running = arr.find((x) => x.status === 'running' || x.status === 'pending');
    if (running && !st.finished) {
      return { label: running.msg, running: true, failed: false };
    }
    const completeLine = arr.find((x) => /^research completed\b/i.test(x.msg));
    if (completeLine) {
      const m = completeLine.msg.match(/\(([^)]+)\)/);
      return { label: m ? `Researched (${m[1]})` : 'Web research completed', running: false, failed: false };
    }
    const failedCount = arr.filter((x) => x.status === 'failed').length;
    if (failedCount === arr.length) {
      return { label: arr[arr.length - 1].msg || 'Operation failed', running: false, failed: true };
    }
    // NEVER report "3 tool steps completed" as a successful completion if no final answer arrived!
    if (st.finished && !st.hasText) {
      return { label: 'Tool steps finished — no final answer received', running: false, failed: true };
    }
    return {
      label: arr.length === 1 ? arr[0].msg : `${arr.length} tool step${arr.length === 1 ? '' : 's'} completed`,
      running: false,
      failed: false,
    };
  }

  function paintToolFold(st) {
    const fold = st.foldEl;
    if (!fold || !fold.isConnected) return;
    const sum = summarizeSteps(st);
    const lblEl = fold.querySelector('.uai-tool-label');
    if (lblEl) lblEl.textContent = sum.label;
    fold.classList.toggle('is-running', sum.running);
    fold.classList.toggle('is-failed', sum.failed);
    fold.classList.toggle('is-done', !sum.running && !sum.failed);

    const listEl = fold.querySelector('.uai-tool-list');
    if (!listEl) return;
    listEl.innerHTML = '';
    for (const step of st.steps.values()) {
      const row = document.createElement('div');
      row.className = 'uai-tool-row';
      row.dataset.state = step.status;
      const ic = document.createElement('span');
      ic.className = 'uai-tool-icon';
      ic.textContent = iconGlyph(step.status);
      const tx = document.createElement('span');
      tx.className = 'uai-tool-text';
      tx.textContent = step.msg;
      row.appendChild(ic);
      row.appendChild(tx);
      listEl.appendChild(row);
    }
  }

  function showThinking(requestId, containerEl) {
    if (!containerEl) return null;
    const st = getOrCreateState(String(requestId || 'default'));
    st.containerEl = containerEl;
    if (st.hasText || st.finished) return null;
    st.thinkingEl = ensureThinkingEl(containerEl);
    return st.thinkingEl;
  }

  function onFirstText(requestId, containerEl) {
    const st = requestId ? activeStates.get(String(requestId)) : null;
    if (st) st.hasText = true;
    const root = containerEl || (st && st.containerEl);
    if (root) {
      root.querySelectorAll('.uai-thinking').forEach((el) => el.remove());
    }
    if (st && st.thinkingEl) st.thinkingEl = null;
  }

  function update(evt, containerEl) {
    if (!evt || !evt.requestId) return null;
    const reqId = String(evt.requestId);
    const st = getOrCreateState(reqId);
    if (containerEl) st.containerEl = containerEl;
    const root = st.containerEl;
    if (!root) return null;

    if (evt.eventId) {
      if (st.seenEventIds.has(evt.eventId)) return st.foldEl || st.thinkingEl;
      st.seenEventIds.add(evt.eventId);
    }

    // Remove legacy v2 full checklist if present
    root.querySelectorAll('.uai-feed').forEach((old) => old.remove());

    // Internal routing/provider/understanding/response events NEVER create a checklist!
    if (isInternalNoise(evt)) {
      if (!st.hasText && !st.finished && !st.foldEl) {
        st.thinkingEl = ensureThinkingEl(root);
      }
      return st.thinkingEl;
    }

    const msg = resolveMessage(evt);
    if (!msg) return st.foldEl;
    const activityId = String(evt.activityId || evt.operationType || 'tool');
    const status = normalizeStatus(evt.status);
    const op = String(evt.operationType || evt.phase || 'research').toLowerCase();

    // If a genuine failure/cancel occurs without tools, show it cleanly in the fold
    if (!st.steps.has(activityId)) {
      const normMsg = msg.toLowerCase().replace(/(?:…|\.{3})\s*$/, '').replace(/\s+/g, ' ').trim();
      const isResDone = /^research completed\b/i.test(normMsg) || activityId === 'research:complete';
      for (const [k, existing] of st.steps.entries()) {
        const exNorm = existing.msg.toLowerCase().replace(/(?:…|\.{3})\s*$/, '').replace(/\s+/g, ' ').trim();
        if (exNorm === normMsg || (isResDone && (k === 'research:complete' || /^research completed\b/i.test(exNorm)))) {
          existing.status = (existing.status === 'completed' && status === 'running') ? 'completed' : status;
          existing.msg = msg;
          st.foldEl = ensureToolFold(root, reqId);
          paintToolFold(st);
          return st.foldEl;
        }
      }
    }

    const prev = st.steps.get(activityId);
    if (prev && prev.status === 'completed' && status === 'running') return st.foldEl;
    st.steps.set(activityId, { status, msg, op });

    // Tool pill replaces the generic thinking dots while active
    root.querySelectorAll('.uai-thinking').forEach((el) => el.remove());
    st.thinkingEl = null;

    st.foldEl = ensureToolFold(root, reqId);
    paintToolFold(st);
    return st.foldEl;
  }

  function completeAll(requestId) {
    const st = requestId ? activeStates.get(String(requestId)) : null;
    if (!st) return;
    const wasFinished = st.finished;
    st.finished = true;
    const root = st.containerEl;
    if (root) root.querySelectorAll('.uai-thinking').forEach((el) => el.remove());
    st.thinkingEl = null;
    for (const step of st.steps.values()) {
      if (step.status === 'running' || step.status === 'pending') {
        step.status = 'completed';
        step.msg = step.msg.replace(/(?:…|\.{3})\s*$/, '').trim();
      }
    }
    if (st.foldEl) {
      paintToolFold(st);
      // Collapse ONCE on transition to finished; NEVER force-close after the user clicks to open!
      if (!wasFinished && !st.foldEl.dataset.uaiUserToggled) {
        st.foldEl.removeAttribute('open');
      }
    }
  }

  function hide(requestId, containerEl) {
    const st = requestId ? activeStates.get(String(requestId)) : null;
    const root = containerEl || (st && st.containerEl);
    if (root) {
      root.querySelectorAll('.uai-thinking').forEach((el) => el.remove());
      root.querySelectorAll('.uai-tool-fold').forEach((el) => el.classList.add('is-hidden'));
    }
  }

  function clear(requestId) {
    if (requestId) activeStates.delete(String(requestId));
    else activeStates.clear();
  }

  window.UniversalActivityIndicator = {
    DOMAIN_COPY,
    VISIBLE_TOOL_OPS: Array.from(VISIBLE_TOOL_OPS),
    showThinking,
    onFirstText,
    update,
    completeAll,
    hide,
    clear,
    normalizeStatus,
  };
})();
