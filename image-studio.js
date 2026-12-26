/* ==========================================================================
   CogniSphere AI — Free-Only Image Studio
   Minimal image-first gallery · Dedicated Fullscreen Workspace · True Aspects
   IndexedDB full-res storage · Verified Download (direct + SSRF-safe proxy)
   Real Edit Before/After · Reference Variations · Non-destructive Regenerate
   ========================================================================== */

(function () {
  'use strict';

  const IDB_NAME = 'cognisphereImageStudioDB';
  const IDB_VERSION = 1;
  const IDB_STORE = 'images';
  const MAX_HISTORY = 48;
  const STUDIO_STATE_KEY = 'cisStudioState_v1';
  const EXHAUSTED_MSG = 'Free image-generation capacity is temporarily unavailable. Please try again later.';

  let idbPromise = null;
  let metaCache = null;
  let pendingProviderRestore = '';
  let restoringState = false;
  let activeAbort = null;
  let activePollTimer = null;
  let activeJob = null;
  let referenceImage = null; // { dataUrl, name, mimeType }
  let galleryItems = []; // Current session results (newest first)
  let historyItems = []; // Persisted full-res items from IndexedDB
  let lastGeneratedContext = null;
  let puterLoaded = false;

  // Fullscreen Workspace state
  const ws = {
    open: false,
    sourceList: [],
    index: 0,
    tab: 'details', // details | edit | variations
    zoom: 1,
    fitMode: true,
    zoomPct: 100,
    editPreviewUrl: '',
    editMeta: null,
    editBusy: false,
    comparePct: 50,
    variationItems: [],
    variationBusy: false,
    statusMsg: '',
    statusError: false,
    retryDownload: false,
  };

  /* ========================================================================
     INDEXEDDB FULL-RESOLUTION STORAGE
     ======================================================================== */
  function openDB() {
    if (idbPromise) return idbPromise;
    idbPromise = new Promise((resolve) => {
      if (!window.indexedDB) { resolve(null); return; }
      try {
        const req = indexedDB.open(IDB_NAME, IDB_VERSION);
        req.onupgradeneeded = (ev) => {
          const db = ev.target.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            const store = db.createObjectStore(IDB_STORE, { keyPath: 'id' });
            store.createIndex('createdAt', 'createdAt', { unique: false });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return idbPromise;
  }

  async function dbGetAll() {
    const db = await openDB();
    if (!db) return [];
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).getAll();
        req.onsuccess = () => {
          const rows = Array.isArray(req.result) ? req.result : [];
          rows.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
          resolve(rows.slice(0, MAX_HISTORY));
        };
        req.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });
  }

  async function dbPut(record) {
    const db = await openDB();
    if (!db || !record || !record.id) return false;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(record);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  }

  async function dbDelete(id) {
    const db = await openDB();
    if (!db || !id) return false;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).delete(id);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  }

  async function dbClear() {
    const db = await openDB();
    if (!db) return false;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).clear();
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  }

  async function hydrateHistory() {
    historyItems = await dbGetAll();
    renderHistory();
    return historyItems;
  }

  /* ========================================================================
     REFRESH PERSISTENCE (Keep Image Studio + Fullscreen Workspace Open)
     ======================================================================== */
  function readStudioState() {
    try {
      const raw = localStorage.getItem(STUDIO_STATE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  function saveStudioState(overrides = {}) {
    if (restoringState) return;
    try {
      const bd = document.getElementById('cisBackdrop');
      const isOpen = overrides.open !== undefined
        ? Boolean(overrides.open)
        : Boolean(bd && bd.classList.contains('open'));
      const curItem = currentWsItem();
      const wsOpen = isOpen && (overrides.wsOpen !== undefined ? Boolean(overrides.wsOpen) : Boolean(ws.open && curItem));
      const next = {
        open: isOpen,
        wsOpen,
        wsImageId: wsOpen ? (overrides.wsImageId !== undefined ? overrides.wsImageId : (curItem ? curItem.id : '')) : '',
        wsTab: wsOpen ? (overrides.wsTab || ws.tab || 'details') : 'details',
        prompt: document.getElementById('cisPrompt')?.value ?? '',
        enhancedPrompt: document.getElementById('cisEnhancedPrompt')?.value ?? '',
        promptCategory: document.getElementById('cisPromptMeta')?.dataset?.category ?? '',
        promptSourceMode: document.querySelector('input[name="cisPromptChoice"]:checked')?.value || 'enhanced',
        style: document.getElementById('cisStyle')?.value ?? 'auto',
        aspectRatio: document.getElementById('cisAspect')?.value ?? '1:1',
        quality: document.getElementById('cisQuality')?.value ?? 'balanced',
        count: document.getElementById('cisCount')?.value ?? '1',
        provider: document.getElementById('cisProvider')?.value || pendingProviderRestore || 'auto',
        lighting: document.getElementById('cisLighting')?.value ?? 'auto',
        cameraAngle: document.getElementById('cisCameraAngle')?.value ?? 'auto',
        composition: document.getElementById('cisComposition')?.value ?? 'auto',
        colorPalette: document.getElementById('cisColorPalette')?.value ?? 'auto',
      };
      localStorage.setItem(STUDIO_STATE_KEY, JSON.stringify(next));
    } catch { /* ignore storage quota errors */ }
  }

  function applyDraftFormState(st) {
    if (!st) return;
    const setVal = (id, val) => {
      const el = document.getElementById(id);
      if (el && val !== undefined && val !== null && val !== '') el.value = String(val);
    };
    if (typeof st.prompt === 'string') {
      const pEl = document.getElementById('cisPrompt');
      if (pEl) pEl.value = st.prompt;
    }
    if (typeof st.enhancedPrompt === 'string' && st.enhancedPrompt.trim()) {
      const epEl = document.getElementById('cisEnhancedPrompt');
      const wrap = document.getElementById('cisEnhancedWrap');
      if (epEl) epEl.value = st.enhancedPrompt;
      if (wrap) wrap.style.display = 'flex';
    }
    setVal('cisStyle', st.style);
    setVal('cisAspect', st.aspectRatio);
    setVal('cisQuality', st.quality);
    setVal('cisCount', st.count);
    setVal('cisLighting', st.lighting);
    setVal('cisCameraAngle', st.cameraAngle);
    setVal('cisComposition', st.composition);
    setVal('cisColorPalette', st.colorPalette);
    if (st.promptSourceMode) {
      const radio = document.querySelector(`input[name="cisPromptChoice"][value="${st.promptSourceMode}"]`);
      if (radio) radio.checked = true;
    }
    if (st.promptCategory) {
      const metaEl = document.getElementById('cisPromptMeta');
      if (metaEl) {
        metaEl.dataset.category = st.promptCategory;
        metaEl.textContent = st.promptCategory;
        metaEl.style.display = 'inline-flex';
      }
    }
    if (st.provider) {
      pendingProviderRestore = String(st.provider);
      setVal('cisProvider', st.provider);
    }
  }

  async function restoreStudioStateIfOpen() {
    const st = readStudioState();
    if (!st || !st.open) return;
    restoringState = true;
    try {
      ensureStudioDom();
      applyDraftFormState(st);
      const bd = document.getElementById('cisBackdrop');
      if (bd) bd.classList.add('open');
      fetchProviders();
      const rows = await hydrateHistory();
      if (st.wsOpen && st.wsImageId && Array.isArray(rows) && rows.length) {
        const idx = rows.findIndex((it) => it && it.id === st.wsImageId);
        if (idx >= 0) {
          openWorkspace(rows, idx, st.wsTab || 'details');
        }
      }
    } finally {
      restoringState = false;
      document.documentElement.classList.remove('cs-restoring-studio');
      saveStudioState();
    }
  }

  /* ========================================================================
     HELPERS
     ======================================================================== */
  function esc(str) {
    return String(str ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  function makeId(prefix = 'img') {
    return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  }

  function notify(msg) {
    if (typeof window.showCogniToast === 'function') {
      window.showCogniToast(msg);
      return;
    }
    const existing = document.getElementById('csToast');
    if (existing) {
      existing.textContent = msg;
      existing.classList.add('show');
      setTimeout(() => existing.classList.remove('show'), 2600);
      return;
    }
    console.log('[ImageStudio]', msg);
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (!n) return 'Unknown';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }

  function inferFormat(item) {
    if (item.format) return String(item.format).toUpperCase().replace('JPEG', 'JPG');
    const url = String(item.url || '');
    const m = url.match(/^data:image\/([a-z0-9+]+);/i);
    if (m) return m[1].toUpperCase().replace('JPEG', 'JPG');
    const ext = url.split(/[?#]/)[0].match(/\.(png|jpe?g|webp)$/i);
    return ext ? ext[1].toUpperCase().replace('JPEG', 'JPG') : 'IMG';
  }

  function buildFilename(item) {
    const slug = String(item.prompt || 'cognisphere-image')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'cognisphere-image';
    const ext = inferFormat(item).toLowerCase().replace('jpeg', 'jpg');
    const safeExt = ['png', 'jpg', 'webp'].includes(ext) ? ext : 'png';
    return `${slug}-${item.width || 0}x${item.height || 0}.${safeExt}`;
  }

  function shortProviderBadge(item) {
    if (item.model && item.model.includes('flux-2-klein-4b')) return 'FLUX.2 klein';
    if (item.model && item.model.includes('flux-1-schnell')) return 'FLUX.1 schnell';
    if (item.provider === 'aihorde') return 'AI Horde';
    if (item.provider === 'puter') return 'Puter.js';
    if (item.provider === 'local') return 'Local SD';
    return item.providerLabel || item.provider || 'Free AI';
  }

  function measureImageBlobMeta(url) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
      img.onerror = () => resolve({ width: 0, height: 0 });
      img.src = url;
    });
  }

  /* ========================================================================
     RELIABLE DOWNLOAD (Original Resolution + Format + SSRF-Safe Backend Proxy)
     ======================================================================== */
  async function downloadVerifiedImage(item) {
    if (!item || !item.url) {
      return { ok: false, error: 'Image source is missing.' };
    }
    const filename = buildFilename(item);
    try {
      let blob = null;
      if (item.url.startsWith('data:')) {
        const res = await fetch(item.url);
        blob = await res.blob();
      } else {
        // Try direct fetch first; fall back to secure backend download proxy for CORS-blocked provider URLs
        try {
          const direct = await fetch(item.url);
          if (!direct.ok) throw new Error('HTTP ' + direct.status);
          const candidate = await direct.blob();
          if (candidate.size > 0 && /^image\//i.test(candidate.type)) blob = candidate;
        } catch {
          const proxyUrl = `/api/image?action=download&url=${encodeURIComponent(item.url)}&filename=${encodeURIComponent(filename)}`;
          const proxied = await fetch(proxyUrl);
          if (!proxied.ok) {
            const errJson = await proxied.json().catch(() => ({}));
            throw new Error(errJson.error || `Download proxy HTTP ${proxied.status}`);
          }
          blob = await proxied.blob();
        }
      }
      if (!blob || blob.size === 0) {
        return { ok: false, error: 'Downloaded file was empty.' };
      }
      const realExt = (blob.type.split('/')[1] || 'png').replace('jpeg', 'jpg').replace('+xml', '');
      const finalName = filename.replace(/\.[a-z0-9]+$/i, `.${['png', 'jpg', 'webp'].includes(realExt) ? realExt : 'png'}`);
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = finalName;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { a.remove(); URL.revokeObjectURL(objUrl); }, 2500);
      return { ok: true, filename: finalName, byteSize: blob.size, mimeType: blob.type };
    } catch (err) {
      return { ok: false, error: err.message || 'Download failed. Please retry.' };
    }
  }

  /* ========================================================================
     PROVIDER FETCH
     ======================================================================== */
  async function fetchProviders() {
    try {
      const r = await fetch('/api/image?action=providers', { headers: { Accept: 'application/json' } });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      metaCache = await r.json();
      renderProviderStrip();
      populateSelectOptions();
    } catch {
      metaCache = null;
    }
  }

  function renderProviderStrip() {
    const strip = document.getElementById('cisProviderStrip');
    if (!strip || !metaCache || !Array.isArray(metaCache.providers)) return;
    strip.innerHTML = metaCache.providers.map((p) => {
      const ready = p.configured && (p.state === 'available' || p.state === 'optional_client');
      const dotCls = ready ? 'ready' : (p.configured ? 'warn' : '');
      const statusTxt = p.clientSide
        ? 'Opt-in'
        : (!p.configured ? 'No key' : (p.state === 'available' ? 'Ready' : p.state.replace(/_/g, ' ')));
      return `<span class="cis-prov-chip" title="${esc(p.quotaNote || '')} · ${esc(p.licenseNote || '')}">` +
        `<span class="cis-prov-dot ${dotCls}"></span>` +
        `<strong>${esc(p.label)}</strong> · ${esc(statusTxt)}` +
        `</span>`;
    }).join('');
  }

  function populateSelectOptions() {
    const pSel = document.getElementById('cisProvider');
    if (!pSel || !metaCache) return;
    const prev = pSel.value || 'auto';
    const opts = ['<option value="auto">Auto (Free Only — Recommended)</option>'];
    for (const p of metaCache.providers || []) {
      const suffix = p.clientSide ? ' (User Account)' : (!p.configured ? ' (Not Configured)' : '');
      opts.push(`<option value="${esc(p.id)}">${esc(p.label)}${suffix}</option>`);
    }
    pSel.innerHTML = opts.join('');
    const target = pendingProviderRestore || prev;
    if (Array.from(pSel.options).some((o) => o.value === target)) {
      pSel.value = target;
      pendingProviderRestore = '';
    }
  }

  /* ========================================================================
     STUDIO DOM (Configuration panel preserved + Minimal Gallery + Fullscreen WS)
     ======================================================================== */
  function ensureStudioDom() {
    if (document.getElementById('cisBackdrop')) return;
    const bd = document.createElement('div');
    bd.id = 'cisBackdrop';
    bd.className = 'cis-backdrop';
    bd.setAttribute('role', 'dialog');
    bd.setAttribute('aria-modal', 'true');
    bd.setAttribute('aria-label', 'CogniSphere Free Image Studio');
    bd.innerHTML = `
      <div class="cis-shell">
        <div class="cis-header">
          <div class="cis-header-left">
            <h2 class="cis-title">Image Studio</h2>
            <span class="cis-free-pill">Free-Only · $0 Paid Fallback</span>
          </div>
          <div class="cis-header-actions">
            <button type="button" class="cis-btn xs" id="cisRefreshProvidersBtn">Refresh Status</button>
            <button type="button" class="cis-icon-btn" id="cisCloseBtn" aria-label="Close Image Studio">×</button>
          </div>
        </div>
        <div class="cis-body">
          <aside class="cis-config">
            <div class="cis-field">
              <div class="cis-label-row">
                <label class="cis-label" for="cisPrompt">Original Prompt</label>
                <span class="cis-cat-tag" id="cisPromptMeta" style="display:none;"></span>
              </div>
              <textarea id="cisPrompt" class="cis-textarea" placeholder="Describe what you imagine — simple or detailed (e.g. Minimalist geometric logo for &quot;CogniSphere&quot;, or cinematic portrait in rain)"></textarea>
              <div class="cis-prompt-tools" id="cisPromptTools">
                <button type="button" class="cis-btn xs cis-mode-btn" data-pmode="enhance">Enhance</button>
                <button type="button" class="cis-btn xs cis-mode-btn" data-pmode="details">Details</button>
                <button type="button" class="cis-btn xs cis-mode-btn" data-pmode="realistic">Realistic</button>
                <button type="button" class="cis-btn xs cis-mode-btn" data-pmode="cinematic">Cinematic</button>
                <button type="button" class="cis-btn xs cis-mode-btn" data-pmode="simplify">Simplify</button>
                <button type="button" class="cis-btn xs cis-mode-btn" id="cisStyleSwapBtn" data-pmode="style_change">Apply Style</button>
              </div>
            </div>

            <div class="cis-field" id="cisEnhancedWrap" style="display:none;">
              <div class="cis-label-row">
                <label class="cis-label" for="cisEnhancedPrompt">Final Editable Prompt</label>
                <div style="display:flex;align-items:center;gap:6px;">
                  <span class="cis-engine-tag" id="cisEnhancedBy"></span>
                  <button type="button" class="cis-btn xs" id="cisClearEnhancedBtn">Reset</button>
                </div>
              </div>
              <textarea id="cisEnhancedPrompt" class="cis-textarea cis-textarea-tall" placeholder="AI-enhanced prompt appears here — edit freely with no length cap"></textarea>
              <div class="cis-choice-row" role="radiogroup" aria-label="Prompt to generate with">
                <label class="cis-choice-pill"><input type="radio" name="cisPromptChoice" value="enhanced" checked /> Use Enhanced</label>
                <label class="cis-choice-pill"><input type="radio" name="cisPromptChoice" value="original" /> Use Original</label>
              </div>
            </div>

            <div class="cis-row-2">
              <div class="cis-field">
                <label class="cis-label" for="cisStyle">Style</label>
                <select id="cisStyle" class="cis-select">
                  <option value="auto">Auto</option>
                  <option value="photorealistic">Photorealistic</option>
                  <option value="professional_photo">Pro Photography</option>
                  <option value="cinematic">Cinematic</option>
                  <option value="anime">Anime</option>
                  <option value="3d_render">3D Render</option>
                  <option value="digital_art">Digital Art</option>
                  <option value="illustration">Illustration</option>
                  <option value="watercolor">Watercolor</option>
                  <option value="oil_painting">Oil Painting</option>
                  <option value="minimalist">Minimalist</option>
                  <option value="cyberpunk">Cyberpunk</option>
                  <option value="cartoon">Cartoon</option>
                  <option value="sketch">Sketch</option>
                  <option value="architecture">Architecture</option>
                  <option value="product">Product Shot</option>
                </select>
              </div>
              <div class="cis-field">
                <label class="cis-label" for="cisAspect">Aspect Ratio</label>
                <select id="cisAspect" class="cis-select">
                  <option value="1:1">1:1 Square</option>
                  <option value="16:9">16:9 Landscape</option>
                  <option value="9:16">9:16 Portrait</option>
                  <option value="4:3">4:3 Landscape</option>
                  <option value="3:4">3:4 Portrait</option>
                </select>
              </div>
            </div>

            <div class="cis-row-2">
              <div class="cis-field">
                <label class="cis-label" for="cisQuality">Quality</label>
                <select id="cisQuality" class="cis-select">
                  <option value="fast">Fast</option>
                  <option value="balanced" selected>Standard</option>
                  <option value="high">High</option>
                </select>
              </div>
              <div class="cis-field">
                <label class="cis-label" for="cisCount">Images</label>
                <select id="cisCount" class="cis-select">
                  <option value="1" selected>1 image</option>
                  <option value="2">2 images</option>
                  <option value="3">3 images</option>
                  <option value="4">4 images</option>
                </select>
              </div>
            </div>

            <details class="cis-advanced">
              <summary>Creative Controls (Lighting, Camera, Palette)</summary>
              <div class="cis-advanced-inner">
                <div class="cis-row-2">
                  <div class="cis-field">
                    <label class="cis-label" for="cisLighting">Lighting</label>
                    <select id="cisLighting" class="cis-select">
                      <option value="auto">Auto</option>
                      <option value="natural_daylight">Natural Daylight</option>
                      <option value="golden_hour">Golden Hour</option>
                      <option value="blue_hour">Blue Hour</option>
                      <option value="studio_softbox">Studio Softbox</option>
                      <option value="dramatic_chiaroscuro">Dramatic / Moody</option>
                      <option value="backlit_rim">Backlit Rim</option>
                      <option value="overcast">Soft Overcast</option>
                      <option value="neon_night">Neon Night</option>
                    </select>
                  </div>
                  <div class="cis-field">
                    <label class="cis-label" for="cisCameraAngle">Camera Angle</label>
                    <select id="cisCameraAngle" class="cis-select">
                      <option value="auto">Auto</option>
                      <option value="eye_level">Eye-Level</option>
                      <option value="low_angle">Low Angle</option>
                      <option value="high_angle">High Angle</option>
                      <option value="close_up">Close-Up</option>
                      <option value="wide_shot">Wide Establishing</option>
                      <option value="overhead">Top-Down / Flat Lay</option>
                      <option value="macro">Macro Detail</option>
                      <option value="three_quarter">3/4 Dynamic</option>
                    </select>
                  </div>
                </div>
                <div class="cis-row-2">
                  <div class="cis-field">
                    <label class="cis-label" for="cisComposition">Composition</label>
                    <select id="cisComposition" class="cis-select">
                      <option value="auto">Auto</option>
                      <option value="rule_of_thirds">Rule of Thirds</option>
                      <option value="centered_symmetrical">Centered &amp; Symmetrical</option>
                      <option value="minimal_negative_space">Negative Space</option>
                      <option value="leading_lines">Leading Lines</option>
                      <option value="layered_depth">Layered Foreground</option>
                      <option value="editorial_grid">Editorial Grid</option>
                    </select>
                  </div>
                  <div class="cis-field">
                    <label class="cis-label" for="cisColorPalette">Color Palette</label>
                    <select id="cisColorPalette" class="cis-select">
                      <option value="auto">Auto</option>
                      <option value="natural_true">True-to-Life</option>
                      <option value="warm_earthy">Warm &amp; Earthy</option>
                      <option value="cool_teal">Cool Atmospheric</option>
                      <option value="monochrome_bw">Monochrome / B&amp;W</option>
                      <option value="pastel_soft">Soft Pastel</option>
                      <option value="high_contrast_vibrant">Vibrant Editorial</option>
                      <option value="neutral_minimal">Neutral Minimal</option>
                    </select>
                  </div>
                </div>
              </div>
            </details>

            <div class="cis-field">
              <label class="cis-label" for="cisProvider">Free Provider</label>
              <select id="cisProvider" class="cis-select">
                <option value="auto">Auto (Free Only — Recommended)</option>
              </select>
            </div>

            <div class="cis-field">
              <div class="cis-label-row">
                <span class="cis-label">Reference Image (Optional Edit / img2img)</span>
                <label class="cis-btn xs" for="cisRefInput" style="cursor:pointer;">Upload</label>
                <input id="cisRefInput" type="file" accept="image/png,image/jpeg,image/webp" hidden />
              </div>
              <div id="cisRefPreview"></div>
            </div>

            <details class="cis-advanced">
              <summary>Advanced Settings</summary>
              <div class="cis-advanced-inner">
                <div class="cis-field">
                  <label class="cis-label" for="cisNegPrompt">Negative Prompt</label>
                  <input id="cisNegPrompt" class="cis-input" type="text" placeholder="blurry, low quality, watermark, text artifacts" />
                </div>
                <div class="cis-row-2">
                  <div class="cis-field">
                    <label class="cis-label" for="cisSeed">Seed (Optional)</label>
                    <input id="cisSeed" class="cis-input" type="number" min="0" placeholder="Random" />
                  </div>
                  <div class="cis-field">
                    <label class="cis-label" for="cisDenoise">Edit Strength</label>
                    <input id="cisDenoise" class="cis-input" type="number" min="0.15" max="0.95" step="0.05" value="0.65" />
                  </div>
                </div>
                <label style="display:flex;align-items:center;gap:7px;font-size:12px;color:#CFCFCF;cursor:pointer;">
                  <input id="cisAutoEnhance" type="checkbox" checked />
                  Auto-enhance prompts before generating
                </label>
              </div>
            </details>

            <button type="button" class="cis-btn primary" id="cisGenerateBtn">Generate Image</button>
            <div class="cis-note">
              <strong>Free-Only Policy:</strong> Cloudflare FLUX.2 [klein] 4B supports exact aspect ratios &amp; reference edits within 10,000 free Neurons/day (resets 00:00 UTC). AI Horde provides free fallback &amp; img2img. Click any generated image to open the full workspace.
            </div>
          </aside>

          <main class="cis-stage">
            <div class="cis-provider-strip" id="cisProviderStrip"></div>
            <div id="cisGenCardHost"></div>
            <div id="cisResultsHost"></div>
            <div class="cis-section-title" id="cisHistoryTitle" style="display:none;">
              <span>Saved Gallery</span>
              <button type="button" class="cis-btn xs" id="cisClearHistoryBtn">Clear All</button>
            </div>
            <div class="cis-gallery-grid" id="cisHistoryGrid"></div>
          </main>
        </div>
      </div>
    `;
    document.body.appendChild(bd);

    // Dedicated Fullscreen Image Workspace
    const wsEl = document.createElement('div');
    wsEl.id = 'cisWsOverlay';
    wsEl.className = 'cis-ws-overlay';
    wsEl.setAttribute('role', 'dialog');
    wsEl.setAttribute('aria-modal', 'true');
    wsEl.setAttribute('aria-label', 'Fullscreen Image Workspace');
    wsEl.innerHTML = `
      <div class="cis-ws-topbar">
        <div class="cis-ws-top-left">
          <span class="cis-ws-dims" id="cisWsDims"></span>
        </div>
        <div class="cis-ws-top-right">
          <button type="button" class="cis-btn xs cis-zoom-btn" id="cisWsZoomOutBtn" title="Zoom out (−)" aria-label="Zoom out">−</button>
          <button type="button" class="cis-btn xs cis-zoom-readout" id="cisWsZoomFitBtn" title="Toggle Fit / 100%">100%</button>
          <button type="button" class="cis-btn xs cis-zoom-btn" id="cisWsZoomInBtn" title="Zoom in (+)" aria-label="Zoom in">+</button>
          <button type="button" class="cis-icon-btn" id="cisWsCloseBtn" aria-label="Close workspace">×</button>
        </div>
      </div>
      <div class="cis-ws-main">
        <div class="cis-ws-canvas" id="cisWsCanvas"></div>
        <aside class="cis-ws-panel" id="cisWsPanel"></aside>
      </div>
    `;
    document.body.appendChild(wsEl);

    bindStudioEvents();
    renderResults();
    hydrateHistory();
  }

  function bindStudioEvents() {
    document.getElementById('cisCloseBtn').addEventListener('click', close);
    document.getElementById('cisBackdrop').addEventListener('click', (e) => {
      if (e.target.id === 'cisBackdrop') close();
    });
    document.getElementById('cisRefreshProvidersBtn').addEventListener('click', () => {
      fetchProviders();
      notify('Provider status refreshed');
    });
    document.querySelectorAll('#cisPromptTools [data-pmode]').forEach((btn) => {
      btn.addEventListener('click', () => runPromptEnhance(btn.getAttribute('data-pmode'), btn));
    });
    document.getElementById('cisClearEnhancedBtn').addEventListener('click', () => {
      document.getElementById('cisEnhancedPrompt').value = '';
      document.getElementById('cisEnhancedWrap').style.display = 'none';
      const metaEl = document.getElementById('cisPromptMeta');
      if (metaEl) { metaEl.style.display = 'none'; metaEl.dataset.category = ''; }
      const byEl = document.getElementById('cisEnhancedBy');
      if (byEl) byEl.textContent = '';
      saveStudioState();
    });
    document.querySelectorAll('input[name="cisPromptChoice"]').forEach((r) => {
      r.addEventListener('change', () => saveStudioState());
    });
    document.getElementById('cisGenerateBtn').addEventListener('click', () => runGenerate());
    document.getElementById('cisRefInput').addEventListener('change', handleReferenceUpload);
    document.getElementById('cisClearHistoryBtn').addEventListener('click', async () => {
      await dbClear();
      historyItems = [];
      renderHistory();
      notify('Saved gallery cleared');
    });

    // Persist draft form changes so refresh keeps your prompt & settings intact
    ['cisPrompt', 'cisEnhancedPrompt', 'cisStyle', 'cisAspect', 'cisQuality', 'cisCount', 'cisProvider', 'cisLighting', 'cisCameraAngle', 'cisComposition', 'cisColorPalette'].forEach((fid) => {
      const el = document.getElementById(fid);
      if (!el) return;
      el.addEventListener('input', () => saveStudioState());
      el.addEventListener('change', () => saveStudioState());
    });

    // Fullscreen workspace topbar (strict 25% steps: 25% min, 200% max)
    const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
    const getCurrentScale = () => {
      if (!ws.fitMode) return ws.zoom;
      const imgEl = document.getElementById('cisWsMainImg');
      if (imgEl && imgEl.naturalWidth > 0) {
        const w = imgEl.getBoundingClientRect().width;
        if (w > 0) return w / imgEl.naturalWidth;
      }
      return 1;
    };
    const applyZoomStep = (dir) => {
      if (ws._zp && document.getElementById('cisWsGestureStage')) {
        ws._zp.step(dir < 0 ? -0.25 : 0.25);
        return;
      }
      const cur = getCurrentScale();
      const gap = ws.fitMode ? 0.08 : 0.02;
      let next = cur;
      if (dir < 0) {
        const lower = ZOOM_STEPS.filter((s) => s < cur - gap);
        next = lower.length ? lower[lower.length - 1] : ZOOM_STEPS[0];
      } else {
        const higher = ZOOM_STEPS.filter((s) => s > cur + gap);
        next = higher.length ? higher[0] : ZOOM_STEPS[ZOOM_STEPS.length - 1];
      }
      ws.fitMode = false;
      ws.zoom = next;
      ws.zoomPct = Math.round(next * 100);
      renderWorkspaceCanvas();
    };

    document.getElementById('cisWsCloseBtn').addEventListener('click', closeWorkspace);
    document.getElementById('cisWsZoomOutBtn').addEventListener('click', () => applyZoomStep(-1));
    document.getElementById('cisWsZoomInBtn').addEventListener('click', () => applyZoomStep(1));
    document.getElementById('cisWsZoomFitBtn').addEventListener('click', () => {
      if (ws._zp && document.getElementById('cisWsGestureStage')) {
        ws._zp.reset();
        return;
      }
      if (ws.fitMode) {
        ws.fitMode = false;
        ws.zoom = 1;
        ws.zoomPct = 100;
      } else {
        ws.fitMode = true;
        ws.zoom = 1;
      }
      renderWorkspaceCanvas();
    });

    document.addEventListener('keydown', (e) => {
      if (ws.open) {
        if (e.key === 'Escape') { closeWorkspace(); return; }
        if (e.key === 'ArrowLeft' && ws.sourceList.length > 1) { stepWorkspace(-1); return; }
        if (e.key === 'ArrowRight' && ws.sourceList.length > 1) { stepWorkspace(1); return; }
        if (!/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '')) {
          if (e.key === '+' || e.key === '=') { e.preventDefault(); applyZoomStep(1); return; }
          if (e.key === '-' || e.key === '_') { e.preventDefault(); applyZoomStep(-1); return; }
          if (e.key === '0') { e.preventDefault(); ws.fitMode = true; ws.zoom = 1; renderWorkspaceCanvas(); return; }
        }
      } else if (e.key === 'Escape') {
        const bd = document.getElementById('cisBackdrop');
        if (bd && bd.classList.contains('open')) close();
      }
    });
  }

  /* ========================================================================
     MINIMAL IMAGE-FIRST GALLERY CARDS (NO prompts / NO action buttons!)
     ======================================================================== */
  function buildMinimalCardHtml(item, idx) {
    return `
      <button type="button" class="cis-img-card" data-idx="${idx}" aria-label="Open generated image fullscreen">
        <img src="${esc(item.url)}" alt="${esc(item.prompt || 'Generated image')}" loading="lazy" />
        <span class="cis-img-badge">${esc(shortProviderBadge(item))}</span>
      </button>
    `;
  }

  function renderResults() {
    const host = document.getElementById('cisResultsHost');
    if (!host) return;
    if (!galleryItems.length) {
      if (historyItems.length) {
        host.innerHTML = '';
        host.style.display = 'none';
        return;
      }
      host.style.display = '';
      host.innerHTML = `
        <div class="cis-empty">
          <h3>Free AI Image Gallery</h3>
          <p>Generate an image on the left to see it here.<br>Click any image to open the full workspace with Download, Edit, Variations, Regenerate, Copy, Share &amp; Prompt Details.</p>
        </div>
      `;
      return;
    }
    host.style.display = '';
    const singleCls = galleryItems.length === 1 ? ' is-single' : '';
    host.innerHTML = `<div class="cis-gallery-grid${singleCls}">${galleryItems.map((it, i) => buildMinimalCardHtml(it, i)).join('')}</div>`;
    host.querySelectorAll('.cis-img-card').forEach((card) => {
      card.addEventListener('click', () => {
        openWorkspace(galleryItems, Number(card.getAttribute('data-idx')) || 0);
      });
    });
  }

  function renderHistory() {
    const grid = document.getElementById('cisHistoryGrid');
    const title = document.getElementById('cisHistoryTitle');
    if (!grid || !title) return;
    // Deduplicate against currently visible gallery items so no duplicate cards show
    const currentIds = new Set(galleryItems.map((g) => g.id));
    const filtered = historyItems.filter((h) => !currentIds.has(h.id));
    if (!filtered.length) {
      title.style.display = 'none';
      grid.innerHTML = '';
      if (!galleryItems.length) renderResults();
      return;
    }
    if (!galleryItems.length) renderResults();
    title.style.display = 'flex';
    grid.innerHTML = filtered.map((it, i) => buildMinimalCardHtml(it, i)).join('');
    grid.querySelectorAll('.cis-img-card').forEach((card) => {
      card.addEventListener('click', () => {
        openWorkspace(filtered, Number(card.getAttribute('data-idx')) || 0);
      });
    });
  }

  /* ========================================================================
     DEDICATED FULLSCREEN IMAGE WORKSPACE
     ======================================================================== */
  function currentWsItem() {
    return ws.sourceList[ws.index] || null;
  }

  function openWorkspace(list, idx = 0, tab = 'details') {
    if (!Array.isArray(list) || !list.length) return;
    ws.open = true;
    ws.sourceList = list.slice();
    ws.index = Math.max(0, Math.min(list.length - 1, idx));
    ws.tab = tab;
    ws.zoom = 1;
    ws.fitMode = true;
    ws.editPreviewUrl = '';
    ws.editMeta = null;
    ws.editDraft = '';
    ws.comparePct = 50;
    ws.variationItems = [];
    ws.statusMsg = '';
    ws.statusError = false;
    ws.retryDownload = false;
    document.getElementById('cisWsOverlay').classList.add('open');
    renderWorkspace();
    const cv = document.getElementById('cisWsCanvas');
    const pn = document.getElementById('cisWsPanel');
    if (cv) { cv.scrollTop = 0; cv.scrollLeft = 0; }
    if (pn) pn.scrollTop = 0;
    saveStudioState();
  }

  function closeWorkspace() {
    ws.open = false;
    ws.editPreviewUrl = '';
    ws.editMeta = null;
    document.getElementById('cisWsOverlay').classList.remove('open');
    renderResults();
    renderHistory();
    saveStudioState({ wsOpen: false, wsImageId: '' });
  }

  function stepWorkspace(delta) {
    if (ws.sourceList.length < 2) return;
    ws.index = (ws.index + delta + ws.sourceList.length) % ws.sourceList.length;
    ws.zoom = 1;
    ws.fitMode = true;
    ws.editPreviewUrl = '';
    ws.editMeta = null;
    ws.variationItems = [];
    ws.statusMsg = '';
    ws.statusError = false;
    renderWorkspace();
    saveStudioState();
  }

  function renderWorkspace() {
    const item = currentWsItem();
    if (!item) return;
    renderWorkspaceCanvas();
    renderWorkspacePanel();
  }

  function renderWorkspaceCanvas() {
    const item = currentWsItem();
    const canvas = document.getElementById('cisWsCanvas');
    const dimsEl = document.getElementById('cisWsDims');
    if (!item || !canvas) return;

    const dimsText = item.width && item.height
      ? `${item.width} × ${item.height} · ${item.aspectRatio || ''} · ${inferFormat(item)}`
      : `${item.aspectRatio || ''} · ${inferFormat(item)}`;
    dimsEl.textContent = dimsText;

    const navHtml = ws.sourceList.length > 1
      ? `<button type="button" class="cis-ws-nav-arrow prev" id="cisWsPrevBtn" aria-label="Previous image">‹</button>` +
      `<button type="button" class="cis-ws-nav-arrow next" id="cisWsNextBtn" aria-label="Next image">›</button>`
      : '';

    const updateZoomReadout = (imgEl) => {
      const btn = document.getElementById('cisWsZoomFitBtn');
      const outBtn = document.getElementById('cisWsZoomOutBtn');
      const inBtn = document.getElementById('cisWsZoomInBtn');
      if (!btn) return;
      if (ws.tab === 'edit' && ws.editPreviewUrl) {
        btn.textContent = 'Fit';
        if (outBtn) outBtn.disabled = true;
        if (inBtn) inBtn.disabled = true;
        return;
      }
      if (ws.fitMode) {
        let pct = 100;
        if (imgEl && imgEl.naturalWidth > 0) {
          const renderedW = imgEl.getBoundingClientRect().width;
          if (renderedW > 0) pct = Math.max(1, Math.round((renderedW / imgEl.naturalWidth) * 100));
        }
        ws.zoomPct = pct;
        btn.textContent = `Fit (${pct}%)`;
        btn.title = 'Click for 100% actual size';
        if (outBtn) outBtn.disabled = pct <= 25;
        if (inBtn) inBtn.disabled = pct >= 200;
      } else {
        const pct = Math.round(ws.zoom * 100);
        ws.zoomPct = pct;
        btn.textContent = `${pct}%`;
        btn.title = 'Click to fit image to screen';
        if (outBtn) outBtn.disabled = ws.zoom <= 0.25;
        if (inBtn) inBtn.disabled = ws.zoom >= 2;
      }
    };

    if (ws.tab === 'edit' && ws.editPreviewUrl) {
      canvas.innerHTML = `${navHtml}
        <div class="cis-compare-wrap" id="cisCompareWrap">
          <img src="${esc(item.url)}" alt="Original image" />
          <div class="cis-compare-after" id="cisCompareAfter" style="clip-path:inset(0 0 0 ${ws.comparePct}%);">
            <img src="${esc(ws.editPreviewUrl)}" alt="Edited image" />
          </div>
          <div class="cis-compare-handle" id="cisCompareHandle" style="left:${ws.comparePct}%;"></div>
          <input type="range" min="0" max="100" value="${ws.comparePct}" class="cis-compare-range" id="cisCompareRange" aria-label="Before and after comparison slider" />
          <div class="cis-compare-labels"><span>Before</span><span>After</span></div>
        </div>
      `;
      const range = document.getElementById('cisCompareRange');
      range.addEventListener('input', () => {
        ws.comparePct = Number(range.value);
        document.getElementById('cisCompareAfter').style.clipPath = `inset(0 0 0 ${ws.comparePct}%)`;
        document.getElementById('cisCompareHandle').style.left = `${ws.comparePct}%`;
      });
      updateZoomReadout(null);
    } else {
      const hasZp = Boolean(window.CogniZoomPan);
      const stageCls = (!hasZp && !ws.fitMode) ? 'cis-ws-img-stage is-zoomed' : 'cis-ws-img-stage';
      const imgWidthStyle = (!hasZp && !ws.fitMode && item.width > 0)
        ? `style="width:${Math.max(60, Math.round(item.width * ws.zoom))}px;height:auto;"`
        : '';
      canvas.innerHTML = `${navHtml}
        <div class="${stageCls}" id="cisWsGestureStage">
          <img id="cisWsMainImg" data-czp-target ${imgWidthStyle} src="${esc(item.url)}" alt="${esc(item.prompt || 'Generated image')}" />
        </div>
      `;
      const imgEl = document.getElementById('cisWsMainImg');
      const gStage = document.getElementById('cisWsGestureStage');
      if (gStage && hasZp) {
        if (ws._zp && typeof ws._zp.destroy === 'function') { ws._zp.destroy(); ws._zp = null; }
        const initZ = ws.fitMode ? 1 : Math.max(0.25, Math.min(2, Number(ws.zoom || 1)));
        ws._zp = window.CogniZoomPan.attach(gStage, {
          getTarget: () => document.getElementById('cisWsMainImg'),
          getPctEl: () => document.getElementById('cisWsZoomFitBtn'),
          initialZoom: initZ,
          onChange: (z) => {
            ws.zoom = z;
            ws.zoomPct = Math.round(z * 100);
            ws.fitMode = Math.abs(z - 1) < 0.01;
            const outBtn = document.getElementById('cisWsZoomOutBtn');
            const inBtn = document.getElementById('cisWsZoomInBtn');
            if (outBtn) outBtn.disabled = z <= 0.25;
            if (inBtn) inBtn.disabled = z >= 2;
            saveStudioState();
          },
        });
      }
      const syncZoomedSize = () => {
        if (imgEl.naturalWidth && (!item.width || item.width !== imgEl.naturalWidth)) {
          item.width = imgEl.naturalWidth;
          item.height = imgEl.naturalHeight;
          dimsEl.textContent = `${item.width} × ${item.height} · ${item.aspectRatio || ''} · ${inferFormat(item)}`;
        }
        if (!ws._zp) {
          if (!ws.fitMode && imgEl.naturalWidth > 0) {
            imgEl.style.width = `${Math.max(60, Math.round(imgEl.naturalWidth * ws.zoom))}px`;
            imgEl.style.height = 'auto';
          }
          updateZoomReadout(imgEl);
        }
      };
      imgEl.onload = syncZoomedSize;
      if (imgEl.complete && imgEl.naturalWidth > 0) {
        requestAnimationFrame(syncZoomedSize);
      } else if (!ws._zp) {
        updateZoomReadout(null);
      }
    }

    document.getElementById('cisWsPrevBtn')?.addEventListener('click', () => stepWorkspace(-1));
    document.getElementById('cisWsNextBtn')?.addEventListener('click', () => stepWorkspace(1));
  }

  function renderWorkspacePanel() {
    const item = currentWsItem();
    const panel = document.getElementById('cisWsPanel');
    if (!item || !panel) return;

    const tabsHtml = `
      <div class="cis-ws-tabs">
        <button type="button" class="cis-ws-tab ${ws.tab === 'details' ? 'active' : ''}" data-ws-tab="details">Details</button>
        <button type="button" class="cis-ws-tab ${ws.tab === 'edit' ? 'active' : ''}" data-ws-tab="edit">Edit</button>
        <button type="button" class="cis-ws-tab ${ws.tab === 'variations' ? 'active' : ''}" data-ws-tab="variations">Variations</button>
      </div>
    `;

    const statusHtml = ws.statusMsg
      ? `<div class="cis-ws-status ${ws.statusError ? 'error' : ''}">${esc(ws.statusMsg)}${ws.retryDownload ? ' <button type="button" class="cis-btn xs" id="cisWsRetryDlBtn" style="margin-left:6px;">Retry</button>' : ''}</div>`
      : '';

    let bodyHtml = '';

    if (ws.tab === 'details') {
      const created = item.createdAt ? new Date(item.createdAt).toLocaleString() : '—';
      bodyHtml = `
        <div class="cis-ws-actions-grid">
          <button type="button" class="cis-btn primary" id="cisWsDownloadBtn">Download</button>
          <button type="button" class="cis-btn" id="cisWsEditBtn">Edit Image</button>
          <button type="button" class="cis-btn" id="cisWsRegenBtn">Regenerate</button>
          <button type="button" class="cis-btn" id="cisWsVaryBtn">Create Variations</button>
          <button type="button" class="cis-btn" id="cisWsCopyBtn">Copy Image</button>
          <button type="button" class="cis-btn" id="cisWsShareBtn">Share Image</button>
        </div>

        <details class="cis-ws-prompts-toggle">
          <summary>View Prompts</summary>
          <div class="cis-ws-prompts-inner">
            <div class="cis-field">
              <span class="cis-label">Original Prompt</span>
              <div class="cis-prompt-box">${esc(item.originalPrompt || item.prompt || '—')}</div>
            </div>
            ${item.enhancedPrompt && item.enhancedPrompt !== (item.originalPrompt || item.prompt) ? `
              <div class="cis-field">
                <span class="cis-label">Enhanced Prompt</span>
                <div class="cis-prompt-box">${esc(item.enhancedPrompt)}</div>
              </div>
            ` : ''}
          </div>
        </details>

        <div class="cis-ws-detail-list">
          <div class="cis-ws-kv"><span>Dimensions</span><span>${item.width && item.height ? `${item.width} × ${item.height} px` : 'Checking...'}</span></div>
          <div class="cis-ws-kv"><span>Aspect Ratio</span><span>${esc(item.aspectRatio || '1:1')}</span></div>
          <div class="cis-ws-kv"><span>Format</span><span>${esc(inferFormat(item))}</span></div>
          <div class="cis-ws-kv"><span>File Size</span><span>${esc(formatBytes(item.byteSize))}</span></div>
          <div class="cis-ws-kv"><span>Style</span><span>${esc(item.style || 'auto')}</span></div>
          <div class="cis-ws-kv"><span>Quality</span><span>${esc(item.quality || 'balanced')}</span></div>
          <div class="cis-ws-kv"><span>Provider</span><span>${esc(item.providerLabel || item.provider || 'Free Provider')}</span></div>
          <div class="cis-ws-kv"><span>Model</span><span>${esc(item.model || '—')}</span></div>
          <div class="cis-ws-kv"><span>Seed</span><span>${item.seed !== null && item.seed !== undefined ? esc(item.seed) : 'Random'}</span></div>
          <div class="cis-ws-kv"><span>Created</span><span>${esc(created)}</span></div>
        </div>

        <button type="button" class="cis-btn danger block" id="cisWsDeleteBtn">Delete Image</button>
      `;
    } else if (ws.tab === 'edit') {
      const quickPresets = [
        'Change the background to a snowy mountain peak',
        'Make it cinematic with golden hour lighting',
        'Convert to anime art style',
        'Change lighting to moody neon night',
        'Improve texture detail and realism',
        'Remove background clutter',
      ];
      bodyHtml = `
        <div class="cis-field">
          <span class="cis-label">Editing Reference (Original)</span>
          <div class="cis-ref-card">
            <img class="cis-ref-thumb" src="${esc(item.url)}" alt="Original reference" />
            <div class="cis-ref-meta"><strong>Original Preserved</strong>Uses real image-to-image (Cloudflare FLUX.2 klein / AI Horde).</div>
          </div>
        </div>
        <div class="cis-field">
          <label class="cis-label" for="cisWsEditInput">Edit Instruction</label>
          <textarea id="cisWsEditInput" class="cis-textarea" placeholder="Describe the change (e.g. Change the background to a starry aurora sky)">${esc(ws.editDraft || '')}</textarea>
        </div>
        <div class="cis-quick-chips">
          ${quickPresets.map((p) => `<button type="button" class="cis-chip" data-edit-chip="${esc(p)}">${esc(p.split(' ').slice(0, 3).join(' '))}</button>`).join('')}
        </div>
        <button type="button" class="cis-btn primary" id="cisWsRunEditBtn" ${ws.editBusy ? 'disabled' : ''}>${ws.editBusy ? 'Editing...' : 'Generate Edit'}</button>
        ${ws.editPreviewUrl ? `
          <div class="cis-ws-actions-grid">
            <button type="button" class="cis-btn primary" id="cisWsSaveEditBtn">Save Edited</button>
            <button type="button" class="cis-btn" id="cisWsDlEditBtn">Download Edited</button>
          </div>
          <button type="button" class="cis-btn" id="cisWsResetEditBtn">Reset to Original</button>
        ` : ''}
        <div class="cis-note">Drag the slider across the image after editing to compare Before vs After. Free reference editing guides the whole frame; pixel-perfect masked object erasure is not guaranteed.</div>
      `;
    } else if (ws.tab === 'variations') {
      bodyHtml = `
        <div class="cis-note">Variations use <strong>this exact image as reference</strong> (img2img) to keep the main subject while exploring new compositions and details.</div>
        <button type="button" class="cis-btn primary" id="cisWsRunVaryBtn" ${ws.variationBusy ? 'disabled' : ''}>${ws.variationBusy ? 'Generating variations...' : 'Create 2 Variations'}</button>
        ${ws.variationItems.length ? `
          <div class="cis-mini-grid">
            ${ws.variationItems.map((v, vi) => `
              <button type="button" class="cis-img-card" data-var-idx="${vi}" aria-label="Open variation ${vi + 1}">
                <img src="${esc(v.url)}" alt="Variation ${vi + 1}" />
                <span class="cis-img-badge">Var ${vi + 1}</span>
              </button>
            `).join('')}
          </div>
        ` : ''}
      `;
    }

    panel.innerHTML = `${tabsHtml}${statusHtml}${bodyHtml}`;

    // Bind panel tabs & buttons
    panel.querySelectorAll('[data-ws-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ws.tab = btn.getAttribute('data-ws-tab');
        ws.fitMode = true;
        ws.zoom = 1;
        ws.statusMsg = '';
        ws.statusError = false;
        renderWorkspace();
        const cv = document.getElementById('cisWsCanvas');
        if (cv) { cv.scrollTop = 0; cv.scrollLeft = 0; }
        panel.scrollTop = 0;
        saveStudioState();
      });
    });

    panel.querySelector('#cisWsRetryDlBtn')?.addEventListener('click', () => runWsDownload(item));
    panel.querySelector('#cisWsDownloadBtn')?.addEventListener('click', () => runWsDownload(item));
    panel.querySelector('#cisWsEditBtn')?.addEventListener('click', () => { ws.tab = 'edit'; renderWorkspace(); saveStudioState(); });
    panel.querySelector('#cisWsVaryBtn')?.addEventListener('click', () => { ws.tab = 'variations'; renderWorkspace(); saveStudioState(); });
    panel.querySelector('#cisWsRegenBtn')?.addEventListener('click', () => runWsRegenerate(item));
    panel.querySelector('#cisWsCopyBtn')?.addEventListener('click', () => runWsCopy(item));
    panel.querySelector('#cisWsShareBtn')?.addEventListener('click', () => runWsShare(item));
    panel.querySelector('#cisWsDeleteBtn')?.addEventListener('click', () => runWsDelete(item));

    panel.querySelectorAll('[data-edit-chip]').forEach((chip) => {
      chip.addEventListener('click', () => {
        const val = chip.getAttribute('data-edit-chip') || '';
        ws.editDraft = val;
        const inp = panel.querySelector('#cisWsEditInput');
        if (inp) { inp.value = val; inp.focus(); }
      });
    });
    const editInpEl = panel.querySelector('#cisWsEditInput');
    if (editInpEl) {
      editInpEl.addEventListener('input', () => { ws.editDraft = editInpEl.value; });
    }
    panel.querySelector('#cisWsRunEditBtn')?.addEventListener('click', () => runWsEdit(item));
    panel.querySelector('#cisWsSaveEditBtn')?.addEventListener('click', saveEditedImage);
    panel.querySelector('#cisWsDlEditBtn')?.addEventListener('click', () => {
      if (ws.editMeta) runWsDownload(ws.editMeta);
    });
    panel.querySelector('#cisWsResetEditBtn')?.addEventListener('click', () => {
      ws.editPreviewUrl = '';
      ws.editMeta = null;
      renderWorkspace();
    });

    panel.querySelector('#cisWsRunVaryBtn')?.addEventListener('click', () => runWsVariations(item));
    panel.querySelectorAll('[data-var-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const vi = Number(btn.getAttribute('data-var-idx')) || 0;
        openWorkspace(ws.variationItems, vi, 'details');
      });
    });
  }

  async function runWsDownload(item) {
    ws.statusMsg = 'Downloading original-resolution image...';
    ws.statusError = false;
    ws.retryDownload = false;
    renderWorkspacePanel();
    const res = await downloadVerifiedImage(item);
    if (res.ok) {
      ws.statusMsg = `Downloaded ${res.filename} (${formatBytes(res.byteSize)})`;
      ws.statusError = false;
      notify(`Downloaded ${res.filename}`);
    } else {
      ws.statusMsg = `Download failed: ${res.error}`;
      ws.statusError = true;
      ws.retryDownload = true;
    }
    renderWorkspacePanel();
  }

  async function runWsCopy(item) {
    try {
      if (navigator.clipboard && window.ClipboardItem) {
        // Convert to PNG blob because ClipboardItem universally accepts image/png
        const img = new Image();
        img.crossOrigin = 'anonymous';
        await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = item.url; });
        const c = document.createElement('canvas');
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        c.getContext('2d').drawImage(img, 0, 0);
        const pngBlob = await new Promise((res) => c.toBlob(res, 'image/png'));
        if (!pngBlob) throw new Error('PNG conversion failed');
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
        ws.statusMsg = 'Image copied to clipboard (PNG).';
        ws.statusError = false;
        renderWorkspacePanel();
        return;
      }
    } catch { /* fall through honestly */ }
    ws.statusMsg = 'Direct image clipboard copy is not supported in this browser for this source. Use Download instead.';
    ws.statusError = true;
    renderWorkspacePanel();
  }

  async function runWsShare(item) {
    try {
      if (navigator.share) {
        if (item.url.startsWith('data:')) {
          const blob = await (await fetch(item.url)).blob();
          const file = new File([blob], buildFilename(item), { type: blob.type || 'image/jpeg' });
          if (navigator.canShare && navigator.canShare({ files: [file] })) {
            await navigator.share({ title: 'CogniSphere AI Image', text: item.prompt, files: [file] });
            ws.statusMsg = 'Image shared.';
            ws.statusError = false;
            renderWorkspacePanel();
            return;
          }
        } else {
          await navigator.share({ title: 'CogniSphere AI Image', text: item.prompt, url: item.url });
          ws.statusMsg = 'Image link shared.';
          ws.statusError = false;
          renderWorkspacePanel();
          return;
        }
      }
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
    if (/^https?:\/\//i.test(item.url)) {
      try {
        await navigator.clipboard.writeText(item.url);
        ws.statusMsg = 'Image URL copied for sharing.';
        ws.statusError = false;
      } catch {
        ws.statusMsg = 'Share is not supported in this browser.';
        ws.statusError = true;
      }
    } else {
      ws.statusMsg = 'Web Share for local images is not supported in this browser. Download to share.';
      ws.statusError = true;
    }
    renderWorkspacePanel();
  }

  async function runWsDelete(item) {
    await dbDelete(item.id);
    galleryItems = galleryItems.filter((g) => g.id !== item.id);
    historyItems = historyItems.filter((h) => h.id !== item.id);
    ws.sourceList = ws.sourceList.filter((s) => s.id !== item.id);
    notify('Image deleted');
    if (!ws.sourceList.length) {
      closeWorkspace();
      return;
    }
    ws.index = Math.min(ws.index, ws.sourceList.length - 1);
    renderWorkspace();
    saveStudioState();
  }

  async function runWsRegenerate(item) {
    ws.statusMsg = 'Regenerating a fresh image (original preserved)...';
    ws.statusError = false;
    renderWorkspacePanel();
    const out = await requestFreeGeneration({
      prompt: item.prompt,
      style: item.style || 'auto',
      aspectRatio: item.aspectRatio || '1:1',
      quality: item.quality || 'balanced',
      count: 1,
      enhance: true,
    });
    if (!out.ok) {
      ws.statusMsg = out.error || EXHAUSTED_MSG;
      ws.statusError = true;
      renderWorkspacePanel();
      return;
    }
    if (out.items && out.items.length) {
      await persistNewItems(out.items);
      ws.sourceList.unshift(out.items[0]);
      ws.index = 0;
      ws.statusMsg = 'Generated a new result — original is preserved in gallery.';
      ws.statusError = false;
      renderWorkspace();
    }
  }

  async function runWsEdit(item) {
    const inp = document.getElementById('cisWsEditInput');
    const instr = ((inp && inp.value) || ws.editDraft || '').trim();
    if (!instr) {
      ws.statusMsg = 'Enter an editing instruction first.';
      ws.statusError = true;
      renderWorkspacePanel();
      return;
    }
    ws.editDraft = instr;
    if (!item || !item.url || !item.url.startsWith('data:image/')) {
      ws.statusMsg = 'This external URL cannot be sent directly as an img2img reference. Regenerate or upload a local image first.';
      ws.statusError = true;
      renderWorkspacePanel();
      return;
    }
    ws.editBusy = true;
    ws.statusMsg = 'Applying real reference-image edit...';
    ws.statusError = false;
    renderWorkspacePanel();

    // Internally refine prompt so the edit preserves unchanged details cleanly
    let finalEditPrompt = `${item.enhancedPrompt || item.prompt || ''}. ${instr}`.trim();
    try {
      const refRes = await fetch('/api/image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'refine',
          originalPrompt: item.originalPrompt || item.prompt || instr,
          currentPrompt: item.enhancedPrompt || item.prompt || instr,
          instruction: instr,
          style: item.style || 'auto',
          editMode: true,
          useAiDirector: true,
        }),
      });
      const refData = await refRes.json().catch(() => null);
      if (refData && refData.ok && refData.enhanced) {
        finalEditPrompt = refData.enhanced;
      }
    } catch { /* fall back gracefully to direct edit prompt */ }

    const out = await requestFreeGeneration({
      prompt: finalEditPrompt,
      originalPrompt: instr,
      editInstruction: instr,
      sourceImage: item.url,
      style: item.style || 'auto',
      aspectRatio: item.aspectRatio || '1:1',
      quality: item.quality || 'balanced',
      count: 1,
      enhance: false,
    });
    ws.editBusy = false;
    if (!out.ok || !out.items || !out.items.length) {
      ws.statusMsg = out.error || EXHAUSTED_MSG;
      ws.statusError = true;
      renderWorkspacePanel();
      return;
    }
    const edited = out.items[0];
    edited.prompt = `${item.originalPrompt || item.prompt || 'Image'} — Edit: ${instr}`;
    edited.originalPrompt = edited.prompt;
    edited.enhancedPrompt = finalEditPrompt;
    edited.parentImageId = item.id;
    edited.createdAt = Date.now();
    ws.editPreviewUrl = edited.url;
    ws.editMeta = edited;
    ws.comparePct = 50;
    ws.statusMsg = `Edit ready via ${edited.providerLabel} — drag the slider to compare Before & After.`;
    ws.statusError = false;
    renderWorkspace();
  }

  async function saveEditedImage() {
    if (!ws.editMeta) return;
    await persistNewItems([ws.editMeta]);
    ws.sourceList.unshift(ws.editMeta);
    ws.index = 0;
    ws.editPreviewUrl = '';
    ws.editMeta = null;
    ws.tab = 'details';
    ws.statusMsg = 'Edited image saved to gallery (original preserved).';
    ws.statusError = false;
    notify('Edited image saved');
    renderWorkspace();
  }

  async function runWsVariations(item) {
    if (!item.url.startsWith('data:image/')) {
      ws.statusMsg = 'Variations require a stored image reference (data URL).';
      ws.statusError = true;
      renderWorkspacePanel();
      return;
    }
    ws.variationBusy = true;
    ws.statusMsg = 'Generating 2 reference-guided variations...';
    ws.statusError = false;
    renderWorkspacePanel();
    const out = await requestFreeGeneration({
      prompt: `${item.prompt}, subtle visual variation keeping main subject`,
      sourceImage: item.url,
      style: item.style || 'auto',
      aspectRatio: item.aspectRatio || '1:1',
      quality: item.quality || 'fast',
      count: 2,
      seed: Math.floor(Math.random() * 999999),
      enhance: false,
    });
    ws.variationBusy = false;
    if (!out.ok || !out.items || !out.items.length) {
      ws.statusMsg = out.error || EXHAUSTED_MSG;
      ws.statusError = true;
      renderWorkspacePanel();
      return;
    }
    await persistNewItems(out.items);
    ws.variationItems = out.items;
    ws.statusMsg = `Created ${out.items.length} variations using original image as reference.`;
    ws.statusError = false;
    renderWorkspacePanel();
  }

  /* ========================================================================
     SHARED GENERATION PIPELINE (Supports sync Cloudflare + async AI Horde)
     ======================================================================== */
  async function persistNewItems(items) {
    for (const it of items) {
      if (!it.id) it.id = makeId('img');
      if (!it.createdAt) it.createdAt = Date.now();
      await dbPut(it);
    }
    galleryItems = [...items, ...galleryItems].slice(0, MAX_HISTORY);
    historyItems = await dbGetAll();
    if (items[0]) lastGeneratedContext = items[0];
    renderResults();
    renderHistory();
  }

  async function requestFreeGeneration(payload) {
    try {
      const res = await fetch('/api/image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        return { ok: false, error: data.error || EXHAUSTED_MSG };
      }
      if (data.status === 'queued' && data.jobId) {
        // Wait cleanly for async AI Horde job (no fake % progress)
        const maxWait = 120000;
        const t0 = Date.now();
        while (Date.now() - t0 < maxWait) {
          await new Promise((r) => setTimeout(r, 3000));
          const pr = await fetch(`/api/image?action=poll&provider=${encodeURIComponent(data.provider)}&jobId=${encodeURIComponent(data.jobId)}`);
          const pd = await pr.json().catch(() => ({}));
          if (pd.status === 'done' && Array.isArray(pd.images) && pd.images.length) {
            return { ok: true, items: normalizeImages(data, pd.images) };
          }
          if (pd.status === 'failed' || !pd.ok) {
            return { ok: false, error: pd.error || EXHAUSTED_MSG };
          }
        }
        return { ok: false, error: 'Free community queue timed out. Please retry.' };
      }
      return { ok: true, items: normalizeImages(data, data.images || []) };
    } catch (err) {
      return { ok: false, error: EXHAUSTED_MSG };
    }
  }

  function normalizeImages(data, rawImages) {
    const now = Date.now();
    return rawImages.map((im) => ({
      id: makeId('img'),
      url: im.url,
      prompt: data.originalPrompt || data.enhancedPrompt || '',
      enhancedPrompt: data.enhancedPrompt || data.originalPrompt || '',
      provider: data.provider || 'free',
      providerLabel: data.providerLabel || data.provider || 'Free Provider',
      model: im.model || data.model || '',
      style: data.style || 'auto',
      aspectRatio: data.aspectRatio || '1:1',
      quality: data.quality || 'balanced',
      width: im.width || 0,
      height: im.height || 0,
      format: im.format || '',
      mimeType: im.mimeType || '',
      byteSize: im.byteSize || 0,
      seed: im.seed ?? null,
      editOp: data.editOp || null,
      createdAt: now,
    }));
  }

  function handleReferenceUpload(e) {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (!/^image\/(png|jpeg|webp)$/i.test(file.type)) { notify('Upload a PNG, JPEG, or WebP image.'); return; }
    if (file.size > 4 * 1024 * 1024) { notify('Reference image must be 4 MB or smaller.'); return; }
    const reader = new FileReader();
    reader.onload = () => {
      referenceImage = { dataUrl: String(reader.result || ''), name: file.name, mimeType: file.type };
      renderReferencePreview();
    };
    reader.readAsDataURL(file);
  }

  function renderReferencePreview() {
    const host = document.getElementById('cisRefPreview');
    if (!host) return;
    if (!referenceImage) { host.innerHTML = ''; return; }
    host.innerHTML = `
      <div class="cis-ref-card">
        <img class="cis-ref-thumb" src="${esc(referenceImage.dataUrl)}" alt="Reference image" />
        <div class="cis-ref-meta"><strong>${esc(referenceImage.name)}</strong>Reference active for img2img edit.</div>
        <button type="button" class="cis-btn xs" id="cisClearRefBtn">Remove</button>
      </div>
    `;
    document.getElementById('cisClearRefBtn').addEventListener('click', () => {
      referenceImage = null;
      renderReferencePreview();
    });
  }

  async function runPromptEnhance(mode = 'enhance', triggerBtn = null) {
    const promptEl = document.getElementById('cisPrompt');
    const enhancedEl = document.getElementById('cisEnhancedPrompt');
    const baseText = (mode === 'details' && document.getElementById('cisEnhancedWrap').style.display !== 'none' && enhancedEl.value.trim())
      ? enhancedEl.value.trim()
      : (promptEl.value || '').trim();
    if (!baseText) { notify('Enter a prompt first'); promptEl.focus(); return; }

    const allBtns = Array.from(document.querySelectorAll('#cisPromptTools [data-pmode]'));
    const origLabel = triggerBtn ? triggerBtn.textContent : '';
    allBtns.forEach((b) => { b.disabled = true; });
    if (triggerBtn) triggerBtn.textContent = '...';
    try {
      const r = await fetch('/api/image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'enhance',
          mode,
          prompt: baseText,
          style: document.getElementById('cisStyle').value,
          lighting: document.getElementById('cisLighting')?.value || 'auto',
          cameraAngle: document.getElementById('cisCameraAngle')?.value || 'auto',
          composition: document.getElementById('cisComposition')?.value || 'auto',
          colorPalette: document.getElementById('cisColorPalette')?.value || 'auto',
          negativePrompt: document.getElementById('cisNegPrompt').value,
          editMode: Boolean(referenceImage),
        }),
      });
      const data = await r.json();
      if (!r.ok || !data.ok) throw new Error(data.error || 'Could not enhance prompt');
      enhancedEl.value = data.enhanced;
      document.getElementById('cisEnhancedWrap').style.display = 'flex';
      const enhRadio = document.querySelector('input[name="cisPromptChoice"][value="enhanced"]');
      if (enhRadio) enhRadio.checked = true;
      const metaEl = document.getElementById('cisPromptMeta');
      if (metaEl && data.categoryLabel) {
        metaEl.textContent = data.categoryLabel;
        metaEl.dataset.category = data.categoryLabel;
        metaEl.style.display = 'inline-flex';
      }
      const byEl = document.getElementById('cisEnhancedBy');
      if (byEl) {
        byEl.textContent = String(data.enhancedBy || '').startsWith('free_llm:') ? 'AI Director' : 'Smart Director';
      }
      if (data.negativePrompt && !document.getElementById('cisNegPrompt').value) {
        document.getElementById('cisNegPrompt').value = data.negativePrompt;
      }
      saveStudioState();
      notify(`Prompt updated (${data.categoryLabel || mode}) — editable before generating`);
    } catch (err) {
      notify(err.message || 'Prompt enhancement failed');
    } finally {
      allBtns.forEach((b) => { b.disabled = false; });
      if (triggerBtn) triggerBtn.textContent = origLabel;
    }
  }

  function renderGenCard(state) {
    const host = document.getElementById('cisGenCardHost');
    if (!host) return;
    if (!state) { host.innerHTML = ''; return; }
    const tags = [];
    if (state.providerLabel) tags.push(state.providerLabel);
    if (state.aspectRatio) tags.push(state.aspectRatio);
    if (state.quality) tags.push(state.quality);
    host.innerHTML = `
      <div class="cis-gen-card ${state.error ? 'error' : ''}">
        <div class="cis-gen-head">
          <span class="cis-gen-status">${esc(state.statusText || 'Ready')}</span>
          <div style="display:flex;gap:6px;">
            ${state.canCancel ? '<button type="button" class="cis-btn xs" id="cisCancelGenBtn">Cancel</button>' : ''}
            ${state.error ? '<button type="button" class="cis-btn xs" id="cisRetryGenBtn">Retry</button>' : ''}
          </div>
        </div>
        ${state.loading ? '<div class="cis-pulse-line" aria-hidden="true"></div>' : ''}
        ${tags.length ? `<div class="cis-gen-meta">${tags.map((t) => `<span class="cis-meta-tag">${esc(t)}</span>`).join('')}</div>` : ''}
      </div>
    `;
    document.getElementById('cisCancelGenBtn')?.addEventListener('click', cancelActiveGeneration);
    document.getElementById('cisRetryGenBtn')?.addEventListener('click', () => runGenerate());
  }

  function cancelActiveGeneration() {
    if (activeAbort) { activeAbort.abort(); activeAbort = null; }
    if (activePollTimer) { clearTimeout(activePollTimer); activePollTimer = null; }
    if (activeJob) {
      fetch('/api/image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'cancel', provider: activeJob.provider, jobId: activeJob.jobId }),
      }).catch(() => { });
      activeJob = null;
    }
    const genBtn = document.getElementById('cisGenerateBtn');
    if (genBtn) genBtn.disabled = false;
    renderGenCard({ statusText: 'Generation canceled.' });
  }

  async function loadPuterScript() {
    if (window.puter && window.puter.ai && typeof window.puter.ai.txt2img === 'function') return true;
    if (puterLoaded) return false;
    puterLoaded = true;
    return new Promise((resolve) => {
      const s = document.createElement('script');
      s.src = 'https://js.puter.com/v2/';
      s.async = true;
      s.onload = () => resolve(Boolean(window.puter && window.puter.ai && typeof window.puter.ai.txt2img === 'function'));
      s.onerror = () => resolve(false);
      document.head.appendChild(s);
    });
  }

  async function runGenerate(overrides = {}) {
    if (activeAbort || activePollTimer) cancelActiveGeneration();
    const promptInput = document.getElementById('cisPrompt');
    const enhancedInput = document.getElementById('cisEnhancedPrompt');
    const rawPrompt = String(overrides.prompt !== undefined ? overrides.prompt : promptInput.value || '').trim();
    if (!rawPrompt) { notify('Enter an image prompt first'); promptInput.focus(); return; }

    const promptChoice = document.querySelector('input[name="cisPromptChoice"]:checked')?.value || 'enhanced';
    const useEdited = !overrides.prompt
      && promptChoice === 'enhanced'
      && document.getElementById('cisEnhancedWrap').style.display !== 'none'
      && enhancedInput.value.trim();

    const style = overrides.style || document.getElementById('cisStyle').value;
    const aspectRatio = overrides.aspectRatio || document.getElementById('cisAspect').value;
    const quality = overrides.quality || document.getElementById('cisQuality').value;
    const count = Number(overrides.count || document.getElementById('cisCount').value) || 1;
    const provider = overrides.provider || document.getElementById('cisProvider').value;
    const lighting = overrides.lighting || document.getElementById('cisLighting')?.value || 'auto';
    const cameraAngle = overrides.cameraAngle || document.getElementById('cisCameraAngle')?.value || 'auto';
    const composition = overrides.composition || document.getElementById('cisComposition')?.value || 'auto';
    const colorPalette = overrides.colorPalette || document.getElementById('cisColorPalette')?.value || 'auto';
    const negativePrompt = document.getElementById('cisNegPrompt').value.trim();
    const seedVal = overrides.seed !== undefined ? overrides.seed : document.getElementById('cisSeed').value.trim();
    const denoisingStrength = Number(document.getElementById('cisDenoise').value) || 0.65;
    const autoEnhance = overrides.enhance !== undefined
      ? Boolean(overrides.enhance)
      : (!useEdited && promptChoice !== 'original' && document.getElementById('cisAutoEnhance').checked);
    const promptToSend = useEdited ? enhancedInput.value.trim() : rawPrompt;
    const refData = overrides.sourceImage !== undefined ? overrides.sourceImage : (referenceImage ? referenceImage.dataUrl : '');

    const genBtn = document.getElementById('cisGenerateBtn');
    genBtn.disabled = true;

    if (provider === 'puter' && !refData) {
      renderGenCard({ statusText: 'Connecting to Puter.js (your free Puter account)...', aspectRatio, quality, loading: true, canCancel: true });
      const ok = await loadPuterScript();
      if (!ok) {
        renderGenCard({ statusText: 'Could not load Puter.js SDK. Select Auto (Free Only) instead.', error: true });
        genBtn.disabled = false;
        return;
      }
      try {
        const imgEl = await window.puter.ai.txt2img(promptToSend, { model: 'prunaai/p-image' });
        const src = imgEl && imgEl.src ? imgEl.src : '';
        if (!src) throw new Error('Puter.js returned no image.');
        const dims = await measureImageBlobMeta(src);
        const items = [{
          id: makeId('img'), url: src, prompt: promptToSend, enhancedPrompt: promptToSend,
          provider: 'puter', providerLabel: 'Puter.js', model: 'prunaai/p-image',
          style, aspectRatio, quality, width: dims.width, height: dims.height, createdAt: Date.now(),
        }];
        await persistNewItems(items);
        renderGenCard(null);
      } catch (err) {
        renderGenCard({ statusText: err.message || 'Puter.js generation failed.', error: true });
      }
      genBtn.disabled = false;
      return;
    }

    activeAbort = new AbortController();
    renderGenCard({
      statusText: refData ? 'Generating reference-guided image...' : 'Generating...',
      aspectRatio,
      quality,
      loading: true,
      canCancel: true,
    });

    try {
      const res = await fetch('/api/image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: activeAbort.signal,
        body: JSON.stringify({
          prompt: promptToSend,
          originalPrompt: rawPrompt,
          style,
          aspectRatio,
          quality,
          count,
          provider,
          lighting,
          cameraAngle,
          composition,
          colorPalette,
          negativePrompt,
          seed: seedVal === '' ? undefined : Number(seedVal),
          sourceImage: refData || undefined,
          denoisingStrength,
          enhance: autoEnhance,
        }),
      });
      const data = await res.json().catch(() => ({}));
      activeAbort = null;

      if (!res.ok || !data.ok) {
        renderGenCard({ statusText: data.error || EXHAUSTED_MSG, aspectRatio, quality, error: true });
        genBtn.disabled = false;
        fetchProviders();
        return;
      }

      if (data.status === 'queued' && data.jobId) {
        activeJob = { provider: data.provider, jobId: data.jobId };
        renderGenCard({ statusText: `Queued on ${data.providerLabel}...`, providerLabel: data.providerLabel, aspectRatio, quality, loading: true, canCancel: true });
        pollAsyncJob(data);
        return;
      }

      const items = normalizeImages(data, data.images || []);
      await persistNewItems(items);
      renderGenCard(null);
      genBtn.disabled = false;
      fetchProviders();
    } catch (err) {
      activeAbort = null;
      genBtn.disabled = false;
      if (err && err.name === 'AbortError') return;
      renderGenCard({ statusText: EXHAUSTED_MSG, error: true });
    }
  }

  function pollAsyncJob(initialData) {
    const startTime = Date.now();
    const step = async () => {
      if (!activeJob) return;
      if (Date.now() - startTime > 150000) {
        cancelActiveGeneration();
        renderGenCard({ statusText: 'Free community queue timed out. Please retry.', error: true });
        return;
      }
      try {
        const r = await fetch(`/api/image?action=poll&provider=${encodeURIComponent(activeJob.provider)}&jobId=${encodeURIComponent(activeJob.jobId)}`);
        const data = await r.json().catch(() => ({}));
        if (!activeJob) return;
        if (data.status === 'done' && Array.isArray(data.images) && data.images.length) {
          activeJob = null;
          activePollTimer = null;
          document.getElementById('cisGenerateBtn').disabled = false;
          await persistNewItems(normalizeImages(initialData, data.images));
          renderGenCard(null);
          fetchProviders();
          return;
        }
        if (data.status === 'failed' || !data.ok) {
          activeJob = null;
          activePollTimer = null;
          document.getElementById('cisGenerateBtn').disabled = false;
          renderGenCard({ statusText: data.error || 'Free worker failed.', error: true });
          return;
        }
        const pos = typeof data.queuePosition === 'number' ? `Position #${data.queuePosition}` : 'In queue';
        const wait = typeof data.waitTimeSec === 'number' ? ` · est. ~${data.waitTimeSec}s` : '';
        renderGenCard({
          statusText: `Queued on ${initialData.providerLabel} — ${pos}${wait}`,
          providerLabel: initialData.providerLabel,
          aspectRatio: initialData.aspectRatio,
          quality: initialData.quality,
          loading: true,
          canCancel: true,
        });
        activePollTimer = setTimeout(step, 3200);
      } catch {
        activePollTimer = setTimeout(step, 4000);
      }
    };
    activePollTimer = setTimeout(step, 2500);
  }

  function open(opts = {}) {
    ensureStudioDom();
    document.getElementById('cisBackdrop').classList.add('open');
    fetchProviders();
    hydrateHistory();
    if (opts.prompt) {
      document.getElementById('cisPrompt').value = String(opts.prompt);
      if (opts.autoGenerate) setTimeout(() => runGenerate({ prompt: opts.prompt }), 120);
    }
    saveStudioState({ open: true });
  }

  function close() {
    const bd = document.getElementById('cisBackdrop');
    if (bd) bd.classList.remove('open');
    ws.open = false;
    const wsEl = document.getElementById('cisWsOverlay');
    if (wsEl) wsEl.classList.remove('open');
    saveStudioState({ open: false, wsOpen: false, wsImageId: '' });
  }

  window.CogniImageStudio = {
    open,
    close,
    generate: runGenerate,
    openWorkspace: (list, idx = 0, tab = 'details') => {
      ensureStudioDom();
      const arr = Array.isArray(list) ? list : [list];
      openWorkspace(arr, idx, tab);
    },
    saveGeneratedItems: async (items) => {
      if (Array.isArray(items) && items.length) {
        await persistNewItems(items);
      }
    },
    getSavedItems: () => dbGetAll(),
    getLastGenerated: () => lastGeneratedContext,
  };

  function wireEntryButtons() {
    const railBtn = document.getElementById('csImgGenRailBtn');
    if (railBtn && !railBtn.dataset.cisBound) {
      railBtn.dataset.cisBound = '1';
      railBtn.setAttribute('data-tooltip', 'Image Studio (Free)');
      railBtn.setAttribute('aria-label', 'Open Free Image Studio');
      railBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        open();
      }, true);
    }
    const tbBtn = document.getElementById('csGenImgToolbarBtn');
    if (tbBtn && !tbBtn.dataset.cisBound) {
      tbBtn.dataset.cisBound = '1';
      tbBtn.setAttribute('title', 'Open Free Image Studio');
      tbBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const ta = document.getElementById('csMultilineTextarea');
        const initialPrompt = ta && ta.value.trim() ? ta.value.trim() : '';
        open(initialPrompt ? { prompt: initialPrompt } : {});
      }, true);
    }
  }

  function wireNaturalLanguageTrigger() {
    if (document.body.dataset.cisNlBound) return;
    document.body.dataset.cisNlBound = '1';
    const INFO_Q_RE = /^(?:what\s+(?:is|are)|how\s+(?:does|do|to\s+learn)|why\s+|explain|describe|compare|difference\s+between|history\s+of)\b/i;
    const TEXT_PROMPT_ASK_RE = /\b(?:image|photo|picture|portrait|video|art|poster|logo|thumbnail|midjourney|dall-?e|flux|stable\s+diffusion|ai|system|chatgpt|text)\s+prompts?\b|\bprompts?\s+(?:for|to|about)\b/i;
    const IMG_GEN_RE = /^(?:please\s+|can\s+you\s+|could\s+you\s+)?(?:generate|create|make|draw|paint|render|design|illustrate)\s+(?:me\s+)?(?:an?\s+|the\s+)?(?:ai\s+|realistic\s+|cinematic\s+|professional\s+|minimalist\s+|anime\s+|3d\s+|digital\s+|detailed\s+|educational\s+|scientific\s+|couple\s+|portrait\s+)*(?:image|picture|photo|photograph|portrait|illustration|artwork|poster|logo|icon|emblem|banner|wallpaper|infographic|graphic|render|sketch|painting|avatar|character|mockup|ui\s+concept|brand\s+mark|book\s+cover|album\s+cover|thumbnail|flyer)\b[\s\S]{3,}/i;
    const IMG_EDIT_RE = /\b(?:change\s+(?:the\s+)?(?:background|lighting|sky|clothing|outfit|style)|replace\s+(?:the\s+)?background|remove\s+(?:the\s+)?(?:object|person|text|watermark|background)|make\s+it\s+(?:more\s+)?(?:realistic|cinematic|anime|3d|dramatic|brighter|darker)|convert\s+(?:it|this\s+image)\s+to|restore\s+(?:this|my)\s+photo)\b/i;

    const tryIntercept = (e, inputEl) => {
      if (!inputEl) return false;
      // Let Chat-Based Image Design handle natural-language image requests directly inside the chat box
      if (window.CogniChatImageDesign && window.CogniChatImageDesign.enabled) return false;
      const val = (inputEl.value || '').trim();
      if (!val || INFO_Q_RE.test(val) || TEXT_PROMPT_ASK_RE.test(val)) return false;
      if (IMG_EDIT_RE.test(val) && lastGeneratedContext && lastGeneratedContext.url && lastGeneratedContext.url.startsWith('data:image/')) {
        e.preventDefault();
        e.stopPropagation();
        if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
        inputEl.value = '';
        const mirror = document.getElementById('askCognispherePillInput');
        const mainTa = document.getElementById('csMultilineTextarea');
        if (mirror) mirror.value = '';
        if (mainTa) mainTa.value = '';
        open();
        referenceImage = { dataUrl: lastGeneratedContext.url, name: 'Previous generation', mimeType: lastGeneratedContext.mimeType || 'image/jpeg' };
        renderReferencePreview();
        document.getElementById('cisPrompt').value = val;
        setTimeout(() => runGenerate({ prompt: val, sourceImage: lastGeneratedContext.url }), 120);
        return true;
      }
      if (IMG_GEN_RE.test(val)) {
        e.preventDefault();
        e.stopPropagation();
        if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
        inputEl.value = '';
        const mirror = document.getElementById('askCognispherePillInput');
        const mainTa = document.getElementById('csMultilineTextarea');
        if (mirror) mirror.value = '';
        if (mainTa) mainTa.value = '';
        const cleaned = val
          .replace(/^(?:please\s+|can\s+you\s+|could\s+you\s+)?(?:generate|create|make|draw|paint|render|design|illustrate)\s+(?:me\s+)?/i, '')
          .replace(/^(?:an?\s+|the\s+)?(?:ai\s+)?(?:image|picture|photo|photograph|illustration|artwork|render)\s+(?:of|showing|depicting|with|featuring)\s+/i, '')
          .trim();
        open({ prompt: cleaned || val, autoGenerate: true });
        return true;
      }
      return false;
    };

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.shiftKey) return;
      const t = e.target;
      if (!t || (t.id !== 'csMultilineTextarea' && t.id !== 'askCognispherePillInput')) return;
      tryIntercept(e, t);
    }, true);

    document.addEventListener('click', (e) => {
      const btn = e.target && e.target.closest ? e.target.closest('#askCognispherePillSubmit') : null;
      if (!btn) return;
      const inputEl = document.getElementById('csMultilineTextarea') || document.getElementById('askCognispherePillInput');
      tryIntercept(e, inputEl);
    }, true);
  }

  let wireTimer = null;
  function stopWireTimerIfBound() {
    const r = document.getElementById('csImgGenRailBtn');
    const t = document.getElementById('csGenImgToolbarBtn');
    if (r && r.dataset.cisBound && t && t.dataset.cisBound && wireTimer) {
      clearInterval(wireTimer);
      wireTimer = null;
    }
  }

  window.addEventListener('DOMContentLoaded', () => {
    wireEntryButtons();
    wireNaturalLanguageTrigger();
    restoreStudioStateIfOpen();
    stopWireTimerIfBound();
  });
  window.addEventListener('load', () => {
    wireEntryButtons();
    stopWireTimerIfBound();
  });
  window.addEventListener('pagehide', () => {
    const bd = document.getElementById('cisBackdrop');
    if (bd && bd.classList.contains('open')) saveStudioState();
  });
  wireTimer = setInterval(() => {
    wireEntryButtons();
    stopWireTimerIfBound();
  }, 1500);
})();
