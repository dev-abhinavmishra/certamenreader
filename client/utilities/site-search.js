import { devBadge } from './dev-badge.js';
import { escapeHTML } from './strings.js';

// The search in the top bar: players by username, and question sets.

const ICON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.8-3.8"/></svg>';
const MIN_QUERY = 2;
const FIRST_PLAYERS = 5;

let modal = null;

/**
 * Shows the search button to signed-in players. Drawn twice: beside the account
 * button in the full bar, and beside the menu button when the bar is collapsed.
 */
export function showSearchButton (shown) {
  document.querySelectorAll('#navbar .nav-search').forEach(el => el.remove());
  if (!shown) return;
  const button = '<button class="nav-search-btn" type="button" aria-label="Search players and sets" aria-haspopup="dialog">' + ICON + '</button>';
  document.getElementById('account-nav')?.insertAdjacentHTML('beforebegin', `<li class="nav-item nav-search nav-search--full">${button}</li>`);
  document.querySelector('#navbar .navbar-toggler')?.insertAdjacentHTML('beforebegin', `<div class="nav-search nav-search--compact">${button}</div>`);
  document.querySelectorAll('#navbar .nav-search-btn').forEach(el => el.addEventListener('click', openSearch));
}

function openSearch () {
  modal ??= buildModal();
  modal.show();
}

const playerRow = ({ username, dev }, i) => `
  <a class="site-search__row" href="/user/profile/${encodeURIComponent(username)}"${i >= FIRST_PLAYERS ? ' hidden' : ''}>
    <span class="site-search__name">${escapeHTML(username)}</span>${devBadge(dev)}
  </a>`;

const setRow = set => `
  <a class="site-search__row" href="/db/set?${escapeHTML(String(new URLSearchParams({ set: set.name })))}">
    <span class="site-search__name">${escapeHTML(set.name)}</span>${set.private ? '<span class="ed-mini-chip" data-private="true">Private</span>' : ''}
  </a>`;

function resultsHTML ({ players, playerCount, sets, setCount }, query) {
  if (!players.length && !sets.length) return '<p class="site-search__note">No players or sets found.</p>';
  const more = players.length - FIRST_PLAYERS;
  return (players.length
    ? `<section aria-label="Players"><h2>Players</h2>${players.map(playerRow).join('')}
        ${more > 0 ? `<button class="site-search__more" type="button">Show ${more} more</button>` : ''}
        ${playerCount > players.length ? `<p class="site-search__note" hidden>${playerCount - players.length} more players match.</p>` : ''}</section>`
    : '') + (sets.length
    ? `<section aria-label="Sets"><h2>Sets</h2>${sets.map(setRow).join('')}
        ${setCount > sets.length ? `<a class="site-search__more" href="/db/sets?${escapeHTML(String(new URLSearchParams({ q: query })))}">See all ${setCount} sets</a>` : ''}</section>`
    : '');
}

function buildModal () {
  document.body.insertAdjacentHTML('beforeend', `
    <div class="modal fade site-search" id="site-search" tabindex="-1" aria-label="Search players and sets">
      <div class="modal-dialog modal-dialog-scrollable">
        <div class="modal-content">
          <div class="site-search__bar">
            ${ICON}
            <input class="site-search__input" type="search" placeholder="Search players and sets" aria-label="Search players and sets"
              maxlength="60" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search">
            <button class="btn-close" data-bs-dismiss="modal" type="button" aria-label="Close"></button>
          </div>
          <div class="modal-body" aria-live="polite" hidden></div>
        </div>
      </div>
    </div>`);
  const el = document.getElementById('site-search');
  const input = el.querySelector('input');
  const results = el.querySelector('.modal-body');
  let asked = ''; // the query on screen, or on its way
  let request = null;
  let timer = null;
  let openFirst = false; // Enter was pressed before the results came

  const query = () => input.value.trim().replace(/\s+/g, ' ');
  const links = () => [...results.querySelectorAll('a, button')].filter(row => !row.hidden);
  const show = html => {
    results.innerHTML = html;
    results.hidden = !html;
    results.scrollTop = 0;
  };

  async function search () {
    clearTimeout(timer);
    const wanted = query();
    if (wanted === asked) return;
    asked = wanted;
    request?.abort();
    request = null;
    if (wanted.length < MIN_QUERY) {
      show('');
      return;
    }
    const mine = request = new AbortController();
    try {
      const response = await fetch('/api/search?' + new URLSearchParams({ q: wanted }), { signal: mine.signal });
      if (response.status === 401) {
        window.location.href = '/user/login?redirect=' + encodeURIComponent(window.location.pathname + window.location.search);
        return;
      }
      if (!response.ok) throw new Error(`Search failed: ${response.status}`);
      const found = await response.json();
      if (request !== mine) return;
      request = null;
      show(resultsHTML(found, wanted));
      if (openFirst) results.querySelector('a')?.click();
    } catch {
      if (request !== mine) return; // a newer search took over
      request = null;
      asked = '';
      show('<p class="site-search__note">Search isn\'t working right now. Try again in a moment.</p>');
    }
    openFirst = false;
  }

  input.addEventListener('input', () => {
    openFirst = false;
    clearTimeout(timer);
    timer = setTimeout(search, 150);
  });

  results.addEventListener('click', event => {
    if (event.target.closest('button.site-search__more')) {
      const first = results.querySelector('.site-search__row[hidden]');
      results.querySelectorAll('[hidden]').forEach(row => { row.hidden = false; });
      event.target.remove();
      first?.focus();
    } else if (event.target.closest('a') && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
      modal.hide(); // so it isn't still open on coming back to this page
    }
  });

  el.addEventListener('keydown', event => {
    // Pages have their own shortcuts (Space buzzes). Tab is Bootstrap's, which
    // keeps the focus inside.
    if (event.key !== 'Tab') event.stopPropagation();
    if (event.isComposing) return;
    if (event.key === 'Enter' && event.target === input) {
      event.preventDefault();
      if (query() === asked && !request) {
        results.querySelector('a')?.click();
      } else {
        search();
        openFirst = Boolean(request);
      }
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const stops = [input, ...links()];
      const next = stops.indexOf(document.activeElement) + (event.key === 'ArrowDown' ? 1 : -1);
      stops[Math.max(0, Math.min(next, stops.length - 1))].focus();
    }
  });

  el.addEventListener('shown.bs.modal', () => input.select());
  return new window.bootstrap.Modal(el);
}
