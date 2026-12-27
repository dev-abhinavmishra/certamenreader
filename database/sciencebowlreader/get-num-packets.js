import { packets } from './collections.js';
import { getBuiltInNumPackets, getBuiltInPackets, isBuiltInSet } from '../../server/nsb-packets.js';

/**
 * The actual packet numbers stored for a set, in number order. Sparse sets
 * (for example rounds 1-6 and 15-17) must not be replaced by 1..count.
 * @param {string} setName
 * @returns {Promise<number[]>}
 */
async function getPacketNumbers (setName) {
  if (!setName || typeof setName !== 'string') {
    return [];
  }

  if (isBuiltInSet(setName)) {
    return getBuiltInPackets(setName)
      .map(packet => Number(packet.number))
      .filter(Number.isFinite)
      .sort((a, b) => a - b);
  }

  const rows = await packets.find(
    { 'set.name': setName },
    { projection: { _id: 0, number: 1 }, maxTimeMS: 4000 }
  ).toArray();
  return [...new Set(rows.map(row => Number(row.number)).filter(Number.isFinite))]
    .sort((a, b) => a - b);
}

/**
 * @param {string} setName - the name of the set.
 * @returns {Promise<Number>} the number of packets in the set.
 */
async function getNumPackets (setName) {
  if (!setName || typeof setName !== 'string') {
    return 0;
  }

  if (isBuiltInSet(setName)) {
    return getBuiltInNumPackets(setName);
  }

  return (await getPacketNumbers(setName)).length;
}

export { getPacketNumbers };
export default getNumPackets;
