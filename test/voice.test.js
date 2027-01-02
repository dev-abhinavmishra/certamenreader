// Voice mode helpers: speech text cleanup, pronunciation rules, voice choice,
// queueing, pause and resume, tossup splitting and the optional speech
// recognizer. These run without a browser by injecting fake speech objects.

import {
  SpeechController,
  SpeechRecognizer,
  SPEECH_PAUSE_MS,
  buildBonusSpeech,
  chooseVoice,
  clampSpeechPitch,
  clampSpeechRate,
  cleanSpeechText,
  formatAnswerForSpeech,
  numberToWords,
  ordinalWord,
  prepareSpeechText,
  resumeSpeechIndex,
  sortVoicesForMenu,
  splitTossupSpeech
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

function createTimers () {
  let now = 0;
  let nextId = 0;
  const timers = new Map();
  return {
    setTimeout (fn, ms) {
      const id = ++nextId;
      timers.set(id, { fn, at: now + ms });
      return id;
    },
    clearTimeout (id) { timers.delete(id); },
    advance (ms) {
      now += ms;
      const due = [...timers.entries()]
        .filter(([, timer]) => timer.at <= now)
        .sort((a, b) => a[1].at - b[1].at);
      for (const [id, timer] of due) {
        if (!timers.has(id)) continue;
        timers.delete(id);
        timer.fn();
      }
    },
    get pending () { return timers.size; }
  };
}

mocha.describe('voice text helpers', () => {
  mocha.it('strips HTML and entities for speech', () => {
    assert.equal(cleanSpeechText('<p>Who <b>wrote</b>&nbsp;the <i>Aeneid</i>&amp; more?</p>'), 'Who wrote the Aeneid & more?');
    assert.equal(cleanSpeechText('A &#39;B&#39; &mdash; C'), "A 'B' — C");
    assert.equal(cleanSpeechText('The 1<sup>st</sup> of May &rarr; Rome'), 'The 1st of May → Rome');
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

mocha.describe('pronunciation rules', () => {
  mocha.it('says symbols and arrows as words, and turns & into and', () => {
    assert.equal(prepareSpeechText('A &amp; B → C + D = E; 50% and 45°'), 'A and B to C plus D equals E; 50 percent and 45 degrees');
    assert.equal(prepareSpeechText('Rome ← Carthage ↔ Greece'), 'Rome from Carthage and Greece');
    assert.equal(prepareSpeechText('Rome -> Carthage'), 'Rome to Carthage');
  });

  mocha.it('expands abbreviations and dates', () => {
    assert.equal(
      prepareSpeechText('see p. 42, e.g. Livy, vs. Sallust, etc.'),
      'see page 42, for example Livy, versus Sallust, et cetera'
    );
    assert.equal(
      prepareSpeechText('He was born b. 100 B.C. and died d. 44 B.C.'),
      'He was born born 100 B C and died died 44 B C.'
    );
    assert.equal(prepareSpeechText('In 44 BC, Rome changed.'), 'In 44 B C, Rome changed.');
    assert.equal(prepareSpeechText('In 44 B.C.E., Rome changed.'), 'In 44 B C E, Rome changed.');
    assert.equal(prepareSpeechText('In A.D. 79, Vesuvius erupted.'), 'In A D 79, Vesuvius erupted.');
    assert.equal(
      prepareSpeechText('In 44 B.C. he left, and in 44 B.C. He returned.'),
      'In 44 B C he left, and in 44 B C. He returned.'
    );
  });

  mocha.it('reads scores and number ranges with "to"', () => {
    assert.equal(prepareSpeechText('The score was 3–2; Rome won 5-4.'), 'The score was 3 to 2; Rome won 5 to 4.');
    assert.equal(prepareSpeechText('The years 509–27 B.C. matter.'), 'The years 509 to 27 B C matter.');
  });

  mocha.it('reads Roman numerals as cardinals after keywords and ordinals after names', () => {
    assert.equal(prepareSpeechText('In book IV of the Aeneid, Dido appears.'), 'In book four of the Uh-nee-id, Dido appears.');
    assert.equal(prepareSpeechText('Chapter XII has a map.'), 'Chapter twelve has a map.');
    assert.equal(prepareSpeechText('World War II ended.'), 'World War two ended.');
    assert.equal(prepareSpeechText('Louis XIV reigned; Henry VIII had six wives.'), 'Louis the fourteenth reigned; Henry the eighth had six wives.');
    assert.equal(prepareSpeechText('Pope Leo XIII wrote it.'), 'Pope Leo the thirteenth wrote it.');
    assert.equal(prepareSpeechText('Louis I was king.'), 'Louis the first was king.');
    assert.equal(prepareSpeechText('Louis I.'), 'Louis the first.');
    assert.equal(prepareSpeechText('Marcus I think so.'), 'Marcus I think so.');
  });

  mocha.it('does not mistake common all-caps words for Roman numerals', () => {
    assert.equal(prepareSpeechText('MIX the paint in Washington DC and see a MD.'), 'Mix the paint in Washington D C and see a M D.');
    assert.equal(prepareSpeechText('The IV is a Roman numeral.'), 'The four is a Roman numeral.');
  });

  mocha.it('normalises all-caps text and spells acronyms', () => {
    assert.equal(
      prepareSpeechText('THE ROMANS DESTROYED CARTHAGE IN 146 B.C.'),
      'The Romans Destroyed Carthage In 146 B C.'
    );
    assert.equal(prepareSpeechText('S.P.Q.R. stands for Senatus Populusque Romanus.'), 'S P Q R stands for Senatus Populusque Romanus.');
    assert.equal(prepareSpeechText('The USA and the NJC met.'), 'The U S A and the N J C met.');
  });

  mocha.it('reads parenthetical asides with pauses and skips pronunciation guides', () => {
    assert.equal(prepareSpeechText('The prophetess (KIK-eh-roh) lived in Cumae.'), 'The prophetess lived in Cumae.');
    assert.equal(prepareSpeechText('The poet (also called Naso) wrote.'), 'The poet, also called Naso, wrote.');
    assert.equal(prepareSpeechText('The answer is (C) per the note.'), 'The answer is, C, per the note.');
  });

  mocha.it('respell Latin words with macrons and known names', () => {
    assert.equal(prepareSpeechText('Cūstōdīre and cui; pulchrā.'), 'Custodire and kwi; pulkra.');
    assert.equal(prepareSpeechText('Calliope, Clio, and Thucydides.'), 'Kuh-lye-uh-pee, Kly-oh, and Thoo-sid-ih-deez.');
    assert.equal(prepareSpeechText('Veni, vidi, vici.'), 'Way-nee, wee-dee, wee-kee.');
  });

  mocha.it('is idempotent, so prepared answer text can be spoken again', () => {
    const once = prepareSpeechText('Louis XIV won 3-2 in 44 B.C. Who won?');
    assert.equal(prepareSpeechText(once), once);
  });

  mocha.it('formats answers for speech without directives or braces', () => {
    assert.equal(formatAnswerForSpeech('<b>Marcus Tullius Cicero</b> [prompt on Tully]'), 'Marcus Tullius Cicero');
    assert.equal(formatAnswerForSpeech('{Hide / Skin}'), 'Hide');
    assert.equal(
      formatAnswerForSpeech('Patriam {(Prō)Tegere / Dēfendere} Melius (Est) [Accept Equivalents]'),
      'Patriam ProTegere Melius, Est'
    );
    assert.equal(formatAnswerForSpeech('ANSWER: Caesar'), 'Caesar');
  });

  mocha.it('turns numbers into words, including ordinals', () => {
    assert.equal(numberToWords(44), 'forty-four');
    assert.equal(numberToWords(3999), 'three thousand nine hundred ninety-nine');
    assert.equal(ordinalWord(14), 'fourteenth');
    assert.equal(ordinalWord(49), 'forty-ninth');
    assert.equal(ordinalWord(100), 'one hundredth');
  });
});

mocha.describe('tossup speech splitting', () => {
  mocha.it('puts a pause between the statement and the question', () => {
    const chunks = splitTossupSpeech('In book IV of the Aeneid, Dido addresses Aeneas. Who is the queen of Carthage?');
    assert.deepEqual(chunks, [
      { text: 'In book four of the Uh-nee-id, Dido addresses Uh-nee-us.', pauseAfterMs: SPEECH_PAUSE_MS },
      { text: 'Who is the queen of Carthage?', pauseAfterMs: 0 }
    ]);
  });

  mocha.it('keeps a tossup that asks in one sentence in one chunk', () => {
    assert.deepEqual(splitTossupSpeech('Who was the first king of Rome?'), [
      { text: 'Who was the first king of Rome?', pauseAfterMs: 0 }
    ]);
  });

  mocha.it('splits after a date ending in B.C.', () => {
    const chunks = splitTossupSpeech('He died in 44 B.C. Who was the first Roman emperor?');
    assert.lengthOf(chunks, 2);
    assert.equal(chunks[0].text, 'He died in 44 B C.');
    assert.equal(chunks[1].text, 'Who was the first Roman emperor?');
  });

  mocha.it('does not split a sentence at A.D. before a year', () => {
    const chunks = splitTossupSpeech('In A.D. 79, Vesuvius erupted. Who was emperor?');
    assert.lengthOf(chunks, 2);
    assert.equal(chunks[0].text, 'In A D 79, Vesuvius erupted.');
    assert.equal(chunks[1].text, 'Who was emperor?');
  });

  mocha.it('returns no chunks for empty text', () => {
    assert.deepEqual(splitTossupSpeech(''), []);
    assert.deepEqual(splitTossupSpeech(null), []);
  });

  mocha.it('finds the start of the word a pause lands in', () => {
    assert.equal(resumeSpeechIndex('One two three four', 8), 8);
    assert.equal(resumeSpeechIndex('One two three four', 10), 8);
    assert.equal(resumeSpeechIndex('One two three four', 7), 8);
    assert.equal(resumeSpeechIndex('One two three four', 0), 0);
    assert.equal(resumeSpeechIndex('One two three four', 999), 18);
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

  mocha.it('pause() backs up to the start of a word split by a boundary', () => {
    const synth = new FakeSynth();
    const speech = new SpeechController({ synth, Utterance: FakeUtterance });
    speech.enqueue('One two three four');
    synth.spoken[0].onboundary({ charIndex: 10 });
    speech.pause();
    speech.resume();
    assert.equal(synth.spoken[1].text, 'three four');
  });

  mocha.it('does not start queued text while paused', () => {
    const synth = new FakeSynth();
    const speech = new SpeechController({ synth, Utterance: FakeUtterance });
    speech.enqueue('One two three four');
    synth.spoken[0].onboundary({ charIndex: 8 });
    speech.pause();
    speech.enqueue('Extra words');
    assert.lengthOf(synth.spoken, 1);
    speech.resume();
    assert.equal(synth.spoken[1].text, 'three four');
    synth.finish();
    assert.equal(synth.spoken[2].text, 'Extra words');
  });

  mocha.it('continues the queue when the browser cancels speech on its own', () => {
    const synth = new FakeSynth();
    const speech = new SpeechController({ synth, Utterance: FakeUtterance });
    speech.enqueue('First.');
    speech.enqueue('Second.');
    synth.spoken[0].onerror({ error: 'canceled' });
    assert.lengthOf(synth.spoken, 2);
    assert.equal(synth.spoken[1].text, 'Second.');
    assert.isTrue(speech.speaking);
  });

  mocha.it('moves on when an utterance never reports its end', () => {
    const synth = new FakeSynth();
    const timers = createTimers();
    const speech = new SpeechController({
      synth,
      Utterance: FakeUtterance,
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout
    });
    speech.enqueue('First words.');
    speech.enqueue('Second words.');
    assert.lengthOf(synth.spoken, 1);
    timers.advance(10000);
    assert.lengthOf(synth.spoken, 2);
    assert.equal(synth.spoken[1].text, 'Second words.');
    assert.isTrue(speech.speaking);
    synth.finish();
    assert.isFalse(speech.speaking);
  });

  mocha.it('reads a tossup as two chunks with a pause between them', () => {
    const synth = new FakeSynth();
    const timers = createTimers();
    const speech = new SpeechController({
      synth,
      Utterance: FakeUtterance,
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout
    });
    assert.isTrue(speech.speakTossup('In book IV of the Aeneid, Dido appears. Who is the queen?'));
    assert.lengthOf(synth.spoken, 1);
    assert.equal(synth.spoken[0].text, 'In book four of the Uh-nee-id, Dido appears.');
    synth.finish(synth.spoken[0]);
    assert.lengthOf(synth.spoken, 1, 'question waits for the pause');
    timers.advance(SPEECH_PAUSE_MS - 1);
    assert.lengthOf(synth.spoken, 1);
    timers.advance(1);
    assert.lengthOf(synth.spoken, 2);
    assert.equal(synth.spoken[1].text, 'Who is the queen?');
  });

  mocha.it('pause during the tossup gap waits, and resume asks the question', () => {
    const synth = new FakeSynth();
    const timers = createTimers();
    const speech = new SpeechController({
      synth,
      Utterance: FakeUtterance,
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout
    });
    speech.speakTossup('Dido was queen. Who was her sister?');
    synth.finish(synth.spoken[0]);
    assert.equal(timers.pending, 1);
    assert.isTrue(speech.pause());
    assert.equal(timers.pending, 0);
    timers.advance(SPEECH_PAUSE_MS * 2);
    assert.lengthOf(synth.spoken, 1);
    speech.resume();
    assert.lengthOf(synth.spoken, 2);
    assert.equal(synth.spoken[1].text, 'Who was her sister?');
  });

  mocha.it('stop() during the tossup gap cancels the pending question', () => {
    const synth = new FakeSynth();
    const timers = createTimers();
    const speech = new SpeechController({
      synth,
      Utterance: FakeUtterance,
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout
    });
    speech.speakTossup('Dido was queen. Who was her sister?');
    synth.finish(synth.spoken[0]);
    speech.stop();
    assert.equal(timers.pending, 0);
    timers.advance(SPEECH_PAUSE_MS * 2);
    assert.lengthOf(synth.spoken, 1);
  });

  mocha.it('says why speech ended, so only a finished reading opens the mic', () => {
    const synth = new FakeSynth();
    const states = [];
    const speech = new SpeechController({
      synth,
      Utterance: FakeUtterance,
      onStateChange: state => states.push(state)
    });
    const last = () => states[states.length - 1];

    speech.enqueue('First.');
    assert.equal(last().reason, 'started');
    speech.pause();
    assert.equal(last().reason, 'paused');
    speech.resume();
    assert.equal(last().reason, 'resumed');
    speech.stop();
    assert.equal(last().reason, 'stopped');

    speech.enqueue('Second.');
    synth.finish(synth.spoken[synth.spoken.length - 1]);
    assert.isFalse(last().speaking);
    assert.equal(last().reason, 'finished');
    assert.isFalse(speech.busy);
  });

  mocha.it('stays busy through the pause between tossup chunks', () => {
    const synth = new FakeSynth();
    const timers = createTimers();
    const speech = new SpeechController({
      synth,
      Utterance: FakeUtterance,
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout
    });
    speech.speakTossup('Dido was queen. Who was her sister?');
    assert.isTrue(speech.busy);
    synth.finish(synth.spoken[0]);
    assert.isFalse(speech.speaking);
    assert.isTrue(speech.busy);
    timers.advance(SPEECH_PAUSE_MS);
    assert.lengthOf(synth.spoken, 2);
    assert.isTrue(speech.busy);
    synth.finish(synth.spoken[1]);
    assert.isFalse(speech.busy);
  });

  mocha.it('cannot resume after a stop, so the reader can speak the rest of the text', () => {
    const synth = new FakeSynth();
    const speech = new SpeechController({ synth, Utterance: FakeUtterance });
    speech.enqueue('One two three.');
    synth.spoken[0].onboundary({ charIndex: 4 });
    speech.pause();
    speech.stop();
    assert.isFalse(speech.resume());
    assert.isFalse(speech.isPaused);
    assert.isFalse(speech.busy);
  });

  mocha.it('reports unsupported browsers without throwing', () => {
    const speech = new SpeechController({ synth: null });
    assert.isFalse(speech.supported);
    assert.isFalse(speech.speak('Hello.'));
    assert.isFalse(speech.speakTossup('Hello. Who?'));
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

  mocha.it('lets a stopped session finish without ending the next one', () => {
    const recognizer = new SpeechRecognizer({ Recognition: FakeRecognition });
    recognizer.start();
    const first = FakeRecognition.last;
    recognizer.stop();
    assert.isTrue(recognizer.start());
    const second = FakeRecognition.last;
    first.onend();
    assert.isTrue(recognizer.active);
    assert.equal(recognizer.recognition, second);
  });

  mocha.it('recovers after a recognition error so it can start again', () => {
    const errors = [];
    const recognizer = new SpeechRecognizer({
      Recognition: FakeRecognition,
      onError: error => errors.push(error)
    });
    recognizer.start();
    const first = FakeRecognition.last;
    first.onerror({ error: 'not-allowed' });
    assert.deepEqual(errors, ['not-allowed']);
    assert.isFalse(recognizer.active);
    assert.isTrue(recognizer.start());
    assert.isTrue(recognizer.active);
  });
});
