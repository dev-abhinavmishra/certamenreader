// Wires the editorial #set-modal into the Database page with 2-way sync
// between the modal and React state (no polling hack).

import api from '../api/index.js';
import { initSetSelector } from '../utilities/set-selector.js';
import { setsInSeries } from '../utilities/set-series.js';

function normalizeNames (names) {
  if (Array.isArray(names)) {
    return [...new Set(names.map(s => String(s || '').trim()).filter(Boolean))];
  }
  const s = String(names || '').trim();
  return s ? [s] : [];
}

function initialSetNamesFromUrl () {
  if (Array.isArray(window.__dbInitialSetNames)) {
    return normalizeNames(window.__dbInitialSetNames);
  }
  const params = new URLSearchParams(window.location.search);
  const series = params.get('series');
  if (series) {
    return setsInSeries(api.getSetList(), series);
  }
  const rawList = params.get('setNames');
  if (rawList) {
    try {
      const parsed = JSON.parse(rawList);
      if (Array.isArray(parsed)) return normalizeNames(parsed);
    } catch {
      return normalizeNames(rawList.split(','));
    }
  }
  const single = params.get('setName');
  return single ? normalizeNames([single]) : [];
}

const initialSetNames = initialSetNamesFromUrl();

function notifyReact (setNames) {
  const normalized = normalizeNames(setNames);
  window.dispatchEvent(new CustomEvent('db-sets-changed', {
    detail: { setNames: normalized }
  }));
}

const selector = initSetSelector({
  sets: api.getSetList(),
  isNew: api.isSetNew,
  isPrivate: api.isSetPrivate,
  state: {
    setName: initialSetNames.length === 1 ? initialSetNames[0] : '',
    setNames: initialSetNames,
    difficulties: [],
    minYear: undefined,
    maxYear: null
  },
  on: {
    onSetNamesChange: (setNames) => notifyReact(setNames),
    // Difficulty / year filters inside the modal only narrow the modal's set list.
    onDifficultiesChange () {},
    onYearRangeChange () {}
  }
});

// Expose a clean bridge so React can push URL / chip-removal / clear-all updates
// back into #set-modal without touching hidden inputs or DOM polling.
window.__dbSetPicker = {
  setNames (names) {
    const normalized = normalizeNames(names);
    selector.setState({
      setNames: normalized,
      setName: normalized.length === 1 ? normalized[0] : ''
    });
  },
  getInitialSetNames () {
    return initialSetNames.slice();
  }
};

// Re-sync when React asks after mount (in case set-picker loaded first).
window.addEventListener('db-sets-sync', (event) => {
  const names = normalizeNames(event.detail?.setNames);
  selector.setState({
    setNames: names,
    setName: names.length === 1 ? names[0] : ''
  });
});
