import { ppByCategory, ppHistory } from '../lib/pp-history.js';
import { totalPP } from '../lib/performance-points.js';

import { assert } from 'chai';
import mocha from 'mocha';

const at = (date, buzz) => ({ recordedAt: new Date(date), ...buzz });

mocha.describe('PP over time and by category', () => {
  const buzzes = [
    at('2026-12-20T18:00:00Z', { pp: 100, category: 'Mythology' }),
    at('2026-12-23T18:00:00Z', { pp: 300, category: 'History' }),
    at('2026-12-23T18:05:00Z', { ppLoss: 5, category: 'Mythology' })
  ];
  const now = new Date('2026-12-24T18:00:00Z');

  mocha.it('gives a total for every day, holding it on days without plays', () => {
    const { days } = ppHistory(buzzes, now);
    assert.deepEqual(days.map(d => d.day), ['2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24']);
    assert.equal(days[2].pp, totalPP([100], 1));
    assert.equal(days[4].pp, totalPP([100, 300], 2, 5));
  });
  mocha.it('keeps the peak when PP is lost later the same day', () => {
    assert.deepEqual(ppHistory(buzzes, now).peak, { day: '2026-12-23', pp: totalPP([100, 300], 2) });
  });
  mocha.it('uses Eastern days', () => {
    assert.equal(ppHistory([at('2026-12-21T03:00:00Z', { pp: 10 })], now).days[0].day, '2026-12-20');
  });
  mocha.it('matches the total formula over a long history', () => {
    const many = Array.from({ length: 1200 }, (_, i) => at(now, i % 9 ? { pp: 1 + (i * 37) % 500 } : { ppLoss: 5 }));
    const pps = many.filter(b => b.pp).map(b => b.pp);
    const lost = many.slice(-100).reduce((sum, b) => sum + (b.ppLoss || 0), 0);
    assert.equal(ppHistory(many, now).days.at(-1).pp, totalPP(pps, pps.length, lost));
  });
  mocha.it('is empty for a player with no PP yet', () => {
    assert.deepEqual(ppHistory([], now), { days: [], peak: null });
  });
  mocha.it('totals each category on its own, old names included', () => {
    const by = Object.fromEntries(ppByCategory(buzzes).map(c => [c.category, c.pp]));
    assert.equal(by.Mythology, totalPP([100], 1, 5));
    assert.equal(by['Roman History'], totalPP([300], 1));
    assert.equal(by.Culture, 0);
  });
});
