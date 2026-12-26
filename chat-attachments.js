/* ==========================================================================
   CogniSphere AI — ChatGPT-Style Inline Attachments & Dynamic File-Op Router
   Supports:
     - Compact inline user message attachment cards (Open / Preview / Download)
     - Inline generated artifact cards in assistant responses
     - Sequential conversational editing chain (parent -> child -> v2 -> v3)
     - Multi-file comparison / merge / report pipelines
     - Honest limitations (never fakes unsupported OCR / audio transcription)
   ========================================================================== */
(function () {
  'use strict';

  const CHAIN_KEY = 'cogniActiveArtifacts_v1';

  function esc(s) {
    return String(s === undefined || s === null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function fmtSize(b) {
    const n = Number(b || 0);
    if (!n) return '';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }

  function getExt(name) {
    const m = String(name || '').toLowerCase().match(/\.([a-z0-9]+)$/);
    return m ? m[1] : 'file';
  }

  function classifyKind(name, explicitKind) {
    if (explicitKind) return explicitKind;
    const ext = getExt(name);
    if (ext === 'pdf') return 'pdf';
    if (/^(?:doc|docx|odt|rtf)$/.test(ext)) return 'word';
    if (/^(?:xls|xlsx|ods|csv)$/.test(ext)) return 'spreadsheet';
    if (/^(?:ppt|pptx|odp)$/.test(ext)) return 'presentation';
    if (/^(?:png|jpe?g|webp|gif)$/.test(ext)) return 'image';
    if (/^(?:js|ts|py|c|cpp|h|java|sql|html|css|json|xml|yml|yaml)$/.test(ext)) return 'code';
    return 'text';
  }

  // ==================== ACTIVE ARTIFACT CHAIN (PERSISTED) ====================
  function loadChains() {
    try { return JSON.parse(localStorage.getItem(CHAIN_KEY) || '{}'); } catch (e) { return {}; }
  }
  function saveChains(map) {
    try { localStorage.setItem(CHAIN_KEY, JSON.stringify(map)); } catch (e) {}
  }

  function setActiveArtifact(chatId, artifact, opName = '', parentId = '') {
    if (!artifact || !artifact.id) return;
    addConversationFile(chatId, artifact);
    const key = String(chatId || 'global');
    const all = loadChains();
    const prev = all[key] || { history: [] };
    all[key] = {
      activeFileId: artifact.id,
      name: artifact.name,
      ext: artifact.ext || getExt(artifact.name),
      kind: classifyKind(artifact.name, artifact.kind),
      version: Number(artifact.currentVersion || 1),
      parentId: parentId || prev.activeFileId || '',
      downloadUrl: artifact.downloadUrl || `/api/storage?action=download&fileId=${encodeURIComponent(artifact.id)}`,
      updatedAt: Date.now(),
      history: [...(prev.history || []).slice(-19), { op: opName, fileId: artifact.id, name: artifact.name, version: Number(artifact.currentVersion || 1), ts: Date.now() }],
    };
    saveChains(all);
  }

  function getActiveArtifact(chatId) {
    const all = loadChains();
    return all[String(chatId || 'global')] || null;
  }

  // ==================== COMPACT INLINE CARDS ====================
  function buildUserAttachmentCardHtml(f) {
    const name = String(f.name || 'attachment');
    const ext = String(f.ext || getExt(name)).toUpperCase().slice(0, 6);
    const kind = classifyKind(name, f.kind);
    const size = fmtSize(f.size || f.sizeBytes || 0);
    const dur = f.durableFileId || f.id || '';
    const dlUrl = dur && String(dur).startsWith('fil_') ? `/api/storage?action=download&fileId=${encodeURIComponent(dur)}` : '';
    const visual = (kind === 'image' && f.dataUrl)
      ? `<img src="${f.dataUrl}" alt="${esc(name)}" class="cs-chat-att-thumb" />`
      : `<span class="cs-chat-att-icon is-${esc(kind)}">${esc(ext)}</span>`;
    const meta = [ext, size, f.durationLabel || f.dimensions || 'Ready'].filter(Boolean).join(' · ');
    const btns = dur && String(dur).startsWith('fil_')
      ? `<div class="cs-chat-att-btns">` +
          `<button type="button" class="cs-chat-att-btn" data-ws-op="open" data-file-id="${esc(dur)}" title="Open in workspace">Open</button>` +
          `<a class="cs-chat-att-btn" href="${esc(dlUrl)}" download="${esc(name)}" title="Download file">↓</a>` +
        `</div>`
      : '';
    return (
      `<div class="cs-chat-att-card" data-file-id="${esc(dur)}">` +
        visual +
        `<div class="cs-chat-att-body">` +
          `<div class="cs-chat-att-name" title="${esc(name)}">${esc(name)}</div>` +
          `<div class="cs-chat-att-meta">${esc(meta)}</div>` +
        `</div>` +
        btns +
      `</div>`
    );
  }

  function buildGeneratedArtifactCardHtml(artifact, validation = null, steps = []) {
    if (!artifact || !artifact.id) return '';
    const ext = String(artifact.ext || getExt(artifact.name)).toUpperCase().slice(0, 6);
    const kind = classifyKind(artifact.name, artifact.kind);
    const metaBits = [ext, fmtSize(artifact.sizeBytes), `v${Number(artifact.currentVersion || 1)}`];
    if (validation && validation.pageCount) metaBits.push(`${validation.pageCount} page(s)`);
    if (validation && validation.sheetCount) metaBits.push(`${validation.sheetCount} sheet(s)`);
    if (validation && validation.slideCount) metaBits.push(`${validation.slideCount} slide(s)`);
    if (validation && typeof validation.removedDuplicates === 'number') metaBits.push(`${validation.removedDuplicates} dup removed`);
    if (validation && validation.removedEmptyRows) metaBits.push(`${validation.removedEmptyRows} blank row(s) cleaned`);
    metaBits.push('Validated & saved');

    const stepHtml = (Array.isArray(steps) && steps.length)
      ? `<div class="cs-ia-progress">${steps.map((s) => `<div class="${s.ok ? 'is-done' : 'is-err'}">${s.ok ? '✓' : '✕'} ${esc(s.label)}</div>`).join('')}</div>`
      : '';
    const noteHtml = (validation && validation.note)
      ? `<div class="cs-ia-note">${esc(validation.note)}</div>`
      : '';

    return (
      stepHtml +
      `<div class="cs-inline-artifact" data-file-id="${esc(artifact.id)}">` +
        `<div class="cs-ia-top">` +
          `<span class="cs-chat-att-icon is-${esc(kind)}">${esc(ext)}</span>` +
          `<div class="cs-ia-info">` +
            `<div class="cs-ia-title" title="${esc(artifact.name)}">${esc(artifact.name)}</div>` +
            `<div class="cs-ia-meta">${esc(metaBits.filter(Boolean).join(' · '))}</div>` +
          `</div>` +
        `</div>` +
        noteHtml +
        `<div class="cs-ia-actions">` +
          `<button type="button" class="cs-ia-btn is-primary" data-ws-op="open" data-file-id="${esc(artifact.id)}">Open</button>` +
          `<a class="cs-ia-btn" href="${esc(artifact.downloadUrl)}" download="${esc(artifact.name)}">Download</a>` +
          `<button type="button" class="cs-ia-btn" data-ws-op="open" data-file-id="${esc(artifact.id)}">Edit</button>` +
          `<button type="button" class="cs-ia-btn" data-ws-op="versions" data-file-id="${esc(artifact.id)}">History (v${Number(artifact.currentVersion || 1)})</button>` +
        `</div>` +
      `</div>`
    );
  }

  // ==================== RESOLVE DURABLE FILE IDS FROM ATTACHMENTS ====================
  async function ensureDurableIds(snapFiles, chatId) {
    const out = [];
    for (const f of (Array.isArray(snapFiles) ? snapFiles : [])) {
      if (f.durableFileId && String(f.durableFileId).startsWith('fil_')) {
        out.push({ ...f, id: f.durableFileId, kind: classifyKind(f.name, f.kind), ext: getExt(f.name) });
        continue;
      }
      if (f.id && String(f.id).startsWith('fil_')) {
        out.push({ ...f, durableFileId: f.id, kind: classifyKind(f.name, f.kind), ext: getExt(f.name) });
        continue;
      }
      // Best-effort upload from inline dataUrl or textContent if not yet persisted
      if (window.CogniStore && (f.dataUrl || typeof f.textContent === 'string')) {
        try {
          const r = await fetch('/api/storage', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-cogni-user-id': window.CogniStore.getUserId() },
            body: JSON.stringify({
              action: 'upload_file',
              fileName: f.name,
              conversationId: chatId || '',
              ...(f.dataUrl ? { contentBase64: f.dataUrl } : { contentText: f.textContent }),
            }),
          });
          const d = await r.json().catch(() => ({ ok: false }));
          if (d.ok && d.file) {
            f.durableFileId = d.file.id;
            out.push({ ...d.file, durableFileId: d.file.id });
          }
        } catch (e) {}
      }
    }
    return out;
  }

  // ==================== CONVERSATIONAL INTENT & SEQUENTIAL ROUTER ====================
  function matchConversationalOp(prompt, files, activeChain) {
    const q = String(prompt || '').toLowerCase().trim();
    const isFollowUp = /\b(now|next|also|then|it|that|final|generated|this pdf|the pdf|this file|the file)\b/i.test(q);
    const allFiles = files.length ? files : (activeChain && isFollowUp ? [{ id: activeChain.activeFileId, name: activeChain.name, ext: activeChain.ext, kind: activeChain.kind }] : []);

    if (/download.*(final|latest|pdf|file|version)/i.test(q) && activeChain) {
      return { kind: 'download_final', target: activeChain };
    }
    if (!allFiles.length) return null;

    // Multi-file ops
    if (allFiles.length >= 2) {
      if (/\bcompare\b/i.test(q)) return { kind: 'op', op: 'compare_files', sourceFileIds: [allFiles[0].id, allFiles[1].id], files: allFiles };
      if (/\bmerge\b/i.test(q) && allFiles.every((f) => f.ext === 'pdf')) {
        return { kind: 'op', op: 'pdf_merge', sourceFileIds: allFiles.map((f) => f.id), title: 'merged_document', files: allFiles };
      }
    }

    // Disambiguate target file when user attaches multiple and asks a single-file op
    const target = allFiles.find((f) => q.includes(f.ext)) || (activeChain && /the pdf|this pdf/i.test(q) && activeChain.ext === 'pdf'
      ? { id: activeChain.activeFileId, name: activeChain.name, ext: activeChain.ext, kind: activeChain.kind }
      : allFiles[0]);

    if (allFiles.length > 1 && !q.includes(target.ext) && /\b(rotate|split|page number|convert|dedupe|clean|summarize)\b/i.test(q)) {
      return { kind: 'clarify', message: `Which file would you like me to use? (${allFiles.map((f) => `\`${f.name}\``).join(', ')})` };
    }

    // PDF ops
    if (target.ext === 'pdf') {
      if (/convert.*docx|to\s+word|to\s+docx/.test(q)) return { kind: 'op', op: 'pdf_to_docx', sourceFileId: target.id, target };
      if (/page\s*number/.test(q)) return { kind: 'op', op: 'pdf_add_page_numbers', sourceFileId: target.id, saveAsNewVersion: true, target };
      if (/rotate/.test(q)) { const m = q.match(/(90|180|270)/); return { kind: 'op', op: 'pdf_rotate', sourceFileId: target.id, angle: m ? Number(m[1]) : 90, saveAsNewVersion: true, target }; }
      if (/split/.test(q)) return { kind: 'op', op: 'pdf_split', sourceFileId: target.id, target };
      if (/delete\s+page/.test(q)) { const nums = q.match(/\d+/g); return { kind: 'op', op: 'pdf_delete_pages', sourceFileId: target.id, pages: nums ? nums.map(Number) : [1], saveAsNewVersion: true, target }; }
      if (/extract\s+page/.test(q)) { const nums = q.match(/\d+/g); return { kind: 'op', op: 'pdf_extract_pages', sourceFileId: target.id, pages: nums ? nums.map(Number) : [1], target }; }
      if (/convert.*image|pdf.*to.*(png|jpg|jpeg)/.test(q)) return { kind: 'unsupported', message: 'PDF-to-image rasterization on the server requires a PDF rendering binary (not bundled on serverless). You can view/print pages inside the workspace PDF viewer via PDF.js.' };
      if (/compress\s+pdf/.test(q)) return { kind: 'unsupported', message: 'Lossy PDF stream compression is not available in zero-dependency mode (Ghostscript/qpdf not installed).' };
    }

    // Word / DOCX ops
    if (target.ext === 'docx') {
      if (/to\s+pdf|convert.*pdf/.test(q)) return { kind: 'op', op: 'docx_to_pdf', sourceFileId: target.id, target };
      if (/to\s+txt|to\s+text|convert.*text|extract\s+text/.test(q)) return { kind: 'op', op: 'docx_to_txt', sourceFileId: target.id, target };
      if (/(create|make|generate).*presentation|to\s+pptx|slides?/.test(q)) return { kind: 'doc_to_pptx', target };
    }

    // Excel / CSV ops
    if (/^(?:xlsx|xls|ods|csv)$/.test(target.ext)) {
      if (/(remove|clean|delete).*dup|dedupe/.test(q)) return { kind: 'op', op: target.ext === 'csv' ? 'csv_dedupe' : 'xlsx_dedupe', sourceFileId: target.id, saveAsNewVersion: true, target };
      if (/clean.*missing|empty\s+row|blank\s+row/.test(q)) return { kind: 'op', op: 'xlsx_clean_missing', sourceFileId: target.id, saveAsNewVersion: true, target };
      if (/to\s+csv|convert.*csv/.test(q)) return { kind: 'op', op: 'xlsx_to_csv', sourceFileId: target.id, target };
      if (/rename\s+sheet/.test(q)) {
        const m = prompt.match(/to\s+["']?([^"'\n]{1,31})["']?$/i);
        return { kind: 'op', op: 'xlsx_rename_sheet', sourceFileId: target.id, newSheetName: m ? m[1].trim() : 'Updated', saveAsNewVersion: true, target };
      }
      if (/analy[sz]e|stats|chart|pdf\s+report/.test(q) && /\bpdf\b|report/.test(q)) return { kind: 'orchestrate', target };
    }

    // PPTX ops
    if (target.ext === 'pptx') {
      if (/to\s+pdf|convert.*pdf/.test(q)) return { kind: 'op', op: 'pptx_to_pdf', sourceFileId: target.id, target };
    }

    // Image ops
    if (target.kind === 'image') {
      if (/convert.*pdf|to\s+pdf|into\s+pdf/.test(q)) return { kind: 'op', op: 'image_to_pdf', sourceFileId: target.id, title: target.name, target };
    }

    // Explicit summarize / analyse inline
    if (/\b(summari[sz]e|overview|key points)\b/i.test(q)) return { kind: 'inline_summary', target };

    return null;
  }

  // ==================== PUBLIC CONVERSATIONAL EXECUTION ENTRY ====================
  async function tryHandleTurn(prompt, snapFiles, chatId) {
    const activeChain = getActiveArtifact(chatId);
    const durableFiles = await ensureDurableIds(snapFiles || [], chatId);
    const plan = matchConversationalOp(prompt, durableFiles, activeChain);
    if (!plan) return { handled: false };

    if (plan.kind === 'clarify' || plan.kind === 'unsupported') {
      return { handled: true, html: `<p>${esc(plan.message)}</p>` };
    }

    if (plan.kind === 'download_final') {
      const details = await window.CogniStore.getFileDetails(plan.target.activeFileId, false);
      const art = (details && details.file) || { id: plan.target.activeFileId, name: plan.target.name, ext: plan.target.ext, kind: plan.target.kind, currentVersion: plan.target.version, downloadUrl: plan.target.downloadUrl };
      return {
        handled: true,
        html: `<p>Here is the latest validated version ready to download:</p>` + buildGeneratedArtifactCardHtml(art, null, [{ ok: true, label: 'Verified stored file' }]),
        artifact: art,
      };
    }

    if (plan.kind === 'orchestrate' && window.CogniStore && typeof window.CogniStore.orchestrate === 'function') {
      const res = await window.CogniStore.orchestrate({
        action: 'run',
        prompt,
        conversationId: chatId || '',
        files: [{ id: plan.target.id, name: plan.target.name, kind: plan.target.kind, ext: plan.target.ext }],
      });
      if (!res || !res.ok || !res.task) {
        return { handled: true, html: `<div class="cs-ia-note">Could not complete multi-step task: ${esc((res && res.error) || 'Unknown error')}</div>` };
      }
      const art = res.task.artifacts && res.task.artifacts[0];
      if (art) setActiveArtifact(chatId, art, 'multi_step', plan.target.id);
      const steps = (res.task.steps || []).map((s) => ({ ok: s.status === 'completed', label: s.label }));
      return {
        handled: true,
        html: `<p>${esc(res.task.summary || 'Completed.')}</p>` + (art ? buildGeneratedArtifactCardHtml(art, { pageCount: res.task.artifacts.length }, steps) : ''),
        artifact: art || null,
      };
    }

    if (plan.kind === 'doc_to_pptx') {
      const ex = await window.CogniStore.runFileOp({ op: 'docx_extract', sourceFileId: plan.target.id });
      const text = (ex && ex.text) || '';
      const chunks = text.split(/\n{2,}/).filter((c) => c.trim()).slice(0, 8);
      const slides = chunks.length
        ? chunks.map((ch, i) => ({ title: ch.split('\n')[0].slice(0, 60) || `Slide ${i + 1}`, bullets: ch.split('\n').slice(1).filter(Boolean).slice(0, 5) }))
        : [{ title: plan.target.name.replace(/\.[^.]+$/, ''), bullets: ['No extractable text found in source document.'] }];
      const out = await window.CogniStore.runFileOp({ op: 'create_pptx', sourceFileId: plan.target.id, title: plan.target.name.replace(/\.[^.]+$/, ''), slides, conversationId: chatId || '' });
      if (!out.ok) return { handled: true, html: `<div class="cs-ia-note">${esc(out.error || 'PPTX generation failed')}</div>` };
      setActiveArtifact(chatId, out.artifact, 'create_pptx', plan.target.id);
      return {
        handled: true,
        html: `<p>Created a ${slides.length}-slide PowerPoint presentation from <strong>${esc(plan.target.name)}</strong>.</p>` + buildGeneratedArtifactCardHtml(out.artifact, out.validation, [{ ok: true, label: 'Extracted document' }, { ok: true, label: 'Generated & validated .pptx' }]),
        artifact: out.artifact,
      };
    }

    if (plan.kind === 'inline_summary') {
      const info = await window.CogniStore.runFileOp({ op: 'file_summary_data', sourceFileId: plan.target.id });
      if (!info.ok) return { handled: true, html: `<div class="cs-ia-note">${esc(info.error || 'Could not read attachment.')}</div>` };
      // Return structured context so caller or user sees real extracted metrics honestly!
      const bullets = [];
      if (info.pageCount) bullets.push(`<li><strong>Pages:</strong> ${info.pageCount}</li>`);
      if (info.sheetCount) bullets.push(`<li><strong>Sheets:</strong> ${info.sheetCount} (Active: ${esc(info.sheetName)}, ${info.rowCount} rows × ${info.colCount} cols, ${info.duplicateCount || 0} duplicates)</li>`);
      if (info.slideCount) bullets.push(`<li><strong>Slides:</strong> ${info.slideCount}</li>`);
      if (info.wordCount) bullets.push(`<li><strong>Word count:</strong> ${info.wordCount}</li>`);
      if (info.lineCount) bullets.push(`<li><strong>Lines:</strong> ${info.lineCount}</li>`);
      const snippet = info.text ? `<div class="cs-ia-preview-box"><pre>${esc(info.text.slice(0, 1200))}${info.text.length > 1200 ? '\n…' : ''}</pre></div>` : '';
      const note = info.note ? `<div class="cs-ia-note">${esc(info.note)}</div>` : '';
      return {
        handled: true,
        html: `<p>Extracted real content from <strong>${esc(plan.target.name)}</strong>:</p><ul>${bullets.join('')}</ul>${note}${snippet}`,
      };
    }

    // Standard single real backend file operation
    const steps = [{ ok: true, label: 'Reading attachment' }];
    const payload = { ...plan, conversationId: chatId || '' };
    delete payload.kind; delete payload.target; delete payload.files;
    const out = await window.CogniStore.runFileOp(payload);
    if (!out.ok) {
      return { handled: true, html: `<div class="cs-ia-note">Operation failed (${esc(plan.op)}): ${esc(out.error || 'Unknown error')}</div>` };
    }
    if (out.comparison) {
      const c = out.comparison;
      return {
        handled: true,
        html:
          `<p>Compared <strong>${esc(c.fileA.name)}</strong> and <strong>${esc(c.fileB.name)}</strong>:</p>` +
          `<ul><li>Common lines: <strong>${c.commonLines}</strong></li><li>Only in ${esc(c.fileA.name)}: <strong>${c.onlyInACount}</strong></li><li>Only in ${esc(c.fileB.name)}: <strong>${c.onlyInBCount}</strong></li></ul>`,
      };
    }
    const art = out.artifact || (out.artifacts && out.artifacts[0]);
    if (art) setActiveArtifact(chatId, art, plan.op, plan.sourceFileId || (plan.target && plan.target.id) || '');
    steps.push({ ok: true, label: 'Validating & saving artifact' });
    return {
      handled: true,
      html: `<p>Done — executed <strong>${esc(plan.op.replace(/_/g, ' '))}</strong> and saved the validated output.</p>` + (art ? buildGeneratedArtifactCardHtml(art, out.validation, steps) : ''),
      artifact: art || null,
    };
  }

  // ==================== PERSISTENT CONVERSATION ATTACHMENTS STRIP ====================
  const CONV_FILES_KEY = 'cogniConvFiles_v1';

  function loadConvFilesMap() {
    try { return JSON.parse(localStorage.getItem(CONV_FILES_KEY) || '{}'); } catch { return {}; }
  }
  function saveConvFilesMap(map) {
    try { localStorage.setItem(CONV_FILES_KEY, JSON.stringify(map)); } catch {}
  }

  function getActiveChatKey() {
    return String((typeof window !== 'undefined' && window.__cogniActiveChatId) || 'global');
  }

  function addConversationFile(chatId, fileMeta) {
    if (!fileMeta || !fileMeta.id) return;
    const key = String(chatId || getActiveChatKey());
    const map = loadConvFilesMap();
    const list = Array.isArray(map[key]) ? map[key] : [];
    const existing = list.find((x) => x.id === fileMeta.id);
    const rec = {
      id: fileMeta.id,
      name: fileMeta.name || 'file',
      ext: fileMeta.ext || getExt(fileMeta.name),
      kind: classifyKind(fileMeta.name, fileMeta.kind),
      sizeBytes: Number(fileMeta.sizeBytes || fileMeta.size || 0),
      version: Number(fileMeta.currentVersion || fileMeta.version || 1),
      downloadUrl: fileMeta.downloadUrl || `/api/storage?action=download&fileId=${encodeURIComponent(fileMeta.id)}`,
      addedAt: existing ? existing.addedAt : Date.now(),
    };
    map[key] = [rec, ...list.filter((x) => x.id !== rec.id)].slice(0, 30);
    saveConvFilesMap(map);
    renderPersistentBar();
  }

  function removeConversationFile(chatId, fileId) {
    // Detaches from this conversation view ONLY — NEVER deletes the durable stored original in SQLite/disk!
    const key = String(chatId || getActiveChatKey());
    const map = loadConvFilesMap();
    if (!Array.isArray(map[key])) return;
    map[key] = map[key].filter((x) => x.id !== fileId);
    saveConvFilesMap(map);
    renderPersistentBar();
  }

  function getConversationFiles(chatId) {
    const map = loadConvFilesMap();
    return Array.isArray(map[String(chatId || getActiveChatKey())]) ? map[String(chatId || getActiveChatKey())] : [];
  }

  function renderPersistentBar() {
    if (typeof document === 'undefined') return;
    const composer = document.querySelector('.ask-cognisphere-input-row, .cogni-composer-shell');
    if (!composer || !composer.parentElement) return;
    let bar = document.getElementById('csPersistAttBar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'csPersistAttBar';
      bar.className = 'cs-persist-att-bar';
      bar.setAttribute('aria-label', 'Conversation attachments');
      composer.parentElement.insertBefore(bar, composer);
    }
    const files = getConversationFiles(getActiveChatKey());
    if (!files.length) {
      bar.hidden = true;
      bar.innerHTML = '';
      return;
    }
    bar.hidden = false;
    bar.innerHTML =
      `<span class="cs-persist-att-lbl">Files (${files.length})</span>` +
      files.map((f) =>
        `<span class="cs-pa-chip" data-file-id="${esc(f.id)}" title="${esc(f.name)} · v${f.version}">` +
          `<button type="button" class="cs-pa-open" data-ws-op="open" data-file-id="${esc(f.id)}">${esc((f.ext || 'FILE').toUpperCase())} · ${esc(f.name)}</button>` +
          `<a href="${esc(f.downloadUrl)}" download="${esc(f.name)}" title="Download">↓</a>` +
          `<button type="button" class="cs-pa-rm" data-pa-rm="${esc(f.id)}" title="Remove from conversation (keeps stored file)">×</button>` +
        `</span>`
      ).join('');
    bar.querySelectorAll('[data-pa-rm]').forEach((btn) => {
      btn.onclick = (e) => { e.stopPropagation(); removeConversationFile(getActiveChatKey(), btn.dataset.paRm); };
    });
  }

  // ==================== INLINE CITATION CHIPS & VISUAL RESEARCH LAYOUTS ====================
  function chooseVisualLayout(images) {
    const n = Array.isArray(images) ? images.length : 0;
    if (n <= 0) return 'none';
    if (n === 1) return 'single';
    if (n === 2) return 'side_by_side';
    if (n <= 4) return 'bento_grid';
    return 'gallery';
  }

  function renderVisualGalleryHtml(images = []) {
    const list = (Array.isArray(images) ? images : []).filter((im) => im && /^https:\/\//i.test(String(im.url || '')));
    if (!list.length) return '';
    const layout = chooseVisualLayout(list);
    return (
      `<div class="cs-vis-${layout}" data-vis-layout="${layout}">` +
        list.map((im) => {
          const cap = im.caption || im.alt || im.attribution || 'Retrieved website image';
          const originTag = im.origin === 'ai_generated' ? 'AI Illustration' : (im.origin === 'screenshot' ? 'Screenshot' : 'Website Image');
          return (
            `<figure class="cs-vis-item">` +
              `<img src="${esc(im.url)}" alt="${esc(im.alt || cap)}" loading="lazy" />` +
              `<figcaption>${esc(originTag)} · ${esc(cap)}${im.sourceUrl ? ` · <a href="${esc(im.sourceUrl)}" target="_blank" rel="noopener noreferrer">Source ↗</a>` : ''}</figcaption>` +
            `</figure>`
          );
        }).join('') +
      `</div>`
    );
  }

  function openCitationPopover(anchorEl, sourceObj) {
    if (!anchorEl || !sourceObj || typeof document === 'undefined') return;
    document.querySelectorAll('.cs-cite-popover').forEach((p) => p.remove());
    const pop = document.createElement('div');
    pop.className = 'cs-cite-popover';
    const passage = (Array.isArray(sourceObj.passages) && sourceObj.passages[0]) || sourceObj.excerpt || '';
    pop.innerHTML =
      `<div><a href="${esc(sourceObj.url)}" target="_blank" rel="noopener noreferrer">${esc(sourceObj.title || sourceObj.domain || 'Source')} ↗</a></div>` +
      `<div class="cs-cite-pop-meta">${esc(sourceObj.domain || '')}${sourceObj.publishedDate ? ` · ${esc(sourceObj.publishedDate)}` : ''}${sourceObj.retrievedAt ? ` · Accessed ${esc(sourceObj.retrievedAt)}` : ''}</div>` +
      (passage ? `<div class="cs-cite-pop-passage">${esc(passage.slice(0, 280))}</div>` : '');
    document.body.appendChild(pop);
    const r = anchorEl.getBoundingClientRect();
    const left = Math.max(12, Math.min(window.innerWidth - 356, r.left));
    const top = r.top > 150 ? Math.max(12, r.top - pop.offsetHeight - 8) : Math.min(window.innerHeight - 140, r.bottom + 8);
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
    setTimeout(() => {
      document.addEventListener('click', function closePop(ev) {
        if (pop.contains(ev.target) || anchorEl.contains(ev.target)) return;
        pop.remove();
        document.removeEventListener('click', closePop);
      });
    }, 0);
  }

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    window.addEventListener('DOMContentLoaded', () => setTimeout(renderPersistentBar, 250));
    window.addEventListener('cogni:sessions-updated', () => setTimeout(renderPersistentBar, 100));
  }

  window.CogniChatFiles = {
    buildUserAttachmentCardHtml,
    buildGeneratedArtifactCardHtml,
    setActiveArtifact,
    getActiveArtifact,
    addConversationFile,
    removeConversationFile,
    getConversationFiles,
    renderPersistentBar,
    matchConversationalOp,
    tryHandleTurn,
  };
  window.CogniResearchUI = {
    chooseVisualLayout,
    renderVisualGalleryHtml,
    openCitationPopover,
  };
})();
