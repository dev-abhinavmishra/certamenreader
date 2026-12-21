import {
  tournaments, tournamentEntries, tournamentAttempts, tournamentMatches, tournamentRoster, tournamentTeams
} from './collections.js';

/**
 * @param {object} doc - a validated tournament document without _id
 * @returns {Promise<object>} the stored document
 */
export async function createTournament (doc) {
  const result = await tournaments.insertOne(doc);
  return { ...doc, _id: result.insertedId };
}

/** @param {import('mongodb').ObjectId} id */
export async function getTournament (id) {
  return await tournaments.findOne({ _id: id });
}

/**
 * The tournaments to list for a user: every tournament for an admin (`all`);
 * otherwise the ones they are entered in or on the roster of, plus the ones
 * they organize while they hold the tournament organizer role (`organized`).
 * @param {string} username
 * @param {{ all?: boolean, organized?: boolean }} [options]
 */
export async function listTournamentsForUser (username, { all = false, organized = false } = {}) {
  if (all) {
    return await tournaments.find({}).sort({ createdAt: -1 }).limit(1000).toArray();
  }
  const [entries, rosterRows] = await Promise.all([
    tournamentEntries.find({ username, removed: { $ne: true } }, { projection: { tournamentId: 1 } }).toArray(),
    tournamentRoster.find({ username }, { projection: { tournamentId: 1 } }).toArray()
  ]);
  const ids = [...entries, ...rosterRows].map(e => e.tournamentId);
  return await tournaments
    .find(organized ? { $or: [{ organizer: username }, { _id: { $in: ids } }] } : { _id: { $in: ids } })
    .sort({ createdAt: -1 })
    .limit(1000)
    .toArray();
}

/**
 * $set on a tournament.
 * @returns {Promise<object | null>} the updated document
 */
export async function updateTournament (id, set) {
  const result = await tournaments.findOneAndUpdate(
    { _id: id },
    { $set: { ...set, updatedAt: new Date() } },
    { returnDocument: 'after' }
  );
  return result.value;
}

/** Deletes a tournament with its entries and attempts, and its teams, roster and matches. */
export async function deleteTournament (id) {
  await tournamentAttempts.deleteMany({ tournamentId: id });
  await tournamentEntries.deleteMany({ tournamentId: id });
  await tournamentMatches.deleteMany({ tournamentId: id });
  await tournamentRoster.deleteMany({ tournamentId: id });
  await tournamentTeams.deleteMany({ tournamentId: id });
  await tournaments.deleteOne({ _id: id });
}

/** @returns {Promise<object | null>} the updated tournament */
export async function addRound (id, round) {
  const result = await tournaments.findOneAndUpdate(
    { _id: id },
    { $push: { rounds: round }, $set: { updatedAt: new Date() } },
    { returnDocument: 'after' }
  );
  return result.value;
}

/**
 * Changes some fields of one round.
 * @returns {Promise<object | null>} the updated tournament, or null if the round is gone
 */
export async function updateRound (id, roundId, fields) {
  const set = { updatedAt: new Date() };
  for (const [key, value] of Object.entries(fields)) set[`rounds.$.${key}`] = value;
  const result = await tournaments.findOneAndUpdate(
    { _id: id, 'rounds.id': roundId },
    { $set: set },
    { returnDocument: 'after' }
  );
  return result.value;
}

/** Removes a round and every attempt at it, and its team matches. */
export async function deleteRound (id, roundId) {
  const result = await tournaments.findOneAndUpdate(
    { _id: id },
    { $pull: { rounds: { id: roundId } }, $set: { updatedAt: new Date() } },
    { returnDocument: 'after' }
  );
  await tournamentAttempts.deleteMany({ tournamentId: id, roundId });
  await tournamentMatches.deleteMany({ tournamentId: id, roundId });
  return result.value;
}

// ---- entries ------------------------------------------------------------------

export async function getEntry (tournamentId, username) {
  return await tournamentEntries.findOne({ tournamentId, username });
}

/** Entries of a tournament; removed ones only when asked. */
export async function listEntries (tournamentId, { includeRemoved = false } = {}) {
  const filter = includeRemoved ? { tournamentId } : { tournamentId, removed: { $ne: true } };
  return await tournamentEntries.find(filter).sort({ registeredAt: 1 }).toArray();
}

/** Player counts (not removed) for several tournaments, keyed by id string. */
export async function countEntries (tournamentIds) {
  const rows = await tournamentEntries.aggregate([
    { $match: { tournamentId: { $in: tournamentIds }, removed: { $ne: true } } },
    { $group: { _id: '$tournamentId', count: { $sum: 1 } } }
  ]).toArray();
  return new Map(rows.map(row => [String(row._id), row.count]));
}

/** Registers a player; registering again changes nothing. */
export async function registerEntry (tournamentId, username, displayName) {
  await tournamentEntries.updateOne(
    { tournamentId, username },
    { $setOnInsert: { tournamentId, username, displayName, registeredAt: new Date() } },
    { upsert: true }
  );
}

/**
 * Takes a player out. A player leaving deletes the entry (they may register
 * again); staff removing them keeps it marked removed so they can't.
 */
export async function removeEntry (tournamentId, username, { byStaff }) {
  if (byStaff) {
    const result = await tournamentEntries.updateOne(
      { tournamentId, username },
      { $set: { removed: true, removedAt: new Date() } }
    );
    return result.matchedCount > 0;
  }
  const result = await tournamentEntries.deleteOne({ tournamentId, username });
  return result.deletedCount > 0;
}

// ---- attempts -----------------------------------------------------------------

export async function getAttempt (tournamentId, roundId, username) {
  return await tournamentAttempts.findOne({ tournamentId, roundId, username });
}

/**
 * Creates an attempt. The unique index allows one per player per round.
 * @returns {Promise<object | null>} the stored attempt, or null if one already exists
 */
export async function createAttempt (doc) {
  try {
    const result = await tournamentAttempts.insertOne({ ...doc });
    return { ...doc, _id: result.insertedId };
  } catch (err) {
    if (err?.code === 11000) return null;
    throw err;
  }
}

/** $set (and optionally $unset) on an attempt. */
export async function updateAttempt (id, set, unset) {
  const update = {};
  if (set && Object.keys(set).length) update.$set = set;
  if (unset && Object.keys(unset).length) update.$unset = unset;
  if (!Object.keys(update).length) return;
  await tournamentAttempts.updateOne({ _id: id }, update);
}

/** Attempts in a tournament, optionally for one round or one player. */
export async function listAttempts (tournamentId, { roundId, username } = {}) {
  const filter = { tournamentId };
  if (roundId !== undefined) filter.roundId = roundId;
  if (username !== undefined) filter.username = username;
  return await tournamentAttempts.find(filter).sort({ startedAt: 1 }).toArray();
}

export async function deleteAttempt (tournamentId, roundId, username) {
  const result = await tournamentAttempts.deleteOne({ tournamentId, roundId, username });
  return result.deletedCount > 0;
}
