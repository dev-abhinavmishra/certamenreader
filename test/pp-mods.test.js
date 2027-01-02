import { computePP } from '../lib/performance-points.js';
import { countedMods, modBoost, modLabels } from '../lib/pp-mods.js';

import { assert } from 'chai';
import mocha from 'mocha';

mocha.describe('PP mods', () => {
  const all = ['double-time', 'highlight', 'quick-answer'];
  const buzz = { isCorrect: true, clueDifficulty: 1, speed: 1, accuracy: 1, difficulty: 10, packetName: 'Finals' };

  mocha.it('ignores names it does not know, repeats and anything that is not a list', () => {
    assert.deepEqual(countedMods(['highlight', 'highlight', 'constructor', 7], true), ['highlight']);
    assert.deepEqual(countedMods('highlight', true), []);
    assert.deepEqual(countedMods(undefined, true), []);
  });
  mocha.it('counts Double Time only before the end of the question', () => {
    assert.deepEqual(countedMods(all, false), ['highlight', 'quick-answer']);
    assert.deepEqual(countedMods(all, true), all);
  });
  mocha.it('multiplies the boosts together', () => {
    assert.equal(modBoost([]), 1);
    assert.closeTo(modBoost(all), 1.236, 0.001);
    assert.equal(computePP(buzz), 644);
    assert.equal(computePP({ ...buzz, mods: all }), 795);
    assert.equal(computePP({ ...buzz, isCorrect: false, mods: all }), 0);
  });
  mocha.it('names them for display', () => {
    assert.deepEqual(modLabels(['quick-answer']), [{ short: 'QA', name: 'Quick Answer' }]);
  });
});
