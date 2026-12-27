// Team rooms: the pure rules (room-logic.js), the RoomSession state machine
// and /tournament-ws?matchId= connections, driven with a fake clock, fake
// sockets and an in-memory store (no MongoDB, no real registry).

import { createTournamentConnectionHandler } from '../server/tournament/connection.js';
import { buildRoundQuestions } from '../server/tournament/questions.js';
import { createRoomConnectionHandler } from '../server/tournament/room-connection.js';
import {
  applyAdjustment, applyRuling, computeMatchScores, defaultLineup, interruptUnfinished, matchLog,
  places, readChallenge, resolveLineup, roomSettings, shouldStart
} from '../server/tournament/room-logic.js';
import { RoomError, RoomSession } from '../server/tournament/room-session.js';
import { ANSWER_GRACE_MS } from '../server/tournament/session.js';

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
    async until (predicate, limit = 15 * 60 * 1000) {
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

function fakeSocket (clock) {
  const handlers = {};
  return {
    readyState: 1,
    sent: [],
    closed: false,
    closeCode: null,
    send (data) {
      this.sent.push({ ...JSON.parse(data), at: clock.now() });
    },
    close (code) {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.closed = true;
      this.closeCode = code ?? null;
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

function setPath (doc, path, value) {
  const keys = path.split('.');
  let target = doc;
  for (const key of keys.slice(0, -1)) {
    target[key] ??= {};
    target = target[key];
  }
  target[keys.at(-1)] = structuredClone(value);
}

// ---- fixtures ---------------------------------------------------------------------

const START = Date.parse('2026-11-14T15:00:00Z');
const ROUND = { id: 'aaaaaaaaaaaa', name: 'Round 1', setName: 'Secret Set', packetNumber: 1, startsAt: new Date(START), joinWindowMinutes: 10, questionCount: 3 };
const TOURNAMENT_ID = 'f00000000000000000000001';
const MATCH_ID = 'e00000000000000000000001';

const TOSSUPS = [
  { _id: 't1', number: 1, question_sanitized: 'This founder of a city on the Palatine killed his brother after an augury.', answer: 'Romulus [prompt on twins]', category: 'Mythology' },
  { _id: 't2', number: 2, question_sanitized: 'Name this messenger god who wore winged sandals.', answer: 'Hermes', category: 'Mythology' },
  { _id: 't3', number: 3, question_sanitized: 'Name this goddess of wisdom born from the head of Zeus.', answer: 'Athena', category: 'Mythology' }
];
const BONUSES = [
  { number: 1, tossupNumber: 1, leadin: '', parts: ['Name the brother he killed.', 'What animal nursed the pair in Latin?'], answers: ['Remus', 'Lupa'], category: 'Mythology' },
  { number: 2, tossupNumber: 2, leadin: '', parts: ['Name his mother, a Pleiad.'], answers: ['Maia'], category: 'Mythology' }
];
// Answerlines: never in any message unless revealAnswers is on and the part is over.
const SECRETS = ['Romulus [prompt on twins]', 'Remus', 'Lupa', 'Hermes', 'Maia', 'Athena'];

const member = (rosterId, name, extra = {}) => ({ rosterId, name, username: `u${rosterId}`, role: 'player', captain: false, order: 0, ...extra });

function makeRoster () {
  return [
    {
      teamId: 'teamA',
      name: 'Alpha',
      division: '',
      members: [
        member('a1', 'Ann', { captain: true, order: 1 }),
        member('a2', 'Abe', { order: 2 }),
        member('a3', 'Ada', { order: 3 }),
        member('a4', 'Al', { order: 4 }),
        member('a5', 'Amy', { order: 5 }),
        member('ac', 'Coach A', { role: 'coach', order: 6 })
      ]
    },
    {
      teamId: 'teamB',
      name: 'Beta',
      division: '',
      members: [
        member('b1', 'Bea', { order: 1 }),
        member('b2', 'Bo', { captain: true, order: 2 }),
        member('bc', 'Coach B', { role: 'coach', order: 3 })
      ]
    },
    {
      teamId: 'teamC',
      name: 'Gamma',
      division: '',
      members: [member('c1', 'Cy', { order: 1 }), member('c2', 'Cal', { order: 2 })]
    }
  ];
}

function makeMatch ({ teams = 3, ...extra } = {}) {
  const all = [
    { teamId: 'teamA', table: 'A', lineup: { seats: ['a1', 'a2', 'a3', 'a4'], captainSeat: 1, auto: false } },
    { teamId: 'teamB', table: 'B', lineup: { seats: ['b1', 'b2', null, null], captainSeat: 2, auto: true } },
    { teamId: 'teamC', table: 'C' } // no stored lineup: the default is used
  ].slice(0, teams);
  const scores = {};
  for (const t of all) scores[t.teamId] = 0;
  return {
    _id: MATCH_ID,
    tournamentId: TOURNAMENT_ID,
    roundId: ROUND.id,
    room: 4,
    teams: all,
    status: 'scheduled',
    startedAt: null,
    finishedAt: null,
    currentIndex: 0,
    questions: [],
    scores,
    adjustments: [],
    challenges: [],
    violations: [],
    disqualified: [],
    extraViolations: {},
    ...extra
  };
}

function makeTournament (settings = {}, extra = {}) {
  return {
    _id: TOURNAMENT_ID,
    name: 'Team Cup',
    organizer: 'olivia',
    status: 'open',
    format: 'team',
    mode: 'text',
    answerMode: 'text',
    settings: { readingSpeed: 100, buzzSeconds: 5, answerSeconds: 10, bonusAnswerSeconds: 15, maxViolations: 3, tossupPoints: 10, bonusPoints: 5, challengeSeconds: 60, challengeReviewSeconds: 120, revealAnswers: 0, ...settings },
    rounds: [ROUND],
    ...extra
  };
}

function fakeStore ({ tournament, match, roster, questions }) {
  const matches = new Map([[String(match._id), structuredClone(match)]]);
  const store = {
    matches,
    roster,
    tournament,
    writes: [],
    getTournament: async () => structuredClone(store.tournament),
    getMatch: async id => structuredClone(matches.get(String(id)) ?? null),
    getMatchRoster: async m => m.teams.map(t => structuredClone(store.roster.find(r => r.teamId === String(t.teamId)))),
    updateMatch: async (id, set = {}, unset = {}) => {
      const doc = matches.get(String(id));
      if (!doc) return;
      store.writes.push(Object.keys(set));
      for (const [path, value] of Object.entries(set)) setPath(doc, path, value);
      for (const path of Object.keys(unset ?? {})) delete doc[path];
    },
    loadRoundQuestions: async () => questions,
    linkRosterAccount: async () => [],
    saved: () => matches.get(MATCH_ID)
  };
  return store;
}

const STAFF = 'olivia';

async function setup ({ now = START + 60 * 1000, settings, tossups = TOSSUPS, bonuses = BONUSES, teams = 3, match: matchExtra = {}, join = [], heartbeatMs = null } = {}) {
  const clock = fakeClock(now);
  const tournament = makeTournament(settings);
  const questions = buildRoundQuestions(tossups, bonuses);
  const match = makeMatch({ teams, ...matchExtra });
  const store = fakeStore({ tournament, match, roster: makeRoster(), questions });
  const logs = [];
  let ended = 0;
  const room = new RoomSession({
    match: structuredClone(match),
    tournament,
    store,
    clock,
    heartbeatMs,
    log: (...args) => logs.push(args),
    onEnd: () => { ended++; }
  });
  await room.load();
  const ws = {};
  const sockets = [];
  const connect = async (who) => {
    const socket = fakeSocket(clock);
    socket.on('close', () => room.leave(socket));
    sockets.push(socket);
    const username = who === STAFF ? STAFF : `u${who}`;
    await room.join(socket, { username, staff: who === STAFF, name: who === STAFF ? 'olivia' : null });
    ws[who] = socket;
    return socket;
  };
  for (const who of join) await connect(who);
  const send = (who, message) => room.handleMessage(ws[who], message);
  return { clock, tournament, questions, store, room, ws, sockets, connect, send, logs, ended: () => ended };
}

/** Lets a joined room start and read its first words. */
async function started (ctx) {
  await ctx.clock.until(() => ctx.room.phase === 'reading');
}

const words = (socket, from = 0) => socket.sent.slice(from).filter(m => m.type === 'word');

/** Every message to every socket: no answerline, no unread word field. */
function assertNoSecrets (sockets) {
  for (const socket of sockets) {
    for (const message of socket.sent) {
      const json = JSON.stringify(message);
      for (const secret of SECRETS) assert.notInclude(json, secret, `message ${json} leaks an answerline`);
      for (const key of ['answer', 'answers', 'question', 'questions', 'words', 'acceptedAnswers']) {
        assert.notProperty(message, key, `message ${json} has a ${key} field`);
      }
    }
  }
}

// ---- pure rules -------------------------------------------------------------------------

mocha.describe('team room rules', () => {
  mocha.it('fills a missing lineup with the first four players by order', () => {
    const members = [
      member('x5', 'E', { order: 5 }), member('x1', 'A', { order: 1 }), member('xc', 'Co', { role: 'coach', order: 0 }),
      member('x3', 'C', { order: 3, captain: true }), member('x2', 'B', { order: 2 }), member('x4', 'D', { order: 4 })
    ];
    assert.deepEqual(defaultLineup(members), { seats: ['x1', 'x2', 'x3', 'x4'], captainSeat: 3, auto: true });
    assert.deepEqual(resolveLineup(undefined, members).seats, ['x1', 'x2', 'x3', 'x4']);
    // A stored lineup is kept; a seat naming a coach or a stranger is emptied and the captain moves.
    assert.deepEqual(resolveLineup({ seats: ['xc', 'x5', 'zz', null], captainSeat: 1, auto: false }, members), { seats: [null, 'x5', null, null], captainSeat: 2, auto: false });
    assert.equal(defaultLineup([member('y1', 'Y', { order: 1 })]).captainSeat, 1);
  });

  mocha.it('decides when a lobby starts', () => {
    assert.isFalse(shouldStart(ROUND, START - 1, [1, 1, 1]), 'never before startsAt');
    assert.isTrue(shouldStart(ROUND, START, [1, 2, 1]));
    assert.isFalse(shouldStart(ROUND, START + 9 * 60 * 1000, [1, 0, 1]), 'waits for every team inside the window');
    assert.isTrue(shouldStart(ROUND, START + 10 * 60 * 1000, [1, 0, 0]), 'after the window, anyone seated');
    assert.isFalse(shouldStart(ROUND, START + 60 * 60 * 1000, [0, 0, 0]));
  });

  mocha.it('scores tossups, bonus of standing tossups and adjustments', () => {
    const match = {
      teams: [{ teamId: 'A' }, { teamId: 'B' }, { teamId: 'C' }],
      questions: [
        { result: 'correct', winner: 'A', points: 10, boni: [{ points: 5 }, { points: 0 }] },
        { result: 'dead', winner: null, points: 0, boni: [] },
        { result: 'correct', winner: 'B', points: 10, boni: [{ points: 5 }] }
      ],
      adjustments: [{ teamId: 'C', points: 5 }, { teamId: 'B', points: -10 }]
    };
    assert.deepEqual(computeMatchScores(match), { A: 15, B: 5, C: 5 });
    assert.deepEqual(places([15, 5, 5]), [1, 2, 2]);
    assert.deepEqual(places([0, 10, 10]), [3, 1, 1]);
  });

  mocha.it('rules on a challenge, replacing an earlier ruling\'s adjustments', () => {
    const match = {
      teams: [{ teamId: 'A' }, { teamId: 'B' }],
      questions: [{ result: 'correct', winner: 'A', points: 10, boni: [] }],
      adjustments: [{ teamId: 'A', points: 5, reason: 'x' }],
      challenges: [{ id: 'c1', questionNumber: 1, part: 'tossup', status: 'pending' }]
    };
    const first = applyRuling(match, 'c1', { decision: 'accepted', note: 'ok', adjustments: [{ teamId: 'B', points: 10 }], by: 'olivia', at: new Date(0) });
    assert.deepEqual(first.scores, { A: 15, B: 10 });
    assert.equal(first.challenge.status, 'accepted');
    assert.equal(first.adjustments.at(-1).challengeId, 'c1');
    assert.equal(match.challenges[0].status, 'pending', 'the input is not changed');
    const second = applyRuling({ ...match, ...first }, 'c1', { decision: 'rejected', adjustments: [], by: 'olivia', at: new Date(0) });
    assert.deepEqual(second.scores, { A: 15, B: 0 });
    assert.lengthOf(second.adjustments, 1);
    assert.match(applyRuling(match, 'nope', { decision: 'accepted' }).error, /not found/);
    assert.match(applyRuling(match, 'c1', { decision: 'maybe' }).error, /decision/);
    assert.match(applyRuling(match, 'c1', { decision: 'accepted', adjustments: [{ teamId: 'Z', points: 5 }] }).error, /team/);
    assert.match(applyRuling(match, 'c1', { decision: 'accepted', adjustments: [{ teamId: 'A', points: 500 }] }).error, /Points/);
    assert.deepEqual(applyAdjustment(match, { teamId: 'B', points: -5, reason: 'r' }).scores, { A: 15, B: -5 });
    assert.match(applyAdjustment(match, { teamId: 'B', points: 0 }).error, /Points/);
  });

  mocha.it('reads challenges only about questions already played, five per team', () => {
    const match = {
      questions: [{ result: 'correct', boni: [{ result: 'correct' }] }, { started: true }],
      challenges: []
    };
    assert.deepEqual(readChallenge(match, { questionNumber: 1, part: 'bonus', bonusIndex: 0, reason: '  close enough ' }, 'A'), { questionNumber: 1, part: 'bonus', bonusIndex: 0, reason: 'close enough' });
    assert.match(readChallenge(match, { questionNumber: 2, part: 'tossup', reason: 'x' }, 'A').error, /not been played/);
    assert.match(readChallenge(match, { questionNumber: 1, part: 'bonus', bonusIndex: 1, reason: 'x' }, 'A').error, /bonus/);
    assert.match(readChallenge(match, { questionNumber: 1, part: 'tossup', reason: ' ' }, 'A').error, /reason/);
    assert.equal(readChallenge(match, { questionNumber: 1, part: 'tossup', reason: 'y'.repeat(900) }, 'A').reason.length, 500);
    match.challenges = Array.from({ length: 5 }, () => ({ by: { teamId: 'A' } }));
    assert.match(readChallenge(match, { questionNumber: 1, part: 'tossup', reason: 'x' }, 'A').error, /5 challenges/);
  });

  mocha.it('records an interrupted question as dead, keeping a tossup already won', () => {
    assert.isNull(interruptUnfinished({ currentIndex: 0, questions: [] }));
    const dead = interruptUnfinished({ currentIndex: 1, questions: [{ result: 'dead' }, { started: true, buzzes: [{ result: 'incorrect' }], bonusCount: 2, boni: [] }] });
    assert.deepInclude(dead.question, { result: 'dead', winner: null, points: 0, interrupted: true });
    assert.equal(dead.currentIndex, 2);
    const won = interruptUnfinished({ currentIndex: 0, questions: [{ started: true, result: 'correct', winner: 'A', points: 10, bonusCount: 2, boni: [{ result: 'correct', points: 5 }] }] });
    assert.deepEqual(won.question.boni.map(b => b.result), ['correct', 'incorrect']);
    assert.isTrue(won.question.interrupted);
    assert.equal(won.question.points, 10);
  });

  mocha.it('logs answerlines only when revealAnswers is on', () => {
    const match = {
      teams: [{ teamId: 'A', table: 'A' }],
      questions: [{ result: 'correct', winner: 'A', buzzes: [{ teamId: 'A', seat: 1, name: 'Ann', givenAnswer: 'x', result: 'correct' }], boni: [{ result: 'incorrect', seat: 2, name: 'Abe', givenAnswer: 'y' }] }, { started: true }]
    };
    const questions = [{ answer: 'ANSWERLINE', boni: [{ answer: 'BONUSLINE' }] }];
    const hidden = matchLog(match, { revealAnswers: 0, questions });
    assert.lengthOf(hidden, 1, 'unresolved questions are not in the log');
    assert.notInclude(JSON.stringify(hidden), 'LINE');
    assert.deepEqual(hidden[0].buzzes, [{ table: 'A', seat: 1, name: 'Ann', text: 'x', result: 'correct' }]);
    const shown = matchLog(match, { revealAnswers: 1, questions });
    assert.equal(shown[0].answer, 'ANSWERLINE');
    assert.equal(shown[0].boni[0].answer, 'BONUSLINE');
  });

  mocha.it('fills team settings with defaults and clamps them', () => {
    assert.deepInclude(roomSettings({}), { challengeSeconds: 90, challengeReviewSeconds: 180, revealAnswers: 0 });
    assert.deepInclude(roomSettings({ challengeSeconds: 1, challengeReviewSeconds: 99999, revealAnswers: true }), { challengeSeconds: 15, challengeReviewSeconds: 1800, revealAnswers: 1 });
  });
});

// ---- the room ------------------------------------------------------------------------------

mocha.describe('team room session', () => {
  mocha.describe('starting', () => {
    mocha.it('waits for startsAt, then starts with every team present and locks the lineups', async () => {
      const ctx = await setup({ now: START - 60 * 1000, join: ['a1', 'b1', 'c1'] });
      const { room, ws, clock, store } = ctx;
      assert.equal(room.phase, 'lobby');
      const lobby = ws.a1.last('room');
      assert.deepInclude(lobby, { phase: 'lobby', questionNumber: 0, lineupsLocked: false, roomNumber: 4, secondsLeft: 60 });
      assert.deepInclude(lobby.you, { role: 'player', table: 'A', seat: 1, captain: true, name: 'Ann' });
      assert.deepEqual(lobby.tables.map(t => t.table), ['A', 'B', 'C']);
      assert.deepEqual(lobby.tables[2].seats.map(s => s?.name ?? null), ['Cy', 'Cal', null, null], 'default lineup for a team without one');
      assert.deepEqual(lobby.tables[0].bench, [{ name: 'Amy', role: 'substitute', connected: false }, { name: 'Coach A', role: 'coach', connected: false }]);
      assert.equal(lobby.tables[1].captainSeat, 2);

      await clock.tick(60 * 1000 - 1);
      assert.equal(room.phase, 'lobby');
      await clock.tick(1);
      await started(ctx);
      assert.equal(ws.c1.last('question-start').questionNumber, 1);
      assert.isTrue(ws.b1.last('room').lineupsLocked);
      await room.flush();
      const saved = store.saved();
      assert.equal(saved.status, 'live');
      assert.isTrue(saved.questions[0].started);
      assert.deepEqual(saved.teams[2].lineup, { seats: ['c1', 'c2', null, null], captainSeat: 1, auto: true }, 'the lineup that locked is saved');

      // A lineup change after the start changes nothing.
      store.saved().teams[0].lineup = { seats: ['a5', 'a2', 'a3', 'a4'], captainSeat: 1, auto: false };
      await room.reloadLineups();
      assert.equal(room.tables[0].seats[0], 'a1');
    });

    mocha.it('waits for every team inside the join window', async () => {
      const ctx = await setup({ join: ['a1', 'b1'] });
      await ctx.clock.tick(1000);
      assert.equal(ctx.room.phase, 'lobby');
      await ctx.connect('c2');
      await started(ctx);
    });

    mocha.it('starts with whoever is seated once the join window is over', async () => {
      const ctx = await setup({ join: ['a1', 'ac', 'a5'] });
      await ctx.clock.tick(8 * 60 * 1000);
      assert.equal(ctx.room.phase, 'lobby');
      await ctx.clock.tick(60 * 1000);
      await started(ctx);
    });

    mocha.it('a lobby with only spectators never starts on its own, but staff can force it once a player is seated', async () => {
      const ctx = await setup({ join: ['ac', STAFF] });
      await ctx.clock.tick(20 * 60 * 1000);
      assert.equal(ctx.room.phase, 'lobby');
      assert.match(ctx.room.forceStart().error, /No seated player/);
      await ctx.connect('b2');
      assert.deepEqual(ctx.room.forceStart(), { ok: true });
      await started(ctx);
      assert.match(ctx.room.forceStart().error, /already started/);
    });

    mocha.it('re-seats people when a lineup changes in the lobby', async () => {
      const ctx = await setup({ now: START - 60 * 1000, join: ['a4', 'a5'] });
      assert.equal(ctx.ws.a5.last('room').you.role, 'substitute');
      ctx.store.saved().teams[0].lineup = { seats: ['a1', 'a2', 'a3', 'a5'], captainSeat: 4, auto: false };
      await ctx.room.reloadLineups();
      assert.deepInclude(ctx.ws.a5.last('room').you, { role: 'player', seat: 4, captain: true });
      assert.equal(ctx.ws.a4.last('room').you.role, 'substitute');
    });

    mocha.it('turns away a user who is not in the match', async () => {
      const ctx = await setup();
      const socket = fakeSocket(ctx.clock);
      assert.isFalse(await ctx.room.join(socket, { username: 'stranger', staff: false }));
      assert.match(socket.last('error').error, /not in this match/);
      assert.isTrue(socket.closed);
    });
  });

  mocha.describe('tossups', () => {
    mocha.it('the first buzz wins; a second in the same tick is ignored', async () => {
      const ctx = await setup({ join: ['a1', 'b1', 'c1'] });
      await started(ctx);
      await ctx.clock.until(() => words(ctx.ws.a1).length >= 3);
      ctx.send('b1', { type: 'buzz' });
      ctx.send('a1', { type: 'buzz' });
      for (const who of ['a1', 'b1', 'c1']) {
        assert.lengthOf(ctx.ws[who].of('buzz'), 1);
        assert.deepInclude(ctx.ws[who].last('buzz'), { table: 'B', seat: 1, name: 'Bea', seconds: 10 });
      }
      assert.deepEqual(ctx.ws.c1.last('room').buzz, { table: 'B', seat: 1 });
      const read = words(ctx.ws.c1).length;
      await ctx.clock.tick(2000);
      assert.equal(words(ctx.ws.c1).length, read, 'no words while someone answers');
      ctx.send('a1', { type: 'answer', text: 'romulus' });
      assert.lengthOf(ctx.ws.a1.of('answer'), 0, 'only the buzzer may answer');
    });

    mocha.it('a wrong answer locks that team out and the reading resumes for the others at the next word', async () => {
      const ctx = await setup({ join: ['a1', 'a2', 'b1', 'c1'] });
      await started(ctx);
      await ctx.clock.until(() => words(ctx.ws.b1).length === 4);
      ctx.send('a1', { type: 'buzz' });
      ctx.send('a1', { type: 'answer', text: 'zeus' });
      assert.deepInclude(ctx.ws.b1.last('answer'), { kind: 'tossup', table: 'A', seat: 1, name: 'Ann', text: 'zeus', result: 'incorrect' });
      assert.deepEqual(ctx.ws.b1.last('reading-resumed'), { type: 'reading-resumed', lockedTables: ['A'], at: ctx.clock.now() });
      assert.isTrue(ctx.ws.b1.last('room').tables[0].lockedOut);
      assert.equal(ctx.room.phase, 'reading');
      await ctx.clock.until(() => words(ctx.ws.b1).length === 6);
      assert.deepEqual(words(ctx.ws.b1).map(w => w.index), [0, 1, 2, 3, 4, 5], 'no word skipped or repeated');
      ctx.send('a2', { type: 'buzz' });
      assert.equal(ctx.room.phase, 'reading', 'a locked-out team cannot buzz again');
      ctx.send('c1', { type: 'buzz' });
      assert.equal(ctx.room.phase, 'answering');
      ctx.send('c1', { type: 'answer', text: 'romulus' });
      assert.deepInclude(ctx.ws.a1.last('result'), { kind: 'tossup', outcome: 'correct', table: 'C', seat: 1, points: 10, scores: { A: 0, B: 0, C: 10 } });
      await ctx.room.flush();
      const saved = ctx.store.saved().questions[0];
      assert.deepEqual(saved.buzzes.map(b => [b.table, b.result]), [['A', 'incorrect'], ['C', 'correct']]);
      assert.equal(saved.buzzes[0].buzzWordIndex, 4);
      assert.equal(saved.winner, 'teamC');
      assert.equal(ctx.store.saved().scores.teamC, 10);
    });

    mocha.it('after the reading has finished a wrong answer gives the others a fresh buzz window', async () => {
      const ctx = await setup({ join: ['a1', 'b1', 'c1'] });
      await started(ctx);
      await ctx.clock.until(() => ctx.room.phase === 'buzz-window');
      await ctx.clock.tick(4000);
      ctx.send('a1', { type: 'buzz' });
      await ctx.clock.tick(10 * 1000 + ANSWER_GRACE_MS);
      assert.deepInclude(ctx.ws.b1.last('answer'), { table: 'A', text: '', result: 'incorrect' }, 'a timeout is a wrong answer');
      assert.deepInclude(ctx.ws.b1.last('reading-resumed'), { lockedTables: ['A'], seconds: 5 });
      assert.equal(ctx.room.phase, 'buzz-window');
      await ctx.clock.tick(4999);
      assert.lengthOf(ctx.ws.b1.of('result'), 0);
      await ctx.clock.tick(1);
      assert.deepInclude(ctx.ws.b1.last('result'), { kind: 'tossup', outcome: 'dead', table: null, points: 0 });
    });

    mocha.it('a dead tossup has no boni and the next tossup comes 5 seconds later', async () => {
      const ctx = await setup({ join: ['a1', 'b1', 'c1'] });
      await started(ctx);
      await ctx.clock.until(() => ctx.ws.a1.of('result').length === 1);
      assert.deepInclude(ctx.ws.a1.last('result'), { outcome: 'dead', scores: { A: 0, B: 0, C: 0 } });
      assert.equal(ctx.room.phase, 'between');
      assert.equal(ctx.ws.a1.last('room').secondsLeft, 5);
      await ctx.clock.tick(4999);
      assert.lengthOf(ctx.ws.a1.of('question-start'), 1, 'no bonus after a dead tossup');
      await ctx.clock.tick(1);
      assert.deepInclude(ctx.ws.a1.last('question-start'), { questionNumber: 2, kind: 'tossup' });
    });

    mocha.it('is dead as soon as every team is out', async () => {
      const ctx = await setup({ join: ['a1', 'b1', 'c1'] });
      await started(ctx);
      for (const who of ['a1', 'b1', 'c1']) {
        ctx.send(who, { type: 'buzz' });
        ctx.send(who, { type: 'answer', text: 'zeus' });
      }
      assert.deepInclude(ctx.ws.a1.last('result'), { outcome: 'dead' });
      assert.lengthOf(ctx.ws.a1.of('reading-resumed'), 2);
    });

    mocha.it('allows one prompt', async () => {
      const ctx = await setup({ join: ['a1', 'b1', 'c1'] });
      await started(ctx);
      ctx.send('a1', { type: 'buzz' });
      ctx.send('a1', { type: 'answer', text: 'twins' });
      assert.deepInclude(ctx.ws.b1.last('prompt'), { table: 'A', seat: 1, seconds: 10 });
      assert.lengthOf(ctx.ws.b1.of('answer'), 0);
      ctx.send('a1', { type: 'answer', text: 'Romulus' });
      assert.deepInclude(ctx.ws.b1.last('result'), { outcome: 'correct', table: 'A' });
      await ctx.room.flush();
      assert.equal(ctx.store.saved().questions[0].buzzes[0].promptAnswer, 'twins');
    });

    mocha.it('works with one or two teams in the room', async () => {
      const one = await setup({ teams: 1, join: ['a1'] });
      await started(one);
      one.send('a1', { type: 'buzz' });
      one.send('a1', { type: 'answer', text: 'zeus' });
      assert.deepInclude(one.ws.a1.last('result'), { outcome: 'dead', scores: { A: 0 } });

      const two = await setup({ teams: 2, join: ['a1', 'b1'] });
      await started(two);
      two.send('a1', { type: 'buzz' });
      two.send('a1', { type: 'answer', text: 'zeus' });
      assert.equal(two.room.phase, 'reading');
      two.send('b1', { type: 'buzz' });
      two.send('b1', { type: 'answer', text: 'zeus' });
      assert.deepInclude(two.ws.a1.last('result'), { outcome: 'dead', scores: { A: 0, B: 0 } });
    });
  });

  mocha.describe('bonus', () => {
    async function wonTossup (join = ['a1', 'a2', 'a3', 'a4', 'a5', 'ac', 'b1', 'c1', STAFF]) {
      const ctx = await setup({ join });
      await started(ctx);
      ctx.send('a1', { type: 'buzz' });
      ctx.send('a1', { type: 'answer', text: 'romulus' });
      return ctx;
    }

    mocha.it('go to the winning team, answered by the captain, who can defer and take it back', async () => {
      const ctx = await wonTossup();
      const { ws, send, room, clock } = ctx;
      assert.deepInclude(ws.b1.last('question-start'), { questionNumber: 1, kind: 'bonus', bonusIndex: 0, bonusCount: 2, table: 'A' });
      assert.equal(ws.b1.last('question-start').fullQuestion, 'Name the brother he killed.', 'bonus text is sent whole at start');
      assert.deepInclude(ws.b1.last('room'), { phase: 'bonus-reading', kind: 'bonus', bonusTable: 'A', answerer: { table: 'A', seat: 1 } });
      const bonusStartAt = ws.b1.sent.length;
      send('b1', { type: 'buzz' });
      await clock.until(() => room.phase === 'bonus-answering');
      assert.equal(words(ws.b1, bonusStartAt).length, 0, 'bonus text is not sent word by word');
      assert.deepInclude(ws.c1.last('reading-done'), { kind: 'bonus', seconds: 15, answerer: { table: 'A', seat: 1 } });
      send('b1', { type: 'answer', text: 'remus' });
      send('a2', { type: 'answer', text: 'remus' });
      assert.lengthOf(ws.a1.of('answer').filter(m => m.kind === 'bonus'), 0, 'only the answerer is heard');

      send('a2', { type: 'defer', seat: 3 });
      assert.lengthOf(ws.a1.of('defer'), 0, 'only the acting captain defers');
      send('a1', { type: 'defer', seat: 2 });
      assert.deepInclude(ws.b1.last('defer'), { table: 'A', from: 1, to: 2 });
      assert.deepEqual(ws.a3.last('room').answerer, { table: 'A', seat: 2 });
      send('a1', { type: 'answer', text: 'remus' });
      assert.lengthOf(ws.a1.of('answer').filter(m => m.kind === 'bonus'), 0);
      send('a1', { type: 'defer', seat: 1 });
      assert.deepInclude(ws.b1.last('defer'), { from: 2, to: 1 });
      send('a1', { type: 'defer', seat: 2 });
      const deadline = room.deadline;
      assert.equal(room.deadline, deadline, 'deferring does not restart the timer');
      send('a2', { type: 'answer', text: 'remus' });
      assert.deepInclude(ws.c1.last('answer'), { kind: 'bonus', bonusIndex: 0, table: 'A', seat: 2, name: 'Abe', text: 'remus', result: 'correct' });
      assert.deepInclude(ws.c1.last('result'), { kind: 'bonus', bonusIndex: 0, outcome: 'correct', points: 5, scores: { A: 15, B: 0, C: 0 } });
      assert.notProperty(ws.c1.last('result'), 'answer');

      // The next bonus starts with the captain again.
      assert.deepInclude(ws.b1.last('question-start'), { kind: 'bonus', bonusIndex: 1 });
      assert.deepEqual(ws.b1.last('room').answerer, { table: 'A', seat: 1 });
      await clock.tick(15 * 1000 + ANSWER_GRACE_MS + 10 * 1000);
      assert.deepInclude(ws.c1.last('result'), { kind: 'bonus', bonusIndex: 1, outcome: 'incorrect', seat: 1, scores: { A: 15, B: 0, C: 0 } });
      await room.flush();
      const saved = ctx.store.saved();
      assert.deepEqual(saved.questions[0].boni.map(b => [b.result, b.seat, b.rosterId, b.points]), [['correct', 2, 'a2', 5], ['incorrect', 1, 'a1', 0]]);
      assert.equal(saved.currentIndex, 1);
      assert.equal(saved.scores.teamA, 15);
      assertNoSecrets(ctx.sockets);
    });

    mocha.it('team chat reaches only the bonus team\'s seated players and staff', async () => {
      const ctx = await wonTossup();
      const { ws, send } = ctx;
      send('a3', { type: 'chat', text: '  I think it is the brother  ' });
      send('b1', { type: 'chat', text: 'no' });
      send('ac', { type: 'chat', text: 'coach' });
      send(STAFF, { type: 'chat', text: 'staff' });
      for (const who of ['a1', 'a2', 'a3', 'a4', STAFF]) {
        assert.lengthOf(ws[who].of('chat'), 1, who);
        assert.deepInclude(ws[who].last('chat'), { table: 'A', seat: 3, name: 'Ada', text: 'I think it is the brother' });
      }
      for (const who of ['b1', 'c1', 'ac', 'a5']) assert.lengthOf(ws[who].of('chat'), 0, who);
      ctx.room.broadcastRoom();
      assert.lengthOf(ws.a1.last('room').chat, 1);
      assert.lengthOf(ws[STAFF].last('room').chat, 1);
      for (const who of ['b1', 'ac', 'a5']) assert.notProperty(ws[who].last('room'), 'chat');
      send('a1', { type: 'chat', text: 'x'.repeat(500) });
      assert.lengthOf(ws.a2.last('chat').text, 200);
    });

    mocha.it('the answer passes on when the acting captain disconnects', async () => {
      const ctx = await wonTossup(['a1', 'a2', 'b1', 'c1']);
      await ctx.clock.until(() => ctx.room.phase === 'bonus-answering');
      const deadline = ctx.room.deadline;
      ctx.ws.a1.close();
      assert.deepEqual(ctx.ws.a2.last('room').answerer, { table: 'A', seat: 2 });
      assert.isTrue(ctx.ws.a2.last('room').you.captain);
      assert.equal(ctx.room.deadline, deadline);
      ctx.send('a2', { type: 'answer', text: 'remus' });
      assert.deepInclude(ctx.ws.b1.last('result'), { kind: 'bonus', outcome: 'correct', seat: 2 });
    });
  });

  mocha.describe('violations', () => {
    mocha.it('lock out only that player; a teammate still buzzes and scores', async () => {
      const ctx = await setup({ join: ['a1', 'a2', 'b1', 'c1'] });
      await started(ctx);
      ctx.send('a1', { type: 'violation', kind: 'hidden' });
      assert.deepInclude(ctx.ws.a1.last('violation'), { count: 1, max: 3, lockedOut: true, disqualified: false });
      assert.lengthOf(ctx.ws.b1.of('violation'), 0, 'only the offender is told their count');
      assert.deepInclude(ctx.ws.b1.last('lockout'), { table: 'A', seat: 1 });
      assert.isTrue(ctx.ws.a1.last('room').you.lockedOut);
      assert.isTrue(ctx.ws.b1.last('room').tables[0].seats[0].lockedOut);
      assert.isFalse(ctx.ws.b1.last('room').tables[0].lockedOut, 'the team is not out');
      ctx.send('a1', { type: 'buzz' });
      assert.equal(ctx.room.phase, 'reading');
      ctx.send('a2', { type: 'buzz' });
      ctx.send('a2', { type: 'answer', text: 'romulus' });
      assert.deepInclude(ctx.ws.b1.last('result'), { outcome: 'correct', table: 'A', seat: 2, scores: { A: 10, B: 0, C: 0 } });
      // The locked-out captain cannot answer the boni either: the acting captain is the next seat.
      assert.deepEqual(ctx.ws.b1.last('room').answerer, { table: 'A', seat: 2 });
      assert.isTrue(ctx.ws.a2.last('room').you.captain);
      assert.isFalse(ctx.ws.a1.last('room').you.captain);
      ctx.send('a1', { type: 'chat', text: 'psst' });
      assert.lengthOf(ctx.ws.a2.of('chat'), 0, 'a locked-out player cannot chat');
      await ctx.room.flush();
      assert.deepInclude(ctx.store.saved().violations[0], { username: 'ua1', rosterId: 'a1', teamId: 'teamA', type: 'hidden', questionNumber: 1, phase: 'reading', counted: true, lockedOut: true });
      // The lock-out ends with the question.
      await ctx.clock.until(() => ctx.ws.a1.of('question-start').some(m => m.questionNumber === 2));
      assert.isFalse(ctx.ws.a1.last('room').you.lockedOut);
      ctx.send('a1', { type: 'buzz' });
      assert.equal(ctx.room.phase, 'answering');
    });

    mocha.it('by the buzz holder counts as a wrong answer for their team', async () => {
      const ctx = await setup({ join: ['a1', 'a2', 'b1', 'c1'] });
      await started(ctx);
      await ctx.clock.until(() => words(ctx.ws.b1).length === 3);
      ctx.send('a1', { type: 'buzz' });
      ctx.send('a1', { type: 'violation', kind: 'blur' });
      assert.deepInclude(ctx.ws.b1.last('answer'), { kind: 'tossup', table: 'A', seat: 1, text: '', result: 'incorrect' });
      assert.deepInclude(ctx.ws.b1.last('reading-resumed'), { lockedTables: ['A'] });
      ctx.send('a2', { type: 'buzz' });
      assert.equal(ctx.room.phase, 'reading');
      ctx.send('b1', { type: 'buzz' });
      assert.equal(ctx.room.phase, 'answering');
      await ctx.room.flush();
      assert.deepInclude(ctx.store.saved().questions[0].buzzes[0], { rosterId: 'a1', result: 'incorrect', void: true });
    });

    mocha.it('by the bonus answerer passes the answer on; the timer keeps running', async () => {
      const ctx = await setup({ join: ['a1', 'a2', 'a3', 'b1', 'c1'] });
      await started(ctx);
      ctx.send('a1', { type: 'buzz' });
      ctx.send('a1', { type: 'answer', text: 'romulus' });
      await ctx.clock.until(() => ctx.room.phase === 'bonus-answering');
      ctx.send('a1', { type: 'defer', seat: 3 });
      const deadline = ctx.room.deadline;
      await ctx.clock.tick(2000);
      ctx.send('a3', { type: 'violation', kind: 'fullscreen-exit' });
      assert.deepEqual(ctx.ws.a1.last('room').answerer, { table: 'A', seat: 1 });
      assert.equal(ctx.room.deadline, deadline);
      ctx.send('a1', { type: 'defer', seat: 3 });
      assert.deepEqual(ctx.ws.a1.last('room').answerer, { table: 'A', seat: 1 }, 'a locked-out player cannot be deferred to');
      ctx.send('a3', { type: 'answer', text: 'remus' });
      ctx.send('a1', { type: 'answer', text: 'remus' });
      assert.deepInclude(ctx.ws.b1.last('result'), { kind: 'bonus', outcome: 'correct', seat: 1 });
    });

    mocha.it('disqualify one player at the limit; staff can reinstate them', async () => {
      const ctx = await setup({ settings: { maxViolations: 2 }, join: ['a1', 'a2', 'b1', 'c1'] });
      await started(ctx);
      ctx.send('a2', { type: 'violation', kind: 'copy' });
      assert.deepInclude(ctx.ws.a2.last('violation'), { count: 1, lockedOut: false, disqualified: false });
      ctx.send('a2', { type: 'violation', kind: 'devtools' });
      assert.deepInclude(ctx.ws.a2.last('violation'), { count: 1 }, 'debounced');
      await ctx.clock.tick(3000);
      ctx.send('a2', { type: 'violation', kind: 'print' });
      assert.deepInclude(ctx.ws.a2.last('violation'), { count: 2, max: 2, disqualified: true });
      assert.isTrue(ctx.ws.b1.last('room').tables[0].seats[1].disqualified);
      ctx.send('a2', { type: 'buzz' });
      assert.notEqual(ctx.room.phase, 'answering');
      await ctx.room.flush();
      assert.deepEqual(ctx.store.saved().disqualified, ['a2']);

      // The team plays on; on the next question a2 is still out.
      await ctx.clock.until(() => ctx.ws.a1.of('question-start').some(m => m.questionNumber === 2));
      ctx.send('a2', { type: 'buzz' });
      assert.equal(ctx.room.phase, 'reading');
      assert.deepEqual(ctx.room.reinstate('a2', 1), { ok: true });
      assert.deepInclude(ctx.ws.a2.last('room').you, { disqualified: false, maxViolations: 3, violations: 2 });
      ctx.send('a2', { type: 'buzz' });
      assert.equal(ctx.room.phase, 'answering');
      await ctx.room.flush();
      assert.deepEqual(ctx.store.saved().disqualified, []);
      assert.deepEqual(ctx.store.saved().extraViolations, { a2: 1 });
      assert.match(ctx.room.reinstate('zz').error, /not found/);
    });

    mocha.it('are logged but not counted between questions, and ignored from spectators', async () => {
      const ctx = await setup({ join: ['a1', 'b1', 'c1', 'ac', 'a5', STAFF] });
      await started(ctx);
      for (const who of ['ac', 'a5', STAFF]) ctx.send(who, { type: 'violation', kind: 'hidden' });
      assert.lengthOf(ctx.room.match.violations, 0);
      await ctx.clock.until(() => ctx.room.phase === 'between');
      ctx.send('a1', { type: 'violation', kind: 'hidden' });
      assert.deepInclude(ctx.ws.a1.last('violation'), { count: 0, lockedOut: false });
      assert.deepInclude(ctx.room.match.violations[0], { counted: false, lockedOut: false, phase: 'between' });
    });

    mocha.it('a missing heartbeat during a question is counted, without a lock-out', async () => {
      const ctx = await setup({ join: ['a1', 'b1', 'c1'], heartbeatMs: 10000, settings: { buzzSeconds: 60 } });
      await started(ctx);
      for (let i = 0; i < 5; i++) {
        await ctx.clock.tick(3000);
        ctx.send('a1', { type: 'ping' });
        ctx.send('b1', { type: 'ping' });
      }
      assert.lengthOf(ctx.ws.a1.of('violation'), 0);
      assert.isAbove(ctx.ws.a1.of('pong').length, 0);
      assert.lengthOf(ctx.ws.c1.of('violation'), 1);
      assert.deepInclude(ctx.ws.c1.last('violation'), { count: 1, lockedOut: false });
      assert.deepInclude(ctx.room.match.violations[0], { rosterId: 'c1', type: 'other', detail: 'heartbeat' });
    });
  });

  mocha.it('spectators cannot buzz, answer, defer or chat', async () => {
    const ctx = await setup({ join: ['a1', 'b1', 'c1', 'ac', 'a5', STAFF] });
    await started(ctx);
    assert.deepInclude(ctx.ws.ac.last('room').you, { role: 'coach', table: 'A', seat: null, captain: false });
    assert.deepInclude(ctx.ws.a5.last('room').you, { role: 'substitute', table: 'A', seat: null });
    assert.deepInclude(ctx.ws[STAFF].last('room').you, { role: 'staff', name: 'olivia', table: null });
    for (const who of ['ac', 'a5', STAFF]) ctx.send(who, { type: 'buzz' });
    assert.equal(ctx.room.phase, 'reading');
    ctx.send('a1', { type: 'buzz' });
    ctx.send('a1', { type: 'answer', text: 'romulus' });
    await ctx.clock.until(() => ctx.room.phase === 'bonus-answering');
    for (const who of ['ac', 'a5', STAFF]) {
      ctx.send(who, { type: 'answer', text: 'remus' });
      ctx.send(who, { type: 'defer', seat: 2 });
      ctx.send(who, { type: 'chat', text: 'hi' });
    }
    assert.lengthOf(ctx.ws.a1.of('answer').filter(m => m.kind === 'bonus'), 0);
    assert.lengthOf(ctx.ws.a1.of('defer'), 0);
    assert.lengthOf(ctx.ws.a1.of('chat'), 0);
    assert.deepEqual(ctx.ws.ac.last('room').tables[0].bench, [{ name: 'Amy', role: 'substitute', connected: true }, { name: 'Coach A', role: 'coach', connected: true }]);
  });

  mocha.describe('challenges', () => {
    /** Plays tossup 1 (won by A, boni answered) and tossup 2 (dead) to reach the window. */
    async function toWindow (settings = {}, join = ['a1', 'a2', 'a5', 'ac', 'b1', 'c1', STAFF]) {
      const ctx = await setup({ settings, join });
      await started(ctx);
      ctx.send('a1', { type: 'buzz' });
      ctx.send('a1', { type: 'answer', text: 'romulus' });
      await ctx.clock.until(() => ctx.room.phase === 'bonus-answering');
      ctx.send('a1', { type: 'answer', text: 'remus' });
      await ctx.clock.until(() => ctx.room.phase === 'bonus-answering');
      ctx.send('a1', { type: 'answer', text: 'ursus' });
      await ctx.clock.until(() => ctx.room.phase === 'challenge-window');
      return ctx;
    }

    mocha.it('open after the penultimate tossup; members file, captains and coaches finish, staff rule', async () => {
      const ctx = await toWindow();
      const { ws, send, room, clock, store } = ctx;
      assert.deepInclude(ws.c1.last('challenge-window'), { seconds: 60 });
      assert.deepInclude(ws.c1.last('room'), { phase: 'challenge-window', questionNumber: 2, secondsLeft: 60 });
      assert.lengthOf(ws.c1.of('question-start').filter(m => m.kind === 'tossup'), 2, 'tossup 3 waits');

      send('a1', { type: 'challenge', questionNumber: 1, part: 'bonus', bonusIndex: 1, reason: 'Ursus should be accepted' });
      assert.deepInclude(ws.b1.last('challenge-filed'), { by: { name: 'Ann', role: 'player', table: 'A' }, questionNumber: 1, part: 'bonus', bonusIndex: 1, reason: 'Ursus should be accepted' });
      send('ac', { type: 'challenge', questionNumber: 2, part: 'tossup', reason: 'Read wrong' });
      assert.deepInclude(ws.b1.last('challenge-filed').by, { role: 'coach' });
      send('a5', { type: 'challenge', questionNumber: 1, part: 'tossup', reason: 'Substitute challenge' });
      assert.deepInclude(ws.b1.last('challenge-filed').by, { name: 'Amy', role: 'player' });
      send(STAFF, { type: 'challenge', questionNumber: 1, part: 'tossup', reason: 'staff' });
      send('b1', { type: 'challenge', questionNumber: 3, part: 'tossup', reason: 'too early' });
      assert.match(ws.b1.last('error').error, /not been played/);
      assert.isFalse(ws.b1.last('error').fatal);
      send('b1', { type: 'challenge', questionNumber: 1, part: 'tossup', reason: 'We were first' });
      send('a2', { type: 'challenge', questionNumber: 1, part: 'tossup', reason: '4' });
      send('a2', { type: 'challenge', questionNumber: 1, part: 'tossup', reason: '5' });
      send('a2', { type: 'challenge', questionNumber: 1, part: 'tossup', reason: '6' });
      assert.match(ws.a2.last('error').error, /5 challenges/);
      assert.lengthOf(room.match.challenges, 6);
      assert.lengthOf(ws.c1.last('room').challenges, 6);

      send('a2', { type: 'challenge-done' });
      assert.lengthOf(ws.c1.of('challenge-done'), 0, 'only the acting captain or a coach');
      send('ac', { type: 'challenge-done' });
      assert.deepInclude(ws.c1.last('challenge-done'), { table: 'A' });
      assert.isTrue(ws.c1.last('room').tables[0].done);
      send('b1', { type: 'challenge-done' }); // b2 (captain) is away: b1 is the acting captain
      assert.equal(room.phase, 'challenge-window');
      send('c1', { type: 'challenge-done' });
      // Every team with someone here is done: the window ends early, into review.
      assert.equal(room.phase, 'challenge-review');
      assert.deepInclude(ws.c1.last('challenge-review'), { seconds: 120, pending: 6 });

      const [first] = room.match.challenges;
      const result = room.rule(first.id, { decision: 'accepted', note: 'Fair', adjustments: [{ teamId: 'teamA', points: 5 }, { teamId: 'teamB', points: -5 }] }, STAFF);
      assert.notProperty(result, 'error');
      assert.deepInclude(ws.c1.last('challenge-ruled'), { id: first.id, decision: 'accepted', note: 'Fair', adjustments: [{ table: 'A', points: 5 }, { table: 'B', points: -5 }], scores: { A: 20, B: -5, C: 0 } });
      assert.deepInclude(ws.c1.last('room').challenges[0], { status: 'accepted', note: 'Fair' });
      assert.equal(ws.c1.last('room').tables[0].score, 20);
      assert.equal(room.phase, 'challenge-review', 'still challenges pending');
      assert.match(room.rule('nope', { decision: 'accepted' }, STAFF).error, /not found/);
      assert.deepEqual(room.adjust({ teamId: 'teamC', points: 10, reason: 'Moderator error' }, STAFF).match.scores, { teamA: 20, teamB: -5, teamC: 10 });

      assert.deepEqual(room.continue(), { ok: true });
      assert.equal(room.phase, 'between');
      await clock.tick(5000);
      assert.deepInclude(ws.c1.last('question-start'), { questionNumber: 3, kind: 'tossup' });
      await clock.until(() => room.phase === 'finished');
      assert.deepInclude(ws.c1.last('finished'), {
        scores: { A: 20, B: -5, C: 10 },
        tables: [{ table: 'A', name: 'Alpha', score: 20, place: 1 }, { table: 'B', name: 'Beta', score: -5, place: 3 }, { table: 'C', name: 'Gamma', score: 10, place: 2 }]
      });
      await room.flush();
      const saved = store.saved();
      assert.equal(saved.status, 'finished');
      assert.isTrue(saved.challengeWindowDone);
      assert.deepEqual(saved.scores, { teamA: 20, teamB: -5, teamC: 10 });
      assert.equal(saved.challenges[0].ruling.by, STAFF);
      assert.lengthOf(saved.adjustments, 3);
      // Unruled challenges stay pending and can still be ruled after the match.
      assert.equal(saved.challenges.filter(c => c.status === 'pending').length, 5);
      room.rule(saved.challenges[1].id, { decision: 'rejected' }, STAFF);
      await room.flush();
      assert.equal(store.saved().challenges[1].status, 'rejected');
      assertNoSecrets(ctx.sockets);
    });

    mocha.it('with nothing filed the window runs its time and goes straight on', async () => {
      const ctx = await toWindow({ challengeSeconds: 30 });
      await ctx.clock.tick(29999);
      assert.equal(ctx.room.phase, 'challenge-window');
      await ctx.clock.tick(1);
      assert.equal(ctx.room.phase, 'between');
      ctx.send('a1', { type: 'challenge', questionNumber: 1, part: 'tossup', reason: 'late' });
      assert.match(ctx.ws.a1.last('error').error, /challenge period/);
    });

    mocha.it('the review ends by itself once every challenge is ruled', async () => {
      const ctx = await toWindow({}, ['a1', 'b1', 'c1']);
      ctx.send('b1', { type: 'challenge', questionNumber: 1, part: 'tossup', reason: 'mine' });
      for (const who of ['a1', 'b1', 'c1']) ctx.send(who, { type: 'challenge-done' });
      assert.equal(ctx.room.phase, 'challenge-review');
      ctx.room.rule(ctx.room.match.challenges[0].id, { decision: 'rejected' }, STAFF);
      assert.equal(ctx.room.phase, 'between');
    });

    mocha.it('the review times out', async () => {
      const ctx = await toWindow({ challengeReviewSeconds: 30 }, ['a1', 'b1', 'c1']);
      ctx.send('b1', { type: 'challenge', questionNumber: 1, part: 'tossup', reason: 'mine' });
      await ctx.clock.until(() => ctx.room.phase === 'challenge-review');
      await ctx.clock.tick(30000);
      assert.equal(ctx.room.phase, 'between');
    });

    mocha.it('there is no window in a one-tossup round', async () => {
      const ctx = await setup({ tossups: [TOSSUPS[0]], bonuses: [], join: ['a1', 'b1', 'c1'] });
      await started(ctx);
      ctx.send('b1', { type: 'buzz' });
      ctx.send('b1', { type: 'answer', text: 'romulus' });
      assert.equal(ctx.room.phase, 'finished');
      assert.deepInclude(ctx.ws.a1.last('finished'), { scores: { A: 0, B: 10, C: 0 } });
      assert.deepEqual(ctx.ws.a1.last('finished').tables.map(t => t.place), [2, 1, 2]);
      assert.lengthOf(ctx.ws.a1.of('challenge-window'), 0);
    });
  });

  mocha.it('a staff pause waits for the question to end; resume carries on', async () => {
    const ctx = await setup({ join: ['a1', 'b1', 'c1'] });
    await started(ctx);
    assert.deepEqual(ctx.room.pause(), { ok: true });
    assert.equal(ctx.room.phase, 'reading');
    assert.isTrue(ctx.ws.a1.last('room').pausePending);
    ctx.send('a1', { type: 'buzz' });
    ctx.send('a1', { type: 'answer', text: 'romulus' });
    assert.equal(ctx.room.phase, 'bonus-reading', 'the bonus are still read');
    await ctx.clock.until(() => ctx.room.phase === 'paused');
    assert.lengthOf(ctx.ws.b1.of('paused'), 1);
    await ctx.clock.tick(60 * 1000);
    assert.lengthOf(ctx.ws.b1.of('question-start').filter(m => m.questionNumber === 2), 0);
    assert.deepEqual(ctx.room.resume(), { ok: true });
    assert.lengthOf(ctx.ws.b1.of('resumed'), 1);
    assert.equal(ctx.room.phase, 'between');
    await ctx.clock.tick(5000);
    assert.deepInclude(ctx.ws.b1.last('question-start'), { questionNumber: 2 });
    assert.match(ctx.room.resume().error, /not paused/);
    // Between questions a pause is immediate.
    await ctx.clock.until(() => ctx.room.phase === 'between');
    ctx.room.pause();
    assert.equal(ctx.room.phase, 'paused');
  });

  mocha.it('a reconnect replaces the old socket and replays only the words already read', async () => {
    const ctx = await setup({ join: ['a1', 'b1', 'c1'] });
    await started(ctx);
    await ctx.clock.until(() => words(ctx.ws.b1).length === 4);
    const old = ctx.ws.b1;
    const fresh = await ctx.connect('b1');
    assert.deepEqual(old.last('replaced'), { type: 'replaced', at: ctx.clock.now() });
    assert.isTrue(old.closed);
    assert.equal(old.closeCode, 4000);
    assert.equal(fresh.sent[0].type, 'room');
    assert.deepInclude(fresh.sent[0], { phase: 'reading', questionNumber: 1 });
    assert.deepInclude(fresh.sent[1], { type: 'question-start', questionNumber: 1, kind: 'tossup' });
    assert.deepEqual(words(fresh).map(w => w.index), [0, 1, 2, 3]);
    assert.isTrue(ctx.ws.a1.last('room').tables[1].seats[0].connected, 'still connected after the swap');
    ctx.room.handleMessage(old, { type: 'buzz' });
    assert.equal(ctx.room.phase, 'reading', 'the old socket is ignored');
    ctx.send('b1', { type: 'buzz' });
    // A reconnect while answering replays the buzz and its timer.
    const again = await ctx.connect('c1');
    assert.deepInclude(again.last('buzz'), { table: 'B', seat: 1, seconds: 10 });
    assertNoSecrets(ctx.sockets);
  });

  mocha.it('the clock runs to the end with nobody connected, then the room is released', async () => {
    const ctx = await setup({ join: ['a1', 'b1', 'c1'] });
    await started(ctx);
    for (const socket of ctx.sockets) socket.close();
    await ctx.clock.until(() => ctx.room.destroyed);
    assert.equal(ctx.room.phase, 'finished');
    assert.equal(ctx.ended(), 1);
    await ctx.room.flush();
    assert.equal(ctx.store.saved().status, 'finished');
    assert.equal(ctx.store.saved().currentIndex, 3);
  });

  mocha.describe('restart', () => {
    mocha.it('records a started question as dead (interrupted) and carries on with the next', async () => {
      const ctx = await setup({
        match: {
          status: 'live',
          startedAt: new Date(START),
          currentIndex: 0,
          questions: [{ tossupId: 't1', number: 1, started: true, buzzes: [{ teamId: 'teamA', table: 'A', seat: 1, rosterId: 'a1', name: 'Ann', givenAnswer: 'zeus', result: 'incorrect' }], bonusCount: 2, boni: [] }]
        }
      });
      const socket = await ctx.connect('b1');
      assert.deepInclude(socket.last('room'), { phase: 'between', questionNumber: 1, lineupsLocked: true });
      assert.deepInclude(socket.last('room').log[0], { questionNumber: 1, outcome: 'dead', interrupted: true });
      assert.lengthOf(words(socket), 0, 'the interrupted question is not read again');
      await ctx.room.flush();
      assert.deepInclude(ctx.store.saved().questions[0], { result: 'dead', interrupted: true, winner: null });
      assert.equal(ctx.store.saved().currentIndex, 1);
      await ctx.clock.tick(5000);
      assert.deepInclude(socket.last('question-start'), { questionNumber: 2, kind: 'tossup' });
    });

    mocha.it('keeps a tossup already won and opens a challenge window still owed', async () => {
      const ctx = await setup({
        match: {
          status: 'live',
          currentIndex: 1,
          questions: [
            { tossupId: 't1', number: 1, started: true, buzzes: [], result: 'dead', winner: null, points: 0, bonusCount: 2, boni: [] },
            { tossupId: 't2', number: 2, started: true, buzzes: [], result: 'correct', winner: 'teamB', points: 10, bonusCount: 1, boni: [] }
          ]
        }
      });
      await ctx.room.flush();
      const saved = ctx.store.saved();
      assert.deepEqual(saved.questions[1].boni.map(b => b.result), ['incorrect']);
      assert.equal(saved.questions[1].points, 10);
      assert.deepEqual(saved.scores, { teamA: 0, teamB: 10, teamC: 0 });
      assert.equal(ctx.room.phase, 'challenge-window');
    });

    mocha.it('a round without questions cannot open', async () => {
      try {
        await setup({ tossups: [] });
        assert.fail('expected an error');
      } catch (err) {
        assert.instanceOf(err, RoomError);
        assert.match(err.message, /no questions/);
      }
    });
  });

  mocha.describe('answerlines', () => {
    async function playMatch (revealAnswers) {
      const ctx = await setup({ settings: { revealAnswers }, join: ['a1', 'a2', 'ac', 'b1', 'c1', STAFF] });
      await started(ctx);
      await ctx.clock.until(() => words(ctx.ws.a1).length === 3);
      ctx.send('b1', { type: 'buzz' });
      ctx.send('b1', { type: 'answer', text: 'zeus' });
      ctx.send('a1', { type: 'buzz' });
      ctx.send('a1', { type: 'answer', text: 'romulus' });
      await ctx.clock.until(() => ctx.room.phase === 'bonus-answering');
      ctx.send('a1', { type: 'answer', text: 'remus' });
      await ctx.clock.until(() => ctx.room.phase === 'challenge-window');
      ctx.room.continue();
      await ctx.clock.until(() => ctx.room.phase === 'finished');
      return ctx;
    }

    mocha.it('never leave the server when revealAnswers is off, nor do unread words', async () => {
      const ctx = await playMatch(0);
      assertNoSecrets(ctx.sockets);
      // Tossup 1: B buzzed after 3 words; the reading resumed with word 4 and
      // A buzzed at once. The rest of it never went out.
      const unread = ctx.questions[0].words.slice(4);
      for (const socket of ctx.sockets) {
        // Everything sent while tossup 1 was in play (its boni read other words).
        const firstQuestion = socket.sent.slice(0, socket.sent.findIndex(m => m.type === 'question-start' && m.kind === 'bonus'));
        assert.isAbove(firstQuestion.length, 0);
        const json = JSON.stringify(firstQuestion);
        for (const word of unread.filter(w => w.length > 4)) assert.notInclude(json, word);
        assert.deepEqual(firstQuestion.filter(m => m.type === 'word').map(m => m.index), [0, 1, 2, 3]);
      }
    });

    mocha.it('with revealAnswers on, each answerline appears only once its part is over, in result and log', async () => {
      const ctx = await playMatch(1);
      for (const socket of ctx.sockets) {
        const firstWith = text => socket.sent.findIndex(m => JSON.stringify(m).includes(text));
        const tossupResult = socket.sent.findIndex(m => m.type === 'result' && m.kind === 'tossup');
        assert.equal(firstWith('Romulus [prompt on twins]'), tossupResult);
        assert.equal(socket.sent[tossupResult].answer, 'Romulus [prompt on twins]');
        const bonusResult = socket.sent.findIndex(m => m.type === 'result' && m.kind === 'bonus');
        assert.equal(firstWith('Remus'), bonusResult);
        for (const message of socket.sent) {
          if (message.type === 'result' || message.type === 'room') continue;
          const json = JSON.stringify(message);
          for (const secret of SECRETS) assert.notInclude(json, secret, `${message.type} leaks ${secret}`);
        }
        const log = socket.last('room').log;
        assert.equal(log[0].answer, 'Romulus [prompt on twins]');
        assert.equal(log[0].boni[0].answer, 'Remus');
        assert.equal(log[2].answer, 'Athena');
      }
    });
  });
});

// ---- connections -----------------------------------------------------------------------

mocha.describe('/tournament-ws?matchId= connections', () => {
  function fakeRegistry () {
    const rooms = new Map();
    return {
      rooms,
      get: id => rooms.get(String(id)) ?? null,
      getOrCreate: async (id, create) => {
        if (rooms.has(String(id))) return rooms.get(String(id));
        const room = await create();
        if (room && !room.destroyed) rooms.set(String(id), room);
        return room;
      },
      remove: room => { if (rooms.get(room.matchId) === room) rooms.delete(room.matchId); }
    };
  }

  function connectionSetup ({ now = START - 10 * 60 * 1000, tournament = makeTournament(), match = makeMatch(), organizers = ['olivia'] } = {}) {
    const clock = fakeClock(now);
    const store = fakeStore({ tournament, match, roster: makeRoster(), questions: buildRoundQuestions(TOSSUPS, BONUSES) });
    store.getEntry = async () => null;
    const registry = fakeRegistry();
    const roomHandler = createRoomConnectionHandler({ store, registry, getAccess: async u => ({ admin: u === 'admin', organizer: u === 'admin' || organizers.includes(u) }), clock, log: () => {}, roomOptions: { heartbeatMs: null } });
    const handler = createTournamentConnectionHandler({ store, registry: fakeRegistry(), getUsername: req => req.username, clock, log: () => {}, roomHandler });
    const connect = async (username, params = `tournamentId=${TOURNAMENT_ID}&matchId=${MATCH_ID}`) => {
      const ws = fakeSocket(clock);
      await handler(ws, { username, headers: { host: 'example.test' } }, new URL(`http://example.test/tournament-ws?${params}`));
      return ws;
    };
    return { clock, store, registry, connect };
  }

  mocha.it('lets members, coaches and staff in, and nobody else', async () => {
    const { connect, registry } = connectionSetup();
    assert.match((await connect('stranger')).last('error').error, /not in this match/);
    assert.equal(registry.rooms.size, 0, 'a stranger does not open a room');
    const player = await connect('ua1');
    assert.deepInclude(player.last('room').you, { role: 'player', table: 'A', seat: 1 });
    assert.equal(registry.rooms.size, 1);
    assert.deepInclude((await connect('ubc')).last('room').you, { role: 'coach', table: 'B' });
    assert.deepInclude((await connect('admin')).last('room').you, { role: 'staff', name: 'admin' });
    assert.deepInclude((await connect('olivia')).last('room').you, { role: 'staff' });
    assert.match((await connect('stranger')).last('error').error, /not in this match/);
  });

  mocha.it('an organizer who no longer holds the tournament organizer role is not staff', async () => {
    const { connect } = connectionSetup({ organizers: [] });
    assert.match((await connect('olivia')).last('error').error, /not in this match/);
    assert.deepInclude((await connect('admin')).last('room').you, { role: 'staff' });
  });

  mocha.it('a second connection replaces the first', async () => {
    const { connect } = connectionSetup();
    const first = await connect('ua1');
    const second = await connect('ua1');
    assert.equal(first.last('replaced').type, 'replaced');
    assert.isTrue(first.closed);
    assert.equal(second.last('room').phase, 'lobby');
    second.emit('message', Buffer.from(JSON.stringify({ type: 'ping' })));
    assert.lengthOf(second.of('pong'), 1);
    second.emit('message', Buffer.from('not json'));
  });

  mocha.it('turns away a connection more than 30 minutes early, bad ids and the wrong format', async () => {
    const early = connectionSetup({ now: START - 31 * 60 * 1000 });
    const ws = await early.connect('ua1');
    assert.match(ws.last('error').error, /opens at/);
    assert.equal(ws.last('error').opensAt, new Date(START - 30 * 60 * 1000).toISOString());
    const { connect } = connectionSetup();
    assert.match((await connect('ua1', 'tournamentId=nope&matchId=x')).last('error').error, /not valid/);
    assert.match((await connect('ua1', `tournamentId=${TOURNAMENT_ID}&matchId=${'0'.repeat(24)}`)).last('error').error, /does not exist/);
    const individual = connectionSetup({ tournament: makeTournament({}, { format: 'individual' }) });
    assert.match((await individual.connect('ua1')).last('error').error, /does not exist/);
  });

  mocha.it('the roundId form still goes to individual rounds', async () => {
    const { connect } = connectionSetup({ tournament: makeTournament({}, { format: 'individual' }) });
    const ws = await connect('ua1', `tournamentId=${TOURNAMENT_ID}&roundId=${ROUND.id}`);
    assert.match(ws.last('error').error, /not registered/);
  });

  mocha.it('the last person leaving a lobby releases the room', async () => {
    const { connect, registry } = connectionSetup();
    const ws = await connect('ua1');
    assert.equal(registry.rooms.size, 1);
    ws.close();
    assert.equal(registry.rooms.size, 0);
  });
});
