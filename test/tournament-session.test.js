// Round sessions and /tournament-ws connections, driven with a fake clock,
// fake sockets and an in-memory store (no MongoDB).

import { createTournamentConnectionHandler } from '../server/tournament/connection.js';
import { buildRoundQuestions } from '../server/tournament/questions.js';
import { SessionRegistry, sessionKey } from '../server/tournament/registry.js';
import { ANSWER_GRACE_MS, RoundSession } from '../server/tournament/session.js';

import { assert } from 'chai';
import mocha from 'mocha';

const flush = () => new Promise(resolve => setImmediate(resolve));

function fakeClock (start) {
  let now = start;
  let seq = 0;
  const timers = new Map();
  const nextTimer = () => {
    let best = null;
    for (const [id, t] of timers) {
      if (!best || t.at < best.t.at || (t.at === best.t.at && id < best.id)) best = { id, t };
    }
    return best;
  };
  const fire = n => {
    timers.delete(n.id);
    now = n.t.at;
    n.t.fn();
  };
  return {
    now: () => now,
    setTimeout: (fn, ms) => {
      const id = ++seq;
      timers.set(id, { at: now + Math.max(0, ms || 0), fn });
      return id;
    },
    clearTimeout: id => { timers.delete(id); },
    async tick (ms) {
      const end = now + ms;
      for (;;) {
        await flush();
        const n = nextTimer();
        if (!n || n.t.at > end) break;
        fire(n);
      }
      now = end;
      await flush();
    },
    async until (predicate, limit = 10 * 60 * 1000) {
      const end = now + limit;
      for (;;) {
        await flush();
        if (predicate()) return;
        const n = nextTimer();
        if (!n || n.t.at > end) throw new Error('condition was never met');
        fire(n);
      }
    }
  };
}

function setPath (doc, path, value) {
  const keys = path.split('.');
  let target = doc;
  for (const key of keys.slice(0, -1)) {
    target[key] ??= {};
    target = target[key];
  }
  target[keys.at(-1)] = structuredClone(value);
}

function fakeStore ({ tournament, questions, entries = ['alice'] }) {
  const attempts = new Map();
  let nextId = 1;
  const find = (tournamentId, roundId, username) => [...attempts.values()]
    .find(a => a.tournamentId === tournamentId && a.roundId === roundId && a.username === username) ?? null;
  return {
    attempts,
    entries: new Set(entries),
    getTournament: async () => structuredClone(tournament),
    getEntry: async (tournamentId, username) => entries.includes(username) ? { tournamentId, username } : null,
    getAttempt: async (...args) => structuredClone(find(...args)),
    createAttempt: async doc => {
      if (find(doc.tournamentId, doc.roundId, doc.username)) return null;
      const attempt = { ...structuredClone(doc), _id: `attempt${nextId++}` };
      attempts.set(attempt._id, attempt);
      return structuredClone(attempt);
    },
    updateAttempt: async (id, set = {}, unset = {}) => {
      const doc = attempts.get(id);
      if (!doc) return;
      for (const [path, value] of Object.entries(set)) setPath(doc, path, value);
      for (const path of Object.keys(unset)) delete doc[path];
    },
    loadRoundQuestions: async () => questions,
    saved: () => [...attempts.values()][0]
  };
}

function fakeSocket (clock) {
  const handlers = {};
  return {
    readyState: 1,
    sent: [],
    closed: false,
    send (data) {
      this.sent.push({ ...JSON.parse(data), at: clock.now() });
    },
    close () {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.closed = true;
      handlers.close?.forEach(fn => fn());
    },
    on (event, fn) {
      (handlers[event] ??= []).push(fn);
    },
    emit (event, ...args) {
      handlers[event]?.forEach(fn => fn(...args));
    },
    of (type) {
      return this.sent.filter(m => m.type === type);
    },
    last (type) {
      return this.of(type).at(-1);
    }
  };
}

// Secrets: none of these may ever appear in a message to the player.
const ANSWERS = ['Romulus', 'Remus', 'Lupa', 'Hermes'];

const TOSSUPS = [
  { _id: 't1', number: 1, question_sanitized: 'This founder of a city on the Palatine killed his brother after an augury.', answer: 'Romulus [prompt on twins]', category: 'Mythology' },
  { _id: 't2', number: 2, question_sanitized: 'Name this messenger god who wore winged sandals.', answer: 'Hermes', category: 'Mythology' }
];
const BONUSES = [
  { number: 1, tossupNumber: 1, leadin: '', parts: ['Name the brother he killed.', 'What animal nursed the pair in Latin?'], answers: ['Remus', 'Lupa'], category: 'Mythology' }
];

const START = Date.parse('2026-11-14T15:00:00Z');
const ROUND = { id: 'aaaaaaaaaaaa', name: 'Round 1', setName: 'Secret Set', packetNumber: 1, startsAt: new Date(START), joinWindowMinutes: 10, questionCount: 2 };

function makeTournament (settings = {}) {
  return {
    _id: 'tournament1',
    name: 'Test Tournament',
    organizer: 'olivia',
    status: 'open',
    mode: 'text',
    answerMode: 'text',
    settings: { readingSpeed: 100, buzzSeconds: 5, answerSeconds: 10, bonusAnswerSeconds: 15, maxViolations: 3, tossupPoints: 10, bonusPoints: 5, ...settings },
    rounds: [ROUND]
  };
}

function setup ({ now = START + 60 * 1000, settings, tossups = TOSSUPS, bonuses = BONUSES } = {}) {
  const clock = fakeClock(now);
  const tournament = makeTournament(settings);
  const questions = buildRoundQuestions(tossups, bonuses);
  const store = fakeStore({ tournament, questions });
  const registry = new SessionRegistry();
  const logs = [];
  const make = () => new RoundSession({
    key: sessionKey(tournament._id, ROUND.id, 'alice'),
    tournament,
    round: ROUND,
    username: 'alice',
    store,
    clock,
    log: (...args) => logs.push(args),
    onEnd: s => registry.remove(s)
  });
  const session = make();
  const ws = fakeSocket(clock);
  session.attach(ws);
  const send = message => session.handleMessage(ws, message);
  return { clock, tournament, questions, store, session, ws, send, registry, make, logs };
}

/** Every message must be free of answerlines and of words not yet read. */
function assertNoSecrets (ws) {
  for (const message of ws.sent) {
    const json = JSON.stringify(message);
    for (const answer of ANSWERS) assert.notInclude(json, answer, `message ${json} leaks an answer`);
    assert.notInclude(json, 'prompt on');
    for (const key of ['answer', 'answers', 'question', 'questions', 'text', 'words', 'acceptedAnswers']) {
      assert.notProperty(message, key, `message ${json} has a ${key} field`);
    }
  }
}

mocha.describe('tournament round session', () => {
  mocha.describe('join window', () => {
    mocha.it('refuses to begin before the round starts', async () => {
      const { send, ws, store, clock } = setup({ now: START - 1000 });
      await send({ type: 'begin' });
      await clock.tick(0);
      assert.equal(ws.last('error').fatal, true);
      assert.match(ws.last('error').error, /not started/);
      assert.isTrue(ws.closed);
      assert.equal(store.attempts.size, 0);
    });

    mocha.it('refuses to begin after the join window closes', async () => {
      const { send, ws, store } = setup({ now: START + 10 * 60 * 1000 });
      await send({ type: 'begin' });
      assert.match(ws.last('error').error, /closed/);
      assert.equal(store.attempts.size, 0);
    });

    mocha.it('begins inside the window, once', async () => {
      const { send, ws, store, session } = setup({ now: START + 9 * 60 * 1000 });
      assert.equal(ws.last('state').phase, 'ready');
      await send({ type: 'begin' });
      await send({ type: 'begin' });
      assert.equal(store.attempts.size, 1);
      assert.equal(session.phase, 'reading');
      assert.equal(ws.of('question-start').length, 1);
      assert.deepInclude(ws.last('question-start'), { questionNumber: 1, kind: 'tossup' });
      assert.isTrue(store.saved().questions[0].started, 'question saved as started before reading');
    });

    mocha.it('refuses a second attempt at the same round', async () => {
      const first = setup();
      await first.send({ type: 'begin' });
      const second = new RoundSession({ key: 'k', tournament: first.tournament, round: ROUND, username: 'alice', store: first.store, clock: first.clock, log: () => {} });
      const ws = fakeSocket(first.clock);
      second.attach(ws);
      await second.handleMessage(ws, { type: 'begin' });
      assert.match(ws.last('error').error, /already played/);
    });
  });

  mocha.it('plays a tossup, its boni, a no-buzz tossup and finishes, scoring on the server', async () => {
    const { send, ws, store, clock, session } = setup();
    await send({ type: 'begin' });

    // Words arrive one at a time as time passes.
    assert.equal(ws.of('word').length, 1);
    await clock.tick(1);
    assert.equal(ws.of('word').length, 1, 'the next word waits for its reading time');
    await clock.until(() => ws.of('word').length >= 4);
    assert.deepEqual(ws.of('word').map(m => m.index), [0, 1, 2, 3]);

    await send({ type: 'buzz' });
    assert.equal(ws.last('buzz-ack').seconds, 10);
    assert.equal(session.phase, 'answering');
    const wordsAtBuzz = ws.of('word').length;
    await clock.tick(500);
    assert.equal(ws.of('word').length, wordsAtBuzz, 'no words after a buzz');

    await send({ type: 'answer', text: 'romulus' });
    assert.deepInclude(ws.last('result'), { kind: 'tossup', result: 'correct', points: 10, score: 10 });

    // Bonus 1
    assert.deepInclude(ws.last('question-start'), { questionNumber: 1, kind: 'bonus', bonusIndex: 0 });
    assert.equal(ws.last('question-start').fullQuestion, 'Name the brother he killed.', 'bonus text is sent whole at start');
    assert.equal(session.phase, 'bonus-reading');
    const wordsAtBonusStart = ws.of('word').length;
    await clock.tick(1);
    assert.equal(ws.of('word').length, wordsAtBonusStart, 'bonus text is not sent word by word');
    await send({ type: 'answer', text: 'remus' });
    assert.equal(ws.of('result').length, 1, 'answers while a bonus is read are ignored');
    await clock.until(() => ws.of('reading-done').length === 1);
    assert.deepInclude(ws.last('reading-done'), { kind: 'bonus', seconds: 15 });
    await send({ type: 'answer', text: 'Remus' });
    assert.deepInclude(ws.last('result'), { kind: 'bonus', bonusIndex: 0, result: 'correct', points: 5, score: 15 });

    // Bonus 2: wrong
    assert.deepInclude(ws.last('question-start'), { kind: 'bonus', bonusIndex: 1 });
    await clock.until(() => ws.of('reading-done').length === 2);
    await send({ type: 'answer', text: 'ursa' });
    assert.deepInclude(ws.last('result'), { kind: 'bonus', bonusIndex: 1, result: 'incorrect', points: 0, score: 15 });
    assert.equal(session.phase, 'between');

    // 'next' skips the wait; tossup 2 then goes unanswered.
    await send({ type: 'next' });
    await clock.tick(0);
    assert.deepInclude(ws.last('question-start'), { questionNumber: 2, kind: 'tossup' });
    await clock.until(() => ws.of('reading-done').length === 3);
    assert.deepInclude(ws.last('reading-done'), { kind: 'tossup', seconds: 5 });
    await clock.tick(5000);
    assert.deepInclude(ws.last('result'), { kind: 'tossup', result: 'no-buzz', points: 0, score: 15 });
    assert.equal(ws.of('question-start').length, 4, 'no bonus after a no-buzz');
    assert.deepEqual(ws.last('finished'), { type: 'finished', score: 15, status: 'finished', at: clock.now() });

    await session.flush();
    const saved = store.saved();
    assert.equal(saved.status, 'finished');
    assert.equal(saved.score, 15);
    assert.equal(saved.currentIndex, 2);
    assert.equal(saved.questions[0].result, 'correct');
    assert.equal(saved.questions[0].buzzWordIndex, wordsAtBuzz);
    assert.deepEqual(saved.questions[0].boni.map(b => b.result), ['correct', 'incorrect']);
    assert.equal(saved.questions[1].result, 'no-buzz');
    assertNoSecrets(ws);
  });

  mocha.it('never sends a word before it is read, nor a word after a buzz', async () => {
    const { send, ws, clock, questions } = setup();
    await send({ type: 'begin' });
    await clock.until(() => ws.of('word').length === 6);
    await send({ type: 'buzz' });
    await send({ type: 'answer', text: 'wrong' });
    await clock.until(() => ws.of('finished').length === 1);

    let lastAt = -Infinity;
    let expected = 0;
    for (const message of ws.sent) {
      if (message.type === 'question-start') {
        expected = 0;
        lastAt = -Infinity;
      }
      if (message.type !== 'word') continue;
      assert.equal(message.index, expected++, 'words go out in order, one per message');
      assert.isAbove(message.at, lastAt, 'each word waits for the one before it');
      assert.notInclude(message.word, ' ');
      lastAt = message.at;
    }
    const firstTossupWords = ws.sent.slice(0, ws.sent.findIndex(m => m.type === 'buzz-ack')).filter(m => m.type === 'word');
    assert.equal(firstTossupWords.length, 6);
    assert.isBelow(firstTossupWords.length, questions[0].words.length);
    const unread = questions[0].words.slice(6);
    const tossupOneMessages = ws.sent.slice(0, ws.sent.findIndex(m => m.type === 'question-start' && m.questionNumber === 2));
    for (const word of unread) {
      assert.isFalse(tossupOneMessages.some(m => m.type === 'word' && m.index >= 6), `unread word ${word} was sent`);
    }
    assertNoSecrets(ws);
  });

  mocha.describe('prompts', () => {
    mocha.it('prompts once, then accepts a better answer', async () => {
      const { send, ws, clock } = setup();
      await send({ type: 'begin' });
      await clock.until(() => ws.of('word').length === 3);
      await send({ type: 'buzz' });
      await send({ type: 'answer', text: 'twins' });
      assert.deepInclude(ws.last('prompt'), { directedPrompt: 'twins', seconds: 10 });
      assert.equal(ws.of('result').length, 0);
      await send({ type: 'answer', text: 'Romulus' });
      assert.deepInclude(ws.last('result'), { kind: 'tossup', result: 'correct' });
      assertNoSecrets(ws);
    });

    mocha.it('a second prompt-worthy answer is incorrect', async () => {
      const { send, ws, clock, store, session } = setup();
      await send({ type: 'begin' });
      await clock.until(() => ws.of('word').length === 3);
      await send({ type: 'buzz' });
      await send({ type: 'answer', text: 'twins' });
      await send({ type: 'answer', text: 'twins' });
      assert.deepInclude(ws.last('result'), { kind: 'tossup', result: 'incorrect', points: 0 });
      assert.equal(ws.of('prompt').length, 1);
      await session.flush();
      assert.equal(store.saved().questions[0].promptAnswer, 'twins');
    });

    mocha.it('runs out of time after a prompt', async () => {
      const { send, ws, clock } = setup();
      await send({ type: 'begin' });
      await clock.until(() => ws.of('word').length === 3);
      await send({ type: 'buzz' });
      await send({ type: 'answer', text: 'twins' });
      await clock.tick(10 * 1000 + ANSWER_GRACE_MS);
      assert.deepInclude(ws.last('result'), { kind: 'tossup', result: 'incorrect' });
    });

    mocha.it('times out a buzz with no answer as incorrect', async () => {
      const { send, ws, clock } = setup();
      await send({ type: 'begin' });
      await send({ type: 'buzz' });
      // The timer the player is shown is 10 seconds; an answer sent as it hits
      // zero still counts, so the server waits a little longer before giving up.
      await clock.tick(10 * 1000 + ANSWER_GRACE_MS - 1);
      assert.equal(ws.of('result').length, 0);
      await clock.tick(1);
      assert.deepInclude(ws.last('result'), { kind: 'tossup', result: 'incorrect' });
    });

    mocha.it('grades an answer that arrives just after the shown timer ends', async () => {
      const { send, ws, clock } = setup();
      await send({ type: 'begin' });
      await send({ type: 'buzz' });
      await clock.tick(10 * 1000 + 500);
      await send({ type: 'answer', text: 'Romulus' });
      assert.deepInclude(ws.last('result'), { kind: 'tossup', result: 'correct' });
    });
  });

  mocha.describe('violations', () => {
    mocha.it('leaving the page forfeits the tossup in play and its boni', async () => {
      const { send, ws, clock, store, session } = setup();
      await send({ type: 'begin' });
      await clock.until(() => ws.of('word').length === 2);
      await send({ type: 'violation', kind: 'hidden' });
      assert.deepInclude(ws.last('result'), { kind: 'tossup', result: 'forfeited', points: 0 });
      assert.deepInclude(ws.last('violation'), { count: 1, max: 3, forfeited: true, disqualified: false });
      assert.equal(session.phase, 'between');
      const words = ws.of('word').length;
      // The same trip away also fires blur: logged, not counted again.
      await clock.tick(100);
      await send({ type: 'violation', kind: 'blur' });
      assert.deepInclude(ws.last('violation'), { count: 1, forfeited: false });
      await clock.tick(4000);
      assert.deepInclude(ws.last('question-start'), { questionNumber: 2, kind: 'tossup' });
      assert.equal(ws.of('question-start').filter(m => m.kind === 'bonus').length, 0, 'no bonus after a forfeit');
      assert.isAtLeast(ws.of('word').length, words);
      await session.flush();
      const saved = store.saved();
      assert.equal(saved.questions[0].result, 'forfeited');
      assert.equal(saved.violations.length, 2);
      assert.deepInclude(saved.violations[0], { type: 'hidden', questionNumber: 1, counted: true, forfeited: true });
      assert.equal(saved.violations[1].counted, false);
    });

    mocha.it('leaving during a bonus forfeits the rest of the chain but keeps the tossup', async () => {
      const { send, ws, clock, session, store } = setup();
      await send({ type: 'begin' });
      await send({ type: 'buzz' });
      await send({ type: 'answer', text: 'Romulus' });
      assert.equal(session.phase, 'bonus-reading');
      await send({ type: 'violation', kind: 'fullscreen-exit' });
      assert.deepInclude(ws.last('result'), { kind: 'bonus', bonusIndex: 0, result: 'forfeited', score: 10 });
      await session.flush();
      assert.deepEqual(store.saved().questions[0].boni.map(b => b.result), ['forfeited', 'forfeited']);
      assert.equal(store.saved().currentIndex, 1);
      await clock.tick(4000);
      assert.deepInclude(ws.last('question-start'), { questionNumber: 2, kind: 'tossup' });
    });

    mocha.it('copy is counted but does not forfeit', async () => {
      const { send, ws, session } = setup();
      await send({ type: 'begin' });
      await send({ type: 'violation', kind: 'copy', detail: 'x'.repeat(500) });
      assert.deepInclude(ws.last('violation'), { count: 1, forfeited: false });
      assert.equal(session.phase, 'reading');
      assert.equal(session.attempt.violations[0].detail.length, 200);
    });

    mocha.it('disqualifies at the limit, and reinstating lets play continue', async () => {
      const { send, ws, clock, store, session } = setup({ settings: { maxViolations: 2 } });
      await send({ type: 'begin' });
      await send({ type: 'violation', kind: 'blur' });
      await clock.tick(3000);
      await send({ type: 'violation', kind: 'devtools' });
      assert.deepInclude(ws.last('violation'), { count: 2, max: 2, disqualified: true });
      assert.deepInclude(ws.last('finished'), { status: 'disqualified', score: 0 });
      assert.equal(session.phase, 'disqualified');
      await session.flush();
      assert.equal(store.saved().status, 'disqualified');

      // No more questions while disqualified.
      const starts = ws.of('question-start').length;
      await clock.tick(60 * 1000);
      assert.equal(ws.of('question-start').length, starts);

      session.reinstate(1);
      await session.flush();
      assert.equal(store.saved().status, 'in-progress');
      assert.equal(store.saved().extraViolationsAllowed, 1);
      assert.deepInclude(ws.last('state'), { phase: 'between', maxViolations: 3, violations: 2 });
      await clock.tick(4000);
      assert.deepInclude(ws.last('question-start'), { questionNumber: 2 });
    });

    mocha.it('a missing heartbeat during a question is a violation', async () => {
      const { send, ws, clock, session } = setup({ settings: { buzzSeconds: 60 } });
      await send({ type: 'begin' });
      for (let i = 0; i < 5; i++) {
        await clock.tick(3000);
        await send({ type: 'ping' });
      }
      assert.equal(ws.of('violation').length, 0);
      assert.isAbove(ws.of('pong').length, 0);
      await clock.tick(12000);
      assert.equal(ws.of('violation').length, 1);
      assert.deepInclude(session.attempt.violations[0], { type: 'other', detail: 'heartbeat', counted: true });
    });

    mocha.it('violations before beginning are ignored', async () => {
      const { send, ws, store } = setup();
      await send({ type: 'violation', kind: 'hidden' });
      assert.equal(ws.of('violation').length, 0);
      assert.equal(store.attempts.size, 0);
    });
  });

  mocha.it('a new connection replaces the old one and resumes the same question', async () => {
    const { send, ws, clock, session } = setup();
    await send({ type: 'begin' });
    await clock.until(() => ws.of('word').length === 3);
    const ws2 = fakeSocket(clock);
    session.attach(ws2);
    assert.equal(ws.last('replaced').type, 'replaced');
    assert.isTrue(ws.closed);
    assert.deepInclude(ws2.of('state')[0], { phase: 'reading', questionNumber: 1 });
    assert.deepEqual(ws2.of('word').map(m => m.index), [0, 1, 2], 'only the words already read');
    // Messages from the old socket are ignored.
    await session.handleMessage(ws, { type: 'buzz' });
    assert.equal(session.phase, 'reading');
    assertNoSecrets(ws2);
  });

  mocha.it('the clock keeps running while disconnected', async () => {
    const { send, ws, clock, session } = setup();
    await send({ type: 'begin' });
    ws.readyState = 3;
    session.detach(ws);
    await clock.until(() => session.phase === 'between');
    assert.equal(session.attempt.questions[0].result, 'no-buzz');
  });
});

mocha.describe('tournament resume', () => {
  mocha.it('forfeits a started question that has no live session and carries on', async () => {
    const { store, make, clock, questions } = setup();
    store.attempts.set('attempt9', {
      _id: 'attempt9',
      tournamentId: 'tournament1',
      roundId: ROUND.id,
      username: 'alice',
      status: 'in-progress',
      score: 0,
      currentIndex: 0,
      questions: [{ tossupId: 't1', number: 1, started: true, bonusCount: 2, boni: [] }],
      violations: [],
      extraViolationsAllowed: 0
    });
    const session = make();
    await session.resume(await store.getAttempt('tournament1', ROUND.id, 'alice'), questions);
    const ws = fakeSocket(clock);
    session.attach(ws);
    assert.deepInclude(ws.last('state'), { phase: 'between', questionNumber: 2 });
    assert.equal(ws.of('word').length, 0, 'the forfeited question is not read again');
    await session.flush();
    assert.equal(store.attempts.get('attempt9').questions[0].result, 'forfeited');
    assert.equal(store.attempts.get('attempt9').currentIndex, 1);
    await clock.tick(4000);
    assert.deepInclude(ws.last('question-start'), { questionNumber: 2, kind: 'tossup' });
  });

  mocha.it('forfeits the unplayed bonus of a correct tossup', async () => {
    const { store, make, questions } = setup();
    const attempt = {
      _id: 'attempt9',
      tournamentId: 'tournament1',
      roundId: ROUND.id,
      username: 'alice',
      status: 'in-progress',
      score: 15,
      currentIndex: 0,
      questions: [{ tossupId: 't1', number: 1, started: true, bonusCount: 2, result: 'correct', points: 10, boni: [{ result: 'correct', points: 5 }] }],
      violations: []
    };
    store.attempts.set('attempt9', attempt);
    const session = make();
    await session.resume(structuredClone(attempt), questions);
    await session.flush();
    const saved = store.attempts.get('attempt9');
    assert.deepEqual(saved.questions[0].boni.map(b => b.result), ['correct', 'forfeited']);
    assert.equal(saved.score, 15);
    assert.equal(saved.currentIndex, 1);
  });
});

mocha.describe('/tournament-ws connections', () => {
  function connectionSetup ({ now = START + 60 * 1000, entries = ['alice'], username = 'alice' } = {}) {
    const clock = fakeClock(now);
    const tournament = makeTournament();
    const questions = buildRoundQuestions(TOSSUPS, BONUSES);
    const store = fakeStore({ tournament, questions, entries });
    const registry = new SessionRegistry();
    const handler = createTournamentConnectionHandler({ store, registry, getUsername: () => username, clock, log: () => {} });
    const connect = async (params = `tournamentId=${'a'.repeat(24)}&roundId=${ROUND.id}`, headers = {}) => {
      const ws = fakeSocket(clock);
      await handler(ws, { headers: { host: 'example.test', ...headers } }, new URL(`http://example.test/tournament-ws?${params}`));
      return ws;
    };
    tournament._id = 'tournament1';
    return { clock, store, registry, connect };
  }

  mocha.it('turns away someone who is not registered', async () => {
    const { connect } = connectionSetup({ entries: [] });
    const ws = await connect();
    assert.deepInclude(ws.last('error'), { fatal: true });
    assert.match(ws.last('error').error, /not registered/);
    assert.isTrue(ws.closed);
  });

  mocha.it('turns away a signed-out connection and bad ids', async () => {
    const signedOut = connectionSetup({ username: null });
    assert.match((await signedOut.connect()).last('error').error, /Sign in/);
    const { connect } = connectionSetup();
    assert.match((await connect('tournamentId=nope&roundId=x')).last('error').error, /not valid/);
  });

  mocha.it('turns away another site', async () => {
    const { connect } = connectionSetup();
    const ws = await connect(undefined, { origin: 'https://evil.example' });
    assert.match(ws.last('error').error, /not allowed/);
  });

  mocha.it('turns away a first connection outside the join window', async () => {
    const early = connectionSetup({ now: START - 1 });
    assert.match((await early.connect()).last('error').error, /not started/);
    const late = connectionSetup({ now: START + 11 * 60 * 1000 });
    assert.match((await late.connect()).last('error').error, /closed/);
  });

  mocha.it('connects, begins and plays through the socket', async () => {
    const { connect, clock, registry } = connectionSetup();
    const ws = await connect();
    assert.equal(ws.last('state').phase, 'ready');
    ws.emit('message', Buffer.from(JSON.stringify({ type: 'begin' })));
    await clock.tick(0);
    assert.equal(ws.last('question-start').questionNumber, 1);
    assert.equal(registry.sessions.size, 1);
    ws.emit('message', Buffer.from('not json'));
    ws.emit('message', Buffer.from(JSON.stringify({ type: 'ping' })));
    assert.equal(ws.of('pong').length, 1);
  });

  mocha.it('resumes after a restart: the started question is forfeited, play continues after the window', async () => {
    const { connect, store, clock } = connectionSetup({ now: START + 30 * 60 * 1000 });
    store.attempts.set('attempt1', {
      _id: 'attempt1',
      tournamentId: 'tournament1',
      roundId: ROUND.id,
      username: 'alice',
      status: 'in-progress',
      score: 0,
      currentIndex: 0,
      questions: [{ tossupId: 't1', number: 1, started: true, bonusCount: 2, boni: [] }],
      violations: []
    });
    const ws = await connect();
    assert.deepInclude(ws.last('state'), { phase: 'between', questionNumber: 2 });
    await clock.tick(4000);
    assert.equal(ws.last('question-start').questionNumber, 2);
    assert.equal(store.attempts.get('attempt1').questions[0].result, 'forfeited');
  });

  mocha.it('reattaches to the live session instead of starting another', async () => {
    const { connect, clock, registry } = connectionSetup();
    const first = await connect();
    first.emit('message', Buffer.from(JSON.stringify({ type: 'begin' })));
    await clock.tick(0);
    const second = await connect();
    assert.equal(first.last('replaced').type, 'replaced');
    assert.equal(second.last('state').phase, 'reading');
    assert.equal(registry.sessions.size, 1);
  });

  mocha.it('shows a finished attempt without replaying it', async () => {
    const { connect, store } = connectionSetup();
    store.attempts.set('attempt1', {
      _id: 'attempt1', tournamentId: 'tournament1', roundId: ROUND.id, username: 'alice', status: 'finished', score: 25, currentIndex: 2, questions: [], violations: []
    });
    const ws = await connect();
    assert.equal(ws.last('state').phase, 'finished');
    assert.deepInclude(ws.last('finished'), { status: 'finished', score: 25 });
    assert.equal(ws.of('word').length, 0);
    assert.isTrue(ws.closed);
  });

  mocha.it('a reset kills the live session', async () => {
    const { connect, clock, registry } = connectionSetup();
    const ws = await connect();
    ws.emit('message', Buffer.from(JSON.stringify({ type: 'begin' })));
    await clock.tick(0);
    registry.get(sessionKey('tournament1', ROUND.id, 'alice')).kill('reset');
    assert.deepInclude(ws.last('error'), { error: 'reset', fatal: true });
    assert.isTrue(ws.closed);
    assert.equal(registry.sessions.size, 0);
  });
});
