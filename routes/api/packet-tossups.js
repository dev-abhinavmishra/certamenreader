import getPacket from '../../database/sciencebowlreader/get-packet.js';
import { canAccessSet } from '../../database/sciencebowlreader/set-privacy.js';
import { getVerifiedUsername } from '../../server/authentication.js';
import { touchPlayerPresence } from '../../database/account-info/presence.js';

import { Router } from 'express';

const router = Router();

router.get('/', async (req, res) => {
  const setName = req.query.setName;
  const packetNumber = parseInt(req.query.packetNumber);
  const username = getVerifiedUsername(req.session);
  res.header('Access-Control-Allow-Origin', '*');
  if (!(await canAccessSet(setName, username))) {
    res.statusCode = 404;
    res.json({ tossups: [], bonuses: [] });
    return;
  }
  const packet = await getPacket({ setName, packetNumber, questionTypes: ['tossups'] });
  if (packet.tossups.length > 0 && username) {
    await touchPlayerPresence(username, 'solo');
  }
  if (packet.tossups.length === 0) {
    res.statusCode = 404;
  }
  res.json(packet);
});

export default router;
