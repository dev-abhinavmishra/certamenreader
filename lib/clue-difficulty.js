// How hard a tossup was at the moment of a buzz, the way certamen players
// judge it: by how often they have met the clues heard so far. Server-only.
//
// tools/build-clue-difficulty.js measures every tossup and stores one profile:
//   { textHash, kind, clueStart, guessEnd, points: [[end, d], …] }
// `clueStart` is where the first clue begins; a buzz before it is a guess.
// `end` is the character where a clue finishes and `d` (0 easy … 1 hard) is how
// hard the question still is once that clue has been read. A question can only
// get easier as it goes on, so d never rises.

import { createHash } from 'crypto';
import { firstClueStart } from './clue-text.js';

export const PROFILE_VERSION = 1;

/** Ties a profile to the exact text it was measured on. */
export function textHash (text) {
  return createHash('sha1').update(String(text ?? '')).digest('base64url').slice(0, 12);
}

/** Used until a tossup has been measured, or when its text has changed since. */
export function defaultProfile (text) {
  const len = String(text ?? '').length;
  return { kind: null, clueStart: firstClueStart(text), guessEnd: Math.round(len * 0.4), points: [[len, 0.5]] };
}

export function usableProfile (profile, text) {
  return profile?.points?.length && profile.textHash === textHash(text) ? profile : null;
}

/**
 * Difficulty and speed of a buzz at `index`.
 *   difficulty  0…1. Up to the end of the first clue it stays at that clue's
 *               level: buzzing on "What author" is a guess, and earns no more
 *               than buzzing on the clue itself. After that it slides from one
 *               clue's level to the next as the next clue is read.
 *   speed       0…1, the share of the question left, counted from guessEnd.
 */
export function buzzDifficulty (profile, index, textLength) {
  const { points, guessEnd } = profile;
  const at = Math.max(0, Math.min(textLength, index));
  let difficulty = points[0][1];
  for (let i = 1; i < points.length; i++) {
    const [from, before] = points[i - 1];
    const [to, after] = points[i];
    if (at <= from) break;
    difficulty = at >= to ? after : before + (after - before) * (at - from) / (to - from);
  }
  const span = textLength - guessEnd;
  const speed = span > 0 ? Math.max(0, Math.min(1, (textLength - at) / span)) : 0;
  return { difficulty, speed };
}

/** Whether a buzz came before the first letter of the first clue was read. */
export function isBeforeFirstClue (profile, index) {
  return index <= (profile.clueStart ?? 0);
}

/** Word shown to players for a difficulty. */
export function difficultyLabel (d) {
  if (typeof d !== 'number') return null;
  return d >= 0.8 ? 'very hard' : d >= 0.55 ? 'hard' : d >= 0.3 ? 'medium' : 'easy';
}
