// What the search in the top bar matches. Kept free of database code so it can
// be tested.
import { BAN_SCOPES } from './player-bans.js';

export const MIN_QUERY = 2;
const MAX_QUERY = 60;
const MAX_PLAYERS = 50;
const MAX_SETS = 8;

/** @returns {string} the query, tidied, or '' when it is too short to search for. */
export function cleanQuery (raw) {
  const query = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ').slice(0, MAX_QUERY) : '';
  return query.length < MIN_QUERY ? '' : query;
}

/**
 * Finds players by username only, never by real name or email. Leaves out
 * everyone whose profile is hidden: banned, being deleted, or not named yet
 * (their username is still an email address).
 */
export function playerFilter (query) {
  const text = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return {
    $and: [{ username: { $regex: text, $options: 'i' } }, { username: { $not: /@/ } }],
    usernameSet: true,
    deactivatedAt: { $exists: false },
    'ban.scope': { $nin: BAN_SCOPES }
  };
}

/** Exact matches first, then names that start with the query, then the rest. */
export function rankPlayers (players, query) {
  const wanted = query.toLowerCase();
  const closeness = ({ username }) => {
    const name = username.toLowerCase();
    return name === wanted ? 0 : name.startsWith(wanted) ? 1 : 2;
  };
  const ranked = [...players].sort((a, b) => closeness(a) - closeness(b) || a.username.localeCompare(b.username));
  return { players: ranked.slice(0, MAX_PLAYERS), playerCount: ranked.length };
}

/**
 * Sets whose name has every word of the query, in any order, as on the Browse
 * sets page.
 * @param {{ setList: string[], setMeta: object }} visible - what the player may see, newest first.
 */
export function matchSets ({ setList, setMeta }, query) {
  const words = query.toLowerCase().split(' ');
  const found = setList.filter(name => words.every(word => name.toLowerCase().includes(word)));
  return {
    sets: found.slice(0, MAX_SETS).map(name => ({ name, private: setMeta[name]?.private === true })),
    setCount: found.length
  };
}
