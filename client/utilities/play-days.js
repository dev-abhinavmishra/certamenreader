// The stats API groups plays by day in Eastern time and only returns days with
// at least one play, so "the last 7 rows" can reach back months.

const DAY_MS = 24 * 60 * 60 * 1000;
const dayKey = date => date.toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

/** Calendar days between a play day and today: 0 for today, 1 for yesterday. */
export function daysAgo (day, now = new Date()) {
  return Math.round((Date.parse(dayKey(now)) - Date.parse(dayKey(new Date(day)))) / DAY_MS);
}

/** The rows from the seven days ending today, or `weeksBack` weeks before that. */
export function weekOf (rows, weeksBack = 0, now = new Date()) {
  return rows.filter(row => Math.floor(daysAgo(row._id, now) / 7) === weeksBack);
}

/** "Today", "Yesterday", or a date such as "Dec 21". */
export function dayLabel (day, now = new Date()) {
  const ago = daysAgo(day, now);
  if (Number.isNaN(ago)) return 'Recently';
  if (ago === 0) return 'Today';
  if (ago === 1) return 'Yesterday';
  return new Date(day).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'America/New_York' });
}
