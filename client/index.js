import account from './accounts.js';
import { drawGraph, profileCard, profileDetails, wireDetails } from './user/profile-view.js';
import { clearLoadingTimer, renderLoadError, renderLoading } from './utilities/motion.js';
import { roundPageUrl } from './utilities/rounds.js';
import { escapeHTML as escapeHtml } from './utilities/strings.js';
import { dayLabel } from './utilities/play-days.js';

const setText = (id, value) => {
  const el = document.getElementById(id);
  if (el) el.textContent = value;
};

const ACTIONS = `
  <a class="btn btn-primary" href="/singleplayer/tossups">Continue reading</a>
  <a class="btn btn-outline-secondary" href="/multiplayer">Join a room</a>`;

/** The same profile other players see, for the person signed in. */
async function loadProfile () {
  const cardEl = document.getElementById('home-profile');
  const detailsEl = document.getElementById('home-details');
  renderLoading(cardEl, 'profile-card', 1);
  try {
    const username = await account.getUsername();
    const response = await fetch(`/auth/profile/${encodeURIComponent(username)}`);
    clearLoadingTimer(cardEl);
    // Someone who hasn't chosen a username yet has no profile.
    if (response.status === 404) {
      cardEl.innerHTML = `<div class="profile-actions">${ACTIONS}</div>`;
      return;
    }
    if (!response.ok) throw new Error(`profile ${response.status}`);
    const profile = await response.json();
    cardEl.innerHTML = profileCard(profile, ACTIONS);
    detailsEl.innerHTML = profileDetails(profile);
    wireDetails(detailsEl, profile.topBuzzes);
    drawGraph(profile);
  } catch (_err) {
    renderLoadError(cardEl, {
      title: 'Could not load your profile',
      message: 'Check your connection and try again.',
      onRetry: loadProfile
    });
  }
}

async function loadRecent () {
  const recentEl = document.getElementById('home-recent');
  if (recentEl) renderLoading(recentEl, 'rows', 3);
  try {
    const { stats = [] } = await fetch('/auth/user-stats/tossup-graph').then(r => {
      if (!r.ok) throw new Error(`tossup-graph ${r.status}`);
      return r.json();
    });

    if (recentEl) {
      clearLoadingTimer(recentEl);
      const recent = stats.filter(d => (d.count ?? 0) > 0).slice(-5).reverse();
      if (recent.length > 0) {
        recentEl.innerHTML = recent.map(d => {
          const acc = d.count ? Math.round((d.correct / d.count) * 100) : 0;
          const cel = Math.round((d.averageCorrectCelerity ?? 0) * 100);
          const q = d.count === 1 ? '1 tossup' : `${d.count} tossups`;
          return `
            <a class="dash-session" href="/user/stats/tossups">
              <span class="dash-session-main">
                <span class="dash-session-name">${dayLabel(d._id)}</span>
                <span class="dash-session-meta">${q} · ${d.tens ?? 0} correct</span>
              </span>
              <span class="dash-session-metric"><span class="v">${acc}%</span><span class="l">Acc</span></span>
              <span class="dash-session-metric"><span class="v">${cel}%</span><span class="l">Cel</span></span>
            </a>`;
        }).join('');
      } else {
        recentEl.innerHTML = '<div class="empty-state"><span>No recent activity yet.</span></div>';
      }
    }
  } catch (_err) {
    if (recentEl) {
      renderLoadError(recentEl, {
        title: 'Could not load recent activity',
        message: 'Check your connection and try again.',
        onRetry: loadRecent
      });
    }
  }
}

async function loadStarred () {
  const starsEl = document.getElementById('home-stars');
  if (!starsEl) return;
  const STARS_SHOWN = 5;
  renderLoading(starsEl, 'rows', 4);
  const getStars = kind => fetch(`/auth/stars/${kind}`).then(r => {
    if (!r.ok) throw new Error(`stars/${kind} ${r.status}`);
    return r.json();
  });
  try {
    const [starredTossups, starredBonuses] = await Promise.all([getStars('tossups'), getStars('bonuses')]);
    clearLoadingTimer(starsEl);
    setText('stars-tossups-count', starredTossups.length);
    setText('stars-bonuses-count', starredBonuses.length);
    starsEl.innerHTML = starredTossups.length === 0
      ? '<div class="empty-state"><span>No starred questions yet. Press <kbd>T</kbd> while reading to star one.</span></div>'
      : starredTossups.slice(0, STARS_SHOWN).map(t => `
        <a class="home-star" href="${roundPageUrl(t.set?.name, t.packet?.number)}">
          <span class="home-star-answer">${escapeHtml(t.answer_sanitized || '')}</span>
          <span class="home-star-meta">${escapeHtml(t.set?.name || '')} · ${escapeHtml(t.category || '')}</span>
        </a>`).join('');
  } catch (_err) {
    renderLoadError(starsEl, {
      title: 'Could not load starred questions',
      message: 'Check your connection and try again.',
      onRetry: loadStarred
    });
  }
}

await Promise.allSettled([loadProfile(), loadRecent(), loadStarred()]);
