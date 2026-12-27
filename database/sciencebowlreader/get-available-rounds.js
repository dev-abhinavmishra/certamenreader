import { packets } from './collections.js';
import { getBuiltInSetList, getBuiltInPackets } from '../../server/nsb-packets.js';
import { canonicalRound, compareRounds, roundLabel } from '../../client/utilities/rounds.js';

/**
 * Round labels present in the data, sorted in play order (numbered rounds,
 * numbered packets, then named elimination rounds).
 * @returns {Promise<string[]>}
 */
async function getAvailableRounds () {
  const labels = new Set();

  // Only offer labels the round filter accepts, so every chip in the picker
  // filters the data instead of silently falling back to "any round".
  function addRound (packet) {
    const canonical = canonicalRound(roundLabel(packet));
    if (canonical) labels.add(canonical);
  }

  for (const setName of getBuiltInSetList()) {
    for (const packet of getBuiltInPackets(setName)) {
      addRound(packet);
    }
  }

  try {
    const names = await packets.distinct('name', {}, { maxTimeMS: 4000 });
    for (const name of names) {
      if (typeof name !== 'string' || !name.trim()) continue;
      addRound({ name });
    }
  } catch (err) {
    console.error('Could not read packets for available rounds:', err.message);
  }

  return [...labels].filter(Boolean).sort(compareRounds);
}

export default getAvailableRounds;
