/* globals WebSocket */

import account from '../accounts.js';
import questionStats from '../auth/question-stats.js';
import star from '../auth/star.js';
import api from '../api/index.js';
import audio from '../audio/index.js';
import CategoryManager from '../utilities/category-manager.js';
import { roundLabel, roundPageUrl } from '../utilities/rounds.js';
import { levelLabel } from '../utilities/levels.js';
import { initSetSelector } from '../utilities/set-selector.js';
import { arrayToRange } from '../utilities/index.js';
import { escapeHTML, formatAnswerReveal } from '../utilities/strings.js';
import { buzzPointHtmlHTML, buzzPointNoteHTML, hasBuzzPoint } from '../utilities/buzz-point.js';
import { createStreamTyper, wordDelayMs, revealHTML, TEXT_REVEAL_KINDS } from '../utilities/text-reveal.js';
import {
  flipLayout,
  nudgeElement,
  setReveal,
  initSegmented,
  createDrawerController,
  renderLoading,
  clearLoadingTimer,
  renderLoadError,
  showToast
} from '../utilities/motion.js';

const defaults = {
  alternateSubcategories: [],
  categories: [],
  rounds: [],
  subcategories: []
};

let query;
try {
  const raw = window.localStorage.getItem('multiplayer-tossup-query');
  query = raw ? { ...defaults, ...JSON.parse(raw) } : { ...defaults };
} catch {
  query = { ...defaults };
}

const categoryManager = new CategoryManager(
  query.categories,
  query.subcategories,
  query.alternateSubcategories,
  query.rounds
);

// ── DOM References ──────────────────────────────────────────────────────────
const roomTitleEl = document.getElementById('room-name-title');
const roomBadgesEl = document.getElementById('room-badges');
const hdrSetNameEl = document.getElementById('hdr-set-name');
const hdrDotPacketEl = document.getElementById('hdr-dot-packet');
const packetInfoEl = document.getElementById('packet-number-info');
const hdrDotNumEl = document.getElementById('hdr-dot-num');
const questionNumEl = document.getElementById('question-number-info');
const questionCatEl = document.getElementById('question-category');
const questionLvlEl = document.getElementById('question-level');
const timerEl = document.getElementById('timer');
const playerStripEl = document.getElementById('live-player-strip');
const questionStageEl = document.getElementById('question-stage');
let questionEl = document.getElementById('question');

const answerRevealEl = document.getElementById('answer-reveal');
const answerCardEl = document.getElementById('answer-card');
const answerEl = document.getElementById('answer');
const verdictPillEl = document.getElementById('verdict-pill');
const actionCopyIdBtn = document.getElementById('action-copy-id');
const actionRoundLink = document.getElementById('action-round-link');

const buzzBarEl = document.getElementById('buzz-bar');
const buzzMorphEl = document.getElementById('buzz-morph');
const buzzTimerBarEl = document.getElementById('buzz-morph-timer');
const buzzBtn = document.getElementById('buzz');
const buzzLabelEl = document.getElementById('buzz-label');
const buzzKbdEl = document.getElementById('buzz-kbd');
const pauseBtn = document.getElementById('pause');
const pauseLabelEl = document.getElementById('pause-label');
const skipBtn = document.getElementById('skip');

const answerForm = document.getElementById('answer-form');
const answerInput = document.getElementById('answer-input');
const answerSubmitBtn = document.getElementById('answer-submit');
const answerSubmitLabel = document.getElementById('answer-submit-label');
const promptBannerEl = document.getElementById('answer-prompt-banner');
const promptTextEl = document.getElementById('answer-prompt-text');
const buzzOtherTextEl = document.getElementById('buzz-other-text');

const chatLogEl = document.getElementById('chat-log');
const chatForm = document.getElementById('chat-form');
const chatInput = document.getElementById('chat-input');
const chatTypingEl = document.getElementById('chat-typing-indicator');
const chatUnreadDot = document.getElementById('chat-unread-dot');
const mobileChatDot = document.getElementById('mobile-chat-dot');
const historyCountEl = document.getElementById('history-count');
const roomHistoryEl = document.getElementById('room-history');
const chatPanelEl = document.getElementById('rail-panel-chat');
const historyPanelEl = document.getElementById('rail-panel-history');

const settingsDrawerEl = document.getElementById('settings-drawer');
const settingsBackdropEl = document.getElementById('settings-backdrop');
const railEl = document.getElementById('mp-rail');
const railBackdropEl = document.getElementById('rail-backdrop');

// ── Room Bootstrap ──────────────────────────────────────────────────────────
const IS_RANKED_ROOM = window.location.pathname.startsWith('/ranked/room/');
const ROOM_NAME = decodeURIComponent(
  IS_RANKED_ROOM
    ? window.location.pathname.substring('/ranked/room/'.length)
    : window.location.pathname.substring('/multiplayer/'.length)
);

roomTitleEl.textContent = ROOM_NAME.replaceAll('-', ' ');
document.title = `${ROOM_NAME.replaceAll('-', ' ')} — Science Bowl Reader`;

const rankedTicket = new URLSearchParams(window.location.search).get('ticket');
const accountUsername = await account.getUsername();

if (!accountUsername) {
  window.location.href = '/user/login?redirect=' + encodeURIComponent(window.location.pathname + window.location.search);
  throw new Error('Multiplayer requires an authenticated account.');
}

if (IS_RANKED_ROOM && !rankedTicket) {
  window.location.href = '/ranked';
  throw new Error('Ranked room requires an authenticated ranked ticket.');
}

let USER_ID = IS_RANKED_ROOM
  ? `ranked:${accountUsername}`
  : window.localStorage.getItem('USER_ID') || 'unknown';
const username = accountUsername;

const selfUsernameEl = document.getElementById('self-username');
if (selfUsernameEl) selfUsernameEl.textContent = username;

// Apply user's reading typography preferences (previously done by readers.js)
function applyQuestionTypography (el) {
  if (!el) return;
  const fs = window.localStorage.getItem('font-size');
  if (fs) el.style.setProperty('font-size', `${fs}px`);
  if (window.localStorage.getItem('high-contrast-question-text') === 'true') {
    el.classList.add('high-contrast-question-text');
  }
}
applyQuestionTypography(questionEl);

// Drawers & Rail Tabs
const settingsDrawer = createDrawerController(settingsDrawerEl, settingsBackdropEl);
const mobileMq = window.matchMedia('(max-width: 991.98px)');
function syncRailInert () {
  if (!mobileMq.matches) {
    railEl.inert = false;
    railEl.removeAttribute('aria-hidden');
  } else {
    railEl.inert = railEl.dataset.open !== 'true';
  }
}

const mobileRailDrawer = createDrawerController(railEl, railBackdropEl, {
  onOpen: () => {
    mobileChatDot.hidden = true;
    if (activeRailTab === 'chat') chatUnreadDot.hidden = true;
    syncRailInert();
  },
  onClose: () => syncRailInert()
});
syncRailInert();
mobileMq.addEventListener('change', syncRailInert);

let activeRailTab = 'chat';
let historyCount = 0;
let currentQuestionLogged = false;
const railTabsSeg = initSegmented(document.getElementById('rail-tabs'), (val) => {
  activeRailTab = val || 'chat';
  chatPanelEl.hidden = activeRailTab !== 'chat';
  chatPanelEl.classList.toggle('is-active', activeRailTab === 'chat');
  historyPanelEl.hidden = activeRailTab !== 'history';
  historyPanelEl.classList.toggle('is-active', activeRailTab === 'history');
  if (activeRailTab === 'chat') {
    chatUnreadDot.hidden = true;
    mobileChatDot.hidden = true;
    chatLogEl.scrollTop = chatLogEl.scrollHeight;
  }
});

document.getElementById('open-settings-btn').addEventListener('click', () => settingsDrawer.toggle());
document.getElementById('mobile-rail-btn').addEventListener('click', () => mobileRailDrawer.toggle());
document.getElementById('copy-invite-btn').addEventListener('click', () => {
  navigator.clipboard.writeText(window.location.href).then(() => {
    showToast('Room invite link copied.', { type: 'success' });
  }).catch(() => {
    showToast('Copy the URL from your browser bar to invite friends.', { type: 'info' });
  });
});

// ── Room State ──────────────────────────────────────────────────────────────
const players = {};
const liveChatDrafts = new Map(); // userId -> { username, text }
let tossup = {};
let setSelector = null;
let roomConnected = false;
let isPermanentRoom = false;
let isPublicRoom = true;
let isLockedRoom = false;
let allowSkip = false;
let isPaused = false;
let canBuzz = true;
let timerEnabled = true;
let activeBuzzer = null; // { userId, username, liveAnswer }
let lastQuestionVerdict = null; // { directive, username, givenAnswer, score }
let barPhase = 'connecting';
let buzzPendingTimer = null;
let lastAnswerTimerMax = 50; // tenths (5.0s)
let bonusState = null; // { ownerId, ownerName, bonus, question, phase, result }
let resolvedBonusKey = null;

function normalizeSetNames (value) {
  if (Array.isArray(value)) {
    return [...new Set(value.map(s => String(s || '').trim()).filter(Boolean))];
  }
  const single = String(value || '').trim();
  return single ? [single] : [];
}

function selectedSetSummary (setNames, noneText = 'No set selected') {
  const names = normalizeSetNames(setNames);
  if (names.length === 0) return noneText;
  if (names.length === 1) return names[0];
  if (names.length <= 3) return names.join(', ');
  return `${names.slice(0, 3).join(', ')} +${names.length - 3} more`;
}

function getOnlineCount () {
  return Object.values(players).filter(p => p.isOnline).length;
}

function ensureQuestionElement () {
  clearLoadingTimer(questionStageEl);
  let q = document.getElementById('question');
  if (!q || !questionStageEl.contains(q)) {
    q = document.createElement('div');
    q.className = 'tossup';
    q.id = 'question';
    applyQuestionTypography(q);
    questionStageEl.replaceChildren(q);
  }
  questionEl = q;
  return q;
}

// Show connecting skeleton right away
renderLoading(questionStageEl, 'stage', 1, { slowText: 'Connecting to room…' });

// ── Badges & Question Header ────────────────────────────────────────────────
function renderRoomBadges () {
  const items = [];
  if (IS_RANKED_ROOM) items.push('<span class="mp-room-badge mp-room-badge--ranked">Ranked</span>');
  if (isPermanentRoom) items.push('<span class="mp-room-badge mp-room-badge--perm">Permanent</span>');
  if (!isPublicRoom && !IS_RANKED_ROOM) items.push('<span class="mp-room-badge">Private</span>');
  if (isLockedRoom) items.push('<span class="mp-room-badge mp-room-badge--locked">Locked</span>');
  roomBadgesEl.innerHTML = items.join('');
}

function updateQuestionHeader (t) {
  const setName = t?.set?.name || '';
  hdrSetNameEl.textContent = setName || (roomConnected ? 'Ready to play' : 'Connecting…');

  if (t?.packet) {
    packetInfoEl.textContent = roundLabel(t.packet);
    packetInfoEl.hidden = false;
    hdrDotPacketEl.hidden = false;
  } else {
    packetInfoEl.hidden = true;
    hdrDotPacketEl.hidden = true;
  }

  const num = t?.number ?? t?.questionNumber;
  if (num != null) {
    questionNumEl.textContent = `#${String(num).padStart(2, '0')}`;
    questionNumEl.hidden = false;
    hdrDotNumEl.hidden = false;
  } else {
    questionNumEl.hidden = true;
    hdrDotNumEl.hidden = true;
  }

  if (t?.category) {
    const cls = `cat-${t.category.toLowerCase().replace(/\s+/g, '-')}`;
    questionCatEl.textContent = t.subcategory ? `${t.category} · ${t.subcategory}` : t.category;
    questionCatEl.className = `cat-chip question-cat-badge ${cls}`;
    questionCatEl.dataset.cat = t.category;
    questionCatEl.dataset.on = 'true';
  } else {
    questionCatEl.className = 'cat-chip question-cat-badge d-none';
  }

  const diff = t?.set?.difficulty ?? t?.difficulty;
  const lvl = levelLabel(diff);
  if (lvl) {
    questionLvlEl.textContent = lvl;
    questionLvlEl.classList.remove('d-none');
  } else {
    questionLvlEl.classList.add('d-none');
  }
}

// ── Signature Morphing Buzz Bar Controller ──────────────────────────────────
function setPromptBanner (text) {
  if (text) {
    promptTextEl.textContent = text;
    promptBannerEl.classList.add('is-visible');
  } else {
    promptTextEl.textContent = '';
    promptBannerEl.classList.remove('is-visible');
  }
}

function setTimerHairline (fraction, { active = false } = {}) {
  buzzTimerBarEl.classList.toggle('is-active', active);
  buzzTimerBarEl.classList.remove('is-warn', 'is-urgent');
  if (!active) {
    buzzTimerBarEl.style.transform = 'scaleX(0)';
    return;
  }
  const c = Math.max(0, Math.min(1, fraction));
  buzzTimerBarEl.style.transform = `scaleX(${c.toFixed(4)})`;
  if (c <= 0.2) buzzTimerBarEl.classList.add('is-urgent');
  else if (c <= 0.5) buzzTimerBarEl.classList.add('is-warn');
}

function setBarPhase (nextPhase, opts = {}) {
  barPhase = nextPhase;
  const targets = [buzzMorphEl, pauseBtn, skipBtn];

  flipLayout(targets, () => {
    let dataBarState = 'idle';
    let showPause = false;
    let showSkip = false;
    let primaryLabel = 'Start';
    let primaryKbd = 'S';
    let primaryDisabled = false;
    let focusInput = false;

    switch (nextPhase) {
      case 'connecting':
        dataBarState = 'idle';
        primaryLabel = 'Connecting…';
        primaryKbd = '';
        primaryDisabled = true;
        break;

      case 'idle':
        dataBarState = 'idle';
        primaryLabel = 'Start';
        primaryKbd = 'S';
        setPromptBanner('');
        setTimerHairline(0, { active: false });
        if (!questionEl || !questionEl.textContent.trim()) {
          ensureQuestionElement().innerHTML = '<p class="reader-empty">Press Start to read the first toss-up.</p>';
        }
        break;

      case 'reading':
        dataBarState = 'reading';
        primaryLabel = canBuzz ? 'Buzz' : 'Buzzed out';
        primaryKbd = canBuzz ? 'Space' : '';
        primaryDisabled = !canBuzz || isPaused;
        showPause = true;
        showSkip = allowSkip;
        setPromptBanner('');
        setTimerHairline(0, { active: false });
        break;

      case 'buzz-pending':
        dataBarState = 'buzz-pending';
        primaryLabel = 'Buzzing…';
        primaryKbd = '';
        primaryDisabled = true;
        break;

      case 'answering':
        dataBarState = 'answering';
        answerInput.placeholder = opts.placeholder || 'Type your answer…';
        answerInput.disabled = false;
        answerSubmitBtn.disabled = false;
        answerSubmitLabel.textContent = 'Submit';
        if (opts.clearInput !== false) answerInput.value = '';
        if (opts.promptText !== undefined) setPromptBanner(opts.promptText);
        focusInput = true;
        break;

      case 'checking':
        dataBarState = 'checking';
        answerInput.disabled = true;
        answerSubmitBtn.disabled = true;
        answerSubmitLabel.textContent = 'Checking…';
        break;

      case 'answering-other': {
        dataBarState = 'answering-other';
        const who = activeBuzzer?.username || 'Another player';
        const live = activeBuzzer?.liveAnswer ? `: “${activeBuzzer.liveAnswer}”` : ' is answering…';
        buzzOtherTextEl.textContent = `${who}${live}`;
        setPromptBanner('');
        break;
      }

      case 'bonus-reading':
        dataBarState = 'reading';
        primaryLabel = opts.label || 'Reading bonus…';
        primaryKbd = '';
        primaryDisabled = true;
        setPromptBanner('');
        setTimerHairline(0, { active: false });
        break;

      case 'bonus-answering':
        dataBarState = 'answering';
        answerInput.placeholder = opts.placeholder || 'Bonus answer…';
        answerInput.disabled = false;
        answerSubmitBtn.disabled = false;
        answerSubmitLabel.textContent = 'Submit';
        if (opts.clearInput !== false) answerInput.value = '';
        if (opts.promptText !== undefined) setPromptBanner(opts.promptText);
        focusInput = true;
        break;

      case 'bonus-other':
        dataBarState = 'answering-other';
        buzzOtherTextEl.textContent = opts.text || `${bonusState?.ownerName || 'The other side'} is answering the bonus…`;
        setPromptBanner('');
        break;

      case 'resolved':
        dataBarState = 'resolved';
        primaryLabel = 'Next';
        primaryKbd = 'N';
        primaryDisabled = Boolean(opts.matchOver);
        setPromptBanner('');
        setTimerHairline(0, { active: false });
        break;
    }

    buzzBarEl.dataset.barState = dataBarState;
    buzzLabelEl.textContent = primaryLabel;
    buzzKbdEl.textContent = primaryKbd;
    buzzKbdEl.hidden = !primaryKbd;
    buzzBtn.disabled = primaryDisabled;

    pauseBtn.classList.toggle('is-collapsed', !showPause);
    pauseBtn.inert = !showPause;
    pauseBtn.disabled = !showPause;
    pauseLabelEl.textContent = isPaused ? 'Resume' : 'Pause';

    skipBtn.classList.toggle('is-collapsed', !showSkip);
    skipBtn.inert = !showSkip;
    skipBtn.disabled = !showSkip;

    if (focusInput) {
      answerInput.focus({ preventScroll: true });
    }
  });
}

// ── Single Live Player Strip (with Buzz Lamp + Live Typing + Stats Popover) ─
function disposePopovers () {
  playerStripEl.querySelectorAll('[data-bs-toggle="popover"]').forEach(el => {
    try { window.bootstrap?.Popover.getInstance(el)?.dispose(); } catch { /* ignore */ }
  });
}

function renderPlayerStrip () {
  const focusedChip = document.activeElement?.classList?.contains('mp-player-chip') && playerStripEl.contains(document.activeElement)
    ? document.activeElement
    : null;
  const focusedUserId = focusedChip?.dataset.userId || null;
  disposePopovers();

  const sorted = Object.values(players).sort((a, b) => {
    if (Boolean(a.isOnline) !== Boolean(b.isOnline)) return a.isOnline ? -1 : 1;
    if ((b.points || 0) !== (a.points || 0)) return (b.points || 0) - (a.points || 0);
    return String(a.username || '').localeCompare(String(b.username || ''));
  });

  playerStripEl.innerHTML = '';

  const onlineCount = sorted.filter(p => p.isOnline).length;
  const countEl = document.createElement('span');
  countEl.className = 'mp-player-strip__count';
  countEl.textContent = `${onlineCount} online`;
  playerStripEl.appendChild(countEl);

  for (const player of sorted) {
    // Only show offline players if they scored points in this room
    if (!player.isOnline && !(player.points > 0 || player.tuh > 0)) continue;

    const isSelf = player.userId === USER_ID;
    const isBuzzed = activeBuzzer && activeBuzzer.userId === player.userId;

    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'mp-player-chip m-pressable';
    chip.dataset.userId = player.userId;
    chip.dataset.self = isSelf ? 'true' : 'false';
    chip.dataset.online = player.isOnline ? 'true' : 'false';
    chip.dataset.buzzed = isBuzzed ? 'true' : 'false';

    const lamp = isBuzzed
      ? '<span class="mp-buzz-lamp" aria-label="Buzzed in"></span>'
      : `<span class="mp-presence-dot" data-online="${player.isOnline ? 'true' : 'false'}"></span>`;

    const typingBubble = isBuzzed && activeBuzzer.liveAnswer
      ? `<span class="mp-typing-bubble">${escapeHTML(activeBuzzer.liveAnswer)}</span>`
      : '';

    chip.innerHTML = `
      ${lamp}
      <span class="mp-player-chip__name">${escapeHTML(player.username)}${isSelf ? ' <small>(you)</small>' : ''}</span>
      <span class="mp-player-chip__score">${player.points ?? 0}</span>
      ${typingBubble}
    `;

    const cel = Number(player.celerity || 0).toFixed(3);
    chip.setAttribute('data-bs-container', 'body');
    chip.setAttribute('data-bs-html', 'true');
    chip.setAttribute('data-bs-placement', 'bottom');
    chip.setAttribute('data-bs-toggle', 'popover');
    chip.setAttribute('data-bs-trigger', 'focus');
    chip.setAttribute('data-bs-title', player.username);
    chip.setAttribute('data-bs-content', `
      <div class="mp-pop-stats">
        <div><span>Tens</span><b>${player.tens ?? 0}</b></div>
        <div><span>TUH</span><b>${player.tuh ?? 0}</b></div>
        <div><span>Read position</span><b>${cel}</b></div>
      </div>
    `);

    playerStripEl.appendChild(chip);
    if (window.bootstrap?.Popover) {
      // eslint-disable-next-line no-new
      new window.bootstrap.Popover(chip);
    }
  }
  if (focusedUserId) {
    const nextChip = Array.from(playerStripEl.querySelectorAll('.mp-player-chip')).find(chip => chip.dataset.userId === focusedUserId);
    if (nextChip) {
      try { nextChip.focus({ preventScroll: true }); } catch { /* ignore */ }
    }
  }
}

// ── Chat & Coalesced Event Log ──────────────────────────────────────────────
function markUnreadChat () {
  if (activeRailTab !== 'chat') chatUnreadDot.hidden = false;
  if (window.matchMedia('(max-width: 991.98px)').matches && !mobileRailDrawer.isOpen()) {
    mobileChatDot.hidden = false;
  }
}

function appendChatNode (li) {
  const nearBottom = chatLogEl.scrollHeight - chatLogEl.scrollTop - chatLogEl.clientHeight < 64;
  chatLogEl.appendChild(li);
  if (nearBottom) chatLogEl.scrollTop = chatLogEl.scrollHeight;
}

function updateTypingIndicator () {
  const drafts = [...liveChatDrafts.values()].filter(d => d.text.trim().length > 0);
  if (drafts.length === 0) {
    chatTypingEl.hidden = true;
    chatTypingEl.textContent = '';
    return;
  }
  chatTypingEl.hidden = false;
  if (drafts.length === 1) {
    chatTypingEl.textContent = `${drafts[0].username}: ${drafts[0].text}`;
  } else {
    chatTypingEl.textContent = `${drafts.map(d => d.username).join(', ')} typing…`;
  }
}

function logChat (senderName, message, isLive = false, senderId = null) {
  if (isLive) {
    if (senderId && senderId !== USER_ID) {
      if (message) liveChatDrafts.set(senderId, { username: senderName, text: message });
      else liveChatDrafts.delete(senderId);
      updateTypingIndicator();
    }
    return;
  }

  if (senderId) {
    liveChatDrafts.delete(senderId);
    updateTypingIndicator();
  }
  if (!message) return;

  const li = document.createElement('li');
  li.className = `mp-chat-msg${senderId === USER_ID ? ' mp-chat-msg--self' : ''}`;
  const b = document.createElement('strong');
  b.textContent = senderName;
  const span = document.createElement('span');
  span.textContent = message;
  li.append(b, span);
  appendChatNode(li);

  if (senderId !== USER_ID) markUnreadChat();
}

function logEvent (actorName, text, { coalesceKey = null } = {}) {
  const fullText = actorName ? `${actorName} ${text}` : text;
  if (coalesceKey && chatLogEl.lastElementChild?.dataset.coalesceKey === coalesceKey) {
    chatLogEl.lastElementChild.textContent = fullText;
    return;
  }
  const li = document.createElement('li');
  li.className = 'mp-chat-event';
  if (coalesceKey) li.dataset.coalesceKey = coalesceKey;
  li.textContent = fullText;
  appendChatNode(li);
}

function logBuzzVerdict (actorName, givenAnswer, directive, score) {
  const li = document.createElement('li');
  li.className = `mp-chat-verdict mp-chat-verdict--${directive}`;
  const badge = directive === 'accept' ? `+${score}` : directive === 'prompt' ? 'Prompt' : 'Wrong';
  li.innerHTML = `<strong>${escapeHTML(actorName)}</strong> “${escapeHTML(givenAnswer)}” <span class="mp-verdict-tag">${badge}</span>`;
  appendChatNode(li);
}

// ── Smooth Typewriter ───────────────────────────────────────────────────────
// The server sends one word at a time. Each word is typed character by
// character over the same delay the server waits before the next word, so the
// question still finishes at the same moment.
const typewriter = createStreamTyper(() => ensureQuestionElement());
let answerReveal = null;

function readingSpeedValue () {
  const value = Number(document.getElementById('reading-speed')?.value);
  return Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 50;
}

function typeWord (word, kind = TEXT_REVEAL_KINDS.ANSWER) {
  const value = String(word ?? '');
  if (value === '(#)') {
    typewriter.flush();
    typewriter.enqueue('(#) ', { instant: true, kind });
    return;
  }
  if (value.includes(' ')) {
    // A reconnected client gets every word already read in one message.
    typewriter.enqueue(value + ' ', { instant: true, kind });
    return;
  }
  typewriter.enqueue(value + ' ', { durationMs: wordDelayMs(value, readingSpeedValue()), kind });
}

function resetTypewriter () {
  typewriter.reset();
}

function finishTypewriter () {
  typewriter.flush();
}

function cancelAnswerReveal () {
  answerReveal?.cancel();
  answerReveal = null;
}

function finishAnswerReveal () {
  answerReveal?.finish();
  answerReveal = null;
}

function stripHtmlToText (html) {
  const div = document.createElement('div');
  div.innerHTML = String(html || '');
  return (div.textContent || '').replace(/\s+/g, ' ').trim();
}

function appendHistoryCard (t, verdict) {
  if (!t || Object.keys(t).length === 0) return;

  const rawAnswer = t.answer || '';
  const questionPreview = stripHtmlToText(t.question);
  const diff = t.set?.difficulty ?? t.difficulty;
  const levelText = levelLabel(diff) || '';

  const isBonusCard = verdict?.kind === 'bonus' || t._kind === 'bonus';
  const li = document.createElement('li');
  li.className = `mp-hist-card mp-hist-card--${isBonusCard ? 'bonus' : 'tossup'}`;

  const hdr = document.createElement('div');
  hdr.className = 'mp-hist-card__hdr';

  const toggleBtn = document.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'card-header-clickable mp-hist-card__toggle';
  toggleBtn.setAttribute('aria-expanded', 'false');
  toggleBtn.innerHTML = `
    <span class="mp-hist-card__title-row">
      <span class="mp-hist-card__kind">${isBonusCard ? 'Bonus' : 'Toss-up'}</span>
      <span class="mp-hist-card__title">${escapeHTML(questionPreview || 'Question')}</span>
      <span class="mp-hist-card__chev" aria-hidden="true">▾</span>
    </span>
  `;
  hdr.appendChild(toggleBtn);

  if (t._id) {
    const starBtn = document.createElement('button');
    starBtn.type = 'button';
    starBtn.className = 'star-tossup mp-hist-card__star';
    starBtn.setAttribute('aria-pressed', 'false');
    starBtn.setAttribute('aria-label', 'Star this tossup');
    starBtn.title = 'Star this tossup';
    starBtn.textContent = '☆';

    const setStarredUI = (isStarred) => {
      starBtn.classList.toggle('selected', isStarred);
      starBtn.dataset.starred = isStarred ? 'true' : 'false';
      starBtn.setAttribute('aria-pressed', isStarred ? 'true' : 'false');
      starBtn.setAttribute('aria-label', isStarred ? 'Unstar this tossup' : 'Star this tossup');
      starBtn.title = isStarred ? 'Unstar this tossup' : 'Star this tossup';
      starBtn.textContent = isStarred ? '★' : '☆';
    };

    starBtn.addEventListener('click', async (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (starBtn.classList.contains('selected')) {
        star.unstarTossup(t._id);
        setStarredUI(false);
      } else if (await star.starTossup(t._id)) {
        setStarredUI(true);
      }
    });

    star.isStarredTossup(t._id).then((isStarred) => {
      if (isStarred) setStarredUI(true);
    }).catch(() => {});

    hdr.appendChild(starBtn);
  }

  const bodyWrap = document.createElement('div');
  bodyWrap.className = 'm-reveal mp-hist-card__body-wrap';
  bodyWrap.dataset.open = 'false';
  bodyWrap.setAttribute('aria-hidden', 'true');

  const bodyInner = document.createElement('div');
  bodyInner.className = 'm-reveal__inner';

  const body = document.createElement('div');
  body.className = 'mp-hist-card__body';
  let questionHtml = t.question || '';
  let buzzNote = '';
  if (!isBonusCard && verdict?.username) {
    if (hasBuzzPoint(verdict.buzzpointIndex)) {
      const clean = t.question_sanitized || stripHtmlToText(t.question || '');
      questionHtml = buzzPointHtmlHTML(t.question || '', clean, verdict.buzzpointIndex);
    } else {
      buzzNote = buzzPointNoteHTML();
    }
  }
  const yourAnswer = verdict && (verdict.givenAnswer || verdict.username)
    ? `<div class="mp-hist-section mp-hist-section--yours">
        <span class="mp-hist-label">${isBonusCard ? 'Bonus answer' : 'Your answer'}${verdict.username ? ` · ${escapeHTML(verdict.username)}` : ''}</span>
        <div class="mp-hist-value">${escapeHTML(verdict.givenAnswer || '(no answer)')}${verdict.directive === 'accept' ? ' · Correct' : verdict.directive === 'reject' ? ' · Incorrect' : ''}</div>
      </div>`
    : '';
  body.innerHTML = `
    <div class="mp-hist-section">
      <span class="mp-hist-label">Question</span>
      <div class="mp-hist-card__question">${questionHtml}</div>
      ${buzzNote}
    </div>
    ${yourAnswer}
    <div class="mp-hist-section mp-hist-section--correct">
      <span class="mp-hist-label">Correct answer</span>
      <div class="mp-hist-card__answer mp-hist-value">${formatAnswerReveal(rawAnswer, t.acceptedAnswers, t.matchedAnswerIndex)}</div>
    </div>
  `;

  if (t._id) {
    const actionsRow = document.createElement('div');
    actionsRow.className = 'mp-hist-card__actions';
    const reportBtn = document.createElement('button');
    reportBtn.type = 'button';
    reportBtn.className = 'mp-hist-card__report';
    reportBtn.textContent = 'Report issue';
    reportBtn.addEventListener('click', () => {
      document.getElementById('report-question-id').value = t._id;
      window.bootstrap?.Modal.getOrCreateInstance(document.getElementById('report-question-modal')).show();
    });
    actionsRow.appendChild(reportBtn);
    body.appendChild(actionsRow);
  }

  bodyInner.appendChild(body);
  bodyWrap.appendChild(bodyInner);

  toggleBtn.addEventListener('click', () => {
    const nextOpen = bodyWrap.dataset.open !== 'true';
    setReveal(bodyWrap, nextOpen);
    toggleBtn.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
    li.dataset.expanded = nextOpen ? 'true' : 'false';
  });

  const meta = document.createElement('div');
  meta.className = 'mp-hist-card__meta';

  if (t.set?.name) {
    const setPill = document.createElement('span');
    setPill.className = 'mp-hist-pill mp-hist-pill--set';
    setPill.textContent = t.set.name;
    setPill.title = t.set.name;
    meta.appendChild(setPill);
  }

  if (t.packet) {
    const num = t.number ?? t.questionNumber;
    const label = num != null ? `${roundLabel(t.packet)} #${num}` : roundLabel(t.packet);
    if (t.set?.name && t.packet.number) {
      const roundLink = document.createElement('a');
      roundLink.className = 'mp-hist-pill mp-hist-pill--link';
      roundLink.href = roundPageUrl(t.set.name, t.packet.number);
      roundLink.target = '_blank';
      roundLink.rel = 'noopener';
      roundLink.title = 'Read the whole round';
      roundLink.textContent = label;
      meta.appendChild(roundLink);
    } else {
      const roundPill = document.createElement('span');
      roundPill.className = 'mp-hist-pill';
      roundPill.textContent = label;
      meta.appendChild(roundPill);
    }
  }

  if (t.category) {
    const catPill = document.createElement('span');
    catPill.className = 'mp-hist-pill mp-hist-pill--cat';
    catPill.dataset.cat = t.category;
    catPill.textContent = t.category;
    meta.appendChild(catPill);
  }

  if (levelText) {
    const lvlPill = document.createElement('span');
    lvlPill.className = 'mp-hist-pill';
    lvlPill.textContent = levelText;
    meta.appendChild(lvlPill);
  }

  const verdictPill = document.createElement('span');
  if (verdict?.directive === 'accept') {
    verdictPill.className = 'mp-hist-pill mp-hist-pill--accept';
    verdictPill.textContent = `✓ ${verdict.username} (+${verdict.score})`;
  } else if (verdict?.directive === 'reject') {
    verdictPill.className = 'mp-hist-pill mp-hist-pill--reject';
    verdictPill.textContent = `✗ ${verdict.username}${verdict.score < 0 || (isBonusCard && verdict.score === 0) ? ` (${verdict.score})` : ''}`;
  } else {
    verdictPill.className = 'mp-hist-pill mp-hist-pill--dead';
    verdictPill.textContent = 'Dead';
  }
  meta.appendChild(verdictPill);

  li.append(hdr, bodyWrap, meta);
  roomHistoryEl.prepend(li);
}

function logCurrentQuestion () {
  if (currentQuestionLogged) return;
  if (!tossup || Object.keys(tossup).length === 0) return;
  if (!tossup.question) {
    if (!questionEl?.innerHTML) return;
    tossup.question = questionEl.innerHTML;
  }
  if (!tossup.answer) {
    tossup.answer = answerEl.dataset.rawAnswer ?? answerEl.innerHTML.replace('ANSWER: ', '');
  }
  appendHistoryCard(tossup, lastQuestionVerdict);
  historyCount++;
  historyCountEl.textContent = String(historyCount);
  currentQuestionLogged = true;
  window.requestAnimationFrame(() => railTabsSeg.sync(true));
}

function logBonusHistory (data) {
  const b = data.bonus || bonusState?.bonus || {};
  const entry = {
    question: escapeHTML(b.question || bonusState?.question || ''),
    answer: data.answer || '',
    acceptedAnswers: data.acceptedAnswers,
    matchedAnswerIndex: data.matchedAnswerIndex,
    category: b.category,
    subcategory: b.subcategory,
    set: b.set,
    packet: b.packet,
    number: b.number,
    _id: b._id,
    _kind: 'bonus'
  };
  const verdict = {
    kind: 'bonus',
    directive: data.directive,
    username: data.username || data.ownerName || '',
    givenAnswer: data.givenAnswer || '',
    score: data.score || 0
  };
  appendHistoryCard(entry, verdict);
  historyCount++;
  historyCountEl.textContent = String(historyCount);
  window.requestAnimationFrame(() => railTabsSeg.sync(true));
}

function expandHistoryCards () {
  roomHistoryEl.querySelectorAll('.mp-hist-card').forEach((card) => {
    const toggle = card.querySelector('.mp-hist-card__toggle');
    if (toggle && toggle.getAttribute('aria-expanded') !== 'true') toggle.click();
  });
}

function showEndOfSetSummary () {
  logCurrentQuestion();
  railTabsSeg.setValue('history');
  expandHistoryCards();
  if (window.matchMedia('(max-width: 991.98px)').matches) mobileRailDrawer.open();
}

function clearTimerDisplay () {
  timerEl.classList.add('d-none');
  timerEl.classList.remove('timer-green', 'timer-yellow', 'timer-red', 'is-warn', 'is-urgent');
  timerEl.dataset.timerPhase = 'idle';
  setTimerHairline(0, { active: false });
}

function updateTimerDisplay (time, { phase = null, max = null } = {}) {
  if (!timerEnabled || phase === 'idle') {
    clearTimerDisplay();
    return;
  }

  const effectivePhase = phase || (activeBuzzer ? 'answer' : 'dead');
  const defaultMax = effectivePhase === 'answer' ? 50 : effectivePhase === 'bonus' ? 200 : 100;
  const effectiveMax = max && max > 0
    ? max
    : (effectivePhase === 'answer' ? Math.max(lastAnswerTimerMax, time, defaultMax) : Math.max(defaultMax, time));
  if (effectivePhase === 'answer') lastAnswerTimerMax = effectiveMax;

  const clamped = Math.max(0, Number(time) || 0);
  const seconds = Math.floor(clamped / 10);
  const tenths = clamped % 10;
  timerEl.querySelector('.face').innerText = seconds;
  timerEl.querySelector('.fraction').innerText = '.' + tenths;
  timerEl.dataset.timerPhase = effectivePhase;
  timerEl.classList.remove('d-none', 'timer-green', 'timer-yellow', 'timer-red', 'is-warn', 'is-urgent');

  const ratio = clamped / Math.max(1, effectiveMax);
  if (ratio > 0.5) {
    timerEl.classList.add('timer-green');
  } else if (ratio > 0.2) {
    timerEl.classList.add('timer-yellow', 'is-warn');
  } else {
    timerEl.classList.add('timer-red', 'is-urgent');
  }

  if (barPhase === 'answering' && effectivePhase === 'answer') {
    setTimerHairline(ratio, { active: true });
  } else if (barPhase === 'bonus-answering' && effectivePhase === 'bonus') {
    setTimerHairline(ratio, { active: true });
  } else if (barPhase !== 'answering' && barPhase !== 'bonus-answering') {
    setTimerHairline(0, { active: false });
  }
}

// ── WebSocket Connection ────────────────────────────────────────────────────
const socketUrl = new URL(window.location.href.replace(/^http/, 'ws'));
socketUrl.searchParams.set('roomName', ROOM_NAME);
socketUrl.searchParams.set('userId', USER_ID);
socketUrl.searchParams.set('username', username);
if (IS_RANKED_ROOM) socketUrl.searchParams.set('rankedTicket', rankedTicket);

const socket = new WebSocket(socketUrl);

function send (payload) {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(payload));
  }
}

let changedCategories = false;
function publishCategoryUpdate () {
  const { categories, alternateSubcategories, subcategories, rounds } = categoryManager.export();
  window.localStorage.setItem(
    'multiplayer-tossup-query',
    JSON.stringify({ categories, alternateSubcategories, subcategories, rounds })
  );
  if (socket.readyState === WebSocket.OPEN) {
    send({
      type: 'update-categories',
      categories,
      alternateSubcategories,
      subcategories,
      rounds
    });
    changedCategories = false;
  } else {
    changedCategories = true;
  }
}

function syncToggleVisuals () {
  document.querySelectorAll('.toggle-row input[type="checkbox"]').forEach(cb => {
    const row = cb.closest('.toggle-row');
    if (row) row.setAttribute('data-on', cb.checked ? 'true' : 'false');
  });
}

function applyPermanentOrRankedLockUI ({ bannerText, lockedCategories = false, lockAll = false }) {
  const banner = document.getElementById('room-lock-banner');
  banner.textContent = bannerText;
  banner.hidden = false;

  if (lockedCategories || lockAll) {
    document.getElementById('category-chips').hidden = true;
    document.getElementById('category-toggle-all').hidden = true;
    const ro = document.getElementById('categories-readonly');
    ro.hidden = false;
    ro.innerHTML = `<span class="mp-ro-chip">${escapeHTML(ROOM_NAME.replaceAll('-', ' '))} (locked)</span>`;
  }

  if (lockAll) {
    document.getElementById('set-settings').hidden = true;
    document.getElementById('clear-stats').hidden = true;
    document.getElementById('room-toggles-list').hidden = true;
    const rulesRo = document.getElementById('rules-readonly');
    rulesRo.hidden = false;
    rulesRo.innerHTML = '<span class="mp-ro-chip">Private</span><span class="mp-ro-chip">Timer on</span><span class="mp-ro-chip">No skips</span><span class="mp-ro-chip">No rebuzz</span>';
  }
}

// ── Socket Message Handlers ─────────────────────────────────────────────────
socket.onmessage = function (event) {
  let data;
  try { data = JSON.parse(event.data); } catch { return; }

  switch (data.type) {
    case 'error':
      socket.close(3000);
      showToast(data.error || 'Room error.', { type: 'error', duration: 5000 });
      renderLoadError(questionStageEl, {
        title: 'Cannot join room',
        message: data.error || 'The room returned an error.',
        retryLabel: 'Back to Live Rooms',
        onRetry: () => { window.location.href = '/multiplayer'; }
      });
      break;

    case 'room-notice':
      showToast(data.message || 'Room setting could not be applied.', { type: 'info', duration: 4200 });
      if (data.reason === 'private-set-solo-only') {
        setSelector?.setState({
          setName: data.setName || '',
          setNames: data.setNames || normalizeSetNames(data.setName)
        });
      }
      break;

    case 'buzz':
      socketOnBuzz(data);
      break;

    case 'change-username':
      logEvent(data.oldUsername, `is now ${data.newUsername}`);
      if (players[data.userId]) {
        players[data.userId].username = data.newUsername;
        renderPlayerStrip();
      }
      break;

    case 'force-username':
      showToast(data.message, { type: 'error' });
      break;

    case 'chat':
      logChat(data.username, data.message, false, data.userId);
      break;

    case 'chat-live-update':
      logChat(data.username, data.message, true, data.userId);
      break;

    case 'clear-stats':
      if (players[data.userId]) {
        for (const f of ['celerity', 'negs', 'points', 'tens', 'tuh', 'zeroes']) {
          players[data.userId][f] = 0;
        }
        renderPlayerStrip();
      }
      break;

    case 'connection-acknowledged':
      socketOnConnectionAcknowledged(data);
      break;

    case 'connection-acknowledged-query':
      socketOnConnectionAcknowledgedQuery(data);
      break;

    case 'connection-acknowledged-tossup':
      tossup = data.tossup || {};
      updateQuestionHeader(tossup);
      break;

    case 'end-of-set':
      showEndOfSetSummary();
      break;

    case 'difficulties':
      logEvent(data.username, data.value.length > 0 ? 'updated difficulty filter' : 'cleared difficulty filter', { coalesceKey: `diff:${data.username}` });
      setSelector?.setState({ difficulties: data.value });
      break;

    case 'packet-number':
      logEvent(data.username, data.value.length > 0 ? `selected rounds ${arrayToRange(data.value)}` : 'cleared round filter', { coalesceKey: `pkt:${data.username}` });
      setSelector?.setState({ packetNumbers: data.value || [] });
      break;

    case 'set-name': {
      const names = data.setNames || normalizeSetNames(data.value);
      if (data.reason === 'private-set-cleared') {
        showToast('Private upload cleared because another player joined the room.', { type: 'info', duration: 4500 });
        logEvent('', 'Switched back to public sets (private uploads are solo-only)');
      } else {
        logEvent(
          data.username,
          names.length > 0 ? `set room to ${selectedSetSummary(names)}` : 'switched to random sets',
          { coalesceKey: `set:${data.username}` }
        );
      }
      const nextState = { setName: data.value || '', setNames: names };
      if (Array.isArray(data.packetNumbers)) {
        nextState.packetNumbers = data.packetNumbers;
        nextState.rounds = [];
      }
      setSelector?.setState(nextState);
      break;
    }

    case 'give-answer':
      socketOnGiveAnswer(data);
      break;

    case 'bonus-start':
      socketOnBonusStart(data);
      break;

    case 'bonus-word':
      // Bonus text is sent and shown whole at bonus start.
      break;

    case 'bonus-answering':
      socketOnBonusAnswering(data);
      break;

    case 'bonus-prompt':
      if (barPhase === 'bonus-answering' || barPhase === 'checking') {
        setBarPhase('bonus-answering', {
          clearInput: true,
          promptText: data.directedPrompt || 'Be more specific',
          placeholder: 'Refine bonus answer…'
        });
        nudgeElement(buzzMorphEl);
      }
      break;

    case 'bonus-answer':
      socketOnBonusAnswer(data);
      break;

    case 'bonus-state':
      socketOnBonusState(data);
      break;

    case 'give-answer-live-update':
      if (activeBuzzer) {
        activeBuzzer.liveAnswer = data.message || '';
        renderPlayerStrip();
        if (barPhase === 'answering-other') {
          const live = activeBuzzer.liveAnswer ? `: “${activeBuzzer.liveAnswer}”` : ' is answering…';
          buzzOtherTextEl.textContent = `${activeBuzzer.username}${live}`;
        }
      }
      break;

    case 'join':
      socketOnJoin(data);
      break;

    case 'leave':
      socketOnLeave(data);
      break;

    case 'lost-buzzer-race':
      logEvent(data.username, 'lost the buzzer race');
      if (data.userId === USER_ID) {
        clearTimeout(buzzPendingTimer);
        nudgeElement(buzzMorphEl);
        if (activeBuzzer) setBarPhase('answering-other');
      }
      break;

    case 'next':
    case 'skip':
      socketOnNext(data);
      break;

    case 'no-questions-found':
      showToast('No questions found for the current filters.', { type: 'error', duration: 4500 });
      break;

    case 'pause':
      isPaused = Boolean(data.paused);
      logEvent(data.username, isPaused ? 'paused' : 'resumed', { coalesceKey: 'pause' });
      if (barPhase === 'reading') setBarPhase('reading');
      break;

    case 'reading-speed':
      logEvent(data.username, `set reading speed to ${data.value}`, { coalesceKey: `speed:${data.username}` });
      document.getElementById('reading-speed').value = data.value;
      document.getElementById('reading-speed-display').textContent = data.value;
      break;

    case 'ranked-state':
      socketOnRankedState(data);
      break;

    case 'ranked-waiting':
      logEvent('', data.message);
      break;

    case 'ranked-match-complete':
      socketOnRankedMatchComplete(data);
      break;

    case 'reveal-answer':
      socketOnRevealAnswer(data);
      break;

    case 'start':
      socketOnStart(data);
      break;

    case 'timer-update':
      updateTimerDisplay(data.timeRemaining, {
        phase: data.timerPhase || null,
        max: data.timerMax || null
      });
      break;

    case 'toggle-lock':
      isLockedRoom = Boolean(data.lock);
      renderRoomBadges();
      logEvent(data.username, data.lock ? 'locked the room' : 'unlocked the room');
      document.getElementById('toggle-lock').checked = data.lock;
      syncToggleVisuals();
      break;

    case 'toggle-rebuzz':
      logEvent(data.username, `${data.rebuzz ? 'enabled' : 'disabled'} rebuzzes`);
      document.getElementById('toggle-rebuzz').checked = data.rebuzz;
      syncToggleVisuals();
      break;

    case 'toggle-skip':
      allowSkip = Boolean(data.skip);
      logEvent(data.username, `${data.skip ? 'enabled' : 'disabled'} skipping`);
      document.getElementById('toggle-skip').checked = data.skip;
      syncToggleVisuals();
      if (barPhase === 'reading') setBarPhase('reading');
      break;

    case 'grading-mode':
      logEvent(data.username, `set grading to ${data.gradingMode === 'strict' ? 'strict' : 'regular'}`);
      document.getElementById('grading-mode').value = data.gradingMode === 'strict' ? 'strict' : 'regular';
      break;

    case 'toggle-timer':
      timerEnabled = Boolean(data.timer);
      logEvent(data.username, `${data.timer ? 'enabled' : 'disabled'} the timer`);
      document.getElementById('toggle-timer').checked = data.timer;
      if (!timerEnabled) clearTimerDisplay();
      syncToggleVisuals();
      break;

    case 'toggle-visibility':
      isPublicRoom = Boolean(data.public);
      timerEnabled = true;
      renderRoomBadges();
      logEvent(data.username, `made the room ${data.public ? 'public' : 'private'}`);
      document.getElementById('toggle-visibility').checked = data.public;
      document.getElementById('toggle-lock').disabled = data.public;
      document.getElementById('toggle-timer').disabled = data.public;
      document.getElementById('toggle-timer').checked = true;
      syncToggleVisuals();
      break;

    case 'update-categories':
      logEvent(data.username, 'updated categories', { coalesceKey: `cat:${data.username}` });
      categoryManager.import(
        data.categories || [],
        data.subcategories || [],
        data.alternateSubcategories || [],
        data.rounds || []
      );
      categoryManager.loadCategoryModal();
      setSelector?.setState({ rounds: data.rounds || [] });
      break;

    case 'update-question':
      typeWord(data.word, TEXT_REVEAL_KINDS.TOSSUP_QUESTION);
      break;

    case 'year-range':
      setSelector?.setState({ minYear: data.minYear, maxYear: data.maxYear });
      break;
  }
};

socket.onclose = function (event) {
  clearInterval(PING_INTERVAL_ID);
  if (event.code !== 3000) {
    showToast('Disconnected from room server.', { type: 'error', duration: 6000 });
    renderLoadError(questionStageEl, {
      title: 'Disconnected from room',
      message: 'Your WebSocket connection closed. Reconnect to jump back in.',
      retryLabel: 'Reconnect',
      onRetry: () => window.location.reload()
    });
    setBarPhase('connecting');
  }
};

function socketOnBuzz (message) {
  clearTimeout(buzzPendingTimer);
  finishTypewriter();
  activeBuzzer = { userId: message.userId, username: message.username, liveAnswer: '' };
  lastAnswerTimerMax = 50;
  logEvent(message.username, 'buzzed');
  renderPlayerStrip();

  if (message.userId === USER_ID) {
    setBarPhase('answering', { clearInput: true, promptText: '' });
  } else {
    setBarPhase('answering-other');
  }

  if (timerEnabled) {
    updateTimerDisplay(50, { phase: 'answer', max: 50 });
  }
}

function socketOnConnectionAcknowledged (message) {
  USER_ID = message.userId;
  window.localStorage.setItem('USER_ID', USER_ID);
  roomConnected = true;
  ensureQuestionElement();

  Object.keys(message.players || {}).forEach((userId) => {
    const p = message.players[userId];
    p.celerity = p.celerity?.correct?.average ?? 0;
    players[userId] = p;
  });

  isPermanentRoom = Boolean(message.isPermanent);
  isPublicRoom = Boolean(message.public);
  allowSkip = Boolean(message.skip);
  canBuzz = Boolean(message.canBuzz);

  document.getElementById('toggle-rebuzz').checked = Boolean(message.rebuzz);
  document.getElementById('toggle-skip').checked = allowSkip;
  timerEnabled = Boolean(message.timer);
  document.getElementById('toggle-timer').checked = timerEnabled;
  document.getElementById('toggle-timer').disabled = isPublicRoom;
  clearTimerDisplay();
  document.getElementById('toggle-visibility').checked = isPublicRoom;
  document.getElementById('toggle-lock').disabled = isPublicRoom;
  document.getElementById('reading-speed').value = message.readingSpeed;
  document.getElementById('reading-speed-display').textContent = message.readingSpeed;
  syncToggleVisuals();

  if (isPermanentRoom) {
    document.getElementById('toggle-visibility').disabled = true;
    applyPermanentOrRankedLockUI({
      bannerText: 'Permanent room — categories and public visibility are locked.',
      lockedCategories: true
    });
  }

  renderRoomBadges();
  renderPlayerStrip();
  setSelector?.refreshList();

  switch (message.questionProgress) {
    case 0:
      setBarPhase('idle');
      break;
    case 1:
      if (message.buzzedIn) {
        const buzzerPlayer = players[message.buzzedIn];
        activeBuzzer = {
          userId: message.buzzedIn,
          username: buzzerPlayer?.username || 'Player',
          liveAnswer: ''
        };
        setBarPhase(message.buzzedIn === USER_ID ? 'answering' : 'answering-other');
      } else {
        setBarPhase('reading');
      }
      break;
    case 2:
      setBarPhase('resolved');
      break;
  }

  if (changedCategories) publishCategoryUpdate();
}

function socketOnConnectionAcknowledgedQuery (message) {
  categoryManager.loadCategoryModal();
  setSelector?.setState({
    setName: message.setName || '',
    setNames: message.setNames || normalizeSetNames(message.setName),
    packetNumbers: message.packetNumbers || [],
    rounds: message.rounds || [],
    difficulties: message.difficulties || [],
    minYear: message.minYear,
    maxYear: message.maxYear
  });
  document.getElementById('grading-mode').value = message.gradingMode === 'strict' ? 'strict' : 'regular';
  syncToggleVisuals();
}

async function socketOnGiveAnswer (message) {
  const {
    userId,
    username: actor,
    givenAnswer,
    directive,
    directedPrompt,
    score,
    celerity,
    buzzpointIndex
  } = message;

  logBuzzVerdict(actor, givenAnswer, directive, score);

  if (directive === 'prompt') {
    if (userId === USER_ID) {
      setBarPhase('answering', {
        clearInput: true,
        promptText: directedPrompt || 'Be more specific',
        placeholder: 'Refine your answer…'
      });
      nudgeElement(buzzMorphEl);
    } else if (activeBuzzer) {
      activeBuzzer.liveAnswer = '';
      renderPlayerStrip();
    }
    return;
  }

  // Final verdict on this buzz
  activeBuzzer = null;
  setTimerHairline(0, { active: false });

  if (players[userId]) {
    if (score > 0) players[userId].tens = (players[userId].tens || 0) + 1;
    else if (score < 0) players[userId].negs = (players[userId].negs || 0) + 1;
    players[userId].points = (players[userId].points || 0) + score;
    players[userId].tuh = (players[userId].tuh || 0) + 1;
    players[userId].celerity = celerity;
  }
  renderPlayerStrip();

  verdictPillEl.hidden = false;
  verdictPillEl.dataset.verdict = directive === 'accept' ? 'correct' : 'incorrect';
  verdictPillEl.textContent = `${actor}: “${givenAnswer}” · ${directive === 'accept' ? `+${score}` : 'Incorrect'}`;
  lastQuestionVerdict = { directive, username: actor, givenAnswer, score, buzzpointIndex };

  if (directive === 'accept') {
    canBuzz = false;
    answerCardEl.dataset.verdict = 'correct';
  } else if (directive === 'reject') {
    if (userId === USER_ID && !document.getElementById('toggle-rebuzz').checked) {
      canBuzz = false;
    }
    if (barPhase !== 'resolved') {
      setBarPhase('reading');
    }
  }

  if (userId === USER_ID && (await account.getUsername())) {
    questionStats.recordTossup(
      message.tossup,
      score > 0,
      score,
      message.perQuestionCelerity,
      true,
      message.buzzpointIndex,
      givenAnswer
    );
  }

  if (audio.soundEffects && userId === USER_ID) {
    if (directive === 'accept' && score > 0) audio.correct.play();
    else if (directive === 'reject') audio.incorrect.play();
  }
}

function socketOnRevealAnswer (data) {
  resetTypewriter();
  clearTimerDisplay();
  activeBuzzer = null;
  if (tossup) {
    tossup.question = data.question;
    tossup.answer = data.answer;
    tossup.acceptedAnswers = data.acceptedAnswers;
    tossup.matchedAnswerIndex = data.matchedAnswerIndex;
  }
  ensureQuestionElement().innerHTML = data.question;
  answerEl.dataset.rawAnswer = data.answer;
  cancelAnswerReveal();
  answerReveal = revealHTML(answerEl, 'ANSWER: ' + formatAnswerReveal(data.answer, data.acceptedAnswers, data.matchedAnswerIndex), { kind: TEXT_REVEAL_KINDS.REVEAL_ANSWER });

  if (tossup?.set?.name && tossup?.packet?.number) {
    actionRoundLink.href = roundPageUrl(tossup.set.name, tossup.packet.number);
    actionRoundLink.hidden = false;
  } else {
    actionRoundLink.hidden = true;
  }

  setReveal(answerRevealEl, true);
  renderPlayerStrip();
  setBarPhase('resolved');
}

function isBonusOwner () {
  return Boolean(bonusState) && bonusState.ownerId === USER_ID;
}

function bonusOtherLabel () {
  const name = bonusState?.ownerName || 'The other side';
  return `${name} has the bonus and is answering…`;
}

function bonusHistoryKey (b) {
  return String(b?._id || b?.number || b?.question || '');
}

function recordRoomBonus (data, b, { fromState = false } = {}) {
  // Only the player who gave the bonus answer records it. A reconnected client
  // gets a resolved bonus-state after the header already includes the score.
  if (fromState || data.userId !== USER_ID) return;
  const partsCount = Number.isInteger(b?.partsCount) && b.partsCount > 0 ? b.partsCount : 1;
  const pointsPerPart = new Array(partsCount).fill(0);
  pointsPerPart[0] = Math.max(0, Number(data.score) || 0);
  questionStats.recordBonus({
    ...b,
    tossupNumber: b?.tossupNumber ?? tossup?.number ?? tossup?.questionNumber,
    packetNumber: b?.packetNumber ?? tossup?.packet?.number ?? tossup?.packetNumber
  }, pointsPerPart, true);
}

function socketOnBonusStart (data) {
  const b = data.bonus || {};
  resolvedBonusKey = null;
  bonusState = {
    ownerId: data.ownerId,
    ownerName: data.ownerName || players[data.ownerId]?.username || 'Player',
    team: data.team ?? null,
    bonus: b,
    question: data.fullQuestion || data.question || b.question || '',
    phase: 'reading',
    result: null
  };
  activeBuzzer = null;
  lastAnswerTimerMax = 0;
  resetTypewriter();
  cancelAnswerReveal();
  clearTimerDisplay();
  ensureQuestionElement().textContent = bonusState.question;
  setPromptBanner('');
  verdictPillEl.hidden = true;
  updateQuestionHeader({ ...(tossup || {}), ...b });
  logEvent(bonusState.ownerName, 'earned the bonus');
  setBarPhase('bonus-reading', { label: isBonusOwner() ? 'Reading bonus…' : `${bonusState.ownerName} has the bonus` });
  setReveal(answerRevealEl, false);
}

function socketOnBonusAnswering (data) {
  if (!bonusState) return;
  bonusState.phase = 'answering';
  if (data.ownerName) bonusState.ownerName = data.ownerName;
  if (isBonusOwner()) {
    setBarPhase('bonus-answering', { clearInput: true, placeholder: 'Bonus answer…', promptText: '' });
  } else {
    setBarPhase('bonus-other', { text: bonusOtherLabel() });
  }
}

function socketOnBonusAnswer (data, opts = {}) {
  if (!bonusState) return;
  finishTypewriter();
  clearTimerDisplay();
  const b = data.bonus || bonusState.bonus || {};
  const key = bonusHistoryKey(b);
  const alreadyResolved = resolvedBonusKey === key;
  if (!alreadyResolved && !opts.fromState && data.score > 0 && players[data.userId]) {
    players[data.userId].points = (players[data.userId].points || 0) + data.score;
  }
  renderPlayerStrip();
  answerEl.dataset.rawAnswer = data.answer || '';
  cancelAnswerReveal();
  answerReveal = revealHTML(answerEl, 'ANSWER: ' + formatAnswerReveal(data.answer, data.acceptedAnswers, data.matchedAnswerIndex), { kind: TEXT_REVEAL_KINDS.ANSWER });
  setReveal(answerRevealEl, true);
  answerCardEl.dataset.verdict = data.directive === 'accept' ? 'correct' : 'incorrect';
  verdictPillEl.hidden = false;
  verdictPillEl.dataset.verdict = data.directive === 'accept' ? 'correct' : 'incorrect';
  const who = data.username || bonusState.ownerName || 'Player';
  const tag = data.directive === 'accept' ? `+${data.score}` : (data.timeout ? 'Time' : 'Incorrect');
  verdictPillEl.textContent = `Bonus · ${who}${data.givenAnswer ? `: “${data.givenAnswer}”` : ''} · ${tag}`;
  if (!alreadyResolved) {
    resolvedBonusKey = key;
    logEvent(who, data.directive === 'accept'
      ? `answered the bonus correctly (+${data.score})`
      : data.timeout ? 'ran out of time on the bonus' : 'answered the bonus incorrectly');
    logBonusHistory(data);
    recordRoomBonus(data, b, opts);
    if (audio.soundEffects && (data.userId === USER_ID || isBonusOwner())) {
      if (data.directive === 'accept') audio.correct.play();
      else audio.incorrect.play();
    }
  }
  bonusState.phase = 'resolved';
  bonusState.result = data;
  setBarPhase('resolved');
}

function socketOnBonusState (data) {
  const b = data.bonus || {};
  bonusState = {
    ownerId: data.ownerId,
    ownerName: data.ownerName || players[data.ownerId]?.username || 'Player',
    team: data.team ?? null,
    bonus: b,
    question: data.fullQuestion || data.question || b.question || '',
    phase: data.phase,
    result: data.result || null
  };
  resetTypewriter();
  ensureQuestionElement().textContent = bonusState.question;
  setPromptBanner('');
  updateQuestionHeader({ ...(tossup || {}), ...b });
  if (data.phase === 'reading') {
    setBarPhase('bonus-reading', { label: isBonusOwner() ? 'Reading bonus…' : `${bonusState.ownerName} has the bonus` });
  } else if (data.phase === 'answering') {
    if (isBonusOwner()) setBarPhase('bonus-answering', { placeholder: 'Bonus answer…' });
    else setBarPhase('bonus-other', { text: bonusOtherLabel() });
  } else if (data.phase === 'resolved' && data.result) {
    socketOnBonusAnswer({ ...data.result, bonus: b }, { fromState: true });
  }
}

function socketOnJoin (message) {
  const { userId, username: joinedName } = message;
  logEvent(joinedName, 'joined');
  if (userId === USER_ID) return;

  if (message.isNew) {
    message.user.celerity = message.user.celerity?.correct?.average ?? 0;
    players[userId] = message.user;
  } else if (players[userId]) {
    players[userId].isOnline = true;
  }
  renderPlayerStrip();
  setSelector?.refreshList();
}

function socketOnLeave (message) {
  logEvent(message.username, 'left');
  if (players[message.userId]) players[message.userId].isOnline = false;
  liveChatDrafts.delete(message.userId);
  updateTypingIndicator();
  renderPlayerStrip();
  setSelector?.refreshList();
}

function socketOnStart (message) {
  logEvent(message.username, 'started the game');
  resetTypewriter();
  cancelAnswerReveal();
  clearTimerDisplay();
  activeBuzzer = null;
  bonusState = null;
  resolvedBonusKey = null;
  lastQuestionVerdict = null;
  canBuzz = true;
  isPaused = false;
  currentQuestionLogged = false;
  tossup = message.tossup || {};
  ensureQuestionElement().innerHTML = '';
  setReveal(answerRevealEl, false);
  answerEl.textContent = '';
  verdictPillEl.hidden = true;
  answerCardEl.dataset.verdict = '';
  updateQuestionHeader(tossup);
  renderPlayerStrip();
  setBarPhase('reading');
}

function socketOnNext (message) {
  logEvent(message.username, message.type === 'skip' ? 'skipped' : 'next question', { coalesceKey: 'advance' });
  finishTypewriter();
  finishAnswerReveal();

  logCurrentQuestion();

  cancelAnswerReveal();
  currentQuestionLogged = false;
  tossup = message.tossup || {};
  activeBuzzer = null;
  bonusState = null;
  resolvedBonusKey = null;
  lastQuestionVerdict = null;
  canBuzz = true;
  isPaused = false;
  resetTypewriter();
  clearTimerDisplay();
  ensureQuestionElement().innerHTML = '';
  setReveal(answerRevealEl, false);
  answerEl.textContent = '';
  verdictPillEl.hidden = true;
  answerCardEl.dataset.verdict = '';
  updateQuestionHeader(tossup);
  renderPlayerStrip();
  setBarPhase('reading');
}

function socketOnRankedState (message) {
  const slot = document.getElementById('ranked-banner-slot');
  slot.innerHTML = `
    <div class="mp-ranked-banner">
      <strong>Ranked ${escapeHTML(message.mode.label)}</strong>
      <span>${message.questionCount} tossups · locked settings</span>
    </div>
  `;
  applyPermanentOrRankedLockUI({
    bannerText: 'Ranked match — room settings and categories are locked.',
    lockedCategories: true,
    lockAll: true
  });
  if (message.matchComplete && message.result) {
    socketOnRankedMatchComplete({ result: message.result });
  }
}

function socketOnRankedMatchComplete (message) {
  const result = message.result;
  setBarPhase('resolved', { matchOver: true });
  const ownChange = result.ratingChanges[username];
  const lines = Object.entries(result.scores)
    .map(([player, score]) => {
      const c = result.ratingChanges[player];
      const sign = c.delta >= 0 ? '+' : '';
      return `${player}: ${score} (${c.before} → ${c.after}, ${sign}${c.delta})`;
    })
    .join(' · ');

  logEvent('', `Ranked match complete — ${lines}`);
  if (ownChange) {
    const sign = ownChange.delta >= 0 ? '+' : '';
    showToast(`Match complete! Rating ${ownChange.before} → ${ownChange.after} (${sign}${ownChange.delta}).`, { type: 'success', duration: 6000 });
  }
}

const PING_INTERVAL_ID = setInterval(() => {
  send({ type: 'ping' });
}, 45000);

// ── UI Interactions ─────────────────────────────────────────────────────────
buzzBtn.addEventListener('click', () => {
  buzzBtn.blur();
  if (barPhase === 'idle') {
    send({ type: 'start' });
    return;
  }
  if (barPhase === 'resolved') {
    send({ type: 'next' });
    return;
  }
  if (barPhase === 'reading' && canBuzz && !isPaused) {
    if (audio.soundEffects) audio.buzz.play();
    setBarPhase('buzz-pending');
    send({ type: 'buzz' });
    send({ type: 'give-answer-live-update', message: '' });
    clearTimeout(buzzPendingTimer);
    buzzPendingTimer = setTimeout(() => {
      if (barPhase === 'buzz-pending') setBarPhase('reading');
    }, 1500);
  }
});

pauseBtn.addEventListener('click', () => {
  pauseBtn.blur();
  const seconds = parseFloat(timerEl.querySelector('.face').innerText) || 0;
  const tenths = parseFloat(timerEl.querySelector('.fraction').innerText) || 0;
  send({ type: 'pause', pausedTime: (seconds + tenths) * 10 });
});

skipBtn.addEventListener('click', () => {
  skipBtn.blur();
  send({ type: 'skip' });
});

answerForm.addEventListener('submit', (event) => {
  event.preventDefault();
  event.stopPropagation();
  const answer = answerInput.value;
  if (!answer.trim()) return;
  const sendingBonus = barPhase === 'bonus-answering' || barPhase === 'bonus-other';
  setBarPhase('checking');
  send(sendingBonus
    ? { type: 'give-bonus-answer', givenAnswer: answer }
    : { type: 'give-answer', givenAnswer: answer });
});

answerInput.addEventListener('input', () => {
  if (barPhase !== 'bonus-answering' && barPhase !== 'bonus-other') {
    send({ type: 'give-answer-live-update', message: answerInput.value });
  }
});

chatForm.addEventListener('submit', (event) => {
  event.preventDefault();
  event.stopPropagation();
  const message = chatInput.value;
  chatInput.value = '';
  chatInput.blur();
  send({ type: 'chat', message });
});

chatInput.addEventListener('input', () => {
  send({ type: 'chat-live-update', message: chatInput.value });
});

actionCopyIdBtn.addEventListener('click', () => {
  if (!tossup?._id) return;
  navigator.clipboard.writeText(tossup._id).then(() => {
    showToast('Question ID copied.', { type: 'info' });
  }).catch(() => {});
});

document.getElementById('report-current-question').addEventListener('click', (e) => {
  e.preventDefault();
  document.getElementById('report-question-id').value = tossup?._id || '';
  window.bootstrap.Modal.getOrCreateInstance(document.getElementById('report-question-modal')).show();
});

document.getElementById('report-question-submit').addEventListener('click', async () => {
  const submitBtn = document.getElementById('report-question-submit');
  const questionId = document.getElementById('report-question-id').value;
  const reason = document.getElementById('report-question-reason').value;
  const description = document.getElementById('report-question-description').value;
  submitBtn.disabled = true;
  try {
    const result = await api.reportQuestion(questionId, reason, description);
    if (result && result.ok === false) throw new Error(result.error || 'Report failed');
    window.bootstrap?.Modal.getOrCreateInstance(document.getElementById('report-question-modal')).hide();
    showToast('Report sent. Thank you — it will be reviewed.', { type: 'success' });
  } catch (error) {
    showToast(error?.message || 'Could not send the report — try again.', { type: 'error' });
  } finally {
    submitBtn.disabled = false;
  }
});

document.getElementById('clear-stats').addEventListener('click', function (event) {
  if (event.detail) this.blur();
  send({ type: 'clear-stats' });
});

document.getElementById('reading-speed').addEventListener('input', function () {
  document.getElementById('reading-speed-display').textContent = this.value;
});

document.getElementById('reading-speed').addEventListener('change', function () {
  send({ type: 'reading-speed', value: this.value });
});

document.getElementById('toggle-lock').addEventListener('click', function (event) {
  if (event.detail) this.blur();
  send({ type: 'toggle-lock', lock: this.checked });
});

document.getElementById('toggle-rebuzz').addEventListener('click', function (event) {
  if (event.detail) this.blur();
  send({ type: 'toggle-rebuzz', rebuzz: this.checked });
});

document.getElementById('toggle-skip').addEventListener('click', function (event) {
  if (event.detail) this.blur();
  send({ type: 'toggle-skip', skip: this.checked });
});

document.getElementById('grading-mode').addEventListener('change', function () {
  send({ type: 'grading-mode', gradingMode: this.value === 'strict' ? 'strict' : 'regular' });
});

document.getElementById('toggle-timer').addEventListener('click', function (event) {
  if (event.detail) this.blur();
  send({ type: 'toggle-timer', timer: this.checked });
});

document.getElementById('toggle-visibility').addEventListener('click', function (event) {
  if (event.detail) this.blur();
  send({ type: 'toggle-visibility', public: this.checked });
});

document.querySelectorAll('#categories input').forEach((input) => {
  input.addEventListener('click', function () {
    this.blur();
    categoryManager.updateCategory(input.dataset.category);
    categoryManager.loadCategoryModal();
    publishCategoryUpdate();
  });
});

// ── Keyboard Shortcuts ──────────────────────────────────────────────────────
document.addEventListener('keydown', (event) => {
  if (document.querySelector('.modal.show')) return;

  if (event.key === 'Escape' && document.activeElement === chatInput) {
    chatInput.value = '';
    chatInput.blur();
    send({ type: 'chat-live-update', message: '' });
    return;
  }

  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
  // Let Space/Enter activate a focused button or link normally.
  if ((event.key === ' ' || event.key === 'Enter') && ['BUTTON', 'A', 'SUMMARY'].includes(document.activeElement?.tagName)) return;
  if (event.ctrlKey || event.metaKey || event.altKey) return;

  if (event.key === 'Enter') {
    event.preventDefault();
    if (window.matchMedia('(max-width: 991.98px)').matches) mobileRailDrawer.open();
    if (activeRailTab !== 'chat') railTabsSeg.setValue('chat');
    chatInput.focus({ preventScroll: true });
    return;
  }

  if (event.key === ' ') {
    if (barPhase === 'reading' && canBuzz && !isPaused) {
      event.preventDefault();
      buzzBtn.click();
    }
    return;
  }

  switch (event.key.toLowerCase()) {
    case 'n':
    case 's':
      if (barPhase === 'idle' || barPhase === 'resolved') {
        event.preventDefault();
        buzzBtn.click();
      } else if (barPhase === 'reading' && allowSkip) {
        event.preventDefault();
        skipBtn.click();
      }
      break;
    case 'p':
      if (barPhase === 'reading') {
        event.preventDefault();
        pauseBtn.click();
      }
      break;
    case 'g':
      event.preventDefault();
      settingsDrawer.toggle();
      break;
    case 'k':
      event.preventDefault();
      roomHistoryEl.getElementsByClassName('card-header-clickable')[0]?.click();
      break;
    case 't':
      event.preventDefault();
      roomHistoryEl.getElementsByClassName('star-tossup')[0]?.click();
      break;
    case 'y':
      event.preventDefault();
      if (tossup?._id) {
        navigator.clipboard.writeText(tossup._id).then(() => {
          showToast('Question ID copied.', { type: 'info' });
        }).catch(() => {});
      }
      break;
  }
});

// ── Unified Editorial Set Picker Init ───────────────────────────────────────
async function fetchPacketsForSet (setName) {
  if (!setName) return [];
  return await api.getPacketsForSet(setName);
}

// Sent straight away, without looking up the packets first (the server fills
// them in), so a quick Start can't reach the room before the chosen set does.
function applySetNames (setNames) {
  const selectedNames = normalizeSetNames(setNames);
  const singleSetName = selectedNames.length === 1 ? selectedNames[0] : '';

  send({
    type: 'set-name',
    value: singleSetName,
    setNames: selectedNames
  });
}

setSelector = initSetSelector({
  sets: api.getSetList(),
  isNew: api.isSetNew,
  addedAt: api.setAddedAt,
  isPrivate: api.isSetPrivate,
  canUsePrivate: () => getOnlineCount() <= 1,
  showRoundsFilter: true,
  rounds: api.getRounds(),
  levels: api.getLevels(),
  levelOf: (name) => api.setLevel(name),
  fetchPackets: fetchPacketsForSet,
  state: {
    setName: '',
    setNames: [],
    packetNumbers: [],
    rounds: [],
    difficulties: [],
    minYear: undefined,
    maxYear: null
  },
  on: {
    onSetNamesChange: applySetNames,
    onPacketsChange: (numbers) => {
      send({ type: 'packet-number', value: numbers });
    },
    onRoundsChange: (rounds) => {
      const { categories, subcategories, alternateSubcategories } = categoryManager.export();
      categoryManager.import(categories, subcategories, alternateSubcategories, rounds || []);
      publishCategoryUpdate();
    },
    onDifficultiesChange: (difficulties) => {
      send({ type: 'difficulties', value: difficulties });
    },
    onYearRangeChange: (minYear, maxYear) => {
      send({ type: 'year-range', minYear, maxYear });
    },
    onPrivateBlocked: () => {
      showToast('Private uploads can only be played when you are alone in a room.', { type: 'info' });
    }
  }
});

setBarPhase('connecting');
