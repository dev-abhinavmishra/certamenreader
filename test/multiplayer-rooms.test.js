import './support/use-fake-database.js';

import { assert } from 'chai';
import express from 'express';
import mocha from 'mocha';

const { after, before, describe, it } = mocha;

// Imported after use-fake-database.js so rooms do not connect to MongoDB.
const { createAndReturnRoom, tossupRooms } = await import('../server/multiplayer/TossupRoom.js');
const { createAndReturnTeamRoom, teamTossupRooms } = await import('../server/multiplayer/TeamTossupRoom.js');
const { default: multiplayerApiRouter } = await import('../routes/api/multiplayer.js');

const suffix = () => Math.random().toString(36).slice(2, 8);

function fakeSocket () {
  const handlers = new Map();
  return {
    readyState: 1,
    sent: [],
    closed: false,
    send (data) {
      this.sent.push(JSON.parse(data));
    },
    on (event, fn) {
      if (!handlers.has(event)) handlers.set(event, []);
      handlers.get(event).push(fn);
    },
    emit (event, ...args) {
      for (const fn of handlers.get(event) || []) fn(...args);
    },
    close () {
      if (this.closed) return;
      this.closed = true;
      this.readyState = 3;
      this.emit('close');
    },
    of (type) {
      return this.sent.filter(message => message.type === type);
    }
  };
}

async function waitFor (check, message = 'condition was not met') {
  const end = Date.now() + 3000;
  while (!check()) {
    if (Date.now() > end) throw new Error(message);
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

function testTossup () {
  return {
    _id: 'test-question',
    number: 1,
    question: 'What is two plus two?',
    question_sanitized: 'What is two plus two?',
    answer: '4',
    category: 'Mathematics',
    subcategory: 'Computation',
    questionType: 'short-answer',
    difficulty: 5,
    set: { name: 'Room Test Set', year: 2026, difficulty: 5 },
    packet: { name: 'Packet 1', number: 1 },
    packetNumber: 1,
    questionNumber: 1
  };
}

function send (socket, message) {
  socket.emit('message', JSON.stringify(message));
}

describe('Solo rooms', () => {
  let server;
  let base;

  before(async () => {
    const app = express();
    app.use('/api/multiplayer', multiplayerApiRouter);
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(() => {
    server.closeAllConnections?.();
    server.close();
  });

  async function roomList () {
    const res = await fetch(`${base}/api/multiplayer/room-list`);
    assert.equal(res.status, 200);
    return (await res.json()).roomList;
  }

  it('creates public and private rooms, joins, starts, answers, updates counts and leaves', async function () {
    this.timeout(8000);
    const id = suffix();
    const publicName = `test-solo-${id}`;
    const privateName = `test-solo-priv-${id}`;
    const a = fakeSocket();
    const b = fakeSocket();
    const room = createAndReturnRoom(publicName, false);
    const privateRoom = createAndReturnRoom(privateName, true);

    try {
      assert.isFalse(room.isPermanent);
      assert.isTrue(room.settings.public);
      assert.isFalse(privateRoom.settings.public);
      assert.strictEqual(createAndReturnRoom(publicName, true), room);

      room.connection(a, 'solo-a', 'Alice', 'alice');
      room.connection(b, 'solo-b', 'Bob', 'bob');

      let listed = await roomList();
      assert.deepInclude(listed.find(entry => entry.roomName === publicName), {
        playerCount: 2,
        onlineCount: 2,
        isPermanent: false
      });
      assert.isUndefined(listed.find(entry => entry.roomName === privateName));

      room.randomQuestionCache = [testTossup()];
      send(a, { type: 'start' });
      await waitFor(() => a.of('start').length === 1, 'start message did not arrive');
      assert.equal(a.of('start')[0].tossup.answer, '4');
      assert.isAbove(a.of('update-question').length, 0);

      send(a, { type: 'buzz' });
      await waitFor(() => a.of('buzz').length === 1, 'buzz message did not arrive');
      send(a, { type: 'give-answer', givenAnswer: '4' });
      await waitFor(() => a.of('give-answer').some(message => message.directive === 'accept'), 'answer was not accepted');
      await waitFor(() => a.of('reveal-answer').length === 1 && b.of('reveal-answer').length === 1, 'reveal did not reach both players');
      assert.equal(a.of('reveal-answer')[0].answer, '4');

      b.close();
      await waitFor(() => room.players['solo-b']?.isOnline === false, 'leaver was not marked offline');
      assert.isTrue(a.of('leave').some(message => message.userId === 'solo-b'));
      listed = await roomList();
      assert.deepInclude(listed.find(entry => entry.roomName === publicName), {
        playerCount: 2,
        onlineCount: 1
      });

      a.close();
      listed = await roomList();
      assert.deepInclude(listed.find(entry => entry.roomName === publicName), {
        playerCount: 2,
        onlineCount: 0
      });
    } finally {
      a.close();
      b.close();
      delete tossupRooms[publicName];
      delete tossupRooms[privateName];
    }
  });

  it('sends the whole bonus text at once, then opens answering after the reading time', async function () {
    this.timeout(8000);
    const name = `test-bonus-${suffix()}`;
    const a = fakeSocket();
    const room = createAndReturnRoom(name, true);
    try {
      room.connection(a, 'bonus-a', 'Alice', 'alice');
      room.settings.readingSpeed = 100;
      room.settings.timer = false;
      room.currentBonus = {
        parts: ['What is two plus two?'],
        parts_sanitized: ['What is two plus two?'],
        answers: ['4']
      };
      assert.isTrue(room.startBonus('bonus-a'));
      assert.equal(a.of('bonus-start')[0].fullQuestion, 'What is two plus two?');
      assert.lengthOf(a.of('bonus-word'), 0, 'bonus text is not sent word by word');
      await waitFor(() => a.of('bonus-answering').length === 1, 'bonus answering did not start');
      assert.lengthOf(a.of('bonus-word'), 0, 'no bonus words arrive after the start');
    } finally {
      a.close();
      delete tossupRooms[name];
    }
  });
});

describe('Team rooms', () => {
  let server;
  let base;

  before(async () => {
    const app = express();
    app.use('/api/multiplayer', multiplayerApiRouter);
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(() => {
    server.closeAllConnections?.();
    server.close();
  });

  async function teamRoomList () {
    const res = await fetch(`${base}/api/multiplayer/team-room-list`);
    assert.equal(res.status, 200);
    return (await res.json()).roomList;
  }

  it('creates public and private team rooms, assigns teams, starts, locks out and answers, updates counts and leaves', async function () {
    this.timeout(8000);
    const id = suffix();
    const publicName = `test-team-${id}`;
    const privateName = `test-team-priv-${id}`;
    const a = fakeSocket();
    const b = fakeSocket();
    const room = createAndReturnTeamRoom(publicName, 2);
    const privateRoom = createAndReturnTeamRoom(privateName, 2, [], true);

    try {
      assert.isTrue(room.isTeamRoom);
      assert.isTrue(room.settings.public);
      assert.isFalse(privateRoom.settings.public);

      room.connection(a, 'team-a', 'Alice', 'alice');
      room.connection(b, 'team-b', 'Bob', 'bob');
      assert.equal(room.playerTeam['team-a'], 0);
      assert.equal(room.playerTeam['team-b'], 1);
      assert.isAbove(a.of('team-state').length, 0);
      assert.isAbove(a.of('team-assign').length, 0);

      let listed = await teamRoomList();
      assert.deepInclude(listed.find(entry => entry.roomName === publicName), {
        playerCount: 2,
        onlineCount: 2,
        teamCount: 2
      });
      assert.deepEqual(listed.find(entry => entry.roomName === publicName).teamNames, ['Red', 'Blue']);
      assert.isUndefined(listed.find(entry => entry.roomName === privateName));

      room.randomQuestionCache = [testTossup()];
      send(a, { type: 'start' });
      await waitFor(() => a.of('start').length === 1, 'start message did not arrive');
      await waitFor(() => b.of('start').length === 1, 'start did not reach the second player');

      send(a, { type: 'buzz' });
      await waitFor(() => a.of('buzz').some(message => message.userId === 'team-a'), 'first buzz did not arrive');
      send(a, { type: 'give-answer', givenAnswer: 'zzzz' });
      await waitFor(() => a.of('give-answer').some(message => message.directive === 'reject'), 'wrong answer was not rejected');
      await waitFor(() => a.of('team-locked-out').length === 1, 'wrong team was not locked out');
      assert.isTrue(room.lockedTeams.has(0));
      assert.isFalse(room.lockedTeams.has(1));
      assert.equal(a.of('team-locked-out')[0].team, 0);

      send(b, { type: 'buzz' });
      await waitFor(() => b.of('buzz').some(message => message.userId === 'team-b'), 'second team buzz did not arrive');
      send(b, { type: 'give-answer', givenAnswer: 'zzzz' });
      await waitFor(() => a.of('reveal-answer').length === 1 && b.of('reveal-answer').length === 1, 'reveal did not reach both teams');
      assert.equal(a.of('reveal-answer')[0].answer, '4');

      b.close();
      await waitFor(() => room.players['team-b']?.isOnline === false, 'leaver was not marked offline');
      listed = await teamRoomList();
      assert.deepInclude(listed.find(entry => entry.roomName === publicName), {
        playerCount: 2,
        onlineCount: 1
      });

      a.close();
      listed = await teamRoomList();
      assert.deepInclude(listed.find(entry => entry.roomName === publicName), {
        playerCount: 2,
        onlineCount: 0
      });
    } finally {
      a.close();
      b.close();
      delete teamTossupRooms[publicName];
      delete teamTossupRooms[privateName];
    }
  });
});
