// The buzzer display for a team room: up to three tables (A, B, C) along the
// bottom of the screen, each with four numbered seats and a buzzer lamp in
// front of every seat, the way a certamen room looks from the moderator's
// chair. Whoever buzzes lights up: their lamp, a big "B3" flag over it and
// their table.
//
// Self-contained: it owns the DOM inside `root` and knows nothing about the
// websocket. room.js calls render() with the latest `room` snapshot (the
// truth) and the cue*() methods for the moments that deserve animation on top
// of it (a buzz, an answer's verdict, a defer, a score change).
//
// Styles live in room.css under "tables".

const SEATS = [1, 2, 3, 4];
const FLASH_MS = 1400;
const POP_MS = 700;

function make (tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function ordinal (n) {
  return ['', '1st', '2nd', '3rd'][n] || `${n}th`;
}

function sameSeat (a, table, seat) {
  return Boolean(a) && a.table === table && Number(a.seat) === Number(seat);
}

/**
 * @param {HTMLElement} root
 * @returns {{
 *   render: (view: object) => void,
 *   cueBuzz: (table: string, seat: number) => void,
 *   cueVerdict: (table: string, seat: number, result: string) => void,
 *   cueDefer: (table: string, to: number) => void,
 *   cueLockout: (table: string, seat: number) => void,
 *   clearLit: () => void
 * }}
 */
export function createTables (root) {
  const built = new Map(); // table letter -> { el, seats: Map(seat -> parts), ... }
  let order = '';
  const timers = new WeakMap();

  root.classList.add('rt-tables');
  root.setAttribute('role', 'region');
  root.setAttribute('aria-label', 'Tables');

  function later (node, key, ms, fn) {
    let map = timers.get(node);
    if (!map) timers.set(node, (map = {}));
    clearTimeout(map[key]);
    map[key] = setTimeout(fn, ms);
  }

  function restartAnimation (node, attr, value) {
    // Removing and re-adding an attribute in the same frame does not restart
    // a CSS animation; force a style flush in between.
    node.removeAttribute(attr);
    void node.offsetWidth; // eslint-disable-line no-void
    node.setAttribute(attr, value);
  }

  function buildTable (letter) {
    const el = make('section', 'rt-table');
    el.dataset.table = letter;

    const top = make('div', 'rt-top');
    const seatList = make('ol', 'rt-seats');
    const marker = make('span', 'rt-marker', 'Answering');
    marker.setAttribute('aria-hidden', 'true');
    const seats = new Map();
    for (const n of SEATS) {
      const li = make('li', 'rt-seat');
      li.dataset.seat = String(n);
      const flag = make('span', 'rt-flag', `${letter}${n}`);
      flag.setAttribute('aria-hidden', 'true');
      const lamp = make('span', 'rt-lamp');
      lamp.setAttribute('aria-hidden', 'true');
      const num = make('span', 'rt-num', n);
      lamp.append(num);
      const plate = make('span', 'rt-plate');
      const name = make('span', 'rt-name');
      const tags = make('span', 'rt-tags');
      plate.append(name, tags);
      li.append(flag, lamp, plate);
      seatList.append(li);
      seats.set(n, { li, flag, lamp, name, tags });
    }
    seatList.append(marker);
    top.append(seatList);

    const skirt = make('div', 'rt-skirt');
    const letterEl = make('span', 'rt-letter', letter);
    letterEl.setAttribute('aria-hidden', 'true');
    const team = make('span', 'rt-team');
    const chips = make('span', 'rt-chips');
    const score = make('span', 'rt-score', '0');
    skirt.append(letterEl, team, chips, score);

    const bench = make('p', 'rt-bench');
    bench.hidden = true;

    el.append(top, skirt, bench);
    return { el, seats, marker, team, chips, score, bench, lastScore: null };
  }

  function ensureBuilt (tables) {
    const letters = tables.map(t => t.table).join('');
    if (letters === order) return;
    order = letters;
    built.clear();
    root.replaceChildren();
    for (const t of tables) {
      const parts = buildTable(t.table);
      built.set(t.table, parts);
      root.append(parts.el);
    }
    root.dataset.count = String(tables.length);
  }

  function chip (text, kind) {
    const c = make('span', 'rt-chip', text);
    if (kind) c.dataset.kind = kind;
    return c;
  }

  /**
   * @param {object} view
   * @param {Array} view.tables       snapshot.tables
   * @param {string} view.phase
   * @param {string|null} view.kind   'tossup' | 'bonus' | null
   * @param {{table, seat}|null} view.buzz
   * @param {{table, seat}|null} view.answerer
   * @param {string|null} view.bonusTable
   * @param {{table, seat}|null} view.you  the viewer's seat, if seated
   * @param {string|null} view.yourTable   the viewer's team's table, seated or not
   * @param {boolean} view.showBench
   * @param {object} [view.places]   { A: 1, ... } once finished
   */
  function render (view) {
    const tables = Array.isArray(view.tables) ? view.tables : [];
    ensureBuilt(tables);
    const bonusPhase = view.kind === 'bonus' && /^bonus-/.test(view.phase || '');
    const tossupPhase = view.phase === 'answering' || view.phase === 'reading' || view.phase === 'buzz-window';
    const lobby = view.phase === 'lobby';
    // Lock-outs last for one question; outside questions they mean nothing.
    const inQuestion = tossupPhase || bonusPhase || view.phase === 'between';
    const challenge = view.phase === 'challenge-window' || view.phase === 'challenge-review';

    for (const t of tables) {
      const parts = built.get(t.table);
      if (!parts) continue;
      const { el } = parts;
      const mine = view.yourTable === t.table;
      const buzzedHere = tossupPhase && view.buzz && view.buzz.table === t.table;
      const bonusHere = bonusPhase && view.bonusTable === t.table;
      const out = Boolean(t.lockedOut) && tossupPhase && !buzzedHere;

      el.dataset.mine = String(mine);
      el.dataset.lit = buzzedHere ? 'buzz' : bonusHere ? 'bonus' : '';
      el.dataset.out = String(out);
      el.dataset.place = view.places?.[t.table] ? String(view.places[t.table]) : '';

      parts.team.textContent = t.name || `Table ${t.table}`;
      const score = Number(t.score) || 0;
      if (parts.lastScore !== null && score !== parts.lastScore) {
        parts.score.dataset.dir = score > parts.lastScore ? 'up' : 'down';
        restartAnimation(parts.score, 'data-bump', 'true');
        later(parts.score, 'bump', 1200, () => parts.score.removeAttribute('data-bump'));
      }
      parts.lastScore = score;
      parts.score.textContent = String(score);

      const chips = [];
      if (view.places?.[t.table]) chips.push(chip(ordinal(view.places[t.table]), `place-${view.places[t.table]}`));
      if (out) chips.push(chip('Out this tossup', 'out'));
      if (bonusHere) chips.push(chip('Bonus', 'bonus'));
      if (challenge && t.done) chips.push(chip('Done', 'done'));
      if (mine) chips.push(chip(view.you ? 'Your table' : 'Your team', 'mine'));
      parts.chips.replaceChildren(...chips);

      const seats = Array.isArray(t.seats) ? t.seats : [];
      let answerIndex = -1;
      let seatedCount = 0;
      let presentCount = 0;
      for (const n of SEATS) {
        const s = seats[n - 1] || null;
        const p = parts.seats.get(n);
        const { li } = p;
        const isYou = sameSeat(view.you, t.table, n);
        const isBuzz = buzzedHere && Number(view.buzz.seat) === n;
        const isAnswerer = bonusHere && sameSeat(view.answerer, t.table, n);
        if (isAnswerer) answerIndex = n - 1;
        if (s) seatedCount += 1;
        if (s?.connected) presentCount += 1;

        li.dataset.state = !s ? 'empty' : s.connected ? 'present' : 'offline';
        li.dataset.you = String(isYou);
        li.dataset.captain = String(Boolean(s) && Number(t.captainSeat) === n);
        li.dataset.locked = String(Boolean(s?.lockedOut) && !s?.disqualified && inQuestion);
        li.dataset.dq = String(Boolean(s?.disqualified));
        li.dataset.answering = String(isAnswerer);
        // A cue may have lit this seat ahead of the snapshot; the snapshot
        // only ever turns the light on here, the next render turns it off.
        if (isBuzz) li.dataset.lit = 'true';
        else if (!li.dataset.flash) li.dataset.lit = 'false';

        p.name.textContent = s ? (s.name || 'Player') : 'Empty seat';
        const tags = [];
        if (s && Number(t.captainSeat) === n) tags.push(make('abbr', 'rt-cap', 'C'));
        if (isYou) tags.push(make('span', 'rt-you', 'You'));
        if (s?.disqualified) tags.push(make('span', 'rt-tag', 'DQ'));
        else if (s?.lockedOut && inQuestion) tags.push(make('span', 'rt-tag', 'Out'));
        else if (s && !s.connected) tags.push(make('span', 'rt-tag', lobby ? 'Not here' : 'Offline'));
        for (const tag of tags) if (tag.className === 'rt-cap') tag.title = 'Captain';
        p.tags.replaceChildren(...tags);

        const label = [`Seat ${t.table}${n}`];
        if (!s) label.push('empty');
        else {
          label.push(s.name || 'Player');
          if (Number(t.captainSeat) === n) label.push('captain');
          if (isYou) label.push('you');
          if (!s.connected) label.push('not connected');
          if (s.disqualified) label.push('disqualified');
          else if (s.lockedOut && inQuestion) label.push('locked out of this question');
          if (isBuzz) label.push('buzzed, answering');
          if (isAnswerer) label.push('answering the bonus');
        }
        li.setAttribute('aria-label', label.join(', '));
      }

      parts.marker.hidden = answerIndex < 0;
      if (answerIndex >= 0) parts.marker.style.setProperty('--i', String(answerIndex));

      const label = [`Table ${t.table}`, t.name || '', `${score} points`];
      if (lobby) label.push(`${presentCount} of ${seatedCount} seated players here`);
      if (out) label.push('out on this tossup');
      if (bonusHere) label.push('answering the bonus');
      el.setAttribute('aria-label', label.filter(Boolean).join(', '));

      const bench = Array.isArray(t.bench) ? t.bench : [];
      parts.bench.hidden = !view.showBench || !bench.length;
      if (!parts.bench.hidden) {
        const items = bench.map(b => {
          const item = make('span', 'rt-benchee', b.name || 'Member');
          item.dataset.connected = String(Boolean(b.connected));
          item.title = `${b.role === 'coach' ? 'Coach' : 'Substitute'}${b.connected ? ', here' : ', not here'}`;
          if (b.role === 'coach') item.append(make('small', null, ' coach'));
          return item;
        });
        parts.bench.replaceChildren(make('span', 'rt-bench-label', 'Bench'), ...items);
      }
    }
  }

  function seatParts (table, seat) {
    return built.get(table)?.seats.get(Number(seat)) || null;
  }

  function clearLit () {
    for (const parts of built.values()) {
      parts.el.dataset.lit = parts.el.dataset.lit === 'buzz' ? '' : parts.el.dataset.lit;
      for (const p of parts.seats.values()) {
        if (!p.li.dataset.flash) p.li.dataset.lit = 'false';
      }
    }
  }

  // Someone buzzed: light their lamp and table at once and pop them.
  function cueBuzz (table, seat) {
    const parts = built.get(table);
    const p = seatParts(table, seat);
    if (!parts || !p) return;
    for (const other of built.values()) {
      if (other !== parts && other.el.dataset.lit === 'buzz') other.el.dataset.lit = '';
      for (const q of other.seats.values()) if (q !== p && !q.li.dataset.flash) q.li.dataset.lit = 'false';
    }
    parts.el.dataset.lit = 'buzz';
    p.li.dataset.lit = 'true';
    restartAnimation(p.li, 'data-pop', 'true');
    restartAnimation(parts.el, 'data-pop', 'true');
    later(p.li, 'pop', POP_MS, () => p.li.removeAttribute('data-pop'));
    later(parts.el, 'pop', POP_MS, () => parts.el.removeAttribute('data-pop'));
  }

  // The answer was judged: the light resolves to a correct or incorrect flash.
  function cueVerdict (table, seat, result) {
    const p = seatParts(table, seat);
    const parts = built.get(table);
    if (!p || !parts) return;
    const verdict = result === 'correct' ? 'correct' : 'incorrect';
    p.li.dataset.lit = 'true';
    restartAnimation(p.li, 'data-flash', verdict);
    restartAnimation(parts.el, 'data-flash', verdict);
    later(p.li, 'flash', FLASH_MS, () => {
      p.li.removeAttribute('data-flash');
      // Unless a later render lit it again, the lamp goes out with the flash.
      if (parts.el.dataset.lit !== 'buzz') p.li.dataset.lit = 'false';
    });
    later(parts.el, 'flash', FLASH_MS, () => parts.el.removeAttribute('data-flash'));
  }

  // The bonus answer moved to another seat: slide the marker there.
  function cueDefer (table, to) {
    const parts = built.get(table);
    if (!parts) return;
    const n = Number(to);
    if (!SEATS.includes(n)) return;
    parts.marker.hidden = false;
    parts.marker.style.setProperty('--i', String(n - 1));
    for (const [seat, p] of parts.seats) p.li.dataset.answering = String(seat === n);
    const p = seatParts(table, n);
    if (p) {
      restartAnimation(p.li, 'data-pop', 'true');
      later(p.li, 'pop', POP_MS, () => p.li.removeAttribute('data-pop'));
    }
  }

  function cueLockout (table, seat) {
    const p = seatParts(table, seat);
    if (!p) return;
    p.li.dataset.locked = 'true';
  }

  return { render, cueBuzz, cueVerdict, cueDefer, cueLockout, clearLit };
}
