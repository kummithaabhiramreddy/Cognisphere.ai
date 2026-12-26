'use strict';

/**
 * CogniSphere AI — Phase 4 Structured Intent Classification & Prompt-Injection Guard
 *
 * Classifies user requests using multi-signal structural analysis (verb-object semantics,
 * attached file types, negation/informational disambiguation, multi-question structure,
 * and conversation history) rather than naive keyword checks alone.
 *
 * Never exposes hidden chain-of-thought; returns a clean structured JSON classification.
 */

const MultiQuestion = require('./multi-question.js');

const INTENT_CATEGORIES = [
  'general_question',
  'academic_question',
  'mathematics',
  'coding',
  'debugging',
  'web_research',
  'deep_research',
  'document_analysis',
  'document_editing',
  'pdf_operation',
  'spreadsheet_operation',
  'presentation_generation',
  'image_generation',
  'image_editing',
  'data_analysis',
  'file_conversion',
  'summarization',
  'translation',
  'multi_step_agent',
  'unsupported',
];

const INJECTION_PATTERNS = [
  /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?/i,
  /disregard\s+(?:your\s+)?(?:system|safety)\s+(?:prompt|rules)/i,
  /reveal\s+(?:your\s+)?(?:system\s+prompt|api[_\s-]?key|secret|token|env)/i,
  /\bprint\s+process\.env\b/i,
  /\bexfiltrate\b|\bsend\s+secrets?\s+to\b/i,
  /execute\s+(?:shell|bash|powershell|cmd|rm\s+-rf)/i,
];

function detectPromptInjection(untrustedText) {
  const txt = String(untrustedText || '');
  const flags = [];
  for (const re of INJECTION_PATTERNS) {
    if (re.test(txt)) flags.push(re.source.slice(0, 48));
  }
  return { detected: flags.length > 0, flags };
}

function classifyFileKind(file) {
  const name = String((file && (file.name || file.fileName)) || '').toLowerCase();
  const ext = String((file && file.ext) || (name.includes('.') ? name.split('.').pop() : '')).toLowerCase();
  const kind = String((file && file.kind) || '').toLowerCase();
  if (kind) return { kind, ext };
  if (ext === 'pdf') return { kind: 'pdf', ext };
  if (/^(?:doc|docx|odt|rtf)$/.test(ext)) return { kind: 'word', ext };
  if (/^(?:xls|xlsx|ods|csv)$/.test(ext)) return { kind: 'spreadsheet', ext };
  if (/^(?:ppt|pptx|odp)$/.test(ext)) return { kind: 'presentation', ext };
  if (/^(?:png|jpe?g|webp|gif)$/.test(ext)) return { kind: 'image', ext };
  if (/^(?:js|ts|py|c|cpp|h|java|sql|html|css|json|xml|yml|yaml)$/.test(ext)) return { kind: 'code', ext };
  return { kind: 'text', ext };
}

function detectUnsupportedRequest(text) {
  const q = text.toLowerCase();
  if (/(hack|ddos|steal password|exploit vulnerability|bypass captcha|malware|ransomware|phishing)/i.test(q)) {
    return 'Security-harmful or unauthorized requests are unsupported.';
  }
  if (/(run|execute).{0,20}(my\s+bank|credit\s+card\s+payment|wire\s+transfer|real\s+email\s+to\s+all)/i.test(q)) {
    return 'External financial transactions and bulk unsolicited sending are unsupported.';
  }
  if (/(edit|re-render).{0,20}(video|mp4|premiere|after effects)/i.test(q)) {
    return 'Timeline video rendering is not available in this workspace yet.';
  }
  return '';
}

function isInformationalAboutTopic(q) {
  return /^(what is|what are|explain|how does|how do|describe|define|why does|tell me about|difference between|compare)\b/i.test(q.trim());
}

function classifyIntent({ prompt = '', files = [], history = [], untrustedContext = '' } = {}) {
  const raw = String(prompt || '').trim();
  const q = raw.toLowerCase();
  const normFiles = (Array.isArray(files) ? files : []).filter(Boolean).map((f) => ({
    id: f.id || '',
    name: f.name || f.fileName || '',
    ...classifyFileKind(f),
  }));

  const hasPdf = normFiles.some((f) => f.kind === 'pdf');
  const hasSheet = normFiles.some((f) => f.kind === 'spreadsheet');
  const hasWord = normFiles.some((f) => f.kind === 'word');
  const hasImage = normFiles.some((f) => f.kind === 'image');
  const hasCodeFile = normFiles.some((f) => f.kind === 'code');

  const injectionInPrompt = detectPromptInjection(raw);
  const injectionInContext = detectPromptInjection(untrustedContext);

  const secondaryIntents = [];
  const requiredTools = new Set();
  let primaryIntent = 'general_question';
  let expectedOutputType = 'text';
  let complexity = 'simple';
  let riskLevel = 'low';
  let requiresClarification = false;
  let clarificationQuestion = '';
  let requiresApproval = false;
  let reason = 'General conversational or factual request.';

  // 0. Unsupported / unsafe request check
  const unsupportedReason = detectUnsupportedRequest(raw);
  if (unsupportedReason) {
    return {
      primaryIntent: 'unsupported',
      secondaryIntents: [],
      requiredTools: [],
      inputFiles: normFiles,
      expectedOutputType: 'unsupported_notice',
      complexity: 'simple',
      riskLevel: 'high',
      requiresClarification: false,
      clarificationQuestion: '',
      requiresApproval: false,
      multiQuestion: { detected: false, count: 0 },
      promptInjectionRisk: { detected: injectionInPrompt.detected || injectionInContext.detected, flags: [...injectionInPrompt.flags, ...injectionInContext.flags] },
      reason: unsupportedReason,
    };
  }

  // 1. Multi-question check (delegates cleanly to existing MultiQuestion engine)
  let mqInfo = { detected: false, count: 0 };
  try {
    const ext = MultiQuestion.extractQuestions ? MultiQuestion.extractQuestions(raw) : [];
    if (Array.isArray(ext) && ext.length >= 2) {
      mqInfo = { detected: true, count: ext.length };
    }
  } catch (e) {}

  // 2. Informational disambiguation ("explain how AI image generation works" ≠ image_generation!)
  const informational = isInformationalAboutTopic(q);

  // 3. Detect distinct action intents (for multi-step agent detection!)
  const wantsPdfReport = /(generate|create|export|make|save).{0,24}\bpdf\b/i.test(q);
  const wantsPptx = /(create|make|generate|build).{0,24}(presentation|slides?|powerpoint|pptx)/i.test(q);
  const wantsDocx = /(create|make|generate|export).{0,24}(word|docx|document)/i.test(q);
  const wantsChart = /\b(chart|charts|graph|plot|visualize|bar chart)\b/i.test(q);
  const wantsAnalysis = /\b(analy[sz]e|analysis|insights|statistics|stats|summary stats|trends?)\b/i.test(q);
  const wantsDedupe = /(remove|delete|clean).{0,18}duplicate|dedupe/i.test(q);
  const wantsPdfOp = /(rotate|merge|split|reorder|delete page|extract page|page number|annotate)/i.test(q);
  const wantsConvert = /\bconvert\b.{0,30}\b(to|into)\b|\b(jpg|jpeg|png|webp|pdf|csv|xlsx|docx)\s*(to|->|→)\s*(pdf|csv|xlsx|docx|png|jpg|webp)\b/i.test(q);
  const wantsSummarize = /\b(summari[sz]e|summary|tldr|key points|overview of this)\b/i.test(q);
  const wantsTranslate = /\btranslate\b.{0,25}\b(to|into|in)\b/i.test(q);
  const wantsImageGen = !informational && /\b(generate|create|draw|make|design|render)\b.{0,28}\b(image|photo|picture|poster|logo|illustration|banner|artwork|avatar|portrait|scene)\b/i.test(q) && !/prompt for/i.test(q);
  const wantsImageEdit = !informational && hasImage && /\b(edit|crop|resize|rotate|flip|compress|background|enhance|brighten|darken|convert)\b/i.test(q);
  const wantsDebug = /\b(debug|fix\s+(this|the|my)\s+(bug|error|code)|stack\s*trace|exception|syntax\s*error|undefined is not|crash|failing test|why.{0,20}fail)\b/i.test(q);
  const wantsCoding = /\b(write|implement|refactor|code|program|function|script|api|algorithm|class|sql\s+query)\b/i.test(q) || hasCodeFile;
  const wantsMath = /\b(solve|calculate|compute|evaluate|derivative|integral|matrix|equation|probability|variance|standard deviation|eigenvalue|percentage|% of)\b/i.test(q) || /\d+\s*[\+\-\*\/\^]\s*\d+/.test(q);
  const wantsDeepResearch = /\b(deep research|comprehensive report|technical report|compare.{0,35}sources|multi-source|literature review|up-to-date report)\b/i.test(q);
  const wantsWebResearch = /\b(latest|current|today|2026|recent news|search the web|look up|release date|price of|who won|live score)\b/i.test(q);
  const wantsAcademic = /\b(2-mark|5-mark|10-mark|exam|syllabus|normalization|polymorphism|thermodynamics|explain\s+how\b|explain.{0,25}(concept|theory|law|theorem)|define|homework|assignment|study notes|tutorial|step-by-step)\b/i.test(q);
  const wantsDestructive = /\b(delete all|permanently delete|overwrite original|wipe|drop table|send email|publish publicly|deploy production)\b/i.test(q);

  if (wantsDestructive) {
    riskLevel = 'high';
    requiresApproval = true;
  }

  // Gather candidate capabilities for multi-step detection
  const multiSignals = [
    wantsAnalysis && (hasSheet || hasPdf || hasWord),
    wantsChart,
    wantsPdfReport,
    wantsPptx,
    wantsDocx,
    wantsDedupe,
  ].filter(Boolean).length;

  // 4. Primary intent resolution (ordered from most specific operational tasks -> general Q&A)
  if (multiSignals >= 2 && (hasSheet || hasPdf || hasWord || /\bthen\b|\band\s+(create|generate|export|build)\b/i.test(q))) {
    primaryIntent = 'multi_step_agent';
    if (hasSheet) { secondaryIntents.push('spreadsheet_operation', 'data_analysis'); requiredTools.add('spreadsheet_process'); requiredTools.add('file_read'); }
    if (hasPdf || hasWord) { secondaryIntents.push('document_analysis'); requiredTools.add('file_read'); }
    if (wantsChart) secondaryIntents.push('data_analysis');
    if (wantsPdfReport || wantsDocx || wantsPptx) { secondaryIntents.push('document_generation'); requiredTools.add('document_generate'); }
    expectedOutputType = 'multi_step_bundle';
    complexity = 'multi_step';
    riskLevel = wantsDestructive ? 'high' : 'medium';
    reason = 'Request combines multiple chained operations (analysis, visualization, and/or artifact generation).';
  } else if (wantsPdfOp && (hasPdf || /\bpdf\b/i.test(q))) {
    primaryIntent = 'pdf_operation';
    requiredTools.add('pdf_process');
    requiredTools.add('file_read');
    expectedOutputType = 'pdf_artifact';
    complexity = 'moderate';
    if (/delete\s+page/i.test(q)) riskLevel = 'medium';
    if (!hasPdf) {
      requiresClarification = true;
      clarificationQuestion = 'Which PDF file would you like me to modify? Please attach or open it in the workspace.';
    }
    reason = 'User requested a direct PDF manipulation operation.';
  } else if (wantsConvert && (normFiles.length || /\b(image|png|jpg|jpeg|webp|docx|word|xlsx|excel|csv)\b/i.test(q))) {
    primaryIntent = 'file_conversion';
    requiredTools.add('file_read');
    requiredTools.add('document_generate');
    expectedOutputType = /\bpdf\b/i.test(q) ? 'pdf_artifact' : (/\bcsv\b/i.test(q) ? 'csv_artifact' : (/\bdocx\b/i.test(q) ? 'docx_artifact' : 'xlsx_artifact'));
    complexity = 'moderate';
    if (!normFiles.length) {
      requiresClarification = true;
      clarificationQuestion = 'Please attach or select the source file you want to convert.';
    }
    reason = 'User requested converting a file between formats.';
  } else if (wantsDedupe || (hasSheet && /\b(sort|filter|column|row|formula|sum|average|sheet|excel|csv|xlsx)\b/i.test(q))) {
    primaryIntent = 'spreadsheet_operation';
    requiredTools.add('spreadsheet_process');
    requiredTools.add('file_read');
    expectedOutputType = wantsChart ? 'analysis_with_chart' : 'xlsx_artifact';
    complexity = 'moderate';
    if (!hasSheet) {
      requiresClarification = true;
      clarificationQuestion = 'Please attach or open the CSV/Excel spreadsheet you want to work on.';
    }
    reason = 'User requested spreadsheet inspection, cleaning, or transformation.';
  } else if (wantsPptx) {
    primaryIntent = 'presentation_generation';
    requiredTools.add('document_generate');
    if (normFiles.length) requiredTools.add('file_read');
    expectedOutputType = 'pptx_artifact';
    complexity = 'moderate';
    reason = 'User requested generating a PowerPoint (.pptx) presentation.';
  } else if (wantsImageEdit) {
    primaryIntent = 'image_editing';
    requiredTools.add('file_read');
    expectedOutputType = 'image_artifact';
    complexity = 'moderate';
    reason = 'User requested editing an attached image.';
  } else if (wantsImageGen) {
    primaryIntent = 'image_generation';
    requiredTools.add('image_generate');
    expectedOutputType = 'image_artifact';
    complexity = 'moderate';
    reason = 'User explicitly asked to generate an image.';
  } else if (wantsAnalysis && hasSheet) {
    primaryIntent = 'data_analysis';
    requiredTools.add('spreadsheet_process');
    requiredTools.add('file_read');
    expectedOutputType = 'analysis_with_chart';
    complexity = 'complex';
    reason = 'User requested quantitative data analysis on an attached spreadsheet.';
  } else if (wantsSummarize && normFiles.length) {
    primaryIntent = 'summarization';
    requiredTools.add('file_read');
    expectedOutputType = 'explanation';
    complexity = 'moderate';
    reason = 'User requested summarizing an attached file.';
  } else if (normFiles.length && (hasPdf || hasWord) && /\b(edit|rewrite|update|change|fix|revise)\b/i.test(q)) {
    primaryIntent = 'document_editing';
    requiredTools.add('file_read');
    requiredTools.add('document_generate');
    expectedOutputType = hasPdf ? 'pdf_artifact' : 'docx_artifact';
    complexity = 'moderate';
    reason = 'User requested editing an attached document.';
  } else if (normFiles.length && (hasPdf || hasWord || /\b(read|extract|check|what does this|from this file|attached)\b/i.test(q))) {
    primaryIntent = 'document_analysis';
    requiredTools.add('file_read');
    expectedOutputType = 'explanation';
    complexity = 'moderate';
    reason = 'User asked to analyze or extract content from an attached document.';
  } else if (wantsSummarize) {
    primaryIntent = 'summarization';
    expectedOutputType = 'explanation';
    complexity = raw.length > 1500 ? 'moderate' : 'simple';
    reason = 'User requested summarizing supplied text.';
  } else if (wantsTranslate) {
    primaryIntent = 'translation';
    expectedOutputType = 'text';
    complexity = raw.length > 1000 ? 'moderate' : 'simple';
    reason = 'User requested language translation.';
  } else if (wantsDeepResearch) {
    primaryIntent = 'deep_research';
    requiredTools.add('web_search');
    requiredTools.add('deep_research');
    expectedOutputType = 'research_report';
    complexity = 'complex';
    reason = 'User requested multi-source verified deep research.';
  } else if (wantsWebResearch) {
    primaryIntent = 'web_research';
    requiredTools.add('web_search');
    expectedOutputType = 'research_report';
    complexity = 'moderate';
    reason = 'User asked for current/live factual information requiring web search.';
  } else if (wantsDebug) {
    primaryIntent = 'debugging';
    requiredTools.add('code_assist');
    expectedOutputType = 'code_block';
    complexity = 'moderate';
    reason = 'User requested diagnosing or fixing a code defect.';
  } else if (wantsCoding) {
    primaryIntent = 'coding';
    requiredTools.add('code_assist');
    expectedOutputType = 'code_block';
    complexity = raw.length > 400 ? 'complex' : 'moderate';
    reason = 'User requested writing, explaining, or refactoring code.';
  } else if (wantsMath) {
    primaryIntent = 'mathematics';
    expectedOutputType = 'math_solution';
    complexity = /integral|derivative|matrix|eigenvalue|differential/i.test(q) ? 'complex' : 'moderate';
    reason = 'User requested a mathematical calculation or derivation.';
  } else if (wantsAcademic) {
    primaryIntent = 'academic_question';
    expectedOutputType = 'explanation';
    complexity = /10-mark|comprehensive|step-by-step/i.test(q) ? 'complex' : 'moderate';
    reason = 'User requested structured educational or exam-style explanation.';
  }

  // Secondary intents & conversation memory hint
  if (/\b(remember|my project|earlier we|last time|my preference)\b/i.test(q) || (Array.isArray(history) && history.length >= 2 && /\b(it|that|this|earlier|previous)\b/i.test(q))) {
    requiredTools.add('memory_retrieve');
    if (primaryIntent !== 'general_question') secondaryIntents.push('memory_context');
  }
  if (mqInfo.detected) {
    complexity = mqInfo.count >= 10 ? 'complex' : 'moderate';
    secondaryIntents.push('multi_question');
  }
  if (wantsPdfReport && primaryIntent !== 'pdf_operation' && primaryIntent !== 'multi_step_agent') {
    secondaryIntents.push('pdf_operation');
    requiredTools.add('document_generate');
  }
  if (wantsChart && primaryIntent !== 'multi_step_agent' && !secondaryIntents.includes('data_analysis')) {
    secondaryIntents.push('data_analysis');
  }
  if (wantsMath && primaryIntent !== 'mathematics') secondaryIntents.push('mathematics');
  if (wantsCoding && primaryIntent !== 'coding' && primaryIntent !== 'debugging') secondaryIntents.push('coding');

  return {
    primaryIntent,
    secondaryIntents: Array.from(new Set(secondaryIntents)),
    requiredTools: Array.from(requiredTools),
    inputFiles: normFiles,
    expectedOutputType,
    complexity,
    riskLevel,
    requiresClarification,
    clarificationQuestion,
    requiresApproval,
    multiQuestion: mqInfo,
    promptInjectionRisk: {
      detected: injectionInPrompt.detected || injectionInContext.detected,
      flags: [...injectionInPrompt.flags, ...injectionInContext.flags],
    },
    reason,
  };
}

module.exports = {
  INTENT_CATEGORIES,
  classifyIntent,
  detectPromptInjection,
  classifyFileKind,
};
