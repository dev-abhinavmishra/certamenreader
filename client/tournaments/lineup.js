// Lineup and substitutions for a team's matches in the tournament lobby.
//
// One card per match the viewer's team is in: four seats at the team's table,
// the captain's seat marked, and the bench. Whoever may edit (coaches, the
// roster captain, staff: the API's canEditLineup) changes it before the match
// starts and saves with PUT /api/tournaments/:id/matches/:matchId/lineup.
//
// Editing needs no drag and drop: select a seat or a bench player, then select
// where they go (another seat swaps, a bench player subs in). Drag and drop
// does the same on a desktop. Everything is a button, so it works by keyboard;
// Escape clears the selection.
//
// The board is created once and kept across lobby re-renders, so unsaved
// edits survive the page's periodic refresh. update() only redraws a card
// when its server data changed.

import { api, h, clear, formatDateTime } from './shared.js';

const SEATS = [1, 2, 3, 4];
const DRAG_TYPE = 'application/x-certamen-lineup';

const idOf = value => value === null || value === undefined ? null : String(value);

function sameDraft (a, b) {
  return a.captainSeat === b.captainSeat && SEATS.every(s => idOf(a.seats[s - 1]) === idOf(b.seats[s - 1]));
}

function copyDraft (d) {
  return { seats: d.seats.slice(), captainSeat: d.captainSeat };
}

function filledSeats (draft) {
  return SEATS.filter(s => draft.seats[s - 1]);
}

/** Keeps the captain on a filled seat (the lowest one when theirs was emptied). */
function fixCaptain (draft) {
  if (!draft.seats[draft.captainSeat - 1]) draft.captainSeat = filledSeats(draft)[0] ?? 1;
}

export class LineupBoard {
  /**
   * @param {object} options
   * @param {string} options.tournamentId
   * @param {() => Promise<void>} options.refresh - refetch the lobby (matches included) and call update()
   */
  constructor ({ tournamentId, refresh }) {
    this.tournamentId = tournamentId;
    this.refresh = refresh;
    this.entries = new Map();
    this.myTeam = null;
    this.drag = null;

    this.live = h('div', { class: 'visually-hidden', 'aria-live': 'polite' });
    this.current = h('div', { class: 'tl-lu-list' });
    this.earlierList = h('div', { class: 'tl-lu-list' });
    this.earlierCount = h('b');
    this.earlier = h('details', { class: 'tl-lu-earlier' },
      h('summary', null, 'Earlier rounds ', this.earlierCount),
      this.earlierList);
    this.empty = h('div', { class: 'empty-state' });
    this.sub = h('span', { class: 'tn-sub' });
    this.el = h('section', { class: 'tn-card tn-card-flush tl-lineup-card', 'aria-labelledby': 'lineup-title' },
      h('div', { class: 'tn-card-hdr' },
        h('h2', { id: 'lineup-title', text: 'Lineups' }),
        this.sub),
      this.empty, this.current, this.earlier, this.live);
  }

  /**
   * @param {object} state
   * @param {object} state.myTeam - GET /:id myTeam
   * @param {object[]|null} state.matches - GET /:id/matches (null while loading)
   * @param {object[]} state.rounds - tournament.rounds
   * @param {string|null} state.error - why matches could not be loaded
   */
  update ({ myTeam, matches, rounds, error }) {
    this.myTeam = myTeam;
    const roundsById = new Map((rounds || []).map(r => [r.id, r]));
    const teamId = idOf(myTeam?._id);

    this.sub.textContent = myTeam?.canEditLineup
      ? 'Set who plays before each round starts'
      : 'Set by your captain or coach';

    if (!matches) {
      this.showEmpty(error || 'Loading lineups…');
      return;
    }

    const mine = matches
      .map(match => ({ match, team: (match.teams || []).find(t => idOf(t.teamId) === idOf(match.myTeamId ?? teamId)) }))
      .filter(x => x.team && x.team.lineup);
    const seen = new Set();
    for (const { match, team } of mine) {
      const id = idOf(match._id);
      seen.add(id);
      let entry = this.entries.get(id);
      if (!entry) {
        entry = { id, selected: null, notice: null, saving: false, sig: '', el: h('article', { class: 'tl-lu' }) };
        entry.el.addEventListener('keydown', (e) => {
          if (e.key === 'Escape' && entry.selected) {
            e.preventDefault();
            this.select(entry, null);
          }
        });
        this.entries.set(id, entry);
      }
      entry.round = roundsById.get(match.roundId) || null;
      this.absorb(entry, match, team);
    }
    for (const id of [...this.entries.keys()]) {
      if (!seen.has(id)) this.entries.delete(id);
    }

    if (!this.entries.size) {
      this.showEmpty(error || (rounds?.length
        ? 'Lineups appear here once the organizer assigns rooms for a round.'
        : 'No rounds have been scheduled yet.'));
      return;
    }

    const ordered = [...this.entries.values()].sort((a, b) => {
      const at = new Date(a.round?.startsAt).getTime() || 0;
      const bt = new Date(b.round?.startsAt).getTime() || 0;
      return at - bt || (a.match.room ?? 0) - (b.match.room ?? 0);
    });
    const current = ordered.filter(e => e.match.status !== 'finished');
    const earlier = ordered.filter(e => e.match.status === 'finished').reverse();
    placeChildren(this.current, current.map(e => e.el));
    placeChildren(this.earlierList, earlier.map(e => e.el));
    this.empty.hidden = true;
    this.current.hidden = !current.length;
    this.earlier.hidden = !earlier.length;
    this.earlierCount.textContent = String(earlier.length);
    // With nothing coming up, show the finished ones without a click.
    if (!current.length) this.earlier.open = true;
    if (error) this.announce(error);
  }

  showEmpty (text) {
    this.empty.textContent = text;
    this.empty.hidden = false;
    this.current.hidden = true;
    this.earlier.hidden = true;
  }

  /** Takes in the server's view of one match, keeping unsaved edits where it can. */
  absorb (entry, match, team) {
    const lineup = team.lineup || {};
    const seats = SEATS.map(s => idOf(lineup.seats?.[s - 1]?.rosterId));
    const saved = { seats, captainSeat: Number(lineup.captainSeat) || filledSeatsOf(seats)[0] || 1, auto: lineup.auto === true };
    const sig = JSON.stringify([match.status, match.room, team.table, saved, team.bench, match.canEditLineup, entry.round?.startsAt, entry.round?.name]);
    const wasLocked = entry.match && entry.match.status !== 'scheduled';
    const dirty = entry.draft && entry.saved && !sameDraft(entry.draft, entry.saved);

    entry.match = match;
    entry.team = team;
    entry.names = this.namesFor(team);
    if (sig === entry.sig) return;
    entry.sig = sig;

    const locked = match.status !== 'scheduled';
    if (dirty && locked && !wasLocked) {
      entry.notice = { kind: 'warning', text: 'This match has started, so its lineup is locked. Your unsaved changes were not applied.' };
      entry.draft = copyDraft(saved);
      entry.selected = null;
    } else if (dirty && !locked) {
      entry.notice = { kind: 'info', text: 'Someone else changed this lineup while you were editing. Saving replaces their version; Reset shows theirs.' };
    } else {
      entry.draft = copyDraft(saved);
      if (locked) entry.selected = null;
    }
    entry.saved = saved;
    this.renderCard(entry);
  }

  /** rosterId → name for everyone who could sit at this table. */
  namesFor (team) {
    const names = new Map();
    for (const seat of team.lineup?.seats || []) if (seat?.rosterId) names.set(idOf(seat.rosterId), seat.name);
    for (const b of team.bench || []) if (b?.rosterId) names.set(idOf(b.rosterId), b.name);
    for (const m of this.myTeam?.members || []) {
      if (m.role === 'player' && !names.has(idOf(m._id))) names.set(idOf(m._id), m.name);
    }
    return names;
  }

  /** Players in sign-up order (the team list), then anyone only the match knows about. */
  benchOf (entry) {
    const seated = new Set(entry.draft.seats.filter(Boolean));
    const order = [];
    const pushed = new Set();
    const push = id => {
      if (!id || pushed.has(id) || seated.has(id) || !entry.names.has(id)) return;
      pushed.add(id);
      order.push(id);
    };
    for (const m of this.myTeam?.members || []) if (m.role === 'player') push(idOf(m._id));
    for (const b of entry.team.bench || []) push(idOf(b?.rosterId));
    for (const id of entry.saved.seats) push(id);
    for (const id of entry.names.keys()) push(id);
    return order;
  }

  canEdit (entry) {
    if (entry.match.status !== 'scheduled') return false;
    return (entry.match.canEditLineup ?? this.myTeam?.canEditLineup) === true;
  }

  isDirty (entry) {
    return !sameDraft(entry.draft, entry.saved);
  }

  announce (text) {
    this.live.textContent = '';
    // A fresh text node so screen readers read it again even when unchanged.
    window.setTimeout(() => { this.live.textContent = text; }, 30);
  }

  nameOf (entry, id) {
    return entry.names.get(id) || 'Player';
  }

  // ── Editing ─────────────────────────────────────────────────────────────

  select (entry, selected, focusKey) {
    const before = entry.selected;
    entry.selected = selected;
    let key = focusKey;
    if (!key && !selected && before) key = before.type === 'seat' ? `seat-${before.seat}` : `bench-${before.id}`;
    this.renderCard(entry, key);
  }

  onSeat (entry, seat) {
    const sel = entry.selected;
    if (!sel) {
      this.select(entry, { type: 'seat', seat }, `seat-${seat}`);
      const id = entry.draft.seats[seat - 1];
      this.announce(id
        ? `Seat ${seat}, ${this.nameOf(entry, id)}, selected. Choose a bench player to sub in, or another seat to swap.`
        : `Empty seat ${seat} selected. Choose a bench player to sit here.`);
      return;
    }
    if (sel.type === 'seat' && sel.seat === seat) {
      this.select(entry, null, `seat-${seat}`);
      return;
    }
    this.move(entry, sel, { type: 'seat', seat });
  }

  onBench (entry, id) {
    const sel = entry.selected;
    if (sel?.type === 'seat') {
      this.move(entry, { type: 'bench', id }, { type: 'seat', seat: sel.seat });
      return;
    }
    if (sel?.type === 'bench' && sel.id === id) {
      this.select(entry, null, `bench-${id}`);
      return;
    }
    this.select(entry, { type: 'bench', id }, `bench-${id}`);
    this.announce(`${this.nameOf(entry, id)} selected. Choose the seat they should take.`);
  }

  /** Applies one move. source: seat or bench player; target: seat or the bench. */
  move (entry, source, target) {
    const d = copyDraft(entry.draft);
    let message = '';
    let focusKey = '';
    if (source.type === 'seat' && target.type === 'seat') {
      if (source.seat === target.seat) return this.select(entry, null);
      const a = d.seats[source.seat - 1];
      const b = d.seats[target.seat - 1];
      d.seats[source.seat - 1] = b;
      d.seats[target.seat - 1] = a;
      // The captaincy belongs to the person, so it moves with them.
      if (d.captainSeat === source.seat) d.captainSeat = target.seat;
      else if (d.captainSeat === target.seat) d.captainSeat = source.seat;
      message = b
        ? `${this.nameOf(entry, a)} and ${this.nameOf(entry, b)} swapped seats ${source.seat} and ${target.seat}.`
        : `${this.nameOf(entry, a)} moved to seat ${target.seat}.`;
      focusKey = `seat-${target.seat}`;
    } else if (source.type === 'bench' && target.type === 'seat') {
      const out = d.seats[target.seat - 1];
      d.seats[target.seat - 1] = source.id;
      message = out
        ? `${this.nameOf(entry, source.id)} subbed in for ${this.nameOf(entry, out)} in seat ${target.seat}.`
        : `${this.nameOf(entry, source.id)} now sits in seat ${target.seat}.`;
      if (d.captainSeat === target.seat && out) message += ` ${this.nameOf(entry, source.id)} is now captain.`;
      focusKey = `seat-${target.seat}`;
    } else if (source.type === 'seat' && target.type === 'bench') {
      const out = d.seats[source.seat - 1];
      if (!out) return this.select(entry, null);
      if (filledSeats(d).length <= 1) {
        entry.notice = { kind: 'warning', text: 'At least one seat has to be filled.' };
        this.select(entry, null, `seat-${source.seat}`);
        return;
      }
      d.seats[source.seat - 1] = null;
      const wasCaptain = d.captainSeat === source.seat;
      fixCaptain(d);
      message = `${this.nameOf(entry, out)} moved to the bench.`;
      if (wasCaptain) message += ` ${this.nameOf(entry, d.seats[d.captainSeat - 1])} is now captain.`;
      focusKey = `seat-${source.seat}`;
    } else {
      return this.select(entry, null);
    }
    fixCaptain(d);
    entry.draft = d;
    entry.selected = null;
    if (entry.notice?.kind !== 'info') entry.notice = null;
    this.renderCard(entry, focusKey);
    this.announce(message);
  }

  makeCaptain (entry, seat) {
    if (!entry.draft.seats[seat - 1] || entry.draft.captainSeat === seat) return;
    entry.draft = { ...copyDraft(entry.draft), captainSeat: seat };
    this.renderCard(entry, `cap-${seat}`);
    this.announce(`${this.nameOf(entry, entry.draft.seats[seat - 1])} is now captain.`);
  }

  reset (entry) {
    entry.draft = copyDraft(entry.saved);
    entry.selected = null;
    entry.notice = null;
    this.renderCard(entry, 'save');
    this.announce('Changes discarded.');
  }

  async save (entry) {
    if (entry.saving || !this.isDirty(entry)) return;
    if (!filledSeats(entry.draft).length) {
      entry.notice = { kind: 'warning', text: 'At least one seat has to be filled.' };
      this.renderCard(entry);
      return;
    }
    entry.saving = true;
    entry.notice = null;
    entry.selected = null;
    this.renderCard(entry, 'save');
    const body = { teamId: idOf(entry.team.teamId), seats: entry.draft.seats.map(id => id || null), captainSeat: entry.draft.captainSeat };
    try {
      const res = await api(`/${encodeURIComponent(this.tournamentId)}/matches/${encodeURIComponent(entry.id)}/lineup`, { method: 'PUT', body });
      const team = res?.match?.teams?.find(t => idOf(t.teamId) === idOf(entry.team.teamId));
      entry.saving = false;
      if (team?.lineup) {
        entry.draft = null;
        entry.sig = '';
        this.absorb(entry, { ...entry.match, ...res.match, canEditLineup: res.match.canEditLineup ?? entry.match.canEditLineup }, team);
      } else {
        entry.saved = { ...copyDraft(entry.draft), auto: false };
      }
      entry.notice = { kind: 'success', text: 'Lineup saved.' };
      this.renderCard(entry, 'save');
      this.announce('Lineup saved.');
      this.refresh?.().catch(() => {});
    } catch (err) {
      entry.saving = false;
      const draft = copyDraft(entry.draft);
      try { await this.refresh?.(); } catch (_e) { /* keep what we have */ }
      if (entry.match.status !== 'scheduled') {
        entry.draft = copyDraft(entry.saved);
        entry.notice = { kind: 'warning', text: 'The match started before your changes were saved, so they were not applied. Substitutions are only allowed before the round starts.' };
      } else {
        entry.draft = draft;
        entry.notice = { kind: 'danger', text: err.message || 'The lineup could not be saved.' };
      }
      this.renderCard(entry, 'save');
      this.announce(entry.notice.text);
    }
  }

  // ── Drag and drop (an extra on top of tap-to-select) ────────────────────

  dragSource (entry, source) {
    return {
      draggable: 'true',
      ondragstart: (e) => {
        this.drag = { entry, source };
        e.dataTransfer.effectAllowed = 'move';
        try { e.dataTransfer.setData(DRAG_TYPE, entry.id); } catch (_e) { /* old browsers */ }
        e.currentTarget.classList.add('tl-dragging');
      },
      ondragend: (e) => {
        e.currentTarget.classList.remove('tl-dragging');
        this.drag = null;
      }
    };
  }

  dropTarget (node, entry, target) {
    const accepts = () => this.drag && this.drag.entry === entry;
    node.addEventListener('dragover', (e) => {
      if (!accepts()) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      node.classList.add('tl-drop');
    });
    node.addEventListener('dragleave', (e) => {
      if (!node.contains(e.relatedTarget)) node.classList.remove('tl-drop');
    });
    node.addEventListener('drop', (e) => {
      node.classList.remove('tl-drop');
      if (!accepts()) return;
      e.preventDefault();
      const { source } = this.drag;
      this.drag = null;
      this.move(entry, source, target);
    });
  }

  // ── Rendering ───────────────────────────────────────────────────────────

  renderCard (entry, focusKey) {
    const { match, team, draft } = entry;
    const editable = this.canEdit(entry) && !entry.saving;
    const locked = match.status !== 'scheduled';
    const dirty = this.isDirty(entry);
    const state = locked ? 'locked' : this.canEdit(entry) ? 'editable' : 'readonly';
    const myId = idOf(this.myTeam?.myRosterId);
    const sel = entry.selected;
    const round = entry.round;
    const table = team.table || '?';

    const pills = h('div', { class: 'tl-lu-tags' },
      locked
        ? h('span', { class: 'tn-pill', dataset: { status: match.status === 'live' ? 'in-progress' : 'closed' }, text: match.status === 'live' ? 'Locked · live' : 'Final' })
        : state === 'editable'
          ? h('span', { class: 'tn-pill', dataset: { status: 'open' }, text: 'Open for changes' })
          : h('span', { class: 'tn-pill', text: 'View only' }),
      entry.saved.auto && !dirty && !locked && h('span', { class: 'tl-tag', title: 'Nobody has set this lineup yet', text: 'Default' }),
      dirty && h('span', { class: 'tl-tag', dataset: { kind: 'dirty' }, text: 'Unsaved' }));

    let note;
    if (locked) {
      note = match.status === 'live'
        ? 'Locked: this match is live. Substitutions are only allowed before the round starts.'
        : 'The lineup this match was played with.';
    } else if (state === 'editable') {
      note = 'Select a seat, then the player who should sit there: a bench player subs in, another seat swaps. Locks when the match starts.';
    } else {
      note = 'Your captain or coach sets the lineup. It locks when the match starts.';
    }
    const autoNote = entry.saved.auto && !dirty && !locked
      ? 'Default lineup: nobody has set this one, so the first four players in sign-up order sit and the team captain captains. It follows roster changes until someone saves a lineup.'
      : null;

    const seatsEl = h('ol', { class: 'tl-seats', 'aria-label': `Seats at table ${table}` },
      SEATS.map(seat => this.renderSeat(entry, seat, { editable, myId })));

    const benchIds = this.benchOf(entry);
    const benchTarget = editable && sel?.type === 'seat' && draft.seats[sel.seat - 1];
    const bench = h('div', { class: 'tl-bench', dataset: { target: String(Boolean(benchTarget)) } },
      h('div', { class: 'tl-bench-hdr' },
        h('span', { text: 'Bench' }),
        h('b', { text: String(benchIds.length) })),
      benchIds.length
        ? h('ul', { class: 'tl-bench-list' }, benchIds.map(id => h('li', null, this.renderChip(entry, id, { editable, myId }))))
        : h('p', { class: 'tl-bench-empty', text: 'Nobody on the bench.' }));
    if (editable) this.dropTarget(bench, entry, { type: 'bench' });

    let help = null;
    if (editable && sel) {
      const id = sel.type === 'seat' ? draft.seats[sel.seat - 1] : sel.id;
      const text = sel.type === 'seat'
        ? (id
            ? `Seat ${sel.seat} (${this.nameOf(entry, id)}): choose a bench player to sub in, or another seat to swap.`
            : `Empty seat ${sel.seat}: choose a bench player to sit here.`)
        : `${this.nameOf(entry, id)}: choose the seat they should take.`;
      help = h('div', { class: 'tl-lu-help' },
        h('span', { text }),
        h('span', { class: 'tl-lu-help-actions' },
          sel.type === 'seat' && id && h('button', {
            type: 'button',
            class: 'btn btn-sm btn-outline-secondary',
            text: 'Move to bench',
            onclick: () => this.move(entry, sel, { type: 'bench' })
          }),
          h('button', { type: 'button', class: 'btn btn-sm btn-link', text: 'Cancel', onclick: () => this.select(entry, null) })));
    }

    const notice = entry.notice && h('div', {
      class: `alert alert-${entry.notice.kind} tn-flash`,
      role: entry.notice.kind === 'danger' || entry.notice.kind === 'warning' ? 'alert' : 'status',
      text: entry.notice.text
    });

    let actions = null;
    if (this.canEdit(entry)) {
      const saveBtn = h('button', {
        type: 'button',
        class: 'btn btn-sm btn-primary',
        dataset: { focusKey: 'save' },
        onclick: () => this.save(entry)
      });
      if (entry.saving) {
        saveBtn.disabled = true;
        saveBtn.append(h('span', { class: 'spinner-border spinner-border-sm me-1', 'aria-hidden': 'true' }), 'Saving…');
      } else {
        saveBtn.textContent = 'Save lineup';
        saveBtn.disabled = !dirty;
      }
      const resetBtn = h('button', { type: 'button', class: 'btn btn-sm btn-outline-secondary', text: 'Reset', onclick: () => this.reset(entry) });
      resetBtn.disabled = !dirty || entry.saving;
      actions = h('div', { class: 'tl-lu-actions' },
        h('span', { class: 'tl-lu-status', text: dirty ? 'Unsaved changes' : (entry.saved.auto ? 'Default lineup in use' : 'Saved') }),
        resetBtn, saveBtn);
    }

    const card = clear(entry.el,
      h('header', { class: 'tl-lu-hdr' },
        h('div', { style: 'min-width: 0;' },
          h('h3', { class: 'tl-lu-title', text: round?.name || 'Round' }),
          h('div', { class: 'tl-lu-meta' },
            round && h('span', { text: formatDateTime(round.startsAt) }),
            h('span', { text: `Room ${match.room ?? '?'}` }))),
        pills),
      h('p', { class: 'tl-lu-note', text: note }),
      autoNote && h('p', { class: 'tl-lu-note tl-lu-auto', text: autoNote }),
      notice,
      h('div', { class: 'tl-table' },
        h('div', { class: 'tl-table-plate', 'aria-hidden': 'true' },
          h('small', { text: 'Table' }),
          h('span', { text: table })),
        seatsEl),
      help,
      bench,
      actions);
    card.dataset.state = state;
    card.dataset.selecting = String(Boolean(editable && sel));

    if (focusKey) {
      const target = card.querySelector(`[data-focus-key="${window.CSS.escape(focusKey)}"]`);
      if (target && !target.disabled) target.focus({ preventScroll: true });
      else if (focusKey === 'save') card.querySelector('.tl-seat-main')?.focus({ preventScroll: true });
    }
  }

  renderSeat (entry, seat, { editable, myId }) {
    const { draft } = entry;
    const id = draft.seats[seat - 1];
    const captain = Boolean(id) && draft.captainSeat === seat;
    const sel = entry.selected;
    const selected = sel?.type === 'seat' && sel.seat === seat;
    const isTarget = editable && sel && !selected;
    const name = id ? this.nameOf(entry, id) : 'Empty seat';
    const me = Boolean(id) && id === myId;
    const changed = id !== entry.saved.seats[seat - 1];

    const inner = [
      h('span', { class: 'tl-seat-num', 'aria-hidden': 'true', text: String(seat) }),
      h('span', { class: 'tl-seat-who' },
        h('span', { class: 'tl-seat-name', text: name }),
        h('span', { class: 'tl-seat-sub' },
          captain && h('span', { class: 'tl-cap-word', text: 'Captain' }),
          me && h('span', { class: 'tl-you', text: 'You' }),
          changed && editable && h('span', { class: 'tl-changed', text: 'Changed' })))
    ];

    const label = `Seat ${seat}: ${id ? name : 'empty'}${captain ? ', captain' : ''}${me ? ', you' : ''}.`;
    let main;
    if (editable) {
      main = h('button', {
        type: 'button',
        class: 'tl-seat-main',
        'aria-pressed': String(selected),
        'aria-label': label + (isTarget ? ' Select to place here.' : selected ? ' Selected.' : ' Select to change.'),
        dataset: { focusKey: `seat-${seat}` },
        onclick: () => this.onSeat(entry, seat),
        ...(id ? this.dragSource(entry, { type: 'seat', seat }) : {})
      }, inner);
    } else {
      main = h('div', { class: 'tl-seat-main', 'aria-label': label, role: 'group' }, inner);
    }

    const li = h('li', {
      class: 'tl-seat',
      dataset: { filled: String(Boolean(id)), captain: String(captain), selected: String(selected), me: String(me), target: String(Boolean(isTarget)) }
    },
    main,
    captain && h('span', { class: 'tl-cap-badge', title: 'Captain', 'aria-hidden': 'true', text: 'C' }),
    editable && id && !captain && h('button', {
      type: 'button',
      class: 'tl-cap-btn',
      dataset: { focusKey: `cap-${seat}` },
      'aria-label': `Make ${name} captain`,
      text: 'Make captain',
      onclick: () => this.makeCaptain(entry, seat)
    }));
    if (editable) this.dropTarget(li, entry, { type: 'seat', seat });
    return li;
  }

  renderChip (entry, id, { editable, myId }) {
    const name = this.nameOf(entry, id);
    const me = id === myId;
    const sel = entry.selected;
    const selected = sel?.type === 'bench' && sel.id === id;
    const content = [h('span', { text: name }), me && h('span', { class: 'tl-you', text: 'You' })];
    if (!editable) return h('span', { class: 'tl-chip', dataset: { me: String(me) } }, content);
    const target = sel?.type === 'seat';
    return h('button', {
      type: 'button',
      class: 'tl-chip',
      'aria-pressed': String(selected),
      'aria-label': `${name}${me ? ' (you)' : ''}, on the bench. ${target ? `Select to sub into seat ${sel.seat}.` : 'Select to choose a seat.'}`,
      dataset: { focusKey: `bench-${id}`, me: String(me), target: String(target) },
      onclick: () => this.onBench(entry, id),
      ...this.dragSource(entry, { type: 'bench', id })
    }, content);
  }
}

function filledSeatsOf (seats) {
  return SEATS.filter(s => seats[s - 1]);
}

/** Puts nodes into a container in order, moving only what is out of place (keeps focus). */
function placeChildren (container, nodes) {
  const current = [...container.children];
  if (current.length === nodes.length && current.every((n, i) => n === nodes[i])) return;
  for (const n of current) if (!nodes.includes(n)) n.remove();
  nodes.forEach((node, i) => {
    if (container.children[i] !== node) container.insertBefore(node, container.children[i] || null);
  });
}
