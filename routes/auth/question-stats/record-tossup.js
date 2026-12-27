import recordTossupData from '../../../database/account-info/question-stats/record-tossup-data.js';
import { touchPlayerPresence } from '../../../database/account-info/presence.js';
import { checkToken } from '../../../server/authentication.js';

import { Router } from 'express';

const router = Router();

router.post('/', async (req, res) => {
  const { username, token } = req.session;
  if (!checkToken(username, token)) {
    delete req.session;
    res.sendStatus(401);
    return;
  }

  if (!checkToken(username, token, true)) {
    res.sendStatus(403);
    return;
  }

  const results = await recordTossupData(username, req.body);
  if (results) {
    await touchPlayerPresence(username, req.body?.multiplayer === true ? 'room' : 'solo');
  }
  res.json(results);
});

export default router;
