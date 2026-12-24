import getUserId from '../../database/account-info/get-user-id.js';
import { removeProfilePicture, setProfilePicture } from '../../database/account-info/profile-picture.js';
import { getVerifiedUsername } from '../../server/authentication.js';
import { MAX_PICTURE_BYTES, PictureError, processPicture } from '../../server/profile-pictures/image.js';
import { pictureStore } from '../../server/profile-pictures/store.js';

import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import multer from 'multer';

// The signed-in player's own picture: POST uploads or replaces it (multipart,
// field "picture"), DELETE removes it.
const router = Router();

// Checked before any of the file is read.
router.use((req, res, next) => {
  req.username = getVerifiedUsername(req.session);
  if (!req.username) {
    res.status(401).json({ error: 'Log in again to change your picture.' });
    return;
  }
  if (!pictureStore) {
    res.status(503).json({ error: 'Profile pictures are not available right now.' });
    return;
  }
  next();
});

const uploadLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 20,
  keyGenerator: req => req.username,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'You have changed your picture many times this hour. Try again later.' }
});

const receiveFile = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PICTURE_BYTES, files: 1, fields: 0 }
}).single('picture');

function receivePicture (req, res, next) {
  receiveFile(req, res, err => {
    if (err?.code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({ error: `Pictures can be at most ${MAX_PICTURE_BYTES / 1024 / 1024} MB.` });
    } else if (err || !req.file) {
      res.status(400).json({ error: 'Choose a picture to upload.' });
    } else {
      next();
    }
  });
}

router.post('/', uploadLimit, receivePicture, async (req, res) => {
  let data;
  try {
    data = await processPicture(req.file.buffer);
  } catch (err) {
    if (!(err instanceof PictureError)) throw err;
    res.status(400).json({ error: err.message });
    return;
  }
  const picture = await setProfilePicture(req.username, data);
  if (!picture) {
    res.status(404).json({ error: 'No account found.' });
    return;
  }
  res.json({ picture });
});

router.delete('/', async (req, res) => {
  const userId = await getUserId(req.username);
  if (!userId || !(await removeProfilePicture(userId))) {
    res.status(404).json({ error: 'No account found.' });
    return;
  }
  res.json({ picture: null });
});

export default router;
