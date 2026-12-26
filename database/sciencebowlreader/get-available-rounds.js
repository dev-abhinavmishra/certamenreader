import { packets } from './collections.js';
import { getBuiltInSetList, getBuiltInPackets } from '../../server/nsb-packets.js';
import { canonicalRound, roundLabel } from '../../client/utilities/rounds.js';

function roundSortKey (label) {
  const extras = /\s+Extras$/i.test(label) ? 1 : 0;
  const base = label.replace(/\s+Extras$/i, '');
  const numbered = /^(Round|Packet)\s+(\d+)$/.exec(base);
  if (numbered) {
    return [numbered[1] === 'Round' ? 0 : 1, Number(numbered[2]), extras];
  }
  const order = { Quarterfinals: 2, Semifinals: 3, Finals: 4, Tiebreakers: 5 };
  return [order[base] ?? 6, 0, extras];
}

function compareRoundLabels (a, b) {
  const ka = roundSortKey(a);
  const kb = roundSortKey(b);
  for (let i = 0; i < ka.length; i++) {
    if (ka[i] !== kb[i]) return ka[i] - kb[i];
  }
  return a.localeCompare(b);
}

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

  return [...labels].filter(Boolean).sort(compareRoundLabels);
}

export default getAvailableRounds;
