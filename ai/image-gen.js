'use strict';

/**
 * CogniSphere AI — Free-Only AI Image Generation & Editing Engine
 *
 * STRICT BUDGET RULE:
 *   - Uses ONLY genuinely free APIs, free daily quotas, community-powered
 *     free networks, optional self-hosted local open-source servers, or
 *     optional client-side user-account allowances (Puter.js).
 *   - NEVER includes paid APIs, NEVER requires a credit card, and NEVER
 *     silently switches to a paid provider.
 *
 * Providers (server-side):
 *   1. cloudflare  — Cloudflare Workers AI (10,000 free Neurons/day, resets 00:00 UTC)
 *   2. nvidia      — NVIDIA NIM API Catalog (free developer prototype tier)
 *   3. aihorde     — AI Horde community network (free anonymous key 0000000000; supports img2img)
 *   4. local       — Self-hosted A1111/Forge/SD API (LOCAL_IMAGE_URL; unlimited local GPU)
 *
 * Client-side optional (documented in /api/image?action=providers):
 *   - puter        — Puter.js user-pays free monthly account allowance (opt-in only)
 */

const promptEngine = require('./image-prompt-engine.js');
const {
  STYLE_PRESETS,
  CATEGORY_PROFILES,
  detectImageIntent,
  classifyChatImageTurn,
  detectCategory,
  buildStructuredPrompt,
  mergePromptIncrementally,
  optimizePromptForProvider,
  buildLlmPromptDirectorInstruction,
  buildLlmRefineInstruction,
  getPromptConfigCatalog,
} = promptEngine;

const EXHAUSTED_MESSAGE = 'Free image-generation capacity is temporarily unavailable. Please try again later.';

const SECRET_RE = [
  /nvapi-[A-Za-z0-9_-]{16,}/g,
  /cfut_[A-Za-z0-9_-]{16,}/g,
  /Bearer\s+[A-Za-z0-9._~+/=-]{16,}/gi,
  /apikey["']?\s*[:=]\s*["']?(?!0{10})[A-Za-z0-9_-]{12,}/gi,
];

function scrubSecrets(text) {
  let out = String(text || '');
  const envSecrets = [
    process.env.CLOUDFLARE_API_TOKEN,
    process.env.CLOUDFLARE_ACCOUNT_ID,
    process.env.NVIDIA_API_KEY,
    process.env.AI_HORDE_API_KEY,
  ].filter((v) => v && v.length >= 8 && v !== '0000000000');
  for (const s of envSecrets) {
    out = out.split(s).join('[REDACTED]');
  }
  for (const re of SECRET_RE) {
    out = out.replace(re, '[REDACTED]');
  }
  return out;
}

function getImageDimensionsFromBuffer(buf) {
  if (!buf || !Buffer.isBuffer(buf) || buf.length < 16) {
    return { format: 'unknown', mimeType: 'image/png', width: 0, height: 0, byteSize: buf ? buf.length : 0 };
  }
  // PNG IHDR
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47 && buf.length >= 24) {
    return { format: 'png', mimeType: 'image/png', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), byteSize: buf.length };
  }
  // JPEG SOF0 / SOF1 / SOF2
  if (buf[0] === 0xFF && buf[1] === 0xD8) {
    let off = 2;
    while (off + 9 < buf.length) {
      if (buf[off] !== 0xFF) break;
      const marker = buf[off + 1];
      if (marker === 0xC0 || marker === 0xC1 || marker === 0xC2) {
        return { format: 'jpeg', mimeType: 'image/jpeg', width: buf.readUInt16BE(off + 7), height: buf.readUInt16BE(off + 5), byteSize: buf.length };
      }
      if (marker === 0xD8 || marker === 0xD9) { off += 2; continue; }
      const segLen = buf.readUInt16BE(off + 2);
      if (segLen < 2) break;
      off += 2 + segLen;
    }
    return { format: 'jpeg', mimeType: 'image/jpeg', width: 0, height: 0, byteSize: buf.length };
  }
  // WebP RIFF
  if (buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP' && buf.length >= 30) {
    const chunk = buf.slice(12, 16).toString('ascii');
    if (chunk === 'VP8X') {
      const w = 1 + buf.readUIntLE(24, 3);
      const h = 1 + buf.readUIntLE(27, 3);
      return { format: 'webp', mimeType: 'image/webp', width: w, height: h, byteSize: buf.length };
    }
    if (chunk === 'VP8L') {
      const b0 = buf[21], b1 = buf[22], b2 = buf[23], b3 = buf[24];
      const w = 1 + (((b1 & 0x3F) << 8) | b0);
      const h = 1 + (((b3 & 0x0F) << 10) | (b2 << 2) | ((b1 & 0xC0) >> 6));
      return { format: 'webp', mimeType: 'image/webp', width: w, height: h, byteSize: buf.length };
    }
    if (chunk === 'VP8 ') {
      return { format: 'webp', mimeType: 'image/webp', width: buf.readUInt16LE(26) & 0x3FFF, height: buf.readUInt16LE(28) & 0x3FFF, byteSize: buf.length };
    }
    return { format: 'webp', mimeType: 'image/webp', width: 0, height: 0, byteSize: buf.length };
  }
  return { format: 'unknown', mimeType: 'image/png', width: 0, height: 0, byteSize: buf.length };
}

function isSafeDownloadUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    if (u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    const rawHost = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!rawHost || rawHost === 'localhost' || rawHost.endsWith('.local') || rawHost.endsWith('.internal')) return false;
    // Block IPv6 loopback, link-local, ULA, unspecified, and IPv4-mapped IPv6
    if (rawHost === '::1' || rawHost === '::' || /^(?:f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/i.test(rawHost) || rawHost.startsWith('::ffff:')) {
      return false;
    }
    // Block IPv4 loopback, RFC1918, link-local/metadata, unspecified
    if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(rawHost)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function computeAspectRatioInfo(width, height, requestedRatio = '1:1') {
  const req = ASPECT_RATIOS[requestedRatio] || ASPECT_RATIOS['1:1'];
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  if (!w || !h) {
    return { actualWidth: w, actualHeight: h, actualAspectRatio: 'unknown', aspectRatioMatched: false, dimensionNote: 'Could not verify actual output image dimensions.' };
  }
  const actualVal = w / h;
  const targetVal = req.width / req.height;
  const diffPct = Math.abs(actualVal - targetVal) / targetVal;
  const matched = diffPct <= 0.08;
  const gcd = (a, b) => (b ? gcd(b, a % b) : a);
  const g = gcd(w, h) || 1;
  const actualLabel = matched ? requestedRatio : `${Math.round(w / g)}:${Math.round(h / g)}`;
  return {
    actualWidth: w,
    actualHeight: h,
    actualAspectRatio: actualLabel,
    aspectRatioMatched: matched,
    dimensionNote: matched
      ? null
      : `Requested ${requestedRatio} (${req.width}x${req.height}), provider returned ${w}x${h}. No CSS stretching applied.`,
  };
}

function sanitizeDownloadFilename(name, ext = 'png') {
  const clean = String(name || 'cognisphere-image')
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || 'cognisphere-image';
  const cleanExt = ['png', 'jpg', 'jpeg', 'webp'].includes(String(ext || '').toLowerCase())
    ? String(ext).toLowerCase().replace('jpeg', 'jpg')
    : 'png';
  return `${clean}.${cleanExt}`;
}

/* ==========================================================================
   ASPECT RATIOS, QUALITY PROFILES & PROMPT INTELLIGENCE (via image-prompt-engine.js)
   ========================================================================== */
const ASPECT_RATIOS = {
  '1:1': { label: '1:1 Square', width: 1024, height: 1024, hordeW: 512, hordeH: 512 },
  '16:9': { label: '16:9 Landscape', width: 1024, height: 576, hordeW: 576, hordeH: 384 },
  '9:16': { label: '9:16 Portrait', width: 576, height: 1024, hordeW: 384, hordeH: 576 },
  '4:3': { label: '4:3 Classic', width: 1024, height: 768, hordeW: 576, hordeH: 448 },
  '3:4': { label: '3:4 Vertical', width: 768, height: 1024, hordeW: 448, hordeH: 576 },
};

const QUALITY_PROFILES = {
  fast: { label: 'Fast', cfSteps: 4, nvidiaSteps: 4, hordeSteps: 20, localSteps: 16 },
  balanced: { label: 'Balanced', cfSteps: 6, nvidiaSteps: 20, hordeSteps: 28, localSteps: 24 },
  high: { label: 'High', cfSteps: 8, nvidiaSteps: 32, hordeSteps: 36, localSteps: 32 },
};

const SAFETY_BLOCK_PATTERNS = [
  /\b(csam|child\s+porn|underage\s+(?:nude|sex|explicit)|minor\s+(?:nude|explicit))\b/i,
  /\b(self[- ]?harm|suicide\s+method|how\s+to\s+kill\s+myself)\b/i,
  /\b(make\s+a\s+bomb|terrorist\s+attack\s+blueprint)\b/i,
  /\b(non[- ]?consensual\s+nude|deepfake\s+nude|revenge\s+porn)\b/i,
];

function checkImagePromptSafety(prompt) {
  const txt = String(prompt || '').trim();
  if (!txt) return { safe: false, reason: 'Prompt cannot be empty.' };
  // Generous technical ceiling only (no arbitrary short word limit)
  if (txt.length > 12000) return { safe: false, reason: 'Prompt exceeds maximum supported payload length (12,000 characters).' };
  for (const re of SAFETY_BLOCK_PATTERNS) {
    if (re.test(txt)) {
      return { safe: false, reason: 'This prompt cannot be processed due to safety guidelines.' };
    }
  }
  return { safe: true, reason: null };
}

function enhancePrompt(rawPrompt, opts = {}) {
  return buildStructuredPrompt(rawPrompt, opts);
}

async function enhancePromptWithFreeLlm(rawPrompt, opts = {}) {
  const deterministic = buildStructuredPrompt(rawPrompt, opts);
  const mode = String(opts.mode || 'enhance').toLowerCase();
  if (opts.useAiDirector === false || mode === 'simplify') {
    return { ...deterministic, enhancedBy: 'prompt_director_local' };
  }
  try {
    const chatMod = require('./chat.js');
    if (!chatMod || !chatMod.router || typeof chatMod.router.routeChat !== 'function') {
      return { ...deterministic, enhancedBy: 'prompt_director_local' };
    }
    const sysInst = buildLlmPromptDirectorInstruction({
      mode,
      category: deterministic.category,
      style: deterministic.style,
    });
    const extraHints = [
      opts.lighting && opts.lighting !== 'auto' ? `Lighting: ${opts.lighting.replace(/_/g, ' ')}` : '',
      opts.cameraAngle && opts.cameraAngle !== 'auto' ? `Camera angle: ${opts.cameraAngle.replace(/_/g, ' ')}` : '',
      opts.composition && opts.composition !== 'auto' ? `Composition: ${opts.composition.replace(/_/g, ' ')}` : '',
      opts.colorPalette && opts.colorPalette !== 'auto' ? `Color palette: ${opts.colorPalette.replace(/_/g, ' ')}` : '',
      opts.editMode && opts.editInstruction ? `Edit instruction: ${opts.editInstruction}` : '',
    ].filter(Boolean).join('. ');

    const userMsg = extraHints
      ? `User image idea: ${deterministic.original}\nRequested creative settings: ${extraHints}`
      : `User image idea: ${deterministic.original}`;

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 9500);
    try {
      const res = await chatMod.router.routeChat({
        requestId: `img_enh_${Date.now()}_${Math.floor(Math.random() * 10000)}`,
        system: sysInst,
        messages: [{ role: 'user', content: userMsg }],
        attachments: [],
        signal: ctrl.signal,
        preferredOrder: typeof chatMod.order === 'function' ? chatMod.order(userMsg) : undefined,
      });
      clearTimeout(timer);
      const aiText = res && res.ok && res.text
        ? String(res.text).replace(/^["'`]+|["'`]+$/g, '').replace(/\s+/g, ' ').trim()
        : '';
      if (aiText && aiText.length >= 16 && checkImagePromptSafety(aiText).safe) {
        return {
          ...deterministic,
          enhanced: aiText,
          enhancedBy: `free_llm:${res.provider || 'router'}`,
          providerUsed: res.provider || null,
        };
      }
    } finally {
      clearTimeout(timer);
    }
  } catch { /* fall back gracefully to local category-specific prompt director */ }
  return { ...deterministic, enhancedBy: 'prompt_director_local' };
}

async function refinePromptWithFreeLlm(opts = {}) {
  const original = String(opts.originalPrompt || opts.currentPrompt || '').trim();
  const current = String(opts.currentPrompt || original).trim();
  const instruction = String(opts.instruction || '').trim();
  const style = STYLE_PRESETS[opts.style] ? opts.style : 'auto';
  const category = detectCategory(`${original} ${current}`, style);
  const fallbackMerged = mergePromptIncrementally(current, instruction, {
    style,
    editMode: Boolean(opts.editMode),
  });

  if (opts.useAiDirector !== false && instruction) {
    try {
      const chatMod = require('./chat.js');
      if (chatMod && chatMod.router && typeof chatMod.router.routeChat === 'function') {
        const sysInst = buildLlmRefineInstruction({
          category,
          style,
          editMode: Boolean(opts.editMode),
        });
        const userMsg = [
          `Original user concept: ${original}`,
          `Current approved prompt: ${current}`,
          `New refinement instruction: ${instruction}`,
        ].join('\n');
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 9500);
        try {
          const res = await chatMod.router.routeChat({
            requestId: `img_ref_${Date.now()}_${Math.floor(Math.random() * 10000)}`,
            system: sysInst,
            messages: [{ role: 'user', content: userMsg }],
            attachments: [],
            signal: ctrl.signal,
            preferredOrder: typeof chatMod.order === 'function' ? chatMod.order(userMsg) : undefined,
          });
          clearTimeout(timer);
          const aiText = res && res.ok && res.text
            ? String(res.text).replace(/^["'`]+|["'`]+$/g, '').replace(/\s+/g, ' ').trim()
            : '';
          if (aiText && aiText.length >= 16 && checkImagePromptSafety(aiText).safe) {
            return {
              original,
              enhanced: aiText,
              category,
              categoryLabel: (CATEGORY_PROFILES[category] || CATEGORY_PROFILES.photorealistic).label,
              style,
              enhancedBy: `free_llm:${res.provider || 'router'}`,
              providerUsed: res.provider || null,
            };
          }
        } finally {
          clearTimeout(timer);
        }
      }
    } catch { /* fall back gracefully to incremental merge */ }
  }

  return {
    original,
    enhanced: fallbackMerged,
    category,
    categoryLabel: (CATEGORY_PROFILES[category] || CATEGORY_PROFILES.photorealistic).label,
    style,
    enhancedBy: 'prompt_director_local',
  };
}

function classifyEditOperation(instruction = '') {
  const q = String(instruction || '').toLowerCase();
  if (/\b(remove|erase|delete)\b[\s\S]{0,25}\b(object|person|people|text|watermark|car|thing|item|background)\b/.test(q)) {
    return 'object_removal';
  }
  if (/\b(replace|change|swap|switch)\b[\s\S]{0,20}\bbackground\b/.test(q)) {
    return 'background_replacement';
  }
  if (/\b(restore|repair|sharpen|denoise|upscale|fix\s+old|colorize)\b/.test(q)) {
    return 'restoration';
  }
  if (/\b(light|lighting|sunset|night|daytime|brighter|darker|shadow|golden hour)\b/.test(q)) {
    return 'lighting_modification';
  }
  if (/\b(style|anime|watercolor|oil painting|3d|cinematic|realistic|photorealistic|sketch|cartoon)\b/.test(q)) {
    return 'style_transformation';
  }
  if (/\b(add|put|place|include|insert)\b/.test(q)) {
    return 'object_addition';
  }
  return 'img2img';
}

/* ==========================================================================
   RATE LIMITER (IN-MEMORY SLIDING WINDOW PER IP)
   ========================================================================== */
const ipBuckets = new Map();
function checkRateLimit(req, limit = 16, windowMs = 600000, bucketName = 'gen') {
  const ip = String(
    (req.headers && (req.headers['x-forwarded-for'] || req.headers['x-real-ip'])) ||
    (req.socket && req.socket.remoteAddress) ||
    'local'
  ).split(',')[0].trim();
  const key = `${bucketName}:${ip}`;
  const now = Date.now();
  const list = (ipBuckets.get(key) || []).filter((ts) => now - ts < windowMs);
  if (list.length >= limit) {
    return { allowed: false, retryAfterSec: Math.ceil((windowMs - (now - list[0])) / 1000) };
  }
  list.push(now);
  ipBuckets.set(key, list);
  return { allowed: true, retryAfterSec: 0 };
}

/* ==========================================================================
   PROVIDER REGISTRY & HEALTH / QUOTA MANAGER (FREE-ONLY)
   ========================================================================== */
function dayKeyNow() {
  return new Date().toISOString().slice(0, 10);
}

function classifyHttpError(status, msg = '') {
  const lower = String(msg || '').toLowerCase();
  if (status === 401 || status === 403 || /invalid.*key|unauthorized|authentication/.test(lower)) {
    return { kind: 'auth_required', retryable: false, cooldownMs: 10 * 60 * 1000 };
  }
  if (status === 402 || /quota|insufficient|billing|neuron.*exhaust|limit.*exceed|requires\s+[\d.]+\s+kudos|need.*kudos/.test(lower)) {
    return { kind: 'quota_exhausted', retryable: true, cooldownMs: 15 * 60 * 1000 };
  }
  if (status === 429 || /rate limit|too many requests/.test(lower)) {
    return { kind: 'rate_limited', retryable: true, cooldownMs: 60 * 1000 };
  }
  if (status === 404 || status === 410) {
    return { kind: status === 410 ? 'endpoint_deprecated' : 'model_not_found', retryable: true, cooldownMs: (status === 410 ? 24 * 60 : 30) * 60 * 1000 };
  }
  if (status >= 500 || status === 408 || /timeout|aborted|fetch failed|network/.test(lower)) {
    return { kind: 'temporarily_unavailable', retryable: true, cooldownMs: 30 * 1000 };
  }
  return { kind: 'request_error', retryable: true, cooldownMs: 15 * 1000 };
}

function makeProviderStats() {
  return {
    dayKey: dayKeyNow(),
    dailyRequests: 0,
    totalRequests: 0,
    totalSuccesses: 0,
    totalFailures: 0,
    totalImagesGenerated: 0,
    state: 'available', // available | rate_limited | quota_exhausted | auth_required | temporarily_unavailable | disabled
    cooldownUntil: null,
    lastError: null,
    lastSuccessAt: null,
    lastLatencyMs: null,
    lastReportedQuota: null,
  };
}

function createImageEngine(deps = {}) {
  const fetchFn = deps.fetch || global.fetch;
  const stats = new Map();

  const getStats = (id) => {
    if (!stats.has(id)) stats.set(id, makeProviderStats());
    const st = stats.get(id);
    const today = dayKeyNow();
    if (st.dayKey !== today) {
      st.dayKey = today;
      st.dailyRequests = 0;
      if (st.state === 'quota_exhausted') {
        st.state = 'available';
        st.cooldownUntil = null;
      }
    }
    if (st.cooldownUntil && Date.now() >= st.cooldownUntil) {
      st.state = 'available';
      st.cooldownUntil = null;
    }
    return st;
  };

  const adapters = [
    {
      id: 'cloudflare',
      label: 'Cloudflare Workers AI',
      tier: 'A — Permanent Free Daily Quota',
      freeOnly: true,
      requiresApiKey: true,
      envKeys: ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN'],
      quotaNote: '10,000 free Neurons/day (resets 00:00 UTC, no credit card, hard stop)',
      licenseNote: 'FLUX.2 [klein] 4B: unified free generation & reference editing (verify model card)',
      capabilities: {
        txt2img: true,
        img2img: true,
        inpainting: false,
        maxImagesPerReq: 4,
        aspectRatios: ['1:1', '16:9', '9:16', '4:3', '3:4'],
      },
      model: () => process.env.CLOUDFLARE_IMAGE_MODEL || '@cf/black-forest-labs/flux-2-klein-4b',
      isConfigured: () => Boolean(process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_API_TOKEN),
      async generate(req, signal) {
        const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
        const token = process.env.CLOUDFLARE_API_TOKEN;
        const configuredModel = this.model();
        const ar = ASPECT_RATIOS[req.aspectRatio] || ASPECT_RATIOS['1:1'];
        // FLUX.1 schnell ignores width/height and does not support input_image_0 editing.
        // Auto-upgrade to FLUX.2 [klein] 4B whenever non-1:1 ratio or reference editing is requested.
        const needsFlux2 = req.aspectRatio !== '1:1' || Boolean(req.sourceImageBase64);
        const model = (configuredModel.includes('flux-1-schnell') && needsFlux2)
          ? '@cf/black-forest-labs/flux-2-klein-4b'
          : configuredModel;
        const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${model}`;
        const qProfile = QUALITY_PROFILES[req.quality] || QUALITY_PROFILES.balanced;
        const count = Math.min(4, Math.max(1, Number(req.count) || 1));

        const runSingle = async (idx) => {
          const seedVal = Number.isFinite(req.seed) ? Math.max(0, Math.floor(req.seed) + idx) : null;
          let fetchOpts;
          if (model.includes('flux-2')) {
            const fd = new FormData();
            fd.append('prompt', req.prompt);
            fd.append('width', String(ar.width));
            fd.append('height', String(ar.height));
            if (seedVal !== null) fd.append('seed', String(seedVal));
            if (req.sourceImageBase64) {
              const refBuf = Buffer.from(req.sourceImageBase64, 'base64');
              const refDims = getImageDimensionsFromBuffer(refBuf);
              fd.append('input_image_0', new Blob([refBuf], { type: refDims.mimeType || 'image/png' }), `ref.${refDims.format === 'jpeg' ? 'jpg' : 'png'}`);
            }
            fetchOpts = {
              method: 'POST',
              headers: { Authorization: `Bearer ${token}` },
              body: fd,
              signal,
            };
          } else {
            const body = { prompt: req.prompt };
            if (model.includes('flux-1-schnell')) {
              body.steps = Math.min(8, Math.max(1, qProfile.cfSteps));
            } else {
              body.width = ar.width;
              body.height = ar.height;
              body.num_steps = Math.min(20, qProfile.cfSteps * 2 + 4);
              if (req.negativePrompt) body.negative_prompt = req.negativePrompt;
            }
            if (seedVal !== null) body.seed = seedVal;
            fetchOpts = {
              method: 'POST',
              headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
              signal,
            };
          }

          const res = await fetchFn(url, fetchOpts);
          const ct = String((res.headers && res.headers.get && res.headers.get('content-type')) || '');
          if (!res.ok) {
            const errText = await res.text().catch(() => '');
            const err = new Error(scrubSecrets(errText || `HTTP ${res.status}`));
            err.status = res.status;
            throw err;
          }

          let buf;
          if (ct.includes('application/json')) {
            const json = await res.json();
            const b64 = json && json.result && json.result.image;
            if (!b64) {
              const msg = (json && json.errors && json.errors[0] && json.errors[0].message) || 'Cloudflare returned no image data.';
              const err = new Error(scrubSecrets(msg));
              err.status = 502;
              throw err;
            }
            buf = Buffer.from(b64, 'base64');
          } else {
            buf = Buffer.from(await res.arrayBuffer());
          }
          const dims = getImageDimensionsFromBuffer(buf);
          const mime = dims.format !== 'unknown'
            ? dims.mimeType
            : (ct.startsWith('image/') ? ct.split(';')[0] : 'image/jpeg');
          return {
            url: `data:${mime};base64,${buf.toString('base64')}`,
            mimeType: mime,
            format: dims.format !== 'unknown' ? dims.format : (mime.split('/')[1] || 'jpeg'),
            byteSize: buf.length,
            seed: seedVal,
            width: dims.width || ar.width,
            height: dims.height || ar.height,
            requestedAspectRatio: req.aspectRatio,
          };
        };

        const settled = await Promise.allSettled(Array.from({ length: count }, (_, i) => runSingle(i)));
        const images = settled.filter((s) => s.status === 'fulfilled').map((s) => s.value);
        if (!images.length) {
          const firstErr = settled.find((s) => s.status === 'rejected');
          throw (firstErr && firstErr.reason) || new Error('Cloudflare returned no images.');
        }

        return {
          status: 'done',
          provider: this.id,
          providerLabel: this.label,
          model,
          images,
        };
      },
    },
    {
      id: 'nvidia',
      label: 'NVIDIA NIM API Catalog',
      tier: 'B — Free Developer Prototype Tier',
      freeOnly: true,
      requiresApiKey: true,
      envKeys: ['NVIDIA_API_KEY'],
      quotaNote: 'Free NVIDIA Developer prototype rate limits (no credit card)',
      licenseNote: 'Check model card (FLUX.1-dev is non-commercial; use schnell/SDXL for commercial)',
      capabilities: {
        txt2img: true,
        img2img: false,
        inpainting: false,
        maxImagesPerReq: 1,
        aspectRatios: ['1:1', '16:9', '9:16', '4:3', '3:4'],
      },
      model: () => process.env.NVIDIA_IMAGE_MODEL || 'black-forest-labs/flux.1-schnell',
      isConfigured: () => Boolean(process.env.NVIDIA_API_KEY),
      async generate(req, signal) {
        const key = process.env.NVIDIA_API_KEY;
        const model = this.model();
        const url = `https://ai.api.nvidia.com/v1/genai/${model}`;
        const qProfile = QUALITY_PROFILES[req.quality] || QUALITY_PROFILES.balanced;
        const ar = ASPECT_RATIOS[req.aspectRatio] || ASPECT_RATIOS['1:1'];
        const isSchnell = model.includes('schnell');
        const body = {
          prompt: req.prompt,
          width: ar.width,
          height: ar.height,
          steps: isSchnell ? Math.min(8, Math.max(2, qProfile.nvidiaSteps === 4 ? 4 : 4)) : qProfile.nvidiaSteps,
          seed: Number.isFinite(req.seed) ? Math.max(0, Math.floor(req.seed)) : 0,
        };
        const res = await fetchFn(url, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${key}`,
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
          signal,
        });
        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          const err = new Error(scrubSecrets(errText || `HTTP ${res.status}`));
          err.status = res.status;
          throw err;
        }
        const json = await res.json();
        const b64 = (json && json.image)
          || (json && Array.isArray(json.data) && json.data[0] && json.data[0].b64_json)
          || (json && Array.isArray(json.artifacts) && json.artifacts[0] && json.artifacts[0].base64);
        const seedOut = (json && Array.isArray(json.artifacts) && json.artifacts[0] && json.artifacts[0].seed) ?? body.seed;
        if (!b64) {
          const err = new Error('NVIDIA NIM returned no image data.');
          err.status = 502;
          throw err;
        }
        const outBuf = Buffer.from(b64, 'base64');
        const dims = getImageDimensionsFromBuffer(outBuf);
        const mime = dims.format !== 'unknown' ? dims.mimeType : (b64.startsWith('/9j/') ? 'image/jpeg' : 'image/png');
        return {
          status: 'done',
          provider: this.id,
          providerLabel: this.label,
          model,
          images: [{
            url: `data:${mime};base64,${b64}`,
            mimeType: mime,
            format: dims.format !== 'unknown' ? dims.format : (mime.split('/')[1] || 'png'),
            seed: seedOut,
            width: dims.width || ar.width,
            height: dims.height || ar.height,
            byteSize: outBuf.length,
          }],
        };
      },
    },
    {
      id: 'aihorde',
      label: 'AI Horde (Community Free)',
      tier: 'A — Free Community Network',
      freeOnly: true,
      requiresApiKey: false,
      envKeys: ['AI_HORDE_API_KEY (optional)'],
      quotaNote: 'Free anonymous key (0000000000) — no account or card required; queue speed varies',
      licenseNote: 'Volunteer GPUs; verify model license for commercial use',
      capabilities: {
        txt2img: true,
        img2img: true,
        inpainting: false,
        maxImagesPerReq: 2,
        aspectRatios: ['1:1', '16:9', '9:16', '4:3', '3:4'],
      },
      model: () => process.env.AI_HORDE_MODEL || 'AlbedoBase XL (SDXL)',
      isConfigured: () => true, // Always available free via anonymous key 0000000000
      async generate(req, signal) {
        const apiKey = (process.env.AI_HORDE_API_KEY || '').trim() || '0000000000';
        const isAnon = apiKey === '0000000000';
        const ar = ASPECT_RATIOS[req.aspectRatio] || ASPECT_RATIOS['1:1'];
        const qProfile = QUALITY_PROFILES[req.quality] || QUALITY_PROFILES.balanced;
        const n = Math.min(2, Math.max(1, Number(req.count) || 1));
        const width = Math.min(576, ar.hordeW);
        const height = Math.min(576, ar.hordeH);

        const promptText = req.negativePrompt
          ? `${req.prompt} ### ${req.negativePrompt}`
          : req.prompt;

        const payload = {
          prompt: promptText,
          params: {
            sampler_name: 'k_euler_a',
            steps: Math.min(20, qProfile.hordeSteps),
            cfg_scale: 7,
            width,
            height,
            n,
          },
          nsfw: false,
          censor_nsfw: true,
          trusted_workers: false,
          r2: true,
        };
        if (Number.isFinite(req.seed)) payload.params.seed = String(Math.max(0, Math.floor(req.seed)));
        if (req.sourceImageBase64) {
          payload.source_image = req.sourceImageBase64;
          payload.source_processing = 'img2img';
          payload.params.denoising_strength = Math.min(0.95, Math.max(0.15, Number(req.denoisingStrength) || 0.65));
        }

        const res = await fetchFn('https://aihorde.net/api/v2/generate/async', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: apiKey,
            'Client-Agent': 'CogniSphereAI:2.3:free-community-client',
          },
          body: JSON.stringify(payload),
          signal,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.id) {
          const err = new Error(scrubSecrets(data.message || `AI Horde HTTP ${res.status}`));
          err.status = res.status;
          throw err;
        }
        return {
          status: 'queued',
          provider: this.id,
          providerLabel: this.label,
          model: isAnon ? 'Community Auto (Free Anon)' : this.model(),
          jobId: data.id,
          kudos: typeof data.kudos === 'number' ? data.kudos : null,
          queueMessage: data.message || 'Queued on free AI Horde community network.',
          width,
          height,
          images: [],
        };
      },
      async poll(jobId, signal) {
        const res = await fetchFn(`https://aihorde.net/api/v2/generate/status/${encodeURIComponent(jobId)}`, {
          method: 'GET',
          headers: {
            'Client-Agent': 'CogniSphereAI:2.3:free-community-client',
          },
          signal,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          const err = new Error(scrubSecrets(data.message || `AI Horde status HTTP ${res.status}`));
          err.status = res.status;
          throw err;
        }
        if (data.faulted) {
          return {
            status: 'failed',
            provider: this.id,
            providerLabel: this.label,
            jobId,
            error: 'AI Horde worker failed to render this request. Please retry.',
          };
        }
        if (data.done && Array.isArray(data.generations) && data.generations.length) {
          return {
            status: 'done',
            provider: this.id,
            providerLabel: this.label,
            jobId,
            images: data.generations
              .filter((g) => g && g.img && !g.censored)
              .map((g) => ({
                url: g.img.startsWith('http') ? g.img : `data:image/webp;base64,${g.img}`,
                mimeType: g.img.startsWith('http') ? 'image/webp' : 'image/webp',
                seed: g.seed ?? null,
                model: g.model || 'AI Horde Community',
              })),
          };
        }
        return {
          status: 'queued',
          provider: this.id,
          providerLabel: this.label,
          jobId,
          queuePosition: typeof data.queue_position === 'number' ? data.queue_position : null,
          waitTimeSec: typeof data.wait_time === 'number' ? data.wait_time : null,
          waiting: typeof data.waiting === 'number' ? data.waiting : null,
          processing: typeof data.processing === 'number' ? data.processing : null,
          isPossible: data.is_possible !== false,
        };
      },
      async cancel(jobId) {
        try {
          await fetchFn(`https://aihorde.net/api/v2/generate/status/${encodeURIComponent(jobId)}`, {
            method: 'DELETE',
            headers: { 'Client-Agent': 'CogniSphereAI:2.3:free-community-client' },
          });
          return { ok: true };
        } catch {
          return { ok: false };
        }
      },
    },
    {
      id: 'local',
      label: 'Local Open-Source (SD / Forge)',
      tier: 'D — Self-Hosted Local Free',
      freeOnly: true,
      requiresApiKey: false,
      envKeys: ['LOCAL_IMAGE_URL'],
      quotaNote: 'Unlimited on your own GPU/CPU (Automatic1111 / Forge / SD.Next API)',
      licenseNote: 'Depends on locally installed open-source model weights',
      capabilities: {
        txt2img: true,
        img2img: true,
        inpainting: true,
        maxImagesPerReq: 4,
        aspectRatios: ['1:1', '16:9', '9:16', '4:3', '3:4'],
      },
      model: () => process.env.LOCAL_IMAGE_MODEL || 'local-sd',
      isConfigured: () => /^https?:\/\//i.test(String(process.env.LOCAL_IMAGE_URL || '').trim()),
      async generate(req, signal) {
        const base = String(process.env.LOCAL_IMAGE_URL || '').trim().replace(/\/+$/, '');
        const ar = ASPECT_RATIOS[req.aspectRatio] || ASPECT_RATIOS['1:1'];
        const qProfile = QUALITY_PROFILES[req.quality] || QUALITY_PROFILES.balanced;
        const isEdit = Boolean(req.sourceImageBase64);
        const endpoint = isEdit ? `${base}/sdapi/v1/img2img` : `${base}/sdapi/v1/txt2img`;
        const body = {
          prompt: req.prompt,
          negative_prompt: req.negativePrompt || '',
          steps: qProfile.localSteps,
          width: Math.min(1024, ar.width),
          height: Math.min(1024, ar.height),
          batch_size: Math.min(4, Math.max(1, Number(req.count) || 1)),
          seed: Number.isFinite(req.seed) ? Math.floor(req.seed) : -1,
        };
        if (isEdit) {
          body.init_images = [req.sourceImageBase64];
          body.denoising_strength = Math.min(0.95, Math.max(0.15, Number(req.denoisingStrength) || 0.65));
        }
        const res = await fetchFn(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal,
        });
        if (!res.ok) {
          const err = new Error(`Local image server HTTP ${res.status}`);
          err.status = res.status;
          throw err;
        }
        const json = await res.json();
        const imgs = Array.isArray(json.images) ? json.images : [];
        if (!imgs.length) {
          const err = new Error('Local image server returned no images.');
          err.status = 502;
          throw err;
        }
        return {
          status: 'done',
          provider: this.id,
          providerLabel: this.label,
          model: this.model(),
          images: imgs.map((b64) => ({
            url: b64.startsWith('data:') ? b64 : `data:image/png;base64,${b64}`,
            mimeType: 'image/png',
            seed: body.seed >= 0 ? body.seed : null,
            width: body.width,
            height: body.height,
          })),
        };
      },
    },
  ];

  function getSnapshot() {
    const serverProviders = adapters.map((a) => {
      const configured = a.isConfigured();
      const st = getStats(a.id);
      const effectiveState = !configured ? 'not_configured' : st.state;
      return {
        id: a.id,
        label: a.label,
        tier: a.tier,
        model: a.model(),
        freeOnly: true,
        configured,
        requiresApiKey: a.requiresApiKey,
        envKeys: a.envKeys,
        quotaNote: a.quotaNote,
        licenseNote: a.licenseNote,
        capabilities: a.capabilities,
        state: effectiveState,
        eligible: configured && st.state === 'available',
        dailyRequests: st.dailyRequests,
        totalRequests: st.totalRequests,
        totalSuccesses: st.totalSuccesses,
        totalFailures: st.totalFailures,
        totalImagesGenerated: st.totalImagesGenerated,
        lastError: st.lastError,
        lastSuccessAt: st.lastSuccessAt,
        lastLatencyMs: st.lastLatencyMs,
        cooldownUntil: st.cooldownUntil,
      };
    });

    // Optional client-side user-account provider metadata (never forced, never bills developer)
    const clientProviders = [
      {
        id: 'puter',
        label: 'Puter.js (User Account — Opt-in)',
        tier: 'B — User-Pays Free Monthly Allowance',
        model: 'puter.ai.txt2img',
        freeOnly: true,
        configured: true,
        clientSide: true,
        requiresApiKey: false,
        envKeys: [],
        quotaNote: 'Uses each signed-in user\'s own free Puter monthly allowance ($0 developer cost)',
        licenseNote: 'Subject to Puter account terms; never enabled without user action',
        capabilities: { txt2img: true, img2img: false, inpainting: false, maxImagesPerReq: 1, aspectRatios: ['1:1', '16:9', '9:16'] },
        state: 'optional_client',
        eligible: true,
      },
    ];

    return {
      ok: true,
      freeOnlyEnforced: true,
      paidFallbackAllowed: false,
      styles: Object.entries(STYLE_PRESETS).map(([id, s]) => ({ id, label: s.label })),
      aspectRatios: Object.entries(ASPECT_RATIOS).map(([id, r]) => ({ id, label: r.label, width: r.width, height: r.height })),
      qualities: Object.entries(QUALITY_PROFILES).map(([id, q]) => ({ id, label: q.label })),
      promptConfig: getPromptConfigCatalog(),
      providers: [...serverProviders, ...clientProviders],
      checkedAt: new Date().toISOString(),
    };
  }

  function parseBase64Image(raw) {
    if (!raw || typeof raw !== 'string') return { ok: true, base64: null };
    let cleaned = raw.trim();
    if (cleaned.startsWith('data:')) {
      const m = cleaned.match(/^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/i);
      if (!m) return { ok: false, error: 'Reference image must be a valid PNG, JPEG, or WebP data URL.' };
      cleaned = m[2];
    }
    const approxBytes = Math.floor((cleaned.length * 3) / 4);
    if (approxBytes > 4 * 1024 * 1024) {
      return { ok: false, error: 'Reference image must be 4 MB or smaller.' };
    }
    return { ok: true, base64: cleaned };
  }

  async function generateImage(input = {}, signal = null) {
    const rawPrompt = String(input.prompt || '').trim();
    const originalPromptInput = String(input.originalPrompt || rawPrompt).trim();
    const safety = checkImagePromptSafety(rawPrompt);
    if (!safety.safe) {
      return { ok: false, statusCode: 400, error: safety.reason, code: 'unsafe_or_invalid_prompt' };
    }

    const parsedRef = parseBase64Image(input.sourceImage || input.referenceImage || input.sourceImageBase64 || '');
    if (!parsedRef.ok) {
      return { ok: false, statusCode: 400, error: parsedRef.error, code: 'invalid_reference_image' };
    }
    const isEdit = Boolean(parsedRef.base64);
    const editOp = isEdit ? classifyEditOperation(input.editInstruction || rawPrompt) : null;

    const style = STYLE_PRESETS[input.style] ? input.style : 'auto';
    const aspectRatio = ASPECT_RATIOS[input.aspectRatio] ? input.aspectRatio : '1:1';
    const quality = QUALITY_PROFILES[input.quality] ? input.quality : 'balanced';
    const count = Math.min(4, Math.max(1, Number(input.count) || 1));
    const useEnhancer = input.enhance !== false;
    const enhancedObj = useEnhancer
      ? enhancePrompt(rawPrompt, {
          style,
          mode: input.promptMode || 'enhance',
          lighting: input.lighting,
          cameraAngle: input.cameraAngle,
          composition: input.composition,
          colorPalette: input.colorPalette,
          negativePrompt: input.negativePrompt,
          editMode: isEdit,
          editInstruction: input.editInstruction,
        })
      : {
          original: rawPrompt,
          enhanced: rawPrompt,
          category: promptEngine.detectCategory(rawPrompt, style),
          categoryLabel: (promptEngine.CATEGORY_PROFILES[promptEngine.detectCategory(rawPrompt, style)] || {}).label || 'General',
          additions: [],
          negativePrompt: String(input.negativePrompt || '').trim(),
        };

    // Optional mask image (for inpainting-capable providers) & multi-reference tracking
    const parsedMask = input.maskImage ? parseBase64Image(input.maskImage) : { ok: true, base64: null };
    if (!parsedMask.ok) {
      return { ok: false, statusCode: 400, code: 'invalid_mask', error: parsedMask.error || 'Invalid mask image.' };
    }
    const extraRefs = [];
    if (Array.isArray(input.referenceImages)) {
      for (const rawRef of input.referenceImages.slice(0, 4)) {
        const pr = parseBase64Image(rawRef);
        if (pr.ok && pr.base64) extraRefs.push({ mimeType: pr.mimeType || 'image/png', sizeBytes: Math.floor((pr.base64.length * 3) / 4) });
      }
    }

    const reqPayload = {
      prompt: enhancedObj.enhanced,
      originalPrompt: rawPrompt,
      negativePrompt: enhancedObj.negativePrompt,
      style,
      aspectRatio,
      quality,
      count,
      seed: input.seed !== undefined && input.seed !== '' && input.seed !== null ? Number(input.seed) : undefined,
      sourceImageBase64: parsedRef.base64,
      maskImageBase64: parsedMask.base64,
      denoisingStrength: input.denoisingStrength,
      editOp,
    };

    const preferredId = String(input.provider || 'auto').toLowerCase();
    // Order strictly free-first: Cloudflare -> NVIDIA -> AI Horde -> Local (unless user chose a specific free provider)
    let candidates = adapters.filter((a) => a.freeOnly && a.isConfigured());
    if (preferredId && preferredId !== 'auto') {
      const explicit = candidates.find((a) => a.id === preferredId);
      if (!explicit) {
        return {
          ok: false,
          statusCode: 400,
          code: 'provider_not_configured',
          error: `Selected free provider "${preferredId}" is not configured yet.`,
        };
      }
      candidates = [explicit, ...candidates.filter((a) => a.id !== preferredId)];
    }

    // Filter out providers that don't support img2img when editing was requested
    if (isEdit) {
      const editCapable = candidates.filter((a) => a.capabilities.img2img);
      if (!editCapable.length) {
        return {
          ok: false,
          statusCode: 422,
          code: 'edit_not_supported',
          error: 'Image editing (img2img) is not available on your currently configured fast providers. Switch provider to AI Horde (free anonymous) or connect a local SD server (LOCAL_IMAGE_URL).',
        };
      }
      candidates = editCapable;
    }

    // Filter cooling-down providers (unless preferredId explicitly requested)
    const attempts = [];
    for (const adapter of candidates) {
      const st = getStats(adapter.id);
      if (st.state !== 'available' && adapter.id !== preferredId) {
        attempts.push({ provider: adapter.id, skipped: true, reason: st.state });
        continue;
      }
      const t0 = Date.now();
      st.totalRequests++;
      st.dailyRequests++;
      try {
        const providerMaxChars = adapter.id === 'aihorde' ? 1000 : (adapter.id === 'cloudflare' ? 2048 : 0);
        const providerPrompt = optimizePromptForProvider(reqPayload.prompt, providerMaxChars);
        const providerReq = providerPrompt !== reqPayload.prompt
          ? { ...reqPayload, prompt: providerPrompt }
          : reqPayload;
        const result = await adapter.generate(providerReq, signal);
        const latencyMs = Date.now() - t0;
        st.totalSuccesses++;
        st.lastLatencyMs = latencyMs;
        st.lastSuccessAt = new Date().toISOString();
        st.lastError = null;
        st.state = 'available';
        st.cooldownUntil = null;
        if (result.status === 'done' && Array.isArray(result.images)) {
          result.images = result.images.map((im) => {
            let w = im.width || 0;
            let h = im.height || 0;
            let bytes = im.byteSize || 0;
            let fmt = im.format || '';
            if (typeof im.url === 'string' && im.url.startsWith('data:image/')) {
              const b64Part = im.url.split(',')[1] || '';
              const buf = Buffer.from(b64Part, 'base64');
              const d = getImageDimensionsFromBuffer(buf);
              if (d.width) w = d.width;
              if (d.height) h = d.height;
              if (d.format !== 'unknown') fmt = d.format;
              bytes = buf.length;
            }
            const arCheck = computeAspectRatioInfo(w, h, aspectRatio);
            return { ...im, width: w, height: h, format: fmt || im.format || 'png', byteSize: bytes, ...arCheck };
          });
          st.totalImagesGenerated += result.images.length;
        }
        attempts.push({ provider: adapter.id, ok: true, status: result.status, latencyMs });
        const hasInpaint = Boolean(adapter.capabilities && adapter.capabilities.inpainting);
        const maskNote = parsedMask.base64 && !hasInpaint
          ? `Provider "${adapter.id}" does not support native pixel-level mask inpainting; mask was not applied strictly (use a local SD server via LOCAL_IMAGE_URL for exact masked inpainting).`
          : null;
        return {
          ok: true,
          ...result,
          originalPrompt: originalPromptInput,
          enhancedPrompt: enhancedObj.enhanced,
          promptOptimizedForProvider: providerPrompt !== reqPayload.prompt,
          category: enhancedObj.category || null,
          categoryLabel: enhancedObj.categoryLabel || null,
          style,
          aspectRatio,
          quality,
          editOp,
          latencyMs,
          freeOnlyEnforced: true,
          referenceCount: (parsedRef.base64 ? 1 : 0) + extraRefs.length,
          maskAppliedNatively: Boolean(parsedMask.base64 && hasInpaint),
          editLimitationNote: maskNote || (isEdit && editOp === 'object_removal'
            ? 'Free community img2img approximates edits globally rather than pixel-perfect masked object removal.'
            : (isEdit && editOp === 'background_replacement'
              ? 'Free img2img re-renders the whole frame guided by your reference image; results may vary around subject edges.'
              : null)),
          attempts,
        };
      } catch (err) {
        const latencyMs = Date.now() - t0;
        st.totalFailures++;
        const cls = classifyHttpError(Number(err.status) || 0, err.message);
        st.state = cls.kind;
        st.cooldownUntil = Date.now() + cls.cooldownMs;
        st.lastError = scrubSecrets(err.message || cls.kind).slice(0, 220);
        attempts.push({ provider: adapter.id, ok: false, kind: cls.kind, reason: st.lastError, latencyMs });
        if (!cls.retryable && adapter.id === preferredId && candidates.length === 1) break;
      }
    }

    return {
      ok: false,
      statusCode: 503,
      code: 'all_free_providers_unavailable',
      error: EXHAUSTED_MESSAGE,
      freeOnlyEnforced: true,
      attempts,
    };
  }

  async function pollJob(providerId, jobId, signal = null) {
    const adapter = adapters.find((a) => a.id === providerId && typeof a.poll === 'function');
    if (!adapter) {
      return { ok: false, statusCode: 400, error: 'Provider does not support async polling.' };
    }
    const cleanId = String(jobId || '').trim();
    if (!/^[A-Za-z0-9-]{8,80}$/.test(cleanId)) {
      return { ok: false, statusCode: 400, error: 'Invalid job ID.' };
    }
    const st = getStats(adapter.id);
    try {
      const result = await adapter.poll(cleanId, signal);
      if (result.status === 'done' && Array.isArray(result.images)) {
        st.totalImagesGenerated += result.images.length;
        st.lastSuccessAt = new Date().toISOString();
      }
      return { ok: true, ...result };
    } catch (err) {
      return { ok: false, statusCode: 502, error: scrubSecrets(err.message || 'Polling failed.') };
    }
  }

  async function cancelJob(providerId, jobId) {
    const adapter = adapters.find((a) => a.id === providerId && typeof a.cancel === 'function');
    if (!adapter) return { ok: true };
    const cleanId = String(jobId || '').trim();
    if (!/^[A-Za-z0-9-]{8,80}$/.test(cleanId)) return { ok: false, statusCode: 400, error: 'Invalid job ID.' };
    return adapter.cancel(cleanId);
  }

  return {
    adapters,
    getSnapshot,
    generateImage,
    pollJob,
    cancelJob,
    enhancePrompt,
    checkImagePromptSafety,
    classifyEditOperation,
    EXHAUSTED_MESSAGE,
    scrubSecrets,
  };
}

const defaultEngine = createImageEngine();

async function handler(req, res) {
  if (req.method === 'OPTIONS') return res.status(204).end();

  if (req.method === 'GET') {
    const action = String((req.query && req.query.action) || 'providers').toLowerCase();
    if (action === 'poll') {
      const out = await defaultEngine.pollJob(req.query.provider, req.query.jobId);
      return res.status(out.ok ? 200 : (out.statusCode || 400)).json(out);
    }
    if (action === 'download') {
      const rawUrl = String((req.query && req.query.url) || '').trim();
      if (!isSafeDownloadUrl(rawUrl)) {
        return res.status(400).json({ ok: false, error: 'Invalid or disallowed image URL.' });
      }
      try {
        let currentUrl = rawUrl;
        let upRes = null;
        for (let hop = 0; hop < 4; hop++) {
          if (!isSafeDownloadUrl(currentUrl)) {
            return res.status(400).json({ ok: false, error: 'Redirect target disallowed by SSRF policy.' });
          }
          upRes = await fetch(currentUrl, { method: 'GET', redirect: 'manual' });
          if (upRes.status >= 300 && upRes.status < 400) {
            const loc = upRes.headers && upRes.headers.get('location');
            if (!loc) return res.status(502).json({ ok: false, error: 'Invalid redirect from image host.' });
            currentUrl = new URL(loc, currentUrl).toString();
            continue;
          }
          break;
        }
        if (!upRes || (upRes.status >= 300 && upRes.status < 400)) {
          return res.status(400).json({ ok: false, error: 'Too many redirects or disallowed redirect target.' });
        }
        if (!upRes.ok) {
          return res.status(502).json({ ok: false, error: `Could not fetch image (HTTP ${upRes.status}).` });
        }
        const ct = String((upRes.headers && upRes.headers.get('content-type')) || '').split(';')[0].trim().toLowerCase();
        if (!/^image\/(png|jpeg|jpg|webp|gif)$/.test(ct)) {
          return res.status(415).json({ ok: false, error: 'URL did not return a valid image file.' });
        }
        const buf = Buffer.from(await upRes.arrayBuffer());
        if (!buf.length || buf.length > 15 * 1024 * 1024) {
          return res.status(413).json({ ok: false, error: 'Image size is invalid or exceeds 15 MB.' });
        }
        const dims = getImageDimensionsFromBuffer(buf);
        const ext = dims.format !== 'unknown' ? dims.format : (ct.split('/')[1] || 'png');
        const fname = sanitizeDownloadFilename(req.query.filename || 'cognisphere-image', ext);
        res.statusCode = 200;
        res.setHeader('Content-Type', dims.format !== 'unknown' ? dims.mimeType : ct);
        res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'no-store');
        res.end(buf);
        return;
      } catch (err) {
        return res.status(502).json({ ok: false, error: 'Failed to download provider-hosted image.' });
      }
    }
    return res.status(200).json({ ok: true, freeOnly: true, freeOnlyEnforced: true, ...defaultEngine.getSnapshot() });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  const body = req.body || {};
  const action = String(body.action || 'generate').toLowerCase();

  if (action === 'enhance' || action === 'refine') {
    const rlPrompt = checkRateLimit(req, 60, 600000, 'prompt');
    if (!rlPrompt.allowed) {
      return res.status(429).json({
        ok: false,
        code: 'rate_limited',
        error: `Too many prompt requests. Please wait ${rlPrompt.retryAfterSec}s before trying again.`,
      });
    }
  } else if (action !== 'poll' && action !== 'cancel') {
    const rl = checkRateLimit(req, 16, 600000, 'gen');
    if (!rl.allowed) {
      return res.status(429).json({
        ok: false,
        code: 'rate_limited',
        error: `Too many image requests. Please wait ${rl.retryAfterSec}s before trying again.`,
      });
    }
  }

  if (action === 'enhance') {
    const safety = checkImagePromptSafety(body.prompt);
    if (!safety.safe) {
      return res.status(400).json({ ok: false, error: safety.reason });
    }
    const enhanced = await enhancePromptWithFreeLlm(body.prompt, {
      mode: body.mode || 'enhance',
      style: body.style,
      lighting: body.lighting,
      cameraAngle: body.cameraAngle,
      composition: body.composition,
      colorPalette: body.colorPalette,
      negativePrompt: body.negativePrompt,
      editMode: Boolean(body.editMode),
      editInstruction: body.editInstruction,
      useAiDirector: body.useAiDirector !== false,
    });
    return res.status(200).json({ ok: true, ...enhanced });
  }

  if (action === 'refine') {
    const basePrompt = String(body.currentPrompt || body.originalPrompt || '').trim();
    const safety = checkImagePromptSafety(basePrompt || body.instruction);
    if (!safety.safe) {
      return res.status(400).json({ ok: false, error: safety.reason });
    }
    const refined = await refinePromptWithFreeLlm({
      originalPrompt: body.originalPrompt || basePrompt,
      currentPrompt: basePrompt,
      instruction: body.instruction,
      style: body.style,
      editMode: Boolean(body.editMode),
      useAiDirector: body.useAiDirector !== false,
    });
    return res.status(200).json({ ok: true, ...refined });
  }

  if (action === 'poll') {
    const out = await defaultEngine.pollJob(body.provider || 'aihorde', body.jobId);
    return res.status(out.ok ? 200 : (out.statusCode || 400)).json(out);
  }

  if (action === 'cancel') {
    const out = await defaultEngine.cancelJob(body.provider || 'aihorde', body.jobId);
    return res.status(200).json({ ok: true, ...out });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 55000);
  try {
    const out = await defaultEngine.generateImage(body, controller.signal);
    clearTimeout(timer);
    return res.status(out.ok ? 200 : (out.statusCode || 503)).json(out);
  } catch (err) {
    clearTimeout(timer);
    return res.status(503).json({
      ok: false,
      code: 'all_free_providers_unavailable',
      error: EXHAUSTED_MESSAGE,
      freeOnlyEnforced: true,
    });
  }
}

module.exports = handler;
module.exports.createImageEngine = createImageEngine;
module.exports.enhancePrompt = enhancePrompt;
module.exports.enhancePromptWithFreeLlm = enhancePromptWithFreeLlm;
module.exports.refinePromptWithFreeLlm = refinePromptWithFreeLlm;
module.exports.detectImageIntent = detectImageIntent;
module.exports.classifyChatImageTurn = classifyChatImageTurn;
module.exports.checkImagePromptSafety = checkImagePromptSafety;
module.exports.classifyEditOperation = classifyEditOperation;
module.exports.optimizePromptForProvider = optimizePromptForProvider;
module.exports.getPromptConfigCatalog = getPromptConfigCatalog;
module.exports.EXHAUSTED_MESSAGE = EXHAUSTED_MESSAGE;
module.exports.scrubSecrets = scrubSecrets;
module.exports.getImageDimensionsFromBuffer = getImageDimensionsFromBuffer;
module.exports.computeAspectRatioInfo = computeAspectRatioInfo;
module.exports.isSafeDownloadUrl = isSafeDownloadUrl;
module.exports.sanitizeDownloadFilename = sanitizeDownloadFilename;
