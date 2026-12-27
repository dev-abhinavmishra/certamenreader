// Science Bowl rules, categories and question-type helpers.
//
// Values come from the 2027 Official National Science Bowl Rules for in-person
// competition (U.S. Department of Energy, dated 10-04-2026), rules 3-1, 3-8,
// 5-2 to 5-5, 6-1 to 6-3, and pages 6-8:
//   - Toss-up: worth 4 points. After the moderator finishes reading the
//     question (including all choices), teams have 5 seconds to buzz (rule
//     5-2, page 6). The recognised player must begin within a natural pause of
//     up to 2 seconds (rule 5-3, page 6; page 7 summary).
//   - Bonus: worth 10 points. After the moderator finishes reading the bonus,
//     the team has 20 seconds for its captain to begin the answer; the
//     timekeeper calls "5 SECONDS" after 15 seconds and "TIME" at 20 (rules
//     5-4 and 5-5, page 6). A wrong bonus scores 0 and never passes.
//   - A wrong answer on a toss-up that was completely read scores 0. The other
//     team gets a fresh 5 seconds to buzz (rule 3-8, page 4).
//   - An interrupted toss-up answered wrong (or a blurt / audible communication
//     on an interrupted question): the opposing team gets 4 points (rule 6-2,
//     page 7; summary page 8).
//   - A correct interrupted toss-up still scores 4 and earns the bonus.
//   - The "double interrupt": both teams interrupt and miss on the re-read;
//     each penalty goes to the other team.
//
// The official rules do not set a fixed 10-second toss-up reading window or a
// 4/5-second answer window. Reading is moderator-paced and the toss-up answer
// window is a natural pause of up to 2 seconds. The values below are defaults
// only; Singleplayer practice settings can change the timed windows.

export const TIMING = Object.freeze({
  LOCKOUT_SECONDS: 5,
  ANSWER_SECONDS: 2,
  BONUS_SECONDS: 20,
  BONUS_WARNING_SECONDS: 5
});

export const SCORING = Object.freeze({
  TOSS_UP: 4,
  BONUS: 10,
  INTERRUPT_PENALTY: 4
});

export const TIMING_LIMITS = Object.freeze({
  lockoutSeconds: { min: 1, max: 30, step: 1 },
  answerSeconds: { min: 1, max: 30, step: 1 },
  bonusSeconds: { min: 5, max: 120, step: 1 }
});

export const DEFAULT_TIMINGS = Object.freeze({
  lockoutSeconds: TIMING.LOCKOUT_SECONDS,
  answerSeconds: TIMING.ANSWER_SECONDS,
  bonusSeconds: TIMING.BONUS_SECONDS
});

/**
 * Turn the raw point buckets into two-team scoreboard totals. All four
 * buckets can be filled: owner and opponent toss-ups and bonuses.
 * @param {{tossupPoints?: number, bonusPoints?: number, opponentTossupPoints?: number, opponentBonusPoints?: number}} [stats]
 */
export function scoreboardTotals (stats = {}) {
  const ownTossup = Math.max(0, Number(stats.tossupPoints) || 0);
  const ownBonus = Math.max(0, Number(stats.bonusPoints) || 0);
  const oppTossup = Math.max(0, Number(stats.opponentTossupPoints) || 0);
  const oppBonus = Math.max(0, Number(stats.opponentBonusPoints) || 0);
  return {
    team: { tossup: ownTossup, bonus: ownBonus, total: ownTossup + ownBonus },
    opponent: { tossup: oppTossup, bonus: oppBonus, total: oppTossup + oppBonus }
  };
}

/**
 * Add one manual scorekeeper award to a point bucket. A toss-up is worth 4
 * and a bonus is worth 10; side is 'team' or 'opponent', kind is 'tossup' or
 * 'bonus'. Unknown input leaves the stats unchanged.
 * @param {object} [stats]
 * @param {'team'|'opponent'} side
 * @param {'tossup'|'bonus'} kind
 */
export function awardScore (stats = {}, side, kind) {
  const fields = {
    'team:tossup': ['tossupPoints', SCORING.TOSS_UP],
    'team:bonus': ['bonusPoints', SCORING.BONUS],
    'opponent:tossup': ['opponentTossupPoints', SCORING.TOSS_UP],
    'opponent:bonus': ['opponentBonusPoints', SCORING.BONUS]
  };
  const entry = fields[`${side}:${kind}`];
  if (!entry) return stats;
  const [field, value] = entry;
  return { ...stats, [field]: Math.max(0, Number(stats[field]) || 0) + value };
}

/** Field and value for undoing one award returned by awardScore. */
export function awardDelta (side, kind) {
  if (side === 'team') return kind === 'tossup'
    ? { field: 'tossupPoints', value: SCORING.TOSS_UP }
    : kind === 'bonus' ? { field: 'bonusPoints', value: SCORING.BONUS } : null;
  if (side === 'opponent') return kind === 'tossup'
    ? { field: 'opponentTossupPoints', value: SCORING.TOSS_UP }
    : kind === 'bonus' ? { field: 'opponentBonusPoints', value: SCORING.BONUS } : null;
  return null;
}

function clampNumber (value, min, max, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/**
 * Practice timings from saved settings, clamped to sensible limits and
 * falling back to the official rulebook seconds.
 * @param {object} [settings]
 * @returns {{lockoutSeconds: number, answerSeconds: number, bonusSeconds: number}}
 */
export function resolveTimings (settings = {}) {
  return {
    lockoutSeconds: clampNumber(
      settings.lockoutSeconds,
      TIMING_LIMITS.lockoutSeconds.min,
      TIMING_LIMITS.lockoutSeconds.max,
      DEFAULT_TIMINGS.lockoutSeconds
    ),
    answerSeconds: clampNumber(
      settings.answerSeconds,
      TIMING_LIMITS.answerSeconds.min,
      TIMING_LIMITS.answerSeconds.max,
      DEFAULT_TIMINGS.answerSeconds
    ),
    bonusSeconds: clampNumber(
      settings.bonusSeconds,
      TIMING_LIMITS.bonusSeconds.min,
      TIMING_LIMITS.bonusSeconds.max,
      DEFAULT_TIMINGS.bonusSeconds
    )
  };
}

/** True once the "5 SECONDS" warning is due in a bonus countdown. */
export function isBonusWarningDue (remainingSeconds, bonusSeconds = TIMING.BONUS_SECONDS) {
  return Number(remainingSeconds) <= TIMING.BONUS_WARNING_SECONDS &&
    Number(remainingSeconds) > 0 &&
    Number(bonusSeconds) > TIMING.BONUS_WARNING_SECONDS;
}

/**
 * Score one toss-up attempt for the team that buzzed.
 *
 * @param {object} attempt
 * @param {boolean} attempt.correct       the team's answer was accepted
 * @param {boolean} [attempt.interrupted] the buzz came before the question was fully read
 * @param {boolean} [attempt.blurt]       answered before being recognised
 * @param {boolean} [attempt.communication] audible verbal communication on the toss-up
 * @returns {{team: number, opponent: number, eligibleForBonus: boolean, penalty: boolean, outcome: string}}
 */
export function scoreTossup ({ correct = false, interrupted = false, blurt = false, communication = false } = {}) {
  if (correct) {
    return {
      team: SCORING.TOSS_UP,
      opponent: 0,
      eligibleForBonus: true,
      penalty: false,
      outcome: interrupted ? 'interrupted-correct' : 'correct'
    };
  }

  // A blurt or audible communication loses the toss-up for that team. On a
  // question that was interrupted it is also a 4-point penalty for the other
  // team (rule 6-2); once the question is fully read it scores nothing.
  if (blurt || communication) {
    const penalty = interrupted;
    return {
      team: 0,
      opponent: penalty ? SCORING.INTERRUPT_PENALTY : 0,
      eligibleForBonus: false,
      penalty,
      outcome: penalty ? 'interrupted-blurt' : 'blurt'
    };
  }

  if (interrupted) {
    return {
      team: 0,
      opponent: SCORING.INTERRUPT_PENALTY,
      eligibleForBonus: false,
      penalty: true,
      outcome: 'interrupted-incorrect'
    };
  }

  return {
    team: 0,
    opponent: 0,
    eligibleForBonus: false,
    penalty: false,
    outcome: 'incorrect'
  };
}

/**
 * Score a bonus answer. A bonus is worth 10 points, has no penalty, and is
 * never passed to the other team.
 * @param {{correct?: boolean}} [answer]
 */
export function scoreBonus ({ correct = false } = {}) {
  return {
    team: correct ? SCORING.BONUS : 0,
    opponent: 0,
    eligibleForBonus: false,
    penalty: false,
    passesToOtherTeam: false,
    outcome: correct ? 'bonus-correct' : 'bonus-incorrect'
  };
}

// ── Categories ───────────────────────────────────────────────────────────────

// The six official National Science Bowl subject areas (rule 3-1, page 3, and
// the question format on page 5): Biology, Chemistry, Earth and Space Science,
// Energy, Mathematics, and Physics.
export const SCIENCE_BOWL_CATEGORIES = Object.freeze([
  'Biology',
  'Chemistry',
  'Physics',
  'Mathematics',
  'Earth and Space Science',
  'Energy'
]);

// Questions that carry no subject label at all need a home in one of the six
// areas. Physics is the fallback for general physical-science questions.
export const FALLBACK_CATEGORY = 'Physics';

export const CATEGORY_INFO = Object.freeze({
  Biology: {
    short: 'Biology',
    blurb: 'Cells, genetics, anatomy, ecology, evolution and the diversity of life.',
    tone: 'biology'
  },
  Chemistry: {
    short: 'Chemistry',
    blurb: 'Atoms, bonding, reactions, stoichiometry, acids and organic chemistry.',
    tone: 'chemistry'
  },
  Physics: {
    short: 'Physics',
    blurb: 'Forces, motion, waves, electricity, optics, thermodynamics and modern physics.',
    tone: 'physics'
  },
  Mathematics: {
    short: 'Math',
    blurb: 'Arithmetic, algebra, geometry, trigonometry, calculus and number theory.',
    tone: 'math'
  },
  'Earth and Space Science': {
    short: 'Earth & Space',
    blurb: 'Geology, weather, oceans, astronomy and planetary science.',
    tone: 'earth'
  },
  Energy: {
    short: 'Energy',
    blurb: 'Energy sources, conversion, electricity generation, efficiency and storage.',
    tone: 'energy'
  }
});

// Raw labels used by packets, DOE score sheets and older question banks. Labels
// such as "Physical Science" and "General Science" are intentionally absent:
// they span several official areas, so classifyScienceQuestion() examines the
// question text to pick Chemistry, Physics, or the best-fitting area.
const CATEGORY_ALIASES = {
  'life science': 'Biology',
  'life sciences': 'Biology',
  biology: 'Biology',
  'biology / life science': 'Biology',
  'general biology': 'Biology',
  botany: 'Biology',
  zoology: 'Biology',
  genetics: 'Biology',
  anatomy: 'Biology',
  physiology: 'Biology',
  ecology: 'Biology',
  microbiology: 'Biology',
  biochemistry: 'Chemistry',
  'cell biology': 'Biology',
  'molecular biology': 'Biology',

  chemistry: 'Chemistry',
  'organic chemistry': 'Chemistry',
  'general chemistry': 'Chemistry',
  'analytical chemistry': 'Chemistry',
  'physical chemistry': 'Chemistry',

  physics: 'Physics',
  'general physics': 'Physics',
  mechanics: 'Physics',
  thermodynamics: 'Physics',
  electromagnetism: 'Physics',
  optics: 'Physics',
  'quantum physics': 'Physics',
  astrophysics: 'Earth and Space Science',

  'earth and space science': 'Earth and Space Science',
  'earth & space science': 'Earth and Space Science',
  'earth and space': 'Earth and Space Science',
  'earth science': 'Earth and Space Science',
  'earth sciences': 'Earth and Space Science',
  astronomy: 'Earth and Space Science',
  geology: 'Earth and Space Science',
  meteorology: 'Earth and Space Science',
  oceanography: 'Earth and Space Science',
  'planetary science': 'Earth and Space Science',
  'environmental science': 'Earth and Space Science',

  energy: 'Energy',
  'energy science': 'Energy',
  'energy and environment': 'Energy',
  'renewable energy': 'Energy',
  'energy sources': 'Energy',

  mathematics: 'Mathematics',
  math: 'Mathematics',
  maths: 'Mathematics',
  'mathematics / computation': 'Mathematics',
  computation: 'Mathematics',
  'computation and mathematics': 'Mathematics',
  algebra: 'Mathematics',
  geometry: 'Mathematics',
  'number theory': 'Mathematics',
  calculus: 'Mathematics',
  'computer science': 'Mathematics',
  statistics: 'Mathematics'
};

/**
 * Map a raw subject label to a Science Bowl category. Ambiguous labels such as
 * "Physical Science" return null so the text classifier can split Chemistry
 * from Physics.
 * @param {string} label
 * @returns {string|null}
 */
export function categoryForLabel (label) {
  if (typeof label !== 'string') return null;
  const key = label.trim().toLowerCase().replace(/\s+/g, ' ');
  return CATEGORY_ALIASES[key] || null;
}

/**
 * Normalize any stored category name to one of the six Science Bowl areas.
 * @param {string} category
 * @returns {string}
 */
export function normalizeCategory (category) {
  return categoryForLabel(category) || FALLBACK_CATEGORY;
}

// Legacy stored names kept only so old plays and saved filters still land in a
// current Science Bowl area. No legacy label is shown in the interface.
const LEGACY_CATEGORIES = {
  'Life Science': 'Biology',
  'Physical Science': 'Physics',
  'Earth Science': 'Earth and Space Science',
  Astronomy: 'Earth and Space Science',
  Math: 'Mathematics',
  Engineering: 'Physics',
  'General Science': FALLBACK_CATEGORY
};

export function mapLegacyCategory (category) {
  if (SCIENCE_BOWL_CATEGORIES.includes(category)) return category;
  return LEGACY_CATEGORIES[category] || categoryForLabel(category) || FALLBACK_CATEGORY;
}

// ── Question types ───────────────────────────────────────────────────────────

export const QUESTION_TYPES = Object.freeze({
  MULTIPLE_CHOICE: 'multiple-choice',
  SHORT_ANSWER: 'short-answer',
  COMPUTATION: 'computation'
});

export const QUESTION_TYPE_LABELS = Object.freeze({
  'multiple-choice': 'Multiple choice',
  'short-answer': 'Short answer',
  computation: 'Computation'
});

const CHOICE_LETTERS = ['W', 'X', 'Y', 'Z'];

function decodeBasicEntities (text) {
  return String(text ?? '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

// Choice markers seen in packets and uploads: W) ... X) ..., (W) ... (X) ...,
// and (W.) ... (X.) .... Markers may sit in HTML or on separate lines.
function choiceMarkers (text) {
  const positions = [];
  for (const letter of CHOICE_LETTERS) {
    const re = new RegExp(`\\(\\s*${letter}\\.?\\s*\\)|(?<![A-Za-z0-9])${letter}\\)`);
    const m = re.exec(text);
    if (m) positions.push({ letter, index: m.index, end: m.index + m[0].length });
  }
  positions.sort((a, b) => a.index - b.index);
  // A set that does not start at W is not the NSB multiple-choice format.
  if (positions.length < 2 || positions[0].letter !== 'W') return [];
  return positions;
}

function cleanChoiceText (raw) {
  return decodeBasicEntities(String(raw ?? '').replace(/<\/?[A-Za-z][^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[\s:]+/, '')
    .replace(/[\s,;]+$/, '')
    .trim();
}

function choicesFromMarkers (text, positions) {
  const choices = [];
  for (let i = 0; i < positions.length; i++) {
    const start = positions[i].end;
    const stop = i + 1 < positions.length ? positions[i + 1].index : text.length;
    const choice = cleanChoiceText(text.slice(start, stop));
    if (choice) choices.push({ letter: positions[i].letter, text: choice });
  }
  if (choices.length < 2 || choices[0].letter !== 'W') return [];
  // Some source PDFs print the choice letters out of order; always show W/X/Y/Z.
  return choices.sort((a, b) => CHOICE_LETTERS.indexOf(a.letter) - CHOICE_LETTERS.indexOf(b.letter));
}

/**
 * Pull the W/X/Y/Z choices out of a multiple-choice question. Works on HTML
 * and plain text. Returns [] when the question has no such choices.
 * @param {string} questionText
 * @returns {{letter: string, text: string}[]}
 */
export function parseMultipleChoice (questionText) {
  const text = String(questionText ?? '');
  const positions = choiceMarkers(text);
  if (positions.length === 0) return [];
  return choicesFromMarkers(text, positions);
}

/**
 * Split a multiple-choice question into its stem and its choices, so a reader
 * can show the stem on its own and the choices as a separate list. Accepts
 * plain text or HTML and leaves the stem's markup in place. Returns the whole
 * text as the stem and [] for questions that are not multiple choice.
 * @param {string} questionText
 * @returns {{stem: string, choices: {letter: string, text: string}[]}}
 */
export function splitMultipleChoice (questionText) {
  const text = String(questionText ?? '');
  const positions = choiceMarkers(text);
  const choices = positions.length === 0 ? [] : choicesFromMarkers(text, positions);
  if (choices.length === 0) return { stem: text.trim(), choices: [] };
  const stem = text.slice(0, positions[0].index)
    .replace(/(?:\s|<br\s*\/?>|<(?:p|div|span|b|i|em|strong|u|sup|sub)\b[^>]*>)+$/i, '')
    .trim();
  return { stem, choices };
}

/**
 * Classify a question as multiple choice, computation or short answer.
 * @param {string} questionText
 * @param {string} [category]
 * @returns {'multiple-choice'|'computation'|'short-answer'}
 */
export function detectQuestionType (questionText, category) {
  if (parseMultipleChoice(questionText).length >= 2 || /\bmultiple[\s-]?choice\b/i.test(String(questionText ?? ''))) {
    return QUESTION_TYPES.MULTIPLE_CHOICE;
  }
  const normalizedCategory = normalizeCategory(category);
  if (normalizedCategory === 'Mathematics') return QUESTION_TYPES.COMPUTATION;
  const text = decodeBasicEntities(String(questionText ?? '').replace(/<\/?[A-Za-z][^>]*>/g, ' '));
  if (/\b(?:compute|calculate|evaluate|simplify|solve for|what is the value of|approximate value)\b/i.test(text) ||
      /\bto the nearest (?:tenth|hundredth|thousandth|integer|whole number)\b/i.test(text) ||
      /(?:^|[\s(])(?:\d+\s*[+\-*/^×÷=]\s*\d+|[-−]\s*\d+(?:\.\d+)?)\s*(?:[=.]|$)/.test(text)) {
    return QUESTION_TYPES.COMPUTATION;
  }
  return QUESTION_TYPES.SHORT_ANSWER;
}

/**
 * True when a math or science question builds on an earlier question in the
 * same set ("using the value from the previous question", "from part A"), so
 * the reader should keep the previous answer in view and offer the next
 * question in the set.
 */
export function continuesFromEarlier (questionText) {
  const text = decodeBasicEntities(String(questionText ?? '').replace(/<\/?[A-Za-z][^>]*>/g, ' '));
  return /\b(?:previous|preceding|prior|last)\s+(?:question|problem|part|item|value|result|answer)\b|\b(?:your )?answer (?:to|from) (?:the )?(?:previous|last|earlier)\b|\busing (?:the|your) (?:value|answer|result) (?:from|you (?:just )?(?:found|got|calculated|computed))\b|\bfrom (?:part|question)\s+[A-Za-z0-9]+\b|\bthe (?:value|answer) (?:above|you just found|found (?:above|earlier))\b/i.test(text);
}

/** "W" / "(W)" / "Choice W" / "W." -> "W"; otherwise null. */
export function choiceLetter (value) {
  const m = String(value ?? '').trim().match(/^\(?\s*(?:choice\s+)?([WXYZ])(?:\s*[).:])?\s*$/i);
  return m ? m[1].toUpperCase() : null;
}

export { CHOICE_LETTERS };

// ── Typed answer time ───────────────────────────────────────────────────────
// A typed answer takes longer than a spoken one. The base answer window stays
// the same for short answers; long answers get extra seconds at a steady
// typing pace. The official answer line is used for the length so prompts,
// alternate directives and markup do not inflate the clock.

export const TYPING_CHARS_PER_SECOND = 3;

/** Plain main answer text used to measure how long an answer takes to type. */
export function answerTextForTyping (answerline) {
  const raw = String(answerline ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/^\s*ANSWER\s*:\s*/i, '');
  let main = raw.replace(/[[(][^\])]*(?:also\s+accept|accept)\b[^\])]*[\])]/gi, ' ');
  main = main.replace(/(?:^|\s)(?:also\s+accept|accept)\s*:?\s+[\s\S]*$/i, ' ');
  main = main.replace(/\[[^\]]*\]/g, ' ').replace(/\([^)]*\)/g, ' ');
  main = main.replace(/\s+/g, ' ').trim();
  return main || raw.replace(/\s+/g, ' ').trim();
}

/**
 * Seconds for a typed answer. The base window already covers a short answer
 * (base seconds × 3 typed characters per second). Longer answers add one
 * second for every extra 3 non-space characters.
 * @param {number} baseSeconds
 * @param {string} answerline
 * @returns {number}
 */
export function typingSecondsForAnswer (answerline, baseSeconds = TIMING.ANSWER_SECONDS) {
  const base = Math.max(1, Number(baseSeconds) || TIMING.ANSWER_SECONDS);
  const chars = answerTextForTyping(answerline).replace(/\s+/g, '').length;
  const covered = base * TYPING_CHARS_PER_SECOND;
  const extra = chars > covered
    ? Math.ceil((chars - covered) / TYPING_CHARS_PER_SECOND)
    : 0;
  return base + extra;
}

/** True when solo typed answers should scale with the answer length. */
export function autoTypingEnabled (settings = {}) {
  return settings.answerTimingMode !== 'fixed' && settings.typeToAnswer !== false;
}

/** Toss-up answer window in seconds for solo practice. */
export function soloAnswerSeconds (settings = {}, answerline = '') {
  const base = resolveTimings(settings).answerSeconds;
  return autoTypingEnabled(settings) ? typingSecondsForAnswer(answerline, base) : base;
}

/** Bonus part answer window in seconds for solo practice. */
export function soloBonusSeconds (settings = {}, answerline = '') {
  const base = resolveTimings(settings).bonusSeconds;
  return autoTypingEnabled(settings) ? typingSecondsForAnswer(answerline, base) : base;
}
