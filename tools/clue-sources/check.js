// Reading the shortlisted passages. A small model first picks the passages that
// seem to state each clue. A stronger model then audits the picked
// passages against every clue, and only what it confirms is cited.

import { GoogleGenAI } from '@google/genai';
import { createHash } from 'crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'fs';
import { dirname } from 'path';

const READER = 'gemini-3.5-flash-lite';
const AUDITOR = process.env.SOURCES_AUDITOR || 'gemini-3.8-flash';
// Dollars per million tokens, input and output, at the standard rate.
// The 3.8 Flash price doubles on 2027-01-01.
const PRICES = { 'gemini-3.5-flash-lite': [0.30, 2.50], 'gemini-3.8-flash': [0.75, 3.75] };

// Google's Flex tier: half price, but each answer can take minutes.
const FLEX = { 'X-Vertex-AI-LLM-Request-Type': 'shared', 'X-Vertex-AI-LLM-Shared-Request-Type': 'flex' };
const AUDITED_PER_CLUE = 2;

const READ_RULES = `You check where the clues of Latin and Classics quiz questions come from. You get a question, \
its correct answer, its clues, and numbered textbook passages.

For each clue, list the passages that state the fact in that clue about that answer.
- Use only what a passage says. Never use your own knowledge to fill a gap.
- Skip a passage that is about the same person or topic but not this fact, or that contradicts the clue.
- Different spellings and Greek or Latin forms of one name are the same name (Heracles, Hercules). A passage \
may use a pronoun for the answer when "Entry" or its own words make clear who is meant.
- Clue text is cut from a longer question; use the whole question to see what it refers to.
- Clue text that states no fact ("Who was this man") has no passages.
Reply with one entry per clue that has passages: its number, then the numbers of its passages.`;

const READ_SCHEMA = {
  type: 'object',
  properties: {
    clues: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          clue: { type: 'integer' },
          passages: {
            type: 'array',
            items: { type: 'integer' }
          }
        },
        required: ['clue', 'passages']
      }
    }
  },
  required: ['clues']
};

const AUDIT_RULES = `You audit citations for Latin and Classics quiz questions. You get a question, its correct answer, \
its numbered clues, and numbered textbook passages. A student will open the page a clue is cited to, expecting to find \
that clue there.

Take every clue and passage pair in turn, and list the pairs where the passage itself states what the clue asserts \
about the answer.
- Different wording, spelling, Greek or Latin name forms, and small asides left out are fine.
- Leave out a pair when a main assertion of the clue is missing from the passage or contradicted by it, when the \
passage only mentions the same person or topic or is about someone else, or when the clue is a fragment that asserts \
nothing checkable.
- One passage often states several clues, and one clue may be in several passages. Check them all.
Judge only from the passage, never from what you know. When unsure, leave the pair out.`;

const AUDIT_SCHEMA = {
  type: 'object',
  properties: {
    pairs: {
      type: 'array',
      items: { type: 'object', properties: { clue: { type: 'integer' }, passage: { type: 'integer' } }, required: ['clue', 'passage'], propertyOrdering: ['clue', 'passage'] }
    }
  },
  required: ['pairs']
};

const request = (model, thinking, rules, schema, prompt) => ({
  model, thinking, rules, schema, prompt, key: createHash('sha1').update([model, thinking, rules, prompt].join('\n')).digest('base64url')
});
const header = job => [
  ...(job.context ? [`Earlier in the same round: ${job.context}`] : []),
  ...(job.question ? [`Question: ${job.question}`, `Answer: ${job.clues[0].answer}`] : [])
];
const clueLine = (job, c) => `${c.text}${job.question ? '' : ` — Answer: ${c.answer}`}`;
const passageLine = p => `${p.head ? `Entry: ${p.head}. ` : ''}${p.text}`;

/** One request per question: its clues, and the passages any of them might be in. */
export function readRequest (job) {
  const passages = [];
  for (const clue of job.clues) {
    for (const c of clue.candidates) if (!passages.some(p => p.text === c.text)) passages.push(c);
  }
  const prompt = [...header(job), 'Clues:', ...job.clues.map((c, i) => `(${i + 1}) ${clueLine(job, c)}`),
    'Passages:', ...passages.map((p, i) => `[${i + 1}] ${passageLine(p)}`)].join('\n');
  return { passages, ...request(READER, 'minimal', READ_RULES, READ_SCHEMA, prompt) };
}

/** The passages worth auditing, best tier first: [{ clue, passage }]. */
export function picksOf (job, passages, reply, tiers) {
  return job.clues.flatMap((_, clue) => {
    const numbers = (reply?.clues ?? []).filter(c => c.clue === clue + 1).flatMap(c => c.passages ?? []);
    return [...new Set(numbers)].map(n => passages[n - 1]).filter(Boolean)
      .sort((a, b) => tiers[a.book] - tiers[b.book] || b.score - a.score)
      .slice(0, AUDITED_PER_CLUE).map(passage => ({ clue, passage }));
  });
}

/** Every passage picked for any clue is checked against all of the question's clues. */
export function auditRequest (job, picks) {
  const passages = [...new Set(picks.map(p => p.passage))];
  const prompt = [...header(job), 'Clues:', ...job.clues.map((c, i) => `(${i + 1}) ${clueLine(job, c)}`),
    'Passages:', ...passages.map((p, i) => `[${i + 1}] ${passageLine(p)}`)].join('\n');
  return { passages, ...request(AUDITOR, 'low', AUDIT_RULES, AUDIT_SCHEMA, prompt) };
}

/** Sources of each clue after the audit: best tier first, one per book. */
export function sourcesOf (job, passages, audit, tiers) {
  return job.clues.map((_, i) => {
    const found = [];
    for (const pair of audit?.pairs ?? []) {
      const p = passages[pair.passage - 1];
      if (p && pair.clue === i + 1 && !found.some(f => f.book === p.book)) found.push({ book: p.book, page: p.page, pdfPage: p.pdfPage });
    }
    return found.sort((a, b) => tiers[a.book] - tiers[b.book]);
  });
}

/** Answers are kept by request, so a rerun only pays for questions that changed. */
export class Checker {
  constructor (cachePath, { flex = false } = {}) {
    this.flex = flex;
    this.cachePath = cachePath;
    this.cache = new Map();
    this.tokens = {}; // model → [input, output]
    this.failed = 0;
    mkdirSync(dirname(cachePath), { recursive: true });
    if (existsSync(cachePath)) {
      for (const line of readFileSync(cachePath, 'utf8').split('\n')) if (line) { const r = JSON.parse(line); this.cache.set(r.key, r.reply); }
    }
  }

  get cost () {
    return (this.flex ? 0.5 : 1) * Object.entries(this.tokens).reduce((sum, [model, [input, output]]) => sum + (input * PRICES[model][0] + output * PRICES[model][1]) / 1e6, 0);
  }

  async ask ({ model, thinking, rules, schema, prompt, key }) {
    if (this.cache.has(key)) return this.cache.get(key);
    this.ai ??= new GoogleGenAI({ vertexai: true, project: process.env.GOOGLE_CLOUD_PROJECT, location: 'global', httpOptions: this.flex ? { timeout: 1200000, headers: FLEX } : { timeout: 60000 } });
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await this.ai.models.generateContent({
          model,
          contents: prompt,
          config: { systemInstruction: rules, temperature: 0, responseMimeType: 'application/json', responseSchema: schema, maxOutputTokens: 4000, thinkingConfig: { thinkingLevel: thinking } }
        });
        const used = res.usageMetadata ?? {};
        const total = this.tokens[model] ??= [0, 0];
        total[0] += used.promptTokenCount ?? 0;
        total[1] += (used.candidatesTokenCount ?? 0) + (used.thoughtsTokenCount ?? 0);
        const reply = JSON.parse(res.text);
        this.cache.set(key, reply);
        appendFileSync(this.cachePath, JSON.stringify({ key, reply }) + '\n');
        return reply;
      } catch (err) {
        if (attempt === 3) { this.failed++; console.error(`unread: ${String(err.message).slice(0, 160)}`); return null; }
        await new Promise(resolve => setTimeout(resolve, 2000 * 2 ** attempt));
      }
    }
  }
}
