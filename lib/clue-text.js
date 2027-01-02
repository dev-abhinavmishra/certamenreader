// Reading a question the way the clue-difficulty score needs it: which words
// matter, where one clue ends and the next begins, and what kind of language
// question it is. Pure text functions, no database.

import { stemmer } from 'stemmer';
import { passageQuestionStart } from './pp-rules.js';

const STOP = new Set((
  'a an the and or nor but if of in on at by to from for with without into onto upon over under between among against during after before ' +
  'about as than then so such that this these those there here it its he him his she her hers they them their theirs we us our you your i me my ' +
  'who whom whose what which when where why how whether while because although though until since once also only just both either neither not no ' +
  'is are was were be been being am do does did done have has had having can could may might must shall should will would ' +
  'one two three first second other another same own each every all any some many most more much very too ' +
  'name give identify tell please according known called named said say says described describe mentioned following answer question word words ' +
  'man woman person figure character people work author poet writer emperor king queen god goddess hero roman greek latin english mean means meaning ' +
  'translate translation sentence listen carefully passage read twice will shall using use used term phrase refer refers derived derive derivative ' +
  'st nd rd th bc ad bce ce'
).split(' '));

/** Lowercase, no macrons or accents, i for j and u for v, so spellings of one word agree. */
export function normalizeWord (word) {
  return String(word ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/æ/g, 'ae').replace(/œ/g, 'oe').replace(/j/g, 'i').replace(/v/g, 'u')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

const NORMAL_STOP = new Set([...STOP].map(normalizeWord));

/** Words of a text with their character positions: { raw, norm, stem, start, end, stop }. */
export function wordsOf (text) {
  const out = [];
  for (const m of String(text ?? '').matchAll(/[\p{L}\p{M}\p{N}]+(?:['’](?!s\b)[\p{L}\p{M}]+)*/gu)) {
    const norm = normalizeWord(m[0]);
    if (!norm) continue;
    out.push({
      raw: m[0],
      norm,
      stem: stemmer(norm),
      start: m.index,
      end: m.index + m[0].length,
      stop: NORMAL_STOP.has(norm) || (norm.length === 1 && !/\d/.test(norm))
    });
  }
  return out;
}

/** The distinct content-word stems of a text. */
export function termsOf (text) {
  return new Set(wordsOf(text).filter(w => !w.stop).map(w => w.stem));
}

// A new clue starts after a sentence end or a comma-like break, or at a word
// that opens a new statement about the answer.
const HARD_BREAK = /[.?!;:](?=["”’')\]]*\s)|\n|--|—/g;
const SOFT_BREAK = /,(?=["”’']?\s)|\s(?=(?:who|whom|whose|which|when|where|after|before|because|while|although|though|until|and|but|by whom|in which|for whom)\s)/gi;
const ABBREVIATION = /(?:^|[\s(])(?:[A-Z]|[A-Z][a-z]{0,2}|b\.c|a\.d|etc|cf|i\.e|e\.g)\.$/;

/**
 * Split a question into clues: [{ start, end, terms }] in reading order.
 * Breaks that would leave a clue carrying little information are ignored:
 * the pieces are joined until each holds at least `minWeight`.
 */
export function splitClues (text, weightOf, minWeight = 7) {
  const s = String(text ?? '');
  const cuts = new Set();
  for (const m of s.matchAll(HARD_BREAK)) {
    if (m[0] === '.' && ABBREVIATION.test(s.slice(Math.max(0, m.index - 6), m.index + 1))) continue;
    cuts.add(m.index + 1);
  }
  for (const m of s.matchAll(SOFT_BREAK)) cuts.add(m.index + 1);
  const edges = [...cuts].filter(c => c < s.length).sort((a, b) => a - b).concat(s.length);

  const words = wordsOf(s);
  const clues = [];
  let start = 0;
  let w = 0;
  let terms = new Set();
  let weight = 0;
  for (const edge of edges) {
    for (; w < words.length && words[w].start < edge; w++) {
      if (words[w].stop || terms.has(words[w].stem)) continue;
      terms.add(words[w].stem);
      weight += weightOf(words[w].stem);
    }
    if (weight >= minWeight) {
      clues.push({ start, end: edge, terms });
      start = edge;
      terms = new Set();
      weight = 0;
    }
  }
  if (start < s.length) {
    if (clues.length && terms.size === 0) clues[clues.length - 1].end = s.length;
    else if (clues.length && weight < minWeight / 2) {
      const last = clues[clues.length - 1];
      last.end = s.length;
      for (const t of terms) last.terms.add(t);
    } else clues.push({ start, end: s.length, terms });
  }
  return clues;
}

const LANGUAGE_KINDS = [
  ['passage', s => passageQuestionStart(s) !== null || /\bpassage\b|listen (carefully )?to/i.test(s)],
  ['to-english', s => /translate.{0,40}\b(sentence|this|following)\b.{0,30}(to|into) english|translate (in)?to english/i.test(s)],
  ['derivative', s => /derivative|deriv(e|es|ed|ing|ation)\b|\broots?\b|etymolog|cognate|at the root/i.test(s)],
  ['phrase', s => /abbreviat|motto|proverb|\bquotation|\bphrase\b.*(mean|used)|latin phrase|what does .*\bstand for/i.test(s)],
  ['to-latin', s => /(say|put|express|render) (this |the following |that )?(sentence |phrase )?(in|into) latin|(translate|change).{0,90}\b(in)?to latin|how (would|do|does|might) (you|one|a roman).{0,40}(say|ask|tell)/i.test(s)],
  ['forms', s => /principal part|(first|second|third|1st|2nd|3rd) person|\b(singular|plural|nominative|genitive|dative|accusative|ablative|vocative|imperative|infinitive|participle|subjunctive|indicative|comparative|superlative|pluperfect|supine|gerund)\b.*\b(of|for|form)\b|\bchange\b|\bconjugate|\bdecline\b/i.test(s)],
  ['grammar', s => /what (use|case|tense|mood|construction|type|kind|part of speech)|which (use|case|tense|mood)|what (grammatical|rhetorical)|\bcase\b|\bconjugation\b|\bdeclension\b|\bclause\b/i.test(s)],
  ['vocab', s => /meaning|\bmeans?\b|define|significat|differentiate|distinguish|synonym|antonym|opposite|latin (word|noun|verb|adjective|adverb|preposition)|difference between/i.test(s)],
  ['to-english', s => /translate/i.test(s)]
];

/** What a Language question asks for. */
export function languageKind (text, answer = '') {
  const s = String(text ?? '');
  for (const [kind, test] of LANGUAGE_KINDS) if (test(s)) return kind;
  return /[āēīōūȳ]/i.test(answer) && s.split(/\s+/).length > 6 ? 'to-latin' : 'other';
}

const NOUN_ENDINGS = ['ibus', 'arum', 'orum', 'ius', 'ae', 'am', 'as', 'em', 'es', 'ia', 'is', 'os', 'ud', 'um', 'us', 'a', 'e', 'i', 'o', 'u'];
const VERB_ENDINGS = ['issemus', 'issetis', 'erunt', 'issent', 'antur', 'entur', 'untur', 'iuntur', 'erimus', 'eritis', 'auerunt', 'auisse', 'isse', 'erint', 'erant', 'eram', 'erat', 'erit', 'ero', 'abat', 'ebat', 'abant', 'ebant', 'amus', 'emus', 'imus', 'atis', 'etis', 'itis', 'ant', 'ent', 'unt', 'iunt', 'are', 'ere', 'ire', 'ari', 'eri', 'iri', 'atur', 'etur', 'itur', 'at', 'et', 'it', 'as', 'es', 'is', 'or', 'ior', 'eo', 'io', 'o', 'i', 'a', 'e'];
const cut = (w, endings) => {
  for (const e of endings) if (w.endsWith(e) && w.length - e.length >= 2) return w.slice(0, -e.length);
  return w;
};

/** Rough Latin stems of a normalized word, so "gladiō" and "gladius" meet. */
export function latinStems (norm) {
  const w = norm.length > 5 && norm.endsWith('que') ? norm.slice(0, -3) : norm;
  return [...new Set([cut(w, NOUN_ENDINGS), cut(w, VERB_ENDINGS)])];
}

// Latin words that only frame a question ("Quid Anglicē significat…").
const LATIN_FRAME = new Set(['anglice', 'latine', 'significat', 'significant', 'responde', 'respondete', 'quid', 'est', 'sunt', 'et', 'aut', 'uel', 'in', 'ad', 'non']);

/** Latin words a language question turns on; `isLatin(word)` decides which words are Latin. */
export function latinWordsOf (text, isLatin) {
  return wordsOf(text).filter(w => !LATIN_FRAME.has(w.norm) && isLatin(w));
}

const CONSTRUCTION = /\b(would|should|were to|in order|so that|lest|let us|having|about to|must)\b|\b(ut|ne|quin|quominus|utinam|nisi)\b|subjunctive|pluperfect|future perfect|periphrastic|supine|gerund|participle|deponent|indirect (statement|question)|ablative absolute/gi;

/** How many demanding constructions a language question involves. */
export function constructionCount (text) {
  const plain = String(text ?? '').normalize('NFD').replace(/\p{M}/gu, '');
  return new Set([...plain.matchAll(CONSTRUCTION)].map(m => m[0].toLowerCase())).size;
}

// Words that say what kind of answer is wanted ("What battle…", "Which son
// of…", "Give the genitive of…") without telling the players anything yet.
const FRAME = new Set((
  'verb verbs noun nouns adjective adjectives adverb adverbs preposition pronoun conjunction case tense tenses mood voice use form forms part parts ' +
  'nominative genitive dative accusative ablative vocative locative subjunctive indicative imperative infinitive participle gerund supine comparative superlative ' +
  'singular plural present imperfect perfect pluperfect future active passive third fourth fifth principal gender declension conjugation ' +
  'synonym antonym opposite derivative root motto abbreviation idiom idiomatic proverb quotation sentences passages analogy ' +
  'differentiate distinguish complete change define identify recognized respond responde quid quot quis quae quod anglice latine significat dic mihi ' +
  'belong belongs share shared correct correctly make given using note common ' +
  'son sons daughter daughters mother father brother brothers sister wife husband child children twin twins king kings queen princess prince ruler ' +
  'deity deities nymph nymphs giant giants monster creature maiden youth mortal hunter seer prophet prophetess priest priestess warrior warriors ' +
  'battle battles war wars book books play plays poem poems city cities town island river state country province mountain place location law laws ' +
  'emperors general generals consul consuls dictator tribune praetor senator statesman orator historian playwright philosopher poets authors writers ' +
  'type types kind sort group groups pair member event action object item animal member members year century day number title nickname epithet surname cognomen ' +
  'mythological mythology ancient modern famous famously late early silver golden age republican imperial roman romans greek greeks trojan ' +
  'way ways thing things phrase phrases word words consider suppose let please former important several certain various others derivation derives region building function room area'
).split(' ').map(normalizeWord));

/**
 * Where the first clue starts: the first word that says something about the
 * answer. "What king of Pontus…" starts at "Pontus". Falls back to the start.
 */
export function firstClueStart (text) {
  const s = String(text ?? '');
  const words = wordsOf(s);
  const starts = [];
  const telling = words.find(w => !w.stop && !FRAME.has(w.norm));
  if (telling) starts.push(telling.start);
  // Quoted words and abbreviations are clues however common: “to do”, d.s.p.
  const quote = s.match(/[“"‘]\s*(?=[\p{L}\p{M}])/u);
  if (quote) starts.push(quote.index + quote[0].length);
  const abbreviation = s.match(/(?<![\p{L}\p{M}])(?:\p{Ll}\.){2,}/u);
  if (abbreviation) starts.push(abbreviation.index);
  return starts.length ? Math.min(...starts) : words.find(w => !w.stop)?.start ?? 0;
}
