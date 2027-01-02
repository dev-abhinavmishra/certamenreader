import { tossupData } from './collections.js';
import { LOSS_WINDOW, recentLosses } from '../../lib/performance-points.js';

/**
 * PP each player is down for wrong early guesses in their latest buzzes.
 * @param {object} [match]  narrows the buzzes, to one player or category
 * @returns {Promise<Map<string, number>>} user id → PP lost
 */
async function getRecentLosses (match = {}) {
  const rows = await tossupData.aggregate([
    { $match: { ...match, $or: [{ pp: { $gt: 0 } }, { ppLoss: { $gt: 0 } }] } },
    { $sort: { user_id: 1, recordedAt: -1 } },
    { $group: { _id: '$user_id', losses: { $firstN: { n: LOSS_WINDOW, input: { $ifNull: ['$ppLoss', 0] } } } } }
  ], { allowDiskUse: true }).toArray();
  return new Map(rows.map(r => [String(r._id), recentLosses(r.losses)]));
}

export default getRecentLosses;
