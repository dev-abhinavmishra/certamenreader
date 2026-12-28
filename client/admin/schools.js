import { renderLoadError, renderLoading, showToast } from '../utilities/motion.js';
import { confirmDialog, esc, renderList, request } from './ui.js';

const US_STATES = [
  ['AL', 'Alabama'], ['AK', 'Alaska'], ['AZ', 'Arizona'], ['AR', 'Arkansas'],
  ['CA', 'California'], ['CO', 'Colorado'], ['CT', 'Connecticut'], ['DE', 'Delaware'],
  ['DC', 'District of Columbia'], ['FL', 'Florida'], ['GA', 'Georgia'], ['HI', 'Hawaii'],
  ['ID', 'Idaho'], ['IL', 'Illinois'], ['IN', 'Indiana'], ['IA', 'Iowa'],
  ['KS', 'Kansas'], ['KY', 'Kentucky'], ['LA', 'Louisiana'], ['ME', 'Maine'],
  ['MD', 'Maryland'], ['MA', 'Massachusetts'], ['MI', 'Michigan'], ['MN', 'Minnesota'],
  ['MS', 'Mississippi'], ['MO', 'Missouri'], ['MT', 'Montana'], ['NE', 'Nebraska'],
  ['NV', 'Nevada'], ['NH', 'New Hampshire'], ['NJ', 'New Jersey'], ['NM', 'New Mexico'],
  ['NY', 'New York'], ['NC', 'North Carolina'], ['ND', 'North Dakota'], ['OH', 'Ohio'],
  ['OK', 'Oklahoma'], ['OR', 'Oregon'], ['PA', 'Pennsylvania'], ['RI', 'Rhode Island'],
  ['SC', 'South Carolina'], ['SD', 'South Dakota'], ['TN', 'Tennessee'], ['TX', 'Texas'],
  ['UT', 'Utah'], ['VT', 'Vermont'], ['VA', 'Virginia'], ['WA', 'Washington'],
  ['WV', 'West Virginia'], ['WI', 'Wisconsin'], ['WY', 'Wyoming']
];
const STATE_NAMES = Object.fromEntries(US_STATES);

const list = document.getElementById('schools-list');
const search = document.getElementById('search-schools');
const loadMore = document.getElementById('load-more-schools');
const form = document.getElementById('add-school-form');
const toggle = document.getElementById('add-school-toggle');
const nameInput = document.getElementById('new-school-name');
const stateInput = document.getElementById('new-school-state');
const error = document.getElementById('add-school-error');
const ERRORS = { duplicate: 'That school is already on the list for that state.', invalid_state: 'Choose a valid state.' };
const PAGE_SIZE = 50;
const SEARCH_DEBOUNCE_MS = 220;
let schools = [];
let hasMore = false;
let loadSeq = 0;
let searchTimer = 0;

stateInput.append(...US_STATES.map(([code, name]) => new window.Option(name, code)));

const row = school => `<div class="admin-row">
    <div class="admin-row__main">
      <span class="admin-row__title">${esc(school.name)}</span>
      <span class="admin-row__sub">${esc(STATE_NAMES[school.state] ?? school.state)}</span>
    </div>
    <button type="button" class="btn btn-sm btn-outline-danger" data-delete="${esc(school._id)}">Delete</button>
  </div>`;

function render () {
  const term = search.value.trim();
  // The server already pages by 50; show every loaded page so "Load more schools" reveals the next 50.
  renderList(list, schools, { row, empty: term ? 'No schools match that search.' : 'No schools yet. Add the first one.', pageSize: schools.length || PAGE_SIZE });
  if (loadMore) loadMore.hidden = !hasMore;
}

async function loadPage ({ append = false, showLoading = false } = {}) {
  const seq = ++loadSeq;
  if (!append) {
    schools = [];
    if (showLoading) renderLoading(list, 'rows', 8);
  }
  if (loadMore) loadMore.hidden = true;
  const term = search.value.trim();
  const params = new URLSearchParams({ limit: String(PAGE_SIZE), skip: String(append ? schools.length : 0) });
  if (term) params.set('q', term);
  try {
    const data = await request(`/admin/api/schools?${params.toString()}`);
    if (seq !== loadSeq) return;
    const page = Array.isArray(data.schools) ? data.schools : [];
    schools = append ? schools.concat(page) : page;
    hasMore = Boolean(data.hasMore);
    render();
  } catch {
    if (seq !== loadSeq) return;
    if (append) {
      showToast('Could not load more schools. Try again.', { type: 'error' });
      if (loadMore) loadMore.hidden = !hasMore;
    } else {
      renderLoadError(list, { title: 'Could not load schools', onRetry: loadSchools });
    }
  }
}

export async function loadSchools () {
  await loadPage({ showLoading: true });
}

search.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => loadPage(), SEARCH_DEBOUNCE_MS);
});

loadMore?.addEventListener('click', async () => {
  loadMore.disabled = true;
  await loadPage({ append: true });
  loadMore.disabled = false;
});

toggle.addEventListener('click', () => {
  form.hidden = !form.hidden;
  toggle.setAttribute('aria-expanded', String(!form.hidden));
  if (!form.hidden) nameInput.focus();
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  error.hidden = true;
  const name = nameInput.value.trim();
  const state = stateInput.value;
  try {
    await request('/admin/api/schools', { method: 'POST', body: { name, state } });
    await loadPage();
    form.reset();
    nameInput.focus();
    showToast(`${name} added.`);
  } catch (err) {
    error.textContent = ERRORS[err.message] ?? 'Could not add the school. Try again.';
    error.hidden = false;
  }
});

list.addEventListener('click', async event => {
  const button = event.target.closest('[data-delete]');
  if (!button) return;
  const school = schools.find(s => s._id === button.dataset.delete);
  const sure = await confirmDialog({
    title: `Delete ${school.name}?`,
    body: 'Players at this school will no longer have a school set.',
    action: 'Delete school',
    danger: true
  });
  if (!sure) return;
  button.disabled = true;
  try {
    await request(`/admin/api/schools/${school._id}`, { method: 'DELETE' });
    schools = schools.filter(s => s !== school);
    render();
  } catch (err) {
    button.disabled = false;
    showToast(err.message, { type: 'error' });
  }
});
