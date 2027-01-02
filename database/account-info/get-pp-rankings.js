import { tossupData, users } from './collections.js';
import getLeaderboard from './get-leaderboard.js';
import { isListed } from '../../lib/player-bans.js';
import { CATEGORIES, lastDays, totalsOn } from '../../lib/pp-history.js';

const DAYS = 365;
const KEEP_MS = 10 * 60 * 1000;

/** Everyone's total PP on each of the last year: user id → totals. */
async function dailyTotals (days) {
  const [players, buzzes] = await Promise.all([
    users.find({ usernameSet: true }, { projection: { username: 1, usernameSet: 1, deactivatedAt: 1, ban: 1 } }).toArray(),
    // Everything here is in one index, so the records are never opened.
    tossupData.find(
      { $or: [{ pp: { $gt: 0 } }, { ppLoss: { $gt: 0 } }] },
      { projection: { _id: 0, user_id: 1, recordedAt: 1, pp: 1, ppLoss: 1 } }
    ).hint({ user_id: 1, recordedAt: -1, pp: 1, ppLoss: 1 }).toArray()
  ]);
  const byPlayer = new Map(players.filter(isListed).map(user => [String(user._id), []]));
  for (const buzz of buzzes) byPlayer.get(String(buzz.user_id))?.push(buzz);

  const totals = new Map();
  for (const [id, own] of byPlayer) {
    if (own.length) totals.set(id, totalsOn(own.reverse(), days)); // newest first in the index
  }
  return totals;
}

async function load () {
  const days = lastDays(DAYS);
  const [totals, ...boards] = await Promise.all([
    dailyTotals(days),
    ...[undefined, ...CATEGORIES].map(category => getLeaderboard({ category, limit: Infinity }))
  ]);
  const scores = boards.map(rows => rows.map(({ username, totalPP }) => ({ username, totalPP })));
  return { days, totals, overall: scores[0], categories: Object.fromEntries(CATEGORIES.map((c, i) => [c, scores[i + 1]])) };
}

let kept = null;

/** Shared by every profile and worked out again at most every ten minutes. */
function getRankings () {
  if (!kept || Date.now() - kept.at > KEEP_MS) {
    const mine = kept = { at: Date.now(), data: load() };
    mine.data.catch(() => { if (kept === mine) kept = null; });
  }
  return kept.data;
}

const rankIn = (board, username, pp) => 1 + board.filter(row => row.username !== username && row.totalPP > pp).length;

/**
 * Where a player stands, now and over the last year.
 *
 * @param {{ _id: object, username: string }} user  someone leaderboards may list
 * @param {number} pp  their total now
 * @param {Array<{ category: string, pp: number, buzzes: number }>} categories
 */
export default async function getPlayerRanks (user, pp, categories) {
  const { days, totals, overall, categories: boards } = await getRankings();
  const rank = rankIn(overall, user.username, pp);
  const own = totals.get(String(user._id));
  const everyone = [...totals.values()];
  const history = days.map((day, i) => {
    const total = own?.[i] ?? null;
    return { day, rank: total === null ? null : 1 + everyone.filter(other => other[i] > total).length };
  });
  history.at(-1).rank = rank; // today's is newer than the shared numbers
  return {
    rank,
    history: history.slice(history.findIndex(d => d.rank !== null)),
    categories: Object.fromEntries(categories.filter(c => c.buzzes > 0)
      .map(c => [c.category, rankIn(boards[c.category], user.username, c.pp)]))
  };
}
