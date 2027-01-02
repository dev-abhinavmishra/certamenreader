import { cleanQuery, matchSets, playerFilter, rankPlayers } from '../lib/site-search.js';

import { assert } from 'chai';
import mocha from 'mocha';

const matches = (query, username) => {
  const { $and: [{ username: { $regex, $options } }, { username: { $not } }] } = playerFilter(query);
  return new RegExp($regex, $options).test(username) && !$not.test(username);
};

mocha.describe('site search', () => {
  mocha.it('ignores queries that are too short or not text', () => {
    assert.equal(cleanQuery(' a '), '');
    assert.equal(cleanQuery(undefined), '');
    assert.equal(cleanQuery(['ab']), '');
    assert.equal(cleanQuery('  Yale   2024 '), 'Yale 2024');
  });

  mocha.it('finds players by part of their username, in any case', () => {
    assert.isTrue(matches('CILI', 'kaicilius'));
    assert.isFalse(matches('marcus', 'kaicilius'));
  });

  mocha.it('reads special characters as plain text', () => {
    assert.isFalse(matches('.*', 'kaicilius'));
    assert.isTrue(matches('a.b', 'a.bc'));
  });

  mocha.it('never matches private details or hidden players', () => {
    assert.isFalse(matches('gmail', 'someone@gmail.com'));
    const filter = playerFilter('ab');
    assert.sameMembers(Object.keys(filter), ['$and', 'usernameSet', 'deactivatedAt', 'ban.scope']);
    assert.sameMembers(filter['ban.scope'].$nin, ['account', 'leaderboard']);
  });

  mocha.it('puts the closest usernames first', () => {
    const players = ['zmarcus', 'marcusb', 'marcusa', 'Marcus'].map(username => ({ username }));
    assert.deepEqual(rankPlayers(players, 'marcus').players.map(p => p.username), ['Marcus', 'marcusa', 'marcusb', 'zmarcus']);
  });

  mocha.it('finds sets by every word, in any order, from the ones given', () => {
    const visible = { setList: ['Yale Novice 2024', 'Yale Advanced 2024', 'Yale Novice 2023', 'My Yale'], setMeta: { 'My Yale': { private: true } } };
    assert.deepEqual(matchSets(visible, '2024 yale').sets.map(s => s.name), ['Yale Novice 2024', 'Yale Advanced 2024']);
    assert.deepEqual(matchSets(visible, 'my').sets, [{ name: 'My Yale', private: true }]);
    assert.equal(matchSets(visible, 'yale').setCount, 4);
  });
});
