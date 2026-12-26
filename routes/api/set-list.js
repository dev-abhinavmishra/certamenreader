import getAvailableLevels from '../../database/sciencebowlreader/get-available-levels.js';
import getAvailableRounds from '../../database/sciencebowlreader/get-available-rounds.js';
import getSetList from '../../database/sciencebowlreader/get-set-list.js';
import { getVerifiedUsername } from '../../server/authentication.js';
import { getBuiltInPackets, getBuiltInSetInfo, getBuiltInSetList } from '../../server/nsb-packets.js';
import { levelValueForSet, sortLevelValues } from '../../client/utilities/levels.js';
import { canonicalRound, roundLabel } from '../../client/utilities/rounds.js';

import { Router } from 'express';

const router = Router();
const DB_WAIT_MS = 2000;

function builtInCatalog () {
  const setList = getBuiltInSetList();
  const setMeta = {};
  const levels = new Set();
  const roundSet = new Set();
  for (const name of setList) {
    const level = levelValueForSet(name, getBuiltInSetInfo(name));
    if (level) {
      setMeta[name] = { level };
      levels.add(level);
    }
    for (const packet of getBuiltInPackets(name)) {
      const round = canonicalRound(roundLabel(packet));
      if (round) roundSet.add(round);
    }
  }
  const rounds = [...roundSet].sort((a, b) => {
    const na = Number(/^(?:Round|Packet)\s+(\d+)$/.exec(a)?.[1] ?? Number.MAX_SAFE_INTEGER);
    const nb = Number(/^(?:Round|Packet)\s+(\d+)$/.exec(b)?.[1] ?? Number.MAX_SAFE_INTEGER);
    return na - nb || a.localeCompare(b);
  });
  return { setList, setMeta, rounds, levels: sortLevelValues([...levels]) };
}

router.get('/', async (req, res) => {
  let payload = null;
  try {
    // Signed-in users also see their own private uploads in the list. Do not
    // let a slow or unavailable database hold the whole page hostage: after a
    // short wait, serve the built-in catalog and let the page load.
    const catalog = Promise.all([
      getSetList(getVerifiedUsername(req.session)),
      getAvailableRounds(),
      getAvailableLevels()
    ]).then(([{ setList, setMeta }, rounds, levels]) => ({ setList, setMeta, rounds, levels }));
    const timeout = new Promise(resolve => setTimeout(() => resolve(null), DB_WAIT_MS));
    payload = await Promise.race([catalog, timeout]);
    if (!payload) {
      console.error('Set list database lookup timed out; using built-in sets.');
    }
  } catch (err) {
    console.error('Could not build set list:', err);
  }
  if (!payload) {
    try {
      payload = builtInCatalog();
    } catch (err) {
      console.error('Could not build built-in set list:', err);
      payload = { setList: [], setMeta: {}, rounds: [], levels: [5, 1] };
    }
  }
  res.header('Access-Control-Allow-Origin', '*');
  // The list differs for signed-in users because it includes their private sets.
  res.header('Cache-Control', 'private, no-store');
  res.json(payload);
});

export default router;
