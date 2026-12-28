// Reader settings persistence. These tests replace window with a small fake so
// they can check both a working storage and a storage that refuses writes.

import {
  READER_TOGGLES,
  getSettings,
  getToggle,
  onSettingsChange,
  setSetting,
  setToggle
} from '../client/utilities/reader-settings.js';

import { assert } from 'chai';
import mocha from 'mocha';

class FakeStorage {
  constructor ({ failWrites = false } = {}) {
    this.failWrites = failWrites;
    this.data = new Map();
  }

  getItem (key) {
    return this.data.has(key) ? this.data.get(key) : null;
  }

  setItem (key, value) {
    if (this.failWrites) throw new Error('QuotaExceededError');
    this.data.set(key, String(value));
  }

  removeItem (key) {
    this.data.delete(key);
  }
}

class FakeWindow extends EventTarget {
  constructor (storage) {
    super();
    this.localStorage = storage;
  }
}

function useWindow (storage = new FakeStorage()) {
  const win = new FakeWindow(storage);
  globalThis.window = win;
  return win;
}

mocha.describe('reader settings', () => {
  const originalWindow = globalThis.window;

  mocha.afterEach(() => {
    globalThis.window = originalWindow;
  });

  mocha.it('has no speech settings in the defaults or toggles', () => {
    useWindow();
    const settings = getSettings();
    for (const key of ['voiceMode', 'readAnswerAloud', 'voiceURI', 'voiceRate', 'voicePitch', 'voiceInput']) {
      assert.notProperty(settings, key);
      assert.isFalse(READER_TOGGLES.some(t => t.key === key), key);
    }
  });

  mocha.it('saves a setting and tells listeners about it', () => {
    useWindow();
    const changes = [];
    onSettingsChange(event => changes.push(event.detail));
    setSetting('lockoutSeconds', 6);
    assert.equal(getSettings().lockoutSeconds, 6);
    assert.deepEqual(changes, [{ key: 'lockoutSeconds', value: 6 }]);
  });

  mocha.it('keeps toggling settings when storage refuses writes', () => {
    useWindow(new FakeStorage({ failWrites: true }));
    const changes = [];
    onSettingsChange(event => changes.push(event.detail));
    const rebuzz = READER_TOGGLES.find(t => t.key === 'rebuzz');
    assert.doesNotThrow(() => setToggle(rebuzz, true));
    assert.deepEqual(changes, [{ key: 'rebuzz', value: true }]);
    assert.doesNotThrow(() => setSetting('lockoutSeconds', 4));
  });

  mocha.it('removes the standard-format toggle and defaults to regular grading with automatic typing time', () => {
    useWindow();
    const settings = getSettings();
    assert.equal(settings.gradingMode, 'regular');
    assert.equal(settings.answerTimingMode, 'auto');
    assert.isUndefined(READER_TOGGLES.find(t => t.key === 'standardOnly'));
  });

  mocha.it('drops a legacy saved scoring switch from persisted settings', () => {
    const storage = new FakeStorage();
    storage.data.set('singleplayer-tossup-settings', JSON.stringify({ scoring: false, readingSpeed: 75 }));
    useWindow(storage);
    const settings = getSettings();
    assert.notProperty(settings, 'scoring');
    assert.equal(settings.readingSpeed, 75);
    setSetting('readingSpeed', 80);
    assert.notProperty(JSON.parse(storage.getItem('singleplayer-tossup-settings')), 'scoring');
  });

  mocha.it('keeps changing query-filter style toggles when storage refuses writes', () => {
    const storage = new FakeStorage({ failWrites: true });
    useWindow(storage);
    const changes = [];
    onSettingsChange(event => changes.push(event.detail));
    const showHistory = READER_TOGGLES.find(t => t.key === 'showHistory');
    assert.isTrue(getToggle(showHistory));
    assert.doesNotThrow(() => setToggle(showHistory, false));
    assert.deepEqual(changes, [{ key: 'showHistory', value: false }]);
  });
});
