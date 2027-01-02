import { tossupData } from '../collections.js';
import { clueDifficulty, tossups } from '../../certamenreader/collections.js';
import getUserId from '../get-user-id.js';
import { buzzDifficulty, defaultProfile, difficultyLabel, isBeforeFirstClue, usableProfile } from '../../../lib/clue-difficulty.js';
import { ACCURACY_WINDOW, computePP, GUESS_LOSS, isWrongBuzz, recentAccuracy, totalChange } from '../../../lib/performance-points.js';
import { gradeTossupAnswer, plainText, ppBlockReason } from '../../../lib/pp-rules.js';
import { countedMods, modLabels } from '../../../lib/pp-mods.js';
import { clampNumber, parseObjectId } from '../../../server/validate.js';

const MAX_GIVEN_ANSWER = 500;

/**
 * Records one play of a tossup for the user's stats.
 *
 * The browser says which tossup was played and how it went (correct or not,
 * how early the buzz was). Everything about the question itself, its text,
 * answer, category, set, round and difficulty, is read from the database by
 * id. The browser's copy is not stored: these records are shown on public
 * profiles and in the admin console, so text from a request must not reach
 * them, and performance points must not depend on a difficulty the browser
 * made up.
 *
 * @param {String} username
 * @param {Object} data
 * @param {Object} data.tossup - only `_id` is used
 * @param {boolean} data.isCorrect
 * @param {number} data.celerity
 * @param {number} data.pointValue
 * @param {boolean} data.multiplayer
 * @param {number} [data.buzzpointIndex]
 * @param {string} [data.givenAnswer]
 * @param {string[]} [data.mods] - names from lib/pp-mods.js, singleplayer only
 */
async function recordTossupData (username, data) {
  if (!data || typeof data !== 'object') {
    return false;
  }
  for (const field of ['celerity', 'isCorrect', 'pointValue', 'multiplayer', 'tossup']) {
    if (!Object.prototype.hasOwnProperty.call(data, field)) {
      return false;
    }
  }

  const tossupId = parseObjectId(data.tossup?._id);
  if (!tossupId) {
    return false;
  }

  const userId = await getUserId(username);
  const tossup = await tossups.findOne({ _id: tossupId }, { projection: { reports: 0 } });
  if (!userId || !tossup) {
    return false;
  }

  // The browser says whether the buzz was right; a typed answer is graded again
  // here so that claim alone is worth nothing. With type-to-answer off the
  // player grades themself, which stats keep but PP ignores.
  const givenAnswer = typeof data.givenAnswer === 'string' ? data.givenAnswer.trim() : '';
  const claimedCorrect = data.isCorrect === true;
  const selfGraded = claimedCorrect && givenAnswer === '';
  const isCorrect = claimedCorrect && (selfGraded || gradeTossupAnswer(tossup, givenAnswer));
  const newData = {
    celerity: clampNumber(data.celerity, 0, 1, 0),
    isCorrect,
    pointValue: isCorrect ? clampNumber(data.pointValue, -10, 20, 0) : 0,
    multiplayer: data.multiplayer === true
  };
  if (claimedCorrect && !isCorrect) newData.gradedIncorrect = true;

  for (const field of ['category', 'subcategory', 'alternate_subcategory', 'difficulty']) {
    if (tossup[field] !== undefined) {
      newData[field] = tossup[field];
    }
  }

  // Performance points (rules in lib/pp-rules.js). Only the first play of a
  // tossup can earn PP: any earlier play, right or wrong, showed the answer.
  // Replays are still recorded so stats reflect reality. Private
  // (user-uploaded) sets never award PP — the uploader knows the questions.
  const isPrivateSet = tossup.set?.private === true;

  const seenBefore = await tossupData.findOne(
    { user_id: userId, tossup_id: tossupId },
    { projection: { _id: 1 } }
  );

  // The buzz index points into question_sanitized, the text the reader shows.
  const readText = typeof tossup.question_sanitized === 'string' && tossup.question_sanitized
    ? tossup.question_sanitized
    : plainText(tossup.question);
  const buzzpointIndex = typeof data.buzzpointIndex === 'number' && Number.isFinite(data.buzzpointIndex)
    ? Math.floor(data.buzzpointIndex)
    : undefined;
  let ppReason = ppBlockReason({
    isCorrect,
    selfGraded,
    seenBefore: !!seenBefore,
    privateSet: isPrivateSet,
    buzzpointIndex,
    questionText: readText
  });

  // PP depends on how hard the clues read by then were. The buzz is placed
  // where the browser says it landed, or later if the celerity it reported
  // points later.
  let buzz = null;
  let accuracy = 0;
  let mods = [];
  const wrongBuzz = isWrongBuzz(newData) && !seenBefore && !isPrivateSet;
  if (!ppReason || wrongBuzz) {
    const profile = usableProfile(await clueDifficulty.findOne({ _id: tossupId }), readText) ?? defaultProfile(readText);
    const buzzedAt = Math.max(buzzpointIndex ?? 0, Math.floor((1 - newData.celerity) * readText.length));
    buzz = buzzDifficulty(profile, buzzedAt, readText.length);
    if (!newData.multiplayer) mods = countedMods(data.mods, buzzedAt < readText.length);
    if (isBeforeFirstClue(profile, buzzedAt)) {
      // A guess. The loss is kept apart from pp, which stays 0, and fades after
      // 100 more buzzes.
      if (wrongBuzz) newData.ppLoss = GUESS_LOSS;
      else ppReason = 'before-clue';
    }
  }
  if (!ppReason) {
    // Earlier buzzes that earned PP, and wrong ones. Replays and self-graded
    // answers earn none, so they can't be used to raise accuracy.
    const earlier = await tossupData.find(
      { user_id: userId, privateSet: { $ne: true }, $or: [{ pp: { $gt: 0 } }, { isCorrect: false, celerity: { $gt: 0.01 } }] },
      { projection: { isCorrect: 1 } }
    ).sort({ recordedAt: -1 }).limit(ACCURACY_WINDOW - 1).toArray();
    accuracy = recentAccuracy([true, ...earlier.map(b => b.isCorrect === true)]);
    newData.clueDifficulty = Math.round(buzz.difficulty * 1000) / 1000;
  }
  newData.pp = ppReason
    ? 0
    : computePP({
      isCorrect,
      clueDifficulty: buzz.difficulty,
      speed: buzz.speed,
      accuracy,
      difficulty: tossup.set?.difficulty ?? tossup.difficulty,
      packetName: tossup.packet?.name || tossup.packetName,
      mods
    });
  if (newData.pp > 0 && mods.length) newData.mods = mods;
  let change = 0;
  if (newData.pp > 0 || newData.ppLoss > 0) {
    const counted = await tossupData.find(
      { user_id: userId, $or: [{ pp: { $gt: 0 } }, { ppLoss: { $gt: 0 } }] },
      { projection: { _id: 0, pp: 1, ppLoss: 1 } }
    ).sort({ recordedAt: -1 }).toArray();
    change = totalChange(counted, newData);
  }
  if (isCorrect && ppReason) newData.ppReason = ppReason;
  if (ppReason === 'replay') newData.replay = true;
  if (selfGraded) newData.selfGraded = true;
  if (isPrivateSet) newData.privateSet = true;

  // Always carry these forward so leaderboard / profile rendering can hydrate
  // a "best buzzes" list without joining back to the questions collection.
  newData.setName = tossup.set?.name || tossup.setName || '';
  newData.packetName = tossup.packet?.name || tossup.packetName || '';
  newData.questionNumber = tossup.questionNumber ?? tossup.number ?? null;
  newData.recordedAt = new Date();

  // Store buzzpoint data + question/answer text only when we have it (correct answers).
  const questionText = typeof tossup.question === 'string' ? tossup.question : '';
  if (isCorrect && typeof buzzpointIndex === 'number' && buzzpointIndex >= 0) {
    newData.buzzpointIndex = Math.min(buzzpointIndex, questionText.length);
    newData.questionText = questionText;
    newData.answerText = typeof tossup.answer === 'string' ? tossup.answer : '';
  }

  // Persist the literal text the user typed (when they used type-to-answer).
  // Trimmed so " " etc. stay out of the audit trail. Used to spot-check whether
  // graders are accepting/rejecting real buzzes correctly.
  if (givenAnswer !== '') {
    newData.givenAnswer = givenAnswer.slice(0, MAX_GIVEN_ANSWER);
  }

  newData.tossup_id = tossupId;
  const setId = parseObjectId(tossup.set?._id);
  if (setId) newData.set_id = setId;
  newData.user_id = userId;
  const result = await tossupData.insertOne(newData);
  // Echo PP back so the client can display "+NNN pp" without recomputing.
  // `replay` / `ppReason` let the client tell the user why PP is 0.
  return { ...result, pp: newData.pp, replay: !!newData.replay, ppReason: newData.ppReason ?? null, ppLoss: newData.ppLoss ?? 0, totalChange: change, mods: modLabels(newData.mods), clueLabel: difficultyLabel(newData.clueDifficulty) };
}

export default recordTossupData;
