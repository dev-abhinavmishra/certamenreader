// The tournament engine wired to MongoDB and the real session cookie. Tests
// use the pieces in this folder with fakes instead of importing this file.

import * as data from '../../database/tournaments/tournaments.js';
import * as teams from '../../database/tournaments/teams.js';
import { getPacketQuestions } from '../../database/tournaments/questions.js';
import getUser from '../../database/account-info/get-user.js';
import { users } from '../../database/account-info/collections.js';
import { emailKey } from '../email-address.js';
import { getVerifiedUsername, getVerifiedUsernameFromCookie } from '../authentication.js';
import { parseObjectId } from '../validate.js';
import { createBetaGate } from './beta-gate.js';
import { createTournamentConnectionHandler } from './connection.js';
import { buildRoundQuestions } from './questions.js';
import { registry } from './registry.js';
import { createRoomConnectionHandler } from './room-connection.js';
import { roomRegistry } from './room-registry.js';
import { accessOf } from './shape.js';
import { touchPlayerPresence } from '../../database/account-info/presence.js';

/** The questions a round reads, in order (server memory only). */
export async function loadRoundQuestions (round) {
  const packet = await getPacketQuestions(round.setName, round.packetNumber);
  return packet ? buildRoundQuestions(packet.tossups, packet.bonuses) : [];
}

export const store = {
  getTournament: data.getTournament,
  getEntry: data.getEntry,
  getAttempt: data.getAttempt,
  createAttempt: data.createAttempt,
  updateAttempt: data.updateAttempt,
  loadRoundQuestions
};

/**
 * What a user may do with tournaments. Admins create and manage every
 * tournament. Users an admin has made tournament organizers create
 * tournaments and manage the ones they organize. Nobody else creates or
 * manages any, including tournaments they organized before losing the role.
 * Under LOCAL_DEV_BYPASS_AUTH the dev user isn't in the users collection but
 * counts as an admin, as in routes/admin.
 * @param {string | null} username
 * @returns {Promise<{ admin: boolean, organizer: boolean }>} organizer: may create and run tournaments
 */
export async function tournamentAccess (username) {
  if (!username) return { admin: false, organizer: false };
  if (process.env.LOCAL_DEV_BYPASS_AUTH === 'true' && username === (process.env.DEV_USERNAME || 'local@dev')) {
    return { admin: true, organizer: true };
  }
  return accessOf(await getUser(username));
}

/**
 * The account a tournament can be handed to, found by username or else by
 * email address (Gmail dots and +tags ignored, as at sign-in).
 * @param {string} identifier
 * @returns {Promise<{ username: string, admin?: boolean, tournamentOrganizer?: boolean } | null>}
 */
export async function findAccount (identifier) {
  const projection = { username: 1, admin: 1, tournamentOrganizer: 1 };
  const byName = await users.findOne({ username: identifier }, { projection });
  if (byName) return byName;
  const key = emailKey(identifier);
  return key ? await users.findOne({ emailKey: key }, { projection }) : null;
}

export const betaGate = createBetaGate({ getAccess: tournamentAccess, getUsername: getVerifiedUsername });

/** What a team room reads and writes (server/tournament/room-session.js). */
export const roomStore = {
  getTournament: data.getTournament,
  getMatch: teams.getMatch,
  getMatchRoster: teams.getMatchRoster,
  updateMatch: teams.updateMatch,
  linkRosterAccount: teams.linkRosterAccount,
  loadRoundQuestions
};

const handleRoomConnection = createRoomConnectionHandler({
  store: roomStore,
  registry: roomRegistry,
  getAccess: tournamentAccess,
  parseId: parseObjectId,
  roomOptions: { onActivity: touchPlayerPresence }
});

export const handleTournamentConnection = createTournamentConnectionHandler({
  store,
  registry,
  getUsername: req => getVerifiedUsernameFromCookie(req.headers.cookie),
  mayUse: betaGate.mayUse,
  parseId: parseObjectId,
  roomHandler: handleRoomConnection,
  onActivity: touchPlayerPresence
});

export { registry, roomRegistry };
