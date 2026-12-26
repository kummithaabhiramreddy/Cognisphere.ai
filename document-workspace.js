/* ==========================================================================
   CogniSphere AI — Phase 3 Universal Multi-Tab Document Workspace
   Mounts inside #csArtifactPanel so chat remains open & interactive beside it.
   Real libraries (all served locally from /vendor/, except optional CodeMirror 6 ESM):
     - PDF.js v6.5.438 (Apache-2.0) + pdf-lib backend (MIT)
     - Mammoth.js v1.13.1 (BSD-2-Clause) + docx v9.21.0 (MIT) + DOMPurify v3.5.2
     - SheetJS CE v0.20.3 (Apache-2.0)
     - PptxGenJS v4.0.1 (MIT)
     - Cropper.js v2.3.1 (MIT)
     - CodeMirror 6 (MIT, dynamic ESM with honest offline fallback)
   ========================================================================== */
(function () {
  'use strict';

  const loadedScripts = new Map();
  let pdfJsPromise = null;
  let cm6Promise = null;

  function esc(s) {
    return String(s === undefined || s === null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function fmtSize(b) {
    const n = Number(b || 0);
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }

  function loadScript(src) {
    if (loadedScripts.has(src)) return loadedScripts.get(src);
    const p = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = () => resolve(true);
      s.onerror = () => { loadedScripts.delete(src); reject(new Error(`Failed to load ${src}`)); };
      document.head.appendChild(s);
    });
    loadedScripts.set(src, p);
    return p;
  }

  function loadCss(href) {
    if (document.querySelector(`link[href="${href}"]`)) return;
    const l = document.createElement('link');
    l.rel = 'stylesheet';
    l.href = href;
    document.head.appendChild(l);
  }

  async function ensureDOMPurify() {
    if (window.DOMPurify) return window.DOMPurify;
    await loadScript('./vendor/purify.min.js');
    return window.DOMPurify;
  }

  function sanitizeHtml(html) {
    if (window.DOMPurify && typeof window.DOMPurify.sanitize === 'function') {
      return window.DOMPurify.sanitize(String(html || ''), { USE_PROFILES: { html: true } });
    }
    return esc(html);
  }

  async function ensurePdfJs() {
    if (pdfJsPromise) return pdfJsPromise;
    loadCss('./vendor/pdfjs/pdf_viewer.css');
    pdfJsPromise = (async () => {
      const mod = await import('./vendor/pdfjs/pdf.min.mjs');
      mod.GlobalWorkerOptions.workerSrc = './vendor/pdfjs/pdf.worker.min.mjs';
      return mod;
    })().catch((e) => { pdfJsPromise = null; throw e; });
    return pdfJsPromise;
  }

  async function ensureMammoth() {
    if (window.mammoth) return window.mammoth;
    await loadScript('./vendor/mammoth.browser.min.js');
    return window.mammoth;
  }

  async function ensureDocxLib() {
    if (window.docx) return window.docx;
    await loadScript('./vendor/docx.iife.js');
    return window.docx;
  }

  async function ensureXLSX() {
    if (window.XLSX) return window.XLSX;
    await loadScript('./vendor/xlsx.full.min.js');
    return window.XLSX;
  }

  async function ensurePptxGen() {
    if (window.PptxGenJS) return window.PptxGenJS;
    await loadScript('./vendor/pptxgen.bundle.js');
    return window.PptxGenJS;
  }

  async function ensureCropper() {
    if (window.Cropper) return window.Cropper;
    await loadScript('./vendor/cropper.min.js');
    return window.Cropper;
  }

  async function ensureCodeMirror6() {
    if (cm6Promise) return cm6Promise;
    cm6Promise = (async () => {
      const [cm, state, view, jsLang, pyLang, htmlLang, cssLang, jsonLang, oneDark] = await Promise.all([
        import('https://esm.sh/codemirror@6.0.1'),
        import('https://esm.sh/@codemirror/state@6.4.1'),
        import('https://esm.sh/@codemirror/view@6.34.1'),
        import('https://esm.sh/@codemirror/lang-javascript@6.2.2'),
        import('https://esm.sh/@codemirror/lang-python@6.1.6'),
        import('https://esm.sh/@codemirror/lang-html@6.4.9'),
        import('https://esm.sh/@codemirror/lang-css@6.2.1'),
        import('https://esm.sh/@codemirror/lang-json@6.0.1'),
        import('https://esm.sh/@codemirror/theme-one-dark@6.1.2'),
      ]);
      return { cm, state, view, jsLang, pyLang, htmlLang, cssLang, jsonLang, oneDark };
    })().catch((e) => { cm6Promise = null; return null; });
    return cm6Promise;
  }

  // ==================== SAFE SPREADSHEET FORMULA EVALUATOR (NO eval!) ====================
  function colToIdx(letters) {
    let n = 0;
    for (const ch of String(letters || '').toUpperCase()) {
      n = n * 26 + (ch.charCodeAt(0) - 64);
    }
    return n - 1;
  }
  function idxToCol(idx) {
    let s = '';
    let n = idx + 1;
    while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
    return s;
  }

  function evalSafeFormula(raw, rows, depth = 0) {
    const s = String(raw || '').trim();
    if (!s.startsWith('=') || depth > 4) return s;
    const expr = s.slice(1).trim();
    const getCellNum = (ref) => {
      const m = String(ref).trim().match(/^([A-Z]+)(\d+)$/i);
      if (!m) return NaN;
      const c = colToIdx(m[1]);
      const r = Number(m[2]) - 1;
      const v = rows[r] && rows[r][c];
      if (typeof v === 'string' && v.startsWith('=')) return Number(evalSafeFormula(v, rows, depth + 1));
      return Number(String(v ?? '').replace(/[$,\s]/g, ''));
    };
    const expandRange = (rng) => {
      const m = rng.match(/^([A-Z]+)(\d+)\s*:\s*([A-Z]+)(\d+)$/i);
      if (!m) return [getCellNum(rng)];
      const c1 = colToIdx(m[1]), r1 = Number(m[2]) - 1;
      const c2 = colToIdx(m[3]), r2 = Number(m[4]) - 1;
      const vals = [];
      for (let r = Math.min(r1, r2); r <= Math.max(r1, r2); r++) {
        for (let c = Math.min(c1, c2); c <= Math.max(c1, c2); c++) {
          const v = rows[r] && rows[r][c];
          const n = Number(String(v ?? '').replace(/[$,\s]/g, ''));
          if (Number.isFinite(n)) vals.push(n);
        }
      }
      return vals;
    };
    const fnMatch = expr.match(/^(SUM|AVERAGE|AVG|MIN|MAX|COUNT)\s*\(([^)]+)\)$/i);
    if (fnMatch) {
      const fn = fnMatch[1].toUpperCase();
      const args = fnMatch[2].split(',').flatMap((part) => {
        const tr = part.trim();
        if (tr.includes(':')) return expandRange(tr);
        const n = /^[A-Z]+\d+$/i.test(tr) ? getCellNum(tr) : Number(tr);
        return Number.isFinite(n) ? [n] : [];
      });
      if (!args.length) return fn === 'COUNT' ? 0 : '#EMPTY';
      if (fn === 'SUM') return Number(args.reduce((a, b) => a + b, 0).toFixed(4));
      if (fn === 'AVERAGE' || fn === 'AVG') return Number((args.reduce((a, b) => a + b, 0) / args.length).toFixed(4));
      if (fn === 'MIN') return Math.min(...args);
      if (fn === 'MAX') return Math.max(...args);
      if (fn === 'COUNT') return args.length;
    }
    // Simple binary arithmetic with cell refs (e.g. =A1+B1, =C2*1.18)
    const substituted = expr.replace(/\b([A-Z]+\d+)\b/gi, (ref) => {
      const n = getCellNum(ref);
      return Number.isFinite(n) ? String(n) : '0';
    });
    if (/^[0-9+\-*/().\s]+$/.test(substituted)) {
      const result = safeArithParse(substituted);
      return Number.isFinite(result) ? Number(result.toFixed(4)) : '#ERR';
    }
    return '#UNSUPPORTED';
  }

  // Recursive-descent arithmetic parser (strictly zero eval/Function!)
  function safeArithParse(input) {
    let i = 0;
    const s = String(input || '').replace(/\s+/g, '');
    const peek = () => s[i];
    const parseExpr = () => {
      let left = parseTerm();
      while (peek() === '+' || peek() === '-') {
        const op = s[i++];
        const right = parseTerm();
        left = op === '+' ? left + right : left - right;
      }
      return left;
    };
    const parseTerm = () => {
      let left = parseFactor();
      while (peek() === '*' || peek() === '/') {
        const op = s[i++];
        const right = parseFactor();
        left = op === '*' ? left * right : (right === 0 ? NaN : left / right);
      }
      return left;
    };
    const parseFactor = () => {
      if (peek() === '(') { i++; const v = parseExpr(); if (peek() === ')') i++; return v; }
      if (peek() === '-') { i++; return -parseFactor(); }
      const m = s.slice(i).match(/^\d+(?:\.\d+)?/);
      if (!m) return NaN;
      i += m[0].length;
      return Number(m[0]);
    };
    const out = parseExpr();
    return i === s.length ? out : NaN;
  }

  // ==================== WORKSPACE STATE (MULTI-TAB) ====================
  const state = {
    tabs: [], // [{ id, file, details, dirty, mode, undoStack, redoStack, custom }]
    activeId: '',
    showVersions: false,
    fullscreen: false,
    banner: null, // { type: 'ok'|'warn'|'err', text }
  };

  function getActiveTab() {
    return state.tabs.find((t) => t.id === state.activeId) || null;
  }

  function ensureRoot() {
    const panel = document.getElementById('csArtifactPanel');
    if (!panel) return null;
    let root = document.getElementById('cdwsRoot');
    if (!root) {
      root = document.createElement('div');
      root.id = 'cdwsRoot';
      root.className = 'cdws-root';
      panel.appendChild(root);
    }
    return root;
  }

  function openDock() {
    document.body.classList.add('cs-artifact-open', 'cs-docws-active');
    const modal = document.getElementById('csModalBackdrop');
    if (modal) modal.classList.remove('open');
  }

  function closeDock() {
    document.body.classList.remove('cs-docws-active', 'cs-docws-fullscreen', 'cs-artifact-open', 'cs-lightbox-docked', 'cs-panel-docked');
    state.fullscreen = false;
  }

  function setBanner(type, text) {
    state.banner = text ? { type, text } : null;
    const root = document.getElementById('cdwsRoot');
    if (!root) return;
    let el = root.querySelector('.cdws-banner');
    if (!text) { if (el) el.remove(); return; }
    if (!el) {
      el = document.createElement('div');
      el.className = `cdws-banner is-${type}`;
      const tb = root.querySelector('.cdws-toolbar');
      if (tb) tb.insertAdjacentElement('afterend', el);
      else root.prepend(el);
    } else {
      el.className = `cdws-banner is-${type}`;
    }
    el.textContent = text;
  }

  function markDirty(tab, dirty = true) {
    if (!tab) return;
    tab.dirty = dirty;
    const dot = document.querySelector(`.cdws-tab[data-tab-id="${CSS.escape(tab.id)}"] .cdws-dirty-dot`);
    if (dirty && !dot) {
      const btn = document.querySelector(`.cdws-tab[data-tab-id="${CSS.escape(tab.id)}"] .cdws-tab-name`);
      if (btn) btn.insertAdjacentHTML('afterend', '<span class="cdws-dirty-dot" title="Unsaved changes"></span>');
    } else if (!dirty && dot) {
      dot.remove();
    }
  }

  function pushUndo(tab, snapshot) {
    if (!tab) return;
    tab.undoStack = tab.undoStack || [];
    tab.redoStack = [];
    tab.undoStack.push(snapshot);
    if (tab.undoStack.length > 40) tab.undoStack.shift();
  }

  async function apiFetchFileBytes(url) {
    const r = await fetch(url, { headers: { 'x-cogni-user-id': (window.CogniStore && window.CogniStore.getUserId()) || 'default' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.arrayBuffer();
  }

  async function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result || ''));
      fr.onerror = () => reject(new Error('Failed to encode file'));
      fr.readAsDataURL(blob);
    });
  }

  // ==================== OPEN FILE IN SPLIT WORKSPACE ====================
  async function openFile(fileId, opts = {}) {
    openDock();
    const existing = state.tabs.find((t) => t.id === fileId);
    if (existing && !opts.forceReload) {
      state.activeId = fileId;
      if (opts.showVersions !== undefined) state.showVersions = Boolean(opts.showVersions);
      await renderShell();
      return;
    }
    const root = ensureRoot();
    if (root && !existing) root.innerHTML = `<div style="padding:28px;color:#94a3b8;text-align:center;">Loading document from durable storage…</div>`;

    const details = await window.CogniStore.getFileDetails(fileId, true);
    if (!details || !details.file) {
      if (root) root.innerHTML = `<div style="padding:28px;color:#fca5a5;">Could not load file (${esc(fileId)}). <button type="button" class="cdws-btn" id="cdwsErrClose">Close</button></div>`;
      const cb = document.getElementById('cdwsErrClose');
      if (cb) cb.onclick = closeDock;
      return;
    }
    const tab = {
      id: details.file.id,
      file: details.file,
      details,
      dirty: false,
      mode: opts.mode || (details.file.kind === 'word' ? 'preview' : 'edit'),
      undoStack: [],
      redoStack: [],
      editorHandle: null,
    };
    if (existing) {
      const idx = state.tabs.indexOf(existing);
      state.tabs[idx] = tab;
    } else {
      state.tabs.push(tab);
    }
    state.activeId = tab.id;
    state.showVersions = Boolean(opts.showVersions);
    state.banner = null;
    window.CogniStore.saveWorkspaceState(tab.file.conversationId || '', tab.file.id, { openTabIds: state.tabs.map((t) => t.id) });
    await renderShell();
  }

  function closeTab(fileId) {
    const tab = state.tabs.find((t) => t.id === fileId);
    if (tab && tab.dirty && !window.confirm(`Close "${tab.file.name}" with unsaved changes?`)) return;
    state.tabs = state.tabs.filter((t) => t.id !== fileId);
    if (state.activeId === fileId) {
      state.activeId = state.tabs.length ? state.tabs[state.tabs.length - 1].id : '';
    }
    if (!state.tabs.length) {
      closeDock();
    } else {
      renderShell();
    }
  }

  function askAiAboutActive(tab) {
    if (!tab) return;
    const input = document.querySelector('#cogniAiChatInput, .cogni-chat-input, textarea[placeholder*="Ask"], textarea');
    if (input) {
      const prefix = `[Active file: ${tab.file.name} (${tab.file.id})] `;
      if (!input.value.includes(tab.file.id)) input.value = prefix + input.value;
      input.focus();
      setBanner('ok', `Linked "${tab.file.name}" to the chat box. Ask things like "Add page numbers", "Remove duplicate rows", or "Summarize this PDF".`);
    }
  }

  async function saveAsNewFile(tab, getBufferFn) {
    const suggested = tab.file.name.replace(/(\.[^.]+)$/, '_copy$1');
    const newName = window.prompt('Save As — enter new file name:', suggested);
    if (!newName || !newName.trim()) return;
    const bufOrBlob = await getBufferFn();
    const b64 = await blobToBase64(bufOrBlob instanceof Blob ? bufOrBlob : new Blob([bufOrBlob]));
    const r = await fetch('/api/storage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-cogni-user-id': window.CogniStore.getUserId() },
      body: JSON.stringify({ action: 'upload_file', fileName: newName.trim(), contentBase64: b64, conversationId: tab.file.conversationId || '' }),
    });
    const d = await r.json().catch(() => ({ ok: false }));
    if (d.ok && d.file) {
      setBanner('ok', `Saved copy "${d.file.name}"!`);
      await openFile(d.file.id);
    } else {
      setBanner('err', d.error || 'Save As failed.');
    }
  }

  async function renderShell() {
    const root = ensureRoot();
    if (!root) return;
    const tab = getActiveTab();
    if (!tab) { closeDock(); return; }

    root.innerHTML =
      `<div class="cdws-tabs-bar" id="cdwsTabsBar">` +
        state.tabs.map((t) =>
          `<div class="cdws-tab${t.id === state.activeId ? ' is-active' : ''}" data-tab-id="${esc(t.id)}" role="tab">` +
            `<span class="cdws-tab-badge">${esc((t.file.ext || t.file.kind || 'file').toUpperCase().slice(0, 5))}</span>` +
            `<span class="cdws-tab-name" title="${esc(t.file.name)}">${esc(t.file.name)}</span>` +
            (t.dirty ? `<span class="cdws-dirty-dot" title="Unsaved changes"></span>` : '') +
            `<button type="button" class="cdws-tab-close" data-close-tab="${esc(t.id)}" aria-label="Close ${esc(t.file.name)}">×</button>` +
          `</div>`
        ).join('') +
        `<button type="button" class="cdws-tab-add" id="cdwsOpenPickerBtn" title="Open another file">+ Open</button>` +
      `</div>` +
      `<div class="cdws-toolbar">` +
        `<div class="cdws-tb-group" id="cdwsContextualTools"></div>` +
        `<div class="cdws-tb-group">` +
          `<span class="cdws-pill-ver">v${Number(tab.file.currentVersion || 1)} · ${esc(fmtSize(tab.file.sizeBytes))}</span>` +
          `<button type="button" class="cdws-btn" id="cdwsAskAiBtn" title="Ask AI about this file">Ask AI</button>` +
          `<button type="button" class="cdws-btn${state.showVersions ? ' is-active' : ''}" id="cdwsVerBtn">Versions (${(tab.details.versions || []).length})</button>` +
          `<a class="cdws-btn" href="${esc(tab.file.downloadUrl)}" download="${esc(tab.file.name)}">Download</a>` +
          `<button type="button" class="cdws-btn" id="cdwsFullBtn" title="Toggle fullscreen">${state.fullscreen ? 'Split' : 'Expand'}</button>` +
          `<button type="button" class="cdws-btn" id="cdwsCloseBtn" aria-label="Close workspace">×</button>` +
        `</div>` +
      `</div>` +
      (state.banner ? `<div class="cdws-banner is-${esc(state.banner.type)}">${esc(state.banner.text)}</div>` : '') +
      `<div class="cdws-main">` +
        `<div class="cdws-stage" id="cdwsStage"></div>` +
        `<aside class="cdws-versions" id="cdwsVersions"${state.showVersions ? '' : ' hidden'}></aside>` +
      `</div>` +
      `<div class="cdws-footer"><span id="cdwsFootLeft">${esc(tab.file.name)} · Durable local storage</span><span id="cdwsFootRight">Original preserved in version history</span></div>`;

    // Bind tabs
    root.querySelectorAll('.cdws-tab').forEach((el) => {
      el.addEventListener('click', (e) => {
        if (e.target.closest('[data-close-tab]')) return;
        state.activeId = el.dataset.tabId;
        state.banner = null;
        renderShell();
      });
    });
    root.querySelectorAll('[data-close-tab]').forEach((btn) => {
      btn.addEventListener('click', (e) => { e.stopPropagation(); closeTab(btn.dataset.closeTab); });
    });
    root.querySelector('#cdwsOpenPickerBtn').onclick = openFilePickerModal;
    root.querySelector('#cdwsAskAiBtn').onclick = () => askAiAboutActive(tab);
    root.querySelector('#cdwsVerBtn').onclick = () => {
      state.showVersions = !state.showVersions;
      const vp = root.querySelector('#cdwsVersions');
      vp.hidden = !state.showVersions;
      root.querySelector('#cdwsVerBtn').classList.toggle('is-active', state.showVersions);
      if (state.showVersions) renderVersionsDrawer(tab);
    };
    root.querySelector('#cdwsFullBtn').onclick = () => {
      state.fullscreen = !state.fullscreen;
      document.body.classList.toggle('cs-docws-fullscreen', state.fullscreen);
      root.querySelector('#cdwsFullBtn').textContent = state.fullscreen ? 'Split' : 'Expand';
    };
    root.querySelector('#cdwsCloseBtn').onclick = closeDock;
    if (state.showVersions) renderVersionsDrawer(tab);

    const stage = root.querySelector('#cdwsStage');
    const tools = root.querySelector('#cdwsContextualTools');
    const ext = String(tab.file.ext || '').toLowerCase();

    try {
      if (ext === 'pdf') await mountPdfEditor(tab, stage, tools);
      else if (ext === 'docx') await mountDocxEditor(tab, stage, tools);
      else if (ext === 'xlsx' || ext === 'xls' || ext === 'ods' || ext === 'csv') await mountSpreadsheetEditor(tab, stage, tools);
      else if (ext === 'pptx') await mountPptxEditor(tab, stage, tools);
      else if (/^(?:png|jpe?g|webp|gif)$/.test(ext)) await mountImageEditor(tab, stage, tools);
      else if (typeof tab.details.textContent === 'string') await mountCodeOrTextEditor(tab, stage, tools);
      else mountUnsupportedFallback(tab, stage);
    } catch (err) {
      stage.innerHTML = `<div style="padding:24px;color:#fecaca;"><strong>Could not render ${esc(tab.file.name)}:</strong> ${esc(err.message || err)}</div>`;
    }
  }

  async function renderVersionsDrawer(tab) {
    const vp = document.getElementById('cdwsVersions');
    if (!vp) return;
    const data = await window.CogniStore.getFileDetails(tab.file.id, false);
    const vers = (data && data.versions) || [];
    const cur = tab.file.currentVersion;
    vp.innerHTML =
      `<div class="cdws-ver-head"><span>Version History (${vers.length})</span><button type="button" class="cdws-btn" id="cdwsVerClose">×</button></div>` +
      `<div class="cdws-ver-list">` +
        vers.map((v) =>
          `<div class="cdws-ver-item${v.version === cur ? ' is-cur' : ''}">` +
            `<div style="display:flex;justify-content:space-between;font-size:11.5px;"><strong>v${v.version}</strong><span>${esc(v.label)}</span></div>` +
            `<div class="cdws-ver-meta">${esc(fmtSize(v.sizeBytes))} · ${esc(new Date(v.createdAt).toLocaleString())}</div>` +
            `<div style="display:flex;gap:5px;">` +
              `<a class="cdws-btn" href="${esc(v.downloadUrl)}" download>Download</a>` +
              (v.version !== cur ? `<button type="button" class="cdws-btn" data-restore-v="${v.version}">Restore</button>` : `<span class="cdws-pill-ver">Current</span>`) +
            `</div>` +
          `</div>`
        ).join('') +
      `</div>`;
    vp.querySelector('#cdwsVerClose').onclick = () => { state.showVersions = false; vp.hidden = true; };
    vp.querySelectorAll('[data-restore-v]').forEach((btn) => {
      btn.onclick = async () => {
        btn.disabled = true; btn.textContent = 'Restoring…';
        const res = await window.CogniStore.restoreFileVersion(tab.file.id, Number(btn.dataset.restoreV));
        if (res && res.file) await openFile(tab.file.id, { forceReload: true, showVersions: true });
      };
    });
  }

  async function openFilePickerModal() {
    const files = await window.CogniStore.searchFiles('', 'all');
    const stage = document.getElementById('cdwsStage');
    if (!stage) return;
    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:absolute;inset:0;background:rgba(8,10,15,0.94);z-index:30;padding:18px;overflow:auto;';
    overlay.innerHTML =
      `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">` +
        `<strong>Open File from Durable Library</strong>` +
        `<div style="display:flex;gap:6px;"><label class="cdws-btn is-primary" style="cursor:pointer;">+ Upload<input type="file" id="cdwsQuickUpload" hidden /></label><button type="button" class="cdws-btn" id="cdwsPickClose">Close</button></div>` +
      `</div>` +
      `<div style="display:flex;flex-direction:column;gap:6px;">` +
        (files.length ? files.map((f) =>
          `<button type="button" class="cdws-btn" style="justify-content:space-between;padding:9px 12px;" data-pick-fid="${esc(f.id)}">` +
            `<span><strong>${esc(f.ext.toUpperCase())}</strong> · ${esc(f.name)}</span>` +
            `<span style="color:#94a3b8;">${esc(fmtSize(f.sizeBytes))} · v${f.currentVersion}</span>` +
          `</button>`
        ).join('') : `<div style="color:#94a3b8;">No saved files yet. Upload one above!</div>`) +
      `</div>`;
    stage.appendChild(overlay);
    overlay.querySelector('#cdwsPickClose').onclick = () => overlay.remove();
    overlay.querySelectorAll('[data-pick-fid]').forEach((b) => {
      b.onclick = () => { overlay.remove(); openFile(b.dataset.pickFid); };
    });
    overlay.querySelector('#cdwsQuickUpload').onchange = async (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      const uploaded = await window.CogniStore.uploadFile(f, '');
      overlay.remove();
      if (uploaded) openFile(uploaded.id);
    };
  }

  // ==================== 1. PDF EDITOR (PDF.js v6 + pdf-lib backend) ====================
  async function mountPdfEditor(tab, stage, tools) {
    const pdfjsLib = await ensurePdfJs();
    const rawBytes = await apiFetchFileBytes(tab.file.previewUrl);
    const pdfDoc = await pdfjsLib.getDocument({ data: rawBytes }).promise;
    let curPage = 1;
    let scale = 1.1;
    let viewRot = 0;
    let showThumbs = true;
    let searchTerm = '';

    tools.innerHTML =
      `<button type="button" class="cdws-btn" id="pPrev">‹</button>` +
      `<input type="number" class="cdws-input" id="pNum" value="1" min="1" max="${pdfDoc.numPages}" style="width:48px;text-align:center;" />` +
      `<span style="font-size:11.5px;color:#94a3b8;">/ ${pdfDoc.numPages}</span>` +
      `<button type="button" class="cdws-btn" id="pNext">›</button>` +
      `<button type="button" class="cdws-btn" id="pZoomOut">−</button>` +
      `<button type="button" class="cdws-btn" id="pZoomIn">+</button>` +
      `<button type="button" class="cdws-btn" id="pFitW">Fit W</button>` +
      `<button type="button" class="cdws-btn" id="pFitP">Fit P</button>` +
      `<button type="button" class="cdws-btn" id="pThumbs">Thumbs</button>` +
      `<button type="button" class="cdws-btn" id="pPrint">Print</button>`;

    stage.innerHTML =
      `<div class="cdws-subbar">` +
        `<input type="search" class="cdws-input" id="pSearch" placeholder="Search PDF text…" style="width:155px;" />` +
        `<button type="button" class="cdws-btn" id="pRotate">Rotate +90°</button>` +
        `<button type="button" class="cdws-btn" id="pPageNums">Add Page #</button>` +
        `<button type="button" class="cdws-btn" id="pAnnotate">Annotate</button>` +
        `<button type="button" class="cdws-btn" id="pExtract">Extract</button>` +
        `<button type="button" class="cdws-btn" id="pSplit">Split</button>` +
        `<button type="button" class="cdws-btn" id="pMerge">Merge…</button>` +
        `<button type="button" class="cdws-btn is-danger" id="pDelPage">Del Page</button>` +
      `</div>` +
      `<div class="cdws-pdf-layout">` +
        `<div class="cdws-pdf-thumbs" id="pThumbsPane"></div>` +
        `<div class="cdws-pdf-canvas-scroll" id="pScroll"></div>` +
      `</div>`;

    const scroll = stage.querySelector('#pScroll');
    const thumbsPane = stage.querySelector('#pThumbsPane');

    const renderMainPage = async () => {
      scroll.innerHTML = '';
      const page = await pdfDoc.getPage(curPage);
      const vp = page.getViewport({ scale, rotation: viewRot });
      const box = document.createElement('div');
      box.className = 'cdws-pdf-page-box';
      box.style.width = `${vp.width}px`;
      box.style.height = `${vp.height}px`;
      const canvas = document.createElement('canvas');
      canvas.width = vp.width;
      canvas.height = vp.height;
      box.appendChild(canvas);
      const textLayer = document.createElement('div');
      textLayer.className = 'cdws-pdf-text-layer';
      box.appendChild(textLayer);
      scroll.appendChild(box);
      await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
      // Selectable & searchable text spans
      try {
        const tc = await page.getTextContent();
        const qLow = searchTerm.toLowerCase();
        tc.items.forEach((it) => {
          if (!it.str) return;
          const tx = pdfjsLib.Util.transform(vp.transform, it.transform);
          const span = document.createElement('span');
          const fontSize = Math.hypot(tx[0], tx[1]);
          span.textContent = it.str;
          span.style.left = `${tx[4]}px`;
          span.style.top = `${tx[5] - fontSize}px`;
          span.style.fontSize = `${fontSize}px`;
          if (qLow && it.str.toLowerCase().includes(qLow)) span.classList.add('cdws-pdf-hit');
          textLayer.appendChild(span);
        });
      } catch (e) {}
      tools.querySelector('#pNum').value = String(curPage);
      thumbsPane.querySelectorAll('.cdws-thumb-item').forEach((el) => el.classList.toggle('is-active', Number(el.dataset.p) === curPage));
      const fl = document.getElementById('cdwsFootLeft');
      if (fl) fl.textContent = `${tab.file.name} · Page ${curPage} of ${pdfDoc.numPages} · ${Math.round(scale * 100)}%`;
    };

    const renderThumbs = async () => {
      thumbsPane.innerHTML = '';
      for (let i = 1; i <= Math.min(pdfDoc.numPages, 40); i++) {
        const item = document.createElement('div');
        item.className = `cdws-thumb-item${i === curPage ? ' is-active' : ''}`;
        item.dataset.p = String(i);
        const pg = await pdfDoc.getPage(i);
        const vp = pg.getViewport({ scale: 0.16 });
        const cv = document.createElement('canvas');
        cv.width = vp.width; cv.height = vp.height;
        await pg.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise;
        item.appendChild(cv);
        const lbl = document.createElement('div');
        lbl.className = 'cdws-thumb-lbl'; lbl.textContent = String(i);
        item.appendChild(lbl);
        item.onclick = () => { curPage = i; renderMainPage(); };
        thumbsPane.appendChild(item);
      }
    };

    await renderMainPage();
    renderThumbs().catch(() => {});

    tools.querySelector('#pPrev').onclick = () => { if (curPage > 1) { curPage--; renderMainPage(); } };
    tools.querySelector('#pNext').onclick = () => { if (curPage < pdfDoc.numPages) { curPage++; renderMainPage(); } };
    tools.querySelector('#pNum').onchange = (e) => { curPage = Math.max(1, Math.min(pdfDoc.numPages, Number(e.target.value) || 1)); renderMainPage(); };
    tools.querySelector('#pZoomOut').onclick = () => { scale = Math.max(0.4, scale - 0.2); renderMainPage(); };
    tools.querySelector('#pZoomIn').onclick = () => { scale = Math.min(3, scale + 0.2); renderMainPage(); };
    tools.querySelector('#pFitW').onclick = async () => {
      const p = await pdfDoc.getPage(curPage);
      const base = p.getViewport({ scale: 1, rotation: viewRot });
      scale = Math.max(0.4, (scroll.clientWidth - 44) / base.width);
      renderMainPage();
    };
    tools.querySelector('#pFitP').onclick = async () => {
      const p = await pdfDoc.getPage(curPage);
      const base = p.getViewport({ scale: 1, rotation: viewRot });
      scale = Math.max(0.4, Math.min((scroll.clientWidth - 44) / base.width, (scroll.clientHeight - 40) / base.height));
      renderMainPage();
    };
    tools.querySelector('#pThumbs').onclick = () => { showThumbs = !showThumbs; thumbsPane.hidden = !showThumbs; };
    tools.querySelector('#pPrint').onclick = () => { window.open(tab.file.previewUrl, '_blank', 'noopener'); };

    stage.querySelector('#pSearch').onkeydown = async (e) => {
      if (e.key !== 'Enter') return;
      searchTerm = e.target.value.trim();
      if (!searchTerm) return renderMainPage();
      const hits = [];
      for (let i = 1; i <= pdfDoc.numPages; i++) {
        const pg = await pdfDoc.getPage(i);
        const tc = await pg.getTextContent();
        if (tc.items.map((x) => x.str).join(' ').toLowerCase().includes(searchTerm.toLowerCase())) hits.push(i);
      }
      if (hits.length) {
        curPage = hits[0];
        setBanner('ok', `Found "${searchTerm}" on page(s): ${hits.join(', ')}`);
      } else {
        setBanner('warn', `No matches found for "${searchTerm}".`);
      }
      renderMainPage();
    };

    const runPdfMutation = async (payload, openResult = false) => {
      setBanner('warn', 'Processing PDF with pdf-lib…');
      const res = await window.CogniStore.runFileOp({ ...payload, sourceFileId: tab.file.id, conversationId: tab.file.conversationId });
      if (!res.ok) return setBanner('err', res.error || 'PDF operation failed.');
      if (openResult && res.artifact) {
        setBanner('ok', `Created ${res.artifact.name}`);
        openFile(res.artifact.id);
      } else {
        setBanner('ok', `Saved new version v${res.artifact.currentVersion} (original preserved).`);
        openFile(tab.file.id, { forceReload: true });
      }
    };

    stage.querySelector('#pRotate').onclick = () => runPdfMutation({ op: 'pdf_rotate', angle: 90, saveAsNewVersion: true, label: 'Rotated +90°' });
    stage.querySelector('#pPageNums').onclick = () => runPdfMutation({ op: 'pdf_add_page_numbers', saveAsNewVersion: true, label: 'Added page numbers' });
    stage.querySelector('#pDelPage').onclick = () => {
      if (pdfDoc.numPages <= 1) return setBanner('warn', 'Cannot delete the only page of a PDF.');
      if (!window.confirm(`Delete page ${curPage} and save as a new version?`)) return;
      runPdfMutation({ op: 'pdf_delete_pages', pages: [curPage], saveAsNewVersion: true, label: `Deleted page ${curPage}` });
    };
    stage.querySelector('#pAnnotate').onclick = () => {
      const text = window.prompt(`Text annotation to add to page ${curPage}:`);
      if (!text) return;
      runPdfMutation({ op: 'pdf_annotate', annotation: { page: curPage, text, x: 48, y: 740, size: 12 }, saveAsNewVersion: true, label: `Annotated p.${curPage}` });
    };
    stage.querySelector('#pExtract').onclick = () => {
      const rng = window.prompt('Pages to extract (e.g. 1-2,4):', String(curPage));
      if (!rng) return;
      runPdfMutation({ op: 'pdf_extract_pages', pages: rng }, true);
    };
    stage.querySelector('#pSplit').onclick = async () => {
      const rng = window.prompt('Split ranges separated by semicolon (e.g. 1;2-3), or leave blank for 1 page per file:', '');
      if (rng === null) return;
      const ranges = rng.trim() ? rng.split(';').map((s) => s.trim()).filter(Boolean) : [];
      const res = await window.CogniStore.runFileOp({ op: 'pdf_split', sourceFileId: tab.file.id, ranges, conversationId: tab.file.conversationId });
      if (res.ok && res.artifacts) {
        setBanner('ok', `Split into ${res.artifacts.length} PDF files in your Library!`);
        if (res.artifacts[0]) openFile(res.artifacts[0].id);
      } else setBanner('err', res.error || 'Split failed.');
    };
    stage.querySelector('#pMerge').onclick = async () => {
      const all = await window.CogniStore.searchFiles('', 'pdf');
      const others = all.filter((f) => f.id !== tab.file.id);
      if (!others.length) return setBanner('warn', 'Upload another PDF first to merge.');
      const pickList = others.map((f, i) => `${i + 1}. ${f.name}`).join('\n');
      const choice = window.prompt(`Select PDF number to merge after "${tab.file.name}":\n${pickList}`, '1');
      const idx = Number(choice) - 1;
      if (!others[idx]) return;
      const res = await window.CogniStore.runFileOp({ op: 'pdf_merge', sourceFileIds: [tab.file.id, others[idx].id], title: `${tab.file.name.replace(/\.pdf$/i, '')}_merged`, conversationId: tab.file.conversationId });
      if (res.ok && res.artifact) { setBanner('ok', `Merged into ${res.artifact.name}`); openFile(res.artifact.id); }
      else setBanner('err', res.error || 'Merge failed.');
    };
  }

  // ==================== 2. WORD / DOCX EDITOR (Mammoth + DOMPurify + docx) ====================
  async function mountDocxEditor(tab, stage, tools) {
    await ensureDOMPurify();
    const mammoth = await ensureMammoth();
    const arrBuf = await apiFetchFileBytes(tab.file.previewUrl);
    const res = await mammoth.convertToHtml({ arrayBuffer: arrBuf });
    const warnings = (res.messages || []).map((m) => m.message).filter(Boolean);
    const cleanHtml = sanitizeHtml(res.value || '<p></p>');

    tools.innerHTML =
      `<button type="button" class="cdws-btn${tab.mode === 'preview' ? ' is-active' : ''}" id="dPrevBtn">Preview</button>` +
      `<button type="button" class="cdws-btn${tab.mode === 'edit' ? ' is-active' : ''}" id="dEditBtn">Edit</button>` +
      `<button type="button" class="cdws-btn is-primary" id="dSaveBtn">Save .docx</button>` +
      `<button type="button" class="cdws-btn" id="dSaveAsBtn">Save As</button>` +
      `<button type="button" class="cdws-btn" id="dExportPdfBtn">Export PDF</button>`;

    stage.innerHTML =
      (warnings.length ? `<div class="cdws-banner is-warn">Unsupported/converted Word notes: ${esc(warnings.slice(0, 3).join(' · '))}${warnings.length > 3 ? ` (+${warnings.length - 3} more)` : ''}</div>` : '') +
      `<div class="cdws-subbar" id="dFmtBar"${tab.mode === 'edit' ? '' : ' hidden'}>` +
        `<button type="button" class="cdws-btn" data-cmd="formatBlock" data-val="H1">H1</button>` +
        `<button type="button" class="cdws-btn" data-cmd="formatBlock" data-val="H2">H2</button>` +
        `<button type="button" class="cdws-btn" data-cmd="formatBlock" data-val="P">P</button>` +
        `<button type="button" class="cdws-btn" data-cmd="bold"><strong>B</strong></button>` +
        `<button type="button" class="cdws-btn" data-cmd="italic"><em>I</em></button>` +
        `<button type="button" class="cdws-btn" data-cmd="insertUnorderedList">• List</button>` +
        `<button type="button" class="cdws-btn" data-cmd="insertOrderedList">1. List</button>` +
        `<button type="button" class="cdws-btn" data-cmd="justifyLeft">Left</button>` +
        `<button type="button" class="cdws-btn" data-cmd="justifyCenter">Center</button>` +
        `<button type="button" class="cdws-btn" data-cmd="justifyRight">Right</button>` +
        `<button type="button" class="cdws-btn" id="dAddTable">+ Table</button>` +
        `<button type="button" class="cdws-btn" data-cmd="undo">Undo</button>` +
        `<button type="button" class="cdws-btn" data-cmd="redo">Redo</button>` +
      `</div>` +
      `<div class="cdws-docx-wrap"><div class="cdws-docx-paper" id="dPaper" contenteditable="${tab.mode === 'edit' ? 'true' : 'false'}">${cleanHtml}</div></div>`;

    const paper = stage.querySelector('#dPaper');
    const fmtBar = stage.querySelector('#dFmtBar');
    paper.addEventListener('input', () => markDirty(tab, true));

    tools.querySelector('#dPrevBtn').onclick = () => { tab.mode = 'preview'; paper.contentEditable = 'false'; fmtBar.hidden = true; tools.querySelector('#dPrevBtn').classList.add('is-active'); tools.querySelector('#dEditBtn').classList.remove('is-active'); };
    tools.querySelector('#dEditBtn').onclick = () => { tab.mode = 'edit'; paper.contentEditable = 'true'; fmtBar.hidden = false; tools.querySelector('#dEditBtn').classList.add('is-active'); tools.querySelector('#dPrevBtn').classList.remove('is-active'); paper.focus(); };
    fmtBar.querySelectorAll('[data-cmd]').forEach((b) => {
      b.onclick = () => { document.execCommand(b.dataset.cmd, false, b.dataset.val || null); paper.focus(); markDirty(tab, true); };
    });
    const addTbl = fmtBar.querySelector('#dAddTable');
    if (addTbl) addTbl.onclick = () => {
      document.execCommand('insertHTML', false, '<table><tr><th>Column 1</th><th>Column 2</th></tr><tr><td>Value 1</td><td>Value 2</td></tr></table>');
      markDirty(tab, true);
    };

    const serializePaperToBlocks = () => {
      const blocks = [];
      paper.childNodes.forEach((node) => {
        if (node.nodeType === 3) {
          const t = node.textContent.trim();
          if (t) blocks.push({ type: 'p', text: t });
          return;
        }
        if (node.nodeType !== 1) return;
        const tag = node.tagName.toUpperCase();
        const align = node.style && node.style.textAlign || '';
        const toMd = (el) => {
          let out = '';
          el.childNodes.forEach((ch) => {
            if (ch.nodeType === 3) out += ch.textContent;
            else if (ch.nodeType === 1) {
              const tg = ch.tagName.toUpperCase();
              if (tg === 'STRONG' || tg === 'B') out += `**${ch.textContent}**`;
              else if (tg === 'EM' || tg === 'I') out += `*${ch.textContent}*`;
              else out += toMd(ch);
            }
          });
          return out;
        };
        if (tag === 'H1') blocks.push({ type: 'heading', level: 1, text: node.textContent, align });
        else if (tag === 'H2') blocks.push({ type: 'heading', level: 2, text: node.textContent, align });
        else if (tag === 'H3') blocks.push({ type: 'heading', level: 3, text: node.textContent, align });
        else if (tag === 'UL') node.querySelectorAll('li').forEach((li) => blocks.push({ type: 'bullet', text: toMd(li) }));
        else if (tag === 'OL') node.querySelectorAll('li').forEach((li, i) => blocks.push({ type: 'numbered', index: i + 1, text: toMd(li) }));
        else if (tag === 'TABLE') {
          const rows = Array.from(node.querySelectorAll('tr')).map((tr) => Array.from(tr.querySelectorAll('th,td')).map((c) => toMd(c)));
          if (rows.length) blocks.push({ type: 'table', rows });
        } else {
          const txt = toMd(node).trim();
          if (txt) blocks.push({ type: 'p', text: txt, align });
        }
      });
      return blocks;
    };

    tools.querySelector('#dSaveBtn').onclick = async () => {
      const blocks = serializePaperToBlocks();
      const resSave = await window.CogniStore.runFileOp({
        op: 'create_docx',
        sourceFileId: tab.file.id,
        title: '',
        blocks,
        saveAsNewVersion: true,
        label: `Edited v${tab.file.currentVersion + 1}`,
      });
      if (resSave.ok && resSave.artifact) {
        tab.file = resSave.artifact;
        markDirty(tab, false);
        setBanner('ok', `Saved new DOCX version v${tab.file.currentVersion} (original preserved). Note: complex Word-only layouts such as macros/floating shapes are not retained.`);
      } else setBanner('err', resSave.error || 'DOCX save failed.');
    };
    tools.querySelector('#dSaveAsBtn').onclick = () => saveAsNewFile(tab, async () => {
      await ensureDocxLib();
      const blocks = serializePaperToBlocks();
      const { Document, Packer, Paragraph, HeadingLevel, TextRun } = window.docx;
      const children = blocks.map((b) => b.type === 'heading'
        ? new Paragraph({ text: b.text, heading: b.level === 1 ? HeadingLevel.HEADING_1 : HeadingLevel.HEADING_2 })
        : new Paragraph({ children: [new TextRun(b.text || '')] }));
      return Packer.toBlob(new Document({ sections: [{ children }] }));
    });
    tools.querySelector('#dExportPdfBtn').onclick = async () => {
      const out = await window.CogniStore.runFileOp({ op: 'docx_to_pdf', sourceFileId: tab.file.id, conversationId: tab.file.conversationId });
      if (out.ok && out.artifact) { setBanner('ok', 'Exported PDF (text flattened).'); openFile(out.artifact.id); }
      else setBanner('err', out.error || 'PDF export failed.');
    };
  }

  // ==================== 3. EXCEL & CSV EDITOR (SheetJS CE 0.20.3) ====================
  async function mountSpreadsheetEditor(tab, stage, tools) {
    const XLSX = await ensureXLSX();
    const isCsv = String(tab.file.ext).toLowerCase() === 'csv';
    let wb;
    if (isCsv) {
      wb = XLSX.read(tab.details.textContent || 'Col A,Col B\n,', { type: 'string' });
    } else {
      const bytes = await apiFetchFileBytes(tab.file.previewUrl);
      wb = XLSX.read(bytes, { type: 'array', cellFormula: true });
    }
    const sheets = wb.SheetNames.map((name) => {
      const ws = wb.Sheets[name];
      const aoa = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', blankrows: false });
      return { name, rows: aoa.length ? aoa : [['Column A', 'Column B'], ['', '']] };
    });
    let activeSheet = 0;
    let selR = 0, selC = 0;
    let filterText = '';
    let sortDir = 1;
    let showChart = false;

    const getCur = () => sheets[activeSheet];

    const renderGridView = () => {
      const cur = getCur();
      const rows = cur.rows;
      const colCount = Math.max(1, rows.reduce((m, r) => Math.max(m, r.length), 0));
      // Duplicate detection
      const seen = new Map();
      const dupRows = new Set();
      for (let r = 1; r < rows.length; r++) {
        const key = JSON.stringify(rows[r].map((v) => String(v ?? '').trim().toLowerCase()));
        if (seen.has(key)) dupRows.add(r);
        else seen.set(key, r);
      }
      const fLow = filterText.toLowerCase();
      const fxRef = `${idxToCol(selC)}${selR + 1}`;
      const fxVal = (rows[selR] && rows[selR][selC] !== undefined) ? String(rows[selR][selC]) : '';

      stage.innerHTML =
        `<div class="cdws-subbar">` +
          `<input type="search" class="cdws-input" id="sFilter" placeholder="Filter rows…" value="${esc(filterText)}" style="width:130px;" />` +
          `<button type="button" class="cdws-btn" id="sAddRow">+ Row</button>` +
          `<button type="button" class="cdws-btn" id="sAddCol">+ Col</button>` +
          `<button type="button" class="cdws-btn" id="sDelRow">Del Row</button>` +
          `<button type="button" class="cdws-btn" id="sDedupe">Dedupe (${dupRows.size})</button>` +
          `<button type="button" class="cdws-btn" id="sChartBtn">${showChart ? 'Hide Chart' : 'Chart'}</button>` +
          `<span style="font-size:11px;color:#94a3b8;margin-left:auto;">${rows.length} rows · ${colCount} cols${dupRows.size ? ` · ${dupRows.size} dup` : ''}</span>` +
        `</div>` +
        `<div class="cdws-fx-bar">` +
          `<span class="cdws-fx-cell">${esc(fxRef)}</span>` +
          `<span style="color:#64748b;font-family:'DM Mono',monospace;">fx</span>` +
          `<input type="text" class="cdws-fx-input" id="sFxInput" value="${esc(fxVal)}" placeholder="Value or =SUM(A2:A5) / =AVERAGE(...) / =A2+B2" />` +
        `</div>` +
        `<div class="cdws-grid-scroll"><table class="cdws-grid"><thead><tr><th style="min-width:34px;">#</th>` +
          Array.from({ length: colCount }, (_, c) => `<th data-sort-col="${c}" title="Click to sort">${esc(idxToCol(c))}</th>`).join('') +
        `</tr></thead><tbody>` +
          rows.map((r, rIdx) => {
            if (rIdx > 0 && fLow && !r.some((v) => String(v ?? '').toLowerCase().includes(fLow))) return '';
            return `<tr class="${dupRows.has(rIdx) ? 'is-dup' : ''}"><td class="is-rownum">${rIdx + 1}</td>` +
              Array.from({ length: colCount }, (_, cIdx) => {
                const raw = r[cIdx] !== undefined ? r[cIdx] : '';
                const disp = typeof raw === 'string' && raw.startsWith('=') ? evalSafeFormula(raw, rows) : raw;
                const invalid = String(disp).startsWith('#');
                return `<td class="${rIdx === selR && cIdx === selC ? 'is-selected' : ''}${invalid ? ' is-invalid' : ''}" data-r="${rIdx}" data-c="${cIdx}" title="${esc(raw)}">${esc(disp)}</td>`;
              }).join('') +
            `</tr>`;
          }).join('') +
        `</tbody></table></div>` +
        (showChart ? `<div class="cdws-chart-box" id="sChartBox"></div>` : '') +
        `<div class="cdws-sheet-tabs">` +
          sheets.map((s, idx) => `<button type="button" class="cdws-btn${idx === activeSheet ? ' is-active' : ''}" data-sheet-idx="${idx}">${esc(s.name)}</button>`).join('') +
          `<button type="button" class="cdws-btn" id="sAddSheet">+ Sheet</button>` +
        `</div>`;

      // Bind sheet interactions
      stage.querySelector('#sFilter').onkeydown = (e) => { if (e.key === 'Enter') { filterText = e.target.value.trim(); renderGridView(); } };
      stage.querySelector('#sAddRow').onclick = () => { pushUndo(tab, JSON.stringify(sheets)); cur.rows.push(new Array(colCount).fill('')); markDirty(tab, true); renderGridView(); };
      stage.querySelector('#sAddCol').onclick = () => { pushUndo(tab, JSON.stringify(sheets)); cur.rows.forEach((r, i) => r.push(i === 0 ? `Col ${idxToCol(colCount)}` : '')); markDirty(tab, true); renderGridView(); };
      stage.querySelector('#sDelRow').onclick = () => { if (selR >= 0 && cur.rows.length > 1) { pushUndo(tab, JSON.stringify(sheets)); cur.rows.splice(selR, 1); selR = Math.max(0, selR - 1); markDirty(tab, true); renderGridView(); } };
      stage.querySelector('#sDedupe').onclick = () => {
        pushUndo(tab, JSON.stringify(sheets));
        const kept = [cur.rows[0]];
        for (let r = 1; r < cur.rows.length; r++) if (!dupRows.has(r)) kept.push(cur.rows[r]);
        const rem = cur.rows.length - kept.length;
        cur.rows = kept;
        markDirty(tab, true);
        setBanner('ok', `Removed ${rem} duplicate row(s). Click Save to persist new version.`);
        renderGridView();
      };
      stage.querySelector('#sChartBtn').onclick = () => { showChart = !showChart; renderGridView(); };
      stage.querySelector('#sAddSheet').onclick = () => {
        const name = window.prompt('New sheet name:', `Sheet${sheets.length + 1}`);
        if (!name) return;
        sheets.push({ name: name.slice(0, 31), rows: [['Header 1', 'Header 2'], ['', '']] });
        activeSheet = sheets.length - 1;
        markDirty(tab, true);
        renderGridView();
      };
      stage.querySelectorAll('[data-sheet-idx]').forEach((b) => { b.onclick = () => { activeSheet = Number(b.dataset.sheetIdx); selR = 0; selC = 0; renderGridView(); }; });
      stage.querySelectorAll('[data-sort-col]').forEach((th) => {
        th.onclick = () => {
          const col = Number(th.dataset.sortCol);
          pushUndo(tab, JSON.stringify(sheets));
          const [hdr, ...body] = cur.rows;
          sortDir *= -1;
          body.sort((a, b) => String(a[col] ?? '').localeCompare(String(b[col] ?? ''), undefined, { numeric: true }) * sortDir);
          cur.rows = [hdr, ...body];
          markDirty(tab, true);
          renderGridView();
        };
      });
      stage.querySelectorAll('[data-r][data-c]').forEach((td) => {
        td.onclick = () => { selR = Number(td.dataset.r); selC = Number(td.dataset.c); renderGridView(); stage.querySelector('#sFxInput').focus(); };
        td.ondblclick = () => { td.contentEditable = 'true'; td.focus(); td.textContent = String(cur.rows[Number(td.dataset.r)][Number(td.dataset.c)] ?? ''); td.onblur = () => { pushUndo(tab, JSON.stringify(sheets)); cur.rows[Number(td.dataset.r)][Number(td.dataset.c)] = td.textContent; markDirty(tab, true); renderGridView(); }; };
      });
      const fx = stage.querySelector('#sFxInput');
      fx.onchange = () => {
        pushUndo(tab, JSON.stringify(sheets));
        while (cur.rows[selR].length <= selC) cur.rows[selR].push('');
        cur.rows[selR][selC] = fx.value;
        markDirty(tab, true);
        renderGridView();
      };
      if (showChart) renderSimpleBarChart(stage.querySelector('#sChartBox'), cur.rows);
    };

    const renderSimpleBarChart = (box, rows) => {
      if (!box || rows.length < 2) return;
      const numCol = rows[0].findIndex((_, c) => rows.slice(1).some((r) => Number.isFinite(Number(String(r[c] ?? '').replace(/[$,\s]/g, ''))) && String(r[c] ?? '').trim() !== ''));
      if (numCol < 0) { box.innerHTML = '<div style="color:#94a3b8;font-size:12px;">No numeric column detected for chart.</div>'; return; }
      const vals = rows.slice(1, 21).map((r, i) => ({ label: String(r[0] || `R${i + 2}`).slice(0, 14), val: Number(String(r[numCol] ?? '').replace(/[$,\s]/g, '')) || 0 }));
      const max = Math.max(1, ...vals.map((v) => Math.abs(v.val)));
      const w = 520, h = 130, bw = Math.max(14, Math.floor((w - 40) / vals.length) - 6);
      box.innerHTML = `<div style="font-size:11px;color:#94a3b8;margin-bottom:4px;">Bar chart: ${esc(rows[0][numCol] || idxToCol(numCol))}</div>` +
        `<svg viewBox="0 0 ${w} ${h + 22}" style="width:100%;max-width:640px;height:auto;">` +
        vals.map((v, i) => {
          const bh = Math.round((Math.abs(v.val) / max) * (h - 24));
          const x = 20 + i * (bw + 6);
          const y = h - bh - 4;
          return `<rect x="${x}" y="${y}" width="${bw}" height="${Math.max(2, bh)}" rx="3" fill="#38bdf8" /><text x="${x + bw / 2}" y="${y - 4}" fill="#e2e8f0" font-size="9" text-anchor="middle">${esc(v.val)}</text><text x="${x + bw / 2}" y="${h + 12}" fill="#94a3b8" font-size="8.5" text-anchor="middle">${esc(v.label)}</text>`;
        }).join('') + `</svg>`;
    };

    const buildWbBlob = (fmt = 'xlsx') => {
      const outWb = XLSX.utils.book_new();
      sheets.forEach((s) => {
        const aoa = s.rows.map((r) => r.map((v) => (typeof v === 'string' && v.startsWith('=') ? { t: 'n', f: v.slice(1) } : v)));
        const ws = XLSX.utils.aoa_to_sheet(aoa);
        aoa.forEach((row, rIdx) => row.forEach((cell, cIdx) => {
          if (cell && typeof cell === 'object' && cell.f) ws[XLSX.utils.encode_cell({ r: rIdx, c: cIdx })] = { t: 'n', f: cell.f };
        }));
        XLSX.utils.book_append_sheet(outWb, ws, s.name.slice(0, 31));
      });
      if (fmt === 'csv') return new Blob([XLSX.utils.sheet_to_csv(outWb.Sheets[outWb.SheetNames[0]])], { type: 'text/csv' });
      return new Blob([XLSX.write(outWb, { type: 'array', bookType: 'xlsx' })], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    };

    tools.innerHTML =
      `<button type="button" class="cdws-btn" id="sUndo">Undo</button>` +
      `<button type="button" class="cdws-btn is-primary" id="sSave">Save</button>` +
      `<button type="button" class="cdws-btn" id="sSaveAs">Save As</button>` +
      `<button type="button" class="cdws-btn" id="sExpXlsx">Export .xlsx</button>` +
      `<button type="button" class="cdws-btn" id="sExpCsv">Export .csv</button>`;

    tools.querySelector('#sUndo').onclick = () => {
      if (!tab.undoStack.length) return;
      const snap = JSON.parse(tab.undoStack.pop());
      sheets.length = 0; snap.forEach((s) => sheets.push(s));
      renderGridView();
    };
    tools.querySelector('#sSave').onclick = async () => {
      const blob = buildWbBlob(isCsv ? 'csv' : 'xlsx');
      const b64 = await blobToBase64(blob);
      const saved = await window.CogniStore.saveFileVersion(tab.file.id, { contentBase64: b64, label: `Edited v${tab.file.currentVersion + 1}` });
      if (saved && saved.file) { tab.file = saved.file; markDirty(tab, false); setBanner('ok', `Saved version v${tab.file.currentVersion} (formulas preserved; basic SUM/AVG/MIN/MAX/COUNT & arithmetic evaluated safely in preview).`); }
      else setBanner('err', 'Save failed.');
    };
    tools.querySelector('#sSaveAs').onclick = () => saveAsNewFile(tab, () => buildWbBlob(isCsv ? 'csv' : 'xlsx'));
    tools.querySelector('#sExpXlsx').onclick = async () => {
      const out = await window.CogniStore.runFileOp({ op: 'create_xlsx', title: tab.file.name.replace(/\.[^.]+$/, ''), sheets, sourceFileId: tab.file.id, conversationId: tab.file.conversationId });
      if (out.ok && out.artifact) { setBanner('ok', `Exported ${out.artifact.name}`); openFile(out.artifact.id); }
      else setBanner('err', out.error || 'XLSX export failed.');
    };
    tools.querySelector('#sExpCsv').onclick = () => {
      const blob = buildWbBlob('csv');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = `${tab.file.name.replace(/\.[^.]+$/, '')}.csv`; a.click();
    };

    renderGridView();
  }

  // ==================== 4. POWERPOINT WORKSPACE (PptxGenJS v4) ====================
  async function mountPptxEditor(tab, stage, tools) {
    await ensurePptxGen();
    const info = await window.CogniStore.runFileOp({ op: 'pptx_inspect', sourceFileId: tab.file.id });
    const slides = (info.ok && Array.isArray(info.slides) && info.slides.length)
      ? info.slides.map((s) => ({ title: s.title || 'Slide', bullets: Array.isArray(s.bullets) ? s.bullets : [], notes: '', imageData: '' }))
      : [{ title: tab.file.name.replace(/\.pptx$/i, ''), bullets: ['Add your content here'], notes: '', imageData: '' }];
    let activeIdx = 0;

    tools.innerHTML =
      `<button type="button" class="cdws-btn" id="ppAdd">+ Slide</button>` +
      `<button type="button" class="cdws-btn" id="ppUp">↑</button>` +
      `<button type="button" class="cdws-btn" id="ppDown">↓</button>` +
      `<button type="button" class="cdws-btn is-danger" id="ppDel">Delete</button>` +
      `<button type="button" class="cdws-btn is-primary" id="ppSave">Save .pptx</button>` +
      `<button type="button" class="cdws-btn" id="ppSaveAs">Save As</button>`;

    const renderPpt = () => {
      const sl = slides[activeIdx] || slides[0];
      stage.innerHTML =
        `<div class="cdws-banner is-warn">PPTX XML text extracted honestly. Exporting saves a clean PptxGenJS deck (original file remains in version history; complex imported animations/layouts are not visually re-rendered).</div>` +
        `<div class="cdws-ppt-layout">` +
          `<div class="cdws-ppt-rail">` +
            slides.map((s, i) => `<div class="cdws-slide-thumb${i === activeIdx ? ' is-active' : ''}" data-sidx="${i}"><div class="cdws-slide-thumb-num">SLIDE ${i + 1}</div><div class="cdws-slide-thumb-ttl">${esc(s.title)}</div></div>`).join('') +
          `</div>` +
          `<div class="cdws-ppt-main">` +
            `<div class="cdws-slide-preview"><h2>${esc(sl.title)}</h2><ul>${sl.bullets.map((b) => `<li>${esc(b)}</li>`).join('')}</ul>${sl.imageData ? `<img class="cdws-slide-preview-img" src="${esc(sl.imageData)}" alt="Slide image" />` : ''}</div>` +
            `<div class="cdws-slide-editor-form">` +
              `<input class="cdws-input" id="ppTitle" value="${esc(sl.title)}" placeholder="Slide title" />` +
              `<textarea id="ppBullets" placeholder="One bullet per line…">${esc(sl.bullets.join('\n'))}</textarea>` +
              `<input class="cdws-input" id="ppNotes" value="${esc(sl.notes || '')}" placeholder="Speaker notes (optional)" />` +
              `<label class="cdws-btn" style="align-self:flex-start;cursor:pointer;">+ Attach Slide Image (PNG/JPG)<input type="file" id="ppImg" accept="image/png,image/jpeg" hidden /></label>` +
            `</div>` +
          `</div>` +
        `</div>`;

      stage.querySelectorAll('[data-sidx]').forEach((el) => { el.onclick = () => { activeIdx = Number(el.dataset.sidx); renderPpt(); }; });
      stage.querySelector('#ppTitle').oninput = (e) => { sl.title = e.target.value; markDirty(tab, true); stage.querySelector('.cdws-slide-preview h2').textContent = sl.title; };
      stage.querySelector('#ppBullets').oninput = (e) => { sl.bullets = e.target.value.split('\n').filter(Boolean); markDirty(tab, true); stage.querySelector('.cdws-slide-preview ul').innerHTML = sl.bullets.map((b) => `<li>${esc(b)}</li>`).join(''); };
      stage.querySelector('#ppNotes').oninput = (e) => { sl.notes = e.target.value; markDirty(tab, true); };
      stage.querySelector('#ppImg').onchange = async (e) => {
        const f = e.target.files && e.target.files[0];
        if (!f) return;
        sl.imageData = await blobToBase64(f);
        markDirty(tab, true);
        renderPpt();
      };
    };

    tools.querySelector('#ppAdd').onclick = () => { slides.push({ title: `Slide ${slides.length + 1}`, bullets: ['Key point'], notes: '', imageData: '' }); activeIdx = slides.length - 1; markDirty(tab, true); renderPpt(); };
    tools.querySelector('#ppDel').onclick = () => { if (slides.length <= 1) return; slides.splice(activeIdx, 1); activeIdx = Math.max(0, activeIdx - 1); markDirty(tab, true); renderPpt(); };
    tools.querySelector('#ppUp').onclick = () => { if (activeIdx > 0) { const [m] = slides.splice(activeIdx, 1); slides.splice(activeIdx - 1, 0, m); activeIdx--; markDirty(tab, true); renderPpt(); } };
    tools.querySelector('#ppDown').onclick = () => { if (activeIdx < slides.length - 1) { const [m] = slides.splice(activeIdx, 1); slides.splice(activeIdx + 1, 0, m); activeIdx++; markDirty(tab, true); renderPpt(); } };
    tools.querySelector('#ppSave').onclick = async () => {
      const out = await window.CogniStore.runFileOp({ op: 'create_pptx', sourceFileId: tab.file.id, title: tab.file.name.replace(/\.pptx$/i, ''), slides, saveAsNewVersion: true, label: `Edited v${tab.file.currentVersion + 1}` });
      if (out.ok && out.artifact) { tab.file = out.artifact; markDirty(tab, false); setBanner('ok', `Saved new PPTX version v${tab.file.currentVersion}.`); }
      else setBanner('err', out.error || 'PPTX save failed.');
    };
    tools.querySelector('#ppSaveAs').onclick = () => saveAsNewFile(tab, async () => {
      const PptxGenJS = await ensurePptxGen();
      const pres = new PptxGenJS();
      slides.forEach((s) => {
        const sl = pres.addSlide();
        sl.background = { color: '0F172A' };
        sl.addText(s.title || 'Slide', { x: 0.6, y: 0.5, w: 8.8, h: 0.8, fontSize: 28, bold: true, color: 'F8FAFC' });
        if (s.bullets.length) sl.addText(s.bullets.map((b) => ({ text: b, options: { bullet: true, breakLine: true, fontSize: 17, color: 'E2E8F0' } })), { x: 0.7, y: 1.5, w: 8.5, h: 3.6 });
      });
      return pres.write({ outputType: 'blob' });
    });

    renderPpt();
  }

  // ==================== 5. IMAGE EDITOR (Cropper.js v2.3.1) ====================
  async function mountImageEditor(tab, stage, tools) {
    await ensureCropper();
    const isGif = String(tab.file.ext).toLowerCase() === 'gif';
    let rotDeg = 0, flipX = 1, flipY = 1, cropEnabled = false;
    let cropperInst = null;

    tools.innerHTML =
      `<button type="button" class="cdws-btn" id="imCropBtn">Crop</button>` +
      `<button type="button" class="cdws-btn" id="imRotL">↺ -90°</button>` +
      `<button type="button" class="cdws-btn" id="imRotR">↻ +90°</button>` +
      `<button type="button" class="cdws-btn" id="imFlipH">Flip H</button>` +
      `<button type="button" class="cdws-btn" id="imFlipV">Flip V</button>` +
      `<button type="button" class="cdws-btn is-primary" id="imSave">Save Version</button>` +
      (/^(?:png|jpe?g)$/i.test(tab.file.ext) ? `<button type="button" class="cdws-btn" id="imToPdf">To PDF</button>` : '');

    stage.innerHTML =
      (isGif ? `<div class="cdws-banner is-warn">GIF preview is live. Saving edits exports a single static frame (PNG/JPEG/WEBP).</div>` : '') +
      `<div class="cdws-subbar">` +
        `<label style="font-size:11px;color:#94a3b8;">W <input type="number" class="cdws-input" id="imW" placeholder="orig" style="width:64px;" /></label>` +
        `<label style="font-size:11px;color:#94a3b8;">H <input type="number" class="cdws-input" id="imH" placeholder="orig" style="width:64px;" /></label>` +
        `<select class="cdws-select" id="imFmt"><option value="image/png">PNG</option><option value="image/jpeg">JPEG</option><option value="image/webp">WEBP</option></select>` +
        `<label style="font-size:11px;color:#94a3b8;">Quality <input type="range" id="imQ" min="20" max="100" value="90" style="width:80px;vertical-align:middle;" /> <span id="imQLbl">90%</span></label>` +
      `</div>` +
      `<div class="cdws-img-stage" id="imStage"><img id="imEl" src="${esc(tab.file.previewUrl)}" alt="${esc(tab.file.name)}" crossorigin="anonymous" /></div>`;

    const imgEl = stage.querySelector('#imEl');
    const qInput = stage.querySelector('#imQ');
    const qLbl = stage.querySelector('#imQLbl');
    const fmtSel = stage.querySelector('#imFmt');
    if (/jpe?g/i.test(tab.file.ext)) fmtSel.value = 'image/jpeg';
    else if (/webp/i.test(tab.file.ext)) fmtSel.value = 'image/webp';
    qInput.oninput = () => { qLbl.textContent = `${qInput.value}%`; };

    const applyPreviewTransform = () => {
      imgEl.style.transform = `rotate(${rotDeg}deg) scale(${flipX}, ${flipY})`;
    };

    const exportCanvasBlob = async () => {
      const mime = fmtSel.value;
      const quality = Number(qInput.value) / 100;
      const reqW = Number(stage.querySelector('#imW').value) || 0;
      const reqH = Number(stage.querySelector('#imH').value) || 0;
      let srcCanvas;
      if (cropperInst && typeof cropperInst.getCropperSelection === 'function') {
        const sel = cropperInst.getCropperSelection();
        srcCanvas = await sel.$toCanvas();
      } else {
        const swap = Math.abs(rotDeg % 180) === 90;
        const nw = imgEl.naturalWidth || 800;
        const nh = imgEl.naturalHeight || 600;
        srcCanvas = document.createElement('canvas');
        srcCanvas.width = swap ? nh : nw;
        srcCanvas.height = swap ? nw : nh;
        const ctx = srcCanvas.getContext('2d');
        ctx.translate(srcCanvas.width / 2, srcCanvas.height / 2);
        ctx.rotate((rotDeg * Math.PI) / 180);
        ctx.scale(flipX, flipY);
        ctx.drawImage(imgEl, -nw / 2, -nh / 2);
      }
      if (reqW > 0 || reqH > 0) {
        const tw = reqW > 0 ? reqW : Math.round((srcCanvas.width / srcCanvas.height) * reqH);
        const th = reqH > 0 ? reqH : Math.round((srcCanvas.height / srcCanvas.width) * reqW);
        const out = document.createElement('canvas');
        out.width = tw; out.height = th;
        out.getContext('2d').drawImage(srcCanvas, 0, 0, tw, th);
        srcCanvas = out;
      }
      return new Promise((resolve) => srcCanvas.toBlob(resolve, mime, quality));
    };

    tools.querySelector('#imCropBtn').onclick = () => {
      if (!cropEnabled && window.Cropper) {
        cropEnabled = true;
        cropperInst = new window.Cropper.default ? new window.Cropper.default(imgEl) : new window.Cropper(imgEl);
        tools.querySelector('#imCropBtn').classList.add('is-active');
        setBanner('ok', 'Drag handles to crop, then click Save Version.');
      } else if (cropperInst) {
        if (typeof cropperInst.destroy === 'function') cropperInst.destroy();
        cropperInst = null; cropEnabled = false;
        tools.querySelector('#imCropBtn').classList.remove('is-active');
      }
    };
    tools.querySelector('#imRotL').onclick = () => { rotDeg = (rotDeg - 90) % 360; applyPreviewTransform(); markDirty(tab, true); };
    tools.querySelector('#imRotR').onclick = () => { rotDeg = (rotDeg + 90) % 360; applyPreviewTransform(); markDirty(tab, true); };
    tools.querySelector('#imFlipH').onclick = () => { flipX *= -1; applyPreviewTransform(); markDirty(tab, true); };
    tools.querySelector('#imFlipV').onclick = () => { flipY *= -1; applyPreviewTransform(); markDirty(tab, true); };
    tools.querySelector('#imSave').onclick = async () => {
      const blob = await exportCanvasBlob();
      if (!blob) return setBanner('err', 'Image export failed.');
      const b64 = await blobToBase64(blob);
      const saved = await window.CogniStore.saveFileVersion(tab.file.id, { contentBase64: b64, label: `Edited (${fmtSize(blob.size)})` });
      if (saved && saved.file) { tab.file = saved.file; markDirty(tab, false); setBanner('ok', `Saved image v${tab.file.currentVersion} (${fmtSize(blob.size)}). Original preserved!`); }
      else setBanner('err', 'Save failed.');
    };
    const toPdfBtn = tools.querySelector('#imToPdf');
    if (toPdfBtn) toPdfBtn.onclick = async () => {
      const out = await window.CogniStore.runFileOp({ op: 'image_to_pdf', sourceFileId: tab.file.id, conversationId: tab.file.conversationId, title: tab.file.name });
      if (out.ok && out.artifact) { setBanner('ok', `Created ${out.artifact.name}`); openFile(out.artifact.id); }
      else setBanner('err', out.error || 'Image-to-PDF failed.');
    };
  }

  // ==================== 6. CODE EDITOR (CodeMirror 6 + honest offline fallback) ====================
  async function mountCodeOrTextEditor(tab, stage, tools) {
    let curText = tab.details.textContent || '';
    const ext = String(tab.file.ext || 'txt').toLowerCase();
    let getCode = () => curText;
    let setCode = (v) => { curText = v; };

    tools.innerHTML =
      `<select class="cdws-select" id="cLang"><option value="js">JS/TS</option><option value="py">Python</option><option value="html">HTML</option><option value="css">CSS</option><option value="json">JSON</option><option value="txt">Plain/Other</option></select>` +
      `<button type="button" class="cdws-btn" id="cFormat">Format</button>` +
      `<button type="button" class="cdws-btn is-primary" id="cSave">Save</button>` +
      `<button type="button" class="cdws-btn" id="cSaveAs">Save As</button>` +
      `<button type="button" class="cdws-btn" id="cExpPdf">Export PDF</button>` +
      `<button type="button" class="cdws-btn" id="cExpDocx">Export DOCX</button>`;

    const langSel = tools.querySelector('#cLang');
    if (ext === 'py') langSel.value = 'py';
    else if (ext === 'html' || ext === 'xml') langSel.value = 'html';
    else if (ext === 'css') langSel.value = 'css';
    else if (ext === 'json') langSel.value = 'json';
    else if (/^(?:js|ts|mjs|cjs)$/.test(ext)) langSel.value = 'js';
    else langSel.value = 'txt';

    stage.innerHTML = `<div class="cdws-code-mount" id="cMount"></div>`;
    const mount = stage.querySelector('#cMount');
    const cm6 = await ensureCodeMirror6();

    if (cm6) {
      const langExt = () => {
        if (langSel.value === 'py') return cm6.pyLang.python();
        if (langSel.value === 'html') return cm6.htmlLang.html();
        if (langSel.value === 'css') return cm6.cssLang.css();
        if (langSel.value === 'json') return cm6.jsonLang.json();
        return cm6.jsLang.javascript();
      };
      const cmView = new cm6.view.EditorView({
        doc: curText,
        extensions: [
          cm6.cm.basicSetup,
          cm6.oneDark.oneDark,
          langExt(),
          cm6.view.EditorView.updateListener.of((u) => { if (u.docChanged) markDirty(tab, true); }),
        ],
        parent: mount,
      });
      getCode = () => cmView.state.doc.toString();
      setCode = (val) => cmView.dispatch({ changes: { from: 0, to: cmView.state.doc.length, insert: val } });
      const fl = document.getElementById('cdwsFootRight');
      if (fl) fl.textContent = 'CodeMirror 6 active · Upload code is never executed on server';
    } else {
      mount.innerHTML = `<textarea class="cdws-code-fallback" id="cFallback" spellcheck="false"></textarea>`;
      const ta = mount.querySelector('#cFallback');
      ta.value = curText;
      ta.oninput = () => markDirty(tab, true);
      getCode = () => ta.value;
      setCode = (val) => { ta.value = val; };
      const fl = document.getElementById('cdwsFootRight');
      if (fl) fl.textContent = 'Offline editor mode (CodeMirror 6 CDN unavailable)';
    }

    tools.querySelector('#cFormat').onclick = () => {
      const val = getCode();
      if (langSel.value === 'json') {
        try { setCode(JSON.stringify(JSON.parse(val), null, 2)); markDirty(tab, true); setBanner('ok', 'Formatted JSON.'); }
        catch (e) { setBanner('err', `Invalid JSON: ${e.message}`); }
      } else {
        setCode(val.replace(/[ \t]+$/gm, '').replace(/\t/g, '  '));
        markDirty(tab, true);
        setBanner('ok', 'Trimmed trailing spaces & normalized tabs to 2 spaces.');
      }
    };
    tools.querySelector('#cSave').onclick = async () => {
      const saved = await window.CogniStore.saveFileVersion(tab.file.id, { contentText: getCode(), label: `Edited v${tab.file.currentVersion + 1}` });
      if (saved && saved.file) { tab.file = saved.file; markDirty(tab, false); setBanner('ok', `Saved version v${tab.file.currentVersion}.`); }
      else setBanner('err', 'Save failed.');
    };
    tools.querySelector('#cSaveAs').onclick = () => saveAsNewFile(tab, () => new Blob([getCode()], { type: 'text/plain' }));
    tools.querySelector('#cExpPdf').onclick = async () => {
      const out = await window.CogniStore.runFileOp({ op: 'create_pdf', title: tab.file.name, content: getCode(), sourceFileId: tab.file.id, conversationId: tab.file.conversationId });
      if (out.ok && out.artifact) openFile(out.artifact.id);
    };
    tools.querySelector('#cExpDocx').onclick = async () => {
      const out = await window.CogniStore.runFileOp({ op: 'create_docx', title: tab.file.name, content: getCode(), sourceFileId: tab.file.id, conversationId: tab.file.conversationId });
      if (out.ok && out.artifact) openFile(out.artifact.id);
    };
  }

  function mountUnsupportedFallback(tab, stage) {
    stage.innerHTML =
      `<div style="padding:32px;text-align:center;margin:auto;max-width:440px;">` +
        `<div class="cdws-pill-ver" style="display:inline-block;margin-bottom:10px;">${esc((tab.file.ext || 'FILE').toUpperCase())}</div>` +
        `<h3 style="margin:6px 0;">${esc(tab.file.name)}</h3>` +
        `<p style="color:#94a3b8;line-height:1.5;">Inline editing is not supported for .${esc(tab.file.ext)} files yet. Your file is stored durably (${esc(fmtSize(tab.file.sizeBytes))} · v${tab.file.currentVersion}) and ready to download.</p>` +
        `<a class="cdws-btn is-primary" href="${esc(tab.file.downloadUrl)}" download="${esc(tab.file.name)}">Download File</a>` +
      `</div>`;
  }

  // ==================== NATURAL-LANGUAGE FILE OPERATION ROUTER ====================
  async function runNaturalLanguageOp(promptText, fileIdOverride = '') {
    const q = String(promptText || '').toLowerCase();
    const tab = fileIdOverride ? state.tabs.find((t) => t.id === fileIdOverride) : getActiveTab();
    const fileId = fileIdOverride || (tab && tab.file && tab.file.id) || '';
    if (!fileId) return { handled: false, reason: 'no_active_file' };

    const details = (tab && tab.details) || await window.CogniStore.getFileDetails(fileId, false);
    if (!details || !details.file) return { handled: false, reason: 'file_not_found' };
    const f = details.file;

    let payload = null;
    if (/convert.*pdf|image.*to.*pdf|make.*pdf/.test(q) && f.kind === 'image') {
      payload = { op: 'image_to_pdf', sourceFileId: f.id, title: f.name };
    } else if (/convert.*pdf|export.*pdf/.test(q) && f.ext === 'docx') {
      payload = { op: 'docx_to_pdf', sourceFileId: f.id };
    } else if (/remove.*dup|dedupe|duplicate.*row/.test(q) && (f.ext === 'csv' || f.ext === 'xlsx' || f.ext === 'xls')) {
      payload = { op: f.ext === 'csv' ? 'csv_dedupe' : 'xlsx_dedupe', sourceFileId: f.id, saveAsNewVersion: true, label: 'Removed duplicates' };
    } else if (/page\s*number/.test(q) && f.ext === 'pdf') {
      payload = { op: 'pdf_add_page_numbers', sourceFileId: f.id, saveAsNewVersion: true, label: 'Added page numbers' };
    } else if (/rotate/.test(q) && f.ext === 'pdf') {
      const m = q.match(/(90|180|270)/);
      payload = { op: 'pdf_rotate', sourceFileId: f.id, angle: m ? Number(m[1]) : 90, saveAsNewVersion: true, label: 'Rotated pages' };
    } else if (/split/.test(q) && f.ext === 'pdf') {
      payload = { op: 'pdf_split', sourceFileId: f.id };
    } else if (/extract.*table|to.*csv/.test(q) && (f.ext === 'xlsx' || f.ext === 'xls')) {
      payload = { op: 'xlsx_to_csv', sourceFileId: f.id };
    } else if (/(create|make|build).*presentation|to.*pptx|slides?/.test(q) && (f.ext === 'docx' || f.ext === 'txt' || f.ext === 'md')) {
      let text = details.textContent || '';
      if (!text && f.ext === 'docx') {
        const ex = await window.CogniStore.runFileOp({ op: 'docx_extract', sourceFileId: f.id });
        if (ex.ok) text = ex.text || '';
      }
      const chunks = text.split(/\n{2,}/).filter((c) => c.trim()).slice(0, 8);
      const slides = chunks.map((ch, i) => ({
        title: ch.split('\n')[0].slice(0, 60) || `Slide ${i + 1}`,
        bullets: ch.split('\n').slice(1).filter(Boolean).slice(0, 5),
      }));
      payload = { op: 'create_pptx', sourceFileId: f.id, title: f.name.replace(/\.[^.]+$/, ''), slides };
    } else {
      return { handled: false, reason: 'no_matching_op' };
    }

    const res = await window.CogniStore.runFileOp({ ...payload, conversationId: f.conversationId || '' });
    if (!res.ok) return { handled: true, ok: false, error: res.error || 'Operation failed' };
    const art = res.artifact || (res.artifacts && res.artifacts[0]);
    if (art) await openFile(art.id, { forceReload: true });
    return { handled: true, ok: true, operation: payload.op, artifact: art, validation: res.validation || null };
  }

  // Upgrade CogniStore.openInWorkspace to launch Phase 3 split-pane workspace seamlessly
  function hookCogniStore() {
    if (window.CogniStore) {
      window.CogniStore.openInWorkspace = openFile;
      window.CogniStore.closeWorkspace = closeDock;
    }
  }
  hookCogniStore();
  window.addEventListener('DOMContentLoaded', hookCogniStore);

  window.CogniDocWS = {
    openFile,
    closeDock,
    getActiveFile: () => (getActiveTab() ? getActiveTab().file : null),
    getOpenTabs: () => state.tabs.map((t) => ({ id: t.id, name: t.file.name, dirty: t.dirty })),
    runNaturalLanguageOp,
    evalSafeFormula,
  };
})();
