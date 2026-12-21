import account from '../accounts.js';
import { clearLoadingTimer, renderLoadError, renderLoading } from '../utilities/motion.js';
import {
  api, h, clear, flash, setBusy, statusPill, modeLabel,
  formatDateTime, plural
} from './shared.js';

const listEl = document.getElementById('tn-list');

const GROUPS = [
  { role: 'organizer', title: 'Organizing', organizersOnly: true, empty: "You haven't created a tournament yet. Use the form to start one." },
  { role: 'player', title: 'Playing', empty: "You aren't in any tournaments yet. Paste an invite link to join an individual tournament; team tournaments appear here once you sign in with the email you used on their sign-up form." },
  { role: 'admin', title: 'All other tournaments', adminOnly: true, empty: 'No other tournaments on the site.' }
];

function tournamentItem (t) {
  const id = encodeURIComponent(t._id);
  const lobby = `/tournaments/${id}`;
  const staff = t.role === 'organizer' || t.role === 'admin';
  const next = t.nextRound;

  const team = t.format === 'team';
  const meta = h('div', { class: 'tn-item-meta' },
    t.role !== 'organizer' && h('span', null, 'Organizer ', h('b', { text: t.organizer || '—' })),
    h('span', { text: plural(t.roundCount ?? 0, 'round') }),
    team
      ? Number.isFinite(t.teamCount) && h('span', { text: plural(t.teamCount, 'team') })
      : h('span', { text: plural(t.playerCount ?? 0, 'player') }),
    h('span', { text: modeLabel(t.mode) + ' mode' }),
    next
      ? h('span', null, 'Next: ', h('b', { text: next.name || 'Round' }), ' · ', formatDateTime(next.startsAt))
      : (t.status !== 'closed' && h('span', { text: 'No upcoming rounds' })));

  const description = t.description
    ? h('div', { class: 'tn-item-meta', style: 'color: var(--ink-dim);' }, h('span', { text: truncate(t.description, 160) }))
    : null;

  return h('div', { class: 'tn-item' },
    h('div', { style: 'min-width: 0; display: flex; flex-direction: column; gap: 0.3rem;' },
      h('div', { class: 'tn-item-title' },
        h('a', { href: lobby, text: t.name || 'Untitled tournament' }),
        formatBadge(t.format),
        statusPill(t.status)),
      description,
      meta),
    h('div', { class: 'tn-item-actions' },
      staff && h('a', { class: 'btn btn-sm btn-primary', href: `${lobby}/manage`, text: 'Manage' }),
      h('a', { class: `btn btn-sm ${staff ? 'btn-outline-secondary' : 'btn-primary'}`, href: lobby, text: staff ? 'Lobby' : 'Open' })));
}

function formatBadge (format) {
  const team = format === 'team';
  return h('span', {
    class: 'tl-format',
    dataset: { format: team ? 'team' : 'individual' },
    title: team ? 'Team tournament: three teams to a room, live' : 'Individual tournament: each player plays alone',
    text: team ? 'Team' : 'Individual'
  });
}

function truncate (text, n) {
  const s = String(text);
  return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s;
}

function sortTournaments (a, b) {
  // Upcoming rounds first (soonest first), then open before draft before closed, then name.
  const at = a.nextRound ? new Date(a.nextRound.startsAt).getTime() : Infinity;
  const bt = b.nextRound ? new Date(b.nextRound.startsAt).getTime() : Infinity;
  if (at !== bt) return at - bt;
  const order = { open: 0, draft: 1, closed: 2 };
  const diff = (order[a.status] ?? 3) - (order[b.status] ?? 3);
  if (diff) return diff;
  return String(a.name || '').localeCompare(String(b.name || ''));
}

async function loadList () {
  renderLoading(listEl, 'tournament-cards', 3, { slowText: 'Still loading your tournaments…' });
  let data;
  try {
    data = await api('');
    clearLoadingTimer(listEl);
  } catch (err) {
    renderLoadError(listEl, {
      title: 'Could not load your tournaments',
      message: err?.message || 'Check your connection and try again.',
      onRetry: loadList
    });
    return;
  }

  // Only admins and tournament organizers create tournaments; everyone else
  // sees a note saying who to ask instead of the form.
  const canCreate = data.canCreate === true;
  document.getElementById('create-card').hidden = !canCreate;
  document.getElementById('organize-note').hidden = canCreate;

  const tournaments = Array.isArray(data.tournaments) ? data.tournaments : [];
  const sections = [];
  for (const group of GROUPS) {
    if (group.adminOnly && !data.isAdmin) continue;
    if (group.organizersOnly && !canCreate) continue;
    const items = tournaments.filter(t => t.role === group.role).sort(sortTournaments);
    if (group.adminOnly && items.length === 0) continue;
    sections.push(h('section', { class: 'tn-group', style: 'margin-bottom: 1.4rem;' },
      h('h2', { class: 'tn-section-title' }, group.title, h('b', { text: String(items.length) })),
      items.length
        ? h('div', { class: 'tn-list' }, items.map(tournamentItem))
        : h('div', { class: 'tn-card empty-state', text: group.empty })));
  }
  clear(listEl, sections);
}

// ── Join ──────────────────────────────────────────────────────────────────

// Accepts a full invite URL ("https://host/tournaments/<id>?code=<code>"), a
// path ("/tournaments/<id>?code=…"), "<id> <code>", or a bare id with the
// code in the second field.
export function parseJoinInput (linkValue, codeValue) {
  const raw = String(linkValue || '').trim();
  let code = String(codeValue || '').trim();
  let id = '';
  if (!raw) return { id, code };

  let url = null;
  if (/^https?:\/\//i.test(raw) || raw.startsWith('/') || /\/tournaments\//.test(raw)) {
    try {
      url = new URL(raw.startsWith('http') || raw.startsWith('/') ? raw : 'https://' + raw, window.location.origin);
    } catch (_e) {
      url = null;
    }
  }

  if (url) {
    const match = url.pathname.match(/\/tournaments\/([^/?#]+)/);
    if (match) id = decodeURIComponent(match[1]);
    code = url.searchParams.get('code') || code;
  } else {
    const parts = raw.split(/[\s,]+/).filter(Boolean);
    if (parts[0] && parts[0].includes('?code=')) {
      const [first, rest] = parts[0].split('?code=');
      id = first;
      code = rest || code;
    } else {
      id = parts[0] || '';
      if (parts[1]) code = parts[1];
    }
  }
  return { id: id.trim(), code: code.trim() };
}

document.getElementById('join-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const errorBox = document.getElementById('join-error');
  const { id, code } = parseJoinInput(
    document.getElementById('join-link').value,
    document.getElementById('join-code').value
  );
  if (!id || ['manage', 'play'].includes(id)) {
    flash(errorBox, 'danger', 'Paste the invite link your organizer sent, or enter the tournament ID.');
    return;
  }
  // Tournament ids are 24-character MongoDB ObjectIds.
  if (!/^[0-9a-f]{24}$/i.test(id)) {
    flash(errorBox, 'danger', "That doesn't look like a tournament link. Check that you copied all of it.");
    return;
  }
  flash(errorBox, null);
  const target = `/tournaments/${encodeURIComponent(id)}` + (code ? `?code=${encodeURIComponent(code)}` : '');
  window.location.href = target;
});

// ── Create ────────────────────────────────────────────────────────────────

document.getElementById('create-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errorBox = document.getElementById('create-error');
  const btn = document.getElementById('create-btn');
  const name = document.getElementById('create-name').value.trim();
  const description = document.getElementById('create-description').value.trim();
  const mode = document.querySelector('input[name="create-mode"]:checked')?.value || 'text';
  const format = document.querySelector('input[name="create-format"]:checked')?.value === 'team' ? 'team' : 'individual';

  if (!name) {
    flash(errorBox, 'danger', 'Give the tournament a name.');
    document.getElementById('create-name').focus();
    return;
  }

  flash(errorBox, null);
  setBusy(btn, true, 'Creating…');
  try {
    const { tournament } = await api('', { method: 'POST', body: { name, description, mode, answerMode: mode, format } });
    if (!tournament || !tournament._id) throw new Error('The tournament was created but the server did not return it. Refresh the page.');
    window.location.href = `/tournaments/${encodeURIComponent(tournament._id)}/manage`;
  } catch (err) {
    flash(errorBox, 'danger', err.message);
    setBusy(btn, false);
  }
});

// The next-step hint depends on the format: team rosters come from a sign-up form.
const HINTS = {
  team: "You'll schedule rounds and import the roster from your Google Form sign-up sheet on the next page. Players join by signing in with the email they gave on the form. Tournaments start as drafts, hidden from players until you open them. Only your private uploaded sets can be used.",
  individual: "You'll pick sets and schedule rounds on the next page. Tournaments start as drafts, hidden from players until you open them. Only your private uploaded sets can be used."
};
function updateCreateHint () {
  const format = document.querySelector('input[name="create-format"]:checked')?.value === 'team' ? 'team' : 'individual';
  document.getElementById('create-hint').textContent = HINTS[format];
}
for (const input of document.querySelectorAll('input[name="create-format"]')) {
  input.addEventListener('change', updateCreateHint);
}
updateCreateHint();

// Say which account is signed in, since team rosters match on its email.
async function showAccount () {
  const el = document.getElementById('join-account');
  let username = null;
  let email = null;
  try {
    username = await account.getUsername();
    const res = await fetch('/auth/get-profile', { credentials: 'same-origin' });
    if (res.ok) {
      const profile = await res.json();
      if (typeof profile?.user?.email === 'string') email = profile.user.email;
    }
  } catch (_e) {
    // Leave whatever we have.
  }
  if (!username && !email) return;
  clear(el, "You're signed in as ", h('b', { text: email || username }),
    email && username && email !== username ? ` (${username})` : '', '.');
  el.hidden = false;
}

loadList();
showAccount();
