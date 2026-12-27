// Sets and rounds must present in numerical/play order, and sparse sets must
// offer their real packet numbers instead of a fake 1..count range.

import {
  compareSetNames,
  parseTournament
} from '../client/utilities/set-series.js';
import {
  compareRounds,
  roundLabel,
  sanitizeRounds,
  sortPacketList
} from '../client/utilities/rounds.js';
import {
  getBuiltInPackets,
  getBuiltInSetList
} from '../server/nsb-packets.js';
import getNumPackets, { getPacketNumbers } from '../database/sciencebowlreader/get-num-packets.js';

import { assert } from 'chai';
import mocha from 'mocha';

const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

mocha.describe('numerical set and round order', () => {
  mocha.it('orders official sample sets by division and set number, not text', () => {
    const hs = name => `DOE National Science Bowl High School Sample Set ${name}`;
    assert.isBelow(compareSetNames(hs(2), hs(10)), 0);
    assert.isBelow(compareSetNames(hs(1), hs(2)), 0);
    assert.isBelow(compareSetNames(hs(17), 'DOE National Science Bowl Middle School Sample Set 1'), 0);

    const sorted = getBuiltInSetList().slice().sort(compareSetNames);
    const first = sorted.slice(0, 17);
    assert.deepEqual(first, range(1, 17).map(hs), 'high school sets are 1..17');
    const next = sorted.slice(17, 33);
    assert.deepEqual(next, range(1, 16).map(n => `DOE National Science Bowl Middle School Sample Set ${n}`));
  });

  mocha.it('orders third-party sets by year, then set number', () => {
    assert.isBelow(
      compareSetNames('ScienceBowlPrep MIT Invitational High School 2024', 'ScienceBowlPrep MIT Invitational High School 2020'),
      0,
      'newer year first'
    );
    assert.equal(
      parseTournament('ScienceBowlPrep MIT Invitational High School 2024'),
      'ScienceBowlPrep MIT Invitational'
    );
    const a = 'SciBowlDB Test Series High School Set 2 2025';
    const b = 'SciBowlDB Test Series High School Set 10 2025';
    assert.isBelow(compareSetNames(a, b), 0, 'Set 2 before Set 10 in the same year');
  });

  mocha.it('orders rounds numerically: Round 2 before Round 10', () => {
    assert.isBelow(compareRounds('Round 2', 'Round 10'), 0);
    assert.isBelow(compareRounds('Round 1', 'Round 2'), 0);
    assert.isBelow(compareRounds('Round 17', 'Packet 1'), 0);
    assert.isBelow(compareRounds('Packet 2', 'Packet 10'), 0);
    assert.isBelow(compareRounds('Packet 17', 'Quarterfinals'), 0);
    assert.deepEqual(
      sanitizeRounds(['Round 10', 'Round 2', 'Round 2 Extras', 'Round 1', 'Packet 10', 'Packet 2', 'Semifinals', 'bogus']),
      ['Round 1', 'Round 2', 'Round 2 Extras', 'Round 10', 'Packet 2', 'Packet 10', 'Semifinals']
    );
  });

  mocha.it('sorts a packet list by packet number', () => {
    const list = [
      { name: 'Round 10', number: 10 },
      { name: 'Round 2', number: 2 },
      { name: 'Round 1', number: 1 }
    ];
    assert.deepEqual(sortPacketList(list).map(packet => packet.number), [1, 2, 10]);
    assert.deepEqual(list.map(packet => packet.number), [10, 2, 1], 'input is not mutated');
  });

  mocha.it('returns the real packet numbers for sparse built-in sets', async () => {
    const expected = {
      'DOE National Science Bowl High School Sample Set 7': range(1, 17),
      'DOE National Science Bowl High School Sample Set 13': [...range(1, 6), ...range(15, 17)],
      'DOE National Science Bowl High School Sample Set 14': range(7, 14),
      'DOE National Science Bowl Middle School Sample Round Robin 2019': [2, 5],
      'DOE National Science Bowl Middle School Sample Double Elimination 2019': [1, 3],
      'SciBowlDB National Science Bowl High School 2005': range(2, 17),
      'SciBowlDB CSUB Regionals High School': [...range(1, 6), ...range(8, 17)]
    };
    for (const [name, numbers] of Object.entries(expected)) {
      assert.deepEqual(await getPacketNumbers(name), numbers, name);
      assert.equal(await getNumPackets(name), numbers.length, name);
      assert.deepEqual(
        sortPacketList(getBuiltInPackets(name)).map(packet => roundLabel(packet)),
        numbers.map(number => `Round ${number}`),
        name
      );
    }
  });

  mocha.it('offers every stored packet number for every built-in set', async () => {
    for (const name of getBuiltInSetList()) {
      const stored = getBuiltInPackets(name).map(packet => packet.number).sort((a, b) => a - b);
      assert.deepEqual(await getPacketNumbers(name), stored, name);
    }
  });
});
