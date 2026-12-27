// Browser speech helpers for singleplayer voice mode.
//
// Uses the Web Speech API (speechSynthesis and, optionally,
// SpeechRecognition). No API key, no server calls, no extra dependencies.

export const SPEECH_UNSUPPORTED_MESSAGE = 'This browser does not support speech synthesis, so voice mode is unavailable. Text reading still works.';
export const RECOGNITION_UNSUPPORTED_MESSAGE = 'This browser does not support speech recognition. Type your answers instead.';

export const SPEECH_RATE_MIN = 0.5;
export const SPEECH_RATE_MAX = 2;
export const SPEECH_PITCH_MIN = 0.5;
export const SPEECH_PITCH_MAX = 1.5;

// A short pause between the statement of a tossup and its question.
export const SPEECH_PAUSE_MS = 450;
export const SPEECH_PREVIEW_TEXT = 'In 49 B.C., Julius Caesar crossed the Rubicon. Who became the first Roman emperor?';

function clamp (value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function clampSpeechRate (value) {
  return clamp(value, SPEECH_RATE_MIN, SPEECH_RATE_MAX, 1);
}

export function clampSpeechPitch (value) {
  return clamp(value, SPEECH_PITCH_MIN, SPEECH_PITCH_MAX, 1);
}

const ENTITY_MAP = {
  nbsp: ' ',
  amp: '&',
  quot: '"',
  apos: "'",
  lt: '<',
  gt: '>',
  mdash: '—',
  ndash: '–',
  hellip: '...',
  lsquo: "'",
  rsquo: "'",
  ldquo: '"',
  rdquo: '"',
  rarr: '→',
  larr: '←',
  harr: '↔',
  times: '×',
  deg: '°',
  middot: '·',
  bull: '•'
};

function decodeEntity (match, name) {
  const lower = name.toLowerCase();
  if (lower.startsWith('#x')) {
    const code = parseInt(name.slice(2), 16);
    return Number.isFinite(code) && code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : match;
  }
  if (name.startsWith('#')) {
    const code = parseInt(name.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : match;
  }
  return ENTITY_MAP[lower] ?? match;
}

// Strips HTML tags and the entities packets use, so speech synthesis reads
// the words and not markup. Collapses runs of whitespace.
export function cleanSpeechText (html) {
  return String(html ?? '')
    // Superscript and subscript tags usually sit inside a word: 1<sup>st</sup>.
    .replace(/<\/?(?:sup|sub)\b[^>]*>/gi, '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, decodeEntity)
    .replace(/\s+/g, ' ')
    .trim();
}

// ── Pronunciation rules ─────────────────────────────────────────────────────
// Everything that changes what the voice says lives in this one object, so
// pronunciation can be tuned without touching the reader. Rules run in the
// order they are listed in prepareSpeechText().
export const PRONUNCIATION_RULES = {
  // Symbols and marks said as words, never as characters.
  symbols: [
    ['→', ' to '],
    ['⟶', ' to '],
    ['->', ' to '],
    ['←', ' from '],
    ['⟵', ' from '],
    ['<-', ' from '],
    ['↔', ' and '],
    ['⇒', ' implies '],
    ['&', ' and '],
    ['+', ' plus '],
    ['=', ' equals '],
    ['×', ' times '],
    ['÷', ' divided by '],
    ['°', ' degrees '],
    ['%', ' percent '],
    ['§', ' section '],
    ['№', ' number '],
    ['#', ' number '],
    ['•', ', '],
    ['·', ', '],
    ['†', ''],
    ['‡', ''],
    ['…', '...']
  ],
  // Abbreviations said as full words. Dotted dates go before other
  // abbreviations so "B.C.E." is not half-replaced.
  abbreviations: [
    [/\be\.g\./gi, 'for example'],
    [/\bi\.e\./gi, 'that is'],
    [/\betc\./gi, 'et cetera'],
    [/\bvs\.?(?=\s|$)/gi, 'versus'],
    [/\bMr\./g, 'Mister'],
    [/\bMrs\./g, 'Missus'],
    [/\bMs\./g, 'Miss'],
    [/\bDr\./g, 'Doctor'],
    [/\bSt\./g, 'Saint'],
    [/\bJr\./g, 'Junior'],
    [/\bSr\./g, 'Senior'],
    [/\bNo\.(?=\s*\d)/g, 'number'],
    [/\bapprox\./gi, 'approximately'],
    [/\bcf\./gi, 'compare'],
    [/\bca\.(?=\s*\d)/gi, 'circa'],
    [/\bc\.(?=\s*\d)/g, 'circa'],
    [/\bfl\.(?=\s*\d)/g, 'flourished'],
    [/\br\.(?=\s*\d)/g, 'reigned'],
    [/\bd\.(?=\s*\d)/g, 'died'],
    [/\bb\.(?=\s*\d)/g, 'born'],
    [/\bCh\.(?=\s*\d)/g, 'Chapter'],
    [/\bVol\.(?=\s*\d)/g, 'Volume'],
    [/\bpp\.(?=\s*\d)/g, 'pages'],
    [/\bp\.(?=\s*\d)/g, 'page'],
    [/\bB\.C\.E\./g, (match, offset, whole) => eraReplacement('B C E', match, offset, whole)],
    [/\bC\.E\./g, (match, offset, whole) => eraReplacement('C E', match, offset, whole)],
    [/\bB\.C\./g, (match, offset, whole) => eraReplacement('B C', match, offset, whole)],
    [/\bA\.D\./g, (match, offset, whole) => eraReplacement('A D', match, offset, whole)]
  ],
  // Common Latin phrases, written the way an English voice says them.
  phrases: [
    [/\bveni,\s*vidi,\s*vici\b/gi, 'Way-nee, wee-dee, wee-kee'],
    [/\bcarpe diem\b/gi, 'Car-pay dee-em'],
    [/\balea iacta est\b/gi, 'Ah-lay-uh yahk-tuh est'],
    [/\btempus fugit\b/gi, 'Tem-puss foo-git'],
    [/\be pluribus unum\b/gi, 'Ay ploo-rih-boos oo-noom']
  ],
  // Latin and Roman names that English voices tend to misplace the stress or
  // vowel sounds in. Keys are lowercase, values are what the voice says.
  names: {
    cui: 'kwi',
    aeneid: 'Uh-nee-id',
    aeneas: 'Uh-nee-us',
    thucydides: 'Thoo-sid-ih-deez',
    herodotus: 'Huh-rod-uh-tuss',
    xenophon: 'Zen-uh-fun',
    pericles: 'Per-ih-kleez',
    themistocles: 'Thuh-miss-tuh-kleez',
    alcibiades: 'Al-sih-bye-uh-deez',
    miltiades: 'Mil-tie-uh-deez',
    leonidas: 'Lee-on-ih-duss',
    pisistratus: 'Pie-siss-truh-tuss',
    peisistratus: 'Pie-siss-truh-tuss',
    laocoön: 'Lay-ah-koh-on',
    laocoon: 'Lay-ah-koh-on',
    phaethon: 'Fay-uh-thon',
    deucalion: 'Doo-kay-lee-on',
    cinyras: 'Sin-ih-russ',
    iphigenia: 'If-ih-jen-eye-uh',
    calliope: 'Kuh-lye-uh-pee',
    clio: 'Kly-oh',
    euterpe: 'Yoo-ter-pee',
    erato: 'Err-uh-toh',
    melpomene: 'Mel-pom-uh-nee',
    polyhymnia: 'Polly-him-nee-uh',
    terpsichore: 'Terp-sick-uh-ree',
    thalia: 'Thuh-lye-uh',
    urania: 'Yoo-ray-nee-uh',
    maecenas: 'My-see-nus',
    vercingetorix: 'Ver-sin-jet-oh-rix',
    boudicca: 'Boo-dih-kuh',
    cincinnatus: 'Sin-sin-nay-tuss',
    scipio: 'Sip-ee-oh',
    masinissa: 'Mass-ih-niss-uh',
    mithridates: 'Mith-rih-day-teez',
    gaius: 'Guy-us',
    gnaeus: 'Nye-us',
    catullus: 'Kuh-tull-us',
    vergil: 'Virgil',
    clytemnestra: 'Kly-tem-ness-truh',
    menelaus: 'Men-uh-lay-us',
    laertes: 'Lay-er-teez',
    telemachus: 'Tuh-lem-uh-kuss',
    charybdis: 'Kuh-rib-diss',
    charon: 'Care-on',
    cerberus: 'Sur-buh-russ',
    persephone: 'Per-sef-uh-nee',
    cassiopeia: 'Kass-ee-oh-pee-uh',
    cepheus: 'See-fee-us',
    bellerophon: 'Buh-lair-uh-fon',
    daedalus: 'Ded-uh-luss',
    aegeus: 'Ay-jee-us',
    ariadne: 'Air-ee-ad-nee'
  },
  // All-caps words that should be said letter by letter. Other all-caps words
  // without a vowel are spelled too; the rest are title-cased so the voice
  // says them as words instead of shouting or spelling.
  spelledAcronyms: ['SPQR', 'USA', 'US', 'UK', 'USSR', 'ID', 'DC', 'MD', 'CD', 'CC', 'MM', 'MC'],
  // "Chapter IV", "World War II", "Louis XIV": the words that turn a Roman
  // numeral into a cardinal ("four") rather than an ordinal ("the fourteenth").
  romanKeywords: [
    'war', 'wars', 'book', 'chapter', 'part', 'volume', 'act', 'scene', 'legion',
    'section', 'class', 'grade', 'page', 'line', 'number', 'appendix', 'psalm',
    'canto', 'epistle', 'tablet', 'dynasty', 'olympiad'
  ],
  romanNameStopwords: [
    'the', 'a', 'an', 'in', 'on', 'at', 'of', 'to', 'for', 'from', 'by', 'with',
    'and', 'or', 'but', 'this', 'that', 'these', 'those', 'he', 'she', 'it',
    'they', 'we', 'you', 'his', 'her', 'its', 'their', 'our', 'my', 'when',
    'while', 'after', 'before', 'during', 'since', 'because', 'although', 'if',
    'as', 'so', 'then', 'there', 'here', 'also', 'however'
  ],
  // All-caps words that look like Roman numerals but are not.
  romanWordExceptions: ['MIX', 'CIV', 'DIV', 'LIV', 'DC', 'MD', 'CD', 'CC', 'MM', 'MC']
};

const SPELLED_ACRONYMS = new Set(PRONUNCIATION_RULES.spelledAcronyms);
const ROMAN_KEYWORDS = new Set(PRONUNCIATION_RULES.romanKeywords);
const ROMAN_NAME_STOPWORDS = new Set(PRONUNCIATION_RULES.romanNameStopwords);
const ROMAN_WORD_EXCEPTIONS = new Set(PRONUNCIATION_RULES.romanWordExceptions);

// Keeps the full stop after a dotted era (B.C., A.D.) only when it ends a
// sentence, so "A.D. 79" and "44 B.C. he" do not get a false full stop.
function eraReplacement (code, match, offset, whole) {
  const after = whole.slice(offset + match.length);
  const endsSentence = after === '' ||
    /^[.,;:!?)\]"']/.test(after) ||
    /^\s+["'([]?[A-Z]/.test(after);
  return endsSentence ? `${code}.` : code;
}

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

export function numberToWords (value) {
  const n = Math.max(0, Math.min(3999, Math.floor(Number(value) || 0)));
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? '-' + ONES[n % 10] : '');
  if (n < 1000) return ONES[Math.floor(n / 100)] + ' hundred' + (n % 100 ? ' ' + numberToWords(n % 100) : '');
  return ONES[Math.floor(n / 1000)] + ' thousand' + (n % 1000 ? ' ' + numberToWords(n % 1000) : '');
}

const ORDINAL_WORDS = {
  one: 'first',
  two: 'second',
  three: 'third',
  four: 'fourth',
  five: 'fifth',
  six: 'sixth',
  seven: 'seventh',
  eight: 'eighth',
  nine: 'ninth',
  ten: 'tenth',
  eleven: 'eleventh',
  twelve: 'twelfth',
  thirteen: 'thirteenth',
  fourteen: 'fourteenth',
  fifteen: 'fifteenth',
  sixteen: 'sixteenth',
  seventeen: 'seventeenth',
  eighteen: 'eighteenth',
  nineteen: 'nineteenth',
  twenty: 'twentieth',
  thirty: 'thirtieth',
  forty: 'fortieth',
  fifty: 'fiftieth',
  sixty: 'sixtieth',
  seventy: 'seventieth',
  eighty: 'eightieth',
  ninety: 'ninetieth',
  hundred: 'hundredth',
  thousand: 'thousandth'
};

export function ordinalWord (value) {
  const words = numberToWords(value);
  const parts = words.split(/([ -])/);
  for (let i = parts.length - 1; i >= 0; i--) {
    if (ORDINAL_WORDS[parts[i]]) {
      parts[i] = ORDINAL_WORDS[parts[i]];
      break;
    }
  }
  return parts.join('');
}

// Returns 0 when the token is not a well-formed Roman numeral.
export function romanToNumber (roman) {
  const token = String(roman ?? '');
  if (!/^M{0,3}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})$/.test(token) || !token) return 0;
  const values = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
  let total = 0;
  for (let i = 0; i < token.length; i++) {
    const current = values[token[i]];
    const next = values[token[i + 1]] || 0;
    total += current < next ? -current : current;
  }
  return total;
}

function keepCase (from, to) {
  const first = from[0];
  return first && first === first.toUpperCase() && first !== first.toLowerCase()
    ? to[0].toUpperCase() + to.slice(1)
    : to;
}

// Latin spelled with macrons, using the same rules as tools/tts-bakeoff.js:
// c is a hard k, ch is a k sound and cui is "kwi".
export function respellLatinWord (word) {
  return String(word)
    .replace(/(?<!\p{L})cu[iī](?!\p{L})/giu, match => keepCase(match, 'kwi'))
    .replace(/ch/gi, match => keepCase(match, 'k'))
    .replace(/c(?=[eēiīyȳ]|ae|oe)/gi, match => keepCase(match, 'k'));
}

function escapeRegExp (value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const NAMES_RE = new RegExp(
  `\\b(?:${Object.keys(PRONUNCIATION_RULES.names).map(escapeRegExp).join('|')})\\b`,
  'gi'
);

const MACRON_WORD_RE = /[\p{L}]*[āēīōūȳĀĒĪŌŪȲ][\p{L}]*/gu;

const QUESTION_START = /^(?:Who|Whom|Whose|What|Which|Where|When|Why|How|In\s+(?:which|what)|On\s+(?:which|what)|By\s+(?:which|what)|For\s+(?:which|what)|From\s+(?:which|what)|Of\s+(?:which|what)|To\s+(?:which|what)|With\s+(?:which|what)|According\s+to|Name|Give|Identify|Describe|Translate|Tell|State|List|Define|Explain)\b/i;

function normalizeDashesAndQuotes (text) {
  return text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/(\d)\s*[-–—]\s*(\d)/g, '$1 to $2')
    .replace(/\s*[–—]\s*/g, ', ');
}

function applySymbols (text) {
  let result = text;
  for (const [symbol, replacement] of PRONUNCIATION_RULES.symbols) {
    result = result.split(symbol).join(replacement);
  }
  return result;
}

function applyAbbreviations (text) {
  let result = text;
  for (const [pattern, replacement] of PRONUNCIATION_RULES.abbreviations) {
    result = result.replace(pattern, replacement);
  }
  return result;
}

function normalizeParentheticals (text) {
  return text
    // Square brackets usually hold editor or moderator notes ("[prompt on …]"),
    // not words for the reader to say.
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\(([^()]*)\)/g, (match, inner, offset, whole) => {
      const trimmed = inner.trim();
      if (!trimmed) return ' ';
      const before = whole[offset - 1] || '';
      const after = whole[offset + match.length] || '';
      // Optional prefix inside a word, as in "(Prō)Tegere": keep the word whole.
      if (/[A-Za-z]/.test(after) && !/\s/.test(trimmed)) return trimmed;
      if (/[A-Za-z]/.test(before) && /[A-Za-z]/.test(after)) return trimmed;
      // Pronunciation guides such as "(KIK-eh-roh)" are for the eye only.
      if (/^[A-Za-zĀ-ſ'".,\-\s*]+$/.test(trimmed) && /[A-Z]{2,}[\s-]/.test(trimmed)) return ' ';
      // Other asides are read with a pause before and after.
      return `, ${trimmed}, `;
    });
}

function replaceRomanNumerals (text) {
  return text.replace(/\b([IVXLCDM]{1,15})\b/g, (match, token, offset, whole) => {
    if (ROMAN_WORD_EXCEPTIONS.has(token)) return match;
    const value = romanToNumber(token);
    if (!value) return match;

    const before = whole.slice(0, offset);
    const after = whole.slice(offset + match.length);
    const prevMatch = before.match(/([A-Za-z]+)\s*$/);
    const prevWord = prevMatch ? prevMatch[1] : '';
    const keyword = Boolean(prevMatch) && ROMAN_KEYWORDS.has(prevWord.toLowerCase());
    const named = /^[A-Z][a-z]+$/.test(prevWord) && !ROMAN_NAME_STOPWORDS.has(prevWord.toLowerCase());
    const single = token.length === 1;

    if (single && !keyword && !named) return match;
    // "I" after a name is a numeral before punctuation or a sentence, while
    // "Marcus I think" is still the pronoun. A few verbs that follow a regnal
    // name ("Louis I was king") also count.
    if (token === 'I' && !keyword && /^[a-z]/.test(after.trimStart()) &&
      !/^(?:was|is|reigned|became|ruled|succeeded|died|born|of|the|and|who)\b/i.test(after.trimStart())) return match;

    if (keyword) return numberToWords(value);
    if (named) return `the ${ordinalWord(value)}`;
    return numberToWords(value);
  });
}

function applyLatin (text) {
  return text.replace(MACRON_WORD_RE, word => respellLatinWord(word));
}

function applyPhrases (text) {
  let result = text;
  for (const [pattern, replacement] of PRONUNCIATION_RULES.phrases) {
    result = result.replace(pattern, replacement);
  }
  return result;
}

function applyNames (text) {
  return text.replace(NAMES_RE, match => PRONUNCIATION_RULES.names[match.toLowerCase()] ?? match);
}

function normalizeDates (text) {
  return text.replace(/\b(BCE|BC|AD|CE)\b/g, match => match.split('').join(' '));
}

function normalizeAllCaps (text) {
  return text
    // Dotted initialisms: "S.P.Q.R." -> "S P Q R", "J.R.R." -> "J R R".
    .replace(/\b(?:[A-Z]\.){2,}/g, match => match.replace(/\./g, ' ').trim())
    .replace(/\b[A-Z]{2,}\b/g, word => {
      if (SPELLED_ACRONYMS.has(word)) return word.split('').join(' ');
      if (!/[AEIOUY]/.test(word) && word.length <= 5) return word.split('').join(' ');
      return word[0] + word.slice(1).toLowerCase();
    });
}

function tidyPunctuation (text) {
  return text
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/([,;:])\s*(?=[,.;:!?])/g, '')
    .replace(/\.(?=[,;:!?])/g, '')
    .replace(/\s*,\s*,+\s*/g, ', ')
    .replace(/^\s*[,;:]+\s*/, '')
    .replace(/\s*[,;:]+\s*$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

// Everything the speech engine receives goes through here: pronunciation,
// symbols, Roman numerals, dates, abbreviations and all-caps handling.
export function prepareSpeechText (raw) {
  let text = cleanSpeechText(raw);
  if (!text) return '';
  text = normalizeDashesAndQuotes(text);
  text = applySymbols(text);
  text = applyAbbreviations(text);
  text = normalizeDates(text);
  text = normalizeParentheticals(text);
  text = replaceRomanNumerals(text);
  text = applyLatin(text);
  text = applyPhrases(text);
  text = applyNames(text);
  text = normalizeAllCaps(text);
  // Drop the remaining accents so English voices do not stumble on macrons.
  text = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return tidyPunctuation(text);
}

export function formatAnswerForSpeech (answer) {
  let text = String(answer ?? '');
  // Directives and alternative forms are for the eye; say the first form.
  text = text.replace(/\[[^\]]*\]/g, ' ');
  text = text.replace(/\{([^{}]*)\}/g, (match, inner) => inner.split(/\/+/)[0].trim());
  text = text.replace(/\s+\/\s+/g, ' or ');
  text = text.replace(/^\s*ANSWER:\s*/i, '');
  return prepareSpeechText(text);
}

// The words a reader says for one bonus part. The leadin is only said before
// the first part.
export function buildBonusSpeech (bonus, partIndex = 0) {
  const parts = bonus?.parts;
  if (!Array.isArray(parts) || !parts[partIndex]) return '';
  const part = `Bonus part ${partIndex + 1}. ${prepareSpeechText(parts[partIndex])}`;
  if (partIndex === 0 && bonus.leadin) {
    return `${prepareSpeechText(bonus.leadin)} ${part}`;
  }
  return part;
}

// Splits a tossup into its statement and final question, with a pause between
// them so the reader sounds like a moderator. Returns chunks for the queue.
export function splitTossupSpeech (raw) {
  const text = prepareSpeechText(raw);
  if (!text) return [];
  const sentences = text.split(/(?<=[.!?])\s+/).map(sentence => sentence.trim()).filter(Boolean);
  if (sentences.length > 1) {
    const last = sentences[sentences.length - 1];
    const probe = last.replace(/^["'“”]+|["'“”]+$/g, '');
    if (QUESTION_START.test(probe) || /\?$/.test(probe)) {
      return [
        { text: sentences.slice(0, -1).join(' '), pauseAfterMs: SPEECH_PAUSE_MS },
        { text: last, pauseAfterMs: 0 }
      ];
    }
  }
  return [{ text, pauseAfterMs: 0 }];
}

// Where to start speaking again after a pause. A boundary that lands inside
// a word goes back to the start of that word, and a boundary on a space moves
// on to the next word.
export function resumeSpeechIndex (text, index) {
  const s = String(text ?? '');
  const isWord = ch => Boolean(ch) && /[A-Za-z0-9\u00C0-\u024F']/.test(ch);
  let i = Math.max(0, Math.min(s.length, Math.floor(Number(index) || 0)));
  while (i > 0 && isWord(s[i - 1]) && isWord(s[i] || '')) i--;
  while (i < s.length && /\s/.test(s[i])) i++;
  return i;
}

// Picks the saved voice, or a sensible English default, or the first voice.
export function chooseVoice (voices, voiceURI) {
  if (!Array.isArray(voices) || voices.length === 0) return null;
  if (voiceURI) {
    const saved = voices.find(voice => voice.voiceURI === voiceURI || voice.name === voiceURI);
    if (saved) return saved;
  }
  const english = voices.filter(voice => /^en([-_]|$)/i.test(voice.lang || ''));
  const pool = english.length > 0 ? english : voices;
  return pool.find(voice => voice.default) ||
    pool.find(voice => /^en-US([-_]|$)/i.test(voice.lang || '')) ||
    pool[0];
}

export function sortVoicesForMenu (voices) {
  if (!Array.isArray(voices)) return [];
  const isEnglish = voice => /^en([-_]|$)/i.test(voice.lang || '');
  return voices.slice().sort((a, b) => {
    const englishDiff = Number(isEnglish(b)) - Number(isEnglish(a));
    if (englishDiff !== 0) return englishDiff;
    const langDiff = String(a.lang || '').localeCompare(String(b.lang || ''));
    if (langDiff !== 0) return langDiff;
    return String(a.name || '').localeCompare(String(b.name || ''));
  });
}

export function voiceOptionLabel (voice) {
  const name = voice?.name || 'Voice';
  return voice?.lang ? `${name} (${voice.lang})` : name;
}

function getDefaultSynth () {
  if (typeof window === 'undefined') return null;
  if (window.speechSynthesis && typeof window.SpeechSynthesisUtterance === 'function') {
    return window.speechSynthesis;
  }
  return null;
}

export function speechSupported () {
  return Boolean(getDefaultSynth());
}

// Reads text aloud through speechSynthesis without blocking the caller.
//
// Options:
//   synth      speechSynthesis-like object (tests inject a fake)
//   Utterance  SpeechSynthesisUtterance-like constructor (tests inject a fake)
//   settings   object or function returning the current settings
//   onStateChange called with { speaking, paused, reason } when state changes.
//              reason is 'started', 'gap', 'finished', 'stopped', 'paused' or
//              'resumed'. Only 'finished' means the queue ran out by itself.
//   setTimeout / clearTimeout  injectable for tests
export class SpeechController {
  constructor ({
    synth = null,
    Utterance = null,
    settings = {},
    onStateChange = () => {},
    setTimeout: setTimeoutFn = null,
    clearTimeout: clearTimeoutFn = null
  } = {}) {
    this.synth = synth || getDefaultSynth();
    this.Utterance = Utterance || (typeof window !== 'undefined' ? window.SpeechSynthesisUtterance : null);
    this.getSettings = typeof settings === 'function' ? settings : () => settings;
    this.onStateChange = onStateChange;
    this.setTimeout = setTimeoutFn || ((fn, ms) => setTimeout(fn, ms));
    this.clearTimeout = clearTimeoutFn || (handle => clearTimeout(handle));
    this.queue = [];
    this.current = null;
    this.paused = false;
    this.pauseTimer = null;
    this.watchdogTimer = null;
    this.token = 0;
  }

  get supported () {
    return Boolean(this.synth) && Boolean(this.Utterance) && typeof this.synth.speak === 'function';
  }

  get speaking () {
    return Boolean(this.current);
  }

  get isPaused () {
    return this.paused;
  }

  get busy () {
    // True while an utterance, the gap between tossup chunks, or a paused
    // queue still has speech to deliver.
    return Boolean(this.current || this.pauseTimer || (this.paused && this.queue.length > 0));
  }

  _notify (reason = '') {
    this.onStateChange({ speaking: Boolean(this.current), paused: this.paused, reason });
  }

  _voices () {
    try {
      return typeof this.synth?.getVoices === 'function' ? (this.synth.getVoices() || []) : [];
    } catch {
      return [];
    }
  }

  // Replaces anything currently speaking or queued.
  speak (text, options = {}) {
    this.stop();
    return this.enqueue(text, options);
  }

  // Reads a tossup as its statement and question, with a pause between them.
  speakTossup (text, options = {}) {
    this.stop();
    const chunks = splitTossupSpeech(text);
    if (chunks.length === 0) return false;
    let started = false;
    for (const chunk of chunks) {
      if (this.enqueue(chunk.text, { ...options, pauseAfterMs: chunk.pauseAfterMs })) started = true;
    }
    return started;
  }

  // Adds text to the end of the queue and starts speaking if idle.
  enqueue (text, { rate, pitch, pauseAfterMs = 0 } = {}) {
    const spoken = prepareSpeechText(text);
    if (!this.supported || !spoken) return false;
    this.queue.push({ text: spoken, charIndex: 0, rate, pitch, pauseAfterMs });
    if (!this.current && !this.paused && !this.pauseTimer) this._speakNext(this.token);
    return true;
  }

  _clearWatchdog () {
    if (this.watchdogTimer) {
      this.clearTimeout(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  // Some browsers stop firing events while speech is still marked current.
  // This timer moves the queue on if an utterance never reports its end.
  _startWatchdog (token, item) {
    this._clearWatchdog();
    const prefs = this.getSettings() || {};
    const rate = clampSpeechRate(item.rate ?? prefs.voiceRate);
    const limit = Math.max(10000, Math.ceil((item.text.length * 120) / rate) + 5000);
    this.watchdogTimer = this.setTimeout(() => {
      this.watchdogTimer = null;
      if (token !== this.token || this.current !== item) return;
      if (this.synth && typeof this.synth.cancel === 'function') {
        try {
          this.synth.cancel();
        } catch { /* ignore */ }
      }
      this._afterCurrent(token, item);
    }, limit);
  }

  _afterCurrent (token, item) {
    this._clearWatchdog();
    this.current = null;
    if (item.pauseAfterMs > 0 && this.queue.length > 0) {
      this._notify('gap');
      this.pauseTimer = this.setTimeout(() => {
        this.pauseTimer = null;
        if (token === this.token) this._speakNext(token);
      }, item.pauseAfterMs);
      return;
    }
    this._speakNext(token);
  }

  _speakNext (token) {
    if (token !== this.token || !this.supported || this.paused) return;
    const item = this.queue.shift();
    if (!item) {
      this.current = null;
      this._notify('finished');
      return;
    }
    this.current = item;

    const prefs = this.getSettings() || {};
    const utterance = new this.Utterance(item.text);
    utterance.rate = clampSpeechRate(item.rate ?? prefs.voiceRate);
    utterance.pitch = clampSpeechPitch(item.pitch ?? prefs.voicePitch);
    const voice = chooseVoice(this._voices(), prefs.voiceURI);
    if (voice) {
      utterance.voice = voice;
      if (voice.lang) utterance.lang = voice.lang;
    }
    item.utterance = utterance;

    utterance.onboundary = (event) => {
      if (this.current === item) item.charIndex = Math.max(0, event?.charIndex ?? 0);
    };
    utterance.onend = () => {
      if (token !== this.token || this.current !== item) return;
      this._afterCurrent(token, item);
    };
    utterance.onerror = () => {
      if (token !== this.token || this.current !== item) return;
      // stop()/pause() cancel the utterance and bump the token first, so a
      // cancel that arrives late is ignored. Any other error must not leave
      // the queue stuck: clear the item and move on.
      this._afterCurrent(token, item);
    };

    try {
      this.synth.speak(utterance);
    } catch {
      this.current = null;
      this._speakNext(token);
      return;
    }
    if (this.current === item && token === this.token) this._startWatchdog(token, item);
    this._notify('started');
  }

  stop () {
    this.token++;
    this.queue = [];
    this.current = null;
    this.paused = false;
    this._clearWatchdog();
    if (this.pauseTimer) {
      this.clearTimeout(this.pauseTimer);
      this.pauseTimer = null;
    }
    if (this.synth && typeof this.synth.cancel === 'function') {
      try {
        this.synth.cancel();
      } catch { /* the browser is shutting speech down */ }
    }
    this._notify('stopped');
  }

  // Pause remembers where the reader was (from onboundary events) and stops
  // the synthesizer. Resume speaks the rest, which works on browsers whose
  // native pause() gets stuck.
  pause () {
    if (!this.supported || this.paused) return false;
    if (!this.current && !this.pauseTimer) return false;
    const item = this.current;
    this.paused = true;
    this.token++;
    this._clearWatchdog();
    if (this.pauseTimer) {
      this.clearTimeout(this.pauseTimer);
      this.pauseTimer = null;
    }
    if (item) {
      const start = resumeSpeechIndex(item.text, item.charIndex || 0);
      const rest = item.text.slice(start).trim();
      this.queue = rest
        ? [{ ...item, text: rest, charIndex: 0, utterance: undefined }, ...this.queue]
        : this.queue.slice();
    }
    this.current = null;
    if (this.synth && typeof this.synth.cancel === 'function') {
      try {
        this.synth.cancel();
      } catch { /* ignore */ }
    }
    this._notify('paused');
    return true;
  }

  resume () {
    if (!this.supported || !this.paused) return false;
    this.paused = false;
    if (!this.current && !this.pauseTimer && this.queue.length > 0) this._speakNext(this.token);
    this._notify('resumed');
    return true;
  }
}

function getDefaultRecognition () {
  if (typeof window === 'undefined') return null;
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

export function recognitionSupported () {
  return Boolean(getDefaultRecognition());
}

// Optional spoken answers. Listens for one answer and reports interim and
// final transcripts separately. Text input keeps working at the same time.
export class SpeechRecognizer {
  constructor ({ Recognition = null, lang = 'en-US', onResult = () => {}, onEnd = () => {}, onError = () => {} } = {}) {
    this.Recognition = Recognition || getDefaultRecognition();
    this.lang = lang;
    this.onResult = onResult;
    this.onEnd = onEnd;
    this.onError = onError;
    this.recognition = null;
    this.active = false;
  }

  get supported () {
    return Boolean(this.Recognition);
  }

  start () {
    if (!this.supported || this.active) return false;
    let recognition;
    try {
      recognition = new this.Recognition();
    } catch {
      return false;
    }
    recognition.lang = this.lang;
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    recognition.onresult = (event) => {
      if (this.recognition !== recognition) return;
      let transcript = '';
      let isFinal = false;
      const results = event?.results || [];
      for (let i = 0; i < results.length; i++) {
        transcript += results[i]?.[0]?.transcript || '';
        if (results[i]?.isFinal) isFinal = true;
      }
      const trimmed = transcript.trim();
      if (trimmed) this.onResult(trimmed, isFinal);
    };
    recognition.onerror = (event) => {
      if (this.recognition && this.recognition !== recognition) return;
      this.active = false;
      this.onError(event?.error || 'error');
    };
    recognition.onend = () => {
      // A stopped session can report its end after a new one has started.
      if (this.recognition && this.recognition !== recognition) return;
      this.active = false;
      this.recognition = null;
      this.onEnd();
    };
    this.recognition = recognition;
    this.active = true;
    try {
      recognition.start();
    } catch {
      this.active = false;
      this.recognition = null;
      return false;
    }
    return true;
  }

  stop () {
    const recognition = this.recognition;
    this.active = false;
    this.recognition = null;
    if (!recognition) return;
    try {
      recognition.abort();
    } catch { /* already stopped */ }
  }
}
