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

// Common periodic-table names, used to recognize real element symbol/name lines.
const ELEMENT_SYMBOLS = {
  hydrogen: 'H', helium: 'He', lithium: 'Li', beryllium: 'Be', boron: 'B', carbon: 'C',
  nitrogen: 'N', oxygen: 'O', fluorine: 'F', neon: 'Ne', sodium: 'Na', magnesium: 'Mg',
  aluminum: 'Al', aluminium: 'Al', silicon: 'Si', phosphorus: 'P', sulfur: 'S', chlorine: 'Cl',
  argon: 'Ar', potassium: 'K', calcium: 'Ca', scandium: 'Sc', titanium: 'Ti', vanadium: 'V',
  chromium: 'Cr', manganese: 'Mn', iron: 'Fe', cobalt: 'Co', nickel: 'Ni', copper: 'Cu',
  zinc: 'Zn', gallium: 'Ga', germanium: 'Ge', arsenic: 'As', selenium: 'Se', bromine: 'Br',
  krypton: 'Kr', rubidium: 'Rb', strontium: 'Sr', yttrium: 'Y', zirconium: 'Zr', niobium: 'Nb',
  molybdenum: 'Mo', technetium: 'Tc', ruthenium: 'Ru', rhodium: 'Rh', palladium: 'Pd', silver: 'Ag',
  cadmium: 'Cd', indium: 'In', tin: 'Sn', antimony: 'Sb', tellurium: 'Te', iodine: 'I',
  xenon: 'Xe', cesium: 'Cs', caesium: 'Cs', barium: 'Ba', lanthanum: 'La', cerium: 'Ce',
  tungsten: 'W', platinum: 'Pt', gold: 'Au', mercury: 'Hg', thallium: 'Tl', lead: 'Pb',
  bismuth: 'Bi', polonium: 'Po', astatine: 'At', radon: 'Rn', radium: 'Ra', uranium: 'U'
};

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

// The random sample does not always contain a few rare answer classes. Add a
// small deterministic set of real packet items for those classes so the audit
// still covers them, without changing the seeded sample above.
const sampledIds = new Set(sampled.map(item => item.id));
const classCoverage = [];
function addCoverage (predicate, limit = 12) {
  let count = 0;
  for (const item of allItems) {
    if (sampledIds.has(item.id) || !predicate(item)) continue;
    sampledIds.add(item.id);
    classCoverage.push(item);
    if (++count >= limit) break;
  }
}
const parsedCache = new Map();
function parsedFor (item) {
  if (!parsedCache.has(item.id)) {
    const rawMain = parseAnswerline(item.answerline).main;
    parsedCache.set(item.id, { parsed: parseAnswerline(item.answerline), rawMain });
  }
  return parsedCache.get(item.id);
}
addCoverage(item => { const { parsed, rawMain } = parsedFor(item); return /\b(higher|lower)\b/i.test(rawMain) || /\b(higher|lower)\b/i.test(item.answerline); }, 10);
addCoverage(item => /\b(more|less)\b/i.test(parsedFor(item).rawMain), 10);
addCoverage(item => /\b(greater|smaller)\b/i.test(parsedFor(item).rawMain), 10);
addCoverage(item => elementPairFor(parsedFor(item).parsed, parsedFor(item).rawMain) !== null, 10);
addCoverage(item => { const { parsed, rawMain } = parsedFor(item); return /\b(?:increases?|decreases?|remains?|moves?|becomes?|rises?|falls?|flows?)\b\s+\S+/i.test(rawMain) && !/[,;]/.test(rawMain); }, 14);
addCoverage(item => { const m = parsedFor(item).rawMain.trim(); return /^[+-]?\d+(?:\.\d+)?\s*%$/.test(m) || /\bpercent\b/i.test(m); }, 6);
addCoverage(item => /^\s*[+-]?\d+(?:\.\d+)?\s*:\s*[+-]?\d+(?:\.\d+)?\s*$/.test(parsedFor(item).rawMain), 6);
const auditItems = [...sampled, ...classCoverage];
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
  ['cations', 'anions'], ['cation', 'anion'], ['diatomic', 'triatomic'],
  ['more', 'less'], ['greater', 'smaller']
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

function isFormulaLike (s) {
  const t = String(s ?? '').trim();
  return t.length >= 2 && t.length <= 24 && !/\s/.test(t) &&
    /^[A-Za-z0-9()+\-.]+$/.test(t) && /[A-Z]/.test(t) && /\d/.test(t);
}

function elementPairFor (parsed, main) {
  const text = String(main ?? '');
  const base = text.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
  const symbol = ELEMENT_SYMBOLS[base.toLowerCase()];
  if (!symbol) return null;
  const forms = [];
  for (const m of text.matchAll(/\(([^)]+)\)/g)) forms.push(m[1].trim());
  for (const alt of [...parsed.alternates, ...parsed.directives.accept]) forms.push(String(alt).trim());
  if (!forms.some(form => form.toLowerCase() === symbol.toLowerCase())) return null;
  return { name: base, symbol };
}

function formulaPairsFor (parsed, main) {
  const out = [];
  const seen = new Set();
  const push = (name, formula) => {
    const key = `${normKey(name)}|${normKey(formula)}`;
    if (!name || !formula || seen.has(key)) return;
    seen.add(key);
    out.push({ name, formula });
  };
  const text = String(main ?? '');
  const base = text.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
  if (base.length <= 60 && /^[A-Za-z][A-Za-z\s-]{2,}$/.test(base) && !isFormulaLike(base)) {
    for (const m of text.matchAll(/\(([^)]+)\)/g)) {
      const inner = m[1].trim();
      if (isFormulaLike(inner)) push(base, inner);
    }
    for (const alt of [...parsed.alternates, ...parsed.directives.accept]) {
      const value = String(alt).trim();
      if (isFormulaLike(value)) push(base, value);
    }
  }
  if (isFormulaLike(text.trim())) {
    for (const alt of [...parsed.alternates, ...parsed.directives.accept]) {
      const value = String(alt).trim();
      if (/^[A-Za-z][A-Za-z\s-]{2,}$/.test(value) && !isFormulaLike(value)) push(value, text.trim());
    }
  }
  return out;
}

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
function listOrderMatters (list) {
  if (!list || list.length < 2) return false;
  if (list.some(item => /\d/.test(item))) return true;
  return list.every(item => {
    const key = normKey(item);
    return /^[a-z]$/.test(key) || /^[ivxlcdm]+$/.test(key);
  });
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
      if (perItemBudget > 40) return;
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
    // Stay outside the checker's relative numeric tolerance (1e-9 * scale),
    // so a generated wrong number is clearly wrong for large integers too.
    if (Math.abs(wrong - numeric) <= 1e-9 * Math.max(Math.abs(numeric), Math.abs(wrong))) {
      const step = Math.max(1, Math.ceil(Math.abs(numeric) * 1e-8));
      wrong = numeric >= 0 ? numeric - step - 1 : numeric + step + 1;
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
  if (list && list.length >= 2 && parsed.anyOrder !== true && (parsed.inOrder === true || listOrderMatters(list))) {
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

  // ── Breadth classes: numeric units, scientific notation, names/formulas,
  //    element symbols, compounds, numbers, percent/ratio, comparatives,
  //    missing list items, and verb phrases with trailing qualifiers. ──
  const mainText = String(main).trim();
  const mainLower = mainText.toLowerCase();

  // Numeric answers with units versus bare numbers.
  const unitMatch = mainText.match(/^([+-]?\d+(?:\.\d+)?)\s+([A-Za-z°µ][A-Za-z°µ/^0-9 .]*?)$/);
  if (unitMatch && numeric !== null && !/%/.test(mainText) && !/\band\b/i.test(unitMatch[2]) && !/\d/.test(unitMatch[2])) {
    const value = unitMatch[1];
    const unit = unitMatch[2].trim();
    add('should-pass', 'numeric-unit', value);
    add('should-pass', 'numeric-unit', `${value} ${unit}`);
    if (/^N$/i.test(unit) || /newtons?$/i.test(unit)) add('should-pass', 'numeric-unit', `${value} N`);
    if (/^J$/i.test(unit) || /joules?$/i.test(unit)) add('should-pass', 'numeric-unit', `${value} J`);
    if (/^(L|l|liters?|litres?)$/i.test(unit)) add('should-pass', 'numeric-unit', `${value} L`);
    if (/degrees?\s*celsius|°\s*C/i.test(unit)) add('should-pass', 'numeric-unit', `${value} °C`);
    if (/atomic\s+mass|amu|daltons?|^Da$|^u$/i.test(unit)) add('should-pass', 'numeric-unit', `${value} amu`);
    let wrongUnit = 'kilogram';
    if (/newton|^N$/i.test(unit)) wrongUnit = 'joules';
    else if (/joule|^J$/i.test(unit)) wrongUnit = 'newtons';
    else if (/liter|litre|^L$/i.test(unit)) wrongUnit = 'kilograms';
    else if (/gram|^g$/i.test(unit)) wrongUnit = 'liters';
    else if (/second/i.test(unit)) wrongUnit = 'meters';
    else if (/meter|metre/i.test(unit)) wrongUnit = 'seconds';
    else if (/volt/i.test(unit)) wrongUnit = 'amperes';
    else if (/celsius|°C/i.test(unit)) wrongUnit = 'meters';
    else if (/atomic\s+mass|amu|daltons?|^Da$|^u$/i.test(unit)) wrongUnit = 'grams';
    else if (/^M$|molar|mol\/L/.test(unit)) wrongUnit = 'meters';
    else if (/^C$|coulombs?/i.test(unit)) wrongUnit = 'degrees C';
    const wrongGiven = `${value} ${wrongUnit}`;
    if (wrongGiven.toLowerCase() !== mainLower && !isLegit(wrongGiven) && wrongUnit.toLowerCase() !== unit.toLowerCase()) {
      add('should-fail', 'wrong-unit', wrongGiven);
    }
  }

  // Scientific notation, large plain numbers, and wrong exponents.
  const sciForms = [mainText, ...parsed.alternates, ...parsed.directives.accept].filter(Boolean);
  const sciSource = sciForms.find(s => /(?:×|x|\*)\s*10|\b10\s*\^\s*[+-–−]?\d/i.test(s));
  if (sciSource) {
    const value = numericValue(sciSource);
    if (value !== null) {
      const [mantissa, exponent] = value.toExponential().split('e');
      const exp = Number(exponent);
      add('should-pass', 'scientific-notation', `${mantissa}e${exp}`);
      if (Math.abs(value) >= 1e-4 && Math.abs(value) < 1e15) {
        add('should-pass', 'scientific-notation', Number.isInteger(value) ? String(value) : String(Number(value.toPrecision(12))));
      }
      add('should-pass', 'scientific-notation', `${mantissa} × 10^${exp}`);
      const wrong = `${mantissa} × 10^${exp + 1}`;
      if (numericValue(wrong) !== value && !isLegit(wrong)) add('should-fail', 'wrong-scientific-notation', wrong);
    }
  } else if (numeric !== null && Number.isFinite(numeric) && Math.abs(numeric) >= 1000 && /^[+-]?\d+(?:,\d{3})*(?:\.\d+)?$/.test(mainText)) {
    const [mantissa, exponent] = numeric.toExponential().split('e');
    const exp = Number(exponent);
    const sci = `${mantissa} × 10^${exp}`;
    add('should-pass', 'scientific-notation', sci);
    const wrong = `${mantissa} × 10^${exp + 1}`;
    if (numericValue(wrong) !== numeric && !isLegit(wrong)) add('should-fail', 'wrong-scientific-notation', wrong);
  }

  // Chemical names versus formulas.
  for (const pair of formulaPairsFor(parsed, mainText).slice(0, 3)) {
    add('should-pass', 'chemical-name-formula', pair.formula);
    add('should-pass', 'chemical-name-formula', pair.name);
    const wrongFormula = pair.formula.replace(/\d/, d => String((Number(d) + 1) % 10));
    if (wrongFormula !== pair.formula && !isLegit(wrongFormula)) add('should-fail', 'wrong-formula', wrongFormula);
  }

  // Element symbols versus names.
  const elPair = elementPairFor(parsed, mainText);
  if (elPair) {
    add('should-pass', 'element-symbol-name', elPair.name);
    add('should-pass', 'element-symbol-name', elPair.symbol);
    const wrongSymbol = ['Na', 'Mg', 'Al', 'Si', 'Cl', 'Fe', 'Zn', 'Ag', 'Au', 'Hg', 'Pb', 'U', 'K', 'Ca']
      .find(s => s.toLowerCase() !== elPair.symbol.toLowerCase() && !isLegit(s) && normKey(s) !== normKey(elPair.name));
    if (wrongSymbol) add('should-fail', 'wrong-element', wrongSymbol);
  }

  // Plural and singular forms of multi-word names, plus a missing-word check.
  if (alphaPlain && mainWords.length >= 2 && mainWords.length <= 5 && !list && !/[,;]/.test(mainText)) {
    const last = mainWords[mainWords.length - 1];
    const prefix = mainWords.slice(0, -1).join(' ');
    let singular = null;
    if (last.length >= 4 && /[^aeiou]ies$/.test(last)) singular = last.slice(0, -3) + 'y';
    else if (last.length >= 5 && /(sses|xes|zes|ches|shes)$/.test(last)) singular = last.slice(0, -2);
    else if (last.length >= 4 && /ses$/.test(last)) singular = last.slice(0, -1);
    else if (last.length >= 4 && /[^s]s$/.test(last) && !/(ss|us|is)$/.test(last)) singular = last.slice(0, -1);
    if (singular && singular !== last) {
      add('should-pass', 'multiword-plural-singular', `${prefix} ${singular}`);
      if (!VERBS.baseByForm.has(last)) {
        const withoutArticle = normKey(mainText.replace(/^(?:the|a|an)\s+/i, ''));
        for (const given of [last, prefix]) {
          if (given && given.length >= 2 && /^[a-z0-9\s-]+$/i.test(given) && !isLegit(given) && !nearOfficial(given) && !listEqualsOfficial(given) && normKey(given) !== withoutArticle) {
            add('should-fail', 'missing-word', given);
          }
        }
      }
    }
  }

  // Hyphenated and space-separated compounds.
  if (/[A-Za-z]-[A-Za-z]/.test(mainText) && alphaPlain) {
    add('should-pass', 'compound-separator', mainText.replace(/-/g, ' '));
  }
  if (alphaPlain && !/[A-Za-z]-[A-Za-z]/.test(mainText) && mainWords.length >= 2 && mainWords.length <= 4 && !list && !/[,;]/.test(mainText) &&
    !/^(?:the|a|an)\b/i.test(mainText) && !mainWords.some(w => VERBS.baseByForm.has(w)) && !/\b(?:it|they|this|that|will)\b/i.test(mainText)) {
    const compoundParts = mainText.trim().split(/\s+/);
    if (compoundParts.length >= 2) {
      add('should-pass', 'compound-separator', `${compoundParts[0]}-${compoundParts[1]} ${compoundParts.slice(2).join(' ')}`.trim());
      const missingParts = [compoundParts[0], compoundParts.slice(1).join(' '), compoundParts.slice(0, -1).join(' ')];
      for (const given of missingParts) {
        if (given && given.length >= 3 && !/^(?:the|a|an)\b/i.test(given) && !isLegit(given) && !nearOfficial(given) && !listEqualsOfficial(given)) {
          add('should-fail', 'compound-missing-part', given);
        }
      }
    }
  }

  // Spelled-out numbers versus digits.
  if (/^[+-]?\d+(?:,\d{3})*$/.test(mainText) && numeric !== null && Number.isInteger(numeric) && Math.abs(numeric) <= 1e9) {
    const spelled = numeric < 0 ? `negative ${toWords(-numeric)}` : toWords(numeric);
    add('should-pass', 'spelled-number', spelled);
    const wrongValue = numeric >= 0 ? numeric + 1 : numeric - 1;
    const wrong = String(wrongValue);
    if (numericValue(wrong) !== numeric && !isLegit(wrong)) add('should-fail', 'wrong-spelled-number', wrong);
  } else if (numeric !== null && numericPlain && !/\d/.test(mainText) && mainWords.length <= 4) {
    add('should-pass', 'spelled-number', String(numeric));
    const wrongValue = Number.isInteger(numeric) ? (numeric >= 0 ? numeric + 1 : numeric - 1) : Number((numeric + 1).toPrecision(6));
    const wrong = String(wrongValue);
    if (numericValue(wrong) !== numeric && !isLegit(wrong)) add('should-fail', 'wrong-spelled-number', wrong);
  }

  // Percent and ratio forms.
  const percentMatch = mainText.match(/^([+-]?\d+(?:\.\d+)?)\s*(%|percent)$/i);
  if (percentMatch && numeric !== null) {
    const pnum = Number(percentMatch[1]);
    add('should-pass', 'percent-form', `${percentMatch[1]} percent`);
    add('should-pass', 'percent-form', String(Number((pnum / 100).toPrecision(12))));
    if (Number.isInteger(pnum) && pnum >= 0 && pnum <= 1000) add('should-pass', 'percent-form', `${toWords(pnum)} percent`);
    const wrong = `${pnum + 1}%`;
    if (numericValue(wrong) !== numeric && !isLegit(wrong)) add('should-fail', 'wrong-percent', wrong);
  }
  const ratioMatch = mainText.match(/^\s*([+-]?\d+(?:\.\d+)?)\s*:\s*([+-]?\d+(?:\.\d+)?)\s*$/);
  if (ratioMatch) {
    const a = ratioMatch[1];
    const b = ratioMatch[2];
    add('should-pass', 'ratio-form', `${a} to ${b}`);
    add('should-pass', 'ratio-form', `${a} : ${b}`);
    add('should-pass', 'ratio-form', `${a}/${b}`);
    const reversed = `${b} to ${a}`;
    if (!isLegit(reversed)) add('should-fail', 'wrong-ratio', reversed);
  }

  // Directional and comparative terms (higher/lower, more/less, increase/decrease).
  const directionalWords = mainWords.filter(w => OPPOSITES.has(w) || ['higher', 'lower', 'more', 'less', 'greater', 'smaller', 'larger', 'increase', 'decrease', 'increases', 'decreases', 'increased', 'decreased'].includes(w));
  if (numericValue(main) === null && directionalWords.length > 0) {
    add('should-pass', 'directional-comparative', mainText);
    const stripped = mainText.replace(/^(?:IT|THEY|THIS|THAT)\s+(?:WILL\s+)?(?:BE\s+)?/i, '').trim();
    if (stripped !== mainText && stripped && /^[A-Za-z][A-Za-z\s'-]*$/.test(stripped) && stripped.split(/\s+/).length <= 4) {
      add('should-pass', 'directional-comparative', stripped);
    }
    for (const alt of parsed.alternates) {
      if (alt && !/[,;]/.test(alt) && alt.split(/\s+/).length <= 4 && (!list || list.length < 2)) {
        add('should-pass', 'directional-comparative', alt);
      }
    }
    let wrongComparison = null;
    if (/\bgreater\s+than\b/i.test(mainText)) wrongComparison = mainText.replace(/\bgreater\s+than\b/i, 'less than');
    else if (/\bless\s+than\b/i.test(mainText)) wrongComparison = mainText.replace(/\bless\s+than\b/i, 'more than');
    else {
      for (const w of directionalWords) {
        const opp = OPPOSITES.get(w) || (w === 'greater' ? 'smaller' : w === 'more' ? 'less' : w === 'less' ? 'more' : w === 'larger' ? 'smaller' : null);
        if (!opp) continue;
        const candidate = mainText.replace(new RegExp(`\\b${w}\\b`, 'i'), opp);
        if (candidate.toLowerCase() !== mainLower) { wrongComparison = candidate; break; }
      }
    }
    if (wrongComparison && !isLegit(wrongComparison) && !nearOfficial(wrongComparison)) {
      add('should-fail', 'comparative-opposite', wrongComparison);
    }
  }

  // Answers with a verb phrase and a trailing qualifier.
  const verbPhraseMatch = !list && !/[,;]/.test(mainText) &&
    mainText.match(/^(.*?)\b(increases?|decreases?|remains?|moves?|becomes?|rises?|falls?|flows?|changes?|expands?|contracts?)\b\s+(.+)$/i);
  if (verbPhraseMatch) {
    const prefix = verbPhraseMatch[1].trim();
    const trailing = verbPhraseMatch[3].trim();
    const trailingWords = trailing.split(/\s+/).filter(Boolean);
    const trailingIsComparative = trailingWords.length === 1 && ['faster', 'slower', 'higher', 'lower', 'larger', 'smaller', 'more', 'less'].includes(trailingWords[0].toLowerCase());
    if (trailingWords.length >= 2 || trailingIsComparative) {
      add('should-pass', 'verb-phrase-qualifier', mainText);
      if (prefix && /^(?:IT|THEY|THIS|THAT)$/i.test(prefix)) {
        add('should-pass', 'verb-phrase-qualifier', mainText.replace(new RegExp(`^${prefix}\\s+`, 'i'), ''));
      }
      const missing = mainText.replace(/\s+\S+$/, '');
      if (missing !== mainText && !isLegit(missing) && !nearOfficial(missing)) {
        add('should-fail', 'verb-phrase-missing-qualifier', missing);
      }
      let wrongQualifier = null;
      const numMatch = trailing.match(/\b(\d+(?:\.\d+)?)\b/);
      if (numMatch) {
        wrongQualifier = mainText.replace(numMatch[0], String(Number(numMatch[1]) + 1));
      } else {
        for (const w of trailingWords) {
          const lower = w.toLowerCase().replace(/[^a-z]/g, '');
          const opp = OPPOSITES.get(lower);
          if (opp) {
            wrongQualifier = mainText.replace(new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i'), opp);
            break;
          }
        }
      }
      if (!wrongQualifier) {
        const pool = answerPool.get(item.category) || [];
        const lastContent = [...trailingWords].reverse().find(w => /[a-z]{3,}/i.test(w));
        const replacement = pool.find(other => words(other).length === 1 && /^[a-z]{4,}$/i.test(other) && !mainLower.includes(other.toLowerCase()));
        if (lastContent && replacement) {
          wrongQualifier = mainText.replace(new RegExp(`\\b${lastContent.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i'), replacement);
        }
      }
      if (wrongQualifier && wrongQualifier !== mainText && !isLegit(wrongQualifier) && !nearOfficial(wrongQualifier)) {
        add('should-fail', 'verb-phrase-wrong-qualifier', wrongQualifier);
      }
    }
  }

  // Missing-item sets from real ordered lists.
  if (list && list.length >= 2) {
    for (let i = 0; i < list.length; i++) {
      const remaining = list.filter((_, j) => j !== i).join(', ');
      if (remaining && !isLegit(remaining) && !nearOfficial(remaining)) add('should-fail', 'missing-item', remaining);
    }
    if (parsed.anyOrder !== true && (parsed.inOrder === true || listOrderMatters(list))) {
      const reversedItems = list.slice().reverse();
      const sameItems = reversedItems.every((entry, i) => normKey(entry) === normKey(list[i]));
      const reversedJoined = reversedItems.join('; ');
      if (!sameItems && normKey(reversedJoined) !== normKey(main) && !isLegit(reversedJoined)) {
        add('should-fail', 'list-order', reversedJoined);
      }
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
      if (normKey(given) !== normKey(main) && !isLegit(given)) add('should-fail', 'one-letter-stopword', given);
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
for (const item of auditItems) {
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

// ── Typing styles: how players type correct answers in a short window ────────
// Each line below is a real official answer from the packet data. The same
// section also checks near misses that regular mode must keep out.
const typingSpecs = [
  { line: 'PHENOTYPE', cases: [
    ['should-pass', 'typing-case', 'phenotype'],
    ['should-pass', 'typing-case', 'PHENOTYPE'],
    ['should-pass', 'typing-trailing-punct', 'phenotype.'],
    ['should-pass', 'typing-trailing-punct', 'phenotype?']
  ] },
  { line: 'BROWN DWARFS', cases: [
    ['should-pass', 'typing-case', 'brown dwarfs'],
    ['should-pass', 'typing-case', 'BROWN DWARFS'],
    ['should-fail', 'typing-first-word', 'brown']
  ] },
  { line: '18,000', cases: [
    ['should-pass', 'typing-punctuation', '18000'],
    ['should-pass', 'typing-trailing-punct', '18000.'],
    ['should-pass', 'typing-trailing-punct', '18000?'],
    ['should-pass', 'typing-trailing-punct', '18,000.']
  ] },
  { line: 'X-RAY', cases: [
    ['should-pass', 'typing-punctuation', 'x ray'],
    ['should-pass', 'typing-punctuation', 'xray'],
    ['should-pass', 'typing-punctuation', 'XRAY']
  ] },
  { line: 'BETA-CAROTENE', cases: [
    ['should-pass', 'typing-punctuation', 'beta carotene'],
    ['should-pass', 'typing-punctuation', 'betacarotene']
  ] },
  { line: 'MID-ATLANTIC RIDGE', cases: [
    ['should-pass', 'typing-punctuation', 'mid atlantic ridge'],
    ['should-pass', 'typing-punctuation', 'midatlantic ridge']
  ] },
  { line: '784 NEWTONS (must give units)', cases: [
    ['should-pass', 'typing-spacing', '784  newtons'],
    ['should-pass', 'typing-spacing', '784   N'],
    ['should-pass', 'typing-trailing-punct', '784 N.'],
    ['should-pass', 'typing-trailing-punct', '784 N?'],
    ['should-fail', 'typing-wrong-unit', '784 joules']
  ] },
  { line: '50 KILOMETERS', cases: [
    ['should-pass', 'typing-case', '50 kilometers'],
    ['should-pass', 'typing-unit-short', '50 km'],
    ['should-pass', 'typing-unit-short', '50 kilometer']
  ] },
  { line: '400 KM/S', cases: [
    ['should-pass', 'typing-km-official', '400 km/s'],
    ['should-pass', 'typing-unit-short', '400 kilometers per second']
  ] },
  { line: '11 KILOMETERS PER SECOND (ACCEPT 7 MILES PER SECOND)', cases: [
    ['should-pass', 'typing-case', '7 miles per second'],
    ['should-pass', 'typing-unit-short', '11 km/s']
  ] },
  { line: '14 ATOMIC MASS UNITS', cases: [
    ['should-pass', 'typing-unit-short', '14 atomic mass units'],
    ['should-pass', 'typing-unit-short', '14 atomic mass unit'],
    ['should-pass', 'typing-unit-short', '14 amu'],
    ['should-pass', 'typing-unit-short', '14 u'],
    ['should-pass', 'typing-unit-short', '14 Da'],
    ['should-pass', 'typing-unit-short', '14 dalton'],
    ['should-pass', 'typing-unit-short', '14 daltons'],
    ['should-pass', 'typing-bare-number', '14'],
    ['should-fail', 'typing-wrong-unit', '14 g'],
    ['should-fail', 'typing-wrong-unit', '14 grams'],
    ['should-fail', 'typing-wrong-unit', '14 kg']
  ] },
  { line: '1000', cases: [
    ['should-pass', 'typing-scientific', 'x10^3'],
    ['should-pass', 'typing-scientific', 'X10^3'],
    ['should-pass', 'typing-scientific', '10^3'],
    ['should-pass', 'typing-scientific', '1e3']
  ] },
  { line: '1,000 (ACCEPT: 1 × 10 3 )', cases: [
    ['should-pass', 'typing-scientific', '1000'],
    ['should-pass', 'typing-scientific', 'x10^3'],
    ['should-pass', 'typing-scientific', '10^3'],
    ['should-pass', 'typing-scientific', '1e3']
  ] },
  { line: '3', cases: [
    ['should-pass', 'typing-decimal', '3.0'],
    ['should-pass', 'typing-sign', '+3'],
    ['should-pass', 'typing-trailing-punct', '3.'],
    ['should-pass', 'typing-trailing-punct', '3?']
  ] },
  { line: '0.5', cases: [
    ['should-pass', 'typing-decimal', '.5'],
    ['should-pass', 'typing-trailing-punct', '.5.'],
    ['should-pass', 'typing-trailing-punct', '.5?']
  ] },
  { line: '+3 (ACCEPT: THREE PLUS)', cases: [
    ['should-pass', 'typing-sign', '+3'],
    ['should-pass', 'typing-sign', 'three plus'],
    ['should-fail', 'typing-sign-flip', '-3']
  ] },
  { line: 'TWO', cases: [
    ['should-fail', 'typing-numeric-near-miss', 'THREE'],
    ['should-fail', 'typing-numeric-near-miss', 'TWO POINT'],
    ['should-fail', 'typing-numeric-near-miss', '2.1'],
    ['should-fail', 'typing-numeric-near-miss', '-2']
  ] },
  { line: 'THREE', cases: [
    ['should-fail', 'typing-numeric-near-miss', 'FOUR'],
    ['should-fail', 'typing-numeric-near-miss', '3.1']
  ] },
  { line: '100', cases: [
    ['should-fail', 'typing-numeric-near-miss', '10'],
    ['should-fail', 'typing-numeric-near-miss', '101'],
    ['should-fail', 'typing-numeric-near-miss', '99']
  ] },
  { line: '1/2', cases: [
    ['should-fail', 'typing-numeric-near-miss', '1/3'],
    ['should-fail', 'typing-numeric-near-miss', '0.4']
  ] },
  { line: '0.5', cases: [
    ['should-fail', 'typing-numeric-near-miss', '0.51']
  ] },
  { line: 'NEGATIVE TWO', cases: [
    ['should-fail', 'typing-sign-flip', 'NEGATIVE'],
    ['should-fail', 'typing-sign-flip', 'negative'],
    ['should-fail', 'typing-sign-flip', 'POSITIVE TWO'],
    ['should-fail', 'typing-sign-flip', 'TWO'],
    ['should-fail', 'typing-sign-flip', '-1'],
    ['should-fail', 'typing-sign-flip', '-3']
  ] },
  { line: 'ZERO', cases: [
    ['should-fail', 'typing-sign-flip', 'NEGATIVE ZERO'],
    ['should-fail', 'typing-sign-flip', '-0']
  ] },
  { line: 'FIVE', cases: [
    ['should-fail', 'typing-sign-flip', '-5'],
    ['should-fail', 'typing-sign-flip', 'NEGATIVE FIVE']
  ] },
  { line: '-5', cases: [
    ['should-fail', 'typing-sign-flip', '5']
  ] },
  { line: 'SODIUM (ACCEPT: Na +)', cases: [
    ['should-pass', 'typing-ion', 'Na+'],
    ['should-pass', 'typing-ion', 'na+']
  ] },
  { line: 'PROTONS (ACCEPT: H+)', cases: [
    ['should-pass', 'typing-ion', 'H+'],
    ['should-fail', 'typing-missing-charge', 'H']
  ] },
  { line: '1/2 (ACCEPT: 0.5)', cases: [
    ['should-pass', 'typing-fraction', '1/2'],
    ['should-pass', 'typing-fraction', 'one half'],
    ['should-pass', 'typing-fraction', 'one-half']
  ] },
  { line: '1/2', cases: [
    ['should-pass', 'typing-fraction', 'one half']
  ] },
  { line: 'SULFURIC ACID (ACCEPT: H2SO4)', cases: [
    ['should-pass', 'typing-formula', 'H2SO4'],
    ['should-pass', 'typing-formula', 'h2so4'],
    ['should-pass', 'typing-formula', 'sulfuric acid'],
    ['should-fail', 'typing-wrong-formula', 'H4SO2'],
    ['should-fail', 'typing-wrong-formula', 'H2OS4']
  ] },
  { line: 'C6H11N2O', cases: [
    ['should-pass', 'typing-formula', 'c6h11n2o'],
    ['should-fail', 'typing-wrong-formula', 'C2H11N6O']
  ] },
  { line: 'Sr(NO2)2', cases: [
    ['should-pass', 'typing-formula', 'sr(no2)2']
  ] },
  { line: 'NaHCO3', cases: [
    ['should-pass', 'typing-formula', 'nahco3']
  ] },
  { line: 'SEA ICE WITH AN UNEVEN SURFACE WILL MOVE FASTER', cases: [
    ['should-fail', 'typing-missing-qualifier', 'SEA ICE WITH AN UNEVEN SURFACE WILL MOVE']
  ] },
  { line: 'GREATER THAN', cases: [
    ['should-fail', 'typing-missing-qualifier', 'greater']
  ] },
  { line: 'GLASS', cases: [
    ['should-fail', 'typing-number-meaning', 'glasses']
  ] },
  { line: 'SPECIES', cases: [
    ['should-fail', 'typing-number-meaning', 'specie']
  ] },
  { line: 'FUNGI', cases: [
    ['should-pass', 'typing-case', 'fungi'],
    ['should-fail', 'typing-number-meaning', 'fungus']
  ] },
  { line: 'CARBON DIOXIDE (ACCEPT: CO2)', cases: [
    ['should-fail', 'typing-first-word', 'carbon']
  ] },
  { answerline: 'GOOD', cases: [
    ['should-fail', 'typing-plural-meaning', 'GOODS']
  ] },
  { answerline: 'GOODS', cases: [
    ['should-fail', 'typing-plural-meaning', 'GOOD']
  ] },
  { answerline: 'AIR', cases: [
    ['should-fail', 'typing-plural-meaning', 'AIRS']
  ] },
  { answerline: 'CUSTOM', cases: [
    ['should-fail', 'typing-plural-meaning', 'CUSTOMS']
  ] },
  { answerline: 'CONTENT', cases: [
    ['should-fail', 'typing-plural-meaning', 'CONTENTS']
  ] },
  { answerline: 'MEAN', cases: [
    ['should-fail', 'typing-plural-meaning', 'MEANS']
  ] },
  { answerline: 'MANNER', cases: [
    ['should-fail', 'typing-plural-meaning', 'MANNERS']
  ] },
  { answerline: 'ARM', cases: [
    ['should-fail', 'typing-plural-meaning', 'ARMS']
  ] },
  { answerline: 'PAPER', cases: [
    ['should-fail', 'typing-plural-meaning', 'PAPERS']
  ] },
  { answerline: 'WOOD', cases: [
    ['should-fail', 'typing-plural-meaning', 'WOODS']
  ] },
  { line: 'PLATE TECTONICS', cases: [
    ['should-fail', 'typing-substring-only', 'PLATE'],
    ['should-fail', 'typing-substring-only', 'TECTONICS'],
    ['should-fail', 'typing-substring-only', 'TECTONIC']
  ] },
  { line: 'CARBON DIOXIDE', cases: [
    ['should-fail', 'typing-substring-only', 'CARBON'],
    ['should-fail', 'typing-substring-only', 'DIOXIDE'],
    ['should-fail', 'typing-substring-only', 'OXIDE'],
    ['should-fail', 'typing-substring-only', 'CARB']
  ] },
  { line: 'PHOTOSYNTHESIS', cases: [
    ['should-fail', 'typing-substring-only', 'PHOTO'],
    ['should-fail', 'typing-substring-only', 'SYNTHESIS'],
    ['should-fail', 'typing-substring-only', 'PHOTOSYNTHES']
  ] },
  { line: 'ELECTRONEGATIVITY', cases: [
    ['should-fail', 'typing-substring-only', 'ELECTRONS'],
    ['should-fail', 'typing-substring-only', 'ELECTRON'],
    ['should-fail', 'typing-substring-only', 'NEGATIVITY']
  ] },
  { line: 'SULFURIC ACID', cases: [
    ['should-fail', 'typing-substring-only', 'SULFURIC'],
    ['should-fail', 'typing-substring-only', 'SULFUR'],
    ['should-fail', 'typing-substring-only', 'ACID']
  ] },
  { answerline: 'BIOLUMINESCENT ANIMALS (ACCEPT: BIOLUMINESCENCE)', cases: [
    ['should-fail', 'typing-substring-only', 'BIOLUMINESCENT']
  ] },
  { line: 'MARS AND JUPITER (in any order)', cases: [
    ['should-fail', 'typing-unordered-wrong-item', 'MARS AND VENUS'],
    ['should-fail', 'typing-unordered-wrong-item', 'SATURN AND JUPITER']
  ] },
  { line: '50 METERS PER SECOND SQUARED (ACCEPT: 50 METERS PER SECOND PER SECOND) (Solution: A = F/M; A = 500/10; A = 50m/sec 2 )', cases: [
    ['should-fail', 'typing-wrong-unit', '50 m/s']
  ] },
  { answerline: 'MITOCHONDRIA', cases: [
    ['should-pass', 'typing-leading-article', 'the mitochondria'],
    ['should-pass', 'typing-leading-article', 'a mitochondria'],
    ['should-fail', 'typing-leading-article-wrong', 'the chloroplast']
  ] },
  { answerline: 'AMPERE', cases: [
    ['should-pass', 'typing-leading-article', 'an ampere'],
    ['should-fail', 'typing-leading-article-wrong', 'an volt']
  ] },
  { answerline: 'X-RAY', cases: [
    ['should-pass', 'typing-hyphen-punct', 'x-ray'],
    ['should-pass', 'typing-hyphen-punct', 'xray'],
    ['should-pass', 'typing-hyphen-punct', 'x ray'],
    ['should-pass', 'typing-hyphen-punct', 'x-ray.'],
    ['should-pass', 'typing-hyphen-punct', 'x-ray,'],
    ['should-fail', 'typing-hyphen-punct-wrong', 'ray']
  ] },
  { answerline: 'NON-METAL', cases: [
    ['should-pass', 'typing-hyphen-punct', 'non-metal'],
    ['should-pass', 'typing-hyphen-punct', 'nonmetal'],
    ['should-pass', 'typing-hyphen-punct', 'non metal'],
    ['should-pass', 'typing-hyphen-punct', 'nonmetal.'],
    ['should-fail', 'typing-hyphen-punct-wrong', 'metal']
  ] },
  { answerline: 'N-TYPE', cases: [
    ['should-pass', 'typing-hyphen-punct', 'N-type'],
    ['should-pass', 'typing-hyphen-punct', 'n type'],
    ['should-pass', 'typing-hyphen-punct', 'n-type,'],
    ['should-fail', 'typing-hyphen-punct-wrong', 'n type material']
  ] },
  { answerline: 'TWO', cases: [
    ['should-pass', 'typing-number-word', 'two'],
    ['should-pass', 'typing-number-word', '2'],
    ['should-fail', 'typing-number-word-wrong', 'three']
  ] },
  { answerline: 'ONE HALF', cases: [
    ['should-pass', 'typing-number-word', 'one half'],
    ['should-pass', 'typing-number-word', '1/2'],
    ['should-fail', 'typing-number-word-wrong', 'half']
  ] },
  { answerline: 'NEGATIVE TWO', cases: [
    ['should-pass', 'typing-number-word', 'negative two'],
    ['should-pass', 'typing-number-word', '-2'],
    ['should-fail', 'typing-number-word-wrong', 'negative'],
    ['should-fail', 'typing-number-word-wrong', '2']
  ] },
  { answerline: '50 METERS PER SECOND SQUARED', cases: [
    ['should-pass', 'typing-spelled-unit', '50 meters per second squared'],
    ['should-pass', 'typing-spelled-unit', '50 m/s^2'],
    ['should-pass', 'typing-spelled-unit', '50 m s^-2'],
    ['should-pass', 'typing-spelled-unit', '50 m/s/s'],
    ['should-fail', 'typing-spelled-unit-wrong', '50 m/s'],
    ['should-fail', 'typing-spelled-unit-wrong', '50 m/s^3']
  ] },
  { answerline: 'x^2', cases: [
    ['should-pass', 'typing-math-power', 'x squared'],
    ['should-pass', 'typing-math-power', 'x^2'],
    ['should-fail', 'typing-math-power-wrong', 'x^3']
  ] },
  { answerline: '10^-6', cases: [
    ['should-pass', 'typing-math-power', 'ten to the minus six'],
    ['should-pass', 'typing-math-power', '10^-6'],
    ['should-pass', 'typing-math-power', '1e-6'],
    ['should-fail', 'typing-math-power-wrong', '10^-5'],
    ['should-fail', 'typing-math-power-wrong', 'ten to the minus five']
  ] },
  { answerline: 'SQUARE ROOT OF 2', cases: [
    ['should-pass', 'typing-sqrt', 'square root of 2'],
    ['should-pass', 'typing-sqrt', 'sqrt(2)'],
    ['should-pass', 'typing-sqrt', '√2'],
    ['should-fail', 'typing-sqrt-wrong', 'sqrt(3)'],
    ['should-fail', 'typing-sqrt-wrong', '2']
  ] },
  { answerline: '20%', cases: [
    ['should-pass', 'typing-percent', '20 per cent'],
    ['should-pass', 'typing-percent', '20 percent'],
    ['should-pass', 'typing-percent', '20%'],
    ['should-fail', 'typing-percent-wrong', '21%']
  ] },
  { answerline: 'SODIUM, POTASSIUM', cases: [
    ['should-pass', 'typing-unordered-list', 'sodium, potassium'],
    ['should-pass', 'typing-unordered-list', 'potassium and sodium'],
    ['should-pass', 'typing-unordered-list', 'potassium, sodium'],
    ['should-fail', 'typing-list-wrong', 'sodium'],
    ['should-fail', 'typing-list-wrong', 'sodium and calcium']
  ] }
];

const itemByLine = new Map();
for (const item of allItems) {
  if (!itemByLine.has(item.answerline)) itemByLine.set(item.answerline, item);
}
const typingResults = [];
for (const spec of typingSpecs) {
  const item = spec.line ? itemByLine.get(spec.line) : null;
  if (spec.line && !item) throw new Error(`Typing audit line not found in packet data: ${spec.line}`);
  const answerline = item ? item.answerline : spec.answerline;
  for (const [category, kind, given] of spec.cases) {
    const res = checkAnswer(answerline, given, {
      category: item?.category,
      question: item?.question,
      gradingMode: 'regular'
    });
    const row = {
      category,
      kind,
      mode: 'regular',
      answerline,
      given,
      itemId: item?.id ?? null,
      subject: item?.category ?? 'direct',
      year: item?.year ?? '',
      accepted: res.directive === 'accept',
      directive: res.directive
    };
    typingResults.push(row);
    results.push(row);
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
console.log(`Class coverage: ${classCoverage.length} extra real packet items for rare answer classes`);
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

const typingPassRows = summarize(typingResults, 'should-pass');
const typingFailRows = summarize(typingResults, 'should-fail');
printTable('TYPING STYLES — real official answers (regular mode)', 'Everyday typed forms that should pass.', typingPassRows, 'should-pass');
printTable('TYPING STYLES — near misses (regular mode)', 'Wrong typed forms that must fail.', typingFailRows, 'should-fail');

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
