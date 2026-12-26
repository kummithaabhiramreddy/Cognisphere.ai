'use strict';
const assert = require('assert');
const MQ = require('../ai/multi-question.js');
const C = require('../ai/cogni-core.js');

function makeQuestions(count, mixed = false) {
  const lines = ['Answer these questions clearly:'];
  const templates = [
    (i) => `What is concept ${i} in computer science?`,
    (i) => `Calculate ${i * 10} + ${i * 5} and show steps.`,
    (i) => `Write a Python program to check number ${i} is even or odd.`,
    (i) => `Compare SQL vs NoSQL aspect ${i} in a table.`,
    (i) => `Explain the history and timeline of technology ${i}.`,
    (i) => `Explain RAG architecture component ${i}.`,
  ];
  for (let i = 1; i <= count; i++) {
    const q = mixed ? templates[(i - 1) % templates.length](i) : `What is topic ${i}?`;
    lines.push(`${i}. ${q}`);
  }
  return lines.join('\n');
}

// 1. Exact counts: 5, 10, 14, 15, 25, 50, 100 (ZERO stop at 14!)
for (const n of [5, 10, 14, 15, 25, 50, 100]) {
  const raw = makeQuestions(n, n >= 25);
  const qs = MQ.parseQuestions(raw);
  assert.strictEqual(qs.length, n, `Expected ${n} questions, got ${qs.length}`);
  assert.strictEqual(qs[0].number, 1);
  assert.strictEqual(qs[n - 1].number, n);
  assert.strictEqual(MQ.isMultiQuestionPrompt(raw), true);

  // Check zero DOM Perform hijack!
  const analysis = C.analyzeQuery(raw);
  assert.strictEqual(analysis.isDomCommand, false, `DOM hijacked ${n}-question prompt!`);
  assert.strictEqual(analysis.isMultiQuestion, true);

  const batches = MQ.createBatches(qs);
  const covered = batches.reduce((acc, b) => acc + b.questions.length, 0);
  assert.strictEqual(covered, n, `Batches must cover all ${n} questions`);
  console.log(`PASS | ${String(n).padStart(3)} questions -> ${batches.length} batch(es), size=${batches[0].questions.length}, isDomCommand=false`);
}

// 2. 50 long-answer questions shrink batch size dynamically to 5
{
  const raw50 = makeQuestions(50, true);
  const qs50 = MQ.parseQuestions(raw50);
  const batches = MQ.createBatches(qs50, { longAnswers: true });
  assert.strictEqual(batches.length, 10);
  assert.strictEqual(batches[0].questions.length, 5);
  console.log('PASS |  50 long-answer questions -> 10 batches of 5');
}

// 3. Sub-questions stay attached to parent question (never split!)
{
  const subRaw = [
    '1. Explain C pointers:',
    '   a) What is pointer arithmetic?',
    '   b) How do pointers differ from arrays?',
    '2. Explain Python functions:',
    '   - Default arguments',
    '   - Keyword arguments',
    '3. Calculate 180 / 3.',
  ].join('\n');
  const qs = MQ.parseQuestions(subRaw);
  assert.strictEqual(qs.length, 3, `Sub-questions split incorrectly: got ${qs.length}`);
  assert.ok(qs[0].text.includes('a) What is pointer arithmetic?'));
  assert.ok(qs[1].text.includes('- Keyword arguments'));
  console.log('PASS | Sub-questions kept attached to parent question (3 top-level)');
}

// 4. Unnumbered newline-separated questions ending with "?"
{
  const rawUnnum = 'What is AI?\nWhat is Machine Learning?\nWhat is Deep Learning?';
  const qs = MQ.parseQuestions(rawUnnum);
  assert.strictEqual(qs.length, 3);
  assert.strictEqual(MQ.isMultiQuestionPrompt(rawUnnum), true);
  console.log('PASS | Unnumbered newline questions parsed cleanly (3/3)');
}

// 5. Batch response parsing, failure recovery, cancel & continue with ZERO duplicates
{
  const raw20 = makeQuestions(20, false);
  const qs20 = MQ.parseQuestions(raw20);
  const tracker = MQ.createProgressTracker('mq_test_20', qs20);
  const batches = MQ.createBatches(qs20); // 2 batches of 10

  // Batch 1 succeeds
  const fakeB1 = batches[0].questions
    .map((q) => `### Question ${q.number}\n**User question:** ${q.text}\n**Answer:** Detailed answer for question ${q.number}.\n---`)
    .join('\n\n');
  const p1 = MQ.parseBatchResponse(fakeB1, batches[0].questions);
  assert.strictEqual(p1.size, 10);
  batches[0].questions.forEach((q) => tracker.markAnswered(q, p1.get(q.key), { provider: 'gemini' }));

  // Batch 2 fails first
  batches[1].questions.forEach((q) => tracker.markFailed(q));
  let sum = tracker.getSummary();
  assert.strictEqual(sum.detected, 20);
  assert.strictEqual(sum.answered, 10);
  assert.strictEqual(sum.failed, 10);
  assert.strictEqual(sum.completionPct, 50);
  assert.strictEqual(sum.isComplete, false);

  // Continue answers ONLY pending/failed 11–20 (no duplicates!)
  const pending = tracker.getPendingQuestions();
  assert.strictEqual(pending.length, 10);
  assert.strictEqual(pending[0].number, 11);
  const fakeB2 = pending
    .map((q) => `### Question ${q.number}\n**User question:** ${q.text}\n**Answer:** Recovered answer for question ${q.number}.\n---`)
    .join('\n\n');
  const p2 = MQ.parseBatchResponse(fakeB2, pending);
  pending.forEach((q) => tracker.markAnswered(q, p2.get(q.key), { provider: 'groq' }));

  sum = tracker.getSummary();
  assert.strictEqual(sum.detected, 20);
  assert.strictEqual(sum.answered, 20);
  assert.strictEqual(sum.failed, 0);
  assert.strictEqual(sum.completionPct, 100);
  assert.strictEqual(sum.isComplete, true);

  const md = tracker.toMarkdown();
  assert.strictEqual((md.match(/^### Question \d+$/gm) || []).length, 20, 'Must have exactly 20 unique question headings');
  assert.ok(md.includes('Completion: **100%**'));
  console.log('PASS | Failure recovery + Continue -> 20/20 unique answers, 0 duplicates, 100% completion');
}

// 6. Explicit DOM action on single URL still works as normal (not broken!)
{
  const domRes = C.analyzeQuery('Solve the quiz on https://example.com/quiz', { isExternalActive: true });
  assert.strictEqual(domRes.isDomCommand, true);
  assert.strictEqual(domRes.action, 'solve_exam');
  console.log('PASS | Explicit single external URL quiz command preserved');
}

// 7. Plain "Solve these 100 questions:" NEVER triggers solve_exam DOM action!
{
  const rawPlain = `Solve these 15 questions:\n` + Array.from({ length: 15 }, (_, i) => `${i + 1}. What is ${i + 1} * 2?`).join('\n');
  const res = C.analyzeQuery(rawPlain);
  assert.strictEqual(res.isDomCommand, false);
  assert.strictEqual(res.isMultiQuestion, true);
  console.log('PASS | "Solve these 15 questions:" does NOT trigger solve_exam DOM action');
}

// 8. 100 questions PLUS 15 numbered/bulleted instructions MUST count EXACTLY 100 (NOT 115!)
{
  const instrBlock = [
    'Instructions:',
    '1. Answer all 100 questions.',
    '2. Preserve the exact question numbering.',
    '3. Do not skip or merge questions.',
    '4. Use clear headings.',
    '5. Provide complete code.',
    '6. Keep each answer readable.',
    '7. Include examples where helpful.',
    '8. Format each answer properly.',
    '9. Never fabricate facts or sources.',
    '10. Ensure that math steps are verified.',
    '- Do not display batch labels.',
    '- Keep answers strictly relevant.',
    '- Preserve markdown formatting.',
    '- Maintain consistent numbering.',
    '- Follow these rules carefully.',
    '',
    'Questions:',
  ].join('\n');
  const qLines = Array.from({ length: 100 }, (_, i) => `${i + 1}. What is concept ${i + 1}?`);
  const combined = `${instrBlock}\n${qLines.join('\n')}`;
  const qs = MQ.parseQuestions(combined);
  assert.strictEqual(qs.length, 100, `Expected exactly 100 real questions, got ${qs.length}`);
  assert.strictEqual(qs[0].number, 1);
  assert.strictEqual(qs[99].number, 100);
  const a = C.analyzeQuery(combined);
  assert.strictEqual(a.isDomCommand, false);
  assert.strictEqual(a.isMultiQuestion, true);
  console.log('PASS | 100 questions + 15 instructions -> EXACTLY 100 real questions (instructions ignored, DOM=false)');
}

// 9. Single question routes normally (NOT multi-question!)
{
  const single = 'Explain Artificial Intelligence.';
  assert.strictEqual(MQ.isMultiQuestionPrompt(single), false);
  const a = C.analyzeQuery(single);
  assert.strictEqual(a.isMultiQuestion, false);
  assert.strictEqual(a.isDomCommand, false);
  console.log('PASS | 1 question -> normal chat mode');
}

console.log('\nALL MULTI-QUESTION, BATCHING, RECOVERY & DOM-GUARD TESTS PASSED.');
