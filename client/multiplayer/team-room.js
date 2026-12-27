/* globals WebSocket */

import account from '../accounts.js';
import questionStats from '../auth/question-stats.js';
import api from '../api/index.js';
import audio from '../audio/index.js';
import CategoryManager from '../utilities/category-manager.js';
import { roundLabel, roundPageUrl } from '../utilities/rounds.js';
import { levelLabel } from '../utilities/levels.js';
import { initSetSelector } from '../utilities/set-selector.js';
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

// ── Bootstrap ───────────────────────────────────────────────────────────────
const PATH_PREFIX = '/multiplayer/team/';
const roomName = decodeURIComponent(
  window.location.pathname.startsWith(PATH_PREFIX)
    ? window.location.pathname.substring(PATH_PREFIX.length)
    : ''
);
document.getElementById('room-title').textContent = roomName.replaceAll('-', ' ') || 'Team Room';
document.title = `${roomName.replaceAll('-', ' ') || 'Team Room'} — Science Bowl Reader`;

const accountUsername = await account.getUsername();
if (!accountUsername) {
  window.location.href = '/user/login?redirect=' +
    encodeURIComponent(window.location.pathname + window.location.search);
  throw new Error('Team mode requires an authenticated account.');
}

const search = new URLSearchParams(window.location.search);
const initialTeamCount = parseInt(search.get('teamCount') || '2', 10);
const isPrivate = search.get('private') === 'true';

let schoolId = '';
try {
  const r = await fetch('/auth/get-profile');
  if (r.ok) {
    const { user } = await r.json();
    if (user?.school?._id) schoolId = String(user.school._id);
  }
} catch { /* ignore */ }

let USER_ID = window.localStorage.getItem('USER_ID') || 'unknown';

// ── DOM References ──────────────────────────────────────────────────────────
const stripEl = document.getElementById('team-strip');
const statusEl = document.getElementById('status');
const teamCountBadgeEl = document.getElementById('team-count-badge');
const privacyBadgeEl = document.getElementById('privacy-badge');
const hdrSetNameEl = document.getElementById('hdr-set-name');
const hdrDotPacketEl = document.getElementById('hdr-dot-packet');
const packetInfoEl = document.getElementById('packet-number-info');
const hdrDotNumEl = document.getElementById('hdr-dot-num');
const questionNumEl = document.getElementById('question-number-info');
const questionCatEl = document.getElementById('question-category');
const questionLvlEl = document.getElementById('question-level');
const timerEl = document.getElementById('timer');
const questionStageEl = document.getElementById('question-stage');
let questionEl = document.getElementById('question');

const answerRevealEl = document.getElementById('answer-reveal');
const answerCardEl = document.getElementById('answer-card');
const answerEl = document.getElementById('answer');
const verdictPillEl = document.getElementById('verdict-pill');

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

const settingsDrawer = createDrawerController(
  document.getElementById('settings-drawer'),
  document.getElementById('settings-backdrop')
);
const railEl = document.getElementById('mp-rail');
const mobileMq = window.matchMedia('(max-width: 991.98px)');
function syncRailInert () {
  if (!mobileMq.matches) {
    railEl.inert = false;
    railEl.removeAttribute('aria-hidden');
  } else {
    railEl.inert = railEl.dataset.open !== 'true';
  }
}

const mobileRailDrawer = createDrawerController(
  railEl,
  document.getElementById('rail-backdrop'),
  {
    onOpen: () => {
      mobileChatDot.hidden = true;
      if (activeRailTab === 'chat') chatUnreadDot.hidden = true;
      syncRailInert();
    },
    onClose: () => syncRailInert()
  }
);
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
    showToast('Team room link copied.', { type: 'success' });
  }).catch(() => {});
});

// ── State ───────────────────────────────────────────────────────────────────
const categoryManager = new CategoryManager();
const liveChatDrafts = new Map();
let setSelector = null;

const state = {
  teamCount: initialTeamCount,
  teamNames: [],
  teams: {}, // userId -> teamIdx
  lockedTeams: new Set(),
  players: {}, // userId -> { username, points, isOnline, ... }
  myTeam: null,
  activeBuzzer: null, // { userId, username, team, liveAnswer }
  tossup: {},
  allowSkip: false,
  isPaused: false,
  timerEnabled: true,
  lastQuestionVerdict: null,
  barPhase: 'connecting',
  buzzPendingTimer: null,
  lastAnswerTimerMax: 50
};
let bonusState = null; // { ownerId, ownerName, team, bonus, question, phase, result }
let resolvedBonusKey = null;

function ensureQuestionElement () {
  clearLoadingTimer(questionStageEl);
  let q = document.getElementById('question');
  if (!q || !questionStageEl.contains(q)) {
    q = document.createElement('div');
    q.className = 'tossup';
    q.id = 'question';
    questionStageEl.replaceChildren(q);
  }
  questionEl = q;
  return q;
}

renderLoading(questionStageEl, 'stage', 1, { slowText: 'Connecting to team room…' });

// ── Smooth Typewriter ───────────────────────────────────────────────────────
// Words arrive from the server; each is typed character by character over the
// same delay the server waits before the next word.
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

// ── Rendering: Teams, Header & Morphing Buzz Bar ────────────────────────────
function normalizeSetNames (value) {
  if (Array.isArray(value)) return [...new Set(value.map(s => String(s || '').trim()).filter(Boolean))];
  const single = String(value || '').trim();
  return single ? [single] : [];
}

function myTeamLocked () {
  return typeof state.myTeam === 'number' && state.lockedTeams.has(state.myTeam);
}

function renderTeams () {
  teamCountBadgeEl.textContent = `${state.teamCount} teams`;
  stripEl.style.setProperty('--teams', String(state.teamCount));
  const focusedJoin = document.activeElement?.matches?.('[data-join-team]') && stripEl.contains(document.activeElement)
    ? document.activeElement.dataset.joinTeam
    : null;
  stripEl.innerHTML = '';

  const sums = new Array(state.teamCount).fill(0);
  const members = Array.from({ length: state.teamCount }, () => []);
  for (const [uid, p] of Object.entries(state.players)) {
    const t = state.teams[uid];
    if (typeof t !== 'number' || t < 0 || t >= state.teamCount) continue;
    sums[t] += p.points || 0;
    members[t].push({ uid, name: p.username || uid, points: p.points || 0 });
  }

  for (let i = 0; i < state.teamCount; i++) {
    const isMine = state.myTeam === i;
    const isLocked = state.lockedTeams.has(i);
    const isBuzzedTeam = state.activeBuzzer && state.activeBuzzer.team === i;
    const teamName = state.teamNames[i] || `Team ${i + 1}`;

    const tile = document.createElement('div');
    tile.className = `team-tile team-colors-${i} mp-team-tile`;
    tile.dataset.team = String(i);
    tile.dataset.mine = isMine ? 'true' : 'false';
    tile.dataset.locked = isLocked ? 'true' : 'false';
    tile.dataset.buzzed = isBuzzedTeam ? 'true' : 'false';

    const buzzMeta = isBuzzedTeam
      ? `<div class="mp-team-buzz-live"><span class="mp-buzz-lamp"></span><span>${escapeHTML(state.activeBuzzer.username)}${state.activeBuzzer.liveAnswer ? `: “${escapeHTML(state.activeBuzzer.liveAnswer)}”` : ' buzzed!'}</span></div>`
      : '';

    const memberHtml = members[i].length > 0
      ? members[i].map(m => `<span class="mp-team-member${m.uid === USER_ID ? ' is-self' : ''}">${escapeHTML(m.name)} <small>${m.points}</small></span>`).join('')
      : '<span class="mp-team-empty">No players yet</span>';

    tile.innerHTML = `
      <div class="mp-team-tile__top">
        <div class="team-name">
          ${escapeHTML(teamName)}
          ${isLocked ? '<span class="team-locked-label">Locked out</span>' : ''}
        </div>
        <div class="mp-team-tile__right">
          <div class="team-score">${sums[i]}</div>
          ${isMine
            ? '<span class="mp-team-yours">Your team</span>'
            : `<button type="button" class="mp-team-join-btn m-pressable" data-join-team="${i}" ${state.activeBuzzer ? 'disabled' : ''}>Join</button>`}
        </div>
      </div>
      ${buzzMeta}
      <div class="team-members mp-team-members">${memberHtml}</div>
    `;

    tile.querySelector('[data-join-team]')?.addEventListener('click', () => {
      send({ type: 'select-team', team: i });
    });

    stripEl.appendChild(tile);
  }
  if (focusedJoin !== null) {
    const nextBtn = stripEl.querySelector(`[data-join-team="${focusedJoin}"]`);
    if (nextBtn && !nextBtn.disabled) {
      try { nextBtn.focus({ preventScroll: true }); } catch { /* ignore */ }
    }
  }
}

function updateQuestionHeader (t) {
  hdrSetNameEl.textContent = t?.set?.name || 'Ready to play';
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

  const lvl = levelLabel(t?.set?.difficulty ?? t?.difficulty);
  if (lvl) {
    questionLvlEl.textContent = lvl;
    questionLvlEl.classList.remove('d-none');
  } else {
    questionLvlEl.classList.add('d-none');
  }
}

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
  state.barPhase = nextPhase;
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

      case 'reading': {
        const locked = myTeamLocked();
        dataBarState = 'reading';
        primaryLabel = locked ? 'Team locked out' : 'Buzz';
        primaryKbd = locked ? '' : 'Space';
        primaryDisabled = locked || state.isPaused;
        showPause = true;
        showSkip = state.allowSkip;
        setPromptBanner('');
        setTimerHairline(0, { active: false });
        break;
      }

      case 'buzz-pending':
        dataBarState = 'buzz-pending';
        primaryLabel = 'Buzzing…';
        primaryKbd = '';
        primaryDisabled = true;
        break;

      case 'answering':
        dataBarState = 'answering';
        answerInput.placeholder = opts.placeholder || 'Type your team’s answer…';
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
        const who = state.activeBuzzer?.username || 'Another player';
        const tIdx = state.activeBuzzer?.team;
        const tName = typeof tIdx === 'number' ? (state.teamNames[tIdx] || `Team ${tIdx + 1}`) : '';
        const live = state.activeBuzzer?.liveAnswer ? `: “${state.activeBuzzer.liveAnswer}”` : ' is answering…';
        buzzOtherTextEl.textContent = `${who}${tName ? ` (${tName})` : ''}${live}`;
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
        buzzOtherTextEl.textContent = opts.text || 'The other team is answering the bonus…';
        setPromptBanner('');
        break;

      case 'resolved':
        dataBarState = 'resolved';
        primaryLabel = 'Next';
        primaryKbd = 'N';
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
    pauseLabelEl.textContent = state.isPaused ? 'Resume' : 'Pause';

    skipBtn.classList.toggle('is-collapsed', !showSkip);
    skipBtn.inert = !showSkip;
    skipBtn.disabled = !showSkip;

    if (focusInput) answerInput.focus({ preventScroll: true });
  });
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
  if (!state.tossup || Object.keys(state.tossup).length === 0) return;
  if (!state.tossup.question) {
    if (!questionEl?.innerHTML) return;
    state.tossup.question = questionEl.innerHTML;
  }
  if (!state.tossup.answer) {
    state.tossup.answer = answerEl.dataset.rawAnswer ?? answerEl.innerHTML.replace('ANSWER: ', '');
  }
  appendHistoryCard(state.tossup, state.lastQuestionVerdict);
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

function isBonusOwner () {
  if (!bonusState) return false;
  if (bonusState.team != null && state.myTeam != null) return bonusState.team === state.myTeam;
  return bonusState.ownerId === USER_ID;
}

function bonusTeamName () {
  const t = bonusState?.team;
  return typeof t === 'number' ? (state.teamNames[t] || `Team ${t + 1}`) : '';
}

function bonusOwnerLabel () {
  const team = bonusTeamName();
  return team ? `${team} has the bonus` : `${bonusState?.ownerName || 'The other side'} has the bonus`;
}

function bonusOtherLabel () {
  const team = bonusTeamName();
  return `${team || bonusState?.ownerName || 'The other side'} is answering the bonus…`;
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
  const t = state.tossup || {};
  questionStats.recordBonus({
    ...b,
    tossupNumber: b?.tossupNumber ?? t.number ?? t.questionNumber,
    packetNumber: b?.packetNumber ?? t.packet?.number ?? t.packetNumber
  }, pointsPerPart, true);
}

function socketOnBonusStart (data) {
  const b = data.bonus || {};
  resolvedBonusKey = null;
  bonusState = {
    ownerId: data.ownerId,
    ownerName: data.ownerName || state.players[data.ownerId]?.username || 'Player',
    team: data.team ?? null,
    bonus: b,
    question: data.fullQuestion || data.question || b.question || '',
    phase: 'reading',
    result: null
  };
  state.activeBuzzer = null;
  state.lastAnswerTimerMax = 0;
  state.lockedTeams.clear();
  resetTypewriter();
  cancelAnswerReveal();
  clearTimerDisplay();
  ensureQuestionElement().textContent = bonusState.question;
  setPromptBanner('');
  verdictPillEl.hidden = true;
  updateQuestionHeader({ ...(state.tossup || {}), ...b });
  logEvent(`${bonusTeamName() || bonusState.ownerName} earned the bonus`);
  setBarPhase('bonus-reading', { label: isBonusOwner() ? 'Reading bonus…' : bonusOwnerLabel() });
  setReveal(answerRevealEl, false);
  renderTeams();
}

function socketOnBonusAnswering (data) {
  if (!bonusState) return;
  bonusState.phase = 'answering';
  if (data.ownerName) bonusState.ownerName = data.ownerName;
  if (data.team != null) bonusState.team = data.team;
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
  if (!alreadyResolved && !opts.fromState && data.score > 0 && state.players[data.userId]) {
    state.players[data.userId].points = (state.players[data.userId].points || 0) + data.score;
  }
  renderTeams();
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
    logEvent(data.directive === 'accept'
      ? `${who} answered the bonus correctly (+${data.score})`
      : data.timeout ? `${who} ran out of time on the bonus` : `${who} answered the bonus incorrectly`);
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
    ownerName: data.ownerName || state.players[data.ownerId]?.username || 'Player',
    team: data.team ?? null,
    bonus: b,
    question: data.fullQuestion || data.question || b.question || '',
    phase: data.phase,
    result: data.result || null
  };
  resetTypewriter();
  ensureQuestionElement().textContent = bonusState.question;
  setPromptBanner('');
  updateQuestionHeader({ ...(state.tossup || {}), ...b });
  if (data.phase === 'reading') {
    setBarPhase('bonus-reading', { label: isBonusOwner() ? 'Reading bonus…' : bonusOwnerLabel() });
  } else if (data.phase === 'answering') {
    if (isBonusOwner()) setBarPhase('bonus-answering', { placeholder: 'Bonus answer…' });
    else setBarPhase('bonus-other', { text: bonusOtherLabel() });
  } else if (data.phase === 'resolved' && data.result) {
    socketOnBonusAnswer({ ...data.result, bonus: b }, { fromState: true });
  }
}

function clearTimerDisplay () {
  timerEl.classList.add('d-none');
  timerEl.classList.remove('timer-green', 'timer-yellow', 'timer-red', 'is-warn', 'is-urgent');
  timerEl.dataset.timerPhase = 'idle';
  setTimerHairline(0, { active: false });
}

function updateTimerDisplay (time, { phase = null, max = null } = {}) {
  if (!state.timerEnabled || phase === 'idle') {
    clearTimerDisplay();
    return;
  }

  const effectivePhase = phase || (state.activeBuzzer ? 'answer' : 'dead');
  const defaultMax = effectivePhase === 'answer' ? 50 : effectivePhase === 'bonus' ? 200 : 100;
  const effectiveMax = max && max > 0
    ? max
    : (effectivePhase === 'answer' ? Math.max(state.lastAnswerTimerMax, time, defaultMax) : Math.max(defaultMax, time));
  if (effectivePhase === 'answer') state.lastAnswerTimerMax = effectiveMax;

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

  if (state.barPhase === 'answering' && effectivePhase === 'answer') {
    setTimerHairline(ratio, { active: true });
  } else if (state.barPhase === 'bonus-answering' && effectivePhase === 'bonus') {
    setTimerHairline(ratio, { active: true });
  } else if (state.barPhase !== 'answering' && state.barPhase !== 'bonus-answering') {
    setTimerHairline(0, { active: false });
  }
}

// ── Chat & Events ───────────────────────────────────────────────────────────
function appendChatNode (li) {
  const nearBottom = chatLogEl.scrollHeight - chatLogEl.scrollTop - chatLogEl.clientHeight < 64;
  chatLogEl.appendChild(li);
  if (nearBottom) chatLogEl.scrollTop = chatLogEl.scrollHeight;
}

function logEvent (text, { coalesceKey = null } = {}) {
  if (coalesceKey && chatLogEl.lastElementChild?.dataset.coalesceKey === coalesceKey) {
    chatLogEl.lastElementChild.textContent = text;
    return;
  }
  const li = document.createElement('li');
  li.className = 'mp-chat-event';
  if (coalesceKey) li.dataset.coalesceKey = coalesceKey;
  li.textContent = text;
  appendChatNode(li);
}

function logChat (senderName, message, isLive = false, senderId = null) {
  if (isLive) {
    if (senderId && senderId !== USER_ID) {
      if (message) liveChatDrafts.set(senderId, { username: senderName, text: message });
      else liveChatDrafts.delete(senderId);
      const drafts = [...liveChatDrafts.values()].filter(d => d.text.trim());
      chatTypingEl.hidden = drafts.length === 0;
      chatTypingEl.textContent = drafts.length === 1
        ? `${drafts[0].username}: ${drafts[0].text}`
        : drafts.length > 1
          ? `${drafts.map(d => d.username).join(', ')} typing…`
          : '';
    }
    return;
  }
  if (senderId) liveChatDrafts.delete(senderId);
  if (!message) return;
  const li = document.createElement('li');
  li.className = `mp-chat-msg${senderId === USER_ID ? ' mp-chat-msg--self' : ''}`;
  const b = document.createElement('strong');
  b.textContent = senderName;
  const span = document.createElement('span');
  span.textContent = message;
  li.append(b, span);
  appendChatNode(li);
  if (senderId !== USER_ID) {
    if (activeRailTab !== 'chat') chatUnreadDot.hidden = false;
    if (window.matchMedia('(max-width: 991.98px)').matches && !mobileRailDrawer.isOpen()) {
      mobileChatDot.hidden = false;
    }
  }
}

// ── Socket Setup ────────────────────────────────────────────────────────────
const wsUrl = new URL(window.location.href.replace(/^http/, 'ws'));
wsUrl.searchParams.set('roomName', roomName);
wsUrl.searchParams.set('userId', USER_ID);
wsUrl.searchParams.set('username', accountUsername);
wsUrl.searchParams.set('mode', 'team');
wsUrl.searchParams.set('teamCount', String(initialTeamCount));
if (schoolId) wsUrl.searchParams.set('schoolId', schoolId);
if (isPrivate) wsUrl.searchParams.set('private', 'true');

const socket = new WebSocket(wsUrl);

function send (obj) {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(obj));
  }
}

const PING_INTERVAL_ID = setInterval(() => send({ type: 'ping' }), 45000);

socket.addEventListener('open', () => { statusEl.textContent = 'Connected'; });
socket.addEventListener('close', (e) => {
  clearInterval(PING_INTERVAL_ID);
  statusEl.textContent = 'Disconnected';
  if (e.code !== 3000) {
    showToast('Disconnected from team room.', { type: 'error', duration: 5000 });
    renderLoadError(questionStageEl, {
      title: 'Disconnected from team room',
      message: 'Your connection closed. Reconnect to rejoin your team.',
      retryLabel: 'Reconnect',
      onRetry: () => window.location.reload()
    });
    setBarPhase('connecting');
  }
});

function syncToggleVisuals () {
  document.querySelectorAll('.toggle-row input[type="checkbox"]').forEach(cb => {
    const row = cb.closest('.toggle-row');
    if (row) row.setAttribute('data-on', cb.checked ? 'true' : 'false');
  });
}

socket.addEventListener('message', (event) => {
  let data;
  try { data = JSON.parse(event.data); } catch { return; }

  switch (data.type) {
    case 'connection-acknowledged': {
      USER_ID = data.userId;
      window.localStorage.setItem('USER_ID', USER_ID);
      ensureQuestionElement();
      state.players = data.players || {};
      privacyBadgeEl.hidden = Boolean(data.public);
      state.allowSkip = Boolean(data.skip);
      state.timerEnabled = Boolean(data.timer);
      document.getElementById('toggle-skip').checked = state.allowSkip;
      document.getElementById('toggle-timer').checked = state.timerEnabled;
      clearTimerDisplay();
      document.getElementById('reading-speed').value = data.readingSpeed ?? 50;
      document.getElementById('reading-speed-display').textContent = data.readingSpeed ?? 50;
      document.getElementById('grading-mode').value = data.gradingMode === 'strict' ? 'strict' : 'regular';
      syncToggleVisuals();

      if (data.questionProgress === 0) setBarPhase('idle');
      else if (data.questionProgress === 1) {
        if (data.buzzedIn) {
          const bp = state.players[data.buzzedIn];
          state.activeBuzzer = {
            userId: data.buzzedIn,
            username: bp?.username || 'Player',
            team: state.teams[data.buzzedIn],
            liveAnswer: ''
          };
          setBarPhase(data.buzzedIn === USER_ID ? 'answering' : 'answering-other');
        } else {
          setBarPhase('reading');
        }
      } else {
        setBarPhase('resolved');
      }
      renderTeams();
      break;
    }

    case 'connection-acknowledged-query': {
      setSelector?.setState({
        setName: data.setName || '',
        setNames: data.setNames || normalizeSetNames(data.setName),
        packetNumbers: data.packetNumbers || [],
        rounds: data.rounds || [],
        difficulties: data.difficulties || [],
        minYear: data.minYear,
        maxYear: data.maxYear
      });
      document.getElementById('grading-mode').value = data.gradingMode === 'strict' ? 'strict' : 'regular';
      syncToggleVisuals();
      break;
    }

    case 'connection-acknowledged-tossup': {
      state.tossup = data.tossup || {};
      updateQuestionHeader(state.tossup);
      break;
    }

    case 'team-state': {
      state.teamCount = data.teamCount;
      state.teamNames = data.teamNames || [];
      state.teams = data.teams || {};
      state.lockedTeams = new Set(data.lockedTeams || []);
      state.myTeam = state.teams[USER_ID] ?? null;
      renderTeams();
      if (state.barPhase === 'reading') setBarPhase('reading');
      break;
    }

    case 'team-assign': {
      state.teams[data.userId] = data.team;
      if (data.userId === USER_ID) state.myTeam = data.team;
      renderTeams();
      if (state.barPhase === 'reading') setBarPhase('reading');
      break;
    }

    case 'team-locked': {
      clearTimeout(state.buzzPendingTimer);
      showToast(`Your team (${data.teamName}) is locked out of this tossup.`, { type: 'info' });
      nudgeElement(buzzMorphEl);
      setBarPhase('reading');
      break;
    }

    case 'team-locked-out': {
      state.lockedTeams.add(data.team);
      logEvent(`${data.teamName} is locked out of this tossup`);
      renderTeams();
      if (state.barPhase === 'reading') setBarPhase('reading');
      break;
    }

    case 'join': {
      state.players[data.userId] = data.user || { username: data.username, points: 0, isOnline: true };
      logEvent(`${data.username} joined`);
      renderTeams();
      setSelector?.refreshList();
      break;
    }

    case 'leave': {
      logEvent(`${data.username} left`);
      delete state.players[data.userId];
      delete state.teams[data.userId];
      renderTeams();
      setSelector?.refreshList();
      break;
    }

    case 'buzz': {
      clearTimeout(state.buzzPendingTimer);
      finishTypewriter();
      state.lastAnswerTimerMax = 50;
      state.activeBuzzer = {
        userId: data.userId,
        username: data.username,
        team: state.teams[data.userId],
        liveAnswer: ''
      };
      logEvent(`${data.username} buzzed`);
      renderTeams();
      if (data.userId === USER_ID) setBarPhase('answering', { clearInput: true, promptText: '' });
      else setBarPhase('answering-other');
      if (state.timerEnabled) updateTimerDisplay(50, { phase: 'answer', max: 50 });
      break;
    }

    case 'give-answer-live-update': {
      if (state.activeBuzzer) {
        state.activeBuzzer.liveAnswer = data.message || '';
        renderTeams();
        if (state.barPhase === 'answering-other') {
          const tIdx = state.activeBuzzer.team;
          const tName = typeof tIdx === 'number' ? (state.teamNames[tIdx] || `Team ${tIdx + 1}`) : '';
          const live = state.activeBuzzer.liveAnswer ? `: “${state.activeBuzzer.liveAnswer}”` : ' is answering…';
          buzzOtherTextEl.textContent = `${state.activeBuzzer.username}${tName ? ` (${tName})` : ''}${live}`;
        }
      }
      break;
    }

    case 'give-answer': {
      if (data.directive === 'prompt') {
        if (data.userId === USER_ID) {
          setBarPhase('answering', {
            clearInput: true,
            promptText: data.directedPrompt || 'Be more specific',
            placeholder: 'Refine your answer…'
          });
          nudgeElement(buzzMorphEl);
        }
        logEvent(`${data.username} was prompted`);
        break;
      }

      const li = document.createElement('li');
      li.className = `mp-chat-verdict mp-chat-verdict--${data.directive}`;
      li.innerHTML = `<strong>${escapeHTML(data.username)}</strong> “${escapeHTML(data.givenAnswer)}” <span class="mp-verdict-tag">${data.directive === 'accept' ? `+${data.score}` : 'Wrong'}</span>`;
      appendChatNode(li);

      state.activeBuzzer = null;
      setTimerHairline(0, { active: false });

      if (state.players[data.userId]) {
        state.players[data.userId].points = (state.players[data.userId].points || 0) + (data.score || 0);
      }

      verdictPillEl.hidden = false;
      verdictPillEl.dataset.verdict = data.directive === 'accept' ? 'correct' : 'incorrect';
      verdictPillEl.textContent = `${data.username}: “${data.givenAnswer}” · ${data.directive === 'accept' ? `+${data.score}` : 'Incorrect'}`;
      state.lastQuestionVerdict = { directive: data.directive, username: data.username, givenAnswer: data.givenAnswer, score: data.score, buzzpointIndex: data.buzzpointIndex };

      if (data.userId === USER_ID) {
        questionStats.recordTossup(
          data.tossup,
          data.score > 0,
          data.score,
          data.perQuestionCelerity,
          true,
          data.buzzpointIndex,
          data.givenAnswer
        ).catch(() => {});
      }

      if (audio.soundEffects && data.userId === USER_ID) {
        if (data.directive === 'accept') audio.correct.play();
        else audio.incorrect.play();
      }

      renderTeams();
      if (data.directive === 'reject' && state.barPhase !== 'resolved') {
        setBarPhase('reading');
      }
      break;
    }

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
      if (state.barPhase === 'bonus-answering' || state.barPhase === 'checking') {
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

    case 'reveal-answer': {
      resetTypewriter();
      clearTimerDisplay();
      state.activeBuzzer = null;
      state.lockedTeams.clear();
      if (state.tossup) {
        state.tossup.question = data.question;
        state.tossup.answer = data.answer;
        state.tossup.acceptedAnswers = data.acceptedAnswers;
        state.tossup.matchedAnswerIndex = data.matchedAnswerIndex;
      }
      ensureQuestionElement().innerHTML = data.question;
      answerEl.dataset.rawAnswer = data.answer;
      cancelAnswerReveal();
      answerReveal = revealHTML(answerEl, 'ANSWER: ' + formatAnswerReveal(data.answer, data.acceptedAnswers, data.matchedAnswerIndex), { kind: TEXT_REVEAL_KINDS.REVEAL_ANSWER });
      setReveal(answerRevealEl, true);
      renderTeams();
      setBarPhase('resolved');
      break;
    }

    case 'update-question': {
      if (typeof data.word === 'string') typeWord(data.word, TEXT_REVEAL_KINDS.TOSSUP_QUESTION);
      break;
    }

    case 'start':
    case 'next':
    case 'skip': {
      finishTypewriter();
      finishAnswerReveal();
      if (data.type !== 'start') logCurrentQuestion();

      cancelAnswerReveal();
      currentQuestionLogged = false;
      state.tossup = data.tossup || {};
      state.lockedTeams.clear();
      state.activeBuzzer = null;
      bonusState = null;
      resolvedBonusKey = null;
      state.lastQuestionVerdict = null;
      state.isPaused = false;
      resetTypewriter();
      clearTimerDisplay();
      ensureQuestionElement().innerHTML = '';
      setReveal(answerRevealEl, false);
      answerEl.textContent = '';
      verdictPillEl.hidden = true;
      answerCardEl.dataset.verdict = '';
      updateQuestionHeader(state.tossup);
      renderTeams();
      setBarPhase('reading');
      logEvent(`${data.username} ${data.type === 'start' ? 'started the game' : 'advanced to next question'}`, { coalesceKey: 'advance' });
      break;
    }

    case 'lost-buzzer-race': {
      clearTimeout(state.buzzPendingTimer);
      if (data.userId === USER_ID) {
        nudgeElement(buzzMorphEl);
        if (state.activeBuzzer) setBarPhase('answering-other');
      }
      logEvent(`${data.username} lost the buzzer race`);
      break;
    }

    case 'pause':
      state.isPaused = Boolean(data.paused);
      logEvent(`${data.username} ${state.isPaused ? 'paused' : 'resumed'}`, { coalesceKey: 'pause' });
      if (state.barPhase === 'reading') setBarPhase('reading');
      break;

    case 'timer-update':
      updateTimerDisplay(data.timeRemaining, {
        phase: data.timerPhase || null,
        max: data.timerMax || null
      });
      break;

    case 'chat':
      logChat(data.username, data.message, false, data.userId);
      break;

    case 'chat-live-update':
      logChat(data.username, data.message, true, data.userId);
      break;

    case 'set-name': {
      const names = data.setNames || normalizeSetNames(data.value);
      if (data.reason === 'private-set-cleared') {
        showToast('Private upload cleared because another player joined.', { type: 'info' });
      }
      const nextState = { setName: data.value || '', setNames: names };
      if (Array.isArray(data.packetNumbers)) {
        nextState.packetNumbers = data.packetNumbers;
        nextState.rounds = [];
      }
      setSelector?.setState(nextState);
      break;
    }

    case 'packet-number':
      setSelector?.setState({ packetNumbers: data.value || [] });
      break;

    case 'difficulties':
      setSelector?.setState({ difficulties: data.value || [] });
      break;

    case 'year-range':
      setSelector?.setState({ minYear: data.minYear, maxYear: data.maxYear });
      break;

    case 'reading-speed':
      document.getElementById('reading-speed').value = data.value;
      document.getElementById('reading-speed-display').textContent = data.value;
      break;

    case 'toggle-skip':
      state.allowSkip = Boolean(data.skip);
      document.getElementById('toggle-skip').checked = state.allowSkip;
      syncToggleVisuals();
      if (state.barPhase === 'reading') setBarPhase('reading');
      break;

    case 'grading-mode':
      document.getElementById('grading-mode').value = data.gradingMode === 'strict' ? 'strict' : 'regular';
      syncToggleVisuals();
      break;

    case 'toggle-timer':
      state.timerEnabled = Boolean(data.timer);
      document.getElementById('toggle-timer').checked = state.timerEnabled;
      if (!state.timerEnabled) clearTimerDisplay();
      syncToggleVisuals();
      break;

    case 'update-categories':
      categoryManager.import(data.categories || [], data.subcategories || [], data.alternateSubcategories || [], data.rounds || []);
      categoryManager.loadCategoryModal();
      setSelector?.setState({ rounds: data.rounds || [] });
      break;

    case 'end-of-set':
      showEndOfSetSummary();
      break;

    case 'room-notice':
      showToast(data.message || 'Setting not allowed.', { type: 'info' });
      break;

    case 'error':
      showToast(data.error || 'Server error.', { type: 'error', duration: 5000 });
      socket.close(3000);
      renderLoadError(questionStageEl, {
        title: 'Cannot join team room',
        message: data.error || 'The room returned an error.',
        retryLabel: 'Back to Team Mode',
        onRetry: () => { window.location.href = '/multiplayer/team'; }
      });
      break;
  }
});

// ── Local Controls & Shortcuts ──────────────────────────────────────────────
buzzBtn.addEventListener('click', () => {
  buzzBtn.blur();
  if (state.barPhase === 'idle') {
    send({ type: 'start' });
    return;
  }
  if (state.barPhase === 'resolved') {
    send({ type: 'next' });
    return;
  }
  if (state.barPhase === 'reading' && !myTeamLocked() && !state.isPaused) {
    if (audio.soundEffects) audio.buzz.play();
    setBarPhase('buzz-pending');
    send({ type: 'buzz' });
    send({ type: 'give-answer-live-update', message: '' });
    clearTimeout(state.buzzPendingTimer);
    state.buzzPendingTimer = setTimeout(() => {
      if (state.barPhase === 'buzz-pending') setBarPhase('reading');
    }, 1500);
  }
});

pauseBtn.addEventListener('click', () => {
  pauseBtn.blur();
  const s = parseFloat(timerEl.querySelector('.face').innerText) || 0;
  const t = parseFloat(timerEl.querySelector('.fraction').innerText) || 0;
  send({ type: 'pause', pausedTime: (s + t) * 10 });
});

skipBtn.addEventListener('click', () => {
  skipBtn.blur();
  send({ type: 'skip' });
});

answerForm.addEventListener('submit', (e) => {
  e.preventDefault();
  if (!answerInput.value.trim()) return;
  const sendingBonus = state.barPhase === 'bonus-answering' || state.barPhase === 'bonus-other';
  setBarPhase('checking');
  send(sendingBonus
    ? { type: 'give-bonus-answer', givenAnswer: answerInput.value }
    : { type: 'give-answer', givenAnswer: answerInput.value });
});

answerInput.addEventListener('input', () => {
  if (state.barPhase !== 'bonus-answering' && state.barPhase !== 'bonus-other') {
    send({ type: 'give-answer-live-update', message: answerInput.value });
  }
});

chatForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const msg = chatInput.value;
  chatInput.value = '';
  chatInput.blur();
  send({ type: 'chat', message: msg });
});

chatInput.addEventListener('input', () => {
  send({ type: 'chat-live-update', message: chatInput.value });
});

document.getElementById('reading-speed').addEventListener('input', function () {
  document.getElementById('reading-speed-display').textContent = this.value;
});
document.getElementById('reading-speed').addEventListener('change', function () {
  send({ type: 'reading-speed', value: this.value });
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

document.querySelectorAll('#categories input').forEach((input) => {
  input.addEventListener('click', function () {
    categoryManager.updateCategory(input.dataset.category);
    categoryManager.loadCategoryModal();
    const { categories, subcategories, alternateSubcategories, rounds } = categoryManager.export();
    send({ type: 'update-categories', categories, subcategories, alternateSubcategories, rounds });
  });
});

document.addEventListener('keydown', (e) => {
  if (document.querySelector('.modal.show')) return;

  if (e.key === 'Escape' && document.activeElement === chatInput) {
    chatInput.value = '';
    chatInput.blur();
    send({ type: 'chat-live-update', message: '' });
    return;
  }

  const tag = (document.activeElement?.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
  // Let Space/Enter activate a focused button or link normally.
  if ((e.key === 'Enter' || e.key === ' ' || e.code === 'Space') && ['button', 'a', 'summary'].includes(tag)) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;

  if (e.key === 'Enter') {
    e.preventDefault();
    if (window.matchMedia('(max-width: 991.98px)').matches) mobileRailDrawer.open();
    if (activeRailTab !== 'chat') railTabsSeg.setValue('chat');
    chatInput.focus({ preventScroll: true });
    return;
  }

  if (e.code === 'Space') {
    if (state.barPhase === 'reading' && !myTeamLocked() && !state.isPaused) {
      e.preventDefault();
      buzzBtn.click();
    }
    return;
  }

  switch (e.key.toLowerCase()) {
    case 'n':
    case 's':
      if (state.barPhase === 'idle' || state.barPhase === 'resolved') {
        e.preventDefault();
        buzzBtn.click();
      } else if (state.barPhase === 'reading' && state.allowSkip) {
        e.preventDefault();
        skipBtn.click();
      }
      break;
    case 'p':
      if (state.barPhase === 'reading') {
        e.preventDefault();
        pauseBtn.click();
      }
      break;
    case 'g':
      e.preventDefault();
      settingsDrawer.toggle();
      break;
  }
});

// ── Unified Set Picker ──────────────────────────────────────────────────────
async function fetchPacketsForSet (setName) {
  if (!setName) return [];
  return await api.getPacketsForSet(setName);
}

setSelector = initSetSelector({
  sets: api.getSetList(),
  isNew: api.isSetNew,
  addedAt: api.setAddedAt,
  isPrivate: api.isSetPrivate,
  canUsePrivate: () => Object.keys(state.players).length <= 1,
  showRoundsFilter: true,
  rounds: api.getRounds(),
  levels: api.getLevels(),
  levelOf: (name) => api.setLevel(name),
  fetchPackets: fetchPacketsForSet,
  state: { setName: '', setNames: [], packetNumbers: [], rounds: [], difficulties: [], minYear: undefined, maxYear: null },
  on: {
    onSetNamesChange: async (setNames) => {
      const selected = normalizeSetNames(setNames);
      const single = selected.length === 1 ? selected[0] : '';
      // The server fills in the packets, so a quick Start can't get ahead of this.
      send({ type: 'set-name', value: single, setNames: selected });
    },
    onPacketsChange: (numbers) => send({ type: 'packet-number', value: numbers }),
    onRoundsChange: (rounds) => {
      const { categories, subcategories, alternateSubcategories } = categoryManager.export();
      categoryManager.import(categories, subcategories, alternateSubcategories, rounds || []);
      send({ type: 'update-categories', categories, subcategories, alternateSubcategories, rounds: rounds || [] });
    },
    onDifficultiesChange: (difficulties) => send({ type: 'difficulties', value: difficulties }),
    onYearRangeChange: (minYear, maxYear) => send({ type: 'year-range', minYear, maxYear }),
    onPrivateBlocked: () => showToast('Private uploads can only be played when you are alone in a room.', { type: 'info' })
  }
});

setBarPhase('connecting');
