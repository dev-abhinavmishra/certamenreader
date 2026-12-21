// Team tournaments, organizer console: teams & roster, Google Forms import and
// live sync. Mounted by manage.js when tournament.format === 'team'.
//
// Names, emails and form answers are user-supplied: everything goes into the
// page through h() / textContent.

import {
  api, h, clear, flash, setBusy, confirmDialog, alertDialog, formModal, copyText, plural, emptyState, spinner
} from './shared.js';

const SEATS = 4;
const MAX_CSV_BYTES = 1024 * 1024;

const FIELDS = [
  { key: 'email', label: 'Email', required: true, hint: 'Required. People are on the roster once each, by email, and are linked when they sign in to the site with it.' },
  { key: 'name', label: 'Name', hint: 'Shown on the roster and in the room.' },
  { key: 'team', label: 'Team', hint: 'School, chapter or team name.' },
  { key: 'division', label: 'Division', hint: 'Novice, Intermediate, Advanced… Keeps same-named teams in different divisions apart.' },
  { key: 'role', label: 'Player or coach', hint: 'An answer containing "coach" makes a coach; anything else a player.' },
  { key: 'captain', label: 'Captain', hint: 'Yes, true, y, x, 1 or "captain" marks the team captain.' }
];

const nameSort = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });

export function teamPlayers (team) {
  return (team?.members || []).filter(m => m.role !== 'coach');
}

// Things the organizer should know about a team before a match.
export function teamFlags (team) {
  const players = teamPlayers(team);
  const flags = [];
  if (!players.length) flags.push({ level: 'danger', text: 'No players' });
  else if (!players.some(m => m.captain)) flags.push({ level: 'warning', text: 'No captain' });
  if (players.length > SEATS) flags.push({ level: 'info', text: `${players.length} players: 4 sit per match` });
  return flags;
}

function sortedMembers (team) {
  const byOrder = (a, b) => (a.order ?? 0) - (b.order ?? 0) || nameSort(a.name, b.name);
  const members = team.members || [];
  return [
    ...members.filter(m => m.role !== 'coach').sort(byOrder),
    ...members.filter(m => m.role === 'coach').sort(byOrder)
  ];
}

function flagPill (flag) {
  return h('span', { class: 'mt-flag', dataset: { level: flag.level }, text: flag.text });
}

function selectField (id, label, options, value, hint) {
  return h('div', null,
    h('label', { class: 'form-label', for: id, text: label }),
    h('select', { class: 'form-select', id },
      options.map(o => h('option', { value: o.value, selected: o.value === value, text: o.label }))),
    hint && h('div', { class: 'tn-hint', text: hint }));
}

function textField (id, label, value, { type = 'text', maxlength = 120, required = false, hint, autocomplete = 'off' } = {}) {
  return h('div', null,
    h('label', { class: 'form-label', for: id, text: label }),
    h('input', { class: 'form-control', id, type, maxlength, required, value: value || '', autocomplete, spellcheck: 'false' }),
    hint && h('div', { class: 'tn-hint', text: hint }));
}

function readValue (id) {
  return document.getElementById(id).value.trim();
}

function looksLikeEmail (s) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
}

// Cells copied straight out of Google Sheets arrive tab-separated. Turn that
// into CSV so the server's parser reads it.
function tsvToCsv (text) {
  const firstLine = text.split(/\r?\n/, 1)[0] || '';
  if (!firstLine.includes('\t') || firstLine.includes(',')) return text;
  const quote = cell => /[",\n\r]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;
  return text.split(/\r?\n/).map(line => line.split('\t').map(quote).join(',')).join('\n');
}

// ── Apps Script ───────────────────────────────────────────────────────────

export function appsScript ({ url, key, emailTitle, tournamentName }) {
  const js = JSON.stringify;
  return `// Certamen Reader live sign-up sync${tournamentName ? ' for ' + tournamentName.replace(/[\r\n]+/g, ' ') : ''}.
// Sends each new response to this form to the tournament roster.
// KEEP THIS PRIVATE: the key below lets anyone add people to your roster.
var CERTAMEN_URL = ${js(url)};
var CERTAMEN_KEY = ${js(key)};
// Question title used for the email address when the form collects it
// automatically ("Collect email addresses" in the form's settings).
var EMAIL_TITLE = ${js(emailTitle || 'Email Address')};

function onFormSubmit(e) {
  var answers = {};
  var items = e.response.getItemResponses();
  for (var i = 0; i < items.length; i++) {
    var answer = items[i].getResponse();
    if (Array.isArray(answer)) {
      answer = answer.map(function (part) {
        return Array.isArray(part) ? part.join(', ') : String(part);
      });
    }
    answers[items[i].getItem().getTitle()] = answer;
  }
  var email = e.response.getRespondentEmail();
  if (email && !(EMAIL_TITLE in answers)) answers[EMAIL_TITLE] = email;

  var res = UrlFetchApp.fetch(CERTAMEN_URL, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({ key: CERTAMEN_KEY, answers: answers }),
    muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) {
    console.error('Certamen Reader refused this response (' + res.getResponseCode() + '): ' + res.getContentText());
  }
}
`;
}

// ── Module ────────────────────────────────────────────────────────────────

export function mountTeams (ctx) {
  const { base } = ctx;
  const st = {
    teams: null,
    error: null,
    query: '',
    filter: 'all',
    open: new Set(),
    loadedAt: null
  };
  const imp = {
    step: 1,
    csv: '',
    source: '',
    preview: null,
    mapping: {},
    teamSize: Number(ctx.tournament().importTeamSize) || 4,
    saveMapping: true,
    result: null
  };

  const el = {
    roster: h('div'),
    importer: h('div'),
    sync: h('div')
  };
  // The roster toolbar (search box) is built once so typing isn't interrupted
  // by background refreshes; only the list below it is redrawn.
  const rosterParts = {
    summary: h('div', { class: 'mt-roster-summary' }),
    list: h('div', { class: 'mt-team-list' }),
    search: h('input', { class: 'form-control form-control-sm', type: 'search', placeholder: 'Search names, emails, teams', 'aria-label': 'Search the roster', autocomplete: 'off', spellcheck: 'false' }),
    filter: h('select', { class: 'form-select form-select-sm', 'aria-label': 'Show' },
      h('option', { value: 'all', text: 'All teams' }),
      h('option', { value: 'attention', text: 'Teams needing attention' }),
      h('option', { value: 'unlinked', text: 'People not signed in' }),
      h('option', { value: 'coaches', text: 'Coaches only' }))
  };
  rosterParts.search.addEventListener('input', () => {
    st.query = rosterParts.search.value.trim().toLowerCase();
    renderRosterList();
  });
  rosterParts.filter.addEventListener('change', () => {
    st.filter = rosterParts.filter.value;
    renderRosterList();
  });

  // ── Data ──
  async function load ({ quiet = false } = {}) {
    try {
      const res = await api(`${base}/teams`);
      setTeams(res.teams);
      st.error = null;
    } catch (err) {
      if (!quiet || !st.teams) st.error = err.message;
    }
    renderRosterList();
  }

  function setTeams (teams) {
    st.teams = (Array.isArray(teams) ? teams : []).slice().sort((a, b) => nameSort(a.name, b.name));
    st.loadedAt = new Date();
    ctx.emit('teams', st.teams);
  }

  async function mutate (fn, failTitle) {
    try {
      await fn();
      await load();
      return true;
    } catch (err) {
      await alertDialog(failTitle, err.message);
      return false;
    }
  }

  // ── Roster card ──
  function renderRoster () {
    const addTeamBtn = h('button', { type: 'button', class: 'btn btn-sm btn-primary', text: 'Add team' });
    addTeamBtn.addEventListener('click', () => openTeamModal(null));
    const importBtn = h('button', { type: 'button', class: 'btn btn-sm btn-outline-secondary', text: 'Import' });
    importBtn.addEventListener('click', () => el.importer.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    const refreshBtn = h('button', { type: 'button', class: 'btn btn-sm btn-outline-secondary', text: 'Refresh' });
    refreshBtn.addEventListener('click', async () => {
      setBusy(refreshBtn, true, 'Loading…');
      await load();
      setBusy(refreshBtn, false);
    });

    clear(el.roster, ctx.sectionCard('roster-title', 'Teams & roster', {
      flush: true,
      actions: h('div', { class: 'mt-btn-row' }, refreshBtn, importBtn, addTeamBtn)
    },
    h('div', { class: 'tn-card-body mt-roster-tools' },
      rosterParts.summary,
      h('div', { class: 'mt-search-row' }, rosterParts.search, rosterParts.filter)),
    rosterParts.list));
    renderRosterList();
  }

  function renderRosterList () {
    if (st.error && !st.teams) {
      clear(rosterParts.summary);
      clear(rosterParts.list, h('div', { class: 'tn-card-body' }, h('div', { class: 'alert alert-danger tn-flash', text: st.error })));
      return;
    }
    if (!st.teams) {
      clear(rosterParts.list, spinner('Loading teams…'));
      return;
    }
    const teams = st.teams;
    const all = teams.flatMap(t => t.members || []);
    const players = all.filter(m => m.role !== 'coach').length;
    const coaches = all.length - players;
    const linked = all.filter(m => m.linked).length;
    const attention = teams.filter(t => teamFlags(t).length).length;

    clear(rosterParts.summary,
      stat(teams.length, 'teams'),
      stat(players, 'players'),
      stat(coaches, 'coaches'),
      stat(`${linked}/${all.length}`, 'signed in', linked < all.length ? 'warning' : null),
      attention ? statButton(attention, attention === 1 ? 'team needs attention' : 'teams need attention', 'attention') : null);

    if (!teams.length) {
      clear(rosterParts.list, h('div', { class: 'tn-card-body mt-empty' },
        h('p', { text: 'No teams yet.' }),
        h('p', { class: 'tn-hint', text: 'Import the responses from your Google Form sign-up sheet, or add teams and people by hand.' })));
      return;
    }

    const q = st.query;
    const matchMember = m => !q || [m.name, m.email, m.username].some(v => String(v || '').toLowerCase().includes(q));
    const rows = [];
    for (const team of teams) {
      const teamMatches = !q || String(team.name || '').toLowerCase().includes(q) || String(team.division || '').toLowerCase().includes(q);
      let members = sortedMembers(team);
      if (!teamMatches) members = members.filter(matchMember);
      if (!teamMatches && !members.length) continue;
      if (st.filter === 'attention' && !teamFlags(team).length) continue;
      if (st.filter === 'unlinked') {
        members = members.filter(m => !m.linked);
        if (!members.length) continue;
      }
      if (st.filter === 'coaches') {
        members = members.filter(m => m.role === 'coach');
        if (!members.length) continue;
      }
      const forceOpen = Boolean(q) || st.filter === 'unlinked' || st.filter === 'coaches';
      rows.push(renderTeam(team, members, forceOpen || teams.length <= 4));
    }
    clear(rosterParts.list, rows.length ? rows : emptyState('Nobody matches that search.'));
  }

  function stat (value, label, level) {
    return h('span', { class: 'mt-stat', dataset: level ? { level } : {} },
      h('b', { text: String(value) }), ` ${label}`);
  }

  function statButton (value, label, filter) {
    const btn = h('button', { type: 'button', class: 'mt-stat mt-stat-btn', dataset: { level: 'warning' } },
      h('b', { text: String(value) }), ` ${label}`);
    btn.addEventListener('click', () => {
      st.filter = filter;
      rosterParts.filter.value = filter;
      renderRosterList();
    });
    return btn;
  }

  function renderTeam (team, members, defaultOpen) {
    const id = String(team._id);
    const all = team.members || [];
    const playerCount = teamPlayers(team).length;
    const coachCount = all.length - playerCount;
    const linked = all.filter(m => m.linked).length;
    const flags = teamFlags(team);
    const details = h('details', { class: 'mt-team', open: st.open.has(id) || (defaultOpen && !st.open.has('closed:' + id)) });
    details.addEventListener('toggle', () => {
      if (details.open) { st.open.add(id); st.open.delete('closed:' + id); } else { st.open.delete(id); st.open.add('closed:' + id); }
    });

    const summary = h('summary', null,
      h('span', { class: 'mt-team-name' },
        h('span', { text: team.name || 'Unnamed team' }),
        team.division && h('span', { class: 'mt-division', text: team.division })),
      h('span', { class: 'mt-team-counts' },
        plural(playerCount, 'player'),
        coachCount ? ` · ${plural(coachCount, 'coach', 'coaches')}` : '',
        all.length ? ` · ${linked}/${all.length} signed in` : ''),
      flags.length ? h('span', { class: 'mt-flags' }, flags.map(flagPill)) : null);

    const addBtn = h('button', { type: 'button', class: 'btn btn-sm btn-outline-primary', text: 'Add person' });
    addBtn.addEventListener('click', () => openMemberModal(null, team));
    const editBtn = h('button', { type: 'button', class: 'btn btn-sm btn-outline-secondary', text: 'Rename' });
    editBtn.addEventListener('click', () => openTeamModal(team));
    const delBtn = h('button', { type: 'button', class: 'btn btn-sm btn-outline-danger', text: 'Delete team' });
    delBtn.addEventListener('click', () => deleteTeam(team));

    details.append(summary, h('div', { class: 'mt-team-body' },
      members.length
        ? h('ul', { class: 'mt-members' }, members.map(m => renderMember(m, team)))
        : h('p', { class: 'tn-hint mt-none', text: 'Nobody on this team yet.' }),
      h('div', { class: 'mt-team-actions' }, addBtn, editBtn, delBtn)));
    return details;
  }

  function renderMember (m, team) {
    const isCoach = m.role === 'coach';
    const actions = h('div', { class: 'mt-member-actions' });
    if (!isCoach) {
      const capBtn = h('button', {
        type: 'button',
        class: `btn btn-sm ${m.captain ? 'btn-outline-primary mt-is-captain' : 'btn-outline-secondary'}`,
        'aria-pressed': String(Boolean(m.captain)),
        title: m.captain ? 'Captain of this team' : 'Make this player the captain',
        text: m.captain ? '★ Captain' : 'Make captain'
      });
      capBtn.addEventListener('click', () => toggleCaptain(m, team, capBtn));
      actions.append(capBtn);
    }
    const editBtn = h('button', { type: 'button', class: 'btn btn-sm btn-outline-secondary', text: 'Edit' });
    editBtn.addEventListener('click', () => openMemberModal(m, team));
    const moveBtn = h('button', { type: 'button', class: 'btn btn-sm btn-outline-secondary', text: 'Move' });
    moveBtn.addEventListener('click', () => openMoveModal(m, team));
    const removeBtn = h('button', { type: 'button', class: 'btn btn-sm btn-outline-danger', text: 'Remove' });
    removeBtn.addEventListener('click', () => removeMember(m, team));
    actions.append(editBtn, moveBtn, removeBtn);

    return h('li', { class: 'mt-member', dataset: { linked: String(Boolean(m.linked)) } },
      h('div', { class: 'mt-member-main' },
        h('span', { class: 'mt-member-name' },
          h('span', { text: m.name || '(no name)' }),
          m.captain && h('span', { class: 'mt-tag mt-tag-captain', title: 'Captain', text: 'C' }),
          isCoach && h('span', { class: 'mt-tag', text: 'Coach' })),
        h('small', { class: 'mt-member-email', text: m.email || '' })),
      h('div', { class: 'mt-member-state' },
        m.linked
          ? h('span', { class: 'mt-signin', dataset: { linked: 'true' }, title: m.username ? `Signed in as ${m.username}` : 'Signed in', text: m.username ? `Signed in · ${m.username}` : 'Signed in' })
          : h('span', { class: 'mt-signin', dataset: { linked: 'false' }, title: 'Will be linked when they sign in with this email', text: 'Not signed in yet' })),
      actions);
  }

  // ── Team / member actions ──
  function openTeamModal (team) {
    const editing = Boolean(team);
    const modal = formModal({
      title: editing ? `Edit ${team.name}` : 'Add a team',
      submitLabel: editing ? 'Save team' : 'Add team',
      body: h('div', { class: 'tn-form' },
        textField('mt-team-name', 'Team name', editing ? team.name : '', { maxlength: 80, required: true }),
        textField('mt-team-division', 'Division (optional)', editing ? team.division : '', { maxlength: 60, hint: 'For example Novice, Intermediate or Advanced. Used to keep rooms within a division when auto-assigning.' })),
      onSubmit: async () => {
        const name = readValue('mt-team-name');
        const division = readValue('mt-team-division');
        if (!name) throw new Error('Give the team a name.');
        if (editing) await api(`${base}/teams/${encodeURIComponent(team._id)}`, { method: 'PATCH', body: { name, division } });
        else await api(`${base}/teams`, { method: 'POST', body: { name, division } });
        await load();
        return true;
      }
    });
    modal.show();
  }

  async function deleteTeam (team) {
    const n = (team.members || []).length;
    const ok = await confirmDialog({
      title: `Delete ${team.name}?`,
      body: [
        h('p', { text: `This deletes the team and removes ${n ? plural(n, 'person', 'people') + ' on it' : 'it'} from the roster. It is also taken out of any room that hasn't started yet.` }),
        h('p', { text: "A team that has played or is playing a match can't be deleted. Re-importing your form later would bring its people back." })
      ],
      confirmLabel: 'Delete team',
      danger: true
    });
    if (!ok) return;
    await mutate(() => api(`${base}/teams/${encodeURIComponent(team._id)}`, { method: 'DELETE' }), 'Could not delete the team');
  }

  function teamOptions () {
    return (st.teams || []).map(t => ({ value: String(t._id), label: t.division ? `${t.name} (${t.division})` : t.name }));
  }

  function openMemberModal (member, team) {
    const editing = Boolean(member);
    const body = h('div', { class: 'tn-form' },
      textField('mt-m-name', 'Name', editing ? member.name : '', { maxlength: 80, required: true }),
      textField('mt-m-email', 'Email', editing ? member.email : '', { type: 'email', maxlength: 200, required: true, hint: 'They are linked to this entry when they sign in to the site with this email address.' }),
      h('div', { class: 'tn-form-row-2' },
        selectField('mt-m-team', 'Team', teamOptions(), String(team._id)),
        selectField('mt-m-role', 'Role', [{ value: 'player', label: 'Player' }, { value: 'coach', label: 'Coach' }], editing ? member.role : 'player')),
      h('div', { class: 'form-check' },
        h('input', { class: 'form-check-input', type: 'checkbox', id: 'mt-m-captain', checked: editing && member.captain }),
        h('label', { class: 'form-check-label', for: 'mt-m-captain', text: 'Team captain' }),
        h('div', { class: 'tn-hint', text: 'One captain per team; choosing a new one replaces the old. The captain answers the boni and can set the lineup.' })));
    const modal = formModal({
      title: editing ? `Edit ${member.name || member.email}` : `Add someone to ${team.name}`,
      submitLabel: editing ? 'Save' : 'Add',
      body,
      onSubmit: async () => {
        const name = readValue('mt-m-name');
        const email = readValue('mt-m-email');
        const teamId = document.getElementById('mt-m-team').value;
        const role = document.getElementById('mt-m-role').value;
        const captain = role === 'player' && document.getElementById('mt-m-captain').checked;
        if (!name) throw new Error('Enter a name.');
        if (!looksLikeEmail(email)) throw new Error('Enter a valid email address.');
        if (editing) {
          const patch = {};
          if (name !== member.name) patch.name = name;
          if (email !== member.email) patch.email = email;
          if (teamId !== String(team._id)) patch.teamId = teamId;
          if (role !== member.role) patch.role = role;
          if (captain !== Boolean(member.captain)) patch.captain = captain;
          if (Object.keys(patch).length) await api(`${base}/roster/${encodeURIComponent(member._id)}`, { method: 'PATCH', body: patch });
        } else {
          await api(`${base}/roster`, { method: 'POST', body: { teamId, email, name, role, captain } });
        }
        await load();
        return true;
      }
    });
    const roleSel = body.querySelector('#mt-m-role');
    const capBox = body.querySelector('#mt-m-captain');
    const syncCaptain = () => {
      capBox.disabled = roleSel.value === 'coach';
      if (capBox.disabled) capBox.checked = false;
    };
    roleSel.addEventListener('change', syncCaptain);
    syncCaptain();
    modal.show();
  }

  function openMoveModal (member, team) {
    const others = teamOptions().filter(o => o.value !== String(team._id));
    if (!others.length) {
      alertDialog('Nowhere to move', 'This is the only team. Add another team first.');
      return;
    }
    const modal = formModal({
      title: `Move ${member.name || member.email}`,
      submitLabel: 'Move',
      body: h('div', { class: 'tn-form' },
        h('p', { class: 'tn-hint', style: 'margin: 0;', text: `Currently on ${team.name}.` }),
        selectField('mt-move-team', 'Move to', others, others[0].value,
          member.captain ? 'They stop being captain of their old team.' : 'Rooms that haven\'t started yet update their lineups automatically unless a lineup was set by hand.')),
      onSubmit: async () => {
        const teamId = document.getElementById('mt-move-team').value;
        const body = { teamId };
        if (member.captain) body.captain = false;
        await api(`${base}/roster/${encodeURIComponent(member._id)}`, { method: 'PATCH', body });
        await load();
        return true;
      }
    });
    modal.show();
  }

  async function toggleCaptain (member, team, btn) {
    const making = !member.captain;
    if (making) {
      const current = (team.members || []).find(m => m.captain && m._id !== member._id);
      if (current) {
        const ok = await confirmDialog({
          title: `Make ${member.name} captain?`,
          body: `${current.name} is captain of ${team.name} now. A team has one captain, so ${current.name} stops being captain.`,
          confirmLabel: 'Make captain'
        });
        if (!ok) return;
      }
    }
    setBusy(btn, true, '…');
    await mutate(() => api(`${base}/roster/${encodeURIComponent(member._id)}`, { method: 'PATCH', body: { captain: making } }), 'Could not change the captain');
  }

  async function removeMember (member, team) {
    const who = member.name || member.email;
    const ok = await confirmDialog({
      title: `Remove ${who}?`,
      body: [
        h('p', { text: `${who} is removed from ${team.name} and from the roster, and loses access to the tournament.` }),
        h('p', { text: 'If their response is still in the sign-up form, a later import adds them back. Edit or delete the response there to keep them off.' })
      ],
      confirmLabel: 'Remove',
      danger: true
    });
    if (!ok) return;
    await mutate(() => api(`${base}/roster/${encodeURIComponent(member._id)}`, { method: 'DELETE' }), 'Could not remove them');
  }

  // ── Import card ──
  function renderImport () {
    const steps = ['Get the CSV', 'Match the columns', 'Done'];
    const stepper = h('ol', { class: 'mt-steps' },
      steps.map((label, i) => h('li', {
        dataset: { state: i + 1 < imp.step ? 'done' : i + 1 === imp.step ? 'current' : 'todo' },
        'aria-current': i + 1 === imp.step ? 'step' : null
      }, h('span', { class: 'mt-step-n', text: String(i + 1) }), h('span', { text: label }))));
    let body;
    if (imp.step === 1) body = importStep1();
    else if (imp.step === 2) body = importStep2();
    else body = importStep3();
    clear(el.importer, ctx.sectionCard('import-title', 'Import from Google Forms', {}, stepper, body));
  }

  function importStep1 () {
    const errorBox = h('div');
    const file = h('input', { class: 'form-control', type: 'file', id: 'mt-csv-file', accept: '.csv,.tsv,.txt,text/csv' });
    const paste = h('textarea', { class: 'form-control mt-paste', id: 'mt-csv-paste', rows: 4, spellcheck: 'false', placeholder: 'Timestamp,Email Address,Full name,School…' });
    if (imp.csv && !imp.source.startsWith('file:')) paste.value = imp.csv;
    const nextBtn = h('button', { type: 'submit', class: 'btn btn-primary', text: 'Preview' });

    const form = h('form', { class: 'tn-form', novalidate: true },
      h('div', { class: 'mt-howto' },
        h('p', null, 'In your Google Form, open the ', h('b', { text: 'Responses' }), ' tab and choose ', h('b', { text: 'View in Sheets' }), '.'),
        h('p', null, 'In the sheet, choose ', h('b', { text: 'File → Download → Comma-separated values (.csv)' }), ', then upload that file here.')),
      h('div', null,
        h('label', { class: 'form-label', for: 'mt-csv-file', text: 'CSV file' }),
        file),
      h('div', null,
        h('label', { class: 'form-label', for: 'mt-csv-paste', text: 'Or paste it' }),
        paste,
        h('div', { class: 'tn-hint', text: 'The text of the .csv, or cells copied straight from the sheet (include the header row).' })),
      errorBox,
      h('div', { class: 'tn-form-actions' }, nextBtn));

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      flash(errorBox, null);
      let text = '';
      let source = '';
      const f = file.files && file.files[0];
      if (f) {
        if (f.size > MAX_CSV_BYTES) {
          flash(errorBox, 'danger', 'That file is bigger than 1 MB. Download the responses again as .csv (not .xlsx), or split the sheet.');
          return;
        }
        text = await f.text();
        source = 'file:' + f.name;
      } else {
        text = paste.value;
        source = 'paste';
      }
      text = tsvToCsv(text.replace(/^\uFEFF/, ''));
      if (!text.trim()) {
        flash(errorBox, 'danger', 'Choose a .csv file or paste the responses first.');
        return;
      }
      if (new Blob([text]).size > MAX_CSV_BYTES) {
        flash(errorBox, 'danger', 'That is more than 1 MB of text. Split it into smaller imports.');
        return;
      }
      setBusy(nextBtn, true, 'Reading…');
      try {
        const res = await api(`${base}/import/preview`, { method: 'POST', body: { csv: text } });
        imp.csv = text;
        imp.source = source;
        imp.preview = res;
        imp.mapping = { ...(ctx.tournament().importMapping || {}), ...cleanMapping(res.suggestedMapping, res.headers) };
        // Keep only columns that exist in this file.
        for (const k of Object.keys(imp.mapping)) if (!(res.headers || []).includes(imp.mapping[k])) delete imp.mapping[k];
        imp.step = 2;
        renderImport();
        el.importer.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } catch (err) {
        flash(errorBox, 'danger', err.message);
        setBusy(nextBtn, false);
      }
    });
    return form;
  }

  function cleanMapping (mapping, headers) {
    const out = {};
    for (const f of FIELDS) {
      const v = mapping && mapping[f.key];
      if (typeof v === 'string' && (headers || []).includes(v)) out[f.key] = v;
    }
    return out;
  }

  function importStep2 () {
    const p = imp.preview || {};
    const headers = Array.isArray(p.headers) ? p.headers : [];
    const rows = Array.isArray(p.sampleRows) ? p.sampleRows : [];
    const errorBox = h('div');
    const rule = h('div', { class: 'mt-rule', role: 'note' });
    const sizeInput = h('input', { class: 'form-control form-control-sm mt-size', id: 'mt-team-size', type: 'number', min: 1, max: 8, step: 1, value: String(imp.teamSize), 'aria-label': 'Players per team' });
    sizeInput.addEventListener('input', () => {
      const n = Number(sizeInput.value);
      if (Number.isInteger(n) && n >= 1 && n <= 8) imp.teamSize = n;
    });
    const sizeRow = h('div', { class: 'mt-size-row' }, h('label', { for: 'mt-team-size', text: 'Players per team' }), sizeInput);

    const selects = FIELDS.map(f => {
      const sel = h('select', { class: 'form-select form-select-sm', id: `mt-map-${f.key}`, required: f.required },
        h('option', { value: '', text: f.required ? 'Choose the email column…' : '— not in my form —' }),
        headers.map(hd => h('option', { value: hd, selected: imp.mapping[f.key] === hd, text: hd || '(blank header)' })));
      sel.addEventListener('change', () => {
        if (sel.value) imp.mapping[f.key] = sel.value;
        else delete imp.mapping[f.key];
        updateRule();
      });
      return h('div', { class: 'mt-map-row' },
        h('label', { for: `mt-map-${f.key}` }, f.label, f.required && h('span', { class: 'mt-req', 'aria-hidden': 'true', text: ' *' })),
        sel,
        h('div', { class: 'tn-hint', text: f.hint }));
    });

    function updateRule () {
      const team = imp.mapping.team;
      const div = imp.mapping.division;
      if (team) {
        clear(rule,
          h('b', { text: 'How people are sorted into teams: ' }),
          'everyone who gave the same answer to ', h('q', { text: team }),
          div ? h('span', null, ' and to ', h('q', { text: div })) : '',
          ' goes on the same team. Capital letters and extra spaces are ignored, so "Boston Latin" and "boston latin " match; spelling differences don\'t.');
        sizeRow.hidden = true;
      } else {
        clear(rule,
          h('b', { text: 'How people are sorted into teams: ' }),
          'there is no team column, so players are dealt into teams in sign-up order, ',
          h('b', { text: `${imp.teamSize} to a team` }), ' (Team 1, Team 2, …). Coaches aren\'t counted.');
        sizeRow.hidden = false;
      }
    }
    sizeInput.addEventListener('input', updateRule);
    updateRule();

    const saveBox = h('input', { class: 'form-check-input', type: 'checkbox', id: 'mt-save-mapping', checked: imp.saveMapping });
    saveBox.addEventListener('change', () => { imp.saveMapping = saveBox.checked; });

    const backBtn = h('button', { type: 'button', class: 'btn btn-outline-secondary', text: 'Back' });
    backBtn.addEventListener('click', () => { imp.step = 1; renderImport(); });
    const goBtn = h('button', { type: 'submit', class: 'btn btn-primary', text: `Import ${plural(p.rowCount ?? 0, 'response')}` });

    const form = h('form', { class: 'tn-form', novalidate: true },
      h('p', { class: 'mt-lead' },
        h('b', { text: plural(p.rowCount ?? 0, 'response') }),
        ` found${imp.source.startsWith('file:') ? ' in ' + imp.source.slice(5) : ''}. First ${Math.min(rows.length, 5)} shown:`),
      h('div', { class: 'mt-preview-wrap', tabindex: '0', role: 'region', 'aria-label': 'First rows of the file' },
        h('table', { class: 'mt-preview' },
          h('thead', null, h('tr', null, headers.map(hd => h('th', { scope: 'col', title: hd, text: hd })))),
          h('tbody', null, rows.slice(0, 5).map(r => h('tr', null, headers.map((_, i) => h('td', { title: r[i] ?? '', text: r[i] ?? '' }))))))),
      h('fieldset', { class: 'mt-map' },
        h('legend', { class: 'form-label', text: 'Which question is which?' }),
        selects),
      rule,
      sizeRow,
      h('div', { class: 'form-check' },
        saveBox,
        h('label', { class: 'form-check-label', for: 'mt-save-mapping', text: 'Remember these columns for live sync' }),
        h('div', { class: 'tn-hint', text: 'Needed if you want new form responses to arrive by themselves (see Live sync).' })),
      errorBox,
      h('div', { class: 'tn-form-actions' }, backBtn, goBtn));

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      flash(errorBox, null);
      if (!imp.mapping.email) {
        flash(errorBox, 'danger', 'Choose which column holds the email address. People are matched by email.');
        return;
      }
      const teamSize = Number(sizeInput.value);
      if (!imp.mapping.team && !(Number.isInteger(teamSize) && teamSize >= 1 && teamSize <= 8)) {
        flash(errorBox, 'danger', 'Players per team must be a whole number from 1 to 8.');
        return;
      }
      const used = Object.values(imp.mapping);
      if (new Set(used).size !== used.length) {
        flash(errorBox, 'danger', 'The same column is chosen twice. Each question can fill one field.');
        return;
      }
      setBusy(goBtn, true, 'Importing…');
      try {
        const body = { csv: imp.csv, mapping: { ...imp.mapping }, saveMapping: imp.saveMapping };
        if (!imp.mapping.team) body.teamSize = teamSize;
        const res = await api(`${base}/import`, { method: 'POST', body });
        imp.result = res.summary || {};
        if (Array.isArray(res.teams)) setTeams(res.teams);
        else await load();
        if (imp.saveMapping) {
          const t = ctx.tournament();
          t.importMapping = { ...imp.mapping };
          if (body.teamSize) t.importTeamSize = body.teamSize;
          renderSync();
        }
        imp.step = 3;
        imp.csv = '';
        renderImport();
        renderRosterList();
        el.importer.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } catch (err) {
        flash(errorBox, 'danger', err.message);
        setBusy(goBtn, false);
      }
    });
    return form;
  }

  function importStep3 () {
    const s = imp.result || {};
    const skipped = Array.isArray(s.skipped) ? s.skipped : [];
    const again = h('button', { type: 'button', class: 'btn btn-outline-secondary', text: 'Import another file' });
    again.addEventListener('click', () => {
      imp.step = 1;
      imp.preview = null;
      imp.result = null;
      imp.source = '';
      renderImport();
    });
    const view = h('button', { type: 'button', class: 'btn btn-primary', text: 'See the teams' });
    view.addEventListener('click', () => el.roster.scrollIntoView({ behavior: 'smooth', block: 'start' }));

    return h('div', { class: 'tn-form' },
      h('div', { class: 'mt-tiles' },
        tile(s.rows, 'rows read'),
        tile(s.added, 'added', 'good'),
        tile(s.updated, 'updated'),
        tile(s.unchanged, 'unchanged'),
        tile(s.teamsCreated, 'teams created', 'good'),
        tile(skipped.length, 'skipped', skipped.length ? 'warning' : null)),
      skipped.length
        ? h('div', null,
          h('h3', { class: 'mt-h3', text: 'Skipped rows' }),
          h('div', { class: 'tn-table-wrap mt-skipped' },
            h('table', { class: 'tn-table' },
              h('thead', null, h('tr', null, h('th', { scope: 'col', class: 'num', text: 'Row' }), h('th', { scope: 'col', text: 'Why' }))),
              h('tbody', null, skipped.map(r => h('tr', null,
                h('td', { class: 'num', text: String(r.row ?? '—') }),
                h('td', { text: r.reason || '' })))))),
          h('p', { class: 'tn-hint', text: 'Row numbers match the rows in your Google Sheet. Fix them in the sheet (or the form response) and import again.' }))
        : null,
      h('p', { class: 'mt-safe', text: 'Importing again later is safe: people are matched by email, so existing entries are updated, never duplicated, and nobody is deleted. New sign-ups are simply added.' }),
      h('div', { class: 'tn-form-actions' }, again, view));
  }

  function tile (value, label, level) {
    return h('div', { class: 'mt-tile', dataset: level ? { level } : {} },
      h('b', { text: String(value ?? 0) }), h('span', { text: label }));
  }

  // ── Live sync card ──
  function renderSync () {
    const t = ctx.tournament();
    const mapping = t.importMapping && typeof t.importMapping === 'object' ? t.importMapping : null;
    const hookUrl = `${window.location.origin}/api/tournaments/${encodeURIComponent(t._id || ctx.tournamentId)}/import/form-response`;

    const mappingView = mapping && mapping.email
      ? h('dl', { class: 'mt-mapping' },
        FIELDS.filter(f => mapping[f.key]).map(f => [
          h('dt', { text: f.label }),
          h('dd', null, h('q', { text: mapping[f.key] }))]),
        !mapping.team && [h('dt', { text: 'Teams' }), h('dd', { text: `dealt in sign-up order, ${Number(t.importTeamSize) || 4} to a team` })])
      : h('div', { class: 'alert alert-warning tn-flash', role: 'note', text: 'No columns are saved yet. Import your responses once with "Remember these columns for live sync" ticked; until then the script\'s responses are refused.' });

    let body;
    if (!t.importKey) {
      body = h('p', { class: 'tn-hint', text: 'This tournament has no sync key yet. Make one to get the script.' });
    } else {
      const script = appsScript({ url: hookUrl, key: t.importKey, emailTitle: mapping?.email, tournamentName: t.name });
      const code = h('pre', { class: 'mt-script', tabindex: '0', 'aria-label': 'Apps Script code' }, h('code', { text: script }));
      const copyBtn = h('button', { type: 'button', class: 'btn btn-sm btn-primary', text: 'Copy script' });
      copyBtn.addEventListener('click', async () => {
        const ok = await copyText(script);
        copyBtn.textContent = ok ? 'Copied' : 'Select and copy it';
        setTimeout(() => { copyBtn.textContent = 'Copy script'; }, 2000);
      });
      body = h('div', { class: 'tn-form' },
        h('ol', { class: 'mt-howto-steps' },
          h('li', null, 'Open your form for editing. Click ', h('b', { text: '⋮' }), ' (top right) → ', h('b', { text: 'Script editor' }), '.'),
          h('li', null, 'Delete what is in the editor, paste the script below, and click ', h('b', { text: 'Save' }), '.'),
          h('li', null, 'In the left sidebar open ', h('b', { text: 'Triggers' }), ' (the clock) → ', h('b', { text: 'Add trigger' }), '. Choose function ', h('code', { text: 'onFormSubmit' }), ', event source ', h('b', { text: 'From form' }), ', event type ', h('b', { text: 'On form submit' }), ', then Save.'),
          h('li', null, 'Google asks you to allow the script to "connect to an external service". Allow it; that is how it reaches this site.'),
          h('li', null, 'Submit a test response, then press Refresh on the roster. The person appears within a few seconds.')),
        h('div', { class: 'mt-script-head' }, h('span', { class: 'tn-hint', style: 'margin: 0;', text: 'Apps Script' }), copyBtn),
        code,
        h('div', { class: 'mt-secret', role: 'note' },
          h('b', { text: 'Keep this script private. ' }),
          'It contains this tournament\'s sync key: anyone who has it can add people to your roster. Paste it only into your own form, and don\'t show it on a projector or in screenshots.'));
    }

    const rotateBtn = h('button', { type: 'button', class: 'btn btn-sm btn-outline-danger', text: t.importKey ? 'Rotate key' : 'Make a key' });
    rotateBtn.addEventListener('click', rotateKey);

    clear(el.sync, ctx.sectionCard('sync-title', 'Live sync', {},
      h('p', { class: 'mt-lead', text: 'Optional. A small script inside your Google Form sends each new response here the moment it is submitted, so late sign-ups land on the roster by themselves. You can also just re-import the CSV whenever you like.' }),
      h('h3', { class: 'mt-h3', text: 'Columns used' }),
      mappingView,
      h('h3', { class: 'mt-h3', text: 'Set up' }),
      body,
      h('div', { class: 'mt-rotate' },
        h('p', { class: 'tn-hint', style: 'margin: 0;', text: 'If the key may have leaked, rotate it. The script already in your form stops working at once; paste the new script to turn sync back on.' }),
        rotateBtn)));
  }

  async function rotateKey () {
    const t = ctx.tournament();
    if (t.importKey) {
      const ok = await confirmDialog({
        title: 'Make a new sync key?',
        body: [
          h('p', { text: 'The old key stops working immediately. Responses sent by the script already in your form will be refused until you replace it with the new script (or just its CERTAMEN_KEY line).' }),
          h('p', { text: 'People already on the roster are not affected. Anyone who signs up meanwhile can be picked up by re-importing the CSV.' })
        ],
        confirmLabel: 'Rotate key',
        danger: true
      });
      if (!ok) return;
    }
    try {
      const res = await api(`${base}/import/key`, { method: 'POST', body: {} });
      if (res.importKey) t.importKey = res.importKey;
      renderSync();
    } catch (err) {
      await alertDialog('Could not rotate the key', err.message);
    }
  }

  function render () {
    renderRoster();
    renderImport();
    renderSync();
  }

  return {
    el,
    render,
    load,
    renderSync,
    teams: () => st.teams
  };
}
