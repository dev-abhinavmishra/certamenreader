// Pure rules of a live team room (three teams at tables A/B/C, four seats
// each): lineups, who may buzz, answer, defer, chat or challenge, acting
// captains, starting, scoring with adjustments, rulings, the room log and the
// restart rule. Nothing here touches sockets, timers or MongoDB.
//
// Ids: inside a match document team ids keep their stored type (ObjectId in
// MongoDB) and roster ids are hex strings. Everything here compares ids with
// String(a) === String(b), and the room keeps team ids as strings in memory.

import { FORFEIT_KINDS, QUESTION_PHASES, joinWindow, normalizeSettings, toTime } from './logic.js';

export const TABLES = Object.freeze(['A', 'B', 'C']);
export const SEAT_COUNT = 4;
// The pause between one question (with its boni) and the next tossup.
export const ROOM_BETWEEN_MS = 5000;
// A room may be joined from this long before its round starts.
export const ROOM_OPENS_BEFORE_MS = 30 * 60 * 1000;
export const MAX_CHALLENGES_PER_TEAM = 5;
export const MAX_CHAT_LENGTH = 200;
export const MAX_REASON_LENGTH = 500;
export const MAX_NOTE_LENGTH = 500;
export const MAX_ADJUSTMENT_POINTS = 200;

// Violations of these kinds during a question lock the player out of it.
export const LOCKOUT_KINDS = FORFEIT_KINDS;

export const ROOM_PHASES = Object.freeze([
  'lobby', 'reading', 'buzz-window', 'answering', 'bonus-reading', 'bonus-answering',
  'between', 'challenge-window', 'challenge-review', 'paused', 'finished'
]);
export const ROOM_QUESTION_PHASES = QUESTION_PHASES;
export const TOSSUP_PHASES = Object.freeze(['reading', 'buzz-window', 'answering']);
export const BONUS_PHASES = Object.freeze(['bonus-reading', 'bonus-answering']);

const ROOM_SETTING_DEFAULTS = Object.freeze({ challengeSeconds: 90, challengeReviewSeconds: 180, revealAnswers: 0 });
const ROOM_SETTING_LIMITS = Object.freeze({ challengeSeconds: [15, 600], challengeReviewSeconds: [0, 1800], revealAnswers: [0, 1] });

export const sameId = (a, b) => a !== null && a !== undefined && b !== null && b !== undefined && String(a) === String(b);

/**
 * The tournament settings a room plays by: the shared ones, plus the team
 * settings (challenge timers and revealAnswers), each clamped or defaulted.
 * @param {object} [settings]
 */
export function roomSettings (settings) {
  const result = normalizeSettings(settings);
  for (const [key, fallback] of Object.entries(ROOM_SETTING_DEFAULTS)) {
    let value = settings?.[key];
    if (typeof value === 'boolean') value = value ? 1 : 0;
    const [min, max] = ROOM_SETTING_LIMITS[key];
    result[key] = typeof value === 'number' && Number.isFinite(value)
      ? Math.round(Math.min(max, Math.max(min, value)))
      : fallback;
  }
  return result;
}

// ---- lineups and tables ---------------------------------------------------------

/**
 * The lineup used when a team has none stored: its first four players by
 * sign-up order; the roster captain's seat if seated, else the lowest filled seat.
 * @param {object[]} members - [{ rosterId, role, captain, order }]
 */
export function defaultLineup (members) {
  const players = (members ?? [])
    .filter(m => m.role === 'player')
    .slice()
    .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0))
    .slice(0, SEAT_COUNT);
  const seats = Array(SEAT_COUNT).fill(null);
  players.forEach((m, i) => { seats[i] = String(m.rosterId); });
  const captainIndex = players.findIndex(m => m.captain === true);
  return { seats, captainSeat: captainIndex >= 0 ? captainIndex + 1 : firstFilledSeat(seats), auto: true };
}

function firstFilledSeat (seats) {
  const i = seats.findIndex(s => s !== null);
  return i >= 0 ? i + 1 : 1;
}

/**
 * A stored lineup checked against the roster: seats naming someone who is not
 * a player of this team (any more) are empty, and the captain seat is moved
 * to the lowest filled seat if it is empty. A missing lineup is the default.
 */
export function resolveLineup (lineup, members) {
  if (!lineup || !Array.isArray(lineup.seats)) return defaultLineup(members);
  const byId = new Map((members ?? []).map(m => [String(m.rosterId), m]));
  const seen = new Set();
  const seats = [];
  for (let i = 0; i < SEAT_COUNT; i++) {
    const id = lineup.seats[i];
    const member = id === null || id === undefined ? null : byId.get(String(id));
    if (member && member.role === 'player' && !seen.has(String(id))) {
      seen.add(String(id));
      seats.push(String(id));
    } else {
      seats.push(null);
    }
  }
  let captainSeat = Number(lineup.captainSeat);
  if (!Number.isInteger(captainSeat) || captainSeat < 1 || captainSeat > SEAT_COUNT || seats[captainSeat - 1] === null) {
    captainSeat = firstFilledSeat(seats);
  }
  return { seats, captainSeat, auto: lineup.auto === true };
}

/**
 * The room's tables: one per match team, with its resolved lineup and roster.
 * @param {object} match
 * @param {object[]} roster - getMatchRoster(match)
 * @returns {object[]} [{ table, teamId (string), name, division, seats: [rosterId|null x4], captainSeat, auto, members }]
 */
export function buildTables (match, roster) {
  return (match?.teams ?? []).slice(0, TABLES.length).map((team, i) => {
    const info = (roster ?? []).find(r => sameId(r.teamId, team.teamId)) ?? null;
    const members = (info?.members ?? []).map(m => ({ ...m, rosterId: String(m.rosterId) }));
    const lineup = resolveLineup(team.lineup, members);
    const table = TABLES.includes(team.table) ? team.table : TABLES[i];
    return {
      table,
      teamId: String(team.teamId),
      name: info?.name ?? `Table ${table}`,
      division: info?.division ?? '',
      seats: lineup.seats,
      captainSeat: lineup.captainSeat,
      auto: lineup.auto,
      members
    };
  });
}

export function memberById (tables, rosterId) {
  for (const t of tables) {
    const m = t.members.find(m => m.rosterId === String(rosterId));
    if (m) return { table: t, member: m };
  }
  return null;
}

/**
 * Who a signed-in user is in this match: a seated 'player' (that wins over
 * staff, so an organizer who is seated plays), 'staff', or a 'substitute' /
 * 'coach' of a team in the match. null for anyone else.
 * @returns {{ role, teamId, table, seat, rosterId, name } | null}
 */
export function classifyUser (tables, username, staff) {
  let spectator = null;
  if (username) {
    for (const t of tables) {
      for (const m of t.members) {
        if (!m.username || m.username !== username) continue;
        const seatIndex = t.seats.indexOf(m.rosterId);
        if (m.role === 'player' && seatIndex >= 0) {
          return { role: 'player', teamId: t.teamId, table: t.table, seat: seatIndex + 1, rosterId: m.rosterId, name: m.name };
        }
        spectator ??= { role: m.role === 'coach' ? 'coach' : 'substitute', teamId: t.teamId, table: t.table, seat: null, rosterId: m.rosterId, name: m.name };
      }
    }
  }
  if (staff) return { role: 'staff', teamId: null, table: null, seat: null, rosterId: null, name: null };
  return spectator;
}

// ---- eligibility ------------------------------------------------------------------
//
// `state` is the room's view of the moment:
// { phase, connected: Set<rosterId> (seated players with a socket),
//   lockedPlayers: Set<rosterId>, disqualified: Set<rosterId>, lockedTeams: Set<teamId>,
//   buzz: { rosterId } | null, bonusTeamId, answererSeat, prompted }
// `who` is a participant: { role, teamId, seat, rosterId }.

function playerOut (state, rosterId) {
  return state.lockedPlayers.has(rosterId) || state.disqualified.has(rosterId);
}

/** A seat that may answer or be deferred to: filled, connected, not locked out, not disqualified. */
export function seatEligible (table, seat, state) {
  const id = table?.seats?.[seat - 1];
  return Boolean(id) && state.connected.has(id) && !playerOut(state, id);
}

/** The captain seat if it is eligible, else the lowest eligible seat, else null. */
export function actingCaptainSeat (table, state) {
  if (!table) return null;
  if (seatEligible(table, table.captainSeat, state)) return table.captainSeat;
  for (let seat = 1; seat <= SEAT_COUNT; seat++) {
    if (seatEligible(table, seat, state)) return seat;
  }
  return null;
}

export function canBuzz (state, who) {
  return (state.phase === 'reading' || state.phase === 'buzz-window') &&
    who?.role === 'player' && Boolean(who.rosterId) &&
    state.connected.has(who.rosterId) && !playerOut(state, who.rosterId) &&
    !state.lockedTeams.has(who.teamId);
}

export function canAnswer (state, who) {
  if (who?.role !== 'player' || playerOut(state, who.rosterId)) return false;
  if (state.phase === 'answering') return sameId(state.buzz?.rosterId, who.rosterId);
  if (state.phase === 'bonus-answering') return who.teamId === state.bonusTeamId && state.answererSeat === who.seat;
  return false;
}

/** Only the acting captain, before any prompt, to an eligible teammate (or back to themself). */
export function canDefer (state, who, table, toSeat) {
  return BONUS_PHASES.includes(state.phase) && who?.role === 'player' &&
    who.teamId === state.bonusTeamId && table?.teamId === who.teamId &&
    !playerOut(state, who.rosterId) && !state.prompted &&
    actingCaptainSeat(table, state) === who.seat &&
    Number.isInteger(toSeat) && toSeat >= 1 && toSeat <= SEAT_COUNT &&
    seatEligible(table, toSeat, state);
}

export function canChat (state, who) {
  return BONUS_PHASES.includes(state.phase) && who?.role === 'player' &&
    who.teamId === state.bonusTeamId && !playerOut(state, who.rosterId);
}

/** Any roster member of a team in the room (seated, substitute or coach), during the window. */
export function canFileChallenge (state, who) {
  return state.phase === 'challenge-window' && ['player', 'substitute', 'coach'].includes(who?.role) && Boolean(who.teamId);
}

/** A team's acting captain or a coach of the team. */
export function canFinishChallenges (state, who, table) {
  if (state.phase !== 'challenge-window' || !who?.teamId) return false;
  if (who.role === 'coach') return true;
  return who.role === 'player' && actingCaptainSeat(table, state) === who.seat;
}

// ---- starting ------------------------------------------------------------------------

/**
 * Whether a lobby starts now: at startsAt once every team has a seated player
 * connected; after the join window as soon as any seated player is.
 * @param {object} round
 * @param {number} now
 * @param {number[]} seatedConnected - per team, how many seated players are connected
 */
export function shouldStart (round, now, seatedConnected) {
  const { opensAt, closesAt } = joinWindow(round);
  if (!Number.isFinite(opensAt) || now < opensAt || !seatedConnected.length) return false;
  if (seatedConnected.every(n => n > 0)) return true;
  return now >= closesAt && seatedConnected.some(n => n > 0);
}

/** When a scheduled room accepts its first connection (ms since the epoch; NaN without a start time). */
export function roomOpensAt (round) {
  return toTime(round?.startsAt) - ROOM_OPENS_BEFORE_MS;
}

// ---- scores ----------------------------------------------------------------------------

/**
 * Every team's total: tossup points to the winner, its boni (only while the
 * tossup stands as correct), plus every adjustment.
 * @returns {{ [teamId: string]: number }}
 */
export function computeMatchScores (match, settings) { // eslint-disable-line no-unused-vars
  const scores = {};
  for (const team of match?.teams ?? []) scores[String(team.teamId)] = 0;
  for (const q of match?.questions ?? []) {
    if (!q || q.result !== 'correct' || q.winner === null || q.winner === undefined) continue;
    const key = String(q.winner);
    let points = Number(q.points) || 0;
    for (const b of q.boni ?? []) points += Number(b?.points) || 0;
    scores[key] = (scores[key] ?? 0) + points;
  }
  for (const a of match?.adjustments ?? []) {
    const key = String(a.teamId);
    scores[key] = (scores[key] ?? 0) + (Number(a.points) || 0);
  }
  return scores;
}

/** Competition ranking: equal scores share a place (1, 1, 3). */
export function places (scores) {
  return scores.map(s => 1 + scores.filter(o => o > s).length);
}

function storedTeamId (match, teamId) {
  return (match?.teams ?? []).find(t => sameId(t.teamId, teamId))?.teamId;
}

function checkPoints (points) {
  return Number.isInteger(points) && Math.abs(points) <= MAX_ADJUSTMENT_POINTS;
}

/**
 * Adds a staff score adjustment. The match passed in is not changed.
 * @param {object} match
 * @param {{ teamId, points: number, reason: string, by: string, at: Date }} adjustment
 * @returns {{ error: string } | { adjustment, adjustments: object[], scores: object }}
 */
export function applyAdjustment (match, { teamId, points, reason, by, at }, settings) {
  const team = storedTeamId(match, teamId);
  if (team === undefined) return { error: 'That team is not in this match.' };
  if (!checkPoints(points) || points === 0) return { error: `Points must be a whole number between -${MAX_ADJUSTMENT_POINTS} and ${MAX_ADJUSTMENT_POINTS}, not 0.` };
  const adjustment = { teamId: team, points, reason: String(reason ?? ''), by, at };
  const adjustments = [...(match.adjustments ?? []), adjustment];
  return { adjustment, adjustments, scores: computeMatchScores({ ...match, adjustments }, settings) };
}

/**
 * Rules on a challenge: records the decision and note, and replaces any
 * adjustments an earlier ruling on it made with this ruling's. Unchanged input.
 * @param {object} match
 * @param {string} challengeId
 * @param {{ decision: 'accepted'|'rejected', note?: string, adjustments?: [{ teamId, points }], by: string, at: Date }} ruling
 * @returns {{ error: string } | { challenge, challenges: object[], adjustments: object[], scores: object }}
 */
export function applyRuling (match, challengeId, { decision, note, adjustments = [], by, at }, settings) {
  const challenges = (match.challenges ?? []).map(c => ({ ...c }));
  const challenge = challenges.find(c => c.id === challengeId);
  if (!challenge) return { error: 'Challenge not found.' };
  if (decision !== 'accepted' && decision !== 'rejected') return { error: 'The decision must be "accepted" or "rejected".' };
  if (!Array.isArray(adjustments)) return { error: 'Adjustments must be a list.' };
  const rulingAdjustments = [];
  for (const a of adjustments) {
    const team = storedTeamId(match, a?.teamId);
    if (team === undefined) return { error: 'That team is not in this match.' };
    if (!checkPoints(a.points)) return { error: `Points must be a whole number between -${MAX_ADJUSTMENT_POINTS} and ${MAX_ADJUSTMENT_POINTS}.` };
    rulingAdjustments.push({ teamId: team, points: a.points });
  }
  challenge.status = decision;
  challenge.ruling = { by, at, note: String(note ?? ''), adjustments: rulingAdjustments };
  const label = challenge.part === 'bonus'
    ? `Challenge: question ${challenge.questionNumber}, bonus ${Number(challenge.bonusIndex) + 1}`
    : `Challenge: question ${challenge.questionNumber}`;
  const kept = (match.adjustments ?? []).filter(a => a.challengeId !== challengeId);
  const added = rulingAdjustments
    .filter(a => a.points !== 0)
    .map(a => ({ teamId: a.teamId, points: a.points, reason: label, by, at, challengeId }));
  const allAdjustments = [...kept, ...added];
  return {
    challenge,
    challenges,
    adjustments: allAdjustments,
    scores: computeMatchScores({ ...match, adjustments: allAdjustments }, settings)
  };
}

// ---- violations --------------------------------------------------------------------------

export function playerViolationCount (match, rosterId) {
  return (match?.violations ?? []).filter(v => sameId(v.rosterId, rosterId) && v.counted !== false).length;
}

/** Counted violations that disqualify this player: maxViolations + their extra allowance. */
export function playerViolationLimit (settings, match, rosterId) {
  return roomSettings(settings).maxViolations + (Number(match?.extraViolations?.[String(rosterId)]) || 0);
}

// ---- challenges ----------------------------------------------------------------------------

export function teamChallengeCount (match, teamId) {
  return (match?.challenges ?? []).filter(c => sameId(c.by?.teamId, teamId)).length;
}

/**
 * Checks a challenge sent by a client against the questions played so far.
 * @returns {{ error: string } | { questionNumber, part, bonusIndex?, reason }}
 */
export function readChallenge (match, message, teamId) {
  if (teamChallengeCount(match, teamId) >= MAX_CHALLENGES_PER_TEAM) {
    return { error: `Your team has already filed ${MAX_CHALLENGES_PER_TEAM} challenges in this match.` };
  }
  const questionNumber = message?.questionNumber;
  const q = Number.isInteger(questionNumber) && questionNumber >= 1 ? match?.questions?.[questionNumber - 1] : null;
  if (!q?.result) return { error: 'That question has not been played.' };
  const part = message.part;
  if (part !== 'tossup' && part !== 'bonus') return { error: 'Say whether the challenge is about the tossup or a bonus.' };
  const result = { questionNumber, part };
  if (part === 'bonus') {
    const bonusIndex = message.bonusIndex;
    if (!Number.isInteger(bonusIndex) || bonusIndex < 0 || !q.boni?.[bonusIndex]?.result) {
      return { error: 'That bonus has not been played.' };
    }
    result.bonusIndex = bonusIndex;
  }
  // eslint-disable-next-line no-control-regex
  const reason = typeof message.reason === 'string' ? message.reason.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').trim() : '';
  if (!reason) return { error: 'Give a reason for the challenge.' };
  result.reason = reason.slice(0, MAX_REASON_LENGTH);
  return result;
}

// ---- log ----------------------------------------------------------------------------------

/**
 * Every resolved question so far, as the room shows it. Answerlines only when
 * revealAnswers is on and the questions are given, and only for parts already
 * over (a resolved tossup, a resolved bonus).
 * @param {object} match
 * @param {{ revealAnswers?: boolean|number, questions?: object[] }} options
 */
export function matchLog (match, { revealAnswers = false, questions } = {}) {
  const tableOf = id => (match?.teams ?? []).find(t => sameId(t.teamId, id))?.table ?? null;
  const reveal = Boolean(revealAnswers) && Array.isArray(questions);
  const log = [];
  (match?.questions ?? []).forEach((q, i) => {
    if (!q?.result) return;
    const winnerTable = q.result === 'correct' ? tableOf(q.winner) : null;
    const entry = {
      questionNumber: i + 1,
      outcome: q.result === 'correct' ? 'correct' : 'dead',
      table: winnerTable,
      buzzes: (q.buzzes ?? []).map(b => {
        const buzz = { table: b.table ?? tableOf(b.teamId), seat: b.seat ?? null, name: b.name ?? null, text: b.givenAnswer ?? '', result: b.result };
        if (b.void) buzz.void = true;
        return buzz;
      }),
      boni: []
    };
    (q.boni ?? []).forEach((b, bonusIndex) => {
      if (!b?.result) return;
      const bonus = { bonusIndex, table: winnerTable, seat: b.seat ?? null, name: b.name ?? null, text: b.givenAnswer ?? '', result: b.result };
      if (reveal && questions[i]?.boni?.[bonusIndex]) bonus.answer = questions[i].boni[bonusIndex].answer;
      entry.boni.push(bonus);
    });
    if (q.interrupted) entry.interrupted = true;
    if (reveal && questions[i]) entry.answer = questions[i].answer;
    log.push(entry);
  });
  return log;
}

// ---- restart -------------------------------------------------------------------------------

/**
 * The restart rule: a room rebuilt from its match document records a tossup
 * that was started but not resolved as dead (interrupted), and the unplayed
 * boni of a tossup already won as incorrect (interrupted; the tossup keeps its
 * points). Returns what to save, or null when nothing was in flight.
 * @returns {{ index: number, question: object, currentIndex: number } | null}
 */
export function interruptUnfinished (match) {
  const index = Number(match?.currentIndex) || 0;
  const q = match?.questions?.[index];
  if (!q?.started) return null;
  const question = { ...q, buzzes: (q.buzzes ?? []).slice(), boni: (q.boni ?? []).slice() };
  if (!question.result) {
    Object.assign(question, { result: 'dead', winner: null, points: 0, boni: [], interrupted: true });
  } else if (question.result === 'correct') {
    const total = Number(question.bonusCount) || 0;
    for (let i = 0; i < total; i++) {
      if (question.boni[i]?.result) continue;
      question.boni[i] = { result: 'incorrect', givenAnswer: '', seat: null, rosterId: null, name: null, points: 0, interrupted: true };
      question.interrupted = true;
    }
  }
  return { index, question, currentIndex: index + 1 };
}

/** Whether the challenge window is still owed before the question at nextIndex. */
export function challengeWindowDue (match, questionCount, nextIndex) {
  return questionCount >= 2 && nextIndex === questionCount - 1 && match?.challengeWindowDone !== true;
}
