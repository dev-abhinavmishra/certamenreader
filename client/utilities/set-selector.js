// Floating Apple Command-Palette / iOS 27 Siri-Style Bubble Set Picker
// shared across Singleplayer, Multiplayer (Solo & Team), and Database.
//
// Drop-in upgrade for `#set-modal`:
//   - Translucent frosted glass 3-segment Command Bubble (`Name` | `Level` | `Year` + `Done`)
//   - Smooth sliding active-segment pill highlight + anchored morphing popovers
//   - Multi-column Tournament & Set grids (3-col desktop, 2-col tablet, 1-col mobile)
//   - Compact Level dropdown (High School, Middle School, and College only when present)
//   - Pure vanilla JS + CSS dual-handle Year range slider with unbounded top (`maxYear: null`)
//   - Instant compact Matching Sets tray + `.m-reveal` Unified Round Selection strip
//   - Clean "Your Private Uploads" grouping & multiplayer solo-only guardrails
//   - Keyboard ergonomics: `/` search, `Escape` closes active dropdown first then bubble, `Enter` applies

import { roundLabel, sanitizeRounds, sortPacketList } from './rounds.js';
import { LEVEL_ORDER, levelLabel, levelShort, levelValue } from './levels.js';
import {
  parseTournament,
  parseYear,
  parseDifficultyValue,
  parseOfficialSampleSet,
  isOfficialSampleSetName,
  isStandardSetName,
  levelWord,
  setLevel,
  compareSetNames,
  toLevels
} from './set-series.js';
import {
  setReveal,
  renderLoading,
  clearLoadingTimer,
  renderLoadError,
  showToast
} from './motion.js';

/** New sets shown above the tournaments before "See all". */
const NEW_PREVIEW = 6;

const ICON_SEARCH = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7.5"/><path d="m20 20-3.8-3.8"/></svg>';
const ICON_CHEVRON = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
const ICON_CHECK = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
const ICON_CHECK_SM = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';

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
 * Initialize (and upgrade) the unified `#set-modal` set selector into a
 * floating Apple Command-Palette / Siri-style bubble picker.
 */
export function initSetSelector (opts = {}) {
  const {
    sets = [],
    loadSets,
    state = {},
    on = {},
    fetchPackets,
    isNew,
    addedAt,
    isPrivate,
    isLocked,
    canUsePrivate: initialCanUsePrivate = true,
    showRoundsFilter,
    showGenericRounds,
    rounds: availableRoundLabels = [],
    levels: availableLevelValues = null,
    levelOf,
    noneText,
    // Optional top-level callback aliases for createSetSelector(opts) compatibility
    onSelectionChange,
    onSetChange,
    onSetNamesChange,
    onPacketsChange,
    onRoundsChange,
    onDifficultiesChange,
    onYearRangeChange,
    onLockedSet,
    onPrivateBlocked,
    onApply
  } = opts;

  const callbacks = {
    onSetChange: on.onSetChange || onSetChange,
    onSetNamesChange: on.onSetNamesChange || onSetNamesChange || onSelectionChange,
    onPacketsChange: on.onPacketsChange || onPacketsChange,
    onRoundsChange: on.onRoundsChange || onRoundsChange,
    onDifficultiesChange: on.onDifficultiesChange || onDifficultiesChange,
    onYearRangeChange: on.onYearRangeChange || onYearRangeChange,
    onLockedSet: on.onLockedSet || onLockedSet,
    onPrivateBlocked: on.onPrivateBlocked || onPrivateBlocked,
    onApply: on.onApply || onApply
  };

  const allowGenericRounds = Boolean(showRoundsFilter ?? showGenericRounds ?? false);
  const orderedRoundLabels = sanitizeRounds(availableRoundLabels);
  const modal = document.getElementById('set-modal');
  if (!modal) {
    return {
      setState () {},
      setSets () {},
      refreshOpener () {},
      refreshSidebar () {},
      refreshList () {},
      getSelectedSets () { return []; },
      setSelectedSets () {},
      setCanUsePrivate () {},
      setOnlineCount () {},
      open () {},
      close () {}
    };
  }

  const existingNoneText = modal.querySelector('#set-modal-current')?.textContent.trim();
  const noneSelectedText = noneText || existingNoneText || 'No set selected — questions will be random';

  modal.classList.add('modal', 'sb-modal');
  modal.classList.remove('modal-lg', 'ed-modal', 'sp-set-modal');

  let dialog = modal.querySelector('.modal-dialog');
  if (!dialog) {
    dialog = document.createElement('div');
    dialog.className = 'modal-dialog';
    modal.appendChild(dialog);
  } else {
    dialog.classList.remove('modal-dialog-scrollable', 'modal-dialog-centered');
  }

  dialog.innerHTML = `
    <div class="modal-content">
      <h5 class="visually-hidden" id="set-modal-title">Choose a set</h5>
      <div class="sb-floating-shell" id="sb-floating-shell">
        <div class="sb-pill" id="sb-pill" data-has-active="false">
          <div class="sb-segments" id="sb-segments">
            <span class="sb-pill__slider" id="sb-pill-slider" aria-hidden="true"></span>

            <div class="sb-seg sb-seg--name" id="sb-seg-name" data-field="name" role="group" aria-label="Search by tournament or set name">
              <span class="sb-seg__icon">${ICON_SEARCH}</span>
              <div class="sb-seg__stack">
                <span class="sb-seg__label">Name</span>
                <div class="sb-name-row">
                  <button type="button" class="sb-active-tourney" id="sb-active-tourney" hidden title="Clear tournament filter">
                    <span class="sb-active-tourney__text" id="sb-active-tourney-text"></span>
                    <span class="sb-active-tourney__x" aria-hidden="true">×</span>
                  </button>
                  <input id="set-modal-search" type="search" class="sb-name-input" placeholder="Search sets…" autocomplete="off" spellcheck="false" aria-label="Search sets">
                </div>
              </div>
              <button type="button" class="sb-seg__clear" id="sb-name-clear" hidden aria-label="Clear search">×</button>
            </div>

            <span class="sb-divider" id="sb-div-1" aria-hidden="true"></span>

            <button type="button" class="sb-seg sb-seg--level" id="sb-seg-level" data-field="level" aria-expanded="false" aria-controls="sb-popover">
              <div class="sb-seg__stack">
                <span class="sb-seg__label">Level</span>
                <span class="sb-seg__value" id="sb-level-val" data-active="false">All levels</span>
              </div>
              <span class="sb-seg__chev">${ICON_CHEVRON}</span>
            </button>

            <span class="sb-divider" id="sb-div-2" aria-hidden="true"></span>

            <button type="button" class="sb-seg sb-seg--year" id="sb-seg-year" data-field="year" aria-expanded="false" aria-controls="sb-popover">
              <div class="sb-seg__stack">
                <span class="sb-seg__label">Year</span>
                <span class="sb-seg__value sb-seg__value--mono" id="sb-year-val" data-active="false">All years</span>
              </div>
              <span class="sb-seg__chev">${ICON_CHEVRON}</span>
            </button>
          </div>

          <div class="sb-actions">
            <span class="sb-count-badge" id="sb-count-badge" hidden aria-live="polite">0</span>
            <button type="button" class="sb-done-btn" id="set-modal-done" data-bs-dismiss="modal">
              ${ICON_CHECK}
              <span>Done</span>
            </button>
          </div>
        </div>

        <div class="m-reveal sb-selected-strip" id="sb-selected-strip" data-open="false">
          <div class="m-reveal__inner">
            <div class="sb-selected-card">
              <span class="sb-selected-card__label">Selected</span>
              <div class="sb-selected-pills" id="set-modal-selected-pills"></div>
              <button type="button" class="sb-clear-btn" id="set-modal-clear">Clear</button>
              <span class="visually-hidden" id="set-modal-current">${escapeHtml(noneSelectedText)}</span>
            </div>
          </div>
        </div>

        <div class="sb-popover-stage" id="sb-popover-stage">
          <div class="sb-popover" id="sb-popover" data-open="false" data-panel="">
            <div class="sb-view" id="sb-view-name" data-view="name">
              <div class="sb-panel-hdr">
                <div class="sb-panel-hdr__left" id="sb-name-hdr-left"></div>
                <div class="sb-panel-hdr__right">
                  <div class="sb-scope-group" id="sb-scope-group" role="tablist" aria-label="Set scope" hidden>
                    <button type="button" class="sb-scope-btn is-active" role="tab" aria-selected="true" data-scope="all">All</button>
                    <button type="button" class="sb-scope-btn" role="tab" aria-selected="false" data-scope="new" hidden>
                      New <span class="sb-scope-count" id="sb-new-count">0</span>
                    </button>
                    <button type="button" class="sb-scope-btn" role="tab" aria-selected="false" data-scope="private" hidden>
                      Private <span class="sb-scope-count" id="sb-private-count">0</span>
                    </button>
                  </div>
                  <div id="sb-name-hdr-actions"></div>
                </div>
              </div>
              <div class="sb-name-scroll" id="sb-name-body"></div>
            </div>

            <div class="sb-view" id="sb-view-level" data-view="level">
              <div class="sb-level-list" id="sb-level-list" role="menu" aria-label="Filter by level"></div>
              <div class="sb-level-footer">
                <span>Toggle one or more levels</span>
                <button type="button" class="sb-clear-btn" id="sb-level-reset">All levels</button>
              </div>
            </div>

            <div class="sb-view" id="sb-view-year" data-view="year">
              <div class="sb-year-top">
                <span class="sb-year-readout" id="sb-year-readout">All years</span>
                <button type="button" class="sb-year-reset" id="sb-year-reset" disabled>All years</button>
              </div>
              <div class="sb-slider-wrap">
                <div class="sb-slider" id="sb-year-slider">
                  <div class="sb-slider__track">
                    <div class="sb-slider__fill" id="sb-slider-fill"></div>
                  </div>
                  <div class="sb-slider__thumb sb-slider__thumb--min" id="sb-thumb-min" role="slider" tabindex="0" aria-label="Minimum year">
                    <span class="sb-slider__tip" id="sb-tip-min"></span>
                  </div>
                  <div class="sb-slider__thumb sb-slider__thumb--max" id="sb-thumb-max" role="slider" tabindex="0" aria-label="Maximum year">
                    <span class="sb-slider__tip" id="sb-tip-max"></span>
                  </div>
                </div>
                <div class="sb-slider-ticks">
                  <span id="sb-tick-min"></span>
                  <span id="sb-tick-mid"></span>
                  <span id="sb-tick-max"></span>
                </div>
              </div>
              <div class="sb-year-presets" id="sb-year-presets">
                <button type="button" class="sb-year-chip" data-preset="all">All years</button>
                <button type="button" class="sb-year-chip" data-preset="2024">2024+</button>
                <button type="button" class="sb-year-chip" data-preset="2020">2020+</button>
              </div>
            </div>
          </div>
        </div>

        <div class="m-reveal sb-tray-reveal" id="sb-tray-reveal" data-open="false">
          <div class="m-reveal__inner">
            <div class="sb-tray-card">
              <div class="sb-panel-hdr">
                <div class="sb-panel-hdr__left">
                  <span class="sb-panel-title" id="sb-tray-title">Matching sets</span>
                  <span class="sb-panel-meta" id="sb-tray-meta"></span>
                </div>
                <div class="sb-panel-hdr__right" id="sb-tray-actions"></div>
              </div>
              <div class="sb-tray-scroll" id="sb-tray-body"></div>
            </div>
          </div>
        </div>

        <div class="m-reveal sb-rounds-reveal" id="set-modal-rounds-reveal" data-open="false">
          <div class="m-reveal__inner">
            <div class="sb-rounds-card">
              <div class="sb-rounds-hdr">
                <span class="sb-rounds-title" id="set-modal-rounds-title">Rounds</span>
                <button id="set-modal-packets-all" type="button" class="sb-clear-btn">Select all</button>
              </div>
              <div class="sb-rounds-chips" id="set-modal-packets"></div>
            </div>
          </div>
        </div>

        <div class="sb-kbd-hint" aria-hidden="true">
          <span><kbd>Enter</kbd> apply</span>
          <span>·</span>
          <span><kbd>Esc</kbd> close dropdown / picker</span>
          <span>·</span>
          <span><kbd>/</kbd> search</span>
        </div>
      </div>
    </div>
  `;

  // DOM refs
  const shellEl = modal.querySelector('#sb-floating-shell');
  const pillEl = modal.querySelector('#sb-pill');
  const segmentsEl = modal.querySelector('#sb-segments');
  const sliderHighlightEl = modal.querySelector('#sb-pill-slider');
  const segNameEl = modal.querySelector('#sb-seg-name');
  const segLevelEl = modal.querySelector('#sb-seg-level');
  const segYearEl = modal.querySelector('#sb-seg-year');
  const div1El = modal.querySelector('#sb-div-1');
  const div2El = modal.querySelector('#sb-div-2');
  const searchEl = modal.querySelector('#set-modal-search');
  const nameClearBtn = modal.querySelector('#sb-name-clear');
  const activeTourneyBtn = modal.querySelector('#sb-active-tourney');
  const activeTourneyTextEl = modal.querySelector('#sb-active-tourney-text');
  const levelValEl = modal.querySelector('#sb-level-val');
  const yearValEl = modal.querySelector('#sb-year-val');
  const countBadgeEl = modal.querySelector('#sb-count-badge');
  const doneBtn = modal.querySelector('#set-modal-done');

  const selectedStripEl = modal.querySelector('#sb-selected-strip');
  const selectedPillsEl = modal.querySelector('#set-modal-selected-pills');
  const clearSetBtn = modal.querySelector('#set-modal-clear');
  const currentEl = modal.querySelector('#set-modal-current');

  const popoverEl = modal.querySelector('#sb-popover');
  const viewEls = {
    name: modal.querySelector('#sb-view-name'),
    level: modal.querySelector('#sb-view-level'),
    year: modal.querySelector('#sb-view-year')
  };

  const nameHdrLeftEl = modal.querySelector('#sb-name-hdr-left');
  const nameHdrActionsEl = modal.querySelector('#sb-name-hdr-actions');
  const nameBodyEl = modal.querySelector('#sb-name-body');
  const scopeGroupEl = modal.querySelector('#sb-scope-group');
  const newScopeBtn = scopeGroupEl.querySelector('[data-scope="new"]');
  const privateScopeBtn = scopeGroupEl.querySelector('[data-scope="private"]');
  const newCountEl = modal.querySelector('#sb-new-count');
  const privateCountEl = modal.querySelector('#sb-private-count');

  const levelListEl = modal.querySelector('#sb-level-list');
  const levelResetBtn = modal.querySelector('#sb-level-reset');
  let levelOptBtns = [];

  function levelOfSet (name) {
    return (typeof levelOf === 'function' ? levelOf(name) : null) || setLevel(name);
  }

  function availableLevels () {
    const explicit = Array.isArray(availableLevelValues)
      ? availableLevelValues.map(levelValue).filter(Boolean)
      : [];
    const present = new Set(explicit.length ? explicit : allSets.map(levelOfSet).filter(Boolean));
    if (present.size === 0) {
      present.add(5);
      present.add(1);
    }
    return [5, 1, 10].filter(value => present.has(value));
  }

  function renderLevelOptions () {
    const avail = availableLevels();
    state.difficulties = (state.difficulties || []).filter(value => avail.includes(value));
    levelListEl.innerHTML = avail.map(value => `
      <button type="button" class="sb-level-opt" role="menuitemcheckbox" aria-checked="false" data-on="false" data-level="${value}">
        <span class="sb-level-opt__left">
          <span class="sb-level-dot" data-d="${value}" aria-hidden="true"></span>
          <span>${escapeHtml(levelLabel(value))}</span>
        </span>
        <span class="sb-level-opt__right">
          <span class="sb-level-opt__count" data-level-count="${value}">0</span>
          <span class="sb-pill-check" aria-hidden="true">${ICON_CHECK_SM}</span>
        </span>
      </button>
    `).join('');
    levelOptBtns = Array.from(levelListEl.querySelectorAll('.sb-level-opt'));
    for (const btn of levelOptBtns) {
      btn.addEventListener('click', () => {
        const val = parseInt(btn.dataset.level, 10);
        const next = new Set(state.difficulties || []);
        if (next.has(val)) next.delete(val);
        else next.add(val);
        state.difficulties = [...next].sort((a, b) => (LEVEL_ORDER[a] ?? 9) - (LEVEL_ORDER[b] ?? 9));
        renderAllViews();
        refreshOpener();
        refreshSidebar();
        callbacks.onDifficultiesChange?.(state.difficulties);
      });
    }
  }

  const yearReadoutEl = modal.querySelector('#sb-year-readout');
  const yearResetBtn = modal.querySelector('#sb-year-reset');
  const yearSliderEl = modal.querySelector('#sb-year-slider');
  const sliderFillEl = modal.querySelector('#sb-slider-fill');
  const thumbMinEl = modal.querySelector('#sb-thumb-min');
  const thumbMaxEl = modal.querySelector('#sb-thumb-max');
  const tipMinEl = modal.querySelector('#sb-tip-min');
  const tipMaxEl = modal.querySelector('#sb-tip-max');
  const tickMinEl = modal.querySelector('#sb-tick-min');
  const tickMidEl = modal.querySelector('#sb-tick-mid');
  const tickMaxEl = modal.querySelector('#sb-tick-max');
  const yearPresetsEl = modal.querySelector('#sb-year-presets');

  const trayRevealEl = modal.querySelector('#sb-tray-reveal');
  const trayTitleEl = modal.querySelector('#sb-tray-title');
  const trayMetaEl = modal.querySelector('#sb-tray-meta');
  const trayActionsEl = modal.querySelector('#sb-tray-actions');
  const trayBodyEl = modal.querySelector('#sb-tray-body');

  const roundsRevealEl = modal.querySelector('#set-modal-rounds-reveal');
  const roundsTitleEl = modal.querySelector('#set-modal-rounds-title');
  const packetsEl = modal.querySelector('#set-modal-packets');
  const packetsAllBtn = modal.querySelector('#set-modal-packets-all');

  // Optional sidebar/trigger mirrors — prefer `#set-card-name` over `#set-name-info`
  // so Multiplayer's live question header (`#set-name-info`) is never overwritten.
  const opener = document.getElementById('open-set-modal');
  const sidebarSetNameEl = document.getElementById('set-card-name') || document.getElementById('set-name-info');
  const sidebarDifficultyEl = document.getElementById('set-card-difficulty');
  const sidebarPacketsEl = document.getElementById('set-card-packets');

  // Mutable internal state
  let allSets = Array.isArray(sets) ? sets.slice() : [];
  let canUsePrivateRule = initialCanUsePrivate;
  let activeField = null; // 'name' | 'level' | 'year' | null
  let activeScope = 'all'; // 'all' | 'new' | 'private'
  let activeTournament = '';
  let minYearBound = 2010;
  let maxYearBound = new Date().getFullYear();
  let sliderMin = minYearBound;
  let sliderMax = maxYearBound;
  let cachedPackets = [];
  let packetRequestId = 0;
  let activeDragThumb = null;

  if (!Array.isArray(state.rounds)) state.rounds = [];
  if (!Array.isArray(state.packetNumbers)) state.packetNumbers = [];
  state.difficulties = toLevels(state.difficulties);
  if (!Number.isFinite(state.maxYear)) state.maxYear = null;

  function allowPrivate () {
    return typeof canUsePrivateRule === 'function'
      ? Boolean(canUsePrivateRule())
      : Boolean(canUsePrivateRule);
  }

  function selectedSetNames () {
    return normalizeSetNames(state.setNames || state.setName);
  }

  function setSelectedSetNames (names) {
    state.setNames = normalizeSetNames(names).sort(compareSetNames);
    state.setName = state.setNames.length === 1 ? state.setNames[0] : '';
  }

  // A single set uses its own packet/round picker; a leftover multi-set round
  // filter would hide the other rounds when the player starts that set.
  function clearRoundsForSingleSet ({ emit = true } = {}) {
    if (selectedSetNames().length !== 1 || !Array.isArray(state.rounds) || state.rounds.length === 0) return false;
    state.rounds = [];
    if (emit) callbacks.onRoundsChange?.([]);
    return true;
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
    callbacks.onSetNamesChange?.(names);
    callbacks.onSetChange?.(state.setName, names);
  }

  function clampYear (y) {
    return Math.max(minYearBound, Math.min(maxYearBound, y));
  }

  function formatYearRangeLabel (yMin, yMax, unboundedTop) {
    const atBottom = yMin <= minYearBound;
    if (atBottom && unboundedTop) return 'All years';
    if (unboundedTop) return `${yMin} – ${maxYearBound}+`;
    if (yMin === yMax) return `${yMin} only`;
    return `${yMin} – ${yMax}`;
  }

  function hasActiveFilters () {
    const search = (searchEl?.value || '').trim();
    const diffs = state.difficulties || [];
    const allLevelsCount = availableLevels().length;
    const yFiltered = sliderMin > minYearBound || (Number.isFinite(state.maxYear) && state.maxYear < maxYearBound);
    return Boolean(
      search ||
      activeTournament ||
      activeScope !== 'all' ||
      (diffs.length > 0 && diffs.length < allLevelsCount) ||
      yFiltered
    );
  }

  setSelectedSetNames(state.setNames || state.setName);
  clearRoundsForSingleSet();

  // ── Bounds, Summary Readouts & Sliding Segment Highlight ──────────────────
  function rebuildBounds () {
    renderLevelOptions();
    if (orderedRoundLabels.length) {
      state.rounds = sanitizeRounds(state.rounds).filter(round => orderedRoundLabels.includes(round));
    }
    const years = allSets.map(parseYear).filter(y => y != null);
    minYearBound = years.length ? Math.min(...years) : 2010;
    maxYearBound = years.length ? Math.max(...years, new Date().getFullYear()) : new Date().getFullYear();

    sliderMin = Number.isFinite(state.minYear) ? clampYear(state.minYear) : minYearBound;
    sliderMax = Number.isFinite(state.maxYear) && state.maxYear < maxYearBound
      ? clampYear(state.maxYear)
      : maxYearBound;
    if (sliderMin > sliderMax) sliderMin = sliderMax;

    tickMinEl.textContent = String(minYearBound);
    tickMidEl.textContent = String(Math.round((minYearBound + maxYearBound) / 2));
    tickMaxEl.textContent = `${maxYearBound}+`;

    // Hide preset buttons outside available year bounds
    yearPresetsEl.querySelectorAll('.sb-year-chip').forEach(btn => {
      const p = btn.dataset.preset;
      if (p === 'all') {
        btn.hidden = false;
      } else {
        const py = parseInt(p, 10);
        btn.hidden = py < minYearBound || py > maxYearBound;
      }
    });

    syncScopeButtons();
    syncYearSliderUI();
    syncSegmentReadouts();
  }

  function syncScopeButtons () {
    const newCount = filterSets({ scope: 'new', ignoreSearch: true, ignoreTournament: true }).length;
    const privCount = isPrivate ? allSets.filter(s => isPrivate(s)).length : 0;

    newScopeBtn.hidden = newCount === 0;
    newCountEl.textContent = String(newCount);
    privateScopeBtn.hidden = privCount === 0;
    privateCountEl.textContent = String(privCount);
    scopeGroupEl.hidden = newCount === 0 && privCount === 0;

    if ((activeScope === 'new' && newCount === 0) || (activeScope === 'private' && privCount === 0)) {
      activeScope = 'all';
    }
    scopeGroupEl.querySelectorAll('.sb-scope-btn').forEach(btn => {
      const on = btn.dataset.scope === activeScope;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
  }

  function syncSegmentReadouts () {
    // Name clear & active tournament badge
    if (activeTournament) {
      activeTourneyBtn.hidden = false;
      activeTourneyTextEl.textContent = activeTournament;
      searchEl.placeholder = 'Filter sets…';
    } else {
      activeTourneyBtn.hidden = true;
      searchEl.placeholder = 'Search sets…';
    }
    nameClearBtn.hidden = !activeTournament && searchEl.value.trim() === '';

    // Level readout
    const diffs = (state.difficulties || []).slice().sort((a, b) => (LEVEL_ORDER[a] ?? 9) - (LEVEL_ORDER[b] ?? 9));
    if (diffs.length === 0 || diffs.length === availableLevels().length) {
      levelValEl.textContent = 'All levels';
      levelValEl.dataset.active = 'false';
    } else if (diffs.length === 1) {
      levelValEl.textContent = levelLabel(diffs[0]) || 'Filtered';
      levelValEl.dataset.active = 'true';
    } else {
      levelValEl.textContent = diffs.map(d => levelShort(d) || levelLabel(d)).join(' · ');
      levelValEl.dataset.active = 'true';
    }

    // Year readout
    const unboundedTop = !Number.isFinite(state.maxYear) || sliderMax >= maxYearBound;
    const yearLabel = formatYearRangeLabel(sliderMin, sliderMax, unboundedTop);
    yearValEl.textContent = yearLabel;
    yearValEl.dataset.active = yearLabel === 'All years' ? 'false' : 'true';

    // Selected count badge
    const selCount = selectedSetNames().length;
    countBadgeEl.hidden = selCount === 0;
    countBadgeEl.textContent = String(selCount);
  }

  function syncPillSlider (instant = false) {
    const map = { name: segNameEl, level: segLevelEl, year: segYearEl };
    const activeEl = activeField ? map[activeField] : null;

    pillEl.dataset.hasActive = activeEl ? 'true' : 'false';
    segNameEl.classList.toggle('is-active', activeField === 'name');
    segLevelEl.classList.toggle('is-active', activeField === 'level');
    segYearEl.classList.toggle('is-active', activeField === 'year');
    segLevelEl.setAttribute('aria-expanded', activeField === 'level' ? 'true' : 'false');
    segYearEl.setAttribute('aria-expanded', activeField === 'year' ? 'true' : 'false');

    div1El.classList.toggle('is-hidden', activeField === 'name' || activeField === 'level');
    div2El.classList.toggle('is-hidden', activeField === 'level' || activeField === 'year');

    if (!activeEl || activeEl.offsetWidth === 0) {
      sliderHighlightEl.classList.remove('is-visible');
      return;
    }

    if (instant) sliderHighlightEl.style.transition = 'none';
    sliderHighlightEl.style.width = `${activeEl.offsetWidth}px`;
    sliderHighlightEl.style.transform = `translateX(${activeEl.offsetLeft}px)`;
    sliderHighlightEl.classList.add('is-visible');
    if (instant) {
      sliderHighlightEl.getBoundingClientRect();
      sliderHighlightEl.style.transition = '';
    }
  }

  function positionPopover (field) {
    if (!field || !shellEl) return;
    const shellRect = shellEl.getBoundingClientRect();
    const shellW = shellRect.width || shellEl.offsetWidth;
    if (shellW <= 0 || window.innerWidth <= 660) {
      popoverEl.style.left = '0px';
      popoverEl.style.width = '100%';
      return;
    }

    if (field === 'name') {
      popoverEl.style.left = '0px';
      popoverEl.style.width = '100%';
      return;
    }

    const targetEl = field === 'level' ? segLevelEl : segYearEl;
    const targetRect = targetEl.getBoundingClientRect();
    const desiredW = field === 'level' ? Math.min(296, shellW) : Math.min(368, shellW);
    const segCenter = (targetRect.left - shellRect.left) + targetRect.width / 2;
    const idealLeft = segCenter - desiredW / 2;
    const clampedLeft = Math.max(0, Math.min(shellW - desiredW, idealLeft));

    popoverEl.style.width = `${Math.round(desiredW)}px`;
    popoverEl.style.left = `${Math.round(clampedLeft)}px`;
  }

  function setActiveField (nextField, { toggle = false, focusInput = false } = {}) {
    const resolved = (toggle && activeField === nextField) ? null : nextField;
    const wasOpen = activeField !== null;
    activeField = resolved;

    if (!activeField) {
      popoverEl.dataset.open = 'false';
      popoverEl.dataset.panel = '';
      Object.values(viewEls).forEach(v => v.classList.remove('is-active'));
      syncPillSlider();
      renderTray();
      return;
    }

    popoverEl.dataset.open = 'true';
    popoverEl.dataset.panel = activeField;
    if (!wasOpen) {
      popoverEl.classList.remove('is-entering');
      popoverEl.getBoundingClientRect();
      popoverEl.classList.add('is-entering');
    }

    for (const [key, view] of Object.entries(viewEls)) {
      view.classList.toggle('is-active', key === activeField);
    }

    syncPillSlider(!wasOpen && !modal.classList.contains('show'));
    positionPopover(activeField);

    if (activeField === 'name') {
      renderNamePanel();
      if (focusInput) searchEl.focus({ preventScroll: true });
    } else if (activeField === 'level') {
      renderLevelPanel();
    } else if (activeField === 'year') {
      syncYearSliderUI();
    }
    renderTray();
  }

  function closeActiveField () {
    setActiveField(null);
  }

  // ── Filtering Logic ───────────────────────────────────────────────────────
  function filterSets ({ scope = activeScope, ignoreDifficulty = false, ignoreTournament = false, ignoreSearch = false } = {}) {
    const diffs = ignoreDifficulty ? [] : (state.difficulties || []);
    const allLevelsCount = availableLevels().length;
    const tourney = ignoreTournament ? '' : activeTournament;
    const search = ignoreSearch ? '' : (searchEl?.value || '').trim().toLowerCase();
    const yMin = sliderMin;
    const yMax = state.maxYear; // null means unbounded upper year (2026+ always included)

    return allSets.filter(s => {
      if (scope === 'new' && !isNew?.(s)) return false;
      if (scope === 'private' && !isPrivate?.(s)) return false;

      if (tourney && parseTournament(s) !== tourney) return false;
      if (diffs.length > 0 && diffs.length < allLevelsCount) {
        const dv = levelOfSet(s);
        if (!diffs.includes(dv)) return false;
      }
      const y = parseYear(s);
      if (y != null && Number.isFinite(yMin) && y < yMin) return false;
      if (y != null && Number.isFinite(yMax) && y > yMax) return false;
      if (search && !s.toLowerCase().includes(search)) return false;
      return true;
    });
  }

  // Latest added first, then latest year, with a tournament's levels together.
  function sortNewSets (names) {
    const day = name => String(addedAt?.(name) ?? '').slice(0, 10);
    return names.slice().sort((a, b) =>
      day(b).localeCompare(day(a)) ||
      compareSetNames(a, b));
  }

  function makeNewSection (newSets) {
    const sec = document.createElement('div');
    sec.className = 'sb-section sb-section--new';
    sec.innerHTML = '<div class="sb-section__hdr"><span class="sb-section__title">New sets</span></div>';
    if (newSets.length > NEW_PREVIEW) {
      const all = document.createElement('button');
      all.type = 'button';
      all.className = 'sb-inline-action';
      all.textContent = `See all ${newSets.length}`;
      all.addEventListener('click', () => {
        activeScope = 'new';
        renderAllViews();
        nameBodyEl.scrollTop = 0;
      });
      sec.firstElementChild.appendChild(all);
    }
    const grid = document.createElement('div');
    grid.className = 'sb-sets-grid';
    for (const name of sortNewSets(newSets).slice(0, NEW_PREVIEW)) grid.appendChild(makeSetPill(name));
    sec.appendChild(grid);
    return sec;
  }

  // ── Set Pill Builder ──────────────────────────────────────────────────────
  function makeSetPill (name, { compactTournament = false } = {}) {
    const dv = levelOfSet(name);
    const yr = parseYear(name);
    const priv = Boolean(isPrivate?.(name));
    const soloBlocked = priv && !allowPrivate();
    const locked = Boolean(isLocked?.(name));
    const isFresh = Boolean(isNew?.(name));
    const standard = isStandardSetName(name);
    const selected = selectedSetNames().includes(name);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sb-set-pill';
    btn.dataset.set = name;
    if (selected) btn.dataset.active = 'true';
    btn.title = name;

    if (soloBlocked) {
      btn.dataset.soloOnly = 'true';
      btn.setAttribute('aria-disabled', 'true');
      btn.title = `${name} — Solo rooms only (private uploads can only be played when you're alone in a room)`;
    } else if (locked) {
      btn.dataset.locked = 'true';
      btn.title = `${name} (log in to play)`;
    }

    let primaryText = name;
    let subText = '';
    if (standard && compactTournament) {
      primaryText = `${yr} · ${levelWord(name)}`;
    } else if (standard) {
      primaryText = parseTournament(name);
      subText = `${yr} · ${levelWord(name)}`;
    } else if (isOfficialSampleSetName(name)) {
      const official = parseOfficialSampleSet(name);
      primaryText = `${official.division} · Set ${official.setNumber}`;
      subText = `${yr} · ${levelLabel(dv) || official.division}`;
    } else if (priv) {
      subText = soloBlocked ? 'Private · Solo rooms only' : 'Private upload';
    }

    const levelDotHtml = dv ? `<span class="sb-level-dot" data-d="${dv}" aria-hidden="true"></span>` : '';
    const newDotHtml = isFresh ? '<span class="sb-new-dot" title="New" aria-label="New"></span>' : '';
    const rightBadgeHtml = soloBlocked
      ? '<span class="sb-tag-mini">Solo</span>'
      : `<span class="sb-pill-check" aria-hidden="true">${ICON_CHECK_SM}</span>`;

    btn.innerHTML = `
      <span class="sb-set-pill__body">
        <span class="sb-set-pill__title">${levelDotHtml}<span class="sb-set-pill__title-text">${escapeHtml(primaryText)}</span>${newDotHtml}</span>
        ${subText ? `<span class="sb-set-pill__sub">${escapeHtml(subText)}</span>` : ''}
      </span>
      ${rightBadgeHtml}
    `;

    btn.addEventListener('click', () => {
      if (soloBlocked) {
        if (callbacks.onPrivateBlocked) callbacks.onPrivateBlocked(name);
        else showToast('Private uploads can only be played when you are alone in a room.', { type: 'info' });
        return;
      }
      toggleSets([name], !selectedSetNames().includes(name));
    });
    return btn;
  }

  // ── Render View 1: Name (Tournaments Directory / Set Grid) ────────────────
  function renderNamePanel () {
    clearLoadingTimer(nameBodyEl);
    const filtered = filterSets();
    const search = (searchEl?.value || '').trim();
    const selected = selectedSetNames();

    nameHdrLeftEl.innerHTML = '';
    nameHdrActionsEl.innerHTML = '';
    nameBodyEl.innerHTML = '';

    // Header context
    if (activeTournament) {
      const backBtn = document.createElement('button');
      backBtn.type = 'button';
      backBtn.className = 'sb-back-btn';
      backBtn.textContent = '← All tournaments';
      backBtn.addEventListener('click', () => {
        activeTournament = '';
        syncSegmentReadouts();
        renderAllViews();
        searchEl.focus({ preventScroll: true });
      });
      nameHdrLeftEl.appendChild(backBtn);

      const title = document.createElement('span');
      title.className = 'sb-panel-title';
      title.textContent = activeTournament;
      nameHdrLeftEl.appendChild(title);

      const meta = document.createElement('span');
      meta.className = 'sb-panel-meta';
      meta.textContent = `${filtered.length} set${filtered.length === 1 ? '' : 's'}`;
      nameHdrLeftEl.appendChild(meta);

      if (filtered.length > 0) {
        const selectable = filtered.filter(n => !(isPrivate?.(n) && !allowPrivate()));
        const allSelected = selectable.length > 0 && selectable.every(n => selected.includes(n));
        const toggleAllBtn = document.createElement('button');
        toggleAllBtn.type = 'button';
        toggleAllBtn.className = 'sb-inline-action';
        toggleAllBtn.dataset.on = allSelected ? 'true' : 'false';
        toggleAllBtn.textContent = allSelected ? 'Deselect all' : `Select all (${selectable.length})`;
        toggleAllBtn.addEventListener('click', () => {
          toggleSets(selectable, !allSelected);
        });
        nameHdrActionsEl.appendChild(toggleAllBtn);
      }
    } else if (search) {
      const title = document.createElement('span');
      title.className = 'sb-panel-title';
      title.textContent = 'Matching sets';
      nameHdrLeftEl.appendChild(title);

      const meta = document.createElement('span');
      meta.className = 'sb-panel-meta';
      meta.textContent = `${filtered.length} found`;
      nameHdrLeftEl.appendChild(meta);
    } else {
      const title = document.createElement('span');
      title.className = 'sb-panel-title';
      title.textContent = activeScope === 'private'
        ? 'Your Private Uploads'
        : activeScope === 'new'
          ? 'New Sets'
          : 'All sets';
      nameHdrLeftEl.appendChild(title);

      const meta = document.createElement('span');
      meta.className = 'sb-panel-meta';
      meta.textContent = `${filtered.length} set${filtered.length === 1 ? '' : 's'}`;
      nameHdrLeftEl.appendChild(meta);
    }

    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'sb-empty';
      empty.innerHTML = '<span>No sets match these filters.</span>';
      if (hasActiveFilters()) {
        const resetBtn = document.createElement('button');
        resetBtn.type = 'button';
        resetBtn.className = 'sb-inline-action';
        resetBtn.textContent = 'Reset filters';
        resetBtn.addEventListener('click', resetFilters);
        empty.appendChild(resetBtn);
      }
      nameBodyEl.appendChild(empty);
      return;
    }

    // Partition sets
    const privateSets = [];
    const standardSets = [];
    const officialSets = [];
    const nonStandardPublic = [];
    for (const name of filtered) {
      if (isPrivate?.(name)) privateSets.push(name);
      else if (isOfficialSampleSetName(name)) officialSets.push(name);
      else if (!isStandardSetName(name)) nonStandardPublic.push(name);
      else standardSets.push(name);
    }

    // 1. Your Private Uploads group at the top (whenever private sets match)
    if (privateSets.length > 0) {
      const privSec = document.createElement('div');
      privSec.className = 'sb-section sb-section--private';
      privSec.innerHTML = `
        <div class="sb-section__hdr">
          <span class="sb-section__title">Your Private Uploads</span>
          ${!allowPrivate() ? '<span class="sb-solo-badge">Solo rooms only</span>' : `<span class="sb-panel-meta">${privateSets.length}</span>`}
        </div>
      `;
      const grid = document.createElement('div');
      grid.className = 'sb-sets-grid';
      for (const name of privateSets.sort(compareSetNames)) {
        grid.appendChild(makeSetPill(name));
      }
      privSec.appendChild(grid);
      nameBodyEl.appendChild(privSec);
    }

    // 2. If drilled into a single tournament OR typing a search query OR viewing New scope:
    //    render multi-column set pills directly (with matching tournament shortcuts when searching)
    if (activeTournament || search || activeScope === 'new') {
      if (!activeTournament && search && standardSets.length > 0) {
        const matchedTourneys = [...new Set(standardSets.map(parseTournament))].sort((a, b) => a.localeCompare(b));
        if (matchedTourneys.length > 1 && matchedTourneys.length <= 9) {
          const tSec = document.createElement('div');
          tSec.className = 'sb-section';
          tSec.innerHTML = '<div class="sb-section__hdr"><span class="sb-section__title">Tournaments</span></div>';
          const tGrid = document.createElement('div');
          tGrid.className = 'sb-tourney-grid';
          for (const t of matchedTourneys) {
            const tSets = standardSets.filter(s => parseTournament(s) === t);
            tGrid.appendChild(makeTournamentCard(t, tSets, selected));
          }
          tSec.appendChild(tGrid);
          nameBodyEl.appendChild(tSec);
        }
      }

      const found = [...standardSets, ...officialSets, ...nonStandardPublic];
      const sortedSets = activeScope === 'new'
        ? sortNewSets(found)
        : found.slice().sort(compareSetNames);

      if (sortedSets.length > 0) {
        const sec = document.createElement('div');
        sec.className = 'sb-section';
        if (!activeTournament && search) {
          sec.innerHTML = '<div class="sb-section__hdr"><span class="sb-section__title">Sets</span></div>';
        }
        const grid = document.createElement('div');
        grid.className = 'sb-sets-grid';
        for (const name of sortedSets) {
          grid.appendChild(makeSetPill(name, { compactTournament: Boolean(activeTournament) }));
        }
        sec.appendChild(grid);
        nameBodyEl.appendChild(sec);
      }
      return;
    }

    // 3. Default browsing mode: new sets first, then the tournament directory
    const newSets = isNew ? filtered.filter(name => isNew(name)) : [];
    if (newSets.length > 0) nameBodyEl.prepend(makeNewSection(newSets));

    if (standardSets.length > 0) {
      const byTourney = new Map();
      for (const name of standardSets) {
        const t = parseTournament(name);
        if (!byTourney.has(t)) byTourney.set(t, []);
        byTourney.get(t).push(name);
      }

      const tSec = document.createElement('div');
      tSec.className = 'sb-section';
      tSec.innerHTML = `<div class="sb-section__hdr"><span class="sb-section__title">Tournaments</span><span class="sb-panel-meta">${byTourney.size}</span></div>`;
      const tGrid = document.createElement('div');
      tGrid.className = 'sb-tourney-grid';
      for (const t of [...byTourney.keys()].sort((a, b) => a.localeCompare(b))) {
        tGrid.appendChild(makeTournamentCard(t, byTourney.get(t), selected));
      }
      tSec.appendChild(tGrid);
      nameBodyEl.appendChild(tSec);
    }

    if (officialSets.length > 0) {
      const officialSec = document.createElement('div');
      officialSec.className = 'sb-section';
      officialSec.innerHTML = `<div class="sb-section__hdr"><span class="sb-section__title">DOE National Science Bowl sample packets</span><span class="sb-panel-meta">${officialSets.length}</span></div>`;
      const grid = document.createElement('div');
      grid.className = 'sb-sets-grid';
      for (const name of officialSets.slice().sort(compareSetNames)) {
        grid.appendChild(makeSetPill(name));
      }
      const note = document.createElement('p');
      note.className = 'sb-section__note';
      note.textContent = 'Source: U.S. Department of Energy Office of Science National Science Bowl.';
      officialSec.appendChild(grid);
      officialSec.appendChild(note);
      nameBodyEl.appendChild(officialSec);
    }

    if (nonStandardPublic.length > 0) {
      const otherSec = document.createElement('div');
      otherSec.className = 'sb-section';
      otherSec.innerHTML = `<div class="sb-section__hdr"><span class="sb-section__title">Other Sets</span><span class="sb-panel-meta">${nonStandardPublic.length}</span></div>`;
      const grid = document.createElement('div');
      grid.className = 'sb-sets-grid';
      for (const name of nonStandardPublic.sort(compareSetNames)) {
        grid.appendChild(makeSetPill(name));
      }
      otherSec.appendChild(grid);
      nameBodyEl.appendChild(otherSec);
    }
  }

  function makeTournamentCard (tourneyName, tSets, selectedList) {
    const years = tSets.map(parseYear).filter(y => y != null);
    const minY = years.length ? Math.min(...years) : null;
    const maxY = years.length ? Math.max(...years) : null;
    const yrSpan = minY == null ? '' : (minY === maxY ? `${minY}` : `${minY}–${maxY}`);
    const hasNew = isNew ? tSets.some(s => isNew(s)) : false;
    const selInTourney = tSets.filter(s => selectedList.includes(s)).length;

    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'sb-tourney-card';
    card.title = `${tourneyName} (${tSets.length} set${tSets.length === 1 ? '' : 's'})`;
    if (selInTourney > 0) card.dataset.hasSelected = 'true';

    card.innerHTML = `
      <span class="sb-tourney-card__main">
        <span class="sb-tourney-card__name-row">
          <span class="sb-tourney-card__name">${escapeHtml(tourneyName)}</span>
          ${hasNew ? '<span class="sb-new-dot" title="New sets" aria-label="New"></span>' : ''}
        </span>
        <span class="sb-tourney-card__meta">${escapeHtml(yrSpan ? `${yrSpan} · ${tSets.length} set${tSets.length === 1 ? '' : 's'}` : `${tSets.length} set${tSets.length === 1 ? '' : 's'}`)}</span>
      </span>
      ${selInTourney > 0 ? `<span class="sb-tourney-card__sel" title="${selInTourney} selected">${selInTourney}</span>` : ''}
    `;

    card.addEventListener('click', () => {
      activeTournament = tourneyName;
      searchEl.value = '';
      syncSegmentReadouts();
      renderAllViews();
      searchEl.focus({ preventScroll: true });
    });

    return card;
  }

  // ── Render View 2: Level (Compact 3-Option Dropdown) ──────────────────────
  function renderLevelPanel () {
    const active = new Set(state.difficulties || []);
    const baseSets = filterSets({ ignoreDifficulty: true });

    for (const btn of levelOptBtns) {
      const val = parseInt(btn.dataset.level, 10);
      const isOn = active.has(val);
      btn.dataset.on = isOn ? 'true' : 'false';
      btn.setAttribute('aria-checked', isOn ? 'true' : 'false');
      const count = baseSets.filter(s => levelOfSet(s) === val).length;
      const countEl = btn.querySelector(`[data-level-count="${val}"]`);
      if (countEl) countEl.textContent = String(count);
    }

    levelResetBtn.disabled = active.size === 0;
  }

  // ── Render View 3: Pure Vanilla JS + CSS Dual-Handle Year Slider ──────────
  function yearToPercent (year) {
    const span = Math.max(1, maxYearBound - minYearBound);
    return ((clampYear(year) - minYearBound) / span) * 100;
  }

  function clientXToYear (clientX) {
    const rect = yearSliderEl.getBoundingClientRect();
    if (rect.width <= 0) return minYearBound;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return Math.round(minYearBound + ratio * (maxYearBound - minYearBound));
  }

  function syncYearSliderUI () {
    const pMin = yearToPercent(sliderMin);
    const pMax = yearToPercent(sliderMax);
    const unboundedTop = !Number.isFinite(state.maxYear) || sliderMax >= maxYearBound;

    sliderFillEl.style.left = `${pMin}%`;
    sliderFillEl.style.right = `${100 - pMax}%`;

    thumbMinEl.style.left = `${pMin}%`;
    thumbMaxEl.style.left = `${pMax}%`;

    // Prevent thumb deadlock when both handles meet at the same year
    if (sliderMin === sliderMax && sliderMin >= maxYearBound) {
      thumbMinEl.style.zIndex = '4';
      thumbMaxEl.style.zIndex = '3';
    } else if (activeDragThumb === 'min') {
      thumbMinEl.style.zIndex = '5';
      thumbMaxEl.style.zIndex = '3';
    } else {
      thumbMinEl.style.zIndex = '3';
      thumbMaxEl.style.zIndex = '4';
    }

    const minText = String(sliderMin);
    const maxText = unboundedTop ? `${maxYearBound}+` : String(sliderMax);
    tipMinEl.textContent = minText;
    tipMaxEl.textContent = maxText;

    thumbMinEl.setAttribute('aria-valuemin', String(minYearBound));
    thumbMinEl.setAttribute('aria-valuemax', String(sliderMax));
    thumbMinEl.setAttribute('aria-valuenow', String(sliderMin));
    thumbMinEl.setAttribute('aria-valuetext', minText);

    thumbMaxEl.setAttribute('aria-valuemin', String(sliderMin));
    thumbMaxEl.setAttribute('aria-valuemax', String(maxYearBound));
    thumbMaxEl.setAttribute('aria-valuenow', String(sliderMax));
    thumbMaxEl.setAttribute('aria-valuetext', maxText);

    const readout = formatYearRangeLabel(sliderMin, sliderMax, unboundedTop);
    yearReadoutEl.textContent = readout;
    yearResetBtn.disabled = readout === 'All years';

    // Sync preset chips
    yearPresetsEl.querySelectorAll('.sb-year-chip').forEach(btn => {
      const p = btn.dataset.preset;
      let on = false;
      if (p === 'all') on = unboundedTop && sliderMin <= minYearBound;
      else on = unboundedTop && sliderMin === parseInt(p, 10);
      btn.dataset.on = on ? 'true' : 'false';
    });
  }

  function applyYearRange (nextMin, nextMax, { emit = true } = {}) {
    let lo = clampYear(Number.isFinite(nextMin) ? nextMin : minYearBound);
    let hi = clampYear(Number.isFinite(nextMax) ? nextMax : maxYearBound);
    if (lo > hi) [lo, hi] = [hi, lo];

    const prevMin = state.minYear;
    const prevMax = state.maxYear;

    sliderMin = lo;
    sliderMax = hi;
    state.minYear = lo;
    state.maxYear = hi >= maxYearBound ? null : hi;

    syncYearSliderUI();
    syncSegmentReadouts();
    renderTray();
    if (activeField === 'name') renderNamePanel();
    if (activeField === 'level') renderLevelPanel();
    refreshOpener();

    if (emit && (prevMin !== state.minYear || prevMax !== state.maxYear)) {
      callbacks.onYearRangeChange?.(state.minYear, state.maxYear);
    }
  }

  function startSliderDrag (which, e) {
    e.preventDefault();
    activeDragThumb = which;
    const thumbEl = which === 'min' ? thumbMinEl : thumbMaxEl;
    thumbEl.classList.add('is-dragging');
    thumbEl.focus({ preventScroll: true });
    if (typeof yearSliderEl.setPointerCapture === 'function' && e.pointerId != null) {
      try { yearSliderEl.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    }
    updateSliderFromPointer(e.clientX);
  }

  function updateSliderFromPointer (clientX) {
    if (!activeDragThumb) return;
    const y = clientXToYear(clientX);
    if (activeDragThumb === 'min') {
      applyYearRange(Math.min(y, sliderMax), sliderMax);
    } else {
      applyYearRange(sliderMin, Math.max(y, sliderMin));
    }
  }

  function endSliderDrag (e) {
    if (!activeDragThumb) return;
    thumbMinEl.classList.remove('is-dragging');
    thumbMaxEl.classList.remove('is-dragging');
    if (typeof yearSliderEl.releasePointerCapture === 'function' && e?.pointerId != null) {
      try { yearSliderEl.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    }
    activeDragThumb = null;
    syncYearSliderUI();
  }

  yearSliderEl.addEventListener('pointerdown', (e) => {
    if (e.target === thumbMinEl || thumbMinEl.contains(e.target)) {
      startSliderDrag('min', e);
      return;
    }
    if (e.target === thumbMaxEl || thumbMaxEl.contains(e.target)) {
      startSliderDrag('max', e);
      return;
    }
    const clickedYear = clientXToYear(e.clientX);
    const distMin = Math.abs(clickedYear - sliderMin);
    const distMax = Math.abs(clickedYear - sliderMax);
    const pick = (distMin < distMax || (distMin === distMax && clickedYear < sliderMin)) ? 'min' : 'max';
    startSliderDrag(pick, e);
  });

  yearSliderEl.addEventListener('pointermove', (e) => {
    if (!activeDragThumb) return;
    updateSliderFromPointer(e.clientX);
  });

  yearSliderEl.addEventListener('pointerup', endSliderDrag);
  yearSliderEl.addEventListener('pointercancel', endSliderDrag);

  function handleThumbKeydown (which, e) {
    let delta = 0;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') delta = -1;
    else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') delta = 1;
    else if (e.key === 'PageDown') delta = -5;
    else if (e.key === 'PageUp') delta = 5;
    else if (e.key === 'Home') delta = which === 'min' ? (minYearBound - sliderMin) : (sliderMin - sliderMax);
    else if (e.key === 'End') delta = which === 'min' ? (sliderMax - sliderMin) : (maxYearBound - sliderMax);
    else return;

    e.preventDefault();
    if (which === 'min') {
      applyYearRange(Math.min(sliderMax, clampYear(sliderMin + delta)), sliderMax);
    } else {
      applyYearRange(sliderMin, Math.max(sliderMin, clampYear(sliderMax + delta)));
    }
  }

  thumbMinEl.addEventListener('keydown', (e) => handleThumbKeydown('min', e));
  thumbMaxEl.addEventListener('keydown', (e) => handleThumbKeydown('max', e));

  yearResetBtn.addEventListener('click', () => {
    applyYearRange(minYearBound, maxYearBound);
  });

  yearPresetsEl.addEventListener('click', (e) => {
    const btn = e.target.closest('.sb-year-chip');
    if (!btn) return;
    const preset = btn.dataset.preset;
    const nextMin = preset === 'all' ? minYearBound : Math.max(minYearBound, parseInt(preset, 10));
    applyYearRange(nextMin, maxYearBound);
  });

  // ── Render Compact Floating Matching Sets Tray ────────────────────────────
  function renderTray () {
    // When Name panel is active, matching sets/tournaments are already shown inside Name panel
    if (activeField === 'name') {
      setReveal(trayRevealEl, false);
      return;
    }

    const filtered = filterSets();
    const shouldShow = hasActiveFilters();

    if (!shouldShow) {
      setReveal(trayRevealEl, false);
      return;
    }

    setReveal(trayRevealEl, true);
    trayTitleEl.textContent = 'Matching sets';
    trayMetaEl.textContent = `${filtered.length} set${filtered.length === 1 ? '' : 's'}`;
    trayActionsEl.innerHTML = '';
    trayBodyEl.innerHTML = '';

    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'sb-empty';
      empty.innerHTML = '<span>No sets match these filters.</span>';
      const resetBtn = document.createElement('button');
      resetBtn.type = 'button';
      resetBtn.className = 'sb-inline-action';
      resetBtn.textContent = 'Reset filters';
      resetBtn.addEventListener('click', resetFilters);
      empty.appendChild(resetBtn);
      trayBodyEl.appendChild(empty);
      return;
    }

    const selected = selectedSetNames();
    const selectable = filtered.filter(n => !(isPrivate?.(n) && !allowPrivate()));
    if (selectable.length > 0 && selectable.length <= 24) {
      const allOn = selectable.every(n => selected.includes(n));
      const allBtn = document.createElement('button');
      allBtn.type = 'button';
      allBtn.className = 'sb-inline-action';
      allBtn.dataset.on = allOn ? 'true' : 'false';
      allBtn.textContent = allOn ? 'Deselect all' : `Select all (${selectable.length})`;
      allBtn.addEventListener('click', () => toggleSets(selectable, !allOn));
      trayActionsEl.appendChild(allBtn);
    }

    const sorted = filtered.slice().sort((a, b) => {
      const pa = isPrivate?.(a) ? 0 : 1;
      const pb = isPrivate?.(b) ? 0 : 1;
      return (pa - pb) || compareSetNames(a, b);
    });

    const grid = document.createElement('div');
    grid.className = 'sb-sets-grid';
    for (const name of sorted) {
      grid.appendChild(makeSetPill(name));
    }
    trayBodyEl.appendChild(grid);
  }

  function renderAllViews () {
    syncScopeButtons();
    syncSegmentReadouts();
    if (activeField === 'name') renderNamePanel();
    else if (activeField === 'level') renderLevelPanel();
    else if (activeField === 'year') syncYearSliderUI();
    renderTray();
  }

  function resetFilters () {
    searchEl.value = '';
    activeTournament = '';
    activeScope = 'all';
    state.difficulties = [];
    state.minYear = minYearBound;
    state.maxYear = null;
    sliderMin = minYearBound;
    sliderMax = maxYearBound;
    syncYearSliderUI();
    renderAllViews();
    refreshOpener();
    refreshSidebar();
    callbacks.onDifficultiesChange?.([]);
    callbacks.onYearRangeChange?.(minYearBound, null);
  }

  // ── Set Selection & Unified Rounds Footer (.m-reveal) ─────────────────────
  function toggleSets (names, selected) {
    let target = names.slice();
    if (selected && isLocked) {
      const locked = target.filter(n => isLocked(n));
      if (locked.length > 0) {
        callbacks.onLockedSet?.(locked);
        target = target.filter(n => !isLocked(n));
        if (target.length === 0) return;
      }
    }
    const next = selectedSetNames().filter(n => !target.includes(n));
    if (selected) next.push(...target);
    setSelectedSetNames(next);
    clearRoundsForSingleSet();
    state.packetNumbers = [];
    renderAllViews();
    refreshCurrent();
    refreshOpener();
    refreshSidebar();
    emitSetChange();
    loadRoundsSection();
  }

  async function loadRoundsSection (forceRetry = false) {
    const names = selectedSetNames();

    // Case A: 1 set selected and caller provides per-set packet fetcher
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
        cachedPackets = sortPacketList(list);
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

    // Case B: 0 or 2+ sets selected + caller enables the data-driven round strip
    packetRequestId++;
    cachedPackets = [];
    if (allowGenericRounds && orderedRoundLabels.length > 0) {
      state.rounds = sanitizeRounds(state.rounds).filter(round => orderedRoundLabels.includes(round));
      roundsTitleEl.textContent = 'Rounds';
      packetsAllBtn.dataset.mode = 'rounds';
      setReveal(roundsRevealEl, true);
      renderGenericRounds();
      return;
    }

    // Case C: Database (no round filter inside picker)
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
      packetsAllBtn.textContent = 'Clear rounds';
      packetsAllBtn.hidden = !hasAny;
    }
  }

  function renderPackets () {
    if (cachedPackets.length === 0) {
      packetsEl.innerHTML = '<div class="sb-empty">No rounds found for this set.</div>';
      updatePacketsToggleLabel();
      return;
    }
    packetsEl.innerHTML = '';
    const selected = new Set((state.packetNumbers || []).map(Number));
    for (const pkt of cachedPackets) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'sb-round-chip m-pressable';
      chip.textContent = roundLabel(pkt);
      if (pkt.name) chip.title = pkt.name;
      chip.dataset.packetNumber = pkt.number;
      chip.dataset.on = selected.has(pkt.number) ? 'true' : 'false';
      chip.addEventListener('click', () => {
        const isOn = chip.dataset.on === 'true';
        chip.dataset.on = isOn ? 'false' : 'true';
        const numbers = Array.from(packetsEl.querySelectorAll('.sb-round-chip[data-on="true"]'))
          .map(el => parseInt(el.dataset.packetNumber, 10))
          .filter(Number.isFinite)
          .sort((x, y) => x - y);
        state.packetNumbers = numbers;
        updatePacketsToggleLabel();
        refreshOpener();
        refreshSidebar();
        callbacks.onPacketsChange?.(numbers);
      });
      packetsEl.appendChild(chip);
    }
    updatePacketsToggleLabel();
  }

  function renderGenericRounds () {
    packetsEl.innerHTML = '';
    const active = new Set(state.rounds || []);
    for (const round of orderedRoundLabels) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'sb-round-chip m-pressable';
      chip.textContent = roundLabel({ name: round });
      chip.dataset.round = round;
      chip.dataset.on = active.has(round) ? 'true' : 'false';
      chip.addEventListener('click', () => {
        const isOn = chip.dataset.on === 'true';
        chip.dataset.on = isOn ? 'false' : 'true';
        const rounds = sanitizeRounds(Array.from(packetsEl.querySelectorAll('.sb-round-chip[data-on="true"]'))
          .map(el => el.dataset.round));
        state.rounds = rounds;
        updatePacketsToggleLabel();
        refreshSidebar();
        callbacks.onRoundsChange?.(rounds);
      });
      packetsEl.appendChild(chip);
    }
    updatePacketsToggleLabel();
  }

  packetsAllBtn.addEventListener('click', () => {
    if (packetsAllBtn.dataset.mode === 'packets') {
      const allOn = cachedPackets.length > 0 &&
        Array.from(packetsEl.querySelectorAll('.sb-round-chip'))
          .every(c => c.dataset.on === 'true');
      const next = allOn ? [] : cachedPackets.map(p => Number(p.number)).sort((a, b) => a - b);
      packetsEl.querySelectorAll('.sb-round-chip').forEach(c => {
        const n = parseInt(c.dataset.packetNumber, 10);
        c.dataset.on = next.includes(n) ? 'true' : 'false';
      });
      state.packetNumbers = next;
      updatePacketsToggleLabel();
      refreshOpener();
      refreshSidebar();
      callbacks.onPacketsChange?.(next);
    } else if (packetsAllBtn.dataset.mode === 'rounds') {
      state.rounds = [];
      packetsEl.querySelectorAll('.sb-round-chip').forEach(c => { c.dataset.on = 'false'; });
      updatePacketsToggleLabel();
      refreshSidebar();
      callbacks.onRoundsChange?.([]);
    }
  });

  // ── Selected-Set Strip & Sidebar Sync ─────────────────────────────────────
  function refreshCurrent () {
    const names = selectedSetNames();
    if (currentEl) currentEl.textContent = selectionSummary();

    selectedPillsEl.innerHTML = '';
    setReveal(selectedStripEl, names.length > 0);
    syncSegmentReadouts();

    for (const name of names) {
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = 'sb-selected-pill m-pressable';
      pill.title = `Remove ${name}`;
      pill.innerHTML = `<span>${escapeHtml(name)}</span><span class="sb-selected-pill__x" aria-hidden="true">×</span>`;
      pill.addEventListener('click', () => toggleSets([name], false));
      selectedPillsEl.appendChild(pill);
    }
  }

  function refreshOpener () {
    if (!opener) return;
    opener.title = selectedSetNames().length ? 'Change set' : 'Choose a set';
  }

  function refreshSidebar () {
    const names = selectedSetNames();
    if (sidebarSetNameEl) {
      sidebarSetNameEl.textContent = selectionSummary('No set selected');
    }
    if (sidebarDifficultyEl) {
      const diffs = state.difficulties || [];
      if (names.length === 1) {
        const dv = levelOfSet(names[0]);
        sidebarDifficultyEl.textContent = dv ? levelLabel(dv) : 'Set selected';
        sidebarDifficultyEl.classList.add('chip-active');
      } else if (names.length > 1) {
        sidebarDifficultyEl.textContent = `${names.length} sets selected`;
        sidebarDifficultyEl.classList.add('chip-active');
      } else if (diffs.length && diffs.length < availableLevels().length) {
        sidebarDifficultyEl.textContent = `Random · ${diffs.map(d => levelLabel(d)).join('/')}`;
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

  // ── Segment, Scope, Level & Keyboard Wiring ───────────────────────────────
  segNameEl.addEventListener('click', (e) => {
    if (e.target.closest('#sb-name-clear') || e.target.closest('#sb-active-tourney')) return;
    setActiveField('name', { focusInput: true });
  });

  searchEl.addEventListener('focus', () => {
    if (activeField !== 'name') setActiveField('name');
  });

  searchEl.addEventListener('input', () => {
    if (activeField !== 'name') setActiveField('name');
    syncSegmentReadouts();
    renderNamePanel();
  });

  searchEl.addEventListener('keydown', (e) => {
    if (e.key === 'Backspace' && searchEl.value === '' && activeTournament) {
      e.preventDefault();
      activeTournament = '';
      syncSegmentReadouts();
      renderAllViews();
    }
  });

  activeTourneyBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    activeTournament = '';
    syncSegmentReadouts();
    renderAllViews();
    searchEl.focus({ preventScroll: true });
  });

  nameClearBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    searchEl.value = '';
    activeTournament = '';
    syncSegmentReadouts();
    renderAllViews();
    searchEl.focus({ preventScroll: true });
  });

  segLevelEl.addEventListener('click', () => {
    setActiveField('level', { toggle: true });
  });

  segYearEl.addEventListener('click', () => {
    setActiveField('year', { toggle: true });
  });

  scopeGroupEl.addEventListener('click', (e) => {
    const btn = e.target.closest('.sb-scope-btn');
    if (!btn) return;
    activeScope = btn.dataset.scope || 'all';
    renderAllViews();
  });

  levelResetBtn.addEventListener('click', () => {
    state.difficulties = [];
    renderAllViews();
    refreshOpener();
    refreshSidebar();
    callbacks.onDifficultiesChange?.([]);
  });

  clearSetBtn.addEventListener('click', () => {
    setSelectedSetNames([]);
    state.packetNumbers = [];
    renderAllViews();
    refreshCurrent();
    refreshOpener();
    refreshSidebar();
    emitSetChange();
    loadRoundsSection();
  });

  doneBtn.addEventListener('click', () => {
    callbacks.onApply?.(selectedSetNames());
  });

  // Modal lifecycle
  function openModal () {
    if (window.bootstrap?.Modal) {
      window.bootstrap.Modal.getOrCreateInstance(modal).show();
    } else {
      document.body.classList.add('sb-modal-open');
      modal.classList.add('show');
      modal.style.display = 'block';
      modal.setAttribute('aria-hidden', 'false');
      setActiveField('name', { focusInput: true });
    }
  }

  function closeModal () {
    if (window.bootstrap?.Modal) {
      window.bootstrap.Modal.getOrCreateInstance(modal).hide();
    } else {
      document.body.classList.remove('sb-modal-open');
      modal.classList.remove('show');
      modal.style.display = 'none';
      modal.setAttribute('aria-hidden', 'true');
    }
  }

  modal.addEventListener('show.bs.modal', () => {
    document.body.classList.add('sb-modal-open');
    syncScopeButtons();
    syncSegmentReadouts();
    setActiveField('name');
  });

  modal.addEventListener('shown.bs.modal', () => {
    if (!activeField) setActiveField('name');
    searchEl.focus({ preventScroll: true });
    window.requestAnimationFrame(() => {
      syncPillSlider(true);
      positionPopover(activeField);
    });
  });

  modal.addEventListener('hidden.bs.modal', () => {
    document.body.classList.remove('sb-modal-open');
    endSliderDrag();
    closeActiveField();
  });

  // Two-step Escape on document capture so closing any dropdown (including Year slider)
  // always lets a second Escape close the floating bubble even if focus leaves the popover.
  document.addEventListener('keydown', (e) => {
    if (!modal.classList.contains('show')) return;

    const tag = (document.activeElement?.tagName || '').toLowerCase();
    const inInput = tag === 'input' || tag === 'textarea' || tag === 'select';

    if (e.key === '/' && !inInput) {
      e.preventDefault();
      setActiveField('name', { focusInput: true });
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (activeField !== null && popoverEl.dataset.open === 'true') {
        closeActiveField();
        modal.focus({ preventScroll: true });
      } else {
        closeModal();
      }
      return;
    }

    if (e.key === 'Enter' && (document.activeElement === searchEl || e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      doneBtn.click();
    }
  }, true);

  // Keep sliding pill highlight & popover anchored smoothly on resize
  const handleResize = () => {
    if (!modal.classList.contains('show')) return;
    syncPillSlider(true);
    if (activeField) positionPopover(activeField);
  };
  window.addEventListener('resize', handleResize, { passive: true });
  if (typeof window.ResizeObserver !== 'undefined') {
    const ro = new window.ResizeObserver(handleResize);
    ro.observe(segmentsEl);
  }

  // ── Optional async set list loader (with .m-skeleton + Retry) ─────────────
  async function fetchSetsAsync () {
    if (typeof loadSets !== 'function') return;
    renderLoading(nameBodyEl, 'set-grid', 6, { slowText: 'Loading set library…' });
    try {
      const loaded = await loadSets();
      clearLoadingTimer(nameBodyEl);
      allSets = Array.isArray(loaded) ? loaded.slice() : [];
      rebuildBounds();
      renderAllViews();
      refreshCurrent();
      refreshOpener();
      refreshSidebar();
      loadRoundsSection();
    } catch {
      renderLoadError(nameBodyEl, {
        title: 'Could not load sets',
        message: 'Check your connection and try loading the set library again.',
        retryLabel: 'Retry',
        onRetry: fetchSetsAsync
      });
    }
  }

  // Initial sync
  rebuildBounds();
  if (allSets.length === 0 && typeof loadSets === 'function') {
    fetchSetsAsync();
  } else {
    renderAllViews();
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
        state.difficulties = toLevels(next.difficulties);
      }
      if (Number.isFinite(next.minYear)) {
        state.minYear = next.minYear;
        sliderMin = clampYear(next.minYear);
      }
      if (Number.isFinite(next.maxYear) || next.maxYear === null) {
        state.maxYear = next.maxYear;
        sliderMax = Number.isFinite(next.maxYear) && next.maxYear < maxYearBound
          ? clampYear(next.maxYear)
          : maxYearBound;
      }
      if (sliderMin > sliderMax) sliderMin = sliderMax;
      if (Array.isArray(next.packetNumbers)) {
        state.packetNumbers = next.packetNumbers.slice();
      }
      if (Array.isArray(next.rounds)) {
        state.rounds = next.rounds.slice();
      }
      clearRoundsForSingleSet();
      syncYearSliderUI();
      renderAllViews();
      refreshCurrent();
      refreshOpener();
      refreshSidebar();
      loadRoundsSection();
    },
    setSets (nextSets) {
      allSets = Array.isArray(nextSets) ? nextSets.slice() : [];
      rebuildBounds();
      renderAllViews();
      refreshCurrent();
      refreshSidebar();
    },
    getSelectedSets () {
      return selectedSetNames();
    },
    setSelectedSets (names) {
      setSelectedSetNames(names);
      clearRoundsForSingleSet();
      state.packetNumbers = [];
      renderAllViews();
      refreshCurrent();
      refreshOpener();
      refreshSidebar();
      loadRoundsSection();
    },
    setCanUsePrivate (nextRule) {
      canUsePrivateRule = nextRule;
      renderAllViews();
    },
    setOnlineCount (count) {
      canUsePrivateRule = Number(count) <= 1;
      renderAllViews();
    },
    open: openModal,
    close: closeModal,
    refreshOpener,
    refreshSidebar,
    refreshList: renderAllViews
  };
}

export const createSetSelector = initSetSelector;
export { parseTournament, parseYear, parseDifficultyValue };
