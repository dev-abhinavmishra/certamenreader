// /api/tournaments — organizers schedule rounds on private sets; players
// register and see their schedule and standings. No endpoint here ever returns
// question text or answerlines: rounds are played over /tournament-ws.
//
// Team tournaments add teams, a roster imported from a Google Form (by email;
// people are linked to their account when they sign in with that email) and
// rooms (matches) of up to three teams. Live match control is a separate
// router (tournament-match-control.js).

import getUser from '../../database/account-info/get-user.js';
import * as data from '../../database/tournaments/tournaments.js';
import * as teamData from '../../database/tournaments/teams.js';
import { getSetByName, listPrivateSets } from '../../database/tournaments/questions.js';
import { getVerifiedUsername } from '../../server/authentication.js';
import { findAccount, loadRoundQuestions, registry, tournamentAccess } from '../../server/tournament/index.js';
import {
  CSV_MAX_ROWS, DEFAULT_TEAM_SIZE, InputError, MAX_ROUNDS, MAX_TEAMS, isRoundId, isUsernameParam,
  parseAutoMatches, parseCreateTournament, parseFormResponse, parseImport, parseImportMapping, parseImportPreview,
  parseLineup, parseOrganizerTransfer, parseRegister, parseRegrade, parseReinstate, parseRooms, parseRosterMember, parseRound, parseTeam,
  parseUpdateTournament
} from '../../server/tournament/input.js';
import {
  DEFAULT_SETTINGS, TEAM_DEFAULT_SETTINGS, applyRegrade, normalizeSettings, tournamentFormat
} from '../../server/tournament/logic.js';
import { sessionKey } from '../../server/tournament/registry.js';
import { roomRegistry } from '../../server/tournament/room-registry.js';
import {
  accessOf, buildStandings, playerTournamentView, staffAttemptView, staffRole, staffTournamentView,
  tournamentSummary, visitorTournamentView
} from '../../server/tournament/shape.js';
import {
  assignRooms, defaultLineup, missingColumns, nameKey, planImport, readCsvTable, recordFromAnswers,
  recordsFromTable, roomsFromGroups, suggestMapping, validateLineup
} from '../../server/tournament/team-logic.js';
import {
  buildTeamStandings, matchView, memberRosterView, memberTeamsView, memberTournamentView,
  staffMemberView, staffTeamView, staffTeamsView, teamTotals
} from '../../server/tournament/team-shape.js';
import { parseObjectId } from '../../server/validate.js';

import { Router } from 'express';
import rateLimit from 'express-rate-limit';

import crypto from 'crypto';

const router = Router();

const STAFF_ONLY = "Only admins and this tournament's organizer can do that.";
const ORGANIZERS_ONLY = 'Only admins and tournament organizers can create tournaments. Ask a site admin to make you a tournament organizer.';
const NOT_FOUND = 'Tournament not found.';
const NOT_ON_ROSTER = "You are not on this tournament's roster. Sign in with the email address you registered with.";
const NOT_TEAM = 'This is not a team tournament.';
const BAD_IMPORT_KEY = 'That import key is not valid.';

class HttpError extends Error {
  constructor (status, message) {
    super(message);
    this.status = status;
  }
}

/** Runs a handler, answering bad input with 400 and HttpErrors with their status. */
const handle = fn => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (err instanceof InputError || err instanceof teamData.DuplicateError) {
      res.status(400).json({ error: err.message });
    } else if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
    } else {
      throw err;
    }
  }
};

/** Constant-time comparison of a join code or import key. */
function codeMatches (given, expected) {
  if (typeof given !== 'string' || typeof expected !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const newImportKey = () => crypto.randomBytes(24).toString('base64url');
// Compared against when the tournament doesn't exist, so a wrong key costs the same either way.
const DECOY_IMPORT_KEY = newImportKey();

/**
 * Tells any open room of these matches to re-read its lineups and roster.
 * Rooms are built by the room engine; reloadLineups is async.
 */
function reloadRooms (matchIds) {
  for (const id of matchIds) {
    const room = roomRegistry.get(id);
    if (!room || typeof room.reloadLineups !== 'function') continue;
    Promise.resolve()
      .then(() => room.reloadLineups())
      .catch(err => console.error(`tournament room ${id}: reloading lineups failed: ${err?.name ?? 'Error'}`));
  }
}

/** After roster changes: brings the teams' scheduled lineups up to date and tells their rooms. */
async function afterRosterChange (tournament, teamIds) {
  reloadRooms(await teamData.refreshLineups(tournament._id, teamIds));
}

// ---- Google Forms webhook (no session) ------------------------------------------------

// Called by the organizer's Google Apps Script on each form submission. It
// has no session, so it is registered before the session check below, and
// the site-wide sign-in gate in index.js lets exactly this path through. The
// import key in the body is the only credential; a wrong key and an unknown
// tournament get the same 403.
const formResponseLimit = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  keyGenerator: req => `tournament-form:${req.ip}:${String(req.params.id).slice(0, 24)}`,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many sign-ups at once. Try again in a minute.' }
});

router.post('/:id/import/form-response', formResponseLimit, handle(async (req, res) => {
  const { key, answers } = parseFormResponse(req.body);
  const id = parseObjectId(req.params.id);
  const tournament = id ? await data.getTournament(id) : null;
  const expected = tournament && tournamentFormat(tournament) === 'team' && typeof tournament.importKey === 'string'
    ? tournament.importKey
    : null;
  const valid = codeMatches(key, expected ?? DECOY_IMPORT_KEY);
  if (!valid || !expected) throw new HttpError(403, BAD_IMPORT_KEY);
  if (tournament.status === 'closed') throw new InputError('Sign-ups for this tournament are closed.');
  const mapping = tournament.importMapping;
  if (!mapping || typeof mapping.email !== 'string' || !mapping.email) {
    throw new InputError('The organizer has not saved which form questions to import yet.');
  }

  const [teams, roster] = await Promise.all([teamData.listTeams(tournament._id), teamData.listRoster(tournament._id)]);
  const plan = planImport([recordFromAnswers(answers, mapping)], {
    teamSize: Number.isInteger(tournament.importTeamSize) ? tournament.importTeamSize : DEFAULT_TEAM_SIZE,
    teams,
    roster
  });
  const outcome = plan.results[0];
  if (outcome.result === 'skipped') throw new InputError(outcome.reason);
  const applied = await teamData.applyImport(tournament._id, plan, 'form');
  await afterRosterChange(tournament, teams.map(t => t._id));
  res.json({ ok: true, result: applied.raced ? 'unchanged' : outcome.result });
}));

// ---- everything else needs a signed-in user ----------------------------------------

// The site-wide gate already requires a session; this makes sure the session's
// token still verifies and records who is asking.
router.use((req, res, next) => {
  const username = getVerifiedUsername(req.session);
  if (!username) {
    res.status(401).json({ error: 'Authentication required.', signIn: true });
    return;
  }
  req.username = username;
  next();
});

const createLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  keyGenerator: req => `tournament-create:${req.username}`,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'You have created the most tournaments allowed in an hour. Try again later.' }
});

const importLimit = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 30,
  keyGenerator: req => `tournament-import:${req.username}`,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many imports. Try again in a few minutes.' }
});

/**
 * The tournament named in the URL and the requester's standing in it.
 * @returns {Promise<{ tournament: object, admin: boolean, role: 'organizer'|'admin'|null }>}
 */
async function loadTournament (req) {
  const id = parseObjectId(req.params.id);
  if (!id) throw new HttpError(404, NOT_FOUND);
  const tournament = await data.getTournament(id);
  if (!tournament) throw new HttpError(404, NOT_FOUND);
  const access = await tournamentAccess(req.username);
  return { tournament, admin: access.admin, role: staffRole(tournament, req.username, access) };
}

/** Creating tournaments is for admins and tournament organizers only. */
async function requireOrganizerRole (req, res, next) {
  req.access = await tournamentAccess(req.username);
  if (!req.access.organizer) {
    res.status(403).json({ error: ORGANIZERS_ONLY });
    return;
  }
  next();
}

async function loadAsStaff (req) {
  const context = await loadTournament(req);
  if (!context.role) throw new HttpError(403, STAFF_ONLY);
  return context;
}

/** The requester's roster row in a team tournament, linking their account first. */
async function memberRow (req, tournament) {
  await teamData.linkRosterAccount(req.username, tournament._id);
  return await teamData.getRosterForUser(tournament._id, req.username);
}

/**
 * A team tournament and who is asking: staff, or a roster member (`row`).
 * Anyone else gets 403 (404 while it is a draft).
 * @returns {Promise<{ tournament: object, admin: boolean, role: string|null, staff: boolean, row: object|null }>}
 */
async function loadTeamTournament (req, { staffOnly = false } = {}) {
  const context = await loadTournament(req);
  if (tournamentFormat(context.tournament) !== 'team') throw new InputError(NOT_TEAM);
  if (context.role) return { ...context, staff: true, row: null };
  if (staffOnly) throw new HttpError(403, STAFF_ONLY);
  if (context.tournament.status === 'draft') throw new HttpError(404, NOT_FOUND);
  const row = await memberRow(req, context.tournament);
  if (!row) throw new HttpError(403, NOT_ON_ROSTER);
  return { ...context, staff: false, row };
}

function findRound (tournament, roundId) {
  const round = isRoundId(roundId) ? (tournament.rounds ?? []).find(r => r.id === roundId) : null;
  if (!round) throw new HttpError(404, 'Round not found.');
  return round;
}

function readUsernameParam (value) {
  if (!isUsernameParam(value)) throw new HttpError(404, 'Player not found.');
  return value;
}

async function loadTeam (tournament, teamId) {
  const team = await teamData.getTeam(teamId);
  if (!team || String(team.tournamentId) !== String(tournament._id)) throw new HttpError(404, 'Team not found.');
  return team;
}

async function loadRosterRow (tournament, rosterId) {
  const row = await teamData.getRosterRow(rosterId);
  if (!row || String(row.tournamentId) !== String(tournament._id)) throw new HttpError(404, 'Roster member not found.');
  return row;
}

async function loadMatch (tournament, matchId) {
  const match = await teamData.getMatch(matchId);
  if (!match || String(match.tournamentId) !== String(tournament._id)) throw new HttpError(404, 'Room not found.');
  return match;
}

/** Who may set lineups: a coach of the team, or its roster captain. */
const leadsTeam = (row, teamId) => Boolean(row) && String(row.teamId) === String(teamId) &&
  (row.role === 'coach' || (row.role === 'player' && row.captain === true));

const viewerOf = row => row ? { teamId: row.teamId, canEditLineup: row.role === 'coach' || (row.role === 'player' && row.captain === true) } : null;

/** Names of the sets this tournament's rounds already use. */
const setsInUse = tournament => [...new Set((tournament.rounds ?? []).map(r => r.setName).filter(Boolean))];

/**
 * Checks that a round's packet comes from a private set this tournament may
 * use, and counts its tossups. A tournament may use its organizer's own sets,
 * any set its rounds already use (they stay usable after the tournament is
 * handed to another organizer), and any private set when an admin is editing.
 */
async function roundQuestionCount (tournament, admin, setName, packetNumber) {
  const set = await getSetByName(setName);
  if (!set || set.private !== true) throw new InputError('Tournaments can only use private uploaded sets.');
  if (set.owner !== tournament.organizer && !admin && !setsInUse(tournament).includes(setName)) {
    throw new InputError('You can only use sets you uploaded.');
  }
  const questions = await loadRoundQuestions({ setName, packetNumber });
  if (!questions.length) throw new InputError(`That set has no tossups in packet ${packetNumber}.`);
  return questions.length;
}

/** What a player calls themselves in standings. Email addresses are never shown to other players. */
async function displayNameFor (username) {
  if (!username.includes('@')) return username;
  const user = await getUser(username).catch(() => null);
  const name = typeof user?.name === 'string' ? user.name.replace(/[<>]/g, '').trim().slice(0, 60) : '';
  return name || 'Player';
}

// ---- tournaments ----------------------------------------------------------------

router.get('/', handle(async (req, res) => {
  const access = await tournamentAccess(req.username);
  await teamData.linkRosterAccount(req.username);
  const found = await data.listTournamentsForUser(req.username, { all: access.admin, organized: access.organizer });
  const isTeam = t => tournamentFormat(t) === 'team';
  const [counts, teamCounts] = await Promise.all([
    data.countEntries(found.filter(t => !isTeam(t)).map(t => t._id)),
    teamData.countRosterPlayers(found.filter(isTeam).map(t => t._id))
  ]);
  const now = Date.now();
  const tournaments = [];
  for (const tournament of found) {
    const role = staffRole(tournament, req.username, access) ?? 'player';
    if (role === 'player' && tournament.status === 'draft') continue;
    const count = (isTeam(tournament) ? teamCounts : counts).get(String(tournament._id));
    tournaments.push(tournamentSummary(tournament, role, count, now));
  }
  res.json({ tournaments, isAdmin: access.admin, canCreate: access.organizer });
}));

router.post('/', requireOrganizerRole, createLimit, handle(async (req, res) => {
  const input = parseCreateTournament(req.body);
  const format = input.format ?? 'individual';
  const now = new Date();
  const doc = {
    ...input,
    format,
    organizer: req.username,
    status: 'draft',
    joinCode: crypto.randomBytes(9).toString('base64url'),
    settings: { ...(format === 'team' ? TEAM_DEFAULT_SETTINGS : DEFAULT_SETTINGS) },
    rounds: [],
    createdAt: now,
    updatedAt: now
  };
  if (format === 'team') {
    doc.importKey = newImportKey();
    doc.importMapping = null;
    doc.importTeamSize = DEFAULT_TEAM_SIZE;
  }
  const tournament = await data.createTournament(doc);
  res.json({ tournament: staffTournamentView(tournament) });
}));

router.get('/:id', handle(async (req, res) => {
  const { tournament, role } = await loadTournament(req);
  const serverTime = Date.now();

  if (role) {
    const entries = await data.listEntries(tournament._id, { includeRemoved: true });
    res.json({
      tournament: staffTournamentView(tournament),
      role,
      entries: entries.map(entry => ({
        username: entry.username,
        displayName: entry.displayName,
        registeredAt: entry.registeredAt,
        removed: entry.removed === true
      })),
      serverTime
    });
    return;
  }

  if (tournament.status === 'draft') throw new HttpError(404, NOT_FOUND);

  if (tournamentFormat(tournament) === 'team') {
    const row = await memberRow(req, tournament);
    if (!row) throw new HttpError(403, NOT_ON_ROSTER);
    const [team, members, matches] = await Promise.all([
      teamData.getTeam(row.teamId),
      teamData.listRoster(tournament._id, { teamId: row.teamId }),
      teamData.listMatches(tournament._id, { teamId: row.teamId })
    ]);
    res.json({ ...memberTournamentView(tournament, { row, team, members, matches }), serverTime });
    return;
  }

  const entry = await data.getEntry(tournament._id, req.username);
  if (entry && !entry.removed) {
    const attempts = await data.listAttempts(tournament._id, { username: req.username });
    const byRound = new Map(attempts.map(a => [a.roundId, a]));
    res.json({ tournament: playerTournamentView(tournament, byRound), role: 'player', serverTime });
    return;
  }

  if (codeMatches(req.query.code, tournament.joinCode)) {
    res.json({ tournament: visitorTournamentView(tournament), role: 'visitor', serverTime });
    return;
  }
  throw new HttpError(403, 'You are not registered for this tournament.');
}));

router.patch('/:id', handle(async (req, res) => {
  const { tournament } = await loadAsStaff(req);
  const input = parseUpdateTournament(req.body);
  if (input.settings) {
    input.settings = { ...normalizeSettings(tournament.settings, tournamentFormat(tournament)), ...input.settings };
  }
  const updated = await data.updateTournament(tournament._id, input);
  if (!updated) throw new HttpError(404, NOT_FOUND);
  res.json({ tournament: staffTournamentView(updated) });
}));

// The private sets this tournament's rounds may use (see roundQuestionCount).
router.get('/:id/sets', handle(async (req, res) => {
  const { tournament, admin } = await loadAsStaff(req);
  res.json({ sets: await listPrivateSets(admin ? null : tournament.organizer, { alsoNames: setsInUse(tournament) }) });
}));

// Hand the tournament to another organizer. The new organizer must be an
// admin or hold the tournament organizer role. The previous organizer loses
// access unless they are an admin; the tournament, its rounds and results are
// unchanged.
router.post('/:id/organizer', handle(async (req, res) => {
  const { to } = parseOrganizerTransfer(req.body);
  const { tournament } = await loadAsStaff(req);
  const account = await findAccount(to);
  if (!account || typeof account.username !== 'string') {
    throw new InputError('No account has that username or email address.');
  }
  if (account.username === tournament.organizer) {
    throw new InputError(`${account.username} already organizes this tournament.`);
  }
  if (!accessOf(account).organizer) {
    throw new InputError(`${account.username} isn't a tournament organizer. Ask a site admin to give them the role first.`);
  }
  const updated = await data.updateTournament(tournament._id, { organizer: account.username });
  if (!updated) throw new HttpError(404, NOT_FOUND);
  const access = await tournamentAccess(req.username);
  res.json({ tournament: staffTournamentView(updated), role: staffRole(updated, req.username, access) });
}));

router.delete('/:id', handle(async (req, res) => {
  const { tournament } = await loadAsStaff(req);
  registry.killAll({ tournamentId: tournament._id }, 'This tournament was deleted.');
  roomRegistry.killAll({ tournamentId: tournament._id }, 'This tournament was deleted.');
  await data.deleteTournament(tournament._id);
  res.json({ ok: true });
}));

// ---- rounds -----------------------------------------------------------------------

router.post('/:id/rounds', handle(async (req, res) => {
  const { tournament, admin } = await loadAsStaff(req);
  const input = parseRound(req.body);
  if ((tournament.rounds ?? []).length >= MAX_ROUNDS) throw new InputError(`A tournament can have at most ${MAX_ROUNDS} rounds.`);
  const questionCount = await roundQuestionCount(tournament, admin, input.setName, input.packetNumber);
  const round = {
    id: crypto.randomBytes(6).toString('hex'),
    name: input.name,
    setName: input.setName,
    packetNumber: input.packetNumber,
    startsAt: input.startsAt,
    joinWindowMinutes: input.joinWindowMinutes,
    questionCount
  };
  const updated = await data.addRound(tournament._id, round);
  if (!updated) throw new HttpError(404, NOT_FOUND);
  res.json({ tournament: staffTournamentView(updated) });
}));

router.patch('/:id/rounds/:roundId', handle(async (req, res) => {
  const { tournament, admin } = await loadAsStaff(req);
  const round = findRound(tournament, req.params.roundId);
  const input = parseRound(req.body, { partial: true });

  const setName = input.setName ?? round.setName;
  const packetNumber = input.packetNumber ?? round.packetNumber;
  if (setName !== round.setName || packetNumber !== round.packetNumber) {
    const attempts = await data.listAttempts(tournament._id, { roundId: round.id });
    if (attempts.length) throw new InputError('Players have already played this round. Reset their attempts before changing its packet.');
    const matches = await teamData.listMatches(tournament._id, { roundId: round.id });
    if (matches.some(m => m.status !== 'scheduled')) {
      throw new InputError('Rooms have already played this round. Reset them before changing its packet.');
    }
    input.questionCount = await roundQuestionCount(tournament, admin, setName, packetNumber);
  }

  const updated = await data.updateRound(tournament._id, round.id, input);
  if (!updated) throw new HttpError(404, 'Round not found.');
  res.json({ tournament: staffTournamentView(updated) });
}));

router.delete('/:id/rounds/:roundId', handle(async (req, res) => {
  const { tournament } = await loadAsStaff(req);
  const round = findRound(tournament, req.params.roundId);
  registry.killAll({ tournamentId: tournament._id, roundId: round.id }, 'This round was removed by the organizer.');
  roomRegistry.killAll({ tournamentId: tournament._id, roundId: round.id }, 'This round was removed by the organizer.');
  const updated = await data.deleteRound(tournament._id, round.id);
  if (!updated) throw new HttpError(404, NOT_FOUND);
  res.json({ tournament: staffTournamentView(updated) });
}));

// ---- players ----------------------------------------------------------------------

router.post('/:id/register', handle(async (req, res) => {
  const { tournament, role } = await loadTournament(req);
  if (tournament.status === 'draft' && !role) throw new HttpError(404, NOT_FOUND);
  if (tournamentFormat(tournament) === 'team') throw new InputError('This tournament registers through its sign-up form.');
  const { code } = parseRegister(req.body);
  if (tournament.status === 'draft') throw new HttpError(404, NOT_FOUND);
  if (!codeMatches(code, tournament.joinCode)) throw new HttpError(403, 'That join code is not valid.');
  if (tournament.status !== 'open') throw new InputError('Registration for this tournament is closed.');
  const entry = await data.getEntry(tournament._id, req.username);
  if (entry?.removed) throw new HttpError(403, 'The organizer removed you from this tournament.');
  if (!entry) await data.registerEntry(tournament._id, req.username, await displayNameFor(req.username));
  res.json({ ok: true });
}));

router.delete('/:id/entries/:username', handle(async (req, res) => {
  const username = readUsernameParam(req.params.username);
  const { tournament, role } = await loadTournament(req);
  const self = username === req.username;
  if (!role && !self) throw new HttpError(403, STAFF_ONLY);
  const removed = await data.removeEntry(tournament._id, username, { byStaff: Boolean(role) && !self });
  if (!removed) throw new HttpError(404, 'Player not found.');
  registry.killAll({ tournamentId: tournament._id, username }, 'You are no longer entered in this tournament.');
  res.json({ ok: true });
}));

router.get('/:id/standings', handle(async (req, res) => {
  const { tournament, role } = await loadTournament(req);

  if (tournamentFormat(tournament) === 'team') {
    const context = await loadTeamTournament(req);
    const [teams, matches] = await Promise.all([teamData.listTeams(tournament._id), teamData.listMatches(tournament._id)]);
    res.json(buildTeamStandings(tournament, teams, matches, { staff: context.staff, myTeamId: context.row?.teamId ?? null }));
    return;
  }

  if (!role) {
    if (tournament.status === 'draft') throw new HttpError(404, NOT_FOUND);
    const entry = await data.getEntry(tournament._id, req.username);
    if (!entry || entry.removed) throw new HttpError(403, 'You are not registered for this tournament.');
  }
  const [entries, attempts] = await Promise.all([
    data.listEntries(tournament._id),
    data.listAttempts(tournament._id)
  ]);
  res.json(buildStandings(tournament, entries, attempts, { staff: Boolean(role), now: Date.now(), viewer: req.username }));
}));

// ---- attempts (staff) -------------------------------------------------------------

router.get('/:id/rounds/:roundId/attempts', handle(async (req, res) => {
  const { tournament } = await loadAsStaff(req);
  const round = findRound(tournament, req.params.roundId);
  const attempts = await data.listAttempts(tournament._id, { roundId: round.id });
  res.json({
    attempts: attempts.map(attempt => {
      const view = staffAttemptView(attempt, tournament.settings);
      const live = registry.get(sessionKey(tournament._id, round.id, attempt.username));
      view.live = live ? { phase: live.phase, connected: Boolean(live.ws) } : null;
      return view;
    })
  });
}));

async function loadAttemptAsStaff (req) {
  const context = await loadAsStaff(req);
  const round = findRound(context.tournament, req.params.roundId);
  const username = readUsernameParam(req.params.username);
  const attempt = await data.getAttempt(context.tournament._id, round.id, username);
  if (!attempt) throw new HttpError(404, 'Attempt not found.');
  const live = registry.get(sessionKey(context.tournament._id, round.id, username));
  return { ...context, round, username, attempt, live };
}

router.post('/:id/rounds/:roundId/attempts/:username/reset', handle(async (req, res) => {
  const { tournament, round, username, live } = await loadAttemptAsStaff(req);
  live?.kill('The organizer reset your attempt at this round. Reload the page to play it again.');
  await data.deleteAttempt(tournament._id, round.id, username);
  res.json({ ok: true });
}));

router.post('/:id/rounds/:roundId/attempts/:username/reinstate', handle(async (req, res) => {
  const { extraViolations } = parseReinstate(req.body);
  const { attempt, live } = await loadAttemptAsStaff(req);
  if (live?.attempt) {
    live.reinstate(extraViolations);
    await live.flush();
  } else {
    const set = { extraViolationsAllowed: (Number(attempt.extraViolationsAllowed) || 0) + extraViolations };
    if (attempt.status === 'disqualified') {
      set.status = 'in-progress';
      set.finishedAt = null;
    }
    await data.updateAttempt(attempt._id, set);
  }
  res.json({ ok: true });
}));

router.post('/:id/rounds/:roundId/attempts/:username/regrade', handle(async (req, res) => {
  const change = parseRegrade(req.body);
  const { tournament, attempt, live } = await loadAttemptAsStaff(req);
  if (live?.attempt) {
    const result = live.regrade(change);
    if (result.error) throw new InputError(result.error);
    await live.flush();
    res.json({ attempt: staffAttemptView(result.attempt, tournament.settings) });
    return;
  }
  const result = applyRegrade(attempt, change, tournament.settings);
  if (result.error) throw new InputError(result.error);
  await data.updateAttempt(attempt._id, { questions: result.questions, score: result.score });
  res.json({ attempt: staffAttemptView({ ...attempt, questions: result.questions, score: result.score }, tournament.settings) });
}));

// ---- teams (team tournaments) -----------------------------------------------------

router.get('/:id/teams', handle(async (req, res) => {
  const { tournament, staff, row } = await loadTeamTournament(req);
  const [teams, roster] = await Promise.all([teamData.listTeams(tournament._id), teamData.listRoster(tournament._id)]);
  res.json(staff ? staffTeamsView(teams, roster) : memberTeamsView(teams, roster, row.teamId));
}));

/** Throws when another team of the tournament already has this name. */
async function checkTeamName (tournament, name, exceptId = null) {
  const key = nameKey(name);
  const teams = await teamData.listTeams(tournament._id);
  if (teams.some(t => t.nameKey === key && String(t._id) !== String(exceptId))) {
    throw new InputError('A team with that name already exists.');
  }
  return { key, count: teams.length };
}

router.post('/:id/teams', handle(async (req, res) => {
  const { tournament } = await loadTeamTournament(req, { staffOnly: true });
  const input = parseTeam(req.body);
  const { key, count } = await checkTeamName(tournament, input.name);
  if (count >= MAX_TEAMS) throw new InputError(`A tournament can have at most ${MAX_TEAMS} teams.`);
  const team = await teamData.createTeam({ tournamentId: tournament._id, name: input.name, nameKey: key, division: input.division });
  res.json({ team: staffTeamView(team, []) });
}));

router.patch('/:id/teams/:teamId', handle(async (req, res) => {
  const { tournament } = await loadTeamTournament(req, { staffOnly: true });
  const team = await loadTeam(tournament, req.params.teamId);
  const input = parseTeam(req.body, { partial: true });
  const set = {};
  if (input.name !== undefined) {
    const { key } = await checkTeamName(tournament, input.name, team._id);
    set.name = input.name;
    set.nameKey = key;
  }
  if (input.division !== undefined) set.division = input.division;
  const updated = await teamData.updateTeam(team._id, set);
  if (!updated) throw new HttpError(404, 'Team not found.');
  await afterRosterChange(tournament, [team._id]);
  res.json({ team: staffTeamView(updated, await teamData.listRoster(tournament._id, { teamId: team._id })) });
}));

router.delete('/:id/teams/:teamId', handle(async (req, res) => {
  const { tournament } = await loadTeamTournament(req, { staffOnly: true });
  const team = await loadTeam(tournament, req.params.teamId);
  const matches = await teamData.listMatches(tournament._id, { teamId: team._id });
  if (matches.some(m => m.status !== 'scheduled')) {
    throw new InputError('This team has already played in a room, so it can\'t be deleted.');
  }
  for (const matchId of await teamData.deleteTeam(team)) {
    const room = roomRegistry.get(matchId);
    if (!room) continue;
    if (await teamData.getMatch(matchId)) reloadRooms([matchId]);
    else room.kill('The organizer removed this room.');
  }
  res.json({ ok: true });
}));

// ---- roster -------------------------------------------------------------------------

router.post('/:id/roster', handle(async (req, res) => {
  const { tournament } = await loadTeamTournament(req, { staffOnly: true });
  const input = parseRosterMember(req.body);
  const team = await loadTeam(tournament, input.teamId);
  if (await teamData.getRosterByEmailKey(tournament._id, input.emailKey)) {
    throw new InputError('That email address is already on the roster.');
  }
  const row = await teamData.createRosterRow({
    tournamentId: tournament._id,
    teamId: team._id,
    email: input.email,
    emailKey: input.emailKey,
    name: input.name,
    role: input.role,
    captain: input.captain,
    order: await teamData.nextOrder(team._id),
    source: 'manual'
  });
  if (row.captain) await teamData.clearOtherCaptains(team._id, row._id);
  await teamData.linkExistingAccounts(tournament._id, [row.emailKey]);
  await afterRosterChange(tournament, [team._id]);
  res.json({ member: staffMemberView(await teamData.getRosterRow(row._id) ?? row) });
}));

router.patch('/:id/roster/:rosterId', handle(async (req, res) => {
  const { tournament, staff, row: me } = await loadTeamTournament(req);
  const row = await loadRosterRow(tournament, req.params.rosterId);
  if (!staff) {
    // A coach may choose their own team's captain, and change nothing else.
    if (!me || me.role !== 'coach' || String(me.teamId) !== String(row.teamId)) throw new HttpError(403, STAFF_ONLY);
    const keys = req.body && typeof req.body === 'object' ? Object.keys(req.body) : [];
    if (keys.length !== 1 || keys[0] !== 'captain') throw new HttpError(403, 'Coaches can only choose the captain.');
  }
  const input = parseRosterMember(req.body, { partial: true });

  const set = {};
  let teamId = row.teamId;
  if (input.teamId !== undefined && String(input.teamId) !== String(row.teamId)) {
    const team = await loadTeam(tournament, input.teamId);
    teamId = team._id;
    set.teamId = team._id;
    set.order = await teamData.nextOrder(team._id);
    if (row.captain && input.captain === undefined) set.captain = false;
  }
  if (input.emailKey !== undefined) {
    if (input.emailKey !== row.emailKey) {
      if (await teamData.getRosterByEmailKey(tournament._id, input.emailKey)) {
        throw new InputError('That email address is already on the roster.');
      }
      set.emailKey = input.emailKey;
      set.username = null;
    }
    if (input.email !== row.email) set.email = input.email;
  }
  if (input.name !== undefined) set.name = input.name;
  if (input.role !== undefined) set.role = input.role;
  const role = input.role ?? row.role;
  if (input.captain !== undefined) {
    if (input.captain && role !== 'player') throw new InputError('Only a player can be captain.');
    set.captain = input.captain;
  }
  if (role !== 'player' && row.captain) set.captain = false;

  let updated = row;
  if (Object.keys(set).length) {
    updated = await teamData.updateRosterRow(row._id, set);
    if (!updated) throw new HttpError(404, 'Roster member not found.');
    if (updated.captain) await teamData.clearOtherCaptains(teamId, updated._id);
    if (set.emailKey) {
      await teamData.linkExistingAccounts(tournament._id, [set.emailKey]);
      updated = await teamData.getRosterRow(row._id) ?? updated;
    }
    await afterRosterChange(tournament, [row.teamId, teamId]);
  }
  res.json({ member: staff ? staffMemberView(updated) : memberRosterView(updated) });
}));

router.delete('/:id/roster/:rosterId', handle(async (req, res) => {
  const { tournament } = await loadTeamTournament(req, { staffOnly: true });
  const row = await loadRosterRow(tournament, req.params.rosterId);
  await teamData.deleteRosterRow(row._id);
  await afterRosterChange(tournament, [row.teamId]);
  res.json({ ok: true });
}));

// ---- Google Forms import (staff) ----------------------------------------------------

router.post('/:id/import/preview', importLimit, handle(async (req, res) => {
  await loadTeamTournament(req, { staffOnly: true });
  const { csv } = parseImportPreview(req.body);
  const { headers, rows } = readCsvTable(csv);
  if (!headers.some(Boolean)) throw new InputError('The CSV has no header row.');
  res.json({
    headers,
    sampleRows: rows.slice(0, 5).map(row => row.cells),
    rowCount: rows.length,
    suggestedMapping: suggestMapping(headers)
  });
}));

router.post('/:id/import', importLimit, handle(async (req, res) => {
  const { tournament } = await loadTeamTournament(req, { staffOnly: true });
  const input = parseImport(req.body);
  const table = readCsvTable(input.csv);
  if (!table.headers.some(Boolean)) throw new InputError('The CSV has no header row.');
  if (table.rows.length > CSV_MAX_ROWS) throw new InputError(`The CSV can have at most ${CSV_MAX_ROWS} rows.`);
  const missing = missingColumns(table.headers, input.mapping);
  if (missing.length) throw new InputError(`The CSV has no column named "${missing[0].slice(0, 100)}".`);
  const teamSize = input.teamSize ?? (Number.isInteger(tournament.importTeamSize) ? tournament.importTeamSize : DEFAULT_TEAM_SIZE);

  const [teams, roster] = await Promise.all([teamData.listTeams(tournament._id), teamData.listRoster(tournament._id)]);
  const plan = planImport(recordsFromTable(table, input.mapping), { teamSize, teams, roster });
  if (teams.length + plan.newTeams.length > MAX_TEAMS) {
    throw new InputError(`This import would make more than ${MAX_TEAMS} teams.`);
  }
  const applied = await teamData.applyImport(tournament._id, plan, 'csv');
  if (input.saveMapping) {
    await data.updateTournament(tournament._id, { importMapping: input.mapping, importTeamSize: teamSize });
  }

  const [allTeams, allRoster] = await Promise.all([teamData.listTeams(tournament._id), teamData.listRoster(tournament._id)]);
  await afterRosterChange(tournament, allTeams.map(t => t._id));
  const summary = {
    ...plan.summary,
    added: plan.summary.added - applied.raced,
    unchanged: plan.summary.unchanged + applied.raced,
    teamsCreated: applied.teamsCreated
  };
  res.json({ summary, teams: staffTeamsView(allTeams, allRoster).teams });
}));

router.put('/:id/import/mapping', handle(async (req, res) => {
  const { tournament } = await loadTeamTournament(req, { staffOnly: true });
  const { mapping, teamSize } = parseImportMapping(req.body);
  const set = { importMapping: mapping };
  if (teamSize !== undefined) set.importTeamSize = teamSize;
  const updated = await data.updateTournament(tournament._id, set);
  if (!updated) throw new HttpError(404, NOT_FOUND);
  res.json({ tournament: staffTournamentView(updated) });
}));

router.post('/:id/import/key', handle(async (req, res) => {
  const { tournament } = await loadTeamTournament(req, { staffOnly: true });
  const importKey = newImportKey();
  const updated = await data.updateTournament(tournament._id, { importKey });
  if (!updated) throw new HttpError(404, NOT_FOUND);
  res.json({ importKey });
}));

// ---- matches (rooms) ----------------------------------------------------------------

/** Match views for a list of matches, as staff or as the given roster member. */
async function matchViews (tournament, matches, { staff, row }) {
  const [teams, roster] = await Promise.all([teamData.listTeams(tournament._id), teamData.listRoster(tournament._id)]);
  return matches.map(match => matchView(match, {
    staff,
    viewer: viewerOf(row),
    teams,
    roster,
    live: staff ? (roomRegistry.get(match._id)?.liveSummary?.() ?? null) : null
  }));
}

router.get('/:id/matches', handle(async (req, res) => {
  const { tournament, staff, row } = await loadTeamTournament(req);
  const matches = await teamData.listMatches(tournament._id, staff ? {} : { teamId: row.teamId });
  res.json({ matches: await matchViews(tournament, matches, { staff, row }) });
}));

/**
 * Replaces a round's rooms. Refused once any of its rooms has started.
 * @param {{ room: number, teams: { teamId: string, table: string }[] }[]} rooms
 */
async function replaceRooms (tournament, round, rooms) {
  const existing = await teamData.listMatches(tournament._id, { roundId: round.id });
  if (existing.some(m => m.status !== 'scheduled')) {
    throw new InputError('Rooms in this round have already started. Reset them before changing the rooms.');
  }
  const roster = await teamData.listRoster(tournament._id);
  const docs = rooms.map(room => teamData.newMatchDoc({
    tournamentId: tournament._id,
    roundId: round.id,
    room: room.room,
    teams: room.teams.map(entry => ({
      teamId: entry.teamId,
      table: entry.table,
      lineup: defaultLineup(roster.filter(r => String(r.teamId) === String(entry.teamId)))
    }))
  }));
  roomRegistry.killAll({ tournamentId: tournament._id, roundId: round.id }, 'The organizer changed the rooms for this round.');
  const stored = await teamData.replaceRoundMatches(tournament._id, round.id, docs);
  return await matchViews(tournament, stored, { staff: true, row: null });
}

router.post('/:id/rounds/:roundId/matches/auto', handle(async (req, res) => {
  const { tournament } = await loadTeamTournament(req, { staffOnly: true });
  const round = findRound(tournament, req.params.roundId);
  const { method, byDivision } = parseAutoMatches(req.body);
  const [teams, matches] = await Promise.all([teamData.listTeams(tournament._id), teamData.listMatches(tournament._id)]);
  if (!teams.length) throw new InputError('Add teams before making rooms.');
  const rooms = assignRooms(teams, { method, byDivision, totals: teamTotals(matches) });
  res.json({ matches: await replaceRooms(tournament, round, rooms) });
}));

router.put('/:id/rounds/:roundId/matches', handle(async (req, res) => {
  const { tournament } = await loadTeamTournament(req, { staffOnly: true });
  const round = findRound(tournament, req.params.roundId);
  const { rooms } = parseRooms(req.body);
  const teams = new Set((await teamData.listTeams(tournament._id)).map(t => String(t._id)));
  if (rooms.some(ids => ids.some(id => !teams.has(String(id))))) throw new InputError('One of those teams is not in this tournament.');
  res.json({ matches: await replaceRooms(tournament, round, roomsFromGroups(rooms)) });
}));

router.put('/:id/matches/:matchId/lineup', handle(async (req, res) => {
  const { tournament, staff, row } = await loadTeamTournament(req);
  const input = parseLineup(req.body);
  const match = await loadMatch(tournament, req.params.matchId);
  if (!staff && !leadsTeam(row, input.teamId)) {
    throw new HttpError(403, 'Only the organizer, the team\'s coach or its captain can set its lineup.');
  }
  if (!match.teams.some(t => String(t.teamId) === String(input.teamId))) throw new InputError('That team is not in this room.');
  if (match.status !== 'scheduled') throw new InputError('Lineups are locked once the match starts.');
  const members = await teamData.listRoster(tournament._id, { teamId: input.teamId });
  const result = validateLineup(input, members);
  if (result.error) throw new InputError(result.error);
  const updated = await teamData.setLineup(match, input.teamId, result.lineup);
  if (!updated) throw new InputError('Lineups are locked once the match starts.');
  reloadRooms([String(match._id)]);
  const [view] = await matchViews(tournament, [updated], { staff, row });
  res.json({ match: view });
}));

export default router;
