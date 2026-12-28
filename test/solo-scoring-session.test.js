// The solo scoreboard switch only hides the top scoreboard for the session.
// With it off or on, the same play rows are saved with PP, stats and buzz
// positions, and the top scoreboard is hidden or shown as expected.
import './support/use-fake-database.js';
import { accountInfo, sciencebowlreader } from './support/fake-database.js';

import { assert } from 'chai';
import fs from 'fs';
import mocha from 'mocha';
import { JSDOM } from 'jsdom';
import { ObjectId } from 'mongodb';
import {
  applyScoreboardVisibility,
  bonusPointsFor,
  playerTossupAward,
  scoringIsOn
} from '../client/singleplayer/play-options.js';

const { default: recordTossupData } = await import('../database/account-info/question-stats/record-tossup-data.js');
const { default: recordBonusData } = await import('../database/account-info/question-stats/record-bonus-data.js');

const users = accountInfo.collection('users');
const tossupData = accountInfo.collection('tossup-data');
const bonusData = accountInfo.collection('bonus-data');
const tossups = sciencebowlreader.collection('tossups');
const bonuses = sciencebowlreader.collection('bonuses');

const READER_HTML = fs.readFileSync(new URL('../client/singleplayer/tossups.html', import.meta.url), 'utf8');

mocha.describe('solo scoreboard switch', () => {
  mocha.beforeEach(async () => {
    await users.deleteMany({});
    await tossupData.deleteMany({});
    await bonusData.deleteMany({});
    await tossups.deleteMany({});
    await bonuses.deleteMany({});
  });

  for (const scoring of [false, true]) {
    const label = scoring ? 'on' : 'off';

    mocha.it(`hides the top scoreboard when scoring is ${label} and shows it when on`, () => {
      const dom = new JSDOM(READER_HTML);
      const doc = dom.window.document;
      applyScoreboardVisibility(doc, scoringIsOn({ scoring }));

      const main = doc.getElementById('main-content');
      const note = doc.getElementById('practice-note');
      assert.equal(main.classList.contains('is-scoreboard-hidden'), !scoring);
      for (const id of ['scoreboard', 'score-awards', 'statline']) {
        assert.equal(doc.getElementById(id).hidden, !scoring, `${id} visibility`);
      }
      assert.equal(note.hidden, scoring);
    });

    mocha.it(`saves the same PP, stats and buzz position with scoring ${label}`, async () => {
      const username = `solo_scoring_${label}`;
      const userId = new ObjectId();
      await users.insertOne({ _id: userId, username });

      const tossup = {
        _id: new ObjectId(),
        question: 'What is two plus two?',
        question_sanitized: 'What is two plus two?',
        answer: 'four',
        answer_sanitized: 'four',
        category: 'Mathematics',
        difficulty: 5,
        set: { name: 'Solo Set' },
        packet: { name: 'ROUND ONE', number: 1 },
        questionNumber: 1
      };
      await tossups.insertOne(tossup);

      const bonus = {
        _id: new ObjectId(),
        category: 'Biology',
        difficulty: 5,
        parts: ['Name the organelle that makes ATP.'],
        answers: ['mitochondria'],
        set: { name: 'Solo Set' },
        packet: { name: 'ROUND ONE', number: 1 }
      };
      await bonuses.insertOne(bonus);

      const settings = { scoring, opponentEnabled: true, opponentLevel: 'hard' };
      const tossupPoints = playerTossupAward({ isCorrect: true, interrupted: false, settings }).team;
      const bonusPoints = bonusPointsFor({ correct: true, settings });
      assert.equal(tossupPoints, 4);
      assert.equal(bonusPoints, 10);

      const tossupResult = await recordTossupData(username, {
        tossup: { _id: String(tossup._id) },
        isCorrect: true,
        pointValue: tossupPoints,
        celerity: 0.75,
        multiplayer: false,
        buzzpointIndex: 5,
        givenAnswer: 'four'
      });
      assert.isObject(tossupResult);
      assert.isAbove(tossupResult.pp, 0);

      const tossupRow = await tossupData.findOne({ user_id: userId, tossup_id: tossup._id });
      assert.isObject(tossupRow);
      assert.equal(tossupRow.pp, tossupResult.pp);
      assert.isAbove(tossupRow.pp, 0);
      assert.equal(tossupRow.pointValue, 4);
      assert.isTrue(tossupRow.isCorrect);
      assert.equal(tossupRow.category, 'Mathematics');
      assert.equal(tossupRow.setName, 'Solo Set');
      assert.equal(tossupRow.buzzpointIndex, 5);
      assert.equal(tossupRow.questionText, tossup.question_sanitized);
      assert.equal(tossupRow.givenAnswer, 'four');

      const bonusResult = await recordBonusData(username, {
        bonus: { _id: String(bonus._id), tossupNumber: 1, packetNumber: 1 },
        pointsPerPart: [bonusPoints, 0]
      });
      assert.isObject(bonusResult);

      const bonusRow = await bonusData.findOne({ user_id: userId, bonus_id: bonus._id });
      assert.isObject(bonusRow);
      assert.deepEqual(bonusRow.pointsPerPart, [10, 0]);
      assert.equal(bonusRow.category, 'Biology');
      assert.equal(bonusRow.tossupNumber, 1);
      assert.equal(bonusRow.packetNumber, 1);
    });
  }
});
