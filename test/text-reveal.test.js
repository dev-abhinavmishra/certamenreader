// The smooth letter-by-letter reveal is only for toss-up question text.
// Everything else must render instantly.

import assert from 'node:assert/strict';
import mocha from 'mocha';
import { shouldAnimateText, TEXT_REVEAL_KINDS } from '../client/utilities/text-reveal.js';

mocha.describe('text reveal rule', () => {
  mocha.it('animates the toss-up question text', () => {
    assert.equal(shouldAnimateText(TEXT_REVEAL_KINDS.TOSSUP_QUESTION, { reducedMotion: false }), true);
  });

  mocha.it('renders bonus question text instantly', () => {
    assert.equal(shouldAnimateText(TEXT_REVEAL_KINDS.BONUS_QUESTION, { reducedMotion: false }), false);
  });

  mocha.it('renders official answers, reveal answers and MCQ answers instantly', () => {
    assert.equal(shouldAnimateText(TEXT_REVEAL_KINDS.ANSWER, { reducedMotion: false }), false);
    assert.equal(shouldAnimateText(TEXT_REVEAL_KINDS.REVEAL_ANSWER, { reducedMotion: false }), false);
    assert.equal(shouldAnimateText(TEXT_REVEAL_KINDS.MCQ_ANSWER, { reducedMotion: false }), false);
  });

  mocha.it('renders history text instantly', () => {
    assert.equal(shouldAnimateText(TEXT_REVEAL_KINDS.HISTORY, { reducedMotion: false }), false);
  });

  mocha.it('renders at once when reduced motion is on, even for the toss-up question', () => {
    assert.equal(shouldAnimateText(TEXT_REVEAL_KINDS.TOSSUP_QUESTION, { reducedMotion: true }), false);
    assert.equal(shouldAnimateText(TEXT_REVEAL_KINDS.BONUS_QUESTION, { reducedMotion: true }), false);
  });

  mocha.it('renders unknown or missing kinds instantly', () => {
    assert.equal(shouldAnimateText('', { reducedMotion: false }), false);
    assert.equal(shouldAnimateText(undefined, { reducedMotion: false }), false);
  });
});
