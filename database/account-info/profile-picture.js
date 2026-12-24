import { users } from './collections.js';
import { newPictureName, pictureStore } from '../../server/profile-pictures/store.js';

// users.picture is the name of the player's stored picture; without it the site
// shows their initial. (users.photo is something else: the Google account
// photo's address, rewritten at every Google sign-in and never shown.)

/**
 * Stores a picture and makes it the player's current one.
 * @param {string} username
 * @param {Buffer} data - output of processPicture.
 * @param {object} [store]
 * @returns {Promise<string | null>} the picture's name, or null if there is no such account.
 */
export async function setProfilePicture (username, data, store = pictureStore) {
  const user = await users.findOne({ username }, { projection: { _id: 1 } });
  if (!user) return null;

  const name = newPictureName(user._id);
  await store.save(name, data);
  const { value: before } = await users.findOneAndUpdate(
    { _id: user._id },
    { $set: { picture: name } },
    { projection: { picture: 1 } }
  );
  const unused = before ? before.picture : name;
  // A leftover is not worth failing the upload for: nothing links to it, and
  // removing the picture or deleting the account clears everything.
  if (unused) await store.remove(unused).catch(err => console.error(`profile picture: could not delete ${unused}`, err));
  return before ? name : null;
}

/**
 * Deletes every picture stored for a player, then forgets the name. In that
 * order a failure leaves the name in place, so the removal can be tried again.
 * @param {import('mongodb').ObjectId} userId
 * @param {object} [store]
 * @returns {Promise<boolean>} false if there is no such account.
 */
export async function removeProfilePicture (userId, store = pictureStore) {
  await store.removeAll(userId);
  const { matchedCount } = await users.updateOne({ _id: userId }, { $unset: { picture: '' } });
  return matchedCount === 1;
}
