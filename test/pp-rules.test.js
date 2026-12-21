import { celerityAt, gradeTossupAnswer, passageQuestionStart, ppBlockReason } from '../lib/pp-rules.js';

import { assert } from 'chai';
import mocha from 'mocha';

const CICERO = 'Listen carefully to the following passage from Cicero, which I will read twice, and answer the question that follows in English: ' +
  'Et quoniam L. Torquātus, meus familiāris ac necessārius, iūdicēs, existimāvit, sī nostram in accūsātiōne suā necessitūdinem familiāritātemque violasset, ' +
  'aliquid sē dē auctōritāte meae dēfensiōnis posse dētrahere. The question: Whom is Cicero addressing here?';
const EPITAPH = 'Listen to the following adapted epitaph, which I will read twice, then answer the questions that follow in LATIN: ' +
  'Hīc iacet Optātus, īnfāns pietātis nōbilis, cui precor ut cinerēs sint līlia sintque rōsae, terraque, quae māter nunc est, sibi sit levis, ōrō. ' +
  'Q. Fabius hoc sepulchrum cōnstituit. Q: Quālis īnfāns fuit Optātus?';
const ASKS_FIRST = 'Whom does Suetonius describe in the following adapted passage? Quīdam eum captum esse existimant, et inter fīnem secundī Punicī bellī ' +
  'et initium tertiī nātus et mortuus est; Rōmae vīxit cum Scīpiōne Africānō et Gāiō Laeliō. Scrīpsit cōmoediās sex.';

const correct = { isCorrect: true, selfGraded: false, seenBefore: false, privateSet: false };

mocha.describe('pp-rules', () => {
  mocha.describe('passageQuestionStart', () => {
    mocha.it('finds "The question:" after the passage', () => {
      assert.equal(passageQuestionStart(CICERO), CICERO.indexOf('The question:'));
    });
    mocha.it('finds "Q:" and ignores "Q." (Quintus) inside the passage', () => {
      assert.equal(passageQuestionStart(EPITAPH), EPITAPH.indexOf('Q: Quālis'));
    });
    mocha.it('ignores tossups that ask before the passage', () => {
      assert.isNull(passageQuestionStart(ASKS_FIRST));
    });
    mocha.it('ignores ordinary tossups', () => {
      assert.isNull(passageQuestionStart('Which emperor built a wall across northern Britain?'));
    });
  });

  mocha.describe('ppBlockReason', () => {
    mocha.it('blocks a passage buzz before the question', () => {
      assert.equal(ppBlockReason({ ...correct, buzzpointIndex: 16, questionText: CICERO }), 'before-question');
    });
    mocha.it('allows a passage buzz once the question is being read', () => {
      const at = CICERO.indexOf('addressing');
      assert.isNull(ppBlockReason({ ...correct, buzzpointIndex: at, questionText: CICERO }));
    });
    mocha.it('allows an early buzz on an ordinary tossup', () => {
      assert.isNull(ppBlockReason({ ...correct, buzzpointIndex: 5, questionText: ASKS_FIRST }));
    });
    mocha.it('blocks self-graded, replays, private sets, and missing buzz points', () => {
      const q = { buzzpointIndex: 5, questionText: ASKS_FIRST };
      assert.equal(ppBlockReason({ ...correct, ...q, selfGraded: true }), 'self-graded');
      assert.equal(ppBlockReason({ ...correct, ...q, seenBefore: true }), 'replay');
      assert.equal(ppBlockReason({ ...correct, ...q, privateSet: true }), 'private');
      assert.equal(ppBlockReason({ ...correct, questionText: ASKS_FIRST }), 'no-buzzpoint');
      assert.equal(ppBlockReason({ ...correct, ...q, isCorrect: false }), 'incorrect');
    });
  });

  mocha.describe('gradeTossupAnswer', () => {
    const tossup = { answer: 'Pyrrhus', category: 'Roman History' };
    mocha.it('accepts the answer and near-misses the reader accepts', () => {
      assert.isTrue(gradeTossupAnswer(tossup, 'pyrrhus'));
      assert.isTrue(gradeTossupAnswer({ answer: 'Marcus Aurelius' }, 'marcus aurelus'));
    });
    mocha.it('rejects wrong, empty and punctuation-only answers', () => {
      assert.isFalse(gradeTossupAnswer(tossup, 'Hannibal'));
      assert.isFalse(gradeTossupAnswer(tossup, ''));
      assert.isFalse(gradeTossupAnswer(tossup, '.'));
      assert.isFalse(gradeTossupAnswer(tossup, undefined));
    });
  });

  mocha.describe('celerityAt', () => {
    mocha.it('is the share of the text not yet read', () => {
      assert.equal(celerityAt(0, 'abcd'), 1);
      assert.equal(celerityAt(3, 'abcd'), 0.25);
      assert.equal(celerityAt(9, 'abcd'), 0);
      assert.isNull(celerityAt(undefined, 'abcd'));
    });
  });
});
