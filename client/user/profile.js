import { drawGraph, profileCard, profileDetails, wireDetails } from './profile-view.js';
import { clearLoadingTimer, renderLoadError, renderLoading } from '../utilities/motion.js';
import { escapeHTML } from '../utilities/strings.js';

const root = document.getElementById('profile-root');
const slug = decodeURIComponent(location.pathname.split('/').filter(Boolean).pop() || '');

async function loadProfile () {
  renderLoading(root, 'profile', 4);
  try {
    const resp = await fetch(`/auth/profile/${encodeURIComponent(slug)}`);
    clearLoadingTimer(root);

    if (resp.status === 404) {
      root.innerHTML = `
        <header class="c-page-head">
          <h1>Player not found</h1>
          <p>No player named <em>${escapeHTML(slug)}</em> exists on CertamenReader.</p>
        </header>
        <a class="btn btn-sm btn-outline-secondary" href="/leaderboards">Leaderboards</a>
      `;
      return;
    }
    if (!resp.ok) throw new Error(`profile ${resp.status}`);

    const profile = await resp.json();
    document.title = `${profile.user.username} — Profile — Certamen Reader`;
    const edit = profile.user.isViewer ? '<a class="btn btn-sm btn-outline-secondary" href="/settings">Edit profile</a>' : '';
    root.innerHTML = profileCard(profile, edit) + profileDetails(profile);
    wireDetails(root, profile.topBuzzes);
    drawGraph(profile);
  } catch (_err) {
    renderLoadError(root, {
      title: 'Could not load profile',
      message: 'Check your connection and try again.',
      onRetry: loadProfile
    });
  }
}

loadProfile();
