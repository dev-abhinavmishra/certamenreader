import { bonusData, tossupData, users } from './collections.js';
import {
  weightedTopSum, activityBonus, recentLosses, PP_TOP_N, PP_WEIGHT_DECAY
} from '../../lib/performance-points.js';
import { ppByCategory, ppHistory } from '../../lib/pp-history.js';
import { modLabels } from '../../lib/pp-mods.js';
import { isHidden, isListed } from '../../lib/player-bans.js';
import { difficultyLabel } from '../../lib/clue-difficulty.js';
import { badgesFor, longestStreak } from '../../lib/profile-badges.js';
import getPlayerRanks from './get-pp-rankings.js';
import getSetList from '../certamenreader/get-set-list.js';

/** Plays on each Eastern day, oldest first, with how many buzzes were right and wrong. */
const playsByDay = userId => tossupData.aggregate([
  { $match: { user_id: userId } },
  // Repeats of a tossup are left out of accuracy, and so is one heard to the
  // end without an answer.
  { $set: { first: { $ne: ['$replay', true] }, buzzed: { $gt: ['$celerity', 0.01] } } },
  {
    $group: {
      _id: { $dateToString: { format: '%Y-%m-%d', timezone: 'America/New_York', date: { $ifNull: ['$recordedAt', { $toDate: '$_id' }] } } },
      heard: { $sum: 1 },
      right: { $sum: { $cond: [{ $and: ['$first', '$isCorrect'] }, 1, 0] } },
      wrong: { $sum: { $cond: [{ $and: ['$first', '$buzzed', { $not: '$isCorrect' }] }, 1, 0] } }
    }
  },
  { $sort: { _id: 1 } }
]).toArray();

const bonusParts = userId => bonusData.aggregate([
  { $match: { user_id: userId } },
  { $unwind: '$pointsPerPart' },
  { $group: { _id: null, heard: { $sum: 1 }, right: { $sum: { $cond: [{ $gt: ['$pointsPerPart', 0] }, 1, 0] } } } }
]).next();

/** Tossups heard in each month from the first play to the last. */
function monthly (days) {
  const heard = new Map();
  for (const { _id: day, heard: n } of days) heard.set(day.slice(0, 7), (heard.get(day.slice(0, 7)) ?? 0) + n);
  const months = [];
  if (!days.length) return months;
  const last = days.at(-1)._id.slice(0, 7);
  for (let month = days[0]._id.slice(0, 7); month <= last;) {
    months.push({ month, heard: heard.get(month) ?? 0 });
    const [y, m] = month.split('-').map(Number);
    month = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  }
  return months;
}

const sum = (rows, key) => rows.reduce((total, row) => total + row[key], 0);

/**
 * Public profile: identity + osu-style weighted PP totals + best buzzes.
 *
 * @param {string} username
 * @param {Object} [opts]
 * @param {number} [opts.topN=20]  How many best buzzes to return for display.
 * @param {string|null} [opts.viewerUsername=null]  The verified requesting user.
 *   Best-buzz set name / packet / verbatim question + answer text are only
 *   shown for sets the viewer may see (public, or their own private uploads);
 *   buzzes from another user's private set are redacted while preserving
 *   aggregate PP and celerity stats.
 */
async function getUserProfile (username, { topN = 20, viewerUsername = null } = {}) {
  const user = await users.findOne(
    { username, usernameSet: true, deactivatedAt: { $exists: false } },
    { projection: { _id: 1, username: 1, createdAt: 1, usernameSet: 1, ban: 1, picture: 1, favoriteCategory: 1, dev: 1 } }
  );
  if (!user) return null;
  // A username that is still an email address is only shown to its owner.
  if (user.username.includes('@') && viewerUsername !== user.username) return null;
  // A banned player's profile is hidden from everyone but themself.
  if (isHidden(user) && viewerUsername !== user.username) return null;

  // Pull every buzz that earned or lost PP, oldest first. The math is small enough to do in
  // JS, and giving the client per-buzz weighted contributions makes the
  // weighting transparent on the profile.
  const buzzesQuery = tossupData.find(
    { user_id: user._id, $or: [{ pp: { $gt: 0 } }, { ppLoss: { $gt: 0 } }] },
    {
      projection: {
        _id: 1,
        pp: 1,
        ppLoss: 1,
        mods: 1,
        celerity: 1,
        clueDifficulty: 1,
        category: 1,
        setName: 1,
        packetName: 1,
        questionNumber: 1,
        questionText: 1,
        answerText: 1,
        recordedAt: 1
      }
    }
  ).toArray();

  const [ppBuzzes, days, boni, { setList }] = await Promise.all([
    buzzesQuery,
    playsByDay(user._id),
    bonusParts(user._id),
    getSetList(viewerUsername)
  ]);
  // A few of the oldest buzzes have no date of their own, but their id holds one.
  for (const b of ppBuzzes) b.recordedAt ??= b._id.getTimestamp();
  ppBuzzes.sort((x, y) => x.recordedAt - y.recordedAt);
  const allBuzzes = ppBuzzes.filter(b => b.pp > 0).sort((a, b) => b.pp - a.pp || b.recordedAt - a.recordedAt);
  const correctBuzzes = allBuzzes.length;
  const ppList = allBuzzes.map(b => b.pp);
  const weightedPP = weightedTopSum(ppList);
  const bonusPP = activityBonus(correctBuzzes);
  const lostPP = recentLosses(ppBuzzes.map(b => b.ppLoss || 0).reverse());
  const bestPP = correctBuzzes ? Math.round(allBuzzes[0].pp) : 0;
  const avgCelerity = correctBuzzes
    ? allBuzzes.reduce((s, b) => s + (b.celerity || 0), 0) / correctBuzzes
    : 0;

  // Best-buzz details can reference a private uploaded set. Only reveal set
  // name and verbatim question/answer text for sets the viewer may see.
  const visibleSetNames = new Set(setList);

  // Mark the top N for display, with their weighted contribution shown
  // alongside the raw PP so the decay is transparent.
  const topBuzzes = allBuzzes.slice(0, topN).map((b, i) => {
    const weight = i < PP_TOP_N ? Math.pow(PP_WEIGHT_DECAY, i) : 0;
    const visible = !b.setName || visibleSetNames.has(b.setName);
    return {
      pp: Math.round(b.pp || 0),
      weightedPP: Math.round((b.pp || 0) * weight),
      weightPct: Math.round(weight * 1000) / 10, // e.g. 95.0 → "95.0%"
      celerity: b.celerity,
      clue: difficultyLabel(b.clueDifficulty),
      category: b.category,
      mods: modLabels(b.mods),
      setName: visible ? b.setName : null,
      packetName: visible ? b.packetName : null,
      questionNumber: visible ? b.questionNumber : null,
      questionText: visible ? b.questionText : null,
      answerText: visible ? b.answerText : null,
      privateRedacted: !visible,
      recordedAt: b.recordedAt
    };
  });

  const totalPP = Math.max(0, weightedPP + bonusPP - lostPP);
  const categories = ppByCategory(ppBuzzes);
  const ranks = correctBuzzes && isListed(user) ? await getPlayerRanks(user, totalPP, categories) : null;

  const clues = { easy: 0, medium: 0, hard: 0, 'very hard': 0 };
  for (const b of allBuzzes) clues[difficultyLabel(b.clueDifficulty)]++;
  const right = sum(days, 'right');
  const buzzed = right + sum(days, 'wrong');
  const streak = longestStreak(days.map(d => d._id));
  const byCategory = Object.fromEntries(categories.map(c => [c.category, c.buzzes]));

  return {
    user: {
      username: user.username,
      joined: user.createdAt,
      favoriteCategory: user.favoriteCategory,
      // Pictures are only for signed-in players.
      picture: viewerUsername ? user.picture : undefined,
      dev: user.dev === true || undefined,
      isViewer: viewerUsername === user.username
    },
    stats: {
      totalPP,
      rank: ranks?.rank ?? null,
      weightedPP,
      bonusPP,
      lostPP,
      correctBuzzes,
      seen: sum(days, 'heard'),
      accuracy: buzzed ? right / buzzed : null,
      streak,
      boniRight: boni?.right ?? 0,
      boniHeard: boni?.heard ?? 0,
      bestPP,
      avgCelerity: Math.round(avgCelerity * 1000) / 1000
    },
    history: ppHistory(ppBuzzes),
    rankHistory: ranks?.history ?? [],
    categories: categories.map(c => ({ ...c, rank: ranks?.categories[c.category] ?? null })),
    clues,
    months: monthly(days),
    badges: badgesFor({
      ...byCategory,
      buzzes: correctBuzzes,
      best: bestPP,
      rare: clues['very hard'],
      rounded: Math.min(...Object.values(byCategory)),
      streak,
      boni: boni?.right,
      mods: allBuzzes.filter(b => b.mods?.length).length
    }),
    topBuzzes
  };
}

export default getUserProfile;
