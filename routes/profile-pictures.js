import { PICTURE_NAME, pictureStore } from '../server/profile-pictures/store.js';

import { Router } from 'express';

// Serves profile pictures from their private bucket. Like most of the site,
// these addresses need a signed-in session (the gate in index.js).
const router = Router();

router.get('/:userId/:file', async (req, res) => {
  const name = `${req.params.userId}/${req.params.file}`;
  const data = pictureStore && PICTURE_NAME.test(name) ? await pictureStore.read(name) : null;
  if (!data) {
    res.sendStatus(404);
    return;
  }
  // A new upload gets a new name, so a picture never changes under its address.
  res.setHeader('Cache-Control', 'private, max-age=604800, immutable');
  res.type('image/webp').send(data);
});

export default router;
