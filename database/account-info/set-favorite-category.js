import { users } from './collections.js';
import { CATEGORIES } from '../../constants.js';

/**
 * Sets the category shown on a player's profile.
 * @param {string} username
 * @param {unknown} category - one of CATEGORIES, or '' for none.
 * @returns {Promise<boolean>} false for an unknown category or account.
 */
async function setFavoriteCategory (username, category) {
  if (category !== '' && !CATEGORIES.includes(category)) return false;
  const { matchedCount } = await users.updateOne(
    { username },
    category ? { $set: { favoriteCategory: category } } : { $unset: { favoriteCategory: '' } }
  );
  return matchedCount === 1;
}

export default setFavoriteCategory;
