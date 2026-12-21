// /api/tournaments/:id/match-control — staff controls for team rooms: the
// full match record, challenges (the one place question text and answerlines
// are returned, to staff only), rulings, score adjustments, start / pause /
// resume / continue, reinstating a player and resetting a match.
//
// Every endpoint works on the live room when one is running (through the room
// registry) and straight on the stored match otherwise. Never log question
// text or answerlines from here.

import * as data from '../../database/tournaments/tournaments.js';
import * as teams from '../../database/tournaments/teams.js';
import { getVerifiedUsername } from '../../server/authentication.js';
import { loadRoundQuestions, tournamentAccess } from '../../server/tournament/index.js';
import { InputError, isPlainObject, readNumber, readString } from '../../server/tournament/input.js';
import { MAX_ADJUSTMENT_POINTS, MAX_NOTE_LENGTH, applyAdjustment, applyRuling, computeMatchScores, roomSettings, sameId } from '../../server/tournament/room-logic.js';
import { roomRegistry } from '../../server/tournament/room-registry.js';
import { staffRole } from '../../server/tournament/shape.js';
import { parseObjectId } from '../../server/validate.js';

import { Router } from 'express';

const router = Router({ mergeParams: true });

const OBJECT_ID = /^[0-9a-f]{24}$/i;
const NOT_FOUND = 'Tournament not found.';
const MATCH_NOT_FOUND = 'Match not found.';
const NOT_RUNNING = 'This match is not running. Someone has to be connected to the room.';

class HttpError extends Error {
  constructor (status, message) {
    super(message);
    this.status = status;
  }
}

router.use((req, res, next) => {
  const username = getVerifiedUsername(req.session);
  if (!username) {
    res.status(401).json({ error: 'Authentication required.', signIn: true });
    return;
  }
  req.username = username;
  next();
});

const handle = fn => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (err instanceof InputError) {
      res.status(400).json({ error: err.message });
    } else if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
    } else {
      throw err;
    }
  }
};

/** The tournament (staff only), the match, its round and live room. */
async function loadMatch (req) {
  const id = parseObjectId(req.params.id);
  if (!id) throw new HttpError(404, NOT_FOUND);
  const tournament = await data.getTournament(id);
  if (!tournament) throw new HttpError(404, NOT_FOUND);
  if (!staffRole(tournament, req.username, await tournamentAccess(req.username))) {
    throw new HttpError(403, "Only admins and this tournament's organizer can do that.");
  }
  const matchId = OBJECT_ID.test(req.params.matchId ?? '') ? parseObjectId(req.params.matchId) : null;
  const match = matchId ? await teams.getMatch(matchId) : null;
  if (!match || !sameId(match.tournamentId, tournament._id)) throw new HttpError(404, MATCH_NOT_FOUND);
  const round = (tournament.rounds ?? []).find(r => r.id === match.roundId) ?? null;
  const room = roomRegistry.get(String(match._id));
  return { tournament, match, round, room: room && !room.destroyed ? room : null };
}

const isObjectId = value => value !== null && typeof value === 'object' && typeof value.toHexString === 'function';

/** A copy with every ObjectId as its hex string. */
function withStringIds (value) {
  if (isObjectId(value)) return value.toHexString();
  if (Array.isArray(value)) return value.map(withStringIds);
  if (value instanceof Date || value === null || typeof value !== 'object') return value;
  const result = {};
  for (const [key, v] of Object.entries(value)) result[key] = withStringIds(v);
  return result;
}

/** The full match for staff: string ids, plus team names and each team's roster names. */
async function matchView (match) {
  const roster = await teams.getMatchRoster(match).catch(() => []);
  const view = withStringIds(match);
  view.teams = (view.teams ?? []).map(team => {
    const info = roster.find(r => sameId(r.teamId, team.teamId));
    return {
      ...team,
      name: info?.name ?? 'Removed team',
      members: (info?.members ?? []).map(m => ({ rosterId: m.rosterId, name: m.name, role: m.role, captain: m.captain }))
    };
  });
  return view;
}

function readTeamId (value) {
  if (typeof value !== 'string' || !OBJECT_ID.test(value)) throw new InputError('A valid team is required.');
  return value;
}

function readPoints (value) {
  const n = readNumber(value);
  if (n === null || !Number.isInteger(n) || Math.abs(n) > MAX_ADJUSTMENT_POINTS) {
    throw new InputError(`Points must be a whole number between -${MAX_ADJUSTMENT_POINTS} and ${MAX_ADJUSTMENT_POINTS}.`);
  }
  return n;
}

function body (req) {
  const b = req.body ?? {};
  if (!isPlainObject(b)) throw new InputError('The request body must be a JSON object.');
  return b;
}

/** Runs a room action and answers 400 with its error. */
function check (result) {
  if (result?.error) throw new InputError(result.error);
  return result;
}

function requireRoom (room) {
  if (!room) throw new InputError(NOT_RUNNING);
  return room;
}

// ---- reading ------------------------------------------------------------------------

router.get('/:matchId', handle(async (req, res) => {
  const { match, room } = await loadMatch(req);
  res.json({ match: await matchView(room ? room.match : match), live: room ? room.liveSummary() : null });
}));

router.get('/:matchId/challenges', handle(async (req, res) => {
  const { match: stored, round, room } = await loadMatch(req);
  const match = room ? room.match : stored;
  res.set('Cache-Control', 'no-store');
  const questions = round && (match.challenges ?? []).length ? await loadRoundQuestions(round) : [];
  const tableOf = id => (match.teams ?? []).find(t => sameId(t.teamId, id))?.table ?? null;
  const challenges = (match.challenges ?? []).map(challenge => {
    const index = challenge.questionNumber - 1;
    const question = questions[index];
    const played = match.questions?.[index];
    const view = {
      ...withStringIds(challenge),
      question: { number: challenge.questionNumber, text: question ? question.words.join(' ') : '', answer: question?.answer ?? '' }
    };
    if (challenge.part === 'bonus') {
      const bonus = question?.boni?.[challenge.bonusIndex];
      view.bonus = { text: bonus ? bonus.words.join(' ') : '', answer: bonus?.answer ?? '' };
      const answered = played?.boni?.[challenge.bonusIndex];
      view.responses = answered
        ? [{ table: tableOf(played.winner), seat: answered.seat ?? null, name: answered.name ?? null, text: answered.givenAnswer ?? '', result: answered.result }]
        : [];
    } else {
      view.responses = (played?.buzzes ?? []).map(b => ({ table: b.table ?? tableOf(b.teamId), seat: b.seat ?? null, name: b.name ?? null, text: b.givenAnswer ?? '', result: b.result }));
    }
    return view;
  });
  res.json({ challenges });
}));

// ---- rulings and adjustments ----------------------------------------------------------

router.post('/:matchId/challenges/:challengeId/rule', handle(async (req, res) => {
  const b = body(req);
  if (b.decision !== 'accepted' && b.decision !== 'rejected') throw new InputError('The decision must be "accepted" or "rejected".');
  const note = b.note === undefined || b.note === null ? '' : readString(b.note, { label: 'Note', max: MAX_NOTE_LENGTH, multiline: true });
  if (b.adjustments !== undefined && b.adjustments !== null && !Array.isArray(b.adjustments)) throw new InputError('Adjustments must be a list.');
  const list = b.adjustments ?? [];
  if (list.length > 3) throw new InputError('At most one adjustment per team.');
  const adjustments = list.map(a => {
    if (!isPlainObject(a)) throw new InputError('Each adjustment needs a team and points.');
    return { teamId: readTeamId(a.teamId), points: readPoints(a.points) };
  });
  const challengeId = String(req.params.challengeId ?? '');
  const ruling = { decision: b.decision, note, adjustments };

  const { tournament, match, room } = await loadMatch(req);
  if (room) {
    const result = check(room.rule(challengeId, ruling, req.username));
    await room.flush();
    res.json({ match: await matchView(result.match) });
    return;
  }
  const result = check(applyRuling(match, challengeId, { ...ruling, by: req.username, at: new Date() }, roomSettings(tournament.settings)));
  await teams.updateMatch(match._id, { challenges: result.challenges, adjustments: result.adjustments, scores: result.scores });
  res.json({ match: await matchView({ ...match, challenges: result.challenges, adjustments: result.adjustments, scores: result.scores }) });
}));

router.post('/:matchId/adjust', handle(async (req, res) => {
  const b = body(req);
  const teamId = readTeamId(b.teamId);
  const points = readPoints(b.points);
  if (points === 0) throw new InputError('An adjustment must change the score.');
  const reason = readString(b.reason ?? '', { label: 'Reason', max: 200, required: true });

  const { tournament, match, room } = await loadMatch(req);
  if (room) {
    const result = check(room.adjust({ teamId, points, reason }, req.username));
    await room.flush();
    res.json({ match: await matchView(result.match) });
    return;
  }
  const result = check(applyAdjustment(match, { teamId, points, reason, by: req.username, at: new Date() }, roomSettings(tournament.settings)));
  await teams.updateMatch(match._id, { adjustments: result.adjustments, scores: result.scores });
  res.json({ match: await matchView({ ...match, adjustments: result.adjustments, scores: result.scores }) });
}));

// ---- running the room -------------------------------------------------------------------

router.post('/:matchId/start', handle(async (req, res) => {
  const { match, room } = await loadMatch(req);
  if (match.status !== 'scheduled' && (!room || room.phase !== 'lobby')) throw new InputError('This match has already started.');
  if (!room) throw new InputError('Nobody is connected to this room.');
  check(room.forceStart());
  res.json({ ok: true });
}));

for (const action of ['pause', 'resume', 'continue']) {
  router.post(`/:matchId/${action}`, handle(async (req, res) => {
    const { room } = await loadMatch(req);
    check(requireRoom(room)[action]());
    res.json({ ok: true });
  }));
}

router.post('/:matchId/players/:rosterId/reinstate', handle(async (req, res) => {
  const b = req.body === undefined || req.body === null ? {} : body(req);
  let extraViolations = 1;
  if (b.extraViolations !== undefined && b.extraViolations !== null) {
    const n = readNumber(b.extraViolations);
    if (n === null || !Number.isInteger(n) || n < 0 || n > 20) throw new InputError('Extra violations must be a whole number between 0 and 20.');
    extraViolations = n;
  }
  const rosterId = OBJECT_ID.test(req.params.rosterId ?? '') ? req.params.rosterId.toLowerCase() : null;
  if (!rosterId) throw new HttpError(404, 'Player not found.');

  const { match, room } = await loadMatch(req);
  if (room) {
    check(room.reinstate(rosterId, extraViolations));
    await room.flush();
    res.json({ ok: true });
    return;
  }
  const roster = await teams.getMatchRoster(match);
  if (!roster.some(team => team.members.some(m => m.rosterId === rosterId))) throw new HttpError(404, 'Player not found.');
  const extra = { ...(match.extraViolations ?? {}) };
  extra[rosterId] = (Number(extra[rosterId]) || 0) + extraViolations;
  await teams.updateMatch(match._id, {
    extraViolations: extra,
    disqualified: (match.disqualified ?? []).map(String).filter(id => id !== rosterId)
  });
  res.json({ ok: true });
}));

router.post('/:matchId/reset', handle(async (req, res) => {
  const { match, room } = await loadMatch(req);
  room?.kill('The organizer reset this match. Reload the page to rejoin it.');
  if (room) await room.flush();
  await teams.updateMatch(match._id, {
    status: 'scheduled',
    startedAt: null,
    finishedAt: null,
    currentIndex: 0,
    questions: [],
    scores: computeMatchScores({ teams: match.teams }),
    adjustments: [],
    challenges: [],
    violations: [],
    disqualified: [],
    extraViolations: {}
  }, { challengeWindowDone: '' });
  res.json({ ok: true });
}));

export default router;
