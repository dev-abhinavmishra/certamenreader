// Unified editorial "Choose a set" modal shared across Singleplayer,
// Multiplayer (Solo & Team), and Database.
//
// Automatically upgrades the contents of `#set-modal` into a consistent
// editorial picker with:
//   - Search input with `/` focus, `Escape` clear-then-close, `Enter` apply
//   - Animated `.m-segmented` scope tabs (`All sets` | `New` | `My Uploads`)
//   - Level chips, Year quick presets (`All years`, `2024+`, `2020+`) + live range
//   - Unbounded upper-year (`maxYear: null`) support for 2026+ sets
//   - Clean "Your Private Uploads" grouping & multiplayer solo-only guardrails
//   - Unified `.m-reveal` round/packet drawer (per-set rounds for 1 set,
//     generic Round 1..Finals filter for 0 or 2+ sets)
//   - Removable selected-set pill bar + match counter
//   - Skeleton loading (`set-grid` / `pills`) and Retry fallback on errors

import { ROUNDS, roundLabel } from './rounds.js';
import {
  DIFF_LABEL,
  parseTournament,
  parseYear,
  parseDifficultyValue,
  isStandardSetName,
  levelWord
} from './set-series.js';
import {
  initSegmented,
  setReveal,
  renderLoading,
  clearLoadingTimer,
  renderLoadError,
  showToast
} from './motion.js';

const LEVEL_ORDER = { 1: 0, 5: 1, 10: 2 };

function escapeHtml (s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function normalizeSetNames (value) {
  if (Array.isArray(value)) {
    return [...new Set(value.map(s => String(s || '').trim()).filter(Boolean))];
  }
  const single = String(value || '').trim();
  return single ? [single] : [];
}

/**
 * Initialize (and upgrade) the unified `#set-modal` set selector.
 *
 * @param {Object}   opts
 * @param {string[]} opts.sets               All available set names.
 * @param {Function} [opts.loadSets]         Optional async () => string[] fallback if sets aren't loaded yet.
 * @param {Object}   opts.state              Initial state { setName, setNames, packetNumbers, rounds, difficulties, minYear, maxYear }.
 * @param {Function} [opts.fetchPackets]     async (setName) => Array<{ name, number }>
 * @param {Function} [opts.isNew]            (setName) => boolean
 * @param {Function} [opts.isPrivate]        (setName) => boolean
 * @param {Function} [opts.isLocked]         (setName) => boolean (e.g. signed-out guest)
 * @param {boolean|Function} [opts.canUsePrivate] Whether private uploads can be selected right now (false in multi-user MP rooms).
 * @param {boolean}  [opts.showRoundsFilter] Show generic Round 1..Finals filter inside modal when 0 or 2+ sets selected.
 * @param {string}   [opts.eyebrow]
 * @param {string}   [opts.titleHtml]
 * @param {string}   [opts.lede]
 * @param {string}   [opts.noneText]
 * @param {Object}   opts.on                 Callbacks:
 *   { onSetChange(setName, setNames), onSetNamesChange(setNames),
 *     onPacketsChange(numbers), onRoundsChange(rounds),
 *     onDifficultiesChange(list), onYearRangeChange(minYear, maxYear),
 *     onLockedSet(names), onPrivateBlocked(setName) }
 */
export function initSetSelector ({
  sets = [],
  loadSets,
  state = {},
  on = {},
  fetchPackets,
  isNew,
  isPrivate,
  isLocked,
  canUsePrivate = true,
  showRoundsFilter = false,
  eyebrow,
  titleHtml,
  lede,
  noneText
} = {}) {
  const modal = document.getElementById('set-modal');
  if (!modal) {
    return {
      setState () {},
      setSets () {},
      refreshOpener () {},
      refreshSidebar () {},
      refreshList () {}
    };
  }

  // Capture any page-specific copy from existing static markup before upgrading it.
  const existingEyebrow = modal.querySelector('.ed-eyebrow')?.textContent.trim();
  const existingTitleHtml = modal.querySelector('.modal-title')?.innerHTML.trim();
  const existingLede = modal.querySelector('.ed-modal-lede')?.textContent.trim();
  const existingNoneText = modal.querySelector('#set-modal-current')?.textContent.trim();

  const resolvedEyebrow = eyebrow || existingEyebrow || 'Choose your set';
  const resolvedTitleHtml = titleHtml || existingTitleHtml || 'Pick a <em>set</em>';
  const resolvedLede = lede ?? existingLede ?? '';
  const noneSelectedText = noneText || existingNoneText || 'No set selected — questions will be random';

  // Ensure canonical editorial modal classes & structure across all pages
  modal.classList.add('modal', 'modal-lg', 'ed-modal', 'sp-set-modal');
  let dialog = modal.querySelector('.modal-dialog');
  if (!dialog) {
    dialog = document.createElement('div');
    dialog.className = 'modal-dialog modal-dialog-scrollable';
    modal.appendChild(dialog);
  } else {
    dialog.classList.add('modal-dialog-scrollable');
  }

  dialog.innerHTML = `
    <div class="modal-content">
      <div class="modal-header">
        <div>
          <span class="ed-eyebrow">${escapeHtml(resolvedEyebrow)}</span>
          <h5 class="modal-title">${resolvedTitleHtml}</h5>
        </div>
        <button class="btn-close" data-bs-dismiss="modal" type="button" aria-label="Close"></button>
      </div>
      <div class="modal-body sp-set-modal__body">
        ${resolvedLede ? `<p class="ed-modal-lede">${escapeHtml(resolvedLede)}</p>` : ''}

        <div class="sp-set-toolbar">
          <div class="sp-set-search-wrap">
            <input id="set-modal-search" type="search" class="ed-input sp-set-search" placeholder="Search tournaments, years, or sets…" autocomplete="off" aria-label="Search sets">
            <kbd class="sp-set-search-kbd" aria-hidden="true">/</kbd>
          </div>
          <div class="m-segmented sp-set-scope" id="set-modal-scope" role="tablist" aria-label="Set scope">
            <button type="button" class="m-segmented__btn is-active" role="tab" aria-selected="true" data-value="all">All sets</button>
            <button type="button" class="m-segmented__btn" role="tab" aria-selected="false" data-value="new" hidden>
              New <span class="m-segmented__count" id="set-modal-new-count">0</span>
            </button>
            <button type="button" class="m-segmented__btn" role="tab" aria-selected="false" data-value="private" hidden>
              My Uploads <span class="m-segmented__count" id="set-modal-private-count">0</span>
            </button>
          </div>
        </div>

        <div class="sp-set-filters">
          <div class="sp-set-filter-group">
            <span class="sp-set-filter-label">Level</span>
            <div class="ed-chip-row" id="set-modal-difficulties">
              <label class="ed-chip" data-on="false"><input type="checkbox" value="1"><span>Novice</span></label>
              <label class="ed-chip" data-on="false"><input type="checkbox" value="5"><span>Intermediate</span></label>
              <label class="ed-chip" data-on="false"><input type="checkbox" value="10"><span>Advanced</span></label>
            </div>
          </div>

          <div class="sp-set-filter-group">
            <span class="sp-set-filter-label">Years</span>
            <div class="sp-year-controls">
              <div class="sp-year-presets" id="set-modal-year-presets">
                <button type="button" class="sp-preset-chip" data-preset="all">All years</button>
                <button type="button" class="sp-preset-chip" data-preset="2024">2024+</button>
                <button type="button" class="sp-preset-chip" data-preset="2020">2020+</button>
              </div>
              <div class="ed-year-range sp-year-inputs">
                <input id="set-modal-year-min" type="number" class="ed-input" placeholder="from" aria-label="Minimum year">
                <span class="ed-year-sep">→</span>
                <input id="set-modal-year-max" type="number" class="ed-input" placeholder="to" aria-label="Maximum year">
              </div>
            </div>
          </div>

          <div class="sp-set-filter-group sp-set-filter-group--tournament">
            <label class="sp-set-filter-label" for="set-modal-tournament">Tournament</label>
            <select id="set-modal-tournament" class="ed-input"></select>
          </div>
        </div>

        <div class="ed-modal-section-hdr sp-set-list-hdr">
          <span id="set-modal-match-count">Matching sets</span>
          <button id="set-modal-clear" type="button" class="ed-link">Clear selections</button>
        </div>

        <div id="set-modal-list" class="ed-set-list sp-set-list"></div>

        <div class="m-reveal sp-rounds-reveal" id="set-modal-rounds-reveal" data-open="false">
          <div class="m-reveal__inner">
            <div class="ed-modal-section-hdr ed-modal-packets-hdr" id="set-modal-packets-hdr">
              <span id="set-modal-rounds-title">Rounds</span>
              <button id="set-modal-packets-all" type="button" class="ed-link">Select all</button>
            </div>
            <div class="ed-modal-packets" id="set-modal-packets"></div>
          </div>
        </div>
      </div>

      <div class="sp-selected-bar" id="set-modal-selected-bar">
        <span class="sp-selected-bar__label">Selected</span>
        <div class="sp-selected-pills" id="set-modal-selected-pills"></div>
        <span class="visually-hidden" id="set-modal-current">${escapeHtml(noneSelectedText)}</span>
      </div>

      <div class="modal-footer sp-set-modal__footer">
        <span class="sp-set-modal__hint">Press <kbd>Enter</kbd> to apply · <kbd>Esc</kbd> to clear/close</span>
        <button type="button" class="btn btn-primary m-pressable" id="set-modal-done" data-bs-dismiss="modal">Done</button>
      </div>
    </div>
  `;

  // DOM refs inside modal
  const tournamentSelect = modal.querySelector('#set-modal-tournament');
  const setListEl = modal.querySelector('#set-modal-list');
  const matchCountEl = modal.querySelector('#set-modal-match-count');
  const clearSetBtn = modal.querySelector('#set-modal-clear');
  const yearMinEl = modal.querySelector('#set-modal-year-min');
  const yearMaxEl = modal.querySelector('#set-modal-year-max');
  const yearPresetsEl = modal.querySelector('#set-modal-year-presets');
  const searchEl = modal.querySelector('#set-modal-search');
  const currentEl = modal.querySelector('#set-modal-current');
  const selectedPillsEl = modal.querySelector('#set-modal-selected-pills');
  const scopeContainer = modal.querySelector('#set-modal-scope');
  const newTabBtn = scopeContainer.querySelector('[data-value="new"]');
  const privateTabBtn = scopeContainer.querySelector('[data-value="private"]');
  const newCountEl = modal.querySelector('#set-modal-new-count');
  const privateCountEl = modal.querySelector('#set-modal-private-count');
  const roundsRevealEl = modal.querySelector('#set-modal-rounds-reveal');
  const roundsTitleEl = modal.querySelector('#set-modal-rounds-title');
  const packetsEl = modal.querySelector('#set-modal-packets');
  const packetsAllBtn = modal.querySelector('#set-modal-packets-all');
  const doneBtn = modal.querySelector('#set-modal-done');

  const difficultyInputs = Array.from(
    modal.querySelectorAll('#set-modal-difficulties input[type="checkbox"]')
  );

  // Optional sidebar/trigger mirrors — prefer `#set-card-name` over `#set-name-info`
  // so Multiplayer's live question header (`#set-name-info`) is never overwritten!
  const opener = document.getElementById('open-set-modal');
  const sidebarSetNameEl = document.getElementById('set-card-name') || document.getElementById('set-name-info');
  const sidebarDifficultyEl = document.getElementById('set-card-difficulty');
  const sidebarPacketsEl = document.getElementById('set-card-packets');

  let allSets = Array.isArray(sets) ? sets.slice() : [];
  let activeScope = 'all';
  let minYearBound = 2000;
  let maxYearBound = new Date().getFullYear();
  let cachedPackets = [];
  let packetRequestId = 0;

  if (!Array.isArray(state.rounds)) state.rounds = [];
  if (!Array.isArray(state.packetNumbers)) state.packetNumbers = [];
  if (!Array.isArray(state.difficulties)) state.difficulties = [];

  function allowPrivate () {
    return typeof canUsePrivate === 'function' ? Boolean(canUsePrivate()) : Boolean(canUsePrivate);
  }

  function selectedSetNames () {
    return normalizeSetNames(state.setNames || state.setName);
  }

  function setSelectedSetNames (names) {
    state.setNames = normalizeSetNames(names);
    state.setName = state.setNames.length === 1 ? state.setNames[0] : '';
  }

  function selectionSummary (noneLabel = noneSelectedText) {
    const names = selectedSetNames();
    if (names.length === 0) return noneLabel;
    if (names.length === 1) return names[0];
    if (names.length <= 3) return names.join(', ');
    return `${names.slice(0, 3).join(', ')} +${names.length - 3} more`;
  }

  function emitSetChange () {
    const names = selectedSetNames();
    on.onSetNamesChange?.(names);
    on.onSetChange?.(state.setName, names);
  }

  function shownMaxYear (maxYear) {
    return Number.isFinite(maxYear) && maxYear < maxYearBound ? maxYear : maxYearBound;
  }

  setSelectedSetNames(state.setNames || state.setName);

  // ── Scope segmented control ───────────────────────────────────────────────
  const segmented = initSegmented(scopeContainer, (val) => {
    activeScope = val || 'all';
    renderSetList();
  });

  function updateScopeTabs () {
    const newCount = isNew ? allSets.filter(s => isNew(s)).length : 0;
    const privCount = isPrivate ? allSets.filter(s => isPrivate(s)).length : 0;

    newTabBtn.hidden = newCount === 0;
    newCountEl.textContent = String(newCount);

    privateTabBtn.hidden = privCount === 0;
    privateCountEl.textContent = String(privCount);

    if ((activeScope === 'new' && newCount === 0) || (activeScope === 'private' && privCount === 0)) {
      activeScope = 'all';
      segmented.setValue('all', { silent: true });
    }
    window.requestAnimationFrame(() => segmented.sync(true));
  }

  function rebuildBoundsAndTournaments () {
    const years = allSets.map(parseYear).filter(y => y != null);
    minYearBound = years.length ? Math.min(...years) : 2000;
    maxYearBound = years.length ? Math.max(...years, new Date().getFullYear()) : new Date().getFullYear();

    const standardTournaments = [...new Set(
      allSets
        .filter(s => !isPrivate?.(s) && isStandardSetName(s))
        .map(parseTournament)
    )].sort((a, b) => a.localeCompare(b));

    const prevTournament = tournamentSelect.value;
    tournamentSelect.innerHTML = '';
    const anyOpt = document.createElement('option');
    anyOpt.value = '';
    anyOpt.textContent = 'All tournaments';
    tournamentSelect.appendChild(anyOpt);
    for (const t of standardTournaments) {
      const opt = document.createElement('option');
      opt.value = t;
      opt.textContent = t;
      tournamentSelect.appendChild(opt);
    }
    if (standardTournaments.includes(prevTournament)) {
      tournamentSelect.value = prevTournament;
    }

    yearMinEl.min = minYearBound;
    yearMinEl.max = maxYearBound;
    yearMaxEl.min = minYearBound;
    yearMaxEl.max = maxYearBound;
    yearMinEl.value = Number.isFinite(state.minYear) ? state.minYear : minYearBound;
    yearMaxEl.value = shownMaxYear(state.maxYear);
    syncYearPresets();
    updateScopeTabs();
  }

  function syncYearPresets () {
    const yMin = parseInt(yearMinEl.value, 10);
    const yMax = parseInt(yearMaxEl.value, 10);
    const atTop = !Number.isFinite(yMax) || yMax >= maxYearBound;
    yearPresetsEl.querySelectorAll('.sp-preset-chip').forEach(btn => {
      const p = btn.dataset.preset;
      let active = false;
      if (p === 'all') active = atTop && (!Number.isFinite(yMin) || yMin <= minYearBound);
      else active = atTop && yMin === parseInt(p, 10);
      btn.setAttribute('data-on', active ? 'true' : 'false');
    });
  }

  // Sync difficulty checkboxes
  function syncChipFromCheckbox (input) {
    const chip = input.closest('.ed-chip');
    if (chip) chip.setAttribute('data-on', input.checked ? 'true' : 'false');
  }

  for (const input of difficultyInputs) {
    input.checked = (state.difficulties || []).includes(parseInt(input.value, 10));
    syncChipFromCheckbox(input);
  }

  function currentDifficulties () {
    return difficultyInputs.filter(i => i.checked).map(i => parseInt(i.value, 10));
  }

  // ── Render set list ───────────────────────────────────────────────────────
  function makeSetChip (name, { fullLabel = false } = {}) {
    const dv = parseDifficultyValue(name);
    const priv = Boolean(isPrivate?.(name));
    const soloBlocked = priv && !allowPrivate();
    const locked = Boolean(isLocked?.(name));

    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = `ed-level-chip${fullLabel ? ' sp-full-set-chip' : ''}`;
    chip.dataset.set = name;
    if (dv) chip.dataset.d = dv;
    chip.title = name;

    const tags = [];
    if (priv) tags.push('<span class="ed-mini-chip" data-private="true">Private</span>');
    if (isNew?.(name)) tags.push('<span class="ed-mini-chip" data-new="true">New</span>');
    if (soloBlocked) {
      chip.dataset.soloOnly = 'true';
      chip.setAttribute('aria-disabled', 'true');
      chip.title = `${name} — Solo rooms only (private uploads can only be played when you're alone in a room)`;
      tags.push('<span class="ed-mini-chip" data-solo-only="true">Solo rooms only</span>');
    } else if (locked) {
      chip.dataset.locked = 'true';
      chip.title = `${name} (log in to play)`;
    }

    const displayLabel = fullLabel ? name : levelWord(name);
    chip.innerHTML = `<span class="sp-chip-text">${escapeHtml(displayLabel)}</span>${tags.join('')}`;

    chip.addEventListener('click', () => {
      if (soloBlocked) {
        if (on.onPrivateBlocked) on.onPrivateBlocked(name);
        else showToast('Private uploads can only be played when you are alone in a room.', { type: 'info' });
        return;
      }
      toggleSets([name], !selectedSetNames().includes(name));
    });
    return chip;
  }

  function renderSetList () {
    clearLoadingTimer(setListEl);
    const tournament = tournamentSelect.value;
    const diffs = currentDifficulties();
    const yMin = parseInt(yearMinEl.value, 10);
    const yMax = parseInt(yearMaxEl.value, 10);
    const search = (searchEl?.value || '').trim().toLowerCase();

    const filtered = allSets.filter(s => {
      if (activeScope === 'new' && !isNew?.(s)) return false;
      if (activeScope === 'private' && !isPrivate?.(s)) return false;

      const priv = Boolean(isPrivate?.(s));
      const standard = isStandardSetName(s);

      if (tournament && parseTournament(s) !== tournament) return false;
      if (diffs.length) {
        const dv = parseDifficultyValue(s);
        if (!diffs.includes(dv)) return false;
      }
      const y = parseYear(s);
      if (y != null && Number.isFinite(yMin) && y < yMin) return false;
      if (y != null && Number.isFinite(yMax) && y > yMax) return false;
      if (search && !s.toLowerCase().includes(search)) return false;
      // Keep non-standard private sets visible when browsing "My Uploads"
      if (activeScope === 'private' && !priv) return false;
      if (!standard && tournament && parseTournament(s) !== tournament) return false;
      return true;
    });

    const selectedCount = selectedSetNames().length;
    if (matchCountEl) {
      matchCountEl.textContent = `${filtered.length} matching set${filtered.length === 1 ? '' : 's'}${selectedCount ? ` · ${selectedCount} selected` : ''}`;
    }

    setListEl.innerHTML = '';
    if (filtered.length === 0) {
      setListEl.innerHTML = `
        <div class="ed-set-empty">
          No sets match these filters.
          ${search || tournament || diffs.length || activeScope !== 'all'
            ? '<button type="button" class="ed-link ms-2" id="set-modal-reset-filters">Reset filters</button>'
            : ''}
        </div>`;
      setListEl.querySelector('#set-modal-reset-filters')?.addEventListener('click', resetFilters);
      return;
    }

    const privateSets = [];
    const nonStandardPublic = [];
    const standardSets = [];

    for (const name of filtered) {
      if (isPrivate?.(name)) privateSets.push(name);
      else if (!isStandardSetName(name)) nonStandardPublic.push(name);
      else standardSets.push(name);
    }

    // 1. Dedicated "Your Private Uploads" group at the top (clean full names, no "—" year)
    if (privateSets.length > 0) {
      const privGroup = document.createElement('div');
      privGroup.className = 'ed-set-group ed-set-group--private';
      const soloHint = !allowPrivate()
        ? '<span class="sp-group-hint">Solo rooms only</span>'
        : '';
      privGroup.innerHTML = `
        <div class="ed-set-group-hdr">
          <span class="ed-set-row-title">Your Private Uploads</span>
          <span class="ed-set-group-count">${soloHint}${privateSets.length} set${privateSets.length === 1 ? '' : 's'}</span>
        </div>`;
      const chipsWrap = document.createElement('div');
      chipsWrap.className = 'ed-set-levels sp-private-chips';
      for (const name of privateSets.sort((a, b) => a.localeCompare(b))) {
        chipsWrap.appendChild(makeSetChip(name, { fullLabel: true }));
      }
      privGroup.appendChild(chipsWrap);
      setListEl.appendChild(privGroup);
    }

    // 2. Standard sets grouped by tournament → year (desc) → level chips
    const groups = new Map();
    for (const name of standardSets) {
      const t = parseTournament(name);
      const y = parseYear(name);
      if (!groups.has(t)) groups.set(t, new Map());
      const years = groups.get(t);
      if (!years.has(y)) years.set(y, []);
      years.get(y).push(name);
    }

    for (const t of [...groups.keys()].sort((a, b) => a.localeCompare(b))) {
      const years = groups.get(t);
      const total = [...years.values()].reduce((n, list) => n + list.length, 0);
      const group = document.createElement('div');
      group.className = 'ed-set-group';
      group.innerHTML = `
        <div class="ed-set-group-hdr">
          <span class="ed-set-row-title">${escapeHtml(t)}</span>
          <span class="ed-set-group-count">${total} set${total === 1 ? '' : 's'}</span>
        </div>`;

      const yearKeys = [...years.keys()].sort((a, b) => (b ?? -Infinity) - (a ?? -Infinity));
      for (const year of yearKeys) {
        const names = years.get(year).sort((a, b) =>
          (LEVEL_ORDER[parseDifficultyValue(a)] ?? 3) - (LEVEL_ORDER[parseDifficultyValue(b)] ?? 3) || a.localeCompare(b));
        const row = document.createElement('div');
        row.className = 'ed-set-year-row';

        const yearBtn = document.createElement('button');
        yearBtn.type = 'button';
        yearBtn.className = 'ed-set-year';
        yearBtn.textContent = String(year);
        yearBtn.title = `Select every level from ${t} ${year}`;
        yearBtn.dataset.sets = JSON.stringify(names);
        yearBtn.addEventListener('click', () => {
          const current = selectedSetNames();
          const allOn = names.every(n => current.includes(n));
          toggleSets(names, !allOn);
        });
        row.appendChild(yearBtn);

        const levels = document.createElement('div');
        levels.className = 'ed-set-levels';
        for (const name of names) {
          levels.appendChild(makeSetChip(name, { fullLabel: false }));
        }
        row.appendChild(levels);
        group.appendChild(row);
      }
      setListEl.appendChild(group);
    }

    // 3. Non-standard public sets (clean full names, no "—" year)
    if (nonStandardPublic.length > 0) {
      const otherGroup = document.createElement('div');
      otherGroup.className = 'ed-set-group';
      otherGroup.innerHTML = `
        <div class="ed-set-group-hdr">
          <span class="ed-set-row-title">Other Sets</span>
          <span class="ed-set-group-count">${nonStandardPublic.length} set${nonStandardPublic.length === 1 ? '' : 's'}</span>
        </div>`;
      const chipsWrap = document.createElement('div');
      chipsWrap.className = 'ed-set-levels';
      for (const name of nonStandardPublic.sort((a, b) => a.localeCompare(b))) {
        chipsWrap.appendChild(makeSetChip(name, { fullLabel: true }));
      }
      otherGroup.appendChild(chipsWrap);
      setListEl.appendChild(otherGroup);
    }

    syncActive();
  }

  function resetFilters () {
    searchEl.value = '';
    tournamentSelect.value = '';
    activeScope = 'all';
    segmented.setValue('all', { silent: true });
    for (const input of difficultyInputs) {
      input.checked = false;
      syncChipFromCheckbox(input);
    }
    state.difficulties = [];
    state.minYear = minYearBound;
    state.maxYear = null;
    yearMinEl.value = minYearBound;
    yearMaxEl.value = maxYearBound;
    syncYearPresets();
    renderSetList();
    refreshSidebar();
    on.onDifficultiesChange?.([]);
    on.onYearRangeChange?.(minYearBound, null);
  }

  function syncActive () {
    const current = selectedSetNames();
    setListEl.querySelectorAll('.ed-level-chip').forEach(el => {
      if (current.includes(el.dataset.set)) el.setAttribute('data-active', 'true');
      else el.removeAttribute('data-active');
    });
    setListEl.querySelectorAll('.ed-set-year').forEach(el => {
      const names = JSON.parse(el.dataset.sets || '[]');
      if (names.length && names.every(n => current.includes(n))) el.setAttribute('data-active', 'true');
      else el.removeAttribute('data-active');
    });
    if (clearSetBtn) clearSetBtn.disabled = current.length === 0;
  }

  function toggleSets (names, selected) {
    if (selected && isLocked) {
      const locked = names.filter(n => isLocked(n));
      if (locked.length > 0) {
        on.onLockedSet?.(locked);
        names = names.filter(n => !isLocked(n));
        if (names.length === 0) return;
      }
    }
    const next = selectedSetNames().filter(n => !names.includes(n));
    if (selected) next.push(...names);
    setSelectedSetNames(next);
    state.packetNumbers = [];
    syncActive();
    refreshOpener();
    refreshCurrent();
    refreshSidebar();
    emitSetChange();
    loadRoundsSection();
  }

  // ── Unified Rounds / Packets Drawer (.m-reveal) ───────────────────────────
  async function loadRoundsSection (forceRetry = false) {
    const names = selectedSetNames();

    // Case A: 1 set selected and caller supports per-set packets
    if (names.length === 1 && fetchPackets) {
      const setName = names[0];
      const reqId = ++packetRequestId;
      roundsTitleEl.textContent = `Rounds in ${setName}`;
      packetsAllBtn.hidden = false;
      packetsAllBtn.dataset.mode = 'packets';
      setReveal(roundsRevealEl, true);
      renderLoading(packetsEl, 'pills', 6);
      try {
        const list = (await fetchPackets(setName, { forceRetry })) || [];
        if (reqId !== packetRequestId) return;
        cachedPackets = list;
        clearLoadingTimer(packetsEl);
        renderPackets();
      } catch {
        if (reqId !== packetRequestId) return;
        cachedPackets = [];
        renderLoadError(packetsEl, {
          title: 'Could not load rounds',
          message: `Failed to fetch rounds for ${setName}.`,
          retryLabel: 'Retry',
          onRetry: () => loadRoundsSection(true)
        });
      }
      return;
    }

    // Case B: 0 or 2+ sets selected + caller uses generic Round 1..Finals filter
    packetRequestId++;
    cachedPackets = [];
    if (showRoundsFilter) {
      roundsTitleEl.textContent = 'Filter by round (optional)';
      packetsAllBtn.dataset.mode = 'rounds';
      setReveal(roundsRevealEl, true);
      renderGenericRounds();
      return;
    }

    // Case C: Database (no generic round filter inside modal)
    clearLoadingTimer(packetsEl);
    packetsEl.innerHTML = '';
    setReveal(roundsRevealEl, false);
  }

  function updatePacketsToggleLabel () {
    if (packetsAllBtn.dataset.mode === 'packets') {
      const allOn = cachedPackets.length > 0 &&
        cachedPackets.every(p => (state.packetNumbers || []).map(Number).includes(p.number));
      packetsAllBtn.textContent = allOn ? 'Clear' : 'Select all';
      packetsAllBtn.hidden = cachedPackets.length === 0;
    } else if (packetsAllBtn.dataset.mode === 'rounds') {
      const hasAny = (state.rounds || []).length > 0;
      packetsAllBtn.textContent = hasAny ? 'Clear rounds' : 'All rounds';
      packetsAllBtn.hidden = !hasAny;
    }
  }

  function renderPackets () {
    if (cachedPackets.length === 0) {
      packetsEl.innerHTML = '<div class="ed-set-empty">No rounds found for this set.</div>';
      updatePacketsToggleLabel();
      return;
    }
    packetsEl.innerHTML = '';
    const selected = new Set((state.packetNumbers || []).map(Number));
    for (const pkt of cachedPackets) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'packet-chip m-pressable';
      chip.textContent = roundLabel(pkt);
      if (pkt.name) chip.title = pkt.name;
      chip.dataset.packetNumber = pkt.number;
      chip.setAttribute('data-on', selected.has(pkt.number) ? 'true' : 'false');
      chip.addEventListener('click', () => {
        const isOn = chip.getAttribute('data-on') === 'true';
        chip.setAttribute('data-on', isOn ? 'false' : 'true');
        const numbers = Array.from(packetsEl.querySelectorAll('.packet-chip[data-on="true"]'))
          .map(el => parseInt(el.dataset.packetNumber, 10));
        state.packetNumbers = numbers;
        updatePacketsToggleLabel();
        refreshOpener();
        refreshSidebar();
        on.onPacketsChange?.(numbers);
      });
      packetsEl.appendChild(chip);
    }
    updatePacketsToggleLabel();
  }

  function renderGenericRounds () {
    packetsEl.innerHTML = '';
    const active = new Set(state.rounds || []);
    for (const round of ROUNDS) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'packet-chip m-pressable';
      chip.textContent = round;
      chip.dataset.round = round;
      chip.setAttribute('data-on', active.has(round) ? 'true' : 'false');
      chip.addEventListener('click', () => {
        const isOn = chip.getAttribute('data-on') === 'true';
        chip.setAttribute('data-on', isOn ? 'false' : 'true');
        const rounds = Array.from(packetsEl.querySelectorAll('.packet-chip[data-on="true"]'))
          .map(el => el.dataset.round);
        state.rounds = rounds;
        updatePacketsToggleLabel();
        refreshSidebar();
        on.onRoundsChange?.(rounds);
      });
      packetsEl.appendChild(chip);
    }
    updatePacketsToggleLabel();
  }

  packetsAllBtn.addEventListener('click', () => {
    if (packetsAllBtn.dataset.mode === 'packets') {
      const allOn = cachedPackets.length > 0 &&
        Array.from(packetsEl.querySelectorAll('.packet-chip'))
          .every(c => c.getAttribute('data-on') === 'true');
      const next = allOn ? [] : cachedPackets.map(p => p.number);
      packetsEl.querySelectorAll('.packet-chip').forEach(c => {
        const n = parseInt(c.dataset.packetNumber, 10);
        c.setAttribute('data-on', next.includes(n) ? 'true' : 'false');
      });
      state.packetNumbers = next;
      updatePacketsToggleLabel();
      refreshOpener();
      refreshSidebar();
      on.onPacketsChange?.(next);
    } else if (packetsAllBtn.dataset.mode === 'rounds') {
      state.rounds = [];
      packetsEl.querySelectorAll('.packet-chip').forEach(c => c.setAttribute('data-on', 'false'));
      updatePacketsToggleLabel();
      refreshSidebar();
      on.onRoundsChange?.([]);
    }
  });

  // ── Removable selected-set pill bar & sidebar sync ────────────────────────
  function refreshCurrent () {
    const names = selectedSetNames();
    if (currentEl) currentEl.textContent = selectionSummary();

    if (!selectedPillsEl) return;
    selectedPillsEl.innerHTML = '';
    if (names.length === 0) {
      const empty = document.createElement('span');
      empty.className = 'sp-selected-empty';
      empty.textContent = noneSelectedText;
      selectedPillsEl.appendChild(empty);
      return;
    }

    for (const name of names) {
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = 'sp-selected-pill m-pressable';
      pill.title = `Remove ${name}`;
      pill.innerHTML = `<span>${escapeHtml(name)}</span><span class="sp-selected-pill__x" aria-hidden="true">×</span>`;
      pill.addEventListener('click', () => toggleSets([name], false));
      selectedPillsEl.appendChild(pill);
    }
  }

  function refreshOpener () {
    if (!opener) return;
    opener.textContent = selectedSetNames().length ? 'Change' : 'Choose';
  }

  function refreshSidebar () {
    const names = selectedSetNames();
    if (sidebarSetNameEl) {
      sidebarSetNameEl.textContent = selectionSummary('No set selected');
    }
    if (sidebarDifficultyEl) {
      const diffs = state.difficulties || [];
      if (names.length === 1) {
        const dv = parseDifficultyValue(names[0]);
        sidebarDifficultyEl.textContent = dv ? DIFF_LABEL[dv] : 'Set selected';
        sidebarDifficultyEl.classList.add('chip-active');
      } else if (names.length > 1) {
        sidebarDifficultyEl.textContent = `${names.length} sets selected`;
        sidebarDifficultyEl.classList.add('chip-active');
      } else if (diffs.length && diffs.length < 3) {
        sidebarDifficultyEl.textContent = `Random · ${diffs.map(d => DIFF_LABEL[d]).join('/')}`;
        sidebarDifficultyEl.classList.remove('chip-active');
      } else {
        sidebarDifficultyEl.textContent = 'Random · all levels';
        sidebarDifficultyEl.classList.remove('chip-active');
      }
    }
    if (sidebarPacketsEl) {
      const pktCount = (state.packetNumbers || []).length;
      const roundList = state.rounds || [];
      if (names.length === 1 && pktCount > 0) {
        sidebarPacketsEl.textContent = `${pktCount} round${pktCount === 1 ? '' : 's'}`;
        sidebarPacketsEl.hidden = false;
      } else if (names.length !== 1 && roundList.length > 0) {
        sidebarPacketsEl.textContent = roundList.length <= 2
          ? roundList.join(' · ')
          : `${roundList.length} rounds`;
        sidebarPacketsEl.hidden = false;
      } else {
        sidebarPacketsEl.hidden = true;
      }
    }
  }

  // ── Filter & keyboard wiring ──────────────────────────────────────────────
  tournamentSelect.addEventListener('change', renderSetList);
  searchEl.addEventListener('input', renderSetList);

  for (const input of difficultyInputs) {
    input.addEventListener('change', () => {
      syncChipFromCheckbox(input);
      state.difficulties = currentDifficulties();
      renderSetList();
      refreshOpener();
      refreshSidebar();
      on.onDifficultiesChange?.(state.difficulties);
    });
  }

  function applyYearValues (yMinRaw, yMaxRaw, { normalizeInputs = true } = {}) {
    let yMin = parseInt(yMinRaw, 10);
    let yMax = parseInt(yMaxRaw, 10);
    if (!Number.isFinite(yMin)) yMin = minYearBound;
    if (!Number.isFinite(yMax)) yMax = maxYearBound;
    if (normalizeInputs && yMin > yMax) {
      [yMin, yMax] = [yMax, yMin];
    }
    if (normalizeInputs) {
      yearMinEl.value = yMin;
      yearMaxEl.value = yMax;
    }
    state.minYear = yMin;
    state.maxYear = yMax >= maxYearBound ? null : yMax;
    syncYearPresets();
    renderSetList();
    refreshOpener();
    on.onYearRangeChange?.(yMin, state.maxYear);
  }

  function handleYearInput () {
    const rawMin = yearMinEl.value.trim();
    const rawMax = yearMaxEl.value.trim();
    const minOk = rawMin === '' || /^\d{4}$/.test(rawMin);
    const maxOk = rawMax === '' || /^\d{4}$/.test(rawMax);
    if (!minOk || !maxOk) return;
    applyYearValues(rawMin, rawMax, { normalizeInputs: false });
  }

  yearMinEl.addEventListener('input', handleYearInput);
  yearMaxEl.addEventListener('input', handleYearInput);
  yearMinEl.addEventListener('change', () => applyYearValues(yearMinEl.value, yearMaxEl.value, { normalizeInputs: true }));
  yearMaxEl.addEventListener('change', () => applyYearValues(yearMinEl.value, yearMaxEl.value, { normalizeInputs: true }));

  yearPresetsEl.addEventListener('click', (e) => {
    const btn = e.target.closest('.sp-preset-chip');
    if (!btn) return;
    const preset = btn.dataset.preset;
    const nextMin = preset === 'all' ? minYearBound : Math.max(minYearBound, parseInt(preset, 10));
    applyYearValues(nextMin, maxYearBound, { normalizeInputs: true });
  });

  clearSetBtn.addEventListener('click', () => {
    setSelectedSetNames([]);
    state.packetNumbers = [];
    syncActive();
    refreshOpener();
    refreshCurrent();
    refreshSidebar();
    emitSetChange();
    loadRoundsSection();
  });

  // Modal lifecycle & keyboard ergonomics
  modal.addEventListener('shown.bs.modal', () => {
    updateScopeTabs();
    segmented.sync(true);
    renderSetList();
    searchEl.focus({ preventScroll: true });
  });

  modal.addEventListener('keydown', (e) => {
    const tag = (document.activeElement?.tagName || '').toLowerCase();
    const inInput = tag === 'input' || tag === 'textarea' || tag === 'select';

    if (e.key === '/' && !inInput) {
      e.preventDefault();
      searchEl.focus({ preventScroll: true });
      return;
    }

    if (e.key === 'Escape' && searchEl.value.trim() !== '') {
      e.preventDefault();
      e.stopPropagation();
      searchEl.value = '';
      renderSetList();
      searchEl.focus({ preventScroll: true });
      return;
    }

    if (e.key === 'Enter' && document.activeElement === searchEl) {
      e.preventDefault();
      doneBtn.click();
    }
  });

  // ── Optional async set list loader (with skeleton + retry) ────────────────
  async function fetchSetsAsync () {
    if (typeof loadSets !== 'function') return;
    renderLoading(setListEl, 'set-grid', 4, { slowText: 'Loading set library…' });
    try {
      const loaded = await loadSets();
      clearLoadingTimer(setListEl);
      allSets = Array.isArray(loaded) ? loaded.slice() : [];
      rebuildBoundsAndTournaments();
      renderSetList();
      refreshCurrent();
      refreshOpener();
      refreshSidebar();
      loadRoundsSection();
    } catch {
      renderLoadError(setListEl, {
        title: 'Could not load sets',
        message: 'Check your connection and try loading the set library again.',
        retryLabel: 'Retry',
        onRetry: fetchSetsAsync
      });
    }
  }

  // Initial render
  rebuildBoundsAndTournaments();
  if (allSets.length === 0 && typeof loadSets === 'function') {
    fetchSetsAsync();
  } else {
    renderSetList();
  }
  refreshCurrent();
  refreshOpener();
  refreshSidebar();
  loadRoundsSection();

  return {
    setState (next = {}) {
      if (Array.isArray(next.setNames)) setSelectedSetNames(next.setNames);
      else if (typeof next.setName === 'string') setSelectedSetNames(next.setName);
      if (Array.isArray(next.difficulties)) {
        state.difficulties = next.difficulties.slice();
        for (const input of difficultyInputs) {
          input.checked = state.difficulties.includes(parseInt(input.value, 10));
          syncChipFromCheckbox(input);
        }
      }
      if (Number.isFinite(next.minYear)) {
        state.minYear = next.minYear;
        yearMinEl.value = next.minYear;
      }
      if (Number.isFinite(next.maxYear) || next.maxYear === null) {
        state.maxYear = next.maxYear;
        yearMaxEl.value = shownMaxYear(next.maxYear);
      }
      if (Array.isArray(next.packetNumbers)) {
        state.packetNumbers = next.packetNumbers.slice();
      }
      if (Array.isArray(next.rounds)) {
        state.rounds = next.rounds.slice();
      }
      syncYearPresets();
      renderSetList();
      refreshCurrent();
      refreshOpener();
      refreshSidebar();
      loadRoundsSection();
    },
    setSets (nextSets) {
      allSets = Array.isArray(nextSets) ? nextSets.slice() : [];
      rebuildBoundsAndTournaments();
      renderSetList();
      refreshCurrent();
      refreshSidebar();
    },
    refreshOpener,
    refreshSidebar,
    refreshList: renderSetList
  };
}

export { parseTournament, parseYear, parseDifficultyValue };
