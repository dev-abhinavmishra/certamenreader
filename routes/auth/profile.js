import getUserProfile from '../../database/account-info/get-user-profile.js';
import { getVerifiedUsername } from '../../server/authentication.js';

import { Router } from 'express';

const router = Router();

router.get('/:username', async (req, res) => {
  const viewerUsername = getVerifiedUsername(req.session);
  const profile = await getUserProfile(req.params.username, { viewerUsername });
  if (!profile) {
    res.status(404).json({ error: 'User not found' });
    return;
  }
  res.json(profile);
});

export default router;
