// What each role is shown of a team tournament: teams, roster, matches and
// standings. Every view is built field by field from an allow-list, never by
// deleting fields from a stored document, so a field added to the documents
// later stays private by default. Email addresses are in staff views only.

const idString = value => value === null || value === undefined ? null : String(value);
const byOrder = (a, b) => (Number(a.order) || 0) - (Number(b.order) || 0) || String(a._id).localeCompare(String(b._id));

function membersOf (roster, teamId) {
  return roster.filter(row => String(row.teamId) === String(teamId)).sort(byOrder);
}

// ---- teams and roster ---------------------------------------------------------------

/** A roster row as staff see it. */
export function staffMemberView (row) {
  return {
    _id: idString(row._id),
    teamId: idString(row.teamId),
    name: row.name,
    email: row.email,
    role: row.role,
    captain: Boolean(row.captain),
    linked: typeof row.username === 'string' && row.username !== '',
    username: typeof row.username === 'string' ? row.username : null,
    order: Number(row.order) || 0
  };
}

/** A roster row as a teammate sees it: no email, no account. */
export function memberRosterView (row) {
  return {
    _id: idString(row._id),
    name: row.name,
    role: row.role,
    captain: Boolean(row.captain)
  };
}

/** A team with its roster as staff see it. */
export function staffTeamView (team, roster) {
  return {
    _id: idString(team._id),
    name: team.name,
    division: team.division ?? '',
    members: membersOf(roster, team._id).map(staffMemberView)
  };
}

/** GET /:id/teams for staff. */
export function staffTeamsView (teams, roster) {
  return { teams: teams.map(team => staffTeamView(team, roster)) };
}

/**
 * GET /:id/teams for a roster member: every team's name and size, and the
 * members of their own team only.
 */
export function memberTeamsView (teams, roster, myTeamId) {
  return {
    teams: teams.map(team => {
      const members = membersOf(roster, team._id);
      const mine = String(team._id) === String(myTeamId);
      const view = {
        _id: idString(team._id),
        name: team.name,
        division: team.division ?? '',
        mine,
        playerCount: members.filter(m => m.role === 'player').length
      };
      if (mine) view.members = members.map(memberRosterView);
      return view;
    })
  };
}

// ---- matches ------------------------------------------------------------------------

/**
 * One match (room) as GET /:id/matches shows it.
 * @param {object} match
 * @param {{
 *   staff: boolean,
 *   viewer?: { teamId: any, canEditLineup: boolean } | null,
 *   teams: object[],
 *   roster: object[],
 *   live?: { phase: string, connected: any[] } | null
 * }} context
 */
export function matchView (match, { staff, viewer = null, teams, roster, live = null }) {
  const scheduled = match.status === 'scheduled';
  const finished = match.status === 'finished';
  const myTeamId = !staff && viewer && (match.teams ?? []).some(t => String(t.teamId) === String(viewer.teamId))
    ? String(viewer.teamId)
    : null;
  const nameOf = id => roster.find(row => String(row._id) === String(id))?.name ?? 'Removed player';
  return {
    _id: idString(match._id),
    roundId: match.roundId,
    room: match.room,
    status: match.status,
    startedAt: match.startedAt ?? null,
    finishedAt: match.finishedAt ?? null,
    teams: (match.teams ?? []).map(entry => {
      const teamId = String(entry.teamId);
      const view = {
        teamId,
        name: teams.find(t => String(t._id) === teamId)?.name ?? 'Removed team',
        table: entry.table
      };
      if (staff || finished) view.score = Number(match.scores?.[teamId]) || 0;
      if (staff || teamId === myTeamId || !scheduled) {
        const seats = (entry.lineup?.seats ?? [null, null, null, null]).map(id => id ? { rosterId: String(id), name: nameOf(id) } : null);
        const seated = new Set(seats.filter(Boolean).map(s => s.rosterId));
        view.lineup = { seats, captainSeat: entry.lineup?.captainSeat ?? 1, auto: entry.lineup?.auto !== false };
        view.bench = membersOf(roster, teamId)
          .filter(row => row.role === 'player' && !seated.has(String(row._id)))
          .map(row => ({ rosterId: String(row._id), name: row.name }));
      }
      return view;
    }),
    myTeamId,
    canEditLineup: scheduled && (staff || (myTeamId !== null && Boolean(viewer?.canEditLineup))),
    live: staff && live ? { phase: live.phase, connected: Array.isArray(live.connected) ? live.connected.length : 0 } : null
  };
}

// ---- standings ----------------------------------------------------------------------

/**
 * Team standings: each team's score in each round's match and the total.
 * Members only see finished matches; staff see live scores too.
 * @param {object} tournament
 * @param {object[]} teams
 * @param {object[]} matches - every match of the tournament
 * @param {{ staff: boolean, myTeamId?: any }} options
 */
export function buildTeamStandings (tournament, teams, matches, { staff, myTeamId = null }) {
  const rounds = tournament.rounds ?? [];
  const roundIds = new Set(rounds.map(r => r.id));
  const rows = new Map(teams.map(team => [String(team._id), {
    teamId: String(team._id),
    name: team.name,
    division: team.division ?? '',
    total: 0,
    byRound: {}
  }]));
  for (const match of matches) {
    if (!roundIds.has(match.roundId)) continue;
    if (!staff && match.status !== 'finished') continue;
    for (const entry of match.teams ?? []) {
      const row = rows.get(String(entry.teamId));
      if (!row) continue;
      const score = Number(match.scores?.[String(entry.teamId)]) || 0;
      row.byRound[match.roundId] = { score, status: match.status, room: match.room };
      row.total += score;
    }
  }
  const standings = [...rows.values()];
  for (const row of standings) {
    if (myTeamId !== null && row.teamId === String(myTeamId)) row.mine = true;
  }
  standings.sort((a, b) => b.total - a.total || String(a.name).localeCompare(String(b.name)));
  return { format: 'team', rounds: rounds.map(r => ({ id: r.id, name: r.name })), standings };
}

/** Each team's total over finished matches, for seeding rooms by standings. */
export function teamTotals (matches) {
  const totals = new Map();
  for (const match of matches) {
    if (match.status !== 'finished') continue;
    for (const entry of match.teams ?? []) {
      const key = String(entry.teamId);
      totals.set(key, (totals.get(key) ?? 0) + (Number(match.scores?.[key]) || 0));
    }
  }
  return totals;
}

// ---- the member's tournament page ---------------------------------------------------

/**
 * GET /:id for a roster member of a team tournament: the schedule with their
 * team's room in each round, and their team. No set, packet, settings, import
 * key or anyone's email.
 * @param {object} tournament
 * @param {{ row: object, team: object|null, members: object[], matches: object[] }} context -
 *   the member's roster row, their team, its roster rows and its matches
 */
export function memberTournamentView (tournament, { row, team, members, matches }) {
  const isCaptain = row.role === 'player' && Boolean(row.captain);
  return {
    tournament: {
      _id: idString(tournament._id),
      name: tournament.name,
      description: tournament.description ?? '',
      organizer: tournament.organizer,
      format: 'team',
      mode: tournament.mode,
      answerMode: tournament.answerMode,
      status: tournament.status,
      rounds: (tournament.rounds ?? []).map(round => {
        const match = matches.find(m => m.roundId === round.id);
        const entry = match?.teams?.find(t => String(t.teamId) === String(row.teamId));
        let myMatch = null;
        if (match && entry) {
          myMatch = { _id: idString(match._id), room: match.room, status: match.status, table: entry.table };
          if (match.status === 'finished') myMatch.score = Number(match.scores?.[String(row.teamId)]) || 0;
        }
        return {
          id: round.id,
          name: round.name,
          startsAt: round.startsAt,
          joinWindowMinutes: round.joinWindowMinutes,
          questionCount: round.questionCount ?? 0,
          myMatch
        };
      })
    },
    role: 'player',
    myTeam: {
      _id: idString(row.teamId),
      name: team?.name ?? '',
      division: team?.division ?? '',
      myRole: row.role,
      myRosterId: idString(row._id),
      isCaptain,
      canEditLineup: row.role === 'coach' || isCaptain,
      members: members.slice().sort(byOrder).map(memberRosterView)
    }
  };
}
