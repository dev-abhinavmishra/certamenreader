import { tossupData, users } from './collections.js';
import { tossups } from '../sciencebowlreader/collections.js';
import {
  weightedTopSum, activityBonus, PP_TOP_N, PP_WEIGHT_DECAY
} from '../../lib/performance-points.js';
import { isHidden } from '../../lib/player-bans.js';
import { plainText } from '../../lib/pp-rules.js';
import { getBuiltInTossupById } from '../../server/nsb-packets.js';
import getSetList from '../sciencebowlreader/get-set-list.js';

const HTML_TAG = /<\/?(?:em|i|b|strong|sub|sup|br|p|span|div|u|small|mark|math|mrow|mi|mn|mo|msup|msub|mfrac|mtext)\b[^>]*>/i;

function displayQuestionText (text) {
  const value = String(text ?? '');
  return HTML_TAG.test(value) ? plainText(value) : value;
}

async function tossupForBuzz (tossupId) {
  if (!tossupId) return null;
  let tossup = null;
  try {
    tossup = await tossups.findOne(
      { _id: tossupId },
      { projection: { question: 1, question_sanitized: 1, answer: 1 } }
    );
  } catch { /* fall through to built-in sets */ }
  return tossup ?? getBuiltInTossupById(String(tossupId));
}

async function buzzDetails (b, visible) {
  if (!visible) return { questionText: null, answerText: null, buzzpointIndex: null };
  let questionText = b.questionText ? displayQuestionText(b.questionText) : '';
  let answerText = typeof b.answerText === 'string' ? b.answerText : '';
  // Older rows have no saved text: read it from the tossup they point to.
  if (!questionText) {
    const tossup = await tossupForBuzz(b.tossup_id);
    if (tossup) {
      questionText = displayQuestionText(tossup.question_sanitized || tossup.question || '');
      if (!answerText) answerText = typeof tossup.answer === 'string' ? tossup.answer : '';
    }
  }
  const buzzpointIndex = typeof b.buzzpointIndex === 'number' && Number.isFinite(b.buzzpointIndex) && b.buzzpointIndex >= 0
    ? Math.floor(b.buzzpointIndex)
    : null;
  return {
    questionText: questionText || null,
    answerText: answerText || null,
    buzzpointIndex
  };
}

/**
 * Public profile: identity + osu-style weighted PP totals + best buzzes.
 *
 * @param {string} username
 * @param {Object} [opts]
 * @param {number} [opts.topN=15]  How many best buzzes to return for display.
 * @param {string|null} [opts.viewerUsername=null]  The verified requesting user.
 *   Best-buzz set name / packet / verbatim question + answer text are only
 *   shown for sets the viewer may see (public, or their own private uploads);
 *   buzzes from another user's private set are redacted while preserving
 *   aggregate PP and celerity stats.
 */
async function getUserProfile (username, { topN = 15, viewerUsername = null } = {}) {
  const user = await users.findOne(
    { username, usernameSet: true, deactivatedAt: { $exists: false } },
    { projection: { _id: 1, username: 1, name: 1, createdAt: 1, admin: 1, ban: 1, picture: 1, favoriteCategory: 1 } }
  );
  if (!user) return null;
  if (user.username.includes('@')) return null;
  // A banned player's profile is hidden from everyone but themself.
  if (isHidden(user) && viewerUsername !== user.username) return null;

  // Pull every PP-bearing buzz, sorted desc. The math is small enough to do in
  // JS, and giving the client per-buzz weighted contributions makes the
  // weighting transparent on the profile.
  const buzzesQuery = tossupData.find(
    { user_id: user._id, pp: { $gt: 0 } },
    {
      projection: {
        _id: 1,
        pp: 1,
        celerity: 1,
        difficulty: 1,
        category: 1,
        setName: 1,
        packetName: 1,
        questionNumber: 1,
        questionText: 1,
        answerText: 1,
        buzzpointIndex: 1,
        tossup_id: 1,
        recordedAt: 1
      }
    }
  ).sort({ pp: -1, recordedAt: -1 }).toArray();

  const [allBuzzes, seen, { setList }] = await Promise.all([
    buzzesQuery,
    tossupData.countDocuments({ user_id: user._id }),
    getSetList(viewerUsername)
  ]);
  const correctBuzzes = allBuzzes.length;
  const ppList = allBuzzes.map(b => b.pp);
  const weightedPP = weightedTopSum(ppList);
  const bonusPP = activityBonus(correctBuzzes);
  const bestPP = correctBuzzes ? Math.round(allBuzzes[0].pp) : 0;
  const avgCelerity = correctBuzzes
    ? allBuzzes.reduce((s, b) => s + (b.celerity || 0), 0) / correctBuzzes
    : 0;

  // Best-buzz details can reference a private uploaded set. Only reveal set
  // name and verbatim question/answer text for sets the viewer may see.
  const visibleSetNames = new Set(setList);

  // Mark the top N for display, with their weighted contribution shown
  // alongside the raw PP so the decay is transparent.
  const topBuzzes = await Promise.all(allBuzzes.slice(0, topN).map(async (b, i) => {
    const weight = i < PP_TOP_N ? Math.pow(PP_WEIGHT_DECAY, i) : 0;
    const visible = !b.setName || visibleSetNames.has(b.setName);
    const details = await buzzDetails(b, visible);
    return {
      pp: Math.round(b.pp || 0),
      weightedPP: Math.round((b.pp || 0) * weight),
      weightPct: Math.round(weight * 1000) / 10, // e.g. 95.0 → "95.0%"
      celerity: b.celerity,
      difficulty: b.difficulty,
      category: b.category,
      setName: visible ? b.setName : null,
      packetName: visible ? b.packetName : null,
      questionNumber: visible ? b.questionNumber : null,
      questionText: details.questionText,
      answerText: details.answerText,
      buzzpointIndex: details.buzzpointIndex,
      privateRedacted: !visible,
      recordedAt: b.recordedAt
    };
  }));

  return {
    user: {
      username: user.username,
      name: user.name,
      joined: user.createdAt,
      favoriteCategory: user.favoriteCategory,
      // Pictures are only for signed-in players.
      picture: viewerUsername ? user.picture : undefined,
      isViewer: viewerUsername === user.username
    },
    stats: {
      totalPP: weightedPP + bonusPP,
      weightedPP,
      bonusPP,
      correctBuzzes,
      seen,
      bestPP,
      avgCelerity: Math.round(avgCelerity * 1000) / 1000
    },
    topBuzzes
  };
}

export default getUserProfile;
