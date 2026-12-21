/**
 * Second look at the boni of a re-parse: every parsed item whose tossup is in
 * the database should have its own boni stored in the tossup's slot (the site
 * reads tossup #N with bonus #N of the same packet). The re-parse left some
 * out: boni held as weak matches, boni of tossups that were held and fixed
 * later (judge-held.mjs, judge-unmatched.mjs), and boni of tossups that were
 * missing and have just been added.
 *
 * For each item whose slot doesn't already hold a bonus matching its parse,
 * the closest stored boni of the set are found and Gemini decides which one,
 * if any, is the same bonus, whether the parsed answers answer it and — when
 * the parse check failed on a bonus part — whether the parse matches the
 * transcription.
 *   the bonus in the slot          → update it in place (ID kept)
 *   a bonus elsewhere, not fixed   → update it and move it into the empty slot
 *   none, slot empty               → insert the parsed boni
 *   anything else                  → left alone (listed in the judged file)
 * Hand-fixed boni are never changed.
 *
 *   node judge-boni.mjs <plan.jsonl> [--count]   (--count: only count, no API calls)
 *     → <plan>_boni_judged.json and <plan>_boni_released.jsonl
 *       (bonus-update / bonus-insert records for `reparse-sets.mjs --apply`)
 * Read only. Local database (LOCAL_MONGO_URI or mongodb://127.0.0.1:27017).
 */

import { GoogleGenAI } from '@google/genai';
import { PROJECT } from './gcp-project.mjs';
import { MongoClient, ObjectId } from 'mongodb';
import { readFileSync, writeFileSync, existsSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { isListeningPassage } from './categories.mjs';

const LOCAL_MONGO = process.env.LOCAL_MONGO_URI ?? 'mongodb://127.0.0.1:27017';
const MODEL = process.env.GEMINI_MODEL ?? 'gemini-3.8-flash';
const PRICE_IN = 0.75;
const PRICE_OUT = 3.75; // $ per 1M tokens, thinking billed as output
const OUT_DIR = join(dirname(fileURLToPath(import.meta.url)), 'out');
const TXT_DIR = new URL('../../../certamenquestionparser/data/tournaments/gemini-txt/', import.meta.url);
const BATCH = 12;
const THREADS = 8;
const CANDIDATES = 4;
const BATCH_USERS = new Set(['reimport-batch', 'reparse-batch']);

const plain = s => (s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const words = s => new Set(plain(s).match(/\p{L}{3,}|\p{N}+/gu) ?? []);
const consonants = s => plain(s).replace(/[^bcdfghjklmnpqrstvxz]/g, '');
const skeleton = s => new Set((plain(s).match(/\S+/g) ?? []).map(consonants).filter(w => w.length >= 2));
const trigrams = s => { const t = plain(s).replace(/[^a-z0-9]/g, ''); const out = new Set(); for (let i = 0; i + 3 <= t.length; i++) out.add(t.slice(i, i + 3)); return out; };
const coverage = (a, b) => { if (!a.size) return 0; let n = 0; for (const w of a) if (b.has(w)) n++; return n / a.size; };
const similarity = (a, b) => Math.max(coverage(words(a), words(b)), coverage(skeleton(a), skeleton(b)), coverage(trigrams(a), trigrams(b)) - 0.2);
// Both ways, so a stored bonus that is only part of the parse (or the parse only part of a glued row) is not "the same".
const sameText = (a, b) => Math.min(similarity(a, b), similarity(b, a));
const setKey = name => name.trim().toLowerCase().replace(/\s+/g, '_');
const stripHtml = s => (s ?? '').replace(/<[^>]*>/g, '');
const partsText = b => (b.parts ?? []).join(' ');
const parsedText = boni => boni.map(b => b.question).join(' ');
const list = (part, key) => (part[key] ?? []).filter(a => a?.trim());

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
  return best === -1 ? '' : lines.slice(Math.max(0, best - 1), best + 14).join('\n').slice(0, 2000);
}

const PROMPT = `You are checking the bonuses of certamen (Latin and classics quiz) tossups. A careful new
transcription of a packet produced each "parsed" bonus (one to three parts, each with an answer). The
database holds an older import of the same packets, often damaged: garbled letters, answers replaced by
page headers, parts cut off, or several questions glued into one row. For each item:
- match: the key of the candidate that is the same bonus as the parsed one (garbled, cut off, or with
  other text glued on after it), or "" if none is. A candidate holding several questions glued together
  matches only if this bonus is the FIRST thing in it. Similar wording about a different word, person or
  sentence is NOT the same bonus.
- answersFit: true if every parsed answer is a correct answer to its parsed part.
- transcriptOk: if a transcription excerpt is given, true only if the parsed parts and answers faithfully
  reproduce it (ignore capitals, macrons and spacing); if no excerpt is given, true.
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
              properties: { id: { type: 'STRING' }, match: { type: 'STRING' }, answersFit: { type: 'BOOLEAN' }, transcriptOk: { type: 'BOOLEAN' } },
              required: ['id', 'match', 'answersFit', 'transcriptOk']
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

const readJsonl = path => existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];

const slotKeyOf = x => `${x.packet?._id}:${x.number}`;

async function main () {
  const planPath = process.argv[2];
  if (!planPath) throw new Error('usage: node judge-boni.mjs <plan.jsonl> [--count]');
  const base = planPath.replace(/\.jsonl$/, '');
  const plan = readJsonl(planPath);

  // Which stored tossups each parsed item may have become: (set, round, item) →
  // ids. Some rounds number their extra questions from 1 again, so a key can
  // have several; the tossup text decides.
  const tossupsOf = new Map();
  const key = (set, round, item) => `${set}:${round}:${item}`;
  const note = (k, id) => (tossupsOf.get(k) ?? tossupsOf.set(k, new Set()).get(k)).add(id);
  for (const r of [...plan, ...readJsonl(`${base}_released.jsonl`), ...readJsonl(`${base}_unmatched_released.jsonl`)]) {
    if (r.kind === 'tossup-update') note(key(r.set, r.round, r.item), r.id);
  }
  const insertedItems = [...plan, ...readJsonl(`${base}_unmatched_released.jsonl`)].filter(r => r.kind === 'tossup-insert');

  const client = await MongoClient.connect(LOCAL_MONGO);
  const db = client.db('certamenreader');
  const ai = new GoogleGenAI({ vertexai: true, project: PROJECT, location: 'global' });
  const usage = { in: 0, out: 0 };
  try {
    const guarded = new Set();
    for await (const f of db.collection('questionFixes').find({ type: 'bonus', byUserId: { $nin: [...BATCH_USERS] } }, { projection: { questionID: 1 } })) guarded.add(String(f.questionID));
    for await (const d of db.collection('bonuses').find({ 'corrected.by': { $in: ['track1', 'track1-review'] } }, { projection: { _id: 1 } })) guarded.add(String(d._id));

    const sets = [...new Set(plan.map(r => r.set))];
    const states = [];
    const work = []; const counts = {}; const bump = k => { counts[k] = (counts[k] ?? 0) + 1; };
    for (const setName of sets) {
      const parsePath = join(OUT_DIR, `ocrparse_${setKey(setName)}.json`);
      if (!existsSync(parsePath)) continue;
      const parse = JSON.parse(readFileSync(parsePath, 'utf8'));
      const tossups = await db.collection('tossups').find({ 'set.name': setName, 'set.private': { $ne: true } }).toArray();
      const bonuses = await db.collection('bonuses').find({ 'set.name': setName, 'set.private': { $ne: true } }).toArray();
      const tossupById = new Map(tossups.map(t => [String(t._id), t]));
      const plainQ = s => plain(s).replace(/[^a-z0-9]/g, '');
      const insertedByText = new Map(tossups.filter(t => t.reparse).map(t => [plainQ(t.question), t]));
      for (const r of insertedItems.filter(r => r.set === setName)) {
        const t = insertedByText.get(plainQ(r.parsedItem.tossup.question));
        if (t) note(key(setName, r.round, r.item), String(t._id));
      }
      // Where each bonus sits now; moves below update these.
      const state = { setName, bonuses, atSlot: new Map(), slotOf: new Map(), parsedAt: new Map(), items: [] };
      for (const b of bonuses) { state.atSlot.set(slotKeyOf(b), b); state.slotOf.set(String(b._id), slotKeyOf(b)); }
      states.push(state);
      const used = new Set();
      let text = null;

      parse.rounds.forEach((round, ri) => {
        const flagged = new Map(round.flags.map(f => [f.number, f.problems]));
        for (const item of round.items) {
          if (!item.boni?.length || !item.number) continue;
          const tossup = [...(tossupsOf.get(key(setName, ri + 1, item.number)) ?? [])]
            .map(id => tossupById.get(id)).filter(t => t && !used.has(String(t._id)))
            .map(t => ({ t, score: similarity(item.tossup.question, t.question) }))
            .filter(x => x.score >= 0.5).sort((a, b) => b.score - a.score)[0]?.t;
          if (!tossup) { bump('tossup not in the database'); continue; }
          used.add(String(tossup._id));
          const pText = parsedText(item.boni);
          const slot = slotKeyOf(tossup);
          state.parsedAt.set(slot, pText);
          const here = state.atSlot.get(slot);
          if (here && sameText(pText, partsText(here)) >= 0.8 && (here.parts ?? []).length === item.boni.length) { bump('slot already holds it'); continue; }
          const candidates = bonuses
            .map(b => ({ b, score: similarity(pText, partsText(b)) }))
            .filter(c => c.score >= 0.3 || c.b === here)
            .sort((a, b) => (b.b === here) - (a.b === here) || b.score - a.score)
            .slice(0, CANDIDATES);
          let ex = '';
          if ((flagged.get(item.number) ?? []).some(p => /^B\d/.test(p))) {
            if (text === null) { const p = new URL(`${setKey(setName)}.txt`, TXT_DIR); text = existsSync(p) ? readFileSync(p, 'utf8') : ''; }
            ex = excerpt(text, item.boni[0].question);
          }
          const w = {
            state, set: setName, round: ri + 1, roundTitle: round.title, item, tossup, slot, candidates,
            prompt: {
              id: String(work.length),
              parsedParts: item.boni.map(b => ({ question: b.question, answer: b.answer })),
              candidates: candidates.map((c, j) => ({ key: `c${j}`, parts: c.b.parts, answers: c.b.answers })),
              ...(ex ? { transcriptionExcerpt: ex } : {})
            }
          };
          work.push(w); state.items.push(w);
        }
      });
    }
    console.log(`${work.length} items to judge`, counts);
    if (process.argv.includes('--count')) return;

    const batches = [];
    for (let k = 0; k < work.length; k += BATCH) batches.push(work.slice(k, k + BATCH));
    const verdicts = new Map();
    // Verdicts are cached by item content, so a rerun only asks about new items.
    const cachePath = join(OUT_DIR, 'judge_boni_cache.json');
    const cache = existsSync(cachePath) ? JSON.parse(readFileSync(cachePath, 'utf8')) : {};
    const cacheKey = w => JSON.stringify({ ...w.prompt, id: undefined });
    for (const w of work) if (cache[cacheKey(w)]) verdicts.set(w.prompt.id, { ...cache[cacheKey(w)], id: w.prompt.id });
    const fresh = work.filter(w => !verdicts.has(w.prompt.id));
    batches.length = 0;
    for (let k = 0; k < fresh.length; k += BATCH) batches.push(fresh.slice(k, k + BATCH));
    let next = 0;
    await Promise.all(Array.from({ length: THREADS }, async () => {
      while (next < batches.length) {
        const batch = batches[next++];
        for (const v of await judge(ai, batch, usage)) verdicts.set(v.id, v);
        process.stdout.write('.');
      }
    }));
    console.log();
    for (const w of work) if (verdicts.has(w.prompt.id)) cache[cacheKey(w)] = verdicts.get(w.prompt.id);
    writeFileSync(cachePath, JSON.stringify(cache));

    const out = []; const judged = [];
    const tally = {}; const t = (k, n = 1) => { tally[k] = (tally[k] ?? 0) + n; };
    for (const state of states) {
      const textFor = new Map(); // bonus id → { after, item }
      const inserts = [];
      const taken = new Set();
      // Position fields of every slot a bonus may move into: a tossup's, or the slot a bonus left.
      const slotPos = new Map();
      for (const b of state.bonuses) slotPos.set(slotKeyOf(b), { packet: b.packet, packetNumber: b.packetNumber ?? b.packet?.number, number: b.number, questionNumber: b.number, tossupNumber: b.number });
      for (const w of state.items) slotPos.set(w.slot, { packet: w.tossup.packet, packetNumber: w.tossup.packetNumber ?? w.tossup.packet?.number, number: w.tossup.number, questionNumber: w.tossup.number, tossupNumber: w.tossup.number });
      const move = (b, slot) => {
        const from = state.slotOf.get(String(b._id));
        if (state.atSlot.get(from) === b) state.atSlot.delete(from);
        state.atSlot.set(slot, b); state.slotOf.set(String(b._id), slot);
      };
      for (const w of state.items) {
        const v = verdicts.get(w.prompt.id);
        const match = v?.match ? w.candidates[Number(v.match.slice(1))]?.b : null;
        const parts = w.item.boni.map(b => ({ acceptedAnswers: list(b, 'acceptedAnswers'), promptAnswers: list(b, 'promptAnswers'), rejectAnswers: list(b, 'rejectAnswers') }));
        const after = {
          parts: w.item.boni.map(b => b.question),
          answers: w.item.boni.map(b => b.answer),
          answers_sanitized: w.item.boni.map(b => stripHtml(b.answer)),
          values: w.item.boni.map(b => b.value === 10 ? 10 : 5),
          acceptedAnswers: parts.map(p => p.acceptedAnswers),
          promptAnswers: parts.map(p => p.promptAnswers),
          rejectAnswers: parts.map(p => p.rejectAnswers)
        };
        const here = state.atSlot.get(w.slot);
        let outcome;
        if (!v) outcome = 'no verdict';
        else if (!v.answersFit) outcome = 'parsed answers wrong';
        else if (!v.transcriptOk) outcome = 'parse differs from the transcription';
        else if (match && taken.has(String(match._id))) outcome = 'bonus claimed twice';
        else if (match && match === here) outcome = 'update in slot';
        else if (match && sameText(w.item.boni[0].question, (match.parts ?? [''])[0]) < 0.7) outcome = 'match elsewhere starts differently (held)';
        else if (match) {
          // A bonus that belongs where it is (its slot's own parse matches it) stays.
          const from = state.slotOf.get(String(match._id));
          const owner = state.parsedAt.get(from);
          if (owner && sameText(owner, partsText(match)) >= 0.8) outcome = 'matches a bonus paired correctly elsewhere';
          else {
            outcome = here ? 'swap into slot' : 'move into slot';
            if (here) move(here, from);
            move(match, w.slot);
          }
        } else if (here) outcome = 'no match, slot holds another bonus';
        else outcome = 'insert';
        t(outcome);
        if (match && /update|swap|move/.test(outcome)) {
          taken.add(String(match._id));
          if (!guarded.has(String(match._id))) textFor.set(String(match._id), { after, w });
        } else if (outcome === 'insert') {
          inserts.push({ w, after });
          state.atSlot.set(w.slot, { _id: `new:${w.slot}`, parts: after.parts });
        }
        judged.push({ set: w.set, round: w.round, item: w.item.number, tossupId: String(w.tossup._id), parsed: w.item.boni, verdict: v, outcome, slot: here ? { id: String(here._id), parts: here.parts } : null, matched: match ? { id: String(match._id), parts: match.parts, answers: match.answers } : null });
      }
      // A slot emptied by a move later in the set takes its own parsed boni.
      for (const j of judged.filter(j => j.set === state.setName && j.outcome === 'no match, slot holds another bonus')) {
        const w = state.items.find(x => String(x.tossup._id) === j.tossupId);
        if (state.atSlot.get(w.slot)) continue;
        const pending = judged.indexOf(j);
        const parts = w.item.boni.map(b => ({ acceptedAnswers: list(b, 'acceptedAnswers'), promptAnswers: list(b, 'promptAnswers'), rejectAnswers: list(b, 'rejectAnswers') }));
        inserts.push({ w, after: {
          parts: w.item.boni.map(b => b.question), answers: w.item.boni.map(b => b.answer), answers_sanitized: w.item.boni.map(b => stripHtml(b.answer)),
          values: w.item.boni.map(b => b.value === 10 ? 10 : 5), acceptedAnswers: parts.map(p => p.acceptedAnswers), promptAnswers: parts.map(p => p.promptAnswers), rejectAnswers: parts.map(p => p.rejectAnswers)
        } });
        state.atSlot.set(w.slot, { _id: `new:${w.slot}` });
        judged[pending] = { ...j, outcome: 'insert after its slot was emptied' };
        t('no match, slot holds another bonus', -1); t('insert after its slot was emptied');
      }
      // One update per changed bonus: its new text and/or its final slot.
      for (const b of state.bonuses) {
        const id = String(b._id);
        const slot = state.slotOf.get(id);
        const moved = slot !== slotKeyOf(b);
        const text = textFor.get(id);
        if (!moved && !text) continue;
        const position = moved ? slotPos.get(slot) : {};
        const w = text?.w;
        out.push({
          kind: 'bonus-update', set: state.setName, round: w?.round, item: w?.item.number, id, score: null,
          before: { parts: b.parts, answers: b.answers, category: b.category, packet: b.packet, number: b.number, updatedAt: b.updatedAt },
          why: text ? 'bonus fixed by a second check' : 'bonus moved to the tossup it belongs to',
          tossupId: w ? String(w.tossup._id) : null,
          after: { ...(text?.after ?? {}), ...position },
          category: w && isListeningPassage(w.tossup.question) ? { final: 'Language', stored: b.category, rule: 'passage' } : { final: b.category, stored: b.category }
        });
      }
      for (const { w, after } of inserts) {
        out.push({ kind: 'bonus-insert', set: w.set, round: w.round, roundTitle: w.roundTitle, item: w.item.number, tossupId: String(w.tossup._id), after });
      }
    }
    writeFileSync(`${base}_boni_judged.json`, JSON.stringify(judged, null, 1));
    writeFileSync(`${base}_boni_released.jsonl`, out.map(u => JSON.stringify(u)).join('\n') + '\n');
    console.log(tally);
    const kinds = {}; for (const r of out) kinds[r.kind + (r.after.packet ? ' (moved)' : '')] = (kinds[r.kind + (r.after.packet ? ' (moved)' : '')] ?? 0) + 1;
    console.log(kinds);
    const cost = usage.in / 1e6 * PRICE_IN + usage.out / 1e6 * PRICE_OUT;
    console.log(`${usage.in} in / ${usage.out} out tokens ≈ $${cost.toFixed(2)}`);
    console.log(`wrote ${base}_boni_judged.json and ${base}_boni_released.jsonl`);
  } finally {
    await client.close();
  }
}

main().catch(e => { console.error(e); process.exit(1); });
