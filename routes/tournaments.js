// Tournament pages. The site-wide gate in index.js requires a signed-in user;
// what each page may show is decided by /api/tournaments and /tournament-ws.
// The pages' own scripts and styles (/tournaments/*.js, *.css) are served by
// the static routes in routes/index.js before these.

import { Router } from 'express';

const router = Router();
const root = './client/tournaments';
const OBJECT_ID = /^[0-9a-f]{24}$/i;
const ROUND_ID = /^[0-9a-f]{12}$/;

router.get('/', (_req, res) => {
  res.sendFile('index.html', { root });
});

router.get('/:id', (req, res, next) => {
  if (!OBJECT_ID.test(req.params.id)) return next();
  res.sendFile('tournament.html', { root });
});

router.get('/:id/manage', (req, res, next) => {
  if (!OBJECT_ID.test(req.params.id)) return next();
  res.sendFile('manage.html', { root });
});

router.get('/:id/play/:roundId', (req, res, next) => {
  if (!OBJECT_ID.test(req.params.id) || !ROUND_ID.test(req.params.roundId)) return next();
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile('play.html', { root });
});

// A team match's room. Who may enter is decided by the room's websocket.
router.get('/:id/room/:matchId', (req, res, next) => {
  if (!OBJECT_ID.test(req.params.id) || !OBJECT_ID.test(req.params.matchId)) return next();
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile('room.html', { root });
});

export default router;
