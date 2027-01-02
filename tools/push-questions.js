// Push the local question database (the fixed sets, packets, tossups and
// bonuses) to production, merging rather than overwriting.
//
//   node tools/push-questions.js            dry run: report what would change
//   node tools/push-questions.js --apply    back up production, then write
//   node tools/push-questions.js --undo <backup folder>   take a push back
//   … --hold "<set name>"                   leave a local set out (repeatable)
//
// Reads MONGO_URI (production) and LOCAL_MONGO_URI (default
// mongodb://127.0.0.1:27017) from .env. Only the certamenreader database is
// touched; account-info (users, stats, stars, ratings) is never read or written.
//
// The local copy came from `npm run db:pull`, so the newest document present
// in both databases marks roughly when it was pulled (the cutoff):
//   - sets/packets/tossups/bonuses: local versions replace production's;
//     documents only in local are inserted; documents only in production are
//     deleted if they predate the cutoff (removed by local fixes) and kept if
//     they're newer (e.g. uploads made since the pull). A production document
//     edited after the cutoff is left alone. A question's `reports` always stay
//     as production has them.
//   - roundFixes/itemFixes/questionFixes (audit logs): local entries are added.
//   - questionReports, uploads: untouched.
//   - clueSources, clueDifficulty (looked up locally, no player data): made the
//     same as local for the questions production has after the push.
// --apply first writes every production collection of the database to
// ../db-backups/<timestamp>/ as Extended JSON, with undo.jsonl for --undo.

import 'dotenv/config';

import { EJSON } from 'bson';
import { MongoClient, ObjectId } from 'mongodb';
import fs from 'fs';
import path from 'path';

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const UNDO = args.includes('--undo') ? args[args.indexOf('--undo') + 1] : null;
const HOLD = new Set(args.flatMap((a, i) => (a === '--hold' ? [args[i + 1]] : [])));
const DB = 'certamenreader';
const MERGED = ['sets', 'packets', 'tossups', 'bonuses'];
const APPENDED = ['roundFixes', 'itemFixes', 'questionFixes'];
const DERIVED = ['clueSources', 'clueDifficulty'];
const BATCH = 1000;

const prodUri = process.env.MONGO_URI;
const localUri = process.env.LOCAL_MONGO_URI || 'mongodb://127.0.0.1:27017';
if (!prodUri) throw new Error('MONGO_URI is not set.');

const key = id => (id instanceof ObjectId ? id.toHexString() : String(id));
const createdAt = doc => (doc._id instanceof ObjectId ? doc._id.getTimestamp().getTime() : 0);
const updatedAt = doc => (doc.updatedAt ? new Date(doc.updatedAt).getTime() : 0);
const same = (a, b) => EJSON.stringify(a) === EJSON.stringify(b);

const prodClient = new MongoClient(prodUri);
const localClient = new MongoClient(localUri);
await Promise.all([prodClient.connect(), localClient.connect()]);
const prod = prodClient.db(DB);
const local = localClient.db(DB);

async function write (name, ops) {
  for (let i = 0; i < ops.length; i += BATCH) await prod.collection(name).bulkWrite(ops.slice(i, i + BATCH), { ordered: false });
}
const put = doc => ({ replaceOne: { filter: { _id: doc._id }, replacement: doc, upsert: true } });
const drop = id => ({ deleteOne: { filter: { _id: id } } });
// Reports are players' own; whatever production has now is what stays.
const withReports = (doc, current) => {
  const { reports, ...rest } = doc;
  return current?.reports === undefined ? rest : { ...rest, reports: current.reports };
};

if (UNDO) {
  const lines = fs.readFileSync(path.join(UNDO, 'undo.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => EJSON.parse(l, { relaxed: false }));
  const byName = {};
  for (const { name, id, before } of lines) (byName[name] ??= []).push({ id, before });
  for (const [name, rows] of Object.entries(byName)) {
    const now = MERGED.includes(name)
      ? new Map((await prod.collection(name).find({ _id: { $in: rows.map(r => r.id) } }, { projection: { reports: 1 } }).toArray()).map(d => [key(d._id), d]))
      : new Map();
    await write(name, rows.map(({ id, before }) => {
      if (!before) return drop(id);
      const current = now.get(key(id));
      return put(MERGED.includes(name) && current ? withReports(before, current) : before);
    }));
    console.log(`${name}: put back ${rows.length}`);
  }
  await Promise.all([prodClient.close(), localClient.close()]);
  process.exit();
}

const load = async (db, name, projection) => new Map((await db.collection(name).find({}, { projection }).toArray()).map(d => [key(d._id), d]));
const data = {};
await Promise.all([...MERGED, ...APPENDED, ...DERIVED].map(async name => {
  const [localDocs, prodDocs] = await Promise.all([load(local, name), load(prod, name, APPENDED.includes(name) ? { _id: 1 } : undefined)]);
  data[name] = { local: localDocs, prod: prodDocs };
}));
for (const name of MERGED) {
  for (const [id, doc] of data[name].local) if (HOLD.has(doc.set?.name ?? doc.name) && !data[name].prod.has(id)) data[name].local.delete(id);
}

// The cutoff: the newest document that both copies share.
let cutoff = 0;
for (const name of MERGED) {
  for (const [id, doc] of data[name].local) {
    if (data[name].prod.has(id)) cutoff = Math.max(cutoff, createdAt(doc));
  }
}
console.log(`cutoff (local copy pulled after): ${new Date(cutoff).toISOString()}`);

const plan = {};
for (const name of MERGED) {
  const { local: L, prod: P } = data[name];
  const p = { insert: [], replace: [], keepProd: [], delete: [], keepNew: [] };
  for (const [id, doc] of L) {
    const other = P.get(id);
    if (!other) p.insert.push(doc);
    else {
      const merged = withReports(doc, other);
      if (same(withReports(doc), withReports(other))) continue;
      if (updatedAt(other) > cutoff) p.keepProd.push(other);
      else p.replace.push(merged);
    }
  }
  for (const [id, doc] of P) {
    if (L.has(id)) continue;
    if (createdAt(doc) > cutoff) p.keepNew.push(doc);
    else p.delete.push(doc);
  }
  plan[name] = p;
  console.log(`${name}: ${L.size} local / ${P.size} prod -> insert ${p.insert.length}, replace ${p.replace.length}, ` +
    `delete ${p.delete.length}, keep prod-only new ${p.keepNew.length}, keep prod edit ${p.keepProd.length}`);
}
const bySet = {};
for (const name of MERGED) {
  for (const [what, docs] of [['insert', plan[name].insert], ['delete', plan[name].delete]]) {
    for (const doc of docs) {
      const row = bySet[doc.set?.name ?? doc.name] ??= {};
      row[`${what} ${name}`] = (row[`${what} ${name}`] ?? 0) + 1;
    }
  }
}
console.table(bySet);
const live = new Set(['tossups', 'bonuses'].flatMap(name => {
  const gone = new Set(plan[name].delete.map(doc => key(doc._id)));
  return [...data[name].prod.keys(), ...data[name].local.keys()].filter(id => !gone.has(id));
}));
for (const name of DERIVED) {
  const { local: L, prod: P } = data[name];
  plan[name] = {
    replace: [...L].filter(([id, doc]) => live.has(id) && !(P.has(id) && same(doc, P.get(id)))).map(([, doc]) => doc),
    delete: [...P].filter(([id]) => !L.has(id) || !live.has(id)).map(([, doc]) => doc)
  };
  console.log(`${name}: write ${plan[name].replace.length}, delete ${plan[name].delete.length}`);
}
for (const name of APPENDED) {
  const add = [...data[name].local.values()].filter(d => !data[name].prod.has(key(d._id)));
  plan[name] = { insert: add };
  console.log(`${name}: add ${add.length} audit entries`);
}

const kept = MERGED.flatMap(n => plan[n].keepProd.map(d => `${n} ${key(d._id)} ${d.set?.name ?? d.name ?? ''}`));
if (kept.length) console.log(`\nProduction edits newer than the local copy, left as they are:\n  ${kept.slice(0, 50).join('\n  ')}`);

if (!APPLY) {
  console.log('\nDry run: nothing written. Re-run with --apply to back up production and write.');
} else {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = path.resolve('..', 'db-backups', `prod-${DB}-${stamp}`);
  fs.mkdirSync(dir, { recursive: true });
  for (const { name } of await prod.listCollections({}, { nameOnly: true }).toArray()) {
    const out = fs.createWriteStream(path.join(dir, `${name}.jsonl`));
    for await (const doc of prod.collection(name).find({})) out.write(EJSON.stringify(doc, { relaxed: false }) + '\n');
    await new Promise(resolve => out.end(resolve));
  }
  console.log(`\nbacked up production ${DB} to ${dir}`);

  // What was there before each change, written before anything changes.
  const undo = [];
  for (const name of [...MERGED, ...DERIVED]) {
    for (const doc of [...(plan[name].insert ?? []), ...plan[name].replace, ...plan[name].delete]) {
      undo.push({ name, id: doc._id, before: data[name].prod.get(key(doc._id)) ?? null });
    }
  }
  for (const name of APPENDED) for (const doc of plan[name].insert) undo.push({ name, id: doc._id, before: null });
  fs.writeFileSync(path.join(dir, 'undo.jsonl'), undo.map(u => EJSON.stringify(u, { relaxed: false })).join('\n'));

  for (const name of [...MERGED, ...DERIVED]) {
    const ops = [...(plan[name].insert ?? []), ...plan[name].replace].map(put).concat(plan[name].delete.map(doc => drop(doc._id)));
    await write(name, ops);
    console.log(`${name}: wrote ${ops.length} changes`);
  }
  for (const name of APPENDED) {
    await write(name, plan[name].insert.map(put));
    console.log(`${name}: added ${plan[name].insert.length}`);
  }
}

await Promise.all([prodClient.close(), localClient.close()]);
