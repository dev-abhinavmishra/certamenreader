// Server-to-server player links for a separate team app. A player proves their
// identity with their normal username and password, then receives one random
// bearer token. Only the SHA-256 hash of the token is stored on the user row.
import { tossupData, users } from './collections.js';
import { isHidden } from '../../lib/player-bans.js';
import { namesOf } from '../../lib/category-names.js';
import { totalPP } from '../../lib/performance-points.js';
import { CATEGORIES } from '../../constants.js';
import { presenceForUser } from './presence.js';

import crypto from 'crypto';

const LINKABLE_PROJECTION = {
  _id: 1,
  username: 1,
  name: 1,
  usernameSet: 1,
  deactivatedAt: 1,
  ban: 1,
  playerLink: 1,
  lastSeenAt: 1,
  activeMode: 1
};

/** SHA-256 hex digest of a link token. Only this is ever stored. */
export function playerLinkTokenHash (token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

/** A new long random bearer token (256 bits, URL-safe). */
export function createPlayerLinkToken () {
  return crypto.randomBytes(32).toString('base64url');
}

/**
 * Whether this account may use a player link right now. Disabled (deactivated),
 * banned, or non-username accounts cannot link or read stats, and the API must
 * not tell them why.
 */
export function canLinkPlayer (user) {
  return !!user &&
    user.usernameSet === true &&
    typeof user.username === 'string' &&
    !user.username.includes('@') &&
    !user.deactivatedAt &&
    !user.ban &&
    !isHidden(user);
}

/** Replace any old token for this player with a new token hash. */
export async function setPlayerLink (userId, tokenHash, linkedAt = new Date()) {
  await users.updateOne(
    { _id: userId },
    { $set: { playerLink: { tokenHash, linkedAt } } }
  );
}

/** The user row for a token hash, without private fields such as password/email. */
export async function findPlayerByLinkToken (token) {
  return await users.findOne(
    { 'playerLink.tokenHash': playerLinkTokenHash(token) },
    { projection: LINKABLE_PROJECTION }
  );
}

/** Remove the player's active link. Safe to call when there is no link. */
export async function revokePlayerLinkByUserId (userId) {
  await users.updateOne({ _id: userId }, { $unset: { playerLink: '' } });
}

/** Revoke whichever account holds this token. Safe to call twice. */
export async function revokePlayerLinkByToken (token) {
  await users.updateOne(
    { 'playerLink.tokenHash': playerLinkTokenHash(token) },
    { $unset: { playerLink: '' } }
  );
}

/** Link status for the player's own settings page. Never includes the hash. */
export async function getPlayerLinkInfo (userId) {
  const user = await users.findOne({ _id: userId }, { projection: { playerLink: 1 } });
  const linkedAt = user?.playerLink?.linkedAt ?? null;
  return {
    linked: !!user?.playerLink?.tokenHash,
    linkedAt: linkedAt instanceof Date ? linkedAt.toISOString() : linkedAt
  };
}

/** Revoke the link for a signed-in username (settings page). */
export async function revokePlayerLinkByUsername (username) {
  await users.updateOne({ username, usernameSet: true }, { $unset: { playerLink: '' } });
}

function isoTimestamp (value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

/**
 * Stats for a linked player. PP uses the same formula and input rows as the
 * player's public profile: only rows with pp > 0 count toward PP, weighted top
 * list times 0.95 plus the activity bonus, overall and per category. The
 * Correct number matches the profile's "Correct buzzes" tile. Accuracy is
 * correct / questionsAnswered as a fraction from 0 to 1.
 */
export function buildPlayerLinkStats (user, rows) {
  const ppRows = rows.filter(row => Number.isFinite(row.pp) && row.pp > 0);
  const pp = totalPP(ppRows.map(row => row.pp), ppRows.length);

  const categoryPp = {};
  for (const category of CATEGORIES) {
    const names = namesOf(category);
    const pps = ppRows.filter(row => names.includes(row.category)).map(row => row.pp);
    categoryPp[category] = totalPP(pps, pps.length);
  }

  const questionsAnswered = rows.length;
  const correct = ppRows.length;
  let lastPlayedAt = null;
  for (const row of rows) {
    const at = isoTimestamp(row.recordedAt);
    if (at && (!lastPlayedAt || at > lastPlayedAt)) lastPlayedAt = at;
  }

  const presence = presenceForUser(user);
  return {
    username: user.username,
    displayName: user.name || user.username,
    pp,
    categoryPp,
    questionsAnswered,
    correct,
    accuracy: questionsAnswered ? Math.round((correct / questionsAnswered) * 10000) / 10000 : 0,
    lastPlayedAt,
    lastSeenAt: presence.lastSeenAt,
    activeMode: presence.activeMode
  };
}

/** Stats for a linked player. */
export async function getPlayerLinkStats (user) {
  const rows = await tossupData.find({ user_id: user._id }).toArray();
  return buildPlayerLinkStats(user, rows);
}
