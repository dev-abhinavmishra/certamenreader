// Solo play options: opponent on/off, opponent level and scoring on/off.
// Pure helpers so the reader and the tests share one source of truth.
import { scoreTossup, scoreBonus, SCORING } from '../utilities/science-bowl-rules.js';
import { normalizeAiLevel } from './ai-opponent.js';

export const DEFAULT_OPPONENT_LEVEL = 'medium';

/** The opponent is on unless the player turned it off. */
export function opponentIsOn (settings = {}) {
  return settings?.opponentEnabled !== false;
}

/** Scoring is on unless the player turned it off (practice mode). */
export function scoringIsOn (settings = {}) {
  return settings?.scoring !== false;
}

/** Level key for the current settings; null when the opponent is off. */
export function resolveOpponentLevel (settings = {}) {
  if (!opponentIsOn(settings)) return null;
  return normalizeAiLevel(settings?.opponentLevel);
}

/**
 * Toss-up score for the player's own buzz, with practice mode and the
 * opponent switch applied. A wrong interrupt normally gives the other team
 * 4 points; with the opponent off nobody receives those points.
 */
export function playerTossupAward ({ isCorrect = false, interrupted = false, settings = {} } = {}) {
  const score = scoreTossup({ correct: isCorrect, interrupted });
  if (!scoringIsOn(settings)) {
    return { ...score, team: 0, opponent: 0 };
  }
  return { ...score, opponent: opponentIsOn(settings) ? score.opponent : 0 };
}

/**
 * Points for an opponent toss-up attempt: a correct answer is worth 4 to the
 * opponent, a wrong interrupt is worth 4 to the player (rule 6-2), and a wrong
 * answer after the full question is worth nothing. Both switches zero it out.
 */
export function opponentTossupAward ({ correct = false, interrupted = false, settings = {} } = {}) {
  if (!opponentIsOn(settings) || !scoringIsOn(settings)) return { playerPts: 0, opponentPts: 0 };
  if (correct) return { playerPts: 0, opponentPts: SCORING.TOSS_UP };
  if (interrupted) return { playerPts: SCORING.INTERRUPT_PENALTY, opponentPts: 0 };
  return { playerPts: 0, opponentPts: 0 };
}

/** Points for a correct bonus part, or 0 in practice mode. */
export function bonusPointsFor ({ correct = false, settings = {} } = {}) {
  if (!scoringIsOn(settings) || !correct) return 0;
  return scoreBonus({ correct: true }).team;
}
