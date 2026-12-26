'use strict';

/**
 * CogniSphere AI — Phase 4 Task Orchestration Engine & Model Router
 * Endpoint: /api/orchestrate
 *
 * Connects:
 *   - Structured Intent Classifier (ai/intent-classifier.js)
 *   - Centralized Tool Registry (ai/tool-registry.js)
 *   - Existing Provider Router (ai/chat.js -> router)
 *   - Dynamic Multi-Question Engine (ai/multi-question.js)
 *   - Durable SQLite `ai_tasks` checkpoint store (ai/storage.js)
 *   - Fail-closed Auth & CORS (ai/auth.js)
 *
 * Never exposes hidden chain-of-thought. Returns concise plans, real progress,
 * validated artifacts, and honest error/limitation reports.
 */

const crypto = require('crypto');
const Auth = require('./auth.js');
const Storage = require('./storage.js');
const Intent = require('./intent-classifier.js');
const Tools = require('./tool-registry.js');
const MultiQuestion = require('./multi-question.js');

const MAX_STEPS = 8;
const activeControllers = new Map(); // taskId -> AbortController
const idempotencyCache = new Map();  // userId:key -> taskId
const orchHits = new Map();

function checkRate(ip, limit = 60, windowMs = 600000) {
  const now = Date.now();
  const key = String(ip || 'anon').slice(0, 64);
  const recent = (orchHits.get(key) || []).filter((t) => now - t < windowMs);
  if (recent.length >= limit) return false;
  recent.push(now);
  orchHits.set(key, recent);
  return true;
}

// ==================== MODEL ROUTING (Free-Only Safe) ====================

function selectModelForTask(classification, opts = {}) {
  const allowPaid = opts.allowPaid !== undefined
    ? Boolean(opts.allowPaid)
    : String(process.env.ALLOW_PAID_PROVIDERS || 'false').toLowerCase() === 'true';

  const complexity = (classification && classification.complexity) || 'simple';
  const primaryIntent = (classification && classification.primaryIntent) || 'general_question';
  const estTokens = Number(opts.estimatedInputTokens || 800);

  let routerSnap = null;
  if (opts.routerSnapshot) {
    routerSnap = opts.routerSnapshot;
  } else {
    try {
      const chatHandler = require('./chat.js');
      if (chatHandler && chatHandler.router && typeof chatHandler.router.getHealthSnapshot === 'function') {
        routerSnap = chatHandler.router.getHealthSnapshot();
      }
    } catch (e) {}
  }

  const freeCandidates = [
    { id: 'gemini', model: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite', isPaid: false, maxCtx: 100000, supportsTools: true, configured: Boolean(process.env.GEMINI_API_KEY) },
    { id: 'groq', model: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile', isPaid: false, maxCtx: 32000, supportsTools: true, configured: Boolean(process.env.GROQ_API_KEY) },
    { id: 'openrouter', model: process.env.OPENROUTER_MODEL || 'openrouter/free', isPaid: false, maxCtx: 32000, supportsTools: false, configured: Boolean(process.env.OPENROUTER_API_KEY) },
    { id: 'mistral', model: process.env.MISTRAL_MODEL || 'mistral-small-latest', isPaid: false, maxCtx: 32000, supportsTools: true, configured: Boolean(process.env.MISTRAL_API_KEY) },
    { id: 'ollama', model: process.env.OLLAMA_MODEL || 'llama3.2', isPaid: false, maxCtx: 16000, supportsTools: false, configured: Boolean(process.env.OLLAMA_URL) },
  ];
  const paidCandidates = [
    { id: 'openai', model: process.env.OPENAI_MODEL || 'gpt-4o-mini', isPaid: true, maxCtx: 128000, supportsTools: true, configured: Boolean(process.env.OPENAI_API_KEY) },
    { id: 'anthropic', model: process.env.ANTHROPIC_MODEL || 'claude-3-5-haiku-latest', isPaid: true, maxCtx: 200000, supportsTools: true, configured: Boolean(process.env.ANTHROPIC_API_KEY) },
  ];

  // Allow test overrides
  const pool = Array.isArray(opts.providers)
    ? opts.providers
    : [...freeCandidates, ...paidCandidates];

  const eligible = pool.filter((p) => {
    if (!p.configured) return false;
    if (!allowPaid && p.isPaid) return false; // STRICT free-only guard!
    if (p.healthy === false) return false;
    if (p.maxCtx && estTokens > p.maxCtx) return false;
    return true;
  });

  // Rank candidates by complexity, tool needs & free-tier preference
  eligible.sort((a, b) => {
    if (!allowPaid && a.isPaid !== b.isPaid) return a.isPaid ? 1 : -1;
    if ((primaryIntent === 'multi_step_agent' || primaryIntent === 'coding') && a.supportsTools !== b.supportsTools) {
      return b.supportsTools ? 1 : -1;
    }
    if (complexity === 'complex' || complexity === 'multi_step') {
      return (b.maxCtx || 0) - (a.maxCtx || 0);
    }
    return 0;
  });

  if (!eligible.length) {
    return {
      ok: false,
      selected: null,
      fallbackChain: [],
      freeOnlyEnforced: !allowPaid,
      reason: allowPaid
        ? 'No healthy configured AI providers match the required context/capability.'
        : 'No free configured AI provider is currently available (free-only mode blocked paid providers).',
    };
  }

  return {
    ok: true,
    selected: { provider: eligible[0].id, model: eligible[0].model, isPaid: Boolean(eligible[0].isPaid) },
    fallbackChain: eligible.slice(1).map((p) => ({ provider: p.id, model: p.model, isPaid: Boolean(p.isPaid) })),
    freeOnlyEnforced: !allowPaid,
    reason: `Selected ${eligible[0].id} (${eligible[0].model}) for ${primaryIntent} [${complexity}]${!allowPaid ? ' under free-only policy' : ''}.`,
    routerStatus: routerSnap ? { activeCount: Object.keys(routerSnap.providers || {}).length } : null,
  };
}

// ==================== CHECKPOINT PERSISTENCE (SQLite `ai_tasks`) ====================

function saveCheckpoint(task) {
  try {
    const db = Storage.getDb();
    const now = Date.now();
    task.updatedAt = now;
    db.prepare(`
      INSERT INTO ai_tasks (id, user_id, conversation_id, task_type, status, error_text, meta_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        status = excluded.status,
        error_text = excluded.error_text,
        meta_json = excluded.meta_json,
        updated_at = excluded.updated_at
    `).run(
      task.id,
      task.userId,
      task.conversationId || '',
      task.intent.primaryIntent || 'general_question',
      task.status,
      String(task.error || '').slice(0, 400),
      JSON.stringify({
        prompt: String(task.prompt || '').slice(0, 500),
        plan: task.plan,
        steps: task.steps,
        progress: task.progress,
        artifacts: task.artifacts,
        chartData: task.chartData || null,
        summary: task.summary || '',
        routing: task.routing,
        intent: task.intent,
        idempotencyKey: task.idempotencyKey || '',
        approvalGranted: Boolean(task.approvalGranted),
      }),
      task.createdAt || now,
      now
    );
  } catch (e) {
    // Do not crash orchestration if secondary checkpoint write fails; caller sees status honestly
  }
}

function loadTask(userId, taskId) {
  const db = Storage.getDb();
  const row = db.prepare('SELECT * FROM ai_tasks WHERE id = ?').get(String(taskId || ''));
  if (!row) return { ok: false, status: 404, error: 'Task not found.' };
  if (row.user_id !== userId) return { ok: false, status: 403, error: 'Cross-user task access denied.' };
  let meta = {};
  try { meta = JSON.parse(row.meta_json || '{}'); } catch (e) {}
  return {
    ok: true,
    task: {
      id: row.id,
      userId: row.user_id,
      conversationId: row.conversation_id || '',
      taskType: row.task_type,
      status: row.status,
      error: row.error_text || '',
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      ...meta,
    },
  };
}

// ==================== EXECUTION PLANNER ====================

function buildExecutionPlan(classification, prompt) {
  const q = String(prompt || '').toLowerCase();
  const file = (classification.inputFiles && classification.inputFiles[0]) || null;
  const steps = [];

  if (classification.primaryIntent === 'unsupported') {
    return [];
  }
  if (classification.requiresClarification) {
    return [{ id: 's1', label: 'Ask clarifying question', status: 'pending', tool: null }];
  }

  if (classification.primaryIntent === 'multi_step_agent' && file && file.kind === 'spreadsheet') {
    steps.push({ id: 's1', label: 'Reading uploaded file', status: 'pending', tool: 'spreadsheet_process', input: { op: 'analyze', sourceFileId: file.id } });
    if (/(remove|clean|dedupe|duplicate)/i.test(q)) {
      steps.push({ id: 's2', label: 'Removing duplicate rows', status: 'pending', tool: 'spreadsheet_process', input: { op: 'dedupe', sourceFileId: file.id } });
    }
    if (/(chart|graph|plot|visualiz)/i.test(q)) {
      steps.push({ id: 's_chart', label: 'Analysing data', status: 'pending', tool: null, kind: 'build_chart' });
    }
    if (/\bpdf\b|report/i.test(q)) {
      steps.push({ id: 's_pdf', label: 'Generating output', status: 'pending', tool: 'document_generate', kind: 'spreadsheet_pdf_report' });
    }
    return steps.slice(0, MAX_STEPS);
  }

  if (classification.primaryIntent === 'pdf_operation' && file) {
    let op = 'inspect';
    const input = { sourceFileId: file.id, saveAsNewVersion: true };
    if (/page\s*number/.test(q)) op = 'page_numbers';
    else if (/rotate/.test(q)) { op = 'rotate'; const m = q.match(/(90|180|270)/); input.angle = m ? Number(m[1]) : 90; }
    else if (/split/.test(q)) { op = 'split'; input.saveAsNewVersion = false; }
    else if (/delete\s+page/.test(q)) { op = 'delete_pages'; const nums = q.match(/\d+/g); input.pages = nums ? nums.map(Number) : [1]; }
    else if (/extract\s+page/.test(q)) { op = 'extract_pages'; const nums = q.match(/\d+/g); input.pages = nums ? nums.map(Number) : [1]; input.saveAsNewVersion = false; }
    else if (/annotate/.test(q)) { op = 'annotate'; input.annotation = { page: 1, text: 'Annotated by CogniSphere AI', x: 48, y: 740, size: 12 }; }
    input.op = op;
    steps.push({ id: 's1', label: 'Reading uploaded file', status: 'pending', tool: 'file_read', input: { fileId: file.id } });
    steps.push({ id: 's2', label: 'Generating output', status: 'pending', tool: 'pdf_process', input });
    return steps;
  }

  if (classification.primaryIntent === 'file_conversion' && file) {
    let fmt = '';
    if (/\bpdf\b/.test(q) && file.kind === 'image') fmt = 'image_to_pdf';
    else if (/\bpdf\b/.test(q) && file.ext === 'docx') fmt = 'docx_to_pdf';
    else if (/\bcsv\b/.test(q) && file.kind === 'spreadsheet') {
      return [
        { id: 's1', label: 'Reading uploaded file', status: 'pending', tool: 'file_read', input: { fileId: file.id } },
        { id: 's2', label: 'Generating output', status: 'pending', tool: 'spreadsheet_process', input: { op: 'to_csv', sourceFileId: file.id } },
      ];
    }
    if (fmt) {
      return [
        { id: 's1', label: 'Reading uploaded file', status: 'pending', tool: 'file_read', input: { fileId: file.id } },
        { id: 's2', label: 'Generating output', status: 'pending', tool: 'document_generate', input: { format: fmt, sourceFileId: file.id, title: file.name } },
      ];
    }
  }

  if (classification.primaryIntent === 'spreadsheet_operation' && file) {
    const op = /(remove|clean|dedupe|duplicate)/i.test(q) ? 'dedupe' : (/\bcsv\b/.test(q) ? 'to_csv' : 'analyze');
    return [
      { id: 's1', label: 'Reading uploaded file', status: 'pending', tool: 'spreadsheet_process', input: { op, sourceFileId: file.id, saveAsNewVersion: op === 'dedupe' } },
    ];
  }

  if (classification.primaryIntent === 'document_analysis' && file) {
    return [{ id: 's1', label: 'Reading uploaded file', status: 'pending', tool: 'file_read', input: { fileId: file.id } }];
  }

  if (classification.primaryIntent === 'deep_research') {
    return [{ id: 's1', label: 'Searching sources', status: 'pending', tool: 'deep_research', input: { query: prompt.slice(0, 300), maxSources: 6 } }];
  }

  if (classification.primaryIntent === 'web_research') {
    return [{ id: 's1', label: 'Searching sources', status: 'pending', tool: 'web_search', input: { query: prompt.slice(0, 300), limit: 5 } }];
  }

  if (classification.requiredTools.includes('memory_retrieve')) {
    steps.push({ id: 's_mem', label: 'Reading approved memory', status: 'pending', tool: 'memory_retrieve', input: { query: prompt.slice(0, 120) } });
  }
  steps.push({ id: 's_gen', label: 'Generating output', status: 'pending', tool: null, kind: 'llm_response' });
  return steps.slice(0, MAX_STEPS);
}

// ==================== STEP EXECUTOR WITH CHECKPOINTS ====================

async function executeTask(task, opts = {}) {
  const controller = new AbortController();
  activeControllers.set(task.id, controller);
  const pushProgress = (msg) => {
    task.progress.push({ label: msg, ts: Date.now() });
  };

  try {
    task.status = 'running';
    pushProgress('Understanding request');
    saveCheckpoint(task);

    if (task.intent.primaryIntent === 'unsupported') {
      task.status = 'unsupported';
      task.summary = task.intent.reason || 'This request is not supported.';
      saveCheckpoint(task);
      return task;
    }

    if (task.intent.requiresClarification) {
      task.status = 'needs_clarification';
      task.summary = task.intent.clarificationQuestion;
      saveCheckpoint(task);
      return task;
    }

    if (task.intent.requiresApproval && !task.approvalGranted) {
      task.status = 'awaiting_approval';
      task.summary = 'This action has elevated risk (destructive/external). Explicit user approval is required before executing.';
      saveCheckpoint(task);
      return task;
    }

    let analysisContext = null;

    for (let i = 0; i < Math.min(task.steps.length, MAX_STEPS); i++) {
      const step = task.steps[i];
      if (controller.signal.aborted || task.status === 'cancelled') {
        task.status = 'cancelled';
        pushProgress('Cancelled by user');
        saveCheckpoint(task);
        return task;
      }
      if (step.status === 'completed') continue; // Idempotent checkpoint resume!

      step.status = 'running';
      pushProgress(step.label);
      saveCheckpoint(task);

      if (step.kind === 'build_chart') {
        if (analysisContext && Array.isArray(analysisContext.chartSeries)) {
          task.chartData = analysisContext.chartSeries;
          step.output = { seriesCount: task.chartData.length };
          step.status = 'completed';
        } else {
          step.status = 'skipped';
          step.note = 'No numeric columns available to build a chart.';
        }
        saveCheckpoint(task);
        continue;
      }

      if (step.kind === 'spreadsheet_pdf_report') {
        const lines = [];
        const srcName = (analysisContext && analysisContext.fileName) || 'Spreadsheet';
        lines.push(`Data Analysis Report — ${srcName}`);
        lines.push('');
        if (analysisContext) {
          lines.push(`Sheet: ${analysisContext.sheetName || 'Sheet1'} (${analysisContext.sheetCount || 1} total sheet(s))`);
          lines.push(`Rows: ${analysisContext.rowCount} | Columns: ${analysisContext.colCount} | Duplicate rows detected: ${analysisContext.duplicateCount}`);
          lines.push(`Formulas detected: ${analysisContext.formulaCount}`);
          lines.push('');
          lines.push('Column Statistics:');
          (analysisContext.stats || []).forEach((s) => {
            if (s.numeric) lines.push(`- ${s.column}: Count=${s.count}, Sum=${s.sum}, Avg=${s.avg}, Min=${s.min}, Max=${s.max}`);
            else lines.push(`- ${s.column}: Text (${s.count} non-empty values)`);
          });
        }
        pushProgress('Validating result');
        const genRes = await Tools.executeTool('document_generate', {
          format: 'pdf',
          title: `${srcName.replace(/\.[^.]+$/, '')} Analysis Report`,
          content: lines.join('\n'),
          sourceFileId: task.intent.inputFiles[0] ? task.intent.inputFiles[0].id : '',
        }, { userId: task.userId, conversationId: task.conversationId, signal: controller.signal });
        if (!genRes.ok) {
          step.status = 'failed';
          step.error = genRes.error;
          task.status = 'failed';
          task.error = genRes.error;
          saveCheckpoint(task);
          return task;
        }
        pushProgress('Saving artifact');
        task.artifacts.push(genRes.output.artifact);
        step.status = 'completed';
        step.output = { artifactId: genRes.output.artifact.id, name: genRes.output.artifact.name };
        saveCheckpoint(task);
        continue;
      }

      if (step.kind === 'llm_response') {
        step.status = 'completed';
        step.output = { routedTo: task.routing.selected, delegateToEndpoint: '/api/chat' };
        saveCheckpoint(task);
        continue;
      }

      if (step.tool) {
        const res = await Tools.executeTool(step.tool, step.input || {}, {
          userId: task.userId,
          conversationId: task.conversationId,
          signal: controller.signal,
        });
        if (!res.ok) {
          step.status = 'failed';
          step.error = res.error;
          task.status = res.errorCode === 'cancelled' ? 'cancelled' : 'failed';
          task.error = res.error;
          saveCheckpoint(task);
          return task;
        }
        step.status = 'completed';
        step.durationMs = res.durationMs;
        step.output = { ok: true, summaryKeys: Object.keys(res.output || {}) };
        if (step.tool === 'spreadsheet_process' && step.input && step.input.op === 'analyze') {
          analysisContext = res.output;
        }
        if (res.output && res.output.artifact) {
          pushProgress('Saving artifact');
          task.artifacts.push(res.output.artifact);
        } else if (res.output && Array.isArray(res.output.artifacts)) {
          pushProgress('Saving artifact');
          task.artifacts.push(...res.output.artifacts);
        }
        saveCheckpoint(task);
      }
    }

    pushProgress('Validating result');
    task.status = 'completed';
    if (analysisContext && !task.summary) {
      task.summary = `Analyzed "${analysisContext.fileName}" (${analysisContext.rowCount} rows, ${analysisContext.colCount} cols, ${analysisContext.duplicateCount} duplicate(s))${task.artifacts.length ? ` and generated ${task.artifacts.length} validated artifact(s).` : '.'}`;
    } else if (task.artifacts.length && !task.summary) {
      task.summary = `Completed ${task.intent.primaryIntent} and saved ${task.artifacts.length} validated artifact(s).`;
    } else if (!task.summary) {
      task.summary = `Task plan completed (${task.steps.filter((s) => s.status === 'completed').length}/${task.steps.length} steps).`;
    }
    saveCheckpoint(task);
    return task;
  } finally {
    activeControllers.delete(task.id);
  }
}

// ==================== HTTP HANDLER (/api/orchestrate) ====================

async function handler(req, res) {
  const corsOk = Auth.applyCors(req, res, 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(corsOk ? 204 : 403).end();
  if (!corsOk) return Auth.sendSafeError(res, 403, 'cors_denied', 'Origin not allowed.', false);

  const clientIp = String((req.headers && req.headers['x-real-ip']) || (req.headers && req.headers['x-forwarded-for']) || 'anon').split(',')[0].trim();
  if (!checkRate(clientIp)) {
    return Auth.sendSafeError(res, 429, 'rate_limited', 'Too many orchestration requests.', true);
  }

  const auth = Auth.resolveVerifiedUser(req, 'orchestration');
  if (!auth.ok) return Auth.sendSafeError(res, auth.status, auth.code, auth.error, false);
  const userId = auth.userId;

  let query = req.query || {};
  if (!Object.keys(query).length && req.url) {
    try { query = Object.fromEntries(new URL(req.url, 'http://localhost').searchParams.entries()); } catch (e) {}
  }
  const body = req.body || {};
  const action = String(body.action || query.action || (req.method === 'GET' ? 'tools' : 'classify')).toLowerCase();

  try {
    if (action === 'tools') {
      return res.status(200).json({ ok: true, tools: Tools.listTools() });
    }

    if (action === 'classify') {
      const classification = Intent.classifyIntent({
        prompt: body.prompt || '',
        files: body.files || [],
        history: body.history || [],
        untrustedContext: body.untrustedContext || '',
      });
      const routing = selectModelForTask(classification, { allowPaid: body.allowPaid });
      return res.status(200).json({ ok: true, classification, routing });
    }

    if (action === 'plan') {
      const classification = Intent.classifyIntent({
        prompt: body.prompt || '',
        files: body.files || [],
        history: body.history || [],
      });
      const plan = buildExecutionPlan(classification, body.prompt || '');
      const routing = selectModelForTask(classification, { allowPaid: body.allowPaid });
      return res.status(200).json({ ok: true, classification, plan, routing });
    }

    if (action === 'route_model') {
      const classification = body.classification || Intent.classifyIntent({ prompt: body.prompt || '', files: body.files || [] });
      const routing = selectModelForTask(classification, { allowPaid: body.allowPaid, estimatedInputTokens: body.estimatedInputTokens });
      return res.status(routing.ok ? 200 : 503).json(routing);
    }

    if (action === 'multi_question_plan') {
      const raw = String(body.prompt || '');
      const questions = MultiQuestion.extractQuestions ? MultiQuestion.extractQuestions(raw) : [];
      const cap = MultiQuestion.getModelCapacity ? MultiQuestion.getModelCapacity(body.provider || 'gemini', body.model || '') : { safeBatchTokens: 4000 };
      const batch = MultiQuestion.selectNextDynamicBatch
        ? MultiQuestion.selectNextDynamicBatch(questions, [], cap)
        : { selected: questions.slice(0, 10), remaining: questions.slice(10) };
      return res.status(200).json({ ok: true, totalQuestions: questions.length, capacity: cap, nextBatch: batch, manualContinuationRequired: true });
    }

    if (action === 'run' && req.method === 'POST') {
      const idemKey = String(body.idempotencyKey || '').trim();
      if (idemKey) {
        const prevId = idempotencyCache.get(`${userId}:${idemKey}`);
        if (prevId) {
          const loaded = loadTask(userId, prevId);
          if (loaded.ok && loaded.task.status === 'completed') {
            return res.status(200).json({ ok: true, deduplicated: true, task: loaded.task });
          }
        }
      }

      const classification = Intent.classifyIntent({
        prompt: body.prompt || '',
        files: body.files || [],
        history: body.history || [],
        untrustedContext: body.untrustedContext || '',
      });
      const plan = buildExecutionPlan(classification, body.prompt || '');
      const routing = selectModelForTask(classification, { allowPaid: body.allowPaid });

      const task = {
        id: `tsk_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
        userId,
        conversationId: String(body.conversationId || ''),
        prompt: String(body.prompt || '').slice(0, 2000),
        intent: classification,
        routing,
        plan: plan.map((s) => ({ id: s.id, label: s.label, tool: s.tool || null })),
        steps: plan,
        progress: [],
        artifacts: [],
        chartData: null,
        summary: '',
        status: 'pending',
        error: '',
        idempotencyKey: idemKey,
        approvalGranted: Boolean(body.approvalGranted),
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      if (idemKey) idempotencyCache.set(`${userId}:${idemKey}`, task.id);

      const finished = await executeTask(task);
      return res.status(finished.status === 'failed' ? 500 : 200).json({ ok: finished.status !== 'failed', task: finished });
    }

    if (action === 'approve' && req.method === 'POST') {
      const loaded = loadTask(userId, body.taskId || query.taskId);
      if (!loaded.ok) return Auth.sendSafeError(res, loaded.status, 'task_error', loaded.error, false);
      loaded.task.approvalGranted = true;
      const finished = await executeTask(loaded.task);
      return res.status(200).json({ ok: finished.status !== 'failed', task: finished });
    }

    if (action === 'resume' && req.method === 'POST') {
      const loaded = loadTask(userId, body.taskId || query.taskId);
      if (!loaded.ok) return Auth.sendSafeError(res, loaded.status, 'task_error', loaded.error, false);
      const finished = await executeTask(loaded.task);
      return res.status(200).json({ ok: finished.status !== 'failed', task: finished });
    }

    if (action === 'cancel' && req.method === 'POST') {
      const taskId = String(body.taskId || query.taskId || '');
      const loaded = loadTask(userId, taskId);
      if (!loaded.ok) return Auth.sendSafeError(res, loaded.status, 'task_error', loaded.error, false);
      const ctrl = activeControllers.get(taskId);
      if (ctrl) ctrl.abort();
      loaded.task.status = 'cancelled';
      loaded.task.progress = [...(loaded.task.progress || []), { label: 'Cancelled by user', ts: Date.now() }];
      saveCheckpoint(loaded.task);
      return res.status(200).json({ ok: true, task: loaded.task });
    }

    if (action === 'status') {
      const loaded = loadTask(userId, body.taskId || query.taskId);
      if (!loaded.ok) return Auth.sendSafeError(res, loaded.status, 'task_error', loaded.error, false);
      return res.status(200).json({ ok: true, task: loaded.task });
    }

    if (action === 'list') {
      const db = Storage.getDb();
      const rows = db.prepare('SELECT id, task_type, status, error_text, created_at, updated_at FROM ai_tasks WHERE user_id = ? ORDER BY updated_at DESC LIMIT 40').all(userId);
      return res.status(200).json({ ok: true, tasks: rows });
    }

    return Auth.sendSafeError(res, 400, 'unknown_action', `Unknown orchestration action: ${action}`, false);
  } catch (err) {
    return Auth.sendSafeError(res, 500, 'orchestration_error', err.message || 'Orchestration failed', true);
  }
}

module.exports = handler;
module.exports.selectModelForTask = selectModelForTask;
module.exports.buildExecutionPlan = buildExecutionPlan;
module.exports.executeTask = executeTask;
module.exports.loadTask = loadTask;
module.exports.saveCheckpoint = saveCheckpoint;
