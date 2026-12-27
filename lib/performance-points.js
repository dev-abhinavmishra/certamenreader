// Performance-points formulas — server-only (this file lives outside ./client
// and is not exposed to browsers). Modeled after osu!'s weighted top list and
// the newer certamenreader formula, without deductions:
//
//   buzz pp = base × stars³ × speedFactor × accuracyFactor
//             × (difficultyMult × roundMult)^0.4
//
//   stars      2…6, from the set difficulty (harder questions earn more)
//   speed      0.70 at the end of the question → 1.20 at the start
//   accuracy   0.5 at 0% → 1 at 100%, over the last 20 counted buzzes;
//              new players start with a typical accuracy of 0.6
//   total pp   = Σ top 1000 buzzes pp_i × 0.95^(i-1) + activity bonus
//   activity   = 416.667 × (1 − 0.9994^correct buzzes), capped near 417
//
// A wrong answer, a miss, or a timeout earns 0 and never takes PP away.
// Only correct buzzes can earn PP, and a player's total never decreases.

// One perfect early buzz on the hardest set in finals (difficulty 10, finals,
// celerity 1, accuracy 100%) earns 97 pp. With the starting accuracy (0.62
// after one correct buzz) it earns 78 pp. The old base 100 gave 600 pp.
const BASE = 0.24;

// The level and round multipliers below are raised to this power, so they nudge
// a score instead of deciding it.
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

const clamp01 = value => Math.max(0, Math.min(1, Number(value) || 0));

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

/**
 * How hard the set is as a 0…1 clue difficulty. There is no clue-difficulty
 * model here: the set difficulty (1 easiest … 10 hardest) is the star rating.
 * Strings map in the same order as difficultyMultiplier.
 */
export function clueDifficultyOf (difficulty) {
  if (difficulty == null) return 0.5;
  if (typeof difficulty === 'string') {
    const key = difficulty.trim().toLowerCase();
    const named = { novice: 0, intermediate: 1 / 3, advanced: 2 / 3, elite: 1 };
    return named[key] ?? 0.5;
  }
  const n = Number(difficulty);
  if (!Number.isFinite(n)) return 0.5;
  return clamp01((n - 1) / 9);
}

/** Clue difficulty 0…1 as stars: 2 for difficulty 1, 6 for difficulty 10. */
export function starsOf (clueDifficulty) {
  return 2 + 4 * clamp01(clueDifficulty);
}

// How many recent buzzes accuracy looks at: about a round's worth.
export const ACCURACY_WINDOW = 20;
// Stands in for the buzzes a new player has not made yet (typical accuracy).
export const TYPICAL_ACCURACY = 0.6;

/**
 * Accuracy over a player's latest counted buzzes, this one included. Only
 * correct PP-earning buzzes and wrong buzzes count; a tossup heard to the end
 * (celerity 0) or a replay does not, so playing hard sets costs nothing.
 *
 * @param {boolean[]} buzzes  newest first, right or wrong; extras are ignored
 */
export function recentAccuracy (buzzes) {
  const recent = Array.isArray(buzzes) ? buzzes.slice(0, ACCURACY_WINDOW) : [];
  const right = recent.filter(Boolean).length;
  return (right + TYPICAL_ACCURACY * (ACCURACY_WINDOW - recent.length)) / ACCURACY_WINDOW;
}

/** Accuracy factor: 0.5 at 0% → 1 at 100%. */
export function accuracyFactor (accuracy) {
  return 0.5 + 0.5 * clamp01(accuracy);
}

/** Speed factor: 0.70 at the end of the question → 1.20 at the start. */
export function speedFactor (celerity) {
  return 0.7 + 0.5 * clamp01(celerity);
}

/**
 * Raw PP earned on a single buzz. 0 for incorrect / dead: wrong answers never
 * subtract PP.
 *
 * @param {object} buzz
 * @param {boolean} buzz.isCorrect
 * @param {number} [buzz.celerity]        0…1, share of the question left
 * @param {number} [buzz.accuracy]        0…1, from recentAccuracy(); defaults
 *                                        to the typical accuracy
 * @param {number} [buzz.clueDifficulty]  0…1; if omitted, comes from difficulty
 * @param {number|string} [buzz.difficulty]  level of the set (1…10 or named)
 * @param {string} [buzz.packetName]
 */
export function computePP ({ isCorrect, celerity, accuracy = TYPICAL_ACCURACY, clueDifficulty, difficulty, packetName } = {}) {
  if (!isCorrect) return 0;
  const clue = clueDifficulty === undefined ? clueDifficultyOf(difficulty) : clueDifficulty;
  const pp = BASE *
    Math.pow(starsOf(clue), 3) *
    speedFactor(celerity) *
    accuracyFactor(accuracy) *
    Math.pow(difficultyMultiplier(difficulty) * roundMultiplier(packetName), SETTING_WEIGHT);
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

/** Total PP shown on profiles & leaderboards. Never decreases from a wrong answer. */
export function totalPP (ppList, totalCorrectBuzzes) {
  return weightedTopSum(ppList) + activityBonus(totalCorrectBuzzes);
}

export const PP_BASE = BASE;
export const PP_TOP_N = TOP_N;
export const PP_WEIGHT_DECAY = WEIGHT_DECAY;
