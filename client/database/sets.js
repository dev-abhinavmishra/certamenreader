// Browse every set: smooth click-to-expand .m-reveal accordion cards (no
// clipping hover popovers), quick Level & Year filter pills, skeleton loading
// with Retry fallback, and direct "Read set" + "Play in Singleplayer" actions.

import { parseTournament, parseYear, parseDifficultyValue } from '../utilities/set-series.js';
import { escapeHTML } from '../utilities/strings.js';
import { setReveal, renderLoading, clearLoadingTimer, renderLoadError, revealWhenReady } from '../utilities/motion.js';

const listEl = document.getElementById('sets-list');
const filterEl = document.getElementById('sets-filter');
const countEl = document.getElementById('sets-count');
const levelPillsEl = document.getElementById('sets-level-pills');
const yearPillsEl = document.getElementById('sets-year-pills');

const LEVEL_ORDER = { 1: 0, 5: 1, 10: 2 };
const NEW_SET_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const SINGLEPLAYER_QUERY_KEY = 'singleplayer-tossup-query';
const SINGLEPLAYER_QUERY_VERSION = '04-26-2026';

let sets = [];
let setMeta = {};
let selectedLevel = ''; // '' | '1' | '5' | '10'
let selectedYear = ''; // '' | '2026' | ... | 'older'
const openTournaments = new Set();

const levelWord = name => {
  const parts = String(name).trim().split(/\s+/);
  return parts.length >= 3 ? parts[parts.length - 2] : name;
};

const setUrl = name => '/db/set?' + new URLSearchParams({ set: name });

function isSetNew (name) {
  const meta = setMeta?.[name];
  if (!meta?.createdAt) return false;
  const t = Date.parse(meta.createdAt);
  return Number.isFinite(t) && (Date.now() - t < NEW_SET_WINDOW_MS);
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
    const dv = parseDifficultyValue(name);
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
    const total = [...years.values()].reduce((n, list) => n + list.length, 0);
    const yearKeys = [...years.keys()].sort((a, b) => (b ?? -Infinity) - (a ?? -Infinity));
    const spanText = yearKeys.length > 1 && yearKeys[0] && yearKeys[yearKeys.length - 1]
      ? `${yearKeys[yearKeys.length - 1]}–${yearKeys[0]}`
      : (yearKeys[0] ?? '');
    const isOpen = autoExpand || openTournaments.has(tournament);

    const rows = yearKeys.map(year => {
      const items = years.get(year)
        .sort((a, b) => (LEVEL_ORDER[parseDifficultyValue(a)] ?? 3) - (LEVEL_ORDER[parseDifficultyValue(b)] ?? 3) || a.localeCompare(b))
        .map(name => {
          const d = parseDifficultyValue(name);
          const newBadge = isSetNew(name) ? '<span class="ed-mini-chip" data-new="true">New</span>' : '';
          const privBadge = isSetPrivate(name) ? '<span class="ed-mini-chip" data-private="true">Private</span>' : '';
          return `
            <div class="sets-item-pill">
              <a class="ed-level-chip sets-item-read" href="${setUrl(name)}" title="Read ${escapeHTML(name)}"${d ? ` data-d="${d}"` : ''}>
                ${escapeHTML(levelWord(name))}${privBadge}${newBadge}
              </a>
              <button type="button" class="sets-item-play m-pressable" data-play-set="${escapeHTML(name)}" title="Play ${escapeHTML(name)} in Singleplayer" aria-label="Play ${escapeHTML(name)} in Singleplayer">
                Play ↗
              </button>
            </div>`;
        }).join('');
      return `
        <div class="sets-year-row">
          <span class="ed-set-year">${year ?? '—'}</span>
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
    buildYearPills();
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

const loaded = loadSets();
revealWhenReady(document.querySelector('.sets-dock'), loaded);
revealWhenReady(listEl, loaded);
