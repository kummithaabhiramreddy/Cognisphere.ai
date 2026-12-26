/* ==========================================================================
   CogniSphere AI — Durable Workspace Store, Adaptive File Viewers & Operations
   Connects directly to `/api/storage` (SQLite + disk) and `/api/files` (real
   binary PDF, DOCX, XLSX, PPTX, CSV operations) with immutable version history.
   ========================================================================== */
(function () {
  'use strict';

  const USER_ID_KEY = 'cogniWorkspaceUserId_v1';
  function getUserId() {
    try {
      let uid = localStorage.getItem(USER_ID_KEY);
      if (!uid) {
        uid = 'default';
        localStorage.setItem(USER_ID_KEY, uid);
      }
      return uid;
    } catch (e) { return 'default'; }
  }

  function esc(s) {
    return String(s === undefined || s === null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function fmtSize(bytes) {
    const n = Number(bytes || 0);
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }

  function kindBadge(kind, ext) {
    const e = String(ext || '').toUpperCase() || String(kind || 'FILE').toUpperCase();
    return e.slice(0, 6);
  }

  async function apiJson(url, opts = {}) {
    const headers = { 'Content-Type': 'application/json', 'x-cogni-user-id': getUserId(), ...(opts.headers || {}) };
    const r = await fetch(url, { ...opts, headers });
    const data = await r.json().catch(() => ({ ok: false, error: `HTTP ${r.status}` }));
    if (!r.ok && !data.error) data.error = `HTTP ${r.status}`;
    return { status: r.status, ok: r.ok && data.ok !== false, data };
  }

  // ==================== DURABLE STORAGE + OFFLINE SYNC QUEUE ====================
  const OFFLINE_Q_KEY = 'cogniOfflineQueueV1';
  const MIGRATED_FLAG_KEY = 'cogniLocalMigratedToDb_v1';

  function readOfflineQueue() {
    try { return JSON.parse(localStorage.getItem(OFFLINE_Q_KEY) || '[]'); } catch (e) { return []; }
  }
  function writeOfflineQueue(q) {
    try { localStorage.setItem(OFFLINE_Q_KEY, JSON.stringify(Array.isArray(q) ? q.slice(-30) : [])); } catch (e) {}
  }

  async function flushOfflineQueue() {
    const q = readOfflineQueue();
    if (!q.length) return { flushed: 0, remaining: 0 };
    const remaining = [];
    let flushed = 0;
    for (const item of q) {
      try {
        const res = await apiJson('/api/storage', {
          method: 'POST',
          body: JSON.stringify({ action: 'save_conversation', conversation: item.session }),
        });
        if (res.ok) flushed++;
        else if (res.status >= 500 || res.status === 0) remaining.push(item);
      } catch (e) {
        remaining.push(item);
      }
    }
    writeOfflineQueue(remaining);
    return { flushed, remaining: remaining.length };
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('online', () => { flushOfflineQueue().catch(() => {}); });
  }

  async function saveConversation(session, expectedUpdatedAt = 0) {
    if (!session || !session.id) return { ok: false, status: 'invalid' };
    try {
      const res = await apiJson('/api/storage', {
        method: 'POST',
        body: JSON.stringify({
          action: 'save_conversation',
          conversation: session,
          ...(expectedUpdatedAt > 0 ? { expectedUpdatedAt } : {}),
        }),
      });
      if (res.ok) return { ...res.data, syncStatus: 'saved' };
      if (res.status === 409) return { ok: false, syncStatus: 'conflict', ...res.data };
      return { ok: false, syncStatus: 'failed', error: res.data && res.data.error };
    } catch (e) {
      // Never pretend it saved! Queue locally as unsynchronized and retry when back online.
      const q = readOfflineQueue().filter((x) => x.session && x.session.id !== session.id);
      q.push({ queuedAt: Date.now(), session });
      writeOfflineQueue(q);
      return { ok: false, syncStatus: 'unsynced_offline' };
    }
  }

  async function migrateLocalSessionsOnce() {
    try {
      if (localStorage.getItem(MIGRATED_FLAG_KEY) === '1') return null;
      const raw = localStorage.getItem('cogniChatSessionsV1');
      const sessions = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(sessions) || !sessions.length) return null;
      const res = await apiJson('/api/storage', {
        method: 'POST',
        body: JSON.stringify({ action: 'migrate_local_sessions', sessions }),
      });
      if (res.ok) {
        localStorage.setItem(MIGRATED_FLAG_KEY, '1');
        return res.data;
      }
      return null;
    } catch (e) { return null; }
  }

  async function listConversations() {
    const res = await apiJson('/api/storage?action=list_conversations', { method: 'GET' });
    return res.ok ? (res.data.conversations || []) : [];
  }

  async function getConversation(id) {
    const res = await apiJson(`/api/storage?action=get_conversation&id=${encodeURIComponent(id)}`, { method: 'GET' });
    return res.ok ? res.data.conversation : null;
  }

  async function uploadFile(fileObj, conversationId = '') {
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Could not read file'));
      reader.readAsDataURL(fileObj);
    });
    const res = await apiJson('/api/storage', {
      method: 'POST',
      body: JSON.stringify({
        action: 'upload_file',
        fileName: fileObj.name,
        mimeType: fileObj.type || '',
        contentBase64: String(dataUrl || ''),
        conversationId,
      }),
    });
    return res.ok ? res.data.file : null;
  }

  async function saveFileVersion(fileId, payload) {
    const res = await apiJson('/api/storage', {
      method: 'POST',
      body: JSON.stringify({ action: 'save_version', fileId, ...payload }),
    });
    return res.ok ? res.data : null;
  }

  async function restoreFileVersion(fileId, version) {
    const res = await apiJson('/api/storage', {
      method: 'POST',
      body: JSON.stringify({ action: 'restore_version', fileId, version }),
    });
    return res.ok ? res.data : null;
  }

  async function getFileDetails(fileId, includeText = true, version = 0) {
    const qs = `action=get_file&fileId=${encodeURIComponent(fileId)}&includeText=${includeText ? '1' : '0'}${version ? `&version=${version}` : ''}`;
    const res = await apiJson(`/api/storage?${qs}`, { method: 'GET' });
    return res.ok ? res.data : null;
  }

  async function runFileOp(payload) {
    const res = await apiJson('/api/files', { method: 'POST', body: JSON.stringify(payload) });
    return res.ok ? res.data : { ok: false, error: res.data && res.data.error || 'Operation failed' };
  }

  async function orchestrate(payload) {
    const res = await apiJson('/api/orchestrate', { method: 'POST', body: JSON.stringify(payload) });
    return res.ok ? res.data : { ok: false, status: res.status, error: res.data && res.data.error || 'Orchestration failed' };
  }

  async function saveWorkspaceState(activeConversationId, lastOpenedFileId, state = {}) {
    try {
      await apiJson('/api/storage', {
        method: 'POST',
        body: JSON.stringify({ action: 'save_workspace_state', activeConversationId, lastOpenedFileId, state }),
      });
    } catch (e) {}
  }

  // ==================== ARTIFACT / ATTACHMENT CARD ====================
  function buildArtifactCardHtml(file) {
    if (!file || !file.id) return '';
    return (
      `<div class="cs-artifact-card" data-file-id="${esc(file.id)}" data-file-kind="${esc(file.kind || 'document')}">` +
        `<div class="cs-art-badge is-${esc(file.kind || 'document')}">${esc(kindBadge(file.kind, file.ext))}</div>` +
        `<div class="cs-art-info">` +
          `<div class="cs-art-name" title="${esc(file.name)}">${esc(file.name)}</div>` +
          `<div class="cs-art-meta">${esc(fmtSize(file.sizeBytes))} · v${Number(file.currentVersion || 1)} · ${esc(file.status || 'Saved')}</div>` +
        `</div>` +
        `<div class="cs-art-actions">` +
          `<button type="button" class="cs-art-btn is-primary" data-ws-op="open" data-file-id="${esc(file.id)}">Open</button>` +
          `<a class="cs-art-btn" href="${esc(file.downloadUrl)}" download="${esc(file.name)}">Download</a>` +
          `<button type="button" class="cs-art-btn" data-ws-op="versions" data-file-id="${esc(file.id)}" title="Version history">v${Number(file.currentVersion || 1)}</button>` +
        `</div>` +
      `</div>`
    );
  }

  // ==================== CSV PARSER (BROWSER SIDE) ====================
  function parseCsvLocal(text) {
    const rows = [];
    let row = [];
    let cell = '';
    let inQ = false;
    const src = String(text || '').replace(/\r\n/g, '\n');
    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      if (inQ) {
        if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; }
        else if (ch === '"') inQ = false;
        else cell += ch;
      } else if (ch === '"') inQ = true;
      else if (ch === ',') { row.push(cell); cell = ''; }
      else if (ch === '\n') { row.push(cell); cell = ''; if (row.some((c) => c.trim() !== '')) rows.push(row); row = []; }
      else cell += ch;
    }
    row.push(cell);
    if (row.some((c) => c.trim() !== '')) rows.push(row);
    return rows;
  }

  function serializeCsvLocal(rows) {
    return rows.map((r) => r.map((v) => {
      const s = String(v === undefined || v === null ? '' : v);
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    }).join(',')).join('\n');
  }

  // ==================== ADAPTIVE INTEGRATED WORKSPACE ====================
  function ensureDrawer() {
    let drawer = document.getElementById('csUnifiedWsModal');
    if (!drawer) {
      drawer = document.createElement('div');
      drawer.id = 'csUnifiedWsModal';
      drawer.className = 'cs-uws-backdrop';
      drawer.innerHTML =
        `<div class="cs-uws-shell" role="dialog" aria-modal="true" aria-label="Integrated File Workspace">` +
          `<div class="cs-uws-head">` +
            `<div class="cs-uws-title-wrap">` +
              `<span class="cs-uws-kind" id="csUwsKind">FILE</span>` +
              `<span class="cs-uws-title" id="csUwsTitle">Workspace</span>` +
              `<span class="cs-uws-ver" id="csUwsVer">v1</span>` +
            `</div>` +
            `<div class="cs-uws-head-btns" id="csUwsHeadBtns"></div>` +
          `</div>` +
          `<div class="cs-uws-main">` +
            `<div class="cs-uws-body" id="csUwsBody"></div>` +
            `<aside class="cs-uws-versions" id="csUwsVersions" hidden></aside>` +
          `</div>` +
        `</div>`;
      document.body.appendChild(drawer);
      drawer.addEventListener('click', (e) => {
        if (e.target === drawer) closeWorkspace();
      });
    }
    return drawer;
  }

  function closeWorkspace() {
    const d = document.getElementById('csUnifiedWsModal');
    if (d) d.classList.remove('is-open');
  }

  async function renderVersionPanel(fileId, onRestored) {
    const panel = document.getElementById('csUwsVersions');
    if (!panel) return;
    const data = await getFileDetails(fileId, false);
    const vers = (data && Array.isArray(data.versions)) ? data.versions : [];
    const curVer = data && data.file ? data.file.currentVersion : 1;
    panel.hidden = false;
    panel.innerHTML =
      `<div class="cs-uws-ver-head"><span>Version History (${vers.length})</span><button type="button" class="cs-uws-mini-btn" id="csUwsVerClose">×</button></div>` +
      `<div class="cs-uws-ver-list">` +
        vers.map((v) =>
          `<div class="cs-uws-ver-item${v.version === curVer ? ' is-current' : ''}">` +
            `<div class="cs-uws-ver-top"><strong>v${v.version}</strong> <span>${esc(v.label)}</span></div>` +
            `<div class="cs-uws-ver-meta">${esc(fmtSize(v.sizeBytes))} · ${esc(new Date(v.createdAt).toLocaleString())}</div>` +
            `<div class="cs-uws-ver-actions">` +
              `<a class="cs-uws-mini-btn" href="${esc(v.downloadUrl)}" download>Download</a>` +
              (v.version !== curVer ? `<button type="button" class="cs-uws-mini-btn" data-restore-ver="${v.version}">Restore</button>` : `<span class="cs-uws-cur-tag">Current</span>`) +
            `</div>` +
          `</div>`
        ).join('') +
      `</div>`;
    const closeBtn = panel.querySelector('#csUwsVerClose');
    if (closeBtn) closeBtn.addEventListener('click', () => { panel.hidden = true; });
    panel.querySelectorAll('[data-restore-ver]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        btn.textContent = 'Restoring…';
        const vNum = Number(btn.getAttribute('data-restore-ver'));
        const res = await restoreFileVersion(fileId, vNum);
        if (res && res.file && typeof onRestored === 'function') onRestored(res.file);
      });
    });
  }

  async function openInWorkspace(fileId, opts = {}) {
    const drawer = ensureDrawer();
    drawer.classList.add('is-open');
    const body = document.getElementById('csUwsBody');
    const headBtns = document.getElementById('csUwsHeadBtns');
    const kindEl = document.getElementById('csUwsKind');
    const titleEl = document.getElementById('csUwsTitle');
    const verEl = document.getElementById('csUwsVer');
    const verPanel = document.getElementById('csUwsVersions');
    verPanel.hidden = !opts.showVersions;
    body.innerHTML = `<div class="cs-uws-loading">Loading file…</div>`;

    const details = await getFileDetails(fileId, true);
    if (!details || !details.file) {
      body.innerHTML = `<div class="cs-uws-error">Could not load this file from durable storage.</div>`;
      return;
    }

    const file = details.file;
    kindEl.textContent = kindBadge(file.kind, file.ext);
    titleEl.textContent = file.name;
    verEl.textContent = `v${file.currentVersion}`;
    saveWorkspaceState(file.conversationId || '', file.id, { openFileKind: file.kind });

    const setHeaderActions = (extraHtml = '') => {
      headBtns.innerHTML =
        extraHtml +
        `<button type="button" class="cs-uws-btn" id="csUwsToggleVerBtn">Versions (${(details.versions || []).length})</button>` +
        `<a class="cs-uws-btn" href="${esc(file.downloadUrl)}" download="${esc(file.name)}">Download</a>` +
        `<button type="button" class="cs-uws-close-btn" id="csUwsCloseBtn" aria-label="Close workspace">×</button>`;
      headBtns.querySelector('#csUwsCloseBtn').addEventListener('click', closeWorkspace);
      headBtns.querySelector('#csUwsToggleVerBtn').addEventListener('click', () => {
        if (!verPanel.hidden) verPanel.hidden = true;
        else renderVersionPanel(file.id, () => openInWorkspace(file.id, { showVersions: true }));
      });
    };

    const showNotice = (msg, ok = true) => {
      let note = body.querySelector('.cs-uws-note');
      if (!note) { note = document.createElement('div'); note.className = 'cs-uws-note'; body.prepend(note); }
      note.className = `cs-uws-note ${ok ? 'is-ok' : 'is-err'}`;
      note.textContent = msg;
    };

    if (opts.showVersions) renderVersionPanel(file.id, () => openInWorkspace(file.id, { showVersions: true }));

    // ---- 1. PDF WORKSPACE ----
    if (file.kind === 'pdf') {
      let zoom = 100;
      setHeaderActions(
        `<button type="button" class="cs-uws-btn" id="csPdfZoomOut">−</button>` +
        `<span class="cs-uws-zoom-lbl" id="csPdfZoomLbl">100%</span>` +
        `<button type="button" class="cs-uws-btn" id="csPdfZoomIn">+</button>` +
        `<a class="cs-uws-btn" href="${esc(file.previewUrl)}" target="_blank" rel="noopener">Open Tab</a>`
      );
      body.innerHTML = `<div class="cs-uws-pdf-wrap"><iframe id="csPdfFrame" src="${esc(file.previewUrl)}" title="${esc(file.name)}" class="cs-uws-pdf-frame"></iframe></div>`;
      const frame = body.querySelector('#csPdfFrame');
      const lbl = headBtns.querySelector('#csPdfZoomLbl');
      const applyZ = () => { lbl.textContent = `${zoom}%`; frame.style.transform = `scale(${zoom / 100})`; frame.style.transformOrigin = 'top center'; };
      headBtns.querySelector('#csPdfZoomOut').addEventListener('click', () => { zoom = Math.max(50, zoom - 25); applyZ(); });
      headBtns.querySelector('#csPdfZoomIn').addEventListener('click', () => { zoom = Math.min(200, zoom + 25); applyZ(); });
      return;
    }

    // ---- 2. IMAGE WORKSPACE ----
    if (file.kind === 'image') {
      let zoom = 100;
      setHeaderActions(
        `<button type="button" class="cs-uws-btn" id="csImgZoomOut">−</button>` +
        `<span class="cs-uws-zoom-lbl" id="csImgZoomLbl">100%</span>` +
        `<button type="button" class="cs-uws-btn" id="csImgZoomIn">+</button>` +
        (/^(?:jpg|jpeg)$/i.test(file.ext) ? `<button type="button" class="cs-uws-btn is-primary" id="csImgToPdfBtn">Convert to PDF</button>` : '')
      );
      body.innerHTML = `<div class="cs-uws-img-stage"><img id="csUwsImg" src="${esc(file.previewUrl)}" alt="${esc(file.name)}" /></div>`;
      const img = body.querySelector('#csUwsImg');
      const lbl = headBtns.querySelector('#csImgZoomLbl');
      const applyZ = () => { lbl.textContent = `${zoom}%`; img.style.transform = `scale(${zoom / 100})`; };
      headBtns.querySelector('#csImgZoomOut').addEventListener('click', () => { zoom = Math.max(25, zoom - 25); applyZ(); });
      headBtns.querySelector('#csImgZoomIn').addEventListener('click', () => { zoom = Math.min(200, zoom + 25); applyZ(); });
      const pdfBtn = headBtns.querySelector('#csImgToPdfBtn');
      if (pdfBtn) {
        pdfBtn.addEventListener('click', async () => {
          pdfBtn.disabled = true; pdfBtn.textContent = 'Converting…';
          const out = await runFileOp({ op: 'image_to_pdf', sourceFileId: file.id, conversationId: file.conversationId, title: file.name });
          if (out.ok && out.artifact) openInWorkspace(out.artifact.id);
          else { pdfBtn.disabled = false; pdfBtn.textContent = 'Convert to PDF'; showNotice(out.error || 'Conversion failed', false); }
        });
      }
      return;
    }

    // ---- 3. SPREADSHEET / CSV EDITABLE GRID WORKSPACE ----
    if (file.kind === 'spreadsheet' && file.ext === 'csv') {
      let rows = parseCsvLocal(details.textContent || 'Col A,Col B\n,');
      if (!rows.length) rows = [['Column A', 'Column B'], ['', '']];
      setHeaderActions(
        `<button type="button" class="cs-uws-btn" id="csSheetAddRow">+ Row</button>` +
        `<button type="button" class="cs-uws-btn" id="csSheetDedupe">Remove Duplicates</button>` +
        `<button type="button" class="cs-uws-btn" id="csSheetExportXlsx">Export .xlsx</button>` +
        `<button type="button" class="cs-uws-btn" id="csSheetExportPdf">Export .pdf</button>` +
        `<button type="button" class="cs-uws-btn is-primary" id="csSheetSaveBtn">Save Version</button>`
      );
      const renderGrid = () => {
        const stats = rows.length > 1 ? rows[0].map((col, idx) => {
          const nums = rows.slice(1).map((r) => Number(String(r[idx] || '').replace(/[$,\s]/g, ''))).filter(Number.isFinite);
          return nums.length ? `<span><strong>${esc(col)}</strong>: Sum ${nums.reduce((a, b) => a + b, 0).toFixed(2)} · Avg ${(nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(2)}</span>` : '';
        }).filter(Boolean).join('') : '';
        body.innerHTML =
          (stats ? `<div class="cs-uws-stats-strip">${stats}</div>` : '') +
          `<div class="cs-uws-grid-wrap"><table class="cs-uws-grid"><tbody>` +
          rows.map((r, rIdx) =>
            `<tr>${r.map((c, cIdx) =>
              rIdx === 0
                ? `<th contenteditable="true" data-r="${rIdx}" data-c="${cIdx}">${esc(c)}</th>`
                : `<td contenteditable="true" data-r="${rIdx}" data-c="${cIdx}">${esc(c)}</td>`
            ).join('')}</tr>`
          ).join('') +
          `</tbody></table></div>`;
        body.querySelectorAll('[data-r][data-c]').forEach((cell) => {
          cell.addEventListener('input', () => {
            rows[Number(cell.dataset.r)][Number(cell.dataset.c)] = cell.textContent;
          });
        });
      };
      renderGrid();
      headBtns.querySelector('#csSheetAddRow').addEventListener('click', () => {
        rows.push(new Array(rows[0].length).fill('')); renderGrid();
      });
      headBtns.querySelector('#csSheetDedupe').addEventListener('click', () => {
        const [hdr, ...dataRows] = rows;
        const seen = new Set(); const kept = [];
        dataRows.forEach((r) => {
          const k = JSON.stringify(r.map((c) => String(c || '').trim().toLowerCase()));
          if (!seen.has(k)) { seen.add(k); kept.push(r); }
        });
        const removed = dataRows.length - kept.length;
        rows = [hdr, ...kept]; renderGrid();
        showNotice(`Removed ${removed} duplicate row(s). Click "Save Version" to persist.`);
      });
      headBtns.querySelector('#csSheetSaveBtn').addEventListener('click', async () => {
        const res = await saveFileVersion(file.id, { contentText: serializeCsvLocal(rows), label: `Edited v${file.currentVersion + 1}` });
        if (res && res.file) {
          file.currentVersion = res.file.currentVersion;
          verEl.textContent = `v${file.currentVersion}`;
          showNotice(`Saved version v${file.currentVersion} permanently.`);
        } else showNotice('Save failed.', false);
      });
      headBtns.querySelector('#csSheetExportXlsx').addEventListener('click', async () => {
        const out = await runFileOp({ op: 'create_xlsx', title: file.name.replace(/\.[^.]+$/, ''), rows, sourceFileId: file.id, conversationId: file.conversationId });
        if (out.ok && out.artifact) openInWorkspace(out.artifact.id);
        else showNotice(out.error || 'XLSX export failed', false);
      });
      headBtns.querySelector('#csSheetExportPdf').addEventListener('click', async () => {
        const out = await runFileOp({ op: 'create_pdf', title: file.name, content: serializeCsvLocal(rows), sourceFileId: file.id, conversationId: file.conversationId });
        if (out.ok && out.artifact) openInWorkspace(out.artifact.id);
        else showNotice(out.error || 'PDF export failed', false);
      });
      return;
    }

    // ---- 4. TEXT / MARKDOWN / CODE / DOCUMENT WORKSPACE ----
    if (typeof details.textContent === 'string') {
      setHeaderActions(
        `<button type="button" class="cs-uws-btn" id="csDocCopyBtn">Copy</button>` +
        `<button type="button" class="cs-uws-btn" id="csDocExportDocx">Export .docx</button>` +
        `<button type="button" class="cs-uws-btn" id="csDocExportPdf">Export .pdf</button>` +
        `<button type="button" class="cs-uws-btn is-primary" id="csDocSaveBtn">Save Version</button>`
      );
      body.innerHTML = `<textarea id="csUwsEditor" class="cs-uws-editor" spellcheck="${file.kind !== 'code'}" aria-label="Document editor"></textarea>`;
      const ed = body.querySelector('#csUwsEditor');
      ed.value = details.textContent;
      headBtns.querySelector('#csDocCopyBtn').addEventListener('click', () => {
        navigator.clipboard && navigator.clipboard.writeText(ed.value).catch(() => {});
        showNotice('Copied to clipboard.');
      });
      headBtns.querySelector('#csDocSaveBtn').addEventListener('click', async () => {
        const res = await saveFileVersion(file.id, { contentText: ed.value, label: `Edited v${file.currentVersion + 1}` });
        if (res && res.file) {
          file.currentVersion = res.file.currentVersion;
          verEl.textContent = `v${file.currentVersion}`;
          showNotice(`Saved version v${file.currentVersion} permanently.`);
        } else showNotice('Save failed.', false);
      });
      headBtns.querySelector('#csDocExportDocx').addEventListener('click', async () => {
        const out = await runFileOp({ op: 'create_docx', title: file.name.replace(/\.[^.]+$/, ''), content: ed.value, sourceFileId: file.id, conversationId: file.conversationId });
        if (out.ok && out.artifact) openInWorkspace(out.artifact.id);
        else showNotice(out.error || 'DOCX export failed', false);
      });
      headBtns.querySelector('#csDocExportPdf').addEventListener('click', async () => {
        const out = await runFileOp({ op: 'create_pdf', title: file.name.replace(/\.[^.]+$/, ''), content: ed.value, sourceFileId: file.id, conversationId: file.conversationId });
        if (out.ok && out.artifact) openInWorkspace(out.artifact.id);
        else showNotice(out.error || 'PDF export failed', false);
      });
      return;
    }

    // ---- 5. BINARY OOXML (.docx / .xlsx / .pptx) HONEST METADATA + DOWNLOAD ----
    setHeaderActions('');
    body.innerHTML =
      `<div class="cs-uws-binary-card">` +
        `<div class="cs-uws-binary-badge">${esc(kindBadge(file.kind, file.ext))}</div>` +
        `<h3>${esc(file.name)}</h3>` +
        `<p>Stored durably on disk (${esc(fmtSize(file.sizeBytes))} · v${file.currentVersion}). Ready to download and open in Microsoft Office, LibreOffice, or Google Workspace.</p>` +
        `<a class="cs-uws-btn is-primary" href="${esc(file.downloadUrl)}" download="${esc(file.name)}">Download ${esc(file.ext.toUpperCase())}</a>` +
      `</div>`;
  }

  // Delegated click listener for Artifact Card Open/Versions buttons
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-ws-op]');
    if (!btn) return;
    const op = btn.getAttribute('data-ws-op');
    const fid = btn.getAttribute('data-file-id');
    if (!fid) return;
    e.stopPropagation();
    if (op === 'open') openInWorkspace(fid, { showVersions: false });
    if (op === 'versions') openInWorkspace(fid, { showVersions: true });
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeWorkspace();
  });

  async function searchFiles(q = '', kind = 'all') {
    const res = await apiJson(`/api/storage?action=search_files&q=${encodeURIComponent(q)}&kind=${encodeURIComponent(kind)}`, { method: 'GET' });
    return res.ok ? (res.data.files || []) : [];
  }

  async function renameFile(fileId, name) {
    const res = await apiJson('/api/storage', { method: 'POST', body: JSON.stringify({ action: 'rename_file', fileId, name }) });
    return res.ok ? res.data.file : null;
  }

  async function deleteFile(fileId) {
    const res = await apiJson('/api/storage', { method: 'POST', body: JSON.stringify({ action: 'delete_file', fileId }) });
    return res.ok;
  }

  async function openLibrary() {
    const drawer = ensureDrawer();
    drawer.classList.add('is-open');
    document.getElementById('csUwsKind').textContent = 'LIB';
    document.getElementById('csUwsTitle').textContent = 'Library & Files';
    document.getElementById('csUwsVer').textContent = 'Durable';
    document.getElementById('csUwsVersions').hidden = true;
    const headBtns = document.getElementById('csUwsHeadBtns');
    headBtns.innerHTML = `<button type="button" class="cs-uws-close-btn" id="csUwsCloseBtn" aria-label="Close library">×</button>`;
    headBtns.querySelector('#csUwsCloseBtn').addEventListener('click', closeWorkspace);

    const body = document.getElementById('csUwsBody');
    let curKind = 'all';
    let curQ = '';
    const renderLib = async () => {
      const files = await searchFiles(curQ, curKind);
      body.innerHTML =
        `<div class="cs-uws-stats-strip" style="justify-content:space-between;">` +
          `<input type="search" id="csLibSearch" placeholder="Search files…" value="${esc(curQ)}" style="background:#101013;border:1px solid rgba(255,255,255,0.14);border-radius:8px;color:#fff;padding:5px 10px;min-width:200px;" />` +
          `<div style="display:flex;gap:5px;flex-wrap:wrap;">` +
            ['all', 'pdf', 'word', 'spreadsheet', 'presentation', 'image', 'code'].map((k) =>
              `<button type="button" class="cs-uws-mini-btn${curKind === k ? ' is-primary' : ''}" data-lib-kind="${k}">${k.toUpperCase()}</button>`
            ).join('') +
          `</div>` +
        `</div>` +
        `<div style="padding:12px;">` +
          (files.length ? files.map(buildArtifactCardHtml).join('') : `<div style="padding:28px;text-align:center;color:#8a8a94;">No files found.</div>`) +
        `</div>`;
      body.querySelectorAll('[data-lib-kind]').forEach((b) => {
        b.addEventListener('click', () => { curKind = b.getAttribute('data-lib-kind'); renderLib(); });
      });
      const inp = body.querySelector('#csLibSearch');
      if (inp) {
        inp.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') { curQ = inp.value.trim(); renderLib(); }
        });
      }
    };
    await renderLib();
  }

  window.CogniStore = {
    getUserId,
    saveConversation,
    flushOfflineQueue,
    migrateLocalSessionsOnce,
    listConversations,
    getConversation,
    uploadFile,
    saveFileVersion,
    restoreFileVersion,
    getFileDetails,
    searchFiles,
    renameFile,
    deleteFile,
    runFileOp,
    orchestrate,
    saveWorkspaceState,
    buildArtifactCardHtml,
    openInWorkspace,
    openLibrary,
    closeWorkspace,
  };
})();
