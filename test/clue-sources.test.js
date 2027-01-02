import { describeSources, sourceHash } from '../lib/clue-sources.js';
import { splitClues } from '../lib/clue-split.js';

import { assert } from 'chai';
import mocha from 'mocha';

const { describe, it } = mocha;

const tossup = { question: 'Who fled to Caere, and was the last king of Rome?', answer: 'Tarquinius Superbus' };
const record = q => ({ textHash: sourceHash(q), clues: [{ start: 0, end: 18, sources: [{ book: 'tripp', page: '545' }, { book: 'ward-heichelheim', page: '65–66' }] }, { start: 18, end: 49, sources: [] }] });

describe('clue sources', () => {
  it('lists each clue with its book and page', () => {
    assert.deepEqual(describeSources(tossup, record(tossup)), [
      { text: 'Who fled to Caere,', sources: ['Tripp, Handbook of Classical Mythology, p. 545', 'Ward, Heichelheim & Yeo, A History of the Roman People, pp. 65–66'] },
      { text: 'and was the last king of Rome?', sources: [] }
    ]);
  });

  it('hides sources once the question or its answer is corrected', () => {
    const saved = record(tossup);
    assert.isNull(describeSources({ ...tossup, answer: 'Tarquin' }, saved));
    assert.isNull(describeSources({ ...tossup, question: 'Who fled to Gabii?' }, saved));
    assert.isNull(describeSources(tossup, undefined));
  });

  it('numbers bonus parts', () => {
    const bonus = { leadin: '', parts: ['Who was his wife?'], answers: ['Tullia'] };
    const saved = { textHash: sourceHash(bonus), clues: [{ part: 0, sources: [{ book: 'livy-1', pdfPage: 12 }] }] };
    assert.deepEqual(describeSources(bonus, saved), [{ part: 0, sources: ['Livy, History of Rome, Book I, unnumbered page (PDF page 12)'] }]);
  });

  it('splits a question without losing any of it', () => {
    const clues = splitClues(tossup.question, () => 5);
    assert.equal(clues[0].start, 0);
    assert.equal(clues.at(-1).end, tossup.question.length);
    clues.slice(1).forEach((c, i) => assert.equal(c.start, clues[i].end));
  });
});
