// Performance-points formulas — server-only (this file lives outside ./client
// and is not exposed to browsers). Built like osu!'s pp:
//
//   osu!                                  here
//   mods (DT, HD…) raise pp               the same, a little (lib/pp-mods.js)
//   star rating of a beatmap              stars of the clues heard before the buzz
//   pp grows with stars cubed             the same
//   play value × accuracy, misses hurt    × accuracy over the last 20 buzzes
//   best play per beatmap                 first play of a tossup only
//   plays sorted, × 0.95 per rank         the same, over the best 1000 buzzes
//   up to 416.67 bonus for scores set     the same, spread over more tossups
//   (nothing like it)                     a wrong guess before the first clue costs 5 pp
//
//   buzz pp  = base × stars³ × speedFactor × accuracyFactor × (levelMult × roundMult)^0.4 × mods
//   total pp = Σ pp_i × 0.95^(i-1)  +  416.667 × (1 − 0.9994^correct buzzes)
//
//              −  losses from wrong guesses in the last 100 buzzes
//
// osu!'s bonus uses 0.995 per beatmap. A tossup is far shorter than a beatmap,
// so ours fills up more slowly.

import { modBoost } from './pp-mods.js';

// Puts a perfect buzz on the hardest clue at 644 pp in a final, before mods.
const BASE = 1.6;

// The level and round multipliers below are raised to this power, so they nudge
// a score instead of deciding it (advanced ×2.0 becomes ×1.32).
const SETTING_WEIGHT = 0.4;

// Pull harder questions further from the easy ones.
const DIFFICULTY_MULTIPLIERS = {
  // numeric set.difficulty (1..10)
  1: 0.45,
  2: 0.5,
  3: 0.6,
  4: 0.8,
  5: 1.0,
  6: 1.25,
  7: 1.5,
  8: 1.7,
  9: 1.85,
  10: 2.0,
  // string fallback
  novice: 0.5,
  intermediate: 1.0,
  advanced: 1.8,
  elite: 2.0
};

const ROUND_MULTIPLIERS = [
  // First regex match wins.
  [/finals?/i, 1.50],
  [/semi[\s-]?finals?/i, 1.30],
  [/quarter[\s-]?finals?/i, 1.20],
  [/wild ?card|consolation|playoff/i, 1.15],
  [/round\s*(\d+)|^r(\d+)\b|round one|round 1/i, 1.00]
];

/** Difficulty multiplier; falls back to 1.0 when unknown. */
export function difficultyMultiplier (difficulty) {
  if (difficulty == null) return 1.0;
  const key = typeof difficulty === 'string'
    ? difficulty.trim().toLowerCase()
    : Number(difficulty);
  return DIFFICULTY_MULTIPLIERS[key] ?? 1.0;
}

/** Round multiplier; numbered rounds ramp 1.00 → 1.20. */
export function roundMultiplier (packetName) {
  const s = String(packetName || '').trim();
  if (!s) return 1.0;
  for (const [re, mult] of ROUND_MULTIPLIERS) {
    if (re.test(s)) {
      const m = s.match(/round\s*(\d+)|^r(\d+)\b|^packet\s*(\d+)/i);
      if (m && (m[1] || m[2] || m[3])) {
        const n = parseInt(m[1] || m[2] || m[3], 10);
        if (Number.isFinite(n) && n >= 1) {
          return Math.min(1.20, 1.0 + (n - 1) * 0.05);
        }
      }
      return mult;
    }
  }
  return 1.0;
}

/** Difficulty 0…1 as stars: 2 for the most familiar clue, 6 for the rarest. */
export function starsOf (difficulty) {
  return 2 + 4 * Math.max(0, Math.min(1, Number(difficulty) || 0));
}

// How many recent buzzes accuracy looks at: about a round's worth.
export const ACCURACY_WINDOW = 20;
// Stands in for the buzzes a new player hasn't made yet (the typical accuracy).
const TYPICAL_ACCURACY = 0.6;

/**
 * Accuracy over a player's latest buzzes, this one included. Only wrong buzzes
 * count against it: a tossup heard to the end without an answer does not, so
 * playing hard sets costs nothing.
 *
 * @param {boolean[]} buzzes  newest ones, right or wrong; extras are ignored
 */
export function recentAccuracy (buzzes) {
  const recent = buzzes.slice(0, ACCURACY_WINDOW);
  const right = recent.filter(Boolean).length;
  return (right + TYPICAL_ACCURACY * (ACCURACY_WINDOW - recent.length)) / ACCURACY_WINDOW;
}

/**
 * Accuracy factor: 0.5 at 0% → 1 at 100%. Half of osu!'s, because pressing Next
 * before buzzing isn't recorded, so a very high accuracy can come from skipping.
 */
export function accuracyFactor (accuracy) {
  return 0.5 + 0.5 * Math.max(0, Math.min(1, Number(accuracy) || 0));
}

/** A wrong answer given before the question ran out. */
export function isWrongBuzz ({ isCorrect, celerity }) {
  return !isCorrect && Number(celerity) > 0.01;
}

/** Speed factor: 0.70 at the end of the question → 1.20 for the earliest buzz that counts. */
export function speedFactor (speed) {
  const s = Math.max(0, Math.min(1, Number(speed) || 0));
  return 0.7 + 0.5 * s;
}

/**
 * Raw PP earned on a single buzz. 0 for incorrect / dead.
 *
 * @param {object} buzz
 * @param {boolean} buzz.isCorrect
 * @param {number} buzz.clueDifficulty  0…1, from buzzDifficulty()
 * @param {number} buzz.speed           0…1, from buzzDifficulty()
 * @param {number} buzz.accuracy        0…1, from recentAccuracy()
 * @param {number|string} buzz.difficulty  level of the set
 * @param {string} buzz.packetName
 * @param {string[]} [buzz.mods]  from countedMods()
 */
export function computePP ({ isCorrect, clueDifficulty, speed, accuracy, difficulty, packetName, mods } = {}) {
  if (!isCorrect) return 0;
  const pp = BASE *
    Math.pow(starsOf(clueDifficulty), 3) *
    speedFactor(speed) *
    accuracyFactor(accuracy) *
    Math.pow(difficultyMultiplier(difficulty) * roundMultiplier(packetName), SETTING_WEIGHT) *
    modBoost(mods);
  return Math.max(0, Math.round(pp));
}

// ── osu-style weighted total ────────────────────────────────────────────────

const TOP_N = 1000;
const WEIGHT_DECAY = 0.95; // each rank drops the contribution by 5 %
const ACTIVITY_CAP = 416.667;
const ACTIVITY_DECAY = 0.9994;

/**
 * Weighted sum of an array of per-buzz PP values.
 * Sorts the array descending (does not mutate the input), keeps the top 1000,
 * then sums pp_i × 0.95^(i-1).
 *
 * @param {number[]} ppList  Per-buzz PP values (any order).
 * @returns {number}         Weighted PP, rounded to whole number.
 */
export function weightedTopSum (ppList) {
  if (!Array.isArray(ppList) || ppList.length === 0) return 0;
  const sorted = ppList
    .filter(n => Number.isFinite(n) && n > 0)
    .sort((a, b) => b - a)
    .slice(0, TOP_N);
  let sum = 0;
  for (let i = 0; i < sorted.length; i++) {
    sum += sorted[i] * Math.pow(WEIGHT_DECAY, i);
  }
  return Math.round(sum);
}

/**
 * Activity bonus — saturates near 417 so very active players get a small
 * boost without it dwarfing the weighted total.
 */
export function activityBonus (totalCorrectBuzzes) {
  const n = Math.max(0, Number(totalCorrectBuzzes) || 0);
  return Math.round(ACTIVITY_CAP * (1 - Math.pow(ACTIVITY_DECAY, n)));
}

// What a wrong guess before the first clue costs, and how many buzzes later it
// is forgotten. (A right guess there earns nothing.)
export const GUESS_LOSS = 5;
export const LOSS_WINDOW = 100;

/** Losses still counting, from a player's buzzes newest first (0 for a right one). */
export function recentLosses (losses) {
  return losses.slice(0, LOSS_WINDOW).reduce((total, loss) => total + (loss || 0), 0);
}

/** Total PP shown on profiles & leaderboards. Never below 0. */
export function totalPP (ppList, totalCorrectBuzzes, lostPP = 0) {
  return Math.max(0, weightedTopSum(ppList) + activityBonus(totalCorrectBuzzes) - lostPP);
}

/** Total PP from the buzzes that earned or lost any, newest first. */
export function totalFrom (buzzes) {
  const pps = buzzes.filter(b => b.pp > 0).map(b => b.pp);
  return totalPP(pps, pps.length, recentLosses(buzzes.map(b => b.ppLoss)));
}

/**
 * How far one buzz moves a player's total. Far less than its own PP once better
 * buzzes outrank it, and it can also push an old loss out of the window.
 */
export function totalChange (earlier, buzz) {
  return totalFrom([buzz, ...earlier]) - totalFrom(earlier);
}

export const PP_BASE = BASE;
export const PP_TOP_N = TOP_N;
export const PP_WEIGHT_DECAY = WEIGHT_DECAY;
