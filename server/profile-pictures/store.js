import { randomBytes } from 'crypto';
import fs from 'fs/promises';
import path from 'path';

// Where profile pictures are kept. MongoDB only holds the picture's name
// (users.picture), never the image.
//
//   PROFILE_PICTURE_BUCKET set   - that Google Cloud Storage bucket. It stays
//                                  private; routes/profile-pictures.js serves it.
//   PROFILE_PICTURES_LOCAL=true   - on a local run, a folder under tools/out
//                                  (gitignored).
//   neither                      - no store: pictures are switched off and
//                                  nothing on the site mentions them.
//
// A name is "<user id>/<random>.webp". Every upload gets a new random part, so
// browsers can keep a picture without ever showing an outdated one, and
// everything a player ever uploaded can be deleted by their id.
export const PICTURE_NAME = /^[0-9a-f]{24}\/[0-9a-f]{32}\.webp$/;
const LOCAL_FOLDER = path.resolve('tools/out/profile-pictures');

export const newPictureName = userId => `${userId}/${randomBytes(16).toString('hex')}.webp`;

/** @param {import('@google-cloud/storage').Bucket} bucket */
export function bucketStore (bucket) {
  return {
    async save (name, data) {
      await bucket.file(name).save(data, { resumable: false, contentType: 'image/webp' });
    },
    /** @returns {Promise<Buffer | null>} null when there is no such picture. */
    async read (name) {
      try {
        const [data] = await bucket.file(name).download();
        return data;
      } catch (err) {
        if (Number(err?.code) === 404) return null;
        throw err;
      }
    },
    async remove (name) {
      await bucket.file(name).delete({ ignoreNotFound: true });
    },
    async removeAll (userId) {
      await bucket.deleteFiles({ prefix: `${userId}/` });
    }
  };
}

/** The same store in a local folder, for development and tests. */
export function folderStore (folder) {
  return {
    async save (name, data) {
      const file = path.join(folder, name);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, data);
    },
    async read (name) {
      try {
        return await fs.readFile(path.join(folder, name));
      } catch (err) {
        if (err.code === 'ENOENT') return null;
        throw err;
      }
    },
    async remove (name) {
      await fs.rm(path.join(folder, name), { force: true });
    },
    async removeAll (userId) {
      await fs.rm(path.join(folder, String(userId)), { recursive: true, force: true });
    }
  };
}

async function openStore ({ PROFILE_PICTURE_BUCKET: bucketName, PROFILE_PICTURES_LOCAL, NODE_ENV } = process.env) {
  if (bucketName) {
    const { Storage } = await import('@google-cloud/storage');
    return bucketStore(new Storage().bucket(bucketName));
  }
  return PROFILE_PICTURES_LOCAL === 'true' && NODE_ENV !== 'production' ? folderStore(LOCAL_FOLDER) : null;
}

/** The store in use, or null when pictures are switched off. */
export const pictureStore = await openStore();
