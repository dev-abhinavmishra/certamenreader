// Grade audit: measure regular-mode grading accuracy on real bank answers.
//
// Reads real tossups and bonus parts from data/nsb-sample-packets.json.gz,
// generates realistic typed answers from each official answerline, and grades
// them with lib/answer-checker.js. Nothing here runs in the app.
//
// Usage:
//   node scripts/grade-audit.js
//   node scripts/grade-audit.js --per-category=300 --seed=7
//   node scripts/grade-audit.js --json=/tmp/audit.json
//   node scripts/grade-audit.js --verbose
//
// npm run grade:audit

import zlib from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { distance } from 'damerau-levenshtein-js';
import numberToWords from 'number-to-words';
import checkAnswer, { parseAnswerline, numericValue, wordsToNumber } from '../lib/answer-checker.js';

const { toWords } = numberToWords;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'data/nsb-sample-packets.json.gz');

// ── Options ─────────────────────────────────────────────────────────────────

const args = Object.fromEntries(process.argv.slice(2)
  .filter(a => a.startsWith('--'))
  .map(a => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v === undefined ? true : v];
  }));
const PER_CATEGORY = Number(args['per-category'] || 250);
const SEED = Number(args.seed || 20261227);
const JSON_OUT = typeof args.json === 'string' ? args.json : null;
const VERBOSE = Boolean(args.verbose);
const MAX_SHOWN = Number(args.show || 6);

// Small deterministic PRNG (mulberry32), so runs are repeatable.
function rng (seed) {
  let a = seed >>> 0;
  return () => {
    a += 0x6D2B79F5;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const random = rng(SEED);
function shuffle (list) {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// ── Load real bank items ────────────────────────────────────────────────────

const bank = JSON.parse(zlib.gunzipSync(fs.readFileSync(DATA)));

function collectItems () {
  const items = [];
  for (const set of bank.sets || []) {
    for (const packet of set.packets || []) {
      const year = set.year ?? packet.year ?? '';
      const add = (raw, kind) => {
        if (!raw || !raw.a || raw.t === 'multiple-choice') return;
        items.push({
          id: `${set.key || set.name || ''}#${packet.number ?? ''}:${kind}:${raw.n ?? ''}:${raw.tn ?? ''}`,
          answerline: String(raw.a).trim(),
          question: raw.q || '',
          category: raw.c || set.division || 'Unknown',
          year,
          kind
        });
      };
      for (const t of packet.tossups || []) add(t, 'tossup');
      for (const b of packet.bonuses || []) add(b, 'bonus');
    }
  }
  return items;
}

const allItems = collectItems();
const byCategory = new Map();
for (const item of allItems) {
  if (!byCategory.has(item.category)) byCategory.set(item.category, []);
  byCategory.get(item.category).push(item);
}
const sampled = [];
for (const category of [...byCategory.keys()].sort()) {
  const pool = shuffle(byCategory.get(category));
  sampled.push(...pool.slice(0, PER_CATEGORY));
}
// Pool of other answers per category, used to build wrong-name cases.
const answerPool = new Map();
for (const [category, list] of byCategory) {
  const mains = [];
  const seen = new Set();
  for (const item of list) {
    const main = parseAnswerline(item.answerline).main;
    const key = normKey(main);
    if (!key || seen.has(key) || numericValue(main) !== null || wordsToNumber(main) !== null) continue;
    seen.add(key);
    mains.push(main);
  }
  answerPool.set(category, mains);
}

// ── Helpers ─────────────────────────────────────────────────────────────────

function normKey (s) {
  return String(s ?? '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}
function keyNoSpace (s) {
  return normKey(s).replace(/ /g, '');
}
function words (s) {
  return normKey(s).split(' ').filter(Boolean);
}
function isAlphaPhrase (s, maxWords = 5) {
  const w = words(s);
  return w.length >= 1 && w.length <= maxWords && /^[a-z][a-z\s'-]*$/i.test(s.trim());
}
function numOf (s) {
  const v = numericValue(s);
  if (v !== null) return v;
  return wordsToNumber(String(s ?? '').trim().toLowerCase());
}
function levenshtein (a, b) {
  if (!a || !b) return Math.max(keyNoSpace(a).length, keyNoSpace(b).length);
  try { return distance(keyNoSpace(a), keyNoSpace(b)); } catch { return 99; }
}
function typed (given) {
  return { answerline: '', given };
}

// Split on a top-level separator word, ignoring text inside parentheses.
// "Red Dwarfs (they can live ... or so)" is one answer, not two.
function splitTopLevel (text, word) {
  const re = new RegExp(`\\s+${word}\\s+`, 'gi');
  const out = [];
  let depth = 0;
  let start = 0;
  let i = 0;
  const s = String(text ?? '');
  while (i < s.length) {
    const ch = s[i];
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    if (depth === 0) {
      re.lastIndex = i;
      const m = re.exec(s);
      if (m && m.index === i) {
        out.push(s.slice(start, i));
        i += m[0].length;
        start = i;
        continue;
      }
    }
    i++;
  }
  out.push(s.slice(start));
  return out.map(p => p.trim()).filter(Boolean);
}

function officialTexts (parsed, rawMain) {
  const out = [];
  const push = v => { if (v && !out.some(x => normKey(x) === normKey(v))) out.push(v); };
  push(rawMain ?? parsed.main);
  push(parsed.main);
  for (const alt of parsed.alternates) push(alt);
  for (const part of splitTopLevel(rawMain ?? parsed.main, 'OR')) push(part);
  const raw = String(rawMain ?? parsed.main);
  if (/\s+\/\s+/.test(raw) && !/[()`(),]/.test(raw)) raw.split(/\s+\/\s+/).forEach(push);
  return out;
}
function matchesAnyOfficial (parsed, rawMain, given) {
  return officialTexts(parsed, rawMain).some(text => normKey(text) === normKey(given) || keyNoSpace(text) === keyNoSpace(given));
}
// A candidate is usable as an official "main" only when it is a plain,
// directive-free answer. Raw main preserves lists and OR forms for generation.
function rawMainOf (item) {
  return parseAnswerline(item.answerline).main;
}

// ── Opposite pairs ──────────────────────────────────────────────────────────

const OPPOSITE_LIST = [
  ['increase', 'decrease'], ['rise', 'fall'], ['grow', 'shrink'], ['drop', 'rise'],
  ['higher', 'lower'], ['high', 'low'], ['highest', 'lowest'],
  ['inner', 'outer'], ['internal', 'external'], ['interior', 'exterior'],
  ['anode', 'cathode'], ['oxidation', 'reduction'], ['oxidized', 'reduced'],
  ['oxidize', 'reduce'], ['oxidizing', 'reducing'],
  ['positive', 'negative'], ['positively', 'negatively'],
  ['north', 'south'], ['east', 'west'], ['northern', 'southern'], ['eastern', 'western'],
  ['acid', 'base'], ['acidic', 'basic'],
  ['stronger', 'weaker'], ['strongest', 'weakest'], ['faster', 'slower'],
  ['hotter', 'colder'], ['warmer', 'cooler'], ['larger', 'smaller'],
  ['primary', 'secondary'], ['first', 'last'], ['maximum', 'minimum'], ['max', 'min'],
  ['endothermic', 'exothermic'], ['absorb', 'release'], ['gains', 'loses'], ['gain', 'lose'],
  ['gained', 'lost'], ['attractive', 'repulsive'], ['attraction', 'repulsion'],
  ['attract', 'repel'], ['clockwise', 'counterclockwise'],
  ['direct', 'inverse'], ['parallel', 'series'],
  ['mitosis', 'meiosis'], ['photosynthesis', 'respiration'],
  ['reactant', 'product'], ['reactants', 'products'],
  ['ionic', 'covalent'], ['solid', 'liquid'], ['input', 'output'],
  ['before', 'after'], ['vertical', 'horizontal'], ['convex', 'concave'],
  ['transverse', 'longitudinal'], ['alpha', 'beta'], ['proton', 'neutron'],
  ['cations', 'anions'], ['cation', 'anion'], ['diatomic', 'triatomic']
];
function buildOpposites () {
  const map = new Map();
  const link = (a, b) => { if (!map.has(a)) map.set(a, b); };
  for (const [a, b] of OPPOSITE_LIST) {
    link(a, b);
    link(b, a);
    if (!a.endsWith('s')) { link(a + 's', b + 's'); link(b + 's', a + 's'); }
    if (!a.endsWith('ing')) { link(a + 'ing', b + 'ing'); link(b + 'ing', a + 'ing'); }
    if (!a.endsWith('ed')) { link(a + 'ed', b + 'ed'); link(b + 'ed', a + 'ed'); }
  }
  return map;
}
const OPPOSITES = buildOpposites();

// Simple science verbs, used to generate tense/form variants.
const VERB_BASES = [
  'increase', 'decrease', 'rise', 'fall', 'grow', 'drop', 'stay', 'remain',
  'double', 'triple', 'halve', 'expand', 'contract', 'rotate', 'move', 'change',
  'become', 'appear', 'disappear', 'dissolve', 'melt', 'freeze', 'boil',
  'evaporate', 'condense', 'sink', 'float', 'attract', 'repel', 'accelerate',
  'slow', 'stop', 'start', 'equal', 'vary', 'depend', 'occur', 'happen', 'flow',
  'travel', 'spread', 'bounce', 'reflect', 'refract', 'absorb', 'emit', 'react',
  'form', 'break', 'combine', 'separate', 'mix', 'burn', 'oxidize', 'reduce',
  'gain', 'lose', 'release', 'produce', 'consume', 'continue', 'shift', 'turn',
  'bend', 'stretch', 'compress', 'heat', 'cool', 'warm', 'solidify', 'liquefy',
  'vaporize', 'sublimate', 'precipitate', 'polarize', 'ionize', 'dissociate',
  'inhibit', 'activate', 'stimulate', 'regulate', 'transport', 'convert',
  'transfer', 'store', 'generate', 'create', 'destroy', 'cancel', 'divide',
  'multiply', 'approach', 'reach', 'exceed', 'peak', 'begin', 'end', 'finish',
  'complete', 'open', 'close', 'raise', 'lower', 'lift', 'push', 'pull', 'spin',
  'roll', 'slide', 'climb', 'descend', 'ascend', 'decrease', 'increase'
];
function thirdPerson (base) {
  if (/(s|x|z|ch|sh|o)$/.test(base)) return base + 'es';
  if (/[^aeiou]y$/.test(base)) return base.slice(0, -1) + 'ies';
  return base + 's';
}
function gerund (base) {
  if (base === 'die' || base === 'lie') return base + 'ing';
  if (/[^aeiou]e$/.test(base) && !/ee$/.test(base)) return base.slice(0, -1) + 'ing';
  return base + 'ing';
}
function pastTense (base) {
  if (/e$/.test(base)) return base + 'd';
  if (/[^aeiou]y$/.test(base)) return base.slice(0, -1) + 'ied';
  return base + 'ed';
}
function buildVerbForms () {
  const formsByBase = new Map();
  const baseByForm = new Map();
  for (const base of VERB_BASES) {
    const forms = [...new Set([base, thirdPerson(base), gerund(base), pastTense(base)])];
    formsByBase.set(base, forms);
    for (const form of forms) if (!baseByForm.has(form)) baseByForm.set(form, base);
  }
  return { formsByBase, baseByForm };
}
const VERBS = buildVerbForms();

// ── List splitting for case generation ──────────────────────────────────────

function splitList (text) {
  // Thousands commas ("18,000") are part of a number, not a list separator.
  const base = String(text ?? '').replace(/[.!?]+$/g, '').replace(/(\d),(?=\d{3}\b)/g, '$1').trim();
  if (!/[,;&]|\band\b/i.test(base)) return null;
  // Skip list-shaped text where symbols carry meaning (formulas, bonds,
  // numbered sub-answers, coordinate pairs).
  if (/[()[\]≡`−–→←↑↓±·×÷√π°½¼¾⅓⅔⅛⅜⅝⅞]|\bOR\b/i.test(base)) return null;
  const parts = base.replace(/&/g, ' and ').split(/\s*(?:,|;|\band\b)\s*/i)
    .map(p => p.replace(/[^a-z0-9\s.=+\-]/gi, ' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  // Drop a trailing "and" duplicate, keep short lists only.
  if (parts.length < 2 || parts.length > 4) return null;
  if (parts.some(p => words(p).length > 4)) return null;
  return parts;
}
function joinList (items, sep) {
  return items.join(sep);
}

// ── Case generation ─────────────────────────────────────────────────────────

// Each case: { category: 'should-pass'|'should-fail', kind, mode: 'regular'|'both',
//              item, given }
function generateCases (item) {
  const cases = [];
  const rawMain = rawMainOf(item);
  const parsed = parseAnswerline(item.answerline);
  if (!rawMain && !parsed.main) return cases;
  const main = parsed.main || rawMain;
  const official = officialTexts(parsed, rawMain);
  let perItemBudget = 0;
  const listEqualsOfficial = given => official.some(o => {
    if (normKey(o) === normKey(given) || keyNoSpace(o) === keyNoSpace(given)) return true;
    const a = splitList(o);
    const b = splitList(given);
    return a && b && a.length === b.length && a.every((item, i) => normKey(item) === normKey(b[i]));
  });
  const nearOfficial = given => /[a-z]/i.test(given) && official.some(o => levenshtein(o, given) <= 1);
  const add = (category, kind, given, mode = 'regular') => {
    if (given === undefined || given === null) return;
    if (category === 'should-fail') {
      // Do not build a wrong-answer case that is actually a correct one-letter
      // typo of an official form, or a list in the order an official form allows.
      if ((kind === 'word-order' || kind === 'subject-alone' || kind === 'list-order') &&
        (nearOfficial(given) || listEqualsOfficial(given))) return;
    }
    if (category === 'should-pass' && mode === 'regular') {
      if (perItemBudget > 14) return;
      perItemBudget++;
    }
    cases.push({ category, kind, mode, item, given: String(given) });
  };
  const isLegit = g => matchesAnyOfficial(parsed, rawMain, g);

  // ── Official forms: must pass in both modes ──
  add('should-pass', 'official-main', main, 'both');
  if (rawMain && normKey(rawMain) !== normKey(main)) add('should-pass', 'official-main', rawMain, 'both');
  for (const part of splitTopLevel(parsed.main, 'OR')) {
    if (part.trim() && part.trim() !== parsed.main.trim()) add('should-pass', 'official-or', part.trim(), 'both');
  }
  for (const alt of parsed.alternates) add('should-pass', 'also-accept', alt, 'both');
  // Slash alternatives are regular-mode only. Only spaced slashes separate
  // answers; fractions, formulas and parenthetical math stay whole.
  if (/\s+\/\s+/.test(main) && !/[()`(),]|\bOR\b/i.test(main)) {
    for (const part of main.split(/\s+\/\s+/)) {
      if (part.trim() && normKey(part) !== normKey(main)) add('should-pass', 'slash-alternate', part.trim(), 'regular');
    }
  }

  const hasDirective = parsed.alternates.length > 0 || parsed.rejects.length > 0 || parsed.prompts.length > 0;
  const numeric = numOf(main);
  const numericPlain = numeric !== null && (/\d/.test(main) ||
    (words(main).length <= 3 && wordsToNumber(words(main).join(' ')) !== null));
  const alphaPlain = isAlphaPhrase(main, 6);
  const mainWords = words(main);

  // ── SHOULD PASS: filler wording at the front ──
  if (alphaPlain && !/^(the|a|an)\b/i.test(main.trim())) {
    add('should-pass', 'filler', `the ${main}`);
    add('should-pass', 'filler', `it is ${main}`);
    if (mainWords.length >= 2) add('should-pass', 'filler', `this is ${main}`);
  }
  if (alphaPlain && /^(the|a|an)\b/i.test(main.trim()) && mainWords.length >= 2) {
    add('should-pass', 'leading-article-strip', main.replace(/^(the|a|an)\s+/i, ''));
  }
  if (alphaPlain && mainWords.length <= 4) {
    add('should-pass', 'name-phrasing', `it is called ${main}`);
    add('should-pass', 'name-phrasing', `called ${main}`);
  }
  const plainForPunctuation = /^[A-Za-z0-9][A-Za-z0-9\s,'-]*$/.test(main);
  if (plainForPunctuation) add('should-pass', 'punctuation', `${main}.`);
  if (/^[\x20-\x7E]+$/.test(main) && !/[\[\]]/.test(main)) add('should-pass', 'punctuation', String(main).toUpperCase());

  // ── SHOULD PASS: lists and separators ──
  const list = splitList(main);

  // ── SHOULD PASS: verb tense / form changes ──
  const lastWord = mainWords[mainWords.length - 1];
  const verbBase = VERBS.baseByForm.get(lastWord);
  // Only treat the last word as a verb when it is inflected ("pH increases",
  // "the angle decreases") or the phrase clearly has a subject ("it will X").
  // A noun phrase like "Doppler shift" or "Longshore transport" is not a verb.
  const subjectLike = ['it', 'they', 'this', 'that', 'the'].includes(mainWords[0]);
  const verbEligible = Boolean(verbBase) && (lastWord !== verbBase || subjectLike || /\bwill\b/i.test(main));
  if (verbEligible && !list && !/[;,]/.test(main)) {
    const prefix = mainWords.slice(0, -1).join(' ');
    const forms = VERBS.formsByBase.get(verbBase).filter(f => f !== lastWord);
    for (const form of forms.slice(0, 3)) {
      add('should-pass', 'verb-form', prefix ? `${prefix} ${form}` : form);
    }
    add('should-pass', 'aux-will', prefix ? `${prefix} will ${verbBase}` : `will ${verbBase}`);
    if (mainWords.length >= 2) add('should-pass', 'final-phrase', verbBase);
  }
  if (/\bwill\b/i.test(main) && !list) {
    const withoutWill = main.replace(/\bwill\s+/i, '');
    add('should-pass', 'aux-will', withoutWill);
  }

  if (list && list.length >= 2 && list.length <= 4) {
    const separators = [', ', '; ', ' & ', ' and ', ','];
    for (const sep of separators) {
      const variant = joinList(list, sep);
      if (!isLegit(variant)) add('should-pass', 'list-separator', variant);
    }
  }

  // ── SHOULD PASS: numbers as words / digits, unit formats ──
  const mainTrim = String(main).trim();
  if (numeric !== null) {
    // Whole number answer: words and plain digits.
    if (/^-?\d+$/.test(mainTrim) && Math.abs(numeric) <= 1000) {
      add('should-pass', 'number-word', toWords(numeric));
    }
    if (/^-?\d{1,3}(,\d{3})+$/.test(mainTrim)) {
      add('should-pass', 'number-format', mainTrim.replace(/,/g, ''));
    }
    if (Number.isInteger(numeric) && /^[+-]?\d+$/.test(mainTrim)) {
      add('should-pass', 'decimal-format', `${numeric}.0`);
    }
    // Number words in the official answer -> digits (short spoken numbers only).
    if (numericPlain && !/\d/.test(mainTrim) && mainWords.length <= 3 &&
      wordsToNumber(mainWords.join(' ').toLowerCase()) !== null) {
      add('should-pass', 'number-word', String(numeric));
    }
    // Percent written the other way.
    if (/%/.test(mainTrim)) {
      add('should-pass', 'unit-format', mainTrim.replace(/%/g, ' percent'));
      add('should-pass', 'unit-format', mainTrim.replace(/%/g, ''));
    }
    if (/\bpercent\b/i.test(mainTrim)) {
      add('should-pass', 'unit-format', mainTrim.replace(/\bpercent\b/i, '%'));
    }
    // Degrees sign vs word.
    if (/\bdegrees?\b/i.test(mainTrim)) {
      add('should-pass', 'unit-format', mainTrim.replace(/\bdegrees?\b/i, '°'));
    }
    if (/°/.test(mainTrim)) {
      add('should-pass', 'unit-format', mainTrim.replace(/°/g, ' degrees'));
    }
    // Scientific notation both ways.
    const sci = mainTrim.match(/^([+-]?\d+(?:\.\d+)?)\s*(?:×|x|\*)\s*10\s*\^\s*([+-]?\d+)\s*(.*)$/i);
    if (sci) {
      add('should-pass', 'unit-format', `${Number(`${sci[1]}e${sci[2]}`)}${sci[3] ? ' ' + sci[3] : ''}`);
    } else if (/^[+-]?\d+(?:\.\d+)?$/.test(mainTrim) && Math.abs(numeric) >= 1000) {
      const [mantissa, exp] = numeric.toExponential().split('e');
      add('should-pass', 'unit-format', `${mantissa} × 10^${Number(exp)}`);
    }
    // Drop a trailing unit or write it out as a word.
    const unitMatch = mainTrim.match(/^([+-]?\d+(?:\.\d+)?)\s+([A-Za-z][A-Za-z/ ]*)$/);
    if (unitMatch && !/%/.test(mainTrim)) {
      add('should-pass', 'unit-format', unitMatch[1]);
      const unit = unitMatch[2].trim();
      if (unit === 'N') add('should-pass', 'unit-format', `${unitMatch[1]} newtons`);
      if (unit === 'J') add('should-pass', 'unit-format', `${unitMatch[1]} joules`);
      if (unit === 'm/s') add('should-pass', 'unit-format', `${unitMatch[1]} meters per second`);
    }
  }

  // ── SHOULD PASS: formulas with script digits ──
  const formula = mainTrim.match(/^(?=.*\d)(?=.*[A-Z])[A-Za-z0-9()]+$/);
  if (formula) {
    const sub = mainTrim.replace(/\d/g, d => '₀₁₂₃₄₅₆₇₈₉'[Number(d)]);
    if (sub !== mainTrim) add('should-pass', 'formula-script', sub);
  }
  if (/[₀₁₂₃₄₅₆₇₈₉]/.test(mainTrim)) {
    add('should-pass', 'formula-script', mainTrim.replace(/[₀₁₂₃₄₅₆₇₈₉]/g, ch => '₀₁₂₃₄₅₆₇₈₉'.indexOf(ch)));
  }

  // ── SHOULD PASS: hyphen / spacing / plural ──
  if (/[A-Za-z]-[A-Za-z]/.test(mainTrim)) {
    add('should-pass', 'hyphen-space', mainTrim.replace(/-/g, ' '));
  }
  if (alphaPlain) {
    const last = mainWords[mainWords.length - 1];
    const prefix = mainWords.slice(0, -1).join(' ');
    let variant = null;
    if (last.length >= 4 && /[^aeiou]ies$/.test(last)) variant = last.slice(0, -3) + 'y';
    else if (last.length >= 5 && /(sses|xes|zes|ches|shes)$/.test(last)) variant = last.slice(0, -2);
    else if (last.length >= 4 && /ses$/.test(last)) variant = last.slice(0, -1);
    else if (last.length >= 4 && /[^s]s$/.test(last) && !/(ss|us|is)$/.test(last)) variant = last.slice(0, -1);
    else if (last.length >= 3 && /[^s]$/.test(last) && !/(ss|us|is)$/.test(last) && !VERBS.baseByForm.has(last)) variant = last + 's';
    if (variant && variant !== last) {
      add('should-pass', 'plural-singular', prefix ? `${prefix} ${variant}` : variant);
    }
  }

  // ── SHOULD PASS: one-letter typo ──
  const typoSource = alphaPlain ? mainTrim : null;
  if (typoSource) {
    const parts = typoSource.split(/\s+/);
    let idx = -1;
    for (let i = 0; i < parts.length; i++) {
      if (/^[A-Za-z]{5,}$/.test(parts[i]) && (idx === -1 || parts[i].length > parts[idx].length)) idx = i;
    }
    if (idx !== -1) {
      const w = parts[idx];
      // Transpose two middle letters: always a one-edit difference.
      const mid = Math.floor(w.length / 2);
      const swapped = w.slice(0, mid - 1) + w[mid] + w[mid - 1] + w.slice(mid + 1);
      if (swapped !== w) {
        const variant = [...parts.slice(0, idx), swapped, ...parts.slice(idx + 1)].join(' ');
        add('should-pass', 'typo', variant);
      }
    }
  }

  // ── SHOULD FAIL: opposites ──
  // Skip numeric answers: units are optional, so "20 m/s north" and
  // "20 m/s south" share the same number by rule A-2h.
  if (numericValue(main) === null) {
    for (let i = 0; i < mainWords.length; i++) {
      const w = mainWords[i];
      const opp = OPPOSITES.get(w);
      if (!opp || mainWords.includes(opp)) continue;
      const re = new RegExp(`\\b${w}\\b`, 'i');
      if (!re.test(main)) continue;
      const variant = main.replace(re, opp);
      if (isLegit(variant) || normKey(variant) === normKey(main)) continue;
      add('should-fail', 'opposite', variant);
      break; // one per answerline is enough
    }
  }

  // ── SHOULD FAIL: wrong number ──
  if (numericPlain && numeric !== null && numeric !== undefined) {
    let wrong;
    if (Number.isInteger(numeric)) {
      wrong = numeric >= 0 ? numeric + 1 : numeric - 1;
      if (numeric === 0) wrong = 1;
      if (numeric > 5) wrong = numeric - 1;
    } else {
      wrong = Number((numeric + (numeric >= 1 ? 1 : Math.max(0.1, Math.abs(numeric)))).toPrecision(6));
    }
    if (wrong !== numeric) {
      const suffix = mainTrim.match(/^[+-]?\d*(?:\.\d+)?\s*(.*)$/);
      const tail = suffix ? suffix[1] : '';
      const given = `${wrong}${tail ? (/^[%°]/.test(tail) ? '' : ' ') + tail.trim() : ''}`;
      if (numericValue(given) !== numeric && !isLegit(given)) add('should-fail', 'wrong-number', given);
    }
  }

  // ── SHOULD FAIL: wrong name / element ──
  if (alphaPlain && !hasDirective && mainWords.length >= 1) {
    const pool = answerPool.get(item.category) || [];
    const candidates = pool.filter(other => {
      if (normKey(other) === normKey(main) || isLegit(other)) return false;
      if (numericValue(other) !== null || words(other).length > 3) return false;
      return levenshtein(other, main) >= 2 && official.every(o => levenshtein(other, o) >= 2);
    });
    if (candidates.length > 0) {
      const pick = candidates[Math.floor(random() * candidates.length)];
      add('should-fail', 'wrong-name', pick);
    }
  }

  // ── SHOULD FAIL: reversed ordered list ──
  if (list && list.length >= 2 && parsed.anyOrder !== true) {
    const reversedList = list.slice().reverse();
    const reversed = reversedList.join(', ');
    const sameItems = reversedList.every((item, i) => normKey(item) === normKey(list[i]));
    if (!sameItems && normKey(reversed) !== normKey(main) && !isLegit(reversed)) {
      add('should-fail', 'list-order', reversed);
    }
  }

  // ── SHOULD FAIL: subject or first word alone ──
  // Skip when the first word is itself a one-letter typo or prefix of an
  // official form; that case belongs to the typo rule, not to truncation.
  if (alphaPlain && mainWords.length >= 2 && mainWords.length <= 5) {
    const first = mainWords[0];
    // Skip when the first word is itself an official form (OR list, slash
    // alternate, ALSO ACCEPT) or a one-letter typo of one.
    if (first.length >= 2 && !nearOfficial(first) && !listEqualsOfficial(first)) {
      add('should-fail', 'subject-alone', first);
    }
  }

  // ── SHOULD FAIL: extra wrong item or word ──
  if (list && list.length >= 2) {
    const pool = answerPool.get(item.category) || [];
    const extra = pool.find(other => words(other).length === 1 && /^[a-z]+$/i.test(other) &&
      !list.some(it => normKey(it) === normKey(other)) && !mainWords.includes(normKey(other)));
    const wrongItem = extra || (list.every(it => numericValue(it) !== null) ? String(Math.max(...list.map(it => Number(numericValue(it)))) + 7) : 'banana');
    const variant = `${main}, ${wrongItem}`;
    if (!isLegit(variant)) add('should-fail', 'extra-wrong-item', variant);
  }
  if (alphaPlain && mainWords.length <= 4) {
    const pool = answerPool.get(item.category) || [];
    const extra = pool.find(other => words(other).length === 1 && /^[a-z]{4,}$/i.test(other) &&
      !mainWords.includes(normKey(other)) && !isLegit(`${main} ${other}`));
    if (extra) add('should-fail', 'extra-wrong-word', `${main} ${extra}`);
  }

  // ── SHOULD FAIL: negation flipped ──
  if (alphaPlain || numeric !== null) {
    add('should-fail', 'negation', `not ${main}`);
    add('should-fail', 'negation', `no ${main}`);
    if (verbBase) {
      const prefix = mainWords.slice(0, -1).join(' ');
      add('should-fail', 'negation', prefix ? `${prefix} does not ${verbBase}` : `does not ${verbBase}`);
    }
  }

  // ── SHOULD FAIL: changed word order ──
  if (alphaPlain && mainWords.length >= 2 && mainWords.length <= 3 && !list) {
    const reversed = mainWords.slice().reverse().join(' ');
    if (normKey(reversed) !== normKey(main) && !isLegit(reversed)) {
      add('should-fail', 'word-order', reversed);
    }
  }

  // ── SHOULD FAIL: empty and garbage input ──
  add('should-fail', 'empty', '');
  add('should-fail', 'empty', '   ');
  add('should-fail', 'garbage', 'asdfgh');
  add('should-fail', 'garbage', 'banana');
  add('should-fail', 'garbage', `I don't know`);
  if (numeric === null) add('should-fail', 'garbage', '42');
  const shortEnough = mainWords.length >= 2 || main.trim().length >= 4;
  if (shortEnough) {
    for (const given of ['x', 'a', 'the', 'it', 'of']) {
      if (normKey(given) !== normKey(main)) add('should-fail', 'one-letter-stopword', given);
    }
  }

  // Deduplicate identical (kind, given) pairs per item.
  const seen = new Set();
  return cases.filter(c => {
    const k = `${c.mode}|${c.category}|${c.kind}|${normKey(c.given)}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// ── Run audit ───────────────────────────────────────────────────────────────

const results = [];
for (const item of sampled) {
  for (const c of generateCases(item)) {
    const mode = c.mode === 'both' ? 'strict' : 'regular';
    const gradingMode = mode === 'strict' ? 'strict' : 'regular';
    const res = checkAnswer(c.item.answerline, c.given, {
      category: c.item.category,
      question: c.item.question,
      gradingMode
    });
    const accepted = res.directive === 'accept';
    results.push({
      category: c.category,
      kind: c.kind,
      mode,
      answerline: c.item.answerline,
      given: c.given,
      itemId: c.item.id,
      subject: c.item.category,
      year: c.item.year,
      accepted,
      directive: res.directive
    });
    // Official self and ALSO ACCEPT must pass in BOTH modes.
    if (c.mode === 'both') {
      const strictRes = checkAnswer(c.item.answerline, c.given, {
        category: c.item.category,
        question: c.item.question,
        gradingMode: 'strict'
      });
      results.push({
        category: 'should-pass',
        kind: `strict:${c.kind}`,
        mode: 'strict',
        answerline: c.item.answerline,
        given: c.given,
        itemId: c.item.id,
        subject: c.item.category,
        year: c.item.year,
        accepted: strictRes.directive === 'accept',
        directive: strictRes.directive
      });
    }
  }
}

function summarize (list, category, kindFilter) {
  const rows = new Map();
  for (const r of list) {
    if (r.category !== category) continue;
    if (kindFilter && !kindFilter(r)) continue;
    if (!rows.has(r.kind)) rows.set(r.kind, { kind: r.kind, total: 0, accepted: 0, failures: [] });
    const row = rows.get(r.kind);
    row.total++;
    if (r.accepted) row.accepted++;
    const bad = category === 'should-pass' ? !r.accepted : r.accepted;
    if (bad && row.failures.length < 40) {
      row.failures.push({ answerline: r.answerline, given: r.given, subject: r.subject, year: r.year, mode: r.mode });
    }
  }
  return [...rows.values()].sort((a, b) => a.kind.localeCompare(b.kind));
}

function pct (n, d) {
  if (!d) return '   n/a';
  return `${((100 * n) / d).toFixed(1)}%`.padStart(6);
}

function printTable (title, note, rows, category) {
  console.log(`\n${title}`);
  console.log(note);
  console.log(`${'kind'.padEnd(26)} ${'cases'.padStart(6)}  ${(category === 'should-pass' ? 'pass' : 'false-accept').padStart(12)}  ${'rate'.padStart(6)}`);
  let total = 0;
  let hit = 0;
  for (const row of rows) {
    total += row.total;
    hit += row.accepted;
    const label = category === 'should-pass' ? row.accepted : row.accepted;
    console.log(`${row.kind.padEnd(26)} ${String(row.total).padStart(6)}  ${String(label).padStart(12)}  ${pct(label, row.total)}`);
  }
  const rateLabel = category === 'should-pass' ? 'pass' : 'false-accept';
  console.log(`${'TOTAL'.padEnd(26)} ${String(total).padStart(6)}  ${String(hit).padStart(12)}  ${pct(hit, total)}  (${rateLabel})`);
}

console.log('Grade audit — Science Bowl Reader');
console.log(`Bank file: data/nsb-sample-packets.json.gz (${allItems.length} short-answer items in bank)`);
console.log(`Sampled: ${sampled.length} items, ${PER_CATEGORY} per category, seed ${SEED}`);
const catCounts = {};
const kindCounts = {};
const yearCounts = new Set();
for (const item of sampled) {
  catCounts[item.category] = (catCounts[item.category] || 0) + 1;
  kindCounts[item.kind] = (kindCounts[item.kind] || 0) + 1;
  yearCounts.add(item.year);
}
console.log(`Categories: ${Object.entries(catCounts).map(([k, v]) => `${k} ${v}`).join(', ')}`);
console.log(`Tossups ${kindCounts.tossup || 0}, bonuses ${kindCounts.bonus || 0}, years ${yearCounts.size}`);

const regularPass = results.filter(r => r.category === 'should-pass' && r.mode === 'regular');
const strictPass = results.filter(r => r.category === 'should-pass' && r.mode === 'strict');
const regularFail = results.filter(r => r.category === 'should-fail');

// Regular-mode accuracy rows (official self is tested in both modes below).
const passRows = summarize(results, 'should-pass', r => r.mode === 'regular');
const strictRows = summarize(results, 'should-pass', r => r.mode === 'strict');
const failRows = summarize(results, 'should-fail');

printTable('SHOULD PASS — regular mode', 'A correct student answer must be accepted.', passRows, 'should-pass');
printTable('SHOULD PASS — strict mode (official answer + ALSO ACCEPT only)', 'The official answer and its official alternates must pass in both modes.', strictRows, 'should-pass');
printTable('SHOULD FAIL — regular mode', 'A wrong answer must not be accepted (lower false-accept is better).', failRows, 'should-fail');

const passTotal = passRows.reduce((a, r) => a + r.total, 0);
const passHit = passRows.reduce((a, r) => a + r.accepted, 0);
const strictTotal = strictRows.reduce((a, r) => a + r.total, 0);
const strictHit = strictRows.reduce((a, r) => a + r.accepted, 0);
const failTotal = failRows.reduce((a, r) => a + r.total, 0);
const failHit = failRows.reduce((a, r) => a + r.accepted, 0);
console.log('\nSUMMARY');
console.log(`Regular should-pass: ${passHit}/${passTotal} = ${pct(passHit, passTotal).trim()}`);
console.log(`Strict official forms: ${strictHit}/${strictTotal} = ${pct(strictHit, strictTotal).trim()}`);
console.log(`Regular should-fail false accepts: ${failHit}/${failTotal} = ${pct(failHit, failTotal).trim()}`);

// Worst failures: kinds ordered by miss rate, then count.
console.log('\nWORST SHOULD-PASS KINDS (regular)');
const worstPass = passRows
  .filter(r => r.accepted < r.total)
  .map(r => ({ ...r, miss: r.total - r.accepted, rate: (r.total - r.accepted) / r.total }))
  .sort((a, b) => b.miss - a.miss || b.rate - a.rate);
if (worstPass.length === 0) console.log('  none — every should-pass case was accepted');
for (const row of worstPass) {
  console.log(`\n  ${row.kind}: ${row.total - row.accepted}/${row.total} missed`);
  for (const f of row.failures.slice(0, MAX_SHOWN)) {
    console.log(`    line: "${f.answerline.slice(0, 110)}"  | given: "${f.given}"`);
  }
}

console.log('\nWORST SHOULD-FAIL KINDS (regular)');
const worstFail = failRows
  .filter(r => r.accepted > 0)
  .sort((a, b) => b.accepted - a.accepted || b.accepted / b.total - a.accepted / a.total);
if (worstFail.length === 0) console.log('  none — no wrong answer was accepted');
for (const row of worstFail) {
  console.log(`\n  ${row.kind}: ${row.accepted}/${row.total} falsely accepted`);
  for (const f of row.failures.slice(0, MAX_SHOWN)) {
    console.log(`    line: "${f.answerline.slice(0, 110)}"  | given: "${f.given}"`);
  }
}

if (VERBOSE) {
  console.log('\nALL FAILURES BY KIND');
  for (const row of [...worstPass, ...worstFail]) {
    console.log(`\n[${row.kind}]`);
    for (const f of row.failures) console.log(`  "${f.answerline}" | "${f.given}"`);
  }
}

if (JSON_OUT) {
  const summary = {
    meta: { sampled: sampled.length, perCategory: PER_CATEGORY, seed: SEED, bankItems: allItems.length, categories: catCounts },
    totals: { regularPass: [passHit, passTotal], strictOfficial: [strictHit, strictTotal], regularFalseAccept: [failHit, failTotal] },
    pass: passRows.map(r => ({ kind: r.kind, total: r.total, accepted: r.accepted, failures: r.failures })),
    strict: strictRows.map(r => ({ kind: r.kind, total: r.total, accepted: r.accepted, failures: r.failures })),
    fail: failRows.map(r => ({ kind: r.kind, total: r.total, accepted: r.accepted, failures: r.failures }))
  };
  fs.writeFileSync(JSON_OUT, JSON.stringify(summary, null, 2));
  console.log(`\nWrote ${JSON_OUT}`);
}
