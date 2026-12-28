// Activity for a linked player: the same totals as /stats, plus difficulty
// counts, starred questions, recent misses and recent sessions. Everything is
// read from the linked player's own rows and records. The app has no practice
// session collection, so solo/room practice sessions are built from tossup-data
// rows; stored tournament attempts and team tournament matches are included
// as tournament sessions.
import {
  tossupData, tossupStars, bonusStars
} from './collections.js';
import { buildPlayerLinkStats } from './player-links.js';
import { tossups, bonuses } from '../sciencebowlreader/collections.js';
import {
  tournaments, tournamentAttempts, tournamentMatches, tournamentRoster
} from '../tournaments/collections.js';
import { getBuiltInTossupById, getBuiltInBonusById } from '../../server/nsb-packets.js';
import { roundLabel } from '../../client/utilities/rounds.js';
import { LEVELS, levelLabel } from '../../client/utilities/levels.js';
import { plainText } from '../../lib/pp-rules.js';

export const ACTIVITY_CAPS = {
  tossupStars: 200,
  bonusStars: 200,
  misses: 100,
  sessions: 30
};

// "Under about 300 KB": stop trimming once the JSON is at or below 300 KiB.
export const ACTIVITY_MAX_BYTES = 300 * 1024;
// A gap of more than 30 minutes (or a change between solo and room) starts a
// new practice session.
export const PRACTICE_SESSION_GAP_MS = 30 * 60 * 1000;
const TEXT_TRIM_STEPS = [280, 80, 20, 0];
const TOURNAMENT_ANSWERED_RESULTS = new Set(['correct', 'incorrect', 'no-buzz']);

function isoTimestamp (value) {
  const ms = timeOf(value);
  return ms === null ? null : new Date(ms).toISOString();
}

// Date, ObjectId, 24-hex ObjectId string, ISO string, or Date-like value.
function timeOf (value) {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.getTime() : null;
  }
  if (typeof value?.getTimestamp === 'function') {
    const date = value.getTimestamp();
    return date instanceof Date && Number.isFinite(date.getTime()) ? date.getTime() : null;
  }
  const text = String(value);
  if (/^[0-9a-f]{24}$/i.test(text)) {
    const seconds = parseInt(text.slice(0, 8), 16);
    return Number.isFinite(seconds) ? seconds * 1000 : null;
  }
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function nonEmpty (value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text || null;
}

function cleanText (value) {
  const text = nonEmpty(plainText(value));
  return text;
}

function numberOrZero (value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function difficultyNumber (value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) return Number(value.trim());
  return null;
}

function nonNegativeInteger (value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return Math.floor(value);
  return null;
}

function roundToHundredths (value) {
  return Math.round(value * 100) / 100;
}

function roundForPacketName (packetName) {
  const name = nonEmpty(packetName);
  return name ? roundLabel({ name }) : null;
}

function roundForQuestion (question) {
  if (!question) return null;
  const packet = question.packet;
  if (packet && (nonEmpty(packet.name) || packet.number)) {
    const label = roundLabel(packet);
    if (label !== 'Packet' || packet.number) return label;
  }
  return roundForPacketName(question.packetName);
}

function setNameForQuestion (question) {
  return nonEmpty(question?.set?.name) ?? nonEmpty(question?.setName);
}

function tossupText (question) {
  if (!question) return { questionText: null, answerText: null };
  return {
    questionText: nonEmpty(question.question_sanitized) ?? cleanText(question.question),
    answerText: nonEmpty(question.answer_sanitized) ?? cleanText(question.answer)
  };
}

function bonusText (bonus) {
  if (!bonus) return { questionText: null, answerText: null };
  const rawParts = Array.isArray(bonus.parts_sanitized) && bonus.parts_sanitized.length
    ? bonus.parts_sanitized
    : bonus.parts;
  const rawAnswers = Array.isArray(bonus.answers_sanitized) && bonus.answers_sanitized.length
    ? bonus.answers_sanitized
    : bonus.answers;
  const parts = Array.isArray(rawParts) ? rawParts.map(cleanText) : [];
  const answers = Array.isArray(rawAnswers) ? rawAnswers.map(cleanText) : [];
  const leadin = cleanText(bonus.leadin_sanitized) ?? cleanText(bonus.leadin);
  const questionBody = parts
    .map((part, index) => (part ? `(${index + 1}) ${part}` : null))
    .filter(Boolean)
    .join(' ');
  const questionText = [leadin, questionBody].filter(Boolean).join(' ') || null;
  const answerText = answers
    .map((answer, index) => (answer ? `(${index + 1}) ${answer}` : null))
    .filter(Boolean)
    .join(' ') || null;
  return { questionText, answerText };
}

async function findTossupMap (ids) {
  const wanted = ids.filter(id => id !== null && id !== undefined);
  const map = new Map();
  if (wanted.length) {
    const docs = await tossups.find(
      { _id: { $in: wanted } },
      {
        projection: {
          _id: 1,
          question: 1,
          question_sanitized: 1,
          answer: 1,
          answer_sanitized: 1,
          category: 1,
          difficulty: 1,
          set: 1,
          packet: 1,
          packetName: 1,
          setName: 1
        }
      }
    ).toArray();
    for (const doc of docs) map.set(String(doc._id), doc);
  }
  for (const id of wanted) {
    const key = String(id);
    if (map.has(key)) continue;
    const builtIn = getBuiltInTossupById(key);
    if (builtIn) map.set(key, builtIn);
  }
  return map;
}

async function findBonusMap (ids) {
  const wanted = ids.filter(id => id !== null && id !== undefined);
  const map = new Map();
  if (wanted.length) {
    const docs = await bonuses.find(
      { _id: { $in: wanted } },
      {
        projection: {
          _id: 1,
          leadin: 1,
          leadin_sanitized: 1,
          parts: 1,
          parts_sanitized: 1,
          answers: 1,
          answers_sanitized: 1,
          category: 1,
          set: 1,
          packet: 1,
          setName: 1
        }
      }
    ).toArray();
    for (const doc of docs) map.set(String(doc._id), doc);
  }
  for (const id of wanted) {
    const key = String(id);
    if (map.has(key)) continue;
    const builtIn = getBuiltInBonusById(key);
    if (builtIn) map.set(key, builtIn);
  }
  return map;
}

async function findTournamentMap (ids) {
  const wanted = ids.filter(id => id !== null && id !== undefined);
  const map = new Map();
  if (!wanted.length) return map;
  const docs = await tournaments.find(
    { _id: { $in: wanted } },
    { projection: { _id: 1, name: 1, rounds: 1 } }
  ).toArray();
  for (const doc of docs) map.set(String(doc._id), doc);
  return map;
}

function roundForTournament (tournament, roundId) {
  if (!tournament || !Array.isArray(tournament.rounds)) return null;
  return tournament.rounds.find(round => String(round?.id) === String(roundId)) ?? null;
}

function newestFirst (a, b) {
  return (timeOf(b) ?? 0) - (timeOf(a) ?? 0);
}

async function getPlayerStars (user) {
  const [tossupStarRows, bonusStarRows] = await Promise.all([
    tossupStars.find({ user_id: user._id }).toArray(),
    bonusStars.find({ user_id: user._id }).toArray()
  ]);

  const tossupRows = tossupStarRows
    .sort((a, b) => newestFirst(a._id, b._id))
    .slice(0, ACTIVITY_CAPS.tossupStars);
  const bonusRows = bonusStarRows
    .sort((a, b) => newestFirst(a._id, b._id))
    .slice(0, ACTIVITY_CAPS.bonusStars);

  const [tossupMap, bonusMap] = await Promise.all([
    findTossupMap(tossupRows.map(star => star.tossup_id)),
    findBonusMap(bonusRows.map(star => star.bonus_id))
  ]);

  const tossupItems = [];
  for (const star of tossupRows) {
    const id = star.tossup_id != null ? String(star.tossup_id) : null;
    const question = id ? tossupMap.get(id) : null;
    // Removed questions are skipped, like the app's own stars list.
    if (!question) continue;
    const text = tossupText(question);
    tossupItems.push({
      id,
      questionText: text.questionText,
      answerText: text.answerText,
      category: nonEmpty(question.category),
      setName: setNameForQuestion(question),
      round: roundForQuestion(question),
      starredAt: isoTimestamp(star._id)
    });
  }

  const bonusItems = [];
  for (const star of bonusRows) {
    const id = star.bonus_id != null ? String(star.bonus_id) : null;
    const question = id ? bonusMap.get(id) : null;
    if (!question) continue;
    const text = bonusText(question);
    bonusItems.push({
      id,
      questionText: text.questionText,
      answerText: text.answerText,
      category: nonEmpty(question.category),
      setName: setNameForQuestion(question),
      round: roundForQuestion(question),
      starredAt: isoTimestamp(star._id)
    });
  }

  return { tossups: tossupItems, bonuses: bonusItems };
}

async function getMisses (rows) {
  const missRows = rows
    .filter(row => row && row.isCorrect === false)
    .sort((a, b) => newestFirst(a.recordedAt ?? a._id, b.recordedAt ?? b._id))
    .slice(0, ACTIVITY_CAPS.misses);
  const questionMap = await findTossupMap(missRows.map(row => row.tossup_id));

  return missRows.map(row => {
    const id = row.tossup_id != null ? String(row.tossup_id) : null;
    const question = id ? questionMap.get(id) : null;
    const hydrated = tossupText(question);
    const multiplayer = row.multiplayer === true;
    const rawDifficulty = [row.difficulty, question?.difficulty, question?.set?.difficulty]
      .find(value => value !== undefined && value !== null && value !== '');
    const difficulty = difficultyNumber(rawDifficulty);
    const packetName = nonEmpty(row.packetName) ??
      nonEmpty(question?.packet?.name) ?? nonEmpty(question?.packetName);
    return {
      id,
      questionText: hydrated.questionText ?? cleanText(row.questionText),
      answerText: hydrated.answerText ?? cleanText(row.answerText),
      givenAnswer: nonEmpty(row.givenAnswer),
      category: nonEmpty(row.category) ?? nonEmpty(question?.category),
      setName: nonEmpty(row.setName) ?? setNameForQuestion(question),
      packetName,
      round: roundForQuestion(question) ?? roundForPacketName(packetName),
      difficulty,
      difficultyLabel: rawDifficulty === undefined ? null : nonEmpty(levelLabel(rawDifficulty)),
      buzzpointIndex: nonNegativeInteger(row.buzzpointIndex),
      answeredAt: isoTimestamp(row.recordedAt ?? row._id),
      multiplayer,
      mode: multiplayer ? 'room' : 'solo'
    };
  });
}

function practiceSessions (rows) {
  const ordered = rows
    .map(row => ({ row, when: timeOf(row.recordedAt ?? row._id) ?? 0 }))
    .sort((a, b) => a.when - b.when);
  const groups = [];
  let current = null;
  for (const item of ordered) {
    const mode = item.row.multiplayer === true ? 'room' : 'solo';
    if (!current || current.mode !== mode || item.when - current.lastWhen > PRACTICE_SESSION_GAP_MS) {
      current = { mode, rows: [], firstWhen: item.when, lastWhen: item.when };
      groups.push(current);
    }
    current.rows.push(item.row);
    current.lastWhen = item.when;
  }

  return groups.map(group => {
    const sessionRows = group.rows;
    const sets = new Set(sessionRows.map(row => nonEmpty(row.setName)).filter(Boolean));
    const rounds = new Set(sessionRows.map(row => roundForPacketName(row.packetName)).filter(Boolean));
    const ppGained = roundToHundredths(sessionRows.reduce(
      (sum, row) => sum + (Number.isFinite(row.pp) ? row.pp : 0), 0
    ));
    const score = roundToHundredths(sessionRows.reduce(
      (sum, row) => sum + (Number.isFinite(row.pointValue) ? row.pointValue : 0), 0
    ));
    const startedAt = group.firstWhen ? new Date(group.firstWhen).toISOString() : null;
    const endedAt = group.lastWhen ? new Date(group.lastWhen).toISOString() : null;
    return {
      mode: group.mode,
      format: null,
      startedAt,
      endedAt,
      questionsAnswered: sessionRows.length,
      correct: sessionRows.filter(row => row.isCorrect === true).length,
      ppGained,
      score,
      setName: sets.size === 1 ? [...sets][0] : null,
      round: rounds.size === 1 ? [...rounds][0] : null,
      roundId: null,
      tournamentName: null,
      status: null
    };
  });
}

async function tournamentAttemptSessions (user) {
  const attempts = await tournamentAttempts.find({ username: user.username }).toArray();
  if (!attempts.length) return [];
  const tournamentMap = await findTournamentMap(attempts.map(attempt => attempt.tournamentId));
  return attempts.map(attempt => {
    const tournament = tournamentMap.get(String(attempt.tournamentId));
    const round = roundForTournament(tournament, attempt.roundId);
    let questionsAnswered = 0;
    let correct = 0;
    for (const question of Array.isArray(attempt.questions) ? attempt.questions : []) {
      if (!question || typeof question !== 'object') continue;
      if (TOURNAMENT_ANSWERED_RESULTS.has(question.result)) questionsAnswered++;
      if (question.result === 'correct') correct++;
    }
    return {
      mode: 'tournament',
      format: 'individual',
      startedAt: isoTimestamp(attempt.startedAt),
      endedAt: isoTimestamp(attempt.finishedAt),
      questionsAnswered,
      correct,
      ppGained: 0,
      score: numberOrZero(attempt.score),
      setName: nonEmpty(round?.setName),
      round: nonEmpty(round?.name),
      roundId: attempt.roundId ?? null,
      tournamentName: nonEmpty(tournament?.name),
      status: attempt.status ?? null
    };
  });
}

async function teamTournamentSessions (user) {
  const rosterRows = await tournamentRoster.find({ username: user.username }).toArray();
  if (!rosterRows.length) return [];
  const tournamentIds = [...new Map(
    rosterRows.map(row => [String(row.tournamentId), row.tournamentId])
  ).values()].filter(id => id !== null && id !== undefined);
  if (!tournamentIds.length) return [];

  const [matches, tournamentMap] = await Promise.all([
    tournamentMatches.find(
      { tournamentId: { $in: tournamentIds } },
      {
        projection: {
          _id: 1,
          tournamentId: 1,
          roundId: 1,
          teams: 1,
          status: 1,
          startedAt: 1,
          finishedAt: 1,
          questions: 1
        }
      }
    ).toArray(),
    findTournamentMap(tournamentIds)
  ]);

  const sessions = [];
  for (const match of matches) {
    // Scheduled matches have no startedAt and are not sessions yet.
    if (!match || !match.startedAt) continue;
    const participatingTeams = new Set((match.teams ?? []).map(team => String(team?.teamId)));
    const ownRows = rosterRows.filter(row =>
      String(row.tournamentId) === String(match.tournamentId) &&
      participatingTeams.has(String(row.teamId))
    );
    const ownRosterIds = new Set(ownRows.map(row => String(row._id)));
    if (!ownRosterIds.size) continue;

    const tournament = tournamentMap.get(String(match.tournamentId));
    const round = roundForTournament(tournament, match.roundId);
    let questionsAnswered = 0;
    let correct = 0;
    let score = 0;
    for (const question of Array.isArray(match.questions) ? match.questions : []) {
      if (!question || typeof question !== 'object') continue;
      for (const buzz of Array.isArray(question.buzzes) ? question.buzzes : []) {
        if (!buzz || buzz.void === true || !ownRosterIds.has(String(buzz.rosterId))) continue;
        if (buzz.result !== 'correct' && buzz.result !== 'incorrect') continue;
        questionsAnswered++;
        if (buzz.result === 'correct') {
          correct++;
          score += numberOrZero(question.points);
        }
      }
      for (const bonus of Array.isArray(question.boni) ? question.boni : []) {
        if (!bonus || !ownRosterIds.has(String(bonus.rosterId))) continue;
        score += numberOrZero(bonus.points);
      }
    }
    sessions.push({
      mode: 'tournament',
      format: 'team',
      startedAt: isoTimestamp(match.startedAt),
      endedAt: isoTimestamp(match.finishedAt),
      questionsAnswered,
      correct,
      ppGained: 0,
      score: roundToHundredths(score),
      setName: nonEmpty(round?.setName),
      round: nonEmpty(round?.name),
      roundId: match.roundId ?? null,
      tournamentName: nonEmpty(tournament?.name),
      status: match.status ?? null
    });
  }
  return sessions;
}

async function getSessions (user, rows) {
  const [practice, individual, team] = await Promise.all([
    Promise.resolve(practiceSessions(rows)),
    tournamentAttemptSessions(user),
    teamTournamentSessions(user)
  ]);
  return [...practice, ...individual, ...team]
    .sort((a, b) => newestFirst(a.startedAt, b.startedAt))
    .slice(0, ACTIVITY_CAPS.sessions);
}

function buildByDifficulty (rows) {
  const byDifficulty = {};
  for (const level of LEVELS) {
    byDifficulty[level.label] = { answered: 0, correct: 0 };
  }
  for (const row of rows) {
    const label = levelLabel(row?.difficulty);
    if (!Object.prototype.hasOwnProperty.call(byDifficulty, label)) continue;
    byDifficulty[label].answered++;
    if (row.isCorrect === true) byDifficulty[label].correct++;
  }
  return byDifficulty;
}

function truncateText (text, limit) {
  if (typeof text !== 'string' || text.length <= limit) return text;
  if (limit <= 0) return '';
  return text.slice(0, limit).trimEnd() + '…';
}

// Trim question/answer text on the oldest items until the JSON fits. Only the
// text fields change; every id, date, count and session stays as-is.
function shortenOlderText (payload) {
  let size = Buffer.byteLength(JSON.stringify(payload), 'utf8');
  if (size <= ACTIVITY_MAX_BYTES) return false;

  const items = [
    ...payload.stars.tossups.map(item => ({ item, when: timeOf(item.starredAt) ?? 0 })),
    ...payload.stars.bonuses.map(item => ({ item, when: timeOf(item.starredAt) ?? 0 })),
    ...payload.misses.map(item => ({ item, when: timeOf(item.answeredAt) ?? 0 }))
  ].sort((a, b) => a.when - b.when);

  let shortened = false;
  for (const limit of TEXT_TRIM_STEPS) {
    for (const { item } of items) {
      for (const field of ['questionText', 'answerText']) {
        const oldText = item[field];
        const newText = truncateText(oldText, limit);
        if (newText === oldText) continue;
        size -= Buffer.byteLength(JSON.stringify(oldText), 'utf8') -
          Buffer.byteLength(JSON.stringify(newText), 'utf8');
        item[field] = newText;
        shortened = true;
      }
      if (size <= ACTIVITY_MAX_BYTES) return shortened;
    }
  }
  return shortened;
}

/**
 * Full activity payload for a linked player: stats plus byDifficulty, stars,
 * misses, sessions and textShortened. Only the linked player's own records
 * are read; the token hash, email and other players' rows never enter it.
 */
export async function getPlayerLinkActivity (user) {
  const rows = await tossupData.find({ user_id: user._id }).toArray();
  const stats = buildPlayerLinkStats(user, rows);
  const [stars, misses, sessions] = await Promise.all([
    getPlayerStars(user),
    getMisses(rows),
    getSessions(user, rows)
  ]);
  const payload = {
    username: stats.username,
    displayName: stats.displayName,
    pp: stats.pp,
    categoryPp: stats.categoryPp,
    questionsAnswered: stats.questionsAnswered,
    correct: stats.correct,
    accuracy: stats.accuracy,
    lastPlayedAt: stats.lastPlayedAt,
    lastSeenAt: stats.lastSeenAt,
    activeMode: stats.activeMode,
    byDifficulty: buildByDifficulty(rows),
    stars,
    misses,
    sessions,
    textShortened: false
  };
  payload.textShortened = shortenOlderText(payload);
  return payload;
}
