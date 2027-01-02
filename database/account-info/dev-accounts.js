import { users } from './collections.js';

// Accounts with `dev: true`, set by hand in the database, get a badge beside
// their name. Kept in memory because joining a room can't wait for a lookup.
const KEEP_MS = 60 * 1000;

let names = new Set();
let checkedAt = 0;

async function refresh () {
  checkedAt = Date.now();
  try {
    names = new Set((await users.find({ dev: true }).toArray()).map(user => user.username));
  } catch (err) {
    console.error('dev accounts: could not be read', err.message); // the last list stays
  }
}
await refresh();

/** @param {string | null} username - from the player's session, never from what they typed. */
export function isDevAccount (username) {
  if (Date.now() - checkedAt > KEEP_MS) refresh();
  return names.has(username);
}
