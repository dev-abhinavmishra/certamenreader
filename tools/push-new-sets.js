// Copy newly imported question sets from the LOCAL database to production.
//
//   npm run questions:push                        lists the new sets, asks, then writes
//   npm run questions:push -- --yes               writes without asking
//   npm run questions:push -- --undo <batchId>    removes that import batch from production (asks first)
//
// A new set is one made by import-ocr-sets.mjs (it carries ocrImport) that
// production doesn't have yet. Its packets, tossups and bonuses are inserted
// as they are locally; nothing already on production is changed or deleted, so
// no maintenance window is needed. The set document goes in last, so a set
// only shows in the set list once all its questions are there, and a rerun
// after an interruption inserts whatever is still missing.
//
// A set whose name production already uses (a private upload, say) is skipped.
// Each push is logged to tools/out/pushed-sets.jsonl.
//
// For pushing local FIXES to existing questions, use tools/push-questions.js.

import 'dotenv/config';

import { MongoClient } from 'mongodb';
import { appendFileSync, mkdirSync } from 'fs';
import { dirname, join } from 'path';
import { createInterface } from 'readline/promises';
import { fileURLToPath } from 'url';
import { ensureLocalMongo, LOCAL_MONGO } from './local-mongo.js';

const DB = 'certamenreader';
const QUESTIONS = ['packets', 'tossups', 'bonuses'];
const BATCH = 1000;
const OUT_DIR = join(dirname(fileURLToPath(import.meta.url)), 'out');
const YES = process.argv.includes('--yes');
const undoAt = process.argv.indexOf('--undo');
const UNDO = undoAt === -1 ? null : process.argv[undoAt + 1];

const prodUri = process.env.MONGO_URI;
if (!prodUri) {
  console.error('MONGO_URI (production) is not set in .env.');
  process.exit(1);
}
if (undoAt !== -1 && !/^ocrimport-\d{14}$/.test(UNDO ?? '')) {
  console.error('usage: npm run questions:push -- --undo ocrimport-<14 digits> (the batch id the import printed)');
  process.exit(1);
}

async function confirm (question) {
  if (YES) return true;
  if (!process.stdin.isTTY) {
    console.log('\nNothing written (not a terminal). Run it in a terminal to be asked, or add --yes.');
    return false;
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`\n${question} [y/N] `);
  rl.close();
  return /^y(es)?$/i.test(answer.trim());
}

const plural = (n, word, many = `${word}s`) => `${n.toLocaleString()} ${n === 1 ? word : many}`;

async function push (local, prod) {
  const candidates = await local.collection('sets').find({ ocrImport: { $exists: true } }).toArray();
  const already = new Set((await prod.collection('sets')
    .find({ _id: { $in: candidates.map(s => s._id) } }, { projection: { _id: 1 } }).toArray())
    .map(s => String(s._id)));

  const toPush = [];
  for (const set of candidates.filter(s => !already.has(String(s._id)))) {
    const clash = await prod.collection('sets').findOne({ name: set.name }, { projection: { private: 1, owner: 1 } });
    if (clash) {
      console.log(`✗ ${set.name}: production already has a set with this name` +
        `${clash.private ? ` (private upload by ${clash.owner})` : ''}, skipped`);
      continue;
    }
    const docs = {};
    for (const c of QUESTIONS) docs[c] = await local.collection(c).find({ 'set._id': set._id }).toArray();
    if (!docs.tossups.length) {
      console.log(`✗ ${set.name}: has no tossups locally, skipped`);
      continue;
    }
    toPush.push({ set, docs });
  }

  if (!toPush.length) {
    console.log('No new sets to push: production already has every imported set.');
    return;
  }
  console.log('New sets to add to production:');
  for (const { set, docs } of toPush) {
    console.log(`  ${set.name}: ${plural(docs.packets.length, 'packet')}, ${plural(docs.tossups.length, 'tossup')}, ` +
      `${plural(docs.bonuses.length, 'bonus', 'bonuses')} (batch ${set.ocrImport.batchId})`);
  }
  console.log('Nothing already on production is changed or deleted.');
  if (!await confirm(`Add ${plural(toPush.length, 'set')} to production?`)) return;

  mkdirSync(OUT_DIR, { recursive: true });
  for (const { set, docs } of toPush) {
    for (const c of QUESTIONS) {
      const present = new Set((await prod.collection(c)
        .find({ _id: { $in: docs[c].map(d => d._id) } }, { projection: { _id: 1 } }).toArray())
        .map(d => String(d._id)));
      const missing = docs[c].filter(d => !present.has(String(d._id)));
      for (let i = 0; i < missing.length; i += BATCH) {
        await prod.collection(c).insertMany(missing.slice(i, i + BATCH), { ordered: false });
      }
    }
    await prod.collection('sets').insertOne(set);
    appendFileSync(join(OUT_DIR, 'pushed-sets.jsonl'), JSON.stringify({
      at: new Date().toISOString(),
      set: set.name,
      setId: String(set._id),
      batchId: set.ocrImport.batchId,
      counts: Object.fromEntries(QUESTIONS.map(c => [c, docs[c].length]))
    }) + '\n');
    console.log(`✓ ${set.name}`);
  }
  console.log('\nDone: the new sets are live. To take a batch back off production: npm run questions:push -- --undo <batchId>');
}

async function undo (prod) {
  const filter = { 'ocrImport.batchId': UNDO };
  const sets = await prod.collection('sets').find(filter, { projection: { name: 1 } }).toArray();
  const counts = {};
  for (const c of QUESTIONS) counts[c] = await prod.collection(c).countDocuments(filter);
  if (!sets.length && !Object.values(counts).some(Boolean)) {
    console.log(`Production has nothing from batch ${UNDO}.`);
    return;
  }
  console.log(`Batch ${UNDO} on production: ${sets.map(s => s.name).join(', ') || '(no set documents)'}`);
  console.log(`  ${plural(counts.packets, 'packet')}, ${plural(counts.tossups, 'tossup')}, ${plural(counts.bonuses, 'bonus', 'bonuses')}`);
  console.log('Player stats already recorded on these questions stay in account-info.');
  if (!await confirm('Delete all of this from production?')) return;
  await prod.collection('sets').deleteMany(filter); // first, so the set leaves the list before its questions go
  for (const c of QUESTIONS) await prod.collection(c).deleteMany(filter);
  console.log(`Removed batch ${UNDO} from production. Your local copy is unchanged.`);
}

const prodClient = new MongoClient(prodUri);
let localClient = null;
try {
  await prodClient.connect();
  if (UNDO) {
    await undo(prodClient.db(DB));
  } else {
    await ensureLocalMongo();
    localClient = await MongoClient.connect(LOCAL_MONGO);
    await push(localClient.db(DB), prodClient.db(DB));
  }
} finally {
  await Promise.all([prodClient.close(), localClient?.close()]);
}
