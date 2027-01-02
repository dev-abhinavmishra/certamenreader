import { users } from './collections.js';
import { playerFilter, rankPlayers } from '../../lib/site-search.js';

/** @returns {Promise<{ players: { username: string, dev?: boolean }[], playerCount: number }>} */
async function searchPlayers (query) {
  const found = await users.find(playerFilter(query), { projection: { _id: 0, username: 1, dev: 1 } }).toArray();
  return rankPlayers(found, query);
}

export default searchPlayers;
