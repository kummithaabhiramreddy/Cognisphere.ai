'use strict';
const assert = require('assert');
const C = require('../ai/cogni-core.js');

const QUERIES = [
  'Explain the difference between AI, Machine Learning, and Deep Learning.',
  'Explain cloud computing as if I am a beginner.',
  'What are the advantages and disadvantages of renewable energy?',
  'Summarize the history of computers in a simple timeline.',
  'A train travels 180 km in 3 hours. Calculate average speed.',
  'Five machines produce five products in five minutes. How long will 100 machines take to produce 100 products?',
  'Calculate the profit percentage when cost price is ₹800 and selling price is ₹1,000.',
  'Find the next number: 2, 6, 12, 20, 30, ?',
  'Write a C program for linear search and explain each line.',
  'Debug a C program containing an undeclared variable: int a = 10, b = 20; printf("%d", a + c);',
  'Explain pointers and arrays in C.',
  'Write a Python program to check prime numbers.',
  'Explain frontend, backend, and database communication.',
  'Compare PostgreSQL and MongoDB in a table.',
  'Explain RAG with its architecture.',
];

// 1. Computer history timeline subject MUST NOT contain "Summarize" or "simple"
const tl = C.classifyLiveDesignIntent(QUERIES[3]);
assert.strictEqual(tl.isLiveDesign, true);
assert.strictEqual(tl.designType, 'timeline');
assert.ok(!/summarize|simple/i.test(tl.subject), `Bad timeline subject: ${tl.subject}`);
assert.ok(/computers/i.test(tl.subject), `Timeline subject lost "computers": ${tl.subject}`);
console.log('PASS  1. Timeline subject cleaned:', JSON.stringify(tl.subject));

// 2. Topic overlap validator MUST reject "Automatic summarization" for "history of computers"
assert.strictEqual(C.validateTopicOverlap(tl.subject, 'Automatic summarization', 'Automatic summarization includes image summarization and video summarization.'), false);
assert.strictEqual(C.validateTopicOverlap(tl.subject, 'History of computing hardware', 'Mechanical calculators, vacuum tubes, transistors, integrated circuits.'), true);
console.log('PASS  2. Topic overlap blocks "Automatic summarization" & allows "History of computing hardware"');

// 3. Train speed math word problem
const a5 = C.analyzeQuery(QUERIES[4]);
assert.ok(a5.mathOrDateResult && a5.mathOrDateResult.includes('60 km/h'), `Unexpected speed result: ${a5.mathOrDateResult}`);
assert.strictEqual(a5.needsWebResearch, false);
console.log('PASS  3. Train speed solved deterministically: 60 km/h (no web search)');

// 4. Profit percentage word problem (NO false-positive web research!)
const a7 = C.analyzeQuery(QUERIES[6]);
assert.strictEqual(a7.needsWebResearch, false, 'Profit % math must NOT trigger web research!');
assert.ok(a7.mathOrDateResult && a7.mathOrDateResult.includes('25%'), `Unexpected profit % result: ${a7.mathOrDateResult}`);
console.log('PASS  4. Profit % solved deterministically: 25% (no web search)');

// 5. Sequence & 5-machines puzzles must NOT trigger web search
assert.strictEqual(C.analyzeQuery(QUERIES[5]).needsWebResearch, false);
assert.strictEqual(C.analyzeQuery(QUERIES[7]).needsWebResearch, false);
console.log('PASS  5. Logic/sequence puzzles route cleanly without web search');

// 6. C sizeof validation check
const evalC = C.evaluateResponse('```c\nprintf("%d", sizeof(arr));\n```', { analysis: { isCode: true } });
assert.ok(evalC.validationIssues.some((v) => v.includes('c_sizeof_format_specifier')), 'Should flag %d with sizeof');
console.log('PASS  6. C sizeof %d warning flagged accurately');

// 7. Duplicate heading detection
const evalDup = C.evaluateResponse('## Overview\nText one.\n## Overview\nText two.', {});
assert.ok(evalDup.validationIssues.some((v) => v.includes('duplicate_heading')), 'Should flag duplicate heading');
console.log('PASS  7. Duplicate heading flagged accurately');

// 8. Source type classifier
assert.strictEqual(C.classifySourceType('https://arxiv.org/abs/1706.03762', 'Attention Is All You Need'), 'Research paper');
assert.strictEqual(C.classifySourceType('https://docs.python.org/3/', 'Python Documentation'), 'Official documentation');
assert.strictEqual(C.classifySourceType('https://www.indiacode.nic.in/', 'India Code'), 'Government website');
assert.strictEqual(C.classifySourceType('https://en.wikipedia.org/wiki/Computer', 'Computer'), 'Educational resource');
assert.strictEqual(C.classifySourceType('https://www.technologyreview.com/ai/', 'AI Report'), 'News publication');
assert.strictEqual(C.classifySourceType('https://openai.com/research', 'Research'), 'Technical documentation');
console.log('PASS  8. Source type classifier covers all 6 categories accurately');

// 9. RAG domain classification
const uRag = C.classifyUniversalDomain(QUERIES[14]);
assert.strictEqual(uRag.primaryDomain, 'technology_ai', `Expected technology_ai, got ${uRag.primaryDomain}`);
console.log('PASS  9. RAG routes to technology_ai domain');

// 10. All 15 prompts route cleanly with zero crash
for (let i = 0; i < QUERIES.length; i++) {
  const a = C.analyzeQuery(QUERIES[i]);
  const u = C.classifyUniversalDomain(QUERIES[i], a);
  const sys = C.buildSystemPrompt({ analysis: a, universalDomain: u, query: QUERIES[i] });
  assert.ok(sys.length > 200);
}
console.log(`PASS 10. All ${QUERIES.length}/15 test prompts analyze & generate system prompts cleanly`);
console.log('\nALL 10/10 INTELLIGENCE & SOURCE UPGRADE TESTS PASSED.');
