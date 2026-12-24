// Voice mode helpers: speech text cleanup, voice choice, queueing, pause and
// resume, and the optional speech recognizer. These run without a browser by
// injecting fake speech objects.

import {
  SpeechController,
  SpeechRecognizer,
  buildBonusSpeech,
  chooseVoice,
  clampSpeechPitch,
  clampSpeechRate,
  cleanSpeechText,
  sortVoicesForMenu
} from '../client/utilities/speech.js';

import { assert } from 'chai';
import mocha from 'mocha';

const VOICES = [
  { name: 'Samantha', lang: 'en-US', voiceURI: 'Samantha', default: true },
  { name: 'Thomas', lang: 'fr-FR', voiceURI: 'Thomas', default: false },
  { name: 'Daniel', lang: 'en-GB', voiceURI: 'Daniel', default: false }
];

class FakeUtterance {
  constructor (text) {
    this.text = text;
    this.rate = 1;
    this.pitch = 1;
    this.voice = null;
    this.lang = '';
  }
}

class FakeSynth {
  constructor (voices = VOICES) {
    this.voices = voices;
    this.spoken = [];
    this.cancelled = 0;
  }

  getVoices () { return this.voices; }
  speak (utterance) { this.spoken.push(utterance); }
  cancel () { this.cancelled++; }
  finish (utterance = this.spoken[this.spoken.length - 1]) { utterance.onend?.({}); }
}

class FakeRecognition {
  constructor () { FakeRecognition.last = this; }
  start () { this.started = true; }
  abort () { this.aborted = true; }
}

mocha.describe('voice text helpers', () => {
  mocha.it('strips HTML and entities for speech', () => {
    assert.equal(cleanSpeechText('<p>Who <b>wrote</b>&nbsp;the <i>Aeneid</i>&amp; more?</p>'), 'Who wrote the Aeneid & more?');
    assert.equal(cleanSpeechText(null), '');
  });

  mocha.it('clamps rate and pitch to supported ranges', () => {
    assert.equal(clampSpeechRate(3), 2);
    assert.equal(clampSpeechRate(0.1), 0.5);
    assert.equal(clampSpeechRate('nope'), 1);
    assert.equal(clampSpeechPitch(5), 1.5);
    assert.equal(clampSpeechPitch(0), 0.5);
    assert.equal(clampSpeechPitch(undefined), 1);
  });

  mocha.it('reads the leadin only before the first bonus part', () => {
    const bonus = { leadin: 'Name these things.', parts: ['<b>One</b>', 'Two'] };
    assert.equal(buildBonusSpeech(bonus, 0), 'Name these things. Bonus part 1. One');
    assert.equal(buildBonusSpeech(bonus, 1), 'Bonus part 2. Two');
    assert.equal(buildBonusSpeech(bonus, 5), '');
  });

  mocha.it('chooses the saved voice, then an English default, then the first voice', () => {
    assert.equal(chooseVoice(VOICES, 'Daniel').name, 'Daniel');
    assert.equal(chooseVoice(VOICES, 'missing').name, 'Samantha');
    assert.equal(chooseVoice([VOICES[1], { name: 'Voice', lang: 'la', default: false }], '').name, 'Thomas');
    assert.equal(chooseVoice([], 'Daniel'), null);
  });

  mocha.it('puts English voices first in the menu', () => {
    assert.deepEqual(sortVoicesForMenu(VOICES).map(v => v.name), ['Daniel', 'Samantha', 'Thomas']);
  });
});

mocha.describe('SpeechController', () => {
  mocha.it('sets rate, pitch and voice from settings and queues in order', () => {
    const synth = new FakeSynth();
    const settings = { voiceURI: 'Daniel', voiceRate: 1.5, voicePitch: 0.8 };
    const speech = new SpeechController({ synth, Utterance: FakeUtterance, settings });

    assert.isTrue(speech.enqueue('<p>First tossup.</p>'));
    assert.isTrue(speech.enqueue('Second tossup.'));
    assert.lengthOf(synth.spoken, 1);
    assert.equal(synth.spoken[0].text, 'First tossup.');
    assert.equal(synth.spoken[0].rate, 1.5);
    assert.equal(synth.spoken[0].pitch, 0.8);
    assert.equal(synth.spoken[0].voice.name, 'Daniel');

    synth.finish();
    assert.lengthOf(synth.spoken, 2);
    assert.equal(synth.spoken[1].text, 'Second tossup.');
    synth.finish();
    assert.isFalse(speech.speaking);
  });

  mocha.it('speak() replaces the queue and cancels old speech', () => {
    const synth = new FakeSynth();
    const speech = new SpeechController({ synth, Utterance: FakeUtterance });
    speech.enqueue('Old one.');
    speech.enqueue('Old two.');
    assert.isTrue(speech.speak('Fresh question.'));
    assert.equal(synth.cancelled, 1);
    assert.equal(synth.spoken[synth.spoken.length - 1].text, 'Fresh question.');
    synth.finish(synth.spoken[synth.spoken.length - 1]);
    assert.lengthOf(synth.spoken, 2, 'queued old text was dropped');
  });

  mocha.it('stop() cancels speech and ignores late callbacks', () => {
    const synth = new FakeSynth();
    const speech = new SpeechController({ synth, Utterance: FakeUtterance });
    speech.enqueue('Tossup.');
    const utterance = synth.spoken[0];
    speech.stop();
    assert.equal(synth.cancelled, 1);
    assert.isFalse(speech.speaking);
    utterance.onend();
    assert.lengthOf(synth.spoken, 1, 'stopped speech does not restart');
    utterance.onerror({ error: 'interrupted' });
    assert.lengthOf(synth.spoken, 1);
  });

  mocha.it('pause() keeps the reader position and resume() reads the rest', () => {
    const synth = new FakeSynth();
    const speech = new SpeechController({ synth, Utterance: FakeUtterance });
    speech.enqueue('One two three four');
    const first = synth.spoken[0];
    first.onboundary({ charIndex: 8 });
    assert.isTrue(speech.pause());
    assert.isTrue(speech.isPaused);
    assert.equal(synth.cancelled, 1);
    assert.isTrue(speech.resume());
    assert.isFalse(speech.isPaused);
    assert.equal(synth.spoken[1].text, 'three four');
  });

  mocha.it('reports unsupported browsers without throwing', () => {
    const speech = new SpeechController({ synth: null });
    assert.isFalse(speech.supported);
    assert.isFalse(speech.speak('Hello.'));
    assert.isFalse(speech.pause());
    assert.isFalse(speech.resume());
    speech.stop();
  });
});

mocha.describe('SpeechRecognizer', () => {
  mocha.it('reports interim and final transcripts', () => {
    const results = [];
    const recognizer = new SpeechRecognizer({
      Recognition: FakeRecognition,
      onResult: (text, isFinal) => results.push({ text, isFinal })
    });
    assert.isTrue(recognizer.supported);
    assert.isTrue(recognizer.start());
    const recognition = FakeRecognition.last;
    assert.isTrue(recognition.started);
    assert.isTrue(recognition.interimResults);

    recognition.onresult({
      results: [
        Object.assign([{ transcript: 'Cic' }], { isFinal: false })
      ]
    });
    recognition.onresult({
      results: [
        Object.assign([{ transcript: 'Cicero' }], { isFinal: true })
      ]
    });
    assert.deepEqual(results, [
      { text: 'Cic', isFinal: false },
      { text: 'Cicero', isFinal: true }
    ]);

    recognizer.stop();
    assert.isTrue(recognition.aborted);
    assert.isFalse(recognizer.active);
  });

  mocha.it('is unsupported when the browser has no speech recognition', () => {
    const recognizer = new SpeechRecognizer();
    assert.isFalse(recognizer.supported);
    assert.isFalse(recognizer.start());
  });
});
