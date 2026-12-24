import { users } from './collections.js';
import { refreshRevocations } from './session-revocation.js';
import { checkBanRequest } from '../../lib/player-bans.js';
import { disconnectPlayer } from '../../server/live-sockets.js';

// A ban is users.ban = { scope, reason, bannedBy, bannedAt } (scopes in
// lib/player-bans.js). Every ban and unban is also added to users.banHistory.
users.createIndex({ 'ban.scope': 1 }, { sparse: true }).catch(() => {});

/**
 * @param {import('mongodb').ObjectId} userId
 * @param {{ scope: string, reason: string, bannedBy: string }} request
 * @returns {Promise<{ ok: true, ban: object } | { ok: false, status: number, error: string }>}
 */
export async function banPlayer (userId, { scope, reason, bannedBy }) {
  const target = await users.findOne({ _id: userId }, { projection: { username: 1, admin: 1 } });
  const check = checkBanRequest({ target, bannedBy, scope, reason });
  if (!check.ok) return check;

  const ban = { scope: check.scope, reason: check.reason, bannedBy, bannedAt: new Date() };
  // `admin` is checked again in the update, in case the role was just granted.
  const { matchedCount } = await users.updateOne(
    { _id: userId, admin: { $ne: true } },
    { $set: { ban }, $push: { banHistory: { action: 'ban', scope: ban.scope, reason: ban.reason, by: bannedBy, at: ban.bannedAt } } }
  );
  if (matchedCount !== 1) return { ok: false, status: 409, error: 'This player just changed. Reload and try again.' };

  await refreshRevocations();
  if (ban.scope === 'account') disconnectPlayer(target.username);
  return { ok: true, ban };
}

/** Lifts a ban. @returns {Promise<boolean>} false when the player wasn't banned. */
export async function unbanPlayer (userId, { unbannedBy }) {
  const { modifiedCount } = await users.updateOne(
    { _id: userId, ban: { $exists: true } },
    { $unset: { ban: '' }, $push: { banHistory: { action: 'unban', by: unbannedBy, at: new Date() } } }
  );
  if (modifiedCount !== 1) return false;
  await refreshRevocations();
  return true;
}

/** Usernames kept off the leaderboards. */
export async function hiddenUsernames () {
  const rows = await users.find({ 'ban.scope': { $exists: true } }, { projection: { username: 1 } }).toArray();
  return rows.map(row => row.username);
}
