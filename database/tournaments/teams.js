// Teams, roster and matches (rooms) of team tournaments. Ids are accepted as
// ObjectIds or 24-character hex strings. Inside a match document team ids are
// ObjectIds and roster ids are hex strings (see the team tournament contract).
//
// Sorting is done here in JavaScript rather than by MongoDB: the lists are
// small (one tournament's teams, roster or matches).

import { tournamentMatches, tournamentRoster, tournamentTeams } from './collections.js';
import { users } from '../account-info/collections.js';
import { emailKey as toEmailKey } from '../../server/email-address.js';
import { reconcileLineup, sameLineup } from '../../server/tournament/team-logic.js';
import { parseObjectId } from '../../server/validate.js';

/** Thrown when a unique index (team name, roster email) refuses a write. */
export class DuplicateError extends Error {}

const isDuplicate = err => err?.code === 11000;
const toId = value => parseObjectId(value);
const byOrder = (a, b) => (Number(a.order) || 0) - (Number(b.order) || 0) || String(a._id).localeCompare(String(b._id));
const byName = (a, b) => String(a.nameKey ?? a.name).localeCompare(String(b.nameKey ?? b.name));

// ---- teams --------------------------------------------------------------------------

export async function listTeams (tournamentId) {
  const id = toId(tournamentId);
  if (!id) return [];
  return (await tournamentTeams.find({ tournamentId: id }).toArray()).sort(byName);
}

export async function getTeam (teamId) {
  const id = toId(teamId);
  return id ? await tournamentTeams.findOne({ _id: id }) : null;
}

/**
 * @param {{ tournamentId, name: string, nameKey: string, division: string, groupKey?: string|null }} fields
 * @returns {Promise<object>} the stored team
 * @throws {DuplicateError} when the tournament already has a team with that name
 */
export async function createTeam ({ tournamentId, name, nameKey, division, groupKey = null }) {
  const doc = { tournamentId: toId(tournamentId), name, nameKey, division: division ?? '', groupKey, createdAt: new Date() };
  try {
    const result = await tournamentTeams.insertOne(doc);
    return { ...doc, _id: result.insertedId };
  } catch (err) {
    if (isDuplicate(err)) throw new DuplicateError('A team with that name already exists.');
    throw err;
  }
}

/** $set on a team. @returns {Promise<object|null>} the updated team */
export async function updateTeam (teamId, set) {
  try {
    const result = await tournamentTeams.findOneAndUpdate({ _id: toId(teamId) }, { $set: set }, { returnDocument: 'after' });
    return result.value;
  } catch (err) {
    if (isDuplicate(err)) throw new DuplicateError('A team with that name already exists.');
    throw err;
  }
}

/**
 * Deletes a team with its roster rows, and takes it out of the scheduled
 * matches it was placed in (a match left with no team is deleted). The caller
 * checks first that it is in no live or finished match.
 * @returns {Promise<string[]>} ids of the matches that changed
 */
export async function deleteTeam (team) {
  const changed = [];
  for (const match of await listMatches(team.tournamentId, { teamId: team._id })) {
    if (match.status !== 'scheduled') continue;
    const teams = match.teams.filter(t => String(t.teamId) !== String(team._id));
    if (teams.length === 0) {
      await tournamentMatches.deleteOne({ _id: match._id, status: 'scheduled' });
    } else {
      const scores = { ...(match.scores ?? {}) };
      delete scores[String(team._id)];
      await tournamentMatches.updateOne({ _id: match._id, status: 'scheduled' }, { $set: { teams, scores } });
    }
    changed.push(String(match._id));
  }
  await tournamentRoster.deleteMany({ teamId: team._id });
  await tournamentTeams.deleteOne({ _id: team._id });
  return changed;
}

// ---- roster -------------------------------------------------------------------------

/** A tournament's roster rows (optionally one team's), in team order. */
export async function listRoster (tournamentId, { teamId } = {}) {
  const id = toId(tournamentId);
  if (!id) return [];
  const filter = { tournamentId: id };
  if (teamId !== undefined) {
    const team = toId(teamId);
    if (!team) return [];
    filter.teamId = team;
  }
  return (await tournamentRoster.find(filter).toArray()).sort(byOrder);
}

export async function getRosterRow (rosterId) {
  const id = toId(rosterId);
  return id ? await tournamentRoster.findOne({ _id: id }) : null;
}

/** The roster row linked to this account in a tournament, or null. */
export async function getRosterForUser (tournamentId, username) {
  const id = toId(tournamentId);
  if (!id || typeof username !== 'string' || !username) return null;
  return await tournamentRoster.findOne({ tournamentId: id, username });
}

/** The roster row with this email key in a tournament, or null. */
export async function getRosterByEmailKey (tournamentId, emailKey) {
  const id = toId(tournamentId);
  if (!id || typeof emailKey !== 'string') return null;
  return await tournamentRoster.findOne({ tournamentId: id, emailKey });
}

/** The next sign-up position on a team. */
export async function nextOrder (teamId) {
  const rows = await tournamentRoster.find({ teamId: toId(teamId) }, { projection: { order: 1 } }).toArray();
  return rows.reduce((max, row) => Math.max(max, Number(row.order) || 0), 0) + 1;
}

/**
 * Adds a roster row.
 * @throws {DuplicateError} when the email is already on this tournament's roster
 */
export async function createRosterRow (fields) {
  const doc = {
    tournamentId: toId(fields.tournamentId),
    teamId: toId(fields.teamId),
    email: fields.email,
    emailKey: fields.emailKey,
    name: fields.name,
    role: fields.role,
    captain: Boolean(fields.captain),
    username: null,
    order: fields.order,
    source: fields.source,
    createdAt: new Date()
  };
  try {
    const result = await tournamentRoster.insertOne(doc);
    return { ...doc, _id: result.insertedId };
  } catch (err) {
    if (isDuplicate(err)) throw new DuplicateError('That email address is already on the roster.');
    throw err;
  }
}

/** $set on a roster row. @returns {Promise<object|null>} the updated row */
export async function updateRosterRow (rosterId, set) {
  try {
    const result = await tournamentRoster.findOneAndUpdate({ _id: toId(rosterId) }, { $set: set }, { returnDocument: 'after' });
    return result.value;
  } catch (err) {
    if (isDuplicate(err)) throw new DuplicateError('That email address is already on the roster.');
    throw err;
  }
}

export async function deleteRosterRow (rosterId) {
  const result = await tournamentRoster.deleteOne({ _id: toId(rosterId) });
  return result.deletedCount > 0;
}

/** Makes every other member of the team not captain. */
export async function clearOtherCaptains (teamId, keepRosterId) {
  await tournamentRoster.updateMany(
    { teamId: toId(teamId), captain: true, _id: { $ne: toId(keepRosterId) } },
    { $set: { captain: false } }
  );
}

/**
 * Links roster rows to the account that signs in with their email: sets
 * `username` on rows with the account's email key that aren't already its.
 * Accounts whose email isn't verified link nothing.
 * @param {string} username
 * @param {any} [tournamentId] - only this tournament
 * @returns {Promise<object[]>} the account's roster rows (in that tournament)
 */
export async function linkRosterAccount (username, tournamentId) {
  if (typeof username !== 'string' || !username) return [];
  const tid = tournamentId === undefined ? undefined : toId(tournamentId);
  if (tournamentId !== undefined && !tid) return [];
  const user = await users.findOne({ username }, { projection: { email: 1, emailKey: 1, verifiedEmail: 1 } });
  const key = user && user.verifiedEmail !== false ? (user.emailKey || toEmailKey(user.email)) : null;
  if (key) {
    const filter = { emailKey: key, username: { $ne: username } };
    if (tid) filter.tournamentId = tid;
    await tournamentRoster.updateMany(filter, { $set: { username } });
  }
  const rows = { username };
  if (tid) rows.tournamentId = tid;
  return await tournamentRoster.find(rows).toArray();
}

/**
 * Links new roster rows to accounts that already exist for their emails, so
 * staff see them as linked straight away.
 */
export async function linkExistingAccounts (tournamentId, emailKeys) {
  const keys = [...new Set(emailKeys.filter(Boolean))];
  if (!keys.length) return;
  const found = await users.find({ emailKey: { $in: keys } }, { projection: { username: 1, emailKey: 1, verifiedEmail: 1 } }).toArray();
  for (const user of found) {
    if (user.verifiedEmail === false || typeof user.username !== 'string') continue;
    await tournamentRoster.updateMany(
      { tournamentId: toId(tournamentId), emailKey: user.emailKey, username: { $ne: user.username } },
      { $set: { username: user.username } }
    );
  }
}

/** Players (not coaches) on the roster of each tournament, keyed by id string. */
export async function countRosterPlayers (tournamentIds) {
  const counts = new Map();
  if (!tournamentIds.length) return counts;
  const rows = await tournamentRoster.find({ tournamentId: { $in: tournamentIds } }, { projection: { tournamentId: 1, role: 1 } }).toArray();
  for (const row of rows) {
    if (row.role !== 'player') continue;
    const key = String(row.tournamentId);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/**
 * Applies a plan from team-logic planImport: creates its teams, adds and
 * changes roster rows, links accounts. A team created by a concurrent import
 * in the meantime is reused; a row added concurrently counts as unchanged.
 * @returns {Promise<{ teamsCreated: number, raced: number }>}
 */
export async function applyImport (tournamentId, plan, source) {
  const tid = toId(tournamentId);
  const refs = new Map();
  let teamsCreated = 0;
  for (const team of plan.newTeams) {
    try {
      const created = await createTeam({ tournamentId: tid, name: team.name, nameKey: team.nameKey, division: team.division, groupKey: team.groupKey });
      refs.set(team.ref, created._id);
      teamsCreated++;
    } catch (err) {
      if (!(err instanceof DuplicateError)) throw err;
      const existing = await tournamentTeams.findOne({ tournamentId: tid, nameKey: team.nameKey });
      if (!existing) throw err;
      refs.set(team.ref, existing._id);
    }
  }
  const teamId = ref => refs.get(ref) ?? toId(ref);

  let raced = 0;
  for (const row of plan.inserts) {
    try {
      await createRosterRow({ ...row, tournamentId: tid, teamId: teamId(row.teamRef), source });
    } catch (err) {
      if (!(err instanceof DuplicateError)) throw err;
      raced++;
    }
  }
  for (const update of plan.updates) {
    const set = { ...update.set };
    if (update.teamRef) set.teamId = teamId(update.teamRef);
    await tournamentRoster.updateOne({ _id: update._id }, { $set: set });
  }
  await linkExistingAccounts(tid, plan.inserts.map(row => row.emailKey));
  return { teamsCreated, raced };
}

// ---- matches ------------------------------------------------------------------------

export async function getMatch (matchId) {
  const id = toId(matchId);
  return id ? await tournamentMatches.findOne({ _id: id }) : null;
}

/** A tournament's matches, optionally one round's or one team's, by round then room. */
export async function listMatches (tournamentId, { roundId, teamId } = {}) {
  const id = toId(tournamentId);
  if (!id) return [];
  const filter = { tournamentId: id };
  if (roundId !== undefined) filter.roundId = roundId;
  let matches = await tournamentMatches.find(filter).toArray();
  if (teamId !== undefined) matches = matches.filter(m => (m.teams ?? []).some(t => String(t.teamId) === String(teamId)));
  return matches.sort((a, b) => String(a.roundId).localeCompare(String(b.roundId)) || (a.room - b.room));
}

/** $set (and optionally $unset) on a match. */
export async function updateMatch (matchId, set, unset) {
  const update = {};
  if (set && Object.keys(set).length) update.$set = set;
  if (unset && Object.keys(unset).length) update.$unset = unset;
  if (!Object.keys(update).length) return;
  await tournamentMatches.updateOne({ _id: toId(matchId) }, update);
}

/**
 * Sets one team's lineup, only while the match is still scheduled.
 * @returns {Promise<object|null>} the updated match, or null if it has started
 */
export async function setLineup (match, teamId, lineup) {
  const teams = match.teams.map(t => String(t.teamId) === String(teamId) ? { ...t, lineup } : t);
  const result = await tournamentMatches.findOneAndUpdate(
    { _id: match._id, status: 'scheduled' },
    { $set: { teams } },
    { returnDocument: 'after' }
  );
  return result.value;
}

/**
 * The teams of a match and their roster, in match.teams order (for the room
 * engine).
 * @returns {Promise<{ teamId: string, name: string, division: string, members: object[] }[]>}
 */
export async function getMatchRoster (match) {
  const ids = (match?.teams ?? []).map(t => toId(t.teamId)).filter(Boolean);
  if (!ids.length) return [];
  const [teams, rows] = await Promise.all([
    tournamentTeams.find({ _id: { $in: ids } }).toArray(),
    tournamentRoster.find({ teamId: { $in: ids } }).toArray()
  ]);
  return match.teams.map(entry => {
    const teamId = String(entry.teamId);
    const team = teams.find(t => String(t._id) === teamId);
    return {
      teamId,
      name: team?.name ?? 'Removed team',
      division: team?.division ?? '',
      members: rows
        .filter(row => String(row.teamId) === teamId)
        .sort(byOrder)
        .map(row => ({
          rosterId: String(row._id),
          name: row.name,
          username: row.username ?? null,
          role: row.role,
          captain: Boolean(row.captain),
          order: row.order
        }))
    };
  });
}

/** A new, scheduled match document. */
export function newMatchDoc ({ tournamentId, roundId, room, teams }) {
  const scores = {};
  for (const team of teams) scores[String(team.teamId)] = 0;
  return {
    tournamentId: toId(tournamentId),
    roundId,
    room,
    teams: teams.map(t => ({ teamId: toId(t.teamId), table: t.table, lineup: t.lineup })),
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
    createdAt: new Date()
  };
}

/**
 * Replaces a round's scheduled matches. The caller checks first that none of
 * the round's matches has started.
 * @returns {Promise<object[]>} the stored matches
 */
export async function replaceRoundMatches (tournamentId, roundId, docs) {
  const tid = toId(tournamentId);
  await tournamentMatches.deleteMany({ tournamentId: tid, roundId, status: 'scheduled' });
  if (!docs.length) return [];
  const result = await tournamentMatches.insertMany(docs.map(doc => ({ ...doc })));
  return docs.map((doc, i) => ({ ...doc, _id: result.insertedIds[i] }));
}

/**
 * Brings the lineups of the given teams' scheduled matches up to date with
 * the roster (automatic lineups are derived again; hand-made ones lose seats
 * whose player left).
 * @returns {Promise<string[]>} ids of every scheduled match those teams are in
 *   (their rooms should re-read the roster even when no lineup changed)
 */
export async function refreshLineups (tournamentId, teamIds) {
  const wanted = new Set(teamIds.filter(Boolean).map(String));
  if (!wanted.size) return [];
  const matches = (await listMatches(tournamentId)).filter(m =>
    m.status === 'scheduled' && (m.teams ?? []).some(t => wanted.has(String(t.teamId))));
  if (!matches.length) return [];
  const roster = await listRoster(tournamentId);
  for (const match of matches) {
    let dirty = false;
    const teams = match.teams.map(entry => {
      if (!wanted.has(String(entry.teamId))) return entry;
      const members = roster.filter(row => String(row.teamId) === String(entry.teamId));
      const lineup = reconcileLineup(entry.lineup, members);
      if (sameLineup(lineup, entry.lineup)) return entry;
      dirty = true;
      return { ...entry, lineup };
    });
    if (dirty) await tournamentMatches.updateOne({ _id: match._id, status: 'scheduled' }, { $set: { teams } });
  }
  return matches.map(m => String(m._id));
}
