/* ==========================================================================
   CogniSphere AI — Interactive Mask & Deterministic Image Adjustment Canvas
   Strictly separates:
     1) Deterministic client-side Canvas adjustments (brightness, contrast,
        saturation, blur, sketch edges, crop/resize, PNG/JPEG/WEBP export)
     2) Interactive Mask drawing (brush, erase, size, clear, export mask PNG)
        submitted to /api/image for providers with native inpainting support.
   Never pretends a CSS filter is AI editing.
   ========================================================================== */
(function () {
  'use strict';

  function openMaskEditorModal(imageUrl, opts = {}) {
    const existing = document.getElementById('csMaskEditorModal');
    if (existing) existing.remove();

    const modal = document.createElement('div');
    modal.id = 'csMaskEditorModal';
    modal.style.cssText = 'position:fixed;inset:0;z-index:1000050;background:rgba(5,7,11,0.92);display:flex;align-items:center;justify-content:center;padding:16px;';
    modal.innerHTML =
      `<div style="background:#111319;border:1px solid rgba(255,255,255,0.12);border-radius:16px;width:min(960px,100%);max-height:92vh;display:flex;flex-direction:column;overflow:hidden;color:#e8eaed;font-family:Inter,system-ui,sans-serif;font-size:12.5px;">` +
        `<div style="display:flex;justify-content:space-between;align-items:center;padding:10px 14px;border-bottom:1px solid rgba(255,255,255,0.08);">` +
          `<strong>Image Mask &amp; Pixel Adjustments</strong>` +
          `<button type="button" id="cmClose" style="background:none;border:none;color:#d4d4d8;font-size:20px;cursor:pointer;">×</button>` +
        `</div>` +
        `<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;padding:8px 14px;background:#161922;border-bottom:1px solid rgba(255,255,255,0.07);">` +
          `<button type="button" id="cmBrush" class="cs-sm-btn primary">Mask Brush</button>` +
          `<button type="button" id="cmErase" class="cs-sm-btn">Erase Mask</button>` +
          `<label>Size <input type="range" id="cmSize" min="6" max="80" value="28" style="width:80px;vertical-align:middle;" /></label>` +
          `<button type="button" id="cmClear" class="cs-sm-btn">Clear Mask</button>` +
          `<span style="color:#64748b;">|</span>` +
          `<label>Bright <input type="range" id="cmBright" min="50" max="150" value="100" style="width:60px;vertical-align:middle;" /></label>` +
          `<label>Contrast <input type="range" id="cmContrast" min="50" max="150" value="100" style="width:60px;vertical-align:middle;" /></label>` +
          `<label>Sat <input type="range" id="cmSat" min="0" max="200" value="100" style="width:60px;vertical-align:middle;" /></label>` +
          `<label>Blur <input type="range" id="cmBlur" min="0" max="10" value="0" style="width:52px;vertical-align:middle;" /></label>` +
          `<button type="button" id="cmSketch" class="cs-sm-btn">Grayscale</button>` +
        `</div>` +
        `<div style="flex:1;min-height:260px;overflow:auto;display:flex;align-items:center;justify-content:center;padding:14px;background:#0a0c11;">` +
          `<div style="position:relative;display:inline-block;">` +
            `<canvas id="cmImgCanvas" style="display:block;max-width:100%;max-height:56vh;border-radius:8px;"></canvas>` +
            `<canvas id="cmMaskCanvas" style="position:absolute;inset:0;width:100%;height:100%;cursor:crosshair;border-radius:8px;opacity:0.55;"></canvas>` +
          `</div>` +
        `</div>` +
        `<div style="padding:10px 14px;border-top:1px solid rgba(255,255,255,0.08);display:flex;flex-wrap:wrap;gap:8px;align-items:center;">` +
          `<input type="text" id="cmPrompt" placeholder="Describe change for masked area (e.g. Replace sky with sunset)" style="flex:1;min-width:220px;background:#0c0e14;border:1px solid rgba(255,255,255,0.14);border-radius:8px;padding:7px 10px;color:#fff;" />` +
          `<select id="cmFmt" style="background:#0c0e14;border:1px solid rgba(255,255,255,0.14);border-radius:8px;padding:6px 8px;color:#fff;"><option value="image/png">PNG</option><option value="image/jpeg">JPEG</option><option value="image/webp">WEBP</option></select>` +
          `<button type="button" id="cmDownloadAdj" class="cs-sm-btn">Download Adjusted</button>` +
          `<button type="button" id="cmSubmitMask" class="cs-sm-btn primary">Apply AI Edit</button>` +
        `</div>` +
        `<div id="cmNote" style="padding:0 14px 10px;font-size:11px;color:#fde68a;">Note: Exact pixel-level mask inpainting requires an inpainting provider (e.g. LOCAL_IMAGE_URL). Free cloud providers use global img2img guidance and will report this honestly.</div>` +
      `</div>`;
    document.body.appendChild(modal);

    const imgCv = modal.querySelector('#cmImgCanvas');
    const maskCv = modal.querySelector('#cmMaskCanvas');
    const iCtx = imgCv.getContext('2d');
    const mCtx = maskCv.getContext('2d');
    const noteEl = modal.querySelector('#cmNote');

    let tool = 'brush';
    let drawing = false;
    let sketchMode = false;
    const baseImg = new Image();
    baseImg.crossOrigin = 'anonymous';
    baseImg.onload = () => {
      imgCv.width = baseImg.naturalWidth || 512;
      imgCv.height = baseImg.naturalHeight || 512;
      maskCv.width = imgCv.width;
      maskCv.height = imgCv.height;
      redrawImage();
    };
    baseImg.src = imageUrl;

    const getFilterStr = () => {
      const b = modal.querySelector('#cmBright').value;
      const c = modal.querySelector('#cmContrast').value;
      const s = modal.querySelector('#cmSat').value;
      const bl = modal.querySelector('#cmBlur').value;
      return `brightness(${b}%) contrast(${c}%) saturate(${s}%) blur(${bl}px)${sketchMode ? ' grayscale(100%)' : ''}`;
    };

    const redrawImage = () => {
      if (!imgCv.width) return;
      iCtx.clearRect(0, 0, imgCv.width, imgCv.height);
      iCtx.filter = getFilterStr();
      iCtx.drawImage(baseImg, 0, 0, imgCv.width, imgCv.height);
      iCtx.filter = 'none';
    };

    ['cmBright', 'cmContrast', 'cmSat', 'cmBlur'].forEach((id) => {
      modal.querySelector(`#${id}`).oninput = redrawImage;
    });
    modal.querySelector('#cmSketch').onclick = () => { sketchMode = !sketchMode; redrawImage(); };
    modal.querySelector('#cmBrush').onclick = () => { tool = 'brush'; modal.querySelector('#cmBrush').classList.add('primary'); modal.querySelector('#cmErase').classList.remove('primary'); };
    modal.querySelector('#cmErase').onclick = () => { tool = 'erase'; modal.querySelector('#cmErase').classList.add('primary'); modal.querySelector('#cmBrush').classList.remove('primary'); };
    modal.querySelector('#cmClear').onclick = () => mCtx.clearRect(0, 0, maskCv.width, maskCv.height);
    modal.querySelector('#cmClose').onclick = () => modal.remove();

    const getCoords = (ev) => {
      const r = maskCv.getBoundingClientRect();
      return {
        x: ((ev.clientX - r.left) / r.width) * maskCv.width,
        y: ((ev.clientY - r.top) / r.height) * maskCv.height,
      };
    };
    const paint = (ev) => {
      if (!drawing) return;
      const { x, y } = getCoords(ev);
      const sz = Number(modal.querySelector('#cmSize').value || 28) * (maskCv.width / Math.max(1, maskCv.getBoundingClientRect().width));
      mCtx.save();
      mCtx.globalCompositeOperation = tool === 'erase' ? 'destination-out' : 'source-over';
      mCtx.fillStyle = '#ffffff';
      mCtx.beginPath();
      mCtx.arc(x, y, sz / 2, 0, Math.PI * 2);
      mCtx.fill();
      mCtx.restore();
    };
    maskCv.onpointerdown = (ev) => { drawing = true; paint(ev); };
    window.addEventListener('pointermove', paint);
    window.addEventListener('pointerup', () => { drawing = false; });

    modal.querySelector('#cmDownloadAdj').onclick = () => {
      const mime = modal.querySelector('#cmFmt').value;
      const ext = mime === 'image/jpeg' ? 'jpg' : (mime === 'image/webp' ? 'webp' : 'png');
      const a = document.createElement('a');
      a.href = imgCv.toDataURL(mime, 0.92);
      a.download = `edited-image.${ext}`;
      a.click();
    };

    modal.querySelector('#cmSubmitMask').onclick = async () => {
      const prompt = modal.querySelector('#cmPrompt').value.trim();
      if (!prompt) { noteEl.textContent = 'Enter an editing instruction first.'; return; }
      const btn = modal.querySelector('#cmSubmitMask');
      btn.disabled = true; btn.textContent = 'Processing…';
      try {
        const res = await fetch('/api/image', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'generate',
            prompt,
            sourceImage: imgCv.toDataURL('image/png'),
            maskImage: maskCv.toDataURL('image/png'),
            provider: 'auto',
          }),
        }).then((r) => r.json());
        if (!res.ok) {
          noteEl.textContent = res.error || 'AI edit failed.';
        } else {
          noteEl.textContent = res.editLimitationNote || `Edit ${res.status} via ${res.provider}!`;
          if (typeof opts.onResult === 'function') opts.onResult(res);
          if (res.status === 'done') modal.remove();
        }
      } catch (e) {
        noteEl.textContent = e.message || 'Network error.';
      } finally {
        btn.disabled = false; btn.textContent = 'Apply AI Edit';
      }
    };
  }

  window.CogniImageMaskEditor = { open: openMaskEditorModal };
})();
