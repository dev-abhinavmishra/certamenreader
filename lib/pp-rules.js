// Which tossup buzzes earn performance points — server-only, shared by the
// live recording path (database/account-info/question-stats/record-tossup-data.js)
// and the one-shot recompute (scripts/recompute-pp.js) so the two never drift.
//
// The browser reports how a buzz went; none of it is trusted for PP:
//   - a typed answer is graded again here, so "isCorrect: true" alone earns nothing;
//   - a buzz graded by the player themself (type-to-answer off) earns no PP;
//   - celerity comes from where the buzz landed in the question text;
//   - only the first time a player sees a tossup can earn PP (after that they
//     have seen the answer);
//   - on a listening passage, a buzz before the question itself is read can't
//     be knowledge of the answer, so it earns nothing.

import checkAnswer from './answer-checker.js';

// Typed answers were first stored with each buzz at this time. Older rows have
// no givenAnswer at all, so a missing answer there does not mean self-graded.
export const GIVEN_ANSWER_LOGGED_SINCE = new Date('2026-05-21T17:00:00Z');

/** Question text as the reader shows it: HTML tags dropped. */
export function plainText (html) {
  return String(html ?? '').replace(/<[^>]*>/g, '');
}

// "Listen carefully to the following passage…", "…which I will read twice…"
const PASSAGE_INTRO = /listen (carefully )?to (the|this) (following|passage|adapted|lightly)|following (adapted |short |lightly adapted )?(passage|prose passage|epitaph|poem|inscription|lines|excerpt|letter)|read (it )?twice|I will read/i;
// Where the question about the passage is asked.
// ("Q:" needs the colon: "Q." is Quintus inside the passages.)
const QUESTION_MARKER = /(\bQ\d*\s*:|\b(The )?Question\s*\d*\s*:|\bThe questions? (is|are|follows?)\b|\bQuaesti[oō]\s*:)/gi;

/**
 * For a listening-passage tossup, the character index where the question about
 * the passage begins; null for any other tossup (or when it can't be found).
 * Only a question that comes after most of the text counts — a tossup that
 * asks first ("Whom does Suetonius describe in the following passage?") has
 * nothing to hide.
 */
export function passageQuestionStart (text) {
  const s = String(text ?? '');
  if (!PASSAGE_INTRO.test(s.slice(0, 300))) return null;
  // The first marker past the opening instructions ("…answer the question
  // that follows" sits in the first lines and doesn't count).
  let start = null;
  for (const m of s.matchAll(QUESTION_MARKER)) {
    if (m.index >= s.length * 0.3) { start = m.index; break; }
  }
  if (start === null) {
    // No marker: the last sentence that ends in "?".
    const q = s.lastIndexOf('?');
    if (q < 0) return null;
    const before = Math.max(s.lastIndexOf('. ', q), s.lastIndexOf('” ', q), s.lastIndexOf('" ', q));
    if (before < 0) return null;
    start = before + 2;
  }
  return start >= s.length * 0.3 ? start : null;
}

/** Celerity from the buzz position: the share of the question still unread. */
export function celerityAt (buzzpointIndex, text) {
  const len = String(text ?? '').length;
  if (!len || typeof buzzpointIndex !== 'number' || !Number.isFinite(buzzpointIndex)) return null;
  return Math.max(0, Math.min(1, 1 - buzzpointIndex / len));
}

function similarity (a, b) {
  const normalize = s => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const s1 = normalize(a);
  const s2 = normalize(b);
  if (s1 === s2) return 1;
  if (!s1 || !s2) return 0;
  let prev = Array.from({ length: s2.length + 1 }, (_, i) => i);
  for (let i = 1; i <= s1.length; i++) {
    const curr = [i];
    for (let j = 1; j <= s2.length; j++) {
      curr[j] = s1[i - 1] === s2[j - 1] ? prev[j - 1] : 1 + Math.min(prev[j], curr[j - 1], prev[j - 1]);
    }
    prev = curr;
  }
  return 1 - prev[s2.length] / Math.max(s1.length, s2.length);
}

/**
 * Grade a typed tossup answer the way the reader does: the answer checker,
 * plus single-player's fallback of accepting ~90% similarity to the main answer.
 */
export function gradeTossupAnswer (tossup, givenAnswer) {
  if (typeof givenAnswer !== 'string' || givenAnswer.trim() === '') return false;
  const { directive } = checkAnswer(tossup.answer, givenAnswer, {
    category: tossup.category,
    question: tossup.question,
    acceptedAnswers: tossup.acceptedAnswers,
    promptAnswers: tossup.promptAnswers,
    rejectAnswers: tossup.rejectAnswers
  });
  if (directive === 'accept') return true;
  if (directive === 'reject' && /[\p{L}\p{N}]/u.test(givenAnswer)) {
    const main = plainText(tossup.answer).split(/[[(]/)[0].trim();
    return similarity(main, givenAnswer) >= 0.9;
  }
  return false;
}

/**
 * Why a correct buzz earns no PP, or null when it may earn PP.
 *
 * @param {object} buzz
 * @param {boolean} buzz.isCorrect      already checked against the typed answer
 * @param {boolean} buzz.selfGraded     correct with no typed answer
 * @param {boolean} buzz.seenBefore     the player has an earlier play of this tossup
 * @param {boolean} buzz.privateSet
 * @param {number}  [buzz.buzzpointIndex]
 * @param {string}  buzz.questionText   plain text the buzz index points into
 * @returns {null | 'incorrect' | 'private' | 'replay' | 'self-graded' | 'no-buzzpoint' | 'before-question'}
 */
export function ppBlockReason ({ isCorrect, selfGraded, seenBefore, privateSet, buzzpointIndex, questionText }) {
  if (!isCorrect) return 'incorrect';
  if (privateSet) return 'private';
  if (seenBefore) return 'replay';
  if (selfGraded) return 'self-graded';
  if (typeof buzzpointIndex !== 'number' || buzzpointIndex < 0) return 'no-buzzpoint';
  const questionStart = passageQuestionStart(questionText);
  if (questionStart !== null && buzzpointIndex < questionStart) return 'before-question';
  return null;
}
