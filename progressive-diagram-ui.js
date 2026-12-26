/* ==========================================================================
   CogniSphere AI — Live Progressive SVG Diagram Renderer
   Builds SVG diagrams INCREMENTALLY node-by-node and edge-by-edge as real
   streaming events arrive from /api/chat:
     diagram_start -> diagram_node -> diagram_edge -> diagram_update -> diagram_complete
   - Preserves already-rendered nodes & edges (never flashes/replaces whole SVG)
   - Smooth CSS reveal for each node + stroke-dashoffset arrow draw
   - Zero fake nodes, zero static screenshots, responsive monochrome dark theme
   - Download SVG button when diagram finishes
   ========================================================================== */

(function () {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const STORAGE_KEY = 'cogni_saved_flowcharts_v1';
  const MAX_SAVED = 30;
  const diagrams = new Map(); // id -> state

  function readSavedStore() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function writeSavedStore(arr) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(arr.slice(-MAX_SAVED)));
    } catch { /* ignore quota errors */ }
  }

  function getBubbleUserPrompt(bubbleEl) {
    const msg = bubbleEl && bubbleEl.closest ? bubbleEl.closest('.cogni-msg.bot') : null;
    if (!msg) return '';
    let prev = msg.previousElementSibling;
    while (prev) {
      if (prev.classList && prev.classList.contains('user')) {
        return String(prev.querySelector('.cogni-msg-bubble')?.textContent || prev.textContent || '').trim().slice(0, 180);
      }
      prev = prev.previousElementSibling;
    }
    return '';
  }

  function persistCardSnapshot(state) {
    if (!state || !state.card) return;
    const html = state.card.outerHTML;
    if (!html || !html.includes('<svg')) return;
    const bubble = state.card.closest('.cogni-msg-bubble');
    const userPrompt = getBubbleUserPrompt(bubble);
    const list = readSavedStore().filter((item) => item && item.id !== state.id);
    list.push({
      id: state.id,
      title: state.title || 'Live Diagram',
      userPrompt,
      html,
      ts: Date.now(),
    });
    writeSavedStore(list);
  }

  function normalizeSvgEdges(rootEl) {
    if (!rootEl || !rootEl.querySelectorAll) return;
    rootEl.querySelectorAll('.cpd-edge').forEach((p) => {
      p.classList.remove('is-drawing');
      p.removeAttribute('stroke-dasharray');
      p.removeAttribute('stroke-dashoffset');
      if (p.style) {
        p.style.strokeDasharray = '';
        p.style.strokeDashoffset = '';
        p.style.animation = 'none';
        p.style.removeProperty('--cpd-len');
      }
    });
  }

  function restoreSavedCards() {
    const chatBody = document.getElementById('cogniAiChatBody');
    if (!chatBody) return;
    const saved = readSavedStore();
    if (!saved.length) return;
    const botMsgs = Array.from(chatBody.querySelectorAll('.cogni-msg.bot'));
    if (!botMsgs.length) return;

    for (const item of saved) {
      if (!item || !item.id || !item.html) continue;
      if (chatBody.querySelector(`.cpd-card[data-cpd-id="${CSS && CSS.escape ? CSS.escape(item.id) : item.id}"]`)) continue;
      const wantPrompt = String(item.userPrompt || '').trim().toLowerCase();
      if (!wantPrompt) continue;
      const matchMsg = botMsgs.find((m) => {
        const bubble = m.querySelector('.cogni-msg-bubble');
        if (!bubble || bubble.querySelector('.cpd-card')) return false;
        const p = getBubbleUserPrompt(bubble).toLowerCase();
        return p && (p === wantPrompt || p.slice(0, 60) === wantPrompt.slice(0, 60));
      });
      if (!matchMsg) continue;
      const bubble = matchMsg.querySelector('.cogni-msg-bubble') || matchMsg;
      const tmp = document.createElement('div');
      tmp.innerHTML = item.html;
      const restored = tmp.firstElementChild;
      if (!restored || !restored.querySelector('svg')) continue;
      restored.classList.remove('is-streaming');
      restored.classList.add('is-complete');
      normalizeSvgEdges(restored);
      const dl = restored.querySelector('[data-cpd-dl]');
      if (dl) dl.hidden = false;
      const footer = bubble.querySelector(':scope > .cogni-bot-actions-bar');
      if (footer) bubble.insertBefore(restored, footer);
      else bubble.appendChild(restored);
    }
  }

  function el(tag, attrs = {}) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      node.setAttribute(k, String(v));
    }
    return node;
  }

  function wrapLines(text, maxChars = 22) {
    const words = String(text || '').trim().split(/\s+/).filter(Boolean);
    if (!words.length) return [''];
    const lines = [];
    let cur = '';
    for (const w of words) {
      const candidate = cur ? `${cur} ${w}` : w;
      if (candidate.length <= maxChars || !cur) {
        cur = candidate;
      } else {
        lines.push(cur);
        cur = w;
        if (lines.length === 4) break;
      }
    }
    if (cur && lines.length < 4) lines.push(cur);
    return lines;
  }

  function downloadSvg(svgEl, title) {
    if (!svgEl) return;
    const slug = String(title || 'diagram').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'diagram';
    const blob = new Blob([svgEl.outerHTML], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${slug}.svg`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 1500);
  }

  function findMountTarget() {
    const chatBody = document.getElementById('cogniAiChatBody');
    if (!chatBody) return null;
    const bots = chatBody.querySelectorAll('.cogni-msg.bot');
    if (!bots.length) return null;
    const latest = bots[bots.length - 1];
    return latest.querySelector('.cogni-msg-bubble') || latest;
  }

  function createDiagramCard(evt) {
    const mount = findMountTarget();
    if (!mount) return null;

    const card = document.createElement('div');
    card.className = 'cpd-card is-streaming';
    card.dataset.cpdId = evt.id;

    const head = document.createElement('div');
    head.className = 'cpd-head';
    head.innerHTML = `
      <span class="cpd-title">
        <span class="cpd-live-dot" aria-hidden="true"></span>
        <span class="cpd-title-text">${String(evt.title || 'Live Diagram').replace(/[&<>]/g, '')}</span>
      </span>
      <div class="cpd-actions">
        <span class="cpd-status">Building…</span>
        <button type="button" class="cpd-btn" data-cpd-dl hidden>Download SVG</button>
      </div>
    `;

    const stage = document.createElement('div');
    stage.className = 'cpd-stage is-clickable';
    stage.title = 'Click to open fullscreen';
    stage.setAttribute('role', 'button');
    stage.setAttribute('tabindex', '0');

    const svg = el('svg', {
      class: 'cpd-svg',
      role: 'img',
      'aria-label': evt.title || 'Live Diagram',
      viewBox: '0 0 220 112',
    });
    const defs = el('defs');
    const marker = el('marker', {
      id: `cpdArrow_${evt.id}`,
      markerWidth: 8,
      markerHeight: 8,
      refX: 7,
      refY: 4,
      orient: 'auto',
    });
    marker.appendChild(el('path', { d: 'M 0 1 L 7 4 L 0 7 z', fill: '#A8A8A8' }));
    defs.appendChild(marker);
    svg.appendChild(defs);

    const edgesLayer = el('g', { class: 'cpd-edges-layer' });
    const nodesLayer = el('g', { class: 'cpd-nodes-layer' });
    svg.appendChild(edgesLayer);
    svg.appendChild(nodesLayer);

    stage.appendChild(svg);
    card.appendChild(head);
    card.appendChild(stage);

    // Mount cleanly inside the SAME assistant message above the footer (never as a separate bot turn)
    const footer = mount.querySelector(':scope > .cogni-bot-actions-bar');
    if (footer) mount.insertBefore(card, footer);
    else mount.appendChild(card);

    // Global click delegation handles expand & download cleanly for both live and reloaded cards
    stage.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openFullscreenDiagram(svg, evt.title || 'Flowchart');
      }
    });

    const state = {
      id: evt.id,
      title: evt.title || 'Live Diagram',
      direction: evt.direction === 'TD' ? 'TD' : 'LR',
      card,
      svg,
      edgesLayer,
      nodesLayer,
      nodes: new Map(), // nodeId -> { g, label, shape, x, y, w, h, index }
      edges: new Map(), // key -> { path, from, to, label }
    };
    diagrams.set(evt.id, state);
    return state;
  }

  function layoutAndResize(state) {
    const count = Math.max(1, state.nodes.size);
    const gap = state.direction === 'TD' ? 40 : 48;
    const nodeW = state.direction === 'TD' ? 220 : 188;
    const padX = 48;
    const padY = 28;
    const heights = [];
    for (const n of state.nodes.values()) {
      const lines = wrapLines(n.label, state.direction === 'TD' ? 24 : 20);
      n._lines = lines;
      n.w = nodeW;
      n.h = Math.max(54, 24 + lines.length * 16);
      const rect = n.g.querySelector('rect');
      if (rect) {
        rect.setAttribute('width', String(n.w));
        rect.setAttribute('height', String(n.h));
      }
      renderNodeText(n.g, n.label, n.w, n.h, lines);
      heights.push(n.h);
    }

    // Pre-count bypass/feedback edges so viewBox padding ALWAYS encloses every curved loop cleanly
    let bypassCount = 0;
    const orderById = new Map();
    {
      let idxTmp = 0;
      for (const nId of state.nodes.keys()) orderById.set(nId, idxTmp++);
    }
    for (const e of state.edges.values()) {
      const sOrd = orderById.get(e.from);
      const dOrd = orderById.get(e.to);
      if (sOrd === undefined || dOrd === undefined) continue;
      if (Math.abs(dOrd - sOrd) > 1 || dOrd < sOrd) bypassCount++;
    }

    if (state.direction === 'TD') {
      const sumH = heights.reduce((a, b) => a + b, 0);
      // Cubic Bézier peaks at ~0.75 * controlOffset; pad by full controlOffset + margin so nothing ever clips
      const maxCtrlOffset = bypassCount > 0 ? (32 + Math.min(bypassCount, 14) * 10) : 0;
      const sidePad = Math.max(74, maxCtrlOffset + 28);
      const totalW = nodeW + sidePad * 2;
      const totalH = padY * 2 + sumH + (count - 1) * gap;
      state.svg.setAttribute('viewBox', `0 0 ${totalW} ${totalH}`);
      state.svg.style.maxWidth = `${totalW}px`;
      let yCur = padY;
      let i = 0;
      for (const n of state.nodes.values()) {
        n.x = sidePad;
        n.y = yCur;
        n._order = i;
        n.g.setAttribute('transform', `translate(${n.x}, ${n.y})`);
        yCur += n.h + gap;
        i++;
      }
    } else {
      const maxH = Math.max(56, ...heights);
      const maxBottomOffset = bypassCount > 0 ? (28 + Math.min(bypassCount, 14) * 10) : 0;
      const bottomPad = Math.max(38, maxBottomOffset + 20);
      const totalW = padX * 2 + count * nodeW + (count - 1) * gap;
      const totalH = maxH + padY + bottomPad;
      state.svg.setAttribute('viewBox', `0 0 ${totalW} ${totalH}`);
      state.svg.style.minWidth = `${Math.min(totalW, 740)}px`;
      let i = 0;
      for (const n of state.nodes.values()) {
        n.x = padX + i * (nodeW + gap);
        n.y = padY + (maxH - n.h) / 2;
        n._order = i;
        n.g.setAttribute('transform', `translate(${n.x}, ${n.y})`);
        i++;
      }
    }

    // Recompute edge geometry (draw clean curved bypass arcs for non-adjacent / feedback edges!)
    let bypassIdx = 0;
    for (const e of state.edges.values()) {
      const src = state.nodes.get(e.from);
      const dst = state.nodes.get(e.to);
      if (!src || !dst) continue;
      const isBypass = Math.abs((dst._order || 0) - (src._order || 0)) > 1 || (dst._order || 0) < (src._order || 0);
      let d;
      if (state.direction === 'TD') {
        if (isBypass) {
          const side = bypassIdx % 2 === 0 ? 1 : -1;
          const xEdge = side > 0 ? src.x + src.w : src.x;
          const y1 = src.y + src.h / 2;
          const y2 = dst.y + dst.h / 2;
          const lane = Math.floor(bypassIdx / 2);
          const cx = xEdge + side * (32 + Math.min(lane, 8) * 14);
          d = `M ${xEdge} ${y1} C ${cx} ${y1}, ${cx} ${y2}, ${xEdge + side * 2} ${y2}`;
          bypassIdx++;
        } else {
          const x1 = src.x + src.w / 2;
          const y1 = src.y + src.h;
          const x2 = dst.x + dst.w / 2;
          const y2 = dst.y - 2;
          d = `M ${x1} ${y1} L ${x2} ${y2}`;
        }
      } else {
        if (isBypass) {
          const x1 = src.x + src.w / 2;
          const y1 = src.y + src.h;
          const x2 = dst.x + dst.w / 2;
          const y2 = dst.y + dst.h;
          const cy = Math.max(y1, y2) + 26 + bypassIdx * 8;
          d = `M ${x1} ${y1} C ${x1} ${cy}, ${x2} ${cy}, ${x2} ${y2 + 2}`;
          bypassIdx++;
        } else {
          const x1 = src.x + src.w;
          const y1 = src.y + src.h / 2;
          const x2 = dst.x - 2;
          const y2 = dst.y + dst.h / 2;
          d = `M ${x1} ${y1} L ${x2} ${y2}`;
        }
      }
      e.path.setAttribute('d', d);
      if (e.path.classList.contains('is-drawing') && typeof e.path.getTotalLength === 'function') {
        try {
          const len = Math.ceil(e.path.getTotalLength()) + 8;
          if (Number.isFinite(len) && len > 0) e.path.style.setProperty('--cpd-len', String(len));
        } catch {}
      }
    }
  }

  function renderNodeText(g, label, w, h, preLines = null) {
    g.querySelectorAll('text').forEach((t) => t.remove());
    const lines = preLines || wrapLines(label, 22);
    const lineH = 15.5;
    const blockH = (lines.length - 1) * lineH;
    const startY = h / 2 - blockH / 2 + 4;
    lines.forEach((ln, idx) => {
      const t = el('text', {
        x: w / 2,
        y: startY + idx * lineH,
        'text-anchor': 'middle',
        fill: '#F5F5F5',
        'font-size': 11.4,
        'font-weight': 500,
        'font-family': 'Inter, system-ui, sans-serif',
      });
      t.textContent = ln;
      g.appendChild(t);
    });
  }

  function handleEvent(evt) {
    if (!evt || !evt.type || !evt.id) return;

    if (evt.type === 'diagram_start') {
      if (evt.reset && diagrams.has(evt.id)) {
        const old = diagrams.get(evt.id);
        if (old && old.card && old.card.parentNode) old.card.remove();
        diagrams.delete(evt.id);
      }
      if (!diagrams.has(evt.id)) {
        createDiagramCard(evt);
      }
      return;
    }

    let state = diagrams.get(evt.id);
    if (!state && (evt.type === 'diagram_node' || evt.type === 'diagram_edge')) {
      state = createDiagramCard({ id: evt.id, title: 'Live Diagram', direction: 'LR' });
    }
    if (!state) return;

    if (evt.type === 'diagram_node') {
      if (state.nodes.has(evt.nodeId)) return;
      const g = el('g', { class: 'cpd-node is-entering' });
      const rect = el('rect', {
        x: 0,
        y: 0,
        width: 148,
        height: 56,
        rx: evt.shape === 'round' ? 24 : 10,
        fill: '#1E1E1E',
        stroke: '#585858',
        'stroke-width': 1.35,
      });
      g.appendChild(rect);
      renderNodeText(g, evt.label, 148, 56);
      state.nodesLayer.appendChild(g);
      state.nodes.set(evt.nodeId, { g, label: evt.label, shape: evt.shape || 'rect', x: 0, y: 0, w: 148, h: 56, index: evt.index || 0 });
      layoutAndResize(state);
      const statusEl = state.card.querySelector('.cpd-status');
      if (statusEl) statusEl.textContent = `${state.nodes.size} step${state.nodes.size === 1 ? '' : 's'}…`;
      if (typeof window.cogniSmartScrollToBottom === 'function') window.cogniSmartScrollToBottom();
      return;
    }

    if (evt.type === 'diagram_update') {
      const n = state.nodes.get(evt.nodeId);
      if (!n) return;
      n.label = evt.label;
      renderNodeText(n.g, evt.label, n.w, n.h);
      return;
    }

    if (evt.type === 'diagram_edge') {
      const key = `${evt.from}->${evt.to}|${evt.label || ''}`;
      if (state.edges.has(key)) return;
      const path = el('path', {
        class: 'cpd-edge is-drawing',
        fill: 'none',
        stroke: '#A8A8A8',
        'stroke-width': 1.6,
        'marker-end': `url(#cpdArrow_${state.id})`,
      });
      state.edgesLayer.appendChild(path);
      state.edges.set(key, { path, from: evt.from, to: evt.to, label: evt.label || '' });
      layoutAndResize(state);
      return;
    }

    if (evt.type === 'diagram_complete') {
      state.card.classList.remove('is-streaming');
      state.card.classList.add('is-complete');
      normalizeSvgEdges(state.svg);
      const statusEl = state.card.querySelector('.cpd-status');
      if (statusEl) statusEl.textContent = `${state.nodes.size} nodes · ${state.edges.size} links`;
      const dlBtn = state.card.querySelector('[data-cpd-dl]');
      if (dlBtn) dlBtn.hidden = false;
      persistCardSnapshot(state);
    }
  }

  let lastTurnId = '';

  function beginTurn(reqId) {
    lastTurnId = String(reqId || '');
  }

  function hasActiveForTurn() {
    if (!lastTurnId) return false;
    return diagrams.has(`diag_${lastTurnId}`);
  }

  function resetAll() {
    diagrams.clear();
    lastTurnId = '';
  }

  function openFullscreenDiagram(svgEl, title, opts = {}) {
    if (!svgEl) return;
    const prev = document.getElementById('cpdFullscreenModal');
    if (prev) prev.remove();

    const safeTitle = String(title || 'Flowchart').replace(/[&<>]/g, '');
    const rawSvgHtml = typeof svgEl === 'string' ? svgEl : svgEl.outerHTML;
    const initZoom = typeof opts.initialZoom === 'number' ? opts.initialZoom : 1;

    const modal = document.createElement('div');
    modal.id = 'cpdFullscreenModal';
    modal.className = 'cpd-fs-modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', title || 'Flowchart viewer');

    modal.innerHTML = `
      <div class="cpd-fs-bar">
        <span class="cpd-fs-title">${safeTitle}</span>
        <div class="cpd-fs-controls">
          <button type="button" class="cpd-fs-btn" data-fs-act="zoom-out" title="Zoom out (−)" aria-label="Zoom out">−</button>
          <button type="button" class="cpd-fs-btn cpd-fs-pct" data-fs-act="zoom-reset" title="Reset zoom (100%)">100%</button>
          <button type="button" class="cpd-fs-btn" data-fs-act="zoom-in" title="Zoom in (+)" aria-label="Zoom in">+</button>
          <button type="button" class="cpd-fs-btn" data-fs-act="download" title="Download SVG">Download</button>
          <button type="button" class="cpd-fs-btn cpd-fs-close" data-fs-act="close" aria-label="Close">✕</button>
        </div>
      </div>
      <div class="cpd-fs-canvas">
        <div class="cpd-fs-inner" data-czp-target></div>
      </div>
    `;

    const canvasEl = modal.querySelector('.cpd-fs-canvas');
    const inner = modal.querySelector('.cpd-fs-inner');
    let clone;
    if (typeof svgEl === 'string') {
      const tmp = document.createElement('div');
      tmp.innerHTML = svgEl;
      clone = tmp.querySelector('svg');
    } else {
      clone = svgEl.cloneNode(true);
    }
    if (!clone) return;
    clone.removeAttribute('style');
    clone.setAttribute('class', 'cpd-fs-svg');
    normalizeSvgEdges(clone);
    // Rename marker IDs inside clone to avoid duplicate-ID clashes with inline SVG on page
    const uid = `fs_${Date.now().toString(36)}`;
    clone.querySelectorAll('marker[id]').forEach((mk) => {
      const oldId = mk.getAttribute('id');
      const newId = `${oldId}_${uid}`;
      mk.setAttribute('id', newId);
      clone.querySelectorAll(`[marker-end="url(#${oldId})"]`).forEach((p) => p.setAttribute('marker-end', `url(#${newId})`));
      clone.querySelectorAll(`[marker-start="url(#${oldId})"]`).forEach((p) => p.setAttribute('marker-start', `url(#${newId})`));
    });
    const vb = String(clone.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
    const baseW = (vb.length === 4 && vb[2] > 0) ? vb[2] : 420;
    const baseH = (vb.length === 4 && vb[3] > 0) ? vb[3] : 320;
    const availW = Math.max(280, window.innerWidth - 110);
    const availH = Math.max(240, window.innerHeight - 120);
    const fitScale = Math.min(availW / baseW, availH / baseH, 2.2);
    const fitW = Math.max(180, Math.round(baseW * fitScale));
    const fitH = Math.max(140, Math.round(baseH * fitScale));
    clone.setAttribute('width', String(fitW));
    clone.setAttribute('height', String(fitH));
    clone.style.display = 'block';
    clone.style.overflow = 'visible';
    clone.style.width = `${fitW}px`;
    clone.style.height = `${fitH}px`;
    inner.appendChild(clone);

    // Auto-expand viewBox from real rendered bbox so previously saved flowcharts with wide loops never clip!
    requestAnimationFrame(() => {
      try {
        const bb = clone.getBBox();
        if (bb && bb.width > 0 && bb.height > 0) {
          const curVb = String(clone.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
          const minX = Math.min(curVb[0] || 0, Math.floor(bb.x - 16));
          const minY = Math.min(curVb[1] || 0, Math.floor(bb.y - 16));
          const maxX = Math.max((curVb[0] || 0) + (curVb[2] || baseW), Math.ceil(bb.x + bb.width + 16));
          const maxY = Math.max((curVb[1] || 0) + (curVb[3] || baseH), Math.ceil(bb.y + bb.height + 16));
          const newW = Math.max(1, maxX - minX);
          const newH = Math.max(1, maxY - minY);
          if (newW !== baseW || newH !== baseH || minX !== (curVb[0] || 0) || minY !== (curVb[1] || 0)) {
            clone.setAttribute('viewBox', `${minX} ${minY} ${newW} ${newH}`);
            const fScale = Math.min(availW / newW, availH / newH, 2.2);
            const nw = Math.max(180, Math.round(newW * fScale));
            const nh = Math.max(140, Math.round(newH * fScale));
            clone.setAttribute('width', String(nw));
            clone.setAttribute('height', String(nh));
            clone.style.width = `${nw}px`;
            clone.style.height = `${nh}px`;
          }
        }
      } catch {}
    });

    const persistState = (z) => {
      if (window.CogniZoomPan && window.CogniZoomPan.saveExpanded) {
        window.CogniZoomPan.saveExpanded('flowchart', { title: title || 'Flowchart', svgHtml: rawSvgHtml, zoom: z });
      }
    };
    persistState(initZoom);

    const pctBtn = modal.querySelector('.cpd-fs-pct');
    const zp = window.CogniZoomPan
      ? window.CogniZoomPan.attach(canvasEl, {
          getTarget: () => inner,
          getPctEl: () => pctBtn,
          initialZoom: initZoom,
          onChange: (z) => persistState(z),
        })
      : null;

    const close = () => {
      if (zp) zp.destroy();
      modal.remove();
      document.removeEventListener('keydown', onKey);
      if (window.CogniZoomPan && window.CogniZoomPan.clearExpanded) {
        window.CogniZoomPan.clearExpanded('flowchart');
      }
    };
    const onKey = (e) => {
      if (e.key === 'Escape') close();
      else if (e.key === '+' || e.key === '=') { if (zp) zp.step(0.25); }
      else if (e.key === '-' || e.key === '_') { if (zp) zp.step(-0.25); }
      else if (e.key === '0') { if (zp) zp.reset(); }
    };

    modal.querySelector('[data-fs-act="zoom-out"]').addEventListener('click', () => { if (zp) zp.step(-0.25); });
    modal.querySelector('[data-fs-act="zoom-in"]').addEventListener('click', () => { if (zp) zp.step(0.25); });
    modal.querySelector('[data-fs-act="zoom-reset"]').addEventListener('click', () => { if (zp) zp.reset(); });
    modal.querySelector('[data-fs-act="download"]').addEventListener('click', () => downloadSvg(clone, title || 'flowchart'));
    modal.querySelector('[data-fs-act="close"]').addEventListener('click', close);
    canvasEl.addEventListener('click', (e) => { if (e.target === canvasEl && (!zp || zp.state.zoom <= 1.01)) close(); });

    document.addEventListener('keydown', onKey);
    document.body.appendChild(modal);
  }

  // Global event delegation so BOTH live and refreshed/restored .cpd-card flowcharts
  // ALWAYS open fullscreen (25%–200% zoom) and download crisp SVG reliably!
  if (typeof document !== 'undefined') {
    document.addEventListener('click', (e) => {
      const dl = e.target.closest && e.target.closest('.cpd-card [data-cpd-dl]');
      if (dl) {
        e.stopPropagation();
        const card = dl.closest('.cpd-card');
        const svg = card && card.querySelector('svg');
        const title = card && card.querySelector('.cpd-title-text')?.textContent || 'flowchart';
        if (svg) downloadSvg(svg, title);
        return;
      }
      const exp = e.target.closest && e.target.closest('.cpd-card [data-cpd-expand]');
      if (exp) {
        e.stopPropagation();
        const card = exp.closest('.cpd-card');
        const svg = card && card.querySelector('svg');
        const title = card && card.querySelector('.cpd-title-text')?.textContent || 'Flowchart';
        if (svg) openFullscreenDiagram(svg, title);
        return;
      }
      const stage = e.target.closest && e.target.closest('.cpd-card .cpd-stage');
      if (stage) {
        const card = stage.closest('.cpd-card');
        const svg = card && card.querySelector('svg');
        const title = card && card.querySelector('.cpd-title-text')?.textContent || 'Flowchart';
        if (svg) openFullscreenDiagram(svg, title);
      }
    });

    const scheduleRestore = () => {
      setTimeout(restoreSavedCards, 80);
      setTimeout(restoreSavedCards, 450);
      setTimeout(restoreSavedCards, 1200);
      const restoreFlow = () => {
        if (window.CogniZoomPan && window.CogniZoomPan.readExpanded) {
          const saved = window.CogniZoomPan.readExpanded();
          if (saved && saved.kind === 'flowchart' && saved.payload && saved.payload.svgHtml) {
            if (!document.getElementById('cpdFullscreenModal')) {
              openFullscreenDiagram(saved.payload.svgHtml, saved.payload.title || 'Flowchart', {
                initialZoom: typeof saved.payload.zoom === 'number' ? saved.payload.zoom : 1,
              });
            }
            document.documentElement.classList.remove('cs-restoring-expand');
          }
        }
      };
      restoreFlow();
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', scheduleRestore);
    else scheduleRestore();

    let restoreTimer = null;
    const watchBody = () => {
      const chatBody = document.getElementById('cogniAiChatBody');
      if (!chatBody || typeof MutationObserver === 'undefined') return;
      const obs = new MutationObserver(() => {
        if (restoreTimer) return;
        restoreTimer = setTimeout(() => { restoreTimer = null; restoreSavedCards(); }, 120);
      });
      obs.observe(chatBody, { childList: true });
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watchBody);
    else watchBody();
  }

  window.CogniProgressiveDiagram = {
    handleEvent,
    beginTurn,
    hasActiveForTurn,
    resetAll,
    openFullscreenDiagram,
    restoreSavedCards,
    getActiveCount: () => diagrams.size,
  };
})();
