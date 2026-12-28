// Solo play options: opponent on/off, opponent level and the session scoreboard
// switch. Pure helpers so the reader and the tests share one source of truth.
import { scoreTossup, scoreBonus, SCORING } from '../utilities/science-bowl-rules.js';
import { normalizeAiLevel } from './ai-opponent.js';

export const DEFAULT_OPPONENT_LEVEL = 'medium';
// The scoreboard shows at the start of every solo session and after a reload.
export const DEFAULT_SCORING = true;

/** The opponent is on unless the player turned it off. */
export function opponentIsOn (settings = {}) {
  return settings?.opponentEnabled !== false;
}

/** True when the top scoreboard is shown; false hides it for this session. */
export function scoringIsOn (settings = {}) {
  return settings?.scoring !== false;
}

/**
 * Build the reader settings for a page load or a new solo session. The saved
 * `scoring` value is ignored: the scoreboard switch is session-only.
 */
export function sessionReaderSettings (base = {}, saved = {}) {
  const { scoring: _savedScoring, ...rest } = saved && typeof saved === 'object' ? saved : {};
  return { ...base, ...rest, scoring: DEFAULT_SCORING };
}

/** Reset the scoreboard switch to its default when a solo session starts. */
export function resetSessionScoring (settings = {}) {
  settings.scoring = DEFAULT_SCORING;
  return settings;
}

/** Copy settings for localStorage without the session-only scoreboard switch. */
export function persistedReaderSettings (settings = {}) {
  const { scoring: _scoring, ...rest } = settings;
  return rest;
}

/**
 * Show or hide the top scoreboard (team scores, toss-up count and running
 * points). Hiding it does not change awards, stats, PP or saves.
 */
export function applyScoreboardVisibility (doc, scoringOn) {
  const hidden = !scoringOn;
  const main = doc?.getElementById('main-content');
  if (main) {
    main.classList.toggle('is-scoreboard-hidden', hidden);
  }
  for (const id of ['scoreboard', 'score-awards', 'statline']) {
    const el = doc?.getElementById(id);
    if (el) el.hidden = hidden;
  }
  const note = doc?.getElementById('practice-note');
  if (note) note.hidden = !hidden;
}

/** Level key for the current settings; null when the opponent is off. */
export function resolveOpponentLevel (settings = {}) {
  if (!opponentIsOn(settings)) return null;
  return normalizeAiLevel(settings?.opponentLevel);
}

/**
 * Toss-up score for the player's own buzz, with the opponent switch applied.
 * A wrong interrupt normally gives the other team 4 points; with the opponent
 * off nobody receives those points. Hiding the scoreboard changes no points.
 */
export function playerTossupAward ({ isCorrect = false, interrupted = false, settings = {} } = {}) {
  const score = scoreTossup({ correct: isCorrect, interrupted });
  return { ...score, opponent: opponentIsOn(settings) ? score.opponent : 0 };
}

/**
 * Points for an opponent toss-up attempt: a correct answer is worth 4 to the
 * opponent, a wrong interrupt is worth 4 to the player (rule 6-2), and a wrong
 * answer after the full question is worth nothing. With the opponent off there
 * are no opponent points.
 */
export function opponentTossupAward ({ correct = false, interrupted = false, settings = {} } = {}) {
  if (!opponentIsOn(settings)) return { playerPts: 0, opponentPts: 0 };
  if (correct) return { playerPts: 0, opponentPts: SCORING.TOSS_UP };
  if (interrupted) return { playerPts: SCORING.INTERRUPT_PENALTY, opponentPts: 0 };
  return { playerPts: 0, opponentPts: 0 };
}

/** Points for a correct bonus part. Hiding the scoreboard changes no points. */
export function bonusPointsFor ({ correct = false, settings = {} } = {}) {
  if (!correct) return 0;
  return scoreBonus({ correct: true }).team;
}
