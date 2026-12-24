import getAllUsers from '../../database/account-info/get-all-users.js';
import setAdmin from '../../database/account-info/set-admin.js';
import setTournamentOrganizer from '../../database/account-info/set-tournament-organizer.js';
import { banPlayer, unbanPlayer } from '../../database/account-info/player-bans.js';
import { removeProfilePicture } from '../../database/account-info/profile-picture.js';
import { pictureStore } from '../../server/profile-pictures/store.js';
import { parseObjectId } from '../../server/validate.js';
import getCategoryStats from '../../database/account-info/user-stats/get-category-stats.js';
import getPlaySignals from '../../database/account-info/user-stats/get-play-signals.js';
import getUserId from '../../database/account-info/get-user-id.js';
import { bonusData, tossupData, users } from '../../database/account-info/collections.js';
import { tossups } from '../../database/certamenreader/collections.js';

import { Router } from 'express';

const router = Router();

// Get all users
router.get('/', async (req, res) => {
  const allUsers = await getAllUsers();
  res.json({ users: allUsers });
});

// Get stats for a specific user
router.get('/:username/stats', async (req, res) => {
  const username = decodeURIComponent(req.params.username);
  const userId = await getUserId(username);
  if (!userId) {
    res.sendStatus(404);
    return;
  }

  const tossupStats = await getCategoryStats({
    username,
    questionType: 'tossup',
    difficulties: null,
    setName: null,
    includeMultiplayer: true,
    includeSingleplayer: true,
    startDate: null,
    endDate: null
  });

  const bonusStats = await getCategoryStats({
    username,
    questionType: 'bonus',
    difficulties: null,
    setName: null,
    includeMultiplayer: true,
    includeSingleplayer: true,
    startDate: null,
    endDate: null
  });

  res.json({ tossupStats, bonusStats, signals: await getPlaySignals(userId) });
});

// Get buzzpoint data for a specific user
router.get('/:username/buzzpoints', async (req, res) => {
  const username = decodeURIComponent(req.params.username);
  const userId = await getUserId(username);
  if (!userId) {
    res.sendStatus(404);
    return;
  }

  const buzzpoints = await tossupData.find({
    user_id: userId,
    isCorrect: true,
    buzzpointIndex: { $exists: true, $gte: 0 }
  }).sort({ recordedAt: -1 }).limit(200).toArray();

  res.json({ buzzpoints });
});

// Get the answers a user typed on tossups, right and wrong, newest first.
// Wrong buzzes don't carry the answerline on the record, so it is read from
// the tossup itself.
router.get('/:username/typed-answers', async (req, res) => {
  const username = decodeURIComponent(req.params.username);
  const userId = await getUserId(username);
  if (!userId) {
    res.sendStatus(404);
    return;
  }

  const records = await tossupData.find(
    { user_id: userId, givenAnswer: { $exists: true } },
    { projection: { questionText: 0 } }
  ).sort({ recordedAt: -1 }).limit(300).toArray();

  const ids = records.filter(r => !r.answerText && r.tossup_id).map(r => r.tossup_id);
  if (ids.length) {
    const found = await tossups.find({ _id: { $in: ids } }, { projection: { answer: 1 } }).toArray();
    const answerById = new Map(found.map(t => [String(t._id), t.answer]));
    for (const r of records) {
      if (!r.answerText) r.answerText = answerById.get(String(r.tossup_id)) ?? '';
    }
  }

  res.json({ records });
});

// Get detailed bonus records for a specific user (for "view boni" admin UI)
router.get('/:username/boni-records', async (req, res) => {
  const username = decodeURIComponent(req.params.username);
  const userId = await getUserId(username);
  if (!userId) {
    res.sendStatus(404);
    return;
  }

  const records = await bonusData.find({
    user_id: userId,
    parts: { $exists: true }
  }).sort({ recordedAt: -1 }).limit(200).toArray();

  res.json({ records });
});

// Grant or remove the tournament organizer role: lets a non-admin create
// tournaments and manage the ones they organize.
router.post('/:userId/set-tournament-organizer', async (req, res) => {
  const userId = parseObjectId(req.params.userId);
  const { tournamentOrganizer } = req.body ?? {};
  if (!userId || typeof tournamentOrganizer !== 'boolean') {
    res.sendStatus(400);
    return;
  }
  res.sendStatus(await setTournamentOrganizer(userId, tournamentOrganizer) ? 200 : 404);
});

// Toggle admin status
router.post('/:userId/set-admin', async (req, res) => {
  const userId = parseObjectId(req.params.userId);
  const { isAdmin } = req.body ?? {};

  if (!userId || typeof isAdmin !== 'boolean') {
    res.sendStatus(400);
    return;
  }

  if (isAdmin && await users.findOne({ _id: userId, ban: { $exists: true } }, { projection: { _id: 1 } })) {
    res.status(409).json({ error: 'This player is banned. Lift the ban before making them an admin.' });
    return;
  }

  const success = await setAdmin(userId, isAdmin);
  if (success) {
    res.sendStatus(200);
  } else {
    res.sendStatus(404);
  }
});

// Remove a player's profile picture. They keep their account and can upload
// another one.
router.delete('/:userId/picture', async (req, res) => {
  const userId = parseObjectId(req.params.userId);
  if (!pictureStore) {
    res.status(503).json({ error: 'Picture storage is not set up.' });
    return;
  }
  if (!userId || !(await removeProfilePicture(userId))) {
    res.status(404).json({ error: 'That player no longer exists.' });
    return;
  }
  console.log(`/admin: PICTURE REMOVED: user ${userId} by ${req.session.username}`);
  res.sendStatus(200);
});

// Ban a player (what each scope does is in lib/player-bans.js).
router.post('/:userId/ban', async (req, res) => {
  const userId = parseObjectId(req.params.userId);
  if (!userId) {
    res.status(400).json({ error: 'That player no longer exists.' });
    return;
  }
  const { scope, reason } = req.body ?? {};
  const result = await banPlayer(userId, { scope, reason, bannedBy: req.session.username });
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  console.log(`/admin: BAN (${result.ban.scope}): user ${userId} by ${req.session.username}`);
  res.json({ ban: result.ban });
});

router.delete('/:userId/ban', async (req, res) => {
  const userId = parseObjectId(req.params.userId);
  if (!userId || !(await unbanPlayer(userId, { unbannedBy: req.session.username }))) {
    res.status(404).json({ error: 'That player isn\'t banned.' });
    return;
  }
  console.log(`/admin: UNBAN: user ${userId} by ${req.session.username}`);
  res.sendStatus(200);
});

export default router;
