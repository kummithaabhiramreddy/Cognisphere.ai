/* ==========================================================================
   CogniSphere AI — Complete Free-Only Image Studio (Client Module)
   Zero paid APIs · Zero hardcoded keys · Zero fake progress percentages
   Supports: Cloudflare Workers AI, NVIDIA NIM, AI Horde (free anon + img2img),
   optional local SD server, and opt-in Puter.js (user-pays free allowance).
   ========================================================================== */

(function () {
  'use strict';

  const HISTORY_KEY = 'csImageStudioHistoryV1';
  const MAX_HISTORY = 24;
  const EXHAUSTED_MSG = 'Free image-generation capacity is temporarily unavailable. Please try again later.';

  let metaCache = null;
  let activeAbort = null;
  let activePollTimer = null;
  let activeJob = null; // { provider, jobId }
  let referenceImage = null; // { dataUrl, name, mimeType }
  let activeResults = [];
  let lastGeneratedContext = null; // { prompt, enhancedPrompt, style, aspectRatio, quality, url, provider }
  let historyItems = loadHistory();
  let puterLoaded = false;

  function loadHistory() {
    try {
      const raw = localStorage.getItem(HISTORY_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr.slice(0, MAX_HISTORY) : [];
    } catch {
      return [];
    }
  }

  function saveHistory() {
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(historyItems.slice(0, MAX_HISTORY)));
    } catch {
      // Storage quota safeguard: trim older items and keep metadata
      try {
        historyItems = historyItems.slice(0, 8);
        localStorage.setItem(HISTORY_KEY, JSON.stringify(historyItems));
      } catch { /* ignore */ }
    }
  }

  function esc(str) {
    return String(str || '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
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

  async function fetchProviders() {
    try {
      const r = await fetch('/api/image?action=providers', { headers: { Accept: 'application/json' } });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      metaCache = await r.json();
      renderProviderStrip();
      populateSelectOptions();
    } catch (e) {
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
        (p.dailyRequests ? ` (${p.dailyRequests} today)` : '') +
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
    if (Array.from(pSel.options).some((o) => o.value === prev)) pSel.value = prev;
  }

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
            <button type="button" class="cis-btn xs" id="cisRefreshProvidersBtn" title="Refresh free provider status">Refresh Status</button>
            <button type="button" class="cis-icon-btn" id="cisCloseBtn" aria-label="Close Image Studio">×</button>
          </div>
        </div>
        <div class="cis-body">
          <aside class="cis-config">
            <div class="cis-field">
              <div class="cis-label-row">
                <label class="cis-label" for="cisPrompt">Prompt</label>
                <button type="button" class="cis-btn xs" id="cisEnhanceBtn">Enhance Prompt</button>
              </div>
              <textarea id="cisPrompt" class="cis-textarea" placeholder="Describe the image you want to generate (e.g. A futuristic eco-city at sunset over a calm river)"></textarea>
            </div>

            <div class="cis-field" id="cisEnhancedWrap" style="display:none;">
              <div class="cis-label-row">
                <label class="cis-label" for="cisEnhancedPrompt">Enhanced Prompt (Editable)</label>
                <button type="button" class="cis-btn xs" id="cisClearEnhancedBtn">Reset</button>
              </div>
              <textarea id="cisEnhancedPrompt" class="cis-textarea" style="min-height:66px;"></textarea>
            </div>

            <div class="cis-row-2">
              <div class="cis-field">
                <label class="cis-label" for="cisStyle">Style</label>
                <select id="cisStyle" class="cis-select">
                  <option value="auto">Auto</option>
                  <option value="photorealistic">Photorealistic</option>
                  <option value="cinematic">Cinematic</option>
                  <option value="digital_art">Digital Art</option>
                  <option value="illustration">Illustration</option>
                  <option value="3d_render">3D Render</option>
                  <option value="anime">Anime</option>
                  <option value="minimalist">Minimalist</option>
                  <option value="watercolor">Watercolor</option>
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
                  <option value="4:3">4:3 Classic</option>
                  <option value="3:4">3:4 Vertical</option>
                </select>
              </div>
            </div>

            <div class="cis-row-2">
              <div class="cis-field">
                <label class="cis-label" for="cisQuality">Quality</label>
                <select id="cisQuality" class="cis-select">
                  <option value="fast">Fast</option>
                  <option value="balanced" selected>Balanced</option>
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
              <strong>Strict Zero-Cost Policy:</strong> Paid APIs are never enabled. Cloudflare gives 10,000 free Neurons/day (resets 00:00 UTC). AI Horde works free anonymously without any key (queue times vary). Exact masked object removal is not guaranteed on free community img2img workers.
            </div>
          </aside>

          <main class="cis-stage">
            <div class="cis-provider-strip" id="cisProviderStrip"></div>
            <div id="cisGenCardHost"></div>

            <div class="cis-conv-row" id="cisFollowupRow" style="display:none;">
              <input id="cisFollowupInput" class="cis-input" type="text" placeholder="Follow-up edit (e.g. Make it more realistic, change the background to snow...)" />
              <button type="button" class="cis-btn" id="cisFollowupBtn">Apply Edit</button>
            </div>

            <div id="cisResultsHost"></div>

            <div class="cis-section-title" id="cisHistoryTitle" style="display:none;">
              <span>Recent Free Generations</span>
              <button type="button" class="cis-btn xs" id="cisClearHistoryBtn">Clear</button>
            </div>
            <div class="cis-results-grid" id="cisHistoryGrid"></div>
          </main>
        </div>
      </div>
    `;
    document.body.appendChild(bd);

    // Fullscreen overlay
    const fs = document.createElement('div');
    fs.id = 'cisFsOverlay';
    fs.className = 'cis-fs-overlay';
    fs.innerHTML = `
      <img id="cisFsImg" alt="Generated image fullscreen preview" />
      <div class="cis-fs-bar">
        <button type="button" class="cis-btn" id="cisFsDownloadBtn">Download</button>
        <button type="button" class="cis-btn" id="cisFsCloseBtn">Close</button>
      </div>
    `;
    document.body.appendChild(fs);

    bindStudioEvents();
    renderResults();
    renderHistory();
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
    document.getElementById('cisEnhanceBtn').addEventListener('click', runPromptEnhance);
    document.getElementById('cisClearEnhancedBtn').addEventListener('click', () => {
      document.getElementById('cisEnhancedPrompt').value = '';
      document.getElementById('cisEnhancedWrap').style.display = 'none';
    });
    document.getElementById('cisGenerateBtn').addEventListener('click', () => runGenerate());
    document.getElementById('cisFollowupBtn').addEventListener('click', runFollowupEdit);
    document.getElementById('cisFollowupInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        runFollowupEdit();
      }
    });
    document.getElementById('cisRefInput').addEventListener('change', handleReferenceUpload);
    document.getElementById('cisClearHistoryBtn').addEventListener('click', () => {
      historyItems = [];
      saveHistory();
      renderHistory();
      notify('Image history cleared');
    });

    // Fullscreen overlay controls
    document.getElementById('cisFsCloseBtn').addEventListener('click', () => {
      document.getElementById('cisFsOverlay').classList.remove('open');
    });
    document.getElementById('cisFsOverlay').addEventListener('click', (e) => {
      if (e.target.id === 'cisFsOverlay') e.target.classList.remove('open');
    });
    document.getElementById('cisFsDownloadBtn').addEventListener('click', () => {
      const src = document.getElementById('cisFsImg').src;
      if (src) downloadImage(src, 'cognisphere-image');
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const fs = document.getElementById('cisFsOverlay');
        if (fs && fs.classList.contains('open')) { fs.classList.remove('open'); return; }
        const bd = document.getElementById('cisBackdrop');
        if (bd && bd.classList.contains('open')) close();
      }
    });
  }

  function handleReferenceUpload(e) {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (!/^image\/(png|jpeg|webp)$/i.test(file.type)) {
      notify('Upload a PNG, JPEG, or WebP image.');
      return;
    }
    if (file.size > 4 * 1024 * 1024) {
      notify('Reference image must be 4 MB or smaller.');
      return;
    }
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
    if (!referenceImage) {
      host.innerHTML = '';
      return;
    }
    host.innerHTML = `
      <div class="cis-ref-card">
        <img class="cis-ref-thumb" src="${esc(referenceImage.dataUrl)}" alt="Reference image" />
        <div class="cis-ref-meta">
          <strong>${esc(referenceImage.name || 'Reference image')}</strong>
          Used for free img2img / editing (AI Horde or local SD server)
        </div>
        <button type="button" class="cis-btn xs" id="cisClearRefBtn">Remove</button>
      </div>
    `;
    document.getElementById('cisClearRefBtn').addEventListener('click', () => {
      referenceImage = null;
      renderReferencePreview();
    });
  }

  async function runPromptEnhance() {
    const promptEl = document.getElementById('cisPrompt');
    const raw = (promptEl.value || '').trim();
    if (!raw) {
      notify('Enter a prompt first');
      promptEl.focus();
      return;
    }
    const btn = document.getElementById('cisEnhanceBtn');
    btn.disabled = true;
    btn.textContent = 'Enhancing...';
    try {
      const r = await fetch('/api/image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'enhance',
          prompt: raw,
          style: document.getElementById('cisStyle').value,
          negativePrompt: document.getElementById('cisNegPrompt').value,
          editMode: Boolean(referenceImage),
        }),
      });
      const data = await r.json();
      if (!r.ok || !data.ok) throw new Error(data.error || 'Could not enhance prompt');
      document.getElementById('cisEnhancedPrompt').value = data.enhanced;
      document.getElementById('cisEnhancedWrap').style.display = 'flex';
      if (data.negativePrompt && !document.getElementById('cisNegPrompt').value) {
        document.getElementById('cisNegPrompt').value = data.negativePrompt;
      }
      notify('Prompt enhanced — feel free to edit it');
    } catch (err) {
      notify(err.message || 'Prompt enhancement failed');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Enhance Prompt';
    }
  }

  function renderGenCard(state) {
    const host = document.getElementById('cisGenCardHost');
    if (!host) return;
    if (!state) {
      host.innerHTML = '';
      return;
    }
    const tags = [];
    if (state.providerLabel) tags.push(state.providerLabel);
    if (state.model) tags.push(state.model);
    if (state.aspectRatio) tags.push(state.aspectRatio);
    if (state.quality) tags.push(state.quality);
    if (state.editOp) tags.push(`edit: ${state.editOp.replace(/_/g, ' ')}`);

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
        ${state.prompt ? `<div class="cis-gen-prompt">${esc(state.prompt)}</div>` : ''}
        ${state.note ? `<div style="font-size:11.5px;color:#BDBDBD;">${esc(state.note)}</div>` : ''}
        ${tags.length ? `<div class="cis-gen-meta">${tags.map((t) => `<span class="cis-meta-tag">${esc(t)}</span>`).join('')}</div>` : ''}
      </div>
    `;
    const cancelBtn = document.getElementById('cisCancelGenBtn');
    if (cancelBtn) cancelBtn.addEventListener('click', cancelActiveGeneration);
    const retryBtn = document.getElementById('cisRetryGenBtn');
    if (retryBtn) retryBtn.addEventListener('click', () => runGenerate());
  }

  function cancelActiveGeneration() {
    if (activeAbort) {
      activeAbort.abort();
      activeAbort = null;
    }
    if (activePollTimer) {
      clearTimeout(activePollTimer);
      activePollTimer = null;
    }
    if (activeJob) {
      fetch('/api/image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'cancel', provider: activeJob.provider, jobId: activeJob.jobId }),
      }).catch(() => {});
      activeJob = null;
    }
    document.getElementById('cisGenerateBtn').disabled = false;
    renderGenCard({ statusText: 'Generation canceled.', error: false });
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

  async function runPuterGeneration(prompt, style, aspectRatio, quality) {
    renderGenCard({ statusText: 'Connecting to Puter.js (your free Puter account)...', prompt, loading: true, canCancel: true });
    const ok = await loadPuterScript();
    if (!ok) {
      renderGenCard({ statusText: 'Could not load Puter.js client SDK. Try Auto (Free Only) instead.', error: true });
      return;
    }
    try {
      const imgEl = await window.puter.ai.txt2img(prompt, { model: 'prunaai/p-image' });
      const src = imgEl && imgEl.src ? imgEl.src : '';
      if (!src) throw new Error('Puter.js returned no image.');
      handleFinishedImages({
        provider: 'puter',
        providerLabel: 'Puter.js (User Account)',
        model: 'prunaai/p-image',
        originalPrompt: prompt,
        enhancedPrompt: prompt,
        style,
        aspectRatio,
        quality,
        images: [{ url: src, mimeType: 'image/png' }],
      });
    } catch (err) {
      renderGenCard({ statusText: err.message || 'Puter.js generation failed or was canceled.', error: true });
    }
  }

  async function runGenerate(overrides = {}) {
    if (activeAbort || activePollTimer) cancelActiveGeneration();

    const promptInput = document.getElementById('cisPrompt');
    const enhancedInput = document.getElementById('cisEnhancedPrompt');
    const rawPrompt = String(overrides.prompt !== undefined ? overrides.prompt : promptInput.value || '').trim();
    if (!rawPrompt) {
      notify('Enter an image prompt first');
      promptInput.focus();
      return;
    }

    const useEditedEnhanced = !overrides.prompt
      && document.getElementById('cisEnhancedWrap').style.display !== 'none'
      && enhancedInput.value.trim();

    const style = overrides.style || document.getElementById('cisStyle').value;
    const aspectRatio = overrides.aspectRatio || document.getElementById('cisAspect').value;
    const quality = overrides.quality || document.getElementById('cisQuality').value;
    const count = Number(overrides.count || document.getElementById('cisCount').value) || 1;
    const provider = overrides.provider || document.getElementById('cisProvider').value;
    const negativePrompt = document.getElementById('cisNegPrompt').value.trim();
    const seedVal = overrides.seed !== undefined ? overrides.seed : document.getElementById('cisSeed').value.trim();
    const denoisingStrength = Number(document.getElementById('cisDenoise').value) || 0.65;
    const autoEnhance = overrides.enhance !== undefined
      ? Boolean(overrides.enhance)
      : (!useEditedEnhanced && document.getElementById('cisAutoEnhance').checked);

    const promptToSend = useEditedEnhanced ? enhancedInput.value.trim() : rawPrompt;
    const refData = overrides.sourceImage !== undefined
      ? overrides.sourceImage
      : (referenceImage ? referenceImage.dataUrl : '');

    const genBtn = document.getElementById('cisGenerateBtn');
    genBtn.disabled = true;

    if (provider === 'puter' && !refData) {
      await runPuterGeneration(promptToSend, style, aspectRatio, quality);
      genBtn.disabled = false;
      return;
    }

    activeAbort = new AbortController();
    renderGenCard({
      statusText: refData ? 'Submitting free image edit request...' : 'Requesting free image provider...',
      prompt: promptToSend,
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
          editInstruction: overrides.editInstruction || '',
          style,
          aspectRatio,
          quality,
          count,
          provider,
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
        renderGenCard({
          statusText: data.error || EXHAUSTED_MSG,
          prompt: promptToSend,
          aspectRatio,
          quality,
          error: true,
        });
        genBtn.disabled = false;
        fetchProviders();
        return;
      }

      if (data.status === 'queued' && data.jobId) {
        activeJob = { provider: data.provider, jobId: data.jobId };
        renderGenCard({
          statusText: `Queued on ${data.providerLabel} — waiting for free worker...`,
          prompt: data.enhancedPrompt || promptToSend,
          providerLabel: data.providerLabel,
          model: data.model,
          aspectRatio,
          quality,
          editOp: data.editOp,
          note: data.editLimitationNote || 'Real queue status updates every 3s (no fake percentage).',
          loading: true,
          canCancel: true,
        });
        pollAsyncJob(data);
        return;
      }

      handleFinishedImages(data);
      genBtn.disabled = false;
      fetchProviders();
    } catch (err) {
      activeAbort = null;
      genBtn.disabled = false;
      if (err && err.name === 'AbortError') return;
      renderGenCard({ statusText: EXHAUSTED_MSG, prompt: promptToSend, error: true });
    }
  }

  function pollAsyncJob(initialData) {
    const startTime = Date.now();
    const maxWaitMs = 150000;
    const step = async () => {
      if (!activeJob) return;
      if (Date.now() - startTime > maxWaitMs) {
        cancelActiveGeneration();
        renderGenCard({ statusText: 'Free community queue timed out. Please retry or configure Cloudflare/NVIDIA.', error: true });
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
          handleFinishedImages({ ...initialData, images: data.images });
          fetchProviders();
          return;
        }
        if (data.status === 'failed' || !data.ok) {
          activeJob = null;
          activePollTimer = null;
          document.getElementById('cisGenerateBtn').disabled = false;
          renderGenCard({ statusText: data.error || 'Free worker failed to generate image.', error: true });
          return;
        }
        const pos = typeof data.queuePosition === 'number' ? `Position #${data.queuePosition}` : 'In queue';
        const wait = typeof data.waitTimeSec === 'number' ? ` · est. ~${data.waitTimeSec}s` : '';
        renderGenCard({
          statusText: `Queued on ${initialData.providerLabel} — ${pos}${wait}`,
          prompt: initialData.enhancedPrompt || initialData.originalPrompt,
          providerLabel: initialData.providerLabel,
          model: initialData.model,
          aspectRatio: initialData.aspectRatio,
          quality: initialData.quality,
          editOp: initialData.editOp,
          note: data.isPossible === false ? 'No free worker currently matches these settings. Try Fast quality.' : (initialData.editLimitationNote || ''),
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

  function handleFinishedImages(data) {
    const imgs = Array.isArray(data.images) ? data.images : [];
    if (!imgs.length) {
      renderGenCard({ statusText: EXHAUSTED_MSG, error: true });
      return;
    }
    const ts = new Date().toISOString();
    activeResults = imgs.map((im) => ({
      url: im.url,
      seed: im.seed ?? null,
      prompt: data.originalPrompt || data.enhancedPrompt || '',
      enhancedPrompt: data.enhancedPrompt || data.originalPrompt || '',
      provider: data.provider,
      providerLabel: data.providerLabel || data.provider,
      model: im.model || data.model || '',
      style: data.style || 'auto',
      aspectRatio: data.aspectRatio || '1:1',
      quality: data.quality || 'balanced',
      editOp: data.editOp || null,
      ts,
    }));

    lastGeneratedContext = { ...activeResults[0] };
    document.getElementById('cisFollowupRow').style.display = 'flex';

    // Save compact thumbnails/entries into history (remote URLs directly, data URLs resized safely)
    activeResults.forEach((item) => {
      historyItems.unshift({
        url: item.url.startsWith('http') || item.url.length < 180000 ? item.url : '',
        prompt: item.prompt,
        enhancedPrompt: item.enhancedPrompt,
        providerLabel: item.providerLabel,
        model: item.model,
        aspectRatio: item.aspectRatio,
        quality: item.quality,
        seed: item.seed,
        ts,
      });
    });
    historyItems = historyItems.filter((h) => h.url).slice(0, MAX_HISTORY);
    saveHistory();

    renderGenCard({
      statusText: `Generated ${imgs.length} image${imgs.length > 1 ? 's' : ''} via ${data.providerLabel || data.provider}`,
      providerLabel: data.providerLabel,
      model: data.model,
      aspectRatio: data.aspectRatio,
      quality: data.quality,
      editOp: data.editOp,
      note: data.editLimitationNote || '',
      loading: false,
      canCancel: false,
    });
    renderResults();
    renderHistory();
  }

  function runFollowupEdit() {
    const inp = document.getElementById('cisFollowupInput');
    const instr = (inp.value || '').trim();
    if (!instr) return;
    if (!lastGeneratedContext) {
      runGenerate({ prompt: instr });
      inp.value = '';
      return;
    }
    const mergedPrompt = `${lastGeneratedContext.prompt}. ${instr}`;
    document.getElementById('cisPrompt').value = mergedPrompt;
    inp.value = '';
    // Use previous image as img2img reference if it's a base64 data URL (AI Horde / local)
    const refUrl = lastGeneratedContext.url && lastGeneratedContext.url.startsWith('data:image/')
      ? lastGeneratedContext.url
      : '';
    if (refUrl) {
      referenceImage = { dataUrl: refUrl, name: 'Previous image', mimeType: 'image/png' };
      renderReferencePreview();
    }
    runGenerate({
      prompt: mergedPrompt,
      editInstruction: instr,
      sourceImage: refUrl || undefined,
      provider: refUrl && document.getElementById('cisProvider').value === 'auto' ? 'aihorde' : document.getElementById('cisProvider').value,
    });
  }

  function renderResultCardHtml(item, idx, isHistory = false) {
    return `
      <div class="cis-result-card" data-res-idx="${idx}" data-is-hist="${isHistory ? '1' : '0'}">
        <div class="cis-result-img-wrap" data-act="fullscreen">
          <img src="${esc(item.url)}" alt="${esc(item.prompt)}" loading="lazy" />
        </div>
        <div class="cis-result-info">
          <div class="cis-result-prompt" title="${esc(item.prompt)}">${esc(item.prompt)}</div>
          <div class="cis-result-sub">
            <span>${esc(item.providerLabel || 'Free Provider')}</span>
            ${item.aspectRatio ? `<span>· ${esc(item.aspectRatio)}</span>` : ''}
            ${item.seed !== null && item.seed !== undefined ? `<span>· seed ${esc(item.seed)}</span>` : ''}
          </div>
          <div class="cis-result-actions">
            <button type="button" class="cis-btn xs" data-act="download">Download</button>
            <button type="button" class="cis-btn xs" data-act="fullscreen">Fullscreen</button>
            <button type="button" class="cis-btn xs" data-act="copy">Copy</button>
            <button type="button" class="cis-btn xs" data-act="edit">Edit</button>
            <button type="button" class="cis-btn xs" data-act="regen">Regenerate</button>
            <button type="button" class="cis-btn xs" data-act="vary">Variations</button>
          </div>
        </div>
      </div>
    `;
  }

  function bindCardActions(container, list) {
    container.querySelectorAll('.cis-result-card').forEach((card) => {
      const idx = Number(card.getAttribute('data-res-idx'));
      const item = list[idx];
      if (!item) return;
      card.addEventListener('click', (e) => {
        const actEl = e.target.closest('[data-act]');
        if (!actEl) return;
        const act = actEl.getAttribute('data-act');
        if (act === 'fullscreen') {
          document.getElementById('cisFsImg').src = item.url;
          document.getElementById('cisFsOverlay').classList.add('open');
        } else if (act === 'download') {
          downloadImage(item.url, item.prompt);
        } else if (act === 'copy') {
          copyImageOrPrompt(item.url, item.prompt);
        } else if (act === 'edit') {
          lastGeneratedContext = { ...item };
          document.getElementById('cisPrompt').value = item.prompt;
          if (item.url.startsWith('data:image/')) {
            referenceImage = { dataUrl: item.url, name: 'Selected image', mimeType: 'image/png' };
            renderReferencePreview();
            notify('Loaded into Reference Image — describe your edit');
          } else {
            notify('Prompt loaded — upload or generate a base64 image for img2img edits');
          }
          document.getElementById('cisFollowupRow').style.display = 'flex';
          document.getElementById('cisFollowupInput').focus();
        } else if (act === 'regen') {
          document.getElementById('cisPrompt').value = item.prompt;
          runGenerate({ prompt: item.prompt, style: item.style, aspectRatio: item.aspectRatio, quality: item.quality, seed: '' });
        } else if (act === 'vary') {
          document.getElementById('cisPrompt').value = item.prompt;
          const randSeed = Math.floor(Math.random() * 999999);
          runGenerate({
            prompt: item.prompt,
            style: item.style,
            aspectRatio: item.aspectRatio,
            quality: item.quality,
            seed: randSeed,
            sourceImage: item.url.startsWith('data:image/') ? item.url : undefined,
            provider: item.url.startsWith('data:image/') ? 'aihorde' : undefined,
          });
        }
      });
    });
  }

  function renderResults() {
    const host = document.getElementById('cisResultsHost');
    if (!host) return;
    if (!activeResults.length) {
      host.innerHTML = `
        <div class="cis-empty">
          <h3>Free AI Image Studio</h3>
          <p>Enter a prompt on the left and click <strong>Generate Image</strong>.<br>Routes strictly through free providers (Cloudflare Workers AI, NVIDIA NIM, AI Horde free anonymous, or your local SD server).</p>
        </div>
      `;
      return;
    }
    host.innerHTML = `<div class="cis-results-grid">${activeResults.map((it, i) => renderResultCardHtml(it, i, false)).join('')}</div>`;
    bindCardActions(host, activeResults);
  }

  function renderHistory() {
    const grid = document.getElementById('cisHistoryGrid');
    const title = document.getElementById('cisHistoryTitle');
    if (!grid || !title) return;
    if (!historyItems.length) {
      title.style.display = 'none';
      grid.innerHTML = '';
      return;
    }
    title.style.display = 'flex';
    grid.innerHTML = historyItems.map((it, i) => renderResultCardHtml(it, i, true)).join('');
    bindCardActions(grid, historyItems);
  }

  async function downloadImage(url, prompt) {
    const slug = String(prompt || 'cognisphere-image').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'cognisphere-image';
    try {
      const res = await fetch(url);
      const blob = await res.blob();
      const ext = (blob.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = `${slug}.${ext}`;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { a.remove(); URL.revokeObjectURL(objUrl); }, 2000);
      notify(`Downloaded ${slug}.${ext}`);
    } catch {
      window.open(url, '_blank', 'noopener,noreferrer');
      notify('Opened image in new tab — right-click to save');
    }
  }

  async function copyImageOrPrompt(url, prompt) {
    try {
      if (navigator.clipboard && window.ClipboardItem && url.startsWith('data:')) {
        const res = await fetch(url);
        const blob = await res.blob();
        await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
        notify('Image copied to clipboard');
        return;
      }
    } catch { /* fallback below */ }
    try {
      await navigator.clipboard.writeText(prompt || url);
      notify('Prompt copied');
    } catch {
      notify('Copy unavailable');
    }
  }

  function open(opts = {}) {
    ensureStudioDom();
    document.getElementById('cisBackdrop').classList.add('open');
    fetchProviders();
    if (opts.prompt) {
      document.getElementById('cisPrompt').value = String(opts.prompt);
      if (opts.autoGenerate) {
        setTimeout(() => runGenerate({ prompt: opts.prompt }), 120);
      }
    }
  }

  function close() {
    const bd = document.getElementById('cisBackdrop');
    if (bd) bd.classList.remove('open');
  }

  // Expose public API & wire sidebar / composer buttons cleanly
  window.CogniImageStudio = { open, close, generate: runGenerate };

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

  // Natural-language conversational shortcut: detect explicit "generate/create an image of ..." in chat
  function wireNaturalLanguageTrigger() {
    if (document.body.dataset.cisNlBound) return;
    document.body.dataset.cisNlBound = '1';
    const IMG_GEN_RE = /^(?:please\s+)?(?:generate|create|make|draw|paint|render)\s+(?:an?\s+|me\s+an?\s+)?(?:ai\s+)?(?:image|picture|photo|illustration|artwork|poster|logo|wallpaper)\s+(?:of|showing|with|for)\s+(.{4,})/i;
    const EDIT_FOLLOWUP_RE = /^(?:make\s+it\s+(?:more\s+)?(?:realistic|cinematic|brighter|darker|vibrant|minimal|3d|anime)|change\s+(?:the\s+)?background\b|remove\s+(?:the\s+)?\w+|add\s+(?:a|an|some)\s+\w+)/i;

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.shiftKey) return;
      const t = e.target;
      if (!t || t.id !== 'csMultilineTextarea') return;
      const val = (t.value || '').trim();
      if (!val) return;
      const m = val.match(IMG_GEN_RE);
      if (m) {
        e.preventDefault();
        e.stopPropagation();
        t.value = '';
        open({ prompt: m[1].trim(), autoGenerate: true });
        return;
      }
      if (lastGeneratedContext && EDIT_FOLLOWUP_RE.test(val)) {
        e.preventDefault();
        e.stopPropagation();
        t.value = '';
        open();
        document.getElementById('cisFollowupInput').value = val;
        runFollowupEdit();
      }
    }, true);
  }

  window.addEventListener('DOMContentLoaded', () => {
    wireEntryButtons();
    wireNaturalLanguageTrigger();
  });
  window.addEventListener('load', wireEntryButtons);
  setInterval(wireEntryButtons, 1500);
})();
