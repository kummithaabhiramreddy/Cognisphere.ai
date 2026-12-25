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

/* ==========================================================================
   STYLE PRESETS, ASPECT RATIOS & PROMPT INTELLIGENCE
   ========================================================================== */
const STYLE_PRESETS = {
  auto: { label: 'Auto', boost: '' },
  photorealistic: {
    label: 'Photorealistic',
    boost: 'photorealistic photography, natural textures, authentic lighting, sharp focus, 35mm lens depth of field, high dynamic range',
  },
  cinematic: {
    label: 'Cinematic',
    boost: 'cinematic film still, dramatic lighting, rich atmospheric depth, balanced wide composition, subtle film grain, color graded',
  },
  digital_art: {
    label: 'Digital Art',
    boost: 'polished digital concept art, expressive brushwork, intricate detail, cohesive color palette, professional illustration',
  },
  illustration: {
    label: 'Illustration',
    boost: 'clean editorial illustration, crisp lines, harmonious flat and shaded tones, thoughtful visual storytelling',
  },
  '3d_render': {
    label: '3D Render',
    boost: 'high-detail 3D render, physically based materials, global illumination, soft ambient occlusion, studio lighting',
  },
  anime: {
    label: 'Anime',
    boost: 'detailed anime artwork, expressive line art, vibrant atmospheric lighting, clean cel shading, scenic background',
  },
  minimalist: {
    label: 'Minimalist',
    boost: 'minimalist aesthetic, generous negative space, clean geometric balance, restrained muted color palette, crisp composition',
  },
  watercolor: {
    label: 'Watercolor',
    boost: 'hand-painted watercolor art, soft translucent pigment washes, delicate paper texture, gentle natural blending',
  },
  architecture: {
    label: 'Architecture',
    boost: 'architectural photography, symmetrical perspective, natural daylight, authentic material textures, crisp vertical lines',
  },
  product: {
    label: 'Product Shot',
    boost: 'commercial studio product photography, soft diffused key lighting, clean uncluttered backdrop, crisp specular highlights',
  },
};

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
  if (txt.length > 1500) return { safe: false, reason: 'Prompt must be 1,500 characters or fewer.' };
  for (const re of SAFETY_BLOCK_PATTERNS) {
    if (re.test(txt)) {
      return { safe: false, reason: 'This prompt cannot be processed due to safety guidelines.' };
    }
  }
  return { safe: true, reason: null };
}

function enhancePrompt(rawPrompt, opts = {}) {
  const base = String(rawPrompt || '').replace(/\s+/g, ' ').trim();
  if (!base) return { enhanced: '', additions: [], negativePrompt: '' };

  const styleKey = STYLE_PRESETS[opts.style] ? opts.style : 'auto';
  const stylePreset = STYLE_PRESETS[styleKey];
  const lower = base.toLowerCase();
  const additions = [];

  if (stylePreset.boost) additions.push(stylePreset.boost);

  const combinedLower = `${lower} ${stylePreset.boost.toLowerCase()}`;
  if (!/\b(composition|framing|close[- ]?up|wide[- ]?shot|aerial|portrait|centered|rule of thirds)\b/.test(combinedLower)) {
    additions.push('balanced composition');
  }
  if (!/\b(light|lighting|lit|golden hour|neon|sunset|sunrise|daylight|shadow|dramatic|glow)\b/.test(combinedLower)) {
    additions.push('natural volumetric lighting');
  }
  if (!/\b(lens|camera|shot on|mm|angle|perspective|depth of field|bokeh)\b/.test(combinedLower) && (styleKey === 'photorealistic' || styleKey === 'cinematic' || styleKey === 'product')) {
    additions.push('clear perspective and shallow depth of field');
  }
  if (!/\b(color|palette|monochrome|pastel|vibrant|warm|cool|tones?)\b/.test(combinedLower)) {
    additions.push('rich cohesive color palette');
  }
  if (!/\b(atmosphere|mood|serene|futuristic|cozy|moody|ethereal|crisp|energetic)\b/.test(combinedLower)) {
    additions.push('immersive atmosphere');
  }
  if (!/\b(detailed|high resolution|sharp|4k|8k|crisp)\b/.test(combinedLower)) {
    additions.push('fine intricate detail, sharp focus');
  }

  const editHint = opts.editMode && opts.editInstruction
    ? `, applied edit: ${String(opts.editInstruction).trim()}`
    : '';
  const enhanced = additions.length
    ? `${base}${editHint}, ${additions.join(', ')}`
    : `${base}${editHint}`;

  const defaultNeg = 'blurry, low quality, distorted anatomy, watermark, text artifacts, oversaturated, duplicate limbs';
  return {
    original: base,
    enhanced: enhanced.slice(0, 1450),
    additions,
    style: styleKey,
    negativePrompt: String(opts.negativePrompt || defaultNeg).trim(),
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
function checkRateLimit(req, limit = 16, windowMs = 600000) {
  const ip = String(
    (req.headers && (req.headers['x-forwarded-for'] || req.headers['x-real-ip'])) ||
    (req.socket && req.socket.remoteAddress) ||
    'local'
  ).split(',')[0].trim();
  const now = Date.now();
  const list = (ipBuckets.get(ip) || []).filter((ts) => now - ts < windowMs);
  if (list.length >= limit) {
    return { allowed: false, retryAfterSec: Math.ceil((windowMs - (now - list[0])) / 1000) };
  }
  list.push(now);
  ipBuckets.set(ip, list);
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
  if (status === 402 || /quota|insufficient|billing|neuron.*exhaust|limit.*exceed/.test(lower)) {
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
      licenseNote: 'FLUX.1 schnell: Apache-2.0 (verify model card before commercial use)',
      capabilities: {
        txt2img: true,
        img2img: false,
        inpainting: false,
        maxImagesPerReq: 1,
        aspectRatios: ['1:1', '16:9', '9:16', '4:3', '3:4'],
      },
      model: () => process.env.CLOUDFLARE_IMAGE_MODEL || '@cf/black-forest-labs/flux-1-schnell',
      isConfigured: () => Boolean(process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_API_TOKEN),
      async generate(req, signal) {
        const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
        const token = process.env.CLOUDFLARE_API_TOKEN;
        const model = this.model();
        const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${model}`;
        const qProfile = QUALITY_PROFILES[req.quality] || QUALITY_PROFILES.balanced;
        const body = { prompt: req.prompt };
        if (model.includes('flux-1-schnell')) {
          body.steps = Math.min(8, Math.max(1, qProfile.cfSteps));
        } else {
          const ar = ASPECT_RATIOS[req.aspectRatio] || ASPECT_RATIOS['1:1'];
          body.width = ar.width;
          body.height = ar.height;
          body.num_steps = Math.min(20, qProfile.cfSteps * 2 + 4);
          if (req.negativePrompt) body.negative_prompt = req.negativePrompt;
        }
        if (Number.isFinite(req.seed)) body.seed = Math.max(0, Math.floor(req.seed));

        const res = await fetchFn(url, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
          signal,
        });

        const ct = String((res.headers && res.headers.get && res.headers.get('content-type')) || '');
        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          const err = new Error(scrubSecrets(errText || `HTTP ${res.status}`));
          err.status = res.status;
          throw err;
        }

        if (ct.includes('application/json')) {
          const json = await res.json();
          const b64 = json && json.result && json.result.image;
          if (!b64) {
            const msg = (json && json.errors && json.errors[0] && json.errors[0].message) || 'Cloudflare returned no image data.';
            const err = new Error(scrubSecrets(msg));
            err.status = 502;
            throw err;
          }
          return {
            status: 'done',
            provider: this.id,
            providerLabel: this.label,
            model,
            images: [{
              url: `data:image/jpeg;base64,${b64}`,
              mimeType: 'image/jpeg',
              seed: body.seed ?? null,
              width: (ASPECT_RATIOS[req.aspectRatio] || ASPECT_RATIOS['1:1']).width,
              height: (ASPECT_RATIOS[req.aspectRatio] || ASPECT_RATIOS['1:1']).height,
            }],
          };
        }

        const arrBuf = await res.arrayBuffer();
        const b64 = Buffer.from(arrBuf).toString('base64');
        const mime = ct.startsWith('image/') ? ct.split(';')[0] : 'image/png';
        return {
          status: 'done',
          provider: this.id,
          providerLabel: this.label,
          model,
          images: [{
            url: `data:${mime};base64,${b64}`,
            mimeType: mime,
            seed: body.seed ?? null,
            width: (ASPECT_RATIOS[req.aspectRatio] || ASPECT_RATIOS['1:1']).width,
            height: (ASPECT_RATIOS[req.aspectRatio] || ASPECT_RATIOS['1:1']).height,
          }],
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
        const url = 'https://integrate.api.nvidia.com/v1/images/generations';
        const qProfile = QUALITY_PROFILES[req.quality] || QUALITY_PROFILES.balanced;
        const ar = ASPECT_RATIOS[req.aspectRatio] || ASPECT_RATIOS['1:1'];
        const isSchnell = model.includes('schnell');
        const body = {
          model,
          prompt: req.prompt,
          width: ar.width,
          height: ar.height,
          num_inference_steps: isSchnell ? Math.min(8, Math.max(2, qProfile.nvidiaSteps === 4 ? 4 : 4)) : qProfile.nvidiaSteps,
          seed: Number.isFinite(req.seed) ? Math.max(0, Math.floor(req.seed)) : 0,
          response_format: 'b64_json',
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
        const b64 = (json && Array.isArray(json.data) && json.data[0] && json.data[0].b64_json)
          || (json && Array.isArray(json.artifacts) && json.artifacts[0] && json.artifacts[0].base64);
        const seedOut = (json && Array.isArray(json.artifacts) && json.artifacts[0] && json.artifacts[0].seed) ?? body.seed;
        if (!b64) {
          const err = new Error('NVIDIA NIM returned no image data.');
          err.status = 502;
          throw err;
        }
        const mime = b64.startsWith('/9j/') ? 'image/jpeg' : 'image/png';
        return {
          status: 'done',
          provider: this.id,
          providerLabel: this.label,
          model,
          images: [{
            url: `data:${mime};base64,${b64}`,
            mimeType: mime,
            seed: seedOut,
            width: ar.width,
            height: ar.height,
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
        const width = isAnon ? ar.hordeW : Math.min(1024, ar.width);
        const height = isAnon ? ar.hordeH : Math.min(1024, ar.height);

        const promptText = req.negativePrompt
          ? `${req.prompt} ### ${req.negativePrompt}`
          : req.prompt;

        const payload = {
          prompt: promptText,
          params: {
            sampler_name: 'k_euler_a',
            steps: isAnon ? Math.min(25, qProfile.hordeSteps) : qProfile.hordeSteps,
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
    const safety = checkImagePromptSafety(rawPrompt);
    if (!safety.safe) {
      return { ok: false, statusCode: 400, error: safety.reason, code: 'unsafe_or_invalid_prompt' };
    }

    const parsedRef = parseBase64Image(input.sourceImage || input.sourceImageBase64 || '');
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
          negativePrompt: input.negativePrompt,
          editMode: isEdit,
          editInstruction: input.editInstruction,
        })
      : { original: rawPrompt, enhanced: rawPrompt, additions: [], negativePrompt: String(input.negativePrompt || '').trim() };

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
        const result = await adapter.generate(reqPayload, signal);
        const latencyMs = Date.now() - t0;
        st.totalSuccesses++;
        st.lastLatencyMs = latencyMs;
        st.lastSuccessAt = new Date().toISOString();
        st.lastError = null;
        st.state = 'available';
        st.cooldownUntil = null;
        if (result.status === 'done' && Array.isArray(result.images)) {
          st.totalImagesGenerated += result.images.length;
        }
        attempts.push({ provider: adapter.id, ok: true, status: result.status, latencyMs });
        return {
          ok: true,
          ...result,
          originalPrompt: rawPrompt,
          enhancedPrompt: enhancedObj.enhanced,
          style,
          aspectRatio,
          quality,
          editOp,
          latencyMs,
          freeOnlyEnforced: true,
          editLimitationNote: isEdit && editOp === 'object_removal'
            ? 'Free community img2img approximates edits globally rather than pixel-perfect masked object removal.'
            : (isEdit && editOp === 'background_replacement'
              ? 'Free img2img re-renders the whole frame guided by your reference image; results may vary around subject edges.'
              : null),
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
    return res.status(200).json(defaultEngine.getSnapshot());
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  const rl = checkRateLimit(req);
  if (!rl.allowed) {
    return res.status(429).json({
      ok: false,
      code: 'rate_limited',
      error: `Too many image requests. Please wait ${rl.retryAfterSec}s before trying again.`,
    });
  }

  const body = req.body || {};
  const action = String(body.action || 'generate').toLowerCase();

  if (action === 'enhance') {
    const safety = checkImagePromptSafety(body.prompt);
    if (!safety.safe) {
      return res.status(400).json({ ok: false, error: safety.reason });
    }
    return res.status(200).json({
      ok: true,
      ...enhancePrompt(body.prompt, {
        style: body.style,
        negativePrompt: body.negativePrompt,
        editMode: Boolean(body.editMode),
        editInstruction: body.editInstruction,
      }),
    });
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
module.exports.checkImagePromptSafety = checkImagePromptSafety;
module.exports.classifyEditOperation = classifyEditOperation;
module.exports.EXHAUSTED_MESSAGE = EXHAUSTED_MESSAGE;
module.exports.scrubSecrets = scrubSecrets;
