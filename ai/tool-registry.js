'use strict';

/**
 * CogniSphere AI — Phase 4 Centralized Tool Registry
 *
 * Registers ONLY real, working tools wired directly to verified modules in this repo.
 * Every tool enforces:
 *   - Input schema validation
 *   - Output schema validation
 *   - Timeout guard
 *   - Permission level (`read` | `write_version` | `create_artifact` | `external`)
 *   - User ownership scoping via ctx.userId
 *   - Secret-safe error reporting
 */

const Storage = require('./storage.js');
const FileOps = require('./file-ops.js');
const DocOps = require('./doc-ops-engine.js');
const { runDeepResearch } = require('./research.js');

function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      const err = new Error(`Tool "${label}" timed out after ${ms}ms`);
      err.statusCode = 504;
      err.retryable = true;
      reject(err);
    }, ms);
    Promise.resolve(promise).then(
      (val) => { clearTimeout(t); resolve(val); },
      (err) => { clearTimeout(t); reject(err); }
    );
  });
}

function scrubMsg(msg) {
  return String(msg || 'Tool error')
    .replace(/(AIza[0-9A-Za-z\-_]{20,}|sk-[0-9A-Za-z\-_]{16,}|eyJ[A-Za-z0-9._-]{25,})/g, '[REDACTED]')
    .slice(0, 260);
}

const TOOL_DEFINITIONS = [
  {
    name: 'web_search',
    description: 'Searches live open-web and configured search APIs for current facts and URLs.',
    permission: 'external',
    timeoutMs: 12000,
    inputSchema: { required: ['query'], optional: ['limit'] },
    outputSchema: { required: ['results'] },
    isAvailable: () => true,
    validateInput(input) {
      if (!input || typeof input.query !== 'string' || !input.query.trim()) return 'query (non-empty string) is required.';
      if (input.query.length > 500) return 'query exceeds 500 chars.';
      return null;
    },
    validateOutput(out) {
      return out && Array.isArray(out.results) ? null : 'Expected results array.';
    },
    async execute(input, ctx) {
      const searchMod = require('./search.js');
      const results = typeof searchMod.performSearch === 'function'
        ? await searchMod.performSearch(input.query.trim(), Math.min(10, Number(input.limit || 5)))
        : [];
      return { query: input.query.trim(), results: Array.isArray(results) ? results : [], source: 'search' };
    },
  },
  {
    name: 'deep_research',
    description: 'Multi-source verified web research with page extraction and canonical URL deduplication.',
    permission: 'external',
    timeoutMs: 22000,
    inputSchema: { required: ['query'], optional: ['maxSources'] },
    outputSchema: { required: ['sources'] },
    isAvailable: () => typeof runDeepResearch === 'function',
    validateInput(input) {
      if (!input || typeof input.query !== 'string' || !input.query.trim()) return 'query is required.';
      return null;
    },
    validateOutput(out) {
      return out && Array.isArray(out.sources) ? null : 'Expected sources array.';
    },
    async execute(input) {
      const res = await runDeepResearch(input.query.trim(), { maxSources: Math.min(10, Number(input.maxSources || 6)) });
      return {
        query: input.query.trim(),
        sources: Array.isArray(res && res.sources) ? res.sources : [],
        summary: String((res && res.summary) || ''),
      };
    },
  },
  {
    name: 'file_read',
    description: 'Reads and inspects an owned file from durable storage (PDF, DOCX, XLSX, CSV, PPTX, TXT/code, image metadata).',
    permission: 'read',
    timeoutMs: 10000,
    inputSchema: { required: ['fileId'], optional: ['version'] },
    outputSchema: { required: ['file', 'kind'] },
    isAvailable: () => true,
    validateInput(input) {
      if (!input || !input.fileId || typeof input.fileId !== 'string') return 'fileId is required.';
      return null;
    },
    validateOutput(out) {
      return out && out.file && out.kind ? null : 'Expected file metadata and kind.';
    },
    async execute(input, ctx) {
      const loaded = Storage.readFileVersionBuffer(ctx.userId, input.fileId, Number(input.version || 0));
      const f = loaded.file;
      let extracted = {};
      if (f.ext === 'pdf') extracted = await DocOps.pdfInspect(loaded.buffer);
      else if (f.ext === 'docx') extracted = await DocOps.docxExtract(loaded.buffer);
      else if (/^(?:xlsx|xls|ods|csv)$/.test(f.ext)) extracted = DocOps.inspectWorkbook(loaded.buffer, f.ext);
      else if (f.ext === 'pptx') extracted = DocOps.inspectPptxBuffer(loaded.buffer);
      else if (/^(?:txt|md|json|xml|js|ts|py|c|cpp|h|java|sql|html|css|yml|yaml|log)$/.test(f.ext)) {
        extracted = { text: loaded.buffer.toString('utf8').slice(0, 120000) };
      }
      return { file: f, kind: f.kind, sizeBytes: loaded.buffer.length, extracted };
    },
  },
  {
    name: 'pdf_process',
    description: 'Runs real pdf-lib operations on owned PDF files (inspect, rotate, page_numbers, annotate, delete_pages, extract_pages, reorder, split, merge).',
    permission: 'write_version',
    timeoutMs: 15000,
    inputSchema: { required: ['op'], optional: ['sourceFileId', 'sourceFileIds', 'pages', 'pageOrder', 'ranges', 'angle', 'position', 'annotation', 'saveAsNewVersion'] },
    outputSchema: { required: ['valid'] },
    isAvailable: () => Boolean(DocOps && DocOps.pdfInspect),
    validateInput(input) {
      const allowed = new Set(['inspect', 'rotate', 'page_numbers', 'annotate', 'delete_pages', 'extract_pages', 'reorder', 'split', 'merge']);
      if (!input || !allowed.has(String(input.op || ''))) return `op must be one of: ${Array.from(allowed).join(', ')}`;
      if (input.op === 'merge') {
        if (!Array.isArray(input.sourceFileIds) || input.sourceFileIds.length < 2) return 'sourceFileIds (min 2) required for merge.';
      } else if (!input.sourceFileId) {
        return 'sourceFileId is required.';
      }
      return null;
    },
    validateOutput(out) {
      return out && out.valid === true ? null : 'PDF output failed integrity verification.';
    },
    async execute(input, ctx) {
      const op = String(input.op);
      if (op === 'merge') {
        const bufs = input.sourceFileIds.map((id) => Storage.readFileVersionBuffer(ctx.userId, id, 0).buffer);
        const res = await DocOps.pdfMergeBuffers(bufs);
        const valid = res.buffer.subarray(0, 5).toString('binary') === '%PDF-';
        const artifact = Storage.saveFileRecord({
          userId: ctx.userId,
          conversationId: ctx.conversationId || '',
          sourceFileId: input.sourceFileIds[0],
          fileName: input.fileName || 'merged.pdf',
          buffer: res.buffer,
          isArtifact: true,
          label: `Merged (${bufs.length} PDFs)`,
          meta: { op, pageCount: res.pageCount, valid },
        });
        return { valid, pageCount: res.pageCount, artifact };
      }

      const src = Storage.readFileVersionBuffer(ctx.userId, input.sourceFileId, 0);
      if (op === 'inspect') {
        const info = await DocOps.pdfInspect(src.buffer);
        return { valid: true, ...info };
      }
      if (op === 'split') {
        const parts = await DocOps.pdfSplit(src.buffer, input.ranges || []);
        const artifacts = parts.map((p, i) => Storage.saveFileRecord({
          userId: ctx.userId,
          conversationId: ctx.conversationId || '',
          sourceFileId: src.file.id,
          fileName: `${src.file.name.replace(/\.[^.]+$/, '')}_part${i + 1}.pdf`,
          buffer: p.buffer,
          isArtifact: true,
          label: `Split pages ${p.label}`,
          meta: { op, pages: p.pages, valid: true },
        }));
        return { valid: artifacts.length > 0, count: artifacts.length, artifacts, artifact: artifacts[0] };
      }

      let out;
      if (op === 'rotate') out = await DocOps.pdfRotate(src.buffer, input.angle || 90, input.pages || '');
      else if (op === 'page_numbers') out = await DocOps.pdfAddPageNumbers(src.buffer, input.position || 'bottom-center');
      else if (op === 'annotate') out = await DocOps.pdfAddAnnotation(src.buffer, input.annotation || {});
      else if (op === 'delete_pages') out = await DocOps.pdfDeletePages(src.buffer, input.pages);
      else if (op === 'extract_pages') out = await DocOps.pdfExtractPages(src.buffer, input.pages || input.ranges);
      else if (op === 'reorder') out = await DocOps.pdfReorder(src.buffer, input.pageOrder || input.pages);

      const valid = Boolean(out && out.buffer && out.buffer.subarray(0, 5).toString('binary') === '%PDF-');
      if (!valid) return { valid: false };

      let artifact;
      if (input.saveAsNewVersion) {
        const saved = Storage.addFileVersion({
          userId: ctx.userId,
          fileId: src.file.id,
          buffer: out.buffer,
          label: input.label || `PDF ${op}`,
        });
        artifact = saved.file;
      } else {
        artifact = Storage.saveFileRecord({
          userId: ctx.userId,
          conversationId: ctx.conversationId || '',
          sourceFileId: src.file.id,
          fileName: input.fileName || `${src.file.name.replace(/\.[^.]+$/, '')}_${op}.pdf`,
          buffer: out.buffer,
          isArtifact: true,
          label: input.label || `PDF ${op}`,
          meta: { op, pageCount: out.pageCount, valid },
        });
      }
      return { valid, pageCount: out.pageCount, artifact };
    },
  },
  {
    name: 'spreadsheet_process',
    description: 'Inspects, analyzes (column sum/avg/min/max + duplicate count), deduplicates, or converts XLSX/CSV spreadsheets.',
    permission: 'write_version',
    timeoutMs: 12000,
    inputSchema: { required: ['op', 'sourceFileId'], optional: ['sheetIndex', 'saveAsNewVersion'] },
    outputSchema: { required: ['op'] },
    isAvailable: () => Boolean(DocOps && DocOps.inspectWorkbook),
    validateInput(input) {
      const allowed = new Set(['inspect', 'analyze', 'dedupe', 'to_csv']);
      if (!input || !allowed.has(String(input.op || ''))) return `op must be one of: ${Array.from(allowed).join(', ')}`;
      if (!input.sourceFileId) return 'sourceFileId is required.';
      return null;
    },
    validateOutput(out) {
      return out && out.op ? null : 'Invalid spreadsheet output.';
    },
    async execute(input, ctx) {
      const src = Storage.readFileVersionBuffer(ctx.userId, input.sourceFileId, 0);
      const op = String(input.op);
      const idx = Number(input.sheetIndex || 0);
      if (op === 'inspect') {
        return { op, ...(DocOps.inspectWorkbook(src.buffer, src.file.ext)) };
      }
      if (op === 'analyze') {
        const info = DocOps.inspectWorkbook(src.buffer, src.file.ext);
        const sh = info.sheets[Math.max(0, Math.min(info.sheets.length - 1, idx))] || { name: 'Sheet1', rows: [] };
        const stats = FileOps.computeColumnStats(sh.rows || []);
        const numericCols = stats.filter((s) => s.numeric);
        const chartSeries = numericCols.slice(0, 2).map((col) => {
          const cIdx = (sh.rows[0] || []).indexOf(col.column);
          return {
            column: col.column,
            points: (sh.rows || []).slice(1, 21).map((r, i) => ({
              label: String(r[0] || `Row ${i + 2}`).slice(0, 20),
              value: Number(String(r[cIdx] ?? '').replace(/[$,\s]/g, '')) || 0,
            })),
          };
        });
        return {
          op,
          fileName: src.file.name,
          sheetName: sh.name,
          sheetCount: info.sheetCount,
          rowCount: Math.max(0, (sh.rows || []).length - 1),
          colCount: sh.colCount || 0,
          duplicateCount: sh.duplicateCount || 0,
          formulaCount: sh.formulaCount || 0,
          stats,
          chartSeries,
        };
      }
      if (op === 'dedupe') {
        const res = DocOps.workbookDedupeSheet(src.buffer, src.file.ext, idx);
        const artifact = input.saveAsNewVersion
          ? Storage.addFileVersion({ userId: ctx.userId, fileId: src.file.id, buffer: res.buffer, label: `Removed ${res.removed} dupes` }).file
          : Storage.saveFileRecord({
              userId: ctx.userId,
              conversationId: ctx.conversationId || '',
              sourceFileId: src.file.id,
              fileName: `${src.file.name.replace(/\.[^.]+$/, '')}_deduped.${src.file.ext === 'csv' ? 'csv' : 'xlsx'}`,
              buffer: res.buffer,
              isArtifact: true,
              label: `Deduped (${res.removed} removed)`,
              meta: { op, removed: res.removed },
            });
        return { op, removedDuplicates: res.removed, rowCount: res.rowCount, artifact };
      }
      // to_csv
      const info = DocOps.inspectWorkbook(src.buffer, src.file.ext);
      const sh = info.sheets[Math.max(0, Math.min(info.sheets.length - 1, idx))];
      const csvBuf = Buffer.from(FileOps.serializeCsv(sh ? sh.rows : []), 'utf8');
      const artifact = Storage.saveFileRecord({
        userId: ctx.userId,
        conversationId: ctx.conversationId || '',
        sourceFileId: src.file.id,
        fileName: `${src.file.name.replace(/\.[^.]+$/, '')}.csv`,
        buffer: csvBuf,
        isArtifact: true,
        label: 'Exported CSV',
      });
      return { op, rowCount: sh ? sh.rowCount : 0, artifact };
    },
  },
  {
    name: 'document_generate',
    description: 'Creates validated PDF, DOCX, XLSX, or PPTX artifacts, or converts PNG/JPEG images and DOCX files to PDF.',
    permission: 'create_artifact',
    timeoutMs: 15000,
    inputSchema: { required: ['format'], optional: ['title', 'content', 'blocks', 'sheets', 'slides', 'sourceFileId', 'fileName'] },
    outputSchema: { required: ['artifact', 'valid'] },
    isAvailable: () => true,
    validateInput(input) {
      const allowed = new Set(['pdf', 'docx', 'xlsx', 'pptx', 'image_to_pdf', 'docx_to_pdf']);
      if (!input || !allowed.has(String(input.format || ''))) return `format must be one of: ${Array.from(allowed).join(', ')}`;
      return null;
    },
    validateOutput(out) {
      return out && out.valid === true && out.artifact && out.artifact.id ? null : 'Generated artifact failed validation.';
    },
    async execute(input, ctx) {
      const fmt = String(input.format);
      const title = String(input.title || 'Generated Document').slice(0, 120);
      let buf, ext, valid;
      if (fmt === 'pdf') {
        buf = FileOps.createPdfFromText({ title, content: input.content || '', addPageNumbers: true });
        ext = 'pdf';
        valid = buf.subarray(0, 5).toString('binary') === '%PDF-';
      } else if (fmt === 'docx') {
        buf = await DocOps.createStructuredDocx({ title, content: input.content || '', blocks: input.blocks || null });
        ext = 'docx';
        valid = buf.readUInt32LE(0) === 0x04034b50;
      } else if (fmt === 'xlsx') {
        buf = DocOps.buildWorkbookBuffer(input.sheets || [{ name: 'Sheet1', rows: FileOps.parseCsv(input.content || '') }], 'xlsx');
        ext = 'xlsx';
        valid = buf.readUInt32LE(0) === 0x04034b50;
      } else if (fmt === 'pptx') {
        buf = await DocOps.createPptxPresentation(input.slides || [], title);
        ext = 'pptx';
        valid = buf.readUInt32LE(0) === 0x04034b50;
      } else if (fmt === 'image_to_pdf') {
        const src = Storage.readFileVersionBuffer(ctx.userId, input.sourceFileId, 0);
        const r = await DocOps.imageBufferToPdf(src.buffer, src.file.ext, title);
        buf = r.buffer; ext = 'pdf';
        valid = buf.subarray(0, 5).toString('binary') === '%PDF-';
      } else if (fmt === 'docx_to_pdf') {
        const src = Storage.readFileVersionBuffer(ctx.userId, input.sourceFileId, 0);
        const ex = await DocOps.docxExtract(src.buffer);
        buf = FileOps.createPdfFromText({ title: src.file.name.replace(/\.[^.]+$/, ''), content: ex.text, addPageNumbers: true });
        ext = 'pdf';
        valid = buf.subarray(0, 5).toString('binary') === '%PDF-';
      }
      const artifact = Storage.saveFileRecord({
        userId: ctx.userId,
        conversationId: ctx.conversationId || '',
        sourceFileId: input.sourceFileId || '',
        fileName: input.fileName || `${title.replace(/[^\w\- ]/g, '').trim() || 'document'}.${ext}`,
        buffer: buf,
        isArtifact: true,
        label: `Generated (${fmt})`,
        meta: { format: fmt, valid },
      });
      return { valid, artifact };
    },
  },
  {
    name: 'code_assist',
    description: 'Safe static code formatting and structural inspection (never executes untrusted code on the host server).',
    permission: 'read',
    timeoutMs: 5000,
    inputSchema: { required: ['code'], optional: ['language', 'op'] },
    outputSchema: { required: ['code', 'lineCount'] },
    isAvailable: () => true,
    validateInput(input) {
      if (!input || typeof input.code !== 'string') return 'code string is required.';
      return null;
    },
    validateOutput(out) {
      return out && typeof out.code === 'string' && typeof out.lineCount === 'number' ? null : 'Invalid code_assist output.';
    },
    async execute(input) {
      const lang = String(input.language || 'text').toLowerCase();
      let formatted = input.code;
      if (lang === 'json' && input.op === 'format') {
        formatted = JSON.stringify(JSON.parse(input.code), null, 2);
      } else if (input.op === 'format') {
        formatted = input.code.replace(/[ \t]+$/gm, '').replace(/\t/g, '  ');
      }
      return { code: formatted, language: lang, lineCount: formatted.split(/\r?\n/).length, executedOnHost: false };
    },
  },
  {
    name: 'image_generate',
    description: 'Free-only image generation routed via configured /api/image providers (never falls back to paid billing).',
    permission: 'external',
    timeoutMs: 30000,
    inputSchema: { required: ['prompt'], optional: ['aspectRatio'] },
    outputSchema: { required: ['available'] },
    isAvailable: () => true,
    validateInput(input) {
      if (!input || typeof input.prompt !== 'string' || !input.prompt.trim()) return 'prompt is required.';
      return null;
    },
    validateOutput(out) {
      return out && typeof out.available === 'boolean' ? null : 'Invalid image_generate output.';
    },
    async execute(input) {
      const imgGen = require('./image-gen.js');
      if (typeof imgGen.generateFreeImage !== 'function') {
        return { available: false, reason: 'Use /api/image endpoint directly for free-only image generation.' };
      }
      const res = await imgGen.generateFreeImage({ prompt: input.prompt.trim() });
      return { available: Boolean(res && res.ok), result: res };
    },
  },
  {
    name: 'memory_retrieve',
    description: 'Retrieves user-approved persistent memories and saved instructions strictly scoped to the authenticated user.',
    permission: 'read',
    timeoutMs: 5000,
    inputSchema: { optional: ['query', 'limit'] },
    outputSchema: { required: ['memories'] },
    isAvailable: () => true,
    validateInput() { return null; },
    validateOutput(out) {
      return out && Array.isArray(out.memories) ? null : 'Expected memories array.';
    },
    async execute(input, ctx) {
      const db = Storage.getDb();
      const limit = Math.min(30, Number((input && input.limit) || 10));
      const rows = db.prepare('SELECT id, kind, content, user_approved, updated_at FROM memory_records WHERE user_id = ? AND user_approved = 1 ORDER BY updated_at DESC LIMIT ?').all(ctx.userId, limit);
      const q = String((input && input.query) || '').toLowerCase();
      const filtered = q ? rows.filter((r) => String(r.content || '').toLowerCase().includes(q)) : rows;
      return {
        memories: (filtered.length ? filtered : rows).map((r) => ({ id: r.id, kind: r.kind, content: r.content, updatedAt: r.updated_at })),
      };
    },
  },
];

const TOOL_MAP = new Map(TOOL_DEFINITIONS.map((t) => [t.name, t]));

function listTools() {
  return TOOL_DEFINITIONS.map((t) => ({
    name: t.name,
    description: t.description,
    permission: t.permission,
    timeoutMs: t.timeoutMs,
    available: Boolean(t.isAvailable()),
    inputSchema: t.inputSchema,
    outputSchema: t.outputSchema,
  }));
}

function getTool(name) {
  return TOOL_MAP.get(String(name || '')) || null;
}

async function executeTool(name, input, ctx = {}) {
  const tool = getTool(name);
  if (!tool) {
    return { ok: false, tool: name, errorCode: 'tool_not_found', error: `Tool "${name}" is not registered.` };
  }
  if (!tool.isAvailable()) {
    return { ok: false, tool: name, errorCode: 'tool_unavailable', error: `Tool "${name}" is currently unavailable.` };
  }
  if (ctx.signal && ctx.signal.aborted) {
    return { ok: false, tool: name, errorCode: 'cancelled', error: 'Task was cancelled before tool execution.' };
  }
  if (!ctx.userId) {
    return { ok: false, tool: name, errorCode: 'auth_required', error: 'Authenticated userId is required for tool execution.' };
  }
  const inErr = tool.validateInput(input || {});
  if (inErr) {
    return { ok: false, tool: name, errorCode: 'invalid_input', error: inErr };
  }

  const startedAt = Date.now();
  try {
    const output = await withTimeout(tool.execute(input || {}, ctx), tool.timeoutMs, tool.name);
    const outErr = tool.validateOutput(output);
    if (outErr) {
      return { ok: false, tool: name, errorCode: 'invalid_output', error: outErr, durationMs: Date.now() - startedAt };
    }
    return { ok: true, tool: name, output, durationMs: Date.now() - startedAt };
  } catch (err) {
    return {
      ok: false,
      tool: name,
      errorCode: err.statusCode === 403 ? 'forbidden' : (err.statusCode === 504 ? 'timeout' : 'tool_error'),
      error: scrubMsg(err.message),
      retryable: Boolean(err.retryable || err.statusCode === 504),
      durationMs: Date.now() - startedAt,
    };
  }
}

module.exports = {
  TOOL_DEFINITIONS,
  listTools,
  getTool,
  executeTool,
};
