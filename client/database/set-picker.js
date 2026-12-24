// Wires the Floating Command-Palette #set-modal into the Database page with
// full 2-way sync for Sets, Level (difficulties), and Year range between the
// floating bubble and React QueryForm state.

import api from '../api/index.js';
import { initSetSelector } from '../utilities/set-selector.js';
import { setsInSeries, parseYear } from '../utilities/set-series.js';

function normalizeNames (names) {
  if (Array.isArray(names)) {
    return [...new Set(names.map(s => String(s || '').trim()).filter(Boolean))];
  }
  const s = String(names || '').trim();
  return s ? [s] : [];
}

function normalizeDiffsToNums (diffs) {
  if (!Array.isArray(diffs)) return [];
  return [...new Set(diffs.map(d => Number(d)).filter(n => n === 1 || n === 5 || n === 10))];
}

function datasetMinYear (sets) {
  let min = Infinity;
  for (const name of sets) {
    const y = parseYear(name);
    if (y !== null && y < min) min = y;
  }
  return Number.isFinite(min) ? min : 2010;
}

const ALL_SETS = api.getSetList();
const MIN_DATA_YEAR = datasetMinYear(ALL_SETS);

function parseListParam (raw) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.map(String).filter(Boolean);
  } catch { /* fall back to CSV */ }
  return String(raw).split(',').map(s => s.trim()).filter(Boolean);
}

function initialFiltersFromUrl () {
  const fromWindow = window.__dbInitialFilters;
  const params = new URLSearchParams(window.location.search);

  let setNames = [];
  if (Array.isArray(fromWindow?.setNames)) {
    setNames = normalizeNames(fromWindow.setNames);
  } else if (Array.isArray(window.__dbInitialSetNames)) {
    setNames = normalizeNames(window.__dbInitialSetNames);
  } else {
    const series = params.get('series');
    if (series) {
      setNames = setsInSeries(ALL_SETS, series);
    } else {
      const rawList = params.get('setNames');
      if (rawList) {
        setNames = normalizeNames(parseListParam(rawList));
      } else {
        const single = params.get('setName');
        if (single) setNames = normalizeNames([single]);
      }
    }
  }

  const rawDiffs = Array.isArray(fromWindow?.difficulties)
    ? fromWindow.difficulties
    : parseListParam(params.get('difficulties'));
  const difficulties = normalizeDiffsToNums(rawDiffs);

  const rawMin = fromWindow && 'minYear' in fromWindow ? fromWindow.minYear : params.get('minYear');
  const rawMax = fromWindow && 'maxYear' in fromWindow ? fromWindow.maxYear : params.get('maxYear');
  const minYear = rawMin !== '' && rawMin != null && Number.isFinite(Number(rawMin)) ? Number(rawMin) : undefined;
  const maxYear = rawMax !== '' && rawMax != null && Number.isFinite(Number(rawMax)) ? Number(rawMax) : null;

  return { setNames, difficulties, minYear, maxYear };
}

const initial = initialFiltersFromUrl();

function notifyReact (detail) {
  window.dispatchEvent(new CustomEvent('db-filters-changed', { detail }));
}

const selector = initSetSelector({
  sets: ALL_SETS,
  isNew: api.isSetNew,
  addedAt: api.setAddedAt,
  isPrivate: api.isSetPrivate,
  state: {
    setName: initial.setNames.length === 1 ? initial.setNames[0] : '',
    setNames: initial.setNames,
    difficulties: initial.difficulties,
    minYear: initial.minYear,
    maxYear: initial.maxYear
  },
  on: {
    onSetNamesChange: (setNames) => {
      const normalized = normalizeNames(setNames);
      notifyReact({ setNames: normalized });
      window.dispatchEvent(new CustomEvent('db-sets-changed', {
        detail: { setNames: normalized }
      }));
    },
    onDifficultiesChange: (difficulties) => {
      notifyReact({
        difficulties: normalizeDiffsToNums(difficulties)
      });
    },
    onYearRangeChange: (minYear, maxYear) => {
      const isFullRange = (minYear == null || Number(minYear) <= MIN_DATA_YEAR) && maxYear == null;
      notifyReact({
        minYear: isFullRange ? '' : (minYear != null ? String(minYear) : ''),
        maxYear: isFullRange ? '' : (maxYear != null ? String(maxYear) : '')
      });
    }
  }
});

function pushFiltersToBubble (filters = {}) {
  const next = {};
  if ('setNames' in filters) {
    const normalized = normalizeNames(filters.setNames);
    next.setNames = normalized;
    next.setName = normalized.length === 1 ? normalized[0] : '';
  }
  if ('difficulties' in filters) {
    next.difficulties = normalizeDiffsToNums(filters.difficulties);
  }
  if ('minYear' in filters) {
    const raw = filters.minYear;
    next.minYear = raw !== '' && raw != null && Number.isFinite(Number(raw)) ? Number(raw) : undefined;
  }
  if ('maxYear' in filters) {
    const raw = filters.maxYear;
    next.maxYear = raw !== '' && raw != null && Number.isFinite(Number(raw)) ? Number(raw) : null;
  }
  selector.setState(next);
}

// Clean bridge so React can push URL / chip-removal / clear-all updates back
// into the Floating Command-Palette Bubble.
window.__dbSetPicker = {
  setNames (names) {
    pushFiltersToBubble({ setNames: names });
  },
  setFilters (filters) {
    pushFiltersToBubble(filters);
  },
  getInitialSetNames () {
    return initial.setNames.slice();
  }
};

window.addEventListener('db-sets-sync', (event) => {
  pushFiltersToBubble(event.detail || {});
});

window.addEventListener('db-filters-sync', (event) => {
  pushFiltersToBubble(event.detail || {});
});
