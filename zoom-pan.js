/* ==========================================================================
   CogniSphere AI — Unified Zoom & Pan Gesture Controller (v1.0)
   Provides identical zero-blink zoom/pan across EVERY fullscreen card:
     - Diagrams / Mermaid / Images / Products / Designs (#cogniVisualLightbox)
     - Live Flowcharts (#cpdFullscreenModal)
     - Writing Card Charts & Diagrams (#csWceSvgLightbox)
     - Image Studio Fullscreen Workspace (#cisWsCanvas)

   Features:
     - Unified range: 25%–200% (0.25x–2.0x) in 25% steps
     - Zero-blink GPU transform: translate3d(x, y, 0) scale(z)
     - Mouse wheel / Trackpad pinch-to-zoom (ctrlKey + wheel)
     - Two-finger touch pinch-to-zoom
     - Mouse click-drag & single-finger touch pan when zoomed (> 100%)
     - Double-click / double-tap toggle: 100% <-> 200%
     - Live percentage readout button sync
   ========================================================================== */

(function () {
  'use strict';

  const MIN_ZOOM = 0.25;
  const MAX_ZOOM = 2.0;
  const STEP_ZOOM = 0.25;

  function clamp(v, lo = MIN_ZOOM, hi = MAX_ZOOM) {
    return Math.max(lo, Math.min(hi, v));
  }

  function snapStep(cur, delta) {
    const rounded = Math.round((cur + delta) / STEP_ZOOM) * STEP_ZOOM;
    return clamp(Number(rounded.toFixed(2)));
  }

  function attach(stageEl, opts = {}) {
    if (!stageEl || stageEl.dataset.czpBound === '1') return null;
    stageEl.dataset.czpBound = '1';
    stageEl.style.touchAction = 'none';
    stageEl.style.userSelect = 'none';

    const getTarget = typeof opts.getTarget === 'function'
      ? opts.getTarget
      : () => stageEl.querySelector('[data-czp-target]') || stageEl.firstElementChild;
    const getPctEl = typeof opts.getPctEl === 'function'
      ? opts.getPctEl
      : () => null;
    const onChange = typeof opts.onChange === 'function' ? opts.onChange : null;

    const state = {
      zoom: clamp(typeof opts.initialZoom === 'number' ? opts.initialZoom : 1),
      panX: 0,
      panY: 0,
      dragging: false,
      dragStartX: 0,
      dragStartY: 0,
      originX: 0,
      originY: 0,
      pinching: false,
      pinchStartDist: 0,
      pinchStartZoom: 1,
      lastTapMs: 0,
    };

    function apply(instant = false) {
      const target = getTarget();
      if (state.zoom <= 1.001) {
        state.panX = 0;
        state.panY = 0;
      }
      if (target) {
        target.style.transformOrigin = 'center center';
        target.style.willChange = 'transform';
        target.style.transition = instant ? 'none' : 'transform 0.16s cubic-bezier(0.22, 1, 0.36, 1)';
        target.style.transform = `translate3d(${state.panX.toFixed(1)}px, ${state.panY.toFixed(1)}px, 0) scale(${state.zoom.toFixed(3)})`;
      }
      stageEl.style.cursor = state.zoom > 1.01 ? (state.dragging ? 'grabbing' : 'grab') : 'zoom-in';
      const pctEl = getPctEl();
      if (pctEl) pctEl.textContent = `${Math.round(state.zoom * 100)}%`;
      if (onChange) onChange(state.zoom, state.panX, state.panY);
    }

    function setZoom(next, instant = false) {
      state.zoom = clamp(Number(Number(next).toFixed(3)));
      apply(instant);
    }

    function step(delta) {
      setZoom(snapStep(state.zoom, delta), false);
    }

    function reset() {
      state.zoom = 1;
      state.panX = 0;
      state.panY = 0;
      apply(false);
    }

    function toggleDouble() {
      if (state.zoom > 1.05) reset();
      else setZoom(MAX_ZOOM, false);
    }

    // Trackpad pinch (ctrlKey) & mouse wheel zoom
    stageEl.addEventListener('wheel', (e) => {
      if (opts.shouldIgnore && opts.shouldIgnore(e)) return;
      if (!getTarget()) return;
      e.preventDefault();
      const rawDelta = -e.deltaY;
      const factor = e.ctrlKey || e.metaKey ? 0.008 : 0.0018;
      const next = clamp(state.zoom * (1 + rawDelta * factor));
      state.zoom = Number(next.toFixed(3));
      apply(true);
    }, { passive: false });

    // Mouse click-and-drag pan when zoomed
    stageEl.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || (opts.shouldIgnore && opts.shouldIgnore(e))) return;
      if (state.zoom <= 1.01) return;
      state.dragging = true;
      state.dragStartX = e.clientX;
      state.dragStartY = e.clientY;
      state.originX = state.panX;
      state.originY = state.panY;
      stageEl.style.cursor = 'grabbing';
      e.preventDefault();
    });

    const onMouseMove = (e) => {
      if (!state.dragging) return;
      state.panX = state.originX + (e.clientX - state.dragStartX);
      state.panY = state.originY + (e.clientY - state.dragStartY);
      apply(true);
    };

    const onMouseUp = () => {
      if (!state.dragging) return;
      state.dragging = false;
      apply(true);
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);

    // Double-click toggle 100% <-> 200%
    stageEl.addEventListener('dblclick', (e) => {
      if (opts.shouldIgnore && opts.shouldIgnore(e)) return;
      if (!getTarget()) return;
      e.preventDefault();
      toggleDouble();
    });

    // Touch: two-finger pinch-to-zoom + one-finger pan + double-tap
    const touchDist = (t1, t2) => Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);

    stageEl.addEventListener('touchstart', (e) => {
      if (opts.shouldIgnore && opts.shouldIgnore(e)) return;
      if (e.touches.length === 2) {
        state.pinching = true;
        state.dragging = false;
        state.pinchStartDist = touchDist(e.touches[0], e.touches[1]);
        state.pinchStartZoom = state.zoom;
        e.preventDefault();
      } else if (e.touches.length === 1) {
        const now = Date.now();
        if (now - state.lastTapMs < 290) {
          state.lastTapMs = 0;
          toggleDouble();
          e.preventDefault();
          return;
        }
        state.lastTapMs = now;
        if (state.zoom > 1.01) {
          state.dragging = true;
          state.dragStartX = e.touches[0].clientX;
          state.dragStartY = e.touches[0].clientY;
          state.originX = state.panX;
          state.originY = state.panY;
        }
      }
    }, { passive: false });

    stageEl.addEventListener('touchmove', (e) => {
      if (state.pinching && e.touches.length === 2) {
        e.preventDefault();
        const dist = touchDist(e.touches[0], e.touches[1]);
        if (state.pinchStartDist > 0) {
          state.zoom = clamp(Number((state.pinchStartZoom * (dist / state.pinchStartDist)).toFixed(3)));
          apply(true);
        }
      } else if (state.dragging && e.touches.length === 1 && state.zoom > 1.01) {
        e.preventDefault();
        state.panX = state.originX + (e.touches[0].clientX - state.dragStartX);
        state.panY = state.originY + (e.touches[0].clientY - state.dragStartY);
        apply(true);
      }
    }, { passive: false });

    stageEl.addEventListener('touchend', (e) => {
      if (e.touches.length < 2) state.pinching = false;
      if (e.touches.length === 0) state.dragging = false;
    });

    const destroy = () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      delete stageEl.dataset.czpBound;
    };

    apply(true);
    return { state, apply, setZoom, step, reset, toggleDouble, destroy };
  }

  const EXPANDED_KEY = 'cogni_expanded_state_v1';

  function saveExpanded(kind, payload) {
    try {
      if (!kind) return;
      const data = JSON.stringify({ kind, payload, ts: Date.now() });
      if (data.length > 1800000) return; // guard localStorage quota
      localStorage.setItem(EXPANDED_KEY, data);
    } catch { /* ignore quota / private mode */ }
  }

  function readExpanded() {
    try {
      const raw = localStorage.getItem(EXPANDED_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && parsed.kind ? parsed : null;
    } catch {
      return null;
    }
  }

  function clearExpanded(kind) {
    try {
      if (!kind) {
        localStorage.removeItem(EXPANDED_KEY);
        return;
      }
      const cur = readExpanded();
      if (!cur || cur.kind === kind) localStorage.removeItem(EXPANDED_KEY);
    } catch { /* ignore */ }
  }

  window.CogniZoomPan = {
    MIN_ZOOM,
    MAX_ZOOM,
    STEP_ZOOM,
    clamp,
    snapStep,
    attach,
    saveExpanded,
    readExpanded,
    clearExpanded,
  };
})();
