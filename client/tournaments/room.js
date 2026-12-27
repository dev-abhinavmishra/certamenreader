/* globals WebSocket */

// Team room screen: /tournaments/:id/room/:matchId
//
// Three teams at tables A, B and C get the same question at the same moment,
// word by word, over a websocket; the first seated player to buzz answers.
// The server runs the match and grades everything. This page draws the words
// (question-canvas.js), the tables and their buzzer lamps (tables.js), and
// sends buzzes, answers, team chat, defers and challenges.
//
// The `room` message is the truth: every one of them rebuilds the screen. The
// other messages are cues for the moments in between (a buzz lighting a lamp,
// a verdict flashing, a word arriving) and are always followed by a `room`.
//
// Seated players play under the same lockdown as the individual round screen
// (fullscreen, tab-outs reported). Coaches, substitutes and staff watch in the
// lockdown's spectator mode: copying and printing are blocked, nothing is
// reported. Leaving the page is only reported during questions (and the few
// seconds between them), never in the lobby or the challenge window.
//
// Nothing about the questions is written to the console or to storage, and a
// question's words are dropped as soon as its result arrives.

import account from '../accounts.js';
import audio from '../audio/index.js';
import { flipLayout, nudgeElement, setReveal } from '../utilities/motion.js';
import { createLockdown, fullscreenSupported } from './lockdown.js';
import { createCanvasPresenter, keepPresenterFresh } from './question-canvas.js';
import { createTables } from './tables.js';
import { syncClock, serverNow, formatCountdown, formatDateTime } from './shared.js';
import { revealPlainText, TEXT_REVEAL_KINDS } from '../utilities/text-reveal.js';

const PATH = window.location.pathname.match(/^\/tournaments\/([^/]+)\/room\/([^/]+)\/?$/);
const TOURNAMENT_ID = PATH ? decodeURIComponent(PATH[1]) : '';
const MATCH_ID = PATH ? decodeURIComponent(PATH[2]) : '';
const LOBBY_URL = TOURNAMENT_ID ? `/tournaments/${encodeURIComponent(TOURNAMENT_ID)}` : '/tournaments';

const QUESTION_PHASES = new Set(['reading', 'buzz-window', 'answering', 'bonus-reading', 'bonus-answering']);
const QUESTION_SCREEN_PHASES = new Set([...QUESTION_PHASES, 'between', 'paused']);
const ARMED_PHASES = new Set([...QUESTION_PHASES, 'between']);
const CHALLENGE_PHASES = new Set(['challenge-window', 'challenge-review']);
const TOSSUP_PHASES = new Set(['reading', 'buzz-window', 'answering']);
const BONUS_PHASES = new Set(['bonus-reading', 'bonus-answering']);
const PING_MS = 3000;
const RECONNECT_DELAYS_MS = [500, 1000, 2000, 4000, 8000];
const MAX_FAILED_FIRST_CONNECTS = 6;
const BUZZ_ACK_TIMEOUT_MS = 2000;
const MAX_QUEUED_VIOLATIONS = 20;
const ANSWER_MAX_LENGTH = 200;
const CHAT_MAX_LENGTH = 200;
const REASON_MAX_LENGTH = 500;
const MAX_CHALLENGES_PER_TEAM = 5;
const TOAST_MS = 6000;

const $ = id => document.getElementById(id);
const el = {
  main: $('main'),
  tournamentName: $('tournament-name'),
  roundName: $('round-name'),
  roomNumber: $('room-number'),
  watching: $('watching'),
  hdrQuestion: $('hdr-question'),
  hdrViolationsWrap: $('hdr-violations-wrap'),
  hdrViolations: $('hdr-violations'),
  conn: $('hdr-conn'),
  // lobby
  lobbyWhen: $('lobby-when'),
  lobbyCount: $('lobby-count'),
  lobbySub: $('lobby-sub'),
  lobbyRoom: $('lobby-room'),
  lobbyIntro: $('lobby-intro'),
  lobbySkeleton: $('lobby-skeleton'),
  lobbyRules: $('lobby-rules'),
  lineupNote: $('lineup-note'),
  gateNoFs: $('gate-nofs'),
  gateError: $('gate-error'),
  gate: $('gate'),
  gateDone: $('gate-done'),
  lobbyLink: $('lobby-link'),
  // question
  qLabel: $('q-label'),
  qPhase: $('q-phase'),
  surface: $('surface'),
  canvasWrap: $('canvas-wrap'),
  canvas: $('question-canvas'),
  readProgress: $('read-progress'),
  verdict: $('verdict'),
  verdictTitle: $('verdict-title'),
  verdictDetail: $('verdict-detail'),
  reveal: $('reveal'),
  revealText: $('reveal-text'),
  paused: $('paused'),
  concealed: $('concealed'),
  concealedWhy: $('concealed-why'),
  concealedReturn: $('concealed-return'),
  chat: $('chat'),
  chatHint: $('chat-hint'),
  chatLog: $('chat-log'),
  chatForm: $('chat-form'),
  chatInput: $('chat-input'),
  // challenge
  chIntro: $('ch-intro'),
  chClockLabel: $('ch-clock-label'),
  chClock: $('ch-clock'),
  chFree: $('ch-free'),
  chStatus: $('ch-status'),
  chLog: $('ch-log'),
  chFiled: $('ch-filed'),
  chQuota: $('ch-quota'),
  chDone: $('ch-done'),
  // finished / end
  finList: $('fin-list'),
  finNote: $('fin-note'),
  finLobby: $('fin-lobby'),
  endTitle: $('end-title'),
  endBody: $('end-body'),
  endLobby: $('end-lobby'),
  // bar
  bar: $('bar'),
  controls: $('controls'),
  actionMorph: $('action-morph'),
  callout: $('callout'),
  calloutCode: $('callout-code'),
  calloutMain: $('callout-main'),
  calloutSub: $('callout-sub'),
  countdown: $('countdown'),
  countdownLabel: $('countdown-label'),
  countdownBar: $('countdown-bar'),
  countdownText: $('countdown-text'),
  promptReveal: $('prompt-reveal'),
  prompt: $('prompt-text'),
  answerForm: $('answer-form'),
  answerInput: $('answer-input'),
  answerSubmit: $('answer-submit'),
  deferReveal: $('defer-reveal'),
  defer: $('defer'),
  deferLabel: $('defer-label'),
  deferOptions: $('defer-options'),
  buzz: $('buzz'),
  buzzWhyReveal: $('buzz-why-reveal'),
  buzzWhy: $('buzz-why'),
  offline: $('offline-note'),
  tables: $('tables'),
  live: $('live'),
  toast: $('toast'),
  // modals
  modal: $('violation-modal'),
  vmTitle: $('vm-title'),
  vmWhat: $('vm-what'),
  vmEffect: $('vm-effect'),
  vmCount: $('vm-count'),
  vmContinue: $('vm-continue'),
  cmModal: $('challenge-modal'),
  cmForm: $('challenge-form'),
  cmWhat: $('cm-what'),
  cmReason: $('cm-reason'),
  cmCount: $('cm-count'),
  cmError: $('cm-error'),
  cmCancel: $('cm-cancel')
};

el.lobbyLink.href = LOBBY_URL;
el.finLobby.href = LOBBY_URL;
el.endLobby.href = LOBBY_URL;

const state = {
  snap: null, // the latest `room` message
  over: false, // replaced or fatal error: no reconnecting, nothing more to show
  finished: false, // the match is over (the socket may stay open for rulings)
  finishedTables: null, // places from the `finished` message
  gatePassed: false, // a seated player pressed the gate button on this page load
  qKey: '', // the question on the canvas: number:kind:bonusIndex
  buzzPending: false,
  answer: null, // { kind } while the answer box is open
  answerSent: false, // the viewer sent an answer for the current attempt
  draft: null, // half-typed answer kept across a reconnect's replay
  challengeTarget: null,
  nextUp: '', // what follows the last result: 'Boni next', 'Next bonus', …
  screen: null
};

// ---------------------------------------------------------------------------
// Account, presenter, tables
// ---------------------------------------------------------------------------

const username = await account.getUsername().catch(() => null);
if (!username) {
  window.location.href = '/user/login?redirect=' + encodeURIComponent(window.location.pathname);
  throw new Error('A tournament room requires a signed-in account.');
}

// GPU-composited scaleX adapter for question-canvas.js progress updates.
const progressProxy = {
  style: {
    set width (val) {
      const pct = parseFloat(val) || 0;
      el.readProgress.style.transform = `scaleX(${Math.max(0, Math.min(1, pct / 100))})`;
    }
  }
};

const presenter = createCanvasPresenter({
  canvas: el.canvas,
  wrap: el.canvasWrap,
  progress: progressProxy
});
keepPresenterFresh(presenter, el.canvasWrap);

const tables = createTables(el.tables);

// ---------------------------------------------------------------------------
// Who the viewer is
// ---------------------------------------------------------------------------

function you () {
  return state.snap?.you || {};
}

function seated () {
  const y = you();
  return y.role === 'player' && Boolean(y.table) && Number(y.seat) >= 1;
}

function isMe (table, seat) {
  const y = you();
  return seated() && table === y.table && Number(seat) === Number(y.seat);
}

function canFileChallenges () {
  return ['player', 'substitute', 'coach'].includes(you().role);
}

function canFinishChallenges () {
  return (seated() && you().captain) || you().role === 'coach';
}

function tableOf (letter) {
  return (state.snap?.tables || []).find(t => t.table === letter) || null;
}

function teamLabel (letter) {
  const t = tableOf(letter);
  return t?.name ? `Table ${letter} (${t.name})` : `Table ${letter}`;
}

function seatName (table, seat) {
  return tableOf(table)?.seats?.[Number(seat) - 1]?.name || '';
}

function seatCode (table, seat) {
  return `${table || ''}${seat || ''}`;
}

function listTables (letters) {
  const names = letters.map(l => `Table ${l}`);
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

function bonusLabel (index, count) {
  const i = Number.isInteger(index) ? index + 1 : null;
  if (!i) return 'Bonus';
  return Number.isInteger(count) && count > 0 ? `Bonus ${i} of ${count}` : `Bonus ${i}`;
}

function questionKey (number, kind, bonusIndex) {
  return `${number || 0}:${kind || ''}:${kind === 'bonus' ? (bonusIndex ?? '') : ''}`;
}

// ---------------------------------------------------------------------------
// Lockdown: player mode for seated players, spectator mode for everyone else
// ---------------------------------------------------------------------------

let lockdown = null;
let lockdownKind = null;

function isTypingField (node) {
  return node === el.answerInput || node === el.cmReason;
}

function ensureLockdown () {
  const want = seated() ? 'player' : 'spectator';
  if (lockdownKind === want) return;
  lockdown?.stop();
  lockdown = want === 'player'
    ? createLockdown({
      onViolation: reportViolation,
      onConcealChange: refreshConcealed,
      isAnswerField: isTypingField,
      armed: false
    })
    : createLockdown({
      spectator: true,
      onConcealChange: refreshConcealed,
      isAnswerField: isTypingField
    });
  lockdownKind = want;
  if (!state.finished && !state.over) lockdown.start();
}

function syncArming () {
  if (!lockdown || lockdownKind !== 'player') return;
  const phase = state.snap?.phase;
  lockdown.setArmed(!state.finished && !state.over && !you().disqualified && ARMED_PHASES.has(phase));
}

function needsFullscreen () {
  return Boolean(lockdown?.requireFullscreen) && !lockdown.isFullscreen();
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function make (tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function announce (text) {
  el.live.textContent = '';
  setTimeout(() => { el.live.textContent = text; }, 30);
}

let toastTimer = null;
function toast (text, kind = 'info') {
  el.toast.textContent = text;
  el.toast.dataset.kind = kind;
  el.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.toast.hidden = true; }, TOAST_MS);
}

function playSound (sound) {
  if (!audio.soundEffects || !sound) return;
  try {
    sound.currentTime = 0;
    const p = sound.play();
    if (p && p.catch) p.catch(() => {});
  } catch (_e) { /* autoplay refused */ }
}

function isOpen () {
  return socket !== null && socket.readyState === WebSocket.OPEN;
}

function modalOpen () {
  return !el.modal.hidden || !el.cmModal.hidden;
}

function showScreen (name) {
  state.screen = name;
  for (const screen of ['lobby', 'question', 'challenge', 'finished', 'end']) $(`screen-${screen}`).hidden = screen !== name;
  el.bar.hidden = name !== 'question';
  el.main.dataset.screen = name;
}

// ---------------------------------------------------------------------------
// Header
// ---------------------------------------------------------------------------

const ROLE_NAMES = { coach: 'coach', substitute: 'substitute', staff: 'staff' };

function renderHeader () {
  const s = state.snap;
  if (!s) return;
  if (s.tournament?.name) el.tournamentName.textContent = s.tournament.name;
  el.roundName.textContent = s.round?.name || 'Tournament room';
  el.roomNumber.textContent = s.roomNumber ? `Room ${s.roomNumber}` : '';
  el.lobbyRoom.textContent = s.roomNumber || '';
  const n = s.questionNumber || 0;
  const of = s.round?.questionCount;
  el.hdrQuestion.textContent = n ? (of ? `${n} of ${of}` : String(n)) : '–';
  document.title = `${s.round?.name || 'Tournament room'}${s.roomNumber ? `, room ${s.roomNumber}` : ''} - Science Bowl Reader`;

  const y = you();
  const spectator = !seated();
  el.watching.hidden = !spectator || !y.role;
  if (spectator && y.role) {
    const role = ROLE_NAMES[y.role] || y.role;
    el.watching.textContent = y.table && y.role !== 'staff'
      ? `Watching as ${role}, Table ${y.table}`
      : `Watching as ${role}`;
  }
  el.hdrViolationsWrap.hidden = spectator;
  if (!spectator) {
    const used = Number(y.violations) || 0;
    const max = Number(y.maxViolations) || 0;
    el.hdrViolations.textContent = y.disqualified ? 'Disqualified' : max ? `${used} / ${max}` : String(used);
    el.hdrViolations.dataset.level = y.disqualified ? 'high' : !used ? 'none' : (max && max - used <= 1 ? 'high' : 'some');
  }
}

function setConnection (connState) {
  el.conn.dataset.state = connState;
  el.conn.textContent = {
    connecting: 'Connecting…',
    open: 'Connected',
    reconnecting: 'Reconnecting…',
    closed: 'Disconnected'
  }[connState];
  el.offline.hidden = connState === 'open' || state.over || state.finished;
  updateControls();
}

// ---------------------------------------------------------------------------
// Countdown (one at a time: buzz window, answer timer, bonus timer, between)
// ---------------------------------------------------------------------------

const countdown = { timer: null, deadline: 0, total: 0, onExpire: null, label: '' };

function startCountdown (label, seconds, onExpire = null) {
  stopCountdown();
  countdown.label = label;
  el.countdownLabel.textContent = label;
  el.countdown.hidden = false;
  if (!(seconds > 0)) {
    // Unknown (a snapshot without secondsLeft): the server keeps its own time.
    el.countdownText.textContent = '';
    el.countdownBar.style.transform = 'scaleX(0)';
    el.countdown.dataset.low = 'false';
    countdown.deadline = 0;
    return;
  }
  countdown.total = seconds * 1000;
  countdown.deadline = window.performance.now() + countdown.total;
  countdown.onExpire = onExpire;
  tickCountdown();
  countdown.timer = setInterval(tickCountdown, 100);
}

function secondsRemaining () {
  if (!countdown.deadline) return null;
  return Math.max(0, (countdown.deadline - window.performance.now()) / 1000);
}

function relabelCountdown (label, onExpire) {
  countdown.label = label;
  el.countdownLabel.textContent = label;
  if (onExpire !== undefined) countdown.onExpire = onExpire;
}

function tickCountdown () {
  const left = Math.max(0, countdown.deadline - window.performance.now());
  el.countdownText.textContent = `${(left / 1000).toFixed(1)}s`;
  const ratio = countdown.total > 0 ? Math.max(0, Math.min(1, left / countdown.total)) : 0;
  el.countdownBar.style.transform = `scaleX(${ratio})`;
  el.countdown.dataset.low = String(left < 3000);
  if (left <= 0) {
    const fn = countdown.onExpire;
    clearInterval(countdown.timer);
    countdown.timer = null;
    countdown.onExpire = null;
    if (fn) fn();
  }
}

function stopCountdown () {
  clearInterval(countdown.timer);
  countdown.timer = null;
  countdown.onExpire = null;
  countdown.deadline = 0;
  el.countdown.hidden = true;
}

// Separate clocks for the lobby (to startsAt) and the challenge panel.
let clockTimer = null;
function startClockTicker () {
  clearInterval(clockTimer);
  clockTimer = setInterval(tickClocks, 250);
  tickClocks();
}

let phaseDeadline = 0; // performance.now() deadline from the latest secondsLeft
function setPhaseDeadline (seconds) {
  phaseDeadline = Number.isFinite(seconds) && seconds !== null ? window.performance.now() + seconds * 1000 : 0;
}

function tickClocks () {
  const s = state.snap;
  if (!s) return;
  if (s.phase === 'lobby') {
    const starts = new Date(s.startsAt).getTime();
    if (!Number.isFinite(starts)) {
      el.lobbyCount.textContent = '–:––';
      return;
    }
    const ms = starts - serverNow();
    if (ms > 0) {
      el.lobbyWhen.textContent = 'Starts in';
      el.lobbyCount.textContent = formatCountdown(ms);
      el.lobbyCount.dataset.soon = String(ms < 60000);
    } else {
      el.lobbyWhen.textContent = 'Starting';
      el.lobbyCount.textContent = '0:00';
      el.lobbyCount.dataset.soon = 'true';
    }
  } else if (CHALLENGE_PHASES.has(s.phase)) {
    if (!phaseDeadline) {
      el.chClock.textContent = '–';
      return;
    }
    const ms = Math.max(0, phaseDeadline - window.performance.now());
    el.chClock.textContent = formatCountdown(ms);
    el.chClock.dataset.low = String(ms < 15000);
  }
}

// ---------------------------------------------------------------------------
// Callout: the big line over the tables saying what is happening
// ---------------------------------------------------------------------------

function callout (kind, { code = '', main = '', sub = '' } = {}) {
  el.callout.dataset.kind = kind;
  el.calloutCode.textContent = code;
  el.calloutCode.hidden = !code;
  el.calloutMain.textContent = main;
  el.calloutSub.textContent = sub;
  if (kind === 'buzz' || kind === 'correct' || kind === 'incorrect') {
    el.callout.removeAttribute('data-pop');
    void el.callout.offsetWidth; // eslint-disable-line no-void
    el.callout.dataset.pop = 'true';
  }
}

function idleCallout () {
  const s = state.snap;
  if (!s) return callout('idle');
  const phase = s.phase;
  if (phase === 'paused') {
    return callout('paused', { main: 'Paused', sub: '' });
  }
  if (phase === 'between') {
    return; // the last result stays up until the next question
  }
  if (BONUS_PHASES.has(phase)) {
    const letter = s.bonusTable;
    const answerer = s.answerer;
    const mine = letter && letter === you().table;
    const who = answerer ? `${seatCode(answerer.table, answerer.seat)} ${seatName(answerer.table, answerer.seat)}`.trim() : '';
    const sub = isMe(answerer?.table, answerer?.seat)
      ? 'You give the answer. Confer in the team chat.'
      : who ? `${who} gives the answer.` : '';
    return callout('bonus', {
      code: letter || '',
      main: mine ? `Your table's bonus, ${bonusLabel(s.bonusIndex, s.bonusCount).toLowerCase()}` : `${teamLabel(letter)} answers ${bonusLabel(s.bonusIndex, s.bonusCount).toLowerCase()}`,
      sub
    });
  }
  if (phase === 'answering' && s.buzz) {
    return showBuzzCallout(s.buzz.table, s.buzz.seat, seatName(s.buzz.table, s.buzz.seat));
  }
  if (TOSSUP_PHASES.has(phase)) {
    const out = (s.tables || []).filter(t => t.lockedOut).map(t => t.table);
    const sub = phase === 'buzz-window'
      ? 'Reading finished. Buzz now.'
      : out.length ? `${listTables(out)} out on this tossup.` : 'First buzz in the room answers.';
    return callout('reading', { main: `Tossup ${s.questionNumber}`, sub });
  }
  callout('idle');
}

function showBuzzCallout (table, seat, name) {
  const me = isMe(table, seat);
  callout('buzz', {
    code: seatCode(table, seat),
    main: me ? 'You buzzed' : (name || `Seat ${seatCode(table, seat)}`),
    sub: me ? 'Type your answer and press Enter.' : `${teamLabel(table)} is answering.`
  });
}

// ---------------------------------------------------------------------------
// Controls: buzz, answer, defer, chat
// ---------------------------------------------------------------------------

function buzzStatus () {
  const s = state.snap;
  const y = you();
  if (!s || !seated() || state.finished) return { show: false };
  if (!TOSSUP_PHASES.has(s.phase) || s.kind === 'bonus') {
    if (s.phase === 'between' || s.phase === 'paused') return { show: true, enabled: false, why: '' };
    return { show: false };
  }
  if (state.answer) return { show: false };
  const mine = tableOf(y.table);
  if (y.disqualified) return { show: true, enabled: false, why: 'You are disqualified from this match. Your team plays on.' };
  if (y.lockedOut) return { show: true, enabled: false, why: "You're locked out of this question. You can play again from the next tossup." };
  if (mine?.lockedOut) return { show: true, enabled: false, why: 'Your team is out on this tossup.' };
  if (s.phase === 'answering' && s.buzz) {
    return { show: true, enabled: false, why: isMe(s.buzz.table, s.buzz.seat) ? 'Answer sent. Waiting for the verdict.' : `${seatCode(s.buzz.table, s.buzz.seat)} is answering.` };
  }
  if (!isOpen()) return { show: true, enabled: false, why: 'Reconnecting…' };
  if (lockdown?.isConcealed()) return { show: true, enabled: false, why: 'Return to the question to buzz.' };
  if (modalOpen()) return { show: true, enabled: false, why: '' };
  if (state.buzzPending) return { show: true, enabled: false, why: '' };
  return { show: true, enabled: true, why: '' };
}

function syncRoomBarState (b) {
  if (!el.controls) return;
  let barState = 'idle';
  if (state.answer) barState = state.answer.kind === 'bonus' ? 'bonus-answering' : 'answering';
  else if (state.answerSent) barState = 'checking';
  else if (state.buzzPending) barState = 'buzz-pending';
  else if (b.show && b.enabled) barState = 'buzz-ready';
  else if (b.show && b.why) barState = 'locked';
  el.controls.dataset.barState = barState;
}

function updateControls ({ animate = true } = {}) {
  const b = buzzStatus();
  const buzzVisChanged = animate && el.buzz.hidden !== !b.show;
  const applyBuzz = () => {
    el.buzz.hidden = !b.show;
    el.buzz.disabled = !b.enabled;
    syncRoomBarState(b);
  };
  if (buzzVisChanged) flipLayout([el.actionMorph, el.controls], applyBuzz, { duration: 280 });
  else applyBuzz();

  const showWhy = Boolean(b.show && b.why);
  el.buzzWhy.textContent = b.why || '';
  setReveal(el.buzzWhyReveal, showWhy);

  const usable = isOpen() && !lockdown?.isConcealed() && !modalOpen();
  el.answerInput.disabled = !usable;
  el.answerSubmit.disabled = !usable;
  renderDefer();
  renderChatState();
}

let buzzAckTimer = null;

function buzz () {
  if (state.over || el.buzz.hidden || el.buzz.disabled) return;
  if (!send({ type: 'buzz' })) return;
  state.buzzPending = true;
  playSound(audio.buzz);
  updateControls();
  clearTimeout(buzzAckTimer);
  buzzAckTimer = setTimeout(() => {
    // No answer from the server (someone else was first, or it was lost):
    // let the player try again while the tossup is still open.
    state.buzzPending = false;
    updateControls();
  }, BUZZ_ACK_TIMEOUT_MS);
}

function openAnswer (kind, seconds, promptText = null) {
  const wasOpen = Boolean(state.answer);
  const hasPrompt = promptText !== null;
  state.answer = { kind };
  state.answerSent = false;
  state.buzzPending = false;
  clearTimeout(buzzAckTimer);
  flipLayout([el.actionMorph, el.controls], () => {
    el.answerForm.hidden = false;
    el.buzz.hidden = true;
    el.prompt.textContent = hasPrompt ? `Prompt: ${promptText}` : '';
    setReveal(el.promptReveal, hasPrompt);
    if (hasPrompt) el.answerInput.value = '';
    else if (state.draft) el.answerInput.value = state.draft;
    else if (!wasOpen) el.answerInput.value = '';
    state.draft = null;
    updateControls({ animate: false });
    if (!el.answerInput.disabled) el.answerInput.focus({ preventScroll: true });
  }, { duration: 280 });
  if (hasPrompt) nudgeElement(el.answerForm);
  const label = hasPrompt ? 'Prompt' : kind === 'bonus' ? 'Your bonus answer' : 'Your answer';
  if (seconds > 0) startCountdown(label, seconds, autoSubmit);
  else if (secondsRemaining() !== null) relabelCountdown(label, autoSubmit); // deferred to: same clock
  else startCountdown(label, 0);
  el.qPhase.textContent = 'Answer now';
  announce(`Answer now${seconds ? `, ${Math.round(seconds)} seconds` : ''}.`);
}

function closeAnswer () {
  if (!state.answer) return;
  state.answer = null;
  flipLayout([el.actionMorph, el.controls], () => {
    el.answerForm.hidden = true;
    el.prompt.textContent = '';
    setReveal(el.promptReveal, false);
    el.answerInput.value = '';
    if (countdown.onExpire === autoSubmit) countdown.onExpire = null;
    if (document.activeElement === el.answerInput) el.main.focus({ preventScroll: true });
    updateControls({ animate: false });
  }, { duration: 280 });
}

function autoSubmit () {
  // Time is up locally: send whatever was typed rather than lose it. The
  // server decides whether it arrived in time.
  if (state.answer && el.answerInput.value.trim()) submitAnswer();
}

function submitAnswer () {
  if (!state.answer) return;
  const text = el.answerInput.value.trim().slice(0, ANSWER_MAX_LENGTH);
  if (!send({ type: 'answer', text })) return;
  const kind = state.answer.kind;
  closeAnswer();
  state.answerSent = true;
  el.qPhase.textContent = 'Checking…';
  if (kind === 'tossup') callout('buzz', { code: seatCode(you().table, you().seat), main: 'Answer sent', sub: 'Waiting for the verdict.' });
  updateControls();
}

// Should the viewer's answer box be open, by the latest snapshot?
function answerWanted () {
  const s = state.snap;
  const y = you();
  if (!s || !seated() || y.lockedOut || y.disqualified) return null;
  if (s.phase === 'answering' && s.kind !== 'bonus' && s.buzz && isMe(s.buzz.table, s.buzz.seat)) return 'tossup';
  if (s.phase === 'bonus-answering' && s.bonusTable === y.table && s.answerer && isMe(s.answerer.table, s.answerer.seat)) return 'bonus';
  return null;
}

function syncAnswer () {
  const want = answerWanted();
  if (want && !state.answer && !state.answerSent) openAnswer(want, state.snap.secondsLeft);
  else if (!want && state.answer) closeAnswer();
}

// Defer: the acting captain passes the bonus answer to a teammate.
function renderDefer () {
  const s = state.snap;
  const y = you();
  const show = Boolean(s) && seated() && y.captain && !y.lockedOut && !y.disqualified &&
    BONUS_PHASES.has(s.phase) && s.bonusTable === y.table && !state.answerSent && isOpen();
  setReveal(el.deferReveal, show);
  if (!show) {
    el.deferOptions.replaceChildren();
    return;
  }
  const current = s.answerer && s.answerer.table === y.table ? Number(s.answerer.seat) : Number(y.seat);
  const mine = tableOf(y.table);
  const buttons = [];
  (mine?.seats || []).forEach((seat, i) => {
    const n = i + 1;
    if (!seat || n === current || n === Number(y.seat)) return;
    if (!seat.connected || seat.lockedOut || seat.disqualified) return;
    const b = make('button', 'btn btn-outline-primary rm-defer-btn');
    b.type = 'button';
    b.append(make('b', null, `${y.table}${n}`), ` ${seat.name || 'Teammate'}`);
    b.setAttribute('aria-label', `Pass the answer to seat ${y.table}${n}, ${seat.name || 'teammate'}`);
    b.addEventListener('click', () => sendDefer(n));
    buttons.push(b);
  });
  if (current !== Number(y.seat)) {
    const back = make('button', 'btn btn-primary rm-defer-btn', 'Take it back');
    back.type = 'button';
    back.addEventListener('click', () => sendDefer(Number(y.seat)));
    buttons.push(back);
  }
  el.deferLabel.textContent = current === Number(y.seat)
    ? (buttons.length ? 'Or pass the answer to' : 'No teammate can take this one')
    : `${y.table}${current} ${seatName(y.table, current)} is answering.`;
  el.deferOptions.replaceChildren(...buttons);
}

function sendDefer (seat) {
  send({ type: 'defer', seat });
}

// Team chat: the answering table's seated players, for one bonus at a time.
function chatAllowed () {
  const s = state.snap;
  const y = you();
  return Boolean(s) && seated() && BONUS_PHASES.has(s.phase) && s.bonusTable === y.table;
}

function renderChatState () {
  const open = chatAllowed();
  const wasHidden = el.chat.hidden;
  el.chat.hidden = !open;
  el.main.dataset.chat = String(open);
  if (!open) {
    el.chatLog.replaceChildren();
    el.chatInput.value = '';
    return;
  }
  const y = you();
  const blocked = y.lockedOut || y.disqualified;
  el.chatInput.disabled = blocked || !isOpen();
  el.chatHint.textContent = y.disqualified
    ? 'You are disqualified, so you cannot chat. Your team can still see the chat.'
    : y.lockedOut
      ? "You're locked out of this question, so you can't chat until it ends."
      : 'Only your table sees this. It closes when the bonus ends.';
  if (wasHidden) presenter.redraw();
}

function addChat (m) {
  if (!chatAllowed() || m.table !== you().table) return;
  const li = make('li', 'rm-chat-line');
  li.dataset.mine = String(isMe(m.table, m.seat));
  li.append(make('b', 'rm-chat-who', `${seatCode(m.table, m.seat)} ${m.name || ''}`.trim()), make('span', 'rm-chat-text', String(m.text ?? '')));
  el.chatLog.append(li);
  while (el.chatLog.children.length > 60) el.chatLog.firstElementChild.remove();
  el.chatLog.scrollTop = el.chatLog.scrollHeight;
}

el.chatForm.addEventListener('submit', e => {
  e.preventDefault();
  const text = el.chatInput.value.trim().slice(0, CHAT_MAX_LENGTH);
  if (!text || !chatAllowed()) return;
  if (send({ type: 'chat', text })) el.chatInput.value = '';
});

el.buzz.addEventListener('click', buzz);
el.answerForm.addEventListener('submit', e => {
  e.preventDefault();
  submitAnswer();
});

function typingTarget (node) {
  return node instanceof window.HTMLInputElement || node instanceof window.HTMLTextAreaElement ||
    node instanceof window.HTMLSelectElement || Boolean(node?.isContentEditable);
}

document.addEventListener('keydown', e => {
  if (state.over) return;
  if (!el.modal.hidden) {
    if (e.key === ' ') e.preventDefault();
    if (e.key === 'Enter' && document.activeElement !== el.vmContinue) {
      e.preventDefault();
      el.vmContinue.click();
    }
    return;
  }
  if (!el.cmModal.hidden) {
    if (e.key === 'Escape') closeChallengeModal();
    return;
  }
  if (typingTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === ' ' || e.code === 'Space') {
    if (!seated() || el.buzz.hidden) return;
    e.preventDefault();
    if (!e.repeat) buzz();
  }
});

// ---------------------------------------------------------------------------
// Concealment and violations
// ---------------------------------------------------------------------------

function refreshConcealed () {
  const concealed = Boolean(lockdown?.isConcealed());
  el.surface.dataset.concealed = String(concealed);
  el.concealed.hidden = !concealed;
  presenter.setHidden(concealed);
  const fs = needsFullscreen();
  el.concealedReturn.hidden = !(concealed && fs);
  el.concealedReturn.textContent = state.gatePassed ? 'Return to fullscreen' : 'Enter fullscreen';
  el.concealedWhy.textContent = !concealed
    ? ''
    : fs
      ? (state.gatePassed
          ? 'You are out of fullscreen. Return to fullscreen to see the question.'
          : 'Seated players play in fullscreen. Enter fullscreen to see the question.')
      : document.hasFocus() && document.visibilityState === 'visible'
        ? 'Hidden while a screenshot or print shortcut is active.'
        : 'This window is not focused. Click here to return.';
  renderGate();
  renderFullscreenNudge();
  updateControls();
  if (!concealed && state.answer && !modalOpen()) el.answerInput.focus({ preventScroll: true });
}

document.addEventListener('fullscreenchange', refreshConcealed);
document.addEventListener('webkitfullscreenchange', refreshConcealed);

async function goFullscreen () {
  if (!lockdown || lockdownKind !== 'player') return false;
  const ok = await lockdown.enterFullscreen();
  if (ok) state.gatePassed = true;
  refreshConcealed();
  return ok;
}

el.concealedReturn.addEventListener('click', goFullscreen);

const queuedViolations = [];

function reportViolation (kind, detail) {
  if (state.over || state.finished || !seated()) return;
  const message = { type: 'violation', kind, detail: String(detail || '').slice(0, 120) };
  if (!send(message)) {
    queuedViolations.push(message);
    if (queuedViolations.length > MAX_QUEUED_VIOLATIONS) queuedViolations.shift();
  }
}

function flushViolations () {
  while (queuedViolations.length && isOpen()) send(queuedViolations.shift());
}

const VIOLATION_TEXT = {
  hidden: 'This tab was hidden: you switched tabs or apps, minimised the window, or left the page.',
  blur: 'This window lost focus: you clicked into or switched to another window.',
  'fullscreen-exit': 'You were not in fullscreen during a question.',
  copy: 'A copy, save or screenshot attempt was detected.',
  print: 'A print attempt was detected.',
  devtools: 'Developer tools were used.'
};

function showViolationModal (m) {
  const local = lockdown?.lastReport?.();
  const recent = local && Date.now() - local.at < 15000 ? local : null;
  const used = Number(m.count) || 0;
  const max = Number(m.max) || 0;
  el.vmWhat.textContent = (recent && VIOLATION_TEXT[recent.kind]) ||
    'The server recorded a violation (for example, this page stopped answering its connection checks).';
  if (m.disqualified) {
    el.vmTitle.textContent = 'You are disqualified from this match';
    el.vmEffect.textContent = 'You can no longer buzz, answer or chat in this match. Your team plays on without you. ' +
      'If this was a mistake or outside your control, the organizer can review it and reinstate you.';
    el.vmCount.textContent = max ? `${used} of ${max} violations used.` : '';
  } else {
    el.vmTitle.textContent = m.lockedOut ? "You're out for this question" : 'Violation recorded';
    el.vmEffect.textContent = m.lockedOut
      ? "You can't buzz, answer or chat until this question and its boni are over. Your team plays on."
      : 'You are still in this question, but it counts toward disqualification.';
    const remaining = max - used;
    el.vmCount.textContent = !max
      ? `${used} violation${used === 1 ? '' : 's'} recorded.`
      : `${used} of ${max} violations used. ` + (remaining > 1
      ? `${remaining} more disqualify you from this match.`
      : remaining === 1
        ? 'One more disqualifies you from this match.'
        : 'Any further violation disqualifies you from this match.');
  }
  refreshModalButton();
  el.modal.hidden = false;
  updateControls();
  el.vmContinue.focus({ preventScroll: true });
}

function refreshModalButton () {
  el.vmContinue.textContent = needsFullscreen() && !you().disqualified
    ? 'Return to fullscreen and continue'
    : you().disqualified ? 'Keep watching' : 'Continue';
}

document.addEventListener('fullscreenchange', refreshModalButton);
document.addEventListener('webkitfullscreenchange', refreshModalButton);

el.vmContinue.addEventListener('click', async () => {
  if (needsFullscreen() && !you().disqualified) {
    const ok = await goFullscreen();
    if (!ok) {
      el.vmEffect.textContent = 'Fullscreen was blocked. Allow fullscreen for this site, then press the button again.';
      return;
    }
  }
  el.modal.hidden = true;
  refreshConcealed();
  if (!state.answer) el.main.focus({ preventScroll: true });
});

// ---------------------------------------------------------------------------
// Lobby
// ---------------------------------------------------------------------------

function li (text) {
  return make('li', null, text);
}

function renderLobby () {
  const s = state.snap;
  const y = you();
  const startsAt = new Date(s.startsAt);
  el.lobbySub.textContent = Number.isFinite(startsAt.getTime()) ? formatDateTime(startsAt) : '';
  const count = s.round?.questionCount;
  const mineName = tableOf(y.table)?.name;

  if (seated()) {
    el.lobbyIntro.textContent = `You're in seat ${seatCode(y.table, y.seat)}${mineName ? ` for ${mineName}` : ''}${y.captain ? ', and you are the captain' : ''}.`;
    const max = Number(y.maxViolations) || 0;
    el.lobbyRules.replaceChildren(
      li('Press Space or Buzz to interrupt, then type your answer and press Enter. A wrong answer puts your table out of that tossup.'),
      li('Confer on the bonus in the team chat; the captain answers or passes to a teammate.'),
      li(`Stay in fullscreen and on this tab. Leaving locks you out of the current question.${max ? ` ${max} violation${max === 1 ? '' : 's'} disqualify you from the match.` : ''}`),
      li('Copying, printing and screenshots are blocked or reported.'),
      count > 1 ? li(`After tossup ${count - 1} you can challenge any ruling so far.`) : null
    );
  } else {
    const role = ROLE_NAMES[y.role] || 'spectator';
    el.lobbyIntro.textContent = `You're watching this room as ${role === 'staff' ? 'staff' : `a ${role}`}. You can't buzz, answer or chat.` +
      (canFileChallenges() ? ' You can file challenges in the challenge window.' : '');
    el.lobbyRules.replaceChildren(
      li('Copying and printing are blocked on this page.'),
      count > 1 ? li(`The challenge window opens after tossup ${count - 1}.`) : null
    );
  }
  for (const node of [...el.lobbyRules.children]) if (!node.textContent) node.remove();

  el.lineupNote.replaceChildren();
  if (s.lineupsLocked) {
    el.lineupNote.append('Lineups are locked for this match.');
  } else {
    el.lineupNote.append(
      'Lineups can change until the match starts. ',
      Object.assign(make('a', 'tp-link', 'Change a lineup'), { href: LOBBY_URL }),
      '.'
    );
  }
  renderGate();
}

function renderGate () {
  const s = state.snap;
  const lobby = s?.phase === 'lobby';
  const player = seated() && !state.finished;
  const fs = fullscreenSupported();
  el.gateNoFs.hidden = !(lobby && player && !fs);
  const ready = state.gatePassed && !needsFullscreen();
  el.gate.hidden = !(lobby && player) || ready;
  el.gate.textContent = fs ? (state.gatePassed ? 'Return to fullscreen' : 'Enter fullscreen and take your seat') : 'Take your seat';
  el.gate.disabled = false;
  el.gateDone.hidden = !(lobby && player && ready);
}

el.gate.addEventListener('click', async () => {
  if (!seated()) return;
  el.gateError.hidden = true;
  if (fullscreenSupported()) {
    el.gate.disabled = true;
    const ok = await goFullscreen();
    el.gate.disabled = false;
    if (!ok) {
      el.gateError.textContent = 'Fullscreen was blocked. Allow fullscreen for this site and press the button again.';
      el.gateError.hidden = false;
      return;
    }
  } else {
    state.gatePassed = true;
  }
  renderGate();
  el.main.focus({ preventScroll: true });
});

// ---------------------------------------------------------------------------
// Challenge window
// ---------------------------------------------------------------------------

const RESULT_WORD = { correct: 'correct', incorrect: 'incorrect' };

function challengeButton (target) {
  const b = make('button', 'btn btn-sm btn-outline-secondary rm-ch-btn', 'Challenge');
  b.type = 'button';
  b.setAttribute('aria-label', `Challenge ${target.label}`);
  b.addEventListener('click', () => openChallengeModal(target));
  return b;
}

function responseLine (r) {
  const line = make('span', 'rm-resp');
  line.dataset.result = r.result || '';
  line.append(
    make('b', 'rm-resp-seat', seatCode(r.table, r.seat)),
    ` ${r.name || ''} `,
    make('q', 'rm-resp-text', r.text || '(no answer)'),
    ' ',
    make('span', 'rm-resp-result', RESULT_WORD[r.result] || r.result || '')
  );
  return line;
}

function myTeamChallengeCount () {
  const y = you();
  return (state.snap?.challenges || []).filter(c => c.by?.table && c.by.table === y.table).length;
}

function renderChallenge () {
  const s = state.snap;
  const y = you();
  const review = s.phase === 'challenge-review';
  const windowOpen = s.phase === 'challenge-window';
  const pending = (s.challenges || []).filter(c => c.status === 'pending').length;
  const used = myTeamChallengeCount();
  const canFile = windowOpen && canFileChallenges() && used < MAX_CHALLENGES_PER_TEAM && isOpen();

  el.chIntro.textContent = review
    ? `Staff are ruling on ${pending} pending challenge${pending === 1 ? '' : 's'}. The last tossup follows.`
    : canFileChallenges()
      ? 'Challenge any ruling so far: pick a tossup or bonus below and say why. Staff rule on each one.'
      : 'Players and coaches can challenge any ruling so far. Staff rule on each one.';
  el.chClockLabel.textContent = review ? 'Review ends in' : 'Window closes in';
  el.chFree.hidden = !seated();

  // Which tables are done.
  el.chStatus.replaceChildren(...(s.tables || []).map(t => {
    const chip = make('span', 'rm-ch-table');
    chip.dataset.done = String(Boolean(t.done));
    chip.append(make('b', null, t.table), ` ${t.name || ''} `, make('span', null, t.done ? 'done' : review ? '' : 'still deciding'));
    return chip;
  }));

  // Questions so far.
  const log = Array.isArray(s.log) ? s.log : [];
  if (!log.length) {
    el.chLog.replaceChildren(make('li', 'rm-empty', 'No questions have been played yet.'));
  } else {
    el.chLog.replaceChildren(...log.map(entry => {
      const item = make('li', 'rm-log-item');
      item.dataset.outcome = entry.outcome || '';
      const head = make('div', 'rm-log-head');
      head.append(
        make('span', 'rm-log-num', `Tossup ${entry.questionNumber}`),
        make('span', 'rm-log-outcome', entry.outcome === 'correct' ? `Table ${entry.table}` : 'Dead')
      );
      if (canFile) head.append(challengeButton({ questionNumber: entry.questionNumber, part: 'tossup', label: `tossup ${entry.questionNumber}` }));
      item.append(head);
      const buzzes = Array.isArray(entry.buzzes) ? entry.buzzes : [];
      const resp = make('div', 'rm-log-resps');
      if (buzzes.length) resp.append(...buzzes.map(responseLine));
      else resp.append(make('span', 'rm-resp rm-resp-none', 'No buzzes'));
      item.append(resp);
      const boni = Array.isArray(entry.boni) ? entry.boni : [];
      if (boni.length) {
        const list = make('ol', 'rm-log-boni');
        for (const b of boni) {
          const row = make('li', 'rm-log-bonus');
          row.append(make('span', 'rm-log-blabel', bonusLabel(b.bonusIndex)), responseLine(b));
          if (canFile) {
            row.append(challengeButton({
              questionNumber: entry.questionNumber,
              part: 'bonus',
              bonusIndex: b.bonusIndex,
              label: `tossup ${entry.questionNumber}, ${bonusLabel(b.bonusIndex).toLowerCase()}`
            }));
          }
          list.append(row);
        }
        item.append(list);
      }
      if (entry.answer) {
        const ans = make('p', 'rm-log-answer');
        ans.append(make('span', null, 'Answer '), make('b', null, entry.answer));
        item.append(ans);
      }
      return item;
    }));
  }

  renderFiled(el.chFiled, s.challenges);

  el.chQuota.textContent = !canFileChallenges()
    ? (y.role === 'staff' ? 'Staff rule on challenges from the organizer console.' : '')
    : `Your team has filed ${used} of ${MAX_CHALLENGES_PER_TEAM} challenges.`;
  const mine = tableOf(y.table);
  el.chDone.hidden = !(windowOpen && canFinishChallenges() && mine);
  el.chDone.disabled = Boolean(mine?.done) || !isOpen();
  el.chDone.textContent = mine?.done ? 'Your table is done' : 'No more challenges';
  renderFullscreenNudge();
}

function renderFiled (list, challenges) {
  const all = Array.isArray(challenges) ? challenges : [];
  if (!all.length) {
    list.replaceChildren(make('li', 'rm-empty', 'No challenges yet.'));
    return;
  }
  list.replaceChildren(...all.map(c => {
    const item = make('li', 'rm-filed-item');
    item.dataset.status = c.status || 'pending';
    const head = make('div', 'rm-filed-head');
    const what = c.part === 'bonus'
      ? `Tossup ${c.questionNumber}, ${bonusLabel(c.bonusIndex).toLowerCase()}`
      : `Tossup ${c.questionNumber}`;
    head.append(make('b', null, what), make('span', 'rm-status', { pending: 'Pending', accepted: 'Accepted', rejected: 'Rejected' }[c.status] || c.status || 'Pending'));
    const by = c.by || {};
    const who = make('p', 'rm-filed-by', `Filed by ${by.name || 'someone'}${by.table ? `, Table ${by.table}` : ''}${by.role === 'coach' ? ' coach' : ''}`);
    const reason = make('p', 'rm-filed-reason', c.reason || '');
    item.append(head, who, reason);
    if (c.note) item.append(make('p', 'rm-filed-note', `Ruling: ${c.note}`));
    return item;
  }));
}

// A seated player who left fullscreen to check a source gets a way back.
let nudge = null;
function renderFullscreenNudge () {
  if (!nudge) {
    nudge = make('button', 'btn btn-sm btn-primary rm-nudge', 'Return to fullscreen');
    nudge.type = 'button';
    nudge.addEventListener('click', goFullscreen);
    el.chFree.append(' ', nudge);
  }
  nudge.hidden = !(seated() && needsFullscreen());
}

function openChallengeModal (target) {
  state.challengeTarget = target;
  el.cmWhat.textContent = `You are challenging the ruling on ${target.label}.`;
  el.cmReason.value = '';
  el.cmCount.textContent = `0 / ${REASON_MAX_LENGTH}`;
  el.cmError.hidden = true;
  el.cmModal.hidden = false;
  updateControls();
  el.cmReason.focus({ preventScroll: true });
}

function closeChallengeModal () {
  el.cmModal.hidden = true;
  state.challengeTarget = null;
  updateControls();
}

el.cmReason.addEventListener('input', () => {
  el.cmCount.textContent = `${el.cmReason.value.length} / ${REASON_MAX_LENGTH}`;
});
el.cmCancel.addEventListener('click', closeChallengeModal);
el.cmForm.addEventListener('submit', e => {
  e.preventDefault();
  const target = state.challengeTarget;
  const reason = el.cmReason.value.trim().slice(0, REASON_MAX_LENGTH);
  if (!target) return closeChallengeModal();
  if (!reason) {
    el.cmError.textContent = 'Say why the ruling should change.';
    el.cmError.hidden = false;
    return;
  }
  const message = { type: 'challenge', questionNumber: target.questionNumber, part: target.part, reason };
  if (target.part === 'bonus') message.bonusIndex = target.bonusIndex;
  if (!send(message)) {
    el.cmError.textContent = 'Not connected. Wait for the connection to come back, then try again.';
    el.cmError.hidden = false;
    return;
  }
  closeChallengeModal();
  toast('Challenge filed. It appears in the list once the room records it.');
});

el.chDone.addEventListener('click', () => {
  if (send({ type: 'challenge-done' })) el.chDone.disabled = true;
});

// ---------------------------------------------------------------------------
// Finished
// ---------------------------------------------------------------------------

function placesFromScores (list) {
  const sorted = [...list].sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0));
  let place = 0;
  let last = null;
  return sorted.map((t, i) => {
    if (Number(t.score) !== last) {
      place = i + 1;
      last = Number(t.score);
    }
    return { ...t, place: t.place || place };
  });
}

function finalStandings () {
  if (state.finishedTables) return [...state.finishedTables].sort((a, b) => a.place - b.place);
  return placesFromScores((state.snap?.tables || []).map(t => ({ table: t.table, name: t.name, score: t.score })));
}

function placesMap () {
  if (!state.finished) return null;
  const map = {};
  for (const t of finalStandings()) map[t.table] = t.place;
  return map;
}

function renderFinished () {
  const standings = finalStandings();
  const scores = state.snap?.tables || [];
  el.finList.replaceChildren(...standings.map(t => {
    const item = make('li', 'rm-podium-item');
    item.dataset.place = String(t.place);
    item.dataset.mine = String(t.table === you().table);
    const live = scores.find(x => x.table === t.table);
    item.append(
      make('span', 'rm-podium-place', ['', '1st', '2nd', '3rd'][t.place] || `${t.place}th`),
      make('span', 'rm-podium-letter', t.table),
      make('span', 'rm-podium-name', t.name || `Table ${t.table}`),
      make('span', 'rm-podium-score', live ? live.score : t.score)
    );
    return item;
  }));
  const pending = (state.snap?.challenges || []).filter(c => c.status === 'pending').length;
  el.finNote.textContent = pending
    ? `${pending} challenge${pending === 1 ? ' is' : 's are'} still waiting for a ruling, so these scores can change. Rulings show here while this page is open.`
    : 'These scores are recorded. Standings appear on the tournament page.';
}

function enterFinished () {
  if (state.finished) return;
  state.finished = true;
  clearTimeout(buzzAckTimer);
  stopCountdown();
  presenter.clear();
  state.qKey = '';
  closeAnswer();
  el.modal.hidden = true;
  closeChallengeModal();
  lockdown?.stop();
  lockdown?.exitFullscreen();
  setConnection(isOpen() ? 'open' : 'closed');
}

// ---------------------------------------------------------------------------
// Replaced / fatal error
// ---------------------------------------------------------------------------

function showEnd (kind, detail) {
  if (state.over) return;
  state.over = true;
  clearTimeout(buzzAckTimer);
  clearTimeout(reconnectTimer);
  stopPing();
  stopCountdown();
  presenter.clear();
  state.qKey = '';
  closeAnswer();
  el.modal.hidden = true;
  el.cmModal.hidden = true;
  lockdown?.stop();
  lockdown?.exitFullscreen();
  if (socket) {
    const old = socket;
    socket = null;
    try { old.close(1000); } catch (_e) { /* already closed */ }
  }
  setConnection('closed');
  showScreen('end');
  el.bar.hidden = true;
  el.tables.parentElement.hidden = true; // the live tables would be stale
  if (kind === 'replaced') {
    el.endTitle.textContent = 'Room opened in another tab';
    el.endBody.textContent = 'This room was opened in another tab or window, so this one has been disconnected. Carry on in the other one; only one can be connected at a time.';
  } else {
    el.endTitle.textContent = 'This room cannot be opened';
    el.endBody.textContent = detail || 'Something went wrong. Go back to the tournament and try again.';
  }
  el.endLobby.focus({ preventScroll: true });
}

window.addEventListener('beforeunload', e => {
  const s = state.snap;
  if (!s || !seated() || state.over || state.finished || s.phase === 'lobby') return;
  lockdown?.expectTransition(1500); // the leave-page dialog takes focus
  e.preventDefault();
  e.returnValue = '';
});

// ---------------------------------------------------------------------------
// The snapshot: rebuild everything
// ---------------------------------------------------------------------------

function onRoom (m) {
  if (el.lobbySkeleton) el.lobbySkeleton.hidden = true;
  const previousPhase = state.snap?.phase;
  state.snap = m;
  syncClock(m.serverTime);
  setPhaseDeadline(m.secondsLeft);
  if (m.phase === 'finished') enterFinished();
  ensureLockdown();
  syncArming();
  renderHeader();

  const phase = m.phase;
  const key = questionKey(m.questionNumber, m.kind, m.bonusIndex);
  if (!QUESTION_PHASES.has(phase)) {
    // Nothing of a finished question stays on screen.
    if (state.qKey) presenter.clear();
    state.qKey = '';
    closeAnswer();
    state.answerSent = false;
  } else if (key !== state.qKey) {
    // A question we have not seen start: the server replays its start and the
    // words read so far right after this snapshot.
    presenter.clear();
    state.qKey = '';
    hideVerdict();
  }
  if (phase !== 'answering' && phase !== 'bonus-answering') state.buzzPending = false;
  if (m.buzz && !isMe(m.buzz.table, m.buzz.seat)) {
    state.buzzPending = false;
    clearTimeout(buzzAckTimer);
  }

  tables.render({
    tables: m.tables,
    phase,
    kind: m.kind,
    buzz: m.buzz,
    answerer: m.answerer,
    bonusTable: m.bonusTable,
    you: seated() ? { table: you().table, seat: you().seat } : null,
    yourTable: you().table || null,
    showBench: !seated() || phase === 'lobby',
    places: placesMap()
  });

  if (phase === 'lobby') {
    showScreen('lobby');
    renderLobby();
  } else if (CHALLENGE_PHASES.has(phase)) {
    showScreen('challenge');
    renderChallenge();
    if (previousPhase !== phase) announce(phase === 'challenge-window' ? 'Challenge window open.' : 'Staff are reviewing challenges.');
  } else if (phase === 'finished') {
    showScreen('finished');
    renderFinished();
  } else if (QUESTION_SCREEN_PHASES.has(phase)) {
    showScreen('question');
    renderQuestionScreen(m, previousPhase);
  }
  syncAnswer();
  refreshConcealed();
}

function renderQuestionScreen (m, previousPhase) {
  el.paused.hidden = m.phase !== 'paused';
  const n = m.questionNumber;
  if (m.kind === 'bonus') el.qLabel.textContent = `Tossup ${n}, ${bonusLabel(m.bonusIndex, m.bonusCount).toLowerCase()}`;
  else if (n) el.qLabel.textContent = `Tossup ${n}`;
  else el.qLabel.textContent = '';
  if (!state.answer && !state.answerSent) el.qPhase.textContent = phaseText(m);

  // The phase clock, from the server's secondsLeft.
  const seconds = m.secondsLeft;
  if (state.answer) {
    if (seconds > 0) {
      const left = secondsRemaining();
      if (left === null || Math.abs(left - seconds) > 1) startCountdown(countdown.label || 'Your answer', seconds, autoSubmit);
    }
  } else if (m.phase === 'buzz-window' || m.phase === 'answering' || m.phase === 'bonus-answering' || m.phase === 'between') {
    const label = m.phase === 'buzz-window'
      ? 'Buzz window'
      : m.phase === 'answering'
        ? `${seatCode(m.buzz?.table, m.buzz?.seat) || 'Player'} answering`
        : m.phase === 'between'
          ? 'Next tossup'
          : `${m.answerer ? seatCode(m.answerer.table, m.answerer.seat) : `Table ${m.bonusTable || ''}`} answering`;
    if (seconds > 0) {
      const left = secondsRemaining();
      if (previousPhase !== m.phase || left === null || Math.abs(left - seconds) > 1) startCountdown(label, seconds);
      else relabelCountdown(label);
    } else if (previousPhase !== m.phase) {
      stopCountdown();
    }
  } else {
    stopCountdown();
  }
  idleCallout();
}

function phaseText (m) {
  switch (m.phase) {
    case 'reading': return 'Reading…';
    case 'buzz-window': return 'Buzz now';
    case 'answering': return m.buzz ? `${seatCode(m.buzz.table, m.buzz.seat)} answering` : 'Answering';
    case 'bonus-reading': return `Reading the bonus for Table ${m.bonusTable || ''}`;
    case 'bonus-answering': return `Table ${m.bonusTable || ''} answering`;
    case 'between': return state.nextUp || 'Next tossup in a moment';
    case 'paused': return 'Paused';
    default: return '';
  }
}

function setVerdictVisible (open) {
  if (!el.verdict) return;
  el.verdict.dataset.open = open ? 'true' : 'false';
  el.verdict.setAttribute('aria-hidden', open ? 'false' : 'true');
}

let answerReveal = null;

function hideVerdict () {
  setVerdictVisible(false);
  el.verdictTitle.textContent = '';
  el.verdictDetail.textContent = '';
  el.reveal.hidden = true;
  answerReveal?.cancel();
  answerReveal = null;
  el.revealText.textContent = '';
}

// ---------------------------------------------------------------------------
// Events: animation cues on top of the snapshot
// ---------------------------------------------------------------------------

function onQuestionStart (m) {
  clearTimeout(buzzAckTimer);
  state.nextUp = '';
  const key = questionKey(m.questionNumber, m.kind, m.bonusIndex);
  const replay = key === state.qKey;
  state.draft = replay && state.answer ? el.answerInput.value : null;
  if (!replay) {
    state.answerSent = false;
    hideVerdict();
    if (m.kind !== 'bonus') {
      // A new tossup: anyone still away from the page is reported again.
      lockdown?.recheck?.();
    }
  }
  if (state.answer && !replay) closeAnswer();
  state.qKey = key;
  state.buzzPending = false;
  presenter.begin(m.totalWords, m.readingSpeed, m.kind === 'bonus' ? TEXT_REVEAL_KINDS.BONUS_QUESTION : TEXT_REVEAL_KINDS.TOSSUP_QUESTION);
  if (m.kind === 'bonus' && typeof m.fullQuestion === 'string') {
    m.fullQuestion.split(/\s+/).filter(Boolean).forEach((word, index) => presenter.addWord(word, index));
  }
  if (!replay) {
    stopCountdown();
    if (m.kind === 'bonus') {
      el.chatLog.replaceChildren();
      const letter = m.table || state.snap?.bonusTable;
      callout('bonus', {
        code: letter || '',
        main: letter === you().table && you().table ? `Your table's bonus, ${bonusLabel(m.bonusIndex, m.bonusCount).toLowerCase()}` : `${teamLabel(letter)} answers ${bonusLabel(m.bonusIndex, m.bonusCount).toLowerCase()}`,
        sub: 'Reading the bonus.'
      });
      el.qLabel.textContent = `Tossup ${m.questionNumber}, ${bonusLabel(m.bonusIndex, m.bonusCount).toLowerCase()}`;
      el.qPhase.textContent = `Reading the bonus for Table ${letter || ''}`;
      announce(`${bonusLabel(m.bonusIndex, m.bonusCount)} for Table ${letter || ''}. Reading.`);
    } else {
      callout('reading', { main: `Tossup ${m.questionNumber}`, sub: 'First buzz in the room answers.' });
      el.qLabel.textContent = `Tossup ${m.questionNumber}`;
      el.qPhase.textContent = 'Reading…';
      tables.clearLit();
      announce(`Tossup ${m.questionNumber}. Reading.`);
    }
  }
  updateControls();
}

function onReadingDone (m) {
  presenter.stopReading();
  if (m.kind === 'bonus') {
    const a = m.answerer;
    if (a && isMe(a.table, a.seat) && !you().lockedOut && !you().disqualified) {
      openAnswer('bonus', m.seconds);
    } else {
      startCountdown(`Table ${state.snap?.bonusTable || a?.table || ''} answering`, m.seconds);
      el.qPhase.textContent = a ? `${seatCode(a.table, a.seat)} answering` : 'Answering';
    }
  } else {
    startCountdown('Buzz window', m.seconds);
    el.qPhase.textContent = 'Buzz now';
    callout('reading', { main: `Tossup ${state.snap?.questionNumber || ''}`.trim(), sub: 'Reading finished. Buzz now.' });
    announce('Reading finished. Buzz now.');
  }
  updateControls();
}

function onBuzz (m) {
  presenter.stopReading();
  const me = isMe(m.table, m.seat);
  const lostRace = !me && state.buzzPending;
  if (!(me && state.buzzPending)) playSound(audio.buzz);
  state.buzzPending = false;
  clearTimeout(buzzAckTimer);
  tables.cueBuzz(m.table, m.seat);
  showBuzzCallout(m.table, m.seat, m.name);
  announce(`${seatCode(m.table, m.seat)}, ${m.name || ''}, buzzed.`);
  if (me) {
    openAnswer('tossup', m.seconds);
  } else {
    if (state.answer) closeAnswer();
    if (lostRace) nudgeElement(el.buzz);
    startCountdown(`${seatCode(m.table, m.seat)} answering`, m.seconds);
    el.qPhase.textContent = `${seatCode(m.table, m.seat)} answering`;
  }
  updateControls();
}

function onPrompt (m) {
  if (isMe(m.table, m.seat)) {
    openAnswer(state.snap?.kind === 'bonus' ? 'bonus' : 'tossup', m.seconds, m.directedPrompt || 'Be more specific.');
    callout('buzz', { code: seatCode(m.table, m.seat), main: 'Prompt', sub: 'Answer again, more specifically.' });
    return;
  }
  callout('buzz', {
    code: seatCode(m.table, m.seat),
    main: seatName(m.table, m.seat) || `Seat ${seatCode(m.table, m.seat)}`,
    sub: 'was prompted and is answering again.'
  });
  if (m.seconds > 0) startCountdown(`${seatCode(m.table, m.seat)} answering`, m.seconds);
}

function onAnswer (m) {
  const correct = m.result === 'correct';
  tables.cueVerdict(m.table, m.seat, m.result);
  playSound(correct ? audio.correct : audio.incorrect);
  const who = `${m.name || seatName(m.table, m.seat) || 'Player'}`;
  const label = m.kind === 'bonus' ? bonusLabel(m.bonusIndex, state.snap?.bonusCount) : 'Tossup';
  callout(correct ? 'correct' : 'incorrect', {
    code: seatCode(m.table, m.seat),
    main: m.text ? `“${m.text}”` : 'No answer',
    sub: `${who}: ${correct ? 'correct' : 'incorrect'}${m.kind === 'bonus' ? ` (${label.toLowerCase()})` : ''}.`
  });
  if (isMe(m.table, m.seat)) closeAnswer();
  stopCountdown();
  announce(`${seatCode(m.table, m.seat)} ${who} answered ${m.text || 'nothing'}: ${correct ? 'correct' : 'incorrect'}.`);
}

function onReadingResumed (m) {
  const out = Array.isArray(m.lockedTables) ? m.lockedTables : [];
  if (m.seconds > 0) {
    startCountdown('Buzz window', m.seconds);
    el.qPhase.textContent = 'Buzz now';
  } else {
    presenter.resume();
    el.qPhase.textContent = 'Reading…';
  }
  callout('reading', {
    main: `Tossup ${state.snap?.questionNumber || ''}`.trim(),
    sub: `${out.length ? `${listTables(out)} out. ` : ''}${m.seconds > 0 ? 'Buzz now.' : 'Reading resumes for the others.'}`
  });
  updateControls();
}

function onResult (m) {
  clearTimeout(buzzAckTimer);
  state.draft = null;
  state.qKey = '';
  presenter.clear(); // the question leaves the screen as soon as it is over
  closeAnswer();
  state.answerSent = false;
  state.buzzPending = false;
  stopCountdown();

  // Scores straight away; the snapshot that follows agrees.
  if (m.scores && state.snap?.tables) {
    for (const t of state.snap.tables) if (m.scores[t.table] !== undefined) t.score = m.scores[t.table];
    tables.render({
      tables: state.snap.tables,
      phase: 'between',
      kind: null,
      buzz: null,
      answerer: null,
      bonusTable: null,
      you: seated() ? { table: you().table, seat: you().seat } : null,
      yourTable: you().table || null,
      showBench: !seated(),
      places: null
    });
  }

  const points = Number(m.points) || 0;
  const count = Number(state.snap?.bonusCount) || 0;
  const total = Number(state.snap?.round?.questionCount) || 0;
  const last = total && Number(state.snap?.questionNumber) >= total;
  const challengeNext = total > 1 && Number(state.snap?.questionNumber) === total - 1;
  const afterTossup = last ? 'That was the last tossup' : challengeNext ? 'The challenge window is next' : 'Next tossup in a moment';
  state.nextUp = m.kind !== 'bonus'
    ? (m.outcome === 'correct' ? 'Bonus next' : afterTossup)
    : (count && Number.isInteger(m.bonusIndex) && m.bonusIndex + 1 < count ? 'Next bonus' : afterTossup);
  let title;
  let detail = '';
  if (m.kind === 'bonus') {
    const label = bonusLabel(m.bonusIndex, state.snap?.bonusCount);
    title = m.outcome === 'correct' ? `${label} correct` : `${label} missed`;
    detail = `${teamLabel(m.table)}${points ? `, ${points > 0 ? '+' : ''}${points} points` : ', no points'}.`;
  } else if (m.outcome === 'correct') {
    title = `Table ${m.table} takes it`;
    detail = `${seatCode(m.table, m.seat)} ${seatName(m.table, m.seat)}${points ? `, +${points} points` : ''}. Bonus follows.`;
  } else {
    title = 'Dead tossup';
    detail = 'No points.';
  }
  el.verdict.dataset.outcome = m.outcome === 'correct' ? 'correct' : m.outcome === 'dead' ? 'dead' : 'incorrect';
  el.verdictTitle.textContent = title;
  el.verdictDetail.textContent = detail;
  el.reveal.hidden = !m.answer;
  answerReveal?.cancel();
  answerReveal = m.answer ? revealPlainText(el.revealText, String(m.answer), { kind: TEXT_REVEAL_KINDS.REVEAL_ANSWER }) : null;
  if (!m.answer) el.revealText.textContent = '';
  setVerdictVisible(true);
  el.qPhase.textContent = '';
  if (m.kind !== 'bonus' && m.outcome !== 'correct') callout('idle', { main: 'Dead tossup', sub: `${state.nextUp}.` });
  el.chatLog.replaceChildren();
  announce(`${title}. ${detail}`);
  updateControls();
}

function onDefer (m) {
  tables.cueDefer(m.table, m.to);
  const y = you();
  if (state.snap) {
    state.snap.answerer = { table: m.table, seat: Number(m.to) };
  }
  if (m.table === y.table && seated()) {
    if (Number(m.to) === Number(y.seat) && state.snap?.phase === 'bonus-answering' && !y.lockedOut && !y.disqualified) {
      openAnswer('bonus', null);
      toast(y.captain ? 'You have the answer again.' : 'Your captain passed the answer to you.');
    } else if (Number(m.from) === Number(y.seat) && state.answer) {
      closeAnswer();
    }
  }
  if (!state.answer && secondsRemaining() !== null) relabelCountdown(`${seatCode(m.table, m.to)} answering`, null);
  announce(`Answer passed to ${seatCode(m.table, m.to)} ${seatName(m.table, m.to)}.`);
  idleCallout();
  updateControls();
}

function onLockout (m) {
  tables.cueLockout(m.table, m.seat);
  if (isMe(m.table, m.seat)) {
    closeAnswer();
    if (state.snap?.you) state.snap.you.lockedOut = true;
    updateControls();
  }
}

function onViolationMessage (m) {
  if (state.snap?.you) {
    state.snap.you.violations = m.count ?? state.snap.you.violations;
    state.snap.you.maxViolations = m.max ?? state.snap.you.maxViolations;
    if (m.lockedOut) state.snap.you.lockedOut = true;
    if (m.disqualified) state.snap.you.disqualified = true;
  }
  renderHeader();
  if (m.lockedOut || m.disqualified) closeAnswer();
  syncArming();
  showViolationModal(m);
}

function onChallengeFiled (m) {
  const s = state.snap;
  if (!s) return;
  s.challenges = Array.isArray(s.challenges) ? s.challenges : [];
  if (!s.challenges.some(c => c.id === m.id)) s.challenges.push({ ...m, status: 'pending' });
  const by = m.by || {};
  toast(`${by.name || 'Someone'}${by.table ? ` (Table ${by.table})` : ''} challenged tossup ${m.questionNumber}${m.part === 'bonus' ? `, ${bonusLabel(m.bonusIndex).toLowerCase()}` : ''}.`);
  if (CHALLENGE_PHASES.has(s.phase)) renderChallenge();
}

function onChallengeRuled (m) {
  const s = state.snap;
  if (!s) return;
  const c = (s.challenges || []).find(x => x.id === m.id);
  if (c) {
    c.status = m.decision;
    c.note = m.note;
  }
  if (m.scores && s.tables) {
    for (const t of s.tables) if (m.scores[t.table] !== undefined) t.score = m.scores[t.table];
  }
  const changes = (Array.isArray(m.adjustments) ? m.adjustments : [])
    .filter(a => Number(a.points))
    .map(a => `Table ${a.table} ${a.points > 0 ? '+' : ''}${a.points}`);
  const what = c ? `on tossup ${c.questionNumber}${c.part === 'bonus' ? `, ${bonusLabel(c.bonusIndex).toLowerCase()}` : ''}` : '';
  toast(`Challenge ${what} ${m.decision === 'accepted' ? 'accepted' : 'rejected'}${changes.length ? `: ${changes.join(', ')}` : ''}.`.replace(/\s+/g, ' '), m.decision === 'accepted' ? 'good' : 'info');
  tables.render({
    tables: s.tables,
    phase: s.phase,
    kind: s.kind,
    buzz: s.buzz,
    answerer: s.answerer,
    bonusTable: s.bonusTable,
    you: seated() ? { table: you().table, seat: you().seat } : null,
    yourTable: you().table || null,
    showBench: !seated() || s.phase === 'lobby',
    places: placesMap()
  });
  if (CHALLENGE_PHASES.has(s.phase)) renderChallenge();
  if (s.phase === 'finished') renderFinished();
}

function onFinished (m) {
  if (Array.isArray(m.tables)) {
    state.finishedTables = m.tables.map(t => ({ table: t.table, name: t.name, score: t.score, place: Number(t.place) || 0 }));
    if (state.snap?.tables) {
      for (const t of state.snap.tables) {
        const f = m.tables.find(x => x.table === t.table);
        if (f) t.score = f.score;
      }
    }
  }
  enterFinished();
  if (state.snap) {
    state.snap.phase = 'finished';
    onRoom(state.snap);
  }
  announce('The match is over.');
}

function handleMessage (m) {
  if (!m || typeof m.type !== 'string' || state.over) return;
  if (state.finished && !['room', 'challenge-ruled', 'finished', 'pong', 'error', 'replaced'].includes(m.type)) return;
  switch (m.type) {
    case 'room':
      everGotRoom = true;
      onRoom(m);
      break;
    case 'question-start':
      onQuestionStart(m);
      break;
    case 'word':
      if (state.qKey) presenter.addWord(String(m.word ?? ''), m.index, Boolean(m.instant));
      break;
    case 'reading-done':
      onReadingDone(m);
      break;
    case 'buzz':
      onBuzz(m);
      break;
    case 'prompt':
      onPrompt(m);
      break;
    case 'answer':
      onAnswer(m);
      break;
    case 'reading-resumed':
      onReadingResumed(m);
      break;
    case 'result':
      onResult(m);
      break;
    case 'defer':
      onDefer(m);
      break;
    case 'chat':
      addChat(m);
      break;
    case 'lockout':
      onLockout(m);
      break;
    case 'violation':
      onViolationMessage(m);
      break;
    case 'challenge-window':
      setPhaseDeadline(m.seconds);
      break;
    case 'challenge-filed':
      onChallengeFiled(m);
      break;
    case 'challenge-done':
      if (state.snap?.tables) {
        const t = tableOf(m.table);
        if (t) t.done = true;
        if (CHALLENGE_PHASES.has(state.snap.phase)) renderChallenge();
      }
      break;
    case 'challenge-review':
      setPhaseDeadline(m.seconds);
      break;
    case 'challenge-ruled':
      onChallengeRuled(m);
      break;
    case 'paused':
      el.paused.hidden = false;
      callout('paused', { main: 'Paused', sub: '' });
      announce('The match is paused.');
      break;
    case 'resumed':
      el.paused.hidden = true;
      callout('idle', { main: 'Resumed', sub: 'The next tossup is coming.' });
      announce('The match has resumed.');
      break;
    case 'finished':
      onFinished(m);
      break;
    case 'replaced':
      showEnd('replaced');
      break;
    case 'error':
      if (m.fatal === false) toast(String(m.error || 'That was not accepted.'), 'bad');
      else showEnd('error', String(m.error || ''));
      break;
    case 'pong':
      syncClock(m.serverTime);
      break;
  }
}

// ---------------------------------------------------------------------------
// Socket with automatic reconnect
// ---------------------------------------------------------------------------

let socket = null;
let pingTimer = null;
let reconnectTimer = null;
let reconnectAttempt = 0;
let everGotRoom = false;
let failedFirstConnects = 0;

function send (message) {
  if (!isOpen()) return false;
  try {
    socket.send(JSON.stringify(message));
    return true;
  } catch (_e) {
    return false;
  }
}

function startPing () {
  stopPing();
  pingTimer = setInterval(() => send({ type: 'ping' }), PING_MS);
}

function stopPing () {
  clearInterval(pingTimer);
  pingTimer = null;
}

function connect () {
  clearTimeout(reconnectTimer);
  reconnectTimer = null;
  if (state.over) return;
  const url = new URL('/tournament-ws', window.location.href);
  url.protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  url.hash = '';
  url.search = '';
  url.searchParams.set('tournamentId', TOURNAMENT_ID);
  url.searchParams.set('matchId', MATCH_ID);

  let ws;
  try {
    ws = new WebSocket(url);
  } catch (_e) {
    scheduleReconnect();
    return;
  }
  socket = ws;
  setConnection(reconnectAttempt ? 'reconnecting' : 'connecting');

  ws.addEventListener('open', () => {
    if (ws !== socket) return;
    reconnectAttempt = 0;
    setConnection('open');
    startPing();
    flushViolations();
  });
  ws.addEventListener('message', event => {
    if (ws !== socket) return;
    let message;
    try {
      message = JSON.parse(event.data);
    } catch (_e) {
      return;
    }
    handleMessage(message);
  });
  ws.addEventListener('close', () => {
    if (ws !== socket) return;
    socket = null;
    stopPing();
    if (state.over) return;
    clearTimeout(buzzAckTimer);
    state.buzzPending = false;
    if (state.finished) {
      setConnection('closed');
      return;
    }
    if (!everGotRoom && ++failedFirstConnects >= MAX_FAILED_FIRST_CONNECTS) {
      showEnd('error', 'Could not connect to this room. Check your connection, then go back to the tournament and try again.');
      return;
    }
    setConnection('reconnecting');
    scheduleReconnect();
  });
}

function scheduleReconnect () {
  if (state.over || reconnectTimer) return;
  const delay = RECONNECT_DELAYS_MS[Math.min(reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)];
  reconnectAttempt += 1;
  reconnectTimer = setTimeout(connect, delay + Math.random() * 300);
}

window.addEventListener('online', () => {
  if (!state.over && !state.finished && !socket) connect();
});

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

showScreen('lobby');
el.bar.hidden = true;
el.lobbyIntro.textContent = 'Connecting to the room…';
callout('idle');
startClockTicker();
if (!PATH) {
  showEnd('error', 'This is not a valid tournament room link.');
} else {
  connect();
}
