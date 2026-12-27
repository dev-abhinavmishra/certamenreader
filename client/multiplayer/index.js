import api from '../api/index.js';
import {
  initSegmented,
  renderLoading,
  clearLoadingTimer,
  renderLoadError
} from '../utilities/motion.js';

const ROOM_NAME_MAX_LENGTH = 32;
const REFRESH_INTERVAL_MS = 15000;

const ROOM_META = {
  'High-School': { theme: 'physics', badge: 'High School', kind: 'Level room' },
  'Middle-School': { theme: 'biology', badge: 'Middle School', kind: 'Level room' },
  College: { theme: 'math', badge: 'College', kind: 'Level room' },
  Biology: { theme: 'biology', badge: 'Biology', kind: 'Category room' },
  Chemistry: { theme: 'chemistry', badge: 'Chemistry', kind: 'Category room' },
  Physics: { theme: 'physics', badge: 'Physics', kind: 'Category room' },
  'Earth-and-Space': { theme: 'earth', badge: 'Earth & Space', kind: 'Category room' },
  Energy: { theme: 'energy', badge: 'Energy', kind: 'Category room' },
  Mathematics: { theme: 'math', badge: 'Mathematics', kind: 'Category room' }
};

const roomListEl = document.getElementById('room-list');
const refreshNoteEl = document.getElementById('mp-refresh-note');
const refreshBtn = document.getElementById('mp-refresh-btn');

let cachedRooms = [];
let activeFilter = 'all';
let hasLoadedOnce = false;

initSegmented(document.getElementById('mp-mode-switch'), (val) => {
  if (val === 'team') {
    const delay = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ? 0 : 210;
    window.setTimeout(() => { window.location.href = '/multiplayer/team'; }, delay);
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

  const isPrivate = document.getElementById('private-room-checkbox').checked;
  if (isPrivate) {
    window.location.href = `/multiplayer/${encodeURIComponent(roomName)}?private=true`;
  } else {
    window.location.href = '/multiplayer/' + encodeURIComponent(roomName);
  }
});

function updateCounts () {
  const all = cachedRooms.length;
  const active = cachedRooms.filter(r => r.onlineCount > 0).length;
  const perm = cachedRooms.filter(r => r.isPermanent).length;
  document.getElementById('count-all').textContent = String(all);
  document.getElementById('count-active').textContent = String(active);
  document.getElementById('count-permanent').textContent = String(perm);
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
    if (activeFilter === 'permanent') return Boolean(room.isPermanent);
    return true;
  });

  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'mp-empty-card';
    empty.innerHTML = activeFilter === 'active'
      ? '<p>Nobody is playing right now.</p>'
      : '<p>No rooms match this filter yet.</p>';
    roomListEl.appendChild(empty);
  }

  for (const room of filtered) {
    const { roomName, playerCount, onlineCount, isPermanent } = room;
    const meta = ROOM_META[roomName];
    const isLive = onlineCount > 0;

    const a = document.createElement('a');
    a.href = `/multiplayer/${encodeURIComponent(roomName)}`;
    a.className = 'mp-room mp-room--v2 m-pressable';
    if (meta?.theme) a.dataset.theme = meta.theme;

    const tags = [];
    if (isPermanent) tags.push('<span class="mp-tag mp-tag--perm">Permanent</span>');
    else tags.push('<span class="mp-tag">Public</span>');
    if (meta?.badge) tags.push(`<span class="mp-tag mp-tag--topic">${meta.badge}</span>`);

    a.innerHTML = `
      <div class="mp-room-hdr">
        <div class="mp-room-name"></div>
        <div class="mp-room-status" data-status="${isLive ? 'reading' : 'waiting'}">
          <span class="mp-live-dot" data-live="${isLive ? 'true' : 'false'}"></span>
          ${isLive ? `${onlineCount} online` : 'Waiting'}
        </div>
      </div>
      <div class="mp-room-tags">${tags.join('')}</div>
      <div class="mp-room-footer">
        <span class="mp-room-players-text">${
          isLive
            ? `${onlineCount} playing · ${playerCount} visited`
            : playerCount > 0
              ? `${playerCount} recent player${playerCount === 1 ? '' : 's'}`
              : 'Open table — be the first to start'
        }</span>
        <span class="mp-room-join">Join →</span>
      </div>
    `;
    a.querySelector('.mp-room-name').textContent = roomName.replaceAll('-', ' ');
    roomListEl.appendChild(a);
  }

  const createCard = document.createElement('button');
  createCard.type = 'button';
  createCard.className = 'mp-create m-pressable';
  createCard.innerHTML = '<div class="plus">+</div><div>Create a new room</div>';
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
    renderLoading(roomListEl, 'set-grid', 6, { slowText: 'Loading live rooms…' });
  }
  try {
    const resp = await fetch('/api/multiplayer/room-list');
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const { roomList = [] } = await resp.json();
    roomList.sort((a, b) => {
      if (a.onlineCount !== b.onlineCount) return b.onlineCount - a.onlineCount;
      if (a.isPermanent !== b.isPermanent) return a.isPermanent ? -1 : 1;
      return b.playerCount - a.playerCount;
    });
    cachedRooms = roomList;
    hasLoadedOnce = true;
    updateCounts();
    renderRooms();
    const totalOnline = roomList.reduce((acc, r) => acc + (r.onlineCount || 0), 0);
    refreshNoteEl.textContent = `${totalOnline} online across ${roomList.length} room${roomList.length === 1 ? '' : 's'}`;
  } catch {
    if (!hasLoadedOnce) {
      renderLoadError(roomListEl, {
        title: 'Could not load rooms',
        message: 'Check your connection and try refreshing the room list.',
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
  document.getElementById('new-room-name').placeholder = 'science-bowl-table';
});
