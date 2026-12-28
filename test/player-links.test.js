import './support/use-fake-database.js';
import { accountInfo } from './support/fake-database.js';

import { assert } from 'chai';
import crypto from 'crypto';
import express from 'express';
import mocha from 'mocha';
import { ObjectId } from 'mongodb';

// Imported after use-fake-database.js so they get the in-memory database.
const { createEmailAccount } = await import('../server/accounts.js');
const { generateToken } = await import('../server/authentication.js');
const { totalPP } = await import('../lib/performance-points.js');
const { default: playerLinksRouter, createPlayerLinksRouter, IP_LIMIT_MESSAGE, TOKEN_ERROR, USER_LIMIT_MESSAGE } = await import('../routes/api/player-links.js');
const { default: playerLinkRouter } = await import('../routes/auth/player-link.js');
const { tossupStars, bonusStars } = await import('../database/account-info/collections.js');
const { tossups, bonuses } = await import('../database/sciencebowlreader/collections.js');
const { tournaments, tournamentAttempts, tournamentMatches, tournamentRoster } = await import('../database/tournaments/collections.js');
const { ACTIVITY_CAPS, ACTIVITY_MAX_BYTES } = await import('../database/account-info/player-activity.js');
const { default: recordTossupRouter } = await import('../routes/auth/question-stats/record-tossup.js');
const { default: presenceRouter } = await import('../routes/auth/question-stats/presence.js');
const {
  touchPlayerPresence, resetPresenceThrottle, PRESENCE_THROTTLE_MS, PRESENCE_ACTIVE_MS
} = await import('../database/account-info/presence.js');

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

async function getActivity (base, token) {
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  const res = await fetch(`${base}/api/player-links/activity`, { headers });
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
    resetPresenceThrottle();
    await users.deleteMany({});
    await tossupData.deleteMany({});
    await tossupStars.deleteMany({});
    await bonusStars.deleteMany({});
    await tossups.deleteMany({});
    await bonuses.deleteMany({});
    await tournaments.deleteMany({});
    await tournamentAttempts.deleteMany({});
    await tournamentMatches.deleteMany({});
    await tournamentRoster.deleteMany({});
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
      'accuracy', 'activeMode', 'categoryPp', 'correct', 'displayName', 'lastPlayedAt', 'lastSeenAt', 'pp', 'questionsAnswered', 'username'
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
    assert.isNull(body.lastSeenAt);
    assert.isNull(body.activeMode);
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
    assert.isNull(empty.body.lastSeenAt);
    assert.isNull(empty.body.activeMode);
  });

  it('returns activity with totals, difficulty, stars, misses and sessions using only the linked player data', async () => {
    const user = await makeUser('henry', 'Henry Reader');
    const other = await makeUser('ivy', 'Ivy Other');

    const tossup1 = { _id: new ObjectId(), question: '<em>Ignored</em>', question_sanitized: 'Tossup one?', answer_sanitized: 'One', category: 'Biology', set: { name: 'Set A' }, packet: { name: 'ROUND ONE', number: 1 } };
    const tossup2 = { _id: new ObjectId(), question: '<em>Two</em>?', answer: 'Two', category: 'Chemistry', set: { name: 'Set A' }, packet: { name: 'ROUND TWO', number: 2 } };
    const tossup3 = { _id: new ObjectId(), question: 'Tossup three?', question_sanitized: 'Tossup three?', answer_sanitized: 'Three', category: 'Physics', set: { name: 'Set B' }, packet: { name: 'Packet 2', number: 2 } };
    const tossup4 = { _id: new ObjectId(), question_sanitized: 'Tossup four?', answer_sanitized: 'Four', category: 'Mathematics', set: { name: 'Set B' }, packet: { name: 'SEMIFINALS', number: 4 } };
    const otherTossup = { _id: new ObjectId(), question_sanitized: 'Other secret question?', answer_sanitized: 'Other secret answer', category: 'Energy', set: { name: 'Other Set' }, packet: { name: 'ROUND ONE', number: 1 } };
    const bonus1 = { _id: new ObjectId(), leadin: 'Lead in', parts_sanitized: ['Part one', 'Part two'], answers_sanitized: ['Ans one', 'Ans two'], category: 'Physics', set: { name: 'Set A' }, packet: { name: 'ROUND THREE', number: 3 } };
    const otherBonus = { _id: new ObjectId(), leadin: 'Other bonus leadin', parts_sanitized: ['Other bonus part'], answers_sanitized: ['Other bonus answer'], category: 'Energy', set: { name: 'Other Set' }, packet: { name: 'ROUND ONE', number: 1 } };
    for (const doc of [tossup1, tossup2, tossup3, tossup4, otherTossup]) await tossups.insertOne(doc);
    for (const doc of [bonus1, otherBonus]) await bonuses.insertOne(doc);

    await tossupData.insertOne({ user_id: user._id, tossup_id: tossup1._id, pp: 100, difficulty: 2, category: 'Biology', isCorrect: true, pointValue: 4, multiplayer: false, setName: 'Set A', packetName: 'ROUND ONE', questionText: 'Tossup one?', answerText: 'One', recordedAt: new Date('2026-03-01T10:00:00Z') });
    await tossupData.insertOne({ user_id: user._id, tossup_id: tossup2._id, pp: 0, difficulty: 5, category: 'Chemistry', isCorrect: false, pointValue: 0, multiplayer: false, setName: 'Set A', packetName: 'ROUND TWO', givenAnswer: 'wrong solo', buzzpointIndex: 12, recordedAt: new Date('2026-03-01T10:10:00Z') });
    await tossupData.insertOne({ user_id: user._id, tossup_id: tossup3._id, pp: 50, difficulty: 8, category: 'Physics', isCorrect: true, pointValue: 4, multiplayer: true, setName: 'Set B', packetName: 'Packet 2', recordedAt: new Date('2026-03-01T12:00:00Z') });
    await tossupData.insertOne({ user_id: user._id, tossup_id: tossup4._id, pp: 0, difficulty: 5, category: 'Mathematics', isCorrect: false, pointValue: 0, multiplayer: true, setName: 'Set B', packetName: 'SEMIFINALS', givenAnswer: 'bad room', buzzpointIndex: 30, recordedAt: new Date('2026-03-01T12:05:00Z') });
    await tossupData.insertOne({ user_id: other._id, tossup_id: otherTossup._id, pp: 10, difficulty: 5, category: 'Energy', isCorrect: false, pointValue: 0, multiplayer: false, setName: 'Other Set', packetName: 'ROUND ONE', questionText: 'Other secret question?', answerText: 'Other secret answer', givenAnswer: 'other secret wrong', recordedAt: new Date('2026-03-04T12:00:00Z') });

    const starredAtSeconds = seconds => new Date(seconds * 1000).toISOString();
    await tossupStars.insertOne({ user_id: user._id, tossup_id: tossup1._id, _id: ObjectId.createFromTime(1700000100) });
    await tossupStars.insertOne({ user_id: user._id, tossup_id: tossup2._id, _id: ObjectId.createFromTime(1700000200) });
    await tossupStars.insertOne({ user_id: other._id, tossup_id: otherTossup._id, _id: ObjectId.createFromTime(1700000300) });
    await bonusStars.insertOne({ user_id: user._id, bonus_id: bonus1._id, _id: ObjectId.createFromTime(1700000150) });
    await bonusStars.insertOne({ user_id: other._id, bonus_id: otherBonus._id, _id: ObjectId.createFromTime(1700000300) });

    const tournamentId = new ObjectId();
    const teamId = new ObjectId();
    const otherTeamId = new ObjectId();
    const rosterId = new ObjectId();
    const opponentRosterId = new ObjectId();
    await tournaments.insertOne({ _id: tournamentId, name: 'Spring Invitational', rounds: [{ id: 'r1', name: 'Round 1', setName: 'Tourney Set', packetNumber: 1 }] });
    await tournamentAttempts.insertOne({ tournamentId, roundId: 'r1', username: 'henry', status: 'finished', startedAt: new Date('2026-03-02T15:00:00Z'), finishedAt: new Date('2026-03-02T15:20:00Z'), score: 15, questions: [{ result: 'correct' }, { result: 'incorrect' }, { result: 'no-buzz' }, { started: true }] });
    await tournamentAttempts.insertOne({ tournamentId, roundId: 'r1', username: 'ivy', status: 'finished', startedAt: new Date('2026-03-02T16:00:00Z'), finishedAt: new Date('2026-03-02T16:20:00Z'), score: 999, questions: [{ result: 'correct' }] });
    await tournamentRoster.insertOne({ _id: rosterId, tournamentId, teamId, username: 'henry', name: 'Henry Reader' });
    await tournamentRoster.insertOne({ _id: opponentRosterId, tournamentId, teamId: otherTeamId, username: 'ivy', name: 'Ivy Other' });
    await tournamentMatches.insertOne({
      tournamentId,
      roundId: 'r1',
      teams: [{ teamId }, { teamId: otherTeamId }],
      status: 'finished',
      startedAt: new Date('2026-03-03T16:00:00Z'),
      finishedAt: new Date('2026-03-03T16:30:00Z'),
      scores: { [String(teamId)]: 25, [String(otherTeamId)]: 0 },
      questions: [
        {
          tossupId: 't1',
          points: 10,
          buzzes: [
            { teamId: String(teamId), rosterId, name: 'Henry Reader', givenAnswer: 'right', result: 'correct' },
            { teamId: String(otherTeamId), rosterId: opponentRosterId, name: 'Ivy Other', givenAnswer: 'wrong', result: 'incorrect' }
          ],
          boni: [
            { rosterId, name: 'Henry Reader', result: 'correct', points: 5 },
            { rosterId: opponentRosterId, name: 'Ivy Other', result: 'incorrect', points: 0 }
          ]
        },
        { tossupId: 't2', points: 10, buzzes: [{ teamId: String(teamId), rosterId, name: 'Henry Reader', givenAnswer: 'bad', result: 'incorrect' }], boni: [] },
        { tossupId: 't3', points: 10, buzzes: [{ teamId: String(otherTeamId), rosterId: opponentRosterId, name: 'Ivy Other', givenAnswer: 'right', result: 'correct' }], boni: [] }
      ]
    });

    const link = await postLink(base, 'henry', PASSWORD);
    const stats = await getStats(base, link.body.token);
    const { res, body } = await getActivity(base, link.body.token);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.deepEqual(Object.keys(body).sort(), [
      'accuracy', 'activeMode', 'byDifficulty', 'categoryPp', 'correct', 'displayName', 'lastPlayedAt', 'lastSeenAt', 'misses',
      'pp', 'questionsAnswered', 'sessions', 'stars', 'textShortened', 'username'
    ]);
    for (const key of ['username', 'displayName', 'pp', 'categoryPp', 'questionsAnswered', 'correct', 'accuracy', 'lastPlayedAt', 'lastSeenAt', 'activeMode']) {
      assert.deepEqual(body[key], stats.body[key], `activity ${key} must match /stats`);
    }
    assert.equal(body.username, 'henry');
    assert.equal(body.displayName, 'Henry Reader');
    assert.equal(body.questionsAnswered, 4);
    assert.equal(body.correct, 2);
    assert.equal(body.accuracy, 0.5);
    assert.equal(body.pp, totalPP([100, 50], 2));
    assert.equal(body.lastPlayedAt, '2026-03-01T12:05:00.000Z');
    assert.isNull(body.lastSeenAt);
    assert.isNull(body.activeMode);
    assert.isFalse(body.textShortened);

    assert.deepEqual(body.byDifficulty, {
      'High School': { answered: 2, correct: 0 },
      'Middle School': { answered: 1, correct: 1 },
      College: { answered: 1, correct: 1 }
    });

    assert.deepEqual(Object.keys(body.stars).sort(), ['bonuses', 'tossups']);
    assert.equal(body.stars.tossups.length, 2);
    assert.deepEqual(Object.keys(body.stars.tossups[0]).sort(), ['answerText', 'category', 'id', 'questionText', 'round', 'setName', 'starredAt']);
    assert.deepEqual(body.stars.tossups[0], {
      id: String(tossup2._id),
      questionText: 'Two?',
      answerText: 'Two',
      category: 'Chemistry',
      setName: 'Set A',
      round: 'Round 2',
      starredAt: starredAtSeconds(1700000200)
    });
    assert.equal(body.stars.tossups[1].id, String(tossup1._id));
    assert.equal(body.stars.tossups[1].round, 'Round 1');
    assert.equal(body.stars.tossups[1].starredAt, starredAtSeconds(1700000100));
    assert.deepEqual(body.stars.bonuses, [{
      id: String(bonus1._id),
      questionText: 'Lead in (1) Part one (2) Part two',
      answerText: '(1) Ans one (2) Ans two',
      category: 'Physics',
      setName: 'Set A',
      round: 'Round 3',
      starredAt: starredAtSeconds(1700000150)
    }]);

    assert.equal(body.misses.length, 2);
    assert.deepEqual(Object.keys(body.misses[0]).sort(), ['answerText', 'answeredAt', 'buzzpointIndex', 'category', 'difficulty', 'difficultyLabel', 'givenAnswer', 'id', 'mode', 'multiplayer', 'packetName', 'questionText', 'round', 'setName']);
    assert.deepEqual(body.misses[0], {
      id: String(tossup4._id),
      questionText: 'Tossup four?',
      answerText: 'Four',
      givenAnswer: 'bad room',
      category: 'Mathematics',
      setName: 'Set B',
      packetName: 'SEMIFINALS',
      round: 'Semifinals',
      difficulty: 5,
      difficultyLabel: 'High School',
      buzzpointIndex: 30,
      answeredAt: '2026-03-01T12:05:00.000Z',
      multiplayer: true,
      mode: 'room'
    });
    assert.deepEqual(body.misses[1], {
      id: String(tossup2._id),
      questionText: 'Two?',
      answerText: 'Two',
      givenAnswer: 'wrong solo',
      category: 'Chemistry',
      setName: 'Set A',
      packetName: 'ROUND TWO',
      round: 'Round 2',
      difficulty: 5,
      difficultyLabel: 'High School',
      buzzpointIndex: 12,
      answeredAt: '2026-03-01T10:10:00.000Z',
      multiplayer: false,
      mode: 'solo'
    });

    assert.equal(body.sessions.length, 4);
    assert.deepEqual(Object.keys(body.sessions[0]).sort(), ['correct', 'endedAt', 'format', 'mode', 'ppGained', 'questionsAnswered', 'round', 'roundId', 'score', 'setName', 'startedAt', 'status', 'tournamentName']);
    assert.deepEqual(body.sessions[0], {
      mode: 'tournament',
      format: 'team',
      startedAt: '2026-03-03T16:00:00.000Z',
      endedAt: '2026-03-03T16:30:00.000Z',
      questionsAnswered: 2,
      correct: 1,
      ppGained: 0,
      score: 15,
      setName: 'Tourney Set',
      round: 'Round 1',
      roundId: 'r1',
      tournamentName: 'Spring Invitational',
      status: 'finished'
    });
    assert.deepEqual(body.sessions[1], {
      mode: 'tournament',
      format: 'individual',
      startedAt: '2026-03-02T15:00:00.000Z',
      endedAt: '2026-03-02T15:20:00.000Z',
      questionsAnswered: 3,
      correct: 1,
      ppGained: 0,
      score: 15,
      setName: 'Tourney Set',
      round: 'Round 1',
      roundId: 'r1',
      tournamentName: 'Spring Invitational',
      status: 'finished'
    });
    assert.deepEqual(body.sessions[2], {
      mode: 'room',
      format: null,
      startedAt: '2026-03-01T12:00:00.000Z',
      endedAt: '2026-03-01T12:05:00.000Z',
      questionsAnswered: 2,
      correct: 1,
      ppGained: 50,
      score: 4,
      setName: 'Set B',
      round: null,
      roundId: null,
      tournamentName: null,
      status: null
    });
    assert.deepEqual(body.sessions[3], {
      mode: 'solo',
      format: null,
      startedAt: '2026-03-01T10:00:00.000Z',
      endedAt: '2026-03-01T10:10:00.000Z',
      questionsAnswered: 2,
      correct: 1,
      ppGained: 100,
      score: 4,
      setName: 'Set A',
      round: null,
      roundId: null,
      tournamentName: null,
      status: null
    });

    const serialized = JSON.stringify(body);
    assert.notInclude(serialized, String(otherTossup._id));
    assert.notInclude(serialized, String(otherBonus._id));
    assert.notInclude(serialized, 'Other secret');
    assert.notInclude(serialized, 'Ivy');
    assert.notInclude(serialized, 'ivy');
    assert.notInclude(serialized, '999');
    assert.notInclude(serialized, hashOf(link.body.token));
    assert.notInclude(serialized, PASSWORD);
  });

  it('records solo and room wrong answers as misses with full study data, and leaves correct plays out', async () => {
    await makeUser('miss_user', 'Miss Tester');
    const link = await postLink(base, 'miss_user', PASSWORD);
    const tossup1 = { _id: new ObjectId(), question: '<em>What is the first organ?</em>', question_sanitized: 'What is the first organ?', answer: '<em>One raw</em>', answer_sanitized: 'One official', category: 'Biology', difficulty: 2, set: { name: 'Miss Set' }, packet: { name: 'ROUND ONE', number: 1 } };
    const tossup2 = { _id: new ObjectId(), question: '<em>What is the second element?</em>', question_sanitized: 'What is the second element?', answer: '<em>Two raw</em>', answer_sanitized: 'Two official', category: 'Chemistry', difficulty: 5, set: { name: 'Miss Set' }, packet: { name: 'ROUND TWO', number: 2 } };
    const tossup3 = { _id: new ObjectId(), question: 'Which planet is called the Red Planet?', question_sanitized: 'Which planet is called the Red Planet?', answer: 'Mars', answer_sanitized: 'Mars', category: 'Physics', difficulty: 8, set: { name: 'Miss Set' }, packet: { name: 'SEMIFINALS', number: 4 } };
    const tossup4 = { _id: new ObjectId(), question: 'What is the correct answer?', question_sanitized: 'What is the correct answer?', answer: 'Right', answer_sanitized: 'Right', category: 'Mathematics', difficulty: 5, set: { name: 'Miss Set' }, packet: { name: 'ROUND ONE', number: 1 } };
    for (const doc of [tossup1, tossup2, tossup3, tossup4]) await tossups.insertOne(doc);

    const playServer = await listen(appWith(
      recordTossupRouter,
      '/auth/question-stats/record-tossup',
      { username: 'miss_user', token: generateToken('miss_user') }
    ));
    const postPlay = async body => {
      const res = await fetch(`${playServer.base}/auth/question-stats/record-tossup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      assert.equal(res.status, 200);
    };
    const waitTick = () => new Promise(resolve => setTimeout(resolve, 8));
    try {
      await postPlay({ tossup: { _id: String(tossup1._id) }, isCorrect: false, pointValue: 0, celerity: 0.4, multiplayer: false, buzzpointIndex: 4, givenAnswer: 'wrong solo' });
      await waitTick();
      await postPlay({ tossup: { _id: String(tossup2._id) }, isCorrect: false, pointValue: 0, celerity: 0.5, multiplayer: true, buzzpointIndex: 9, givenAnswer: 'wrong room' });
      await waitTick();
      // Solo lockout timeout: no buzz and no typed answer.
      await postPlay({ tossup: { _id: String(tossup3._id) }, isCorrect: false, pointValue: 0, celerity: 0.9, multiplayer: false, buzzpointIndex: -1, givenAnswer: '' });
      await waitTick();
      await postPlay({ tossup: { _id: String(tossup4._id) }, isCorrect: true, pointValue: 4, celerity: 1, multiplayer: false, buzzpointIndex: 5, givenAnswer: 'Right' });

      const { res, body } = await getActivity(base, link.body.token);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.equal(body.misses.length, 3);
      assert.equal(body.correct, 1);
      assert.equal(body.misses.some(miss => miss.id === String(tossup4._id)), false);
      assert.deepEqual(body.misses.map(miss => miss.id), [String(tossup3._id), String(tossup2._id), String(tossup1._id)]);
      for (let i = 1; i < body.misses.length; i++) {
        assert.isAtLeast(new Date(body.misses[i - 1].answeredAt).getTime(), new Date(body.misses[i].answeredAt).getTime());
      }
      assert.deepEqual(body.misses[0], {
        id: String(tossup3._id),
        questionText: 'Which planet is called the Red Planet?',
        answerText: 'Mars',
        givenAnswer: null,
        category: 'Physics',
        setName: 'Miss Set',
        packetName: 'SEMIFINALS',
        round: 'Semifinals',
        difficulty: 8,
        difficultyLabel: 'College',
        buzzpointIndex: null,
        answeredAt: body.misses[0].answeredAt,
        multiplayer: false,
        mode: 'solo'
      });
      assert.isNotNull(body.misses[0].answeredAt);
      assert.deepEqual(body.misses[1], {
        id: String(tossup2._id),
        questionText: 'What is the second element?',
        answerText: 'Two official',
        givenAnswer: 'wrong room',
        category: 'Chemistry',
        setName: 'Miss Set',
        packetName: 'ROUND TWO',
        round: 'Round 2',
        difficulty: 5,
        difficultyLabel: 'High School',
        buzzpointIndex: 9,
        answeredAt: body.misses[1].answeredAt,
        multiplayer: true,
        mode: 'room'
      });
      assert.deepEqual(body.misses[2], {
        id: String(tossup1._id),
        questionText: 'What is the first organ?',
        answerText: 'One official',
        givenAnswer: 'wrong solo',
        category: 'Biology',
        setName: 'Miss Set',
        packetName: 'ROUND ONE',
        round: 'Round 1',
        difficulty: 2,
        difficultyLabel: 'Middle School',
        buzzpointIndex: 4,
        answeredAt: body.misses[2].answeredAt,
        multiplayer: false,
        mode: 'solo'
      });
      assert.notInclude(JSON.stringify(body.misses), '<em>');
    } finally {
      playServer.server.close();
    }
  });

  it('returns an empty misses list for a correct-only player', async () => {
    await makeUser('correct_only', 'Correct Only');
    const link = await postLink(base, 'correct_only', PASSWORD);
    const tossup = { _id: new ObjectId(), question: 'Right?', question_sanitized: 'Right?', answer: 'Right', answer_sanitized: 'Right', category: 'Biology', difficulty: 5, set: { name: 'Correct Set' }, packet: { name: 'ROUND ONE', number: 1 } };
    await tossups.insertOne(tossup);
    const playServer = await listen(appWith(
      recordTossupRouter,
      '/auth/question-stats/record-tossup',
      { username: 'correct_only', token: generateToken('correct_only') }
    ));
    try {
      const played = await fetch(`${playServer.base}/auth/question-stats/record-tossup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tossup: { _id: String(tossup._id) }, isCorrect: true, pointValue: 4, celerity: 1, multiplayer: false, buzzpointIndex: 4, givenAnswer: 'Right' })
      });
      assert.equal(played.status, 200);
      const { res, body } = await getActivity(base, link.body.token);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.isArray(body.misses);
      assert.deepEqual(body.misses, []);
      assert.equal(body.correct, 1);
      assert.equal(body.questionsAnswered, 1);
      assert.isFalse(body.textShortened);
    } finally {
      playServer.server.close();
    }
  });

  it('rejects missing or bad activity tokens and disabled or banned linked players', async () => {
    await makeUser('activity_user');
    const link = await postLink(base, 'activity_user', PASSWORD);
    for (const token of [null, 'not-a-real-token']) {
      const { res, body } = await getActivity(base, token);
      assert.equal(res.status, 401);
      assert.deepEqual(body, { error: TOKEN_ERROR });
    }
    await users.updateOne({ username: 'activity_user' }, { $set: { deactivatedAt: new Date() } });
    const disabled = await getActivity(base, link.body.token);
    assert.equal(disabled.res.status, 401);
    assert.deepEqual(disabled.body, { error: TOKEN_ERROR });

    await makeUser('banned_activity_user');
    const bannedLink = await postLink(base, 'banned_activity_user', PASSWORD);
    await users.updateOne({ username: 'banned_activity_user' }, { $set: { ban: { scope: 'account' } } });
    const banned = await getActivity(base, bannedLink.body.token);
    assert.equal(banned.res.status, 401);
    assert.deepEqual(banned.body, { error: TOKEN_ERROR });
  });

  it('caps stars, misses and sessions newest first', async () => {
    const user = await makeUser('capped');
    const link = await postLink(base, 'capped', PASSWORD);
    const baseSeconds = 1700000000;
    const tossupIds = [];
    const bonusIds = [];
    for (let i = 0; i < 205; i++) {
      const tossup = { _id: new ObjectId(), question_sanitized: `Tossup ${i}`, answer_sanitized: `Answer ${i}`, category: 'Biology', set: { name: 'Big Set' }, packet: { name: 'ROUND ONE', number: 1 } };
      await tossups.insertOne(tossup);
      tossupIds.push(tossup._id);
      await tossupStars.insertOne({ user_id: user._id, tossup_id: tossup._id, _id: ObjectId.createFromTime(baseSeconds + i) });
      const bonus = { _id: new ObjectId(), leadin: `Lead ${i}`, parts_sanitized: [`Part ${i}`], answers_sanitized: [`Ans ${i}`], category: 'Chemistry', set: { name: 'Big Set' }, packet: { name: 'ROUND ONE', number: 1 } };
      await bonuses.insertOne(bonus);
      bonusIds.push(bonus._id);
      await bonusStars.insertOne({ user_id: user._id, bonus_id: bonus._id, _id: ObjectId.createFromTime(baseSeconds + i) });
    }

    const missBaseMs = Date.UTC(2026, 2, 1);
    for (let i = 0; i < 105; i++) {
      await tossupData.insertOne({
        user_id: user._id,
        tossup_id: new ObjectId(),
        isCorrect: false,
        pp: 0,
        pointValue: 0,
        difficulty: 5,
        category: 'Biology',
        questionText: `Miss ${i}`,
        answerText: `Miss answer ${i}`,
        recordedAt: new Date(missBaseMs + i * 60 * 1000)
      });
    }

    const sessionBaseMs = Date.UTC(2027, 0, 1);
    for (let i = 0; i < 35; i++) {
      await tossupData.insertOne({
        user_id: user._id,
        tossup_id: new ObjectId(),
        isCorrect: true,
        pp: 10,
        pointValue: 4,
        difficulty: 5,
        category: 'Biology',
        recordedAt: new Date(sessionBaseMs + i * 60 * 60 * 1000)
      });
    }

    const { res, body } = await getActivity(base, link.body.token);
    assert.equal(res.status, 200);
    assert.isFalse(body.textShortened);
    assert.equal(body.stars.tossups.length, ACTIVITY_CAPS.tossupStars);
    assert.equal(body.stars.tossups[0].id, String(tossupIds[204]));
    assert.equal(body.stars.tossups[0].starredAt, new Date((baseSeconds + 204) * 1000).toISOString());
    assert.equal(body.stars.tossups[199].id, String(tossupIds[5]));
    assert.equal(body.stars.bonuses.length, ACTIVITY_CAPS.bonusStars);
    assert.equal(body.stars.bonuses[0].id, String(bonusIds[204]));
    assert.equal(body.stars.bonuses[199].id, String(bonusIds[5]));

    assert.equal(body.misses.length, ACTIVITY_CAPS.misses);
    assert.equal(body.misses[0].questionText, 'Miss 104');
    assert.equal(body.misses[0].answeredAt, new Date(missBaseMs + 104 * 60 * 1000).toISOString());
    assert.equal(body.misses[99].questionText, 'Miss 5');

    assert.equal(body.sessions.length, ACTIVITY_CAPS.sessions);
    assert.equal(body.sessions[0].startedAt, new Date(sessionBaseMs + 34 * 60 * 60 * 1000).toISOString());
    assert.equal(body.sessions[29].startedAt, new Date(sessionBaseMs + 5 * 60 * 60 * 1000).toISOString());
    assert.equal(body.sessions[0].mode, 'solo');
    assert.equal(body.sessions[0].questionsAnswered, 1);
  });

  it('returns empty lists and zero difficulty counts for a player with no activity', async () => {
    await makeUser('empty_activity', 'Empty Reader');
    const link = await postLink(base, 'empty_activity', PASSWORD);
    const { res, body } = await getActivity(base, link.body.token);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(body.username, 'empty_activity');
    assert.equal(body.displayName, 'Empty Reader');
    assert.equal(body.pp, 0);
    assert.equal(body.questionsAnswered, 0);
    assert.equal(body.correct, 0);
    assert.equal(body.accuracy, 0);
    assert.isNull(body.lastPlayedAt);
    assert.isNull(body.lastSeenAt);
    assert.isNull(body.activeMode);
    assert.deepEqual(body.byDifficulty, {
      'High School': { answered: 0, correct: 0 },
      'Middle School': { answered: 0, correct: 0 },
      College: { answered: 0, correct: 0 }
    });
    assert.deepEqual(body.stars, { tossups: [], bonuses: [] });
    assert.deepEqual(body.misses, []);
    assert.deepEqual(body.sessions, []);
    assert.isFalse(body.textShortened);
  });

  it('shortens older question text and flags textShortened when the response is too large', async () => {
    const user = await makeUser('long_text');
    const link = await postLink(base, 'long_text', PASSWORD);
    const baseSeconds = 1700001000;
    const longQuestion = 'Q'.repeat(35000);
    const longAnswer = 'A'.repeat(35000);
    const ids = [];
    for (let i = 0; i < 10; i++) {
      const tossup = { _id: new ObjectId(), question_sanitized: `${longQuestion}${i}`, answer_sanitized: `${longAnswer}${i}`, category: 'Biology', set: { name: 'Long Set' }, packet: { name: 'ROUND ONE', number: 1 } };
      await tossups.insertOne(tossup);
      ids.push(tossup._id);
      await tossupStars.insertOne({ user_id: user._id, tossup_id: tossup._id, _id: ObjectId.createFromTime(baseSeconds + i) });
    }

    const { res, body } = await getActivity(base, link.body.token);
    assert.equal(res.status, 200);
    assert.isTrue(body.textShortened);
    assert.isAtMost(Buffer.byteLength(JSON.stringify(body), 'utf8'), ACTIVITY_MAX_BYTES);
    assert.equal(body.stars.tossups.length, 10);
    assert.equal(body.stars.tossups[0].id, String(ids[9]));
    assert.equal(body.stars.tossups[0].questionText, `${longQuestion}9`);
    assert.equal(body.stars.tossups[0].answerText, `${longAnswer}9`);
    const oldest = body.stars.tossups[9];
    assert.equal(oldest.id, String(ids[0]));
    assert.isBelow(oldest.questionText.length, 300);
    assert.isTrue(oldest.questionText.endsWith('…'));
    assert.isBelow(oldest.answerText.length, 300);
    assert.isTrue(oldest.answerText.endsWith('…'));
  });

  it('records lastSeenAt after a play action and throttles presence writes to once every 30 seconds', async () => {
    await makeUser('presence_user', 'Presence Tester');
    const link = await postLink(base, 'presence_user', PASSWORD);
    const tossup = {
      _id: new ObjectId(),
      question: 'What is two plus two?',
      question_sanitized: 'What is two plus two?',
      answer: 'four',
      answer_sanitized: 'four',
      category: 'Mathematics',
      difficulty: 5,
      set: { name: 'Presence Set' },
      packet: { name: 'ROUND ONE', number: 1 }
    };
    await tossups.insertOne(tossup);
    const playServer = await listen(appWith(
      recordTossupRouter,
      '/auth/question-stats/record-tossup',
      { username: 'presence_user', token: generateToken('presence_user') }
    ));
    try {
      const before = await getStats(base, link.body.token);
      assert.isNull(before.body.lastSeenAt);
      assert.isNull(before.body.activeMode);

      const postPlay = () => fetch(`${playServer.base}/auth/question-stats/record-tossup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tossup: { _id: String(tossup._id) },
          isCorrect: true,
          pointValue: 4,
          celerity: 1,
          multiplayer: false,
          buzzpointIndex: 0,
          givenAnswer: 'four'
        })
      });

      assert.equal((await postPlay()).status, 200);
      const first = await users.findOne({ username: 'presence_user' });
      assert.instanceOf(first.lastSeenAt, Date);
      assert.equal(first.activeMode, 'solo');
      const firstSeenMs = first.lastSeenAt.getTime();
      const afterPlay = await getStats(base, link.body.token);
      assert.equal(afterPlay.body.lastSeenAt, first.lastSeenAt.toISOString());
      assert.equal(afterPlay.body.activeMode, 'solo');

      // A second play action inside 30 seconds keeps the first timestamp.
      await new Promise(resolve => setTimeout(resolve, 20));
      assert.equal((await postPlay()).status, 200);
      const throttled = await users.findOne({ username: 'presence_user' });
      assert.equal(throttled.lastSeenAt.getTime(), firstSeenMs);
      assert.equal((await getStats(base, link.body.token)).body.lastSeenAt, first.lastSeenAt.toISOString());

      // After the 30-second window a later action writes the new time and mode.
      const later = new Date(firstSeenMs + PRESENCE_THROTTLE_MS + 1000);
      assert.isTrue(await touchPlayerPresence('presence_user', 'room', later));
      const updated = await users.findOne({ username: 'presence_user' });
      assert.equal(updated.lastSeenAt.getTime(), later.getTime());
      assert.equal(updated.activeMode, 'room');
      const statsAfter = await getStats(base, link.body.token);
      const activityAfter = await getActivity(base, link.body.token);
      assert.equal(statsAfter.body.lastSeenAt, later.toISOString());
      assert.equal(statsAfter.body.activeMode, 'room');
      assert.equal(activityAfter.body.lastSeenAt, statsAfter.body.lastSeenAt);
      assert.equal(activityAfter.body.activeMode, statsAfter.body.activeMode);
    } finally {
      playServer.server.close();
    }
  });

  it('sets activeMode from the latest mode and clears it after ten minutes', async () => {
    await makeUser('mode_user');
    await makeUser('quiet_user');
    const link = await postLink(base, 'mode_user', PASSWORD);
    const quietLink = await postLink(base, 'quiet_user', PASSWORD);

    const t0 = new Date(Date.now() - 60_000);
    assert.isTrue(await touchPlayerPresence('mode_user', 'solo', t0));
    let stats = await getStats(base, link.body.token);
    let activity = await getActivity(base, link.body.token);
    assert.equal(stats.body.lastSeenAt, t0.toISOString());
    assert.equal(stats.body.activeMode, 'solo');
    assert.equal(activity.body.lastSeenAt, stats.body.lastSeenAt);
    assert.equal(activity.body.activeMode, 'solo');

    const t1 = new Date(t0.getTime() + PRESENCE_THROTTLE_MS + 1000);
    assert.isTrue(await touchPlayerPresence('mode_user', 'room', t1));
    stats = await getStats(base, link.body.token);
    activity = await getActivity(base, link.body.token);
    assert.equal(stats.body.activeMode, 'room');
    assert.equal(activity.body.activeMode, 'room');

    await users.updateOne({ username: 'mode_user' }, { $set: { lastSeenAt: new Date(Date.now() - 9 * 60 * 1000), activeMode: 'tournament' } });
    stats = await getStats(base, link.body.token);
    activity = await getActivity(base, link.body.token);
    assert.equal(stats.body.activeMode, 'tournament');
    assert.equal(activity.body.activeMode, 'tournament');

    const old = new Date(Date.now() - PRESENCE_ACTIVE_MS - 60_000);
    await users.updateOne({ username: 'mode_user' }, { $set: { lastSeenAt: old } });
    stats = await getStats(base, link.body.token);
    activity = await getActivity(base, link.body.token);
    assert.equal(stats.body.lastSeenAt, old.toISOString());
    assert.isNull(stats.body.activeMode);
    assert.equal(activity.body.lastSeenAt, old.toISOString());
    assert.isNull(activity.body.activeMode);

    const quietStats = await getStats(base, quietLink.body.token);
    const quietActivity = await getActivity(base, quietLink.body.token);
    assert.isNull(quietStats.body.lastSeenAt);
    assert.isNull(quietStats.body.activeMode);
    assert.isNull(quietActivity.body.lastSeenAt);
    assert.isNull(quietActivity.body.activeMode);
    assert.notInclude(JSON.stringify(quietStats.body), 'mode_user');
    assert.notInclude(JSON.stringify(quietActivity.body), 'mode_user');
  });

  it('does not change stats, PP or question data when presence is written', async () => {
    const user = await makeUser('stats_unchanged');
    await makeUser('other_stats_unchanged');
    const link = await postLink(base, 'stats_unchanged', PASSWORD);
    await tossupData.insertOne({
      user_id: user._id,
      tossup_id: new ObjectId(),
      pp: 75,
      category: 'Biology',
      difficulty: 5,
      isCorrect: true,
      pointValue: 4,
      multiplayer: false,
      setName: 'Set A',
      packetName: 'ROUND ONE',
      questionText: 'Q?',
      answerText: 'A',
      recordedAt: new Date('2026-04-01T10:00:00Z')
    });

    const rowsBefore = await tossupData.find({ user_id: user._id }).toArray();
    const userBefore = await users.findOne({ username: 'stats_unchanged' });
    const otherBefore = await users.findOne({ username: 'other_stats_unchanged' });
    const statsBefore = await getStats(base, link.body.token);
    const activityBefore = await getActivity(base, link.body.token);

    assert.isTrue(await touchPlayerPresence('stats_unchanged', 'room'));

    const rowsAfter = await tossupData.find({ user_id: user._id }).toArray();
    assert.deepEqual(rowsAfter, rowsBefore);
    const userAfter = await users.findOne({ username: 'stats_unchanged' });
    const otherAfter = await users.findOne({ username: 'other_stats_unchanged' });
    assert.deepEqual(otherAfter, otherBefore);
    const beforeRest = { ...userBefore };
    const afterRest = { ...userAfter };
    delete beforeRest.lastSeenAt;
    delete beforeRest.activeMode;
    delete afterRest.lastSeenAt;
    delete afterRest.activeMode;
    assert.deepEqual(afterRest, beforeRest);
    assert.instanceOf(userAfter.lastSeenAt, Date);
    assert.equal(userAfter.activeMode, 'room');

    const statsAfter = await getStats(base, link.body.token);
    const activityAfter = await getActivity(base, link.body.token);
    for (const key of ['pp', 'categoryPp', 'questionsAnswered', 'correct', 'accuracy', 'lastPlayedAt', 'byDifficulty', 'stars', 'misses', 'sessions']) {
      assert.deepEqual(statsAfter.body[key], statsBefore.body[key], `stats ${key} must not change`);
      assert.deepEqual(activityAfter.body[key], activityBefore.body[key], `activity ${key} must not change`);
    }
    assert.equal(statsAfter.body.lastSeenAt, userAfter.lastSeenAt.toISOString());
    assert.equal(statsAfter.body.activeMode, 'room');
    assert.equal(activityAfter.body.lastSeenAt, statsAfter.body.lastSeenAt);
    assert.equal(activityAfter.body.activeMode, statsAfter.body.activeMode);
  });

  it('accepts solo presence events only from the signed-in player session', async () => {
    await makeUser('solo_event');
    const link = await postLink(base, 'solo_event', PASSWORD);
    const signedIn = await listen(appWith(
      presenceRouter,
      '/auth/question-stats/presence',
      { username: 'solo_event', token: generateToken('solo_event') }
    ));
    const guest = await listen(appWith(presenceRouter, '/auth/question-stats/presence', {}));
    try {
      const ok = await fetch(`${signedIn.base}/auth/question-stats/presence`, { method: 'POST' });
      assert.equal(ok.status, 204);
      const stats = await getStats(base, link.body.token);
      assert.isNotNull(stats.body.lastSeenAt);
      assert.equal(stats.body.activeMode, 'solo');

      const denied = await fetch(`${guest.base}/auth/question-stats/presence`, { method: 'POST' });
      assert.equal(denied.status, 401);
      assert.equal((await getStats(base, link.body.token)).body.activeMode, 'solo');
      const missing = await fetch(`${base}/auth/question-stats/presence`, { method: 'POST' });
      assert.equal(missing.status, 404);
    } finally {
      signedIn.server.close();
      guest.server.close();
    }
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
