import { tossupData } from '../collections.js';

// Numbers that help an admin judge whether a player is cheating, next to the
// same numbers for everyone. None of them is proof: a strong player also
// buzzes early and is usually right.

/** A correct buzz counts as early when under this share of the question was read. */
const EARLY_BUZZ = 0.2;
const SITE_CACHE_MS = 60 * 60 * 1000;

async function playSignals (match) {
  const [row] = await tossupData.aggregate([
    { $match: match },
    {
      $project: {
        isCorrect: 1,
        recordedAt: 1,
        gradedIncorrect: 1,
        // Question text is only stored for correct buzzes with a position.
        heard: {
          $cond: [
            { $and: ['$isCorrect', { $gte: ['$buzzpointIndex', 0] }, { $gt: [{ $strLenCP: { $ifNull: ['$questionText', ''] } }, 0] }] },
            { $divide: ['$buzzpointIndex', { $strLenCP: { $ifNull: ['$questionText', 'x'] } }] },
            null
          ]
        }
      }
    },
    {
      $group: {
        _id: null,
        played: { $sum: 1 },
        correct: { $sum: { $cond: ['$isCorrect', 1, 0] } },
        rejected: { $sum: { $cond: ['$gradedIncorrect', 1, 0] } },
        timed: { $sum: { $cond: [{ $eq: ['$heard', null] }, 0, 1] } },
        early: { $sum: { $cond: [{ $and: [{ $ne: ['$heard', null] }, { $lt: ['$heard', EARLY_BUZZ] }] }, 1, 0] } },
        averageHeard: { $avg: '$heard' },
        lastPlayed: { $max: '$recordedAt' }
      }
    }
  ]).toArray();

  if (!row) return { played: 0, correct: 0, rejected: 0, accuracy: null, earlyShare: null, averageHeard: null, lastPlayed: null };
  return {
    played: row.played,
    correct: row.correct,
    // Answers the browser called right that the server graded wrong.
    rejected: row.rejected,
    accuracy: row.correct / row.played,
    earlyShare: row.timed ? row.early / row.timed : null,
    averageHeard: row.averageHeard,
    lastPlayed: row.lastPlayed ?? null
  };
}

let site = null;
let siteReadAt = 0;

/** @returns {Promise<{ player: object, site: object }>} */
export default async function getPlaySignals (userId) {
  if (!site || Date.now() - siteReadAt > SITE_CACHE_MS) {
    site = await playSignals({});
    siteReadAt = Date.now();
  }
  return { player: await playSignals({ user_id: userId }), site };
}
