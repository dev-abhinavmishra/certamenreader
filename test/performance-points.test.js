import {
  ACCURACY_WINDOW, activityBonus, computePP, recentAccuracy, starsOf,
  totalPP, weightedTopSum
} from '../lib/performance-points.js';

import { assert } from 'chai';
import mocha from 'mocha';

const HARD = { isCorrect: true, celerity: 1, accuracy: 1, difficulty: 10, packetName: 'Finals' };
const EASY_LATE = { isCorrect: true, celerity: 0, accuracy: 1, difficulty: 1, packetName: 'Round 1' };

mocha.describe('performance points', () => {
  mocha.it('caps a perfect early hard buzz near 100 pp, not 600', () => {
    assert.equal(computePP(HARD), 97);
    assert.isAtLeast(computePP(HARD), 60);
    assert.isAtMost(computePP(HARD), 100);
    assert.equal(computePP({ ...HARD, accuracy: recentAccuracy([true]) }), 78);
  });

  mocha.it('gives an easy late buzz only a few PP', () => {
    assert.equal(computePP(EASY_LATE), 1);
    assert.isAtMost(computePP({ ...EASY_LATE, difficulty: 3 }), 5);
  });

  mocha.it('pays more for an earlier buzz and a harder set', () => {
    assert.isAbove(computePP({ ...HARD, celerity: 1 }), computePP({ ...HARD, celerity: 0 }));
    assert.isAbove(computePP({ ...HARD, difficulty: 10 }), computePP({ ...HARD, difficulty: 4 }));
  });

  mocha.it('never subtracts PP for a wrong answer and stops at 0', () => {
    assert.equal(computePP({ isCorrect: false, celerity: 1, accuracy: 1, difficulty: 10, packetName: 'Finals' }), 0);
    assert.equal(computePP({}), 0);
    assert.equal(totalPP([], 0), 0);
  });

  mocha.it('scales by accuracy over the last 20 buzzes and starts new players typical', () => {
    assert.closeTo(recentAccuracy([true]), 0.62, 1e-9);
    assert.equal(recentAccuracy(Array(ACCURACY_WINDOW).fill(true)), 1);
    assert.equal(recentAccuracy([true, ...Array(19).fill(false), ...Array(50).fill(true)]), 0.05);
    assert.isAbove(computePP({ ...HARD, accuracy: 1 }), computePP({ ...HARD, accuracy: 0.3 }));
  });

  mocha.it('rewards more correct buzzes with the 0.95 decay', () => {
    assert.equal(weightedTopSum([100, 110, 90, 100, 80]), Math.round(110 + 95 + 90.25 + 77.1638 + 65.1605));
    const mid = { isCorrect: true, celerity: 0.5, accuracy: 0.8, difficulty: 5, packetName: 'Round 1' };
    const one = totalPP([computePP(mid)], 1);
    const seventeen = totalPP(Array(17).fill(computePP(mid)), 17);
    assert.isAbove(seventeen, computePP(HARD));
    assert.isAbove(seventeen, one * 10);
  });

  mocha.it('maps difficulty 1…10 to 2…6 stars and keeps the activity bonus', () => {
    assert.equal(starsOf(0), 2);
    assert.equal(starsOf(1), 6);
    assert.equal(activityBonus(0), 0);
    assert.equal(activityBonus(100000), 417);
  });
});
