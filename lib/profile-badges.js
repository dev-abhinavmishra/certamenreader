// Badges on a player's profile. They are worked out from saved plays each time,
// so nothing is stored and a corrected play corrects its badge.

// Three numbers to reach, for bronze, silver and gold.
const CATEGORY_TIERS = [50, 200, 400];
const count = n => n.toLocaleString('en-US');

const BADGES = [
  { id: 'buzzes', name: 'Centurion', tiers: [100, 500, 1000], text: n => `${count(n)} correct buzzes` },
  { id: 'best', name: 'Big buzz', tiers: [200, 350, 500], text: n => `${count(n)} pp on one tossup` },
  { id: 'rare', name: 'Rare clue', tiers: [1, 25, 100], text: n => n === 1 ? 'Right on a very hard clue' : `Right on ${count(n)} very hard clues` },
  { id: 'rounded', name: 'All-rounder', tiers: [10, 50, 150], text: n => `${count(n)} correct in every category` },
  { id: 'streak', name: 'Daily streak', tiers: [3, 7, 30], text: n => `${count(n)} days in a row` },
  { id: 'boni', name: 'Boni', tiers: [100, 500, 2000], text: n => `${count(n)} parts right` },
  { id: 'mods', name: 'Mods', tiers: [1, 25, 100], text: n => n === 1 ? 'Right with a mod on' : `${count(n)} correct with a mod on` },
  { id: 'Mythology', name: 'Mythology' },
  { id: 'Roman History', name: 'Roman History' },
  { id: 'Latin Literature', name: 'Latin Literature' },
  { id: 'Language', name: 'Language' },
  { id: 'Culture', name: 'Culture' }
].map(badge => ({ tiers: CATEGORY_TIERS, text: n => `${count(n)} correct buzzes`, ...badge }));

/**
 * The badges a player has, highest tier first.
 * @param {Record<string, number>} reached  how far they are toward each badge, by id
 * @returns {Array<{ id: string, name: string, text: string, tier: 1 | 2 | 3 }>}
 */
export function badgesFor (reached) {
  return BADGES.flatMap(({ id, name, tiers, text }) => {
    const tier = tiers.filter(n => (reached[id] ?? 0) >= n).length;
    return tier ? [{ id, name, text: text(tiers[tier - 1]), tier }] : [];
  }).sort((a, b) => b.tier - a.tier);
}

/** The most days in a row with a play. @param {string[]} days  as YYYY-MM-DD, in order */
export function longestStreak (days) {
  let longest = 0;
  let run = 0;
  let previous = -Infinity;
  for (const day of days) {
    const n = Date.parse(day) / 86400000;
    run = n - previous === 1 ? run + 1 : 1;
    longest = Math.max(longest, run);
    previous = n;
  }
  return longest;
}
