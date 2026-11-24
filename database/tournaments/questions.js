// The private sets a tournament may use, and the questions of a round. These
// return full question documents for the server only: callers must never send
// them to a player or log their text.

import { bonuses, packets, sets, tossups } from '../certamenreader/collections.js';

/**
 * Private (uploaded) sets: the owner's, or every one when owner is null (admins).
 * @param {string | null} owner
 * @param {{ alsoNames?: string[] }} [options] - also list these private sets
 *   whoever owns them (sets a tournament's rounds already use)
 * @returns {Promise<{ name: string, year: number, packetCount: number, owner: string }[]>}
 */
export async function listPrivateSets (owner, { alsoNames = [] } = {}) {
  const filter = owner === null
    ? { private: true }
    : { private: true, $or: [{ owner }, { name: { $in: alsoNames.filter(n => typeof n === 'string') } }] };
  const found = await sets
    .find(filter, { projection: { name: 1, year: 1, owner: 1, createdAt: 1 } })
    .sort({ createdAt: -1 })
    .limit(1000)
    .toArray();
  if (!found.length) return [];
  const counts = await packets.aggregate([
    { $match: { 'set._id': { $in: found.map(s => s._id) } } },
    { $group: { _id: '$set._id', count: { $sum: 1 } } }
  ]).toArray();
  const countById = new Map(counts.map(row => [String(row._id), row.count]));
  return found.map(set => ({
    name: set.name,
    year: set.year,
    packetCount: countById.get(String(set._id)) ?? 0,
    owner: set.owner
  }));
}

/** @returns {Promise<{ name: string, private: boolean, owner: string } | null>} */
export async function getSetByName (setName) {
  return await sets.findOne({ name: setName }, { projection: { name: 1, private: 1, owner: 1 } });
}

/**
 * The tossup and bonus documents of one packet of a set.
 * @returns {Promise<{ tossups: object[], bonuses: object[] } | null>} null when the packet doesn't exist
 */
export async function getPacketQuestions (setName, packetNumber) {
  const packet = await packets.findOne({ 'set.name': setName, number: packetNumber }, { projection: { _id: 1 } });
  if (!packet) return null;
  const [packetTossups, packetBonuses] = await Promise.all([
    tossups.find({ 'packet._id': packet._id }, { sort: { number: 1 }, projection: { reports: 0 } }).toArray(),
    bonuses.find({ 'packet._id': packet._id }, { sort: { number: 1 }, projection: { reports: 0 } }).toArray()
  ]);
  return { tossups: packetTossups, bonuses: packetBonuses };
}
