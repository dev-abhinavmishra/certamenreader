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

// Drop diacritics (Schrödinger -> Schrodinger), normalise quotes and dashes.
function stripDiacriticsKeepCase (s) {
  return String(s ?? '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[“”„‟❝❞\"]/g, '"')
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[−–—]/g, '-');
}

// Lowercase, drop diacritics (Schrödinger -> schrodinger), normalise quotes
// and dashes.
function stripDiacritics (s) {
  return stripDiacriticsKeepCase(s).toLowerCase();
}

const SUPERSCRIPTS = '⁰¹²³⁴⁵⁶⁷⁸⁹';
const SUBSCRIPTS = '₀₁₂₃₄₅₆₇₈₉';
const UNICODE_FRACTIONS = { '¼': '1/4', '½': '1/2', '¾': '3/4', '⅓': '1/3', '⅔': '2/3', '⅛': '1/8', '⅜': '3/8', '⅝': '5/8', '⅞': '7/8' };

function expandUnicodeFractions (s) {
  return String(s ?? '').replace(/[¼½¾⅓⅔⅛⅜⅝⅞]/g, ch => UNICODE_FRACTIONS[ch]);
}

function expandScripts (s) {
  return String(s)
    .replace(/([⁺⁻]?)([⁰¹²³⁴⁵⁶⁷⁸⁹]+)/g, (m, sign, digits) => {
      const value = [...digits].map(ch => SUPERSCRIPTS.indexOf(ch)).join('');
      const prefix = sign === '⁻' ? '-' : sign === '⁺' ? '+' : '';
      return '^' + prefix + value;
    })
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
  const tokens = String(text ?? '').toLowerCase().replace(/,/g, ' ').trim().split(/[\s-]+/).filter(Boolean);
  if (tokens.length === 0) return null;
  let sign = 1;
  let i = 0;
  if (tokens[i] === 'negative' || tokens[i] === 'minus') { sign = -1; i++; }
  let total = 0;
  let current = 0;
  let seen = false;
  let fraction = '';
  let prevType = null;
  for (; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok === 'point' || tok === 'dot') {
      if (!seen) return null;
      const before = fraction.length;
      for (i++; i < tokens.length; i++) {
        const digit = NUMBER_WORDS[tokens[i]];
        if (digit === undefined || digit > 9) return null;
        fraction += String(digit);
      }
      if (fraction.length === before) return null;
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
      prevType = 'fraction';
      continue;
    }
    if (NUMBER_WORDS[tok] !== undefined) {
      const n = NUMBER_WORDS[tok];
      const type = n >= 20 && n % 10 === 0 ? 'tens' : (n >= 10 ? 'teen' : 'ones');
      // A well-formed number never puts two unit words side by side:
      // "twenty five" and "one hundred five" are numbers, "one three" is not.
      if (prevType === 'ones' || prevType === 'teen') return null;
      if (prevType === 'tens' && type !== 'ones') return null;
      current += n;
      seen = true;
      prevType = type;
      continue;
    }
    if (SCALES[tok]) {
      if (!seen) return null;
      if (tok === 'hundred') current = (current || 1) * 100;
      else { total += (current || 1) * SCALES[tok]; current = 0; }
      prevType = 'scale';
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
// Hyphenated number words ("twenty-four", "one-half") are read as one number,
// punctuation after a number run is kept ("negative, positive"), and words
// that do not form a number keep their separators ("negative and positive").
function foldNumberWords (text) {
  const tokens = expandUnicodeFractions(text).split(/\s+/);
  const out = [];
  let run = [];
  const flush = () => {
    if (run.length === 0) return;
    const joined = run.join(' ');
    const value = wordsToNumber(joined);
    if (value === null) out.push(...run);
    else out.push(String(value));
    run = [];
  };
  const FRACTION_WORDS = ['half', 'quarter', 'quarters', 'fourth', 'fourths', 'third', 'thirds'];
  const isNumberPart = word =>
    NUMBER_WORDS[word] !== undefined || SCALES[word] !== undefined ||
    word === 'point' || word === 'dot' || word === 'negative' || word === 'minus' ||
    FRACTION_WORDS.includes(word) || word === 'and';
  for (let ti = 0; ti < tokens.length; ti++) {
    const tok = tokens[ti];
    const rawLower = tok.toLowerCase();
    const leadMatch = rawLower.match(/^[(\["']+/);
    const leadPunct = leadMatch ? leadMatch[0] : '';
    const coreLower = rawLower.slice(leadPunct.length);
    const trailMatch = coreLower.match(/[.,;:!?)\]"']+$/);
    const punct = trailMatch ? trailMatch[0] : '';
    const lower = coreLower.slice(0, coreLower.length - punct.length);
    const original = tok.slice(leadPunct.length, tok.length - punct.length);
    if (leadPunct && lower) {
      flush();
      out.push(leadPunct);
    }
    const lowerHyphenParts = lower.includes('-') ? lower.split('-').filter(Boolean) : null;
    const rawHyphenParts = original.split('-').filter(Boolean);
    const splitHyphen = lowerHyphenParts && lowerHyphenParts.length > 1 && lowerHyphenParts.some(isNumberPart);
    const parts = splitHyphen ? lowerHyphenParts : [lower];
    const rawParts = splitHyphen ? rawHyphenParts : [original];
    for (let pi = 0; pi < parts.length; pi++) {
      const part = parts[pi];
      const rawPart = rawParts[pi] || part;
      const nextLower = pi < parts.length - 1
        ? parts[pi + 1]
        : (tokens[ti + 1] || '').toLowerCase().replace(/[.,;:!?]+$/, '');
      const isNumberWord = NUMBER_WORDS[part] !== undefined || SCALES[part] || part === 'point' ||
        part === 'negative' || part === 'minus' || part === 'half' || part === 'quarter' ||
        part === 'quarters' || part === 'fourth' || part === 'fourths' || part === 'third' ||
        part === 'thirds' ||
        ((part === 'a' || part === 'an') && run.length > 0 && FRACTION_WORDS.includes(nextLower));
      if (isNumberWord) {
        run.push(part);
      } else if (part === 'and' && run.length > 0) {
        // "and" stays inside a number only after a scale word ("one hundred
        // and five") or before a fraction ("one and a half"). Otherwise it is
        // a list separator ("two and zero" -> "2 and 0").
        const hasScale = run.some(t => SCALES[t] !== undefined);
        const joinsFraction = nextLower === 'a' || nextLower === 'an' ||
          FRACTION_WORDS.includes(nextLower);
        if (hasScale || joinsFraction) {
          run.push('and');
        } else {
          flush();
          out.push('and');
        }
      } else {
        flush();
        out.push(rawPart);
      }
    }
    if (punct) {
      const nextLower = (tokens[ti + 1] || '').toLowerCase()
        .replace(/^[(\["']+/, '').replace(/[.,;:!?)\]"']+$/, '');
      const nextIsNumber = NUMBER_WORDS[nextLower] !== undefined || SCALES[nextLower] !== undefined ||
        FRACTION_WORDS.includes(nextLower) ||
        nextLower.split('-').some(part => NUMBER_WORDS[part] !== undefined || SCALES[part] !== undefined);
      const commaJoinsNumber = /,/.test(punct) && run.some(t => SCALES[t] !== undefined) && nextIsNumber;
      if (!commaJoinsNumber) {
        flush();
        if (out.length > 0) out[out.length - 1] += punct;
      }
    }
  }
  flush();
  return out.join(' ');
}

// Parse a numeric expression at the start of a string. Units may follow.
// Returns { value, rest } or null.
function parseNumericExpression (raw) {
  let s = expandScripts(stripDiacriticsKeepCase(raw)).trim();
  if (!s) return null;
  // A typed answer often ends with a full stop or question mark: "18,000.",
  // ".5?", "784 N.". Strip only sentence punctuation at the very end.
  s = s.replace(/[.!?]+$/, '').trim();
  if (!s) return null;
  s = s.replace(/(\d)\s*([¼½¾⅓⅔⅛⅜⅝⅞])/g, (m, d, f) => `${d} ${UNICODE_FRACTIONS[f]}`)
    .replace(/[¼½¾⅓⅔⅛⅜⅝⅞]/g, ch => UNICODE_FRACTIONS[ch]);
  s = s.replace(/,/g, '');

  // "ten to the minus six" is folded to "10 to the -6" by foldNumberWords.
  s = s.replace(/\b10\s+to\s+the\s+([+-]?\d+)\b/gi, '1e$1');

  // "3.0 × 10^8", "3 x 10^8", "10^8", "x10^3", "3e8"
  s = s.replace(/(\d(?:\.\d+)?)\s*(?:×|x|\*|·|times)\s*10\s*\^?\s*\(?\s*([+-]?\d+)\s*\)?/gi, '$1e$2');
  s = s.replace(/(?<![a-zA-Z0-9.e])(?:×|x|\*|·)\s*10\s*\^\s*\(?\s*([+-]?\d+)\s*\)?/gi, '1e$1');
  s = s.replace(/(?<![0-9.e])10\s*\^\s*\(?\s*([+-]?\d+)\s*\)?/g, '1e$1');

  // Percent is a unit for value comparison: 50% == 50 (units are optional per
  // rule A-2h, which also lets "50 percent" match "50").
  const percent = /\bper\s*cent\b|\bpercent\b/i.test(s);
  if (percent) s = s.replace(/\bper\s+cent\b|\bpercent\b/gi, ' ').trim();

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
  'mev', 'kev', 'gev', 'light', 'year', 'years', 'ly', 'au', 'parsec', 'parsecs',
  'ft', 'foot', 'feet', 'in', 'inch', 'inches', 'yd', 'yard', 'yards', 'mi', 'mile', 'miles',
  'mph', 'kph', 'lb', 'lbs', 'pound', 'pounds', 'oz', 'ounce', 'ounces', 'cal', 'calorie',
  'calories', 'kcal', 'erg', 'ergs', 'dyne', 'dynes', 'rpm', 'acre', 'acres', 'hectare',
  'hectares', 'mm', 'cm', 'dm', 'dam', 'hm', 'um', 'µm', 'nm', 'pm', 'km', 'µg', 'ug',
  'µm', '°c', '°f', '°k', 'deg', 'degc', 'degf', 'degrees', 'kelvin', 'm/s', 'km/h', 'rev',
  'revs', 'revolution', 'revolutions', 'cycle', 'cycles', 'photon', 'photons', 'bpm', 'bps'
]);

const SINGLE_LETTER_UNITS = new Set(['m', 's', 'g', 'k', 'c', 'f', 'j', 'n', 'w', 'v', 'a', 'l', 'h']);

// Canonical unit spelling, so "newtons", "newton" and "N" are one unit.
// Unknown words fall back to the unit check; only clearly named units take
// part in the unit-conflict rule below.
const UNIT_ALIASES = {
  m: 'm', meter: 'm', meters: 'm', metre: 'm', metres: 'm',
  cm: 'cm', centimeter: 'cm', centimeters: 'cm', centimetre: 'cm', centimetres: 'cm',
  mm: 'mm', millimeter: 'mm', millimeters: 'mm', millimetre: 'mm', millimetres: 'mm',
  km: 'km', kilometer: 'km', kilometers: 'km', kilometre: 'km', kilometres: 'km',
  nm: 'nm', nanometer: 'nm', nanometers: 'nm', nanometre: 'nm', nanometres: 'nm',
  pm: 'pm', picometer: 'pm', picometers: 'pm', picometre: 'pm', picometres: 'pm', um: 'um', micrometer: 'um', micrometers: 'um', micrometre: 'um', micrometres: 'um',
  dm: 'dm', dam: 'dam', hm: 'hm', mg: 'mg', milligram: 'mg', milligrams: 'mg',
  ug: 'ug', microgram: 'ug', micrograms: 'ug', ml: 'ml', milliliter: 'ml', milliliters: 'ml',
  millilitre: 'ml', millilitres: 'ml', kj: 'kj', mj: 'mj', kpa: 'kpa', kw: 'kw', ms: 'ms',
  kg: 'kg', kilogram: 'kg', kilograms: 'kg', g: 'g', gram: 'g', grams: 'g',
  s: 's', sec: 's', secs: 's', second: 's', seconds: 's',
  min: 'min', mins: 'min', minute: 'min', minutes: 'min',
  h: 'h', hr: 'h', hrs: 'h', hour: 'h', hours: 'h',
  l: 'l', liter: 'l', liters: 'l', litre: 'l', litres: 'l',
  mol: 'mol', mols: 'mol', mole: 'mol', moles: 'mol', molar: 'molar', molarity: 'molar',
  k: 'k', kelvin: 'k', kelvins: 'k', c: 'coul', celsius: 'degc', degc: 'degc',
  f: 'degf', fahrenheit: 'degf', degf: 'degf',
  deg: 'deg', degree: 'deg', degrees: 'deg',
  j: 'j', joule: 'j', joules: 'j',
  n: 'n', newton: 'n', newtons: 'n',
  pa: 'pa', pascal: 'pa', pascals: 'pa',
  w: 'w', watt: 'w', watts: 'w',
  v: 'v', volt: 'v', volts: 'v',
  a: 'a', amp: 'a', amps: 'a', ampere: 'a', amperes: 'a',
  hz: 'hz', hertz: 'hz', coul: 'coul', coulomb: 'coul', coulombs: 'coul',
  ohm: 'ohm', ohms: 'ohm', tesla: 't', teslas: 't', weber: 'wb', webers: 'wb',
  henry: 'henry', henrys: 'henry', henries: 'henry', farad: 'farad', farads: 'farad',
  siemens: 'siemens', atm: 'atm', atmosphere: 'atm', atmospheres: 'atm',
  bar: 'bar', bars: 'bar', torr: 'torr', mmhg: 'mmhg', amu: 'amu', u: 'amu',
  da: 'amu', dalton: 'amu', daltons: 'amu',
  ev: 'ev', mev: 'mev', kev: 'kev', gev: 'gev', ly: 'ly', au: 'au',
  parsec: 'pc', parsecs: 'pc', ft: 'ft', foot: 'ft', feet: 'ft',
  in: 'in', inch: 'in', inches: 'in', yd: 'yd', yard: 'yd', yards: 'yd',
  mi: 'mi', mile: 'mi', miles: 'mi', mph: 'mph', kph: 'kph',
  lb: 'lb', lbs: 'lb', pound: 'lb', pounds: 'lb', oz: 'oz', ounce: 'oz', ounces: 'oz',
  cal: 'cal', calorie: 'cal', calories: 'cal', kcal: 'kcal',
  erg: 'erg', ergs: 'erg', dyne: 'dyn', dynes: 'dyn', rpm: 'rpm',
  acre: 'acre', acres: 'acre', hectare: 'ha', hectares: 'ha',
  rev: 'rev', revs: 'rev', revolution: 'rev', revolutions: 'rev',
  cycle: 'cyc', cycles: 'cyc', photon: 'photon', photons: 'photon', bpm: 'bpm', bps: 'bps'
};

// Derived units reduce to base dimensions, so N and kg·m/s² agree while
// N and J or m and s do not.
const DERIVED_UNITS = {
  n: { kg: 1, m: 1, s: -2 },
  j: { kg: 1, m: 2, s: -2 },
  w: { kg: 1, m: 2, s: -3 },
  pa: { kg: 1, m: -1, s: -2 },
  hz: { s: -1 },
  coul: { a: 1, s: 1 },
  v: { kg: 1, m: 2, s: -3, a: -1 },
  ohm: { kg: 1, m: 2, s: -3, a: -2 },
  farad: { kg: -1, m: -2, s: 4, a: 2 },
  siemens: { kg: -1, m: -2, s: 3, a: 2 },
  wb: { kg: 1, m: 2, s: -2, a: -1 },
  t: { kg: 1, s: -2, a: -1 },
  henry: { kg: 1, m: 2, s: -2, a: -2 },
  molar: { mol: 1, l: -1 }
};

// Normalise a trailing unit phrase before reducing it to base dimensions.
// Case matters for a few symbols: M is molar (m is meters) and C is coulomb
// (degrees C is Celsius). Every accepted unit must reduce to a known key.
function normalizeUnitText (rest) {
  let s = expandScripts(stripDiacriticsKeepCase(String(rest ?? ''))).trim();
  if (!s) return '';
  s = s
    .replace(/\b(?:atomic\s+mass\s+units?|unified\s+atomic\s+mass\s+units?)\b/gi, ' amu ')
    .replace(/\b(?:degrees?|deg)\s*celsius\b|\bdegc\b/gi, ' degc ')
    .replace(/\b(?:degrees?|deg)\s*c\b/gi, ' degc ')
    .replace(/°\s*c\b/gi, ' degc ')
    .replace(/\b(?:degrees?|deg)\s*fahrenheit\b|\bdegf\b/gi, ' degf ')
    .replace(/\b(?:degrees?|deg)\s*f\b/gi, ' degf ')
    .replace(/°\s*f\b/gi, ' degf ')
    .replace(/\b(?:degrees?|deg)\s+kelvin\b/gi, ' k ')
    .replace(/[ΩΩ]/g, ' ohm ')
    .replace(/°/g, ' deg ')
    .replace(/\blight\s+years?\b/gi, ' ly ')
    .replace(/\bastronomical\s+units?\b/gi, ' au ')
    .replace(/\bmiles?\s+per\s+hour\b/gi, ' mph ')
    .replace(/\bkilometers?\s+per\s+hour\b/gi, ' kph ')
    .replace(/\brevolutions?\s+per\s+minute\b/gi, ' rpm ')
    .replace(/\bbeats?\s+per\s+minute\b/gi, ' bpm ')
    .replace(/\bbits?\s+per\s+second\b/gi, ' bps ');
  // Standalone M is molar, but in a compound unit such as M/S2 it is meters.
  s = s.replace(/(?<![A-Za-z0-9/*^])M(?![A-Za-z0-9/*^])/g, ' molar ').replace(/\bDa\b/g, ' amu ').replace(/\bC\b/g, ' coul ');
  s = s.toLowerCase().replace(/[µμ]/g, 'u');
  s = s
    .replace(/\bsquare\s+([a-z]+)/g, '$1 squared ')
    .replace(/\bcubic\s+([a-z]+)/g, '$1 cubed ')
    .replace(/\bsquared?\b/g, ' ^ 2 ')
    .replace(/\bcubed?\b/g, ' ^ 3 ')
    .replace(/\bper\b/g, ' / ');
  // Attach an exponent to the unit before it: "meters per second squared"
  // becomes "meters/second^2", not a separate invalid "^2" factor.
  s = s.replace(/\s*\^\s*([+-]?)\s*(\d+)/g, '^$1$2 ');
  s = s.replace(/\s*\/\s*/g, '/').replace(/\s*[*·.]\s*/g, '*');
  return s.replace(/\s+/g, '*').replace(/^\*+|\*+$/g, '');
}

// Reduce a unit string to a sorted base-dimension key. Returns '' for a bare
// number, '%' for percent, and null when the unit form is not understood.
function unitKey (rest, percent = false) {
  const s = normalizeUnitText(rest);
  if (!s) return percent ? '%' : '';
  const factors = new Map();
  const add = (base, exp) => {
    if (!exp) return;
    factors.set(base, (factors.get(base) || 0) + exp);
  };
  const parts = s.split('/');
  for (let pi = 0; pi < parts.length; pi++) {
    const side = pi === 0 ? 1 : -1;
    for (const raw of parts[pi].split('*').filter(Boolean)) {
      if (raw === '%') { add('%', side); continue; }
      const m = raw.match(/^([a-z]+)(?:\^?([+-]?\d+))?$/);
      if (!m) return null;
      const base = UNIT_ALIASES[m[1]] || (UNIT_WORDS.has(m[1]) ? m[1] : null);
      if (!base) return null;
      const exp = (m[2] ? Number(m[2]) : 1) * side;
      const derived = DERIVED_UNITS[base];
      if (derived) for (const [dim, power] of Object.entries(derived)) add(dim, power * exp);
      else add(base, exp);
    }
  }
  for (const base of [...factors.keys()]) if (factors.get(base) === 0) factors.delete(base);
  if (factors.size === 0) return '';
  if (factors.size === 1 && factors.get('%') === 1) return '%';
  return [...factors.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([b, e]) => `${b}^${e}`).join('*');
}

/**
 * Numeric value of an answer, or null when it is not a number. Accepts
 * digits, number words, fractions, mixed numbers, scientific notation and a
 * trailing unit.
 */
function numericMeta (input) {
  if (typeof input !== 'string' || !input.trim()) return null;
  const raw = stripHtml(input);
  const folded = foldNumberWords(stripDiacriticsKeepCase(raw));
  const parsed = parseNumericExpression(folded);
  if (!parsed) return null;
  const percent = /%|\bper\s*cent\b|\bpercent\b/i.test(raw);
  const unit = unitKey(parsed.rest, percent);
  if (unit === null) return null;
  return { value: parsed.value, percent, unit };
}

export function numericValue (input) {
  const meta = numericMeta(input);
  return meta ? meta.value : null;
}

function numbersEqual (a, b) {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  if (a === b) return true;
  // Relative tolerance only. An absolute floor of 1 made every tiny value
  // (7.5 × 10^-14 and 1 × 10^-15) compare equal.
  const scale = Math.max(Math.abs(a), Math.abs(b));
  if (scale === 0) return true;
  return Math.abs(a - b) <= 1e-9 * scale;
}

// Numbers match when they have the same value. A percent sign may either be a
// unit ("50" and "50%") or mean the fraction ("0.5" and "50%"), so both
// readings are accepted.
function startsWithNegativeSign (s) {
  return /^(?:-|negative\b|minus\b)/i.test(stripDiacritics(stripHtml(s)).trim());
}

function numericMatch (a, b) {
  const A = numericMeta(a);
  const B = numericMeta(b);
  if (!A || !B) return false;
  // Units are optional when the official answer has one: a bare number
  // matches. If both name a unit, the units must agree. A bare official
  // answer does not accept an added unit.
  if (A.unit && B.unit && A.unit !== B.unit) return false;
  if (!A.unit && B.unit && !A.percent && !B.percent) return false;
  // Zero has no sign in value, so compare the written sign for a sign flip.
  if (A.value === 0 && B.value === 0 && startsWithNegativeSign(a) !== startsWithNegativeSign(b)) return false;
  if (numbersEqual(A.value, B.value)) return true;
  if (A.percent !== B.percent) {
    if (A.percent && numbersEqual(A.value / 100, B.value)) return true;
    if (B.percent && numbersEqual(A.value, B.value / 100)) return true;
  }
  return false;
}

// ── Text and formula keys ───────────────────────────────────────────────────

// Turn math symbols into words before keys drop punctuation. Without this,
// "4π/15" and "4/15" both become "4 15" and a missing symbol can pass.
function expandMathSymbols (s) {
  return String(s ?? '')
    .replace(/[πΠ\u{1D70B}]/gu, ' pi ')
    .replace(/√/g, ' sqrt ');
}

// Canonical form for scientific text: diacritics stripped, number words
// folded to digits, punctuation dropped. Used as an additive exact-match
// path ("twenty five" == "25", "sodium chloride" == "Sodium Chloride").
function textKey (s) {
  return foldNumberWords(expandMathSymbols(stripDiacritics(stripHtml(s))))
    .replace(/\bsquare\s+root\s+of\b/gi, 'sqrt')
    .replace(/\bsquared\b/gi, '^2')
    .replace(/\bcubed\b/gi, '^3')
    // Keep the sign of a negative number as part of its token, so "-1" and
    // "1" (or a reversed "-1, 0, 1" list) never collapse to the same text.
    .replace(/(?<![a-z0-9])-(?=\d)/g, 'neg')
    // A minus sign in front of pi or sqrt is also part of the value.
    .replace(/(?<![a-z0-9])-\s*(?=(?:pi|sqrt)(?![a-z]))/g, 'neg ')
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
  // Subscripts typed as Unicode (H₂SO₄) are the same formula as H2SO4.
  const t = stripHtml(s).replace(/[₀₁₂₃₄₅₆₇₈₉]/g, ch => SUBSCRIPTS.indexOf(ch)).trim();
  return t.length >= 2 && t.length <= 24 && !/\s/.test(t) &&
    /^[A-Za-z0-9()+\-.=]+$/.test(t) && /\d/.test(t) && /[A-Z]/.test(t);
}

// Common typed forms of symbolic math answers: 2π/3 and 2pi/3 should match,
// as should -√2/2 and -sqrt(2)/2. Only used as an extra exact-key check.
function symbolicKey (s) {
  return expandMathSymbols(expandScripts(stripHtml(s)).toLowerCase())
    .replace(/\bsquare\s+root\s+of\b/g, 'sqrt')
    .replace(/\bsquared\b/g, '^2')
    .replace(/\bcubed\b/g, '^3')
    .replace(/[−–—]/g, '-')
    .replace(/\s+/g, '')
    .replace(/sqrt\(([^()]*)\)/g, 'sqrt$1');
}

function hasSymbolicForm (s) {
  return /[π√]|\bsqrt\b|\bsquare\s+root\b|\bsquared\b|\bcubed\b|\^/.test(String(s));
}

// ── Sentence matching (definitions, laws, long answers) ─────────────────────

function sentenceTokens (s) {
  return stripDiacritics(expandUnicodeFractions(expandMathSymbols(stripHtml(s))))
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
  const optional = new Set(['the', 'a', 'an', 'of', 'to', 'in', 'is', 'are', 'and', 'or', 'will', 'would']);
  const required = ansTokens.filter(t => !optional.has(t));
  const pool = userTokens.slice();
  if (required.length === 0) return false;
  for (const ansTok of required) {
    const idx = pool.findIndex(t => tokenMatches(ansTok, t));
    if (idx === -1) return false;
    pool.splice(idx, 1);
  }
  // Small function words may be left over; at most one extra content word.
  return pool.filter(t => !optional.has(t)).length <= 1;
}

function wordCount (s) {
  return s.split(/\s+/).filter(Boolean).length;
}

function isSentenceShape (alt) {
  const words = wordCount(alt);
  const commas = (alt.match(/,/g) || []).length;
  return words >= 6 && commas * 2 < words;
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

// A parenthetical is optional when it is a plain alternate ("(NaCl)",
// "(deoxyribonucleic acid)") or a descriptive note ("(they can live for
// 1 trillion years or so)"). Math parentheses such as A^(B^2+B), (x-6) or
// coordinate pairs ("(–2, –1)") are part of the answer.
function isOptionalParenContent (content) {
  const c = String(content ?? '').trim();
  if (!c) return false;
  if (/^[A-Za-z][A-Za-z\s-]*$/.test(c)) return true;
  // A plain chemical formula in parentheses ("CARBON DIOXIDE (CO2)") is an
  // optional alternate, not math. Digits plus an uppercase element letter and
  // no spaces or operators distinguish it from (x-6), (A-6) or (2/3).
  if (!/\s/.test(c) && /[A-Z]/.test(c) && /\d/.test(c) && /^[A-Za-z0-9()]+$/.test(c)) return true;
  return /\s/.test(c) && /\d/.test(c) && !/[=^*/\\[\]{}<>,+−]/.test(c);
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
  // Only a plain-word parenthetical ("Sodium chloride (NaCl)", "DNA (Deoxyribonucleic acid)")
  // is optional. Math parentheses such as A^(B^2+B) or (x-6)(x+2) are part
  // of the answer and must never be dropped.
  if (!isOptionalParenContent(content)) {
    return expandParens(after).map(tail =>
      (before + '(' + content + ')' + tail).replace(/\s+/g, ' ').trim());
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
      // '/' separates answers only when spaced or when every part is a plain
      // word ("basalt / granite"). Fractions, formulas and math ("3*sqrt(3)/a",
      // "60/137 F") stay whole.
      const rawSlashParts = braced.split('/').map(s => s.trim()).filter(Boolean);
      const spacedSlashParts = braced.split(/\s+\/\s+/).map(s => s.trim()).filter(Boolean);
      // A spaced slash separates answers even when a part contains a fraction
      // or unit ("10/3 N / M"); an unspaced slash separates only plain words.
      const slashParts = spacedSlashParts.length > 1
        ? spacedSlashParts
        : (rawSlashParts.length > 1 && rawSlashParts.every(p => /^[A-Za-z][A-Za-z\s-]*$/.test(p))
            ? rawSlashParts
            : [braced]);
      for (const part of slashParts) {
        // Commas in the main answer mark an ordered list ("D, B, A, C"), not
        // alternatives. Official alternatives use OR, '/', or ACCEPT.
        for (const orPart of splitTopLevelOr(part)) {
          add(orPart);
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
// the whole answer there. Hyphens are read as spaces so "MID-ATLANTIC RDIGE"
// still counts as one wrong letter.
function oneLetterApart (candidate, given) {
  const candMinus = /^\s*[-−–—]/.test(stripHtml(candidate));
  const givMinus = /^\s*[-−–—]/.test(stripHtml(given));
  if (candMinus !== givMinus) return false;
  const a = strictKey(candidate).replace(/-/g, ' ');
  const b = strictKey(given).replace(/-/g, ' ');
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

const COPULA = new Set(['is', 'are', 'was', 'were', 'be', 'been', 'being', 'am']);
const NAMING = new Set(['called', 'named', 'known', 'termed']);

// Drop filler wording at the front: articles and pronouns ("the X", "it X"),
// copulas ("it is X", "they are X"), naming phrases ("it is called X",
// "the name is X") and a leading "will". Nothing is dropped when it would
// leave no content words (the caller checks that).
function relaxedTokens (s) {
  const original = textKey(s).split(' ').filter(Boolean);
  const tokens = original.slice();
  let naming = false;
  let lastRemoved = null;
  while (tokens.length > 0) {
    const t = tokens[0];
    if (LEADING_FILLER.has(t) || COPULA.has(t)) { lastRemoved = tokens.shift(); continue; }
    if (NAMING.has(t)) { lastRemoved = tokens.shift(); naming = true; continue; }
    if (naming && t === 'as') { lastRemoved = tokens.shift(); continue; }
    if ((t === 'name' || t === 'answer') && (tokens[1] === 'is' || tokens[1] === 'are')) {
      lastRemoved = tokens.shift();
      continue;
    }
    if (t === 'will') { lastRemoved = tokens.shift(); continue; }
    break;
  }
  // Never strip everything: an official answer that is itself a filler word
  // ("A", "IT") stays as the last token pulled off.
  if (tokens.length > 0) return tokens;
  return lastRemoved ? [lastRemoved] : original;
}

function hasMeaningfulToken (tokens) {
  return tokens.some(t => !FUNCTION_WORDS.has(t) && /[a-z0-9]/.test(t) && (t.length >= 2 || /\d/.test(t)));
}

// Case a: leading filler words (it, they, this, that, the, a, an), an
// optional "will", and simple verb forms (-s, -es, -ing, -ed) when the rest
// of the answer matches word for word.
function relaxedWordsMatch (candidate, given) {
  let cand = relaxedTokens(candidate);
  let giv = relaxedTokens(given);
  if (cand.length === 0 || giv.length === 0) return false;
  // "pH will increase" matches "pH increases"; the modal adds no new meaning.
  if (cand.length > 1) {
    cand = cand.filter(t => t !== 'will');
    giv = giv.filter(t => t !== 'will');
  }
  if (cand.length !== giv.length) return false;
  // A single-letter official answer ("X") still matches with filler around it.
  const singleCharMatch = cand.length === 1 && cand[0] === giv[0] && /[a-z0-9]/.test(cand[0]);
  if (!hasMeaningfulToken(giv) && !singleCharMatch) return false;
  return cand.every((tok, i) => sameWordForm(tok, giv[i]));
}

// Verb bases that can be the final word of a short verb-phrase answer. A
// plural noun ("dwarfs", "bolides") or a noun ending in -ed ("milkweed")
// must not look like a verb just because of its suffix.
const FINAL_PHRASE_VERB_BASES = new Set([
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
  'roll', 'slide', 'climb', 'descend', 'ascend'
]);

// Case c: the typed answer is the whole final phrase of a short official
// answer whose last word is a verb form ("increases" for "pH increases").
// One-letter answers, stopwords, list items and plain nouns are never
// accepted on their own.
function finalPhraseMatch (candidate, given) {
  if (/[,;/&]|\band\b/i.test(stripHtml(candidate))) return false;
  const cand = textKey(candidate).split(' ').filter(Boolean);
  if (cand.length < 2 || cand.length > 6) return false;
  const giv = relaxedTokens(given);
  if (giv.length === 0 || giv.length >= cand.length) return false;
  if (!hasMeaningfulToken(giv)) return false;
  if (giv.some(t => t.length < 2)) return false;
  if (!/[a-z]/i.test(given)) return false;
  const last = cand[cand.length - 1];
  const forms = verbForms(last);
  const subjectLead = ['it', 'they', 'this', 'that', 'the'].includes(cand[0]);
  const lastIsVerb = (forms.size > 1 && [...forms].some(base => FINAL_PHRASE_VERB_BASES.has(base))) ||
    (FINAL_PHRASE_VERB_BASES.has(last) && ((subjectLead && cand.length >= 3) || cand.includes('to'))) ||
    ['increase', 'decrease', 'rise', 'fall', 'grow', 'drop'].includes(last);
  const verbLike = lastIsVerb || cand.includes('will') || cand.includes('would') || cand.includes('can');
  if (!verbLike) return false;
  const tail = cand.slice(cand.length - giv.length);
  return tail.every((tok, i) => sameWordForm(tok, giv[i]));
}

// Case b: ordered lists where "1 and 2", "1, 2", "1,2", "1 & 2",
// "1; 2" and "1 2" compare as the same list. Whitespace-only lists are
// allowed only when every item is numeric, so phrases stay phrases.
function listItems (s) {
  const base = foldNumberWords(expandMathSymbols(stripDiacritics(stripHtml(s)))).toLowerCase()
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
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

// Words in a list item that are not the number or a unit: "2 HIGH" keeps
// "high" so it never equals "2 LOW".
function nonUnitWords (s) {
  return textKey(s).split(' ').filter(t =>
    t && !/^[0-9]+(?:\.[0-9]+)?$/.test(t) && !UNIT_WORDS.has(t) &&
    !['per', 'squared', 'cubed', 'square', 'cubic'].includes(t));
}

function itemMatches (a, b) {
  const aNum = numericValue(a);
  const bNum = numericValue(b);
  if (aNum !== null || bNum !== null) {
    if (aNum === null || bNum === null || !numbersEqual(aNum, bNum)) return false;
    const aWords = nonUnitWords(a);
    const bWords = nonUnitWords(b);
    if (aWords.length === 0 && bWords.length === 0) return true;
    return aWords.length === bWords.length && aWords.every((w, i) => sameWordForm(w, bWords[i]));
  }
  return relaxedWordsMatch(a, b) || textKey(a) === textKey(b);
}

function listCanReorder (s) {
  const items = listItems(s);
  if (!items || items.length < 2) return false;
  // Numeric lists and letter or Roman-numeral sequences stay ordered.
  if (items.some(item => /\d/.test(item) || numericValue(item) !== null)) return false;
  if (items.every(item => {
    const key = textKey(item);
    return /^[a-z]$/.test(key) || /^[ivxlcdm]+$/.test(key);
  })) return false;
  return true;
}

function listMayReorder (candidate, options = {}) {
  if (options.anyOrder === true) return true;
  if (options.inOrder === true) return false;
  return listCanReorder(candidate);
}

function listMatch (candidate, given, anyOrder = false) {
  const cand = listItems(candidate);
  const giv = listItems(given);
  if (!cand || !giv || cand.length < 2 || giv.length < 2 || cand.length !== giv.length) return false;
  if (!giv.some(item => /\d/.test(item) || hasMeaningfulToken(relaxedTokens(item)) ||
    (/^[a-z0-9]$/i.test(item) && !FUNCTION_WORDS.has(item.toLowerCase()) &&
      !LEADING_FILLER.has(item.toLowerCase())))) return false;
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
  if (cand.every((item, i) => itemMatches(item, giv[i]))) return false;
  const reversed = cand.slice().reverse();
  if (reversed.every((item, i) => itemMatches(item, giv[i]))) return true;
  if (!listMatch(candidate, given, true)) return false;
  return true;
}

// An ordered list given with an extra or missing item ("1, 2, 3" for "1 AND 2").
function listExtraItems (candidate, given) {
  const cand = listItems(candidate);
  const giv = listItems(given);
  if (!cand || !giv || cand.length < 2 || giv.length < 2) return false;
  if (cand.length === giv.length) return false;
  return true;
}

// A short answer whose words are all there but in a different order
// ("cells parietal" for "PARIETAL CELLS"). Long sentence answers are exempt.
function reorderedWords (candidate, given) {
  const cand = textKey(candidate).split(' ').filter(Boolean);
  const giv = textKey(given).split(' ').filter(Boolean);
  if (cand.length < 2 || cand.length > 5 || cand.length !== giv.length) return false;
  if (isSentenceShape(candidate)) return false;
  if (!cand.every(t => /^[a-z0-9]+$/.test(t)) || !giv.every(t => /^[a-z0-9]+$/.test(t))) return false;
  if (cand.join(' ') === giv.join(' ')) return false;
  return cand.slice().sort().join(' ') === giv.slice().sort().join(' ');
}

function hasNegation (s) {
  const text = String(s ?? '');
  return /\b(?:not|no|never|none|nor|neither|cannot)\b/i.test(text) || /n['’]t\b/i.test(text);
}

// Extra content words in a short answer ("ZERO PHENOTYPE" for "ZERO").
// Filler words and a modal "will" are allowed; other extra words are not.
function extraContentWords (candidate, given) {
  if (isSentenceShape(candidate)) return false;
  const cand = relaxedTokens(candidate);
  const giv = relaxedTokens(given);
  if (cand.length === 0 || giv.length <= cand.length) return false;
  let i = 0;
  for (const token of giv) {
    if (i < cand.length && sameWordForm(cand[i], token)) { i++; continue; }
    if (token === 'will' || FUNCTION_WORDS.has(token)) continue;
    return true;
  }
  return false;
}

// Regular-mode guards. Each one stops a specific false accept without
// touching a real match: stopword-only answers, flipped negation, a wrong
// number, a truncated word, reordered words or lists, extra list items and
// extra content words. Exact matches are checked before any guard runs.
function isContentlessText (s) {
  const tokens = textKey(s).split(' ').filter(Boolean);
  return tokens.length > 0 && tokens.every(t =>
    FUNCTION_WORDS.has(t) || LEADING_FILLER.has(t) || /^[a-z]$/.test(t));
}

function regularRejectGuard (candidate, given, options = {}) {
  const givKey = textKey(given);
  const candKey = textKey(candidate);
  if (!givKey || !candKey) return false;
  if (chargeConflict(candidate, given)) return true;
  if (meaningChangingNumber(candidate, given)) return true;
  const givTokens = givKey.split(' ').filter(Boolean);
  // A lone stopword, filler or single letter is never a full answer.
  if (isContentlessText(given)) return true;
  // A formula with a different digit or element is not a typo.
  if (looksLikeFormula(candidate) && looksLikeFormula(given) &&
    normalizeFormula(candidate) !== normalizeFormula(given)) return true;
  // Negation flipped ("not X" for X).
  if (hasNegation(given) && !hasNegation(candidate)) return true;
  if (partialNumericWord(candidate, given)) return true;
  // Numbers must match when both sides are numbers.
  const candNum = numericValue(candidate);
  const givenNum = numericValue(given);
  if (candNum !== null && givenNum !== null && !numericMatch(candidate, given)) return true;
  // A number for a word answer ("1" for "NONE") is not a match.
  if (givenNum !== null && candNum === null) return true;
  // A bare scale word ("MILLION" for "ONE MILLION") is only part of the number.
  if (candNum !== null && SCALES[givKey] !== undefined && givKey !== candKey) return true;
  // A cut-off or stretched prefix/suffix of the official answer
  // ("NAD" for "NADPH", "sulfuric" for "sulfuric acid").
  const candSquash = candKey.replace(/ /g, '');
  const givenSquash = givKey.replace(/ /g, '');
  if (givenSquash.length >= 2 && candSquash.length !== givenSquash.length) {
    if (candSquash.startsWith(givenSquash) || candSquash.endsWith(givenSquash)) return true;
    // A single stretched word ("sulfuric" for "SULFUR"); extra words in a
    // long sentence answer are judged by the sentence rule instead.
    if (!candKey.includes(' ') && !givKey.includes(' ') &&
      (givenSquash.startsWith(candSquash) || givenSquash.endsWith(candSquash))) return true;
    // A different word that only shares a plural/stem prefix is not a match
    // ("ELECTRONS" for "ELECTRONEGATIVITY").
    if (!candKey.includes(' ') && !givKey.includes(' ') && !sameWordForm(candKey, givKey)) {
      const candStem = stemWord(candKey);
      const givenStem = stemWord(givKey);
      if (candStem !== givenStem && givenStem.length >= 2 &&
        (candSquash.startsWith(givenStem) || candSquash.endsWith(givenStem) ||
          givenSquash.startsWith(candStem) || givenSquash.endsWith(candStem))) return true;
    }
  }
  if (options.anyOrder !== true) {
    if (reorderedWords(candidate, given)) return true;
    if (!listMayReorder(candidate, options) && listReordered(candidate, given)) return true;
  }
  if (listExtraItems(candidate, given)) return true;
  if (extraContentWords(candidate, given)) return true;
  // A shorter answer that is only a few words of a short answer (or of a
  // semicolon list) is a missing-item case, not a match.
  if ((!isSentenceShape(candidate) || /;/.test(candidate)) && partialAnswer(candidate, given)) return true;
  return false;
}

function relaxedSingleMatch (candidate, given, options = {}) {
  if (relaxedWordsMatch(candidate, given)) return true;
  if (finalPhraseMatch(candidate, given)) return true;
  return listMatch(candidate, given, listMayReorder(candidate, options));
}

// Ratios compare by value order across ':', '/', "to" and spoken forms:
// "2:3", "2 to 3", "2/3" and "two to three" all have the key "2:3".
function ratioKey (s) {
  const t = foldNumberWords(stripDiacritics(stripHtml(s))).toLowerCase()
    .replace(/\s+/g, ' ').replace(/[.!?]+$/g, '').trim();
  if (!t || !/\d/.test(t)) return null;
  const num = '[+-]?\\d+(?:\\.\\d+)?';
  const pattern = new RegExp(`^${num}(?:\\s*(?::|\\/|\\bto\\b)\\s*${num})+$`);
  if (!pattern.test(t)) return null;
  const parts = t.split(/\s*(?::|\/|\bto\b)\s*/).map(Number);
  if (parts.some(value => !Number.isFinite(value))) return null;
  return parts.join(':');
}

// A two-part ratio also equals its decimal value: 1:2 == 0.5 == 50%.
function ratioNumericMatch (candidate, given) {
  const ck = ratioKey(candidate);
  if (!ck || !/^[^:]+:[^:]+$/.test(ck)) return false;
  const [a, b] = ck.split(':').map(Number);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b === 0) return false;
  const M = numericMeta(given);
  if (!M || (M.unit && M.unit !== '%')) return false;
  const value = M.percent ? M.value / 100 : M.value;
  return numbersEqual(a / b, value);
}

// Typing helpers: narrow guards for forms that look close but mean something
// different. They apply only in regular mode; strict mode uses its own path.
function ionicParts (s) {
  const n = normalizeFormula(String(s).replace(/[.!?]+$/, ''));
  const m = n.match(/^([a-z0-9().]+?)(\d*)([+-])$/);
  if (!m || !/[a-z]/.test(m[1])) return null;
  return { base: m[1], charge: (m[2] || '') + m[3] };
}

// An official ion such as "Na +" or "H+" must keep its charge. Bare "Na"
// and "H" are different species and must not match through punctuation
// stripping. A different charge (Na- or H2+) also fails.
function chargeConflict (candidate, given) {
  const raw = stripHtml(candidate).trim();
  if (raw.length > 8 || raw.split(/\s+/).filter(Boolean).length > 2) return false;
  const c = ionicParts(candidate);
  if (!c) return false;
  const g = ionicParts(given);
  if (!g) return textKey(given) === textKey(candidate);
  return c.base === g.base && c.charge !== g.charge;
}

// Plurals that are different words, not a number change: glass/glasses
// (material vs drinking glasses), species/specie (kind vs coin), good/goods
// (quality vs merchandise), and other lexical pairs.
const MEANING_CHANGING_NUMBER_PAIRS = new Set([
  'glass|glasses', 'specie|species', 'good|goods', 'air|airs', 'custom|customs',
  'content|contents', 'mean|means', 'manner|manners', 'arm|arms', 'paper|papers',
  'wood|woods', 'spectacle|spectacles'
]);
function meaningChangingNumber (candidate, given) {
  const a = textKey(candidate);
  const b = textKey(given);
  if (!a || !b || a === b) return false;
  return MEANING_CHANGING_NUMBER_PAIRS.has([a, b].sort().join('|'));
}

// A bare word that is only part of a multi-word numeric answer is not the
// answer: "HALF" for "ONE HALF" and "NEGATIVE" for "NEGATIVE TWO". Number
// words are folded to digits in textKey, so this check uses raw strict words.
function partialNumericWord (candidate, given) {
  const meta = numericMeta(candidate);
  if (!meta || meta.percent || meta.unit) return false;
  const cand = strictKey(candidate).split(/[\s-]+/).filter(Boolean);
  if (cand.length < 2 || !cand.every(word => /^[a-z]+$/.test(word))) return false;
  const giv = strictKey(given).split(/[\s-]+/).filter(Boolean);
  if (giv.length === 0 || giv.length >= cand.length) return false;
  return giv.every(word => cand.includes(word));
}

function singleAnswerMatches (candidate, given, options = {}) {
  if (chargeConflict(candidate, given)) return false;
  if (meaningChangingNumber(candidate, given)) return false;
  if (partialNumericWord(candidate, given)) return false;
  if (numericValue(candidate) !== null && numericValue(given) !== null && !numericMatch(candidate, given)) return false;
  const candKey = textKey(candidate);
  const givenKey = textKey(given);
  if (candKey && candKey === givenKey) return true;
  // Exact text that has no a-z0-9 characters (e.g. non-Latin digits).
  const rawA = stripHtml(candidate).replace(/\s+/g, ' ').trim().toLowerCase();
  const rawB = stripHtml(given).replace(/\s+/g, ' ').trim().toLowerCase();
  if (rawA && rawA === rawB) return true;
  // Spacing-only differences: "photo synthesis" == "photosynthesis".
  // Skip list-shaped text: "II, III" and "III, II" lose their separators
  // here and would otherwise look identical.
  if (!/[,;/&]/.test(candidate) && !/[,;/&]/.test(given) &&
    candKey.length >= 4 && candKey.replace(/ /g, '') === givenKey.replace(/ /g, '')) return true;
  if (numericMatch(candidate, given)) return true;
  if (ratioKey(candidate) && ratioKey(candidate) === ratioKey(given)) return true;
  if (ratioNumericMatch(candidate, given)) return true;
  if (looksLikeFormula(candidate) && normalizeFormula(candidate) === normalizeFormula(given)) return true;
  const flippedNegation = hasNegation(given) && !hasNegation(candidate);
  if (!flippedNegation && options.anyOrder !== true && !listMayReorder(candidate, options) && listReordered(candidate, given)) return false;
  const numericConflict = numericValue(candidate) !== null && numericValue(given) !== null && !numericMatch(candidate, given);
  if (!flippedNegation && !numericConflict && !isContentlessText(given) && oneLetterApart(candidate, given)) return true;
  if (relaxedSingleMatch(candidate, given, options)) return true;
  if (regularRejectGuard(candidate, given, options)) return false;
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
    if (commaParts.length > 1 && commaParts.every(p => p && wordCount(p) < 4 && (/[a-z]/i.test(p) || numericValue(p) !== null))) {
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
  const inOrder = /\b(?:in\s+this\s+order|in\s+the\s+order\s+(?:given|listed))\b/i.test(raw);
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
      // "(OR X OR Y)" is an alternate list, the same as "(ACCEPT: X or Y)".
      if (/^or\b/i.test(part)) {
        add(directives.accept, splitAcceptedForms(part.replace(/^or\b\s*/i, '')));
        handled = true;
        continue;
      }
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
    inOrder,
    directives
  };
}

// Strict comparison ignores capitalisation, diacritics and formatting, but
// keeps words and word order, and does not fold number words or drop articles.
function strictKey (s) {
  return expandMathSymbols(expandScripts(stripDiacritics(stripHtml(s))))
    .replace(/[¼½¾⅓⅔⅛⅜⅝⅞]/g, ch => ({ '¼': '1/4', '½': '1/2', '¾': '3/4', '⅓': '1/3', '⅔': '2/3', '⅛': '1/8', '⅜': '3/8', '⅝': '5/8', '⅞': '7/8' }[ch]))
    .replace(/[^a-z0-9\s+-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function strictSingleMatch (candidate, given) {
  const candKey = strictKey(candidate);
  const givenKey = strictKey(given);
  if (candKey && givenKey && candKey === givenKey) return true;
  // Exact text that has no a-z0-9 characters (e.g. non-Latin digits).
  const rawA = stripHtml(candidate).replace(/\s+/g, ' ').trim().toLowerCase();
  const rawB = stripHtml(given).replace(/\s+/g, ' ').trim().toLowerCase();
  if (rawA && rawA === rawB) return true;
  if (!candKey || !givenKey) return false;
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
    const removable = isOptionalParenContent(inner) && /[a-z]/i.test(inner) &&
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
    add(source);
    for (const part of splitTopLevelOr(source)) add(part);
  }
  for (const alternate of parsed.alternates) {
    for (const part of splitTopLevelOr(stripInstructionParens(alternate))) add(part);
  }
  return out;
}

// Exact option identity for the wrong-option rule. Case, diacritics, spacing
// and hyphens are folded, but signs in equations stay significant. A leading
// article is ignored so "the p-chlorotoluene" still names choice Z. Fuzzy
// spelling is not used here.
function mcOptionKey (value) {
  const words = strictKey(value).split(' ').filter(Boolean);
  let start = 0;
  while (words.length - start > 1 && ['the', 'a', 'an'].includes(words[start])) start++;
  return words.slice(start).join(' ');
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
  // choice, the rest is its text. Some source answerlines use a dash separator
  // instead, such as "Y-- COMMENSALISM" or "X—DENATURATION".
  const leading = answerText.match(/^\(?\s*([WXYZ])\s*(?:\)|--|[.:\-–—])\s*/i);
  const answerBody = stripInstructionParens(leading ? answerText.slice(leading[0].length).trim() : answerText);
  const parsed = parseAnswerline(answerline);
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
    // The chosen option is accepted by its own question text, its official
    // answer body and every official accept variant, all through the shared
    // matcher. This gives MC the same synonyms, articles, hyphens and number
    // forms as free text.
    const acceptedForms = [...new Set([correct.text, ...candidateForms(answerBody), ...parsed.alternates]
      .map(value => String(value ?? '').trim()).filter(Boolean))];
    const matchesChosen = value => acceptedForms.some(form => matchText(form, value));
    const namesOtherChoice = value => {
      const key = mcOptionKey(value);
      if (!key || mcOptionKey(correct.text) === key) return false;
      return choices.some(choice => choice.letter !== correct.letter && mcOptionKey(choice.text) === key);
    };
    // A typed option text may start with x, y or z ("x is greater than 2",
    // "y = 100(2t)"). Match the whole option text before reading a leading
    // letter so those answers are text, not choice labels.
    const answerKey = mcOptionKey(givenAnswer);
    const namedOptions = answerKey ? choices.filter(choice => mcOptionKey(choice.text) === answerKey) : [];
    if (namedOptions.length > 0 && !namedOptions.some(choice => choice.letter === correct.letter)) {
      return { directive: 'reject', directedPrompt: undefined };
    }
    if (namedOptions.some(choice => choice.letter === correct.letter)) {
      return matchesChosen(givenAnswer)
        ? { directive: 'accept', directedPrompt: undefined }
        : { directive: 'reject', directedPrompt: undefined };
    }
    if (namesOtherChoice(givenRest || givenAnswer)) {
      return { directive: 'reject', directedPrompt: undefined };
    }
    if (givenLetter) {
      if (givenLetter !== correct.letter) return { directive: 'reject', directedPrompt: undefined };
      // "X) Venus" when X is Mars is contradictory, so check the text too.
      if (givenRest && !matchesChosen(givenRest)) {
        return { directive: 'reject', directedPrompt: undefined };
      }
      return { directive: 'accept', directedPrompt: undefined };
    }
    if (matchesChosen(givenAnswer)) {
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
  return givenWords.every(w => candWords.some(c => c === w || sameWordForm(c, w) || (c.length >= 7 && tokenMatches(c, w))));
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
    if (chargeConflict(c, givenAnswer)) continue;
    if (meaningChangingNumber(c, givenAnswer)) continue;
    if (partialNumericWord(c, givenAnswer)) continue;
    if (numericValue(c) !== null && numericValue(givenAnswer) !== null && !numericMatch(c, givenAnswer)) continue;
    const candKey = textKey(c);
    if (givenKey && candKey === givenKey) return { directive: 'accept', directedPrompt: undefined };
    // Spacing-only differences: "photo synthesis" == "photosynthesis".
    if (givenKey && !/[,;/&]/.test(c) && !/[,;/&]/.test(givenAnswer) &&
      candKey.length >= 6 && candKey.replace(/ /g, '') === givenKey.replace(/ /g, '')) {
      return { directive: 'accept', directedPrompt: undefined };
    }
    if (givenFormula && looksLikeFormula(c) && normalizeFormula(c) === givenFormula) {
      return { directive: 'accept', directedPrompt: undefined };
    }
    const reorderedList = options.anyOrder !== true && !listMayReorder(c, options) && listReordered(c, givenAnswer);
    const numericConflict = numericValue(c) !== null && numericValue(givenAnswer) !== null && !numericMatch(c, givenAnswer);
    if (!reorderedList && !numericConflict && !(hasNegation(givenAnswer) && !hasNegation(c)) &&
      !isContentlessText(givenAnswer) && oneLetterApart(c, givenAnswer)) {
      return { directive: 'accept', directedPrompt: undefined };
    }
    if ((hasSymbolicForm(c) || hasSymbolicForm(givenAnswer)) && symbolicKey(c) === symbolicKey(givenAnswer)) {
      return { directive: 'accept', directedPrompt: undefined };
    }
    if (numericMatch(c, givenAnswer)) {
      return { directive: 'accept', directedPrompt: undefined };
    }
    if (ratioKey(c) && ratioKey(c) === ratioKey(givenAnswer)) {
      return { directive: 'accept', directedPrompt: undefined };
    }
    if (ratioNumericMatch(c, givenAnswer)) {
      return { directive: 'accept', directedPrompt: undefined };
    }
  }

  // 1b. Regular-mode leniency: filler words, simple verb forms, list
  //     separators, and the final verb phrase of a short official answer.
  for (const c of candidates) {
    if (chargeConflict(c, givenAnswer) || meaningChangingNumber(c, givenAnswer)) continue;
    if (partialNumericWord(c, givenAnswer)) continue;
    if (numericValue(c) !== null && numericValue(givenAnswer) !== null && !numericMatch(c, givenAnswer)) continue;
    if (relaxedSingleMatch(c, givenAnswer, options)) return { directive: 'accept', directedPrompt: undefined };
  }
  // 1c. Regular-mode guards stop false accepts from the fuzzy matcher.
  for (const c of candidates) {
    if (regularRejectGuard(c, givenAnswer, options)) return { directive: 'reject', directedPrompt: undefined };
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
    if (res.directive === 'accept' && allWordsPresent(variant, givenAnswer) && !partialAnswer(variant, givenAnswer)) return res;
    if (res.directive === 'prompt') best = res;
  }
  const rawRes = qbCheck(answerline, givenAnswer);
  if (rawRes.directive === 'accept' && candidates.some(c => allWordsPresent(c, givenAnswer)) && !partialAnswer(answerline, givenAnswer)) return rawRes;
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
  const inOrder = parsed.inOrder === true || options.inOrder === true;
  if (directives.reject.some(p => rejectMatches(p, givenAnswer))) return reject;
  if (candidateForms(parsed.main).some(c => partialNumericWord(c, givenAnswer))) return reject;
  // A bare subject word of a multi-word main answer ("bioluminescent" for
  // "BIOLUMINESCENT ANIMALS") is not the answer, even when a related-form
  // ALSO ACCEPT alternate looks close enough for the fuzzy matcher. An exact
  // official alternate ("SULFUR" for "SULFURIC ACID (ACCEPT: SULFUR)") stays.
  const subjectWords = textKey(parsed.main).split(' ').filter(Boolean);
  let subjectStart = 0;
  while (subjectStart < subjectWords.length - 1 && LEADING_FILLER.has(subjectWords[subjectStart])) subjectStart++;
  const subjectContent = subjectWords.slice(subjectStart);
  if (subjectContent.length >= 2 && /^[a-z]{2,}$/.test(subjectContent[0])) {
    const givenWords = textKey(givenAnswer).split(' ').filter(Boolean);
    let givenStart = 0;
    while (givenStart < givenWords.length - 1 && LEADING_FILLER.has(givenWords[givenStart])) givenStart++;
    const givenContent = givenWords.slice(givenStart);
    if (givenContent.length === 1 && (givenContent[0] === subjectContent[0] || sameWordForm(givenContent[0], subjectContent[0]))) {
      const officialKeys = [...candidateForms(parsed.main), ...directives.accept]
        .map(form => textKey(form)).filter(Boolean);
      if (!officialKeys.includes(textKey(givenAnswer))) return reject;
    }
  }
  // A bare Roman numeral is only a part of a multi-word answer ("III" for
  // "Quadrant III"), even when the answerline lists the Arabic alternate "3".
  // Keep multi-item Roman lists such as "II, III" on the normal list path.
  const givenKeyWords = textKey(givenAnswer).split(' ').filter(Boolean);
  if (givenKeyWords.length === 1 && /^[ivxlcdm]+$/.test(givenKeyWords[0]) && partialAnswer(parsed.main, givenAnswer)) return reject;
  const mainMeta = numericMeta(parsed.main);
  const givenMeta = numericMeta(givenAnswer);
  for (const p of directives.accept) {
    if (!singleAnswerMatches(p, givenAnswer, { anyOrder, inOrder })) continue;
    // A bare-number official alternate ("6 METERS [ACCEPT: 6]") still must
    // not accept a conflicting unit from the student ("6 seconds").
    const altMeta = numericMeta(p);
    if (mainMeta && mainMeta.unit && altMeta && !altMeta.unit && givenMeta && givenMeta.unit &&
      givenMeta.unit !== mainMeta.unit && !(givenMeta.percent && numbersEqual(givenMeta.value / 100, mainMeta.value))) {
      continue;
    }
    return { directive: 'accept', directedPrompt: undefined };
  }
  const promptHit = directives.prompt.find(p => singleAnswerMatches(p, givenAnswer, { anyOrder, inOrder }));
  if (promptHit) return { directive: 'prompt', directedPrompt: promptHit };

  const accepted = answerList(options.acceptedAnswers);
  if (accepted.length) {
    const prompts = answerList(options.promptAnswers);
    const rejects = answerList(options.rejectAnswers);

    // An exact match on a listed reject answer is always rejected.
    if (rejects.some(r => rejectMatches(r, givenAnswer))) return reject;

    const exactIdx = accepted.findIndex(a => singleAnswerMatches(a, givenAnswer, { anyOrder, inOrder }));
    if (exactIdx !== -1) return { directive: 'accept', directedPrompt: undefined, matchedIndex: exactIdx };

    if (prompts.some(p => singleAnswerMatches(p, givenAnswer, { anyOrder, inOrder }))) {
      return { directive: 'prompt', directedPrompt: undefined };
    }

    let prompted = false;
    for (let i = 0; i < accepted.length; i++) {
      const res = checkSingleAnswer(accepted[i], givenAnswer, { ...options, single: true, anyOrder, inOrder });
      if (res.directive === 'accept') return { directive: 'accept', directedPrompt: undefined, matchedIndex: i };
      if (res.directive === 'prompt') prompted = true;
    }
    if (prompted) return { directive: 'prompt', directedPrompt: undefined };

    const rawPrompt = qbCheck(answerline, givenAnswer);
    if (rawPrompt.directive === 'prompt') return { directive: 'prompt', directedPrompt: undefined };
    return reject;
  }

  return checkSingleAnswer(parsed.main || answerline, givenAnswer, { ...options, anyOrder, inOrder });
}
