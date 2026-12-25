'use strict';

/**
 * CogniSphere AI — Intelligent Image Intent & ChatGPT-Level Prompt Engineering Engine
 *
 * Modular, zero-paid-dependency prompt director covering:
 *   - Intent classification (generate vs edit vs informational non-image question)
 *   - 17 category-specific prompt-writing strategies
 *   - Strict user-intent preservation (subjects, counts, clothing, poses, colors, quoted text)
 *   - Adaptive prompt length (no arbitrary word cap; provider-aware optimization only when required)
 *   - 6 one-click modes: enhance | details | realistic | cinematic | simplify | style_change
 *   - Creative controls: lighting, cameraAngle, composition, colorPalette
 */

const STYLE_PRESETS = {
  auto: { label: 'Auto (Smart Detect)', boost: '' },
  photorealistic: {
    label: 'Photorealistic',
    boost: 'photorealistic photograph, authentic natural textures, true-to-life skin and materials, natural optical depth, sharp focus',
  },
  professional_photo: {
    label: 'Professional Photography',
    boost: 'professional editorial photography, calibrated exposure, crisp micro-contrast, refined natural color grading, tack-sharp subject focus',
  },
  cinematic: {
    label: 'Cinematic',
    boost: 'cinematic film still, dramatic directional lighting, rich atmospheric depth, subtle organic film grain, masterful color grading',
  },
  anime: {
    label: 'Anime',
    boost: 'refined anime artwork, expressive clean line work, luminous atmospheric lighting, nuanced cel shading, richly illustrated background',
  },
  '3d_render': {
    label: '3D Render',
    boost: 'high-craft 3D render, physically based materials, global illumination, soft ambient occlusion, crisp contact shadows, studio polish',
  },
  digital_art: {
    label: 'Digital Art',
    boost: 'polished digital illustration, expressive layered brushwork, cohesive color harmony, rich focal detail, professional concept art finish',
  },
  illustration: {
    label: 'Illustration',
    boost: 'clean editorial illustration, purposeful line weight, balanced flat and shaded planes, thoughtful visual storytelling',
  },
  watercolor: {
    label: 'Watercolor',
    boost: 'hand-painted watercolor illustration, luminous translucent pigment washes, subtle organic blooms, visible cold-press paper texture',
  },
  oil_painting: {
    label: 'Oil Painting',
    boost: 'classical oil painting on linen canvas, expressive impasto brushstrokes, rich glazed shadows, painterly tonal depth, museum quality',
  },
  minimalist: {
    label: 'Minimalist',
    boost: 'minimalist aesthetic, generous intentional negative space, clean geometric clarity, restrained harmonious palette, refined balance',
  },
  cyberpunk: {
    label: 'Cyberpunk',
    boost: 'cyberpunk aesthetic, rain-slick reflective surfaces, moody neon rim accents against deep shadow, layered futuristic urban detail',
  },
  cartoon: {
    label: 'Cartoon',
    boost: 'polished stylized cartoon illustration, bold appealing silhouettes, clean expressive outlines, lively balanced color palette',
  },
  sketch: {
    label: 'Sketch',
    boost: 'detailed hand-drawn graphite and ink sketch, confident gestural linework, delicate cross-hatching shading, textured sketchbook paper',
  },
  architecture: {
    label: 'Architecture',
    boost: 'architectural photography, corrected vertical lines, authentic material textures, balanced spatial geometry, natural daylight play',
  },
  product: {
    label: 'Product Shot',
    boost: 'commercial studio product photography, precision softbox key light, clean uncluttered backdrop, crisp specular highlights, true material fidelity',
  },
};

const LIGHTING_OPTIONS = {
  auto: { label: 'Auto', text: '' },
  natural_daylight: { label: 'Natural Daylight', text: 'soft natural daylight with clean realistic shadows' },
  golden_hour: { label: 'Golden Hour', text: 'warm golden hour sunlight casting long gentle shadows and soft rim glow' },
  blue_hour: { label: 'Blue Hour', text: 'tranquil twilight blue hour ambient light with subtle warm practical accents' },
  studio_softbox: { label: 'Studio Softbox', text: 'diffused studio softbox key light with gentle fill and crisp edge separation' },
  dramatic_chiaroscuro: { label: 'Dramatic / Moody', text: 'dramatic directional lighting with deep sculpted shadows and controlled highlights' },
  backlit_rim: { label: 'Backlit Rim', text: 'strong backlit rim illumination outlining the subject with atmospheric haze' },
  overcast: { label: 'Soft Overcast', text: 'even diffused overcast sky light with smooth natural tonal transitions' },
  neon_night: { label: 'Neon Night', text: 'atmospheric night lighting with colorful neon bounce reflections across wet surfaces' },
};

const CAMERA_ANGLE_OPTIONS = {
  auto: { label: 'Auto', text: '' },
  eye_level: { label: 'Eye-Level', text: 'eye-level natural perspective' },
  low_angle: { label: 'Low Angle', text: 'heroic low-angle perspective looking slightly upward' },
  high_angle: { label: 'High Angle', text: 'elevated high-angle perspective showing spatial context' },
  close_up: { label: 'Close-Up', text: 'intimate close-up framing focusing sharply on expressive details' },
  wide_shot: { label: 'Wide Establishing', text: 'wide establishing shot capturing full subject and expansive environment' },
  overhead: { label: 'Top-Down / Flat Lay', text: 'strict top-down overhead flat-lay perspective' },
  macro: { label: 'Macro Detail', text: 'extreme macro lens perspective revealing fine surface textures' },
  three_quarter: { label: '3/4 Dynamic Angle', text: 'three-quarter dynamic angle adding natural depth and dimension' },
};

const COMPOSITION_OPTIONS = {
  auto: { label: 'Auto', text: '' },
  rule_of_thirds: { label: 'Rule of Thirds', text: 'balanced rule-of-thirds composition with natural visual flow' },
  centered_symmetrical: { label: 'Centered & Symmetrical', text: 'centered symmetrical composition with crisp axial balance' },
  minimal_negative_space: { label: 'Negative Space', text: 'clean minimalist framing with generous intentional negative space' },
  leading_lines: { label: 'Leading Lines', text: 'strong leading lines drawing the eye directly to the main subject' },
  layered_depth: { label: 'Layered Foreground', text: 'layered foreground, midground, and background depth separation' },
  editorial_grid: { label: 'Editorial / Structured', text: 'clean structured editorial layout with clear visual hierarchy' },
};

const COLOR_PALETTE_OPTIONS = {
  auto: { label: 'Auto', text: '' },
  natural_true: { label: 'True-to-Life Natural', text: 'true-to-life natural color grading with balanced whites' },
  warm_earthy: { label: 'Warm & Earthy', text: 'warm earthy tones of amber, terracotta, and soft cream' },
  cool_teal: { label: 'Cool Atmospheric', text: 'cool atmospheric slate, deep indigo, and muted silver tones' },
  monochrome_bw: { label: 'Monochrome / B&W', text: 'high-craft black and white monochrome tonal palette with rich blacks and clean highlights' },
  pastel_soft: { label: 'Soft Pastel', text: 'harmonious soft pastel palette with airy gentle contrast' },
  high_contrast_vibrant: { label: 'Vibrant Editorial', text: 'rich vibrant yet tasteful color palette with crisp contrast' },
  neutral_minimal: { label: 'Neutral Minimal', text: 'restrained neutral palette of charcoal, stone, ivory, and subtle matte tones' },
};

/* ==========================================================================
   17 CATEGORY-SPECIFIC PROMPT ENGINEERING STRATEGIES
   ========================================================================== */
const CATEGORY_PROFILES = {
  photorealistic: {
    label: 'Photorealistic Photography',
    detect: /\b(photo|photograph|photorealistic|realistic|dslr|candid|street photo|raw photo|real life|hyperrealistic|lifelike)\b/i,
    lens: 'captured on a full-frame 35mm lens, natural f/2.8 depth of field',
    lighting: 'authentic natural lighting with realistic shadow falloff and highlights',
    composition: 'natural candid framing with realistic spatial scale',
    quality: 'true-to-life surface textures, fine optical detail, natural dynamic range, no artificial plastic smoothness',
  },
  cinematic: {
    label: 'Cinematic Photography',
    detect: /\b(cinematic|movie still|film still|anamorphic|epic scene|blockbuster|trailer shot|neo[- ]?noir)\b/i,
    lens: 'shot on an anamorphic 50mm cinema lens, subtle bokeh and natural depth falloff',
    lighting: 'dramatic directional key light, motivated practical glow, rich sculpted shadows',
    composition: 'wide theatrical composition with layered foreground and background depth',
    quality: 'subtle organic film grain, cohesive cinema color grade, immersive atmospheric haze',
  },
  portrait: {
    label: 'Portrait Photography',
    detect: /\b(portrait|headshot|selfie|man|woman|girl|boy|person|elderly|student|founder|ceo|model)\b/i,
    lens: '85mm portrait lens, shallow depth of field softly melting the background',
    lighting: 'soft flattering key light with delicate catchlights in the eyes and natural skin tones',
    composition: 'balanced eye-level portrait framing keeping natural proportions and expressive posture',
    quality: 'natural skin texture with pores and fine strands of hair, authentic expression, lifelike clothing fabric folds',
  },
  couple: {
    label: 'Couple Photography',
    detect: /\b(couple|bride|groom|wedding|romantic|holding hands|two lovers|husband and wife|boyfriend|girlfriend|two people together)\b/i,
    lens: '50mm prime lens with gentle shallow depth of field framing both subjects naturally',
    lighting: 'warm romantic directional light wrapping both figures with soft ambient fill',
    composition: 'intimate balanced two-person framing preserving natural spacing, gaze, and hand positions',
    quality: 'authentic facial likeness and natural expressions for both subjects, realistic garments, cohesive environmental atmosphere',
  },
  anime: {
    label: 'Anime & Manga',
    detect: /\b(anime|manga|studio ghibli|shonen|chibi|cel[- ]?shaded|japanese animation|otaku|waifu|visual novel)\b/i,
    lens: 'expressive anime cinematography with dynamic framing and subtle lens bloom',
    lighting: 'luminous atmospheric anime lighting with crisp rim highlights and painted sky gradients',
    composition: 'balanced dynamic frame with richly detailed scenic background layers',
    quality: 'clean confident line art, expressive eyes and hair silhouette, refined cel shading with painterly ambient color',
  },
  digital_art: {
    label: 'Digital Illustration',
    detect: /\b(digital art|concept art|illustration|fantasy art|painting|artwork|storybook|editorial art|matte painting)\b/i,
    lens: 'thoughtful artistic perspective guiding the viewer eye cleanly to the focal subject',
    lighting: 'expressive stylized lighting with strong value contrast and atmospheric bounce light',
    composition: 'deliberate focal hierarchy with harmonious shape language and visual storytelling',
    quality: 'refined layered brushwork, cohesive color palette, crisp focal detail, balanced visual weight',
  },
  '3d_render': {
    label: '3D Rendering',
    detect: /\b(3d|render|blender|octane|unreal engine|isometric|cgi|clay render|voxel|sculpt|low poly|ray tracing)\b/i,
    lens: 'clean 3D virtual camera with crisp perspective and subtle physically accurate depth of field',
    lighting: 'global illumination with soft studio area lights, crisp contact shadows, and subtle rim separation',
    composition: 'clean balanced hero presentation showcasing form, depth, and silhouette',
    quality: 'physically based materials, realistic roughness and subsurface scattering, sharp noise-free render',
  },
  product: {
    label: 'Product Photography',
    detect: /\b(product|bottle|watch|perfume|sneaker|shoe|headphones|packaging|cosmetic|gadget|phone mockup|commercial shot|studio shot)\b/i,
    lens: '90mm macro-capable studio lens with tack-sharp label and edge fidelity',
    lighting: 'precision softbox key light, clean specular edge reflections, controlled shadow gradient',
    composition: 'uncluttered commercial hero framing with balanced pedestal or clean backdrop',
    quality: 'crisp authentic materials (glass, brushed metal, matte plastic), zero dust artifacts, accurate geometry',
  },
  logo: {
    label: 'Logo & Branding Design',
    detect: /\b(logo|brand mark|wordmark|emblem|monogram|app icon|brand identity|vector mark|badge design)\b/i,
    lens: 'flat crisp 2D graphic vector presentation on a clean solid background',
    lighting: 'even flat graphic rendering without distracting photographic glare or clutter',
    composition: 'centered iconic symbol with strong symmetry, scalable geometry, and balanced negative space',
    quality: 'sharp clean vector edges, limited memorable color palette, timeless professional brand usability, legible at small sizes',
  },
  poster: {
    label: 'Posters & Advertisements',
    detect: /\b(poster|flyer|advertisement|ad banner|billboard|campaign|movie poster|event poster|promo graphic|book cover|album cover)\b/i,
    lens: 'bold editorial graphic framing optimized for instant visual impact from a distance',
    lighting: 'high-impact contrast directing immediate attention to the hero subject and message area',
    composition: 'structured poster hierarchy with clear focal point and dedicated breathing room for typography',
    quality: 'crisp print-ready visual polish, cohesive campaign palette, sharp graphic execution',
  },
  infographic: {
    label: 'Educational Infographic',
    detect: /\b(infographic|cheat sheet|visual guide|flowchart visual|educational chart|explainer graphic|step[- ]?by[- ]?step visual|diagram poster|timeline graphic)\b/i,
    lens: 'clean flat 2D editorial layout viewed straight-on for maximum readability',
    lighting: 'even bright flat design illumination with crisp figure-ground contrast',
    composition: 'organized structured grid with clear numbered sections, clean icons, and balanced whitespace',
    quality: 'sharp vector-style icons, consistent visual hierarchy, legible clean typography spacing, uncluttered educational clarity',
  },
  architecture: {
    label: 'Architecture & Interior Design',
    detect: /\b(architecture|building|interior|living room|kitchen|bedroom|villa|house|skyscrapers?|modern office|facade|campus building|temple|cathedral)\b/i,
    lens: '24mm architectural tilt-shift lens keeping vertical lines perfectly straight and parallel',
    lighting: 'refined natural daylight interacting with warm interior ambient fixtures',
    composition: 'balanced spatial perspective capturing depth, material rhythm, and human scale',
    quality: 'authentic concrete, glass, timber, and stone textures, realistic reflections, crisp architectural detailing',
  },
  landscape: {
    label: 'Landscape Photography',
    detect: /\b(landscape|mountain|ocean|beach|forest|waterfall|desert|valley|lake|sunset|sunrise|aurora|nature|meadow|canyon|skyline)\b/i,
    lens: 'wide 24mm landscape lens with deep front-to-back sharpness',
    lighting: 'evocative atmospheric light across sky, terrain, and water reflections',
    composition: 'expansive horizon balance with strong natural leading lines and foreground anchor',
    quality: 'rich natural foliage, rock, water, and cloud textures, subtle aerial perspective, authentic dynamic range',
  },
  social_media: {
    label: 'Social Media Graphics',
    detect: /\b(thumbnail|youtube|instagram|reel cover|social media|linkedin banner|carousel graphic|story graphic|tweet card)\b/i,
    lens: 'punchy eye-catching digital frame designed for small-screen clarity',
    lighting: 'clean crisp contrast making the primary subject pop immediately on mobile screens',
    composition: 'uncluttered focal subject with balanced negative space for clean text overlay',
    quality: 'vibrant harmonious palette, sharp modern aesthetic, polished creator-grade finish',
  },
  character: {
    label: 'Character Design',
    detect: /\b(character design|concept sheet|rpg character|warrior|mage|knight|superhero|mascot|cyborg|creature|mecha|avatar)\b/i,
    lens: 'clear full-figure or three-quarter character showcase framing with balanced stance',
    lighting: 'clean studio-style rim and key lighting revealing costume layers, silhouette, and materials',
    composition: 'dynamic appealing pose showing silhouette readability, accessories, and expressive personality',
    quality: 'coherent costume anatomy, distinct fabric/armor/leather textures, consistent design language',
  },
  scientific: {
    label: 'Scientific Illustration',
    detect: /\b(scientific|anatomy|biological|cell structure|molecule|dna|solar system|botanical|cross[- ]?section|cutaway|medical illustration|physics diagram)\b/i,
    lens: 'precise technical orthographic or clean cutaway educational perspective',
    lighting: 'clear even scientific illumination distinguishing every layer, membrane, and structure distinctly',
    composition: 'clean centered specimen presentation on an uncluttered neutral background with logical visual separation',
    quality: 'accurate educational proportions, sharp clean outlines, textbook-quality clarity without decorative noise',
  },
  ui_concept: {
    label: 'UI & Design Concepts',
    detect: /\b(ui design|ux mockup|dashboard|mobile app screen|website design|landing page|interface mockup|wireframe|saas app|dark mode ui)\b/i,
    lens: 'crisp straight-on digital product interface view or subtle angled device showcase',
    lighting: 'clean modern diffused UI lighting with crisp card elevation and subtle borders',
    composition: 'structured modern grid layout, balanced padding, clean visual hierarchy, consistent spacing rhythm',
    quality: 'sharp minimalist iconography, cohesive dark or light neutral palette, crisp contemporary product polish',
  },
};

/* ==========================================================================
   INTENT DETECTION (Generate vs Edit vs Non-Image Informational Questions)
   ========================================================================== */
const INFO_QUESTION_RE = /^(?:what\s+(?:is|are)|how\s+(?:does|do|to\s+learn|can\s+i\s+understand)|why\s+(?:does|do|is|are)|explain|describe|compare|difference\s+between|history\s+of|pros\s+and\s+cons|tutorial\s+on|list\s+the\s+best\s+ai\s+image)\b/i;

const EDIT_INTENT_RE = /\b(?:change\s+(?:the\s+)?(?:background|lighting|sky|color|clothes|clothing|outfit|hair|style|mood|time|season)|replace\s+(?:the\s+)?background|remove\s+(?:the\s+)?(?:object|person|people|text|watermark|clutter|background)|add\s+(?:a|an|some|the)\s+[a-z]|make\s+(?:it|this|the\s+image|the\s+photo)\s+(?:more\s+)?(?:realistic|cinematic|brighter|darker|anime|colorful|vintage|sharper|minimalist|3d|dramatic|night|rainy|snowy)|transform\s+(?:my|this|the)\s+(?:photo|image|picture)|convert\s+(?:it|this|the\s+image)\s+to|restore\s+(?:this|my|the)\s+(?:old\s+)?photo|edit\s+(?:this|the|my)\s+(?:image|photo|picture))\b/i;

const GENERATE_INTENT_RE = /^(?:please\s+|can\s+you\s+|could\s+you\s+)?(?:generate|create|make|draw|paint|render|design|illustrate|produce|craft)\s+(?:me\s+)?(?:an?\s+|the\s+|some\s+)?(?:ai\s+|realistic\s+|cinematic\s+|professional\s+|minimalist\s+|anime\s+|3d\s+|digital\s+|detailed\s+|high[- ]quality\s+|beautiful\s+|modern\s+|vintage\s+|cute\s+|epic\s+|dark\s+|futuristic\s+|watercolor\s+|oil\s+|educational\s+|scientific\s+|couple\s+|college\s+|company\s+|website\s+|mirror\s+|portrait\s+)*(?:image|picture|photo|photograph|portrait|selfie|illustration|artwork|poster|logo|icon|emblem|banner|wallpaper|infographic|graphic|render|sketch|painting|avatar|character|mockup|ui\s+concept|brand\s+mark|book\s+cover|album\s+cover|thumbnail|flyer|profile\s+picture|card\s+design)\b/i;

function detectImageIntent(rawText, opts = {}) {
  const txt = String(rawText || '').replace(/\s+/g, ' ').trim();
  if (!txt || txt.length < 4) return { kind: 'none', confidence: 0, prompt: '' };

  // Never trigger image generation on requests asking for a written TEXT prompt (e.g. "Generate a detailed image prompt for...")
  if (/\b(?:image|photo|picture|portrait|video|art|poster|logo|thumbnail|midjourney|dall-?e|flux|stable\s+diffusion|ai|system|chatgpt|text)\s+prompts?\b|\bprompts?\s+(?:for|to|about)\b/i.test(txt)) {
    return { kind: 'none', confidence: 0.95, prompt: '' };
  }

  // Never trigger image generation on ordinary informational/explanation questions
  if (INFO_QUESTION_RE.test(txt) && !/\b(?:generate|draw|render|design)\b/i.test(txt.split(' ').slice(0, 3).join(' '))) {
    return { kind: 'none', confidence: 0.95, prompt: '' };
  }
  if (/\b(?:how\s+(?:image|ai\s+image)\s+generation\s+works|what\s+is\s+(?:flux|stable\s+diffusion|midjourney|dall-?e|prompt\s+engineering)|explain\s+prompt\s+engineering|compare\s+.*\bmodels?\b)\b/i.test(txt)) {
    return { kind: 'none', confidence: 0.96, prompt: '' };
  }

  // Conversational edit (e.g. "Change the background to a beautiful park") when a previous image exists
  if (EDIT_INTENT_RE.test(txt) && (opts.hasReferenceImage || /\b(the\s+image|this\s+image|the\s+photo|my\s+photo|this\s+photo|change\s+the\s+background|make\s+it\s+more)\b/i.test(txt))) {
    return { kind: 'edit', confidence: 0.92, prompt: txt };
  }

  // Explicit image generation request
  const genMatch = txt.match(GENERATE_INTENT_RE);
  if (genMatch) {
    // Strip leading polite command wrapper while keeping the complete visual description intact
    const cleaned = txt
      .replace(/^(?:please\s+|can\s+you\s+|could\s+you\s+)?(?:generate|create|make|draw|paint|render|design|illustrate|produce|craft)\s+(?:me\s+)?/i, '')
      .replace(/^(?:an?\s+|the\s+)?(?:ai\s+)?(?:image|picture|photo|photograph|illustration|artwork|render)\s+(?:of|showing|depicting|with|featuring)\s+/i, '')
      .trim();
    return { kind: 'generate', confidence: 0.95, prompt: cleaned || txt };
  }

  // Also accept direct "image of ..." / "logo for ..." / "poster for ..." phrasing
  if (/^(?:a\s+|an\s+)?(?:logo|poster|infographic|wallpaper|portrait|cinematic\s+photo|realistic\s+photo|anime\s+character|3d\s+render)\s+(?:of|for|showing|featuring)\s+(.{4,})/i.test(txt)) {
    return { kind: 'generate', confidence: 0.85, prompt: txt };
  }

  return { kind: 'none', confidence: 0, prompt: '' };
}

/* ==========================================================================
   CATEGORY DETECTION & CONSTRAINT PRESERVATION
   ========================================================================== */
function detectCategory(rawPrompt, styleKey = 'auto') {
  const s = String(rawPrompt || '');
  // Explicit high-signal content categories override generic style defaults
  const priorityOrder = [
    'logo', 'infographic', 'ui_concept', 'scientific', 'poster', 'social_media',
    'couple', 'product', 'architecture', 'character', 'anime', '3d_render',
    'landscape', 'portrait', 'cinematic', 'digital_art', 'photorealistic',
  ];
  for (const key of priorityOrder) {
    if (CATEGORY_PROFILES[key] && CATEGORY_PROFILES[key].detect.test(s)) {
      return key;
    }
  }
  if (styleKey && CATEGORY_PROFILES[styleKey]) return styleKey;
  if (styleKey === 'professional_photo') return 'photorealistic';
  if (styleKey === 'illustration' || styleKey === 'watercolor' || styleKey === 'oil_painting' || styleKey === 'sketch' || styleKey === 'cartoon') {
    return 'digital_art';
  }
  if (styleKey === 'cyberpunk') return 'cinematic';
  if (styleKey === 'minimalist') return 'product';
  return 'photorealistic';
}

function extractPreservedConstraints(rawPrompt) {
  const txt = String(rawPrompt || '').trim();
  const quotedTexts = [];
  const seenQ = new Set();
  const qRe = /["“”]([^"“”]{1,80})["“”]|'([^']{2,60})'/g;
  let m;
  while ((m = qRe.exec(txt)) !== null) {
    const val = (m[1] || m[2] || '').trim();
    if (val && !seenQ.has(val.toLowerCase())) {
      seenQ.add(val.toLowerCase());
      quotedTexts.push(val);
    }
  }
  const counts = (txt.match(/\b(?:one|two|three|four|five|six|seven|eight|nine|ten|pair\s+of|couple|\d+)\s+[a-z][a-z\s]{1,22}/gi) || []).slice(0, 6);
  return {
    quotedTexts,
    counts,
    wordCount: txt ? txt.split(/\s+/).filter(Boolean).length : 0,
  };
}

/* ==========================================================================
   ADAPTIVE PROMPT ENHANCEMENT ENGINE (6 MODES, NO ARBITRARY WORD CAP)
   ========================================================================== */
function buildStructuredPrompt(rawPrompt, opts = {}) {
  const base = String(rawPrompt || '').replace(/\s+/g, ' ').trim();
  if (!base) {
    return {
      original: '',
      enhanced: '',
      category: 'photorealistic',
      categoryLabel: CATEGORY_PROFILES.photorealistic.label,
      mode: opts.mode || 'enhance',
      style: opts.style || 'auto',
      additions: [],
      preservedConstraints: { quotedTexts: [], counts: [], wordCount: 0 },
      negativePrompt: '',
    };
  }

  const mode = String(opts.mode || 'enhance').toLowerCase();
  const styleKey = STYLE_PRESETS[opts.style] ? opts.style : 'auto';
  const stylePreset = STYLE_PRESETS[styleKey];
  const category = detectCategory(base, styleKey);
  const profile = CATEGORY_PROFILES[category] || CATEGORY_PROFILES.photorealistic;
  const constraints = extractPreservedConstraints(base);
  const lower = base.toLowerCase();

  // Creative toolbar overrides
  const lightingOpt = LIGHTING_OPTIONS[opts.lighting] ? LIGHTING_OPTIONS[opts.lighting].text : '';
  const cameraOpt = CAMERA_ANGLE_OPTIONS[opts.cameraAngle] ? CAMERA_ANGLE_OPTIONS[opts.cameraAngle].text : '';
  const compOpt = COMPOSITION_OPTIONS[opts.composition] ? COMPOSITION_OPTIONS[opts.composition].text : '';
  const paletteOpt = COLOR_PALETTE_OPTIONS[opts.colorPalette] ? COLOR_PALETTE_OPTIONS[opts.colorPalette].text : '';

  const additions = [];
  let core = base;

  // Preserve requested exact typography text on logos, posters, infographics, etc.
  const pushUnique = (phrase) => {
    const clean = String(phrase || '').trim();
    if (!clean) return;
    if (!lower.includes(clean.toLowerCase()) && !additions.some((a) => a.toLowerCase() === clean.toLowerCase())) {
      additions.push(clean);
    }
  };

  if (mode === 'simplify') {
    // Distill cleanly: if a previous enhancement appended a ". <director clauses>" block, keep core idea
    let seedCore = base;
    if (seedCore.length > 140 && seedCore.includes('. ')) {
      const firstSentence = seedCore.split('. ')[0].trim();
      if (firstSentence.length >= 16) seedCore = firstSentence;
    }
    const stripped = seedCore
      .replace(/\b(?:ultra[- ]?detailed|hyper[- ]?realistic|masterpiece|trending on artstation|award[- ]?winning|best quality|4k|8k|hdr|volumetric|intricate|photorealistic masterpiece|sharp focus)\b/gi, '')
      .replace(/\s*,\s*,+/g, ', ')
      .replace(/\s{2,}/g, ' ')
      .replace(/^[,.\s]+|[,.\s]+$/g, '')
      .trim();
    core = stripped || seedCore;
    if (stylePreset.boost && styleKey !== 'auto') pushUnique(stylePreset.boost.split(',')[0]);
    if (lightingOpt) pushUnique(lightingOpt);
    if (paletteOpt) pushUnique(paletteOpt);
    const out = additions.length ? `${core}, ${additions.join(', ')}` : core;
    return {
      original: base,
      enhanced: out,
      category,
      categoryLabel: profile.label,
      mode,
      style: styleKey,
      additions,
      preservedConstraints: constraints,
      negativePrompt: buildNegativePrompt(category, styleKey, opts.negativePrompt),
    };
  }

  if (mode === 'style_change') {
    // Cleanly replace style wording while preserving subject, clothing, pose, counts & text
    if (stylePreset.boost) pushUnique(stylePreset.boost);
    if (lightingOpt) pushUnique(lightingOpt);
    if (cameraOpt) pushUnique(cameraOpt);
    if (compOpt) pushUnique(compOpt);
    if (paletteOpt) pushUnique(paletteOpt);
    pushUnique('preserve original subject, pose, clothing, proportions, and layout exactly');
  } else if (mode === 'realistic') {
    pushUnique('authentic real-world photograph');
    pushUnique(cameraOpt || 'captured on a full-frame 35mm lens, natural perspective and optical depth');
    pushUnique(lightingOpt || 'true-to-life natural lighting with accurate shadows and reflections');
    pushUnique('natural skin pores, realistic fabric weave, organic imperfections, true material grain, no artificial glossy look');
    if (compOpt) pushUnique(compOpt);
    if (paletteOpt) pushUnique(paletteOpt);
  } else if (mode === 'cinematic') {
    pushUnique('cinematic film still');
    pushUnique(cameraOpt || 'anamorphic 50mm cinema lens, dramatic depth of field and subtle bokeh');
    pushUnique(lightingOpt || 'dramatic directional key lighting, soft volumetric atmosphere, sculpted shadows');
    pushUnique(compOpt || 'widescreen theatrical composition with layered foreground and background depth');
    pushUnique(paletteOpt || 'rich balanced cinema color grading');
    pushUnique('subtle organic film grain, evocative mood and visual storytelling');
  } else if (mode === 'details') {
    pushUnique('heightened micro-detail across textures, surfaces, edges, and fine materials');
    pushUnique(lightingOpt || profile.lighting);
    if (cameraOpt) pushUnique(cameraOpt);
    if (compOpt) pushUnique(compOpt);
    if (paletteOpt) pushUnique(paletteOpt);
    pushUnique('crisp optical clarity, layered spatial depth, clean balanced contrast without oversharpening');
  } else {
    // Adaptive 'enhance' mode: concise for simple prompts, rich professional direction for complex ones
    if (stylePreset.boost) pushUnique(stylePreset.boost);

    const hasLensCue = /\b(lens|camera|mm|shot on|angle|close[- ]?up|wide[- ]?shot|macro|overhead|portrait lens|perspective)\b/i.test(lower);
    const hasLightCue = /\b(light|lighting|lit|golden hour|blue hour|neon|sunset|sunrise|daylight|shadow|dramatic|glow|backlit|overcast)\b/i.test(lower);
    const hasCompCue = /\b(composition|framing|centered|symmetrical|rule of thirds|negative space|leading lines|layout|grid)\b/i.test(lower);
    const hasPaletteCue = /\b(color|palette|monochrome|black and white|pastel|vibrant|warm|cool|earthy|neutral|tones?)\b/i.test(lower);

    const isSimple = constraints.wordCount <= 8;
    if (cameraOpt) pushUnique(cameraOpt);
    else if (!hasLensCue && !isSimple) pushUnique(profile.lens);
    else if (!hasLensCue && isSimple && ['portrait', 'couple', 'product', 'architecture', 'landscape'].includes(category)) {
      pushUnique(profile.lens);
    }

    if (lightingOpt) pushUnique(lightingOpt);
    else if (!hasLightCue) pushUnique(profile.lighting);

    if (compOpt) pushUnique(compOpt);
    else if (!hasCompCue && (!isSimple || ['cinematic', 'logo', 'poster', 'infographic', 'ui_concept', 'scientific'].includes(category))) {
      pushUnique(profile.composition);
    }

    if (paletteOpt) pushUnique(paletteOpt);
    else if (!hasPaletteCue && constraints.wordCount >= 6) {
      pushUnique('harmonious cohesive color palette');
    }

    pushUnique(profile.quality);
  }

  if (opts.editMode && opts.editInstruction) {
    core = `${base}, requested modification: ${String(opts.editInstruction).trim()}`;
  }

  if (constraints.quotedTexts.length && ['logo', 'poster', 'infographic', 'social_media', 'ui_concept'].includes(category)) {
    pushUnique(`render exact text ${constraints.quotedTexts.map((t) => `"${t}"`).join(', ')} clearly and accurately with clean spacing`);
  }

  const cleanCore = String(core || '').replace(/[.!?,;\s]+$/, '');
  const enhanced = additions.length ? `${cleanCore}. ${additions.join(', ')}` : cleanCore;

  return {
    original: base,
    enhanced,
    category,
    categoryLabel: profile.label,
    mode,
    style: styleKey,
    additions,
    preservedConstraints: constraints,
    negativePrompt: buildNegativePrompt(category, styleKey, opts.negativePrompt),
  };
}

function buildNegativePrompt(category, styleKey, customNeg = '') {
  if (String(customNeg || '').trim()) return String(customNeg).trim();
  if (category === 'logo' || category === 'infographic' || category === 'ui_concept') {
    return 'blurry edges, cluttered background, messy typography, distorted letters, noisy photographic grain, watermark, low resolution';
  }
  if (category === 'scientific') {
    return 'inaccurate proportions, messy smudges, decorative clutter, cartoon distortion, blurry lines, watermark';
  }
  if (styleKey === 'anime' || styleKey === 'cartoon' || category === 'anime') {
    return 'muddy lines, distorted hands, extra limbs, blurry face, low quality, watermark, oversaturated noise';
  }
  return 'blurry, low quality, distorted anatomy, extra fingers, duplicate limbs, watermark, text artifacts, plastic skin, oversaturated';
}

/* ==========================================================================
   PROVIDER-AWARE OPTIMIZER (Preserves essential user instructions!)
   ========================================================================== */
function optimizePromptForProvider(prompt, maxChars = 0) {
  const txt = String(prompt || '').replace(/\s+/g, ' ').trim();
  if (!maxChars || maxChars <= 0 || txt.length <= maxChars) return txt;
  // Prefer splitting on sentence/comma boundaries so phrases aren't chopped mid-word
  const clipped = txt.slice(0, maxChars - 1);
  const lastSep = Math.max(clipped.lastIndexOf('. '), clipped.lastIndexOf(', '), clipped.lastIndexOf(' '));
  return (lastSep > Math.floor(maxChars * 0.65) ? clipped.slice(0, lastSep) : clipped).replace(/[,;\s]+$/, '');
}

/* ==========================================================================
   OPTIONAL FREE-LLM PROMPT DIRECTOR SYSTEM PROMPT
   ========================================================================== */
function buildLlmPromptDirectorInstruction(opts = {}) {
  const mode = String(opts.mode || 'enhance').toLowerCase();
  const categoryLabel = (CATEGORY_PROFILES[opts.category] || CATEGORY_PROFILES.photorealistic).label;
  const styleLabel = (STYLE_PRESETS[opts.style] || STYLE_PRESETS.auto).label;
  const modeMap = {
    enhance: 'Elevate the user idea into a vivid, precise, production-ready image-generation prompt tailored to its category.',
    details: 'Enrich material textures, surfaces, micro-details, and spatial depth while keeping the exact scene intact.',
    realistic: 'Rewrite into an authentic, true-to-life photographic prompt with natural optics, shadows, and realistic textures.',
    cinematic: 'Rewrite into a dramatic, atmospheric cinematic film-still prompt with motivated lighting, composition, and color grading.',
    simplify: 'Distill into a clean, concise, high-impact prompt removing fluff while keeping every essential subject, color, pose, and text.',
    style_change: `Transform the artistic style cleanly to "${styleLabel}" while preserving every subject, pose, clothing item, count, and text.`,
  };
  return [
    'You are CogniSphere AI Prompt Director — an expert photographer, cinematographer, graphic designer, and visual prompt engineer.',
    `Category: ${categoryLabel}. Target style: ${styleLabel}.`,
    modeMap[mode] || modeMap.enhance,
    'Strict rules:',
    '1. NEVER change, omit, or contradict the user subject, counts, clothing, pose, colors, quoted text, or background requirements.',
    '2. Include ONLY details relevant to this category (e.g., lens/skin for portraits; clean vector geometry & typography for logos; structured grid for infographics).',
    '3. Match prompt length naturally to complexity (concise for simple ideas, richly structured for complex ideas).',
    '4. Output ONLY the final prompt text. No preamble, no quotes around the whole prompt, no markdown headers, no bullet points.',
  ].join('\n');
}

function getPromptConfigCatalog() {
  return {
    styles: Object.entries(STYLE_PRESETS).map(([id, v]) => ({ id, label: v.label })),
    categories: Object.entries(CATEGORY_PROFILES).map(([id, v]) => ({ id, label: v.label })),
    lighting: Object.entries(LIGHTING_OPTIONS).map(([id, v]) => ({ id, label: v.label })),
    cameraAngles: Object.entries(CAMERA_ANGLE_OPTIONS).map(([id, v]) => ({ id, label: v.label })),
    compositions: Object.entries(COMPOSITION_OPTIONS).map(([id, v]) => ({ id, label: v.label })),
    colorPalettes: Object.entries(COLOR_PALETTE_OPTIONS).map(([id, v]) => ({ id, label: v.label })),
    modes: [
      { id: 'enhance', label: 'Enhance Prompt' },
      { id: 'details', label: 'Improve Details' },
      { id: 'realistic', label: 'Make More Realistic' },
      { id: 'cinematic', label: 'Make More Cinematic' },
      { id: 'simplify', label: 'Simplify Prompt' },
      { id: 'style_change', label: 'Change Style' },
    ],
  };
}

/* ==========================================================================
   CONVERSATIONAL PROMPT REFINEMENT (Preserves approved details!)
   ========================================================================== */
function buildLlmRefineInstruction(opts = {}) {
  const categoryLabel = (CATEGORY_PROFILES[opts.category] || CATEGORY_PROFILES.photorealistic).label;
  const styleLabel = (STYLE_PRESETS[opts.style] || STYLE_PRESETS.auto).label;
  return [
    'You are CogniSphere AI Creative Director performing an incremental conversational update to an existing image-generation prompt.',
    `Category: ${categoryLabel}. Target style: ${styleLabel}.`,
    opts.editMode ? 'Mode: image-to-image editing. Preserve subject identity, pose, and unchanged elements.' : 'Mode: text-to-image prompt refinement.',
    'Strict rules:',
    '1. PRESERVE every previously approved detail (subject, count, face/identity, clothing, pose, colors, quoted text, lighting, setting, lens) UNLESS the new user instruction explicitly replaces that specific detail.',
    '2. Seamlessly integrate the new user instruction directly into the prompt.',
    '3. Do NOT restart from scratch. Do NOT drop prior background/lighting/style instructions when adding a different attribute.',
    '4. Output ONLY the single updated final prompt text. No preamble, no markdown, no bullets, no surrounding quotes.',
  ].join('\n');
}

function mergePromptIncrementally(currentPrompt, instruction, opts = {}) {
  const cur = String(currentPrompt || '').replace(/\s+/g, ' ').trim();
  const inst = String(instruction || '').replace(/\s+/g, ' ').trim();
  if (!cur) return buildStructuredPrompt(inst, opts).enhanced;
  if (!inst) return cur;

  let updated = cur;
  const lowInst = inst.toLowerCase();

  // Replace existing background clause cleanly if user explicitly changes background
  if (/\b(?:change|replace|swap|switch)\s+(?:the\s+)?background\s+(?:to|with)\s+/i.test(inst)) {
    const newBg = inst.replace(/^[\s\S]*?\b(?:change|replace|swap|switch)\s+(?:the\s+)?background\s+(?:to|with)\s+/i, '').replace(/[.!]+$/, '').trim();
    if (newBg) {
      if (/\bbackground\s*[:of]*\s+[^.,;]+/i.test(updated)) {
        updated = updated.replace(/\bbackground\s+(?:is\s+|of\s+|features\s+)?[^.,;]+/i, `background set in ${newBg}`);
      } else if (/\bset in\s+[^.,;]+/i.test(updated)) {
        updated = updated.replace(/\bset in\s+[^.,;]+/i, `set in ${newBg}`);
      } else {
        updated = `${updated.replace(/[.\s]+$/, '')}, background changed to ${newBg}`;
      }
      return updated;
    }
  }

  // Upgrade lighting cleanly without wiping background/subject
  if (/\b(?:golden[- ]hour|blue[- ]hour|neon|sunset|sunrise|candlelight|studio\s+lighting|dramatic\s+lighting|soft\s+daylight|moonlight|overcast)\b/i.test(lowInst)) {
    const cleanInst = inst.replace(/^(?:use|add|switch\s+to|make\s+(?:the\s+)?lighting)\s+/i, '').replace(/[.!]+$/, '').trim();
    if (/\b(?:natural|soft|dramatic|warm|cool|golden[- ]hour|blue[- ]hour|studio|balanced)\s+(?:[\w-]+\s+){0,3}lighting\b/i.test(updated)) {
      updated = updated.replace(/\b(?:natural|soft|dramatic|warm|cool|golden[- ]hour|blue[- ]hour|studio|balanced)\s+(?:[\w-]+\s+){0,3}lighting\b/i, cleanInst);
    } else {
      updated = `${updated.replace(/[.\s]+$/, '')}, ${cleanInst}`;
    }
    return updated;
  }

  // Handle realism / cinematic / style nudges cleanly
  if (/\bmore\s+realistic\b|\bphotorealistic\b/i.test(lowInst)) {
    return `${updated.replace(/[.\s]+$/, '')}, enhanced photorealistic authenticity, natural skin and material textures, realistic optical depth of field, true-to-life shadows and highlights`;
  }
  if (/\bmore\s+cinematic\b|\bcinematic\b/i.test(lowInst) && lowInst.split(/\s+/).length <= 6) {
    return `${updated.replace(/[.\s]+$/, '')}, dramatic cinematic film-still look, rich atmospheric depth, motivated rim lighting, subtle anamorphic bokeh, cohesive theatrical color grading`;
  }

  // General incremental refinement: append cleanly while preserving everything before
  const cleanInst = inst.replace(/[.!]+$/, '').trim();
  if (updated.toLowerCase().includes(cleanInst.toLowerCase())) return updated;
  return `${updated.replace(/[.\s]+$/, '')}, ${cleanInst}`;
}

function classifyChatImageTurn(rawText, opts = {}) {
  const txt = String(rawText || '').replace(/\s+/g, ' ').trim();
  if (!txt || txt.length < 2) return { kind: 'none', confidence: 0, prompt: '' };

  const hasActiveDesign = Boolean(opts.hasActiveDesign);
  const hasUploadedImage = Boolean(opts.hasUploadedImage);
  const hasPreviousImage = Boolean(opts.hasPreviousImage);

  // 1. Prompt-writing request ONLY ("give me only the image prompt", "write a Midjourney prompt")
  if (/\b(?:image|photo|picture|portrait|video|art|poster|logo|thumbnail|midjourney|dall-?e|flux|stable\s+diffusion|ai|system|chatgpt|text)\s+prompts?\b|\bprompts?\s+(?:for|to|about)\b/i.test(txt)) {
    return { kind: 'prompt_only', confidence: 0.96, prompt: '' };
  }

  // 2. Informational/explanation question -> normal chat
  if (INFO_QUESTION_RE.test(txt) && !/\b(?:generate|draw|render|design)\b/i.test(txt.split(' ').slice(0, 3).join(' '))) {
    return { kind: 'none', confidence: 0.95, prompt: '' };
  }
  if (/\b(?:how\s+(?:image|ai\s+image)\s+generation\s+works|what\s+is\s+(?:flux|stable\s+diffusion|midjourney|dall-?e|prompt\s+engineering)|explain\s+prompt\s+engineering|compare\s+.*\bmodels?\b)\b/i.test(txt)) {
    return { kind: 'none', confidence: 0.96, prompt: '' };
  }

  // 3. Explicit "generate it" / "now generate" action for an active Image Prompt Card
  if (hasActiveDesign && /^(?:please\s+)?(?:now\s+)?(?:generate|render|create|make|run|do)\s+(?:it|this|that|now|the\s+image|this\s+image|please|it\s+now)[.!?\s]*$/i.test(txt)) {
    return { kind: 'generate_action', confidence: 0.96, prompt: '' };
  }

  // 4. Variations request ("generate another variation", "make another version")
  if ((hasActiveDesign || hasPreviousImage) && /^(?:please\s+)?(?:generate|create|make|give\s+me|try)\s+(?:another|one\s+more|a\s+new|a\s+different)\s+(?:variation|version|take|option|render|image)\b/i.test(txt)) {
    return { kind: 'variation_action', confidence: 0.94, prompt: txt };
  }

  // 5. Image uploaded or referencing an existing generated image with an edit instruction
  if (EDIT_INTENT_RE.test(txt) && (hasUploadedImage || (hasPreviousImage && /\b(it|this\s+image|the\s+image|this\s+photo|the\s+photo|my\s+photo|previous|last\s+image)\b/i.test(txt)))) {
    return { kind: 'edit', confidence: 0.92, prompt: txt };
  }

  // 6. Conversational refinement on an active Image Prompt Card
  if (hasActiveDesign && /^(?:(?:please\s+)?(?:change|update|replace|swap|switch|make|use|add|remove|put|set|give|try|keep|same|darker|brighter|warmer|cooler|zoom|close[- ]?up|wide[- ]?shot|portrait|landscape|more|less|simplify|enhance|improve|you\s+decide)\b)/i.test(txt)) {
    // Make sure user isn't starting a brand new unrelated topic like "make a python script"
    if (!/\b(?:python|java|c\+\+|javascript|typescript|sql|html|css|code|program|function|email|letter|essay|table|formula)\b/i.test(txt)) {
      return { kind: 'refine', confidence: 0.9, prompt: txt };
    }
  }

  // 7. Vague image request ("create an image", "make a logo") -> needs short smart clarification
  if (/^(?:please\s+|can\s+you\s+)?(?:generate|create|make|draw|design)\s+(?:me\s+)?(?:an?\s+)?(?:image|picture|photo|logo|poster|illustration|artwork)[.!?\s]*$/i.test(txt)) {
    return { kind: 'clarify', confidence: 0.9, prompt: txt };
  }

  // 8. Brand-new image design request (with subject/description)
  const base = detectImageIntent(txt, { hasReferenceImage: hasUploadedImage || hasPreviousImage });
  if (base.kind === 'edit') return { kind: 'edit', confidence: base.confidence, prompt: base.prompt };
  if (base.kind === 'generate') return { kind: 'design', confidence: base.confidence, prompt: base.prompt };

  return { kind: 'none', confidence: 0, prompt: '' };
}

module.exports = {
  STYLE_PRESETS,
  LIGHTING_OPTIONS,
  CAMERA_ANGLE_OPTIONS,
  COMPOSITION_OPTIONS,
  COLOR_PALETTE_OPTIONS,
  CATEGORY_PROFILES,
  detectImageIntent,
  classifyChatImageTurn,
  detectCategory,
  extractPreservedConstraints,
  buildStructuredPrompt,
  mergePromptIncrementally,
  optimizePromptForProvider,
  buildLlmPromptDirectorInstruction,
  buildLlmRefineInstruction,
  getPromptConfigCatalog,
};
