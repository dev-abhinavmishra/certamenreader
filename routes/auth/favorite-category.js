import setFavoriteCategory from '../../database/account-info/set-favorite-category.js';
import { getVerifiedUsername } from '../../server/authentication.js';

import { Router } from 'express';

const router = Router();

router.post('/', async (req, res) => {
  const username = getVerifiedUsername(req.session);
  if (!username) {
    res.sendStatus(401);
    return;
  }
  res.sendStatus(await setFavoriteCategory(username, req.body?.category) ? 200 : 400);
});

export default router;
