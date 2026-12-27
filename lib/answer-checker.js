// Science Bowl answer checker.
//
// Grades short-answer, computation and multiple-choice answers:
//   - Multiple choice: per rule 3-3 a player may give the letter (W, X, Y or
//     Z) or the text of the choice. Both are accepted; a wrong letter is a
//     reject.
//   - Computation: numeric equality. "1/2", "0.5", "50%", "twenty five",
//     "2.5 × 10^3" and "2500" compare by value, and units may be left out
//     (rule A-2h). Answers must be exact, not rounded approximations.
//   - Chemical formulas and equations: subscripts, superscripts and spacing
//     are ignored, so H₂SO₄, H2SO4 and h2so4 are the same answer.
//   - Short answer: the usual answerline directives ([prompt on …],
//     [do not accept …]), answer lists, and close-spelling tolerance.
//
// Science Bowl answer checking: multiple choice, short answer, computation,
// numeric values, chemical formulas and answerline directives.

import qbCheckAnswer from 'qb-answer-checker';
import { distance } from 'damerau-levenshtein-js';
import numberToWords from 'number-to-words';
import { parseMultipleChoice, choiceLetter } from './science-bowl.js';

const { toWords } = numberToWords;

function stripHtml (s) {
  return String(s ?? '')
    .replace(/<\/?[A-Za-z][^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

// Lowercase, drop diacritics (Schrödinger -> schrodinger), normalise quotes
// and dashes.
function stripDiacritics (s) {
  return String(s ?? '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[“”„‟❝❞\"]/g, '"')
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[−–—]/g, '-');
}

const SUPERSCRIPTS = '⁰¹²³⁴⁵⁶⁷⁸⁹';
const SUBSCRIPTS = '₀₁₂₃₄₅₆₇₈₉';

function expandScripts (s) {
  return String(s)
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]/g, ch => '^' + SUPERSCRIPTS.indexOf(ch))
    .replace(/[₀₁₂₃₄₅₆₇₈₉]/g, ch => SUBSCRIPTS.indexOf(ch));
}

// ── Number reading ──────────────────────────────────────────────────────────

const NUMBER_WORDS = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
  fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60,
  seventy: 70, eighty: 80, ninety: 90
};
const SCALES = { hundred: 100, thousand: 1000, million: 1e6, billion: 1e9, trillion: 1e12 };

// Convert a run of English number words to a number. Returns null when the
// words do not form a number. "three point one four" -> 3.14.
export function wordsToNumber (text) {
  const tokens = String(text ?? '').toLowerCase().trim().split(/[\s-]+/).filter(Boolean);
  if (tokens.length === 0) return null;
  let sign = 1;
  let i = 0;
  if (tokens[i] === 'negative' || tokens[i] === 'minus') { sign = -1; i++; }
  let total = 0;
  let current = 0;
  let seen = false;
  let fraction = '';
  for (; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok === 'point' || tok === 'dot') {
      if (!seen) return null;
      for (i++; i < tokens.length; i++) {
        const digit = NUMBER_WORDS[tokens[i]];
        if (digit === undefined || digit > 9) return null;
        fraction += String(digit);
      }
      break;
    }
    if (tok === 'and') continue;
    const FRACTION_WORDS = ['half', 'quarter', 'quarters', 'fourth', 'fourths', 'third', 'thirds'];
    if ((tok === 'a' || tok === 'an') && FRACTION_WORDS.includes(tokens[i + 1])) continue;
    // Fraction words: "one half" is 1/2 and "three quarters" is 3/4, but
    // "one and a half" is 1.5 and "half" alone is 0.5.
    const fracDenom = (tok === 'half') ? 2
      : (tok === 'quarter' || tok === 'quarters' || tok === 'fourth' || tok === 'fourths') ? 4
        : (tok === 'third' || tok === 'thirds') ? 3 : null;
    if (fracDenom) {
      const prev = tokens[i - 1];
      const prevWord = prev && NUMBER_WORDS[prev] !== undefined;
      if (current > 0 && prevWord) current = current / fracDenom;
      else current += 1 / fracDenom;
      seen = true;
      continue;
    }
    if (NUMBER_WORDS[tok] !== undefined) {
      const n = NUMBER_WORDS[tok];
      if (n >= 20 && current % 10 === 0 && current > 0 && current < 20) current += n;
      else current += n;
      seen = true;
      continue;
    }
    if (SCALES[tok]) {
      if (!seen) return null;
      if (tok === 'hundred') current = (current || 1) * 100;
      else { total += (current || 1) * SCALES[tok]; current = 0; }
      continue;
    }
    if (tok === 'over' || tok === 'divided') {
      // "three over four" / "three divided by four"
      const j = tokens[i] === 'divided' ? i + 2 : i + 1;
      const denom = wordsToNumber(tokens.slice(j).join(' '));
      if (denom) return sign * (total + current) / denom;
      return null;
    }
    return null;
  }
  if (!seen) return null;
  const value = total + current;
  const textValue = fraction ? `${value}.${fraction}` : String(value);
  return sign * Number(textValue);
}

// Turn number words in a mixed string into digits, e.g. "twenty five newtons"
// -> "25 newtons". Runs of number words are replaced; other words stay.
function foldNumberWords (text) {
  const tokens = String(text).split(/\s+/);
  const out = [];
  let run = [];
  const flush = () => {
    if (run.length === 0) return;
    const joined = run.join(' ');
    const value = wordsToNumber(joined);
    out.push(value === null ? joined : String(value));
    run = [];
  };
  const FRACTION_WORDS = ['half', 'quarter', 'quarters', 'fourth', 'fourths', 'third', 'thirds'];
  for (let ti = 0; ti < tokens.length; ti++) {
    const tok = tokens[ti];
    const lower = tok.toLowerCase().replace(/[.,;:!?]+$/, '');
    const punct = tok.slice(lower.length);
    const nextLower = (tokens[ti + 1] || '').toLowerCase().replace(/[.,;:!?]+$/, '');
    const isNumberWord = NUMBER_WORDS[lower] !== undefined || SCALES[lower] || lower === 'point' ||
      lower === 'negative' || lower === 'minus' || lower === 'half' || lower === 'quarter' ||
      lower === 'quarters' || lower === 'fourth' || lower === 'fourths' || lower === 'third' ||
      lower === 'thirds' ||
      ((lower === 'a' || lower === 'an') && run.length > 0 && FRACTION_WORDS.includes(nextLower));
    if (isNumberWord) {
      run.push(lower);
      if (punct) { flush(); }
    } else {
      // "and" inside a number ("one hundred and five") stays in the run;
      // otherwise it ends it. "a" before a fraction ("one and a half") does too.
      if (lower === 'and' && run.length > 0) { run.push('and'); continue; }
      flush();
      out.push(tok);
    }
  }
  flush();
  return out.join(' ');
}

// Parse a numeric expression at the start of a string. Units may follow.
// Returns { value, rest } or null.
function parseNumericExpression (raw) {
  let s = expandScripts(stripDiacritics(raw)).trim();
  if (!s) return null;
  s = s.replace(/,/g, '');

  // "3.0 × 10^8", "3 x 10^8", "10^8", "3e8"
  s = s.replace(/(\d(?:\.\d+)?)\s*(?:×|x|\*|·|times)\s*10\s*\^?\s*\(?\s*([+-]?\d+)\s*\)?/g, '$1e$2');
  s = s.replace(/(?<![0-9.e])10\s*\^\s*\(?\s*([+-]?\d+)\s*\)?/g, '1e$1');

  // Percent is a unit for value comparison: 50% == 50 (units are optional per
  // rule A-2h, which also lets "50 percent" match "50").
  const percent = /\bpercent\b/.test(s);
  if (percent) s = s.replace(/\bpercent\b/g, ' ').trim();

  let m = s.match(/^([+-]?)(\d+)\s+(\d+)\s*\/\s*(\d+)(.*)$/);
  if (m) {
    const [, sign, whole, num, den, rest] = m;
    if (Number(den) === 0) return null;
    return { value: (sign === '-' ? -1 : 1) * (Number(whole) + Number(num) / Number(den)), rest: rest.trim() };
  }
  m = s.match(/^([+-]?)(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)(.*)$/);
  if (m) {
    const [, sign, num, den, rest] = m;
    if (Number(den) === 0) return null;
    return { value: (sign === '-' ? -1 : 1) * (Number(num) / Number(den)), rest: rest.trim() };
  }
  m = s.match(/^([+-]?)((?:\d+(?:\.\d+)?|\.\d+))(?:\s*e\s*([+-]?\d+))?(.*)$/);
  if (m) {
    const [, sign, num, exp, rest] = m;
    if (Number(num) === 0 && exp === undefined) return { value: 0, rest: rest.trim() };
    const value = Number(`${sign}${num}${exp !== undefined ? 'e' + exp : ''}`);
    if (!Number.isFinite(value)) return null;
    return { value, rest: rest.trim() };
  }
  return null;
}

const UNIT_WORDS = new Set([
  'm', 'meter', 'meters', 'metre', 'metres', 'cm', 'mm', 'km', 'nm', 'km', 'kg', 'g', 'gram', 'grams',
  'mg', 's', 'sec', 'secs', 'second', 'seconds', 'ms', 'min', 'mins', 'minute', 'minutes', 'h', 'hr',
  'hrs', 'hour', 'hours', 'l', 'liter', 'liters', 'litre', 'litres', 'ml', 'mol', 'mols', 'mole', 'moles',
  'k', 'kelvin', 'kelvins', 'c', 'celsius', 'f', 'fahrenheit', 'j', 'joule', 'joules', 'kj', 'mj', 'n',
  'newton', 'newtons', 'pa', 'pascal', 'pascals', 'kpa', 'w', 'watt', 'watts', 'kw', 'v', 'volt', 'volts',
  'a', 'amp', 'amps', 'ampere', 'amperes', 'hz', 'hertz', 'coulomb', 'coulombs', 'ohm', 'ohms', 'tesla',
  'teslas', 'weber', 'webers', 'henry', 'henrys', 'henries', 'farad', 'farads', 'siemens', 'degree',
  'degrees', 'radian', 'radians', 'atmosphere', 'atmospheres', 'atm', 'bar', 'bars', 'torr', 'mmhg',
  'molar', 'm', 'moles', 'per', 'squared', 'cubed', 'square', 'cubic', 'unit', 'units', 'amu', 'ev',
  'mev', 'kev', 'gev', 'light', 'year', 'years', 'ly', 'au', 'parsec', 'parsecs'
]);

function unitLike (rest) {
  const trimmed = rest.trim();
  if (!trimmed) return true;
  // A unit may carry an exponent (m/s^2, m s^-2, cm³) but no other numbers.
  const bare = trimmed.replace(/\^\s*[+-]?\d+/g, '').replace(/[²³]/g, '');
  if (/\d/.test(bare)) return false;
  const words = bare.split(/[\s./·]+/).filter(Boolean);
  return words.every(w => UNIT_WORDS.has(w) || /^[a-zµ°%·.()-]+$/i.test(w));
}

/**
 * Numeric value of an answer, or null when it is not a number. Accepts
 * digits, number words, fractions, mixed numbers, scientific notation and a
 * trailing unit.
 */
function numericMeta (input) {
  if (typeof input !== 'string' || !input.trim()) return null;
  const raw = stripHtml(input);
  const folded = foldNumberWords(stripDiacritics(raw));
  const parsed = parseNumericExpression(folded);
  if (!parsed) return null;
  if (!unitLike(parsed.rest)) return null;
  const percent = /%|\bpercent\b/i.test(raw);
  return { value: parsed.value, percent };
}

export function numericValue (input) {
  const meta = numericMeta(input);
  return meta ? meta.value : null;
}

function numbersEqual (a, b) {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  if (a === b) return true;
  const scale = Math.max(1, Math.abs(a), Math.abs(b));
  return Math.abs(a - b) <= 1e-9 * scale;
}

// Numbers match when they have the same value. A percent sign may either be a
// unit ("50" and "50%") or mean the fraction ("0.5" and "50%"), so both
// readings are accepted.
function numericMatch (a, b) {
  const A = numericMeta(a);
  const B = numericMeta(b);
  if (!A || !B) return false;
  if (numbersEqual(A.value, B.value)) return true;
  if (A.percent !== B.percent) {
    if (A.percent && numbersEqual(A.value / 100, B.value)) return true;
    if (B.percent && numbersEqual(A.value, B.value / 100)) return true;
  }
  return false;
}

// ── Text and formula keys ───────────────────────────────────────────────────

// Canonical form for scientific text: diacritics stripped, number words
// folded to digits, punctuation dropped. Used as an additive exact-match
// path ("twenty five" == "25", "sodium chloride" == "Sodium Chloride").
function textKey (s) {
  return foldNumberWords(stripDiacritics(stripHtml(s)))
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Chemical formulas and equations: sub/superscripts fold to digits, spaces
// and reaction arrows are normalised, state labels like (aq) are dropped.
export function normalizeFormula (s) {
  return expandScripts(stripDiacritics(stripHtml(s)))
    .replace(/\^(\d)/g, '$1')
    .replace(/\((?:aq|s|l|g)\)/g, '')
    .replace(/\s+/g, '')
    .replace(/[·•]/g, '.')
    .replace(/(?:-->|->|→|⟶|⇒|=>|==>)/g, '=')
    .replace(/[^a-z0-9().=+\-]/g, '');
}

function looksLikeFormula (s) {
  const t = stripHtml(s).trim();
  return t.length >= 2 && t.length <= 24 && !/\s/.test(t) &&
    /^[A-Za-z0-9()+\-.=]+$/.test(t) && /\d/.test(t) && /[A-Z]/.test(t);
}

// Common typed forms of symbolic math answers: 2π/3 and 2pi/3 should match,
// as should -√2/2 and -sqrt(2)/2. Only used as an extra exact-key check.
function symbolicKey (s) {
  return stripHtml(s).toLowerCase()
    .replace(/[−–—]/g, '-')
    .replace(/π/g, 'pi')
    .replace(/√/g, 'sqrt')
    .replace(/\s+/g, '')
    .replace(/sqrt\(([^()]*)\)/g, 'sqrt$1');
}

// ── Sentence matching (definitions, laws, long answers) ─────────────────────

function sentenceTokens (s) {
  return stripDiacritics(stripHtml(s))
    .replace(/[^a-z0-9\s']/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function tokenMatches (ansTok, userTok) {
  if (ansTok === userTok) return true;
  if (ansTok.length < 7) return false;
  return distance(ansTok, userTok) <= 1;
}

// Every answer token must appear in the user's answer. Small function words
// can be left out. Used only for long sentence-shaped answers.
function sentenceMatch (ansTokens, userTokens) {
  const optional = new Set(['the', 'a', 'an', 'of', 'to', 'in', 'is', 'are', 'and', 'or']);
  const required = ansTokens.filter(t => !optional.has(t));
  const pool = userTokens.slice();
  if (required.length === 0) return false;
  for (const ansTok of required) {
    const idx = pool.findIndex(t => tokenMatches(ansTok, t));
    if (idx === -1) return false;
    pool.splice(idx, 1);
  }
  return pool.length <= 2;
}

function wordCount (s) {
  return s.split(/\s+/).filter(Boolean).length;
}

function isSentenceShape (alt) {
  const words = wordCount(alt);
  const commas = (alt.match(/,/g) || []).length;
  return words >= 4 && commas * 2 < words;
}

// ── Answerline expansion ────────────────────────────────────────────────────

function mainSection (answerline) {
  return String(answerline)
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// {A / B // C}: alternatives inside braces. Every combination is produced.
function expandBraces (s) {
  const m = s.match(/\{([^{}]+)\}/);
  if (!m) return [s];
  const before = s.slice(0, m.index);
  const after = s.slice(m.index + m[0].length);
  const alts = m[1].split(/\/+/).map(x => x.trim()).filter(Boolean);
  const tails = expandBraces(after);
  const out = [];
  for (const alt of alts) for (const tail of tails) out.push(before + alt + tail);
  return out;
}

// (Optional) text yields the answer with and without it. Directives such as
// "(accept …)" or "(prompt on …)" are dropped, not optionalised.
function expandParens (s) {
  const m = s.match(/\(([^)]+)\)/);
  if (!m) return [s];
  const content = m[1].trim();
  const before = s.slice(0, m.index);
  const after = s.slice(m.index + m[0].length);
  if (/^(prompt|reject|accept|do not accept|anti-?prompt|on)\b/i.test(content)) {
    return expandParens((before + after).replace(/\s+/g, ' '));
  }
  const withSrc = (before + content + after).replace(/\s+/g, ' ');
  const withoutSrc = (before + after).replace(/\s+/g, ' ');
  const out = [...expandParens(withSrc), ...expandParens(withoutSrc)];
  // A parenthetical alternate such as "Sodium chloride (NaCl)" or
  // "DNA (deoxyribonucleic acid)" can be given on its own.
  const isAbbrevOrFormula = !/\s/.test(content) && /[A-Za-z]/.test(content) &&
    /^(?:[A-Z][a-z]?\d*|[()+-]|\d)+$/.test(content) && /[A-Z]/.test(content);
  if (looksLikeFormula(content) || isAbbrevOrFormula) out.push(...expandParens(content));
  return out;
}

function candidateForms (answerline, single = false) {
  const main = mainSection(answerline);
  const seen = new Set();
  const out = [];
  const add = source => {
    const push = value => {
      const cleaned = value.replace(/\s+/g, ' ').trim();
      if (cleaned && !seen.has(cleaned)) {
        seen.add(cleaned);
        out.push(cleaned);
      }
    };
    // Parentheses in a chemical formula (Ca(OH)2) are part of the answer,
    // not optional text.
    for (const braceVar of expandBraces(source)) {
      if (looksLikeFormula(braceVar) && /\([A-Za-z0-9]+\)\d*/.test(braceVar)) {
        push(braceVar);
        continue;
      }
      for (const final of expandParens(braceVar)) push(final);
    }
  };
  add(main);
  if (!single) {
    // '/' separates alternatives; ',' separates alternatives only when every
    // piece is short (a comma list, not sentence punctuation).
    for (const braced of expandBraces(main)) {
      const slashParts = braced.split('/').map(s => s.trim()).filter(Boolean);
      for (const part of slashParts) {
        for (const orPart of splitTopLevelOr(part)) {
          const pieces = orPart.split(',').map(s => s.trim()).filter(Boolean);
          if (pieces.length > 1 && pieces.every(p => wordCount(p) < 4)) {
            for (const piece of pieces) add(piece);
          } else {
            add(orPart);
          }
        }
      }
    }
  }
  return out;
}

// ── Multiple choice ─────────────────────────────────────────────────────────

const OPTIONAL_WORDS = new Set(['the', 'a', 'an', 'of', 'to', 'in', 'on', 'and', 'or', 'for', 'by', 'with']);

function stemWord (word) {
  return word.length > 3 ? word.replace(/(?:es|s)$/i, '') : word;
}

// Every content word of a multi-word candidate must be in the answer. This
// stops a single shared word ("plate") from accepting "plate tectonics".
function allWordsPresent (candidate, given) {
  const candWords = textKey(candidate).split(' ').filter(w => w && !OPTIONAL_WORDS.has(w));
  if (candWords.length < 2) return true;
  const givenWords = new Set(textKey(given).split(' ').filter(Boolean));
  const givenStems = new Set([...givenWords].map(stemWord));
  return candWords.every(w => givenWords.has(w) || givenStems.has(stemWord(w)));
}

// One wrong letter is tolerated in both grading modes, for alphabetic answers
// only. Digits are never fuzzed: 23 and 24 are different answers. Very short
// answers (one or two letters) are also excluded, since a single edit changes
// the whole answer there.
function oneLetterApart (candidate, given) {
  const a = strictKey(candidate);
  const b = strictKey(given);
  if (!a || !b || a === b) return false;
  if (!/^[a-z ]+$/.test(a) || !/^[a-z ]+$/.test(b)) return false;
  if (Math.max(a.length, b.length) < 3) return false;
  try {
    return distance(a, b) === 1;
  } catch {
    return false;
  }
}

// ── Regular-mode leniency ───────────────────────────────────────────────────
// Strict mode never uses these helpers. They cover filler wording at the
// front of an answer, simple verb forms, list separators, and a short final
// verb phrase of a short official answer. Opposites stay distinct because
// verb forms only match when they share the same base word.

const LEADING_FILLER = new Set(['it', 'they', 'this', 'that', 'the', 'a', 'an']);
const FUNCTION_WORDS = new Set([
  'the', 'a', 'an', 'it', 'they', 'this', 'that', 'these', 'those', 'he', 'she',
  'we', 'i', 'you', 'will', 'would', 'can', 'could', 'may', 'might', 'shall',
  'should', 'do', 'does', 'did', 'is', 'are', 'was', 'were', 'be', 'been',
  'being', 'am', 'has', 'have', 'had', 'of', 'to', 'in', 'on', 'at', 'by', 'for',
  'from', 'with', 'and', 'or', 'but', 'so', 'if', 'then', 'than', 'as', 'not',
  'no', 'yes', 'into', 'over', 'under', 'about'
]);

function verbForms (word) {
  const forms = new Set([word]);
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) {
    forms.add(word.slice(0, -1));
    if (word.endsWith('es')) forms.add(word.slice(0, -2));
  }
  if (word.length > 4 && word.endsWith('ies')) forms.add(word.slice(0, -3) + 'y');
  if (word.length > 5 && word.endsWith('ing')) {
    const stem = word.slice(0, -3);
    forms.add(stem);
    forms.add(stem + 'e');
    if (/([b-df-hj-np-tv-z])\1$/.test(stem)) forms.add(stem.slice(0, -1));
  }
  if (word.length > 4 && word.endsWith('ed')) {
    const stem = word.slice(0, -2);
    forms.add(stem);
    forms.add(stem + 'e');
    if (/([b-df-hj-np-tv-z])\1$/.test(stem)) forms.add(stem.slice(0, -1));
  }
  return forms;
}

function sameWordForm (a, b) {
  if (a === b) return true;
  if (a.length < 4 || b.length < 4) return false;
  const forms = verbForms(a);
  for (const form of verbForms(b)) if (forms.has(form)) return true;
  return false;
}

function relaxedTokens (s) {
  const tokens = textKey(s).split(' ').filter(Boolean);
  while (tokens.length > 0 && LEADING_FILLER.has(tokens[0])) tokens.shift();
  if (tokens[0] === 'will') tokens.shift();
  return tokens;
}

function hasMeaningfulToken (tokens) {
  return tokens.some(t => t.length >= 2 && /[a-z]/.test(t) && !FUNCTION_WORDS.has(t));
}

// Case a: leading filler words (it, they, this, that, the, a, an), an
// optional "will", and simple verb forms (-s, -es, -ing, -ed) when the rest
// of the answer matches word for word.
function relaxedWordsMatch (candidate, given) {
  const cand = relaxedTokens(candidate);
  const giv = relaxedTokens(given);
  if (cand.length === 0 || giv.length === 0 || cand.length !== giv.length) return false;
  if (!hasMeaningfulToken(giv)) return false;
  return cand.every((tok, i) => sameWordForm(tok, giv[i]));
}

// Case c: the typed answer is the whole final phrase of a short official
// answer whose last word is a verb form ("increases" for "pH increases").
// One-letter answers and stopwords are never accepted on their own.
function finalPhraseMatch (candidate, given) {
  const cand = textKey(candidate).split(' ').filter(Boolean);
  if (cand.length < 2 || cand.length > 5) return false;
  const giv = relaxedTokens(given);
  if (giv.length === 0 || giv.length >= cand.length) return false;
  if (!hasMeaningfulToken(giv)) return false;
  if (giv.some(t => t.length < 2)) return false;
  if (!/[a-z]/i.test(given)) return false;
  const last = cand[cand.length - 1];
  const verbLike = verbForms(last).size > 1 || cand.includes('will') || cand.includes('would') ||
    cand.includes('can') || ['increase', 'decrease', 'rise', 'fall', 'grow', 'drop'].includes(last);
  if (!verbLike) return false;
  const tail = cand.slice(cand.length - giv.length);
  return tail.every((tok, i) => sameWordForm(tok, giv[i]));
}

// Case b: ordered lists where "1 and 2", "1, 2", "1,2", "1 & 2",
// "1; 2" and "1 2" compare as the same list. Whitespace-only lists are
// allowed only when every item is numeric, so phrases stay phrases.
function listItems (s) {
  const base = foldNumberWords(stripDiacritics(stripHtml(s))).toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[.!?]+$/g, '')
    .trim();
  if (!base) return null;
  let parts;
  if (/[,;]/.test(base) || /\band\b/.test(base)) {
    parts = base.split(/\s*(?:,|;|\band\b)\s*/i)
      .map(p => p.replace(/[^a-z0-9\s.+\-]/g, ' ').replace(/\s+/g, ' ').trim())
      .filter(Boolean);
  } else {
    const spaced = base.replace(/[^a-z0-9\s.+\-]/g, ' ').replace(/\s+/g, ' ').trim();
    const tokens = spaced ? spaced.split(/\s+/) : [];
    if (!(tokens.length >= 2 && tokens.every(t => numericValue(t) !== null))) return spaced ? [spaced] : [];
    parts = tokens;
  }
  return parts;
}

function itemMatches (a, b) {
  const aNum = numericValue(a);
  const bNum = numericValue(b);
  if (aNum !== null || bNum !== null) return aNum !== null && bNum !== null && numbersEqual(aNum, bNum);
  return relaxedWordsMatch(a, b) || textKey(a) === textKey(b);
}

function listMatch (candidate, given, anyOrder = false) {
  const cand = listItems(candidate);
  const giv = listItems(given);
  if (!cand || !giv || cand.length < 2 || giv.length < 2 || cand.length !== giv.length) return false;
  if (!giv.some(item => numericValue(item) !== null || hasMeaningfulToken(relaxedTokens(item)) || /^[a-z0-9]$/i.test(item))) return false;
  if (!anyOrder) return cand.every((item, i) => itemMatches(item, giv[i]));
  const used = new Array(cand.length).fill(false);
  for (const item of giv) {
    const idx = cand.findIndex((c, i) => !used[i] && itemMatches(c, item));
    if (idx === -1) return false;
    used[idx] = true;
  }
  return true;
}

// Same short list items in a different order. Used to keep reversed lists
// wrong in regular mode even when the fuzzy library would ignore order.
function listReordered (candidate, given) {
  const cand = listItems(candidate);
  const giv = listItems(given);
  if (!cand || !giv || cand.length < 2 || cand.length !== giv.length || cand.length > 8) return false;
  if (wordCount(candidate) > 12 || wordCount(given) > 12) return false;
  if (cand.every((item, i) => itemMatches(item, giv[i]))) return false;
  if (!listMatch(candidate, given, true)) return false;
  return true;
}

function relaxedSingleMatch (candidate, given, options = {}) {
  if (relaxedWordsMatch(candidate, given)) return true;
  if (finalPhraseMatch(candidate, given)) return true;
  return listMatch(candidate, given, options.anyOrder === true);
}

function singleAnswerMatches (candidate, given, options = {}) {
  const candKey = textKey(candidate);
  const givenKey = textKey(given);
  if (candKey && candKey === givenKey) return true;
  // Spacing-only differences: "photo synthesis" == "photosynthesis".
  if (candKey.length >= 4 && candKey.replace(/ /g, '') === givenKey.replace(/ /g, '')) return true;
  if (numericMatch(candidate, given)) return true;
  if (looksLikeFormula(candidate) && normalizeFormula(candidate) === normalizeFormula(given)) return true;
  if (oneLetterApart(candidate, given)) return true;
  if (relaxedSingleMatch(candidate, given, options)) return true;
  if (!allWordsPresent(candidate, given)) return false;
  const res = qbCheck(candidate, given);
  return res.directive === 'accept';
}

// ── Official answerline parsing ─────────────────────────────────────────────
// Answerlines can carry official alternates with "(ACCEPT: …)",
// "(ALSO ACCEPT: …)", a bare "ALSO ACCEPT: …" tail, or "OR" inside those
// clauses. Both grading modes accept the main answer and those official
// alternates; the strict mode accepts nothing else.

function scanTopLevelGroups (text) {
  const groups = [];
  const stack = [];
  let topStart = -1;
  let topOpen = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '(' || ch === '[') {
      if (stack.length === 0) {
        topStart = i;
        topOpen = ch;
      }
      stack.push(ch);
    } else if (ch === ')' || ch === ']') {
      if (stack.length === 0) continue;
      const open = stack.pop();
      const matches = (open === '(' && ch === ')') || (open === '[' && ch === ']');
      if (matches && stack.length === 0) {
        groups.push({ start: topStart, end: i + 1, open: topOpen, inner: text.slice(topStart + 1, i) });
      }
    }
  }
  return groups;
}

const INSTRUCTION_PAREN = /^(?:read\s+as|note\b|solution\b|soln\b|in\s+any\s+order|in\s+this\s+order|either\s+order|must\s+(?:give|be|include|state)\b|do\s+not\s+accept|anti-?prompt|prompt\b|also\s+accept|accept\b)/i;

// Remove parenthetical instructions such as "(read as: …)", "(IN ANY ORDER)"
// and "(NOTE: …)" without touching formula parentheses like Ca(OH)2.
function stripInstructionParens (text) {
  let current = String(text ?? '');
  let changed = true;
  while (changed) {
    changed = false;
    const groups = scanTopLevelGroups(current);
    let out = '';
    let cursor = 0;
    for (const group of groups) {
      if (!INSTRUCTION_PAREN.test(group.inner.trim())) continue;
      out += current.slice(cursor, group.start) + ' ';
      cursor = group.end;
      changed = true;
    }
    out += current.slice(cursor);
    current = out.replace(/\s+/g, ' ').trim();
  }
  return current;
}

function splitAcceptedForms (text) {
  let source = stripHtml(String(text ?? '')).replace(/^[\s:]+/, '').trim();
  if (!source) return [];
  source = stripInstructionParens(source);
  const out = [];
  const add = value => {
    const cleaned = String(value ?? '')
      .replace(/^[\s:]+/, '')
      .replace(/^[\s"'“”‘’]+|[\s"'“”‘’]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned && !out.includes(cleaned)) out.push(cleaned);
  };
  const orPieces = source.split(/\s*;\s*/).flatMap(part => part.split(/\s+or\s+/i));
  for (const piece of orPieces) {
    const commaParts = piece.split(/\s*,\s*/);
    if (commaParts.length > 1 && commaParts.every(p => p && wordCount(p) < 4 && /[a-z]/i.test(p))) {
      for (const part of commaParts) add(part);
    } else {
      add(piece);
    }
  }
  const slashOut = [];
  for (const item of out) {
    for (const part of item.split(/\s+\/\s+/)) {
      const cleaned = part.trim();
      if (cleaned && !slashOut.includes(cleaned)) slashOut.push(cleaned);
    }
  }
  return slashOut;
}

function parseAnswerline (answerline) {
  const raw = stripHtml(String(answerline ?? ''));
  const anyOrder = /\b(?:in\s+any\s+order|in\s+either\s+order|either\s+order)\b/i.test(raw);
  const directives = { accept: [], reject: [], prompt: [] };
  const add = (list, values) => {
    for (const value of values) if (value && !list.includes(value)) list.push(value);
  };
  const removeSpans = [];
  const groups = scanTopLevelGroups(raw);

  const consumeGroup = inner => {
    const text = inner.trim();
    if (!text) return false;
    const segments = text.split(/;\s*(?=(?:do\s+not\s+accept|also\s+accept|accept\b|anti-?prompt|prompt\s+on|prompt\b|reject\b))/i);
    let handled = false;
    for (const segment of segments) {
      const part = segment.trim();
      if (!part) continue;
      const m = part.match(/^(also\s+accept|accept|do\s+not\s+accept|anti-?prompt|prompt\s+on|prompt|reject)\b\s*:?\s*([\s\S]*)$/i);
      if (!m) continue;
      const kind = m[1].toLowerCase();
      const body = m[2].trim();
      if (kind === 'also accept' || kind === 'accept') {
        const rejectParts = body.split(/\bdo\s+not\s+accept\b\s*:?/i);
        add(directives.accept, splitAcceptedForms(rejectParts[0]));
        if (rejectParts.length > 1) add(directives.reject, splitAcceptedForms(rejectParts.slice(1).join(' ')));
      } else if (kind.includes('not') || kind === 'reject') {
        add(directives.reject, splitAcceptedForms(body));
      } else {
        for (const promptPart of body.split(';')) {
          const value = promptPart.trim().replace(/^on\s+/i, '');
          if (value) add(directives.prompt, [value]);
        }
      }
      handled = true;
    }
    return handled;
  };

  for (const group of groups) {
    if (consumeGroup(group.inner.trim())) removeSpans.push(group);
  }

  const groupSpans = groups.map(g => [g.start, g.end]);
  const insideGroup = index => groupSpans.some(([start, end]) => index >= start && index < end);
  const acceptRe = /\balso\s+accept\b\s*:?|\baccept\s*:/gi;
  let mainEnd = raw.length;
  let match;
  while ((match = acceptRe.exec(raw)) !== null) {
    if (insideGroup(match.index)) continue;
    const before = raw.slice(Math.max(0, match.index - 24), match.index);
    if (/\b(?:do\s+not|not)\s+$/i.test(before)) continue;
    mainEnd = Math.min(mainEnd, match.index);
    const rest = raw.slice(match.index + match[0].length);
    const rejectAt = rest.search(/\bdo\s+not\s+accept\b\s*:?/i);
    const acceptPart = rejectAt >= 0 ? rest.slice(0, rejectAt) : rest;
    const rejectPart = rejectAt >= 0 ? rest.slice(rejectAt) : '';
    add(directives.accept, splitAcceptedForms(acceptPart));
    if (rejectPart) {
      add(directives.reject, splitAcceptedForms(rejectPart.replace(/^do\s+not\s+accept\b\s*:?\s*/i, '')));
    }
    break;
  }

  let main = '';
  let cursor = 0;
  for (const group of removeSpans.slice().sort((a, b) => a.start - b.start)) {
    if (group.start >= mainEnd) break;
    main += raw.slice(cursor, Math.min(group.start, mainEnd)) + ' ';
    cursor = Math.min(group.end, mainEnd);
  }
  main += raw.slice(cursor, mainEnd);
  main = stripInstructionParens(main.replace(/\s+/g, ' ').trim());
  // Pronunciation guides like [GLEE-AL] are reading notes, not part of the
  // answer. Numeric brackets such as [-1, 3] stay part of the answer.
  let mainClean = '';
  let mainCursor = 0;
  for (const group of scanTopLevelGroups(main)) {
    if (group.open !== '[' || !/[A-Za-z]/.test(group.inner) || /,/.test(group.inner)) continue;
    mainClean += main.slice(mainCursor, group.start) + ' ';
    mainCursor = group.end;
  }
  mainClean += main.slice(mainCursor);
  main = mainClean.replace(/\s+/g, ' ').trim();

  return {
    main,
    alternates: directives.accept.slice(),
    rejects: directives.reject.slice(),
    prompts: directives.prompt.slice(),
    anyOrder,
    directives
  };
}

// Strict comparison ignores capitalisation, diacritics and formatting, but
// keeps words and word order, and does not fold number words or drop articles.
function strictKey (s) {
  return expandScripts(stripDiacritics(stripHtml(s)))
    .replace(/[¼½¾⅓⅔⅛⅜⅝⅞]/g, ch => ({ '¼': '1/4', '½': '1/2', '¾': '3/4', '⅓': '1/3', '⅔': '2/3', '⅛': '1/8', '⅜': '3/8', '⅝': '5/8', '⅞': '7/8' }[ch]))
    .replace(/π/g, 'pi')
    .replace(/√/g, 'sqrt')
    .replace(/[^a-z0-9\s+-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function strictSingleMatch (candidate, given) {
  const candKey = strictKey(candidate);
  const givenKey = strictKey(given);
  if (!candKey || !givenKey) return false;
  if (candKey === givenKey) return true;
  if (looksLikeFormula(candidate) && normalizeFormula(candidate) === normalizeFormula(given)) return true;
  return oneLetterApart(candidate, given);
}

// Reject directives are exact: no one-letter fuzz, and signs stay significant.
// Otherwise "DO NOT ACCEPT: SEM" would reject TEM, and "DO NOT ACCEPT: 5"
// would reject +5.
function rejectMatches (candidate, given) {
  const candKey = strictKey(candidate);
  const givenKey = strictKey(given);
  if (!candKey || !givenKey) return false;
  if (candKey === givenKey) return true;
  return looksLikeFormula(candidate) && normalizeFormula(candidate) === normalizeFormula(given);
}

// Remove a plain parenthetical alternate from the main text ("Sodium chloride
// (NaCl)" -> "Sodium chloride") but keep numeric/coefficient and formula
// parentheses such as (2/3) and Ca(OH)2.
function removeOptionalParens (text) {
  const groups = scanTopLevelGroups(text);
  let out = '';
  let cursor = 0;
  for (const group of groups) {
    if (group.open !== '(') continue;
    const before = text[group.start - 1] || '';
    const after = text[group.end] || '';
    const inner = group.inner.trim();
    const removable = /^[a-z\s]+$/i.test(inner) && /[a-z]/i.test(inner) &&
      !/[A-Za-z0-9]/.test(before) && !/[A-Za-z0-9]/.test(after);
    if (!removable) continue;
    out += text.slice(cursor, group.start) + ' ';
    cursor = group.end;
  }
  out += text.slice(cursor);
  return out.replace(/\s+/g, ' ').trim();
}

function splitTopLevelOr (text) {
  const groups = scanTopLevelGroups(text);
  const insideGroup = index => groups.some(g => index >= g.start && index < g.end);
  const re = /\s+or\s+/gi;
  const out = [];
  let cursor = 0;
  let match;
  while ((match = re.exec(text)) !== null) {
    if (insideGroup(match.index)) continue;
    out.push(text.slice(cursor, match.index));
    cursor = match.index + match[0].length;
  }
  out.push(text.slice(cursor));
  return out.map(part => part.trim()).filter(Boolean);
}

function strictAnswerCandidates (parsed) {
  const out = [];
  const add = value => {
    const cleaned = String(value ?? '').replace(/\s+/g, ' ').trim();
    if (cleaned && !out.includes(cleaned)) out.push(cleaned);
  };
  const main = stripInstructionParens(parsed.main);
  for (const source of [main, removeOptionalParens(main)]) {
    for (const part of splitTopLevelOr(source)) add(part);
  }
  for (const alternate of parsed.alternates) {
    for (const part of splitTopLevelOr(stripInstructionParens(alternate))) add(part);
  }
  return out;
}

// ── Answerline directives ───────────────────────────────────────────────────
// Both bracket directives ([prompt on X], [do not accept Y], [accept Z]) and
// parenthetical ones ((accept wolfram), (prompt on twins)) are read here. The
// qb-answer-checker matcher drops very short prompt answers (such as "S"), so
// these are handled explicitly.
function checkMultipleChoice (answerline, givenAnswer, question, matchText = singleAnswerMatches) {
  const choices = parseMultipleChoice(question);
  if (choices.length === 0) return null;

  const answerText = stripHtml(answerline).trim();
  // "X) PLATE TECTONICS" or "(X) PLATE TECTONICS": the leading letter is the
  // choice, the rest is its text.
  const leading = answerText.match(/^\(?([WXYZ])[).:]\s*/i);
  const answerBody = leading ? answerText.slice(leading[0].length).trim() : answerText;
  // Accept "X", "(X)", "X) Mars", "X. Mars" and "X Mars".
  const givenChoice = stripHtml(givenAnswer).trim().match(/^\(?\s*(?:choice\s+)?([WXYZ])(?:\s*[).:]\s*|\s+)(.+)$/i);
  const givenLetter = choiceLetter(givenAnswer) || (givenChoice ? givenChoice[1].toUpperCase() : null);
  const givenRest = givenChoice ? givenChoice[2].trim() : null;

  // Find which choice the answerline names. It may give the letter, the text,
  // or one slash/comma alternative of either.
  let correct = null;
  if (leading && choices.some(c => c.letter === leading[1].toUpperCase())) {
    correct = choices.find(c => c.letter === leading[1].toUpperCase());
  }
  const pieces = [answerBody, ...answerBody.split(/\s*(?:\/|,|;|\bor\b)\s*/i)].map(s => s.trim()).filter(Boolean);
  if (!correct) {
    for (const piece of pieces) {
      const letter = choiceLetter(piece);
      if (letter && choices.some(c => c.letter === letter)) {
        correct = choices.find(c => c.letter === letter);
        break;
      }
    }
  }
  if (!correct) {
    for (const choice of choices) {
      if (pieces.some(piece => matchText(piece, choice.text) || matchText(choice.text, piece))) {
        correct = choice;
        break;
      }
    }
  }

  if (correct) {
    if (givenLetter) {
      if (givenLetter !== correct.letter) return { directive: 'reject', directedPrompt: undefined };
      // "X) Venus" when X is Mars is contradictory, so check the text too.
      if (givenRest && !matchText(correct.text, givenRest)) {
        return { directive: 'reject', directedPrompt: undefined };
      }
      return { directive: 'accept', directedPrompt: undefined };
    }
    if (matchText(correct.text, givenAnswer)) {
      return { directive: 'accept', directedPrompt: undefined };
    }
    return { directive: 'reject', directedPrompt: undefined };
  }

  // Answerline may itself be the choice text; only accept the matching letter
  // or text, never a different choice.
  if (givenLetter) {
    const chosen = choices.find(c => c.letter === givenLetter);
    if (chosen && matchText(answerBody, chosen.text)) {
      return { directive: 'accept', directedPrompt: undefined };
    }
    return null;
  }
  return null;
}

// True when the given answer is only some of the words of a longer answer.
function partialAnswer (candidate, givenAnswer) {
  if (numericValue(givenAnswer) !== null || looksLikeFormula(givenAnswer)) return false;
  const candWords = textKey(candidate).split(' ').filter(Boolean);
  const givenWords = textKey(givenAnswer).split(' ').filter(Boolean);
  if (candWords.length < 2 || givenWords.length === 0 || givenWords.length >= candWords.length) return false;
  return givenWords.every(w => candWords.includes(w));
}

// ── Core checking ───────────────────────────────────────────────────────────

function qbCheck (answerline, givenAnswer) {
  try {
    return qbCheckAnswer(answerline, givenAnswer, 8);
  } catch {
    return { directive: 'reject', directedPrompt: undefined };
  }
}

function checkSingleAnswer (answerline, givenAnswer, options = {}) {
  const single = options.single === true;
  const candidates = candidateForms(answerline, single);
  const givenKey = textKey(givenAnswer);
  const givenFormula = normalizeFormula(givenAnswer);

  // 1. Exact text (with number words folded) and formula equality.
  for (const c of candidates) {
    const candKey = textKey(c);
    if (givenKey && candKey === givenKey) return { directive: 'accept', directedPrompt: undefined };
    // Spacing-only differences: "photo synthesis" == "photosynthesis".
    if (givenKey && candKey.length >= 6 && candKey.replace(/ /g, '') === givenKey.replace(/ /g, '')) {
      return { directive: 'accept', directedPrompt: undefined };
    }
    if (givenFormula && looksLikeFormula(c) && normalizeFormula(c) === givenFormula) {
      return { directive: 'accept', directedPrompt: undefined };
    }
    if (oneLetterApart(c, givenAnswer)) {
      return { directive: 'accept', directedPrompt: undefined };
    }
    if ((/[π√]/.test(c) || /[π√]/.test(givenAnswer)) && symbolicKey(c) === symbolicKey(givenAnswer)) {
      return { directive: 'accept', directedPrompt: undefined };
    }
    if (numericMatch(c, givenAnswer)) {
      return { directive: 'accept', directedPrompt: undefined };
    }
  }

  // 1b. Regular-mode leniency: filler words, simple verb forms, list
  //     separators, and the final verb phrase of a short official answer.
  for (const c of candidates) {
    if (relaxedSingleMatch(c, givenAnswer, options)) return { directive: 'accept', directedPrompt: undefined };
  }
  if (!options.anyOrder) {
    for (const c of candidates) {
      if (listReordered(c, givenAnswer)) return { directive: 'reject', directedPrompt: undefined };
    }
  }

  // 2. Sentence-shaped answers: every content word must be there, any order.
  const sentenceCands = candidates.filter(isSentenceShape);
  if (sentenceCands.length > 0 && candidates.every(isSentenceShape)) {
    const userTokens = sentenceTokens(givenAnswer);
    for (const c of sentenceCands) {
      if (sentenceMatch(sentenceTokens(c), userTokens)) {
        return { directive: 'accept', directedPrompt: undefined };
      }
    }
    return { directive: 'reject', directedPrompt: undefined };
  }

  // 3. Fuzzy matcher on each candidate, then the raw answerline so its own
  //    [prompt on …] directives still apply. A strict subset of a multi-word
  //    answer ("plate" for "plate tectonics") is not a match.
  let best = { directive: 'reject', directedPrompt: undefined };
  for (const variant of candidates) {
    const res = qbCheck(variant, givenAnswer);
    if (res.directive === 'accept' && !partialAnswer(variant, givenAnswer)) return res;
    if (res.directive === 'prompt') best = res;
  }
  const rawRes = qbCheck(answerline, givenAnswer);
  if (rawRes.directive === 'accept' && !partialAnswer(answerline, givenAnswer)) return rawRes;
  if (rawRes.directive === 'prompt') best = rawRes;
  return best;
}

function answerList (list) {
  return Array.isArray(list) ? list.filter(a => typeof a === 'string' && a.trim() !== '') : [];
}

export { checkMultipleChoice, parseAnswerline, strictSingleMatch, strictAnswerCandidates, splitAcceptedForms };

/**
 * Grade an answer.
 *
 * @param {string} answerline
 * @param {string} givenAnswer
 * @param {object} [options]
 * @param {string} [options.question]        the question text (for multiple choice)
 * @param {string[]} [options.acceptedAnswers]
 * @param {string[]} [options.promptAnswers]
 * @param {string[]} [options.rejectAnswers]
 * @param {string} [options.category]
 * @param {boolean} [options.single]         answerline is one complete answer
 * @param {'regular'|'strict'} [options.gradingMode='regular']
 * @returns {{directive: 'accept'|'prompt'|'reject', directedPrompt: string|undefined, matchedIndex?: number}}
 */
export default function checkAnswer (answerline, givenAnswer, options = {}) {
  const reject = { directive: 'reject', directedPrompt: undefined };
  const mode = options.gradingMode === 'strict' ? 'strict' : 'regular';

  if (typeof givenAnswer === 'string' && !/[\p{L}\p{N}]/u.test(givenAnswer)) return reject;
  if (typeof answerline !== 'string' || typeof givenAnswer !== 'string') return reject;
  if (answerline.trim() === '' || givenAnswer.trim() === '') return reject;

  // Multiple choice first: the question lists W/X/Y/Z choices.
  if (typeof options.question === 'string' && options.question.trim() !== '') {
    const mc = checkMultipleChoice(answerline, givenAnswer, options.question, mode === 'strict' ? strictSingleMatch : singleAnswerMatches);
    if (mc) return mc;
  }

  // Directives in the answerline itself (brackets or parentheses), including
  // explicit ALSO ACCEPT / ACCEPT alternates and OR lists.
  const parsed = parseAnswerline(answerline);
  const directives = parsed.directives;

  if (mode === 'strict') {
    const rejects = [...directives.reject, ...answerList(options.rejectAnswers)];
    if (rejects.some(p => rejectMatches(p, givenAnswer))) return reject;
    if (strictAnswerCandidates(parsed).some(candidate => strictSingleMatch(candidate, givenAnswer))) {
      return { directive: 'accept', directedPrompt: undefined };
    }
    const promptHit = [...directives.prompt, ...answerList(options.promptAnswers)].find(p => strictSingleMatch(p, givenAnswer));
    if (promptHit) return { directive: 'prompt', directedPrompt: directives.prompt.includes(promptHit) ? promptHit : undefined };
    return reject;
  }

  const anyOrder = parsed.anyOrder === true || options.anyOrder === true;
  if (directives.reject.some(p => rejectMatches(p, givenAnswer))) return reject;
  if (directives.accept.some(p => singleAnswerMatches(p, givenAnswer, { anyOrder }))) return { directive: 'accept', directedPrompt: undefined };
  const promptHit = directives.prompt.find(p => singleAnswerMatches(p, givenAnswer, { anyOrder }));
  if (promptHit) return { directive: 'prompt', directedPrompt: promptHit };

  const accepted = answerList(options.acceptedAnswers);
  if (accepted.length) {
    const prompts = answerList(options.promptAnswers);
    const rejects = answerList(options.rejectAnswers);

    // An exact match on a listed reject answer is always rejected.
    if (rejects.some(r => rejectMatches(r, givenAnswer))) return reject;

    const exactIdx = accepted.findIndex(a => singleAnswerMatches(a, givenAnswer, { anyOrder }));
    if (exactIdx !== -1) return { directive: 'accept', directedPrompt: undefined, matchedIndex: exactIdx };

    if (prompts.some(p => singleAnswerMatches(p, givenAnswer, { anyOrder }))) {
      return { directive: 'prompt', directedPrompt: undefined };
    }

    let prompted = false;
    for (let i = 0; i < accepted.length; i++) {
      const res = checkSingleAnswer(accepted[i], givenAnswer, { ...options, single: true, anyOrder });
      if (res.directive === 'accept') return { directive: 'accept', directedPrompt: undefined, matchedIndex: i };
      if (res.directive === 'prompt') prompted = true;
    }
    if (prompted) return { directive: 'prompt', directedPrompt: undefined };

    const rawPrompt = qbCheck(answerline, givenAnswer);
    if (rawPrompt.directive === 'prompt') return { directive: 'prompt', directedPrompt: undefined };
    return reject;
  }

  return checkSingleAnswer(parsed.main || answerline, givenAnswer, { ...options, anyOrder });
}
