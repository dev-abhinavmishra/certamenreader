// Set names follow the convention "<Tournament> <Level> <Year>", e.g.
// "Harvard High School 2015" or "Yale Middle School 2024". Legacy uploads
// may still use Novice/Intermediate/Advanced; those words map onto Middle
// School, High School, and College. The home page groups sets into tournament
// series and links to /db?series=<name>; the database page expands that back
// into the individual set names. Both sides — and the unified set picker —
// share this single parser so they can never drift apart.

import {
  LEVELS,
  levelLabel,
  levelValue,
  levelValueFromName,
  sortLevelValues
} from './levels.js';

const LEGACY_WORDS = new Set(['novice', 'intermediate', 'advanced', 'elite']);
const SINGLE_WORD_LEVELS = new Set(['college', ...LEGACY_WORDS]);

const DIFF_LABEL = Object.fromEntries(LEVELS.map(level => [level.value, level.label]));

// Built-in packets from the DOE National Science Bowl sample PDFs. They are
// labelled with their division, set number, and round in packet names.
const OFFICIAL_SAMPLE_SET = /^DOE National Science Bowl (High School|Middle School|College) Sample Set (\d+)$/;
const OFFICIAL_SAMPLE_YEAR = 2022;
const OFFICIAL_SAMPLE_YEARS = {
  'High School': {
    1: 2009, 2: 2012, 3: 2007, 4: 2011, 5: 2011, 6: 2012, 7: 2013, 8: 2014, 9: 2015,
    10: 2016, 11: 2017, 12: 2018, 13: 2019, 14: 2019, 15: 2020, 16: 2021, 17: 2022
  },
  'Middle School': {
    1: 2009, 2: 2008, 3: 2007, 4: 2010, 5: 2011, 6: 2012, 7: 2013, 8: 2014, 9: 2015,
    10: 2016, 11: 2017, 12: 2018, 13: 2019, 14: 2020, 15: 2021, 16: 2022
  }
};

function parseOfficialSampleSet (setName) {
  const match = OFFICIAL_SAMPLE_SET.exec(String(setName ?? '').trim());
  return match ? { division: match[1], setNumber: parseInt(match[2], 10) } : null;
}

function isOfficialSampleSetName (setName) {
  return parseOfficialSampleSet(setName) !== null;
}

/** Split a standard "<Tournament> <Level> <Year>" name into its parts. */
function splitStandardName (setName) {
  if (isOfficialSampleSetName(setName)) return null;
  const parts = String(setName ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length < 3 || !/^\d{4}$/.test(parts[parts.length - 1])) return null;
  const year = parseInt(parts[parts.length - 1], 10);
  const rest = parts.slice(0, -1);
  if (rest.length < 2) return null;

  const lastTwo = rest.slice(-2).join(' ').toLowerCase();
  if (lastTwo === 'high school' || lastTwo === 'middle school') {
    const tournamentParts = rest.slice(0, -2);
    if (!tournamentParts.length) return null;
    return { tournament: tournamentParts.join(' '), levelWord: rest.slice(-2).join(' '), level: levelValue(lastTwo), year };
  }

  const last = rest[rest.length - 1].toLowerCase();
  if (SINGLE_WORD_LEVELS.has(last)) {
    const tournamentParts = rest.slice(0, -1);
    if (!tournamentParts.length) return null;
    return { tournament: tournamentParts.join(' '), levelWord: rest[rest.length - 1], level: levelValue(last), year };
  }
  return null;
}

function parseTournament (setName) {
  const official = parseOfficialSampleSet(setName);
  if (official) return `DOE National Science Bowl ${official.division} Sample Packets`;
  const standard = splitStandardName(setName);
  if (standard) return standard.tournament;
  return String(setName ?? '').trim();
}

function parseYear (setName) {
  const official = parseOfficialSampleSet(setName);
  if (official) return OFFICIAL_SAMPLE_YEARS[official.division]?.[official.setNumber] ?? OFFICIAL_SAMPLE_YEAR;
  const standard = splitStandardName(setName);
  if (standard) return standard.year;
  const parts = String(setName ?? '').trim().split(/\s+/);
  if (parts.length < 2) return null;
  const raw = parts[parts.length - 1];
  if (!/^\d{4}$/.test(raw)) return null;
  const y = parseInt(raw, 10);
  return Number.isFinite(y) ? y : null;
}

/** Canonical level value (5 High School, 1 Middle School, 10 College) or null. */
function parseDifficultyValue (setName) {
  const official = parseOfficialSampleSet(setName);
  if (official) return levelValue(official.division);
  return splitStandardName(setName)?.level ?? null;
}

/** Whether a set name follows "<Tournament> <Level> <YYYY>". */
function isStandardSetName (setName) {
  return splitStandardName(setName) !== null;
}

/** Extract the level label for standard set names, else full name. */
function levelWord (setName) {
  const official = parseOfficialSampleSet(setName);
  if (official) return levelLabel(official.division);
  const standard = splitStandardName(setName);
  if (standard) return levelLabel(standard.level);
  return String(setName ?? '').trim();
}

/** Level for a set name, falling back to level words found in the name. */
function setLevel (setName) {
  return parseDifficultyValue(setName) ?? levelValueFromName(setName);
}

/** Compare two strings with digit runs treated as numbers (Set 2 before Set 10). */
function naturalCompare (a, b) {
  const ax = String(a ?? '').match(/\d+|\D+/g) ?? [];
  const bx = String(b ?? '').match(/\d+|\D+/g) ?? [];
  const length = Math.max(ax.length, bx.length);
  for (let i = 0; i < length; i++) {
    const ac = ax[i] ?? '';
    const bc = bx[i] ?? '';
    if (ac === bc) continue;
    const an = /^\d+$/.test(ac);
    const bn = /^\d+$/.test(bc);
    if (an && bn) {
      const diff = Number(ac) - Number(bc);
      if (diff !== 0) return diff;
      return ac.length - bc.length;
    }
    const al = ac.toLowerCase();
    const bl = bc.toLowerCase();
    if (al !== bl) return al < bl ? -1 : 1;
  }
  return 0;
}

/** Set number written in a set name (official Sample Set N or "Set N"). */
function setNumberFromName (setName) {
  const official = parseOfficialSampleSet(setName);
  if (official) return official.setNumber;
  const text = String(setName ?? '');
  const match = /\b(?:sample\s+)?set\s*(?:#\s*)?(\d+)\b/i.exec(text) ||
    /\bpacket\s+(\d+)\b/i.exec(text) ||
    /#\s*(\d+)\b/.exec(text);
  return match ? parseInt(match[1], 10) : null;
}

const OFFICIAL_DIVISION_ORDER = { 'High School': 0, 'Middle School': 1, College: 2 };

/**
 * Display order for set names everywhere: official sample sets by division
 * then set number (Set 2 before Set 10); third-party sets by year, then set
 * number, then name. Never plain text order.
 */
function compareSetNames (a, b) {
  const an = String(a ?? '');
  const bn = String(b ?? '');
  if (an === bn) return 0;

  const ao = parseOfficialSampleSet(an);
  const bo = parseOfficialSampleSet(bn);
  if (ao && bo) {
    const division = (OFFICIAL_DIVISION_ORDER[ao.division] ?? 9) - (OFFICIAL_DIVISION_ORDER[bo.division] ?? 9);
    if (division !== 0) return division;
    if (ao.setNumber !== bo.setNumber) return ao.setNumber - bo.setNumber;
    return naturalCompare(an, bn);
  }
  if (ao) return -1;
  if (bo) return 1;

  const ya = parseYear(an);
  const yb = parseYear(bn);
  if (ya !== yb) return (yb ?? -Infinity) - (ya ?? -Infinity);

  const na = setNumberFromName(an);
  const nb = setNumberFromName(bn);
  if (na != null && nb != null && na !== nb) return na - nb;
  return naturalCompare(an, bn);
}

/**
 * Reduce difficulties on the 1-10 scale to the canonical levels (High School,
 * Middle School, College), in display order.
 */
function toLevels (difficulties) {
  const levels = (difficulties || []).map(d => levelValue(d)).filter(Boolean);
  return sortLevelValues(levels);
}

/** How long after it's added a set is promoted as new. */
const NEW_SET_DAYS = 90;

/** @param {string} addedAt - ISO date a set was added, from /api/set-list */
function isRecentlyAdded (addedAt, now = Date.now()) {
  return now - Date.parse(addedAt ?? '') < NEW_SET_DAYS * 24 * 60 * 60 * 1000;
}

/** Every set name belonging to a tournament series. */
function setsInSeries (setList, series) {
  return (setList || []).filter(name => parseTournament(name) === series).sort(compareSetNames);
}

export {
  isRecentlyAdded,
  isOfficialSampleSetName,
  parseOfficialSampleSet,
  DIFF_LABEL,
  parseTournament,
  parseYear,
  parseDifficultyValue,
  isStandardSetName,
  levelWord,
  setLevel,
  setNumberFromName,
  naturalCompare,
  compareSetNames,
  setsInSeries,
  toLevels
};
