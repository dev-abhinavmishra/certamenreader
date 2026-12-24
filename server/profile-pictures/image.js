import sharp from 'sharp';

// Turns an uploaded file into the picture the site stores: a small square WebP.
// Nothing from the original file is kept, so its metadata (GPS position, camera,
// editing history) never reaches the bucket.

export const MAX_PICTURE_BYTES = 8 * 1024 * 1024;
// Decoding needs a few bytes of memory per pixel however small the file is.
// 25 megapixels covers a phone's normal 12 and 24 megapixel photos.
export const MAX_PICTURE_PIXELS = 25_000_000;
export const PICTURE_SIZE = 256;

const WRONG_TYPE = 'Choose a JPEG, PNG or WebP picture.';
const TOO_MANY_PIXELS = 'That picture has too many pixels. Choose one under 25 megapixels.';
const UNREADABLE = 'That picture could not be read. It may be damaged; try another one.';

/** A problem with the file itself; the message is shown to the player. */
export class PictureError extends Error {}

// The server is shared with live games, so pictures use one thread and are
// handled one at a time.
sharp.concurrency(1);
sharp.cache(false);
let queue = Promise.resolve();

function oneAtATime (job) {
  const result = queue.then(job);
  queue = result.catch(() => {});
  return result;
}

/**
 * The type a file really is, from its first bytes. The name and content type
 * sent by the browser are never used.
 * @param {Buffer} buffer
 * @returns {'jpeg' | 'png' | 'webp' | null}
 */
export function pictureType (buffer) {
  if (buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'jpeg';
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

/**
 * @param {Buffer} buffer - the uploaded file.
 * @returns {Promise<Buffer>} a PICTURE_SIZE square WebP without metadata.
 * @throws {PictureError} when the file can't be used.
 */
export async function processPicture (buffer) {
  // Checked before the image library sees the file: it also reads SVG, TIFF,
  // GIF and others that have no business here.
  const type = pictureType(buffer);
  if (!type) throw new PictureError(WRONG_TYPE);

  return await oneAtATime(async () => {
    try {
      const image = sharp(buffer, { limitInputPixels: MAX_PICTURE_PIXELS, failOn: 'error' });
      const { format } = await image.metadata();
      if (format !== type) throw new PictureError(WRONG_TYPE);
      return await image
        .rotate() // apply the camera's orientation before the metadata is dropped
        .resize(PICTURE_SIZE, PICTURE_SIZE, { fit: 'cover' })
        .webp({ quality: 82 })
        .toBuffer();
    } catch (err) {
      if (err instanceof PictureError) throw err;
      throw new PictureError(/pixel limit/i.test(err?.message) ? TOO_MANY_PIXELS : UNREADABLE);
    }
  });
}
