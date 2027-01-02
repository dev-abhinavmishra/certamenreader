import { namesOf } from '../../lib/category-names.js';
import { tossupData } from './collections.js';
import getRecentLosses from './get-recent-losses.js';
import { isListed } from '../../lib/player-bans.js';
import { weightedTopSum, activityBonus, PP_TOP_N } from '../../lib/performance-points.js';

/**
 * Aggregate leaderboard with osu-style weighting:
 *   each user's best buzzes contribute pp_i × 0.95^(i-1),
 *   plus a saturating activity bonus, minus recent wrong early guesses.
 *
 * Implementation: pull every user's full PP-bearing buzz list (sorted desc)
 * then compute the weighted total in JS. Limited to PP > 0 so replays /
 * incorrect buzzes are skipped.
 *
 * @param {Object} [opts]
 * @param {number} [opts.limit=100]    Max rows to return.
 * @param {string} [opts.category]     Restrict to buzzes in this category.
 * @returns {Promise<Array>}           [{ rank, username, picture, totalPP, weightedPP, bonusPP, buzzes, bestPP }]
 */
async function getLeaderboard ({ limit = 100, category } = {}) {
  const match = { pp: { $gt: 0 } };
  if (category) match.category = { $in: namesOf(category) };

  const { pp, ...scope } = match;
  const [losses, grouped] = await Promise.all([getRecentLosses(scope), tossupData.aggregate([
    { $match: match },
    // Per-user top buzzes by PP, descending.
    { $sort: { user_id: 1, pp: -1 } },
    {
      $group: {
        _id: '$user_id',
        // We only need the top-N for the weighted sum; cap the array there to
        // keep memory bounded for whales.
        topPPs: { $push: '$pp' },
        buzzes: { $sum: 1 },
        bestPP: { $max: '$pp' }
      }
    },
    {
      $project: {
        _id: 1,
        buzzes: 1,
        bestPP: 1,
        topPPs: { $slice: ['$topPPs', PP_TOP_N] }
      }
    },
    {
      $lookup: {
        from: 'users',
        localField: '_id',
        foreignField: '_id',
        pipeline: [{ $project: { username: 1, usernameSet: 1, deactivatedAt: 1, ban: 1, picture: 1, dev: 1 } }],
        as: 'user'
      }
    },
    { $unwind: { path: '$user', preserveNullAndEmptyArrays: true } }
  ]).toArray()]);

  const rows = grouped
    // Banned players and accounts waiting to be deleted drop off the
    // leaderboard straight away.
    .filter(r => isListed(r.user))
    .map(r => {
      const weightedPP = weightedTopSum(r.topPPs);
      const bonusPP = activityBonus(r.buzzes);
      const lostPP = losses.get(String(r._id)) ?? 0;
      return {
        username: r.user.username,
        picture: r.user.picture,
        dev: r.user.dev === true || undefined,
        totalPP: Math.max(0, weightedPP + bonusPP - lostPP),
        weightedPP,
        bonusPP,
        lostPP,
        buzzes: r.buzzes,
        bestPP: Math.round(r.bestPP || 0)
      };
    })
    .sort((a, b) => b.totalPP - a.totalPP)
    .slice(0, limit)
    .map((r, i) => ({ rank: i + 1, ...r }));

  return rows;
}

export default getLeaderboard;
