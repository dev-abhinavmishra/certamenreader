// Reads questions aloud outside Singleplayer with the same browser speech
// engine and pronunciation rules as the reader. It only speaks after a click
// and one question speaks at a time.

import {
  SpeechController,
  buildBonusSpeech,
  formatAnswerForSpeech,
  speechSupported
} from './speech.js';
import { getSettings } from './reader-settings.js';

let speech = null;
let activeKey = null;
const listeners = new Set();

function escapeAttr (value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function syncButtons () {
  if (typeof document === 'undefined') return;
  document.querySelectorAll('[data-listen-key]').forEach(button => {
    const on = button.dataset.listenKey === activeKey;
    const title = on ? 'Stop reading' : (button.dataset.listenTitle || 'Listen to question');
    const label = button.querySelector('[data-listen-label]');
    if (label) label.textContent = on ? 'Stop' : 'Listen';
    button.setAttribute('aria-pressed', on ? 'true' : 'false');
    button.setAttribute('aria-label', title);
    button.title = title;
  });
}

function emit () {
  listeners.forEach(listener => listener());
  syncButtons();
}

function clearActive () {
  if (activeKey === null) return;
  activeKey = null;
  emit();
}

function handleSpeechState ({ reason }) {
  if (reason === 'finished' || reason === 'stopped') clearActive();
}

function ensureSpeech () {
  if (speech) return speech;
  if (!speechSupported()) return null;
  speech = new SpeechController({
    settings: getSettings,
    onStateChange: handleSpeechState
  });
  return speech;
}

// The reader's "Read answers aloud" switch also decides whether Listen reads
// the answerline. The question itself always reads on click.
function speakAnswers () {
  return getSettings().readAnswerAloud !== false;
}

export function listenSupported () {
  return speechSupported();
}

// Button markup for pages that render plain HTML. The speech module updates
// the label, aria-label and aria-pressed state whenever speech starts or stops.
export function listenButtonHTML ({ key, title = 'Listen to question', className = '' } = {}) {
  if (!key || !speechSupported()) return '';
  const classes = className ? `${className} listen-btn` : 'listen-btn';
  return `<button type="button" class="${escapeAttr(classes)}" data-listen-key="${escapeAttr(key)}" data-listen-title="${escapeAttr(title)}" aria-label="${escapeAttr(title)}" aria-pressed="false" title="${escapeAttr(title)}"><span data-listen-label>Listen</span></button>`;
}

export function activeListenKey () {
  return activeKey;
}

export function onListenChange (handler) {
  listeners.add(handler);
  return () => listeners.delete(handler);
}

export function stopListening () {
  if (speech) speech.stop();
  clearActive();
}

export function toggleTossupListen (key, { question = '', answer = '' } = {}) {
  if (!listenSupported()) return false;
  const controller = ensureSpeech();
  if (!controller) return false;
  if (activeKey === key) {
    stopListening();
    return true;
  }
  // Stop any earlier question first, so its button resets even if this one is empty.
  controller.stop();
  if (!controller.speakTossup(question)) return false;
  const answerText = speakAnswers() ? formatAnswerForSpeech(answer) : '';
  if (answerText) controller.enqueue(`Answer: ${answerText}`);
  // A synth that throws synchronously ends the queue before we get here.
  if (!controller.busy) return false;
  activeKey = key;
  emit();
  return true;
}

export function toggleBonusListen (key, { leadin = '', parts = [], answers = [] } = {}) {
  if (!listenSupported()) return false;
  const controller = ensureSpeech();
  if (!controller) return false;
  if (activeKey === key) {
    stopListening();
    return true;
  }
  controller.stop();
  const bonus = { leadin, parts: Array.isArray(parts) ? parts : [] };
  const answerList = Array.isArray(answers) ? answers : [];
  const readAnswers = speakAnswers();
  let started = false;
  for (let i = 0; i < bonus.parts.length; i++) {
    const spoken = buildBonusSpeech(bonus, i);
    if (!spoken) continue;
    if (controller.enqueue(spoken)) started = true;
    const answerText = readAnswers ? formatAnswerForSpeech(answerList[i]) : '';
    if (answerText) controller.enqueue(`Answer: ${answerText}`);
  }
  if (!started && leadin) started = controller.enqueue(leadin);
  if (!started || !controller.busy) return false;
  activeKey = key;
  emit();
  return true;
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', stopListening);
  window.addEventListener('beforeunload', stopListening);
}
