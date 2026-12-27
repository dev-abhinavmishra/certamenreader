// Reader presentation for multiple-choice questions: the stem stays in the
// question, and the choices live in a separate pickable list below it.

import {
  choiceRevealWordCounts,
  createChoiceList,
  presentQuestion,
  stemWordCount
} from '../client/singleplayer/question-display.js';
import { insertTokensIntoHTML } from '../client/utilities/insert-tokens-into-html.js';

import { assert } from 'chai';
import { JSDOM } from 'jsdom';
import mocha from 'mocha';

const TOSSED = 'Which process moves Earth\'s tectonic plates? W) Photosynthesis X) Plate tectonics Y) Osmosis Z) Fermentation';

function makeReaderDom () {
  const dom = new JSDOM(`
    <div id="question-stage">
      <div class="tossup" id="question"></div>
      <div class="mc-choices" id="question-choices" hidden></div>
    </div>
  `);
  global.document = dom.window.document;
  return {
    question: dom.window.document.getElementById('question'),
    list: dom.window.document.getElementById('question-choices')
  };
}

function choiceTexts (list) {
  return [...list.querySelectorAll('.mc-choice span')].map(el => el.textContent);
}

function choiceButton (list, letter) {
  return list.querySelector(`.mc-choice[data-letter="${letter}"]`);
}

mocha.describe('reader multiple-choice presentation', () => {
  mocha.afterEach(() => {
    delete global.document;
  });

  mocha.it('shows the stem by itself and the four choices in a separate list', () => {
    const { question, list } = makeReaderDom();
    const display = presentQuestion(TOSSED, TOSSED);
    question.textContent = display.stemText;
    createChoiceList(list).set(display.choices, true);

    assert.equal(question.textContent, 'Which process moves Earth\'s tectonic plates?');
    assert.notInclude(question.textContent, 'W)');
    assert.notInclude(question.textContent, 'Fermentation');
    assert.isFalse(list.hidden);
    assert.deepEqual([...list.querySelectorAll('.mc-choice')].map(b => b.dataset.letter), ['W', 'X', 'Y', 'Z']);
    assert.deepEqual(choiceTexts(list), ['Photosynthesis', 'Plate tectonics', 'Osmosis', 'Fermentation']);
  });

  mocha.it('passes a picked choice letter to the reader only while the list is enabled', () => {
    const { list } = makeReaderDom();
    const picks = [];
    const choiceList = createChoiceList(list, { onPick: letter => picks.push(letter) });
    choiceList.set(presentQuestion(TOSSED, TOSSED).choices, true);

    choiceButton(list, 'X').click();
    assert.deepEqual(picks, ['X']);

    choiceList.setEnabled(false);
    assert.isTrue(choiceButton(list, 'Y').disabled);
    choiceButton(list, 'Y').click();
    assert.deepEqual(picks, ['X']);

    choiceList.setEnabled(true);
    assert.isFalse(choiceButton(list, 'Y').disabled);
    choiceButton(list, 'Y').click();
    assert.deepEqual(picks, ['X', 'Y']);
  });

  mocha.it('keeps the full question\'s reading time when the choices are shown separately', () => {
    const display = presentQuestion(TOSSED, TOSSED);
    const fullWords = TOSSED.split(' ').filter(Boolean).length;
    const stemWords = display.stemText.split(' ').filter(Boolean).length;

    assert.equal(stemWordCount(TOSSED, display.stemText), stemWords);
    assert.isBelow(stemWordCount(TOSSED, display.stemText), fullWords);
    assert.equal(stemWordCount('What is the SI unit of power?', 'What is the SI unit of power?'), 7);
    assert.equal(stemWordCount('Pick one: W) Alpha X) Beta Y) Gamma Z) Delta', 'Pick one:'), 2);

    const html = '<p>Pick one:</p><p>(W) Alpha<br>(X) Beta<br>(Y) Gamma<br>(Z) Delta</p>';
    const plain = 'Pick one: (W) Alpha (X) Beta (Y) Gamma (Z) Delta';
    assert.equal(stemWordCount(plain, presentQuestion(html, plain).stemText), 2);
    // If the stem does not line up with the full text, read the whole text.
    assert.equal(stemWordCount('one two', 'one three'), 2);
  });

  mocha.it('leaves short-answer questions whole and hides the choice list', () => {
    const { question, list } = makeReaderDom();
    const raw = 'What is the SI unit of power, equal to one joule per second?';
    const display = presentQuestion(raw, raw);
    question.textContent = display.stemText;
    createChoiceList(list).set(display.choices, true);

    assert.isEmpty(display.choices);
    assert.equal(question.textContent, raw);
    assert.isTrue(list.hidden);
    assert.lengthOf(list.querySelectorAll('.mc-choice'), 0);
  });

  mocha.it('handles wrapped and HTML choice formats without markup in choice text', () => {
    const { question, list } = makeReaderDom();
    const html = '<p>Pick one:</p><p>(W) Alpha<br>(X) Beta<br>(Y) Gamma<br>(Z) Delta</p>';
    const plain = 'Pick one: (W) Alpha (X) Beta (Y) Gamma (Z) Delta';
    const display = presentQuestion(html, plain);
    question.innerHTML = display.stem;
    createChoiceList(list).set(display.choices, true);

    assert.equal(display.stem, '<p>Pick one:</p>');
    assert.equal(display.stemText, 'Pick one:');
    assert.equal(question.textContent, 'Pick one:');
    assert.deepEqual(choiceTexts(list), ['Alpha', 'Beta', 'Gamma', 'Delta']);
  });

  mocha.it('replaces the list for a bonus part and hides it when the part has no choices', () => {
    const { list } = makeReaderDom();
    const choiceList = createChoiceList(list);
    const first = presentQuestion('Which base pairs with cytosine? W) Adenine X) Guanine Y) Thymine Z) Uracil', 'Which base pairs with cytosine? W) Adenine X) Guanine Y) Thymine Z) Uracil');
    choiceList.set(first.choices, true);
    assert.deepEqual(choiceTexts(list), ['Adenine', 'Guanine', 'Thymine', 'Uracil']);
    assert.lengthOf(choiceList.choices, 4);

    const second = presentQuestion('Which base pairs with adenine? W) Cytosine X) Guanine Y) Thymine Z) Uracil', 'Which base pairs with adenine? W) Cytosine X) Guanine Y) Thymine Z) Uracil');
    choiceList.set(second.choices, true);
    assert.deepEqual(choiceTexts(list), ['Cytosine', 'Guanine', 'Thymine', 'Uracil']);

    choiceList.set(presentQuestion('Name the sugar in DNA.', 'Name the sugar in DNA.').choices, true);
    assert.isTrue(list.hidden);
    assert.lengthOf(list.querySelectorAll('.mc-choice'), 0);
    assert.isEmpty(choiceList.choices);

    choiceList.set(first.choices, true);
    assert.isFalse(list.hidden);
    choiceList.clear();
    assert.isTrue(list.hidden);
    assert.lengthOf(list.querySelectorAll('.mc-choice'), 0);
    assert.isEmpty(choiceList.choices);
  });

  mocha.it('reveals choices one by one during reading and blocks unseen choices', () => {
    const dom = new JSDOM('<div id="question-choices" hidden></div>', { url: 'http://localhost/' });
    global.window = dom.window;
    global.document = dom.window.document;
    const listEl = dom.window.document.getElementById('question-choices');
    const picks = [];
    const choiceList = createChoiceList(listEl, { onPick: letter => picks.push(letter) });
    const display = presentQuestion(TOSSED, TOSSED);
    const counts = choiceRevealWordCounts(TOSSED, display.choices);

    assert.lengthOf(counts, 4);
    assert.isAtLeast(counts[0], 7);
    assert.isBelow(counts[0], counts[1]);
    assert.isBelow(counts[3], TOSSED.split(' ').filter(Boolean).length);

    choiceList.set(display.choices, true, { visibleCount: 0 });
    assert.equal(choiceList.visibleCount, 0);
    assert.lengthOf(listEl.querySelectorAll('.mc-choice'), 0);

    choiceList.setVisibleCount(1);
    assert.equal(choiceList.visibleCount, 1);
    assert.deepEqual([...listEl.querySelectorAll('.mc-choice')].map(b => b.dataset.letter), ['W']);
    choiceList.setVisibleCount(4);
    assert.lengthOf(listEl.querySelectorAll('.mc-choice'), 4);

    choiceList.set(display.choices, true, { visibleCount: 2 });
    assert.equal(choiceList.visibleCount, 2);
    assert.lengthOf(listEl.querySelectorAll('.mc-choice'), 2);
    assert.isEmpty(picks);
    delete global.window;
  });

  mocha.it('puts a buzz marker in the stem only and keeps the full question for answer checking', () => {
    const chip = '<span class="sp-buzzpoint">#</span>';
    const display = presentQuestion(TOSSED, TOSSED);
    const rendered = insertTokensIntoHTML(display.stem, display.stemText, [[10]], [` ${chip} `]);
    assert.include(rendered, chip);
    assert.notInclude(rendered, 'W)');
    assert.notInclude(rendered, 'Fermentation');
    assert.include(TOSSED, 'Z) Fermentation');

    const html = '<p>Which is the <b>largest</b> planet? W) Mars X) Venus Y) Jupiter Z) Mercury</p>';
    const plain = 'Which is the largest planet? W) Mars X) Venus Y) Jupiter Z) Mercury';
    const htmlDisplay = presentQuestion(html, plain);
    const atEnd = insertTokensIntoHTML(htmlDisplay.stem, htmlDisplay.stemText, [[htmlDisplay.stemText.length]], [` ${chip} `]);
    assert.equal(htmlDisplay.stem, '<p>Which is the <b>largest</b> planet?');
    assert.include(atEnd, '<b>largest</b>');
    assert.include(atEnd, chip);
    assert.notInclude(atEnd, 'W)');
    assert.include(html, 'W) Mars');
  });
});
