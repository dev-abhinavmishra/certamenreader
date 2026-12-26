import { sets, packets } from './collections.js';
import { getBuiltInSetList, getBuiltInSetInfo } from '../../server/nsb-packets.js';
import { levelValueForSet, sortLevelValues } from '../../client/utilities/levels.js';

function addLevel (levels, name, meta) {
  const value = levelValueForSet(name, meta);
  if (value) levels.add(value);
}

/**
 * Levels that actually exist in the data, in display order (High School,
 * Middle School, College). College is only listed when college packets exist.
 * @returns {Promise<number[]>}
 */
async function getAvailableLevels () {
  const levels = new Set();
  for (const name of getBuiltInSetList()) addLevel(levels, name, getBuiltInSetInfo(name));

  try {
    const rows = await sets.find({}, { projection: { _id: 0, name: 1, difficulty: 1, division: 1 }, maxTimeMS: 4000 }).toArray();
    for (const row of rows) addLevel(levels, row.name, row);
  } catch (err) {
    console.error('Could not read sets for available levels:', err.message);
  }

  // A packet collection might hold sets whose set row name differs or is missing.
  try {
    const packetSetNames = await packets.distinct('set.name', {}, { maxTimeMS: 4000 });
    for (const name of packetSetNames) {
      if (typeof name === 'string' && name.trim()) addLevel(levels, name, {});
    }
  } catch (err) {
    console.error('Could not read packets for available levels:', err.message);
  }

  return sortLevelValues([...levels]);
}

export default getAvailableLevels;
