/* ==========================================================================
   CogniSphere AI — Multi-Question Detector & Batch Processing Engine (v1.0)
   Works in BOTH Node.js (require) and Browser (window.CogniMultiQuestion).
   - Detects numbered, Q-prefixed, heading-grouped, and newline-separated questions
   - Preserves original question numbering (never stops at 14!)
   - Keeps sub-questions (a), b), i., bullets) attached to their parent question
   - Dynamic batch sizing (never sends 100 simultaneous requests)
   - Structured progress tracking, single-batch retry, cancel & continue support
   ========================================================================== */

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (typeof window !== 'undefined') {
    window.CogniMultiQuestion = api;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const NUMBERED_START_RE = /^\s*(?:(?:#{1,4}\s*)?(?:Q(?:uestion)?\s*)?(\d{1,4})\s*[.):\-–—]\s+)(.+)$/i;
  const SUB_ITEM_RE = /^\s+(?:[a-z]\)|[ivx]+\)|[-*•]\s+|\d{1,2}\.\d+|\(\w+\))/i;
  const HEADING_ONLY_RE = /^\s*(?:#{1,4}\s+|[A-Z][A-Za-z0-9\s&/,()-]{2,48}:\s*$)/;
  const TRAILING_META_HEADING_RE = /^\s*#{1,4}\s+(?:final\s+verification|verification|output\s+format|formatting|instructions?|rules?|requirements?|success\s+criteria|completion|expected\s+(?:behaviour|behavior|output)|notes?)\b/i;
  const QUESTION_LINE_RE = /^[^#].*\?\s*$/;

  // Meta/formatting instructions are NEVER real questions to count or answer separately
  const INSTRUCTION_NOT_QUESTION_RE = /^(?:answer\s+all|do\s+not\s+(?:skip|merge|omit|repeat|invent|fabricate|hallucinate|add|mix|use|ignore|stop|cut|force|truncate|display)|don'?t\s+(?:skip|merge|omit|repeat|invent|fabricate)|preserve\s+(?:the\s+)?(?:exact|original|all|question|number)|use\s+(?:clear|proper|clean|consistent|appropriate|markdown|separate|simple|correct)|provide\s+(?:complete|clear|proper|concise|detailed|working|correct|step)|keep\s+(?:each|every|all|answers?|formatting|responses?|the)|format\s+(?:each|every|all|answers?|the|responses?)|follow\s+(?:these|all|the)|include\s+(?:a|an|the|examples?|headings?|code|steps?|sources?)|separate\s+(?:each|questions?|answers?)|start\s+each|end\s+with|never\s+(?:skip|merge|repeat|fabricate|invent|claim|use)|ensure\s+(?:that|all|every|each)|maintain\s+(?:the|consistent|proper)|make\s+sure|note:|rules?:|instructions?:|requirements?:|expected\s+(?:output|behaviour|behavior|format)|example\s+of\s+expected|output\s+requirements?|formatting\s+rules?)\b/i;

  function isInstructionLine(body) {
    const t = String(body || '').trim();
    if (!t) return true;
    // If it explicitly ends with a question mark, treat it as a real question unless it's a rhetorical instruction
    if (/\?$/.test(t) && !/^(?:do\s+not|don'?t|never|preserve|use\s+clear|provide\s+complete)/i.test(t)) return false;
    return INSTRUCTION_NOT_QUESTION_RE.test(t);
  }

  function detectQuestionType(text) {
    const t = String(text || '').toLowerCase();
    if (/\b(calculate|compute|solve|speed|profit|loss|percentage|equation|integral|derivative|matrix|sum|average|next\s+number|probability|\d+\s*[+\-*/^%]\s*\d+)\b/.test(t)) return 'math';
    if (/\b(write\s+a\s+(?:c|c\+\+|java|python|js|javascript|typescript|sql|html|css)\b|program|code|debug|pointer|array|algorithm|linear\s+search|binary\s+search|function|loop|syntax)\b/.test(t)) return 'code';
    if (/\b(compare|\bvs\.?\b|versus|differences?\s+between|pros\s+and\s+cons|table)\b/.test(t)) return 'comparison';
    if (/\b(timeline|history\s+of|evolution\s+of|chronolog)\b/.test(t)) return 'timeline';
    if (/\b(architecture|diagram|flowchart|pipeline|rag)\b/.test(t)) return 'architecture';
    if (/\b(latest|current|recent|202[5-9]|news|research|official\s+source)\b/.test(t)) return 'research';
    return 'general';
  }

  /**
   * Parses any multi-question prompt into ordered top-level question objects.
   * Never drops questions after 14. Preserves original numbering and sub-items.
   */
  function parseQuestions(rawInput) {
    const text = String(rawInput || '').replace(/\r\n/g, '\n').trim();
    if (!text) return [];
    const lines = text.split('\n');

    // Pass 1: Look for numbered / Q-prefixed items
    const numbered = [];
    let current = null;
    let currentHeading = '';
    let inTrailingMeta = false;
    for (const line of lines) {
      if (TRAILING_META_HEADING_RE.test(line)) {
        if (current) { numbered.push(current); current = null; }
        inTrailingMeta = true;
        continue;
      }
      const m = line.match(NUMBERED_START_RE);
      // Treat as a NEW top-level question ONLY if it's unindented (or minimal indent) and not a sub-item
      const isIndentedSub = /^\s{2,}/.test(line) && current !== null;
      if (m && !isIndentedSub) {
        inTrailingMeta = false;
        const num = Number(m[1]);
        const body = String(m[2] || '').trim();
        if (Number.isFinite(num) && num >= 1 && body.length >= 2) {
          if (isInstructionLine(body)) {
            if (current) { numbered.push(current); current = null; }
            continue;
          }
          if (current) numbered.push(current);
          current = {
            index: numbered.length,
            number: num,
            label: `Question ${num}`,
            heading: currentHeading,
            text: body,
            type: detectQuestionType(body),
          };
          continue;
        }
      }
      if (inTrailingMeta) continue;
      if (current) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        // Never attach meta/formatting instructions into the previous question text
        const bulletStripped = trimmed.replace(/^[-*•]\s+/, '').trim();
        if (isInstructionLine(bulletStripped)) {
          numbered.push(current);
          current = null;
          continue;
        }
        // Stop attaching trailing unrelated lines after numbered list ends if it's a pure section heading
        if (HEADING_ONLY_RE.test(line) && !SUB_ITEM_RE.test(line) && !/\?$/.test(trimmed)) {
          currentHeading = trimmed.replace(/^#{1,4}\s+/, '').replace(/:$/, '').trim();
          continue;
        }
        current.text += `\n${trimmed}`;
        if (current.type === 'general') current.type = detectQuestionType(current.text);
      } else if (HEADING_ONLY_RE.test(line) && !/\?$/.test(line.trim())) {
        currentHeading = line.trim().replace(/^#{1,4}\s+/, '').replace(/:$/, '').trim();
      }
    }
    if (current) numbered.push(current);

    if (numbered.length >= 2) {
      // Deduplicate accidental exact-number restarts inside sub-sections by keeping sequential unique keys
      return numbered.map((q, idx) => ({
        ...q,
        key: `q_${idx}_${q.number}`,
        index: idx,
      }));
    }

    // Pass 2: Unnumbered newline/paragraph-separated questions ending with "?"
    const qLines = [];
    for (const rawLine of lines) {
      const tr = rawLine.trim();
      if (!tr || tr.length < 5) continue;
      if (HEADING_ONLY_RE.test(tr) && !/\?$/.test(tr)) continue;
      if (QUESTION_LINE_RE.test(tr)) {
        const num = qLines.length + 1;
        qLines.push({
          key: `q_${qLines.length}_${num}`,
          index: qLines.length,
          number: num,
          label: `Question ${num}`,
          heading: '',
          text: tr,
          type: detectQuestionType(tr),
        });
      }
    }
    if (qLines.length >= 2) return qLines;

    return [];
  }

  /**
   * Returns true when a prompt should enter multi-question QA mode (and NEVER DOM Perform).
   */
  function isMultiQuestionPrompt(rawInput) {
    const qs = parseQuestions(rawInput);
    if (qs.length < 2) return false;
    // Never confuse a single short URL instruction with a multi-question list
    const hasExplicitHttp = /https?:\/\//i.test(String(rawInput || ''));
    if (hasExplicitHttp && qs.length <= 2) return false;
    return true;
  }

  /**
   * Dynamic batch sizing based on question complexity and token/timeout limits.
   * Zero hardcoded cap of 14.
   */
  function computeBatchSize(questions, opts = {}) {
    if (typeof opts.batchSize === 'number' && opts.batchSize >= 1) {
      return Math.min(20, Math.floor(opts.batchSize));
    }
    const list = Array.isArray(questions) ? questions : [];
    const total = list.length;
    if (total <= 5) return Math.max(1, total);
    const heavyCount = list.filter((q) => q.type === 'code' || q.type === 'architecture' || q.type === 'comparison' || q.type === 'research' || String(q.text || '').length > 140).length;
    const heavyRatio = heavyCount / Math.max(1, total);
    const wantsLong = Boolean(opts.longAnswers);
    if (wantsLong || heavyRatio >= 0.5) return 5;
    if (heavyRatio >= 0.25) return 7;
    return 10;
  }

  function createBatches(questions, opts = {}) {
    const list = Array.isArray(questions) ? questions : [];
    const batchSize = computeBatchSize(list, opts);
    const batches = [];
    for (let i = 0; i < list.length; i += batchSize) {
      batches.push({
        batchIndex: batches.length,
        startNum: list[i].number,
        endNum: list[Math.min(i + batchSize, list.length) - 1].number,
        questions: list.slice(i, i + batchSize),
      });
    }
    return batches;
  }

  /**
   * Builds a tightly scoped prompt for a single batch so answers stay strictly aligned,
   * never mix between questions, and preserve exact numbering + formatting.
   */
  function buildBatchPrompt(batch, totalCount, opts = {}) {
    const detail = opts.longAnswers ? 'detailed, complete' : 'clear, accurate, concise-yet-complete';
    const header =
      `Answer EVERY question in this batch (${batch.questions.length} of ${totalCount} total questions). ` +
      `Give ${detail} answers strictly matching each question's topic.\n\n` +
      `Formatting rules (MANDATORY):\n` +
      `- Start each answer with exactly: \`### Question <number>\`\n` +
      `- Immediately include: \`**User question:** <exact question>\`\n` +
      `- Then: \`**Answer:** ...\` using the best format (math steps+units, fenced code+\`\`\`output, comparison table, timeline bullets, or mermaid diagram when helpful).\n` +
      `- Separate questions with \`---\`.\n` +
      `- Do NOT skip, merge, summarize, or repeat any question. Do NOT add unrelated topics.\n\n` +
      `Questions to answer:\n`;
    const body = batch.questions.map((q) => `${q.number}. ${q.text}`).join('\n');
    return `${header}${body}`;
  }

  /**
   * Splits a batch response markdown back into per-question answers keyed by question number.
   */
  function parseBatchResponse(responseText, batchQuestions) {
    const raw = String(responseText || '').replace(/\r\n/g, '\n').trim();
    const mapped = new Map();
    if (!raw || !Array.isArray(batchQuestions) || !batchQuestions.length) return mapped;

    const sectionRe = /^#{2,4}\s*Question\s+(\d{1,4})\b[^\n]*$/gim;
    const marks = [];
    let m;
    while ((m = sectionRe.exec(raw)) !== null) {
      marks.push({ num: Number(m[1]), start: m.index, endHead: m.index + m[0].length });
    }

    if (marks.length > 0) {
      for (let i = 0; i < marks.length; i++) {
        const nextStart = i + 1 < marks.length ? marks[i + 1].start : raw.length;
        const body = raw.slice(marks[i].endHead, nextStart).replace(/\n---\s*$/, '').trim();
        const matchQ = batchQuestions.find((q) => q.number === marks[i].num);
        if (matchQ && body && !mapped.has(matchQ.key)) {
          mapped.set(matchQ.key, body);
        }
      }
    }

    // Fallback when model uses "**1.**" or "1." style without "### Question N"
    if (mapped.size === 0 && batchQuestions.length === 1) {
      mapped.set(batchQuestions[0].key, raw);
    }

    return mapped;
  }

  function createProgressTracker(requestId, questions) {
    const list = Array.isArray(questions) ? questions : [];
    const answers = new Map(); // q.key -> { number, text, answer, provider, model }
    const failed = new Set();  // q.key
    return {
      requestId: String(requestId || `mq_${Date.now()}`),
      total: list.length,
      questions: list,
      answers,
      failed,
      currentBatch: 0,
      cancelled: false,
      markAnswered(q, answerMd, meta = {}) {
        if (!q || !answerMd) return;
        failed.delete(q.key);
        answers.set(q.key, {
          number: q.number,
          text: q.text,
          answer: String(answerMd).trim(),
          provider: meta.provider || '',
          model: meta.model || '',
        });
      },
      markFailed(q) {
        if (!q || answers.has(q.key)) return;
        failed.add(q.key);
      },
      getPendingQuestions() {
        return list.filter((q) => !answers.has(q.key));
      },
      getSummary() {
        const answered = answers.size;
        const failedCount = Array.from(failed).filter((k) => !answers.has(k)).length;
        const pending = Math.max(0, list.length - answered - failedCount);
        const pct = list.length ? Math.round((answered / list.length) * 100) : 0;
        return {
          requestId: this.requestId,
          detected: list.length,
          answered,
          failed: failedCount,
          pending,
          completionPct: pct,
          cancelled: this.cancelled,
          isComplete: answered === list.length && failedCount === 0,
        };
      },
      toMarkdown() {
        const blocks = [];
        for (const q of list) {
          if (answers.has(q.key)) {
            const rec = answers.get(q.key);
            const cleanBody = rec.answer.replace(/^\*\*User question:\*\*[^\n]*\n*/i, '').trim();
            blocks.push(`### Question ${q.number}\n\n**User question:** ${q.text}\n\n${cleanBody.startsWith('**Answer:**') ? cleanBody : `**Answer:** ${cleanBody}`}`);
          } else if (failed.has(q.key)) {
            blocks.push(`### Question ${q.number}\n\n**User question:** ${q.text}\n\n**Status:** Failed to generate — click **Retry Failed** to answer this question.`);
          }
        }
        const sum = this.getSummary();
        blocks.push(
          `\n**Completion Summary**\n` +
          `- Questions detected: **${sum.detected}**\n` +
          `- Questions answered: **${sum.answered}**\n` +
          `- Questions failed: **${sum.failed}**\n` +
          `- Completion: **${sum.completionPct}%**`
        );
        return blocks.join('\n\n---\n\n');
      },
    };
  }

  /**
   * Separates meta/formatting instructions from real questions/tasks cleanly.
   * Instructions guide the model's answer style — they are NEVER counted as questions.
   */
  function extractInstructionsAndQuestions(rawInput) {
    const text = String(rawInput || '').replace(/\r\n/g, '\n').trim();
    const instructions = [];
    if (text) {
      for (const rawLine of text.split('\n')) {
        const cleaned = rawLine
          .replace(/^\s*(?:[-*•]|(?:\d{1,4})[.):\-–—])\s+/, '')
          .trim();
        if (!cleaned || cleaned.length < 4) continue;
        if (isInstructionLine(cleaned)) {
          instructions.push(cleaned);
        }
      }
    }
    const questions = parseQuestions(rawInput);
    return { instructions: Array.from(new Set(instructions)), questions };
  }

  /**
   * Estimates token count from text (fast, deterministic heuristic for English/code/math).
   */
  function estimateTokens(text) {
    const s = String(text || '');
    if (!s) return 0;
    const words = s.trim().split(/\s+/).filter(Boolean).length;
    return Math.max(1, Math.ceil(words * 1.25 + s.length * 0.08));
  }

  /**
   * Real provider output-token & context-window capacity metadata.
   */
  const PROVIDER_CAPACITY_MAP = {
    gemini: { maxOutputTokens: 8192, contextWindow: 1000000 },
    openai: { maxOutputTokens: 8192, contextWindow: 128000 },
    anthropic: { maxOutputTokens: 8192, contextWindow: 200000 },
    groq: { maxOutputTokens: 4096, contextWindow: 32768 },
    openrouter: { maxOutputTokens: 4096, contextWindow: 32768 },
    ollama: { maxOutputTokens: 4096, contextWindow: 16384 },
    default: { maxOutputTokens: 4096, contextWindow: 16384 },
  };

  function getModelCapacity(providerId, modelName) {
    const key = String(providerId || '').toLowerCase();
    const base = PROVIDER_CAPACITY_MAP[key] || PROVIDER_CAPACITY_MAP.default;
    const m = String(modelName || '').toLowerCase();
    let maxOutputTokens = base.maxOutputTokens;
    let contextWindow = base.contextWindow;
    if (key === 'openai' && /\bgpt-3\.5\b/.test(m)) { maxOutputTokens = 4096; contextWindow = 16385; }
    if (key === 'gemini' && /pro/.test(m)) contextWindow = 2000000;
    return {
      provider: key || 'default',
      model: String(modelName || ''),
      maxOutputTokens,
      contextWindow,
    };
  }

  /**
   * Estimates expected output tokens for ONE question based on actual complexity,
   * question type, length, and requested detail level.
   */
  function estimateQuestionAnswerTokens(question, opts = {}) {
    const qText = typeof question === 'string' ? question : String((question && question.text) || '');
    const qType = (question && question.type) || detectQuestionType(qText);
    const low = qText.toLowerCase();
    const globalInstructions = Array.isArray(opts.instructions) ? opts.instructions.join(' ').toLowerCase() : '';
    const wantsBrief = /\b(brief|short|one[\s-]line|concise|simple|quick|1[\s-]mark|2[\s-]mark|define\b)\b/.test(low) || /\b(concise|brief|short answers?)\b/.test(globalInstructions);
    const wantsDetail = Boolean(opts.longAnswers) || /\b(detailed|comprehensive|in[\s-]detail|step[\s-]by[\s-]step|complete|full\s+program|with\s+example|line[\s-]by[\s-]line|5[\s-]mark|10[\s-]mark|explain\s+thoroughly|essay)\b/.test(low) || /\b(detailed|comprehensive|in[\s-]detail|complete code)\b/.test(globalInstructions);

    let est = 240;
    if (qType === 'code') est = 620;
    else if (qType === 'architecture') est = 720;
    else if (qType === 'research') est = 580;
    else if (qType === 'comparison') est = 460;
    else if (qType === 'timeline') est = 420;
    else if (qType === 'math') est = 290;
    else if (/^(?:what\s+is|who\s+is|when\s+was|where\s+is|name\s+|list\s+|define\s+|state\s+|give\s+the\s+(?:formula|full\s+form))\b/.test(low) && qText.length < 95) {
      est = 140;
    }

    const lineCount = qText.split('\n').filter(Boolean).length;
    if (lineCount > 1) est += (lineCount - 1) * 110;
    if (qText.length > 160) est += Math.min(350, Math.round((qText.length - 160) * 0.8));

    if (wantsBrief && qType !== 'code' && qType !== 'architecture') est = Math.round(est * 0.65);
    if (wantsDetail) est = Math.round(est * 1.4);

    return Math.max(90, Math.min(1800, est)) + 30;
  }

  /**
   * Dynamically selects as many unanswered questions as can safely fit inside ONE generation
   * using real output-token capacity, context-window headroom, and per-question complexity.
   * ZERO hardcoded cap of 10, 20, or 30!
   */
  function selectNextDynamicBatch(pendingQuestions, opts = {}) {
    const list = Array.isArray(pendingQuestions) ? pendingQuestions : [];
    const cap = getModelCapacity(opts.provider, opts.model);
    const maxOutputTokens = typeof opts.maxOutputTokens === 'number' && opts.maxOutputTokens >= 256
      ? opts.maxOutputTokens
      : cap.maxOutputTokens;
    const contextWindow = typeof opts.contextWindow === 'number' && opts.contextWindow >= 1024
      ? opts.contextWindow
      : cap.contextWindow;
    const safetyRatio = typeof opts.safetyRatio === 'number' && opts.safetyRatio > 0.3 && opts.safetyRatio <= 0.9
      ? opts.safetyRatio
      : 0.72;

    const systemTokens = Number(opts.systemTokens || 0);
    const historyTokens = Number(opts.historyTokens || 0);
    const promptOverhead = 260;
    const safeOutputBudget = Math.max(256, Math.floor(maxOutputTokens * safetyRatio));
    const safeContextBudget = Math.max(512, Math.floor(contextWindow * 0.78) - systemTokens - historyTokens - maxOutputTokens - promptOverhead);

    if (!list.length) {
      return {
        questions: [], startNum: 0, endNum: 0, count: 0, remainingAfter: 0,
        estimatedOutputTokens: 0, estimatedPromptTokens: 0,
        safeOutputBudget, safeContextBudget, maxOutputTokens, contextWindow,
        provider: cap.provider, model: cap.model,
      };
    }

    const selected = [];
    let estOutSum = 0;
    let estPromptSum = 0;
    for (let i = 0; i < list.length; i++) {
      const q = list[i];
      const qOut = estimateQuestionAnswerTokens(q, opts);
      const qIn = estimateTokens(`${q.number}. ${q.text}`) + 4;
      if (selected.length > 0 && (estOutSum + qOut > safeOutputBudget || estPromptSum + qIn > safeContextBudget)) {
        break;
      }
      selected.push(q);
      estOutSum += qOut;
      estPromptSum += qIn;
    }

    return {
      questions: selected,
      startNum: selected[0].number,
      endNum: selected[selected.length - 1].number,
      count: selected.length,
      remainingAfter: Math.max(0, list.length - selected.length),
      estimatedOutputTokens: estOutSum,
      estimatedPromptTokens: estPromptSum + promptOverhead,
      safeOutputBudget, safeContextBudget, maxOutputTokens, contextWindow,
      provider: cap.provider, model: cap.model,
    };
  }

  /**
   * Detects which questions in `batchQuestions` received complete answers in `responseText`.
   * Leaves incomplete trailing questions in `pending` if the provider hit MAX_TOKENS.
   */
  function detectCompletedQuestionKeys(responseText, batchQuestions, finishReason = '') {
    const raw = String(responseText || '').replace(/\r\n/g, '\n').trim();
    const list = Array.isArray(batchQuestions) ? batchQuestions : [];
    if (!raw || !list.length) return [];

    const foundNums = [];
    const seen = new Set();
    const headingRe = /^\s*(?:#{1,4}\s*)?(?:\*\*)?(?:Question\s+)?(\d{1,4})\s*[.):\-–—]\s+/gim;
    let m;
    while ((m = headingRe.exec(raw)) !== null) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && !seen.has(n) && list.some((q) => q.number === n)) {
        seen.add(n);
        foundNums.push({ num: n, pos: m.index });
      }
    }

    const hitLimit = /MAX_TOKENS|length/i.test(String(finishReason || ''));
    if (foundNums.length === 0) return hitLimit ? [] : list.map((q) => q.key);

    let accepted = foundNums;
    if (hitLimit && foundNums.length > 1) {
      const last = foundNums[foundNums.length - 1];
      const tail = raw.slice(last.pos).trim();
      const danglingFence = ((tail.match(/```/g) || []).length % 2) === 1;
      if (danglingFence || tail.length < 45 || !/[.!?`"')\]}$]$/.test(tail)) {
        accepted = foundNums.slice(0, -1);
      }
    }

    const acceptedSet = new Set(accepted.map((x) => x.num));
    return list.filter((q) => acceptedSet.has(q.number)).map((q) => q.key);
  }

  /**
   * Builds normalized persistent job state for user-controlled multi-question generation.
   */
  function createJobState({ jobId, questions, instructions = [], answeredIds = [], failedIds = [], generation = 0, failed = false, lastError = '' } = {}) {
    const list = Array.isArray(questions) ? questions : [];
    const doneSet = new Set(Array.isArray(answeredIds) ? answeredIds : []);
    const failSet = new Set((Array.isArray(failedIds) ? failedIds : []).filter((id) => !doneSet.has(id)));
    const normalizedQs = list.map((q, idx) => {
      const id = String(q.id || q.key || `q_${idx}_${q.number || idx + 1}`);
      const status = doneSet.has(id) ? 'completed' : (failSet.has(id) ? 'failed' : 'pending');
      return {
        id,
        key: id,
        index: idx,
        number: Number(q.number || idx + 1),
        text: String(q.text || ''),
        type: q.type || detectQuestionType(q.text || ''),
        status,
      };
    });
    const completedCount = normalizedQs.filter((q) => q.status === 'completed').length;
    const failedCount = normalizedQs.filter((q) => q.status === 'failed').length;
    const remainingCount = Math.max(0, normalizedQs.length - completedCount);
    const nextPending = normalizedQs.find((q) => q.status !== 'completed') || null;
    return {
      jobId: String(jobId || `mqj_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`),
      generation: Number(generation || 0),
      totalQuestions: normalizedQs.length,
      completedCount,
      failedCount,
      remainingCount,
      answeredIds: Array.from(doneSet),
      failedIds: Array.from(failSet),
      nextQuestionNum: nextPending ? nextPending.number : null,
      failed: Boolean(failed),
      lastError: String(lastError || ''),
      isComplete: remainingCount === 0,
      instructions: Array.isArray(instructions) ? instructions : [],
      questions: normalizedQs,
    };
  }

  return {
    parseQuestions,
    extractInstructionsAndQuestions,
    isInstructionLine,
    isMultiQuestionPrompt,
    detectQuestionType,
    estimateTokens,
    estimateQuestionAnswerTokens,
    getModelCapacity,
    selectNextDynamicBatch,
    detectCompletedQuestionKeys,
    createJobState,
    computeBatchSize,
    createBatches,
    buildBatchPrompt,
    parseBatchResponse,
    createProgressTracker,
  };
});
