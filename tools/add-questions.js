// Turn tournament PDFs into question sets in the LOCAL database, in one go:
// Gemini OCR → Gemini parse and categorize → import → re-case answers.
//
//   npm run questions:add -- <pdf or folder of pdfs> [...]
//
// Each PDF's name gives the set: harvard_novice_2026.pdf (or "Harvard Novice
// 2026.pdf") becomes "Harvard Novice 2026", difficulty novice. The level must
// be novice, intermediate or advanced. A name that doesn't fit is guessed and
// you're asked to confirm it.
//
//   --dry-run          OCR and parse, but don't write to the database
//   --reparse          parse again even if a saved parse exists
//   --include-flagged  also import items that failed the verbatim checks
//   --max-cost N       cap on Gemini parse spending per set, in dollars (default 10)
//
// Steps already done are skipped on a rerun (OCR'd pages, saved parses), so a
// rerun after a failure costs only what's left. Sets whose name is already in
// the local or production database are skipped before anything is spent.
// Production is only read here; push with `npm run questions:push`.

import 'dotenv/config';

import { MongoClient } from 'mongodb';
import { spawnSync } from 'child_process';
import { createHash } from 'crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'fs';
import { basename, dirname, extname, join, resolve } from 'path';
import { createInterface } from 'readline/promises';
import { fileURLToPath } from 'url';
import { ensureLocalMongo, LOCAL_MONGO } from './local-mongo.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PARSER = resolve(ROOT, '../certamenquestionparser');
const TOURNAMENTS = join(PARSER, 'data/tournaments');
const PDF_DIR = join(TOURNAMENTS, 'pdf');
const ocrText = name => join(TOURNAMENTS, 'gemini-txt', `${name}.txt`);
const ocrFailed = name => join(TOURNAMENTS, 'gemini-ocr', name, 'failed.json');
const OCR_SCRIPT = join(PARSER, 'scripts/python/gemini_ocr_questions.py');
const IMPORTER = join(ROOT, 'jobs/report-reviewer/import-ocr-sets.mjs');
const RECASE = join(ROOT, 'jobs/report-reviewer/recase-answers.mjs');
const parseFile = name => join(ROOT, 'jobs/report-reviewer/out', `ocrparse_${name}.json`);

const NAME = /^[a-z0-9]+(?:_[a-z0-9]+)*_(novice|intermediate|advanced)_\d{4}$/;
const LEVELS = { novice: 'novice', nov: 'novice', intermediate: 'intermediate', inter: 'intermediate', int: 'intermediate', advanced: 'advanced', adv: 'advanced' };
const NOISE = new Set(['certamen', 'questions', 'question', 'packet', 'packets', 'set', 'tournament', 'level', 'division', 'div']);

// ---- Arguments ----------------------------------------------------------------

const opts = { dryRun: false, reparse: false, includeFlagged: false, maxCost: null };
const inputs = [];
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--dry-run') opts.dryRun = true;
  else if (a === '--reparse') opts.reparse = true;
  else if (a === '--include-flagged') opts.includeFlagged = true;
  else if (a === '--max-cost') opts.maxCost = argv[++i];
  else if (a.startsWith('--')) fail(`Unknown option ${a}`);
  else inputs.push(a);
}
if (!inputs.length) {
  console.log('usage: npm run questions:add -- <pdf or folder> [...] [--dry-run] [--reparse] [--include-flagged] [--max-cost N]');
  process.exit(1);
}

function fail (message) {
  console.error(`\n✗ ${message}`);
  process.exit(1);
}

// "harvard_novice_2026" → "Harvard Novice 2026" (same rule as import-ocr-sets.mjs)
function setName (name) {
  const [, school, level, year] = name.match(/^(.+)_(novice|intermediate|advanced)_(\d{4})$/);
  const title = s => s.split(/[-_]/).map(w => w[0].toUpperCase() + w.slice(1)).join(' ');
  return `${title(school)} ${title(level)} ${year}`;
}

// { name, sure }: sure when the file name already reads as school_level_year.
function guessName (file) {
  const tokens = basename(file, extname(file)).normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  // "Yale Certamen Novice 2026" reads as yale_novice_2026, like the existing sets.
  const plain = tokens.filter(t => !NOISE.has(t)).join('_');
  if (NAME.test(plain)) return { name: plain, sure: true };
  const levels = [...new Set(tokens.filter(t => LEVELS[t]).map(t => LEVELS[t]))];
  const years = tokens.filter(t => /^(19|20)\d\d$/.test(t));
  const school = tokens.filter(t => !LEVELS[t] && !years.includes(t) && !NOISE.has(t));
  if (levels.length === 1 && years.length === 1 && school.length) {
    return { name: [...school, levels[0], years[0]].join('_'), sure: false };
  }
  return { name: null, sure: false };
}

async function askName (rl, file, guess) {
  for (;;) {
    const answer = (await rl.question(`Name for "${basename(file)}" (school_level_year)${guess ? ` [${guess}]` : ''}: `))
      .trim().toLowerCase() || guess;
    if (answer && NAME.test(answer)) return answer;
    console.log('  Use school_level_year with level novice, intermediate or advanced, e.g. harvard_novice_2026.');
  }
}

// The scripts use Vertex AI; an API key in .env only makes the SDK print a warning.
const childEnv = { ...process.env };
delete childEnv.GEMINI_API_KEY;
delete childEnv.GOOGLE_API_KEY;

function run (cmd, args, cwd) {
  return spawnSync(cmd, args, { cwd, stdio: 'inherit', env: childEnv }).status === 0;
}

function pickPython () {
  for (const py of [join(PARSER, '.venv/bin/python'), 'python3']) {
    if (spawnSync(py, ['-c', 'import fitz, google.genai'], { stdio: 'ignore' }).status === 0) return py;
  }
  fail('No Python with PyMuPDF and google-genai found (pip install pymupdf google-genai).');
}

const sha = file => createHash('sha256').update(readFileSync(file)).digest('hex');

// ---- 1. Which PDFs, under which names ------------------------------------------

const pdfs = [];
for (const input of inputs) {
  const path = resolve(input);
  if (!existsSync(path)) fail(`${input} doesn't exist`);
  if (statSync(path).isDirectory()) {
    const found = readdirSync(path).filter(f => /\.pdf$/i.test(f)).sort().map(f => join(path, f));
    if (!found.length) fail(`no PDFs in ${input}`);
    pdfs.push(...found);
  } else if (/\.pdf$/i.test(path)) {
    pdfs.push(path);
  } else {
    fail(`${input} isn't a PDF`);
  }
}

const sets = [];
let rl = null;
try {
  for (const file of pdfs) {
    const guess = guessName(file);
    let name = guess.sure ? guess.name : null;
    if (!name) {
      if (!process.stdin.isTTY) {
        fail(`Can't tell the set from "${basename(file)}". Rename it ${guess.name ? `to ${guess.name}.pdf` : 'school_level_year.pdf, e.g. harvard_novice_2026.pdf'}.`);
      }
      rl ??= createInterface({ input: process.stdin, output: process.stdout });
      name = await askName(rl, file, guess.name);
    }
    if (sets.some(s => s.name === name)) fail(`two PDFs would both be ${name}`);
    sets.push({ file, name, title: setName(name) });
  }
} finally {
  rl?.close();
}

// ---- 2. Checks before anything is spent -------------------------------------------

const python = pickPython();
await ensureLocalMongo();

async function existingNames (uri, label) {
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 10000 });
  try {
    await client.connect();
    const found = await client.db('certamenreader').collection('sets')
      .find({ name: { $in: sets.map(s => s.title) } }, { projection: { name: 1 } }).toArray();
    return new Set(found.map(s => s.name));
  } catch (e) {
    if (label === 'local') throw e;
    console.warn(`(couldn't check production for existing sets: ${e.message}; the push checks again)`);
    return new Set();
  } finally {
    await client.close().catch(() => {});
  }
}

const inLocal = await existingNames(LOCAL_MONGO, 'local');
const inProd = process.env.MONGO_URI ? await existingNames(process.env.MONGO_URI, 'production') : new Set();
const todo = sets.filter(s => {
  const where = [inLocal.has(s.title) && 'your local database', inProd.has(s.title) && 'production'].filter(Boolean);
  if (where.length) console.log(`· ${s.title}: already in ${where.join(' and ')}, skipped`);
  return !where.length;
});
if (!todo.length) {
  console.log('\nNothing new to add.');
  process.exit(0);
}

mkdirSync(PDF_DIR, { recursive: true });
for (const s of todo) {
  const dest = join(PDF_DIR, `${s.name}.pdf`);
  if (resolve(s.file) === dest) continue;
  if (existsSync(dest)) {
    if (sha(dest) !== sha(s.file)) {
      fail(`A different ${s.name}.pdf is already in ${PDF_DIR}. If the new one replaces it, delete that file ` +
        `and the folder gemini-ocr/${s.name}, then run this again.`);
    }
    continue;
  }
  copyFileSync(s.file, dest);
}

console.log(`\nAdding ${todo.length} set${todo.length === 1 ? '' : 's'}: ${todo.map(s => s.title).join(', ')}`);

// ---- 3. OCR (pages already transcribed are skipped) ------------------------------

console.log('\n== 1/4 Reading the PDFs with Gemini ==');
for (const s of todo.filter(s => existsSync(ocrText(s.name)))) console.log(`${s.name}: already transcribed`);
for (let pass = 1; pass <= 3; pass++) {
  const missing = todo.filter(s => !existsSync(ocrText(s.name)));
  if (!missing.length) break;
  if (pass > 1) console.log(`Retrying pages that failed (try ${pass} of 3)…`);
  run(python, [OCR_SCRIPT, ...missing.map(s => s.name)], PARSER);
}
const failed = [];
let ready = todo.filter(s => {
  if (existsSync(ocrText(s.name))) return true;
  const pages = existsSync(ocrFailed(s.name)) ? Object.keys(JSON.parse(readFileSync(ocrFailed(s.name), 'utf8'))) : [];
  failed.push(`${s.title}: OCR failed${pages.length ? ` on page${pages.length === 1 ? '' : 's'} ${pages.join(', ')}` : ''}`);
  return false;
});

// ---- 4. Parse and categorize (a saved parse is reused unless the text is newer) ----

console.log('\n== 2/4 Splitting into tossups and boni ==');
ready = ready.filter(s => {
  const saved = parseFile(s.name);
  if (!opts.reparse && existsSync(saved) && statSync(saved).mtimeMs >= statSync(ocrText(s.name)).mtimeMs) {
    console.log(`${s.name}: using the saved parse`);
    return true;
  }
  const args = [IMPORTER, '--parse', s.name, ...(opts.maxCost ? ['--max-cost', opts.maxCost] : [])];
  if (run(process.execPath, args, ROOT)) return true;
  failed.push(`${s.title}: parsing failed`);
  return false;
});

// ---- 5. Import into the local database ----------------------------------------------

console.log(`\n== 3/4 ${opts.dryRun ? 'Checking the import (dry run)' : 'Importing into your local database'} ==`);
if (ready.length) {
  const args = [IMPORTER, '--import', ...ready.map(s => s.name),
    ...(opts.dryRun ? [] : ['--write']), ...(opts.includeFlagged ? ['--include-flagged'] : [])];
  if (!run(process.execPath, args, ROOT)) fail('The import failed (nothing after the error was written).');
}

// ---- 6. Natural capitalization for the printed answers (SALVĒ → Salvē) ---------------

if (ready.length && !opts.dryRun) {
  console.log('\n== 4/4 Re-casing answers printed in capitals ==');
  const client = await MongoClient.connect(LOCAL_MONGO);
  const batches = await client.db('certamenreader').collection('sets')
    .distinct('ocrImport.batchId', { name: { $in: ready.map(s => s.title) } });
  await client.close();
  for (const batch of batches) {
    if (!run(process.execPath, [RECASE, '--run', '--write', '--batch', batch], ROOT)) {
      console.warn(`(re-casing failed, so answers stay in capitals; retry with: node jobs/report-reviewer/recase-answers.mjs --run --write --batch ${batch})`);
    }
  }
}

// ---- Summary ------------------------------------------------------------------------

const flagged = ready.map(s => {
  const plan = JSON.parse(readFileSync(parseFile(s.name), 'utf8'));
  return { s, n: plan.rounds.reduce((n, r) => n + r.flags.length, 0) };
}).filter(f => f.n);

console.log('');
if (failed.length) console.log(`Not added:\n  ${failed.join('\n  ')}\n`);
if (flagged.length && !opts.includeFlagged) {
  console.log('Some questions failed the check against the PDF text and were left out. To see them:');
  for (const { s, n } of flagged) console.log(`  node jobs/report-reviewer/import-ocr-sets.mjs --show ${s.name} --flagged   (${n})`);
  console.log('');
}
if (!ready.length) fail('No sets were added.');
if (opts.dryRun) {
  console.log('Dry run: nothing was written. Run again without --dry-run to import (the OCR and parse are saved).');
} else {
  console.log(`Added to your LOCAL database: ${ready.map(s => s.title).join(', ')}`);
  console.log('Production is unchanged. Check them locally (npm run start:in), then push with:\n  npm run questions:push');
}
