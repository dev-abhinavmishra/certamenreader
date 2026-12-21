import account from '../accounts.js';
import questionStats from '../auth/question-stats.js';
import api from '../api/index.js';
import audio from '../audio/index.js';
import { createTossupCard } from '../utilities/index.js';
import CategoryManager from '../utilities/category-manager.js';
import { insertTokensIntoHTML } from '../utilities/insert-tokens-into-html.js';
import { roundLabel, roundPageUrl } from '../utilities/rounds.js';
import { initSetSelector } from '../utilities/set-selector.js';
import { formatAnswerline, formatAnswerList } from '../utilities/strings.js';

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
  document.getElementById('admin-save-toast-text').textContent = message;
  const toast = new bootstrap.Toast(document.getElementById('admin-save-toast'));
  toast.show();
}

// Check admin status on load
(async () => {
  await account.getUsername(); // ensure session data is fetched
  userIsAdmin = await account.isAdmin();
})();

// Functions and variables specific to the tossups page.

// Status variables
let buzzpointIndex = -1;
let currentlyBuzzing = false;
let started = false;
let useSetMode = false;
let maxPacketNumber = 24;
let paused = false;
let questionNumber = 0; // WARNING: 1-indexed
/**
 * An array of random questions.
 * We get 20 random questions at a time so we don't have to make an HTTP request between every question.
 */
let randomTossups = [];
let randomTossupsRequestId = 0;
let timeoutID = -1;

// Only one reading loop may type into the question. Each new question or
// reveal bumps readGeneration, and a loop from an older generation stops at
// its next step. (Two loops used to run at once after quick skips, typing
// letters from different words into each other.)
let readGeneration = 0;
// The word being typed, so a pause or a wrong buzz resumes mid-word
// instead of dropping the rest of it: { word, chars, index }.
let typing = null;
// A skip is loading the next question; further skips wait for it.
let nextInFlight = false;

let tossups = [{}];
let tossupText = '';
let tossupTextSplit = [];
let tossupTotalWords = 0;

// Both the packet and random paths load a tossup through here so the
// celerity bar always knows the new question's length.
function setTossupText (text) {
  tossupText = text;
  tossupTextSplit = tossupText.split(' ').filter(word => word !== '');
  tossupTotalWords = tossupTextSplit.length;
  updateCelerity();
}

function updateCelerity () {
  const fill = document.getElementById('celerity-fill');
  const value = document.getElementById('celerity-value');
  if (!fill || !value || !tossupTotalWords) return;
  // Same characters-remaining measure updateScore records, so the value
  // shown at the buzz is the celerity that gets saved.
  const remaining = tossupTextSplit.join(' ').length / tossupText.length;
  const progress = Math.max(0, Math.min(1, 1 - remaining));
  fill.style.width = (progress * 100).toFixed(1) + '%';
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

/** Populate the reader header: set · round · #num, plus category + level badges. */
function updateReaderHeader (tossup) {
  const setSpan = document.getElementById('set-name-info-hdr');
  const pktSpan = document.getElementById('packet-info-hdr');
  const pktDot = document.getElementById('hdr-dot-packet');
  const roundSpan = document.getElementById('round-info-hdr');
  const roundDot = document.getElementById('hdr-dot-round');
  const numSpan = document.getElementById('tossup-num-hdr');
  const numDot = document.getElementById('hdr-dot-num');
  const lvlBadge = document.getElementById('question-level');

  // Set name
  const setName = tossup?.set?.name || query.setName || 'No set selected';
  if (setSpan) setSpan.textContent = setName;

  // A packet is a round. Its label links to the whole round as a document
  // (new tab, so the reader keeps its place). Falls back to the active
  // packet filter before the first question loads.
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

  // Question number (tossup number within the packet)
  const tossupNum = tossup?.questionNumber ?? tossup?.number;
  const showNum = tossupNum != null;
  if (numSpan) {
    numSpan.textContent = `#${String(tossupNum).padStart(2, '0')}`;
    numSpan.hidden = !showNum;
  }
  if (numDot) numDot.hidden = !showNum;

  // Category badge
  renderQuestionCategoryBadge(tossup);

  // Level / difficulty badge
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
let tossupTimerInterval = null;
let tossupTimerTenths = 0;
let tossupTimerPhase = 'reading'; // 'reading' or 'answer'

// Bonus state
let currentBonus = null;
let currentBonusPart = 0;
let bonusCorrect = 0;
let bonusTotal = 0;
let bonusPointsPerPart = [];
let inBonusPhase = false;

// NJCL-only scoring: tossup = 10 (correct) / 0 (otherwise). No power, no neg.
const previous = {
  isCorrect: true,
  endOfQuestion: false,
  celerity: 0,
  givenAnswer: ''
};

const stats = (() => {
  const cached = window.sessionStorage.getItem('tossup-stats');
  const base = { tens: 0, dead: 0, points: 0, totalCorrectCelerity: 0 };
  if (!cached) return base;
  const parsed = JSON.parse(cached);
  // Roll any legacy power counts forward as tens, drop negs.
  return {
    tens: (parsed.tens ?? 0) + (parsed.powers ?? 0),
    dead: parsed.dead ?? 0,
    points: parsed.points ?? 0,
    totalCorrectCelerity: parsed.totalCorrectCelerity ?? 0
  };
})();

const defaults = {
  alternateSubcategories: [],
  categories: [],
  difficulties: [],
  minYear: 2010,
  maxYear: null, // no upper limit, so newly added years show up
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
  query = defaults;
} else {
  query = JSON.parse(window.localStorage.getItem('singleplayer-tossup-query'));
  if (query.version !== defaults.version) {
    query = defaults;
    window.localStorage.setItem('singleplayer-tossup-query', JSON.stringify(query));
  }
}
// 2025 was the old fixed default upper year, saved into every query; it hid
// every set from 2026 on, in the set picker and in random questions.
if (query.maxYear === 2025) {
  query.maxYear = null;
  window.localStorage.setItem('singleplayer-tossup-query', JSON.stringify(query));
}

if (!Array.isArray(query.setNames)) {
  query.setNames = query.setName ? [query.setName] : [];
}
query.setNames = [...new Set(query.setNames.map(s => String(s || '').trim()).filter(Boolean))];

// Signed-out visitors get 10 fixed sample questions (with their bonuses), served
// by /api/guest-tossups; after the tenth, or on choosing any set, they're asked
// to sign in. The count persists across reloads. The server allows nothing else.
const GUEST_LIMIT = 10;
const GUEST_PLAYED_KEY = 'guest-tossups-played';
const isGuest = !(await account.getUsername().catch(() => null));
let guestTossups = null;
if (isGuest) {
  query.setNames = [];
  updateGuestNote();
}

function guestPlayed () {
  return Number(window.localStorage.getItem(GUEST_PLAYED_KEY)) || 0;
}

function updateGuestNote () {
  const note = document.getElementById('guest-note');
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

query.setName = query.setNames.length === 1 ? query.setNames[0] : '';

const categoryManager = new CategoryManager(query.categories, query.subcategories, query.alternateSubcategories, query.rounds);

function persistCategoryQuery () {
  ({ categories: query.categories, subcategories: query.subcategories, alternateSubcategories: query.alternateSubcategories, rounds: query.rounds } = categoryManager.export());
  randomTossups = [];
  if (!useSetMode) loadRandomTossups(query);
  window.localStorage.setItem('singleplayer-tossup-query', JSON.stringify(query));
}

const settings = window.localStorage.getItem('singleplayer-tossup-settings')
  ? JSON.parse(window.localStorage.getItem('singleplayer-tossup-settings'))
  : {
      tossupTimer: false,
      readingSpeed: 50,
      rebuzz: false,
      selectBySetName: false,
      showHistory: true,
      typeToAnswer: true
    };

// NJCL is the only scoring mode now; clean up legacy field if present.
if ('njclMode' in settings) delete settings.njclMode;

if (settings.tossupTimer === undefined) {
  settings.tossupTimer = false;
}

if (settings.readBoni === undefined) {
  settings.readBoni = true;
}

if (settings.boniOnDrop === undefined) {
  settings.boniOnDrop = false;
}

if (window.localStorage.getItem('questionNumberTossupSave')) {
  questionNumber = parseInt(window.localStorage.getItem('questionNumberTossupSave'));
  document.getElementById('question-number').value = questionNumber;
}

// Load query and settings first so user doesn't see the default settings
if (settings.readingSpeed) {
  document.getElementById('reading-speed-display').textContent = window.localStorage.speed;
  document.getElementById('reading-speed').value = window.localStorage.speed;
}

if (settings.rebuzz) {
  document.getElementById('toggle-rebuzz').checked = true;
}

// selectBySetName is now auto-detected from whether set-name is filled

if (!settings.showHistory) {
  document.getElementById('toggle-show-history').checked = false;
  document.getElementById('room-history').classList.add('d-none');
}

if (settings.tossupTimer) {
  document.getElementById('toggle-tossup-timer').checked = true;
}

if (!settings.typeToAnswer) {
  document.getElementById('type-to-answer').checked = false;
  document.getElementById('toggle-rebuzz').disabled = true;
}

if (settings.readBoni) {
  document.getElementById('toggle-read-boni').checked = true;
} else {
  document.getElementById('toggle-read-boni').checked = false;
}

if (settings.boniOnDrop) {
  document.getElementById('toggle-boni-on-drop').checked = true;
}

function selectedSetNames () {
  return Array.isArray(query.setNames) ? query.setNames.filter(Boolean) : (query.setName ? [query.setName] : []);
}

function selectedSetSummary (noneText = 'No set selected') {
  const names = selectedSetNames();
  if (names.length === 0) return noneText;
  if (names.length === 1) return names[0];
  if (names.length <= 3) return names.join(', ');
  return `${names.slice(0, 3).join(', ')} +${names.length - 3} more`;
}

if (query.setName) {
  api.getNumPackets(query.setName).then(numPackets => {
    maxPacketNumber = numPackets;
  });
}

// Resolves the list of packets for a set; the modal uses this to render its
// in-modal packet picker. Falls back to numbered packets when the API returns
// an empty list but the count endpoint says there are some.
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

updateStatDisplay();

function updateTossupTimerDisplay (time) {
  const seconds = Math.floor(time / 10);
  const tenths = time % 10;
  document.querySelector('#tossup-timer .face').innerText = seconds;
  document.querySelector('#tossup-timer .fraction').innerText = '.' + tenths;
}

function stopTossupTimer () {
  clearInterval(tossupTimerInterval);
  tossupTimerInterval = null;
  document.getElementById('tossup-timer').classList.add('d-none');
}

function pauseTossupTimer () {
  clearInterval(tossupTimerInterval);
  tossupTimerInterval = null;
  // leave display visible, just frozen
}

function runTossupTimerInterval () {
  if (!settings.tossupTimer) return;
  const timerEl = document.getElementById('tossup-timer');
  timerEl.classList.remove('d-none');
  updateTossupTimerDisplay(tossupTimerTenths);
  const max = tossupTimerPhase === 'answer' ? 50 : 200;
  timerEl.classList.remove('timer-green', 'timer-yellow', 'timer-red');
  if (tossupTimerTenths > max * 0.5) timerEl.classList.add('timer-green');
  else if (tossupTimerTenths > max * 0.2) timerEl.classList.add('timer-yellow');
  else timerEl.classList.add('timer-red');

  tossupTimerInterval = setInterval(() => {
    tossupTimerTenths--;
    updateTossupTimerDisplay(tossupTimerTenths);
    const max = tossupTimerPhase === 'answer' ? 50 : 200;
    timerEl.classList.remove('timer-green', 'timer-yellow', 'timer-red');
    if (tossupTimerTenths > max * 0.5) timerEl.classList.add('timer-green');
    else if (tossupTimerTenths > max * 0.2) timerEl.classList.add('timer-yellow');
    else timerEl.classList.add('timer-red');

    if (tossupTimerTenths <= 0) {
      clearInterval(tossupTimerInterval);
      tossupTimerInterval = null;
      timerEl.classList.add('d-none');
      if (tossupTimerPhase === 'answer' && settings.typeToAnswer) {
        document.getElementById('answer-input').value = '';
        document.getElementById('answer-input-group').classList.add('d-none');
      }
      clearTimeout(timeoutID);
      currentlyBuzzing = false;
      tossupTextSplit = [];
      updateScore(false);
      revealQuestion();
    }
  }, 100);
}

function startReadingTimer () {
  if (!settings.tossupTimer) return;
  clearInterval(tossupTimerInterval);
  tossupTimerInterval = null;
  tossupTimerPhase = 'reading';
  tossupTimerTenths = 200;
  runTossupTimerInterval();
}

function startAnswerTimer () {
  if (!settings.tossupTimer) return;
  clearInterval(tossupTimerInterval);
  tossupTimerInterval = null;
  tossupTimerPhase = 'answer';
  tossupTimerTenths = 50;
  runTossupTimerInterval();
}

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

function queryLock () {
  document.getElementById('question').innerHTML = 'Fetching questions...';
  document.getElementById('next').disabled = false;
  document.getElementById('pause').disabled = false;
  document.getElementById('buzz').disabled = false;
}

function queryUnlock () {
  document.getElementById('question').innerHTML = '';
  document.getElementById('next').disabled = false;
  document.getElementById('pause').disabled = false;
  document.getElementById('buzz').disabled = false;
}

/**
 * @returns {Promise<boolean>} Whether or not there is a next question
 */
async function advanceQuestion () {
  if (useSetMode) {
    // Get the next question if the current one is in the wrong category and subcategory
    do {
      questionNumber++;

      // Go to the next packet if you reach the end of this packet
      if (questionNumber > tossups.length) {
        query.packetNumbers.shift();
        if (query.packetNumbers.length === 0) {
          window.alert('No more questions left');
          document.getElementById('buzz').disabled = true;
          document.getElementById('pause').disabled = true;
          document.getElementById('next').disabled = true;
          return false; // alert the user if there are no more packets
        }

        queryLock();
        try {
          tossups = await api.getPacketTossups(query.setName, query.packetNumbers[0]);
        } finally {
          queryUnlock();
        }

        questionNumber = 1;
      }
    } while (!categoryManager.isValidCategory(tossups[questionNumber - 1]));

    if (Object.keys(tossups[0]).length > 0) {
      setTossupText(tossups[questionNumber - 1].question_sanitized);
      // document.getElementById('question-number-info').textContent = questionNumber;
    }
  } else {
    queryLock();
    try {
      tossups = await getRandomTossup(query);
      tossups = [tossups];
    } finally {
      queryUnlock();
    }

    if (!tossups[0]) {
      if (isGuest) promptGuestSignIn();
      else window.alert('No questions found');
      return false;
    }

    // Don't mutate the user's filter just because *this* random tossup happens
    // to come from a particular set/packet. Doing so silently locks them in
    // when localStorage gets persisted later (e.g. after closing the category
    // modal). Downstream code reads tossup.set.name / tossup.packet.number
    // directly when it needs them.

    setTossupText(tossups[0].question_sanitized);
    // document.getElementById('question-number-info').textContent = tossups[0].number;
    questionNumber = 1;
  }

  return true;
}

/**
 * Called when the users buzzes.
 * The first "buzz" pauses the question, and the second "buzz" reveals the rest of the question
 * and updates the score.
 */
function buzz () {
  // Stop the question reading
  clearTimeout(timeoutID);
  currentlyBuzzing = true;
  if (audio.soundEffects) audio.buzz.play();

  buzzpointIndex = document.getElementById('question').innerText.length;

  // Include buzzpoint
  const buzSpan = document.createElement('span');
  buzSpan.textContent = '(#) ';
  document.getElementById('question').appendChild(buzSpan);

  document.getElementById('buzz').textContent = 'Reveal';
  document.getElementById('next').disabled = true;
  document.getElementById('pause').disabled = true;
}

/**
 * Clears user stats.
 */
function clearStats () {
  stats.tens = 0;
  stats.dead = 0;
  stats.points = 0;
  stats.totalCorrectCelerity = 0;

  updateStatDisplay();
  window.sessionStorage.removeItem('tossup-stats');
}

function stripHtml (html) {
  return html.replace(/<[^>]*>/g, '');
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

  const tossup = tossups[questionNumber - 1];
  let { directive, directedPrompt, matchedIndex } = await api.checkAnswer(tossup.answer, givenAnswer,
    {
      category: tossup.category,
      question: tossup.question,
      acceptedAnswers: tossup.acceptedAnswers,
      promptAnswers: tossup.promptAnswers,
      rejectAnswers: tossup.rejectAnswers
    });
  tossup.matchedAnswerIndex = matchedIndex;

  // Fuzzy fallback: if rejected but ~90% similar to the main answer, accept
  if (directive === 'reject' && givenAnswer.trim()) {
    const mainAnswer = stripHtml(tossups[questionNumber - 1].answer).split(/[[(]/)[0].trim();
    if (stringSimilarity(mainAnswer, givenAnswer) >= 0.9) {
      directive = 'accept';
    }
  }

  switch (directive) {
    case 'accept': {
      updateScore(true);
      if (audio.soundEffects) {
        audio.correct.play();
      }
      logBuzzResult(givenAnswer, 'accept');
      revealQuestion();
      break;
    }
    case 'reject':
      updateScore(false);
      if (audio.soundEffects) audio.incorrect.play();
      logBuzzResult(givenAnswer, 'reject');
      if (settings.rebuzz) {
        document.getElementById('buzz').disabled = false;
        document.getElementById('buzz').textContent = 'Buzz';
        document.getElementById('next').disabled = false;
        document.getElementById('pause').disabled = false;
        startReadingTimer();
        readQuestion();
      } else {
        revealQuestion();
      }
      break;
    case 'prompt':
      document.getElementById('answer-input-group').classList.remove('d-none');
      document.getElementById('answer-input').focus();
      document.getElementById('answer-input').placeholder = directedPrompt ? `Prompt: "${directedPrompt}"` : 'Prompt';
      break;
  }
}

async function loadRandomTossups ({ alternateSubcategories, categories, difficulties, maxYear, minYear, number = 1, rounds, setNames, standardOnly, subcategories } = {}) {
  if (isGuest) return; // guests play the fixed sample instead
  const requestId = ++randomTossupsRequestId;
  randomTossups = [];
  const tossupBatch = await api.getRandomTossup({ alternateSubcategories, categories, difficulties, maxYear, minYear, number, rounds, setNames, standardOnly, subcategories });
  if (requestId === randomTossupsRequestId) {
    randomTossups = tossupBatch;
  }
}

/**
 * Get a random tossup.
 * @returns
 */
async function getRandomTossup ({ alternateSubcategories, categories, difficulties, minYear, maxYear, rounds, setNames, subcategories, standardOnly } = {}) {
  if (isGuest) return await nextGuestTossup();
  if (randomTossups.length === 0) {
    await loadRandomTossups({ alternateSubcategories, categories, difficulties, maxYear, minYear, number: 20, rounds, setNames, subcategories, standardOnly });
  }

  const randomQuestion = randomTossups.pop();

  // Begin loading the next batch of questions (asynchronously)
  if (randomTossups.length === 0) {
    loadRandomTossups({ alternateSubcategories, categories, difficulties, maxYear, minYear, number: 20, rounds, setNames, subcategories, standardOnly });
  }

  return randomQuestion;
}

async function next () {
  if (nextInFlight) return;
  nextInFlight = true;
  try {
    await loadNextQuestion();
  } finally {
    nextInFlight = false;
  }
}

async function loadNextQuestion () {
  // Stop reading the current question:
  stopTossupTimer();
  clearTimeout(timeoutID);
  readGeneration++;
  typing = null;
  currentlyBuzzing = false;

  if (!previous.recorded && await account.getUsername() && document.getElementById('answer').innerHTML) {
    const pointValue = previous.isCorrect ? 10 : 0;
    questionStats.recordTossup(tossups[questionNumber - 1], previous.isCorrect, pointValue, previous.celerity, false, previous.isCorrect ? buzzpointIndex : undefined, previous.givenAnswer);
  }
  previous.recorded = false;
  previous.givenAnswer = '';

  document.getElementById('answer').textContent = '';
  document.getElementById('question').innerHTML = '';
  document.getElementById('question-report-prompt').classList.add('d-none');

  // Clean up bonus section
  hideBonusSection();

  // Remove admin edit controls from previous question
  clearAdminControls();

  const hasNextQuestion = await advanceQuestion();

  if (!hasNextQuestion) {
    return;
  }

  document.getElementById('buzz').textContent = 'Buzz';
  document.getElementById('buzz').disabled = false;
  document.getElementById('next').innerHTML = 'Skip<span class="kbd-hint">N</span>';
  document.getElementById('pause').textContent = 'Pause';
  document.getElementById('pause').disabled = false;
  document.getElementById('question').innerHTML = '';
  document.getElementById('set-name-info').textContent = selectedSetSummary();

  const currentTossup = tossups[questionNumber - 1];
  updateReaderHeader(currentTossup);

  if (userIsAdmin) {
    showAdminControls();
  }

  paused = false;
  startReadingTimer();
  readQuestion();
}

/**
 * Toggles pausing or resuming the tossup.
 */
function pause () {
  if (paused) {
    document.getElementById('buzz').removeAttribute('disabled');
    document.getElementById('pause').textContent = 'Pause';
    if (settings.tossupTimer && tossupTimerTenths > 0) {
      runTossupTimerInterval();
    }
    readQuestion();
  } else {
    document.getElementById('buzz').setAttribute('disabled', 'disabled');
    document.getElementById('pause').textContent = 'Resume';
    clearTimeout(timeoutID);
    pauseTossupTimer();
  }
  paused = !paused;
}

/**
 * Returns the base per-letter delay in ms, scaled by reading speed (0\u2013100).
 * Slow end (~speed 0) types around 90ms/letter; fast end (~speed 100) ~12ms/letter.
 */
function letterDelayMs () {
  const s = Math.max(0, Math.min(100, settings.readingSpeed ?? 50));
  return Math.max(10, 95 - s * 0.85);
}

/**
 * Reads the question one letter at a time at a steady cadence, with small
 * extra pauses on punctuation so sentences breathe. Cadence scales with
 * settings.readingSpeed.
 */
function readQuestion () {
  clearTimeout(timeoutID); // never two reading loops at once
  if (currentlyBuzzing) {
    document.getElementById('pause').disabled = true;
    return;
  }
  if (!typing || typing.index >= typing.chars.length) {
    if (tossupTextSplit.length === 0) {
      typing = null;
      document.getElementById('pause').disabled = true;
      return;
    }
    const word = tossupTextSplit.shift();
    updateCelerity();
    typing = { word, chars: (word + ' ').split(''), index: 0 };
  }

  const current = typing;
  const generation = readGeneration;
  const questionEl = document.getElementById('question');
  const base = letterDelayMs();

  function renderNextLetter () {
    if (currentlyBuzzing || generation !== readGeneration || typing !== current) return;

    if (current.index >= current.chars.length) {
      // Word finished. Pause longer on sentence-ending punctuation.
      const word = current.word;
      let extra = 0;
      const last = word.slice(-1);
      const last2 = word.slice(-2);
      if (
        (last === '.' && word.charCodeAt(word.length - 2) > 96 && word.charCodeAt(word.length - 2) < 123) ||
        last2 === '.\u201d' || last2 === '!\u201d' || last2 === '?\u201d' ||
        last === '!' || last === '?'
      ) {
        extra = base * 6; // sentence break
      } else if (last === ',' || last2 === ',\u201d' || last === ';' || last === ':') {
        extra = base * 2.5; // clause break
      }
      timeoutID = window.setTimeout(readQuestion, extra);
      return;
    }

    const span = document.createElement('span');
    span.className = 'letter-token';
    span.textContent = current.chars[current.index];
    questionEl.appendChild(span);
    current.index++;

    timeoutID = window.setTimeout(renderNextLetter, base);
  }

  renderNextLetter();
}

async function revealQuestion () {
  clearTimeout(timeoutID);
  readGeneration++;
  typing = null;
  const t = tossups[questionNumber - 1];
  document.getElementById('question').innerHTML = insertTokensIntoHTML(t.question, t.question_sanitized, [[buzzpointIndex]], [' (#) ']);
  document.getElementById('answer').innerHTML = 'ANSWER: ' + formatAnswerList(t.answer, t.acceptedAnswers, t.matchedAnswerIndex);

  document.getElementById('buzz').disabled = true;
  document.getElementById('buzz').textContent = 'Buzz';
  document.getElementById('next').disabled = false;
  document.getElementById('next').innerHTML = 'Next<span class="kbd-hint">N</span>';

  if (t._id) {
    document.getElementById('question-report-prompt').classList.remove('d-none');
  }

  // Record this buzz now so we can render the server-computed PP without
  // exposing the formula to the client. next() will skip its own record call.
  if (await account.getUsername()) {
    const pointValue = previous.isCorrect ? 10 : 0;
    const result = await questionStats.recordTossup(
      t, previous.isCorrect, pointValue, previous.celerity, false,
      previous.isCorrect ? buzzpointIndex : undefined,
      previous.givenAnswer
    );
    previous.recorded = true;
    const ans = document.getElementById('answer');
    if (previous.isCorrect && result) {
      if (typeof result.pp === 'number' && result.pp > 0) {
        ans.insertAdjacentHTML('beforeend',
          ` <span class="pp-pop">+${result.pp.toLocaleString()}<small>pp</small></span>`);
      } else if (result.replay) {
        ans.insertAdjacentHTML('beforeend',
          ' <span class="pp-pop pp-pop-replay" title="You have played this question before, so it earns no PP.">replay · 0 pp</span>');
      } else if (result.ppReason === 'self-graded') {
        ans.insertAdjacentHTML('beforeend',
          ' <span class="pp-pop pp-pop-replay" title="Turn on type-to-answer to earn PP.">self-graded · 0 pp</span>');
      } else if (result.ppReason === 'before-question') {
        ans.insertAdjacentHTML('beforeend',
          ' <span class="pp-pop pp-pop-replay" title="On a passage, buzzes before the question is read earn no PP.">before the question · 0 pp</span>');
      }
    }
  }

  // Start bonus phase if applicable
  startBonusPhase(previous.isCorrect);
}

// ── Bonus handling ──────────────────────────────────────────────────────────

function hideBonusSection () {
  document.getElementById('bonus-section').classList.add('d-none');
  document.getElementById('bonus-answer-input-group').classList.add('d-none');
  document.getElementById('bonus-got-it').classList.add('d-none');
  document.getElementById('bonus-missed-it').classList.add('d-none');
  document.getElementById('bonus-next-part').classList.add('d-none');
  document.getElementById('bonus-done').classList.add('d-none');
  document.getElementById('bonus-answer').textContent = '';
  document.getElementById('bonus-question').textContent = '';
  document.getElementById('bonus-score').textContent = '';
  document.getElementById('bonus-progress').textContent = '';
  inBonusPhase = false;
  currentBonus = null;
  currentBonusPart = 0;
  bonusPointsPerPart = [];
}

async function startBonusPhase (wasCorrect) {
  if (!settings.readBoni) return;
  if (!wasCorrect && !settings.boniOnDrop) return;

  const tossup = tossups[questionNumber - 1];
  if (!tossup) return;

  const setName = tossup.set?.name || query.setName;
  const packetNumber = tossup.packet?.number || query.packetNumbers[0];
  const tossupNum = tossup.questionNumber || tossup.number;

  if (!setName || !packetNumber || !tossupNum) return;

  const bonus = await api.getBonusForTossup(setName, packetNumber, tossupNum);
  if (!bonus || !bonus.parts || bonus.parts.length === 0) return;

  currentBonus = bonus;
  currentBonusPart = 0;
  bonusCorrect = 0;
  bonusTotal = bonus.parts.length;
  bonusPointsPerPart = new Array(bonus.parts.length).fill(0);
  inBonusPhase = true;

  document.getElementById('bonus-section').classList.remove('d-none');
  document.getElementById('next').disabled = true;

  showBonusPart();
}

function showBonusPart () {
  if (!currentBonus || currentBonusPart >= currentBonus.parts.length) {
    finishBonusPhase();
    return;
  }

  const partNum = currentBonusPart + 1;
  document.getElementById('bonus-progress').textContent = `(B${partNum} of ${currentBonus.parts.length})`;
  document.getElementById('bonus-question').textContent = `B${partNum}: ${currentBonus.parts[currentBonusPart]}`;
  document.getElementById('bonus-answer').textContent = '';

  document.getElementById('bonus-reveal').classList.remove('d-none');
  document.getElementById('bonus-reveal').disabled = false;
  document.getElementById('bonus-next-part').classList.add('d-none');
  document.getElementById('bonus-done').classList.add('d-none');

  if (settings.typeToAnswer) {
    document.getElementById('bonus-answer-input-group').classList.remove('d-none');
    document.getElementById('bonus-answer-input').value = '';
    document.getElementById('bonus-answer-input').focus();
  }
}

async function giveBonusAnswer (givenAnswer) {
  if (!currentBonus) return;

  const correctAnswer = currentBonus.answers[currentBonusPart];
  let { directive, matchedIndex } = await api.checkAnswer(correctAnswer, givenAnswer, {
    category: currentBonus.category,
    question: currentBonus.parts[currentBonusPart],
    acceptedAnswers: currentBonus.acceptedAnswers?.[currentBonusPart],
    promptAnswers: currentBonus.promptAnswers?.[currentBonusPart],
    rejectAnswers: currentBonus.rejectAnswers?.[currentBonusPart]
  });
  (currentBonus.matchedAnswerIndex ??= [])[currentBonusPart] = matchedIndex;

  // Fuzzy fallback
  if (directive === 'reject' && givenAnswer.trim()) {
    const mainAnswer = stripHtml(correctAnswer).split(/[[(]/)[0].trim();
    if (stringSimilarity(mainAnswer, givenAnswer) >= 0.9) {
      directive = 'accept';
    }
  }

  if (directive === 'accept') {
    bonusCorrect++;
    bonusPointsPerPart[currentBonusPart] = 5;
    if (audio.soundEffects) audio.correct.play();
  } else if (directive === 'prompt') {
    document.getElementById('bonus-answer-input-group').classList.remove('d-none');
    document.getElementById('bonus-answer-input').focus();
    document.getElementById('bonus-answer-input').placeholder = 'Prompt - be more specific';
    return;
  } else {
    if (audio.soundEffects) audio.incorrect.play();
  }

  revealBonusAnswer(directive === 'accept');
}

function bonusPartAnswer (answer) {
  return formatAnswerList(answer, currentBonus.acceptedAnswers?.[currentBonusPart],
    currentBonus.matchedAnswerIndex?.[currentBonusPart]);
}

function revealBonusAnswer (wasCorrect) {
  if (!currentBonus) return;

  const answer = currentBonus.answers[currentBonusPart];
  const answerEl = document.getElementById('bonus-answer');
  answerEl.innerHTML = `ANSWER: <strong>${bonusPartAnswer(answer)}</strong>`;
  if (wasCorrect !== undefined) {
    answerEl.innerHTML += wasCorrect
      ? ' <span class="badge bg-success">Correct</span>'
      : ' <span class="badge bg-danger">Incorrect</span>';
  }

  document.getElementById('bonus-reveal').classList.add('d-none');
  document.getElementById('bonus-answer-input-group').classList.add('d-none');

  const manualGrade = wasCorrect === undefined;
  const isLastPart = currentBonusPart >= currentBonus.parts.length - 1;

  if (manualGrade) {
    document.getElementById('bonus-got-it').classList.remove('d-none');
    document.getElementById('bonus-missed-it').classList.remove('d-none');
  } else if (isLastPart) {
    document.getElementById('bonus-done').classList.remove('d-none');
    document.getElementById('bonus-score').textContent = `Bonus: ${bonusCorrect}/${bonusTotal} correct`;
  } else {
    document.getElementById('bonus-next-part').classList.remove('d-none');
  }
}

function markBonusPart (wasCorrect) {
  if (!currentBonus) return;
  if (wasCorrect) {
    bonusCorrect++;
    bonusPointsPerPart[currentBonusPart] = 5;
  }
  const answerEl = document.getElementById('bonus-answer');
  const answer = currentBonus.answers[currentBonusPart];
  answerEl.innerHTML = `ANSWER: <strong>${bonusPartAnswer(answer)}</strong>` + (wasCorrect
    ? ' <span class="badge bg-success">Correct</span>'
    : ' <span class="badge bg-danger">Incorrect</span>');

  document.getElementById('bonus-got-it').classList.add('d-none');
  document.getElementById('bonus-missed-it').classList.add('d-none');

  const isLastPart = currentBonusPart >= currentBonus.parts.length - 1;
  if (isLastPart) {
    document.getElementById('bonus-done').classList.remove('d-none');
    document.getElementById('bonus-score').textContent = `Bonus: ${bonusCorrect}/${bonusTotal} correct`;
  } else {
    document.getElementById('bonus-next-part').classList.remove('d-none');
  }
}

function advanceBonusPart () {
  currentBonusPart++;
  if (currentBonusPart >= currentBonus.parts.length) {
    finishBonusPhase();
  } else {
    showBonusPart();
  }
}

function advanceWithN () {
  if (inBonusPhase) {
    const done = document.getElementById('bonus-done');
    const nextPart = document.getElementById('bonus-next-part');
    const reveal = document.getElementById('bonus-reveal');
    if (done && !done.classList.contains('d-none')) { done.click(); return; }
    if (nextPart && !nextPart.classList.contains('d-none')) { nextPart.click(); return; }
    if (reveal && !reveal.classList.contains('d-none')) { reveal.click(); return; }
    return;
  }
  document.getElementById('next').click();
}

async function finishBonusPhase () {
  inBonusPhase = false;
  document.getElementById('next').disabled = false;
  document.getElementById('bonus-reveal').classList.add('d-none');
  document.getElementById('bonus-got-it').classList.add('d-none');
  document.getElementById('bonus-missed-it').classList.add('d-none');
  document.getElementById('bonus-next-part').classList.add('d-none');
  document.getElementById('bonus-done').classList.add('d-none');
  document.getElementById('bonus-score').textContent = `Bonus: ${bonusCorrect}/${bonusTotal} correct`;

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

// ── Admin controls ─────────────────────────────────────────────────────────

function clearAdminControls () {
  const existing = document.getElementById('admin-controls');
  if (existing) existing.remove();

  const editBtn = document.getElementById('admin-edit-btn');
  if (editBtn) editBtn.remove();

  const catSelect = document.getElementById('admin-cat-select');
  if (catSelect) catSelect.remove();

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

  // Empty container below the answer — the edit area is rendered here when Edit is clicked.
  const container = document.createElement('div');
  container.id = 'admin-controls';
  container.className = 'mt-2 mb-2';
  const answerEl = document.getElementById('answer');
  answerEl.parentNode.insertBefore(container, answerEl.nextSibling);

  // Make the category badge itself act as the "change category" trigger.
  renderQuestionCategoryBadge(currentTossup, { adminClickable: true });
  const catBadge = document.getElementById('question-category');

  // Edit button sits right next to the category badge.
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
  if (!catBadge) return;
  if (document.getElementById('admin-cat-select')) return;

  const select = document.createElement('select');
  select.id = 'admin-cat-select';
  const currentCatClass = categoryClassName(tossup.category);
  select.className = `admin-category-select ${currentCatClass}`.trim();
  if (tossup.category) {
    select.setAttribute('data-cat', tossup.category);
  }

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
      } else {
        window.alert('Failed to update category (status ' + resp.status + ').');
      }
    } catch (e) {
      window.alert('Failed to update category: ' + e.message);
    }
    revert();
  });

  select.addEventListener('blur', function () {
    setTimeout(revert, 150);
  });
}

function enterEditMode (tossup) {
  const container = document.getElementById('admin-controls');
  if (!container) return;
  if (container.querySelector('.admin-edit-area')) return;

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

        document.getElementById('question').innerHTML = insertTokensIntoHTML(tossup.question, tossup.question_sanitized, [[buzzpointIndex]], [' (#) ']);
        document.getElementById('answer').innerHTML = 'ANSWER: ' + formatAnswerline(tossup.answer);

        exitEdit();
        showAdminToast('Question saved');
      } else {
        window.alert('Failed to save changes (status ' + resp.status + '). Make sure the server has been restarted.');
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save';
      }
    } catch (e) {
      window.alert('Failed to save changes: ' + e.message);
      saveBtn.disabled = false;
      saveBtn.textContent = 'Save';
    }
  });

  const cancelBtn = document.createElement('button');
  cancelBtn.className = 'btn btn-sm btn-outline-secondary';
  cancelBtn.textContent = 'Cancel';
  cancelBtn.addEventListener('click', exitEdit);

  btnGroup.appendChild(saveBtn);
  btnGroup.appendChild(cancelBtn);

  editArea.appendChild(qLabel);
  editArea.appendChild(qTextarea);
  editArea.appendChild(aLabel);
  editArea.appendChild(aTextarea);
  editArea.appendChild(btnGroup);

  container.appendChild(editArea);
}

function updateScore (isCorrect) {
  const endOfQuestion = (tossupTextSplit.length === 0);
  const points = isCorrect ? 10 : 0;

  const characterCount = tossupTextSplit.join(' ').length;
  const celerity = characterCount / tossupText.length;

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

/**
 * Updates the displayed stat line.
 */
function updateStatDisplay () {
  const { tens, dead, points, totalCorrectCelerity } = stats;
  const numTossups = tens + dead;
  let celerity = tens === 0 ? 0 : parseFloat(totalCorrectCelerity) / tens;
  celerity = Math.round(1000 * celerity) / 1000;
  const includePlural = (numTossups === 1) ? '' : 's';
  document.getElementById('statline').innerHTML =
    `${tens}/${dead} with ${numTossups} tossup${includePlural} seen (${points} pts, celerity: ${celerity})`;

  // disable clear stats button if no stats
  document.getElementById('clear-stats').disabled = (numTossups === 0);
}

document.querySelectorAll('#categories input').forEach(input => {
  input.addEventListener('click', function () {
    this.blur();
    categoryManager.updateCategory(input.dataset.category);
    categoryManager.loadCategoryModal();
    persistCategoryQuery();
  });
});

document.querySelectorAll('#rounds input').forEach(input => {
  input.addEventListener('click', function () {
    this.blur();
    categoryManager.updateRound(input.dataset.round);
    categoryManager.loadCategoryModal();
    persistCategoryQuery();
  });
});

document.querySelectorAll('#alternate-subcategories input').forEach(input => {
  input.addEventListener('click', function () {
    this.blur();
    categoryManager.updateAlternateSubcategory(input.id);
    categoryManager.loadCategoryModal();
    persistCategoryQuery();
  });
});

document.getElementById('answer-form').addEventListener('submit', function (event) {
  event.preventDefault();
  event.stopPropagation();

  const answer = document.getElementById('answer-input').value;

  document.getElementById('answer-input').value = '';
  document.getElementById('answer-input').blur();
  document.getElementById('answer-input').placeholder = 'Enter answer';
  document.getElementById('answer-input-group').classList.add('d-none');

  giveAnswer(answer);
});

document.getElementById('buzz').addEventListener('click', function () {
  this.blur();

  // reveal answer on second click when NOT using type to answer
  if (currentlyBuzzing) {
    stopTossupTimer();
    currentlyBuzzing = false;
    updateScore(true);
    revealQuestion();
    return;
  }

  buzz();
  startAnswerTimer();

  if (settings.typeToAnswer) {
    document.getElementById('answer-input-group').classList.remove('d-none');
    document.getElementById('answer-input').focus();
    this.disabled = true;
  }
});

document.getElementById('category-modal').addEventListener('hidden.bs.modal', function () {
  loadRandomTossups(query);
  window.localStorage.setItem('singleplayer-tossup-query', JSON.stringify(query));
});

document.getElementById('clear-stats').addEventListener('click', function () {
  this.blur();
  clearStats();
});

document.getElementById('next').addEventListener('click', async function () {
  this.blur();
  if (nextInFlight) return; // the next question is still loading
  if (!started) {
    const selectedNames = selectedSetNames();
    useSetMode = selectedNames.length === 1;
    if (selectedNames.some(name => !api.getSetList().includes(name))) {
      window.alert('Set name not found.');
      return;
    }
    if (query.packetNumbers.length === 0 && useSetMode) {
      // If no packets selected, select all
      query.packetNumbers = Array.from({ length: maxPacketNumber }, (_, i) => i + 1);
    }
    if (window.matchMedia('(max-width: 991.98px)').matches) {
      document.getElementById('options').classList.add('d-none');
    }
    document.getElementById('toggle-options').disabled = false;
    if (useSetMode) {
      queryLock();
      try {
        tossups = await api.getPacketTossups(query.setName, query.packetNumbers[0]);
      } finally {
        queryUnlock();
      }
    }
    started = true;
    next();
    return;
  }
  createTossupCard(tossups[questionNumber - 1], { isAdmin: userIsAdmin });
  next();
});

// document.getElementById('packet-number').addEventListener('change', function () {
//   // if field is blank, store blank result in `query`
//   query.packetNumbers = rangeToArray(this.value.trim(), 0);
//   window.localStorage.setItem('singleplayer-tossup-query', JSON.stringify(query));
//   query.packetNumbers = rangeToArray(this.value.trim(), maxPacketNumber);
// });

document.getElementById('pause').addEventListener('click', function () {
  this.blur();
  pause();
});

// document.getElementById('question-number').addEventListener('change', function () {
//   questionNumber = document.getElementById('question-number').value;
//   if (questionNumber === '') {
//     questionNumber = '1';
//   }
//   questionNumber = parseInt(questionNumber) - 1;
//   window.localStorage.setItem('questionNumberTossupSave', document.getElementById('question-number').value);
// });

document.getElementById('reading-speed').addEventListener('input', function () {
  settings.readingSpeed = this.value;
  document.getElementById('reading-speed-display').textContent = this.value;
  window.localStorage.setItem('singleplayer-tossup-settings', JSON.stringify(settings));
});

document.getElementById('report-question-submit').addEventListener('click', function () {
  const reasons = Array.from(document.querySelectorAll('#report-question-modal .report-question-reason:checked')).map(input => input.value);
  if (reasons.length === 0) {
    window.alert('Please select at least one issue.');
    return;
  }

  api.reportQuestion(
    document.getElementById('report-question-id').value,
    reasons,
    document.getElementById('report-question-description').value
  );
});

async function applySetNames (setNames) {
  query.setNames = [...new Set((setNames || []).map(s => String(s || '').trim()).filter(Boolean))];
  query.setName = query.setNames.length === 1 ? query.setNames[0] : '';
  query.packetNumbers = [];
  if (query.setName) {
    maxPacketNumber = await api.getNumPackets(query.setName);
  } else {
    maxPacketNumber = 24;
  }
  // Reset the random tossup queue so the next "Start" actually pulls from
  // the new selection (or back to fully-random if cleared).
  randomTossups = [];
  window.localStorage.setItem('singleplayer-tossup-query', JSON.stringify(query));
}

function applyPacketSelection (numbers) {
  query.packetNumbers = (numbers || []).slice();
  window.localStorage.setItem('singleplayer-tossup-query', JSON.stringify(query));
}

document.getElementById('report-current-question').addEventListener('click', function (event) {
  event.preventDefault();
  this.blur();
  const tossup = tossups[questionNumber - 1];
  document.getElementById('report-question-id').value = tossup?._id || '';
  bootstrap.Modal.getOrCreateInstance(document.getElementById('report-question-modal')).show();
});

document.getElementById('report-question-modal').addEventListener('hidden.bs.modal', function () {
  document.querySelectorAll('#report-question-modal .report-question-reason').forEach(input => {
    input.checked = false;
  });
  document.getElementById('report-question-description').value = '';
});

document.getElementById('toggle-show-history').addEventListener('click', function () {
  this.blur();
  settings.showHistory = this.checked;

  if (this.checked) {
    document.getElementById('room-history').classList.remove('d-none');
  } else {
    document.getElementById('room-history').classList.add('d-none');
  }

  window.localStorage.setItem('singleplayer-tossup-settings', JSON.stringify(settings));
});

document.getElementById('toggle-standard-only').addEventListener('click', function () {
  this.blur();
  query.standardOnly = this.checked;
  loadRandomTossups(query);
  window.localStorage.setItem('singleplayer-tossup-query', JSON.stringify(query));
});

document.getElementById('type-to-answer').addEventListener('click', function () {
  this.blur();
  settings.typeToAnswer = this.checked;
  document.getElementById('toggle-rebuzz').disabled = !this.checked;
  window.localStorage.setItem('singleplayer-tossup-settings', JSON.stringify(settings));
});

document.getElementById('toggle-rebuzz').addEventListener('click', function () {
  this.blur();
  settings.rebuzz = this.checked;
  window.localStorage.setItem('singleplayer-tossup-settings', JSON.stringify(settings));
});

document.getElementById('toggle-tossup-timer').addEventListener('click', function () {
  this.blur();
  settings.tossupTimer = this.checked;
  if (!this.checked) stopTossupTimer();
  window.localStorage.setItem('singleplayer-tossup-settings', JSON.stringify(settings));
});

document.getElementById('toggle-read-boni').addEventListener('click', function () {
  this.blur();
  settings.readBoni = this.checked;
  window.localStorage.setItem('singleplayer-tossup-settings', JSON.stringify(settings));
});

document.getElementById('toggle-boni-on-drop').addEventListener('click', function () {
  this.blur();
  settings.boniOnDrop = this.checked;
  window.localStorage.setItem('singleplayer-tossup-settings', JSON.stringify(settings));
});

// Bonus UI event listeners
document.getElementById('bonus-reveal').addEventListener('click', function () {
  this.blur();
  revealBonusAnswer(undefined);
});

document.getElementById('bonus-got-it').addEventListener('click', function () {
  this.blur();
  markBonusPart(true);
});

document.getElementById('bonus-missed-it').addEventListener('click', function () {
  this.blur();
  markBonusPart(false);
});

document.getElementById('bonus-next-part').addEventListener('click', function () {
  this.blur();
  advanceBonusPart();
});

document.getElementById('bonus-done').addEventListener('click', function () {
  this.blur();
  finishBonusPhase();
});

document.getElementById('bonus-answer-form').addEventListener('submit', function (event) {
  event.preventDefault();
  event.stopPropagation();

  const answer = document.getElementById('bonus-answer-input').value;
  document.getElementById('bonus-answer-input').value = '';
  document.getElementById('bonus-answer-input').placeholder = 'Enter bonus answer';

  giveBonusAnswer(answer);
});

document.addEventListener('keydown', (event) => {
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;

  switch (event.key) {
    case ' ':
      document.getElementById('buzz').click();
      // Prevent spacebar from scrolling the page:
      if (event.target === document.body) event.preventDefault();
      break;
    case 'k':
      document.getElementsByClassName('card-header-clickable')[0].click();
      break;
    case 't':
      document.getElementsByClassName('star-tossup')[0].click();
      break;
    case 'y':
      navigator.clipboard.writeText(tossups[0]?._id ?? '');
      break;
    case 'n':
      advanceWithN();
      break;
    case 'p':
      document.getElementById('pause').click();
      break;
    case 's':
      advanceWithN();
      break;
  }
});

categoryManager.loadCategoryModal();

// The sign-in prompt: after the sample questions run out, or (with `names`) when
// a guest picks a set. Swaps out the set picker, since Bootstrap can't stack modals.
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

initSetSelector({
  sets: api.getSetList(),
  isNew: api.isSetNew,
  isPrivate: api.isSetPrivate,
  isLocked: () => isGuest,
  state: {
    setName: query.setName || '',
    setNames: selectedSetNames(),
    packetNumbers: query.packetNumbers || [],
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
    onDifficultiesChange: (difficulties) => {
      query.difficulties = difficulties;
      loadRandomTossups(query);
      window.localStorage.setItem('singleplayer-tossup-query', JSON.stringify(query));
    },
    onYearRangeChange: (minYear, maxYear) => {
      query.minYear = minYear;
      query.maxYear = maxYear;
      loadRandomTossups(query);
      window.localStorage.setItem('singleplayer-tossup-query', JSON.stringify(query));
    }
  }
});
