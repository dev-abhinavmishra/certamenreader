// Live presence for linked players. Playing updates only the player's own
// users row (lastSeenAt and activeMode), at most once every 30 seconds. It
// never touches tossup/bonus rows, scores or PP. The player-link endpoints
// read those two fields from the user row they already load.
import { users } from './collections.js';

export const PRESENCE_THROTTLE_MS = 30 * 1000;
export const PRESENCE_ACTIVE_MS = 10 * 60 * 1000;
export const PRESENCE_MODES = ['solo', 'room', 'tournament'];

const lastWriteAt = new Map();

/** Test helper: forget the in-process throttle timestamps. */
export function resetPresenceThrottle () {
  lastWriteAt.clear();
}

function timestampMs (value) {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim()) {
    const ms = new Date(value).getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

/**
 * Record that a logged-in player is playing in a mode. The write is skipped
 * when this player was written less than 30 seconds ago (in this process or,
 * via the database filter, by another process). Failures never break play.
 *
 * @param {string} username - the verified account username
 * @param {'solo'|'room'|'tournament'} mode
 * @param {Date|number} [now]
 * @returns {Promise<boolean>} whether this call wrote the user row
 */
export async function touchPlayerPresence (username, mode, now = new Date()) {
  if (typeof username !== 'string' || !username || username.includes('@')) return false;
  if (!PRESENCE_MODES.includes(mode)) return false;
  const nowMs = timestampMs(now);
  if (nowMs === null) return false;

  const key = username;
  const previous = lastWriteAt.get(key);
  if (previous !== undefined && nowMs - previous < PRESENCE_THROTTLE_MS) return false;
  lastWriteAt.set(key, nowMs);

  try {
    const cutoff = new Date(nowMs - PRESENCE_THROTTLE_MS);
    const result = await users.updateOne(
      {
        username,
        usernameSet: true,
        $or: [
          { lastSeenAt: { $exists: false } },
          { lastSeenAt: null },
          { lastSeenAt: { $lte: cutoff } }
        ]
      },
      { $set: { lastSeenAt: new Date(nowMs), activeMode: mode } }
    );
    return !(result && result.matchedCount === 0);
  } catch {
    // Presence is optional; a database hiccup must not break a play action.
    lastWriteAt.delete(key);
    return false;
  }
}

/**
 * The presence fields the player-link API reports. activeMode is null when
 * there's no timestamp, the stored mode is unknown, or the last activity is
 * older than 10 minutes. The reader only reports; it never writes here.
 */
export function presenceForUser (user, now = Date.now()) {
  const lastSeenMs = timestampMs(user?.lastSeenAt);
  if (lastSeenMs === null) return { lastSeenAt: null, activeMode: null };
  const nowMs = timestampMs(now) ?? Date.now();
  const fresh = nowMs - lastSeenMs <= PRESENCE_ACTIVE_MS;
  const mode = fresh && PRESENCE_MODES.includes(user?.activeMode) ? user.activeMode : null;
  return {
    lastSeenAt: new Date(lastSeenMs).toISOString(),
    activeMode: mode
  };
}
