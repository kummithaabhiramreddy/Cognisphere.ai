'use strict';

const assert = require('assert');
const {
  createImageEngine,
  enhancePrompt,
  checkImagePromptSafety,
  classifyEditOperation,
  EXHAUSTED_MESSAGE,
  scrubSecrets,
  getImageDimensionsFromBuffer,
  isSafeDownloadUrl,
  sanitizeDownloadFilename,
} = require('./image-gen.js');

function saveEnv(keys) {
  const prev = {};
  for (const k of keys) prev[k] = process.env[k];
  return prev;
}

function restoreEnv(prev) {
  for (const [k, v] of Object.entries(prev)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

function makeRes(body, { status = 200, contentType = 'application/json' } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (h) => (String(h).toLowerCase() === 'content-type' ? contentType : null) },
    json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    arrayBuffer: async () => Buffer.from(body || ''),
  };
}

const ENV_KEYS = [
  'CLOUDFLARE_ACCOUNT_ID',
  'CLOUDFLARE_API_TOKEN',
  'CLOUDFLARE_IMAGE_MODEL',
  'NVIDIA_API_KEY',
  'NVIDIA_IMAGE_MODEL',
  'AI_HORDE_API_KEY',
  'LOCAL_IMAGE_URL',
];

async function runTests() {
  const tests = [];
  const t = (name, fn) => tests.push({ name, fn });

  t('1. Strictly free-only catalog (zero paid fallback)', async () => {
    const engine = createImageEngine();
    const snap = engine.getSnapshot();
    assert.strictEqual(snap.freeOnlyEnforced, true);
    assert.strictEqual(snap.paidFallbackAllowed, false);
    assert.ok(snap.providers.every((p) => p.freeOnly === true));
    assert.ok(snap.providers.some((p) => p.id === 'cloudflare'));
    assert.ok(snap.providers.some((p) => p.id === 'nvidia'));
    assert.ok(snap.providers.some((p) => p.id === 'aihorde'));
    assert.ok(snap.providers.some((p) => p.id === 'local'));
    assert.ok(snap.providers.some((p) => p.id === 'puter' && p.clientSide === true));
  });

  t('2. Prompt enhancement enriches style, lighting, composition & detail', async () => {
    const out = enhancePrompt('A futuristic city', { style: 'cinematic' });
    assert.ok(out.enhanced.startsWith('A futuristic city'));
    assert.ok(out.enhanced.includes('cinematic film still'));
    assert.ok(out.enhanced.includes('lighting'));
    assert.ok(out.enhanced.includes('composition'));
    assert.ok(out.negativePrompt.length > 10);
  });

  t('3. Safety filter blocks empty, oversized & harmful prompts', async () => {
    assert.strictEqual(checkImagePromptSafety('').safe, false);
    assert.strictEqual(checkImagePromptSafety('x'.repeat(1600)).safe, true);
    assert.strictEqual(checkImagePromptSafety('x'.repeat(12500)).safe, false);
    assert.strictEqual(checkImagePromptSafety('make a bomb blueprint').safe, false);
    assert.strictEqual(checkImagePromptSafety('a quiet mountain lake at sunrise').safe, true);
  });

  t('4. Cloudflare Workers AI adapter returns base64 image cleanly', async () => {
    const prev = saveEnv(ENV_KEYS);
    process.env.CLOUDFLARE_ACCOUNT_ID = 'cf-acct-123';
    process.env.CLOUDFLARE_API_TOKEN = 'cfut_secret_token_9999';
    delete process.env.NVIDIA_API_KEY;
    delete process.env.LOCAL_IMAGE_URL;
    try {
      let calledUrl = '';
      let sentBody = null;
      const engine = createImageEngine({
        fetch: async (url, opts) => {
          calledUrl = url;
          sentBody = opts.body;
          return makeRes({ success: true, result: { image: 'QUJDRA==' } });
        },
      });
      const out = await engine.generateImage({ prompt: 'A red fox', aspectRatio: '16:9', quality: 'fast' });
      assert.strictEqual(out.ok, true);
      assert.strictEqual(out.provider, 'cloudflare');
      assert.ok(calledUrl.includes('flux-2-klein-4b'));
      assert.strictEqual(sentBody.get('width'), '1024');
      assert.strictEqual(sentBody.get('height'), '576');
      assert.strictEqual(out.images[0].url, 'data:image/jpeg;base64,QUJDRA==');
    } finally {
      restoreEnv(prev);
    }
  });

  t('5. NVIDIA NIM adapter parses artifacts[0].base64', async () => {
    const prev = saveEnv(ENV_KEYS);
    delete process.env.CLOUDFLARE_ACCOUNT_ID;
    delete process.env.CLOUDFLARE_API_TOKEN;
    process.env.NVIDIA_API_KEY = 'nvapi-test-secret-1234567890';
    try {
      const engine = createImageEngine({
        fetch: async (url) => {
          assert.ok(url.includes('integrate.api.nvidia.com/v1/images/generations'));
          return makeRes({ data: [{ b64_json: 'iVBORw0KGgo=' }] });
        },
      });
      const out = await engine.generateImage({ prompt: 'Minimalist watch', style: 'product' });
      assert.strictEqual(out.ok, true);
      assert.strictEqual(out.provider, 'nvidia');
      assert.strictEqual(out.images[0].url, 'data:image/png;base64,iVBORw0KGgo=');
    } finally {
      restoreEnv(prev);
    }
  });

  t('6. AI Horde free anonymous submit, poll (real queue data, no fake %) & img2img', async () => {
    const prev = saveEnv(ENV_KEYS);
    for (const k of ENV_KEYS) delete process.env[k];
    try {
      let sentBody = null;
      let sentKey = '';
      const engine = createImageEngine({
        fetch: async (url, opts) => {
          if (url.endsWith('/generate/async')) {
            sentKey = opts.headers.apikey;
            sentBody = JSON.parse(opts.body);
            return makeRes({ id: '12345678-abcd-ef01-2345-6789abcdef01', kudos: 4 });
          }
          if (url.includes('/generate/status/')) {
            if (url.endsWith('12345678-abcd-ef01-2345-6789abcdef01')) {
              return makeRes({ done: false, queue_position: 7, wait_time: 18, waiting: 12, processing: 1 });
            }
            return makeRes({ done: true, generations: [{ img: 'https://example.com/gen.webp', seed: '99', model: 'AlbedoBase XL' }] });
          }
          throw new Error('Unexpected URL ' + url);
        },
      });
      const sub = await engine.generateImage({
        prompt: 'Change background to snow mountains',
        sourceImage: 'data:image/png;base64,QUJDRA==',
      });
      assert.strictEqual(sub.ok, true);
      assert.strictEqual(sub.status, 'queued');
      assert.strictEqual(sub.provider, 'aihorde');
      assert.strictEqual(sentKey, '0000000000');
      assert.strictEqual(sentBody.source_processing, 'img2img');
      assert.strictEqual(sentBody.source_image, 'QUJDRA==');
      assert.strictEqual(sub.editOp, 'background_replacement');

      const polled = await engine.pollJob('aihorde', '12345678-abcd-ef01-2345-6789abcdef01');
      assert.strictEqual(polled.status, 'queued');
      assert.strictEqual(polled.queuePosition, 7);
      assert.strictEqual(polled.waitTimeSec, 18);
      assert.strictEqual('progressPct' in polled, false);

      const done = await engine.pollJob('aihorde', '87654321-abcd-ef01-2345-6789abcdef01');
      assert.strictEqual(done.status, 'done');
      assert.strictEqual(done.images[0].url, 'https://example.com/gen.webp');
    } finally {
      restoreEnv(prev);
    }
  });

  t('7. Automatic free fallback: Cloudflare 429 -> NVIDIA success', async () => {
    const prev = saveEnv(ENV_KEYS);
    process.env.CLOUDFLARE_ACCOUNT_ID = 'cf-acct';
    process.env.CLOUDFLARE_API_TOKEN = 'cfut_secret_12345678';
    process.env.NVIDIA_API_KEY = 'nvapi-secret-1234567890';
    try {
      const engine = createImageEngine({
        fetch: async (url) => {
          if (url.includes('cloudflare.com')) return makeRes({ errors: [{ message: 'Neuron quota limit exceeded' }] }, { status: 429 });
          return makeRes({ artifacts: [{ base64: 'QUJDRA==', seed: 7 }] });
        },
      });
      const out = await engine.generateImage({ prompt: 'Calm ocean waves' });
      assert.strictEqual(out.ok, true);
      assert.strictEqual(out.provider, 'nvidia');
      assert.strictEqual(out.attempts[0].provider, 'cloudflare');
      assert.strictEqual(out.attempts[0].ok, false);
    } finally {
      restoreEnv(prev);
    }
  });

  t('8. All free providers unavailable -> exact exhausted message', async () => {
    const prev = saveEnv(ENV_KEYS);
    process.env.CLOUDFLARE_ACCOUNT_ID = 'cf-acct';
    process.env.CLOUDFLARE_API_TOKEN = 'cfut_secret_12345678';
    process.env.NVIDIA_API_KEY = 'nvapi-secret-1234567890';
    try {
      const engine = createImageEngine({
        fetch: async () => makeRes({ message: 'Temporarily overloaded' }, { status: 503 }),
      });
      const out = await engine.generateImage({ prompt: 'Starry desert sky' });
      assert.strictEqual(out.ok, false);
      assert.strictEqual(out.statusCode, 503);
      assert.strictEqual(out.error, EXHAUSTED_MESSAGE);
      assert.strictEqual(out.freeOnlyEnforced, true);
    } finally {
      restoreEnv(prev);
    }
  });

  t('9. Secret scrubbing removes Cloudflare & NVIDIA keys from error output', async () => {
    const prev = saveEnv(ENV_KEYS);
    process.env.CLOUDFLARE_API_TOKEN = 'cfut_supersecret_xyz12345';
    process.env.NVIDIA_API_KEY = 'nvapi-supersecret-9876543210';
    try {
      const scrubbed = scrubSecrets('Auth failed for Bearer cfut_supersecret_xyz12345 and nvapi-supersecret-9876543210');
      assert.ok(!scrubbed.includes('cfut_supersecret'));
      assert.ok(!scrubbed.includes('nvapi-supersecret'));
      assert.ok(scrubbed.includes('[REDACTED]'));
    } finally {
      restoreEnv(prev);
    }
  });

  t('10. Rejects invalid reference image MIME & classifies edit ops honestly', async () => {
    const engine = createImageEngine();
    const bad = await engine.generateImage({ prompt: 'edit this', sourceImage: 'data:text/plain;base64,QUJD' });
    assert.strictEqual(bad.ok, false);
    assert.strictEqual(bad.code, 'invalid_reference_image');
    assert.strictEqual(classifyEditOperation('remove the car from the street'), 'object_removal');
    assert.strictEqual(classifyEditOperation('change the background to a beach'), 'background_replacement');
    assert.strictEqual(classifyEditOperation('make it anime style'), 'style_transformation');
    assert.strictEqual(classifyEditOperation('restore this old blurry photo'), 'restoration');
  });

  t('11. Binary header dimension parser & SSRF-safe download URL validator', async () => {
    // Minimal fake PNG header with 1024x576 dimensions
    const png = Buffer.alloc(32);
    Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]).copy(png, 0);
    png.writeUInt32BE(1024, 16);
    png.writeUInt32BE(576, 20);
    const dims = getImageDimensionsFromBuffer(png);
    assert.strictEqual(dims.format, 'png');
    assert.strictEqual(dims.width, 1024);
    assert.strictEqual(dims.height, 576);

    assert.strictEqual(isSafeDownloadUrl('https://cdn.example.com/img.png'), true);
    assert.strictEqual(isSafeDownloadUrl('http://cdn.example.com/img.png'), false);
    assert.strictEqual(isSafeDownloadUrl('https://127.0.0.1/secret.png'), false);
    assert.strictEqual(isSafeDownloadUrl('https://localhost:3000/a.png'), false);
    assert.strictEqual(isSafeDownloadUrl('https://169.254.169.254/latest/meta-data'), false);
    assert.strictEqual(sanitizeDownloadFilename('My City! 16:9', 'jpeg'), 'my-city-16-9.jpg');
  });

  t('12. Intent detection separates generate/edit from informational questions', async () => {
    const { detectImageIntent } = require('./image-prompt-engine.js');
    assert.strictEqual(detectImageIntent('Design a minimalist logo for CogniSphere').kind, 'generate');
    assert.strictEqual(detectImageIntent('Create an educational infographic of photosynthesis').kind, 'generate');
    assert.strictEqual(detectImageIntent('Change the background to a beautiful park', { hasReferenceImage: true }).kind, 'edit');
    assert.strictEqual(detectImageIntent('Make it more realistic', { hasReferenceImage: true }).kind, 'edit');
    assert.strictEqual(detectImageIntent('How does image generation work?').kind, 'none');
    assert.strictEqual(detectImageIntent('What is FLUX?').kind, 'none');
    assert.strictEqual(detectImageIntent('Explain prompt engineering in detail').kind, 'none');
  });

  t('13. 17 category-specific prompt strategies & quoted-text preservation', async () => {
    const { CATEGORY_PROFILES, detectCategory, buildStructuredPrompt } = require('./image-prompt-engine.js');
    assert.strictEqual(Object.keys(CATEGORY_PROFILES).length, 17);
    assert.strictEqual(detectCategory('Minimalist logo for "CogniSphere"'), 'logo');
    assert.strictEqual(detectCategory('Romantic couple holding hands on beach'), 'couple');
    assert.strictEqual(detectCategory('Educational infographic explaining mitosis'), 'infographic');
    assert.strictEqual(detectCategory('Cross-section scientific illustration of human heart'), 'scientific');
    assert.strictEqual(detectCategory('Dark mode dashboard UI mockup for SaaS app'), 'ui_concept');

    const logoOut = buildStructuredPrompt('Minimalist geometric logo for "CogniSphere" in monochrome');
    assert.strictEqual(logoOut.category, 'logo');
    assert.ok(logoOut.enhanced.includes('"CogniSphere"'));
    assert.ok(logoOut.enhanced.toLowerCase().includes('vector'));
  });

  t('14. 6 prompt modes, creative controls, adaptive length & provider optimizer', async () => {
    const { buildStructuredPrompt, optimizePromptForProvider, getPromptConfigCatalog } = require('./image-prompt-engine.js');
    const longBase = 'A young woman wearing a linen jacket sitting beside a sunlit cafe window ' + 'with delicate potted herbs and warm oak furniture '.repeat(40);
    const enh = buildStructuredPrompt(longBase, { mode: 'enhance', lighting: 'golden_hour', cameraAngle: 'close_up', composition: 'rule_of_thirds', colorPalette: 'warm_earthy' });
    assert.ok(enh.enhanced.length > 1500);
    assert.ok(enh.enhanced.includes('golden hour'));
    assert.ok(enh.enhanced.includes('close-up'));
    assert.ok(enh.enhanced.includes('rule-of-thirds'));

    const real = buildStructuredPrompt('A mountain hiker', { mode: 'realistic' });
    assert.ok(real.enhanced.toLowerCase().includes('photograph'));
    const cine = buildStructuredPrompt('A mountain hiker', { mode: 'cinematic' });
    assert.ok(cine.enhanced.toLowerCase().includes('cinematic film still'));
    const simp = buildStructuredPrompt('A red fox, ultra-detailed, masterpiece, 8k, sharp focus', { mode: 'simplify' });
    assert.ok(!/masterpiece|8k/i.test(simp.enhanced));
    assert.ok(simp.enhanced.toLowerCase().includes('red fox'));
    const simpLong = buildStructuredPrompt('Minimalist geometric logo for "CogniSphere" in monochrome. even flat graphic rendering, centered iconic symbol, sharp clean vector edges, render exact text "CogniSphere" clearly', { mode: 'simplify' });
    assert.strictEqual(simpLong.preservedConstraints.quotedTexts.length, 1);
    assert.ok(simpLong.enhanced.length < 100);
    assert.ok(simpLong.enhanced.includes('"CogniSphere"'));
    const swapped = buildStructuredPrompt('A cat on a chair', { mode: 'style_change', style: 'anime' });
    assert.ok(swapped.enhanced.toLowerCase().includes('anime'));
    assert.ok(swapped.enhanced.toLowerCase().includes('preserve original subject'));

    const opt = optimizePromptForProvider(enh.enhanced, 900);
    assert.ok(opt.length <= 900 && opt.length > 400);
    assert.strictEqual(getPromptConfigCatalog().modes.length, 6);
  });

  t('15. Conversational chat image turn classification & incremental prompt refinement', async () => {
    const { classifyChatImageTurn, mergePromptIncrementally } = require('./image-prompt-engine.js');
    // Fresh turn classifications
    assert.strictEqual(classifyChatImageTurn('Generate a cinematic portrait.').kind, 'design');
    assert.strictEqual(classifyChatImageTurn('Create a professional college poster.').kind, 'design');
    assert.strictEqual(classifyChatImageTurn('Design a modern company logo.').kind, 'design');
    assert.strictEqual(classifyChatImageTurn('Create an anime character.').kind, 'design');
    assert.strictEqual(classifyChatImageTurn('Make a couple mirror selfie.').kind, 'design');
    assert.strictEqual(classifyChatImageTurn('Give me only the image prompt.').kind, 'prompt_only');
    assert.strictEqual(classifyChatImageTurn('Explain how image generation works.').kind, 'none');
    assert.strictEqual(classifyChatImageTurn('Create an image').kind, 'clarify');

    // Active design follow-ups
    assert.strictEqual(classifyChatImageTurn('Change the background to a natural park.', { hasActiveDesign: true }).kind, 'refine');
    assert.strictEqual(classifyChatImageTurn('Make it more realistic.', { hasActiveDesign: true }).kind, 'refine');
    assert.strictEqual(classifyChatImageTurn('Use golden-hour lighting.', { hasActiveDesign: true }).kind, 'refine');
    assert.strictEqual(classifyChatImageTurn('Generate it.', { hasActiveDesign: true }).kind, 'generate_action');
    assert.strictEqual(classifyChatImageTurn('Generate another variation.', { hasActiveDesign: true, hasPreviousImage: true }).kind, 'variation_action');

    // Uploaded image edit
    assert.strictEqual(classifyChatImageTurn('Change the background to snowy mountains.', { hasUploadedImage: true }).kind, 'edit');

    // Incremental refinement preserves prior approved details
    const step1 = 'Professional cinematic portrait of a woman in a dark wool coat, shot on 85mm lens, natural lighting';
    const step2 = mergePromptIncrementally(step1, 'Change the background to a natural park.');
    assert.ok(step2.includes('dark wool coat'), 'Must preserve clothing');
    assert.ok(step2.includes('natural park'), 'Must apply new background');
    const step3 = mergePromptIncrementally(step2, 'Use golden-hour lighting.');
    assert.ok(step3.includes('dark wool coat'), 'Must preserve clothing after lighting update');
    assert.ok(step3.includes('natural park'), 'Must preserve background after lighting update');
    assert.ok(/golden-hour/i.test(step3), 'Must apply golden-hour lighting');
    const step4 = mergePromptIncrementally(step3, 'Make it more realistic.');
    assert.ok(step4.includes('natural park'), 'Must preserve background after realism update');
    assert.ok(/photorealistic/i.test(step4), 'Must add realism details');
  });

  let passed = 0;
  for (const tc of tests) {
    try {
      await tc.fn();
      console.log(`PASS  ${tc.name}`);
      passed++;
    } catch (err) {
      console.error(`FAIL  ${tc.name}: ${err.message}`);
    }
  }
  console.log(`\nSummary: ${passed}/${tests.length} passed (${tests.length - passed} failed)`);
  if (passed !== tests.length) process.exit(1);
}

runTests();
