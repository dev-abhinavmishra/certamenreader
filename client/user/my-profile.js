import account from '../accounts.js';
import { renderLoadError, showToast } from '../utilities/motion.js';

let allSchools = [];

function escapeHtml (str) {
  const div = document.createElement('div');
  div.textContent = str ?? '';
  return div.innerHTML;
}

function renderCurrent (school) {
  const current = document.getElementById('school-current');
  const clearBtn = document.getElementById('school-clear');
  if (school && school._id) {
    current.textContent = `${school.name} (${school.state})`;
    current.classList.remove('text-muted');
    clearBtn.classList.remove('d-none');
  } else {
    current.textContent = 'No school set.';
    current.classList.add('text-muted');
    clearBtn.classList.add('d-none');
  }
}

function showSaved (msg = 'School updated.') {
  const flag = document.getElementById('school-saved');
  if (flag) {
    flag.classList.remove('d-none');
    setTimeout(() => flag.classList.add('d-none'), 1600);
  }
  showToast(msg, { type: 'success' });
}

function suggestions (query) {
  const box = document.getElementById('school-suggestions');
  const q = query.trim().toLowerCase();
  if (q.length === 0) {
    box.classList.add('d-none');
    box.innerHTML = '';
    return;
  }
  const hits = allSchools
    .filter(s => (s.name + ' ' + s.state).toLowerCase().includes(q))
    .slice(0, 30);
  if (hits.length === 0) {
    box.innerHTML = '<div class="list-group-item text-muted">No matches.</div>';
    box.classList.remove('d-none');
    return;
  }
  box.innerHTML = hits.map(s =>
    `<button type="button" class="list-group-item list-group-item-action school-option"
       data-id="${s._id}" data-name="${escapeHtml(s.name)}" data-state="${escapeHtml(s.state)}">
       ${escapeHtml(s.name)} <span class="text-muted">(${escapeHtml(s.state)})</span>
     </button>`).join('');
  box.classList.remove('d-none');
  box.querySelectorAll('.school-option').forEach(btn => {
    btn.addEventListener('click', () => pickSchool(btn.dataset.id, btn.dataset.name, btn.dataset.state));
  });
}

async function pickSchool (id, name, state) {
  const input = document.getElementById('school-input');
  input.value = `${name} (${state})`;
  document.getElementById('school-suggestions').classList.add('d-none');

  try {
    const response = await fetch('/auth/set-school', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ school_id: id })
    });
    if (!response.ok) throw new Error(`set-school ${response.status}`);
    renderCurrent({ _id: id, name, state });
    showSaved(`Saved school: ${name}`);
  } catch (_err) {
    showToast('Failed to save school. Please try again.', { type: 'error' });
  }
}

async function clearSchool () {
  try {
    const response = await fetch('/auth/set-school', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ school_id: '' })
    });
    if (!response.ok) throw new Error(`set-school ${response.status}`);
    document.getElementById('school-input').value = '';
    renderCurrent(null);
    showSaved('School cleared.');
  } catch (_err) {
    showToast('Failed to clear school. Please try again.', { type: 'error' });
  }
}

async function loadMyProfile () {
  const errSlot = document.getElementById('profile-error-slot');
  if (errSlot) errSlot.replaceChildren();
  try {
    const response = await fetch('/auth/get-profile');
    if (!response.ok) throw new Error(`get-profile ${response.status}`);
    const data = await response.json();
    document.getElementById('display-name').textContent = data.user.username;
    document.getElementById('username').textContent = data.user.username;
    document.getElementById('email').textContent = data.user.email || '—';

    if (data.user.admin) {
      document.getElementById('admin-link').classList.remove('d-none');
    }

    if (data.user.school) {
      renderCurrent(data.user.school);
    }
  } catch (_err) {
    document.getElementById('display-name').textContent = 'My Profile';
    document.getElementById('username').textContent = '—';
    document.getElementById('email').textContent = '—';
    if (errSlot) {
      renderLoadError(errSlot, {
        title: 'Could not load your profile',
        message: 'Check your connection and try again.',
        onRetry: loadMyProfile
      });
    }
  }
}

loadMyProfile();

fetch('/api/schools')
  .then(response => response.json())
  .then(data => { allSchools = data.schools || []; })
  .catch(() => {});

document.getElementById('school-input').addEventListener('input', (e) => {
  suggestions(e.target.value);
});
document.getElementById('school-input').addEventListener('blur', () => {
  // Defer so click on a suggestion fires before we hide.
  setTimeout(() => document.getElementById('school-suggestions').classList.add('d-none'), 150);
});
document.getElementById('school-input').addEventListener('focus', (e) => {
  if (e.target.value.trim().length > 0) suggestions(e.target.value);
});
document.getElementById('school-clear').addEventListener('click', clearSchool);

document.getElementById('logout').addEventListener('click', () => {
  fetch('/auth/logout', {
    method: 'POST'
  }).then(() => {
    account.deleteUsername();
    window.location.href = '/user/login';
  });
});
