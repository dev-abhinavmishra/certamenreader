import { dayLabel, weekOf } from '../client/utilities/play-days.js';

import assert from 'node:assert/strict';

// Midnight Eastern, as the stats API sends it.
const day = (date, count = 1) => ({ _id: `${date}T05:00:00.000Z`, count });
const now = new Date('2026-12-24T18:00:00Z');

describe('weekly numbers on the home page', () => {
  it('counts nothing when the last plays were weeks ago', () => {
    assert.deepEqual(weekOf([day('2026-11-02', 20), day('2026-11-30', 25)], 0, now), []);
  });

  it('counts the seven days ending today, then the seven before', () => {
    const rows = ['2026-12-10', '2026-12-11', '2026-12-17', '2026-12-18', '2026-12-24'].map(d => day(d));
    assert.deepEqual(weekOf(rows, 0, now), [rows[3], rows[4]]);
    assert.deepEqual(weekOf(rows, 1, now), [rows[1], rows[2]]);
  });

  it('labels days in Eastern time, wherever the player is', () => {
    assert.equal(dayLabel(day('2026-12-24')._id, now), 'Today');
    assert.equal(dayLabel(day('2026-12-23')._id, now), 'Yesterday');
    assert.equal(dayLabel(day('2026-12-24')._id, new Date('2026-12-25T04:30:00Z')), 'Today'); // 11:30 pm Eastern
    assert.match(dayLabel(day('2026-12-21')._id, now), /21/);
    assert.equal(dayLabel('nonsense', now), 'Recently');
  });
});
