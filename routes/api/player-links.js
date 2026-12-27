// Player link API for a separate team study app. The browser never calls these
// endpoints: the other app's server sends JSON with the player's username and
// password once, gets a bearer token, then uses the token for stats. Only a
// SHA-256 hash of the token is stored; the token itself is shown once.
import { logInWithPassword } from '../../server/accounts.js';
import {
  canLinkPlayer, createPlayerLinkToken, findPlayerByLinkToken, getPlayerLinkStats,
  playerLinkTokenHash, revokePlayerLinkByToken, setPlayerLink
} from '../../database/account-info/player-links.js';
import { getPlayerLinkActivity } from '../../database/account-info/player-activity.js';

import { Router } from 'express';
import rateLimit from 'express-rate-limit';

export const LINK_ERROR = 'Wrong username or password.';
export const TOKEN_ERROR = 'A valid link token is required.';
export const IP_LIMIT_MESSAGE = 'Too many link attempts. Try again later.';
export const USER_LIMIT_MESSAGE = 'Too many link attempts for this username. Try again later.';

export const DEFAULT_WINDOW_MS = 10 * 60 * 1000;
export const DEFAULT_IP_MAX = 20;
export const DEFAULT_USER_MAX = 5;

function bearerToken (req) {
  const header = req.get('authorization') || '';
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match ? match[1] : null;
}

/**
 * Builds the player-links router. Options are exposed so tests can use small
 * limits; production uses the defaults (20 attempts per IP and 5 failed
 * attempts per username in 10 minutes).
 */
export function createPlayerLinksRouter ({
  windowMs = DEFAULT_WINDOW_MS,
  ipMax = DEFAULT_IP_MAX,
  userMax = DEFAULT_USER_MAX
} = {}) {
  const router = Router();

  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  const ipLimit = rateLimit({
    windowMs,
    max: ipMax,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: IP_LIMIT_MESSAGE }
  });

  const userLimit = rateLimit({
    windowMs,
    max: userMax,
    skipSuccessfulRequests: true,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: req => {
      const username = typeof req.body?.username === 'string'
        ? req.body.username.trim().toLowerCase()
        : '';
      return username ? `player-link-user:${username}` : `player-link-ip:${req.ip}`;
    },
    message: { error: USER_LIMIT_MESSAGE }
  });

  // Link: username and password in, one bearer token out. The token replaces
  // any old token for the same player.
  router.post('/', ipLimit, userLimit, async (req, res) => {
    const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!username || !password) {
      return res.status(401).json({ error: LINK_ERROR });
    }

    let user;
    try {
      user = await logInWithPassword(username, password);
    } catch {
      return res.status(401).json({ error: LINK_ERROR });
    }
    if (!canLinkPlayer(user)) {
      return res.status(401).json({ error: LINK_ERROR });
    }

    const token = createPlayerLinkToken();
    await setPlayerLink(user._id, playerLinkTokenHash(token));
    res.json({
      token,
      username: user.username,
      displayName: user.name || user.username
    });
  });

  // Stats with the bearer token from POST.
  router.get('/stats', async (req, res) => {
    const token = bearerToken(req);
    if (!token) {
      return res.status(401).json({ error: TOKEN_ERROR });
    }
    const user = await findPlayerByLinkToken(token);
    if (!user || !canLinkPlayer(user)) {
      return res.status(401).json({ error: TOKEN_ERROR });
    }
    res.json(await getPlayerLinkStats(user));
  });

  // Activity with the bearer token from POST: same token checks as /stats.
  router.get('/activity', async (req, res) => {
    const token = bearerToken(req);
    if (!token) {
      return res.status(401).json({ error: TOKEN_ERROR });
    }
    const user = await findPlayerByLinkToken(token);
    if (!user || !canLinkPlayer(user)) {
      return res.status(401).json({ error: TOKEN_ERROR });
    }
    res.json(await getPlayerLinkActivity(user));
  });

  // Revoke: the token stops working at once. A second call with the same
  // token is also 204 (idempotent), so the other app can retry safely.
  router.delete('/', async (req, res) => {
    const token = bearerToken(req);
    if (!token) {
      return res.status(401).json({ error: TOKEN_ERROR });
    }
    await revokePlayerLinkByToken(token);
    res.sendStatus(204);
  });

  return router;
}

export default createPlayerLinksRouter();
