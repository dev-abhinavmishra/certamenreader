#!/usr/bin/env node
//
// Measure how hard each clue of every public tossup is, for performance points.
//
//   npm run pp:difficulty                 measure, and save to the local database
//   npm run pp:difficulty -- --dry        measure only
//   npm run pp:difficulty -- --features   also write tools/out/clue-difficulty.jsonl
//
// Rerun it after questions are added or corrected; it takes under a minute and
// costs nothing. It reads questions and never changes them: results go in their
// own collection, certamenreader.clueDifficulty, on the LOCAL database only.
//
// History, mythology, literature and culture. Each clue is scored on
//   - how many other tossups and bonus parts with the same answer (or naming
//     it) use the same clue: the "how often have I seen this" measure;
//   - which source book has it, by Source Check's tiers;
//   - how often the answer itself comes up;
//   - whether it quotes Latin.
// Language questions are scored on what they ask for:
//   - the rarest Latin word (by Lodge's occurrence counts, Brunel's list and how
//     often it is asked about; one that is in no list comes from reading), or
//     for a derivative the English word being traced;
//   - how much there is to translate and the constructions involved;
//   - how often the same thing has been asked.
// Scores are then ranked within each category, so 0.8 means "harder than 80% of
// the clues in its category".

import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'url';
import { MongoClient } from 'mongodb';
import { constructionCount, firstClueStart, languageKind, latinStems, latinWordsOf, normalizeWord, splitClues, termsOf, wordsOf } from '../lib/clue-text.js';
import { PROFILE_VERSION, textHash } from '../lib/clue-difficulty.js';
import { passageQuestionStart } from '../lib/pp-rules.js';
import { ensureLocalMongo, LOCAL_MONGO } from './local-mongo.js';

const DRY = process.argv.includes('--dry');
const FEATURES = process.argv.includes('--features');
const RAG = process.env.SOURCE_RAG_DIR || fileURLToPath(new URL('../../CertamenSourceRAG/', import.meta.url));
const OUT = fileURLToPath(new URL('./out/', import.meta.url));

const ramp = (x, from, to) => Math.max(0, Math.min(1, (x - from) / (to - from)));
const sum = list => list.reduce((a, b) => a + b, 0);

// ── Weights ────────────────────────────────────────────────────────────────

const CLUE_WEIGHTS = { unseen: 0.55, source: 0.2, answer: 0.15, quote: 0.1 };
// Seen this many times, a clue is as familiar as it gets.
const STOCK_CLUE = 20;
const STOCK_ANSWER = 150;
// Share of a clue's information another question or a book passage must have
// before it starts to count as the same clue, and where it counts fully.
const SAME_CLUE = [0.3, 0.65];
// What finding a clue in a book of each tier takes off its difficulty.
const TIER_HELP = { 1: 1, 2: 0.6, 3: 0.35 };
// Each further clue heard makes the question a little easier on its own.
const EXTRA_CLUE = 0.04;

// rare: rarest Latin word; unseen: not asked before; length: how much to work
// through; grammar: constructions; answer: how much must be produced.
const LANGUAGE_WEIGHTS = {
  vocab: { rare: 0.4, unseen: 0.3, length: 0, grammar: 0, answer: 0.3 },
  derivative: { rare: 0.3, unseen: 0.3, length: 0, grammar: 0, answer: 0.4 },
  phrase: { rare: 0.2, unseen: 0.5, length: 0, grammar: 0, answer: 0.3 },
  forms: { rare: 0.4, unseen: 0.2, length: 0.05, grammar: 0.1, answer: 0.25 },
  grammar: { rare: 0.15, unseen: 0.4, length: 0.2, grammar: 0.15, answer: 0.1 },
  'to-latin': { rare: 0.25, unseen: 0.1, length: 0, grammar: 0.25, answer: 0.4 },
  'to-english': { rare: 0.3, unseen: 0.1, length: 0.3, grammar: 0.3, answer: 0 },
  passage: { rare: 0.25, unseen: 0, length: 0.45, grammar: 0.1, answer: 0.2 },
  other: { rare: 0.25, unseen: 0.3, length: 0.2, grammar: 0.05, answer: 0.2 }
};
// Players miss these more than the rest of the category whatever the words are.
const KIND_SHIFT = { passage: 0.15, 'to-english': 0.05, 'to-latin': 0.05 };

// ── Read everything ────────────────────────────────────────────────────────

await ensureLocalMongo();
const client = new MongoClient(LOCAL_MONGO);
await client.connect();
const db = client.db('certamenreader');
const isPublic = { 'set.private': { $ne: true } };
const [tossups, bonuses] = await Promise.all([
  db.collection('tossups').find(isPublic, {
    projection: { question_sanitized: 1, question: 1, answer_sanitized: 1, answer: 1, acceptedAnswers: 1, category: 1, difficulty: 1 }
  }).toArray(),
  db.collection('bonuses').find(isPublic, {
    projection: { leadin: 1, parts: 1, answers: 1, answers_sanitized: 1, category: 1 }
  }).toArray()
]);
const questionText = t => t.question_sanitized || String(t.question ?? '').replace(/<[^>]*>/g, '');
const answerText = t => String(t.answer_sanitized || t.answer || '');

// Every tossup and every bonus part is one place a player could meet a clue.
const seenIn = tossups.map(t => ({ question: questionText(t), answer: answerText(t), category: t.category }));
for (const b of bonuses) {
  (b.parts ?? []).forEach((part, i) => seenIn.push({
    question: `${b.leadin ?? ''} ${part}`,
    answer: String((b.answers_sanitized ?? b.answers ?? [])[i] ?? ''),
    category: b.category
  }));
}

const places = new Map(); // stem → indexes into seenIn
const push = (map, key, value) => map.has(key) ? map.get(key).push(value) : map.set(key, [value]);
seenIn.forEach((d, i) => {
  d.answerTerms = termsOf(d.answer);
  d.terms = new Set([...termsOf(d.question), ...d.answerTerms]);
  for (const t of d.terms) push(places, t, i);
});
/** Information a word carries: rare words weigh more. */
const weightOf = term => Math.log((seenIn.length + 1) / ((places.get(term)?.length ?? 0) + 0.5));

const tierSource = readFileSync(`${RAG}/scripts/rag_config.py`, 'utf8');
const tiers = Object.fromEntries([...tierSource.matchAll(/^\s+"([\w-]+)":\s*(PRIMARY|SECONDARY|SEMI_OFFICIAL)/gm)]
  .map(m => [m[1], { PRIMARY: 1, SECONDARY: 2, SEMI_OFFICIAL: 3 }[m[2]]]));
const books = new DatabaseSync(`${RAG}/index/sources.db`, { readOnly: true });
const passages = books.prepare('SELECT source_id AS source, text FROM chunks ORDER BY id').all();
const passagesWith = new Map(); // stem → indexes into passages
passages.forEach((p, i) => {
  if (!(p.source in tiers)) throw new Error(`${p.source} has no tier in rag_config.py`);
  p.tier = tiers[p.source];
  if (!p.source.endsWith('-vocabulary')) for (const t of termsOf(p.text)) push(passagesWith, t, i);
});

// Latin vocabulary: how often Lodge says a word occurs in Caesar, Cicero and
// Vergil, and whether it is on Brunel's list.
const lodge = new Map();
const brunel = new Set();
for (const p of passages) {
  if (p.source !== 'lodge-vocabulary' && p.source !== 'brunel-vocabulary') continue;
  for (const line of p.text.split('\n')) {
    const head = line.match(/^(?:\d+\.\s*)?-?([\p{L}\p{M}-]{2,}),?\s/u);
    if (!head) continue;
    const stems = latinStems(normalizeWord(head[1]));
    if (p.source === 'brunel-vocabulary') {
      for (const s of stems) brunel.add(s);
    } else if (/Caes|Cic|V\. [IV]/.test(line)) {
      const times = sum([...line.matchAll(/\((\d+)ies\)/g)].map(m => Number(m[1]))) || 1;
      for (const s of stems) lodge.set(s, Math.max(lodge.get(s) ?? 0, times));
    }
  }
}
const macron = /[āēīōūȳ]/i;
const english = new Set(readFileSync('/usr/share/dict/words', 'utf8').split('\n').filter(w => /^[a-z]/.test(w)).map(normalizeWord));
const latinSeen = new Set(); // written with a macron somewhere
for (const d of seenIn) for (const w of wordsOf(`${d.question} ${d.answer}`)) if (macron.test(w.raw.normalize('NFC'))) latinSeen.add(w.norm);
const isLatin = w => macron.test(w.raw.normalize('NFC')) ||
  (!w.stop && !english.has(w.norm) && (latinSeen.has(w.norm) || latinStems(w.norm).some(s => lodge.has(s) || brunel.has(s))));

// Language questions that use each Latin stem.
const latinUse = new Map();
for (const d of seenIn) {
  if (d.category !== 'Language') continue;
  const stems = new Set(wordsOf(`${d.question} ${d.answer}`).filter(isLatin).flatMap(w => latinStems(w.norm)));
  for (const s of stems) latinUse.set(s, (latinUse.get(s) ?? 0) + 1);
}

/** 0 for the commonest Latin words, 1 for one in neither vocabulary list and rarely asked. */
function wordRarity (word) {
  const stems = latinStems(word.norm);
  // Inflected forms often miss the lists' headwords, so being asked about often
  // counts as well known too. (The question itself is one use.)
  const asked = Math.max(...stems.map(s => latinUse.get(s) ?? 1)) - 1;
  return Math.min(listRarity(stems), 1 - Math.min(1, Math.log1p(asked) / Math.log1p(80)));
}

function listRarity (stems) {
  const times = Math.max(...stems.map(s => lodge.get(s) ?? 0));
  const listed = stems.some(s => brunel.has(s));
  if (!times) return listed ? 0.4 : 1;
  return Math.max(0, 0.85 - 0.85 * Math.log1p(times) / Math.log1p(100)) * (listed ? 0.7 : 1);
}

// A listening passage is a language question whatever category it is filed under.
const LISTENING = /^\W*(please )?listen\b|which I (will|shall) read/i;
const scaleOf = t => LISTENING.test(questionText(t).slice(0, 200)) ? 'Language' : t.category;

// ── Score ──────────────────────────────────────────────────────────────────

/** The most telling word of each accepted answer: "(Titus) Lucretius (Carus)" → lucretius. */
function answerWords (t) {
  const forms = (t.acceptedAnswers?.length ? t.acceptedAnswers : [answerText(t)])
    .flatMap(a => String(a).replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').split(/\/|;|\bor\b/));
  const words = new Set();
  for (const form of forms.slice(0, 6)) {
    const best = [...termsOf(form)].sort((a, b) => weightOf(b) - weightOf(a))[0];
    if (best) words.add(best);
  }
  return words;
}

/** How much of a clue each candidate shares with it: index → 0…1. */
function overlap (terms, index, candidates) {
  const total = sum(terms.map(weightOf)) || 1;
  const shared = new Map();
  for (const term of terms) {
    const w = weightOf(term) / total;
    for (const i of index.get(term) ?? []) if (candidates.has(i)) shared.set(i, (shared.get(i) ?? 0) + w);
  }
  return shared;
}

function measure (t, self) {
  const text = questionText(t);
  const answers = answerWords(t);
  // Other questions with this answer count fully, ones that only name it half.
  const related = new Map();
  const relatedPassages = new Set();
  for (const a of answers) {
    for (const i of places.get(a) ?? []) {
      if (i !== self) related.set(i, Math.max(related.get(i) ?? 0, seenIn[i].answerTerms.has(a) ? 1 : 0.5));
    }
    for (const i of passagesWith.get(a) ?? []) {
      relatedPassages.add(i);
      // An entry's name may sit in the passage just before.
      if (passages[i + 1]?.source === passages[i].source) relatedPassages.add(i + 1);
    }
  }
  const answerSeen = [...related.values()].filter(v => v === 1).length;
  const answerRarity = 1 - Math.min(1, Math.log1p(answerSeen) / Math.log1p(STOCK_ANSWER));

  const clues = splitClues(text, weightOf).map(clue => {
    const terms = [...clue.terms].filter(x => !answers.has(x));
    let seen = 0;
    for (const [i, share] of overlap(terms, places, related)) seen += ramp(share, ...SAME_CLUE) * related.get(i);
    let sourced = 0;
    for (const [i, share] of overlap(terms, passagesWith, relatedPassages)) {
      sourced = Math.max(sourced, ramp(share, ...SAME_CLUE) * TIER_HELP[passages[i].tier]);
    }
    const latin = wordsOf(text.slice(clue.start, clue.end)).filter(isLatin).length;
    const unseen = 1 - Math.min(1, Math.log1p(seen) / Math.log1p(STOCK_CLUE));
    const raw = CLUE_WEIGHTS.unseen * unseen + CLUE_WEIGHTS.source * (1 - sourced) +
      CLUE_WEIGHTS.answer * answerRarity + CLUE_WEIGHTS.quote * ramp(latin, 1, 5);
    return { start: clue.start, end: clue.end, seen: Math.round(seen * 10) / 10, sourced: Math.round(sourced * 100) / 100, unseen, raw };
  });
  if (!clues.length) clues.push({ start: 0, end: text.length, seen: 0, sourced: 0, unseen: 1, raw: 0.5 });
  if (scaleOf(t) !== 'Language') return { text, clues, kind: null };

  const kind = languageKind(text, answerText(t));
  const w = LANGUAGE_WEIGHTS[kind];
  // One acceptable answer is enough; the alternatives after it don't add work.
  let answer = answerText(t).replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').replace(/\s*\/\s*[^\s/;–—-]+/g, '');
  if (kind === 'vocab' || kind === 'derivative') answer = answer.replace(/,[^,;–—-]+/g, '');
  const latin = latinWordsOf(`${text} ${answer}`, isLatin);
  // Names inside a sentence aren't vocabulary.
  const vocabulary = latin.filter(x => !/^\p{Lu}/u.test(x.raw) || latin.length <= 2);
  let rarities = vocabulary.map(wordRarity).sort((a, b) => b - a);
  let unseen = Math.min(...clues.map(c => c.unseen));
  if (kind === 'derivative') {
    // What makes a derivative hard is the English word being traced: whether it
    // has come up before, and whether with this answer. It is the word in
    // quotes, or else the most unusual one.
    const quoted = [...termsOf([...text.matchAll(/[“"‘]([^”"’]{2,30})[”"’]/g)].map(m => m[1]).join(' '))];
    const all = [...termsOf(`${text} ${answer}`)];
    const keys = (quoted.length ? quoted : all).sort((a, b) => weightOf(b) - weightOf(a)).slice(0, 2);
    const familiar = keys.map(k => Math.min(1, Math.log1p((places.get(k)?.length ?? 1) - 1) / Math.log1p(40)));
    rarities = familiar.map(f => 1 - f).sort((a, b) => b - a);
    const together = Math.max(0, ...keys.map(k => (places.get(k) ?? []).filter(i => related.has(i)).length));
    unseen = 1 - Math.min(1, Math.log1p(together) / Math.log1p(STOCK_CLUE));
  }
  const rare = rarities.length ? (rarities[0] + (rarities[1] ?? rarities[0])) / 2 : 0.4;
  const answerLength = ramp(Math.log1p(wordsOf(answer).length), Math.log1p(1), Math.log1p(9));
  const length = ramp(Math.log1p(kind === 'to-english' || kind === 'passage' ? latinWordsOf(text, isLatin).length : wordsOf(text).length),
    Math.log1p(kind === 'to-english' ? 2 : 8), Math.log1p(kind === 'passage' ? 60 : kind === 'to-english' ? 14 : 45));
  const raw = w.rare * rare + w.unseen * unseen + w.length * length + w.answer * answerLength +
    w.grammar * Math.min(1, constructionCount(`${text} ${answer}`) / 2) + (KIND_SHIFT[kind] ?? 0);
  return { text, kind, clues, language: { raw, rare, unseen, length, answerLength, first: latin[0]?.end } };
}

console.log(`${tossups.length} tossups, ${seenIn.length - tossups.length} bonus parts, ${passages.length} book passages`);
const measured = tossups.map(measure);

// Rank raw scores within each category.
const scores = {};
measured.forEach((m, i) => {
  const list = scores[scaleOf(tossups[i])] ??= [];
  if (m.language) list.push(m.language.raw);
  else list.push(...m.clues.map(c => c.raw));
});
for (const list of Object.values(scores)) list.sort((a, b) => a - b);
function rank (category, raw) {
  const list = scores[category];
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid] < raw) lo = mid + 1;
    else hi = mid;
  }
  return lo / list.length;
}

const updatedAt = new Date();
const round3 = x => Math.round(x * 1000) / 1000;
const profiles = tossups.map((t, i) => {
  const { text, clues, kind, language } = measured[i];
  const len = text.length;
  // On a passage nothing before the question itself is a clue to it.
  const clueStart = passageQuestionStart(text) ?? firstClueStart(text);
  let points;
  let guessEnd;
  if (language) {
    points = [[len, round3(rank(scaleOf(t), language.raw))]];
    guessEnd = passageQuestionStart(text) ?? Math.min(language.first ?? len, Math.round(len * 0.5));
  } else {
    let easiest = 1;
    points = clues.map((c, k) => {
      easiest = Math.min(easiest, rank(scaleOf(t), c.raw));
      return [c.end, round3(Math.max(0, easiest - EXTRA_CLUE * k))];
    });
    guessEnd = clues.length > 1 ? Math.min(clues[0].end, Math.round(len * 0.5)) : Math.round(len * 0.5);
  }
  return { _id: t._id, version: PROFILE_VERSION, textHash: textHash(text), kind, clueStart, guessEnd, points, updatedAt };
});

if (FEATURES) {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(`${OUT}/clue-difficulty.jsonl`, tossups.map((t, i) => JSON.stringify({
    id: t._id, category: t.category, level: t.difficulty, answer: answerText(t), ...measured[i], points: profiles[i].points, guessEnd: profiles[i].guessEnd, clueStart: profiles[i].clueStart
  })).join('\n'));
}
if (!DRY) {
  const target = db.collection('clueDifficulty');
  for (let i = 0; i < profiles.length; i += 2000) {
    await target.bulkWrite(profiles.slice(i, i + 2000).map(p => ({ replaceOne: { filter: { _id: p._id }, replacement: p, upsert: true } })), { ordered: false });
  }
  const { deletedCount } = await target.deleteMany({ updatedAt: { $ne: updatedAt } });
  console.log(`saved ${profiles.length} profiles to the local database${deletedCount ? `, dropped ${deletedCount} for questions that are gone` : ''}`);
}
await client.close();
