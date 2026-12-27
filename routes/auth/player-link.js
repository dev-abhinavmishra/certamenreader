// Signed-in settings-page endpoints for the player's team-app link. The public
// server-to-server API is /api/player-links; these routes use the browser
// session and never reveal the token or its hash.
import {
  getPlayerLinkInfo, revokePlayerLinkByUsername
} from '../../database/account-info/player-links.js';
import { users } from '../../database/account-info/collections.js';
import { getVerifiedUsername } from '../../server/authentication.js';

import { Router } from 'express';

const router = Router();

router.get('/', async (req, res) => {
  const username = getVerifiedUsername(req.session);
  if (!username) return res.sendStatus(401);
  const user = await users.findOne({ username, usernameSet: true }, { projection: { _id: 1 } });
  if (!user) return res.sendStatus(401);
  res.json(await getPlayerLinkInfo(user._id));
});

router.delete('/', async (req, res) => {
  const username = getVerifiedUsername(req.session);
  if (!username) return res.sendStatus(401);
  await revokePlayerLinkByUsername(username);
  res.sendStatus(204);
});

export default router;
