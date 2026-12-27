import { packets } from '../../database/sciencebowlreader/collections.js';
import { canAccessSet } from '../../database/sciencebowlreader/set-privacy.js';
import { getBuiltInPackets, isBuiltInSet } from '../../server/nsb-packets.js';
import { getVerifiedUsername } from '../../server/authentication.js';
import { sortPacketList } from '../../client/utilities/rounds.js';

import { Router } from 'express';

const router = Router();

router.get('/', async (req, res) => {
  const setName = req.query.setName;
  if (!setName) {
    res.json({ packets: [] });
    return;
  }

  res.header('Access-Control-Allow-Origin', '*');
  if (!(await canAccessSet(setName, getVerifiedUsername(req.session)))) {
    res.statusCode = 404;
    res.json({ packets: [] });
    return;
  }

  const packetList = isBuiltInSet(setName)
    ? getBuiltInPackets(setName)
    : await packets.find(
      { 'set.name': setName },
      { projection: { _id: 0, name: 1, number: 1 }, sort: { number: 1 } }
    ).toArray();

  res.json({ packets: sortPacketList(packetList) });
});

export default router;
