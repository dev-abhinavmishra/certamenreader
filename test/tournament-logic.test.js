// Pure tournament rules, request validation and what each role is shown.

import {
  InputError, parseCreateTournament, parseOrganizerTransfer, parseRegister, parseRegrade, parseReinstate, parseRound, parseUpdateTournament, readSettings
} from '../server/tournament/input.js';
import {
  applyRegrade, computeScore, forfeitUnresolved, normalizeSettings, windowState, wordDelayMs
} from '../server/tournament/logic.js';
import { buildRoundQuestions } from '../server/tournament/questions.js';
import {
  accessOf, buildStandings, playerTournamentView, staffRole, staffTournamentView, tournamentSummary, visitorTournamentView
} from '../server/tournament/shape.js';
import { isVoiceAvailable } from '../server/tournament/voice.js';

import { assert } from 'chai';
import mocha from 'mocha';

const START = Date.parse('2026-11-14T15:00:00Z');
const MINUTE = 60 * 1000;

const TOURNAMENT = {
  _id: 'abc',
  name: 'Winter Open',
  description: 'For everyone',
  organizer: 'olivia',
  mode: 'text',
  answerMode: 'text',
  status: 'open',
  joinCode: 'SECRETCODE',
  settings: { readingSpeed: 70 },
  secretInternalField: 'never shown',
  rounds: [
    { id: 'r1', name: 'Round 1', setName: 'Private Set', packetNumber: 3, startsAt: new Date(START), joinWindowMinutes: 10, questionCount: 20, internal: 'x' },
    { id: 'r2', name: 'Round 2', setName: 'Private Set', packetNumber: 4, startsAt: new Date(START + 60 * MINUTE), joinWindowMinutes: 10, questionCount: 18 }
  ],
  createdAt: new Date(START - 1000),
  updatedAt: new Date(START - 1000)
};

const throwsInput = (fn, pattern) => assert.throws(fn, InputError, pattern);

mocha.describe('tournament rules', () => {
  mocha.it('join window: before, open and closed', () => {
    const round = { startsAt: new Date(START), joinWindowMinutes: 10 };
    assert.equal(windowState(round, START - 1), 'before');
    assert.equal(windowState(round, START), 'open');
    assert.equal(windowState(round, START + 10 * MINUTE - 1), 'open');
    assert.equal(windowState(round, START + 10 * MINUTE), 'closed');
    assert.equal(windowState({ startsAt: 'nonsense' }, START), 'closed');
    assert.equal(windowState({ startsAt: new Date(START).toISOString() }, START + 9 * MINUTE), 'open', 'default window of 10 minutes');
  });

  mocha.it('settings are clamped and defaulted', () => {
    assert.deepEqual(normalizeSettings({ readingSpeed: 500, buzzSeconds: -3, maxViolations: '9', tossupPoints: 12.4 }), {
      readingSpeed: 100, buzzSeconds: 1, answerSeconds: 10, bonusAnswerSeconds: 15, maxViolations: 3, tossupPoints: 12, bonusPoints: 5
    });
  });

  mocha.it('reads at the multiplayer pace', () => {
    assert.closeTo(wordDelayMs('word', 50), (Math.log(4) + 1) * 0.9 * 75, 1e-9);
    assert.isAbove(wordDelayMs('end.', 50), wordDelayMs('endx', 50));
    assert.isBelow(wordDelayMs('word', 100), wordDelayMs('word', 1));
  });

  mocha.it('bonus points only count with a correct tossup', () => {
    const questions = [
      { result: 'correct', points: 10, boni: [{ points: 5 }, { points: 5 }] },
      { result: 'incorrect', points: 0, boni: [{ points: 5 }] },
      null
    ];
    assert.equal(computeScore(questions), 20);
  });

  mocha.it('regrades a tossup or a bonus and recomputes the score', () => {
    const attempt = {
      questions: [
        { result: 'incorrect', points: 0, boni: [] },
        { result: 'correct', points: 10, boni: [{ result: 'incorrect', points: 0 }] }
      ]
    };
    const up = applyRegrade(attempt, { questionIndex: 0, result: 'correct' }, {});
    assert.equal(up.score, 20);
    assert.equal(attempt.questions[0].result, 'incorrect', 'the original is not changed');
    const bonus = applyRegrade(attempt, { questionIndex: 1, bonusIndex: 0, result: 'correct' }, { bonusPoints: 7 });
    assert.equal(bonus.score, 17);
    const down = applyRegrade(attempt, { questionIndex: 1, result: 'incorrect' }, {});
    assert.equal(down.score, 0);
    assert.property(applyRegrade(attempt, { questionIndex: 5, result: 'correct' }, {}), 'error');
    assert.property(applyRegrade(attempt, { questionIndex: 1, bonusIndex: 3, result: 'correct' }, {}), 'error');
  });

  mocha.it('resume rule: only a started, unresolved question is forfeited', () => {
    assert.isNull(forfeitUnresolved({ currentIndex: 2, questions: [{}, {}] }));
    const result = forfeitUnresolved({ currentIndex: 1, questions: [{ started: true, result: 'correct', points: 10, boni: [] }, { started: true, boni: [] }] });
    assert.equal(result.currentIndex, 2);
    assert.equal(result.questions[1].result, 'forfeited');
    assert.equal(result.score, 10);
  });

  mocha.it('pairs boni with their tossup, part by part', () => {
    const questions = buildRoundQuestions(
      [
        { _id: 2, number: 2, question: '<b>Second</b> tossup &amp; more', answer: 'B' },
        { _id: 1, number: 1, question_sanitized: 'First tossup', answer: 'A', acceptedAnswers: ['A'] }
      ],
      [
        { number: 3, tossupNumber: 1, leadin: 'Lead in.', parts: ['Part one', 'Part two'], answers: ['x', 'y'], acceptedAnswers: [['x'], ['y']] },
        { number: 2, parts: ['Old style'], answers: ['z'] },
        { number: 1, tossupNumber: 1, parts: ['Earlier bonus'], answers: ['w'] }
      ]
    );
    assert.deepEqual(questions.map(q => q.number), [1, 2]);
    assert.deepEqual(questions[0].words, ['First', 'tossup']);
    assert.deepEqual(questions[1].words, ['Second', 'tossup', '&', 'more']);
    assert.deepEqual(questions[0].boni.map(b => b.answer), ['w', 'x', 'y']);
    assert.deepEqual(questions[0].boni[1].words, ['Lead', 'in.', 'Part', 'one']);
    assert.deepEqual(questions[0].boni[2].acceptedAnswers, ['y']);
    assert.deepEqual(questions[1].boni.map(b => b.answer), ['z'], 'falls back to the bonus number');
  });
});

mocha.describe('tournament input validation', () => {
  mocha.it('accepts a plain create body with defaults', () => {
    assert.deepEqual(parseCreateTournament({ name: '  Winter Open ' }), { name: 'Winter Open', description: '', mode: 'text', answerMode: 'text' });
  });

  mocha.it('rejects objects, arrays and over-long strings where text is expected', () => {
    throwsInput(() => parseCreateTournament({ name: { $ne: '' } }), /must be text/);
    throwsInput(() => parseCreateTournament({ name: ['a'] }), /must be text/);
    throwsInput(() => parseCreateTournament({ name: 'x'.repeat(101) }), /at most/);
    throwsInput(() => parseCreateTournament({ name: '<script>' }), /< or >/);
    throwsInput(() => parseCreateTournament(null), /JSON object/);
    throwsInput(() => parseCreateTournament([]), /JSON object/);
    throwsInput(() => parseRegister({ code: { $gt: '' } }));
  });

  mocha.it('rejects voice while it is unavailable', () => {
    assert.isFalse(isVoiceAvailable());
    throwsInput(() => parseCreateTournament({ name: 'A', mode: 'voice' }), /^Voice tournaments are not available yet\.$/);
    throwsInput(() => parseUpdateTournament({ answerMode: 'voice' }), /not available/);
    throwsInput(() => parseCreateTournament({ name: 'A', mode: 'video' }), /"text" or "voice"/);
  });

  mocha.it('validates settings and status on update', () => {
    assert.deepEqual(parseUpdateTournament({ settings: { readingSpeed: 150, buzzSeconds: '7' } }).settings, { readingSpeed: 100, buzzSeconds: 7 });
    throwsInput(() => readSettings({ readingSpeed: 'fast' }), /must be a number/);
    throwsInput(() => readSettings({ $where: 1 }), /Unknown setting/);
    throwsInput(() => parseUpdateTournament({ status: 'live' }), /Status/);
    throwsInput(() => parseUpdateTournament({}), /Nothing to change/);
  });

  mocha.it('validates rounds', () => {
    const round = parseRound({ name: 'R1', setName: 'Set', packetNumber: '2', startsAt: '2026-12-01T15:00:00Z' });
    assert.equal(round.packetNumber, 2);
    assert.equal(round.joinWindowMinutes, 10);
    assert.instanceOf(round.startsAt, Date);
    throwsInput(() => parseRound({ name: 'R1', setName: 'Set', packetNumber: 1.5, startsAt: '2026-12-01T15:00:00Z' }), /whole number/);
    throwsInput(() => parseRound({ name: 'R1', setName: 'Set', packetNumber: 1, startsAt: 'tomorrow' }), /date/);
    throwsInput(() => parseRound({ name: 'R1', setName: { $regex: '.' }, packetNumber: 1, startsAt: '2026-12-01T15:00:00Z' }), /must be text/);
    throwsInput(() => parseRound({ name: 'R1', setName: 'S', packetNumber: 1, startsAt: '2026-12-01T15:00:00Z', joinWindowMinutes: 0 }), /between/);
    assert.deepEqual(parseRound({ joinWindowMinutes: 30 }, { partial: true }), { joinWindowMinutes: 30 });
  });

  mocha.it('validates regrade and reinstate bodies', () => {
    assert.deepEqual(parseRegrade({ questionIndex: 2, result: 'correct' }), { questionIndex: 2, bonusIndex: undefined, result: 'correct' });
    throwsInput(() => parseRegrade({ questionIndex: 2, result: 'forfeited' }), /Result/);
    assert.deepEqual(parseReinstate(undefined), { extraViolations: 1 });
    assert.deepEqual(parseReinstate({ extraViolations: 3 }), { extraViolations: 3 });
    throwsInput(() => parseReinstate({ extraViolations: 100 }), /between/);
  });
});

mocha.describe('tournament views', () => {
  mocha.it('players get only the allow-listed fields: no sets, packets, join code or settings', () => {
    const view = playerTournamentView(TOURNAMENT, { r1: { status: 'finished', score: 40, violations: [{ counted: true }, { counted: false }], questions: [{ givenAnswer: 'x' }] } });
    assert.hasAllKeys(view, ['_id', 'name', 'description', 'organizer', 'mode', 'answerMode', 'status', 'rounds']);
    for (const round of view.rounds) {
      assert.hasAllKeys(round, ['id', 'name', 'startsAt', 'joinWindowMinutes', 'questionCount', 'myAttempt']);
    }
    assert.deepEqual(view.rounds[0].myAttempt, { status: 'finished', score: 40, violationCount: 1 });
    assert.isNull(view.rounds[1].myAttempt);
    const json = JSON.stringify(view);
    for (const secret of ['SECRETCODE', 'Private Set', 'packetNumber', 'never shown', 'settings', 'givenAnswer']) {
      assert.notInclude(json, secret);
    }
  });

  mocha.it('visitors see only the name and organizer', () => {
    assert.hasAllKeys(visitorTournamentView(TOURNAMENT), ['_id', 'name', 'description', 'organizer', 'status']);
  });

  mocha.it('staff see everything they manage, including the join code', () => {
    const view = staffTournamentView(TOURNAMENT);
    assert.equal(view.joinCode, 'SECRETCODE');
    assert.equal(view.rounds[0].setName, 'Private Set');
    assert.equal(view.rounds[0].packetNumber, 3);
    assert.equal(view.settings.readingSpeed, 70);
    assert.equal(view.settings.buzzSeconds, 5);
  });

  mocha.it('summaries name the next round still open to join', () => {
    const summary = tournamentSummary(TOURNAMENT, 'player', 4, START + 20 * MINUTE);
    assert.deepEqual(summary.nextRound, { id: 'r2', name: 'Round 2', startsAt: TOURNAMENT.rounds[1].startsAt });
    assert.equal(summary.roundCount, 2);
    assert.notProperty(summary, 'joinCode');
    assert.isNull(tournamentSummary(TOURNAMENT, 'player', 4, START + 200 * MINUTE).nextRound);
  });

  mocha.it('standings hide a round from players until its window closes, and hide email usernames', () => {
    const entries = [
      { username: 'alice', displayName: 'alice' },
      { username: 'bob@example.com', displayName: 'Bob' }
    ];
    const attempts = [
      { roundId: 'r1', username: 'alice', score: 30, status: 'finished' },
      { roundId: 'r1', username: 'bob@example.com', score: 50, status: 'finished' },
      { roundId: 'r2', username: 'alice', score: 40, status: 'in-progress' }
    ];
    const during = buildStandings(TOURNAMENT, entries, attempts, { staff: false, now: START + 5 * MINUTE, viewer: 'alice' });
    assert.deepEqual(during.standings.map(s => s.total), [0, 0]);
    assert.isTrue(during.standings.every(s => !('r1' in s.byRound)));

    const after = buildStandings(TOURNAMENT, entries, attempts, { staff: false, now: START + 65 * MINUTE, viewer: 'alice' });
    assert.deepEqual(after.standings.map(s => [s.username, s.total]), [['Bob', 50], ['alice', 30]]);
    assert.isTrue(after.standings[1].me);
    assert.notInclude(JSON.stringify(after), 'example.com');

    const staff = buildStandings(TOURNAMENT, entries, attempts, { staff: true, now: START + 5 * MINUTE, viewer: 'olivia' });
    assert.deepEqual(staff.standings.map(s => [s.username, s.total]), [['alice', 70], ['bob@example.com', 50]]);
    assert.deepEqual(staff.rounds, [{ id: 'r1', name: 'Round 1' }, { id: 'r2', name: 'Round 2' }]);
  });
});

mocha.describe('who manages a tournament', () => {
  const tournament = { organizer: 'olivia' };
  const none = { admin: false, organizer: false };
  const organizerRole = { admin: false, organizer: true };
  const admin = { admin: true, organizer: true };

  mocha.it('the organizer manages it while they hold the tournament organizer role', () => {
    assert.equal(staffRole(tournament, 'olivia', organizerRole), 'organizer');
  });

  mocha.it('an organizer who lost the role does not', () => {
    assert.isNull(staffRole(tournament, 'olivia', none));
  });

  mocha.it('a tournament organizer cannot manage someone else\'s tournament', () => {
    assert.isNull(staffRole(tournament, 'tom', organizerRole));
  });

  mocha.it('admins manage every tournament', () => {
    assert.equal(staffRole(tournament, 'ada', admin), 'admin');
    assert.equal(staffRole(tournament, 'olivia', admin), 'organizer');
  });

  mocha.it('nobody else does, and a missing username never matches', () => {
    assert.isNull(staffRole(tournament, 'player', none));
    assert.isNull(staffRole({ organizer: undefined }, undefined, organizerRole));
    assert.isNull(staffRole(tournament, 'olivia', undefined));
  });
});

mocha.describe('handing a tournament to another organizer', () => {
  mocha.it('only admins and tournament organizers can receive one', () => {
    assert.deepEqual(accessOf({ admin: true }), { admin: true, organizer: true });
    assert.deepEqual(accessOf({ tournamentOrganizer: true }), { admin: false, organizer: true });
    assert.deepEqual(accessOf({ tournamentOrganizer: 'yes' }), { admin: false, organizer: false });
    assert.deepEqual(accessOf({}), { admin: false, organizer: false });
    assert.deepEqual(accessOf(null), { admin: false, organizer: false });
  });

  mocha.it('reads the new organizer as a trimmed username or email', () => {
    assert.deepEqual(parseOrganizerTransfer({ to: '  tom ' }), { to: 'tom' });
    assert.deepEqual(parseOrganizerTransfer({ to: 'Tom@Example.org' }), { to: 'Tom@Example.org' });
  });

  mocha.it('rejects anything but a short line of text', () => {
    for (const to of [undefined, '', '   ', 42, ['tom'], { $ne: '' }, 'x'.repeat(101), 'a\nb', '<tom>']) {
      assert.throws(() => parseOrganizerTransfer({ to }), InputError);
    }
    assert.throws(() => parseOrganizerTransfer(null), InputError);
  });
});
