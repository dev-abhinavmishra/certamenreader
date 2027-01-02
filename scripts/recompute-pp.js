/**
 * Recompute the `pp` field on every row in account-info.tossup-data using the
 * current performance-points formula and the PP rules in lib/pp-rules.js.
 *
 * DRY RUN BY DEFAULT: prints what would change (per rule, and the leaderboard
 * players whose totals move most) and writes nothing. Pass --apply to write.
 * Before writing, the old values of every row it changes are saved to
 * tools/out/recompute-pp-undo-<time>.json, and --undo <file> puts them back.
 *
 * Joins each row to certamenreader.sets to recover set.difficulty, since that
 * isn't stored on the tossup-data row. Falls back to the row's own
 * `difficulty` if the set lookup fails.
 *
 * A correct buzz earns 0 PP when (see ppBlockReason):
 *   - replay           the player had played this tossup before (any outcome);
 *   - self-graded      no typed answer (type-to-answer off), on rows recorded
 *                      after typed answers started being stored;
 *   - before-question  a listening passage answered before its question was
 *                      read (judged on the question text saved with the row);
 *   - before-clue      buzzed before the first clue started (a wrong one there
 *                      loses a little instead: ppLoss);
 *   - private          a private (uploaded) set.
 * A "correct" buzz whose typed answer has no letters or digits ("." "?") was
 * the answer-checker hole: it becomes incorrect.
 *
 * Each buzz is scored on the clue profile of its tossup
 * (certamenreader.clueDifficulty, from tools/build-clue-difficulty.js), at the
 * position its recorded celerity gives. Build the profiles first.
 *
 * Usage:
 *   node scripts/recompute-pp.js                 # dry run against MONGO_URI
 *   node scripts/recompute-pp.js --local         # the same against the local database
 *   node scripts/recompute-pp.js --apply         # write (saves an undo file first)
 *   node scripts/recompute-pp.js --undo <file>   # restore from an undo file
 *
 * MONGO_URI in .env points at PRODUCTION. Idempotent — safe to re-run.
 */

import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { MongoClient, ObjectId } from 'mongodb';
import { buzzDifficulty, defaultProfile, isBeforeFirstClue, usableProfile } from '../lib/clue-difficulty.js';
import { ACCURACY_WINDOW, computePP, GUESS_LOSS, isWrongBuzz, LOSS_WINDOW, recentAccuracy, recentLosses, totalPP } from '../lib/performance-points.js';
import { GIVEN_ANSWER_LOGGED_SINCE, plainText, ppBlockReason } from '../lib/pp-rules.js';

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const UNDO = args.includes('--undo') ? args[args.indexOf('--undo') + 1] : null;

const LOCAL = args.includes('--local');
const uri = LOCAL ? (process.env.LOCAL_MONGO_URI || 'mongodb://127.0.0.1:27017') : process.env.MONGO_URI;
if (!uri) {
  console.error('MONGO_URI is not set.');
  process.exit(1);
}
const client = new MongoClient(uri);
const OUT_DIR = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'tools', 'out');

const hasAnswerContent = s => /[\p{L}\p{N}]/u.test(s);

async function undo (tossupData, file) {
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  const ops = saved.map(({ _id, set, unset }) => ({
    updateOne: {
      filter: { _id: new ObjectId(_id) },
      update: { $set: set, ...(unset.length ? { $unset: Object.fromEntries(unset.map(k => [k, ''])) } : {}) }
    }
  }));
  for (let i = 0; i < ops.length; i += 500) await tossupData.bulkWrite(ops.slice(i, i + 500), { ordered: false });
  console.log(`restored ${ops.length} rows from ${file}`);
}

async function main () {
  await client.connect();
  const tossupData = client.db('account-info').collection('tossup-data');
  if (UNDO) {
    await undo(tossupData, UNDO);
    return;
  }

  const sets = client.db('certamenreader').collection('sets');
  const users = client.db('account-info').collection('users');
  const setRows = await sets.find({}, { projection: { _id: 1, difficulty: 1 } }).toArray();
  const setDifficulty = new Map(setRows.map(s => [String(s._id), s.difficulty]));
  const profiles = new Map((await client.db('certamenreader').collection('clueDifficulty').find({}).toArray())
    .map(p => [String(p._id), p]));
  if (!profiles.size) throw new Error('No clue profiles in this database. Build them first (npm run pp:difficulty).');
  const texts = new Map((await client.db('certamenreader').collection('tossups')
    .find({}, { projection: { question_sanitized: 1, question: 1 } }).toArray())
    .map(t => [String(t._id), t.question_sanitized || plainText(t.question)]));
  const usernames = new Map((await users.find({}, { projection: { username: 1 } }).toArray())
    .map(u => [String(u._id), u.username]));

  // Oldest first, so "seen before" matches the order the plays happened.
  const plays = await tossupData
    .find({}, {
      projection: {
        _id: 1, isCorrect: 1, celerity: 1, difficulty: 1, packetName: 1,
        user_id: 1, tossup_id: 1, set_id: 1, recordedAt: 1, privateSet: 1,
        givenAnswer: 1, buzzpointIndex: 1, questionText: 1,
        pp: 1, ppLoss: 1, mods: 1, clueDifficulty: 1, replay: 1, ppReason: 1, selfGraded: 1, gradedIncorrect: 1, pointValue: 1
      }
    })
    .toArray();
  // Oldest first, sorted here: this much history is over the server's sort limit.
  const playedAt = row => row.recordedAt ? new Date(row.recordedAt).getTime() : 0;
  plays.sort((a, b) => playedAt(a) - playedAt(b) || (String(a._id) < String(b._id) ? -1 : 1));

  const latest = new Map(); // user → their newest buzzes first, right or wrong
  const seen = new Set();
  const reasons = {};
  const before = new Map(); // user → { pps, correct, losses }
  const after = new Map();
  const changes = [];
  let processed = 0;

  const tally = (map, user, pp, loss) => {
    if (!map.has(user)) map.set(user, { pps: [], correct: 0, losses: [] });
    const m = map.get(user);
    m.pps.push(pp);
    if (pp > 0) m.correct++;
    if (pp > 0 || loss > 0) {
      m.losses.unshift(loss || 0);
      m.losses.length = Math.min(m.losses.length, LOSS_WINDOW);
    }
  };

  for await (const row of plays) {
    processed++;
    const user = String(row.user_id);
    const key = `${user}|${row.tossup_id}`;
    const seenBefore = seen.has(key);
    seen.add(key);

    const given = typeof row.givenAnswer === 'string' ? row.givenAnswer.trim() : '';
    const punctuationOnly = row.isCorrect && given !== '' && !hasAnswerContent(given);
    const isCorrect = !!row.isCorrect && !punctuationOnly;
    const loggedAnswers = row.recordedAt && new Date(row.recordedAt) >= GIVEN_ANSWER_LOGGED_SINCE;
    const selfGraded = isCorrect && given === '' && !!loggedAnswers;

    let reason = ppBlockReason({
      isCorrect,
      selfGraded,
      seenBefore,
      privateSet: row.privateSet === true,
      buzzpointIndex: row.buzzpointIndex,
      questionText: plainText(row.questionText)
    });
    const wrongBuzz = row.privateSet !== true && isWrongBuzz({ isCorrect, celerity: row.celerity });
    let buzz;
    let ppLoss;
    if (!reason || wrongBuzz) {
      const text = texts.get(String(row.tossup_id)) ?? plainText(row.questionText);
      const profile = usableProfile(profiles.get(String(row.tossup_id)), text) ?? defaultProfile(text);
      const buzzedAt = Math.floor((1 - (row.celerity || 0)) * text.length + 1e-6);
      buzz = buzzDifficulty(profile, buzzedAt, text.length);
      if (isBeforeFirstClue(profile, buzzedAt)) {
        if (!wrongBuzz) reason = 'before-clue';
        else if (!seenBefore) ppLoss = GUESS_LOSS;
      }
    }
    if (!latest.has(user)) latest.set(user, []);
    const buzzes = latest.get(user);
    if (!reason || wrongBuzz) {
      buzzes.unshift(isCorrect);
      buzzes.length = Math.min(buzzes.length, ACCURACY_WINDOW);
    }
    let pp = 0;
    let clueDifficulty;
    if (!reason) {
      const setDiff = row.set_id ? setDifficulty.get(String(row.set_id)) : undefined;
      clueDifficulty = Math.round(buzz.difficulty * 1000) / 1000;
      pp = computePP({ isCorrect: true, clueDifficulty: buzz.difficulty, speed: buzz.speed, accuracy: recentAccuracy(buzzes), difficulty: setDiff ?? row.difficulty, packetName: row.packetName, mods: row.mods });
    }
    const label = punctuationOnly ? 'punctuation-answer' : (reason ?? 'scored');
    reasons[label] = reasons[label] || { rows: 0, ppBefore: 0 };
    reasons[label].rows++;
    reasons[label].ppBefore += row.pp || 0;

    tally(before, user, row.pp || 0, row.ppLoss);
    tally(after, user, pp, ppLoss);

    const next = {
      pp,
      ...(clueDifficulty !== undefined ? { clueDifficulty } : {}),
      ...(ppLoss ? { ppLoss } : {}),
      replay: reason === 'replay',
      ...(isCorrect && reason ? { ppReason: reason } : {}),
      ...(selfGraded ? { selfGraded: true } : {}),
      ...(punctuationOnly ? { isCorrect: false, gradedIncorrect: true, pointValue: 0 } : {})
    };
    const unsetKeys = ['ppReason', 'selfGraded', 'clueDifficulty', 'ppLoss'].filter(k => row[k] !== undefined && next[k] === undefined);
    const differs = Object.entries(next).some(([k, v]) => (row[k] ?? (k === 'replay' ? false : undefined)) !== v) || unsetKeys.length;
    if (differs) {
      const old = {};
      for (const k of [...Object.keys(next), ...unsetKeys]) old[k] = row[k];
      changes.push({ _id: row._id, next, unsetKeys, old });
    }
  }

  console.log(`${processed} rows read, ${changes.length} would change\n`);
  console.log('rule                  rows     PP on those rows now');
  for (const [k, v] of Object.entries(reasons).sort()) {
    console.log(`  ${k.padEnd(20)}${String(v.rows).padStart(6)}  ${String(v.ppBefore).padStart(10)}`);
  }

  const totals = map => new Map([...map].map(([u, m]) => [u, totalPP(m.pps, m.correct, recentLosses(m.losses))]));
  const tb = totals(before);
  const ta = totals(after);
  const rank = t => new Map([...t].sort((a, b) => b[1] - a[1]).map(([u], i) => [u, i + 1]));
  const rb = rank(tb);
  const ra = rank(ta);
  const moves = [...tb.keys()].map(u => ({ u, b: tb.get(u), a: ta.get(u) ?? 0 }))
    .filter(x => x.b !== x.a)
    .sort((x, y) => (x.a - x.b) - (y.a - y.b));
  console.log('\nbiggest leaderboard changes (total PP, rank):');
  for (const x of moves.slice(0, 25)) {
    console.log(`  ${(usernames.get(x.u) ?? x.u).padEnd(26)} ${String(x.b).padStart(6)} → ${String(x.a).padStart(6)}   #${rb.get(x.u)} → #${ra.get(x.u)}`);
  }

  if (!APPLY) {
    console.log('\nDry run — nothing written. Re-run with --apply to write.');
    return;
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const undoFile = path.join(OUT_DIR, `recompute-pp-undo-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(undoFile, JSON.stringify(changes.map(c => {
    const set = {};
    const unset = [];
    for (const [k, v] of Object.entries(c.old)) {
      if (v === undefined) unset.push(k);
      else set[k] = v;
    }
    return { _id: String(c._id), set, unset };
  })));
  console.log(`\nundo file: ${undoFile}`);

  const ops = changes.map(c => ({
    updateOne: {
      filter: { _id: c._id },
      update: {
        $set: c.next,
        ...(c.unsetKeys.length ? { $unset: Object.fromEntries(c.unsetKeys.map(k => [k, ''])) } : {})
      }
    }
  }));
  for (let i = 0; i < ops.length; i += 500) {
    await tossupData.bulkWrite(ops.slice(i, i + 500), { ordered: false });
    process.stdout.write(`\r  ${Math.min(i + 500, ops.length)}/${ops.length}`);
  }
  console.log('\ndone.');
}

main()
  .catch(err => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => client.close());
