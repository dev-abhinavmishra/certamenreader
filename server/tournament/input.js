// Validation for tournament request bodies. Every value that ends up in a
// MongoDB document or query is checked for its exact type here: an object
// where a string was expected could otherwise be read as a query operator.

import {
  DEFAULT_JOIN_WINDOW_MINUTES, FORMATS, JOIN_WINDOW_LIMITS, MODES, SETTING_LIMITS, STATUSES
} from './logic.js';
import { MAPPING_FIELDS, ROLES, isValidEmail } from './team-logic.js';
import { isVoiceAvailable, VOICE_UNAVAILABLE_MESSAGE } from './voice.js';
import { emailKey } from '../email-address.js';
import { parseObjectId } from '../validate.js';

export const NAME_MAX = 100;
export const DESCRIPTION_MAX = 2000;
export const SET_NAME_MAX = 120;
export const ROUND_NAME_MAX = 80;
export const MAX_ROUNDS = 50;
export const PACKET_NUMBER_LIMITS = [1, 999];
export const JOIN_CODE_MAX = 64;
export const USERNAME_MAX = 100;
export const ROUND_ID = /^[0-9a-f]{12}$/;

// Team tournaments.
export const TEAM_NAME_MAX = 100;
export const DIVISION_MAX = 60;
export const PERSON_NAME_MAX = 100;
export const EMAIL_MAX = 254;
export const CSV_MAX = 1024 * 1024;
export const CSV_MAX_ROWS = 5000;
export const MAPPING_TITLE_MAX = 500;
export const IMPORT_KEY_MAX = 200;
export const TEAM_SIZE_LIMITS = Object.freeze([1, 8]);
export const DEFAULT_TEAM_SIZE = 4;
export const MAX_TEAMS = 500;
export const MAX_ROOMS = 200;
export const FORM_ANSWERS_MAX = 100;
export const FORM_ANSWER_MAX = 2000;
const OBJECT_ID_TEXT = /^[0-9a-f]{24}$/i;

export class InputError extends Error {}

const fail = message => { throw new InputError(message); };

export function isPlainObject (value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype;
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;

/**
 * A trimmed string of at most `max` characters.
 * @param {unknown} value
 * @param {{ label: string, max: number, required?: boolean, allowAngles?: boolean, multiline?: boolean }} options
 */
export function readString (value, { label, max, required = false, allowAngles = false, multiline = false }) {
  if (typeof value !== 'string') fail(`${label} must be text.`);
  const s = value.trim();
  if (required && !s) fail(`${label} is required.`);
  if (s.length > max) fail(`${label} can be at most ${max} characters.`);
  if (CONTROL.test(s) || (!multiline && /[\r\n]/.test(s))) fail(`${label} contains characters that aren't allowed.`);
  if (!allowAngles && /[<>]/.test(s)) fail(`${label} can't contain < or >.`);
  return s;
}

/** A number from JSON, or a numeric string from a form field; null otherwise. */
export function readNumber (value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && /^\s*-?\d+(\.\d+)?\s*$/.test(value)) return Number(value);
  return null;
}

function readInteger (value, { label, min, max }) {
  const n = readNumber(value);
  if (n === null || !Number.isInteger(n)) fail(`${label} must be a whole number.`);
  if (n < min || n > max) fail(`${label} must be between ${min} and ${max}.`);
  return n;
}

function readFormat (value) {
  if (typeof value !== 'string' || !FORMATS.includes(value)) fail('Format must be "individual" or "team".');
  return value;
}

function readMode (value, label) {
  if (typeof value !== 'string' || !MODES.includes(value)) fail(`${label} must be "text" or "voice".`);
  if (value === 'voice' && !isVoiceAvailable()) fail(VOICE_UNAVAILABLE_MESSAGE);
  return value;
}

/** Settings fields that are present, each a number clamped into range. */
export function readSettings (settings) {
  if (!isPlainObject(settings)) fail('Settings must be an object.');
  const result = {};
  for (const [key, value] of Object.entries(settings)) {
    if (!(key in SETTING_LIMITS)) fail(`Unknown setting: ${key.slice(0, 40)}.`);
    const n = readNumber(value);
    if (n === null) fail(`Setting ${key} must be a number.`);
    const [min, max] = SETTING_LIMITS[key];
    result[key] = Math.round(Math.min(max, Math.max(min, n)));
  }
  return result;
}

/** A Date from an ISO string, within a sane range. */
export function readDate (value, label) {
  if (typeof value !== 'string' || value.length > 40) fail(`${label} must be a date and time.`);
  const time = Date.parse(value);
  if (!Number.isFinite(time)) fail(`${label} must be a date and time.`);
  const year = new Date(time).getUTCFullYear();
  if (year < 2020 || year > 2100) fail(`${label} must be between 2020 and 2100.`);
  return new Date(time);
}

function body (value) {
  if (!isPlainObject(value)) fail('The request body must be a JSON object.');
  return value;
}

/** POST /api/tournaments. `format` is only present when it was sent (the route defaults it). */
export function parseCreateTournament (input) {
  const b = body(input);
  const result = {
    name: readString(b.name, { label: 'Name', max: NAME_MAX, required: true }),
    description: b.description === undefined || b.description === null
      ? ''
      : readString(b.description, { label: 'Description', max: DESCRIPTION_MAX, multiline: true }),
    mode: b.mode === undefined ? 'text' : readMode(b.mode, 'Mode'),
    answerMode: b.answerMode === undefined ? 'text' : readMode(b.answerMode, 'Answer mode')
  };
  if (b.format !== undefined) result.format = readFormat(b.format);
  return result;
}

/** PATCH /api/tournaments/:id — only the fields given. */
export function parseUpdateTournament (input) {
  const b = body(input);
  const result = {};
  if (b.name !== undefined) result.name = readString(b.name, { label: 'Name', max: NAME_MAX, required: true });
  if (b.description !== undefined) {
    result.description = b.description === null ? '' : readString(b.description, { label: 'Description', max: DESCRIPTION_MAX, multiline: true });
  }
  if (b.format !== undefined) fail('A tournament\'s format can\'t be changed after it is created.');
  if (b.mode !== undefined) result.mode = readMode(b.mode, 'Mode');
  if (b.answerMode !== undefined) result.answerMode = readMode(b.answerMode, 'Answer mode');
  if (b.status !== undefined) {
    if (typeof b.status !== 'string' || !STATUSES.includes(b.status)) fail('Status must be "draft", "open" or "closed".');
    result.status = b.status;
  }
  if (b.settings !== undefined) result.settings = readSettings(b.settings);
  if (Object.keys(result).length === 0) fail('Nothing to change.');
  return result;
}

/**
 * POST /:id/rounds (all of name, setName, packetNumber, startsAt required) and
 * PATCH /:id/rounds/:roundId (partial).
 */
export function parseRound (input, { partial = false } = {}) {
  const b = body(input);
  const result = {};
  const want = key => !partial || b[key] !== undefined;
  if (want('name')) result.name = readString(b.name, { label: 'Round name', max: ROUND_NAME_MAX, required: true });
  if (want('setName')) result.setName = readString(b.setName, { label: 'Set', max: SET_NAME_MAX, required: true, allowAngles: true });
  if (want('packetNumber')) {
    result.packetNumber = readInteger(b.packetNumber, { label: 'Packet number', min: PACKET_NUMBER_LIMITS[0], max: PACKET_NUMBER_LIMITS[1] });
  }
  if (want('startsAt')) result.startsAt = readDate(b.startsAt, 'Start time');
  if (b.joinWindowMinutes !== undefined && b.joinWindowMinutes !== null) {
    result.joinWindowMinutes = readInteger(b.joinWindowMinutes, { label: 'Join window', min: JOIN_WINDOW_LIMITS[0], max: JOIN_WINDOW_LIMITS[1] });
  } else if (!partial) {
    result.joinWindowMinutes = DEFAULT_JOIN_WINDOW_MINUTES;
  }
  if (partial && Object.keys(result).length === 0) fail('Nothing to change.');
  return result;
}

/** POST /:id/register */
export function parseRegister (input) {
  const b = body(input ?? {});
  if (typeof b.code !== 'string' || !b.code || b.code.length > JOIN_CODE_MAX) fail('A valid join code is required.');
  return { code: b.code };
}

/** POST /:id/organizer: the username or email address of the new organizer. */
export function parseOrganizerTransfer (input) {
  const b = body(input ?? {});
  return { to: readString(b.to, { label: 'The new organizer', max: USERNAME_MAX, required: true, allowAngles: false }) };
}

/** POST .../reinstate */
export function parseReinstate (input) {
  const b = input === undefined || input === null ? {} : body(input);
  if (b.extraViolations === undefined || b.extraViolations === null) return { extraViolations: 1 };
  return { extraViolations: readInteger(b.extraViolations, { label: 'Extra violations', min: 1, max: 20 }) };
}

/** POST .../regrade */
export function parseRegrade (input) {
  const b = body(input);
  const questionIndex = readInteger(b.questionIndex, { label: 'Question index', min: 0, max: 999 });
  const bonusIndex = b.bonusIndex === undefined || b.bonusIndex === null
    ? undefined
    : readInteger(b.bonusIndex, { label: 'Bonus index', min: 0, max: 99 });
  if (b.result !== 'correct' && b.result !== 'incorrect') fail('Result must be "correct" or "incorrect".');
  return { questionIndex, bonusIndex, result: b.result };
}

/** A round id from a URL. */
export function isRoundId (value) {
  return typeof value === 'string' && ROUND_ID.test(value);
}

/** A username from a URL (usernames can be emails for accounts that never chose one). */
export function isUsernameParam (value) {
  return typeof value === 'string' && value.length > 0 && value.length <= USERNAME_MAX && !CONTROL.test(value);
}

// ---- team tournaments -------------------------------------------------------------

function readObjectId (value, label) {
  const id = typeof value === 'string' ? parseObjectId(value) : null;
  if (!id) fail(`${label} is not valid.`);
  return id;
}

function readBoolean (value, label) {
  if (typeof value !== 'boolean') fail(`${label} must be true or false.`);
  return value;
}

/** An email address, with the key the roster is unique on. */
export function readEmail (value) {
  const email = readString(value, { label: 'Email', max: EMAIL_MAX, required: true });
  if (!isValidEmail(email)) fail('Enter a valid email address.');
  return { email: email.toLowerCase(), emailKey: emailKey(email) };
}

/** POST /:id/teams (name required) and PATCH /:id/teams/:teamId (partial). */
export function parseTeam (input, { partial = false } = {}) {
  const b = body(input);
  const result = {};
  if (!partial || b.name !== undefined) result.name = readString(b.name, { label: 'Team name', max: TEAM_NAME_MAX, required: true });
  if (b.division !== undefined && b.division !== null) {
    result.division = readString(b.division, { label: 'Division', max: DIVISION_MAX });
  } else if (b.division === null || !partial) {
    result.division = '';
  }
  if (partial && Object.keys(result).length === 0) fail('Nothing to change.');
  return result;
}

/**
 * POST /:id/roster (teamId, email, name required) and PATCH /:id/roster/:rosterId (partial).
 * @returns {{ teamId?: import('mongodb').ObjectId, email?: string, emailKey?: string, name?: string, role?: string, captain?: boolean }}
 */
export function parseRosterMember (input, { partial = false } = {}) {
  const b = body(input);
  const result = {};
  const want = key => !partial || b[key] !== undefined;
  if (want('teamId')) result.teamId = readObjectId(b.teamId, 'Team');
  if (want('email')) Object.assign(result, readEmail(b.email));
  if (want('name')) result.name = readString(b.name, { label: 'Name', max: PERSON_NAME_MAX, required: true });
  if (b.role !== undefined) {
    if (typeof b.role !== 'string' || !ROLES.includes(b.role)) fail('Role must be "player" or "coach".');
    result.role = b.role;
  } else if (!partial) {
    result.role = 'player';
  }
  if (b.captain !== undefined) result.captain = readBoolean(b.captain, 'Captain');
  else if (!partial) result.captain = false;
  if (partial && Object.keys(result).length === 0) fail('Nothing to change.');
  if (result.role === 'coach' && result.captain === true) fail('Only a player can be captain.');
  return result;
}

function readCsv (value) {
  if (typeof value !== 'string') fail('The CSV must be text.');
  if (value.length > CSV_MAX) fail('The CSV can be at most 1 MB.');
  if (!value.trim()) fail('The CSV is empty.');
  return value;
}

function readTeamSize (value) {
  return readInteger(value, { label: 'Team size', min: TEAM_SIZE_LIMITS[0], max: TEAM_SIZE_LIMITS[1] });
}

/**
 * Which form question (column header) holds each roster field. Email is
 * required; the others may be left out or null.
 * @returns {{ email: string, name: string|null, team: string|null, division: string|null, role: string|null, captain: string|null }}
 */
export function readMapping (value) {
  if (!isPlainObject(value)) fail('The mapping must be an object.');
  const result = {};
  for (const key of Object.keys(value)) {
    if (!MAPPING_FIELDS.includes(key)) fail(`Unknown mapping field: ${key.slice(0, 40)}.`);
  }
  for (const field of MAPPING_FIELDS) {
    const title = value[field];
    if (title === undefined || title === null || title === '') {
      result[field] = null;
    } else {
      if (typeof title !== 'string') fail(`The ${field} column must be text.`);
      if (title.length > MAPPING_TITLE_MAX) fail(`The ${field} column name can be at most ${MAPPING_TITLE_MAX} characters.`);
      // eslint-disable-next-line no-control-regex
      if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(title)) fail(`The ${field} column name contains characters that aren't allowed.`);
      result[field] = title.trim() || null;
    }
  }
  if (!result.email) fail('Choose the column that holds email addresses.');
  return result;
}

/** POST /:id/import/preview */
export function parseImportPreview (input) {
  return { csv: readCsv(body(input).csv) };
}

/** POST /:id/import — teamSize is null when not sent. */
export function parseImport (input) {
  const b = body(input);
  return {
    csv: readCsv(b.csv),
    mapping: readMapping(b.mapping),
    teamSize: b.teamSize === undefined || b.teamSize === null ? null : readTeamSize(b.teamSize),
    saveMapping: b.saveMapping === undefined || b.saveMapping === null ? false : readBoolean(b.saveMapping, 'saveMapping')
  };
}

/** PUT /:id/import/mapping */
export function parseImportMapping (input) {
  const b = body(input);
  const result = { mapping: readMapping(b.mapping) };
  if (b.teamSize !== undefined && b.teamSize !== null) result.teamSize = readTeamSize(b.teamSize);
  return result;
}

/**
 * POST /:id/import/form-response, sent by a Google Apps Script. Answers are
 * question title → text, or a list of texts for checkbox questions (joined).
 * @returns {{ key: string, answers: Map<string, string> }}
 */
export function parseFormResponse (input) {
  const b = body(input);
  if (typeof b.key !== 'string' || !b.key || b.key.length > IMPORT_KEY_MAX) fail('A valid key is required.');
  if (!isPlainObject(b.answers)) fail('Answers must be an object.');
  const entries = Object.entries(b.answers);
  if (entries.length > FORM_ANSWERS_MAX) fail('Too many answers.');
  const answers = new Map();
  for (const [title, value] of entries) {
    if (title.length > MAPPING_TITLE_MAX) fail('A question title is too long.');
    let text;
    if (typeof value === 'string') {
      text = value;
    } else if (Array.isArray(value) && value.length <= 50 && value.every(v => typeof v === 'string')) {
      text = value.join(', ');
    } else {
      fail('Each answer must be text or a list of texts.');
    }
    if (text.length > FORM_ANSWER_MAX) fail('An answer is too long.');
    answers.set(title.trim(), text);
  }
  return { key: b.key, answers };
}

/** POST /:id/rounds/:roundId/matches/auto */
export function parseAutoMatches (input) {
  const b = body(input);
  if (b.method !== 'random' && b.method !== 'standings') fail('Method must be "random" or "standings".');
  return {
    method: b.method,
    byDivision: b.byDivision === undefined || b.byDivision === null ? false : readBoolean(b.byDivision, 'byDivision')
  };
}

/**
 * PUT /:id/rounds/:roundId/matches — rooms of one to three teams, each team
 * at most once.
 * @returns {{ rooms: import('mongodb').ObjectId[][] }}
 */
export function parseRooms (input) {
  const b = body(input);
  if (!Array.isArray(b.rooms) || b.rooms.length > MAX_ROOMS) fail(`Rooms must be a list of at most ${MAX_ROOMS}.`);
  const seen = new Set();
  const rooms = b.rooms.map((room, i) => {
    if (!isPlainObject(room) || !Array.isArray(room.teamIds) || room.teamIds.length < 1 || room.teamIds.length > 3) {
      fail(`Room ${i + 1} must have one to three teams.`);
    }
    return room.teamIds.map(value => {
      const id = readObjectId(value, 'Team');
      const key = String(id);
      if (seen.has(key)) fail('A team can only be in one room per round.');
      seen.add(key);
      return id;
    });
  });
  return { rooms };
}

/**
 * PUT /:id/matches/:matchId/lineup — the shape only; whether the seats are
 * players of the team is checked against the roster (team-logic validateLineup).
 * @returns {{ teamId: import('mongodb').ObjectId, seats: (string|null)[], captainSeat: number }}
 */
export function parseLineup (input) {
  const b = body(input);
  const teamId = readObjectId(b.teamId, 'Team');
  if (!Array.isArray(b.seats) || b.seats.length !== 4) fail('Seats must be a list of four.');
  const seats = b.seats.map(value => {
    if (value === null) return null;
    if (typeof value !== 'string' || !OBJECT_ID_TEXT.test(value)) fail('Each seat must be a roster id or empty.');
    return value.toLowerCase();
  });
  const captainSeat = readInteger(b.captainSeat, { label: 'Captain seat', min: 1, max: 4 });
  return { teamId, seats, captainSeat };
}
