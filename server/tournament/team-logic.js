// Pure rules for team tournaments: reading a Google Forms CSV, sorting
// sign-ups into teams, lineups and putting teams into rooms. Nothing here
// touches MongoDB, sockets or timers, so it can be tested directly.

import { emailKey } from '../email-address.js';

export const MAPPING_FIELDS = Object.freeze(['email', 'name', 'team', 'division', 'role', 'captain']);
export const ROLES = Object.freeze(['player', 'coach']);
export const TABLES = Object.freeze(['A', 'B', 'C']);
export const SEAT_COUNT = 4;
export const DEFAULT_TEAM_SIZE = 4;

const TEXT_MAX = { name: 100, team: 100, division: 60, email: 254 };

// ---- CSV ----------------------------------------------------------------------------

/**
 * Parses CSV text (RFC 4180, as Google Sheets exports it): quoted fields may
 * hold commas, newlines and doubled quotes; CRLF, LF and CR all end a row; a
 * leading byte-order mark is dropped. Lenient where the RFC is strict: a quote
 * inside an unquoted field is kept as text, text after a closing quote is
 * kept, and an unterminated quote runs to the end of the input.
 * @param {string} text
 * @returns {string[][]} every row, blank lines included (as [''])
 */
export function parseCsv (text) {
  let s = String(text ?? '');
  if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1);
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  let atFieldStart = true;
  const endField = () => {
    row.push(field);
    field = '';
    atFieldStart = true;
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        field += c;
      }
      continue;
    }
    if (c === '"' && atFieldStart) {
      quoted = true;
      atFieldStart = false;
    } else if (c === ',') {
      endField();
    } else if (c === '\r') {
      if (s[i + 1] === '\n') i++;
      endRow();
    } else if (c === '\n') {
      endRow();
    } else {
      field += c;
      atFieldStart = false;
    }
  }
  // The last row, unless the text ended with a newline.
  if (field !== '' || row.length > 0 || quoted) endRow();
  return rows;
}

/**
 * The header row and the non-blank data rows of a CSV. Row numbers are the
 * spreadsheet's: the header is row 1, so the first data row is row 2.
 * @returns {{ headers: string[], rows: { rowNumber: number, cells: string[] }[] }}
 */
export function readCsvTable (text) {
  const all = parseCsv(text);
  const headers = (all[0] ?? []).map(h => h.trim());
  const rows = [];
  for (let i = 1; i < all.length; i++) {
    if (all[i].every(cell => cell.trim() === '')) continue;
    rows.push({ rowNumber: i + 1, cells: all[i] });
  }
  return { headers, rows };
}

// ---- mapping ------------------------------------------------------------------------

const normHeader = header => String(header).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const has = (h, re) => re.test(h);

const SCORERS = {
  email (h) {
    if (!has(h, /\be ?mail\b/)) return 0;
    if (h === 'email' || h === 'email address' || h === 'e mail' || h === 'e mail address') return 10;
    if (has(h, /\b(parent|guardian|coach|sponsor|teacher|advisor|adviser|mom|dad|emergency)\b/)) return 1;
    return 6;
  },
  captain (h) {
    return has(h, /\bcaptain\b/) ? 10 : 0;
  },
  role (h) {
    if (has(h, /\bplayer\b/) && has(h, /\bcoach\b/)) return 10;
    if (has(h, /\brole\b/)) return 9;
    if (has(h, /\b(participant|registrant|registration|attendee) type\b/)) return 7;
    if (has(h, /\b(position|competing as|signing up as|attending as)\b/)) return 5;
    return 0;
  },
  division (h) {
    if (has(h, /\bdivision\b/)) return 10;
    if (has(h, /\bgrade\b/)) return 0;
    if (has(h, /\blevel\b/)) return 8;
    if (has(h, /\bbracket\b/)) return 6;
    return 0;
  },
  team (h) {
    if (has(h, /\bteam\b/) && !has(h, /\b(size|number of|how many)\b/)) return 10;
    if (has(h, /\bschool\b/)) return 8;
    if (has(h, /\bchapter\b/)) return 8;
    if (has(h, /\bclub\b/)) return 6;
    if (has(h, /\b(organization|organisation|institution|delegation|affiliation)\b/)) return 5;
    return 0;
  },
  name (h) {
    if (!has(h, /\bname\b/)) return 0;
    if (h === 'name' || h === 'full name' || h === 'your name' || h === 'your full name') return 10;
    if (has(h, /\b(team|school|chapter|club|parent|guardian|coach|sponsor|teacher|user|organization|organisation)\b/)) return 0;
    if (has(h, /\b(student|player|participant|competitor)\b/)) return 9;
    if (has(h, /\b(first|last|given|family|sur)\b/) || has(h, /\bsurname\b/)) return 3;
    return 6;
  }
};

// Specific columns are claimed first so "Team captain?" isn't taken as the team.
const SUGGEST_ORDER = ['email', 'captain', 'role', 'division', 'team', 'name'];

/**
 * Guesses which column holds each roster field, from the header names.
 * @param {string[]} headers
 * @returns {{ email: string|null, name: string|null, team: string|null, division: string|null, role: string|null, captain: string|null }}
 */
export function suggestMapping (headers) {
  const list = (Array.isArray(headers) ? headers : []).map(h => String(h ?? '').trim());
  const used = new Set();
  const result = { email: null, name: null, team: null, division: null, role: null, captain: null };
  for (const field of SUGGEST_ORDER) {
    let best = -1;
    let bestScore = 0;
    list.forEach((header, i) => {
      if (!header || used.has(i)) return;
      const score = SCORERS[field](normHeader(header));
      if (score > bestScore) {
        best = i;
        bestScore = score;
      }
    });
    if (best >= 0) {
      used.add(best);
      result[field] = list[best];
    }
  }
  return result;
}

/** The index of a mapped column: exact header first, then ignoring case and spacing. */
export function findColumn (headers, title) {
  if (!title) return -1;
  const exact = headers.indexOf(title);
  if (exact >= 0) return exact;
  const key = nameKey(title);
  return headers.findIndex(h => nameKey(h) === key);
}

/** Mapped titles that aren't columns of this CSV. */
export function missingColumns (headers, mapping) {
  return MAPPING_FIELDS.filter(field => mapping[field] && findColumn(headers, mapping[field]) < 0)
    .map(field => mapping[field]);
}

/**
 * One import record per data row. A field is null when no column is mapped
 * to it, and a string (possibly empty) when one is.
 */
export function recordsFromTable ({ headers, rows }, mapping) {
  const columns = {};
  for (const field of MAPPING_FIELDS) columns[field] = findColumn(headers, mapping[field]);
  return rows.map(({ rowNumber, cells }) => {
    const record = { rowNumber };
    for (const field of MAPPING_FIELDS) {
      record[field] = columns[field] < 0 ? null : (cells[columns[field]] ?? '');
    }
    return record;
  });
}

/**
 * The import record for one Google Forms response.
 * @param {Map<string, string>} answers - question title → answer text
 * @param {object} mapping
 */
export function recordFromAnswers (answers, mapping) {
  const titles = [...answers.keys()];
  const record = { rowNumber: null };
  for (const field of MAPPING_FIELDS) {
    if (!mapping[field]) {
      record[field] = null;
      continue;
    }
    const i = findColumn(titles, mapping[field]);
    record[field] = i < 0 ? '' : answers.get(titles[i]);
  }
  return record;
}

// ---- values -------------------------------------------------------------------------

/** A team name's identity: trimmed, single-spaced, lower-case. */
export function nameKey (value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Text from a form answer made safe to store and show: one line, no < >, at most max characters. */
export function cleanText (value, max) {
  return String(value ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x1f\x7f<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .trim();
}

/** 'coach' when the answer mentions coach, else 'player'. */
export function parseRole (value) {
  return /coach/i.test(String(value ?? '')) ? 'coach' : 'player';
}

const CAPTAIN_VALUES = new Set(['yes', 'true', 'y', 'x', '1', 'captain']);

/** Whether an answer marks the person as captain: yes / true / y / x / 1 / captain. */
export function parseCaptain (value) {
  return CAPTAIN_VALUES.has(String(value ?? '').trim().toLowerCase().replace(/[.!]+$/, ''));
}

/** A plausible email address (one @, a dotted domain, no spaces or brackets). */
export function isValidEmail (value) {
  if (typeof value !== 'string' || value.length > TEXT_MAX.email) return false;
  if (!/^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:".]{2,}$/.test(value)) return false;
  return emailKey(value) !== null;
}

// ---- sorting sign-ups into teams ----------------------------------------------------

const DEALT_TEAM = /^team (\d+)$/;

/**
 * Plans an import: which teams to create and which roster rows to add or
 * change. Pure: the caller applies it. Upserts by email key and never removes
 * anyone, so importing the same rows again changes nothing.
 *
 * Sorting: rows with the same team value (ignoring case and spacing; plus the
 * same division value when a division column is mapped) form one team. Rows
 * with no team value are dealt, in sign-up order, into "Team 1", "Team 2", …
 * of `teamSize` players each (within their division when one is mapped).
 * Someone already on the roster with no team value keeps their team. A
 * captain value makes a player captain only when their team has none yet;
 * the import never takes captaincy away.
 *
 * @param {object[]} records - from recordsFromTable / recordFromAnswers
 * @param {{ teamSize?: number, teams?: object[], roster?: object[] }} existing - the tournament's teams and roster rows
 * @returns {{
 *   newTeams: { ref: string, name: string, nameKey: string, division: string, groupKey: string }[],
 *   inserts: { rowNumber: number|null, teamRef: string, email: string, emailKey: string, name: string, role: string, captain: boolean, order: number }[],
 *   updates: { rowNumber: number|null, _id: any, set: object, teamRef?: string }[],
 *   results: { rowNumber: number|null, result: 'added'|'updated'|'unchanged'|'skipped', reason?: string }[],
 *   summary: { rows: number, added: number, updated: number, unchanged: number, teamsCreated: number, skipped: { row: number|null, reason: string }[] }
 * }}
 */
export function planImport (records, { teamSize = DEFAULT_TEAM_SIZE, teams = [], roster = [] } = {}) {
  const teamsByRef = new Map();
  for (const team of teams) {
    teamsByRef.set(String(team._id), {
      ref: String(team._id),
      name: team.name,
      nameKey: team.nameKey ?? nameKey(team.name),
      divisionKey: nameKey(team.division),
      groupKey: team.groupKey ?? null,
      players: 0,
      maxOrder: 0,
      captainKey: null
    });
  }
  const members = new Map();
  for (const row of roster) {
    const team = teamsByRef.get(String(row.teamId));
    members.set(row.emailKey, { row, teamRef: team ? team.ref : String(row.teamId) });
    if (!team) continue;
    if (row.role === 'player') team.players++;
    team.maxOrder = Math.max(team.maxOrder, Number(row.order) || 0);
    if (row.captain && row.role === 'player') team.captainKey = row.emailKey;
  }

  const plan = { newTeams: [], inserts: [], updates: [], results: [] };
  const summary = { rows: records.length, added: 0, updated: 0, unchanged: 0, teamsCreated: 0, skipped: [] };
  const takenKeys = () => new Set([...teamsByRef.values()].map(t => t.nameKey));

  const createTeam = (name, division, groupKey) => {
    const ref = `new:${plan.newTeams.length}`;
    const team = { ref, name, nameKey: nameKey(name), divisionKey: nameKey(division), groupKey, players: 0, maxOrder: 0, captainKey: null };
    teamsByRef.set(ref, team);
    plan.newTeams.push({ ref, name, nameKey: team.nameKey, division, groupKey });
    return team;
  };

  const teamFor = (teamValue, division) => {
    const key = nameKey(teamValue);
    const groupKey = division === null ? key : `${key}|${nameKey(division)}`;
    const all = [...teamsByRef.values()];
    const found = all.find(t => t.groupKey === groupKey) ??
      all.find(t => t.nameKey === key && (division === null || t.divisionKey === nameKey(division)));
    if (found) return found;
    const taken = takenKeys();
    const candidates = [teamValue];
    if (division) candidates.push(`${teamValue} (${division})`);
    for (let n = 2; ; n++) {
      candidates.push(`${teamValue} (${n})`);
      const name = candidates.find(c => !taken.has(nameKey(c)));
      if (name) return createTeam(name, division ?? '', groupKey);
    }
  };

  const dealtTeam = division => {
    const divisionKey = nameKey(division);
    const open = [...teamsByRef.values()]
      .filter(t => DEALT_TEAM.test(t.nameKey) && t.divisionKey === divisionKey && t.players < teamSize)
      .sort((a, b) => Number(a.nameKey.match(DEALT_TEAM)[1]) - Number(b.nameKey.match(DEALT_TEAM)[1]));
    if (open.length) return open[0];
    const taken = takenKeys();
    let n = 1;
    while (taken.has(`team ${n}`)) n++;
    return createTeam(`Team ${n}`, division, null);
  };

  const skip = (record, reason) => {
    summary.skipped.push({ row: record.rowNumber, reason });
    plan.results.push({ rowNumber: record.rowNumber, result: 'skipped', reason });
  };

  const seen = new Map();
  for (const record of records) {
    const email = String(record.email ?? '').trim().toLowerCase();
    if (!email) {
      skip(record, 'No email address.');
      continue;
    }
    if (!isValidEmail(email)) {
      skip(record, 'Not a valid email address.');
      continue;
    }
    const key = emailKey(email);
    if (seen.has(key)) {
      skip(record, seen.get(key) === null ? 'Duplicate email address.' : `Same email address as row ${seen.get(key)}.`);
      continue;
    }
    seen.set(key, record.rowNumber);

    const existing = members.get(key);
    const role = record.role !== null ? parseRole(record.role) : (existing?.row.role ?? 'player');
    const name = (record.name !== null && cleanText(record.name, TEXT_MAX.name)) ||
      existing?.row.name || (role === 'coach' ? 'Coach' : 'Player');
    const teamValue = record.team !== null ? cleanText(record.team, TEXT_MAX.team) : '';
    const division = record.division !== null ? cleanText(record.division, TEXT_MAX.division) : null;

    let team;
    if (teamValue) {
      team = teamFor(teamValue, division);
    } else if (existing) {
      team = teamsByRef.get(existing.teamRef) ?? null;
    } else if (role === 'coach') {
      skip(record, 'A coach needs a team name.');
      continue;
    } else {
      team = dealtTeam(division ?? '');
    }
    const teamRef = team ? team.ref : existing.teamRef;

    const wantsCaptain = record.captain !== null && parseCaptain(record.captain) && role === 'player';

    if (!existing) {
      const captain = wantsCaptain && !team.captainKey;
      if (captain) team.captainKey = key;
      if (role === 'player') team.players++;
      team.maxOrder++;
      plan.inserts.push({ rowNumber: record.rowNumber, teamRef, email, emailKey: key, name, role, captain, order: team.maxOrder });
      plan.results.push({ rowNumber: record.rowNumber, result: 'added' });
      summary.added++;
      continue;
    }

    const row = existing.row;
    const moved = teamRef !== existing.teamRef;
    const oldTeam = teamsByRef.get(existing.teamRef);
    let captain = Boolean(row.captain) && role === 'player';
    let order = Number(row.order) || 0;
    if (moved || role !== row.role) {
      if (oldTeam) {
        if (row.role === 'player') oldTeam.players--;
        if (oldTeam.captainKey === key) oldTeam.captainKey = null;
      }
      if (team) {
        if (role === 'player') team.players++;
        if (captain && team.captainKey && team.captainKey !== key) captain = false;
        if (captain) team.captainKey = key;
      }
    }
    if (moved && team) order = ++team.maxOrder;
    if (wantsCaptain && !captain && team && !team.captainKey) {
      captain = true;
      team.captainKey = key;
    }

    const set = {};
    if (moved) set.teamId = teamRef;
    if (name !== row.name) set.name = name;
    if (role !== row.role) set.role = role;
    if (captain !== Boolean(row.captain)) set.captain = captain;
    if (order !== (Number(row.order) || 0)) set.order = order;
    if (Object.keys(set).length === 0) {
      plan.results.push({ rowNumber: record.rowNumber, result: 'unchanged' });
      summary.unchanged++;
      continue;
    }
    const update = { rowNumber: record.rowNumber, _id: row._id, set };
    if (moved) {
      delete set.teamId;
      update.teamRef = teamRef;
    }
    existing.teamRef = teamRef;
    plan.updates.push(update);
    plan.results.push({ rowNumber: record.rowNumber, result: 'updated' });
    summary.updated++;
  }
  summary.teamsCreated = plan.newTeams.length;
  return { ...plan, summary };
}

// ---- lineups ------------------------------------------------------------------------

const memberId = member => String(member._id ?? member.rosterId);

function playersInOrder (members) {
  return members
    .filter(m => m.role === 'player')
    .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0) || memberId(a).localeCompare(memberId(b)));
}

function firstFilledSeat (seats) {
  const i = seats.findIndex(Boolean);
  return i < 0 ? 1 : i + 1;
}

/**
 * The lineup a team gets until someone sets one: its first four players by
 * sign-up order in seats 1–4, captain in the captain's seat if seated, else
 * the lowest filled seat.
 * @param {object[]} members - the team's roster rows
 * @returns {{ seats: (string|null)[], captainSeat: number, auto: true }}
 */
export function defaultLineup (members) {
  const players = playersInOrder(members ?? []);
  const seats = [];
  for (let i = 0; i < SEAT_COUNT; i++) seats.push(players[i] ? memberId(players[i]) : null);
  const captain = players.find(p => p.captain);
  const captainIndex = captain ? seats.indexOf(memberId(captain)) : -1;
  return { seats, captainSeat: captainIndex >= 0 ? captainIndex + 1 : firstFilledSeat(seats), auto: true };
}

/**
 * Checks a lineup sent by a coach, captain or staff against the team's roster.
 * @param {{ seats: (string|null)[], captainSeat: number }} lineup
 * @param {object[]} members - the team's roster rows
 * @returns {{ error: string } | { lineup: { seats: (string|null)[], captainSeat: number, auto: false } }}
 */
export function validateLineup ({ seats, captainSeat }, members) {
  if (!Array.isArray(seats) || seats.length !== SEAT_COUNT) return { error: 'A lineup has four seats.' };
  const players = new Set((members ?? []).filter(m => m.role === 'player').map(memberId));
  const used = new Set();
  for (const id of seats) {
    if (id === null) continue;
    if (!players.has(id)) return { error: 'Every seat must hold a player on this team.' };
    if (used.has(id)) return { error: 'A player can only sit in one seat.' };
    used.add(id);
  }
  if (!used.size) return { error: 'Seat at least one player.' };
  if (!Number.isInteger(captainSeat) || captainSeat < 1 || captainSeat > SEAT_COUNT || !seats[captainSeat - 1]) {
    return { error: 'The captain must sit in a filled seat.' };
  }
  return { lineup: { seats: seats.slice(), captainSeat, auto: false } };
}

/**
 * A stored lineup brought up to date with the roster: an automatic one is
 * derived again; a hand-made one loses seats whose player left the team or
 * became a coach (and falls back to the default if nobody is left).
 */
export function reconcileLineup (lineup, members) {
  if (!lineup || lineup.auto !== false) return defaultLineup(members);
  const players = new Set((members ?? []).filter(m => m.role === 'player').map(memberId));
  const seats = [];
  for (let i = 0; i < SEAT_COUNT; i++) {
    const id = lineup.seats?.[i] ?? null;
    seats.push(id && players.has(String(id)) && !seats.includes(String(id)) ? String(id) : null);
  }
  if (!seats.some(Boolean)) return defaultLineup(members);
  const captainSeat = seats[(lineup.captainSeat ?? 1) - 1] ? lineup.captainSeat : firstFilledSeat(seats);
  return { seats, captainSeat, auto: false };
}

export function sameLineup (a, b) {
  return Boolean(a) && Boolean(b) && a.captainSeat === b.captainSeat && a.auto === b.auto &&
    a.seats.length === b.seats.length && a.seats.every((id, i) => String(id) === String(b.seats[i]));
}

// ---- rooms --------------------------------------------------------------------------

/**
 * Room sizes for n teams: threes, with the leftover made of twos so nobody
 * plays alone unless there is only one team (4 → 2,2; 5 → 3,2; 7 → 3,2,2).
 */
export function roomSizes (n) {
  if (n <= 0) return [];
  if (n === 1) return [1];
  const threes = Math.floor(n / 3);
  const rest = n % 3;
  if (rest === 0) return Array(threes).fill(3);
  if (rest === 2) return [...Array(threes).fill(3), 2];
  return [...Array(threes - 1).fill(3), 2, 2];
}

function shuffle (list, random) {
  const result = list.slice();
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/**
 * Puts teams into rooms of up to three at tables A, B, C.
 * 'random' shuffles; 'standings' orders by total (highest first) so teams
 * with similar totals meet. With byDivision, each division gets its own rooms
 * (divisions by name, teams without one last).
 * @param {{ _id: any, name: string, division?: string }[]} teams
 * @param {{ method: 'random'|'standings', byDivision?: boolean, totals?: Map<string, number>, random?: () => number }} options
 * @returns {{ room: number, teams: { teamId: string, table: string }[] }[]}
 */
export function assignRooms (teams, { method, byDivision = false, totals = new Map(), random = Math.random } = {}) {
  const partitions = new Map();
  for (const team of teams) {
    const key = byDivision ? nameKey(team.division) : '';
    if (!partitions.has(key)) partitions.set(key, []);
    partitions.get(key).push(team);
  }
  const keys = [...partitions.keys()].sort((a, b) => (a === '') - (b === '') || a.localeCompare(b));
  const groups = [];
  for (const key of keys) {
    let ordered = partitions.get(key);
    if (method === 'standings') {
      const total = team => totals.get(String(team._id)) ?? 0;
      ordered = ordered.slice().sort((a, b) => total(b) - total(a) || String(a.name).localeCompare(String(b.name)));
    } else {
      ordered = shuffle(ordered, random);
    }
    let start = 0;
    for (const size of roomSizes(ordered.length)) {
      groups.push(ordered.slice(start, start + size).map(team => String(team._id)));
      start += size;
    }
  }
  return roomsFromGroups(groups);
}

/** Numbered rooms with table letters, from lists of team ids. */
export function roomsFromGroups (groups) {
  return groups.map((teamIds, i) => ({
    room: i + 1,
    teams: teamIds.map((teamId, j) => ({ teamId: String(teamId), table: TABLES[j] }))
  }));
}
