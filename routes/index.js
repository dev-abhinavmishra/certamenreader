import aboutRouter from './about.js';
import adminRouter from './admin/index.js';
import apiRouter from './api/index.js';
import apiDocsRouter from './api-docs.js';
import authRouter from './auth/index.js';
import backupsRouter from './backups.js';
import databaseRouter from './database.js';
import docsRouter from './docs.js';
import frequencyListRouter from './frequency-list.js';
import leaderboardsRouter from './leaderboards.js';
import multiplayerRouter from './multiplayer.js';
import profilePicturesRouter from './profile-pictures.js';
import rankedRouter from './ranked.js';
import settingsRouter from './settings.js';
import sourceCheckRouter from './source-check.js';
import singleplayerRouter from './singleplayer/index.js';
import tournamentsRouter from './tournaments.js';
import loginRouter from './login.js';
import uploadRouter from './upload.js';
import userRouter from './user.js';
import { checkToken } from '../server/authentication.js';
import { betaGate } from '../server/tournament/index.js';
import { RANKED_ENABLED } from '../constants.js';

import { Router } from 'express';
const router = Router();

router.use('/api/tournaments', betaGate.api);

// The home page splits by session. Guests get index.html — a landing page
// explaining what science bowl is and what the site does. Signed-in users get
// index-authed.html, the dashboard, whose panels are all personal data that
// would render as empty states for a guest anyway.
router.get('/', (req, res) => {
  const signedIn = process.env.LOCAL_DEV_BYPASS_AUTH === 'true' ||
    (req.session && checkToken(req.session.username, req.session.token));
  res.sendFile(signedIn ? 'index-authed.html' : 'index.html', { root: './client' });
});

// React is vendored under client so the deploy bundle always ships it.
// Serving it from node_modules returned 404 on Vercel, which left the question
// bank page stuck on its static loading skeleton forever.
router.get('/react(-dom)?/umd/*.js', (req, res) => {
  res.sendFile(req.url, { root: './client' });
});

router.get('/react-highlight-words/build/static/*.js', (req, res) => {
  res.sendFile(req.url, { root: './node_modules' });
});

router.get('/node_modules/*.scss', (req, res) => {
  res.sendFile(req.url.substring(13), { root: './node_modules' });
});

router.get('/*.css', (req, res) => {
  res.sendFile(req.url, { root: './client' });
});

router.get('/*.ico', (req, res) => {
  res.sendFile(req.url, { root: './client' });
});

router.get('/*.js', (req, res) => {
  res.sendFile(req.url, { root: './client' });
});

router.get('/*.jsx', (req, res) => {
  res.sendFile(req.url, { root: './client' });
});

router.get('/*.map', (req, res) => {
  res.sendFile(req.url, { root: './client' });
});

router.get('/*.png', (req, res) => {
  res.sendFile(req.url, { root: './client' });
});

router.get('/*.scss', (req, res) => {
  res.sendFile(req.url.substring(5), { root: './scss' });
});

// Pages are gated, but the static asset routes above must serve the section's
// scripts and styles first. Otherwise a signed-out request for a tournament
// asset gets the beta gate's 404 and every tournament page fails to load.
router.use('/tournaments', betaGate.pages);

/**
 * Redirects:
 */
router.get('/*.html', (req, res) => {
  res.redirect(req.url.substring(0, req.url.length - 5));
});

router.get('/api-info', (req, res) => {
  res.redirect('/api-docs');
});

router.get('/bonuses', (_req, res) => {
  // Bonuses are now read inline with tossups; keep the old URL pointing there.
  res.redirect('/singleplayer/tossups');
});

router.get('/database', (_req, res) => {
  res.redirect('/db');
});

router.get('/index', (req, res) => {
  res.redirect('/');
});

router.get('/tossups', (req, res) => {
  res.redirect('/singleplayer/tossups');
});

router.get('/users', (req, res) => {
  res.redirect(`/user${req.url}`);
});

// Internal design review, served so colleagues reviewing a local dev build can
// read it without a claude.ai link. Exempt from the auth gate (see
// isAuthExempt in index.js) because reviewers won't have accounts. Contains no
// credentials — it is the same document published at claude.ai/code/artifacts.
router.get('/review', (_req, res) => {
  res.sendFile('review.html', { root: './client' });
});

/**
 * Routes:
 */

router.use('/login', loginRouter);
router.use('/about', aboutRouter);
router.use('/admin', adminRouter);
router.use('/api', apiRouter);
router.use('/api-docs', apiDocsRouter);
router.use('/auth', authRouter);
router.use('/backups', backupsRouter);
router.use('/db', databaseRouter);
router.use('/docs', docsRouter);
router.use('/frequency-list', frequencyListRouter);
router.use('/leaderboards', leaderboardsRouter);
router.use('/multiplayer', multiplayerRouter);
router.use('/profile-pictures', profilePicturesRouter);
router.use('/ranked', RANKED_ENABLED ? rankedRouter : (req, res) => res.redirect('/'));
router.use('/settings', settingsRouter);
router.use('/source-check', sourceCheckRouter);
router.use('/singleplayer', singleplayerRouter);
router.use('/tournaments', tournamentsRouter);
router.use('/upload', uploadRouter);
router.use('/user', userRouter);

// Loose files only. Pages are served by the routes above: letting this find a
// folder's index.html would skip their access checks (//admin/, say).
router.use((req, res) => {
  res.sendFile(req.url, { root: './client', index: false });
});

export default router;
