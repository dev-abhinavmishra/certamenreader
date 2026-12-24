import { checkBanRequest, isHidden, isLockedOut, MAX_BAN_REASON } from '../lib/player-bans.js';
import { connectedUsernames, disconnectPlayer, trackSocket } from '../server/live-sockets.js';

import { assert } from 'chai';
import { EventEmitter } from 'events';
import mocha from 'mocha';

const request = { target: { username: 'player' }, bannedBy: 'boss', scope: 'account', reason: ' looked up answers ' };

function fakeSocket () {
  const ws = new EventEmitter();
  ws.readyState = 1;
  ws.sent = [];
  ws.send = message => ws.sent.push(JSON.parse(message));
  ws.close = () => { ws.readyState = 3; ws.emit('close'); };
  return ws;
}

mocha.describe('player bans', () => {
  mocha.it('accepts both scopes and trims the reason', () => {
    assert.deepEqual(checkBanRequest(request), { ok: true, scope: 'account', reason: 'looked up answers' });
    assert.isTrue(checkBanRequest({ ...request, scope: 'leaderboard' }).ok);
  });

  mocha.it('refuses to ban admins, yourself or a missing player', () => {
    assert.equal(checkBanRequest({ ...request, target: { username: 'other', admin: true } }).status, 409);
    assert.equal(checkBanRequest({ ...request, target: { username: 'boss' } }).status, 409);
    assert.equal(checkBanRequest({ ...request, target: null }).status, 404);
  });

  mocha.it('needs a known scope and a reason of a sensible length', () => {
    for (const change of [{ scope: 'everything' }, { scope: { $ne: 1 } }, { reason: '  ' }, { reason: { $ne: 1 } }, { reason: undefined }, { reason: 'x'.repeat(MAX_BAN_REASON + 1) }]) {
      assert.equal(checkBanRequest({ ...request, ...change }).status, 400);
    }
  });

  mocha.it('locks out only account bans, and hides both kinds', () => {
    assert.isTrue(isLockedOut({ ban: { scope: 'account' } }));
    assert.isFalse(isLockedOut({ ban: { scope: 'leaderboard' } }));
    assert.isTrue(isHidden({ ban: { scope: 'account' } }));
    assert.isTrue(isHidden({ ban: { scope: 'leaderboard' } }));
    for (const user of [{}, null, { ban: null }]) {
      assert.isFalse(isLockedOut(user));
      assert.isFalse(isHidden(user));
    }
  });

  mocha.it('disconnects every socket of the banned player and nobody else', () => {
    const [a, b, other] = [fakeSocket(), fakeSocket(), fakeSocket()];
    trackSocket('cheater', a);
    trackSocket('cheater', b);
    trackSocket('honest', other);
    assert.equal(disconnectPlayer('cheater'), 2);
    assert.equal(a.readyState, 3);
    assert.equal(b.readyState, 3);
    assert.equal(a.sent[0].type, 'error');
    assert.equal(other.readyState, 1);
    assert.deepEqual(connectedUsernames(), ['honest']);
    other.close();
    assert.deepEqual(connectedUsernames(), []);
  });
});
