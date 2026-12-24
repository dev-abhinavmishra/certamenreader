import api from '../../api/index.js';

// The filter bar shared by the four stats pages. Changing anything applies it;
// there is no submit button.

const form = document.getElementById('stats-filters');
const setInput = document.getElementById('set-name');
const reset = document.getElementById('stats-reset');
const sets = api.getSetList();

const checked = name => [...form.querySelectorAll(`input[name="${name}"]:checked`)].map(input => input.value);

function readFilters () {
  const modes = checked('mode');
  return {
    difficulties: checked('difficulty'),
    setName: setInput.value,
    // Neither ticked means no limit, the same as both.
    includeSingleplayer: modes.length === 0 || modes.includes('single'),
    includeMultiplayer: modes.length === 0 || modes.includes('multi'),
    startDate: form.elements['start-date'].value,
    endDate: form.elements['end-date'].value
  };
}

const isFiltered = () => checked('difficulty').length > 0 || checked('mode').length > 0 ||
  setInput.value !== '' || form.elements['start-date'].value !== '' || form.elements['end-date'].value !== '';

/**
 * Calls load(filters) now and whenever the filters change.
 * @param {(filters: object) => void} load
 */
export function onFilters (load) {
  document.getElementById('set-list').replaceChildren(...sets.map(name => new window.Option(name)));

  const apply = () => {
    const known = setInput.value === '' || sets.includes(setInput.value);
    setInput.classList.toggle('is-invalid', !known);
    reset.hidden = !isFiltered();
    if (known) load(readFilters());
  };

  form.addEventListener('change', apply);
  form.addEventListener('submit', event => {
    event.preventDefault();
    apply();
  });
  reset.addEventListener('click', () => {
    form.reset();
    apply();
  });
  apply();
}

/** Fetches one of the /auth/user-stats endpoints with the filters applied. */
export async function fetchStats (name, filters) {
  const response = await fetch(`/auth/user-stats/${name}?` + new URLSearchParams(filters));
  if (!response.ok) throw new Error(response.status === 401 ? 'Sign in to see your statistics.' : 'Check your connection and try again.');
  return await response.json();
}
