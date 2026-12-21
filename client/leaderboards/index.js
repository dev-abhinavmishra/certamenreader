import { clearLoadingTimer, initSegmented, renderLoadError, renderLoading } from '../utilities/motion.js';

const listEl = document.getElementById('lb-list');
const tabsEl = document.getElementById('lb-tabs');

function escapeHtml (s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function initials (name) {
  if (!name) return '?';
  const parts = name.trim().split(/\s+/);
  return (parts[0][0] + (parts[1]?.[0] ?? '')).toUpperCase();
}

let reqSeq = 0;

async function load (category) {
  const mySeq = ++reqSeq;
  renderLoading(listEl, 'table', 8, { slowText: 'Still loading leaderboard…' });

  try {
    const url = `/auth/leaderboard?limit=100${category ? `&category=${encodeURIComponent(category)}` : ''}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`leaderboard ${res.status}`);
    const { leaderboard } = await res.json();
    if (mySeq !== reqSeq) return;
    clearLoadingTimer(listEl);

    if (!leaderboard || leaderboard.length === 0) {
      listEl.innerHTML = `<div class="lb-empty">No buzzes recorded in <em>${escapeHtml(category || 'this category')}</em> yet — be the first to land on the board.</div>`;
      return;
    }

    listEl.innerHTML = leaderboard.map(row => {
      const display = row.username;
      const slug = encodeURIComponent(row.username);
      const medal = row.rank <= 3
        ? `<span class="lb-medal lb-medal-${row.rank}">${row.rank}</span>`
        : `<span class="lb-rank">${row.rank}</span>`;
      return `
        <a class="lb-row" href="/user/profile/${slug}">
          <div class="lb-rankcell">${medal}</div>
          <div class="lb-player">
            <span class="lb-avatar">${initials(display)}</span>
            <span class="lb-player-text">
              <span class="lb-player-name">${escapeHtml(display)}</span>
            </span>
          </div>
          <div class="num lb-cell">${row.buzzes.toLocaleString()}</div>
          <div class="num lb-cell">${row.bestPP.toLocaleString()}</div>
          <div class="num lb-pp">${row.totalPP.toLocaleString()}<small> pp</small></div>
        </a>
      `;
    }).join('');
  } catch (_err) {
    if (mySeq !== reqSeq) return;
    renderLoadError(listEl, {
      title: 'Could not load leaderboard',
      message: 'Check your connection and try again.',
      onRetry: () => load(category)
    });
  }
}

initSegmented(tabsEl, (category) => {
  load(category);
});

const initial = tabsEl?.querySelector('.m-segmented__btn[aria-selected="true"]')?.dataset.value || 'Mythology';
load(initial);
