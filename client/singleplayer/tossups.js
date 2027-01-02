import account from '../accounts.js';
import questionStats from '../auth/question-stats.js';
import star from '../auth/star.js';
import api from '../api/index.js';
import audio from '../audio/index.js';
import { createTossupCard } from '../utilities/index.js';
import CategoryManager from '../utilities/category-manager.js';
import { insertTokensIntoHTML } from '../utilities/insert-tokens-into-html.js';
import { roundLabel, roundPageUrl } from '../utilities/rounds.js';
import { initSetSelector } from '../utilities/set-selector.js';
import { formatAnswerline, formatAnswerList } from '../utilities/strings.js';
import {
  SpeechController,
  SpeechRecognizer,
  speechSupported,
  recognitionSupported,
  formatAnswerForSpeech,
  buildBonusSpeech,
  SPEECH_PREVIEW_TEXT,
  SPEECH_UNSUPPORTED_MESSAGE,
  RECOGNITION_UNSUPPORTED_MESSAGE
} from '../utilities/speech.js';
import { mountVoiceControls } from '../utilities/voice-controls.js';
import {
  flipLayout,
  nudgeElement,
  setReveal,
  renderLoading,
  clearLoadingTimer,
  renderLoadError,
  showToast
} from '../utilities/motion.js';

const CERTAMEN_CATEGORIES = ['Mythology', 'Roman History', 'Latin Literature', 'Language', 'Culture'];
let userIsAdmin = false;

function categoryClassName (category) {
  return category ? `cat-${category.toLowerCase().replace(/\s+/g, '-')}` : '';
}

function categoryLabel (tossup, category = tossup?.category) {
  return tossup?.subcategory ? `${category} · ${tossup.subcategory}` : category;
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

const setChangedNoteEl = document.getElementById('set-changed-note');
const setApplyNowBtn = document.getElementById('set-apply-now');

// ── Gameplay State ──────────────────────────────────────────────────────────
let buzzpointIndex = -1;
let currentlyBuzzing = false;
let started = false;
let useSetMode = false;
let setSelectionDirty = false;
let maxPacketNumber = 24;
let paused = false;

// Mods for the tossup being read (boosts in lib/pp-mods.js). The switches are
// read when it starts, so changing one midway can't earn a boost.
const DOUBLE_TIME_SPEED = 70;
const activeMods = { highlight: false, quickAnswer: false };
let slowestSpeed = 100; // lowest slider position while it was being read
let pausedThisTossup = false;
// Highlight shows each word for as long as it takes to read out, but at least
// this long, so short words can be seen at high speeds.
const MIN_WORD_MS = 120;
let highlightedWord = null;
let questionNumber = 0; // 1-indexed within current packet
let randomTossups = [];
let randomTossupsRequestId = 0;
let timeoutID = -1;
let readGeneration = 0;
let typing = null;
let nextInFlight = false;
let tossupRevealed = false;
let currentStarred = false;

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

const TOSSUP_ANSWER_TIMER_TENTHS = 50; // 5.0 seconds on buzz
const QUICK_ANSWER_TENTHS = 30; // 3.0 seconds with the Quick Answer mod
let tossupTimerInterval = null;
let tossupTimerTenths = 0;
let tossupTimerMax = TOSSUP_ANSWER_TIMER_TENTHS;
let bonusScrollTimer = null;

// Bonus state
let currentBonus = null;
let currentBonusPart = 0;
let bonusCorrect = 0;
let bonusTotal = 0;
let bonusPointsPerPart = [];
let bonusPartStates = []; // 'upcoming' | 'active' | 'correct' | 'missed'

const previous = {
  isCorrect: true,
  endOfQuestion: false,
  celerity: 0,
  givenAnswer: '',
  recorded: false
};

const stats = (() => {
  const cached = window.sessionStorage.getItem('tossup-stats');
  const base = { tens: 0, dead: 0, points: 0, totalCorrectCelerity: 0 };
  if (!cached) return base;
  try {
    const parsed = JSON.parse(cached);
    return {
      tens: (parsed.tens ?? 0) + (parsed.powers ?? 0),
      dead: parsed.dead ?? 0,
      points: parsed.points ?? 0,
      totalCorrectCelerity: parsed.totalCorrectCelerity ?? 0
    };
  } catch {
    return base;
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
  standardOnly: false,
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
    tossupTimer: false,
    readingSpeed: 50,
    rebuzz: false,
    selectBySetName: false,
    showHistory: true,
    typeToAnswer: true,
    readBoni: true,
    boniOnDrop: false,
    hideOptions: false,
    modHighlight: false,
    modQuickAnswer: false,
    voiceMode: false,
    readAnswerAloud: true,
    voiceURI: '',
    voiceRate: 1,
    voicePitch: 1,
    voiceInput: false
  };
  try {
    const saved = window.localStorage.getItem('singleplayer-tossup-settings');
    if (!saved) return base;
    const parsed = { ...base, ...JSON.parse(saved) };
    if ('njclMode' in parsed) delete parsed.njclMode;
    return parsed;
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
document.getElementById('toggle-mod-highlight').checked = Boolean(settings.modHighlight);
document.getElementById('toggle-mod-quick-answer').checked = Boolean(settings.modQuickAnswer);
showDoubleTimeNote();
document.getElementById('toggle-rebuzz').disabled = !settings.typeToAnswer;
document.getElementById('toggle-read-boni').checked = Boolean(settings.readBoni);
document.getElementById('toggle-boni-on-drop').checked = Boolean(settings.boniOnDrop);
document.getElementById('toggle-standard-only').checked = Boolean(query.standardOnly);
const speechAvailable = speechSupported();
const recognitionAvailable = recognitionSupported();
const voiceModeToggle = document.getElementById('toggle-voice-mode');
const readAnswerToggle = document.getElementById('toggle-read-answer-aloud');
const voiceInputToggle = document.getElementById('toggle-voice-input');
voiceModeToggle.checked = speechAvailable && Boolean(settings.voiceMode);
voiceModeToggle.disabled = !speechAvailable;
readAnswerToggle.checked = settings.readAnswerAloud !== false;
readAnswerToggle.disabled = !speechAvailable;
voiceInputToggle.checked = recognitionAvailable && Boolean(settings.voiceInput);
voiceInputToggle.disabled = !recognitionAvailable;

// ── Voice Reader ────────────────────────────────────────────────────────────
// Speaks questions and answers through the browser's Web Speech API. Text
// streaming keeps running alongside it, so the page stays readable and
// usable when speech is unavailable.
let pageLeaving = false;
const speech = new SpeechController({
  settings: () => settings,
  onStateChange: ({ speaking, reason }) => {
    if (speaking) {
      // Never listen while the reader is talking, including a Repeat.
      recognizer.stop();
      return;
    }
    // Only a natural finish means it is time to answer. Stop, Pause and the
    // page-leave handlers must not open the microphone behind the reader.
    if (reason !== 'finished') return;
    // When the reader finishes a bonus part, start listening for the answer
    // then, so the microphone does not pick up the reader's own voice. The
    // short delay lets a new speak() call start before the mic opens.
    window.setTimeout(() => {
      if (!speech.speaking && !pageLeaving) startVoiceAnswer();
    }, 0);
  }
});
const recognizer = new SpeechRecognizer({
  onResult: (transcript, isFinal) => {
    if (barPhase !== 'answering' && barPhase !== 'bonus-input') return;
    answerInput.value = transcript;
    if (!isFinal) return;
    if (barPhase === 'answering') giveAnswer(transcript);
    else if (barPhase === 'bonus-input') giveBonusAnswer(transcript);
  }
});

function voiceModeOn () {
  return Boolean(settings.voiceMode) && speech.supported;
}

function startVoiceAnswer () {
  if (pageLeaving) return;
  if (!settings.voiceInput || !recognizer.supported) return;
  if (barPhase !== 'answering' && barPhase !== 'bonus-input') return;
  if (barPhase === 'answering' && tossupRevealed) return;
  if (speech.speaking) return;
  recognizer.start();
}

function repeatReading () {
  if (!voiceModeOn()) return;
  if (barPhase === 'reading' && !currentlyBuzzing) {
    // Restart the text stream and the voice together from the top.
    paused = false;
    tossupTextSplit = tossupText.split(' ').filter(word => word !== '');
    tossupTotalWords = tossupTextSplit.length;
    updateCelerity();
    typing = null;
    questionEl.innerHTML = '';
    setBarPhase('reading');
    readQuestion();
    speech.speakTossup(tossupText);
  } else if (currentBonus && ['bonus-input', 'bonus-reveal-wait', 'self-grade-bonus'].includes(barPhase)) {
    recognizer.stop();
    const spoken = buildBonusSpeech(currentBonus, currentBonusPart);
    if (spoken) speech.speak(spoken);
  }
}

function speakCorrectBonusAnswer (answer) {
  if (!voiceModeOn() || !settings.readAnswerAloud) return;
  const spoken = formatAnswerForSpeech(answer);
  if (spoken) speech.speak(`Answer: ${spoken}`);
}

mountVoiceControls(document.getElementById('voice-controls'), {
  showActions: true,
  onRepeat: () => repeatReading(),
  onStop: () => speech.stop(),
  onPreview: () => {
    if (speech.busy) {
      showToast('Press Stop before you test a voice.', { type: 'info' });
      return;
    }
    speech.speakTossup(SPEECH_PREVIEW_TEXT);
  },
  onSet: (key, value) => { settings[key] = value; }
});

// Sync editorial toggle-row visual states after programmatic hydration
document.querySelectorAll('.toggle-row input[type="checkbox"]').forEach(cb => {
  const row = cb.closest('.toggle-row');
  if (row) row.setAttribute('data-on', cb.checked ? 'true' : 'false');
});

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

toggleOptionsBtn.addEventListener('click', () => {
  toggleOptionsBtn.blur();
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

if (query.setName) {
  api.getNumPackets(query.setName).then(numPackets => {
    maxPacketNumber = numPackets;
  }).catch(() => {});
}

async function fetchPacketsForSet (setName) {
  if (!setName) return [];
  let packets = await api.getPacketList(setName);
  if (!packets || packets.length === 0) {
    const numPackets = await api.getNumPackets(setName);
    packets = [];
    for (let i = 1; i <= numPackets; i++) {
      packets.push({ name: `Packet ${i}`, number: i });
    }
  }
  return packets;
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
  if (nextPhase !== 'answering' && nextPhase !== 'bonus-input') recognizer.stop();
  const targets = [buzzMorphEl, pauseBtn, secondaryBtn];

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
        showPause = !pausingIsOff();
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
        primaryLabel = 'Next Tossup';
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

// ── Celerity & Header ───────────────────────────────────────────────────────
function setTossupText (text) {
  tossupText = text || '';
  tossupTextSplit = tossupText.split(' ').filter(word => word !== '');
  tossupTotalWords = tossupTextSplit.length;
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

const DIFFICULTY_LABELS = {
  1: 'Novice',
  2: 'Novice',
  3: 'Novice',
  4: 'Intermediate',
  5: 'Intermediate',
  6: 'Intermediate',
  7: 'Advanced',
  8: 'Advanced',
  9: 'Advanced',
  10: 'Advanced'
};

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

  if (lvlBadge) {
    const diff = tossup?.set?.difficulty ?? tossup?.difficulty;
    const label = DIFFICULTY_LABELS[diff] || (typeof diff === 'string' ? diff : null);
    if (label) {
      lvlBadge.textContent = label;
      lvlBadge.classList.remove('d-none');
    } else {
      lvlBadge.classList.add('d-none');
    }
  }
}

updateStatDisplay();

// ── Timers (buzz-only 5.0s countdown) ───────────────────────────────────────
function updateTossupTimerDisplay (time) {
  const clamped = Math.max(0, time);
  const seconds = Math.floor(clamped / 10);
  const tenths = clamped % 10;
  document.querySelector('#tossup-timer .face').innerText = seconds;
  document.querySelector('#tossup-timer .fraction').innerText = '.' + tenths;
  setTimerHairline(clamped / Math.max(1, tossupTimerMax), { active: true });
}

function stopTossupTimer () {
  clearInterval(tossupTimerInterval);
  tossupTimerInterval = null;
  tossupTimerTenths = 0;
  const timerEl = document.getElementById('tossup-timer');
  timerEl.classList.add('d-none');
  timerEl.classList.remove('timer-green', 'timer-yellow', 'timer-red');
  setTimerHairline(0, { active: false });
}

function pauseTossupTimer () {
  clearInterval(tossupTimerInterval);
  tossupTimerInterval = null;
}

const answerTimerOn = () => settings.tossupTimer || activeMods.quickAnswer;
const answerTimerLength = () => activeMods.quickAnswer ? QUICK_ANSWER_TENTHS : TOSSUP_ANSWER_TIMER_TENTHS;

function runTossupTimerInterval () {
  if (!answerTimerOn()) return;
  const timerEl = document.getElementById('tossup-timer');
  timerEl.classList.remove('d-none');
  tossupTimerMax = answerTimerLength();
  updateTossupTimerDisplay(tossupTimerTenths);

  const syncColor = () => {
    timerEl.classList.remove('timer-green', 'timer-yellow', 'timer-red');
    if (tossupTimerTenths > tossupTimerMax * 0.5) timerEl.classList.add('timer-green');
    else if (tossupTimerTenths > tossupTimerMax * 0.2) timerEl.classList.add('timer-yellow');
    else timerEl.classList.add('timer-red');
  };
  syncColor();

  tossupTimerInterval = setInterval(() => {
    tossupTimerTenths--;
    updateTossupTimerDisplay(tossupTimerTenths);
    syncColor();

    if (tossupTimerTenths <= 0) {
      stopTossupTimer();
      clearTimeout(timeoutID);
      if (barPhase === 'answering' && settings.typeToAnswer && answerInput.value.trim()) {
        giveAnswer(answerInput.value);
        return;
      }
      currentlyBuzzing = false;
      tossupTextSplit = [];
      updateScore(false);
      if (audio.soundEffects) audio.incorrect.play();
      revealQuestion({ verdict: 'incorrect', recordNow: true });
    }
  }, 100);
}

function startAnswerTimer () {
  if (!answerTimerOn()) return;
  clearInterval(tossupTimerInterval);
  tossupTimerInterval = null;
  tossupTimerMax = answerTimerLength();
  tossupTimerTenths = answerTimerLength();
  runTossupTimerInterval();
}

// ── History & Loading Stage Helpers ─────────────────────────────────────────
function logBuzzResult (givenAnswer, directive) {
  const buzzBadge = document.createElement('span');
  buzzBadge.textContent = 'Buzz';
  buzzBadge.className = directive === 'accept'
    ? 'badge text-dark bg-success'
    : 'badge text-light bg-danger';

  const resultBadge = document.createElement('span');
  resultBadge.className = buzzBadge.className;
  resultBadge.textContent = directive === 'accept' ? 'Correct' : 'Incorrect';

  const answerSpan = document.createElement('span');
  answerSpan.textContent = givenAnswer;

  const li = document.createElement('li');
  li.appendChild(buzzBadge);
  li.appendChild(document.createTextNode(' '));
  li.appendChild(answerSpan);
  li.appendChild(document.createTextNode(' '));
  li.appendChild(resultBadge);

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
    if (!maxPacketNumber) {
      maxPacketNumber = await api.getNumPackets(query.setName);
    }
    activePacketQueue = query.packetNumbers.length > 0
      ? query.packetNumbers.slice()
      : Array.from({ length: maxPacketNumber }, (_, i) => i + 1);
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
        activePacketQueue.shift();
        if (activePacketQueue.length === 0) {
          ensureQuestionElement();
          showToast('Reached the end of the selected rounds.', { type: 'info' });
          setBarPhase('idle');
          started = false;
          return false;
        }

        showStageLoading('Loading next round…');
        try {
          tossups = await api.getPacketTossups(query.setName, activePacketQueue[0]);
        } catch {
          showStageError('Could not load next round', 'Check your connection and try again.');
          return false;
        }
        questionNumber = 1;
      }
    } while (!categoryManager.isValidCategory(tossups[questionNumber - 1]));

    if (tossups[questionNumber - 1]) {
      setTossupText(tossups[questionNumber - 1].question_sanitized);
    }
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
    setTossupText(tossups[0].question_sanitized);
    questionNumber = 1;
  }

  ensureQuestionElement().innerHTML = '';
  return true;
}

// ── Buzz, Answer Checking & Self-Grading ────────────────────────────────────
function buzz () {
  clearTimeout(timeoutID);
  speech.stop();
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

  if (settings.typeToAnswer) {
    setBarPhase('answering', { clearInput: true, promptText: '' });
    startVoiceAnswer();
    startAnswerTimer();
  } else {
    setBarPhase('self-grade-await');
    startAnswerTimer();
  }
}

function clearStats () {
  stats.tens = 0;
  stats.dead = 0;
  stats.points = 0;
  stats.totalCorrectCelerity = 0;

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
  recognizer.stop();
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
      rejectAnswers: tossup.rejectAnswers
    });
  } catch {
    showToast('Could not check answer — try submitting again.', { type: 'error' });
    currentlyBuzzing = true;
    setBarPhase('answering', { clearInput: false });
    startVoiceAnswer();
    return;
  }

  let { directive, directedPrompt, matchedIndex } = result;
  tossup.matchedAnswerIndex = matchedIndex;

  if (directive === 'reject' && givenAnswer.trim()) {
    const mainAnswer = stripHtml(tossup.answer).split(/[[(]/)[0].trim();
    if (stringSimilarity(mainAnswer, givenAnswer) >= 0.9) {
      directive = 'accept';
    }
  }

  switch (directive) {
    case 'accept':
      updateScore(true);
      if (audio.soundEffects) audio.correct.play();
      logBuzzResult(givenAnswer, 'accept');
      revealQuestion({ verdict: 'correct', recordNow: true });
      break;

    case 'reject':
      updateScore(false);
      if (audio.soundEffects) audio.incorrect.play();
      logBuzzResult(givenAnswer, 'reject');
      if (settings.rebuzz && tossupTextSplit.length > 0) {
        const remaining = tossupTextSplit.join(' ');
        setBarPhase('reading');
        readQuestion();
        if (voiceModeOn()) speech.speakTossup(remaining);
      } else {
        revealQuestion({ verdict: 'incorrect', recordNow: true });
      }
      break;

    case 'prompt':
      currentlyBuzzing = true;
      setBarPhase('answering', {
        clearInput: true,
        promptText: directedPrompt || 'Be more specific',
        placeholder: 'Refine your answer…'
      });
      startVoiceAnswer();
      nudgeElement(buzzMorphEl);
      startAnswerTimer();
      break;
  }
}

async function finishSelfGradedTossup (wasCorrect) {
  previous.givenAnswer = '';
  updateScore(wasCorrect);
  answerCardEl.dataset.verdict = wasCorrect ? 'correct' : 'incorrect';
  if (audio.soundEffects) {
    if (wasCorrect) audio.correct.play();
    else audio.incorrect.play();
  }
  await recordAndRenderPP(tossups[questionNumber - 1]);
  const startedBonus = await startBonusPhase(wasCorrect);
  if (!startedBonus) {
    setBarPhase('resolved');
  }
}

// ── Random Tossup Batch Loader ──────────────────────────────────────────────
async function loadRandomTossups ({ alternateSubcategories, categories, difficulties, maxYear, minYear, number = 1, rounds, setNames, standardOnly, subcategories } = {}) {
  if (isGuest) return;
  const requestId = ++randomTossupsRequestId;
  randomTossups = [];
  const tossupBatch = await api.getRandomTossup({ alternateSubcategories, categories, difficulties, maxYear, minYear, number, rounds, setNames, standardOnly, subcategories });
  if (requestId === randomTossupsRequestId) {
    randomTossups = tossupBatch;
  }
}

async function getRandomTossup ({ alternateSubcategories, categories, difficulties, minYear, maxYear, rounds, setNames, subcategories, standardOnly } = {}) {
  if (isGuest) return await nextGuestTossup();
  if (randomTossups.length === 0) {
    await loadRandomTossups({ alternateSubcategories, categories, difficulties, maxYear, minYear, number: 20, rounds, setNames, subcategories, standardOnly });
  }

  const randomQuestion = randomTossups.pop();

  if (randomTossups.length === 0) {
    loadRandomTossups({ alternateSubcategories, categories, difficulties, maxYear, minYear, number: 20, rounds, setNames, subcategories, standardOnly }).catch(() => {});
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
  speech.stop();
  stopTossupTimer();
  clearTimeout(timeoutID);
  readGeneration++;
  typing = null;
  currentlyBuzzing = false;
  tossupRevealed = false;
  buzzpointIndex = -1;

  if (!previous.recorded && await account.getUsername() && answerEl.innerHTML) {
    const pointValue = previous.isCorrect ? 10 : 0;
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
  setReveal(answerRevealEl, false);
  answerEl.textContent = '';
  ppSlotEl.innerHTML = '';
  answerCardEl.dataset.verdict = '';
  hideBonusSection();
  clearAdminControls();

  const hasNextQuestion = await advanceQuestion();
  if (!hasNextQuestion) return;

  const currentTossup = tossups[questionNumber - 1];
  updateReaderHeader(currentTossup);
  syncStarAction(currentTossup);

  if (userIsAdmin) {
    showAdminControls();
  }

  paused = false;
  pausedThisTossup = false;
  slowestSpeed = 100;
  activeMods.highlight = Boolean(settings.modHighlight);
  activeMods.quickAnswer = Boolean(settings.modQuickAnswer);
  highlightedWord = null;
  questionEl.classList.toggle('is-highlighting', activeMods.highlight);
  setBarPhase('reading');
  readQuestion();
  if (voiceModeOn()) speech.speakTossup(tossupText);
}

const pausingIsOff = () => activeMods.highlight || activeMods.quickAnswer;

/** The mods this tossup was played with, by their names in lib/pp-mods.js. */
function playedMods () {
  const mods = [];
  if (slowestSpeed >= DOUBLE_TIME_SPEED && !pausedThisTossup) mods.push('double-time');
  if (activeMods.highlight) mods.push('highlight');
  if (activeMods.quickAnswer) mods.push('quick-answer');
  return mods;
}

function pause () {
  if (barPhase !== 'reading' || pausingIsOff()) return;
  if (paused) {
    paused = false;
    setBarPhase('reading');
    readQuestion();
    const resumed = speech.resume();
    // A Stop or a voice toggle while paused clears the controller, so there
    // is nothing to resume. Read the rest of the tossup from the text stream.
    if (voiceModeOn() && !resumed) {
      const remaining = [typing?.word, ...tossupTextSplit].filter(Boolean).join(' ');
      if (remaining) speech.speakTossup(remaining);
    }
  } else {
    paused = true;
    pausedThisTossup = true;
    clearTimeout(timeoutID);
    pauseTossupTimer();
    setBarPhase('reading');
    speech.pause();
  }
}

// ── Streaming Reader ────────────────────────────────────────────────────────
function letterDelayMs () {
  const s = Math.max(0, Math.min(100, settings.readingSpeed ?? 50));
  return Math.max(10, 95 - s * 0.85);
}

function readQuestion () {
  clearTimeout(timeoutID);
  if (currentlyBuzzing) return;

  if (!typing || typing.index >= typing.chars.length) {
    highlightedWord?.classList.add('is-past');
    if (tossupTextSplit.length === 0) {
      typing = null;
      pauseBtn.disabled = true;
      return;
    }
    const word = tossupTextSplit.shift();
    updateCelerity();
    typing = { word, chars: (word + ' ').split(''), index: 0 };
  }

  const current = typing;
  const generation = readGeneration;
  const base = letterDelayMs();
  slowestSpeed = Math.min(slowestSpeed, settings.readingSpeed ?? 50);

  function renderNextLetter () {
    if (currentlyBuzzing || generation !== readGeneration || typing !== current) return;

    if (current.index >= current.chars.length) {
      const word = current.word;
      let extra = 0;
      const last = word.slice(-1);
      const last2 = word.slice(-2);
      if (
        (last === '.' && word.charCodeAt(word.length - 2) > 96 && word.charCodeAt(word.length - 2) < 123) ||
        last2 === '.\u201d' || last2 === '!\u201d' || last2 === '?\u201d' ||
        last === '!' || last === '?'
      ) {
        extra = base * 6;
      } else if (last === ',' || last2 === ',\u201d' || last === ';' || last === ':') {
        extra = base * 2.5;
      }
      timeoutID = window.setTimeout(readQuestion, extra);
      return;
    }

    const span = document.createElement('span');
    span.className = 'letter-token';
    questionEl.appendChild(span);
    if (activeMods.highlight) {
      // The word shows whole, for the time its letters would have taken.
      span.textContent = current.word;
      questionEl.appendChild(document.createTextNode(' '));
      highlightedWord = span;
      current.index = current.chars.length;
      timeoutID = window.setTimeout(renderNextLetter, Math.max(MIN_WORD_MS, base * current.chars.length));
      return;
    }
    span.textContent = current.chars[current.index];
    current.index++;

    timeoutID = window.setTimeout(renderNextLetter, base);
  }

  renderNextLetter();
}

/** "DT HL": the mods that raised this buzz's PP. */
function modsHTML (mods) {
  if (!mods?.length) return '';
  return `<small>·</small>${mods.map(m => `<small class="pp-mod" title="${m.name}">${m.short}</small>`).join('')}`;
}

/** "total +14": how far the buzz moved the player's total PP. */
function totalChangeHTML (change) {
  if (typeof change !== 'number') return '';
  const sign = change < 0 ? '−' : '+';
  return `<small class="pp-pop-total" title="How much your total PP changed. Your best buzzes count the most, so most buzzes add less than they earn.">· total ${sign}${Math.abs(change).toLocaleString()}</small>`;
}

// ── Smooth Single-Pass Answer Reveal ────────────────────────────────────────
async function recordAndRenderPP (t) {
  if (!t || previous.recorded) return;
  let result = null;
  try {
    if (!(await account.getUsername())) return;
    result = await questionStats.recordTossup(
      t,
      previous.isCorrect,
      previous.isCorrect ? 10 : 0,
      previous.celerity,
      false,
      previous.isCorrect ? buzzpointIndex : undefined,
      previous.givenAnswer,
      playedMods()
    );
  } catch {
    // The connection dropped. The question is already graded, so carry on. It
    // isn't sent again: the server may have saved it before the drop.
    showToast('Connection lost. This question may not count in your stats.', { type: 'error' });
  }
  previous.recorded = true;

  if (!previous.isCorrect && result?.ppLoss > 0) {
    ppSlotEl.innerHTML = `<span class="pp-pop pp-pop-loss" title="A wrong guess before the first clue costs a little PP. It stops counting after 100 more buzzes.">−${result.ppLoss}<small>pp</small>${totalChangeHTML(result.totalChange)}</span>`;
  }
  if (previous.isCorrect && result) {
    if (typeof result.pp === 'number' && result.pp > 0) {
      const clue = result.clueLabel ? `<small title="How hard the clues were when you buzzed">· ${result.clueLabel}</small>` : '';
      ppSlotEl.innerHTML = `<span class="pp-pop">+${result.pp.toLocaleString()}<small>pp</small>${clue}${modsHTML(result.mods)}${totalChangeHTML(result.totalChange)}</span>`;
    } else if (result.replay) {
      ppSlotEl.innerHTML = '<span class="pp-pop pp-pop-replay" title="You have played this question before, so it earns no PP.">replay · 0 pp</span>';
    } else if (result.ppReason === 'self-graded') {
      ppSlotEl.innerHTML = '<span class="pp-pop pp-pop-replay" title="Turn on type-to-answer to earn PP.">self-graded · 0 pp</span>';
    } else if (result.ppReason === 'before-clue') {
      ppSlotEl.innerHTML = '<span class="pp-pop pp-pop-replay" title="Buzzes before the first clue is read are guesses, so they earn no PP.">before the first clue · 0 pp</span>';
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

async function revealQuestion ({ verdict = '', recordNow = true, awaitSelfGrade = false } = {}) {
  speech.stop();
  recognizer.stop();
  stopTossupTimer();
  clearTimeout(timeoutID);
  readGeneration++;
  typing = null;
  tossupRevealed = true;

  const t = tossups[questionNumber - 1];
  const buzzChip = '<span class="sp-buzzpoint" title="Buzzpoint">#</span>';
  const renderedHtml = buzzpointIndex >= 0
    ? insertTokensIntoHTML(t.question, t.question_sanitized, [[buzzpointIndex]], [` ${buzzChip} `])
    : t.question;
  questionEl.innerHTML = renderedHtml;
  questionEl.classList.remove('is-highlighting');

  answerEl.innerHTML = 'ANSWER: ' + formatAnswerList(t.answer, t.acceptedAnswers, t.matchedAnswerIndex);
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

  if (voiceModeOn() && settings.readAnswerAloud) {
    const answerText = formatAnswerForSpeech(t.answer_sanitized || t.answer);
    if (answerText) speech.enqueue(`Answer: ${answerText}`);
  }

  if (awaitSelfGrade) {
    setBarPhase('self-grade-tossup');
    return;
  }

  if (recordNow) {
    await recordAndRenderPP(t);
  }

  const startedBonus = await startBonusPhase(previous.isCorrect);
  if (!startedBonus) {
    setBarPhase('resolved');
  }
}

// ── Bonus Handling (Dynamic Part Chips + Unified Morph Bar) ─────────────────
function hideBonusSection () {
  setReveal(bonusRevealWrapEl, false);
  setReveal(bonusAnswerRevealEl, false);
  bonusAnswerEl.textContent = '';
  bonusQuestionEl.textContent = '';
  bonusScoreEl.textContent = '';
  bonusProgressEl.textContent = '';
  bonusPartsEl.innerHTML = '';
  currentBonus = null;
  currentBonusPart = 0;
  bonusPointsPerPart = [];
  bonusPartStates = [];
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
  bonusQuestionEl.textContent = `B${partNum}: ${currentBonus.parts[currentBonusPart]}`;
  bonusAnswerEl.textContent = '';
  setReveal(bonusAnswerRevealEl, false);

  // Queue the part before the input appears, so voice answers wait for the
  // reader to finish instead of listening to it. It also follows the tossup
  // answer when that is read aloud.
  if (voiceModeOn()) {
    const spoken = buildBonusSpeech(currentBonus, currentBonusPart);
    if (spoken) speech.enqueue(spoken);
  }

  if (settings.typeToAnswer) {
    setBarPhase('bonus-input', {
      clearInput: true,
      promptText: '',
      placeholder: `Bonus B${partNum} answer…`
    });
    startVoiceAnswer();
  } else {
    setBarPhase('bonus-reveal-wait');
  }

  scrollBonusIntoView();
}

async function giveBonusAnswer (givenAnswer) {
  if (!currentBonus) return;
  recognizer.stop();

  setBarPhase('checking');

  const correctAnswer = currentBonus.answers[currentBonusPart];
  let result;
  try {
    result = await api.checkAnswer(correctAnswer, givenAnswer, {
      category: currentBonus.category,
      question: currentBonus.parts[currentBonusPart],
      acceptedAnswers: currentBonus.acceptedAnswers?.[currentBonusPart],
      promptAnswers: currentBonus.promptAnswers?.[currentBonusPart],
      rejectAnswers: currentBonus.rejectAnswers?.[currentBonusPart]
    });
  } catch {
    showToast('Could not check bonus answer — try again.', { type: 'error' });
    setBarPhase('bonus-input', { clearInput: false });
    startVoiceAnswer();
    return;
  }

  let { directive, directedPrompt, matchedIndex } = result;
  (currentBonus.matchedAnswerIndex ??= [])[currentBonusPart] = matchedIndex;

  if (directive === 'reject' && givenAnswer.trim()) {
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
    startVoiceAnswer();
    nudgeElement(buzzMorphEl);
    return;
  }

  const wasCorrect = directive === 'accept';
  if (wasCorrect) {
    bonusCorrect++;
    bonusPointsPerPart[currentBonusPart] = 5;
    if (audio.soundEffects) audio.correct.play();
  } else {
    if (audio.soundEffects) audio.incorrect.play();
  }

  revealBonusAnswer(wasCorrect);
}

function bonusPartAnswer (answer) {
  return formatAnswerList(answer, currentBonus.acceptedAnswers?.[currentBonusPart],
    currentBonus.matchedAnswerIndex?.[currentBonusPart]);
}

function revealBonusAnswer (wasCorrect) {
  if (!currentBonus) return;

  const answer = currentBonus.answers[currentBonusPart];
  let html = `ANSWER: <strong>${bonusPartAnswer(answer)}</strong>`;
  if (wasCorrect !== undefined) {
    bonusPartStates[currentBonusPart] = wasCorrect ? 'correct' : 'missed';
    renderBonusPartChips();
    html += wasCorrect
      ? ' <span class="badge bg-success ms-1">Correct</span>'
      : ' <span class="badge bg-danger ms-1">Incorrect</span>';
  }
  bonusAnswerEl.innerHTML = html;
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
  // Speak after the phase changes, so voice input does not reopen the mic.
  speakCorrectBonusAnswer(answer);
}

function markBonusPart (wasCorrect) {
  if (!currentBonus) return;
  if (wasCorrect) {
    bonusCorrect++;
    bonusPointsPerPart[currentBonusPart] = 5;
    if (audio.soundEffects) audio.correct.play();
  } else if (audio.soundEffects) {
    audio.incorrect.play();
  }
  bonusPartStates[currentBonusPart] = wasCorrect ? 'correct' : 'missed';
  renderBonusPartChips();

  const answer = currentBonus.answers[currentBonusPart];
  bonusAnswerEl.innerHTML = `ANSWER: <strong>${bonusPartAnswer(answer)}</strong>` + (wasCorrect
    ? ' <span class="badge bg-success ms-1">Correct</span>'
    : ' <span class="badge bg-danger ms-1">Incorrect</span>');

  const isLastPart = currentBonusPart >= currentBonus.parts.length - 1;
  if (isLastPart) {
    finishBonusPhase();
  } else {
    setBarPhase('bonus-next');
  }
  // Speak after the phase changes, so voice input does not reopen the mic.
  speakCorrectBonusAnswer(answer);
}

function advanceBonusPart () {
  currentBonusPart++;
  if (currentBonusPart >= currentBonus.parts.length) {
    finishBonusPhase();
  } else {
    showBonusPart();
  }
}

async function finishBonusPhase () {
  bonusScoreEl.textContent = `Bonus complete: ${bonusCorrect}/${bonusTotal} correct (${bonusCorrect * 5} pts)`;
  setBarPhase('resolved');

  const bonusSnapshot = currentBonus;
  const pointsSnapshot = bonusPointsPerPart.slice();
  const tossup = tossups[questionNumber - 1];
  if (bonusSnapshot && await account.getUsername()) {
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

  for (const cat of CERTAMEN_CATEGORIES) {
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

        const buzzChip = '<span class="sp-buzzpoint" title="Buzzpoint">#</span>';
        questionEl.innerHTML = buzzpointIndex >= 0
          ? insertTokensIntoHTML(tossup.question, tossup.question_sanitized, [[buzzpointIndex]], [` ${buzzChip} `])
          : tossup.question;
        answerEl.innerHTML = 'ANSWER: ' + formatAnswerline(tossup.answer);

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
function updateScore (isCorrect) {
  const endOfQuestion = (tossupTextSplit.length === 0);
  const points = isCorrect ? 10 : 0;

  const characterCount = tossupTextSplit.join(' ').length;
  const celerity = tossupText.length ? characterCount / tossupText.length : 0;

  if (isCorrect) {
    stats.tens += 1;
    stats.totalCorrectCelerity += celerity;
  } else {
    stats.dead += 1;
  }
  stats.points += points;

  previous.celerity = celerity;
  previous.endOfQuestion = endOfQuestion;
  previous.isCorrect = isCorrect;

  updateStatDisplay();
  window.sessionStorage.setItem('tossup-stats', JSON.stringify(stats));
  return points;
}

function updateStatDisplay () {
  const { tens, dead, points, totalCorrectCelerity } = stats;
  const numTossups = tens + dead;
  let celerity = tens === 0 ? 0 : parseFloat(totalCorrectCelerity) / tens;
  celerity = Math.round(1000 * celerity) / 1000;
  const includePlural = (numTossups === 1) ? '' : 's';
  document.getElementById('statline').innerHTML =
    `${tens}/${dead} with ${numTossups} tossup${includePlural} seen (${points} pts, celerity: ${celerity})`;
  document.getElementById('clear-stats').disabled = (numTossups === 0);
}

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
  showDoubleTimeNote();
  saveReaderSettings();
});

function showDoubleTimeNote () {
  const note = document.getElementById('double-time-note');
  const on = settings.readingSpeed >= DOUBLE_TIME_SPEED;
  note.classList.toggle('is-on', on);
  note.textContent = on
    ? 'Double Time is on: ×1.10 PP if you buzz before the end without pausing.'
    : `${DOUBLE_TIME_SPEED} or more turns on Double Time (×1.10 PP).`;
}

for (const [id, key] of [['toggle-mod-highlight', 'modHighlight'], ['toggle-mod-quick-answer', 'modQuickAnswer']]) {
  document.getElementById(id).addEventListener('click', function () {
    this.blur();
    settings[key] = this.checked;
    saveReaderSettings();
  });
}

document.getElementById('report-current-question').addEventListener('click', function (event) {
  event.preventDefault();
  this.blur();
  const tossup = tossups[questionNumber - 1];
  document.getElementById('report-question-id').value = tossup?._id || '';
  bootstrap.Modal.getOrCreateInstance(document.getElementById('report-question-modal')).show();
});

document.getElementById('report-question-submit').addEventListener('click', function () {
  const reasons = Array.from(document.querySelectorAll('#report-question-modal .report-question-reason:checked')).map(input => input.value);
  if (reasons.length === 0) {
    showToast('Please select at least one issue.', { type: 'error' });
    return;
  }
  api.reportQuestion(
    document.getElementById('report-question-id').value,
    reasons,
    document.getElementById('report-question-description').value
  );
});

document.getElementById('report-question-modal').addEventListener('hidden.bs.modal', function () {
  document.querySelectorAll('#report-question-modal .report-question-reason').forEach(input => { input.checked = false; });
  document.getElementById('report-question-description').value = '';
});

document.getElementById('toggle-show-history').addEventListener('click', function () {
  this.blur();
  settings.showHistory = this.checked;
  document.getElementById('room-history').classList.toggle('d-none', !this.checked);
  saveReaderSettings();
});

document.getElementById('toggle-standard-only').addEventListener('click', function () {
  this.blur();
  query.standardOnly = this.checked;
  loadRandomTossups(query).catch(() => {});
  window.localStorage.setItem('singleplayer-tossup-query', JSON.stringify(query));
});

document.getElementById('type-to-answer').addEventListener('click', function () {
  this.blur();
  settings.typeToAnswer = this.checked;
  document.getElementById('toggle-rebuzz').disabled = !this.checked;
  saveReaderSettings();
});

document.getElementById('toggle-rebuzz').addEventListener('click', function () {
  this.blur();
  settings.rebuzz = this.checked;
  saveReaderSettings();
});

document.getElementById('toggle-tossup-timer').addEventListener('click', function () {
  this.blur();
  settings.tossupTimer = this.checked;
  if (!this.checked && !activeMods.quickAnswer) stopTossupTimer();
  saveReaderSettings();
});

document.getElementById('toggle-read-boni').addEventListener('click', function () {
  this.blur();
  settings.readBoni = this.checked;
  saveReaderSettings();
});

document.getElementById('toggle-boni-on-drop').addEventListener('click', function () {
  this.blur();
  settings.boniOnDrop = this.checked;
  saveReaderSettings();
});

document.getElementById('toggle-voice-mode').addEventListener('click', function () {
  this.blur();
  const row = this.closest('.toggle-row');
  settings.voiceMode = this.checked;
  if (this.checked && !speechSupported()) {
    settings.voiceMode = false;
    this.checked = false;
    if (row) row.setAttribute('data-on', 'false');
    saveReaderSettings();
    showToast(SPEECH_UNSUPPORTED_MESSAGE, { type: 'info' });
    return;
  }
  saveReaderSettings();
  if (!this.checked) {
    speech.stop();
    return;
  }
  // Turning voice on while a tossup is being read starts it from the top.
  if (barPhase === 'reading' && !paused && !tossupRevealed) {
    speech.speakTossup(tossupText);
  }
});

document.getElementById('toggle-read-answer-aloud').addEventListener('click', function () {
  this.blur();
  settings.readAnswerAloud = this.checked;
  saveReaderSettings();
});

document.getElementById('toggle-voice-input').addEventListener('click', function () {
  this.blur();
  const row = this.closest('.toggle-row');
  settings.voiceInput = this.checked;
  if (this.checked && !recognitionSupported()) {
    settings.voiceInput = false;
    this.checked = false;
    if (row) row.setAttribute('data-on', 'false');
    saveReaderSettings();
    showToast(RECOGNITION_UNSUPPORTED_MESSAGE, { type: 'info' });
    return;
  }
  saveReaderSettings();
  if (!this.checked) {
    recognizer.stop();
    return;
  }
  if (barPhase === 'answering' || barPhase === 'bonus-input') startVoiceAnswer();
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
  // Typing takes over from the microphone. Recognized text is set without an
  // input event, so only user typing stops listening.
  if (event.isTrusted) recognizer.stop();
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
    case 'v':
      if (voiceModeOn()) {
        event.preventDefault();
        repeatReading();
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
    maxPacketNumber = await api.getNumPackets(query.setName).catch(() => 24);
  } else {
    maxPacketNumber = 24;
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

// Never leave speech or the microphone running after the page is left.
window.addEventListener('pagehide', () => {
  pageLeaving = true;
  speech.stop();
  recognizer.stop();
});
window.addEventListener('beforeunload', () => {
  pageLeaving = true;
  speech.stop();
  recognizer.stop();
});
window.addEventListener('pageshow', () => {
  pageLeaving = false;
});

setBarPhase('idle');
