import { users } from './collections.js';

/**
 * Grant or remove the tournament organizer role. Tournament organizers may
 * create tournaments and manage the ones they organize; admins manage all of
 * them without needing this role.
 * @param {import('mongodb').ObjectId} userId
 * @param {boolean} tournamentOrganizer
 * @returns {Promise<boolean>} false when no such user exists.
 */
async function setTournamentOrganizer (userId, tournamentOrganizer) {
  const result = await users.updateOne(
    { _id: userId },
    { $set: { tournamentOrganizer } }
  );
  return result.matchedCount === 1;
}

export default setTournamentOrganizer;
