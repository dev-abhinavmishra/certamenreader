import './support/use-fake-database.js';
import { accountInfo } from './support/fake-database.js';

import { assert } from 'chai';
import { after, before, describe, it } from 'mocha';
import { ObjectId } from 'mongodb';
import { devBadge } from '../client/utilities/dev-badge.js';

describe('dev badge', () => {
  const users = accountInfo.collection('users');
  const earlier = users.docs;
  let isDevAccount;

  before(async () => {
    users.docs = [
      { _id: new ObjectId(), username: 'marcus', usernameSet: true, dev: true },
      { _id: new ObjectId(), username: 'marcus2', usernameSet: true, dev: 'true' },
      { _id: new ObjectId(), username: 'livia', usernameSet: true }
    ];
    ({ isDevAccount } = await import('../database/account-info/dev-accounts.js'));
  });
  after(() => { users.docs = earlier; });

  it('belongs to the marked account only, whatever a player calls themself', () => {
    assert.isTrue(isDevAccount('marcus'));
    for (const name of ['Marcus', 'marcus ', 'marcus2', 'livia', 'dev', null, undefined]) assert.isFalse(isDevAccount(name), String(name));
  });

  it('draws nothing for everyone else', () => {
    assert.include(devBadge(true), 'dev-badge');
    for (const value of [undefined, false, null]) assert.equal(devBadge(value), '');
  });
});
