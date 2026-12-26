'use strict';

/**
 * Serverless Smart Multi-AI Provider Router endpoint: POST /api/chat
 * Powered by ai/provider-router.js (Upgrade 1)
 *
 * Body: { system: string, messages: [{ role: "user" | "assistant", content: string }], attachments?, stream?, requestId? }
 * Returns: { text, provider?, model?, usage?, requestId?, snapshot? } (or SSE stream with safe stream_reset)
 *
 * Server-side env vars (never exposed to browser):
 *   GEMINI_API_KEY, GEMINI_MODEL         (default: gemini-2.5-flash)
 *   OPENAI_API_KEY, OPENAI_MODEL         (default: gpt-4o-mini)
 *   ANTHROPIC_API_KEY, ANTHROPIC_MODEL   (default: claude-3-5-haiku-latest)
 *   OLLAMA_URL, OLLAMA_MODEL             (default: llama3.2)
 *   CHAT_TIMEOUT_MS, STREAM_TIMEOUT_MS
 *   ALLOWED_ORIGIN                       (default: *)
 */

const CogniCore = require('./cogni-core.js');
const { parseTextToTypedBlocks } = require('./block-parser.js');
const MultiQuestion = require('./multi-question.js');
const { createProgressiveDiagramTracker } = require('./progressive-diagram.js');
const { runDeepResearch, formatVerifiedEvidenceForPrompt, validateResponseCitations } = require('./research.js');
const { createProviderRouter, parseRateLimitHeaders } = require('./provider-router.js');
const catalog = require('./provider-catalog.js');

const ORIGIN = process.env.ALLOWED_ORIGIN || '*';
const CHAT_TIMEOUT = Number(process.env.CHAT_TIMEOUT_MS) || (CogniCore.OPERATION_TIMEOUTS && CogniCore.OPERATION_TIMEOUTS.provider_chat) || 22000;
const STREAM_TIMEOUT = Number(process.env.STREAM_TIMEOUT_MS) || (CogniCore.OPERATION_TIMEOUTS && CogniCore.OPERATION_TIMEOUTS.stream_chat) || 14000;
const hits = new Map(); // Best-effort rate limit per IP: 20 requests / 10 min

function linkTimeoutSignal(ms, parentSignal) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error(`timeout_${ms}ms`)), ms);
  const onParentAbort = () => ctrl.abort(new Error('user_abort'));
  if (parentSignal) {
    if (parentSignal.aborted) onParentAbort();
    else parentSignal.addEventListener('abort', onParentAbort, { once: true });
  }
  return {
    signal: ctrl.signal,
    cleanup() {
      clearTimeout(timer);
      if (parentSignal) parentSignal.removeEventListener('abort', onParentAbort);
    },
  };
}

function makeHttpError(prefix, response, bodyText = '') {
  const safeBody = bodyText ? CogniCore.redactSecrets(String(bodyText)).text.slice(0, 140) : '';
  const err = new Error(`${prefix}_${response.status}${safeBody ? ` ${safeBody}` : ''}`);
  err.status = response.status;
  err.retryAfter = response.headers ? response.headers.get('retry-after') : null;
  err.rateLimitInfo = response.headers ? parseRateLimitHeaders(response.headers) : null;
  return err;
}

const IDENTITY_GUARD =
  '\n\nIdentity rule: Only when asked about your own identity, answer as CogniSphere AI. ' +
  'When answering factual, technical, or research questions about AI companies, models, papers, or publishers (e.g., OpenAI, Google DeepMind, Anthropic, Hugging Face, NVIDIA, Qwen, Llama), ALWAYS use their exact real names — never replace them with CogniSphere AI.';

function scrubIdentity(text) {
  return CogniCore.redactSecrets(CogniCore.scrubExternalIdentity(text)).text;
}

function parseDataUrlParts(dataUrl) {
  const m = String(dataUrl || '').match(/^data:([^;]+);base64,([A-Za-z0-9+/=]+)$/);
  return m ? { mimeType: m[1], data: m[2] } : null;
}

function createGeminiAdapter(opts = {}) {
  const getFetch = () => (typeof opts.fetchFn === 'function' ? opts.fetchFn : fetch);
  const getKey = () => (typeof opts.getApiKey === 'function' ? opts.getApiKey() : (process.env.GEMINI_API_KEY || '')).trim();
  const getDefaultModel = () => (typeof opts.getModel === 'function' ? opts.getModel() : (process.env.GEMINI_MODEL || 'gemini-2.5-flash')).trim() || 'gemini-2.5-flash';

  return {
    id: 'gemini',
    label: 'Google Gemini',
    requiresApiKey: true,
    isPaid: false,
    tier: 'B',
    envKey: 'GEMINI_API_KEY',
    contextWindowTokens: 32000,
    supportsStreaming: true,
    supportsVision: true,
    getModel: getDefaultModel,
    isConfigured: () => Boolean(getKey()),
    enabled() { return this.isConfigured(); },
    async verify({ modelOverride = null, timeoutMs = 10000 } = {}) {
      const apiKey = getKey();
      if (!apiKey) {
        const err = new Error('missing_api_key');
        err.status = 401;
        throw err;
      }
      const model = modelOverride || getDefaultModel();
      const sig = linkTimeoutSignal(timeoutMs, null);
      try {
        const r = await getFetch()(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}`,
          {
            method: 'GET',
            headers: { 'x-goog-api-key': apiKey },
            signal: sig.signal,
          }
        );
        if (!r.ok) {
          const errBody = await r.text().catch(() => '');
          throw makeHttpError('gemini', r, errBody);
        }
        const j = await r.json();
        return {
          ok: true,
          model: String(j.name || model).replace(/^models\//, ''),
          supportedGenerationMethods: Array.isArray(j.supportedGenerationMethods) ? j.supportedGenerationMethods : null,
          rateLimitInfo: parseRateLimitHeaders(r.headers),
        };
      } finally {
        sig.cleanup();
      }
    },
    async ask({ system, messages, attachments = [], signal = null, modelOverride = null, timeoutMs = null, onChunk = null }) {
      const apiKey = getKey();
      if (!apiKey) {
        const err = new Error('missing_api_key');
        err.status = 401;
        throw err;
      }
      const model = modelOverride || getDefaultModel();
      const contents = messages.map((m, idx) => {
        const parts = [{ text: m.content }];
        if (idx === messages.length - 1 && m.role !== 'assistant' && attachments.length) {
          attachments.forEach((att, attIdx) => {
            const parsed = parseDataUrlParts(att.dataUrl);
            const hasInline = Boolean(parsed && (/^image\//.test(parsed.mimeType) || parsed.mimeType === 'application/pdf'));
            const header = `\n[Attached file ${attIdx + 1}/${attachments.length}: ${att.kind} "${att.name}"]`;
            if (att.textContent) {
              parts.push({ text: `${header}:\n${String(att.textContent).slice(0, 6000)}` });
            } else if (hasInline) {
              parts.push({ text: header });
            }
            if (hasInline) {
              parts.push({ inlineData: { mimeType: parsed.mimeType, data: parsed.data } });
            }
          });
        }
        return { role: m.role === 'assistant' ? 'model' : 'user', parts };
      });
      const payload = JSON.stringify({
        systemInstruction: { parts: [{ text: system + IDENTITY_GUARD }] },
        contents,
        generationConfig: {
          maxOutputTokens: 8192,
        },
      });
      const useStream = typeof onChunk === 'function';
      const endpoint = useStream
        ? `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`
        : `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

      const gemTimeout = timeoutMs || (attachments.length > 4 ? Math.max(CHAT_TIMEOUT, 45000) : CHAT_TIMEOUT);
      const sig = linkTimeoutSignal(gemTimeout, signal);
      try {
        const r = await getFetch()(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          body: payload,
          signal: sig.signal,
        });
        if (!r.ok) {
          const errBody = await r.text().catch(() => '');
          throw makeHttpError('gemini', r, errBody);
        }

        const extractUsage = (um) => (um ? {
          promptTokens: typeof um.promptTokenCount === 'number' ? um.promptTokenCount : null,
          completionTokens: typeof um.candidatesTokenCount === 'number' ? um.candidatesTokenCount : null,
          totalTokens: typeof um.totalTokenCount === 'number' ? um.totalTokenCount : null,
        } : null);

        if (useStream && r.body && typeof r.body.getReader === 'function') {
          const reader = r.body.getReader();
          const decoder = new TextDecoder();
          let buf = '';
          let fullText = '';
          let latestUsage = null;
          let finishReason = '';
          const handleLine = (line) => {
            const trimmed = line.trim();
            if (!trimmed.startsWith('data:')) return;
            const raw = trimmed.slice(5).trim();
            if (!raw || raw === '[DONE]') return;
            try {
              const obj = JSON.parse(raw);
              const cand = obj.candidates?.[0];
              const chunkText = (cand?.content?.parts || []).map((p) => p.text || '').join('');
              if (chunkText) {
                fullText += chunkText;
                onChunk(chunkText);
              }
              if (cand?.finishReason) finishReason = String(cand.finishReason);
              if (obj.usageMetadata) latestUsage = extractUsage(obj.usageMetadata);
            } catch (e) { }
          };
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            const lines = buf.split(/\r?\n/);
            buf = lines.pop() || '';
            lines.forEach(handleLine);
          }
          if (buf) handleLine(buf);
          return { text: fullText, usage: latestUsage, finishReason, model, rateLimitInfo: parseRateLimitHeaders(r.headers) };
        }

        const j = await r.json();
        const cand0 = j.candidates?.[0];
        const text = (cand0?.content?.parts || []).map((p) => p.text || '').join('');
        if (useStream && text) onChunk(text);
        return { text, usage: extractUsage(j.usageMetadata), finishReason: String(cand0?.finishReason || ''), model, rateLimitInfo: parseRateLimitHeaders(r.headers) };
      } finally {
        sig.cleanup();
      }
    },
  };
}

function createOpenAICompatibleAdapter(spec = {}) {
  const id = String(spec.id || 'openai');
  const label = String(spec.label || spec.name || id);
  const envKey = spec.envKey || null;
  const envModel = spec.envModel || null;
  const defaultModel = String(spec.defaultModel || 'gpt-4o-mini');
  const isUrlBased = Boolean(envKey && /_URL$/i.test(envKey));
  const requiresApiKey = spec.requiresApiKey !== undefined ? Boolean(spec.requiresApiKey) : !isUrlBased;
  const supportsStreaming = spec.supportsStreaming !== undefined ? Boolean(spec.supportsStreaming) : true;
  const supportsVision = Boolean(spec.supportsVision);
  const isPaid = Boolean(spec.isPaid);
  const tier = spec.tier || spec.category || null;
  const staticBaseUrl = String(spec.baseUrl || '').replace(/\/+$/, '');
  const getFetch = () => (typeof spec.fetchFn === 'function' ? spec.fetchFn : fetch);
  const getBaseUrl = () => {
    if (typeof spec.getBaseUrl === 'function') return String(spec.getBaseUrl() || '').trim().replace(/\/+$/, '');
    if (isUrlBased && envKey) {
      const raw = String(process.env[envKey] || '').trim().replace(/\/+$/, '');
      if (!raw) return '';
      return /\/v1$/i.test(raw) ? raw : `${raw}/v1`;
    }
    return staticBaseUrl;
  };
  const getKey = () => {
    if (typeof spec.getApiKey === 'function') return String(spec.getApiKey() || '').trim();
    if (isUrlBased || !envKey) return '';
    return String(process.env[envKey] || '').trim();
  };
  const getDefaultModel = () => {
    if (typeof spec.getModel === 'function') return String(spec.getModel() || defaultModel).trim() || defaultModel;
    if (envModel && process.env[envModel]) return String(process.env[envModel]).trim() || defaultModel;
    return defaultModel;
  };
  const buildHeaders = (apiKey, includeJson = false) => {
    const h = {};
    if (includeJson) h['Content-Type'] = 'application/json';
    if (apiKey) h.Authorization = 'Bearer ' + apiKey;
    if (id === 'openrouter') {
      h['HTTP-Referer'] = 'http://127.0.0.1:3000';
      h['X-Title'] = 'CogniSphere AI';
    }
    return h;
  };

  return {
    id,
    label,
    requiresApiKey,
    isPaid,
    tier,
    envKey,
    contextWindowTokens: Number(spec.contextWindowTokens) || 16000,
    supportsStreaming,
    supportsVision,
    getModel: getDefaultModel,
    isConfigured: () => (isUrlBased ? /^https?:\/\//i.test(getBaseUrl()) : Boolean(getKey() && getBaseUrl())),
    enabled() { return this.isConfigured(); },
    async verify({ modelOverride = null, timeoutMs = 10000 } = {}) {
      const base = getBaseUrl();
      const apiKey = getKey();
      if (!isUrlBased && !apiKey) {
        const err = new Error('missing_api_key');
        err.status = 401;
        throw err;
      }
      if (!/^https?:\/\//i.test(base)) {
        const err = new Error('missing_base_url');
        err.status = 400;
        throw err;
      }
      const model = modelOverride || getDefaultModel();
      const sig = linkTimeoutSignal(timeoutMs, null);
      try {
        // Providers with slash-containing model IDs (e.g. qwen/qwen3.8-27b, openrouter/free, google/gemma-4-31b-it)
        // or gateways that omit GET /models/:id (OpenRouter, Requesty) must verify against GET /models.
        const useModelListEndpoint = isUrlBased || model.includes('/') || id === 'openrouter' || id === 'requesty';
        const url = useModelListEndpoint
          ? `${base}/models`
          : `${base}/models/${encodeURIComponent(model)}`;
        const r = await getFetch()(url, {
          method: 'GET',
          headers: buildHeaders(apiKey, false),
          signal: sig.signal,
        });
        if (!r.ok) {
          const errBody = await r.text().catch(() => '');
          throw makeHttpError(id, r, errBody);
        }
        const j = await r.json().catch(() => ({}));
        if (useModelListEndpoint && !isUrlBased && Array.isArray(j.data)) {
          const isVirtualRouter = (id === 'openrouter' && model === 'openrouter/free');
          const found = isVirtualRouter || j.data.some((m) => m && m.id === model);
          if (!found) {
            const err = new Error(`${id}_404 Model not found: ${model}`);
            err.status = 404;
            throw err;
          }
        }
        return {
          ok: true,
          model: j.id || model,
          rateLimitInfo: parseRateLimitHeaders(r.headers),
        };
      } finally {
        sig.cleanup();
      }
    },
    async ask({ system, messages, attachments = [], signal = null, modelOverride = null, timeoutMs = null, onChunk = null }) {
      const base = getBaseUrl();
      const apiKey = getKey();
      if (!isUrlBased && !apiKey) {
        const err = new Error('missing_api_key');
        err.status = 401;
        throw err;
      }
      if (!/^https?:\/\//i.test(base)) {
        const err = new Error('missing_base_url');
        err.status = 400;
        throw err;
      }
      const model = modelOverride || getDefaultModel();
      const mapped = messages.map((m, idx) => {
        if (idx !== messages.length - 1 || m.role === 'assistant' || !attachments.length) {
          return m;
        }
        const parts = [{ type: 'text', text: m.content }];
        attachments.forEach((att) => {
          if (att.textContent) {
            parts.push({ type: 'text', text: `\n[Attached ${att.kind} "${att.name}"]:\n${String(att.textContent).slice(0, 6000)}` });
          }
          if (supportsVision && att.kind === 'image' && /^data:image\//i.test(String(att.dataUrl || ''))) {
            parts.push({ type: 'image_url', image_url: { url: att.dataUrl } });
          }
        });
        return { role: m.role, content: parts };
      });
      const useStream = supportsStreaming && typeof onChunk === 'function';
      const bodyObj = {
        model,
        messages: [{ role: 'system', content: system + IDENTITY_GUARD }, ...mapped],
      };
      if (useStream) {
        bodyObj.stream = true;
        if (id === 'openai') bodyObj.stream_options = { include_usage: true };
      }

      const gemTimeout = timeoutMs || (attachments.length > 4 ? Math.max(CHAT_TIMEOUT, 45000) : CHAT_TIMEOUT);
      const sig = linkTimeoutSignal(gemTimeout, signal);
      try {
        const r = await getFetch()(`${base}/chat/completions`, {
          method: 'POST',
          headers: buildHeaders(apiKey, true),
          body: JSON.stringify(bodyObj),
          signal: sig.signal,
        });
        if (!r.ok) {
          const errBody = await r.text().catch(() => '');
          throw makeHttpError(id === 'openai' ? 'upstream' : id, r, errBody);
        }

        const extractUsage = (u) => (u ? {
          promptTokens: typeof u.prompt_tokens === 'number' ? u.prompt_tokens : null,
          completionTokens: typeof u.completion_tokens === 'number' ? u.completion_tokens : null,
          totalTokens: typeof u.total_tokens === 'number' ? u.total_tokens : null,
        } : null);

        if (useStream && r.body && typeof r.body.getReader === 'function') {
          const reader = r.body.getReader();
          const decoder = new TextDecoder();
          let buf = '';
          let fullText = '';
          let latestUsage = null;
          let resolvedModel = model;
          const handleLine = (line) => {
            const trimmed = line.trim();
            if (!trimmed.startsWith('data:')) return;
            const raw = trimmed.slice(5).trim();
            if (!raw || raw === '[DONE]') return;
            try {
              const obj = JSON.parse(raw);
              if (obj.model) resolvedModel = obj.model;
              const delta = obj.choices?.[0]?.delta?.content || '';
              if (delta) {
                fullText += delta;
                onChunk(delta);
              }
              if (obj.usage) latestUsage = extractUsage(obj.usage);
            } catch (e) { }
          };
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            const lines = buf.split(/\r?\n/);
            buf = lines.pop() || '';
            lines.forEach(handleLine);
          }
          if (buf) handleLine(buf);
          return { text: fullText, usage: latestUsage, model: resolvedModel, rateLimitInfo: parseRateLimitHeaders(r.headers) };
        }

        const j = await r.json();
        const text = j.choices?.[0]?.message?.content || '';
        if (useStream && text) onChunk(text);
        return { text, usage: extractUsage(j.usage), model: j.model || model, rateLimitInfo: parseRateLimitHeaders(r.headers) };
      } finally {
        sig.cleanup();
      }
    },
  };
}

function createOpenAIAdapter(opts = {}) {
  return createOpenAICompatibleAdapter({
    id: 'openai',
    label: 'OpenAI Adapter',
    baseUrl: 'https://api.openai.com/v1',
    envKey: 'OPENAI_API_KEY',
    envModel: 'OPENAI_MODEL',
    defaultModel: 'gpt-4o-mini',
    isPaid: true,
    tier: 'E',
    requiresApiKey: true,
    supportsStreaming: true,
    supportsVision: true,
    contextWindowTokens: 32000,
    ...opts,
  });
}

const extraOpenAICompatibleAdapters = catalog.getExtraOpenAICompatibleSpecs().map((spec) =>
  createOpenAICompatibleAdapter({
    id: spec.id,
    label: spec.name,
    baseUrl: spec.baseUrl || '',
    envKey: spec.envKey,
    envModel: spec.envModel,
    defaultModel: spec.defaultModel,
    isPaid: spec.isPaid,
    tier: spec.category,
    supportsStreaming: Array.isArray(spec.capabilities) && spec.capabilities.includes('streaming'),
    supportsVision: Array.isArray(spec.capabilities) && spec.capabilities.includes('vision'),
    contextWindowTokens: spec.category === 'D' ? 8192 : 32000,
  })
);

const adapterList = [
  createGeminiAdapter(),
  createOpenAIAdapter(),
  {
    id: 'anthropic',
    label: 'Anthropic Adapter',
    requiresApiKey: true,
    isPaid: true,
    tier: 'E',
    envKey: 'ANTHROPIC_API_KEY',
    contextWindowTokens: 32000,
    supportsStreaming: false,
    supportsVision: true,
    getModel: () => process.env.ANTHROPIC_MODEL || 'claude-3-5-haiku-latest',
    isConfigured: () => Boolean(process.env.ANTHROPIC_API_KEY),
    enabled() { return this.isConfigured(); },
    async ask({ system, messages, attachments = [], signal = null, modelOverride = null, timeoutMs = null }) {
      const model = modelOverride || this.getModel();
      const mapped = messages.map((m, idx) => {
        const role = m.role === 'assistant' ? 'assistant' : 'user';
        if (idx !== messages.length - 1 || role === 'assistant' || !attachments.length) {
          return { role, content: m.content };
        }
        const content = [{ type: 'text', text: m.content }];
        attachments.forEach((att) => {
          if (att.textContent) {
            content.push({ type: 'text', text: `\n[Attached ${att.kind} "${att.name}"]:\n${String(att.textContent).slice(0, 6000)}` });
          }
          const parsed = parseDataUrlParts(att.dataUrl);
          if (parsed && /^image\/(png|jpeg|gif|webp)$/i.test(parsed.mimeType)) {
            content.push({ type: 'image', source: { type: 'base64', media_type: parsed.mimeType, data: parsed.data } });
          }
        });
        return { role, content };
      });
      const gemTimeout = timeoutMs || (attachments.length > 4 ? Math.max(CHAT_TIMEOUT, 45000) : CHAT_TIMEOUT);
      const sig = linkTimeoutSignal(gemTimeout, signal);
      try {
        const r = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': process.env.ANTHROPIC_API_KEY,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model,
            max_tokens: 8192,
            system: system + IDENTITY_GUARD,
            messages: mapped,
          }),
          signal: sig.signal,
        });
        if (!r.ok) {
          const errBody = await r.text().catch(() => '');
          throw makeHttpError('anthropic', r, errBody);
        }
        const j = await r.json();
        const text = (j.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('');
        const u = j.usage;
        const usage = u ? {
          promptTokens: typeof u.input_tokens === 'number' ? u.input_tokens : null,
          completionTokens: typeof u.output_tokens === 'number' ? u.output_tokens : null,
          totalTokens: (typeof u.input_tokens === 'number' && typeof u.output_tokens === 'number')
            ? u.input_tokens + u.output_tokens
            : null,
        } : null;
        return { text, usage, model: j.model || model, rateLimitInfo: parseRateLimitHeaders(r.headers) };
      } finally {
        sig.cleanup();
      }
    },
  },
  {
    id: 'ollama',
    label: 'Local Ollama Adapter',
    requiresApiKey: false,
    isPaid: false,
    tier: 'D',
    envKey: 'OLLAMA_URL',
    contextWindowTokens: 8192,
    supportsStreaming: false,
    supportsVision: false,
    getModel: () => process.env.OLLAMA_MODEL || 'llama3.2',
    isConfigured: () => /^https?:\/\//i.test(String(process.env.OLLAMA_URL || '').trim()),
    enabled() { return this.isConfigured(); },
    async verify({ timeoutMs = 6000 } = {}) {
      const base = String(process.env.OLLAMA_URL || '').trim().replace(/\/+$/, '');
      if (!/^https?:\/\//i.test(base)) {
        const err = new Error('ollama_url_missing');
        err.status = 400;
        throw err;
      }
      const sig = linkTimeoutSignal(timeoutMs, null);
      try {
        const r = await fetch(`${base}/api/tags`, { method: 'GET', signal: sig.signal });
        if (!r.ok) throw makeHttpError('ollama', r, await r.text().catch(() => ''));
        return { ok: true, model: this.getModel(), rateLimitInfo: null };
      } finally {
        sig.cleanup();
      }
    },
    async ask({ system, messages, signal = null, timeoutMs = null }) {
      const base = String(process.env.OLLAMA_URL || '').trim().replace(/\/+$/, '');
      const model = this.getModel();
      const gemTimeout = timeoutMs || (attachments.length > 4 ? Math.max(CHAT_TIMEOUT, 45000) : CHAT_TIMEOUT);
      const sig = linkTimeoutSignal(gemTimeout, signal);
      try {
        const r = await fetch(`${base}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model,
            stream: false,
            messages: [{ role: 'system', content: system + IDENTITY_GUARD }, ...messages],
          }),
          signal: sig.signal,
        });
        if (!r.ok) {
          const errBody = await r.text().catch(() => '');
          throw makeHttpError('ollama', r, errBody);
        }
        const j = await r.json();
        const text = (j && j.message && j.message.content) || '';
        const usage = (typeof j.prompt_eval_count === 'number' || typeof j.eval_count === 'number') ? {
          promptTokens: typeof j.prompt_eval_count === 'number' ? j.prompt_eval_count : null,
          completionTokens: typeof j.eval_count === 'number' ? j.eval_count : null,
          totalTokens: (typeof j.prompt_eval_count === 'number' && typeof j.eval_count === 'number')
            ? j.prompt_eval_count + j.eval_count
            : null,
        } : null;
        return { text, usage, model, rateLimitInfo: parseRateLimitHeaders(r.headers) };
      } finally {
        sig.cleanup();
      }
    },
  },
  {
    id: 'cognisphereStream',
    label: 'CogniSphere Search Stream',
    requiresApiKey: false,
    isPaid: false,
    tier: 'A',
    envKey: 'SEARCH_STREAM_URL',
    contextWindowTokens: 12000,
    supportsStreaming: true,
    supportsVision: false,
    getModel: () => 'cognisphere-search-stream',
    isConfigured: () => /^https?:\/\//i.test(String(process.env.SEARCH_STREAM_URL || '').trim()),
    enabled() { return this.isConfigured(); },
    async ask({ system, messages, attachments = [], signal = null, onChunk = null }) {
      const streamUrl = String(process.env.SEARCH_STREAM_URL || '').trim();
      if (!/^https?:\/\//i.test(streamUrl)) {
        const err = new Error('search_stream_not_configured');
        err.status = 404;
        throw err;
      }
      const lastMsg = messages[messages.length - 1]?.content || '';
      const codey = /```|\b(code|bug|error|function|python|java|javascript|typescript|sql|api|regex|algorithm)\b/i.test(lastMsg);
      const attNotes = (attachments || [])
        .map((a) => (a.textContent ? `[Attached ${a.kind} "${a.name}"]:\n${a.textContent.slice(0, 3000)}` : ''))
        .filter(Boolean)
        .join('\n');
      const composedQuery = attNotes || (system && system.length > 60)
        ? `${lastMsg}\n\n${attNotes ? attNotes + '\n' : ''}[Workspace Context]: ${String(system || '').slice(0, 2200)}`
        : lastMsg;

      const sig = linkTimeoutSignal(STREAM_TIMEOUT, signal);
      try {
        const r = await fetch(streamUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            query: composedQuery.slice(0, 4500),
            messages: messages.slice(-6, -1),
            attachments: [],
            mode: codey ? 'code' : (attNotes ? 'research' : 'web'),
            source: 'landing',
            noMedia: true,
          }),
          signal: sig.signal,
        });
        if (!r.ok) {
          throw makeHttpError('upstream', r);
        }
        let fullText = '';
        const handleLine = (line) => {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) return;
          const payload = trimmed.slice(5).trim();
          if (!payload || payload === '[DONE]') return;
          try {
            const parsed = JSON.parse(payload);
            const delta = (parsed && typeof parsed.text === 'string' && parsed.text)
              || (parsed && typeof parsed.content === 'string' && parsed.content)
              || '';
            if (delta) {
              fullText += delta;
              if (typeof onChunk === 'function') onChunk(delta);
            }
          } catch (e) { }
        };
        if (r.body && typeof r.body.getReader === 'function') {
          const reader = r.body.getReader();
          const decoder = new TextDecoder();
          let buf = '';
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            const lines = buf.split(/\r?\n/);
            buf = lines.pop() || '';
            lines.forEach(handleLine);
          }
          if (buf) handleLine(buf);
        } else {
          const rawSse = await r.text();
          rawSse.split(/\r?\n/).forEach(handleLine);
        }
        return { text: fullText, usage: null, model: 'cognisphere-search-stream' };
      } finally {
        sig.cleanup();
      }
    },
  },
  ...extraOpenAICompatibleAdapters,
];

// Backward-compatible map of adapters by id
const providers = {};
adapterList.forEach((a) => { providers[a.id] = a; });

// Shared Smart Multi-AI Provider Router + Quota & Recovery Manager (Upgrade 1 + 2 + 3 + Global Catalog)
// Free-first guard: ALLOW_PAID_PROVIDERS defaults to false so paid/trial-only providers are never called unless explicitly allowed.
const allowPaidProvidersEnv = process.env.ALLOW_PAID_PROVIDERS === '1' || process.env.ALLOW_PAID_PROVIDERS === 'true';
const router = createProviderRouter(adapterList, {
  maxRetriesPerRecoverable: Number(process.env.MAX_PROVIDER_RETRIES) >= 0 ? Number(process.env.MAX_PROVIDER_RETRIES) : 1,
  maxTotalAttempts: 10,
  failureThresholdForCooldown: 1,
  allowPaidProviders: allowPaidProvidersEnv,
  primaryProvider: process.env.PRIMARY_PROVIDER || 'gemini',
  secondaryProvider: process.env.SECONDARY_PROVIDER || 'openai',
  backupProviders: ['groq', 'openrouter', 'mistral', 'nvidia', 'zhipu', 'requesty', 'ovhcloud', 'scaleway', 'anthropic', 'ollama', 'llamacpp', 'vllm', 'localai', 'cognisphereStream'],
  priorities: {
    gemini: 10,
    groq: 15,
    openrouter: 16,
    mistral: 17,
    nvidia: 18,
    zhipu: 19,
    openai: 20,
    requesty: 22,
    ovhcloud: 24,
    scaleway: 26,
    anthropic: 30,
    ollama: 40,
    llamacpp: 41,
    vllm: 42,
    localai: 43,
    cognisphereStream: 50,
  },
  preferFreeTier: process.env.PREFER_FREE_TIER === '1' || process.env.PREFER_FREE_TIER === 'true',
  alertThresholdPct: Number(process.env.QUOTA_ALERT_PCT) || 80,
});

// Route code/technical queries toward code-strong providers first, then failover smoothly.
// Only includes configured providers (cognisphereStream is disabled unless SEARCH_STREAM_URL is set).
function order(question) {
  const codey = /```|\b(code|bug|error|function|python|java|javascript|typescript|sql|api|regex|algorithm)\b/i.test(question);
  const candidates = codey
    ? ['openai', 'anthropic', 'gemini', 'ollama', 'cognisphereStream']
    : ['gemini', 'anthropic', 'openai', 'ollama', 'cognisphereStream'];
  return candidates.filter((n) => providers[n] && providers[n].isConfigured());
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', ORIGIN);
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, x-cogni-user-id');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });

  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0] || 'anon';
  const now = Date.now();
  const isMqActionReq = Boolean(req.body && ((req.body.mqContinuation && Array.isArray(req.body.mqContinuation.questions)) || (req.body.mqRetryQuestion && req.body.mqRetryQuestion.question)));
  const recent = (hits.get(ip) || []).filter((t) => now - t < 600000);
  if (recent.length >= (isMqActionReq ? 45 : 20)) return res.status(429).json({ error: 'rate_limited' });
  hits.set(ip, [...recent, now]);

  const { system, messages, attachments, requestId, disableBrowsing = false, mqContinuation = null, mqRetryQuestion = null } = req.body || {};
  if (typeof system !== 'string' || !Array.isArray(messages) || !messages.length || messages.length > 24) {
    return res.status(400).json({ error: 'bad request' });
  }
  if (Array.isArray(attachments) && attachments.length > 20) {
    return res.status(400).json({
      error: 'too_many_attachments',
      message: 'Maximum 20 files can be attached per message. Please send up to 20 first, then attach the remaining files in your next message.',
    });
  }
  const rawAtts = Array.isArray(attachments) ? attachments.slice(0, 20) : [];
  const perFileTextCap = rawAtts.length > 6 ? 2500 : 6000;
  const cleanAttachments = rawAtts.map((a) => {
    const rawTxt = String(a && a.textContent ? a.textContent : '').slice(0, perFileTextCap);
    const safeTxt = rawTxt ? CogniCore.sanitizeUntrustedContent(rawTxt, a?.name || 'attachment').text : '';
    return {
      name: String(a && a.name ? a.name : 'file').slice(0, 120),
      kind: String(a && a.kind ? a.kind : 'file').slice(0, 20),
      textContent: safeTxt,
      dataUrl: String(a && a.dataUrl ? a.dataUrl : '').slice(0, 900000),
    };
  });
  const clean = messages.map((m) => ({
    role: m.role === 'assistant' ? 'assistant' : 'user',
    content: CogniCore.redactSecrets(String(m.content || '').slice(0, 100000)).text,
  }));

  const lastUserContent = clean[clean.length - 1]?.content || '';
  const analysis = CogniCore.analyzeQuery(lastUserContent, {
    hasAttachedFiles: cleanAttachments.length > 0,
    history: clean.slice(0, -1),
  });

  if (analysis.intentType === 'empty') {
    return res.status(200).json({ text: analysis.friendlyEmptyReply });
  }
  if (analysis.mathOrDateResult && !analysis.isMultiQuestion && !cleanAttachments.length) {
    return res.status(200).json({ text: analysis.mathOrDateResult });
  }

  const universalDomain = typeof CogniCore.classifyUniversalDomain === 'function'
    ? CogniCore.classifyUniversalDomain(lastUserContent, analysis)
    : null;

  const baseSystem = [
    CogniCore.buildSystemPrompt({ analysis, universalDomain, query: lastUserContent }),
    system ? CogniCore.redactSecrets(String(system).slice(0, 3200)).text : '',
  ]
    .filter(Boolean)
    .join('\n\n')
    .slice(0, 6000);
  let enrichedSystem = baseSystem;

  const wantsSse = Boolean((req.body && req.body.stream === true) || /text\/event-stream/i.test(String(req.headers['accept'] || '')));
  const reqCtrl = new AbortController();
  if (typeof res.on === 'function') {
    res.on('close', () => {
      if (!res.writableEnded) {
        try { reqCtrl.abort(new Error('client_disconnected')); } catch (e) { }
      }
    });
  }

  const orchestration = typeof CogniCore.planOrchestrationStages === 'function'
    ? CogniCore.planOrchestrationStages({ query: lastUserContent, analysis, uDom: universalDomain, hasFilesAttached: cleanAttachments.length > 0 })
    : { mode: 'researched', stages: ['understanding', 'coordinating', 'generating'] };

  const writeSse = (obj) => {
    if (!wantsSse || reqCtrl.signal.aborted || typeof res.write !== 'function') return;
    try { res.write(`data: ${JSON.stringify(obj)}\n\n`); } catch (e) { }
  };

  const requestStartedAt = Date.now();
  let effectiveReqId = String(requestId || `req_${requestStartedAt}`);
  let eventSeq = 0;
  const makeEventMeta = (eventType, activityId, phase, status, displayMessage, extra = {}) => ({
    eventId: `${effectiveReqId}_e${++eventSeq}`,
    activityId,
    requestId: effectiveReqId,
    phase,
    eventType,
    status,
    displayMessage,
    timestamp: new Date().toISOString(),
    ...extra,
  });

  if (wantsSse) {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.setHeader('Content-Encoding', 'identity');
    res.setHeader('Pragma', 'no-cache');
    if (typeof res.flushHeaders === 'function') {
      try { res.flushHeaders(); } catch (e) { }
    }
    writeSse({
      type: 'response_start',
      ...makeEventMeta('request_started', 'request', 'understanding', 'running', 'Request received'),
      mode: orchestration.mode,
      stages: orchestration.stages,
    });
  }

  const lifecycle = typeof CogniCore.createRequestLifecycle === 'function'
    ? CogniCore.createRequestLifecycle({
      requestId: effectiveReqId,
      mode: orchestration.mode,
      stages: orchestration.stages,
      onEvent: (evt) => writeSse(evt),
    })
    : null;
  if (lifecycle && lifecycle.requestId) effectiveReqId = lifecycle.requestId;

  if (lifecycle) {
    lifecycle.setStage('understanding', 'completed', 'Understanding your question');
    if (orchestration.stages.includes('domain')) {
      lifecycle.setStage('domain', 'completed', `Identified domain: ${universalDomain ? universalDomain.primaryDomain : analysis.intentType}`);
    }
  }

  // Never run whole-prompt live web research on multi-question lists (>3 questions):
  // prevents "3 tool steps completed" + unrelated web snippets from hijacking 50-question prompts!
  const mqPrecheckList = (!cleanAttachments.length && analysis.isMultiQuestion && typeof MultiQuestion.parseQuestions === 'function')
    ? MultiQuestion.parseQuestions(lastUserContent)
    : [];
  const isLargeMultiQuestion = mqPrecheckList.length > 3 || isMqActionReq;

  // Real Live Web Research BEFORE calling LLM whenever query needs current info/research/comparison
  let researchReport = null;
  let verifiedSources = [];
  const researchPlan = typeof CogniCore.buildResearchPlan === 'function'
    ? CogniCore.buildResearchPlan(lastUserContent, analysis, universalDomain)
    : null;
  const shouldRunLiveResearch = Boolean(
    !isLargeMultiQuestion &&
    !cleanAttachments.length &&
    researchPlan &&
    researchPlan.shouldResearch &&
    (analysis.needsWebResearch || researchPlan.depth === 'deep' || (analysis.urls && analysis.urls.length) || disableBrowsing)
  );
  if (shouldRunLiveResearch && !reqCtrl.signal.aborted) {
    try {
      researchReport = await runDeepResearch(lastUserContent, analysis.urls || [], fetch, {
        requestId: effectiveReqId,
        signal: reqCtrl.signal,
        disableBrowsing: Boolean(disableBrowsing),
        onEvent: (rEvt) => {
          writeSse({
            ...rEvt,
            type: 'research_event',
          });
        },
      });
      if (researchReport && Array.isArray(researchReport.evidence)) {
        verifiedSources = researchReport.evidence.map((ev) => ({
          title: ev.title,
          publisher: ev.publisher || '',
          url: ev.url,
          publishedTime: ev.publishedTime || '',
          accessedAt: new Date().toISOString().slice(0, 10),
          sourceType: typeof CogniCore.classifySourceType === 'function' ? CogniCore.classifySourceType(ev.url, ev.title) : 'Reference',
          sourceStatus: ev.sourceStatus || (ev.pageOpened ? 'page_opened' : 'metadata_only'),
          pageOpened: Boolean(ev.pageOpened),
          subPages: ev.subPages || [],
        }));
      }
      const evidenceBlock = formatVerifiedEvidenceForPrompt(researchReport);
      if (evidenceBlock) {
        enrichedSystem = `${baseSystem}\n\n${evidenceBlock}`.slice(0, 18500);
      }
      if (wantsSse && researchReport) {
        writeSse({
          requestId: effectiveReqId,
          type: 'research_sources',
          verifiedSources,
          failedUrls: researchReport.failedUrls || [],
          subPagesExplored: researchReport.subPagesExplored || [],
          stats: researchReport.stats || null,
          browsingDisabled: Boolean(researchReport.browsingDisabled),
          timestamp: new Date().toISOString(),
        });
      }
    } catch (rErr) {
      const errBlock = formatVerifiedEvidenceForPrompt({ evidence: [], searchQueries: [], failedUrls: [], browsingDisabled: false });
      enrichedSystem = `${baseSystem}\n\n${errBlock}`.slice(0, 10000);
      writeSse({
        type: 'research_event',
        ...makeEventMeta('activity_failed', 'research:search', 'research', 'failed', 'Live web research unavailable — using background knowledge honestly'),
      });
    }
  }

  if (lifecycle) {
    lifecycle.setStage('coordinating', 'active', 'Routing to best available AI provider');
  }

  const requiresVision = cleanAttachments.some((a) => a.kind === 'image' && /^data:image\//i.test(String(a.dataUrl || '')));

  const diagramTracker = wantsSse
    ? createProgressiveDiagramTracker({
      requestId: effectiveReqId,
      userQuery: lastUserContent,
      emit: (diagEvt) => writeSse(diagEvt),
    })
    : null;

  // Question-level retry: retries ONLY one failed/incomplete question, preserving all successful answers
  if (mqRetryQuestion && mqRetryQuestion.question && mqRetryQuestion.question.text) {
    const rq = mqRetryQuestion.question;
    const rqInst = Array.isArray(mqRetryQuestion.instructions) ? mqRetryQuestion.instructions : [];
    const styleNote = rqInst.length ? `\nFollow these instructions:\n- ${rqInst.join('\n- ')}\n` : '';
    const singlePrompt =
      `Answer ONLY Question ${rq.number} clearly and completely.${styleNote}\n` +
      `Start with heading: \`### Question ${rq.number}. <Short Title>\`\n` +
      `Question ${rq.number}: ${rq.text}`;
    const rqOrder = order(singlePrompt);
    const rqRes = await router.routeChat({
      requestId: `${effectiveReqId}_rq${rq.number}_${Date.now()}`,
      system: enrichedSystem,
      messages: [{ role: 'user', content: singlePrompt }],
      attachments: [],
      requiresVision: false,
      preferredOrder: rqOrder,
      signal: reqCtrl.signal,
      transformResponse: (rawText) => CogniCore.redactSecrets(String(rawText || '').trim()).text,
      onChunk: wantsSse ? (delta, providerId) => {
        if (!delta) return;
        const safeDelta = CogniCore.redactSecrets(delta).text;
        const ts = new Date().toISOString();
        writeSse({ requestId: effectiveReqId, type: 'text_delta', provider: providerId, delta: safeDelta, timestamp: ts });
        writeSse({ requestId: effectiveReqId, type: 'token', provider: providerId, text: safeDelta, timestamp: ts });
      } : null,
    });
    const ok = Boolean(rqRes.ok && rqRes.text);
    const latencyMs = Date.now() - requestStartedAt;
    if (wantsSse) {
      if (ok && !rqRes.emittedDuringStream) {
        const ts = new Date().toISOString();
        writeSse({ requestId: effectiveReqId, type: 'text_delta', provider: rqRes.provider, delta: rqRes.text, timestamp: ts });
        writeSse({ requestId: effectiveReqId, type: 'token', provider: rqRes.provider, text: rqRes.text, timestamp: ts });
      }
      writeSse({ requestId: effectiveReqId, type: 'final', text: ok ? rqRes.text : '', provider: rqRes.provider || '', model: rqRes.model || '', usage: rqRes.usage || null, latencyMs, retriedQuestionId: rq.id || rq.key || '', ok });
      writeSse('[DONE]');
      return res.end();
    }
    return res.status(ok ? 200 : 502).json({ text: ok ? rqRes.text : '', ok, retriedQuestionId: rq.id || rq.key || '', provider: rqRes.provider || '', model: rqRes.model || '', ...(ok ? {} : { error: rqRes.error || 'Retry failed' }) });
  }

  // Dynamic Generation Capacity + Manual User-Controlled Continuation:
  // Generates ONLY what safely fits inside ONE generation, stops, returns mqState, and waits for the user to click Continue.
  const hasMqContPayload = Boolean(
    mqContinuation &&
    Array.isArray(mqContinuation.questions) &&
    mqContinuation.questions.length > 0 &&
    typeof MultiQuestion.selectNextDynamicBatch === 'function' &&
    typeof MultiQuestion.createJobState === 'function'
  );
  const mqExtracted = (!hasMqContPayload && !cleanAttachments.length && analysis.isMultiQuestion && typeof MultiQuestion.extractInstructionsAndQuestions === 'function')
    ? MultiQuestion.extractInstructionsAndQuestions(lastUserContent)
    : { instructions: [], questions: [] };

  const primaryProbeOrder = order(lastUserContent);
  const primaryId = primaryProbeOrder[0] || 'gemini';
  const primaryModel = (providers[primaryId] && providers[primaryId].model) || '';
  const systemTokensEst = typeof MultiQuestion.estimateTokens === 'function' ? MultiQuestion.estimateTokens(enrichedSystem) : 800;
  const historyTokensEst = typeof MultiQuestion.estimateTokens === 'function'
    ? clean.slice(0, -1).reduce((sum, m) => sum + MultiQuestion.estimateTokens(m.content || ''), 0)
    : 0;

  let initialMqBatch = null;
  if (!hasMqContPayload && mqExtracted.questions.length >= 2 && typeof MultiQuestion.selectNextDynamicBatch === 'function') {
    initialMqBatch = MultiQuestion.selectNextDynamicBatch(mqExtracted.questions, {
      provider: primaryId,
      model: primaryModel,
      systemTokens: systemTokensEst,
      historyTokens: historyTokensEst,
      instructions: mqExtracted.instructions,
    });
  }

  if (hasMqContPayload || (initialMqBatch && initialMqBatch.remainingAfter > 0)) {
    const job = hasMqContPayload
      ? MultiQuestion.createJobState({
          jobId: mqContinuation.jobId,
          questions: mqContinuation.questions,
          instructions: Array.isArray(mqContinuation.instructions) ? mqContinuation.instructions : [],
          answeredIds: Array.isArray(mqContinuation.answeredIds) ? mqContinuation.answeredIds : [],
          failedIds: Array.isArray(mqContinuation.failedIds) ? mqContinuation.failedIds : [],
          generation: Number(mqContinuation.generation || 0),
        })
      : MultiQuestion.createJobState({
          jobId: `mqj_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          questions: mqExtracted.questions,
          instructions: mqExtracted.instructions,
          answeredIds: [],
          failedIds: [],
          generation: 0,
        });

    const pendingQs = job.questions.filter((q) => q.status !== 'completed');
    const nextGen = job.generation + 1;

    if (!pendingQs.length) {
      const doneState = { ...job, answeredRange: null, isComplete: true, failed: false, lastError: '' };
      if (wantsSse) {
        writeSse({ requestId: effectiveReqId, type: 'metadata', mqState: doneState, timestamp: new Date().toISOString() });
        writeSse({ requestId: effectiveReqId, type: 'final', text: '', mqState: doneState, snapshot: lifecycle ? lifecycle.getSnapshot() : null });
        writeSse('[DONE]');
        return res.end();
      }
      return res.status(200).json({ text: '', mqState: doneState, requestId: effectiveReqId });
    }

    const batchOrder = order(pendingQs.map((q) => q.text).join(' '));
    const activeProviderId = batchOrder[0] || primaryId;
    const activeModel = (providers[activeProviderId] && providers[activeProviderId].model) || primaryModel;
    const dynamicBatch = MultiQuestion.selectNextDynamicBatch(pendingQs, {
      provider: activeProviderId,
      model: activeModel,
      systemTokens: systemTokensEst,
      historyTokens: historyTokensEst,
      instructions: job.instructions,
    });

    const styleNote = job.instructions.length
      ? `\nFollow these user formatting/style instructions for every answer (do NOT list or count them as questions):\n- ${job.instructions.join('\n- ')}\n`
      : '';
    const batchPrompt =
      `Answer ONLY these exact ${dynamicBatch.count} questions (Questions ${dynamicBatch.startNum}–${dynamicBatch.endNum} of ${job.totalQuestions} total) clearly and completely in exact order.${styleNote}\n` +
      `Formatting rules:\n` +
      `- Start EVERY answer with heading: \`### Question <number>. <Short Title>\`\n` +
      `- Match each question's format naturally (prose, formula+steps, code+output, table, timeline, or mermaid diagram).\n` +
      `- Do NOT write batch headers, progress counters, remaining counts, or completion summaries.\n` +
      `- Do NOT skip, merge, truncate, or repeat any question.\n\n` +
      dynamicBatch.questions.map((q) => `${q.number}. ${q.text}`).join('\n');

    let genText = '';
    const genRes = await router.routeChat({
      requestId: `${effectiveReqId}_g${nextGen}_${Date.now()}`,
      system: enrichedSystem,
      messages: [...clean.slice(0, -1), { role: 'user', content: batchPrompt }],
      attachments: [],
      requiresVision: false,
      preferredOrder: batchOrder,
      signal: reqCtrl.signal,
      transformResponse: (rawText) => CogniCore.redactSecrets(String(rawText || '').trim()).text,
      onEvent: (evt) => {
        if (evt.type === 'provider_attempt') {
          writeSse({
            type: 'provider_selected',
            ...makeEventMeta('provider_selected', `provider:${evt.provider}`, 'routing', 'running', `Connecting to ${evt.label || evt.provider}${evt.model ? ` (${evt.model})` : ''}`, { provider: evt.provider, label: evt.label || evt.provider, model: evt.model || '', state: 'running' }),
          });
        }
      },
      onChunk: wantsSse ? (delta, providerId) => {
        if (!delta) return;
        const safeDelta = CogniCore.redactSecrets(delta).text;
        const ts = new Date().toISOString();
        writeSse({ requestId: effectiveReqId, type: 'text_delta', provider: providerId, delta: safeDelta, timestamp: ts });
        writeSse({ requestId: effectiveReqId, type: 'token', provider: providerId, text: safeDelta, timestamp: ts });
      } : null,
    });

    if (genRes.aborted) {
      if (lifecycle) lifecycle.cancel('client_disconnected');
      if (wantsSse) { writeSse({ type: 'done', requestId: effectiveReqId }); return res.end(); }
      return;
    }

    const genOk = Boolean(genRes.ok && genRes.text);
    const finishReason = String(genRes.finishReason || '');
    let newlyCompletedIds = [];
    let newlyFailedIds = [];
    if (genOk) {
      genText = genRes.text;
      if (!wantsSse || !genRes.emittedDuringStream) {
        const ts = new Date().toISOString();
        writeSse({ requestId: effectiveReqId, type: 'text_delta', provider: genRes.provider, delta: genText, timestamp: ts });
        writeSse({ requestId: effectiveReqId, type: 'token', provider: genRes.provider, text: genText, timestamp: ts });
      }
      newlyCompletedIds = MultiQuestion.detectCompletedQuestionKeys(genText, dynamicBatch.questions, finishReason);
      if (!newlyCompletedIds.length && !/MAX_TOKENS|length/i.test(finishReason)) {
        newlyCompletedIds = dynamicBatch.questions.map((q) => q.id);
      }
      const doneNow = new Set(newlyCompletedIds);
      newlyFailedIds = dynamicBatch.questions.filter((q) => !doneNow.has(q.id)).map((q) => q.id);
    } else {
      newlyFailedIds = dynamicBatch.questions.map((q) => q.id);
    }

    const updatedAnsweredSet = new Set([...job.answeredIds, ...newlyCompletedIds]);
    const updatedFailedSet = new Set([...job.failedIds.filter((id) => !updatedAnsweredSet.has(id)), ...newlyFailedIds]);
    const updatedJob = MultiQuestion.createJobState({
      jobId: job.jobId,
      questions: job.questions,
      instructions: job.instructions,
      answeredIds: Array.from(updatedAnsweredSet),
      failedIds: Array.from(updatedFailedSet),
      generation: genOk ? nextGen : job.generation,
      failed: !genOk,
      lastError: genOk ? '' : (genRes.error || `Provider temporarily unavailable before Question ${dynamicBatch.startNum}`),
    });

    const answeredQs = dynamicBatch.questions.filter((q) => newlyCompletedIds.includes(q.id));
    const answeredRange = answeredQs.length
      ? { startNum: answeredQs[0].number, endNum: answeredQs[answeredQs.length - 1].number, count: answeredQs.length }
      : { startNum: dynamicBatch.startNum, endNum: dynamicBatch.endNum, count: 0 };

    const mqState = {
      ...updatedJob,
      answeredRange,
      capacity: {
        provider: genRes.provider || dynamicBatch.provider,
        model: genRes.model || dynamicBatch.model,
        maxOutputTokens: dynamicBatch.maxOutputTokens,
        safeOutputBudget: dynamicBatch.safeOutputBudget,
        estimatedOutputTokens: dynamicBatch.estimatedOutputTokens,
        contextWindow: dynamicBatch.contextWindow,
        actualCompletionTokens: genRes.usage ? Number(genRes.usage.completionTokens || 0) : null,
        finishReason,
      },
    };

    const totalUsage = genRes.usage || null;
    const latencyMs = Date.now() - requestStartedAt;
    if (lifecycle) {
      if (genOk) {
        lifecycle.setProviderState(genRes.provider || activeProviderId, genRes.label || activeProviderId, CogniCore.PROVIDER_STATES.COMPLETED, 'Completed');
        lifecycle.setStage('coordinating', 'completed', 'Provider responded');
        lifecycle.setStage('generating', 'completed', `Generation ${nextGen} complete (${mqState.remainingCount} remaining)`);
        lifecycle.complete('Generation ready');
      } else {
        lifecycle.setStage('generating', 'failed', mqState.lastError);
      }
    }

    const typedBlocks = genText ? parseTextToTypedBlocks(genText) : [];
    if (wantsSse) {
      writeSse({ requestId: effectiveReqId, type: 'metadata', provider: genRes.provider || '', label: genRes.label || genRes.provider || '', model: genRes.model || '', usage: totalUsage, latencyMs, mqState, timestamp: new Date().toISOString() });
      writeSse({ requestId: effectiveReqId, type: 'final', text: genText, blocks: typedBlocks, provider: genRes.provider || '', label: genRes.label || genRes.provider || '', model: genRes.model || '', usage: totalUsage, latencyMs, mqState, snapshot: lifecycle ? lifecycle.getSnapshot() : null });
      writeSse({ type: 'response_complete', ...makeEventMeta('response_completed', 'response', 'response', genOk ? 'completed' : 'failed', genOk ? `Generation ${nextGen} complete (${mqState.remainingCount} remaining)` : mqState.lastError, { provider: genRes.provider || '', model: genRes.model || '', usage: totalUsage, latencyMs, mqState }) });
      writeSse('[DONE]');
      return res.end();
    }
    return res.status(genOk ? 200 : 502).json({
      text: genText, blocks: typedBlocks, requestId: effectiveReqId,
      provider: genRes.provider || '', model: genRes.model || '', usage: totalUsage,
      mqState, snapshot: lifecycle ? lifecycle.getSnapshot() : null,
      ...(genOk ? {} : { error: mqState.lastError }),
    });
  }

  const result = await router.routeChat({
    requestId: lifecycle?.requestId || String(requestId || ''),
    system: enrichedSystem,
    messages: clean,
    attachments: cleanAttachments,
    requiresVision,
    preferredOrder: order(lastUserContent),
    signal: reqCtrl.signal,
    transformResponse: (rawText) => {
      const asksOwnIdentity = /\b(who\s+(?:are|made|created|built)\s+you|what\s+(?:ai|model|llm)\s+are\s+you|your\s+(?:real\s+)?name|underlying\s+model)\b/i.test(lastUserContent);
      const preserveEntityNames = Boolean(shouldRunLiveResearch || !asksOwnIdentity);
      const evaluated = CogniCore.evaluateResponse(rawText, { analysis, sourceMode: 'live', preserveEntityNames });
      const text = evaluated.text || rawText;
      return preserveEntityNames
        ? CogniCore.redactSecrets(text).text
        : scrubIdentity(text);
    },
    onEvent: (evt) => {
      if (evt.type === 'provider_attempt' && lifecycle) {
        lifecycle.setProviderState(evt.provider, evt.label, CogniCore.PROVIDER_STATES.PROCESSING, 'Generating analysis');
        writeSse({
          type: 'provider_selected',
          ...makeEventMeta(
            'provider_selected',
            `provider:${evt.provider}`,
            'routing',
            'running',
            `Connecting to ${evt.label || evt.provider}${evt.model ? ` (${evt.model})` : ''}`,
            { provider: evt.provider, label: evt.label || evt.provider, model: evt.model || '', state: 'running', description: `Connecting to ${evt.label || evt.provider}${evt.model ? ` (${evt.model})` : ''}` }
          ),
        });
      } else if (evt.type === 'provider_skipped' && lifecycle) {
        lifecycle.setProviderState(evt.provider, evt.label, CogniCore.PROVIDER_STATES.SKIPPED, `Skipped (${evt.state})`);
      } else if (evt.type === 'provider_failed' && lifecycle) {
        lifecycle.setProviderState(evt.provider, evt.label, CogniCore.PROVIDER_STATES.FAILED, 'Provider failed — switching', evt.reason);
        writeSse({
          type: 'error',
          ...makeEventMeta(
            'activity_failed',
            `provider:${evt.provider}`,
            'routing',
            'failed',
            `${evt.label || evt.provider} unavailable — switching provider`,
            { provider: evt.provider, label: evt.label || evt.provider, recoverable: true, error: evt.reason || 'Provider failed — switching' }
          ),
        });
      } else if (evt.type === 'stream_reset') {
        if (diagramTracker) diagramTracker.reset();
        writeSse(evt);
      }
    },
    onChunk: wantsSse ? (delta, providerId) => {
      if (delta) {
        const safeDelta = CogniCore.redactSecrets(delta).text;
        const ts = new Date().toISOString();
        // Normalized event + legacy token event for full backwards compatibility
        writeSse({
          requestId: effectiveReqId,
          type: 'text_delta',
          provider: providerId,
          delta: safeDelta,
          timestamp: ts,
        });
        writeSse({
          requestId: effectiveReqId,
          type: 'token',
          provider: providerId,
          text: safeDelta,
          timestamp: ts,
        });
        if (diagramTracker) diagramTracker.pushDelta(safeDelta);
      }
    } : null,
  });

  if (result.aborted) {
    if (lifecycle) lifecycle.cancel('client_disconnected');
    if (wantsSse) { writeSse({ type: 'done', requestId: result.requestId }); return res.end(); }
    return;
  }

  if (result.duplicate) {
    return res.status(409).json({ error: 'duplicate_request', text: result.text, requestId: result.requestId });
  }

  if (result.ok) {
    if (lifecycle) {
      lifecycle.setProviderState(result.provider, result.label, CogniCore.PROVIDER_STATES.COMPLETED, 'Completed');
      lifecycle.setStage('coordinating', 'completed', result.switchedProvider ? 'Switched provider seamlessly' : 'Provider responded');
      lifecycle.setStage('generating', 'completed', 'Answer generated');
      lifecycle.complete('Response ready');
    }
    const typedBlocks = parseTextToTypedBlocks(result.text);
    const citationCheck = shouldRunLiveResearch ? validateResponseCitations(result.text, verifiedSources) : null;
    const latencyMs = Date.now() - requestStartedAt;
    if (wantsSse) {
      if (!result.emittedDuringStream) {
        writeSse({ requestId: result.requestId, type: 'text_delta', provider: result.provider, delta: result.text, timestamp: new Date().toISOString() });
        writeSse({ requestId: result.requestId, type: 'token', provider: result.provider, text: result.text, timestamp: new Date().toISOString() });
        if (diagramTracker) diagramTracker.pushDelta(result.text);
      }
      if (diagramTracker) diagramTracker.finish();
      writeSse({
        requestId: result.requestId,
        type: 'metadata',
        provider: result.provider,
        label: result.label || result.provider,
        model: result.model || '',
        blockCount: Array.isArray(typedBlocks) ? typedBlocks.length : 0,
        usage: result.usage || null,
        switchedProvider: Boolean(result.switchedProvider),
        verifiedSources,
        researchStats: researchReport ? researchReport.stats : null,
        unverifiedCitations: citationCheck ? citationCheck.unverifiedUrls : [],
        browsingDisabled: Boolean(researchReport && researchReport.browsingDisabled),
        latencyMs,
        timestamp: new Date().toISOString(),
      });
      writeSse({
        requestId: result.requestId,
        type: 'final',
        text: result.text,
        blocks: typedBlocks,
        provider: result.provider,
        label: result.label || result.provider,
        model: result.model,
        usage: result.usage,
        verifiedSources,
        researchStats: researchReport ? researchReport.stats : null,
        unverifiedCitations: citationCheck ? citationCheck.unverifiedUrls : [],
        browsingDisabled: Boolean(researchReport && researchReport.browsingDisabled),
        latencyMs,
        switchedProvider: result.switchedProvider,
        snapshot: lifecycle ? lifecycle.getSnapshot() : null,
      });
      writeSse({
        type: 'response_complete',
        ...makeEventMeta(
          'response_completed',
          'response',
          'response',
          'completed',
          `Completed in ${(latencyMs / 1000).toFixed(1)}s`,
          { provider: result.provider, label: result.label || result.provider, model: result.model || '', usage: result.usage || null, latencyMs, switchedProvider: Boolean(result.switchedProvider) }
        ),
      });
      writeSse('[DONE]');
      return res.end();
    }
    return res.status(200).json({
      text: result.text,
      blocks: typedBlocks,
      requestId: result.requestId,
      provider: result.provider,
      model: result.model,
      usage: result.usage,
      verifiedSources,
      researchStats: researchReport ? researchReport.stats : null,
      unverifiedCitations: citationCheck ? citationCheck.unverifiedUrls : [],
      browsingDisabled: Boolean(researchReport && researchReport.browsingDisabled),
      switchedProvider: result.switchedProvider,
      snapshot: lifecycle ? lifecycle.getSnapshot() : null,
    });
  }

  const errMsg = result.text || 'Live upstream AI providers are currently unreachable. Please retry in a moment.';
  if (wantsSse) {
    writeSse({ requestId: result.requestId, type: 'error', status: 'failed', error: errMsg, timestamp: new Date().toISOString() });
    return res.end();
  }
  return res.status(result.status || 502).json({
    error: result.error || 'unavailable',
    text: errMsg,
    requestId: result.requestId,
    snapshot: lifecycle ? lifecycle.getSnapshot() : null,
  });
};

module.exports.order = order;
module.exports.providers = providers;
module.exports.router = router;
module.exports.providerBreakers = router.healthMap;
module.exports.createGeminiAdapter = createGeminiAdapter;
module.exports.createOpenAIAdapter = createOpenAIAdapter;
module.exports.createOpenAICompatibleAdapter = createOpenAICompatibleAdapter;
module.exports.catalog = catalog;
