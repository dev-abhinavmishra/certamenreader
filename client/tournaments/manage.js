import { initSegmented, renderLoadError, skeletonMarkup } from '../utilities/motion.js';
import {
  api, h, clear, flash, setBusy, errorPanel, statusPill, confirmDialog, alertDialog, formModal,
  formatDateTime, formatTime, formatDate, roundWindow, windowState, serverNow, syncClock,
  timeZoneName, toLocalInputValue, fromLocalInputValue, copyText, inviteLink, plural, emptyState, spinner
} from './shared.js';
import { mountTeams, teamFlags } from './manage-teams.js';
import { mountRooms } from './manage-rooms.js';

const root = document.getElementById('tn-root');
const tournamentId = decodeURIComponent(window.location.pathname.split('/')[2] || '');
const base = `/${encodeURIComponent(tournamentId)}`;
const STAFF_ROLES = ['organizer', 'admin'];

const DEFAULT_SETTINGS = {
  readingSpeed: 50,
  buzzSeconds: 5,
  answerSeconds: 10,
  bonusAnswerSeconds: 15,
  maxViolations: 3,
  tossupPoints: 10,
  bonusPoints: 5,
  // Team format only.
  challengeSeconds: 90,
  challengeReviewSeconds: 180,
  revealAnswers: 0
};

const state = {
  tournament: null,
  role: null,
  entries: [],
  sets: null, // GET /:id/sets → sets this tournament may use, loaded lazily
  setsError: null,
  selectedRoundId: null,
  attempts: null,
  attemptsError: null,
  attemptsLoadedAt: null,
  openAttempts: new Set()
};

// Section containers, created once by renderShell().
const el = {};
let attemptsTimer = null;
let attemptsRequest = 0;
// Team format: the roster/import and rooms modules, and their shared context.
let teams = null;
let rooms = null;
let ctx = null;

// ── Helpers ───────────────────────────────────────────────────────────────

function isTeam () {
  return state.tournament?.format === 'team';
}

function rounds () {
  return (state.tournament?.rounds || []).slice().sort((a, b) => new Date(a.startsAt) - new Date(b.startsAt));
}

function roundById (id) {
  return (state.tournament?.rounds || []).find(r => r.id === id) || null;
}

function activeEntries () {
  return state.entries.filter(e => !e.removed);
}

function displayNameFor (username) {
  const entry = state.entries.find(e => e.username === username);
  return entry?.displayName || username;
}

function settings () {
  return { ...DEFAULT_SETTINGS, ...(state.tournament?.settings || {}) };
}

function applyTournament (res) {
  if (res && res.tournament) state.tournament = res.tournament;
}

function sectionCard (titleId, title, { flush = false, sub = null, actions = null, extraClass = '' } = {}, ...children) {
  return h('section', { class: `tn-card${flush ? ' tn-card-flush' : ''} ${extraClass}`.trim(), 'aria-labelledby': titleId },
    h('div', { class: 'tn-card-hdr' },
      h('div', { style: 'display: flex; align-items: baseline; gap: 0.6rem; flex-wrap: wrap;' },
        h('h2', { id: titleId, text: title }),
        sub && h('span', { class: 'tn-sub', text: sub })),
      actions),
    children);
}

function numberField (id, label, value, { min, max, step = 1, hint } = {}) {
  return h('div', null,
    h('label', { class: 'form-label', for: id, text: label }),
    h('input', { class: 'form-control', id, type: 'number', inputmode: 'numeric', min, max, step, value: String(value), required: true }),
    hint && h('div', { class: 'tn-hint', text: hint }));
}

function readInt (id, label, { min, max } = {}) {
  const raw = document.getElementById(id).value.trim();
  const n = Number(raw);
  if (raw === '' || !Number.isInteger(n)) throw new Error(`${label} must be a whole number.`);
  if (min !== undefined && n < min) throw new Error(`${label} must be at least ${min}.`);
  if (max !== undefined && n > max) throw new Error(`${label} must be at most ${max}.`);
  return n;
}

// ── Shell ─────────────────────────────────────────────────────────────────

// Individual format 3-tab layout (matching team tournaments' ergonomics
// instead of an 8-card vertical scroll wall).
const INDIV_TABS = [
  { id: 'rounds', label: 'Rounds' },
  { id: 'players', label: 'Players & Attempts' },
  { id: 'setup', label: 'Setup' }
];
let indivSegmented = null;

function showIndivTab (id, { replace = false } = {}) {
  if (!el.indivPanels) return;
  for (const tab of INDIV_TABS) {
    const on = tab.id === id;
    el.indivPanels[tab.id].hidden = !on;
  }
  indivSegmented?.setValue(id, { silent: true });
  const url = `${window.location.pathname}${window.location.search}#${id}`;
  if (replace) window.history.replaceState(null, '', url);
  else if (window.location.hash !== `#${id}`) window.history.pushState(null, '', url);
}

function updateIndivTabCounts () {
  if (!el.indivTabCounts) return;
  const rCount = rounds().length;
  const pCount = activeEntries().length;
  if (el.indivTabCounts.rounds) {
    el.indivTabCounts.rounds.textContent = String(rCount);
    el.indivTabCounts.rounds.hidden = rCount === 0;
  }
  if (el.indivTabCounts.players) {
    el.indivTabCounts.players.textContent = String(pCount);
    el.indivTabCounts.players.hidden = pCount === 0;
  }
  indivSegmented?.sync(true);
}

function renderShell () {
  const t = state.tournament;
  document.title = `Manage ${t.name || 'tournament'} - Certamen Reader`;
  if (isTeam()) {
    renderTeamShell();
    return;
  }

  el.header = h('header', { class: 'tn-hdr' });
  el.notice = h('div');
  el.rounds = h('div');
  el.attempts = h('div');
  el.players = h('div');
  el.details = h('div');
  el.invite = h('div');
  el.settings = h('div');
  el.organizer = h('div');
  el.danger = h('div');
  el.indivTabCounts = {};
  el.indivPanels = {};

  const segNav = h('div', { class: 'm-segmented tn-manage-segmented', role: 'tablist', 'aria-label': 'Manage sections' },
    INDIV_TABS.map(tab => {
      const count = h('span', { class: 'm-segmented__count', hidden: true });
      el.indivTabCounts[tab.id] = count;
      return h('button', {
        type: 'button',
        role: 'tab',
        class: 'm-segmented__btn',
        id: `tn-itab-${tab.id}`,
        dataset: { value: tab.id },
        'aria-controls': `tn-ipanel-${tab.id}`,
        'aria-selected': 'false'
      }, h('span', { text: tab.label }), count);
    }));

  el.indivPanels.rounds = h('div', { class: 'tn-manage-panel', id: 'tn-ipanel-rounds', role: 'tabpanel', 'aria-labelledby': 'tn-itab-rounds' },
    h('div', { class: 'tn-grid-2' },
      h('div', { class: 'tn-col' }, el.rounds),
      h('div', { class: 'tn-col' }, el.invite)));

  el.indivPanels.players = h('div', { class: 'tn-manage-panel', id: 'tn-ipanel-players', role: 'tabpanel', 'aria-labelledby': 'tn-itab-players' },
    h('div', { class: 'tn-grid-2' },
      h('div', { class: 'tn-col' }, el.attempts),
      h('div', { class: 'tn-col' }, el.players)));

  el.indivPanels.setup = h('div', { class: 'tn-manage-panel', id: 'tn-ipanel-setup', role: 'tabpanel', 'aria-labelledby': 'tn-itab-setup' },
    h('div', { class: 'tn-grid-2' },
      h('div', { class: 'tn-col' }, el.details, el.settings),
      h('div', { class: 'tn-col' }, el.organizer, el.danger)));

  clear(root,
    el.header,
    el.notice,
    segNav,
    el.indivPanels.rounds,
    el.indivPanels.players,
    el.indivPanels.setup);

  indivSegmented = initSegmented(segNav, (val) => {
    showIndivTab(val);
  });

  renderHeader();
  renderNotice();
  renderRounds();
  renderAttempts();
  renderPlayers();
  renderDetails();
  renderInvite();
  renderSettings();
  renderOrganizer();
  renderDanger();
  updateIndivTabCounts();

  const fromHash = window.location.hash.slice(1);
  const initialTab = INDIV_TABS.some(tab => tab.id === fromHash) ? fromHash : 'rounds';
  showIndivTab(initialTab, { replace: true });
}

// ── Team format shell ─────────────────────────────────────────────────────
// Three tabs so the day-of controls aren't buried under setup forms on a phone:
// Rooms (live control, challenges, standings), Teams (roster, import, sync),
// Setup (schedule, details, settings).

const TABS = [
  { id: 'rooms', label: 'Rooms' },
  { id: 'teams', label: 'Teams' },
  { id: 'setup', label: 'Setup' }
];

function createBus () {
  const listeners = {};
  return {
    on (evt, fn) { (listeners[evt] ||= []).push(fn); },
    emit (evt, value) { for (const fn of listeners[evt] || []) fn(value); }
  };
}

function teamContext () {
  const bus = createBus();
  return {
    base,
    tournamentId,
    tournament: () => state.tournament,
    rounds,
    roundById,
    settings,
    sectionCard,
    teams: () => teams?.teams() || null,
    showTab,
    tabLink (tab, label) {
      const a = h('a', { href: `#${tab}`, text: label });
      a.addEventListener('click', (e) => { e.preventDefault(); showTab(tab); });
      return a;
    },
    on: bus.on,
    emit: bus.emit
  };
}

function renderTeamShell () {
  ctx = teamContext();
  teams = mountTeams(ctx);
  rooms = mountRooms(ctx);

  el.header = h('header', { class: 'tn-hdr' });
  el.notice = h('div');
  el.rounds = h('div');
  el.details = h('div');
  el.settings = h('div');
  el.organizer = h('div');
  el.danger = h('div');
  el.tabButtons = {};
  el.panels = {};

  const nav = h('div', { class: 'mt-tabs', role: 'tablist', 'aria-label': 'Sections' },
    TABS.map(tab => {
      const btn = h('button', { type: 'button', role: 'tab', id: `mt-tab-${tab.id}`, 'aria-controls': `mt-panel-${tab.id}`, 'aria-selected': 'false' },
        h('span', { text: tab.label }),
        h('span', { class: 'mt-tab-badge', hidden: true }));
      btn.addEventListener('click', () => showTab(tab.id));
      el.tabButtons[tab.id] = btn;
      return btn;
    }));

  el.panels.rooms = h('div', { class: 'mt-panel', id: 'mt-panel-rooms', role: 'tabpanel', 'aria-labelledby': 'mt-tab-rooms' },
    rooms.el.rooms,
    h('div', { class: 'tn-grid-2' },
      h('div', { class: 'tn-col' }, rooms.el.challenges),
      h('div', { class: 'tn-col' }, rooms.el.standings)));
  el.panels.teams = h('div', { class: 'mt-panel', id: 'mt-panel-teams', role: 'tabpanel', 'aria-labelledby': 'mt-tab-teams' },
    h('div', { class: 'tn-grid-2' },
      h('div', { class: 'tn-col' }, teams.el.roster),
      h('div', { class: 'tn-col' }, teams.el.importer, teams.el.sync)));
  el.panels.setup = h('div', { class: 'mt-panel', id: 'mt-panel-setup', role: 'tabpanel', 'aria-labelledby': 'mt-tab-setup' },
    h('div', { class: 'tn-grid-2' },
      h('div', { class: 'tn-col' }, el.rounds, el.settings),
      h('div', { class: 'tn-col' }, el.details, el.organizer, el.danger)));

  clear(root, el.header, el.notice, rooms.el.banner, nav, el.panels.rooms, el.panels.teams, el.panels.setup);

  const hashTab = TABS.some(t => t.id === window.location.hash.slice(1));
  let firstTeams = true;
  ctx.on('teams', () => {
    renderHeader();
    const list = teams.teams() || [];
    // A brand-new tournament has nothing to run yet: start on the roster.
    if (firstTeams && !hashTab && !list.length) showTab('teams', { replace: true });
    firstTeams = false;
    setTabBadge('teams', list.filter(t => teamFlags(t).length).length, 'teams need attention');
  });
  ctx.on('pending', n => {
    setTabBadge('rooms', n, n === 1 ? 'challenge pending' : 'challenges pending', true);
    const name = `Manage ${state.tournament.name || 'tournament'} - Certamen Reader`;
    document.title = n ? `(${n}) ${name}` : name;
  });

  renderHeader();
  renderNotice();
  renderRounds();
  renderDetails();
  renderSettings();
  renderOrganizer();
  renderDanger();
  teams.render();

  const fromHash = window.location.hash.slice(1);
  showTab(TABS.some(t => t.id === fromHash) ? fromHash : (rounds().length ? 'rooms' : 'teams'), { replace: true });
}

function setTabBadge (tab, n, label, urgent = false) {
  const badge = el.tabButtons?.[tab]?.querySelector('.mt-tab-badge');
  if (!badge) return;
  badge.hidden = !n;
  badge.textContent = n ? String(n) : '';
  badge.dataset.urgent = String(urgent);
  badge.setAttribute('aria-label', n ? `${n} ${label}` : '');
}

function showTab (id, { replace = false } = {}) {
  if (!el.panels) return;
  for (const tab of TABS) {
    const on = tab.id === id;
    el.panels[tab.id].hidden = !on;
    el.tabButtons[tab.id].setAttribute('aria-selected', String(on));
    el.tabButtons[tab.id].tabIndex = on ? 0 : -1;
  }
  const url = `${window.location.pathname}${window.location.search}#${id}`;
  if (replace) window.history.replaceState(null, '', url);
  else if (window.location.hash !== `#${id}`) window.history.pushState(null, '', url);
}

function renderHeader () {
  const t = state.tournament;
  let counts;
  if (isTeam()) {
    const list = teams?.teams();
    const people = list ? list.reduce((n, team) => n + (team.members || []).length, 0) : null;
    counts = [
      h('span', { class: 'mt-format', text: 'Team format' }),
      list && h('span', { text: plural(list.length, 'team') }),
      list && h('span', { text: plural(people, 'person', 'people') })
    ];
  } else {
    counts = [h('span', { text: plural(activeEntries().length, 'player') })];
  }
  clear(el.header,
    h('div', { style: 'min-width: 0;' },
      h('a', { class: 'ed-eyebrow', href: '/tournaments', text: 'Tournaments' }),
      h('h1', { text: t.name || 'Untitled tournament' }),
      h('div', { class: 'tn-hdr-meta' },
        statusPill(t.status),
        h('span', null, 'Organized by ', h('b', { text: t.organizer || '—' })),
        h('span', { text: plural(rounds().length, 'round') }),
        counts)),
    h('div', { class: 'tn-hdr-actions' },
      h('a', { class: 'btn btn-outline-secondary', href: `/tournaments/${encodeURIComponent(tournamentId)}`, text: 'View lobby' })));
}

function renderNotice () {
  if (state.role !== 'admin') {
    clear(el.notice);
    return;
  }
  clear(el.notice, h('div', { class: 'tn-admin-note', role: 'note' },
    h('b', { text: 'Acting as site admin. ' }),
    'This tournament belongs to ', h('strong', { text: state.tournament.organizer || 'another user' }),
    '. Changes you make here (schedule, settings, resets, regrades) affect their event and players. Use this for extenuating circumstances.'));
}

// ── Details ───────────────────────────────────────────────────────────────

const STATUS_CHOICES = [
  { value: 'draft', title: 'Draft', desc: 'Hidden from players and registration is closed. Use this while you set things up.' },
  { value: 'open', title: 'Open', desc: 'Players with the invite link can register, see the schedule and play each round during its window.' },
  { value: 'closed', title: 'Closed', desc: 'The tournament is over. No new registrations or round entries; players can still see the final standings.' }
];

const TEAM_STATUS_DESC = {
  draft: 'Hidden from everyone on the roster. Use this while you import teams and set up rounds.',
  open: 'People on the roster see their team, the schedule and their rooms once they sign in with the email they registered with.',
  closed: 'The tournament is over. Rooms no longer open; the roster can still see the final standings.'
};

function renderDetails () {
  const t = state.tournament;
  const statusChoices = isTeam() ? STATUS_CHOICES.map(c => ({ ...c, desc: TEAM_STATUS_DESC[c.value] })) : STATUS_CHOICES;
  const errorBox = h('div');
  const saveBtn = h('button', { type: 'submit', class: 'btn btn-primary', text: 'Save details' });

  const form = h('form', { class: 'tn-form', novalidate: true },
    h('div', null,
      h('label', { class: 'form-label', for: 'd-name', text: 'Name' }),
      h('input', { class: 'form-control', id: 'd-name', type: 'text', maxlength: 120, required: true, value: t.name || '' })),
    h('div', null,
      h('label', { class: 'form-label', for: 'd-description', text: 'Description' }),
      h('textarea', { class: 'form-control', id: 'd-description', rows: 3, maxlength: 2000, value: t.description || '' })),
    h('fieldset', null,
      h('legend', { class: 'form-label', text: 'Status' }),
      h('div', { class: 'tn-choice-group', style: 'grid-template-columns: minmax(0, 1fr);' },
        statusChoices.map(c => h('label', { class: 'tn-choice' },
          h('input', { type: 'radio', name: 'd-status', value: c.value, checked: (t.status || 'draft') === c.value }),
          h('span', { class: 'tn-choice-title', text: c.title }),
          h('span', { class: 'tn-choice-desc', text: c.desc }))))),
    h('div', null,
      h('span', { class: 'form-label', style: 'display: block;', text: 'Mode' }),
      h('div', { style: 'display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; font-size: 0.88rem;' },
        h('span', { text: t.mode === 'voice' ? 'Voice' : 'Text' }),
        t.mode !== 'voice' && h('span', { class: 'tn-hint', style: 'margin: 0;' }, '· Voice mode ', h('span', { class: 'tn-soon', text: 'Coming soon' })))),
    h('div', null,
      h('span', { class: 'form-label', style: 'display: block;', text: 'Format' }),
      h('div', { style: 'font-size: 0.88rem;' },
        isTeam()
          ? 'Teams: up to three teams per room, four players at each table.'
          : 'Individual: each player plays every round on their own.',
        h('span', { class: 'tn-hint', style: 'display: block;', text: 'Set when the tournament was created; it can\'t be changed.' }))),
    errorBox,
    h('div', { class: 'tn-form-actions' }, saveBtn));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('d-name').value.trim();
    const description = document.getElementById('d-description').value.trim();
    const status = form.querySelector('input[name="d-status"]:checked')?.value || t.status;
    if (!name) {
      flash(errorBox, 'danger', 'The tournament needs a name.');
      return;
    }
    if (status === 'closed' && t.status !== 'closed') {
      const ok = await confirmDialog({
        title: 'Close the tournament?',
        body: 'Closing marks the tournament as finished: players can no longer register or enter rounds, including any round whose window is still open. You can reopen it later.',
        confirmLabel: 'Close tournament'
      });
      if (!ok) return;
    }
    if (status === 'open' && t.status === 'draft' && rounds().length === 0) {
      const ok = await confirmDialog({
        title: 'Open with no rounds?',
        body: "There are no rounds scheduled yet. Players will be able to register, but they won't have anything to play until you add rounds.",
        confirmLabel: 'Open anyway'
      });
      if (!ok) return;
    }
    flash(errorBox, null);
    setBusy(saveBtn, true);
    try {
      applyTournament(await api(base, { method: 'PATCH', body: { name, description, status } }));
      renderHeader();
      renderInvite();
      renderDanger();
      flash(errorBox, 'success', 'Saved.');
    } catch (err) {
      flash(errorBox, 'danger', err.message);
    } finally {
      setBusy(saveBtn, false);
    }
  });

  clear(el.details, sectionCard('details-title', 'Details', {}, form));
}

// ── Invite ────────────────────────────────────────────────────────────────

function renderInvite () {
  const t = state.tournament;
  if (!el.invite) return; // team format: people join through the sign-up form
  if (!t.joinCode) {
    clear(el.invite, sectionCard('invite-title', 'Invite link', {},
      h('p', { class: 'tn-hint', text: 'No join code was returned for this tournament.' })));
    return;
  }
  const link = inviteLink(t._id || tournamentId, t.joinCode);
  const input = h('input', { class: 'form-control', type: 'text', readonly: true, value: link, 'aria-label': 'Invite link' });
  input.addEventListener('focus', () => input.select());
  const copyBtn = h('button', { type: 'button', class: 'btn btn-outline-primary', text: 'Copy link' });
  copyBtn.addEventListener('click', async () => {
    const ok = await copyText(link);
    copyBtn.textContent = ok ? 'Copied' : 'Press Ctrl+C';
    if (!ok) input.select();
    setTimeout(() => { copyBtn.textContent = 'Copy link'; }, 2000);
  });

  let hint;
  if (t.status === 'draft') hint = "Players can't register while the tournament is a draft. Set it to Open when you're ready.";
  else if (t.status === 'closed') hint = 'The tournament is closed, so this link no longer lets anyone register.';
  else hint = 'Anyone with this link can register. Share it only with your players.';

  clear(el.invite, sectionCard('invite-title', 'Invite link', {},
    h('div', { class: 'tn-copy-row' }, input, copyBtn),
    h('p', { class: 'tn-hint', style: 'margin-top: 0.5rem;' },
      hint, ' Join code: ', h('code', { text: t.joinCode }))));
}

// ── Settings ──────────────────────────────────────────────────────────────

// Ranges match server/tournament/logic.js SETTING_LIMITS.
const SETTINGS_FIELDS = [
  ['readingSpeed', 'Reading speed', { min: 1, max: 100 }],
  ['buzzSeconds', 'Buzz window (seconds)', { min: 1, max: 60, hint: 'Time to buzz after the tossup finishes reading.' }],
  ['answerSeconds', 'Tossup answer time (seconds)', { min: 3, max: 60, hint: 'Time to type an answer after buzzing.' }],
  ['bonusAnswerSeconds', 'Bonus answer time (seconds)', { min: 3, max: 120, hint: 'Time to answer each bonus after it is read.' }],
  ['maxViolations', 'Violations before disqualification', { min: 1, max: 20, hint: 'A round is disqualified when a player reaches this many violations.' }],
  ['tossupPoints', 'Points per tossup', { min: 0, max: 100 }],
  ['bonusPoints', 'Points per bonus', { min: 0, max: 100 }]
];

// Team format only.
const TEAM_SETTINGS_FIELDS = [
  ['challengeSeconds', 'Challenge window (seconds)', { min: 15, max: 600, hint: 'After the second-to-last tossup and its boni, play stops this long so players and coaches can challenge any question so far. It ends early once every team says it is done.' }],
  ['challengeReviewSeconds', 'Challenge review (seconds)', { min: 0, max: 1800, hint: 'If challenges are waiting, the room holds the last tossup up to this long while you rule. 0 = don\'t wait; rule afterwards. You can always end the wait early.' }]
];

const TEAM_HINTS = {
  maxViolations: 'Counted per player, not per team. A player who reaches the limit is disqualified for the rest of that match; their team plays on without them.'
};

function renderSettings () {
  const s = settings();
  const team = isTeam();
  const errorBox = h('div');
  const saveBtn = h('button', { type: 'submit', class: 'btn btn-primary', text: 'Save settings' });
  const speed = h('input', { class: 'form-range', id: 's-readingSpeed-range', type: 'range', min: 1, max: 100, step: 1, value: String(s.readingSpeed), 'aria-label': 'Reading speed' });
  const speedNumber = h('input', { class: 'form-control', id: 's-readingSpeed', type: 'number', inputmode: 'numeric', min: 1, max: 100, step: 1, value: String(s.readingSpeed), style: 'width: 5.5rem;', 'aria-describedby': 's-readingSpeed-hint' });

  const fields = SETTINGS_FIELDS
    .filter(([key]) => key !== 'readingSpeed')
    .map(([key, label, opts]) => numberField(`s-${key}`, label, s[key], team && TEAM_HINTS[key] ? { ...opts, hint: TEAM_HINTS[key] } : opts));
  const reveal = team && h('input', { class: 'form-check-input', type: 'checkbox', id: 's-revealAnswers', checked: Number(s.revealAnswers) === 1 });
  const teamFields = team && h('fieldset', { class: 'tn-form' },
    h('legend', { class: 'form-label', text: 'Team rounds' }),
    h('div', { class: 'tn-form-row-2' },
      TEAM_SETTINGS_FIELDS.map(([key, label, opts]) => numberField(`s-${key}`, label, s[key], opts))),
    h('div', { class: 'form-check' },
      reveal,
      h('label', { class: 'form-check-label', for: 's-revealAnswers', text: 'Show the official answer after each question' }),
      h('div', { class: 'tn-hint', text: 'Once a tossup and its boni are over, the room sees the answerline. Leave it off if the same packet will be read to other rooms later.' })));
  const form = h('form', { class: 'tn-form', novalidate: true },
    h('div', null,
      h('label', { class: 'form-label', for: 's-readingSpeed', text: 'Reading speed' }),
      h('div', { style: 'display: flex; gap: 0.75rem; align-items: center;' }, speed, speedNumber),
      h('div', { class: 'tn-hint', id: 's-readingSpeed-hint', text: '1 (slowest) to 100 (fastest), the same scale as multiplayer rooms. Default 50.' })),
    h('div', { class: 'tn-form-row-2' }, fields),
    teamFields,
    h('p', {
      class: 'tn-hint',
      text: team
        ? 'Changes apply to rooms that start after you save. Rooms already playing may keep the settings they started with.'
        : 'Changes apply to rounds players begin after you save. Attempts already in progress may keep the settings they started with.'
    }),
    errorBox,
    h('div', { class: 'tn-form-actions' }, saveBtn));

  // Keep the slider and the number box in step.
  speed.addEventListener('input', () => { speedNumber.value = speed.value; });
  speedNumber.addEventListener('input', () => { if (speedNumber.value) speed.value = speedNumber.value; });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    let body;
    try {
      body = {};
      for (const [key, label, opts] of SETTINGS_FIELDS) body[key] = readInt(`s-${key}`, label, opts);
      if (team) {
        for (const [key, label, opts] of TEAM_SETTINGS_FIELDS) body[key] = readInt(`s-${key}`, label, opts);
        body.revealAnswers = reveal.checked ? 1 : 0;
      }
    } catch (err) {
      flash(errorBox, 'danger', err.message);
      return;
    }
    flash(errorBox, null);
    setBusy(saveBtn, true);
    try {
      applyTournament(await api(base, { method: 'PATCH', body: { settings: body } }));
      flash(errorBox, 'success', 'Settings saved.');
    } catch (err) {
      flash(errorBox, 'danger', err.message);
    } finally {
      setBusy(saveBtn, false);
    }
  });

  clear(el.settings, sectionCard('settings-title', team ? 'Match settings' : 'Round settings', {}, form));
}

// ── Rounds ────────────────────────────────────────────────────────────────

function renderRounds () {
  const list = rounds();
  const addBtn = h('button', { type: 'button', class: 'btn btn-sm btn-primary', text: 'Add round' });
  addBtn.addEventListener('click', () => openRoundModal(null));

  let body;
  if (!list.length) {
    body = emptyState('No rounds yet. Add one to schedule it.');
  } else {
    const now = serverNow();
    body = h('div', { class: 'tn-table-wrap' },
      h('table', { class: 'tn-table' },
        h('thead', null, h('tr', null,
          h('th', { scope: 'col', text: 'Round' }),
          h('th', { scope: 'col', text: 'Set · packet' }),
          h('th', { scope: 'col', text: 'Starts · window' }),
          h('th', { scope: 'col', class: 'tn-actions' }, h('span', { class: 'visually-hidden', text: 'Actions' })))),
        h('tbody', null, list.map(round => {
          const w = windowState(round, now);
          const editBtn = h('button', { type: 'button', class: 'btn btn-sm btn-outline-secondary', text: 'Edit' });
          editBtn.addEventListener('click', () => openRoundModal(round));
          const resultsBtn = h('button', { type: 'button', class: 'btn btn-sm btn-outline-secondary', text: isTeam() ? 'Rooms' : 'Results' });
          resultsBtn.addEventListener('click', () => {
            if (isTeam()) {
              rooms.selectRound(round.id);
              showTab('rooms');
              rooms.el.rooms.scrollIntoView({ behavior: 'smooth', block: 'start' });
              return;
            }
            selectRound(round.id);
            showIndivTab('players');
            el.attempts.scrollIntoView({ behavior: 'smooth', block: 'start' });
          });
          const deleteBtn = h('button', { type: 'button', class: 'btn btn-sm btn-outline-danger', text: 'Delete' });
          deleteBtn.addEventListener('click', () => deleteRound(round));
          return h('tr', null,
            h('td', null,
              h('div', { style: 'font-weight: 600;', text: round.name || 'Round' }),
              w === 'open' && h('span', { class: 'tn-pill', dataset: { status: 'live' }, text: 'Window open' }),
              w === 'closed' && h('span', { class: 'tn-muted', style: 'font-size: 0.75rem;', text: 'Ended' })),
            h('td', null,
              h('div', { text: round.setName || '—' }),
              h('small', { class: 'tn-muted', text: `Packet ${round.packetNumber ?? '—'}` })),
            h('td', { style: 'min-width: 9rem;' },
              h('div', { text: formatDateTime(round.startsAt) }),
              h('small', { class: 'tn-muted', text: `${round.joinWindowMinutes ?? 10}-minute join window` })),
            h('td', { class: 'tn-actions' }, resultsBtn, editBtn, deleteBtn));
        }))));
  }

  clear(el.rounds, sectionCard('rounds-title', 'Rounds', { flush: true, sub: `Times in ${timeZoneName()}`, actions: addBtn }, body));
  updateIndivTabCounts();
}

async function loadSets () {
  if (state.sets) return state.sets;
  try {
    const res = await api(`${base}/sets`);
    state.sets = Array.isArray(res.sets) ? res.sets : [];
    state.setsError = null;
  } catch (err) {
    state.setsError = err.message;
    state.sets = null;
  }
  return state.sets;
}

function defaultStart () {
  const list = rounds();
  const last = list[list.length - 1];
  const now = serverNow();
  let d;
  if (last && new Date(last.startsAt).getTime() > now) {
    d = new Date(new Date(last.startsAt).getTime() + 60 * 60 * 1000);
  } else {
    d = new Date(now + 60 * 60 * 1000);
    d.setMinutes(0, 0, 0);
  }
  return d;
}

async function openRoundModal (round) {
  const editing = !!round;
  const loading = spinner('Loading your private sets…');
  const content = h('div', { class: 'tn-form' }, loading);
  let ready = false;

  const modal = formModal({
    title: editing ? `Edit ${round.name || 'round'}` : 'Add a round',
    body: content,
    submitLabel: editing ? 'Save round' : 'Add round',
    onSubmit: async () => {
      if (!ready) return false;
      const payload = readRoundForm();
      const res = editing
        ? await api(`${base}/rounds/${encodeURIComponent(round.id)}`, { method: 'PATCH', body: payload })
        : await api(`${base}/rounds`, { method: 'POST', body: payload });
      applyTournament(res);
      renderRounds();
      renderHeader();
      renderAttempts();
      rooms?.onRoundsChanged();
      return true;
    }
  });
  modal.show();

  const sets = await loadSets();
  if (!sets) {
    clear(content, h('div', { class: 'alert alert-danger tn-flash', text: `Could not load your sets: ${state.setsError}` }));
    return;
  }

  const organizer = state.tournament.organizer;
  const options = sets.slice().sort((a, b) => String(a.name).localeCompare(String(b.name)));
  if (editing && round.setName && !options.some(s => s.name === round.setName)) {
    options.unshift({ name: round.setName, year: null, packetCount: null, unavailable: true });
  }
  if (!options.length) {
    clear(content,
      h('p', { text: 'Tournaments can only use private sets, and you have none yet.' }),
      h('p', { class: 'tn-hint' }, 'Upload a packet and choose the private visibility, then come back here. ', h('a', { href: '/upload', text: 'Upload a set' })));
    return;
  }

  const setSelect = h('select', { class: 'form-select', id: 'r-set', required: true },
    !editing && h('option', { value: '', text: 'Choose a set…' }),
    options.map(s => {
      const parts = [s.name];
      if (s.year) parts.push(`(${s.year})`);
      if (s.owner && s.owner !== organizer) parts.push(`· ${s.owner}`);
      if (s.unavailable) parts.push('· no longer available');
      return h('option', { value: s.name, selected: editing && s.name === round.setName, text: parts.join(' ') });
    }));
  const packetSelect = h('select', { class: 'form-select', id: 'r-packet', required: true });
  const packetHint = h('div', { class: 'tn-hint' });

  function fillPackets () {
    const set = options.find(s => s.name === setSelect.value);
    const count = set && Number.isInteger(set.packetCount) ? set.packetCount : 0;
    const current = Number(packetSelect.value) || (editing && setSelect.value === round.setName ? Number(round.packetNumber) : 1);
    clear(packetSelect);
    if (!set) {
      packetSelect.append(h('option', { value: '', text: 'Choose a set first' }));
      packetSelect.disabled = true;
      packetHint.textContent = '';
      return;
    }
    packetSelect.disabled = false;
    const max = count || (editing ? Number(round.packetNumber) || 1 : 1);
    for (let i = 1; i <= max; i++) {
      packetSelect.append(h('option', { value: String(i), selected: i === current, text: `Packet ${i}` }));
    }
    packetHint.textContent = count ? `${plural(count, 'packet')} in this set.` : 'Packet count unknown for this set.';
  }
  setSelect.addEventListener('change', fillPackets);

  const start = editing ? new Date(round.startsAt) : defaultStart();
  clear(content,
    h('div', null,
      h('label', { class: 'form-label', for: 'r-name', text: 'Round name' }),
      h('input', { class: 'form-control', id: 'r-name', type: 'text', maxlength: 80, required: true, value: editing ? (round.name || '') : `Round ${rounds().length + 1}` })),
    h('div', null,
      h('label', { class: 'form-label', for: 'r-set', text: 'Set' }),
      setSelect,
      h('div', { class: 'tn-hint', text: 'Only private sets can be used, so the questions stay unseen until the round.' })),
    h('div', null,
      h('label', { class: 'form-label', for: 'r-packet', text: 'Packet' }),
      packetSelect,
      packetHint),
    h('div', { class: 'tn-form-row-2' },
      h('div', null,
        h('label', { class: 'form-label', for: 'r-start', text: 'Starts at' }),
        h('input', { class: 'form-control', id: 'r-start', type: 'datetime-local', required: true, value: toLocalInputValue(start) }),
        h('div', { class: 'tn-hint', text: `Your local time (${timeZoneName()}). Players see it in their own time zone.` })),
      h('div', null,
        h('label', { class: 'form-label', for: 'r-window', text: 'Join window (minutes)' }),
        h('input', { class: 'form-control', id: 'r-window', type: 'number', min: 1, max: 1440, step: 1, required: true, value: String(editing ? (round.joinWindowMinutes ?? 10) : 10) }),
        h('div', {
          class: 'tn-hint',
          text: isTeam()
            ? 'Rooms open 30 minutes before the start and begin when every team has a seated player connected. After the join window, a room starts as soon as any seated player is there.'
            : 'How long after the start players may begin. Once begun, a round runs to the end.'
        }))),
    editing && h('p', {
      class: 'tn-hint',
      text: isTeam()
        ? 'Changing the set or packet after a room has started gives rooms different questions. Reset started rooms if every room must hear the same packet.'
        : 'Changing the set or packet after players have started gives them different questions from later players. Reset their attempts if you need everyone on the same packet.'
    }));
  fillPackets();
  ready = true;
  document.getElementById('r-name').focus();

  function readRoundForm () {
    const name = document.getElementById('r-name').value.trim();
    const setName = setSelect.value;
    const packetNumber = Number(packetSelect.value);
    const startsAt = fromLocalInputValue(document.getElementById('r-start').value);
    const joinWindowMinutes = readInt('r-window', 'Join window', { min: 1, max: 1440 });
    if (!name) throw new Error('Give the round a name.');
    if (!setName) throw new Error('Choose a set.');
    if (!Number.isInteger(packetNumber) || packetNumber < 1) throw new Error('Choose a packet.');
    if (!startsAt) throw new Error('Pick a start date and time.');
    return { name, setName, packetNumber, startsAt, joinWindowMinutes };
  }
}

async function deleteRound (round) {
  const ok = await confirmDialog({
    title: `Delete ${round.name || 'this round'}?`,
    body: [
      h('p', {
        text: isTeam()
          ? 'This removes the round from the schedule and permanently deletes its rooms: lineups, scores, typed answers, challenges and violations. Rooms playing right now are closed and everyone in them is disconnected.'
          : "This removes the round from the schedule and permanently deletes every player's attempt for it: scores, typed answers and violations."
      }),
      h('p', { text: "It can't be undone." })
    ],
    confirmLabel: 'Delete round',
    danger: true
  });
  if (!ok) return;
  try {
    applyTournament(await api(`${base}/rounds/${encodeURIComponent(round.id)}`, { method: 'DELETE' }));
    if (state.selectedRoundId === round.id) {
      state.selectedRoundId = null;
      state.attempts = null;
    }
    renderRounds();
    renderHeader();
    renderAttempts();
    rooms?.onRoundsChanged();
  } catch (err) {
    await alertDialog('Could not delete the round', err.message);
  }
}

// ── Players ───────────────────────────────────────────────────────────────

function renderPlayers () {
  const list = activeEntries().slice().sort((a, b) => String(a.displayName || a.username).localeCompare(String(b.displayName || b.username)));
  const body = list.length
    ? h('div', { class: 'tn-table-wrap' },
      h('table', { class: 'tn-table' },
        h('thead', null, h('tr', null,
          h('th', { scope: 'col', text: 'Player' }),
          h('th', { scope: 'col', text: 'Registered' }),
          h('th', { scope: 'col', class: 'tn-actions' }, h('span', { class: 'visually-hidden', text: 'Actions' })))),
        h('tbody', null, list.map(entry => {
          const btn = h('button', { type: 'button', class: 'btn btn-sm btn-outline-danger', text: 'Remove' });
          btn.addEventListener('click', () => removePlayer(entry, btn));
          return h('tr', null,
            h('td', null, h('span', { class: 'tn-user' },
              h('span', { text: entry.displayName || entry.username }),
              entry.displayName && entry.displayName !== entry.username && h('small', { text: entry.username }))),
            h('td', { class: 'tn-muted', style: 'white-space: nowrap;', text: entry.registeredAt ? formatDate(entry.registeredAt) : '—' }),
            h('td', { class: 'tn-actions' }, btn));
        }))))
    : emptyState(state.tournament.status === 'draft'
      ? 'No players yet. Open the tournament and share the invite link.'
      : 'No players yet. Share the invite link to get registrations.');

  clear(el.players, sectionCard('players-title', 'Players', { flush: true, sub: String(list.length) }, body));
  updateIndivTabCounts();
}

async function removePlayer (entry, btn) {
  const who = entry.displayName || entry.username;
  const ok = await confirmDialog({
    title: `Remove ${who}?`,
    body: [
      h('p', { text: `${who} will be removed from the tournament and the standings and won't be able to play any remaining rounds.` }),
      h('p', { text: "They won't be able to register again with the invite link. Their past attempts stay on record." })
    ],
    confirmLabel: 'Remove player',
    danger: true
  });
  if (!ok) return;
  setBusy(btn, true, 'Removing…');
  try {
    await api(`${base}/entries/${encodeURIComponent(entry.username)}`, { method: 'DELETE' });
    state.entries = state.entries.filter(e => e.username !== entry.username);
    renderPlayers();
    renderHeader();
    renderAttempts();
  } catch (err) {
    setBusy(btn, false);
    await alertDialog('Could not remove the player', err.message);
  }
}

// ── Attempts ──────────────────────────────────────────────────────────────

function defaultRoundId () {
  const list = rounds();
  if (!list.length) return null;
  const now = serverNow();
  const open = list.find(r => windowState(r, now) === 'open');
  if (open) return open.id;
  const past = list.filter(r => windowState(r, now) === 'closed');
  if (past.length) return past[past.length - 1].id;
  return list[0].id;
}

function selectRound (id) {
  if (state.selectedRoundId !== id) {
    state.selectedRoundId = id;
    state.attempts = null;
    state.attemptsError = null;
    state.openAttempts.clear();
  }
  renderAttempts();
  loadAttempts();
}

function isLive (round) {
  if (!round) return false;
  if (windowState(round) === 'open') return true;
  return (state.attempts || []).some(a => a.status === 'in-progress');
}

async function loadAttempts () {
  const roundId = state.selectedRoundId;
  if (!roundId) return;
  const request = ++attemptsRequest;
  try {
    const res = await api(`${base}/rounds/${encodeURIComponent(roundId)}/attempts`);
    if (request !== attemptsRequest || roundId !== state.selectedRoundId) return;
    state.attempts = Array.isArray(res.attempts) ? res.attempts : [];
    state.attemptsError = null;
    state.attemptsLoadedAt = new Date();
  } catch (err) {
    if (request !== attemptsRequest) return;
    state.attemptsError = err.message;
  }
  renderAttempts();
}

function scheduleAttemptsRefresh () {
  clearInterval(attemptsTimer);
  attemptsTimer = setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    if (isLive(roundById(state.selectedRoundId))) loadAttempts();
  }, 10 * 1000);
}

const RESULT_LABELS = {
  correct: 'Correct',
  incorrect: 'Incorrect',
  'no-buzz': 'No buzz',
  forfeited: 'Forfeited'
};

function resultPill (result) {
  if (!result) return h('span', { class: 'tn-pill', text: 'Unresolved' });
  return h('span', { class: 'tn-pill', dataset: { status: result }, text: RESULT_LABELS[result] || result });
}

const VIOLATION_LABELS = {
  hidden: 'Left the tab',
  blur: 'Switched window',
  'fullscreen-exit': 'Exited fullscreen',
  copy: 'Copy attempt',
  print: 'Print attempt',
  devtools: 'Developer tools',
  other: 'Other'
};

function renderAttempts () {
  if (!el.attempts) return;
  const list = rounds();
  if (!list.length) {
    clear(el.attempts, sectionCard('attempts-title', 'Results & violations', { flush: true },
      emptyState('Results appear here once you have rounds and players start them.')));
    return;
  }
  if (!state.selectedRoundId || !roundById(state.selectedRoundId)) {
    state.selectedRoundId = defaultRoundId();
    state.attempts = null;
    loadAttempts();
  }
  const round = roundById(state.selectedRoundId);

  const tabs = h('div', { class: 'tn-round-tabs', role: 'group', 'aria-label': 'Choose a round' },
    list.map(r => {
      const btn = h('button', {
        type: 'button',
        class: 'btn btn-sm btn-outline-secondary',
        'aria-pressed': String(r.id === state.selectedRoundId),
        text: r.name || 'Round'
      });
      btn.addEventListener('click', () => selectRound(r.id));
      return btn;
    }));

  const refreshBtn = h('button', { type: 'button', class: 'btn btn-sm btn-outline-secondary', text: 'Refresh' });
  refreshBtn.addEventListener('click', () => loadAttempts());

  const { start, end } = roundWindow(round);
  const live = isLive(round);
  const statusLine = h('div', { style: 'display: flex; justify-content: space-between; align-items: center; gap: 0.6rem; flex-wrap: wrap;' },
    h('span', { class: 'tn-live-dot' },
      live && h('span', { class: 'tn-pill', dataset: { status: 'live' }, text: 'Live' }),
      live ? 'Refreshing every 10 seconds.' : `Window ${formatDateTime(start)} to ${formatTime(end)}.`,
      state.attemptsLoadedAt && ` Updated ${formatTime(state.attemptsLoadedAt)}.`),
    refreshBtn);

  let body;
  if (state.attemptsError) {
    body = h('div', { class: 'tn-card-body' });
    renderLoadError(body, {
      title: 'Could not load attempts',
      message: state.attemptsError,
      onRetry: loadAttempts
    });
  } else if (!state.attempts) {
    body = h('div', { class: 'tn-card-body' });
    body.innerHTML = skeletonMarkup('rows', 4);
  } else {
    body = renderAttemptList(round);
  }

  clear(el.attempts, sectionCard('attempts-title', 'Results & violations', { flush: true },
    h('div', { class: 'tn-card-body', style: 'display: flex; flex-direction: column; gap: 0.7rem; border-bottom: 1px solid var(--border-soft);' }, tabs, statusLine),
    body));
}

function renderAttemptList (round) {
  const attempts = state.attempts.slice();
  const byUser = new Map(attempts.map(a => [a.username, a]));
  // Registered players who haven't started show up too, so a missing player is obvious.
  const notStarted = activeEntries().filter(e => !byUser.has(e.username));
  attempts.sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || String(a.username).localeCompare(String(b.username)));

  if (!attempts.length && !notStarted.length) {
    return emptyState('No players registered yet.');
  }

  const windowClosed = windowState(round) === 'closed';
  const rows = attempts.map(a => renderAttempt(round, a));
  for (const e of notStarted) {
    rows.push(h('div', { class: 'tn-attempt' },
      h('div', { style: 'display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 1rem; align-items: center; padding: 0.75rem 1.3rem;' },
        h('span', { class: 'tn-user' },
          h('span', { text: e.displayName || e.username }),
          e.displayName && e.displayName !== e.username && h('small', { text: e.username })),
        h('span', { class: 'tn-pill', dataset: { status: windowClosed ? 'missed' : 'draft' }, text: windowClosed ? 'Did not play' : 'Not started' }))));
  }
  return h('div', null, rows);
}

// The server sends violationCount/violationLimit on each attempt; fall back to
// computing them (violations marked counted: false don't count).
function violationLimit (attempt) {
  if (Number.isFinite(attempt.violationLimit)) return attempt.violationLimit;
  return settings().maxViolations + (Number(attempt.extraViolationsAllowed) || 0);
}

function violationCount (attempt) {
  if (Number.isFinite(attempt.violationCount)) return attempt.violationCount;
  return (attempt.violations || []).filter(v => v.counted !== false).length;
}

function renderAttempt (round, attempt) {
  const violations = Array.isArray(attempt.violations) ? attempt.violations : [];
  const questions = Array.isArray(attempt.questions) ? attempt.questions : [];
  const name = displayNameFor(attempt.username);
  const details = h('details', { class: 'tn-attempt', open: state.openAttempts.has(attempt.username) });
  details.addEventListener('toggle', () => {
    if (details.open) state.openAttempts.add(attempt.username);
    else state.openAttempts.delete(attempt.username);
  });

  const summary = h('summary', null,
    h('span', { class: 'tn-user' },
      h('span', { text: name }),
      name !== attempt.username && h('small', { text: attempt.username })),
    h('span', { class: 'tn-pill', dataset: { status: attempt.status }, text: attempt.status === 'in-progress' ? 'In progress' : attempt.status === 'finished' ? 'Finished' : attempt.status === 'disqualified' ? 'Disqualified' : String(attempt.status || '—') }),
    h('span', { class: 'tn-muted', style: `font-size: 0.78rem; white-space: nowrap;${violationCount(attempt) ? ' color: var(--power);' : ''}`, text: `${violationCount(attempt)}/${violationLimit(attempt)} violations` }),
    h('span', { class: 'tn-score', style: 'font-size: 0.95rem;', text: `${attempt.score ?? 0} pts` }));

  const actions = h('div', { class: 'tn-attempt-actions' });
  const resetBtn = h('button', { type: 'button', class: 'btn btn-sm btn-outline-danger', text: 'Reset attempt' });
  resetBtn.addEventListener('click', () => resetAttempt(round, attempt, name));
  actions.append(resetBtn);
  if (attempt.status === 'disqualified' || attempt.status === 'in-progress') {
    const reinstateBtn = h('button', {
      type: 'button',
      class: 'btn btn-sm btn-outline-primary',
      text: attempt.status === 'disqualified' ? 'Reinstate' : 'Allow more violations'
    });
    reinstateBtn.addEventListener('click', () => reinstateAttempt(round, attempt, name));
    actions.append(reinstateBtn);
  }

  const timing = h('div', { class: 'tn-hint', style: 'margin: 0;' },
    attempt.startedAt ? `Started ${formatDateTime(attempt.startedAt)}` : 'Not started',
    attempt.finishedAt ? ` · ended ${formatTime(attempt.finishedAt)}` : '',
    Number(attempt.extraViolationsAllowed) ? ` · ${plural(Number(attempt.extraViolationsAllowed), 'extra violation')} allowed` : '',
    attempt.status === 'in-progress' && Number.isInteger(attempt.currentIndex) ? ` · on question ${attempt.currentIndex + 1}` : '',
    attempt.status === 'in-progress' && attempt.live ? (attempt.live.connected ? ' · connected now' : ' · disconnected (clock still running)') : '');

  details.append(summary, h('div', { class: 'tn-attempt-body' },
    h('div', { style: 'display: flex; justify-content: space-between; gap: 0.6rem; flex-wrap: wrap; align-items: center;' }, timing, actions),
    renderQuestions(round, attempt, questions, name),
    renderViolations(violations)));
  return details;
}

function renderQuestions (round, attempt, questions, name) {
  if (!questions.some(Boolean)) {
    return h('div', null, h('h3', { text: 'Questions' }), h('p', { class: 'tn-hint', style: 'margin: 0;', text: 'No questions started yet.' }));
  }
  const rows = [];
  questions.forEach((q, qi) => {
    if (!q) return; // not reached yet
    rows.push(h('tr', null,
      h('td', { class: 'num', style: 'text-align: left;', text: String(q.number ?? qi + 1) }),
      h('td', null, resultPill(q.result)),
      h('td', null, h('span', { class: 'tn-given', text: q.givenAnswer || '' })),
      h('td', { class: 'num tn-muted', text: Number.isInteger(q.buzzWordIndex) ? `word ${q.buzzWordIndex + 1}` : '—' }),
      h('td', { class: 'num', text: String(q.points ?? 0) }),
      h('td', { class: 'tn-actions' }, regradeButtons(round, attempt, qi, null, q, name))));
    (Array.isArray(q.boni) ? q.boni : []).forEach((b, bi) => {
      rows.push(h('tr', { class: 'tn-bonus-row' },
        h('td', { text: `B${bi + 1}` }),
        h('td', null, resultPill(b.result)),
        h('td', null, h('span', { class: 'tn-given', text: b.givenAnswer || '' })),
        h('td', { class: 'num tn-muted', text: '' }),
        h('td', { class: 'num', text: String(b.points ?? 0) }),
        h('td', { class: 'tn-actions' }, regradeButtons(round, attempt, qi, bi, b, name))));
    });
  });
  return h('div', null,
    h('h3', { text: 'Questions' }),
    h('div', { class: 'tn-table-wrap' },
      h('table', { class: 'tn-table' },
        h('thead', null, h('tr', null,
          h('th', { scope: 'col', text: '#' }),
          h('th', { scope: 'col', text: 'Result' }),
          h('th', { scope: 'col', text: 'Answer given' }),
          h('th', { scope: 'col', class: 'num', text: 'Buzz' }),
          h('th', { scope: 'col', class: 'num', text: 'Pts' }),
          h('th', { scope: 'col', class: 'tn-actions', text: 'Regrade' }))),
        h('tbody', null, rows))));
}

function regradeButtons (round, attempt, questionIndex, bonusIndex, item, name) {
  if (!item.result) return null;
  const target = item.result === 'correct' ? 'incorrect' : 'correct';
  const btn = h('button', {
    type: 'button',
    class: `btn btn-sm ${target === 'correct' ? 'btn-outline-primary' : 'btn-outline-secondary'}`,
    text: target === 'correct' ? 'Mark correct' : 'Mark incorrect'
  });
  btn.addEventListener('click', () => regrade(round, attempt, questionIndex, bonusIndex, item, target, name));
  return btn;
}

function violationsTable (violations) {
  return h('div', { class: 'tn-table-wrap' },
    h('table', { class: 'tn-table' },
      h('thead', null, h('tr', null,
        h('th', { scope: 'col', text: 'Time' }),
        h('th', { scope: 'col', text: 'Type' }),
        h('th', { scope: 'col', class: 'num', text: 'Question' }),
        h('th', { scope: 'col', text: 'Detail' }))),
      h('tbody', null, violations.map(v => h('tr', null,
        h('td', { style: 'white-space: nowrap;', text: v.at ? formatTime(v.at) : '—' }),
        h('td', { text: VIOLATION_LABELS[v.type] || v.type || '—' }),
        h('td', { class: 'num', text: v.questionNumber ? String(v.questionNumber) : '—' }),
        h('td', { class: 'tn-muted', text: [v.detail, v.counted === false ? 'not counted' : ''].filter(Boolean).join(' · ') }))))));
}

function renderViolations (violations) {
  return h('div', null,
    h('h3', { text: `Violations (${violations.length})` }),
    violations.length ? violationsTable(violations) : h('p', { class: 'tn-hint', style: 'margin: 0;', text: 'None recorded.' }));
}

function attemptUrl (round, username, action) {
  return `${base}/rounds/${encodeURIComponent(round.id)}/attempts/${encodeURIComponent(username)}/${action}`;
}

async function resetAttempt (round, attempt, name) {
  const windowOpen = windowState(round) !== 'closed';
  const { end } = roundWindow(round);
  const ok = await confirmDialog({
    title: `Reset ${name}'s attempt?`,
    body: [
      h('p', { text: `This permanently deletes ${name}'s attempt at ${round.name || 'this round'}: score, typed answers and violation log. If they are playing right now, their session is ended immediately.` }),
      h('p', { text: 'They can then start the round again from the first question, hearing questions they may already have seen. Use this only for extenuating circumstances such as a technical failure.' }),
      windowOpen
        ? h('p', { text: `The join window is open until ${formatTime(end)}; they must begin again before then.` })
        : h('p', { class: 'text-danger', text: "This round's join window has closed, so they won't be able to begin again unless you move the round's start time." })
    ],
    confirmLabel: 'Reset attempt',
    danger: true
  });
  if (!ok) return;
  try {
    await api(attemptUrl(round, attempt.username, 'reset'), { method: 'POST', body: {} });
    state.openAttempts.delete(attempt.username);
    await loadAttempts();
  } catch (err) {
    await alertDialog('Could not reset the attempt', err.message);
  }
}

async function reinstateAttempt (round, attempt, name) {
  const dq = attempt.status === 'disqualified';
  const value = await confirmDialog({
    title: dq ? `Reinstate ${name}?` : `Allow ${name} more violations?`,
    body: [
      dq
        ? h('p', { text: `This lifts the disqualification and sets the attempt back to in progress. ${name} can reopen the round from the lobby and carry on from the next question; questions already forfeited stay forfeited.` })
        : h('p', { text: `This raises ${name}'s violation limit for this round so further violations don't disqualify them as soon. Existing violations stay on the record.` }),
      h('p', { text: `Their current limit is ${violationLimit(attempt)} (${violationCount(attempt)} used).` })
    ],
    confirmLabel: dq ? 'Reinstate' : 'Allow',
    input: { label: 'Extra violations to allow', type: 'number', value: 1, min: 1, max: 20, hint: 'Added on top of the tournament limit for this attempt only.' }
  });
  if (value === null || value === false) return;
  const extraViolations = Number(value);
  if (!Number.isInteger(extraViolations) || extraViolations < 1) {
    await alertDialog('Not reinstated', 'Extra violations must be a whole number of at least 1.');
    return;
  }
  try {
    await api(attemptUrl(round, attempt.username, 'reinstate'), { method: 'POST', body: { extraViolations } });
    await loadAttempts();
  } catch (err) {
    await alertDialog('Could not reinstate', err.message);
  }
}

async function regrade (round, attempt, questionIndex, bonusIndex, item, result, name) {
  const q = attempt.questions[questionIndex];
  const label = bonusIndex === null
    ? `tossup ${q.number ?? questionIndex + 1}`
    : `bonus ${bonusIndex + 1} of tossup ${q.number ?? questionIndex + 1}`;
  const given = item.givenAnswer ? `“${item.givenAnswer}”` : 'no answer';
  const body = [
    h('p', null, `${name} gave `, h('b', { text: given }), ` on ${label}, currently graded ${RESULT_LABELS[item.result] || item.result}.`),
    h('p', { text: `Marking it ${result} overrides the automatic grade and recalculates ${name}'s score for this round.` })
  ];
  if (bonusIndex === null && result === 'correct' && !(q.boni && q.boni.length)) {
    body.push(h('p', { class: 'tn-hint', text: 'Bonuses for this tossup were never read to the player, so they stay unscored.' }));
  }
  if (bonusIndex === null && result === 'incorrect' && q.boni && q.boni.length) {
    body.push(h('p', { class: 'tn-hint', text: 'The player heard bonuses on this tossup; how their bonus points are treated is decided by the server when it recalculates.' }));
  }
  const ok = await confirmDialog({
    title: `Mark ${label} ${result}?`,
    body,
    confirmLabel: result === 'correct' ? 'Mark correct' : 'Mark incorrect'
  });
  if (!ok) return;
  const payload = { questionIndex, result };
  if (bonusIndex !== null) payload.bonusIndex = bonusIndex;
  try {
    const res = await api(attemptUrl(round, attempt.username, 'regrade'), { method: 'POST', body: payload });
    if (res.attempt && state.attempts) {
      state.attempts = state.attempts.map(a => a.username === attempt.username ? res.attempt : a);
      renderAttempts();
    } else {
      await loadAttempts();
    }
  } catch (err) {
    await alertDialog('Could not regrade', err.message);
  }
}

// ── Organizer ─────────────────────────────────────────────────────────────
// Hand the tournament to another organizer: someone with the tournament
// organizer role, or an admin. The previous organizer loses access unless
// they are an admin.

function renderOrganizer (message = null) {
  const t = state.tournament;
  const actingAsAdmin = state.role === 'admin';
  const input = h('input', {
    class: 'form-control',
    id: 'o-to',
    type: 'text',
    maxlength: 100,
    autocomplete: 'off',
    spellcheck: 'false',
    placeholder: 'Username or email address'
  });
  const errorBox = h('div');
  const btn = h('button', { type: 'submit', class: 'btn btn-outline-primary', text: 'Hand over' });

  const form = h('form', { class: 'tn-form', novalidate: true },
    h('p', { class: 'tn-hint', style: 'margin: 0;' },
      'Organized by ', h('b', { text: t.organizer || '—' }),
      '. Only the organizer and site admins can manage this tournament.'),
    h('div', null,
      h('label', { class: 'form-label', for: 'o-to', text: 'Hand it to' }),
      input,
      h('div', {
        class: 'tn-hint',
        text: 'They need to be a tournament organizer or a site admin. Rounds keep the sets they already use, and the schedule, teams, players and results stay as they are.'
      })),
    errorBox,
    h('div', { class: 'tn-form-actions' }, btn));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const to = input.value.trim();
    if (!to) {
      flash(errorBox, 'danger', "Enter the new organizer's username or email address.");
      input.focus();
      return;
    }
    const ok = await confirmDialog({
      title: `Hand this tournament to ${to}?`,
      body: [
        h('p', { text: `${to} becomes its organizer and can manage it from now on.` }),
        h('p', {
          text: actingAsAdmin
            ? `${t.organizer || 'The current organizer'} will no longer be able to manage it unless they are a site admin. As a site admin you keep access.`
            : 'You will no longer be able to manage it. Only the new organizer or a site admin can hand it back.'
        })
      ],
      confirmLabel: 'Hand over'
    });
    if (!ok) return;
    flash(errorBox, null);
    setBusy(btn, true, 'Handing over…');
    try {
      const res = await api(`${base}/organizer`, { method: 'POST', body: { to } });
      if (!STAFF_ROLES.includes(res.role)) {
        // We were the organizer and aren't an admin: this page is no longer
        // ours. Not its lobby either, which a draft hides from non-staff.
        window.location.href = '/tournaments';
        return;
      }
      state.tournament = res.tournament;
      state.role = res.role;
      renderHeader();
      renderNotice();
      renderOrganizer(`${res.tournament.organizer} now organizes this tournament.`);
    } catch (err) {
      flash(errorBox, 'danger', err.message);
      setBusy(btn, false);
    }
  });

  clear(el.organizer, sectionCard('organizer-title', 'Organizer', {}, form));
  if (message) flash(errorBox, 'success', message);
}

// ── Danger zone ───────────────────────────────────────────────────────────

function renderDanger () {
  const t = state.tournament;
  const btn = h('button', { type: 'button', class: 'btn btn-outline-danger', text: 'Delete tournament' });
  btn.addEventListener('click', async () => {
    const phrase = (t.name || '').trim() || 'delete';
    const ok = await confirmDialog({
      title: 'Delete this tournament?',
      body: [
        h('p', {
          text: isTeam()
            ? 'This permanently deletes the tournament, its schedule, every team and roster entry, and every room, including scores, answers, challenges and violation logs. Rooms playing now are closed and everyone loses access immediately.'
            : 'This permanently deletes the tournament, its schedule, every registration and every attempt, including scores, answers and violation logs. Players lose access immediately.'
        }),
        h('p', { text: "It can't be undone. If you just want to stop play, set the status to Closed instead." })
      ],
      confirmLabel: 'Delete permanently',
      danger: true,
      typed: phrase
    });
    if (!ok) return;
    setBusy(btn, true, 'Deleting…');
    try {
      await api(base, { method: 'DELETE' });
      window.location.href = '/tournaments';
    } catch (err) {
      setBusy(btn, false);
      await alertDialog('Could not delete the tournament', err.message);
    }
  });

  clear(el.danger, sectionCard('danger-title', 'Danger zone', { extraClass: 'tn-danger' },
    h('p', { class: 'tn-hint', style: 'margin: 0 0 0.8rem;', text: 'Deleting removes the tournament and all of its results for everyone.' }),
    btn));
}

// ── Load ──────────────────────────────────────────────────────────────────

async function fetchTournament () {
  const started = Date.now();
  const res = await api(base);
  syncClock(res.serverTime, started);
  return res;
}

// Background refresh of the schedule and player list. Forms are left alone so
// unsaved edits aren't overwritten.
async function refreshTournament () {
  if (document.visibilityState !== 'visible') return;
  try {
    const res = await fetchTournament();
    if (!STAFF_ROLES.includes(res.role)) return;
    state.tournament = res.tournament;
    state.entries = Array.isArray(res.entries) ? res.entries : [];
    if (isTeam()) {
      renderHeader();
      renderRounds();
      // Picks up live-sync sign-ups and people who have just signed in.
      teams.load({ quiet: true });
      return;
    }
    renderHeader();
    renderRounds();
    renderPlayers();
    if (!roundById(state.selectedRoundId)) renderAttempts();
  } catch (_e) {
    // Keep showing the last good data.
  }
}

function renderManageSkeleton () {
  root.innerHTML = `
    <div class="tn-skeleton-shell" role="status" aria-label="Loading tournament management">
      <div class="m-skeleton-card">
        <span class="m-skeleton m-skeleton--pill" style="width:110px"></span>
        <span class="m-skeleton m-skeleton--title" style="width:46%"></span>
        <span class="m-skeleton m-skeleton--line" style="width:62%"></span>
      </div>
      ${skeletonMarkup('stats', 3)}
      ${skeletonMarkup('rows', 4)}
    </div>
  `;
}

async function init () {
  if (!tournamentId) {
    clear(root, errorPanel({ status: 404, message: 'No tournament was specified in the address.' }));
    return;
  }
  renderManageSkeleton();
  let res;
  try {
    res = await fetchTournament();
  } catch (err) {
    if (err.status === 403 || err.status === 404) {
      clear(root, errorPanel(err));
      return;
    }
    renderLoadError(root, {
      title: 'Could not load tournament dashboard',
      message: err?.message || 'Check your connection and try again.',
      onRetry: init
    });
    return;
  }
  if (!STAFF_ROLES.includes(res.role)) {
    clear(root, errorPanel(
      { status: 403, message: 'Only the organizer of this tournament or a site admin can manage it.' },
      { backHref: `/tournaments/${encodeURIComponent(tournamentId)}`, backLabel: 'Go to the tournament lobby' }));
    return;
  }
  state.tournament = res.tournament;
  state.role = res.role;
  state.entries = Array.isArray(res.entries) ? res.entries : [];
  state.selectedRoundId = defaultRoundId();
  renderShell();
  if (isTeam()) {
    rooms.start();
    teams.load();
    window.addEventListener('popstate', () => {
      const tab = window.location.hash.slice(1);
      if (TABS.some(t => t.id === tab)) showTab(tab, { replace: true });
    });
    setInterval(refreshTournament, 30 * 1000);
    setInterval(() => {
      if (document.visibilityState === 'visible') renderRounds();
    }, 60 * 1000);
    return;
  }
  loadAttempts();
  scheduleAttemptsRefresh();
  window.addEventListener('popstate', () => {
    const tab = window.location.hash.slice(1);
    if (INDIV_TABS.some(t => t.id === tab)) showIndivTab(tab, { replace: true });
  });
  setInterval(refreshTournament, 30 * 1000);
  // Re-render the rounds table each minute so "Window open" / "Ended" stay current.
  setInterval(() => {
    if (document.visibilityState === 'visible') renderRounds();
  }, 60 * 1000);
}

init();
