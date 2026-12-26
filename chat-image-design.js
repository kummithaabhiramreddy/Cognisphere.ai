/* ==========================================================================
   CogniSphere AI — ChatGPT-Style Direct Inline Image Generation (v2.0)
   Flow:
     USER REQUEST -> AI UNDERSTANDS -> INTERNAL PROMPT ENGINEERING (background)
                  -> AUTOMATIC REAL IMAGE GENERATION (/api/image free-only)
                  -> GENERATED IMAGE DISPLAYED INLINE IN CHAT
   - ZERO Image Studio cards, prompt editors, dropdowns, or "Generate" buttons in chat
   - Dedicated Image Studio remains 100% independent & untouched
   - Maintains conversational image identity/context for edits & variations
   - Clicking an inline image opens the existing Image Studio Fullscreen Workspace
   - Optional quiet "View prompt" disclosure AFTER generation
   ========================================================================== */

(function () {
  'use strict';

  const INFO_QUESTION_RE = /^(?:what\s+(?:is|are)|how\s+(?:does|do|to\s+learn|can\s+i\s+understand)|why\s+(?:does|do|is|are)|explain|describe|compare|difference\s+between|history\s+of|pros\s+and\s+cons|tutorial\s+on|list\s+the\s+best\s+ai\s+image)\b/i;
  const TEXT_PROMPT_ASK_RE = /\b(?:give\s+me\s+(?:only\s+)?(?:the\s+)?(?:image\s+)?prompt|only\s+the\s+(?:image\s+)?prompt|just\s+the\s+(?:image\s+)?prompt)\b|\b(?:image|photo|picture|portrait|video|art|poster|logo|thumbnail|midjourney|dall-?e|flux|stable\s+diffusion|ai|system|chatgpt|text)\s+prompts?\b|\bprompts?\s+(?:for|to|about)\b/i;
  const VARIATION_RE = /^(?:please\s+)?(?:generate|create|make|give\s+me|try|show\s+me)\s+(?:another|one\s+more|a\s+new|a\s+different)\s+(?:variation|version|take|option|render|image)\b/i;
  const EDIT_ACTION_RE = /\b(?:change|replace|swap|switch|remove|erase|delete|add|put|give|turn|convert|transform|restore|edit|modify|recolor|brighten|darken|sharpen|blur|zoom)\b/i;
  const EDIT_VISUAL_TARGET_RE = /\b(?:background|foreground|sky|eyes?|hair|face|glasses|sunglasses|hat|jacket|shirt|dress|coat|outfit|clothes|clothing|color|colors|colour|lighting|light|sunset|sunrise|night|day|rain|snow|forest|park|beach|city|room|lab|laboratory|realistic|photorealistic|cinematic|anime|cartoon|3d|style|mood|smile|expression|pose|object|person|people|text|watermark|shadows?|glow|golden[- ]hour|blue[- ]hour|neon|its|his|her|their|it|this\s+image|the\s+image|this\s+photo|the\s+photo|my\s+photo|robot'?s?)\b/i;
  // Strict explicit command trigger: ONLY generate when user explicitly starts with generate/create/make/draw/paint/render (never bare "design" or bare nouns)
  const EXPLICIT_GEN_CMD_RE = /^(?:please\s+|can\s+you\s+|could\s+you\s+)?(?:generate|create|make|draw|paint|render)\b/i;
  const GENERATE_INTENT_RE = /^(?:please\s+|can\s+you\s+|could\s+you\s+)?(?:generate|create|make|draw|paint|render)\s+(?:me\s+)?(?:an?\s+|the\s+|some\s+)?(?:\d{1,2}\s*:\s*\d{1,2}\s+)?(?:ai\s+|realistic\s+|ultra[- ]?realistic\s+|hyper[- ]?realistic\s+|cinematic\s+|professional\s+|minimalist\s+|anime\s+|3d\s+|digital\s+|detailed\s+|high[- ]quality\s+|beautiful\s+|modern\s+|vintage\s+|cute\s+|epic\s+|dark\s+|futuristic\s+|watercolor\s+|oil\s+|educational\s+|scientific\s+|couple\s+|college\s+|company\s+|website\s+|mirror\s+|portrait\s+|ceramic\s+|wooden\s+|sunny\s+|glass\s+|metallic\s+|golden\s+)*(?:image|picture|photo|photograph|portrait|selfie|illustration|artwork|poster|logo|icon|emblem|banner|wallpaper|infographic|graphic|render|sketch|painting|avatar|character|mockup|ui\s+concept|brand\s+mark|book\s+cover|album\s+cover|thumbnail|flyer|profile\s+picture|robot|cat|dog|car|house|cityscape|city|skyline|landscape|sunset|sunrise|mountain|forest|ocean|beach|park|garden|castle|office|room|street|desk|scene|mug|cup|bottle|watch|phone|laptop|product|food|cake|pizza|flower|tree|bird|lion|tiger|horse|astronaut|planet|spaceship|dragon|galaxy|bridge|building|villa)\b/i;
  const FOLLOWUP_MAKE_RE = /^(?:please\s+)?(?:make|set|use|keep|give|turn|add|remove|change|replace|put|swap|switch)\s+(?:it|its|his|her|their|the\s+[\w']+|golden[- ]hour|blue[- ]hour|soft|dramatic|warm|cool|brighter|darker|a\s+|an\s+)/i;

  const STORAGE_KEY = 'cidInlineTurns_v1';
  let activeCtx = null; // { originalPrompt, enhancedPrompt, url, mimeType, style, aspectRatio, results: [] }
  let savedTurns = []; // Persisted metadata referencing full-res records stored in IndexedDB
  let awaitingClarification = false;
  let activeJobToken = 0;

  function loadTurnMeta() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch { return []; }
  }

  function saveTurnMeta() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(savedTurns.slice(-40)));
    } catch { /* ignore quota */ }
  }

  function esc(str) {
    return String(str ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  function toast(msg) {
    if (typeof window.showCogniToast === 'function') {
      window.showCogniToast(msg);
      return;
    }
    const el = document.getElementById('cogniToast');
    if (el) {
      el.textContent = msg;
      el.classList.add('show');
      clearTimeout(toast._t);
      toast._t = setTimeout(() => el.classList.remove('show'), 2200);
    }
  }

  function resetContext() {
    activeCtx = null;
    savedTurns = [];
    saveTurnMeta();
    awaitingClarification = false;
    activeJobToken++;
  }

  function getAttachedImage() {
    const arr = Array.isArray(window.cogniAttachedFiles) ? window.cogniAttachedFiles : [];
    const img = arr.find((f) => f && (
      f.kind === 'image' ||
      (f.mimeType && /^image\//i.test(f.mimeType)) ||
      (f.type && /^image\//i.test(f.type)) ||
      (f.dataUrl && /^data:image\//i.test(f.dataUrl))
    ));
    if (!img) return null;
    const dataUrl = img.dataUrl || img.base64 || '';
    if (!dataUrl || !/^data:image\//i.test(dataUrl)) return null;
    return {
      dataUrl,
      name: img.name || 'Attached image',
      mimeType: img.mimeType || img.type || 'image/jpeg',
    };
  }

  function clearAttachedImage() {
    if (!Array.isArray(window.cogniAttachedFiles)) return;
    window.cogniAttachedFiles = window.cogniAttachedFiles.filter((f) => !(f && (
      f.kind === 'image' ||
      (f.mimeType && /^image\//i.test(f.mimeType)) ||
      (f.type && /^image\//i.test(f.type)) ||
      (f.dataUrl && /^data:image\//i.test(f.dataUrl))
    )));
    if (typeof window.renderCogniAttachedTabs === 'function') {
      window.renderCogniAttachedTabs();
    }
    document.querySelectorAll('.cogni-attached-chip.is-file, .cogni-file-chip, .cs-file-chip').forEach((c) => {
      if (/\.(png|jpe?g|webp|gif)/i.test(c.textContent || '')) c.remove();
    });
  }

  function inferStyle(text) {
    const s = String(text || '').toLowerCase();
    if (/\banime|manga\b/.test(s)) return 'anime';
    if (/\bcinematic|film[- ]still\b/.test(s)) return 'cinematic';
    if (/\brealistic|photorealistic|without making it look ai|mirror selfie|real photo\b/.test(s)) return 'photorealistic';
    if (/\b3d|pixar|blender|unreal\b/.test(s)) return '3d_render';
    if (/\bwatercolor\b/.test(s)) return 'watercolor';
    if (/\boil painting\b/.test(s)) return 'oil_painting';
    if (/\bminimalist|clean logo\b/.test(s)) return 'minimalist';
    if (/\bcyberpunk|synthwave\b/.test(s)) return 'cyberpunk';
    if (/\bsketch|pencil\b/.test(s)) return 'sketch';
    if (/\bcartoon\b/.test(s)) return 'cartoon';
    if (/\billustration\b/.test(s)) return 'illustration';
    if (/\bportrait\b/.test(s)) return 'portrait_photo';
    return 'auto';
  }

  function inferRatio(text) {
    const s = String(text || '').toLowerCase();
    if (/\b16\s*:\s*9|banner|wallpaper|landscape|youtube thumbnail\b/.test(s)) return '16:9';
    if (/\b9\s*:\s*16|vertical|reel|story|phone wallpaper|poster\b/.test(s)) return '9:16';
    if (/\b4\s*:\s*3\b/.test(s)) return '4:3';
    if (/\b3\s*:\s*4|portrait\b/.test(s)) return '3:4';
    return '1:1';
  }

  function isNonImageCodeOrTextAsk(txt) {
    return /\b(?:python|java|c\+\+|c\s+program|javascript|typescript|sql|html|css|code|program|function|algorithm|regex|email|letter|essay|article|blog|table|equation|formula)\b/i.test(txt);
  }

  function classifyTurn(rawText) {
    const txt = String(rawText || '').replace(/\s+/g, ' ').trim();
    if (!txt || txt.length < 2) return { kind: 'none' };

    const uploaded = getAttachedImage();
    const hasPrev = Boolean(activeCtx && activeCtx.url);

    // 1. Prompt-writing only -> NEVER generate image, pass straight to chat / Writing Card
    if (TEXT_PROMPT_ASK_RE.test(txt)) return { kind: 'prompt_only' };

    // 2. Normal informational / explanatory questions -> normal chat
    if (INFO_QUESTION_RE.test(txt) && !/\b(?:generate|draw|render|design)\b/i.test(txt.split(' ').slice(0, 3).join(' '))) {
      return { kind: 'none' };
    }
    if (/\b(?:how\s+(?:image|ai\s+image)\s+generation\s+works|what\s+is\s+(?:flux|stable\s+diffusion|midjourney|dall-?e|prompt\s+engineering)|explain\s+prompt\s+engineering)\b/i.test(txt)) {
      return { kind: 'none' };
    }

    // 3. Variation follow-up ("Generate another variation", "Make another version")
    if (hasPrev && VARIATION_RE.test(txt)) {
      return { kind: 'variation', instruction: txt };
    }

    // 4. Reply to bare clarification ("You decide")
    if (awaitingClarification && /\byou\s+decide\b/i.test(txt)) {
      return { kind: 'generate', prompt: 'a cinematic futuristic city skyline at golden hour with dramatic natural light and rooftop gardens', raw: txt, ref: uploaded || null };
    }

    // 5. Uploaded image edit instruction
    if (uploaded && EDIT_ACTION_RE.test(txt) && !isNonImageCodeOrTextAsk(txt)) {
      return { kind: 'edit', instruction: txt, raw: txt, ref: uploaded };
    }

    // 6. Conversational edit referencing the previously generated image ("Make the robot's eyes blue", "Make its eyes blue", "Change the background to a forest")
    if (hasPrev && !isNonImageCodeOrTextAsk(txt)) {
      if ((EDIT_ACTION_RE.test(txt) && EDIT_VISUAL_TARGET_RE.test(txt)) || (FOLLOWUP_MAKE_RE.test(txt) && txt.split(/\s+/).length <= 18)) {
        // Avoid catching brand new unrelated generation requests like "Create a realistic couple portrait."
        if (!/^(?:please\s+|can\s+you\s+)?(?:generate|create|draw|paint|design)\s+(?:an?\s+|the\s+)?(?!another|one\s+more|it\b|its\b|his\b|her\b|a\s+variation|a\s+new\s+version)/i.test(txt)) {
          return { kind: 'edit', instruction: txt, raw: txt, ref: { dataUrl: activeCtx.url, mimeType: activeCtx.mimeType || 'image/jpeg', name: 'Previous image' } };
        }
      }
    }

    // 7. Vague explicit image command ("Create an image", "Generate image") -> single plain-text question
    if (/^(?:please\s+|can\s+you\s+)?(?:generate|create|make|draw|paint|render)\s+(?:me\s+)?(?:an?\s+)?(?:ai\s+)?(?:image|picture|photo|logo|poster|illustration|artwork)[.!?\s]*$/i.test(txt)) {
      return { kind: 'clarify', raw: txt };
    }

    // 8. Brand-new image generation ONLY when user explicitly indicates generate/create/make/draw/paint/render
    if (!EXPLICIT_GEN_CMD_RE.test(txt) || isNonImageCodeOrTextAsk(txt)) {
      return { kind: 'none' };
    }
    const hasExplicitRatioCreate = /\b(?:16\s*:\s*9|9\s*:\s*16|4\s*:\s*3|3\s*:\s*4|1\s*:\s*1)\b/i.test(txt);
    const hasVisualSubject = /\b(?:image|picture|photo|photograph|portrait|selfie|illustration|artwork|poster|logo|wallpaper|infographic|sketch|painting|render|3d\s*render|3d|photorealistic|ultra[- ]?realistic|hyper[- ]?realistic|cinematic|avatar|robot|cat|dog|car|house|cityscape|city|skyline|landscape|sunset|sunrise|mountain|forest|ocean|beach|park|garden|castle|office|room|street|desk|scene|workspace|island|cabin|waterfall|mug|cup|coffee|bottle|watch|phone|laptop|food|cake|pizza|flower|tree|bird|lion|tiger|horse|astronaut|planet|spaceship|dragon|galaxy|bridge|building|villa|studio\s+quality|depth\s+of\s+field|aspect\s+ratio|widescreen|sharp\s+focus|no\s+text|film\s+grain)\b/i.test(txt);
    if (GENERATE_INTENT_RE.test(txt) || hasExplicitRatioCreate || hasVisualSubject) {
      const cleaned = txt
        .replace(/^(?:please\s+|can\s+you\s+|could\s+you\s+)?(?:generate|create|make|draw|paint|render)\s+(?:me\s+)?/i, '')
        .replace(/^(?:an?\s+|the\s+)?(?:ai\s+)?(?:image|picture|photo|photograph|illustration|artwork|render)\s+(?:of|showing|depicting|with|featuring)\s+/i, '')
        .trim();
      return { kind: 'generate', prompt: cleaned || txt, raw: txt, ref: uploaded || null };
    }

    return { kind: 'none' };
  }

  function revealChatWorkspace(titleHint) {
    const body = document.getElementById('cogniAiChatBody');
    if (body) body.classList.remove('idle-hidden');
    const welcomeHero = document.getElementById('cogniWelcomeHero');
    if (welcomeHero) welcomeHero.classList.add('hidden');
    document.body.classList.add('cs-has-messages');
    const titleEl = document.getElementById('csAutoChatTitle');
    const hdrNameEl = document.getElementById('cogniHeaderChatName');
    const hdrBrandEl = document.getElementById('cogniHeaderBrandName');
    if (titleHint) {
      const clean = String(titleHint).replace(/\s+/g, ' ').trim();
      const short = clean.length > 54 ? `${clean.slice(0, 52).trim()}…` : clean;
      if (titleEl && /^cognisphere/i.test((titleEl.textContent || '').trim())) {
        titleEl.textContent = short;
        titleEl.title = clean;
      }
      if (hdrNameEl) {
        hdrNameEl.textContent = short;
        hdrNameEl.title = clean;
        hdrNameEl.style.display = 'inline-block';
      }
      if (hdrBrandEl) hdrBrandEl.style.display = 'none';
    }
    return body;
  }

  function scrollBottom() {
    const body = document.getElementById('cogniAiChatBody');
    if (body) {
      requestAnimationFrame(() => {
        if (typeof window.cogniSmartScrollToBottom === 'function') window.cogniSmartScrollToBottom(body, false);
        else body.scrollTop = body.scrollHeight;
      });
    }
  }

  function clearInputs() {
    const ta = document.getElementById('csMultilineTextarea');
    const inp = document.getElementById('askCognispherePillInput');
    if (ta) { ta.value = ''; ta.style.height = ''; }
    if (inp) inp.value = '';
  }

  function appendUserBubble(wrap, text, refThumb) {
    const row = document.createElement('div');
    row.className = 'cid-user-row';
    const bub = document.createElement('div');
    bub.className = 'cid-user-bubble';
    if (refThumb) {
      const img = document.createElement('img');
      img.className = 'cid-user-ref-thumb';
      img.src = refThumb;
      img.alt = 'Reference image';
      bub.appendChild(img);
    }
    const span = document.createElement('span');
    span.textContent = text;
    bub.appendChild(span);
    row.appendChild(bub);
    wrap.appendChild(row);
  }

  async function postImageApi(payload) {
    const res = await fetch('/api/image', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
    return { status: res.status, data };
  }

  async function downloadImageItem(item) {
    if (!item || !item.url) { toast('No image to download.'); return; }
    const ext = (item.mimeType && item.mimeType.includes('png')) ? 'png'
      : (item.mimeType && item.mimeType.includes('webp')) ? 'webp' : 'jpg';
    const slug = String(item.originalPrompt || 'cognisphere-image')
      .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 44) || 'cognisphere-image';
    const filename = `${slug}.${ext}`;

    try {
      if (item.url.startsWith('data:image/')) {
        const a = document.createElement('a');
        a.href = item.url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => a.remove(), 800);
        toast(`Downloaded ${filename}`);
        return;
      }
      const dlUrl = `/api/image?action=download&url=${encodeURIComponent(item.url)}&filename=${encodeURIComponent(slug)}`;
      const res = await fetch(dlUrl);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { a.remove(); URL.revokeObjectURL(objUrl); }, 1500);
      toast(`Downloaded ${filename}`);
    } catch {
      toast('Download failed — try opening full image.');
    }
  }

  function renderClarification(rawText) {
    const chatBody = revealChatWorkspace(rawText);
    if (!chatBody) return;
    const wrap = document.createElement('div');
    wrap.className = 'cid-msg-wrap';
    appendUserBubble(wrap, rawText, null);
    const bot = document.createElement('div');
    bot.className = 'cid-bot-wrap';
    const msg = document.createElement('div');
    msg.className = 'cid-clarify-text';
    msg.textContent = 'What would you like me to create? Describe the subject, setting, or style — or say "You decide."';
    bot.appendChild(msg);
    wrap.appendChild(bot);
    chatBody.appendChild(wrap);
    awaitingClarification = true;
    scrollBottom();
  }

  function renderErrorState(botEl, message, onRetry) {
    botEl.innerHTML = '';
    const line = document.createElement('div');
    line.className = 'cid-status-line is-error';
    const txt = document.createElement('span');
    txt.textContent = message || 'Free image-generation capacity is temporarily unavailable. Please try again later.';
    line.appendChild(txt);
    if (typeof onRetry === 'function') {
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'cid-retry-btn';
      retry.textContent = 'Retry';
      retry.addEventListener('click', onRetry);
      line.appendChild(retry);
    }
    botEl.appendChild(line);
    scrollBottom();
  }

  function renderInlineResult(botEl, item) {
    botEl.innerHTML = '';

    // Clean image-ONLY compact card inside chat — all actions (Download, Edit, Variations, Prompt, Zoom) live in the Fullscreen Workspace
    const frame = document.createElement('button');
    frame.type = 'button';
    const ratio = item.aspectRatio || '1:1';
    const cls = (ratio === '16:9' || ratio === '4:3') ? 'is-landscape'
      : (ratio === '9:16' || ratio === '3:4') ? 'is-portrait' : '';
    frame.className = `cid-image-frame ${cls}`.trim();
    frame.title = 'Click to open full image';
    frame.setAttribute('aria-label', 'Open generated image in fullscreen workspace');

    const img = document.createElement('img');
    img.src = item.url;
    img.alt = item.originalPrompt || item.prompt || 'Generated image';
    frame.appendChild(img);
    frame.addEventListener('click', () => {
      if (window.CogniImageStudio && typeof window.CogniImageStudio.openWorkspace === 'function') {
        const list = activeCtx && activeCtx.results.length ? activeCtx.results : [item];
        const idx = Math.max(0, list.findIndex((r) => r.id === item.id));
        window.CogniImageStudio.openWorkspace(list, idx, 'details');
      }
    });
    botEl.appendChild(frame);
    scrollBottom();
  }

  async function restorePersistedChatImages(attempt = 0) {
    const metaList = loadTurnMeta();
    if (!metaList.length) return;
    if (!document.getElementById('cogniAiChatBody') || !window.CogniImageStudio || typeof window.CogniImageStudio.getSavedItems !== 'function') {
      if (attempt < 15) setTimeout(() => restorePersistedChatImages(attempt + 1), 150);
      return;
    }
    let idbItems = [];
    try { idbItems = await window.CogniImageStudio.getSavedItems(); } catch { return; }
    if (!Array.isArray(idbItems) || !idbItems.length) return;
    const byId = new Map(idbItems.map((it) => [it.id, it]));

    const validPairs = metaList
      .map((m) => ({ meta: m, item: byId.get(m.imageId) }))
      .filter((p) => p.item && p.item.url);
    if (!validPairs.length) return;

    const chatBody = revealChatWorkspace(validPairs[0].meta.userText || 'Generated Image');
    if (!chatBody) return;

    savedTurns = validPairs.map((p) => p.meta);
    const allItems = validPairs.map((p) => p.item).reverse();
    validPairs.forEach(({ meta, item }) => {
      if (chatBody.querySelector(`[data-cid-turn-id="${meta.imageId}"]`)) return;
      const wrap = document.createElement('div');
      wrap.className = 'cid-msg-wrap';
      wrap.dataset.cidTurnId = meta.imageId;
      appendUserBubble(wrap, meta.userText || item.originalPrompt || item.prompt || 'Generate image', null);
      const botEl = document.createElement('div');
      botEl.className = 'cid-bot-wrap';
      renderInlineResult(botEl, item);
      wrap.appendChild(botEl);
      chatBody.appendChild(wrap);
    });

    const latest = validPairs[validPairs.length - 1].item;
    activeCtx = {
      originalPrompt: latest.originalPrompt || latest.prompt || '',
      enhancedPrompt: latest.enhancedPrompt || latest.prompt || '',
      url: latest.url,
      mimeType: latest.mimeType || 'image/jpeg',
      style: latest.style || 'auto',
      aspectRatio: latest.aspectRatio || '1:1',
      results: allItems,
    };
    scrollBottom();
  }

  async function runDirectTurn(turn) {
    const rawText = turn.raw || turn.prompt || turn.instruction || '';
    const chatBody = revealChatWorkspace(rawText);
    if (!chatBody) return;

    awaitingClarification = false;
    const jobToken = ++activeJobToken;

    const wrap = document.createElement('div');
    wrap.className = 'cid-msg-wrap';
    const refThumb = (turn.ref && turn.ref.dataUrl && turn.kind === 'edit' && !activeCtx) ? turn.ref.dataUrl
      : (turn.kind === 'edit' && turn.ref && turn.ref.name === 'Attached image' ? turn.ref.dataUrl : null);
    if (!turn.skipUserBubble) {
      appendUserBubble(wrap, rawText, refThumb);
    }

    const botEl = document.createElement('div');
    botEl.className = 'cid-bot-wrap';
    const emitImageEvent = (type, detail = {}) => {
      try {
        window.dispatchEvent(new CustomEvent('cogni:image-stream', {
          detail: { type, jobToken, timestamp: new Date().toISOString(), ...detail },
        }));
      } catch { /* ignore */ }
    };
    const imgReqId = `img_${jobToken}`;
    const setStatus = (msg, stage = 'generating') => {
      if (window.UniversalActivityIndicator) {
        // Mark previous stages completed cleanly as each real image stage begins
        if (stage === 'connecting') {
          window.UniversalActivityIndicator.update({ requestId: imgReqId, activityId: 'img:prompt', operationType: 'image_generation', status: 'completed', displayMessage: 'Prompt prepared' }, botEl);
        } else if (stage === 'processing') {
          window.UniversalActivityIndicator.update({ requestId: imgReqId, activityId: 'img:generate', operationType: 'image_generation', status: 'completed', displayMessage: 'Image generated' }, botEl);
        }
        const actId = stage === 'start' ? 'img:prompt' : (stage === 'processing' ? 'img:process' : 'img:generate');
        window.UniversalActivityIndicator.update({
          requestId: imgReqId,
          activityId: actId,
          operationType: 'image_generation',
          status: 'running',
          displayMessage: msg,
        }, botEl);
      } else {
        botEl.innerHTML = `<div class="cid-status-line"><span class="cid-spinner"></span><span>${esc(msg)}</span></div>`;
      }
      emitImageEvent(stage === 'start' ? 'image_generation_start' : 'image_generation_progress', { status: msg, stage });
      scrollBottom();
    };
    setStatus('Preparing prompt…', 'start');

    wrap.appendChild(botEl);
    if (turn.insertAfterEl && turn.insertAfterEl.isConnected && turn.insertAfterEl.parentNode === chatBody) {
      turn.insertAfterEl.insertAdjacentElement('afterend', wrap);
    } else {
      chatBody.appendChild(wrap);
    }
    if (turn.ref && turn.ref.name === 'Attached image') clearAttachedImage();
    scrollBottom();

    const execute = async () => {
      try {
        let engineeredPrompt = '';
        let originalPrompt = rawText;
        let style = inferStyle(rawText);
        let aspectRatio = inferRatio(rawText);
        let sourceImage = null;
        let editInstruction = null;

        if (turn.kind === 'edit' && turn.ref && turn.ref.dataUrl) {
          sourceImage = turn.ref.dataUrl;
          editInstruction = turn.instruction;
          const baseOrig = (activeCtx && activeCtx.originalPrompt) || turn.instruction;
          const baseCur = (activeCtx && activeCtx.enhancedPrompt) || baseOrig;
          originalPrompt = turn.instruction;
          style = inferStyle(turn.instruction) !== 'auto' ? inferStyle(turn.instruction) : ((activeCtx && activeCtx.style) || 'auto');
          aspectRatio = (activeCtx && activeCtx.aspectRatio) || inferRatio(turn.instruction);

          // Step 1: Silently refine the prompt in the background preserving unchanged details
          const refRes = await postImageApi({
            action: 'refine',
            originalPrompt: baseOrig,
            currentPrompt: baseCur,
            instruction: turn.instruction,
            style,
            editMode: true,
            useAiDirector: true,
          });
          engineeredPrompt = (refRes.data && refRes.data.ok && refRes.data.enhanced)
            ? refRes.data.enhanced
            : `${baseCur}, ${turn.instruction}`;
        } else if (turn.kind === 'variation' && activeCtx) {
          originalPrompt = activeCtx.originalPrompt;
          engineeredPrompt = activeCtx.enhancedPrompt;
          style = activeCtx.style || 'auto';
          aspectRatio = activeCtx.aspectRatio || '1:1';
          if (activeCtx.url && /^data:image\//i.test(activeCtx.url)) {
            sourceImage = activeCtx.url;
            editInstruction = 'Create a visually related variation preserving the main subject, style, and composition';
          }
        } else {
          originalPrompt = turn.prompt || rawText;
          // Step 1: Internal background prompt engineering (never shown as an editor in chat)
          const enhRes = await postImageApi({
            action: 'enhance',
            prompt: originalPrompt,
            mode: 'enhance',
            style,
            useAiDirector: true,
          });
          engineeredPrompt = (enhRes.data && enhRes.data.ok && enhRes.data.enhanced)
            ? enhRes.data.enhanced
            : originalPrompt;
        }

        if (jobToken !== activeJobToken) return;

        // Step 2: Automatic real generation on configured free-only backend
        setStatus('Connecting to image model…', 'connecting');
        const genPayload = {
          action: 'generate',
          prompt: engineeredPrompt,
          originalPrompt,
          enhance: false,
          style,
          aspectRatio,
          quality: 'balanced',
          count: 1,
        };
        if (sourceImage && /^data:image\//i.test(sourceImage)) {
          genPayload.sourceImage = sourceImage;
          genPayload.editInstruction = editInstruction || originalPrompt;
        }
        if (turn.kind === 'variation') {
          genPayload.seed = Math.floor(Math.random() * 2147483000);
        }

        const { data } = await postImageApi(genPayload);
        if (jobToken !== activeJobToken) return;

        if (!data || !data.ok) {
          emitImageEvent('error', { error: (data && data.error) || 'unavailable' });
          renderErrorState(botEl, (data && data.error) || 'Free image-generation capacity is temporarily unavailable. Please try again later.', () => {
            setStatus('Retrying…', 'connecting');
            execute();
          });
          return;
        }

        const handleCompleted = async (doneData) => {
          setStatus('Processing image…', 'processing');
          const im = Array.isArray(doneData.images) ? doneData.images[0] : null;
          const imgUrl = im && (im.url || (im.base64 ? `data:${im.mimeType || 'image/jpeg'};base64,${im.base64}` : ''));
          if (!imgUrl) {
            renderErrorState(botEl, 'The provider returned an empty image response. Please try again.', execute);
            return;
          }
          const item = {
            id: `cid_${Date.now()}_${Math.floor(Math.random() * 10000)}`,
            url: imgUrl,
            mimeType: im.mimeType || 'image/jpeg',
            width: im.actualWidth || im.width || null,
            height: im.actualHeight || im.height || null,
            byteSize: im.byteSize || (imgUrl.startsWith('data:image/') ? Math.floor(((imgUrl.split(',')[1] || '').length * 3) / 4) : 0),
            prompt: originalPrompt,
            originalPrompt,
            enhancedPrompt: engineeredPrompt,
            style,
            aspectRatio,
            provider: doneData.provider || 'free',
            providerLabel: doneData.providerLabel || doneData.provider || 'Free Provider',
            model: im.model || doneData.model || '',
            createdAt: Date.now(),
          };
          wrap.dataset.cidTurnId = item.id;
          const prevResults = activeCtx && Array.isArray(activeCtx.results) ? activeCtx.results : [];
          activeCtx = {
            originalPrompt: turn.kind === 'edit' && activeCtx ? activeCtx.originalPrompt : originalPrompt,
            enhancedPrompt: engineeredPrompt,
            url: imgUrl,
            mimeType: item.mimeType,
            style,
            aspectRatio,
            results: [item, ...prevResults],
          };
          if (window.CogniImageStudio && typeof window.CogniImageStudio.saveGeneratedItems === 'function') {
            try { await window.CogniImageStudio.saveGeneratedItems([item]); } catch { /* ignore */ }
          }
          savedTurns.push({ imageId: item.id, userText: rawText, createdAt: item.createdAt });
          saveTurnMeta();
          // Also persist image-generation chats to the sidebar history so they appear under TODAY
          try {
            const sk = 'cogniChatSessionsV1';
            const sessions = JSON.parse(localStorage.getItem(sk) || '[]');
            const arr = Array.isArray(sessions) ? sessions : [];
            const titleStr = String(rawText || originalPrompt || 'Generated Image').replace(/\s+/g, ' ').trim().slice(0, 64);
            const cid = window.__cogniActiveChatId || (`chat_img_${item.createdAt}`);
            const existingIdx = arr.findIndex((s) => s && s.id === cid);
            const safeAlt = String(originalPrompt || 'Generated image').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
            const turnRec = {
              user: rawText,
              bot: `<img src="${item.url}" alt="${safeAlt}" style="max-width:340px;border-radius:12px;display:block;" />`,
              ts: item.createdAt,
            };
            if (existingIdx >= 0) {
              arr[existingIdx].turns = [...(arr[existingIdx].turns || []), turnRec];
              arr[existingIdx].updatedAt = Date.now();
            } else {
              window.__cogniActiveChatId = cid;
              arr.unshift({ id: cid, title: titleStr, isCustomTitle: true, turns: [turnRec], createdAt: item.createdAt, updatedAt: Date.now() });
            }
            localStorage.setItem(sk, JSON.stringify(arr.slice(0, 30)));
            window.dispatchEvent(new CustomEvent('cogni:sessions-updated'));
          } catch { /* ignore */ }
          emitImageEvent('image_generation_complete', { provider: item.providerLabel, width: item.width, height: item.height, imageId: item.id });
          renderInlineResult(botEl, item);
        };

        if (data.status === 'done' && Array.isArray(data.images) && data.images.length) {
          await handleCompleted(data);
          return;
        }

        if (data.status === 'queued' && data.jobId) {
          const provider = data.provider || 'aihorde';
          for (let step = 0; step < 36; step++) {
            if (jobToken !== activeJobToken) return;
            await new Promise((r) => setTimeout(r, 3000));
            const pRes = await fetch(`/api/image?action=poll&provider=${encodeURIComponent(provider)}&jobId=${encodeURIComponent(data.jobId)}`);
            const pData = await pRes.json().catch(() => null);
            if (!pData || !pData.ok) continue;
            if (pData.status === 'done' && Array.isArray(pData.images) && pData.images.length) {
              await handleCompleted(pData);
              return;
            }
            const qTxt = pData.queuePosition !== undefined ? `Waiting in free queue (position ${pData.queuePosition})…` : 'Creating your image…';
            setStatus(qTxt);
          }
          renderErrorState(botEl, 'The free image queue timed out. Please try again later.', execute);
        }
      } catch {
        if (jobToken !== activeJobToken) return;
        renderErrorState(botEl, 'Could not reach the image-generation service. Please try again.', execute);
      }
    };

    await execute();
  }

  function interceptChatSubmit(e, inputEl) {
    if (!inputEl) return false;
    const raw = String(inputEl.value || '').trim();
    if (!raw) return false;

    const turn = classifyTurn(raw);
    if (turn.kind === 'none' || turn.kind === 'prompt_only') return false;

    e.preventDefault();
    e.stopPropagation();
    if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
    clearInputs();

    if (turn.kind === 'clarify') {
      renderClarification(raw);
    } else {
      runDirectTurn({ ...turn, raw });
    }
    return true;
  }

  function init() {
    if (document.body.dataset.cidBound) return;
    document.body.dataset.cidBound = '1';

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.shiftKey) return;
      const t = e.target;
      if (!t || (t.id !== 'csMultilineTextarea' && t.id !== 'askCognispherePillInput')) return;
      interceptChatSubmit(e, t);
    }, true);

    document.addEventListener('click', (e) => {
      const sendBtn = e.target && e.target.closest ? e.target.closest('#askCognispherePillSubmit') : null;
      if (sendBtn) {
        const csTa = document.getElementById('csMultilineTextarea');
        const pillInp = document.getElementById('askCognispherePillInput');
        const inputEl = (csTa && String(csTa.value || '').trim()) ? csTa : (pillInp || csTa);
        interceptChatSubmit(e, inputEl);
        return;
      }
      const newChatBtn = e.target && e.target.closest ? e.target.closest('#csNewChatBtn') : null;
      if (newChatBtn) {
        resetContext();
        document.body.classList.remove('cs-has-messages');
      }
    }, true);
  }

  window.CogniChatImageDesign = {
    enabled: true,
    classifyTurn,
    runDirectTurn,
    renderClarification,
    resetContext,
    getActiveContext: () => activeCtx,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      init();
      setTimeout(() => restorePersistedChatImages(0), 150);
    });
  } else {
    init();
    setTimeout(() => restorePersistedChatImages(0), 150);
  }
})();
