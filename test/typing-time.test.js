// Typed answer time scales with the length of the official answer (main answer
// only, not the ALSO ACCEPT text). The base window covers base * 3 characters;
// each extra 3 characters adds one second.
import {
  answerTextForTyping,
  soloAnswerSeconds,
  soloBonusSeconds,
  typingSecondsForAnswer
} from '../client/utilities/science-bowl-rules.js';

import { assert } from 'chai';
import mocha from 'mocha';

mocha.describe('typed answer time scaling', () => {
  mocha.it('measures only the main answer text', () => {
    assert.equal(answerTextForTyping('NORTH STAR (ACCEPT: POLARIS or ALPHA URSA MINORIS)'), 'NORTH STAR');
    assert.equal(answerTextForTyping('NITROGEN (ACCEPT: N2 )'), 'NITROGEN');
    assert.equal(answerTextForTyping('ANSWER: <b>red blood cell</b>'), 'red blood cell');
  });

  mocha.it('keeps the 2 s base for short toss-up answers and adds time for long ones', () => {
    assert.equal(typingSecondsForAnswer('NITROGEN', 2), 3); // 8 chars: 2 covered + 1 extra
    assert.equal(typingSecondsForAnswer('DNA', 2), 2);
    assert.equal(typingSecondsForAnswer('NORTH STAR', 2), 3);
    assert.equal(typingSecondsForAnswer('ALPHA URSA MINORIS', 2), 6);
  });

  mocha.it('gives bonus parts more time based on their own answer length', () => {
    assert.equal(typingSecondsForAnswer('RED', 20), 20);
    assert.equal(typingSecondsForAnswer('MITOCHONDRIA', 20), 20);
    assert.equal(typingSecondsForAnswer('ENDOPLASMIC RETICULUM', 20), 20);
    assert.equal(typingSecondsForAnswer('THE ENDOPLASMIC RETICULUM SYNTHESIZES PROTEINS AND LIPIDS IN EUKARYOTIC CELLS', 20), 23);
  });

  mocha.it('uses automatic timing by default and fixed windows when selected', () => {
    assert.equal(soloAnswerSeconds({}, 'NORTH STAR'), 3);
    assert.equal(soloAnswerSeconds({ answerTimingMode: 'fixed' }, 'NORTH STAR'), 2);
    assert.equal(soloAnswerSeconds({ typeToAnswer: false }, 'NORTH STAR'), 2);
    assert.equal(soloBonusSeconds({}, 'THE ENDOPLASMIC RETICULUM SYNTHESIZES PROTEINS AND LIPIDS IN EUKARYOTIC CELLS'), 23);
    assert.equal(soloBonusSeconds({ answerTimingMode: 'fixed' }, 'THE ENDOPLASMIC RETICULUM SYNTHESIZES PROTEINS AND LIPIDS IN EUKARYOTIC CELLS'), 20);
  });
});
