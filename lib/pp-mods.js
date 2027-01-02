// Mods, after osu!'s: harder ways to hear a tossup that raise its PP a little.
// They multiply, so all three make ×1.24. Boosts stay small because only the
// browser knows how a question was shown.
//
// The browser's side is in client/singleplayer/tossups.js; keep the names and
// the numbers shown in client/singleplayer/tossups.html the same as here.
const MODS = {
  // The reading speed slider at 70 or more, about 1.5 times the usual speed.
  'double-time': { short: 'DT', name: 'Double Time', boost: 1.10 },
  // Only the word being read shows, highlighted, as if a moderator were reading.
  highlight: { short: 'HL', name: 'Highlight', boost: 1.06 },
  // Three seconds to answer after buzzing.
  'quick-answer': { short: 'QA', name: 'Quick Answer', boost: 1.06 }
};

/**
 * The mods that count for a buzz, from what the browser reported. Double Time
 * only counts before the end: after it, the whole text can be read at leisure.
 *
 * @param {unknown} reported
 * @param {boolean} beforeEnd  whether the buzz came before the question ended
 * @returns {string[]}
 */
export function countedMods (reported, beforeEnd) {
  if (!Array.isArray(reported)) return [];
  return Object.keys(MODS).filter(mod => reported.includes(mod) && (mod !== 'double-time' || beforeEnd));
}

/** How much a list of mods multiplies PP by. */
export function modBoost (mods) {
  return countedMods(mods, true).reduce((boost, mod) => boost * MODS[mod].boost, 1);
}

/** Short and full names, for showing beside a buzz. */
export function modLabels (mods) {
  return countedMods(mods, true).map(mod => ({ short: MODS[mod].short, name: MODS[mod].name }));
}
