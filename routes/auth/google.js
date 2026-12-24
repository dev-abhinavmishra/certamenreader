import { COOKIE_MAX_AGE } from '../../constants.js';
import { reactivateAccount } from '../../database/account-info/account-deletion.js';
import { isLockedOut } from '../../lib/player-bans.js';
import { generateToken } from '../../server/authentication.js';
import { safeRedirect } from '../../server/validate.js';

import crypto from 'crypto';
import passport from 'passport';
import { Router } from 'express';

const router = Router();

// Short-lived single-use codes handed back to the Apple app via
// `certamenreader://auth-callback?code=…`, then exchanged via POST so session
// cookies are never exposed in a URL.
const NATIVE_STATE = 'native';
const NATIVE_SCHEME = 'certamenreader://auth-callback';
const CODE_TTL_MS = 2 * 60 * 1000;
const nativeCodes = new Map();

function issueNativeCode (payload) {
  const now = Date.now();
  for (const [k, v] of nativeCodes) {
    if (v.expiresAt <= now) nativeCodes.delete(k);
  }
  const code = crypto.randomBytes(32).toString('base64url');
  nativeCodes.set(code, { ...payload, expiresAt: now + CODE_TTL_MS });
  return code;
}

router.get('/', (req, res, next) => {
  const state = req.query.native === '1'
    ? NATIVE_STATE
    : (typeof req.query.redirect === 'string' ? req.query.redirect : undefined);
  passport.authenticate('google', {
    scope: ['profile', 'email'],
    session: false,
    state
  })(req, res, next);
});

router.get('/callback', (req, res, next) => {
  const isNative = req.query.state === NATIVE_STATE;
  passport.authenticate('google', { session: false }, async (err, user) => {
    if (err || !user) {
      if (err) console.error('/auth/google: sign-in failed:', err.message);
      if (isNative) {
        return res.redirect(`${NATIVE_SCHEME}?error=cancelled`);
      }
      return res.redirect('/user/login');
    }

    if (isLockedOut(user)) {
      return res.redirect(isNative ? `${NATIVE_SCHEME}?error=banned` : '/user/login?error=banned');
    }

    const username = user.username || user.email;
    const expires = Date.now() + COOKIE_MAX_AGE;

    // Signing in cancels a pending account deletion.
    await reactivateAccount(user);

    if (isNative) {
      const code = issueNativeCode({ username, needsUsername: user.usernameSet !== true });
      console.log(`/api/auth: GOOGLE NATIVE LOGIN: Issued exchange code for ${username}`);
      return res.redirect(`${NATIVE_SCHEME}?code=${encodeURIComponent(code)}`);
    }

    req.session.username = username;
    req.session.token = generateToken(username);
    req.session.expires = expires;

    console.log(`/api/auth: GOOGLE LOGIN: User ${username} (${user.name}) successfully logged in.`);

    // Redirect back to the page the user originally tried to visit, if any.
    // Only a path on this site: "//host" and "/\host" would leave it.
    const base = user.usernameSet === true ? safeRedirect(req.query.state) : '/user/setup-username';
    const redirectTo = base + (base.includes('?') ? '&' : '?') + '_loggedIn=1';
    res.redirect(redirectTo);
  })(req, res, next);
});

// Exchanges a single-use native OAuth code for the standard session cookie.
router.post('/exchange', (req, res) => {
  const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
  const entry = code ? nativeCodes.get(code) : null;
  if (code) nativeCodes.delete(code);

  if (!entry || entry.expiresAt <= Date.now()) {
    return res.status(401).json({ error: 'Sign-in link expired. Please try again.' });
  }

  req.session.username = entry.username;
  req.session.token = generateToken(entry.username);
  req.session.expires = Date.now() + COOKIE_MAX_AGE;

  res.json({
    ok: true,
    username: entry.username,
    needsUsername: entry.needsUsername
  });
});

export default router;
