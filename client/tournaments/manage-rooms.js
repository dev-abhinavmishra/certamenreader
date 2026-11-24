// Team tournaments, organizer console: rooms per round, live match control,
// the challenges queue, violations and team standings. Mounted by manage.js
// when tournament.format === 'team'.
//
// Challenge reasons, typed answers, question text and names are untrusted:
// everything goes into the page through h() / textContent.

import {
  api, h, clear, flash, setBusy, confirmDialog, alertDialog, formModal,
  formatTime, formatDateTime, formatCountdown, plural, emptyState, spinner, serverNow, windowState, roundWindow
} from './shared.js';
import { teamPlayers } from './manage-teams.js';

const enc = encodeURIComponent;
const TABLES = ['A', 'B', 'C'];
const SEATS = 4;
const MAX_TEAMS_PER_ROOM = 3;
const ROOM_OPENS_MS = 30 * 60 * 1000;

const PHASE_LABELS = {
  lobby: 'In the lobby',
  reading: 'Reading tossup',
  'buzz-window': 'Buzz window',
  answering: 'Answering',
  'bonus-reading': 'Reading bonus',
  'bonus-answering': 'Bonus answer',
  between: 'Between questions',
  'challenge-window': 'Challenge window',
  'challenge-review': 'Challenge review',
  paused: 'Paused',
  finished: 'Finished'
};
const STATUS_LABELS = { scheduled: 'Scheduled', live: 'Live', finished: 'Finished' };
const STATUS_PILL = { scheduled: 'draft', live: 'live', finished: 'finished' };
const VIOLATION_LABELS = {
  hidden: 'Left the tab',
  blur: 'Switched window',
  'fullscreen-exit': 'Exited fullscreen',
  copy: 'Copy attempt',
  print: 'Print attempt',
  devtools: 'Developer tools',
  other: 'Other'
};
const CHALLENGE_PILL = { pending: 'missed', accepted: 'correct', rejected: 'incorrect' };
const CHALLENGE_LABEL = { pending: 'Pending', accepted: 'Accepted', rejected: 'Rejected' };
const ROLE_LABEL = { player: 'player', coach: 'coach', substitute: 'substitute', staff: 'staff' };

const isChallengePhase = p => p === 'challenge-window' || p === 'challenge-review';

function signed (n) {
  return n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : '0';
}

// 7 → [3, 2, 2]; same rule the server uses, shown as a preview only.
export function roomSizes (n) {
  if (n <= 0) return [];
  const rooms = Math.ceil(n / MAX_TEAMS_PER_ROOM);
  const small = Math.floor(n / rooms);
  const extra = n % rooms;
  return Array.from({ length: rooms }, (_, i) => small + (i < extra ? 1 : 0));
}

// Re-use DOM nodes whose data hasn't changed, and never replace a node the
// organizer is typing in. Items: { key, sig, render }.
function reconcile (container, items) {
  const existing = new Map();
  for (const child of Array.from(container.children)) {
    if (child.dataset.key) existing.set(child.dataset.key, child);
    else child.remove();
  }
  const active = document.activeElement;
  const nodes = items.map(item => {
    const old = existing.get(item.key);
    if (old && (old.dataset.sig === item.sig || (active && old.contains(active)))) return old;
    const node = item.render();
    node.dataset.key = item.key;
    node.dataset.sig = item.sig;
    return node;
  });
  nodes.forEach((node, i) => {
    if (container.children[i] !== node) container.insertBefore(node, container.children[i] || null);
  });
  while (container.children.length > nodes.length) container.lastElementChild.remove();
}

export function mountRooms (ctx) {
  const { base } = ctx;
  const st = {
    roundId: null,
    allMatches: null,
    matches: null,
    error: null,
    full: new Map(), // matchId → full match from match-control
    fullError: new Map(),
    live: new Map(), // matchId → live summary from match-control
    chDetails: new Map(), // challengeId → { question, bonus, responses }
    chError: new Map(), // matchId → message
    drafts: new Map(), // challengeId → { decision, note, adj: { teamId: n } }
    phaseSeen: new Map(), // matchId → { phase, endsAt, exact }
    openDetails: new Set(),
    showRuled: false,
    standings: null,
    standingsError: null,
    loadedAt: null,
    lastLoad: 0,
    loading: false,
    req: 0
  };

  const el = {
    banner: h('div', { class: 'mt-banner-slot', 'aria-live': 'polite' }),
    rooms: h('div'),
    challenges: h('div'),
    standings: h('div')
  };
  const parts = {
    tabs: h('div', { class: 'tn-round-tabs', role: 'group', 'aria-label': 'Choose a round' }),
    info: h('div', { class: 'mt-round-info' }),
    tools: h('div', { class: 'mt-room-tools' }),
    grid: h('div', { class: 'mt-room-grid' }),
    updated: h('span', { class: 'tn-live-dot' }),
    chalSub: h('span', { class: 'tn-sub' }),
    chalList: h('div', { class: 'mt-chal-list' }),
    chalEmpty: h('div'),
    ruledToggle: h('button', { type: 'button', class: 'btn btn-sm btn-outline-secondary' })
  };
  parts.ruledToggle.addEventListener('click', () => {
    st.showRuled = !st.showRuled;
    renderChallenges();
  });

  // ── Helpers ──
  const settings = () => ctx.settings();
  const matchId = m => String(m._id);
  const liveOf = m => st.live.get(matchId(m)) || m.live || null;
  const phaseOf = m => liveOf(m)?.phase || (m.status === 'finished' ? 'finished' : null);

  function connectedList (m) {
    const c = liveOf(m)?.connected;
    return Array.isArray(c) ? c : [];
  }
  function connectedCount (m) {
    const c = liveOf(m)?.connected;
    return Array.isArray(c) ? c.length : (Number(c) || 0);
  }

  function teamName (m, teamId) {
    const t = (m.teams || []).find(x => String(x.teamId) === String(teamId));
    if (t?.name) return t.name;
    const known = (ctx.teams() || []).find(x => String(x._id) === String(teamId));
    return known?.name || 'Team';
  }
  function tableOf (m, teamId) {
    return (m.teams || []).find(x => String(x.teamId) === String(teamId))?.table || '';
  }
  function scoreOf (m, teamId) {
    const full = st.full.get(matchId(m));
    const fromFull = full?.scores?.[String(teamId)];
    if (Number.isFinite(fromFull)) return fromFull;
    const t = (m.teams || []).find(x => String(x.teamId) === String(teamId));
    return Number(t?.score) || 0;
  }

  function nameMap (m) {
    const map = new Map();
    for (const t of ctx.teams() || []) for (const mem of t.members || []) map.set(String(mem._id), mem.name);
    for (const t of m.teams || []) {
      for (const s of t.lineup?.seats || []) if (s && s.rosterId) map.set(String(s.rosterId), s.name);
      for (const b of t.bench || []) if (b && b.rosterId) map.set(String(b.rosterId), b.name);
    }
    return map;
  }

  function pendingOf (m) {
    return (st.full.get(matchId(m))?.challenges || []).filter(c => c.status === 'pending');
  }

  function roundMatches (roundId) {
    return (st.allMatches || []).filter(m => String(m.roundId) === String(roundId));
  }

  function defaultRoundId () {
    const list = ctx.rounds();
    if (!list.length) return null;
    const now = serverNow();
    const open = list.find(r => windowState(r, now) === 'open');
    if (open) return open.id;
    const live = list.find(r => roundMatches(r.id).some(m => m.status === 'live'));
    if (live) return live.id;
    const soon = list.find(r => windowState(r, now) === 'upcoming');
    const past = list.filter(r => windowState(r, now) === 'closed');
    const lastPast = past[past.length - 1];
    if (lastPast && (!soon || now - roundWindow(lastPast).end < 2 * 60 * 60 * 1000)) return lastPast.id;
    return (soon || list[list.length - 1]).id;
  }

  function trackPhases () {
    const now = serverNow();
    const s = settings();
    const seen = new Set();
    for (const m of st.matches || []) {
      const id = matchId(m);
      const live = liveOf(m);
      const phase = live?.phase;
      seen.add(id);
      if (!phase) { st.phaseSeen.delete(id); continue; }
      let exactEnd = null;
      if (Number.isFinite(live.secondsLeft)) exactEnd = now + live.secondsLeft * 1000;
      else if (live.phaseEndsAt && Number.isFinite(new Date(live.phaseEndsAt).getTime())) exactEnd = new Date(live.phaseEndsAt).getTime();
      const prev = st.phaseSeen.get(id);
      if (prev && prev.phase === phase) {
        if (exactEnd) Object.assign(prev, { endsAt: exactEnd, exact: true });
        continue;
      }
      const seconds = phase === 'challenge-window' ? s.challengeSeconds : phase === 'challenge-review' ? s.challengeReviewSeconds : null;
      st.phaseSeen.set(id, {
        phase,
        endsAt: exactEnd || (seconds ? now + seconds * 1000 : null),
        // Seen changing between two refreshes → the estimate is close. Seen
        // already in this phase on the first look → it's an upper bound.
        exact: Boolean(exactEnd),
        upperBound: !exactEnd && !prev
      });
    }
    for (const id of st.phaseSeen.keys()) if (!seen.has(id)) st.phaseSeen.delete(id);
  }

  function countdown (m) {
    const seen = st.phaseSeen.get(matchId(m));
    if (!seen || !seen.endsAt || !isChallengePhase(seen.phase)) return null;
    return h('span', {
      class: 'mt-countdown',
      dataset: { endsAt: String(seen.endsAt), prefix: seen.exact ? '' : seen.upperBound ? 'up to ' : '≈ ' },
      text: `${seen.exact ? '' : seen.upperBound ? 'up to ' : '≈ '}${formatCountdown(seen.endsAt - serverNow())}`
    });
  }

  // ── Loading ──
  async function load () {
    st.lastLoad = Date.now();
    const roundId = st.roundId;
    const req = ++st.req;
    st.loading = true;
    try {
      const res = await api(`${base}/matches`);
      if (req !== st.req) return;
      st.allMatches = Array.isArray(res.matches) ? res.matches : [];
      if (!st.roundId || !ctx.roundById(st.roundId)) st.roundId = defaultRoundId();
      const mine = roundMatches(st.roundId || roundId).sort((a, b) => a.room - b.room);

      // Full matches (challenges, violations, adjustments) for rooms that have
      // started or have people in the lobby.
      const needFull = mine.filter(m => m.status !== 'scheduled' || m.live);
      const fulls = await Promise.all(needFull.map(m =>
        api(`${base}/match-control/${enc(matchId(m))}`).catch(err => ({ error: err.message }))));
      if (req !== st.req) return;
      st.full = new Map();
      st.live = new Map();
      st.fullError = new Map();
      needFull.forEach((m, i) => {
        const r = fulls[i];
        if (r && r.match) {
          st.full.set(matchId(m), r.match);
          st.live.set(matchId(m), r.live || null);
        } else {
          st.fullError.set(matchId(m), r?.error || 'Could not load this room.');
        }
      });

      // Question text, answerlines and responses for challenges we haven't
      // fetched yet (they don't change once filed).
      const needCh = needFull.filter(m => (st.full.get(matchId(m))?.challenges || []).some(c => !st.chDetails.has(c.id)));
      const details = await Promise.all(needCh.map(m =>
        api(`${base}/match-control/${enc(matchId(m))}/challenges`).catch(err => ({ error: err.message }))));
      if (req !== st.req) return;
      needCh.forEach((m, i) => {
        const r = details[i];
        if (r && Array.isArray(r.challenges)) {
          st.chError.delete(matchId(m));
          for (const c of r.challenges) st.chDetails.set(c.id, { question: c.question || null, bonus: c.bonus || null, responses: Array.isArray(c.responses) ? c.responses : [] });
        } else {
          st.chError.set(matchId(m), r?.error || 'Could not load the question.');
        }
      });

      st.matches = mine;
      st.error = null;
      st.loadedAt = new Date();
      trackPhases();
    } catch (err) {
      if (req !== st.req) return;
      st.error = err.message;
    } finally {
      if (req === st.req) st.loading = false;
    }
    renderAll();
    loadStandings();
  }

  async function loadStandings () {
    try {
      st.standings = await api(`${base}/standings`);
      st.standingsError = null;
    } catch (err) {
      st.standingsError = err.message;
    }
    renderStandings();
  }

  function desiredInterval () {
    if (!st.matches) return null;
    if (st.matches.some(m => isChallengePhase(phaseOf(m)))) return 4000;
    if (st.matches.some(m => m.status === 'live')) return 8000;
    if (st.matches.some(m => m.live)) return 8000;
    const round = ctx.roundById(st.roundId);
    if (round && st.matches.some(m => m.status === 'scheduled')) {
      const { start, end } = roundWindow(round);
      const now = serverNow();
      if (now >= start - ROOM_OPENS_MS && now <= end + 60 * 60 * 1000) return 15000;
    }
    return null;
  }

  function tick () {
    for (const node of document.querySelectorAll('.mt-countdown[data-ends-at]')) {
      node.textContent = `${node.dataset.prefix || ''}${formatCountdown(Number(node.dataset.endsAt) - serverNow())}`;
    }
    if (document.visibilityState !== 'visible' || st.loading) return;
    const every = desiredInterval();
    if (every && Date.now() - st.lastLoad >= every) load();
  }

  // ── Render ──
  function renderAll () {
    renderTabs();
    renderInfo();
    renderTools();
    renderGrid();
    renderChallenges();
    renderBanner();
  }

  function render () {
    const refreshBtn = h('button', { type: 'button', class: 'btn btn-sm btn-outline-secondary', text: 'Refresh' });
    refreshBtn.addEventListener('click', async () => {
      setBusy(refreshBtn, true, 'Loading…');
      await load();
      setBusy(refreshBtn, false);
    });
    clear(el.rooms, ctx.sectionCard('rooms-title', 'Rooms', { flush: true, actions: h('div', { class: 'mt-btn-row' }, parts.updated, refreshBtn) },
      h('div', { class: 'tn-card-body mt-rooms-top' }, parts.tabs, parts.info, parts.tools),
      parts.grid));
    clear(el.challenges, ctx.sectionCard('challenges-title', 'Challenges', { flush: true, sub: null, actions: h('div', { class: 'mt-btn-row' }, parts.chalSub, parts.ruledToggle), extraClass: 'mt-chal-card' },
      parts.chalEmpty,
      parts.chalList));
    el.challenges.id = 'mt-challenges';
    renderAll();
    renderStandings();
  }

  function renderTabs () {
    const list = ctx.rounds();
    if (!list.length) {
      clear(parts.tabs);
      return;
    }
    clear(parts.tabs, list.map(r => {
      const ms = roundMatches(r.id);
      const live = ms.some(m => m.status === 'live');
      const btn = h('button', {
        type: 'button',
        class: 'btn btn-sm btn-outline-secondary',
        'aria-pressed': String(r.id === st.roundId)
      }, live && h('span', { class: 'mt-live-dot', 'aria-hidden': 'true' }), r.name || 'Round',
      st.allMatches && h('small', { class: 'mt-tab-count', text: ms.length ? ` · ${plural(ms.length, 'room')}` : ' · no rooms' }),
      live && h('span', { class: 'visually-hidden', text: ' (live)' }));
      btn.addEventListener('click', () => selectRound(r.id));
      return btn;
    }));
  }

  function renderInfo () {
    const round = ctx.roundById(st.roundId);
    if (!ctx.rounds().length) {
      clear(parts.info, h('p', { class: 'mt-empty-line' }, 'No rounds yet. Add one under ',
        ctx.tabLink('setup', 'Setup'), ', then come back to set its rooms.'));
      return;
    }
    if (!round) { clear(parts.info); return; }
    const { start } = roundWindow(round);
    const w = windowState(round);
    const teams = ctx.teams() || [];
    const placed = new Set((st.matches || []).flatMap(m => (m.teams || []).map(t => String(t.teamId))));
    const unplaced = teams.filter(t => !placed.has(String(t._id)));
    clear(parts.info,
      h('span', null, h('b', { text: round.name || 'Round' }), ` · starts ${formatDateTime(start)}`),
      w === 'open' && h('span', { class: 'tn-pill', dataset: { status: 'live' }, text: 'Join window open' }),
      w === 'upcoming' && start - serverNow() <= ROOM_OPENS_MS && h('span', { class: 'tn-pill', dataset: { status: 'open' }, text: 'Rooms open' }),
      st.matches && h('span', { class: 'tn-muted', text: `${plural(st.matches.length, 'room')} · ${plural(placed.size, 'team')} placed` }),
      st.matches && st.matches.length > 0 && unplaced.length > 0 && h('span', { class: 'mt-flag', dataset: { level: 'warning' }, title: unplaced.map(t => t.name).join(', '), text: `${plural(unplaced.length, 'team')} not in a room` }));
  }

  function lockReason () {
    const started = (st.matches || []).filter(m => m.status !== 'scheduled');
    if (!started.length) return null;
    const names = started.map(m => `Room ${m.room}`).join(', ');
    return `${names} ${started.length === 1 ? 'has' : 'have'} started, so this round's rooms can't be rearranged. Lineups of rooms that haven't started can still be changed. To start over, reset the started rooms first.`;
  }

  function renderTools () {
    const round = ctx.roundById(st.roundId);
    if (!round || !st.matches) { clear(parts.tools); return; }
    const locked = lockReason();
    const autoBtn = h('button', { type: 'button', class: `btn btn-sm ${st.matches.length ? 'btn-outline-primary' : 'btn-primary'}`, text: 'Auto-assign rooms', disabled: Boolean(locked) });
    autoBtn.addEventListener('click', openAutoAssign);
    const editBtn = h('button', { type: 'button', class: 'btn btn-sm btn-outline-secondary', text: st.matches.length ? 'Edit rooms' : 'Set rooms by hand', disabled: Boolean(locked) });
    editBtn.addEventListener('click', openEditor);
    clear(parts.tools,
      h('div', { class: 'mt-btn-row' }, autoBtn, editBtn),
      locked && h('p', { class: 'tn-hint', style: 'margin: 0;', text: locked }));
  }

  function renderGrid () {
    const t = st.loadedAt ? `Updated ${formatTime(st.loadedAt)}` : '';
    const every = desiredInterval();
    clear(parts.updated, every ? h('span', { class: 'tn-pill', dataset: { status: 'live' }, text: 'Auto' }) : null, t);
    if (st.error && !st.matches) {
      parts.grid.replaceChildren(h('div', { class: 'tn-card-body' }, h('div', { class: 'alert alert-danger tn-flash', text: st.error })));
      return;
    }
    if (!ctx.rounds().length) {
      parts.grid.replaceChildren();
      return;
    }
    if (!st.matches) {
      parts.grid.replaceChildren(spinner('Loading rooms…'));
      return;
    }
    if (!st.matches.length) {
      const n = (ctx.teams() || []).length;
      parts.grid.replaceChildren(h('div', { class: 'empty-state' },
        n
          ? `No rooms for this round yet. Auto-assign puts your ${plural(n, 'team')} into rooms of up to three (${roomSizes(n).join(', ')}).`
          : h('span', null, 'No rooms yet. Add or import teams under ', ctx.tabLink('teams', 'Teams'), ' first, then assign them to rooms.')));
      return;
    }
    if (!parts.grid.querySelector('.mt-room')) parts.grid.replaceChildren();
    reconcile(parts.grid, st.matches.map(m => ({
      key: matchId(m),
      sig: roomSig(m),
      render: () => renderRoomCard(m)
    })));
  }

  function roomSig (m) {
    const id = matchId(m);
    return JSON.stringify([m, st.full.get(id) || null, st.live.get(id) || null, st.fullError.get(id) || null,
      st.phaseSeen.get(id)?.endsAt || null, [...st.openDetails].filter(k => k.startsWith(id)), (ctx.teams() || []).length]);
  }

  function detailsBlock (key, summaryText, content, { level } = {}) {
    const d = h('details', { class: 'mt-sub', open: st.openDetails.has(key) },
      h('summary', null, h('span', { text: summaryText }), level && h('span', { class: 'mt-flag', dataset: { level: level.kind }, text: level.text })),
      h('div', { class: 'mt-sub-body' }, content));
    d.addEventListener('toggle', () => {
      if (d.open) st.openDetails.add(key);
      else st.openDetails.delete(key);
    });
    return d;
  }

  function renderRoomCard (m) {
    const id = matchId(m);
    const full = st.full.get(id);
    const live = liveOf(m);
    const phase = phaseOf(m);
    const conn = connectedList(m);
    const connN = connectedCount(m);
    const pending = pendingOf(m);
    const dq = new Set((full?.disqualified || []).map(String));
    const names = nameMap(m);
    const round = ctx.roundById(m.roundId);
    const qn = live?.questionNumber;

    const head = h('header', { class: 'mt-room-head' },
      h('h3', { id: `room-${id}-title`, text: `Room ${m.room}` }),
      h('span', { class: 'tn-pill', dataset: { status: STATUS_PILL[m.status] || 'draft' }, text: STATUS_LABELS[m.status] || m.status }),
      live && phase && m.status !== 'finished' && h('span', { class: 'mt-phase', dataset: { phase } },
        PHASE_LABELS[phase] || phase,
        qn ? ` · Q${qn}${round?.questionCount ? '/' + round.questionCount : ''}` : ''),
      live && h('span', { class: 'mt-conn', text: `${connN} connected` }));

    let alertLine = null;
    if (isChallengePhase(phase) || pending.length) {
      alertLine = h('div', { class: 'mt-room-alert', dataset: { phase: phase || '' } },
        isChallengePhase(phase) && h('b', { text: phase === 'challenge-window' ? 'Challenge window open' : 'Waiting for rulings' }),
        isChallengePhase(phase) && countdown(m) && h('span', null, ' · ', countdown(m), ' left'),
        pending.length > 0 && h('span', null, isChallengePhase(phase) ? ' · ' : '', h('b', { text: plural(pending.length, 'challenge') }), ' pending'),
        pending.length > 0 && h('a', { href: '#mt-challenges', class: 'mt-jump', text: 'Rule' }));
    }

    const tables = h('div', { class: 'mt-tables' }, (m.teams || []).map(t => renderTableBlock(m, t, conn, dq, Boolean(live))));

    const actions = h('div', { class: 'mt-room-actions' });
    actions.append(h('a', { class: 'btn btn-sm btn-outline-primary', href: `/tournaments/${enc(ctx.tournamentId)}/room/${enc(id)}`, target: '_blank', rel: 'noopener', text: 'Watch' }));
    if (m.status === 'scheduled') actions.append(actionBtn('Force start', 'btn-outline-secondary', () => forceStart(m, connN)));
    if (m.status === 'live') {
      if (phase === 'paused') actions.append(actionBtn('Resume', 'btn-primary', () => simpleAction(m, 'resume', 'Could not resume')));
      else actions.append(actionBtn('Pause', 'btn-outline-secondary', () => pauseRoom(m)));
      if (phase === 'challenge-review') actions.append(actionBtn('Continue play', 'btn-primary', () => continueRoom(m)));
    }
    if (m.status !== 'scheduled') actions.append(actionBtn('Adjust score', 'btn-outline-secondary', () => openAdjust(m)));
    if (m.status !== 'scheduled' || live) actions.append(actionBtn('Reset room', 'btn-outline-danger', () => resetRoom(m)));

    const subs = [];
    if (st.fullError.has(id)) subs.push(h('div', { class: 'alert alert-warning tn-flash', text: st.fullError.get(id) }));
    if (live && conn.length) {
      subs.push(detailsBlock(`${id}:conn`, `Connected (${conn.length})`,
        h('ul', { class: 'mt-conn-list' }, conn.map(c => h('li', null,
          h('span', { text: c.name || '—' }),
          h('small', { class: 'tn-muted', text: [ROLE_LABEL[c.role] || c.role, c.table && (c.seat ? `${c.table}${c.seat}` : `table ${c.table}`)].filter(Boolean).join(' · ') }))))));
    }
    if (full) {
      const vs = Array.isArray(full.violations) ? full.violations : [];
      const dqN = dq.size;
      subs.push(detailsBlock(`${id}:viol`, `Violations (${vs.length})`, violationsBlock(m, full, names, dq),
        { level: dqN ? { kind: 'danger', text: `${dqN} disqualified` } : null }));
      const adj = Array.isArray(full.adjustments) ? full.adjustments : [];
      if (adj.length) {
        subs.push(detailsBlock(`${id}:adj`, `Score adjustments (${adj.length})`,
          h('ul', { class: 'mt-adj-list' }, adj.map(a => h('li', null,
            h('b', { class: a.points < 0 ? 'mt-neg' : 'mt-pos', text: signed(Number(a.points) || 0) }),
            ` ${tableOf(m, a.teamId) ? tableOf(m, a.teamId) + ' · ' : ''}${teamName(m, a.teamId)}`,
            h('small', { class: 'tn-muted', text: ` · ${a.challengeId ? 'challenge ruling' : (a.reason || 'no reason given')}${a.by ? ' · ' + a.by : ''}${a.at ? ' · ' + formatTime(a.at) : ''}` }))))));
      }
    }

    return h('article', { class: 'mt-room', dataset: { status: m.status, phase: phase || '', alert: String(isChallengePhase(phase) || pending.length > 0) }, 'aria-labelledby': `room-${id}-title` },
      head, alertLine, tables, actions, subs.length ? h('div', { class: 'mt-subs' }, subs) : null);
  }

  function actionBtn (label, cls, fn) {
    const b = h('button', { type: 'button', class: `btn btn-sm ${cls}`, text: label });
    b.addEventListener('click', async () => {
      b.disabled = true;
      try { await fn(); } finally { b.disabled = false; }
    });
    return b;
  }

  function renderTableBlock (m, t, conn, dq, hasLive) {
    const seats = Array.isArray(t.lineup?.seats) ? t.lineup.seats : [];
    const captainSeat = Number(t.lineup?.captainSeat) || null;
    const bench = Array.isArray(t.bench) ? t.bench : [];
    const team = (ctx.teams() || []).find(x => String(x._id) === String(t.teamId));
    const lineupBtn = m.status === 'scheduled'
      ? h('button', { type: 'button', class: 'btn btn-sm btn-link mt-linkbtn', text: 'Change lineup' })
      : null;
    lineupBtn?.addEventListener('click', () => openLineup(m, t));

    return h('div', { class: 'mt-tbl', dataset: { table: t.table || '' } },
      h('div', { class: 'mt-tbl-head' },
        h('span', { class: 'mt-letter', 'aria-label': `Table ${t.table}`, text: t.table || '?' }),
        h('span', { class: 'mt-tbl-name' },
          h('span', { text: t.name || team?.name || 'Team' }),
          team?.division && h('small', { class: 'tn-muted', text: team.division })),
        m.status !== 'scheduled' && h('span', { class: 'mt-tbl-score', title: 'Score', text: String(scoreOf(m, t.teamId)) })),
      h('ol', { class: 'mt-seats', 'aria-label': `Table ${t.table} seats` }, Array.from({ length: SEATS }, (_, i) => {
        const seat = seats[i] || null;
        const n = i + 1;
        const online = hasLive && seat && conn.some(c => c.table === t.table && Number(c.seat) === n);
        const out = seat && dq.has(String(seat.rosterId));
        return h('li', { dataset: { empty: String(!seat), online: hasLive && seat ? String(Boolean(online)) : '' } },
          h('span', { class: 'mt-seat-n', text: String(n) }),
          h('span', { class: 'mt-seat-name', text: seat ? (seat.name || 'Player') : 'empty' }),
          seat && captainSeat === n && h('span', { class: 'mt-tag mt-tag-captain', title: 'Captain', text: 'C' }),
          out && h('span', { class: 'mt-tag mt-tag-dq', title: 'Disqualified', text: 'DQ' }),
          hasLive && seat && h('span', { class: 'visually-hidden', text: online ? ' (connected)' : ' (not connected)' }));
      })),
      bench.length > 0 && h('div', { class: 'mt-bench' }, h('span', { class: 'tn-muted', text: 'Bench: ' }), bench.map(b => b.name).join(', ')),
      h('div', { class: 'mt-tbl-foot' },
        h('span', { class: 'tn-hint', style: 'margin: 0;', text: m.status === 'scheduled' ? (t.lineup?.auto ? 'Default lineup' : 'Lineup set by hand') : 'Lineup locked' }),
        lineupBtn));
  }

  function violationsBlock (m, full, names, dq) {
    const vs = Array.isArray(full.violations) ? full.violations : [];
    const extra = full.extraViolations || {};
    const limitBase = settings().maxViolations;
    const byPlayer = new Map();
    for (const v of vs) {
      const key = String(v.rosterId || v.username || '?');
      if (!byPlayer.has(key)) byPlayer.set(key, { rosterId: v.rosterId ? String(v.rosterId) : null, teamId: v.teamId, username: v.username, list: [] });
      byPlayer.get(key).list.push(v);
    }
    for (const rid of dq) if (!byPlayer.has(rid)) byPlayer.set(rid, { rosterId: rid, teamId: null, username: null, list: [] });
    if (!byPlayer.size) return h('p', { class: 'tn-hint', style: 'margin: 0;', text: 'None recorded. Tab-outs and similar during a question lock that one player out of the rest of the question; their team plays on.' });

    return h('div', { class: 'mt-viol' }, [...byPlayer.values()].map(p => {
      const name = (p.rosterId && names.get(p.rosterId)) || p.username || 'Player';
      const counted = p.list.filter(v => v.counted !== false).length;
      const limit = limitBase + (Number(extra[p.rosterId]) || 0);
      const isDq = p.rosterId && dq.has(p.rosterId);
      const lockedQs = [...new Set(p.list.filter(v => v.lockedOut).map(v => v.questionNumber))].filter(Boolean);
      const btn = p.rosterId && (isDq || counted > 0)
        ? actionBtn(isDq ? 'Reinstate' : 'Allow more', isDq ? 'btn-outline-primary' : 'btn-outline-secondary', () => reinstate(m, p.rosterId, name, isDq, counted, limit))
        : null;
      return h('div', { class: 'mt-viol-player' },
        h('div', { class: 'mt-viol-head' },
          h('span', { class: 'tn-user' },
            h('span', { text: name }),
            h('small', { text: [tableOf(m, p.teamId) && `Table ${tableOf(m, p.teamId)}`, p.teamId && teamName(m, p.teamId)].filter(Boolean).join(' · ') })),
          h('span', { class: `mt-count${counted >= limit ? ' mt-neg' : ''}`, text: `${counted}/${limit}` }),
          isDq && h('span', { class: 'tn-pill', dataset: { status: 'disqualified' }, text: 'Disqualified' }),
          btn),
        lockedQs.length > 0 && h('div', { class: 'tn-hint', style: 'margin: 0;', text: `Locked out of ${lockedQs.length === 1 ? 'question' : 'questions'} ${lockedQs.join(', ')}` }),
        p.list.length > 0 && h('ul', { class: 'mt-viol-list' }, p.list.map(v => h('li', null,
          h('span', { class: 'mt-time', text: v.at ? formatTime(v.at) : '—' }),
          h('span', { text: VIOLATION_LABELS[v.type] || v.type || 'Other' }),
          h('small', { class: 'tn-muted', text: [v.questionNumber ? `Q${v.questionNumber}` : null, v.phase && PHASE_LABELS[v.phase] ? PHASE_LABELS[v.phase].toLowerCase() : null, v.lockedOut ? 'locked out' : null, v.counted === false ? 'not counted' : null, v.detail || null].filter(Boolean).join(' · ') })))));
    }));
  }

  // ── Challenges ──
  function challengeItems () {
    const items = [];
    for (const m of st.matches || []) {
      for (const c of st.full.get(matchId(m))?.challenges || []) items.push({ m, c });
    }
    const time = x => new Date(x.c.at).getTime() || 0;
    const pending = items.filter(x => x.c.status === 'pending').sort((a, b) => time(a) - time(b));
    const ruled = items.filter(x => x.c.status !== 'pending').sort((a, b) => time(b) - time(a));
    return { pending, ruled };
  }

  function renderChallenges () {
    const { pending, ruled } = challengeItems();
    parts.chalSub.textContent = pending.length ? `${pending.length} pending` : '';
    parts.chalSub.classList.toggle('mt-sub-alert', pending.length > 0);
    parts.ruledToggle.hidden = !ruled.length;
    parts.ruledToggle.textContent = st.showRuled ? 'Hide ruled' : `Show ruled (${ruled.length})`;
    const shown = st.showRuled ? [...pending, ...ruled] : pending;
    if (!st.matches) {
      clear(parts.chalEmpty, spinner('Loading…'));
    } else if (!shown.length) {
      clear(parts.chalEmpty, emptyState(ruled.length
        ? `No pending challenges in this round. ${plural(ruled.length, 'challenge')} already ruled.`
        : 'No challenges in this round. Players and coaches can file them in the challenge window after the second-to-last tossup.'));
    } else {
      clear(parts.chalEmpty);
    }
    reconcile(parts.chalList, shown.map(({ m, c }) => ({
      key: String(c.id),
      sig: JSON.stringify([c, scoreSig(m), st.chDetails.has(c.id), st.chError.get(matchId(m)) || null]),
      render: () => renderChallenge(m, c)
    })));
  }

  function scoreSig (m) {
    return (m.teams || []).map(t => scoreOf(m, t.teamId)).join(',');
  }

  function challengeTitle (m, c) {
    const part = c.part === 'bonus'
      ? `Tossup ${c.questionNumber}, bonus ${(Number(c.bonusIndex) || 0) + 1}`
      : `Tossup ${c.questionNumber}`;
    return `Room ${m.room} · ${part}`;
  }

  function renderChallenge (m, c) {
    const by = c.by || {};
    const detail = st.chDetails.get(c.id);
    const err = st.chError.get(matchId(m));
    const byTeam = by.teamId ? teamName(m, by.teamId) : '';

    let questionBlock;
    if (detail) {
      const q = detail.question || {};
      const blocks = [];
      if (c.part === 'bonus' && detail.bonus) {
        blocks.push(qaBlock(`Bonus ${(Number(c.bonusIndex) || 0) + 1}`, detail.bonus.text, detail.bonus.answer));
        blocks.push(h('details', { class: 'mt-q-more' }, h('summary', { text: `Tossup ${q.number ?? c.questionNumber}` }), qaBlock(null, q.text, q.answer)));
      } else {
        blocks.push(qaBlock(`Tossup ${q.number ?? c.questionNumber}`, q.text, q.answer));
      }
      const responses = detail.responses || [];
      blocks.push(h('div', { class: 'mt-responses' },
        h('div', { class: 'mt-label', text: responses.length ? 'Responses given' : 'No responses were given' }),
        responses.length > 0 && h('ul', null, responses.map(r => h('li', null,
          h('span', { class: 'mt-who', text: `${r.table || ''}${r.seat || ''}` }),
          h('span', { class: 'mt-who-name', text: r.name || '' }),
          h('span', { class: 'tn-given', text: r.text || '' }),
          r.result && h('span', { class: 'tn-pill', dataset: { status: r.result }, text: r.result === 'correct' ? 'Correct' : r.result === 'incorrect' ? 'Incorrect' : r.result }))))));
      questionBlock = h('div', { class: 'mt-chal-q' }, blocks);
    } else if (err) {
      questionBlock = h('div', { class: 'alert alert-warning tn-flash', text: `Question details unavailable: ${err}` });
    } else {
      questionBlock = spinner('Loading the question…');
    }

    return h('article', { class: 'mt-chal', dataset: { status: c.status } },
      h('header', { class: 'mt-chal-head' },
        h('span', { class: 'tn-pill', dataset: { status: CHALLENGE_PILL[c.status] || 'draft' }, text: CHALLENGE_LABEL[c.status] || c.status }),
        h('b', { text: challengeTitle(m, c) }),
        h('small', { class: 'tn-muted', text: c.at ? `filed ${formatTime(c.at)}` : '' })),
      h('div', { class: 'mt-chal-by' },
        'By ', h('b', { text: by.name || by.username || 'someone' }),
        ` (${ROLE_LABEL[by.role] || by.role || 'player'})`,
        (by.table || byTeam) && h('span', { class: 'tn-muted', text: ` · ${[by.table && `Table ${by.table}`, byTeam].filter(Boolean).join(', ')}` })),
      h('blockquote', { class: 'mt-reason', text: c.reason || '(no reason given)' }),
      questionBlock,
      c.status === 'pending' ? rulingForm(m, c) : rulingResult(m, c));
  }

  function qaBlock (label, text, answer) {
    return h('div', { class: 'mt-qa' },
      label && h('div', { class: 'mt-label', text: label }),
      h('p', { class: 'mt-qtext', text: text || '(question text unavailable)' }),
      h('div', { class: 'mt-answer' }, h('span', { class: 'mt-label', text: 'Official answer' }), h('span', { class: 'mt-answer-text', text: answer || '—' })));
  }

  function rulingResult (m, c) {
    const r = c.ruling || {};
    const adj = Array.isArray(r.adjustments) ? r.adjustments.filter(a => Number(a.points)) : [];
    return h('div', { class: 'mt-ruled' },
      h('div', null, h('b', { text: c.status === 'accepted' ? 'Accepted' : 'Rejected' }),
        h('span', { class: 'tn-muted', text: `${r.by ? ' by ' + r.by : ''}${r.at ? ' at ' + formatTime(r.at) : ''}` })),
      r.note && h('div', { class: 'mt-ruled-note', text: r.note }),
      adj.length > 0 && h('div', { class: 'tn-hint', style: 'margin: 0;', text: adj.map(a => `${teamName(m, a.teamId)} ${signed(Number(a.points))}`).join(' · ') }));
  }

  function rulingForm (m, c) {
    const s = settings();
    let draft = st.drafts.get(c.id);
    if (!draft) {
      draft = { decision: 'accepted', note: '', adj: {} };
      st.drafts.set(c.id, draft);
    }
    const id = String(c.id).replace(/[^a-zA-Z0-9_-]/g, '');
    const errorBox = h('div');
    const submit = h('button', { type: 'submit', class: 'btn btn-sm btn-primary' });
    const syncSubmit = () => {
      submit.textContent = draft.decision === 'accepted' ? 'Accept challenge' : 'Reject challenge';
      submit.className = `btn btn-sm ${draft.decision === 'accepted' ? 'btn-primary' : 'btn-outline-danger'}`;
    };

    const decision = h('div', { class: 'btn-group mt-decision', role: 'group', 'aria-label': 'Ruling' },
      ['accepted', 'rejected'].map(value => {
        const inputId = `rule-${id}-${value}`;
        const input = h('input', { type: 'radio', class: 'btn-check', name: `rule-${id}`, id: inputId, value, checked: draft.decision === value, autocomplete: 'off' });
        input.addEventListener('change', () => { if (input.checked) { draft.decision = value; syncSubmit(); } });
        return [input, h('label', { class: `btn btn-sm ${value === 'accepted' ? 'btn-outline-primary' : 'btn-outline-danger'}`, for: inputId, text: value === 'accepted' ? 'Accept' : 'Reject' })];
      }));

    const presets = [...new Set([s.tossupPoints, s.bonusPoints].filter(n => Number(n) > 0))];
    const rows = (m.teams || []).map(t => {
      const tid = String(t.teamId);
      const before = scoreOf(m, tid);
      const input = h('input', { class: 'form-control form-control-sm mt-adj-input', type: 'number', inputmode: 'numeric', step: 1, min: -200, max: 200, value: draft.adj[tid] ? String(draft.adj[tid]) : '', placeholder: '0', 'aria-label': `Points for ${t.name}` });
      const after = h('span', { class: 'mt-after' });
      const sync = () => {
        const n = Number(input.value) || 0;
        draft.adj[tid] = n;
        clear(after, String(before), ' → ', h('b', { class: n > 0 ? 'mt-pos' : n < 0 ? 'mt-neg' : '', text: String(before + n) }));
      };
      input.addEventListener('input', sync);
      const presetBtns = presets.flatMap(p => [p, -p]).map(p => {
        const b = h('button', { type: 'button', class: 'btn btn-sm btn-outline-secondary mt-preset', text: signed(p), 'aria-label': `${signed(p)} points for ${t.name}` });
        b.addEventListener('click', () => {
          input.value = String((Number(input.value) || 0) + p);
          sync();
        });
        return b;
      });
      const zero = h('button', { type: 'button', class: 'btn btn-sm btn-outline-secondary mt-preset', text: '0', 'aria-label': `No change for ${t.name}` });
      zero.addEventListener('click', () => { input.value = ''; sync(); });
      sync();
      return h('div', { class: 'mt-adj-row' },
        h('span', { class: 'mt-adj-team' }, h('span', { class: 'mt-letter mt-letter-sm', text: t.table || '' }), h('span', { text: t.name || 'Team' })),
        h('span', { class: 'mt-presets' }, presetBtns, zero),
        input,
        after);
    });

    const noteId = `rule-${id}-note`;
    const note = h('textarea', { class: 'form-control form-control-sm', id: noteId, rows: 2, maxlength: 500, value: draft.note, placeholder: 'Shown to the room with the ruling' });
    note.addEventListener('input', () => { draft.note = note.value; });

    const form = h('form', { class: 'mt-rule-form', novalidate: true },
      h('div', { class: 'mt-rule-top' }, h('span', { class: 'mt-label', text: 'Ruling' }), decision),
      h('div', { class: 'mt-label', text: 'Score changes (optional)' }),
      h('div', { class: 'mt-adj-rows' }, rows),
      h('div', null,
        h('label', { class: 'mt-label', for: noteId, text: 'Note (optional)' }),
        note),
      errorBox,
      h('div', { class: 'tn-form-actions' }, submit));
    syncSubmit();

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      flash(errorBox, null);
      const adjustments = [];
      for (const t of m.teams || []) {
        const n = Number(draft.adj[String(t.teamId)] || 0);
        if (!Number.isInteger(n) || n < -200 || n > 200) {
          flash(errorBox, 'danger', `Points for ${t.name} must be a whole number from −200 to 200.`);
          return;
        }
        if (n) adjustments.push({ teamId: String(t.teamId), points: n });
      }
      const accepting = draft.decision === 'accepted';
      const ok = await confirmDialog({
        title: `${accepting ? 'Accept' : 'Reject'} the challenge on ${challengeTitle(m, c)}?`,
        body: [
          h('p', { text: adjustments.length ? 'These score changes are applied now and shown to the room:' : 'No scores change.' }),
          adjustments.length > 0 && h('ul', null, adjustments.map(a => {
            const before = scoreOf(m, a.teamId);
            return h('li', { text: `${teamName(m, a.teamId)}: ${before} → ${before + a.points} (${signed(a.points)})` });
          })),
          draft.note.trim() && h('p', null, 'Note: ', h('q', { text: draft.note.trim() }))
        ].filter(Boolean),
        confirmLabel: accepting ? 'Accept' : 'Reject',
        danger: !accepting
      });
      if (!ok) return;
      setBusy(submit, true, 'Saving…');
      try {
        const body = { decision: draft.decision };
        if (draft.note.trim()) body.note = draft.note.trim();
        if (adjustments.length) body.adjustments = adjustments;
        const res = await api(`${base}/match-control/${enc(matchId(m))}/challenges/${enc(c.id)}/rule`, { method: 'POST', body });
        st.drafts.delete(c.id);
        if (res.match) st.full.set(matchId(m), res.match);
        await load();
      } catch (err) {
        flash(errorBox, 'danger', err.message);
        setBusy(submit, false);
      }
    });
    return form;
  }

  // ── Banner (pending challenges, hard to miss) ──
  function renderBanner () {
    const { pending } = challengeItems();
    const hot = (st.matches || []).filter(m => isChallengePhase(phaseOf(m)));
    ctx.emit('pending', pending.length);
    if (!pending.length && !hot.length) {
      clear(el.banner);
      return;
    }
    const go = h('button', { type: 'button', class: 'btn btn-sm btn-primary', text: pending.length ? 'Rule now' : 'View' });
    go.addEventListener('click', () => {
      ctx.showTab('rooms');
      el.challenges.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    clear(el.banner, h('div', { class: 'mt-banner', role: 'status' },
      h('div', { class: 'mt-banner-text' },
        pending.length > 0 && h('b', { text: `${plural(pending.length, 'challenge')} waiting for a ruling` }),
        hot.map(m => {
          const ph = phaseOf(m);
          const cd = countdown(m);
          return h('span', { class: 'mt-banner-room' },
            `Room ${m.room}: `,
            ph === 'challenge-window' ? 'challenge window open' : 'paused for rulings',
            cd ? h('span', null, ', ', cd, ' left') : '',
            ph === 'challenge-review' ? '. Play continues when time runs out, even if unruled.' : '');
        })),
      go));
  }

  // ── Standings ──
  function renderStandings () {
    let body;
    const data = st.standings;
    if (st.standingsError && !data) {
      body = h('div', { class: 'tn-card-body' }, h('div', { class: 'alert alert-danger tn-flash', text: st.standingsError }));
    } else if (!data) {
      body = spinner('Loading standings…');
    } else {
      const rows = Array.isArray(data.standings) ? data.standings : [];
      const rounds = Array.isArray(data.rounds) ? data.rounds : [];
      if (!rows.length) {
        body = emptyState('Standings appear once teams have played.');
      } else {
        const sorted = rows.slice().sort((a, b) => (b.total ?? 0) - (a.total ?? 0) || String(a.name).localeCompare(String(b.name)));
        let rank = 0;
        let prev = null;
        body = h('div', { class: 'tn-table-wrap' },
          h('table', { class: 'tn-table mt-standings' },
            h('thead', null, h('tr', null,
              h('th', { scope: 'col', class: 'num', text: '#' }),
              h('th', { scope: 'col', text: 'Team' }),
              rounds.map(r => h('th', { scope: 'col', class: 'num', title: r.name, text: r.name })),
              h('th', { scope: 'col', class: 'num', text: 'Total' }))),
            h('tbody', null, sorted.map((row, i) => {
              if (row.total !== prev) { rank = i + 1; prev = row.total; }
              return h('tr', null,
                h('td', { class: 'num', text: String(rank) }),
                h('td', null, h('span', { class: 'tn-user' }, h('span', { text: row.name || 'Team' }), row.division && h('small', { text: row.division }))),
                rounds.map(r => {
                  const cell = row.byRound?.[r.id];
                  if (!cell) return h('td', { class: 'num tn-muted', text: '—' });
                  const live = cell.status === 'live';
                  return h('td', { class: `num${live ? ' mt-live-score' : ''}`, title: `Room ${cell.room ?? '?'}${live ? ' · live' : cell.status === 'scheduled' ? ' · not played yet' : ''}`, text: cell.status === 'scheduled' ? '·' : String(cell.score ?? 0) });
                }),
                h('td', { class: 'num' }, h('b', { text: String(row.total ?? 0) })));
            }))));
      }
    }
    clear(el.standings, ctx.sectionCard('standings-title', 'Team standings', { flush: true, sub: 'Live scores in italics' }, body));
  }

  // ── Room actions ──
  function controlUrl (m, action) {
    return `${base}/match-control/${enc(matchId(m))}${action ? '/' + action : ''}`;
  }

  async function simpleAction (m, action, failTitle) {
    try {
      await api(controlUrl(m, action), { method: 'POST', body: {} });
      await load();
    } catch (err) {
      await alertDialog(failTitle, err.message);
    }
  }

  async function forceStart (m, connN) {
    const ok = await confirmDialog({
      title: `Start Room ${m.room} now?`,
      body: [
        h('p', { text: 'The room starts immediately instead of waiting for every team. Lineups lock and the first tossup is read right away; players who connect later join mid-question.' }),
        h('p', { text: connN ? `${plural(connN, 'person is', 'people are')} connected right now.` : 'Nobody is connected yet, so the server will refuse to start it.' })
      ],
      confirmLabel: 'Start now'
    });
    if (!ok) return;
    await simpleAction(m, 'start', 'Could not start the room');
  }

  async function pauseRoom (m) {
    const ok = await confirmDialog({
      title: `Pause Room ${m.room}?`,
      body: 'The pause takes effect when the current question and its boni are over. The room stays paused until you resume it.',
      confirmLabel: 'Pause'
    });
    if (!ok) return;
    await simpleAction(m, 'pause', 'Could not pause the room');
  }

  async function continueRoom (m) {
    const pending = pendingOf(m).length;
    const ok = await confirmDialog({
      title: `End the challenge review in Room ${m.room}?`,
      body: [
        h('p', { text: 'Play resumes with the last tossup now.' }),
        pending ? h('p', { text: `${plural(pending, 'challenge is', 'challenges are')} still pending. They stay in the queue and can be ruled later, also after the match.` }) : null
      ].filter(Boolean),
      confirmLabel: 'Continue play'
    });
    if (!ok) return;
    await simpleAction(m, 'continue', 'Could not continue');
  }

  async function resetRoom (m) {
    const phrase = `Room ${m.room}`;
    const ok = await confirmDialog({
      title: `Reset ${phrase}?`,
      body: [
        h('p', { text: `This wipes all progress in ${phrase}: every question played, buzz, answer, score, score adjustment, challenge and violation. The room goes back to Scheduled with the same teams and lineups.` }),
        h('p', { text: 'Anyone connected is disconnected. When it starts again the packet is read from the first tossup, so players hear questions they have already heard.' }),
        h('p', { class: 'text-danger', text: "It can't be undone." })
      ],
      confirmLabel: 'Reset room',
      danger: true,
      typed: phrase
    });
    if (!ok) return;
    for (const c of st.full.get(matchId(m))?.challenges || []) {
      st.drafts.delete(c.id);
      st.chDetails.delete(c.id);
    }
    await simpleAction(m, 'reset', 'Could not reset the room');
  }

  function openAdjust (m) {
    const teams = m.teams || [];
    const preview = h('div', { class: 'mt-after mt-after-lg' });
    const teamSel = h('select', { class: 'form-select', id: 'mt-adj-team' }, teams.map(t => h('option', { value: String(t.teamId), text: `${t.table} · ${t.name}` })));
    const points = h('input', { class: 'form-control', id: 'mt-adj-points', type: 'number', inputmode: 'numeric', min: -200, max: 200, step: 1, value: '', placeholder: 'e.g. 10 or -5' });
    const update = () => {
      const before = scoreOf(m, teamSel.value);
      const n = Number(points.value) || 0;
      clear(preview, `${teamName(m, teamSel.value)}: ${before} → `, h('b', { text: String(before + n) }));
    };
    teamSel.addEventListener('change', update);
    points.addEventListener('input', update);
    update();
    const modal = formModal({
      title: `Adjust a score in Room ${m.room}`,
      submitLabel: 'Apply',
      body: h('div', { class: 'tn-form' },
        h('div', { class: 'tn-form-row-2' },
          h('div', null, h('label', { class: 'form-label', for: 'mt-adj-team', text: 'Team' }), teamSel),
          h('div', null, h('label', { class: 'form-label', for: 'mt-adj-points', text: 'Points (+ or −)' }), points)),
        preview,
        h('div', null,
          h('label', { class: 'form-label', for: 'mt-adj-reason', text: 'Reason' }),
          h('input', { class: 'form-control', id: 'mt-adj-reason', type: 'text', maxlength: 200, required: true, placeholder: 'e.g. Reader error on tossup 7' }),
          h('div', { class: 'tn-hint', text: 'Recorded with the adjustment and visible to staff. To rule on a filed challenge, use the Challenges list instead.' }))),
      onSubmit: async () => {
        const n = Number(points.value);
        const reason = document.getElementById('mt-adj-reason').value.trim();
        if (!Number.isInteger(n) || n === 0 || n < -200 || n > 200) throw new Error('Points must be a whole number from −200 to 200, not 0.');
        if (!reason) throw new Error('Give a reason for the adjustment.');
        await api(controlUrl(m, 'adjust'), { method: 'POST', body: { teamId: teamSel.value, points: n, reason } });
        await load();
        return true;
      }
    });
    modal.show();
  }

  async function reinstate (m, rosterId, name, isDq, counted, limit) {
    const value = await confirmDialog({
      title: isDq ? `Reinstate ${name}?` : `Allow ${name} more violations?`,
      body: [
        isDq
          ? h('p', { text: `This lifts ${name}'s disqualification in Room ${m.room}. They can buzz and answer again from the next question. Their violations stay on the record.` })
          : h('p', { text: `This raises ${name}'s violation limit for this match, so further violations don't disqualify them as soon.` }),
        h('p', { text: `Current limit: ${limit} (${counted} used).` })
      ],
      confirmLabel: isDq ? 'Reinstate' : 'Allow',
      input: { label: 'Extra violations to allow', type: 'number', value: isDq ? Math.max(1, counted - limit + 1) : 1, min: 0, max: 20, hint: 'Added to the tournament limit for this player in this match only.' }
    });
    if (value === null || value === false) return;
    const extraViolations = Number(value);
    if (!Number.isInteger(extraViolations) || extraViolations < 0 || extraViolations > 20) {
      await alertDialog('Nothing changed', 'Extra violations must be a whole number from 0 to 20.');
      return;
    }
    try {
      await api(`${controlUrl(m, 'players')}/${enc(rosterId)}/reinstate`, { method: 'POST', body: { extraViolations } });
      await load();
    } catch (err) {
      await alertDialog('Could not reinstate', err.message);
    }
  }

  // ── Lineup override ──
  function openLineup (m, t) {
    const team = (ctx.teams() || []).find(x => String(x._id) === String(t.teamId));
    let players = team ? teamPlayers(team).map(p => ({ id: String(p._id), name: p.name })) : [];
    if (!players.length) {
      players = [...(t.lineup?.seats || []).filter(Boolean), ...(t.bench || [])].map(p => ({ id: String(p.rosterId), name: p.name }));
    }
    const current = Array.from({ length: SEATS }, (_, i) => t.lineup?.seats?.[i]?.rosterId ? String(t.lineup.seats[i].rosterId) : '');
    let captainSeat = Number(t.lineup?.captainSeat) || 1;
    const rows = h('div', { class: 'mt-lineup' });

    function draw () {
      clear(rows, current.map((val, i) => {
        const n = i + 1;
        const sel = h('select', { class: 'form-select form-select-sm', id: `mt-seat-${n}`, 'aria-label': `Seat ${n}` },
          h('option', { value: '', text: '— empty —' }),
          players.map(p => h('option', { value: p.id, selected: p.id === val, text: p.name })));
        sel.addEventListener('change', () => {
          // Picking someone already seated elsewhere swaps them.
          const other = current.findIndex((v, j) => j !== i && v && v === sel.value);
          if (other >= 0) current[other] = current[i];
          current[i] = sel.value;
          draw();
        });
        const cap = h('input', { class: 'form-check-input', type: 'radio', name: 'mt-captain-seat', id: `mt-cap-${n}`, checked: captainSeat === n, disabled: !val });
        cap.addEventListener('change', () => { if (cap.checked) captainSeat = n; });
        return h('div', { class: 'mt-lineup-row' },
          h('label', { class: 'mt-seat-n', for: `mt-seat-${n}`, text: String(n) }),
          sel,
          h('div', { class: 'form-check mt-cap-check' }, cap, h('label', { class: 'form-check-label', for: `mt-cap-${n}`, text: 'Captain' })));
      }),
      h('p', { class: 'tn-hint', text: `Bench: ${players.filter(p => !current.includes(p.id)).map(p => p.name).join(', ') || 'nobody'}` }));
    }
    draw();

    const modal = formModal({
      title: `Lineup: ${t.name}, Room ${m.room}`,
      submitLabel: 'Save lineup',
      body: h('div', { class: 'tn-form' },
        h('p', { class: 'tn-hint', style: 'margin: 0;', text: 'Up to four players sit at the table; the rest are substitutes and watch. The captain answers the boni. Lineups lock when the match starts.' }),
        rows),
      onSubmit: async () => {
        const seats = current.map(v => v || null);
        if (!seats.some(Boolean)) throw new Error('Seat at least one player.');
        if (!seats[captainSeat - 1]) throw new Error('The captain must be in a filled seat.');
        await api(`${base}/matches/${enc(matchId(m))}/lineup`, { method: 'PUT', body: { teamId: String(t.teamId), seats, captainSeat } });
        await load();
        return true;
      }
    });
    modal.show();
  }

  // ── Auto-assign and manual editor ──
  function openAutoAssign () {
    const teams = ctx.teams() || [];
    const hasDivisions = teams.some(t => t.division);
    const existing = (st.matches || []).length;
    const round = ctx.roundById(st.roundId);
    const preview = h('p', { class: 'mt-lead' });
    const byDiv = h('input', { class: 'form-check-input', type: 'checkbox', id: 'mt-auto-div', checked: hasDivisions, disabled: !hasDivisions });
    const updatePreview = () => {
      let sizes;
      if (byDiv.checked && hasDivisions) {
        const groups = new Map();
        for (const t of teams) groups.set(t.division || '', (groups.get(t.division || '') || 0) + 1);
        sizes = [...groups.values()].flatMap(roomSizes);
      } else {
        sizes = roomSizes(teams.length);
      }
      clear(preview, teams.length
        ? [h('b', { text: plural(teams.length, 'team') }), ` → ${plural(sizes.length, 'room')} (${sizes.join(', ')} teams). Each room gets tables A, B and C in order.`]
        : 'There are no teams yet. Add or import teams first.');
    };
    byDiv.addEventListener('change', updatePreview);
    updatePreview();

    const modal = formModal({
      title: `Auto-assign rooms for ${round?.name || 'this round'}`,
      submitLabel: existing ? 'Replace rooms' : 'Assign rooms',
      body: h('div', { class: 'tn-form' },
        h('fieldset', null,
          h('legend', { class: 'form-label', text: 'How to group teams' }),
          h('div', { class: 'tn-choice-group' },
            h('label', { class: 'tn-choice' },
              h('input', { type: 'radio', name: 'mt-auto-method', value: 'random', checked: true }),
              h('span', { class: 'tn-choice-title', text: 'Random' }),
              h('span', { class: 'tn-choice-desc', text: 'Teams are shuffled into rooms. Good for the first round.' })),
            h('label', { class: 'tn-choice' },
              h('input', { type: 'radio', name: 'mt-auto-method', value: 'standings' }),
              h('span', { class: 'tn-choice-title', text: 'By standings' }),
              h('span', { class: 'tn-choice-desc', text: 'Teams with similar totals so far meet each other.' })))),
        h('div', { class: 'form-check' },
          byDiv,
          h('label', { class: 'form-check-label', for: 'mt-auto-div', text: 'Keep each division in its own rooms' }),
          h('div', { class: 'tn-hint', text: hasDivisions ? 'Teams only meet teams from the same division.' : 'No team has a division set.' })),
        preview,
        h('p', { class: 'tn-hint', text: 'Rooms hold up to three teams. Leftovers are spread so nobody plays alone when it can be avoided (7 teams → 3, 2, 2). Lineups start as each team\'s first four players; captains and coaches can change them until the match starts.' }),
        existing ? h('div', { class: 'alert alert-warning tn-flash', role: 'note', text: `This replaces the ${plural(existing, 'room')} already set for this round, including any lineups changed by hand.` }) : null),
      onSubmit: async () => {
        if (!teams.length) throw new Error('There are no teams to assign.');
        const method = document.querySelector('input[name="mt-auto-method"]:checked')?.value || 'random';
        await api(`${base}/rounds/${enc(st.roundId)}/matches/auto`, { method: 'POST', body: { method, byDivision: byDiv.checked && hasDivisions } });
        await load();
        return true;
      }
    });
    modal.show();
  }

  function openEditor () {
    const teams = ctx.teams() || [];
    const byId = new Map(teams.map(t => [String(t._id), t]));
    for (const m of st.matches || []) for (const t of m.teams || []) if (!byId.has(String(t.teamId))) byId.set(String(t.teamId), { _id: String(t.teamId), name: t.name });
    let rooms = (st.matches || []).map(m => (m.teams || []).slice().sort((a, b) => String(a.table).localeCompare(String(b.table))).map(t => String(t.teamId)));
    if (!rooms.length) rooms = [[], []];
    const area = h('div', { class: 'mt-editor' });
    const status = h('div', { class: 'mt-editor-status', 'aria-live': 'polite' });
    const nameOf = id => byId.get(id)?.name || 'Team';
    const divOf = id => byId.get(id)?.division || '';

    function moveTo (teamId, target) {
      rooms = rooms.map(r => r.filter(x => x !== teamId));
      if (target === 'new') rooms.push([teamId]);
      else if (target !== 'out') rooms[Number(target)].push(teamId);
      draw();
    }

    function teamRow (teamId, roomIndex, pos) {
      const sel = h('select', { class: 'form-select form-select-sm', 'aria-label': `Move ${nameOf(teamId)}` },
        h('option', { value: '', text: 'Move to…' }),
        rooms.map((r, i) => i !== roomIndex && h('option', { value: String(i), text: `Room ${i + 1}${r.length >= MAX_TEAMS_PER_ROOM ? ' (full)' : ''}`, disabled: r.length >= MAX_TEAMS_PER_ROOM })),
        h('option', { value: 'new', text: 'A new room' }),
        roomIndex >= 0 && h('option', { value: 'out', text: 'Not playing this round' }));
      sel.addEventListener('change', () => { if (sel.value) moveTo(teamId, sel.value); });
      let up = null;
      if (roomIndex >= 0 && pos > 0) {
        up = h('button', { type: 'button', class: 'btn btn-sm btn-outline-secondary', title: 'Swap tables with the team above', 'aria-label': `Move ${nameOf(teamId)} to table ${TABLES[pos - 1]}`, text: '↑' });
        up.addEventListener('click', () => {
          const r = rooms[roomIndex];
          [r[pos - 1], r[pos]] = [r[pos], r[pos - 1]];
          draw();
        });
      }
      return h('li', { class: 'mt-ed-team' },
        roomIndex >= 0 ? h('span', { class: 'mt-letter mt-letter-sm', text: TABLES[pos] || '!' }) : null,
        h('span', { class: 'mt-ed-name' }, h('span', { text: nameOf(teamId) }), divOf(teamId) && h('small', { class: 'tn-muted', text: divOf(teamId) })),
        up,
        sel);
    }

    function draw () {
      const placed = new Set(rooms.flat());
      const out = [...byId.keys()].filter(id => !placed.has(id));
      clear(area,
        rooms.map((r, i) => {
          const remove = h('button', { type: 'button', class: 'btn btn-sm btn-link mt-linkbtn', text: 'Remove room' });
          remove.addEventListener('click', () => { rooms.splice(i, 1); draw(); });
          const divs = new Set(r.map(divOf));
          return h('section', { class: 'mt-ed-room', dataset: { over: String(r.length > MAX_TEAMS_PER_ROOM), alone: String(r.length === 1) } },
            h('header', null, h('b', { text: `Room ${i + 1}` }), h('span', { class: 'tn-muted', text: `${r.length}/${MAX_TEAMS_PER_ROOM}` }),
              divs.size > 1 && h('span', { class: 'mt-flag', dataset: { level: 'info' }, text: 'Mixed divisions' }),
              remove),
            r.length ? h('ol', null, r.map((id, pos) => teamRow(id, i, pos))) : h('p', { class: 'tn-hint', text: 'Empty. Move teams here, or remove the room.' }));
        }),
        h('section', { class: 'mt-ed-room mt-ed-out' },
          h('header', null, h('b', { text: 'Not playing this round' }), h('span', { class: 'tn-muted', text: String(out.length) })),
          out.length ? h('ol', null, out.map(id => teamRow(id, -1, 0))) : h('p', { class: 'tn-hint', text: 'Every team is in a room.' })),
        addBtn());

      const over = rooms.map((r, i) => r.length > MAX_TEAMS_PER_ROOM ? i + 1 : null).filter(Boolean);
      const alone = rooms.map((r, i) => r.length === 1 ? i + 1 : null).filter(Boolean);
      const empty = rooms.filter(r => !r.length).length;
      const lines = [];
      if (over.length) lines.push(h('div', { class: 'mt-flag', dataset: { level: 'danger' }, text: `Room ${over.join(', ')}: at most three teams per room.` }));
      if (alone.length) lines.push(h('div', { class: 'mt-flag', dataset: { level: 'warning' }, text: `Room ${alone.join(', ')} has a single team, which plays alone.` }));
      if (empty) lines.push(h('div', { class: 'mt-flag', dataset: { level: 'info' }, text: `${plural(empty, 'empty room')} will be dropped.` }));
      if (out.length) lines.push(h('div', { class: 'mt-flag', dataset: { level: 'warning' }, text: `${plural(out.length, 'team')} won't play this round.` }));
      clear(status, lines);
    }

    function addBtn () {
      const b = h('button', { type: 'button', class: 'btn btn-sm btn-outline-secondary', text: 'Add a room' });
      b.addEventListener('click', () => { rooms.push([]); draw(); });
      return b;
    }

    draw();
    const modal = formModal({
      title: `Rooms for ${ctx.roundById(st.roundId)?.name || 'this round'}`,
      submitLabel: 'Save rooms',
      body: h('div', { class: 'tn-form' },
        h('p', { class: 'tn-hint', style: 'margin: 0;', text: 'Up to three teams per room; each team plays once per round. The order in a room sets the tables (A, B, C). Saving replaces this round\'s rooms, and lineups go back to each team\'s default.' }),
        area,
        status),
      onSubmit: async () => {
        if (rooms.some(r => r.length > MAX_TEAMS_PER_ROOM)) throw new Error('A room has more than three teams. Move some out first.');
        const list = rooms.filter(r => r.length).map(teamIds => ({ teamIds }));
        if (!list.length) throw new Error('Put at least one team in a room.');
        await api(`${base}/rounds/${enc(st.roundId)}/matches`, { method: 'PUT', body: { rooms: list } });
        await load();
        return true;
      }
    });
    modal.el.querySelector('.modal-dialog')?.classList.add('modal-lg');
    modal.show();
  }

  // ── Public ──
  function selectRound (id) {
    if (st.roundId !== id) {
      st.roundId = id;
      st.matches = null;
      st.full = new Map();
      st.live = new Map();
      parts.grid.replaceChildren();
      parts.chalList.replaceChildren();
    }
    renderAll();
    load();
  }

  function onRoundsChanged () {
    if (st.roundId && !ctx.roundById(st.roundId)) st.roundId = null;
    if (!st.roundId) st.roundId = defaultRoundId();
    renderAll();
    load();
  }

  function start () {
    st.roundId = defaultRoundId();
    render();
    load();
    setInterval(tick, 1000);
    ctx.on('teams', () => {
      renderInfo();
      renderGrid();
    });
  }

  return {
    el,
    start,
    selectRound,
    onRoundsChanged,
    reload: load
  };
}
