import { tossupData } from '../collections.js';
import { tossups } from '../../sciencebowlreader/collections.js';
import { getBuiltInTossupById } from '../../../server/nsb-packets.js';
import getUserId from '../get-user-id.js';
import { ACCURACY_WINDOW, computePP, recentAccuracy } from '../../../lib/performance-points.js';
import { celerityAt, gradeTossupAnswer, plainText, ppBlockReason } from '../../../lib/pp-rules.js';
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
  const tossup = await tossups.findOne({ _id: tossupId }, { projection: { reports: 0 } }) ?? getBuiltInTossupById(tossupId);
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
  const ppReason = ppBlockReason({
    isCorrect,
    selfGraded,
    seenBefore: !!seenBefore,
    privateSet: isPrivateSet,
    buzzpointIndex,
    questionText: readText
  });

  // Read position for PP comes from where the buzz landed, never more than the
  // browser reported.
  const ppCelerity = Math.min(newData.celerity, celerityAt(buzzpointIndex, readText) ?? 0);
  // Accuracy uses earlier correct PP buzzes and earlier real wrong buzzes
  // (celerity > 0.01). Private sets, self-graded rows and tossups heard to the
  // end are left out. Wrong answers earn 0 and never subtract PP.
  let accuracy = 0;
  if (!ppReason) {
    const earlier = await tossupData.find(
      {
        user_id: userId,
        privateSet: { $ne: true },
        $or: [
          { pp: { $gt: 0 } },
          { isCorrect: false, celerity: { $gt: 0.01 } }
        ]
      },
      { projection: { isCorrect: 1 } }
    ).sort({ recordedAt: -1 }).limit(ACCURACY_WINDOW - 1).toArray();
    accuracy = recentAccuracy([true, ...earlier.map(b => b.isCorrect === true)]);
  }
  newData.pp = ppReason
    ? 0
    : computePP({
      isCorrect,
      celerity: ppCelerity,
      accuracy,
      difficulty: tossup.set?.difficulty ?? tossup.difficulty,
      packetName: tossup.packet?.name || tossup.packetName
    });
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

  // Store the buzz position and the plain text it points into whenever the
  // reader reported one. The index is measured in readText, so the two always
  // line up when the profile marks the buzz later.
  if (typeof buzzpointIndex === 'number' && buzzpointIndex >= 0 && readText) {
    newData.buzzpointIndex = Math.min(buzzpointIndex, readText.length);
    newData.questionText = readText;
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
  return { ...result, pp: newData.pp, replay: !!newData.replay, ppReason: newData.ppReason ?? null };
}

export default recordTossupData;
