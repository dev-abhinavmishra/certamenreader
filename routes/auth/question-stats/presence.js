import { touchPlayerPresence } from '../../../database/account-info/presence.js';
import { checkToken } from '../../../server/authentication.js';

import { Router } from 'express';

const router = Router();

// Called by the signed-in solo reader when a run starts or moves to the next
// tossup. It only updates the session player's own presence and is never a
// public endpoint. The write itself is throttled to once per 30 seconds.
router.post('/', async (req, res) => {
  const { username, token } = req.session ?? {};
  if (!checkToken(username, token)) {
    delete req.session;
    res.sendStatus(401);
    return;
  }

  if (!checkToken(username, token, true)) {
    res.sendStatus(403);
    return;
  }

  await touchPlayerPresence(username, 'solo');
  res.sendStatus(204);
});

export default router;
