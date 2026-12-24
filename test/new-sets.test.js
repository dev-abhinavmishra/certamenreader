import { isRecentlyAdded } from '../client/utilities/set-series.js';

import assert from 'node:assert/strict';

describe('new sets', () => {
  const now = Date.parse('2026-12-24T12:00:00Z');

  it('promotes a set for 90 days after it is added, whatever year it is from', () => {
    assert.equal(isRecentlyAdded('2026-10-30T02:34:36.657Z', now), true);
    assert.equal(isRecentlyAdded('2026-09-20T00:00:00.000Z', now), false);
  });

  it('never promotes a set with no added date', () => {
    assert.equal(isRecentlyAdded(undefined, now), false);
    assert.equal(isRecentlyAdded('', now), false);
  });
});
