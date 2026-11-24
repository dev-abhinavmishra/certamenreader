// What each role is shown of a tournament. Player and visitor views are built
// field by field from an allow-list, never by deleting fields from the stored
// document, so a field added to the document later stays private by default.

import { countedViolations, hasWindowClosed, normalizeSettings, toTime, tournamentFormat, violationLimit } from './logic.js';

/**
 * What a user account may do with tournaments: admins create and manage all
 * of them; tournament organizers create tournaments and manage their own.
 * @param {{ admin?: boolean, tournamentOrganizer?: boolean } | null} user
 * @returns {{ admin: boolean, organizer: boolean }}
 */
export function accessOf (user) {
  const admin = user?.admin === true;
  return { admin, organizer: admin || user?.tournamentOrganizer === true };
}

/**
 * 'organizer' | 'admin' | null — staff may manage the tournament. The
 * tournament's organizer counts only while they still hold the tournament
 * organizer role (or are an admin); site admins manage every tournament.
 * @param {object} tournament
 * @param {string | null} username
 * @param {{ admin: boolean, organizer: boolean }} access - from tournamentAccess()
 */
export function staffRole (tournament, username, access) {
  if (access?.organizer && username && tournament?.organizer === username) return 'organizer';
  return access?.admin ? 'admin' : null;
}

const idString = value => value === null || value === undefined ? value : String(value);

/** A player's own summary of one attempt. */
export function attemptSummary (attempt) {
  if (!attempt) return null;
  return {
    status: attempt.status,
    score: Number(attempt.score) || 0,
    violationCount: countedViolations(attempt)
  };
}

// Only the roster fields a mapping may name, each a column title or null.
const MAPPING_KEYS = ['email', 'name', 'team', 'division', 'role', 'captain'];

function mappingView (mapping) {
  if (!mapping || typeof mapping !== 'object') return null;
  const view = {};
  for (const key of MAPPING_KEYS) view[key] = typeof mapping[key] === 'string' ? mapping[key] : null;
  return view;
}

/** `{ format }` when the stored tournament has one (tournaments made before formats existed don't). */
function storedFormat (tournament) {
  return typeof tournament.format === 'string' ? { format: tournamentFormat(tournament) } : {};
}

/** Everything, for the organizer and admins. */
export function staffTournamentView (tournament) {
  const format = tournamentFormat(tournament);
  const view = {
    _id: idString(tournament._id),
    name: tournament.name,
    description: tournament.description ?? '',
    organizer: tournament.organizer,
    format,
    mode: tournament.mode,
    answerMode: tournament.answerMode,
    status: tournament.status,
    joinCode: tournament.joinCode,
    settings: normalizeSettings(tournament.settings, format),
    rounds: (tournament.rounds ?? []).map(round => ({
      id: round.id,
      name: round.name,
      setName: round.setName,
      packetNumber: round.packetNumber,
      startsAt: round.startsAt,
      joinWindowMinutes: round.joinWindowMinutes,
      questionCount: round.questionCount ?? 0
    })),
    createdAt: tournament.createdAt,
    updatedAt: tournament.updatedAt
  };
  if (format === 'team') {
    view.importKey = tournament.importKey ?? null;
    view.importMapping = mappingView(tournament.importMapping);
    view.importTeamSize = Number.isInteger(tournament.importTeamSize) ? tournament.importTeamSize : 4;
  }
  return view;
}

/**
 * A registered player's view: the schedule and their own results only. No
 * set, packet, join code or question data.
 * @param {object} tournament
 * @param {Map<string, object> | object} attemptsByRound - the player's own attempts keyed by round id
 */
export function playerTournamentView (tournament, attemptsByRound = {}) {
  const attemptFor = id => attemptsByRound instanceof Map ? attemptsByRound.get(id) : attemptsByRound[id];
  return {
    _id: idString(tournament._id),
    name: tournament.name,
    description: tournament.description ?? '',
    organizer: tournament.organizer,
    ...storedFormat(tournament),
    mode: tournament.mode,
    answerMode: tournament.answerMode,
    status: tournament.status,
    rounds: (tournament.rounds ?? []).map(round => ({
      id: round.id,
      name: round.name,
      startsAt: round.startsAt,
      joinWindowMinutes: round.joinWindowMinutes,
      questionCount: round.questionCount ?? 0,
      myAttempt: attemptSummary(attemptFor(round.id))
    }))
  };
}

/** Someone with the join link who hasn't registered yet. */
export function visitorTournamentView (tournament) {
  return {
    _id: idString(tournament._id),
    name: tournament.name,
    description: tournament.description ?? '',
    organizer: tournament.organizer,
    ...storedFormat(tournament),
    status: tournament.status
  };
}

/** The round whose join window closes next, or null when every round is over. */
export function nextRound (tournament, now) {
  const upcoming = (tournament.rounds ?? [])
    .filter(round => !hasWindowClosed(round, now))
    .sort((a, b) => toTime(a.startsAt) - toTime(b.startsAt));
  const round = upcoming[0];
  return round ? { id: round.id, name: round.name, startsAt: round.startsAt } : null;
}

/** One row of GET /api/tournaments. */
export function tournamentSummary (tournament, role, playerCount, now) {
  return {
    _id: idString(tournament._id),
    name: tournament.name,
    description: tournament.description ?? '',
    organizer: tournament.organizer,
    format: tournamentFormat(tournament),
    mode: tournament.mode,
    status: tournament.status,
    role,
    roundCount: (tournament.rounds ?? []).length,
    nextRound: nextRound(tournament, now),
    playerCount: playerCount ?? 0
  };
}

/**
 * Standings. Players only see a round's scores once its join window has
 * closed; staff see everything live. Accounts whose username is an email
 * address are shown to other players by display name only.
 * @param {object} tournament
 * @param {object[]} entries - non-removed entries
 * @param {object[]} attempts - every attempt in the tournament
 * @param {{ staff: boolean, now: number, viewer: string }} options
 */
export function buildStandings (tournament, entries, attempts, { staff, now, viewer }) {
  const rounds = tournament.rounds ?? [];
  const visible = new Set(rounds.filter(r => staff || hasWindowClosed(r, now)).map(r => r.id));
  const byUser = new Map();
  for (const attempt of attempts) {
    if (!visible.has(attempt.roundId)) continue;
    if (!byUser.has(attempt.username)) byUser.set(attempt.username, {});
    byUser.get(attempt.username)[attempt.roundId] = {
      score: Number(attempt.score) || 0,
      status: attempt.status
    };
  }
  const standings = entries.map(entry => {
    const byRound = byUser.get(entry.username) ?? {};
    const total = Object.values(byRound).reduce((sum, r) => sum + r.score, 0);
    const me = entry.username === viewer;
    const hideUsername = !staff && !me && entry.username.includes('@');
    const row = {
      username: hideUsername ? entry.displayName : entry.username,
      displayName: entry.displayName,
      total,
      byRound
    };
    if (me) row.me = true;
    return row;
  });
  standings.sort((a, b) => b.total - a.total || String(a.displayName).localeCompare(String(b.displayName)));
  return { rounds: rounds.map(r => ({ id: r.id, name: r.name })), standings };
}

/** An attempt as staff see it in the attempts list. */
export function staffAttemptView (attempt, settings) {
  return {
    ...attempt,
    _id: idString(attempt._id),
    tournamentId: idString(attempt.tournamentId),
    questions: (attempt.questions ?? []).map(q => q && { ...q, tossupId: idString(q.tossupId) }),
    violationCount: countedViolations(attempt),
    violationLimit: violationLimit(settings, attempt)
  };
}
