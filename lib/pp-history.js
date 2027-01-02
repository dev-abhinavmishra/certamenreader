import { namesOf } from './category-names.js';
import {
  activityBonus, LOSS_WINDOW, PP_TOP_N, PP_WEIGHT_DECAY, totalPP, recentLosses
} from './performance-points.js';

export const CATEGORIES = ['Mythology', 'Roman History', 'Latin Literature', 'Language', 'Culture'];

const WEIGHTS = Array.from({ length: PP_TOP_N }, (_, i) => Math.pow(PP_WEIGHT_DECAY, i));
const easternDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });

export const dayOf = date => easternDay.format(new Date(date));

const nextDay = day => {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
};

/**
 * A player's total PP at the end of every day since their first buzz that
 * counted, worked out with today's rules, and the highest it ever stood. The
 * peak is taken after every buzz, so losing PP later the same day can't lower it.
 *
 * @param {Array<{ pp?: number, ppLoss?: number, recordedAt: Date }>} buzzes
 *   the ones that earned or lost PP, oldest first
 * @param {Date} [now]
 * @returns {{ days: Array<{ day: string, pp: number }>, peak: { day: string, pp: number } | null }}
 */
export function ppHistory (buzzes, now = new Date()) {
  const best = []; // highest first
  const losses = []; // newest first
  const byDay = new Map();
  let correct = 0;
  let peak = null;

  for (const { pp, ppLoss, recordedAt } of buzzes) {
    if (pp > 0) {
      correct++;
      let at = best.findIndex(other => other < pp);
      if (at === -1) at = best.length;
      best.splice(at, 0, pp);
    }
    losses.unshift(ppLoss || 0);
    losses.length = Math.min(losses.length, LOSS_WINDOW);

    let sum = 0;
    for (let i = 0; i < best.length && i < PP_TOP_N; i++) sum += best[i] * WEIGHTS[i];
    const total = Math.max(0, Math.round(sum) + activityBonus(correct) - recentLosses(losses));
    const day = dayOf(recordedAt);
    byDay.set(day, total);
    if (!peak || total > peak.pp) peak = { day, pp: total };
  }

  // PP holds still between plays, so quiet days repeat the last total.
  const days = [];
  const today = dayOf(now);
  let pp = 0;
  for (let day = byDay.keys().next().value; day && day <= today; day = nextDay(day)) {
    pp = byDay.get(day) ?? pp;
    days.push({ day, pp });
  }
  return { days, peak };
}

/** The last `count` days, oldest first, ending today. */
export function lastDays (count, now = new Date()) {
  const start = new Date(`${dayOf(now)}T12:00:00Z`);
  start.setUTCDate(start.getUTCDate() - count + 1);
  const days = [start.toISOString().slice(0, 10)];
  while (days.length < count) days.push(nextDay(days.at(-1)));
  return days;
}

/**
 * Total PP at the end of each of these days. Only adds up on days with plays,
 * so it is cheap enough to run for every player.
 *
 * @param {Array<{ pp?: number, ppLoss?: number, recordedAt?: Date }>} buzzes
 *   the ones that earned or lost PP, oldest first; undated ones come first
 * @param {string[]} days  oldest first, without gaps
 * @returns {Array<number | null>} null before the player's first PP
 */
export function totalsOn (buzzes, days) {
  const pps = [];
  const losses = [];
  let at = 0;
  let total = null;
  return days.map(day => {
    const from = at;
    for (; at < buzzes.length; at++) {
      const { pp, ppLoss, recordedAt } = buzzes[at];
      if (recordedAt && dayOf(recordedAt) > day) break;
      if (pp > 0) pps.push(pp);
      losses.push(ppLoss || 0);
    }
    if (at > from && pps.length) total = totalPP(pps, pps.length, recentLosses(losses.slice(-LOSS_WINDOW)));
    return total;
  });
}

/** Total PP within each category, the same way its leaderboard counts it. */
export function ppByCategory (buzzes) {
  return CATEGORIES.map(category => {
    const names = namesOf(category);
    const own = buzzes.filter(b => names.includes(b.category));
    const pps = own.filter(b => b.pp > 0).map(b => b.pp);
    const lost = recentLosses(own.map(b => b.ppLoss || 0).reverse());
    return { category, pp: totalPP(pps, pps.length, lost), buzzes: pps.length };
  });
}
