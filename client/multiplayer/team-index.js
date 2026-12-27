import api from '../api/index.js';
import {
  initSegmented,
  renderLoading,
  clearLoadingTimer,
  renderLoadError
} from '../utilities/motion.js';

const ROOM_NAME_MAX_LENGTH = 32;
const REFRESH_INTERVAL_MS = 15000;

const roomListEl = document.getElementById('room-list');
const refreshNoteEl = document.getElementById('mp-refresh-note');
const refreshBtn = document.getElementById('mp-refresh-btn');

let cachedRooms = [];
let activeFilter = 'all';
let hasLoadedOnce = false;

initSegmented(document.getElementById('mp-mode-switch'), (val) => {
  if (val === 'solo') {
    const delay = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ? 0 : 210;
    window.setTimeout(() => { window.location.href = '/multiplayer'; }, delay);
  }
});

const filterSeg = initSegmented(document.getElementById('mp-filter-tabs'), (val) => {
  activeFilter = val || 'all';
  renderRooms();
});

document.getElementById('form').addEventListener('submit', (event) => {
  event.preventDefault();

  let roomName = document.getElementById('new-room-name').value.trim();
  if (roomName.length === 0) {
    roomName = document.getElementById('new-room-name').placeholder;
  } else {
    roomName = roomName.replaceAll(' ', '-');
  }
  roomName = roomName.substring(0, ROOM_NAME_MAX_LENGTH);

  const teamCount = parseInt(document.getElementById('team-count').value, 10) || 2;
  const isPrivate = document.getElementById('private-room-checkbox').checked;
  const qs = new URLSearchParams({ teamCount: String(teamCount) });
  if (isPrivate) qs.set('private', 'true');
  window.location.href = `/multiplayer/team/${encodeURIComponent(roomName)}?${qs}`;
});

function updateCounts () {
  const all = cachedRooms.length;
  const active = cachedRooms.filter(r => r.onlineCount > 0).length;
  document.getElementById('count-all').textContent = String(all);
  document.getElementById('count-active').textContent = String(active);
  window.requestAnimationFrame(() => filterSeg.sync(true));
}

function renderRooms () {
  clearLoadingTimer(roomListEl);
  // Keep keyboard focus on the same room card or Create button across refreshes.
  const focusedEl = document.activeElement;
  let focusedHref = null;
  let focusedCreate = false;
  if (focusedEl && roomListEl.contains(focusedEl)) {
    const roomLink = focusedEl.closest('a.mp-room');
    if (roomLink) focusedHref = roomLink.getAttribute('href');
    else if (focusedEl.closest('.mp-create')) focusedCreate = true;
  }
  roomListEl.innerHTML = '';

  const filtered = cachedRooms.filter(room => {
    if (activeFilter === 'active') return room.onlineCount > 0;
    return true;
  });

  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'mp-empty-card';
    empty.innerHTML = activeFilter === 'active'
      ? '<p>Nobody is playing right now.</p>'
      : '<p>No team rooms match this filter yet.</p>';
    roomListEl.appendChild(empty);
  }

  for (const room of filtered) {
    const { roomName, playerCount, onlineCount, teamCount, teamNames = [] } = room;
    const isLive = onlineCount > 0;

    const a = document.createElement('a');
    a.href = `/multiplayer/team/${encodeURIComponent(roomName)}`;
    a.className = 'mp-room mp-room--v2 m-pressable';

    const teamBadges = (teamNames.length ? teamNames : Array.from({ length: teamCount }, (_, i) => `Team ${i + 1}`))
      .map((name, idx) => `<span class="mp-tag mp-tag--team-${idx}"></span>`)
      .join('');

    a.innerHTML = `
      <div class="mp-room-hdr">
        <div class="mp-room-name"></div>
        <div class="mp-room-status" data-status="${isLive ? 'reading' : 'waiting'}">
          <span class="mp-live-dot" data-live="${isLive ? 'true' : 'false'}"></span>
          ${isLive ? `${onlineCount} online` : 'Waiting'}
        </div>
      </div>
      <div class="mp-room-tags">
        <span class="mp-tag mp-tag--perm">${teamCount} teams</span>
        ${teamBadges}
      </div>
      <div class="mp-room-footer">
        <span class="mp-room-players-text">${
          isLive
            ? `${onlineCount} playing · ${playerCount} visited`
            : 'Open team room'
        }</span>
        <span class="mp-room-join">Join →</span>
      </div>
    `;
    a.querySelector('.mp-room-name').textContent = roomName.replaceAll('-', ' ');
    const teamTagEls = a.querySelectorAll('[class*="mp-tag--team-"]');
    const resolvedNames = teamNames.length ? teamNames : Array.from({ length: teamCount }, (_, i) => `Team ${i + 1}`);
    teamTagEls.forEach((el, idx) => { el.textContent = resolvedNames[idx] || `Team ${idx + 1}`; });

    roomListEl.appendChild(a);
  }

  const createCard = document.createElement('button');
  createCard.type = 'button';
  createCard.className = 'mp-create m-pressable';
  createCard.innerHTML = '<div class="plus">+</div><div>Create a new team room</div>';
  createCard.addEventListener('click', () => {
    const input = document.getElementById('new-room-name');
    input.focus();
    input.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  roomListEl.appendChild(createCard);
  if (focusedHref) {
    const nextRoom = Array.from(roomListEl.querySelectorAll('a.mp-room')).find(a => a.getAttribute('href') === focusedHref);
    if (nextRoom) nextRoom.focus({ preventScroll: true });
  } else if (focusedCreate) {
    createCard.focus({ preventScroll: true });
  }
}

async function fetchRooms ({ showSkeleton = false } = {}) {
  if (showSkeleton) {
    renderLoading(roomListEl, 'set-grid', 4, { slowText: 'Loading team rooms…' });
  }
  try {
    const resp = await fetch('/api/multiplayer/team-room-list');
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const { roomList = [] } = await resp.json();
    roomList.sort((a, b) => {
      if (a.onlineCount !== b.onlineCount) return b.onlineCount - a.onlineCount;
      return b.playerCount - a.playerCount;
    });
    cachedRooms = roomList;
    hasLoadedOnce = true;
    updateCounts();
    renderRooms();
    const totalOnline = roomList.reduce((acc, r) => acc + (r.onlineCount || 0), 0);
    refreshNoteEl.textContent = `${totalOnline} online across ${roomList.length} team room${roomList.length === 1 ? '' : 's'}`;
  } catch {
    if (!hasLoadedOnce) {
      renderLoadError(roomListEl, {
        title: 'Could not load team rooms',
        message: 'Check your connection and try refreshing.',
        retryLabel: 'Retry',
        onRetry: () => fetchRooms({ showSkeleton: true })
      });
    }
    refreshNoteEl.textContent = 'Offline — will retry automatically';
  }
}

refreshBtn.addEventListener('click', () => fetchRooms({ showSkeleton: !hasLoadedOnce }));

fetchRooms({ showSkeleton: true });
setInterval(() => {
  if (!document.hidden) fetchRooms({ showSkeleton: false });
}, REFRESH_INTERVAL_MS);

api.getRandomName().then(name => {
  document.getElementById('new-room-name').placeholder = name;
}).catch(() => {
  document.getElementById('new-room-name').placeholder = 'science-bowl-squad';
});
