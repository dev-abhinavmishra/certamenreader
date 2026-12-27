// Official DOE National Science Bowl sample packets, parsed from the Office of
// Science sample-question PDFs and shipped with the app as gzipped data. The
// database helpers merge these built-in sets with user-uploaded sets so the
// packets work in every place that picks questions.
//
// Source: U.S. Department of Energy Office of Science, National Science Bowl
// https://science.osti.gov/wdts/nsb/Regional-Competitions/Resources/HS-Sample-Questions
// https://science.osti.gov/wdts/nsb/Regional-Competitions/Resources/MS-Sample-Questions

import crypto from 'node:crypto';
import fs from 'node:fs';
import zlib from 'node:zlib';

import { parseMultipleChoice } from '../client/utilities/science-bowl-rules.js';
import { packetMatchesRounds, roundsFilter } from '../client/utilities/rounds.js';
import { compareSetNames } from '../client/utilities/set-series.js';

export const NSB_SAMPLE_YEAR = 2022;
export const NSB_SOURCE = Object.freeze({
  credit: 'U.S. Department of Energy Office of Science National Science Bowl',
  highSchoolUrl: 'https://science.osti.gov/wdts/nsb/Regional-Competitions/Resources/HS-Sample-Questions',
  middleSchoolUrl: 'https://science.osti.gov/wdts/nsb/Regional-Competitions/Resources/MS-Sample-Questions'
});

const DATA_FILE = new URL('../data/nsb-sample-packets.json.gz', import.meta.url);
// Science Bowl divisions map onto the canonical level slots:
// High School = 5, Middle School = 1, College = 10.
const DIFFICULTY_BY_DIVISION = { HS: 5, MS: 1 };

let store = null;

function hashId (key) {
  return crypto.createHash('sha1').update(key).digest('hex').slice(0, 24);
}

function wordsFor (text) {
  return String(text ?? '');
}

function buildTossup (tossup, packet, set, difficulty) {
  const choices = parseMultipleChoice(tossup.q);
  return {
    _id: hashId(`nsb:${set.key}-R${packet.number}-T${tossup.n}`),
    question: tossup.q,
    question_sanitized: wordsFor(tossup.q),
    answer: tossup.a,
    answer_sanitized: tossup.as,
    category: tossup.c,
    subcategory: tossup.s,
    difficulty,
    questionType: tossup.t,
    choices,
    sourceSubject: tossup.subj,
    type: 'tossup',
    number: tossup.n,
    questionNumber: tossup.n,
    packetNumber: packet.number,
    packet: { _id: packet._id, name: packet.name, number: packet.number },
    set: {
      _id: set._id,
      name: set.name,
      year: set.year,
      standard: false,
      builtIn: true,
      division: set.divisionName,
      difficulty
    },
    setYear: set.year,
    builtIn: true,
    reports: []
  };
}

function buildBonus (bonus, packet, set, difficulty) {
  const choices = parseMultipleChoice(bonus.q);
  return {
    _id: hashId(`nsb:${set.key}-R${packet.number}-B${bonus.n}`),
    leadin: '',
    leadin_sanitized: '',
    parts: [bonus.q],
    parts_sanitized: [wordsFor(bonus.q)],
    answers: [bonus.a],
    answers_sanitized: [bonus.as],
    values: [10],
    category: bonus.c,
    subcategory: bonus.s,
    difficulty,
    questionType: bonus.t,
    choices,
    sourceSubject: bonus.subj,
    type: 'bonus',
    number: bonus.n,
    tossupNumber: bonus.tn,
    questionNumber: bonus.tn,
    packetNumber: packet.number,
    packet: { _id: packet._id, name: packet.name, number: packet.number },
    set: {
      _id: set._id,
      name: set.name,
      year: set.year,
      standard: false,
      builtIn: true,
      division: set.divisionName,
      difficulty
    },
    setYear: set.year,
    builtIn: true,
    reports: []
  };
}

function loadStore () {
  if (store) return store;

  const parsed = JSON.parse(zlib.gunzipSync(fs.readFileSync(DATA_FILE)).toString('utf8'));
  const setsByName = new Map();
  const packetsByKey = new Map();
  const allTossups = [];
  const allBonuses = [];
  const packetList = [];

  for (const setData of parsed.sets) {
    const divisionName = setData.division;
    const difficulty = DIFFICULTY_BY_DIVISION[setData.divCode] ?? 5;
    const key = setData.key || `${setData.divCode}-S${setData.setNumber}`;
    const setYear = Object.prototype.hasOwnProperty.call(setData, 'year') ? setData.year : NSB_SAMPLE_YEAR;
    const setName = setData.name || `DOE National Science Bowl ${divisionName} Sample Set ${setData.setNumber}`;
    const source = setData.source || 'DOE National Science Bowl';
    const sourceUrl = setData.sourceUrl || (setData.divCode === 'HS' ? NSB_SOURCE.highSchoolUrl : NSB_SOURCE.middleSchoolUrl);
    const official = setData.official !== false;
    const set = {
      _id: hashId(`nsb:set:${key}`),
      name: setName,
      year: setYear,
      standard: false,
      builtIn: true,
      division: divisionName,
      difficulty,
      divisionCode: setData.divCode,
      setNumber: setData.setNumber,
      key,
      source,
      sourceUrl,
      official
    };
    const setRecord = {
      info: {
        _id: set._id,
        name: setName,
        division: divisionName,
        setNumber: setData.setNumber,
        year: setYear,
        difficulty,
        packetCount: setData.packets.length,
        builtIn: true,
        source,
        sourceUrl,
        official
      },
      name: setName,
      packets: new Map()
    };
    setsByName.set(setName, setRecord);

    for (const packetData of setData.packets) {
      const packetName = packetData.name;
      const packet = {
        _id: hashId(`nsb:packet:${key}-R${packetData.number}`),
        name: packetName,
        number: packetData.number
      };
      const packetRecord = { packet, set, tossups: [], bonuses: [] };
      packetRecord.tossups = packetData.tossups.map(t => buildTossup(t, packet, set, difficulty));
      packetRecord.bonuses = packetData.bonuses.map(b => buildBonus(b, packet, set, difficulty));
      for (const t of packetRecord.tossups) allTossups.push(t);
      for (const b of packetRecord.bonuses) allBonuses.push(b);
      setRecord.packets.set(packetData.number, packetRecord);
      packetsByKey.set(`${setName}\u0000${packetData.number}`, packetRecord);
      packetList.push({ setName, name: packetName, number: packetData.number });
    }
  }

  store = {
    setsByName,
    packetsByKey,
    packetList,
    allTossups,
    allBonuses,
    tossupById: new Map(allTossups.map(t => [t._id, t])),
    bonusById: new Map(allBonuses.map(b => [b._id, b]))
  };
  return store;
}

/** @param {string} setName */
export function isBuiltInSet (setName) {
  return typeof setName === 'string' && loadStore().setsByName.has(setName);
}

/** Set names of every built-in sample set, in High School then Middle School order. */
export function getBuiltInSetList () {
  return [...loadStore().setsByName.keys()];
}

/** @param {string} setName */
export function getBuiltInSetInfo (setName) {
  return loadStore().setsByName.get(setName)?.info ?? null;
}

/** The 24-hex id of a built-in set, or null. */
export function getBuiltInSetId (setName) {
  return getBuiltInSetInfo(setName)?._id ?? null;
}

/** @param {string} setName */
export function getBuiltInPackets (setName) {
  const record = loadStore().setsByName.get(setName);
  if (!record) return [];
  return [...record.packets.values()]
    .map(({ packet }) => ({ name: packet.name, number: packet.number }))
    .sort((a, b) => a.number - b.number);
}

/** @param {string} setName */
export function getBuiltInNumPackets (setName) {
  return loadStore().setsByName.get(setName)?.packets.size ?? 0;
}

function modaqifyTossup (tossup) {
  return {
    question: tossup.question.replace('<i>', '<em>').replace('</i>', '</em>'),
    answer: tossup.answer.replace('<i>', '<em>').replace('</i>', '</em>'),
    metadata: `${tossup.category} - ${tossup.subcategory}`
  };
}

function modaqifyBonus (bonus) {
  return {
    values: bonus.values,
    leadin: (bonus.leadin ?? '').replace('<i>', '<em>').replace('</i>', '</em>'),
    parts: bonus.parts.map(part => part.replace('<i>', '<em>').replace('</i>', '</em>')),
    answers: bonus.answers.map(answer => answer.replace('<i>', '<em>').replace('</i>', '</em>')),
    metadata: `${bonus.category} - ${bonus.subcategory}`
  };
}

/** @returns {{tossups: object[], bonuses: object[]}} */
export function getBuiltInPacket ({ setName, packetNumber, questionTypes = ['tossups', 'bonuses'], modaq = false }) {
  const record = loadStore().packetsByKey.get(`${setName}\u0000${Number(packetNumber)}`);
  if (!record) return { tossups: [], bonuses: [] };
  const result = { tossups: [], bonuses: [] };
  if (questionTypes.includes('tossups')) {
    result.tossups = modaq ? record.tossups.map(modaqifyTossup) : record.tossups.slice();
  }
  if (questionTypes.includes('bonuses')) {
    result.bonuses = modaq ? record.bonuses.map(modaqifyBonus) : record.bonuses.slice();
  }
  return result;
}

export function getBuiltInBonusForTossup ({ setName, packetNumber, tossupNumber }) {
  const record = loadStore().packetsByKey.get(`${setName}\u0000${Number(packetNumber)}`);
  if (!record) return null;
  return record.bonuses.find(bonus => bonus.tossupNumber === Number(tossupNumber)) ?? null;
}

export function getBuiltInTossupById (id) {
  return loadStore().tossupById.get(String(id)) ?? null;
}

export function getBuiltInBonusById (id) {
  return loadStore().bonusById.get(String(id)) ?? null;
}

function matchesCommonFilters (doc, options, kind) {
  const { difficulties, categories, subcategories, alternateSubcategories, rounds, setName, setNames, minYear, maxYear, standardOnly, bonusLength } = options;
  const hasSetFilter = Boolean((Array.isArray(setNames) && setNames.some(name => typeof name === 'string')) || (setName && typeof setName === 'string'));

  if (difficulties?.length && !difficulties.map(Number).includes(doc.difficulty)) return false;

  if (alternateSubcategories?.length) {
    // The Mongo filters always allow questions with no alternate subcategory
    // (they append null), which includes every built-in question.
    const list = alternateSubcategories.includes(null) ? alternateSubcategories : alternateSubcategories.concat([null]);
    const value = doc.alternate_subcategory ?? null;
    if (!list.includes(value)) return false;
  }

  if (categories?.length && !categories.includes(doc.category)) return false;
  if (subcategories?.length && !subcategories.includes(doc.subcategory)) return false;

  if (rounds?.length && !packetMatchesRounds(doc.packet.name, rounds)) return false;

  const validSetNames = Array.isArray(setNames) ? setNames.filter(name => typeof name === 'string') : [];
  if (validSetNames.length) {
    if (!validSetNames.includes(doc.set.name)) return false;
  } else if (setName && typeof setName === 'string' && doc.set.name !== setName) {
    return false;
  }

  // A selected set is already a narrow slice; old built-in sets (some from 2007–2009)
  // stay playable even when the default 2010 minimum year is still set.
  if (!hasSetFilter && doc.set.year != null) {
    if (minYear != null && doc.set.year < minYear) return false;
    if (maxYear != null && doc.set.year > maxYear) return false;
  }

  if (standardOnly && doc.set.standard !== true) return false;

  if (kind === 'bonus' && bonusLength != null && bonusLength !== '' && !isNaN(bonusLength)) {
    if (doc.parts.length !== parseInt(bonusLength, 10)) return false;
  }

  return true;
}

function makeWordRegExps (words) {
  const list = Array.isArray(words) ? words : [];
  if (!list.length || (list.length === 1 && (list[0] === '' || list[0] == null))) return null;
  return list.map(word => {
    try {
      return new RegExp(word, 'i');
    } catch {
      return null;
    }
  });
}

function searchableTexts (doc, kind) {
  return {
    question: kind === 'bonus'
      ? [doc.leadin_sanitized, ...(doc.parts_sanitized ?? [])]
      : [doc.question_sanitized],
    answer: kind === 'bonus'
      ? (doc.answers_sanitized ?? [])
      : [doc.answer_sanitized]
  };
}

function matchesSearch (doc, kind, options, regexps) {
  if (!regexps) return true;
  if (regexps.some(re => !re)) return false;

  const texts = searchableTexts(doc, kind);
  const searchType = ['question', 'answer', 'all'].includes(options.searchType) ? options.searchType : 'all';
  const checkQuestion = searchType === 'question' || searchType === 'all';
  const checkAnswer = searchType === 'answer' || searchType === 'all';

  for (const re of regexps) {
    let found = false;
    if (checkQuestion) found = texts.question.some(text => re.test(String(text ?? '')));
    if (!found && checkAnswer) found = texts.answer.some(text => re.test(String(text ?? '')));
    if (!found) return false;
  }
  return true;
}

function builtInMatches (kind, options = {}, { skipWords = false } = {}) {
  const data = loadStore();
  const docs = kind === 'bonus' ? data.allBonuses : data.allTossups;
  const regexps = skipWords ? null : makeWordRegExps(options.words);
  return docs.filter(doc => matchesCommonFilters(doc, options, kind) && matchesSearch(doc, kind, options, regexps));
}

export function shuffle (array) {
  const copy = array.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function sample (array, number) {
  const count = Math.max(0, parseInt(number, 10) || 0);
  if (count === 0) return [];
  if (array.length <= count) return shuffle(array);
  return shuffle(array).slice(0, count);
}

/** All built-in questions matching the same filters as a random database query. */
export function getBuiltInRandomPool (kind, options = {}) {
  return builtInMatches(kind, options);
}

/** Random built-in tossups matching the same filters as getRandomTossups. */
export function getBuiltInRandomTossups (options = {}) {
  return sample(builtInMatches('tossup', options), options.number ?? 1);
}

/** Random built-in bonuses matching the same filters as getRandomBonuses. */
export function getBuiltInRandomBonuses (options = {}) {
  return sample(builtInMatches('bonus', options), options.number ?? 1);
}

/**
 * Draw a uniform random sample of `number` questions from the union of the
 * database questions and the built-in pool. How many built-ins enter the sample
 * follows the hypergeometric distribution, so a small built-in collection does
 * not crowd out the much larger database.
 * @param {object[]} databaseQuestions - a random database sample of at most `number` questions
 * @param {number} databaseCount - total database questions matching the filters
 * @param {object[]} builtInMatches - every built-in question matching the filters
 * @param {number} number - how many questions to return
 */
export function mergeRandomQuestionSample (databaseQuestions, databaseCount, builtInMatches, number) {
  const count = Math.max(0, parseInt(number, 10) || 0);
  if (!builtInMatches.length) return databaseQuestions.slice(0, count);
  const total = Math.max(0, databaseCount) + builtInMatches.length;
  if (total === 0 || count === 0) return [];

  const draws = Math.min(count, total);
  let builtInTake = 0;
  let remainingBuiltIn = builtInMatches.length;
  let remainingTotal = total;
  for (let i = 0; i < draws; i++) {
    if (Math.random() < remainingBuiltIn / remainingTotal) {
      builtInTake++;
      remainingBuiltIn--;
    }
    remainingTotal--;
  }

  const databaseTake = draws - builtInTake;
  const chosenDatabase = shuffle(databaseQuestions).slice(0, databaseTake);
  const chosenBuiltIn = shuffle(builtInMatches).slice(0, builtInTake);
  return shuffle([...chosenDatabase, ...chosenBuiltIn]);
}

function compareForQuery (a, b) {
  const bySet = compareSetNames(a.set?.name, b.set?.name);
  if (bySet !== 0) return bySet;
  if (a.packet?.number !== b.packet?.number) return (a.packet?.number ?? 0) - (b.packet?.number ?? 0);
  return (a.number ?? a.tossupNumber ?? 0) - (b.number ?? b.tossupNumber ?? 0);
}

/**
 * Every built-in tossup or bonus matching the validated getQuery options, in
 * display order (sets in numerical/year order, then packet and question number).
 */
export function getBuiltInQueryMatches (kind, options = {}) {
  return builtInMatches(kind, options).slice().sort(compareForQuery);
}

export function sampleBuiltInQuestions (kind, options = {}, number = 1) {
  return sample(builtInMatches(kind, options), number);
}

/** Built-in questions in a set, like getSet. */
export function getBuiltInSet ({ setName, packetNumbers, categories, subcategories, rounds, questionType = 'tossup', reverse = false }) {
  const data = loadStore();
  const setRecord = data.setsByName.get(setName);
  if (!setRecord) return [];

  const packetNumbersSet = new Set((Array.isArray(packetNumbers) ? packetNumbers : []).map(Number));
  const roundPattern = roundsFilter(rounds)?.$regex ?? null;
  const roundRegex = roundPattern ? new RegExp(roundPattern, 'i') : null;
  const docs = [];
  for (const record of setRecord.packets.values()) {
    if (packetNumbersSet.size && !packetNumbersSet.has(record.packet.number)) continue;
    if (roundRegex && !roundRegex.test(record.packet.name)) continue;
    for (const doc of questionType === 'bonus' ? record.bonuses : record.tossups) {
      if (categories?.length && !categories.includes(doc.category)) continue;
      if (subcategories?.length && !subcategories.includes(doc.subcategory)) continue;
      docs.push(doc);
    }
  }
  docs.sort((a, b) => (a.packet.number - b.packet.number) || (a.number - b.number));
  if (reverse) docs.reverse();
  return docs;
}
