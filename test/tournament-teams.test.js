// Team tournaments: CSV import, sorting sign-ups into teams, lineups, rooms,
// request validation and what each role is shown.

import {
  InputError, parseAutoMatches, parseCreateTournament, parseFormResponse, parseImport, parseLineup, parseRooms,
  parseRosterMember, parseTeam, parseUpdateTournament, readMapping, readSettings
} from '../server/tournament/input.js';
import { normalizeSettings } from '../server/tournament/logic.js';
import { RoomRegistry } from '../server/tournament/room-registry.js';
import { staffTournamentView, tournamentSummary } from '../server/tournament/shape.js';
import {
  assignRooms, defaultLineup, isValidEmail, missingColumns, parseCaptain, parseCsv, parseRole, planImport,
  readCsvTable, reconcileLineup, recordFromAnswers, recordsFromTable, roomSizes, suggestMapping, validateLineup
} from '../server/tournament/team-logic.js';
import {
  buildTeamStandings, matchView, memberTeamsView, memberTournamentView, staffTeamsView
} from '../server/tournament/team-shape.js';

import { assert } from 'chai';
import mocha from 'mocha';

const throwsInput = (fn, pattern) => assert.throws(fn, InputError, pattern);

/** Applies an import plan to an in-memory tournament, as the data layer does to MongoDB. */
function applyPlan (state, plan) {
  const refs = new Map();
  for (const team of plan.newTeams) {
    const _id = `t${state.teams.length + 1}`;
    state.teams.push({ _id, name: team.name, nameKey: team.nameKey, division: team.division, groupKey: team.groupKey });
    refs.set(team.ref, _id);
  }
  const teamId = ref => refs.get(ref) ?? ref;
  for (const row of plan.inserts) {
    state.roster.push({
      _id: `r${state.roster.length + 1}`,
      teamId: teamId(row.teamRef),
      email: row.email,
      emailKey: row.emailKey,
      name: row.name,
      role: row.role,
      captain: row.captain,
      order: row.order,
      username: null
    });
  }
  for (const update of plan.updates) {
    const row = state.roster.find(r => r._id === update._id);
    Object.assign(row, update.set);
    if (update.teamRef) row.teamId = teamId(update.teamRef);
  }
  return state;
}

const importCsv = (state, csv, mapping, teamSize = 4) => {
  const plan = planImport(recordsFromTable(readCsvTable(csv), mapping), { teamSize, teams: state.teams, roster: state.roster });
  applyPlan(state, plan);
  return plan;
};

const teamOf = (state, email) => state.teams.find(t => t._id === state.roster.find(r => r.email === email).teamId);

mocha.describe('team tournaments: CSV', () => {
  mocha.it('reads quoted fields with commas, newlines and doubled quotes', () => {
    const rows = parseCsv('a,b,c\n"x, y","line 1\nline 2","say ""hi"""\n');
    assert.deepEqual(rows, [['a', 'b', 'c'], ['x, y', 'line 1\nline 2', 'say "hi"']]);
  });

  mocha.it('handles a byte-order mark, CRLF and CR line ends, and a missing final newline', () => {
    assert.deepEqual(parseCsv('﻿name,email\r\nAnn,ann@x.org\r\nBob,bob@x.org'), [['name', 'email'], ['Ann', 'ann@x.org'], ['Bob', 'bob@x.org']]);
    assert.deepEqual(parseCsv('a,b\rc,d\r'), [['a', 'b'], ['c', 'd']]);
    assert.deepEqual(parseCsv('"a\r\nb",c\r\n'), [['a\r\nb', 'c']]);
  });

  mocha.it('keeps empty fields, and is lenient about stray quotes', () => {
    assert.deepEqual(parseCsv('a,,c\n,,\n'), [['a', '', 'c'], ['', '', '']]);
    assert.deepEqual(parseCsv('5" tall,x\n'), [['5" tall', 'x']]);
    assert.deepEqual(parseCsv('"open,x\n'), [['open,x\n']]);
    assert.deepEqual(parseCsv(''), []);
  });

  mocha.it('skips blank rows and numbers rows as the spreadsheet does', () => {
    const table = readCsvTable(' Timestamp ,Email Address\n2026/11/01,a@x.org\n,\n\n2026/11/02,b@x.org\n');
    assert.deepEqual(table.headers, ['Timestamp', 'Email Address']);
    assert.deepEqual(table.rows.map(r => r.rowNumber), [2, 5]);
  });

  mocha.it('reads a Google Sheets export of a sign-up form', () => {
    const csv = '﻿Timestamp,Email Address,Full name,School / team name,Division,Are you a player or a coach?,Team captain?\r\n' +
      '11/1/2026 9:00:00,ann@x.org,Ann Lee,"Walton, GA",Advanced,Player,Yes\r\n' +
      '11/1/2026 9:05:00,coach@x.org,"Pat ""Coach"" Doe",Walton GA,Advanced,Coach,\r\n';
    const table = readCsvTable(csv);
    assert.equal(table.rows.length, 2);
    assert.equal(table.rows[0].cells[3], 'Walton, GA');
    assert.equal(table.rows[1].cells[2], 'Pat "Coach" Doe');
  });
});

mocha.describe('team tournaments: column mapping', () => {
  mocha.it('suggests the usual Google Forms columns', () => {
    const mapping = suggestMapping(['Timestamp', 'Email Address', 'Full name', 'School / team name', 'Latin level', 'Are you a player or a coach?', 'Team captain?']);
    assert.deepEqual(mapping, {
      email: 'Email Address',
      name: 'Full name',
      team: 'School / team name',
      division: 'Latin level',
      role: 'Are you a player or a coach?',
      captain: 'Team captain?'
    });
  });

  mocha.it('prefers the player\'s own email and name over a parent\'s or a school\'s', () => {
    const mapping = suggestMapping(['Parent email', 'Your email', 'School name', 'Student name', 'Chapter', 'Role', 'Division']);
    assert.equal(mapping.email, 'Your email');
    assert.equal(mapping.name, 'Student name');
    assert.equal(mapping.team, 'School name');
    assert.equal(mapping.role, 'Role');
    assert.equal(mapping.division, 'Division');
    assert.isNull(mapping.captain);
  });

  mocha.it('leaves fields it cannot find empty and never maps one column twice', () => {
    assert.deepEqual(suggestMapping(['Timestamp', 'Score']), { email: null, name: null, team: null, division: null, role: null, captain: null });
    const mapping = suggestMapping(['Email', 'Team']);
    assert.equal(mapping.team, 'Team');
    assert.isNull(mapping.name);
  });

  mocha.it('finds mapped columns ignoring case and spacing, and names missing ones', () => {
    const table = readCsvTable('Email Address,Team\na@x.org,Red\n');
    assert.deepEqual(missingColumns(table.headers, { email: 'email  address', team: 'Team', name: 'Name' }), ['Name']);
    const [record] = recordsFromTable(table, { email: 'EMAIL ADDRESS', team: 'Team', name: null });
    assert.deepEqual(record, { rowNumber: 2, email: 'a@x.org', name: null, team: 'Red', division: null, role: null, captain: null });
  });

  mocha.it('builds a record from a form response, joining checkbox answers', () => {
    const answers = parseFormResponse({ key: 'k', answers: { 'Email Address': 'a@x.org', Captain: ['Captain'], Name: 'Ann' } }).answers;
    const record = recordFromAnswers(answers, { email: 'Email Address', name: 'Name', captain: 'Captain', team: 'Team' });
    assert.deepEqual(record, { rowNumber: null, email: 'a@x.org', name: 'Ann', team: '', division: null, role: null, captain: 'Captain' });
  });
});

mocha.describe('team tournaments: values', () => {
  mocha.it('reads roles and captain answers', () => {
    assert.equal(parseRole('Coach / sponsor'), 'coach');
    assert.equal(parseRole('Player'), 'player');
    assert.equal(parseRole(''), 'player');
    for (const yes of ['yes', 'Yes', 'TRUE', 'y', 'x', '1', 'Captain', ' yes. ']) assert.isTrue(parseCaptain(yes), yes);
    for (const no of ['no', '', '0', 'maybe', 'not captain']) assert.isFalse(parseCaptain(no), no);
  });

  mocha.it('validates email addresses', () => {
    for (const ok of ['a@x.org', 'first.last+tag@school.k12.ga.us']) assert.isTrue(isValidEmail(ok), ok);
    for (const bad of ['', 'a', 'a@x', 'a b@x.org', 'a@@x.org', '<a>@x.org', 'a@x.o', 'x'.repeat(250) + '@x.org']) assert.isFalse(isValidEmail(bad), bad);
  });
});

mocha.describe('team tournaments: sorting sign-ups into teams', () => {
  const MAPPING = { email: 'Email', name: 'Name', team: 'Team', division: null, role: 'Role', captain: 'Captain' };

  mocha.it('groups rows by team name ignoring case and spacing', () => {
    const state = { teams: [], roster: [] };
    const plan = importCsv(state, 'Email,Name,Team,Role,Captain\n' +
      'a@x.org,Ann,Walton,Player,\n' +
      'b@x.org,Bob, walton  ,Player,yes\n' +
      'c@x.org,Cy,WALTON,Coach,yes\n' +
      'd@x.org,Di,Lassiter,player,\n', MAPPING);
    assert.equal(state.teams.length, 2);
    assert.deepEqual(state.teams.map(t => t.name), ['Walton', 'Lassiter']);
    assert.equal(teamOf(state, 'b@x.org').name, 'Walton');
    assert.deepEqual(plan.summary, { rows: 4, added: 4, updated: 0, unchanged: 0, teamsCreated: 2, skipped: [] });
    const cy = state.roster.find(r => r.email === 'c@x.org');
    assert.equal(cy.role, 'coach');
    assert.isFalse(cy.captain, 'a coach is never captain');
    assert.isTrue(state.roster.find(r => r.email === 'b@x.org').captain);
    assert.deepEqual(state.roster.filter(r => teamOf(state, r.email).name === 'Walton').map(r => r.order), [1, 2, 3]);
  });

  mocha.it('keeps one captain per team: the first one marked', () => {
    const state = { teams: [], roster: [] };
    importCsv(state, 'Email,Team,Captain\na@x.org,Red,yes\nb@x.org,Red,yes\n', { email: 'Email', team: 'Team', captain: 'Captain' });
    assert.deepEqual(state.roster.map(r => r.captain), [true, false]);
  });

  mocha.it('splits a team name across divisions when a division column is mapped', () => {
    const state = { teams: [], roster: [] };
    importCsv(state, 'Email,Team,Level\na@x.org,Walton,Novice\nb@x.org,Walton,Advanced\nc@x.org,walton,novice\n',
      { email: 'Email', team: 'Team', division: 'Level' });
    assert.deepEqual(state.teams.map(t => [t.name, t.division]), [['Walton', 'Novice'], ['Walton (Advanced)', 'Advanced']]);
    assert.equal(teamOf(state, 'c@x.org').name, 'Walton');
  });

  mocha.it('deals players into teams of N in sign-up order when there is no team column', () => {
    const state = { teams: [], roster: [] };
    const emails = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(c => `${c}@x.org`);
    const plan = importCsv(state, 'Email\n' + emails.join('\n') + '\n', { email: 'Email' }, 3);
    assert.deepEqual(state.teams.map(t => t.name), ['Team 1', 'Team 2', 'Team 3']);
    assert.deepEqual(emails.map(e => teamOf(state, e).name), ['Team 1', 'Team 1', 'Team 1', 'Team 2', 'Team 2', 'Team 2', 'Team 3']);
    assert.equal(plan.summary.teamsCreated, 3);
    assert.deepEqual(state.roster.map(r => r.name), Array(7).fill('Player'));

    // A later sign-up fills the open team first.
    importCsv(state, 'Email\nh@x.org\ni@x.org\nj@x.org\n', { email: 'Email' }, 3);
    assert.deepEqual(['h', 'i', 'j'].map(c => teamOf(state, `${c}@x.org`).name), ['Team 3', 'Team 3', 'Team 4']);
  });

  mocha.it('deals within a division, and only deals players with no team value', () => {
    const state = { teams: [], roster: [] };
    importCsv(state, 'Email,Team,Division,Role\n' +
      'a@x.org,,Novice,\nb@x.org,,Advanced,\nc@x.org,,Novice,\nd@x.org,Red,Novice,\ne@x.org,,Novice,Coach\n',
    { email: 'Email', team: 'Team', division: 'Division', role: 'Role' }, 2);
    assert.equal(teamOf(state, 'a@x.org').name, 'Team 1');
    assert.equal(teamOf(state, 'c@x.org').name, 'Team 1');
    assert.equal(teamOf(state, 'b@x.org').name, 'Team 2');
    assert.equal(teamOf(state, 'b@x.org').division, 'Advanced');
    assert.equal(teamOf(state, 'd@x.org').name, 'Red');
    assert.isUndefined(state.roster.find(r => r.email === 'e@x.org'), 'a coach without a team is skipped');
  });

  mocha.it('skips invalid and duplicate emails with a reason', () => {
    const state = { teams: [], roster: [] };
    const plan = importCsv(state, 'Email,Team\nnot-an-email,Red\n,Red\nA@X.org,Red\na@x.org,Blue\n', { email: 'Email', team: 'Team' });
    assert.deepEqual(plan.summary.skipped, [
      { row: 2, reason: 'Not a valid email address.' },
      { row: 3, reason: 'No email address.' },
      { row: 5, reason: 'Same email address as row 4.' }
    ]);
    assert.equal(plan.summary.added, 1);
    assert.equal(state.roster[0].email, 'a@x.org');
  });

  mocha.it('treats Gmail dots and +tags as the same person', () => {
    const state = { teams: [], roster: [] };
    const plan = importCsv(state, 'Email,Team\njane.doe@gmail.com,Red\njanedoe+latin@gmail.com,Red\n', { email: 'Email', team: 'Team' });
    assert.equal(plan.summary.added, 1);
    assert.equal(plan.summary.skipped.length, 1);
  });

  mocha.it('importing the same rows again is an upsert that changes nothing', () => {
    const csv = 'Email,Name,Team,Role,Captain\na@x.org,Ann,Red,Player,yes\nb@x.org,Bob,Red,Player,yes\nc@x.org,Cy,,Player,\nd@x.org,Di,Blue,Coach,\n';
    const state = { teams: [], roster: [] };
    importCsv(state, csv, MAPPING, 2);
    const before = JSON.stringify(state);
    const again = importCsv(state, csv, MAPPING, 2);
    assert.deepEqual(again.summary, { rows: 4, added: 0, updated: 0, unchanged: 4, teamsCreated: 0, skipped: [] });
    assert.deepEqual(again.inserts, []);
    assert.deepEqual(again.updates, []);
    assert.equal(JSON.stringify(state), before);
  });

  mocha.it('a changed row updates the person, moving them to their new team', () => {
    const state = { teams: [], roster: [] };
    importCsv(state, 'Email,Name,Team,Captain\na@x.org,Ann,Red,yes\nb@x.org,Bob,Red,\n', { email: 'Email', name: 'Name', team: 'Team', captain: 'Captain' });
    const plan = importCsv(state, 'Email,Name,Team,Captain\na@x.org,Ann Lee,Blue,yes\n', { email: 'Email', name: 'Name', team: 'Team', captain: 'Captain' });
    assert.deepEqual(plan.summary, { rows: 1, added: 0, updated: 1, unchanged: 0, teamsCreated: 1, skipped: [] });
    const ann = state.roster.find(r => r.email === 'a@x.org');
    assert.equal(ann.name, 'Ann Lee');
    assert.equal(teamOf(state, 'a@x.org').name, 'Blue');
    assert.isTrue(ann.captain, 'captain of a team that had none');
    assert.equal(ann.order, 1);
    // A captain who moves into a team that has one stops being captain.
    const back = importCsv(state, 'Email,Team,Captain\nb@x.org,Red,yes\na@x.org,Red,\n', { email: 'Email', team: 'Team', captain: 'Captain' });
    assert.equal(back.summary.updated, 2);
    assert.isTrue(state.roster.find(r => r.email === 'b@x.org').captain);
    assert.isFalse(state.roster.find(r => r.email === 'a@x.org').captain);
  });

  mocha.it('reuses a team created by hand with the same name, and keeps imported names safe', () => {
    const state = { teams: [{ _id: 'manual', name: 'Red Team', nameKey: 'red team', division: '' }], roster: [] };
    importCsv(state, 'Email,Name,Team\na@x.org,<b>Ann</b>,  red   TEAM \n', { email: 'Email', name: 'Name', team: 'Team' });
    assert.equal(state.roster[0].teamId, 'manual');
    assert.equal(state.roster[0].name, 'b Ann /b');
    assert.equal(state.teams.length, 1);
  });
});

mocha.describe('team tournaments: lineups', () => {
  const members = [
    { _id: 'p3', role: 'player', captain: false, order: 3 },
    { _id: 'c1', role: 'coach', captain: false, order: 1 },
    { _id: 'p2', role: 'player', captain: false, order: 2 },
    { _id: 'p5', role: 'player', captain: true, order: 5 },
    { _id: 'p4', role: 'player', captain: false, order: 4 },
    { _id: 'p6', role: 'player', captain: false, order: 6 }
  ];

  mocha.it('seats the first four players by sign-up order; the captain\'s seat if seated', () => {
    assert.deepEqual(defaultLineup(members), { seats: ['p2', 'p3', 'p4', 'p5'], captainSeat: 4, auto: true });
    const noCaptainSeated = members.map(m => ({ ...m, captain: m._id === 'p6' }));
    assert.deepEqual(defaultLineup(noCaptainSeated).captainSeat, 1);
    assert.deepEqual(defaultLineup([{ _id: 'x', role: 'player', order: 1 }]), { seats: ['x', null, null, null], captainSeat: 1, auto: true });
    assert.deepEqual(defaultLineup([]), { seats: [null, null, null, null], captainSeat: 1, auto: true });
  });

  mocha.it('accepts distinct players of the team with a filled captain seat', () => {
    assert.deepEqual(validateLineup({ seats: ['p6', null, 'p2', null], captainSeat: 3 }, members),
      { lineup: { seats: ['p6', null, 'p2', null], captainSeat: 3, auto: false } });
    assert.match(validateLineup({ seats: ['c1', null, null, null], captainSeat: 1 }, members).error, /player on this team/);
    assert.match(validateLineup({ seats: ['zz', null, null, null], captainSeat: 1 }, members).error, /player on this team/);
    assert.match(validateLineup({ seats: ['p2', 'p2', null, null], captainSeat: 1 }, members).error, /one seat/);
    assert.match(validateLineup({ seats: [null, null, null, null], captainSeat: 1 }, members).error, /at least one/);
    assert.match(validateLineup({ seats: ['p2', null, null, null], captainSeat: 2 }, members).error, /captain/);
  });

  mocha.it('keeps lineups up to date with the roster', () => {
    assert.deepEqual(reconcileLineup({ seats: ['p2', 'p3', 'p4', 'p5'], captainSeat: 4, auto: true }, members.filter(m => m._id !== 'p3')),
      { seats: ['p2', 'p4', 'p5', 'p6'], captainSeat: 3, auto: true });
    assert.deepEqual(reconcileLineup({ seats: ['p6', 'p3', null, null], captainSeat: 2, auto: false }, members.filter(m => m._id !== 'p3')),
      { seats: ['p6', null, null, null], captainSeat: 1, auto: false });
    assert.deepEqual(reconcileLineup({ seats: ['gone', null, null, null], captainSeat: 1, auto: false }, members), defaultLineup(members));
  });
});

mocha.describe('team tournaments: rooms', () => {
  const teams = n => Array.from({ length: n }, (_, i) => ({ _id: `team${i + 1}`, name: `Team ${i + 1}`, division: i % 2 ? 'Advanced' : 'Novice' }));

  mocha.it('room sizes are threes with twos for leftovers', () => {
    assert.deepEqual(roomSizes(1), [1]);
    assert.deepEqual(roomSizes(2), [2]);
    assert.deepEqual(roomSizes(4), [2, 2]);
    assert.deepEqual(roomSizes(5), [3, 2]);
    assert.deepEqual(roomSizes(7), [3, 2, 2]);
    assert.deepEqual(roomSizes(9), [3, 3, 3]);
    assert.deepEqual(roomSizes(10), [3, 3, 2, 2]);
  });

  mocha.it('every team plays once, nobody alone, tables A/B/C, for 2 to 10 teams', () => {
    for (let n = 2; n <= 10; n++) {
      for (const method of ['random', 'standings']) {
        const rooms = assignRooms(teams(n), { method });
        const ids = rooms.flatMap(r => r.teams.map(t => t.teamId));
        assert.sameMembers(ids, teams(n).map(t => t._id), `${n} teams, ${method}`);
        assert.deepEqual(rooms.map(r => r.room), rooms.map((_, i) => i + 1));
        for (const room of rooms) {
          assert.isAtLeast(room.teams.length, 2);
          assert.isAtMost(room.teams.length, 3);
          assert.deepEqual(room.teams.map(t => t.table), ['A', 'B', 'C'].slice(0, room.teams.length));
        }
        assert.deepEqual(rooms.map(r => r.teams.length), roomSizes(n));
      }
    }
  });

  mocha.it('standings put teams with similar totals together', () => {
    const totals = new Map([['team1', 10], ['team2', 90], ['team3', 50], ['team4', 80], ['team5', 20], ['team6', 60]]);
    const rooms = assignRooms(teams(6), { method: 'standings', totals });
    assert.deepEqual(rooms.map(r => r.teams.map(t => t.teamId)), [['team2', 'team4', 'team6'], ['team3', 'team5', 'team1']]);
  });

  mocha.it('random uses the random source given', () => {
    let seed = 1;
    const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const a = assignRooms(teams(9), { method: 'random', random });
    seed = 1;
    assert.deepEqual(assignRooms(teams(9), { method: 'random', random }), a);
  });

  mocha.it('by division keeps each division in its own rooms', () => {
    const rooms = assignRooms(teams(10), { method: 'random', byDivision: true });
    const division = id => teams(10).find(t => t._id === id).division;
    for (const room of rooms) assert.equal(new Set(room.teams.map(t => division(t.teamId))).size, 1);
    assert.deepEqual(rooms.map(r => r.teams.length), [3, 2, 3, 2]);
    assert.equal(division(rooms[0].teams[0].teamId), 'Advanced');
  });
});

mocha.describe('team tournaments: input validation', () => {
  mocha.it('accepts a format on create and refuses to change it', () => {
    assert.equal(parseCreateTournament({ name: 'Cup', format: 'team' }).format, 'team');
    assert.notProperty(parseCreateTournament({ name: 'Cup' }), 'format');
    throwsInput(() => parseCreateTournament({ name: 'Cup', format: 'teams' }), /Format/);
    throwsInput(() => parseUpdateTournament({ format: 'team' }), /can't be changed/);
  });

  mocha.it('team settings are clamped, and only team tournaments show them', () => {
    assert.deepEqual(readSettings({ challengeSeconds: 5, challengeReviewSeconds: 4000, revealAnswers: '1' }),
      { challengeSeconds: 15, challengeReviewSeconds: 1800, revealAnswers: 1 });
    const team = normalizeSettings({ revealAnswers: 7 }, 'team');
    assert.include(team, { challengeSeconds: 90, challengeReviewSeconds: 180, revealAnswers: 1, buzzSeconds: 5 });
    assert.notProperty(normalizeSettings({}), 'challengeSeconds');
  });

  mocha.it('validates teams and roster members strictly', () => {
    assert.deepEqual(parseTeam({ name: ' Red ' }), { name: 'Red', division: '' });
    assert.deepEqual(parseTeam({ division: 'Novice' }, { partial: true }), { division: 'Novice' });
    throwsInput(() => parseTeam({ name: { $ne: '' } }), /must be text/);
    throwsInput(() => parseTeam({}, { partial: true }), /Nothing/);

    const id = '0123456789abcdef01234567';
    const member = parseRosterMember({ teamId: id, email: ' Ann@X.org ', name: 'Ann' });
    assert.equal(String(member.teamId), id);
    assert.include(member, { email: 'ann@x.org', emailKey: 'ann@x.org', name: 'Ann', role: 'player', captain: false });
    throwsInput(() => parseRosterMember({ teamId: { $gt: '' }, email: 'a@x.org', name: 'A' }), /Team/);
    throwsInput(() => parseRosterMember({ teamId: id, email: ['a@x.org'], name: 'A' }), /Email/);
    throwsInput(() => parseRosterMember({ teamId: id, email: 'nope', name: 'A' }), /valid email/);
    throwsInput(() => parseRosterMember({ teamId: id, email: 'a@x.org', name: 'A', captain: 'yes' }), /true or false/);
    throwsInput(() => parseRosterMember({ teamId: id, email: 'a@x.org', name: 'A', role: 'coach', captain: true }), /Only a player/);
    assert.deepEqual(parseRosterMember({ captain: true }, { partial: true }), { captain: true });
  });

  mocha.it('validates mappings, imports and form responses', () => {
    assert.deepEqual(readMapping({ email: 'Email', team: '', name: null }), { email: 'Email', name: null, team: null, division: null, role: null, captain: null });
    throwsInput(() => readMapping({ name: 'Name' }), /email/);
    throwsInput(() => readMapping({ email: 'Email', $where: 'x' }), /Unknown mapping/);
    throwsInput(() => readMapping({ email: { $ne: 1 } }), /must be text/);
    throwsInput(() => parseImport({ csv: 'a', mapping: { email: 'a' }, teamSize: 9 }), /between 1 and 8/);
    throwsInput(() => parseImport({ csv: 'x'.repeat(1024 * 1024 + 1), mapping: { email: 'a' } }), /1 MB/);
    throwsInput(() => parseImport({ csv: { length: 1 }, mapping: { email: 'a' } }), /must be text/);
    throwsInput(() => parseFormResponse({ key: { $ne: '' }, answers: {} }), /key/);
    throwsInput(() => parseFormResponse({ key: 'k', answers: { a: { $gt: '' } } }), /text or a list/);
    throwsInput(() => parseFormResponse({ key: 'k', answers: [] }), /object/);
  });

  mocha.it('validates rooms and lineups', () => {
    const a = '0123456789abcdef01234567';
    const b = '0123456789abcdef01234568';
    assert.equal(parseRooms({ rooms: [{ teamIds: [a, b] }] }).rooms[0].length, 2);
    throwsInput(() => parseRooms({ rooms: [{ teamIds: [a] }, { teamIds: [a, b] }] }), /one room/);
    throwsInput(() => parseRooms({ rooms: [{ teamIds: [a, b, a, b] }] }), /one to three/);
    throwsInput(() => parseRooms({ rooms: [{ teamIds: [{ $ne: 1 }] }] }), /Team/);
    throwsInput(() => parseAutoMatches({ method: 'swiss' }), /Method/);
    assert.deepEqual(parseLineup({ teamId: a, seats: [b.toUpperCase(), null, null, null], captainSeat: '1' }).seats, [b, null, null, null]);
    throwsInput(() => parseLineup({ teamId: a, seats: [b, null, null], captainSeat: 1 }), /four/);
    throwsInput(() => parseLineup({ teamId: a, seats: [{ $ne: 1 }, null, null, null], captainSeat: 1 }), /roster id/);
    throwsInput(() => parseLineup({ teamId: a, seats: [b, null, null, null], captainSeat: 5 }), /between/);
  });
});

mocha.describe('team tournaments: views', () => {
  const tournament = {
    _id: 'tid',
    name: 'Team Cup',
    description: '',
    organizer: 'olivia',
    format: 'team',
    mode: 'text',
    answerMode: 'text',
    status: 'open',
    joinCode: 'JOIN',
    importKey: 'SECRETKEY',
    importMapping: { email: 'Email Address', extra: 'x' },
    settings: {},
    rounds: [
      { id: 'r1', name: 'Round 1', setName: 'Private Set', packetNumber: 1, startsAt: new Date('2026-11-20T15:00:00Z'), joinWindowMinutes: 10, questionCount: 20 },
      { id: 'r2', name: 'Round 2', setName: 'Private Set', packetNumber: 2, startsAt: new Date('2026-11-20T16:00:00Z'), joinWindowMinutes: 10, questionCount: 20 }
    ]
  };
  const teams = [
    { _id: 'tA', name: 'Red', division: 'Novice' },
    { _id: 'tB', name: 'Blue', division: 'Novice' }
  ];
  const roster = [
    { _id: 'ra1', teamId: 'tA', email: 'ann@secret.org', emailKey: 'ann@secret.org', name: 'Ann', role: 'player', captain: true, order: 1, username: 'ann' },
    { _id: 'ra2', teamId: 'tA', email: 'al@secret.org', emailKey: 'al@secret.org', name: 'Al', role: 'player', captain: false, order: 2, username: null },
    { _id: 'rac', teamId: 'tA', email: 'coach@secret.org', emailKey: 'coach@secret.org', name: 'Coach A', role: 'coach', captain: false, order: 3, username: null },
    { _id: 'rb1', teamId: 'tB', email: 'bo@secret.org', emailKey: 'bo@secret.org', name: 'Bo', role: 'player', captain: false, order: 1, username: 'bo' }
  ];
  const match = (status, extra = {}) => ({
    _id: 'm1',
    tournamentId: 'tid',
    roundId: 'r1',
    room: 1,
    status,
    teams: [
      { teamId: 'tA', table: 'A', lineup: { seats: ['ra1', null, null, null], captainSeat: 1, auto: false } },
      { teamId: 'tB', table: 'B', lineup: { seats: ['rb1', null, null, null], captainSeat: 1, auto: true } }
    ],
    scores: { tA: 40, tB: 15 },
    questions: [{ buzzes: [{ givenAnswer: 'secret answer' }] }],
    ...extra
  });
  const noEmail = (value, label) => assert.notMatch(JSON.stringify(value), /@|secret/, label);

  mocha.it('staff see emails and links; members see their own team without emails', () => {
    const staff = staffTeamsView(teams, roster);
    assert.equal(staff.teams[0].members[0].email, 'ann@secret.org');
    assert.isTrue(staff.teams[0].members[0].linked);
    assert.isFalse(staff.teams[0].members[1].linked);

    const member = memberTeamsView(teams, roster, 'tA');
    noEmail(member, 'member teams view');
    assert.deepEqual(member.teams[0], {
      _id: 'tA',
      name: 'Red',
      division: 'Novice',
      mine: true,
      playerCount: 2,
      members: [
        { _id: 'ra1', name: 'Ann', role: 'player', captain: true },
        { _id: 'ra2', name: 'Al', role: 'player', captain: false },
        { _id: 'rac', name: 'Coach A', role: 'coach', captain: false }
      ]
    });
    assert.notProperty(member.teams[1], 'members');
    assert.equal(member.teams[1].playerCount, 1);
  });

  mocha.it('members see other teams\' lineups and scores only once the match is live or finished', () => {
    const viewer = { teamId: 'tA', canEditLineup: true };
    const scheduled = matchView(match('scheduled'), { staff: false, viewer, teams, roster });
    noEmail(scheduled, 'scheduled match');
    assert.equal(scheduled.myTeamId, 'tA');
    assert.isTrue(scheduled.canEditLineup);
    assert.deepEqual(scheduled.teams[0].lineup.seats[0], { rosterId: 'ra1', name: 'Ann' });
    assert.deepEqual(scheduled.teams[0].bench, [{ rosterId: 'ra2', name: 'Al' }]);
    assert.notProperty(scheduled.teams[1], 'lineup');
    assert.notProperty(scheduled.teams[0], 'score');
    assert.isNull(scheduled.live);

    const live = matchView(match('live'), { staff: false, viewer, teams, roster });
    assert.property(live.teams[1], 'lineup');
    assert.notProperty(live.teams[1], 'score');
    assert.isFalse(live.canEditLineup);

    const finished = matchView(match('finished'), { staff: false, viewer, teams, roster });
    assert.equal(finished.teams[0].score, 40);
    noEmail(finished, 'finished match');
    assert.notInclude(JSON.stringify(finished), 'secret answer');

    const staff = matchView(match('scheduled'), { staff: true, teams, roster, live: { phase: 'lobby', connected: [{}, {}] } });
    assert.equal(staff.teams[1].score, 15);
    assert.deepEqual(staff.live, { phase: 'lobby', connected: 2 });
    assert.isTrue(staff.canEditLineup);
    assert.isNull(staff.myTeamId);
  });

  mocha.it('standings: members see finished matches only, staff see live scores', () => {
    const matches = [match('finished'), match('live', { _id: 'm2', roundId: 'r2', scores: { tA: 5, tB: 30 } })];
    const member = buildTeamStandings(tournament, teams, matches, { staff: false, myTeamId: 'tA' });
    noEmail(member, 'member standings');
    assert.equal(member.format, 'team');
    assert.deepEqual(member.standings.map(s => [s.name, s.total]), [['Red', 40], ['Blue', 15]]);
    assert.deepEqual(member.standings[0].byRound, { r1: { score: 40, status: 'finished', room: 1 } });
    assert.isTrue(member.standings[0].mine);
    assert.notProperty(member.standings[1], 'mine');

    const staff = buildTeamStandings(tournament, teams, matches, { staff: true });
    assert.deepEqual(staff.standings.map(s => [s.name, s.total]), [['Blue', 45], ['Red', 45]]);
  });

  mocha.it('a member\'s tournament view has their team and room per round, and nothing private', () => {
    const view = memberTournamentView(tournament, { row: roster[0], team: teams[0], members: roster.filter(r => r.teamId === 'tA'), matches: [match('finished')] });
    noEmail(view, 'member tournament view');
    for (const secret of ['JOIN', 'SECRETKEY', 'Private Set', 'packetNumber', 'settings', 'importMapping']) assert.notInclude(JSON.stringify(view), secret);
    assert.equal(view.role, 'player');
    assert.deepEqual(view.tournament.rounds[0].myMatch, { _id: 'm1', room: 1, status: 'finished', table: 'A', score: 40 });
    assert.isNull(view.tournament.rounds[1].myMatch);
    assert.include(view.myTeam, { _id: 'tA', name: 'Red', myRole: 'player', myRosterId: 'ra1', isCaptain: true, canEditLineup: true });
    assert.hasAllKeys(view.myTeam.members[0], ['_id', 'name', 'role', 'captain']);

    const coach = memberTournamentView(tournament, { row: roster[2], team: teams[0], members: [], matches: [] });
    assert.include(coach.myTeam, { myRole: 'coach', isCaptain: false, canEditLineup: true });
    const player = memberTournamentView(tournament, { row: roster[1], team: teams[0], members: [], matches: [] });
    assert.isFalse(player.myTeam.canEditLineup);
  });

  mocha.it('staff tournament views carry the format and import settings; summaries the format', () => {
    const view = staffTournamentView(tournament);
    assert.equal(view.format, 'team');
    assert.equal(view.importKey, 'SECRETKEY');
    assert.deepEqual(view.importMapping, { email: 'Email Address', name: null, team: null, division: null, role: null, captain: null });
    assert.equal(view.importTeamSize, 4);
    assert.equal(view.settings.challengeSeconds, 90);
    const individual = staffTournamentView({ ...tournament, format: undefined });
    assert.equal(individual.format, 'individual');
    assert.notProperty(individual, 'importKey');
    assert.equal(tournamentSummary(tournament, 'player', 3, Date.now()).format, 'team');
  });
});

mocha.describe('team tournaments: room registry', () => {
  const room = (matchId, extra = {}) => ({ matchId, tournamentId: 't1', roundId: 'r1', destroyed: false, killed: null, kill (reason) { this.killed = reason; }, ...extra });

  mocha.it('shares one creation between concurrent calls and finds rooms by tournament and round', async () => {
    const registry = new RoomRegistry();
    let created = 0;
    const create = async () => { created++; await new Promise(resolve => setTimeout(resolve, 5)); return room('m1'); };
    const [a, b] = await Promise.all([registry.getOrCreate('m1', create), registry.getOrCreate('m1', create)]);
    assert.equal(created, 1);
    assert.strictEqual(a, b);
    assert.strictEqual(registry.get('m1'), a);
    await registry.getOrCreate('m2', async () => room('m2', { roundId: 'r2' }));
    assert.lengthOf(registry.find({ tournamentId: 't1' }), 2);
    assert.lengthOf(registry.find({ tournamentId: 't1', roundId: 'r2' }), 1);
    registry.killAll({ tournamentId: 't1', roundId: 'r1' }, 'gone');
    assert.equal(a.killed, 'gone');
    registry.remove(room('m1'));
    assert.strictEqual(registry.get('m1'), a, 'only the registered room is removed');
    registry.remove(a);
    assert.isNull(registry.get('m1'));
    assert.isNull(await registry.getOrCreate('m3', async () => null));
  });
});
