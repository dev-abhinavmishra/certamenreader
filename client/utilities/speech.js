// Browser speech helpers for singleplayer voice mode.
//
// Uses the Web Speech API (speechSynthesis and, optionally,
// SpeechRecognition). No API key, no server calls, no extra dependencies.

export const SPEECH_UNSUPPORTED_MESSAGE = 'This browser does not support speech synthesis, so voice mode is unavailable. Text reading still works.';
export const RECOGNITION_UNSUPPORTED_MESSAGE = 'This browser does not support speech recognition. Type your answers instead.';

export const SPEECH_RATE_MIN = 0.5;
export const SPEECH_RATE_MAX = 2;
export const SPEECH_PITCH_MIN = 0.5;
export const SPEECH_PITCH_MAX = 1.5;

function clamp (value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function clampSpeechRate (value) {
  return clamp(value, SPEECH_RATE_MIN, SPEECH_RATE_MAX, 1);
}

export function clampSpeechPitch (value) {
  return clamp(value, SPEECH_PITCH_MIN, SPEECH_PITCH_MAX, 1);
}

// Strips HTML tags and the entities packets use, so speech synthesis reads
// the words and not markup. Collapses runs of whitespace.
export function cleanSpeechText (html) {
  return String(html ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

export function formatAnswerForSpeech (answer) {
  return cleanSpeechText(answer);
}

// The words a reader says for one bonus part. The leadin is only said before
// the first part.
export function buildBonusSpeech (bonus, partIndex = 0) {
  const parts = bonus?.parts;
  if (!Array.isArray(parts) || !parts[partIndex]) return '';
  const part = `Bonus part ${partIndex + 1}. ${cleanSpeechText(parts[partIndex])}`;
  if (partIndex === 0 && bonus.leadin) {
    return `${cleanSpeechText(bonus.leadin)} ${part}`;
  }
  return part;
}

// Picks the saved voice, or a sensible English default, or the first voice.
export function chooseVoice (voices, voiceURI) {
  if (!Array.isArray(voices) || voices.length === 0) return null;
  if (voiceURI) {
    const saved = voices.find(voice => voice.voiceURI === voiceURI || voice.name === voiceURI);
    if (saved) return saved;
  }
  const english = voices.filter(voice => /^en([-_]|$)/i.test(voice.lang || ''));
  const pool = english.length > 0 ? english : voices;
  return pool.find(voice => voice.default) ||
    pool.find(voice => /^en-US([-_]|$)/i.test(voice.lang || '')) ||
    pool[0];
}

export function sortVoicesForMenu (voices) {
  if (!Array.isArray(voices)) return [];
  const isEnglish = voice => /^en([-_]|$)/i.test(voice.lang || '');
  return voices.slice().sort((a, b) => {
    const englishDiff = Number(isEnglish(b)) - Number(isEnglish(a));
    if (englishDiff !== 0) return englishDiff;
    const langDiff = String(a.lang || '').localeCompare(String(b.lang || ''));
    if (langDiff !== 0) return langDiff;
    return String(a.name || '').localeCompare(String(b.name || ''));
  });
}

export function voiceOptionLabel (voice) {
  const name = voice?.name || 'Voice';
  return voice?.lang ? `${name} (${voice.lang})` : name;
}

function getDefaultSynth () {
  if (typeof window === 'undefined') return null;
  if (window.speechSynthesis && typeof window.SpeechSynthesisUtterance === 'function') {
    return window.speechSynthesis;
  }
  return null;
}

export function speechSupported () {
  return Boolean(getDefaultSynth());
}

// Reads text aloud through speechSynthesis without blocking the caller.
//
// Options:
//   synth     speechSynthesis-like object (tests inject a fake)
//   Utterance SpeechSynthesisUtterance-like constructor (tests inject a fake)
//   settings  object or function returning the current settings
//   onStateChange called with { speaking, paused } when state changes
export class SpeechController {
  constructor ({ synth = null, Utterance = null, settings = {}, onStateChange = () => {} } = {}) {
    this.synth = synth || getDefaultSynth();
    this.Utterance = Utterance || (typeof window !== 'undefined' ? window.SpeechSynthesisUtterance : null);
    this.getSettings = typeof settings === 'function' ? settings : () => settings;
    this.onStateChange = onStateChange;
    this.queue = [];
    this.current = null;
    this.paused = false;
    this.token = 0;
  }

  get supported () {
    return Boolean(this.synth) && Boolean(this.Utterance) && typeof this.synth.speak === 'function';
  }

  get speaking () {
    return Boolean(this.current);
  }

  get isPaused () {
    return this.paused;
  }

  _notify () {
    this.onStateChange({ speaking: Boolean(this.current), paused: this.paused });
  }

  _voices () {
    try {
      return typeof this.synth?.getVoices === 'function' ? (this.synth.getVoices() || []) : [];
    } catch {
      return [];
    }
  }

  // Replaces anything currently speaking or queued.
  speak (text, options = {}) {
    this.stop();
    return this.enqueue(text, options);
  }

  // Adds text to the end of the queue and starts speaking if idle.
  enqueue (text, { rate, pitch } = {}) {
    const spoken = cleanSpeechText(text);
    if (!this.supported || !spoken) return false;
    this.queue.push({ text: spoken, charIndex: 0, rate, pitch });
    if (!this.current) this._speakNext(this.token);
    return true;
  }

  _speakNext (token) {
    if (token !== this.token || !this.supported) return;
    const item = this.queue.shift();
    if (!item) {
      this.current = null;
      this._notify();
      return;
    }
    this.current = item;

    const prefs = this.getSettings() || {};
    const utterance = new this.Utterance(item.text);
    utterance.rate = clampSpeechRate(item.rate ?? prefs.voiceRate);
    utterance.pitch = clampSpeechPitch(item.pitch ?? prefs.voicePitch);
    const voice = chooseVoice(this._voices(), prefs.voiceURI);
    if (voice) {
      utterance.voice = voice;
      if (voice.lang) utterance.lang = voice.lang;
    }
    item.utterance = utterance;

    utterance.onboundary = (event) => {
      if (this.current === item) item.charIndex = Math.max(0, event?.charIndex ?? 0);
    };
    utterance.onend = () => {
      if (token !== this.token || this.current !== item) return;
      this.current = null;
      this._speakNext(token);
    };
    utterance.onerror = (event) => {
      if (token !== this.token || this.current !== item) return;
      // stop()/pause() cancel the utterance and bump the token first, so a
      // cancel that arrives late is not treated as an error.
      if (event?.error === 'interrupted' || event?.error === 'canceled') return;
      this.current = null;
      this._speakNext(token);
    };

    try {
      this.synth.speak(utterance);
    } catch {
      this.current = null;
      this._speakNext(token);
      return;
    }
    this._notify();
  }

  stop () {
    this.token++;
    this.queue = [];
    this.current = null;
    this.paused = false;
    if (this.synth && typeof this.synth.cancel === 'function') {
      try {
        this.synth.cancel();
      } catch { /* the browser is shutting speech down */ }
    }
    this._notify();
  }

  // Pause remembers where the reader was (from onboundary events) and stops
  // the synthesizer. Resume speaks the rest, which works on browsers whose
  // native pause() gets stuck.
  pause () {
    if (!this.supported || !this.current || this.paused) return false;
    const item = this.current;
    this.paused = true;
    this.token++;
    const text = item.text.slice(Math.max(0, item.charIndex || 0)).trim();
    this.queue = text
      ? [{ ...item, text, charIndex: 0, utterance: undefined }, ...this.queue]
      : this.queue.slice();
    this.current = null;
    if (this.synth && typeof this.synth.cancel === 'function') {
      try {
        this.synth.cancel();
      } catch { /* ignore */ }
    }
    this._notify();
    return true;
  }

  resume () {
    if (!this.supported || !this.paused) return false;
    this.paused = false;
    if (!this.current && this.queue.length > 0) this._speakNext(this.token);
    this._notify();
    return true;
  }
}

function getDefaultRecognition () {
  if (typeof window === 'undefined') return null;
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

export function recognitionSupported () {
  return Boolean(getDefaultRecognition());
}

// Optional spoken answers. Listens for one answer and reports interim and
// final transcripts separately. Text input keeps working at the same time.
export class SpeechRecognizer {
  constructor ({ Recognition = null, lang = 'en-US', onResult = () => {}, onEnd = () => {}, onError = () => {} } = {}) {
    this.Recognition = Recognition || getDefaultRecognition();
    this.lang = lang;
    this.onResult = onResult;
    this.onEnd = onEnd;
    this.onError = onError;
    this.recognition = null;
    this.active = false;
  }

  get supported () {
    return Boolean(this.Recognition);
  }

  start () {
    if (!this.supported || this.active) return false;
    let recognition;
    try {
      recognition = new this.Recognition();
    } catch {
      return false;
    }
    recognition.lang = this.lang;
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    recognition.onresult = (event) => {
      let transcript = '';
      let isFinal = false;
      const results = event?.results || [];
      for (let i = 0; i < results.length; i++) {
        transcript += results[i]?.[0]?.transcript || '';
        if (results[i]?.isFinal) isFinal = true;
      }
      const trimmed = transcript.trim();
      if (trimmed) this.onResult(trimmed, isFinal);
    };
    recognition.onerror = (event) => {
      this.onError(event?.error || 'error');
    };
    recognition.onend = () => {
      this.active = false;
      this.recognition = null;
      this.onEnd();
    };
    this.recognition = recognition;
    this.active = true;
    try {
      recognition.start();
    } catch {
      this.active = false;
      this.recognition = null;
      return false;
    }
    return true;
  }

  stop () {
    const recognition = this.recognition;
    this.active = false;
    this.recognition = null;
    if (!recognition) return;
    try {
      recognition.abort();
    } catch { /* already stopped */ }
  }
}
