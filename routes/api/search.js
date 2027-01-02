import searchPlayers from '../../database/account-info/search-players.js';
import getSetList from '../../database/certamenreader/get-set-list.js';
import { cleanQuery, matchSets } from '../../lib/site-search.js';
import { getVerifiedUsername } from '../../server/authentication.js';

import { Router } from 'express';

const router = Router();

// Players and sets for the search in the top bar. Signed-in only, like the
// pages it links to (the gate in index.js).
router.get('/', async (req, res) => {
  const query = cleanQuery(req.query.q);
  if (!query) {
    res.json({ players: [], playerCount: 0, sets: [], setCount: 0 });
    return;
  }
  const [players, visibleSets] = await Promise.all([
    searchPlayers(query),
    getSetList(getVerifiedUsername(req.session))
  ]);
  res.json({ ...players, ...matchSets(visibleSets, query) });
});

export default router;
