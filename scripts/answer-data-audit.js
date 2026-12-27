// Answer data audit: check every built-in answerline against the grader.
//
// The checks are read-only. They walk the built-in bank directly and do not
// change any data, scores or categories.
//
// Usage:
//   node scripts/answer-data-audit.js
//   node scripts/answer-data-audit.js --json
//
// npm run answer:audit

import zlib from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import checkAnswer, { parseAnswerline } from '../lib/answer-checker.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'data/nsb-sample-packets.json.gz');
const JSON_OUT = process.argv.includes('--json');
const MAX_SHOWN = 10;

const bank = JSON.parse(zlib.gunzipSync(fs.readFileSync(DATA)));

// ── Bank items ───────────────────────────────────────────────────────────────

function collectItems () {
  const items = [];
  for (const set of bank.sets || []) {
    for (const packet of set.packets || []) {
      const add = (raw, kind) => {
        if (!raw || raw.a === undefined || raw.a === null) return;
        const answerline = String(raw.a).trim();
        if (!answerline) return;
        let parsed;
        try {
          parsed = parseAnswerline(answerline);
        } catch {
          return;
        }
        items.push({
          id: `${set.key || set.name || ''}#${packet.number ?? ''}:${kind === 'tossups' ? 'T' : 'B'}${kind === 'tossups' ? raw.n ?? '' : `${raw.tn ?? ''}:${raw.n ?? ''}`}`,
          answerline,
          question: raw.q || '',
          category: raw.c || set.division || 'Unknown',
          type: raw.t || '',
          parsed
        });
      };
      for (const tossup of packet.tossups || []) add(tossup, 'tossups');
      for (const bonus of packet.bonuses || []) add(bonus, 'bonuses');
    }
  }
  return items;
}

const items = collectItems();

// ── Helpers ──────────────────────────────────────────────────────────────────

const LEADING_CHOICE = /^\s*\(?\s*([WXYZ])\s*(?:\)|--|[.:\-–—])\s*/i;

function leadingChoice (answerline) {
  const match = String(answerline || '').match(LEADING_CHOICE);
  return match ? match[1].toUpperCase() : null;
}

function isMultipleChoice (item) {
  return item.type === 'multiple-choice';
}

// Text normalisation for dead accept entries. It folds case, diacritics,
// spacing and punctuation, but keeps '+' and '-' because they can change the
// answer (NAD vs NAD+, 6 vs -6).
function normalizeVariant (value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[−–—]/g, '-')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}+\-\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Coarse key used only to pick cheap cross-question candidates.
function collisionKey (value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Same idea as the optional-parenthesis rule in lib/answer-checker.js.
function isOptionalParenContent (content) {
  const c = String(content ?? '').trim();
  if (!c) return false;
  if (/^[A-Za-z][A-Za-z\s-]*$/.test(c)) return true;
  if (!/\s/.test(c) && /[A-Z]/.test(c) && /\d/.test(c) && /^[A-Za-z0-9()]+$/.test(c)) return true;
  return /\s/.test(c) && /\d/.test(c) && !/[=^*/\\[\]{}<>,+−]/.test(c);
}

// A conservative detector for plain parenthetical alternatives such as
// "SODIUM (Na)" or "CARBON DIOXIDE (CO2)". It deliberately skips notes,
// pronunciation guides, units, lists and math parentheses.
const BAD_PAREN_WORD = /\b(?:order|answer|answers?|accept(?:ed)?|must|provide|read|pronoun(?:ced)?|only|products?|all|both|not|also|and|value|times|percent|ways?|unlikely|they|its|he|she|student|analogy|synonymous|discovered|required|positive|unitless|geometric|faces|edges|live|because|unless|called|followed|frequency|wavelength|heat|pain|redness|swelling|gas|liquid|aqueous|solid|square|pound|feet|centimeter|newton|joule|second|meter|liter|gram|degree|distance)\b/i;
const GENERIC_PAREN = /^(?:force|tides?|law|sum|theory|process|principle|equinox|intensity|bivector|frequency|wavelength|distance|heat|ways?|gas|liquid|aqueous|solid)$/i;
const ROMAN_PAREN = /^(?:I|II|III|IV|V|VI|VII|VIII|IX|X)$/;

function isAbbrev (value) {
  const s = String(value ?? '').trim();
  if (/^[A-Z]{2,4}\+?$/.test(s) && !GENERIC_PAREN.test(s)) return true;
  if (/^[A-Z][a-z]?$/.test(s)) return true;
  if (/^[a-z]{1,4}$/.test(s)) return true;
  if (/^[A-Z][a-z]{1,4}$/.test(s)) return true;
  if (/^[A-Za-z0-9]+$/.test(s) && /[A-Z]/.test(s) && /\d/.test(s)) return true;
  return false;
}

function isFormula (value) {
  const s = String(value ?? '').trim();
  return /^[A-Za-z0-9()+-]+$/.test(s) && /[A-Z]/.test(s) && /\d/.test(s);
}

function isSimilar (a, b) {
  const left = String(a ?? '').toLowerCase().replace(/[^a-z]/g, '');
  const right = String(b ?? '').toLowerCase().replace(/[^a-z]/g, '');
  if (left === right) return true;
  const n = Math.min(left.length, right.length);
  return n >= 4 && left.slice(0, Math.ceil(n * 0.8)) === right.slice(0, Math.ceil(n * 0.8));
}

function parentheticalAlternative (item) {
  if (isMultipleChoice(item) || LEADING_CHOICE.test(item.answerline)) return null;
  if (item.parsed.alternates.length > 0) return null;
  const main = item.parsed.main || '';
  const match = main.match(/^(.*\S)\s+\(([^()]+)\)\s*$/);
  if (!match) return null;
  const before = match[1].trim();
  let content = match[2].trim();
  const suffix = content.match(/^(.+?)\s+also accepted$/i);
  if (suffix) content = suffix[1].trim();

  if (/[(),;=+/*\\`]/.test(before)) return null;
  if (!/[A-Za-z]/.test(before) || /\d/.test(before)) return null;
  if (/\b(?:and|or|only|all|both)\b/i.test(before)) return null;
  if (!isOptionalParenContent(content)) return null;
  if (/[=^*/\\[\]{}<>+−]/.test(content)) return null;
  if (/\d/.test(content) && !isFormula(content)) return null;
  if (/[a-z]{2,}-/.test(content) || /-[a-z]{2,}/.test(content) || /^[a-z]+-[a-z]/i.test(content)) return null;
  if (BAD_PAREN_WORD.test(content)) return null;
  if (GENERIC_PAREN.test(content) || ROMAN_PAREN.test(content)) return null;
  if (/(?:read|pronounced?|say)\s*:/i.test(content)) return null;
  if (content.length > 40 || content.split(/\s+/).length > 5) return null;

  const beforeWords = before.split(/\s+/).filter(Boolean);
  const contentWords = content.split(/\s+/).filter(Boolean);
  if (beforeWords.length === 1 && contentWords.length === 1) {
    if (!(/^[A-Z][a-z]?$/.test(content) || isAbbrev(content) || isFormula(content) || isSimilar(before, content))) {
      return null;
    }
  }
  return { before, content };
}

// ── 1. Official answer fails its own grader ──────────────────────────────────

const officialFailures = [];
for (const item of items) {
  const isMC = isMultipleChoice(item);
  const letter = isMC ? leadingChoice(item.answerline) : null;
  const officialGiven = isMC ? (letter || item.parsed.main) : item.parsed.main;
  const result = checkAnswer(item.answerline, officialGiven, {
    category: item.category,
    question: item.question,
    gradingMode: 'regular'
  });
  if (result.directive !== 'accept') {
    officialFailures.push({
      id: item.id,
      answerline: item.answerline,
      official: officialGiven,
      directive: result.directive
    });
  }
}

// ── 2. Listed accept variant fails the grader ────────────────────────────────

const variantFailures = [];
let variantCount = 0;
for (const item of items) {
  for (const variant of item.parsed.alternates || []) {
    variantCount++;
    const result = checkAnswer(item.answerline, variant, {
      category: item.category,
      question: item.question,
      gradingMode: 'regular'
    });
    if (result.directive !== 'accept') {
      variantFailures.push({
        id: item.id,
        answerline: item.answerline,
        variant,
        directive: result.directive
      });
    }
  }
}

// ── 3. Cross-question ambiguity ──────────────────────────────────────────────
// For an answerline with multiple listed variants, find another question's
// official main answer that the grader accepts for two or more of those
// variants when each variant is checked on its own. Candidates are picked by
// an exact normalised index of accept variants, so no all-pairs scan is needed.

const byMainKey = new Map();
for (const item of items) {
  const key = collisionKey(item.parsed.main);
  if (!key) continue;
  if (!byMainKey.has(key)) byMainKey.set(key, []);
  byMainKey.get(key).push(item);
}

const ambiguous = [];
for (const item of items) {
  const alternates = item.parsed.alternates || [];
  if (alternates.length === 0) continue;
  const forms = [item.parsed.main, ...alternates].filter(Boolean);
  const otherIds = new Set();
  for (const variant of alternates) {
    const key = collisionKey(variant);
    if (key.length < 4 || /^\d+$/.test(key)) continue;
    for (const other of byMainKey.get(key) || []) {
      if (other.id !== item.id) otherIds.add(other);
    }
  }
  for (const other of otherIds) {
    const matched = forms.filter(form =>
      checkAnswer(form, other.parsed.main, {
        category: other.category,
        gradingMode: 'regular'
      }).directive === 'accept'
    );
    if (matched.length >= 2) {
      ambiguous.push({
        id: item.id,
        answerline: item.answerline,
        otherId: other.id,
        otherAnswer: other.parsed.main,
        matched
      });
    }
  }
}

// ── 4a. Dead accept entries after normalisation ──────────────────────────────

const deadEntries = [];
for (const item of items) {
  const forms = [
    ['main', item.parsed.main],
    ...(item.parsed.alternates || []).map((value, index) => [`accept[${index}]`, value])
  ];
  const seen = new Map();
  for (const [label, value] of forms) {
    const key = normalizeVariant(value);
    if (!key) continue;
    if (seen.has(key)) {
      deadEntries.push({
        id: item.id,
        answerline: item.answerline,
        entry: value,
        entryIndex: label.startsWith('accept') ? Number(label.slice(7, -1)) : null,
        duplicateOf: seen.get(key).value,
        duplicateOfSource: seen.get(key).label
      });
    } else {
      seen.set(key, { label, value });
    }
  }
}

// ── 4b. Parenthetical alternatives with no accept list ───────────────────────

const parentheticals = [];
for (const item of items) {
  if (parentheticalAlternative(item)) {
    parentheticals.push({
      id: item.id,
      answerline: item.answerline,
      main: item.parsed.main
    });
  }
}

// ── Output ───────────────────────────────────────────────────────────────────

const report = {
  itemsScanned: items.length,
  acceptVariantsChecked: variantCount,
  kind1OfficialFailures: officialFailures,
  kind2VariantFailures: variantFailures,
  kind3Ambiguous: ambiguous,
  kind4DeadAcceptEntries: deadEntries,
  kind4ParentheticalAlternatives: parentheticals
};

if (JSON_OUT) {
  console.log(JSON.stringify(report, null, 2));
} else {
  const printList = (title, list, format) => {
    console.log(`\n${title}: ${list.length}`);
    for (const row of list.slice(0, MAX_SHOWN)) console.log(`  - ${format(row)}`);
    if (list.length > MAX_SHOWN) console.log(`  ... and ${list.length - MAX_SHOWN} more`);
  };

  console.log('Answer data audit (read-only)');
  console.log(`Items scanned: ${items.length}`);
  console.log(`Accept variants checked: ${variantCount}`);

  printList('1. Official answer fails own grader', officialFailures,
    row => `${row.id} | ${row.answerline}`);
  printList('2. Accept variant fails grader', variantFailures,
    row => `${row.id} | variant ${JSON.stringify(row.variant)} | ${row.answerline}`);
  printList('3. Ambiguous: other answer matches two or more listed variants', ambiguous,
    row => `${row.id} <- ${row.otherId} (${row.otherAnswer}) | matched ${row.matched.join(' / ')}`);
  printList('4a. Dead accept entries after normalisation', deadEntries,
    row => `${row.id} | ${JSON.stringify(row.entry)} duplicates ${JSON.stringify(row.duplicateOf)} | ${row.answerline}`);
  printList('4b. Parenthetical alternatives with no accept list', parentheticals,
    row => `${row.id} | ${row.answerline}`);
}
