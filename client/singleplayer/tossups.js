import account from '../accounts.js';
import questionStats from '../auth/question-stats.js';
import star from '../auth/star.js';
import api from '../api/index.js';
import audio from '../audio/index.js';
import { createTossupCard } from '../utilities/index.js';
import CategoryManager from '../utilities/category-manager.js';
import { insertTokensIntoHTML } from '../utilities/insert-tokens-into-html.js';
import { roundLabel, roundPageUrl, sanitizeRounds } from '../utilities/rounds.js';
import { levelLabel, levelValue } from '../utilities/levels.js';
import { presentQuestion, stemWordCount, choiceRevealWordCounts, createChoiceList } from './question-display.js';
import { AI_LEVEL_HINTS, normalizeAiLevel, createAiPlan, aiStealDecision, mainAnswer, pickWrongAnswer } from './ai-opponent.js';
import { opponentIsOn, scoringIsOn, playerTossupAward, opponentTossupAward, bonusPointsFor } from './play-options.js';
import { initSetSelector } from '../utilities/set-selector.js';
import { formatAnswerline, formatAnswerReveal } from '../utilities/strings.js';
import { prefersReducedMotion, revealDurationMs, revealPlainText, revealHTML } from '../utilities/text-reveal.js';
import {
  scoreTossup,
  scoreBonus,
  scoreboardTotals,
  awardScore,
  awardDelta,
  resolveTimings,
  soloAnswerSeconds,
  soloBonusSeconds,
  isBonusWarningDue,
  DEFAULT_TIMINGS,
  TIMING_LIMITS,
  SCORING,
  detectQuestionType,
  QUESTION_TYPE_LABELS,
  SCIENCE_BOWL_CATEGORIES,
  continuesFromEarlier
} from '../utilities/science-bowl-rules.js';
import {
  flipLayout,
  nudgeElement,
  setReveal,
  renderLoading,
  clearLoadingTimer,
  renderLoadError,
  showToast
} from '../utilities/motion.js';

let userIsAdmin = false;

function categoryClassName (category) {
  return category ? `cat-${category.toLowerCase().replace(/\s+/g, '-')}` : '';
}

function categoryLabel (tossup, category = tossup?.category) {
  const sub = tossup?.subcategory && tossup.subcategory !== category ? tossup.subcategory : '';
  return sub ? `${category} · ${sub}` : category;
}

function renderQuestionCategoryBadge (tossup, { adminClickable = false } = {}) {
  const catBadge = document.getElementById('question-category');
  if (!catBadge) return;

  catBadge.onclick = null;
  catBadge.onkeydown = null;
  catBadge.removeAttribute('title');
  catBadge.removeAttribute('role');
  catBadge.removeAttribute('tabindex');

  if (!tossup?.category) {
    catBadge.className = 'cat-chip question-cat-badge d-none';
    catBadge.removeAttribute('data-cat');
    catBadge.removeAttribute('data-on');
    catBadge.textContent = '';
    return;
  }

  catBadge.textContent = categoryLabel(tossup);
  catBadge.className = `cat-chip question-cat-badge ${categoryClassName(tossup.category)}`.trim();
  catBadge.setAttribute('data-cat', tossup.category);
  catBadge.setAttribute('data-on', 'true');

  if (adminClickable) {
    catBadge.classList.add('admin-clickable');
    catBadge.title = 'Click to change category';
    catBadge.setAttribute('role', 'button');
    catBadge.setAttribute('tabindex', '0');
    catBadge.onclick = () => openCategoryDropdown(tossup);
    catBadge.onkeydown = (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        openCategoryDropdown(tossup);
      }
    };
  }
}

function showAdminToast (message) {
  showToast(message, { type: 'success' });
}

// Check admin status on load
(async () => {
  await account.getUsername();
  userIsAdmin = await account.isAdmin();
})();

// ── DOM References ──────────────────────────────────────────────────────────
const buzzBarEl = document.getElementById('buzz-bar');
const buzzMorphEl = document.getElementById('buzz-morph');
const buzzTimerBarEl = document.getElementById('buzz-morph-timer');
const buzzBtn = document.getElementById('buzz');
const buzzLabelEl = document.getElementById('buzz-label');
const buzzKbdEl = document.getElementById('buzz-kbd');
const pauseBtn = document.getElementById('pause');
const pauseLabelEl = document.getElementById('pause-label');
const secondaryBtn = document.getElementById('bar-secondary');
const secondaryLabelEl = document.getElementById('bar-secondary-label');
const secondaryKbdEl = document.getElementById('bar-secondary-kbd');

const answerForm = document.getElementById('answer-form');
const answerInput = document.getElementById('answer-input');
const answerSubmitBtn = document.getElementById('answer-submit');
const answerSubmitLabel = document.getElementById('answer-submit-label');
const promptBannerEl = document.getElementById('answer-prompt-banner');
const promptTextEl = document.getElementById('answer-prompt-text');

const gradeYesBtn = document.getElementById('grade-yes');
const gradeNoBtn = document.getElementById('grade-no');

const questionStageEl = document.getElementById('question-stage');
let questionEl = document.getElementById('question');
const answerRevealEl = document.getElementById('answer-reveal');
const answerCardEl = document.getElementById('answer-card');
const answerEl = document.getElementById('answer');
const ppSlotEl = document.getElementById('pp-slot');
const actionStarBtn = document.getElementById('action-star');
const actionStarIcon = document.getElementById('action-star-icon');
const actionStarLabel = document.getElementById('action-star-label');
const actionCopyIdBtn = document.getElementById('action-copy-id');
const actionRoundLink = document.getElementById('action-round-link');

const bonusRevealWrapEl = document.getElementById('bonus-reveal-wrap');
const bonusPartsEl = document.getElementById('bonus-parts');
const bonusQuestionEl = document.getElementById('bonus-question');
const bonusAnswerRevealEl = document.getElementById('bonus-answer-reveal');
const bonusAnswerEl = document.getElementById('bonus-answer');
const bonusScoreEl = document.getElementById('bonus-score');
const bonusProgressEl = document.getElementById('bonus-progress');
const bonusTimerEl = document.getElementById('bonus-timer');
const bonusChoicesEl = document.getElementById('bonus-choices');
let questionChoicesEl = document.getElementById('question-choices');
if (!questionChoicesEl) {
  questionChoicesEl = document.createElement('div');
  questionChoicesEl.className = 'mc-choices';
  questionChoicesEl.id = 'question-choices';
  questionChoicesEl.setAttribute('role', 'group');
  questionChoicesEl.setAttribute('aria-label', 'Answer choices');
  questionChoicesEl.hidden = true;
}
const tossupChoiceList = createChoiceList(questionChoicesEl, { onPick: pickTossupChoice });
const bonusChoiceList = createChoiceList(bonusChoicesEl, { onPick: pickBonusChoice });
const setContextEl = document.getElementById('set-context');
const timerLabelEl = document.getElementById('timer-label');

const setChangedNoteEl = document.getElementById('set-changed-note');
const setApplyNowBtn = document.getElementById('set-apply-now');

// ── Gameplay State ──────────────────────────────────────────────────────────
let buzzpointIndex = -1;
let currentlyBuzzing = false;
let started = false;
let useSetMode = false;
let setSelectionDirty = false;
let maxPacketNumber = 24;
let availablePacketNumbers = [];
let paused = false;
let questionNumber = 0; // 1-indexed within current packet
let randomTossups = [];
let randomTossupsRequestId = 0;
let readGeneration = 0;
let tossupReader = null;
let tossupChoiceTyping = [];
let tossupAnswerReveal = null;
let nextInFlight = false;
let tossupRevealed = false;
let currentStarred = false;

// Opponent plan for the current toss-up. The level is read once per question,
// so changing the level mid-round applies from the next toss-up.
let aiPlan = null;
let aiAttempted = false;
// Answers already revealed this session, used for the opponent's wrong answers.
const seenAnswers = [];

// Morphing bar phase:
// 'idle' | 'reading' | 'answering' | 'checking' | 'self-grade-await' |
// 'self-grade-tossup' | 'resolved' | 'bonus-input' | 'bonus-reveal-wait' |
// 'self-grade-bonus' | 'bonus-next'
let barPhase = 'idle';
let pendingDeferFocus = false;

let tossups = [{}];
let activePacketQueue = [];
let tossupText = '';
let tossupTextSplit = [];
let tossupTotalWords = 0;
let tossupDisplayWords = 0;
let tossupWordsShifted = 0;
let currentTossupDisplay = { stem: '', stemText: '', choices: [] };
let currentTossupChoiceReveals = [];

// Science Bowl timers: lockout (5 s to buzz after the question is read),
// answer window (2 s natural pause after buzzing) and bonus clock (20 s).
let tossupTimerInterval = null;
let tossupTimerTenths = 0;
let tossupTimerMax = 0;
let timerMode = null; // 'lockout' | 'answer'
let questionFullyRead = false;
let lockoutStarted = false;
let wasInterrupted = false;
let lastResolvedTossup = null;
let bonusTimerInterval = null;
let bonusTimerTenths = 0;
let bonusTimerMax = 0;
let bonusScrollTimer = null;
let bonusChoiceRevealFrame = 0;
let bonusChoiceRevealToken = 0;
let bonusQuestionReveal = null;
let bonusAnswerReveal = null;

// Bonus state
let currentBonus = null;
let currentBonusPart = 0;
let bonusCorrect = 0;
let bonusTotal = 0;
let bonusPointsPerPart = [];
let bonusPartStates = []; // 'upcoming' | 'active' | 'correct' | 'missed'
let bonusGivenAnswers = []; // given answer per bonus part

const previous = {
  isCorrect: true,
  endOfQuestion: false,
  celerity: 0,
  givenAnswer: '',
  recorded: false,
  interrupted: false,
  penalty: false
};

const stats = (() => {
  const cached = window.sessionStorage.getItem('tossup-stats');
  const base = {
    tens: 0,
    dead: 0,
    points: 0,
    opponentPoints: 0,
    tossupPoints: 0,
    opponentTossupPoints: 0,
    bonusPoints: 0,
    opponentBonusPoints: 0,
    bonusCorrect: 0,
    bonusTotal: 0,
    totalCorrectCelerity: 0
  };
  if (!cached) return base;
  try {
    const parsed = JSON.parse(cached);
    const bonusPoints = parsed.bonusPoints ?? 0;
    const tossupPoints = parsed.tossupPoints ?? Math.max(0, (parsed.points ?? 0) - bonusPoints);
    const opponentTossupPoints = parsed.opponentTossupPoints ?? parsed.opponentPoints ?? 0;
    const opponentBonusPoints = parsed.opponentBonusPoints ?? 0;
    return {
      tens: (parsed.tens ?? 0) + (parsed.powers ?? 0),
      dead: parsed.dead ?? 0,
      points: tossupPoints + bonusPoints,
      opponentPoints: opponentTossupPoints + opponentBonusPoints,
      tossupPoints,
      opponentTossupPoints,
      bonusPoints,
      opponentBonusPoints,
      bonusCorrect: parsed.bonusCorrect ?? 0,
      bonusTotal: parsed.bonusTotal ?? 0,
      totalCorrectCelerity: parsed.totalCorrectCelerity ?? 0
    };
  } catch {
    return base;
  }
})();

// Manual scorekeeper awards, newest last, so Undo can take the last one back.
const awardHistory = [];

// Team names for the two-team scoreboard, kept between sessions.
const TEAM_NAMES_KEY = 'singleplayer-team-names';
const DEFAULT_TEAM_NAMES = { a: 'You', b: 'Opponent' };
const teamNames = (() => {
  try {
    const saved = JSON.parse(window.localStorage.getItem(TEAM_NAMES_KEY) || '{}');
    return {
      a: typeof saved.a === 'string' && saved.a.trim() ? saved.a.trim().slice(0, 24) : DEFAULT_TEAM_NAMES.a,
      b: typeof saved.b === 'string' && saved.b.trim() ? saved.b.trim().slice(0, 24) : DEFAULT_TEAM_NAMES.b
    };
  } catch {
    return { ...DEFAULT_TEAM_NAMES };
  }
})();

const defaults = {
  alternateSubcategories: [],
  categories: [],
  difficulties: [],
  minYear: 2010,
  maxYear: null, // no upper limit, so 2026+ sets show up automatically
  packetNumbers: [],
  rounds: [],
  setName: '',
  setNames: [],
  subcategories: [],
  version: '04-26-2026'
};

let query;
if (!window.localStorage.getItem('singleplayer-tossup-query')) {
  query = { ...defaults };
} else {
  try {
    query = JSON.parse(window.localStorage.getItem('singleplayer-tossup-query'));
    if (query.version !== defaults.version) {
      query = { ...defaults };
      window.localStorage.setItem('singleplayer-tossup-query', JSON.stringify(query));
    }
  } catch {
    query = { ...defaults };
  }
}
// Saved settings used to carry the newest year as a limit (2025, then 2026),
// which hides every newer set. Lift it once; a limit chosen since then is kept.
if (!window.localStorage.getItem('year-limit-lifted')) {
  if (query.maxYear >= 2025) {
    query.maxYear = null;
    window.localStorage.setItem('singleplayer-tossup-query', JSON.stringify(query));
  }
  window.localStorage.setItem('year-limit-lifted', '1');
}

if (!Array.isArray(query.setNames)) {
  query.setNames = query.setName ? [query.setName] : [];
}
query.setNames = [...new Set(query.setNames.map(s => String(s || '').trim()).filter(Boolean))];
query.setName = query.setNames.length === 1 ? query.setNames[0] : '';
query.difficulties = [...new Set((query.difficulties || []).map(levelValue).filter(Boolean))];
query.rounds = sanitizeRounds(query.rounds).filter(round => api.getRounds().includes(round));

// Guest sample mode
const GUEST_LIMIT = 10;
const GUEST_PLAYED_KEY = 'guest-tossups-played';
const isGuest = !(await account.getUsername().catch(() => null));
let guestTossups = null;
if (isGuest) {
  query.setNames = [];
  query.setName = '';
  updateGuestNote();
} else {
  document.getElementById('guest-note')?.setAttribute('hidden', '');
}

function guestPlayed () {
  return Number(window.localStorage.getItem(GUEST_PLAYED_KEY)) || 0;
}

function updateGuestNote () {
  const note = document.getElementById('guest-note');
  if (!note) return;
  note.hidden = false;
  const played = Math.min(guestPlayed(), GUEST_LIMIT);
  document.getElementById('guest-note-count').textContent = played === 0
    ? `${GUEST_LIMIT} free sample questions`
    : `Sample question ${played} of ${GUEST_LIMIT}`;
}

async function nextGuestTossup () {
  guestTossups ??= await fetch('/api/guest-tossups')
    .then(r => r.json()).then(d => d.tossups || []).catch(() => []);
  const played = guestPlayed();
  if (played >= Math.min(GUEST_LIMIT, guestTossups.length)) return null;
  window.localStorage.setItem(GUEST_PLAYED_KEY, String(played + 1));
  updateGuestNote();
  return guestTossups[played];
}

const categoryManager = new CategoryManager(query.categories, query.subcategories, query.alternateSubcategories, query.rounds);

function persistCategoryQuery () {
  ({ categories: query.categories, subcategories: query.subcategories, alternateSubcategories: query.alternateSubcategories, rounds: query.rounds } = categoryManager.export());
  randomTossups = [];
  if (!useSetMode) loadRandomTossups(query);
  window.localStorage.setItem('singleplayer-tossup-query', JSON.stringify(query));
}

const settings = (() => {
  const base = {
    tossupTimer: true,
    readingSpeed: 50,
    rebuzz: false,
    selectBySetName: false,
    showHistory: true,
    typeToAnswer: true,
    readBoni: true,
    boniOnDrop: false,
    hideOptions: false,
    lockoutSeconds: DEFAULT_TIMINGS.lockoutSeconds,
    answerSeconds: DEFAULT_TIMINGS.answerSeconds,
    bonusSeconds: DEFAULT_TIMINGS.bonusSeconds,
    answerTimingMode: 'auto',
    gradingMode: 'regular',
    opponentEnabled: true,
    opponentLevel: 'medium',
    scoring: true
  };
  try {
    const saved = window.localStorage.getItem('singleplayer-tossup-settings');
    if (!saved) return base;
    return { ...base, ...JSON.parse(saved) };
  } catch {
    return base;
  }
})();

// Storage can be blocked or full; keep the reader working without saving.
function saveReaderSettings () {
  try {
    window.localStorage.setItem('singleplayer-tossup-settings', JSON.stringify(settings));
  } catch { /* keep the reader usable without storage */ }
}

// Hydrate sidebar controls cleanly (fixed stale localStorage.speed bug)
const initialSpeed = Number.isFinite(Number(settings.readingSpeed)) ? Number(settings.readingSpeed) : 50;
settings.readingSpeed = initialSpeed;
document.getElementById('reading-speed-display').textContent = String(initialSpeed);
document.getElementById('reading-speed').value = String(initialSpeed);

document.getElementById('toggle-rebuzz').checked = Boolean(settings.rebuzz);
document.getElementById('toggle-show-history').checked = Boolean(settings.showHistory);
if (!settings.showHistory) document.getElementById('room-history').classList.add('d-none');
document.getElementById('toggle-tossup-timer').checked = Boolean(settings.tossupTimer);
document.getElementById('type-to-answer').checked = Boolean(settings.typeToAnswer);
document.getElementById('toggle-rebuzz').disabled = !settings.typeToAnswer;
document.getElementById('toggle-read-boni').checked = Boolean(settings.readBoni);
document.getElementById('toggle-boni-on-drop').checked = Boolean(settings.boniOnDrop);
settings.opponentEnabled = settings.opponentEnabled !== false;
settings.scoring = settings.scoring !== false;
settings.opponentLevel = normalizeAiLevel(settings.opponentLevel);
const opponentToggle = document.getElementById('toggle-opponent');
const scoringToggle = document.getElementById('toggle-scoring');
const opponentLevelInput = document.getElementById('opponent-level');
if (opponentToggle) opponentToggle.checked = settings.opponentEnabled;
if (scoringToggle) scoringToggle.checked = settings.scoring;
if (opponentLevelInput) opponentLevelInput.value = settings.opponentLevel;
const timingModeInput = document.getElementById('answer-timing-mode');
if (timingModeInput) timingModeInput.value = settings.answerTimingMode === 'fixed' ? 'fixed' : 'auto';
const gradingModeInput = document.getElementById('grading-mode');
if (gradingModeInput) gradingModeInput.value = settings.gradingMode === 'strict' ? 'strict' : 'regular';

// Science Bowl timer inputs in the sidebar.
const timerInputs = {
  lockoutSeconds: document.getElementById('timer-lockout'),
  answerSeconds: document.getElementById('timer-answer'),
  bonusSeconds: document.getElementById('timer-bonus')
};
function syncTimerInputs () {
  const t = resolveTimings(settings);
  for (const [key, input] of Object.entries(timerInputs)) {
    if (input) input.value = String(t[key]);
  }
}
syncTimerInputs();
for (const [key, input] of Object.entries(timerInputs)) {
  input?.addEventListener('change', () => {
    const limits = TIMING_LIMITS[key];
    let value = Number(input.value);
    if (!Number.isFinite(value)) value = DEFAULT_TIMINGS[key];
    value = Math.min(limits.max, Math.max(limits.min, Math.round(value)));
    settings[key] = value;
    input.value = String(value);
    saveReaderSettings();
  });
}
document.getElementById('timer-reset')?.addEventListener('click', () => {
  Object.assign(settings, DEFAULT_TIMINGS);
  syncTimerInputs();
  saveReaderSettings();
  showToast('Timers reset to the official Science Bowl times: 5 s lockout, 2 s answer, 20 s bonus.', { type: 'info' });
});
timingModeInput?.addEventListener('change', () => {
  settings.answerTimingMode = timingModeInput.value === 'fixed' ? 'fixed' : 'auto';
  saveReaderSettings();
});
gradingModeInput?.addEventListener('change', () => {
  settings.gradingMode = gradingModeInput.value === 'strict' ? 'strict' : 'regular';
  saveReaderSettings();
});
// Sync editorial toggle-row visual states after programmatic hydration
document.querySelectorAll('.toggle-row input[type="checkbox"]').forEach(cb => {
  const row = cb.closest('.toggle-row');
  if (row) row.setAttribute('data-on', cb.checked ? 'true' : 'false');
});
applyPlayOptionsUI();

// Hideable options sidebar. The toggle stays in the top right corner, so the
// same button brings the options back.
const readerWrapEl = document.getElementById('info');
const optionsPanelEl = document.getElementById('options-panel');
const toggleOptionsBtn = document.getElementById('toggle-options');
let optionsHidden = false;

function applyOptionsVisibility (hidden, { persist = false } = {}) {
  optionsHidden = Boolean(hidden);
  readerWrapEl.classList.toggle('is-options-hidden', optionsHidden);
  optionsPanelEl.inert = optionsHidden;
  const label = optionsHidden ? 'Show options' : 'Hide options';
  toggleOptionsBtn.setAttribute('aria-expanded', String(!optionsHidden));
  toggleOptionsBtn.setAttribute('aria-label', label);
  toggleOptionsBtn.title = `${label} (O)`;
  if (persist) {
    settings.hideOptions = optionsHidden;
    saveReaderSettings();
  }
}

function toggleOptions () {
  applyOptionsVisibility(!optionsHidden, { persist: true });
  // On small screens the options sit below the question, so bring them into view.
  if (!optionsHidden && window.matchMedia('(max-width: 991.98px)').matches) {
    optionsPanelEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

applyOptionsVisibility(settings.hideOptions);

toggleOptionsBtn.addEventListener('click', (event) => {
  if (event.detail) toggleOptionsBtn.blur();
  toggleOptions();
});

// Collapsible sidebar sections; which ones are closed is remembered.
function applySectionOpen (section, open) {
  section.classList.toggle('is-collapsed', !open);
  section.querySelector('.sb-sec-toggle').setAttribute('aria-expanded', String(open));
  const body = section.querySelector('.sb-sec-body');
  body.dataset.open = String(open);
  body.inert = !open;
}

document.querySelectorAll('#options-panel [data-section]').forEach(section => {
  const key = section.dataset.section;
  applySectionOpen(section, !settings.collapsedSections?.includes(key));
  section.querySelector('.sb-sec-toggle').addEventListener('click', (event) => {
    // detail is 0 for a keyboard press, which should keep its focus.
    if (event.detail) event.currentTarget.blur();
    const open = section.classList.contains('is-collapsed');
    applySectionOpen(section, open);
    const others = (settings.collapsedSections || []).filter(k => k !== key);
    settings.collapsedSections = open ? others : [...others, key];
    saveReaderSettings();
  });
});

function selectedSetNames () {
  return Array.isArray(query.setNames) ? query.setNames.filter(Boolean) : (query.setName ? [query.setName] : []);
}

async function loadAvailablePacketNumbers (setName) {
  if (!setName) {
    availablePacketNumbers = [];
    maxPacketNumber = 0;
    return [];
  }
  availablePacketNumbers = await api.getPacketNumbers(setName).catch(() => []);
  maxPacketNumber = availablePacketNumbers.length ? Math.max(...availablePacketNumbers) : 0;
  return availablePacketNumbers;
}

if (query.setName) {
  loadAvailablePacketNumbers(query.setName).catch(() => {});
}

async function fetchPacketsForSet (setName) {
  if (!setName) return [];
  return await api.getPacketsForSet(setName);
}

// ── Signature Morphing Action Bar Controller ────────────────────────────────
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
  if (!buzzTimerBarEl) return;
  buzzTimerBarEl.classList.toggle('is-active', active);
  buzzTimerBarEl.classList.remove('is-warn', 'is-urgent');
  if (!active) {
    buzzTimerBarEl.style.transform = 'scaleX(0)';
    return;
  }
  const clamped = Math.max(0, Math.min(1, fraction));
  buzzTimerBarEl.style.transform = `scaleX(${clamped.toFixed(4)})`;
  if (clamped <= 0.2) buzzTimerBarEl.classList.add('is-urgent');
  else if (clamped <= 0.5) buzzTimerBarEl.classList.add('is-warn');
}

function setBarPhase (nextPhase, opts = {}) {
  barPhase = nextPhase;
  const targets = [buzzMorphEl, pauseBtn, secondaryBtn];
  syncChoiceButtons();

  flipLayout(targets, () => {
    let dataBarState = 'idle';
    let showPause = false;
    let showSecondary = false;
    let primaryLabel = 'Start';
    let primaryKbd = 'S';
    let primaryDisabled = false;
    let secondaryLabel = 'Skip';
    let secondaryKbd = 'N';
    let focusInput = false;

    switch (nextPhase) {
      case 'idle':
        dataBarState = 'idle';
        primaryLabel = 'Start';
        primaryKbd = 'S';
        setPromptBanner('');
        setTimerHairline(0, { active: false });
        break;

      case 'reading':
        dataBarState = 'reading';
        primaryLabel = 'Buzz';
        primaryKbd = 'Space';
        primaryDisabled = paused;
        showPause = true;
        showSecondary = true;
        secondaryLabel = 'Skip';
        secondaryKbd = 'N';
        setPromptBanner('');
        setTimerHairline(0, { active: false });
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

      case 'self-grade-await':
        dataBarState = 'reading';
        primaryLabel = 'Reveal Answer';
        primaryKbd = 'Space';
        setPromptBanner('');
        break;

      case 'self-grade-tossup':
        dataBarState = 'self-grade';
        setPromptBanner('');
        setTimerHairline(0, { active: false });
        break;

      case 'bonus-input':
        dataBarState = 'bonus-input';
        answerInput.placeholder = opts.placeholder || `Bonus B${currentBonusPart + 1} answer…`;
        answerInput.disabled = false;
        answerSubmitBtn.disabled = false;
        answerSubmitLabel.textContent = 'Submit';
        if (opts.clearInput !== false) answerInput.value = '';
        if (opts.promptText !== undefined) setPromptBanner(opts.promptText);
        showSecondary = true;
        secondaryLabel = 'Reveal';
        secondaryKbd = 'R';
        focusInput = true;
        break;

      case 'bonus-reveal-choices':
        dataBarState = 'reading';
        primaryLabel = `Reading B${currentBonusPart + 1} choices`;
        primaryKbd = '';
        primaryDisabled = true;
        setPromptBanner('');
        break;

      case 'bonus-reveal-wait':
        dataBarState = 'resolved';
        primaryLabel = `Reveal B${currentBonusPart + 1}`;
        primaryKbd = 'Space';
        setPromptBanner('');
        break;

      case 'self-grade-bonus':
        dataBarState = 'self-grade';
        setPromptBanner('');
        break;

      case 'bonus-next':
        dataBarState = 'resolved';
        primaryLabel = `Next Part (B${currentBonusPart + 2})`;
        primaryKbd = 'N';
        setPromptBanner('');
        break;

      case 'resolved':
        dataBarState = 'resolved';
        primaryLabel = nextIsSetContinuation() ? 'Next in set' : 'Next Tossup';
        primaryKbd = 'N';
        setPromptBanner('');
        setTimerHairline(0, { active: false });
        break;
    }

    buzzBarEl.classList.remove('is-loading');
    buzzBarEl.dataset.barState = dataBarState;
    buzzLabelEl.textContent = primaryLabel;
    buzzKbdEl.textContent = primaryKbd;
    buzzBtn.disabled = primaryDisabled;

    pauseBtn.classList.toggle('is-collapsed', !showPause);
    pauseBtn.inert = !showPause;
    pauseBtn.disabled = !showPause || tossupTextSplit.length === 0;
    pauseLabelEl.textContent = paused ? 'Resume' : 'Pause';

    secondaryBtn.classList.toggle('is-collapsed', !showSecondary);
    secondaryBtn.inert = !showSecondary;
    secondaryBtn.disabled = !showSecondary;
    secondaryLabelEl.textContent = secondaryLabel;
    secondaryKbdEl.textContent = secondaryKbd;

    // Keyboard-first contract: focus synchronously on buzz (0ms typing latency),
    // or defer by 1 tick when triggered by a printable shortcut like 'n' -> next bonus
    // so the browser's char/textInput event can never leak into the freshly-focused input.
    if (focusInput) {
      if (pendingDeferFocus) {
        pendingDeferFocus = false;
        window.setTimeout(() => {
          if (barPhase === 'bonus-input' || barPhase === 'answering') {
            answerInput.value = '';
            answerInput.focus({ preventScroll: true });
          }
        }, 0);
      } else {
        answerInput.focus({ preventScroll: true });
      }
    } else {
      pendingDeferFocus = false;
      if (document.activeElement === answerInput) answerInput.blur();
    }
  });
}

// ── Read position & Header ───────────────────────────────────────────────────────
function setTossupText (text, { displayWords } = {}) {
  tossupText = text || '';
  tossupTextSplit = tossupText.split(' ').filter(word => word !== '');
  tossupTotalWords = tossupTextSplit.length;
  tossupWordsShifted = 0;
  tossupDisplayWords = Number.isInteger(displayWords)
    ? Math.max(0, Math.min(displayWords, tossupTotalWords))
    : tossupTotalWords;
  updateCelerity();
}

function updateCelerity () {
  const fill = document.getElementById('celerity-fill');
  const value = document.getElementById('celerity-value');
  if (!fill || !value || !tossupTotalWords || !tossupText.length) return;
  const remaining = tossupTextSplit.join(' ').length / tossupText.length;
  const progress = Math.max(0, Math.min(1, 1 - remaining));
  fill.style.transform = `scaleX(${progress.toFixed(4)})`;
  value.textContent = (1 - progress).toFixed(2);
}

function updateReaderHeader (tossup) {
  const setSpan = document.getElementById('set-name-info-hdr');
  const pktSpan = document.getElementById('packet-info-hdr');
  const pktDot = document.getElementById('hdr-dot-packet');
  const roundSpan = document.getElementById('round-info-hdr');
  const roundDot = document.getElementById('hdr-dot-round');
  const numSpan = document.getElementById('tossup-num-hdr');
  const numDot = document.getElementById('hdr-dot-num');
  const lvlBadge = document.getElementById('question-level');

  document.getElementById('reader-hdr').hidden = !tossup;
  const celerityMeter = document.getElementById('celerity-meter');
  if (celerityMeter) celerityMeter.hidden = !tossup;
  if (setSpan) setSpan.textContent = tossup?.set?.name || query.setName || '';

  const packet = tossup?.packet ?? (query.packetNumbers?.[0] ? { number: query.packetNumbers[0] } : null);
  if (pktSpan) {
    pktSpan.replaceChildren();
    if (packet) {
      const label = roundLabel(packet);
      const setForLink = tossup?.set?.name;
      if (setForLink && packet.number) {
        const link = document.createElement('a');
        link.href = roundPageUrl(setForLink, packet.number);
        link.target = '_blank';
        link.rel = 'noopener';
        link.title = 'Read the whole round';
        link.textContent = label;
        pktSpan.appendChild(link);
      } else {
        pktSpan.textContent = label;
      }
    }
    pktSpan.hidden = !packet;
  }
  if (pktDot) pktDot.hidden = !packet;
  if (roundSpan) roundSpan.hidden = true;
  if (roundDot) roundDot.hidden = true;

  const tossupNum = tossup?.questionNumber ?? tossup?.number;
  const showNum = tossupNum != null;
  if (numSpan) {
    numSpan.textContent = `#${String(tossupNum).padStart(2, '0')}`;
    numSpan.hidden = !showNum;
  }
  if (numDot) numDot.hidden = !showNum;

  renderQuestionCategoryBadge(tossup);

  const typeBadge = document.getElementById('question-type');
  if (typeBadge) {
    const type = detectQuestionType(tossup?.question_sanitized || tossup?.question, tossup?.category);
    typeBadge.textContent = QUESTION_TYPE_LABELS[type] || '';
    typeBadge.dataset.type = type || '';
    typeBadge.classList.toggle('d-none', !type);
  }

  if (lvlBadge) {
    const diff = tossup?.set?.difficulty ?? tossup?.difficulty;
    const label = levelLabel(diff) || (typeof diff === 'string' ? diff : null);
    if (label) {
      lvlBadge.textContent = label;
      lvlBadge.classList.remove('d-none');
    } else {
      lvlBadge.classList.add('d-none');
    }
  }
}

updateStatDisplay();

// ── Timers (lockout 5 s, answer window 2 s, bonus 20 s) ──────────────────────
function timings () {
  return resolveTimings(settings);
}

function answerSecondsForCurrentTossup () {
  const tossup = tossups[questionNumber - 1];
  return soloAnswerSeconds(settings, tossup?.answer || '');
}

function bonusSecondsForCurrentPart () {
  const answer = currentBonus?.answers?.[currentBonusPart] || '';
  return soloBonusSeconds(settings, answer);
}

function paintTimerColor (el, tenths, max) {
  el.classList.remove('timer-green', 'timer-yellow', 'timer-red');
  if (tenths > max * 0.5) el.classList.add('timer-green');
  else if (tenths > max * 0.2) el.classList.add('timer-yellow');
  else el.classList.add('timer-red');
}

function updateTossupTimerDisplay (time) {
  const clamped = Math.max(0, time);
  const seconds = Math.floor(clamped / 10);
  const tenths = clamped % 10;
  const face = document.querySelector('#tossup-timer .face');
  const fraction = document.querySelector('#tossup-timer .fraction');
  if (face) face.innerText = seconds;
  if (fraction) fraction.innerText = '.' + tenths;
  if (timerLabelEl) timerLabelEl.textContent = timerMode === 'lockout' ? 'Lockout' : 'Answer window';
  setTimerHairline(clamped / Math.max(1, tossupTimerMax), { active: true });
}

function stopTossupTimer () {
  clearInterval(tossupTimerInterval);
  tossupTimerInterval = null;
  tossupTimerTenths = 0;
  timerMode = null;
  const timerEl = document.getElementById('tossup-timer');
  if (timerEl) {
    timerEl.classList.add('d-none');
    timerEl.classList.remove('timer-green', 'timer-yellow', 'timer-red');
  }
  setTimerHairline(0, { active: false });
}

function pauseTossupTimer () {
  clearInterval(tossupTimerInterval);
  tossupTimerInterval = null;
  if (timerMode) setTimerHairline(0, { active: false });
}

function runTossupTimerInterval ({ resume = false } = {}) {
  if (!settings.tossupTimer || !timerMode) return;
  const timerEl = document.getElementById('tossup-timer');
  if (!timerEl) return;
  if (!resume) tossupTimerTenths = tossupTimerMax;
  timerEl.classList.remove('d-none');
  updateTossupTimerDisplay(tossupTimerTenths);
  paintTimerColor(timerEl, tossupTimerTenths, tossupTimerMax);

  tossupTimerInterval = setInterval(() => {
    tossupTimerTenths--;
    updateTossupTimerDisplay(tossupTimerTenths);
    paintTimerColor(timerEl, tossupTimerTenths, tossupTimerMax);
    if (tossupTimerTenths > 0) return;
    const mode = timerMode;
    stopTossupTimer();
    if (mode === 'lockout') onLockoutExpired();
    else if (mode === 'answer') onAnswerWindowExpired();
  }, 100);
}

function startCountdown (mode, seconds) {
  if (!settings.tossupTimer) return;
  clearInterval(tossupTimerInterval);
  tossupTimerInterval = null;
  timerMode = mode;
  tossupTimerMax = Math.max(10, Math.round(seconds * 10));
  runTossupTimerInterval();
}

function resumeTossupTimer () {
  if (!timerMode || tossupTimerInterval) return;
  if (tossupTimerTenths > 0) runTossupTimerInterval({ resume: true });
}

// Lockout ran out: nobody buzzed. No points, no penalty.
function onLockoutExpired () {
  if (barPhase !== 'reading' || tossupRevealed) return;
  resetTossupReader();
  readGeneration++;
  currentlyBuzzing = false;
  tossupTextSplit = [];
  if (audio.soundEffects) audio.incorrect.play();
  updateScore(false, { interrupted: false });
  revealQuestion({ verdict: 'incorrect', recordNow: true });
}

// Answer window ran out after buzzing: a stall counts as an incorrect answer.
function onAnswerWindowExpired () {
  if (barPhase === 'answering') {
    if (settings.typeToAnswer && answerInput.value.trim()) {
      giveAnswer(answerInput.value);
      return;
    }
    previous.givenAnswer = '';
    currentlyBuzzing = false;
    if (audio.soundEffects) audio.incorrect.play();
    logBuzzResult('(no answer — time)', 'reject');
    updateScore(false, { interrupted: wasInterrupted });
    const stolenFromAnswerTimer = applyOpponentSteal();
    revealQuestion({ verdict: 'incorrect', recordNow: true, skipBonus: stolenFromAnswerTimer });
  } else if (barPhase === 'self-grade-await') {
    currentlyBuzzing = false;
    if (audio.soundEffects) audio.incorrect.play();
    updateScore(false, { interrupted: wasInterrupted });
    const stolenFromSelfGrade = applyOpponentSteal();
    revealQuestion({ verdict: 'incorrect', recordNow: true, skipBonus: stolenFromSelfGrade });
  }
}

function maybeStartLockout () {
  if (!settings.tossupTimer) return;
  if (barPhase !== 'reading' || currentlyBuzzing || paused || tossupRevealed || lockoutStarted) return;
  if (!questionFullyRead) return;
  lockoutStarted = true;
  startCountdown('lockout', timings().lockoutSeconds);
}

function startAnswerTimer () {
  if (!settings.tossupTimer) return;
  startCountdown('answer', answerSecondsForCurrentTossup());
}

// Bonus clock (20 s by default, with a 5 SECONDS warning after 15 s).
function updateBonusTimerDisplay () {
  if (!bonusTimerEl) return;
  const seconds = Math.ceil(bonusTimerTenths / 10);
  const face = bonusTimerEl.querySelector('.face');
  const label = bonusTimerEl.querySelector('.timer-label');
  if (face) face.textContent = String(seconds);
  const warn = isBonusWarningDue(seconds, Math.round(bonusTimerMax / 10));
  if (label) label.textContent = warn ? '5 SECONDS' : 'Bonus';
  bonusTimerEl.classList.toggle('is-warning', warn);
  paintTimerColor(bonusTimerEl, bonusTimerTenths, bonusTimerMax);
}

function stopBonusTimer () {
  clearInterval(bonusTimerInterval);
  bonusTimerInterval = null;
  bonusTimerTenths = 0;
  if (bonusTimerEl) {
    bonusTimerEl.classList.add('d-none');
    bonusTimerEl.classList.remove('timer-green', 'timer-yellow', 'timer-red', 'is-warning');
  }
}

function startBonusTimer () {
  stopBonusTimer();
  if (!settings.tossupTimer || !bonusTimerEl) return;
  bonusTimerMax = Math.max(50, Math.round(bonusSecondsForCurrentPart() * 10));
  bonusTimerTenths = bonusTimerMax;
  bonusTimerEl.classList.remove('d-none');
  updateBonusTimerDisplay();
  bonusTimerInterval = setInterval(() => {
    bonusTimerTenths--;
    updateBonusTimerDisplay();
    if (bonusTimerTenths <= 0) {
      stopBonusTimer();
      onBonusTimeExpired();
    }
  }, 100);
}

function onBonusTimeExpired () {
  if (!currentBonus) return;
  if (barPhase === 'bonus-input') {
    if (settings.typeToAnswer && answerInput.value.trim()) {
      giveBonusAnswer(answerInput.value);
      return;
    }
    revealBonusAnswer(false, { timeUp: true });
  } else if (barPhase === 'bonus-reveal-wait') {
    revealBonusAnswer(undefined);
  }
}

// ── History & Loading Stage Helpers ─────────────────────────────────────────
function logBuzzResult (givenAnswer, directive) {
  const buzzBadge = document.createElement('span');
  buzzBadge.textContent = 'Toss-up buzz';
  buzzBadge.className = 'hist-tag ' + (directive === 'accept' ? 'hist-tag--correct' : 'hist-tag--incorrect');

  const resultBadge = document.createElement('span');
  resultBadge.className = buzzBadge.className;
  resultBadge.textContent = directive === 'accept' ? 'Correct' : 'Incorrect';

  const answerSpan = document.createElement('span');
  answerSpan.className = 'hist-buzz__answer';
  answerSpan.textContent = givenAnswer || '(no answer)';

  const li = document.createElement('li');
  li.className = 'hist-buzz';
  const head = document.createElement('div');
  head.className = 'hist-buzz__head';
  head.append(buzzBadge, resultBadge);
  const label = document.createElement('span');
  label.className = 'hist-label';
  label.textContent = 'Your answer';
  li.append(head, label, answerSpan);

  document.getElementById('room-history').prepend(li);
}

function logBonusHistoryEntry () {
  if (!currentBonus) return;
  const scoringOn = scoringIsOn(settings);
  const points = bonusPointsPerPart.reduce((sum, value) => sum + (Number(value) || 0), 0);
  const allCorrect = bonusTotal > 0 && bonusCorrect === bonusTotal;

  const kindBadge = document.createElement('span');
  kindBadge.className = 'hist-tag';
  kindBadge.textContent = 'Bonus';
  const resultBadge = document.createElement('span');
  resultBadge.className = 'hist-tag ' + (allCorrect ? 'hist-tag--correct' : 'hist-tag--incorrect');
  resultBadge.textContent = allCorrect ? 'Correct' : 'Incorrect';
  const pointsBadge = document.createElement('span');
  pointsBadge.className = 'hist-tag';
  pointsBadge.textContent = scoringOn ? `+${points} pts` : 'Practice';

  const head = document.createElement('div');
  head.className = 'hist-buzz__head';
  head.append(kindBadge, resultBadge, pointsBadge);

  const qLabel = document.createElement('span');
  qLabel.className = 'hist-label';
  qLabel.textContent = 'Bonus question';
  const qText = document.createElement('span');
  qText.className = 'hist-buzz__answer';
  qText.textContent = currentBonus.parts.map(stripHtml).join(' / ');

  const aLabel = document.createElement('span');
  aLabel.className = 'hist-label';
  aLabel.textContent = 'Your answer';
  const aText = document.createElement('span');
  aText.className = 'hist-buzz__answer';
  aText.textContent = bonusGivenAnswers.map(answer => answer || '(no answer)').join(' / ');

  const cLabel = document.createElement('span');
  cLabel.className = 'hist-label';
  cLabel.textContent = 'Correct answer';
  const cText = document.createElement('span');
  cText.className = 'hist-buzz__answer';
  cText.innerHTML = currentBonus.answers
    .map((answer, i) => formatAnswerReveal(answer, currentBonus.acceptedAnswers?.[i], currentBonus.matchedAnswerIndex?.[i]))
    .join(' / ');

  const li = document.createElement('li');
  li.className = 'hist-buzz hist-buzz--bonus';
  li.append(head, qLabel, qText, aLabel, aText, cLabel, cText);
  document.getElementById('room-history').prepend(li);
}

function ensureQuestionElement () {
  clearTimeout(stageLoadingTimer);
  clearLoadingTimer(questionStageEl);
  let q = document.getElementById('question');
  if (!q || !questionStageEl.contains(q)) {
    q = document.createElement('div');
    q.className = 'tossup';
    q.id = 'question';
    if (window.localStorage.getItem('font-size')) {
      q.style.setProperty('font-size', `${window.localStorage.getItem('font-size')}px`);
    }
    if (window.localStorage.getItem('high-contrast-question-text') === 'true') {
      q.classList.add('high-contrast-question-text');
    }
    questionStageEl.replaceChildren(q);
  }
  questionEl = q;
  if (questionChoicesEl && !questionStageEl.contains(questionChoicesEl)) {
    questionStageEl.appendChild(questionChoicesEl);
  }
  return q;
}

// A question usually arrives within a few frames, so the placeholder and the
// dimmed buttons only appear if it takes longer. Otherwise they just flash.
const LOADING_GRACE_MS = 250;
let stageLoadingTimer = null;

function showStageLoading (slowText = 'Fetching questions…') {
  clearTimeout(stageLoadingTimer);
  stageLoadingTimer = window.setTimeout(() => {
    renderLoading(questionStageEl, 'stage', 1, { slowText });
  }, LOADING_GRACE_MS);
  buzzBarEl.classList.add('is-loading');
  buzzBtn.disabled = true;
  pauseBtn.disabled = true;
  secondaryBtn.disabled = true;
}

function showStageError (title, message) {
  clearTimeout(stageLoadingTimer);
  renderLoadError(questionStageEl, {
    title,
    message,
    retryLabel: 'Try again',
    onRetry: () => next()
  });
  setBarPhase('resolved');
}

// ── Question Queue & Mid-Session Set Hot-Swap ───────────────────────────────
async function prepareModeFromQuery () {
  const selectedNames = selectedSetNames();
  useSetMode = selectedNames.length === 1;
  setSelectionDirty = false;
  if (setChangedNoteEl) setChangedNoteEl.hidden = true;

  if (useSetMode) {
    if (!api.getSetList().includes(query.setName)) {
      showToast('Selected set was not found in the library.', { type: 'error' });
      return false;
    }
    const packetNumbers = await loadAvailablePacketNumbers(query.setName);
    const saved = Array.isArray(query.packetNumbers)
      ? [...new Set(query.packetNumbers.map(Number).filter(n => packetNumbers.includes(n)))].sort((a, b) => a - b)
      : [];
    activePacketQueue = saved.length > 0 ? saved : packetNumbers.slice();
    questionNumber = 0;
    tossups = [];
    if (activePacketQueue.length === 0) {
      showToast('No rounds available for this set.', { type: 'info' });
      return false;
    }
    tossups = await api.getPacketTossups(query.setName, activePacketQueue[0]);
  } else {
    activePacketQueue = [];
    questionNumber = 0;
  }
  return true;
}

async function advanceQuestion () {
  if (setSelectionDirty) {
    showStageLoading('Switching to new set…');
    try {
      const ok = await prepareModeFromQuery();
      if (!ok) return false;
    } catch {
      showStageError('Could not load selected set', 'Check your connection and try again.');
      return false;
    }
  }

  if (useSetMode) {
    do {
      questionNumber++;

      if (questionNumber > tossups.length) {
        // Drop the finished packet, but keep the next one at the front until
        // it loads. On failure, an empty tossups list makes Try again re-enter
        // this block without shifting the failed packet away.
        if (tossups.length > 0) activePacketQueue.shift();
        if (activePacketQueue.length === 0) {
          ensureQuestionElement();
          showToast('Reached the end of the selected rounds.', { type: 'info' });
          setBarPhase('idle');
          started = false;
          return false;
        }

        showStageLoading('Loading next round…');
        const nextPacket = activePacketQueue[0];
        try {
          tossups = await api.getPacketTossups(query.setName, nextPacket);
        } catch {
          tossups = [];
          questionNumber = 1;
          showStageError('Could not load the packet', 'Check your connection, then try again.');
          return false;
        }
        questionNumber = 1;
      }
    } while (!categoryManager.isValidCategory(tossups[questionNumber - 1]));
  } else {
    showStageLoading('Fetching next tossup…');
    let nextQ;
    try {
      nextQ = await getRandomTossup(query);
    } catch {
      showStageError('Could not fetch questions', 'Check your connection and try again.');
      return false;
    }

    if (!nextQ) {
      ensureQuestionElement();
      if (isGuest) {
        promptGuestSignIn();
      } else {
        showStageError('No matching questions', 'Try loosening your category, year, or set filters.');
      }
      return false;
    }

    tossups = [nextQ];
    questionNumber = 1;
  }

  ensureQuestionElement().innerHTML = '';
  loadTossupDisplay(tossups[questionNumber - 1]);
  return true;
}

// ── Buzz, Answer Checking & Self-Grading ────────────────────────────────────

// Placeholder text that fits the question type.
function answerPlaceholderFor (questionText, category, { bonus = false, partNum = 1 } = {}) {
  const type = detectQuestionType(questionText, category);
  if (type === 'multiple-choice') {
    return bonus ? `Bonus B${partNum}: W, X, Y, Z or text…` : 'Answer W, X, Y, Z or text…';
  }
  if (type === 'computation') {
    return bonus ? `Bonus B${partNum} numeric answer…` : 'Type your numeric answer…';
  }
  return bonus ? `Bonus B${partNum} answer…` : 'Type your answer…';
}

// Multiple-choice choices sit in their own list below the stem (and below a
// bonus part), never inside the question text. Picking a choice answers it.
function isTossupChoicePickable () {
  return (barPhase === 'reading' && !paused && !tossupRevealed) ||
    barPhase === 'answering' || barPhase === 'self-grade-await';
}

function isTossupChoiceRevealed (letter) {
  const index = currentTossupDisplay.choices.findIndex(choice => choice.letter === letter);
  return index >= 0 && index < tossupChoiceList.visibleCount && tossupChoiceList.isChoiceShown(index);
}

function isBonusChoicePickable () {
  return Boolean(currentBonus) && (barPhase === 'bonus-input' || barPhase === 'bonus-reveal-wait');
}

function syncChoiceButtons () {
  tossupChoiceList.setEnabled(isTossupChoicePickable());
  bonusChoiceList.setEnabled(isBonusChoicePickable());
}

function pickTossupChoice (letter) {
  // A choice cannot be picked before it has appeared in the reading.
  if (!isTossupChoiceRevealed(letter)) return;
  if (currentlyBuzzing) {
    if (barPhase === 'answering' || barPhase === 'self-grade-await') giveAnswer(letter);
    return;
  }
  if (paused || tossupRevealed) return;
  if (barPhase === 'reading') {
    // Picking a choice before buzzing counts as buzzing and answering at once.
    buzz();
    if (currentlyBuzzing) giveAnswer(letter);
  } else if (barPhase === 'answering' || barPhase === 'self-grade-await') {
    giveAnswer(letter);
  }
}

function pickBonusChoice (letter) {
  if (!currentBonus) return;
  if (barPhase === 'bonus-input' || barPhase === 'bonus-reveal-wait') giveBonusAnswer(letter);
}

function tossupPresentation (tossup) {
  if (!tossup) return { stem: '', stemText: '', choices: [] };
  return presentQuestion(tossup.question, tossup.question_sanitized);
}

function revealTossupChoicesThrough (wordsRead, now = performance.now()) {
  if (currentTossupDisplay.choices.length === 0) return;
  const visible = currentTossupChoiceReveals.filter(count => count <= wordsRead).length;
  const previousVisible = tossupChoiceList.visibleCount;
  if (visible === previousVisible) return;
  const reduced = prefersReducedMotion();
  for (let index = previousVisible; index < visible; index++) {
    const choice = currentTossupDisplay.choices[index];
    if (!choice) continue;
    if (reduced) {
      tossupChoiceList.setChoiceChars(index, choice.text.length);
    } else {
      tossupChoiceList.setChoiceChars(index, 0);
      tossupChoiceTyping.push({
        index,
        start: now,
        base: letterDelayMs(),
        length: choice.text.length,
        shown: 0
      });
    }
  }
  tossupChoiceList.setVisibleCount(visible);
  syncChoiceButtons();
}

function updateTossupChoiceTyping (now) {
  if (tossupChoiceTyping.length === 0) return;
  tossupChoiceTyping = tossupChoiceTyping.filter(entry => {
    const due = Math.min(entry.length, Math.max(0, Math.floor((now - entry.start) / entry.base) + 1));
    if (due > entry.shown) {
      entry.shown = due;
      tossupChoiceList.setChoiceChars(entry.index, due);
    }
    return entry.shown < entry.length;
  });
}

function finishTossupChoiceTyping () {
  for (const entry of tossupChoiceTyping) {
    tossupChoiceList.setChoiceChars(entry.index, entry.length);
  }
  tossupChoiceTyping = [];
}

function loadTossupDisplay (tossup) {
  currentTossupDisplay = tossupPresentation(tossup);
  const fullText = tossup?.question_sanitized || tossup?.question || '';
  setTossupText(fullText, { displayWords: stemWordCount(fullText, currentTossupDisplay.stemText) });
  currentTossupChoiceReveals = choiceRevealWordCounts(fullText, currentTossupDisplay.choices);
  // Choices appear one by one while the question is read; none are visible
  // or pickable before their words are reached.
  tossupChoiceList.set(currentTossupDisplay.choices, isTossupChoicePickable(), { visibleCount: 0 });
}

// True when the next item is a follow-on problem in the same set (math sets
// often build on the previous answer).
function nextIsSetContinuation () {
  const next = tossups[questionNumber];
  if (!next) return false;
  if (!continuesFromEarlier(next.question_sanitized || next.question)) return false;
  const current = tossups[questionNumber - 1];
  const currentSet = current?.set?.name;
  const nextSet = next.set?.name;
  return !currentSet || !nextSet || currentSet === nextSet;
}

// Keep the previous answer in view when a question builds on it.
function renderSetContext (tossup) {
  if (!setContextEl) return;
  const text = tossup?.question_sanitized || tossup?.question || '';
  const sameSet = !tossup?.set?.name || !lastResolvedTossup?.set || tossup.set.name === lastResolvedTossup.set;
  if (!continuesFromEarlier(text) || !lastResolvedTossup || !sameSet) {
    setContextEl.hidden = true;
    setContextEl.textContent = '';
    return;
  }
  setContextEl.hidden = false;
  setContextEl.innerHTML = '';
  const label = document.createElement('span');
  label.className = 'set-context__label';
  label.textContent = lastResolvedTossup.number ? `Previous answer (Q${lastResolvedTossup.number})` : 'Previous answer';
  const answer = document.createElement('span');
  answer.className = 'set-context__answer';
  answer.textContent = lastResolvedTossup.answer;
  setContextEl.append(label, answer);
}

// ── Opponent buzz, steal and play-option UI ────────────────────────────────
function applyPlayOptionsUI () {
  const opponentOn = opponentIsOn(settings);
  const scoreOn = scoringIsOn(settings);
  const main = document.getElementById('main-content');
  if (main) {
    main.classList.toggle('is-practice', !scoreOn);
    main.classList.toggle('is-no-opponent', !opponentOn);
  }
  const scoreboard = document.getElementById('scoreboard');
  if (scoreboard) scoreboard.classList.toggle('is-no-opponent', !opponentOn);
  const awards = document.getElementById('score-awards');
  if (awards) awards.classList.toggle('is-no-opponent', !opponentOn);
  const practiceNote = document.getElementById('practice-note');
  if (practiceNote) practiceNote.hidden = scoreOn;
  const levelSelect = document.getElementById('opponent-level');
  if (levelSelect) {
    levelSelect.disabled = !opponentOn;
    levelSelect.value = settings.opponentLevel;
  }
  const hintEl = document.getElementById('opponent-level-hint');
  if (hintEl) {
    hintEl.textContent = opponentOn
      ? (AI_LEVEL_HINTS[settings.opponentLevel] || AI_LEVEL_HINTS.medium)
      : 'Opponent is off. You read and answer alone.';
  }
  const opponentNameInput = document.getElementById('team-name-b');
  if (opponentNameInput) opponentNameInput.disabled = !opponentOn;
  for (const btn of document.querySelectorAll('.sb-award[data-award-side="opponent"]')) {
    btn.disabled = !opponentOn;
  }
  updateStatDisplay();
}

function addPlayerTossupPoints (points) {
  if (!scoringIsOn(settings) || !points) return;
  stats.tossupPoints += points;
  stats.points += points;
  updateStatDisplay();
  persistStats();
}

function addOpponentTossupPoints (points) {
  if (!scoringIsOn(settings) || !opponentIsOn(settings) || !points) return;
  stats.opponentTossupPoints += points;
  stats.opponentPoints += points;
  updateStatDisplay();
  persistStats();
}

function logOpponentBuzz (correct, answerText, interrupted = false) {
  if (!opponentIsOn(settings)) return;
  const whoBadge = document.createElement('span');
  whoBadge.className = 'hist-tag';
  whoBadge.textContent = teamDisplayName('b');

  const resultBadge = document.createElement('span');
  resultBadge.className = 'hist-tag ' + (correct ? 'hist-tag--correct' : 'hist-tag--incorrect');
  resultBadge.textContent = correct ? 'Correct' : (interrupted ? 'Incorrect · interrupt' : 'Incorrect');

  const answerSpan = document.createElement('span');
  answerSpan.className = 'hist-buzz__answer';
  answerSpan.textContent = answerText || '(no answer)';

  const label = document.createElement('span');
  label.className = 'hist-label';
  label.textContent = interrupted ? 'Opponent answered before the question ended' : 'Opponent answered';

  const li = document.createElement('li');
  li.className = 'hist-buzz hist-buzz--opponent';
  const head = document.createElement('div');
  head.className = 'hist-buzz__head';
  head.append(whoBadge, resultBadge);
  li.append(head, label, answerSpan);
  document.getElementById('room-history').prepend(li);
}

function opponentCanBuzz () {
  return opponentIsOn(settings) && Boolean(aiPlan) && !aiAttempted &&
    barPhase === 'reading' && !paused && !currentlyBuzzing && !tossupRevealed;
}

function maybeOpponentBuzz ({ atEnd = false } = {}) {
  if (!opponentCanBuzz()) return false;
  if (aiPlan.buzzWordIndex === null || aiPlan.buzzWordIndex === undefined) return false;
  if (atEnd) {
    if (!aiPlan.atEnd) return false;
  } else if (aiPlan.atEnd || tossupWordsShifted < aiPlan.buzzWordIndex) {
    return false;
  }
  resolveOpponentBuzz();
  return true;
}

function resolveOpponentBuzz () {
  const t = tossups[questionNumber - 1];
  if (!t || aiAttempted) return;
  const interrupted = !questionFullyRead;
  const correct = Boolean(aiPlan.correct);
  aiAttempted = true;
  resetTossupReader();
  readGeneration++;
  stopTossupTimer();
  lockoutStarted = false;
  currentlyBuzzing = false;
  tossupTextSplit = [];

  if (audio.soundEffects) audio.buzz.play();
  const answerText = correct ? mainAnswer(t.answer) : (pickWrongAnswer(t, seenAnswers) || '');

  if (correct) {
    logOpponentBuzz(true, answerText, interrupted);
    const award = opponentTossupAward({ correct: true, interrupted, settings });
    addOpponentTossupPoints(award.opponentPts);
    addPlayerTossupPoints(award.playerPts);
    if (audio.soundEffects) audio.correct.play();
    previous.isCorrect = false;
    previous.interrupted = interrupted;
    previous.celerity = 0;
    previous.givenAnswer = '';
    previous.recorded = true;
    revealQuestion({ verdict: 'incorrect', recordNow: false, skipBonus: true });
  } else if (interrupted) {
    logOpponentBuzz(false, answerText, true);
    const award = opponentTossupAward({ correct: false, interrupted: true, settings });
    addOpponentTossupPoints(award.opponentPts);
    addPlayerTossupPoints(award.playerPts);
    if (audio.soundEffects) audio.incorrect.play();
    previous.isCorrect = false;
    previous.interrupted = true;
    previous.celerity = 0;
    previous.givenAnswer = '';
    previous.recorded = true;
    revealQuestion({ verdict: 'incorrect', recordNow: false, skipBonus: true });
  } else {
    // Missed after the full question: no penalty, and the player still has a
    // fresh buzz chance on the same toss-up.
    logOpponentBuzz(false, answerText, false);
    if (audio.soundEffects) audio.incorrect.play();
    setBarPhase('reading');
    setPromptBanner('Opponent missed — buzz to answer.');
    maybeStartLockout();
  }
}

// After the player misses a fully read toss-up, the opponent may steal it.
// Returns true when the opponent takes the toss-up for 4 points.
function applyOpponentSteal () {
  if (!opponentIsOn(settings) || !aiPlan || aiAttempted) return false;
  if (!questionFullyRead || wasInterrupted || tossupRevealed) return false;
  const t = tossups[questionNumber - 1];
  if (!t) return false;
  aiAttempted = true;
  const decision = aiStealDecision(settings.opponentLevel, { enabled: true });
  if (!decision.steals) return false;
  if (decision.correct) {
    logOpponentBuzz(true, mainAnswer(t.answer), false);
    const award = opponentTossupAward({ correct: true, interrupted: false, settings });
    addOpponentTossupPoints(award.opponentPts);
    addPlayerTossupPoints(award.playerPts);
    if (audio.soundEffects) audio.correct.play();
    return true;
  }
  logOpponentBuzz(false, pickWrongAnswer(t, seenAnswers) || '', false);
  return false;
}

function buzz () {
  if (barPhase !== 'reading' || paused || currentlyBuzzing) return;
  // A buzz before the question finishes reading is an interrupt.
  wasInterrupted = !questionFullyRead;
  stopReadingLoop();
  stopTossupTimer();
  lockoutStarted = false;
  currentlyBuzzing = true;
  if (audio.soundEffects) audio.buzz.play();

  buzzpointIndex = questionEl.innerText.length;

  const buzSpan = document.createElement('span');
  buzSpan.className = 'sp-buzzpoint';
  buzSpan.title = 'Buzzpoint';
  buzSpan.textContent = '#';
  questionEl.appendChild(document.createTextNode(' '));
  questionEl.appendChild(buzSpan);
  questionEl.appendChild(document.createTextNode(' '));

  if (tossupReader) tossupReader.textNode = null;

  const tossup = tossups[questionNumber - 1];
  if (settings.typeToAnswer) {
    setBarPhase('answering', {
      clearInput: true,
      promptText: '',
      placeholder: answerPlaceholderFor(tossup?.question_sanitized || tossup?.question, tossup?.category)
    });
    startAnswerTimer();
    scrollQuestionAboveBar();
  } else {
    setBarPhase('self-grade-await');
    startAnswerTimer();
    scrollQuestionAboveBar();
  }
}

// The buzz bar grows upward on phones (answer field, choices, self-grade),
// so keep the toss-up that is being answered visible above it.
function scrollQuestionAboveBar () {
  const stage = document.getElementById('question-stage') || document.getElementById('question');
  const bar = document.getElementById('buzz-bar');
  if (!stage || !bar) return;
  const align = () => {
    const barRect = bar.getBoundingClientRect();
    const rect = stage.getBoundingClientRect();
    const visibleTop = 72;
    const visibleBottom = window.innerHeight - barRect.height - 16;
    if (visibleBottom <= visibleTop) return;
    const fits = rect.height <= (visibleBottom - visibleTop);
    const delta = fits ? (rect.bottom - visibleBottom) : (rect.top - visibleTop);
    if (delta > 2) window.scrollBy({ top: delta, behavior: 'smooth' });
  };
  window.requestAnimationFrame(() => {
    window.setTimeout(align, 120);
    window.setTimeout(align, 360);
  });
}

function clearStats () {
  stats.tens = 0;
  stats.dead = 0;
  stats.points = 0;
  stats.opponentPoints = 0;
  stats.tossupPoints = 0;
  stats.opponentTossupPoints = 0;
  stats.opponentBonusPoints = 0;
  stats.bonusPoints = 0;
  stats.bonusCorrect = 0;
  stats.bonusTotal = 0;
  stats.totalCorrectCelerity = 0;
  awardHistory.length = 0;

  updateStatDisplay();
  window.sessionStorage.removeItem('tossup-stats');
  showToast('Session stats cleared.', { type: 'info' });
}

function stripHtml (html) {
  return String(html || '').replace(/<[^>]*>/g, '');
}

function stringSimilarity (a, b) {
  const normalize = s => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const s1 = normalize(a);
  const s2 = normalize(b);
  if (s1 === s2) return 1;
  if (!s1 || !s2) return 0;
  const m = s1.length; const n = s2.length;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const curr = [i];
    for (let j = 1; j <= n; j++) {
      curr[j] = s1[i - 1] === s2[j - 1] ? prev[j - 1] : 1 + Math.min(prev[j], curr[j - 1], prev[j - 1]);
    }
    prev = curr;
  }
  return 1 - prev[n] / Math.max(m, n);
}

async function giveAnswer (givenAnswer) {
  stopTossupTimer();
  currentlyBuzzing = false;
  previous.givenAnswer = typeof givenAnswer === 'string' ? givenAnswer : '';

  // Keep morphing input open in `checking` state — prevents flicker on prompt!
  setBarPhase('checking');

  const tossup = tossups[questionNumber - 1];
  let result;
  try {
    result = await api.checkAnswer(tossup.answer, givenAnswer, {
      category: tossup.category,
      question: tossup.question,
      acceptedAnswers: tossup.acceptedAnswers,
      promptAnswers: tossup.promptAnswers,
      rejectAnswers: tossup.rejectAnswers,
      gradingMode: settings.gradingMode === 'strict' ? 'strict' : 'regular'
    });
  } catch {
    showToast('Could not check answer — try submitting again.', { type: 'error' });
    currentlyBuzzing = true;
    setBarPhase('answering', {
      clearInput: false,
      placeholder: answerPlaceholderFor(tossup?.question_sanitized || tossup?.question, tossup?.category)
    });
    startAnswerTimer();
    return;
  }

  let { directive, directedPrompt, matchedIndex } = result;
  tossup.matchedAnswerIndex = matchedIndex;

  // Strict grading uses only the official answer line and its accepted forms.
  // Regular grading keeps the old lenient similarity fallback.
  if (settings.gradingMode !== 'strict' && directive === 'reject' && givenAnswer.trim()) {
    const mainAnswer = stripHtml(tossup.answer).split(/[[(]/)[0].trim();
    if (stringSimilarity(mainAnswer, givenAnswer) >= 0.9) {
      directive = 'accept';
    }
  }

  switch (directive) {
    case 'accept':
      updateScore(true, { interrupted: wasInterrupted });
      if (audio.soundEffects) audio.correct.play();
      logBuzzResult(givenAnswer, 'accept');
      revealQuestion({ verdict: 'correct', recordNow: true });
      break;

    case 'reject':
      updateScore(false, { interrupted: wasInterrupted });
      if (audio.soundEffects) audio.incorrect.play();
      logBuzzResult(givenAnswer, 'reject');
      if (settings.rebuzz && tossupTextSplit.length > 0) {
        const remaining = tossupTextSplit.join(' ');
        // A practice rebuzz is a fresh chance: clear the interrupt flag and
        // lockout state so the next buzz is judged on the new reading.
        wasInterrupted = false;
        questionFullyRead = false;
        lockoutStarted = false;
        currentlyBuzzing = false;
        setBarPhase('reading');
        readQuestion();
      } else {
        const stolen = applyOpponentSteal();
        revealQuestion({ verdict: 'incorrect', recordNow: true, skipBonus: stolen });
      }
      break;

    case 'prompt':
      currentlyBuzzing = true;
      setBarPhase('answering', {
        clearInput: true,
        promptText: directedPrompt || 'Be more specific',
        placeholder: 'Refine your answer…'
      });
      nudgeElement(buzzMorphEl);
      startAnswerTimer();
      break;
  }
}

async function finishSelfGradedTossup (wasCorrect) {
  previous.givenAnswer = '';
  updateScore(wasCorrect, { interrupted: wasInterrupted });
  const stolen = wasCorrect ? false : applyOpponentSteal();
  answerCardEl.dataset.verdict = wasCorrect ? 'correct' : 'incorrect';
  if (audio.soundEffects) {
    if (wasCorrect) audio.correct.play();
    else audio.incorrect.play();
  }
  await recordAndRenderPP(tossups[questionNumber - 1]);
  if (stolen) {
    setBarPhase('resolved');
    return;
  }
  const startedBonus = await startBonusPhase(wasCorrect);
  if (!startedBonus) {
    setBarPhase('resolved');
  }
}

// ── Random Tossup Batch Loader ──────────────────────────────────────────────
async function loadRandomTossups ({ alternateSubcategories, categories, difficulties, maxYear, minYear, number = 1, rounds, setNames, subcategories } = {}) {
  if (isGuest) return;
  const requestId = ++randomTossupsRequestId;
  randomTossups = [];
  const tossupBatch = await api.getRandomTossup({ alternateSubcategories, categories, difficulties, maxYear, minYear, number, rounds, setNames, subcategories });
  if (requestId === randomTossupsRequestId) {
    randomTossups = tossupBatch;
  }
}

async function getRandomTossup ({ alternateSubcategories, categories, difficulties, minYear, maxYear, rounds, setNames, subcategories } = {}) {
  if (isGuest) return await nextGuestTossup();
  if (randomTossups.length === 0) {
    await loadRandomTossups({ alternateSubcategories, categories, difficulties, maxYear, minYear, number: 20, rounds, setNames, subcategories });
  }

  const randomQuestion = randomTossups.pop();

  if (randomTossups.length === 0) {
    loadRandomTossups({ alternateSubcategories, categories, difficulties, maxYear, minYear, number: 20, rounds, setNames, subcategories }).catch(() => {});
  }

  return randomQuestion;
}

// ── Next / Start Lifecycle ──────────────────────────────────────────────────
async function startSession () {
  if (nextInFlight) return;
  nextInFlight = true;
  try {
    showStageLoading('Starting session…');
    const ok = await prepareModeFromQuery();
    if (!ok) {
      ensureQuestionElement();
      setBarPhase('idle');
      return;
    }
    if (window.matchMedia('(max-width: 991.98px)').matches) {
      applyOptionsVisibility(true);
    }
    started = true;
    await loadNextQuestion();
  } catch {
    showStageError('Could not start session', 'Check your connection and try again.');
  } finally {
    nextInFlight = false;
  }
}

async function next () {
  if (nextInFlight) return;
  if (!started) {
    return startSession();
  }
  nextInFlight = true;
  try {
    const prevTossup = tossups[questionNumber - 1];
    if (prevTossup && Object.keys(prevTossup).length > 0 && tossupRevealed) {
      createTossupCard(prevTossup, { isAdmin: userIsAdmin });
    }
    await loadNextQuestion();
  } finally {
    nextInFlight = false;
  }
}

async function loadNextQuestion () {
  stopTossupTimer();
  stopBonusTimer();
  resetTossupReader();
  readGeneration++;
  currentlyBuzzing = false;
  tossupRevealed = false;
  aiPlan = null;
  aiAttempted = false;
  buzzpointIndex = -1;
  questionFullyRead = false;
  lockoutStarted = false;
  wasInterrupted = false;
  currentTossupDisplay = { stem: '', stemText: '', choices: [] };
  tossupChoiceList.clear();
  if (setContextEl) setContextEl.hidden = true;

  if (!previous.recorded && scoringIsOn(settings) && await account.getUsername() && answerEl.innerHTML) {
    const pointValue = previous.isCorrect ? SCORING.TOSS_UP : 0;
    questionStats.recordTossup(
      tossups[questionNumber - 1],
      previous.isCorrect,
      pointValue,
      previous.celerity,
      false,
      previous.isCorrect ? buzzpointIndex : undefined,
      previous.givenAnswer
    );
  }
  previous.recorded = false;
  previous.givenAnswer = '';

  // Smoothly collapse previous answer & bonus cards
  cancelTossupAnswerReveal();
  setReveal(answerRevealEl, false);
  answerEl.textContent = '';
  ppSlotEl.innerHTML = '';
  answerCardEl.dataset.verdict = '';
  hideBonusSection();
  clearAdminControls();

  const hasNextQuestion = await advanceQuestion();
  if (!hasNextQuestion) return;

  const currentTossup = tossups[questionNumber - 1];
  aiPlan = opponentIsOn(settings) ? createAiPlan(currentTossup, settings.opponentLevel) : null;
  updateReaderHeader(currentTossup);
  syncStarAction(currentTossup);
  renderSetContext(currentTossup);

  if (userIsAdmin) {
    showAdminControls();
  }

  paused = false;
  setBarPhase('reading');
  readQuestion();
}

function pause () {
  if (barPhase !== 'reading') return;
  if (paused) {
    paused = false;
    setBarPhase('reading');
    readQuestion();
    resumeTossupTimer();
  } else {
    paused = true;
    stopReadingLoop();
    pauseTossupTimer();
    setBarPhase('reading');
  }
}

// ── Streaming Reader ────────────────────────────────────────────────────────
function letterDelayMs () {
  const s = Math.max(0, Math.min(100, settings.readingSpeed ?? 50));
  return Math.max(10, 95 - s * 0.85);
}

function resetTossupReader () {
  if (tossupReader?.frame) window.cancelAnimationFrame(tossupReader.frame);
  tossupReader = null;
  finishTossupChoiceTyping();
}

// Stop the loop but keep the current word/letter position for pause or a wrong buzz.
function stopReadingLoop () {
  if (!tossupReader) {
    finishTossupChoiceTyping();
    return;
  }
  if (tossupReader.frame) window.cancelAnimationFrame(tossupReader.frame);
  tossupReader.frame = 0;
  if (!tossupReader.complete) tossupReader.stoppedAt = performance.now();
  finishTossupChoiceTyping();
}

function wordPauseMs (word, base) {
  const last = word.slice(-1);
  const last2 = word.slice(-2);
  if (
    (last === '.' && word.charCodeAt(word.length - 2) > 96 && word.charCodeAt(word.length - 2) < 123) ||
    last2 === '.\u201d' || last2 === '!\u201d' || last2 === '?\u201d' ||
    last === '!' || last === '?'
  ) {
    return base * 6;
  }
  if (last === ',' || last2 === ',\u201d' || last === ';' || last === ':') {
    return base * 2.5;
  }
  return 0;
}

function loadReaderWord (reader, startAt) {
  const word = tossupTextSplit.shift();
  const showWord = tossupWordsShifted < tossupDisplayWords;
  tossupWordsShifted++;
  revealTossupChoicesThrough(tossupWordsShifted, startAt);
  updateCelerity();
  reader.base = letterDelayMs();
  reader.word = word;
  reader.chars = (word + ' ').split('');
  reader.showWord = showWord;
  reader.index = 0;
  reader.wordStart = startAt;
  reader.wordEnd = startAt + reader.chars.length * reader.base;
  reader.wordDoneChecked = false;
  reader.gapEnd = 0;
}

function completeTossupReading (reader) {
  reader.complete = true;
  reader.word = '';
  reader.frame = 0;
  pauseBtn.disabled = true;
  questionFullyRead = true;
  if (maybeOpponentBuzz({ atEnd: true })) return;
  if (currentlyBuzzing || paused || tossupRevealed) return;
  if (barPhase === 'reading') maybeStartLockout();
}

function readQuestion () {
  if (currentlyBuzzing || paused) return;
  if (!tossupReader) {
    tossupReader = {
      frame: 0,
      base: letterDelayMs(),
      word: '',
      chars: [],
      showWord: false,
      index: 0,
      wordStart: 0,
      wordEnd: 0,
      wordDoneChecked: false,
      gapEnd: 0,
      textNode: null,
      stoppedAt: 0,
      reduced: prefersReducedMotion(),
      prefilled: false,
      pendingStart: 0,
      complete: false
    };
  }
  const reader = tossupReader;
  if (reader.complete) return;
  if (!reader.word && !reader.pendingStart) reader.pendingStart = performance.now();

  if (!reader.textNode || reader.textNode.parentNode !== questionEl) {
    if (reader.reduced && !reader.prefilled) {
      // Reduced motion: show the whole display stem at once; word timing still
      // drives opponent buzzes, choice reveals and the lockout clock.
      reader.textNode = document.createTextNode(tossupTextSplit.slice(0, tossupDisplayWords).join(' ') + ' ');
      reader.prefilled = true;
    } else {
      reader.textNode = document.createTextNode('');
    }
    questionEl.appendChild(reader.textNode);
  }

  if (reader.stoppedAt) {
    const now = performance.now();
    if (reader.word && reader.index < reader.chars.length) {
      reader.base = letterDelayMs();
      reader.wordStart = now - reader.index * reader.base;
      reader.wordEnd = reader.wordStart + reader.chars.length * reader.base;
      reader.wordDoneChecked = false;
    } else if (reader.wordDoneChecked) {
      // Resume skips the rest of a word's punctuation pause, like the old timer did.
      reader.gapEnd = now;
    }
    reader.stoppedAt = 0;
  }

  if (!reader.frame) reader.frame = window.requestAnimationFrame(tickTossupReader);
}

function tickTossupReader (now) {
  const reader = tossupReader;
  if (!reader) return;
  reader.frame = 0;
  if (currentlyBuzzing || paused || tossupRevealed) {
    if (!reader.complete) reader.stoppedAt = now;
    finishTossupChoiceTyping();
    return;
  }
  if (reader.complete) return;

  for (;;) {
    if (!reader.word) {
      if (tossupTextSplit.length === 0) {
        completeTossupReading(reader);
        return;
      }
      const startAt = reader.pendingStart || now;
      reader.pendingStart = 0;
      loadReaderWord(reader, startAt);
    }

    const length = reader.chars.length;
    if (reader.reduced) {
      reader.index = length;
    } else {
      const desired = Math.min(length, Math.max(0, Math.floor((now - reader.wordStart) / reader.base) + 1));
      if (desired > reader.index) {
        if (reader.showWord && reader.textNode) {
          reader.textNode.appendData(reader.chars.slice(reader.index, desired).join(''));
        }
        reader.index = desired;
      }
    }
    updateTossupChoiceTyping(now);

    if (!reader.wordDoneChecked && now >= reader.wordEnd) {
      if (reader.index < length) {
        if (!reader.reduced && reader.showWord && reader.textNode) {
          reader.textNode.appendData(reader.chars.slice(reader.index).join(''));
        }
        reader.index = length;
      }
      reader.wordDoneChecked = true;
      reader.gapEnd = reader.wordEnd + wordPauseMs(reader.word, reader.base);
      if (maybeOpponentBuzz()) {
        if (tossupReader === reader) reader.complete = true;
        return;
      }
      if (currentlyBuzzing || paused || tossupRevealed || tossupReader !== reader) {
        if (tossupReader === reader && !reader.complete) reader.stoppedAt = performance.now();
        finishTossupChoiceTyping();
        return;
      }
    }

    if (!reader.wordDoneChecked || now < reader.gapEnd) break;

    if (tossupTextSplit.length === 0) {
      completeTossupReading(reader);
      return;
    }
    const nextStart = reader.gapEnd;
    reader.word = '';
    loadReaderWord(reader, nextStart);
  }

  reader.frame = window.requestAnimationFrame(tickTossupReader);
}

// ── Smooth Single-Pass Answer Reveal ────────────────────────────────────────
async function recordAndRenderPP (t) {
  if (!t || previous.recorded) return;
  // Practice mode keeps no stats and no PP, so nothing is sent to the server.
  if (!scoringIsOn(settings)) {
    previous.recorded = true;
    return;
  }
  let result = null;
  try {
    if (!(await account.getUsername())) return;
    result = await questionStats.recordTossup(
      t,
      previous.isCorrect,
      previous.isCorrect ? SCORING.TOSS_UP : 0,
      previous.celerity,
      false,
      previous.isCorrect ? buzzpointIndex : undefined,
      previous.givenAnswer
    );
  } catch {
    // The connection dropped. The question is already graded, so carry on. It
    // isn't sent again: the server may have saved it before the drop.
    showToast('Connection lost. This question may not count in your stats.', { type: 'error' });
  }
  previous.recorded = true;

  if (previous.isCorrect && result) {
    if (typeof result.pp === 'number' && result.pp > 0) {
      ppSlotEl.innerHTML = `<span class="pp-pop">+${result.pp.toLocaleString()}<small>pp</small></span>`;
    } else if (result.replay) {
      ppSlotEl.innerHTML = '<span class="pp-pop pp-pop-replay" title="You have played this question before, so it earns no PP.">replay · 0 pp</span>';
    } else if (result.ppReason === 'self-graded') {
      ppSlotEl.innerHTML = '<span class="pp-pop pp-pop-replay" title="Turn on type-to-answer to earn PP.">self-graded · 0 pp</span>';
    } else if (result.ppReason === 'before-question') {
      ppSlotEl.innerHTML = '<span class="pp-pop pp-pop-replay" title="On a passage, buzzes before the question is read earn no PP.">before the question · 0 pp</span>';
    }
  }
}

async function syncStarAction (tossup) {
  currentStarred = false;
  updateStarButtonUI();
  if (!tossup?._id) return;
  try {
    currentStarred = Boolean(await star.isStarredTossup(tossup._id));
    updateStarButtonUI();
  } catch { /* ignore */ }
}

function updateStarButtonUI () {
  actionStarBtn.dataset.starred = currentStarred ? 'true' : 'false';
  actionStarIcon.textContent = currentStarred ? '★' : '☆';
  actionStarLabel.textContent = currentStarred ? 'Starred' : 'Star';
}

async function toggleCurrentStar () {
  const t = tossups[questionNumber - 1];
  if (!t?._id) {
    document.getElementsByClassName('star-tossup')[0]?.click();
    return;
  }
  if (currentStarred) {
    await star.unstarTossup(t._id);
    currentStarred = false;
    updateStarButtonUI();
    showToast('Removed from starred tossups.', { type: 'info' });
  } else {
    const ok = await star.starTossup(t._id);
    if (ok) {
      currentStarred = true;
      updateStarButtonUI();
      showToast('Saved to starred tossups.', { type: 'success' });
    }
  }
}

function cancelTossupAnswerReveal () {
  tossupAnswerReveal?.cancel();
  tossupAnswerReveal = null;
}

async function revealQuestion ({ verdict = '', recordNow = true, awaitSelfGrade = false, skipBonus = false } = {}) {
  stopTossupTimer();
  resetTossupReader();
  readGeneration++;
  tossupRevealed = true;

  const t = tossups[questionNumber - 1];
  if (t) {
    seenAnswers.push({ answer: mainAnswer(t.answer), category: t.category });
    if (seenAnswers.length > 30) seenAnswers.shift();
  }
  lastResolvedTossup = {
    answer: stripHtml(t.answer).split(/[[(]/)[0].trim(),
    number: t.questionNumber ?? t.number ?? null,
    set: t.set?.name || null
  };
  const buzzChip = '<span class="sp-buzzpoint" title="Buzzpoint">#</span>';
  const display = currentTossupDisplay.choices.length > 0 ? currentTossupDisplay : tossupPresentation(t);
  const renderedHtml = buzzpointIndex >= 0
    ? insertTokensIntoHTML(display.stem, display.stemText, [[buzzpointIndex]], [` ${buzzChip} `])
    : display.stem;
  questionEl.innerHTML = renderedHtml;

  finishTossupChoiceTyping();
  tossupChoiceList.setVisibleCount(currentTossupDisplay.choices.length);
  syncChoiceButtons();
  cancelTossupAnswerReveal();
  tossupAnswerReveal = revealHTML(answerEl, 'ANSWER: ' + formatAnswerReveal(t.answer, t.acceptedAnswers, t.matchedAnswerIndex));
  answerCardEl.dataset.verdict = verdict;
  ppSlotEl.innerHTML = '';

  // Wire round link inside answer card
  if (t.set?.name && t.packet?.number) {
    actionRoundLink.href = roundPageUrl(t.set.name, t.packet.number);
    actionRoundLink.hidden = false;
  } else {
    actionRoundLink.hidden = true;
  }

  setReveal(answerRevealEl, true);

  if (awaitSelfGrade) {
    setBarPhase('self-grade-tossup');
    scrollAnswerIntoView();
    return;
  }

  if (recordNow) {
    await recordAndRenderPP(t);
  }

  const startedBonus = skipBonus ? false : await startBonusPhase(previous.isCorrect);
  if (!startedBonus) {
    setBarPhase('resolved');
    scrollAnswerIntoView();
  }
}

// Keep the revealed answer card above the fixed buzz bar on small screens.
function scrollAnswerIntoView () {
  const bar = buzzBarEl || document.getElementById('buzz-bar');
  if (!answerRevealEl || !bar) return;
  const align = () => {
    const barRect = bar.getBoundingClientRect();
    const rect = answerRevealEl.getBoundingClientRect();
    if (rect.height === 0) return;
    const visibleTop = 72;
    const visibleBottom = window.innerHeight - barRect.height - 16;
    if (visibleBottom <= visibleTop) return;
    const fits = rect.height <= (visibleBottom - visibleTop);
    const delta = fits ? (rect.bottom - visibleBottom) : (rect.top - visibleTop);
    if (Math.abs(delta) > 2) window.scrollBy({ top: delta, behavior: 'smooth' });
  };
  window.requestAnimationFrame(() => {
    window.setTimeout(align, 120);
    window.setTimeout(align, 380);
  });
}

// ── Bonus Handling (Dynamic Part Chips + Unified Morph Bar) ─────────────────
function stopBonusChoiceReveal () {
  if (bonusChoiceRevealFrame) window.cancelAnimationFrame(bonusChoiceRevealFrame);
  bonusChoiceRevealFrame = 0;
  bonusChoiceRevealToken++;
}

function cancelBonusTextReveals () {
  bonusQuestionReveal?.cancel();
  bonusQuestionReveal = null;
  bonusAnswerReveal?.cancel();
  bonusAnswerReveal = null;
}

function revealBonusAnswerHTML (html) {
  bonusAnswerReveal?.cancel();
  bonusAnswerReveal = revealHTML(bonusAnswerEl, html);
}

function hideBonusSection () {
  stopBonusTimer();
  stopBonusChoiceReveal();
  cancelBonusTextReveals();
  setReveal(bonusRevealWrapEl, false);
  setReveal(bonusAnswerRevealEl, false);
  bonusAnswerEl.textContent = '';
  bonusQuestionEl.textContent = '';
  bonusScoreEl.textContent = '';
  bonusProgressEl.textContent = '';
  bonusPartsEl.innerHTML = '';
  bonusChoiceList.clear();
  currentBonus = null;
  currentBonusPart = 0;
  bonusPointsPerPart = [];
  bonusPartStates = [];
  bonusGivenAnswers = [];
}

function renderBonusPartChips () {
  if (!currentBonus) return;
  bonusPartsEl.innerHTML = '';
  for (let i = 0; i < currentBonus.parts.length; i++) {
    const state = bonusPartStates[i] || 'upcoming';
    const chip = document.createElement('div');
    chip.className = 'bonus-part-chip';
    chip.dataset.part = String(i + 1);
    chip.dataset.state = state;
    if (state === 'correct') chip.innerHTML = `${i + 1} <span aria-label="correct">✓</span>`;
    else if (state === 'missed') chip.innerHTML = `${i + 1} <span aria-label="missed">✗</span>`;
    else chip.textContent = String(i + 1);
    bonusPartsEl.appendChild(chip);
  }
}

async function startBonusPhase (wasCorrect) {
  if (!settings.readBoni) return false;
  if (!wasCorrect && !settings.boniOnDrop) return false;

  const tossup = tossups[questionNumber - 1];
  if (!tossup) return false;

  const setName = tossup.set?.name || query.setName;
  const packetNumber = tossup.packet?.number || query.packetNumbers?.[0];
  const tossupNum = tossup.questionNumber || tossup.number;

  if (!setName || !packetNumber || !tossupNum) return false;

  let bonus;
  try {
    bonus = await api.getBonusForTossup(setName, packetNumber, tossupNum);
  } catch {
    return false;
  }
  if (!bonus || !bonus.parts || bonus.parts.length === 0) return false;

  currentBonus = bonus;
  currentBonusPart = 0;
  bonusCorrect = 0;
  bonusTotal = bonus.parts.length;
  bonusPointsPerPart = new Array(bonus.parts.length).fill(0);
  bonusPartStates = new Array(bonus.parts.length).fill('upcoming');
  bonusGivenAnswers = new Array(bonus.parts.length).fill('');

  setReveal(bonusRevealWrapEl, true);
  showBonusPart();
  return true;
}

function scrollBonusIntoView () {
  const bonusEl = document.getElementById('bonus-section');
  if (!bonusEl) return;

  if (bonusScrollTimer) {
    window.clearTimeout(bonusScrollTimer);
    bonusScrollTimer = null;
  }

  const alignAboveBuzzBar = () => {
    const barRect = buzzBarEl ? buzzBarEl.getBoundingClientRect() : null;
    const barHeight = barRect && barRect.height > 0 ? barRect.height : 112;
    const rect = bonusEl.getBoundingClientRect();
    const visibleTop = 72; // navbar clearance
    const visibleBottom = window.innerHeight - barHeight - 20;

    if (rect.bottom > visibleBottom) {
      const fitsInViewport = rect.height <= (visibleBottom - visibleTop);
      const delta = fitsInViewport
        ? (rect.bottom - visibleBottom)
        : (rect.top - visibleTop);
      if (Math.abs(delta) > 2) {
        window.scrollBy({ top: delta, behavior: 'smooth' });
      }
    } else if (rect.top < visibleTop) {
      window.scrollBy({ top: rect.top - visibleTop, behavior: 'smooth' });
    }
  };

  window.requestAnimationFrame(() => {
    bonusScrollTimer = window.setTimeout(() => {
      alignAboveBuzzBar();
      bonusScrollTimer = window.setTimeout(() => {
        bonusScrollTimer = null;
        alignAboveBuzzBar();
      }, 200);
    }, 120);
  });
}

function showBonusPart () {
  if (!currentBonus || currentBonusPart >= currentBonus.parts.length) {
    finishBonusPhase();
    return;
  }

  bonusPartStates[currentBonusPart] = 'active';
  renderBonusPartChips();

  const partNum = currentBonusPart + 1;
  bonusProgressEl.textContent = `(B${partNum} of ${currentBonus.parts.length})`;
  const partText = currentBonus.parts[currentBonusPart];
  const partDisplay = presentQuestion(partText, partText);
  stopBonusChoiceReveal();
  cancelBonusTextReveals();
  bonusQuestionReveal = revealPlainText(bonusQuestionEl, `B${partNum}: ${partDisplay.stem}`, {
    durationMs: revealDurationMs(String(partDisplay.stem || '').length + 6, { perChar: 10, max: 900 })
  });
  bonusAnswerEl.textContent = '';
  setReveal(bonusAnswerRevealEl, false);
  const partChoices = partDisplay.choices.length > 0
    ? partDisplay.choices
    : (currentBonus.parts.length === 1 && Array.isArray(currentBonus.choices) ? currentBonus.choices : []);
  const placeholder = answerPlaceholderFor(partText, currentBonus.category, { bonus: true, partNum });
  const revealToken = bonusChoiceRevealToken;

  function beginAnswering () {
    if (revealToken !== bonusChoiceRevealToken || !currentBonus) return;
    if (settings.typeToAnswer) {
      setBarPhase('bonus-input', {
        clearInput: true,
        promptText: '',
        placeholder
      });
    } else {
      setBarPhase('bonus-reveal-wait');
    }
    // The answer clock starts only after all choices are shown.
    startBonusTimer();
    scrollBonusIntoView();
  }

  if (partChoices.length === 0) {
    bonusChoiceList.clear();
    beginAnswering();
    return;
  }

  // Multiple-choice bonus: type the choices in order at a steady character
  // rate that ends at the same moment the old one-by-one reveal did. No choice
  // is pickable and the answer clock still starts only after all are shown.
  bonusChoiceList.set(partChoices, false, { visibleCount: 0 });
  const choiceDelayMs = (choice) => Math.max(350, Math.min(900, 250 + String(choice.text || '').length * 20));
  const totalMs = 300 + partChoices.slice(0, -1).reduce((sum, choice) => sum + choiceDelayMs(choice), 0);
  const totalChars = partChoices.reduce((sum, choice) => sum + String(choice.text || '').length, 0);
  const startAt = performance.now();
  const reduced = prefersReducedMotion();
  let shownChoices = 0;
  setBarPhase('bonus-reveal-choices');
  scrollBonusIntoView();

  function showAllChoices () {
    for (let i = 0; i < partChoices.length; i++) {
      bonusChoiceList.setChoiceChars(i, String(partChoices[i].text || '').length);
    }
    if (shownChoices < partChoices.length) {
      shownChoices = partChoices.length;
      bonusChoiceList.setVisibleCount(shownChoices);
    }
  }

  function tickChoices (now) {
    bonusChoiceRevealFrame = 0;
    if (revealToken !== bonusChoiceRevealToken || !currentBonus) return;
    const elapsed = now - startAt;
    if (reduced) {
      if (shownChoices < partChoices.length) showAllChoices();
      if (elapsed >= totalMs) beginAnswering();
      else bonusChoiceRevealFrame = window.requestAnimationFrame(tickChoices);
      return;
    }
    const due = Math.min(totalChars, Math.max(0, Math.floor((elapsed / totalMs) * totalChars)));
    let remaining = due;
    for (let i = 0; i < partChoices.length; i++) {
      const length = String(partChoices[i].text || '').length;
      const chars = Math.min(length, remaining);
      remaining -= chars;
      if (chars > 0) {
        if (i >= shownChoices) {
          for (let k = shownChoices; k <= i; k++) bonusChoiceList.setChoiceChars(k, 0);
          shownChoices = i + 1;
          bonusChoiceList.setVisibleCount(shownChoices);
        }
        bonusChoiceList.setChoiceChars(i, chars);
      }
      if (remaining <= 0) break;
    }
    if (elapsed >= totalMs) {
      showAllChoices();
      beginAnswering();
      return;
    }
    bonusChoiceRevealFrame = window.requestAnimationFrame(tickChoices);
  }

  bonusChoiceRevealFrame = window.requestAnimationFrame(tickChoices);
}

async function giveBonusAnswer (givenAnswer) {
  if (!currentBonus) return;
  bonusGivenAnswers[currentBonusPart] = givenAnswer;
  stopBonusTimer();

  setBarPhase('checking');

  const correctAnswer = currentBonus.answers[currentBonusPart];
  let result;
  try {
    result = await api.checkAnswer(correctAnswer, givenAnswer, {
      category: currentBonus.category,
      question: currentBonus.parts[currentBonusPart],
      acceptedAnswers: currentBonus.acceptedAnswers?.[currentBonusPart],
      promptAnswers: currentBonus.promptAnswers?.[currentBonusPart],
      rejectAnswers: currentBonus.rejectAnswers?.[currentBonusPart],
      gradingMode: settings.gradingMode === 'strict' ? 'strict' : 'regular'
    });
  } catch {
    showToast('Could not check bonus answer — try again.', { type: 'error' });
    showBonusPart();
    startBonusTimer();
    return;
  }

  let { directive, directedPrompt, matchedIndex } = result;
  (currentBonus.matchedAnswerIndex ??= [])[currentBonusPart] = matchedIndex;

  if (settings.gradingMode !== 'strict' && directive === 'reject' && givenAnswer.trim()) {
    const mainAnswer = stripHtml(correctAnswer).split(/[[(]/)[0].trim();
    if (stringSimilarity(mainAnswer, givenAnswer) >= 0.9) {
      directive = 'accept';
    }
  }

  if (directive === 'prompt') {
    setBarPhase('bonus-input', {
      clearInput: true,
      promptText: directedPrompt || 'Be more specific',
      placeholder: 'Refine bonus answer…'
    });
    nudgeElement(buzzMorphEl);
    startBonusTimer();
    return;
  }

  const wasCorrect = directive === 'accept';
  if (wasCorrect) {
    bonusCorrect++;
    bonusPointsPerPart[currentBonusPart] = bonusPointsFor({ correct: true, settings });
    if (scoringIsOn(settings)) {
      stats.bonusPoints += bonusPointsPerPart[currentBonusPart];
      stats.points += bonusPointsPerPart[currentBonusPart];
      updateStatDisplay();
      persistStats();
    }
    if (audio.soundEffects) audio.correct.play();
  } else {
    if (audio.soundEffects) audio.incorrect.play();
  }

  revealBonusAnswer(wasCorrect);
}

function bonusPartAnswer (answer) {
  return formatAnswerReveal(answer, currentBonus.acceptedAnswers?.[currentBonusPart],
    currentBonus.matchedAnswerIndex?.[currentBonusPart]);
}

function revealBonusAnswer (wasCorrect, { timeUp = false } = {}) {
  if (!currentBonus) return;
  if (timeUp && !bonusGivenAnswers[currentBonusPart]) bonusGivenAnswers[currentBonusPart] = '';
  stopBonusTimer();

  const answer = currentBonus.answers[currentBonusPart];
  let html = `ANSWER: <strong>${bonusPartAnswer(answer)}</strong>`;
  if (wasCorrect !== undefined) {
    bonusPartStates[currentBonusPart] = wasCorrect ? 'correct' : 'missed';
    renderBonusPartChips();
    html += timeUp
      ? ' <span class="badge bg-warning text-dark ms-1">Time</span>'
      : wasCorrect
        ? ' <span class="badge bg-success ms-1">Correct</span>'
        : ' <span class="badge bg-danger ms-1">Incorrect</span>';
  }
  stopBonusChoiceReveal();
  revealBonusAnswerHTML(html);
  setReveal(bonusAnswerRevealEl, true);
  scrollBonusIntoView();

  const manualGrade = wasCorrect === undefined;
  const isLastPart = currentBonusPart >= currentBonus.parts.length - 1;

  if (manualGrade) {
    setBarPhase('self-grade-bonus');
  } else if (isLastPart) {
    finishBonusPhase();
  } else {
    setBarPhase('bonus-next');
  }
}

function markBonusPart (wasCorrect) {
  if (!currentBonus) return;
  stopBonusTimer();
  if (wasCorrect) {
    bonusCorrect++;
    bonusPointsPerPart[currentBonusPart] = bonusPointsFor({ correct: true, settings });
    if (scoringIsOn(settings)) {
      stats.bonusPoints += bonusPointsPerPart[currentBonusPart];
      stats.points += bonusPointsPerPart[currentBonusPart];
      updateStatDisplay();
      persistStats();
    }
    if (audio.soundEffects) audio.correct.play();
  } else if (audio.soundEffects) {
    audio.incorrect.play();
  }
  bonusPartStates[currentBonusPart] = wasCorrect ? 'correct' : 'missed';
  renderBonusPartChips();

  const answer = currentBonus.answers[currentBonusPart];
  revealBonusAnswerHTML(`ANSWER: <strong>${bonusPartAnswer(answer)}</strong>` + (wasCorrect
    ? ' <span class="badge bg-success ms-1">Correct</span>'
    : ' <span class="badge bg-danger ms-1">Incorrect</span>'));

  const isLastPart = currentBonusPart >= currentBonus.parts.length - 1;
  if (isLastPart) {
    finishBonusPhase();
  } else {
    setBarPhase('bonus-next');
  }
}

function advanceBonusPart () {
  stopBonusTimer();
  currentBonusPart++;
  if (currentBonusPart >= currentBonus.parts.length) {
    finishBonusPhase();
  } else {
    showBonusPart();
  }
}

async function finishBonusPhase () {
  stopBonusTimer();
  const scoringOn = scoringIsOn(settings);
  if (scoringOn && bonusTotal > 0) {
    stats.bonusCorrect += bonusCorrect;
    stats.bonusTotal += bonusTotal;
    persistStats();
    updateStatDisplay();
  }
  logBonusHistoryEntry();
  bonusScoreEl.textContent = scoringOn
    ? `Bonus complete: ${bonusCorrect}/${bonusTotal} correct (${bonusCorrect * scoreBonus({ correct: true }).team} pts)`
    : `Bonus complete: ${bonusCorrect}/${bonusTotal} correct · practice mode`;
  setBarPhase('resolved');

  const bonusSnapshot = currentBonus;
  const pointsSnapshot = bonusPointsPerPart.slice();
  const tossup = tossups[questionNumber - 1];
  if (scoringOn && bonusSnapshot && await account.getUsername()) {
    const enrichedBonus = {
      ...bonusSnapshot,
      tossupNumber: tossup?.questionNumber || tossup?.number,
      packetNumber: tossup?.packet?.number
    };
    questionStats.recordBonus(enrichedBonus, pointsSnapshot);
  }
}

// ── Admin Controls ──────────────────────────────────────────────────────────
function clearAdminControls () {
  document.getElementById('admin-controls')?.remove();
  document.getElementById('admin-edit-btn')?.remove();
  document.getElementById('admin-cat-select')?.remove();

  const catBadge = document.getElementById('question-category');
  if (catBadge) {
    catBadge.classList.remove('admin-clickable');
    catBadge.onclick = null;
    catBadge.onkeydown = null;
    catBadge.removeAttribute('title');
    catBadge.removeAttribute('role');
    catBadge.removeAttribute('tabindex');
  }
}

function showAdminControls () {
  const currentTossup = tossups[questionNumber - 1];
  if (!currentTossup || !currentTossup._id) return;

  clearAdminControls();

  const container = document.createElement('div');
  container.id = 'admin-controls';
  container.className = 'mt-2 mb-2';
  answerRevealEl.parentNode.insertBefore(container, answerRevealEl.nextSibling);

  renderQuestionCategoryBadge(currentTossup, { adminClickable: true });
  const catBadge = document.getElementById('question-category');

  const editBtn = document.createElement('button');
  editBtn.type = 'button';
  editBtn.id = 'admin-edit-btn';
  editBtn.className = 'btn btn-sm btn-outline-secondary admin-edit-btn';
  editBtn.textContent = 'Edit';
  editBtn.addEventListener('click', () => enterEditMode(currentTossup));
  if (catBadge && catBadge.parentNode) {
    catBadge.parentNode.insertBefore(editBtn, catBadge.nextSibling);
  }
}

function openCategoryDropdown (tossup) {
  const catBadge = document.getElementById('question-category');
  if (!catBadge || document.getElementById('admin-cat-select')) return;

  const select = document.createElement('select');
  select.id = 'admin-cat-select';
  const currentCatClass = categoryClassName(tossup.category);
  select.className = `admin-category-select ${currentCatClass}`.trim();
  if (tossup.category) select.setAttribute('data-cat', tossup.category);

  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = tossup.category || 'Select category';
  placeholder.disabled = true;
  placeholder.selected = true;
  select.appendChild(placeholder);

  for (const cat of SCIENCE_BOWL_CATEGORIES) {
    const opt = document.createElement('option');
    opt.value = cat;
    opt.textContent = cat;
    opt.className = categoryClassName(cat);
    select.appendChild(opt);
  }

  catBadge.classList.add('d-none');
  catBadge.parentNode.insertBefore(select, catBadge);
  select.focus();

  const revert = () => {
    if (select.parentNode) select.remove();
    catBadge.classList.remove('d-none');
  };

  select.addEventListener('change', async function () {
    const newCategory = this.value;
    if (!newCategory) { revert(); return; }
    select.disabled = true;
    try {
      const resp = await api.updateTossup(tossup._id, { category: newCategory });
      if (resp.ok) {
        tossup.category = newCategory;
        revert();
        renderQuestionCategoryBadge(tossup, { adminClickable: true });
        showAdminToast('Category saved: ' + newCategory);
        return;
      }
      showToast('Failed to update category (status ' + resp.status + ').', { type: 'error' });
    } catch (e) {
      showToast('Failed to update category: ' + e.message, { type: 'error' });
    }
    revert();
  });

  select.addEventListener('blur', () => setTimeout(revert, 150));
}

function enterEditMode (tossup) {
  const container = document.getElementById('admin-controls');
  if (!container || container.querySelector('.admin-edit-area')) return;

  const editBtn = document.getElementById('admin-edit-btn');
  if (editBtn) editBtn.classList.add('d-none');

  const editArea = document.createElement('div');
  editArea.className = 'admin-edit-area mt-2';

  const qLabel = document.createElement('label');
  qLabel.textContent = 'Question:';
  const qTextarea = document.createElement('textarea');
  qTextarea.className = 'form-control';
  qTextarea.id = 'admin-edit-question';
  qTextarea.value = tossup.question;
  qTextarea.rows = 4;

  const aLabel = document.createElement('label');
  aLabel.textContent = 'Answer:';
  const aTextarea = document.createElement('textarea');
  aTextarea.className = 'form-control';
  aTextarea.id = 'admin-edit-answer';
  aTextarea.value = tossup.answer;
  aTextarea.rows = 2;

  const btnGroup = document.createElement('div');
  btnGroup.className = 'mt-2 d-flex gap-2';

  const exitEdit = () => {
    editArea.remove();
    const btn = document.getElementById('admin-edit-btn');
    if (btn) btn.classList.remove('d-none');
  };

  const saveBtn = document.createElement('button');
  saveBtn.className = 'btn btn-sm btn-success';
  saveBtn.textContent = 'Save';
  saveBtn.addEventListener('click', async function () {
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving...';

    const newQuestion = qTextarea.value;
    const newAnswer = aTextarea.value;
    const newQuestionSanitized = newQuestion.replace(/<[^>]*>/g, '');
    const newAnswerSanitized = newAnswer.replace(/<[^>]*>/g, '');

    try {
      const resp = await api.updateTossup(tossup._id, {
        question: newQuestion,
        question_sanitized: newQuestionSanitized,
        answer: newAnswer,
        answer_sanitized: newAnswerSanitized
      });

      if (resp.ok) {
        tossup.question = newQuestion;
        tossup.question_sanitized = newQuestionSanitized;
        tossup.answer = newAnswer;
        tossup.answer_sanitized = newAnswerSanitized;

        currentTossupDisplay = tossupPresentation(tossup);
        tossupChoiceList.set(currentTossupDisplay.choices, isTossupChoicePickable());
        const buzzChip = '<span class="sp-buzzpoint" title="Buzzpoint">#</span>';
        questionEl.innerHTML = buzzpointIndex >= 0
          ? insertTokensIntoHTML(currentTossupDisplay.stem, currentTossupDisplay.stemText, [[buzzpointIndex]], [` ${buzzChip} `])
          : currentTossupDisplay.stem;
        answerEl.innerHTML = 'ANSWER: ' + formatAnswerReveal(tossup.answer, tossup.acceptedAnswers, tossup.matchedAnswerIndex);

        exitEdit();
        showAdminToast('Question saved');
      } else {
        showToast('Failed to save changes (status ' + resp.status + ').', { type: 'error' });
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save';
      }
    } catch (e) {
      showToast('Failed to save changes: ' + e.message, { type: 'error' });
      saveBtn.disabled = false;
      saveBtn.textContent = 'Save';
    }
  });

  const cancelBtn = document.createElement('button');
  cancelBtn.className = 'btn btn-sm btn-outline-secondary';
  cancelBtn.textContent = 'Cancel';
  cancelBtn.addEventListener('click', exitEdit);

  btnGroup.append(saveBtn, cancelBtn);
  editArea.append(qLabel, qTextarea, aLabel, aTextarea, btnGroup);
  container.appendChild(editArea);
}

// ── Score & Statline ────────────────────────────────────────────────────────
function persistStats () {
  if (!scoringIsOn(settings)) return;
  try {
    window.sessionStorage.setItem('tossup-stats', JSON.stringify(stats));
  } catch { /* keep playing without storage */ }
}

// Science Bowl scoring: +4 for a correct toss-up, +10 for a correct bonus.
// A wrong interrupt gives +4 to the other team; a wrong answer after the
// question is fully read scores nothing. Bonuses never pass to the other team.
function updateScore (isCorrect, { interrupted = false } = {}) {
  const result = playerTossupAward({ isCorrect, interrupted, settings });

  const characterCount = tossupTextSplit.join(' ').length;
  const celerity = tossupText.length ? characterCount / tossupText.length : 0;

  previous.celerity = celerity;
  previous.isCorrect = isCorrect;
  previous.interrupted = interrupted;
  previous.penalty = result.penalty;

  // Practice mode: keep the reader flow but change no scores and save nothing.
  if (!scoringIsOn(settings)) return 0;

  if (isCorrect) {
    stats.tens += 1;
    stats.totalCorrectCelerity += celerity;
  } else {
    stats.dead += 1;
  }
  if (result.team) {
    stats.tossupPoints += result.team;
    stats.points += result.team;
  }
  if (result.opponent) {
    stats.opponentTossupPoints += result.opponent;
    stats.opponentPoints += result.opponent;
  }

  updateStatDisplay();
  persistStats();
  return result.team;
}

function teamNameInput (side) {
  return document.getElementById(side === 'a' ? 'team-name-a' : 'team-name-b');
}

function teamDisplayName (side) {
  const value = teamNameInput(side)?.value.trim();
  return value || DEFAULT_TEAM_NAMES[side];
}

function syncTeamNameInputs () {
  for (const side of ['a', 'b']) {
    const input = teamNameInput(side);
    if (input) input.value = teamNames[side];
  }
}

function updateStatDisplay () {
  if (!scoringIsOn(settings)) return;
  const { tens, dead, bonusCorrect, bonusTotal } = stats;
  const numTossups = tens + dead;
  const includePlural = (numTossups === 1) ? '' : 's';
  const totals = scoreboardTotals(stats);
  const { team, opponent } = totals;
  const setScore = (id, value) => {
    const el = document.getElementById(id);
    if (el) el.textContent = String(value);
  };
  setScore('score-a-tossup', team.tossup);
  setScore('score-a-bonus', team.bonus);
  setScore('score-a-total', team.total);
  setScore('score-b-tossup', opponent.tossup);
  setScore('score-b-bonus', opponent.bonus);
  setScore('score-b-total', opponent.total);
  const scoreboard = document.getElementById('scoreboard');
  if (scoreboard) {
    scoreboard.setAttribute('aria-label', opponentIsOn(settings)
      ? `Match scoreboard: ${teamDisplayName('a')} ${team.total}, ${teamDisplayName('b')} ${opponent.total}`
      : `Scoreboard: ${teamDisplayName('a')} ${team.total}`);
  }
  const statlineEl = document.getElementById('statline');
  if (statlineEl) {
    statlineEl.textContent = `${tens}/${numTossups} toss-up${includePlural} · ${bonusCorrect}/${bonusTotal} bonuses`;
  }
  for (const side of ['a', 'b']) {
    const name = teamDisplayName(side);
    const nameEl = document.getElementById(`award-name-${side}`);
    if (nameEl) nameEl.textContent = name;
    const dataSide = side === 'a' ? 'team' : 'opponent';
    for (const [kind, points] of [['tossup', 4], ['bonus', 10]]) {
      const btn = document.querySelector(`.sb-award[data-award-side="${dataSide}"][data-award-kind="${kind}"]`);
      if (!btn) continue;
      const what = kind === 'tossup' ? 'a toss-up' : 'a bonus';
      btn.setAttribute('aria-label', `Award ${name} ${what}, plus ${points} points`);
    }
  }
  const undoBtn = document.getElementById('score-undo');
  if (undoBtn) undoBtn.disabled = awardHistory.length === 0;
  const clearBtn = document.getElementById('clear-stats');
  if (clearBtn) {
    const anyScore = team.tossup || team.bonus || opponent.tossup || opponent.bonus;
    clearBtn.disabled = (numTossups === 0 && bonusTotal === 0 && !anyScore && awardHistory.length === 0);
  }
}

// Scorekeeper buttons: award a toss-up (+4) or bonus (+10) to either team by
// hand. They change only the scoreboard, not the reader's accuracy counters.
function manualAward (side, kind) {
  if (!scoringIsOn(settings)) return;
  if (!opponentIsOn(settings) && side === 'opponent') return;
  const delta = awardDelta(side, kind);
  if (!delta) return;
  Object.assign(stats, awardScore(stats, side, kind));
  stats.points = stats.tossupPoints + stats.bonusPoints;
  stats.opponentPoints = stats.opponentTossupPoints + stats.opponentBonusPoints;
  awardHistory.push({ side, kind, ...delta });
  updateStatDisplay();
  persistStats();
}

function undoAward () {
  if (!scoringIsOn(settings)) return;
  const last = awardHistory.pop();
  if (!last) return;
  stats[last.field] = Math.max(0, (Number(stats[last.field]) || 0) - last.value);
  stats.points = stats.tossupPoints + stats.bonusPoints;
  stats.opponentPoints = stats.opponentTossupPoints + stats.opponentBonusPoints;
  updateStatDisplay();
  persistStats();
}

syncTeamNameInputs();
for (const side of ['a', 'b']) {
  const input = teamNameInput(side);
  if (!input) continue;
  input.addEventListener('input', () => {
    const value = input.value.trim().slice(0, 24);
    teamNames[side] = value || DEFAULT_TEAM_NAMES[side];
    try {
      window.localStorage.setItem(TEAM_NAMES_KEY, JSON.stringify(teamNames));
    } catch { /* keep the scoreboard working without storage */ }
    updateStatDisplay();
  });
  input.addEventListener('blur', () => {
    input.value = teamDisplayName(side);
  });
}
updateStatDisplay();

for (const btn of document.querySelectorAll('.sb-award[data-award-side]')) {
  btn.addEventListener('click', () => {
    btn.blur();
    manualAward(btn.dataset.awardSide, btn.dataset.awardKind);
  });
}
document.getElementById('score-undo')?.addEventListener('click', (event) => {
  event.currentTarget.blur();
  undoAward();
});

// ── Event Listeners ─────────────────────────────────────────────────────────
buzzBtn.addEventListener('click', () => {
  buzzBtn.blur();
  switch (barPhase) {
    case 'idle':
      startSession();
      break;
    case 'reading':
      if (!paused) buzz();
      break;
    case 'self-grade-await':
      stopTossupTimer();
      currentlyBuzzing = false;
      revealQuestion({ verdict: '', recordNow: false, awaitSelfGrade: true });
      break;
    case 'bonus-reveal-wait':
      revealBonusAnswer(undefined);
      break;
    case 'bonus-next':
      advanceBonusPart();
      break;
    case 'resolved':
      next();
      break;
  }
});

pauseBtn.addEventListener('click', () => {
  pauseBtn.blur();
  pause();
});

secondaryBtn.addEventListener('click', () => {
  secondaryBtn.blur();
  if (barPhase === 'reading') {
    next();
  } else if (barPhase === 'bonus-input') {
    answerInput.blur();
    revealBonusAnswer(undefined);
  }
});

answerForm.addEventListener('submit', (event) => {
  event.preventDefault();
  event.stopPropagation();
  const given = answerInput.value;
  if (barPhase === 'answering') {
    giveAnswer(given);
  } else if (barPhase === 'bonus-input') {
    giveBonusAnswer(given);
  }
});

gradeYesBtn.addEventListener('click', () => {
  gradeYesBtn.blur();
  if (barPhase === 'self-grade-tossup') finishSelfGradedTossup(true);
  else if (barPhase === 'self-grade-bonus') markBonusPart(true);
});

gradeNoBtn.addEventListener('click', () => {
  gradeNoBtn.blur();
  if (barPhase === 'self-grade-tossup') finishSelfGradedTossup(false);
  else if (barPhase === 'self-grade-bonus') markBonusPart(false);
});

actionStarBtn.addEventListener('click', () => {
  actionStarBtn.blur();
  toggleCurrentStar();
});

actionCopyIdBtn.addEventListener('click', () => {
  actionCopyIdBtn.blur();
  const id = tossups[questionNumber - 1]?._id ?? '';
  if (!id) return;
  navigator.clipboard.writeText(id).then(() => {
    showToast('Question ID copied.', { type: 'info' });
  }).catch(() => {});
});

setApplyNowBtn?.addEventListener('click', () => {
  if (setChangedNoteEl) setChangedNoteEl.hidden = true;
  next();
});

// Category checkboxes (synced by sidebar chips)
document.querySelectorAll('#categories input').forEach(input => {
  input.addEventListener('click', function () {
    this.blur();
    categoryManager.updateCategory(input.dataset.category);
    categoryManager.loadCategoryModal();
    persistCategoryQuery();
  });
});

document.getElementById('category-modal').addEventListener('hidden.bs.modal', () => {
  loadRandomTossups(query).catch(() => {});
  window.localStorage.setItem('singleplayer-tossup-query', JSON.stringify(query));
});

document.getElementById('clear-stats').addEventListener('click', function () {
  this.blur();
  clearStats();
});

document.getElementById('reading-speed').addEventListener('input', function () {
  settings.readingSpeed = Number(this.value);
  document.getElementById('reading-speed-display').textContent = this.value;
  saveReaderSettings();
});

document.getElementById('report-current-question').addEventListener('click', function (event) {
  event.preventDefault();
  this.blur();
  const tossup = tossups[questionNumber - 1];
  document.getElementById('report-question-id').value = tossup?._id || '';
  bootstrap.Modal.getOrCreateInstance(document.getElementById('report-question-modal')).show();
});

document.getElementById('report-question-submit').addEventListener('click', async function () {
  const reasons = Array.from(document.querySelectorAll('#report-question-modal .report-question-reason:checked')).map(input => input.value);
  if (reasons.length === 0) {
    showToast('Please select at least one issue.', { type: 'error' });
    return;
  }
  try {
    await api.reportQuestion(
      document.getElementById('report-question-id').value,
      reasons,
      document.getElementById('report-question-description').value
    );
    bootstrap.Modal.getOrCreateInstance(document.getElementById('report-question-modal')).hide();
    showToast('Report sent. Thank you — it will be reviewed.', { type: 'success' });
  } catch (error) {
    showToast(error?.message || 'Could not send the report — try again.', { type: 'error' });
  }
});

document.getElementById('report-question-modal').addEventListener('hidden.bs.modal', function () {
  document.querySelectorAll('#report-question-modal .report-question-reason').forEach(input => { input.checked = false; });
  document.getElementById('report-question-description').value = '';
});

document.getElementById('toggle-show-history').addEventListener('click', function (event) {
  if (event.detail) this.blur();
  settings.showHistory = this.checked;
  document.getElementById('room-history').classList.toggle('d-none', !this.checked);
  saveReaderSettings();
});

document.getElementById('type-to-answer').addEventListener('click', function (event) {
  if (event.detail) this.blur();
  settings.typeToAnswer = this.checked;
  document.getElementById('toggle-rebuzz').disabled = !this.checked;
  saveReaderSettings();
});

document.getElementById('toggle-rebuzz').addEventListener('click', function (event) {
  if (event.detail) this.blur();
  settings.rebuzz = this.checked;
  saveReaderSettings();
});

document.getElementById('toggle-tossup-timer').addEventListener('click', function (event) {
  if (event.detail) this.blur();
  settings.tossupTimer = this.checked;
  if (!this.checked) stopTossupTimer();
  saveReaderSettings();
});

document.getElementById('toggle-read-boni').addEventListener('click', function (event) {
  if (event.detail) this.blur();
  settings.readBoni = this.checked;
  saveReaderSettings();
});

document.getElementById('toggle-boni-on-drop').addEventListener('click', function (event) {
  if (event.detail) this.blur();
  settings.boniOnDrop = this.checked;
  saveReaderSettings();
});

opponentToggle?.addEventListener('click', function (event) {
  // Keyboard activation keeps focus so Space can toggle again.
  if (event.detail) this.blur();
  settings.opponentEnabled = this.checked;
  if (!this.checked) {
    // Stop any planned opponent activity on the current toss-up at once.
    aiPlan = null;
    aiAttempted = true;
  } else if (barPhase === 'reading' && !tossupRevealed && !aiAttempted) {
    const t = tossups[questionNumber - 1];
    aiPlan = t ? createAiPlan(t, settings.opponentLevel) : null;
  }
  saveReaderSettings();
  applyPlayOptionsUI();
});

opponentLevelInput?.addEventListener('change', function () {
  settings.opponentLevel = normalizeAiLevel(this.value);
  this.value = settings.opponentLevel;
  saveReaderSettings();
  applyPlayOptionsUI();
});

scoringToggle?.addEventListener('click', function (event) {
  if (event.detail) this.blur();
  settings.scoring = this.checked;
  saveReaderSettings();
  applyPlayOptionsUI();
  if (this.checked) persistStats();
});

let shortcutCharGuard = null;

function suppressShortcutCharLeak (char) {
  const ch = String(char || '').toLowerCase();
  if (!ch || ch.length !== 1) return;
  shortcutCharGuard = ch;
  window.setTimeout(() => {
    if (shortcutCharGuard === ch) shortcutCharGuard = null;
  }, 80);
  window.requestAnimationFrame(() => {
    if (barPhase === 'bonus-input' || barPhase === 'answering') {
      if (answerInput.value.toLowerCase() === ch) answerInput.value = '';
    }
  });
}

answerInput.addEventListener('beforeinput', (event) => {
  if (shortcutCharGuard && event.data && event.data.toLowerCase() === shortcutCharGuard && answerInput.value === '') {
    event.preventDefault();
    shortcutCharGuard = null;
  }
});

answerInput.addEventListener('input', (event) => {
  if (shortcutCharGuard && answerInput.value.toLowerCase() === shortcutCharGuard) {
    answerInput.value = '';
    shortcutCharGuard = null;
  }
});

// ── Keyboard Shortcuts ──────────────────────────────────────────────────────
document.addEventListener('keydown', (event) => {
  if (document.querySelector('.modal.show')) return;

  // Escape inside bonus-input reveals the bonus answer for self-grading
  if (event.key === 'Escape' && document.activeElement === answerInput && barPhase === 'bonus-input') {
    event.preventDefault();
    answerInput.blur();
    revealBonusAnswer(undefined);
    return;
  }

  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
  // Let Space/Enter activate a focused button or link normally (for example the
  // set picker trigger after closing the dialog) instead of also running a shortcut.
  if ((event.key === ' ' || event.key === 'Enter') && ['BUTTON', 'A', 'SUMMARY'].includes(document.activeElement?.tagName)) return;
  if (event.ctrlKey || event.metaKey || event.altKey) return;

  const key = event.key.toLowerCase();

  if (event.key === ' ') {
    if (barPhase === 'reading' || barPhase === 'self-grade-await' || barPhase === 'bonus-reveal-wait') {
      event.preventDefault();
      buzzBtn.click();
    }
    return;
  }

  if (event.key === 'Enter') {
    // Enter on a focused sidebar button presses that button.
    if (document.activeElement?.closest('#options')) return;
    if (barPhase === 'resolved' || barPhase === 'bonus-next' || barPhase === 'idle') {
      event.preventDefault();
      buzzBtn.click();
    }
    return;
  }

  switch (key) {
    case 's':
      if (barPhase === 'idle' || barPhase === 'resolved' || barPhase === 'bonus-next') {
        event.preventDefault();
        event.stopPropagation();
        if (barPhase === 'bonus-next') {
          pendingDeferFocus = true;
          suppressShortcutCharLeak(key);
        }
        buzzBtn.click();
      } else if (barPhase === 'reading') {
        event.preventDefault();
        secondaryBtn.click();
      }
      break;
    case 'n':
      if (barPhase === 'reading') {
        event.preventDefault();
        secondaryBtn.click();
      } else if (barPhase === 'resolved' || barPhase === 'bonus-next' || barPhase === 'idle') {
        event.preventDefault();
        event.stopPropagation();
        if (barPhase === 'bonus-next') {
          pendingDeferFocus = true;
          suppressShortcutCharLeak(key);
        }
        buzzBtn.click();
      } else if (barPhase === 'bonus-reveal-wait') {
        event.preventDefault();
        revealBonusAnswer(undefined);
      }
      break;
    case 'p':
      if (barPhase === 'reading') {
        event.preventDefault();
        pause();
      }
      break;
    case 'r':
      if (barPhase === 'bonus-reveal-wait' || barPhase === 'bonus-input') {
        event.preventDefault();
        revealBonusAnswer(undefined);
      }
      break;
    case '1':
    case 'g':
      if (barPhase === 'self-grade-tossup' || barPhase === 'self-grade-bonus') {
        event.preventDefault();
        gradeYesBtn.click();
      }
      break;
    case '2':
    case 'x':
      if (barPhase === 'self-grade-tossup' || barPhase === 'self-grade-bonus') {
        event.preventDefault();
        gradeNoBtn.click();
      }
      break;
    case 'o':
      event.preventDefault();
      toggleOptions();
      break;
    case 't':
      event.preventDefault();
      toggleCurrentStar();
      break;
    case 'k':
      event.preventDefault();
      document.getElementsByClassName('card-header-clickable')[0]?.click();
      break;
    case 'y': {
      event.preventDefault();
      const id = tossups[questionNumber - 1]?._id ?? '';
      if (id) {
        navigator.clipboard.writeText(id).then(() => {
          showToast('Question ID copied.', { type: 'info' });
        }).catch(() => {});
      }
      break;
    }
  }
});

// ── Guest Sign-In & Unified Set Picker Init ─────────────────────────────────
function promptGuestSignIn (names) {
  document.getElementById('guest-modal-text').textContent = names
    ? `${names.length === 1 ? names[0] : `These ${names.length} sets`} and every other set need a free account. Without one you can keep playing the ${GUEST_LIMIT} sample questions.`
    : `You've played all ${GUEST_LIMIT} sample questions. Make a free account to keep going with every set in the library.`;
  const setModalEl = document.getElementById('set-modal');
  const guestModal = window.bootstrap.Modal.getOrCreateInstance(document.getElementById('guest-modal'));
  if (setModalEl.classList.contains('show')) {
    setModalEl.addEventListener('hidden.bs.modal', () => guestModal.show(), { once: true });
    window.bootstrap.Modal.getOrCreateInstance(setModalEl).hide();
  } else {
    guestModal.show();
  }
}

async function applySetNames (setNames) {
  query.setNames = [...new Set((setNames || []).map(s => String(s || '').trim()).filter(Boolean))];
  query.setName = query.setNames.length === 1 ? query.setNames[0] : '';
  query.packetNumbers = [];
  if (query.setName) {
    await loadAvailablePacketNumbers(query.setName);
  } else {
    availablePacketNumbers = [];
    maxPacketNumber = 0;
  }
  randomTossups = [];
  window.localStorage.setItem('singleplayer-tossup-query', JSON.stringify(query));

  if (started) {
    setSelectionDirty = true;
    if (setChangedNoteEl) setChangedNoteEl.hidden = false;
  }
}

function applyPacketSelection (numbers) {
  query.packetNumbers = (numbers || []).slice();
  window.localStorage.setItem('singleplayer-tossup-query', JSON.stringify(query));
  if (started) {
    setSelectionDirty = true;
    if (setChangedNoteEl) setChangedNoteEl.hidden = false;
  }
}

categoryManager.loadCategoryModal();

initSetSelector({
  sets: api.getSetList(),
  isNew: api.isSetNew,
  addedAt: api.setAddedAt,
  isPrivate: api.isSetPrivate,
  isLocked: () => isGuest,
  showRoundsFilter: true,
  rounds: api.getRounds(),
  levels: api.getLevels(),
  levelOf: (name) => api.setLevel(name),
  state: {
    setName: query.setName || '',
    setNames: selectedSetNames(),
    packetNumbers: query.packetNumbers || [],
    rounds: query.rounds || [],
    difficulties: query.difficulties || [],
    minYear: query.minYear,
    maxYear: query.maxYear
  },
  fetchPackets: fetchPacketsForSet,
  on: {
    onSetNamesChange: async (setNames) => {
      await applySetNames(setNames);
    },
    onLockedSet: (names) => {
      promptGuestSignIn(names);
    },
    onPacketsChange: (numbers) => {
      applyPacketSelection(numbers);
    },
    onRoundsChange: (rounds) => {
      query.rounds = (rounds || []).slice();
      categoryManager.import(query.categories, query.subcategories, query.alternateSubcategories, query.rounds);
      persistCategoryQuery();
    },
    onDifficultiesChange: (difficulties) => {
      query.difficulties = difficulties;
      loadRandomTossups(query).catch(() => {});
      window.localStorage.setItem('singleplayer-tossup-query', JSON.stringify(query));
    },
    onYearRangeChange: (minYear, maxYear) => {
      query.minYear = minYear;
      query.maxYear = maxYear;
      loadRandomTossups(query).catch(() => {});
      window.localStorage.setItem('singleplayer-tossup-query', JSON.stringify(query));
    }
  }
});

setBarPhase('idle');
