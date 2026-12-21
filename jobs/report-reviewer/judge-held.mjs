/**
 * Second look at the tossups a re-parse plan held for review.
 *
 * reparse-sets.mjs holds a matched tossup when its answer changed or its text
 * match was weak, because either can mean the parse landed on the wrong stored
 * row. Most of those holds are the old import's damage the parse was meant to
 * fix (an answer that is a page header, a cut-off "B.C.?", garbled letters).
 * Here Gemini reads each held pair and says whether the parse is the same
 * question and whether its answer answers it; the ones that pass are written
 * as a plan of ordinary updates for `reparse-sets.mjs --apply`.
 *
 *   node judge-held.mjs <plan.jsonl>
 *     → <plan>_judged.json (every verdict) and <plan>_released.jsonl (updates)
 * Read only. Hand-fixed questions are never released.
 */

import { GoogleGenAI } from '@google/genai';
import { PROJECT } from './gcp-project.mjs';
import { readFileSync, writeFileSync } from 'fs';
import { isListeningPassage } from './categories.mjs';

const MODEL = process.env.GEMINI_MODEL ?? 'gemini-3.8-flash';
const PRICE_IN = 0.75;
const PRICE_OUT = 3.75; // $ per 1M tokens, thinking billed as output
const BATCH = 25;
const THREADS = 8;

const HELD = /^(answer differs|weak match|matched by its bonus)/;

const PROMPT = `You are checking certamen (Latin and classics quiz) tossups. An old import of each question
is stored in a database, often damaged: garbled letters, the answer replaced by a page header or the
next question, the question cut off. A new, careful transcription of the same packet was matched to it.
For each pair decide:
- sameQuestion: true if the new question is the same question as the stored one (the stored text may be
  garbled, cut off, or have extra text glued on), false if it is a different question — for example
  another item with similar wording ("give the Latin for the abbreviation rx" vs "… S.P.Q.R.").
- newAnswerFits: true if the new answer is a correct answer to the new question.
- storedAnswerFits: true if the stored answer is a usable, correct answer to the stored question.
Judge from your knowledge of Latin and the classics. Return one verdict per id.`;

async function judge (ai, batch, usage) {
  const items = batch.map(r => ({
    id: r.id,
    storedQuestion: r.before.question,
    storedAnswer: r.before.answer,
    newQuestion: r.parsed.question,
    newAnswer: r.parsed.answer
  }));
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await ai.models.generateContent({
        model: MODEL,
        contents: `${PROMPT}\n\nItems (JSON):\n${JSON.stringify(items, null, 1)}`,
        config: {
          temperature: 0,
          responseMimeType: 'application/json',
          responseSchema: {
            type: 'ARRAY',
            items: {
              type: 'OBJECT',
              properties: { id: { type: 'STRING' }, sameQuestion: { type: 'BOOLEAN' }, newAnswerFits: { type: 'BOOLEAN' }, storedAnswerFits: { type: 'BOOLEAN' } },
              required: ['id', 'sameQuestion', 'newAnswerFits', 'storedAnswerFits']
            }
          },
          thinkingConfig: { thinkingLevel: 'low' }
        }
      });
      const um = res.usageMetadata ?? {};
      usage.in += um.promptTokenCount ?? 0;
      usage.out += (um.candidatesTokenCount ?? 0) + (um.thoughtsTokenCount ?? 0);
      return JSON.parse(res.text);
    } catch (e) {
      if (attempt >= 4) throw e;
      await new Promise(resolve => setTimeout(resolve, 2000 * 2 ** attempt));
    }
  }
}

async function main () {
  const planPath = process.argv[2];
  if (!planPath) throw new Error('usage: node judge-held.mjs <plan.jsonl>');
  const held = readFileSync(planPath, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
    .filter(r => r.kind === 'review' && r.id && !Array.isArray(r.parsed) && HELD.test(r.reason));

  const ai = new GoogleGenAI({ vertexai: true, project: PROJECT, location: 'global' });
  const usage = { in: 0, out: 0 };
  const batches = [];
  for (let i = 0; i < held.length; i += BATCH) batches.push(held.slice(i, i + BATCH));
  const verdicts = new Map();
  let next = 0;
  await Promise.all(Array.from({ length: THREADS }, async () => {
    while (next < batches.length) {
      const batch = batches[next++];
      for (const v of await judge(ai, batch, usage)) verdicts.set(v.id, v);
      process.stdout.write('.');
    }
  }));
  console.log();

  const judged = held.map(r => ({ ...r, verdict: verdicts.get(r.id) ?? null }));
  const released = judged.filter(r => r.verdict?.sameQuestion && r.verdict.newAnswerFits);
  const list = (part, key) => (part[key] ?? []).filter(a => a?.trim());
  const updates = released.map(r => ({
    kind: 'tossup-update',
    set: r.set,
    round: r.round,
    roundTitle: r.roundTitle,
    item: r.item,
    id: r.id,
    score: r.score,
    before: r.before,
    why: `held (${r.reason}), released by a second check`,
    guarded: false,
    after: {
      question: r.parsed.question,
      question_sanitized: r.parsed.question.replace(/<[^>]*>/g, ''),
      answer: r.parsed.answer,
      answer_sanitized: r.parsed.answer.replace(/<[^>]*>/g, ''),
      acceptedAnswers: list(r.parsed, 'acceptedAnswers'),
      promptAnswers: list(r.parsed, 'promptAnswers'),
      rejectAnswers: list(r.parsed, 'rejectAnswers')
    },
    category: isListeningPassage(r.parsed.question)
      ? { final: 'Language', stored: r.before.category, rule: 'passage' }
      : { final: r.before.category, stored: r.before.category }
  }));

  const base = planPath.replace(/\.jsonl$/, '');
  writeFileSync(`${base}_judged.json`, JSON.stringify(judged, null, 1));
  writeFileSync(`${base}_released.jsonl`, updates.map(u => JSON.stringify(u)).join('\n') + '\n');
  const count = f => judged.filter(f).length;
  console.log({
    held: held.length,
    noVerdict: count(r => !r.verdict),
    differentQuestion: count(r => r.verdict && !r.verdict.sameQuestion),
    newAnswerWrong: count(r => r.verdict?.sameQuestion && !r.verdict.newAnswerFits),
    released: updates.length,
    releasedWhereStoredAnswerWasFine: count(r => r.verdict?.sameQuestion && r.verdict.newAnswerFits && r.verdict.storedAnswerFits)
  });
  const cost = usage.in / 1e6 * PRICE_IN + usage.out / 1e6 * PRICE_OUT;
  console.log(`${usage.in} in / ${usage.out} out tokens ≈ $${cost.toFixed(2)}`);
  console.log(`wrote ${base}_judged.json and ${base}_released.jsonl`);
}

main().catch(e => { console.error(e); process.exit(1); });
