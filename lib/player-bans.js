// What a player ban does. Kept free of database code so it can be tested.
//
//   'account'     - the player is signed out everywhere and can't sign in, and
//                   is hidden from the leaderboards and public profiles.
//   'leaderboard' - the player keeps their account and can practise and play,
//                   but is hidden from the leaderboards and public profiles.
//
// A ban never deletes anything: scores and stats stay stored, so lifting the
// ban puts the player back exactly where they were.
export const BAN_SCOPES = ['account', 'leaderboard'];
export const MAX_BAN_REASON = 500;

export const BANNED_MESSAGE = 'This account has been suspended. If you think this is a mistake, contact the site admins.';

/** Whether this user is kept off the leaderboards and public profiles. */
export const isHidden = user => BAN_SCOPES.includes(user?.ban?.scope);

/** Whether this user can appear on leaderboards: named, not banned, not being deleted. */
export const isListed = user => Boolean(user?.username) && user.usernameSet === true &&
  !user.username.includes('@') && !user.deactivatedAt && !isHidden(user);

/** Whether this user may not sign in. */
export const isLockedOut = user => user?.ban?.scope === 'account';

/**
 * Checks a ban request before it is stored.
 * @param {object} args
 * @param {object | null} args.target - the user document to ban.
 * @param {string} args.bannedBy - the admin's username.
 * @param {unknown} args.scope
 * @param {unknown} args.reason
 * @returns {{ ok: true, scope: string, reason: string } | { ok: false, status: number, error: string }}
 */
export function checkBanRequest ({ target, bannedBy, scope, reason }) {
  if (!target) return { ok: false, status: 404, error: 'That player no longer exists.' };
  if (!BAN_SCOPES.includes(scope)) return { ok: false, status: 400, error: 'Choose what the ban covers.' };
  if (target.username === bannedBy) return { ok: false, status: 409, error: 'You can\'t ban yourself.' };
  if (target.admin === true) {
    return { ok: false, status: 409, error: 'Admins can\'t be banned. Remove their admin role first.' };
  }
  const text = typeof reason === 'string' ? reason.trim() : '';
  if (!text) return { ok: false, status: 400, error: 'Write a short reason, so other admins know why.' };
  if (text.length > MAX_BAN_REASON) {
    return { ok: false, status: 400, error: `Keep the reason under ${MAX_BAN_REASON} characters.` };
  }
  return { ok: true, scope, reason: text };
}
