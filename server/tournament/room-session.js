// One live team room: up to three teams at tables A/B/C, everyone hearing the
// same question at the same moment, run entirely on the server.
//
// The room holds the round's questions (full text and answerlines) in memory
// and releases them one word at a time to every socket in the room. Grading,
// timers, lock-outs and scores are all here; clients only send intents. The
// clock never waits for anyone: a dropped socket just lets timers run out.
//
// Everything outside is injected (store, clock, grader, logger), so this file
// has no MongoDB or network dependency and is driven by tests with fakes.
// Never log question text, answerlines, typed answers or chat from here.

import crypto from 'crypto';

import {
  HEARTBEAT_TIMEOUT_MS, MAX_ANSWER_LENGTH, MAX_VIOLATION_DETAIL_LENGTH, QUESTION_PHASES,
  VIOLATION_DEBOUNCE_MS, VIOLATION_KINDS, joinWindow, wordDelayMs
} from './logic.js';
import {
  BONUS_PHASES, LOCKOUT_KINDS, MAX_CHAT_LENGTH, ROOM_BETWEEN_MS,
  actingCaptainSeat, applyAdjustment, applyRuling, buildTables, canAnswer, canBuzz, canChat, canDefer,
  canFileChallenge, canFinishChallenges, challengeWindowDue, classifyUser, computeMatchScores,
  interruptUnfinished, matchLog, memberById, places, playerViolationCount, playerViolationLimit,
  readChallenge, roomSettings, sameId, seatEligible, shouldStart
} from './room-logic.js';
import { ANSWER_GRACE_MS, defaultGrade, realClock } from './session.js';

const OPEN = 1; // WebSocket.OPEN
const HEARTBEAT_CHECK_MS = 2000;
// A finished room stays up while people look at the results, but not forever.
const FINISHED_LINGER_MS = 2 * 60 * 60 * 1000;

export class RoomError extends Error {}

/** A match document with every list the room appends to. */
function normalizeMatch (match) {
  return {
    ...match,
    teams: (match.teams ?? []).map(t => ({ ...t })),
    questions: Array.isArray(match.questions) ? match.questions.slice() : [],
    adjustments: Array.isArray(match.adjustments) ? match.adjustments.slice() : [],
    challenges: Array.isArray(match.challenges) ? match.challenges.slice() : [],
    violations: Array.isArray(match.violations) ? match.violations.slice() : [],
    disqualified: Array.isArray(match.disqualified) ? match.disqualified.map(String) : [],
    extraViolations: { ...(match.extraViolations ?? {}) },
    currentIndex: Number(match.currentIndex) || 0
  };
}

export class RoomSession {
  /**
   * @param {object} options
   * @param {object} options.match - the match document
   * @param {object} options.tournament - the tournament document
   * @param {object} options.store - { getTournament, getMatch, getMatchRoster, updateMatch, loadRoundQuestions }
   * @param {object} [options.clock]
   * @param {Function} [options.grade] - (question, givenAnswer) => { directive, directedPrompt }
   * @param {Function} [options.onEnd] - called once when the room is discarded
   * @param {Function} [options.onActivity] - called with (username, mode) on play actions
   * @param {Function} [options.log] - error logger
   * @param {number|null} [options.heartbeatMs] - silence that counts as a violation; null turns the check off
   */
  constructor ({ match, tournament, store, clock = realClock, grade = defaultGrade, onEnd = () => {}, onActivity = () => {}, log = console.error, heartbeatMs = HEARTBEAT_TIMEOUT_MS }) {
    this.matchId = String(match._id);
    this.matchDbId = match._id;
    this.tournamentId = tournament._id;
    this.roundId = match.roundId;
    this.tournament = tournament;
    this.round = (tournament.rounds ?? []).find(r => r.id === match.roundId) ?? null;
    this.match = normalizeMatch(match);
    this.store = store;
    this.clock = clock;
    this.grade = grade;
    this.onEnd = onEnd;
    this.onActivity = onActivity;
    this.log = log;
    this.heartbeatMs = heartbeatMs;
    this.settings = roomSettings(tournament.settings);

    this.phase = 'lobby';
    this.tables = [];
    this.questions = [];
    this.clients = new Map(); // username -> { ws, username, staff, role, name, teamId, table, seat, rosterId, lastSeen }
    this.destroyed = false;
    this.loading = false;
    this.starting = false;

    this.index = 0; // question in play (0-based)
    this.bonusIndex = null;
    this.words = [];
    this.wordIndex = 0; // words read so far
    this.nextWordAt = 0;
    this.buzz = null; // { teamId, table, seat, rosterId, name } while someone answers a tossup
    this.buzzWordIndex = null;
    this.readingFinished = false;
    this.prompted = false;
    this.promptAnswer = null;
    this.directedPrompt = null;
    this.lockedTeams = new Set(); // teams out on this tossup
    this.lockedPlayers = new Set(); // players out for the rest of this question
    this.bonusTeamId = null;
    this.answererSeat = null;
    this.chat = [];
    this.doneTeams = new Set();
    this.pauseRequested = false;
    this.lastCountedViolationAt = new Map(); // rosterId -> time

    this.deadline = null;
    this.timer = null;
    this.generation = 0;
    this.lobbyTimer = null;
    this.heartbeatTimer = null;
    this.lingerTimer = null;
    this.writes = Promise.resolve();
  }

  // ---- loading ------------------------------------------------------------------

  /**
   * Reads the roster and the round's questions, then puts the room where its
   * match document says: lobby, running again after a restart, or finished.
   * Throws RoomError with a message for the player when the room cannot open.
   */
  async load () {
    this.loading = true;
    try {
      if (!this.round) throw new RoomError('This room does not exist.');
      const [roster, questions] = await Promise.all([
        this.store.getMatchRoster(this.match),
        this.store.loadRoundQuestions(this.round)
      ]);
      this.tables = buildTables(this.match, roster);
      this.questions = Array.isArray(questions) ? questions : [];
      if (this.match.status === 'finished') {
        this.phase = 'finished';
        return;
      }
      if (!this.questions.length) throw new RoomError('This round has no questions.');
      if (this.match.status === 'live') {
        this.restart();
        return;
      }
      this.phase = 'lobby';
      this.scheduleLobbyChecks();
    } finally {
      this.loading = false;
    }
  }

  /** Carries on a live match that has no room (after a server restart). */
  restart () {
    const fix = interruptUnfinished(this.match);
    if (fix) {
      this.match.questions[fix.index] = fix.question;
      this.match.currentIndex = fix.currentIndex;
      this.match.scores = computeMatchScores(this.match, this.settings);
      this.persist({ [`questions.${fix.index}`]: fix.question, currentIndex: fix.currentIndex, scores: this.match.scores });
    }
    this.index = Math.max(0, this.match.currentIndex - 1);
    this.startHeartbeat();
    this.afterQuestion();
  }

  // ---- sockets ------------------------------------------------------------------

  sendTo (ws, message) {
    if (!ws || ws.readyState !== OPEN) return;
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // the close handler will detach it
    }
  }

  broadcast (message, filter = () => true) {
    const json = JSON.stringify(message);
    for (const client of this.clients.values()) {
      if (!filter(client) || client.ws.readyState !== OPEN) continue;
      try { client.ws.send(json); } catch {}
    }
  }

  clientFor (ws) {
    for (const client of this.clients.values()) {
      if (client.ws === ws) return client;
    }
    return null;
  }

  /**
   * Adds a socket for a signed-in user, replacing their other connection to
   * this room. Re-reads the roster once if the user is not found in it (they
   * may have just been linked to their roster row).
   * @param {object} ws
   * @param {{ username: string, staff: boolean, name?: string }} identity
   * @returns {Promise<boolean>} whether they joined
   */
  async join (ws, { username, staff = false, name = null }) {
    if (this.destroyed) return false;
    let who = classifyUser(this.tables, username, staff);
    if (!who) {
      await this.refreshRoster().catch(err => this.log('[TOURNAMENT] could not read a match roster:', err?.code ?? '', err?.message ?? err));
      who = classifyUser(this.tables, username, staff);
    }
    if (this.destroyed || ws.readyState !== OPEN) return false;
    if (!who) {
      this.sendTo(ws, { type: 'error', error: 'You are not in this match.', fatal: true });
      try { ws.close(); } catch {}
      return false;
    }
    const old = this.clients.get(username);
    const client = { ws, username, staff, staffName: name, ...who, name: who.name ?? name ?? 'Staff', lastSeen: this.clock.now() };
    this.clients.set(username, client);
    if (old && old.ws !== ws) {
      this.sendTo(old.ws, { type: 'replaced' });
      try { old.ws.close(4000, 'replaced'); } catch {}
    }
    if (BONUS_PHASES.includes(this.phase) && this.answererSeat === null) this.refreshAnswerer();
    this.sendTo(ws, this.roomMessage(client));
    this.replay(client);
    this.broadcastRoom(c => c !== client);
    if (this.phase === 'lobby') this.checkStart();
    return true;
  }

  leave (ws) {
    const client = this.clientFor(ws);
    if (!client) return;
    this.clients.delete(client.username);
    if (this.destroyed) return;
    if ((this.phase === 'lobby' || this.phase === 'finished') && this.clients.size === 0) {
      this.destroy();
      return;
    }
    this.refreshAnswerer();
    this.broadcastRoom();
    if (this.phase === 'challenge-window') this.checkChallengesDone();
  }

  /** Ends the room for good: tells everyone why and closes their sockets. */
  kill (reason) {
    const clients = [...this.clients.values()];
    this.clients.clear();
    for (const client of clients) {
      this.sendTo(client.ws, { type: 'error', error: reason, fatal: true });
      try { client.ws.close(); } catch {}
    }
    this.destroy();
  }

  destroy () {
    if (this.destroyed) return;
    this.destroyed = true;
    this.stopTimer();
    this.clock.clearTimeout(this.lobbyTimer);
    this.clock.clearTimeout(this.heartbeatTimer);
    this.clock.clearTimeout(this.lingerTimer);
    this.lobbyTimer = this.heartbeatTimer = this.lingerTimer = null;
    this.onEnd(this);
  }

  /** Re-reads names and account links of the roster. Seats only change in the lobby. */
  async refreshRoster () {
    const roster = await this.store.getMatchRoster(this.match);
    if (this.destroyed) return;
    this.tables = buildTables(this.match, roster);
    this.refreshClients();
  }

  /**
   * After a lineup or roster change: re-reads the match, tournament and
   * roster while in the lobby, re-seats everyone and re-sends `room`.
   */
  async reloadLineups () {
    try {
      await this.reloadLobby();
    } catch (err) {
      this.log('[TOURNAMENT] could not reload a room\'s lineups:', err?.code ?? '', err?.message ?? err);
    }
  }

  async reloadLobby () {
    if (this.destroyed || this.phase !== 'lobby') return;
    const [match, tournament] = await Promise.all([
      this.store.getMatch(this.matchDbId),
      this.store.getTournament(this.tournamentId)
    ]);
    if (this.destroyed || this.phase !== 'lobby' || this.starting) return;
    if (!match || !tournament) return this.kill('This match was removed.');
    if (match.status !== 'scheduled') return;
    const round = (tournament.rounds ?? []).find(r => r.id === match.roundId);
    if (!round) return this.kill('This round was removed.');
    const roster = await this.store.getMatchRoster(match);
    if (this.destroyed || this.phase !== 'lobby' || this.starting) return;
    this.tournament = tournament;
    this.round = round;
    this.settings = roomSettings(tournament.settings);
    this.match = normalizeMatch(match);
    this.tables = buildTables(this.match, roster);
    this.refreshClients();
    this.broadcastRoom();
    this.scheduleLobbyChecks();
    this.checkStart();
  }

  /** Re-classifies every connected user; anyone no longer in the match is sent away. */
  refreshClients () {
    for (const client of [...this.clients.values()]) {
      const who = classifyUser(this.tables, client.username, client.staff);
      if (!who) {
        this.clients.delete(client.username);
        this.sendTo(client.ws, { type: 'error', error: 'You are no longer in this match.', fatal: true });
        try { client.ws.close(); } catch {}
        continue;
      }
      Object.assign(client, who, { name: who.name ?? client.staffName ?? 'Staff' });
    }
  }

  // ---- state ----------------------------------------------------------------------

  tableOf (teamId) {
    return this.tables.find(t => t.teamId === String(teamId)) ?? null;
  }

  teamValue (teamId) {
    return this.match.teams.find(t => sameId(t.teamId, teamId))?.teamId ?? teamId;
  }

  connectedSeated () {
    const ids = new Set();
    for (const client of this.clients.values()) {
      if (client.role === 'player' && client.ws.readyState === OPEN) ids.add(client.rosterId);
    }
    return ids;
  }

  ruleState () {
    return {
      phase: this.phase,
      connected: this.connectedSeated(),
      lockedPlayers: this.lockedPlayers,
      disqualified: new Set(this.match.disqualified),
      lockedTeams: this.lockedTeams,
      buzz: this.buzz,
      bonusTeamId: this.bonusTeamId,
      answererSeat: this.answererSeat,
      prompted: this.prompted
    };
  }

  questionNumber () {
    if (QUESTION_PHASES.includes(this.phase)) return this.index + 1;
    if (this.phase === 'lobby') return 0;
    return Math.min(this.questions.length, this.match.currentIndex);
  }

  secondsLeft () {
    if (this.deadline !== null) return Math.max(0, Math.ceil((this.deadline - this.clock.now()) / 1000));
    if (this.phase === 'lobby') {
      const { opensAt } = joinWindow(this.round);
      if (Number.isFinite(opensAt) && opensAt > this.clock.now()) return Math.ceil((opensAt - this.clock.now()) / 1000);
    }
    return null;
  }

  scoresByTable () {
    const scores = {};
    for (const t of this.tables) scores[t.table] = Number(this.match.scores?.[t.teamId]) || 0;
    return scores;
  }

  bonusTable () {
    return this.bonusTeamId ? this.tableOf(this.bonusTeamId) : null;
  }

  memberName (rosterId) {
    return memberById(this.tables, rosterId)?.member.name ?? null;
  }

  /** The shared part of `room`; `you` and `chat` are added per recipient. */
  roomBase () {
    const state = this.ruleState();
    const connectedRoster = new Set([...this.clients.values()].filter(c => c.rosterId && c.ws.readyState === OPEN).map(c => c.rosterId));
    const inQuestion = QUESTION_PHASES.includes(this.phase);
    const inBonus = BONUS_PHASES.includes(this.phase);
    const bonusTable = inBonus ? this.bonusTable() : null;
    let answerer = null;
    if (this.phase === 'answering' && this.buzz) answerer = { table: this.buzz.table, seat: this.buzz.seat };
    if (inBonus && bonusTable && this.answererSeat) answerer = { table: bonusTable.table, seat: this.answererSeat };
    return {
      type: 'room',
      phase: this.phase,
      serverTime: this.clock.now(),
      startsAt: this.round?.startsAt ?? null,
      secondsLeft: this.secondsLeft(),
      tournament: { name: this.tournament.name },
      round: { name: this.round?.name ?? '', questionCount: this.questions.length },
      roomNumber: this.match.room ?? null,
      questionNumber: this.questionNumber(),
      kind: inBonus ? 'bonus' : inQuestion ? 'tossup' : null,
      bonusIndex: inBonus ? this.bonusIndex : null,
      bonusCount: inBonus ? this.questions[this.index]?.boni.length ?? 0 : null,
      bonusTable: bonusTable?.table ?? null,
      tables: this.tables.map(t => ({
        table: t.table,
        teamId: t.teamId,
        name: t.name,
        score: Number(this.match.scores?.[t.teamId]) || 0,
        lockedOut: this.lockedTeams.has(t.teamId),
        done: this.doneTeams.has(t.teamId),
        captainSeat: t.captainSeat,
        actingCaptainSeat: this.phase === 'lobby' ? t.captainSeat : actingCaptainSeat(t, state),
        seats: t.seats.map((id, i) => id === null
          ? null
          : {
              seat: i + 1,
              name: t.members.find(m => m.rosterId === id)?.name ?? '',
              connected: connectedRoster.has(id),
              lockedOut: this.lockedPlayers.has(id),
              disqualified: state.disqualified.has(id)
            }),
        bench: t.members
          .filter(m => !t.seats.includes(m.rosterId))
          .map(m => ({ name: m.name, role: m.role === 'coach' ? 'coach' : 'substitute', connected: connectedRoster.has(m.rosterId) }))
      })),
      buzz: this.phase === 'answering' && this.buzz ? { table: this.buzz.table, seat: this.buzz.seat } : null,
      answerer,
      lineupsLocked: this.phase !== 'lobby',
      pausePending: this.pauseRequested,
      settings: {
        buzzSeconds: this.settings.buzzSeconds,
        answerSeconds: this.settings.answerSeconds,
        bonusAnswerSeconds: this.settings.bonusAnswerSeconds,
        challengeSeconds: this.settings.challengeSeconds,
        revealAnswers: this.settings.revealAnswers
      },
      challenges: this.match.challenges.map(c => ({
        id: c.id,
        by: { name: c.by?.name ?? '', role: c.by?.role ?? 'player', table: c.by?.table ?? null },
        questionNumber: c.questionNumber,
        part: c.part,
        bonusIndex: c.bonusIndex ?? null,
        reason: c.reason,
        status: c.status,
        note: c.ruling?.note ?? null
      })),
      log: matchLog(this.match, { revealAnswers: this.settings.revealAnswers === 1, questions: this.questions })
    };
  }

  youFor (client, state) {
    if (client.role === 'staff') {
      return { role: 'staff', name: client.name, teamId: null, table: null, seat: null, captain: false, violations: 0, maxViolations: this.settings.maxViolations, lockedOut: false, disqualified: false };
    }
    const seated = client.role === 'player';
    const table = this.tableOf(client.teamId);
    return {
      role: client.role,
      name: client.name,
      teamId: client.teamId,
      table: client.table,
      seat: client.seat,
      captain: seated && this.phase !== 'lobby' ? actingCaptainSeat(table, state) === client.seat : seated && table?.captainSeat === client.seat,
      violations: seated ? playerViolationCount(this.match, client.rosterId) : 0,
      maxViolations: seated ? playerViolationLimit(this.tournament.settings, this.match, client.rosterId) : this.settings.maxViolations,
      lockedOut: seated && this.lockedPlayers.has(client.rosterId),
      disqualified: seated && this.match.disqualified.includes(client.rosterId)
    };
  }

  /** Bonus chat goes to the bonus team's seated players and to staff. */
  seesChat (client) {
    return client.role === 'staff' || (client.role === 'player' && this.bonusTeamId !== null && client.teamId === this.bonusTeamId);
  }

  roomMessage (client, base = this.roomBase(), state = this.ruleState()) {
    const message = { ...base, you: this.youFor(client, state) };
    if (this.bonusTeamId !== null && this.seesChat(client)) message.chat = this.chat.slice();
    return message;
  }

  broadcastRoom (filter = () => true) {
    if (this.destroyed || this.loading) return;
    const base = this.roomBase();
    const state = this.ruleState();
    for (const client of this.clients.values()) {
      if (filter(client)) this.sendTo(client.ws, this.roomMessage(client, base, state));
    }
  }

  questionStartMessage (bonus) {
    const message = { type: 'question-start', questionNumber: this.index + 1, kind: bonus ? 'bonus' : 'tossup' };
    if (bonus) {
      message.bonusIndex = this.bonusIndex;
      message.bonusCount = this.questions[this.index].boni.length;
      message.table = this.bonusTable()?.table ?? null;
      message.fullQuestion = this.words.join(' ');
    }
    message.totalWords = this.words.length;
    message.readingSpeed = this.settings.readingSpeed;
    return message;
  }

  /** After a (re)connect mid-question: the question so far (only words already read) and the running timer. */
  replay (client) {
    if (!QUESTION_PHASES.includes(this.phase)) return;
    const ws = client.ws;
    const bonus = BONUS_PHASES.includes(this.phase);
    this.sendTo(ws, this.questionStartMessage(bonus));
    if (!bonus) {
      for (let i = 0; i < this.wordIndex; i++) this.sendTo(ws, { type: 'word', word: this.words[i], index: i, instant: true });
    }
    const seconds = this.secondsLeft();
    if (this.phase === 'buzz-window') this.sendTo(ws, { type: 'reading-done', kind: 'tossup', seconds });
    if (this.phase === 'answering' && this.buzz) {
      this.sendTo(ws, { type: 'buzz', table: this.buzz.table, seat: this.buzz.seat, name: this.buzz.name, seconds });
      if (this.prompted) this.sendTo(ws, { type: 'prompt', table: this.buzz.table, seat: this.buzz.seat, directedPrompt: this.directedPrompt, seconds });
    }
    if (this.phase === 'bonus-answering') {
      const table = this.bonusTable();
      const answerer = this.answererSeat ? { table: table.table, seat: this.answererSeat } : null;
      this.sendTo(ws, { type: 'reading-done', kind: 'bonus', seconds, answerer });
      if (this.prompted) this.sendTo(ws, { type: 'prompt', table: table.table, seat: this.answererSeat, directedPrompt: this.directedPrompt, seconds });
    }
  }

  // ---- messages ---------------------------------------------------------------------

  /**
   * One parsed client message.
   * @param {object} ws
   * @param {object} message
   */
  handleMessage (ws, message) {
    if (this.destroyed) return;
    const client = this.clientFor(ws);
    if (!client) return;
    client.lastSeen = this.clock.now();
    if (!message || typeof message !== 'object') return;
    switch (message.type) {
      case 'ping': return this.sendTo(ws, { type: 'pong', serverTime: this.clock.now() });
      case 'buzz': return this.buzzIn(client);
      case 'answer': return this.answer(client, message.text);
      case 'defer': return this.defer(client, message.seat);
      case 'chat': return this.chatMessage(client, message.text);
      case 'challenge': return this.fileChallenge(client, message);
      case 'challenge-done': return this.challengeDone(client);
      case 'violation': return this.violation(client, message.kind, message.detail);
    }
  }

  // ---- persistence ---------------------------------------------------------------------

  /** Queues a $set (and $unset) on the match; writes go out in order. */
  persist (set, unset) {
    const id = this.matchDbId;
    this.writes = this.writes
      .then(() => this.store.updateMatch(id, set, unset))
      .catch(err => this.log('[TOURNAMENT] could not save match progress:', err?.code ?? '', err?.message ?? err));
    return this.writes;
  }

  /** Waits for every queued write (tests and REST handlers). */
  flush () {
    return this.writes;
  }

  // ---- timers ------------------------------------------------------------------------

  stopTimer () {
    this.clock.clearTimeout(this.timer);
    this.timer = null;
    this.deadline = null;
    this.generation++;
  }

  /** Runs fn after ms unless the step is abandoned first. */
  after (ms, fn, { deadline = false, grace = 0 } = {}) {
    const generation = this.generation;
    this.deadline = deadline ? this.clock.now() + ms : null;
    this.timer = this.clock.setTimeout(() => {
      if (this.destroyed || generation !== this.generation) return;
      this.timer = null;
      fn();
    }, ms + grace);
  }

  startHeartbeat () {
    this.clock.clearTimeout(this.heartbeatTimer);
    if (this.heartbeatMs === null) return;
    const check = () => {
      if (this.destroyed || this.phase === 'finished') return;
      const now = this.clock.now();
      if (QUESTION_PHASES.includes(this.phase)) {
        for (const client of [...this.clients.values()]) {
          if (client.role === 'player' && now - client.lastSeen > this.heartbeatMs) {
            client.lastSeen = now;
            this.violation(client, 'other', 'heartbeat');
          }
        }
      }
      if (!this.destroyed && this.phase !== 'finished') this.heartbeatTimer = this.clock.setTimeout(check, HEARTBEAT_CHECK_MS);
    };
    this.heartbeatTimer = this.clock.setTimeout(check, HEARTBEAT_CHECK_MS);
  }

  // ---- lobby and start ---------------------------------------------------------------

  /** Wakes the lobby at startsAt and when the join window closes. */
  scheduleLobbyChecks () {
    this.clock.clearTimeout(this.lobbyTimer);
    this.lobbyTimer = null;
    if (this.phase !== 'lobby' || this.destroyed) return;
    const now = this.clock.now();
    const { opensAt, closesAt } = joinWindow(this.round);
    const next = [opensAt, closesAt].filter(t => Number.isFinite(t) && t > now).sort((a, b) => a - b)[0];
    if (next === undefined) return;
    this.lobbyTimer = this.clock.setTimeout(() => {
      this.lobbyTimer = null;
      if (this.destroyed || this.phase !== 'lobby') return;
      this.broadcastRoom();
      this.checkStart();
      this.scheduleLobbyChecks();
    }, next - now);
  }

  seatedConnectedByTeam () {
    const connected = this.connectedSeated();
    return this.tables.map(t => t.seats.filter(id => id && connected.has(id)).length);
  }

  checkStart () {
    if (this.phase !== 'lobby' || this.starting || this.destroyed) return;
    if (shouldStart(this.round, this.clock.now(), this.seatedConnectedByTeam())) this.start();
  }

  /** Staff force start. */
  forceStart () {
    if (this.phase !== 'lobby' || this.starting) return { error: 'This match has already started.' };
    if (!this.seatedConnectedByTeam().some(n => n > 0)) return { error: 'No seated player is connected to this room.' };
    this.start({ force: true });
    return { ok: true };
  }

  /** Locks the lineups, marks the match live and reads the first tossup. */
  async start ({ force = false } = {}) {
    if (this.phase !== 'lobby' || this.starting) return;
    this.starting = true;
    try {
      // The freshest lineups are the ones that lock.
      const fresh = await this.store.getMatch(this.matchDbId);
      if (this.destroyed || this.phase !== 'lobby') return;
      if (!fresh) return this.kill('This match was removed.');
      if (fresh.status === 'scheduled') {
        const roster = await this.store.getMatchRoster(fresh);
        if (this.destroyed || this.phase !== 'lobby') return;
        this.match = normalizeMatch(fresh);
        this.tables = buildTables(this.match, roster);
        this.refreshClients();
      }
      if (!force && !shouldStart(this.round, this.clock.now(), this.seatedConnectedByTeam())) {
        this.broadcastRoom();
        return;
      }
      this.clock.clearTimeout(this.lobbyTimer);
      this.lobbyTimer = null;
      const startedAt = new Date(this.clock.now());
      Object.assign(this.match, { status: 'live', startedAt, currentIndex: 0, questions: [] });
      this.match.scores = computeMatchScores(this.match, this.settings);
      const set = { status: 'live', startedAt, currentIndex: 0, questions: [], scores: this.match.scores };
      this.tables.forEach((t, i) => {
        const lineup = { seats: t.seats.slice(), captainSeat: t.captainSeat, auto: t.auto };
        this.match.teams[i].lineup = lineup;
        set[`teams.${i}.lineup`] = lineup;
      });
      this.persist(set);
      this.startHeartbeat();
      this.starting = false;
      await this.startQuestion(0);
    } catch (err) {
      this.log('[TOURNAMENT] could not start a match:', err?.code ?? '', err?.message ?? err);
    } finally {
      this.starting = false;
    }
  }

  // ---- tossups -------------------------------------------------------------------------

  reportActivity (username) {
    if (typeof username !== 'string' || !username || username.includes('@')) return;
    if (typeof this.onActivity !== 'function') return;
    try { this.onActivity(username, 'tournament'); } catch {}
  }

  reportActivePlayers () {
    for (const client of this.clients.values()) {
      if (client.role === 'player') this.reportActivity(client.username);
    }
  }

  async startQuestion (index) {
    this.stopTimer();
    const generation = this.generation;
    const question = this.questions[index];
    this.index = index;
    this.bonusIndex = null;
    this.bonusTeamId = null;
    this.answererSeat = null;
    this.chat = [];
    this.buzz = null;
    this.buzzWordIndex = null;
    this.readingFinished = false;
    this.prompted = false;
    this.promptAnswer = null;
    this.directedPrompt = null;
    this.lockedTeams = new Set();
    this.lockedPlayers = new Set();
    this.words = question.words;
    this.wordIndex = 0;

    const entry = { tossupId: question.tossupId, number: question.number, started: true, buzzes: [], bonusCount: question.boni.length, boni: [] };
    this.match.questions[index] = entry;
    this.match.currentIndex = index;
    // Saved before the first word goes out, so a restart can never read it again.
    await this.persist({ [`questions.${index}`]: entry, currentIndex: index });
    if (this.destroyed || generation !== this.generation) return;

    this.phase = 'reading';
    this.reportActivePlayers();
    this.broadcast(this.questionStartMessage(false));
    this.broadcastRoom();
    this.nextWordAt = this.clock.now();
    this.readNext();
  }

  /** Sends the next word to everyone, or ends the reading. */
  readNext () {
    if (this.wordIndex >= this.words.length) {
      this.readingDone();
      return;
    }
    const word = this.words[this.wordIndex];
    this.broadcast({ type: 'word', word, index: this.wordIndex });
    this.wordIndex++;
    // Scheduled against the expected time, so delays don't add up.
    this.nextWordAt += wordDelayMs(word, this.settings.readingSpeed);
    this.after(Math.max(0, this.nextWordAt - this.clock.now()), () => this.readNext());
  }

  readingDone () {
    if (this.phase === 'reading') {
      this.openBuzzWindow();
      this.broadcast({ type: 'reading-done', kind: 'tossup', seconds: this.settings.buzzSeconds });
      this.broadcastRoom();
    } else if (this.phase === 'bonus-reading') {
      this.phase = 'bonus-answering';
      this.refreshAnswerer();
      const seconds = this.settings.bonusAnswerSeconds;
      this.after(seconds * 1000, () => this.resolveBonus('incorrect', ''), { deadline: true, grace: ANSWER_GRACE_MS });
      const table = this.bonusTable();
      const answerer = this.answererSeat ? { table: table.table, seat: this.answererSeat } : null;
      this.broadcast({ type: 'reading-done', kind: 'bonus', seconds, answerer });
      this.broadcastRoom();
    }
  }

  openBuzzWindow () {
    this.phase = 'buzz-window';
    this.readingFinished = true;
    this.after(this.settings.buzzSeconds * 1000, () => this.resolveTossup('dead'), { deadline: true });
  }

  buzzIn (client) {
    if (!canBuzz(this.ruleState(), client)) return;
    this.reportActivity(client.username);
    this.readingFinished = this.phase === 'buzz-window';
    this.stopTimer();
    this.buzzWordIndex = this.wordIndex;
    this.phase = 'answering';
    this.prompted = false;
    this.promptAnswer = null;
    this.directedPrompt = null;
    this.buzz = { teamId: client.teamId, table: client.table, seat: client.seat, rosterId: client.rosterId, name: client.name };
    const seconds = this.settings.answerSeconds;
    this.after(seconds * 1000, () => this.tossupAnswered('incorrect', ''), { deadline: true, grace: ANSWER_GRACE_MS });
    this.broadcast({ type: 'buzz', table: client.table, seat: client.seat, name: client.name, seconds });
    this.broadcastRoom();
  }

  answer (client, text) {
    if (typeof text !== 'string') return;
    if (!canAnswer(this.ruleState(), client)) return;
    this.reportActivity(client.username);
    const givenAnswer = text.slice(0, MAX_ANSWER_LENGTH).trim();
    const bonus = this.phase === 'bonus-answering';
    const question = bonus ? this.questions[this.index].boni[this.bonusIndex] : this.questions[this.index];

    let directive = 'reject';
    let directedPrompt = null;
    try {
      ({ directive, directedPrompt = null } = this.grade(question, givenAnswer));
    } catch (err) {
      this.log('[TOURNAMENT] answer check failed:', err?.message ?? err);
    }

    if (directive === 'prompt' && !this.prompted) {
      this.stopTimer();
      this.prompted = true;
      this.promptAnswer = givenAnswer;
      this.directedPrompt = typeof directedPrompt === 'string' ? directedPrompt : null;
      const seconds = bonus ? this.settings.bonusAnswerSeconds : this.settings.answerSeconds;
      this.after(seconds * 1000, () => bonus ? this.resolveBonus('incorrect', givenAnswer) : this.tossupAnswered('incorrect', givenAnswer), { deadline: true, grace: ANSWER_GRACE_MS });
      this.broadcast({ type: 'prompt', table: client.table, seat: client.seat, directedPrompt: this.directedPrompt, seconds });
      this.broadcastRoom();
      return;
    }

    const result = directive === 'accept' ? 'correct' : 'incorrect';
    if (bonus) this.resolveBonus(result, givenAnswer);
    else this.tossupAnswered(result, givenAnswer);
  }

  /**
   * The buzz holder's answer is in (or timed out, or was voided by a
   * violation). Correct wins the tossup; otherwise their team is out and the
   * others play on.
   */
  tossupAnswered (result, givenAnswer, { voided = false } = {}) {
    const buzz = this.buzz;
    if (!buzz || this.phase !== 'answering') return;
    this.stopTimer();
    const entry = this.match.questions[this.index];
    const record = {
      teamId: this.teamValue(buzz.teamId),
      table: buzz.table,
      seat: buzz.seat,
      rosterId: buzz.rosterId,
      name: buzz.name,
      givenAnswer: givenAnswer ?? '',
      result,
      buzzWordIndex: this.buzzWordIndex
    };
    if (this.prompted) record.promptAnswer = this.promptAnswer;
    if (voided) record.void = true;
    entry.buzzes = [...(entry.buzzes ?? []), record];
    this.buzz = null;
    this.prompted = false;
    this.promptAnswer = null;
    this.directedPrompt = null;
    this.broadcast({ type: 'answer', kind: 'tossup', table: buzz.table, seat: buzz.seat, name: buzz.name, text: record.givenAnswer, result });

    if (result === 'correct') {
      this.resolveTossup('correct', buzz);
      return;
    }
    this.lockedTeams.add(buzz.teamId);
    if (this.lockedTeams.size >= this.tables.length) {
      this.resolveTossup('dead');
      return;
    }
    this.persist({ [`questions.${this.index}`]: entry });
    const lockedTables = this.tables.filter(t => this.lockedTeams.has(t.teamId)).map(t => t.table);
    if (this.readingFinished) {
      this.openBuzzWindow();
      this.broadcast({ type: 'reading-resumed', lockedTables, seconds: this.settings.buzzSeconds });
      this.broadcastRoom();
    } else {
      this.phase = 'reading';
      this.broadcast({ type: 'reading-resumed', lockedTables });
      this.broadcastRoom();
      this.nextWordAt = this.clock.now();
      this.readNext();
    }
  }

  /**
   * Records the tossup, then reads its boni to the winner or moves on.
   * @param {'correct'|'dead'} outcome
   * @param {object} [winner] - the buzz that won
   */
  resolveTossup (outcome, winner = null) {
    this.stopTimer();
    const question = this.questions[this.index];
    const correct = outcome === 'correct' && winner;
    const points = correct ? this.settings.tossupPoints : 0;
    const entry = {
      ...this.match.questions[this.index],
      result: correct ? 'correct' : 'dead',
      winner: correct ? this.teamValue(winner.teamId) : null,
      points,
      boni: []
    };
    this.match.questions[this.index] = entry;
    this.match.scores = computeMatchScores(this.match, this.settings);
    const hasBoni = Boolean(correct) && question.boni.length > 0;
    const set = { [`questions.${this.index}`]: entry, scores: this.match.scores };
    if (!hasBoni) {
      this.match.currentIndex = this.index + 1;
      set.currentIndex = this.match.currentIndex;
    }
    this.persist(set);
    this.buzz = null;
    const message = {
      type: 'result',
      kind: 'tossup',
      outcome: correct ? 'correct' : 'dead',
      table: correct ? winner.table : null,
      seat: correct ? winner.seat : null,
      points,
      scores: this.scoresByTable()
    };
    if (this.settings.revealAnswers === 1) message.answer = question.answer;
    this.broadcast(message);

    if (hasBoni) {
      this.bonusTeamId = winner.teamId;
      this.startBonus(0);
    } else {
      this.afterQuestion();
    }
  }

  // ---- boni ----------------------------------------------------------------------------

  startBonus (bonusIndex) {
    this.stopTimer();
    const bonus = this.questions[this.index].boni[bonusIndex];
    this.bonusIndex = bonusIndex;
    this.prompted = false;
    this.promptAnswer = null;
    this.directedPrompt = null;
    this.words = bonus.words;
    this.wordIndex = this.words.length;
    this.phase = 'bonus-reading';
    // Each bonus starts with the acting captain answering.
    this.answererSeat = actingCaptainSeat(this.bonusTable(), this.ruleState());
    this.broadcast(this.questionStartMessage(true));
    this.broadcastRoom();
    this.nextWordAt = this.clock.now();
    this.afterBonusReading();
  }

  /** Bonus text is sent whole; wait the same reading time before answers open. */
  afterBonusReading () {
    const delay = this.words.reduce((sum, word) => sum + wordDelayMs(word, this.settings.readingSpeed), 0);
    if (delay > 0) this.after(delay, () => this.readingDone());
    else this.readingDone();
  }

  /**
   * Keeps the bonus answerer valid: if theirs is no longer an eligible seat
   * (disconnected, locked out, disqualified), the answer passes to the acting
   * captain. The timer keeps running.
   */
  refreshAnswerer () {
    if (!BONUS_PHASES.includes(this.phase)) return false;
    const table = this.bonusTable();
    const state = this.ruleState();
    if (this.answererSeat !== null && seatEligible(table, this.answererSeat, state)) return false;
    const seat = actingCaptainSeat(table, state);
    if (seat === this.answererSeat) return false;
    this.answererSeat = seat;
    return true;
  }

  defer (client, seat) {
    const table = this.bonusTable();
    if (!canDefer(this.ruleState(), client, table, seat)) return;
    const from = this.answererSeat;
    if (from === seat) return;
    this.answererSeat = seat;
    this.broadcast({ type: 'defer', table: table.table, from, to: seat });
    this.broadcastRoom();
  }

  chatMessage (client, text) {
    if (typeof text !== 'string') return;
    if (!canChat(this.ruleState(), client)) return;
    // eslint-disable-next-line no-control-regex
    const clean = text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').trim().slice(0, MAX_CHAT_LENGTH);
    if (!clean) return;
    const message = { type: 'chat', table: client.table, seat: client.seat, name: client.name, text: clean };
    this.chat.push({ table: client.table, seat: client.seat, name: client.name, text: clean });
    this.broadcast(message, c => this.seesChat(c));
  }

  resolveBonus (result, givenAnswer) {
    if (!BONUS_PHASES.includes(this.phase)) return;
    this.stopTimer();
    const question = this.questions[this.index];
    const bonusIndex = this.bonusIndex;
    const table = this.bonusTable();
    const seat = this.answererSeat;
    const rosterId = seat ? table.seats[seat - 1] : null;
    const name = rosterId ? this.memberName(rosterId) : null;
    const points = result === 'correct' ? this.settings.bonusPoints : 0;
    const record = { result, givenAnswer: givenAnswer ?? '', seat: seat ?? null, rosterId, name, points };
    if (this.prompted) record.promptAnswer = this.promptAnswer;
    const entry = { ...this.match.questions[this.index], boni: (this.match.questions[this.index].boni ?? []).slice() };
    entry.boni[bonusIndex] = record;
    this.match.questions[this.index] = entry;
    this.match.scores = computeMatchScores(this.match, this.settings);

    const last = bonusIndex >= question.boni.length - 1;
    const set = { [`questions.${this.index}`]: entry, scores: this.match.scores };
    if (last) {
      this.match.currentIndex = this.index + 1;
      set.currentIndex = this.match.currentIndex;
    }
    this.persist(set);
    this.prompted = false;
    this.broadcast({ type: 'answer', kind: 'bonus', bonusIndex, table: table.table, seat: seat ?? null, name, text: record.givenAnswer, result });
    const message = { type: 'result', kind: 'bonus', bonusIndex, outcome: result, table: table.table, seat: seat ?? null, points, scores: this.scoresByTable() };
    if (this.settings.revealAnswers === 1) message.answer = question.boni[bonusIndex].answer;
    this.broadcast(message);

    if (!last) this.startBonus(bonusIndex + 1);
    else this.afterQuestion();
  }

  // ---- between questions ------------------------------------------------------------------

  /** The question and its boni are over: next tossup, challenge window, or the end. */
  afterQuestion () {
    this.stopTimer();
    this.buzz = null;
    this.bonusIndex = null;
    this.bonusTeamId = null;
    this.answererSeat = null;
    this.chat = [];
    this.lockedTeams = new Set();
    this.lockedPlayers = new Set();
    this.prompted = false;
    const next = this.match.currentIndex;
    if (next >= this.questions.length) {
      this.finish();
    } else if (challengeWindowDue(this.match, this.questions.length, next)) {
      this.openChallengeWindow();
    } else {
      this.goBetween();
    }
  }

  goBetween () {
    this.stopTimer();
    if (this.pauseRequested) {
      this.pauseRequested = false;
      this.phase = 'paused';
      this.broadcast({ type: 'paused' });
      this.broadcastRoom();
      return;
    }
    this.phase = 'between';
    this.after(ROOM_BETWEEN_MS, () => this.startQuestion(this.match.currentIndex), { deadline: true });
    this.broadcastRoom();
  }

  finish () {
    this.stopTimer();
    this.clock.clearTimeout(this.heartbeatTimer);
    this.heartbeatTimer = null;
    this.phase = 'finished';
    const finishedAt = new Date(this.clock.now());
    this.match.status = 'finished';
    this.match.finishedAt = finishedAt;
    this.match.scores = computeMatchScores(this.match, this.settings);
    this.persist({ status: 'finished', finishedAt, scores: this.match.scores, currentIndex: this.match.currentIndex });
    this.broadcast({ type: 'finished', ...this.finalStanding() });
    this.broadcastRoom();
    if (this.clients.size === 0 && !this.loading) {
      this.destroy();
      return;
    }
    this.clock.clearTimeout(this.lingerTimer);
    this.lingerTimer = this.clock.setTimeout(() => {
      for (const client of this.clients.values()) {
        try { client.ws.close(); } catch {}
      }
      this.clients.clear();
      this.destroy();
    }, FINISHED_LINGER_MS);
  }

  finalStanding () {
    const scores = this.scoresByTable();
    const list = this.tables.map(t => scores[t.table]);
    const placeList = places(list);
    return {
      scores,
      tables: this.tables.map((t, i) => ({ table: t.table, name: t.name, score: list[i], place: placeList[i] }))
    };
  }

  // ---- challenges ----------------------------------------------------------------------

  openChallengeWindow () {
    this.stopTimer();
    this.phase = 'challenge-window';
    this.doneTeams = new Set();
    const seconds = this.settings.challengeSeconds;
    this.after(seconds * 1000, () => this.endChallengeWindow(), { deadline: true });
    this.broadcast({ type: 'challenge-window', seconds });
    this.broadcastRoom();
  }

  pendingChallenges () {
    return this.match.challenges.filter(c => c.status === 'pending').length;
  }

  endChallengeWindow () {
    if (this.phase !== 'challenge-window') return;
    this.stopTimer();
    const pending = this.pendingChallenges();
    const seconds = this.settings.challengeReviewSeconds;
    if (pending > 0 && seconds > 0) {
      this.phase = 'challenge-review';
      this.after(seconds * 1000, () => this.endChallenges(), { deadline: true });
      this.broadcast({ type: 'challenge-review', seconds, pending });
      this.broadcastRoom();
      return;
    }
    this.endChallenges();
  }

  endChallenges () {
    if (this.phase !== 'challenge-window' && this.phase !== 'challenge-review') return;
    this.stopTimer();
    this.doneTeams = new Set();
    this.match.challengeWindowDone = true;
    this.persist({ challengeWindowDone: true });
    this.goBetween();
  }

  sendError (client, error) {
    this.sendTo(client.ws, { type: 'error', error, fatal: false });
  }

  fileChallenge (client, message) {
    if (!canFileChallenge(this.ruleState(), client)) {
      if (client.role === 'staff') return;
      return this.sendError(client, this.phase === 'challenge-window' ? 'You cannot file a challenge.' : 'Challenges can only be filed during the challenge period.');
    }
    const input = readChallenge(this.match, message, client.teamId);
    if (input.error) return this.sendError(client, input.error);
    const challenge = {
      id: crypto.randomBytes(6).toString('hex'),
      at: new Date(this.clock.now()),
      by: { username: client.username, name: client.name, role: client.role === 'coach' ? 'coach' : 'player', teamId: this.teamValue(client.teamId), table: client.table },
      ...input,
      status: 'pending'
    };
    this.match.challenges.push(challenge);
    this.persist({ challenges: this.match.challenges });
    this.broadcast({
      type: 'challenge-filed',
      id: challenge.id,
      by: { name: challenge.by.name, role: challenge.by.role, table: challenge.by.table },
      questionNumber: challenge.questionNumber,
      part: challenge.part,
      bonusIndex: challenge.bonusIndex ?? null,
      reason: challenge.reason
    });
    this.broadcastRoom();
  }

  challengeDone (client) {
    const table = this.tableOf(client.teamId);
    if (!canFinishChallenges(this.ruleState(), client, table)) return;
    if (this.doneTeams.has(client.teamId)) return;
    this.doneTeams.add(client.teamId);
    this.broadcast({ type: 'challenge-done', table: client.table });
    this.broadcastRoom();
    this.checkChallengesDone();
  }

  /** Ends the window early once every team with someone connected says it is done. */
  checkChallengesDone () {
    if (this.phase !== 'challenge-window') return;
    const present = new Set();
    for (const client of this.clients.values()) {
      if (client.teamId && client.ws.readyState === OPEN) present.add(client.teamId);
    }
    if (present.size === 0) return;
    for (const teamId of present) {
      if (!this.doneTeams.has(teamId)) return;
    }
    this.endChallengeWindow();
  }

  // ---- violations -----------------------------------------------------------------------

  /**
   * Seated players only. During a question a violation is counted (once per
   * debounce window per player) and the leaving-the-page kinds lock that
   * player out of the rest of the question. Outside questions it is logged,
   * not counted. Reaching the limit disqualifies the player for the match.
   */
  violation (client, kind, detail) {
    if (client.role !== 'player') return;
    if (this.phase === 'lobby' || this.phase === 'finished') return;
    const type = VIOLATION_KINDS.includes(kind) ? kind : 'other';
    const now = this.clock.now();
    const rosterId = client.rosterId;
    const inQuestion = QUESTION_PHASES.includes(this.phase);
    const counted = inQuestion && now - (this.lastCountedViolationAt.get(rosterId) ?? -Infinity) >= VIOLATION_DEBOUNCE_MS;
    const alreadyOut = this.lockedPlayers.has(rosterId) || this.match.disqualified.includes(rosterId);
    const locks = inQuestion && LOCKOUT_KINDS.includes(type) && !this.lockedPlayers.has(rosterId);

    const record = {
      at: new Date(now),
      username: client.username,
      rosterId,
      teamId: this.teamValue(client.teamId),
      type,
      detail: typeof detail === 'string' ? detail.slice(0, MAX_VIOLATION_DETAIL_LENGTH) : '',
      questionNumber: this.questionNumber(),
      phase: this.phase,
      counted,
      lockedOut: locks
    };
    this.match.violations.push(record);
    if (counted) this.lastCountedViolationAt.set(rosterId, now);
    if (locks) this.lockedPlayers.add(rosterId);

    const count = playerViolationCount(this.match, rosterId);
    const max = playerViolationLimit(this.tournament.settings, this.match, rosterId);
    const disqualifies = counted && count >= max && !this.match.disqualified.includes(rosterId);
    const set = { violations: this.match.violations };
    if (disqualifies) {
      this.match.disqualified.push(rosterId);
      set.disqualified = this.match.disqualified;
    }
    this.persist(set);
    this.sendTo(client.ws, { type: 'violation', count, max, lockedOut: locks, disqualified: this.match.disqualified.includes(rosterId) });

    if (locks) this.broadcast({ type: 'lockout', table: client.table, seat: client.seat });
    if ((locks || disqualifies) && !alreadyOut) {
      this.playerOut(client);
    } else if (locks || disqualifies) {
      this.broadcastRoom();
    } else {
      // Only the offender's own count changed.
      this.broadcastRoom(c => c === client);
    }
  }

  /** A player was just locked out or disqualified: their buzz is void, their bonus answer passes on. */
  playerOut (client) {
    if (this.phase === 'answering' && sameId(this.buzz?.rosterId, client.rosterId)) {
      this.tossupAnswered('incorrect', '', { voided: true });
      return;
    }
    this.refreshAnswerer();
    this.broadcastRoom();
  }

  // ---- staff controls --------------------------------------------------------------------

  /** Stops before the next tossup: now if between questions, else once the question and its boni are over. */
  pause () {
    if (this.phase === 'lobby' || this.phase === 'finished') return { error: 'This match is not running.' };
    if (this.phase === 'paused') return { ok: true };
    if (this.phase === 'between') {
      this.stopTimer();
      this.phase = 'paused';
      this.broadcast({ type: 'paused' });
      this.broadcastRoom();
      return { ok: true };
    }
    this.pauseRequested = true;
    this.broadcastRoom();
    return { ok: true };
  }

  resume () {
    if (this.phase === 'paused') {
      this.broadcast({ type: 'resumed' });
      this.goBetween();
      return { ok: true };
    }
    if (this.pauseRequested) {
      this.pauseRequested = false;
      this.broadcastRoom();
      return { ok: true };
    }
    return { error: 'This match is not paused.' };
  }

  /** Ends the challenge review now (or the challenge window, which may then go to review). */
  continue () {
    if (this.phase === 'challenge-review') {
      this.endChallenges();
      return { ok: true };
    }
    if (this.phase === 'challenge-window') {
      this.endChallengeWindow();
      return { ok: true };
    }
    return { error: 'There is no challenge period to end.' };
  }

  /**
   * @param {string} challengeId
   * @param {{ decision, note?, adjustments? }} ruling
   * @param {string} by - staff username
   */
  rule (challengeId, ruling, by) {
    const result = applyRuling(this.match, challengeId, { ...ruling, by, at: new Date(this.clock.now()) }, this.settings);
    if (result.error) return result;
    this.match.challenges = result.challenges;
    this.match.adjustments = result.adjustments;
    this.match.scores = result.scores;
    this.persist({ challenges: result.challenges, adjustments: result.adjustments, scores: result.scores });
    this.broadcast({
      type: 'challenge-ruled',
      id: challengeId,
      decision: result.challenge.status,
      note: result.challenge.ruling.note,
      adjustments: result.challenge.ruling.adjustments.map(a => ({ table: this.tableOf(a.teamId)?.table ?? null, points: a.points })),
      scores: this.scoresByTable()
    });
    this.broadcastRoom();
    if (this.phase === 'challenge-review' && this.pendingChallenges() === 0) this.endChallenges();
    return { match: this.match };
  }

  adjust ({ teamId, points, reason }, by) {
    const result = applyAdjustment(this.match, { teamId, points, reason, by, at: new Date(this.clock.now()) }, this.settings);
    if (result.error) return result;
    this.match.adjustments = result.adjustments;
    this.match.scores = result.scores;
    this.persist({ adjustments: result.adjustments, scores: result.scores });
    this.broadcastRoom();
    return { match: this.match };
  }

  /** Lifts a disqualification and allows more violations. */
  reinstate (rosterId, extraViolations = 1) {
    const id = String(rosterId);
    if (!memberById(this.tables, id)) return { error: 'Player not found.' };
    this.match.extraViolations = { ...this.match.extraViolations, [id]: (Number(this.match.extraViolations[id]) || 0) + extraViolations };
    this.match.disqualified = this.match.disqualified.filter(r => r !== id);
    this.persist({ extraViolations: this.match.extraViolations, disqualified: this.match.disqualified });
    this.lastCountedViolationAt.delete(id);
    if (BONUS_PHASES.includes(this.phase) && this.answererSeat === null) this.refreshAnswerer();
    this.broadcastRoom();
    return { ok: true };
  }

  liveSummary () {
    return {
      phase: this.phase,
      questionNumber: this.questionNumber(),
      connected: [...this.clients.values()].map(c => ({ name: c.name, role: c.role, table: c.table, seat: c.seat }))
    };
  }
}
