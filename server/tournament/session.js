// One player's attempt at one tournament round, run entirely on the server.
//
// The session holds the round's questions (full text and answerlines) in
// memory and releases them one word at a time over the player's websocket as
// they are "read". Grading happens here. The clock is the server's and never
// pauses: a dropped socket just lets the timers run out.
//
// Everything outside is injected (store, clock, grader), so this file has no
// MongoDB or network dependency and can be driven by tests with fakes.
// Never log question or answer text from here.

import checkAnswer from '../../lib/answer-checker.js';
import {
  BETWEEN_MS, FORFEIT_KINDS, HEARTBEAT_TIMEOUT_MS, MAX_ANSWER_LENGTH, MAX_VIOLATION_DETAIL_LENGTH,
  QUESTION_PHASES, VIOLATION_DEBOUNCE_MS, VIOLATION_KINDS,
  computeScore, countedViolations, forfeitUnresolved, normalizeSettings, applyRegrade,
  violationLimit, windowState, wordDelayMs
} from './logic.js';

const HEARTBEAT_CHECK_MS = 2000;
// The page starts its countdown when the timer message arrives, a little after
// the server started its own, and sends whatever is typed when it hits zero.
// Answer timers wait this much longer so that last-moment answer is graded.
export const ANSWER_GRACE_MS = 1500;
const OPEN = 1; // WebSocket.OPEN

export const realClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: id => clearTimeout(id)
};

/** The answer checker, as multiplayer calls it. Blank answers are never matched. */
export function defaultGrade (question, givenAnswer) {
  if (typeof givenAnswer !== 'string' || givenAnswer.trim() === '') {
    return { directive: 'reject', directedPrompt: undefined };
  }
  return checkAnswer(question.answer, givenAnswer, {
    category: question.category,
    question: Array.isArray(question.words) ? question.words.join(' ') : undefined,
    acceptedAnswers: question.acceptedAnswers,
    promptAnswers: question.promptAnswers,
    rejectAnswers: question.rejectAnswers
  });
}

export class RoundSession {
  /**
   * @param {object} options
   * @param {string} options.key - registry key
   * @param {object} options.tournament - the tournament document
   * @param {object} options.round - the round from tournament.rounds
   * @param {string} options.username - the verified player
   * @param {object} options.store - { getTournament, createAttempt, updateAttempt, loadRoundQuestions }
   * @param {object} [options.clock]
   * @param {Function} [options.grade] - (question, givenAnswer) => { directive, directedPrompt }
   * @param {Function} [options.onEnd] - called once when the session is discarded
   * @param {Function} [options.onActivity] - called with (username, mode) on play actions
   * @param {Function} [options.log] - error logger
   */
  constructor ({ key, tournament, round, username, store, clock = realClock, grade = defaultGrade, onEnd = () => {}, onActivity = () => {}, log = console.error }) {
    this.key = key;
    this.tournamentId = tournament._id;
    this.tournament = tournament;
    this.round = round;
    this.username = username;
    this.store = store;
    this.clock = clock;
    this.grade = grade;
    this.onEnd = onEnd;
    this.onActivity = onActivity;
    this.log = log;
    this.settings = normalizeSettings(tournament.settings);

    this.phase = 'ready';
    this.attempt = null;
    this.questions = null;
    this.ws = null;
    this.destroyed = false;
    this.beginning = false;

    this.index = 0; // tossup in play
    this.bonusIndex = null; // bonus in play, when in a bonus phase
    this.words = [];
    this.wordIndex = 0; // words read so far
    this.buzzWordIndex = null;
    this.prompted = false;
    this.promptAnswer = null;
    this.directedPrompt = null;
    this.deadline = null;
    this.timer = null;
    this.generation = 0; // bumps whenever the running step is abandoned
    this.heartbeatTimer = null;
    this.lastSeen = clock.now();
    this.lastCountedViolationAt = -Infinity;
    this.writes = Promise.resolve();
  }

  // ---- sockets --------------------------------------------------------------

  send (message) {
    const ws = this.ws;
    if (!ws || ws.readyState !== OPEN) return;
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // the close handler will detach it
    }
  }

  /** Makes this socket the attempt's one connection, replacing any other. */
  attach (ws) {
    if (this.destroyed) return;
    const old = this.ws;
    if (old && old !== ws) {
      this.send({ type: 'replaced' });
      try { old.close(4000, 'replaced'); } catch {}
    }
    this.ws = ws;
    this.lastSeen = this.clock.now();
    this.send(this.stateMessage());
    this.replay();
  }

  detach (ws) {
    if (this.ws !== ws) return;
    this.ws = null;
    // A session that hasn't begun, or has ended, has nothing left to run.
    if (this.phase === 'ready' || this.phase === 'finished' || this.phase === 'disqualified') {
      this.destroy();
    }
  }

  /** Ends the session for good: tells the player why and closes their socket. */
  kill (error) {
    this.send({ type: 'error', error, fatal: true });
    const ws = this.ws;
    this.ws = null;
    try { ws?.close(); } catch {}
    this.destroy();
  }

  destroy () {
    if (this.destroyed) return;
    this.destroyed = true;
    this.stopTimer();
    this.clock.clearTimeout(this.heartbeatTimer);
    this.heartbeatTimer = null;
    this.onEnd(this);
  }

  fatal (error) {
    this.kill(error);
  }

  // ---- messages -------------------------------------------------------------

  questionCount () {
    return this.questions ? this.questions.length : (this.round.questionCount ?? 0);
  }

  stateMessage () {
    const count = this.questionCount();
    const questionNumber = QUESTION_PHASES.includes(this.phase)
      ? this.index + 1
      : Math.max(1, Math.min(count, (this.attempt?.currentIndex ?? 0) + 1));
    return {
      type: 'state',
      phase: this.phase,
      round: { name: this.round.name, questionCount: count },
      questionNumber,
      score: this.attempt?.score ?? 0,
      violations: countedViolations(this.attempt),
      maxViolations: violationLimit(this.settings, this.attempt),
      mode: this.tournament.mode ?? 'text',
      answerMode: this.tournament.answerMode ?? 'text',
      serverTime: this.clock.now(),
      secondsLeft: this.secondsLeft()
    };
  }

  secondsLeft () {
    return this.deadline === null ? null : Math.max(0, Math.ceil((this.deadline - this.clock.now()) / 1000));
  }

  /**
   * After a reconnect mid-question: the words already read (never more), then
   * whichever timer is running, so the page can pick up where it was.
   */
  replay () {
    if (!QUESTION_PHASES.includes(this.phase)) return;
    const bonus = this.phase === 'bonus-reading' || this.phase === 'bonus-answering';
    this.send(this.questionStartMessage(bonus));
    if (!bonus) {
      for (let i = 0; i < this.wordIndex; i++) {
        this.send({ type: 'word', word: this.words[i], index: i, instant: true });
      }
    }
    const seconds = this.secondsLeft();
    if (this.phase === 'buzz-window') this.send({ type: 'reading-done', kind: 'tossup', seconds });
    if (this.phase === 'answering') this.send({ type: 'buzz-ack', seconds });
    if (this.phase === 'bonus-answering') this.send({ type: 'reading-done', kind: 'bonus', seconds });
    if (this.prompted && (this.phase === 'answering' || this.phase === 'bonus-answering')) {
      this.send({ type: 'prompt', directedPrompt: this.directedPrompt, seconds });
    }
  }

  questionStartMessage (bonus) {
    const message = { type: 'question-start', questionNumber: this.index + 1, kind: bonus ? 'bonus' : 'tossup' };
    if (bonus) {
      message.bonusIndex = this.bonusIndex;
      message.bonusCount = this.questions[this.index].boni.length;
      message.fullQuestion = this.words.join(' ');
    }
    message.totalWords = this.words.length;
    message.readingSpeed = this.settings.readingSpeed;
    return message;
  }

  /**
   * One parsed client message from the attempt's current socket.
   * @param {object} ws
   * @param {object} message
   */
  handleMessage (ws, message) {
    if (this.destroyed || ws !== this.ws) return;
    this.lastSeen = this.clock.now();
    if (!message || typeof message !== 'object') return;
    switch (message.type) {
      case 'begin': return this.begin();
      case 'buzz': return this.buzz();
      case 'answer': return this.answer(message.text);
      case 'next': return this.next();
      case 'violation': return this.violation(message.kind, message.detail);
      case 'ping': return this.send({ type: 'pong', serverTime: this.clock.now() });
    }
  }

  // ---- persistence ----------------------------------------------------------

  /** Queues a $set on the attempt; writes go out in order. */
  persist (set, unset) {
    if (!this.attempt) return Promise.resolve();
    const id = this.attempt._id;
    this.writes = this.writes
      .then(() => this.store.updateAttempt(id, set, unset))
      .catch(err => this.log('[TOURNAMENT] could not save attempt progress:', err?.code ?? '', err?.message ?? err));
    return this.writes;
  }

  // ---- timers ---------------------------------------------------------------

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
    ms += grace;
    this.timer = this.clock.setTimeout(() => {
      if (this.destroyed || generation !== this.generation) return;
      this.timer = null;
      fn();
    }, ms);
  }

  startHeartbeat () {
    this.clock.clearTimeout(this.heartbeatTimer);
    const check = () => {
      if (this.destroyed) return;
      const now = this.clock.now();
      if (this.ws && QUESTION_PHASES.includes(this.phase) && now - this.lastSeen > HEARTBEAT_TIMEOUT_MS) {
        this.lastSeen = now;
        this.violation('other', 'heartbeat');
      }
      if (!this.destroyed && this.phase !== 'finished' && this.phase !== 'disqualified') {
        this.heartbeatTimer = this.clock.setTimeout(check, HEARTBEAT_CHECK_MS);
      }
    };
    this.heartbeatTimer = this.clock.setTimeout(check, HEARTBEAT_CHECK_MS);
  }

  // ---- lifecycle ------------------------------------------------------------

  /** Starts the attempt. Only in 'ready', and only inside the join window. */
  async begin () {
    if (this.phase !== 'ready' || this.beginning) return;
    this.beginning = true;
    try {
      const tournament = await this.store.getTournament(this.tournamentId);
      if (this.destroyed) return;
      const round = tournament?.rounds?.find(r => r.id === this.round.id);
      if (!tournament || tournament.status !== 'open' || !round) {
        return this.fatal('This round is not open.');
      }
      const state = windowState(round, this.clock.now());
      if (state === 'before') return this.fatal('This round has not started yet.');
      if (state === 'closed') return this.fatal('The window to begin this round has closed.');

      const questions = await this.store.loadRoundQuestions(round);
      if (this.destroyed) return;
      if (!questions?.length) return this.fatal('This round has no questions.');

      const now = new Date(this.clock.now());
      const attempt = await this.store.createAttempt({
        tournamentId: this.tournamentId,
        roundId: round.id,
        username: this.username,
        status: 'in-progress',
        startedAt: now,
        finishedAt: null,
        score: 0,
        currentIndex: 0,
        questions: [],
        violations: [],
        extraViolationsAllowed: 0
      });
      if (this.destroyed) return;
      if (!attempt) return this.fatal('You have already played this round.');

      this.tournament = tournament;
      this.round = round;
      this.settings = normalizeSettings(tournament.settings);
      this.questions = questions;
      this.attempt = attempt;
      this.startHeartbeat();
      await this.startQuestion(0);
    } catch (err) {
      this.log('[TOURNAMENT] could not begin a round:', err?.code ?? '', err?.message ?? err);
      if (!this.attempt) this.fatal('The round could not be started. Try again.');
    } finally {
      this.beginning = false;
    }
  }

  /**
   * Picks up an in-progress attempt that has no live session (after a restart):
   * a question that was started but not resolved is forfeited, and play goes on
   * from the next one.
   */
  async resume (attempt, questions) {
    this.attempt = { ...attempt, questions: (attempt.questions ?? []).slice(), violations: (attempt.violations ?? []).slice() };
    this.questions = questions;
    const forfeited = forfeitUnresolved(this.attempt);
    if (forfeited) {
      Object.assign(this.attempt, forfeited);
      const index = forfeited.currentIndex - 1;
      this.persist({ [`questions.${index}`]: forfeited.questions[index], currentIndex: forfeited.currentIndex, score: forfeited.score });
    }
    this.index = Math.max(0, (this.attempt.currentIndex ?? 0) - 1);
    this.startHeartbeat();
    this.goBetween();
  }

  reportActivity () {
    if (typeof this.onActivity === 'function') {
      try { this.onActivity(this.username, 'tournament'); } catch {}
    }
  }

  async startQuestion (index) {
    this.stopTimer();
    const generation = this.generation;
    const question = this.questions[index];
    this.reportActivity();
    this.index = index;
    this.bonusIndex = null;
    this.prompted = false;
    this.promptAnswer = null;
    this.directedPrompt = null;
    this.buzzWordIndex = null;
    this.words = question.words;
    this.wordIndex = 0;
    this.phase = 'reading';

    const entry = { tossupId: question.tossupId, number: question.number, started: true, bonusCount: question.boni.length, boni: [] };
    this.attempt.questions[index] = entry;
    this.attempt.currentIndex = index;
    // Saved before the first word goes out, so a restart can never read it again.
    await this.persist({ [`questions.${index}`]: entry, currentIndex: index });
    if (this.destroyed || generation !== this.generation) return;

    this.send(this.questionStartMessage(false));
    this.nextWordAt = this.clock.now();
    this.readNext();
  }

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
    this.send(this.questionStartMessage(true));
    this.nextWordAt = this.clock.now();
    this.afterBonusReading();
  }

  /** Bonus text is sent whole; wait the same reading time before answers open. */
  afterBonusReading () {
    const delay = this.words.reduce((sum, word) => sum + wordDelayMs(word, this.settings.readingSpeed), 0);
    if (delay > 0) this.after(delay, () => this.readingDone());
    else this.readingDone();
  }

  /** Sends the next word, or ends the reading. */
  readNext () {
    if (this.wordIndex >= this.words.length) {
      this.readingDone();
      return;
    }
    const word = this.words[this.wordIndex];
    this.send({ type: 'word', word, index: this.wordIndex });
    this.wordIndex++;
    // Scheduled against the expected time, so delays don't add up.
    this.nextWordAt += wordDelayMs(word, this.settings.readingSpeed);
    this.after(Math.max(0, this.nextWordAt - this.clock.now()), () => this.readNext());
  }

  readingDone () {
    if (this.phase === 'reading') {
      this.phase = 'buzz-window';
      const seconds = this.settings.buzzSeconds;
      this.after(seconds * 1000, () => this.resolveTossup('no-buzz', ''), { deadline: true });
      this.send({ type: 'reading-done', kind: 'tossup', seconds });
    } else if (this.phase === 'bonus-reading') {
      this.phase = 'bonus-answering';
      const seconds = this.settings.bonusAnswerSeconds;
      this.after(seconds * 1000, () => this.resolveBonus('incorrect', ''), { deadline: true, grace: ANSWER_GRACE_MS });
      this.send({ type: 'reading-done', kind: 'bonus', seconds });
    }
  }

  buzz () {
    if (this.phase !== 'reading' && this.phase !== 'buzz-window') return;
    this.reportActivity();
    this.stopTimer();
    this.buzzWordIndex = this.wordIndex;
    this.phase = 'answering';
    const seconds = this.settings.answerSeconds;
    this.after(seconds * 1000, () => this.resolveTossup('incorrect', ''), { deadline: true, grace: ANSWER_GRACE_MS });
    this.send({ type: 'buzz-ack', seconds });
  }

  answer (text) {
    if (this.phase !== 'answering' && this.phase !== 'bonus-answering') return;
    if (typeof text !== 'string') return;
    this.reportActivity();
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
      this.after(seconds * 1000, () => bonus ? this.resolveBonus('incorrect', givenAnswer) : this.resolveTossup('incorrect', givenAnswer), { deadline: true, grace: ANSWER_GRACE_MS });
      this.send({ type: 'prompt', directedPrompt: this.directedPrompt, seconds });
      return;
    }

    const result = directive === 'accept' ? 'correct' : 'incorrect';
    if (bonus) this.resolveBonus(result, givenAnswer);
    else this.resolveTossup(result, givenAnswer);
  }

  /**
   * Records the tossup's result, then reads its boni (after a correct answer)
   * or moves on.
   * @param {'correct'|'incorrect'|'no-buzz'|'forfeited'} result
   */
  resolveTossup (result, givenAnswer, { advance = true } = {}) {
    this.stopTimer();
    const question = this.questions[this.index];
    const points = result === 'correct' ? this.settings.tossupPoints : 0;
    const entry = {
      ...this.attempt.questions[this.index],
      result,
      givenAnswer: givenAnswer ?? '',
      buzzWordIndex: this.buzzWordIndex,
      points,
      boni: []
    };
    if (this.prompted) entry.promptAnswer = this.promptAnswer;
    this.attempt.questions[this.index] = entry;
    this.attempt.score = computeScore(this.attempt.questions);

    const hasBoni = result === 'correct' && question.boni.length > 0;
    const set = { [`questions.${this.index}`]: entry, score: this.attempt.score };
    if (!hasBoni) {
      this.attempt.currentIndex = this.index + 1;
      set.currentIndex = this.attempt.currentIndex;
    }
    this.persist(set);
    this.phase = 'between';
    this.send({ type: 'result', kind: 'tossup', result, points, score: this.attempt.score });

    if (!advance) return;
    if (hasBoni) this.startBonus(0);
    else this.goBetween();
  }

  resolveBonus (result, givenAnswer, { advance = true } = {}) {
    this.stopTimer();
    const question = this.questions[this.index];
    const bonusIndex = this.bonusIndex;
    const points = result === 'correct' ? this.settings.bonusPoints : 0;
    const entry = { ...this.attempt.questions[this.index], boni: this.attempt.questions[this.index].boni.slice() };
    const record = { result, givenAnswer: givenAnswer ?? '', points };
    if (this.prompted) record.promptAnswer = this.promptAnswer;
    entry.boni[bonusIndex] = record;
    // A forfeit takes the rest of the chain with it.
    if (result === 'forfeited') {
      for (let i = bonusIndex + 1; i < question.boni.length; i++) {
        entry.boni[i] = { result: 'forfeited', givenAnswer: '', points: 0 };
      }
    }
    this.attempt.questions[this.index] = entry;
    this.attempt.score = computeScore(this.attempt.questions);

    const last = result === 'forfeited' || bonusIndex >= question.boni.length - 1;
    const set = { [`questions.${this.index}`]: entry, score: this.attempt.score };
    if (last) {
      this.attempt.currentIndex = this.index + 1;
      set.currentIndex = this.attempt.currentIndex;
    }
    this.persist(set);
    this.phase = 'between';
    this.send({ type: 'result', kind: 'bonus', bonusIndex, result, points, score: this.attempt.score });

    if (!advance) return;
    if (!last) this.startBonus(bonusIndex + 1);
    else this.goBetween();
  }

  /** Waits briefly before the next tossup, or finishes after the last. */
  goBetween () {
    this.stopTimer();
    const next = this.attempt.currentIndex ?? 0;
    if (next >= this.questions.length) {
      this.finish();
      return;
    }
    this.phase = 'between';
    this.after(BETWEEN_MS, () => this.startQuestion(next), { deadline: true });
  }

  next () {
    if (this.phase !== 'between' || !this.attempt) return;
    const next = this.attempt.currentIndex ?? 0;
    if (next >= this.questions.length) return;
    this.startQuestion(next);
  }

  finish () {
    this.stopTimer();
    this.clock.clearTimeout(this.heartbeatTimer);
    this.phase = 'finished';
    this.attempt.status = 'finished';
    this.attempt.finishedAt = new Date(this.clock.now());
    this.persist({ status: 'finished', finishedAt: this.attempt.finishedAt, score: this.attempt.score, currentIndex: this.attempt.currentIndex });
    this.send({ type: 'finished', score: this.attempt.score, status: 'finished' });
    if (!this.ws) this.destroy();
  }

  disqualify () {
    this.stopTimer();
    this.clock.clearTimeout(this.heartbeatTimer);
    this.phase = 'disqualified';
    this.attempt.status = 'disqualified';
    this.attempt.finishedAt = new Date(this.clock.now());
    this.persist({ status: 'disqualified', finishedAt: this.attempt.finishedAt, score: this.attempt.score });
    this.send({ type: 'finished', score: this.attempt.score, status: 'disqualified' });
    if (!this.ws) this.destroy();
  }

  // ---- violations -----------------------------------------------------------

  /**
   * Leaving the page forfeits the question in play; every violation outside
   * 'ready' and the end is counted, and reaching the limit disqualifies.
   */
  violation (kind, detail) {
    if (this.phase === 'ready' || !this.attempt) return; // nothing has begun yet
    const type = VIOLATION_KINDS.includes(kind) ? kind : 'other';
    const now = this.clock.now();
    const ended = this.phase === 'finished' || this.phase === 'disqualified';
    const inQuestion = QUESTION_PHASES.includes(this.phase);
    const counted = !ended && now - this.lastCountedViolationAt >= VIOLATION_DEBOUNCE_MS;
    const forfeits = inQuestion && FORFEIT_KINDS.includes(type);

    const record = { at: new Date(now), type, questionNumber: this.index + 1, phase: this.phase, counted, forfeited: forfeits };
    if (typeof detail === 'string' && detail) record.detail = detail.slice(0, MAX_VIOLATION_DETAIL_LENGTH);
    this.attempt.violations.push(record);
    if (counted) this.lastCountedViolationAt = now;

    const count = countedViolations(this.attempt);
    const max = violationLimit(this.settings, this.attempt);
    const disqualified = counted && count >= max;

    if (forfeits) {
      if (this.phase === 'bonus-reading' || this.phase === 'bonus-answering') {
        this.resolveBonus('forfeited', '', { advance: false });
      } else {
        this.resolveTossup('forfeited', '', { advance: false });
      }
    }
    this.persist({ violations: this.attempt.violations });
    this.send({ type: 'violation', count, max, forfeited: forfeits, disqualified });

    if (disqualified) this.disqualify();
    else if (forfeits) this.goBetween();
  }

  // ---- staff actions on a live session ----------------------------------------

  /** Allows more violations, and lets a disqualified player carry on. */
  reinstate (extraViolations) {
    if (!this.attempt) return;
    this.attempt.extraViolationsAllowed = (Number(this.attempt.extraViolationsAllowed) || 0) + extraViolations;
    const set = { extraViolationsAllowed: this.attempt.extraViolationsAllowed };
    const wasDisqualified = this.phase === 'disqualified';
    if (wasDisqualified) {
      this.attempt.status = 'in-progress';
      this.attempt.finishedAt = null;
      set.status = 'in-progress';
      set.finishedAt = null;
    }
    this.persist(set);
    if (wasDisqualified) {
      this.lastCountedViolationAt = -Infinity;
      this.startHeartbeat();
      this.goBetween();
    }
    this.send(this.stateMessage());
  }

  /**
   * A staff regrade while the attempt is live, so the in-memory score and the
   * saved one agree.
   * @returns {{ error: string } | { attempt: object }}
   */
  regrade (change) {
    if (!this.attempt) return { error: 'This attempt has not begun.' };
    if (QUESTION_PHASES.includes(this.phase) && change.questionIndex === this.index && change.bonusIndex === undefined &&
      !this.attempt.questions[this.index]?.result) {
      return { error: 'That question is still being played.' };
    }
    const result = applyRegrade(this.attempt, change, this.settings);
    if (result.error) return result;
    this.attempt.questions = result.questions;
    this.attempt.score = result.score;
    this.persist({ questions: result.questions, score: result.score });
    return { attempt: this.attempt };
  }

  /** Waits for every queued write (tests and shutdown). */
  flush () {
    return this.writes;
  }
}
