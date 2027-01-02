// Shortlist the book passages that might hold a clue. This only searches; a
// match in wording is not proof, so check.js reads each one before it is cited.

import { splitClues, termsOf, wordsOf } from '../../lib/clue-split.js';

const WINDOW = 3; // sentences read together
const PER_CLUE = 3;
// Scraps like "and Volumnia?" can't be sourced on their own, so clues are kept
// a little longer than the difficulty score's: this much information, and this
// many telling words.
const MIN_CLUE = 15;
const MIN_WORDS = 3;
const MIN_SHARE = 0.35; // of the clue's information, by word rarity
const TIER_WEIGHT = { 1: 1, 2: 0.9, 3: 0.8 };

const strip = s => String(s ?? '').replace(/<[^>]*>/g, '');

/** The most telling word of each accepted answer. */
function answerWords (answer, accepted, { index, weightOf }) {
  const forms = (accepted?.length ? accepted : [answer])
    .flatMap(a => strip(a).replace(/\[[^\]]*\]|\{[^}]*\}/g, ' ').split(/\/|;|\bor\b/i));
  const words = new Set();
  for (const form of forms.slice(0, 8)) {
    const best = [...termsOf(form.replace(/\([^)]*\)/g, ' '))].filter(t => index.has(t)).sort((a, b) => weightOf(b) - weightOf(a))[0];
    if (best) words.add(best);
  }
  return words;
}

function wholeClues (text, answers, weightOf) {
  const clues = [];
  let scrap = null; // an opening scrap joins the clue after it, any other the one before
  for (const c of splitClues(text, weightOf, MIN_CLUE)) {
    const start = scrap ?? c.start;
    const small = [...termsOf(text.slice(start, c.end))].filter(t => !answers.has(t)).length < MIN_WORDS;
    scrap = null;
    if (small && clues.length) clues[clues.length - 1].end = c.end;
    else if (small && c.end < text.length) scrap = start;
    else clues.push({ start, end: c.end });
  }
  return clues;
}

/** Clues of a tossup, or the parts of a bonus: [{ part?, start, end, text, answer, answers }]. */
export function cluesOf (question, books) {
  if (question.type === 'tossup') {
    const text = question.question_sanitized || strip(question.question);
    const answer = strip(question.answer_sanitized || question.answer);
    const answers = answerWords(answer, question.acceptedAnswers, books);
    return wholeClues(text, answers, books.weightOf).map(c => ({ start: c.start, end: c.end, text: text.slice(c.start, c.end).trim(), answer, answers }));
  }
  return (question.parts ?? []).map((raw, part) => {
    const text = `${strip(question.leadin)} ${strip(raw)}`.trim();
    const answer = strip(question.answers?.[part]);
    return { part, start: 0, end: strip(raw).length, text, answer, answers: answerWords(answer, question.acceptedAnswers?.[part], books) };
  });
}

export function candidatesFor (clue, { sentences, index, weightOf }, tiers, context = '') {
  const terms = [...new Set(wordsOf(clue.text).filter(w => !w.stop && !clue.answers.has(w.stem)).map(w => w.stem))];
  const total = terms.reduce((sum, t) => sum + weightOf(t), 0);
  if (!total) return [];
  const helpful = [...termsOf(context)]; // the rest of the question breaks ties
  const share = new Map(); // window start → matched weight
  for (const t of terms) {
    const w = weightOf(t) / total;
    const seen = new Set();
    for (const i of index.get(t) ?? []) {
      for (let k = Math.max(0, i - WINDOW + 1); k <= i; k++) if (!seen.has(k)) { seen.add(k); share.set(k, (share.get(k) ?? 0) + w); }
    }
  }
  const best = new Map(); // book + page → candidate
  for (const [k, upper] of share) {
    if (upper < MIN_SHARE) continue;
    const s = sentences[k];
    const window = [];
    // Stay on one page, so the citation is to exactly the page that says it.
    for (let j = k; j < k + WINDOW && sentences[j]?.book === s.book && sentences[j].pdfPage === s.pdfPage; j++) window.push(sentences[j]);
    const has = t => window.some(x => x.terms.has(t));
    const matched = terms.filter(has).reduce((sum, t) => sum + weightOf(t), 0) / total;
    if (matched < MIN_SHARE) continue;
    const named = [...clue.answers].some(a => has(a) || s.headTerms.has(a));
    // Without the answer on the page only a very close match is worth reading.
    if (!named && matched < 0.75) continue;
    const extra = helpful.length ? helpful.filter(has).length / helpful.length : 0;
    const score = (matched + (named ? 0.2 : 0) + 0.15 * extra) * TIER_WEIGHT[tiers[s.book]];
    const key = `${s.book}:${s.pdfPage}`;
    if (!(best.get(key)?.score >= score)) best.set(key, { score, book: s.book, page: s.page, pdfPage: s.pdfPage, head: s.head, text: window.map(x => x.text).join(' ') });
  }
  // At most two pages of one book, so other books get read too.
  const perBook = {};
  return [...best.values()].sort((a, b) => b.score - a.score)
    .filter(c => (perBook[c.book] = (perBook[c.book] ?? 0) + 1) <= 2).slice(0, PER_CLUE);
}
