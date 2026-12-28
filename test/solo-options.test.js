// Solo play options: opponent difficulty knobs, opponent disabled path and the
// session-only scoreboard switch.
import {
  AI_LEVELS,
  AI_LEVEL_HINTS,
  normalizeAiLevel,
  createAiPlan,
  aiStealDecision
} from '../client/singleplayer/ai-opponent.js';
import {
  opponentIsOn,
  scoringIsOn,
  resolveOpponentLevel,
  playerTossupAward,
  opponentTossupAward,
  bonusPointsFor,
  DEFAULT_SCORING,
  sessionReaderSettings,
  resetSessionScoring,
  persistedReaderSettings
} from '../client/singleplayer/play-options.js';

import { assert } from 'chai';
import mocha from 'mocha';

const TOSSUP = {
  question: 'This is a long science bowl toss-up question with many words after the first clue which continues on and on until the final clue at the very end of the sentence.',
  answer: 'ANSWER: MITOCHONDRIA',
  category: 'Biology'
};

function withRandom (value, fn) {
  const original = Math.random;
  Math.random = () => value;
  try {
    return fn();
  } finally {
    Math.random = original;
  }
}

mocha.describe('solo play options', () => {
  mocha.describe('opponent difficulty knobs', () => {
    mocha.it('has exactly three plain levels: easy, medium, hard', () => {
      assert.deepEqual(Object.keys(AI_LEVELS), ['easy', 'medium', 'hard']);
      assert.equal(AI_LEVELS.easy.label, 'Easy');
      assert.equal(AI_LEVELS.medium.label, 'Medium');
      assert.equal(AI_LEVELS.hard.label, 'Hard');
      for (const key of ['easy', 'medium', 'hard']) {
        assert.isString(AI_LEVEL_HINTS[key]);
        assert.isAbove(AI_LEVEL_HINTS[key].length, 10);
      }
    });

    mocha.it('sets buzz timing, accuracy, silence and steal rates that differ clearly', () => {
      const { easy, medium, hard } = AI_LEVELS;
      // Easy buzzes late and often gets it wrong; hard buzzes early and is mostly right.
      assert.isAbove(easy.buzzMean, medium.buzzMean);
      assert.isAbove(medium.buzzMean, hard.buzzMean);
      assert.isBelow(easy.accuracy, medium.accuracy);
      assert.isBelow(medium.accuracy, hard.accuracy);
      assert.isAtLeast(hard.accuracy, 0.75);
      assert.isBelow(easy.accuracy, 0.5);
      // Easy stays silent more often and steals less often.
      assert.isAbove(easy.noBuzz, medium.noBuzz);
      assert.isAbove(medium.noBuzz, hard.noBuzz);
      assert.isBelow(easy.steal, medium.steal);
      assert.isBelow(medium.steal, hard.steal);
      // The knobs are the existing opponent fields, all present and in range.
      for (const level of [easy, medium, hard]) {
        for (const knob of ['buzzMean', 'buzzSpread', 'accuracy', 'noBuzz', 'steal']) {
          assert.isAtLeast(level[knob], 0);
          assert.isAtMost(level[knob], 1);
        }
      }
    });

    mocha.it('falls back to medium for missing or unknown levels', () => {
      assert.equal(normalizeAiLevel('easy'), 'easy');
      assert.equal(normalizeAiLevel('hard'), 'hard');
      assert.equal(normalizeAiLevel('expert'), 'medium');
      assert.equal(normalizeAiLevel(undefined), 'medium');
      assert.equal(normalizeAiLevel(null), 'medium');
    });
  });

  mocha.describe('opponent disabled path', () => {
    mocha.it('makes no plan and never steals when the opponent is off', () => {
      assert.isFalse(opponentIsOn({ opponentEnabled: false }));
      assert.isTrue(opponentIsOn({ opponentEnabled: true }));
      assert.isTrue(opponentIsOn({}));

      assert.isNull(createAiPlan(TOSSUP, 'hard', { enabled: false }));
      assert.deepEqual(aiStealDecision('hard', { enabled: false }), { steals: false, correct: false });
    });

    mocha.it('still makes a plan for an enabled opponent and resolves the level', () => {
      const plan = withRandom(0.99, () => createAiPlan(TOSSUP, 'medium', { enabled: true }));
      assert.isObject(plan);
      assert.isBoolean(plan.correct);

      assert.isNull(resolveOpponentLevel({ opponentEnabled: false, opponentLevel: 'hard' }));
      assert.equal(resolveOpponentLevel({ opponentEnabled: true, opponentLevel: 'hard' }), 'hard');
      assert.equal(resolveOpponentLevel({ opponentEnabled: true, opponentLevel: 'nonsense' }), 'medium');
    });

    mocha.it('with the opponent off, a wrong interrupt gives nobody points', () => {
      const off = playerTossupAward({ isCorrect: false, interrupted: true, settings: { opponentEnabled: false } });
      assert.equal(off.team, 0);
      assert.equal(off.opponent, 0);
      const on = playerTossupAward({ isCorrect: false, interrupted: true, settings: { opponentEnabled: true } });
      assert.equal(on.opponent, 4);
      const offAward = opponentTossupAward({ correct: true, settings: { opponentEnabled: false } });
      assert.deepEqual(offAward, { playerPts: 0, opponentPts: 0 });
    });

    mocha.it('with the opponent on, correct answers score 4 and wrong interrupts give the player 4', () => {
      const settings = { opponentEnabled: true };
      assert.deepEqual(opponentTossupAward({ correct: true, settings }), { playerPts: 0, opponentPts: 4 });
      assert.deepEqual(opponentTossupAward({ correct: false, interrupted: true, settings }), { playerPts: 4, opponentPts: 0 });
      assert.deepEqual(opponentTossupAward({ correct: false, interrupted: false, settings }), { playerPts: 0, opponentPts: 0 });
    });
  });

  mocha.describe('session scoreboard switch', () => {
    mocha.it('shows the scoreboard by default and hides it only when scoring is false', () => {
      assert.isTrue(DEFAULT_SCORING);
      assert.isTrue(scoringIsOn({}));
      assert.isTrue(scoringIsOn({ scoring: true }));
      assert.isFalse(scoringIsOn({ scoring: false }));
    });

    mocha.it('keeps normal Science Bowl points when the scoreboard is hidden', () => {
      const hidden = { scoring: false, opponentEnabled: true, opponentLevel: 'hard' };
      assert.equal(playerTossupAward({ isCorrect: true, interrupted: false, settings: hidden }).team, 4);
      assert.equal(playerTossupAward({ isCorrect: false, interrupted: true, settings: hidden }).opponent, 4);
      assert.deepEqual(opponentTossupAward({ correct: true, settings: hidden }), { playerPts: 0, opponentPts: 4 });
      assert.equal(bonusPointsFor({ correct: true, settings: hidden }), 10);
      assert.equal(bonusPointsFor({ correct: false, settings: hidden }), 0);
    });

    mocha.it('keeps normal Science Bowl points when scoring is on', () => {
      const settings = { scoring: true, opponentEnabled: true };
      assert.equal(playerTossupAward({ isCorrect: true, interrupted: false, settings }).team, 4);
      assert.equal(playerTossupAward({ isCorrect: false, interrupted: true, settings }).opponent, 4);
      assert.equal(bonusPointsFor({ correct: true, settings }), 10);
      assert.equal(bonusPointsFor({ correct: false, settings }), 0);
    });

    mocha.it('ignores a saved scoring value on load and resets it when a session starts', () => {
      const base = { readingSpeed: 50, opponentLevel: 'medium', scoring: true };
      const loaded = sessionReaderSettings(base, { scoring: false, readingSpeed: 75 });
      assert.isTrue(loaded.scoring);
      assert.equal(loaded.readingSpeed, 75);

      const session = resetSessionScoring({ scoring: false, readingSpeed: 75 });
      assert.isTrue(session.scoring);
      assert.equal(session.readingSpeed, 75);
    });

    mocha.it('does not save the scoreboard switch to localStorage', () => {
      const persisted = persistedReaderSettings({ scoring: false, readingSpeed: 75, opponentEnabled: true });
      assert.notProperty(persisted, 'scoring');
      assert.equal(persisted.readingSpeed, 75);
      assert.isTrue(persisted.opponentEnabled);
    });
  });
});
