import './support/use-fake-database.js';
import { accountInfo } from './support/fake-database.js';

import { assert } from 'chai';
import crypto from 'crypto';
import express from 'express';
import mocha from 'mocha';

// Imported after use-fake-database.js so they get the in-memory database.
const { createEmailAccount } = await import('../server/accounts.js');
const { generateToken } = await import('../server/authentication.js');
const { totalPP } = await import('../lib/performance-points.js');
const { default: playerLinksRouter, createPlayerLinksRouter, IP_LIMIT_MESSAGE, TOKEN_ERROR, USER_LIMIT_MESSAGE } = await import('../routes/api/player-links.js');
const { default: playerLinkRouter } = await import('../routes/auth/player-link.js');

const users = accountInfo.collection('users');
const tossupData = accountInfo.collection('tossup-data');
const { before, after, beforeEach, describe, it } = mocha;

const PASSWORD = 'LinkPass123!';
const WRONG_ERROR = { error: 'Wrong username or password.' };

function listen (app) {
  return new Promise(resolve => {
    const server = app.listen(0, '127.0.0.1', () => {
      resolve({ server, base: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

function appWith (router, path = '/api/player-links', session = null) {
  const app = express();
  app.use(express.json());
  if (session) app.use((req, _res, next) => { req.session = session; next(); });
  app.use(path, router);
  return app;
}

async function postLink (base, username, password) {
  const res = await fetch(`${base}/api/player-links`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password })
  });
  return { res, body: await res.json() };
}

async function getStats (base, token) {
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  const res = await fetch(`${base}/api/player-links/stats`, { headers });
  return { res, body: await res.json() };
}

const hashOf = token => crypto.createHash('sha256').update(token).digest('hex');

describe('player link API', () => {
  let server;
  let base;
  let sessionServer;
  let sessionBase;

  before(async () => {
    // High limits here; the rate-limit tests start their own small routers.
    const router = createPlayerLinksRouter({ windowMs: 60_000, ipMax: 1000, userMax: 1000 });
    ({ server, base } = await listen(appWith(router)));
    const sessionApp = express();
    sessionApp.use((req, _res, next) => {
      req.session = req.headers['x-test-user'] === 'none'
        ? {}
        : { username: 'alice', token: generateToken('alice') };
      next();
    });
    sessionApp.use('/auth/player-link', playerLinkRouter);
    ({ server: sessionServer, base: sessionBase } = await listen(sessionApp));
  });

  after(() => {
    server.close();
    sessionServer.close();
  });

  beforeEach(async () => {
    await users.deleteMany({});
    await tossupData.deleteMany({});
  });

  async function makeUser (username, name = username) {
    const user = await createEmailAccount({ username, password: PASSWORD });
    if (name !== username) await users.updateOne({ username }, { $set: { name } });
    return user;
  }

  it('links with username and password, storing only the token hash', async () => {
    await makeUser('alice', 'Alice Example');
    const { res, body } = await postLink(base, 'alice', PASSWORD);
    assert.equal(res.status, 200);
    assert.deepEqual(Object.keys(body).sort(), ['displayName', 'token', 'username']);
    assert.equal(body.username, 'alice');
    assert.equal(body.displayName, 'Alice Example');
    assert.match(body.token, /^[A-Za-z0-9_-]{40,}$/);

    const stored = await users.findOne({ username: 'alice' });
    assert.equal(stored.playerLink.tokenHash, crypto.createHash('sha256').update(body.token).digest('hex'));
    assert.notEqual(stored.playerLink.tokenHash, body.token);
    assert.isUndefined(stored.playerLink.token);
    assert.notInclude(JSON.stringify(stored), body.token);
    assert.instanceOf(stored.playerLink.linkedAt, Date);
  });

  it('rejects a wrong password with the same generic error', async () => {
    await makeUser('bob');
    const { res, body } = await postLink(base, 'bob', 'WrongPass123!');
    assert.equal(res.status, 401);
    assert.deepEqual(body, WRONG_ERROR);
    assert.isUndefined((await users.findOne({ username: 'bob' })).playerLink);
  });

  it('rejects a wrong username with no hint which part was wrong', async () => {
    const { res, body } = await postLink(base, 'nobody_here', PASSWORD);
    assert.equal(res.status, 401);
    assert.deepEqual(body, WRONG_ERROR);
  });

  it('rejects disabled and banned accounts with the same generic error', async () => {
    await makeUser('disabled_user');
    await users.updateOne({ username: 'disabled_user' }, { $set: { deactivatedAt: new Date() } });
    const disabled = await postLink(base, 'disabled_user', PASSWORD);
    assert.equal(disabled.res.status, 401);
    assert.deepEqual(disabled.body, WRONG_ERROR);

    await makeUser('banned_user');
    await users.updateOne({ username: 'banned_user' }, { $set: { ban: { scope: 'account' } } });
    const banned = await postLink(base, 'banned_user', PASSWORD);
    assert.equal(banned.res.status, 401);
    assert.deepEqual(banned.body, WRONG_ERROR);

    await makeUser('hidden_user');
    await users.updateOne({ username: 'hidden_user' }, { $set: { ban: { scope: 'leaderboard' } } });
    const hidden = await postLink(base, 'hidden_user', PASSWORD);
    assert.equal(hidden.res.status, 401);
    assert.deepEqual(hidden.body, WRONG_ERROR);
    for (const name of ['disabled_user', 'banned_user', 'hidden_user']) {
      assert.isUndefined((await users.findOne({ username: name })).playerLink);
    }
  });

  it('replaces the old token when the player links again', async () => {
    await makeUser('erin');
    const first = await postLink(base, 'erin', PASSWORD);
    assert.equal(first.res.status, 200);
    assert.equal((await getStats(base, first.body.token)).res.status, 200);

    // A wrong password must not replace the working token.
    assert.equal((await postLink(base, 'erin', 'BadPass123!')).res.status, 401);
    assert.equal((await getStats(base, first.body.token)).res.status, 200);

    const second = await postLink(base, 'erin', PASSWORD);
    assert.equal(second.res.status, 200);
    assert.notEqual(second.body.token, first.body.token);
    assert.equal((await getStats(base, first.body.token)).res.status, 401);
    assert.equal((await getStats(base, second.body.token)).res.status, 200);

    const stored = await users.findOne({ username: 'erin' });
    assert.equal(stored.playerLink.tokenHash, hashOf(second.body.token));
    assert.notEqual(stored.playerLink.tokenHash, hashOf(first.body.token));
  });

  it('returns profile PP, category PP and stats for a good token only', async () => {
    const user = await makeUser('frank', 'Frank Reader');
    await tossupData.insertOne({ user_id: user._id, pp: 100, category: 'Chemistry', isCorrect: true, recordedAt: new Date('2026-01-01T10:00:00Z') });
    await tossupData.insertOne({ user_id: user._id, pp: 50, category: 'Chemistry', isCorrect: true, recordedAt: new Date('2026-01-03T10:00:00Z') });
    await tossupData.insertOne({ user_id: user._id, pp: 30, category: 'Physics', isCorrect: true, recordedAt: new Date('2026-01-02T10:00:00Z') });
    await tossupData.insertOne({ user_id: user._id, pp: 0, category: 'Chemistry', isCorrect: false, recordedAt: new Date('2026-02-01T10:00:00Z') });

    const link = await postLink(base, 'frank', PASSWORD);
    const { res, body } = await getStats(base, link.body.token);
    assert.equal(res.status, 200);
    assert.deepEqual(Object.keys(body).sort(), [
      'accuracy', 'categoryPp', 'correct', 'displayName', 'lastPlayedAt', 'pp', 'questionsAnswered', 'username'
    ]);
    assert.equal(body.username, 'frank');
    assert.equal(body.displayName, 'Frank Reader');
    assert.equal(body.pp, totalPP([100, 50, 30], 3));
    assert.deepEqual(body.categoryPp, {
      Biology: 0,
      Chemistry: totalPP([100, 50], 2),
      Physics: totalPP([30], 1),
      Mathematics: 0,
      'Earth and Space Science': 0,
      Energy: 0
    });
    assert.equal(body.questionsAnswered, 4);
    assert.equal(body.correct, 3);
    assert.equal(body.accuracy, 0.75);
    assert.equal(body.lastPlayedAt, '2026-02-01T10:00:00.000Z');
    assert.notInclude(JSON.stringify(body), hashOf(link.body.token));
    assert.notInclude(JSON.stringify(body), 'LinkPass123!');

    const bad = await getStats(base, 'not-a-real-token');
    assert.equal(bad.res.status, 401);
    assert.deepEqual(bad.body, { error: TOKEN_ERROR });
    const missing = await getStats(base, null);
    assert.equal(missing.res.status, 401);
    assert.deepEqual(missing.body, { error: TOKEN_ERROR });

    // A linked player with no plays gets zero totals and a null date.
    await makeUser('newbie');
    const emptyLink = await postLink(base, 'newbie', PASSWORD);
    const empty = await getStats(base, emptyLink.body.token);
    assert.equal(empty.res.status, 200);
    assert.equal(empty.body.pp, 0);
    assert.equal(empty.body.questionsAnswered, 0);
    assert.equal(empty.body.correct, 0);
    assert.equal(empty.body.accuracy, 0);
    assert.isNull(empty.body.lastPlayedAt);
  });

  it('revokes a token and stays idempotent when called twice', async () => {
    await makeUser('grace');
    const link = await postLink(base, 'grace', PASSWORD);
    assert.equal((await getStats(base, link.body.token)).res.status, 200);

    const first = await fetch(`${base}/api/player-links`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${link.body.token}` }
    });
    assert.equal(first.status, 204);
    assert.equal(await first.text(), '');
    assert.isUndefined((await users.findOne({ username: 'grace' })).playerLink);
    assert.equal((await getStats(base, link.body.token)).res.status, 401);

    const second = await fetch(`${base}/api/player-links`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${link.body.token}` }
    });
    assert.equal(second.status, 204);
    assert.equal(await second.text(), '');

    const missing = await fetch(`${base}/api/player-links`, { method: 'DELETE' });
    assert.equal(missing.status, 401);
  });

  it('shows and revokes the link for the signed-in settings page', async () => {
    await makeUser('alice', 'Alice Example');
    const link = await postLink(base, 'alice', PASSWORD);

    const status = await fetch(`${sessionBase}/auth/player-link`);
    assert.equal(status.status, 200);
    const info = await status.json();
    assert.deepEqual(Object.keys(info).sort(), ['linked', 'linkedAt']);
    assert.isTrue(info.linked);
    assert.isAbove(new Date(info.linkedAt).getTime(), 0);
    assert.notInclude(JSON.stringify(info), hashOf(link.body.token));

    const revoke = await fetch(`${sessionBase}/auth/player-link`, { method: 'DELETE' });
    assert.equal(revoke.status, 204);
    assert.isUndefined((await users.findOne({ username: 'alice' })).playerLink);

    const after = await (await fetch(`${sessionBase}/auth/player-link`)).json();
    assert.deepEqual(after, { linked: false, linkedAt: null });

    const signedOut = await fetch(`${sessionBase}/auth/player-link`, { headers: { 'x-test-user': 'none' } });
    assert.equal(signedOut.status, 401);
  });

  it('rate limits failed attempts per username and locks that username', async () => {
    const router = createPlayerLinksRouter({ windowMs: 60_000, ipMax: 100, userMax: 2 });
    const small = await listen(appWith(router));
    try {
      await makeUser('rate_user');
      assert.equal((await postLink(small.base, 'rate_user', 'WrongPass123!')).res.status, 401);
      assert.equal((await postLink(small.base, 'rate_user', 'WrongPass123!')).res.status, 401);
      const blocked = await postLink(small.base, 'rate_user', 'WrongPass123!');
      assert.equal(blocked.res.status, 429);
      assert.deepEqual(blocked.body, { error: USER_LIMIT_MESSAGE });
      // The lockout applies even to the right password for the lockout window.
      assert.equal((await postLink(small.base, 'rate_user', PASSWORD)).res.status, 429);
      // Another username from the same IP still works.
      await makeUser('other_user');
      assert.equal((await postLink(small.base, 'other_user', PASSWORD)).res.status, 200);
    } finally {
      small.server.close();
    }
  });

  it('rate limits POST attempts per IP across different usernames', async () => {
    const router = createPlayerLinksRouter({ windowMs: 60_000, ipMax: 2, userMax: 100 });
    const small = await listen(appWith(router));
    try {
      assert.equal((await postLink(small.base, 'ghost_one', PASSWORD)).res.status, 401);
      assert.equal((await postLink(small.base, 'ghost_two', PASSWORD)).res.status, 401);
      const blocked = await postLink(small.base, 'ghost_three', PASSWORD);
      assert.equal(blocked.res.status, 429);
      assert.deepEqual(blocked.body, { error: IP_LIMIT_MESSAGE });
    } finally {
      small.server.close();
    }
  });
});

// Make sure the exported default router is wired and usable.
describe('player link default router', () => {
  it('is an express router', () => {
    assert.isFunction(playerLinksRouter);
  });
});
