// Shared voice controls UI: saved voice lookup, sample button, and the
// fallback shown when the browser has no speech synthesis.

import { JSDOM } from 'jsdom';
import { mountVoiceControls } from '../client/utilities/voice-controls.js';
import { SETTINGS_KEY } from '../client/utilities/reader-settings.js';

import { assert } from 'chai';
import mocha from 'mocha';

const VOICES = [
  { name: 'Daniel', lang: 'en-GB', voiceURI: 'Daniel-uri', default: false },
  { name: 'Samantha', lang: 'en-US', voiceURI: 'Samantha-uri', default: true }
];

function makeDom () {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  return dom;
}

function fakeSynth () {
  return {
    getVoices: () => VOICES,
    speak: () => {},
    cancel: () => {},
    addEventListener: () => {}
  };
}

mocha.describe('voice controls', () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;

  mocha.afterEach(() => {
    globalThis.window = originalWindow;
    globalThis.document = originalDocument;
  });

  mocha.it('selects a saved voice even when the saved value is its name', () => {
    const dom = makeDom();
    dom.window.speechSynthesis = fakeSynth();
    dom.window.SpeechSynthesisUtterance = class {};
    dom.window.SpeechRecognition = class {};
    dom.window.localStorage.setItem(SETTINGS_KEY, JSON.stringify({ voiceURI: 'Daniel' }));

    let previews = 0;
    const root = dom.window.document.getElementById('root');
    mountVoiceControls(root, { showActions: true, onPreview: () => previews++ });

    const select = root.querySelector('[data-voice="select"]');
    assert.equal(select.value, 'Daniel-uri');
    assert.isFalse(select.disabled);
    assert.isTrue(root.querySelector('[data-voice="note"]').hidden);

    root.querySelector('[data-voice="test"]').click();
    assert.equal(previews, 1);
  });

  mocha.it('disables the controls and explains when speech is unavailable', () => {
    const dom = makeDom();
    const root = dom.window.document.getElementById('root');
    mountVoiceControls(root, { showActions: true, onRepeat: () => {}, onStop: () => {} });

    const note = root.querySelector('[data-voice="note"]');
    assert.isFalse(note.hidden);
    assert.include(note.textContent, 'does not support speech synthesis');
    for (const name of ['select', 'rate', 'pitch', 'test', 'repeat', 'stop']) {
      assert.isTrue(root.querySelector(`[data-voice="${name}"]`).disabled, name);
    }
  });
});
