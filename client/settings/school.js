// The School card on the settings page: search the admin-managed school list
// on the server, save a pick to the account (/auth/set-school), or clear it.

import { profile } from './profile.js';

const RESULT_LIMIT = 30;
const DEBOUNCE_MS = 180;
let allSchools = null;
let savedDisplay = '';
let searchTimer = 0;
let searchSeq = 0;

const $ = id => document.getElementById(id);

function escapeHtml (str) {
  const div = document.createElement('div');
  div.textContent = str ?? '';
  return div.innerHTML;
}

function renderCurrent (school, { fillInput = false } = {}) {
  const current = $('school-current');
  const input = $('school-input');
  if (school && school._id) {
    const label = `${school.name} (${school.state})`;
    savedDisplay = label;
    current.textContent = label;
    current.classList.remove('text-muted');
    $('school-clear').classList.remove('d-none');
    if (fillInput && input && input.value.trim() === '') input.value = label;
  } else {
    savedDisplay = '';
    current.textContent = 'No school set.';
    current.classList.add('text-muted');
    $('school-clear').classList.add('d-none');
  }
}

function showSaved () {
  $('school-saved').classList.remove('d-none');
  setTimeout(() => $('school-saved').classList.add('d-none'), 1500);
}

function hideSuggestions () {
  const box = $('school-suggestions');
  box.classList.add('d-none');
  box.innerHTML = '';
}

function renderHits (hits) {
  const box = $('school-suggestions');
  if (hits.length === 0) {
    box.innerHTML = '<div class="list-group-item text-muted">No matches</div>';
    box.classList.remove('d-none');
    return;
  }
  box.innerHTML = hits.slice(0, RESULT_LIMIT).map(s =>
    `<button type="button" class="list-group-item list-group-item-action school-option"
       data-id="${s._id}" data-name="${escapeHtml(s.name)}" data-state="${escapeHtml(s.state)}">
       ${escapeHtml(s.name)} <span class="text-muted">(${escapeHtml(s.state)})</span>
     </button>`).join('');
  box.classList.remove('d-none');
  box.querySelectorAll('.school-option').forEach(btn => {
    btn.addEventListener('click', () => pickSchool(btn.dataset.id, btn.dataset.name, btn.dataset.state));
  });
}

function localSuggestions (query) {
  const q = query.trim().toLowerCase();
  const hits = (allSchools || [])
    .filter(s => (s.name + ' ' + s.state).toLowerCase().includes(q))
    .slice(0, RESULT_LIMIT);
  renderHits(hits);
}

async function loadFallbackSchools () {
  if (allSchools !== null) return allSchools;
  const response = await fetch('/api/schools');
  if (!response.ok) throw new Error(`schools ${response.status}`);
  const data = await response.json();
  allSchools = Array.isArray(data.schools) ? data.schools : [];
  return allSchools;
}

async function searchSchools (query) {
  const q = query.trim();
  if (!q) {
    searchSeq++;
    hideSuggestions();
    return;
  }
  const seq = ++searchSeq;
  try {
    const response = await fetch(`/api/schools?q=${encodeURIComponent(q)}&limit=${RESULT_LIMIT}`);
    if (!response.ok) throw new Error(`schools ${response.status}`);
    const data = await response.json();
    if (seq !== searchSeq) return;
    renderHits(Array.isArray(data.schools) ? data.schools : []);
  } catch {
    if (seq !== searchSeq) return;
    try {
      await loadFallbackSchools();
    } catch {
      if (seq !== searchSeq) return;
      allSchools = [];
    }
    if (seq !== searchSeq) return;
    // The server was unreachable: use the old local list as a fallback only.
    localSuggestions(q);
  }
}

function scheduleSuggestions (query) {
  clearTimeout(searchTimer);
  const q = query.trim();
  if (!q) {
    searchSeq++;
    hideSuggestions();
    return;
  }
  searchTimer = setTimeout(() => searchSchools(q), DEBOUNCE_MS);
}

async function saveSchool (schoolId) {
  const response = await fetch('/auth/set-school', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ school_id: schoolId })
  });
  return response.ok;
}

async function pickSchool (id, name, state) {
  const label = `${name} (${state})`;
  savedDisplay = label;
  $('school-input').value = label;
  hideSuggestions();
  if (!(await saveSchool(id))) {
    alert('Failed to save school.');
    return;
  }
  renderCurrent({ _id: id, name, state });
  showSaved();
}

async function clearSchool () {
  if (!(await saveSchool(''))) {
    alert('Failed to clear school.');
    return;
  }
  savedDisplay = '';
  $('school-input').value = '';
  hideSuggestions();
  renderCurrent(null);
  showSaved();
}

profile.then(user => renderCurrent(user?.school, { fillInput: true }));

$('school-input').addEventListener('input', (e) => scheduleSuggestions(e.target.value));
$('school-input').addEventListener('blur', () => {
  // Defer so a click on a suggestion fires before the list hides.
  setTimeout(() => $('school-suggestions').classList.add('d-none'), 150);
});
$('school-input').addEventListener('focus', (e) => {
  const value = e.target.value.trim();
  if (value.length > 0 && value !== savedDisplay) scheduleSuggestions(value);
});
$('school-clear').addEventListener('click', clearSchool);
