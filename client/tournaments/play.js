/* globals WebSocket */

// Tournament round screen: /tournaments/:id/play/:roundId
//
// The server reads the packet one word at a time over a websocket and grades
// every answer; this page only draws the words, sends buzzes and answers, and
// shows correct / incorrect and the score. It never receives a full question
// or an answer line. The guards against leaking or looking things up live in
// lockdown.js; see the comment there for what they can and cannot do.
//
// Nothing about the questions is written to the console, to storage, or kept
// after the question's result arrives.

import account from '../accounts.js';
import audio from '../audio/index.js';
import { flipLayout, nudgeElement, setReveal } from '../utilities/motion.js';
import { createLockdown, fullscreenSupported } from './lockdown.js';
import { createCanvasPresenter, keepPresenterFresh } from './question-canvas.js';

const PATH = window.location.pathname.match(/^\/tournaments\/([^/]+)\/play\/([^/]+)\/?$/);
const TOURNAMENT_ID = PATH ? decodeURIComponent(PATH[1]) : '';
const ROUND_ID = PATH ? decodeURIComponent(PATH[2]) : '';
const LOBBY_URL = TOURNAMENT_ID ? `/tournaments/${encodeURIComponent(TOURNAMENT_ID)}` : '/tournaments';

const IN_PROGRESS = new Set(['reading', 'buzz-window', 'answering', 'bonus-reading', 'bonus-answering', 'between']);
const PING_MS = 3000;
const RECONNECT_DELAYS_MS = [500, 1000, 2000, 4000, 8000];
const MAX_FAILED_FIRST_CONNECTS = 6;
const BUZZ_ACK_TIMEOUT_MS = 2000;
const NEXT_REVEAL_DELAY_MS = 1500; // after a correct tossup or a bonus, more bonuses may follow
const MAX_QUEUED_VIOLATIONS = 20;
const ANSWER_MAX_LENGTH = 200;

const $ = id => document.getElementById(id);
const el = {
  main: $('main'),
  tournamentName: $('tournament-name'),
  roundName: $('round-name'),
  hdrQuestion: $('hdr-question'),
  hdrScore: $('hdr-score'),
  hdrViolations: $('hdr-violations'),
  conn: $('hdr-conn'),
  gateTitle: $('gate-title'),
  gateStatus: $('gate-status'),
  gateSkeleton: $('gate-skeleton'),
  gateMaxText: $('gate-max-text'),
  gateNoFs: $('gate-nofs'),
  gateError: $('gate-error'),
  gateLobby: $('gate-lobby'),
  begin: $('begin'),
  qLabel: $('q-label'),
  qPhase: $('q-phase'),
  surface: $('surface'),
  canvasWrap: $('canvas-wrap'),
  canvas: $('question-canvas'),
  readProgress: $('read-progress'),
  concealed: $('concealed'),
  concealedWhy: $('concealed-why'),
  concealedReturn: $('concealed-return'),
  feedback: $('feedback'),
  fbResult: $('fb-result'),
  fbPoints: $('fb-points'),
  controls: $('controls'),
  actionMorph: $('action-morph'),
  countdown: $('countdown'),
  countdownLabel: $('countdown-label'),
  countdownBar: $('countdown-bar'),
  countdownText: $('countdown-text'),
  promptReveal: $('prompt-reveal'),
  prompt: $('prompt-text'),
  answerForm: $('answer-form'),
  answerInput: $('answer-input'),
  buzz: $('buzz'),
  nextRow: $('next-row'),
  next: $('next'),
  offline: $('offline-note'),
  endTitle: $('end-title'),
  endScore: $('end-score'),
  endBody: $('end-body'),
  endLobby: $('end-lobby'),
  live: $('live'),
  modal: $('violation-modal'),
  vmTitle: $('vm-title'),
  vmWhat: $('vm-what'),
  vmForfeit: $('vm-forfeit'),
  vmCount: $('vm-count'),
  vmContinue: $('vm-continue')
};

el.gateLobby.href = LOBBY_URL;
el.endLobby.href = LOBBY_URL;

const game = {
  phase: null,
  roundName: '',
  questionCount: 0,
  questionNumber: 0,
  score: 0,
  violations: 0,
  maxViolations: 0,
  mode: 'text',
  answerMode: 'text',
  gateMode: null, // 'ready' | 'resume'
  entered: false, // the player pressed begin/continue on this page load: lockdown is on
  over: false, // finished, disqualified, replaced or fatal error: no reconnecting
  kind: null, // 'tossup' | 'bonus' for the question on screen
  canBuzz: false,
  buzzPending: false,
  answering: false
};

// The question is drawn on a canvas by question-canvas.js; see the comment
// there for why. Mode seam: everything below talks to the question through
// `presenter` (begin / addWord / stopReading / clear / setHidden). A voice
// round would supply a presenter that plays the server's audio for each
// question instead of drawing it, and replace the typed answer form
// (openAnswer / submitAnswer) with one that records speech. Voice rounds are
// refused in onState for now.

// ---------------------------------------------------------------------------
// Account, lockdown, presenter
// ---------------------------------------------------------------------------

const username = await account.getUsername().catch(() => null);
if (!username) {
  window.location.href = '/user/login?redirect=' + encodeURIComponent(window.location.pathname);
  throw new Error('A tournament round requires a signed-in account.');
}

const lockdown = createLockdown({
  onViolation: reportViolation,
  onConcealChange: refreshConcealed,
  isAnswerField: node => node === el.answerInput
});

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

// ---------------------------------------------------------------------------
// Small UI helpers
// ---------------------------------------------------------------------------

function showScreen (name) {
  for (const screen of ['gate', 'play', 'end']) $(`screen-${screen}`).hidden = screen !== name;
}

function announce (text) {
  el.live.textContent = '';
  setTimeout(() => { el.live.textContent = text; }, 30);
}

function setPhaseText (text) {
  el.qPhase.textContent = text;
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

function renderHeader () {
  el.roundName.textContent = game.roundName || 'Tournament round';
  const n = game.questionNumber || '–';
  el.hdrQuestion.textContent = game.questionCount ? `${n} of ${game.questionCount}` : String(n);
  el.hdrScore.textContent = String(game.score);
  el.hdrViolations.textContent = game.maxViolations ? `${game.violations} / ${game.maxViolations}` : String(game.violations);
  el.hdrViolations.dataset.level = !game.violations
    ? 'none'
    : (game.maxViolations && game.maxViolations - game.violations <= 1 ? 'high' : 'some');
  if (game.maxViolations) {
    el.gateMaxText.textContent = `${game.maxViolations} violation${game.maxViolations === 1 ? '' : 's'} disqualify you from the round.`;
  }
  if (game.roundName) document.title = `${game.roundName} - Certamen Reader`;
}

function setConnection (state) {
  el.conn.dataset.state = state;
  el.conn.textContent = {
    connecting: 'Connecting…',
    open: 'Connected',
    reconnecting: 'Reconnecting…',
    closed: 'Disconnected'
  }[state];
  el.offline.hidden = state === 'open' || !game.entered || game.over;
  if (!game.entered && !game.over && game.gateMode) el.begin.disabled = state !== 'open';
  updateControls();
}

function modalOpen () {
  return !el.modal.hidden;
}

function setFeedbackVisible (open) {
  if (!el.feedback) return;
  el.feedback.dataset.open = open ? 'true' : 'false';
  el.feedback.setAttribute('aria-hidden', open ? 'false' : 'true');
}

function syncBarState () {
  if (!el.controls) return;
  let stateName = 'idle';
  if (game.answering) stateName = 'answering';
  else if (!el.nextRow.hidden) stateName = 'between';
  else if (game.buzzPending) stateName = 'buzz-pending';
  else if (game.canBuzz && !el.buzz.disabled) stateName = 'buzz-ready';
  else if (game.kind === 'bonus') stateName = 'bonus-reading';
  el.controls.dataset.barState = stateName;
}

function morphControls (mutate) {
  flipLayout([el.actionMorph, el.controls], () => {
    mutate();
    syncBarState();
  }, { duration: 280 });
}

function updateControls () {
  const usable = isOpen() && !lockdown.isConcealed() && !modalOpen();
  el.buzz.disabled = !(game.canBuzz && !game.buzzPending && usable);
  el.answerInput.disabled = !usable;
  el.answerForm.querySelector('button').disabled = !usable;
  el.next.disabled = !isOpen();
  syncBarState();
}

// ---------------------------------------------------------------------------
// Countdown
// ---------------------------------------------------------------------------

const countdown = { timer: null, deadline: 0, total: 0, onExpire: null };

function startCountdown (label, seconds, onExpire = null) {
  stopCountdown();
  el.countdownLabel.textContent = label;
  el.countdown.hidden = false;
  if (!(seconds > 0)) {
    // Unknown after a reconnect: the server still enforces its own deadline.
    el.countdownText.textContent = '';
    el.countdownBar.style.transform = 'scaleX(0)';
    el.countdown.dataset.low = 'false';
    return;
  }
  countdown.total = seconds * 1000;
  countdown.deadline = window.performance.now() + countdown.total;
  countdown.onExpire = onExpire;
  tickCountdown();
  countdown.timer = setInterval(tickCountdown, 100);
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
  el.countdown.hidden = true;
}

// ---------------------------------------------------------------------------
// Buzz / answer / next
// ---------------------------------------------------------------------------

let buzzAckTimer = null;
let nextTimer = null;

function buzz () {
  if (!game.entered || game.over || el.buzz.disabled) return;
  if (!send({ type: 'buzz' })) return;
  game.buzzPending = true;
  playSound(audio.buzz);
  updateControls();
  clearTimeout(buzzAckTimer);
  buzzAckTimer = setTimeout(() => {
    // No acknowledgement (too late, or lost): let the player try again while
    // the server still says the tossup is open.
    game.buzzPending = false;
    updateControls();
  }, BUZZ_ACK_TIMEOUT_MS);
}

function openAnswer (seconds, promptText) {
  const hasPrompt = promptText !== undefined && promptText !== null;
  game.answering = true;
  game.canBuzz = false;
  game.buzzPending = false;
  clearTimeout(buzzAckTimer);
  morphControls(() => {
    el.buzz.hidden = true;
    el.nextRow.hidden = true;
    el.answerForm.hidden = false;
    el.prompt.textContent = hasPrompt ? `Prompt: ${promptText}` : '';
    setReveal(el.promptReveal, hasPrompt);
    if (hasPrompt) el.answerInput.value = '';
    else if (draftAnswer) el.answerInput.value = draftAnswer;
    draftAnswer = null;
    updateControls();
    if (!el.answerInput.disabled) el.answerInput.focus({ preventScroll: true });
  });
  if (hasPrompt) nudgeElement(el.answerForm);
  startCountdown(hasPrompt ? 'Prompt' : 'Answer', seconds, autoSubmit);
  setPhaseText('Answer now');
  announce(`Answer now${seconds ? `, ${seconds} seconds` : ''}.`);
}

function closeAnswer () {
  game.answering = false;
  morphControls(() => {
    el.answerForm.hidden = true;
    el.prompt.textContent = '';
    setReveal(el.promptReveal, false);
    el.answerInput.value = '';
    syncBuzzVisibility();
  });
}

function syncBuzzVisibility () {
  el.buzz.hidden = game.answering || !el.nextRow.hidden || game.kind === 'bonus';
}

function autoSubmit () {
  // Time is up locally: send whatever was typed rather than lose it. The
  // server has the final say on whether it arrived in time.
  if (game.answering && el.answerInput.value.trim()) submitAnswer();
}

function submitAnswer () {
  if (!game.answering) return;
  const text = el.answerInput.value.trim().slice(0, ANSWER_MAX_LENGTH);
  if (!send({ type: 'answer', text })) return;
  closeAnswer();
  stopCountdown();
  el.buzz.disabled = true;
  if (el.controls) el.controls.dataset.barState = 'checking';
  setPhaseText('Checking…');
  el.main.focus({ preventScroll: true });
}

function showNext () {
  clearTimeout(nextTimer);
  if (game.over || game.answering) return;
  game.phase = 'between';
  if (game.questionCount && game.questionNumber >= game.questionCount) {
    setPhaseText('Last question done. Finishing…');
    return;
  }
  morphControls(() => {
    el.nextRow.hidden = false;
    syncBuzzVisibility();
    updateControls();
  });
}

function hideNext () {
  clearTimeout(nextTimer);
  morphControls(() => {
    el.nextRow.hidden = true;
    syncBuzzVisibility();
  });
}

function sendNext () {
  if (el.nextRow.hidden || game.over) return;
  if (send({ type: 'next' })) {
    hideNext();
    setPhaseText('Next question…');
  }
}

el.buzz.addEventListener('click', buzz);
el.next.addEventListener('click', sendNext);
el.answerForm.addEventListener('submit', e => {
  e.preventDefault();
  submitAnswer();
});

document.addEventListener('keydown', e => {
  if (!game.entered || game.over) return;
  if (modalOpen()) {
    if (e.key === ' ') e.preventDefault();
    if (e.key === 'Enter' && document.activeElement !== el.vmContinue) {
      e.preventDefault();
      el.vmContinue.click();
    }
    return;
  }
  if (e.target === el.answerInput || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === ' ' || e.code === 'Space') {
    e.preventDefault();
    if (!e.repeat) buzz();
  } else if (e.key === 'n' || e.key === 'N') {
    sendNext();
  } else if (e.key === 'Enter' && !el.nextRow.hidden && !(e.target instanceof window.HTMLButtonElement)) {
    e.preventDefault();
    sendNext();
  }
});

// ---------------------------------------------------------------------------
// Concealment and violations
// ---------------------------------------------------------------------------

function refreshConcealed () {
  const concealed = lockdown.isConcealed();
  el.surface.dataset.concealed = String(concealed);
  el.concealed.hidden = !concealed;
  presenter.setHidden(concealed);
  const needsFullscreen = lockdown.requireFullscreen && !lockdown.isFullscreen();
  el.concealedReturn.hidden = !(concealed && needsFullscreen);
  el.concealedWhy.textContent = !concealed
    ? ''
    : needsFullscreen
      ? 'You are out of fullscreen. Return to fullscreen to see the question.'
      : document.hasFocus() && document.visibilityState === 'visible'
        ? 'Hidden while a screenshot or print shortcut is active.'
        : 'This window is not focused. Click here to return.';
  updateControls();
  if (!concealed && game.answering && !modalOpen()) el.answerInput.focus({ preventScroll: true });
}

document.addEventListener('fullscreenchange', refreshConcealed);
document.addEventListener('webkitfullscreenchange', refreshConcealed);

el.concealedReturn.addEventListener('click', async () => {
  await lockdown.enterFullscreen();
  refreshConcealed();
});

const queuedViolations = [];

function reportViolation (kind, detail) {
  if (!game.entered || game.over) return;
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
  'fullscreen-exit': 'You left fullscreen.',
  copy: 'A copy, save or screenshot attempt was detected.',
  print: 'A print attempt was detected.',
  devtools: 'Developer tools were used, or the page was tampered with.'
};

function showViolationModal (m) {
  const local = lockdown.lastReport();
  const recent = local && Date.now() - local.at < 15000 ? local : null;
  el.vmTitle.textContent = m.forfeited ? 'Question forfeited' : 'Violation recorded';
  el.vmWhat.textContent = (recent && VIOLATION_TEXT[recent.kind]) ||
    'The server recorded a violation (for example, this page stopped responding to its connection checks).';
  el.vmForfeit.textContent = m.forfeited
    ? 'The question in progress was forfeited: it scores 0 and its bonuses will not be read.'
    : 'No question was forfeited, but the organizer can see this in the round record.';
  const remaining = (Number(m.max) || 0) - (Number(m.count) || 0);
  el.vmCount.textContent = `${m.count} of ${m.max} violations used. ` + (remaining > 1
    ? `${remaining} more will disqualify you from this round.`
    : remaining === 1
      ? 'One more will disqualify you from this round.'
      : 'Any further violation will disqualify you from this round.');
  refreshModalButton();
  el.modal.hidden = false;
  updateControls();
  el.vmContinue.focus({ preventScroll: true });
}

function refreshModalButton () {
  el.vmContinue.textContent = lockdown.requireFullscreen && !lockdown.isFullscreen()
    ? 'Return to fullscreen and continue'
    : 'Continue';
}

document.addEventListener('fullscreenchange', refreshModalButton);
document.addEventListener('webkitfullscreenchange', refreshModalButton);

el.vmContinue.addEventListener('click', async () => {
  if (lockdown.requireFullscreen && !lockdown.isFullscreen()) {
    const ok = await lockdown.enterFullscreen();
    if (!ok) {
      el.vmForfeit.textContent = 'Fullscreen was blocked. Allow fullscreen for this site, then press the button again.';
      return;
    }
  }
  el.modal.hidden = true;
  refreshConcealed();
  if (!game.answering) el.main.focus({ preventScroll: true });
});

// ---------------------------------------------------------------------------
// Screens
// ---------------------------------------------------------------------------

function showGate (mode) {
  game.gateMode = mode;
  if (el.gateSkeleton) el.gateSkeleton.hidden = true;
  showScreen('gate');
  const fs = fullscreenSupported();
  el.gateNoFs.hidden = fs;
  if (mode === 'ready') {
    el.gateTitle.textContent = 'Before you begin';
    el.begin.textContent = fs ? 'Enter fullscreen and begin' : 'Begin round';
    el.gateStatus.textContent = `${game.roundName || 'This round'}${game.questionCount ? `: ${game.questionCount} tossups` : ''}. The clock starts when you begin and does not pause.`;
  } else {
    el.gateTitle.textContent = 'Your round is in progress';
    el.begin.textContent = fs ? 'Re-enter fullscreen and continue' : 'Continue round';
    el.gateStatus.textContent = `The round clock kept running. You are on question ${game.questionNumber || '–'}${game.questionCount ? ` of ${game.questionCount}` : ''}.`;
  }
  el.begin.disabled = !isOpen();
}

function showGateError (text) {
  el.gateError.textContent = text;
  el.gateError.hidden = !text;
}

el.begin.addEventListener('click', async () => {
  if (game.entered || game.over || el.begin.disabled) return;
  el.begin.disabled = true;
  showGateError('');
  if (fullscreenSupported()) {
    const ok = await lockdown.enterFullscreen();
    if (!ok) {
      showGateError('Fullscreen was blocked. Allow fullscreen for this site and press the button again.');
      el.begin.disabled = !isOpen();
      return;
    }
  }
  game.entered = true;
  lockdown.start();
  showScreen('play');
  el.offline.hidden = isOpen();
  refreshConcealed();
  if (game.answering) el.answerInput.focus({ preventScroll: true });
  else el.main.focus({ preventScroll: true });
  if (game.gateMode === 'ready') {
    el.qLabel.textContent = 'Get ready';
    setPhaseText('Starting…');
    send({ type: 'begin' });
  }
});

function endRound () {
  if (game.over) return;
  game.over = true;
  clearTimeout(buzzAckTimer);
  clearTimeout(nextTimer);
  clearTimeout(reconnectTimer);
  stopPing();
  stopCountdown();
  presenter.clear();
  closeAnswer();
  game.canBuzz = false;
  el.modal.hidden = true;
  lockdown.stop();
  lockdown.exitFullscreen();
  if (socket) {
    const old = socket;
    socket = null;
    try { old.close(1000); } catch (_e) { /* already closed */ }
  }
  setConnection('closed');
}

function showEnd (kind, detail) {
  endRound();
  showScreen('end');
  el.endScore.hidden = true;
  switch (kind) {
    case 'finished':
      el.endTitle.textContent = 'Round complete';
      el.endScore.hidden = false;
      el.endScore.textContent = `Final score: ${game.score}`;
      el.endBody.textContent = 'Your result has been recorded. Round standings appear in the tournament once the round\'s join window has closed.';
      break;
    case 'disqualified':
      el.endTitle.textContent = 'Disqualified from this round';
      el.endScore.hidden = false;
      el.endScore.textContent = `Score at disqualification: ${game.score}`;
      el.endBody.textContent = `This attempt was disqualified after ${game.violations} violation${game.violations === 1 ? '' : 's'}. ` +
        'If this was a mistake or something outside your control, contact the tournament organizer: they can review the record and reinstate you.';
      break;
    case 'replaced':
      el.endTitle.textContent = 'Round opened in another tab';
      el.endBody.textContent = 'This round was opened in another tab or window, so this one has been disconnected. Continue in the other tab; only one can play a round at a time.';
      break;
    case 'voice':
      el.endTitle.textContent = 'Voice rounds are not available yet';
      el.endBody.textContent = 'This round is set up to be read aloud, which the site does not support yet. Contact the tournament organizer.';
      break;
    default:
      el.endTitle.textContent = 'This round cannot be played';
      el.endBody.textContent = detail || 'Something went wrong. Go back to the tournament and try again.';
  }
  el.endLobby.focus({ preventScroll: true });
}

window.addEventListener('beforeunload', e => {
  if (!game.entered || game.over) return;
  lockdown.expectTransition(1500); // the leave-page dialog takes focus
  e.preventDefault();
  e.returnValue = '';
});

// ---------------------------------------------------------------------------
// Server messages
// ---------------------------------------------------------------------------

function questionLabel (kind, number, bonusIndex, bonusCount) {
  if (kind !== 'bonus') return `Tossup ${number || ''}`.trim();
  // bonusIndex is taken to be 0-based. The protocol does not say how many
  // bonuses a tossup has; a `bonusCount` field is shown if the server sends it.
  const i = Number.isInteger(bonusIndex) ? bonusIndex + 1 : null;
  const of = i && Number.isInteger(bonusCount) ? `/${bonusCount}` : '';
  return `Tossup ${number || ''} · Bonus ${i ?? ''}${of}`.replace(/\s+/g, ' ').trim();
}

function onState (m) {
  game.phase = m.phase;
  game.roundName = m.round?.name ?? game.roundName;
  game.questionCount = m.round?.questionCount ?? game.questionCount;
  game.score = m.score ?? game.score;
  game.violations = m.violations ?? game.violations;
  game.maxViolations = m.maxViolations ?? game.maxViolations;
  game.mode = m.mode || 'text';
  game.answerMode = m.answerMode || 'text';
  const previousQuestion = game.questionNumber;
  game.questionNumber = m.questionNumber ?? game.questionNumber;
  renderHeader();

  if (game.mode === 'voice' || game.answerMode === 'voice') {
    showEnd('voice');
    return;
  }
  if (m.phase === 'finished' || m.phase === 'disqualified') {
    showEnd(m.phase);
    return;
  }
  if (m.phase === 'ready') {
    if (game.entered) send({ type: 'begin' }); // reconnected before the attempt was created
    else showGate('ready');
    return;
  }
  if (!IN_PROGRESS.has(m.phase)) return;
  if (!game.entered) showGate('resume');
  resync(m, previousQuestion);
}

// After a (re)connect the server says which phase it is in, but not which
// words were already read or how long is left; the server's own timers still
// decide. Show the right controls and keep whatever of the current question
// is already on screen.
function resync (m, previousQuestion) {
  const kind = m.phase.startsWith('bonus') ? 'bonus' : 'tossup';
  const sameQuestion = m.questionNumber === previousQuestion && kind === game.kind && presenter.hasWords();
  clearTimeout(buzzAckTimer);
  game.buzzPending = false;
  hideNext();

  if (m.phase === 'between') {
    presenter.clear();
    if (game.answering) closeAnswer();
    stopCountdown();
    game.canBuzz = false;
    game.kind = null;
    showNext();
    return;
  }

  game.kind = kind;
  syncBuzzVisibility();
  if (!sameQuestion) {
    presenter.begin(0);
    setFeedbackVisible(false);
    el.qLabel.textContent = questionLabel(kind, game.questionNumber, null);
  }
  switch (m.phase) {
    case 'reading':
    case 'bonus-reading':
      if (game.answering) closeAnswer();
      stopCountdown();
      game.canBuzz = kind === 'tossup';
      setPhaseText(kind === 'bonus' ? 'Reading bonus…' : 'Reading…');
      break;
    case 'buzz-window':
      if (game.answering) closeAnswer();
      presenter.stopReading();
      game.canBuzz = true;
      setPhaseText('Buzz now');
      startCountdown('Buzz window', m.secondsLeft);
      break;
    case 'answering':
    case 'bonus-answering':
      presenter.stopReading();
      if (!game.answering) openAnswer(m.secondsLeft, null);
      break;
  }
  updateControls();
}

// The server replays question-start, the words so far and the running timer
// after a reconnect; keep a half-typed answer through that replay.
let draftAnswer = null;
let currentQuestionKey = '';

function onQuestionStart (m) {
  clearTimeout(buzzAckTimer);
  const key = `${m.questionNumber}:${m.kind}:${m.bonusIndex ?? ''}`;
  draftAnswer = key === currentQuestionKey && game.answering ? el.answerInput.value : null;
  currentQuestionKey = key;
  game.kind = m.kind === 'bonus' ? 'bonus' : 'tossup';
  if (game.answering) closeAnswer();
  stopCountdown();
  hideNext();
  setFeedbackVisible(false);
  game.phase = game.kind === 'bonus' ? 'bonus-reading' : 'reading';
  if (m.questionNumber) game.questionNumber = m.questionNumber;
  game.canBuzz = game.kind === 'tossup';
  game.buzzPending = false;
  presenter.begin(m.totalWords);
  const label = questionLabel(game.kind, game.questionNumber, m.bonusIndex, m.bonusCount);
  el.qLabel.textContent = label;
  setPhaseText(game.kind === 'bonus' ? 'Reading bonus…' : 'Reading…');
  renderHeader();
  updateControls();
  announce(`${label}. Reading.`);
}

function onReadingDone (m) {
  presenter.stopReading();
  if (m.kind === 'bonus' || game.kind === 'bonus') {
    game.phase = 'bonus-answering';
    openAnswer(m.seconds, null);
  } else {
    game.phase = 'buzz-window';
    setPhaseText('Buzz now');
    startCountdown('Buzz window', m.seconds);
    announce('Reading finished. Buzz now.');
  }
}

function onBuzzAck (m) {
  presenter.stopReading();
  game.phase = 'answering';
  openAnswer(m.seconds, null);
}

function onPrompt (m) {
  openAnswer(m.seconds, m.directedPrompt || 'Be more specific.');
}

const RESULT_TEXT = {
  correct: 'Correct',
  incorrect: 'Incorrect',
  'no-buzz': 'No buzz',
  forfeited: 'Forfeited'
};

function onResult (m) {
  clearTimeout(buzzAckTimer);
  currentQuestionKey = '';
  draftAnswer = null;
  presenter.clear(); // the question leaves the screen as soon as it is graded
  if (game.answering) closeAnswer();
  stopCountdown();
  game.canBuzz = false;
  game.buzzPending = false;
  const points = Number(m.points) || 0;
  game.score = m.score ?? game.score + points;
  el.feedback.dataset.result = m.result;
  el.fbResult.textContent = RESULT_TEXT[m.result] || 'Done';
  el.fbPoints.textContent = `${points > 0 ? '+' : ''}${points} point${Math.abs(points) === 1 ? '' : 's'} · score ${game.score}`;
  setFeedbackVisible(true);
  setPhaseText('');
  renderHeader();
  if (m.result === 'correct') playSound(audio.correct);
  else if (m.result === 'incorrect') playSound(audio.incorrect);
  announce(`${RESULT_TEXT[m.result] || 'Done'}. ${points} points. Score ${game.score}.`);
  if (m.kind === 'tossup' && m.result !== 'correct') {
    showNext();
  } else {
    clearTimeout(nextTimer);
    nextTimer = setTimeout(showNext, NEXT_REVEAL_DELAY_MS);
  }
  updateControls();
}

function onViolationMessage (m) {
  game.violations = m.count ?? game.violations;
  game.maxViolations = m.max ?? game.maxViolations;
  renderHeader();
  if (m.disqualified) {
    showEnd('disqualified');
    return;
  }
  if (m.forfeited) {
    presenter.clear();
    if (game.answering) closeAnswer();
    stopCountdown();
    game.canBuzz = false;
    setPhaseText('Forfeited');
  }
  if (game.entered) showViolationModal(m);
}

function handleMessage (m) {
  if (!m || typeof m.type !== 'string' || game.over) return;
  switch (m.type) {
    case 'state':
      everGotState = true;
      onState(m);
      break;
    case 'question-start':
      onQuestionStart(m);
      break;
    case 'word':
      if (game.kind) presenter.addWord(String(m.word ?? ''), m.index);
      break;
    case 'reading-done':
      onReadingDone(m);
      break;
    case 'buzz-ack':
      clearTimeout(buzzAckTimer);
      onBuzzAck(m);
      break;
    case 'prompt':
      onPrompt(m);
      break;
    case 'result':
      onResult(m);
      break;
    case 'violation':
      onViolationMessage(m);
      break;
    case 'finished':
      game.score = m.score ?? game.score;
      showEnd(m.status === 'disqualified' ? 'disqualified' : 'finished');
      break;
    case 'replaced':
      showEnd('replaced');
      break;
    case 'error':
      if (m.fatal === false) {
        if (game.entered) setPhaseText(String(m.error || 'Error'));
        else showGateError(String(m.error || 'Error'));
      } else {
        showEnd('error', String(m.error || ''));
      }
      break;
    case 'pong':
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
let everGotState = false;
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
  if (game.over) return;
  const url = new URL('/tournament-ws', window.location.href);
  url.protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  url.hash = '';
  url.search = '';
  url.searchParams.set('tournamentId', TOURNAMENT_ID);
  url.searchParams.set('roundId', ROUND_ID);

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
    if (game.over) return;
    clearTimeout(buzzAckTimer);
    game.buzzPending = false;
    if (!everGotState && ++failedFirstConnects >= MAX_FAILED_FIRST_CONNECTS) {
      showEnd('error', 'Could not connect to this round. Check your connection, then go back to the tournament and try again.');
      return;
    }
    setConnection('reconnecting');
    scheduleReconnect();
  });
}

function scheduleReconnect () {
  if (game.over || reconnectTimer) return;
  const delay = RECONNECT_DELAYS_MS[Math.min(reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)];
  reconnectAttempt += 1;
  reconnectTimer = setTimeout(connect, delay + Math.random() * 300);
}

window.addEventListener('online', () => {
  if (!game.over && !socket) connect();
});

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

showScreen('gate');
renderHeader();
if (!PATH) {
  showEnd('error', 'This is not a valid tournament round link.');
} else {
  el.gateNoFs.hidden = fullscreenSupported();
  connect();
  fetch(`/api/tournaments/${encodeURIComponent(TOURNAMENT_ID)}`, { credentials: 'same-origin' })
    .then(response => (response.ok ? response.json() : null))
    .then(data => {
      if (data?.tournament?.name) el.tournamentName.textContent = data.tournament.name;
    })
    .catch(() => {});
}
