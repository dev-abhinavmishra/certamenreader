// Built-in DOE National Science Bowl sample packets: counts, labels, parsed
// questions, bonus pairing and the filters used by the reader and search.

import {
  getBuiltInSetList,
  getBuiltInSetInfo,
  getBuiltInPackets,
  getBuiltInNumPackets,
  getBuiltInPacket,
  getBuiltInBonusForTossup,
  getBuiltInRandomTossups,
  getBuiltInRandomBonuses,
  getBuiltInQueryMatches,
  getBuiltInSet,
  isBuiltInSet,
  mergeRandomQuestionSample
} from '../server/nsb-packets.js';
import { roundLabel } from '../client/utilities/rounds.js';
import { splitMultipleChoice } from '../client/utilities/science-bowl-rules.js';
import { stemWordCount } from '../client/singleplayer/question-display.js';
import {
  isOfficialSampleSetName,
  isStandardSetName,
  parseDifficultyValue,
  parseTournament,
  parseYear
} from '../client/utilities/set-series.js';

import { assert } from 'chai';
import mocha from 'mocha';

mocha.describe('DOE National Science Bowl sample packets', function () {
  this.timeout(15000);
  const setNames = getBuiltInSetList();
  const highSchoolSets = setNames.filter(name => name.includes('High School'));
  const middleSchoolSets = setNames.filter(name => name.includes('Middle School'));
  const allPackets = setNames.flatMap(name => getBuiltInPackets(name).map(packet => ({ setName: name, ...packet })));

  mocha.it('ships all official sets plus the unique third-party sets', () => {
    assert.lengthOf(setNames, 49);
    assert.lengthOf(highSchoolSets, 31);
    assert.lengthOf(middleSchoolSets, 18);
    for (let set = 1; set <= 17; set++) {
      assert.include(setNames, `DOE National Science Bowl High School Sample Set ${set}`);
    }
    for (let set = 1; set <= 16; set++) {
      assert.include(setNames, `DOE National Science Bowl Middle School Sample Set ${set}`);
    }
    assert.include(setNames, 'DOE National Science Bowl Middle School Sample Round Robin 2019');
    assert.include(setNames, 'DOE National Science Bowl Middle School Sample Double Elimination 2019');
    for (const set of [2020, 2021, 2022, 2023, 2024]) {
      assert.include(setNames, `ScienceBowlPrep MIT Invitational High School ${set}`);
    }
    assert.include(setNames, 'SciBowlDB National Science Bowl Round Robin High School 1998');
    assert.include(setNames, 'SciBowlDB National Science Bowl High School 2005');
    assert.include(setNames, 'SciBowlDB HW High School');
    assert.include(setNames, 'SciBowlDB 2016 Exchange Team Sets High School 2016');
    assert.isTrue(isBuiltInSet('DOE National Science Bowl High School Sample Set 1'));
    assert.isFalse(isBuiltInSet('Not a real set'));
  });

  mocha.it('keeps every round listed by each official and third-party source', () => {
    const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
    const expected = {
      // HS 13 and HS 14 are two halves of the 2019 regional list: 1–6, 15–17 and 7–14.
      'DOE National Science Bowl High School Sample Set 1': range(1, 17),
      'DOE National Science Bowl High School Sample Set 2': range(1, 15),
      'DOE National Science Bowl High School Sample Set 3': range(1, 17),
      'DOE National Science Bowl High School Sample Set 4': range(1, 17),
      'DOE National Science Bowl High School Sample Set 5': range(1, 15),
      'DOE National Science Bowl High School Sample Set 6': range(1, 15),
      'DOE National Science Bowl High School Sample Set 7': range(1, 17),
      'DOE National Science Bowl High School Sample Set 8': range(1, 17),
      'DOE National Science Bowl High School Sample Set 9': range(1, 17),
      'DOE National Science Bowl High School Sample Set 10': range(1, 17),
      'DOE National Science Bowl High School Sample Set 11': range(1, 17),
      'DOE National Science Bowl High School Sample Set 12': range(1, 17),
      'DOE National Science Bowl High School Sample Set 13': [...range(1, 6), ...range(15, 17)],
      'DOE National Science Bowl High School Sample Set 14': range(7, 14),
      'DOE National Science Bowl High School Sample Set 15': range(1, 17),
      'DOE National Science Bowl High School Sample Set 16': range(1, 10),
      'DOE National Science Bowl High School Sample Set 17': range(1, 15),
      'DOE National Science Bowl Middle School Sample Set 1': range(1, 18),
      'DOE National Science Bowl Middle School Sample Set 2': range(1, 10),
      'DOE National Science Bowl Middle School Sample Set 3': range(1, 15),
      'DOE National Science Bowl Middle School Sample Set 4': range(1, 17),
      'DOE National Science Bowl Middle School Sample Set 5': range(1, 16),
      'DOE National Science Bowl Middle School Sample Set 6': range(1, 17),
      'DOE National Science Bowl Middle School Sample Set 7': range(1, 15),
      'DOE National Science Bowl Middle School Sample Set 8': range(1, 17),
      'DOE National Science Bowl Middle School Sample Set 9': range(1, 17),
      'DOE National Science Bowl Middle School Sample Set 10': range(1, 17),
      'DOE National Science Bowl Middle School Sample Set 11': range(1, 17),
      'DOE National Science Bowl Middle School Sample Set 12': range(1, 17),
      'DOE National Science Bowl Middle School Sample Set 13': range(1, 17),
      'DOE National Science Bowl Middle School Sample Set 14': range(1, 17),
      'DOE National Science Bowl Middle School Sample Set 15': range(1, 10),
      // Round 7 was a duplicate of HS Set 17 Round 10, so the duplicate copy
      // was removed and the clean HS copy stays.
      'DOE National Science Bowl Middle School Sample Set 16': [...range(1, 6), ...range(8, 9)],
      // Source files are rr2, rr5, de1 and de3 only.
      'DOE National Science Bowl Middle School Sample Round Robin 2019': [2, 5],
      'DOE National Science Bowl Middle School Sample Double Elimination 2019': [1, 3],
      'ScienceBowlPrep MIT Invitational High School 2020': range(1, 13),
      'ScienceBowlPrep MIT Invitational High School 2021': range(1, 13),
      'ScienceBowlPrep MIT Invitational High School 2022': range(1, 13),
      'ScienceBowlPrep MIT Invitational High School 2023': range(1, 13),
      'ScienceBowlPrep MIT Invitational High School 2024': range(1, 14),
      // Source files are rr2–rr9, de1–de10 and extra (the tiebreaker).
      'SciBowlDB National Science Bowl Round Robin High School 1998': range(2, 9),
      'SciBowlDB National Science Bowl Double Elimination High School 1998': range(1, 10),
      'SciBowlDB National Science Bowl Tiebreaker High School 1998': [1],
      // Source files are round2–round17 only.
      'SciBowlDB National Science Bowl High School 2005': range(2, 17),
      // CSUB has no round 7; the alternate list has round7A.
      'SciBowlDB CSUB Regionals High School': [...range(1, 6), ...range(8, 17)],
      'SciBowlDB CSUB Regionals Alternate High School': range(1, 17),
      // HW is split into the seven source categories.
      'SciBowlDB HW High School': range(1, 7),
      'SciBowlDB 2016 Exchange Stuyvesant High School 2016': range(1, 6),
      'SciBowlDB 2016 Exchange Team Sets High School 2016': range(1, 59)
    };
    assert.sameMembers(Object.keys(expected), setNames);
    for (const name of setNames) {
      const rounds = getBuiltInPackets(name).map(packet => packet.number);
      assert.deepEqual(rounds, expected[name], `${name} rounds`);
    }
  });

  mocha.it('labels each packet with division, set number and round', () => {
    assert.lengthOf(allPackets, 712);
    const hsPackets = allPackets.filter(p => p.setName.includes('High School'));
    const msPackets = allPackets.filter(p => p.setName.includes('Middle School'));
    assert.lengthOf(hsPackets, 463);
    assert.lengthOf(msPackets, 249);

    const packet = getBuiltInPacket({
      setName: 'DOE National Science Bowl High School Sample Set 1',
      packetNumber: 1
    }).tossups[0].packet;
    assert.equal(packet.name, 'High School Sample Set 1 · Round 1');
    assert.equal(packet.number, 1);
    assert.equal(roundLabel(packet), 'Round 1');

    const round17 = getBuiltInPacket({
      setName: 'DOE National Science Bowl High School Sample Set 1',
      packetNumber: 17
    }).tossups[0].packet;
    assert.equal(round17.name, 'High School Sample Set 1 · Round 17');
    assert.equal(roundLabel(round17), 'Round 17');

    assert.equal(getBuiltInNumPackets('DOE National Science Bowl High School Sample Set 1'), 17);
    assert.equal(getBuiltInNumPackets('DOE National Science Bowl Middle School Sample Set 16'), 8);
  });

  mocha.it('holds every parsed toss-up and bonus', () => {
    let tossups = 0;
    let bonuses = 0;
    for (const name of setNames) {
      for (const packet of getBuiltInPackets(name)) {
        const result = getBuiltInPacket({ setName: name, packetNumber: packet.number });
        tossups += result.tossups.length;
        bonuses += result.bonuses.length;
      }
    }
    assert.equal(tossups, 17385);
    assert.equal(bonuses, 17017);
  });

  mocha.it('parses a multiple-choice toss-up and keeps its bonus', () => {
    const setName = 'DOE National Science Bowl High School Sample Set 1';
    const { tossups, bonuses } = getBuiltInPacket({ setName, packetNumber: 1 });
    const tossup = tossups.find(q => q.number === 2);
    assert.equal(tossup.questionType, 'multiple-choice');
    assert.equal(tossup.category, 'Chemistry');
    assert.equal(tossup.subcategory, 'Chemistry');
    assert.equal(tossup.answer, 'W) BASIC');
    assert.deepEqual(tossup.choices.map(choice => choice.letter), ['W', 'X', 'Y', 'Z']);
    assert.equal(tossup.choices[0].text, 'basic');
    assert.equal(tossup.question, 'An aqueous solution in which the concentration of OH – ions is greater than that of H + ions is: W) basic X) acidic Y) neutral Z) in equilibrium');

    const bonus = getBuiltInBonusForTossup({ setName, packetNumber: 1, tossupNumber: 2 });
    assert.equal(bonus.number, 2);
    assert.equal(bonus.tossupNumber, 2);
    assert.deepEqual(bonus.values, [10]);
    assert.equal(bonus.answers[0], '144');
    assert.include(bonus.parts[0], 'cuprous oxide');
    assert.isTrue(bonuses.some(b => b._id === bonus._id));
  });

  mocha.it('separates every multiple-choice stem from its choices and keeps the stored text whole', () => {
    let count = 0;
    for (const name of setNames) {
      for (const packet of getBuiltInPackets(name)) {
        const { tossups, bonuses } = getBuiltInPacket({ setName: name, packetNumber: packet.number });
        for (const tossup of tossups) {
          if (tossup.questionType !== 'multiple-choice') continue;
          count++;
          const parts = splitMultipleChoice(tossup.question);
          assert.deepEqual(parts.choices, tossup.choices);
          assert.isAtLeast(parts.choices.length, 2);
          assert.isAtMost(parts.choices.length, 4);
          assert.isAbove(parts.stem.length, 0);
          assert.notMatch(parts.stem, /\sW\)\s/);
          assert.include(tossup.question, ' W) ');
          const stemWords = parts.stem.split(' ').filter(Boolean).length;
          assert.equal(stemWordCount(tossup.question, parts.stem), stemWords);
          assert.isBelow(stemWords, tossup.question.split(' ').filter(Boolean).length);
        }
        for (const bonus of bonuses) {
          if (bonus.questionType !== 'multiple-choice') continue;
          count++;
          const parts = splitMultipleChoice(bonus.parts[0]);
          assert.deepEqual(parts.choices, bonus.choices);
          assert.isAtLeast(parts.choices.length, 2);
          assert.isAtMost(parts.choices.length, 4);
          assert.isAbove(parts.stem.length, 0);
          assert.notMatch(parts.stem, /\sW\)\s/);
          assert.include(bonus.parts[0], ' W) ');
          const stemWords = parts.stem.split(' ').filter(Boolean).length;
          assert.equal(stemWordCount(bonus.parts[0], parts.stem), stemWords);
          assert.isBelow(stemWords, bonus.parts[0].split(' ').filter(Boolean).length);
        }
      }
    }
    assert.equal(count, 15137);
  });

  mocha.it('keeps every parsed question usable and pairs bonuses to toss-ups', () => {
    for (const name of setNames) {
      for (const packet of getBuiltInPackets(name)) {
        const { tossups, bonuses } = getBuiltInPacket({ setName: name, packetNumber: packet.number });
        for (let i = 1; i < tossups.length; i++) {
          assert.isAbove(tossups[i].number, tossups[i - 1].number, `${name} R${packet.number} toss-up numbers`);
        }
        for (const tossup of tossups) {
          assert.isAbove(tossup.question.length, 0);
          assert.isAbove(tossup.answer.length, 0, `${name} R${packet.number} T${tossup.number} has no answer`);
          assert.isAbove(tossup.answer_sanitized.length, 0, `${name} R${packet.number} T${tossup.number} has no sanitized answer`);
          assert.include(['short-answer', 'multiple-choice', 'computation'], tossup.questionType);
          assert.equal(tossup.builtIn, true);
          assert.equal(tossup.set.standard, false);
          if (tossup.questionType === 'multiple-choice') {
            const expectedLetters = 'WXYZ'.slice(0, tossup.choices.length).split('');
            assert.deepEqual(tossup.choices.map(choice => choice.letter), expectedLetters, `${name} R${packet.number} T${tossup.number} choices`);
            assert.isTrue(tossup.choices.every(choice => choice.text.length > 0));
          }
        }
        for (let i = 1; i < bonuses.length; i++) {
          assert.isAbove(bonuses[i].number, bonuses[i - 1].number, `${name} R${packet.number} bonus numbers`);
        }
        for (const bonus of bonuses) {
          assert.lengthOf(bonus.parts, 1);
          assert.lengthOf(bonus.answers, 1);
          assert.isAbove(bonus.answers[0].length, 0, `${name} R${packet.number} B${bonus.number} has no answer`);
          assert.isAbove(bonus.answers_sanitized[0].length, 0, `${name} R${packet.number} B${bonus.number} has no sanitized answer`);
          assert.deepEqual(bonus.values, [10]);
          assert.isTrue(tossups.some(tossup => tossup.number === bonus.tossupNumber));
          if (bonus.questionType === 'multiple-choice') {
            const expectedLetters = 'WXYZ'.slice(0, bonus.choices.length).split('');
            assert.deepEqual(bonus.choices.map(choice => choice.letter), expectedLetters, `${name} R${packet.number} B${bonus.number} choices`);
            assert.isTrue(bonus.choices.every(choice => choice.text.length > 0));
          }
        }
      }
    }
  });

  mocha.it('reports the built-in metadata used by the set picker', () => {
    const name = 'DOE National Science Bowl Middle School Sample Set 16';
    assert.isTrue(isOfficialSampleSetName(name));
    assert.isFalse(isStandardSetName(name));
    assert.equal(parseTournament(name), 'DOE National Science Bowl Middle School Sample Packets');
    assert.equal(parseYear(name), 2022);
    assert.equal(parseDifficultyValue(name), 1);
    assert.equal(getBuiltInSetInfo(name).setNumber, 16);
    assert.equal(getBuiltInSetInfo(name).division, 'Middle School');
    assert.equal(getBuiltInSetInfo(name).difficulty, 1);
    assert.equal(getBuiltInSetInfo(name).year, 2022);

    const highSchoolName = 'DOE National Science Bowl High School Sample Set 1';
    assert.equal(parseDifficultyValue(highSchoolName), 5);
    assert.equal(getBuiltInSetInfo(highSchoolName).difficulty, 5);
    assert.equal(parseYear(highSchoolName), 2009);
    assert.equal(getBuiltInSetInfo(highSchoolName).year, 2009);
    assert.equal(parseYear('DOE National Science Bowl High School Sample Set 13'), 2019);
    assert.equal(parseYear('ScienceBowlPrep MIT Invitational High School 2024'), 2024);
    assert.equal(parseYear('SciBowlDB CSUB Regionals High School'), null);
    assert.equal(getBuiltInSetInfo('ScienceBowlPrep MIT Invitational High School 2024').source, 'ScienceBowlPrep');
    assert.equal(getBuiltInSetInfo('SciBowlDB HW High School').source, 'SciBowlDB');
  });

  mocha.it('filters random questions and search matches like the database', () => {
    const random = getBuiltInRandomTossups({ difficulties: [4, 5], number: 20, minYear: 2010, maxYear: null });
    assert.lengthOf(random, 20);
    assert.isTrue(random.every(q => q.difficulty === 5));
    assert.lengthOf(getBuiltInRandomTossups({ difficulties: [4, 5], number: 5, standardOnly: true }), 0);
    const middleSchoolRandom = getBuiltInRandomTossups({ difficulties: [1, 2, 3], number: 5 });
    assert.lengthOf(middleSchoolRandom, 5);
    assert.isTrue(middleSchoolRandom.every(q => q.difficulty === 1));
    // Built-ins have no alternate subcategory, so an alternate filter keeps them.
    assert.lengthOf(getBuiltInRandomTossups({ alternateSubcategories: ['Some alternate'], number: 5 }), 5);

    const biology = getBuiltInRandomBonuses({ categories: ['Biology'], number: 10 });
    assert.lengthOf(biology, 10);
    assert.isTrue(biology.every(q => q.category === 'Biology'));

    const matches = getBuiltInQueryMatches('tossup', { words: ['photosynthesis'], searchType: 'all' });
    assert.isAbove(matches.length, 0);
    assert.isTrue(matches.every(q => /photosynthesis/i.test(q.question_sanitized) || /photosynthesis/i.test(q.answer_sanitized)));
    assert.lengthOf(getBuiltInQueryMatches('tossup', { words: [''], searchType: 'all', standardOnly: true }), 0);
    const setOneTossups = getBuiltInPackets('DOE National Science Bowl High School Sample Set 1')
      .reduce((sum, packet) => sum + getBuiltInPacket({
        setName: 'DOE National Science Bowl High School Sample Set 1',
        packetNumber: packet.number
      }).tossups.length, 0);
    assert.lengthOf(getBuiltInQueryMatches('tossup', { words: [''], searchType: 'all', setName: 'DOE National Science Bowl High School Sample Set 1' }), setOneTossups);
    assert.lengthOf(getBuiltInQueryMatches('bonus', { words: [''], searchType: 'all' }), 17017);

    const roundOne = getBuiltInRandomTossups({ rounds: ['Round 1'], number: 5 });
    assert.lengthOf(roundOne, 5);
    assert.isTrue(roundOne.every(q => / · Round 1$/.test(q.packet.name)));
  });

  mocha.it('filters questions in a set for multiplayer rooms', () => {
    const setName = 'DOE National Science Bowl High School Sample Set 1';
    const all = getBuiltInSet({
      setName,
      packetNumbers: [1, 2],
      categories: [],
      subcategories: [],
      rounds: [],
      questionType: 'tossup',
      reverse: false
    });
    assert.isAbove(all.length, 0);
    assert.isTrue(all.every(q => [1, 2].includes(q.packet.number)));
    assert.isTrue(all.every(q => q.set.name === setName));

    const reversed = getBuiltInSet({
      setName,
      packetNumbers: [1, 2],
      categories: ['Biology'],
      subcategories: ['Biology'],
      rounds: [],
      questionType: 'tossup',
      reverse: true
    });
    assert.isTrue(reversed.every(q => q.category === 'Biology' && q.subcategory === 'Biology'));
    if (reversed.length > 1) assert.isTrue(reversed[0].packet.number >= reversed.at(-1).packet.number);

    const bonuses = getBuiltInSet({
      setName,
      packetNumbers: [1],
      categories: [],
      subcategories: [],
      rounds: ['Round 2'],
      questionType: 'bonus'
    });
    assert.lengthOf(bonuses, 0);
  });

  mocha.it('repairs source choice-label typos and skips unparseable blocks', () => {
    const hs7r6 = getBuiltInPacket({ setName: 'DOE National Science Bowl High School Sample Set 7', packetNumber: 6 });
    const projectile = hs7r6.tossups.find(q => q.number === 14);
    assert.deepEqual(projectile.choices.map(choice => choice.letter), ['W', 'X', 'Y', 'Z']);
    assert.equal(projectile.choices[3].text, 'Hyperbolic');

    // Recovered from rendered page images: HS Set 4 Round 13 and Round 2.
    const hs4r13 = getBuiltInPacket({ setName: 'DOE National Science Bowl High School Sample Set 4', packetNumber: 13 });
    assert.deepEqual(hs4r13.tossups.map(q => q.number), Array.from({ length: 25 }, (_, i) => i + 1));
    assert.deepEqual(hs4r13.bonuses.map(q => q.number), Array.from({ length: 25 }, (_, i) => i + 1));
    const radicals = hs4r13.tossups.find(q => q.number === 13);
    assert.deepEqual(radicals.choices, [
      { letter: 'W', text: '√31/3 (read as: the square root of 31 over 3)' },
      { letter: 'X', text: '-5√175 (read as: negative 5 times the square root of 175)' },
      { letter: 'Y', text: '6√(x^2/4) (read as: 6 times the square root of the quantity x squared over 4)' },
      { letter: 'Z', text: '-√(153x) (read as: the negative square root of 153 x)' }
    ]);
    assert.equal(radicals.answer, 'W) √31/3');
    assert.equal(hs4r13.tossups.find(q => q.number === 22).answer, 'π/6');
    assert.equal(hs4r13.bonuses.find(q => q.number === 22).answers[0], '90°');
    const hs4r2 = getBuiltInPacket({ setName: 'DOE National Science Bowl High School Sample Set 4', packetNumber: 2 });
    assert.deepEqual(hs4r2.tossups.map(q => q.number), Array.from({ length: 25 }, (_, i) => i + 1));
    assert.equal(hs4r2.tossups[1].answer, '1/4');
    assert.equal(hs4r2.bonuses.find(q => q.number === 2).answers[0], '400');

    // Still unreadable in the source: MS Set 4 Round 4 T21 has blank X/Y images
    // and a broken answer line, so its toss-up and paired bonus stay out.
    const ms4r4 = getBuiltInPacket({ setName: 'DOE National Science Bowl Middle School Sample Set 4', packetNumber: 4 });
    assert.isUndefined(ms4r4.tossups.find(q => q.number === 21));
    assert.isUndefined(ms4r4.bonuses.find(q => q.number === 21));

    const ms11r14 = getBuiltInPacket({ setName: 'DOE National Science Bowl Middle School Sample Set 11', packetNumber: 14 });
    assert.deepEqual(ms11r14.tossups.map(q => q.number), Array.from({ length: 23 }, (_, i) => i + 1));
    assert.deepEqual(ms11r14.bonuses.map(q => q.number), Array.from({ length: 23 }, (_, i) => i + 1));
  });

  mocha.it('loads all 30 recovered blocks with their transcribed answers', () => {
    const recovered = [
      ['HS', 4, 2, 'T', 2, '1/4'],
      ['HS', 4, 2, 'B', 2, '400'],
      ['HS', 4, 4, 'T', 17, '2π/3'],
      ['HS', 4, 4, 'B', 17, 'COSECANT'],
      ['HS', 4, 5, 'T', 23, '-1/12'],
      ['HS', 4, 5, 'B', 23, 'Y) 352'],
      ['HS', 4, 7, 'B', 13, '27x^3 + 54x^2 + 36x + 8'],
      ['HS', 4, 8, 'B', 12, 'Y) (x^2 + 3x + 5)/(x^2 + 3x - 4)'],
      ['HS', 4, 9, 'T', 1, '5π/6'],
      ['HS', 4, 9, 'B', 1, '2π + π^2/3 (ACCEPT: (6π + π^2)/3)'],
      ['HS', 4, 9, 'B', 6, '[[-10, 3], [4, 14]]'],
      ['HS', 4, 10, 'B', 3, '[[2, -1], [-5, 3]]'],
      ['HS', 4, 12, 'B', 2, '(4a^2 + 9b^2)(2a + 3b)(2a - 3b)'],
      ['HS', 4, 13, 'T', 13, 'W) √31/3'],
      ['HS', 4, 13, 'B', 13, '-210x^3'],
      ['HS', 4, 13, 'T', 22, 'π/6'],
      ['HS', 4, 13, 'B', 22, '90°'],
      ['HS', 4, 14, 'T', 3, 'W) CONGO, IN SUB-SAHARAN AFRICA'],
      ['HS', 4, 14, 'B', 3, 'NORTHERN HEMISPHERE'],
      ['HS', 4, 15, 'T', 14, '3/2'],
      ['HS', 4, 15, 'B', 14, 'NOT q IMPLIES NOT p (ACCEPT: IF NOT q, THEN NOT p)'],
      ['HS', 4, 16, 'T', 18, '-√2/2'],
      ['HS', 4, 16, 'B', 18, 'W) REJECTING A TRUE NULL HYPOTHESIS'],
      ['HS', 6, 12, 'B', 24, "W) THE SUN'S DAILY CHANGE IN DECLINATION STOPS AND REVERSES DIRECTION"],
      ['HS', 6, 13, 'B', 22, 'Y) 3^(3/2)'],
      ['HS', 6, 15, 'B', 6, '64√2'],
      ['MS', 4, 11, 'T', 4, '8^10'],
      ['MS', 4, 11, 'B', 4, '(6^7)(5^3) (ALSO ACCEPT: (2^7)(3^7)(5^3))'],
      ['MS', 4, 17, 'B', 16, '5√3'],
      ['MS', 4, 17, 'B', 20, '3π/8']
    ];
    for (const [div, setNumber, round, kind, number, answer] of recovered) {
      const division = div === 'HS' ? 'High School' : 'Middle School';
      const setName = `DOE National Science Bowl ${division} Sample Set ${setNumber}`;
      const packet = getBuiltInPacket({ setName, packetNumber: round });
      const block = (kind === 'T' ? packet.tossups : packet.bonuses).find(q => q.number === number);
      assert.isDefined(block, `${div} S${setNumber} R${round} ${kind}${number} is missing`);
      assert.equal(kind === 'T' ? block.answer : block.answers[0], answer, `${div} S${setNumber} R${round} ${kind}${number} answer`);
    }
  });

  mocha.it('merges random samples without over-weighting built-ins', () => {
    const database = Array.from({ length: 10 }, (_, i) => ({ _id: `db-${i}` }));
    const builtIn = [{ _id: 'built-in-1' }, { _id: 'built-in-2' }];
    const originalRandom = Math.random;
    try {
      Math.random = () => 0.5;
      const databaseHeavy = mergeRandomQuestionSample(database, 9998, builtIn, 5);
      assert.lengthOf(databaseHeavy, 5);
      assert.isFalse(databaseHeavy.some(q => q._id.startsWith('built-in')));

      Math.random = () => 0;
      const builtInHeavy = mergeRandomQuestionSample(database, 9998, builtIn, 5);
      assert.lengthOf(builtInHeavy, 5);
      assert.equal(builtInHeavy.filter(q => q._id.startsWith('built-in')).length, 2);
      assert.equal(builtInHeavy.filter(q => q._id.startsWith('db-')).length, 3);
    } finally {
      Math.random = originalRandom;
    }
  });
});
