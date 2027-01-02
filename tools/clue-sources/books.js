// The Source Check textbooks, cut into sentences for matching against clues.
// The index stays on this computer: it is copyrighted text and never goes to GitHub.

import { readFileSync } from 'fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'url';
import { termsOf } from '../../lib/clue-split.js';

const RAG = process.env.SOURCE_RAG_DIR || fileURLToPath(new URL('../../../CertamenSourceRAG/', import.meta.url));
const LANGUAGE_BOOKS = new Set(['allen-greenough', 'lodge-vocabulary', 'brunel-vocabulary', 'schaeffer-derivatives', 'greenwald-derivatives']);
const MYTH_DICTIONARIES = new Set(['grimal', 'march', 'tripp']);
// An entry opens with its headword: "Acamas (Ἀκάμας) …", "Achaea. A region …".
const HEADWORD = /^(\p{Lu}[\p{L}\p{M}’'-]+(?:\s\p{Lu}[\p{L}\p{M}’'-]+)?)(?:,[^.(]{0,40})?(?:\s*\([^)]{0,60}\))?[.\s]/u;
const NOT_HEADWORD = new Set(['The', 'Fig', 'After', 'Some', 'In', 'He', 'She', 'His', 'Her', 'When', 'But', 'According', 'At', 'As', 'They', 'It', 'This', 'On', 'For', 'To', 'Meanwhile', 'However', 'One', 'Another']);
const SENTENCE = /.+?(?:(?<!\b(?:[A-Z]|c|ca|cf|Mt|St|B\.C|A\.D))[.!?]["”’')]*(?=\s+["“‘(]?\p{Lu})|$)/gu;

/** Source Check's tiers: { bookId: 1 primary | 2 secondary | 3 semi-official }. */
export function bookTiers () {
  const config = readFileSync(`${RAG}/scripts/rag_config.py`, 'utf8');
  const level = { PRIMARY: 1, SECONDARY: 2, SEMI_OFFICIAL: 3 };
  return Object.fromEntries([...config.matchAll(/^\s+"([\w-]+)":\s*(PRIMARY|SECONDARY|SEMI_OFFICIAL)/gm)].map(m => [m[1], level[m[2]]]));
}

export function loadPassages () {
  const db = new DatabaseSync(`${RAG}/index/sources.db`, { readOnly: true });
  const passages = db.prepare('SELECT id, source_id AS book, cite, page, pdf_page AS pdfPage, text FROM chunks ORDER BY id').all();
  db.close();
  return passages;
}

/** Sentences of the history, myth, literature and culture books, with an index of their words. */
export function loadSentences (passages) {
  const sentences = [];
  let head = '';
  let book = null;
  for (const p of passages) {
    if (LANGUAGE_BOOKS.has(p.book)) continue;
    if (p.book !== book) head = '';
    book = p.book;
    for (const para of p.text.split(/\n+/)) {
      if (MYTH_DICTIONARIES.has(book)) {
        const m = para.match(HEADWORD);
        if (m && !NOT_HEADWORD.has(m[1].split(/\s/)[0]) && (book !== 'tripp' || /^[^.]{2,60}\./.test(para))) head = m[1];
      }
      for (const m of para.matchAll(SENTENCE)) if (m[0].trim()) sentences.push({ book, page: p.page, pdfPage: p.pdfPage, head, text: m[0].trim() });
    }
  }
  const index = new Map(); // word stem → sentence numbers
  const heads = new Map();
  sentences.forEach((s, i) => {
    s.terms = termsOf(s.text);
    if (!heads.has(s.head)) heads.set(s.head, termsOf(s.head));
    s.headTerms = heads.get(s.head);
    for (const t of s.terms) index.has(t) ? index.get(t).push(i) : index.set(t, [i]);
  });
  const weightOf = term => Math.log((sentences.length + 1) / ((index.get(term)?.length ?? 0) + 0.5));
  return { sentences, index, weightOf };
}
