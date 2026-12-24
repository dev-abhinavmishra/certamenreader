/* global bootstrap */

import { avatarHTML } from '../utilities/avatar.js';
import { initSegmented, renderLoadError, renderLoading, showToast } from '../utilities/motion.js';
import { sanitizeHTML } from '../utilities/strings.js';
import { confirmDialog, count, esc, renderList, request, shortDate } from './ui.js';

const $ = id => document.getElementById(id);
const list = $('players-list');
const search = $('search-players');
const body = $('player-body');

let players = [];
let filter = 'all';
let current = null; // the player whose details are open

const FILTERS = {
  all: () => true,
  banned: p => !!p.ban,
  staff: p => p.admin || p.tournamentOrganizer
};
const EMPTY = { all: 'No players match that search.', banned: 'Nobody is banned.', staff: 'No admins or organizers match.' };
const BAN_LABELS = { account: 'Banned', leaderboard: 'Off leaderboards' };

const hasUsername = p => p.usernameSet === true;
const displayName = p => (hasUsername(p) ? p.username : p.name || p.email || p.username);

function badges (p) {
  return [
    p.ban && `<span class="c-chip admin-chip--banned">${BAN_LABELS[p.ban.scope] ?? 'Banned'}</span>`,
    p.admin && '<span class="c-chip admin-chip--staff">Admin</span>',
    !p.admin && p.tournamentOrganizer && '<span class="c-chip">Organizer</span>',
    p.deactivatedAt && '<span class="c-chip">Deleting account</span>'
  ].filter(Boolean).join('');
}

// ── List ────────────────────────────────────────────────────────────────────

function row (p) {
  const sub = [hasUsername(p) ? p.name : 'No username yet', p.email].filter(Boolean).map(esc).join(' · ');
  return `<button type="button" class="admin-row admin-row--button" data-player="${esc(p._id)}">
    <span class="admin-row__main">
      <span class="admin-row__title">${esc(displayName(p))}${badges(p)}</span>
      <span class="admin-row__sub">${sub}</span>
    </span>
    <span class="admin-row__aside">${p.createdAt ? `Joined ${esc(shortDate(p.createdAt))}` : ''}</span>
  </button>`;
}

function render () {
  const term = search.value.trim().toLowerCase();
  const matches = players.filter(p => FILTERS[filter](p) &&
    [p.username, p.name, p.email, p.googleId].some(value => String(value ?? '').toLowerCase().includes(term)));
  renderList(list, matches, { row, empty: term ? EMPTY.all : EMPTY[filter] });
}

export async function loadPlayers () {
  renderLoading(list, 'rows', 8);
  try {
    ({ users: players } = await request('/admin/api/users'));
    render();
  } catch {
    renderLoadError(list, { title: 'Could not load players', onRetry: loadPlayers });
  }
}

search.addEventListener('input', render);
initSegmented($('player-filter'), value => { filter = value; render(); });
list.addEventListener('click', event => {
  const button = event.target.closest('[data-player]');
  if (button) openPlayer(players.find(p => p._id === button.dataset.player));
});

// ── One player ──────────────────────────────────────────────────────────────

const tabs = initSegmented($('player-tabs'), showTab);
$('player-modal').addEventListener('shown.bs.modal', () => tabs.sync(true));

function openPlayer (player) {
  current = { player, loaded: {} };
  renderHead();
  tabs.setValue('overview', { silent: true });
  bootstrap.Modal.getOrCreateInstance($('player-modal')).show();
  showTab('overview');
}

function renderHead () {
  const { player } = current;
  $('player-title').textContent = displayName(player);
  $('player-meta').innerHTML = `${badges(player)}<span>${esc(player.email)}</span>`;
  renderBan();
}

/** Loads part of the player's record once. */
function record (path) {
  const { player, loaded } = current;
  loaded[path] ??= request(`/admin/api/users/${encodeURIComponent(player.username)}/${path}`);
  loaded[path].catch(() => { delete loaded[path]; });
  return loaded[path];
}

const TABS = {
  overview: { path: 'stats', draw: overview },
  buzzes: { path: 'buzzpoints', draw: data => questionList(data.buzzpoints, buzzCard, 'No correct buzzes recorded yet.', 'latest correct buzz', 'latest correct buzzes') },
  typed: { path: 'typed-answers', draw: typedAnswers },
  bonuses: { path: 'boni-records', draw: data => questionList(data.records, bonusCard, 'No bonuses recorded yet.', 'latest bonus', 'latest bonuses') },
  account: { draw: account }
};

async function showTab (name) {
  const opened = current;
  opened.tab = name;
  const { path, draw } = TABS[name];
  if (!path) return draw();

  renderLoading(body, 'rows', 4);
  try {
    const data = await record(path);
    // Another tab or player may have been opened while this loaded.
    if (current === opened && opened.tab === name) draw(data);
  } catch {
    if (current === opened && opened.tab === name) {
      renderLoadError(body, { title: 'Could not load this', onRetry: () => showTab(name) });
    }
  }
}

// ── Banning ─────────────────────────────────────────────────────────────────

function renderBan () {
  const { player } = current;
  const box = $('player-ban');
  if (player.ban) {
    const { scope, bannedBy, bannedAt, reason } = player.ban;
    box.innerHTML = `<div class="admin-banned">
      <div>
        <strong>${scope === 'account' ? 'Banned from the site' : 'Hidden from the leaderboards'}</strong>
        <span class="admin-muted">by ${esc(bannedBy)}, ${esc(shortDate(bannedAt))}</span>
        <p>${esc(reason)}</p>
      </div>
      <button type="button" class="btn btn-sm btn-outline-secondary" data-unban>Lift ban</button>
    </div>`;
  } else if (player.admin) {
    box.innerHTML = '';
  } else {
    box.innerHTML = `<div class="admin-ban-bar">
      <button type="button" class="btn btn-sm btn-outline-danger" data-ban-open>Ban player</button>
    </div>`;
  }
}

function openBanForm () {
  const box = $('player-ban');
  box.innerHTML = `<form class="admin-ban-form">
    <fieldset>
      <legend>Ban ${esc(displayName(current.player))}</legend>
      <label class="admin-choice">
        <input type="radio" name="scope" value="account" checked>
        <span><b>From the whole site</b><small>Signed out now, can't sign back in, and removed from the leaderboards.</small></span>
      </label>
      <label class="admin-choice">
        <input type="radio" name="scope" value="leaderboard">
        <span><b>From the leaderboards only</b><small>Can still practise and play, but their scores and profile are hidden.</small></span>
      </label>
    </fieldset>
    <label class="c-field">
      <span class="c-field__label">Reason</span>
      <textarea class="form-control" name="reason" rows="2" maxlength="500" required placeholder="What made you suspect cheating?"></textarea>
      <span class="c-field__hint">Only admins see this. Nothing is deleted, and you can lift the ban at any time.</span>
    </label>
    <p class="admin-form-error" role="alert" hidden></p>
    <div class="admin-ban-form__actions">
      <button type="button" class="btn btn-sm btn-outline-secondary" data-ban-cancel>Cancel</button>
      <button type="submit" class="btn btn-sm btn-danger">Ban player</button>
    </div>
  </form>`;
  box.querySelector('textarea').focus();
}

/** Redraws everything that shows this player after they change. */
function playerChanged () {
  renderHead();
  render();
  if (current.tab === 'account') account();
}

$('player-ban').addEventListener('click', async event => {
  if (event.target.closest('[data-ban-open]')) return openBanForm();
  if (event.target.closest('[data-ban-cancel]')) return renderBan();
  const unban = event.target.closest('[data-unban]');
  if (!unban) return;

  const { player } = current;
  unban.disabled = true;
  try {
    await request(`/admin/api/users/${player._id}/ban`, { method: 'DELETE' });
    delete player.ban;
    (player.banHistory ??= []).push({ action: 'unban', by: 'you', at: new Date() });
    playerChanged();
    showToast(`${displayName(player)} is no longer banned.`);
  } catch (err) {
    unban.disabled = false;
    showToast(err.message, { type: 'error' });
  }
});

$('player-ban').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.target;
  const { player } = current;
  const { scope, reason } = Object.fromEntries(new FormData(form));
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    const { ban } = await request(`/admin/api/users/${player._id}/ban`, { method: 'POST', body: { scope, reason } });
    player.ban = ban;
    (player.banHistory ??= []).push({ action: 'ban', scope: ban.scope, reason: ban.reason, by: ban.bannedBy, at: ban.bannedAt });
    playerChanged();
    showToast(scope === 'account' ? `${displayName(player)} is banned.` : `${displayName(player)} is off the leaderboards.`);
  } catch (err) {
    submit.disabled = false;
    const error = form.querySelector('.admin-form-error');
    error.textContent = err.message;
    error.hidden = false;
  }
});

// ── Overview ────────────────────────────────────────────────────────────────

const percent = share => (share === null || share === undefined ? '–' : `${Math.round(share * 100)}%`);

function signal (label, value, siteValue, hint) {
  return `<div class="dash-tile" title="${esc(hint)}">
    <div class="dash-tile-lbl">${label}</div>
    <div class="dash-tile-val">${value}</div>
    <div class="dash-tile-sub">${siteValue === null ? '' : `All players: ${siteValue}`}</div>
  </div>`;
}

function overview ({ tossupStats, bonusStats, signals }) {
  const { player, site } = signals;
  if (!player.played && !bonusStats.length) {
    body.innerHTML = '<div class="c-empty">This player hasn\'t played yet.</div>';
    return;
  }

  const tossupRows = tossupStats.map(s => `<tr>
    <th scope="row">${esc(s._id)}</th><td>${s.count}</td><td>${percent(s.numCorrect / s.count)}</td><td>${s.pptu.toFixed(2)}</td>
  </tr>`).join('');
  const bonusRows = bonusStats.map(s => `<tr>
    <th scope="row">${esc(s._id)}</th><td>${s.count}</td><td>${percent(s.parts ? s.partsCorrect / s.parts : null)}</td><td>${s.ppb.toFixed(2)}</td>
  </tr>`).join('');
  const table = (title, unit, rows) => (rows
    ? `<table class="stats-table admin-stats">
        <thead><tr><th scope="col">${title}</th><th scope="col">Heard</th><th scope="col">Correct</th><th scope="col">${unit}</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>`
    : '');

  body.innerHTML = `
    <div class="dash-tiles admin-signals">
      ${signal('Tossups correct', percent(player.accuracy), percent(site.accuracy), 'Share of tossups answered correctly')}
      ${signal('Heard before buzzing', percent(player.averageHeard), percent(site.averageHeard), 'How much of the question was read, on average, before a correct buzz')}
      ${signal('Very early buzzes', percent(player.earlyShare), percent(site.earlyShare), 'Share of correct buzzes made in the first fifth of the question')}
      ${signal('Rejected answers', player.rejected.toLocaleString(), null, 'Buzzes sent in as correct that the server marked wrong')}
    </div>
    <p class="admin-muted admin-signals__note">${count(player.played, 'tossup')} played${player.lastPlayed ? `, last on ${esc(shortDate(player.lastPlayed))}` : ''}. Strong players also buzz early, so read a few buzzes before deciding.</p>
    ${table('Tossups', 'Per tossup', tossupRows)}
    ${table('Bonuses', 'Per bonus', bonusRows)}`;
}

// ── Buzzes, typed answers and bonuses ───────────────────────────────────────

const categoryChip = r => `<span class="question-cat-badge cat-chip" data-cat="${esc(r.category)}">${esc(r.category || 'Unknown')}</span>`;
const where = r => [r.setName, r.multiplayer === undefined ? '' : r.multiplayer ? 'Multiplayer' : 'Singleplayer', shortDate(r.recordedAt)]
  .filter(Boolean).map(esc).join(' · ');
const answer = html => `<div class="admin-play__answer"><b>Answer</b> ${html ? sanitizeHTML(html) : 'Not recorded'}</div>`;

function play (record, { tag = '', content }) {
  return `<article class="admin-play">
    <header>${categoryChip(record)}${tag}<span class="admin-play__where">${where(record)}</span></header>
    ${content}
  </article>`;
}

function buzzCard (r) {
  const text = String(r.questionText ?? '');
  const at = r.buzzpointIndex;
  const heard = text ? `<span class="c-chip">Heard ${Math.round((at / text.length) * 100)}%</span>` : '';
  return play(r, {
    tag: heard,
    content: `<p class="admin-play__question">${esc(text.slice(0, at))}<mark>buzz</mark><span class="admin-play__unread">${esc(text.slice(at))}</span></p>
      ${r.givenAnswer ? `<div><b>Typed</b> “${esc(r.givenAnswer)}”</div>` : ''}
      ${answer(r.answerText)}`
  });
}

function typedCard (r) {
  const right = r.isCorrect === true;
  return play(r, {
    tag: `<span class="c-chip ${right ? 'admin-chip--right' : 'admin-chip--wrong'}">${right ? 'Marked right' : 'Marked wrong'}</span>`,
    content: `<div><b>Typed</b> “${esc(r.givenAnswer)}”</div>${answer(r.answerText)}`
  });
}

function bonusCard (r) {
  const points = Array.isArray(r.pointsPerPart) ? r.pointsPerPart : [];
  const answers = Array.isArray(r.answers) ? r.answers : [];
  const parts = (r.parts ?? []).map((text, i) => `<li class="${points[i] > 0 ? 'is-right' : 'is-wrong'}">
    ${esc(text)}
    <div class="admin-play__answer"><b>${points[i] > 0 ? 'Got' : 'Missed'}</b> ${sanitizeHTML(answers[i] || '')}</div>
  </li>`).join('');
  return play(r, {
    tag: `<span class="c-chip">${points.filter(p => p > 0).length} of ${r.parts?.length ?? 0} parts</span>`,
    content: `${r.leadin ? `<p class="admin-play__question">${esc(r.leadin)}</p>` : ''}<ol class="admin-play__parts">${parts}</ol>`
  });
}

function questionList (records, card, empty, noun, plural) {
  body.innerHTML = `${records.length ? `<p class="admin-muted">${count(records.length, noun, plural)}</p>` : ''}<div class="admin-plays"></div>`;
  renderList(body.querySelector('.admin-plays'), records, { row: card, empty, pageSize: 15 });
}

function typedAnswers ({ records }) {
  const wrong = records.filter(r => r.isCorrect !== true);
  body.innerHTML = `<div class="admin-toolbar admin-toolbar--tight">
      <div class="m-segmented" role="tablist" aria-label="Show">
        <button type="button" role="tab" class="m-segmented__btn is-active" data-value="all" aria-selected="true">All ${records.length}</button>
        <button type="button" role="tab" class="m-segmented__btn" data-value="wrong" aria-selected="false">Wrong ${wrong.length}</button>
        <button type="button" role="tab" class="m-segmented__btn" data-value="right" aria-selected="false">Right ${records.length - wrong.length}</button>
      </div>
    </div>
    <div class="admin-plays"></div>`;
  const draw = value => renderList(body.querySelector('.admin-plays'),
    value === 'all' ? records : value === 'wrong' ? wrong : records.filter(r => r.isCorrect === true),
    { row: typedCard, empty: 'No typed answers here.', pageSize: 15 });
  initSegmented(body.querySelector('.m-segmented'), draw);
  draw('all');
}

// ── Account ─────────────────────────────────────────────────────────────────

function account () {
  const { player } = current;
  const fact = (label, value) => (value ? `<div class="c-row"><span class="c-row__label">${label}</span><span class="c-row__value">${value}</span></div>` : '');
  const role = (name, label, hint, on, disabled = false) => `<button type="button" class="c-row" role="switch" data-role="${name}" aria-checked="${on}"${disabled ? ' disabled' : ''}>
      <span class="c-row__label">${label}<span class="c-row__hint">${hint}</span></span>
      <span class="c-switch" aria-hidden="true"></span>
    </button>`;
  const history = (player.banHistory ?? []).toReversed().map(h => `<li>
      ${h.action === 'unban' ? 'Ban lifted' : h.scope === 'leaderboard' ? 'Taken off the leaderboards' : 'Banned'} by ${esc(h.by)}, ${esc(shortDate(h.at))}
      ${h.reason ? `<span class="admin-muted">${esc(h.reason)}</span>` : ''}
    </li>`).join('');

  body.innerHTML = `
    <h3 class="c-head c-head--compact">Roles</h3>
    ${role('admin', 'Admin', player.ban ? 'Lift the ban first.' : 'Can use this console, ban players and edit questions.', !!player.admin, !!player.ban)}
    ${role('organizer', 'Tournament organizer', player.admin ? 'Admins can already manage every tournament.' : 'No effect during the beta: only admins can open tournaments.', !!(player.admin || player.tournamentOrganizer), !!player.admin)}
    ${player.picture
      ? `<h3 class="c-head c-head--compact admin-section">Profile picture</h3>
        <div class="admin-picture">
          ${avatarHTML('profile-avatar', displayName(player), player.picture)}
          <button type="button" class="btn btn-sm btn-outline-danger" data-remove-picture>Remove picture</button>
        </div>`
      : ''}
    <h3 class="c-head c-head--compact admin-section">Details</h3>
    ${hasUsername(player) && !player.ban ? fact('Public profile', `<a href="/user/profile/${encodeURIComponent(player.username)}" target="_blank" rel="noopener">Open</a>`) : ''}
    ${fact('Name', esc(player.name))}
    ${fact('Email', esc(player.email) + (player.verifiedEmail ? '' : ' (not verified)'))}
    ${fact('Joined', esc(shortDate(player.createdAt)))}
    ${fact('Google ID', esc(player.googleId))}
    ${history ? `<h3 class="c-head c-head--compact admin-section">Ban history</h3><ul class="admin-history">${history}</ul>` : ''}`;
}

const ROLES = {
  admin: {
    field: 'admin',
    path: 'set-admin',
    body: on => ({ isAdmin: on }),
    ask: (who, on) => (on
      ? { title: `Make ${who} an admin?`, body: 'They will be able to ban players, edit questions and give other people admin access.', action: 'Make admin' }
      : { title: `Remove ${who} as an admin?`, body: 'They will lose access to this console.', action: 'Remove admin', danger: true })
  },
  organizer: {
    field: 'tournamentOrganizer',
    path: 'set-tournament-organizer',
    body: on => ({ tournamentOrganizer: on }),
    ask: (who, on) => (on
      ? { title: `Make ${who} an organizer?`, body: 'They will be able to create tournaments and manage the ones they organize.', action: 'Make organizer' }
      : { title: `Remove ${who} as an organizer?`, body: 'They can no longer create or manage tournaments. Their tournaments stay, and admins can still manage them.', action: 'Remove organizer', danger: true })
  }
};

body.addEventListener('click', async event => {
  const button = event.target.closest('[data-remove-picture]');
  if (!button) return;
  const { player } = current;
  if (!(await confirmDialog({
    title: `Remove ${displayName(player)}'s picture?`,
    body: 'The picture is deleted and their initial shows instead. They can upload another one.',
    action: 'Remove picture',
    danger: true
  }))) return;
  button.disabled = true;
  try {
    await request(`/admin/api/users/${player._id}/picture`, { method: 'DELETE' });
    delete player.picture;
    if (current?.player === player) playerChanged();
    showToast(`${displayName(player)}'s picture is removed.`);
  } catch (err) {
    button.disabled = false;
    showToast(err.message, { type: 'error' });
  }
});

body.addEventListener('click', async event => {
  const button = event.target.closest('[data-role]');
  if (!button) return;
  const { player } = current;
  const role = ROLES[button.dataset.role];
  const on = !player[role.field];
  if (!(await confirmDialog(role.ask(displayName(player), on)))) return;
  button.disabled = true;
  try {
    await request(`/admin/api/users/${player._id}/${role.path}`, { method: 'POST', body: role.body(on) });
    player[role.field] = on;
    if (current?.player === player) playerChanged();
  } catch (err) {
    button.disabled = false;
    showToast(err.message, { type: 'error' });
  }
});
