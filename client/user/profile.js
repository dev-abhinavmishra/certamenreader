import { avatarHTML } from '../utilities/avatar.js';
import { buzzPointNoteHTML, buzzPointTextHTML, hasBuzzPoint } from '../utilities/buzz-point.js';
import { levelLabel } from '../utilities/levels.js';
import { clearLoadingTimer, renderLoadError, renderLoading } from '../utilities/motion.js';

function escapeHtml (s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function difficultyLabel (d) {
  if (d == null) return '';
  if (typeof d === 'string') return d;
  return levelLabel(d);
}

const root = document.getElementById('profile-root');
const slug = decodeURIComponent(location.pathname.split('/').filter(Boolean).pop() || '');

function renderBuzzCard (b, i) {
  const isRedacted = b.privateRedacted === true;
  const metaBits = [];
  if (isRedacted) {
    metaBits.push('<span class="profile-private-badge">Private uploaded set</span>');
  } else {
    metaBits.push(`<span>${escapeHtml(b.setName || 'Public set')}</span>`);
    if (b.packetName) metaBits.push(`<span class="dot"></span><span>${escapeHtml(b.packetName)}</span>`);
    if (b.questionNumber != null) metaBits.push(`<span class="dot"></span><span>#${String(b.questionNumber).padStart(2, '0')}</span>`);
  }
  if (b.category) {
    metaBits.push(`<span class="dot"></span><span class="cat-badge" data-cat="${escapeHtml(b.category)}">${escapeHtml(b.category)}</span>`);
  }

  const diff = difficultyLabel(b.difficulty);
  const questionText = String(b.questionText || '');
  const answerText = String(b.answerText || '').trim();
  const marked = hasBuzzPoint(b.buzzpointIndex) && questionText.length > 0;
  let bodyHtml;
  if (isRedacted) {
    bodyHtml = '<div class="profile-buzz-redacted">Question &amp; answer text hidden for private uploaded sets.</div>';
  } else {
    const parts = [];
    if (questionText) {
      parts.push(`<div class="profile-buzz-q">${marked ? buzzPointTextHTML(questionText, b.buzzpointIndex) : escapeHtml(questionText)}</div>`);
    }
    if (!marked) parts.push(buzzPointNoteHTML());
    if (answerText) parts.push(`<div class="profile-buzz-a">→ <em>${escapeHtml(answerText)}</em></div>`);
    bodyHtml = parts.join('');
  }

  return `
    <div class="profile-buzz${isRedacted ? ' profile-buzz--redacted' : ''}">
      <div class="profile-buzz-rank">${i + 1}</div>
      <div class="profile-buzz-main">
        <div class="profile-buzz-meta">${metaBits.join('')}</div>
        ${bodyHtml}
      </div>
      <div class="profile-buzz-stats">
        <div class="profile-buzz-pp">${(b.pp ?? 0).toLocaleString()}<small> pp</small></div>
        <div class="profile-buzz-sub">
          <span class="profile-buzz-weight" title="Counts at ${(b.weightPct ?? 0).toFixed(1)}% — only your top 100 buzzes contribute, with each rank dropping 5%.">×${(b.weightPct ?? 0).toFixed(1)}%</span>
          · pace ${(b.celerity ?? 0).toFixed(2)}${diff ? ` · ${escapeHtml(diff)}` : ''}
        </div>
      </div>
    </div>
  `;
}

async function loadProfile () {
  if (!slug) {
    root.innerHTML = '<div class="c-empty">No user specified.</div>';
    return;
  }

  renderLoading(root, 'profile', 4);
  try {
    const resp = await fetch(`/auth/profile/${encodeURIComponent(slug)}`);
    clearLoadingTimer(root);

    if (resp.status === 404) {
      root.innerHTML = `
        <header class="c-page-head">
          <span class="c-page-head__eyebrow">Player profile</span>
          <h1>Player not found</h1>
          <p>No player named <em>${escapeHtml(slug)}</em> exists on ScienceBowlReader.</p>
        </header>
        <a class="btn btn-sm btn-outline-secondary" href="/leaderboards">← Back to leaderboards</a>
      `;
      return;
    }

    if (!resp.ok) throw new Error(`profile ${resp.status}`);

    const { user, stats, topBuzzes = [] } = await resp.json();
    const display = user.username;
    document.title = `${display} — Profile — Science Bowl Reader`;
    const joined = user.joined
      ? new Date(user.joined).toLocaleDateString(undefined, { year: 'numeric', month: 'short' })
      : '';

    const topRows = topBuzzes.length === 0
      ? '<div class="lb-empty" style="grid-column: 1 / -1;">No correct buzzes recorded yet.</div>'
      : topBuzzes.map(renderBuzzCard).join('');

    root.innerHTML = `
      <header class="c-page-head profile-page-head">
        <span class="c-page-head__eyebrow">Player profile</span>
        <div class="profile-hdr-row">
          <div class="profile-hdr-left">
            ${avatarHTML('profile-avatar', display, user.picture)}
            <div>
              <h1 class="profile-name">${escapeHtml(display)}</h1>
              ${joined ? `<div class="profile-joined">Joined ${escapeHtml(joined)}</div>` : ''}
              ${user.favoriteCategory ? `<div class="profile-favorite">Favorite category <span class="cat-badge" data-cat="${escapeHtml(user.favoriteCategory)}">${escapeHtml(user.favoriteCategory)}</span></div>` : ''}
            </div>
          </div>
          <div class="profile-hdr-links">
            ${user.isViewer ? '<a class="btn btn-sm btn-outline-secondary" href="/settings">Edit profile</a>' : ''}
            <a class="profile-back" href="/leaderboards">← Back to leaderboards</a>
          </div>
        </div>
      </header>

      <section class="profile-stats">
        <div class="profile-stat" data-accent="pp">
          <div class="v">${stats.totalPP.toLocaleString()}<small> pp</small></div>
          <div class="l">Performance</div>
        </div>
        <div class="profile-stat">
          <div class="v">${stats.correctBuzzes.toLocaleString()}</div>
          <div class="l">Correct buzzes</div>
        </div>
        <div class="profile-stat">
          <div class="v">${stats.bestPP.toLocaleString()}</div>
          <div class="l">Best buzz</div>
        </div>
        <div class="profile-stat">
          <div class="v">${stats.avgCelerity.toFixed(3)}</div>
          <div class="l">Avg buzz point</div>
        </div>
      </section>

      <section class="profile-section">
        <div class="profile-section-hdr"><span>Best buzzes</span><span class="profile-section-sub">ranked by PP earned</span></div>
        <div class="profile-buzzes">${topRows}</div>
      </section>
    `;
  } catch (_err) {
    renderLoadError(root, {
      title: 'Could not load profile',
      message: 'Check your connection and try again.',
      onRetry: loadProfile
    });
  }
}

loadProfile();
