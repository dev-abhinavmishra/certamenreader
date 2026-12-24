import { users } from './collections.js';

// Never sent to the user: the email-verification and password-reset token
// hashes, and admins' notes on a ban.
const PRIVATE_FIELDS = { verifyTokenHash: 0, verifyTokenExpires: 0, resetTokenHash: 0, resetTokenExpires: 0, ban: 0, banHistory: 0 };

/**
 * Get the user with the given username.
 * @param {String} username
 * @param {Boolean} [showPassword=false] Whether to include the password hash.
 */
async function getUser (username, showPassword = false) {
  return await users.findOne(
    { username },
    { projection: showPassword ? PRIVATE_FIELDS : { ...PRIVATE_FIELDS, password: 0 } }
  );
}

export default getUser;
