// Which book and page each clue of a question is found on, as shown on the
// Database page. tools/build-clue-sources.js works them out; only book ids and
// page numbers are stored, never text from the books.

import { textHash } from './clue-split.js';

export const BOOKS = {
  'adkins-handbook': 'Adkins & Adkins, Handbook to Life in Ancient Rome',
  'allen-greenough': 'Allen & Greenough, New Latin Grammar',
  'brunel-vocabulary': 'Brunel, Basic Latin Vocabulary',
  'cary-scullard': 'Cary & Scullard, A History of Rome',
  'claridge-rome': 'Claridge, Rome',
  conte: 'Conte, Latin Literature',
  'ehrlich-amo-amas-amat': 'Ehrlich, Amo, Amas, Amat and More',
  'greenwald-derivatives': 'Greenwald, Latin Derivatives Packet',
  grimal: 'Grimal, Dictionary of Classical Mythology',
  hadas: 'Hadas, A History of Latin Literature',
  'johnston-private-life': 'Johnston, The Private Life of the Romans',
  'livy-1': 'Livy, History of Rome, Book I',
  'livy-2': 'Livy, History of Rome, Book II',
  'livy-3': 'Livy, History of Rome, Book III',
  'livy-4': 'Livy, History of Rome, Book IV',
  'livy-5': 'Livy, History of Rome, Book V',
  'lodge-vocabulary': 'Lodge, The Vocabulary of High School Latin',
  march: 'March, Dictionary of Classical Mythology',
  'matyszak-republic': 'Matyszak, Chronicle of the Roman Republic',
  'morford-lenardon': 'Morford & Lenardon, Classical Mythology',
  'scarre-emperors': 'Scarre, Chronicle of the Roman Emperors',
  'schaeffer-derivatives': 'Schaeffer, Latin-English Derivative Dictionary',
  tripp: 'Tripp, Handbook of Classical Mythology',
  'ward-heichelheim': 'Ward, Heichelheim & Yeo, A History of the Roman People'
};

const plain = s => String(s ?? '').replace(/<[^>]*>/g, '');

/** The text a tossup's clue positions count along. */
export const tossupText = q => q.question_sanitized || plain(q.question);

/** Changes whenever a question or its answer is corrected, so old sources aren't shown for it. */
export function sourceHash (q) {
  const isBonus = Array.isArray(q.parts);
  return textHash(JSON.stringify(isBonus ? [q.leadin ?? '', q.parts, q.answers] : [tossupText(q), q.answer]));
}

function pageRef ({ page, pdfPage }) {
  if (!page) return `unnumbered page (PDF page ${pdfPage})`;
  return `${/[–-]/.test(page) ? 'pp.' : 'p.'} ${page}`;
}

/** What the page needs to list a question's sources, or null if they are missing or out of date. */
export function describeSources (question, record) {
  if (!record || record.textHash !== sourceHash(question)) return null;
  const text = Array.isArray(question.parts) ? null : tossupText(question);
  return record.clues.map(({ part, start, end, sources }) => ({
    ...(text === null ? { part } : { text: text.slice(start, end).trim() }),
    sources: sources.filter(s => BOOKS[s.book]).map(s => `${BOOKS[s.book]}, ${pageRef(s)}`)
  }));
}
