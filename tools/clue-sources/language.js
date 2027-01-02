// Sources for language questions, found by looking the word up rather than by
// asking a model: a derivative under its Latin word in the derivative books, a
// vocabulary word at its entry in Lodge or Brunel, a phrase in Ehrlich. Made-up
// sentences, passages and forms come from no book and stay without a source.

import { normalizeWord, wordsOf } from '../../lib/clue-split.js';

const DERIVATIVE_BOOKS = new Set(['schaeffer-derivatives', 'greenwald-derivatives']);
const VOCABULARY_BOOKS = new Set(['lodge-vocabulary', 'brunel-vocabulary']);
const DERIVATIVE_ENTRY = /(?=(?:^|\s)[\p{L}\p{M}‐-]{2,}(?:,\s[^:;]{1,50})?(?:\s\([^)]{1,30}\))?:\s)/gmu;

const norms = s => wordsOf(s).map(w => w.norm);

export function loadEntries (passages) {
  const derivatives = []; // { book, page, head: Set, words: Set }
  const vocabulary = new Map(); // headword → [{ book, page, gloss }]
  const phrases = []; // { page, text }
  let entry = null;
  for (const p of passages) {
    if (DERIVATIVE_BOOKS.has(p.book)) {
      if (entry?.book !== p.book) entry = null;
      for (const piece of p.text.split(DERIVATIVE_ENTRY)) {
        const colon = piece.search(/:\s/);
        const opens = colon > 0 && colon < 90 && /^\s*[\p{L}\p{M}‐-]{2,}/u.test(piece);
        if (opens) entry = { book: p.book, head: normalizeWord(piece.trim().split(/[\s,:]/)[0]) };
        // An entry that runs onto the next page is cited to the page with the word.
        if (entry) derivatives.push({ ...entry, page: p.page, pdfPage: p.pdfPage, words: new Set(norms(opens ? piece.slice(colon) : piece)) });
      }
    } else if (VOCABULARY_BOOKS.has(p.book)) {
      for (const line of p.text.split('\n')) {
        const m = line.match(/^(?:\d+\.\s*)?([\p{L}\p{M}]{2,})(?:,|\s)/u);
        if (!m) continue;
        const key = normalizeWord(m[1]);
        const item = { book: p.book, page: p.page, pdfPage: p.pdfPage, gloss: new Set(norms(line.slice(m[0].length))) };
        vocabulary.has(key) ? vocabulary.get(key).push(item) : vocabulary.set(key, [item]);
      }
    } else if (p.book === 'ehrlich-amo-amas-amat') {
      phrases.push({ book: p.book, page: p.page, pdfPage: p.pdfPage, text: ` ${norms(p.text).join(' ')} ` });
    }
  }
  return { derivatives, vocabulary, phrases };
}

const cite = ({ book, page, pdfPage }) => ({ book, page, pdfPage });
const quoted = s => [...s.matchAll(/[“"‘']([^“”"‘’]{2,80})[”"’']/g)].map(m => m[1]);
const macron = /[āēīōūȳ]/i;

export function languageSources (question, answer, { derivatives, vocabulary, phrases }) {
  const answerForms = norms(answer.replace(/\[[^\]]*\]|\{[^}]*\}/g, ' '));
  // "Which is not derived…", "all of the following": no one entry answers these.
  if (/\bnot\b|\bfollowing\b|\bexcept\b|\ball of\b/i.test(question)) return [];

  if (/deriv|\broots?\b/i.test(question)) {
    const words = quoted(question).filter(w => !/\s/.test(w.trim())).map(normalizeWord);
    if (words.length !== 1) return [];
    return derivatives.filter(e => e.words.has(words[0]) && answerForms.includes(e.head)).map(cite).slice(0, 2);
  }

  // "What is the meaning of the Latin noun X?" / "What Latin word means Y?"
  if (/\bmean(s|ing)?\b|\bdefine\b/i.test(question) && !/abbreviat|phrase|motto|sentence/i.test(question)) {
    const latinAsked = wordsOf(question).filter(w => macron.test(w.raw.normalize('NFC')) || quoted(question).some(q => q.trim() === w.raw));
    const [heads, gloss] = latinAsked.length === 1 && vocabulary.has(latinAsked[0].norm)
      ? [[latinAsked[0].norm], answerForms]
      : [answerForms.slice(0, 1), norms(quoted(question).join(' '))];
    const meaning = gloss.filter(w => w.length > 2 && !['the', 'and', 'for', 'with', 'from'].includes(w));
    return heads.flatMap(h => vocabulary.get(h) ?? []).filter(e => meaning.some(w => e.gloss.has(w))).map(cite).slice(0, 2);
  }

  // A whole Latin phrase of three or more words, in the question or the answer.
  const candidates = [...quoted(question), answer.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').split(/\/|;/)[0]];
  for (const phrase of candidates) {
    const words = norms(phrase);
    if (words.length < 3 || !(macron.test(phrase.normalize('NFC')) || /latin|phrase|motto|abbreviat/i.test(question)) || /what (case|use|tense|mood)|\bcase and use\b/i.test(question)) continue;
    const found = phrases.filter(p => p.text.includes(` ${words.join(' ')} `));
    if (found.length) return found.map(cite).slice(0, 1);
  }
  return [];
}
