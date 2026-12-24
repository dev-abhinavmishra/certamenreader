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

  mocha.it('includes voice settings and their toggles in the defaults', () => {
    useWindow();
    const settings = getSettings();
    assert.isFalse(settings.voiceMode);
    assert.isTrue(settings.readAnswerAloud);
    assert.equal(settings.voiceURI, '');
    assert.equal(settings.voiceRate, 1);
    assert.equal(settings.voicePitch, 1);
    assert.isFalse(settings.voiceInput);
    for (const key of ['voiceMode', 'readAnswerAloud', 'voiceInput']) {
      assert.isTrue(READER_TOGGLES.some(t => t.key === key), key);
    }
  });

  mocha.it('saves a setting and tells listeners about it', () => {
    useWindow();
    const changes = [];
    onSettingsChange(event => changes.push(event.detail));
    setSetting('voiceRate', 1.25);
    assert.equal(getSettings().voiceRate, 1.25);
    assert.deepEqual(changes, [{ key: 'voiceRate', value: 1.25 }]);
  });

  mocha.it('keeps toggling settings when storage refuses writes', () => {
    useWindow(new FakeStorage({ failWrites: true }));
    const changes = [];
    onSettingsChange(event => changes.push(event.detail));
    const voiceMode = READER_TOGGLES.find(t => t.key === 'voiceMode');
    assert.doesNotThrow(() => setToggle(voiceMode, true));
    assert.deepEqual(changes, [{ key: 'voiceMode', value: true }]);
    assert.doesNotThrow(() => setSetting('voicePitch', 0.9));
  });

  mocha.it('keeps toggling query filters when storage refuses writes', () => {
    const storage = new FakeStorage({ failWrites: true });
    useWindow(storage);
    const changes = [];
    onSettingsChange(event => changes.push(event.detail));
    const standardOnly = READER_TOGGLES.find(t => t.key === 'standardOnly');
    assert.isFalse(getToggle(standardOnly));
    assert.doesNotThrow(() => setToggle(standardOnly, true));
    assert.deepEqual(changes, [{ key: 'standardOnly', value: true }]);
  });
});
