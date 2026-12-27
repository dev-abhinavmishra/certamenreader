// Multiple-choice bank checks: the correct option text passes and every wrong
// option text fails for the target item and a spread of other bank questions.

import fs from 'node:fs';
import zlib from 'node:zlib';
import checkAnswer from '../lib/answer-checker.js';
import { parseMultipleChoice } from '../client/utilities/science-bowl-rules.js';
import { assert } from 'chai';
import mocha from 'mocha';

const bank = JSON.parse(zlib.gunzipSync(fs.readFileSync(new URL('../data/nsb-sample-packets.json.gz', import.meta.url))));
const byId = new Map();
for (const set of bank.sets || []) {
  for (const packet of set.packets || []) {
    for (const q of packet.tossups || []) byId.set(`${set.key}#${packet.number}:T${q.n}`, q);
    for (const q of packet.bonuses || []) byId.set(`${set.key}#${packet.number}:B${q.tn}:${q.n}`, q);
  }
}

const QUESTION_IDS = [
  'HS-SDB-CSUB#16:T2',
  'HS-SDB-CSUB-A#16:B7:7',
  'HS-SDB-16EX-TEAMS#28:B4:4',
  'HS-S4#13:B18:18',
  'HS-S4#16:T23',
  'HS-S6#10:T14',
  'HS-S7#3:T13',
  'HS-S8#1:B3:3',
  'HS-S8#7:B5:5',
  'HS-S8#12:B17:17',
  'HS-S8#13:T13',
  'HS-S9#2:B1:1',
  'HS-S9#9:B16:16',
  'MS-S1#17:T14',
  'MS-S3#13:T15',
  'MS-S5#5:T6',
  'MS-S5#10:T11',
  'MS-S6#14:B10:10',
  'MS-S7#3:B1:1',
  'MS-S8#11:T7',
  'MS-S10#17:B2:2',
  'MS-S12#16:B6:6',
  'MS-S14#11:T9',
  'HS-SBP-MIT-2022#1:T8',
  'HS-SBP-MIT-2023#10:T11',
  'HS-SDB-05NATS#17:T21',
  'HS-S1#1:T5',
  'HS-S2#11:T19',
  'HS-S1#1:T17',
  'HS-S1#1:T19'
];

mocha.describe('multiple-choice bank answers', () => {
  mocha.it('accepts every correct option text and rejects every wrong option text', () => {
    for (const id of QUESTION_IDS) {
      const q = byId.get(id);
      assert.isDefined(q, `missing bank item ${id}`);
      const choices = parseMultipleChoice(q.q);
      assert.lengthOf(choices, 4, `${id} should have four choices`);
      const leading = String(q.a || '').trim().match(/^\(?\s*([WXYZ])\s*(?:\)|--|[.:\-–—])\s*/i);
      assert.isNotNull(leading, `${id} should name a choice letter`);
      const correct = choices.find(choice => choice.letter === leading[1].toUpperCase());
      assert.isDefined(correct, `${id} should name a real choice`);
      const correctResult = checkAnswer(q.a, correct.text, { question: q.q });
      assert.equal(correctResult.directive, 'accept',
        `${id} should accept correct choice ${correct.letter}) ${correct.text}`);
      for (const choice of choices) {
        if (choice.letter === correct.letter) continue;
        const result = checkAnswer(q.a, choice.text, { question: q.q });
        assert.notEqual(result.directive, 'accept',
          `${id} should reject wrong choice ${choice.letter}) ${choice.text}`);
      }
    }
  });
});
