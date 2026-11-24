/**
 * Second look at the tossups a re-parse plan held WITHOUT a stored row: the
 * parse check couldn't find their text in the transcription, no stored row
 * matched them confidently, or they looked like a duplicate.
 *
 * For each, the closest stored tossups of the same set are found by words
 * (garbling-tolerant), and Gemini decides which one, if any, is the same
 * question, whether the parsed answer answers it and — when the parse check
 * failed on the tossup itself — whether the parse matches the transcription.
 *   same as a row not yet fixed  → update that row (its ID and stats are kept)
 *   same as a row already fixed  → nothing to do
 *   no stored row                → insert it (a question the old import lost)
 *
 *   node judge-unmatched.mjs <plan.jsonl>
 *     → <plan>_unmatched_judged.json and <plan>_unmatched_released.jsonl
 *       (records for `reparse-sets.mjs --apply`)
 * Read only. Local database (LOCAL_MONGO_URI or mongodb://127.0.0.1:27017).
 */

import { GoogleGenAI } from '@google/genai';
import { PROJECT } from './gcp-project.mjs';
import { MongoClient, ObjectId } from 'mongodb';
import { readFileSync, writeFileSync, existsSync } from 'fs';
import { CANON, isListeningPassage } from './categories.mjs';

const LOCAL_MONGO = process.env.LOCAL_MONGO_URI ?? 'mongodb://127.0.0.1:27017';
const MODEL = process.env.GEMINI_MODEL ?? 'gemini-3.8-flash';
const PRICE_IN = 0.75;
const PRICE_OUT = 3.75; // $ per 1M tokens, thinking billed as output
const TXT_DIR = new URL('../../../certamenquestionparser/data/tournaments/gemini-txt/', import.meta.url);
const BATCH = 15;
const THREADS = 8;
const CANDIDATES = 4;

const plain = s => (s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const words = s => new Set(plain(s).match(/\p{L}{3,}|\p{N}+/gu) ?? []);
const consonants = s => plain(s).replace(/[^bcdfghjklmnpqrstvxz]/g, '');
const skeleton = s => new Set((plain(s).match(/\S+/g) ?? []).map(consonants).filter(w => w.length >= 2));
const coverage = (a, b) => { if (!a.size) return 0; let n = 0; for (const w of a) if (b.has(w)) n++; return n / a.size; };
// Letter trigrams ignore spacing, so rows printed "W h a t  i s" still compare.
const trigrams = s => { const t = plain(s).replace(/[^a-z0-9]/g, ''); const out = new Set(); for (let i = 0; i + 3 <= t.length; i++) out.add(t.slice(i, i + 3)); return out; };
const similarity = (a, b) => Math.max(coverage(words(a), words(b)), coverage(skeleton(a), skeleton(b)), coverage(trigrams(a), trigrams(b)) - 0.2);
const setKey = name => name.trim().toLowerCase().replace(/\s+/g, '_');

// The stretch of the transcription where the parsed question starts.
function excerpt (text, question) {
  const target = plain(question).match(/\p{L}{3,}/gu)?.slice(0, 10) ?? [];
  if (!target.length) return '';
  const lines = text.split('\n');
  let best = -1; let bestScore = 0;
  lines.forEach((line, i) => {
    const window = new Set(plain(lines.slice(i, i + 3).join(' ')).match(/\p{L}{3,}/gu) ?? []);
    const score = target.filter(w => window.has(w)).length;
    if (score > bestScore) { bestScore = score; best = i; }
  });
  return best === -1 ? '' : lines.slice(Math.max(0, best - 1), best + 12).join('\n').slice(0, 1800);
}

const PROMPT = `You are checking certamen (Latin and classics quiz) tossups. A careful new transcription of a
packet produced each "parsed" tossup. The database holds an older import of the same packets, often
damaged: garbled letters, answers replaced by page headers or by the next question, text cut off or
glued together. For each item:
- match: the key of the candidate that is the same question as the parsed one (it may be garbled, cut
  off, or have other questions glued on after it), or "" if none is. A candidate holding several questions
  glued together matches only the FIRST question in it, never a later one. Similar wording about a different word,
  person or sentence is NOT the same question.
- answerFits: true if the parsed answer is a correct answer to the parsed question.
- transcriptOk: if a transcription excerpt is given, true only if the parsed question and answer
  faithfully reproduce what the excerpt says (ignore differences in capitals, macrons and spacing);
  if no excerpt is given, true.
- category: one of ${CANON.join(', ')}.
Judge from your knowledge of Latin and the classics. Return one verdict per id.`;

async function judge (ai, batch, usage) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await ai.models.generateContent({
        model: MODEL,
        contents: `${PROMPT}\n\nItems (JSON):\n${JSON.stringify(batch.map(x => x.prompt), null, 1)}`,
        config: {
          temperature: 0,
          responseMimeType: 'application/json',
          responseSchema: {
            type: 'ARRAY',
            items: {
              type: 'OBJECT',
              properties: {
                id: { type: 'STRING' }, match: { type: 'STRING' }, answerFits: { type: 'BOOLEAN' },
                transcriptOk: { type: 'BOOLEAN' }, category: { type: 'STRING', enum: CANON }
              },
              required: ['id', 'match', 'answerFits', 'transcriptOk', 'category']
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
  if (!planPath) throw new Error('usage: node judge-unmatched.mjs <plan.jsonl>');
  const plan = readFileSync(planPath, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  const held = plan.filter(r => r.kind === 'review' && !r.id && r.parsed && !Array.isArray(r.parsed) && r.parsed.question?.trim());
  // Matched tossups judge-held.mjs found to be a different question: the parse
  // landed on the wrong row, so look for its right one here.
  const heldJudged = planPath.replace(/\.jsonl$/, '_judged.json');
  if (existsSync(heldJudged)) {
    for (const r of JSON.parse(readFileSync(heldJudged, 'utf8'))) {
      if (r.verdict && !r.verdict.sameQuestion) held.push({ ...r, id: undefined, verdict: undefined, reason: `${r.reason}; matched the wrong row` });
    }
  }

  const client = await MongoClient.connect(LOCAL_MONGO);
  const db = client.db('certamenreader');
  const ai = new GoogleGenAI({ vertexai: true, project: PROJECT, location: 'global' });
  const usage = { in: 0, out: 0 };
  try {
    // Stored tossups of each set, and the packet each parsed round went to.
    const rowsOf = new Map();
    const setRows = async name => {
      if (!rowsOf.has(name)) {
        rowsOf.set(name, await db.collection('tossups').find({ 'set.name': name, 'set.private': { $ne: true } },
          { projection: { question: 1, answer: 1, packet: 1, corrected: 1, reparse: 1, updatedAt: 1, category: 1 } }).toArray());
      }
      return rowsOf.get(name);
    };
    const updatedIds = plan.filter(r => r.kind === 'tossup-update').map(r => r.id);
    const packetOfId = new Map((await db.collection('tossups').find({ _id: { $in: updatedIds.map(id => new ObjectId(id)) } }, { projection: { packet: 1 } }).toArray())
      .map(d => [String(d._id), d.packet]));
    const roundPacket = new Map(); // `${set}:${round}` → packet
    for (const r of plan.filter(r => r.kind === 'tossup-update')) {
      const key = `${r.set}:${r.round}`; const p = packetOfId.get(r.id);
      if (!p) continue;
      const counts = roundPacket.get(key) ?? new Map();
      counts.set(String(p._id), { p, n: (counts.get(String(p._id))?.n ?? 0) + 1 });
      roundPacket.set(key, counts);
    }
    const packetFor = (set, round) => [...(roundPacket.get(`${set}:${round}`)?.values() ?? [])].sort((a, b) => b.n - a.n)[0]?.p ?? null;

    const texts = new Map();
    const work = [];
    for (const [k, r] of held.entries()) {
      const rows = await setRows(r.set);
      const q = r.parsed.question;
      const candidates = rows.map(row => ({ row, score: similarity(q, row.question) }))
        .filter(c => c.score >= 0.3).sort((a, b) => b.score - a.score).slice(0, CANDIDATES);
      let text = '';
      if (/tossup (question|answer) not found/.test(r.reason)) {
        if (!texts.has(r.set)) {
          const path = new URL(`${setKey(r.set)}.txt`, TXT_DIR);
          texts.set(r.set, existsSync(path) ? readFileSync(path, 'utf8') : '');
        }
        text = excerpt(texts.get(r.set), q);
      }
      work.push({
        r, candidates,
        prompt: {
          id: String(k),
          parsedQuestion: q,
          parsedAnswer: r.parsed.answer,
          candidates: candidates.map((c, j) => ({ key: `c${j}`, question: c.row.question, answer: c.row.answer })),
          ...(text ? { transcriptionExcerpt: text } : {})
        }
      });
    }

    const batches = [];
    for (let i = 0; i < work.length; i += BATCH) batches.push(work.slice(i, i + BATCH));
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

    const list = (part, key) => (part[key] ?? []).filter(a => a?.trim());
    const noteRound = (set, round, p) => {
      if (!p) return;
      const counts = roundPacket.get(`${set}:${round}`) ?? new Map();
      counts.set(String(p._id), { p, n: (counts.get(String(p._id))?.n ?? 0) + 1 });
      roundPacket.set(`${set}:${round}`, counts);
    };
    const inserts = [];
    const claimed = new Set(updatedIds);
    const out = []; const judged = [];
    const counts = {}; const bump = k => { counts[k] = (counts[k] ?? 0) + 1; };
    for (const w of work) {
      const v = verdicts.get(w.prompt.id);
      const r = w.r;
      const match = v?.match ? w.candidates[Number(v.match.slice(1))]?.row : null;
      let outcome;
      if (!v) outcome = 'no verdict';
      else if (!v.answerFits) outcome = 'parsed answer wrong';
      else if (!v.transcriptOk) outcome = 'parse differs from the transcription';
      else if (match && (match.corrected?.by === 'reparse' || match.reparse || claimed.has(String(match._id)))) outcome = 'already fixed';
      else if (match) {
        claimed.add(String(match._id));
        outcome = 'update';
        out.push({
          kind: 'tossup-update', set: r.set, round: r.round, roundTitle: r.roundTitle, item: r.item,
          id: String(match._id), score: null,
          before: { question: match.question, answer: match.answer, category: match.category, updatedAt: match.updatedAt },
          why: `held (${r.reason}), matched by a second check`, guarded: false,
          after: {
            question: r.parsed.question, question_sanitized: r.parsed.question.replace(/<[^>]*>/g, ''),
            answer: r.parsed.answer, answer_sanitized: r.parsed.answer.replace(/<[^>]*>/g, ''),
            acceptedAnswers: list(r.parsed, 'acceptedAnswers'), promptAnswers: list(r.parsed, 'promptAnswers'), rejectAnswers: list(r.parsed, 'rejectAnswers')
          },
          category: isListeningPassage(r.parsed.question)
            ? { final: 'Language', stored: match.category, rule: 'passage' }
            : { final: match.category, stored: match.category }
        });
      } else if (/duplicate/.test(r.reason)) outcome = 'duplicate, no row';
      else outcome = 'insert';
      if (outcome === 'update') noteRound(r.set, r.round, match.packet);
      if (outcome === 'insert') inserts.push({ r, v });
      bump(outcome);
      judged.push({ ...r, verdict: v, outcome, matched: match ? { id: String(match._id), question: match.question, answer: match.answer } : null });
    }

    // Missing tossups go to the packet their round's other tossups are in; a
    // round with none stored gets a new packet.
    const newPacket = new Set();
    const packetsOf = new Map();
    const squashName = n => plain(n).replace(/[^a-z0-9]/g, '');
    const roundName = t => (t ?? '').replace(/^\s*(novice|intermediate|advanced|elite|agon|upper|lower)\s*[—–-]\s*/i, '').trim();
    for (const { r, v } of inserts) {
      if (!packetsOf.has(r.set)) packetsOf.set(r.set, await db.collection('packets').find({ 'set.name': r.set }).toArray());
      const named = packetsOf.get(r.set).find(p => [r.roundTitle, roundName(r.roundTitle)].some(t => t && squashName(p.name) === squashName(t)));
      const packet = named ?? packetFor(r.set, r.round);
      const key = `${r.set}:${r.round}`;
      if (!packet && !newPacket.has(key)) {
        newPacket.add(key);
        out.unshift({ kind: 'packet-insert', set: r.set, round: r.round, name: roundName(r.roundTitle) || `Round ${r.round}` });
        bump('new packet');
      }
      out.push({
        kind: 'tossup-insert', set: r.set, round: r.round, roundTitle: r.roundTitle, item: r.item,
        packetId: packet ? String(packet._id) : null,
        packetName: packet?.name,
        parsedItem: { round: r.round - 1, number: r.item, roundTitle: r.roundTitle, category: v.category, tossup: r.parsed, boni: [] }
      });
    }
    out.sort((a, b) => (a.kind === 'packet-insert' ? 0 : 1) - (b.kind === 'packet-insert' ? 0 : 1) ||
      (a.kind === 'tossup-insert' && b.kind === 'tossup-insert' ? a.set.localeCompare(b.set) || a.round - b.round || a.item - b.item : 0));

    const base = planPath.replace(/\.jsonl$/, '');
    writeFileSync(`${base}_unmatched_judged.json`, JSON.stringify(judged, null, 1));
    writeFileSync(`${base}_unmatched_released.jsonl`, out.map(u => JSON.stringify(u)).join('\n') + '\n');
    console.log({ held: held.length, ...counts });
    const cost = usage.in / 1e6 * PRICE_IN + usage.out / 1e6 * PRICE_OUT;
    console.log(`${usage.in} in / ${usage.out} out tokens ≈ $${cost.toFixed(2)}`);
    console.log(`wrote ${base}_unmatched_judged.json and ${base}_unmatched_released.jsonl`);
  } finally {
    await client.close();
  }
}

main().catch(e => { console.error(e); process.exit(1); });
