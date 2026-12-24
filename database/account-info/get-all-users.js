import { users } from './collections.js';

// Only what the admin console shows. Password and token hashes stay here.
const ADMIN_CONSOLE_FIELDS = {
  username: 1,
  usernameSet: 1,
  name: 1,
  email: 1,
  verifiedEmail: 1,
  photo: 1,
  picture: 1,
  googleId: 1,
  createdAt: 1,
  deactivatedAt: 1,
  admin: 1,
  tournamentOrganizer: 1,
  ban: 1,
  banHistory: 1
};

/**
 * Every user, newest first, for the admin console.
 * @returns {Promise<Array>}
 */
async function getAllUsers () {
  return await users.find({}, { projection: ADMIN_CONSOLE_FIELDS }).sort({ createdAt: -1 }).toArray();
}

export default getAllUsers;
