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
const form = document.getElementById('add-school-form');
const toggle = document.getElementById('add-school-toggle');
const nameInput = document.getElementById('new-school-name');
const stateInput = document.getElementById('new-school-state');
const error = document.getElementById('add-school-error');
const ERRORS = { duplicate: 'That school is already on the list for that state.', invalid_state: 'Choose a valid state.' };
let schools = [];

stateInput.append(...US_STATES.map(([code, name]) => new window.Option(name, code)));

const row = school => `<div class="admin-row">
    <div class="admin-row__main">
      <span class="admin-row__title">${esc(school.name)}</span>
      <span class="admin-row__sub">${esc(STATE_NAMES[school.state] ?? school.state)}</span>
    </div>
    <button type="button" class="btn btn-sm btn-outline-danger" data-delete="${esc(school._id)}">Delete</button>
  </div>`;

function render () {
  const term = search.value.trim().toLowerCase();
  const matches = schools.filter(s => [s.name, s.state, STATE_NAMES[s.state]].some(v => String(v ?? '').toLowerCase().includes(term)));
  renderList(list, matches, { row, empty: term ? 'No schools match that search.' : 'No schools yet. Add the first one.' });
}

export async function loadSchools () {
  renderLoading(list, 'rows', 5);
  try {
    ({ schools } = await request('/admin/api/schools'));
    render();
  } catch {
    renderLoadError(list, { title: 'Could not load schools', onRetry: loadSchools });
  }
}

search.addEventListener('input', render);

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
    const { _id } = await request('/admin/api/schools', { method: 'POST', body: { name, state } });
    schools.push({ _id, name, state });
    schools.sort((a, b) => a.state.localeCompare(b.state) || a.name.localeCompare(b.name));
    render();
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
