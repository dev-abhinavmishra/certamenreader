#!/usr/bin/env node
//
// Find the book and page each clue comes from, for the Database page.
//
//   npm run clues:source -- --estimate              price a full run, spend nothing
//   npm run clues:source -- --set "Yale Advanced 2024" [--set …]
//   npm run clues:source -- --all --max-cost 20     every public question
//   … --flex                                      half price, but takes hours
//
// Reads the LOCAL database and never changes questions: sources go in their own
// collection, certamenreader.clueSources. Rerun after questions are corrected;
// answers are cached, so only changed questions cost anything. Text from the
// books stays in tools/out/ (not in git, not in the database).
//
// Needs GOOGLE_CLOUD_PROJECT, and the CertamenSourceRAG folder next to this one.

import { writeFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { MongoClient } from 'mongodb';
import { bookTiers, loadPassages, loadSentences } from './clue-sources/books.js';
import { candidatesFor, cluesOf } from './clue-sources/candidates.js';
import { auditRequest, Checker, picksOf, readRequest, sourcesOf } from './clue-sources/check.js';
import { languageSources, loadEntries } from './clue-sources/language.js';
import { sourceHash, tossupText } from '../lib/clue-sources.js';
import { ensureLocalMongo, LOCAL_MONGO } from './local-mongo.js';

const args = process.argv.slice(2);
const valuesOf = flag => args.flatMap((a, i) => a === flag ? [args[i + 1]] : []);
const ESTIMATE = args.includes('--estimate');
const SETS = valuesOf('--set');
const MAX_COST = Number(valuesOf('--max-cost')[0] ?? 1);
const EVERY = Number(valuesOf('--every')[0] ?? (ESTIMATE ? 25 : 1)); // take one question in N
const FLEX = args.includes('--flex');
const PARALLEL = FLEX ? 200 : 16;
const OUT = fileURLToPath(new URL('./out/clue-sources/', import.meta.url));
if (!ESTIMATE && !SETS.length && !args.includes('--all')) throw new Error('Say which questions: --set "<name>", --all, or --estimate.');

await ensureLocalMongo();
const client = new MongoClient(LOCAL_MONGO);
await client.connect();
const db = client.db('certamenreader');
const filter = { 'set.private': { $ne: true }, ...(SETS.length ? { 'set.name': { $in: SETS } } : {}) };
const fields = { question: 1, question_sanitized: 1, answer: 1, answer_sanitized: 1, acceptedAnswers: 1, leadin: 1, parts: 1, answers: 1, category: 1, packet: 1, number: 1, tossupNumber: 1, type: 1 };
const [tossups, bonuses] = await Promise.all(['tossups', 'bonuses'].map(c => db.collection(c).find(filter, { projection: fields }).sort({ _id: 1 }).toArray()));
const place = (q, n) => `${q.packet?._id}:${n}`;
const tossupAt = new Map(tossups.map(t => [place(t, t.number), t]));
const all = [...tossups.map(q => ({ ...q, type: 'tossup' })), ...bonuses.map(q => ({ ...q, type: 'bonus' }))];
const questions = all.filter((_, i) => i % EVERY === 0);

const tiers = bookTiers();
const passages = loadPassages();
const books = loadSentences(passages);
const entries = loadEntries(passages);
const plain = s => String(s ?? '').replace(/<[^>]*>/g, '');

const jobs = questions.map(q => {
  const clues = cluesOf(q, books);
  const text = q.type === 'tossup' ? tossupText(q) : [q.leadin, ...q.parts].map(plain).join(' ');
  const job = { id: q._id, type: q.type, category: q.category, hash: sourceHash(q), clues, question: q.type === 'tossup' ? text : null };
  if (q.category === 'Language') {
    // One language question is one lookup, not a string of clues.
    if (q.type === 'tossup') job.clues = [{ start: 0, end: text.length, text, answer: plain(q.answer) }];
    job.found = job.clues.map(c => languageSources(c.text, c.answer, entries));
    return job;
  }
  const before = q.type === 'bonus' && tossupAt.get(place(q, q.tossupNumber));
  if (before) job.context = `${tossupText(before)} (Answer: ${plain(before.answer)})`;
  for (const c of clues) c.candidates = candidatesFor(c, books, tiers, job.question ?? `${job.context ?? ''} ${text}`);
  return job;
});
const toRead = jobs.filter(j => !j.found && j.clues.some(c => c.candidates.length));
console.log(`${questions.length} questions, ${jobs.reduce((n, j) => n + j.clues.length, 0)} clues; ${toRead.length} questions have passages to read`);

if (ESTIMATE) {
  const characters = toRead.reduce((n, j) => n + readRequest(j).prompt.length, 0) * EVERY;
  console.log(`full run: about ${toRead.length * EVERY} requests, ${(characters / 4e6).toFixed(1)}M prompt tokens plus ${(toRead.length * EVERY * 450 / 1e6).toFixed(1)}M of instructions`);
  await client.close();
  process.exit();
}

const checker = new Checker(`${OUT}/readings.jsonl`, { flex: FLEX });
let next = 0;
let stopped = false;
await Promise.all(Array.from({ length: PARALLEL }, async () => {
  while (next < toRead.length) {
    if (checker.cost >= MAX_COST) { stopped = true; return; }
    const job = toRead[next++];
    const request = readRequest(job);
    const reply = await checker.ask(request);
    if (!reply) continue;
    job.picks = picksOf(job, request.passages, reply, tiers);
    const auditing = auditRequest(job, job.picks);
    const audit = job.picks.length ? await checker.ask(auditing) : {};
    if (audit) job.found = sourcesOf(job, auditing.passages, audit, tiers);
  }
}));
if (stopped) console.log(`stopped at the $${MAX_COST} limit; rerun with a higher --max-cost to continue`);

// A question that wasn't read is left out, so it never shows as "not found".
const done = jobs.filter(j => j.found || !j.clues.some(c => c.candidates?.length));
const updatedAt = new Date();
const docs = done.map(j => ({
  _id: j.id,
  textHash: j.hash,
  clues: j.clues.map((c, i) => ({
    ...(j.type === 'bonus' ? { part: c.part } : { start: c.start, end: c.end }),
    sources: (j.found?.[i] ?? []).map(({ book, page, pdfPage }) => page ? { book, page } : { book, pdfPage })
  })),
  updatedAt
}));
const target = db.collection('clueSources');
for (let i = 0; i < docs.length; i += 2000) {
  await target.bulkWrite(docs.slice(i, i + 2000).map(d => ({ replaceOne: { filter: { _id: d._id }, replacement: d, upsert: true } })), { ordered: false });
}
writeFileSync(`${OUT}/last-run${process.env.TAG ?? ''}.jsonl`, done.map(j => JSON.stringify({ ...j, clues: j.clues.map(c => ({ ...c, answers: [...(c.answers ?? [])] })) })).join('\n'));

const tally = {};
for (const j of done) {
  const t = tally[`${j.category} ${j.type}`] ??= { clues: 0, sourced: 0 };
  t.clues += j.clues.length;
  t.sourced += (j.found ?? []).filter(f => f.length).length;
}
console.table(tally);
console.log(`saved ${docs.length} questions; $${checker.cost.toFixed(3)} spent (${JSON.stringify(checker.tokens)}), ${checker.failed} unread`);
await client.close();
