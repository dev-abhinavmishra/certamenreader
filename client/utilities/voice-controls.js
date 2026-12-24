// Voice settings controls shared by the singleplayer sidebar and /settings.
// Values live in the same singleplayer-tossup-settings object as the other
// reader settings.

import {
  SPEECH_UNSUPPORTED_MESSAGE,
  clampSpeechRate,
  clampSpeechPitch,
  sortVoicesForMenu,
  voiceOptionLabel,
  speechSupported
} from './speech.js';
import { getSettings, setSetting, onSettingsChange } from './reader-settings.js';

function escapeHtml (value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getSynth () {
  if (typeof window === 'undefined' || !window.speechSynthesis) return null;
  return window.speechSynthesis;
}

export function mountVoiceControls (root, { showActions = false, onRepeat, onStop, onSet } = {}) {
  if (!root) return null;
  const supported = speechSupported();

  root.innerHTML = `
    <div class="voice-controls">
      <label class="voice-field">Reader voice
        <select class="form-select form-select-sm mt-1" data-voice="select" aria-label="Reader voice"></select>
      </label>
      <div class="slider-row mt-2">
        <input type="range" min="0.5" max="2" step="0.05" data-voice="rate" aria-label="Voice reading speed">
        <div class="slider-label"><span>slow</span><span class="v" data-voice="rate-value">1.00×</span><span>fast</span></div>
      </div>
      <div class="slider-row mt-2">
        <input type="range" min="0.5" max="1.5" step="0.05" data-voice="pitch" aria-label="Voice pitch">
        <div class="slider-label"><span>low</span><span class="v" data-voice="pitch-value">1.00</span><span>high</span></div>
      </div>
      ${showActions
        ? `<div class="d-flex gap-2 mt-2">
            <button type="button" class="btn btn-sm btn-outline-secondary" data-voice="repeat" title="Repeat the current question (V)">Repeat <kbd>V</kbd></button>
            <button type="button" class="btn btn-sm btn-outline-secondary" data-voice="stop" title="Stop speaking">Stop</button>
          </div>`
        : ''}
      <div class="small text-muted mt-2" data-voice="note" role="status" hidden></div>
    </div>`;

  const select = root.querySelector('[data-voice="select"]');
  const rateInput = root.querySelector('[data-voice="rate"]');
  const rateValue = root.querySelector('[data-voice="rate-value"]');
  const pitchInput = root.querySelector('[data-voice="pitch"]');
  const pitchValue = root.querySelector('[data-voice="pitch-value"]');
  const note = root.querySelector('[data-voice="note"]');
  const repeatBtn = root.querySelector('[data-voice="repeat"]');
  const stopBtn = root.querySelector('[data-voice="stop"]');

  function renderVoices () {
    const synth = getSynth();
    let voices = [];
    try {
      voices = typeof synth?.getVoices === 'function' ? (synth.getVoices() || []) : [];
    } catch {
      voices = [];
    }
    const sorted = sortVoicesForMenu(voices);
    const saved = String(getSettings().voiceURI || '');
    const options = ['<option value="">Browser default</option>'];
    for (const voice of sorted) {
      const value = voice.voiceURI || voice.name || '';
      if (!value) continue;
      options.push(`<option value="${escapeHtml(value)}">${escapeHtml(voiceOptionLabel(voice))}</option>`);
    }
    select.innerHTML = options.join('');
    select.value = sorted.some(voice => (voice.voiceURI || voice.name) === saved) ? saved : '';
  }

  function renderValues () {
    const prefs = getSettings();
    const rate = clampSpeechRate(prefs.voiceRate);
    const pitch = clampSpeechPitch(prefs.voicePitch);
    rateInput.value = String(rate);
    rateValue.textContent = `${rate.toFixed(2)}×`;
    pitchInput.value = String(pitch);
    pitchValue.textContent = pitch.toFixed(2);
  }

  function applySetting (key, value) {
    setSetting(key, value);
    if (typeof onSet === 'function') onSet(key, value);
  }

  select.addEventListener('change', () => applySetting('voiceURI', select.value));
  rateInput.addEventListener('input', () => {
    const value = clampSpeechRate(rateInput.value);
    rateValue.textContent = `${value.toFixed(2)}×`;
    applySetting('voiceRate', value);
  });
  pitchInput.addEventListener('input', () => {
    const value = clampSpeechPitch(pitchInput.value);
    pitchValue.textContent = value.toFixed(2);
    applySetting('voicePitch', value);
  });
  if (repeatBtn) {
    repeatBtn.addEventListener('click', () => {
      repeatBtn.blur();
      if (typeof onRepeat === 'function') onRepeat();
    });
  }
  if (stopBtn) {
    stopBtn.addEventListener('click', () => {
      stopBtn.blur();
      if (typeof onStop === 'function') onStop();
    });
  }

  if (!supported) {
    note.textContent = SPEECH_UNSUPPORTED_MESSAGE;
    note.hidden = false;
    select.disabled = true;
    rateInput.disabled = true;
    pitchInput.disabled = true;
    if (repeatBtn) repeatBtn.disabled = true;
    if (stopBtn) stopBtn.disabled = true;
  }

  const synth = getSynth();
  if (synth) {
    if (typeof synth.addEventListener === 'function') synth.addEventListener('voiceschanged', renderVoices);
    else synth.onvoiceschanged = renderVoices;
  }

  renderVoices();
  renderValues();
  onSettingsChange(() => {
    renderVoices();
    renderValues();
  });

  return { refresh: () => { renderVoices(); renderValues(); } };
}
