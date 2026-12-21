// Pure tournament rules: settings, join windows, reading pace, scoring and
// violations. Nothing here touches sockets, timers or MongoDB, so it can be
// tested directly.

export const DEFAULT_SETTINGS = Object.freeze({
  readingSpeed: 50,
  buzzSeconds: 5,
  answerSeconds: 10,
  bonusAnswerSeconds: 15,
  maxViolations: 3,
  tossupPoints: 10,
  bonusPoints: 5
});

// Settings only team rooms use: the challenge window after the penultimate
// tossup, how long staff get to rule on challenges, and whether the room is
// shown each answerline (0 or 1) once its question is over.
export const TEAM_ONLY_SETTINGS = Object.freeze({
  challengeSeconds: 90,
  challengeReviewSeconds: 180,
  revealAnswers: 0
});

/** Every setting of a team tournament, with its default. */
export const TEAM_DEFAULT_SETTINGS = Object.freeze({ ...DEFAULT_SETTINGS, ...TEAM_ONLY_SETTINGS });

// [min, max] for each setting; values are rounded to whole numbers.
export const SETTING_LIMITS = Object.freeze({
  readingSpeed: [1, 100],
  buzzSeconds: [1, 60],
  answerSeconds: [3, 60],
  bonusAnswerSeconds: [3, 120],
  maxViolations: [1, 20],
  tossupPoints: [0, 100],
  bonusPoints: [0, 100],
  challengeSeconds: [15, 600],
  challengeReviewSeconds: [0, 1800],
  revealAnswers: [0, 1]
});

export const DEFAULT_JOIN_WINDOW_MINUTES = 10;
export const JOIN_WINDOW_LIMITS = Object.freeze([1, 24 * 60]);

// How long 'between' waits before reading the next tossup on its own.
export const BETWEEN_MS = 4000;
// Pings are sent every 3s; a gap longer than this during a question is a violation.
export const HEARTBEAT_TIMEOUT_MS = 10000;
// One trip away from the page fires several events at once (visibilitychange,
// blur, fullscreenchange). Only the first within this window counts.
export const VIOLATION_DEBOUNCE_MS = 3000;
export const MAX_ANSWER_LENGTH = 200;
export const MAX_VIOLATION_DETAIL_LENGTH = 200;

export const MODES = Object.freeze(['text', 'voice']);
export const FORMATS = Object.freeze(['individual', 'team']);

/** 'individual' | 'team' — tournaments made before formats existed are individual. */
export function tournamentFormat (tournament) {
  return tournament?.format === 'team' ? 'team' : 'individual';
}
export const STATUSES = Object.freeze(['draft', 'open', 'closed']);

export const FORFEIT_KINDS = Object.freeze(['hidden', 'blur', 'fullscreen-exit']);
export const VIOLATION_KINDS = Object.freeze(['hidden', 'blur', 'fullscreen-exit', 'copy', 'print', 'devtools', 'other']);

// Phases in which a question (tossup or bonus) is being played.
export const QUESTION_PHASES = Object.freeze(['reading', 'buzz-window', 'answering', 'bonus-reading', 'bonus-answering']);

/**
 * A complete settings object: every stored value that is a finite number is
 * clamped into range, anything else falls back to the default. Team
 * tournaments also get the team-only settings (challenges, revealAnswers).
 * @param {object} [settings]
 * @param {'individual'|'team'} [format]
 */
export function normalizeSettings (settings, format = 'individual') {
  const result = {};
  const defaults = format === 'team' ? TEAM_DEFAULT_SETTINGS : DEFAULT_SETTINGS;
  for (const [key, fallback] of Object.entries(defaults)) {
    const value = settings?.[key];
    const [min, max] = SETTING_LIMITS[key];
    result[key] = typeof value === 'number' && Number.isFinite(value)
      ? Math.round(Math.min(max, Math.max(min, value)))
      : fallback;
  }
  return result;
}

/** Milliseconds since the epoch for a Date, ISO string or number; NaN otherwise. */
export function toTime (value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'string' || typeof value === 'number') return new Date(value).getTime();
  return NaN;
}

/**
 * When a round can be begun: [startsAt, startsAt + joinWindowMinutes).
 * @returns {{ opensAt: number, closesAt: number }}
 */
export function joinWindow (round) {
  const opensAt = toTime(round?.startsAt);
  const minutes = typeof round?.joinWindowMinutes === 'number' ? round.joinWindowMinutes : DEFAULT_JOIN_WINDOW_MINUTES;
  return { opensAt, closesAt: opensAt + minutes * 60 * 1000 };
}

/**
 * @param {object} round
 * @param {number} now - ms since the epoch
 * @returns {'before' | 'open' | 'closed'} 'closed' also for a round without a valid start time.
 */
export function windowState (round, now) {
  const { opensAt, closesAt } = joinWindow(round);
  if (!Number.isFinite(opensAt)) return 'closed';
  if (now < opensAt) return 'before';
  if (now < closesAt) return 'open';
  return 'closed';
}

/** Whether a round's join window has passed, after which players may see its scores. */
export function hasWindowClosed (round, now) {
  return windowState(round, now) === 'closed';
}

/**
 * Time to wait after reading a word before the next one, the same formula as
 * multiplayer's TossupRoom.readQuestion.
 * @param {string} word
 * @param {number} readingSpeed - 1 to 100
 * @returns {number} milliseconds
 */
export function wordDelayMs (word, readingSpeed) {
  let time = Math.log(Math.max(1, word.length)) + 1;
  if (
    (word.endsWith('.') && word.charCodeAt(word.length - 2) > 96 && word.charCodeAt(word.length - 2) < 123) ||
    word.slice(-2) === '.”' || word.slice(-2) === '!”' || word.slice(-2) === '?”'
  ) {
    time += 2;
  } else if (word.endsWith(',') || word.slice(-2) === ',”') {
    time += 0.75;
  }
  return time * 0.9 * (125 - readingSpeed);
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ', '#39': '\'' };

/** Question HTML as plain text: tags dropped, the common entities decoded. */
export function plainQuestionText (html) {
  return String(html ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/g, (_, name) => ENTITIES[name]);
}

/** The words a question is read as. */
export function splitWords (text) {
  return String(text ?? '').split(/\s+/).filter(word => word !== '');
}

/**
 * Total score of an attempt. Bonus points only count while their tossup is
 * correct, so regrading a tossup to incorrect also drops its boni.
 */
export function computeScore (questions) {
  let score = 0;
  for (const q of questions ?? []) {
    if (!q) continue;
    score += Number(q.points) || 0;
    if (q.result === 'correct') {
      for (const b of q.boni ?? []) score += Number(b?.points) || 0;
    }
  }
  return score;
}

export function countedViolations (attempt) {
  return (attempt?.violations ?? []).filter(v => v.counted !== false).length;
}

/** How many counted violations disqualify this attempt. */
export function violationLimit (settings, attempt) {
  return normalizeSettings(settings).maxViolations + (Number(attempt?.extraViolationsAllowed) || 0);
}

/**
 * Overrides one grade. Returns a new questions array and score; the attempt
 * passed in is not changed.
 * @param {object} attempt
 * @param {{ questionIndex: number, bonusIndex?: number, result: 'correct'|'incorrect' }} change
 * @param {object} settings - the tournament's settings
 * @returns {{ error: string } | { questions: object[], score: number }}
 */
export function applyRegrade (attempt, { questionIndex, bonusIndex, result }, settings) {
  const { tossupPoints, bonusPoints } = normalizeSettings(settings);
  const questions = (attempt.questions ?? []).map(q => q && { ...q, boni: (q.boni ?? []).map(b => ({ ...b })) });
  const question = questions[questionIndex];
  if (!question || !question.result) {
    return { error: 'That question has not been played yet.' };
  }
  if (bonusIndex === undefined || bonusIndex === null) {
    question.result = result;
    question.points = result === 'correct' ? tossupPoints : 0;
    question.regraded = true;
  } else {
    const bonus = question.boni[bonusIndex];
    if (!bonus || !bonus.result) {
      return { error: 'That bonus has not been played yet.' };
    }
    bonus.result = result;
    bonus.points = result === 'correct' ? bonusPoints : 0;
    bonus.regraded = true;
  }
  return { questions, score: computeScore(questions) };
}

/**
 * The resume rule: with no live session, a question that was started but not
 * fully resolved is forfeited (its remaining boni too) and play continues at
 * the next one. Returns the fields to save, or null when nothing changes.
 * @param {object} attempt
 * @returns {{ questions: object[], currentIndex: number, score: number } | null}
 */
export function forfeitUnresolved (attempt) {
  const index = attempt.currentIndex ?? 0;
  const question = attempt.questions?.[index];
  if (!question?.started) return null;
  const questions = attempt.questions.slice();
  const q = { ...question, boni: (question.boni ?? []).slice() };
  if (!q.result) {
    q.result = 'forfeited';
    q.points = 0;
    q.boni = [];
  } else if (q.result === 'correct') {
    const total = q.bonusCount ?? q.boni.length;
    for (let i = 0; i < total; i++) {
      if (!q.boni[i]?.result) q.boni[i] = { result: 'forfeited', givenAnswer: '', points: 0 };
    }
  }
  questions[index] = q;
  return { questions, currentIndex: index + 1, score: computeScore(questions) };
}
