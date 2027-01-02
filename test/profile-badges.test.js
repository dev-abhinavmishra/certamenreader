import { badgesFor, longestStreak } from '../lib/profile-badges.js';
import { lastDays, ppHistory, totalsOn } from '../lib/pp-history.js';

import { assert } from 'chai';
import mocha from 'mocha';

mocha.describe('profile badges', () => {
  mocha.it('gives the highest tier reached, best first', () => {
    const badges = badgesFor({ buzzes: 499, rare: 100, Culture: 49 });
    assert.deepEqual(badges.map(b => [b.id, b.tier]), [['rare', 3], ['buzzes', 1]]);
  });
  mocha.it('gives none to a new player', () => {
    assert.deepEqual(badgesFor({ buzzes: 0, boni: undefined }), []);
  });
  mocha.it('counts days in a row, over a month end', () => {
    assert.equal(longestStreak(['2026-10-01', '2026-10-30', '2026-10-31', '2026-11-01', '2026-11-03']), 3);
    assert.equal(longestStreak([]), 0);
  });
});

mocha.describe('daily PP totals', () => {
  const now = new Date('2026-12-24T18:00:00Z');
  const buzzes = Array.from({ length: 1200 }, (_, i) => ({
    recordedAt: new Date(now - (1200 - i) * 7200000),
    ...(i % 9 ? { pp: 1 + (i * 37) % 500 } : { ppLoss: 5 })
  }));

  mocha.it('match the profile graph on every day', () => {
    const { days } = ppHistory(buzzes, now);
    assert.deepEqual(totalsOn(buzzes, days.map(d => d.day)), days.map(d => d.pp));
  });
  mocha.it('carry in PP from before the first day, and are null before any', () => {
    const { days } = ppHistory(buzzes, now);
    assert.deepEqual(totalsOn(buzzes, lastDays(5, now)), days.slice(-5).map(d => d.pp));
    assert.deepEqual(totalsOn([{ pp: 9, recordedAt: now }], lastDays(3, now)).map(t => t === null), [true, true, false]);
  });
});
