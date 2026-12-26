/* ==========================================================================
   CogniSphere AI — Independent Multi-Content Block Rendering Engine (v3.0)
   11 independent, typed, reusable child components:
     Raw prose (inside #303030 Writing Card):
       HeadingBlock | TextBlock | ListBlock | QuoteBlock
     Standalone rich cards (directly on #000000 chat box — NOT nested inside Writing Card):
       CodeBlock | OutputBlock | MathBlock | TableBlock | DiagramBlock | ChartBlock | ImageBlock
   - Preserves exact block order & relationships (never merges code/output/math/tables)
   - Real Formula Cards with single monochrome Copy Formula button
   - Real SVG Charts (bar, line, pie, scatter) — ZERO fabricated data
   - Real lazy-loaded Mermaid Diagrams (flowcharts, sequence, class, ER)
   - Real Source-File Download button on every programming code card
   - Strict CogniSphere Monochrome Dark Theme
   ========================================================================== */

(function () {
  'use strict';

  const VALID_BLOCK_TYPES = new Set([
    'text', 'heading', 'code', 'output', 'math', 'table',
    'diagram', 'chart', 'image', 'quote', 'list',
  ]);

  const MONO_SERIES = ['#F5F5F5', '#C8C8C8', '#9E9E9E', '#787878', '#5A5A5A', '#404040'];

  const LANG_EXT_MAP = {
    c: 'c', cpp: 'cpp', 'c++': 'cpp', cc: 'cpp', cxx: 'cpp', h: 'h',
    java: 'java', python: 'py', py: 'py', javascript: 'js', js: 'js',
    typescript: 'ts', ts: 'ts', tsx: 'tsx', jsx: 'jsx', html: 'html',
    htm: 'html', css: 'css', scss: 'scss', sql: 'sql', bash: 'sh',
    shell: 'sh', sh: 'sh', powershell: 'ps1', json: 'json', xml: 'xml',
    yaml: 'yml', yml: 'yml', markdown: 'md', md: 'md', go: 'go',
    rust: 'rs', rs: 'rs', kotlin: 'kt', swift: 'swift', php: 'php',
    ruby: 'rb', r: 'r', csharp: 'cs', 'c#': 'cs', dart: 'dart',
  };

  let mermaidPromise = null;
  let chartCounter = 0;

  function esc(str) {
    return String(str ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  function notify(msg) {
    if (typeof window.showCogniToast === 'function') {
      window.showCogniToast(msg);
      return;
    }
    const toast = document.getElementById('cogniToast');
    if (toast) {
      toast.textContent = msg;
      toast.classList.add('show');
      clearTimeout(notify._t);
      notify._t = setTimeout(() => toast.classList.remove('show'), 2200);
    }
  }

  function triggerBlobDownload(content, filename, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 1800);
  }

  function inferExt(langLabel) {
    const low = String(langLabel || '').toLowerCase().replace(/[^a-z0-9+#]/g, '');
    if (LANG_EXT_MAP[low]) return LANG_EXT_MAP[low];
    for (const [k, ext] of Object.entries(LANG_EXT_MAP)) {
      if (low.includes(k)) return ext;
    }
    return 'txt';
  }

  function downloadCodeFile(rawCode, langLabel) {
    const ext = inferExt(langLabel);
    const slug = String(langLabel || 'snippet').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'snippet';
    const fname = `${slug}-code.${ext}`;
    triggerBlobDownload(String(rawCode || ''), fname, 'text/plain;charset=utf-8');
    notify(`Downloaded ${fname}`);
  }

  /* ========================================================================
     1. CHART VALIDATION & INLINE SVG RENDERER (bar | line | pie | scatter)
     ======================================================================== */
  function validateChartSpec(rawJson) {
    let spec;
    try {
      spec = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;
    } catch {
      return { ok: false, error: 'Chart JSON could not be parsed.' };
    }
    if (!spec || typeof spec !== 'object') return { ok: false, error: 'Invalid chart object.' };
    const type = String(spec.type || 'bar').toLowerCase();
    if (!['bar', 'line', 'pie', 'scatter'].includes(type)) {
      return { ok: false, error: `Unsupported chart type "${type}". Use bar, line, pie, or scatter.` };
    }
    const title = String(spec.title || 'Data Chart').trim();
    const xLabel = String(spec.xLabel || '').trim();
    const yLabel = String(spec.yLabel || '').trim();

    if (type === 'scatter') {
      const pts = Array.isArray(spec.points)
        ? spec.points
            .map((p) => (p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y)) ? { x: Number(p.x), y: Number(p.y), label: p.label ? String(p.label) : '' } : null))
            .filter(Boolean)
        : [];
      if (pts.length < 2) return { ok: false, error: 'Scatter chart requires at least 2 numeric {x, y} points.' };
      return { ok: true, spec: { type, title, xLabel, yLabel, points: pts } };
    }

    const labels = Array.isArray(spec.labels) ? spec.labels.map((l) => String(l)) : [];
    const values = Array.isArray(spec.values) ? spec.values.map((v) => Number(v)) : [];
    if (!labels.length || labels.length !== values.length || values.some((v) => !Number.isFinite(v))) {
      return { ok: false, error: 'Chart requires matching labels[] and finite numeric values[].' };
    }
    if (type === 'pie' && values.every((v) => v <= 0)) {
      return { ok: false, error: 'Pie chart values must include positive numbers.' };
    }
    return { ok: true, spec: { type, title, xLabel, yLabel, labels, values } };
  }

  function niceNum(val) {
    if (!Number.isFinite(val)) return '0';
    if (Math.abs(val) >= 1000) return val.toLocaleString(undefined, { maximumFractionDigits: 1 });
    return Number.isInteger(val) ? String(val) : val.toFixed(2).replace(/\.?0+$/, '');
  }

  function renderChartSvg(spec) {
    const W = 680;
    const H = 310;
    const pad = { top: 28, right: 24, bottom: 50, left: 60 };
    const plotW = W - pad.left - pad.right;
    const plotH = H - pad.top - pad.bottom;

    if (spec.type === 'pie') {
      const cx = 195, cy = 155, r = 108;
      const posVals = spec.values.map((v) => Math.max(0, v));
      const total = posVals.reduce((a, b) => a + b, 0) || 1;
      let angle = -Math.PI / 2;
      const slices = [];
      const legend = [];
      posVals.forEach((v, i) => {
        const sweep = (v / total) * Math.PI * 2;
        const x1 = cx + r * Math.cos(angle);
        const y1 = cy + r * Math.sin(angle);
        const x2 = cx + r * Math.cos(angle + sweep);
        const y2 = cy + r * Math.sin(angle + sweep);
        const large = sweep > Math.PI ? 1 : 0;
        const fill = MONO_SERIES[i % MONO_SERIES.length];
        if (posVals.length === 1) {
          slices.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}" stroke="#1E1E1E" stroke-width="2"><title>${esc(spec.labels[i])}: ${niceNum(v)}</title></circle>`);
        } else {
          slices.push(`<path d="M ${cx} ${cy} L ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z" fill="${fill}" stroke="#1E1E1E" stroke-width="2"><title>${esc(spec.labels[i])}: ${niceNum(v)} (${((v / total) * 100).toFixed(1)}%)</title></path>`);
        }
        const ly = 56 + i * 24;
        if (ly < H - 16) {
          legend.push(`<rect x="358" y="${ly - 10}" width="12" height="12" rx="3" fill="${fill}" stroke="#444"/>`);
          legend.push(`<text x="378" y="${ly}" fill="#E5E5E5" font-size="12" font-family="Inter, sans-serif">${esc(spec.labels[i].slice(0, 26))} — ${niceNum(v)} (${((v / total) * 100).toFixed(1)}%)</text>`);
        }
        angle += sweep;
      });
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(spec.title)}">${slices.join('')}${legend.join('')}</svg>`;
    }

    if (spec.type === 'scatter') {
      const xs = spec.points.map((p) => p.x), ys = spec.points.map((p) => p.y);
      const minX = Math.min(...xs), maxX = Math.max(...xs);
      const minY = Math.min(...ys), maxY = Math.max(...ys);
      const spanX = maxX - minX || 1, spanY = maxY - minY || 1;
      const grid = [];
      for (let i = 0; i <= 4; i++) {
        const gy = pad.top + (plotH * i) / 4;
        const val = maxY - (spanY * i) / 4;
        grid.push(`<line x1="${pad.left}" y1="${gy}" x2="${W - pad.right}" y2="${gy}" stroke="#2F2F2F" stroke-dasharray="3 3"/>`);
        grid.push(`<text x="${pad.left - 8}" y="${gy + 4}" text-anchor="end" fill="#9E9E9E" font-size="10.5" font-family="DM Mono, monospace">${niceNum(val)}</text>`);
      }
      const dots = spec.points.map((p) => {
        const px = pad.left + ((p.x - minX) / spanX) * plotW;
        const py = pad.top + plotH - ((p.y - minY) / spanY) * plotH;
        const tip = p.label ? `${p.label}: (${niceNum(p.x)}, ${niceNum(p.y)})` : `(${niceNum(p.x)}, ${niceNum(p.y)})`;
        return `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="5" fill="#F5F5F5" stroke="#1E1E1E" stroke-width="1.5"><title>${esc(tip)}</title></circle>`;
      }).join('');
      const xTicks = [0, 0.5, 1].map((t) => `<text x="${pad.left + t * plotW}" y="${H - 26}" text-anchor="middle" fill="#9E9E9E" font-size="10.5" font-family="DM Mono, monospace">${niceNum(minX + t * spanX)}</text>`).join('');
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(spec.title)}">${grid.join('')}<line x1="${pad.left}" y1="${pad.top + plotH}" x2="${W - pad.right}" y2="${pad.top + plotH}" stroke="#555"/>${xTicks}${dots}${spec.xLabel ? `<text x="${pad.left + plotW / 2}" y="${H - 8}" text-anchor="middle" fill="#BDBDBD" font-size="11" font-family="Inter, sans-serif">${esc(spec.xLabel)}</text>` : ''}</svg>`;
    }

    const minV = Math.min(0, ...spec.values);
    const maxV = Math.max(...spec.values, minV + 1);
    const span = maxV - minV || 1;
    const grid = [];
    for (let i = 0; i <= 4; i++) {
      const gy = pad.top + (plotH * i) / 4;
      const val = maxV - (span * i) / 4;
      grid.push(`<line x1="${pad.left}" y1="${gy}" x2="${W - pad.right}" y2="${gy}" stroke="#2F2F2F" stroke-dasharray="3 3"/>`);
      grid.push(`<text x="${pad.left - 8}" y="${gy + 4}" text-anchor="end" fill="#9E9E9E" font-size="10.5" font-family="DM Mono, monospace">${niceNum(val)}</text>`);
    }
    const zeroY = pad.top + plotH - ((0 - minV) / span) * plotH;
    const n = spec.values.length;
    const slotW = plotW / n;
    let series = '';
    if (spec.type === 'bar') {
      const bw = Math.max(12, Math.min(54, slotW * 0.62));
      series = spec.values.map((v, i) => {
        const cx = pad.left + slotW * i + slotW / 2;
        const valY = pad.top + plotH - ((v - minV) / span) * plotH;
        const y = Math.min(valY, zeroY);
        const h = Math.max(2, Math.abs(zeroY - valY));
        const fill = i % 2 === 0 ? '#F5F5F5' : '#BDBDBD';
        const lbl = spec.labels[i].length > 14 ? `${spec.labels[i].slice(0, 12)}…` : spec.labels[i];
        return `<rect x="${(cx - bw / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="4" fill="${fill}"><title>${esc(spec.labels[i])}: ${niceNum(v)}</title></rect>` +
          `<text x="${cx.toFixed(1)}" y="${(y - 6).toFixed(1)}" text-anchor="middle" fill="#E5E5E5" font-size="10.5" font-family="DM Mono, monospace">${niceNum(v)}</text>` +
          `<text x="${cx.toFixed(1)}" y="${H - 28}" text-anchor="middle" fill="#A8A8A8" font-size="10.5" font-family="Inter, sans-serif">${esc(lbl)}</text>`;
      }).join('');
    } else {
      const pts = spec.values.map((v, i) => ({
        px: n === 1 ? pad.left + plotW / 2 : pad.left + (plotW * i) / (n - 1),
        py: pad.top + plotH - ((v - minV) / span) * plotH,
        v, lbl: spec.labels[i],
      }));
      const poly = pts.map((p) => `${p.px.toFixed(1)},${p.py.toFixed(1)}`).join(' ');
      const area = `${pts[0].px.toFixed(1)},${zeroY.toFixed(1)} ${poly} ${pts[pts.length - 1].px.toFixed(1)},${zeroY.toFixed(1)}`;
      series = `<polygon points="${area}" fill="rgba(245,245,245,0.08)"/>` +
        `<polyline points="${poly}" fill="none" stroke="#F5F5F5" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/>` +
        pts.map((p) => {
          const lbl = p.lbl.length > 14 ? `${p.lbl.slice(0, 12)}…` : p.lbl;
          return `<circle cx="${p.px.toFixed(1)}" cy="${p.py.toFixed(1)}" r="4" fill="#F5F5F5" stroke="#1E1E1E" stroke-width="1.5"><title>${esc(p.lbl)}: ${niceNum(p.v)}</title></circle>` +
            `<text x="${p.px.toFixed(1)}" y="${(p.py - 9).toFixed(1)}" text-anchor="middle" fill="#E5E5E5" font-size="10" font-family="DM Mono, monospace">${niceNum(p.v)}</text>` +
            `<text x="${p.px.toFixed(1)}" y="${H - 28}" text-anchor="middle" fill="#A8A8A8" font-size="10.5" font-family="Inter, sans-serif">${esc(lbl)}</text>`;
        }).join('');
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(spec.title)}">${grid.join('')}<line x1="${pad.left}" y1="${zeroY.toFixed(1)}" x2="${W - pad.right}" y2="${zeroY.toFixed(1)}" stroke="#555"/>${series}${spec.xLabel ? `<text x="${pad.left + plotW / 2}" y="${H - 8}" text-anchor="middle" fill="#BDBDBD" font-size="11" font-family="Inter, sans-serif">${esc(spec.xLabel)}</text>` : ''}</svg>`;
  }

  /* ========================================================================
     2. LAZY-LOADED MERMAID DIAGRAM RENDERER & SVG LIGHTBOX
     ======================================================================== */
  function loadMermaid() {
    if (window.mermaid && typeof window.mermaid.render === 'function') return Promise.resolve(window.mermaid);
    if (mermaidPromise) return mermaidPromise;
    mermaidPromise = new Promise((resolve) => {
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js';
      s.async = true;
      s.onload = () => {
        try {
          if (window.mermaid && typeof window.mermaid.initialize === 'function') {
            window.mermaid.initialize({
              startOnLoad: false,
              securityLevel: 'strict',
              theme: 'dark',
              themeVariables: {
                darkMode: true,
                background: '#1C1C1C',
                primaryColor: '#2B2B2B',
                primaryTextColor: '#F5F5F5',
                primaryBorderColor: '#5A5A5A',
                lineColor: '#A8A8A8',
                secondaryColor: '#242424',
                tertiaryColor: '#1E1E1E',
                fontFamily: 'Inter, system-ui, sans-serif',
              },
            });
          }
          resolve(window.mermaid || null);
        } catch { resolve(null); }
      };
      s.onerror = () => resolve(null);
      document.head.appendChild(s);
    });
    return mermaidPromise;
  }

  function looksLikeMermaid(text) {
    return /^\s*(?:flowchart|graph\s+(?:TD|TB|BT|RL|LR)|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|pie\s|mindmap|gitGraph)\b/m.test(String(text || ''));
  }

  function renderSimpleMermaidFallbackSvg(rawCode) {
    const lines = String(rawCode || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const nodes = new Map(); // id -> label
    const edges = [];
    const cleanLbl = (s) => String(s || '').replace(/^["'\s]+|["'\s]+$/g, '').replace(/<br\s*\/?>/gi, ' ').replace(/\s+/g, ' ').trim().slice(0, 42);
    const parseTok = (tok) => {
      const t = String(tok || '').trim().replace(/;$/, '');
      const m = t.match(/^([A-Za-z][A-Za-z0-9_-]{0,28})\s*(?:\(\(([^)]+)\)\)|\[\[([^\]]+)\]\]|\[([^\]]+)\]|\(([^)]+)\)|\{([^}]+)\})?$/);
      if (!m) return null;
      const id = m[1];
      const lbl = cleanLbl(m[2] || m[3] || m[4] || m[5] || m[6] || '');
      return { id, label: lbl || null };
    };
    let vertical = false;
    for (const line of lines) {
      if (line.startsWith('%%')) continue;
      const dirM = line.match(/^(?:flowchart|graph)\s+(TD|TB|BT|RL|LR)\b/i);
      if (dirM) { vertical = /^(TD|TB|BT)$/i.test(dirM[1]); continue; }
      if (/^(?:subgraph|end|style|classDef|class|linkStyle)\b/i.test(line)) continue;
      const em = line.match(/^(.+?)\s*(?:--+>\s*\|([^|]+)\||--\s+([^->]+?)\s*-->|--+>|==+>|-\.+->)\s*(.+?)\s*;?$/);
      if (em) {
        const a = parseTok(em[1]);
        const b = parseTok(em[4]);
        if (a && b) {
          if (!nodes.has(a.id)) nodes.set(a.id, a.label || a.id);
          else if (a.label && nodes.get(a.id) === a.id) nodes.set(a.id, a.label);
          if (!nodes.has(b.id)) nodes.set(b.id, b.label || b.id);
          else if (b.label && nodes.get(b.id) === b.id) nodes.set(b.id, b.label);
          edges.push({ from: a.id, to: b.id, label: cleanLbl(em[2] || em[3] || '') });
        }
        continue;
      }
      const solo = parseTok(line);
      if (solo && solo.label && !nodes.has(solo.id)) nodes.set(solo.id, solo.label);
    }
    if (nodes.size < 2) return '';
    const list = Array.from(nodes.entries());
    const nW = 168, nH = 48, gap = 38, pad = 28;
    const pos = new Map();
    let W, H;
    if (vertical) {
      W = Math.max(360, nW + pad * 2 + 80);
      H = pad * 2 + list.length * nH + (list.length - 1) * gap;
      list.forEach(([id], i) => pos.set(id, { x: (W - nW) / 2, y: pad + i * (nH + gap), i }));
    } else {
      const cols = Math.min(4, list.length);
      const rows = Math.ceil(list.length / cols);
      W = pad * 2 + cols * nW + (cols - 1) * gap;
      H = pad * 2 + rows * nH + (rows - 1) * (gap + 14);
      list.forEach(([id], i) => {
        const r = Math.floor(i / cols), c = i % cols;
        pos.set(id, { x: pad + c * (nW + gap), y: pad + r * (nH + gap + 14), i });
      });
    }
    const mid = `csFbArr_${Math.floor(Math.random() * 1e6)}`;
    const edgeSvg = edges.map((e) => {
      const a = pos.get(e.from), b = pos.get(e.to);
      if (!a || !b) return '';
      const x1 = vertical ? a.x + nW / 2 : a.x + nW;
      const y1 = vertical ? a.y + nH : a.y + nH / 2;
      const x2 = vertical ? b.x + nW / 2 : b.x - 2;
      const y2 = vertical ? b.y - 2 : b.y + nH / 2;
      return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#8B93A7" stroke-width="1.6" marker-end="url(#${mid})"/>`;
    }).join('');
    const nodeSvg = list.map(([id, label]) => {
      const p = pos.get(id);
      const short = label.length > 22 ? `${label.slice(0, 21)}…` : label;
      return `<g transform="translate(${p.x},${p.y})"><rect width="${nW}" height="${nH}" rx="10" fill="#1E222B" stroke="#5A6378" stroke-width="1.25"/><text x="${nW / 2}" y="${nH / 2 + 4}" text-anchor="middle" fill="#F4F4F5" font-size="11.5" font-weight="500" font-family="Inter,system-ui,sans-serif">${esc(short)}</text></g>`;
    }).join('');
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Architecture Diagram"><defs><marker id="${mid}" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,1 L7,4 L0,7 z" fill="#8B93A7"/></marker></defs>${edgeSvg}${nodeSvg}</svg>`;
  }

  async function renderMermaidIntoContainer(containerEl, rawCode, cardEl) {
    if (!containerEl) return;
    const code = String(rawCode || '').trim();
    if (!code) return;
    containerEl.innerHTML = `<div class="cs-wce-note">Rendering diagram…</div>`;
    const mermaid = await loadMermaid();
    if (mermaid && typeof mermaid.render === 'function') {
      try {
        const id = `csMermaid_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
        const out = await mermaid.render(id, code);
        if (out && out.svg) {
          containerEl.innerHTML = out.svg;
          if (cardEl) cardEl.dataset.svgReady = '1';
          return;
        }
      } catch {
        // fall through to native SVG fallback
      }
    }
    const fallbackSvg = renderSimpleMermaidFallbackSvg(code);
    if (fallbackSvg) {
      containerEl.innerHTML = fallbackSvg;
      if (cardEl) cardEl.dataset.svgReady = '1';
      return;
    }
    containerEl.innerHTML = `<pre class="cs-wce-mermaid-src" style="display:block;border-top:none;"><code>${esc(code)}</code></pre>`;
  }

  async function renderMermaidIntoCard(card, rawCode) {
    const body = card.querySelector('.cs-wce-diagram-body');
    return renderMermaidIntoContainer(body, rawCode, card);
  }

  function openSvgInLightbox(svgEl, title, opts = {}) {
    if (!svgEl) return;
    const rawSvgHtml = typeof svgEl === 'string' ? svgEl : svgEl.outerHTML;
    const initZoom = typeof opts.initialZoom === 'number' ? opts.initialZoom : 1;
    document.getElementById('csWceSvgLightbox')?.remove();
    const bd = document.createElement('div');
    bd.id = 'csWceSvgLightbox';
    bd.className = 'cpd-fs-modal cs-wce-unified-lb';
    bd.setAttribute('role', 'dialog');
    bd.setAttribute('aria-modal', 'true');
    bd.innerHTML = `
      <div class="cpd-fs-bar">
        <span class="cpd-fs-title">${esc(title || 'Visual')}</span>
        <div class="cpd-fs-controls">
          <button type="button" class="cpd-fs-btn" data-lb-act="zoom-out" title="Zoom out (−)" aria-label="Zoom out">−</button>
          <button type="button" class="cpd-fs-btn cpd-fs-pct" data-lb-act="zoom-reset" title="Reset zoom (100%)">100%</button>
          <button type="button" class="cpd-fs-btn" data-lb-act="zoom-in" title="Zoom in (+)" aria-label="Zoom in">+</button>
          <button type="button" class="cpd-fs-btn" data-lb-act="dl" title="Download SVG">Download</button>
          <button type="button" class="cpd-fs-btn cpd-fs-close" data-lb-act="close" aria-label="Close">✕</button>
        </div>
      </div>
      <div class="cpd-fs-canvas"><div class="cpd-fs-inner" data-czp-target>${rawSvgHtml}</div></div>
    `;
    const canvasEl = bd.querySelector('.cpd-fs-canvas');
    const inner = bd.querySelector('.cpd-fs-inner');
    const pctBtn = bd.querySelector('.cpd-fs-pct');
    const svgClone = inner.querySelector('svg');
    if (svgClone) {
      svgClone.style.maxWidth = '100%';
      svgClone.style.width = 'min(760px, 90vw)';
      svgClone.style.height = 'auto';
      svgClone.style.display = 'block';
    }
    const persistState = (z) => {
      if (window.CogniZoomPan && window.CogniZoomPan.saveExpanded) {
        window.CogniZoomPan.saveExpanded('wce_svg', { title: title || 'Visual', svgHtml: rawSvgHtml, zoom: z });
      }
    };
    persistState(initZoom);
    const zp = window.CogniZoomPan
      ? window.CogniZoomPan.attach(canvasEl, {
          getTarget: () => inner,
          getPctEl: () => pctBtn,
          initialZoom: initZoom,
          onChange: (z) => persistState(z),
        })
      : null;
    const closeLb = () => {
      if (zp) zp.destroy();
      bd.remove();
      document.removeEventListener('keydown', onEsc);
      if (window.CogniZoomPan && window.CogniZoomPan.clearExpanded) {
        window.CogniZoomPan.clearExpanded('wce_svg');
      }
    };
    const onEsc = (e) => {
      if (e.key === 'Escape') closeLb();
      else if (e.key === '+' || e.key === '=') { if (zp) zp.step(0.25); }
      else if (e.key === '-' || e.key === '_') { if (zp) zp.step(-0.25); }
      else if (e.key === '0') { if (zp) zp.reset(); }
    };
    canvasEl.addEventListener('click', (e) => { if (e.target === canvasEl && (!zp || zp.state.zoom <= 1.01)) closeLb(); });
    bd.querySelector('[data-lb-act="zoom-out"]').addEventListener('click', () => { if (zp) zp.step(-0.25); });
    bd.querySelector('[data-lb-act="zoom-in"]').addEventListener('click', () => { if (zp) zp.step(0.25); });
    bd.querySelector('[data-lb-act="zoom-reset"]').addEventListener('click', () => { if (zp) zp.reset(); });
    bd.querySelector('[data-lb-act="close"]').addEventListener('click', closeLb);
    bd.querySelector('[data-lb-act="dl"]').addEventListener('click', () => {
      const slug = String(title || 'diagram').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 48) || 'diagram';
      triggerBlobDownload(rawSvgHtml, `${slug}.svg`, 'image/svg+xml;charset=utf-8');
      notify(`Downloaded ${slug}.svg`);
    });
    document.addEventListener('keydown', onEsc);
    document.body.appendChild(bd);
  }

  /* ========================================================================
     3. 11 INDEPENDENT REUSABLE BLOCK COMPONENTS
     ======================================================================== */
  function createBlockShell(type, extraClass, index) {
    const el = document.createElement('div');
    el.className = `cs-wce-block cs-wce-${type}-block${extraClass ? ' ' + extraClass : ''}`;
    el.dataset.blockType = type;
    if (index !== undefined) el.dataset.blockIndex = String(index);
    return el;
  }

  function HeadingBlock(node, idx) {
    const wrap = createBlockShell('heading', '', idx);
    wrap.appendChild(node);
    return wrap;
  }

  function TextBlock(nodes, idx) {
    const wrap = createBlockShell('text', '', idx);
    nodes.forEach((n) => wrap.appendChild(n));
    return wrap;
  }

  function ListBlock(node, idx) {
    const wrap = createBlockShell('list', '', idx);
    wrap.appendChild(node);
    return wrap;
  }

  function QuoteBlock(node, idx) {
    const wrap = createBlockShell('quote', '', idx);
    wrap.appendChild(node);
    return wrap;
  }

  function CodeBlock(node, idx) {
    const wrap = createBlockShell('code', '', idx);
    wrap.appendChild(node);
    return wrap;
  }

  function OutputBlock(node, idx) {
    const wrap = createBlockShell('output', '', idx);
    wrap.appendChild(node);
    return wrap;
  }

  function MathBlock(node, idx) {
    const wrap = createBlockShell('math', 'cs-wce-formula-flat', idx);
    const rawLatex = (
      node.querySelector('annotation[encoding="application/x-tex"]')?.textContent ||
      node.getAttribute('data-latex') ||
      node.textContent ||
      ''
    ).trim();
    // Strip any duplicate inner copy button / header so there is strictly ONE quiet Copy Formula control
    node.querySelectorAll('.cogni-math-copy-btn, .cogni-copy-eq-btn, [title*="Copy LaTeX"], [aria-label*="Copy LaTeX"], .cogni-copy-card-header').forEach((b) => b.remove());
    const body = document.createElement('div');
    body.className = 'cs-wce-formula-body cs-wce-formula-flat-body';
    body.appendChild(node);
    wrap.appendChild(body);
    return wrap;
  }

  function TableBlock(node, idx) {
    const wrap = createBlockShell('table', '', idx);
    wrap.appendChild(node);
    // Ensure a real Copy Table control exists if the table wasn't already wrapped by .cogni-table-card
    if (!node.classList.contains('cogni-table-card') && !wrap.querySelector('.cogni-table-copy-btn')) {
      const head = document.createElement('div');
      head.className = 'cs-wce-card-head';
      head.innerHTML = `
        <span class="cs-wce-card-title">Table</span>
        <div class="cs-wce-card-actions">
          <button type="button" class="cs-wce-btn" data-act="copy-table">Copy Table</button>
        </div>
      `;
      const scroll = document.createElement('div');
      scroll.className = 'cs-wce-table-scroll';
      scroll.appendChild(node);
      wrap.appendChild(head);
      wrap.appendChild(scroll);
      head.querySelector('[data-act="copy-table"]').addEventListener('click', async (e) => {
        e.stopPropagation();
        const tsv = Array.from(node.querySelectorAll('tr'))
          .map((tr) => Array.from(tr.querySelectorAll('th, td')).map((c) => (c.innerText || '').trim()).join('\t'))
          .join('\n');
        try {
          await navigator.clipboard.writeText(tsv);
          notify('Table copied');
        } catch {
          notify('Copy failed');
        }
      });
    }
    return wrap;
  }

  function DiagramBlock(node, idx) {
    const wrap = createBlockShell('diagram', '', idx);
    wrap.appendChild(node);
    return wrap;
  }

  function ChartBlock(node, idx) {
    const wrap = createBlockShell('chart', '', idx);
    wrap.appendChild(node);
    return wrap;
  }

  function ImageBlock(node, idx) {
    const wrap = createBlockShell('image', '', idx);
    wrap.appendChild(node);
    return wrap;
  }

  function classifyDomNode(el) {
    if (!el || el.nodeType !== 1) return 'text';
    const tag = el.tagName;
    if (el.classList.contains('cs-wce-chart-card')) return 'chart';
    if (el.classList.contains('cs-wce-mermaid-card') || el.classList.contains('cogni-diagram-card')) return 'diagram';
    if (el.classList.contains('cogni-code-card')) return el.classList.contains('is-output') ? 'output' : 'code';
    if (el.classList.contains('cogni-table-card') || tag === 'TABLE') return 'table';
    if (el.classList.contains('cogni-copy-card') && el.classList.contains('is-math')) return 'math';
    if (el.classList.contains('katex-display') || el.classList.contains('cogni-math-block') || (el.children.length === 1 && el.children[0].classList?.contains('katex-display'))) return 'math';
    if (tag === 'BLOCKQUOTE') return 'quote';
    if (tag === 'UL' || tag === 'OL') return 'list';
    if (/^H[1-6]$/.test(tag)) return 'heading';
    if (tag === 'DIV' && el.children.length === 1 && (el.children[0].tagName === 'STRONG' || el.children[0].tagName === 'B')) {
      const t = (el.textContent || '').trim();
      if (t.length >= 2 && t.length <= 84 && !/[.!?]$/.test(t)) return 'heading';
    }
    if (tag === 'IMG') return 'image';
    return 'text';
  }

  /* ========================================================================
     4. ENHANCE CODE CARDS, CHARTS & MERMAID DIAGRAMS
     ======================================================================== */
  function enhanceCodeCardDownloads(root) {
    root.querySelectorAll('.cogni-code-card:not(.is-output)').forEach((card) => {
      if (card.dataset.wceDlBound) return;
      card.dataset.wceDlBound = '1';
      const actions = card.querySelector('.cogni-code-card-actions');
      const rawSrc = card.querySelector('.cogni-code-raw-src');
      if (!actions || !rawSrc) return;
      const lang = (card.querySelector('.cogni-code-card-lang span')?.textContent || 'code').trim();
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cogni-code-icon-btn cs-wce-dl-btn';
      btn.title = `Download as .${inferExt(lang)}`;
      btn.setAttribute('aria-label', `Download ${lang} source file`);
      btn.innerHTML = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        downloadCodeFile(rawSrc.value || '', lang);
      });
      actions.appendChild(btn);
    });
  }

  function enhanceChartCards(root) {
    root.querySelectorAll('.cogni-code-card:not(.is-output)').forEach((card) => {
      if (card.dataset.wceChartChecked) return;
      const lang = (card.querySelector('.cogni-code-card-lang span')?.textContent || '').trim().toLowerCase();
      if (lang !== 'chart' && lang !== 'chartjs') { card.dataset.wceChartChecked = '1'; return; }
      card.dataset.wceChartChecked = '1';
      const rawSrc = card.querySelector('.cogni-code-raw-src')?.value || '';
      const valid = validateChartSpec(rawSrc);
      if (!valid.ok) {
        const note = document.createElement('div');
        note.className = 'cs-wce-note';
        note.textContent = valid.error;
        card.appendChild(note);
        return;
      }
      const spec = valid.spec;
      const chartCard = document.createElement('div');
      chartCard.className = 'cs-wce-chart-card';
      chartCard.dataset.chartJson = rawSrc;
      const cid = `csChart_${++chartCounter}`;
      chartCard.innerHTML = `
        <div class="cs-wce-card-head">
          <span class="cs-wce-card-title">${esc(spec.title)} <span class="cs-wce-type-pill">${esc(spec.type.toUpperCase())}</span></span>
          <div class="cs-wce-card-actions">
            <button type="button" class="cs-wce-btn" data-act="expand">Expand</button>
            <button type="button" class="cs-wce-btn" data-act="dl">Download SVG</button>
            <button type="button" class="cs-wce-btn" data-act="copy">Copy Data</button>
          </div>
        </div>
        <div class="cs-wce-chart-body" id="${cid}">${renderChartSvg(spec)}</div>
      `;
      chartCard.querySelector('[data-act="expand"]').addEventListener('click', () => openSvgInLightbox(chartCard.querySelector('svg'), spec.title));
      chartCard.querySelector('[data-act="dl"]').addEventListener('click', () => {
        const svg = chartCard.querySelector('svg');
        if (!svg) return;
        const slug = spec.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 48) || 'chart';
        triggerBlobDownload(svg.outerHTML, `${slug}.svg`, 'image/svg+xml;charset=utf-8');
        notify(`Downloaded ${slug}.svg`);
      });
      chartCard.querySelector('[data-act="copy"]').addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(JSON.stringify(spec, null, 2)); notify('Chart data copied'); }
        catch { notify('Copy failed'); }
      });
      card.replaceWith(chartCard);
    });
  }

  function hydrateCogniDiagramCards(root) {
    if (!root || !root.querySelectorAll) return;
    root.querySelectorAll('.cogni-diagram-card[data-mermaid-src]').forEach((card) => {
      if (card.dataset.wceHydrated) return;
      const inner = card.querySelector('.cogni-diagram-zoom-inner') || card.querySelector('.cogni-diagram-stage') || card;
      if (inner.querySelector('svg')) {
        card.dataset.wceHydrated = '1';
        card.dataset.svgReady = '1';
        return;
      }
      const rawSrc = card.getAttribute('data-mermaid-src') || '';
      if (!rawSrc.trim()) {
        card.dataset.wceHydrated = '1';
        card.style.display = 'none';
        return;
      }
      card.dataset.wceHydrated = '1';
      renderMermaidIntoContainer(inner, rawSrc, card);
    });
  }

  function enhanceMermaidCards(root) {
    hydrateCogniDiagramCards(root);
    root.querySelectorAll('.cogni-code-card:not(.is-output)').forEach((card) => {
      if (card.dataset.wceMermaidChecked) return;
      const lang = (card.querySelector('.cogni-code-card-lang span')?.textContent || '').trim().toLowerCase();
      const rawSrc = card.querySelector('.cogni-code-raw-src')?.value || '';
      if (lang !== 'mermaid' && !(lang === 'diagram' && looksLikeMermaid(rawSrc))) {
        card.dataset.wceMermaidChecked = '1';
        return;
      }
      card.dataset.wceMermaidChecked = '1';
      const diagCard = document.createElement('div');
      diagCard.className = 'cs-wce-mermaid-card';
      diagCard.dataset.mermaidSrc = rawSrc;
      diagCard.innerHTML = `
        <div class="cs-wce-card-head">
          <span class="cs-wce-card-title">Diagram <span class="cs-wce-type-pill">MERMAID</span></span>
          <div class="cs-wce-card-actions">
            <button type="button" class="cs-wce-btn" data-act="source">Source</button>
            <button type="button" class="cs-wce-btn" data-act="expand">Expand</button>
            <button type="button" class="cs-wce-btn" data-act="dl">Download SVG</button>
          </div>
        </div>
        <div class="cs-wce-diagram-body"><div class="cs-wce-note">Rendering visual diagram...</div></div>
        <pre class="cs-wce-mermaid-src" style="display:none;"><code>${esc(rawSrc)}</code></pre>
      `;
      const srcEl = diagCard.querySelector('.cs-wce-mermaid-src');
      diagCard.querySelector('[data-act="source"]').addEventListener('click', (e) => {
        const showing = srcEl.style.display !== 'none';
        srcEl.style.display = showing ? 'none' : 'block';
        e.currentTarget.textContent = showing ? 'Source' : 'Hide Source';
      });
      diagCard.querySelector('[data-act="expand"]').addEventListener('click', () => {
        const svg = diagCard.querySelector('.cs-wce-diagram-body svg');
        if (svg) openSvgInLightbox(svg, 'Diagram');
        else notify('Diagram is not rendered yet.');
      });
      diagCard.querySelector('[data-act="dl"]').addEventListener('click', () => {
        const svg = diagCard.querySelector('.cs-wce-diagram-body svg');
        if (!svg) { notify('No rendered SVG available.'); return; }
        triggerBlobDownload(svg.outerHTML, 'cognisphere-diagram.svg', 'image/svg+xml;charset=utf-8');
        notify('Downloaded cognisphere-diagram.svg');
      });
      card.replaceWith(diagCard);
      renderMermaidIntoCard(diagCard, rawSrc);
    });
  }

  /* ========================================================================
     5. MOUNT INDEPENDENT TYPED BLOCKS INSIDE WRITING WINDOW
     ======================================================================== */
  function mountIndependentBlocks(bodyEl) {
    if (!bodyEl) return [];
    // First convert any fenced chart/mermaid cards and add code-file download buttons
    enhanceChartCards(bodyEl);
    enhanceMermaidCards(bodyEl);
    enhanceCodeCardDownloads(bodyEl);

    if (bodyEl.dataset.wceBlocksMounted === '1') {
      return Array.from(bodyEl.querySelectorAll(':scope > .cs-wce-block'));
    }

    // Use childNodes (NOT children!) so raw text nodes mixed with <strong>/<code>/<br> are 100% preserved inline
    const rawNodes = Array.from(bodyEl.childNodes);
    if (!rawNodes.length) return [];

    const elemChildren = rawNodes.filter((n) => n.nodeType === 1);
    if (elemChildren.length && elemChildren.every((el) => el.classList && el.classList.contains('cs-wce-block')) && rawNodes.every((n) => n.nodeType === 1 || !String(n.textContent || '').trim())) {
      bodyEl.dataset.wceBlocksMounted = '1';
      return elemChildren;
    }

    const mounted = [];
    let textGroup = [];
    let idx = 0;

    const hasVisibleNodeContent = (n) => {
      if (!n) return false;
      if (n.nodeType === 3) return String(n.textContent || '').replace(/\u00a0/g, ' ').trim().length > 0;
      if (n.nodeType !== 1) return false;
      if (n.tagName === 'BR') return false;
      const txt = String(n.textContent || '').replace(/\u00a0/g, ' ').trim();
      if (txt.length > 0) return true;
      return Boolean(n.querySelector && n.querySelector('img, svg, canvas, table, .katex, .katex-display, iframe, video, audio'));
    };

    const flushTextGroup = () => {
      const meaningful = textGroup.some(hasVisibleNodeContent);
      if (meaningful) {
        mounted.push(TextBlock(textGroup, idx++));
      }
      textGroup = [];
    };

    rawNodes.forEach((node) => {
      if (node.nodeType === 3) {
        textGroup.push(node);
        return;
      }
      if (node.nodeType !== 1) return;
      const kind = classifyDomNode(node);
      if (kind === 'text') {
        textGroup.push(node);
        return;
      }
      flushTextGroup();
      if (kind === 'heading') mounted.push(HeadingBlock(node, idx++));
      else if (kind === 'list') mounted.push(ListBlock(node, idx++));
      else if (kind === 'quote') mounted.push(QuoteBlock(node, idx++));
      else if (kind === 'code') mounted.push(CodeBlock(node, idx++));
      else if (kind === 'output') mounted.push(OutputBlock(node, idx++));
      else if (kind === 'math') mounted.push(MathBlock(node, idx++));
      else if (kind === 'table') mounted.push(TableBlock(node, idx++));
      else if (kind === 'diagram') mounted.push(DiagramBlock(node, idx++));
      else if (kind === 'chart') mounted.push(ChartBlock(node, idx++));
      else if (kind === 'image') mounted.push(ImageBlock(node, idx++));
    });
    flushTextGroup();

    bodyEl.innerHTML = '';
    bodyEl.classList.add('cs-wce-blocks-root');
    mounted.forEach((blk) => bodyEl.appendChild(blk));
    bodyEl.dataset.wceBlocksMounted = '1';
    return mounted;
  }

  function extractStructuredBlocks(containerEl) {
    if (!containerEl) return [];
    const blocks = [];
    Array.from(containerEl.children).forEach((el) => {
      if (el.nodeType !== 1) return;
      const bType = el.dataset?.blockType;
      if (bType && VALID_BLOCK_TYPES.has(bType)) {
        blocks.push({ type: bType, content: (el.innerText || '').trim() });
      }
    });
    return blocks;
  }

  const RAW_PROSE_TYPES = new Set(['heading', 'text', 'list', 'quote']);
  const STANDALONE_CARD_TYPES = new Set(['code', 'output', 'math', 'table', 'diagram', 'chart', 'image']);

  function isStandaloneCardType(type) {
    return STANDALONE_CARD_TYPES.has(String(type || ''));
  }

  /* ========================================================================
     6. PARTITION MOUNTED BLOCKS INTO TOP-LEVEL STREAM RUNS
        - Consecutive raw prose blocks -> { kind: 'prose', blocks: [...] }
        - Single lone heading right before a standalone card -> { kind: 'label', blocks: [el] }
        - Every rich card (code/output/math/table/diagram/chart/image) -> { kind: 'standalone', block: el }
     ======================================================================== */
  function partitionStreamRuns(blocks) {
    const runs = [];
    let proseBuf = [];

    const flushProse = (followedByStandalone) => {
      if (!proseBuf.length) return;
      if (followedByStandalone && proseBuf.length === 1 && proseBuf[0].dataset?.blockType === 'heading') {
        runs.push({ kind: 'label', blocks: proseBuf });
      } else {
        runs.push({ kind: 'prose', blocks: proseBuf });
      }
      proseBuf = [];
    };

    (blocks || []).forEach((blk) => {
      const bType = blk?.dataset?.blockType || 'text';
      if (STANDALONE_CARD_TYPES.has(bType)) {
        flushProse(true);
        runs.push({ kind: 'standalone', block: blk });
      } else {
        proseBuf.push(blk);
      }
    });
    flushProse(false);
    return runs;
  }

  function enhanceAll(rootEl) {
    const root = rootEl || document.getElementById('cogniAiChatBody');
    if (!root) return;
    enhanceChartCards(root);
    enhanceMermaidCards(root);
    enhanceCodeCardDownloads(root);
  }

  // Automatically hydrate any .cogni-diagram-card[data-mermaid-src] rendered by chat or restored from history
  if (typeof document !== 'undefined') {
    let diagTimer = null;
    const runHydrate = () => {
      const chatBody = document.getElementById('cogniAiChatBody');
      if (chatBody) hydrateCogniDiagramCards(chatBody);
    };
    const restoreWceExpanded = () => {
      if (window.CogniZoomPan && window.CogniZoomPan.readExpanded) {
        const saved = window.CogniZoomPan.readExpanded();
        if (saved && saved.kind === 'wce_svg' && saved.payload && saved.payload.svgHtml) {
          if (!document.getElementById('csWceSvgLightbox')) {
            openSvgInLightbox(saved.payload.svgHtml, saved.payload.title || 'Visual', {
              initialZoom: typeof saved.payload.zoom === 'number' ? saved.payload.zoom : 1,
            });
          }
          document.documentElement.classList.remove('cs-restoring-expand');
        }
      }
    };
    const watchDiagrams = () => {
      runHydrate();
      restoreWceExpanded();
      const chatBody = document.getElementById('cogniAiChatBody');
      if (!chatBody || typeof MutationObserver === 'undefined') return;
      new MutationObserver(() => {
        if (diagTimer) return;
        diagTimer = setTimeout(() => { diagTimer = null; runHydrate(); }, 100);
      }).observe(chatBody, { childList: true, subtree: true });
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watchDiagrams);
    else setTimeout(watchDiagrams, 80);
  }

  window.CogniWritingCardEngine = {
    VALID_BLOCK_TYPES,
    RAW_PROSE_TYPES,
    STANDALONE_CARD_TYPES,
    isStandaloneCardType,
    partitionStreamRuns,
    extractStructuredBlocks,
    validateChartSpec,
    renderChartSvg,
    downloadCodeFile,
    mountIndependentBlocks,
    enhanceAll,
    components: {
      HeadingBlock, TextBlock, ListBlock, QuoteBlock, CodeBlock,
      OutputBlock, MathBlock, TableBlock, DiagramBlock, ChartBlock, ImageBlock,
    },
  };
})();
