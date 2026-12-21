import account from '../accounts.js';
import { clearLoadingTimer, renderLoadError, skeletonMarkup } from '../utilities/motion.js';
import {
  api, h, clear, flash, setBusy, errorPanel, statusPill, modeLabel, confirmDialog,
  formatDateTime, formatCountdown, roundWindow, windowState, serverNow, syncClock,
  timeZoneName, clockSkewSeconds, plural, emptyState
} from './shared.js';
import { LineupBoard } from './lineup.js';

const root = document.getElementById('tn-root');
const tournamentId = decodeURIComponent(window.location.pathname.split('/')[2] || '');
const params = new URLSearchParams(window.location.search);
let joinCode = params.get('code') || '';

const STAFF_ROLES = ['organizer', 'admin'];

let data = null; // last GET /:id response
let standings = null; // last GET /:id/standings response
let standingsError = null;
let me = null; // signed-in username
let rendered = { key: '', countdowns: [] };
let tickTimer = null;
let refreshTimer = null;
let lastLoadAt = 0;

// Team format only.
const JOIN_EARLY_MINUTES = 30; // a room can be entered this long before its round starts
let matches = null; // last GET /:id/matches response's matches
let matchesError = null;
let lineupBoard = null;
let standingsDivision = null; // division filter on the team standings ('' = all)
let lastSignature = '';

// ── Round state ───────────────────────────────────────────────────────────

// Player view: upcoming | open | in-progress | finished | disqualified | missed
function playerRoundState (round, now) {
  const attempt = round.myAttempt;
  if (attempt) {
    if (attempt.status === 'finished') return 'finished';
    if (attempt.status === 'disqualified') return 'disqualified';
    if (attempt.status === 'in-progress') return 'in-progress';
  }
  const w = windowState(round, now);
  if (w === 'upcoming') return 'upcoming';
  if (w === 'open') return 'open';
  return 'missed';
}

// Staff view (no attempt of their own): upcoming | live | ended
function staffRoundState (round, now) {
  const w = windowState(round, now);
  return w === 'open' ? 'live' : w === 'closed' ? 'ended' : 'upcoming';
}

function isStaff () {
  return data && STAFF_ROLES.includes(data.role);
}

function roundState (round, now) {
  return isStaff() ? staffRoundState(round, now) : playerRoundState(round, now);
}

function sortedRounds () {
  const rounds = (data?.tournament?.rounds || []).slice();
  rounds.sort((a, b) => new Date(a.startsAt) - new Date(b.startsAt));
  return rounds;
}

function playHref (round) {
  return `/tournaments/${encodeURIComponent(tournamentId)}/play/${encodeURIComponent(round.id)}`;
}

const STATE_PILLS = {
  upcoming: ['upcoming', 'Upcoming'],
  open: ['live', 'Open now'],
  live: ['live', 'Window open'],
  'in-progress': ['in-progress', 'In progress'],
  finished: ['finished', 'Finished'],
  disqualified: ['disqualified', 'Disqualified'],
  missed: ['missed', 'Missed'],
  ended: ['closed', 'Ended']
};

function statePill (state) {
  const [status, label] = STATE_PILLS[state] || ['draft', state];
  return h('span', { class: 'tn-pill', dataset: { status }, text: label });
}

// ── Rendering ─────────────────────────────────────────────────────────────

function render () {
  const t = data.tournament;
  document.title = `${t.name || 'Tournament'} - Tournaments - Certamen Reader`;
  const now = serverNow();
  rendered = { key: stateKey(now), countdowns: [] };

  if (isTeam()) {
    renderTeam(now);
    return;
  }

  if (data.role === 'visitor') {
    clear(root, renderVisitor(t));
    return;
  }

  const staff = isStaff();
  const header = h('header', { class: 'tn-hdr' },
    h('div', { style: 'min-width: 0;' },
      h('a', { class: 'ed-eyebrow', href: '/tournaments', text: 'Tournaments' }),
      h('h1', { text: t.name || 'Untitled tournament' }),
      t.description && h('p', { text: t.description }),
      h('div', { class: 'tn-hdr-meta' },
        statusPill(t.status),
        h('span', null, 'Organized by ', h('b', { text: t.organizer || '—' })),
        h('span', { text: `${modeLabel(t.mode)} mode` }),
        staff && h('span', { text: plural(activeEntries().length, 'player') }))),
    staff && h('div', { class: 'tn-hdr-actions' },
      h('a', { class: 'btn btn-primary', href: `/tournaments/${encodeURIComponent(tournamentId)}/manage`, text: 'Manage tournament' })));

  const notices = [];
  if (data.role === 'admin') {
    notices.push(h('div', { class: 'tn-admin-note', role: 'note' },
      h('b', { text: 'Site admin view. ' }),
      'You are not the organizer of this tournament; you can see and manage it because you are a site admin.'));
  }
  if (t.status === 'draft') {
    notices.push(h('div', { class: 'alert alert-warning tn-flash' },
      staff
        ? 'This tournament is a draft. Players cannot register or see it until you open it from Manage.'
        : 'This tournament is not open yet.'));
  } else if (t.status === 'closed') {
    notices.push(h('div', { class: 'alert alert-info tn-flash', text: 'This tournament has finished. Final standings are below.' }));
  }

  const rounds = sortedRounds();
  const hero = renderHero(rounds, now);

  const left = h('div', { class: 'tn-col' },
    renderSchedule(rounds, now),
    renderStandings());

  const right = h('div', { class: 'tn-col' },
    renderRules(),
    !staff && renderRegistration());

  clear(root, header, notices, hero, h('div', { class: 'tn-grid-2' }, left, right));
  updateCountdowns();
}

function activeEntries () {
  return (data?.entries || []).filter(e => !e.removed);
}

function renderVisitor (t) {
  const errorBox = h('div');
  const btn = h('button', { type: 'button', class: 'btn btn-primary btn-lg', text: 'Register' });
  const open = t.status === 'open';
  btn.disabled = !open;
  btn.addEventListener('click', async () => {
    flash(errorBox, null);
    setBusy(btn, true, 'Registering…');
    try {
      await api(`/${encodeURIComponent(tournamentId)}/register`, { method: 'POST', body: { code: joinCode } });
      // The code is only needed to register; drop it from the address bar.
      joinCode = '';
      window.history.replaceState({}, '', window.location.pathname);
      await load();
    } catch (err) {
      flash(errorBox, 'danger', err.message);
      setBusy(btn, false);
    }
  });

  let note;
  if (t.status === 'draft') note = "Registration hasn't opened yet. Check back later or ask the organizer.";
  else if (t.status === 'closed') note = 'This tournament has finished, so registration is closed.';
  else note = 'Registering adds you to the player list. You can see the schedule, rules and standings once you register.';

  return h('section', { class: 'tn-card tn-register' },
    h('header', { class: 'tn-hdr' },
      h('div', { style: 'min-width: 0;' },
        h('span', { class: 'ed-eyebrow', text: "You're invited" }),
        h('h1', { text: t.name || 'Untitled tournament' }),
        t.description && h('p', { text: t.description }),
        h('div', { class: 'tn-hdr-meta' },
          statusPill(t.status),
          h('span', null, 'Organized by ', h('b', { text: t.organizer || '—' }))))),
    h('p', { class: 'tn-hint', style: 'margin: 1rem auto 1.1rem; max-width: 46ch;', text: note }),
    btn,
    h('div', { style: 'margin-top: 0.9rem; text-align: left;' }, errorBox));
}

// The round that matters most right now: one you can play, else the next one.
function focusRound (rounds, now) {
  const staff = isStaff();
  const actionable = rounds.find(r => {
    const s = roundState(r, now);
    return staff ? s === 'live' : (s === 'open' || s === 'in-progress');
  });
  if (actionable) return actionable;
  return rounds.find(r => windowState(r, now) === 'upcoming') || null;
}

function renderHero (rounds, now) {
  if (data.tournament.status === 'closed') return null;
  const round = focusRound(rounds, now);
  if (!round) return null;
  const state = roundState(round, now);
  const countdown = h('div', { class: 'tn-countdown' });
  rendered.countdowns.push({ el: countdown, round, hero: true });

  let label = 'Next round';
  if (state === 'open') label = 'Open now. Begin before the window closes';
  else if (state === 'in-progress') label = 'Your round is in progress';
  else if (state === 'live') label = 'Join window open now';

  return h('section', { class: 'tn-next', 'aria-label': 'Next round' },
    h('div', { style: 'min-width: 0;' },
      h('div', { class: 'tn-next-lbl', text: label }),
      h('div', { class: 'tn-next-name', text: round.name || 'Round' }),
      h('div', { class: 'tn-next-when', text: formatDateTime(round.startsAt) })),
    h('div', { style: 'display: flex; align-items: center; gap: 1rem; flex-wrap: wrap;' },
      countdown,
      roundAction(round, state, true)));
}

function roundAction (round, state, large = false) {
  if (isStaff() || data.tournament.status !== 'open') return null;
  const size = large ? '' : ' btn-sm';
  if (state === 'open') {
    return h('a', { class: 'btn btn-primary' + size, href: playHref(round), text: 'Enter round' });
  }
  if (state === 'in-progress') {
    return h('a', { class: 'btn btn-primary' + size, href: playHref(round), text: 'Resume round' });
  }
  return null;
}

function renderSchedule (rounds, now) {
  const tz = timeZoneName();
  const skew = clockSkewSeconds();
  const body = rounds.length
    ? h('div', { class: 'tn-rounds' }, rounds.map((round, i) => renderRound(round, i, now)))
    : emptyState(isStaff() ? 'No rounds scheduled yet. Add them from Manage.' : 'No rounds have been scheduled yet. Check back soon.');

  return h('section', { class: 'tn-card tn-card-flush', 'aria-labelledby': 'schedule-title' },
    h('div', { class: 'tn-card-hdr' },
      h('h2', { id: 'schedule-title', text: 'Schedule' }),
      h('span', { class: 'tn-sub', text: `Times in ${tz}` })),
    body,
    Math.abs(skew) >= 30 && h('p', {
      class: 'tn-hint',
      style: 'padding: 0 1.3rem 1rem;',
      text: `Your device clock is ${Math.abs(skew)} seconds ${skew > 0 ? 'behind' : 'ahead of'} the server. Countdowns here use the server's clock.`
    }));
}

function renderRound (round, index, now) {
  const state = roundState(round, now);
  const { end } = roundWindow(round);
  const attempt = round.myAttempt;
  const minutes = Number(round.joinWindowMinutes ?? 10);

  const meta = h('div', { class: 'tn-round-meta' },
    h('span', { text: formatDateTime(round.startsAt) }),
    h('span', { text: `${minutes}-minute join window` }),
    Number.isFinite(round.questionCount) && h('span', { text: plural(round.questionCount, 'question') }),
    isStaff() && round.setName && h('span', { text: `${round.setName} · packet ${round.packetNumber}` }));

  const side = h('div', { class: 'tn-round-side' });
  if (state === 'finished' || state === 'disqualified') {
    side.append(h('div', { class: 'tn-score', text: `${attempt?.score ?? 0} pts` }));
    if (attempt?.violationCount) side.append(h('div', { class: 'tn-hint', text: plural(attempt.violationCount, 'violation') }));
  } else if (state === 'upcoming' || state === 'open' || state === 'live' || state === 'in-progress') {
    const countdown = h('div', { class: 'tn-countdown' });
    rendered.countdowns.push({ el: countdown, round });
    side.append(countdown);
    const action = roundAction(round, state);
    if (action) side.append(action);
  } else if (state === 'missed') {
    side.append(h('div', { class: 'tn-hint', text: `Window closed ${formatDateTime(end)}` }));
  } else if (state === 'ended') {
    side.append(h('div', { class: 'tn-hint', text: `Window closed ${formatDateTime(end)}` }));
  }

  return h('div', { class: 'tn-round', dataset: { state } },
    h('div', { style: 'min-width: 0;' },
      h('div', { class: 'tn-round-name' },
        h('span', { class: 'tn-muted', style: 'font-family: var(--font-mono); font-size: 0.75rem; color: var(--ink-muted);', text: String(index + 1).padStart(2, '0') }),
        h('span', { text: round.name || `Round ${index + 1}` }),
        statePill(state)),
      meta),
    side);
}

function updateCountdowns () {
  const now = serverNow();
  for (const { el, round, team } of rendered.countdowns) {
    if (team) {
      updateTeamCountdown(el, round, now);
      continue;
    }
    const { start, end } = roundWindow(round);
    const state = roundState(round, now);
    let value = '';
    let caption = '';
    if (now < start) {
      value = formatCountdown(start - now);
      caption = 'until start';
    } else if (now < end && state !== 'in-progress') {
      value = formatCountdown(end - now);
      caption = isStaff() ? 'until the window closes' : 'left to begin';
    } else if (state === 'in-progress') {
      value = '';
      caption = 'The clock is running';
    } else {
      value = '—';
    }
    if (el.dataset.value !== value) {
      el.dataset.value = value;
      clear(el, value, caption && h('small', { text: caption }));
    }
  }
}

function stateKey (now) {
  if (!data || data.role === 'visitor') return 'visitor';
  if (isTeam()) return 'team|' + sortedRounds().map(r => `${r.id}:${teamRoundState(r, now)}`).join('|');
  return sortedRounds().map(r => `${r.id}:${roundState(r, now)}`).join('|');
}

function tick () {
  if (!data || data.role === 'visitor') return;
  const now = serverNow();
  const key = stateKey(now);
  if (key !== rendered.key) {
    // A round opened or closed: redraw, and fetch standings since a closed
    // window releases that round's scores to players.
    const before = rendered.key;
    render();
    if (before) {
      if (isTeam()) refresh();
      else loadStandings().then(() => render());
    }
    return;
  }
  updateCountdowns();
}

// ── Standings ─────────────────────────────────────────────────────────────

function renderStandings () {
  const section = h('section', { class: 'tn-card tn-card-flush', 'aria-labelledby': 'standings-title' },
    h('div', { class: 'tn-card-hdr' },
      h('h2', { id: 'standings-title', text: 'Standings' }),
      !isStaff() && h('span', { class: 'tn-sub', text: 'Round scores appear after its join window closes' })));

  if (standingsError) {
    section.append(h('div', { class: 'tn-card-body' }, h('div', { class: 'alert alert-danger tn-flash', text: standingsError })));
    return section;
  }
  if (!standings) {
    const sk = document.createElement('div');
    sk.className = 'tn-card-body';
    sk.innerHTML = skeletonMarkup('table', 4);
    section.append(sk);
    return section;
  }
  const rounds = Array.isArray(standings.rounds) ? standings.rounds : [];
  const rows = Array.isArray(standings.standings) ? standings.standings.slice() : [];
  if (!rows.length) {
    section.append(emptyState('No players yet.'));
    return section;
  }
  rows.sort((a, b) => (b.total ?? 0) - (a.total ?? 0));

  let rank = 0;
  let lastTotal = null;
  const body = rows.map((row, i) => {
    if (row.total !== lastTotal) {
      rank = i + 1;
      lastTotal = row.total;
    }
    return h('tr', { dataset: { me: String(row.me === true || (!!me && row.username === me)) } },
      h('td', { class: 'num tn-muted', style: 'text-align: left;', text: String(rank) }),
      h('td', null, h('span', { class: 'tn-user' },
        h('span', { text: row.displayName || row.username }),
        row.displayName && row.displayName !== row.username && h('small', { text: row.username }))),
      rounds.map(r => standingsCell(row.byRound?.[r.id])),
      h('td', { class: 'num', style: 'font-weight: 700;', text: String(row.total ?? 0) }));
  });

  section.append(h('div', { class: 'tn-table-wrap' },
    h('table', { class: 'tn-table' },
      h('thead', null, h('tr', null,
        h('th', { scope: 'col', text: '#' }),
        h('th', { scope: 'col', text: 'Player' }),
        rounds.map(r => h('th', { scope: 'col', class: 'num', text: r.name || 'Round' })),
        h('th', { scope: 'col', class: 'num', text: 'Total' }))),
      h('tbody', null, body))));
  return section;
}

function standingsCell (cell) {
  if (!cell) return h('td', { class: 'num tn-muted', text: '—' });
  const td = h('td', { class: 'num', text: String(cell.score ?? 0) });
  if (cell.status === 'disqualified') {
    td.append(' ', h('span', { class: 'tn-pill', dataset: { status: 'disqualified' }, title: 'Disqualified', text: 'DQ' }));
  } else if (cell.status === 'in-progress') {
    td.append(' ', h('span', { class: 'tn-pill', dataset: { status: 'in-progress' }, title: 'In progress', text: 'Live' }));
  }
  return td;
}

// ── Side panels ───────────────────────────────────────────────────────────

function renderRules () {
  const maxViolations = data.tournament.settings?.maxViolations;
  const violationText = Number.isFinite(maxViolations)
    ? `After ${plural(maxViolations, 'violation')} your round is disqualified.`
    : 'Repeated violations disqualify your round.';
  return h('section', { class: 'tn-card tn-rules tn-rules-warn', 'aria-labelledby': 'rules-title' },
    h('div', { class: 'tn-card-hdr' }, h('h2', { id: 'rules-title', text: 'Round rules' })),
    h('ul', null,
      h('li', null, h('b', { text: 'Each round is played fullscreen. ' }), 'Use a computer with a keyboard, close other apps and silence notifications before you begin.'),
      h('li', null, h('b', { text: 'Begin inside the join window. ' }), 'You can start any time between the round\'s start time and the end of its join window. You get one attempt per round.'),
      h('li', null, h('b', { text: 'The clock never pauses. ' }), 'Questions are read to you word by word, once. If your connection drops, the clock keeps running; reopen the round to carry on.'),
      h('li', null, h('b', { text: 'Stay on the page. ' }), 'Leaving the tab, switching to another window or app, or exiting fullscreen forfeits the question in progress (no points, no bonus) and counts as a violation. ' + violationText),
      h('li', null, h('b', { text: 'Keep the questions private. ' }), 'Copying, screenshotting, recording or sharing questions in any way is prohibited. Organizers can review every violation.')));
}

function renderRegistration () {
  const btn = h('button', { type: 'button', class: 'btn btn-sm btn-outline-danger', text: 'Withdraw from tournament' });
  const errorBox = h('div', { style: 'margin-top: 0.6rem;' });
  btn.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: 'Withdraw from this tournament?',
      body: [
        h('p', { text: "You'll be removed from the player list and the standings, and won't be able to play any remaining rounds." }),
        h('p', { text: 'You can register again later with the invite link while registration is open.' })
      ],
      confirmLabel: 'Withdraw',
      danger: true
    });
    if (!ok) return;
    flash(errorBox, null);
    setBusy(btn, true, 'Withdrawing…');
    try {
      const username = me || await account.getUsername();
      if (!username) throw new Error('Could not tell which account you are signed in as. Refresh and try again.');
      await api(`/${encodeURIComponent(tournamentId)}/entries/${encodeURIComponent(username)}`, { method: 'DELETE' });
      window.location.href = '/tournaments';
    } catch (err) {
      flash(errorBox, 'danger', err.message);
      setBusy(btn, false);
    }
  });

  return h('section', { class: 'tn-card', 'aria-labelledby': 'reg-title' },
    h('div', { class: 'tn-card-hdr' }, h('h2', { id: 'reg-title', text: 'Your registration' })),
    h('p', { class: 'tn-hint', style: 'margin: 0 0 0.8rem;' },
      "You're registered", me ? h('span', null, ' as ', h('b', { text: me })) : null,
      '. Come back to this page at each round\'s start time; the Enter round button appears when its window opens.'),
    btn,
    errorBox);
}

// ── Team format ───────────────────────────────────────────────────────────
//
// Three teams to a room, live. Members see their team, their room for each
// round, the lineups and the team standings; staff see every room.

function isTeam () {
  return data?.tournament?.format === 'team';
}

const idStr = value => value === null || value === undefined ? '' : String(value);

function roomHref (matchId) {
  return `/tournaments/${encodeURIComponent(tournamentId)}/room/${encodeURIComponent(matchId)}`;
}

function matchesForRound (roundId) {
  return (matches || []).filter(m => m.roundId === roundId).sort((a, b) => (a.room ?? 0) - (b.room ?? 0));
}

function fullMatch (matchId) {
  return (matches || []).find(m => idStr(m._id) === idStr(matchId)) || null;
}

function myTeamId () {
  return idStr(data?.myTeam?._id);
}

/** When a round's room can first be entered, in ms. */
function roomOpensAt (round) {
  return roundWindow(round).start - JOIN_EARLY_MINUTES * 60 * 1000;
}

// Member: unassigned | no-room | upcoming | open | live | finished
// Staff:  unassigned | ended | upcoming | open | live | finished
function teamRoundState (round, now) {
  const { start, end } = roundWindow(round);
  if (isStaff()) {
    const ms = matchesForRound(round.id);
    if (!ms.length) return now < end || !Number.isFinite(end) ? 'unassigned' : 'ended';
    if (ms.every(m => m.status === 'finished')) return 'finished';
    if (ms.some(m => m.status === 'live')) return 'live';
    return !Number.isFinite(start) || now < roomOpensAt(round) ? 'upcoming' : 'open';
  }
  const m = round.myMatch;
  if (!m) return now < end || !Number.isFinite(end) ? 'unassigned' : 'no-room';
  if (m.status === 'finished') return 'finished';
  if (m.status === 'live') return 'live';
  return !Number.isFinite(start) || now < roomOpensAt(round) ? 'upcoming' : 'open';
}

/** True while some room the viewer cares about is open or being played. */
function teamActive (now) {
  return sortedRounds().some(r => {
    const s = teamRoundState(r, now);
    return s === 'open' || s === 'live';
  });
}

const TEAM_PILLS = {
  unassigned: ['draft', 'Rooms not assigned'],
  'no-room': ['missed', 'No room'],
  upcoming: ['upcoming', 'Upcoming'],
  open: ['live', 'Room open'],
  live: ['in-progress', 'Live'],
  finished: ['finished', 'Finished'],
  ended: ['closed', 'Ended']
};

function teamStatePill (state) {
  const [status, label] = TEAM_PILLS[state] || ['draft', state];
  return h('span', { class: 'tn-pill', dataset: { status }, text: label });
}

/** Coaches, and players not seated in this match, watch instead of playing. */
function viewerWatches (matchId) {
  const team = data.myTeam;
  if (!team || team.myRole === 'coach') return true;
  const match = fullMatch(matchId);
  const mine = match?.teams?.find(t => idStr(t.teamId) === idStr(match.myTeamId ?? team._id));
  if (!mine?.lineup?.seats) return false; // unknown: let them in, the room decides
  return !mine.lineup.seats.some(seat => seat && idStr(seat.rosterId) === idStr(team.myRosterId));
}

function roomButton (round, state, large = false) {
  if (state !== 'open' && state !== 'live') return null;
  const m = round.myMatch;
  if (!m) return null;
  const watch = viewerWatches(m._id);
  return h('a', {
    class: `btn ${watch ? 'btn-outline-primary' : 'btn-primary'}${large ? '' : ' btn-sm'}`,
    href: roomHref(m._id),
    text: watch ? 'Watch room' : 'Enter room'
  });
}

/** "Room 4 · Table B" and who else is in it, from GET matches. */
function matchLine (round) {
  const m = round.myMatch;
  if (!m) return null;
  const match = fullMatch(m._id);
  const others = (match?.teams || []).filter(t => idStr(t.teamId) !== myTeamId());
  const finished = m.status === 'finished';
  return h('div', { class: 'tl-match-line' },
    h('span', { class: 'tl-room' },
      h('span', { text: `Room ${m.room ?? '?'}` }),
      m.table && h('span', { class: 'tl-table-letter', title: `Your team sits at table ${m.table}`, text: m.table })),
    others.length
      ? h('span', { class: 'tl-vs' }, 'vs ', others.map((t, i) => [
        i ? ', ' : '',
        h('span', { class: 'tl-opp' },
          h('b', { text: t.name || 'Team' }),
          t.table && h('small', { text: ` ${t.table}` }),
          finished && Number.isFinite(t.score) && h('small', { text: ` · ${t.score}` }))
      ]))
      : (match && h('span', { class: 'tl-vs tn-muted', text: 'No opponents in this room' })));
}

function placeIn (round) {
  const m = round.myMatch;
  const match = m && fullMatch(m._id);
  if (!match || !Number.isFinite(m.score)) return null;
  const scores = (match.teams || []).map(t => idStr(t.teamId) === myTeamId() ? m.score : t.score);
  if (scores.some(s => !Number.isFinite(s))) return null;
  const place = 1 + scores.filter(s => s > m.score).length;
  const tied = scores.filter(s => s === m.score).length > 1;
  return `${tied ? 'T-' : ''}${ordinal(place)} of ${scores.length}`;
}

function ordinal (n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

function renderTeam (now) {
  const t = data.tournament;
  const staff = isStaff();
  const rounds = sortedRounds();
  const teamCount = Array.isArray(standings?.standings) ? standings.standings.length : null;

  const header = h('header', { class: 'tn-hdr' },
    h('div', { style: 'min-width: 0;' },
      h('a', { class: 'ed-eyebrow', href: '/tournaments', text: 'Tournaments' }),
      h('h1', { text: t.name || 'Untitled tournament' }),
      t.description && h('p', { text: t.description }),
      h('div', { class: 'tn-hdr-meta' },
        statusPill(t.status),
        h('span', { class: 'tl-format', dataset: { format: 'team' }, text: 'Team' }),
        h('span', null, 'Organized by ', h('b', { text: t.organizer || '—' })),
        h('span', { text: `${modeLabel(t.mode)} mode` }),
        staff && Number.isFinite(teamCount) && h('span', { text: plural(teamCount, 'team') }))),
    staff && h('div', { class: 'tn-hdr-actions' },
      h('a', { class: 'btn btn-primary', href: `/tournaments/${encodeURIComponent(tournamentId)}/manage`, text: 'Manage tournament' })));

  const notices = [];
  if (data.role === 'admin') {
    notices.push(h('div', { class: 'tn-admin-note', role: 'note' },
      h('b', { text: 'Site admin view. ' }),
      'You are not the organizer of this tournament; you can see and manage it because you are a site admin.'));
  }
  if (t.status === 'draft') {
    notices.push(h('div', { class: 'alert alert-warning tn-flash' },
      staff
        ? 'This tournament is a draft. Players cannot see it until you open it from Manage.'
        : 'This tournament is not open yet.'));
  } else if (t.status === 'closed') {
    notices.push(h('div', { class: 'alert alert-info tn-flash', text: 'This tournament has finished. Final standings are below.' }));
  }
  if (!staff && !data.myTeam) {
    notices.push(h('div', { class: 'alert alert-warning tn-flash', text: "You're on this tournament's roster, but your team could not be loaded. Refresh the page; if it keeps happening, tell the organizer." }));
  }

  let lineupEl = null;
  if (!staff && data.myTeam) {
    if (!lineupBoard) lineupBoard = new LineupBoard({ tournamentId, refresh });
    lineupBoard.update({ myTeam: data.myTeam, matches, rounds, error: matchesError });
    lineupEl = lineupBoard.el;
  }

  // Keep keyboard focus inside the lineup editor across a redraw.
  const active = document.activeElement;
  const keepFocus = lineupEl && lineupEl.contains(active) ? active : null;

  const left = h('div', { class: 'tn-col' },
    renderTeamSchedule(rounds, now),
    lineupEl,
    renderTeamStandings());
  const right = h('div', { class: 'tn-col' },
    !staff && data.myTeam && renderMyTeam(data.myTeam),
    renderTeamRules());

  clear(root, header, notices, renderTeamHero(rounds, now), h('div', { class: 'tn-grid-2 tl-grid' }, left, right));
  if (keepFocus && keepFocus.isConnected) keepFocus.focus({ preventScroll: true });
  updateCountdowns();
}

// The round that matters most now: a live or open room, else the next one.
function teamFocusRound (rounds, now) {
  const order = ['live', 'open'];
  for (const want of order) {
    const r = rounds.find(round => teamRoundState(round, now) === want);
    if (r) return r;
  }
  return rounds.find(r => {
    const s = teamRoundState(r, now);
    return (s === 'upcoming' || s === 'unassigned') && roundWindow(r).start > now;
  }) || null;
}

function renderTeamHero (rounds, now) {
  if (data.tournament.status === 'closed') return null;
  const round = teamFocusRound(rounds, now);
  if (!round) return null;
  const state = teamRoundState(round, now);
  const staff = isStaff();
  const countdown = h('div', { class: 'tn-countdown' });
  rendered.countdowns.push({ el: countdown, round, team: true });

  let label = 'Next round';
  if (state === 'live') label = staff ? 'Rooms are live' : 'Your match is live';
  else if (state === 'open') label = staff ? 'Rooms are open' : 'Your room is open. Go in and get ready';
  else if (state === 'unassigned') label = 'Next round · rooms not assigned yet';

  let detail = null;
  if (staff) {
    const ms = matchesForRound(round.id);
    if (ms.length) {
      const live = ms.filter(m => m.status === 'live').length;
      detail = h('div', { class: 'tn-next-when', text: `${plural(ms.length, 'room')}${live ? ` · ${live} live` : ''}` });
    }
  } else {
    detail = matchLine(round);
  }

  return h('section', { class: 'tn-next tl-next', 'aria-label': 'Next round', dataset: { state } },
    h('div', { style: 'min-width: 0; display: flex; flex-direction: column; gap: 0.15rem;' },
      h('div', { class: 'tn-next-lbl', text: label }),
      h('div', { class: 'tn-next-name', text: round.name || 'Round' }),
      h('div', { class: 'tn-next-when', text: formatDateTime(round.startsAt) }),
      detail),
    h('div', { style: 'display: flex; align-items: center; gap: 1rem; flex-wrap: wrap;' },
      countdown,
      !staff && roomButton(round, state, true)));
}

function updateTeamCountdown (el, round, now) {
  const { start } = roundWindow(round);
  const state = teamRoundState(round, now);
  let value = '';
  let caption = '';
  if (state === 'live') {
    caption = isStaff() ? 'Matches in play' : 'Match in play';
  } else if (Number.isFinite(start) && now < start) {
    value = formatCountdown(start - now);
    caption = state === 'upcoming' && now >= start - 6 * 3600 * 1000
      ? `until start · room opens ${JOIN_EARLY_MINUTES} min before`
      : 'until start';
  } else if (state === 'open') {
    caption = 'Starting once every team has a player in the room';
  } else if (state === 'unassigned') {
    caption = 'Waiting for rooms';
  } else {
    value = '—';
  }
  const key = value + '|' + caption;
  if (el.dataset.value !== key) {
    el.dataset.value = key;
    clear(el, value, caption && h('small', { text: caption }));
  }
}

function renderTeamSchedule (rounds, now) {
  const tz = timeZoneName();
  const skew = clockSkewSeconds();
  const body = rounds.length
    ? h('div', { class: 'tn-rounds' }, rounds.map((round, i) => renderTeamRound(round, i, now)))
    : emptyState(isStaff() ? 'No rounds scheduled yet. Add them from Manage.' : 'No rounds have been scheduled yet. Check back soon.');

  return h('section', { class: 'tn-card tn-card-flush tl-order-schedule', 'aria-labelledby': 'schedule-title' },
    h('div', { class: 'tn-card-hdr' },
      h('h2', { id: 'schedule-title', text: 'Schedule' }),
      h('span', { class: 'tn-sub', text: `Times in ${tz}` })),
    body,
    matchesError && !matches && h('p', { class: 'tn-hint', style: 'padding: 0 1.3rem 1rem;', text: `Opponents could not be loaded: ${matchesError}` }),
    Math.abs(skew) >= 30 && h('p', {
      class: 'tn-hint',
      style: 'padding: 0 1.3rem 1rem;',
      text: `Your device clock is ${Math.abs(skew)} seconds ${skew > 0 ? 'behind' : 'ahead of'} the server. Countdowns here use the server's clock.`
    }));
}

function renderTeamRound (round, index, now) {
  const state = teamRoundState(round, now);
  const staff = isStaff();
  const m = round.myMatch;

  const meta = h('div', { class: 'tn-round-meta' },
    h('span', { text: formatDateTime(round.startsAt) }),
    Number.isFinite(round.questionCount) && h('span', { text: plural(round.questionCount, 'tossup') }),
    staff && round.setName && h('span', { text: `${round.setName} · packet ${round.packetNumber}` }));

  const side = h('div', { class: 'tn-round-side' });
  if (state === 'finished' && !staff) {
    side.append(h('div', { class: 'tn-score', text: Number.isFinite(m?.score) ? `${m.score} pts` : 'Finished' }));
    const place = placeIn(round);
    if (place) side.append(h('div', { class: 'tn-hint', text: place }));
  } else if (state === 'no-room' || state === 'ended' || (state === 'finished' && staff)) {
    side.append(h('div', { class: 'tn-hint', text: state === 'no-room' ? 'Your team had no room this round' : state === 'ended' ? 'No rooms were played' : 'All rooms finished' }));
  } else {
    const countdown = h('div', { class: 'tn-countdown' });
    rendered.countdowns.push({ el: countdown, round, team: true });
    side.append(countdown);
    if (!staff) {
      const action = roomButton(round, state);
      if (action) side.append(action);
    }
  }

  let detail = null;
  if (staff) {
    detail = renderStaffRooms(round, state);
  } else if (m) {
    detail = matchLine(round);
  } else if (state === 'unassigned') {
    detail = h('div', { class: 'tl-match-line tn-muted', text: 'Your room and table appear here once the organizer assigns rooms.' });
  }

  return h('div', { class: 'tn-round tl-round', dataset: { state: state === 'open' || state === 'live' ? 'open' : state } },
    h('div', { style: 'min-width: 0;' },
      h('div', { class: 'tn-round-name' },
        h('span', { class: 'tn-muted', style: 'font-family: var(--font-mono); font-size: 0.75rem; color: var(--ink-muted);', text: String(index + 1).padStart(2, '0') }),
        h('span', { text: round.name || `Round ${index + 1}` }),
        teamStatePill(state)),
      meta,
      !staff && detail),
    side,
    staff && detail);
}

const MATCH_PILLS = { scheduled: ['upcoming', 'Scheduled'], live: ['in-progress', 'Live'], finished: ['finished', 'Finished'] };

/** Staff: each room of a round, its teams and a link to watch. */
function renderStaffRooms (round, state) {
  const ms = matchesForRound(round.id);
  if (!matches) return null;
  if (!ms.length) return h('div', { class: 'tl-match-line tn-muted', text: 'Rooms not assigned yet. Assign them from Manage.' });
  const canWatch = state === 'open' || state === 'live' || state === 'finished';
  return h('ul', { class: 'tl-rooms' }, ms.map(match => {
    const [status, label] = MATCH_PILLS[match.status] || ['draft', match.status];
    return h('li', null,
      h('span', { class: 'tl-rooms-num', text: `Room ${match.room ?? '?'}` }),
      h('span', { class: 'tl-rooms-teams' }, (match.teams || []).map((t, i) => [
        i ? h('span', { class: 'tn-muted', text: ' · ' }) : '',
        h('span', null,
          t.table && h('small', { class: 'tl-table-letter', text: t.table }),
          ' ', t.name || 'Team',
          match.status !== 'scheduled' && Number.isFinite(t.score) && h('b', { text: ` ${t.score}` }))
      ])),
      h('span', { class: 'tn-pill', dataset: { status }, text: label }),
      canWatch && match.status !== 'finished' && h('a', { class: 'btn btn-sm btn-outline-secondary', href: roomHref(match._id), text: 'Watch' }));
  }));
}

function renderMyTeam (team) {
  const members = Array.isArray(team.members) ? team.members : [];
  const players = members.filter(m => m.role !== 'coach');
  const coaches = members.filter(m => m.role === 'coach');
  const myId = idStr(team.myRosterId);

  let you;
  if (team.myRole === 'coach') you = "You're a coach of this team. You can watch its rooms and file challenges.";
  else if (team.isCaptain) you = "You're the captain: you answer the boni after your team confers, and you can defer one to a teammate.";
  else you = "You're a player on this team.";
  const role = team.myRole === 'coach' ? 'Coach' : team.isCaptain ? 'Captain' : 'Player';

  const memberRow = m => h('li', { dataset: { me: String(idStr(m._id) === myId) } },
    h('span', { class: 'tl-member-mark', dataset: { captain: String(m.captain === true) }, title: m.captain ? 'Captain' : undefined, 'aria-hidden': 'true', text: m.captain ? 'C' : '' }),
    h('span', { class: 'tl-member-name', text: m.name || 'Player' }),
    m.captain && h('span', { class: 'visually-hidden', text: ' (captain)' }),
    idStr(m._id) === myId && h('span', { class: 'tl-you', text: 'You' }));

  return h('section', { class: 'tn-card tl-team tl-order-team', 'aria-labelledby': 'team-title' },
    h('div', { class: 'tn-card-hdr' },
      h('h2', { id: 'team-title', text: 'My team' }),
      h('span', { class: 'tl-role', dataset: { role: role.toLowerCase() }, text: role })),
    h('div', { class: 'tl-team-name', text: team.name || 'Your team' }),
    team.division && h('div', { class: 'tl-team-div', text: team.division }),
    h('p', { class: 'tl-team-you', text: you }),
    team.canEditLineup && h('p', { class: 'tn-hint', text: 'You can set who plays in each round under Lineups.' }),
    h('h3', { class: 'tl-team-sub' }, 'Players ', h('b', { text: String(players.length) })),
    players.length
      ? h('ul', { class: 'tl-members' }, players.map(memberRow))
      : h('p', { class: 'tn-hint', text: 'No players yet.' }),
    coaches.length > 0 && h('h3', { class: 'tl-team-sub' }, 'Coaches ', h('b', { text: String(coaches.length) })),
    coaches.length > 0 && h('ul', { class: 'tl-members' }, coaches.map(memberRow)),
    !players.some(m => m.captain) && players.length > 0 && h('p', { class: 'tn-hint', text: 'No captain is set. In each match the player in the lineup\'s captain seat answers the boni.' }));
}

function renderTeamStandings () {
  const staff = isStaff();
  const section = h('section', { class: 'tn-card tn-card-flush tl-order-standings', 'aria-labelledby': 'standings-title' },
    h('div', { class: 'tn-card-hdr' },
      h('h2', { id: 'standings-title', text: 'Team standings' }),
      h('span', { class: 'tn-sub', text: staff ? 'Includes live scores' : 'A round counts once your match finishes' })));

  if (standingsError) {
    section.append(h('div', { class: 'tn-card-body' }, h('div', { class: 'alert alert-danger tn-flash', text: standingsError })));
    return section;
  }
  if (!standings) {
    const sk = document.createElement('div');
    sk.className = 'tn-card-body';
    sk.innerHTML = skeletonMarkup('table', 4);
    section.append(sk);
    return section;
  }
  const rounds = Array.isArray(standings.rounds) ? standings.rounds : [];
  const all = Array.isArray(standings.standings) ? standings.standings.slice() : [];
  if (!all.length) {
    section.append(emptyState(staff ? 'No teams yet. Import the roster from Manage.' : 'No teams yet.'));
    return section;
  }

  const mine = row => row.mine === true || (!!myTeamId() && idStr(row.teamId) === myTeamId());
  const divisions = [...new Set(all.map(r => r.division || '').filter(Boolean))].sort();
  if (standingsDivision === null) {
    const own = all.find(mine);
    standingsDivision = divisions.length > 1 && own?.division ? own.division : '';
  }
  if (standingsDivision && !divisions.includes(standingsDivision)) standingsDivision = '';

  if (divisions.length > 1) {
    const tabs = h('div', { class: 'tn-round-tabs tl-div-tabs', role: 'group', 'aria-label': 'Division' },
      ['', ...divisions].map(d => h('button', {
        type: 'button',
        class: 'btn btn-sm btn-outline-secondary',
        'aria-pressed': String(standingsDivision === d),
        text: d || 'All divisions',
        onclick: () => {
          standingsDivision = d;
          section.replaceWith(renderTeamStandings());
          document.querySelector('.tl-div-tabs [aria-pressed="true"]')?.focus();
        }
      })));
    section.append(h('div', { class: 'tn-card-body tl-div-bar' }, tabs));
  }

  const rows = all.filter(r => !standingsDivision || r.division === standingsDivision);
  rows.sort((a, b) => (b.total ?? 0) - (a.total ?? 0) || String(a.name || '').localeCompare(String(b.name || '')));
  let rank = 0;
  let lastTotal = null;
  const body = rows.map((row, i) => {
    if (row.total !== lastTotal) {
      rank = i + 1;
      lastTotal = row.total;
    }
    return h('tr', { dataset: { me: String(mine(row)) } },
      h('td', { class: 'num tn-muted', style: 'text-align: left;', text: String(rank) }),
      h('td', null, h('span', { class: 'tn-user' },
        h('span', { text: row.name || 'Team' }),
        row.division && !standingsDivision && h('small', { text: row.division }))),
      rounds.map(r => teamStandingsCell(row.byRound?.[r.id])),
      h('td', { class: 'num', style: 'font-weight: 700;', text: String(row.total ?? 0) }));
  });

  section.append(h('div', { class: 'tn-table-wrap' },
    h('table', { class: 'tn-table tl-standings' },
      h('thead', null, h('tr', null,
        h('th', { scope: 'col', text: '#' }),
        h('th', { scope: 'col', text: 'Team' }),
        rounds.map(r => h('th', { scope: 'col', class: 'num', text: r.name || 'Round' })),
        h('th', { scope: 'col', class: 'num', text: 'Total' }))),
      h('tbody', null, body))));
  return section;
}

function teamStandingsCell (cell) {
  if (!cell || (cell.status !== 'finished' && cell.status !== 'live')) {
    return h('td', { class: 'num tn-muted', title: cell?.room ? `Room ${cell.room}` : undefined, text: '—' });
  }
  const td = h('td', { class: 'num', title: cell.room ? `Room ${cell.room}` : undefined, text: String(cell.score ?? 0) });
  if (cell.status === 'live') {
    td.append(' ', h('span', { class: 'tn-pill', dataset: { status: 'in-progress' }, title: 'In progress', text: 'Live' }));
  }
  return td;
}

function renderTeamRules () {
  const maxViolations = data.tournament.settings?.maxViolations;
  const removal = Number.isFinite(maxViolations)
    ? `After ${plural(maxViolations, 'violation')} a player is removed from the round and the team plays on without them.`
    : 'Repeated violations remove that player from the round; the team plays on without them.';
  return h('section', { class: 'tn-card tn-rules tn-rules-warn tl-order-rules', 'aria-labelledby': 'rules-title' },
    h('div', { class: 'tn-card-hdr' }, h('h2', { id: 'rules-title', text: 'Match rules' })),
    h('ul', null,
      h('li', null, h('b', { text: 'Live rooms of up to three teams. ' }), `Each round is played live: up to three teams at tables A, B and C, up to four players each, everyone hearing the same question at the same moment. Rooms open ${JOIN_EARLY_MINUTES} minutes before the start time.`),
      h('li', null, h('b', { text: 'First buzz answers alone. ' }), 'The first player to buzz answers the tossup without conferring. A wrong answer puts your team out of that tossup and the others play on.'),
      h('li', null, h('b', { text: 'The captain answers the boni. ' }), 'After a correct tossup your team confers in its private chat; the captain gives the answer or defers it to a teammate.'),
      h('li', null, h('b', { text: 'Challenges. ' }), 'File challenges in the window right after the second-to-last tossup; it covers any question played so far. The organizer rules on them.'),
      h('li', null, h('b', { text: 'Stay on the page. ' }), 'Leaving the tab, switching windows or exiting fullscreen locks that player out of the current question; the team plays on. ' + removal),
      h('li', null, h('b', { text: 'Substitutions before the round only. ' }), 'Lineups lock when the match starts.'),
      h('li', null, h('b', { text: 'Keep the questions private. ' }), 'Copying, screenshotting, recording or sharing questions in any way is prohibited.')));
}

// ── Not on the roster ─────────────────────────────────────────────────────

function isRosterRefusal (err) {
  return err?.status === 403 && /roster/i.test(err.message || '');
}

async function renderNotOnRoster (err) {
  let email = null;
  try {
    const res = await fetch('/auth/get-profile', { credentials: 'same-origin' });
    if (res.ok) {
      const profile = await res.json();
      if (typeof profile?.user?.email === 'string' && profile.user.email) email = profile.user.email;
    }
  } catch (_e) {
    email = null;
  }
  const shown = email || me;
  const switchBtn = h('button', { type: 'button', class: 'btn btn-primary btn-sm', text: 'Sign in with a different account' });
  switchBtn.addEventListener('click', async () => {
    setBusy(switchBtn, true, 'Signing out…');
    try {
      await fetch('/auth/logout', { method: 'POST', credentials: 'same-origin' });
    } catch (_e) {
      // Go to the sign-in page either way.
    }
    account.deleteUsername();
    window.location.href = '/user/login?redirect=' + encodeURIComponent(window.location.pathname);
  });

  document.title = 'Not on the roster - Tournaments - Certamen Reader';
  clear(root, h('section', { class: 'tn-error tl-not-roster', role: 'alert' },
    h('span', { class: 'ed-eyebrow', text: 'Team tournament' }),
    h('h2', { text: "You're not on this tournament's roster" }),
    h('p', { text: 'Team tournaments are joined through the organizer\'s sign-up form, not a code. Your place on a team is matched by the email address you gave on that form.' }),
    h('div', { class: 'tl-account' },
      h('small', { text: 'Signed in as' }),
      h('b', { text: shown || 'an account we could not identify' }),
      email && me && me !== email && h('span', { class: 'tn-muted', text: `Username ${me}` })),
    h('p', { text: 'If you signed up with a different email address, sign in with that one. If you haven\'t signed up, or think you should be on a team, ask the organizer to add you.' }),
    err?.message && !/roster/i.test(err.message) && h('p', { class: 'tn-hint', text: err.message }),
    h('div', { class: 'tl-not-roster-actions' },
      switchBtn,
      h('a', { class: 'btn btn-outline-secondary btn-sm', href: '/tournaments', text: 'Back to tournaments' }))));
}

// ── Loading ───────────────────────────────────────────────────────────────

async function loadStandings () {
  if (!data || data.role === 'visitor') return;
  try {
    standings = await api(`/${encodeURIComponent(tournamentId)}/standings`);
    standingsError = null;
  } catch (err) {
    standingsError = err.message;
  }
}

async function loadMatches () {
  try {
    const res = await api(`/${encodeURIComponent(tournamentId)}/matches`);
    matches = Array.isArray(res.matches) ? res.matches : [];
    matchesError = null;
  } catch (err) {
    // Keep the last good list; only say so when there is nothing to show.
    if (!matches) matchesError = err.message;
  }
}

async function load () {
  const started = Date.now();
  const res = await api(`/${encodeURIComponent(tournamentId)}`, { query: joinCode ? { code: joinCode } : undefined });
  syncClock(res.serverTime, started);
  data = res;
  lastLoadAt = Date.now();
  if (data.role !== 'visitor') {
    await Promise.all([loadStandings(), isTeam() ? loadMatches() : null]);
  }
  if (isTeam()) {
    // The lobby refreshes every few seconds near a match; don't redraw (and
    // move focus around) when nothing changed.
    const { serverTime: _ignored, ...rest } = data;
    const signature = JSON.stringify([rest, standings, standingsError, matches, matchesError]);
    if (signature === lastSignature && rendered.key === stateKey(serverNow())) {
      updateCountdowns();
      return;
    }
    lastSignature = signature;
  }
  render();
}

function renderLobbySkeleton () {
  root.innerHTML = `
    <div class="tn-skeleton-shell" role="status" aria-label="Loading tournament lobby">
      <div class="m-skeleton-card">
        <span class="m-skeleton m-skeleton--pill" style="width:110px"></span>
        <span class="m-skeleton m-skeleton--title" style="width:45%"></span>
        <span class="m-skeleton m-skeleton--line" style="width:65%"></span>
      </div>
      ${skeletonMarkup('rows', 3)}
      ${skeletonMarkup('table', 4)}
    </div>
  `;
}

async function init () {
  if (!tournamentId) {
    clear(root, errorPanel({ status: 404, message: 'No tournament was specified in the address.' }));
    return;
  }
  renderLobbySkeleton();
  try {
    me = await account.getUsername();
  } catch (_e) {
    me = null;
  }
  try {
    await load();
    clearLoadingTimer(root);
  } catch (err) {
    clearLoadingTimer(root);
    if (isRosterRefusal(err)) {
      await renderNotOnRoster(err);
      return;
    }
    if (err.status === 403 || err.status === 404) {
      if (err.status === 403 && !joinCode) {
        err.message = (err.message && err.message !== "You don't have access to this tournament.")
          ? `${err.message} If you were sent an invite link, open it to register.`
          : 'This tournament is invite-only. Open the invite link from your organizer to register.';
      }
      clear(root, errorPanel(err));
      return;
    }
    renderLoadError(root, {
      title: 'Could not load tournament',
      message: err?.message || 'Check your connection and try again.',
      onRetry: init
    });
    return;
  }

  tickTimer = setInterval(tick, 1000);
  // Pick up score changes and schedule edits without a manual refresh: every
  // minute, or every 15 seconds while a team's room is open or live.
  refreshTimer = setInterval(() => {
    if (document.visibilityState !== 'visible' || !data || data.role === 'visitor') return;
    const every = isTeam() && teamActive(serverNow()) ? 15 * 1000 : 60 * 1000;
    if (Date.now() - lastLoadAt >= every) refresh();
  }, 5 * 1000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && data && data.role !== 'visitor') refresh();
  });
}

async function refresh () {
  try {
    await load();
  } catch (err) {
    // Keep the last good view; a 403/404 means we were removed or it was deleted.
    if (err.status === 403 || err.status === 404) {
      clearInterval(tickTimer);
      clearInterval(refreshTimer);
      if (isRosterRefusal(err)) renderNotOnRoster(err);
      else clear(root, errorPanel(err));
    }
  }
}

init();
