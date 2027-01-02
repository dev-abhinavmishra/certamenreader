import { constructionCount, firstClueStart, languageKind, normalizeWord, splitClues } from '../lib/clue-text.js';
import { buzzDifficulty, defaultProfile, difficultyLabel, isBeforeFirstClue, textHash, usableProfile } from '../lib/clue-difficulty.js';
import { computePP, isWrongBuzz, recentAccuracy, recentLosses, starsOf, totalChange, totalFrom, totalPP, weightedTopSum } from '../lib/performance-points.js';

import { assert } from 'chai';
import mocha from 'mocha';

const profile = { guessEnd: 40, points: [[40, 0.9], [80, 0.5], [100, 0.1]] };

mocha.describe('clue difficulty', () => {
  mocha.describe('buzzDifficulty', () => {
    mocha.it('gives a guess before the first clue no more than the first clue', () => {
      assert.deepEqual(buzzDifficulty(profile, 2, 100), buzzDifficulty(profile, 40, 100));
    });
    mocha.it('gets easier as clues are read, and never harder', () => {
      let last = Infinity;
      for (let at = 0; at <= 100; at++) {
        const { difficulty } = buzzDifficulty(profile, at, 100);
        assert.isAtMost(difficulty, last);
        last = difficulty;
      }
      assert.closeTo(buzzDifficulty(profile, 60, 100).difficulty, 0.7, 1e-9);
      assert.equal(last, 0.1);
    });
    mocha.it('keeps speed between 0 and 1', () => {
      assert.equal(buzzDifficulty(profile, 0, 100).speed, 1);
      assert.equal(buzzDifficulty(profile, 100, 100).speed, 0);
      assert.equal(buzzDifficulty({ guessEnd: 100, points: [[100, 0.5]] }, 0, 100).speed, 0);
    });
  });

  mocha.it('ignores a profile measured on different text', () => {
    const p = { ...profile, textHash: textHash('old text') };
    assert.isNull(usableProfile(p, 'new text'));
    assert.equal(usableProfile(p, 'old text'), p);
    assert.isNull(usableProfile(null, 'old text'));
    assert.equal(buzzDifficulty(defaultProfile('abcdefghij'), 10, 10).difficulty, 0.5);
  });

  mocha.it('pays more for a rare clue late than a stock clue early', () => {
    const at = (clueDifficulty, speed) => computePP({ isCorrect: true, clueDifficulty, speed, accuracy: 0.8, difficulty: 10 });
    assert.isAbove(at(0.8, 0), at(0.2, 1));
    assert.isAbove(at(0.8, 1), at(0.8, 0));
    assert.equal(computePP({ isCorrect: false, clueDifficulty: 1, speed: 1, accuracy: 1 }), 0);
    assert.equal(starsOf(0), 2);
    assert.equal(starsOf(1), 6);
  });

  mocha.describe('osu!-style weighting', () => {
    mocha.it('scales a buzz by accuracy over the last 20 buzzes', () => {
      assert.closeTo(recentAccuracy([true]), 0.62, 1e-9);
      assert.equal(recentAccuracy(Array(20).fill(true)), 1);
      assert.equal(recentAccuracy([true, ...Array(19).fill(false), ...Array(50).fill(true)]), 0.05);
    });
    mocha.it('counts a wrong early buzz, not a tossup heard to the end', () => {
      assert.isTrue(isWrongBuzz({ isCorrect: false, celerity: 0.6 }));
      assert.isFalse(isWrongBuzz({ isCorrect: false, celerity: 0 }));
      assert.isFalse(isWrongBuzz({ isCorrect: true, celerity: 0.6 }));
    });
    mocha.it('takes a little for a wrong early guess, and forgets it after 100 buzzes', () => {
      assert.equal(recentLosses([0, 10, 4]), 14);
      assert.equal(recentLosses([...Array(100).fill(0), 10]), 0);
      assert.equal(totalPP([100], 1, 14), totalPP([100], 1) - 14);
      assert.equal(totalPP([5], 1, 50), 0);
    });
    mocha.it('says how far one buzz moves the total', () => {
      const best = Array.from({ length: 50 }, () => ({ pp: 400 }));
      assert.equal(totalChange([], { pp: 300 }), 300);
      assert.isBelow(totalChange(best, { pp: 300 }), 30);
      assert.equal(totalChange(best, { pp: 0, ppLoss: 5 }), -5);
      assert.equal(totalChange([], { pp: 0, ppLoss: 5 }), 0);
      assert.equal(totalFrom([{ pp: 90 }, { ppLoss: 5 }]), totalPP([90], 1, 5));
    });
    mocha.it('weights each buzz 5% less than the one above it', () => {
      assert.equal(weightedTopSum([100, 110, 90, 100, 80]), Math.round(110 + 95 + 90.25 + 77.1638 + 65.1605));
    });
  });

  mocha.it('names difficulties', () => {
    assert.equal(difficultyLabel(0.9), 'very hard');
    assert.equal(difficultyLabel(0.1), 'easy');
    assert.isNull(difficultyLabel(undefined));
  });

  mocha.describe('reading questions', () => {
    mocha.it('normalizes spellings', () => {
      assert.equal(normalizeWord('Jūlius'), normalizeWord('IVLIVS'));
    });
    mocha.it('splits a tossup into clues that cover the whole text', () => {
      const text = 'What son of Glaucus slew the Chimera, tamed Pegasus at a spring in Corinth, and died hated by the gods?';
      const clues = splitClues(text, () => 3);
      assert.isAbove(clues.length, 1);
      assert.equal(clues[0].start, 0);
      assert.equal(clues.at(-1).end, text.length);
      for (let i = 1; i < clues.length; i++) assert.equal(clues[i].start, clues[i - 1].end);
    });
    mocha.it('does not split at initials', () => {
      assert.lengthOf(splitClues('What war hero was named C. Mucius Scaevola', () => 3), 1);
    });
    mocha.it('tells language questions apart', () => {
      assert.equal(languageKind('Translate the following sentence into English: Mūs cucurrit ut leōnem līberāret.'), 'to-english');
      assert.equal(languageKind('Say in Latin: "Let us walk very quickly."'), 'to-latin');
      assert.equal(languageKind('Differentiate in meaning between nix and vix.'), 'vocab');
      assert.equal(languageKind('What English derivative of emō means "money paid to release a prisoner"?'), 'derivative');
      assert.equal(languageKind('What is the third principal part of fallō?'), 'forms');
    });
    mocha.it('finds where the first clue starts', () => {
      const clue = text => text.slice(firstClueStart(text)).split(/\W/)[0];
      assert.equal(clue('What king of Pontus initially tried to commit suicide?'), 'Pontus');
      assert.equal(clue('Which Roman author was born in Padua?'), 'born');
      assert.equal(clue('What is the genitive singular of grex?'), 'grex');
      assert.equal(clue('What English noun derives from the Latin verb “to do”?'), 'to');
      assert.equal(clue('Give the Latin and English for the abbreviation d.s.p.'), 'd');
      assert.equal(firstClueStart('Delia and Marathus were loved by what poet?'), 0);
    });
    mocha.it('treats a buzz as a guess until the first letter of the first clue', () => {
      const p = { clueStart: 13 };
      assert.isTrue(isBeforeFirstClue(p, 5));
      assert.isTrue(isBeforeFirstClue(p, 13));
      assert.isFalse(isBeforeFirstClue(p, 14));
    });
    mocha.it('counts constructions once each', () => {
      assert.equal(constructionCount('Utinam nē adīrēmus'), 2);
      assert.equal(constructionCount('Puella cantat'), 0);
    });
  });
});
