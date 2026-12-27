// Browse every set: smooth click-to-expand .m-reveal accordion cards (no
// clipping hover popovers), quick Level & Year filter pills, skeleton loading
// with Retry fallback, and direct "Read set" + "Play in Singleplayer" actions.

import { isRecentlyAdded, isOfficialSampleSetName, parseTournament, parseYear, parseDifficultyValue, setLevel, compareSetNames } from '../utilities/set-series.js';
import { levelLabel } from '../utilities/levels.js';
import { escapeHTML } from '../utilities/strings.js';
import { setReveal, renderLoading, clearLoadingTimer, renderLoadError } from '../utilities/motion.js';

const listEl = document.getElementById('sets-list');
const filterEl = document.getElementById('sets-filter');
const countEl = document.getElementById('sets-count');
const levelPillsEl = document.getElementById('sets-level-pills');
const yearPillsEl = document.getElementById('sets-year-pills');

const SINGLEPLAYER_QUERY_KEY = 'singleplayer-tossup-query';
const SINGLEPLAYER_QUERY_VERSION = '04-26-2026';

let sets = [];
let setMeta = {};
let selectedLevel = ''; // '' | '1' | '5' | '10'
let selectedYear = ''; // '' | '2026' | ... | 'older'
const openTournaments = new Set();

const levelForSet = name => setMeta?.[name]?.level ?? parseDifficultyValue(name) ?? setLevel(name);

const levelWord = name => {
  if (isOfficialSampleSetName(name)) {
    const setNumber = String(name).trim().split(/\s+/).pop();
    return `Set ${setNumber}`;
  }
  const level = levelForSet(name);
  return level ? levelLabel(level) : name;
};

const setUrl = name => '/db/set?' + new URLSearchParams({ set: name });

function isSetNew (name) {
  return !isSetPrivate(name) && isRecentlyAdded(setMeta?.[name]?.createdAt);
}

function isSetPrivate (name) {
  return setMeta?.[name]?.private === true;
}

function playSetInSingleplayer (name) {
  if (!name) return;
  try {
    const existing = JSON.parse(window.localStorage.getItem(SINGLEPLAYER_QUERY_KEY) || 'null') || {};
    const next = {
      alternateSubcategories: [],
      categories: [],
      difficulties: [],
      minYear: 2010,
      maxYear: null,
      rounds: [],
      standardOnly: false,
      subcategories: [],
      ...existing,
      setName: name,
      setNames: [name],
      packetNumbers: [],
      version: SINGLEPLAYER_QUERY_VERSION
    };
    window.localStorage.setItem(SINGLEPLAYER_QUERY_KEY, JSON.stringify(next));
  } catch { /* ignore */ }
  window.location.href = '/singleplayer/tossups';
}

function buildYearPills () {
  const years = [...new Set(sets.map(parseYear).filter(Boolean))].sort((a, b) => b - a);
  const recentYears = years.slice(0, 6);
  const hasOlder = years.length > recentYears.length;
  const oldestRecent = recentYears[recentYears.length - 1];

  const pills = [
    `<button type="button" class="sets-pill m-pressable" data-year="" data-on="${selectedYear === '' ? 'true' : 'false'}" aria-pressed="${selectedYear === ''}">All years</button>`,
    ...recentYears.map(y =>
      `<button type="button" class="sets-pill m-pressable" data-year="${y}" data-on="${selectedYear === String(y) ? 'true' : 'false'}" aria-pressed="${selectedYear === String(y)}">${y}</button>`
    )
  ];
  if (hasOlder) {
    pills.push(`<button type="button" class="sets-pill m-pressable" data-year="older" data-cutoff="${oldestRecent}" data-on="${selectedYear === 'older' ? 'true' : 'false'}" aria-pressed="${selectedYear === 'older'}">Before ${oldestRecent}</button>`);
  }
  yearPillsEl.innerHTML = `<span class="sets-pill-lbl">Year</span>${pills.join('')}`;
}

function matchesFilters (name, terms, olderCutoff) {
  if (terms.length && !terms.every(term => name.toLowerCase().includes(term))) return false;
  if (selectedLevel) {
    const dv = levelForSet(name);
    if (String(dv) !== selectedLevel) return false;
  }
  if (selectedYear) {
    const y = parseYear(name);
    if (selectedYear === 'older') {
      if (y == null || (olderCutoff && y >= olderCutoff)) return false;
    } else if (String(y) !== selectedYear) {
      return false;
    }
  }
  return true;
}

function render () {
  const terms = filterEl.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const olderBtn = yearPillsEl.querySelector('[data-year="older"]');
  const olderCutoff = olderBtn ? parseInt(olderBtn.dataset.cutoff, 10) : null;

  const matching = sets.filter(name => matchesFilters(name, terms, olderCutoff));
  countEl.textContent = `${matching.length} set${matching.length === 1 ? '' : 's'}`;

  if (matching.length === 0) {
    listEl.innerHTML = `
      <div class="sets-empty">
        <strong>No sets match these filters.</strong>
        <p>Try clearing a level or year pill, or broadening your search term.</p>
        <button type="button" class="btn btn-sm btn-outline-secondary m-pressable" id="sets-reset-filters">Reset filters</button>
      </div>`;
    listEl.querySelector('#sets-reset-filters')?.addEventListener('click', () => {
      filterEl.value = '';
      selectedLevel = '';
      selectedYear = '';
      syncPills();
      render();
    });
    return;
  }

  const groups = new Map();
  for (const name of matching) {
    const tournament = parseTournament(name);
    const year = parseYear(name);
    if (!groups.has(tournament)) groups.set(tournament, new Map());
    const years = groups.get(tournament);
    if (!years.has(year)) years.set(year, []);
    years.get(year).push(name);
  }

  const autoExpand = groups.size <= 3 && (terms.length > 0 || Boolean(selectedLevel) || Boolean(selectedYear));

  listEl.innerHTML = [...groups.keys()].sort((a, b) => a.localeCompare(b)).map(tournament => {
    const years = groups.get(tournament);
    const allNames = [...years.values()].flat();
    const total = allNames.length;
    // Official sample sets stay in one numerical row (Set 1, Set 2, ... Set 17)
    // instead of being split across year rows in text order.
    const officialGroup = allNames.length > 0 && allNames.every(isOfficialSampleSetName);
    const groupYears = allNames.map(parseYear).filter(y => y != null);
    const officialYearLabel = groupYears.length > 1
      ? `${Math.min(...groupYears)}–${Math.max(...groupYears)}`
      : (groupYears[0] ?? '');
    const yearKeys = officialGroup
      ? ['__official__']
      : [...years.keys()].sort((a, b) => (b ?? -Infinity) - (a ?? -Infinity));
    const spanText = officialGroup
      ? officialYearLabel
      : (yearKeys.length > 1 && yearKeys[0] && yearKeys[yearKeys.length - 1]
        ? `${yearKeys[yearKeys.length - 1]}–${yearKeys[0]}`
        : (yearKeys[0] ?? ''));
    const isOpen = autoExpand || openTournaments.has(tournament);

    const rows = yearKeys.map(year => {
      const items = (officialGroup ? allNames : years.get(year))
        .slice()
        .sort(compareSetNames)
        .map(name => {
          const d = levelForSet(name);
          const newBadge = isSetNew(name) ? '<span class="ed-mini-chip" data-new="true">New</span>' : '';
          const privBadge = isSetPrivate(name) ? '<span class="ed-mini-chip" data-private="true">Private</span>' : '';
          return `
            <div class="sets-item-pill">
              <a class="ed-level-chip sets-item-read" href="${setUrl(name)}" title="Read ${escapeHTML(name)}"${d ? ` data-d="${d}"` : ''}>
                ${escapeHTML(levelWord(name))}${privBadge}${newBadge}
              </a>
              <button type="button" class="sets-item-play m-pressable" data-play-set="${escapeHTML(name)}" title="Play ${escapeHTML(name)} in the Solo Reader" aria-label="Play ${escapeHTML(name)} in the Solo Reader">
                Play ↗
              </button>
            </div>`;
        }).join('');
      return `
        <div class="sets-year-row">
          <span class="ed-set-year">${officialGroup ? officialYearLabel || 'Sets' : (year ?? '—')}</span>
          <div class="sets-year-items">${items}</div>
        </div>`;
    }).join('');

    return `
      <section class="sets-acc-card" data-tournament="${escapeHTML(tournament)}" data-open="${isOpen ? 'true' : 'false'}">
        <button type="button" class="sets-acc-trigger m-pressable" aria-expanded="${isOpen ? 'true' : 'false'}">
          <span class="sets-acc-title">
            <span class="ed-set-row-title">${escapeHTML(tournament)}</span>
            ${spanText ? `<span class="sets-acc-span">${escapeHTML(String(spanText))}</span>` : ''}
          </span>
          <span class="sets-acc-right">
            <span class="ed-set-group-count">${total} set${total === 1 ? '' : 's'}</span>
            <span class="sets-acc-chev" aria-hidden="true">▾</span>
          </span>
        </button>
        <div class="m-reveal sets-acc-panel" data-open="${isOpen ? 'true' : 'false'}" aria-hidden="${isOpen ? 'false' : 'true'}"${isOpen ? '' : ' inert'}>
          <div class="m-reveal__inner">
            <div class="sets-acc-body">${rows}</div>
          </div>
        </div>
      </section>`;
  }).join('');
}

function buildLevelPills () {
  const present = new Set(sets.map(levelForSet).filter(Boolean));
  for (const meta of Object.values(setMeta)) {
    if (meta?.level) present.add(meta.level);
  }
  const levels = [5, 1, 10].filter(value => present.has(value));
  if (selectedLevel && !levels.includes(Number(selectedLevel))) selectedLevel = '';
  levelPillsEl.innerHTML = `
    <span class="sets-pill-lbl">Level</span>
    <button type="button" class="sets-pill m-pressable" data-level="" data-on="true" aria-pressed="true">All</button>
    ${levels.map(value => `<button type="button" class="sets-pill m-pressable" data-level="${value}" data-on="false" aria-pressed="false">${escapeHTML(levelLabel(value))}</button>`).join('')}
  `;
}

function syncPills () {
  levelPillsEl.querySelectorAll('.sets-pill').forEach(btn => {
    const on = btn.dataset.level === selectedLevel;
    btn.setAttribute('data-on', String(on));
    btn.setAttribute('aria-pressed', String(on));
  });
  yearPillsEl.querySelectorAll('.sets-pill').forEach(btn => {
    const on = btn.dataset.year === selectedYear;
    btn.setAttribute('data-on', String(on));
    btn.setAttribute('aria-pressed', String(on));
  });
}

levelPillsEl.addEventListener('click', (event) => {
  const btn = event.target.closest('.sets-pill');
  if (!btn) return;
  selectedLevel = btn.dataset.level || '';
  syncPills();
  render();
});

yearPillsEl.addEventListener('click', (event) => {
  const btn = event.target.closest('.sets-pill');
  if (!btn) return;
  selectedYear = btn.dataset.year || '';
  syncPills();
  render();
});

listEl.addEventListener('click', (event) => {
  const playBtn = event.target.closest('.sets-item-play');
  if (playBtn) {
    event.preventDefault();
    event.stopPropagation();
    playSetInSingleplayer(playBtn.dataset.playSet);
    return;
  }

  const trigger = event.target.closest('.sets-acc-trigger');
  if (!trigger) return;
  const card = trigger.closest('.sets-acc-card');
  const panel = card?.querySelector('.sets-acc-panel');
  if (!card || !panel) return;

  const nextOpen = card.dataset.open !== 'true';
  card.dataset.open = String(nextOpen);
  trigger.setAttribute('aria-expanded', String(nextOpen));
  setReveal(panel, nextOpen);

  const tournament = card.dataset.tournament;
  if (tournament) {
    if (nextOpen) openTournaments.add(tournament);
    else openTournaments.delete(tournament);
  }
});

filterEl.addEventListener('input', render);

async function loadSets () {
  countEl.textContent = 'Loading…';
  renderLoading(listEl, 'set-grid', 8, { slowText: 'Loading tournament set library…' });
  try {
    const res = await fetch('/api/set-list');
    if (res.status === 401) {
      window.location.href = '/user/login?redirect=' + encodeURIComponent(window.location.pathname + window.location.search);
      return;
    }
    if (!res.ok) throw new Error(`Failed with status ${res.status}`);
    const data = await res.json();
    clearLoadingTimer(listEl);
    sets = Array.isArray(data.setList) ? data.setList : [];
    setMeta = data.setMeta || {};
    buildLevelPills();
    buildYearPills();
    syncPills();
    render();
  } catch (err) {
    console.error('Could not load sets:', err);
    countEl.textContent = '';
    renderLoadError(listEl, {
      title: 'Could not load the set library',
      message: 'Check your connection and try again.',
      retryLabel: 'Retry',
      onRetry: loadSets
    });
  }
}

loadSets();
